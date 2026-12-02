import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INSTANCE_FILE,
  hasInstance,
  instanceBlockId,
  nextOccurrence,
  occurrencesBetween,
  parseRecurrenceExpression,
  planRecurrenceInstances,
  previewNextOccurrence,
  renderInstanceLine,
  type RecurrenceTemplate,
} from '../src/storage/recurrence';

function specOf(expression: string, anchor = '2026-03-04') {
  const spec = parseRecurrenceExpression(expression, anchor);
  expect(spec, expression).not.toBeNull();
  return spec!;
}

function next(expression: string, after: string, anchor = after): string | null {
  return nextOccurrence(specOf(expression, anchor), after);
}

describe('循环规则：解析', () => {
  it('识别单位与默认间隔', () => {
    expect(specOf('every day')).toMatchObject({ unit: 'day', interval: 1 });
    expect(specOf('every 3 days')).toMatchObject({ unit: 'day', interval: 3 });
    expect(specOf('every week')).toMatchObject({ unit: 'week', interval: 1 });
    expect(specOf('every month')).toMatchObject({ unit: 'month', interval: 1 });
    expect(specOf('every year')).toMatchObject({ unit: 'year', interval: 1 });
    expect(specOf('every quarter')).toMatchObject({ unit: 'quarter', interval: 1 });
  });

  it('week 默认取锚点那天的星期几', () => {
    // 2026-03-04 是星期三
    expect(specOf('every week', '2026-03-04').weekdays).toEqual([3]);
  });

  it('week on 多个星期几（逗号 / and / 空格）', () => {
    expect(specOf('every week on Mon,Wed').weekdays).toEqual([1, 3]);
    expect(specOf('every week on Monday and Thursday').weekdays).toEqual([1, 4]);
    expect(specOf('every week on 一,三,五').weekdays).toEqual([1, 3, 5]);
    expect(specOf('every 2 weeks on Friday').weekdays).toEqual([5]);
  });

  it('month on 具体日 / 序数 / 最后一天', () => {
    expect(specOf('every month on 15').monthDay).toBe(15);
    expect(specOf('every month on the 15th').monthDay).toBe(15);
    expect(specOf('every month on last').monthDay).toBe('last');
    expect(specOf('every 3 months on 1').monthDay).toBe(1);
  });

  it('year 的月份与日期（ISO / 英文月 / 默认锚点）', () => {
    expect(specOf('every year on 11-20')).toMatchObject({ month: 11, day: 20 });
    expect(specOf('every year on November 20')).toMatchObject({ month: 11, day: 20 });
    expect(specOf('every year', '2026-03-04')).toMatchObject({ month: 3, day: 4 });
  });

  it('大小写、前后空白、🔁 前缀都能容忍', () => {
    expect(specOf('  EVERY WEEK ON MON,WED  ').weekdays).toEqual([1, 3]);
    expect(specOf('🔁 every 2 days').interval).toBe(2);
  });

  it('无法识别的表达式返回 null', () => {
    for (const expression of ['', '   ', '每天', 'every fortnight', 'every month on 99']) {
      expect(parseRecurrenceExpression(expression, '2026-03-04'), expression).toBeNull();
    }
    expect(parseRecurrenceExpression('every day', '2026-02-30')).toBeNull();
  });
});

