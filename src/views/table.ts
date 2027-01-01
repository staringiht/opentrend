/**
 * 任务表视图（0.8.0 · Airtable 冻结网格）：
 * 14 列精修电子表格，左侧「编号 / 完成 / 任务名称」三列冻结固定。
 *
 * 所有数据仍来自 Markdown 行内任务；勾选、行内编辑、下拉改象限 / 状态 /
 * 项目 / 类型、日期选择、快速添加与批量写回全部走 Repository，不在界面里
 * 只改本地状态。性能约束与 0.8.0 T1 保持一致：单次 tbody 渲染、分批追加、
 * tbody 级 O(1) 事件委托与 locateTask 跨首屏定位。
 */
import { language, t } from '../i18n';
import type { MessageKey } from '../i18n';
import type { Project, Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import type { TaskUpdatePatch } from '../model/repository';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { bindPopoverDismiss } from '../ui/popover';
import { buildRenderSignature, contentFingerprint } from './renderSignature';
import {
  computeTableFilterCounts,
  filterTableTasks,
  formatEstimate,
  formatShortDate,
  formatTotalHours,
  getTableModelCache,
  isTaskDueToday,
  isTaskOverdue,
  projectLabel,
  projectNameMap,
  quadrantLabel,
  TableModelCache,
  TABLE_GROUPS,
  TABLE_PRESETS,
  TABLE_QUICK_FILTERS,
  type SubtaskProgress,
  type TableFilter,
  type TableGroup,
  type TableGroupBy,
  type TableSort,
  type TableSortDir,
} from '../model/table';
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
import { todayOf } from '../model/home';
import { takeTableJump } from '../model/jumpIntent';
import {
  COLUMN_BY_KEY,
  DEFAULT_VISIBLE_COLUMNS,
  INITIAL_TABLE_ROWS,
  POPOVER_COLUMNS,
  RIGHT_COLUMNS,
  SEARCH_ICON,
  TABLE_COLUMNS,
  TABLE_FIRST_SCREEN_ROWS,
  TABLE_ICON,
  TABLE_ROW_BATCH,
  TABLE_SEARCH_DEBOUNCE_MS,
  TASK_PLACEHOLDER_ICON,
  projectColorVar,
  type ColumnKey,
  type RowRenderEnv,
  type TableColumnDef,
  type TaskCellPatch,
} from './table/columns';

export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    preset: 'default' as 'default' | 'all' | 'project' | 'custom',
    filter: 'all' as TableFilter,
    groupBy: 'none' as TableGroupBy,
    sort: 'source' as TableSort,
    sortDir: 1 as TableSortDir,
    query: '',
    density: 'mid' as 'mid' | 'compact',
    visibleCols: new Set<ColumnKey>(DEFAULT_VISIBLE_COLUMNS),
    collapsed: new Set<string>(),
    selectedIds: new Set<string>(),
    today: todayOf(ctx.clock.now()),
    disposed: false,
    loading: false,
    pendingReload: false,
  };
  let focusedCell: { taskId: string; col: ColumnKey } | null = null;
  let focusedElement: HTMLElement | null = null;

  const jump = takeTableJump();
  if (jump?.filter) {
    state.filter = jump.filter;
    state.preset = 'custom';
  }
  let pendingTaskLocate = jump?.taskId ?? null;
  let tableLocateTimer: number | null = null;
  let searchDebounceTimer: number | null = null;
  let tableSliceTimer: number | null = null;
  let tableRenderGeneration = 0;
  let tableRowLimit = INITIAL_TABLE_ROWS;
  let lastTotalRows = 0;
  let lastFilteredRowCount = 0;
  let lastRenderSignature: string | null = null;
  let currentTaskIds: string[] = [];
  const taskById = new Map<string, Task>();
  const rowElements = new Map<string, HTMLTableRowElement>();

  // 0.8.0 P0/P1/P2：乐观写回、版本化模型缓存与本地持久化状态。
  let optimisticRev = 0;
  let optimisticSeq = 0;
  let optimisticSyncPending = false;
  let localModelCache: TableModelCache | null = null;
  interface OptimisticEdit {
    id: string;
    seq: number;
    prevTask: Task;
    nextTask: Task;
    changes: Partial<Task>;
  }
  const pendingEdits = new Map<string, OptimisticEdit[]>();
  let renderedToday = state.today;
  let renderedProjectNames = new Map<string, string>();
  let renderedColorSkin = currentTaskColorSkin(doc);
  let renderedSubtaskProgress: ReadonlyMap<string, SubtaskProgress> = new Map();

  function modelCache(): TableModelCache {
    const repository = ctx.plugin.repository as object | undefined;
    if (repository) return getTableModelCache(repository);
    if (!localModelCache) localModelCache = new TableModelCache();
    return localModelCache;
  }

  function renderedVersion(taskVersion?: number): number | undefined {
    if (typeof taskVersion === 'number' && Number.isFinite(taskVersion)) return taskVersion;
    return captureTaskVersion();
  }

  function rebuildTaskById(): void {
    taskById.clear();
    for (const task of state.tasks) taskById.set(task.id, task);
  }

  function currentTableGroups(today = renderedToday): TableGroup[] {
    const version = captureTaskVersion();
    const cache = modelCache();
    const subtasks = cache.subtaskProgress(state.tasks, version, optimisticRev);
    renderedSubtaskProgress = subtasks;
    return cache.tableGroups(
      state.tasks,
      {
        filter: state.filter,
        groupBy: state.groupBy,
        sort: state.sort,
        sortDir: state.sortDir,
        query: state.query,
        today,
        projects: state.projects,
        subtasks,
      },
      version,
      optimisticRev,
    );
  }

  function isColumnVisible(key: ColumnKey): boolean {
    const def = COLUMN_BY_KEY.get(key);
    if (!def) return false;
    return !def.right || state.visibleCols.has(key);
  }

  function visibleColumns(): TableColumnDef[] {
    return TABLE_COLUMNS.filter((column) => isColumnVisible(column.key));
  }

  function visibleColumnKey(): string {
    return visibleColumns()
      .map((column) => column.key)
      .join(',');
  }

  function captureTaskVersion(): number | undefined {
    try {
      const version = ctx.plugin.repository?.snapshotVersion;
      return typeof version === 'number' && Number.isFinite(version) ? version : undefined;
    } catch {
      return undefined;
    }
  }

  function captureTaskSnapshot(): { version?: number; tasks?: readonly Task[] } {
    const repository = ctx.plugin.repository;
    try {
      if (typeof repository?.getTaskSnapshot === 'function') {
        const snapshot = repository.getTaskSnapshot();
        if (snapshot) {
          return {
            version:
              typeof snapshot.version === 'number' && Number.isFinite(snapshot.version)
                ? snapshot.version
                : undefined,
            tasks: snapshot.tasks,
          };
        }
      }
    } catch {
      // 回退到 snapshotVersion / listTasks
    }
    return { version: captureTaskVersion() };
  }

  function renderSignature(taskVersion?: number): string | null {
    return buildRenderSignature(
      ctx.plugin.repository,
      [
        todayOf(ctx.clock.now()),
        state.preset,
        state.filter,
        state.groupBy,
        state.sort,
        state.sortDir,
        state.query,
        visibleColumnKey(),
        state.density,
        [...state.collapsed].sort(),
        language,
        currentTaskColorSkin(doc),
        state.projects.length,
        contentFingerprint(state.projects),
      ],
      taskVersion,
    );
  }

  const root = createDivIn(doc);
  root.className = 'tend-table-view';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  let activeCellEditor: { element: HTMLElement; close(): void } | null = null;
  function closeCellEditor(): void {
    const active = activeCellEditor;
    activeCellEditor = null;
    active?.close();
  }
  let activeCellMenu: {
    element: HTMLElement;
    anchor: HTMLElement;
    close(): void;
  } | null = null;
  function closeCellMenu(): void {
    const active = activeCellMenu;
    activeCellMenu = null;
    active?.close();
  }
  let activeToolMenu: {
    element: HTMLElement;
    anchor: HTMLElement;
    close(): void;
  } | null = null;
  function closeToolMenu(): void {
    const active = activeToolMenu;
    activeToolMenu = null;
    active?.close();
  }

  const ot = createDivIn(doc);
  ot.className = 'ot';
  root.appendChild(ot);

  // 轻量浮层容器：放在固定列滚动容器之外，但仍处于 .tend-table-view /
  // .tend-root 主题作用域内，所有皮肤与深浅色变量照常生效。
  const popoverOverlay = createDivIn(doc);
  popoverOverlay.className = 'ot-popover-overlay';
  popoverOverlay.setAttribute('data-tend-popover-overlay', '');
  root.appendChild(popoverOverlay);

  // ---- 视图头 ----
  const head = createDivIn(doc);
  head.className = 'ot-head ot-view-head';
  const headLeft = createDivIn(doc);
  headLeft.className = 'ot-head-left';
  const title = createDivIn(doc);
  title.className = 'ot-title';
  const titleIcon = createSpanIn(doc);
  setIcon(titleIcon, TABLE_ICON);
  const titleText = createSpanIn(doc);
  titleText.textContent = t('table.title');
  title.append(titleIcon, titleText);
  const subtitle = createDivIn(doc);
  subtitle.className = 'ot-subtitle';
  subtitle.textContent = t('table.subtitleAirtable');
  headLeft.append(title, subtitle);
  const statsPill = createDivIn(doc);
  statsPill.className = 'ot-stats ot-stats-pill';
  head.append(headLeft, statsPill);
  ot.appendChild(head);

  // ---- 工具栏 ----
  const toolbar = createDivIn(doc);
  toolbar.className = 'ot-toolbar';
  const chipsWrap = createDivIn(doc);
  chipsWrap.className = 'ot-filter-chips';
  const toolbarRight = createDivIn(doc);
  toolbarRight.className = 'ot-toolbar-right';

  const presetWrap = createDivIn(doc);
  presetWrap.className = 'ot-preset-wrap';
  const presetSelect = createElIn(doc, 'select');
  presetSelect.className = 'ot-preset-btn';
  presetSelect.setAttribute('data-tend-table-preset', '');
  presetSelect.setAttribute('aria-label', t('table.preset.aria'));
  for (const preset of TABLE_PRESETS) {
    const option = createElIn(doc, 'option');
    option.value = preset.id;
    option.textContent = t(`table.preset.${preset.id}`);
    presetSelect.appendChild(option);
  }
  presetWrap.appendChild(presetSelect);

  const search = createDivIn(doc);
  search.className = 'ot-search';
  const searchGlyph = createSpanIn(doc);
  searchGlyph.className = 'ot-search-ico';
  setIcon(searchGlyph, SEARCH_ICON);
  const searchInput = createElIn(doc, 'input');
  searchInput.type = 'search';
  searchInput.setAttribute('data-tend-table-search', '');
  searchInput.setAttribute('aria-label', t('table.searchAria'));
  const searchClear = createElIn(doc, 'button');
  searchClear.type = 'button';
  searchClear.className = 'ot-search-clear';
  searchClear.setAttribute('data-tend-table-search-clear', '');
  searchClear.setAttribute('aria-label', t('table.search.clear'));
  searchClear.setAttribute('title', t('table.search.clear'));
  searchClear.textContent = '×';
  searchClear.hidden = true;
  search.append(searchGlyph, searchInput, searchClear);

  const groupButton = createElIn(doc, 'button');
  groupButton.type = 'button';
  groupButton.className = 'ot-tool-btn ot-group-btn';
  groupButton.setAttribute('data-tend-table-group', '');
  groupButton.setAttribute('aria-haspopup', 'listbox');
  groupButton.setAttribute('aria-expanded', 'false');
  groupButton.setAttribute('aria-label', t('table.group.aria'));
  (groupButton as HTMLButtonElement & { value?: string }).value = state.groupBy;

  const densityButton = createElIn(doc, 'button');
  densityButton.type = 'button';
  densityButton.className = 'ot-tool-btn ot-density-btn';
  densityButton.setAttribute('data-tend-table-density', '');
  densityButton.setAttribute('aria-label', t('table.density.label'));

  const columnsButton = createElIn(doc, 'button');
  columnsButton.type = 'button';
  columnsButton.className = 'ot-tool-btn ot-columns-btn';
  columnsButton.setAttribute('data-tend-table-columns', '');
  columnsButton.setAttribute('aria-haspopup', 'listbox');
  columnsButton.setAttribute('aria-expanded', 'false');
  columnsButton.setAttribute('aria-label', t('table.columns.label'));

  toolbarRight.append(presetWrap, search, groupButton, densityButton, columnsButton);
  toolbar.append(chipsWrap, toolbarRight);
  ot.appendChild(toolbar);

  // ---- 表体 ----
  const body = createDivIn(doc);
  body.className = 'ot-body';
  const left = createDivIn(doc);
  left.className = 'ot-left';
  const table = createElIn(doc, 'table');
  table.className = 'ot-table';
  const colgroup = createElIn(doc, 'colgroup');
  const thead = createElIn(doc, 'thead');
  const tbody = createElIn(doc, 'tbody');
  table.append(colgroup, thead, tbody);
  left.appendChild(table);
  body.appendChild(left);
  ot.appendChild(body);

  // ---- 底部快速添加行 ----
  const quickAdd = createDivIn(doc);
  quickAdd.className = 'ot-quick-add';
  const quickPlus = createSpanIn(doc);
  quickPlus.className = 'ot-quick-plus';
  quickPlus.textContent = '+';
  const quickInput = createElIn(doc, 'input');
  quickInput.type = 'text';
  quickInput.className = 'ot-quick-input';
  quickInput.setAttribute('data-tend-table-quick-add', '');
  quickInput.setAttribute('aria-label', t('table.quickAdd.placeholder'));
  quickInput.placeholder = t('table.quickAdd.placeholder');
  quickInput.setAttribute('autocomplete', 'off');
  const quickHint = createSpanIn(doc);
  quickHint.className = 'ot-quick-hint';
  quickHint.textContent = t('table.quickAdd.hint');
  quickAdd.append(quickPlus, quickInput, quickHint);
  ot.appendChild(quickAdd);

  // ---- 批量操作条 ----
  const batchBar = createDivIn(doc);
  batchBar.className = 'ot-batch-bar';
  batchBar.setAttribute('data-tend-table-batch', '');
  batchBar.setAttribute('aria-live', 'polite');
  const batchCount = createSpanIn(doc);
  batchCount.className = 'ot-batch-count';
  batchCount.setAttribute('data-tend-batch-count', '');
  const batchQuadrant = createElIn(doc, 'button');
  batchQuadrant.type = 'button';
  batchQuadrant.className = 'ot-batch-btn';
  batchQuadrant.setAttribute('data-tend-batch-action', 'quadrant');
  batchQuadrant.textContent = t('table.batch.setQuadrant');
  const batchStatus = createElIn(doc, 'button');
  batchStatus.type = 'button';
  batchStatus.className = 'ot-batch-btn';
  batchStatus.setAttribute('data-tend-batch-action', 'status');
  batchStatus.textContent = t('table.batch.setStatus');
  const batchDone = createElIn(doc, 'button');
  batchDone.type = 'button';
  batchDone.className = 'ot-batch-btn ot-batch-primary';
  batchDone.setAttribute('data-tend-batch-action', 'done');
  batchDone.textContent = t('table.batch.markDone');
  const batchCancel = createElIn(doc, 'button');
  batchCancel.type = 'button';
  batchCancel.className = 'ot-batch-btn';
  batchCancel.setAttribute('data-tend-batch-action', 'cancel');
  batchCancel.textContent = t('table.batch.cancel');
  batchBar.append(batchCount, batchQuadrant, batchStatus, batchDone, batchCancel);
  ot.appendChild(batchBar);

  // ---- 底部固定汇总栏 ----
  const foot = createDivIn(doc);
  foot.className = 'ot-foot';
  const footLeft = createDivIn(doc);
  footLeft.className = 'ot-foot-left';
  const footCount = createSpanIn(doc);
  footCount.className = 'ot-foot-count';
  const footShowing = createSpanIn(doc);
  footShowing.className = 'ot-foot-showing';
  const footRate = createSpanIn(doc);
  footRate.className = 'ot-foot-rate';
  footLeft.append(footCount, footShowing, footRate);
  const footMid = createDivIn(doc);
  footMid.className = 'ot-foot-mid';
  const footBreakdown = createSpanIn(doc);
  footBreakdown.className = 'ot-foot-breakdown';
  footMid.appendChild(footBreakdown);
  const footRight = createDivIn(doc);
  footRight.className = 'ot-foot-right';
  const footEst = createSpanIn(doc);
  footEst.className = 'ot-foot-est';
  const footFrozen = createSpanIn(doc);
  footFrozen.className = 'ot-foot-frozen';
  footFrozen.textContent = t('table.summary.frozen');
  footRight.append(footEst, footFrozen);
  foot.append(footLeft, footMid, footRight);
  ot.appendChild(foot);

  let selectAllCheckbox: HTMLInputElement | null = null;
  let columnsCountElement: HTMLElement | null = null;

  // tbody 级事件委托：每种事件只挂 1 个监听器，监听数量与行数无关（O(1)）。
  tbody.addEventListener('click', onTbodyClick);
  tbody.addEventListener('change', onTbodyChange);
  tbody.addEventListener('keydown', onTbodyKeydown);
  tbody.addEventListener('dblclick', onTbodyDblClick);
  left.addEventListener('scroll', onTableScroll);

  // ---- 工具栏交互 ----
  presetSelect.addEventListener('change', () => {
    cancelSearchDebounce();
    applyPreset(presetSelect.value as 'default' | 'all' | 'project');
  });
  groupButton.addEventListener('click', () => {
    openGroupMenu(groupButton);
  });
  // 兼容旧版 select 写法：`value = 'project' + change` 仍能切换分组。
  groupButton.addEventListener('change', () => {
    const raw = (groupButton as HTMLButtonElement & { value?: string }).value ?? 'none';
    if ((TABLE_GROUPS as readonly string[]).includes(raw)) {
      applyGroupBy(raw as TableGroupBy);
    }
  });
  densityButton.addEventListener('click', () => {
    state.density = state.density === 'mid' ? 'compact' : 'mid';
    ot.classList.toggle('is-compact', state.density === 'compact');
    renderTable();
  });
  columnsButton.addEventListener('click', () => {
    openColumnsMenu(columnsButton);
  });
  chipsWrap.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const chip = target.closest<HTMLElement>('[data-tend-table-chip]');
    if (!chip) return;
    const value = chip.getAttribute('data-tend-table-chip') as TableFilter | null;
    if (!value || !(TABLE_QUICK_FILTERS as readonly string[]).includes(value)) return;
    cancelSearchDebounce();
    state.filter = value;
    state.preset = 'custom';
    tableRowLimit = INITIAL_TABLE_ROWS;
    renderTable();
  });
  searchInput.addEventListener('input', () => {
    state.query = searchInput.value;
    tableRowLimit = INITIAL_TABLE_ROWS;
    closeCellMenu();
    closeToolMenu();
    cancelSearchDebounce();
    updateSearchUI();
    // 输入即清空 / 点击原生 clear 立即生效；其余走 160ms 防抖。
    if (state.query.trim() === '') {
      renderTable();
      return;
    }
    searchDebounceTimer = window.setTimeout(() => {
      searchDebounceTimer = null;
      if (state.disposed) return;
      renderTable();
    }, TABLE_SEARCH_DEBOUNCE_MS);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    cancelSearchDebounce();
    state.query = searchInput.value;
    renderTable();
  });
  searchClear.addEventListener('click', () => {
    cancelSearchDebounce();
    searchInput.value = '';
    state.query = '';
    tableRowLimit = INITIAL_TABLE_ROWS;
    updateSearchUI();
    renderTable();
    try {
      searchInput.focus({ preventScroll: true });
    } catch {
      searchInput.focus();
    }
  });
  quickInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      quickInput.value = '';
      return;
    }
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const title = sanitizeTitle(quickInput.value);
    if (!title) return;
    quickInput.value = '';
    void (async () => {
      try {
        await ctx.plugin.repository.createTask({ title });
        await refresh();
      } catch (error) {
        ctx.toast.show(t('editor.saveFailed', { error: (error as Error).message }));
        await refresh();
      }
    })();
  });
  batchBar.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest<HTMLElement>('[data-tend-batch-action]');
    if (!button) return;
    const action = button.getAttribute('data-tend-batch-action');
    if (action === 'cancel') {
      closeToolMenu();
      state.selectedIds.clear();
      syncSelectionUI();
      return;
    }
    if (state.selectedIds.size === 0) return;
    if (action === 'done') {
      closeToolMenu();
      void applyBatchPatch({
        status: 'done',
        completedAt: state.today,
      });
    } else if (action === 'quadrant') {
      openBatchQuadrantMenu(button);
    } else if (action === 'status') {
      openBatchStatusMenu(button);
    }
  });

  function cancelSearchDebounce(): void {
    if (searchDebounceTimer === null) return;
    window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }

  function cancelTableSlice(): void {
    tableRenderGeneration += 1;
    if (tableSliceTimer === null) return;
    window.clearTimeout(tableSliceTimer);
    tableSliceTimer = null;
  }

  function updateSearchUI(): void {
    const hasValue = state.query.length > 0;
    search.classList.toggle('has-value', hasValue);
    searchClear.hidden = !hasValue;
  }

  function applyGroupBy(groupBy: TableGroupBy): void {
    cancelSearchDebounce();
    closeToolMenu();
    state.groupBy = groupBy;
    state.preset = 'custom';
    state.collapsed.clear();
    tableRowLimit = INITIAL_TABLE_ROWS;
    renderTable();
  }

  function applyPreset(id: 'default' | 'all' | 'project'): void {
    const preset = TABLE_PRESETS.find((item) => item.id === id) ?? TABLE_PRESETS[0];
    state.preset = preset.id;
    state.filter = preset.filter;
    state.groupBy = preset.groupBy;
    state.sort = preset.sort;
    state.sortDir = 1;
    state.query = '';
    state.collapsed.clear();
    state.selectedIds.clear();
    tableRowLimit = INITIAL_TABLE_ROWS;
    searchInput.value = '';
    updateSearchUI();
    clearFocusedCell();
    renderTable();
  }

  function focusEditor(task: Task, focusDescription = false): void {
    openTaskEditor(
      task,
      state.projects,
      {
        doc,
        openModal: (options) => ctx.openModal(options),
        toast: (message) => ctx.toast.show(message),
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

  function addCellEditorActions(
    bodyEl: HTMLElement,
    onSave: () => void,
    onCancel: () => void,
  ): void {
    const actions = createDivIn(doc);
    actions.className = 'ot-cell-editor-actions';
    const cancel = createElIn(doc, 'button');
    cancel.type = 'button';
    cancel.className = 'ot-cell-editor-btn';
    cancel.setAttribute('data-tend-cell-cancel', '');
    cancel.textContent = t('common.cancel');
    cancel.addEventListener('click', () => onCancel());
    const saveButton = createElIn(doc, 'button');
    saveButton.type = 'button';
    saveButton.className = 'ot-cell-editor-btn ot-cell-editor-save';
    saveButton.setAttribute('data-tend-cell-save', '');
    saveButton.textContent = t('common.save');
    saveButton.addEventListener('click', () => onSave());
    actions.append(cancel, saveButton);
    bodyEl.appendChild(actions);
  }

  function openCellEditor(
    task: Task,
    field: string,
    anchor: HTMLElement,
    build: (bodyEl: HTMLElement, close: () => void, save: (patch: TaskCellPatch) => void) => void,
  ): void {
    closeToolMenu();
    closeCellMenu();
    closeCellEditor();
    const editor = createDivIn(doc);
    editor.className = 'ot-cell-editor';
    editor.setAttribute('data-tend-cell-editor', field);
    if (field === 'scheduledDate' || field === 'dueDate') {
      editor.setAttribute('data-tend-cell-menu', field);
    }
    editor.setAttribute('data-id', task.id);
    editor.setAttribute('role', 'dialog');
    editor.setAttribute('aria-label', t('common.edit'));
    const bodyEl = createDivIn(doc);
    bodyEl.className = 'ot-cell-editor-body';
    editor.appendChild(bodyEl);
    root.appendChild(editor);

    let closed = false;
    let saving = false;
    let releaseScroll: (() => void) | null = null;
    const close = (): void => {
      if (closed) return;
      closed = true;
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      releaseScroll?.();
      releaseScroll = null;
      editor.remove();
      if (activeCellEditor?.element === editor) activeCellEditor = null;
    };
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
      commitCellMutation(task, patch);
    };

    activeCellEditor = { element: editor, close };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    releaseScroll = bindPopoverDismiss({
      doc,
      el: editor,
      onClose: close,
      closeOnScroll: true,
    });
    build(bodyEl, close, save);
    positionAnchoredPopover(doc, anchor, editor);
  }

  function openTitleEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'title', anchor, (bodyEl, close, save) => {
      const input = createElIn(doc, 'input');
      input.type = 'text';
      input.className = 'tend-input ot-cell-input';
      input.value = task.title;
      input.setAttribute('data-tend-field', 'title');
      input.setAttribute('aria-label', t('editor.title'));
      const error = createElIn(doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      bodyEl.append(input, error);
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
          event.stopPropagation();
          submit();
        }
      });
      addCellEditorActions(bodyEl, submit, close);
      input.focus();
      input.select?.();
    });
  }

  function openDescriptionEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'description', anchor, (bodyEl, close, save) => {
      const input = createElIn(doc, 'textarea');
      input.className = 'tend-input tend-textarea ot-cell-textarea';
      input.rows = 4;
      input.value = task.description ?? '';
      input.setAttribute('data-tend-field', 'description');
      input.setAttribute('aria-label', t('editor.description'));
      bodyEl.appendChild(input);
      const submit = (): void => {
        const text = input.value.replace(/\r\n?/g, '\n');
        const next = text.trim() === '' ? null : text;
        if (next === (task.description ?? null)) {
          close();
          return;
        }
        save({ description: next });
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      });
      addCellEditorActions(bodyEl, submit, close);
      input.focus();
    });
  }

  function openEstimateEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'estimatedMinutes', anchor, (bodyEl, close, save) => {
      const input = createElIn(doc, 'input');
      input.type = 'number';
      input.className = 'tend-input ot-cell-input';
      input.min = '1';
      input.step = '1';
      input.placeholder = t('editor.estimatePlaceholder');
      input.value = task.estimatedMinutes === undefined ? '' : String(task.estimatedMinutes);
      input.setAttribute('data-tend-field', 'estimatedMinutes');
      input.setAttribute('aria-label', t('editor.estimate'));
      const error = createElIn(doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      bodyEl.append(input, error);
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
          event.stopPropagation();
          submit();
        }
      });
      addCellEditorActions(bodyEl, submit, close);
      input.focus();
      input.select?.();
    });
  }

  /** 轻量下拉选项按钮：带当前项高亮。 */
  function cellMenuOption(value: string, label: string, selected: boolean): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = `ot-cell-option${selected ? ' is-selected selected' : ''}`;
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

  function cellMenuTitle(label: string): HTMLDivElement {
    const titleEl = createDivIn(doc);
    titleEl.className = 'ot-menu-title';
    titleEl.textContent = label;
    return titleEl;
  }

  /**
   * 在单元格旁弹出轻量下拉列表（position: fixed，无全屏遮罩）。
   *
   * 点击选项立即写回并关闭；再点同一单元格、点外部、Esc、滚动 / 缩放
   * 或表格重绘时自动关闭。下方空间不足时由 positionAnchoredPopover 翻到上方。
   */
  function openCellDropdown(
    task: Task,
    field: string,
    anchor: HTMLElement,
    build: (
      menu: HTMLElement,
      close: () => void,
      save: (patch: TaskCellPatch) => void,
    ) => void,
  ): void {
    if (activeCellMenu && activeCellMenu.anchor === anchor) {
      closeCellMenu();
      return;
    }
    closeToolMenu();
    closeCellMenu();
    closeCellEditor();

    const menu = createDivIn(doc);
    menu.className = 'ot-cell-menu';
    menu.setAttribute('data-tend-cell-menu', field);
    menu.setAttribute('data-tend-field', field);
    menu.setAttribute('role', 'listbox');
    menu.setAttribute(
      'aria-label',
      field === 'quadrant'
        ? t('editor.quadrant')
        : field === 'status'
          ? t('table.col.status')
          : field === 'project'
            ? t('editor.project')
            : field === 'taskType'
              ? t('editor.taskType')
              : field,
    );
    popoverOverlay.appendChild(menu);

    let closed = false;
    let saving = false;
    function onDocPointerDown(event: Event): void {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    }
    function onDocClick(event: Event): void {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    }
    function onDocKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus?.();
    }
    let releaseScroll: (() => void) | null = null;
    function close(): void {
      if (closed) return;
      closed = true;
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      doc.removeEventListener('click', onDocClick, true);
      doc.removeEventListener('keydown', onDocKeyDown, true);
      releaseScroll?.();
      releaseScroll = null;
      menu.remove();
      if (activeCellMenu?.element === menu) activeCellMenu = null;
    }
    const save = (patch: TaskCellPatch): void => {
      if (saving) return;
      saving = true;
      close();
      commitCellMutation(task, patch);
    };

    activeCellMenu = { element: menu, anchor, close };
    doc.addEventListener('pointerdown', onDocPointerDown, true);
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    releaseScroll = bindPopoverDismiss({
      doc,
      el: menu,
      onClose: close,
      closeOnScroll: true,
    });
    build(menu, close, save);
    positionAnchoredPopover(doc, anchor, menu);
  }

  function openQuadrantMenu(task: Task, anchor: HTMLElement): void {
    const current = task.quadrant ?? '';
    openCellDropdown(task, 'quadrant', anchor, (menu, close, save) => {
      menu.appendChild(cellMenuTitle(t('table.col.quad')));
      const entries: Array<[string, string]> = [
        ['', t('editor.unclassified')],
        ...QUADRANTS.map((quadrant): [string, string] => [quadrant, quadrantLabel(quadrant)]),
      ];
      for (const [value, label] of entries) {
        const button = cellMenuOption(value, label, value === current);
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

  function openStatusMenu(task: Task, anchor: HTMLElement): void {
    openCellDropdown(task, 'status', anchor, (menu, close, save) => {
      menu.appendChild(cellMenuTitle(t('table.col.status')));
      const entries: Array<['open' | 'done', string]> = [
        ['open', t('table.status.open')],
        ['done', t('table.status.done')],
      ];
      for (const [value, label] of entries) {
        const button = cellMenuOption(value, label, value === task.status);
        button.setAttribute('data-tend-status-option', value);
        button.setAttribute('data-status', value);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          if (value === task.status) {
            close();
            return;
          }
          save({ status: value });
        });
        menu.appendChild(button);
      }
    });
  }

  function openTypeMenu(task: Task, anchor: HTMLElement): void {
    const current = sanitizeTaskType(task.taskType) ?? '';
    openCellDropdown(task, 'taskType', anchor, (menu, close, save) => {
      const optionsWrap = createDivIn(doc);
      optionsWrap.className = 'ot-cell-menu-options';
      const addOption = (value: string, label: string): void => {
        const button = cellMenuOption(value, label, value === current);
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
      const types = collectTaskTypes(state.tasks);
      if (current && !types.includes(current)) types.push(current);
      for (const type of types) addOption(type, type);
      menu.appendChild(optionsWrap);

      const inputRow = createDivIn(doc);
      inputRow.className = 'ot-cell-menu-inputrow';
      const input = createElIn(doc, 'input');
      input.type = 'text';
      input.className = 'tend-input ot-cell-input ot-cell-type-input';
      input.placeholder = t('editor.taskTypePlaceholder');
      input.setAttribute('data-tend-type-input', '');
      input.setAttribute('data-tend-field', 'taskTypeInput');
      input.setAttribute('aria-label', t('editor.taskTypeCustom'));
      input.setAttribute('autocomplete', 'off');
      const confirm = createElIn(doc, 'button');
      confirm.type = 'button';
      confirm.className = 'ot-cell-editor-btn ot-cell-editor-save ot-cell-menu-confirm';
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

  function openProjectMenu(task: Task, anchor: HTMLElement): void {
    const current = task.projectId ?? '';
    openCellDropdown(task, 'project', anchor, (menu, close, save) => {
      menu.appendChild(cellMenuTitle(t('table.col.project')));
      const optionsWrap = createDivIn(doc);
      optionsWrap.className = 'ot-cell-menu-options';
      const addOption = (value: string, label: string): void => {
        const button = cellMenuOption(value, label, value === current);
        button.setAttribute('data-tend-project-option', value);
        if (label) button.title = label;
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          if (value === current) {
            close();
            return;
          }
          save({ projectId: value || null });
        });
        optionsWrap.appendChild(button);
      };
      addOption('', t('editor.noProject'));
      const known = new Set<string>();
      for (const project of state.projects) {
        const key = project.slug || project.id;
        if (!key || known.has(key)) continue;
        known.add(key);
        addOption(key, project.name);
      }
      if (current && !known.has(current)) {
        addOption(current, t('editor.noProjectNote', { slug: current }));
      }
      menu.appendChild(optionsWrap);
    });
  }

  function openIconEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'taskIcon', anchor, (bodyEl, close, save) => {
      const picker = createTaskIconPicker(doc, task.taskIcon ?? null, (next) => {
        if (next === (task.taskIcon ?? null)) {
          close();
          return;
        }
        save({ taskIcon: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskIcon');
      bodyEl.appendChild(picker.element);
      addCellEditorActions(bodyEl, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  function openColorEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'taskColor', anchor, (bodyEl, close, save) => {
      const picker = createTaskColorPicker(doc, task.taskColor ?? null, (next) => {
        if (next === (task.taskColor ?? null)) {
          close();
          return;
        }
        save({ taskColor: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskColor');
      bodyEl.appendChild(picker.element);
      addCellEditorActions(bodyEl, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  function openDateColumnEditor(
    task: Task,
    field: 'scheduledDate' | 'dueDate',
    anchor: HTMLElement,
  ): void {
    const label = field === 'dueDate' ? t('editor.due') : t('editor.scheduled');
    openCellEditor(task, field, anchor, (bodyEl, close, save) => {
      const current = task[field] ?? null;
      const error = createElIn(doc, 'small');
      error.className = 'ot-cell-error';
      error.hidden = true;
      const commit = (rawValue: string, picked: boolean): void => {
        const text = rawValue.trim();
        let next: string | null = null;
        if (text) {
          if (picked && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
            next = text;
          } else {
            const parsed = parseNaturalDateInput(text, state.today);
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
        doc,
        label,
        value: current ?? '',
        today: state.today,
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
        event.stopPropagation();
        const value = picker.getValue().trim();
        commit(value, /^\d{4}-\d{2}-\d{2}$/.test(value));
      });
      bodyEl.append(picker.element, error);
      addCellEditorActions(bodyEl, () => commit(picker.getValue(), false), close);
      picker.open();
      picker.input.focus();
    });
  }

  function openLinkedNotePicker(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'linkedNote', anchor, (bodyEl, close, save) => {
      const notes = (ctx.plugin.listMarkdownFiles?.() ?? [])
        .map((path) => path)
        .filter((path) => /\.md$/i.test(path))
        .sort((a, b) => a.localeCompare(b));
      const targetOf = (path: string): string => path.replace(/\.md$/i, '');
      const basenameOf = (path: string): string => {
        const withoutExt = targetOf(path);
        return withoutExt.split('/').pop() ?? withoutExt;
      };
      const searchInputEl = createElIn(doc, 'input');
      searchInputEl.type = 'search';
      searchInputEl.className = 'tend-input ot-cell-input';
      searchInputEl.placeholder = t('editor.markdownNotes');
      searchInputEl.setAttribute('data-tend-field', 'linkedNote-search');
      searchInputEl.setAttribute('aria-label', t('editor.markdownNotes'));
      const list = createDivIn(doc);
      list.className = 'ot-cell-notes';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', t('editor.markdownNotes'));
      const renderNotes = (): void => {
        list.textContent = '';
        const needle = searchInputEl.value.trim().toLowerCase();
        const matches = notes
          .filter((path) => !needle || path.toLowerCase().includes(needle))
          .slice(0, 20);
        for (const path of matches) {
          const item = createElIn(doc, 'button');
          item.type = 'button';
          item.className = 'ot-cell-note-option';
          item.setAttribute('data-tend-note', path);
          const name = createSpanIn(doc);
          name.className = 'ot-cell-note-name';
          name.textContent = basenameOf(path);
          const full = createElIn(doc, 'small');
          full.className = 'ot-cell-note-path';
          full.textContent = path;
          item.append(name, full);
          item.addEventListener('click', () => {
            const target = targetOf(path);
            if (target === (task.linkedNote ?? null)) {
              close();
              return;
            }
            save({ linkedNote: target });
          });
          list.appendChild(item);
        }
      };
      searchInputEl.addEventListener('input', renderNotes);
      bodyEl.append(searchInputEl, list);
      if (task.linkedNote) {
        const clear = createElIn(doc, 'button');
        clear.type = 'button';
        clear.className = 'ot-cell-editor-btn ot-cell-clear';
        clear.setAttribute('data-tend-clear-linked', '');
        clear.textContent = t('editor.clear');
        clear.addEventListener('click', () => save({ linkedNote: null }));
        bodyEl.appendChild(clear);
      }
      addCellEditorActions(bodyEl, close, close);
      renderNotes();
      searchInputEl.focus();
    });
  }

  async function openLinkedNote(task: Task): Promise<void> {
    const target = task.linkedNote?.trim();
    if (!target) return;
    const path = ctx.plugin.resolveLink?.(target, task.filePath) ?? null;
    if (!path || !ctx.plugin.openFile) {
      ctx.toast.show(t('todo.toast.noteNotFound'));
      return;
    }
    try {
      const opened = await ctx.plugin.openFile(path);
      if (!opened) ctx.toast.show(t('todo.toast.noteNotFound'));
    } catch {
      ctx.toast.show(t('todo.toast.noteNotFound'));
    }
  }

  function toggleTask(task: Task): void {
    const current = taskById.get(task.id) ?? task;
    const next = current.status === 'done' ? 'open' : 'done';
    commitCellMutation(current, { status: next }, {
      successToast: next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'),
      failureKey: next === 'done' ? 'todo.toast.completeFailed' : 'todo.toast.restoreFailed',
    });
  }

  async function deleteTask(task: Task): Promise<void> {
    const titleText = task.title || t('todo.untitled');
    const confirmed = await ctx.confirm({
      title: t('todo.action.deleteTask'),
      message: t('todo.confirm.deleteTaskMessage', { title: titleText }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await ctx.plugin.repository.deleteTask(task.id);
      ctx.toast.show(t('todo.toast.taskDeleted', { title: titleText }));
      await refresh();
    } catch (error) {
      ctx.toast.show(t('todo.toast.deleteFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  async function applyBatchPatch(patch: TaskUpdatePatch): Promise<void> {
    const tasks = state.tasks.filter((task) => state.selectedIds.has(task.id));
    if (!tasks.length) return;
    const updates = tasks.map((task) => ({
      id: task.id,
      patch,
      expectedRaw: task.raw,
    }));
    try {
      const repository = ctx.plugin.repository;
      if (typeof repository.updateTasks === 'function') {
        await repository.updateTasks(updates);
      } else {
        for (const update of updates) {
          await repository.updateTask(update.id, update.patch, update.expectedRaw);
        }
      }
      await refresh();
    } catch (error) {
      ctx.toast.show(t('editor.saveFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  function openToolMenu(
    anchor: HTMLElement,
    attrName: string,
    attrValue: string,
    build: (menu: HTMLElement, close: () => void) => void,
  ): void {
    if (
      activeToolMenu &&
      activeToolMenu.anchor === anchor &&
      activeToolMenu.element.getAttribute(attrName) === attrValue
    ) {
      closeToolMenu();
      return;
    }
    closeToolMenu();
    closeCellMenu();
    closeCellEditor();

    const menu = createDivIn(doc);
    menu.className = 'ot-cell-menu ot-tool-menu';
    menu.setAttribute(attrName, attrValue);
    menu.setAttribute('role', 'listbox');
    popoverOverlay.appendChild(menu);

    let closed = false;
    function onDocPointerDown(event: Event): void {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    }
    function onDocClick(event: Event): void {
      const target = event.target as Node | null;
      if (!target) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      close();
    }
    function onDocKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    let releaseScroll: (() => void) | null = null;
    function close(): void {
      if (closed) return;
      closed = true;
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      doc.removeEventListener('click', onDocClick, true);
      doc.removeEventListener('keydown', onDocKeyDown, true);
      releaseScroll?.();
      releaseScroll = null;
      if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'false');
      menu.remove();
      if (activeToolMenu?.element === menu) activeToolMenu = null;
    }

    activeToolMenu = { element: menu, anchor, close };
    if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'true');
    doc.addEventListener('pointerdown', onDocPointerDown, true);
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    releaseScroll = bindPopoverDismiss({
      doc,
      el: menu,
      onClose: close,
      closeOnScroll: true,
    });
    build(menu, close);
    positionAnchoredPopover(doc, anchor, menu);
  }

  function openGroupMenu(anchor: HTMLElement): void {
    openToolMenu(anchor, 'data-tend-group-menu', 'group', (menu, close) => {
      menu.appendChild(cellMenuTitle(t('table.group.aria')));
      for (const key of TABLE_GROUPS) {
        const button = cellMenuOption(key, t(`table.group.${key}`), state.groupBy === key);
        button.setAttribute('data-group-value', key);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          close();
          applyGroupBy(key);
        });
        menu.appendChild(button);
      }
    });
  }

  function openColumnsMenu(anchor: HTMLElement): void {
    columnsCountElement = null;
    openToolMenu(anchor, 'data-tend-columns-menu', 'columns', (menu, close) => {
      void close;
      const titleEl = createDivIn(doc);
      titleEl.className = 'ot-menu-title ot-columns-title';
      const titleLabel = createSpanIn(doc);
      titleLabel.textContent = t('table.columns.label');
      const countEl = createSpanIn(doc);
      countEl.className = 'ot-col-count';
      columnsCountElement = countEl;
      titleEl.append(titleLabel, countEl);
      menu.appendChild(titleEl);

      const list = createDivIn(doc);
      list.className = 'ot-col-list';
      for (const column of RIGHT_COLUMNS) {
        const label = createElIn(doc, 'label');
        label.className = 'ot-col-toggle';
        const input = createElIn(doc, 'input');
        input.type = 'checkbox';
        input.setAttribute('data-col-toggle', column.key);
        input.checked = isColumnVisible(column.key);
        const name = createSpanIn(doc);
        name.className = 'ot-col-name';
        name.textContent = t(column.labelKey);
        const width = createSpanIn(doc);
        width.className = 'ot-col-meta';
        width.textContent = `${column.width}px`;
        input.addEventListener('change', () => {
          if (input.checked) state.visibleCols.add(column.key);
          else state.visibleCols.delete(column.key);
          renderTable();
          updateToolbarLabels();
          updateColumnsMenuCount();
        });
        label.append(input, name, width);
        list.appendChild(label);
      }
      menu.appendChild(list);
      const hint = createDivIn(doc);
      hint.className = 'ot-menu-hint';
      hint.textContent = t('table.columns.frozenNote');
      menu.appendChild(hint);
      updateColumnsMenuCount();
    });
  }

  function updateColumnsMenuCount(): void {
    if (!columnsCountElement) return;
    columnsCountElement.textContent = t('table.columns.count', {
      visible: visibleColumns().length,
      total: TABLE_COLUMNS.length,
    });
  }

  function openBatchQuadrantMenu(anchor: HTMLElement): void {
    openToolMenu(anchor, 'data-tend-batch-menu', 'quadrant', (menu, close) => {
      menu.appendChild(cellMenuTitle(t('table.batch.setQuadrant')));
      const entries: Array<[string, string]> = [
        ['', t('editor.unclassified')],
        ...QUADRANTS.map((quadrant): [string, string] => [quadrant, quadrantLabel(quadrant)]),
      ];
      for (const [value, label] of entries) {
        const button = cellMenuOption(value, label, false);
        button.setAttribute('data-tend-batch-quadrant', value);
        button.setAttribute('data-tend-quadrant-option', value);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          close();
          const next = (value || null) as Quadrant | null;
          void applyBatchPatch({ quadrant: next });
        });
        menu.appendChild(button);
      }
    });
  }

  function openBatchStatusMenu(anchor: HTMLElement): void {
    openToolMenu(anchor, 'data-tend-batch-menu', 'status', (menu, close) => {
      menu.appendChild(cellMenuTitle(t('table.batch.setStatus')));
      const entries: Array<['open' | 'done', string]> = [
        ['open', t('table.status.open')],
        ['done', t('table.status.done')],
      ];
      for (const [value, label] of entries) {
        const button = cellMenuOption(value, label, false);
        button.setAttribute('data-tend-batch-status', value);
        button.setAttribute('data-tend-status-option', value);
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          close();
          const patch: TaskUpdatePatch =
            value === 'done'
              ? { status: 'done', completedAt: state.today }
              : { status: 'open' };
          void applyBatchPatch(patch);
        });
        menu.appendChild(button);
      }
    });
  }

  function findTaskForTarget(target: Element): Task | undefined {
    const row = target.closest<HTMLElement>('tr[data-tend-task]');
    const id =
      row?.getAttribute('data-tend-task') ??
      target.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ??
      '';
    if (!id) return undefined;
    return taskById.get(id) ?? state.tasks.find((task) => task.id === id);
  }

  function findCellElement(taskId: string, col: ColumnKey): HTMLElement | null {
    const rows = tbody.querySelectorAll<HTMLElement>('tr.ot-row');
    for (const row of rows) {
      if (row.getAttribute('data-tend-task') !== taskId) continue;
      const cells = row.querySelectorAll<HTMLElement>('td[data-col]');
      for (const cell of cells) {
        if (cell.getAttribute('data-col') === col) return cell;
      }
    }
    return null;
  }

  function clearFocusedCell(): void {
    if (focusedElement) {
      focusedElement.classList.remove('is-focused');
      focusedElement.removeAttribute('data-tend-cell-focused');
      if (focusedElement.getAttribute('role') === 'button') focusedElement.tabIndex = 0;
    }
    focusedElement = null;
    focusedCell = null;
  }

  function setFocusedCell(cell: HTMLElement, task: Task, focusDom = true): void {
    if (focusedElement && focusedElement !== cell) {
      focusedElement.classList.remove('is-focused');
      focusedElement.removeAttribute('data-tend-cell-focused');
    }
    const col = cell.getAttribute('data-col') as ColumnKey | null;
    if (!col) return;
    focusedCell = { taskId: task.id, col };
    focusedElement = cell;
    cell.classList.add('is-focused');
    cell.setAttribute('data-tend-cell-focused', 'true');
    cell.tabIndex = -1;
    if (focusDom) {
      try {
        cell.focus({ preventScroll: true });
      } catch {
        try {
          cell.focus();
        } catch {
          // jsdom / 旧宿主无 focus 选项时忽略
        }
      }
    }
  }

  function moveFocusByCell(target: HTMLElement | null | undefined): void {
    if (!target) return;
    const task = findTaskForTarget(target);
    if (!task) return;
    setFocusedCell(target, task, true);
    const rect = target.getBoundingClientRect?.();
    const wrapRect = left.getBoundingClientRect?.();
    if (rect && wrapRect && rect.left !== undefined) {
      const stickyWidth = 408;
      const isSticky = Boolean(target.closest('.col-sticky'));
      if (!isSticky) {
        const leftBound = wrapRect.left + stickyWidth;
        if (rect.left < leftBound) left.scrollLeft -= leftBound - rect.left + 4;
        else if (rect.right > wrapRect.right) left.scrollLeft += rect.right - wrapRect.right + 4;
      }
      if (rect.top < wrapRect.top + 30) left.scrollTop -= wrapRect.top + 30 - rect.top + 2;
      else if (rect.bottom > wrapRect.bottom) left.scrollTop += rect.bottom - wrapRect.bottom + 2;
    }
  }

  function moveFocus(direction: 'left' | 'right' | 'up' | 'down' | 'next' | 'prev'): void {
    if (!focusedCell) return;
    const current = findCellElement(focusedCell.taskId, focusedCell.col);
    if (!current) return;
    const row = current.closest<HTMLElement>('tr.ot-row');
    if (!row) return;
    const rowCells = [...row.querySelectorAll<HTMLElement>('td[data-col]')];
    const idx = rowCells.indexOf(current);
    if (idx < 0) return;
    let target: HTMLElement | null = null;
    if (direction === 'left') {
      if (idx > 0) target = rowCells[idx - 1] ?? null;
    } else if (direction === 'right') {
      if (idx < rowCells.length - 1) target = rowCells[idx + 1] ?? null;
    } else if (direction === 'up' || direction === 'down') {
      const rows = [...tbody.querySelectorAll<HTMLElement>('tr.ot-row')];
      const rIdx = rows.indexOf(row);
      const nextRow = rows[rIdx + (direction === 'down' ? 1 : -1)];
      if (nextRow) {
        target =
          [...nextRow.querySelectorAll<HTMLElement>('td[data-col]')].find(
            (cell) => cell.getAttribute('data-col') === focusedCell?.col,
          ) ?? null;
      }
    } else {
      const cells = [...tbody.querySelectorAll<HTMLElement>('tr.ot-row td[data-col]')];
      const ci = cells.indexOf(current);
      if (ci >= 0 && cells.length > 0) {
        const nextIndex =
          direction === 'next'
            ? (ci + 1) % cells.length
            : (ci - 1 + cells.length) % cells.length;
        target = cells[nextIndex] ?? null;
      }
    }
    if (target) moveFocusByCell(target);
  }

  function openCellInlineEditor(task: Task, cell: HTMLElement, col: ColumnKey): void {
    if (col === 'task') openTitleEditor(task, cell);
    else if (col === 'est') openEstimateEditor(task, cell);
    else if (col === 'desc') openDescriptionEditor(task, cell);
  }

  function openCellPopover(task: Task, cell: HTMLElement, col: ColumnKey): void {
    if (col === 'type') openTypeMenu(task, cell);
    else if (col === 'quad') openQuadrantMenu(task, cell);
    else if (col === 'status') openStatusMenu(task, cell);
    else if (col === 'project') openProjectMenu(task, cell);
    else if (col === 'sched') openDateColumnEditor(task, 'scheduledDate', cell);
    else if (col === 'due') openDateColumnEditor(task, 'dueDate', cell);
  }

  function loadNextTableBatch(): void {
    if (tableRowLimit >= lastTotalRows) return;
    tableRowLimit += TABLE_ROW_BATCH;
    renderTable();
  }

  function onTbodyClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const more = target.closest<HTMLElement>('[data-tend-table-load-more]');
    if (more) {
      event.stopPropagation();
      loadNextTableBatch();
      return;
    }
    const group = target.closest<HTMLElement>('tr.ot-group');
    if (group) {
      const key =
        group.getAttribute('data-group-key') ??
        group.getAttribute('data-tend-group') ??
        group.getAttribute('data-group') ??
        '';
      if (state.collapsed.has(key)) state.collapsed.delete(key);
      else state.collapsed.add(key);
      renderTable();
      return;
    }
    // 复选框的写回走 change 事件（浏览器点击复选框会派发 input + change）。
    if (target.closest('[data-tend-row-select], [data-action="toggle"], .ot-check')) return;

    const actionEl = target.closest<HTMLElement>('[data-action]');
    const action = actionEl?.getAttribute('data-action');
    if (actionEl && action) {
      const cell = actionEl.closest<HTMLElement>('td[data-col]');
      const task = findTaskForTarget(actionEl);
      if (cell && task) setFocusedCell(cell, task, false);
      if (action === 'color' && task && cell) {
        event.stopPropagation();
        openColorEditor(task, cell);
        return;
      }
      if (action === 'icon' && task && cell) {
        event.stopPropagation();
        openIconEditor(task, cell);
        return;
      }
      if (action === 'edit' && task) {
        event.stopPropagation();
        focusEditor(task);
        return;
      }
      if (action === 'delete' && task) {
        event.stopPropagation();
        void deleteTask(task);
        return;
      }
      if (action === 'note-edit' && task && cell) {
        event.stopPropagation();
        openLinkedNotePicker(task, cell);
        return;
      }
    }

    const pickLinked = target.closest<HTMLElement>('[data-tend-pick-linked]');
    if (pickLinked) {
      event.stopPropagation();
      const task = findTaskForTarget(pickLinked);
      if (task) {
        const anchor = pickLinked.closest<HTMLElement>('td') ?? pickLinked;
        openLinkedNotePicker(task, anchor);
      }
      return;
    }
    const legacyEdit = target.closest<HTMLElement>('[data-edit]');
    if (legacyEdit) {
      event.stopPropagation();
      const task = findTaskForTarget(legacyEdit);
      if (task) focusEditor(task);
      return;
    }
    const legacyDelete = target.closest<HTMLElement>('[data-del]');
    if (legacyDelete) {
      event.stopPropagation();
      const task = findTaskForTarget(legacyDelete);
      if (task) void deleteTask(task);
      return;
    }

    const cell = target.closest<HTMLElement>('td[data-col]');
    if (!cell) return;
    const task = findTaskForTarget(cell);
    if (!task) return;
    event.stopPropagation();
    closeToolMenu();
    setFocusedCell(cell, task, true);
    const col = cell.getAttribute('data-col') as ColumnKey;
    if (col === 'note') {
      if (!task.linkedNote) openLinkedNotePicker(task, cell);
      else void openLinkedNote(task);
      return;
    }
    if (col === 'task') {
      // 旧版行内标题触发点（隐藏代理）；正常单击仍只聚焦，双击或 Enter 编辑。
      if (target.closest('[data-cell="title"]')) openTitleEditor(task, cell);
      return;
    }
    openCellPopover(task, cell, col);
  }

  function onTbodyChange(event: Event): void {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    const select = target.closest<HTMLInputElement>('[data-tend-row-select]');
    if (select) {
      const row = select.closest<HTMLElement>('tr[data-tend-task]');
      const id = row?.getAttribute('data-tend-task') ?? select.value;
      if (!id) return;
      if (select.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      syncSelectionUI();
      return;
    }
    const check = target.closest<HTMLInputElement>('[data-action="toggle"], .ot-check');
    if (!check) return;
    const task = findTaskForTarget(check);
    if (task) void toggleTask(task);
  }

  function onTbodyKeydown(event: KeyboardEvent): void {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('input, textarea, select')) return;
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const targetCell = target.closest<HTMLElement>('td[data-col]');
    if (targetCell) {
      const targetTask = findTaskForTarget(targetCell);
      const targetCol = targetCell.getAttribute('data-col') as ColumnKey | null;
      if (
        targetTask &&
        targetCol &&
        (!focusedCell || focusedCell.taskId !== targetTask.id || focusedCell.col !== targetCol)
      ) {
        setFocusedCell(targetCell, targetTask, false);
      }
    }
    if (!focusedCell) return;
    const key = event.key;
    if (key === 'ArrowUp') {
      event.preventDefault();
      moveFocus('up');
    } else if (key === 'ArrowDown') {
      event.preventDefault();
      moveFocus('down');
    } else if (key === 'ArrowLeft') {
      event.preventDefault();
      moveFocus('left');
    } else if (key === 'ArrowRight') {
      event.preventDefault();
      moveFocus('right');
    } else if (key === 'Tab') {
      event.preventDefault();
      moveFocus(event.shiftKey ? 'prev' : 'next');
    } else if (key === 'Enter') {
      event.preventDefault();
      const cell = findCellElement(focusedCell.taskId, focusedCell.col);
      const task = taskById.get(focusedCell.taskId);
      if (!cell || !task) return;
      if (
        focusedCell.col === 'task' ||
        focusedCell.col === 'est' ||
        focusedCell.col === 'desc'
      ) {
        openCellInlineEditor(task, cell, focusedCell.col);
      } else if (focusedCell.col === 'note') {
        if (task.linkedNote) void openLinkedNote(task);
        else openLinkedNotePicker(task, cell);
      } else if (
        focusedCell.col === 'type' ||
        focusedCell.col === 'quad' ||
        focusedCell.col === 'status' ||
        focusedCell.col === 'project' ||
        focusedCell.col === 'sched' ||
        focusedCell.col === 'due'
      ) {
        openCellPopover(task, cell, focusedCell.col);
      }
    } else if (key === ' ') {
      event.preventDefault();
      const task = taskById.get(focusedCell.taskId);
      if (!task) return;
      if (focusedCell.col === 'done') {
        void toggleTask(task);
      } else if (
        focusedCell.col === 'type' ||
        focusedCell.col === 'quad' ||
        focusedCell.col === 'status' ||
        focusedCell.col === 'project' ||
        focusedCell.col === 'sched' ||
        focusedCell.col === 'due'
      ) {
        const cell = findCellElement(focusedCell.taskId, focusedCell.col);
        if (cell) openCellPopover(task, cell, focusedCell.col);
      }
    } else if (key === 'Escape') {
      event.preventDefault();
      clearFocusedCell();
    }
  }

  function onTbodyDblClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('button, input, textarea, select, a')) return;
    const cell = target.closest<HTMLElement>('td[data-col]');
    if (!cell) return;
    const col = cell.getAttribute('data-col') as ColumnKey | null;
    if (!col) return;
    if (col !== 'task' && col !== 'est' && col !== 'desc') return;
    const task = findTaskForTarget(cell);
    if (!task) return;
    event.preventDefault();
    setFocusedCell(cell, task, true);
    openCellInlineEditor(task, cell, col);
  }

  function onTableScroll(): void {
    left.classList.toggle('is-scrolled', left.scrollLeft > 0);
    if (state.disposed || lastTotalRows <= tableRowLimit) return;
    const nearBottom = left.scrollTop + left.clientHeight >= left.scrollHeight - 160;
    if (!nearBottom) return;
    loadNextTableBatch();
  }

  function updateSearchUIOutside(): void {
    updateSearchUI();
  }

  function syncSelectionUI(): void {
    const rows = tbody.querySelectorAll<HTMLElement>('tr.ot-row');
    for (const row of rows) {
      const id = row.getAttribute('data-tend-task') ?? '';
      const selected = state.selectedIds.has(id);
      row.classList.toggle('selected', selected);
      row.classList.toggle('is-selected', selected);
      const checkbox = row.querySelector<HTMLInputElement>('[data-tend-row-select]');
      if (checkbox) checkbox.checked = selected;
    }
    updateSelectAllState();
    updateBatchBar();
  }

  function updateSelectAllState(): void {
    if (!selectAllCheckbox) return;
    const total = currentTaskIds.length;
    let selected = 0;
    for (const id of currentTaskIds) {
      if (state.selectedIds.has(id)) selected += 1;
    }
    selectAllCheckbox.checked = total > 0 && selected === total;
    selectAllCheckbox.indeterminate = selected > 0 && selected < total;
  }

  function updateBatchBar(): void {
    const count = state.selectedIds.size;
    batchBar.classList.toggle('is-show', count > 0);
    batchBar.setAttribute('aria-hidden', count > 0 ? 'false' : 'true');
    batchCount.textContent = t('table.batch.selected', { count });
    batchCount.setAttribute('data-count', String(count));
  }

  function updateToolbarLabels(): void {
    const visible = visibleColumns().length;
    columnsButton.textContent = t('table.columns.count', {
      visible,
      total: TABLE_COLUMNS.length,
    });
    groupButton.textContent = `${t('table.group.label')} · ${t(`table.group.${state.groupBy}`)}`;
    (groupButton as HTMLButtonElement & { value?: string }).value = state.groupBy;
    densityButton.textContent = `${t('table.density.label')} · ${t(`table.density.${state.density}`)}`;
    ot.classList.toggle('is-compact', state.density === 'compact');
    presetSelect.value = state.preset === 'custom' ? 'default' : state.preset;
  }

  /**
   * 把单个任务单元格内容重绘到既有 `<td>` 内（保留 td 节点与焦点框），
   * 供首屏建行与 P0 原地补丁共用，保证两处 DOM 结构完全一致。
   */
  function fillTaskCell(
    td: HTMLTableCellElement,
    column: TableColumnDef,
    task: Task,
    env: RowRenderEnv,
  ): void {
    const wasFocused =
      td.classList.contains('is-focused') ||
      td.getAttribute('data-tend-cell-focused') === 'true';
    const sticky = column.sticky ? ` col-sticky col-sticky-${column.sticky}` : '';
    td.className = `ot-td ot-td-${column.key}${sticky}${wasFocused ? ' is-focused' : ''}`;
    if (wasFocused) {
      td.setAttribute('data-tend-cell-focused', 'true');
      td.tabIndex = -1;
    } else if (POPOVER_COLUMNS.has(column.key)) {
      td.removeAttribute('data-tend-cell-focused');
      td.tabIndex = 0;
    }
    td.textContent = '';

    const done = task.status === 'done';
    const overdue = isTaskOverdue(task, env.today);
    switch (column.key) {
      case 'id': {
        const select = createElIn(doc, 'input');
        select.type = 'checkbox';
        select.className = 'ot-sel-check ot-row-select';
        select.setAttribute('data-tend-row-select', '');
        select.value = task.id;
        select.checked = env.selected;
        select.setAttribute(
          'aria-label',
          t('table.selectRow', { title: task.title || t('todo.untitled') }),
        );
        const idText = createSpanIn(doc);
        idText.className = 'ot-id';
        const rowNumber = env.rowNumber ?? Number(td.getAttribute('data-row-number') || 0);
        idText.textContent = rowNumber > 0 ? `#${rowNumber}` : '';
        idText.title = task.id;
        td.append(select, idText);
        break;
      }
      case 'done': {
        td.setAttribute('data-cell', 'done');
        const check = createElIn(doc, 'input');
        check.type = 'checkbox';
        check.className = 'ot-check';
        check.checked = done;
        check.setAttribute('data-action', 'toggle');
        check.setAttribute('data-check', task.id);
        check.setAttribute(
          'aria-label',
          done
            ? t('todo.aria.uncompleteTask', { title: task.title || t('todo.untitled') })
            : t('todo.aria.completeTask', { title: task.title || t('todo.untitled') }),
        );
        td.appendChild(check);
        break;
      }
      case 'task': {
        td.setAttribute('data-cell', 'task');
        const wrap = createSpanIn(doc);
        wrap.className = 'ot-task';

        const colorBtn = createElIn(doc, 'button');
        colorBtn.type = 'button';
        colorBtn.className = 'ot-color-bar ot-task-colorbar';
        colorBtn.setAttribute('data-action', 'color');
        colorBtn.setAttribute('data-task-color', task.taskColor ?? '');
        colorBtn.setAttribute('data-tend-task-color', task.taskColor ?? '');
        colorBtn.setAttribute('aria-label', t('editor.taskColor'));
        const hex = taskColorHex(task.taskColor, env.colorSkin);
        if (task.taskColor && hex) {
          colorBtn.style.background = hex;
          colorBtn.title = taskColorLabel(task.taskColor);
        } else {
          colorBtn.classList.add('is-empty');
          colorBtn.title = t('editor.taskColorNone');
        }

        const iconBtn = createElIn(doc, 'button');
        iconBtn.type = 'button';
        iconBtn.className = 'ot-task-ico';
        iconBtn.setAttribute('data-action', 'icon');
        iconBtn.setAttribute('aria-label', t('editor.taskIcon'));
        const iconDef = taskIconDef(task.taskIcon);
        if (iconDef) {
          setIcon(iconBtn, iconDef.svg);
          iconBtn.title = taskIconLabel(iconDef.id);
          iconBtn.setAttribute('data-tend-task-icon', iconDef.id);
          if (hex) iconBtn.style.color = hex;
        } else {
          iconBtn.classList.add('is-empty');
          setIcon(iconBtn, TASK_PLACEHOLDER_ICON);
          iconBtn.title = t('editor.taskIconNone');
        }

        const titleSpan = createSpanIn(doc);
        titleSpan.className = 't-title';
        titleSpan.textContent = task.title || t('todo.untitled');
        titleSpan.title = task.title;
        if (env.selected) titleSpan.setAttribute('data-selected', 'true');

        const edit = createElIn(doc, 'button');
        edit.type = 'button';
        edit.className = 'ot-row-action';
        edit.setAttribute('data-action', 'edit');
        edit.setAttribute('data-edit', task.id);
        edit.setAttribute(
          'aria-label',
          t('todo.aria.editTask', { title: task.title || t('todo.untitled') }),
        );
        edit.setAttribute('title', t('todo.action.editTaskTitle'));
        const remove = createElIn(doc, 'button');
        remove.type = 'button';
        remove.className = 'ot-row-action';
        remove.setAttribute('data-action', 'delete');
        remove.setAttribute('data-del', task.id);
        remove.setAttribute(
          'aria-label',
          t('todo.aria.deleteTask', { title: task.title || t('todo.untitled') }),
        );
        remove.setAttribute('title', t('todo.action.deleteTask'));

        wrap.append(colorBtn, iconBtn, titleSpan, edit, remove);
        td.appendChild(wrap);

        // 兼容旧版单测的标题编辑代理（真实用户不可见；双击 / Enter 才是正式入口）。
        const proxy = createSpanIn(doc);
        proxy.className = 'ot-title-proxy';
        proxy.setAttribute('data-cell', 'title');
        proxy.setAttribute('aria-hidden', 'true');
        td.appendChild(proxy);
        break;
      }
      case 'type': {
        td.setAttribute('data-cell', 'type');
        td.classList.add('ot-typecell');
        const taskType = sanitizeTaskType(task.taskType);
        td.setAttribute('data-tend-task-type', taskType ?? '');
        if (taskType) {
          const pill = createSpanIn(doc);
          pill.className = 'ot-type-pill';
          pill.textContent = taskType;
          pill.title = taskType;
          td.appendChild(pill);
        } else {
          td.classList.add('ot-type-empty');
          td.textContent = '—';
        }
        break;
      }
      case 'quad': {
        td.setAttribute('data-cell', 'priority');
        td.classList.add('ot-quadcell');
        if (task.quadrant) {
          const pill = createElIn(doc, 'button');
          pill.type = 'button';
          const lower = task.quadrant.toLowerCase();
          pill.className = `ot-pill ot-quad-pill ${lower}`;
          pill.setAttribute('data-quadrant', task.quadrant);
          pill.textContent = quadrantLabel(task.quadrant);
          td.appendChild(pill);
        } else {
          td.classList.add('ot-empty-value');
          td.textContent = '—';
        }
        break;
      }
      case 'status': {
        td.setAttribute('data-cell', 'status');
        td.classList.add('ot-statuscell');
        const pill = createElIn(doc, 'button');
        pill.type = 'button';
        pill.className = `ot-pill ot-status-pill ${done ? 'is-done' : 'is-open'}`;
        pill.setAttribute('data-status', done ? 'done' : 'open');
        pill.textContent = done ? t('table.status.done') : t('table.status.open');
        td.appendChild(pill);
        break;
      }
      case 'project': {
        td.setAttribute('data-cell', 'project');
        td.classList.add('ot-projcell');
        const labelText = projectLabel(task.projectId, env.names);
        if (labelText) {
          const projectEl = createSpanIn(doc);
          projectEl.className = 'ot-project';
          projectEl.textContent = labelText;
          projectEl.title = labelText;
          projectEl.style.setProperty('--ot-project-dot', projectColorVar(labelText));
          td.appendChild(projectEl);
        } else {
          td.classList.add('ot-empty-value');
          td.textContent = '—';
        }
        break;
      }
      case 'sub': {
        td.classList.add('ot-subcell');
        const progress = env.subtaskProgress.get(task.id);
        if (progress) {
          const wrap = createSpanIn(doc);
          wrap.className = 'ot-sub';
          wrap.textContent = `${progress.done}/${progress.total}`;
          const bar = createElIn(doc, 'i');
          bar.className = 'ot-sub-bar';
          const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
          bar.style.setProperty('--ot-sub-pct', `${pct}%`);
          wrap.appendChild(bar);
          td.setAttribute('data-done', String(progress.done));
          td.setAttribute('data-total', String(progress.total));
          td.appendChild(wrap);
        } else {
          td.classList.add('ot-empty-value');
          td.textContent = '—';
        }
        break;
      }
      case 'est': {
        td.setAttribute('data-cell', 'estimate');
        const text = formatEstimate(task.estimatedMinutes);
        const value = createSpanIn(doc);
        value.className = 'ot-est-value';
        value.textContent = text || '—';
        value.title = text;
        td.appendChild(value);
        break;
      }
      case 'sched': {
        td.setAttribute('data-cell', 'scheduled');
        const date = createSpanIn(doc);
        date.className = 'ot-date';
        const short = formatShortDate(task.scheduledDate);
        date.textContent = short || '—';
        td.appendChild(date);
        break;
      }
      case 'due': {
        td.setAttribute('data-cell', 'due');
        const date = createSpanIn(doc);
        date.className = `ot-date${done ? ' done' : overdue ? ' overdue' : isTaskDueToday(task, env.today) ? ' today' : ''}`;
        const short = formatShortDate(task.dueDate);
        date.textContent = short || '—';
        td.appendChild(date);
        if (done) {
          const tag = createSpanIn(doc);
          tag.className = 'ot-dtag done';
          tag.textContent = t('table.dateTag.done');
          td.appendChild(tag);
        } else if (overdue) {
          const tag = createSpanIn(doc);
          tag.className = 'ot-dtag overdue';
          tag.textContent = t('table.dateTag.overdue');
          td.appendChild(tag);
        } else if (isTaskDueToday(task, env.today)) {
          const tag = createSpanIn(doc);
          tag.className = 'ot-dtag today';
          tag.textContent = t('table.dateTag.today');
          td.appendChild(tag);
        }
        break;
      }
      case 'note': {
        td.setAttribute('data-cell', 'linked');
        const text = createSpanIn(doc);
        text.className = 'ot-note-name';
        text.textContent = task.linkedNote || '—';
        text.title = task.linkedNote || t('table.noLinked');
        td.appendChild(text);
        if (task.linkedNote) {
          const edit = createElIn(doc, 'button');
          edit.type = 'button';
          edit.className = 'ot-note-edit';
          edit.setAttribute('data-action', 'note-edit');
          edit.setAttribute('data-tend-pick-linked', task.id);
          edit.setAttribute('aria-label', t('editor.linkedNote'));
          edit.setAttribute('title', t('editor.linkedNote'));
          edit.textContent = t('common.edit');
          td.appendChild(edit);
        }
        break;
      }
      case 'desc': {
        td.setAttribute('data-cell', 'desc');
        const text = createSpanIn(doc);
        text.className = 'ot-desc-text';
        text.textContent = task.description || '—';
        text.title = task.description || t('table.noDesc');
        td.appendChild(text);
        break;
      }
      case 'doneAt': {
        td.classList.add('ot-doneatcell');
        const text = createSpanIn(doc);
        text.className = 'ot-date ot-completed';
        text.textContent = formatShortDate(task.completedAt) || '—';
        td.appendChild(text);
        break;
      }
      default:
        break;
    }
  }

  function renderRowEnv(task: Task, rowNumber?: number): RowRenderEnv {
    return {
      today: renderedToday,
      names: renderedProjectNames,
      colorSkin: renderedColorSkin,
      subtaskProgress: renderedSubtaskProgress,
      selected: state.selectedIds.has(task.id),
      rowNumber,
    };
  }

  function selectedColumnsForFields(changedFields: readonly string[]): ColumnKey[] {
    const columns = new Set<ColumnKey>();
    const add = (...keys: ColumnKey[]): void => {
      for (const key of keys) if (isColumnVisible(key)) columns.add(key);
    };
    for (const field of changedFields) {
      switch (field) {
        case 'title':
          add('id', 'done', 'task');
          break;
        case 'status':
          add('done', 'status', 'due', 'doneAt');
          break;
        case 'completedAt':
          add('doneAt');
          break;
        case 'quadrant':
          add('quad');
          break;
        case 'projectId':
          add('project');
          break;
        case 'taskType':
          add('type');
          break;
        case 'scheduledDate':
          add('sched');
          break;
        case 'dueDate':
          add('due');
          break;
        case 'estimatedMinutes':
          add('est');
          break;
        case 'description':
          add('desc');
          break;
        case 'linkedNote':
          add('note');
          break;
        case 'taskColor':
        case 'taskIcon':
          add('task');
          break;
        default:
          for (const column of visibleColumns()) columns.add(column.key);
          break;
      }
    }
    return [...columns];
  }

  function updateGroupSubtotalForRow(row: HTMLTableRowElement, task: Task): void {
    if (state.groupBy === 'none') return;
    let sibling: Element | null = row.previousElementSibling;
    while (sibling && !sibling.classList.contains('ot-group')) sibling = sibling.previousElementSibling;
    if (!sibling) return;
    const key = sibling.getAttribute('data-group-key') ?? '';
    const groups = currentTableGroups();
    const group = groups.find((item) => item.key === key);
    if (!group) return;
    const count = group.tasks.length;
    const minutes = group.tasks.reduce(
      (sum, item) => sum + (item.estimatedMinutes ?? 0),
      0,
    );
    const countEl = sibling.querySelector<HTMLElement>('.gcount');
    if (countEl) countEl.textContent = t('table.groupCount', { count });
    const subtotalEl = sibling.querySelector<HTMLElement>('.gsubtotal');
    if (subtotalEl) {
      subtotalEl.textContent = t('table.group.subtotal', {
        count,
        hours: formatTotalHours(minutes),
      });
    }
    void task;
  }

  function patchRowInPlace(
    prevTask: Task,
    nextTask: Task,
    changedFields: readonly string[],
  ): void {
    const row = rowElements.get(nextTask.id);
    if (!row || row.parentElement !== tbody) return;
    row.classList.toggle('ot-done', nextTask.status === 'done');
    const rowNumber = Number(row.getAttribute('data-row-number') || 0) || undefined;
    const env = renderRowEnv(nextTask, rowNumber);
    for (const key of selectedColumnsForFields(changedFields)) {
      const column = COLUMN_BY_KEY.get(key);
      if (!column) continue;
      const td = row.querySelector<HTMLTableCellElement>(`td[data-col="${key}"]`);
      if (!td) continue;
      fillTaskCell(td, column, nextTask, env);
    }
    if (changedFields.includes('estimatedMinutes')) {
      updateGroupSubtotalForRow(row, nextTask);
    }
    void prevTask;
  }

  function chipCounts(today: string): Record<TableFilter, number> {
    const searchBase = filterTableTasks(state.tasks, {
      filter: 'all',
      query: state.query,
      today,
      projects: state.projects,
    });
    return computeTableFilterCounts(searchBase, today);
  }

  function renderChips(today: string): void {
    chipsWrap.textContent = '';
    const counts = chipCounts(today);
    for (const filter of TABLE_QUICK_FILTERS) {
      const chip = createElIn(doc, 'button');
      chip.type = 'button';
      chip.className = `ot-chip ot-filter-chip${state.filter === filter ? ' is-active' : ''}`;
      chip.setAttribute('data-tend-table-chip', filter);
      chip.setAttribute('aria-pressed', state.filter === filter ? 'true' : 'false');
      const label = createSpanIn(doc);
      label.textContent = t(`table.filter.${filter}`);
      const count = createElIn(doc, 'b');
      count.textContent = String(counts[filter] ?? 0);
      chip.append(label, count);
      chipsWrap.appendChild(chip);
    }
  }

  function updateChipCounts(today: string): void {
    const chips = chipsWrap.querySelectorAll<HTMLElement>('[data-tend-table-chip]');
    if (chips.length === 0) {
      renderChips(today);
      return;
    }
    const counts = chipCounts(today);
    for (const chip of chips) {
      const filter = chip.getAttribute('data-tend-table-chip') as TableFilter | null;
      if (!filter) continue;
      const count = chip.querySelector('b');
      if (count) count.textContent = String(counts[filter] ?? 0);
    }
  }

  function updateSummaryStats(): void {
    const total = state.tasks.length;
    const doneCount = state.tasks.filter((task) => task.status === 'done').length;
    const openCount = total - doneCount;
    const totalMinutes = state.tasks.reduce(
      (sum, task) => sum + (task.estimatedMinutes ?? 0),
      0,
    );
    const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    const totalHours = formatTotalHours(totalMinutes);
    const totalRows = lastFilteredRowCount;

    statsPill.textContent = t('table.header.stats', {
      total,
      done: doneCount,
      hours: totalHours,
    });
    footCount.textContent = t('table.footCount', { count: totalRows });
    footShowing.textContent = t('table.summary.showing', { shown: totalRows, total });
    footRate.textContent = t('table.summary.rate', { pct });
    footBreakdown.textContent = t('table.summary.breakdown', {
      done: doneCount,
      open: openCount,
    });
    footEst.textContent = t('table.summary.totalEst', { hours: totalHours });
    footFrozen.textContent = t('table.summary.frozen');
    searchInput.placeholder = t('table.searchPlaceholder', { count: state.tasks.length });
    updateSearchUIOutside();
  }

  function updateInPlaceSummaries(): void {
    updateChipCounts(state.today);
    updateSummaryStats();
  }

  function errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'string') return error;
    if (typeof error === 'number' || typeof error === 'boolean') return String(error);
    return '';
  }

  function taskFieldValue(task: Task, key: string): unknown {
    return (task as unknown as Record<string, unknown>)[key];
  }

  function changedFieldsBetween(prevTask: Task, nextTask: Task): string[] {
    const keys = new Set<string>([
      ...Object.keys(prevTask),
      ...Object.keys(nextTask),
    ]);
    const changed: string[] = [];
    for (const key of keys) {
      if (key === 'raw' || key === 'updatedAt') continue;
      const before = taskFieldValue(prevTask, key);
      const after = taskFieldValue(nextTask, key);
      if (Array.isArray(before) && Array.isArray(after)) {
        if (
          before.length !== after.length ||
          before.some((value, index) => !Object.is(value, after[index]))
        ) {
          changed.push(key);
        }
        continue;
      }
      if (!Object.is(before, after)) changed.push(key);
    }
    return changed;
  }

  function applyTaskChanges(base: Task, changes: Partial<Task>): Task {
    const next = { ...base } as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined || value === null) delete next[key];
      else next[key] = value;
    }
    return next as unknown as Task;
  }

  function buildOptimisticTask(
    prevTask: Task,
    patch: TaskCellPatch,
  ): { next: Task; changes: Partial<Task> } {
    const changes: Partial<Task> = {};
    const merged: Record<string, unknown> = { ...prevTask };
    const setField = (key: string, value: unknown): void => {
      const normalized = value === null ? undefined : value;
      if (normalized === undefined) {
        if (Object.prototype.hasOwnProperty.call(merged, key)) {
          delete merged[key];
          (changes as Record<string, unknown>)[key] = undefined;
        }
        return;
      }
      if (Object.is(merged[key], normalized)) return;
      merged[key] = normalized;
      (changes as Record<string, unknown>)[key] = normalized;
    };

    const patchRecord = patch as unknown as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(patchRecord, 'status')) {
      const status = patchRecord.status as Task['status'];
      if (status === 'done' || status === 'open') {
        setField('status', status);
        if (
          !Object.prototype.hasOwnProperty.call(patchRecord, 'completedAt') ||
          patchRecord.completedAt === undefined
        ) {
          if (status === 'done' && prevTask.status !== 'done') {
            setField('completedAt', state.today);
          } else if (status === 'open') {
            setField('completedAt', undefined);
          }
        }
      }
    }
    for (const [key, value] of Object.entries(patchRecord)) {
      if (key === 'status') continue;
      if (key === 'completedAt') {
        if (value !== undefined) setField(key, value);
        continue;
      }
      if (value === undefined) continue;
      setField(key, value);
    }
    return { next: merged as unknown as Task, changes };
  }

  function taskChangeAffectsStructure(
    prevTask: Task,
    nextTask: Task,
    changedFields: readonly string[],
  ): boolean {
    if (changedFields.length === 0) return false;

    if (state.groupBy === 'quadrant' && changedFields.includes('quadrant')) return true;
    if (state.groupBy === 'project' && changedFields.includes('projectId')) return true;
    if (state.groupBy === 'status' && changedFields.includes('status')) return true;

    if (state.sort !== 'source') {
      // 所有排序的稳定兜底都是 dueDate → title，改这两项也可能改变顺序。
      if (changedFields.includes('title') || changedFields.includes('dueDate')) return true;
      const sortFields: Record<Exclude<TableSort, 'source'>, readonly string[]> = {
        id: ['id'],
        done: ['status'],
        title: ['title'],
        type: ['taskType'],
        quadrant: ['quadrant'],
        status: ['status'],
        project: ['projectId'],
        sub: ['status'],
        est: ['estimatedMinutes'],
        sched: ['scheduledDate'],
        due: ['dueDate'],
        note: ['linkedNote'],
        desc: ['description'],
        doneAt: ['completedAt'],
      };
      const fields = sortFields[state.sort] ?? [];
      if (fields.some((field) => changedFields.includes(field))) return true;
    }

    const today = todayOf(ctx.clock.now());
    const queryOptions = {
      filter: state.filter,
      query: state.query,
      today,
      projects: state.projects,
    };
    const matchedBefore = filterTableTasks([prevTask], queryOptions).length > 0;
    const matchedAfter = filterTableTasks([nextTask], queryOptions).length > 0;
    if (matchedBefore !== matchedAfter) return true;
    return false;
  }

  function replaceTaskInState(next: Task): void {
    let index = state.tasks.findIndex((task) => task.id === next.id);
    if (index < 0) index = -1;
    if (index >= 0) {
      const copy = [...state.tasks];
      copy[index] = next;
      state.tasks = copy;
    }
    taskById.set(next.id, next);
  }

  function tasksListsEquivalent(a: readonly Task[], b: readonly Task[]): boolean {
    if (a.length !== b.length) return false;
    const byId = new Map<string, Task>();
    for (const task of b) byId.set(task.id, task);
    for (const task of a) {
      const other = byId.get(task.id);
      if (!other) return false;
      if (changedFieldsBetween(task, other).length > 0) return false;
    }
    return true;
  }

  function overlayOptimisticTasks(baseTasks: readonly Task[]): Task[] {
    if (pendingEdits.size === 0) return [...baseTasks];
    const result: Task[] = [];
    for (const task of baseTasks) {
      const records = pendingEdits.get(task.id);
      if (!records || records.length === 0) {
        result.push(task);
        continue;
      }
      let next = task;
      for (const record of records) next = applyTaskChanges(next, record.changes);
      result.push(next);
    }
    return result;
  }

  function removePendingEdit(record: OptimisticEdit): void {
    const list = pendingEdits.get(record.id);
    if (!list) return;
    const index = list.findIndex((item) => item.seq === record.seq);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) pendingEdits.delete(record.id);
  }

  function rollbackOptimisticEdit(record: OptimisticEdit): void {
    const list = pendingEdits.get(record.id) ?? [];
    const remaining = list.filter((item) => item.seq !== record.seq);
    if (remaining.length > 0) pendingEdits.set(record.id, remaining);
    else pendingEdits.delete(record.id);

    const current = taskById.get(record.id);
    if (!current) return;

    let base: Task;
    const firstRemaining = remaining[0];
    if (firstRemaining && firstRemaining.seq < record.seq) {
      base = firstRemaining.prevTask;
    } else {
      base = record.prevTask;
    }
    let rolledBack = { ...base };
    for (const item of remaining) {
      item.prevTask = rolledBack;
      rolledBack = applyTaskChanges(rolledBack, item.changes);
    }

    optimisticRev += 1;
    replaceTaskInState(rolledBack);
    const changed = changedFieldsBetween(current, rolledBack);
    const structural = taskChangeAffectsStructure(current, rolledBack, changed);
    if (structural) {
      renderTable();
    } else {
      patchRowInPlace(current, rolledBack, changed);
      updateInPlaceSummaries();
    }
  }

  function commitCellMutation(
    task: Task,
    patch: TaskCellPatch,
    options: { successToast?: string; failureKey?: MessageKey } = {},
  ): void {
    const current = taskById.get(task.id) ?? task;
    const { next, changes } = buildOptimisticTask(current, patch);
    const changedFields = Object.keys(changes);
    if (changedFields.length === 0) return;

    const record: OptimisticEdit = {
      id: current.id,
      seq: ++optimisticSeq,
      prevTask: current,
      nextTask: next,
      changes,
    };
    const list = pendingEdits.get(current.id);
    if (list) list.push(record);
    else pendingEdits.set(current.id, [record]);

    optimisticRev += 1;
    optimisticSyncPending = true;
    replaceTaskInState(next);

    const structural = taskChangeAffectsStructure(current, next, changedFields);
    if (structural) {
      renderTable();
    } else {
      patchRowInPlace(current, next, changedFields);
      updateInPlaceSummaries();
    }

    void (async () => {
      try {
        const updated = await ctx.plugin.repository.updateTask(
          current.id,
          patch as Partial<Task>,
          current.raw,
        );
        removePendingEdit(record);
        if (updated && typeof updated === 'object' && !pendingEdits.has(current.id)) {
          const latest = taskById.get(current.id);
          if (latest && changedFieldsBetween(latest, updated).length === 0) {
            replaceTaskInState(updated);
          }
        }
        if (options.successToast) ctx.toast.show(options.successToast);
      } catch (error) {
        removePendingEdit(record);
        rollbackOptimisticEdit(record);
        ctx.toast.show(
          t(options.failureKey ?? 'editor.saveFailed', {
            error: errorMessage(error),
          }),
        );
      }
    })();
  }

  function renderHeader(columns: readonly TableColumnDef[]): void {
    colgroup.textContent = '';
    thead.textContent = '';
    selectAllCheckbox = null;
    const headRow = createElIn(doc, 'tr');
    let totalWidth = 0;
    for (const column of columns) {
      totalWidth += column.width;
      const col = createElIn(doc, 'col');
      col.style.width = `${column.width}px`;
      colgroup.appendChild(col);

      const th = createElIn(doc, 'th');
      const stickyClass = column.sticky ? ` col-sticky col-sticky-${column.sticky}` : '';
      th.className = `ot-th ot-th-${column.key}${stickyClass}`;
      th.setAttribute('data-col', column.key);
      th.setAttribute('data-tend-col', column.key);
      th.setAttribute('data-sort-col', column.key);
      const active = state.sort === column.sortKey;
      th.classList.toggle('is-sort', active);
      th.setAttribute(
        'aria-sort',
        active ? (state.sortDir === 1 ? 'ascending' : 'descending') : 'none',
      );
      const inner = createSpanIn(doc);
      inner.className = 'ot-th-inner';
      if (column.key === 'id') {
        const selectAll = createElIn(doc, 'input');
        selectAll.type = 'checkbox';
        selectAll.className = 'ot-sel-check ot-select-all';
        selectAll.setAttribute('data-tend-table-select-all', '');
        selectAll.setAttribute('aria-label', t('table.selectAll'));
        selectAllCheckbox = selectAll;
        selectAll.addEventListener('change', () => {
          const checked = selectAll.checked;
          if (checked) {
            for (const id of currentTaskIds) state.selectedIds.add(id);
          } else {
            for (const id of currentTaskIds) state.selectedIds.delete(id);
          }
          syncSelectionUI();
        });
        inner.appendChild(selectAll);
      }
      const label = createSpanIn(doc);
      label.className = 'ot-th-label';
      label.textContent = t(column.labelKey);
      inner.appendChild(label);
      const sortMark = createSpanIn(doc);
      sortMark.className = 'ot-sort-mark';
      sortMark.textContent = active ? (state.sortDir === 1 ? '▲' : '▼') : '';
      inner.appendChild(sortMark);
      th.appendChild(inner);
      th.addEventListener('click', (event) => {
        const target = event.target as Element | null;
        if (target?.closest('input')) return;
        handleSort(column.key);
      });
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.style.width = `${totalWidth}px`;
    updateSelectAllState();
  }

  function handleSort(colKey: ColumnKey): void {
    const def = COLUMN_BY_KEY.get(colKey);
    if (!def) return;
    cancelSearchDebounce();
    closeToolMenu();
    state.preset = 'custom';
    if (state.sort === def.sortKey) {
      state.sortDir = state.sortDir === 1 ? -1 : 1;
    } else {
      state.sort = def.sortKey;
      state.sortDir = 1;
    }
    tableRowLimit = INITIAL_TABLE_ROWS;
    renderTable();
  }

  function renderTable(taskVersion?: number, sliceFirstScreen = false): void {
    if (state.disposed) return;
    cancelTableSlice();
    const renderGeneration = tableRenderGeneration;
    closeCellMenu();
    closeCellEditor();
    const today = todayOf(ctx.clock.now());
    state.today = today;
    renderedToday = today;
    const names = projectNameMap(state.projects);
    renderedProjectNames = names;
    const colorSkin = currentTaskColorSkin(doc);
    renderedColorSkin = colorSkin;
    const version = renderedVersion(taskVersion);
    const cache = modelCache();
    const subtaskProgress = cache.subtaskProgress(state.tasks, version, optimisticRev);
    renderedSubtaskProgress = subtaskProgress;
    rebuildTaskById();
    const groups = cache.tableGroups(
      state.tasks,
      {
        filter: state.filter,
        groupBy: state.groupBy,
        sort: state.sort,
        sortDir: state.sortDir,
        query: state.query,
        today,
        projects: state.projects,
        subtasks: subtaskProgress,
      },
      version,
      optimisticRev,
    );
    const columns = visibleColumns();
    const totalRows = groups.reduce((sum, group) => sum + group.tasks.length, 0);
    const visibleTotalRows = groups.reduce(
      (sum, group) =>
        sum + (state.groupBy !== 'none' && state.collapsed.has(group.key) ? 0 : group.tasks.length),
      0,
    );
    currentTaskIds = [];
    for (const group of groups) {
      for (const task of group.tasks) currentTaskIds.push(task.id);
    }
    // 筛选 / 搜索后只保留仍在当前列表里的选中项。
    for (const id of [...state.selectedIds]) {
      if (!currentTaskIds.includes(id)) state.selectedIds.delete(id);
    }
    lastTotalRows = visibleTotalRows;
    lastFilteredRowCount = totalRows;
    if (tableRowLimit < INITIAL_TABLE_ROWS) tableRowLimit = INITIAL_TABLE_ROWS;
    const visibleRowLimit = tableRowLimit;

    renderChips(today);
    renderHeader(columns);
    tbody.textContent = '';
    focusedElement = null;
    rowElements.clear();
    const buildRowEnvBase = {
      today,
      names,
      colorSkin,
      subtaskProgress,
    };
    const buildRow = (task: Task, rowNumber: number): HTMLTableRowElement => {
      const done = task.status === 'done';
      const selected = state.selectedIds.has(task.id);
      const tr = createElIn(doc, 'tr');
      tr.className = `ot-row${done ? ' ot-done' : ''}${selected ? ' selected is-selected' : ''}`;
      tr.setAttribute('data-tend-task', task.id);
      tr.setAttribute('data-id', task.id);
      tr.setAttribute('data-row-number', String(rowNumber));
      const env: RowRenderEnv = { ...buildRowEnvBase, selected, rowNumber };
      for (const column of columns) {
        const td = createElIn(doc, 'td');
        const sticky = column.sticky ? ` col-sticky col-sticky-${column.sticky}` : '';
        td.className = `ot-td ot-td-${column.key}${sticky}`;
        td.setAttribute('data-col', column.key);
        td.setAttribute('data-tend-col', column.key);
        if (POPOVER_COLUMNS.has(column.key)) {
          td.setAttribute('role', 'button');
          td.setAttribute('aria-haspopup', 'listbox');
          td.tabIndex = 0;
        }
        if (focusedCell && focusedCell.taskId === task.id && focusedCell.col === column.key) {
          td.classList.add('is-focused');
          td.setAttribute('data-tend-cell-focused', 'true');
          td.tabIndex = -1;
          focusedElement = td;
        }
        fillTaskCell(td, column, task, env);
        tr.appendChild(td);
      }
      rowElements.set(task.id, tr);
      return tr;
    };

    const buildGroupRow = (group: { key: string; label: string; tasks: Task[] }): HTMLTableRowElement => {
      const collapsed = state.collapsed.has(group.key);
      const groupTr = createElIn(doc, 'tr');
      groupTr.className = `ot-group${collapsed ? ' collapsed' : ''}`;
      groupTr.setAttribute('data-group-key', group.key);
      groupTr.setAttribute('data-group', group.key);
      groupTr.setAttribute('data-tend-group', group.key);
      const groupTd = createElIn(doc, 'td');
      groupTd.colSpan = columns.length;
      const headEl = createDivIn(doc);
      headEl.className = 'ot-group-head';
      const chev = createSpanIn(doc);
      chev.className = 'chev';
      chev.textContent = '▾';
      const name = createSpanIn(doc);
      name.className = 'gname';
      name.textContent = group.label;
      const count = createSpanIn(doc);
      count.className = 'gcount';
      count.textContent = t('table.groupCount', { count: group.tasks.length });
      const subtotal = createSpanIn(doc);
      subtotal.className = 'gsubtotal';
      const groupMinutes = group.tasks.reduce((sum, task) => sum + (task.estimatedMinutes ?? 0), 0);
      subtotal.textContent = t('table.group.subtotal', {
        count: group.tasks.length,
        hours: formatTotalHours(groupMinutes),
      });
      headEl.append(chev, name, count, subtotal);
      groupTd.appendChild(headEl);
      groupTr.appendChild(groupTd);
      return groupTr;
    };

    type RowEntry =
      | { kind: 'group'; group: { key: string; label: string; tasks: Task[] } }
      | { kind: 'task'; task: Task; rowNumber: number };
    const entries: RowEntry[] = [];
    let plannedRowNumber = 0;
    for (const group of groups) {
      if (state.groupBy !== 'none') {
        const collapsed = state.collapsed.has(group.key);
        entries.push({ kind: 'group', group });
        if (collapsed) continue;
      }
      for (const task of group.tasks) {
        if (plannedRowNumber >= visibleRowLimit) break;
        plannedRowNumber += 1;
        entries.push({ kind: 'task', task, rowNumber: plannedRowNumber });
      }
    }

    const buildTailRows = (): HTMLElement[] => {
      const tail: HTMLElement[] = [];
      if (totalRows === 0) {
        const emptyTr = createElIn(doc, 'tr');
        const emptyTd = createElIn(doc, 'td');
        emptyTd.colSpan = columns.length;
        emptyTd.className = 'ot-empty';
        emptyTd.textContent = t('table.empty');
        emptyTr.appendChild(emptyTd);
        tail.push(emptyTr);
      } else if (plannedRowNumber < visibleTotalRows) {
        const remaining = visibleTotalRows - plannedRowNumber;
        const moreTr = createElIn(doc, 'tr');
        moreTr.className = 'ot-load-more-row';
        const moreTd = createElIn(doc, 'td');
        moreTd.colSpan = columns.length;
        const moreButton = createElIn(doc, 'button');
        moreButton.type = 'button';
        moreButton.className = 'ot-load-more';
        moreButton.setAttribute('data-tend-table-load-more', '');
        moreButton.textContent = t('table.loadMore', { count: remaining });
        moreTd.appendChild(moreButton);
        moreTr.appendChild(moreTd);
        tail.push(moreTr);
      }
      return tail;
    };

    const buildEntry = (entry: RowEntry): HTMLTableRowElement =>
      entry.kind === 'group' ? buildGroupRow(entry.group) : buildRow(entry.task, entry.rowNumber);

    const applyPendingFocus = (): void => {
      if (!focusedCell || focusedElement) return;
      const cell = findCellElement(focusedCell.taskId, focusedCell.col);
      if (cell) {
        focusedElement = cell;
        cell.classList.add('is-focused');
        cell.setAttribute('data-tend-cell-focused', 'true');
        cell.tabIndex = -1;
      } else {
        focusedCell = null;
      }
    };

    const shouldSlice =
      sliceFirstScreen &&
      !pendingTaskLocate &&
      !focusedCell &&
      plannedRowNumber > TABLE_FIRST_SCREEN_ROWS;
    if (!shouldSlice) {
      const fragment = doc.createDocumentFragment();
      for (const entry of entries) fragment.appendChild(buildEntry(entry));
      for (const tailRow of buildTailRows()) fragment.appendChild(tailRow);
      // 一次性插入 DocumentFragment，避免逐行触发 DOM mutation / reflow。
      tbody.appendChild(fragment);
      applyPendingFocus();
    } else {
      const firstSlice = doc.createDocumentFragment();
      for (let index = 0; index < TABLE_FIRST_SCREEN_ROWS; index += 1) {
        const entry = entries[index];
        if (!entry) break;
        firstSlice.appendChild(buildEntry(entry));
      }
      tbody.appendChild(firstSlice);
      tableSliceTimer = window.setTimeout(() => {
        tableSliceTimer = null;
        if (state.disposed || renderGeneration !== tableRenderGeneration) return;
        const rest = doc.createDocumentFragment();
        for (let index = TABLE_FIRST_SCREEN_ROWS; index < entries.length; index += 1) {
          const entry = entries[index];
          if (!entry) continue;
          rest.appendChild(buildEntry(entry));
        }
        for (const tailRow of buildTailRows()) rest.appendChild(tailRow);
        tbody.appendChild(rest);
        applyPendingFocus();
      }, 0);
    }

    lastFilteredRowCount = totalRows;
    updateSummaryStats();
    updateToolbarLabels();
    updateSelectAllState();
    updateBatchBar();
    // 记录本帧签名：首次打开后紧跟的 refresh 数据未变时跳过重复重建（T1）。
    lastRenderSignature = renderSignature(taskVersion);
  }

  // ---- Dashboard 双击定位任务 ----
  function locatePendingTableTask(): void {
    if (!pendingTaskLocate) return;
    const id = pendingTaskLocate;
    const findRow = (): HTMLElement | undefined =>
      [...tbody.querySelectorAll<HTMLElement>('tr[data-tend-task]')].find(
        (item) => item.getAttribute('data-tend-task') === id,
      );
    let row = findRow();
    if (!row) {
      const today = todayOf(ctx.clock.now());
      const groups = currentTableGroups(today);
      let index = -1;
      let collapsedGroup: string | null = null;
      let cursor = 0;
      for (const group of groups) {
        if (
          state.groupBy !== 'none' &&
          state.collapsed.has(group.key) &&
          group.tasks.some((task) => task.id === id)
        ) {
          collapsedGroup = group.key;
          break;
        }
        for (const task of group.tasks) {
          if (task.id === id) {
            index = cursor;
            break;
          }
          cursor += 1;
        }
        if (index >= 0) break;
      }
      if (collapsedGroup) {
        state.collapsed.delete(collapsedGroup);
        renderTable();
        row = findRow();
      } else if (index >= 0 && index >= tableRowLimit) {
        // 自动展开到包含目标任务的批次，并刷新表格后再滚动高亮定位。
        tableRowLimit = Math.ceil((index + 1) / TABLE_ROW_BATCH) * TABLE_ROW_BATCH;
        renderTable();
        row = findRow();
      }
    }
    if (!row) {
      pendingTaskLocate = null;
      return;
    }
    pendingTaskLocate = null;
    row.scrollIntoView?.({ block: 'center' });
    row.classList.add('tend-table-row-located', 'tend-task-located');
    if (tableLocateTimer !== null) window.clearTimeout(tableLocateTimer);
    tableLocateTimer = window.setTimeout(() => {
      tableLocateTimer = null;
      row.classList.remove('tend-table-row-located', 'tend-task-located');
    }, 2000);
  }

  // ---- 数据加载 ----
  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    if (typeof repository?.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    const captured = captureTaskSnapshot();
    const taskVersion = captured.version;
    const tasksPromise = captured.tasks
      ? Promise.resolve([...captured.tasks])
      : repository.listTasks();
    try {
      const [tasks, projects] = await Promise.all([
        tasksPromise,
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([] as Project[]),
      ]);
      if (state.disposed) return;
      const previousTasks = state.tasks;
      const displayTasks = overlayOptimisticTasks(tasks);
      const optimisticMatch =
        (optimisticSyncPending || pendingEdits.size > 0) &&
        tasksListsEquivalent(displayTasks, previousTasks);
      state.tasks = displayTasks;
      state.projects = projects;
      const signature = renderSignature(taskVersion);
      if (optimisticMatch) {
        if (signature !== null) lastRenderSignature = signature;
        rebuildTaskById();
      } else if (
        signature === null ||
        signature !== lastRenderSignature ||
        optimisticSyncPending
      ) {
        renderTable(taskVersion, true);
      } else {
        rebuildTaskById();
      }
      if (pendingEdits.size === 0) optimisticSyncPending = false;
      locatePendingTableTask();
    } catch (error) {
      ctx.toast.show(t('table.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  const unsubscribeRepository = subscribeRepositoryRefresh(
    ctx.plugin.repository,
    refresh,
  );

  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    const today = todayOf(now);
    if (today !== state.today) {
      state.today = today;
      renderTable();
    }
  });

  const unsubscribeSkin = ctx.onCssChange(() => {
    if (state.disposed) return;
    renderTable();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    cancelSearchDebounce();
    cancelTableSlice();
    if (tableLocateTimer !== null) {
      window.clearTimeout(tableLocateTimer);
      tableLocateTimer = null;
    }
    tbody.removeEventListener('click', onTbodyClick);
    tbody.removeEventListener('change', onTbodyChange);
    tbody.removeEventListener('keydown', onTbodyKeydown);
    tbody.removeEventListener('dblclick', onTbodyDblClick);
    left.removeEventListener('scroll', onTableScroll);
    closeToolMenu();
    closeCellMenu();
    closeCellEditor();
    pendingEdits.clear();
    popoverOverlay.remove();
    unsubscribeRepository();
    unsubscribeClock();
    unsubscribeSkin();
    root.remove();
  });

  // 初始骨架：有同步快照先画第一帧；冷启动显示加载态，等真实数据回来再填行。
  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const projectsSnapshot = peekProjects(ctx.plugin.repository);
  const initialCaptured = captureTaskSnapshot();
  if (initialCaptured.tasks) state.tasks = [...initialCaptured.tasks];
  else if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  renderTable(initialCaptured.version, true);
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};
