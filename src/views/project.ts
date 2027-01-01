/**
 * 项目管理（F-71–F-108）。
 *
 * 布局对照 orig-B-topnav.html：内容区里再分左右两栏——212px 项目列表 + 主区；
 * 主区三个 Tab（任务视图 / 目标拆解 / 基本信息），选中项青色下划线。
 *
 * 数据边界：
 * - 项目、任务、目标全部走 `TendRepository`，订阅 onChange 刷新；
 * - 状态、颜色、排期、目标、完成勾选都是真实写回 frontmatter / 任务行；
 * - 删除先 `ctx.confirm` 二次确认，再走 Repository 的回收站，绝不直接抹掉；
 * - 天数、进度、时长、时间跨度全部由真实字段计算，缺数据时给空态而不是编造。
 *
 * 目标拆解（F-81–F-97）：
 * - 「任务视图」里是五层甘特泳道（周轴 + 小时轴 + 目标条 + 任务条 + 当前时间指针）；
 * - 「目标拆解」里是五层折叠卡与同层父子树；
 * - 两处共用排序 / 缩放 / 查看日状态，数据只有一份（本项目 Goals）。
 * - 目标只有 targetDate 是用户事实；跨日条的起点按层级窗口推断，条用半透明区分。
 */
import type { Goal, GoalLevel, Project, ProjectStatus, Task } from '../model/types';
import {
  GOAL_LEVEL_META,
  averageProgress,
  buildLevelTree,
  childLevelOf,
  clampProgress,
  dayIndexInWeek,
  goalLevelLabel,
  goalSpanInWeek,
  goalsOfProject,
  GANTT_AXIS_HEIGHT,
  GANTT_HOUR_HEIGHT,
  ganttColumnWidth,
  groupGoalsByLevel,
  mondayOf,
  nextGoalOrder,
  sortGoals,
  spanGeometry,
  stepZoom,
  taskSpanInWeek,
  weekDays,
  WEEKDAY_LABELS,
  type GoalNode,
  type GoalSortMode,
  type GoalSpan,
} from '../model/goals';
import {
  PROJECT_FILTERS,
  PROJECT_SWATCHES,
  countProjectsByStatus,
  createdDate,
  elapsedDays,
  filterProjects,
  formatCreatedAt,
  hasProjectReview,
  shiftReviewDate,
  formatDueDate,
  formatHours,
  formatProjectDate,
  nextProjectStatus,
  plannedHours,
  projectAnchorDate,
  projectColor,
  projectIdentifier,
  projectStatusLabel,
  projectTaskStats,
  remainingDays,
  sortProjectTasks,
  spanProgress,
  projectSpanDays,
  type ProjectFilter,
} from '../model/project';
import { formatEstimateLabel } from '../model/todo';
import { takeProjectJump } from '../model/jumpIntent';
import type { TendRepository } from '../model/repository';
import { isDateString, todayLocal } from '../storage/date';
import { t } from '../i18n';
import { createDatePicker, type DatePickerHandle } from '../ui/datePicker';
import { appendIcon, setIcon, setIconText, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import type { ViewContext, ViewRenderer } from './types';
import { createLoadingState, peekGoals, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';

const PROJECT_TASK_PAGE_SIZE = 100;

/** 三个 Tab（F-79）。 */
type ProjectTab = 'tasks' | 'goals' | 'info';

const TAB_LABELS: ReadonlyArray<{ id: ProjectTab; label: string }> = [
  { id: 'tasks', label: t('proj.tab.tasks') },
  { id: 'goals', label: t('proj.tab.goals') },
  { id: 'info', label: t('proj.tab.info') },
];

/** 与原型一致的项目图标。 */
const PROJECT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2.8" y="7.2" width="18.4" height="12.6" rx="2.6"/>' +
  '<path d="M8.6 7.2V5.6a2 2 0 0 1 2-2h2.8a2 2 0 0 1 2 2v1.6"/>' +
  '<path d="M2.8 12.6h18.4"/></svg>';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

const ARCHIVE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="4" width="17" height="5" rx="1.6"/>' +
  '<path d="M5.4 9v9.4a1.6 1.6 0 0 0 1.6 1.6h10a1.6 1.6 0 0 0 1.6-1.6V9"/>' +
  '<path d="M10 13h4"/></svg>';

const TRASH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6.6h16"/><path d="M9.4 6.6V4.8a1.4 1.4 0 0 1 1.4-1.4h2.4a1.4 1.4 0 0 1 1.4 1.4v1.8"/>' +
  '<path d="M6.4 6.6l.9 12.2a1.6 1.6 0 0 0 1.6 1.5h6.2a1.6 1.6 0 0 0 1.6-1.5l.9-12.2"/></svg>';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const SORT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M8 4.5v15M8 4.5L5 8M8 4.5l3 3.5"/><path d="M16 19.5v-15M16 19.5l3-3.5M16 19.5l-3-3.5"/></svg>';

/** 缩放组的两枚放大镜：原型 − / + 都在镜片里，不用纯文字减号加号。 */
const ZOOM_OUT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="10.6" cy="10.6" r="6.1"/><path d="M15.2 15.2L20.4 20.4"/><path d="M7.8 10.6h5.6"/></svg>';

const ZOOM_IN_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="10.6" cy="10.6" r="6.1"/><path d="M15.2 15.2L20.4 20.4"/>' +
  '<path d="M7.8 10.6h5.6M10.6 7.8v5.6"/></svg>';

const CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M8 3v3M16 3v3M3.5 9.5h17"/></svg>';

const CHEVRON_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';

const CHEV_DOWN_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';

const CHEV_RIGHT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>';

const INFO_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="8.4"/><path d="M12 10.6v6"/><circle cx="12" cy="7.8" r=".9" fill="currentColor"/></svg>';

const TASKS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M3.5 9h17M9.5 9v11.5"/></svg>';

const GOALS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.2" y="3.2" width="6.4" height="6.4" rx="1.6"/>' +
  '<rect x="14.4" y="14.4" width="6.4" height="6.4" rx="1.6"/>' +
  '<path d="M6.4 9.6v5.6a2 2 0 0 0 2 2h6"/></svg>';

const TAB_ICONS: Readonly<Record<ProjectTab, string>> = {
  tasks: TASKS_ICON,
  goals: GOALS_ICON,
  info: INFO_ICON,
};

const REVIEW_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.2"/><path d="M19.7 5.3v4.2h-4.2"/>' +
  '<path d="M12 8.4v4l2.6 1.6"/></svg>';

const FILTER_ICONS: Readonly<Record<ProjectFilter, string>> = {
  all:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3.2l8.4 4.4-8.4 4.4L3.6 7.6z"/><path d="M3.6 12.4l8.4 4.4 8.4-4.4"/>' +
    '<path d="M3.6 16.8l8.4 4.4 8.4-4.4"/></svg>',
  active: CHECK_ICON,
  archived: ARCHIVE_ICON,
  closed:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  review: REVIEW_ICON,
};

/** 渲染项目管理。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const now = (): Date => ctx.clock.now();
  let pendingProjectRef = takeProjectJump();
  let projectJumpTargetId: string | null = null;
  const state = {
    projects: [] as Project[],
    tasks: [] as Task[],
    goals: [] as Goal[],
    selectedId: null as string | null,
    filter: 'all' as ProjectFilter,
    tab: 'tasks' as ProjectTab,
    /** 上次算数用的今天；跨日要重算「该回顾」。 */
    lastToday: todayLocal(ctx.clock.now()),
    sidebar: true,
    disposed: false,
    loading: false,
    pendingReload: false,
    /** F-81：manual 保留录入顺序，level 按「层级 → order/日期」重排。 */
    goalSort: 'manual' as GoalSortMode,
    /** F-82：0.6–2.0，真实作用于甘特列宽。 */
    goalZoom: 1,
    /** F-83 / F-86：当前查看日；null 表示跟随真实今天。 */
    viewDate: null as string | null,
    /** F-93：默认展开年目标、周目标；仅内存状态，不落盘。 */
    goalOpen: new Set<GoalLevel>(['year', 'week']),
    /** F-90：甘特展开 / 收起。 */
    ganttCollapsed: false,
    /**
     * F-98：底部任务表默认收起。
     * 表仍是完整能力（5 列 / 勾选写回 / 二次确认都在），只是让画布先占满，
     * 由底部把手展开；表能力不能弱化，所以 DOM 始终在，仅切换 hidden。
     */
    taskTableOpen: false,
    visibleTaskLimit: PROJECT_TASK_PAGE_SIZE,
  };

  const root = createDivIn(doc);
  root.className = 'tend-project';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // 任务表抽屉的 aria-controls 需要一个文档内唯一 id（项目 id 带斜杠，不能直接用）。
  let taskTableSeq = 0;

  // F-89：当前甘特指针的时钟退订器；重绘 / 切 Tab / 卸载时统一释放，避免监听器泄漏。
  let ganttPointerCleanup: (() => void) | null = null;
  const stopGanttPointerClock = (): void => {
    ganttPointerCleanup?.();
    ganttPointerCleanup = null;
  };

  // ---- 骨架：左栏 + 主区 ----
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjwrap';

  const side = createElIn(doc, 'aside');
  side.className = 'tend-pjside';
  side.setAttribute('aria-label', t('proj.side.listAria'));

  const sideHead = createDivIn(doc);
  sideHead.className = 'tend-pjside-head';
  const sideIcon = createSpanIn(doc);
  sideIcon.className = 'tend-pjside-ico';
  setIcon(sideIcon, PROJECT_ICON);
  const sideTitle = createSpanIn(doc);
  sideTitle.className = 'tend-pjside-title';
  sideTitle.textContent = t('proj.title');
  const sideActions = createSpanIn(doc);
  sideActions.className = 'tend-pjside-acts';

  const addButton = iconButton(doc, 'tend-pjside-btn', t('proj.side.new'), PLUS_ICON);
  addButton.setAttribute('data-tend-project-add', '');
  const archiveButton = iconButton(doc, 'tend-pjside-btn', t('proj.side.archived'), ARCHIVE_ICON);
  const collapseButton = iconButton(doc, 'tend-pjside-btn', t('proj.side.collapse'), '−');
  sideActions.append(addButton, archiveButton, collapseButton);
  sideHead.append(sideIcon, sideTitle, sideActions);

  const filters = createDivIn(doc);
  filters.className = 'tend-pjfilters';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('proj.filterAria'));
  const filterButtons = new Map<ProjectFilter, HTMLButtonElement>();
  const filterCounts = new Map<ProjectFilter, HTMLElement>();
  for (const definition of PROJECT_FILTERS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-pjfilter';
    button.setAttribute('data-tend-filter', definition.id);
    const icon = createSpanIn(doc);
    icon.className = 'tend-pjfilter-ico';
    setIcon(icon, FILTER_ICONS[definition.id]);
    const label = createSpanIn(doc);
    label.className = 'tend-pjfilter-label';
    label.textContent = definition.label;
    const count = createElIn(doc, 'b');
    count.className = 'tend-pjfilter-count';
    count.textContent = '0';
    button.append(icon, label, count);
    button.addEventListener('click', () => {
      state.filter = definition.id;
      paint();
    });
    filters.appendChild(button);
    filterButtons.set(definition.id, button);
    filterCounts.set(definition.id, count);
  }

  const list = createDivIn(doc);
  list.className = 'tend-pjlist';
  list.setAttribute('data-tend-project-list', '');
  list.setAttribute('role', 'list');

  const listEmpty = createDivIn(doc);
  listEmpty.className = 'tend-pjlist-empty';
  listEmpty.hidden = true;

  side.append(sideHead, filters, list, listEmpty);

  const main = createElIn(doc, 'main');
  main.className = 'tend-pjmain';

  const tabsBar = createDivIn(doc);
  tabsBar.className = 'tend-ptabs';
  tabsBar.setAttribute('role', 'tablist');
  tabsBar.setAttribute('aria-label', t('proj.tabsAria'));

  const expandButton = iconButton(doc, 'tend-ptab-toggle', t('proj.side.expand'), '☰');
  expandButton.setAttribute('data-tend-project-expand', '');

  const tabButtons = new Map<ProjectTab, HTMLButtonElement>();
  for (const tab of TAB_LABELS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-ptab';
    button.setAttribute('role', 'tab');
    button.setAttribute('data-tend-tab', tab.id);
    const tabIcon = createSpanIn(doc);
    tabIcon.className = 'tend-ptab-ico';
    setIcon(tabIcon, TAB_ICONS[tab.id]);
    const tabLabel = createSpanIn(doc);
    tabLabel.textContent = tab.label;
    button.append(tabIcon, tabLabel);
    button.addEventListener('click', () => {
      state.tab = tab.id;
      paint();
    });
    tabsBar.appendChild(button);
    tabButtons.set(tab.id, button);
  }
  tabsBar.prepend(expandButton);

  const body = createDivIn(doc);
  body.className = 'tend-pjbody';

  main.append(tabsBar, body);
  wrap.append(side, main);
  root.appendChild(wrap);

  // ---- 折叠 / 展开左栏（F-72） ----
  const setSidebar = (visible: boolean): void => {
    state.sidebar = visible;
    wrap.classList.toggle('tend-pjwrap-collapsed', !visible);
    side.hidden = !visible;
    expandButton.hidden = visible;
    collapseButton.setAttribute('aria-expanded', visible ? 'true' : 'false');
  };
  collapseButton.addEventListener('click', () => setSidebar(false));
  expandButton.addEventListener('click', () => setSidebar(true));
  archiveButton.addEventListener('click', () => {
    state.filter = 'archived';
    paint();
  });
  addButton.addEventListener('click', () => openCreateModal());

  // ---- Toast ----
  const toast = (message: string): void => ctx.toast.show(message);

  // ---- 数据加载 ----
  const repository = (): TendRepository | null => getRepository(ctx);

  const refresh = async (): Promise<void> => {
    const repo = repository();
    if (!repo) {
      loadingState.clear();
      return;
    }
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    try {
      const [projects, tasks, goals] = await Promise.all([
        repo.listProjects(),
        repo.listTasks(),
        repo.listGoals(),
      ]);
      if (state.disposed) return;
      state.projects = projects;
      state.tasks = tasks;
      state.goals = goals;
      applyPendingProjectJump();
      paint();
      if (projectJumpTargetId) {
        const targetId = projectJumpTargetId;
        projectJumpTargetId = null;
        const card = [...list.querySelectorAll<HTMLElement>('[data-tend-project]')].find(
          (item) => item.getAttribute('data-tend-project') === targetId,
        );
        card?.scrollIntoView?.({ block: 'center' });
      }
    } catch (error) {
      if (!state.disposed) toast(t('proj.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  function applyPendingProjectJump(): void {
    if (!pendingProjectRef) return;
    const needle = pendingProjectRef.trim().toLowerCase();
    pendingProjectRef = null;
    if (!needle) return;
    const target = state.projects.find(
      (project) =>
        project.id.toLowerCase() === needle ||
        project.filePath.toLowerCase() === needle ||
        project.slug.toLowerCase() === needle ||
        project.name.trim().toLowerCase() === needle,
    );
    if (!target) return;
    state.filter = 'all';
    state.selectedId = target.id;
    projectJumpTargetId = target.id;
  }

  // ---- 选中项目 ----
  function ensureSelection(): Project | null {
    const visible = filterProjects(state.projects, state.filter, todayLocal(now()));
    const selectedStillVisible =
      state.selectedId !== null && visible.some((project) => project.id === state.selectedId);
    if (!selectedStillVisible) {
      // 默认选中第一个进行中的项目；没有进行中的再退回列表第一个
      const firstActive = visible.find((project) => project.status === 'active');
      state.selectedId = (firstActive ?? visible[0])?.id ?? null;
    }
    return state.selectedId
      ? visible.find((project) => project.id === state.selectedId) ?? null
      : null;
  }

  let taskBucketsByKey: Map<string, Task[]> | null = null;
  let taskBucketsSource: readonly Task[] | null = null;

  function buildTaskBuckets(tasks: readonly Task[]): Map<string, Task[]> {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      const ref = task.projectId?.trim().toLowerCase();
      if (!ref) continue;
      const bucket = map.get(ref);
      if (bucket) bucket.push(task);
      else map.set(ref, [task]);
    }
    return map;
  }

  function bucketTasksForProject(project: Project): Task[] {
    if (taskBucketsSource !== state.tasks || !taskBucketsByKey) {
      taskBucketsSource = state.tasks;
      taskBucketsByKey = buildTaskBuckets(state.tasks);
    }
    const keys = [
      project.slug.toLowerCase(),
      project.name.trim().toLowerCase(),
      project.id.toLowerCase(),
      project.filePath.toLowerCase(),
    ];
    const seen = new Set<string>();
    const result: Task[] = [];
    for (const key of keys) {
      const bucket = taskBucketsByKey.get(key);
      if (!bucket) continue;
      for (const task of bucket) {
        if (seen.has(task.id)) continue;
        seen.add(task.id);
        result.push(task);
      }
    }
    return result;
  }

  function projectTasks(project: Project): Task[] {
    return sortProjectTasks(bucketTasksForProject(project));
  }

  // ---- 整体重绘 ----
  function paint(): void {
    if (state.disposed) return;
    const project = ensureSelection();
    paintFilters();
    paintList();
    paintTabs();
    paintBody(project);
  }

  function paintFilters(): void {
    const counts = countProjectsByStatus(state.projects, todayLocal(now()));
    for (const definition of PROJECT_FILTERS) {
      const button = filterButtons.get(definition.id);
      const count = filterCounts.get(definition.id);
      if (count) count.textContent = String(counts[definition.id]);
      if (button) {
        const active = state.filter === definition.id;
        button.classList.toggle('tend-on', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
  }

  function paintList(): void {
    const visible = filterProjects(state.projects, state.filter, todayLocal(now()));
    list.textContent = '';
    for (const project of visible) {
      list.appendChild(buildCard(project));
    }
    const empty = visible.length === 0;
    listEmpty.hidden = !empty;
    list.hidden = empty;
    listEmpty.textContent = state.filter === 'review'
      ? t('proj.empty.review')
      : state.projects.length === 0
        ? t('proj.empty.none')
        : t('proj.empty.filtered');
  }

  function buildCard(project: Project): HTMLElement {
    const today = todayLocal(now());
    const color = projectColor(project);
    const card = createElIn(doc, 'article');
    card.className = 'tend-pjcard';
    card.setAttribute('role', 'listitem');
    card.setAttribute('data-tend-project', project.id);
    card.setAttribute('data-status', project.status);
    card.style.setProperty('--tend-pj-color', color);
    if (project.id === state.selectedId) card.classList.add('tend-on');

    const top = createDivIn(doc);
    top.className = 'tend-pjcard-top';
    const icon = createSpanIn(doc);
    icon.className = 'tend-pjcard-icon';
    setIcon(icon, PROJECT_ICON);
    const name = createSpanIn(doc);
    name.className = 'tend-pjcard-name';
    name.textContent = project.name;
    name.setAttribute('title', project.name);

    const del = createElIn(doc, 'button');
    del.type = 'button';
    del.className = 'tend-pjcard-del';
    del.setAttribute('data-tend-project-delete', project.id);
    del.setAttribute('title', t('proj.delete'));
    del.setAttribute('aria-label', t('proj.card.deleteAria', { name: project.name }));
    setIcon(del, TRASH_ICON);
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      void confirmDelete(project);
    });

    top.append(icon, name, del);

    const meta = createDivIn(doc);
    meta.className = 'tend-pjcard-meta';
    const badge = createSpanIn(doc);
    badge.className = 'tend-pjbadge';
    badge.setAttribute('data-status', project.status);
    badge.textContent = projectStatusLabel(project.status);
    const days = createSpanIn(doc);
    days.className = 'tend-pjcard-days';
    const elapsed = elapsedDays(project, today);
    days.textContent = elapsed === undefined ? t('proj.card.noStart') : t('proj.card.elapsed', { days: elapsed });
    meta.append(badge, days);

    const left = createDivIn(doc);
    left.className = 'tend-pjcard-left';
    // F-74：只要有 end 就显示「剩 M 天」，天数来自真实 end
    const remaining = remainingDays(project, today);
    if (remaining !== undefined) left.textContent = t('proj.card.remaining', { days: remaining });

    const stats = projectTaskStats(bucketTasksForProject(project));
    const progress = createDivIn(doc);
    progress.className = 'tend-pjcard-progress';
    const bar = createDivIn(doc);
    bar.className = 'tend-pjcard-bar';
    const fill = createElIn(doc, 'i');
    fill.style.width = `${stats.percent}%`;
    bar.appendChild(fill);
    const count = createSpanIn(doc);
    count.className = 'tend-pjcard-count';
    count.textContent = `${stats.done}/${stats.total}`;
    progress.append(bar, count);

    card.append(top, meta);
    if (left.textContent) card.appendChild(left);
    card.appendChild(progress);

    // 「该回顾」列表里直接提供「已回顾」：推到今天 + 间隔，不改项目状态。
    if (state.filter === 'review') {
      const reviewButton = createElIn(doc, 'button');
      reviewButton.type = 'button';
      reviewButton.className = 'tend-pjcard-review';
      reviewButton.setAttribute('data-tend-project-reviewed', project.id);
      reviewButton.textContent = t('proj.card.reviewed');
      reviewButton.addEventListener('click', (event) => {
        event.stopPropagation();
        void markReviewed(project);
      });
      card.appendChild(reviewButton);
    }

    card.addEventListener('click', () => {
      if (state.selectedId === project.id) return;
      state.selectedId = project.id;
      for (const el of list.querySelectorAll('.tend-pjcard.tend-on')) {
        el.classList.remove('tend-on');
      }
      card.classList.add('tend-on');
      paintBody(project);
    });
    return card;
  }

  function paintTabs(): void {
    for (const tab of TAB_LABELS) {
      const button = tabButtons.get(tab.id);
      if (!button) continue;
      const active = state.tab === tab.id;
      button.classList.toggle('tend-on', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  function paintBody(project: Project | null): void {
    // 切换 Tab / 重绘主体前先退订上一份甘特指针监听，避免旧节点泄漏订阅。
    stopGanttPointerClock();
    body.textContent = '';
    if (!project) {
      body.appendChild(
        buildGlobalEmpty(
          doc,
          state.filter === 'review'
            ? t('proj.empty.review')
            : state.projects.length === 0
              ? t('proj.empty.none')
              : t('proj.empty.filtered'),
          state.projects.length === 0 ? openCreateModal : undefined,
        ),
      );
      return;
    }
    if (state.tab === 'tasks') body.appendChild(buildTasksPane(project));
    else if (state.tab === 'goals') body.appendChild(buildGoalsPane(project));
    else body.appendChild(buildInfoPane(project));
  }

  // ---- Tab：任务视图（F-80 / F-98） ----
  function buildTasksPane(project: Project): HTMLElement {
    const pane = createDivIn(doc);
    pane.className = 'tend-ptasks';

    const head = createDivIn(doc);
    head.className = 'tend-pjhead';
    const icon = createSpanIn(doc);
    icon.className = 'tend-pjhead-icon';
    icon.style.setProperty('--tend-pj-color', projectColor(project));
    setIcon(icon, PROJECT_ICON);
    const info = createDivIn(doc);
    info.className = 'tend-pjhead-info';
    const heading = createElIn(doc, 'h3');
    heading.className = 'tend-pjhead-name';
    heading.textContent = project.name;
    const date = createDivIn(doc);
    date.className = 'tend-pjhead-date';
    const anchor = projectAnchorDate(project);
    date.textContent = formatProjectDate(anchor);
    date.setAttribute('title', project.startDate ? t('proj.head.startDate') : t('proj.head.createdDate'));
    info.append(heading, date);

    // 画布头收回单行：左图标 + 项目名 / 开始日，右工具条（排序 + 缩放 + 今天）。
    // 状态与「已进行 N 天」已在左栏项目卡，不再占画布头。
    const tools = createDivIn(doc);
    tools.className = 'tend-pjhead-tools';
    tools.appendChild(buildGoalToolbar());
    head.append(icon, info, tools);

    const tableWrap = createDivIn(doc);
    tableWrap.className = 'tend-ptable-wrap';
    const table = createElIn(doc, 'table');
    table.className = 'tend-ptask';
    const thead = createElIn(doc, 'thead');
    const headRow = createElIn(doc, 'tr');
    for (const [label, className] of [
      [t('proj.table.task'), 'tend-ptask-name'],
      [t('proj.table.quadrant'), 'tend-ptask-q'],
      [t('proj.table.estimate'), 'tend-ptask-est'],
      [t('proj.table.due'), 'tend-ptask-due'],
      [t('proj.table.status'), 'tend-ptask-status'],
    ] as const) {
      const th = createElIn(doc, 'th');
      th.scope = 'col';
      th.className = className;
      th.textContent = label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);

    const tbody = createElIn(doc, 'tbody');
    const tasks = projectTasks(project);
    const renderTaskRows = (): void => {
      tbody.textContent = '';
      const visibleTasks = tasks.slice(0, state.visibleTaskLimit);
      for (const task of visibleTasks) tbody.appendChild(buildTaskRow(task));
      if (tasks.length > visibleTasks.length) {
        const remaining = tasks.length - visibleTasks.length;
        const moreTr = createElIn(doc, 'tr');
        moreTr.className = 'ot-load-more-row';
        const moreTd = createElIn(doc, 'td');
        moreTd.colSpan = 5;
        const moreButton = createElIn(doc, 'button');
        moreButton.type = 'button';
        moreButton.className = 'ot-load-more';
        moreButton.setAttribute('data-tend-project-load-more', '');
        moreButton.textContent = t('table.loadMore', { count: remaining });
        moreButton.addEventListener('click', () => {
          state.visibleTaskLimit += PROJECT_TASK_PAGE_SIZE;
          renderTaskRows();
        });
        moreTd.appendChild(moreButton);
        moreTr.appendChild(moreTd);
        tbody.appendChild(moreTr);
      }
    };
    renderTaskRows();

    table.append(thead, tbody);
    tableWrap.appendChild(table);

    if (tasks.length === 0) {
      const empty = createDivIn(doc);
      empty.className = 'tend-pjempty';
      empty.textContent = t('proj.table.empty');
      tableWrap.appendChild(empty);
    }

    const foot = createDivIn(doc);
    foot.className = 'tend-pjtask-foot';
    const stats = projectTaskStats(tasks);
    foot.textContent = tasks.length
      ? t('proj.table.foot', { total: stats.total, done: stats.done })
      : t('proj.table.footEmpty');

    // 底部任务表收到「抽屉」里：默认收起，只留一条安静把手。
    // 表本身仍是完整的 5 列 / 勾选写回 / 二次确认，不删不弱化，只切 hidden。
    const drawer = createDivIn(doc);
    drawer.className = 'tend-ptable-drawer';
    drawer.setAttribute('data-tend-tasktable-drawer', '');
    drawer.id = `tend-tasktable-${++taskTableSeq}`;
    drawer.hidden = !state.taskTableOpen;
    drawer.append(tableWrap, foot);

    const toggle = createElIn(doc, 'button');
    toggle.type = 'button';
    toggle.className = 'tend-ptable-toggle';
    toggle.setAttribute('data-tend-tasktable-toggle', '');
    toggle.setAttribute('aria-controls', drawer.id);
    toggle.setAttribute('aria-expanded', state.taskTableOpen ? 'true' : 'false');
    toggle.setAttribute('title', state.taskTableOpen ? t('proj.table.toggleCollapse') : t('proj.table.toggleExpand'));
    toggle.setAttribute('aria-label', state.taskTableOpen ? t('proj.table.toggleCollapse') : t('proj.table.toggleExpand'));
    if (state.taskTableOpen) toggle.classList.add('tend-open');
    const toggleChevron = createSpanIn(doc);
    toggleChevron.className = 'tend-ptable-toggle-chev';
    setIcon(toggleChevron, CHEVRON_ICON);
    const toggleLabel = createSpanIn(doc);
    toggleLabel.className = 'tend-ptable-toggle-label';
    toggleLabel.textContent = t('proj.table.label');
    const toggleMeta = createSpanIn(doc);
    toggleMeta.className = 'tend-ptable-toggle-meta';
    toggleMeta.textContent = tasks.length
      ? t('proj.table.meta', { total: stats.total, done: stats.done })
      : t('proj.table.metaEmpty');
    toggle.append(toggleChevron, toggleLabel, toggleMeta);
    toggle.addEventListener('click', () => setTaskTableOpen(!state.taskTableOpen));

    // 画布独占剩余高度；把手贴在画布下沿，画布就能一直落到底部。
    const canvas = createDivIn(doc);
    canvas.className = 'tend-pjcanvas';
    canvas.append(buildGantt(project), buildGanttFab());

    pane.append(head, canvas, drawer, toggle);
    return pane;
  }

  /** 展开 / 收起底部任务表：只切 hidden 与 aria，不重建表，不丢勾选后的状态。 */
  function setTaskTableOpen(open: boolean): void {
    state.taskTableOpen = open;
    const host = body.querySelector<HTMLElement>('.tend-ptasks');
    if (!host) return;
    const drawer = host.querySelector<HTMLElement>('[data-tend-tasktable-drawer]');
    const toggle = host.querySelector<HTMLButtonElement>('[data-tend-tasktable-toggle]');
    if (drawer) drawer.hidden = !open;
    if (toggle) {
      toggle.classList.toggle('tend-open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.setAttribute('title', open ? t('proj.table.toggleCollapse') : t('proj.table.toggleExpand'));
      toggle.setAttribute('aria-label', open ? t('proj.table.toggleCollapse') : t('proj.table.toggleExpand'));
    }
  }

  function buildTaskRow(task: Task): HTMLElement {
    const row = createElIn(doc, 'tr');
    row.className = 'tend-ptask-row';
    row.setAttribute('data-tend-task', task.id);
    if (task.status === 'done') row.classList.add('tend-ptask-row-done');

    const nameCell = createElIn(doc, 'td');
    const label = createElIn(doc, 'button');
    label.type = 'button';
    label.className = 'tend-pjcheck';
    label.setAttribute('role', 'checkbox');
    label.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    label.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('proj.task.undoAria', { title: task.title })
        : t('proj.task.doneAria', { title: task.title }),
    );
    setIcon(label, CHECK_ICON);
    label.addEventListener('click', () => void toggleTask(task));
    const title = createSpanIn(doc);
    title.className = 'tend-ptask-title';
    title.textContent = task.title || t('proj.task.untitled');
    nameCell.append(label, title);

    const quadrant = createElIn(doc, 'td');
    const qPill = createSpanIn(doc);
    qPill.className = 'tend-pjq';
    qPill.textContent = task.quadrant ?? '—';
    if (!task.quadrant) qPill.classList.add('tend-pjq-none');
    quadrant.appendChild(qPill);

    const estimate = createElIn(doc, 'td');
    estimate.className = 'tend-ptask-muted';
    estimate.textContent = formatEstimateLabel(task.estimatedMinutes) || '—';

    const due = createElIn(doc, 'td');
    due.className = 'tend-ptask-muted';
    due.textContent = formatDueDate(task.dueDate);

    const status = createElIn(doc, 'td');
    const statusText = createSpanIn(doc);
    statusText.className = 'tend-ptask-state';
    statusText.setAttribute('data-status', task.status);
    statusText.textContent = task.status === 'done' ? t('proj.task.done') : t('proj.task.open');
    status.appendChild(statusText);

    row.append(nameCell, quadrant, estimate, due, status);
    return row;
  }

  async function toggleTask(task: Task): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await repo.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? t('proj.task.doneToast') : t('proj.task.restoredToast'));
      await refresh();
    } catch (error) {
      toast(t('proj.writeConflict', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 目标：当前项目的目标集合 ----
  /** 当前项目目标；排序模式只影响渲染顺序，不改存储。 */
  function projectGoals(project: Project): Goal[] {
    return sortGoals(goalsOfProject(state.goals, project), state.goalSort);
  }

  /** 当前查看日：null 跟随真实今天。 */
  function viewDate(): string {
    return state.viewDate ?? todayLocal(now());
  }

  // ---- Tab：目标拆解（F-81–F-97） ----
  function buildGoalsPane(project: Project): HTMLElement {
    const pane = createDivIn(doc);
    pane.className = 'tend-pjgoals';
    pane.setAttribute('data-tend-goals', project.id);

    const goals = projectGoals(project);
    const scroll = createDivIn(doc);
    scroll.className = 'tend-pjgoals-scroll';

    if (goals.length === 0) {
      scroll.appendChild(
        buildGlobalEmpty(
          doc,
          t('proj.goals.emptyTitle'),
          () => openGoalModal(project, 'milestone'),
          t('proj.goals.emptyHint'),
        ),
      );
    } else {
      for (const group of groupGoalsByLevel(goals)) {
        scroll.appendChild(buildGoalCard(project, goals, group.level, group.goals));
      }
    }

    const foot = createDivIn(doc);
    foot.className = 'tend-pjgoals-foot';
    foot.setAttribute('data-tend-goals-foot', '');
    foot.textContent = t('proj.goals.foot', { count: goals.length, name: project.name });

    // 目标拆解 Tab 专注树；甘特在「任务视图」里（F-84–F-91）。
    // 排序按钮同时作用于树与甘特条，因此两处都保留入口。
    const head = createDivIn(doc);
    head.className = 'tend-pjgoals-head';
    const sort = buildSortButton();
    const jump = createElIn(doc, 'button');
    jump.type = 'button';
    jump.className = 'tend-pjgtool';
    jump.setAttribute('data-tend-goal-jump-gantt', '');
    jump.setAttribute('title', t('proj.goals.jumpTitle'));
    setIconText(jump, CALENDAR_ICON, t('proj.goals.ganttLabel'), 'tend-pjgtool-ico');
    jump.addEventListener('click', () => {
      state.tab = 'tasks';
      paint();
    });
    head.append(sort, jump);
    pane.append(head, scroll, foot);
    return pane;
  }

  /** 排序按钮（F-81）：层级 ↔ 录入顺序，真实重排树与甘特条。 */
  function buildSortButton(): HTMLButtonElement {
    const sort = createElIn(doc, 'button');
    sort.type = 'button';
    sort.className = 'tend-pjgtool';
    sort.setAttribute('data-tend-goal-sort', '');
    sort.setAttribute('title', t('proj.sort.title'));
    sort.setAttribute('aria-pressed', state.goalSort === 'level' ? 'true' : 'false');
    setIconText(
      sort,
      SORT_ICON,
      state.goalSort === 'level' ? t('proj.sort.levelLabel') : t('proj.sort.label'),
      'tend-pjgtool-ico',
    );
    if (state.goalSort === 'level') sort.classList.add('tend-on');
    sort.addEventListener('click', () => {
      state.goalSort = state.goalSort === 'level' ? 'manual' : 'level';
      toast(state.goalSort === 'level' ? t('proj.sort.byLevelToast') : t('proj.sort.manualToast'));
      paint();
    });
    return sort;
  }

  // ---- 工具条（F-81–F-83） ----
  function buildGoalToolbar(): HTMLElement {
    const bar = createDivIn(doc);
    bar.className = 'tend-pjgtools';
    bar.setAttribute('data-tend-goal-tools', '');

    const sort = buildSortButton();

    const group = createSpanIn(doc);
    group.className = 'tend-pjgtool-group';
    const zoomOut = zoomButton('−', t('proj.zoom.out'), () => changeZoom(-0.1));
    const zoomValue = createElIn(doc, 'button');
    zoomValue.type = 'button';
    zoomValue.className = 'tend-pjgtool tend-pjgtool-zoomval';
    zoomValue.setAttribute('data-tend-goal-zoom', '');
    zoomValue.setAttribute('title', t('proj.zoom.reset'));
    zoomValue.textContent = `${Math.round(state.goalZoom * 100)}%`;
    zoomValue.addEventListener('click', () => {
      state.goalZoom = 1;
      toast(t('proj.zoom.resetToast'));
      paint();
    });
    const zoomIn = zoomButton('+', t('proj.zoom.in'), () => changeZoom(0.1));
    group.append(zoomOut, zoomValue, zoomIn);

    const today = createElIn(doc, 'button');
    today.type = 'button';
    today.className = 'tend-pjgtool tend-pjgtool-today';
    today.setAttribute('data-tend-goal-today', '');
    today.setAttribute('title', t('proj.today.title'));
    setIconText(today, CALENDAR_ICON, t('common.today'), 'tend-pjgtool-ico');
    today.addEventListener('click', () => {
      state.viewDate = null;
      toast(t('proj.today.toast', { date: formatGoalDate(todayLocal(now())) }));
      paint();
    });

    bar.append(sort, group, today);
    return bar;
  }

  function zoomButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-pjgtool tend-pjgtool-zoom';
    // 原型是放大镜图标（镜片里 − / +），不是文字减号/加号。
    const zoomIcon = createSpanIn(doc);
    zoomIcon.className = 'tend-pjgtool-ico';
    setIcon(zoomIcon, label === '+' ? ZOOM_IN_ICON : ZOOM_OUT_ICON);
    button.appendChild(zoomIcon);
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    button.setAttribute('data-tend-goal-zoom-step', label === '+' ? 'in' : 'out');
    button.addEventListener('click', onClick);
    return button;
  }

  function changeZoom(delta: number): void {
    const next = stepZoom(state.goalZoom, delta);
    if (next === state.goalZoom) {
      toast(delta > 0 ? t('proj.zoom.max') : t('proj.zoom.min'));
      return;
    }
    state.goalZoom = next;
    // 只重绘甘特与工具条：树的滚动位置与展开状态保持不变
    repaintGantt();
  }

  // ---- 甘特五层泳道（F-84–F-91） ----
  function buildGantt(project: Project): HTMLElement {
    const wrap = createElIn(doc, 'section');
    wrap.className = 'tend-pjgantt';
    wrap.setAttribute('data-tend-gantt', project.id);
    if (state.ganttCollapsed) wrap.hidden = true;
    // 列宽真正由缩放决定：每列基础 84px，轨道整体宽度 = 容器宽 × zoom
    wrap.style.setProperty('--tend-gantt-col', `${ganttColumnWidth(state.goalZoom)}px`);
    wrap.style.setProperty('--tend-gantt-zoom', String(state.goalZoom));

    const days = weekDays(mondayOf(viewDate()));
    const today = todayLocal(now());
    const goals = projectGoals(project);
    const tasks = projectTasks(project);
    const currentDay = viewDate();
    const todayIndex = dayIndexInWeek(today, days);

    // 1. 五层泳道：左侧标签 + 右侧轨道
    const laneHeights: number[] = [];
    GOAL_LEVEL_META.forEach((meta, rowIndex) => {
      const barCount = goals.filter(
        (goal) => goal.level === meta.id && goalSpanInWeek(goal, project, days) !== null,
      ).length;
      // 层高随条数增长，避免多条目标互相盖住；
      // 底下再留一条 16px 的「＋」带，让常显加号不压在目标条上。
      laneHeights[rowIndex] = Math.max(36, 6 + barCount * 15 + 17);
      const label = createDivIn(doc);
      label.className = 'tend-pjglab';
      if (meta.id === 'week') label.classList.add('tend-pjglab-band');
      label.setAttribute('data-tend-layer-label', meta.id);
      label.classList.add('tend-pjg-col-1');
      label.style.gridRow = String(rowIndex + 1);
      label.style.height = `${laneHeights[rowIndex]}px`;
      // 原型五层标签是纯文字、无圆点；对齐方式官方 OBT 图无法判定，保持现状不改。
      // 层级色只留给目标条本身，标签走 .tend-pjglab 默认正文色。
      const text = createSpanIn(doc);
      text.textContent = meta.label;
      label.append(text);

      const lane = createDivIn(doc);
      lane.className = 'tend-pjgrow';
      if (meta.id === 'week') lane.classList.add('tend-pjgrow-band');
      lane.setAttribute('data-tend-layer', meta.id);
      lane.style.setProperty('--tend-layer-color', meta.color);
      lane.classList.add('tend-pjg-col-2');
      lane.style.gridRow = String(rowIndex + 1);
      lane.style.height = `${laneHeights[rowIndex]}px`;

      // 日期列背景 + 今天列浅青底（F-86）
      days.forEach((day, index) => {
        const column = createDivIn(doc);
        column.className = 'tend-pjglane-col';
        if (index >= 5) column.classList.add('tend-pjweekend');
        if (day === currentDay) column.classList.add('tend-pjviewday');
        if (day === today) column.classList.add('tend-pjtoday');
        lane.appendChild(column);
      });

      // 目标条（F-91）
      const layerGoals = goals.filter((goal) => goal.level === meta.id);
      let stack = 0;
      for (const goal of layerGoals) {
        const span = goalSpanInWeek(goal, project, days);
        if (!span) continue;
        lane.appendChild(buildGoalBar(project, goal, span, days, meta.color, stack++));
      }

      // 层内添加入口（F-85）：每个日期列一个 ＋，点哪天就以哪天为目标日期
      days.forEach((day, index) => {
        const plus = createElIn(doc, 'button');
        plus.type = 'button';
        plus.className = 'tend-pjplus';
        plus.setAttribute('data-tend-add-goal', meta.id);
        plus.setAttribute('data-tend-add-date', day);
        plus.setAttribute('title', t('proj.gantt.addGoalTitle', { level: meta.label, date: day }));
        plus.setAttribute('aria-label', t('proj.gantt.addGoalAria', { level: meta.label }));
        plus.style.left = `${((index + 0.5) / days.length) * 100}%`;
        // 空泳道没有目标条要避让，跟原型一样在行内垂直居中；
        // 有目标条时落到下沿留白带，避免常显的 ＋ 压在条上。
        if (barCount === 0) plus.classList.add('tend-pjplus-center');
        plus.textContent = '＋';
        plus.addEventListener('click', () => openGoalModal(project, meta.id, undefined, day));
        lane.appendChild(plus);
      });

      wrap.append(label, lane);
    });

    // 2. 小时轴左侧占位
    const hoursPad = createDivIn(doc);
    hoursPad.className = 'tend-pjghours-label';
    hoursPad.setAttribute('aria-hidden', 'true');
    hoursPad.classList.add('tend-pjg-col-1', 'tend-pjg-row-6');

    // 3. 周轴（F-86）
    const daybar = createDivIn(doc);
    daybar.className = 'tend-pjdaybar';
    daybar.classList.add('tend-pjg-col-2', 'tend-pjg-row-6');
    days.forEach((day, index) => {
      const cell = createElIn(doc, 'button');
      cell.type = 'button';
      cell.className = 'tend-pjdcell';
      cell.setAttribute('data-tend-day', day);
      cell.setAttribute('data-tend-day-index', String(index));
      if (index >= 5) cell.classList.add('tend-pjweekend');
      if (day === currentDay) cell.classList.add('tend-on');
      if (day === today) cell.classList.add('tend-pjtdcell');
      const date = createSpanIn(doc);
      date.className = 'tend-pjdcell-date';
      date.textContent = formatGoalDay(day);
      const weekday = createSpanIn(doc);
      weekday.className = 'tend-pjdcell-dow';
      weekday.textContent = WEEKDAY_LABELS[index];
      // 原型周轴以「周一…周日」为主，日期作次级小字。
      cell.append(weekday, date);
      cell.setAttribute('title', t('proj.gantt.viewDay', { date: day }));
      cell.addEventListener('click', () => {
        state.viewDate = day;
        paint();
      });
      daybar.appendChild(cell);
    });

    // 4. 任务条（F-91）：有日期的任务落在对应日期列，单独一行避免压住小时线
    const taskLabel = createDivIn(doc);
    taskLabel.className = 'tend-pjghours-label tend-pjgtask-label';
    taskLabel.textContent = t('proj.table.task');
    taskLabel.classList.add('tend-pjg-col-1', 'tend-pjg-row-7');

    const taskRow = createDivIn(doc);
    taskRow.className = 'tend-pjtaskrow';
    taskRow.setAttribute('data-tend-taskrow', '');
    taskRow.classList.add('tend-pjg-col-2', 'tend-pjg-row-7');
    days.forEach((day, index) => {
      const cell = createDivIn(doc);
      cell.className = 'tend-pjtaskcell';
      cell.setAttribute('data-tend-taskcell', day);
      if (index >= 5) cell.classList.add('tend-pjweekend');
      if (day === currentDay) cell.classList.add('tend-on');
      // 任务标记只作画布上的次级提示：每列一行，1 条短标签 +「+N」，
      // 不让任务名铺满、也不伪造钟点时段；完整任务仍在底部任务表。
      const marked = tasks.filter((task) => taskSpanInWeek(task, [day]) !== null);
      for (const task of marked.slice(0, 1)) {
        const chip = createElIn(doc, 'button');
        chip.type = 'button';
        chip.className = 'tend-pjtaskmark';
        if (task.status === 'done') chip.classList.add('tend-done');
        chip.setAttribute('data-tend-task-mark', task.id);
        chip.setAttribute(
          'title',
          `${task.title || t('proj.task.untitled')}${task.dueDate ? ` · ${task.dueDate}` : ''}`,
        );
        const title = createSpanIn(doc);
        title.className = 'tend-pjtaskmark-title';
        title.textContent = task.title || t('proj.task.untitled');
        chip.appendChild(title);
        chip.addEventListener('click', () => openTaskMarkModal(task));
        cell.appendChild(chip);
      }
      if (marked.length > 1) {
        const more = createSpanIn(doc);
        more.className = 'tend-pjtaskmore';
        more.textContent = `+${marked.length - 1}`;
        more.setAttribute('title', t('proj.gantt.moreTitle', { count: marked.length - 1 }));
        cell.appendChild(more);
      }
      taskRow.appendChild(cell);
    });

    // 5. 小时网格（F-87 / F-88）：00:00–24:00 按原型 26px/小时完整展开，
    // 每 4 小时一个刻度（含末端 24:00），每小时细线、每 4 小时加粗。
    const gridHeight = GANTT_AXIS_HEIGHT;
    const hours = createDivIn(doc);
    hours.className = 'tend-pjghours';
    hours.setAttribute('data-tend-hour-axis', '');
    hours.setAttribute('data-tend-hour-height', String(GANTT_HOUR_HEIGHT));
    hours.setAttribute('data-tend-hour-count', '24');
    hours.classList.add('tend-pjg-col-1', 'tend-pjg-row-8');
    hours.style.height = `${gridHeight}px`;
    hours.style.setProperty('--tend-gantt-hours', `${gridHeight}px`);
    // 0..24 共 7 个刻度（0/4/8/12/16/20/24），24:00 明确落在轴末端。
    for (let hour = 0; hour <= 24; hour += 4) {
      const tick = createSpanIn(doc);
      tick.className = 'tend-pjghours-slot';
      tick.setAttribute('data-tend-hour-label', String(hour));
      if (hour === 0) tick.classList.add('tend-pjghours-first');
      if (hour === 24) tick.classList.add('tend-pjghours-last');
      tick.style.top = `${(hour / 24) * 100}%`;
      tick.textContent = `${String(hour).padStart(2, '0')}:00`;
      hours.appendChild(tick);
    }

    const grid = createDivIn(doc);
    grid.className = 'tend-pjhourgrid';
    grid.setAttribute('data-tend-hourgrid', '');
    grid.setAttribute('data-tend-hour-height', String(GANTT_HOUR_HEIGHT));
    grid.setAttribute('data-tend-hour-count', '24');
    grid.classList.add('tend-pjg-col-2', 'tend-pjg-row-8');
    grid.style.height = `${gridHeight}px`;
    grid.style.setProperty('--tend-gantt-hours', `${gridHeight}px`);
    days.forEach((day, index) => {
      const col = createDivIn(doc);
      col.className = 'tend-pjhourcol';
      col.setAttribute('data-tend-hourcol', day);
      if (index >= 5) col.classList.add('tend-pjweekend');
      if (day === currentDay) col.classList.add('tend-on');
      for (let hour = 1; hour < 24; hour++) {
        const line = createElIn(doc, 'i');
        line.className = 'tend-pjhlin';
        if (hour % 4 === 0) line.classList.add('tend-major');
        line.style.top = `${(hour / 24) * 100}%`;
        col.appendChild(line);
      }
      grid.appendChild(col);
    });

    // 6. 当前时间指针（F-89）：只有查看日就是今天时才显示
    const nowDate = now();
    if (currentDay === today) {
      // 原型：竖线贯穿当前列（top:0 / bottom:0），时间胶囊固定贴在网格顶部，
      // 不跟着分钟数上下跑，也不再盖住列上方的日期头。
      const pointer = createDivIn(doc);
      pointer.className = 'tend-pjnow';
      pointer.setAttribute('data-tend-now', '');
      pointer.style.left = `${(((todayIndex + 0.5) / 7) * 100).toFixed(3)}%`;
      const capsule = createSpanIn(doc);
      capsule.className = 'tend-pjnow-capsule';
      capsule.textContent = `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`;
      pointer.appendChild(capsule);
      grid.appendChild(pointer);
      // 指针随全局时钟移动，不自己起定时器。
      // 每次重绘都会新建指针节点，因此只更新仍挂在文档里的那个。
      // 注意：clock.subscribe 会同步立刻回调一次，此时 subscribe 还没返回，
      // 所以回调里不能直接引用 unsubscribe 变量（会踩 TDZ）。
      // 用「先占位、后赋值」的中转函数：首回调只更新，后续 tick 才可能退订。
      let releasePointer: (() => void) | null = null;
      const stopPointer = (): void => {
        if (!releasePointer) return;
        releasePointer();
        releasePointer = null;
      };
      const unsubscribePointer = ctx.clock.subscribe((current) => {
        if (state.disposed || !pointer.isConnected) {
          stopPointer();
          return;
        }
        capsule.textContent = `${pad2(current.getHours())}:${pad2(current.getMinutes())}`;
      });
      releasePointer = unsubscribePointer;
      // 视图卸载或甘特重建时由外层统一取消，指针节点自己也能兜底退订。
      ganttPointerCleanup = stopPointer;
    } else {
      ganttPointerCleanup = null;
    }

    const hourRow = createDivIn(doc);
    hourRow.className = 'tend-pjghourrow';
    hourRow.append(hours, grid);

    wrap.append(hoursPad, daybar, taskLabel, taskRow, hourRow);
    bindGanttDrops(wrap);

    if (goals.length === 0) {
      const hint = createDivIn(doc);
      hint.className = 'tend-pjgantt-empty';
      hint.textContent = t('proj.gantt.noGoals');
      wrap.appendChild(hint);
    }
    return wrap;
  }

  /** 目标条：跨日条 + 悬停标题；点击打开编辑（F-91）。 */
  function buildGoalBar(
    project: Project,
    goal: Goal,
    span: GoalSpan,
    days: readonly string[],
    color: string,
    stack: number,
  ): HTMLElement {
    const geometry = spanGeometry(span, days);
    const bar = createElIn(doc, 'button');
    bar.type = 'button';
    bar.className = 'tend-pjbar';
    if (span.inferred) bar.classList.add('tend-inferred');
    if (goal.status === 'done') bar.classList.add('tend-done');
    bar.setAttribute('data-tend-goal-bar', goal.id);
    bar.setAttribute('data-tend-level', goal.level);
    bar.setAttribute('draggable', 'true');
    bar.style.left = `calc(${geometry.left}% + 2px)`;
    bar.style.width = `calc(${geometry.width}% - 4px)`;
    bar.style.top = `${4 + stack * 15}px`;
    bar.style.setProperty('--tend-bar-color', color);
    bar.setAttribute(
      'title',
      t('proj.goalBar.title', {
        title: goal.title,
        date: goal.targetDate ?? t('proj.goal.noDate'),
        progress: clampProgress(goal.progress),
      }),
    );
    const label = createSpanIn(doc);
    label.className = 'tend-pjbar-label';
    label.textContent = goal.title;
    const pct = createSpanIn(doc);
    pct.className = 'tend-pjbar-pct';
    pct.textContent = `${clampProgress(goal.progress)}%`;
    bar.append(label, pct);
    bar.addEventListener('click', () => openGoalModal(project, goal.level, goal));
    bar.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('text/tend-goal', goal.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      bar.classList.add('tend-dragging');
    });
    bar.addEventListener('dragend', () => bar.classList.remove('tend-dragging'));
    return bar;
  }

  /** 拖到别的层 / 日期时写回 level / targetDate。 */
  function bindGanttDrops(wrap: HTMLElement): void {
    for (const lane of wrap.querySelectorAll<HTMLElement>('.tend-pjgrow')) {
      lane.addEventListener('dragover', (event) => {
        event.preventDefault();
        lane.classList.add('tend-dragover');
      });
      lane.addEventListener('dragleave', () => lane.classList.remove('tend-dragover'));
      lane.addEventListener('drop', (event) => {
        event.preventDefault();
        lane.classList.remove('tend-dragover');
        const goalId = event.dataTransfer?.getData('text/tend-goal');
        if (!goalId) return;
        const level = lane.getAttribute('data-tend-layer') as GoalLevel | null;
        const goal = state.goals.find((item) => item.id === goalId);
        if (!goal || !level) return;
        const rect = lane.getBoundingClientRect();
        const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
        const index = Math.max(0, Math.min(6, Math.floor(ratio * 7)));
        const day = weekDays(mondayOf(viewDate()))[index];
        void moveGoal(goal, level, day);
      });
    }
  }

  async function moveGoal(goal: Goal, level: GoalLevel, day: string): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const nextLevel = level;
    const nextDate = day;
    // 只有层级或日期真的变了才写回，避免无意义的 onChange 刷新
    if (nextLevel === goal.level && nextDate === goal.targetDate) return;
    try {
      if (typeof repo.patchGoal === 'function') {
        await repo.patchGoal(goal.id, {
          level: nextLevel,
          targetDate: nextDate,
          ...(nextLevel !== goal.level && goal.parentId ? { parentId: null } : {}),
        });
      } else {
        await repo.updateGoal(goal.id, { level: nextLevel, targetDate: nextDate });
      }
      toast(t('proj.move.done', { level: goalLevelLabel(level), date: day }));
      await refresh();
    } catch (error) {
      toast(t('proj.move.failed', { error: (error as Error).message }));
      await refresh();
    }
  }

  /** 重绘甘特与工具条（缩放 / 收起时用，不动目标树的滚动位置）。 */
  function repaintGantt(): void {
    const project = ensureSelection();
    if (!project) {
      paint();
      return;
    }
    const host = body.querySelector<HTMLElement>('.tend-pjgoals, .tend-ptasks');
    if (!host) {
      paint();
      return;
    }
    const old = host.querySelector<HTMLElement>('[data-tend-gantt]');
    if (!old) {
      paint();
      return;
    }
    // 旧甘特连同它的指针监听一起退订，再建新的，避免每次缩放都多留一个监听器。
    stopGanttPointerClock();
    // buildGantt 内部已绑定拖放；替换后再补一次工具条，保证缩放数字同步
    old.replaceWith(buildGantt(project));
    const oldToolbar = host.querySelector<HTMLElement>('[data-tend-goal-tools]');
    if (oldToolbar) oldToolbar.replaceWith(buildGoalToolbar());
    const fab = host.querySelector<HTMLElement>('[data-tend-gantt-fab]');
    if (fab) fab.setAttribute('aria-expanded', state.ganttCollapsed ? 'false' : 'true');
  }

  /** 右下 FAB：展开 / 收起甘特（F-90）。 */
  function buildGanttFab(): HTMLElement {
    const fab = createElIn(doc, 'button');
    fab.type = 'button';
    fab.className = 'tend-pjfab';
    fab.setAttribute('data-tend-gantt-fab', '');
    fab.setAttribute('title', state.ganttCollapsed ? t('proj.fab.expand') : t('proj.fab.collapse'));
    fab.setAttribute('aria-label', state.ganttCollapsed ? t('proj.fab.expand') : t('proj.fab.collapse'));
    fab.setAttribute('aria-expanded', state.ganttCollapsed ? 'false' : 'true');
    setIcon(fab, CHEVRON_ICON);
    fab.classList.toggle('tend-collapsed', state.ganttCollapsed);
    fab.addEventListener('click', () => {
      state.ganttCollapsed = !state.ganttCollapsed;
      toast(state.ganttCollapsed ? t('proj.fab.collapsedToast') : t('proj.fab.expandedToast'));
      repaintGantt();
      const next = body.querySelector<HTMLElement>('[data-tend-gantt]');
      if (next) next.hidden = state.ganttCollapsed;
      fab.setAttribute('aria-expanded', state.ganttCollapsed ? 'false' : 'true');
      fab.classList.toggle('tend-collapsed', state.ganttCollapsed);
      fab.setAttribute('title', state.ganttCollapsed ? t('proj.fab.expand') : t('proj.fab.collapse'));
    });
    return fab;
  }

  // ---- 五层折叠卡（F-92–F-97） ----
  function buildGoalCard(
    project: Project,
    allGoals: readonly Goal[],
    meta: (typeof GOAL_LEVEL_META)[number],
    levelGoals: Goal[],
  ): HTMLElement {
    const open = state.goalOpen.has(meta.id);
    const card = createElIn(doc, 'section');
    card.className = 'tend-pjgcard';
    card.setAttribute('data-tend-goal-card', meta.id);
    card.style.setProperty('--tend-layer-color', meta.color);
    card.classList.toggle('tend-on', open);

    const head = createDivIn(doc);
    head.className = 'tend-pjghead';
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    head.setAttribute('data-tend-goal-card-head', meta.id);
    const tag = createSpanIn(doc);
    tag.className = 'tend-pjgtag';
    tag.textContent = meta.label;
    const count = createSpanIn(doc);
    count.className = 'tend-pjgcount';
    count.textContent = t('proj.goalCard.count', { count: levelGoals.length });
    const sum = createSpanIn(doc);
    sum.className = 'tend-pjgsum';
    sum.textContent = `${averageProgress(levelGoals)}%`;
    const chev = createSpanIn(doc);
    chev.className = 'tend-pjgchev';
    setIcon(chev, open ? CHEV_DOWN_ICON : CHEV_RIGHT_ICON);
    const add = createElIn(doc, 'button');
    add.type = 'button';
    add.className = 'tend-pjgadd';
    add.setAttribute('data-tend-add-goal-card', meta.id);
    add.setAttribute('title', t('proj.goalCard.add', { level: meta.label }));
    add.setAttribute('aria-label', t('proj.goalCard.add', { level: meta.label }));
    add.textContent = '＋';
    add.addEventListener('click', (event) => {
      event.stopPropagation();
      openGoalModal(project, meta.id);
    });
    head.append(tag, count, sum, add, chev);

    const toggle = (): void => {
      if (state.goalOpen.has(meta.id)) state.goalOpen.delete(meta.id);
      else state.goalOpen.add(meta.id);
      paint();
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    });

    const bodyEl = createDivIn(doc);
    bodyEl.className = 'tend-pjgbody';
    bodyEl.hidden = !open;
    if (levelGoals.length === 0) {
      const empty = createDivIn(doc);
      empty.className = 'tend-pjgempty';
      empty.textContent = t('proj.goalCard.empty', { level: meta.label });
      bodyEl.appendChild(empty);
    } else {
      const tree = buildLevelTree(levelGoals, allGoals, state.goalSort);
      for (const node of tree) {
        bodyEl.appendChild(buildGoalRow(project, node, meta.color, 0));
      }
    }

    card.append(head, bodyEl);
    return card;
  }

  function buildGoalRow(
    project: Project,
    node: GoalNode,
    color: string,
    depth: number,
  ): HTMLElement {
    const goal = node.goal;
    const wrap = createDivIn(doc);
    wrap.className = 'tend-pjgitem';
    wrap.setAttribute('data-tend-goal', goal.id);
    wrap.classList.toggle('tend-done', goal.status === 'done');
    if (depth > 0) {
      wrap.classList.add('tend-pjgitem-kid');
      wrap.style.setProperty('--tend-kid-depth', String(depth));
    }

    const row = createDivIn(doc);
    row.className = 'tend-pjgrow1';
    if (depth > 0) {
      const lead = createSpanIn(doc);
      lead.className = 'tend-pjgkdash';
      lead.textContent = '└';
      row.appendChild(lead);
    }
    const tick = createElIn(doc, 'button');
    tick.type = 'button';
    tick.className = 'tend-pjgtick';
    tick.setAttribute('role', 'checkbox');
    tick.setAttribute('aria-checked', goal.status === 'done' ? 'true' : 'false');
    tick.setAttribute(
      'aria-label',
      goal.status === 'done'
        ? t('proj.goal.tickUndoAria', { title: goal.title })
        : t('proj.goal.tickDoneAria', { title: goal.title }),
    );
    setIcon(tick, CHECK_ICON);
    tick.style.setProperty('--tend-tick-color', color);
    tick.addEventListener('click', () => void toggleGoal(goal));
    const name = createElIn(doc, 'button');
    name.type = 'button';
    name.className = 'tend-pjgname';
    name.textContent = goal.title || t('proj.goal.untitled');
    name.addEventListener('click', () => openGoalModal(project, goal.level, goal));
    const date = createSpanIn(doc);
    date.className = 'tend-pjgdate';
    date.textContent = goal.targetDate ? formatGoalDate(goal.targetDate, todayLocal(now())) : '—';
    const pct = createSpanIn(doc);
    pct.className = 'tend-pjgpct';
    pct.style.color = color;
    pct.textContent = `${clampProgress(goal.progress)}%`;

    const addChild = createElIn(doc, 'button');
    addChild.type = 'button';
    addChild.className = 'tend-pjgaddchild';
    addChild.setAttribute('data-tend-goal-add-child', goal.id);
    addChild.setAttribute('title', t('proj.goal.addChildTitle', { level: goalLevelLabel(childLevelOf(goal.level)) }));
    addChild.setAttribute('aria-label', t('proj.goal.addChildAria', { title: goal.title }));
    addChild.textContent = '＋';
    addChild.addEventListener('click', () => {
      openGoalModal(project, childLevelOf(goal.level), undefined, undefined, goal.id);
    });

    const del = createElIn(doc, 'button');
    del.type = 'button';
    del.className = 'tend-pjgdel';
    del.setAttribute('data-tend-goal-delete', goal.id);
    del.setAttribute('title', t('proj.goal.deleteTitle'));
    del.setAttribute('aria-label', t('proj.goal.deleteAria', { title: goal.title }));
    setIcon(del, TRASH_ICON);
    del.addEventListener('click', () => void confirmDeleteGoal(goal));

    const progress = createDivIn(doc);
    progress.className = 'tend-pjgbar';
    const fill = createElIn(doc, 'i');
    fill.style.width = `${clampProgress(goal.progress)}%`;
    fill.style.background = color;
    progress.appendChild(fill);

    row.append(tick, name, date, pct, addChild, del);
    wrap.append(row, progress);

    if (node.externalParentTitle) {
      const parent = createDivIn(doc);
      parent.className = 'tend-pjguext';
      parent.textContent = t('proj.goal.parent', { title: node.externalParentTitle });
      wrap.appendChild(parent);
    }

    if (node.children.length > 0) {
      const kids = createDivIn(doc);
      kids.className = 'tend-pjgkids';
      for (const child of node.children) {
        kids.appendChild(buildGoalRow(project, child, color, depth + 1));
      }
      wrap.appendChild(kids);
    }
    return wrap;
  }

  async function toggleGoal(goal: Goal): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const next = goal.status === 'done' ? 'open' : 'done';
    try {
      if (typeof repo.patchGoal === 'function') {
        await repo.patchGoal(goal.id, {
          status: next,
          // 勾选完成时进度拉满，取消完成时保留原进度
          ...(next === 'done' ? { progress: 100 } : {}),
        });
      } else {
        await repo.updateGoal(goal.id, {
          status: next,
          ...(next === 'done' ? { progress: 100 } : {}),
        });
      }
      toast(next === 'done' ? t('proj.goal.doneToast') : t('proj.goal.restoredToast'));
      await refresh();
    } catch (error) {
      toast(t('proj.writeConflict', { error: (error as Error).message }));
      await refresh();
    }
  }

  async function confirmDeleteGoal(goal: Goal): Promise<void> {
    const childCount = state.goals.filter((item) => item.parentId === goal.id).length;
    const message = childCount > 0
      ? t('proj.goal.deleteConfirmChildren', { title: goal.title, count: childCount })
      : t('proj.goal.deleteConfirm', { title: goal.title });
    const confirmed = await ctx.confirm({
      title: t('proj.goal.deleteConfirmTitle'),
      message,
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    const repo = repository();
    if (!repo) return;
    try {
      // 先提升子目标为同层顶层，再删父文件：删除失败也不会产生悬空 parentId
      for (const child of state.goals.filter((item) => item.parentId === goal.id)) {
        if (typeof repo.patchGoal === 'function') {
          await repo.patchGoal(child.id, { parentId: null });
        } else {
          await repo.updateGoal(child.id, { parentId: '' });
        }
      }
      await repo.deleteGoal(goal.id);
      toast(childCount > 0 ? t('proj.goal.trashed', { count: childCount }) : t('proj.goal.trashedPlain'));
      await refresh();
    } catch (error) {
      toast(t('proj.delete.failed', { error: (error as Error).message }));
      await refresh();
    }
  }

  /** 新建 / 编辑目标模态（F-85 / F-94）。 */
  function openGoalModal(
    project: Project,
    level: GoalLevel,
    goal?: Goal,
    presetDate?: string,
    presetParentId?: string,
  ): void {
    const form = createDivIn(doc);
    form.className = 'tend-pjform';

    const titleInput = textInput(doc, t('proj.goal.titleLabel'), t('proj.goal.titlePlaceholder'));
    titleInput.setAttribute('data-tend-goal-title', '');
    titleInput.value = goal?.title ?? '';

    const levelSelect = createElIn(doc, 'select');
    levelSelect.className = 'tend-pjselect';
    levelSelect.setAttribute('data-tend-goal-level', '');
    levelSelect.setAttribute('aria-label', t('proj.goal.levelAria'));
    for (const meta of GOAL_LEVEL_META) {
      const option = createElIn(doc, 'option');
      option.value = meta.id;
      option.textContent = meta.label;
      levelSelect.appendChild(option);
    }
    levelSelect.value = goal?.level ?? level;

    const datePicker = createDatePicker({
      doc,
      label: t('proj.goal.dateLabel'),
      value: goal?.targetDate ?? presetDate ?? '',
      today: todayLocal(now()),
      clearable: true,
      inputAttributes: { 'data-tend-goal-date': '' },
    });
    const dateInput = datePicker.input;

    const progressInput = createElIn(doc, 'input');
    progressInput.type = 'number';
    progressInput.min = '0';
    progressInput.max = '100';
    progressInput.step = '1';
    progressInput.className = 'tend-pjtext';
    progressInput.setAttribute('data-tend-goal-progress', '');
    progressInput.setAttribute('aria-label', t('proj.goal.progressAria'));
    progressInput.value = String(clampProgress(goal?.progress ?? 0));

    const parentSelect = createElIn(doc, 'select');
    parentSelect.className = 'tend-pjselect';
    parentSelect.setAttribute('data-tend-goal-parent', '');
    parentSelect.setAttribute('aria-label', t('proj.goal.parentAria'));
    const none = createElIn(doc, 'option');
    none.value = '';
    none.textContent = t('proj.goal.parentNone');
    parentSelect.appendChild(none);
    for (const candidate of projectGoals(project)) {
      if (candidate.id === goal?.id) continue;
      const option = createElIn(doc, 'option');
      option.value = candidate.id;
      option.textContent = `${goalLevelLabel(candidate.level)} · ${candidate.title}`;
      parentSelect.appendChild(option);
    }
    parentSelect.value = goal?.parentId ?? presetParentId ?? '';

    const row = createDivIn(doc);
    row.className = 'tend-pjform-row';
    row.append(field(doc, t('proj.goal.field.level'), levelSelect), dateField(doc, t('proj.goal.dateLabel'), datePicker));
    const row2 = createDivIn(doc);
    row2.className = 'tend-pjform-row';
    row2.append(
      field(doc, t('proj.goal.field.progress'), progressInput),
      field(doc, t('proj.goal.field.parent'), parentSelect),
    );

    form.append(field(doc, t('proj.goal.titleLabel'), titleInput), row, row2);

    const isEdit = Boolean(goal);
    ctx.openModal({
      title: isEdit ? t('proj.goal.editTitle') : t('proj.goal.addTitle', { level: goalLevelLabel(level) }),
      subtitle: t('proj.goal.subtitle', { path: 'Tend/目标' }),
      width: 520,
      body: form,
      buttons: [
        { label: t('common.cancel') },
        {
          label: isEdit ? t('common.save') : t('proj.create'),
          primary: true,
          onClick: async () => {
            const title = titleInput.value.trim();
            if (!title) {
              toast(t('proj.goal.titleRequired'));
              titleInput.focus();
              return false;
            }
            const date = dateInput.value.trim();
            if (date && !isDateString(date)) {
              toast(t('proj.date.invalid'));
              return false;
            }
            const repo = repository();
            if (!repo) return false;
            const nextLevel = levelSelect.value as GoalLevel;
            const progress = clampProgress(Number(progressInput.value));
            const parentId = parentSelect.value || undefined;
            try {
              if (goal) {
                if (typeof repo.patchGoal === 'function') {
                  await repo.patchGoal(goal.id, {
                    title,
                    level: nextLevel,
                    targetDate: date || null,
                    parentId: parentId ?? null,
                    progress,
                  });
                } else {
                  await repo.updateGoal(goal.id, {
                    title,
                    level: nextLevel,
                    targetDate: date || '',
                    parentId: parentId ?? '',
                    progress,
                  });
                }
                toast(t('proj.goal.updated'));
              } else {
                await repo.createGoal({
                  title,
                  projectId: project.id,
                  level: nextLevel,
                  targetDate: date || undefined,
                  parentId,
                  progress,
                  order: nextGoalOrder(projectGoals(project), nextLevel),
                });
                toast(t('proj.goal.added', { level: goalLevelLabel(nextLevel), title }));
                // 新目标所在层自动展开，用户能立刻看到
                state.goalOpen.add(nextLevel);
              }
              await refresh();
              return true;
            } catch (error) {
              toast(t('proj.saveFailed', { error: (error as Error).message }));
              return false;
            }
          },
        },
      ],
    });
  }

  function openTaskMarkModal(task: Task): void {
    const info = createDivIn(doc);
    info.className = 'tend-pjmore-box';
    const line = createElIn(doc, 'p');
    line.className = 'tend-pjmore-hint';
    line.textContent = t('proj.taskMark.line', {
      title: task.title || t('proj.task.untitled'),
      due: task.dueDate ?? t('proj.taskMark.noDue'),
    });
    info.appendChild(line);
    ctx.openModal({
      title: t('proj.taskMark.title'),
      width: 420,
      body: info,
      buttons: [
        {
          label: t('proj.taskMark.viewInTable'),
          onClick: () => {
            queueMicrotask(() => {
              // 表默认收起：先展开抽屉再定位，否则行在 hidden 里滚不到。
              setTaskTableOpen(true);
              const row = body.querySelector<HTMLElement>(`[data-tend-task="${task.id}"]`);
              row?.scrollIntoView?.({ block: 'center' });
              row?.classList.add('tend-flash');
              window.setTimeout(() => row?.classList.remove('tend-flash'), 1200);
            });
            return true;
          },
        },
        { label: t('common.close') },
      ],
    });
  }

  // ---- Tab：基本信息（F-99–F-107） ----
  function buildInfoPane(project: Project): HTMLElement {
    const today = todayLocal(now());
    const tasks = projectTasks(project);
    const stats = projectTaskStats(tasks);
    const color = projectColor(project);
    const elapsed = elapsedDays(project, today);
    const created = createdDate(project.createdAt);

    const pane = createDivIn(doc);
    pane.className = 'tend-pjinfo';
    pane.setAttribute('data-tend-info', project.id);

    // 头卡
    const head = createDivIn(doc);
    head.className = 'tend-pjpanel tend-pjinfo-head';
    head.style.setProperty('--tend-pj-color', color);
    const headTop = createDivIn(doc);
    headTop.className = 'tend-pjinfo-top';

    const icon = createSpanIn(doc);
    icon.className = 'tend-pjinfo-icon';
    setIcon(icon, PROJECT_ICON);

    const titleBox = createDivIn(doc);
    titleBox.className = 'tend-pjinfo-titlebox';
    const nameRow = createDivIn(doc);
    nameRow.className = 'tend-pjinfo-namerow';
    const heading = createElIn(doc, 'h2');
    heading.className = 'tend-pjinfo-name';
    heading.textContent = project.name;
    heading.setAttribute('data-tend-project-name', project.id);
    heading.setAttribute('role', 'button');
    heading.setAttribute('tabindex', '0');
    heading.setAttribute('title', t('proj.info.editNameTitle'));
    heading.addEventListener('click', () => openRenameModal(project));
    heading.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openRenameModal(project);
    });
    const renameButton = createElIn(doc, 'button');
    renameButton.type = 'button';
    renameButton.className = 'tend-pjrename';
    renameButton.setAttribute('data-tend-rename', project.id);
    renameButton.textContent = t('proj.info.rename');
    renameButton.addEventListener('click', () => openRenameModal(project));
    nameRow.append(heading, renameButton);
    const metas = createDivIn(doc);
    metas.className = 'tend-pjinfo-metas';

    const statusButton = createElIn(doc, 'button');
    statusButton.type = 'button';
    statusButton.className = 'tend-pjstatus';
    statusButton.setAttribute('data-tend-status', project.status);
    statusButton.setAttribute('title', t('proj.info.statusTitle'));
    statusButton.setAttribute('aria-label', t('proj.info.statusAria', { status: projectStatusLabel(project.status) }));
    const statusDot = createSpanIn(doc);
    statusDot.className = 'tend-pjstatus-dot';
    const statusLabel = createSpanIn(doc);
    statusLabel.className = 'tend-pjstatus-label';
    statusLabel.textContent = projectStatusLabel(project.status);
    const statusCar = createSpanIn(doc);
    statusCar.className = 'tend-pjstatus-car';
    statusCar.textContent = '▾';
    statusButton.append(statusDot, statusLabel, statusCar);
    statusButton.addEventListener('click', () => void cycleStatus(project));

    const elapsedText = createSpanIn(doc);
    elapsedText.className = 'tend-pjinfo-meta';
    elapsedText.textContent = elapsed === undefined ? t('proj.info.noStart') : t('proj.info.elapsed', { days: elapsed });
    const createdText = createSpanIn(doc);
    createdText.className = 'tend-pjinfo-meta';
    createdText.textContent = t('proj.info.created', { time: formatCreatedAt(project.createdAt) });
    metas.append(statusButton, elapsedText, createdText);
    titleBox.append(nameRow, metas);

    const moreButton = createElIn(doc, 'button');
    moreButton.type = 'button';
    moreButton.className = 'tend-pjmore';
    moreButton.setAttribute('data-tend-more', project.id);
    moreButton.setAttribute('title', t('proj.more'));
    moreButton.setAttribute('aria-label', t('proj.info.moreAria'));
    moreButton.textContent = '⋯';
    moreButton.addEventListener('click', () => openMoreModal(project));

    const ring = createDivIn(doc);
    ring.className = 'tend-pjring';
    ring.setAttribute('data-tend-ring', '');
    ring.style.background =
      `conic-gradient(${color} ${stats.percent * 3.6}deg, var(--tend-line-soft) 0)`;
    const ringValue = createDivIn(doc);
    ringValue.className = 'tend-pjring-value';
    const ringPercent = createElIn(doc, 'b');
    ringPercent.textContent = `${stats.percent}%`;
    const ringLabel = createSpanIn(doc);
    ringLabel.textContent = t('proj.info.completion');
    ringValue.append(ringPercent, ringLabel);
    ring.appendChild(ringValue);

    headTop.append(icon, titleBox, moreButton, ring);

    // 颜色行（F-103）
    const colorRow = createDivIn(doc);
    colorRow.className = 'tend-pjcrow';
    const colorLabel = createSpanIn(doc);
    colorLabel.className = 'tend-pjcrow-label';
    colorLabel.textContent = t('proj.field.color');
    const hex = createSpanIn(doc);
    hex.className = 'tend-pjhex';
    hex.setAttribute('data-tend-hex', '');
    hex.textContent = color;
    const swatches = createDivIn(doc);
    swatches.className = 'tend-pjswatches';
    for (const swatch of PROJECT_SWATCHES) {
      const dot = createElIn(doc, 'button');
      dot.type = 'button';
      dot.className = 'tend-pjsw';
      dot.style.background = swatch;
      dot.style.color = swatch;
      dot.setAttribute('data-color', swatch);
      dot.setAttribute('title', swatch);
      dot.setAttribute('aria-label', t('proj.info.colorAria', { color: swatch }));
      if (swatch.toUpperCase() === color.toUpperCase()) dot.classList.add('tend-on');
      dot.addEventListener('click', () => void setColor(project, swatch));
      swatches.appendChild(dot);
    }
    colorRow.append(colorLabel, hex, swatches);
    head.append(headTop, colorRow);

    // 三栏统计（F-104）
    const statsGrid = createDivIn(doc);
    statsGrid.className = 'tend-pjstats';
    statsGrid.append(
      buildProgressStat(stats),
      buildHoursStat(tasks),
      buildSpanStat(project, today),
    );

    // 排期（F-105）
    const schedule = createDivIn(doc);
    schedule.className = 'tend-pjpanel tend-pjschedule';
    const scheduleHead = createDivIn(doc);
    scheduleHead.className = 'tend-pjsech';
    appendIcon(scheduleHead, INFO_ICON);
    const scheduleTitle = createSpanIn(doc);
    scheduleTitle.textContent = t('proj.info.schedule');
    const scheduleOpt = createSpanIn(doc);
    scheduleOpt.className = 'tend-pjopt';
    scheduleOpt.textContent = t('proj.info.optional');
    scheduleHead.append(scheduleTitle, scheduleOpt);
    const fields = createDivIn(doc);
    fields.className = 'tend-pjfrow';
    fields.append(
      buildDateField(project, 'startDate', t('proj.field.startDate')),
      buildDateField(project, 'endDate', t('proj.field.endDate')),
    );
    schedule.append(scheduleHead, fields);

    // 定期回顾（本轮）：与排期并列，同样标「可选」。
    const reviewPanel = buildReviewPanel(project, today);

    // 项目目标（F-106）
    const goalCard = createDivIn(doc);
    goalCard.className = 'tend-pjpanel tend-pjgoalcard';
    const goalHead = createDivIn(doc);
    goalHead.className = 'tend-pjsech';
    appendIcon(goalHead, INFO_ICON);
    const goalTitle = createSpanIn(doc);
    goalTitle.textContent = t('proj.field.goal');
    const goalCountBadge = createSpanIn(doc);
    goalCountBadge.className = 'tend-pjopt';
    goalCountBadge.setAttribute('data-tend-goal-count', '');
    goalCountBadge.textContent = t('proj.info.goalCount', { count: (project.goal ?? '').length });
    goalHead.append(goalTitle, goalCountBadge);
    const goalInput = createElIn(doc, 'textarea');
    goalInput.className = 'tend-pjgoal';
    goalInput.setAttribute('data-tend-goal', '');
    goalInput.placeholder = t('proj.info.goalPlaceholder');
    goalInput.value = project.goal ?? '';
    goalInput.rows = 3;
    const goalCount = goalHead.querySelector<HTMLElement>('[data-tend-goal-count]');
    goalInput.addEventListener('input', () => {
      if (goalCount) goalCount.textContent = t('proj.info.goalCount', { count: goalInput.value.length });
    });
    goalInput.addEventListener('change', () => void saveGoal(project, goalInput.value));
    goalCard.append(goalHead, goalInput);

    // 页脚（F-107）
    const footer = createDivIn(doc);
    footer.className = 'tend-pjfoot';
    const createdItem = createDivIn(doc);
    createdItem.className = 'tend-pjfoot-item';
    const createdLabel = createElIn(doc, 'b');
    createdLabel.textContent = t('proj.info.createdLabel');
    const createdValue = createSpanIn(doc);
    createdValue.textContent = created ? formatCreatedAt(project.createdAt) : t('proj.info.unknown');
    createdItem.append(createdLabel, createdValue);
    const idItem = createDivIn(doc);
    idItem.className = 'tend-pjfoot-item';
    const idLabel = createElIn(doc, 'b');
    idLabel.textContent = t('proj.info.identifier');
    const idValue = createSpanIn(doc);
    idValue.className = 'tend-pjmono';
    idValue.textContent = projectIdentifier(project);
    idItem.append(idLabel, idValue);
    footer.append(createdItem, idItem);

    pane.append(head, statsGrid, schedule, reviewPanel, goalCard, footer);
    return pane;
  }

  function buildProgressStat(stats: ReturnType<typeof projectTaskStats>): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-pjstat';
    const head = createDivIn(doc);
    head.className = 'tend-pjstat-head';
    head.textContent = t('proj.stats.progress');
    const big = createDivIn(doc);
    big.className = 'tend-pjstat-big';
    big.textContent = String(stats.done);
    const total = createElIn(doc, 'i');
    total.textContent = `/ ${stats.total}`;
    big.appendChild(total);
    const bar = createDivIn(doc);
    bar.className = 'tend-pjstat-bar';
    bar.appendChild(createElIn(doc, 'i'));
    const foot = createDivIn(doc);
    foot.className = 'tend-pjstat-foot';
    foot.textContent = t('proj.stats.progressFoot', { done: stats.done, open: stats.open });
    box.append(head, big, bar, foot);
    const fill = box.querySelector<HTMLElement>('.tend-pjstat-bar i');
    if (fill) fill.style.width = `${stats.percent}%`;
    return box;
  }

  function buildHoursStat(tasks: readonly Task[]): HTMLElement {
    const hours = plannedHours(tasks);
    const box = createDivIn(doc);
    box.className = 'tend-pjstat';
    const head = createDivIn(doc);
    head.className = 'tend-pjstat-head';
    head.textContent = t('proj.stats.hours');
    const rows = createDivIn(doc);
    rows.className = 'tend-pjhours';
    rows.append(
      buildHoursRow(t('proj.stats.planned'), hours > 0 ? 100 : 0, `${formatHours(hours)}h`),
      buildHoursRow(t('proj.stats.actual'), 0, '0h', true),
    );
    const foot = createDivIn(doc);
    foot.className = 'tend-pjstat-foot';
    foot.textContent = t('proj.stats.hoursFoot');
    box.append(head, rows, foot);
    return box;
  }

  function buildHoursRow(
    name: string,
    width: number,
    value: string,
    real = false,
  ): HTMLElement {
    const row = createDivIn(doc);
    row.className = 'tend-pjhrow';
    const nm = createSpanIn(doc);
    nm.className = 'nm';
    nm.textContent = name;
    const tb = createSpanIn(doc);
    tb.className = real ? 'tb real' : 'tb';
    const fill = createElIn(doc, 'i');
    fill.style.width = `${width}%`;
    tb.appendChild(fill);
    const vl = createSpanIn(doc);
    vl.className = 'vl';
    vl.textContent = value;
    row.append(nm, tb, vl);
    return row;
  }

  function buildSpanStat(project: Project, today: string): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-pjstat';
    const total = projectSpanDays(project);
    const remaining = remainingDays(project, today);
    const percent = spanProgress(project, today);
    const head = createDivIn(doc);
    head.className = 'tend-pjstat-head';
    head.textContent = t('proj.stats.span');
    box.appendChild(head);
    if (!total || !project.startDate || !project.endDate) {
      const empty = createDivIn(doc);
      empty.className = 'tend-pjstat-empty';
      empty.textContent = t('proj.stats.spanEmpty');
      box.appendChild(empty);
      return box;
    }
    const bar = createDivIn(doc);
    bar.className = 'tend-pjspanbar';
    const fill = createElIn(doc, 'i');
    fill.style.width = `${percent}%`;
    const knob = createSpanIn(doc);
    knob.className = 'tend-pjspanbar-knob';
    bar.append(fill, knob);
    const ends = createDivIn(doc);
    ends.className = 'tend-pjspanends';
    const left = createSpanIn(doc);
    left.textContent = project.startDate.slice(5);
    const right = createSpanIn(doc);
    right.textContent = project.endDate.slice(5);
    ends.append(left, right);
    const foot = createDivIn(doc);
    foot.className = 'tend-pjstat-foot';
    foot.textContent =
      remaining === undefined
        ? t('proj.stats.spanTotal', { days: total })
        : t('proj.stats.spanRemaining', { days: remaining, total });
    box.append(bar, ends, foot);
    return box;
  }

  function buildDateField(
    project: Project,
    field: 'startDate' | 'endDate',
    label: string,
  ): HTMLElement {
    const wrapField = createDivIn(doc);
    wrapField.className = 'tend-pjfield';
    const fieldLabel = createElIn(doc, 'label');
    fieldLabel.className = 'tend-pjfield-label';
    fieldLabel.textContent = label;
    // 共享日期选择器：文本保持固定 YYYY-MM-DD，旁边是可见月历面板，
    // 不受浏览器 locale 影响（原生控件在 en-US 下会显示 MM/DD/YYYY）。
    const picker = createDatePicker({
      doc,
      label,
      value: project[field] ?? '',
      today: todayLocal(now()),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-date': field },
      clearAttributes: { 'data-tend-clear': field },
    });
    const input = picker.input;
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      if (!raw) {
        void saveSchedule(project, field, null);
        return;
      }
      if (!isDateString(raw)) {
        toast(t('proj.date.invalid'));
        input.value = project[field] ?? '';
        picker.setValue(project[field] ?? '');
        return;
      }
      void saveSchedule(project, field, raw);
    });
    const id = `tend-pj-date-${Math.random().toString(36).slice(2, 8)}`;
    input.id = id;
    fieldLabel.htmlFor = id;
    wrapField.append(fieldLabel, picker.element);
    return wrapField;
  }

  interface ReviewPreset {
    value: string;
    label: string;
    every: number;
    unit: 'day' | 'week' | 'month';
  }

  const REVIEW_PRESETS: readonly ReviewPreset[] = [
    { value: 'day', label: t('proj.review.preset.day'), every: 1, unit: 'day' },
    { value: 'week', label: t('proj.review.preset.week'), every: 1, unit: 'week' },
    { value: 'biweek', label: t('proj.review.preset.biweek'), every: 2, unit: 'week' },
    { value: 'month', label: t('proj.review.preset.month'), every: 1, unit: 'month' },
  ];

  function buildReviewPanel(project: Project, today: string): HTMLElement {
    const panel = createDivIn(doc);
    panel.className = 'tend-pjpanel tend-pjreview';
    panel.setAttribute('data-tend-review', project.id);
    const head = createDivIn(doc);
    head.className = 'tend-pjsech';
    appendIcon(head, INFO_ICON);
    const reviewTitle = createSpanIn(doc);
    reviewTitle.textContent = t('proj.review.title');
    const reviewOpt = createSpanIn(doc);
    reviewOpt.className = 'tend-pjopt';
    reviewOpt.textContent = t('proj.info.optional');
    head.append(reviewTitle, reviewOpt);
    const fields = createDivIn(doc);
    fields.className = 'tend-pjfrow tend-pjreviewrow';

    const preset = REVIEW_PRESETS.find(
      (item) => item.every === project.reviewEvery && item.unit === project.reviewUnit,
    );
    const selected = hasProjectReview(project) ? preset?.value ?? 'custom' : 'none';

    const select = createElIn(doc, 'select');
    select.className = 'tend-pjselect';
    select.setAttribute('data-tend-review-interval', '');
    select.setAttribute('aria-label', t('proj.review.interval'));
    for (const option of [
      { value: 'none', label: t('proj.review.none') },
      ...REVIEW_PRESETS.map((item) => ({ value: item.value, label: item.label })),
      { value: 'custom', label: t('proj.review.custom') },
    ]) {
      const node = createElIn(doc, 'option');
      node.value = option.value;
      node.textContent = option.label;
      select.appendChild(node);
    }
    select.value = selected;

    const customInput = createElIn(doc, 'input');
    customInput.type = 'number';
    customInput.min = '1';
    customInput.step = '1';
    customInput.className = 'tend-pjtext tend-pjreview-custom';
    customInput.setAttribute('data-tend-review-custom', '');
    customInput.setAttribute('aria-label', t('proj.review.customAria'));
    customInput.value = String(
      hasProjectReview(project) && !preset ? project.reviewEvery : 1,
    );
    customInput.hidden = selected !== 'custom';

    select.addEventListener('change', () => {
      const value = select.value;
      customInput.hidden = value !== 'custom';
      if (value === 'none') {
        void saveReview(project, null, null, null, t('proj.review.disabledToast'));
        return;
      }
      if (value === 'custom') {
        customInput.focus();
        return;
      }
      const choice = REVIEW_PRESETS.find((item) => item.value === value);
      if (choice) void applyReviewInterval(project, choice.every, choice.unit);
    });

    const applyCustom = (): void => {
      const value = Number(customInput.value);
      if (!Number.isInteger(value) || value < 1) {
        toast(t('proj.review.invalidCustom'));
        customInput.focus();
        return;
      }
      void applyReviewInterval(project, value, 'day');
    };
    customInput.addEventListener('change', applyCustom);
    customInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        applyCustom();
      }
    });

    const intervalField = createDivIn(doc);
    intervalField.className = 'tend-pjfield';
    const intervalLabel = createElIn(doc, 'label');
    intervalLabel.className = 'tend-pjfield-label';
    intervalLabel.textContent = t('proj.review.interval');
    const intervalControl = createDivIn(doc);
    intervalControl.className = 'tend-pjreview-interval';
    intervalControl.append(select, customInput);
    intervalField.append(intervalLabel, intervalControl);

    const dateField = createDivIn(doc);
    dateField.className = 'tend-pjfield';
    const dateLabel = createElIn(doc, 'label');
    dateLabel.className = 'tend-pjfield-label';
    dateLabel.textContent = t('proj.review.nextDate');
    const picker = createDatePicker({
      doc,
      label: t('proj.review.nextDate'),
      value: project.nextReview ?? '',
      today,
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-date': 'nextReview' },
      clearAttributes: { 'data-tend-clear': 'nextReview' },
    });
    picker.input.addEventListener('change', () => {
      const raw = picker.input.value.trim();
      if (!raw) {
        void saveReviewDate(project, null);
        return;
      }
      if (!isDateString(raw)) {
        toast(t('proj.date.invalid'));
        picker.setValue(project.nextReview ?? '');
        return;
      }
      void saveReviewDate(project, raw);
    });
    dateField.append(dateLabel, picker.element);

    const reviewed = createElIn(doc, 'button');
    reviewed.type = 'button';
    reviewed.className = 'tend-pjreview-done';
    reviewed.setAttribute('data-tend-review-done', project.id);
    reviewed.textContent = t('proj.card.reviewed');
    reviewed.addEventListener('click', () => void markReviewed(project));

    const actions = createDivIn(doc);
    actions.className = 'tend-pjreview-actions';
    actions.appendChild(reviewed);

    fields.append(intervalField, dateField, actions);
    panel.append(head, fields);
    return panel;
  }

  /** 从某天起按间隔推下次回顾日；非法间隔由调用方先拦截。 */
  function nextReviewFrom(today: string, every: number, unit: 'day' | 'week' | 'month'): string {
    return shiftReviewDate(today, every, unit);
  }

  /** 应用回顾间隔：第一次设置且日期为空时默认「今天 + 间隔」。 */
  async function applyReviewInterval(
    project: Project,
    every: number,
    unit: 'day' | 'week' | 'month',
  ): Promise<void> {
    const today = todayLocal(now());
    const nextReview =
      isDateString(project.nextReview ?? '') ? project.nextReview! : nextReviewFrom(today, every, unit);
    await saveReview(project, every, unit, nextReview, t('proj.review.setToast'));
  }

  async function saveReviewDate(project: Project, value: string | null): Promise<void> {
    const repo = repository();
    if (!repo || typeof repo.patchProject !== 'function') {
      toast(t('proj.review.unsupported'));
      return;
    }
    try {
      await repo.patchProject(project.id, { nextReview: value });
      toast(value ? t('proj.review.dateSaved', { date: value }) : t('proj.review.dateCleared'));
      await refresh();
    } catch (error) {
      toast(t('proj.review.dateFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  async function saveReview(
    project: Project,
    every: number | null,
    unit: 'day' | 'week' | 'month' | null,
    nextReview: string | null,
    message: string,
  ): Promise<void> {
    const repo = repository();
    if (!repo || typeof repo.patchProject !== 'function') {
      toast(t('proj.review.unsupported'));
      return;
    }
    try {
      await repo.patchProject(project.id, {
        reviewEvery: every,
        reviewUnit: unit,
        nextReview,
      });
      toast(message);
      await refresh();
    } catch (error) {
      toast(t('proj.review.setupFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  /**
   * 勾选「已回顾」：从今天起按间隔推算，不按原定回顾日累加。
   * 只有日期、没有间隔时先提示补间隔，不猜下一次。
   */
  async function markReviewed(project: Project): Promise<void> {
    if (!hasProjectReview(project)) {
      toast(t('proj.review.needInterval'));
      return;
    }
    const next = nextReviewFrom(todayLocal(now()), project.reviewEvery, project.reviewUnit);
    const repo = repository();
    if (!repo || typeof repo.patchProject !== 'function') {
      toast(t('proj.review.unsupported'));
      return;
    }
    try {
      await repo.patchProject(project.id, { nextReview: next });
      toast(t('proj.review.marked', { date: next }));
      await refresh();
    } catch (error) {
      toast(t('proj.review.writeFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 写回 ----
  async function cycleStatus(project: Project): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const next = nextProjectStatus(project.status);
    try {
      await repo.updateProject(project.id, { status: next });
      toast(t('proj.status.updated', { status: projectStatusLabel(next) }));
      // 筛选条件保持用户当前选择；项目可能因此离开当前列表，属预期行为
      await refresh();
    } catch (error) {
      toast(t('proj.status.updateFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  async function setColor(project: Project, color: string): Promise<void> {
    const repo = repository();
    if (!repo) return;
    try {
      await repo.updateProject(project.id, { color });
      toast(t('proj.color.updated', { color }));
      await refresh();
    } catch (error) {
      toast(t('proj.color.updateFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  async function saveSchedule(
    project: Project,
    field: 'startDate' | 'endDate',
    value: string | null,
  ): Promise<void> {
    const repo = repository();
    if (!repo) return;
    try {
      if (typeof repo.patchProject === 'function') {
        await repo.patchProject(project.id, { [field]: value });
      } else if (value !== null) {
        await repo.updateProject(project.id, { [field]: value });
      } else {
        await repo.updateProject(project.id, { [field]: '' });
      }
      toast(value === null ? t('proj.date.cleared') : t('proj.date.updated'));
      await refresh();
    } catch (error) {
      toast(t('proj.date.updateFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  /**
   * 编辑项目显示名：只调用既有 `updateProject(id, { name })`。
   * slug、文件路径、任务行里的 `#项目/<slug>` 一律不动；重名在写回层拒绝。
   */
  function openRenameModal(project: Project): void {
    const form = createDivIn(doc);
    form.className = 'tend-pjform';
    const nameInput = textInput(doc, t('proj.field.projectName'), t('proj.rename.placeholder'));
    nameInput.value = project.name;
    nameInput.setAttribute('data-tend-project-name-input', '');
    form.appendChild(field(doc, t('proj.field.projectName'), nameInput));

    ctx.openModal({
      title: t('proj.rename.title'),
      subtitle: t('proj.rename.subtitle'),
      width: 480,
      body: form,
      buttons: [
        { label: t('common.cancel') },
        {
          label: t('common.save'),
          primary: true,
          onClick: async () => {
            const name = nameInput.value.trim();
            if (!name) {
              toast(t('proj.name.required'));
              nameInput.focus();
              return false;
            }
            if (name === project.name) return true;
            const repo = repository();
            if (!repo) return false;
            try {
              await repo.updateProject(project.id, { name });
              toast(t('proj.rename.done', { name }));
              await refresh();
              return true;
            } catch (error) {
              // 重名等写回层校验失败：保留原名称，模态不关闭，方便直接改。
              toast((error as Error).message);
              nameInput.focus();
              return false;
            }
          },
        },
      ],
    });
  }

  async function saveGoal(project: Project, value: string): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const goal = value.trim();
    if ((project.goal ?? '') === goal) return;
    try {
      if (typeof repo.patchProject === 'function') {
        await repo.patchProject(project.id, { goal: goal || null });
      } else {
        await repo.updateProject(project.id, { goal });
      }
      toast(t('proj.goalSaved'));
      await refresh();
    } catch (error) {
      toast(t('proj.goalSaveFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 新建（F-72 / F-78） ----
  function openCreateModal(): void {
    const form = createDivIn(doc);
    form.className = 'tend-pjform';

    const nameInput = textInput(doc, t('proj.field.projectName'), t('proj.create.namePlaceholder'));
    const nameField = field(doc, t('proj.field.projectName'), nameInput);

    const statusSelect = createElIn(doc, 'select');
    statusSelect.className = 'tend-pjselect';
    statusSelect.setAttribute('aria-label', t('proj.create.statusAria'));
    for (const status of ['active', 'archived', 'closed'] as const) {
      const option = createElIn(doc, 'option');
      option.value = status;
      option.textContent = projectStatusLabel(status);
      statusSelect.appendChild(option);
    }

    const colorInput = createElIn(doc, 'input');
    colorInput.type = 'color';
    colorInput.className = 'tend-pjcolorinput';
    colorInput.value = '#c2410c';
    colorInput.setAttribute('aria-label', t('proj.field.color'));

    const row = createDivIn(doc);
    row.className = 'tend-pjform-row';
    row.append(
      field(doc, t('proj.create.field.status'), statusSelect),
      field(doc, t('proj.create.field.color'), colorInput),
    );

    const startPicker = createDatePicker({
      doc,
      label: t('proj.field.startDate'),
      today: todayLocal(now()),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-date': 'startDate' },
    });
    const endPicker = createDatePicker({
      doc,
      label: t('proj.field.endDate'),
      today: todayLocal(now()),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-date': 'endDate' },
    });
    const startInput = startPicker.input;
    const endInput = endPicker.input;
    const dateRow = createDivIn(doc);
    dateRow.className = 'tend-pjform-row';
    dateRow.append(
      dateField(doc, t('proj.field.startDate'), startPicker),
      dateField(doc, t('proj.field.endDate'), endPicker),
    );

    const goalInput = createElIn(doc, 'textarea');
    goalInput.className = 'tend-pjgoal';
    goalInput.rows = 3;
    goalInput.placeholder = t('proj.create.goalPlaceholder');
    goalInput.setAttribute('aria-label', t('proj.field.goal'));
    const goalField = field(doc, t('proj.field.goal'), goalInput);

    form.append(nameField, row, dateRow, goalField);

    ctx.openModal({
      title: t('proj.create.title'),
      subtitle: t('proj.create.subtitle', { path: 'Tend/项目' }),
      width: 520,
      body: form,
      buttons: [
        { label: t('common.cancel') },
        {
          label: t('proj.create'),
          primary: true,
          onClick: async () => {
            const name = nameInput.value.trim();
            if (!name) {
              toast(t('proj.name.required'));
              nameInput.focus();
              return false;
            }
            const startValue = startInput.value.trim();
            const endValue = endInput.value.trim();
            for (const value of [startValue, endValue]) {
              if (value && !isDateString(value)) {
                toast(t('proj.date.invalid'));
                return false;
              }
            }
            const repo = repository();
            if (!repo) return false;
            try {
              const project = await repo.createProject({
                name,
                status: statusSelect.value as ProjectStatus,
                color: colorInput.value.toUpperCase(),
                startDate: startValue || undefined,
                endDate: endValue || undefined,
                goal: goalInput.value.trim() || undefined,
              });
              state.selectedId = project.id;
              // 新建后若当前筛选会隐藏它，回到「总数」，否则用户看不到刚建的项目
              if (state.filter !== 'all' && project.status !== state.filter) state.filter = 'all';
              state.tab = 'info';
              toast(t('proj.create.done', { name: project.name }));
              await refresh();
              return true;
            } catch (error) {
              toast(t('proj.create.failed', { error: (error as Error).message }));
              return false;
            }
          },
        },
      ],
    });
  }

  // ---- 更多（F-101） ----
  function openMoreModal(project: Project): void {
    const info = createDivIn(doc);
    info.className = 'tend-pjmore-box';
    const pathLabel = createDivIn(doc);
    pathLabel.className = 'tend-pjmore-label';
    pathLabel.textContent = t('proj.info.filePath');
    const pathRow = createDivIn(doc);
    pathRow.className = 'tend-pjfin';
    const pathInput = createElIn(doc, 'input');
    pathInput.type = 'text';
    pathInput.className = 'tend-pjdate';
    pathInput.readOnly = true;
    pathInput.value = projectIdentifier(project);
    pathInput.setAttribute('aria-label', t('proj.info.filePath'));
    pathInput.addEventListener('focus', () => pathInput.select());
    pathRow.appendChild(pathInput);
    const hint = createElIn(doc, 'p');
    hint.className = 'tend-pjmore-hint';
    hint.textContent = t('proj.more.hint');
    info.append(pathLabel, pathRow, hint);

    const handle = ctx.openModal({
      title: t('proj.more'),
      width: 480,
      body: info,
      buttons: [
        {
          label: t('proj.more.copyPath'),
          onClick: () => {
            void copyPath(project);
            return false;
          },
        },
        {
          label: t('proj.delete'),
          danger: true,
          onClick: () => {
            handle.close();
            queueMicrotask(() => void confirmDelete(project));
            return false;
          },
        },
        { label: t('common.close') },
      ],
    });
  }

  async function copyPath(project: Project): Promise<void> {
    const path = projectIdentifier(project);
    try {
      const clipboard = window.navigator?.clipboard;
      if (!clipboard?.writeText) throw new Error('当前环境不支持剪贴板');
      await clipboard.writeText(path);
      toast(t('proj.copy.done'));
    } catch {
      toast(t('proj.copy.failed', { path }));
    }
  }

  // ---- 删除（F-76 / F-101）：二次确认 + 回收站 ----
  async function confirmDelete(project: Project): Promise<void> {
    const confirmed = await ctx.confirm({
      title: t('proj.delete'),
      message: t('proj.delete.message', { name: project.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    const repo = repository();
    if (!repo) return;
    try {
      await repo.deleteProject(project.id);
      if (state.selectedId === project.id) state.selectedId = null;
      toast(t('proj.delete.done'));
      await refresh();
    } catch (error) {
      toast(t('proj.delete.failed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 订阅与清理 ----
  const unsubscribe = subscribeRepositoryRefresh(
    ctx.plugin.repository,
    refresh,
    undefined,
    ctx.suspension,
  );

  // 跨日重算「该回顾」计数与列表：项目文件没变，日期条件变了也要更新。
  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    const today = todayLocal(now());
    if (today === state.lastToday) return;
    state.lastToday = today;
    paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    stopGanttPointerClock();
    unsubscribe();
    unsubscribeClock();
    root.remove();
  });

  const repo = repository();
  const projectsSnapshot = peekProjects(repo ?? undefined);
  const tasksSnapshot = peekTasks(repo ?? undefined);
  const goalsSnapshot = peekGoals(repo ?? undefined);
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (goalsSnapshot !== null) state.goals = goalsSnapshot;
  setSidebar(true);
  if (projectsSnapshot !== null || tasksSnapshot !== null || goalsSnapshot !== null) {
    paint();
  } else {
    loadingState.show();
  }
  void refresh();
};

// ---- 小型 DOM 工具 ----

/** 取仓库；测试或预览里没接数据源时返回 null，视图保持空态而不崩。 */
function getRepository(ctx: ViewContext): TendRepository | null {
  const repository = ctx.plugin.repository;
  if (!repository || typeof repository.listProjects !== 'function') return null;
  return repository;
}

function iconButton(doc: Document, className: string, label: string, inner: string): HTMLButtonElement {
  const button = createElIn(doc, 'button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('title', label);
  button.setAttribute('aria-label', label);
  if (inner.trimStart().startsWith('<svg')) {
    setIcon(button, inner);
  } else {
    button.textContent = inner;
  }
  return button;
}

function buildGlobalEmpty(
  doc: Document,
  text: string,
  onCreate?: () => void,
  hint?: string,
): HTMLElement {
  const box = createDivIn(doc);
  box.className = 'tend-pjempty-state';
  const title = createDivIn(doc);
  title.className = 'tend-pjempty-title';
  title.textContent = text;
  box.appendChild(title);
  if (hint) {
    const detail = createElIn(doc, 'p');
    detail.className = 'tend-pjempty-hint';
    detail.textContent = hint;
    box.appendChild(detail);
  }
  if (onCreate) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-pjempty-btn';
    button.textContent = t('proj.side.new');
    button.addEventListener('click', onCreate);
    box.appendChild(button);
  }
  return box;
}

/** 日期字段：label 指向真正承载值的输入框，而不是选择器外壳。 */
function dateField(doc: Document, label: string, picker: DatePickerHandle): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjfield';
  const text = createElIn(doc, 'label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-pj-date-${Math.random().toString(36).slice(2, 8)}`;
  picker.input.id = id;
  text.htmlFor = id;
  wrap.append(text, picker.element);
  return wrap;
}

function field(doc: Document, label: string, control: HTMLElement): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjfield';
  const text = createElIn(doc, 'label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-pj-field-${Math.random().toString(36).slice(2, 8)}`;
  control.id = id;
  text.htmlFor = id;
  wrap.append(text, control);
  return wrap;
}

function textInput(doc: Document, label: string, placeholder: string): HTMLInputElement {
  const input = createElIn(doc, 'input');
  input.type = 'text';
  input.className = 'tend-pjtext';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  return input;
}

/** `YYYY-MM-DD` → `MM-DD`（甘特周轴 / 目标行）。 */
function formatGoalDay(value: string): string {
  return value.length >= 10 ? value.slice(5) : value;
}

/** 目标日期展示：本年只显示月日，跨年带上年份。 */
function formatGoalDate(value: string, today = todayLocal(new Date())): string {
  if (!isDateString(value)) return value;
  return value.slice(0, 4) === today.slice(0, 4) ? value.slice(5) : value;
}

/** 两位补零（甘特时间胶囊）。 */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}
