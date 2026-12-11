/**
 * 收件箱安排面板（M6-1 的「补计划日」+ M6-2 的「移出收件箱」）。
 *
 * 汇总横幅把未处理的收件箱条目列出来后，用户需要一个能把计划日补上去的地方；
 * 这个面板就是那个显式动作：勾选要安排的条目、填计划日，保存时走既有
 * `updateTask` / `moveTask`（不旁路索引、不自己写文件）。
 *
 * 契约：
 * - 只处理用户**显式勾选**的行，没勾的一律不动；
 * - 补计划日只改 `⏳` token，截止日 / 状态 / 其它字段原样保留；
 * - **移出收件箱只发生在「保存安排」这一下**，刚改一个字段时绝不偷偷改路径；
 * - 落点由 `model/inbox.ts` 的 `resolveInboxLanding` 决定（有项目进项目笔记，
 *   没有项目进每日任务目录下的 `YYYY-MM-DD.md`），目录来自设置；
 * - 移动走 `moveTask`：目标追加 + 源删行同一次写回、同一条撤销记录；
 *   端口没有 `moveTask` 时退化为「只补计划日」，不假装移动成功；
 * - 冲突（原文已变、行被挪走、目标已有同文行）直接显示在面板里，不静默跳过。
 */
import { t } from '../i18n';
import type { Project, Task } from '../model/types';
import { isInboxTask, resolveInboxLanding, type InboxLanding } from '../model/inbox';
import { createDatePicker } from './datePicker';
import type { ModalHandle, ModalOptions } from './modal';
import { todayLocal } from '../storage/date';
import { parseNaturalDateInput } from '../model/naturalDate';
import { createDivIn, createElIn, createSpanIn } from './dom';


export interface InboxPlannerDeps {
  doc: Document;
  openModal(options: Omit<ModalOptions, 'container'>): ModalHandle;
  toast(message: string): void;
  repository: {
    updateTask(id: string, patch: Partial<Task>, expectedRaw?: string): Promise<Task>;
    /** 加法接口：目标文件追加 + 源文件删行，一次写回、一条撤销记录。 */
    moveTask?(
      id: string,
      targetPath: string,
      options?: { expectedRaw?: string; patch?: Partial<Task> },
    ): Promise<Task>;
    /** 收件箱路径（用于判断这个任务是不是真的还在收件箱里）。 */
    getInboxPath?(): string;
  };
}

export interface InboxPlannerOptions {
  /** 收件箱里的未完成任务。 */
  tasks: readonly Task[];
  /** 现有项目：把 `#项目/<slug>` 映射到项目笔记。 */
  projects?: readonly Project[];
  /** Tend 根目录，默认 `Tend`。 */
  rootFolder?: string;
  /** 每日任务目录设置；空串表示 `{根目录}/任务`。 */
  dailyTaskFolder?: string;
  /** 今天，默认本地今天。 */
  today?: string;
  /** 保存成功后刷新视图。 */
  onSaved?: () => void;
}

/** 每一行的编辑状态。 */
interface Row {
  task: Task;
  date: string;
  checked: boolean;
  select: HTMLButtonElement;
  picker: ReturnType<typeof createDatePicker>;
  hint: HTMLElement;
}

/**
 * 打开收件箱安排面板。返回模态句柄。
 */
