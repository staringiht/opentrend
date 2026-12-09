/**
 * 循环任务视图的纯逻辑：四筛选 / 今日执行 / 剩余天数 / 字段文案 / 新建校验。
 *
 * 重点锁住 F-123：原型拿 status 与 'today' 比导致恒空，这里必须按 nextRun 判今天。
 */
import { describe, expect, it } from 'vitest';
import {
  RECURRENCE_FILTERS,
  bulkDeleteMessage,
  bulkOutcome,
  bulkStatusMessage,
  bulkToggleSelection,
  rulesNeedingStatus,
  cadenceLabel,
  canSkipRule,
  completedCount,
  completionLabel,
  countRecurrenceRules,
  daysBetween,
  daysUntil,
  estimateLabel,
  filterRecurrenceRules,
  formatRuleDate,
  frequencyLabel,
  isDueToday,
  isRuleEnded,
  recurrenceStatusLabel,
  ruleExpressionLabel,
  ruleStatusLabel,
  remainingLabel,
  ruleFields,
  validateNewRule,
} from '../src/model/recurrence';
import type { RecurrenceRule } from '../src/model/types';

const TODAY = '2026-03-04';

function rule(partial: Partial<RecurrenceRule> = {}): RecurrenceRule {
  return {
    id: partial.id ?? `Tend/循环/${Math.random().toString(36).slice(2)}.md`,
    taskId: partial.taskId ?? 'Tend/循环/约定.md',
    title: partial.title ?? '每周复盘',
    expression: partial.expression ?? 'every week on Sunday',
    frequency: partial.frequency ?? 'week',
    interval: partial.interval ?? 1,
    status: partial.status ?? 'active',
    ...partial,
  };
}

