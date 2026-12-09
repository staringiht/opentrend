/**
 * 循环任务视图的纯计算：四筛选、剩余天数、规则字段文案、新建校验。
 *
 * 全部是纯函数，不碰 DOM、也不读存储；视图把 Repository 的结果传进来。
 * 展示口径以功能清单 F-109–F-123 为准：
 * - 「今日执行」按 `nextRun` 是否等于今天过滤（原型按 status === 'today' 恒为空，F-123 已修）；
 * - 完成次数只展示真实 `completedCount`，仓库没有计划总次数，因此不编造分母与百分比；
 * - 规则字段用中文标签，不上屏 frontmatter 字段名。
 */
import type { RecurrenceRule, RecurrenceStatus } from './types';
import { parseDate, todayLocal } from '../storage/date';
import { parseRecurrenceExpression } from '../storage/recurrence';

/** 四筛选。 */
export type RecurrenceFilter = 'all' | 'today' | 'active' | 'paused';

export interface RecurrenceFilterDefinition {
  id: RecurrenceFilter;
  label: string;
}

/** 2×2 筛选项与顺序（F-111）。 */
export const RECURRENCE_FILTERS: readonly RecurrenceFilterDefinition[] = [
  { id: 'all', label: '总数' },
  { id: 'today', label: '今日执行' },
  { id: 'active', label: '活跃' },
  { id: 'paused', label: '暂停' },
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
  if (left === null) return '未安排下次执行';
  if (left === 0) return '今天';
  if (left > 0) return `还有 ${left} 天`;
  return `已逾期 ${Math.abs(left)} 天`;
}

/** 中文日期，如 `2026年3月8日 周日`；非法输入原样返回。 */
export function formatRuleDate(date: string | undefined): string {
  if (!date) return '未设置';
  const parts = parseDate(date);
  if (!parts) return date;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
  ];
  return `${parts.year}年${parts.month}月${parts.day}日 ${week}`;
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
  return status === 'active' ? '活跃' : '暂停';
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
  return isRuleEnded(rule, today) ? '已结束' : recurrenceStatusLabel(rule.status);
}

/** 详情「重复规则」：原表达式 + 中文标注，不另造私有格式。 */
export function ruleExpressionLabel(rule: Pick<RecurrenceRule, 'expression' | 'whenDone'>): string {
  const expression = rule.expression?.trim() || '未设置';
  if (!rule.whenDone) return expression;
  return `${expression} · 按完成日计算`;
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
  const verb = action === 'pause' ? '暂停' : '恢复';
  const parts = [`已${verb} ${outcome.done} 条循环任务`];
  if (outcome.skipped > 0) parts.push(`${outcome.skipped} 条已是${verb}状态`);
  if (outcome.failed > 0) parts.push(`${outcome.failed} 条失败`);
  return parts.join('，');
}

/** 批量删除的确认文案；列出前几条标题，条数多时用「等」省略。 */
export function bulkDeleteMessage(titles: readonly string[]): string {
  const names = titles.map((title) => `「${title || '未命名循环任务'}」`);
  const shown = names.slice(0, 3).join('、');
  const tail = names.length > 3 ? ' 等' : '';
  return (
    `确定删除 ${names.length} 条循环任务（${shown}${tail}）？` +
    '规则笔记会移入回收站，已生成的实例任务行保持不变。'
  );
}

/** 频率中文名（不含间隔）。 */
export function frequencyLabel(rule: Pick<RecurrenceRule, 'frequency'>): string {
  switch (rule.frequency) {
    case 'day':
      return '每天';
    case 'week':
      return '每周';
    case 'month':
      return '每月';
    case 'quarter':
      return '每季';
    case 'year':
      return '每年';
    default:
      return '自定义';
  }
}

/** 频率 + 间隔，如 `每 2 周`。 */
export function cadenceLabel(rule: Pick<RecurrenceRule, 'frequency' | 'interval'>): string {
  const base = frequencyLabel(rule);
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  if (interval === 1) return base;
  return base.replace(/^每/, `每 ${interval} `);
}

/** 估时文案：`30 分钟` / `未设置估时`。 */
export function estimateLabel(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return '未设置估时';
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

/** 已执行次数（真实 `completedCount`），没有记录时显示 0。 */
export function completedCount(rule: Pick<RecurrenceRule, 'completedCount'>): number {
  const value = rule.completedCount;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 完成情况文案；不编造计划总次数与百分比。 */
export function completionLabel(rule: Pick<RecurrenceRule, 'completedCount'>): string {
  const count = completedCount(rule);
  return count > 0 ? `已完成 ${count} 次` : '尚无完成记录';
}

/**
 * 规则字段（F-118）：中文标签 + 真实值。
 * 只放进有数据的项，避免一排「未设置」。
 */
export interface RuleField {
  key: string;
  label: string;
  value: string;
}

export function ruleFields(rule: RecurrenceRule, today: string): RuleField[] {
  const fields: RuleField[] = [
    { key: 'frequency', label: '频率', value: cadenceLabel(rule) },
    { key: 'expression', label: '表达式', value: rule.expression || '未设置' },
    { key: 'status', label: '状态', value: ruleStatusLabel(rule, today) },
    { key: 'nextRun', label: '下次执行', value: formatRuleDate(rule.nextRun) },
  ];
  if (rule.startDate) fields.push({ key: 'start', label: '开始日期', value: formatRuleDate(rule.startDate) });
  if (rule.endDate) fields.push({ key: 'end', label: '结束日期', value: formatRuleDate(rule.endDate) });
  if (rule.estimatedMinutes) {
    fields.push({ key: 'estimate', label: '估时', value: estimateLabel(rule.estimatedMinutes) });
  }
  if (rule.nextRun) {
    fields.push({ key: 'remaining', label: '剩余', value: remainingLabel(rule.nextRun, today) });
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
  if (!cleanTitle) return { ok: false, message: '请填写循环任务名称' };

  const cleanExpression = expression.trim();
  if (!cleanExpression) return { ok: false, message: '请填写循环表达式' };

  const anchor = startDate.trim() || today;
  if (!parseDate(anchor)) return { ok: false, message: '开始日期格式应为 YYYY-MM-DD' };
  if (!parseRecurrenceExpression(cleanExpression, anchor)) {
    return {
      ok: false,
      message: '无法识别该循环表达式，例如 every week on Monday / every month on the last day',
    };
  }

  const cleanEnd = endDate.trim();
  if (cleanEnd) {
    if (!parseDate(cleanEnd)) return { ok: false, message: '结束日期格式应为 YYYY-MM-DD' };
    if (cleanEnd < anchor) return { ok: false, message: '结束日期不能早于开始日期' };
  }

  let estimatedMinutes: number | undefined;
  const estimate = estimateText.trim();
  if (estimate) {
    const value = Number(estimate);
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, message: '估时需为正整数（分钟）' };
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
