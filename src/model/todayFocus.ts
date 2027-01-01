/**
 * 今日焦点卡（0.8）的纯逻辑：从今日任务里挑出最重要的 3 件事。
 *
 * 排序口径：未完成优先 → Q1→Q4 象限 → 估时（长在前）/ 日期 / 标题，保证稳定。
 * 预计总时长按估时加总；完成进度按当前展示列表计算。
 */
import type { Quadrant, Task } from './types';
import { compareCodeUnit, compareZh } from './collator';
import { selectDayTasks, type DayEntry, type DayTaskSource } from './day';

export interface TodayFocusItem {
  task: Task;
  source: DayTaskSource;
  carriedFrom?: string;
}

export interface TodayFocusSummary {
  count: number;
  totalMinutes: number;
  completedCount: number;
  percent: number;
}

export interface TodayFocusData {
  today: string;
  /** 完整今日列表（含已完成）。 */
  all: TodayFocusItem[];
  /** 最重要的 3 件事；不足 3 件时即全部。 */
  top: TodayFocusItem[];
  /** 当前焦点列表（Top 3）与完整列表的汇总。 */
  focusSummary: TodayFocusSummary;
  allSummary: TodayFocusSummary;
}

function quadrantRank(quadrant: Quadrant | undefined): number {
  switch (quadrant) {
    case 'Q1':
      return 1;
    case 'Q2':
      return 2;
    case 'Q3':
      return 3;
    case 'Q4':
      return 4;
    default:
      return 5;
  }
}

/** 今日焦点排序：未完成在前，其次 Q1→Q4，再按估时 / 日期 / 标题。 */
export function compareTodayFocus(a: TodayFocusItem, b: TodayFocusItem): number {
  const doneA = a.task.status === 'done' ? 1 : 0;
  const doneB = b.task.status === 'done' ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  const qa = quadrantRank(a.task.quadrant);
  const qb = quadrantRank(b.task.quadrant);
  if (qa !== qb) return qa - qb;
  const ea = a.task.estimatedMinutes ?? 0;
  const eb = b.task.estimatedMinutes ?? 0;
  if (ea !== eb) return eb - ea;
  const dateA = a.task.scheduledDate ?? a.task.dueDate ?? '';
  const dateB = b.task.scheduledDate ?? b.task.dueDate ?? '';
  if (dateA !== dateB) return compareCodeUnit(dateA, dateB);
  return compareZh(a.task.title, b.task.title);
}

/** 汇总一组今日焦点条目。 */
export function summarizeFocusItems(items: readonly TodayFocusItem[]): TodayFocusSummary {
  let totalMinutes = 0;
  let completedCount = 0;
  for (const item of items) {
    totalMinutes += Math.max(0, item.task.estimatedMinutes ?? 0);
    if (item.task.status === 'done') completedCount += 1;
  }
  const count = items.length;
  return {
    count,
    totalMinutes,
    completedCount,
    percent: count > 0 ? Math.round((completedCount / count) * 100) : 0,
  };
}

function toFocusItem(entry: DayEntry): TodayFocusItem {
  return { task: entry.task, source: entry.source, carriedFrom: entry.carriedFrom };
}

/** 构建首页 / 日待办顶部今日焦点卡数据。 */
export function buildTodayFocus(
  tasks: readonly Task[],
  today: string,
  topLimit = 3,
): TodayFocusData {
  const all = selectDayTasks(tasks, today).map(toFocusItem).sort(compareTodayFocus);
  const top = all.slice(0, Math.max(0, topLimit));
  return {
    today,
    all,
    top,
    focusSummary: summarizeFocusItems(top),
    allSummary: summarizeFocusItems(all),
  };
}

/** 只取 Top N 的便捷入口。 */
export function selectTodayFocus(
  tasks: readonly Task[],
  today: string,
  topLimit = 3,
): TodayFocusItem[] {
  return buildTodayFocus(tasks, today, topLimit).top;
}

/** 格式化焦点卡预计总时长：`2h 45m` / `45m` / `2h`。 */
export function formatFocusDuration(minutes: number): string {
  const value = Math.max(0, Math.round(minutes));
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  if (!hours) return `${rest}m`;
  if (!rest) return `${hours}h`;
  return `${hours}h ${rest}m`;
}

/** 根据流程选择当前展示列表。 */
export function focusItemsForMode(
  data: TodayFocusData,
  mode: 'focus' | 'all',
): TodayFocusItem[] {
  return mode === 'all' ? data.all : data.top;
}

/** 焦点卡顶部进度条宽度（0–100）。 */
export function focusPercent(data: TodayFocusData, mode: 'focus' | 'all'): number {
  return (mode === 'all' ? data.allSummary : data.focusSummary).percent;
}
