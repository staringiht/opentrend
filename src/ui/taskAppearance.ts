/**
 * 任务颜色 / 任务 icon 的共用选择器。
 *
 * 任务颜色可选四套皮肤强调色（暖纸 / 花青 / 青杉 / 黛紫）或自定义十六进制色；
 * 皮肤色按皮肤身份写入 Markdown，显示时跟随当前浅色 / 深色模式。
 * 旧版蓝 / 红 / 橙 / 灰仍可解析、按固定原色显示，但不再出现在选择器里。
 * 选择器只负责界面与选中态，写回统一由调用方走 Repository。
 */
import type { MessageKey } from '../i18n';
import { t } from '../i18n';
import type { ResolvedSkin } from '../skin';
import { readBodyTheme } from '../skin';
import type { TaskColor } from '../model/types';
import {
  LEGACY_TASK_COLOR_HEX,
  TASK_COLOR_ACCENTS,
  TASK_COLOR_IDS,
  isHexTaskColor,
  isLegacyTaskColor,
  isTaskSkinColor,
  normalizeTaskColor,
} from '../model/types';
import { TASK_ICONS, isTaskIconId, taskIconDef } from '../model/taskIcons';
import { sanitizeTaskType } from '../storage/taskLine';
import { applyCssStyles, createDivIn, createElIn, createSpanIn, setIcon } from './dom';
import { bindPopoverDismiss } from './popover';

/** 自定义取色控件的初始颜色（与项目新建里的默认取色一致）。 */
export const DEFAULT_CUSTOM_TASK_COLOR = '#c2410c';

/** 解析任务颜色的实际显示色：皮肤色跟随当前浅 / 深模式，旧四色保持原色。 */
export function taskColorHex(
  color: TaskColor | undefined,
  skin: ResolvedSkin = 'light',
): string | undefined {
  const normalized = normalizeTaskColor(color);
  if (!normalized) return undefined;
  if (isTaskSkinColor(normalized)) return TASK_COLOR_ACCENTS[normalized][skin];
  if (isLegacyTaskColor(normalized)) return LEGACY_TASK_COLOR_HEX[normalized];
  return normalizeTaskColor(normalized);
}

/** 颜色列 / 选项的展示文案：皮肤名、旧色名，或自定义色的十六进制值。 */
export function taskColorLabel(color: TaskColor): string {
  const normalized = normalizeTaskColor(color);
  if (!normalized) return '';
  if (isTaskSkinColor(normalized) || isLegacyTaskColor(normalized)) {
    return t(`taskColor.${normalized}` as MessageKey);
  }
  return normalized;
}

/** 当前视图根节点上的浅 / 深皮肤；没有壳节点时回落到 body 主题。 */
export function currentTaskColorSkin(doc: Document): ResolvedSkin {
  const root = doc.querySelector<HTMLElement>('.tend-root');
  if (root) {
    if (root.classList.contains('tend-skin-dark')) return 'dark';
    if (root.classList.contains('tend-skin-light')) return 'light';
    const attr = root.getAttribute('data-tend-skin');
    if (attr === 'dark' || attr === 'light') return attr;
  }
  return readBodyTheme(doc);
}

/** 创建一个 `input type=color` 自定义取色控件。 */
export function createTaskColorCustomInput(
  doc: Document,
  initial?: string,
): HTMLInputElement {
  const input = createElIn(doc, 'input');
  input.type = 'color';
  input.className = 'tend-task-color-custom-input';
  const normalized = normalizeTaskColor(initial);
  input.value = normalized && isHexTaskColor(normalized) ? normalized : DEFAULT_CUSTOM_TASK_COLOR;
  input.setAttribute('data-tend-task-color-custom', '');
  input.setAttribute('data-tend-field', 'taskColorCustom');
  input.setAttribute('aria-label', t('taskColor.custom'));
  input.setAttribute('title', t('taskColor.custom'));
  return input;
}

export function taskIconLabel(icon: string): string {
  return t(`taskIcon.${icon}` as MessageKey);
}

export interface TaskColorPickerOptions {
  /** 显式指定浅 / 深模式；缺省从当前 `.tend-root` 或 body 主题读取。 */
  skin?: ResolvedSkin;
}

export interface TaskColorPickerHandle {
  element: HTMLElement;
  getValue(): TaskColor | null;
  setValue(value: TaskColor | null): void;
}

