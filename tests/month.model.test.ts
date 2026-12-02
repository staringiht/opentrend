/**
 * 月待办纯逻辑（F-51–F-56）单测：
 * 周一起始的网格与补空、真实天数、今日高亮、`⏳` 优先口径、
 * 完成 / 逾期现算、`+N` 溢出与下钻取数。
 */
import { describe, expect, it } from 'vitest';
import {
  CELL_TITLE_LIMIT,
  buildMonth,
  cellPreview,
  entriesOn,
  formatDaySummary,
  formatDayTitle,
  formatMonthMeta,
  monthTitle,
  shiftMonth,
  todayMonth,
} from '../src/model/month';
import type { Task } from '../src/model/types';

/** 只填模型关心的字段，其余给默认值。 */
function task(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${overrides.title}`,
    line: 0,
    status: 'open',
    tags: [],
    ...overrides,
  };
}

describe('月份标题与翻页', () => {
  it('标题用真实年月，不用写死的 11 月', () => {
    expect(monthTitle(2026, 3)).toBe('2026 年 3 月');
    expect(monthTitle(2024, 12)).toBe('2024 年 12 月');
  });

  it('跨年自动进位，12 月加一月到次年 1 月', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth(2026, 6, -18)).toEqual({ year: 2024, month: 12 });
  });

  it('todayMonth 从真实日期取年月', () => {
    expect(todayMonth('2026-02-28')).toEqual({ year: 2026, month: 2 });
    expect(todayMonth('不是日期')).toEqual({ year: 1970, month: 1 });
  });
});

describe('月历网格（F-52）', () => {
  it('7 列、周一起始，上月末补空灰格', () => {
    // 2026-03-01 是周日：前面应有 6 个补空，1 号落在第 7 格。
    const grid = buildMonth([], 2026, 3, '2026-03-10');
    expect(grid.cells).toHaveLength(grid.weeks * 7);
    expect(grid.cells.length % 7).toBe(0);
    const inMonth = grid.cells.filter((cell) => cell.inMonth);
    expect(inMonth).toHaveLength(31);
    expect(inMonth[0]!.date).toBe('2026-03-01');
    expect(inMonth[0]!.day).toBe(1);
    const firstIndex = grid.cells.findIndex((cell) => cell.inMonth);
    expect(firstIndex).toBe(6);
    expect(grid.cells.slice(0, 6).every((cell) => cell.date === null && !cell.inMonth)).toBe(true);
  });

  it('2 月按真实天数（含闰年），不写死 30 天', () => {
    expect(
      buildMonth([], 2026, 2, '2026-02-01').cells.filter((cell) => cell.inMonth),
    ).toHaveLength(28);
    expect(
      buildMonth([], 2024, 2, '2024-02-01').cells.filter((cell) => cell.inMonth),
    ).toHaveLength(29);
    expect(
      buildMonth([], 2026, 4, '2026-04-01').cells.filter((cell) => cell.inMonth),
    ).toHaveLength(30);
  });

  it('每月第一天确实是周一列或按星期补空', () => {
    // 2026-06-01 是周一：不应有补空。
    const grid = buildMonth([], 2026, 6, '2026-06-01');
    expect(grid.cells[0]!.inMonth).toBe(true);
    expect(grid.cells[0]!.date).toBe('2026-06-01');
  });
});

describe('今日高亮（F-53）', () => {
  it('只高亮真实今天，且不是写死的 12 号', () => {
    const grid = buildMonth([], 2026, 11, '2026-11-11');
    const today = grid.cells.filter((cell) => cell.isToday);
    expect(today).toHaveLength(1);
    expect(today[0]!.day).toBe(11);
    // 12 号不高亮
    expect(grid.cells.find((cell) => cell.day === 12)!.isToday).toBe(false);
  });

  it('今天不在这个月时没有任何高亮', () => {
    const grid = buildMonth([], 2026, 11, '2026-12-02');
    expect(grid.cells.some((cell) => cell.isToday)).toBe(false);
  });
});

describe('落格口径与统计（F-51 / F-54）', () => {
  const tasks: Task[] = [
    task({
      id: 'a',
      title: '计划日优先',
      scheduledDate: '2026-11-05',
      dueDate: '2026-11-09',
    }),
    task({ id: 'b', title: '只看截止日', dueDate: '2026-11-06' }),
    task({ id: 'c', title: '无日期任务', quadrant: 'Q1' }),
    task({ id: 'd', title: '已完成', dueDate: '2026-11-03', status: 'done' }),
    task({ id: 'e', title: '上月任务', dueDate: '2026-10-30' }),
  ];

  it('⏳ 优先于 📅，无日期任务不进月历', () => {
    const grid = buildMonth(tasks, 2026, 11, '2026-11-10');
    expect(entriesOn(grid, '2026-11-05').map((entry) => entry.task.id)).toEqual(['a']);
    expect(entriesOn(grid, '2026-11-09')).toHaveLength(0);
    expect(entriesOn(grid, '2026-11-06').map((entry) => entry.task.id)).toEqual(['b']);
    const all = grid.cells.flatMap((cell) => cell.entries.map((entry) => entry.task.id));
    expect(all).not.toContain('c');
    expect(all).not.toContain('e');
  });

  it('总数 / 完成 / 逾期按当前状态现算', () => {
    const grid = buildMonth(tasks, 2026, 11, '2026-11-10');
    expect(grid.total).toBe(3);
    expect(grid.done).toBe(1);
    // a（11-05）与 b（11-06）都未完成且早于今天 → 逾期 2
    expect(grid.overdue).toBe(2);
    expect(formatMonthMeta(grid)).toBe('本月 1 / 3');
  });

  it('同一天超过 2 条时只给前两条与 +N', () => {
    const many: Task[] = [1, 2, 3, 4].map((index) =>
      task({ id: `t${index}`, title: `任务 ${index}`, dueDate: '2026-11-12' }),
    );
    const grid = buildMonth(many, 2026, 11, '2026-11-01');
    const entries = entriesOn(grid, '2026-11-12');
    expect(entries).toHaveLength(4);
    const preview = cellPreview(entries);
    expect(preview.titles).toHaveLength(CELL_TITLE_LIMIT);
    expect(preview.overflow).toBe(2);
  });

  it('完成项排在未完成之后，顺序稳定', () => {
    const grid = buildMonth(
      [
        task({ id: 'done', title: '已完成', dueDate: '2026-11-07', status: 'done' }),
        task({ id: 'q2', title: 'Q2 任务', dueDate: '2026-11-07', quadrant: 'Q2' }),
        task({ id: 'q1', title: 'Q1 任务', dueDate: '2026-11-07', quadrant: 'Q1' }),
      ],
      2026,
      11,
      '2026-11-01',
    );
    expect(entriesOn(grid, '2026-11-07').map((entry) => entry.task.id)).toEqual([
      'q1',
      'q2',
      'done',
    ]);
  });
});

describe('下钻取数（F-56）', () => {
  const tasks: Task[] = [
    task({ id: 'x', title: '当天任务', scheduledDate: '2026-11-12' }),
    task({ id: 'y', title: '当天完成', dueDate: '2026-11-12', status: 'done' }),
    task({ id: 'z', title: '别的天', dueDate: '2026-11-13' }),
  ];

  it('下钻结果与该日格内条目一致', () => {
    const grid = buildMonth(tasks, 2026, 11, '2026-11-10');
    const entries = entriesOn(grid, '2026-11-12');
    expect(entries.map((entry) => entry.task.id).sort()).toEqual(['x', 'y']);
    expect(formatDaySummary(entries)).toBe('共 2 项 · 已完成 1');
    expect(entriesOn(grid, '2026-11-14')).toHaveLength(0);
  });

  it('下钻标题是真实月日与星期', () => {
    // 2026-11-11 是周三
    expect(formatDayTitle('2026-11-11')).toBe('11月11日 周三');
    expect(formatDayTitle('2026-11-15')).toBe('11月15日 周日');
  });

  it('补空格没有日期，也取不到任务', () => {
    const grid = buildMonth(tasks, 2026, 11, '2026-11-10');
    const outCell = grid.cells.find((cell) => !cell.inMonth);
    expect(outCell?.date).toBeNull();
    expect(outCell?.entries).toHaveLength(0);
  });
});
