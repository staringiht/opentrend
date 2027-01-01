/**
 * 首页 Dashboard 重设计（0.7）的纯计算。
 *
 * 数据全部来自仓库里的真实任务 / 便签 / 项目；这里不碰 DOM、不读写 vault。
 * 口径：
 * - 逾期 / 今日到期沿用 `focus` 与 `attention` 的方向（只看未完成任务的截止日）；
 * - 今日计划 = 未完成且 `⏳` 是今天；
 * - 收件箱 = 收件箱文件里未完成的行；
 * - 无日期 = 未完成且既没有计划日也没有截止日；
 * - 本周完成 / 近 14 日完成 / 按项目完成 = 按 `✅` 完成日归期；
 * - 接下来 7 天 = 未完成任务中计划日或截止日落在当天（同一任务同日只算一次）。
 */
import type { Note, Project, Quadrant, Task } from './types';
import { compareZh } from './collator';
import { QUADRANTS } from './types';
import { addDays, parseDate, todayLocal, weekdayOf } from '../storage/date';
import { startOfIsoWeek } from './week';
import { noteTitle, notesForDate, todayOf } from './home';
import type { MessageKey } from '../i18n';

export const DAILY_HEATMAP_MIN_WEEKS = 16;
export const DAILY_HEATMAP_MAX_WEEKS = 52;
export const DAILY_HEATMAP_CELL_PX = 13;
export const DAILY_HEATMAP_GAP_PX = 3;

export type DailyInvestmentLevel = 0 | 1 | 2 | 3 | 4;

export interface DailyHeatmapItem {
  title: string;
  kind: 'task' | 'note';
}

export interface DailyHeatmapDay {
  date: string;
  col: number;
  row: number;
  isFuture: boolean;
  isToday: boolean;
  completedCount: number;
  noteCount: number;
  score: number;
  level: DailyInvestmentLevel;
  /** 当天最多 3 条任务 / 便签，任务在前。 */
  items: DailyHeatmapItem[];
  /** 当天任务 + 便签总数，用于「还有 N 条」。 */
  totalItems: number;
}

export interface DailyHeatmapMonthColumn {
  col: number;
  month: number | null;
}

export interface DailyHeatmapData {
  today: string;
  weeks: number;
  startDate: string;
  endDate: string;
  days: DailyHeatmapDay[];
  /** 每列一个月份（1–12）或 null（该列不显示月份）。 */
  months: Array<number | null>;
  /** `months` 的别名，便于视图语义化读取。 */
  monthLabels: Array<number | null>;
}

/** 每日投入分：完成任务数 + 便签数（每天最多折算 2 条 = 1 项任务）。 */
export function dailyInvestmentScore(completedCount: number, noteCount: number): number {
  return completedCount + Math.min(Math.max(0, noteCount), 2) * 0.5;
}

/** 每日投入等级：0 = 无，1 = ≤1，2 = ≤3，3 = ≤5，4 = >5。 */
export function dailyInvestmentLevel(score: number): DailyInvestmentLevel {
  if (score <= 0) return 0;
  if (score <= 1) return 1;
  if (score <= 3) return 2;
  if (score <= 5) return 3;
  return 4;
}

/** 按可用宽度算展示周数：13px 格子 + 至少 3px 列间距，夹在 16–52 周。 */
export function computeHeatmapWeeks(
  availableWidth: number,
  cellPx: number = DAILY_HEATMAP_CELL_PX,
  minGapPx: number = DAILY_HEATMAP_GAP_PX,
  minWeeks: number = DAILY_HEATMAP_MIN_WEEKS,
  maxWeeks: number = DAILY_HEATMAP_MAX_WEEKS,
): number {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return minWeeks;
  const step = Math.max(1, cellPx + minGapPx);
  const raw = Math.floor((availableWidth + minGapPx + 0.01) / step);
  if (!Number.isFinite(raw)) return minWeeks;
  return Math.max(minWeeks, Math.min(maxWeeks, raw));
}

/**
 * 月份刻度防重叠：相邻可见月份标签至少隔 2 列。
 * 若首列（col 0）与第二列月份挨得太近（< 3 列），按设计稿优先保留第二列、清空首列。
 */
