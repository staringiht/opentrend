/**
 * 月待办（F-51–F-56）的纯逻辑：周一网格、补空、事件聚合与下钻口径。
 *
 * 数据口径（PRD §5.4 / §6.5，与周待办共用同一个函数）：
 * 1. 有 `⏳`（计划日）时只用计划日；
 * 2. 没有计划日时才用 `📅`（截止日）；
 * 3. 两个日期都没有的任务不进入月视图（仍在四象限 / 首页统计里算数）。
 *
 * 完成 / 逾期永远按仓库当前状态现算，不另存盘：
 * - 完成 = `status === 'done'`；
 * - 逾期 = 未完成且落格日期早于真实今天。
 *
 * 不读写 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Task } from './types';
import { compareZh } from './collator';
import { effectiveWeekDate, type WeekTaskSource } from './week';
import { daysInMonth, formatDate, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';
import {
  monthLabel,
  WEEKDAY_LABELS,
  WEEKDAY_SHORT_LABELS,
} from '../i18n/datetime';

/** 月历格里的一条任务。 */
export interface MonthEntry {
  task: Task;
  /** 落格用的是哪个日期 token。 */
  source: WeekTaskSource;
  /** 实际用于落格的日期。 */
  date: string;
}

/** 月历格。空白补格没有日期与任务。 */
export interface MonthCell {
  /** `YYYY-MM-DD`；补空为 null。 */
  date: string | null;
  /** 当月几号；补空为 null。 */
  day: number | null;
  /** 是否属于当前展示的月份（补空为 false）。 */
  inMonth: boolean;
  /** 是否真实今天（只有当月格可能为 true）。 */
  isToday: boolean;
  entries: MonthEntry[];
}

/** 一整个月的月历数据。 */
export interface MonthGrid {
  year: number;
  /** 1–12。 */
  month: number;
  /** `2026 年 11 月`。 */
  title: string;
  /** 当月第一天 `YYYY-MM-DD`。 */
  first: string;
  /** 当月最后一天 `YYYY-MM-DD`。 */
  last: string;
  /** 周一 … 周日。 */
  weekdayLabels: readonly string[];
  /** 全部格子（含上 / 下月补空），长度 = 行数 × 7。 */
  cells: MonthCell[];
  /** 行数（4–6）。 */
  weeks: number;
  /** 当月落格任务总数。 */
  total: number;
  /** 其中已完成数。 */
  done: number;
  /** 其中未完成且已逾期数。 */
  overdue: number;
}

/** 月历星期头：原型用单字「一–日」，不是「周一–周日」。 */
const WEEKDAYS: readonly string[] = [
  ...WEEKDAY_SHORT_LABELS.slice(1),
  WEEKDAY_SHORT_LABELS[0] ?? '',
];

/** 月份标题：`2026 年 11 月`。 */
export function monthTitle(year: number, month: number): string {
  return t('month.title', { year, month, monthName: monthLabel(month - 1) });
}

/** 标题栏完成数文案：`本月 3 / 10`。 */
export function formatMonthMeta(grid: MonthGrid): string {
  return t('month.meta', { done: grid.done, total: grid.total });
}

/**
 * 月份偏移：`{ year, month }`，跨年自动进位。
 * 用整数月序号运算，避免 `Date` 在 12 月 +1 时的本地时区差异。
 */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/**
 * 构建某个月的月历。
 *
 * @param tasks 仓库里的全部任务（含已完成）
 * @param year  目标年
 * @param month 目标月（1–12）
 * @param today 真实今天（`YYYY-MM-DD`），只用于高亮与逾期判定
 */
