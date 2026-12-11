/**
 * 搜索面板（F-124–F-126）与视图跳转面板（F-127）。
 *
 * 两者共用同一个遮罩形状：顶部 12vh、560px 卡片、点遮罩关闭、Esc 关闭。
 * 面板只通过传入的 Repository 读任务，不缓存、不写盘；
 * 选中任务后由调用方切到四象限并登记定位请求（见 model/locate.ts）。
 */
import type { Task } from '../model/types';
import { setIcon, createDivIn, createSpanIn, createElIn } from './dom';
import type { TendRepository } from '../model/repository';
import { VIEWS, type ViewId } from '../router';
import { quadrantMeta } from '../model/todo';
import { t } from '../i18n';

export interface SearchPanelOptions {
  /** 面板挂载宿主，通常是 `.tend-root`。 */
  container: HTMLElement;
  repository: TendRepository;
  /** 选中某条任务：调用方负责切视图与定位（面板自己已关闭）。 */
  onSelect(task: Task): void;
  onClose?: () => void;
  doc?: Document;
}

export interface PalettePanelOptions {
  container: HTMLElement;
  /** 选择某个视图（面板自己已关闭）。 */
  onSelect(view: ViewId): void;
  onClose?: () => void;
  doc?: Document;
}

export interface PanelHandle {
  readonly root: HTMLElement;
  close(): void;
  readonly isOpen: boolean;
}

/** 空查询时展示的任务条数（F-124）。 */
export const SEARCH_PREVIEW_COUNT = 6;

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.4 15.4L20.5 20.5"/></svg>';

interface ScrimParts {
  scrim: HTMLElement;
  card: HTMLElement;
  /** 关闭面板；会调用注册过的 teardown。 */
  close(): void;
  /** 注册关闭时的额外清理（移除捕获阶段监听等）。 */
  onTeardown(fn: () => void): void;
  handle: PanelHandle;
  /** 设置关闭回调（external onClose）。 */
  setOnClose(fn: (() => void) | undefined): void;
}

/** 建一个共享的遮罩 + 卡片，Esc / 点遮罩都能关。 */
function createScrim(doc: Document, container: HTMLElement, label: string): ScrimParts {
  const scrim = createDivIn(doc);
  scrim.className = 'tend-panel';
  scrim.setAttribute('role', 'dialog');
  scrim.setAttribute('aria-modal', 'true');
  scrim.setAttribute('aria-label', label);

  const card = createDivIn(doc);
  card.className = 'tend-panel-card';
  scrim.appendChild(card);
  container.appendChild(scrim);

  const teardowns: Array<() => void> = [];
  let onClose: (() => void) | undefined;
  let open = true;

  const handle: PanelHandle = {
    root: scrim,
    close(): void {
      if (!open) return;
      open = false;
      while (teardowns.length) {
        try {
          teardowns.pop()?.();
        } catch {
          // 清理失败不影响关闭
        }
      }
      scrim.remove();
      onClose?.();
    },
    get isOpen(): boolean {
      return open;
    },
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    handle.close();
  };
  // 捕获阶段先于壳的 Esc（壳只收起导航下拉），保证 Esc 只关面板
  doc.addEventListener('keydown', onKeydown, true);
  teardowns.push(() => doc.removeEventListener('keydown', onKeydown, true));

  scrim.addEventListener('click', (event) => {
    if (event.target === scrim) handle.close();
  });

  return {
    scrim,
    card,
    close: () => handle.close(),
    onTeardown: (fn) => teardowns.push(fn),
    handle,
    setOnClose: (fn) => {
      onClose = fn;
    },
  };
}

