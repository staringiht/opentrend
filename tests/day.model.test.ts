/**
 * 日待办纯逻辑（F-34 / F-38 / F-40）：
 * 今日筛选口径、结转标注、排序、完成度与时长换算。
 */
import { describe, expect, it } from 'vitest';
import {
  countResults,
  formatDayHeading,
  formatDayMeta,
  formatDayProgress,
  formatDuration,
  formatMonthDay,
  formatTimer,
  ringDashArray,
  selectDayTasks,
  summarizeDay,
} from '../src/model/day';
import type { Task } from '../src/model/types';

const TODAY = '2026-03-04';

function task(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? 'Tend/收件箱.md#L1',
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] x',
    line: 0,
    title: overrides.title ?? '任务',
    status: overrides.status ?? 'open',
    tags: [],
    ...overrides,
  };
}

describe('今日筛选（PRD §6.3）', () => {
  it('⏳ 等于今天进列表，且优先于 📅', () => {
    const entries = selectDayTasks(
      [task({ id: 'a', title: '计划日', scheduledDate: TODAY, dueDate: '2026-03-09' })],
      TODAY,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe('scheduled');
  });

  it('没有计划日时看 📅 等于今天', () => {
    const entries = selectDayTasks(
      [task({ id: 'a', title: '截止今天', dueDate: TODAY })],
      TODAY,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe('due');
  });

  it('有计划日时即使 📅 是今天也不按截止日重复纳入', () => {
    const entries = selectDayTasks(
      [task({ id: 'a', scheduledDate: '2026-03-09', dueDate: TODAY })],
      TODAY,
    );
    expect(entries).toHaveLength(0);
  });

  it('未完成且 📅 早于今天 → 结转，带原截止日', () => {
    const entries = selectDayTasks([task({ id: 'a', dueDate: '2026-03-01' })], TODAY);
    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe('carryover');
    expect(entries[0].carriedFrom).toBe('2026-03-01');
  });

  it('已完成的逾期任务不结转，但今天完成的任务仍在列表里', () => {
    const entries = selectDayTasks(
      [
        task({ id: 'a', status: 'done', dueDate: '2026-03-01' }),
        task({ id: 'b', status: 'done', dueDate: TODAY }),
      ],
      TODAY,
    );
    expect(entries.map((entry) => entry.task.id)).toEqual(['b']);
  });

  it('无日期、未来日期、未来计划日都不出现', () => {
    const entries = selectDayTasks(
      [
        task({ id: 'a' }),
        task({ id: 'b', dueDate: '2026-03-05' }),
        task({ id: 'c', scheduledDate: '2026-03-06' }),
        task({ id: 'd', dueDate: '2026-03-08', scheduledDate: '' }),
      ],
      TODAY,
    );
    expect(entries).toHaveLength(0);
  });

  it('非法日期视为没有日期', () => {
    const entries = selectDayTasks([task({ dueDate: '2026-02-30' })], TODAY);
    expect(entries).toHaveLength(0);
  });

  it('按象限升序，未分类排最后；同象限内计划日优先于结转', () => {
    const entries = selectDayTasks(
      [
        task({ id: 'q4', quadrant: 'Q4', dueDate: TODAY }),
        task({ id: 'none', dueDate: TODAY }),
        task({ id: 'q1-carry', quadrant: 'Q1', dueDate: '2026-02-20' }),
        task({ id: 'q1-plan', quadrant: 'Q1', scheduledDate: TODAY }),
        task({ id: 'q2', quadrant: 'Q2', dueDate: TODAY }),
      ],
      TODAY,
    );
    expect(entries.map((entry) => entry.task.id)).toEqual([
      'q1-plan',
      'q1-carry',
      'q2',
      'q4',
      'none',
    ]);
  });
});

describe('标题栏与完成度（F-34 / F-40）', () => {
  it('标题文案用真实日期与星期', () => {
    expect(formatDayHeading(TODAY)).toBe('今日 · 3月4日 周三');
    expect(formatDayHeading('2026-11-13')).toBe('今日 · 11月13日 周五');
  });

  it('未完成项的估时求和换算 h/m，勾选后实时变化', () => {
    const rows = [
      task({ id: 'a', dueDate: TODAY, estimatedMinutes: 90 }),
      task({ id: 'b', dueDate: TODAY, estimatedMinutes: 40 }),
      task({ id: 'c', dueDate: TODAY, estimatedMinutes: 30, status: 'done' }),
    ];
    const summary = summarizeDay(selectDayTasks(rows, TODAY));
    expect(summary).toMatchObject({ total: 3, done: 1, open: 2, openMinutes: 130, percent: 33 });
    expect(formatDayMeta(summary)).toBe('2 项 · 预计 2h10m');
    expect(formatDayProgress(summary)).toBe('1 / 3 已完成');
    expect(ringDashArray(summary.percent)).toBe('33 100');

    rows[0].status = 'done';
    const after = summarizeDay(selectDayTasks(rows, TODAY));
    expect(formatDayMeta(after)).toBe('1 项 · 预计 40m');
    expect(after.percent).toBe(67);
    expect(ringDashArray(after.percent)).toBe('67 100');

    rows[1].status = 'done';
    const allDone = summarizeDay(selectDayTasks(rows, TODAY));
    expect(formatDayMeta(allDone)).toBe('3 项 · 全部完成');
    expect(allDone.percent).toBe(100);
  });

  it('空列表是 0% 而不是写死的 60%', () => {
    const summary = summarizeDay([]);
    expect(summary).toEqual({ total: 0, done: 0, open: 0, openMinutes: 0, percent: 0 });
    expect(formatDayMeta(summary)).toBe('今天没有任务');
    expect(ringDashArray(0)).toBe('0 100');
  });

  it('分钟格式与结果计数', () => {
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(120)).toBe('2h');
    expect(formatDuration(131)).toBe('2h11m');
    expect(formatMonthDay('2026-03-01')).toBe('03-01');
    expect(formatMonthDay('2026-11-09')).toBe('11-09');
    expect(formatMonthDay('2026-01-05')).toBe('01-05');
    expect(formatMonthDay('2026-12-31')).toBe('12-31');
    expect(formatTimer(95)).toBe('01:35');

    const counts = countResults([
      { task: task({ id: 'a', result: 'smooth' }), source: 'due' },
      { task: task({ id: 'b', result: 'smooth' }), source: 'due' },
      { task: task({ id: 'c', result: 'partial' }), source: 'due' },
      { task: task({ id: 'd' }), source: 'due' },
    ]);
    expect(counts).toEqual({ smooth: 2, done: 0, partial: 1, undecided: 0 });
  });
});
