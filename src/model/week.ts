/**
 * 周待办（F-44–F-50）的纯逻辑：ISO 周、七天分列、落列口径与标题文案。
 *
 * 数据口径（PRD §5.4 / §6.4，必须严格遵守）：
 * 1. 有 `⏳`（计划日）时只用计划日决定落到哪一列；
 * 2. 没有计划日时，才用 `📅`（截止日）；
 * 3. 两个日期都没有的任务不出现在任何列（但仍在四象限 / 首页统计里算数）。
 *
 * 一条任务只落一列，跨周翻页时按同一口径重新计算，不做任何占位数据。
 * 不读写 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Quadrant, Task } from './types';
import { compareZh } from './collator';
import { addDays, formatDate, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';
import { WEEKDAY_LABELS } from '../i18n/datetime';

/** 列来源：计划日 / 截止日。 */
export type WeekTaskSource = 'scheduled' | 'due';

/** 一列里的一条任务。 */
export interface WeekEntry {
  task: Task;
  /** 落列用的是哪个日期 token。 */
  source: WeekTaskSource;
  /** 实际用于落列的日期。 */
  date: string;
}

/** 七列中的一列。 */
export interface WeekColumn {
  /** `YYYY-MM-DD`。 */
  date: string;
  /** 周一 … 周日。 */
  weekday: string;
  /** 日号，如 `09`（原型列头「周一 09」用）。 */
  day: string;
  /** `11/09`。 */
  shortDate: string;
  /** 是否真实今天。 */
  isToday: boolean;
  entries: WeekEntry[];
}

/** 一整周的看板数据。 */
export interface WeekBoard {
  /** 周一 `YYYY-MM-DD`。 */
  start: string;
  /** 周日 `YYYY-MM-DD`。 */
  end: string;
  /** ISO 周数（1–53）。 */
  isoWeek: number;
  /** ISO 周年（跨年周可能与自然年不同）。 */
  isoYear: number;
  columns: WeekColumn[];
  /** 本周落列任务总数。 */
  total: number;
}

/** 周一 … 周日（显示用，随界面语言）。 */
const WEEKDAY_NAMES: readonly string[] = [
  ...WEEKDAY_LABELS.slice(1),
  WEEKDAY_LABELS[0] ?? '',
];

/** 任务用于落列的日期：`⏳` 优先，其次 `📅`。 */
export function effectiveWeekDate(task: Task): { date: string; source: WeekTaskSource } | null {
  const scheduled = normalizeDay(task.scheduledDate);
  if (scheduled) return { date: scheduled, source: 'scheduled' };
  const due = normalizeDay(task.dueDate);
  if (due) return { date: due, source: 'due' };
  return null;
}

/** 本周周一。 */
export function startOfIsoWeek(value: string): string {
  const parts = parseDate(value);
  if (!parts) return value;
  // weekdayOf: 0=周日 … 6=周六；换算成「距离周一几天」。
  const offset = (weekdayOf(value) + 6) % 7;
  return addDays(formatDate(parts.year, parts.month, parts.day), -offset);
}

/** 周偏移：正数向后、负数向前。 */
export function addWeeks(value: string, weeks: number): string {
  return addDays(value, weeks * 7);
}

/**
 * ISO 8601 周数：包含当年第一个周四的那一周为第 1 周。
 * 跨年周（12 月末 / 1 月初）的周数属于 ISO 周年，可能与自然年不同。
 */
export function isoWeekOf(value: string): { week: number; year: number } {
  const parts = parseDate(value);
  if (!parts) return { week: 1, year: 0 };
  const thursday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const day = (thursday.getUTCDay() + 6) % 7;
  // 移到本周四，用周四所在年份判断 ISO 周年。
  thursday.setUTCDate(thursday.getUTCDate() - day + 3);
  const isoYear = thursday.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstDay = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);
  const week =
    1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000));
  return { week, year: isoYear };
}

/** `11/09`。 */
export function formatShortDate(value: string): string {
  const parts = parseDate(value);
  if (!parts) return value;
  return `${String(parts.month).padStart(2, '0')}/${String(parts.day).padStart(2, '0')}`;
}

/** 周标题里的一行：`第 46 周 · 11/09 – 11/15`。 */
export function formatWeekHeading(board: WeekBoard): string {
  return t('week.heading', {
    week: board.isoWeek,
    start: formatShortDate(board.start),
    end: formatShortDate(board.end),
  });
}

/** 本周项数文案：`本周 7 项`。 */
export function formatWeekCount(total: number): string {
  return t('week.count', { total });
}

/**
 * 按真实任务构建一整周看板。
 *
 * @param tasks     仓库里的全部任务（含已完成）
 * @param weekStart 目标周任意一天，内部会归一到周一
 * @param today     真实今天（`YYYY-MM-DD`），只用于高亮今天列
 */
export function buildWeek(
  tasks: readonly Task[],
  weekStart: string,
  today: string,
): WeekBoard {
  const start = startOfIsoWeek(weekStart);
  const end = addDays(start, 6);
  const { week, year } = isoWeekOf(start);
  const columns: WeekColumn[] = [];
  const byDate = new Map<string, WeekEntry[]>();

  for (let index = 0; index < 7; index++) {
    const date = addDays(start, index);
    const bucket: WeekEntry[] = [];
    byDate.set(date, bucket);
    columns.push({
      date,
      weekday: WEEKDAY_NAMES[index] ?? '',
      day: date.slice(8, 10),
      shortDate: formatShortDate(date),
      isToday: date === today,
      entries: bucket,
    });
  }

  for (const task of tasks) {
    const placed = effectiveWeekDate(task);
    if (!placed) continue;
    const bucket = byDate.get(placed.date);
    if (!bucket) continue;
    bucket.push({ task, source: placed.source, date: placed.date });
  }

  let total = 0;
  for (const column of columns) {
    column.entries.sort(compareEntries);
    total += column.entries.length;
  }

  return { start, end, isoWeek: week, isoYear: year, columns, total };
}

/** 未完成在前，再按象限、估时、标题排序，保证每次渲染稳定。 */
function compareEntries(a: WeekEntry, b: WeekEntry): number {
  const doneA = a.task.status === 'done' ? 1 : 0;
  const doneB = b.task.status === 'done' ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  const qa = quadrantRank(a.task.quadrant);
  const qb = quadrantRank(b.task.quadrant);
  if (qa !== qb) return qa - qb;
  const ea = a.task.estimatedMinutes ?? 0;
  const eb = b.task.estimatedMinutes ?? 0;
  if (ea !== eb) return eb - ea;
  return compareZh(a.task.title, b.task.title);
}

/** 未分类任务排在 Q4 之后。 */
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

function normalizeDay(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}
