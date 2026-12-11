/**
 * 循环任务视图的纯计算：四筛选、剩余天数、规则字段文案、新建校验。
 *
 * 全部是纯函数，不碰 DOM、也不读存储；视图把 Repository 的结果传进来。
 * 展示口径以功能清单 F-109–F-123 为准：
 * - 「今日执行」按 `nextRun` 是否等于今天过滤（原型按 status === 'today' 恒为空，F-123 已修）；
 * - 完成次数只展示真实 `completedCount`，仓库没有计划总次数，因此不编造分母与百分比；
 * - 规则字段用本地化标签，不上屏 frontmatter 字段名。
 */
import type { RecurrenceRule, RecurrenceStatus } from './types';
import { parseDate, todayLocal } from '../storage/date';
import { parseRecurrenceExpression } from '../storage/recurrence';
import { t } from '../i18n';
import { WEEKDAY_LABELS, monthLabel } from '../i18n/datetime';

/** 四筛选。 */
export type RecurrenceFilter = 'all' | 'today' | 'active' | 'paused';

export interface RecurrenceFilterDefinition {
  id: RecurrenceFilter;
  label: string;
}

/** 2×2 筛选项与顺序（F-111）。 */
export const RECURRENCE_FILTERS: readonly RecurrenceFilterDefinition[] = [
  { id: 'all', label: t('recur.filter.all') },
  { id: 'today', label: t('recur.filter.today') },
  { id: 'active', label: t('recur.filter.active') },
  { id: 'paused', label: t('recur.filter.paused') },
] as const;

/** `YYYY-MM-DD` 距今天的天数差；日期非法返回 null。 */
export function daysBetween(from: string, to: string): number | null {
  const a = parseDate(from);
  const b = parseDate(to);
  if (!a || !b) return null;
  const start = Date.UTC(a.year, a.month - 1, a.day);
  const end = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((end - start) / 86_400_000);
}

/** 规则剩余天数：正数表示还有 N 天，0 表示今天，负数表示逾期。 */
export function daysUntil(date: string | undefined, today: string): number | null {
  if (!date) return null;
  return daysBetween(today, date);
}

/** 规则卡 / 详情里的「今天 / 还有 N 天」。 */
export function remainingLabel(date: string | undefined, today: string): string {
  const left = daysUntil(date, today);
  if (left === null) return t('recur.remaining.unscheduled');
  if (left === 0) return t('recur.remaining.today');
  if (left > 0) return t('recur.remaining.days', { days: left });
  return t('recur.remaining.overdue', { days: Math.abs(left) });
}

/** 本地化日期，如 `2026年3月8日 周日` / `Sun, Mar 8, 2026`；非法输入原样返回。 */
export function formatRuleDate(date: string | undefined): string {
  if (!date) return t('recur.unset');
  const parts = parseDate(date);
  if (!parts) return date;
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  return t('date.full', {
    year: parts.year,
    month: monthLabel(parts.month - 1),
    day: parts.day,
    weekday: WEEKDAY_LABELS[weekday],
  });
}

/** 规则是否在「今日执行」里。 */
export function isDueToday(rule: RecurrenceRule, today: string): boolean {
  return rule.nextRun === today;
}

/** 当前筛选下可见的规则；顺序沿用 Repository 返回值。 */
export function filterRecurrenceRules(
  rules: readonly RecurrenceRule[],
  filter: RecurrenceFilter,
  today: string,
): RecurrenceRule[] {
  switch (filter) {
    case 'today':
      return rules.filter((rule) => isDueToday(rule, today));
    case 'active':
      return rules.filter((rule) => rule.status === 'active');
    case 'paused':
      return rules.filter((rule) => rule.status === 'paused');
    default:
      return [...rules];
  }
}

/** 四筛选的实时计数（F-111）。 */
export function countRecurrenceRules(
  rules: readonly RecurrenceRule[],
  today: string,
): Record<RecurrenceFilter, number> {
  return {
    all: rules.length,
    today: rules.filter((rule) => isDueToday(rule, today)).length,
    active: rules.filter((rule) => rule.status === 'active').length,
    paused: rules.filter((rule) => rule.status === 'paused').length,
  };
}

/** 状态标签：活跃 / 暂停（F-115 / F-120）。 */
export function recurrenceStatusLabel(status: RecurrenceStatus): string {
  return status === 'active' ? t('recur.status.active') : t('recur.status.paused');
}

/**
 * 规则是否已经走到结束日之外。
 *
 * 只影响展示（「已结束」），不改 `status`——用户主动暂停仍是「暂停」。
 * 结束日当天还能有实例；今天已晚于结束日且没有更早的待生成次数时结束。
 */
export function isRuleEnded(rule: RecurrenceRule, today: string): boolean {
  if (rule.status !== 'active' || !rule.endDate || !parseDate(rule.endDate)) return false;
  if (rule.endDate < today) {
    // 没有 nextRun 时用开始日当「是否还有更早的待生成次数」的兜底；
    // 开始日也晚于结束日才算真的没有可生成的了。
    const pending = rule.nextRun ?? rule.startDate;
    return !pending || !parseDate(pending) || pending > rule.endDate;
  }
  return Boolean(rule.nextRun && rule.nextRun > rule.endDate);
}

