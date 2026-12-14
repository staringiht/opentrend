/**
 * 0.6.13 英文自然语言日期：解析规则、due / deadline、失败不猜与中文回归。
 *
 * 固定「今天」= 2026-03-04（周三），与 0.6.8 测试同一口径，锁住 ISO 周。
 */
import { describe, expect, it } from 'vitest';
import {
  extractQuickDates,
  parseNaturalDateInput,
  parseNaturalDatePhrase,
} from '../src/model/naturalDate';
import { parseQuickTask } from '../src/model/todo';
import { t } from '../src/i18n';
import type { Project } from '../src/model/types';

const TODAY = '2026-03-04'; // 周三

function project(name: string): Project {
  return {
    id: `Tend/项目/${name}.md`,
    filePath: `Tend/项目/${name}.md`,
    name,
    slug: name,
    status: 'active',
  };
}

const PROJECTS = [project('晨间工作台'), project('年度回顾')];

function parse(input: string) {
  return parseQuickTask(input, { projects: PROJECTS, today: TODAY });
}

describe('英文日期说法（固定今天 2026-03-04 周三）', () => {
  it.each([
    ['today', '2026-03-04'],
    ['tomorrow', '2026-03-05'],
    ['the day after tomorrow', '2026-03-06'],
    ['yesterday', '2026-03-03'],
    ['this Monday', '2026-03-02'],
    ['this Tuesday', '2026-03-03'],
    ['this Wednesday', '2026-03-04'],
    ['this Thursday', '2026-03-05'],
    ['this Friday', '2026-03-06'],
    ['this Saturday', '2026-03-07'],
    ['this Sunday', '2026-03-08'],
    ['next Monday', '2026-03-09'],
    ['next Tuesday', '2026-03-10'],
    ['next Wednesday', '2026-03-11'],
    ['next Thursday', '2026-03-12'],
    ['next Friday', '2026-03-13'],
    ['next Saturday', '2026-03-14'],
    ['next Sunday', '2026-03-15'],
    ['in 1 days', '2026-03-05'],
    ['in 3 days', '2026-03-07'],
    ['in 366 days', '2027-03-05'],
  ])('「%s」→ %s', (phrase, expected) => {
    expect(parseNaturalDatePhrase(phrase, TODAY)).toEqual({ ok: true, date: expected });
  });

  it('大小写不敏感，说法内部的多余空格也能识别', () => {
    for (const [phrase, expected] of [
      ['TOMORROW', '2026-03-05'],
      ['The Day After Tomorrow', '2026-03-06'],
      ['Next Monday', '2026-03-09'],
      ['IN 3 DAYS', '2026-03-07'],
      ['the   day after   tomorrow', '2026-03-06'],
      ['next   Friday', '2026-03-13'],
      ['in   3   days', '2026-03-07'],
    ] as const) {
      expect(parseNaturalDatePhrase(phrase, TODAY)).toEqual({ ok: true, date: expected });
    }
  });

  it('本周已过去的周一仍写本周一；今天是周三时 this Wednesday 是今天', () => {
    expect(parseNaturalDatePhrase('this Monday', TODAY)).toEqual({
      ok: true,
      date: '2026-03-02',
    });
    expect(parseNaturalDatePhrase('this Wednesday', TODAY)).toEqual({
      ok: true,
      date: TODAY,
    });
  });

  it('未列入的英文说法不猜日期', () => {
    for (const phrase of [
      'Monday',
      'this week',
      'next week',
      '3 days',
      'in 3 day',
      'next next Monday',
      'the day before yesterday',
      'day after tomorrow',
      '3 days ago',
      'in 3 days ago',
      'in 0 days',
      'in 367 days',
      'the day after tomorrow tomorrow',
    ]) {
      expect(parseNaturalDatePhrase(phrase, TODAY).ok, phrase).toBe(false);
    }
  });

  it('不完整说法给出英文改法，next next Monday 说明只能跨一个 ISO 周', () => {
    expect(parseNaturalDatePhrase('Monday', TODAY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('this Monday'),
    });
    expect(parseNaturalDatePhrase('this week', TODAY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('next Monday'),
    });
    expect(parseNaturalDatePhrase('3 days', TODAY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('in 3 days'),
    });
    expect(parseNaturalDatePhrase('next next Monday', TODAY)).toMatchObject({
      ok: false,
      message: expect.stringContaining('ISO 周'),
    });
  });
});

