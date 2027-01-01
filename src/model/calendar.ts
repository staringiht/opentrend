/**
 * 日历视图（F-61–F-65）的纯逻辑：唯一跨数据源聚合的视图。
 *
 * 三源（PRD §6.7，必须同时出现且颜色可辨）：
 * 1. 任务行的 `📅`（截止日）→ 任务（青碧）；
 * 2. `Tend/便签/*.md` 的 `date` frontmatter → 便签（金）；
 * 3. 带 `#里程碑` 的任务行 → 里程碑（紫），日期优先 `📅`，没有时才用 `⏳`。
 *
 * 没有日期的任务不进日历；便签没有合法 `date` 也不进。
 * 便签的 `start` 是唯一真实的钟点来源：任务行没有时间 token，一律进「未定时」块，
 * 不替任何条目伪造钟点。
 *
 * 点条目的跳转目标 = 源笔记路径 + 行号：任务取仓库索引的 0-based 行号；
 * 便签是 frontmatter 文件，定位到第 0 行（文件头）。
 *
 * 不读写 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Note, Quadrant, Task } from './types';
import { compareZh } from './collator';
import { addDays, daysInMonth, formatDate, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';
import {
  monthLabel,
  WEEKDAY_LABELS,
  WEEKDAY_SHORT_LABELS,
} from '../i18n/datetime';

/** 条目来源类型。 */
export type CalendarKind = 'task' | 'note' | 'milestone';

/** 日历里的一条聚合条目。 */
export interface CalendarEntry {
  /** 稳定 id：同一源行在同一天只出现一次。 */
  id: string;
  kind: CalendarKind;
  title: string;
  /** `YYYY-MM-DD`。 */
  date: string;
  /** `HH:mm`；任务行没有钟点，便签取 frontmatter `start`。 */
  time: string | null;
  /** 便签持续分钟数。 */
  durationMinutes?: number;
  done: boolean;
  /** 源笔记相对 vault 的路径。 */
  filePath: string;
  /** 源笔记里的 0-based 行号。 */
  line: number;
  projectId?: string;
  quadrant?: Quadrant;
  /** 便签 id（= 文件路径）。 */
  noteId?: string;
  /** 便签颜色（frontmatter `color`）；任务 / 里程碑没有。 */
  color?: string;
}

/** 三源计数。 */
export interface CalendarCounts {
  task: number;
  note: number;
  milestone: number;
  total: number;
}

/** 月历格。 */
export interface CalendarMonthCell {
  /** `YYYY-MM-DD`；补空为 null。 */
  date: string | null;
  day: number | null;
  isToday: boolean;
  entries: CalendarEntry[];
}

/** 月历数据。 */
export interface CalendarMonth {
  year: number;
  month: number;
  title: string;
  first: string;
  last: string;
  weekdayLabels: readonly string[];
  cells: CalendarMonthCell[];
  counts: CalendarCounts;
}

/** 周历里的一天。 */
export interface CalendarWeekDay {
  date: string;
  weekday: string;
  shortDate: string;
  isToday: boolean;
  entries: CalendarEntry[];
}

/** 周历数据。 */
export interface CalendarWeek {
  start: string;
  end: string;
  isoWeek: number;
  title: string;
  days: CalendarWeekDay[];
  counts: CalendarCounts;
}

/** 日模式的时间块。 */
export interface CalendarTimeBlock {
  /** `HH:00`。 */
  hour: string;
  entries: CalendarEntry[];
}

/** 日模式数据。 */
export interface CalendarDay {
  date: string;
  title: string;
  /** 星期几（`周一` … `周日`）。 */
  weekday: string;
  isToday: boolean;
  /** 有具体钟点的条目，按小时分块、升序。 */
  timed: CalendarTimeBlock[];
  /** 没有钟点的条目（任务 / 里程碑，以及 start 非法的便签）。 */
  untimed: CalendarEntry[];
  counts: CalendarCounts;
}

/** 周一 … 周日（逐日文案，随界面语言）。 */
const WEEKDAYS: readonly string[] = [...WEEKDAY_LABELS.slice(1), WEEKDAY_LABELS[0] ?? ''];
/** 月 / 周日历表头的星期头：原型是单字「一–日」，与逐日 weekday 文案分开。 */
const WEEKDAY_HEADERS: readonly string[] = [
  ...WEEKDAY_SHORT_LABELS.slice(1),
  WEEKDAY_SHORT_LABELS[0] ?? '',
];
const WEEKDAYS_SUN_FIRST: readonly string[] = WEEKDAY_LABELS;

