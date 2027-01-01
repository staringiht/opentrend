/**
 * 首页与统计胶囊共用的纯计算：问候语、中文日期、完成度、时间轴几何。
 *
 * 全部是纯函数，不碰 DOM，也不读 storage——视图把 Repository 的结果传进来即可。
 * 这样问候语分档、日期格式、✅ 统计与拖拽吸附都能用单测锁住。
 */
import type { Note, NoteSummary, Project, Task } from './types';
import {
  addDays,
  compareDates,
  formatDate,
  parseDate,
  todayLocal,
  weekdayOf,
} from '../storage/date';
import { t } from '../i18n';
import { WEEKDAY_LABELS as LOCALIZED_WEEKDAYS, monthLabel } from '../i18n/datetime';

// ---------- 问候语（F-14） ----------

/**
 * 按小时给问候语分档。不带用户名；昵称由调用方在设置里单独拼。
 * 边界：5 点前「夜深了」，5–9「早上好」，9–12「上午好」，12–14「中午好」，
 * 14–18「下午好」，18–23「晚上好」，23 点后又是「夜深了」。
 */
export function greetingForHour(hour: number): string {
  if (!Number.isFinite(hour)) return t('greeting.hello');
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h < 5) return t('greeting.lateNight');
  if (h < 9) return t('greeting.morning');
  if (h < 12) return t('greeting.forenoon');
  if (h < 14) return t('greeting.noon');
  if (h < 18) return t('greeting.afternoon');
  if (h < 23) return t('greeting.evening');
  return t('greeting.lateNight');
}

/** 问候语 + 可选昵称。昵称为空时只有问候语本身。 */
export function greetingText(now: Date, nickname?: string): string {
  const base = greetingForHour(now.getHours());
  const name = (nickname ?? '').trim();
  return name ? t('greeting.withName', { greeting: base, name }) : base;
}

// ---------- 日期（F-15） ----------

export const WEEKDAY_LABELS = LOCALIZED_WEEKDAYS;

/** `2026年11月13日 周五`。 */
export function formatChineseDate(now: Date): string {
  return t('date.full', {
    year: now.getFullYear(),
    month: monthLabel(now.getMonth()),
    day: now.getDate(),
    weekday: WEEKDAY_LABELS[now.getDay()],
  });
}

/** `11月13日 周五`，用于时间轴今日列的日期标签（F-19）。 */
export function formatMonthDay(now: Date): string {
  return formatShortDate(todayLocal(now));
}

/** `YYYY-MM-DD` → `11月13日 周五`。 */
export function formatShortDate(date: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  return t('date.short', {
    month: monthLabel(parts.month - 1),
    day: parts.day,
    weekday: WEEKDAY_LABELS[weekdayOf(date)] ?? '',
  });
}

// ---------- 本月 / 本年完成数（F-16） ----------

export interface CompletionPair {
  /** 已完成数（按 ✅ 日期落在本期统计）。 */
  done: number;
  /**
   * 总数 = 本期完成 + 本期到期但仍未完成。
   * 只用任务行里的真实日期，不做任何估算。
   */
  total: number;
}

export interface CompletionSummary {
  month: CompletionPair;
  year: CompletionPair;
}

function inPeriod(date: string | undefined, year: number, month?: number): boolean {
  if (!date) return false;
  const parts = parseDate(date);
  if (!parts) return false;
  if (parts.year !== year) return false;
  return month === undefined || parts.month === month;
}

/**
 * 按任务的 ✅ 完成日统计本月/本年完成数。
 * 分母补上「本期到期（📅）但还没完成」的任务，避免分母永远等于分子。
 */
export function completionSummary(tasks: readonly Task[], now: Date): CompletionSummary {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const summary: CompletionSummary = {
    month: { done: 0, total: 0 },
    year: { done: 0, total: 0 },
  };

  for (const task of tasks) {
    const completedInMonth = inPeriod(task.completedAt, year, month);
    const completedInYear = inPeriod(task.completedAt, year);
    const dueInMonth = !task.completedAt && task.status !== 'done' && inPeriod(task.dueDate, year, month);
    const dueInYear = !task.completedAt && task.status !== 'done' && inPeriod(task.dueDate, year);

    if (completedInMonth) summary.month.done++;
    if (completedInYear) summary.year.done++;
    if (completedInMonth || dueInMonth) summary.month.total++;
    if (completedInYear || dueInYear) summary.year.total++;
  }
  return summary;
}

// ---------- 统计胶囊（F-06） ----------

export interface OverviewCounts {
  /** 便签总数。 */
  notes: number;
  /** 未完成任务数。 */
  openTasks: number;
  /** 进行中项目数。 */
  activeProjects: number;
  /** 今日到期且未完成的任务数。 */
  dueToday: number;
  /** 收藏总数（笔记 + 项目 frontmatter 的 `starred`）。 */
  favorites: number;
}

/** 今日到期：📅 == 今天，且任务未完成。 */
export function isDueToday(task: Task, today: string): boolean {
  return task.status !== 'done' && task.dueDate === today;
}

