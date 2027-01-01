/**
 * 批量结转（M6-4）的纯逻辑：哪些任务该被结转、补丁长什么样。
 *
 * 与日待办里的**展示用**结转（`selectDayTasks` 的 `carryover`，只写「承接自 MM-DD」、
 * 不落盘）分开：本项是一次真实的批量写回，走既有 `updateTask` / 索引。
 *
 * 口径：
 * - 候选 = 未完成，且（逾期 `📅 < 今天` 或今日到期 `📅 == 今天`）；
 * - 结转 = 把**计划日** `⏳` 写成今天，`📅` 截止日原样保留。
 *   保留截止日是因为它是「这件事原本该在什么时候做完」的事实，抹掉就再也算不出
 *   逾期过多久；写入计划日后任务由计划日决定出现在今天，与日待办的 `⏳ == 今天`
 *   主口径一致。
 *
 * 与「承接自 MM-DD」的兼容性：那个标注只在**没有计划日**时出现。结转之后任务
 * 有了计划日，因此展示为今日计划项而不是结转项——这是本项有意的语义变化：
 * 已经显式结转过的任务不该继续顶着「承接自」。
 */
import type { Task } from './types';
import { compareZh } from './collator';
import { isDueToday } from './home';
import { parseDate } from '../storage/date';
import { t } from '../i18n';

/** 一条待结转任务。 */
export interface CarryoverCandidate {
  task: Task;
  /** `overdue` 已逾期；`due-today` 今天到期。 */
  reason: 'overdue' | 'due-today';
}

/** 未完成、且截止日早于今天。 */
export function isOverdue(task: Task, today: string): boolean {
  if (task.status === 'done') return false;
  const due = task.dueDate ?? '';
  if (!parseDate(due) || !parseDate(today)) return false;
  return due < today;
}

/**
 * 列出可批量结转的任务：先逾期（按截止日升序，越久越前），再今日到期。
 *
 * 计划日**已经是今天**的任务不算候选：结转对它是空操作，列进来只会让按钮
 * 看起来一直有活干，点下去却什么都不写（假按钮）。这条过滤同时让「结转完
 * 按钮变灰并显示没有要结转的任务」成为真实状态，而不是靠幂等写回兜着。
 *
 * 排序按「逾期天数」隐含在截止日里，同一天再按标题，保证按钮上的数字稳定。
 */
export function selectCarryoverCandidates(
  tasks: readonly Task[],
  today: string,
): CarryoverCandidate[] {
  const overdue: CarryoverCandidate[] = [];
  const dueToday: CarryoverCandidate[] = [];
  for (const task of tasks) {
    if (task.status === 'done') continue;
    // 计划日已经是今天：结转的补丁值不变，不算候选。
    if (task.scheduledDate === today) continue;
    if (isOverdue(task, today)) overdue.push({ task, reason: 'overdue' });
    else if (isDueToday(task, today)) dueToday.push({ task, reason: 'due-today' });
  }
  const byDue = (a: CarryoverCandidate, b: CarryoverCandidate): number => {
    const da = a.task.dueDate ?? '';
    const db = b.task.dueDate ?? '';
    if (da !== db) return da < db ? -1 : 1;
    return compareZh(a.task.title, b.task.title);
  };
  overdue.sort(byDue);
  dueToday.sort(byDue);
  return [...overdue, ...dueToday];
}

/** 批量结转的写回补丁：只写计划日，不碰截止日 / 状态 / 其它 token。 */
export function carryoverPatch(today: string): { scheduledDate: string } {
  return { scheduledDate: today };
}

/** 按钮文案：`结转逾期 3 项` / `结转到期 2 项` / `结转 5 项`。 */
export function formatCarryoverLabel(candidates: readonly CarryoverCandidate[]): string {
  const total = candidates.length;
  if (!total) return t('carryover.label.none');
  const overdue = candidates.filter((item) => item.reason === 'overdue').length;
  const today = total - overdue;
  if (overdue && today) return t('carryover.label.both', { total, overdue, today });
  if (overdue) return t('carryover.label.overdue', { overdue });
  return t('carryover.label.today', { today });
}

/** 结转完成后的提示文案。 */
export function formatCarryoverResult(carried: number, today: string): string {
  if (!carried) return t('carryover.result.none');
  return t('carryover.result.done', { carried, today });
}
