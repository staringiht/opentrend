/**
 * 已有任务 token 编辑器（B6-B，`📅` / `⏱` / `#项目/<slug>` / `#Qn`）。
 *
 * 原型没有这一屏（`orig-B-topnav.html` 只有快速输入），因此不自造样式：
 * 完全复用通用 `openModal` 与 `.tend-note-form` / `.tend-field` / `.tend-input` /
 * `.tend-select` / `.tend-modal-btn` 这套既定组件。
 *
 * 写回契约（关键）：
 * - 只把「用户真正改过」的字段放进 patch，未改字段绝不出现；
 * - 调用 `updateTask(id, patch, task.raw)` 显式带上用户手里的整行快照，
 *   让 B3（唯一行/唯一 block）与 B4（外部编辑冲突）的校验原样生效；
 * - 空字符串 / 选择「未分类」「无项目」= 清空对应 token（patch 传 null）；
 * - 任务标题不允许清空：空标题就地提示，不写盘；比较前先走存储层同款
 *   `sanitizeTitle`，只改空白 / 换行不算改动。
 */
import type { Project, Quadrant, Task, TaskColor } from '../model/types';
import { QUADRANTS } from '../model/types';
import { isDateString, todayLocal } from '../storage/date';
import { parseNaturalDateInput } from '../model/naturalDate';
import { sanitizeTaskType, sanitizeTitle } from '../storage/taskLine';
import { createDatePicker } from './datePicker';
import type { ModalHandle, ModalOptions } from './modal';
import { t } from '../i18n';
import { createDivIn, createElIn, createSpanIn } from './dom';
import { createTaskColorPicker, createTaskIconPicker } from './taskAppearance';


/** 编辑器需要的壳能力；只取最小集合，避免和视图层循环依赖。 */
export interface TaskEditorDeps {
  /** 宿主文档（视图传 `container.ownerDocument`，测试可注入）。 */
  doc: Document;
  openModal(options: Omit<ModalOptions, 'container'>): ModalHandle;
  toast(message: string): void;
  repository: {
    updateTask(id: string, patch: Partial<Task>, expectedRaw?: string): Promise<Task>;
  };
  /** 库内 Markdown 路径（笔记选择器用）；缺省时只保留已有值。 */
  listMarkdownFiles?: () => Array<{ path: string }>;
  /** 把 wikilink 目标解析成库内路径（打开关联笔记用）。 */
  resolveLink?: (linkpath: string, sourcePath: string) => string | null;
  /** 打开库内笔记（复用已打开标签由宿主负责）。 */
  openFile?: (filePath: string) => Promise<boolean>;
  /** 「今天」；默认本地今天，测试可注入固定日期。 */
  today?: string;
  /** 当前库里已有的自定义类型标签候选（去重排序）。 */
  taskTypes?: readonly string[];
}

/** 打开编辑器的可选行为。 */
export interface TaskEditorOptions {
  /** 从「描述」角标进入时聚焦描述框；铅笔入口保持聚焦标题。 */
  focusDescription?: boolean;
}

/** 字段补丁：允许 null（清空 token），调用处再收窄成 `Partial<Task>`。 */
interface TaskPatch {
  title?: string;
  description?: string | null;
  linkedNote?: string | null;
  dueDate?: string | null;
  scheduledDate?: string | null;
  estimatedMinutes?: number | null;
  projectId?: string | null;
  quadrant?: Quadrant | null;
  taskColor?: TaskColor | null;
  taskIcon?: string | null;
  taskType?: string | null;
}

const CUSTOM_PROJECT = '__custom__';

/** 象限在表单里的中文说明，与四象限视图标题一致。 */
const QUADRANT_LABELS: Record<Quadrant, string> = {
  Q1: t('todo.q1'),
  Q2: t('todo.q2'),
  Q3: t('todo.q3'),
  Q4: t('todo.q4'),
};
const NONE_PROJECT = '';
const NONE_QUADRANT = '';