/** 卡片 / 详情展示用状态：活跃 / 暂停 / 已结束。 */
export function ruleStatusLabel(rule: RecurrenceRule, today: string): string {
  return isRuleEnded(rule, today) ? t('recur.status.ended') : recurrenceStatusLabel(rule.status);
}

/** 详情「重复规则」：原表达式 + 本地化标注，不另造私有格式。 */
export function ruleExpressionLabel(rule: Pick<RecurrenceRule, 'expression' | 'whenDone'>): string {
  const expression = rule.expression?.trim() || t('recur.unset');
  if (!rule.whenDone) return expression;
  return `${expression} · ${t('recur.expression.whenDone')}`;
}

/** 「跳过本次」只对进行中、且还有下一次（未超过结束日）的规则可用。 */
export function canSkipRule(rule: RecurrenceRule, today: string): boolean {
  if (rule.status !== 'active') return false;
  if (!rule.nextRun || !parseDate(rule.nextRun)) return false;
  if (isRuleEnded(rule, today)) return false;
  if (rule.endDate && parseDate(rule.endDate) && rule.nextRun > rule.endDate) return false;
  return true;
}

/** 批量模式下的全选 / 清空语义目标。 */
export type BulkSelectTarget = 'all' | 'none' | 'invert';

/**
 * 批量选择的全选 / 清空（F-110 `☰`）。
 *
 * `all` 选中当前筛选下可见的全部规则；`none` 清空；`invert` 反选。
 * 只处理传入的可见规则，已隐藏项的选择不会凭空出现。
 */
export function bulkToggleSelection(
  visible: readonly RecurrenceRule[],
  selected: ReadonlySet<string>,
  target: BulkSelectTarget,
): Set<string> {
  if (target === 'none') return new Set();
  if (target === 'invert') {
    const next = new Set<string>();
    for (const rule of visible) if (!selected.has(rule.id)) next.add(rule.id);
    return next;
  }
  return new Set(visible.map((rule) => rule.id));
}

/**
 * 批量暂停 / 恢复：只返回**需要改动**的规则，已处于目标状态的跳过。
 *
 * 这样批量恢复暂停里的规则不会顺手把活跃规则也写一遍，减少无谓写回。
 */
export function rulesNeedingStatus(
  rules: readonly RecurrenceRule[],
  selected: ReadonlySet<string>,
  status: RecurrenceStatus,
): RecurrenceRule[] {
  return rules.filter((rule) => selected.has(rule.id) && rule.status !== status);
}

/** 批量动作的结果摘要，用于 toast 文案。 */
export interface BulkOutcome {
  done: number;
  skipped: number;
  failed: number;
}

/** 汇总批量动作结果，失败非零时由视图换更醒目的提示。 */
export function bulkOutcome(done: number, skipped: number, failed: number): BulkOutcome {
  return { done, skipped, failed };
}

/** 批量暂停 / 恢复后的提示文案，例如「已暂停 2 条，1 条已是暂停」。 */
export function bulkStatusMessage(action: 'pause' | 'resume', outcome: BulkOutcome): string {
  const paused = action === 'pause';
  const parts = [
    t(paused ? 'recur.bulk.status.paused' : 'recur.bulk.status.resumed', {
      count: outcome.done,
    }),
  ];
  if (outcome.skipped > 0) {
    parts.push(
      t(paused ? 'recur.bulk.skipped.paused' : 'recur.bulk.skipped.resumed', {
        count: outcome.skipped,
      }),
    );
  }
  if (outcome.failed > 0) parts.push(t('recur.bulk.failed', { count: outcome.failed }));
  return parts.join(t('recur.bulk.separator'));
}

/** 批量删除的确认文案；列出前几条标题，条数多时用「等」省略。 */
export function bulkDeleteMessage(titles: readonly string[]): string {
  const names = titles.map((title) =>
    t('recur.bulk.nameQuote', { title: title || t('recur.untitled') }),
  );
  const shown = names.slice(0, 3).join(t('recur.bulk.nameSeparator'));
  const tail = names.length > 3 ? t('recur.bulk.etc') : '';
  return t('recur.bulk.deleteMessage', {
    count: names.length,
    names: `${shown}${tail}`,
  });
}

/** 频率本地化名（不含间隔）。 */
export function frequencyLabel(rule: Pick<RecurrenceRule, 'frequency'>): string {
  switch (rule.frequency) {
    case 'day':
      return t('recur.freq.day');
    case 'week':
      return t('recur.freq.week');
    case 'month':
      return t('recur.freq.month');
    case 'quarter':
      return t('recur.freq.quarter');
    case 'year':
      return t('recur.freq.year');
    default:
      return t('recur.freq.custom');
  }
}

