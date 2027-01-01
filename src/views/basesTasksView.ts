/**
 * Obsidian Bases 自定义视图「Tend 任务表」（view id: `tend-tasks`）。
 *
 * 数据范围严格限制在 Bases 查询结果（this.data.data 的 entry.file.path）之内，
 * 任务数据复用 TendRepository；不启动第二套全库扫描。渲染容器带
 * `.tend-root.tend-bases-tasks-root` 并通过 applySkin / applyPalette / watchSkin
 * 跟随 6 套配色与明暗模式。所有交互写回都走 repository（含撤销栈）。
 */
import * as obsidianModule from 'obsidian';
import { t } from '../i18n';
import type { TendRepository } from '../model/repository';
import type { Project, Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import type { TendSettings } from '../settings';
import {
  applyPalette,
  applySkin,
  resolveSkin,
  watchSkin,
  type ResolvedSkin,
  type SkinController,
} from '../skin';
import {
  DEFAULT_BASES_TASK_OPTIONS,
  extractBasesFilePaths,
  readBasesTaskOptions,
  selectBasesTasks,
  type BasesEntryLike,
  type BasesQueryResultLike,
  type BasesTaskQuadrantFilter,
  type BasesTaskSort,
  type BasesTaskViewOptions,
} from '../model/basesTasks';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { bindPopoverDismiss } from '../ui/popover';
import { createToast, type ToastController } from '../ui/toast';
import { confirmDialog, openModal, type ModalHandle } from '../ui/modal';
import { openTaskEditor } from '../ui/taskEditor';
import { createDatePicker } from '../ui/datePicker';
import { parseNaturalDateInput } from '../model/naturalDate';
import { collectTaskTypes, sanitizeTaskType, sanitizeTitle } from '../storage/taskLine';
import { taskIconDef } from '../model/taskIcons';
import {
  createTaskColorPicker,
  createTaskIconPicker,
  currentTaskColorSkin,
  positionAnchoredPopover,
  taskColorHex,
  taskColorLabel,
  taskIconLabel,
} from '../ui/taskAppearance';
import { createDivIn, createElIn, createSpanIn, setIcon } from '../ui/dom';
import { todayLocal } from '../storage/date';
import {
  formatEstimate,
  isTaskDueToday,
  isTaskOverdue,
  projectLabel,
  projectNameMap,
  quadrantLabel,
} from '../model/table';

export const BASES_TASKS_VIEW_TYPE = 'tend-tasks';

export interface BasesViewConfigLike {
  get?(key: string): unknown;
}

export interface BasesViewControllerLike {
  data?: BasesQueryResultLike;
  config?: BasesViewConfigLike;
  app?: unknown;
  containerEl?: HTMLElement;
  plugin?: unknown;
  host?: unknown;
  getRepository?(): TendRepository | undefined | null;
  repository?: TendRepository;
  ensureIndexingStarted?(): void | Promise<void>;
}

export interface BasesViewInstanceLike {
  readonly type: string;
  onDataUpdated(): void;
  onunload(): void;
}

/** 需要从插件 / controller 取得的宿主能力（全部可选，便于测试最小化构造）。 */
export interface BasesTasksHost {
  settings?: TendSettings;
  subscribe?(listener: (settings: TendSettings) => void): () => void;
  repository?: TendRepository;
  getRepository?(): TendRepository | undefined | null;
  ensureIndexingStarted?(): void | Promise<void>;
  app?: unknown;
  listMarkdownFiles?(): string[];
  resolveLink?(linkpath: string, sourcePath: string): string | null;
  openFile?(filePath: string): Promise<boolean>;
}

export type BasesTaskStatus = 'todo' | 'doing' | 'done' | 'cancelled';

export const BASES_TASK_STATUSES: readonly BasesTaskStatus[] = [
  'todo',
  'doing',
  'done',
  'cancelled',
] as const;

const DOING_TAG = 'doing';
const CANCELLED_TAG = 'cancelled';

/** 从 Task 推导 Bases 视图展示的扩展状态（不改变 Markdown 任务行基本格式）。 */
export function basesTaskStatus(task: Task): BasesTaskStatus {
  if (task.status === 'done') return 'done';
  const tags = task.tags.map((tag) => tag.toLowerCase());
  if (tags.includes(CANCELLED_TAG)) return 'cancelled';
  if (tags.includes(DOING_TAG)) return 'doing';
  return 'todo';
}

function strippedStatusTags(task: Task): string[] {
  return task.tags.filter((tag) => {
    const lower = tag.toLowerCase();
    return lower !== DOING_TAG && lower !== CANCELLED_TAG;
  });
}

/** 状态编辑映射为现有 Task 字段补丁（open/done + 标记标签）。 */
export function statusPatchFor(
  task: Task,
  next: BasesTaskStatus,
): Partial<{ status: Task['status']; tags: string[] }> {
  const cleaned = strippedStatusTags(task);
  const hadMarker = cleaned.length !== task.tags.length;
  if (next === 'done') {
    const patch: Partial<{ status: Task['status']; tags: string[] }> = { status: 'done' };
    if (hadMarker) patch.tags = cleaned;
    return patch;
  }
  if (next === 'doing') {
    return { status: 'open', tags: [...cleaned, DOING_TAG] };
  }
  if (next === 'cancelled') {
    return { status: 'open', tags: [...cleaned, CANCELLED_TAG] };
  }
  const patch: Partial<{ status: Task['status']; tags: string[] }> = {};
  if (task.status !== 'open') patch.status = 'open';
  if (hadMarker) patch.tags = cleaned;
  return patch;
}

type TaskCellPatch = Partial<{ [K in keyof Task]: Task[K] | null }>;

interface ViewBaseInstance {
  onload?(): void;
  onunload?(): void;
  load?(): void;
  unload?(): void;
}

type ViewBaseConstructor = new (controller?: unknown) => ViewBaseInstance;

class FallbackBasesViewBase implements ViewBaseInstance {
  private loaded = false;

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.onload();
  }

  onload(): void {
    /* 子类可覆盖 */
  }

  unload(): void {
    if (!this.loaded) return;
    this.loaded = false;
    this.onunload();
  }

  onunload(): void {
    /* 子类可覆盖 */
  }
}

function resolveBasesViewBase(): ViewBaseConstructor {
  try {
    const moduleRecord = obsidianModule as unknown as Record<string, unknown>;
    const basesView = moduleRecord['BasesView'];
    if (typeof basesView === 'function') {
      return basesView as ViewBaseConstructor;
    }
    const component = moduleRecord['Component'];
    if (typeof component === 'function') {
      return component as ViewBaseConstructor;
    }
  } catch {
    // 老版本 Obsidian / 测试 shim 没有 BasesView，继续回落到本地基类。
  }
  return FallbackBasesViewBase;
}

const BasesViewBase = resolveBasesViewBase();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isBasesEntryArray(value: unknown): value is BasesEntryLike[] {
  return Array.isArray(value);
}

