/**
 * 任务表视图（0.7）：按重画后的 Operon Table 布局展示 Tend 真实任务。
 *
 * 列顺序对齐 Operon 默认表：类型、icon、颜色、任务、笔记、优先级、状态、
 * 子任务进度、计划日、截止日；另保留 Tend 的描述、项目、预估时长、完成日期。
 * 所有任务都来自笔记里的 Markdown 行内任务，不伪造第二种类型；子任务进度由
 * Markdown 缩进实时统计。
 *
 * 勾选、状态切换、编辑与删除全部走既有 Repository 写回，不在界面里只改本地状态。
 */
import { t } from '../i18n';
import type { Project, Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import {
  buildTableGroups,
  computeSubtaskProgress,
  formatEstimate,
  isTaskDueToday,
  isTaskOverdue,
  projectLabel,
  projectNameMap,
  quadrantLabel,
  TABLE_FILTERS,
  TABLE_GROUPS,
  TABLE_PRESETS,
  type TableFilter,
  type TableGroupBy,
  type TableSort,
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

const TABLE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M9 14h12"/></svg>';

const CALENDAR_ICON =
  '<svg class="ot-ci" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/></svg>';

const NOTE_ICON =
  '<svg class="ot-ci" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h5"/></svg>';

const FLAG_ICON =
  '<svg class="ot-ci" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/></svg>';

/** 列内编辑器提交的补丁：允许 null 清除 token。 */
type TaskCellPatch = Partial<{ [K in keyof Task]: Task[K] | null }>;

export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    preset: 'default' as 'default' | 'all' | 'project' | 'custom',
    filter: 'all' as TableFilter,
    groupBy: 'none' as TableGroupBy,
    sort: 'source' as TableSort,
    query: '',
    collapsed: new Set<string>(),
    today: todayOf(ctx.clock.now()),
    disposed: false,
    loading: false,
    pendingReload: false,
  };

  const jump = takeTableJump();
  if (jump?.filter) {
    state.filter = jump.filter;
    state.preset = 'custom';
  }
  let pendingTaskLocate = jump?.taskId ?? null;
  let tableLocateTimer: number | null = null;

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

  const ot = createDivIn(doc);
  ot.className = 'ot';
  root.appendChild(ot);

  // ---- 工具栏 ----
  const head = createDivIn(doc);
  head.className = 'ot-head';

  const title = createDivIn(doc);
  title.className = 'ot-title';
  const titleIcon = createSpanIn(doc);
  setIcon(titleIcon, TABLE_ICON);
  const titleText = createSpanIn(doc);
  titleText.textContent = t('table.title');
  title.append(titleIcon, titleText);

  const presetWrap = createDivIn(doc);
  presetWrap.className = 'ot-preset-center';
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

  const tools = createDivIn(doc);
  tools.className = 'ot-tools';

  const filterSelect = createElIn(doc, 'select');
  filterSelect.className = 'ot-tool-select';
  filterSelect.setAttribute('data-tend-table-filter', '');
  filterSelect.setAttribute('aria-label', t('table.filter.aria'));
  for (const filter of TABLE_FILTERS) {
    const option = createElIn(doc, 'option');
    option.value = filter;
    option.textContent = t(`table.filter.${filter}`);
    filterSelect.appendChild(option);
  }
  filterSelect.value = state.filter;

  const groupSelect = createElIn(doc, 'select');
  groupSelect.className = 'ot-tool-select';
  groupSelect.setAttribute('data-tend-table-group', '');
  groupSelect.setAttribute('aria-label', t('table.group.aria'));
  for (const groupBy of TABLE_GROUPS) {
    const option = createElIn(doc, 'option');
    option.value = groupBy;
    option.textContent = t(`table.group.${groupBy}`);
    groupSelect.appendChild(option);
  }

  const search = createElIn(doc, 'label');
  search.className = 'ot-search';
  const searchGlyph = createSpanIn(doc);
  searchGlyph.className = 'ot-search-glyph';
  searchGlyph.textContent = '⌕';
  const searchInput = createElIn(doc, 'input');
  searchInput.type = 'search';
  searchInput.setAttribute('data-tend-table-search', '');
  searchInput.setAttribute('aria-label', t('table.searchAria'));
  search.append(searchGlyph, searchInput);

  tools.append(filterSelect, groupSelect, search);
  head.append(title, presetWrap, tools);
  ot.appendChild(head);

  // ---- 表体 ----
  const body = createDivIn(doc);
  body.className = 'ot-body';
  const left = createDivIn(doc);
  left.className = 'ot-left';
  const table = createElIn(doc, 'table');
  table.className = 'ot-table';
  const colgroup = createElIn(doc, 'colgroup');
  const widths = [40, 44, 92, 44, 86, 220, 64, 78, 190, 100, 84, 120, 84, 130, 190, 120, 104];
  for (const width of widths) {
    const col = createElIn(doc, 'col');
    col.style.width = `${width}px`;
    colgroup.appendChild(col);
  }
  const thead = createElIn(doc, 'thead');
  const headRow = createElIn(doc, 'tr');
  const headers: Array<{ key: string; label: string; center?: boolean; icon?: string }> = [
    { key: 'check', label: t('table.col.done'), center: true },
    { key: 'num', label: t('table.col.num'), center: true },
    { key: 'type', label: t('table.col.type'), center: true },
    { key: 'icon', label: t('table.col.icon'), center: true },
    { key: 'color', label: t('table.col.color'), center: true },
    { key: 'title', label: t('table.col.title') },
    { key: 'desc', label: t('table.col.desc'), center: true },
    { key: 'linked', label: t('table.col.linked'), center: true, icon: NOTE_ICON },
    { key: 'priority', label: t('table.col.priority'), icon: FLAG_ICON },
    { key: 'status', label: t('table.col.status'), icon: FLAG_ICON },
    { key: 'subtasks', label: t('table.col.subtasks'), center: true },
    { key: 'project', label: t('table.col.project') },
    { key: 'estimate', label: t('table.col.estimate') },
    { key: 'scheduled', label: t('table.col.scheduled'), icon: CALENDAR_ICON },
    { key: 'due', label: t('table.col.due'), icon: CALENDAR_ICON },
    { key: 'completed', label: t('table.col.completed') },
    { key: 'actions', label: t('table.col.actions') },
  ];
  for (const header of headers) {
    const th = createElIn(doc, 'th');
    if (header.center) th.className = 'c';
    th.setAttribute('data-tend-col', header.key);
    const inner = createSpanIn(doc);
    inner.className = 'h';
    if (header.icon) {
      const icon = createSpanIn(doc);
      setIcon(icon, header.icon);
      inner.appendChild(icon);
    }
    const label = createSpanIn(doc);
    label.textContent = header.label;
    inner.appendChild(label);
    th.appendChild(inner);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  const tbody = createElIn(doc, 'tbody');
  table.append(colgroup, thead, tbody);
  left.appendChild(table);
  body.appendChild(left);
  ot.appendChild(body);

  // ---- 底栏 ----
  const foot = createDivIn(doc);
  foot.className = 'ot-foot';
  const pill = createDivIn(doc);
  pill.className = 'pill';
  const footCount = createSpanIn(doc);
  footCount.className = 'ot-foot-count';
  pill.appendChild(footCount);
  foot.appendChild(pill);
  ot.appendChild(foot);

  // ---- 交互 ----
  presetSelect.addEventListener('change', () => {
    applyPreset(presetSelect.value as 'default' | 'all' | 'project');
  });
  filterSelect.addEventListener('change', () => {
    state.filter = filterSelect.value as TableFilter;
    state.preset = 'custom';
    renderTable();
  });
  groupSelect.addEventListener('change', () => {
    state.groupBy = groupSelect.value as TableGroupBy;
    state.collapsed.clear();
    renderTable();
  });
  searchInput.addEventListener('input', () => {
    state.query = searchInput.value;
    renderTable();
  });

  function applyPreset(id: 'default' | 'all' | 'project'): void {
    const preset = TABLE_PRESETS.find((item) => item.id === id) ?? TABLE_PRESETS[0];
    state.preset = preset.id;
    state.filter = preset.filter;
    state.groupBy = preset.groupBy;
    state.sort = preset.sort;
    state.query = '';
    state.collapsed.clear();
    presetSelect.value = preset.id;
    filterSelect.value = preset.filter;
    groupSelect.value = preset.groupBy;
    searchInput.value = '';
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
    body: HTMLElement,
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
    body.appendChild(actions);
  }

  function openCellEditor(
    task: Task,
    field: string,
    anchor: HTMLElement,
    build: (body: HTMLElement, close: () => void, save: (patch: TaskCellPatch) => void) => void,
  ): void {
    closeCellMenu();
    closeCellEditor();
    const editor = createDivIn(doc);
    editor.className = 'ot-cell-editor';
    editor.setAttribute('data-tend-cell-editor', field);
    editor.setAttribute('data-id', task.id);
    editor.setAttribute('role', 'dialog');
    editor.setAttribute('aria-label', t('common.edit'));
    const body = createDivIn(doc);
    body.className = 'ot-cell-editor-body';
    editor.appendChild(body);
    root.appendChild(editor);

    let closed = false;
    let saving = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('scroll', onScroll, true);
      doc.defaultView?.removeEventListener('scroll', onScroll, true);
      doc.defaultView?.removeEventListener('resize', onResize);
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
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (target instanceof Node && editor.contains(target)) return;
      close();
    };
    const onResize = (): void => {
      close();
    };
    const save = (patch: TaskCellPatch): void => {
      if (saving) return;
      saving = true;
      close();
      void ctx.plugin.repository
        .updateTask(task.id, patch as Partial<Task>, task.raw)
        .catch((error: Error) => {
          ctx.toast.show(t('editor.saveFailed', { error: error.message }));
        })
        .finally(() => {
          void refresh();
        });
    };

    activeCellEditor = { element: editor, close };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('scroll', onScroll, true);
    doc.defaultView?.addEventListener('scroll', onScroll, true);
    doc.defaultView?.addEventListener('resize', onResize);
    build(body, close, save);
    positionAnchoredPopover(doc, anchor, editor);
  }

  function openTitleEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'title', anchor, (body, close, save) => {
      const input = createElIn(doc, 'input');
      input.type = 'text';
      input.className = 'tend-input ot-cell-input';
      input.value = task.title;
      input.setAttribute('data-tend-field', 'title');
      input.setAttribute('aria-label', t('editor.title'));
      const error = createElIn(doc, 'small');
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
      addCellEditorActions(body, submit, close);
      input.focus();
      input.select?.();
    });
  }

  function openDescriptionEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'description', anchor, (body, close, save) => {
      const input = createElIn(doc, 'textarea');
      input.className = 'tend-input tend-textarea ot-cell-textarea';
      input.rows = 4;
      input.value = task.description ?? '';
      input.setAttribute('data-tend-field', 'description');
      input.setAttribute('aria-label', t('editor.description'));
      body.appendChild(input);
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
          submit();
        }
      });
      addCellEditorActions(body, submit, close);
      input.focus();
    });
  }

  function openEstimateEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'estimatedMinutes', anchor, (body, close, save) => {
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
      addCellEditorActions(body, submit, close);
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

  /**
   * 在单元格旁弹出轻量下拉列表（position: fixed，无全屏遮罩）。
   *
   * 点击已有选项立即写回并关闭；再点同一单元格、点外部、Esc、滚动 / 缩放
   * 或表格重绘时自动关闭。下方空间不足时由 positionAnchoredPopover 翻到上方，
   * 右边缘超出视口时仅做最小幅向内拉回。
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
          : t('editor.taskType'),
    );
    root.appendChild(menu);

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
    function onScroll(event: Event): void {
      const target = event.target;
      if (target instanceof Node && menu.contains(target)) return;
      close();
    }
    function onResize(): void {
      close();
    }
    function close(): void {
      if (closed) return;
      closed = true;
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      doc.removeEventListener('click', onDocClick, true);
      doc.removeEventListener('keydown', onDocKeyDown, true);
      doc.removeEventListener('scroll', onScroll, true);
      doc.defaultView?.removeEventListener('scroll', onScroll, true);
      doc.defaultView?.removeEventListener('resize', onResize);
      menu.remove();
      if (activeCellMenu?.element === menu) activeCellMenu = null;
    }
    const save = (patch: TaskCellPatch): void => {
      if (saving) return;
      saving = true;
      close();
      void ctx.plugin.repository
        .updateTask(task.id, patch as Partial<Task>, task.raw)
        .catch((error: Error) => {
          ctx.toast.show(t('editor.saveFailed', { error: error.message }));
        })
        .finally(() => {
          void refresh();
        });
    };

    activeCellMenu = { element: menu, anchor, close };
    doc.addEventListener('pointerdown', onDocPointerDown, true);
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    doc.addEventListener('scroll', onScroll, true);
    doc.defaultView?.addEventListener('scroll', onScroll, true);
    doc.defaultView?.addEventListener('resize', onResize);
    build(menu, close, save);
    positionAnchoredPopover(doc, anchor, menu);
  }

  function openQuadrantMenu(task: Task, anchor: HTMLElement): void {
    const current = task.quadrant ?? '';
    openCellDropdown(task, 'quadrant', anchor, (menu, close, save) => {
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

  function openProjectEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'projectId', anchor, (body, close, save) => {
      const select = createElIn(doc, 'select');
      select.className = 'tend-select ot-cell-select';
      select.setAttribute('data-tend-field', 'projectId');
      select.setAttribute('aria-label', t('editor.project'));
      select.appendChild(option(doc, '', t('editor.noProject')));
      const known = new Set<string>();
      for (const project of state.projects) {
        if (!project.slug || known.has(project.slug)) continue;
        known.add(project.slug);
        select.appendChild(option(doc, project.slug, project.name));
      }
      if (task.projectId && !known.has(task.projectId)) {
        known.add(task.projectId);
        select.appendChild(
          option(doc, task.projectId, t('editor.noProjectNote', { slug: task.projectId })),
        );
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
      addCellEditorActions(body, commit, close);
      select.focus();
    });
  }

  function openIconEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'taskIcon', anchor, (body, close, save) => {
      const picker = createTaskIconPicker(doc, task.taskIcon ?? null, (next) => {
        if (next === (task.taskIcon ?? null)) {
          close();
          return;
        }
        save({ taskIcon: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskIcon');
      body.appendChild(picker.element);
      addCellEditorActions(body, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  function openColorEditor(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'taskColor', anchor, (body, close, save) => {
      const picker = createTaskColorPicker(doc, task.taskColor ?? null, (next) => {
        if (next === (task.taskColor ?? null)) {
          close();
          return;
        }
        save({ taskColor: next });
      });
      picker.element.setAttribute('data-tend-field', 'taskColor');
      body.appendChild(picker.element);
      addCellEditorActions(body, close, close);
      picker.element.querySelector<HTMLButtonElement>('button')?.focus();
    });
  }

  function openDateColumnEditor(
    task: Task,
    field: 'scheduledDate' | 'dueDate',
    anchor: HTMLElement,
  ): void {
    const label = field === 'dueDate' ? t('editor.due') : t('editor.scheduled');
    openCellEditor(task, field, anchor, (body, close, save) => {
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
        const value = picker.getValue().trim();
        commit(value, /^\d{4}-\d{2}-\d{2}$/.test(value));
      });
      body.append(picker.element, error);
      addCellEditorActions(body, () => commit(picker.getValue(), false), close);
      picker.open();
      picker.input.focus();
    });
  }

  function openLinkedNotePicker(task: Task, anchor: HTMLElement): void {
    openCellEditor(task, 'linkedNote', anchor, (body, close, save) => {
      const notes = (ctx.plugin.listMarkdownFiles?.() ?? [])
        .map((path) => path)
        .filter((path) => /\.md$/i.test(path))
        .sort((a, b) => a.localeCompare(b));
      const targetOf = (path: string): string => path.replace(/\.md$/i, '');
      const basenameOf = (path: string): string => {
        const withoutExt = targetOf(path);
        return withoutExt.split('/').pop() ?? withoutExt;
      };
      const search = createElIn(doc, 'input');
      search.type = 'search';
      search.className = 'tend-input ot-cell-input';
      search.placeholder = t('editor.markdownNotes');
      search.setAttribute('data-tend-field', 'linkedNote-search');
      search.setAttribute('aria-label', t('editor.markdownNotes'));
      const list = createDivIn(doc);
      list.className = 'ot-cell-notes';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', t('editor.markdownNotes'));
      const renderNotes = (): void => {
        list.textContent = '';
        const needle = search.value.trim().toLowerCase();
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
      search.addEventListener('input', renderNotes);
      body.append(search, list);
      if (task.linkedNote) {
        const clear = createElIn(doc, 'button');
        clear.type = 'button';
        clear.className = 'ot-cell-editor-btn ot-cell-clear';
        clear.setAttribute('data-tend-clear-linked', '');
        clear.textContent = t('editor.clear');
        clear.addEventListener('click', () => save({ linkedNote: null }));
        body.appendChild(clear);
      }
      addCellEditorActions(body, close, close);
      renderNotes();
      search.focus();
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

  async function toggleTask(task: Task): Promise<void> {
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await ctx.plugin.repository.updateTask(task.id, { status: next }, task.raw);
      ctx.toast.show(next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'));
      await refresh();
    } catch (error) {
      ctx.toast.show(
        t(next === 'done' ? 'todo.toast.completeFailed' : 'todo.toast.restoreFailed', {
          error: (error as Error).message,
        }),
      );
      await refresh();
    }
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
      ctx.toast.show(
        t('todo.toast.deleteFailed', { error: (error as Error).message }),
      );
      await refresh();
    }
  }

  function renderTable(): void {
    if (state.disposed) return;
    closeCellMenu();
    closeCellEditor();
    const today = todayOf(ctx.clock.now());
    state.today = today;
    const names = projectNameMap(state.projects);
    const colorSkin = currentTaskColorSkin(doc);
    const subtaskProgress = computeSubtaskProgress(state.tasks);
    const groups = buildTableGroups(state.tasks, {
      filter: state.filter,
      groupBy: state.groupBy,
      sort: state.sort,
      query: state.query,
      today,
      projects: state.projects,
    });
    tbody.textContent = '';
    let rowNumber = 0;
    const appendRow = (task: Task): void => {
      rowNumber += 1;
      const done = task.status === 'done';
      const overdue = isTaskOverdue(task, today);
      const dueToday = isTaskDueToday(task, today);
      const tr = createElIn(doc, 'tr');
      tr.className = `ot-row${done ? ' ot-done' : ''}`;
      tr.setAttribute('data-tend-task', task.id);
      tr.setAttribute('data-id', task.id);

      // 完成勾选
      const checkTd = createElIn(doc, 'td');
      checkTd.className = 'c';
      const check = createElIn(doc, 'input');
      check.type = 'checkbox';
      check.className = 'ot-check';
      check.checked = done;
      check.setAttribute('data-check', task.id);
      check.setAttribute(
        'aria-label',
        done
          ? t('todo.aria.uncompleteTask', { title: task.title || t('todo.untitled') })
          : t('todo.aria.completeTask', { title: task.title || t('todo.untitled') }),
      );
      check.addEventListener('click', (event) => {
        event.stopPropagation();
        void toggleTask(task);
      });
      checkTd.appendChild(check);

      // 行号
      const numTd = createElIn(doc, 'td');
      numTd.className = 'c ot-num';
      numTd.textContent = String(rowNumber);

      // 类型：用户自定义标签（无默认值）；空时显示 —，点击弹出单元格旁下拉菜单。
      const typeTd = createElIn(doc, 'td');
      typeTd.className = 'c ot-type';
      typeTd.setAttribute('data-cell', 'type');
      typeTd.setAttribute('data-id', task.id);
      const taskType = sanitizeTaskType(task.taskType);
      typeTd.setAttribute('data-tend-task-type', taskType ?? '');
      typeTd.tabIndex = 0;
      typeTd.setAttribute('role', 'button');
      typeTd.setAttribute('aria-label', t('editor.taskType'));
      typeTd.title = taskType ?? t('editor.taskTypeNone');
      if (taskType) {
        const typePill = createSpanIn(doc);
        typePill.className = 'ot-type-pill';
        typePill.textContent = taskType;
        typeTd.appendChild(typePill);
      } else {
        const empty = createSpanIn(doc);
        empty.className = 'ot-type-empty';
        empty.textContent = '—';
        typeTd.appendChild(empty);
      }
      typeTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openTypeMenu(task, typeTd);
      });
      typeTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openTypeMenu(task, typeTd);
      });

      // 任务 icon：图标选择器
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
      iconTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openIconEditor(task, iconTd);
      });
      iconTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openIconEditor(task, iconTd);
      });

      // 任务颜色：四套皮肤色彩 / 自定义取色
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
      colorTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openColorEditor(task, colorTd);
      });
      colorTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openColorEditor(task, colorTd);
      });

      // Task
      const titleTd = createElIn(doc, 'td');
      titleTd.className = 'ot-titlecell t-title';
      titleTd.setAttribute('data-cell', 'title');
      titleTd.setAttribute('data-id', task.id);
      titleTd.textContent = '';
      if (task.taskColor) {
        const bar = createSpanIn(doc);
        bar.className = 'ot-task-colorbar';
        bar.setAttribute('data-tend-task-color', task.taskColor);
        const hex = taskColorHex(task.taskColor, colorSkin);
        if (hex) bar.style.background = hex;
        bar.setAttribute('aria-hidden', 'true');
        titleTd.appendChild(bar);
      }
      titleTd.appendChild(doc.createTextNode(task.title || t('todo.untitled')));
      titleTd.title = task.title;
      titleTd.tabIndex = 0;
      titleTd.setAttribute('role', 'button');
      titleTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openTitleEditor(task, titleTd);
      });
      titleTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openTitleEditor(task, titleTd);
      });

      // 描述
      const descTd = createElIn(doc, 'td');
      descTd.className = 'c';
      const descBtn = createElIn(doc, 'button');
      descBtn.type = 'button';
      descBtn.className = `ot-mark${task.description ? '' : ' off'}`;
      descBtn.setAttribute('data-cell', 'desc');
      descBtn.setAttribute('data-id', task.id);
      descBtn.textContent = task.description ? t('table.mark.desc') : '—';
      descBtn.title = task.description
        ? t('table.descTitle', { text: task.description })
        : t('table.noDesc');
      descBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openDescriptionEditor(task, descTd);
      });
      descTd.appendChild(descBtn);

      // 关联笔记
      const linkedTd = createElIn(doc, 'td');
      linkedTd.className = 'c';
      const linkedBtn = createElIn(doc, 'button');
      linkedBtn.type = 'button';
      linkedBtn.className = `ot-mark${task.linkedNote ? '' : ' off'}`;
      linkedBtn.setAttribute('data-cell', 'linked');
      linkedBtn.setAttribute('data-id', task.id);
      linkedBtn.textContent = task.linkedNote ? t('table.mark.note') : '—';
      linkedBtn.title = task.linkedNote
        ? t('table.linkedTitle', { note: task.linkedNote })
        : t('table.noLinked');
      linkedBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (task.linkedNote) void openLinkedNote(task);
        else openLinkedNotePicker(task, linkedTd);
      });
      linkedTd.appendChild(linkedBtn);
      if (task.linkedNote) {
        const pickLinked = createElIn(doc, 'button');
        pickLinked.type = 'button';
        pickLinked.className = 'ot-linkedit';
        pickLinked.textContent = t('common.edit');
        pickLinked.setAttribute('data-tend-pick-linked', task.id);
        pickLinked.setAttribute('aria-label', t('editor.linkedNote'));
        pickLinked.addEventListener('click', (event) => {
          event.stopPropagation();
          openLinkedNotePicker(task, linkedTd);
        });
        linkedTd.appendChild(pickLinked);
      }

      // 四象限优先级（点击单元格直接弹出轻量下拉列表）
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
      priorityTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openQuadrantMenu(task, priorityTd);
      });
      priorityTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openQuadrantMenu(task, priorityTd);
      });

      // 状态：只表示未完成 / 已完成（点击单元格直接弹出轻量下拉列表）
      const statusTd = createElIn(doc, 'td');
      statusTd.setAttribute('data-cell', 'status');
      statusTd.setAttribute('data-id', task.id);
      statusTd.tabIndex = 0;
      statusTd.setAttribute('role', 'button');
      statusTd.setAttribute('aria-label', t('table.col.status'));
      const statusChip = createElIn(doc, 'button');
      statusChip.type = 'button';
      statusChip.className = `ot-chip ot-status${done ? ' is-done' : ' is-open'}`;
      statusChip.setAttribute('data-status', done ? 'done' : 'open');
      const flag = createSpanIn(doc);
      flag.className = 'flag';
      flag.textContent = '⚑';
      const statusText = createSpanIn(doc);
      statusText.textContent = done ? t('table.status.done') : t('table.status.open');
      statusChip.append(flag, statusText);
      statusTd.appendChild(statusChip);
      statusTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openStatusMenu(task, statusTd);
      });
      statusTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openStatusMenu(task, statusTd);
      });

      // 子任务进度（Markdown 缩进派生；没有子任务时为空）
      const subtasksTd = createElIn(doc, 'td');
      subtasksTd.className = 'c ot-subtasks';
      subtasksTd.setAttribute('data-cell', 'subtasks');
      subtasksTd.setAttribute('data-id', task.id);
      const progress = subtaskProgress.get(task.id);
      if (progress) {
        const label = `${progress.done} / ${progress.total}`;
        subtasksTd.textContent = label;
        subtasksTd.title = label;
        subtasksTd.setAttribute('data-done', String(progress.done));
        subtasksTd.setAttribute('data-total', String(progress.total));
      }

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
      projectBtn.textContent = projectLabel(task.projectId, names);
      projectTd.appendChild(projectBtn);
      projectTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openProjectEditor(task, projectTd);
      });
      projectTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openProjectEditor(task, projectTd);
      });

      // 预估时长
      const estTd = createElIn(doc, 'td');
      estTd.className = 'ot-est';
      estTd.setAttribute('data-cell', 'estimate');
      estTd.setAttribute('data-id', task.id);
      estTd.tabIndex = 0;
      estTd.setAttribute('role', 'button');
      estTd.textContent = formatEstimate(task.estimatedMinutes);
      estTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openEstimateEditor(task, estTd);
      });
      estTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openEstimateEditor(task, estTd);
      });

      // 计划日
      const scheduledTd = createElIn(doc, 'td');
      scheduledTd.setAttribute('data-cell', 'scheduled');
      scheduledTd.setAttribute('data-id', task.id);
      const scheduled = createElIn(doc, 'span');
      scheduled.className = 'ot-date';
      const calIcon = createSpanIn(doc);
      setIcon(calIcon, CALENDAR_ICON);
      scheduled.append(calIcon, doc.createTextNode(task.scheduledDate ?? ''));
      scheduledTd.appendChild(scheduled);
      scheduledTd.tabIndex = 0;
      scheduledTd.setAttribute('role', 'button');
      scheduledTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openDateColumnEditor(task, 'scheduledDate', scheduledTd);
      });
      scheduledTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openDateColumnEditor(task, 'scheduledDate', scheduledTd);
      });

      // 截止日 + 今日到期 / 逾期
      const dueTd = createElIn(doc, 'td');
      dueTd.setAttribute('data-cell', 'due');
      dueTd.setAttribute('data-id', task.id);
      const due = createElIn(doc, 'span');
      due.className = `ot-date${overdue ? ' overdue' : ''}`;
      const dueIcon = createSpanIn(doc);
      setIcon(dueIcon, CALENDAR_ICON);
      due.append(dueIcon, doc.createTextNode(task.dueDate ?? ''));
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
      dueTd.addEventListener('click', (event) => {
        event.stopPropagation();
        openDateColumnEditor(task, 'dueDate', dueTd);
      });
      dueTd.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openDateColumnEditor(task, 'dueDate', dueTd);
      });

      // 完成日期
      const completedTd = createElIn(doc, 'td');
      completedTd.className = 'ot-completed';
      completedTd.textContent =
        done && task.completedAt ? t('table.completedOn', { date: task.completedAt }) : '';

      // 编辑 / 删除
      const actionsTd = createElIn(doc, 'td');
      const actions = createSpanIn(doc);
      actions.className = 'ot-actions';
      const edit = createElIn(doc, 'button');
      edit.type = 'button';
      edit.setAttribute('data-edit', task.id);
      edit.setAttribute('aria-label', t('todo.aria.editTask', { title: task.title || t('todo.untitled') }));
      edit.setAttribute('title', t('todo.action.editTaskTitle'));
      edit.textContent = t('common.edit');
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        focusEditor(task);
      });
      const remove = createElIn(doc, 'button');
      remove.type = 'button';
      remove.setAttribute('data-del', task.id);
      remove.setAttribute('aria-label', t('todo.aria.deleteTask', { title: task.title || t('todo.untitled') }));
      remove.setAttribute('title', t('todo.action.deleteTask'));
      remove.textContent = t('common.delete');
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        void deleteTask(task);
      });
      actions.append(edit, remove);
      actionsTd.appendChild(actions);

      tr.append(
        checkTd,
        numTd,
        typeTd,
        iconTd,
        colorTd,
        titleTd,
        descTd,
        linkedTd,
        priorityTd,
        statusTd,
        subtasksTd,
        projectTd,
        estTd,
        scheduledTd,
        dueTd,
        completedTd,
        actionsTd,
      );
      tbody.appendChild(tr);
    };

    for (const group of groups) {
      if (state.groupBy !== 'none') {
        const collapsed = state.collapsed.has(group.key);
        const groupTr = createElIn(doc, 'tr');
        groupTr.className = `ot-group${collapsed ? ' collapsed' : ''}`;
        groupTr.setAttribute('data-group', group.key);
        groupTr.setAttribute('data-tend-group', group.key);
        const groupTd = createElIn(doc, 'td');
        groupTd.colSpan = widths.length;
        const chev = createSpanIn(doc);
        chev.className = 'chev';
        chev.textContent = '⌄';
        const name = createSpanIn(doc);
        name.className = 'gname';
        name.textContent = group.label;
        const count = createSpanIn(doc);
        count.className = 'gcount';
        count.textContent = t('table.groupCount', { count: group.tasks.length });
        groupTd.append(chev, name, count);
        groupTr.appendChild(groupTd);
        groupTr.addEventListener('click', () => {
          if (state.collapsed.has(group.key)) state.collapsed.delete(group.key);
          else state.collapsed.add(group.key);
          renderTable();
        });
        tbody.appendChild(groupTr);
        if (collapsed) continue;
      }
      for (const task of group.tasks) appendRow(task);
    }

    if (rowNumber === 0) {
      const emptyTr = createElIn(doc, 'tr');
      const emptyTd = createElIn(doc, 'td');
      emptyTd.colSpan = widths.length;
      emptyTd.className = 'ot-empty';
      emptyTd.textContent = t('table.empty');
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
    }

    footCount.textContent = t('table.footCount', { count: rowNumber });
    searchInput.placeholder = t('table.searchPlaceholder', { count: state.tasks.length });
    presetSelect.value = state.preset === 'custom' ? 'default' : state.preset;
  }

  // ---- Dashboard 双击定位任务 ----
  function locatePendingTableTask(): void {
    if (!pendingTaskLocate) return;
    const id = pendingTaskLocate;
    const row = [...tbody.querySelectorAll<HTMLElement>('tr[data-tend-task]')].find(
      (item) => item.getAttribute('data-tend-task') === id,
    );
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
    try {
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([] as Project[]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      renderTable();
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

  let refreshScheduled = false;
  const scheduleRefresh = (): void => {
    if (state.disposed || refreshScheduled) return;
    refreshScheduled = true;
    queueMicrotask(() => {
      refreshScheduled = false;
      if (!state.disposed) void refresh();
    });
  };

  const unsubscribeRepository =
    typeof ctx.plugin.repository?.onChange === 'function'
      ? ctx.plugin.repository.onChange(() => scheduleRefresh())
      : () => {};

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
    if (tableLocateTimer !== null) {
      window.clearTimeout(tableLocateTimer);
      tableLocateTimer = null;
    }
    closeCellMenu();
    closeCellEditor();
    unsubscribeRepository();
    unsubscribeClock();
    unsubscribeSkin();
    root.remove();
  });

  // 初始骨架：有同步快照先画第一帧；冷启动显示加载态，等真实数据回来再填行。
  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const projectsSnapshot = peekProjects(ctx.plugin.repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  renderTable();
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};

function option(doc: Document, value: string, label: string): HTMLOptionElement {
  const element = createElIn(doc, 'option');
  element.value = value;
  element.textContent = label;
  return element;
}
