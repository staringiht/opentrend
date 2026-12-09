/**
 * 0.6.8 自然语言日期的规则与快速添加解析。
 *
 * 固定「今天」= 2026-03-04（周三），锁住 ISO 周与失败不猜的口径。
 */
import { describe, expect, it } from 'vitest';
import {
  extractQuickDates,
  parseNaturalDateInput,
  parseNaturalDatePhrase,
} from '../src/model/naturalDate';
import { parseQuickTask } from '../src/model/todo';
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

function parse(input: string, defaultQuadrant?: 'Q1' | 'Q2' | 'Q3' | 'Q4' | null) {
  return parseQuickTask(input, {
    projects: PROJECTS,
    defaultQuadrant,
    today: TODAY,
  });
}

describe('日期说法（固定今天 2026-03-04 周三）', () => {
  it.each([
    ['今天', '2026-03-04'],
    ['今日', '2026-03-04'],
    ['明天', '2026-03-05'],
    ['后天', '2026-03-06'],
    ['昨天', '2026-03-03'],
    ['本周一', '2026-03-02'],
    ['本周三', '2026-03-04'],
    ['本周日', '2026-03-08'],
    ['本周天', '2026-03-08'],
    ['本星期一', '2026-03-02'],
    ['下周一', '2026-03-09'],
    ['下周日', '2026-03-15'],
    ['下周天', '2026-03-15'],
    ['下星期三', '2026-03-11'],
    ['1天后', '2026-03-05'],
    ['3 天后', '2026-03-07'],
    ['三天后', '2026-03-07'],
    ['两天后', '2026-03-06'],
    ['十天后', '2026-03-14'],
    ['366天后', '2027-03-05'],
  ])('「%s」→ %s', (phrase, expected) => {
    const result = parseNaturalDatePhrase(phrase, TODAY);
    expect(result).toEqual({ ok: true, date: expected });
  });

  it('今天就是周三时，「本周三」是今天而不是下周三', () => {
    const result = parseNaturalDatePhrase('本周三', TODAY);
    expect(result.ok && result.date).toBe(TODAY);
  });

  it('本周一已过去也写本周一，不推到下周', () => {
    const result = parseNaturalDatePhrase('本周一', TODAY);
    expect(result.ok && result.date).toBe('2026-03-02');
  });

  it('未列入的完整说法与越界数字失败', () => {
    for (const phrase of ['下下周一', '大后天', '下下周', '367天后', '0天后', '十一天后']) {
      const result = parseNaturalDatePhrase(phrase, TODAY);
      expect(result.ok).toBe(false);
    }
  });
});

