/**
 * 待办清单 · 四象限（F-23–F-33）。
 *
 * 布局对照 orig-B-topnav.html：顶部快速输入卡 + 2×2 宫格；
 * Q1 暖红 / Q2 橄榄 / Q3 暖黄 / Q4 中性，标题「重要 · 紧急」等。
 *
 * 数据边界：任务与项目全部走 `TendRepository`，订阅 onChange 刷新。
 * 写回只改对应 token（由存储层保证），冲突时用 Toast 明确提示，绝不静默覆盖。
 */
import type { Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import type { Project } from '../model/types';
import {
  QUADRANT_META,
  buildProjectLookup,
  countOpen,
  formatEstimateLabel,
  formatCompletedAtLabel,
  formatScheduledDateLabel,
  groupTasksByQuadrant,
  listUnassignedTasks,
  quadrantMeta,
} from '../model/todo';
import { onTaskLocate, takeTaskLocate } from '../model/locate';
import { takeTodoJump } from '../model/jumpIntent';
import { dueTone, dueToneLabel } from '../model/attention';
import {
  TODO_LISTS,
  buildSmartLists,
  isTodoListId,
  normalizeTodoListId,
  smartListCounts,
  smartListEmptyHint,
  smartListEmptyText,
  smartListHint,
  todoListLabel,
  type SmartListBuckets,
  type TodoListId,
} from '../model/smartList';
import { todayLocal } from '../storage/date';
import { collectTaskTypes } from '../storage/taskLine';
import { openTaskEditor } from '../ui/taskEditor';
import { openNewTaskModal } from '../ui/newTaskModal';
import { createTaskQuickActionsController } from '../ui/taskQuickActions';
import { setIcon, setIconText, createIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { currentTaskColorSkin, taskColorHex } from '../ui/taskAppearance';
import { taskIconDef } from '../model/taskIcons';
import { language, t } from '../i18n';
import { normalizeQuadrantFlags } from '../settings';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { buildRenderSignature, contentFingerprint } from './renderSignature';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

/** 扫描按钮：环形箭头，与 PLUS_ICON 同一套描边。 */
const SCAN_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.2"/>' +
  '<path d="M19.7 5.3v4.2h-4.2"/></svg>';

/** 行内编辑按钮：铅笔。 */
const EDIT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h4.2L19 9.2a2.1 2.1 0 0 0 0-3L17.8 5a2.1 2.1 0 0 0-3 0L4 15.8V20z"/>' +
  '<path d="M13.4 6.4l4.2 4.2"/></svg>';

/** 行内删除按钮：垃圾桶（与项目 / 便签删除图标同一套描边）。 */
const DELETE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4.6 7.2h14.8"/><path d="M9.4 7.2V5.4a1.4 1.4 0 0 1 1.4-1.4h2.4a1.4 1.4 0 0 1 1.4 1.4v1.8"/>' +
  '<path d="M6.8 7.2l.8 11.2a1.6 1.6 0 0 0 1.6 1.5h5.6a1.6 1.6 0 0 0 1.6-1.5l.8-11.2"/>' +
  '<path d="M10.4 10.6v5.6M13.6 10.6v5.6"/></svg>';

/** 象限标题控制：最小化（向上收起）与最大化（向下展开）。 */
const MINIMIZE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 14l6-6 6 6"/></svg>';

const MAXIMIZE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 10l6 6 6-6"/></svg>';

/** 隐藏 / 显示已完成任务：眼睛与带斜线的眼睛，与最小化按钮同一套描边。 */
const HIDE_COMPLETED_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3.5 12s3.1-5.4 8.5-5.4 8.5 5.4 8.5 5.4-3.1 5.4-8.5 5.4S3.5 12 3.5 12z"/>' +
  '<circle cx="12" cy="12" r="2.4"/><path d="M4.5 4.5l15 15"/></svg>';

const SHOW_COMPLETED_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3.5 12s3.1-5.4 8.5-5.4 8.5 5.4 8.5 5.4-3.1 5.4-8.5 5.4S3.5 12 3.5 12z"/>' +
  '<circle cx="12" cy="12" r="2.4"/></svg>';

/** 顶部范围菜单勾选 / 放大镜 / 范围下拉箭头：与现有内联 SVG 同一套描边。 */
const SCOPE_CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/>' +
  '<path d="M15.5 15.5l5 5"/></svg>';

const CHEVRON_DOWN_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';

/** 待分配列在拖拽落点上的标记；与四象限的 Q1–Q4 区分开。 */
const UNASSIGNED_TARGET = 'none';

/** 首屏每个分区最多渲染的行数；「加载更多」每次追加同一批次大小（0.8.0）。 */
const INITIAL_SECTION_LIMIT = 60;
const SECTION_LOAD_STEP = 60;

type SectionKey = 'unassigned' | Quadrant | 'smart';
type ScopeArea = 'unassigned' | Quadrant;

const SCOPE_AREAS: readonly ScopeArea[] = ['unassigned', 'Q1', 'Q2', 'Q3', 'Q4'];
const DEFAULT_SCOPE: Record<ScopeArea, boolean> = {
  unassigned: true,
  Q1: true,
  Q2: true,
  Q3: true,
  Q4: true,
};

interface TaskRowOptions {
  showPath?: boolean;
  draggable?: boolean;
  tokens?: readonly string[];
}

interface SectionRenderState {
  list: HTMLElement;
  tasks: Task[];
  options: TaskRowOptions;
  renderedCount: number;
  more: HTMLElement | null;
}

/** 渲染四象限待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  // Dashboard 双击跳转过来时只改本次显示，不写回用户记住的 todoList 设置。
  const jump = takeTodoJump();
  let pendingQuadrant: Quadrant | null = jump?.quadrant ?? null;
  let quadrantLocateTimer: number | null = null;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 正在拖拽的任务 id（指针拖拽与合成 drag 事件共用）。 */
    draggingId: null as string | null,
    /** 扫描 / 批量删除进行中，避免并发重入。 */
    scanning: false,
    deletingDone: false,
    disposed: false,
    /** 今天（`YYYY-MM-DD`），到期 / 逾期标记用。 */
    today: todayLocal(ctx.clock.now()),
    /** 当前固定列表；默认四象限，非法值回落。 */
    list: jump ? normalizeTodoListId(jump.list) : normalizeTodoListId(ctx.plugin.settings.todoList),
    /** 四象限各自的折叠状态（最小化 / 最大化），默认全部展开。 */
    collapsed: normalizeQuadrantFlags(ctx.plugin.settings.todoCollapsed),
    /** 四象限各自是否隐藏已完成任务，默认全部显示。 */
    hideCompleted: normalizeQuadrantFlags(ctx.plugin.settings.todoHideCompleted),
    /** 顶部组合筛选：关键词与已选区域范围（默认 5 区全选）。 */
    query: '',
    scope: { ...DEFAULT_SCOPE } as Record<ScopeArea, boolean>,
    scopeOpen: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-todo';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);
  const sectionLimits = new Map<SectionKey, number>();
  const sections = new Map<SectionKey, SectionRenderState>();
  const renderedTasks = new Map<string, Task>();
  let projectLookup = buildProjectLookup(state.projects);
  let paintColorSkin = currentTaskColorSkin(doc);

  // ---- 固定智能列表切换（本轮） ----
  const listBar = createElIn(doc, 'nav');
  listBar.className = 'tend-todo-lists';
  listBar.setAttribute('role', 'group');
  listBar.setAttribute('aria-label', t('todo.aria.lists'));
  const listButtons = new Map<TodoListId, HTMLButtonElement>();
  const listCounts = new Map<TodoListId, HTMLElement>();
  for (const definition of TODO_LISTS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-todo-listtab';
    button.setAttribute('data-tend-todo-list', definition.id);
    const label = createSpanIn(doc);
    label.textContent = definition.label;
    const count = createElIn(doc, 'b');
    count.className = 'tend-todo-listcount';
    count.textContent = '0';
    button.append(label, count);
    button.addEventListener('click', () => switchList(definition.id));
    listBar.appendChild(button);
    listButtons.set(definition.id, button);
    listCounts.set(definition.id, count);
  }

  // ---- 顶部组合筛选：先选象限范围，再实时搜索（仅四象限视图显示） ----
  const topbar = createDivIn(doc);
  topbar.className = 'tend-todo-topbar';

  const scopeBar = createDivIn(doc);
  scopeBar.className = 'tend-todo-scopebar';

  const scopeSearch = createDivIn(doc);
  scopeSearch.id = 'scopeSearch';
  scopeSearch.className = 'tend-scope-search';

  const scopeWrap = createDivIn(doc);
  scopeWrap.className = 'tend-scopewrap';
  scopeWrap.id = 'scopeWrap';

  const scopeBtn = createElIn(doc, 'button');
  scopeBtn.type = 'button';
  scopeBtn.className = 'tend-scopebtn';
  scopeBtn.id = 'scopeBtn';
  scopeBtn.setAttribute('aria-haspopup', 'listbox');
  scopeBtn.setAttribute('aria-expanded', 'false');
  scopeBtn.setAttribute('aria-controls', 'scopeMenu');
  scopeBtn.setAttribute('title', t('todo.scope.areaAria'));
  scopeBtn.setAttribute('aria-label', t('todo.scope.areaAria'));
  const scopeText = createSpanIn(doc);
  scopeText.className = 'tend-scopetext';
  scopeText.id = 'scopeText';
  scopeText.textContent = t('todo.scope.allAreas');
  scopeBtn.appendChild(scopeText);
  const scopeChev = createIcon(CHEVRON_DOWN_ICON, doc);
  if (scopeChev) {
    scopeChev.classList.add('tend-scopechev');
    scopeChev.setAttribute('aria-hidden', 'true');
    scopeBtn.appendChild(scopeChev);
  }
  scopeBtn.addEventListener('click', () => {
    if (state.scopeOpen) closeScopeMenu();
    else openScopeMenu();
  });

  const scopeMenu = createDivIn(doc);
  scopeMenu.className = 'tend-scopemenu';
  scopeMenu.id = 'scopeMenu';
  scopeMenu.setAttribute('role', 'listbox');
  scopeMenu.setAttribute('aria-multiselectable', 'true');
  scopeMenu.setAttribute('aria-label', t('todo.scope.menuAria'));
  scopeMenu.hidden = true;

  const scopeAll = createElIn(doc, 'button');
  scopeAll.type = 'button';
  scopeAll.className = 'tend-scope-opt tend-scope-all';
  scopeAll.id = 'scopeAll';
  scopeAll.setAttribute('role', 'option');
  scopeAll.setAttribute('aria-selected', 'true');
  scopeAll.setAttribute('data-scope-all', '');
  const scopeAllCheck = createSpanIn(doc);
  scopeAllCheck.className = 'tend-scope-check';
  scopeAllCheck.setAttribute('aria-hidden', 'true');
  setIcon(scopeAllCheck, SCOPE_CHECK_ICON);
  const scopeAllName = createSpanIn(doc);
  scopeAllName.className = 'tend-scope-name';
  scopeAllName.textContent = t('todo.scope.all');
  const scopeAllNote = createSpanIn(doc);
  scopeAllNote.className = 'tend-scope-note';
  scopeAllNote.textContent = t('todo.scope.toggleAll');
  scopeAll.append(scopeAllCheck, scopeAllName, scopeAllNote);
  scopeAll.addEventListener('click', () => toggleAllScope());
  scopeMenu.appendChild(scopeAll);

  const scopeSep = createDivIn(doc);
  scopeSep.className = 'tend-scope-sep';
  scopeSep.setAttribute('aria-hidden', 'true');
  scopeMenu.appendChild(scopeSep);

  const scopeLabels = new Map<ScopeArea, string>();
  scopeLabels.set('unassigned', t('todo.scope.unassigned'));
  for (const meta of QUADRANT_META) {
    scopeLabels.set(meta.id, `${meta.short} ${meta.title}`);
  }
  const scopeDots: Record<ScopeArea, string> = {
    unassigned: 'sc-unassigned',
    Q1: 'sc-q1',
    Q2: 'sc-q2',
    Q3: 'sc-q3',
    Q4: 'sc-q4',
  };
  for (const area of SCOPE_AREAS) {
    const label = scopeLabels.get(area) ?? area;
    const item = createDivIn(doc);
    item.className = 'tend-scope-item';
    const opt = createElIn(doc, 'button');
    opt.type = 'button';
    opt.className = 'tend-scope-opt';
    opt.setAttribute('role', 'option');
    opt.setAttribute('aria-selected', 'true');
    opt.setAttribute('data-scope', area);
    opt.setAttribute('aria-label', t('todo.scope.optionAria', { area: label }));
    const check = createSpanIn(doc);
    check.className = 'tend-scope-check';
    check.setAttribute('aria-hidden', 'true');
    setIcon(check, SCOPE_CHECK_ICON);
    const dot = createSpanIn(doc);
    dot.className = `tend-scope-dot ${scopeDots[area]}`;
    dot.setAttribute('aria-hidden', 'true');
    const name = createSpanIn(doc);
    name.className = 'tend-scope-name';
    name.textContent = label;
    opt.append(check, dot, name);
    opt.addEventListener('click', () => toggleScopeArea(area));
    const only = createElIn(doc, 'button');
    only.type = 'button';
    only.className = 'tend-scope-only';
    only.setAttribute('data-scope-only', area);
    only.setAttribute('title', t('todo.scope.onlyArea', { area: label }));
    only.setAttribute('aria-label', t('todo.scope.onlyArea', { area: label }));
    only.textContent = t('todo.scope.only');
    only.addEventListener('click', () => onlyScopeArea(area));
    item.append(opt, only);
    scopeMenu.appendChild(item);
  }
  scopeWrap.append(scopeBtn, scopeMenu);

  const scopeDivider = createSpanIn(doc);
  scopeDivider.className = 'tend-scope-divider';
  scopeDivider.setAttribute('aria-hidden', 'true');

  const globalSearch = createDivIn(doc);
  globalSearch.className = 'tend-globalsearch';
  const searchIcon = createIcon(SEARCH_ICON, doc);
  if (searchIcon) {
    searchIcon.classList.add('tend-globalsearch-ic');
    searchIcon.setAttribute('aria-hidden', 'true');
    globalSearch.appendChild(searchIcon);
  }
  const todoSearchInput = createElIn(doc, 'input');
  todoSearchInput.id = 'todoSearch';
  todoSearchInput.className = 'tend-globalsearch-input';
  todoSearchInput.type = 'search';
  todoSearchInput.placeholder = t('todo.search.placeholder');
  todoSearchInput.setAttribute('autocomplete', 'off');
  todoSearchInput.setAttribute('spellcheck', 'false');
  todoSearchInput.setAttribute('aria-label', t('todo.search.aria'));
  todoSearchInput.addEventListener('input', () => setQuery(todoSearchInput.value));
  const todoSearchClear = createElIn(doc, 'button');
  todoSearchClear.type = 'button';
  todoSearchClear.id = 'todoSearchClear';
  todoSearchClear.className = 'tend-globalsearch-clear';
  todoSearchClear.setAttribute('aria-label', t('todo.search.clear'));
  todoSearchClear.setAttribute('title', t('todo.search.clear'));
  todoSearchClear.hidden = true;
  todoSearchClear.textContent = '×';
  todoSearchClear.addEventListener('click', () => {
    clearQuery();
    try {
      todoSearchInput.focus({ preventScroll: true });
    } catch {
      todoSearchInput.focus();
    }
  });
  globalSearch.append(todoSearchInput, todoSearchClear);
  scopeSearch.append(scopeWrap, scopeDivider, globalSearch);

  const hitPill = createSpanIn(doc);
  hitPill.id = 'searchHit';
  hitPill.className = 'tend-hitpill';
  hitPill.setAttribute('role', 'status');
  hitPill.setAttribute('aria-live', 'polite');
  hitPill.hidden = true;
  scopeBar.append(scopeSearch, hitPill);
  scopeBar.hidden = state.list !== 'quadrants';
  topbar.append(listBar, scopeBar);
  root.classList.toggle('tend-todo-quadrants', state.list === 'quadrants');

  // ---- 单个智能列表（切换后替换四象限宫格） ----
  const smartPanel = createElIn(doc, 'section');
  smartPanel.className = 'tend-todo-smart';
  smartPanel.hidden = true;
  smartPanel.setAttribute('data-tend-smart-panel', '');

  const smartHead = createElIn(doc, 'header');
  smartHead.className = 'tend-todo-smarthead';
  const smartTitle = createElIn(doc, 'h2');
  smartTitle.className = 'tend-todo-smarttitle';
  const smartCount = createSpanIn(doc);
  smartCount.className = 'tend-todo-smartcount';
  const smartActions = createDivIn(doc);
  smartActions.className = 'tend-todo-smartactions';
  const smartPlan = createElIn(doc, 'button');
  smartPlan.type = 'button';
  smartPlan.className = 'tend-todo-smartplan';
  smartPlan.setAttribute('data-tend-smart-plan', '');
  smartPlan.textContent = t('todo.action.planInbox');
  smartPlan.hidden = true;
  smartPlan.addEventListener('click', () => {
    void ctx.plugin.openInboxPlanner?.();
  });
  smartActions.appendChild(smartPlan);
  smartHead.append(smartTitle, smartCount, smartActions);

  const smartList = createDivIn(doc);
  smartList.className = 'tend-todo-list tend-todo-smartlist';
  smartList.setAttribute('role', 'list');
  const smartEmpty = createDivIn(doc);
  smartEmpty.className = 'tend-todo-empty';
  smartEmpty.hidden = true;
  smartPanel.append(smartHead, smartList, smartEmpty);

  /** 切换到某个固定列表：记住选择并重绘。 */
  function switchList(id: TodoListId): void {
    const next = normalizeTodoListId(id);
    if (state.list === next) return;
    state.list = next;
    sectionLimits.clear();
    closeScopeMenu();
    // 只在合法值上写设置；未实现宿主时保持内存状态即可。
    void ctx.plugin.setTodoList?.(next);
    paint();
  }

  // ---- 2×2 宫格 + 左侧待分配列（F-27） ----
  const grid = createDivIn(doc);
  grid.className = 'tend-todo-grid';

  // 待分配列：中性面板，不做成第五个着色象限；桌面跨两行，窄屏排在四象限之前。
  const unassignedBox = createElIn(doc, 'section');
  unassignedBox.className = 'tend-todo-unassigned';
  unassignedBox.setAttribute('data-tend-quadrant', UNASSIGNED_TARGET);
  unassignedBox.setAttribute('data-tend-unassigned', '');
  unassignedBox.setAttribute('aria-label', t('todo.unassigned.title'));

  const unassignedHeader = createElIn(doc, 'header');
  unassignedHeader.className = 'tend-todo-qhead';
  const unassignedTitle = createElIn(doc, 'b');
  unassignedTitle.className = 'tend-todo-qtitle';
  unassignedTitle.textContent = t('todo.unassigned.title');
  const unassignedCount = createSpanIn(doc);
  unassignedCount.className = 'tend-todo-qcount';
  unassignedCount.textContent = '0';
  unassignedCount.setAttribute('title', t('todo.openCount'));
  unassignedHeader.append(unassignedTitle, unassignedCount);

  const unassignedList = createDivIn(doc);
  unassignedList.className = 'tend-todo-list';
  unassignedList.setAttribute('data-tend-list', UNASSIGNED_TARGET);
  unassignedList.setAttribute('role', 'list');

  const unassignedEmpty = createDivIn(doc);
  unassignedEmpty.className = 'tend-todo-empty';
  unassignedEmpty.textContent = t('todo.empty.unassigned');
  unassignedEmpty.hidden = true;

  const unassignedFoot = createDivIn(doc);
  unassignedFoot.className = 'tend-todo-qfoot';
  const unassignedAdd = createElIn(doc, 'button');
  unassignedAdd.type = 'button';
  unassignedAdd.className = 'tend-todo-qadd';
  unassignedAdd.setAttribute('data-tend-add', UNASSIGNED_TARGET);
  setIconText(unassignedAdd, PLUS_ICON, t('common.add'));
  unassignedAdd.addEventListener('click', () => {
    openNewTaskFromTodo(null);
  });
  const unassignedScan = createElIn(doc, 'button');
  unassignedScan.type = 'button';
  unassignedScan.className = 'tend-todo-qadd';
  unassignedScan.setAttribute('data-tend-scan', '');
  setIconText(unassignedScan, SCAN_ICON, t('todo.action.scan'));
  unassignedScan.addEventListener('click', () => void scanAll());

  const unassignedDeleteDone = createElIn(doc, 'button');
  unassignedDeleteDone.type = 'button';
  unassignedDeleteDone.className = 'tend-todo-qadd';
  unassignedDeleteDone.setAttribute('data-tend-delete-done', '');
  setIconText(unassignedDeleteDone, DELETE_ICON, t('todo.action.deleteDone'));
  unassignedDeleteDone.disabled = true;
  unassignedDeleteDone.addEventListener('click', () => void deleteCompletedUnassigned());

  unassignedFoot.append(unassignedAdd, unassignedScan, unassignedDeleteDone);

  unassignedBox.append(unassignedHeader, unassignedList, unassignedEmpty, unassignedFoot);
  grid.appendChild(unassignedBox);

  const quadrantRoots = new Map<
    Quadrant,
    {
      box: HTMLElement;
      list: HTMLElement;
      empty: HTMLElement;
      foot: HTMLElement;
      count: HTMLElement;
      collapseButton: HTMLButtonElement;
      hideCompletedButton: HTMLButtonElement;
    }
  >();

  for (const meta of QUADRANT_META) {
    const box = createElIn(doc, 'section');
    box.className = `tend-todo-q tend-todo-${meta.id.toLowerCase()}`;
    box.setAttribute('data-tend-quadrant', meta.id);
    box.setAttribute('aria-label', `${meta.title} · ${meta.hint}`);

    const header = createElIn(doc, 'header');
    header.className = 'tend-todo-qhead';
    const title = createElIn(doc, 'b');
    title.className = 'tend-todo-qtitle';
    title.textContent = meta.title;
    const hint = createSpanIn(doc);
    hint.className = 'tend-todo-qhint';
    hint.textContent = meta.hint;
    const count = createSpanIn(doc);
    count.className = 'tend-todo-qcount';
    count.textContent = '0';
    count.setAttribute('title', t('todo.openCount'));

    const actions = createDivIn(doc);
    actions.className = 'tend-todo-qactions';

    const collapseButton = createElIn(doc, 'button');
    collapseButton.type = 'button';
    collapseButton.className = 'tend-todo-qbtn tend-todo-qcollapse';
    collapseButton.setAttribute('data-tend-quadrant-collapse', meta.id);
    collapseButton.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleQuadrantCollapsed(meta.id);
    });

    const hideCompletedButton = createElIn(doc, 'button');
    hideCompletedButton.type = 'button';
    hideCompletedButton.className = 'tend-todo-qbtn tend-todo-qhide';
    hideCompletedButton.setAttribute('data-tend-quadrant-hide-completed', meta.id);
    hideCompletedButton.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleQuadrantHideCompleted(meta.id);
    });

    actions.append(collapseButton, hideCompletedButton);
    header.append(title, hint, count, actions);

    const list = createDivIn(doc);
    list.className = 'tend-todo-list';
    list.setAttribute('data-tend-list', meta.id);
    list.setAttribute('role', 'list');

    const empty = createDivIn(doc);
    empty.className = 'tend-todo-empty';
    empty.textContent = t('todo.empty.default');
    empty.hidden = true;

    const foot = createDivIn(doc);
    foot.className = 'tend-todo-qfoot';
    const add = createElIn(doc, 'button');
    add.type = 'button';
    add.className = 'tend-todo-qadd';
    add.setAttribute('data-tend-add', meta.id);
    setIconText(add, PLUS_ICON, t('common.add'));
    add.addEventListener('click', () => {
      openNewTaskFromTodo(meta.id);
    });
    foot.appendChild(add);

    box.append(header, list, empty, foot);
    grid.appendChild(box);
    quadrantRoots.set(meta.id, {
      box,
      list,
      empty,
      foot,
      count,
      collapseButton,
      hideCompletedButton,
    });
    updateQuadrantControls(meta.id);
  }

  root.append(topbar, grid, smartPanel);
  const delegatedLists: HTMLElement[] = [unassignedList, smartList];
  for (const refs of quadrantRoots.values()) delegatedLists.push(refs.list);

  // ---- 新建任务弹框（0.8）：象限入口只带默认象限，不再保留就地输入栏 ----
  function openNewTaskFromTodo(quadrant: Quadrant | null): void {
    if (ctx.openNewTask) {
      ctx.openNewTask({ defaultQuadrant: quadrant });
      return;
    }
    openNewTaskModal({
      container: ctx.root,
      doc,
      repository: ctx.plugin.repository,
      projects: state.projects,
      today: state.today,
      defaultQuadrant: quadrant,
      toast: (message) => ctx.toast.show(message),
      resolveLanding: (date) => ctx.plugin.resolveTaskLanding?.(date),
    });
  }

  const toast = (message: string): void => ctx.toast.show(message);
  const quickActions = createTaskQuickActionsController({
    doc,
    repository: ctx.plugin.repository,
    projects: () => state.projects,
    today: () => state.today,
    focusTimer: ctx.focusTimer,
    toast,
    onChanged: () => {
      void refresh();
    },
  });

  /** 打开共用「编辑任务」；描述角标额外把焦点放到描述框。 */
  function openEditor(task: Task, focusDescription = false): void {
    openTaskEditor(
      task,
      state.projects,
      {
        doc,
        openModal: (options) => ctx.openModal(options),
        toast,
        repository: ctx.plugin.repository,
        listMarkdownFiles: () =>
          (ctx.plugin.listMarkdownFiles?.() ?? []).map((path) => ({ path })),
        resolveLink: (linkpath, sourcePath) =>
          ctx.plugin.resolveLink?.(linkpath, sourcePath) ?? null,
        openFile: (path) => ctx.plugin.openFile?.(path) ?? Promise.resolve(false),
        taskTypes: collectTaskTypes(state.tasks),
      },
      () => void refresh(),
      { focusDescription },
    );
  }

  /** 打开任务关联的库内笔记；解析或打开失败只提示，绝不删任务字段。 */
  async function openLinkedNote(task: Task): Promise<void> {
    const target = task.linkedNote?.trim();
    if (!target) return;
    const path = ctx.plugin.resolveLink?.(target, task.filePath) ?? null;
    if (!path || !ctx.plugin.openFile) {
      toast(t('todo.toast.noteNotFound'));
      return;
    }
    try {
      const opened = await ctx.plugin.openFile(path);
      if (!opened) toast(t('todo.toast.noteNotFound'));
    } catch {
      toast(t('todo.toast.noteNotFound'));
    }
  }

  // ---- 数据加载 ----

  let pendingReload = false;
  let loading = false;
  let lastRenderSignature: string | null = null;
  let snapshotComplete = false;

  function renderSignature(): string | null {
    return buildRenderSignature(ctx.plugin.repository, [
      state.today,
      state.list,
      state.collapsed,
      state.hideCompleted,
      state.query,
      SCOPE_AREAS.map((area) => (state.scope[area] ? 1 : 0)),
      language,
      paintColorSkin,
      ctx.plugin.repository.getInboxPath?.() ?? '',
      contentFingerprint(state.projects),
    ]);
  }

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    if (typeof repository?.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    if (loading) {
      pendingReload = true;
      return;
    }
    loading = true;
    try {
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function' ? repository.listProjects() : Promise.resolve([]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      snapshotComplete = true;
      const signature = renderSignature();
      if (signature === null || signature !== lastRenderSignature) {
        paint();
      }
      locatePendingTask();
      locatePendingQuadrant();
    } catch (error) {
      if (!state.disposed) toast(t('todo.toast.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      loading = false;
      if (pendingReload && !state.disposed) {
        pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 渲染 ----

  function paint(): void {
    if (state.disposed) return;
    renderedTasks.clear();
    sections.clear();
    projectLookup = buildProjectLookup(state.projects);
    paintColorSkin = currentTaskColorSkin(doc);
    quickActions.reset();
    const quadrants = state.list === 'quadrants';
    root.classList.toggle('tend-todo-quadrants', quadrants);
    scopeBar.hidden = !quadrants;
    if (!quadrants) closeScopeMenu();
    const inboxPath = ctx.plugin.repository.getInboxPath?.() ?? '';
    const buckets = buildSmartLists(state.tasks, state.today, inboxPath);
    paintListBar(buckets);

    if (quadrants) {
      grid.hidden = false;
      smartPanel.hidden = true;
      paintQuadrants();
      finishPaint();
      return;
    }

    grid.hidden = true;
    smartPanel.hidden = false;
    paintSmartList(buckets);
    syncFilterUI();
    updateHitPill(0, 0);
    finishPaint();
  }

  function finishPaint(): void {
    // 快照完整时才记录签名；只有部分快照时保持 null，等 refresh 补齐后再画一帧。
    lastRenderSignature = snapshotComplete ? renderSignature() : null;
  }

  function getSectionLimit(key: SectionKey): number {
    return sectionLimits.get(key) ?? INITIAL_SECTION_LIMIT;
  }

  function syncLoadMore(key: SectionKey): void {
    const section = sections.get(key);
    if (!section) return;
    section.more?.remove();
    section.more = null;
    if (section.renderedCount >= section.tasks.length) return;
    const wrapper = createDivIn(doc);
    wrapper.className = 'tend-todo-loadmore';
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-todo-loadmore-btn';
    button.setAttribute('data-tend-load-more', key);
    button.setAttribute('data-tend-todo-load-more', key);
    button.textContent = t('todo.loadMore', {
      count: section.tasks.length - section.renderedCount,
    });
    wrapper.appendChild(button);
    section.list.appendChild(wrapper);
    section.more = wrapper;
  }

  function appendSectionRows(key: SectionKey, limit: number): void {
    const section = sections.get(key);
    if (!section) return;
    const end = Math.min(limit, section.tasks.length);
    if (end > section.renderedCount) {
      const fragment = doc.createDocumentFragment();
      for (let index = section.renderedCount; index < end; index += 1) {
        const task = section.tasks[index];
        if (task) fragment.appendChild(buildTaskRow(task, section.options));
      }
      section.more?.remove();
      section.more = null;
      section.list.appendChild(fragment);
      section.renderedCount = end;
    }
    syncLoadMore(key);
  }

  function renderSection(
    key: SectionKey,
    list: HTMLElement,
    tasks: Task[],
    options: TaskRowOptions,
  ): void {
    list.textContent = '';
    sections.set(key, {
      list,
      tasks,
      options,
      renderedCount: 0,
      more: null,
    });
    appendSectionRows(key, getSectionLimit(key));
  }

  function loadMoreSection(keyValue: string): void {
    const key = keyValue as SectionKey;
    if (!sections.has(key)) return;
    const nextLimit = getSectionLimit(key) + SECTION_LOAD_STEP;
    sectionLimits.set(key, nextLimit);
    appendSectionRows(key, nextLimit);
  }

  function paintListBar(buckets: SmartListBuckets): void {
    const counts = smartListCounts(state.tasks, buckets);
    for (const definition of TODO_LISTS) {
      const button = listButtons.get(definition.id);
      const count = listCounts.get(definition.id);
      if (count) count.textContent = String(counts[definition.id]);
      if (!button) continue;
      const active = state.list === definition.id;
      button.classList.toggle('tend-on', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  // ---- 顶部「先选象限再搜索」组合筛选 ----

  function getTokens(value: string): string[] {
    const raw = String(value ?? '').trim();
    if (!raw) return [];
    return raw
      .split(/\s+/)
      .map((token) => token.replace(/^#+/, '').toLowerCase())
      .filter(Boolean);
  }

  function matchTask(task: Task, tokens: readonly string[]): boolean {
    if (!tokens.length) return true;
    const project = task.projectId ? projectLookup(task.projectId) : undefined;
    const haystack = [
      task.title || '',
      project?.name ?? '',
      task.projectId ?? '',
      (task.tags || []).join(' '),
    ]
      .join(' ')
      .toLowerCase();
    for (const token of tokens) {
      if (!haystack.includes(token)) return false;
    }
    return true;
  }

  function isScopeArea(value: string): value is ScopeArea {
    return (SCOPE_AREAS as readonly string[]).includes(value);
  }

  function selectedAreas(): ScopeArea[] {
    return SCOPE_AREAS.filter((area) => state.scope[area]);
  }

  function allAreasSelected(): boolean {
    return SCOPE_AREAS.every((area) => state.scope[area]);
  }

  function scopeAreaLabel(area: ScopeArea): string {
    return area === 'unassigned' ? t('todo.scope.unassigned') : area;
  }

  function scopeSummary(): string {
    const selected = selectedAreas();
    if (selected.length === SCOPE_AREAS.length) return t('todo.scope.allAreas');
    if (!selected.length) return t('todo.scope.none');
    if (selected.length === 1) return scopeAreaLabel(selected[0]);
    if (selected.length === 2) {
      if (selected[0] === 'unassigned') {
        return `${scopeAreaLabel(selected[0])} + ${scopeAreaLabel(selected[1])}`;
      }
      return `${scopeAreaLabel(selected[0])} · ${scopeAreaLabel(selected[1])}`;
    }
    return t('todo.scope.selectedCount', { count: selected.length });
  }

  function updateScopeUI(): void {
    scopeText.textContent = scopeSummary();
    let count = 0;
    for (const area of SCOPE_AREAS) {
      const on = !!state.scope[area];
      if (on) count += 1;
      const opt = scopeMenu.querySelector<HTMLElement>(`[data-scope="${area}"]`);
      if (opt) {
        opt.setAttribute('aria-selected', on ? 'true' : 'false');
        opt.classList.toggle('on', on);
      }
    }
    const all = count === SCOPE_AREAS.length;
    scopeAll.setAttribute('aria-selected', all ? 'true' : 'false');
    scopeAll.classList.toggle('is-partial', count > 0 && !all);
    scopeAll.classList.toggle('on', all);
  }

  function syncFilterUI(): void {
    const value = String(state.query ?? '');
    if (todoSearchInput.value !== value) todoSearchInput.value = value;
    todoSearchClear.hidden = value.length === 0;
    updateScopeUI();
  }

  function updateHitPill(hits: number, total: number): void {
    if (!getTokens(state.query).length || state.list !== 'quadrants') {
      hitPill.hidden = true;
      hitPill.textContent = '';
      return;
    }
    hitPill.hidden = false;
    hitPill.textContent = '';
    // 用占位符把译文拆成文本段与加粗数字，避免控制字符触发 no-control-regex。
    const hitsMark = '{hits}';
    const totalMark = '{total}';
    const template = t('todo.search.hit', { hits: hitsMark, total: totalMark });
    const token = /\{(hits|total)\}/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = token.exec(template)) !== null) {
      if (match.index > cursor) {
        hitPill.appendChild(doc.createTextNode(template.slice(cursor, match.index)));
      }
      const strong = doc.createElement('b');
      strong.textContent = String(match[1] === 'hits' ? hits : total);
      hitPill.appendChild(strong);
      cursor = match.index + match[0].length;
    }
    if (cursor < template.length) {
      hitPill.appendChild(doc.createTextNode(template.slice(cursor)));
    }
  }

  function openScopeMenu(): void {
    state.scopeOpen = true;
    scopeMenu.hidden = false;
    scopeBtn.setAttribute('aria-expanded', 'true');
    scopeWrap.classList.add('open');
    updateScopeUI();
  }

  function closeScopeMenu(): void {
    state.scopeOpen = false;
    scopeMenu.hidden = true;
    scopeBtn.setAttribute('aria-expanded', 'false');
    scopeWrap.classList.remove('open');
  }

  function setQuery(value: string): void {
    const next = String(value ?? '');
    if (state.query === next) return;
    state.query = next;
    sectionLimits.clear();
    paint();
  }

  function clearQuery(): void {
    if (!state.query) {
      syncFilterUI();
      return;
    }
    state.query = '';
    sectionLimits.clear();
    paint();
  }

  function setScopeAll(on: boolean): void {
    const next = !!on;
    let changed = false;
    for (const area of SCOPE_AREAS) {
      if (state.scope[area] !== next) {
        state.scope[area] = next;
        changed = true;
      }
    }
    if (!changed) {
      syncFilterUI();
      return;
    }
    sectionLimits.clear();
    paint();
  }

  function toggleAllScope(): void {
    setScopeAll(!allAreasSelected());
  }

  function toggleScopeArea(area: string): void {
    if (!isScopeArea(area)) return;
    state.scope[area] = !state.scope[area];
    sectionLimits.clear();
    paint();
  }

  function onlyScopeArea(area: string): void {
    if (!isScopeArea(area)) return;
    let changed = false;
    for (const key of SCOPE_AREAS) {
      const next = key === area;
      if (state.scope[key] !== next) {
        state.scope[key] = next;
        changed = true;
      }
    }
    if (changed) {
      sectionLimits.clear();
      paint();
    } else {
      syncFilterUI();
    }
    closeScopeMenu();
  }

  function paintQuadrants(): void {
    const groups = groupTasksByQuadrant(state.tasks);
    const tokens = getTokens(state.query);
    const filtering = tokens.length > 0;
    let hitCount = 0;
    let scopeTotal = 0;

    // 待分配：全库无象限任务；未完成在前、已完成在后。
    const unassigned = listUnassignedTasks(state.tasks);
    const unassignedSelected = !!state.scope.unassigned;
    const unassignedMatched =
      unassignedSelected && filtering
        ? unassigned.filter((task) => matchTask(task, tokens))
        : unassigned;
    const unassignedTokens = unassignedSelected ? tokens : [];
    if (unassignedSelected) {
      hitCount += unassignedMatched.length;
      scopeTotal += unassigned.length;
    }
    renderSection('unassigned', unassignedList, unassignedMatched, {
      showPath: true,
      tokens: unassignedTokens,
    });
    const unassignedFiltered = unassignedSelected && filtering;
    unassignedCount.textContent = unassignedFiltered
      ? `${unassignedMatched.length}/${unassigned.length}`
      : String(countOpen(unassigned));
    unassignedCount.classList.toggle('is-filtered', unassignedFiltered);
    unassignedEmpty.hidden = unassignedMatched.length > 0;
    unassignedEmpty.textContent = unassignedFiltered
      ? t('todo.empty.noMatch')
      : t('todo.empty.unassigned');
    unassignedBox.classList.toggle('tend-todo-q-empty', unassignedMatched.length === 0);
    const doneUnassigned = unassigned.filter(
      (task) => !task.quadrant && task.status === 'done',
    );
    unassignedDeleteDone.disabled = state.deletingDone || doneUnassigned.length === 0;

    for (const quadrant of QUADRANTS) {
      const refs = quadrantRoots.get(quadrant);
      if (!refs) continue;
      const allTasks = groups[quadrant];
      const baseTasks = state.hideCompleted[quadrant]
        ? allTasks.filter((task) => task.status !== 'done')
        : allTasks;
      const selected = !!state.scope[quadrant];
      const matchedTasks =
        selected && filtering
          ? baseTasks.filter((task) => matchTask(task, tokens))
          : baseTasks;
      const rowTokens = selected ? tokens : [];
      if (selected) {
        hitCount += matchedTasks.length;
        scopeTotal += baseTasks.length;
      }
      const collapsed = state.collapsed[quadrant];
      refs.list.hidden = collapsed;
      refs.foot.hidden = collapsed;
      // 折叠时只保留标题行，不渲染任务行；展开后按当前显隐 / 过滤设置重建。
      if (collapsed) {
        refs.list.textContent = '';
        sections.set(quadrant, {
          list: refs.list,
          tasks: matchedTasks,
          options: { tokens: rowTokens },
          renderedCount: 0,
          more: null,
        });
      } else {
        renderSection(quadrant, refs.list, matchedTasks, { tokens: rowTokens });
      }
      const filtered = selected && filtering;
      refs.count.textContent = filtered
        ? `${matchedTasks.length}/${baseTasks.length}`
        : String(countOpen(allTasks));
      refs.count.classList.toggle('is-filtered', filtered);
      refs.empty.hidden = collapsed || matchedTasks.length > 0;
      refs.empty.textContent = filtered
        ? t('todo.empty.noMatch')
        : t('todo.empty.default');
      refs.box.classList.toggle('tend-todo-q-empty', matchedTasks.length === 0);
      updateQuadrantControls(quadrant);
    }

    syncFilterUI();
    updateHitPill(hitCount, scopeTotal);
  }

  // ---- 象限标题控制：最小化 / 最大化、隐藏 / 显示已完成 ----

  function toggleQuadrantCollapsed(quadrant: Quadrant): void {
    const next = !state.collapsed[quadrant];
    state.collapsed[quadrant] = next;
    paint();
    void persistQuadrantSetting('todoCollapsed', quadrant, next);
  }

  function toggleQuadrantHideCompleted(quadrant: Quadrant): void {
    const next = !state.hideCompleted[quadrant];
    state.hideCompleted[quadrant] = next;
    paint();
    void persistQuadrantSetting('todoHideCompleted', quadrant, next);
  }

  function updateQuadrantControls(quadrant: Quadrant): void {
    const refs = quadrantRoots.get(quadrant);
    if (!refs) return;
    const collapsed = state.collapsed[quadrant];
    refs.box.classList.toggle('tend-todo-q-collapsed', collapsed);
    refs.box.setAttribute('data-tend-collapsed', collapsed ? 'true' : 'false');
    const collapseLabel = t(
      collapsed ? 'todo.action.maximizeQuadrant' : 'todo.action.minimizeQuadrant',
    );
    refs.collapseButton.setAttribute('aria-label', collapseLabel);
    refs.collapseButton.setAttribute('title', collapseLabel);
    refs.collapseButton.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    refs.collapseButton.classList.toggle('tend-todo-qbtn-active', collapsed);
    setIcon(refs.collapseButton, collapsed ? MAXIMIZE_ICON : MINIMIZE_ICON);

    const hidden = state.hideCompleted[quadrant];
    const hideLabel = t(hidden ? 'todo.action.showCompleted' : 'todo.action.hideCompleted');
    refs.hideCompletedButton.setAttribute('aria-label', hideLabel);
    refs.hideCompletedButton.setAttribute('title', hideLabel);
    refs.hideCompletedButton.setAttribute('aria-pressed', hidden ? 'true' : 'false');
    refs.hideCompletedButton.classList.toggle('tend-todo-qbtn-active', hidden);
    setIcon(refs.hideCompletedButton, hidden ? SHOW_COMPLETED_ICON : HIDE_COMPLETED_ICON);
  }

  async function persistQuadrantSetting(
    key: 'todoCollapsed' | 'todoHideCompleted',
    quadrant: Quadrant,
    value: boolean,
  ): Promise<void> {
    const host = ctx.plugin;
    if (key === 'todoCollapsed' && typeof host.setTodoCollapsed === 'function') {
      await host.setTodoCollapsed(quadrant, value);
      return;
    }
    if (key === 'todoHideCompleted' && typeof host.setTodoHideCompleted === 'function') {
      await host.setTodoHideCompleted(quadrant, value);
      return;
    }
    // 简单宿主 / 第三方宿主没有专用 setter 时：写回内存设置并调用保存，
    // 这样重开视图仍能读回；只读或冻结设置时忽略，不阻断界面切换。
    try {
      const settings = host.settings;
      settings[key] = {
        ...normalizeQuadrantFlags(settings[key]),
        [quadrant]: value,
      };
      if (typeof host.saveSettings === 'function') await host.saveSettings();
    } catch {
      // 宿主设置不可写时只保留当前视图状态。
    }
  }

  function paintSmartList(buckets: SmartListBuckets): void {
    const id = state.list;
    const tasks = id === 'inbox'
      ? buckets.inbox
      : id === 'today'
        ? buckets.today
        : id === 'overdue'
          ? buckets.overdue
          : id === 'nodate'
            ? buckets.nodate
            : buckets.week;
    smartTitle.textContent = todoListLabel(id);
    smartTitle.setAttribute('title', smartListHint(id, state.today));
    smartCount.textContent = t('todo.count.items', { count: tasks.length });
    smartPlan.hidden = id !== 'inbox';
    renderSection('smart', smartList, tasks, { showPath: true, draggable: false });
    const empty = tasks.length === 0;
    smartEmpty.hidden = !empty;
    smartEmpty.textContent = '';
    if (empty) {
      const line = createDivIn(doc);
      line.textContent = smartListEmptyText(id);
      smartEmpty.appendChild(line);
      const hint = smartListEmptyHint(id);
      if (hint) {
        const extra = createDivIn(doc);
        extra.className = 'tend-todo-emptyhint';
        extra.textContent = hint;
        smartEmpty.appendChild(extra);
      }
    }
    smartPanel.setAttribute('data-tend-smart', id);
  }

  function appendHighlighted(
    parent: HTMLElement,
    text: string,
    tokens: readonly string[],
  ): void {
    const raw = String(text ?? '');
    const unique = [...new Set(tokens.filter(Boolean))].sort((a, b) => b.length - a.length);
    if (!raw || !unique.length) {
      parent.appendChild(doc.createTextNode(raw));
      return;
    }
    const escaped = unique.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'gi');
    const parts = raw.split(re);
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (!part) continue;
      if (index % 2 === 1) {
        const mark = doc.createElement('mark');
        mark.className = 'tend-hl';
        mark.textContent = part;
        parent.appendChild(mark);
      } else {
        parent.appendChild(doc.createTextNode(part));
      }
    }
  }

  function buildTaskRow(
    task: Task,
    options: TaskRowOptions = {},
  ): HTMLElement {
    const tokens = options.tokens ?? [];
    const row = createElIn(doc, 'article');
    row.className = 'tend-todo-task';
    row.setAttribute('data-tend-task', task.id);
    // 未分类行绝不能借用 state.pending 被误标成 Q1–Q4。
    row.setAttribute(
      'data-tend-quadrant',
      task.quadrant ?? UNASSIGNED_TARGET,
    );
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    if (task.status === 'done') row.classList.add('tend-todo-task-done');

    const checkbox = createElIn(doc, 'button');
    checkbox.type = 'button';
    checkbox.className = 'tend-todo-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('todo.aria.uncompleteTask', { title: task.title })
        : t('todo.aria.completeTask', { title: task.title }),
    );
    setIcon(checkbox, CHECK_ICON);

    const body = createDivIn(doc);
    body.className = 'tend-todo-taskbody';

    const title = createDivIn(doc);
    title.className = 'tend-todo-tasktitle';
    const colorHex = task.taskColor
      ? taskColorHex(task.taskColor, paintColorSkin)
      : undefined;
    if (colorHex) {
      const colorBar = createSpanIn(doc);
      colorBar.className = 'tend-todo-colorbar ot-task-colorbar';
      colorBar.setAttribute('data-tend-task-color', task.taskColor ?? '');
      colorBar.setAttribute('aria-hidden', 'true');
      colorBar.style.background = colorHex;
      title.appendChild(colorBar);
    }
    const iconDef = task.taskIcon ? taskIconDef(task.taskIcon) : undefined;
    if (iconDef) {
      const iconEl = createSpanIn(doc);
      iconEl.className = 'tend-todo-taskicon tend-task-icon-mark';
      iconEl.setAttribute('data-tend-task-icon', iconDef.id);
      iconEl.setAttribute('aria-hidden', 'true');
      setIcon(iconEl, iconDef.svg);
      title.appendChild(iconEl);
    }
    appendHighlighted(title, task.title || t('todo.untitled'), tokens);

    const pills = createDivIn(doc);
    pills.className = 'tend-todo-pills';
    // 到期 / 逾期标记：与月 / 年视图同一套视觉词（今日到期实心、逾期虚线）
    const tone = dueTone(task, state.today);
    if (tone) {
      const due = createSpanIn(doc);
      due.className = `tend-todo-pill tend-todo-pill-${tone}`;
      due.setAttribute('data-tend-due-tone', tone);
      due.textContent = dueToneLabel(tone);
      due.setAttribute('title', `${dueToneLabel(tone)}：${task.dueDate ?? ''}`);
      pills.appendChild(due);
    }
    const estimate = formatEstimateLabel(task.estimatedMinutes);
    if (estimate) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-est';
      pill.textContent = estimate;
      pills.appendChild(pill);
    }
    const project = projectLookup(task.projectId);
    if (project || task.projectId) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-project';
      const projectName = project?.name ?? task.projectId ?? '';
      appendHighlighted(pill, projectName, tokens);
      pill.setAttribute('title', t('todo.pill.projectTitle', { name: projectName }));
      pills.appendChild(pill);
    }
    for (const rawTag of task.tags ?? []) {
      const tag = String(rawTag ?? '').replace(/^#/, '');
      if (!tag) continue;
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-tag';
      pill.appendChild(doc.createTextNode('#'));
      appendHighlighted(pill, tag, tokens);
      pills.appendChild(pill);
    }
    // 计划日：只认 ⏳；没有就不显示，绝不用 📅 兜底。
    const scheduled = formatScheduledDateLabel(task.scheduledDate);
    if (scheduled) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-scheduled';
      pill.textContent = scheduled;
      pill.setAttribute('title', t('todo.pill.scheduledTitle', { date: task.scheduledDate ?? '' }));
      pills.appendChild(pill);
    }
    const completed = formatCompletedAtLabel(task.completedAt);
    if (completed) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', t('todo.pill.completedTitle', { date: task.completedAt ?? '' }));
      pills.appendChild(pill);
    }
    // 描述 / 关联笔记：只表示「有」，不在卡片上展开正文；两者独立显示。
    // 这两个 pill 可点，点击必须阻断冒泡，避免触发完成切换或拖拽。
    if ((task.description ?? '').trim()) {
      const pill = createElIn(doc, 'button');
      pill.type = 'button';
      pill.className = 'tend-todo-pill tend-todo-pill-desc';
      pill.textContent = t('todo.pill.description');
      pill.setAttribute('data-tend-pill', 'description');
      pill.setAttribute(
        'aria-label',
        t('todo.aria.editDescription', { title: task.title || t('todo.untitled') }),
      );
      pill.setAttribute('title', t('todo.pill.descriptionTitle'));
      pills.appendChild(pill);
    }
    if ((task.linkedNote ?? '').trim()) {
      const pill = createElIn(doc, 'button');
      pill.type = 'button';
      pill.className = 'tend-todo-pill tend-todo-pill-note';
      pill.textContent = t('todo.pill.note');
      pill.setAttribute('data-tend-pill', 'linkedNote');
      pill.setAttribute(
        'aria-label',
        t('todo.aria.openNote', { title: task.title || t('todo.untitled') }),
      );
      pill.setAttribute('title', t('todo.pill.noteTitle', { path: task.linkedNote ?? '' }));
      pills.appendChild(pill);
    }
    // 待分配行额外带所在笔记路径；四象限行不带。
    if (options.showPath) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-todo-pill tend-todo-pill-path';
      pill.textContent = task.filePath;
      pill.setAttribute('title', t('todo.pill.pathTitle', { path: task.filePath }));
      pills.appendChild(pill);
    }
    body.append(title, pills);

    // 右侧操作簇：在流布局里只保留编辑按钮的 22px，删除按钮绝对定位在其左侧，
    // 这样空闲态不会把标题再挤窄一截。点击必须 stopPropagation，避免切换完成或启动拖拽。
    const titleText = task.title || t('todo.untitled');
    const actions = createDivIn(doc);
    actions.className = 'tend-todo-actions';

    const remove = createElIn(doc, 'button');
    remove.type = 'button';
    remove.className = 'tend-todo-delete';
    setIcon(remove, DELETE_ICON);
    remove.setAttribute('aria-label', t('todo.aria.deleteTask', { title: titleText }));
    remove.setAttribute('title', t('todo.action.deleteTask'));

    const edit = createElIn(doc, 'button');
    edit.type = 'button';
    edit.className = 'tend-todo-edit';
    setIcon(edit, EDIT_ICON);
    edit.setAttribute('aria-label', t('todo.aria.editTask', { title: titleText }));
    edit.setAttribute('title', t('todo.action.editTaskTitle'));

    actions.append(remove, edit);
    row.append(checkbox, body, actions);
    quickActions.attach(row, task);
    renderedTasks.set(task.id, task);

    return row;
  }

  // ---- 列表级事件委托：每个列表固定 5 个监听器，监听数量与行数无关（O(1)） ----

  function taskForRow(row: Element | null): Task | undefined {
    if (!row) return undefined;
    const id = row.getAttribute('data-tend-task');
    if (!id) return undefined;
    return renderedTasks.get(id) ?? state.tasks.find((task) => task.id === id);
  }

  function rowFromTarget(target: EventTarget | null, list: HTMLElement): HTMLElement | null {
    if (!target || typeof (target as Element).closest !== 'function') return null;
    const row = (target as Element).closest<HTMLElement>('.tend-todo-task');
    if (!row || !list.contains(row)) return null;
    return row;
  }

  function onListClick(event: MouseEvent): void {
    const list = event.currentTarget as HTMLElement | null;
    const rawTarget = event.target;
    const target =
      rawTarget && typeof (rawTarget as Element).closest === 'function'
        ? (rawTarget as Element)
        : null;
    if (!list || !target) return;
    const more = target.closest<HTMLElement>('[data-tend-load-more]');
    if (more && list.contains(more)) {
      event.stopPropagation();
      loadMoreSection(more.getAttribute('data-tend-load-more') ?? '');
      return;
    }
    const row = rowFromTarget(target, list);
    if (!row) return;
    const task = taskForRow(row);
    if (!task) return;
    if (target.closest('.tend-todo-cb')) {
      event.stopPropagation();
      void toggleTask(task);
      return;
    }
    const pill = target.closest<HTMLElement>('[data-tend-pill]');
    if (pill && row.contains(pill)) {
      const kind = pill.getAttribute('data-tend-pill');
      if (kind === 'description') {
        event.stopPropagation();
        event.preventDefault();
        openEditor(task, true);
        return;
      }
      if (kind === 'linkedNote') {
        event.stopPropagation();
        event.preventDefault();
        void openLinkedNote(task);
        return;
      }
    }
    if (target.closest('.tend-todo-delete')) {
      event.stopPropagation();
      event.preventDefault();
      void confirmDeleteTask(task);
      return;
    }
    if (target.closest('.tend-todo-edit')) {
      event.stopPropagation();
      event.preventDefault();
      openEditor(task);
      return;
    }
    if (target.closest('[data-tend-row-actions], [data-tend-action-menu]')) return;
    if (state.draggingId) return;
    void toggleTask(task);
  }

  function onListKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const list = event.currentTarget as HTMLElement | null;
    if (!list) return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.classList?.contains !== 'function') return;
    if (!target.classList.contains('tend-todo-task')) return;
    if (!list.contains(target)) return;
    const task = taskForRow(target);
    if (!task) return;
    event.preventDefault();
    void toggleTask(task);
  }

  function onListMousedown(event: MouseEvent): void {
    const list = event.currentTarget as HTMLElement | null;
    if (!list || list === smartList) return;
    const row = rowFromTarget(event.target, list);
    if (!row) return;
    const task = taskForRow(row);
    if (!task) return;
    beginPointerDrag(event, task, row);
  }

  function onListDragstart(event: DragEvent): void {
    const list = event.currentTarget as HTMLElement | null;
    if (!list) return;
    const row = rowFromTarget(event.target, list);
    if (!row) return;
    const task = taskForRow(row);
    if (!task) return;
    if (list === smartList || event.isTrusted) {
      // 真机残留的原生拖拽（文本/文件）一律取消，交给指针拖拽。
      event.preventDefault();
      return;
    }
    state.draggingId = task.id;
    row.classList.add('tend-todo-task-dragging');
    try {
      event.dataTransfer?.setData('text/plain', task.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    } catch {
      // jsdom / 老浏览器没有 dataTransfer，不影响内部拖拽状态
    }
  }

  function onListDragend(event: DragEvent): void {
    const list = event.currentTarget as HTMLElement | null;
    if (!list) return;
    const row = rowFromTarget(event.target, list);
    if (row) row.classList.remove('tend-todo-task-dragging');
    state.draggingId = null;
    clearDropHighlights();
  }

  // ---- 指针拖拽：5px 阈值，elementFromPoint 找目标象限 ----

  /** 当前指针拖拽的清理函数；视图销毁或重新开始时解除文档级监听。 */
  let detachPointerDrag: (() => void) | null = null;

  function beginPointerDrag(event: MouseEvent, task: Task, row: HTMLElement): void {
    if (event.button !== 0) return;
    // 复选框、编辑按钮等交互控件自己处理点击，不启动拖拽。
    const origin = event.target as HTMLElement | null;
    if (origin?.closest('.tend-todo-cb, .tend-todo-edit, .tend-todo-delete, button, a, input, select')) return;
    detachPointerDrag?.();

    const doc = row.ownerDocument;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let hovered: HTMLElement | null = null;

    const quadrantAt = (x: number, y: number): HTMLElement | null => {
      if (typeof doc.elementFromPoint !== 'function') return null;
      const hit = doc.elementFromPoint(x, y) as HTMLElement | null;
      return hit?.closest<HTMLElement>('[data-tend-quadrant]') ?? null;
    };

    const onMove = (move: MouseEvent): void => {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (!started) {
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        started = true;
        state.draggingId = task.id;
        row.classList.add('tend-todo-task-dragging');
      }
      const target = quadrantAt(move.clientX, move.clientY);
      if (hovered && hovered !== target) hovered.classList.remove('tend-todo-q-drop');
      if (target) {
        target.classList.add('tend-todo-q-drop');
        hovered = target;
      } else {
        hovered = null;
      }
      // 避免拖拽时选中文本 / 触发原生拖拽
      move.preventDefault();
      doc.getSelection?.()?.removeAllRanges?.();
    };

    const onUp = (up: MouseEvent): void => {
      detach();
      if (!started) return;
      const target = quadrantAt(up.clientX, up.clientY);
      const targetQuadrant = target?.getAttribute('data-tend-quadrant') ?? '';
      row.classList.remove('tend-todo-task-dragging');
      clearDropHighlights();
      // 让紧随其后的 click 看到 draggingId，从而不误触完成状态切换。
      window.setTimeout(() => {
        state.draggingId = null;
      }, 0);
      if ((QUADRANTS as readonly string[]).includes(targetQuadrant)) {
        void moveTask(task.id, targetQuadrant as Quadrant);
      } else if (targetQuadrant === UNASSIGNED_TARGET) {
        void moveTask(task.id, null);
      }
    };

    function detach(): void {
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('mouseup', onUp, true);
      if (detachPointerDrag === detach) detachPointerDrag = null;
    }

    detachPointerDrag = detach;
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('mouseup', onUp, true);
  }

  // ---- 扫描：复用仓储的全库重建，不另建一套索引 ----

  async function scanAll(): Promise<void> {
    if (state.scanning) return;
    const repository = ctx.plugin.repository;
    if (typeof repository.rebuild !== 'function') {
      toast(t('todo.toast.scanUnsupported'));
      return;
    }
    state.scanning = true;
    unassignedScan.disabled = true;
    unassignedScan.setAttribute('aria-busy', 'true');
    try {
      await repository.rebuild();
      await refresh();
      toast(t('todo.toast.scanned'));
    } catch (error) {
      toast(t('todo.toast.scanFailed', { error: (error as Error).message }));
      await refresh();
    } finally {
      state.scanning = false;
      unassignedScan.disabled = false;
      unassignedScan.removeAttribute('aria-busy');
    }
  }

  // ---- 删除已完成：只处理待分配列里已完成的行，写回沿用单条删除 ----

  async function deleteCompletedUnassigned(): Promise<void> {
    if (state.deletingDone) return;
    const targets = state.tasks
      .filter((task) => !task.quadrant && task.status === 'done')
      // 同一文件内从下往上删：按行号 id 定位的任务删掉下方行后行号不漂移，
      // 不会让下一条的 id 在重索引后失效。写回仍是逐条 deleteTask。
      .sort((a, b) =>
        a.filePath === b.filePath
          ? b.line - a.line
          : a.filePath.localeCompare(b.filePath),
      );
    if (targets.length === 0) {
      toast(t('todo.toast.noCompletedUnassigned'));
      return;
    }
    const confirmed = await ctx.confirm({
      title: t('todo.action.deleteDone'),
      message: t('todo.confirm.deleteDoneMessage', { count: targets.length }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    state.deletingDone = true;
    unassignedDeleteDone.disabled = true;
    try {
      for (const task of targets) {
        await ctx.plugin.repository.deleteTask(task.id);
      }
      toast(t('todo.toast.deletedDone', { count: targets.length }));
    } catch (error) {
      toast(t('todo.toast.deleteFailed', { error: (error as Error).message }));
    } finally {
      state.deletingDone = false;
      await refresh();
    }
  }

  // ---- 删除：二次确认后只去掉这一行任务，不把整篇笔记送进回收站 ----

  async function confirmDeleteTask(task: Task): Promise<void> {
    const title = task.title || t('todo.untitled');
    const confirmed = await ctx.confirm({
      title: t('todo.action.deleteTask'),
      message: t('todo.confirm.deleteTaskMessage', { title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await ctx.plugin.repository.deleteTask(task.id);
      toast(t('todo.toast.taskDeleted', { title }));
      await refresh();
    } catch (error) {
      toast(t('todo.toast.deleteFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 勾选（F-29 / F-30） ----

  async function toggleTask(task: Task): Promise<void> {
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await ctx.plugin.repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'));
      await refresh();
    } catch (error) {
      toast(
        t(next === 'done' ? 'todo.toast.completeFailed' : 'todo.toast.restoreFailed', {
          error: (error as Error).message,
        }),
      );
      // 冲突时重新加载，让视图回到磁盘的真实状态
      await refresh();
    }
  }

  // ---- Dashboard 双击定位象限 ----
  function locatePendingQuadrant(): void {
    if (!pendingQuadrant) return;
    const quadrant = pendingQuadrant;
    pendingQuadrant = null;
    const target = root.querySelector<HTMLElement>(
      `.tend-todo-q[data-tend-quadrant="${quadrant}"]`,
    );
    if (!target) return;
    target.scrollIntoView?.({ block: 'center' });
    target.classList.add('tend-todo-q-located');
    if (quadrantLocateTimer !== null) window.clearTimeout(quadrantLocateTimer);
    quadrantLocateTimer = window.setTimeout(() => {
      quadrantLocateTimer = null;
      target.classList.remove('tend-todo-q-located');
    }, 2000);
  }

  // ---- 搜索定位（F-126）：滚动到目标行并短暂高亮 ----
  let locateTimer: number | null = null;

  function findTaskSection(id: string): { key: SectionKey; index: number } | null {
    for (const [key, section] of sections) {
      const index = section.tasks.findIndex((task) => task.id === id);
      if (index >= 0) return { key, index };
    }
    return null;
  }

  function ensureTaskRendered(id: string): boolean {
    let match = findTaskSection(id);
    if (!match) return false;
    const quadrant = QUADRANTS.find((item) => item === match?.key);
    if (quadrant && state.collapsed[quadrant]) {
      state.collapsed[quadrant] = false;
      paint();
      match = findTaskSection(id);
      if (!match) return false;
    }
    const section = sections.get(match.key);
    if (!section) return false;
    if (match.index < section.renderedCount) return true;
    const currentLimit = getSectionLimit(match.key);
    const nextLimit = Math.max(
      currentLimit,
      Math.ceil((match.index + 1) / SECTION_LOAD_STEP) * SECTION_LOAD_STEP,
    );
    sectionLimits.set(match.key, nextLimit);
    appendSectionRows(match.key, nextLimit);
    return true;
  }

  function locatePendingTask(): void {
    const id = takeTaskLocate();
    if (!id) return;
    const selector = `[data-tend-task="${cssEscape(id)}"]`;
    let row = root.querySelector<HTMLElement>(selector);
    if (!row) {
      ensureTaskRendered(id);
      row = root.querySelector<HTMLElement>(selector);
    }
    // 目标任务可能被当前搜索过滤掉：清空关键词恢复完整列表后再定位。
    if (!row && state.list === 'quadrants' && getTokens(state.query).length) {
      state.query = '';
      sectionLimits.clear();
      paint();
      ensureTaskRendered(id);
      row = root.querySelector<HTMLElement>(selector);
    }
    if (!row) {
      // 目标任务可能刚被删除或在别的筛选里：退回四象限顶部，不做假定位
      toast(t('todo.toast.notInQuadrants'));
      return;
    }
    row.scrollIntoView?.({ block: 'center' });
    row.classList.add('tend-todo-task-located');
    row.focus?.();
    if (locateTimer !== null) window.clearTimeout(locateTimer);
    locateTimer = window.setTimeout(() => {
      locateTimer = null;
      row?.classList.remove('tend-todo-task-located');
    }, 2000);
  }

  // ---- 拖拽落点 ----

  function clearDropHighlights(): void {
    quadrantRoots.forEach(({ box }) => box.classList.remove('tend-todo-q-drop'));
    unassignedBox.classList.remove('tend-todo-q-drop');
  }

  function bindDropTarget(box: HTMLElement, target: Quadrant | null): void {
    box.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      if (!state.draggingId) return;
      box.classList.add('tend-todo-q-drop');
    });
    box.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget as Node | null;
      if (related && box.contains(related)) return;
      box.classList.remove('tend-todo-q-drop');
    });
    box.addEventListener('drop', (event) => {
      event.preventDefault();
      clearDropHighlights();
      let id = state.draggingId;
      try {
        id = event.dataTransfer?.getData('text/plain') || id;
      } catch {
        // dataTransfer 不可用时退回内部状态
      }
      state.draggingId = null;
      if (id) void moveTask(id, target);
    });
  }

  for (const quadrant of QUADRANTS) {
    const refs = quadrantRoots.get(quadrant);
    if (refs) bindDropTarget(refs.box, quadrant);
  }
  bindDropTarget(unassignedBox, null);

  async function moveTask(id: string, target: Quadrant | null): Promise<void> {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) return;
    // 空象限 ≠ Q2：用实际值比较，undefined / null 不能被填成默认象限。
    if ((task.quadrant ?? null) === target) return;
    try {
      await ctx.plugin.repository.updateTask(
        id,
        { quadrant: target },
        task.raw,
      );
      if (target === null) {
        toast(t('todo.toast.movedUnassigned'));
      } else {
        const meta = quadrantMeta(target);
        toast(t('todo.toast.movedQuadrant', { quadrant: meta.short, title: meta.title }));
      }
      await refresh();
    } catch (error) {
      toast(t('todo.toast.moveFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  for (const list of delegatedLists) {
    list.addEventListener('click', onListClick);
    list.addEventListener('keydown', onListKeydown);
    list.addEventListener('mousedown', onListMousedown);
    list.addEventListener('dragstart', onListDragstart);
    list.addEventListener('dragend', onListDragend);
  }

  const unsubscribe = subscribeRepositoryRefresh(
    ctx.plugin.repository,
    refresh,
    undefined,
    ctx.suspension,
  );

  // 命令 / 横幅切到某个固定列表：视图已经挂载时也要立刻切换，不重建壳。
  const onListIntent = (event: Event): void => {
    const detail = (event as CustomEvent<{ list?: unknown }>).detail;
    if (isTodoListId(detail?.list)) switchList(detail.list);
  };
  ctx.root.addEventListener('tend:todo-list', onListIntent);

  // 已经在四象限里搜索时，不用等下一次刷新也能立刻定位
  const unsubscribeLocate = onTaskLocate(() => {
    if (state.disposed) return;
    locatePendingTask();
  });

  // 浅 / 深皮肤切换时，任务颜色竖条要跟着解析到当前模式的强调色。
  const unsubscribeSkin = ctx.onCssChange(() => {
    if (!state.disposed) paint();
  });

  // 跨零点时到期 / 逾期标记要跟着换日，否则「今日到期」会停在昨天。
  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    const today = todayLocal(ctx.clock.now());
    if (today === state.today) return;
    state.today = today;
    paint();
  });

  const onDocumentClick = (event: MouseEvent): void => {
    if (!state.scopeOpen) return;
    const target = event.target as Node | null;
    if (target && scopeWrap.contains(target)) return;
    closeScopeMenu();
  };
  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !state.scopeOpen) return;
    event.preventDefault();
    closeScopeMenu();
  };
  doc.addEventListener('click', onDocumentClick);
  doc.addEventListener('keydown', onDocumentKeydown);

  ctx.onDispose(() => {
    state.disposed = true;
    doc.removeEventListener('click', onDocumentClick);
    doc.removeEventListener('keydown', onDocumentKeydown);
    unsubscribeSkin();
    unsubscribeClock();
    detachPointerDrag?.();
    detachPointerDrag = null;
    if (locateTimer !== null) {
      window.clearTimeout(locateTimer);
      locateTimer = null;
    }
    if (quadrantLocateTimer !== null) {
      window.clearTimeout(quadrantLocateTimer);
      quadrantLocateTimer = null;
    }
    for (const list of delegatedLists) {
      list.removeEventListener('click', onListClick);
      list.removeEventListener('keydown', onListKeydown);
      list.removeEventListener('mousedown', onListMousedown);
      list.removeEventListener('dragstart', onListDragstart);
      list.removeEventListener('dragend', onListDragend);
    }
    unsubscribe();
    unsubscribeLocate();
    quickActions.destroy();
    ctx.root.removeEventListener('tend:todo-list', onListIntent);
    root.remove();
  });

  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const projectsSnapshot = peekProjects(ctx.plugin.repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  snapshotComplete = tasksSnapshot !== null && projectsSnapshot !== null;
  if (tasksSnapshot !== null || projectsSnapshot !== null) {
    paint();
  } else {
    loadingState.show();
  }
  void refresh();
};

/** 属性选择器里的 id 转义（任务 id 是文件路径 + 行号，可能含引号或反斜杠）。 */
function cssEscape(value: string): string {
  if (typeof window.CSS?.escape === 'function') return window.CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