/** 任务行里的里程碑标签（不带 `#`）。 */
export const MILESTONE_TAG = '里程碑';

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normalizeTag(tag: string): string {
  return tag.replace(/^#/, '').trim();
}

function isMilestone(task: Task): boolean {
  return (task.tags ?? []).some((tag) => normalizeTag(tag) === MILESTONE_TAG);
}

function dateOf(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}

/** 便签正文的第一行非空文字，作为日历里的标题。 */
export function noteTitle(note: Note): string {
  const line = (note.content ?? '')
    .split('\n')
    .map((text) => text.trim())
    .find((text) => text.length > 0);
  if (!line) return t('calendar.note.untitled');
  return line.length > 28 ? `${line.slice(0, 28)}…` : line;
}

/**
 * 聚合三源。返回按日期升序、同日按钟点（无钟点在后）排序的扁平列表。
 *
 * @param tasks 仓库里的全部任务（含已完成）
 * @param notes 仓库里的全部便签
 */
export function collectCalendarEntries(
  tasks: readonly Task[],
  notes: readonly Note[],
): CalendarEntry[] {
  const entries: CalendarEntry[] = [];

  for (const task of tasks) {
    const milestone = isMilestone(task);
    // 截止日 📅、计划日 ⏳、完成日 ✅ 都参与日历聚合；同一任务同一天只出现一次。
    const dates = new Set<string>();
    for (const value of [task.dueDate, task.scheduledDate, task.completedAt]) {
      const date = dateOf(value);
      if (date) dates.add(date);
    }
    for (const date of dates) {
      entries.push({
        id: `task:${task.filePath}:${task.line}`,
        kind: milestone ? 'milestone' : 'task',
        title: task.title || t('calendar.task.untitled'),
        date,
        time: null,
        done: task.status === 'done',
        filePath: task.filePath,
        line: task.line,
        projectId: task.projectId,
        quadrant: task.quadrant,
      });
    }
  }

  for (const note of notes) {
    const date = dateOf(note.date);
    if (!date) continue;
    // 便签 frontmatter 没写 `start` 时，仓库会回落到 `00:00`。
    // 持续 0 分钟的 00:00 便签按「未定时」处理，避免伪造一个整点钟点。
    const rawTime = typeof note.startTime === 'string' ? note.startTime : '';
    const duration =
      typeof note.durationMinutes === 'number' && note.durationMinutes > 0
        ? note.durationMinutes
        : undefined;
    const time = TIME_RE.test(rawTime) && !(rawTime === '00:00' && !duration) ? rawTime : null;
    entries.push({
      id: `note:${note.filePath}`,
      kind: 'note',
      title: noteTitle(note),
      date,
      time,
      durationMinutes: duration,
      done: false,
      filePath: note.filePath,
      line: 0,
      noteId: note.id,
      color: note.color,
    });
  }

  return entries.sort(compareEntries);
}

const KIND_ORDER: Record<CalendarKind, number> = { note: 0, milestone: 1, task: 2 };

function compareEntries(a: CalendarEntry, b: CalendarEntry): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.time && b.time && a.time !== b.time) return a.time < b.time ? -1 : 1;
  if (a.time && !b.time) return -1;
  if (!a.time && b.time) return 1;
  if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  return compareZh(a.title, b.title);
}

function groupEntriesByDate(entries: readonly CalendarEntry[]): Map<string, CalendarEntry[]> {
  const map = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const bucket = map.get(entry.date);
    if (bucket) bucket.push(entry);
    else map.set(entry.date, [entry]);
  }
  return map;
}

/** 某一天的条目（升序）。 */
export function entriesOn(entries: readonly CalendarEntry[], date: string): CalendarEntry[] {
  return entries.filter((entry) => entry.date === date).sort(compareEntries);
}

/** 三源计数。 */
export function countByKind(entries: readonly CalendarEntry[]): CalendarCounts {
  const counts: CalendarCounts = { task: 0, note: 0, milestone: 0, total: entries.length };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}

/** 三源中文名（图例 / 无障碍文案）。 */
export function kindLabel(kind: CalendarKind): string {
  switch (kind) {
    case 'task':
      return t('calendar.kind.task');
    case 'note':
      return t('calendar.kind.note');
    case 'milestone':
      return t('calendar.kind.milestone');
  }
}

/** 月份标题：`2026 年 11 月`。 */
export function monthTitle(year: number, month: number): string {
  return t('calendar.monthTitle', { year, month, monthName: monthLabel(month - 1) });
}

/** 月份偏移，跨年进位。 */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function todayMonth(today: string): { year: number; month: number } {
  const parts = parseDate(today);
  return parts ? { year: parts.year, month: parts.month } : { year: 1970, month: 1 };
}

