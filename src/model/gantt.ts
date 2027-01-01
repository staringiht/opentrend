/**
 * 甘特图（0.7）的纯计算。
 *
 * 数据只来自任务行已有的两个日期 token：
 * - 计划日 `⏳`（scheduledDate）
 * - 截止日 `📅`（dueDate）
 * 两端都有 → 从计划日到截止日的条；只有一端 → 该日的菱形。
 * 不读取 / 不写回其它“开始日”标记，也不生成任何占位条。
 */
import type { Project, Task } from './types';
import { compareZh } from './collator';
import { addDays, parseDate, weekdayOf } from '../storage/date';
import { projectNameMap } from './table';

export const GANTT_DAY_COUNT = 21;
export const GANTT_LOOKBACK_DAYS = 7;

export interface GanttDay {
  date: string;
  month: number;
  day: number;
  /** 0=周日 … 6=周六。 */
  weekday: number;
  weekend: boolean;
  isToday: boolean;
}

export interface GanttMarker {
  shape: 'bar' | 'diamond';
  /** 条 / 菱形锚定的日期（条为计划日与截止日，菱形为唯一可用的一端）。 */
  scheduledDate?: string;
  dueDate?: string;
  /** 相对窗口起点的 0-based 索引（已夹在窗口内）。 */
  startIndex: number;
  endIndex: number;
  /** 距窗口左边百分比（条为左缘，菱形为中心）。 */
  leftPct: number;
  /** 条宽百分比；菱形为 0。 */
  widthPct: number;
}

export interface GanttTaskRow {
  task: Task;
  marker: GanttMarker | null;
}

export interface GanttGroup {
  key: string;
  label: string;
  tasks: GanttTaskRow[];
}

function isOpen(task: Task): boolean {
  return task.status !== 'done';
}

function validDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}

/** 甘特窗口：从今天往前 7 天起，共 21 天，与原型一致。 */
export function buildGanttDays(
  today: string,
  count = GANTT_DAY_COUNT,
  lookback = GANTT_LOOKBACK_DAYS,
): GanttDay[] {
  const safeToday = validDate(today) ?? today;
  const start = addDays(safeToday, -lookback);
  const days: GanttDay[] = [];
  for (let i = 0; i < count; i++) {
    const date = addDays(start, i);
    const parts = parseDate(date);
    const weekday = weekdayOf(date);
    days.push({
      date,
      month: parts?.month ?? 0,
      day: parts?.day ?? 0,
      weekday,
      weekend: weekday === 0 || weekday === 6,
      isToday: date === safeToday,
    });
  }
  return days;
}

function clampIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index));
}

function indexInWindow(days: readonly GanttDay[], date: string): number | null {
  if (!days.length) return null;
  const first = parseDate(days[0].date);
  const target = parseDate(date);
  if (!first || !target) return null;
  const a = Date.UTC(first.year, first.month - 1, first.day);
  const b = Date.UTC(target.year, target.month - 1, target.day);
  const index = Math.round((b - a) / 86400000);
  return clampIndex(index, days.length);
}

/**
 * 依据任务的两个现有日期计算甘特标记：
 * - 两端都有 → bar（左缘 = 计划日，右缘 = 截止日，含两端各占一天）；
 * - 只有一端 → diamond（放在该日中心）；
 * - 两端都没有 → null（不画占位）。
 */
export function buildGanttMarker(task: Task, days: readonly GanttDay[]): GanttMarker | null {
  if (!days.length) return null;
  const scheduled = validDate(task.scheduledDate);
  const due = validDate(task.dueDate);
  if (scheduled && due) {
    const a = indexInWindow(days, scheduled);
    const b = indexInWindow(days, due);
    if (a === null || b === null) return null;
    const startIndex = Math.min(a, b);
    const endIndex = Math.max(a, b);
    const count = days.length;
    return {
      shape: 'bar',
      scheduledDate: scheduled,
      dueDate: due,
      startIndex,
      endIndex,
      leftPct: (startIndex / count) * 100,
      widthPct: ((endIndex - startIndex + 1) / count) * 100,
    };
  }
  const single = scheduled ?? due;
  if (!single) return null;
  const index = indexInWindow(days, single);
  if (index === null) return null;
  const count = days.length;
  return {
    shape: 'diamond',
    scheduledDate: scheduled,
    dueDate: due,
    startIndex: index,
    endIndex: index,
    leftPct: ((index + 0.5) / count) * 100,
    widthPct: 0,
  };
}

/** 按项目分组未完成任务；标签用项目名，无项目归最后一组。 */
export function buildGanttGroups(
  tasks: readonly Task[],
  projects: readonly Project[],
  days: readonly GanttDay[],
): GanttGroup[] {
  const names = projectNameMap(projects);
  const buckets = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!isOpen(task)) continue;
    const key = (task.projectId ?? '').trim();
    const list = buckets.get(key);
    if (list) list.push(task);
    else buckets.set(key, [task]);
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (!a && b) return 1;
    if (a && !b) return -1;
    const la = a ? (names.get(a) ?? a) : '';
    const lb = b ? (names.get(b) ?? b) : '';
    return compareZh(la, lb);
  });
  return keys.map((key) => {
    const list = [...(buckets.get(key) ?? [])].sort((a, b) => {
      const da = validDate(a.scheduledDate) ?? validDate(a.dueDate) ?? '9999-99-99';
      const db = validDate(b.scheduledDate) ?? validDate(b.dueDate) ?? '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      return compareZh(a.title, b.title);
    });
    return {
      key,
      label: key ? (names.get(key) ?? key) : '',
      tasks: list.map((task) => ({ task, marker: buildGanttMarker(task, days) })),
    };
  });
}