export function createTaskColorPicker(
  doc: Document,
  initial: TaskColor | null,
  onChange?: (value: TaskColor | null) => void,
  options: TaskColorPickerOptions = {},
): TaskColorPickerHandle {
  const skin = options.skin ?? currentTaskColorSkin(doc);
  let value: TaskColor | null = normalizeTaskColor(initial) ?? null;
  const wrap = createDivIn(doc);
  wrap.className = 'tend-task-color-picker';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', t('editor.taskColor'));
  wrap.setAttribute('data-tend-task-color-picker', '');
  const buttons: HTMLButtonElement[] = [];
  // 自定义取色：真实的颜色选择控件，跟随皮肤模式但保存用户选出的 hex。
  const customWrap = createElIn(doc, 'label');
  customWrap.className = 'tend-task-color-custom';
  customWrap.setAttribute('title', t('taskColor.custom'));
  const customInput = createTaskColorCustomInput(doc, value ?? undefined);
  customInput.setAttribute('data-tend-color', 'custom');
  customWrap.appendChild(customInput);
  const customText = createSpanIn(doc);
  customText.className = 'tend-task-color-custom-text';
  customText.textContent = t('taskColor.custom');
  customWrap.appendChild(customText);
  const sync = (): void => {
    for (const button of buttons) {
      const id = button.getAttribute('data-tend-task-color') ?? '';
      button.setAttribute('aria-pressed', id === (value ?? '') ? 'true' : 'false');
    }
    const customActive = Boolean(value && isHexTaskColor(value));
    customWrap.classList.toggle('tend-task-color-custom-on', customActive);
    customInput.setAttribute('aria-pressed', customActive ? 'true' : 'false');
    if (value && isHexTaskColor(value)) customInput.value = value;
  };
  const choose = (next: TaskColor | null): void => {
    value = next;
    sync();
    onChange?.(value);
  };
  for (const color of TASK_COLOR_IDS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-task-color-option';
    button.setAttribute('data-tend-task-color', color);
    button.setAttribute('data-tend-color', color);
    button.setAttribute('aria-label', taskColorLabel(color));
    button.setAttribute('title', taskColorLabel(color));
    const swatch = createSpanIn(doc);
    swatch.className = 'tend-task-color-swatch';
    swatch.style.background = taskColorHex(color, skin) ?? '';
    button.appendChild(swatch);
    button.addEventListener('click', () => choose(color));
    wrap.appendChild(button);
    buttons.push(button);
  }
  const applyCustom = (): void => {
    const normalized = normalizeTaskColor(customInput.value);
    if (!normalized || !isHexTaskColor(normalized)) return;
    value = normalized;
    sync();
    onChange?.(value);
  };
  customInput.addEventListener('input', applyCustom);
  customInput.addEventListener('change', applyCustom);
  wrap.appendChild(customWrap);

  const none = createElIn(doc, 'button');
  none.type = 'button';
  none.className = 'tend-task-color-none';
  none.setAttribute('data-tend-task-color', '');
  none.setAttribute('data-tend-color', '');
  none.textContent = t('editor.taskColorNone');
  none.addEventListener('click', () => choose(null));
  wrap.appendChild(none);
  buttons.push(none);
  sync();
  return {
    element: wrap,
    getValue: () => value,
    setValue(next: TaskColor | null): void {
      value = normalizeTaskColor(next) ?? null;
      sync();
    },
  };
}

export interface TaskIconPickerHandle {
  element: HTMLElement;
  getValue(): string | null;
  setValue(value: string | null): void;
}