function repositoryFrom(source: unknown): TendRepository | undefined {
  if (!isRecord(source)) return undefined;
  const getter = source.getRepository;
  if (typeof getter === 'function') {
    try {
      const found = (getter as () => unknown).call(source);
      if (isRecord(found) && typeof found.listTasks === 'function') {
        return found as unknown as TendRepository;
      }
    } catch {
      // 宿主暂未就绪时忽略，继续尝试其它入口。
    }
  }
  const direct = source.repository;
  if (isRecord(direct) && typeof direct.listTasks === 'function') {
    return direct as unknown as TendRepository;
  }
  const store = source.store;
  if (isRecord(store) && typeof store.listTasks === 'function') {
    return store as unknown as TendRepository;
  }
  if (typeof source.listTasks === 'function') {
    return source as unknown as TendRepository;
  }
  return undefined;
}

function hostFromController(controller: BasesViewControllerLike): BasesTasksHost {
  if (controller.host && isRecord(controller.host)) {
    return controller.host;
  }
  if (controller.plugin && isRecord(controller.plugin)) {
    return controller.plugin;
  }
  const app = controller.app;
  if (isRecord(app)) {
    const plugins = app['plugins'];
    if (isRecord(plugins)) {
      const installed = plugins['plugins'];
      if (isRecord(installed) && isRecord(installed['tend'])) {
        return installed['tend'];
      }
    }
  }
  return {
    repository: repositoryFrom(controller),
    getRepository: () => repositoryFrom(controller),
  };
}

function readApp(host: BasesTasksHost, view: unknown, controller: BasesViewControllerLike): unknown {
  if (host.app) return host.app;
  if (isRecord(view) && isRecord(view['app'])) return view['app'];
  if (isRecord(controller) && isRecord(controller.app)) return controller.app;
  return undefined;
}

function appWorkspace(app: unknown): {
  on?: (event: string, callback: () => void) => unknown;
  offref?: (ref: unknown) => void;
} | null {
  if (!isRecord(app)) return null;
  const workspace = app['workspace'];
  if (!isRecord(workspace)) return null;
  return workspace;
}

function bodyThemeSource(doc: Document): { contains(className: string): boolean } {
  return { contains: (className) => Boolean(doc.body?.classList.contains(className)) };
}

export class TendBasesTasksView extends BasesViewBase implements BasesViewInstanceLike {
  readonly type = BASES_TASKS_VIEW_TYPE;
  declare data?: BasesQueryResultLike;
  declare config?: BasesViewConfigLike;
  declare app?: unknown;

  private readonly controller: BasesViewControllerLike;
  private readonly host: BasesTasksHost;
  private readonly containerEl: HTMLElement;
  private readonly doc: Document;
  private readonly today: string;

  private root: HTMLElement | null = null;
  private tbody: HTMLTableSectionElement | null = null;
  private foot: HTMLElement | null = null;
  private loadingEl: HTMLElement | null = null;
  private toast: ToastController | null = null;
  private skin: SkinController | null = null;
  private activePopover: {
    element: HTMLElement;
    anchor?: HTMLElement;
    close(): void;
  } | null = null;
  private activeModal: ModalHandle | null = null;

  private unsubscribeRepository: (() => void) | null = null;
  private subscribedRepository: TendRepository | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  private cssCleanups: Array<() => void> = [];

  private disposed = false;
  private loading = false;
  private pendingReload = false;
  private refreshToken = 0;
  private indexingRequested = false;

  private filePaths = new Set<string>();
  private options: BasesTaskViewOptions = { ...DEFAULT_BASES_TASK_OPTIONS };
  private tasks: Task[] = [];
  private projects: Project[] = [];
  private readonly taskById = new Map<string, Task>();

  constructor(
    controller: BasesViewControllerLike,
    containerEl: HTMLElement,
    host?: BasesTasksHost,
  ) {
    super(controller);
    this.controller = controller;
    this.host = host ?? hostFromController(controller);
    this.containerEl = containerEl ?? controller.containerEl ?? activeDocument.body;
    this.doc = this.containerEl.ownerDocument;
    this.today = todayLocal();
    this.mount();
    if (controller.data) this.onDataUpdated();
  }

  /** BasesView 生命周期：确保容器与订阅已建立并刷新一次。 */
  override onload(): void {
    if (this.disposed) return;
    this.mount();
    this.onDataUpdated();
  }

  /** Bases 数据更新回调。 */
  onDataUpdated(): void {
    if (this.disposed) return;
    this.captureData();
    void this.refresh();
  }

  /** Bases / Component 卸载回调：释放全部监听、浮层、皮肤控制器与定时器。 */
  override onunload(): void {
    this.dispose();
    super.onunload?.();
  }

  private mount(): void {
    if (this.root) return;
    const root = createDivIn(this.doc);
    root.className = 'tend-root tend-bases-tasks-root';
    root.setAttribute('data-tend-view', BASES_TASKS_VIEW_TYPE);
    this.containerEl.appendChild(root);
    this.root = root;

    this.toast = createToast({ container: root, doc: this.doc });

    const settings = this.settings();
    const mode = settings?.skinMode ?? 'follow';
    const palette = settings?.palette ?? 'official';
    applySkin(root, resolveSkin(mode, bodyThemeSource(this.doc)));
    applyPalette(root, palette);
    try {
      this.skin = watchSkin({
        root,
        mode,
        palette,
        doc: this.doc,
        onCssChange: (listener) =>
          this.subscribeCssChange(() => {
            listener();
            if (this.activePopover) this.themePopover(this.activePopover.element);
          }),
      });
    } catch {
      // 极简宿主 / 无工作区时皮肤监听失败不能拖垮视图：保留初始皮肤类。
      applySkin(root, resolveSkin(mode, bodyThemeSource(this.doc)));
      applyPalette(root, palette);
    }

    try {
      const unsubscribe = this.host.subscribe?.((next) => {
        if (this.disposed) return;
        this.skin?.setMode(next.skinMode);
        this.skin?.setPalette(next.palette);
        this.render();
      });
      if (typeof unsubscribe === 'function') this.unsubscribeSettings = unsubscribe;
    } catch {
      this.unsubscribeSettings = null;
    }

    this.buildSkeleton();
    this.captureData();
    this.subscribeToRepository();
    this.triggerIndexingIfNeeded();
    this.render();
  }

  private settings(): TendSettings | undefined {
    const value = this.host.settings;
    return value && typeof value === 'object' ? value : undefined;
  }

  private subscribeCssChange(listener: () => void): () => void {
    const app = readApp(this.host, this, this.controller);
    const workspace = appWorkspace(app);
    let ref: unknown = null;
    if (workspace && typeof workspace.on === 'function') {
      try {
        ref = workspace.on('css-change', listener);
        this.cssCleanups.push(() => {
          try {
            workspace.offref?.(ref);
          } catch {
            // 宿主卸载后取消订阅可能抛错。
          }
        });
      } catch {
        ref = null;
      }
    }
    const ObserverCtor = this.doc.defaultView?.MutationObserver;
    if (typeof ObserverCtor === 'function' && this.doc.body) {
      const observer = new ObserverCtor(() => listener());
      observer.observe(this.doc.body, { attributes: true, attributeFilter: ['class'] });
      this.cssCleanups.push(() => observer.disconnect());
    }
    return () => {
      const cleanups = this.cssCleanups.splice(0);
      for (const cleanup of cleanups) cleanup();
    };
  }