/**
 * 顶栏胶囊的数字，全部来自 Repository 的实时数据。
 * 收藏数的是笔记与项目 frontmatter 的 `starred`（真实字段，不是占位）。
 * 原型里的「更多」属于工作台入口，仍刻意不做。
 */
export function countOverview(
  tasks: readonly Task[],
  notes: readonly (Note | NoteSummary)[],
  projects: readonly Project[],
  today: string,
): OverviewCounts {
  return {
    notes: notes.length,
    openTasks: tasks.filter((task) => task.status !== 'done').length,
    activeProjects: projects.filter((project) => project.status === 'active').length,
    dueToday: tasks.filter((task) => isDueToday(task, today)).length,
    favorites: notes.filter((note) => note.starred).length +
      projects.filter((project) => project.starred).length,
  };
}

// ---------- 便签时间轴几何（F-18–F-21） ----------

/** 一天 = 1440 分钟。 */
export const MINUTES_PER_DAY = 24 * 60;
/** 每小时在纵轴上的像素高度（36px → 24 小时 864px）。 */
export const HOUR_HEIGHT = 36;
/** 拖拽 / 新建的吸附粒度。 */
export const SNAP_MINUTES = 15;

/** 吸附粒度文案，模态里的提示用。 */
export const SNAP_LABEL = t('note.snap', { minutes: SNAP_MINUTES });
/** 新建便签的默认时长。 */
export const DEFAULT_NOTE_DURATION = 60;
/** 时长上下限（分钟）。 */
export const MIN_NOTE_DURATION = 5;
export const MAX_NOTE_DURATION = 24 * 60;

/** 一天的总像素高度。 */
export const DAY_HEIGHT = 24 * HOUR_HEIGHT;

/** `HH:mm` → 当天分钟数；非法值返回 0。 */
export function timeToMinutes(value: string | undefined): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? '').trim());
  if (!match) return 0;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return 0;
  return hours * 60 + minutes;
}

/** 当天分钟数 → `HH:mm`（跨天时按 24h 取模）。 */
export function minutesToTime(minutes: number): string {
  const value = ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  return `${hours < 10 ? '0' : ''}${hours}:${mins < 10 ? '0' : ''}${mins}`;
}

/** 吸附到最近的 15 分钟，并夹在 [0, 1440) 内。 */
export function snapMinutes(minutes: number, step: number = SNAP_MINUTES): number {
  if (!Number.isFinite(minutes)) return 0;
  const safeStep = Math.max(1, Math.floor(step));
  const snapped = Math.round(minutes / safeStep) * safeStep;
  return Math.max(0, Math.min(MINUTES_PER_DAY - safeStep, snapped));
}

/** 分钟数 → 纵轴百分比。 */
export function minutesToPercent(minutes: number): number {
  return (Math.max(0, Math.min(MINUTES_PER_DAY, minutes)) / MINUTES_PER_DAY) * 100;
}

/** 像素位移 → 分钟位移。`height` 为 0 时回落到 24 小时标准高度。 */
export function pixelsToMinutes(pixels: number, height?: number): number {
  const total = height && height > 0 ? height : DAY_HEIGHT;
  return (pixels / total) * MINUTES_PER_DAY;
}

/** 客户端坐标 → 当天分钟数（用于双击新建、拖拽）。 */
export function pointToMinutes(clientY: number, rectTop: number, rectHeight: number): number {
  return pixelsToMinutes(clientY - rectTop, rectHeight);
}

/** 便签卡在时间轴上的纵向位置与高度（百分比）。 */
export function noteLayout(note: Pick<Note, 'startTime' | 'durationMinutes'>): {
  top: number;
  height: number;
} {
  const start = snapMinutes(timeToMinutes(note.startTime));
  const duration = clampNoteDuration(note.durationMinutes);
  return {
    top: minutesToPercent(start),
    height: (duration / MINUTES_PER_DAY) * 100,
  };
}

/** 便签时长收窄到 [5, 1440]。 */
export function clampNoteDuration(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_NOTE_DURATION;
  return Math.max(MIN_NOTE_DURATION, Math.min(MAX_NOTE_DURATION, Math.round(value as number)));
}

/** 便签卡片的小字：`10:04 · 60 分钟`。 */
export function formatNoteMeta(note: Pick<Note, 'startTime' | 'durationMinutes'>): string {
  return `${note.startTime} · ${t('note.minutes', { minutes: clampNoteDuration(note.durationMinutes) })}`;
}

// ---------- 便签颜色 ----------

export interface NoteColor {
  /** 存进 frontmatter 的值（主题色名，深浅皮肤各自映射）。 */
  id: string;
  label: string;
}

/** 便签可选颜色。用主题色名而非十六进制，深浅两套皮肤自动适配。 */
export const NOTE_COLORS: readonly NoteColor[] = [
  { id: 'sand', label: t('note.color.sand') },
  { id: 'amber', label: t('note.color.amber') },
  { id: 'olive', label: t('note.color.olive') },
  { id: 'rose', label: t('note.color.rose') },
  { id: 'blue', label: t('note.color.blue') },
] as const;