/** 打开搜索面板。 */
export function openSearchPanel(options: SearchPanelOptions): PanelHandle {
  const doc = options.doc ?? options.container.ownerDocument ?? activeDocument;
  const parts = createScrim(doc, options.container, t('ui.search.title'));
  if (options.onClose) {
    parts.setOnClose(options.onClose);
    parts.onTeardown(() => options.onClose?.());
  }

  const head = createDivIn(doc);
  head.className = 'tend-panel-head';
  const icon = createSpanIn(doc);
  icon.className = 'tend-panel-ico';
  setIcon(icon, SEARCH_ICON);
  const input = createElIn(doc, 'input');
  input.type = 'text';
  input.className = 'tend-panel-input';
  input.placeholder = t('ui.search.placeholder');
  input.setAttribute('aria-label', t('ui.search.placeholder'));
  input.spellcheck = false;
  head.append(icon, input);

  const results = createDivIn(doc);
  results.className = 'tend-panel-results';
  results.setAttribute('role', 'listbox');

  const foot = createDivIn(doc);
  foot.className = 'tend-panel-foot';
  foot.textContent = t('ui.search.footer');

  parts.card.append(head, results, foot);
  input.focus();

  let tasks: Task[] = [];
  let projectNames = new Map<string, string>();

  const hitsFor = (query: string): Task[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return tasks.slice(0, SEARCH_PREVIEW_COUNT);
    return tasks.filter((task) => task.title.toLowerCase().includes(needle));
  };

  const select = (task: Task | undefined): void => {
    if (!task) return;
    parts.close();
    options.onSelect(task);
  };

  const paint = (): void => {
    if (!parts.handle.isOpen) return;
    results.textContent = '';
    const hits = hitsFor(input.value);
    if (!hits.length) {
      const empty = createDivIn(doc);
      empty.className = 'tend-panel-empty';
      empty.textContent = t('ui.search.empty');
      results.appendChild(empty);
      return;
    }
    for (const task of hits) {
      const row = createElIn(doc, 'button');
      row.type = 'button';
      row.className = 'tend-sitem';
      row.setAttribute('role', 'option');
      row.setAttribute('data-tend-search-task', task.id);

      const mark = createSpanIn(doc);
      mark.className = 'tend-sitem-mark';
      mark.setAttribute('data-status', task.status);
      mark.textContent = task.status === 'done' ? '✓' : '○';

      const title = createSpanIn(doc);
      title.className = 'tend-sitem-title';
      title.textContent = task.title || t('ui.search.untitled');

      row.append(mark, title);

      if (task.quadrant) {
        const pill = createSpanIn(doc);
        pill.className = 'tend-sitem-pill';
        pill.textContent = quadrantMeta(task.quadrant).short;
        row.appendChild(pill);
      }
      const name = task.projectId ? projectNames.get(task.projectId) ?? task.projectId : '';
      if (name) {
        const pill = createSpanIn(doc);
        pill.className = 'tend-sitem-pill tend-sitem-pill-project';
        pill.textContent = name;
        row.appendChild(pill);
      }

      row.addEventListener('click', () => select(task));
      results.appendChild(row);
    }
    results.querySelector<HTMLElement>('.tend-sitem')?.classList.add('tend-sitem-first');
  };

  input.addEventListener('input', paint);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      select(hitsFor(input.value)[0]);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const rows = [...results.querySelectorAll<HTMLElement>('.tend-sitem')];
      if (!rows.length) return;
      const index = rows.indexOf(doc.activeElement as HTMLElement);
      const next =
        event.key === 'ArrowDown'
          ? Math.min(rows.length - 1, index + 1)
          : Math.max(0, index <= 0 ? 0 : index - 1);
      rows[next]?.focus();
    }
  });

  // 数据：一次读完任务与项目，避免面板打开时闪烁
  void (async () => {
    try {
      const [list, projects] = await Promise.all([
        options.repository.listTasks(),
        typeof options.repository.listProjects === 'function'
          ? options.repository.listProjects()
          : Promise.resolve([]),
      ]);
      if (!parts.handle.isOpen) return;
      tasks = list;
      projectNames = new Map(projects.map((project) => [project.slug, project.name]));
      paint();
    } catch (error) {
      if (!parts.handle.isOpen) return;
      results.textContent = '';
      const failed = createDivIn(doc);
      failed.className = 'tend-panel-empty';
      failed.textContent = t('ui.search.failed', { error: (error as Error).message });
      results.appendChild(failed);
    }
  })();

  return parts.handle;
}

/** 打开视图跳转面板（F-127）：10 个视图全部可跳。 */
export function openViewPalette(options: PalettePanelOptions): PanelHandle {
  const doc = options.doc ?? options.container.ownerDocument ?? activeDocument;
  const parts = createScrim(doc, options.container, t('ui.palette.title'));
  if (options.onClose) parts.onTeardown(() => options.onClose?.());

  const head = createDivIn(doc);
  head.className = 'tend-panel-head tend-panel-head-static';
  head.textContent = t('ui.palette.title');

  const list = createDivIn(doc);
  list.className = 'tend-panel-results';
  list.setAttribute('role', 'listbox');

  for (const view of VIEWS) {
    const row = createElIn(doc, 'button');
    row.type = 'button';
    row.className = 'tend-pitem';
    row.setAttribute('role', 'option');
    row.setAttribute('data-tend-palette-view', view.id);
    const title = createSpanIn(doc);
    title.className = 'tend-pitem-title';
    title.textContent = view.title;
    const hint = createSpanIn(doc);
    hint.className = 'tend-pitem-hint';
    hint.textContent = view.hint;
    row.append(title, hint);
    row.addEventListener('click', () => {
      parts.close();
      options.onSelect(view.id);
    });
    list.appendChild(row);
  }

  parts.card.append(head, list);
  list.querySelector<HTMLElement>('.tend-pitem')?.focus();
  return parts.handle;
}