export function createTaskIconPicker(
  doc: Document,
  initial: string | null,
  onChange?: (value: string | null) => void,
): TaskIconPickerHandle {
  let value: string | null = isTaskIconId(initial) ? initial : null;
  const wrap = createDivIn(doc);
  wrap.className = 'tend-task-icon-picker';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', t('editor.taskIcon'));
  wrap.setAttribute('data-tend-task-icon-picker', '');
  const buttons: HTMLButtonElement[] = [];
  const sync = (): void => {
    for (const button of buttons) {
      const id = button.getAttribute('data-tend-task-icon') ?? '';
      button.setAttribute('aria-pressed', id === (value ?? '') ? 'true' : 'false');
    }
  };
  const choose = (next: string | null): void => {
    value = next;
    sync();
    onChange?.(value);
  };
  for (const option of TASK_ICONS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-task-icon-option';
    button.setAttribute('data-tend-task-icon', option.id);
    button.setAttribute('data-tend-icon', option.id);
    button.setAttribute('aria-label', taskIconLabel(option.id));
    button.setAttribute('title', taskIconLabel(option.id));
    setIcon(button, option.svg);
    button.addEventListener('click', () => choose(option.id));
    wrap.appendChild(button);
    buttons.push(button);
  }
  const none = createElIn(doc, 'button');
  none.type = 'button';
  none.className = 'tend-task-icon-none';
  none.setAttribute('data-tend-task-icon', '');
  none.setAttribute('data-tend-icon', '');
  none.textContent = t('editor.taskIconNone');
  none.addEventListener('click', () => choose(null));
  wrap.appendChild(none);
  buttons.push(none);
  sync();
  return {
    element: wrap,
    getValue: () => value,
    setValue(next: string | null): void {
      value = isTaskIconId(next) ? next : null;
      sync();
    },
  };
}

/** 快速新增用的颜色选择器：无颜色 / 四套皮肤 / 自定义取色，全部用色块表示。 */
export interface TaskColorQuickSelect {
  element: HTMLElement;
  trigger: HTMLButtonElement;
  getValue(): string;
  setValue(value: string): void;
}

/** 快速新增用的图标选择器：无图标 + 固定图标集，全部用图标表示。 */
export interface TaskIconQuickSelect {
  element: HTMLElement;
  trigger: HTMLButtonElement;
  getValue(): string;
  setValue(value: string): void;
}

/** 同时只展开一个快速新增菜单，避免待办清单里颜色 / 图标两个菜单重叠。 */
let activeQuickMenuClose: (() => void) | null = null;

function quickColorSwatch(
  doc: Document,
  color: TaskColor | null,
  skin: ResolvedSkin,
): HTMLSpanElement {
  const swatch = createSpanIn(doc);
  swatch.className = 'tend-task-color-swatch';
  swatch.setAttribute('aria-hidden', 'true');
  if (!color) {
    swatch.classList.add('tend-task-color-swatch-none');
    return swatch;
  }
  const hex = taskColorHex(color, skin);
  if (hex) swatch.style.background = hex;
  else swatch.classList.add('tend-task-color-swatch-none');
  return swatch;
}

function quickIconMark(doc: Document, icon: string | null): HTMLSpanElement {
  const mark = createSpanIn(doc);
  mark.setAttribute('aria-hidden', 'true');
  const def = icon ? taskIconDef(icon) : undefined;
  if (!def) {
    mark.className = 'tend-task-icon-empty';
    return mark;
  }
  mark.className = 'tend-task-icon-mark';
  setIcon(mark, def.svg);
  return mark;
}

/**
 * 把固定定位弹框锚定在 anchor 正下方并与 anchor 左对齐（包含块偏移校正）。
 *
 * Obsidian 的祖先容器可能带 CSS contain / transform，为内部 position: fixed
 * 元素建立新的包含块：样式 left/top 是相对包含块左上角的，而
 * getBoundingClientRect() 是相对视口的。这里先把弹框放到 (0, 0) 并测量它
 * 在视口中的真实原点 origin，再用「目标视口坐标 - origin」写回样式，保证最终
 * 的视口坐标精确落在目标位置上。仅右 / 下溢出视口时做最小幅内收或上翻。
 */
export function positionAnchoredPopover(
  doc: Document,
  anchor: HTMLElement,
  panel: HTMLElement,
): void {
  const view = doc.defaultView;
  const viewportW = view?.innerWidth || 1024;
  const viewportH = view?.innerHeight || 768;
  const margin = 8;

  panel.classList.add('tend-popover-anchored');
  applyCssStyles(panel, { left: '0px', top: '0px' });
  const origin = panel.getBoundingClientRect();
  const panelW = origin.width || panel.offsetWidth || 200;
  const panelH = origin.height || panel.offsetHeight || 160;
  const rect = anchor.getBoundingClientRect();

  let targetLeft = rect.left;
  if (targetLeft + panelW > viewportW - margin) {
    targetLeft = Math.max(margin, viewportW - panelW - margin);
  }
  if (targetLeft < margin) targetLeft = margin;

  let targetTop = rect.bottom + 4;
  if (targetTop + panelH > viewportH - margin) {
    if (rect.top - panelH - 4 >= margin) targetTop = rect.top - panelH - 4;
    else {
      targetTop = Math.max(
        margin,
        Math.min(targetTop, Math.max(margin, viewportH - panelH - margin)),
      );
    }
  }

  applyCssStyles(panel, {
    left: `${Math.round(targetLeft - origin.left)}px`,
    top: `${Math.round(targetTop - origin.top)}px`,
  });
}