  private buildSkeleton(): void {
    const root = this.root;
    if (!root) return;
    const toolbar = createDivIn(this.doc);
    toolbar.className = 'tend-bases-toolbar';
    const title = createSpanIn(this.doc);
    title.className = 'tend-bases-title';
    title.textContent = t('bases.view.tasksName');
    toolbar.appendChild(title);
    root.appendChild(toolbar);

    const body = createDivIn(this.doc);
    body.className = 'ot-body tend-bases-body';
    const wrap = createDivIn(this.doc);
    wrap.className = 'tend-bases-table-wrap';
    const table = createElIn(this.doc, 'table');
    table.className = 'ot-table tend-bases-table';
    const colgroup = createElIn(this.doc, 'colgroup');
    const widths = [36, 88, 44, 78, 250, 140, 92, 110, 76, 110, 110, 112];
    for (const width of widths) {
      const col = createElIn(this.doc, 'col');
      col.style.width = `${width}px`;
      colgroup.appendChild(col);
    }
    const thead = createElIn(this.doc, 'thead');
    const headRow = createElIn(this.doc, 'tr');
    const headers: Array<{ key: string; label: string; center?: boolean }> = [
      { key: 'check', label: t('table.col.done'), center: true },
      { key: 'type', label: t('table.col.type'), center: true },
      { key: 'icon', label: t('table.col.icon'), center: true },
      { key: 'color', label: t('table.col.color'), center: true },
      { key: 'title', label: t('table.col.title') },
      { key: 'priority', label: t('table.col.priority') },
      { key: 'status', label: t('table.col.status') },
      { key: 'project', label: t('table.col.project') },
      { key: 'estimate', label: t('table.col.estimate') },
      { key: 'scheduled', label: t('table.col.scheduled') },
      { key: 'due', label: t('table.col.due') },
      { key: 'actions', label: t('table.col.actions') },
    ];
    for (const header of headers) {
      const th = createElIn(this.doc, 'th');
      if (header.center) th.className = 'c';
      th.setAttribute('data-tend-bases-col', header.key);
      th.textContent = header.label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    const tbody = createElIn(this.doc, 'tbody');
    this.tbody = tbody;
    tbody.addEventListener('click', (event) => this.handleTbodyClick(event));
    tbody.addEventListener('keydown', (event) => this.handleTbodyKeydown(event));
    table.append(colgroup, thead, tbody);
    wrap.appendChild(table);
    body.appendChild(wrap);
    root.appendChild(body);

    const foot = createDivIn(this.doc);
    foot.className = 'ot-foot tend-bases-foot';
    foot.textContent = '';
    this.foot = foot;
    root.appendChild(foot);

    const loading = createDivIn(this.doc);
    loading.className = 'tend-bases-loading';
    loading.setAttribute('role', 'status');
    loading.setAttribute('aria-live', 'polite');
    loading.textContent = t('bases.loading');
    loading.hidden = true;
    this.loadingEl = loading;
    root.appendChild(loading);
  }

  private captureData(): void {
    const source = this.readQueryResult();
    const data = source?.data;
    const entries: BasesEntryLike[] = isBasesEntryArray(data) ? data : [];
    this.filePaths = extractBasesFilePaths({ data: entries });
    const getter = this.readConfigGetter();
    this.options = readBasesTaskOptions(getter);
  }

  private readQueryResult(): BasesQueryResultLike | undefined {
    if (this.data && (Array.isArray(this.data.data) || isRecord(this.data))) return this.data;
    return this.controller.data;
  }

  private readConfigGetter(): ((key: string) => unknown) | undefined {
    const config = this.config ?? this.controller.config;
    if (!config || typeof config.get !== 'function') return undefined;
    return (key: string) => config.get?.(key);
  }

  private repository(): TendRepository | undefined {
    const fromHost = repositoryFrom(this.host);
    if (fromHost) return fromHost;
    const fromController = repositoryFrom(this.controller);
    if (fromController) return fromController;
    const app = readApp(this.host, this, this.controller);
    if (isRecord(app)) {
      const plugins = app['plugins'];
      if (isRecord(plugins)) {
        const installed = plugins['plugins'];
        if (isRecord(installed) && isRecord(installed['tend'])) {
          return repositoryFrom(installed['tend']);
        }
      }
    }
    return undefined;
  }

  private subscribeToRepository(): void {
    if (this.disposed) return;
    const repository = this.repository();
    if (!repository || repository === this.subscribedRepository) return;
    this.unsubscribeRepository?.();
    this.subscribedRepository = repository;
    this.unsubscribeRepository = subscribeRepositoryRefresh(repository, () => this.refresh());
  }

  private triggerIndexingIfNeeded(): void {
    if (this.indexingRequested) return;
    if (
      typeof this.host.ensureIndexingStarted !== 'function' &&
      typeof this.controller.ensureIndexingStarted !== 'function'
    ) {
      return;
    }
    this.indexingRequested = true;
    try {
      const task =
        typeof this.host.ensureIndexingStarted === 'function'
          ? this.host.ensureIndexingStarted()
          : this.controller.ensureIndexingStarted?.();
      if (task && typeof task.catch === 'function') {
        void task.catch(() => undefined);
      }
    } catch {
      // 索引启动失败时由仓储/插件自己处理，视图继续按可用快照展示。
    }
  }

  private async refresh(): Promise<void> {
    if (this.disposed) return;
    const token = ++this.refreshToken;
    this.captureData();
    const repository = this.repository();
    if (!repository) {
      this.tasks = [];
      this.projects = [];
      this.render();
      return;
    }
    this.subscribeToRepository();
    this.triggerIndexingIfNeeded();
    if (this.loading) {
      this.pendingReload = true;
      return;
    }
    this.loading = true;
    const snapshot =
      typeof repository.peekTasks === 'function' ? repository.peekTasks() : null;
    if (Array.isArray(snapshot)) {
      this.tasks = snapshot;
      if (this.loadingEl) this.loadingEl.hidden = true;
      this.render();
    } else if (this.tasks.length === 0 && this.loadingEl) {
      this.loadingEl.hidden = false;
    }
    try {
      const tasksPromise = repository.listTasks();
      const projectsPromise =
        typeof repository.listProjects === 'function'
          ? repository.listProjects().catch(() => [] as Project[])
          : Promise.resolve([] as Project[]);
      const [tasks, projects] = await Promise.all([tasksPromise, projectsPromise]);
      if (this.disposed || token !== this.refreshToken) return;
      const nextTasks = Array.isArray(tasks) ? tasks : [];
      const nextProjects = Array.isArray(projects) ? projects : [];
      const prevVersion =
        typeof (this as { lastSnapshotVersion?: number }).lastSnapshotVersion === 'number'
          ? (this as { lastSnapshotVersion?: number }).lastSnapshotVersion
          : null;
      const currVersion =
        typeof repository.snapshotVersion === 'number' ? repository.snapshotVersion : null;
      const sameLength =
        nextTasks.length === this.tasks.length && nextProjects.length === this.projects.length;
      this.tasks = nextTasks;
      this.projects = nextProjects;
      (this as { lastSnapshotVersion?: number }).lastSnapshotVersion = currVersion ?? undefined;
      if (
        Array.isArray(snapshot) &&
        currVersion !== null &&
        prevVersion === currVersion &&
        sameLength
      ) {
        return;
      }
      this.render();
    } catch (error) {
      if (!this.disposed && token === this.refreshToken) {
        this.toast?.show(
          t('bases.loadFailed', { error: error instanceof Error ? error.message : String(error) }),
        );
        this.render();
      }
    } finally {
      this.loading = false;
      if (this.loadingEl) this.loadingEl.hidden = true;
      if (!this.disposed && this.pendingReload) {
        this.pendingReload = false;
        void this.refresh();
      }
    }
  }

  private render(): void {
    if (this.disposed || !this.tbody || !this.root) return;
    this.closePopover();
    const tbody = this.tbody;
    tbody.textContent = '';
    const rows = selectBasesTasks(this.tasks, this.filePaths, this.options);
    this.taskById.clear();
    for (const task of rows) this.taskById.set(task.id, task);
    const names = projectNameMap(this.projects);
    const colorSkin = currentTaskColorSkin(this.doc);
    const fragment = this.doc.createDocumentFragment();
    for (const task of rows) {
      fragment.appendChild(this.buildRow(task, names, colorSkin));
    }
    if (rows.length === 0) {
      const tr = createElIn(this.doc, 'tr');
      const td = createElIn(this.doc, 'td');
      td.colSpan = 12;
      td.className = 'tend-bases-empty';
      td.textContent = t('bases.empty');
      tr.appendChild(td);
      fragment.appendChild(tr);
    }
    tbody.appendChild(fragment);
    if (this.foot) this.foot.textContent = t('table.footCount', { count: rows.length });
  }

  private handleTbodyClick(event: MouseEvent): void {
    if (this.disposed) return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;

    const check = target.closest<HTMLInputElement>('input[data-check]');
    if (check) {
      event.stopPropagation();
      const id = check.getAttribute('data-check') ?? '';
      const task = this.taskById.get(id);
      if (task) void this.toggleTask(task);
      return;
    }

    const editBtn = target.closest<HTMLElement>('[data-edit]');
    if (editBtn) {
      event.stopPropagation();
      const id = editBtn.getAttribute('data-edit') ?? '';
      const task = this.taskById.get(id);
      if (task) this.openFullEditor(task);
      return;
    }

    const delBtn = target.closest<HTMLElement>('[data-del]');
    if (delBtn) {
      event.stopPropagation();
      const id = delBtn.getAttribute('data-del') ?? '';
      const task = this.taskById.get(id);
      if (task) void this.deleteTask(task);
      return;
    }

    const cellEl = target.closest<HTMLElement>('td[data-cell]');
    if (cellEl) {
      event.stopPropagation();
      this.activateDelegatedCell(cellEl);
    }
  }

  private handleTbodyKeydown(event: KeyboardEvent): void {
    if (this.disposed) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const cellEl = target.closest<HTMLElement>('td[data-cell]');
    if (!cellEl) return;
    event.preventDefault();
    this.activateDelegatedCell(cellEl);
  }

  private activateDelegatedCell(cellEl: HTMLElement): void {
    const id = cellEl.getAttribute('data-id') ?? '';
    const cell = cellEl.getAttribute('data-cell') ?? '';
    const task = this.taskById.get(id);
    if (!task) return;
    switch (cell) {
      case 'type':
        this.openTypeMenu(task, cellEl);
        break;
      case 'icon':
        this.openIconEditor(task, cellEl);
        break;
      case 'color':
        this.openColorEditor(task, cellEl);
        break;
      case 'title':
        this.openTitleEditor(task, cellEl);
        break;
      case 'priority':
        this.openQuadrantMenu(task, cellEl);
        break;
      case 'status':
        this.openStatusMenu(task, cellEl);
        break;
      case 'project':
        this.openProjectEditor(task, cellEl);
        break;
      case 'estimate':
        this.openEstimateEditor(task, cellEl);
        break;
      case 'scheduled':
        this.openDateColumnEditor(task, 'scheduledDate', cellEl);
        break;
      case 'due':
        this.openDateColumnEditor(task, 'dueDate', cellEl);
        break;
      default:
        break;
    }
  }

  private buildRow(
    task: Task,
    projectNames: ReadonlyMap<string, string>,
    colorSkin: ResolvedSkin,
  ): HTMLTableRowElement {
    const doc = this.doc;
    const tr = createElIn(doc, 'tr');
    tr.className = `ot-row tend-bases-row${task.status === 'done' ? ' ot-done' : ''}`;
    tr.setAttribute('data-tend-task', task.id);
    tr.setAttribute('data-id', task.id);

    // 完成勾选
    const checkTd = createElIn(doc, 'td');
    checkTd.className = 'c';
    const check = createElIn(doc, 'input');
    check.type = 'checkbox';
    check.className = 'ot-check tend-bases-check';
    check.checked = task.status === 'done';
    check.setAttribute('data-check', task.id);
    const titleText = task.title || t('todo.untitled');
    check.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('todo.aria.uncompleteTask', { title: titleText })
        : t('todo.aria.completeTask', { title: titleText }),
    );
    checkTd.appendChild(check);

    // 类型
    const typeTd = createElIn(doc, 'td');
    typeTd.className = 'c tend-bases-type-cell';
    typeTd.setAttribute('data-cell', 'type');
    typeTd.setAttribute('data-id', task.id);
    const taskType = sanitizeTaskType(task.taskType);
    typeTd.setAttribute('data-tend-task-type', taskType ?? '');
    typeTd.tabIndex = 0;
    typeTd.setAttribute('role', 'button');
    typeTd.setAttribute('aria-label', t('editor.taskType'));
    typeTd.title = taskType ?? t('editor.taskTypeNone');
    if (taskType) {
      const pill = createSpanIn(doc);
      pill.className = 'ot-type-pill';
      pill.textContent = taskType;
      typeTd.appendChild(pill);
    } else {
      const empty = createSpanIn(doc);
      empty.className = 'ot-type-empty';
      empty.textContent = '—';
      typeTd.appendChild(empty);
    }

    // icon
    const iconTd = createElIn(doc, 'td');
    iconTd.className = 'c';
    iconTd.setAttribute('data-cell', 'icon');
    iconTd.setAttribute('data-id', task.id);
    iconTd.setAttribute('data-tend-task-icon', task.taskIcon ?? '');
    iconTd.tabIndex = 0;
    iconTd.setAttribute('role', 'button');
    iconTd.setAttribute('aria-label', t('editor.taskIcon'));
    const iconBtn = createElIn(doc, 'button');
    iconBtn.type = 'button';
    iconBtn.className = `ot-mark ot-icon-mark${task.taskIcon ? '' : ' off'}`;
    const taskIcon = taskIconDef(task.taskIcon);
    if (taskIcon) {
      setIcon(iconBtn, taskIcon.svg);
      iconBtn.title = taskIconLabel(taskIcon.id);
      iconBtn.setAttribute('data-tend-task-icon', taskIcon.id);
    } else {
      iconBtn.textContent = '—';
      iconBtn.title = t('editor.taskIconNone');
    }
    iconTd.appendChild(iconBtn);

    // 颜色
    const colorTd = createElIn(doc, 'td');
    colorTd.className = 'c';
    colorTd.setAttribute('data-cell', 'color');
    colorTd.setAttribute('data-id', task.id);
    colorTd.setAttribute('data-tend-task-color', task.taskColor ?? '');
    colorTd.tabIndex = 0;
    colorTd.setAttribute('role', 'button');
    colorTd.setAttribute('aria-label', t('editor.taskColor'));
    const colorBtn = createElIn(doc, 'button');
    colorBtn.type = 'button';
    colorBtn.className = `ot-mark ot-color-mark${task.taskColor ? '' : ' off'}`;
    const taskColorValue = taskColorHex(task.taskColor, colorSkin);
    if (task.taskColor && taskColorValue) {
      const dot = createSpanIn(doc);
      dot.className = 'ot-color-dot';
      dot.style.background = taskColorValue;
      const colorText = createSpanIn(doc);
      colorText.textContent = taskColorLabel(task.taskColor);
      colorBtn.append(dot, colorText);
      colorBtn.title = taskColorLabel(task.taskColor);
      colorBtn.setAttribute('data-tend-task-color', task.taskColor);
    } else {
      colorBtn.textContent = '—';
      colorBtn.title = t('editor.taskColorNone');
    }
    colorTd.appendChild(colorBtn);

    // 标题（任务颜色竖条 + icon + 标题）
    const titleTd = createElIn(doc, 'td');
    titleTd.className = 'ot-titlecell t-title tend-bases-title-cell';
    titleTd.setAttribute('data-cell', 'title');
    titleTd.setAttribute('data-id', task.id);
    if (task.taskColor) {
      const bar = createSpanIn(doc);
      bar.className = 'ot-task-colorbar tend-bases-colorbar';
      bar.setAttribute('data-tend-task-color', task.taskColor);
      const hex = taskColorHex(task.taskColor, colorSkin);
      if (hex) bar.style.background = hex;
      bar.setAttribute('aria-hidden', 'true');
      titleTd.appendChild(bar);
    }
    if (taskIcon) {
      const iconMark = createSpanIn(doc);
      iconMark.className = 'tend-bases-task-icon';
      iconMark.setAttribute('data-tend-task-icon', taskIcon.id);
      iconMark.title = taskIconLabel(taskIcon.id);
      setIcon(iconMark, taskIcon.svg);
      titleTd.appendChild(iconMark);
    }
    titleTd.appendChild(doc.createTextNode(titleText));
    titleTd.title = task.title;
    titleTd.tabIndex = 0;
    titleTd.setAttribute('role', 'button');

    // 四象限优先级
    const priorityTd = createElIn(doc, 'td');
    priorityTd.setAttribute('data-cell', 'priority');
    priorityTd.setAttribute('data-id', task.id);
    priorityTd.tabIndex = 0;
    priorityTd.setAttribute('role', 'button');
    priorityTd.setAttribute('aria-label', t('table.col.priority'));
    const priorityChip = createElIn(doc, 'button');
    priorityChip.type = 'button';
    priorityChip.className = `ot-chip${task.quadrant ? '' : ' empty'}`;
    priorityChip.setAttribute('data-quadrant', task.quadrant ?? '');
    if (task.quadrant) {
      const dot = createSpanIn(doc);
      dot.className = `pdot ${task.quadrant.toLowerCase()}`;
      priorityChip.appendChild(dot);
      const text = createSpanIn(doc);
      text.className = 'ot-chip-text';
      text.textContent = quadrantLabel(task.quadrant);
      priorityChip.appendChild(text);
    } else {
      priorityChip.textContent = '—';
    }
    priorityTd.appendChild(priorityChip);

    // 状态
    const statusTd = createElIn(doc, 'td');
    statusTd.setAttribute('data-cell', 'status');
    statusTd.setAttribute('data-id', task.id);
    statusTd.tabIndex = 0;
    statusTd.setAttribute('role', 'button');
    statusTd.setAttribute('aria-label', t('table.col.status'));
    const status = basesTaskStatus(task);
    const statusChip = createElIn(doc, 'button');
    statusChip.type = 'button';
    statusChip.className = `ot-chip ot-status is-${status}`;
    statusChip.setAttribute('data-status', status);
    const flag = createSpanIn(doc);
    flag.className = 'flag';
    flag.textContent = '⚑';
    const statusText = createSpanIn(doc);
    statusText.textContent = t(`bases.status.${status}`);
    statusChip.append(flag, statusText);
    statusTd.appendChild(statusChip);

    // 项目
    const projectTd = createElIn(doc, 'td');
    projectTd.className = 'ot-proj';
    projectTd.setAttribute('data-cell', 'project');
    projectTd.setAttribute('data-id', task.id);
    projectTd.tabIndex = 0;
    projectTd.setAttribute('role', 'button');
    const projectBtn = createElIn(doc, 'button');
    projectBtn.type = 'button';
    projectBtn.className = 'ot-cell-textbtn';
    projectBtn.textContent = projectLabel(task.projectId, projectNames);
    projectTd.appendChild(projectBtn);

    // 预估时长
    const estTd = createElIn(doc, 'td');
    estTd.className = 'ot-est';
    estTd.setAttribute('data-cell', 'estimate');
    estTd.setAttribute('data-id', task.id);
    estTd.tabIndex = 0;
    estTd.setAttribute('role', 'button');
    estTd.textContent = formatEstimate(task.estimatedMinutes);

    // 计划日
    const scheduledTd = createElIn(doc, 'td');
    scheduledTd.setAttribute('data-cell', 'scheduled');
    scheduledTd.setAttribute('data-id', task.id);
    const scheduled = createElIn(doc, 'span');
    scheduled.className = 'ot-date';
    scheduled.textContent = task.scheduledDate ?? '';
    scheduledTd.appendChild(scheduled);
    scheduledTd.tabIndex = 0;
    scheduledTd.setAttribute('role', 'button');

    // 截止日
    const dueTd = createElIn(doc, 'td');
    dueTd.setAttribute('data-cell', 'due');
    dueTd.setAttribute('data-id', task.id);
    const overdue = isTaskOverdue(task, this.today);
    const dueToday = isTaskDueToday(task, this.today);
    const due = createElIn(doc, 'span');
    due.className = `ot-date${overdue ? ' overdue' : ''}`;
    due.textContent = task.dueDate ?? '';
    dueTd.appendChild(due);
    if (dueToday) {
      const tone = createSpanIn(doc);
      tone.className = 'ot-tone due-today';
      tone.textContent = t('attention.tone.dueToday');
      dueTd.appendChild(tone);
    } else if (overdue) {
      const tone = createSpanIn(doc);
      tone.className = 'ot-tone overdue';
      tone.textContent = t('attention.tone.overdue');
      dueTd.appendChild(tone);
    }
    dueTd.tabIndex = 0;
    dueTd.setAttribute('role', 'button');

    // 行末编辑 / 删除
    const actionsTd = createElIn(doc, 'td');
    const actions = createSpanIn(doc);
    actions.className = 'ot-actions';
    const edit = createElIn(doc, 'button');
    edit.type = 'button';
    edit.setAttribute('data-edit', task.id);
    edit.setAttribute('aria-label', t('todo.aria.editTask', { title: titleText }));
    edit.setAttribute('title', t('todo.action.editTaskTitle'));
    edit.textContent = t('common.edit');
    const remove = createElIn(doc, 'button');
    remove.type = 'button';
    remove.setAttribute('data-del', task.id);
    remove.setAttribute('aria-label', t('todo.aria.deleteTask', { title: titleText }));
    remove.setAttribute('title', t('todo.action.deleteTask'));
    remove.textContent = t('common.delete');
    actions.append(edit, remove);
    actionsTd.appendChild(actions);

    tr.append(
      checkTd,
      typeTd,
      iconTd,
      colorTd,
      titleTd,
      priorityTd,
      statusTd,
      projectTd,
      estTd,
      scheduledTd,
      dueTd,
      actionsTd,
    );
    return tr;
  }

