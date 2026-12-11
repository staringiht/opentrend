/**
 * 年待办（F-57–F-60）的纯逻辑：十二个月卡的现算汇总。
 *
 * 数据口径与月 / 周完全一致（`effectiveWeekDate`：`⏳` 优先，其次 `📅`；
 * 两者都没有的任务不进入年视图）。
 *
 * 「完成 N · 逾期 M」与进度条一律由当前任务列表现算，不另存盘：
 * - 完成 = `status === 'done'`；
 * - 逾期 = 未完成且落格日期早于真实今天；
 * - 进度条按该月完成数占当年「单月最多完成数」的比例（该年全空则全部为 0）；
 *   完成 0 就是空条，右上角数字与条子同一口径。
 *
 * 不读写 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Task } from './types';
import { effectiveWeekDate } from './week';
import { formatDate, parseDate } from '../storage/date';
import { t } from '../i18n';
import { monthLabel } from '../i18n/datetime';

/** 一年里的一张月卡。 */
export interface YearMonthCard {
  /** 1–12。 */
  month: number;
  /** `1 月`（标题里不再重复年份）。 */
  label: string;
  /** 该月落格任务总数。 */
  total: number;
  /** 已完成数。 */
  done: number;
  /** 未完成且已逾期数。 */
  overdue: number;
  /** 进度条宽度百分比（0–100），与当月完成数成比例。 */
  ratio: number;
}

/** 一整年的年待办数据。 */
export interface YearSummary {
  year: number;
  /** `2026 年`。 */
  title: string;
  /** 十二张月卡，1–12 月。 */
  months: YearMonthCard[];
  /** 全年落格任务总数。 */
  total: number;
  /** 全年已完成数。 */
  done: number;
  /** 全年逾期数。 */
  overdue: number;
  /** 单月最多的任务数（按月卡计数口径，保留给视图与测试）。 */
  maxTotal: number;
  /** 单月最多的完成数（进度条分母）。 */
  maxDone: number;
}

/** 年份标题：`2026 年`。 */
export function yearTitle(year: number): string {
  return t('year.title', { year });
}

/** 标题栏完成数文案：`本年 3 / 10 已完成`（原型口径）。 */
export function formatYearMeta(summary: YearSummary): string {
  return t('year.meta', { done: summary.done, total: summary.total });
}

/** 月卡副标题：`完成 3 · 逾期 1`。 */
export function formatMonthCard(card: YearMonthCard): string {
  return t('year.monthCard', { done: card.done, overdue: card.overdue });
}

/** 年偏移。 */
export function shiftYear(year: number, delta: number): number {
  return year + delta;
}

/**
 * 构建某一年的十二张月卡。
 *
 * @param tasks 仓库里的全部任务（含已完成）
 * @param year  目标年
 * @param today 真实今天（`YYYY-MM-DD`），只用于逾期判定
 */
export function buildYear(tasks: readonly Task[], year: number, today: string): YearSummary {
  const buckets: Array<Array<{ done: boolean; overdue: boolean }>> = Array.from(
    { length: 12 },
    () => [],
  );

  const prefix = `${String(year).padStart(4, '0')}-`;
  for (const task of tasks) {
    const placed = effectiveWeekDate(task);
    if (!placed) continue;
    if (!placed.date.startsWith(prefix)) continue;
    const parts = parseDate(placed.date);
    if (!parts) continue;
    const bucket = buckets[parts.month - 1];
    if (!bucket) continue;
    const done = task.status === 'done';
    bucket.push({ done, overdue: !done && placed.date < today });
  }

  let total = 0;
  let doneTotal = 0;
  let overdueTotal = 0;
  let maxTotal = 0;
  let maxDone = 0;
  const months: YearMonthCard[] = buckets.map((bucket, index) => {
    const done = bucket.filter((item) => item.done).length;
    const overdue = bucket.filter((item) => item.overdue).length;
    total += bucket.length;
    doneTotal += done;
    overdueTotal += overdue;
    maxTotal = Math.max(maxTotal, bucket.length);
    maxDone = Math.max(maxDone, done);
    return {
      month: index + 1,
      label: t('year.monthLabel', { month: index + 1, monthName: monthLabel(index) }),
      total: bucket.length,
      done,
      overdue,
      ratio: 0,
    };
  });

  for (const month of months) {
    month.ratio = maxDone > 0 ? Math.round((month.done / maxDone) * 100) : 0;
  }

  return {
    year,
    title: yearTitle(year),
    months,
    total,
    done: doneTotal,
    overdue: overdueTotal,
    maxTotal,
    maxDone,
  };
}

/** 某月第一天 `YYYY-MM-DD`（年卡下钻到月待办时用）。 */
export function firstOfMonth(year: number, month: number): string {
  return formatDate(year, month, 1);
}
