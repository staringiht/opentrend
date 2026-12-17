/**
 * 日历聚合纯逻辑（F-61–F-65）单测：三源、日期口径、今日高亮、时间块与跳转目标。
 */
import { describe, expect, it } from 'vitest';
import type { Note, Task } from '../src/model/types';
import {
  buildCalendarDay,
  buildCalendarMonth,
  buildCalendarWeek,
  collectCalendarEntries,
  countByKind,
  entriesOn,
  entryTarget,
  formatDayTitle,
  noteTitle,
  shiftMonth,
  startOfWeek,
  todayMonth,
} from '../src/model/calendar';

function task(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? 't1',
    filePath: overrides.filePath ?? 'Tend/收件箱.md',
    raw: '',
    line: overrides.line ?? 3,
    title: overrides.title ?? '任务',
    status: overrides.status ?? 'open',
    tags: overrides.tags ?? [],
    ...overrides,
  };
}

function note(overrides: Partial<Note>): Note {
  return {
    id: overrides.id ?? 'Tend/便签/2026-11-11-0900.md',
    filePath: overrides.filePath ?? 'Tend/便签/2026-11-11-0900.md',
    content: overrides.content ?? '一张便签',
    date: overrides.date ?? '2026-11-11',
    startTime: overrides.startTime ?? '09:00',
    durationMinutes: overrides.durationMinutes ?? 60,
    ...overrides,
  };
}

const TODAY = '2026-11-11';

describe('三源聚合（F-61 / 验收：三类条目都能出现）', () => {
  it('任务 📅、便签 date、#里程碑 三类都在，颜色种类可区分', () => {
    const tasks = [
      task({ id: 'a', title: '普通任务', dueDate: TODAY }),
      task({ id: 'b', title: '里程碑', dueDate: TODAY, tags: ['里程碑'] }),
      task({ id: 'c', title: '无日期任务' }),
      task({ id: 'd', title: '只有计划日', scheduledDate: TODAY }),
      task({ id: 'e', title: '计划日里程碑', scheduledDate: TODAY, tags: ['里程碑'] }),
    ];
    const notes = [note({})];
    const entries = collectCalendarEntries(tasks, notes);

    expect(entries.map((entry) => entry.title).sort()).toEqual(
      ['一张便签', '普通任务', '里程碑', '计划日里程碑', '只有计划日'].sort(),
    );
    expect(new Set(entries.map((entry) => entry.kind))).toEqual(
      new Set(['task', 'note', 'milestone']),
    );
    const counts = countByKind(entries);
    expect(counts).toEqual({ task: 2, note: 1, milestone: 2, total: 5 });
  });

  it('无日期的任务、无合法 date 的便签都不进日历', () => {
    const entries = collectCalendarEntries(
      [task({ id: 'x', title: '无日期' })],
      [note({ id: 'n1', filePath: 'Tend/便签/坏日期.md', date: '不是日期' })],
    );
    expect(entries).toHaveLength(0);
  });

  it('普通任务与里程碑都纳入 📅 / ⏳ / ✅；同一天多字段重合只出现一次', () => {
    const entries = collectCalendarEntries(
      [
        task({ id: 'm', title: '里程碑', dueDate: '2026-11-12', scheduledDate: '2026-11-13', tags: ['里程碑'] }),
        task({ id: 'p', title: '只有计划日', scheduledDate: '2026-11-14' }),
        task({ id: 's', title: '同一天重合', dueDate: '2026-11-14', scheduledDate: '2026-11-14' }),
        task({ id: 'd', title: '已完成任务', status: 'done', completedAt: '2026-11-15' }),
      ],
      [],
    );
    expect(entries.filter((entry) => entry.title === '里程碑').map((entry) => entry.date)).toEqual([
      '2026-11-12',
      '2026-11-13',
    ]);
    expect(entries.filter((entry) => entry.title === '只有计划日').map((entry) => entry.date)).toEqual([
      '2026-11-14',
    ]);
    expect(entries.filter((entry) => entry.title === '同一天重合')).toHaveLength(1);
    const done = entries.filter((entry) => entry.title === '已完成任务');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ date: '2026-11-15', done: true, kind: 'task' });
  });

  it('便签标题取正文第一行非空文字', () => {
    expect(noteTitle(note({ content: '\n  \n第一行标题\n第二行' }))).toBe('第一行标题');
    expect(noteTitle(note({ content: '' }))).toBe('（无正文便签）');
  });

  it('没有 start 的便签（仓库回落 00:00 + 0 分钟）按未定时处理', () => {
    const entries = collectCalendarEntries(
      [],
      [note({ startTime: '00:00', durationMinutes: 0 })],
    );
    expect(entries[0].time).toBeNull();
  });
});

describe('月模式（F-62）', () => {
  const entries = collectCalendarEntries(
    [
      task({ id: 'a', title: '十一号任务', dueDate: TODAY }),
      task({ id: 'b', title: '十二号里程碑', dueDate: '2026-11-12', tags: ['里程碑'] }),
      task({ id: 'c', title: '十二号第二个', dueDate: '2026-11-12' }),
    ],
    [note({ date: '2026-11-12', startTime: '09:00' })],
  );

  it('周一起始、补满整行、今天格按真实今天高亮', () => {
    const grid = buildCalendarMonth(entries, 2026, 11, TODAY);
    expect(grid.cells.length % 7).toBe(0);
    // 原型星期头是单字「一–日」。
    expect(grid.weekdayLabels).toEqual(['一', '二', '三', '四', '五', '六', '日']);
    const todayCells = grid.cells.filter((cell) => cell.isToday);
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0].date).toBe(TODAY);
  });

  it('格内条目与该日数据一致，计数按类型分开', () => {
    const grid = buildCalendarMonth(entries, 2026, 11, TODAY);
    const twelfth = grid.cells.find((cell) => cell.date === '2026-11-12')!;
    expect(twelfth.entries.map((entry) => entry.title).sort()).toEqual(
      ['十二号里程碑', '十二号第二个', '一张便签'].sort(),
    );
    expect(grid.counts).toEqual({ task: 2, note: 1, milestone: 1, total: 4 });
  });

  it('跨年翻月由 shiftMonth 进位', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(todayMonth(TODAY)).toEqual({ year: 2026, month: 11 });
  });

  it('entriesOn 返回该日排序后的条目，没有则空数组', () => {
    expect(entriesOn(entries, '2026-11-13')).toEqual([]);
    expect(entriesOn(entries, TODAY).map((entry) => entry.title)).toEqual(['十一号任务']);
  });
});