/**
 * 打开任务编辑器。保存成功后由 `onSaved` 触发视图刷新。
 */
export function openTaskEditor(
  task: Task,
  projects: readonly Project[],
  deps: TaskEditorDeps,
  onSaved?: () => void,
  options: TaskEditorOptions = {},
): ModalHandle {
  const doc = deps.doc;
  const today = deps.today && isDateString(deps.today) ? deps.today : todayLocal();
  const body = createDivIn(doc);
  body.className = 'tend-note-form tend-task-editor';

  // ---- 任务标题（卡片正文的纯文本，最上方） ----
  // 不教快捷语法：标题按纯文本编辑，解析规则仍由存储层决定。
  const titleField = field(doc, t('editor.title'));
  const titleInput = createElIn(doc, 'input');
  titleInput.type = 'text';
  titleInput.className = 'tend-input';
  titleInput.value = task.title;
  titleInput.setAttribute('data-tend-field', 'title');
  titleInput.setAttribute('aria-label', t('editor.title'));
  const titleError = errorLine(doc, 'title');
  titleField.append(titleInput, titleError);

  // ---- 任务描述（行末 `📝「…」`，多行文本，源文件里仍是一行） ----
  // 不教快捷语法：这里只是补充说明，不是标题，也不是一篇新笔记。
  const descriptionField = field(
    doc,
    t('editor.description'),
    t('editor.descriptionHint'),
  );
  const descriptionInput = createElIn(doc, 'textarea');
  descriptionInput.className = 'tend-input tend-textarea';
  descriptionInput.rows = 3;
  descriptionInput.value = task.description ?? '';
  descriptionInput.setAttribute('data-tend-field', 'description');
  descriptionInput.setAttribute('aria-label', t('editor.description'));
  const descriptionError = errorLine(doc, 'description');
  descriptionField.append(descriptionInput, descriptionError);

  // ---- 关联笔记（只选库内已有 Markdown；本版最多 1 篇） ----
  const linkedField = field(doc, t('editor.linkedNote'), t('editor.linkedHint'));
  const picker = createDivIn(doc);
  picker.className = 'tend-note-picker';
  const pickerRow = createDivIn(doc);
  pickerRow.className = 'tend-note-picker-row';

  const linkedInput = createElIn(doc, 'input');
  linkedInput.type = 'text';
  linkedInput.className = 'tend-input';
  linkedInput.placeholder = t('editor.linkedPlaceholder');
  linkedInput.setAttribute('data-tend-field', 'linkedNote');
  linkedInput.setAttribute('aria-label', t('editor.linkedNote'));
  linkedInput.setAttribute('autocomplete', 'off');

  const notes = (deps.listMarkdownFiles?.() ?? [])
    .map((file) => file.path)
    .filter((path) => /\.md$/i.test(path))
    .sort((a, b) => a.localeCompare(b));
  const targetOf = (path: string): string => path.replace(/\.md$/i, '');
  const basenameOf = (path: string): string => {
    const withoutExt = targetOf(path);
    return withoutExt.split('/').pop() ?? withoutExt;
  };
  const basenameCount = new Map<string, number>();
  for (const path of notes) {
    const name = basenameOf(path);
    basenameCount.set(name, (basenameCount.get(name) ?? 0) + 1);
  }
  /** 选择器里显示的短名：同名笔记才带路径，避免“笔记名”看起来一样。 */
  const displayName = (target: string): string =>
    (basenameCount.get(basenameOf(target)) ?? 0) > 1 ? target : basenameOf(target);

  let selectedNote: string | null = task.linkedNote ?? null;

  const linkedSelected = createElIn(doc, 'button');
  linkedSelected.type = 'button';
  linkedSelected.className = 'tend-note-selected';
  linkedSelected.hidden = !selectedNote;
  linkedSelected.textContent = selectedNote ?? '';
  linkedSelected.setAttribute('aria-label', t('editor.openLinked'));

  const linkedOptions = createDivIn(doc);
  linkedOptions.className = 'tend-note-options';
  linkedOptions.hidden = true;
  linkedOptions.setAttribute('role', 'listbox');
  linkedOptions.setAttribute('aria-label', t('editor.markdownNotes'));

  const clearNote = createElIn(doc, 'button');
  clearNote.type = 'button';
  clearNote.className = 'tend-note-clear';
  clearNote.textContent = t('editor.clear');
  clearNote.setAttribute('aria-label', t('editor.clearLinked'));
  clearNote.hidden = !selectedNote;

  const openNote = createElIn(doc, 'button');
  openNote.type = 'button';
  openNote.className = 'tend-note-open';
  openNote.textContent = t('editor.open');
  openNote.setAttribute('aria-label', t('editor.openLinked'));
  openNote.hidden = !selectedNote;

  /** 打开已选关联笔记；失败只提示，不改任务字段。 */
  const openSelectedNote = async (target: string | null): Promise<void> => {
    if (!target) return;
    const path = deps.resolveLink?.(target, task.filePath) ?? null;
    if (!path) {
      deps.toast(t('editor.noteNotFound'));
      return;
    }
    const opened = deps.openFile ? await deps.openFile(path) : false;
    if (!opened) deps.toast(t('editor.noteNotFound'));
  };

  const renderNoteOptions = (query: string): void => {
    linkedOptions.textContent = '';
    const needle = query.trim().toLowerCase();
    const matches = notes
      .filter((path) => !needle || path.toLowerCase().includes(needle))
      .slice(0, 20);
    if (!matches.length) {
      linkedOptions.hidden = true;
      return;
    }
    for (const path of matches) {
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-note-option';
      item.setAttribute('data-tend-note', path);
      const name = createSpanIn(doc);
      name.className = 'tend-note-option-name';
      name.textContent = basenameOf(path);
      const full = createElIn(doc, 'small');
      full.className = 'tend-note-option-path';
      full.textContent = path;
      item.append(name, full);
      item.addEventListener('mousedown', (event) => event.preventDefault());
      item.addEventListener('click', () => {
        selectedNote = targetOf(path);
        linkedInput.value = displayName(selectedNote);
        linkedSelected.textContent = selectedNote;
        linkedSelected.hidden = false;
        clearNote.hidden = false;
        openNote.hidden = false;
        linkedOptions.hidden = true;
      });
      linkedOptions.appendChild(item);
    }
    linkedOptions.hidden = false;
  };

  const syncNoteButtons = (): void => {
    const has = Boolean(selectedNote);
    clearNote.hidden = !has;
    openNote.hidden = !has;
    linkedSelected.hidden = !has;
    linkedSelected.textContent = selectedNote ?? '';
  };

  if (selectedNote) {
    linkedInput.value = displayName(selectedNote);
    linkedSelected.textContent = selectedNote;
  }

  linkedInput.addEventListener('focus', () => renderNoteOptions(''));
  linkedInput.addEventListener('input', () => {
    // 手动输入即视为重新搜索：旧选择先失效，保存时再按唯一匹配收窄。
    selectedNote = null;
    syncNoteButtons();
    renderNoteOptions(linkedInput.value);
  });
  linkedInput.addEventListener('blur', () => {
    // 给选项按钮的 click 留一步；不然点选时列表先消失。
    window.setTimeout(() => {
      linkedOptions.hidden = true;
    }, 120);
  });
  clearNote.addEventListener('click', () => {
    selectedNote = null;
    linkedInput.value = '';
    syncNoteButtons();
    linkedOptions.hidden = true;
    linkedInput.focus();
  });
  openNote.addEventListener('click', () => void openSelectedNote(selectedNote));
  linkedSelected.addEventListener('click', () => void openSelectedNote(selectedNote));

  pickerRow.append(linkedInput, openNote, clearNote);
  picker.append(pickerRow, linkedSelected, linkedOptions);
  const linkedError = errorLine(doc, 'linkedNote');
  linkedField.append(picker, linkedError);

  // ---- 截止日期 ----
  const dueField = field(
    doc,
    t('editor.due'),
    t('editor.dueHint'),
  );
  // 可留空：文本框仍可直接键入 YYYY-MM-DD / 自然语言，旁边有共享日历面板。
  const duePicker = createDatePicker({
    doc,
    label: t('editor.due'),
    value: task.dueDate ?? '',
    today,
    clearable: true,
    inputClass: 'tend-input',
    placeholder: t('editor.duePlaceholder'),
    inputMode: 'text',
    inputAttributes: { 'data-tend-field': 'dueDate' },
  });
  const dueInput = duePicker.input;
  const dueError = errorLine(doc, 'dueDate');
  dueField.append(duePicker.element, dueError);

  // ---- 计划日（⏳，独立于截止日 📅） ----
  const scheduledField = field(
    doc,
    t('editor.scheduled'),
    t('editor.scheduledHint'),
  );
  const scheduledPicker = createDatePicker({
    doc,
    label: t('editor.scheduled'),
    value: task.scheduledDate ?? '',
    today,
    clearable: true,
    inputClass: 'tend-input',
    placeholder: t('editor.duePlaceholder'),
    inputMode: 'text',
    inputAttributes: { 'data-tend-field': 'scheduledDate' },
  });
  const scheduledInput = scheduledPicker.input;
  const scheduledError = errorLine(doc, 'scheduledDate');
  scheduledField.append(scheduledPicker.element, scheduledError);

  // ---- 预估时长 ----
  const estField = field(doc, t('editor.estimate'), t('editor.estimateHint'));
  const estInput = createElIn(doc, 'input');
  estInput.type = 'number';
  estInput.className = 'tend-input';
  estInput.min = '1';
  estInput.step = '1';
  estInput.placeholder = t('editor.estimatePlaceholder');
  estInput.value = task.estimatedMinutes === undefined ? '' : String(task.estimatedMinutes);
  estInput.setAttribute('data-tend-field', 'estimatedMinutes');
  estInput.setAttribute('aria-label', t('editor.estimate'));
  const estError = errorLine(doc, 'estimatedMinutes');
  estField.append(estInput, estError);

  // ---- 所属项目 ----
  const projectField = field(doc, t('editor.project'), t('editor.projectHint'));
  const projectSelect = createElIn(doc, 'select');
  projectSelect.className = 'tend-select';
  projectSelect.setAttribute('data-tend-field', 'projectId');
  projectSelect.setAttribute('aria-label', t('editor.project'));
  projectSelect.appendChild(option(doc, NONE_PROJECT, t('editor.noProject')));
  const known = new Set<string>();
  for (const project of projects) {
    if (known.has(project.slug)) continue;
    known.add(project.slug);
    projectSelect.appendChild(option(doc, project.slug, project.name));
  }
  // 任务自带的 slug 即使还没有项目笔记（`Tend/项目/<slug>.md`）也必须能保留 / 编辑。
  if (task.projectId && !known.has(task.projectId)) {
    known.add(task.projectId);
    projectSelect.appendChild(option(doc, task.projectId, t('editor.noProjectNote', { slug: task.projectId })));
  }
  projectSelect.appendChild(option(doc, CUSTOM_PROJECT, t('editor.customProject')));
  projectSelect.value = task.projectId ?? NONE_PROJECT;

  const projectCustom = createElIn(doc, 'input');
  projectCustom.type = 'text';
  projectCustom.className = 'tend-input tend-task-project-custom';
  projectCustom.placeholder = t('editor.customProjectPlaceholder');
  projectCustom.value = '';
  projectCustom.hidden = true;
  projectCustom.setAttribute('data-tend-field', 'projectCustom');
  projectCustom.setAttribute('aria-label', t('editor.customProjectAria'));
  projectSelect.addEventListener('change', () => {
    const custom = projectSelect.value === CUSTOM_PROJECT;
    projectCustom.hidden = !custom;
    if (custom) projectCustom.focus();
  });
  const projectError = errorLine(doc, 'projectId');
  projectField.append(projectSelect, projectCustom, projectError);

  // ---- 象限 ----
  const quadrantField = field(doc, t('editor.quadrant'), t('editor.quadrantHint'));
  const quadrantSelect = createElIn(doc, 'select');
  quadrantSelect.className = 'tend-select';
  quadrantSelect.setAttribute('data-tend-field', 'quadrant');
  quadrantSelect.setAttribute('aria-label', t('editor.quadrant'));
  quadrantSelect.appendChild(option(doc, NONE_QUADRANT, t('editor.unclassified')));
  for (const quadrant of QUADRANTS) {
    quadrantSelect.appendChild(option(doc, quadrant, `${quadrant} · ${QUADRANT_LABELS[quadrant]}`));
  }
  quadrantSelect.value = task.quadrant ?? NONE_QUADRANT;
  const quadrantError = errorLine(doc, 'quadrant');
  quadrantField.append(quadrantSelect, quadrantError);

  // ---- 任务类型（自定义标签，无默认值；可选已有或输入新标签，留空清除） ----
  const typeField = field(doc, t('editor.taskType'), t('editor.taskTypeHint'));
  const typeWrap = createDivIn(doc);
  typeWrap.className = 'tend-task-type-field';
  const typeInput = createElIn(doc, 'input');
  typeInput.type = 'text';
  typeInput.className = 'tend-input';
  typeInput.placeholder = t('editor.taskTypePlaceholder');
  typeInput.value = sanitizeTaskType(task.taskType) ?? '';
  typeInput.setAttribute('data-tend-field', 'taskType');
  typeInput.setAttribute('aria-label', t('editor.taskType'));
  typeInput.setAttribute('autocomplete', 'off');
  const typeSuggestions = createDivIn(doc);
  typeSuggestions.className = 'tend-task-type-suggestions';
  typeSuggestions.setAttribute('role', 'group');
  typeSuggestions.setAttribute('aria-label', t('editor.taskTypeCustom'));
  const knownTypes = [...new Set(
    (deps.taskTypes ?? [])
      .map((item) => sanitizeTaskType(item))
      .filter((item): item is string => Boolean(item)),
  )].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  for (const type of knownTypes) {
    const suggestion = createElIn(doc, 'button');
    suggestion.type = 'button';
    suggestion.className = 'tend-task-type-suggestion';
    suggestion.setAttribute('data-tend-task-type-option', type);
    suggestion.setAttribute('data-tend-type-option', type);
    suggestion.setAttribute('aria-label', type);
    suggestion.textContent = type;
    suggestion.addEventListener('click', () => {
      typeInput.value = type;
      typeInput.focus();
    });
    typeSuggestions.appendChild(suggestion);
  }
  typeWrap.append(typeInput, typeSuggestions);
  typeField.appendChild(typeWrap);

  // ---- 任务颜色（四套皮肤强调色 / 自定义取色，可清除） ----
  const colorField = field(doc, t('editor.taskColor'));
  let selectedColor: TaskColor | null = task.taskColor ?? null;
  const colorPicker = createTaskColorPicker(doc, selectedColor, (next) => {
    selectedColor = next;
  });
  colorPicker.element.setAttribute('data-tend-field', 'taskColor');
  colorField.appendChild(colorPicker.element);

  // ---- 任务 icon（固定图标集，可清除） ----
  const iconField = field(doc, t('editor.taskIcon'));
  let selectedIcon: string | null = task.taskIcon ?? null;
  const iconPicker = createTaskIconPicker(doc, selectedIcon, (next) => {
    selectedIcon = next;
  });
  iconPicker.element.setAttribute('data-tend-field', 'taskIcon');
  iconField.appendChild(iconPicker.element);

  body.append(
    titleField,
    descriptionField,
    linkedField,
    dueField,
    scheduledField,
    estField,
    projectField,
    quadrantField,
    typeField,
    colorField,
    iconField,
  );

  const resetError = (): void => {
    for (const [input, line] of [
      [titleInput, titleError],
      [descriptionInput, descriptionError],
      [linkedInput, linkedError],
      [dueInput, dueError],
      [scheduledInput, scheduledError],
      [estInput, estError],
      [projectCustom, projectError],
      [quadrantSelect, quadrantError],
    ] as Array<[HTMLElement, HTMLElement]>) {
      input.classList.remove('tend-input-error');
      input.closest('.tend-dp-field')?.classList.remove('tend-dp-error');
      line.textContent = '';
      line.hidden = true;
    }
  };

  const fail = (input: HTMLElement, line: HTMLElement, message: string): false => {
    input.classList.add('tend-input-error');
    input.closest('.tend-dp-field')?.classList.add('tend-dp-error');
    line.textContent = message;
    line.hidden = false;
    input.focus?.();
    return false;
  };

  const submit = (): boolean => {
    resetError();

    // 任务标题：纯文本；空标题就地拦截（不关闭、不写盘）。
    // 与存储层一致先 sanitizeTitle：只改空白 / 换行不算改动。
    const title = sanitizeTitle(titleInput.value);
    if (!title) {
      return fail(titleInput, titleError, t('editor.titleRequired'));
    }

    // 任务描述：多行纯文本；仅空白按空值处理（删除 token）。
    const descriptionText = descriptionInput.value.replace(/\r\n?/g, '\n');
    const description = descriptionText.trim() === '' ? null : descriptionText;

    // 关联笔记：只接受库内已有 Markdown；手动输入时按完整路径或唯一笔记名收窄。
    let linkedNote: string | null = selectedNote;
    if (!linkedNote) {
      const raw = linkedInput.value
        .trim()
        .replace(/^\[\[/, '')
        .replace(/\]\]$/, '')
        .trim();
      if (raw) {
        const wanted = raw.replace(/\.md$/i, '').trim();
        const exact =
          notes.find((path) => targetOf(path) === wanted) ??
          notes.find((path) => targetOf(path).toLowerCase() === wanted.toLowerCase());
        const byName = notes.filter(
          (path) => basenameOf(path).toLowerCase() === wanted.toLowerCase(),
        );
        if (exact) {
          linkedNote = targetOf(exact);
        } else if (byName.length === 1) {
          linkedNote = targetOf(byName[0]);
        } else {
          return fail(
            linkedInput,
            linkedError,
            byName.length > 1 ? t('editor.duplicateNotes') : t('editor.chooseNote'),
          );
        }
      }
    }

    // 截止日期：YYYY-MM-DD 与自然语言共用同一套解析；这里本来就在截止框，
    // 所以即使写了「截止 / 到期」也按截止日处理。
    let dueDate: string | null = null;
    const dueText = dueInput.value.trim();
    if (dueText) {
      const parsed = parseNaturalDateInput(dueText, today);
      if (!parsed.ok || !parsed.date) {
        return fail(dueInput, dueError, parsed.message ?? t('editor.dateUnknown'));
      }
      dueDate = parsed.date;
    }

    // 计划日：与截止日各自独立，只读写 ⏳；这里不接受「截止 / 到期」口径。
    let scheduledDate: string | null = null;
    const scheduledText = scheduledInput.value.trim();
    if (scheduledText) {
      const parsed = parseNaturalDateInput(scheduledText, today);
      if (!parsed.ok || !parsed.date) {
        return fail(
          scheduledInput,
          scheduledError,
          parsed.message ?? t('editor.dateUnknown'),
        );
      }
      if (parsed.dueMarker) {
        return fail(
          scheduledInput,
          scheduledError,
          t('editor.planDateHint'),
        );
      }
      scheduledDate = parsed.date;
    }

    // 估时
    let estimatedMinutes: number | null = null;
    const estText = estInput.value.trim();
    if (estText) {
      const value = Number(estText);
      if (!Number.isInteger(value) || value <= 0) {
        return fail(estInput, estError, t('editor.estimatePositive'));
      }
      estimatedMinutes = value;
    }

    // 项目
    let projectId: string | null = null;
    if (projectSelect.value === CUSTOM_PROJECT) {
      const slug = projectCustom.value.trim().replace(/^#/, '').replace(/^项目\//, '').replace(/\s+/g, '-');
      if (slug) projectId = slug;
    } else if (projectSelect.value !== NONE_PROJECT) {
      projectId = projectSelect.value;
    }

    // 象限
    const quadrant = (quadrantSelect.value || null) as Quadrant | null;

    const patch: TaskPatch = {};
    if (title !== task.title) patch.title = title;
    if (description !== (task.description ?? null)) patch.description = description;
    if (linkedNote !== (task.linkedNote ?? null)) patch.linkedNote = linkedNote;
    if (dueDate !== (task.dueDate ?? null)) patch.dueDate = dueDate;
    if (scheduledDate !== (task.scheduledDate ?? null)) {
      patch.scheduledDate = scheduledDate;
    }
    if (estimatedMinutes !== (task.estimatedMinutes ?? null)) {
      patch.estimatedMinutes = estimatedMinutes;
    }
    if (projectId !== (task.projectId ?? null)) patch.projectId = projectId;
    if (quadrant !== (task.quadrant ?? null)) patch.quadrant = quadrant;
    if (selectedColor !== (task.taskColor ?? null)) patch.taskColor = selectedColor;
    if (selectedIcon !== (task.taskIcon ?? null)) patch.taskIcon = selectedIcon;
    const taskType = sanitizeTaskType(typeInput.value) ?? null;
    if (taskType !== (sanitizeTaskType(task.taskType) ?? null)) {
      patch.taskType = taskType;
    }

    if (Object.keys(patch).length === 0) {
      deps.toast(t('editor.noChanges'));
      return true;
    }

    // 显式带上用户手里的整行原文：B3 唯一行 / B4 外部编辑冲突都以此为准。
    void deps.repository
      .updateTask(task.id, patch as Partial<Task>, task.raw)
      .then(() => {
        deps.toast(t('editor.updated'));
        onSaved?.();
      })
      .catch((error: Error) => {
        deps.toast(t('editor.saveFailed', { error: error.message }));
        // 冲突时不关闭模态会让用户以为还能重试；关闭并让视图回到磁盘真实状态。
        onSaved?.();
      });
    return true;
  };

  const modal = deps.openModal({
    title: t('editor.editTitle'),
    body,
    buttons: [
      { label: t('common.cancel') },
      { label: t('common.save'), primary: true, onClick: submit },
    ],
  });
  if (options.focusDescription) {
    descriptionInput.focus();
    descriptionInput.scrollIntoView?.({ block: 'center' });
  }
  return modal;
}

function field(doc: Document, label: string, hint?: string): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-field';
  const caption = createSpanIn(doc);
  caption.className = 'tend-field-label';
  caption.textContent = label;
  wrap.appendChild(caption);
  if (hint) {
    const small = createElIn(doc, 'small');
    small.className = 'tend-field-hint';
    small.textContent = hint;
    wrap.appendChild(small);
  }
  return wrap;
}

function errorLine(doc: Document, field: string): HTMLElement {
  const line = createElIn(doc, 'small');
  line.className = 'tend-task-error';
  line.setAttribute('data-tend-error', field);
  line.hidden = true;
  return line;
}

function option(doc: Document, value: string, label: string): HTMLOptionElement {
  const element = createElIn(doc, 'option');
  element.value = value;
  element.textContent = label;
  return element;
}
