/**
 * 共享日期选择器：可键入的 `YYYY-MM-DD` 文本框 + 可见月历面板。
 *
 * 为什么不用原生 `<input type="date">`：
 * - 原生控件跟随浏览器 locale（en-US 显示 MM/DD/YYYY），与 Tend 固定
 *   `YYYY-MM-DD` 的存储 / 显示契约冲突（`src/views/project.ts` 早有注释）；
 * - 不同宿主（Obsidian / 测试）对原生日期控件的交互支持不一致。
 *
 * 契约：
 * - 存储值始终是 `YYYY-MM-DD`，点击日历格后写入并派发 `input` / `change`，
 *   让调用方既有的格式校验继续生效；
 * - 文本框保留可键入，既有测试给 `.value` 赋值再 dispatch 仍能工作；
 * - 可选日期通过 `clearable` 显示清除按钮（字段旁 + 面板底部各一枚）；
 * - 面板是真实月历：星期标题 + 当月日期格 + 上 / 下月翻页 + 今天。
 *
 * 同一文档只保留一个展开的面板，避免项目信息里两个日期同时铺开。
 */
import { t } from '../i18n';
import { WEEKDAY_SHORT_LABELS, monthLabel } from '../i18n/datetime';
import {
  daysInMonth,
  formatDate,
  isDateString,
  todayLocal,
  weekdayOf,
} from '../storage/date';
import { setIcon, createDivIn, createElIn, createSpanIn } from './dom';

/** 日期值的来源，便于调用方区分键入 / 点选 / 清空。 */
export type DatePickerChangeSource = 'pick' | 'clear' | 'type';

export interface DatePickerOptions {
  /** 宿主文档。 */
  doc: Document;
  /** 无障碍标签，例如「开始日期」。 */
  label: string;
  /** 初始值；非法值原样显示，交给调用方校验。 */
  value?: string;
  /** 「今天」的判定；测试可注入固定日期。默认本地今天。 */
  today?: string;
  /** 是否显示清除按钮（可选日期用）。 */
  clearable?: boolean;
  /** 输入框附加 class（不影响组件自身样式）。 */
  inputClass?: string;
  /** 占位提示；自然语言入口可写「YYYY-MM-DD 或 明天」。 */
  placeholder?: string;
  /** 输入模式；自然语言入口传 `text`，其它调用方保持默认数字键盘。 */
  inputMode?: string;
  /** 输入框附加属性：`data-tend-field` / `data-tend-date` / `data-tend-goal-date` 等。 */
  inputAttributes?: Record<string, string>;
  /** 清除按钮附加属性，例如 `data-tend-clear`。 */
  clearAttributes?: Record<string, string>;
  /** 点选 / 清空 / 键入后回调；也保留输入框自身的 input/change 事件。 */
  onChange?: (value: string, source: DatePickerChangeSource) => void;
}

export interface DatePickerHandle {
  /** 组件根节点（含字段与面板）。 */
  element: HTMLElement;
  /** 真正承载 `YYYY-MM-DD` 的输入框。 */
  input: HTMLInputElement;
  /** 月历面板。 */
  panel: HTMLElement;
  /** 清除按钮；`clearable` 为 false 时为 null。 */
  clearButton: HTMLButtonElement | null;
  getValue(): string;
  /** 程序化赋值（不派发事件）。 */
  setValue(value: string): void;
  open(): void;
  close(): void;
}

const CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/>' +
  '<path d="M8 3v3M16 3v3M3.5 9.5h17"/></svg>';

const CHEVRON_LEFT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>';

const CHEVRON_RIGHT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>';

/** 每个文档只允许一个展开面板。 */
const ACTIVE_PICKERS = new WeakMap<Document, DatePickerHandle>();

function splitDate(value: string): { year: number; month: number } | null {
  if (!isDateString(value)) return null;
  const [year, month] = value.split('-').map(Number);
  return { year, month };
}