/** 快速选择菜单：与共享弹框定位算法一致，锚定触发按钮正下方左对齐。 */
export function positionQuickMenu(doc: Document, trigger: HTMLElement, menu: HTMLElement): void {
  positionAnchoredPopover(doc, trigger, menu);
}

export interface TaskColorQuickSelectOptions {
  /** 自定义取色控件；选中 custom 时显示，色块与当前值同步。 */
  customInput?: HTMLInputElement;
}

export function createTaskColorSelect(
  doc: Document,
  options: TaskColorQuickSelectOptions = {},
): TaskColorQuickSelect {
  const customInput = options.customInput ?? null;
  const wrap = createDivIn(doc);
  wrap.className = 'tend-task-color-select tend-task-quick-select tend-quick-select';
  const trigger = createElIn(doc, 'button');
  trigger.type = 'button';
  trigger.className = 'tend-quick-trigger tend-task-color-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const menu = createDivIn(doc);
  menu.className = 'tend-quick-menu tend-task-color-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', t('editor.taskColor'));
  menu.hidden = true;

  let value = '';
  const optionButtons = new Map<string, HTMLButtonElement>();
  const optionSkins = new Map<string, HTMLSpanElement>();
  let customOptionSwatch: HTMLSpanElement | null = null;

  const customHex = (): TaskColor => {
    const normalized = normalizeTaskColor(customInput?.value ?? '');
    return normalized && isHexTaskColor(normalized) ? normalized : DEFAULT_CUSTOM_TASK_COLOR;
  };

  const optionLabel = (id: string): string => {
    if (id === '') return t('editor.taskColorNone');
    if (id === 'custom') return t('taskColor.custom');
    return taskColorLabel(id as TaskColor);
  };

  const makeOption = (id: string): HTMLButtonElement => {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-task-color-option tend-quick-option';
    button.setAttribute('data-tend-color', id);
    button.setAttribute('data-tend-task-color', id);
    button.setAttribute('role', 'option');
    const label = optionLabel(id);
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    const swatch = quickColorSwatch(
      doc,
      id === '' ? null : id === 'custom' ? customHex() : (id as TaskColor),
      currentTaskColorSkin(doc),
    );
    if (id === 'custom') {
      swatch.classList.add('tend-task-color-swatch-custom');
      customOptionSwatch = swatch;
    } else if (id !== '') {
      optionSkins.set(id, swatch);
    }
    button.appendChild(swatch);
    optionButtons.set(id, button);
    menu.appendChild(button);
    return button;
  };

  makeOption('');
  for (const color of TASK_COLOR_IDS) makeOption(color);
  makeOption('custom');
  wrap.append(trigger, menu);

  const onDocClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (!wrap.isConnected || !target || !wrap.contains(target)) closeMenu();
  };
  const onDocKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    trigger.focus();
  };
  let releasePopoverDismiss: (() => void) | null = null;
  const reposition = (): void => {
    if (!menu.hidden) positionQuickMenu(doc, trigger, menu);
  };

  function closeMenu(): void {
    if (!menu.hidden) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('tend-quick-open');
    }
    doc.removeEventListener('click', onDocClick, true);
    doc.removeEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = null;
    if (activeQuickMenuClose === closeMenu) activeQuickMenuClose = null;
  }

  function openMenu(): void {
    if (activeQuickMenuClose && activeQuickMenuClose !== closeMenu) activeQuickMenuClose();
    sync();
    menu.hidden = false;
    positionQuickMenu(doc, trigger, menu);
    trigger.setAttribute('aria-expanded', 'true');
    wrap.classList.add('tend-quick-open');
    activeQuickMenuClose = closeMenu;
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = bindPopoverDismiss({
      doc,
      el: menu,
      onClose: closeMenu,
      reposition,
    });
  }

  const sync = (): void => {
    const skin = currentTaskColorSkin(doc);
    for (const [id, button] of optionButtons) {
      const selected = id === value;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    }
    for (const [id, swatch] of optionSkins) {
      const hex = taskColorHex(id as TaskColor, skin);
      if (hex) swatch.style.background = hex;
    }
    if (customOptionSwatch) {
      customOptionSwatch.style.background = taskColorHex(customHex(), skin) ?? '';
      customOptionSwatch.classList.remove('tend-task-color-swatch-none');
    }
    const triggerColor: TaskColor | null =
      value === '' ? null : value === 'custom' ? customHex() : (value as TaskColor);
    const label = optionLabel(value);
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('title', label);
    trigger.replaceChildren(quickColorSwatch(doc, triggerColor, skin));
    if (customInput) customInput.hidden = value !== 'custom';
  };

  const choose = (next: string): void => {
    value = optionButtons.has(next) ? next : '';
    sync();
    closeMenu();
    if (value === 'custom') customInput?.focus();
  };

  wrap.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const option = target?.closest<HTMLButtonElement>('[data-tend-color]');
    if (option && wrap.contains(option)) {
      choose(option.getAttribute('data-tend-color') ?? '');
      return;
    }
    if (target?.closest('.tend-quick-trigger')) {
      if (menu.hidden) openMenu();
      else closeMenu();
    }
  });
  wrap.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu();
      trigger.focus();
    }
  });
  if (customInput) {
    const onCustom = (): void => sync();
    customInput.addEventListener('input', onCustom);
    customInput.addEventListener('change', onCustom);
  }
  sync();

  return {
    element: wrap,
    trigger,
    getValue: () => value,
    setValue(next: string): void {
      value = optionButtons.has(next) ? next : '';
      sync();
      closeMenu();
    },
  };
}