describe('快速添加：日期片段与标题', () => {
  it('「写周报 明天 /q1 /30m」保留象限和估时，计划日是明天，标题不再残留明天', () => {
    const result = parse('写周报 明天 /q1 /30m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task).toMatchObject({
      title: '写周报',
      quadrant: 'Q1',
      estimatedMinutes: 30,
      scheduledDate: '2026-03-05',
    });
    expect(result.task.dueDate).toBeUndefined();
  });

  it('「明天写周报」同样写计划日，标题是「写周报」', () => {
    const result = parse('明天写周报');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('写周报');
    expect(result.task.scheduledDate).toBe('2026-03-05');
  });

  it('「写周报明天」末尾紧贴也识别，标题是「写周报」', () => {
    const result = parse('写周报明天');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('写周报');
    expect(result.task.scheduledDate).toBe('2026-03-05');
  });

  it('「讨论明天的会议」不裁标题、不误写计划日', () => {
    const result = parse('讨论明天的会议');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('讨论明天的会议');
    expect(result.task.scheduledDate).toBeUndefined();
    expect(result.task.dueDate).toBeUndefined();
  });

  it('「明天的安排」同样不把开头的明天当日期', () => {
    const result = parse('明天的安排');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('明天的安排');
    expect(result.task.scheduledDate).toBeUndefined();
  });

  it('「写周报 明天截止」只写截止日，不写计划日', () => {
    const result = parse('写周报 明天截止');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('写周报');
    expect(result.task.dueDate).toBe('2026-03-05');
    expect(result.task.scheduledDate).toBeUndefined();
  });

  it('「写周报 截止明天」「写周报 下周一到期」「写周报 到期下周一」都只写截止日', () => {
    for (const [input, expected] of [
      ['写周报 截止明天', '2026-03-05'],
      ['写周报 下周一到期', '2026-03-09'],
      ['写周报 到期下周一', '2026-03-09'],
    ] as const) {
      const result = parse(input);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.task.title).toBe('写周报');
      expect(result.task.dueDate).toBe(expected);
      expect(result.task.scheduledDate).toBeUndefined();
    }
  });

  it('「写周报 明天 截止下周五」两个日期都写对', () => {
    const result = parse('写周报 明天 截止下周五');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('写周报');
    expect(result.task.scheduledDate).toBe('2026-03-05');
    expect(result.task.dueDate).toBe('2026-03-13');
  });

  it('两个计划日或两个截止日均失败，说明一次只能各一个', () => {
    for (const input of [
      '写周报 明天 后天',
      '写周报 明天截止 截止后天',
      '写周报 截止明天 到期后天',
    ]) {
      const result = parse(input);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.message).toContain('一次只能有一个计划日、一个截止日');
    }
  });

  it('「写周报 下下周一」失败并提示改用下周一', () => {
    const result = parse('写周报 下下周一');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('下下周一');
    expect(result.message).toContain('下周一');
  });

  it('不完整说法「本周」「周一」「3天」「今晚」「稍后」不猜日期', () => {
    for (const [input, hint] of [
      ['写周报 本周', '本周一'],
      ['写周报 周一', '本周一'],
      ['写周报 3天', '3天后'],
      ['写周报 今晚', '明天'],
      ['写周报 稍后', '明天'],
      ['写周报 大后天', '后天'],
    ] as const) {
      const result = parse(input);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.message).toContain(hint);
    }
  });

  it('钟点只是标题文字，不写进任何日期或估时字段', () => {
    const result = parse('写周报 明天 10:00 /30m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.scheduledDate).toBe('2026-03-05');
    expect(result.task.dueDate).toBeUndefined();
    expect(result.task.estimatedMinutes).toBe(30);
    expect(result.task.title).toBe('写周报 10:00');
    expect(result.task.title).not.toContain('2026-03-05');
  });

  it('没有日期说法时仍然不写计划日/截止日', () => {
    const result = parse('只写标题');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.scheduledDate).toBeUndefined();
    expect(result.task.dueDate).toBeUndefined();
    expect(result.task.title).toBe('只写标题');
  });

  it('日期解析不覆盖既有快捷语法错误', () => {
    const missingProject = parse('写周报 明天 #不存在');
    expect(missingProject.ok).toBe(false);
    if (!missingProject.ok) expect(missingProject.message).toContain('没有找到项目');

    const badEstimate = parse('写周报 明天 /0m');
    expect(badEstimate.ok).toBe(false);
    if (!badEstimate.ok) expect(badEstimate.message).toContain('估时');

    const noTitle = parse('明天');
    expect(noTitle.ok).toBe(false);
    if (!noTitle.ok) expect(noTitle.message).toContain('标题');
  });

  it('extractQuickDates 在没有日期时返回原文', () => {
    const result = extractQuickDates('讨论明天的会议', TODAY);
    expect(result).toEqual({
      ok: true,
      text: '讨论明天的会议',
      scheduledDate: undefined,
      dueDate: undefined,
    });
  });
});

describe('编辑任务 / 收件箱日期框的整值解析', () => {
  it('YYYY-MM-DD 原样合法，保持标准值', () => {
    expect(parseNaturalDateInput('2026-04-09', TODAY)).toEqual({
      ok: true,
      date: '2026-04-09',
      dueMarker: false,
    });
  });

  it('下周一 / 后天 / 3天后 都可解析', () => {
    expect(parseNaturalDateInput('下周一', TODAY)).toMatchObject({ date: '2026-03-09' });
    expect(parseNaturalDateInput('后天', TODAY)).toMatchObject({ date: '2026-03-06' });
    expect(parseNaturalDateInput('3天后', TODAY)).toMatchObject({ date: '2026-03-07' });
  });

  it('截止 / 到期标记会返回，交给调用方决定是否接受', () => {
    expect(parseNaturalDateInput('截止明天', TODAY)).toEqual({
      ok: true,
      date: '2026-03-05',
      dueMarker: true,
    });
  });

  it('无法识别的值失败并保留提示', () => {
    const result = parseNaturalDateInput('下下周一', TODAY);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('下周一');
  });
});