describe('快速添加：英文日期片段与标题', () => {
  it('「Write weekly report tomorrow /q1 /30m」写计划日，标题不残留 tomorrow', () => {
    const result = parse('Write weekly report tomorrow /q1 /30m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task).toMatchObject({
      title: 'Write weekly report',
      quadrant: 'Q1',
      estimatedMinutes: 30,
      scheduledDate: '2026-03-05',
    });
    expect(result.task.dueDate).toBeUndefined();
  });

  it('「tomorrow Write weekly report」同样写计划日', () => {
    const result = parse('tomorrow Write weekly report');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('Write weekly report');
    expect(result.task.scheduledDate).toBe('2026-03-05');
    expect(result.task.dueDate).toBeUndefined();
  });

  it('「Write weekly report due tomorrow」只写截止日', () => {
    const result = parse('Write weekly report due tomorrow');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('Write weekly report');
    expect(result.task.dueDate).toBe('2026-03-05');
    expect(result.task.scheduledDate).toBeUndefined();
  });

  it('「Write weekly report tomorrow due next Friday」两个日期都写对', () => {
    const result = parse('Write weekly report tomorrow due next Friday');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('Write weekly report');
    expect(result.task.scheduledDate).toBe('2026-03-05');
    expect(result.task.dueDate).toBe('2026-03-13');
  });

  it('后缀 due、前缀 deadline 都识别', () => {
    for (const [input, expected] of [
      ['Write weekly report tomorrow due', '2026-03-05'],
      ['Write weekly report deadline next Monday', '2026-03-09'],
      ['Write weekly report tomorrow deadline', '2026-03-05'],
    ] as const) {
      const result = parse(input);
      expect(result.ok, input).toBe(true);
      if (!result.ok) continue;
      expect(result.task.dueDate, input).toBe(expected);
      expect(result.task.scheduledDate, input).toBeUndefined();
    }
  });

  it('两个计划日、两个截止日均失败，不猜', () => {
    for (const input of [
      'Write weekly report tomorrow today',
      'Write weekly report due tomorrow deadline next Monday',
      'Write weekly report 明天 后天',
      'Write weekly report 明天截止 截止后天',
    ]) {
      const result = parse(input);
      expect(result.ok, input).toBe(false);
      if (result.ok) continue;
      expect(result.message).toContain('一次只能有一个计划日、一个截止日');
    }
  });

  it('next next Monday 不创建任务，并说明原因', () => {
    const result = parse('Write weekly report next next Monday');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('next next Monday');
    expect(result.message).toContain('next Monday');
  });

  it('只写 Monday、this week、next week、3 days 不猜日期', () => {
    for (const input of [
      'Write weekly report Monday',
      'Write weekly report this week',
      'Write weekly report next week',
      'Write weekly report 3 days',
    ]) {
      const result = parse(input);
      expect(result.ok, input).toBe(false);
      if (result.ok) continue;
      expect(result.message).toMatch(/完整说法|complete phrase/);
    }
  });

  it('未列出的 the day before yesterday、3 days ago 失败', () => {
    for (const input of [
      'Write weekly report the day before yesterday',
      'Write weekly report 3 days ago',
    ]) {
      const result = parse(input);
      expect(result.ok, input).toBe(false);
    }
  });

  it('英文日期不能从单词内部抠出来，也不误伤 overdue', () => {
    const embedded = parse('Write tomorrowland report');
    expect(embedded.ok).toBe(true);
    if (!embedded.ok) return;
    expect(embedded.task.title).toBe('Write tomorrowland report');
    expect(embedded.task.scheduledDate).toBeUndefined();

    const overdue = parse('Write overdue report tomorrow');
    expect(overdue.ok).toBe(true);
    if (!overdue.ok) return;
    expect(overdue.task.title).toBe('Write overdue report');
    expect(overdue.task.scheduledDate).toBe('2026-03-05');
    expect(overdue.task.dueDate).toBeUndefined();
  });

  it('不解析钟点，HH:mm 只留在标题里', () => {
    const result = parse('Write weekly report tomorrow 10:00 /30m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.scheduledDate).toBe('2026-03-05');
    expect(result.task.estimatedMinutes).toBe(30);
    expect(result.task.title).toBe('Write weekly report 10:00');
    expect(result.task.title).not.toContain('2026-03-05');
  });

  it('中文说法回归：明天、下周一、截止组合保持不变', () => {
    const scheduled = parse('写周报 明天');
    expect(scheduled.ok && scheduled.task).toMatchObject({
      title: '写周报',
      scheduledDate: '2026-03-05',
    });

    const due = parse('写周报 明天截止');
    expect(due.ok && due.task).toMatchObject({
      title: '写周报',
      dueDate: '2026-03-05',
    });

    const both = parse('写周报 明天 截止下周五');
    expect(both.ok && both.task).toMatchObject({
      title: '写周报',
      scheduledDate: '2026-03-05',
      dueDate: '2026-03-13',
    });

    expect(parse('写周报 讨论明天的会议').ok).toBe(true);
  });

  it('extractQuickDates 直接抽取英文日期', () => {
    expect(extractQuickDates('Write weekly report tomorrow', TODAY)).toEqual({
      ok: true,
      text: 'Write weekly report',
      scheduledDate: '2026-03-05',
      dueDate: undefined,
    });
    expect(extractQuickDates('Write weekly report due next Friday', TODAY)).toEqual({
      ok: true,
      text: 'Write weekly report',
      scheduledDate: undefined,
      dueDate: '2026-03-13',
    });
  });
});