/** 任务类型自定义标签图标（纯装饰）。 */
const TASK_TYPE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 5v6l8 8 7-7-8-8H4z"/><circle cx="8" cy="8" r="1.3"/></svg>';

/** 快速新增用的类型自定义标签选择器：默认为空，可选已有标签 / 输入新标签 / 清除。 */
export interface TaskTypeQuickSelect {
  element: HTMLElement;
  trigger: HTMLButtonElement;
  getValue(): string;
  setValue(value: string): void;
  refresh(): void;
}

export interface TaskTypeQuickSelectOptions {
  /** 已有标签候选；可传数组或延迟取值的函数（任务刷新后动态变化）。 */
  types?: readonly string[] | (() => readonly string[]);
}

export function createTaskTypeSelect(
  doc: Document,
  options: TaskTypeQuickSelectOptions = {},
): TaskTypeQuickSelect {
  const resolveTypes = (): string[] => {
    const raw =
      typeof options.types === 'function' ? options.types() : (options.types ?? []);
    const seen = new Set<string>();
    for (const item of raw) {
      const normalized = sanitizeTaskType(item);
      if (normalized) seen.add(normalized);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  };

  const wrap = createDivIn(doc);
  wrap.className = 'tend-task-type-select tend-task-quick-select tend-quick-select';
  const trigger = createElIn(doc, 'button');
  trigger.type = 'button';
  trigger.className = 'tend-quick-trigger tend-task-type-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const menu = createDivIn(doc);
  menu.className = 'tend-quick-menu tend-task-type-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', t('editor.taskType'));
  menu.hidden = true;

  const optionsWrap = createDivIn(doc);
  optionsWrap.className = 'tend-task-type-options';
  const optionButtons: HTMLButtonElement[] = [];
  const inputRow = createDivIn(doc);
  inputRow.className = 'tend-task-type-inputrow';
  const customInput = createElIn(doc, 'input');
  customInput.type = 'text';
  customInput.className = 'tend-input tend-task-type-input';
  customInput.placeholder = t('editor.taskTypePlaceholder');
  customInput.setAttribute('data-tend-type-input', '');
  customInput.setAttribute('data-tend-quick-type-input', '');
  customInput.setAttribute('data-tend-field', 'taskTypeInput');
  customInput.setAttribute('aria-label', t('editor.taskTypeCustom'));
  customInput.setAttribute('autocomplete', 'off');
  const confirmButton = createElIn(doc, 'button');
  confirmButton.type = 'button';
  confirmButton.className = 'tend-task-type-confirm';
  confirmButton.textContent = t('common.confirm');
  confirmButton.setAttribute('data-tend-type-confirm', '');
  confirmButton.setAttribute('aria-label', t('editor.taskTypeCustom'));
  inputRow.append(customInput, confirmButton);
  menu.append(optionsWrap, inputRow);
  wrap.append(trigger, menu);

  let value = '';

  const makeOption = (id: string): HTMLButtonElement => {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-task-type-option tend-quick-option';
    const label = id === '' ? t('editor.taskTypeNone') : id;
    button.setAttribute('data-tend-type-option', id);
    button.setAttribute('data-tend-type', id);
    button.setAttribute('role', 'option');
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.textContent = label;
    optionsWrap.appendChild(button);
    return button;
  };

  const rebuildOptions = (): void => {
    optionsWrap.textContent = '';
    optionButtons.length = 0;
    optionButtons.push(makeOption(''));
    for (const type of resolveTypes()) optionButtons.push(makeOption(type));
  };

  const onDocClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (!wrap.isConnected || !target || !wrap.contains(target)) closeMenu();
  };
  const onDocKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    trigger.focus();
  };
  let releasePopoverDismiss: (() => void) | null = null;
  const reposition = (): void => {
    if (!menu.hidden) positionQuickMenu(doc, trigger, menu);
  };

  function closeMenu(): void {
    if (!menu.hidden) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('tend-quick-open');
    }
    doc.removeEventListener('click', onDocClick, true);
    doc.removeEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = null;
    if (activeQuickMenuClose === closeMenu) activeQuickMenuClose = null;
  }

  const sync = (): void => {
    for (const button of optionButtons) {
      const id = button.getAttribute('data-tend-type-option') ?? '';
      const selected = id === value;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.classList.toggle('is-selected', selected);
    }
    const label = value || t('editor.taskTypeNone');
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('title', label);
    const mark = createSpanIn(doc);
    mark.className = 'tend-task-type-mark';
    setIcon(mark, TASK_TYPE_ICON);
    if (value) {
      const text = createSpanIn(doc);
      text.className = 'tend-task-type-value';
      text.textContent = value;
      trigger.replaceChildren(mark, text);
    } else {
      trigger.replaceChildren(mark);
    }
  };

  const choose = (next: string): void => {
    const normalized = sanitizeTaskType(next);
    value = normalized ?? '';
    sync();
    closeMenu();
  };

  function openMenu(): void {
    if (activeQuickMenuClose && activeQuickMenuClose !== closeMenu) activeQuickMenuClose();
    rebuildOptions();
    sync();
    menu.hidden = false;
    positionQuickMenu(doc, trigger, menu);
    trigger.setAttribute('aria-expanded', 'true');
    wrap.classList.add('tend-quick-open');
    activeQuickMenuClose = closeMenu;
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = bindPopoverDismiss({
      doc,
      el: menu,
      onClose: closeMenu,
      reposition,
    });
  }

  confirmButton.addEventListener('click', (event) => {
    event.stopPropagation();
    choose(customInput.value);
  });
  customInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    choose(customInput.value);
  });

  wrap.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const option = target?.closest<HTMLButtonElement>('[data-tend-type-option]');
    if (option && wrap.contains(option)) {
      choose(option.getAttribute('data-tend-type-option') ?? '');
      return;
    }
    if (target?.closest('.tend-quick-trigger')) {
      if (menu.hidden) openMenu();
      else closeMenu();
    }
  });
  wrap.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu();
      trigger.focus();
    }
  });

  rebuildOptions();
  sync();

  return {
    element: wrap,
    trigger,
    getValue: () => value,
    setValue(next: string): void {
      value = sanitizeTaskType(next) ?? '';
      sync();
      closeMenu();
    },
    refresh(): void {
      rebuildOptions();
      sync();
    },
  };
}

