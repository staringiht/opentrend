/**
 * 「今日焦点卡」可复用组件（0.8）：首页 / Dashboard / 日待办顶部共用。
 *
 * 展示今日最重要的 3 件事（可一键切换完整列表），支持勾选、顶部预计总时长与
 * 完成进度、顶部右侧切换按钮与全局 F 快捷键切换。行内 Hover 快捷操作由
 * 调用方通过 `onRowMount` 挂载（0.8 任务行快捷操作模块）。
 */
import type { Project, Task } from '../model/types';
import { buildTodayFocus, formatFocusDuration, focusItemsForMode, type TodayFocusData, type TodayFocusItem } from '../model/todayFocus';
import { formatEstimateLabel, resolveProject } from '../model/todo';
import { applyCssProps, createDivIn, createElIn, createSpanIn, setIcon } from './dom';
import { t } from '../i18n';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const TARGET_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.4"/>' +
  '<path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6"/></svg>';

export type TodayFocusMode = 'focus' | 'all';

export interface TodayFocusCardOptions {
  container: HTMLElement;
  doc?: Document;
  tasks?: readonly Task[];
  projects?: readonly Project[];
  today?: string;
  mode?: TodayFocusMode;
  onToggle(task: Task): void | Promise<void>;
  onModeChange?(mode: TodayFocusMode): void;
  /** 重绘清空列表前调用，用于清理即将脱离 DOM 的旧行扩展（如快捷操作绑定）。 */
  onBeforeRender?(container: HTMLElement): void;
  /** 行挂载后的扩展入口（任务行 Hover 快捷操作等）。 */
  onRowMount?(row: HTMLElement, task: Task, rerender: () => void): void;
  toast?(message: string): void;
}

export interface TodayFocusCardHandle {
  readonly element: HTMLElement;
  update(options: { tasks?: readonly Task[]; projects?: readonly Project[]; today?: string }): void;
  setMode(mode: TodayFocusMode): void;
  toggleMode(): void;
  getMode(): TodayFocusMode;
  rerender(): void;
  destroy(): void;
}

const QUADRANT_LABEL_KEYS = {
  Q1: 'todo.quadrant.q1.title',
  Q2: 'todo.quadrant.q2.title',
  Q3: 'todo.quadrant.q3.title',
  Q4: 'todo.quadrant.q4.title',
} as const;