/** 频率间隔的单位（只在间隔 > 1 时出现）。 */
const FREQUENCY_UNIT_KEYS = {
  day: 'recur.unit.day',
  week: 'recur.unit.week',
  month: 'recur.unit.month',
  quarter: 'recur.unit.quarter',
  year: 'recur.unit.year',
} as const;

/** 频率 + 间隔，如 `每 2 周`。 */
export function cadenceLabel(rule: Pick<RecurrenceRule, 'frequency' | 'interval'>): string {
  const base = frequencyLabel(rule);
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  if (interval === 1) return base;
  const unitKey = FREQUENCY_UNIT_KEYS[rule.frequency];
  if (!unitKey) return base;
  return t('recur.cadence.interval', { interval, unit: t(unitKey) });
}

/** 估时文案：`30 分钟` / `未设置估时`。 */
export function estimateLabel(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return t('recur.estimate.unset');
  if (minutes % 60 === 0) return t('recur.estimate.hours', { hours: minutes / 60 });
  return t('recur.estimate.minutes', { minutes });
}

/** 已执行次数（真实 `completedCount`），没有记录时显示 0。 */
export function completedCount(rule: Pick<RecurrenceRule, 'completedCount'>): number {
  const value = rule.completedCount;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 完成情况文案；不编造计划总次数与百分比。 */
export function completionLabel(rule: Pick<RecurrenceRule, 'completedCount'>): string {
  const count = completedCount(rule);
  return count > 0
    ? t('recur.completion.count', { count })
    : t('recur.completion.none');
}

/**
 * 规则字段（F-118）：本地化标签 + 真实值。
 * 只放进有数据的项，避免一排「未设置」。
 */
export interface RuleField {
  key: string;
  label: string;
  value: string;
}

export function ruleFields(rule: RecurrenceRule, today: string): RuleField[] {
  const fields: RuleField[] = [
    { key: 'frequency', label: t('recur.field.frequency'), value: cadenceLabel(rule) },
    { key: 'expression', label: t('recur.field.expression'), value: rule.expression || t('recur.unset') },
    { key: 'status', label: t('recur.field.status'), value: ruleStatusLabel(rule, today) },
    { key: 'nextRun', label: t('recur.field.nextRun'), value: formatRuleDate(rule.nextRun) },
  ];
  if (rule.startDate) fields.push({ key: 'start', label: t('recur.field.start'), value: formatRuleDate(rule.startDate) });
  if (rule.endDate) fields.push({ key: 'end', label: t('recur.field.end'), value: formatRuleDate(rule.endDate) });
  if (rule.estimatedMinutes) {
    fields.push({ key: 'estimate', label: t('recur.field.estimate'), value: estimateLabel(rule.estimatedMinutes) });
  }
  if (rule.nextRun) {
    fields.push({ key: 'remaining', label: t('recur.field.remaining'), value: remainingLabel(rule.nextRun, today) });
  }
  return fields;
}

/**
 * 校验新建表单。
 *
 * 表达式必须能被 `parseRecurrenceExpression` 接受，且锚点日期合法；
 * 校验失败只返回提示，不写任何文件。
 */
export interface NewRuleDraft {
  title: string;
  expression: string;
  status: RecurrenceStatus;
  estimatedMinutes?: number;
  startDate?: string;
  endDate?: string;
}

export type RuleValidation =
  | { ok: true; draft: NewRuleDraft }
  | { ok: false; message: string };

export function validateNewRule(
  title: string,
  expression: string,
  status: RecurrenceStatus,
  startDate: string,
  estimateText: string,
  today = todayLocal(new Date()),
  endDate = '',
): RuleValidation {
  const cleanTitle = title.trim();
  if (!cleanTitle) return { ok: false, message: t('recur.validate.titleRequired') };

  const cleanExpression = expression.trim();
  if (!cleanExpression) return { ok: false, message: t('recur.validate.expressionRequired') };

  const anchor = startDate.trim() || today;
  if (!parseDate(anchor)) return { ok: false, message: t('recur.validate.startFormat') };
  if (!parseRecurrenceExpression(cleanExpression, anchor)) {
    return {
      ok: false,
      message: t('recur.validate.expressionInvalid'),
    };
  }

  const cleanEnd = endDate.trim();
  if (cleanEnd) {
    if (!parseDate(cleanEnd)) return { ok: false, message: t('recur.validate.endFormat') };
    if (cleanEnd < anchor) return { ok: false, message: t('recur.validate.endBeforeStart') };
  }

  let estimatedMinutes: number | undefined;
  const estimate = estimateText.trim();
  if (estimate) {
    const value = Number(estimate);
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, message: t('recur.validate.estimatePositive') };
    }
    estimatedMinutes = Math.round(value);
  }

  return {
    ok: true,
    draft: {
      title: cleanTitle,
      expression: cleanExpression,
      status,
      estimatedMinutes,
      startDate: anchor,
      endDate: cleanEnd || undefined,
    },
  };
}
