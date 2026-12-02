/**
 * 周待办纯逻辑（F-44 / F-46 / F-49）单元测试。
 *
 * 重点锁住数据口径（PRD §5.4）：⏳ 优先、无 ⏳ 才看 📅、两者都无不出现在任何列；
 * 以及 ISO 周数 / 今天列由真实日期决定（不是写死周四）。
 */
import { describe, expect, it } from 'vitest';
import type { Task } from '../src/model/types';
import {
  addWeeks,
  buildWeek,
  effectiveWeekDate,
  formatWeekCount,
  formatWeekHeading,
  isoWeekOf,
  startOfIsoWeek,
} from '../src/model/week';

let seq = 0;
function task(partial: Partial<Task> & { title: string }): Task {
  seq += 1;
  return {
    id: `t${seq}`,
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${partial.title}`,
    line: seq,
    status: 'open',
    tags: [],
    ...partial,
  };
}

const WEEK = '2026-11-09'; // 周一；ISO 第 46 周

describe('ISO 周与周起点（F-44）', () => {
  it('任意一天都归一到本周一', () => {
    expect(startOfIsoWeek('2026-11-09')).toBe('2026-11-09');
    expect(startOfIsoWeek('2026-11-12')).toBe('2026-11-09');
    expect(startOfIsoWeek('2026-11-15')).toBe('2026-11-09');
    expect(startOfIsoWeek('2026-11-16')).toBe('2026-11-16');
  });

  it('ISO 周数按周四所在周计算，跨年周属于 ISO 周年', () => {
    expect(isoWeekOf('2026-11-09')).toEqual({ week: 46, year: 2026 });
    expect(isoWeekOf('2026-01-01')).toEqual({ week: 1, year: 2026 });
    // 2025-12-29（周一）所在周含 2026-01-01，属于 2026 年第 1 周
    expect(isoWeekOf('2025-12-29')).toEqual({ week: 1, year: 2026 });
  });

  it('翻页以整周为单位', () => {
    expect(addWeeks(WEEK, 1)).toBe('2026-11-16');
    expect(addWeeks(WEEK, -1)).toBe('2026-11-02');
  });

  it('标题与项数文案用真实数据', () => {
    const board = buildWeek([], WEEK, '2026-11-12');
    expect(formatWeekHeading(board)).toBe('第 46 周 · 11/09 – 11/15');
    expect(formatWeekCount(board.total)).toBe('本周 0 项');
  });
});

describe('落列口径（PRD §5.4）', () => {
  it('⏳ 优先于 📅', () => {
    const item = task({ title: '计划日优先', scheduledDate: '2026-11-10', dueDate: '2026-11-12' });
    expect(effectiveWeekDate(item)).toEqual({ date: '2026-11-10', source: 'scheduled' });
  });

  it('没有 ⏳ 时才用 📅', () => {
    const item = task({ title: '只看截止日', dueDate: '2026-11-13' });
    expect(effectiveWeekDate(item)).toEqual({ date: '2026-11-13', source: 'due' });
  });

  it('两个日期都没有 → 不落任何列', () => {
    expect(effectiveWeekDate(task({ title: '无日期' }))).toBeNull();
    const board = buildWeek([task({ title: '无日期' })], WEEK, '2026-11-12');
    expect(board.total).toBe(0);
  });

  it('非法日期不算日期', () => {
    expect(effectiveWeekDate(task({ title: '坏日期', scheduledDate: '2026-02-30' }))).toBeNull();
  });

  it('七列按周一到周日排列，只有真实今天列高亮', () => {
    const board = buildWeek([], WEEK, '2026-11-12');
    expect(board.columns.map((column) => column.weekday)).toEqual([
      '周一',
      '周二',
      '周三',
      '周四',
      '周五',
      '周六',
      '周日',
    ]);
    expect(board.columns.map((column) => column.date)).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
    ]);
    expect(board.columns.filter((column) => column.isToday)).toHaveLength(1);
    // 今天 = 周四；换成周三时高亮必须跟着走，不能停留在第 4 列
    expect(board.columns[3]!.isToday).toBe(true);
    const wednesday = buildWeek([], WEEK, '2026-11-11');
    expect(wednesday.columns.findIndex((column) => column.isToday)).toBe(2);
    // 本周之外的日子没有任何列亮起
    const outside = buildWeek([], WEEK, '2026-11-20');
    expect(outside.columns.some((column) => column.isToday)).toBe(false);
  });

  it('任务按日期落列，跨周任务只在本周出现', () => {
    const tasks = [
      task({ title: '本周一', scheduledDate: '2026-11-09' }),
      task({ title: '本周日', dueDate: '2026-11-15' }),
      task({ title: '下周', scheduledDate: '2026-11-16' }),
      task({ title: '无日期' }),
    ];
    const board = buildWeek(tasks, WEEK, '2026-11-09');
    expect(board.total).toBe(2);
    expect(board.columns[0]!.entries.map((entry) => entry.task.title)).toEqual(['本周一']);
    expect(board.columns[6]!.entries.map((entry) => entry.task.title)).toEqual(['本周日']);
    expect(board.columns[1]!.entries).toHaveLength(0);
  });

  it('已完成任务仍在对应列，但排在未完成之后', () => {
    const tasks = [
      task({ title: '已完成', status: 'done', scheduledDate: '2026-11-09' }),
      task({ title: '未完成', scheduledDate: '2026-11-09' }),
    ];
    const entries = buildWeek(tasks, WEEK, '2026-11-09').columns[0]!.entries;
    expect(entries.map((entry) => entry.task.title)).toEqual(['未完成', '已完成']);
  });

  it('其他周不会凭空生成占位任务（F-49 明确不做）', () => {
    const board = buildWeek([], addWeeks(WEEK, 1), '2026-11-09');
    expect(board.total).toBe(0);
    expect(board.columns.every((column) => column.entries.length === 0)).toBe(true);
  });
});
