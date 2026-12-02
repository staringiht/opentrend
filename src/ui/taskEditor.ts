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
 * - 空字符串 / 选择「未分类」「无项目」= 清空对应 token（patch 传 null）。
 */
import type { Project, Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import { parseDate, todayLocal } from '../storage/date';
import { createDatePicker } from './datePicker';
import type { ModalHandle, ModalOptions } from './modal';

/** 编辑器需要的壳能力；只取最小集合，避免和视图层循环依赖。 */
export interface TaskEditorDeps {
  /** 宿主文档（视图传 `container.ownerDocument`，测试可注入）。 */
  doc: Document;
  openModal(options: Omit<ModalOptions, 'container'>): ModalHandle;
  toast(message: string): void;
  repository: {
    updateTask(id: string, patch: Partial<Task>, expectedRaw?: string): Promise<Task>;
  };
}

/** 字段补丁：允许 null（清空 token），调用处再收窄成 `Partial<Task>`。 */
interface TaskPatch {
  dueDate?: string | null;
  scheduledDate?: string | null;
  estimatedMinutes?: number | null;
  projectId?: string | null;
  quadrant?: Quadrant | null;
}

const CUSTOM_PROJECT = '__custom__';

/** 象限在表单里的中文说明，与四象限视图标题一致。 */
const QUADRANT_LABELS: Record<Quadrant, string> = {
  Q1: '重要 · 紧急',
  Q2: '重要 · 不紧急',
  Q3: '不重要 · 紧急',
  Q4: '不重要 · 不紧急',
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
): ModalHandle {
  const doc = deps.doc;
  const body = doc.createElement('div');
  body.className = 'tend-note-form tend-task-editor';

  // ---- 截止日期 ----
  const dueField = field(doc, '截止日期', '留空表示没有截止日（📅）');
  // 可留空：文本框仍可直接键入 YYYY-MM-DD，旁边有共享日历面板。
  const duePicker = createDatePicker({
    doc,
    label: '截止日期',
    value: task.dueDate ?? '',
    today: todayLocal(),
    clearable: true,
    inputClass: 'tend-input',
    inputAttributes: { 'data-tend-field': 'dueDate' },
  });
  const dueInput = duePicker.input;
  const dueError = errorLine(doc, 'dueDate');
  dueField.append(duePicker.element, dueError);

  // ---- 计划日（⏳，独立于截止日 📅） ----
  const scheduledField = field(doc, '计划日', '留空表示没有计划日（⏳）');
  const scheduledPicker = createDatePicker({
    doc,
    label: '计划日',
    value: task.scheduledDate ?? '',
    today: todayLocal(),
    clearable: true,
    inputClass: 'tend-input',
    inputAttributes: { 'data-tend-field': 'scheduledDate' },
  });
  const scheduledInput = scheduledPicker.input;
  const scheduledError = errorLine(doc, 'scheduledDate');
  scheduledField.append(scheduledPicker.element, scheduledError);

  // ---- 预估时长 ----
  const estField = field(doc, '预估时长（分钟）', '正整数；留空清除 ⏱');
  const estInput = doc.createElement('input');
  estInput.type = 'number';
  estInput.className = 'tend-input';
  estInput.min = '1';
  estInput.step = '1';
  estInput.placeholder = '例如 30';
  estInput.value = task.estimatedMinutes === undefined ? '' : String(task.estimatedMinutes);
  estInput.setAttribute('data-tend-field', 'estimatedMinutes');
  estInput.setAttribute('aria-label', '预估时长（分钟）');
  const estError = errorLine(doc, 'estimatedMinutes');
  estField.append(estInput, estError);

  // ---- 所属项目 ----
  const projectField = field(doc, '所属项目', '#项目/<slug>；可清空');
  const projectSelect = doc.createElement('select');
  projectSelect.className = 'tend-select';
  projectSelect.setAttribute('data-tend-field', 'projectId');
  projectSelect.setAttribute('aria-label', '所属项目');
  projectSelect.appendChild(option(doc, NONE_PROJECT, '（无项目）'));
  const known = new Set<string>();
  for (const project of projects) {
    if (known.has(project.slug)) continue;
    known.add(project.slug);
    projectSelect.appendChild(option(doc, project.slug, project.name));
  }
  // 任务自带的 slug 即使还没有项目笔记（`Tend/项目/<slug>.md`）也必须能保留 / 编辑。
  if (task.projectId && !known.has(task.projectId)) {
    known.add(task.projectId);
    projectSelect.appendChild(option(doc, task.projectId, `#项目/${task.projectId}（无项目笔记）`));
  }
  projectSelect.appendChild(option(doc, CUSTOM_PROJECT, '自定义 slug…'));
  projectSelect.value = task.projectId ?? NONE_PROJECT;

  const projectCustom = doc.createElement('input');
  projectCustom.type = 'text';
  projectCustom.className = 'tend-input tend-task-project-custom';
  projectCustom.placeholder = '自定义 slug，例如 验收';
  projectCustom.value = '';
  projectCustom.hidden = true;
  projectCustom.setAttribute('data-tend-field', 'projectCustom');
  projectCustom.setAttribute('aria-label', '自定义项目 slug');
  projectSelect.addEventListener('change', () => {
    const custom = projectSelect.value === CUSTOM_PROJECT;
    projectCustom.hidden = !custom;
    if (custom) projectCustom.focus();
  });
  const projectError = errorLine(doc, 'projectId');
  projectField.append(projectSelect, projectCustom, projectError);

  // ---- 象限 ----
  const quadrantField = field(doc, '象限', '写回 #Q1–#Q4；未分类表示清除');
  const quadrantSelect = doc.createElement('select');
  quadrantSelect.className = 'tend-select';
  quadrantSelect.setAttribute('data-tend-field', 'quadrant');
  quadrantSelect.setAttribute('aria-label', '象限');
  quadrantSelect.appendChild(option(doc, NONE_QUADRANT, '未分类'));
  for (const quadrant of QUADRANTS) {
    quadrantSelect.appendChild(option(doc, quadrant, `${quadrant} · ${QUADRANT_LABELS[quadrant]}`));
  }
  quadrantSelect.value = task.quadrant ?? NONE_QUADRANT;
  const quadrantError = errorLine(doc, 'quadrant');
  quadrantField.append(quadrantSelect, quadrantError);

  body.append(dueField, scheduledField, estField, projectField, quadrantField);

  const resetError = (): void => {
    for (const [input, line] of [
      [dueInput, dueError],
      [scheduledInput, scheduledError],
      [estInput, estError],
      [projectCustom, projectError],
      [quadrantSelect, quadrantError],
    ] as Array<[HTMLElement, HTMLElement]>) {
      input.classList.remove('tend-input-error');
      line.textContent = '';
      line.hidden = true;
    }
  };

  const fail = (input: HTMLElement, line: HTMLElement, message: string): false => {
    input.classList.add('tend-input-error');
    line.textContent = message;
    line.hidden = false;
    input.focus?.();
    return false;
  };

  const submit = (): boolean => {
    resetError();

    // 截止日期
    let dueDate: string | null = null;
    const dueText = dueInput.value.trim();
    if (dueText) {
      if (!parseDate(dueText)) {
        return fail(dueInput, dueError, '日期格式需为 YYYY-MM-DD，例如 2026-03-10');
      }
      dueDate = dueText;
    }

    // 计划日：与截止日各自独立，只读写 ⏳。
    let scheduledDate: string | null = null;
    const scheduledText = scheduledInput.value.trim();
    if (scheduledText) {
      if (!parseDate(scheduledText)) {
        return fail(
          scheduledInput,
          scheduledError,
          '日期格式需为 YYYY-MM-DD，例如 2026-03-10',
        );
      }
      scheduledDate = scheduledText;
    }

    // 估时
    let estimatedMinutes: number | null = null;
    const estText = estInput.value.trim();
    if (estText) {
      const value = Number(estText);
      if (!Number.isInteger(value) || value <= 0) {
        return fail(estInput, estError, '预估时长需为正整数（分钟）');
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
    if (dueDate !== (task.dueDate ?? null)) patch.dueDate = dueDate;
    if (scheduledDate !== (task.scheduledDate ?? null)) {
      patch.scheduledDate = scheduledDate;
    }
    if (estimatedMinutes !== (task.estimatedMinutes ?? null)) {
      patch.estimatedMinutes = estimatedMinutes;
    }
    if (projectId !== (task.projectId ?? null)) patch.projectId = projectId;
    if (quadrant !== (task.quadrant ?? null)) patch.quadrant = quadrant;

    if (Object.keys(patch).length === 0) {
      deps.toast('没有需要保存的改动');
      return true;
    }

    // 显式带上用户手里的整行原文：B3 唯一行 / B4 外部编辑冲突都以此为准。
    void deps.repository
      .updateTask(task.id, patch as Partial<Task>, task.raw)
      .then(() => {
        deps.toast('任务已更新');
        onSaved?.();
      })
      .catch((error: Error) => {
        deps.toast(`保存失败：${error.message}`);
        // 冲突时不关闭模态会让用户以为还能重试；关闭并让视图回到磁盘真实状态。
        onSaved?.();
      });
    return true;
  };

  return deps.openModal({
    title: '编辑任务',
    subtitle: task.title || '（无标题任务）',
    body,
    buttons: [
      { label: '取消' },
      { label: '保存', primary: true, onClick: submit },
    ],
  });
}

function field(doc: Document, label: string, hint?: string): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'tend-field';
  const caption = doc.createElement('span');
  caption.className = 'tend-field-label';
  caption.textContent = label;
  wrap.appendChild(caption);
  if (hint) {
    const small = doc.createElement('small');
    small.className = 'tend-field-hint';
    small.textContent = hint;
    wrap.appendChild(small);
  }
  return wrap;
}

function errorLine(doc: Document, field: string): HTMLElement {
  const line = doc.createElement('small');
  line.className = 'tend-task-error';
  line.setAttribute('data-tend-error', field);
  line.hidden = true;
  return line;
}

function option(doc: Document, value: string, label: string): HTMLOptionElement {
  const element = doc.createElement('option');
  element.value = value;
  element.textContent = label;
  return element;
}