export const DEFAULT_NOTE_COLOR = 'sand';

/** 校验 frontmatter 里的颜色；未知值回落到默认色。 */
export function normalizeNoteColor(value: string | undefined): string {
  return NOTE_COLORS.some((color) => color.id === value) ? (value as string) : DEFAULT_NOTE_COLOR;
}

/** 便签正文的第一行，作为卡片标题。 */
export function noteTitle(content: string): string {
  const firstLine = content.split(/\r?\n/).find((line) => line.trim().length > 0);
  return firstLine ? firstLine.trim() : t('note.unnamed');
}

/** 某天的便签（按开始时间排序）。 */
export function notesForDate(notes: readonly Note[], date: string): Note[] {
  return notes
    .filter((note) => note.date === date)
    .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
}

// ---------- 全部便签列表（0.7.6） ----------

/** 左侧「全部便签」的三段筛选。 */
export type HomeNoteFilter = 'all' | 'today' | 'earlier';

/** 便签正文摘要：首行标题之后的其余内容，压成一行。 */
export function noteSummary(content: string): string {
  const lines = content.split(/\r?\n/);
  const titleIndex = lines.findIndex((line) => line.trim().length > 0);
  if (titleIndex < 0) return '';
  return lines
    .slice(titleIndex + 1)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 便签在列表右侧显示的时间标签（`HH:mm`）。 */
export function noteTimeLabel(note: Pick<Note, 'startTime'>): string {
  return minutesToTime(timeToMinutes(note.startTime));
}

/** 搜索词按标题 + 正文摘要匹配（大小写不敏感）。 */
export function noteMatchesQuery(note: Pick<Note, 'content'>, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = `${noteTitle(note.content)}\n${noteSummary(note.content)}`.toLowerCase();
  return haystack.includes(needle);
}

/** 全部便签排序：日期倒序，同日按开始时间升序。 */
export function compareHomeNotes(a: Note, b: Note): number {
  const byDate = compareDates(b.date, a.date);
  if (byDate !== 0) return byDate;
  return timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
}

/** 按搜索词与 all/today/earlier 筛选后排序。 */
export function filterHomeNotes(
  notes: readonly Note[],
  today: string,
  query = '',
  filter: HomeNoteFilter = 'all',
): Note[] {
  const needle = query.trim().toLowerCase();
  return notes
    .filter((note) => {
      if (filter === 'today' && note.date !== today) return false;
      if (filter === 'earlier' && compareDates(note.date, today) >= 0) return false;
      if (needle && !noteMatchesQuery(note, needle)) return false;
      return true;
    })
    .sort(compareHomeNotes);
}

export interface HomeNoteGroup {
  date: string;
  notes: Note[];
}

/** 把已排序的便签按日期分组（保持输入顺序）。 */
export function groupHomeNotes(notes: readonly Note[]): HomeNoteGroup[] {
  const groups: HomeNoteGroup[] = [];
  for (const note of notes) {
    const last = groups[groups.length - 1];
    if (last && last.date === note.date) last.notes.push(note);
    else groups.push({ date: note.date, notes: [note] });
  }
  return groups;
}

/** 分组标题：今天 / 昨天 / 更早日期（带星期，全部走 i18n）。 */
export function noteGroupLabel(date: string, today: string): string {
  if (date === today) return t('home.notes.group.today');
  if (date === addDays(today, -1)) return t('home.notes.group.yesterday');
  return formatShortDate(date);
}

/** 便签日期相对今天的关系：用于时间线标题旁的标签与红线显隐。 */
export function dateRelation(date: string, today: string): 'today' | 'past' | 'future' {
  if (date === today) return 'today';
  return compareDates(date, today) < 0 ? 'past' : 'future';
}

/** 今天的日期字符串，透出给视图统一用法。 */
export function todayOf(now: Date): string {
  return todayLocal(now);
}

/** 给日期加减天（时间轴翻日预留，本阶段只显示今天）。 */
export function shiftDay(date: string, days: number): string {
  return addDays(date, days);
}

/** 周几（0=周日），便签日期标签用。 */
export function weekdayLabel(date: string): string {
  return WEEKDAY_LABELS[weekdayOf(date)] ?? '';
}

/** 当前时间在时间轴上的百分比（F-20）。 */
export function nowLinePercent(now: Date): number {
  return minutesToPercent(now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60);
}

/** 当前时间胶囊文案 `HH:mm`。 */
export function nowLabel(now: Date): string {
  const pad = (value: number): string => (value < 10 ? `0${value}` : String(value));
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 生成时间轴刻度：00:00 … 24:00，共 25 条。 */
export function hourLabels(): string[] {
  return Array.from({ length: 25 }, (_, index) => `${String(index).padStart(2, '0')}:00`);
}

/** 把年月日格式化成任务行使用的日期（保留给视图做日期运算）。 */
export function dateOf(year: number, month: number, day: number): string {
  return formatDate(year, month, day);
}