export function computeHeatmapMonthLabels(
  columns: readonly DailyHeatmapMonthColumn[],
): Array<number | null> {
  const labels: Array<number | null> = columns.map((column) => column.month);
  let lastCol = -Infinity;
  let firstVisible: number | null = null;
  for (let i = 0; i < columns.length; i++) {
    const column = columns[i];
    if (column.month === null) {
      labels[i] = null;
      continue;
    }
    if (column.col - lastCol < 2) {
      if (
        firstVisible !== null &&
        columns[firstVisible]?.col === 0 &&
        lastCol === 0 &&
        column.col < 3
      ) {
        labels[firstVisible] = null;
        firstVisible = i;
        lastCol = column.col;
      } else {
        labels[i] = null;
      }
    } else {
      if (firstVisible === null) firstVisible = i;
      lastCol = column.col;
    }
  }
  return labels;
}

const HEATMAP_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

function validPrefixDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (!HEATMAP_DATE_PREFIX.test(value)) return undefined;
  const date = value.slice(0, 10);
  return parseDate(date) ? date : undefined;
}

function clampHeatmapWeeks(weeks: number): number {
  if (!Number.isFinite(weeks)) return DAILY_HEATMAP_MIN_WEEKS;
  const rounded = Math.floor(weeks);
  return Math.max(
    DAILY_HEATMAP_MIN_WEEKS,
    Math.min(DAILY_HEATMAP_MAX_WEEKS, rounded),
  );
}

/** 构建每日投入热力图：覆盖 `weeks` 列 × 7 行（周一..周日），最后一列包含今天所在周。 */
export function buildDailyHeatmap(
  tasks: readonly Task[],
  notes: readonly Note[],
  now: Date,
  weeks: number,
): DailyHeatmapData {
  const today = todayOf(now);
  const clampedWeeks = clampHeatmapWeeks(weeks);
  const startDate = addDays(
    startOfIsoWeek(today),
    -7 * (clampedWeeks - 1),
  );
  const endDate = addDays(startDate, clampedWeeks * 7 - 1);

  const tasksByDate = new Map<string, Task[]>();
  for (const task of tasks) {
    const explicitlyCompleted =
      (task as Task & { completed?: boolean }).completed === true;
    if (task.status !== 'done' && !explicitlyCompleted) continue;
    const date = validPrefixDate(task.completedAt);
    if (!date) continue;
    const bucket = tasksByDate.get(date);
    if (bucket) bucket.push(task);
    else tasksByDate.set(date, [task]);
  }

  const notesByDate = new Map<string, Note[]>();
  for (const note of notes) {
    if (!parseDate(note.date)) continue;
    const bucket = notesByDate.get(note.date);
    if (bucket) bucket.push(note);
    else notesByDate.set(note.date, [note]);
  }

  const days: DailyHeatmapDay[] = [];
  const monthColumns: DailyHeatmapMonthColumn[] = [];

  for (let col = 0; col < clampedWeeks; col++) {
    let monthCandidate: number | null = null;
    for (let row = 0; row < 7; row++) {
      const date = addDays(startDate, col * 7 + row);
      const parts = parseDate(date);
      if (parts) {
        if (parts.day === 1 || (col === 0 && row === 0)) {
          let month = parts.month;
          if (col === 0 && row === 0 && parts.day > 24) month = 0;
          if (month) monthCandidate = month;
        }
      }
      const dayTasks = tasksByDate.get(date) ?? [];
      const dayNotes = notesByDate.get(date) ?? [];
      const completedCount = dayTasks.length;
      const noteCount = dayNotes.length;
      const score = dailyInvestmentScore(completedCount, noteCount);
      const level = dailyInvestmentLevel(score);
      const totalItems = completedCount + noteCount;
      const items: DailyHeatmapItem[] = [];
      for (let i = 0; i < dayTasks.length && items.length < 3; i++) {
        items.push({ title: dayTasks[i].title, kind: 'task' });
      }
      for (let i = 0; i < dayNotes.length && items.length < 3; i++) {
        items.push({ title: noteTitle(dayNotes[i].content), kind: 'note' });
      }
      days.push({
        date,
        col,
        row,
        isFuture: date > today,
        isToday: date === today,
        completedCount,
        noteCount,
        score,
        level,
        items,
        totalItems,
      });
    }
    monthColumns.push({ col, month: monthCandidate });
  }

  const months = computeHeatmapMonthLabels(monthColumns);
  return {
    today,
    weeks: clampedWeeks,
    startDate,
    endDate,
    days,
    months,
    monthLabels: months,
  };
}

