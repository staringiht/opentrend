/**
 * 居中「新建任务」弹框（0.8 · v3 轻盈紧凑版）。
 *
 * - 默认收起：标题、日期快捷选择、象限 / 项目下拉与「更多选项」折叠条；
 * - 展开更多选项：预计时长、标签、颜色、图标与备注；
 * - 提交统一走 `TendRepository.createTask`，钟点时间只进备注，
 *   绝不写进 📅 / ⏳ / ⏱。
 */
import type { Project, Quadrant, Task, TaskColor } from '../model/types';
import { QUADRANTS, TASK_COLOR_IDS } from '../model/types';
import type { TendRepository } from '../model/repository';
import { addDays, isDateString, todayLocal } from '../storage/date';
import { addWeeks, startOfIsoWeek } from '../model/week';
import { resolveProject } from '../model/todo';
import { TASK_ICONS, taskIconDef } from '../model/taskIcons';
import { applyCssProps, createDivIn, createElIn, createSpanIn, setIcon } from './dom';
import { openModal, type ModalHandle } from './modal';
import { t, type MessageKey } from '../i18n';
import { taskIconLabel } from './taskAppearance';

const QUADRANT_LABEL_KEYS = {
  Q1: 'newTask.quadrant.q1',
  Q2: 'newTask.quadrant.q2',
  Q3: 'newTask.quadrant.q3',
  Q4: 'newTask.quadrant.q4',
} as const satisfies Record<Quadrant, MessageKey>;

const DURATION_OPTIONS: ReadonlyArray<{ minutes: number; labelKey: MessageKey }> = [
  { minutes: 0, labelKey: 'newTask.duration.none' },
  { minutes: 15, labelKey: 'newTask.duration.m15' },
  { minutes: 30, labelKey: 'newTask.duration.m30' },
  { minutes: 45, labelKey: 'newTask.duration.m45' },
  { minutes: 60, labelKey: 'newTask.duration.h1' },
  { minutes: 90, labelKey: 'newTask.duration.h15' },
  { minutes: 120, labelKey: 'newTask.duration.h2' },
];

const TASK_COLOR_CHOICES: ReadonlyArray<{ color: TaskColor; labelKey: MessageKey }> = [
  { color: 'official', labelKey: 'newTask.color.official' },
  { color: 'huaqing', labelKey: 'newTask.color.huaqing' },
  { color: 'qingshan', labelKey: 'newTask.color.qingshan' },
  { color: 'daizi', labelKey: 'newTask.color.daizi' },
  { color: '#b9821c', labelKey: 'newTask.color.gold' },
];

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

const CHEVRON_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface NewTaskModalOptions {
  container: HTMLElement;
  doc?: Document;
  repository: TendRepository;
  projects?: readonly Project[];
  today?: string;
  /** 由 shell focusTodoQuickAdd 传入时作为标题初始值；不做自然语言解析。 */
  initialText?: string;
  defaultDate?: string;
  defaultQuadrant?: Quadrant | null;
  defaultProjectId?: string;
  toast?: (message: string) => void;
  onCreated?: (task: Task) => void;
  /** 解析新建落点；返回 filePath 时交给 createTask。 */
  resolveLanding?: (date: string) => { filePath?: string; fellBack?: boolean } | undefined;
}

interface FormState {
  title: string;
  scheduledDate?: string;
  dueDate?: string;
  time?: string;
  quadrant?: Quadrant;
  project: string;
  tags: string[];
  estimatedMinutes?: number;
  taskColor?: TaskColor;
  taskIcon?: string;
  description: string;
}

export interface NewTaskModalHandle {
  modal: ModalHandle;
  close(): void;
}

type MenuKind = 'quadrant' | 'project' | 'duration' | 'tag';

interface SelectParts {
  root: HTMLElement;
  button: HTMLButtonElement;
  dot?: HTMLElement;
  text: HTMLElement;
  menu: HTMLElement;
}