describe('循环任务：四筛选与今日执行（F-111 / F-123）', () => {
  const rules = [
    rule({ id: 'a', title: '今天到期', nextRun: TODAY, status: 'active' }),
    rule({ id: 'b', title: '三天后', nextRun: '2026-03-07', status: 'active' }),
    rule({ id: 'c', title: '暂停中', nextRun: '2026-03-10', status: 'paused' }),
  ];

  it('四个筛选项与顺序固定：总数 / 今日执行 / 活跃 / 暂停', () => {
    expect(RECURRENCE_FILTERS.map((filter) => filter.id)).toEqual([
      'all',
      'today',
      'active',
      'paused',
    ]);
    expect(RECURRENCE_FILTERS.map((filter) => filter.label)).toEqual([
      '总数',
      '今日执行',
      '活跃',
      '暂停',
    ]);
  });

  it('计数来自真实规则', () => {
    expect(countRecurrenceRules(rules, TODAY)).toEqual({
      all: 3,
      today: 1,
      active: 2,
      paused: 1,
    });
  });

  it('今日执行按 nextRun === 今天，而不是拿 status 比 today', () => {
    const today = filterRecurrenceRules(rules, 'today', TODAY);
    expect(today.map((item) => item.id)).toEqual(['a']);
    expect(isDueToday(rules[0], TODAY)).toBe(true);
    expect(isDueToday(rules[0], '2026-03-05')).toBe(false);
    // 状态值永远不是 'today'，这里确认筛选不依赖状态
    expect(rules.every((item) => item.status !== ('today' as unknown as 'active'))).toBe(true);
  });

  it('活跃 / 暂停按 status 过滤，总数不改变顺序', () => {
    expect(filterRecurrenceRules(rules, 'active', TODAY).map((item) => item.id)).toEqual(['a', 'b']);
    expect(filterRecurrenceRules(rules, 'paused', TODAY).map((item) => item.id)).toEqual(['c']);
    expect(filterRecurrenceRules(rules, 'all', TODAY).map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('空规则时四项计数都是 0', () => {
    expect(countRecurrenceRules([], TODAY)).toEqual({ all: 0, today: 0, active: 0, paused: 0 });
  });
});

describe('循环任务：天数与文案（F-115 / F-116）', () => {
  it('日期差按日历日计算', () => {
    expect(daysBetween(TODAY, '2026-03-07')).toBe(3);
    expect(daysBetween(TODAY, TODAY)).toBe(0);
    expect(daysBetween(TODAY, '2026-02-28')).toBe(-4);
    expect(daysBetween('2026-13-01', TODAY)).toBeNull();
  });

  it('没有 nextRun 时给明确文案，不算成今天', () => {
    expect(daysUntil(undefined, TODAY)).toBeNull();
    expect(remainingLabel(undefined, TODAY)).toBe('未安排下次执行');
  });

  it('「今天 / 还有 N 天 / 已逾期 N 天」', () => {
    expect(remainingLabel(TODAY, TODAY)).toBe('今天');
    expect(remainingLabel('2026-03-09', TODAY)).toBe('还有 5 天');
    expect(remainingLabel('2026-03-01', TODAY)).toBe('已逾期 3 天');
  });

  it('中文日期与非法输入', () => {
    expect(formatRuleDate('2026-03-08')).toBe('2026年3月8日 周日');
    expect(formatRuleDate(undefined)).toBe('未设置');
    expect(formatRuleDate('不是日期')).toBe('不是日期');
  });

  it('状态、频率与估时文案', () => {
    expect(recurrenceStatusLabel('active')).toBe('活跃');
    expect(recurrenceStatusLabel('paused')).toBe('暂停');
    expect(frequencyLabel({ frequency: 'week' })).toBe('每周');
    expect(cadenceLabel({ frequency: 'week', interval: 2 })).toBe('每 2 周');
    expect(cadenceLabel({ frequency: 'month', interval: 1 })).toBe('每月');
    expect(estimateLabel(30)).toBe('30 分钟');
    expect(estimateLabel(60)).toBe('1 小时');
    expect(estimateLabel(undefined)).toBe('未设置估时');
  });
});

describe('循环任务：完成次数与规则字段（F-117 / F-118）', () => {
  it('完成次数只用真实字段，缺失按 0', () => {
    expect(completedCount({ completedCount: 12 })).toBe(12);
    expect(completedCount({ completedCount: 0 })).toBe(0);
    expect(completedCount({})).toBe(0);
    expect(completedCount({ completedCount: -3 })).toBe(0);
    expect(completionLabel({ completedCount: 4 })).toBe('已完成 4 次');
    expect(completionLabel({})).toBe('尚无完成记录');
  });

  it('规则字段用中文标签，不出现裸 frontmatter 字段名', () => {
    const fields = ruleFields(
      rule({
        expression: 'every month on the last day',
        estimatedMinutes: 45,
        nextRun: '2026-03-31',
        startDate: '2026-01-01',
        completedCount: 3,
      }),
      TODAY,
    );
    const labels = fields.map((field) => field.label);
    expect(labels).toEqual(['频率', '表达式', '状态', '下次执行', '开始日期', '估时', '剩余']);
    expect(labels.join('')).not.toMatch(/recurrenceType|targetTime|nextRun|recurring_tasks/);
    expect(fields.find((field) => field.key === 'nextRun')?.value).toBe('2026年3月31日 周二');
    expect(fields.find((field) => field.key === 'remaining')?.value).toBe('还有 27 天');
    expect(fields.find((field) => field.key === 'estimate')?.value).toBe('45 分钟');
  });

  it('没有估时 / 开始日期时不硬塞字段', () => {
    const fields = ruleFields(rule({ nextRun: TODAY }), TODAY);
    expect(fields.map((field) => field.key)).toEqual([
      'frequency',
      'expression',
      'status',
      'nextRun',
      'remaining',
    ]);
  });
});

describe('循环任务：新建校验（F-114）', () => {
  it('合法输入返回整理后的草稿', () => {
    const result = validateNewRule(
      '  每周复盘  ',
      'every week on Monday',
      'active',
      '2026-03-09',
      '30',
      TODAY,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft).toEqual({
      title: '每周复盘',
      expression: 'every week on Monday',
      status: 'active',
      estimatedMinutes: 30,
      startDate: '2026-03-09',
    });
  });

  it('标题 / 表达式为空都拒绝', () => {
    expect(validateNewRule('', 'every day', 'active', '', '', TODAY)).toEqual({
      ok: false,
      message: '请填写循环任务名称',
    });
    expect(validateNewRule('名称', '  ', 'active', '', '', TODAY)).toEqual({
      ok: false,
      message: '请填写循环表达式',
    });
  });

  it('解析器不接受的表达式拒绝写入', () => {
    const result = validateNewRule('名称', '每周一次', 'active', '', '', TODAY);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/无法识别/);
  });

  it('日期与估时非法都拒绝', () => {
    expect(validateNewRule('名称', 'every day', 'active', '2026-02-30', '', TODAY)).toEqual({
      ok: false,
      message: '开始日期格式应为 YYYY-MM-DD',
    });
    expect(validateNewRule('名称', 'every day', 'active', '', 'abc', TODAY)).toEqual({
      ok: false,
      message: '估时需为正整数（分钟）',
    });
  });

  it('开始日期留空时回落到今天，估时留空不写入', () => {
    const result = validateNewRule('名称', 'every day', 'paused', '', '', TODAY);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.startDate).toBe(TODAY);
    expect(result.draft.estimatedMinutes).toBeUndefined();
  });

  it('结束日期可留空，填写时不得早于开始日期', () => {
    const ok = validateNewRule('名称', 'every day', 'active', '2026-03-04', '', TODAY, '2026-03-10');
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.draft.endDate).toBe('2026-03-10');

    const empty = validateNewRule('名称', 'every day', 'active', '2026-03-04', '', TODAY, '');
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.draft.endDate).toBeUndefined();

    expect(
      validateNewRule('名称', 'every day', 'active', '2026-03-04', '', TODAY, '2026-03-03'),
    ).toEqual({ ok: false, message: '结束日期不能早于开始日期' });
    expect(
      validateNewRule('名称', 'every day', 'active', '2026-03-04', '', TODAY, '2026-02-30'),
    ).toEqual({ ok: false, message: '结束日期格式应为 YYYY-MM-DD' });
  });
});