/** 构建某个月的月历（周一起始、补满整行）。 */
export function buildCalendarMonth(
  entries: readonly CalendarEntry[],
  year: number,
  month: number,
  today: string,
): CalendarMonth {
  const first = formatDate(year, month, 1);
  const last = formatDate(year, month, daysInMonth(year, month));
  const leading = (weekdayOf(first) + 6) % 7;
  const cells: CalendarMonthCell[] = [];

  for (let index = 0; index < leading; index++) {
    cells.push({ date: null, day: null, isToday: false, entries: [] });
  }

  const byDate = groupEntriesByDate(entries);
  const monthEntries: CalendarEntry[] = [];
  const totalDays = daysInMonth(year, month);
  for (let day = 1; day <= totalDays; day++) {
    const date = formatDate(year, month, day);
    const dayEntries = (byDate.get(date) ?? []).slice().sort(compareEntries);
    monthEntries.push(...dayEntries);
    cells.push({ date, day, isToday: date === today, entries: dayEntries });
  }

  while (cells.length % 7 !== 0) {
    cells.push({ date: null, day: null, isToday: false, entries: [] });
  }

  return {
    year,
    month,
    title: monthTitle(year, month),
    first,
    last,
    weekdayLabels: WEEKDAY_HEADERS,
    cells,
    counts: countByKind(monthEntries),
  };
}

/** 本周周一。 */
export function startOfWeek(value: string): string {
  const parts = parseDate(value);
  if (!parts) return value;
  const offset = (weekdayOf(value) + 6) % 7;
  return addDays(formatDate(parts.year, parts.month, parts.day), -offset);
}

/** 周偏移。 */
export function addWeeks(value: string, weeks: number): string {
  return addDays(value, weeks * 7);
}

/** `MM/DD`。 */
export function formatShortDate(value: string): string {
  const parts = parseDate(value);
  if (!parts) return value;
  return `${String(parts.month).padStart(2, '0')}/${String(parts.day).padStart(2, '0')}`;
}

/** 星期中文名（按真实日期算）。 */
export function weekdayOfDate(value: string): string {
  return WEEKDAYS_SUN_FIRST[weekdayOf(value)] ?? '';
}

/** 日模式标题：`2026-11-12 周四`。 */
export function formatDayTitle(date: string): string {
  if (!parseDate(date)) return date;
  return t('calendar.dayTitle', {
    date,
    weekday: weekdayOfDate(date),
  });
}

/** 构建一周：7 天、真实今天高亮。 */
export function buildCalendarWeek(
  entries: readonly CalendarEntry[],
  anchor: string,
  today: string,
): CalendarWeek {
  const byDate = groupEntriesByDate(entries);
  const start = startOfWeek(anchor);
  const days: CalendarWeekDay[] = [];
  const weekEntries: CalendarEntry[] = [];
  for (let index = 0; index < 7; index++) {
    const date = addDays(start, index);
    const dayEntries = (byDate.get(date) ?? []).slice().sort(compareEntries);
    weekEntries.push(...dayEntries);
    days.push({
      date,
      weekday: WEEKDAYS[index] ?? '',
      shortDate: formatShortDate(date),
      isToday: date === today,
      entries: dayEntries,
    });
  }
  const end = addDays(start, 6);
  return {
    start,
    end,
    isoWeek: isoWeekOf(start),
    title: `${formatShortDate(start)} – ${formatShortDate(end)}`,
    days,
    counts: countByKind(weekEntries),
  };
}

/** ISO 周数（用于周标题）。 */
export function isoWeekOf(value: string): number {
  const parts = parseDate(value);
  if (!parts) return 1;
  const thursday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const day = (thursday.getUTCDay() + 6) % 7;
  thursday.setUTCDate(thursday.getUTCDate() - day + 3);
  const year = thursday.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  const firstDay = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);
  return (
    1 +
    Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000))
  );
}

/**
 * 构建某一天：有钟点的便签按小时分块，任务 / 里程碑进「未定时」。
 * 不补齐 24 小时空行，也不编造任何钟点。
 */
export function buildCalendarDay(
  entries: readonly CalendarEntry[],
  date: string,
  today: string,
): CalendarDay {
  const dayEntries = entriesOn(entries, date);
  const untimed: CalendarEntry[] = [];
  const blocks = new Map<string, CalendarEntry[]>();

  for (const entry of dayEntries) {
    if (!entry.time) {
      untimed.push(entry);
      continue;
    }
    const hour = `${entry.time.slice(0, 2)}:00`;
    const bucket = blocks.get(hour);
    if (bucket) bucket.push(entry);
    else blocks.set(hour, [entry]);
  }

  const timed = [...blocks.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([hour, list]) => ({ hour, entries: list }));

  return {
    date,
    title: formatDayTitle(date),
    weekday: weekdayOfDate(date),
    isToday: date === today,
    timed,
    untimed,
    counts: countByKind(dayEntries),
  };
}

/** 条目跳转目标：源笔记路径 + 0-based 行号。 */
export function entryTarget(entry: CalendarEntry): { path: string; line: number } {
  return { path: entry.filePath, line: Math.max(0, entry.line) };
}