  private closePopover(): void {
    const active = this.activePopover;
    this.activePopover = null;
    active?.close();
  }

  /** 浮层可能被挂到根容器之外；把主题作用域与皮肤 / 配色直接复制到浮层。 */
  private themePopover(element: HTMLElement): void {
    const root = this.root;
    if (!root) return;
    element.classList.add('tend-root', 'tend-bases-tasks-root');
    element.classList.toggle('tend-skin-dark', root.classList.contains('tend-skin-dark'));
    element.classList.toggle('tend-skin-light', root.classList.contains('tend-skin-light'));
    const skin = root.getAttribute('data-tend-skin');
    if (skin) element.setAttribute('data-tend-skin', skin);
    const palette = root.getAttribute('data-tend-palette');
    if (palette) element.setAttribute('data-tend-palette', palette);
    else element.removeAttribute('data-tend-palette');
  }

  private addPopoverActions(
    body: HTMLElement,
    onSave: () => void,
    onCancel: () => void,
  ): void {
    const actions = createDivIn(this.doc);
    actions.className = 'ot-cell-editor-actions tend-bases-popover-actions';
    const cancel = createElIn(this.doc, 'button');
    cancel.type = 'button';
    cancel.className = 'ot-cell-editor-btn tend-bases-btn';
    cancel.setAttribute('data-tend-cell-cancel', '');
    cancel.textContent = t('common.cancel');
    cancel.addEventListener('click', () => onCancel());
    const saveButton = createElIn(this.doc, 'button');
    saveButton.type = 'button';
    saveButton.className = 'ot-cell-editor-btn ot-cell-editor-save tend-bases-btn';
    saveButton.setAttribute('data-tend-cell-save', '');
    saveButton.textContent = t('common.save');
    saveButton.addEventListener('click', () => onSave());
    actions.append(cancel, saveButton);
    body.appendChild(actions);
  }