export type DashboardReason = 'overdue' | 'due-today' | 'planned-today' | 'inbox';

export interface DashboardStats {
  overdue: number;
  dueToday: number;
  plannedToday: number;
  inbox: number;
  noDate: number;
  weekDone: number;
}

export type DashboardStatKey = keyof DashboardStats;

export interface FocusItem {
  task: Task;
  reason: DashboardReason;
  /** 逾期天数（只有 reason === 'overdue' 时给出）。 */
  overdueDays?: number;
}

export interface QuadrantBucket {
  quadrant: Quadrant;
  openCount: number;
  tasks: Task[];
}

export interface AttentionItem {
  task: Task;
  reason: DashboardReason;
  overdueDays?: number;
}

export interface DayCompletion {
  date: string;
  day: number;
  count: number;
  /** 当天完成的任务，按仓库顺序。 */
  tasks: Task[];
}

export interface ProjectCompletion {
  projectId: string;
  name: string;
  count: number;
  /** 近 7 日完成的任务，按仓库顺序。 */
  tasks: Task[];
}

export interface UpcomingDay {
  date: string;
  weekday: number;
  day: number;
  count: number;
  quadrants: Quadrant[];
  isToday: boolean;
  /** 当天计划或截止的未完成任务，同一任务只出现一次。 */
  tasks: Task[];
}

export interface DashboardData {
  today: string;
  stats: DashboardStats;
  /** 六项统计各自的对应任务（与 stats 计数完全同源）。 */
  statTasks: Record<DashboardStatKey, Task[]>;
  todayFocus: FocusItem[];
  quadrants: QuadrantBucket[];
  todayList: FocusItem[];
  attention: AttentionItem[];
  todayNotes: Note[];
  last14: DayCompletion[];
  byProject: ProjectCompletion[];
  upcoming: UpcomingDay[];
}

function isOpen(task: Task): boolean {
  return task.status !== 'done';
}

function validDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}

