/**
 * 日待办（F-34–F-43）的纯逻辑：今日筛选、结转标注、完成度与结果统计。
 *
 * 数据口径（PRD §6.3，必须严格遵守）：
 * 1. `⏳` 等于今天 → 进今日列表，且优先；
 * 2. 没有计划日时，`📅` 等于今天 → 进今日列表；
 * 3. 另加「结转」：未完成且 `📅` 早于今天。
 *
 * 因此一条任务是否进今日列表只由计划日 / 截止日决定：
 * - 有计划日时只看计划日（即使截止日是今天也不算「今天」）；
 * - 无计划日时才看截止日；
 * - 无任何日期、或日期在未来的任务一律不出现。
 *
 * 不读写 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Quadrant, Task, TaskResult } from './types';
import { compareZh } from './collator';
import { isTaskResult } from './result';
import { t } from '../i18n';
import { monthLabel, WEEKDAY_LABELS } from '../i18n/datetime';

/** 今日列表里一行的来源：计划日 / 截止日 / 逾期结转。 */
export type DayTaskSource = 'scheduled' | 'due' | 'carryover';

/** 今日列表条目。 */
export interface DayEntry {
  task: Task;
  source: DayTaskSource;
  /** 结转项：当前逾期的 `📅` 日期（`YYYY-MM-DD`）。没有独立 originalDueDate，按现状推算。 */
  carriedFrom?: string;
}

/** 今天的标题栏文案：`今日 · 3月4日 周三`。 */
export function formatDayHeading(today: string): string {
  const parts = parseYmd(today);
  if (!parts) return t('day.heading.plain');
  return t('day.heading', {
    month: monthLabel(parts.month - 1),
    day: parts.day,
    weekday: weekdayLabel(today),
  });
}

/** 星期几的短标签（周一 … 周日，随界面语言）。 */
export function weekdayLabel(today: string): string {
  const parts = parseYmd(today);
  if (!parts) return '';
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return WEEKDAY_LABELS[date.getUTCDay()] ?? '';
}

/** `MM-DD`：结转标注用（「承接自 11-11」）。 */
export function formatMonthDay(value: string): string {
  const parts = parseYmd(value);
  if (!parts) return value;
  return `${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/**
 * 计算今日列表。返回顺序：先按象限升序（未分类排最后），再按来源
 * （计划日 → 截止日 → 结转），最后按估时从大到小，保证渲染稳定。
 *
 * 已完成的结转任务不算「未完成」，但**当天计划 / 当天到期且已完成**的任务仍然出现：
 * 日期本身就是今天，用户需要看到它今天被完成了（完成度环的分子也来自这里）。
 */
export function selectDayTasks(tasks: readonly Task[], today: string): DayEntry[] {
  const entries: DayEntry[] = [];
  for (const task of tasks) {
    const scheduled = normalizeDay(task.scheduledDate);
    if (scheduled) {
      if (scheduled === today) entries.push({ task, source: 'scheduled' });
      continue;
    }
    const due = normalizeDay(task.dueDate);
    if (!due) continue;
    if (due === today) {
      entries.push({ task, source: 'due' });
      continue;
    }
    if (task.status === 'open' && due < today) {
      entries.push({ task, source: 'carryover', carriedFrom: due });
    }
  }
  return entries.sort(compareEntries);
}

function compareEntries(a: DayEntry, b: DayEntry): number {
  const qa = quadrantRank(a.task.quadrant);
  const qb = quadrantRank(b.task.quadrant);
  if (qa !== qb) return qa - qb;
  const sa = sourceRank(a.source);
  const sb = sourceRank(b.source);
  if (sa !== sb) return sa - sb;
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

function sourceRank(source: DayTaskSource): number {
  switch (source) {
    case 'scheduled':
      return 0;
    case 'due':
      return 1;
    default:
      return 2;
  }
}

/** 今日列表的统计：只算未完成项的估时，两项都在勾选后实时变化。 */
export interface DaySummary {
  total: number;
  done: number;
  open: number;
  /** 未完成任务的估时分钟总和。 */
  openMinutes: number;
  /** 完成百分比（0–100，四舍五入；空列表为 0）。 */
  percent: number;
}

export function summarizeDay(entries: readonly DayEntry[]): DaySummary {
  let done = 0;
  let openMinutes = 0;
  for (const entry of entries) {
    if (entry.task.status === 'done') {
      done++;
      continue;
    }
    openMinutes += Math.max(0, entry.task.estimatedMinutes ?? 0);
  }
  const total = entries.length;
  const open = total - done;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return { total, done, open, openMinutes, percent };
}

/** 分钟 → `2h10m` / `45m` / `0m`。 */
export function formatDuration(minutes: number): string {
  const value = Math.max(0, Math.round(minutes));
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  if (!hours) return `${rest}m`;
  if (!rest) return `${hours}h`;
  return `${hours}h${rest}m`;
}

/** 标题栏副文案：`3 项 · 预计 2h10m`（全部完成时写「全部完成」）。 */
export function formatDayMeta(summary: DaySummary): string {
  if (summary.total === 0) return t('day.meta.empty');
  if (summary.open === 0) return t('day.meta.allDone', { total: summary.total });
  return t('day.meta.open', {
    open: summary.open,
    duration: formatDuration(summary.openMinutes),
  });
}

/** 标题栏右侧的完成度文案：`3 / 5 已完成`。 */
export function formatDayProgress(summary: DaySummary): string {
  return t('day.progress', { done: summary.done, total: summary.total });
}

/** 环形图 `stroke-dasharray`：周长按 100 归一化，只填真实百分比。 */
export function ringDashArray(percent: number): string {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return `${value} 100`;
}

/** 结果计数（四枚 pill 上的数字）。 */
export type ResultCounts = Record<TaskResult, number>;

/** 统计今日列表里各结果的数量。 */
export function countResults(entries: readonly DayEntry[]): ResultCounts {
  const counts: ResultCounts = { smooth: 0, done: 0, partial: 0, undecided: 0 };
  for (const entry of entries) {
    const result = entry.task.result;
    if (isTaskResult(result)) counts[result]++;
  }
  return counts;
}

/** 读一条任务当前的结果；非法值当作未记录。 */
export function resultOf(task: Task): TaskResult | undefined {
  return isTaskResult(task.result) ? task.result : undefined;
}

/**
 * 番茄钟显示用：把累计秒数拆成 `MM:SS`。
 * 计时只进 data.json，不写进任务行。
 */
export function formatTimer(totalSeconds: number): string {
  const value = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** 解析 `YYYY-MM-DD`，只接受真实存在的日期。 */
function parseYmd(value: string | undefined): { year: number; month: number; day: number } | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

function normalizeDay(value: string | undefined): string | undefined {
  return parseYmd(value) ? value : undefined;
}