describe('循环规则：下一次计算', () => {
  it('every day', () => {
    expect(next('every day', '2026-03-04')).toBe('2026-03-05');
    expect(next('every day', '2026-03-31')).toBe('2026-04-01');
    expect(next('every day', '2026-12-31')).toBe('2027-01-01');
    expect(nextOccurrence(specOf('every day', '2026-03-04'), '2026-03-04', true)).toBe(
      '2026-03-04',
    );
  });

  it('every N days 保持固定步长', () => {
    expect(next('every 3 days', '2026-03-04')).toBe('2026-03-07');
    expect(next('every 10 days', '2026-03-04')).toBe('2026-03-14');
    expect(next('every 2 days', '2026-02-28')).toBe('2026-03-02');
    // 连续推进得到等距序列
    const spec = specOf('every 7 days', '2026-03-04');
    expect(occurrencesBetween(spec, '2026-03-04', '2026-04-01')).toEqual([
      '2026-03-04',
      '2026-03-11',
      '2026-03-18',
      '2026-03-25',
      '2026-04-01',
    ]);
  });

  it('every week on Mon,Wed 只落在周一/周三', () => {
    expect(next('every week on Mon,Wed', '2026-03-04')).toBe('2026-03-09');
    // 周日之后的下一个触发是周一
    expect(next('every week on Mon,Wed', '2026-03-08')).toBe('2026-03-09');
    // 周一之后的下一个触发是周三
    expect(next('every week on Mon,Wed', '2026-03-09')).toBe('2026-03-11');
    expect(next('every week on Mon,Wed', '2026-03-11')).toBe('2026-03-16');

    const spec = specOf('every week on Mon,Wed', '2026-03-04');
    const dates = occurrencesBetween(spec, '2026-03-04', '2026-03-18');
    expect(dates).toEqual([
      '2026-03-04',
      '2026-03-09',
      '2026-03-11',
      '2026-03-16',
      '2026-03-18',
    ]);
    for (const date of dates) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      expect([1, 3]).toContain(weekday);
    }
  });

  it('every 2 weeks on Mon,Wed 跨周对齐', () => {
    const spec = specOf('every 2 weeks on Mon', '2026-03-02');
    expect(nextOccurrence(spec, '2026-03-02')).toBe('2026-03-16');
    expect(nextOccurrence(spec, '2026-03-16')).toBe('2026-03-30');
  });

  it('every month on 15', () => {
    expect(next('every month on 15', '2026-03-04')).toBe('2026-03-15');
    expect(next('every month on 15', '2026-03-15')).toBe('2026-04-15');
    expect(next('every month on 15', '2026-12-15')).toBe('2027-01-15');
    const dates = occurrencesBetween(specOf('every month on 15', '2026-01-15'), '2026-01-01', '2026-04-30');
    expect(dates).toEqual(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15']);
  });

  it('every month 默认锚点日；不存在的日期落到当月最后一天', () => {
    expect(next('every month', '2026-03-04', '2026-03-04')).toBe('2026-04-04');
    // 锚点 1 月 31 日 → 2 月落到 28 日（2026 非闰年）
    expect(next('every month', '2026-02-28', '2026-01-31')).toBe('2026-03-31');
    expect(next('every month on 31', '2026-01-31')).toBe('2026-02-28');
    expect(next('every month on 31', '2026-02-28')).toBe('2026-03-31');
  });

  it('every month on last 跟随月末', () => {
    expect(next('every month on last', '2026-01-31')).toBe('2026-02-28');
    expect(next('every month on last', '2026-02-28')).toBe('2026-03-31');
    expect(next('every month on last', '2024-02-29')).toBe('2024-03-31');
  });

  it('every quarter 每 3 个月', () => {
    expect(next('every quarter', '2026-03-04', '2026-03-04')).toBe('2026-06-04');
    expect(next('every quarter', '2026-11-15', '2026-02-15')).toBe('2027-02-15');
  });

  it('every year / every year on 11-20', () => {
    expect(next('every year', '2026-03-04', '2026-03-04')).toBe('2027-03-04');
    expect(next('every year on 11-20', '2026-03-04')).toBe('2026-11-20');
    expect(next('every year on 11-20', '2026-11-20')).toBe('2027-11-20');
    expect(next('every year on November 20', '2026-11-20')).toBe('2027-11-20');
    // 闰日规则落到非闰年时取 2 月 28 日
    expect(next('every year', '2025-02-28', '2024-02-29')).toBe('2026-02-28');
    expect(next('every 2 years', '2026-03-04', '2026-03-04')).toBe('2028-03-04');
  });

  it('previewNextOccurrence 与 nextOccurrence 一致', () => {
    expect(previewNextOccurrence('every week on Mon,Wed', '2026-03-04')).toBe('2026-03-04');
    expect(previewNextOccurrence('every month on 15', '2026-03-04')).toBe('2026-03-15');
    expect(previewNextOccurrence('not a rule', '2026-03-04')).toBeNull();
  });

  it('非法基准日期返回 null', () => {
    expect(nextOccurrence(specOf('every day'), '2026-13-01')).toBeNull();
  });
});

const TEMPLATE: RecurrenceTemplate = {
  id: 'Tend/循环/每周复盘.md',
  title: '每周复盘',
  projectId: 'alpha',
  quadrant: 'Q2',
  estimatedMinutes: 30,
  expression: 'every week on Mon,Wed',
};