/** 两个合法 `YYYY-MM-DD` 相差的天数（b - a）。 */
export function daysBetween(a: string, b: string): number {
  const pa = parseDate(a);
  const pb = parseDate(b);
  if (!pa || !pb) return 0;
  const ua = Date.UTC(pa.year, pa.month - 1, pa.day);
  const ub = Date.UTC(pb.year, pb.month - 1, pb.day);
  return Math.round((ub - ua) / 86400000);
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

function reasonRank(reason: DashboardReason): number {
  switch (reason) {
    case 'overdue':
      return 0;
    case 'due-today':
      return 1;
    case 'planned-today':
      return 2;
    case 'inbox':
      return 3;
  }
}

function reasonOf(task: Task, today: string, inboxPath: string): DashboardReason | null {
  if (!isOpen(task)) return null;
  const due = validDate(task.dueDate);
  if (due && due < today) return 'overdue';
  if (due === today) return 'due-today';
  if (validDate(task.scheduledDate) === today) return 'planned-today';
  if (inboxPath && task.filePath === inboxPath) return 'inbox';
  return null;
}

function compareFocus(a: FocusItem, b: FocusItem): number {
  const ra = reasonRank(a.reason);
  const rb = reasonRank(b.reason);
  if (ra !== rb) return ra - rb;
  const qa = quadrantRank(a.task.quadrant);
  const qb = quadrantRank(b.task.quadrant);
  if (qa !== qb) return qa - qb;
  const da = validDate(a.task.dueDate) ?? validDate(a.task.scheduledDate) ?? '9999-99-99';
  const db = validDate(b.task.dueDate) ?? validDate(b.task.scheduledDate) ?? '9999-99-99';
  if (da !== db) return da < db ? -1 : 1;
  return compareZh(a.task.title, b.task.title);
}

function buildFocusItems(
  tasks: readonly Task[],
  today: string,
  inboxPath: string,
): FocusItem[] {
  const items: FocusItem[] = [];
  for (const task of tasks) {
    const reason = reasonOf(task, today, inboxPath);
    if (!reason) continue;
    const due = validDate(task.dueDate);
    const overdueDays = reason === 'overdue' && due ? daysBetween(due, today) : undefined;
    items.push({ task, reason, overdueDays });
  }
  return items.sort(compareFocus);
}

function buildAttention(items: readonly FocusItem[], today: string): AttentionItem[] {
  const result: AttentionItem[] = [];
  for (const item of items) {
    if (item.reason === 'planned-today') continue;
    result.push({
      task: item.task,
      reason: item.reason,
      overdueDays:
        item.reason === 'overdue'
          ? item.overdueDays ??
            (validDate(item.task.dueDate) ? daysBetween(item.task.dueDate as string, today) : undefined)
          : undefined,
    });
  }
  return result.sort(compareFocus);
}

function buildQuadrantBuckets(tasks: readonly Task[]): QuadrantBucket[] {
  const byQ = new Map<Quadrant, Task[]>();
  for (const q of QUADRANTS) byQ.set(q, []);
  for (const task of tasks) {
    if (!isOpen(task) || !task.quadrant) continue;
    byQ.get(task.quadrant)?.push(task);
  }
  return QUADRANTS.map((quadrant) => {
    const list = byQ.get(quadrant) ?? [];
    const keyed = list.map((task) => ({
      task,
      due: validDate(task.dueDate) ?? '9999-99-99',
    }));
    keyed.sort((a, b) => {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return compareZh(a.task.title, b.task.title);
    });
    return { quadrant, openCount: list.length, tasks: keyed.map((k) => k.task) };
  });
}

function buildLast14(tasks: readonly Task[], today: string): DayCompletion[] {
  const startDate = addDays(today, -13);
  const byDate = new Map<string, Task[]>();
  for (const task of tasks) {
    const done = validDate(task.completedAt);
    if (!done || done < startDate || done > today) continue;
    const bucket = byDate.get(done);
    if (bucket) bucket.push(task);
    else byDate.set(done, [task]);
  }
  const days: DayCompletion[] = [];
  for (let offset = 13; offset >= 0; offset--) {
    const date = addDays(today, -offset);
    const parts = parseDate(date);
    const completed = byDate.get(date) ?? [];
    days.push({
      date,
      day: parts?.day ?? 0,
      count: completed.length,
      tasks: completed,
    });
  }
  return days;
}

function buildProjectCompletion(
  tasks: readonly Task[],
  projects: readonly Project[],
  today: string,
): ProjectCompletion[] {
  const start = addDays(today, -6);
  const counts = new Map<string, number>();
  const tasksByProject = new Map<string, Task[]>();
  for (const task of tasks) {
    const done = validDate(task.completedAt);
    if (!done || done < start || done > today) continue;
    const key = (task.projectId ?? '').trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const bucket = tasksByProject.get(key);
    if (bucket) bucket.push(task);
    else tasksByProject.set(key, [task]);
  }
  const byProject = new Map<string, string>();
  for (const project of projects) {
    if (!byProject.has(project.slug)) byProject.set(project.slug, project.name);
    if (!byProject.has(project.id)) byProject.set(project.id, project.name);
  }
  const rows: ProjectCompletion[] = [];
  for (const [projectId, count] of counts) {
    rows.push({
      projectId,
      name: byProject.get(projectId) ?? projectId,
      count,
      tasks: tasksByProject.get(projectId) ?? [],
    });
  }
  return rows.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    return compareZh(a.name, b.name);
  });
}

function buildUpcoming(tasks: readonly Task[], today: string): UpcomingDay[] {
  const endDate = addDays(today, 6);
  const byDate = new Map<string, Task[]>();
  const seenByDate = new Map<string, Set<string>>();
  const addToDate = (date: string, task: Task): void => {
    let seen = seenByDate.get(date);
    if (!seen) {
      seen = new Set();
      seenByDate.set(date, seen);
    }
    if (seen.has(task.id)) return;
    seen.add(task.id);
    const bucket = byDate.get(date);
    if (bucket) bucket.push(task);
    else byDate.set(date, [task]);
  };
  for (const task of tasks) {
    if (!isOpen(task)) continue;
    const scheduled = validDate(task.scheduledDate);
    if (scheduled && scheduled >= today && scheduled <= endDate) addToDate(scheduled, task);
    const due = validDate(task.dueDate);
    if (due && due >= today && due <= endDate) addToDate(due, task);
  }
  const days: UpcomingDay[] = [];
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(today, offset);
    const parts = parseDate(date);
    const dayTasks = byDate.get(date) ?? [];
    const quadrants: Quadrant[] = [];
    for (const task of dayTasks) {
      if (task.quadrant && !quadrants.includes(task.quadrant)) quadrants.push(task.quadrant);
    }
    days.push({
      date,
      weekday: weekdayOf(date),
      day: parts?.day ?? 0,
      count: dayTasks.length,
      quadrants,
      isToday: date === today,
      tasks: dayTasks,
    });
  }
  return days;
}