export function mountTodayFocusCard(options: TodayFocusCardOptions): TodayFocusCardHandle {
  const doc = options.doc ?? options.container.ownerDocument;
  let tasks: readonly Task[] = options.tasks ? [...options.tasks] : [];
  let projects: readonly Project[] = options.projects ? [...options.projects] : [];
  let today = options.today ?? '';
  let mode: TodayFocusMode = options.mode ?? 'focus';
  let data: TodayFocusData = buildTodayFocus(tasks, today);
  let destroyed = false;

  const element = createElIn(doc, 'section');
  element.className = 'hpanel tend-today-focus';
  element.setAttribute('data-tend-today-focus', '');
  element.setAttribute('aria-label', t('todayFocus.aria'));
  options.container.appendChild(element);

  const head = createDivIn(doc);
  head.className = 'tend-today-focus-head';
  const titleWrap = createDivIn(doc);
  titleWrap.className = 'tend-today-focus-titlewrap';
  const titleIcon = createSpanIn(doc);
  titleIcon.className = 'tend-today-focus-icon';
  setIcon(titleIcon, TARGET_ICON);
  const title = createElIn(doc, 'h2');
  title.className = 'tend-today-focus-title';
  titleWrap.append(titleIcon, title);

  const meta = createSpanIn(doc);
  meta.className = 'tend-today-focus-meta';
  meta.setAttribute('data-tend-focus-meta', '');

  const toggle = createElIn(doc, 'button');
  toggle.type = 'button';
  toggle.className = 'tend-today-focus-toggle';
  toggle.setAttribute('data-tend-focus-toggle', '');
  toggle.addEventListener('click', () => handle.toggleMode());

  head.append(titleWrap, meta, toggle);

  const progress = createDivIn(doc);
  progress.className = 'tend-today-focus-progress';
  const track = createDivIn(doc);
  track.className = 'tend-today-focus-track';
  track.setAttribute('data-tend-focus-track', '');
  const fill = createDivIn(doc);
  fill.className = 'tend-today-focus-fill';
  track.appendChild(fill);
  const pct = createSpanIn(doc);
  pct.className = 'tend-today-focus-pct';
  progress.append(track, pct);

  const list = createDivIn(doc);
  list.className = 'tend-today-focus-list';
  list.setAttribute('role', 'list');

  element.append(head, progress, list);

  function render(): void {
    if (destroyed) return;
    data = buildTodayFocus(tasks, today);
    const items = focusItemsForMode(data, mode);
    const summary = mode === 'all' ? data.allSummary : data.focusSummary;
    const modeLabel = t(mode === 'all' ? 'todayFocus.mode.all' : 'todayFocus.mode.focus');
    title.textContent = t(mode === 'all' ? 'todayFocus.titleAll' : 'todayFocus.title');
    meta.textContent = t('todayFocus.meta', {
      mode: modeLabel,
      count: summary.count,
      duration: formatFocusDuration(summary.totalMinutes),
      done: summary.completedCount,
      total: summary.count,
    });
    toggle.textContent = t(
      mode === 'all' ? 'todayFocus.switch.focus' : 'todayFocus.switch.all',
    );
    toggle.setAttribute('aria-pressed', mode === 'all' ? 'true' : 'false');
    toggle.setAttribute('title', t('todayFocus.toggleTitle'));
    applyCssProps(track, { '--tend-focus-progress': String(summary.percent) });
    pct.textContent = `${summary.percent}%`;
    element.setAttribute('data-tend-focus-mode', mode);
    element.setAttribute('data-tend-focus-count', String(summary.count));

    options.onBeforeRender?.(list);
    list.textContent = '';
    if (!items.length) {
      const empty = createDivIn(doc);
      empty.className = 'tend-today-focus-empty';
      empty.textContent = t('todayFocus.empty');
      list.appendChild(empty);
      return;
    }
    for (const item of items) list.appendChild(buildRow(item));
  }

  function buildRow(item: TodayFocusItem): HTMLElement {
    const task = item.task;
    const row = createElIn(doc, 'article');
    row.className = 'tend-today-focus-row';
    row.setAttribute('data-tend-focus-task', task.id);
    row.setAttribute('data-tend-task', task.id);
    row.setAttribute('role', 'listitem');
    if (task.status === 'done') row.classList.add('tend-today-focus-row-done');

    const checkbox = createElIn(doc, 'button');
    checkbox.type = 'button';
    checkbox.className = 'tend-today-focus-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('data-tend-focus-check', task.id);
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('todo.aria.uncompleteTask', { title: task.title || t('todo.untitled') })
        : t('todo.aria.completeTask', { title: task.title || t('todo.untitled') }),
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void options.onToggle(task);
    });

    const main = createDivIn(doc);
    main.className = 'tend-today-focus-main';
    const titleEl = createDivIn(doc);
    titleEl.className = 'tend-today-focus-tasktitle';
    titleEl.textContent = task.title || t('todo.untitled');
    const metaRow = createDivIn(doc);
    metaRow.className = 'tend-today-focus-rowmeta';
    const taskQuadrant = task.quadrant;
    if (taskQuadrant) {
      const quadrant = createSpanIn(doc);
      quadrant.className = `tend-today-focus-q tend-today-focus-q-${taskQuadrant.toLowerCase()}`;
      quadrant.textContent = taskQuadrant;
      quadrant.setAttribute('title', t(QUADRANT_LABEL_KEYS[taskQuadrant]));
      metaRow.appendChild(quadrant);
    }
    const projectName = projectLabel(task.projectId, projects);
    if (projectName) {
      const project = createSpanIn(doc);
      project.className = 'tend-today-focus-project';
      project.textContent = projectName;
      metaRow.appendChild(project);
    }
    const estimate = formatEstimateLabel(task.estimatedMinutes);
    if (estimate) {
      const est = createSpanIn(doc);
      est.className = 'tend-today-focus-est';
      est.textContent = estimate;
      est.setAttribute('title', t('day.estimateTitle', { minutes: task.estimatedMinutes ?? 0 }));
      metaRow.appendChild(est);
    }
    main.append(titleEl, metaRow);
    row.append(checkbox, main);
    options.onRowMount?.(row, task, render);
    return row;
  }

  const onKeydown = (event: KeyboardEvent): void => {
    if (destroyed || !element.isConnected) return;
    if (event.key.toLowerCase() !== 'f') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTypingTarget(event.target) || isTypingTarget(doc.activeElement)) return;
    if (doc.querySelector('.tend-modal')) return;
    event.preventDefault();
    handle.toggleMode();
  };
  doc.addEventListener('keydown', onKeydown);

  const handle: TodayFocusCardHandle = {
    element,
    update(next): void {
      if (destroyed) return;
      if (next.tasks) tasks = [...next.tasks];
      if (next.projects) projects = [...next.projects];
      if (next.today) today = next.today;
      render();
    },
    setMode(next): void {
      if (mode === next) return;
      mode = next;
      render();
      options.onModeChange?.(mode);
    },
    toggleMode(): void {
      handle.setMode(mode === 'focus' ? 'all' : 'focus');
    },
    getMode(): TodayFocusMode {
      return mode;
    },
    rerender(): void {
      render();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      doc.removeEventListener('keydown', onKeydown);
      element.remove();
    },
  };

  render();
  return handle;
}

function projectLabel(projectId: string | undefined, projects: readonly Project[]): string {
  if (!projectId) return '';
  const found = resolveProject(projects, projectId);
  return found?.name ?? projectId;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const element = target as HTMLElement;
  const tag = element.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (element.isContentEditable) return true;
  return Boolean(element.closest?.('[contenteditable="true"], [contenteditable=""]'));
}