/** 打开居中新建任务弹框。 */
export function openNewTaskModal(options: NewTaskModalOptions): NewTaskModalHandle {
  const doc = options.doc ?? options.container.ownerDocument;
  const today = options.today && isDateString(options.today) ? options.today : todayLocal();
  const initialTitle = options.initialText ?? '';
  const state: FormState = {
    title: initialTitle.trim() ? initialTitle : '',
    scheduledDate:
      options.defaultDate && isDateString(options.defaultDate) ? options.defaultDate : undefined,
    dueDate: undefined,
    time: undefined,
    quadrant: options.defaultQuadrant ?? undefined,
    project: options.defaultProjectId ?? '',
    tags: [],
    estimatedMinutes: undefined,
    taskColor: undefined,
    taskIcon: undefined,
    description: '',
  };

  let projects: Project[] = [...(options.projects ?? [])];
  const tagSuggestions = new Set<string>();
  const toast = options.toast ?? ((): void => undefined);
  let openMenu: MenuKind | null = null;
  let moreOpen = false;

  const body = createDivIn(doc);
  body.className = 'tend-newtask-body';
  body.setAttribute('data-tend-new-task-body', '');

  // ---- 标题 ----
  const titleInput = createElIn(doc, 'input');
  titleInput.type = 'text';
  titleInput.className = 'tend-newtask-title';
  titleInput.setAttribute('data-tend-field', 'title');
  titleInput.setAttribute('aria-label', t('newTask.field.title'));
  titleInput.placeholder = t('newTask.field.titlePlaceholder');
  titleInput.autocomplete = 'off';
  titleInput.spellcheck = false;
  titleInput.value = state.title;
  titleInput.addEventListener('input', () => {
    state.title = titleInput.value;
    titleInput.classList.remove('tend-newtask-error');
    titleInput.removeAttribute('aria-invalid');
  });
  titleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      void submit();
    }
  });
  body.appendChild(titleInput);

  // ---- 日期：快捷胶囊 + 日期 + 可选时间 ----
  const dateField = createField(doc, t('newTask.field.date'), t('newTask.date.quickLabel'));
  dateField.classList.add('tend-newtask-field-date');
  const dateRow = createDivIn(doc);
  dateRow.className = 'tend-newtask-date-row';
  const dateQuick = createDivIn(doc);
  dateQuick.className = 'tend-newtask-quickdates';
  dateQuick.setAttribute('role', 'group');
  dateQuick.setAttribute('aria-label', t('newTask.date.quickLabel'));

  const quickDateDefs: Array<{
    key: string;
    date: string;
    labelKey: MessageKey;
  }> = [
    { key: 'today', date: today, labelKey: 'common.today' },
    { key: 'tomorrow', date: addDays(today, 1), labelKey: 'common.tomorrow' },
    {
      key: 'nextMonday',
      date: addDays(addWeeks(startOfIsoWeek(today), 1), 0),
      labelKey: 'newTask.date.nextMonday',
    },
    { key: 'none', date: '', labelKey: 'newTask.date.none' },
  ];
  const dateQuickButtons: Array<{ button: HTMLButtonElement; date: string; key: string }> = [];
  for (const def of quickDateDefs) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-newtask-pill';
    button.setAttribute('data-tend-quick-date', def.date);
    button.setAttribute('data-tend-date-key', def.key);
    button.setAttribute('aria-pressed', 'false');
    button.textContent = t(def.labelKey);
    button.addEventListener('click', () => {
      if (def.key === 'none' || !def.date) {
        state.scheduledDate = undefined;
        state.dueDate = undefined;
      } else {
        state.scheduledDate = def.date;
        state.dueDate = undefined;
      }
      syncUi();
    });
    dateQuick.appendChild(button);
    dateQuickButtons.push({ button, date: def.date, key: def.key });
  }

  const dateInput = createElIn(doc, 'input');
  dateInput.type = 'date';
  dateInput.className = 'tend-newtask-date';
  dateInput.setAttribute('data-tend-field', 'scheduledDate');
  dateInput.setAttribute('aria-label', t('newTask.field.date'));
  dateInput.addEventListener('change', () => {
    const value = dateInput.value;
    state.scheduledDate = isDateString(value) ? value : undefined;
    if (state.scheduledDate) state.dueDate = undefined;
    syncUi();
  });

  const timeInput = createElIn(doc, 'input');
  timeInput.type = 'time';
  timeInput.className = 'tend-newtask-time';
  timeInput.setAttribute('data-tend-field', 'time');
  timeInput.setAttribute('aria-label', t('newTask.chip.time'));
  timeInput.title = t('newTask.chip.time');
  const applyTime = (): void => {
    const value = timeInput.value;
    state.time = value && TIME_PATTERN.test(value) ? value : undefined;
  };
  timeInput.addEventListener('input', applyTime);
  timeInput.addEventListener('change', applyTime);

  dateRow.append(dateQuick, dateInput, timeInput);
  dateField.appendChild(dateRow);
  body.appendChild(dateField);

  // ---- 象限 / 项目：并排两列下拉 ----
  const selectGrid = createDivIn(doc);
  selectGrid.className = 'tend-newtask-grid2';

  const quadField = createDivIn(doc);
  quadField.className = 'tend-newtask-field';
  quadField.appendChild(createInLabel(doc, t('newTask.field.quadrant')));
  const quadSelect = createSelect(doc, 'quadrant', t('newTask.field.quadrant'), true);
  quadField.appendChild(quadSelect.root);
  selectGrid.appendChild(quadField);

  const projectField = createDivIn(doc);
  projectField.className = 'tend-newtask-field';
  projectField.appendChild(createInLabel(doc, t('newTask.field.project')));
  const projectSelect = createSelect(doc, 'project', t('newTask.field.project'), true);
  projectField.appendChild(projectSelect.root);
  selectGrid.appendChild(projectField);
  body.appendChild(selectGrid);

  // ---- 更多选项折叠条 ----
  const moreToggle = createElIn(doc, 'button');
  moreToggle.type = 'button';
  moreToggle.className = 'tend-newtask-more-toggle';
  moreToggle.setAttribute('data-tend-more-toggle', '');
  moreToggle.setAttribute('aria-expanded', 'false');
  moreToggle.setAttribute('aria-controls', 'tend-newtask-more');
  const moreCaret = createSpanIn(doc);
  moreCaret.className = 'tend-newtask-more-caret';
  moreCaret.textContent = '▸';
  const moreTitle = createSpanIn(doc);
  moreTitle.className = 'tend-newtask-more-title';
  moreTitle.textContent = t('newTask.more.show');
  const moreSummary = createSpanIn(doc);
  moreSummary.className = 'tend-newtask-more-summary';
  moreSummary.setAttribute('data-tend-more-summary', '');
  moreToggle.append(moreCaret, moreTitle, moreSummary);
  moreToggle.addEventListener('click', () => setMoreOpen(!moreOpen));
  body.appendChild(moreToggle);

  // ---- 更多选项面板 ----
  const morePanel = createDivIn(doc);
  morePanel.className = 'tend-newtask-more';
  morePanel.id = 'tend-newtask-more';
  morePanel.setAttribute('data-tend-more', '');
  morePanel.hidden = true;

  const moreGridA = createDivIn(doc);
  moreGridA.className = 'tend-newtask-grid2';

  const durationField = createDivIn(doc);
  durationField.className = 'tend-newtask-field';
  durationField.appendChild(createInLabel(doc, t('newTask.field.estimate')));
  const durationSelect = createSelect(doc, 'duration', t('newTask.field.estimate'), false);
  durationField.appendChild(durationSelect.root);
  moreGridA.appendChild(durationField);

  const tagField = createDivIn(doc);
  tagField.className = 'tend-newtask-field';
  tagField.appendChild(createFieldLabel(doc, t('newTask.field.tags'), t('newTask.tag.hint')));
  const tagControl = createDivIn(doc);
  tagControl.className = 'tend-newtask-tagcontrol';
  const tagBox = createDivIn(doc);
  tagBox.className = 'tend-newtask-tagbox';
  tagBox.setAttribute('data-tend-tag-box', '');
  const tagChips = createSpanIn(doc);
  tagChips.className = 'tend-newtask-tag-chips';
  tagChips.setAttribute('data-tend-tag-chips', '');
  const tagInput = createElIn(doc, 'input');
  tagInput.type = 'text';
  tagInput.className = 'tend-newtask-tag-input';
  tagInput.setAttribute('data-tend-tag-input', '');
  tagInput.setAttribute('aria-label', t('newTask.field.tags'));
  tagInput.placeholder = t('newTask.tag.placeholder');
  tagInput.autocomplete = 'off';
  tagInput.spellcheck = false;
  const tagMenuBtn = createElIn(doc, 'button');
  tagMenuBtn.type = 'button';
  tagMenuBtn.className = 'tend-newtask-tag-menu-btn';
  tagMenuBtn.setAttribute('data-tend-tag-menu-btn', '');
  tagMenuBtn.setAttribute('aria-label', t('newTask.field.tags'));
  tagMenuBtn.setAttribute('aria-haspopup', 'listbox');
  tagMenuBtn.setAttribute('aria-expanded', 'false');
  setIcon(tagMenuBtn, CHEVRON_ICON);
  tagMenuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleMenu('tag');
  });
  tagBox.append(tagChips, tagInput, tagMenuBtn);
  const tagMenu = createDivIn(doc);
  tagMenu.className = 'tend-newtask-menu tend-newtask-tag-menu';
  tagMenu.setAttribute('data-tend-tag-menu', '');
  tagMenu.setAttribute('role', 'listbox');
  tagMenu.setAttribute('aria-label', t('newTask.field.tags'));
  tagMenu.hidden = true;
  tagControl.append(tagBox, tagMenu);
  tagField.appendChild(tagControl);
  moreGridA.appendChild(tagField);
  morePanel.appendChild(moreGridA);

  const addTag = (): void => {
    const value = tagInput.value.replace(/^#+/, '').replace(/[\s,#@]/g, '');
    tagInput.value = '';
    if (!value) return;
    if (!state.tags.includes(value)) state.tags = [...state.tags, value];
    tagSuggestions.add(value);
    syncUi();
  };
  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      addTag();
    }
  });
  tagBox.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (target?.closest('button')) return;
    tagInput.focus();
  });
  tagControl.setAttribute('data-tend-tag-control', '');

  const moreGridB = createDivIn(doc);
  moreGridB.className = 'tend-newtask-grid2';

  const colorField = createDivIn(doc);
  colorField.className = 'tend-newtask-field';
  colorField.appendChild(createInLabel(doc, t('newTask.field.color')));
  const colorRow = createDivIn(doc);
  colorRow.className = 'tend-newtask-colors';
  colorRow.setAttribute('data-tend-color-row', '');
  colorRow.setAttribute('role', 'group');
  colorRow.setAttribute('aria-label', t('newTask.field.color'));
  const colorButtons: Array<{ button: HTMLButtonElement; color: TaskColor }> = [];
  for (const choice of TASK_COLOR_CHOICES) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-newtask-color';
    button.setAttribute('data-tend-color', choice.color);
    const colorKey = choice.color === '#b9821c' ? 'gold' : choice.color;
    button.setAttribute('data-tend-color-key', colorKey);
    button.setAttribute('title', t(choice.labelKey));
    button.setAttribute('aria-label', t(choice.labelKey));
    button.setAttribute('aria-pressed', 'false');
    const swatch = createElIn(doc, 'i');
    swatch.setAttribute('aria-hidden', 'true');
    button.appendChild(swatch);
    button.addEventListener('click', () => {
      state.taskColor = state.taskColor === choice.color ? undefined : choice.color;
      syncUi();
    });
    colorRow.appendChild(button);
    colorButtons.push({ button, color: choice.color });
  }
  colorField.appendChild(colorRow);
  moreGridB.appendChild(colorField);

  const iconField = createDivIn(doc);
  iconField.className = 'tend-newtask-field';
  iconField.appendChild(createInLabel(doc, t('newTask.field.icon')));
  const iconRow = createDivIn(doc);
  iconRow.className = 'tend-newtask-icons';
  iconRow.setAttribute('data-tend-icon-row', '');
  iconRow.setAttribute('role', 'group');
  iconRow.setAttribute('aria-label', t('newTask.field.icon'));
  const iconButtons: Array<{ button: HTMLButtonElement; icon: string }> = [];
  for (const icon of TASK_ICONS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-newtask-icon';
    button.setAttribute('data-tend-icon', icon.id);
    const iconName = taskIconLabel(icon.id);
    button.setAttribute('title', iconName);
    button.setAttribute('aria-label', t('newTask.iconAria', { name: iconName }));
    button.setAttribute('aria-pressed', 'false');
    setIcon(button, icon.svg);
    button.addEventListener('click', () => {
      state.taskIcon = state.taskIcon === icon.id ? undefined : icon.id;
      syncUi();
    });
    iconRow.appendChild(button);
    iconButtons.push({ button, icon: icon.id });
  }
  iconField.appendChild(iconRow);
  moreGridB.appendChild(iconField);
  morePanel.appendChild(moreGridB);

  const noteField = createDivIn(doc);
  noteField.className = 'tend-newtask-field';
  noteField.appendChild(createFieldLabel(doc, t('newTask.field.note'), t('newTask.opt.optional')));
  const noteInput = createElIn(doc, 'textarea');
  noteInput.className = 'tend-newtask-note';
  noteInput.rows = 2;
  noteInput.setAttribute('data-tend-field', 'description');
  noteInput.setAttribute('aria-label', t('newTask.field.note'));
  noteInput.placeholder = t('newTask.field.notePlaceholder');
  noteInput.addEventListener('input', () => {
    state.description = noteInput.value;
    updateMoreSummary();
  });
  noteField.appendChild(noteInput);
  morePanel.appendChild(noteField);
  body.appendChild(morePanel);

  // ---- 下拉控制 ----
  function setSelectOpen(parts: SelectParts, open: boolean): void {
    parts.root.classList.toggle('open', open);
    parts.button.setAttribute('aria-expanded', open ? 'true' : 'false');
    parts.menu.hidden = !open;
  }

  function updateOpenMenus(): void {
    setSelectOpen(quadSelect, openMenu === 'quadrant');
    setSelectOpen(projectSelect, openMenu === 'project');
    setSelectOpen(durationSelect, openMenu === 'duration');
    const tagOpen = openMenu === 'tag';
    tagControl.classList.toggle('open', tagOpen);
    tagMenuBtn.setAttribute('aria-expanded', tagOpen ? 'true' : 'false');
    tagMenu.hidden = !tagOpen;
  }

  function closeMenu(kind?: MenuKind): void {
    if (kind && openMenu !== kind) return;
    openMenu = null;
    updateOpenMenus();
  }

  function toggleMenu(kind: MenuKind): void {
    openMenu = openMenu === kind ? null : kind;
    updateOpenMenus();
  }

  for (const [kind, parts] of [
    ['quadrant', quadSelect],
    ['project', projectSelect],
    ['duration', durationSelect],
  ] as const) {
    parts.button.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleMenu(kind);
    });
  }

  // ---- 渲染与同步 ----
  function renderQuadMenu(): void {
    quadSelect.menu.textContent = '';
    for (const option of [
      { value: '' as const, labelKey: 'newTask.quadrant.none' as MessageKey },
      ...QUADRANTS.map((quadrant) => ({
        value: quadrant,
        labelKey: QUADRANT_LABEL_KEYS[quadrant],
      })),
    ]) {
      const active = (state.quadrant ?? '') === option.value;
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-newtask-menu-item';
      item.setAttribute('role', 'option');
      item.setAttribute('data-tend-quadrant-option', option.value);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      item.classList.toggle('tend-on', active);
      const dot = createSpanIn(doc);
      dot.className = 'tend-newtask-dot';
      if (option.value) dot.classList.add(option.value.toLowerCase());
      else dot.classList.add('muted');
      const label = createSpanIn(doc);
      label.textContent = option.value
        ? `${option.value} ${t(option.labelKey)}`
        : t(option.labelKey);
      const check = createSpanIn(doc);
      check.className = 'tend-newtask-check';
      check.textContent = '✓';
      item.append(dot, label, check);
      item.addEventListener('click', () => {
        state.quadrant = option.value || undefined;
        closeMenu('quadrant');
        syncUi();
      });
      quadSelect.menu.appendChild(item);
    }
  }

  function projectEntries(): Array<{ name: string; color?: string }> {
    const names = new Map<string, { name: string; color?: string }>();
    for (const project of projects) {
      names.set(project.name, { name: project.name, color: project.color });
    }
    if (state.project && !names.has(state.project)) {
      names.set(state.project, { name: state.project });
    }
    return [...names.values()];
  }

  function renderProjectMenu(): void {
    projectSelect.menu.textContent = '';
    const noneActive = !state.project;
    const none = createElIn(doc, 'button');
    none.type = 'button';
    none.className = 'tend-newtask-menu-item';
    none.setAttribute('role', 'option');
    none.setAttribute('data-tend-project-option', '');
    none.setAttribute('aria-selected', noneActive ? 'true' : 'false');
    none.classList.toggle('tend-on', noneActive);
    const noneDot = createSpanIn(doc);
    noneDot.className = 'tend-newtask-dot muted';
    const noneLabel = createSpanIn(doc);
    noneLabel.textContent = t('newTask.project.none');
    const noneCheck = createSpanIn(doc);
    noneCheck.className = 'tend-newtask-check';
    noneCheck.textContent = '✓';
    none.append(noneDot, noneLabel, noneCheck);
    none.addEventListener('click', () => {
      state.project = '';
      closeMenu('project');
      syncUi();
    });
    projectSelect.menu.appendChild(none);

    for (const entry of projectEntries()) {
      const active = state.project === entry.name;
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-newtask-menu-item';
      item.setAttribute('role', 'option');
      item.setAttribute('data-tend-project-option', entry.name);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      item.classList.toggle('tend-on', active);
      const dot = createSpanIn(doc);
      dot.className = 'tend-newtask-dot';
      applyCssProps(dot, { '--tend-dot': entry.color ?? 'var(--tend-accent)' });
      const label = createSpanIn(doc);
      label.textContent = entry.name;
      const check = createSpanIn(doc);
      check.className = 'tend-newtask-check';
      check.textContent = '✓';
      item.append(dot, label, check);
      item.addEventListener('click', () => {
        state.project = entry.name;
        closeMenu('project');
        syncUi();
      });
      projectSelect.menu.appendChild(item);
    }
  }

  function durationLabel(minutes: number | undefined): string {
    const found = DURATION_OPTIONS.find((option) => option.minutes === (minutes ?? 0));
    return t((found ?? DURATION_OPTIONS[0]).labelKey);
  }

  function renderDurationMenu(): void {
    durationSelect.menu.textContent = '';
    for (const option of DURATION_OPTIONS) {
      const active = (state.estimatedMinutes ?? 0) === option.minutes;
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-newtask-menu-item';
      item.setAttribute('role', 'option');
      item.setAttribute('data-tend-duration-option', String(option.minutes));
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      item.classList.toggle('tend-on', active);
      const label = createSpanIn(doc);
      label.textContent = t(option.labelKey);
      const check = createSpanIn(doc);
      check.className = 'tend-newtask-check';
      check.textContent = '✓';
      item.append(label, check);
      item.addEventListener('click', () => {
        state.estimatedMinutes = option.minutes > 0 ? option.minutes : undefined;
        closeMenu('duration');
        syncUi();
      });
      durationSelect.menu.appendChild(item);
    }
  }

  function renderTagChips(): void {
    tagChips.textContent = '';
    for (const tag of state.tags) {
      const chip = createSpanIn(doc);
      chip.className = 'tend-newtask-tag-chip';
      chip.setAttribute('data-tend-tag-chip', tag);
      chip.appendChild(doc.createTextNode(`#${tag}`));
      const remove = createElIn(doc, 'button');
      remove.type = 'button';
      remove.className = 'tend-newtask-tag-chip-x';
      remove.setAttribute('data-tend-tag-remove', tag);
      remove.setAttribute('aria-label', t('newTask.chip.remove', { name: `#${tag}` }));
      remove.setAttribute('title', t('newTask.chip.remove', { name: `#${tag}` }));
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        state.tags = state.tags.filter((item) => item !== tag);
        syncUi();
      });
      chip.appendChild(remove);
      tagChips.appendChild(chip);
    }
  }

  function renderTagMenu(): void {
    tagMenu.textContent = '';
    const suggestions = [...tagSuggestions];
    if (!suggestions.length) {
      const empty = createSpanIn(doc);
      empty.className = 'tend-newtask-tag-empty';
      empty.textContent = t('newTask.tag.placeholder');
      tagMenu.appendChild(empty);
      return;
    }
    for (const tag of suggestions) {
      const active = state.tags.includes(tag);
      const option = createElIn(doc, 'button');
      option.type = 'button';
      option.className = 'tend-newtask-tag-opt';
      option.setAttribute('role', 'option');
      option.setAttribute('data-tend-tag-option', tag);
      option.setAttribute('aria-selected', active ? 'true' : 'false');
      option.classList.toggle('tend-on', active);
      option.textContent = `#${tag}`;
      option.addEventListener('click', () => {
        if (state.tags.includes(tag)) {
          state.tags = state.tags.filter((item) => item !== tag);
        } else {
          state.tags = [...state.tags, tag];
        }
        syncUi();
      });
      tagMenu.appendChild(option);
    }
  }

  function updateMoreSummary(): void {
    const parts: string[] = [];
    if (state.estimatedMinutes) parts.push(formatDurationShort(state.estimatedMinutes));
    if (state.tags.length) {
      parts.push(t('newTask.more.tagCount', { count: state.tags.length }));
    }
    if (state.taskColor) {
      const choice = TASK_COLOR_CHOICES.find((item) => item.color === state.taskColor);
      if (choice) parts.push(t(choice.labelKey));
    }
    if (state.taskIcon) parts.push(taskIconLabel(state.taskIcon));
    if (state.description.trim()) parts.push(t('newTask.field.note'));
    moreSummary.textContent = parts.join(' · ');
  }

  function setMoreOpen(open: boolean): void {
    moreOpen = open;
    moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    moreToggle.classList.toggle('open', open);
    moreCaret.textContent = open ? '▾' : '▸';
    moreTitle.textContent = t(open ? 'newTask.more.hide' : 'newTask.more.show');
    morePanel.hidden = !open;
    if (!open && (openMenu === 'duration' || openMenu === 'tag')) closeMenu();
    updateMoreSummary();
  }

  function syncUi(): void {
    if (doc.activeElement !== titleInput && titleInput.value !== state.title) {
      titleInput.value = state.title;
    }
    dateInput.value = state.scheduledDate ?? '';
    if (doc.activeElement !== timeInput) timeInput.value = state.time ?? '';
    for (const item of dateQuickButtons) {
      const active = item.key === 'none' ? !state.scheduledDate : state.scheduledDate === item.date;
      item.button.classList.toggle('tend-on', active);
      item.button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (state.quadrant) {
      quadSelect.dot?.classList.remove('muted');
      quadSelect.dot?.classList.forEach((cls) => {
        if (/^q[1-4]$/.test(cls)) quadSelect.dot?.classList.remove(cls);
      });
      quadSelect.dot?.classList.add(state.quadrant.toLowerCase());
      quadSelect.text.textContent = `Q${state.quadrant.slice(1)} ${t(
        QUADRANT_LABEL_KEYS[state.quadrant],
      )}`;
      quadSelect.text.classList.remove('muted');
    } else {
      quadSelect.dot?.classList.forEach((cls) => {
        if (/^q[1-4]$/.test(cls)) quadSelect.dot?.classList.remove(cls);
      });
      quadSelect.dot?.classList.add('muted');
      quadSelect.text.textContent = t('newTask.quadrant.none');
      quadSelect.text.classList.add('muted');
    }

    const projectEntry = projectEntries().find((entry) => entry.name === state.project);
    if (state.project) {
      if (projectSelect.dot) {
        applyCssProps(projectSelect.dot, {
          '--tend-dot': projectEntry?.color ?? 'var(--tend-accent)',
        });
      }
      projectSelect.dot?.classList.remove('muted');
      projectSelect.text.textContent = state.project;
      projectSelect.text.classList.remove('muted');
    } else {
      if (projectSelect.dot) {
        applyCssProps(projectSelect.dot, { '--tend-dot': 'var(--tend-ink-3)' });
      }
      projectSelect.dot?.classList.add('muted');
      projectSelect.text.textContent = t('newTask.project.none');
      projectSelect.text.classList.add('muted');
    }

    durationSelect.text.textContent = durationLabel(state.estimatedMinutes);
    durationSelect.text.classList.toggle('muted', !state.estimatedMinutes);

    for (const item of colorButtons) {
      const active = state.taskColor === item.color;
      item.button.classList.toggle('tend-on', active);
      item.button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const item of iconButtons) {
      const active = state.taskIcon === item.icon;
      item.button.classList.toggle('tend-on', active);
      item.button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (doc.activeElement !== noteInput && noteInput.value !== state.description) {
      noteInput.value = state.description;
    }

    renderQuadMenu();
    renderProjectMenu();
    renderDurationMenu();
    renderTagChips();
    renderTagMenu();
    updateOpenMenus();
    updateMoreSummary();
  }

  // ---- 全局快捷键：Esc 由 modal 处理，Cmd/Ctrl+Enter 提交 ----
  body.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  });

  // ---- 加载项目 / 标签建议（异步，不阻塞打开） ----
  const loadSuggestions = async (): Promise<void> => {
    try {
      if (typeof options.repository.listProjects === 'function' && projects.length === 0) {
        projects = await options.repository.listProjects();
      }
      if (typeof options.repository.listTasks === 'function') {
        const tasks = await options.repository.listTasks();
        for (const task of tasks) {
          for (const tag of task.tags) tagSuggestions.add(tag);
        }
      }
    } catch {
      // 建议加载失败不影响新建任务。
    }
    syncUi();
  };

  syncUi();
  void loadSuggestions();

  let submitting = false;
  async function submit(): Promise<void> {
    if (submitting) return;
    const title = state.title.trim() || titleInput.value.trim();
    if (!title) {
      titleInput.classList.add('tend-newtask-error');
      titleInput.setAttribute('aria-invalid', 'true');
      titleInput.focus();
      toast(t('newTask.error.titleRequired'));
      return;
    }
    titleInput.classList.remove('tend-newtask-error');
    titleInput.removeAttribute('aria-invalid');
    // 日期与估时再次守门：绝不接受带时间的字符串。
    const scheduledDate =
      state.scheduledDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(state.scheduledDate) &&
      isDateString(state.scheduledDate)
        ? state.scheduledDate
        : undefined;
    const dueDate =
      state.dueDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(state.dueDate) &&
      isDateString(state.dueDate)
        ? state.dueDate
        : undefined;
    const estimatedMinutes =
      state.estimatedMinutes &&
      Number.isFinite(state.estimatedMinutes) &&
      state.estimatedMinutes > 0
        ? Math.round(state.estimatedMinutes)
        : undefined;
    const resolvedProject = state.project ? resolveProject(projects, state.project) : undefined;
    const projectId =
      resolvedProject?.slug ??
      (state.project ? state.project.replace(/^@/, '').replace(/\s+/g, '-') : undefined);
    const time = state.time && TIME_PATTERN.test(state.time) ? state.time : undefined;
    const note = state.description.trim();
    const description = time ? (note ? `${time} · ${note}` : time) : note;
    const landing = scheduledDate
      ? options.resolveLanding?.(scheduledDate)
      : options.resolveLanding?.(today);
    submitting = true;
    try {
      const task = await options.repository.createTask({
        title,
        status: 'open',
        scheduledDate,
        dueDate,
        quadrant: state.quadrant,
        projectId,
        tags: state.tags,
        estimatedMinutes,
        taskColor: state.taskColor,
        taskIcon: state.taskIcon && taskIconDef(state.taskIcon) ? state.taskIcon : undefined,
        description: description || undefined,
        filePath: landing?.filePath,
      });
      options.onCreated?.(task);
      toast(
        landing?.fellBack
          ? t('newTask.createdFallback', { title })
          : t('newTask.created', { title }),
      );
      handle.close();
    } catch (error) {
      submitting = false;
      toast(t('newTask.error.createFailed', { error: (error as Error).message }));
    }
  }

  const modal = openModal({
    container: options.container,
    doc,
    width: 640,
    title: t('newTask.title'),
    body,
    buttons: [
      {
        label: t('common.cancel'),
        onClick: () => true,
      },
      {
        label: t('newTask.submit'),
        primary: true,
        onClick: () => {
          void submit();
          // 校验 / 异步写回由 submit 自己决定何时关闭。
          return false;
        },
      },
    ],
    onClose: () => {
      openMenu = null;
    },
  });
  modal.root.classList.add('tend-newtask-modal');
  modal.card.classList.add('tend-newtask-card');

  // 头部左侧强调色浅底「+」图标（关闭按钮沿用 modal.ts 的 ×）。
  const header = modal.card.querySelector<HTMLElement>('.tend-modal-head');
  if (header) {
    const headIcon = createDivIn(doc);
    headIcon.className = 'tend-newtask-headico';
    headIcon.setAttribute('aria-hidden', 'true');
    setIcon(headIcon, PLUS_ICON);
    const heading = header.querySelector<HTMLElement>('.tend-modal-title');
    if (heading) header.insertBefore(headIcon, heading);
    else header.prepend(headIcon);
  }

  // 底部：左侧快捷键提示 + 右侧取消 / 创建任务。
  const footer = modal.card.querySelector<HTMLElement>('.tend-modal-foot');
  if (footer) {
    footer.classList.add('tend-newtask-foot');
    const hint = createSpanIn(doc);
    hint.className = 'tend-newtask-hint';
    const kbdEsc = createElIn(doc, 'kbd');
    kbdEsc.textContent = 'Esc';
    const cancelText = createSpanIn(doc);
    cancelText.textContent = `${t('common.cancel')} ·`;
    const kbdMod = createElIn(doc, 'kbd');
    kbdMod.textContent = '⌘/Ctrl';
    const plus = createSpanIn(doc);
    plus.textContent = '+';
    const kbdEnter = createElIn(doc, 'kbd');
    kbdEnter.textContent = 'Enter';
    const submitText = createSpanIn(doc);
    submitText.textContent = t('newTask.submit');
    hint.append(kbdEsc, cancelText, kbdMod, plus, kbdEnter, submitText);
    footer.prepend(hint);
    const footerButtons = footer.querySelectorAll<HTMLButtonElement>('.tend-modal-btn');
    footerButtons[0]?.setAttribute('data-tend-cancel', '');
    const primary = footer.querySelector<HTMLButtonElement>('.tend-modal-btn-primary');
    if (primary) {
      primary.setAttribute('data-tend-submit', '');
      primary.textContent = `+ ${t('newTask.submit')}`;
    }
  }

  // 点击下拉以外的区域收起菜单。
  modal.root.addEventListener('click', (event) => {
    if (!openMenu) return;
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (!target.closest('.tend-newtask-select, .tend-newtask-tagcontrol')) {
      closeMenu();
    }
  });

  // 点击遮罩时也走 modal 的 onClose；若正在提交，写入失败后仍留在弹框内。
  const handle: NewTaskModalHandle = {
    modal,
    close: () => modal.close(),
  };

  window.setTimeout(() => {
    if (modal.isOpen) titleInput.focus();
  }, 0);

  return handle;
}