export function buildMonth(
  tasks: readonly Task[],
  year: number,
  month: number,
  today: string,
): MonthGrid {
  const firstDate = formatDate(year, month, 1);
  const lastDate = formatDate(year, month, daysInMonth(year, month));
  const leading = (weekdayOf(firstDate) + 6) % 7;
  const dayCount = daysInMonth(year, month);
  const weeks = Math.ceil((leading + dayCount) / 7);

  const byDate = new Map<string, MonthEntry[]>();
  for (let day = 1; day <= dayCount; day++) byDate.set(formatDate(year, month, day), []);

  for (const task of tasks) {
    const placed = effectiveWeekDate(task);
    if (!placed) continue;
    const bucket = byDate.get(placed.date);
    if (!bucket) continue;
    bucket.push({ task, source: placed.source, date: placed.date });
  }

  const cells: MonthCell[] = [];
  // 上月补空灰格：只补格子，不借用上月的任务，也不写死日期。
  for (let index = 0; index < leading; index++) {
    cells.push({ date: null, day: null, inMonth: false, isToday: false, entries: [] });
  }

  let total = 0;
  let done = 0;
  let overdue = 0;
  for (let day = 1; day <= dayCount; day++) {
    const date = formatDate(year, month, day);
    const entries = byDate.get(date) ?? [];
    entries.sort(compareEntries);
    total += entries.length;
    for (const entry of entries) {
      if (entry.task.status === 'done') done++;
      else if (date < today) overdue++;
    }
    cells.push({
      date,
      day,
      inMonth: true,
      isToday: date === today,
      entries,
    });
  }

  // 补满最后一行，网格不留缺口；这些格子不属于当月，也不挂任务。
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, day: null, inMonth: false, isToday: false, entries: [] });
  }

  return {
    year,
    month,
    title: monthTitle(year, month),
    first: firstDate,
    last: lastDate,
    weekdayLabels: WEEKDAYS,
    cells,
    weeks,
    total,
    done,
    overdue,
  };
}

/** 某一天在月历里的条目（下钻用；与格内标记同一份数据）。 */
export function entriesOn(grid: MonthGrid, date: string): MonthEntry[] {
  const cell = grid.cells.find((item) => item.date === date);
  return cell ? [...cell.entries] : [];
}

/** 下钻标题：`11月11日 周三`。 */
export function formatDayTitle(date: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  return t('month.dayTitle', {
    month: monthLabel(parts.month - 1),
    day: parts.day,
    weekday: WEEKDAY_LABELS[weekdayOf(date)] ?? '',
  });
}

/** 下钻里的来源文案。 */
export function sourceLabel(source: WeekTaskSource): string {
  return source === 'scheduled' ? t('month.source.scheduled') : t('month.source.due');
}

/** 下钻统计：`共 3 项 · 已完成 1`。 */
export function formatDaySummary(entries: readonly MonthEntry[]): string {
  const done = entries.filter((entry) => entry.task.status === 'done').length;
  return t('month.daySummary', { total: entries.length, done });
}

/** 格内最多显示的标题条数（F-54）。 */
export const CELL_TITLE_LIMIT = 2;

/** 格内标题与溢出数：前 2 条标题，其余 `+N`。 */
export function cellPreview(entries: readonly MonthEntry[]): {
  titles: MonthEntry[];
  overflow: number;
} {
  return {
    titles: entries.slice(0, CELL_TITLE_LIMIT),
    overflow: Math.max(0, entries.length - CELL_TITLE_LIMIT),
  };
}

/** 未完成在前，再按象限、估时、标题排序，保证每次渲染稳定。 */
function compareEntries(a: MonthEntry, b: MonthEntry): number {
  const doneA = a.task.status === 'done' ? 1 : 0;
  const doneB = b.task.status === 'done' ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  const qa = quadrantRank(a.task);
  const qb = quadrantRank(b.task);
  if (qa !== qb) return qa - qb;
  const ea = a.task.estimatedMinutes ?? 0;
  const eb = b.task.estimatedMinutes ?? 0;
  if (ea !== eb) return eb - ea;
  return compareZh(a.task.title, b.task.title);
}

function quadrantRank(task: Task): number {
  switch (task.quadrant) {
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

/** 供视图计算「今天所在月」。 */
export function todayMonth(today: string): { year: number; month: number } {
  const parts = parseDate(today);
  if (!parts) return { year: 1970, month: 1 };
  return { year: parts.year, month: parts.month };
}