/** 同步快速新增里自定义取色控件的显示状态。 */
export function syncTaskColorCustomVisibility(
  control: TaskColorQuickSelect | HTMLSelectElement,
  customInput: HTMLInputElement,
): void {
  const value = 'getValue' in control ? control.getValue() : control.value;
  customInput.hidden = value !== 'custom';
}

/** 快速新增用的图标选择器：无图标 + 固定图标集。 */
export function createTaskIconSelect(doc: Document): TaskIconQuickSelect {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-task-icon-select tend-task-quick-select tend-quick-select';
  const trigger = createElIn(doc, 'button');
  trigger.type = 'button';
  trigger.className = 'tend-quick-trigger tend-task-icon-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const menu = createDivIn(doc);
  menu.className = 'tend-quick-menu tend-task-icon-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', t('editor.taskIcon'));
  menu.hidden = true;

  let value = '';
  const optionButtons = new Map<string, HTMLButtonElement>();
  const iconLabel = (id: string): string =>
    id === '' ? t('editor.taskIconNone') : taskIconLabel(id);

  const makeOption = (id: string): HTMLButtonElement => {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-task-icon-option tend-quick-option';
    button.setAttribute('data-tend-icon', id);
    button.setAttribute('data-tend-task-icon', id);
    button.setAttribute('role', 'option');
    const label = iconLabel(id);
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.appendChild(quickIconMark(doc, id || null));
    optionButtons.set(id, button);
    menu.appendChild(button);
    return button;
  };

  makeOption('');
  for (const option of TASK_ICONS) makeOption(option.id);
  wrap.append(trigger, menu);

  const onDocClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (!wrap.isConnected || !target || !wrap.contains(target)) closeMenu();
  };
  const onDocKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    trigger.focus();
  };
  let releasePopoverDismiss: (() => void) | null = null;
  const reposition = (): void => {
    if (!menu.hidden) positionQuickMenu(doc, trigger, menu);
  };

  function closeMenu(): void {
    if (!menu.hidden) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('tend-quick-open');
    }
    doc.removeEventListener('click', onDocClick, true);
    doc.removeEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = null;
    if (activeQuickMenuClose === closeMenu) activeQuickMenuClose = null;
  }

  function openMenu(): void {
    if (activeQuickMenuClose && activeQuickMenuClose !== closeMenu) activeQuickMenuClose();
    sync();
    menu.hidden = false;
    positionQuickMenu(doc, trigger, menu);
    trigger.setAttribute('aria-expanded', 'true');
    wrap.classList.add('tend-quick-open');
    activeQuickMenuClose = closeMenu;
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onDocKeyDown, true);
    releasePopoverDismiss?.();
    releasePopoverDismiss = bindPopoverDismiss({
      doc,
      el: menu,
      onClose: closeMenu,
      reposition,
    });
  }

  const sync = (): void => {
    for (const [id, button] of optionButtons) {
      const selected = id === value;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    }
    const label = iconLabel(value);
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('title', label);
    trigger.replaceChildren(quickIconMark(doc, value || null));
  };

  const choose = (next: string): void => {
    value = optionButtons.has(next) ? next : '';
    sync();
    closeMenu();
  };

  wrap.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const option = target?.closest<HTMLButtonElement>('[data-tend-icon]');
    if (option && wrap.contains(option)) {
      choose(option.getAttribute('data-tend-icon') ?? '');
      return;
    }
    if (target?.closest('.tend-quick-trigger')) {
      if (menu.hidden) openMenu();
      else closeMenu();
    }
  });
  wrap.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      closeMenu();
      trigger.focus();
    }
  });
  sync();

  return {
    element: wrap,
    trigger,
    getValue: () => value,
    setValue(next: string): void {
      value = optionButtons.has(next) ? next : '';
      sync();
      closeMenu();
    },
  };
}

type QuickSelectLike = { getValue(): string } | HTMLSelectElement | null;

function quickSelectValue(control: QuickSelectLike): string {
  if (!control) return '';
  return 'getValue' in control ? control.getValue() : control.value;
}

export function readTaskAppearanceSelects(
  colorSelect: QuickSelectLike,
  iconSelect: QuickSelectLike,
  colorCustomInput?: HTMLInputElement | null,
): { taskColor?: TaskColor; taskIcon?: string } {
  const result: { taskColor?: TaskColor; taskIcon?: string } = {};
  const color = quickSelectValue(colorSelect);
  if (color === 'custom') {
    const normalized = normalizeTaskColor(colorCustomInput?.value ?? '');
    if (normalized && isHexTaskColor(normalized)) result.taskColor = normalized;
  } else {
    const normalized = normalizeTaskColor(color);
    if (normalized && (isTaskSkinColor(normalized) || isLegacyTaskColor(normalized))) {
      result.taskColor = normalized;
    }
  }
  const icon = quickSelectValue(iconSelect);
  if (isTaskIconId(icon)) result.taskIcon = icon;
  return result;
}