  private openCellEditor(
    task: Task,
    field: string,
    anchor: HTMLElement,
    build: (body: HTMLElement, close: () => void, save: (patch: TaskCellPatch) => void) => void,
  ): void {
    this.closePopover();
    const root = this.root;
    if (!root) return;
    const editor = createDivIn(this.doc);
    editor.className = 'ot-cell-editor tend-bases-popover';
    this.themePopover(editor);
    editor.setAttribute('data-tend-cell-editor', field);
    editor.setAttribute('data-id', task.id);
    editor.setAttribute('role', 'dialog');
    editor.setAttribute('aria-label', t('common.edit'));
    const body = createDivIn(this.doc);
    body.className = 'ot-cell-editor-body';
    editor.appendChild(body);
    root.appendChild(editor);

    let closed = false;
    let saving = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      this.doc.removeEventListener('pointerdown', onPointerDown, true);
      this.doc.removeEventListener('keydown', onKeyDown, true);
      releaseScroll?.();
      releaseScroll = null;
      editor.remove();
      if (this.activePopover?.element === editor) this.activePopover = null;
    };
    let releaseScroll: (() => void) | null = null;
    const onPointerDown = (event: Event): void => {
      const target = event.target as Node | null;
      if (target && editor.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const save = (patch: TaskCellPatch): void => {
      if (saving) return;
      saving = true;
      close();
      void this.savePatch(task, patch);
    };
    this.activePopover = { element: editor, close };
    this.doc.addEventListener('pointerdown', onPointerDown, true);
    this.doc.addEventListener('keydown', onKeyDown, true);
    releaseScroll = bindPopoverDismiss({
      doc: this.doc,
      el: editor,
      onClose: close,
      closeOnScroll: true,
    });
    build(body, close, save);
    positionAnchoredPopover(this.doc, anchor, editor);
  }

  private cellMenuOption(value: string, label: string, selected: boolean): HTMLButtonElement {
    const button = createElIn(this.doc, 'button');
    button.type = 'button';
    button.className = `ot-cell-option tend-bases-option${selected ? ' is-selected selected' : ''}`;
    button.setAttribute('role', 'option');
    button.setAttribute('data-tend-cell-option', '');
    button.setAttribute('data-tend-option-value', value);
    button.setAttribute('data-value', value);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-selected', selected ? 'true' : 'false');
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    button.textContent = label;
    return button;
  }

  private openCellDropdown(
    task: Task,
    field: string,
    anchor: HTMLElement,
    build: (
      menu: HTMLElement,
      close: () => void,
      save: (patch: TaskCellPatch) => void,
    ) => void,
  ): void {
    // 同一单元格再次点击：关闭（与 Table 一致）。
    if (this.activePopover?.anchor === anchor) {
      this.closePopover();
      return;
    }
    this.closePopover();
    const root = this.root;
    if (!root) return;
    const menu = createDivIn(this.doc);
    menu.className = 'ot-cell-menu tend-bases-popover';
    this.themePopover(menu);
    menu.setAttribute('data-tend-cell-menu', field);
    menu.setAttribute('data-tend-field', field);
    menu.setAttribute('data-id', task.id);
    menu.setAttribute('role', 'listbox');
    menu.setAttribute(
      'aria-label',
      field === 'quadrant'
        ? t('editor.quadrant')
        : field === 'status'
          ? t('table.col.status')
          : t('editor.taskType'),
    );
    root.appendChild(menu);

    let closed = false;
    let saving = false;
    let detach: () => void = () => {};
    const close = (): void => {
      if (closed) return;
      closed = true;
      detach();
      menu.remove();
      if (this.activePopover?.element === menu) this.activePopover = null;
    };
    const onDocPointerDown = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    };
    const onDocClick = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    };
    const onDocKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus?.();
    };
    let releaseScroll: (() => void) | null = null;
    detach = (): void => {
      this.doc.removeEventListener('pointerdown', onDocPointerDown, true);
      this.doc.removeEventListener('click', onDocClick, true);
      this.doc.removeEventListener('keydown', onDocKeyDown, true);
      releaseScroll?.();
      releaseScroll = null;
    };
    const save = (patch: TaskCellPatch): void => {
      if (saving) return;
      saving = true;
      close();
      void this.savePatch(task, patch);
    };
    this.activePopover = { element: menu, anchor, close };
    this.doc.addEventListener('pointerdown', onDocPointerDown, true);
    this.doc.addEventListener('click', onDocClick, true);
    this.doc.addEventListener('keydown', onDocKeyDown, true);
    releaseScroll = bindPopoverDismiss({
      doc: this.doc,
      el: menu,
      onClose: close,
      closeOnScroll: true,
    });
    build(menu, close, save);
    positionAnchoredPopover(this.doc, anchor, menu);
  }

  private async savePatch(task: Task, patch: TaskCellPatch): Promise<void> {
    const repository = this.repository();
    if (!repository) return;
    if (Object.keys(patch).length === 0) {
      this.render();
      return;
    }
    try {
      await repository.updateTask(task.id, patch as Partial<Task>, task.raw);
    } catch (error) {
      this.toast?.show(
        t('editor.saveFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      await this.refresh();
    }
  }

  private async toggleTask(task: Task): Promise<void> {
    const repository = this.repository();
    if (!repository) return;
    const next: Task['status'] = task.status === 'done' ? 'open' : 'done';
    try {
      const maybeToggle = repository as TendRepository & {
        toggleTask?: (id: string, expectedRaw?: string) => Promise<Task>;
        setTaskCompleted?: (
          id: string,
          completed: boolean,
          expectedRaw?: string,
        ) => Promise<Task>;
      };
      if (typeof maybeToggle.toggleTask === 'function') {
        await maybeToggle.toggleTask(task.id, task.raw);
      } else if (typeof maybeToggle.setTaskCompleted === 'function') {
        await maybeToggle.setTaskCompleted(task.id, next === 'done', task.raw);
      } else {
        await repository.updateTask(task.id, { status: next }, task.raw);
      }
      this.toast?.show(
        next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'),
      );
    } catch (error) {
      this.toast?.show(
        t(next === 'done' ? 'todo.toast.completeFailed' : 'todo.toast.restoreFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      await this.refresh();
    }
  }

  private openTitleEditor(task: Task, anchor: HTMLElement): void {
    this.openCellEditor(task, 'title', anchor, (body, close, save) => {
      const input = createElIn(this.doc, 'input');
      input.type = 'text';
      input.className = 'tend-input ot-cell-input';
      input.value = task.title;
      input.setAttribute('data-tend-field', 'title');
      input.setAttribute('aria-label', t('editor.title'));
      const error = createElIn(this.doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      body.append(input, error);
      const submit = (): void => {
        const title = sanitizeTitle(input.value);
        if (!title) {
          error.textContent = t('editor.titleRequired');
          error.hidden = false;
          input.classList.add('tend-input-error');
          input.focus();
          return;
        }
        if (title === task.title) {
          close();
          return;
        }
        save({ title });
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit();
        }
      });
      this.addPopoverActions(body, submit, close);
      input.focus();
      input.select?.();
    });
  }

  private openEstimateEditor(task: Task, anchor: HTMLElement): void {
    this.openCellEditor(task, 'estimatedMinutes', anchor, (body, close, save) => {
      const input = createElIn(this.doc, 'input');
      input.type = 'number';
      input.className = 'tend-input ot-cell-input';
      input.min = '1';
      input.step = '1';
      input.placeholder = t('editor.estimatePlaceholder');
      input.value =
        task.estimatedMinutes === undefined ? '' : String(task.estimatedMinutes);
      input.setAttribute('data-tend-field', 'estimatedMinutes');
      input.setAttribute('aria-label', t('editor.estimate'));
      const error = createElIn(this.doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      body.append(input, error);
      const submit = (): void => {
        const text = input.value.trim();
        let next: number | null = null;
        if (text) {
          const value = Number(text);
          if (!Number.isInteger(value) || value <= 0) {
            error.textContent = t('editor.estimatePositive');
            error.hidden = false;
            input.classList.add('tend-input-error');
            input.focus();
            return;
          }
          next = value;
        }
        if (next === (task.estimatedMinutes ?? null)) {
          close();
          return;
        }
        save({ estimatedMinutes: next });
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit();
        }
      });
      this.addPopoverActions(body, submit, close);
      input.focus();
      input.select?.();
    });
  }

  private openQuadrantMenu(task: Task, anchor: HTMLElement): void {
    const current = task.quadrant ?? '';
    this.openCellDropdown(task, 'quadrant', anchor, (menu, close, save) => {
      const entries: Array<[string, string]> = [
        ['', t('editor.unclassified')],
        ...QUADRANTS.map((quadrant): [string, string] => [quadrant, quadrantLabel(quadrant)]),
      ];
      for (const [value, label] of entries) {
        const button = this.cellMenuOption(value, label, value === current);
        button.setAttribute('data-tend-quadrant-option', value);
        if (value) button.setAttribute('data-quadrant', value);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          const next = (value || null) as Quadrant | null;
          if (next === (task.quadrant ?? null)) {
            close();
            return;
          }
          save({ quadrant: next });
        });
        menu.appendChild(button);
      }
    });
  }

  private openStatusMenu(task: Task, anchor: HTMLElement): void {
    const current = basesTaskStatus(task);
    this.openCellDropdown(task, 'status', anchor, (menu, close, save) => {
      for (const status of BASES_TASK_STATUSES) {
        const button = this.cellMenuOption(
          status,
          t(`bases.status.${status}`),
          status === current,
        );
        button.setAttribute('data-tend-status-option', status);
        button.setAttribute('data-status', status);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          if (status === current) {
            close();
            return;
          }
          save({ ...statusPatchFor(task, status) });
        });
        menu.appendChild(button);
      }
    });
  }

  private openTypeMenu(task: Task, anchor: HTMLElement): void {
    const current = sanitizeTaskType(task.taskType) ?? '';
    this.openCellDropdown(task, 'taskType', anchor, (menu, close, save) => {
      const optionsWrap = createDivIn(this.doc);
      optionsWrap.className = 'ot-cell-menu-options';
      const addOption = (value: string, label: string): void => {
        const button = this.cellMenuOption(value, label, value === current);
        button.setAttribute('data-tend-type-option', value);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          if (value === current) {
            close();
            return;
          }
          save({ taskType: value || null });
        });
        optionsWrap.appendChild(button);
      };
      addOption('', t('editor.taskTypeNone'));
      const types = collectTaskTypes(this.tasks);
      if (current && !types.includes(current)) types.push(current);
      for (const type of types) addOption(type, type);
      menu.appendChild(optionsWrap);

      const inputRow = createDivIn(this.doc);
      inputRow.className = 'ot-cell-menu-inputrow';
      const input = createElIn(this.doc, 'input');
      input.type = 'text';
      input.className = 'tend-input ot-cell-input ot-cell-type-input';
      input.placeholder = t('editor.taskTypePlaceholder');
      input.setAttribute('data-tend-type-input', '');
      input.setAttribute('data-tend-field', 'taskTypeInput');
      input.setAttribute('aria-label', t('editor.taskTypeCustom'));
      input.setAttribute('autocomplete', 'off');
      const confirm = createElIn(this.doc, 'button');
      confirm.type = 'button';
      confirm.className = 'ot-cell-editor-btn ot-cell-editor-save ot-cell-menu-confirm tend-bases-btn';
      confirm.textContent = t('common.confirm');
      confirm.setAttribute('data-tend-type-confirm', '');
      confirm.setAttribute('data-tend-cell-save', '');
      const submitType = (): void => {
        const next = sanitizeTaskType(input.value) ?? '';
        if (next === current) {
          close();
          return;
        }
        save({ taskType: next || null });
      };
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        submitType();
      });
      confirm.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        submitType();
      });
      inputRow.append(input, confirm);
      menu.appendChild(inputRow);
      input.focus();
    });
  }

  private openProjectEditor(task: Task, anchor: HTMLElement): void {
    this.openCellEditor(task, 'projectId', anchor, (body, close, save) => {
      const select = createElIn(this.doc, 'select');
      select.className = 'tend-select ot-cell-select';
      select.setAttribute('data-tend-field', 'projectId');
      select.setAttribute('aria-label', t('editor.project'));
      const addOption = (value: string, label: string): void => {
        const option = createElIn(this.doc, 'option');
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
      };
      addOption('', t('editor.noProject'));
      const known = new Set<string>();
      for (const project of this.projects) {
        if (!project.slug || known.has(project.slug)) continue;
        known.add(project.slug);
        addOption(project.slug, project.name);
      }
      if (task.projectId && !known.has(task.projectId)) {
        known.add(task.projectId);
        addOption(task.projectId, t('editor.noProjectNote', { slug: task.projectId }));
      }
      select.value = task.projectId ?? '';
      const commit = (): void => {
        const next = select.value || null;
        if (next === (task.projectId ?? null)) {
          close();
          return;
        }
        save({ projectId: next });
      };
      select.addEventListener('change', commit);
      body.appendChild(select);
      this.addPopoverActions(body, commit, close);
      select.focus();
    });
  }

  private openIconEditor(task: Task, anchor: HTMLElement): void {
    this.openCellEditor(task, 'taskIcon', anchor, (body, close, save) => {
      const picker = createTaskIconPicker(this.doc, task.taskIcon ?? null, (next) => {
        if (next === (task.taskIcon ?? null)) {
          close();
          return;
        }
        save({ taskIcon: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskIcon');
      body.appendChild(picker.element);
      this.addPopoverActions(body, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  private openColorEditor(task: Task, anchor: HTMLElement): void {
    this.openCellEditor(task, 'taskColor', anchor, (body, close, save) => {
      const picker = createTaskColorPicker(this.doc, task.taskColor ?? null, (next) => {
        if (next === (task.taskColor ?? null)) {
          close();
          return;
        }
        save({ taskColor: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskColor');
      body.appendChild(picker.element);
      this.addPopoverActions(body, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  private openDateColumnEditor(
    task: Task,
    field: 'scheduledDate' | 'dueDate',
    anchor: HTMLElement,
  ): void {
    const label = field === 'dueDate' ? t('editor.due') : t('editor.scheduled');
    this.openCellEditor(task, field, anchor, (body, close, save) => {
      const current = task[field] ?? null;
      const error = createElIn(this.doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      const commit = (rawValue: string, picked: boolean): void => {
        const text = rawValue.trim();
        let next: string | null = null;
        if (text) {
          if (picked && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
            next = text;
          } else {
            const parsed = parseNaturalDateInput(text, this.today);
            if (!parsed.ok || !parsed.date) {
              error.textContent = parsed.message ?? t('editor.dateUnknown');
              error.hidden = false;
              return;
            }
            if (field === 'scheduledDate' && parsed.dueMarker) {
              error.textContent = t('editor.planDateHint');
              error.hidden = false;
              return;
            }
            next = parsed.date;
          }
        }
        if (next === current) {
          close();
          return;
        }
        save(field === 'dueDate' ? { dueDate: next } : { scheduledDate: next });
      };
      const picker = createDatePicker({
        doc: this.doc,
        label,
        value: current ?? '',
        today: this.today,
        clearable: true,
        inputClass: 'tend-input ot-cell-input',
        placeholder: t('editor.duePlaceholder'),
        inputMode: 'text',
        inputAttributes: { 'data-tend-field': field },
        onChange: (value, source) => {
          if (source === 'pick' || source === 'clear') {
            error.hidden = true;
            commit(value, source === 'pick');
          }
        },
      });
      picker.input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const value = picker.getValue().trim();
        commit(value, /^\d{4}-\d{2}-\d{2}$/.test(value));
      });
      body.append(picker.element, error);
      this.addPopoverActions(body, () => commit(picker.getValue(), false), close);
      picker.open();
      picker.input.focus();
    });
  }

  private openFullEditor(task: Task): void {
    this.closePopover();
    const root = this.root;
    const repository = this.repository();
    if (!root || !repository) return;
    openTaskEditor(
      task,
      this.projects,
      {
        doc: this.doc,
        openModal: (options) => {
          const handle = openModal({ ...options, container: root, doc: this.doc });
          this.activeModal = handle;
          return handle;
        },
        toast: (message) => this.toast?.show(message),
        repository,
        listMarkdownFiles: () =>
          (this.host.listMarkdownFiles?.() ?? []).map((path) => ({ path })),
        resolveLink: (linkpath, sourcePath) =>
          this.host.resolveLink?.(linkpath, sourcePath) ?? null,
        openFile: (path) => this.host.openFile?.(path) ?? Promise.resolve(false),
        today: this.today,
        taskTypes: collectTaskTypes(this.tasks),
      },
      () => void this.refresh(),
    );
  }

  private async deleteTask(task: Task): Promise<void> {
    const repository = this.repository();
    const root = this.root;
    if (!repository || !root) return;
    const titleText = task.title || t('todo.untitled');
    const confirmed = await confirmDialog({
      container: root,
      doc: this.doc,
      title: t('todo.action.deleteTask'),
      message: t('todo.confirm.deleteTaskMessage', { title: titleText }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await repository.deleteTask(task.id);
      this.toast?.show(t('todo.toast.taskDeleted', { title: titleText }));
    } catch (error) {
      this.toast?.show(
        t('todo.toast.deleteFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      await this.refresh();
    }
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.refreshToken += 1;
    this.closePopover();
    try {
      this.activeModal?.close();
    } catch {
      // 模态可能已由用户关闭。
    }
    this.activeModal = null;
    this.unsubscribeRepository?.();
    this.unsubscribeRepository = null;
    this.subscribedRepository = null;
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.skin?.destroy();
    this.skin = null;
    const cleanups = this.cssCleanups.splice(0);
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // 忽略卸载后的清理异常。
      }
    }
    this.toast?.destroy();
    this.toast = null;
    this.root?.remove();
    this.root = null;
    this.tbody = null;
    this.foot = null;
    this.loadingEl = null;
  }
}

export const BasesTasksView = TendBasesTasksView;
export type BasesControllerLike = BasesViewControllerLike;

export function createTendBasesTasksView(
  controller: BasesViewControllerLike,
  containerEl: HTMLElement,
  host?: BasesTasksHost,
): TendBasesTasksView {
  return new TendBasesTasksView(controller, containerEl, host);
}

export type BasesTaskSortOption = BasesTaskSort;
export type BasesTaskQuadrantOption = BasesTaskQuadrantFilter;
export type { BasesEntryLike } from '../model/basesTasks';
export default TendBasesTasksView;

export const createBasesTasksView = createTendBasesTasksView;
