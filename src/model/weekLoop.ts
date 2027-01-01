/**
 * 周待办「计划 vs 实际」闭环纯逻辑（0.8）。
 *
 * 口径：
 * - 计划分钟 = 当天落列任务的 `⏱` 估时总和；
 * - 实际分钟 = 当天已完成任务的 `⏱` 估时总和（没有真实计时字段时的安全口径）；
 * - 每日状态：无计划且无实际 = rest；实际 < 计划 = behind；实际 > 计划 = over；相等 = on。
 */
import type { Task } from './types';
import { buildWeek, type WeekEntry } from './week';

export type WeekLoopDayStatus = 'on' | 'over' | 'behind' | 'rest';

export interface WeekLoopDay {
  date: string;
  weekday: string;
  day: string;
  shortDate: string;
  isToday: boolean;
  entries: WeekEntry[];
  planMinutes: number;
  actualMinutes: number;
  diffMinutes: number;
  status: WeekLoopDayStatus;
  completedCount: number;
  totalCount: number;
}

export interface WeekLoopTotals {
  planMinutes: number;
  actualMinutes: number;
  diffMinutes: number;
  /** 实际 / 计划（0–∞；计划为 0 时为 0）。 */
  completionRate: number;
  completionPercent: number;
  completedCount: number;
  totalCount: number;
}

export interface WeekLoop {
  start: string;
  end: string;
  isoWeek: number;
  isoYear: number;
  days: WeekLoopDay[];
  totals: WeekLoopTotals;
}

function taskMinutes(task: Task): number {
  const minutes = task.estimatedMinutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0
    ? Math.round(minutes)
    : 0;
}

export function dayLoopStatus(planMinutes: number, actualMinutes: number): WeekLoopDayStatus {
  if (planMinutes <= 0 && actualMinutes <= 0) return 'rest';
  if (actualMinutes < planMinutes) return 'behind';
  if (actualMinutes > planMinutes) return 'over';
  return 'on';
}

/** 构建一整周的计划 vs 实际闭环。 */
export function buildWeekLoop(
  tasks: readonly Task[],
  weekStart: string,
  today: string,
): WeekLoop {
  const board = buildWeek(tasks, weekStart, today);
  const days: WeekLoopDay[] = board.columns.map((column) => {
    let planMinutes = 0;
    let actualMinutes = 0;
    let completedCount = 0;
    for (const entry of column.entries) {
      const minutes = taskMinutes(entry.task);
      planMinutes += minutes;
      if (entry.task.status === 'done') {
        actualMinutes += minutes;
        completedCount += 1;
      }
    }
    return {
      date: column.date,
      weekday: column.weekday,
      day: column.day,
      shortDate: column.shortDate,
      isToday: column.isToday,
      entries: column.entries,
      planMinutes,
      actualMinutes,
      diffMinutes: actualMinutes - planMinutes,
      status: dayLoopStatus(planMinutes, actualMinutes),
      completedCount,
      totalCount: column.entries.length,
    };
  });

  const planMinutes = days.reduce((sum, day) => sum + day.planMinutes, 0);
  const actualMinutes = days.reduce((sum, day) => sum + day.actualMinutes, 0);
  const completedCount = days.reduce((sum, day) => sum + day.completedCount, 0);
  const totalCount = days.reduce((sum, day) => sum + day.totalCount, 0);
  const completionRate = planMinutes > 0 ? actualMinutes / planMinutes : 0;
  return {
    start: board.start,
    end: board.end,
    isoWeek: board.isoWeek,
    isoYear: board.isoYear,
    days,
    totals: {
      planMinutes,
      actualMinutes,
      diffMinutes: actualMinutes - planMinutes,
      completionRate,
      completionPercent: Math.round(completionRate * 100),
      completedCount,
      totalCount,
    },
  };
}

/** 小时展示：一位小数，例如 `24.5h` / `0.0h`。 */
export function formatLoopHours(minutes: number): string {
  const hours = Math.max(0, minutes) / 60;
  return `${hours.toFixed(1)}h`;
}

/** 差值展示：带正负号，例如 `-3.5h` / `+1.0h` / `0.0h`。 */
export function formatLoopDiff(minutes: number): string {
  if (minutes === 0) return '0.0h';
  const sign = minutes > 0 ? '+' : '-';
  return `${sign}${(Math.abs(minutes) / 60).toFixed(1)}h`;
}

/** 计算每日对比条宽度（0–100）。 */
export function loopBarPercent(minutes: number, maxMinutes: number): number {
  if (minutes <= 0 || maxMinutes <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((minutes / maxMinutes) * 100)));
}