describe('周模式（F-63）', () => {
  const entries = collectCalendarEntries(
    [
      task({ id: 'a', title: '周一的', dueDate: '2026-11-09' }),
      task({ id: 'b', title: '今天的', dueDate: TODAY }),
      task({ id: 'c', title: '周六的', dueDate: '2026-11-14' }),
    ],
    [note({ date: '2026-11-13', startTime: '15:00', content: '周五便签' })],
  );

  it('固定 7 天、周一起、今天高亮跟着真实今天走', () => {
    const week = buildCalendarWeek(entries, '2026-11-12', TODAY);
    expect(week.start).toBe('2026-11-09');
    expect(week.end).toBe('2026-11-15');
    expect(week.days).toHaveLength(7);
    expect(week.days.map((day) => day.weekday)).toEqual([
      '周一',
      '周二',
      '周三',
      '周四',
      '周五',
      '周六',
      '周日',
    ]);
    const todayDays = week.days.filter((day) => day.isToday);
    expect(todayDays).toHaveLength(1);
    expect(todayDays[0].date).toBe(TODAY);
    // 不是写死的「周四」（原型写死 i===3）
    expect(week.days[3].isToday).toBe(false);
  });

  it('七天各自真实条目，跨周不带数据', () => {
    const week = buildCalendarWeek(entries, TODAY, TODAY);
    expect(week.days[0].entries.map((entry) => entry.title)).toEqual(['周一的']);
    expect(week.days[4].entries.map((entry) => entry.title)).toEqual(['周五便签']);
    expect(week.days[5].entries.map((entry) => entry.title)).toEqual(['周六的']);
    expect(week.counts).toEqual({ task: 3, note: 1, milestone: 0, total: 4 });

    const nextWeek = buildCalendarWeek(entries, '2026-11-16', TODAY);
    expect(nextWeek.counts.total).toBe(0);
  });

  it('startOfWeek 归一到周一', () => {
    expect(startOfWeek('2026-11-11')).toBe('2026-11-09');
    expect(startOfWeek('2026-11-09')).toBe('2026-11-09');
    expect(startOfWeek('2026-11-15')).toBe('2026-11-09');
  });
});

describe('日模式时间块（F-64）', () => {
  const entries = collectCalendarEntries(
    [
      task({ id: 'a', title: '无钟点任务', dueDate: TODAY }),
      task({ id: 'b', title: '里程碑', dueDate: TODAY, tags: ['里程碑'] }),
    ],
    [
      note({ date: TODAY, startTime: '09:00', content: '九点的' }),
      note({ date: TODAY, startTime: '09:30', content: '九点半的' }),
      note({ date: TODAY, startTime: '15:00', content: '十五点的' }),
    ],
  );

  it('按便签开始时间分块，任务进未定时，不伪造钟点', () => {
    const day = buildCalendarDay(entries, TODAY, TODAY);
    expect(day.isToday).toBe(true);
    expect(day.timed.map((block) => block.hour)).toEqual(['09:00', '15:00']);
    expect(day.timed[0].entries.map((entry) => entry.title)).toEqual(['九点的', '九点半的']);
    expect(day.untimed.map((entry) => entry.title).sort()).toEqual(['无钟点任务', '里程碑'].sort());
    expect(day.untimed.every((entry) => entry.time === null)).toBe(true);
    expect(day.counts.total).toBe(5);
  });

  it('没有数据的一天是空块，不补 24 小时', () => {
    const day = buildCalendarDay(entries, '2026-11-20', TODAY);
    expect(day.timed).toEqual([]);
    expect(day.untimed).toEqual([]);
    expect(day.counts.total).toBe(0);
    expect(day.isToday).toBe(false);
  });

  it('日期标题按真实星期计算并显示完整日期', () => {
    expect(formatDayTitle('2026-11-11')).toBe('2026-11-11 周三');
    expect(formatDayTitle('2026-11-12')).toBe('2026-11-12 周四');
  });
});

describe('跳转目标（F-65）', () => {
  it('任务取源笔记路径与 0-based 行号，便签定位到文件头', () => {
    const entries = collectCalendarEntries(
      [task({ id: 'a', title: '任务', dueDate: TODAY, filePath: 'Tend/项目/甲.md', line: 12 })],
      [note({ date: TODAY })],
    );
    const taskEntry = entries.find((entry) => entry.kind === 'task')!;
    const noteEntry = entries.find((entry) => entry.kind === 'note')!;
    expect(entryTarget(taskEntry)).toEqual({ path: 'Tend/项目/甲.md', line: 12 });
    expect(entryTarget(noteEntry)).toEqual({
      path: 'Tend/便签/2026-11-11-0900.md',
      line: 0,
    });
  });

  it('负行号被夹到 0', () => {
    const entry = collectCalendarEntries([task({ line: -3, dueDate: TODAY })], [])[0];
    expect(entryTarget(entry).line).toBe(0);
  });
});