/** 构建整个首页 Dashboard。 */
export function buildDashboard(
  tasks: readonly Task[],
  notes: readonly Note[],
  projects: readonly Project[],
  today: string = todayLocal(),
  inboxPath: string = '',
): DashboardData {
  const validToday = parseDate(today) ? today : todayLocal();
  const focusItems = buildFocusItems(tasks, validToday, inboxPath);
  const stats: DashboardStats = {
    overdue: 0,
    dueToday: 0,
    plannedToday: 0,
    inbox: 0,
    noDate: 0,
    weekDone: 0,
  };
  const statTasks: Record<DashboardStatKey, Task[]> = {
    overdue: [],
    dueToday: [],
    plannedToday: [],
    inbox: [],
    noDate: [],
    weekDone: [],
  };
  const weekStart = startOfIsoWeek(validToday);
  const weekEnd = addDays(weekStart, 6);
  for (const task of tasks) {
    const completed = validDate(task.completedAt);
    if (completed && completed >= weekStart && completed <= weekEnd) {
      stats.weekDone++;
      statTasks.weekDone.push(task);
    }
    if (!isOpen(task)) continue;
    const due = validDate(task.dueDate);
    const scheduled = validDate(task.scheduledDate);
    if (due && due < validToday) {
      stats.overdue++;
      statTasks.overdue.push(task);
    }
    if (due === validToday) {
      stats.dueToday++;
      statTasks.dueToday.push(task);
    }
    if (scheduled === validToday) {
      stats.plannedToday++;
      statTasks.plannedToday.push(task);
    }
    if (inboxPath && task.filePath === inboxPath) {
      stats.inbox++;
      statTasks.inbox.push(task);
    }
    if (!scheduled && !due) {
      stats.noDate++;
      statTasks.noDate.push(task);
    }
  }

  const quadrants: QuadrantBucket[] = buildQuadrantBuckets(tasks);

  return {
    today: validToday,
    stats,
    statTasks,
    todayFocus: focusItems.slice(0, 6),
    quadrants,
    todayList: focusItems,
    attention: buildAttention(focusItems, validToday),
    todayNotes: notesForDate(notes, validToday),
    last14: buildLast14(tasks, validToday),
    byProject: buildProjectCompletion(tasks, projects, validToday),
    upcoming: buildUpcoming(tasks, validToday),
  };
}

/** 周几全名索引（0=周日）。 */
const WEEKDAY_FULL_KEYS: readonly MessageKey[] = [
  'date.weekday.sun',
  'date.weekday.mon',
  'date.weekday.tue',
  'date.weekday.wed',
  'date.weekday.thu',
  'date.weekday.fri',
  'date.weekday.sat',
];

export function weekdayFullKey(weekday: number): MessageKey {
  return WEEKDAY_FULL_KEYS[weekday] ?? 'date.weekday.sun';
}

/** 周几短名索引（0=周日）。 */
const WEEKDAY_SHORT_KEYS: readonly MessageKey[] = [
  'date.weekday.sun.short',
  'date.weekday.mon.short',
  'date.weekday.tue.short',
  'date.weekday.wed.short',
  'date.weekday.thu.short',
  'date.weekday.fri.short',
  'date.weekday.sat.short',
];

export function weekdayShortKey(weekday: number): MessageKey {
  return WEEKDAY_SHORT_KEYS[weekday] ?? 'date.weekday.sun.short';
}

/** 日期标题用的 `MM/DD`。 */
export function shortMonthDay(date: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  return `${parts.month}/${parts.day}`;
}
