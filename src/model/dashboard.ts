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
import { QUADRANTS } from './types';
import { addDays, parseDate, todayLocal, weekdayOf } from '../storage/date';
import { startOfIsoWeek } from './week';
import { notesForDate } from './home';
import type { MessageKey } from '../i18n';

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
  return a.task.title.localeCompare(b.task.title, 'zh-Hans-CN');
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

function quadrantTasks(tasks: readonly Task[], quadrant: Quadrant): Task[] {
  return tasks
    .filter((task) => isOpen(task) && task.quadrant === quadrant)
    .sort((a, b) => {
      const dueA = validDate(a.dueDate) ?? '9999-99-99';
      const dueB = validDate(b.dueDate) ?? '9999-99-99';
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      return a.title.localeCompare(b.title, 'zh-Hans-CN');
    });
}

function countCompletedOn(tasks: readonly Task[], date: string): number {
  return tasks.filter((task) => validDate(task.completedAt) === date).length;
}

function buildLast14(tasks: readonly Task[], today: string): DayCompletion[] {
  const days: DayCompletion[] = [];
  for (let offset = 13; offset >= 0; offset--) {
    const date = addDays(today, -offset);
    const parts = parseDate(date);
    const completed = tasks.filter((task) => validDate(task.completedAt) === date);
    days.push({
      date,
      day: parts?.day ?? 0,
      count: countCompletedOn(tasks, date),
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
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
}

function buildUpcoming(tasks: readonly Task[], today: string): UpcomingDay[] {
  const days: UpcomingDay[] = [];
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(today, offset);
    const parts = parseDate(date);
    const seen = new Set<string>();
    const dayTasks: Task[] = [];
    const quadrants: Quadrant[] = [];
    for (const task of tasks) {
      if (!isOpen(task)) continue;
      const scheduled = validDate(task.scheduledDate);
      const due = validDate(task.dueDate);
      if (scheduled !== date && due !== date) continue;
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      dayTasks.push(task);
      if (task.quadrant && !quadrants.includes(task.quadrant)) quadrants.push(task.quadrant);
    }
    days.push({
      date,
      weekday: weekdayOf(date),
      day: parts?.day ?? 0,
      count: seen.size,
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

  const quadrants: QuadrantBucket[] = QUADRANTS.map((quadrant) => {
    const list = quadrantTasks(tasks, quadrant);
    return { quadrant, openCount: list.length, tasks: list };
  });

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