describe('循环规则：实例生成幂等', () => {
  it('实例行包含日期、规则、块引用，且同一规则同一天块引用稳定', () => {
    const line = renderInstanceLine(TEMPLATE, '2026-03-09');
    expect(line.startsWith('- [ ] 每周复盘')).toBe(true);
    expect(line).toContain('📅 2026-03-09');
    expect(line).toContain('⏳ 2026-03-09');
    expect(line).toContain('🔁 every week on Mon,Wed');
    expect(line).toContain('^tend-');
    expect(line).toContain('#项目/alpha');
    expect(line).toContain('#Q2');
    expect(line).toContain('⏱ 30m');

    expect(instanceBlockId(TEMPLATE.id, '2026-03-09')).toBe(
      instanceBlockId(TEMPLATE.id, '2026-03-09'),
    );
    expect(instanceBlockId(TEMPLATE.id, '2026-03-09')).not.toBe(
      instanceBlockId(TEMPLATE.id, '2026-03-10'),
    );
  });

  it('同一次计划内每个触发日只出一条', () => {
    const plan = planRecurrenceInstances(TEMPLATE, [], '2026-03-04', '2026-03-18');
    expect(plan.occurrences).toEqual([
      '2026-03-04',
      '2026-03-09',
      '2026-03-11',
      '2026-03-16',
      '2026-03-18',
    ]);
    expect(plan.appendLines).toHaveLength(plan.occurrences.length);
    expect(new Set(plan.occurrences).size).toBe(plan.occurrences.length);
    expect(plan.nextDue).toBe('2026-03-23');
    expect(plan.lastGenerated).toBe('2026-03-18');
  });

  it('已有实例行时，同一规则同一日期不重复生成', () => {
    const first = planRecurrenceInstances(TEMPLATE, [], '2026-03-04', '2026-03-11');
    expect(first.occurrences).toEqual(['2026-03-04', '2026-03-09', '2026-03-11']);

    const lines = first.appendLines;
    const second = planRecurrenceInstances(TEMPLATE, lines, '2026-03-04', '2026-03-11');
    expect(second.appendLines).toEqual([]);
    expect(second.occurrences).toEqual([]);

    // 推进到下一天，只补 03-16 这一条
    const third = planRecurrenceInstances(TEMPLATE, lines, '2026-03-11', '2026-03-17');
    expect(third.occurrences).toEqual(['2026-03-16']);
    expect(hasInstance(lines, TEMPLATE.id, '2026-03-09')).toBe(true);
    expect(hasInstance(lines, TEMPLATE.id, '2026-03-10')).toBe(false);
  });

  it('重复执行 plan 不产生重复行（模拟命令连点两次）', () => {
    let lines: string[] = [];
    for (let round = 0; round < 3; round++) {
      const plan = planRecurrenceInstances(TEMPLATE, lines, '2026-03-04', '2026-03-18');
      lines = [...lines, ...plan.appendLines];
    }
    const blockIds = lines.map((line) => line.slice(line.lastIndexOf('^') + 1));
    expect(new Set(blockIds).size).toBe(blockIds.length);
    expect(lines).toHaveLength(5);
  });

  it('from 晚于 today 时不生成', () => {
    const plan = planRecurrenceInstances(TEMPLATE, [], '2026-04-01', '2026-03-18');
    expect(plan).toEqual({ appendLines: [], occurrences: [], nextDue: '2026-04-01' });
  });

  it('单次生成有上限，避免一次性写爆文件', () => {
    const plan = planRecurrenceInstances(
      { ...TEMPLATE, expression: 'every day' },
      [],
      '2026-01-01',
      '2026-12-31',
      10,
    );
    expect(plan.appendLines).toHaveLength(10);
    expect(plan.occurrences).toHaveLength(10);
  });

  it('表达式无法解析时返回空计划（保留原行，不猜）', () => {
    const plan = planRecurrenceInstances(
      { ...TEMPLATE, expression: 'every blue moon' },
      [],
      '2026-03-04',
      '2026-03-18',
    );
    expect(plan).toEqual({ appendLines: [], occurrences: [], nextDue: '2026-03-04' });
  });

  it('默认实例文件路径在 Tend 根目录下', () => {
    expect(DEFAULT_INSTANCE_FILE).toBe('循环/实例.md');
  });
});