describe('循环任务：按完成日 / 已结束 / 跳过本次', () => {
  it('详情重复规则用中文标出按完成日计算，不改表达式本身', () => {
    expect(ruleExpressionLabel({ expression: 'every week on Tuesday when done', whenDone: true })).toBe(
      'every week on Tuesday when done · 按完成日计算',
    );
    expect(ruleExpressionLabel({ expression: 'every day', whenDone: false })).toBe('every day');
  });

  it('结束日之外显示已结束，但不把 status 改成暂停', () => {
    const ended = rule({
      status: 'active',
      endDate: '2026-03-01',
      nextRun: '2026-03-08',
      expression: 'every week',
    });
    expect(isRuleEnded(ended, TODAY)).toBe(true);
    expect(ruleStatusLabel(ended, TODAY)).toBe('已结束');
    expect(ended.status).toBe('active');
    expect(recurrenceStatusLabel(ended.status)).toBe('活跃');
    expect(ruleFields(ended, TODAY).find((field) => field.key === 'status')?.value).toBe('已结束');

    // 结束日当天 / 之前不算结束
    expect(isRuleEnded(rule({ endDate: TODAY, nextRun: TODAY }), TODAY)).toBe(false);
    // 暂停仍是暂停，不和已结束混淆
    expect(isRuleEnded(rule({ status: 'paused', endDate: '2026-03-01' }), TODAY)).toBe(false);
    expect(ruleStatusLabel(rule({ status: 'paused', endDate: '2026-03-01' }), TODAY)).toBe('暂停');
  });

  it('跳过本次只对进行中且有下一次的规则可用', () => {
    expect(canSkipRule(rule({ status: 'active', nextRun: TODAY }), TODAY)).toBe(true);
    expect(canSkipRule(rule({ status: 'paused', nextRun: TODAY }), TODAY)).toBe(false);
    expect(canSkipRule(rule({ status: 'active' }), TODAY)).toBe(false);
    expect(
      canSkipRule(rule({ status: 'active', nextRun: '2026-03-08', endDate: '2026-03-05' }), TODAY),
    ).toBe(false);
    expect(
      canSkipRule(rule({ status: 'active', nextRun: '2026-03-05', endDate: '2026-03-05' }), TODAY),
    ).toBe(true);
  });
});

describe('批量操作纯逻辑（F-110 `☰`）', () => {
  const a = rule({ id: 'a', title: '甲', status: 'active' });
  const b = rule({ id: 'b', title: '乙', status: 'paused' });
  const c = rule({ id: 'c', title: '丙', status: 'active' });
  const all = [a, b, c];

  it('全选只选当前可见项，清空与反选不越界', () => {
    expect([...bulkToggleSelection(all, new Set(), 'all')]).toEqual(['a', 'b', 'c']);
    expect([...bulkToggleSelection([a, c], new Set(['b']), 'all')]).toEqual(['a', 'c']);
    expect([...bulkToggleSelection(all, new Set(['a', 'b']), 'none')]).toEqual([]);
    expect([...bulkToggleSelection(all, new Set(['a']), 'invert')]).toEqual(['b', 'c']);
  });

  it('只挑出状态需要改的规则，已是目标状态的跳过', () => {
    expect(rulesNeedingStatus(all, new Set(['a', 'b', 'c']), 'active').map((r) => r.id)).toEqual([
      'b',
    ]);
    expect(rulesNeedingStatus(all, new Set(['a']), 'paused').map((r) => r.id)).toEqual(['a']);
    expect(rulesNeedingStatus(all, new Set(), 'paused')).toEqual([]);
  });

  it('结果文案包含完成 / 跳过 / 失败三类计数', () => {
    expect(bulkStatusMessage('pause', bulkOutcome(2, 0, 0))).toBe('已暂停 2 条循环任务');
    expect(bulkStatusMessage('resume', bulkOutcome(1, 2, 0))).toBe(
      '已恢复 1 条循环任务，2 条已是恢复状态',
    );
    expect(bulkStatusMessage('pause', bulkOutcome(1, 1, 1))).toContain('1 条失败');
    expect(bulkOutcome(1, 2, 3)).toEqual({ done: 1, skipped: 2, failed: 3 });
  });

  it('删除确认文案带条数与前三条标题，缺标题用兜底名', () => {
    expect(bulkDeleteMessage(['甲', '乙'])).toContain('确定删除 2 条循环任务');
    expect(bulkDeleteMessage(['甲', '乙'])).toContain('「甲」、「乙」');
    expect(bulkDeleteMessage(['甲', '乙'])).toContain('回收站');
    expect(bulkDeleteMessage(['甲', '乙', '丙', '丁'])).toContain('「甲」、「乙」、「丙」 等');
    expect(bulkDeleteMessage([''])).toContain('未命名循环任务');
  });
});