export function openInboxPlanner(
  options: InboxPlannerOptions,
  deps: InboxPlannerDeps,
): ModalHandle {
  const doc = deps.doc;
  const today = options.today ?? todayLocal();
  const projects = options.projects ?? [];
  const rootFolder = options.rootFolder || 'Tend';
  const dailyTaskFolder = options.dailyTaskFolder ?? '';
  const inboxPath = deps.repository.getInboxPath?.() ?? '';

  const body = createDivIn(doc);
  body.className = 'tend-note-form tend-inbox-plan';

  const intro = createElIn(doc, 'p');
  intro.className = 'tend-inbox-plan-intro';
  intro.textContent =
    t('inbox.intro');
  body.appendChild(intro);

  const list = createDivIn(doc);
  list.className = 'tend-inbox-plan-list';
  body.appendChild(list);

  const rows: Row[] = [];

  for (const task of options.tasks) {
    // 预填优先级：计划日 → 截止日 → 今天。只影响打开面板时的框内默认值，
    // 保存前不写回；用户没改预填值就保存时，按「保存安排」显式写入计划日。
    const initialDate = task.scheduledDate?.trim() || task.dueDate?.trim() || today;
    const row = createDivIn(doc);
    row.className = 'tend-inbox-plan-row';
    row.setAttribute('data-tend-inbox-task', task.id);

    const select = createElIn(doc, 'button');
    select.type = 'button';
    select.className = 'tend-inbox-plan-check';
    select.setAttribute('role', 'checkbox');
    select.setAttribute('aria-checked', 'false');
    select.setAttribute('aria-label', t('inbox.selectAria', { title: task.title || t('inbox.untitled') }));
    select.textContent = '';

    const title = createSpanIn(doc);
    title.className = 'tend-inbox-plan-title';
    title.textContent = task.title || t('inbox.untitled');

    const picker = createDatePicker({
      doc,
      label: t('inbox.planLabel', { title: task.title || t('inbox.untitled') }),
      value: initialDate,
      today,
      clearable: true,
      inputClass: 'tend-input tend-inbox-plan-date',
      placeholder: t('inbox.placeholder'),
      inputMode: 'text',
      inputAttributes: { 'data-tend-inbox-date': task.id },
    });
    picker.element.classList.add('tend-inbox-plan-picker');

    const hint = createSpanIn(doc);
    hint.className = 'tend-inbox-plan-hint';

    row.append(select, title, picker.element, hint);
    list.appendChild(row);

    /** 勾选后任务会落到哪里（日期取面板里当前填的值，不是索引里的旧值）。 */
    const landing = (date: string): InboxLanding =>
      resolveInboxLanding(
        { ...task, scheduledDate: date || undefined },
        projects,
        rootFolder,
        today,
        dailyTaskFolder,
      );

    const current: Row = {
      task,
      date: initialDate,
      checked: false,
      select,
      picker,
      hint,
    };
    const sync = (): void => {
      select.setAttribute('aria-checked', current.checked ? 'true' : 'false');
      row.classList.toggle('tend-inbox-plan-on', current.checked);
      if (!current.checked) {
        hint.textContent = '';
        return;
      }
      const target = landing(current.date || today);
      const moves = Boolean(inboxPath) && isInboxTask(task, inboxPath) && target.path !== task.filePath;
      hint.textContent = moves
        ? t('inbox.moveTo', { date: current.date || today, path: target.path })
        : t('inbox.planDate', { date: current.date || today });
      hint.setAttribute('title', hint.textContent);
      if (moves) hint.setAttribute('data-tend-inbox-landing', target.path);
      else hint.removeAttribute('data-tend-inbox-landing');
    };
    rows.push(current);

    select.addEventListener('click', () => {
      current.checked = !current.checked;
      sync();
    });
    picker.input.addEventListener('input', () => {
      current.date = picker.getValue().trim();
      if (current.date && !current.checked) {
        current.checked = true;
        sync();
        return;
      }
      sync();
    });
    sync();
  }

  const error = createElIn(doc, 'p');
  error.className = 'tend-inbox-plan-error';
  error.hidden = true;
  body.appendChild(error);

  if (!options.tasks.length) {
    const empty = createElIn(doc, 'p');
    empty.className = 'tend-inbox-plan-empty';
    empty.textContent = t('inbox.empty');
    body.appendChild(empty);
  }

  const showError = (message: string): void => {
    error.textContent = message;
    error.hidden = false;
  };

  return deps.openModal({
    title: t('inbox.title'),
    subtitle: t('inbox.subtitle', { count: options.tasks.length }),
    width: 620,
    body,
    buttons: [
      { label: t('common.cancel') },
      {
        label: t('inbox.save'),
        primary: true,
        onClick: async () => {
          const picked = rows.filter((row) => row.checked);
          if (!picked.length) {
            showError(t('inbox.selectFirst'));
            return false;
          }
          // 日期框接受与快速添加同一套自然语言；但这里只补计划日（⏳）。
          // 空值仍沿用既有口径：安排到「今天」。
          const resolved = new Map<Row, string>();
          for (const row of picked) {
            const raw = row.date.trim();
            const label = row.task.title || t('inbox.untitled');
            if (!raw) {
              resolved.set(row, today);
              continue;
            }
            const parsed = parseNaturalDateInput(raw, today);
            if (!parsed.ok || !parsed.date) {
              showError(t('inbox.rowError', { label, message: parsed.message ?? t('editor.dateUnknown') }));
              return false;
            }
            if (parsed.dueMarker) {
              showError(
                t('inbox.planOnly', { label }),
              );
              return false;
            }
            resolved.set(row, parsed.date);
          }
          error.hidden = true;

          // ---- 先把要做的动作全部算出来，再逐条写回：任何一条冲突都停在这一条 ----
          const actions = picked.map((row) => {
            const date = resolved.get(row) ?? today;
            const target = landingFor(row, date);
            const patch: Partial<Task> = { scheduledDate: date };
            const canMove =
              typeof deps.repository.moveTask === 'function' &&
              Boolean(inboxPath) &&
              isInboxTask(row.task, inboxPath) &&
              target.path !== row.task.filePath;
            const unchanged = date === row.task.scheduledDate && !canMove;
            return { row, date, patch, target, canMove, unchanged };
          });

          try {
            let moved = 0;
            let dated = 0;
            // 只收集真正执行了的动作所用的计划日；未改动被跳过的不计入。
            const savedDates: string[] = [];
            for (const action of actions) {
              if (action.unchanged) continue;
              if (action.canMove) {
                await deps.repository.moveTask!(action.row.task.id, action.target.path, {
                  expectedRaw: action.row.task.raw,
                  patch: action.patch,
                });
                moved++;
              } else {
                await deps.repository.updateTask(
                  action.row.task.id,
                  action.patch,
                  action.row.task.raw,
                );
                dated++;
              }
              savedDates.push(action.date);
            }
            deps.toast(describeResult(moved, dated, savedDates));
            options.onSaved?.();
            return true;
          } catch (failure) {
            // 失败时留在面板里，让用户看到具体是哪一条冲突
            showError((failure as Error).message);
            return false;
          }
        },
      },
    ],
  });

  /** 落点：日期用面板里填的值。 */
  function landingFor(row: Row, date: string): InboxLanding {
    return resolveInboxLanding(
      { ...row.task, scheduledDate: date || undefined },
      projects,
      rootFolder,
      today,
      dailyTaskFolder,
    );
  }
}

/**
 * 保存后的提示：移出 + 只补计划日都报出来，不把「没动」说成「已安排」。
 *
 * 日期取本次实际写回的计划日（`row.date || today`），不是打开面板时的 today：
 * 同一天只报一次；多个不同计划日按升序并列，避免用当天冒充单一日期。
 */
function describeResult(moved: number, dated: number, dates: readonly string[]): string {
  const parts: string[] = [];
  if (moved) parts.push(t('inbox.moved', { count: moved }));
  if (dated) parts.push(t('inbox.dated', { count: dated }));
  if (!parts.length) return t('inbox.unchanged');
  const planned = [...new Set(dates)].sort();
  if (!planned.length) return parts.join(t('inbox.partsSeparator'));
  return t('inbox.result', {
    parts: parts.join(t('inbox.partsSeparator')),
    dates: planned.join(t('inbox.datesSeparator')),
  });
}
