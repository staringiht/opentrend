/**
 * 人生热力图（F-66–F-70）的纯逻辑。
 *
 * 数据来源只有一件事：全库任务行上的 `✅ YYYY-MM-DD`。不新增任何存储格式，
 * 也不写死年份 / 伪随机色阶——所有格子都由真实完成日现算。
 *
 * 网格口径：
 * - 每年一行、每行固定 53 格（ISO 周 1–53；某年没有第 53 周时该格恒为最浅档）；
 * - 一格 = 该 ISO 周内 `✅` 落在该周的已完成任务数；
 * - 起点之后、今天之前之外的格子仍画出来，但标记为「起点前 / 未来」，不参与计数；
 * - 颜色分 4 档，`completionLevel(count, max)` 随 count 单调不减。
 *
 * 起点（PRD §6.8，但默认值必须是空）：
 * - 设置项 `lifetimeStartDate` 合法且不晚于今天 → 从该日起算；
 * - 未填 / 非法 / 晚于今天 → 库里最早一条 `✅` 所在年的第 1 周起算；
 * - 库里没有任何完成日期 → 今年的第 1 周起算。
 * 绝不使用 PRD 示例里的个人生日做默认值。
 */
import type { Task } from './types';
import { compareZh } from './collator';
import { addDays, compareDates, formatDate, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';

/** 每年固定 53 格。 */
export const LIFE_WEEKS_PER_YEAR = 53;

/** 色阶档数（不含 0 档）。 */
export const LIFE_LEVELS = 4;

/** 起点来源。 */
export type LifeStartSource = 'setting' | 'completion' | 'today';

/** 起点解析结果。 */
export interface LifeStart {
  /** `YYYY-MM-DD`；设置值，或回落年的 1 月 1 日。 */
  date: string;
  source: LifeStartSource;
  /** 起始日历年。 */
  year: number;
}

/** 一格（一周）。 */
export interface LifeWeek {
  /** ISO 周所属年，也是行标题年份。 */
  year: number;
  /** ISO 周序号 1–53。 */
  week: number;
  /** 周一 `YYYY-MM-DD`。 */
  start: string;
  /** 周日 `YYYY-MM-DD`。 */
  end: string;
  /** 该周已完成任务数。 */
  count: number;
  /** 色阶 0–4；0 = 最浅档（含无数据 / 起点前 / 未来）。 */
  level: number;
  /** 整周早于起点。 */
  beforeStart: boolean;
  /** 整周晚于今天所在周。 */
  future: boolean;
}

/** 一行（一年）。 */
export interface LifeYear {
  year: number;
  weeks: LifeWeek[];
  /** 该年计入的完成数。 */
  total: number;
}

/** 热力图整体数据。 */
export interface LifeHeatmap {
  start: LifeStart;
  /** 展示到的年份（晚于今天所在 ISO 年时取今天所在 ISO 年，处理跨年周）。 */
  endYear: number;
  /** 「第 N 年」。 */
  yearIndex: number;
  today: string;
  /** 今天所在的 ISO 年 / 周。 */
  currentWeek: { year: number; week: number };
  /** 全部格子里的最大完成数（图例分档与颜色归一化用）。 */
  maxCount: number;
  /** 起点到今天之间的完成数合计。 */
  total: number;
  years: LifeYear[];
}

/** 补齐两位。 */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 某周的周一（本地日历日，UTC 算术）。 */
export function mondayOf(value: string): string {
  const weekday = weekdayOf(value);
  return addDays(value, -((weekday + 6) % 7));
}

/** 某年 ISO 第 1 周的周一（1 月 4 日所在周的周一）。 */
export function firstWeekMonday(year: number): string {
  return mondayOf(formatDate(year, 1, 4));
}

/** 两个 `YYYY-MM-DD` 之间的整天数（b - a）。 */
function daysBetween(a: string, b: string): number {
  const left = parseDate(a);
  const right = parseDate(b);
  if (!left || !right) return 0;
  const ms =
    Date.UTC(right.year, right.month - 1, right.day) -
    Date.UTC(left.year, left.month - 1, left.day);
  return Math.round(ms / 86_400_000);
}

/** 某年 ISO 第 N 周的起止日；N 超出该年周数时仍返回一个合法区间（恒为空周）。 */
export function weekRange(year: number, week: number): { start: string; end: string } {
  const start = addDays(firstWeekMonday(year), (week - 1) * 7);
  return { start, end: addDays(start, 6) };
}

/** 日期所属 ISO 年 / 周 / 周一；非法日期返回 null。 */
export function isoWeekOfDate(value: string): {
  year: number;
  week: number;
  monday: string;
} | null {
  const parts = parseDate(value);
  if (!parts) return null;
  const monday = mondayOf(value);
  const thursday = addDays(monday, 3);
  const thursdayParts = parseDate(thursday);
  if (!thursdayParts) return null;
  const year = thursdayParts.year;
  const week = Math.floor(daysBetween(firstWeekMonday(year), monday) / 7) + 1;
  return { year, week, monday };
}

/** 取任务上合法的完成日；没有就返回 null。 */
function completionOf(task: Task): string | null {
  const value = task.completedAt;
  return typeof value === 'string' && parseDate(value) ? value : null;
}

/**
 * 解析起点。
 *
 * 设置值必须既是合法 `YYYY-MM-DD`，又不晚于今天；否则走回落规则。
 */
export function resolveLifeStart(
  settingStart: string,
  tasks: readonly Task[],
  today: string,
): LifeStart {
  const cleaned = typeof settingStart === 'string' ? settingStart.trim() : '';
  const settingParts = parseDate(cleaned);
  if (settingParts && compareDates(cleaned, today) <= 0) {
    return { date: cleaned, source: 'setting', year: settingParts.year };
  }

  let earliest: string | null = null;
  for (const task of tasks) {
    const date = completionOf(task);
    if (!date || compareDates(date, today) > 0) continue;
    if (!earliest || compareDates(date, earliest) < 0) earliest = date;
  }
  if (earliest) {
    const parts = parseDate(earliest);
    if (parts) return { date: formatDate(parts.year, 1, 1), source: 'completion', year: parts.year };
  }

  const todayParts = parseDate(today);
  const year = todayParts ? todayParts.year : new Date().getFullYear();
  return { date: formatDate(year, 1, 1), source: 'today', year };
}

/**
 * 完成计数 → 色阶 0–4。
 *
 * `ceil(count * 4 / max)`：count 越大档位只增不减；`count = max` 一定是 4 档。
 * 空周 / 起点前 / 未来统一 0 档（最浅档，不是空白）。
 */
export function completionLevel(count: number, maxCount: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (!Number.isFinite(maxCount) || maxCount <= 0) return 1;
  return Math.min(LIFE_LEVELS, Math.ceil((count * LIFE_LEVELS) / maxCount));
}

/**
 * 某一档对应的计数区间（图例用，让颜色不只靠颜色本身传达信息）。
 * 返回 null 表示该档在 maxCount 下没有对应计数。
 */
export function levelRange(level: number, maxCount: number): { min: number; max: number } | null {
  if (!Number.isFinite(maxCount) || maxCount <= 0) return null;
  const clamped = Math.max(1, Math.min(LIFE_LEVELS, Math.floor(level)));
  const min = Math.floor(((clamped - 1) * maxCount) / LIFE_LEVELS) + 1;
  const max = clamped === LIFE_LEVELS ? maxCount : Math.floor((clamped * maxCount) / LIFE_LEVELS);
  if (min > max) return null;
  return { min, max: Math.min(max, maxCount) };
}

/** tooltip / aria 文案：`2026 第 45 周 · 完成 7 项`。 */
export function lifeWeekTooltip(week: Pick<LifeWeek, 'year' | 'week' | 'count'>): string {
  return t('life.weekTooltip', {
    year: week.year,
    week: week.week,
    count: week.count,
  });
}

/** 短日期 `MM/DD`。 */
export function shortDate(value: string): string {
  const parts = parseDate(value);
  if (!parts) return value;
  return `${pad2(parts.month)}/${pad2(parts.day)}`;
}

/** 周区间文案：`11/02 – 11/08`。 */
export function lifeWeekRange(week: Pick<LifeWeek, 'start' | 'end'>): string {
  return `${shortDate(week.start)} – ${shortDate(week.end)}`;
}

/** 某一周已完成的任务（按完成日升序、同日按标题）。 */
export function tasksInWeek(
  tasks: readonly Task[],
  year: number,
  week: number,
  options: { startDate?: string; today?: string } = {},
): Task[] {
  const range = weekRange(year, week);
  const output: Task[] = [];
  for (const task of tasks) {
    const date = completionOf(task);
    if (!date) continue;
    if (compareDates(date, range.start) < 0 || compareDates(date, range.end) > 0) continue;
    if (options.startDate && compareDates(date, options.startDate) < 0) continue;
    if (options.today && compareDates(date, options.today) > 0) continue;
    output.push(task);
  }
  return output.sort((a, b) => {
    const left = completionOf(a)!;
    const right = completionOf(b)!;
    if (left !== right) return compareDates(left, right);
    return compareZh(a.title || '', b.title || '');
  });
}

/**
 * 构建整张热力图。
 *
 * 只遍历一次任务完成日做聚合，其余全是纯计算，不做任何 I/O。
 */
export function buildLifeHeatmap(input: {
  tasks: readonly Task[];
  today: string;
  settingStart: string;
}): LifeHeatmap {
  const { tasks, today, settingStart } = input;
  const start = resolveLifeStart(settingStart, tasks, today);
  const todayParts = parseDate(today);
  const todayIso = isoWeekOfDate(today);
  if (!todayParts || !todayIso) {
    throw new Error(`非法日期：${today}`);
  }
  const endYear = Math.max(todayParts.year, todayIso.year);
  const startYear = Math.min(start.year, endYear);

  const counts = new Map<string, number>();
  for (const task of tasks) {
    const date = completionOf(task);
    if (!date) continue;
    if (compareDates(date, today) > 0) continue;
    if (compareDates(date, start.date) < 0) continue;
    const iso = isoWeekOfDate(date);
    if (!iso) continue;
    if (iso.year < startYear || iso.year > endYear) continue;
    const key = `${iso.year}-${iso.week}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  let maxCount = 0;
  for (const count of counts.values()) maxCount = Math.max(maxCount, count);

  const years: LifeYear[] = [];
  let total = 0;
  for (let year = startYear; year <= endYear; year++) {
    const weeks: LifeWeek[] = [];
    let yearTotal = 0;
    for (let week = 1; week <= LIFE_WEEKS_PER_YEAR; week++) {
      const range = weekRange(year, week);
      const beforeStart = compareDates(range.end, start.date) < 0;
      const future = compareDates(range.start, todayIso.monday) > 0;
      const count = beforeStart || future ? 0 : (counts.get(`${year}-${week}`) ?? 0);
      yearTotal += count;
      weeks.push({
        year,
        week,
        start: range.start,
        end: range.end,
        count,
        level: completionLevel(count, maxCount),
        beforeStart,
        future,
      });
    }
    total += yearTotal;
    years.push({ year, weeks, total: yearTotal });
  }

  return {
    start,
    endYear,
    yearIndex: Math.max(1, endYear - startYear + 1),
    today,
    currentWeek: { year: todayIso.year, week: todayIso.week },
    maxCount,
    total,
    years,
  };
}

/**
 * 标题里的起点标签（已含「起」）：
 * - 设置值 → 原样日期 + 起；
 * - 回落 → `YYYY 年起`（不伪造一个具体生日）。
 */
export function lifeStartLabel(start: LifeStart): string {
  if (start.source === 'setting') return t('life.startLabel.setting', { date: start.date });
  return t('life.startLabel.year', { year: start.year });
}

/** 起点说明（副标题第二行，解释当前按什么起算）。 */
export function lifeStartHint(start: LifeStart): string {
  if (start.source === 'setting') return t('life.startHint.setting');
  if (start.source === 'completion') return t('life.startHint.completion');
  return t('life.startHint.today');
}