describe('编辑任务 / 收件箱日期框：英文整值解析', () => {
  it('next Monday、the day after tomorrow、in 3 days 都可解析', () => {
    expect(parseNaturalDateInput('next Monday', TODAY)).toMatchObject({
      date: '2026-03-09',
      dueMarker: false,
    });
    expect(parseNaturalDateInput('the day after tomorrow', TODAY)).toMatchObject({
      date: '2026-03-06',
      dueMarker: false,
    });
    expect(parseNaturalDateInput('in 3 days', TODAY)).toMatchObject({
      date: '2026-03-07',
      dueMarker: false,
    });
  });

  it('due / deadline 前缀或后缀返回 dueMarker，交给调用方决定', () => {
    for (const [input, expected] of [
      ['due tomorrow', '2026-03-05'],
      ['tomorrow due', '2026-03-05'],
      ['deadline next Monday', '2026-03-09'],
      ['next Monday deadline', '2026-03-09'],
    ] as const) {
      expect(parseNaturalDateInput(input, TODAY)).toEqual({
        ok: true,
        date: expected,
        dueMarker: true,
      });
    }
  });

  it('普通英文日期不带 dueMarker；中文截止 / 到期回归', () => {
    expect(parseNaturalDateInput('tomorrow', TODAY)).toEqual({
      ok: true,
      date: '2026-03-05',
      dueMarker: false,
    });
    expect(parseNaturalDateInput('截止明天', TODAY)).toEqual({
      ok: true,
      date: '2026-03-05',
      dueMarker: true,
    });
  });

  it('due 在单词内部不算标记，整值也不从单词中抠日期', () => {
    expect(parseNaturalDateInput('overdue tomorrow', TODAY).ok).toBe(false);
    expect(parseNaturalDateInput('deadlinex tomorrow', TODAY).ok).toBe(false);
  });
});

describe('0.6.13 英文提示文案', () => {
  it('编辑提示不再声称英文日期不能解析，并列出可用说法', () => {
    for (const key of ['editor.dueHint', 'editor.scheduledHint'] as const) {
      const text = t(key, undefined, 'en');
      expect(text).not.toContain('not parsed');
      expect(text).toContain('tomorrow');
      expect(text).toContain('next Monday');
    }
  });

  it('快速添加英文占位与辅助行保留 tomorrow / next Monday 写计划日', () => {
    for (const key of ['todo.input.placeholder', 'todo.hint.dateSuffix'] as const) {
      const text = t(key, undefined, 'en');
      expect(text).toContain('tomorrow');
      expect(text).toContain('next Monday');
      expect(text).toContain('planned date');
    }
  });

  it('收件箱英文提示说明只补计划日并可改用 tomorrow', () => {
    const text = t('inbox.planOnly', { label: 'Report' }, 'en');
    expect(text).toContain('only sets a scheduled date');
    expect(text).toContain('tomorrow');
  });

  it('中文提示保持原意', () => {
    expect(t('editor.dueHint', undefined, 'zh')).toContain('「明天」「下周一」');
    expect(t('editor.scheduledHint', undefined, 'zh')).toContain('「明天」「下周一」');
    expect(t('todo.input.placeholder', undefined, 'zh')).toContain('明天 / 下周一 写计划日');
    expect(t('todo.hint.dateSuffix', undefined, 'zh')).toContain('「明天」「下周一」补计划日');
  });
});