export function createDatePicker(options: DatePickerOptions): DatePickerHandle {
  const doc = options.doc;
  const today =
    options.today && isDateString(options.today) ? options.today : todayLocal();

  const element = createDivIn(doc);
  element.className = 'tend-datepicker';
  element.setAttribute('data-tend-datepicker', '');

  const fieldEl = createDivIn(doc);
  fieldEl.className = 'tend-dp-field';

  const input = createElIn(doc, 'input');
  input.type = 'text';
  input.className = 'tend-dp-input';
  if (options.inputClass) {
    for (const name of options.inputClass.split(/\s+/)) {
      if (name) input.classList.add(name);
    }
  }
  input.placeholder = options.placeholder ?? 'YYYY-MM-DD';
  input.spellcheck = false;
  input.setAttribute('inputmode', options.inputMode ?? 'numeric');
  input.setAttribute('aria-label', options.label);
  input.value = options.value ?? '';
  for (const [name, value] of Object.entries(options.inputAttributes ?? {})) {
    input.setAttribute(name, value);
  }

  const toggle = createElIn(doc, 'button');
  toggle.type = 'button';
  toggle.className = 'tend-dp-toggle';
  toggle.setAttribute('data-tend-dp-toggle', '');
  toggle.setAttribute('aria-label', t('ui.date.open', { label: options.label }));
  toggle.setAttribute('aria-expanded', 'false');
  setIcon(toggle, CALENDAR_ICON);

  let clearButton: HTMLButtonElement | null = null;
  if (options.clearable) {
    clearButton = createElIn(doc, 'button');
    clearButton.type = 'button';
    clearButton.className = 'tend-dp-clear';
    clearButton.setAttribute('data-tend-dp-clear', '');
    clearButton.setAttribute('title', t('ui.date.clear', { label: options.label }));
    clearButton.setAttribute('aria-label', t('ui.date.clear', { label: options.label }));
    clearButton.textContent = '✕';
    for (const [name, value] of Object.entries(options.clearAttributes ?? {})) {
      clearButton.setAttribute(name, value);
    }
  }

  fieldEl.append(input, toggle);
  if (clearButton) fieldEl.appendChild(clearButton);

  // ---- 月历面板 ----
  const panel = createDivIn(doc);
  panel.className = 'tend-dp-panel';
  panel.setAttribute('data-tend-dp-panel', '');
  panel.hidden = true;
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', t('ui.date.calendar', { label: options.label }));

  const head = createDivIn(doc);
  head.className = 'tend-dp-head';

  const prevButton = createElIn(doc, 'button');
  prevButton.type = 'button';
  prevButton.className = 'tend-dp-nav';
  prevButton.setAttribute('data-tend-dp-prev', '');
  prevButton.setAttribute('aria-label', t('ui.date.prevMonth'));
  setIcon(prevButton, CHEVRON_LEFT);

  const title = createSpanIn(doc);
  title.className = 'tend-dp-title';
  title.setAttribute('data-tend-dp-title', '');
  title.setAttribute('aria-live', 'polite');

  const nextButton = createElIn(doc, 'button');
  nextButton.type = 'button';
  nextButton.className = 'tend-dp-nav';
  nextButton.setAttribute('data-tend-dp-next', '');
  nextButton.setAttribute('aria-label', t('ui.date.nextMonth'));
  setIcon(nextButton, CHEVRON_RIGHT);

  head.append(prevButton, title, nextButton);

  const week = createDivIn(doc);
  week.className = 'tend-dp-week';
  for (const label of WEEKDAY_SHORT_LABELS.slice(0, 7)) {
    const cell = createSpanIn(doc);
    cell.className = 'tend-dp-weekday';
    cell.textContent = label;
    week.appendChild(cell);
  }

  const grid = createDivIn(doc);
  grid.className = 'tend-dp-grid';
  grid.setAttribute('data-tend-dp-grid', '');

  const foot = createDivIn(doc);
  foot.className = 'tend-dp-foot';
  const todayButton = createElIn(doc, 'button');
  todayButton.type = 'button';
  todayButton.className = 'tend-dp-footbtn';
  todayButton.setAttribute('data-tend-dp-today', '');
  todayButton.textContent = t('ui.date.today');
  foot.appendChild(todayButton);
  if (clearButton) {
    const panelClear = createElIn(doc, 'button');
    panelClear.type = 'button';
    panelClear.className = 'tend-dp-footbtn';
    panelClear.setAttribute('data-tend-dp-panel-clear', '');
    panelClear.textContent = t('ui.date.clearButton');
    panelClear.addEventListener('click', (event) => {
      event.preventDefault();
      clearValue();
    });
    foot.appendChild(panelClear);
  }

  panel.append(head, week, grid, foot);

  element.append(fieldEl, panel);

  // ---- 视图状态：当前展示的年月 ----
  let view =
    splitDate(input.value.trim()) ??
    splitDate(today) ?? {
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
    };

  const renderGrid = (): void => {
    title.textContent = t('ui.date.monthTitle', {
      year: view.year,
      month: view.month,
      monthName: monthLabel(view.month - 1),
    });
    grid.textContent = '';
    const firstDay = formatDate(view.year, view.month, 1);
    const offset = weekdayOf(firstDay);
    for (let index = 0; index < offset; index += 1) {
      const blank = createSpanIn(doc);
      blank.className = 'tend-dp-blank';
      grid.appendChild(blank);
    }
    const total = daysInMonth(view.year, view.month);
    for (let day = 1; day <= total; day += 1) {
      const value = formatDate(view.year, view.month, day);
      const cell = createElIn(doc, 'button');
      cell.type = 'button';
      cell.className = 'tend-dp-day';
      cell.setAttribute('data-tend-dp-day', value);
      cell.textContent = String(day);
      if (value === today) cell.classList.add('tend-dp-istoday');
      if (value === input.value.trim()) {
        cell.classList.add('tend-dp-selected');
        cell.setAttribute('aria-pressed', 'true');
      }
      cell.addEventListener('click', (event) => {
        event.preventDefault();
        commit(value, 'pick');
      });
      grid.appendChild(cell);
    }
  };

  // 点面板与字段之外的地方收起面板。监听器只在展开期间挂着，关掉就摘除。
  const onDocPointerDown = (event: Event): void => {
    const target = event.target as Node | null;
    if (target && element.contains(target)) return;
    close();
  };

  const close = (): void => {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', onDocPointerDown, true);
    if (ACTIVE_PICKERS.get(doc) === handle) ACTIVE_PICKERS.delete(doc);
  };

  const open = (): void => {
    if (!panel.hidden) return;
    const other = ACTIVE_PICKERS.get(doc);
    if (other && other !== handle) other.close();
    view = splitDate(input.value.trim()) ?? splitDate(today) ?? view;
    renderGrid();
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    doc.addEventListener('pointerdown', onDocPointerDown, true);
    ACTIVE_PICKERS.set(doc, handle);
  };

  /** 程序化写入时会派发 input，别把这次派发再当成「用户键入」回调一遍。 */
  let programmatic = false;

  const dispatchValue = (): void => {
    programmatic = true;
    try {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } finally {
      programmatic = false;
    }
  };

  const commit = (value: string, source: DatePickerChangeSource): void => {
    input.value = value;
    view = splitDate(value) ?? view;
    renderGrid();
    dispatchValue();
    options.onChange?.(value, source);
    close();
  };

  const clearValue = (): void => {
    input.value = '';
    renderGrid();
    dispatchValue();
    options.onChange?.('', 'clear');
    close();
  };

  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (panel.hidden) open();
    else close();
  });
  // 只跟随点击 / 日历按钮展开：模态打开时自动聚焦第一个控件不应顺手铺开面板。
  input.addEventListener('click', () => open());
  input.addEventListener('input', () => {
    if (!panel.hidden) renderGrid();
    // 键入也要通知调用方：设置页原先就是逐键持久化，不能只认点选。
    if (!programmatic) options.onChange?.(input.value.trim(), 'type');
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const value = input.value.trim();
    if (!isDateString(value)) return;
    event.preventDefault();
    commit(value, 'pick');
  });

  prevButton.addEventListener('click', (event) => {
    event.preventDefault();
    view = view.month === 1
      ? { year: view.year - 1, month: 12 }
      : { year: view.year, month: view.month - 1 };
    renderGrid();
  });
  nextButton.addEventListener('click', (event) => {
    event.preventDefault();
    view = view.month === 12
      ? { year: view.year + 1, month: 1 }
      : { year: view.year, month: view.month + 1 };
    renderGrid();
  });
  todayButton.addEventListener('click', (event) => {
    event.preventDefault();
    commit(today, 'pick');
  });
  clearButton?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    clearValue();
  });

  const handle: DatePickerHandle = {
    element,
    input,
    panel,
    clearButton,
    getValue: () => input.value.trim(),
    setValue: (value: string) => {
      input.value = value;
      const next = splitDate(value.trim());
      if (next) view = next;
      renderGrid();
    },
    open,
    close,
  };

  renderGrid();
  return handle;
}