function createInLabel(doc: Document, text: string): HTMLElement {
  const label = createSpanIn(doc);
  label.className = 'tend-newtask-label';
  label.textContent = text;
  return label;
}

function createFieldLabel(doc: Document, label: string, opt: string): HTMLElement {
  const wrap = createInLabel(doc, label);
  const tip = createSpanIn(doc);
  tip.className = 'opt';
  tip.textContent = opt;
  wrap.appendChild(tip);
  return wrap;
}

function createField(doc: Document, label: string, opt?: string): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-newtask-field';
  wrap.appendChild(opt ? createFieldLabel(doc, label, opt) : createInLabel(doc, label));
  return wrap;
}

function createSelect(
  doc: Document,
  kind: 'quadrant' | 'project' | 'duration',
  ariaLabel: string,
  withDot: boolean,
): SelectParts {
  const root = createDivIn(doc);
  root.className = 'tend-newtask-select';
  root.setAttribute('data-tend-select', kind);

  const button = createElIn(doc, 'button');
  button.type = 'button';
  button.className = 'tend-newtask-select-btn';
  button.setAttribute('data-tend-select-btn', kind);
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', ariaLabel);

  let dot: HTMLElement | undefined;
  if (withDot) {
    dot = createSpanIn(doc);
    dot.className = 'tend-newtask-dot';
    dot.setAttribute('data-tend-select-dot', kind);
    dot.setAttribute('aria-hidden', 'true');
    button.appendChild(dot);
  }

  const text = createSpanIn(doc);
  text.className = 'tend-newtask-select-text';
  text.setAttribute('data-tend-select-text', kind);
  const caret = createSpanIn(doc);
  caret.className = 'tend-newtask-caret';
  caret.setAttribute('aria-hidden', 'true');
  setIcon(caret, CHEVRON_ICON);
  button.append(text, caret);

  const menu = createDivIn(doc);
  menu.className = 'tend-newtask-menu';
  menu.setAttribute('data-tend-select-menu', kind);
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', ariaLabel);
  menu.hidden = true;

  root.append(button, menu);
  return { root, button, dot, text, menu };
}

function formatDurationShort(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}m`;
  const hours = rounded / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
}

/** 仅为类型引用保留（颜色列表与模型一致时可复用）。 */
export const NEW_TASK_COLOR_IDS = TASK_COLOR_IDS;
