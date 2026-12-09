/**
 * 待办清单的固定智能列表（本轮）。
 *
 * 只做「从同一份全库任务里挑出未完成项」的纯计算，不新开视图、不引入查询语言。
 * 口径必须复用既有函数，不能在这里另写一套「今天 / 逾期 / 收件箱」定义：
 * - 收件箱 / 逾期：`buildVaultDigest`（与打开库横幅同一份快照）；
 * - 今日：`selectDayTasks` 去掉「结转」部分，并且只留未完成；
 * - 本周：周待办的 `effectiveWeekDate` + `startOfIsoWeek`；
 * - 无日期：新筛选，但「是否在收件箱」仍用 `isInboxTask`。
 */
import type { Task } from './types';
import { addDays, parseDate, todayLocal } from '../storage/date';
import { buildVaultDigest, type VaultDigest } from './attention';
import { selectDayTasks } from './day';
import { effectiveWeekDate, startOfIsoWeek } from './week';
import { isInboxTask } from './inbox';

/** 待办清单顶部的固定列表标识。 */
export type TodoListId = 'quadrants' | 'inbox' | 'today' | 'overdue' | 'nodate' | 'week';

export interface TodoListDefinition {
  id: TodoListId;
  label: string;
}

/** 固定顺序：四象限 → 收件箱 → 今日 → 逾期 → 无日期 → 本周。 */
export const TODO_LISTS: readonly TodoListDefinition[] = [
  { id: 'quadrants', label: '四象限' },
  { id: 'inbox', label: '收件箱' },
  { id: 'today', label: '今日' },
  { id: 'overdue', label: '逾期' },
  { id: 'nodate', label: '无日期' },
  { id: 'week', label: '本周' },
] as const;

/** 判断 data.json 里的值是否是合法列表 id。 */
export function isTodoListId(value: unknown): value is TodoListId {
  return (
    value === 'quadrants' ||
    value === 'inbox' ||
    value === 'today' ||
    value === 'overdue' ||
    value === 'nodate' ||
    value === 'week'
  );
}

/** 非法 / 未选过回落到四象限。 */
export function normalizeTodoListId(value: unknown): TodoListId {
  return isTodoListId(value) ? value : 'quadrants';
}

export function todoListLabel(id: TodoListId): string {
  return TODO_LISTS.find((item) => item.id === id)?.label ?? '四象限';
}

/** 五个智能列表的结果；四象限沿用原宫格，不在这里返回。 */
export interface SmartListBuckets {
  inbox: Task[];
  today: Task[];
  overdue: Task[];
  nodate: Task[];
  week: Task[];
}

function isOpen(task: Task): boolean {
  return task.status !== 'done';
}

/**
 * 今日工作面：计划日是今天；没有计划日时截止日是今天。
 * 不含逾期结转（那些只在「逾期」），也不含今天之前完成 / 未完成项。
 */
export function selectTodayList(tasks: readonly Task[], today: string): Task[] {
  return selectDayTasks(tasks, today)
    .filter((entry) => entry.source !== 'carryover' && entry.task.status !== 'done')
    .map((entry) => entry.task);
}

/**
 * 无日期：未完成，既没有计划日也没有截止日（开始日不算已有日期）。
 * 排除收件箱里的项，避免和「收件箱」重复。
 */
export function selectNoDateList(tasks: readonly Task[], inboxPath: string): Task[] {
  return tasks.filter(
    (task) =>
      isOpen(task) &&
      !normalizeDate(task.scheduledDate) &&
      !normalizeDate(task.dueDate) &&
      !isInboxTask(task, inboxPath),
  );
}

/**
 * 本周：落列日期落在本周一至周日（含两端）。
 * 落列日期与周待办一致：有计划日只用计划日，否则才看截止日。
 */
export function selectWeekList(tasks: readonly Task[], today: string): Task[] {
  const start = startOfIsoWeek(today);
  const end = addDays(start, 6);
  return tasks.filter((task) => {
    if (!isOpen(task)) return false;
    const placed = effectiveWeekDate(task);
    if (!placed) return false;
    return placed.date >= start && placed.date <= end;
  });
}

/** 一次算出全部智能列表，避免视图里各筛各的。 */
export function buildSmartLists(
  tasks: readonly Task[],
  today: string,
  inboxPath: string,
): SmartListBuckets {
  const digest: VaultDigest = buildVaultDigest(tasks, today, inboxPath);
  return {
    inbox: digest.inbox,
    overdue: digest.overdue,
    today: selectTodayList(tasks, today),
    nodate: selectNoDateList(tasks, inboxPath),
    week: selectWeekList(tasks, today),
  };
}

/** 切换条上的数字。四象限按全部未完成任务计数。 */
export function smartListCounts(
  tasks: readonly Task[],
  buckets: SmartListBuckets,
): Record<TodoListId, number> {
  return {
    quadrants: tasks.filter(isOpen).length,
    inbox: buckets.inbox.length,
    today: buckets.today.length,
    overdue: buckets.overdue.length,
    nodate: buckets.nodate.length,
    week: buckets.week.length,
  };
}

/** 空态文案（完整中文句子）。 */
export function smartListEmptyText(id: TodoListId): string {
  switch (id) {
    case 'inbox':
      return '收件箱是空的';
    case 'today':
      return '今天没有未完成任务';
    case 'overdue':
      return '没有逾期任务';
    case 'nodate':
      return '没有未安排日期的任务';
    case 'week':
      return '本周没有未完成任务';
    default:
      return '暂无任务';
  }
}

/** 无日期空态的第二句提示。 */
export function smartListEmptyHint(id: TodoListId): string {
  return id === 'nodate' ? '收件箱里尚未安排的项请到收件箱查看。' : '';
}

/** 列表口径的短说明，放在列表标题的 title 里，不铺成正文。 */
export function smartListHint(id: TodoListId, today: string = todayLocal()): string {
  switch (id) {
    case 'inbox':
      return '收件箱文件里尚未完成的任务';
    case 'today':
      return `计划日是 ${today}，或还没有计划日但截止日是 ${today} 的未完成任务`;
    case 'overdue':
      return '截止日早于今天的未完成任务';
    case 'nodate':
      return '没有计划日、也没有截止日的未完成任务（不含收件箱）';
    case 'week':
      return '计划日 / 截止日落在本周一至周日的未完成任务';
    default:
      return '按重要 / 紧急分区的四象限';
  }
}

function normalizeDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}
