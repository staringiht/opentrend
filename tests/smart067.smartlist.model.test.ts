/**
 * 固定智能列表口径（纯函数）。
 *
 * 重点锁定产品说明里容易「修正过头」的边界：
 * - 今日认计划日，不等于横幅「今日到期」；
 * - 无日期排除收件箱，开始日不算已有日期；
 * - 本周与周待办同一周界、同一落列日期。
 */
import { describe, expect, it } from 'vitest';
import type { Task } from '../src/model/types';
import { buildVaultDigest } from '../src/model/attention';
import { selectDayTasks } from '../src/model/day';
import { buildWeek } from '../src/model/week';
import {
  buildSmartLists,
  normalizeTodoListId,
  selectNoDateList,
  selectTodayList,
  smartListCounts,
  smartListHint,
} from '../src/model/smartList';

const TODAY = '2026-03-04'; // 周三
const INBOX = 'Tend/收件箱.md';

function task(overrides: Partial<Task> & { id: string; title?: string }): Task {
  return {
    filePath: overrides.filePath ?? 'Tend/任务/2026-03-04.md',
    raw: '- [ ] x',
    line: 0,
    title: overrides.title ?? overrides.id,
    status: 'open',
    tags: [],
    ...overrides,
  };
}

const TASKS: Task[] = [
  task({ id: 'inbox-open', filePath: INBOX, title: '收件箱裸任务' }),
  task({ id: 'inbox-done', filePath: INBOX, title: '收件箱已完成', status: 'done' }),
  task({ id: 'due-today', dueDate: TODAY, title: '今天截止' }),
  task({ id: 'sched-today', scheduledDate: TODAY, title: '今天计划' }),
  task({ id: 'sched-today-due-past', scheduledDate: TODAY, dueDate: '2026-02-01', title: '计划今天但截止已过' }),
  task({ id: 'overdue-only', dueDate: '2026-03-01', title: '逾期无计划' }),
  task({ id: 'overdue-scheduled', dueDate: '2026-03-02', scheduledDate: '2026-03-03', title: '逾期有计划' }),
  task({ id: 'carryover-past', dueDate: '2026-02-20', title: '更早逾期' }),
  task({ id: 'no-date', title: '无日期' }),
  task({ id: 'start-only', startDate: '2026-03-02', title: '只有开始日' }),
  task({ id: 'week-mon', scheduledDate: '2026-03-02', title: '本周一计划' }),
  task({ id: 'week-sun-due', dueDate: '2026-03-08', title: '本周日截止' }),
  task({ id: 'last-week', dueDate: '2026-03-01', title: '上周截止' }),
  task({ id: 'next-week', scheduledDate: '2026-03-09', title: '下周计划' }),
  task({ id: 'done-week', scheduledDate: '2026-03-03', status: 'done', title: '本周已完成' }),
];

describe('智能列表：今日', () => {
  it('包含只有计划日是今天的任务；不把逾期结转并进来', () => {
    const titles = selectTodayList(TASKS, TODAY).map((item) => item.title);
    expect(titles).toContain('今天计划');
    expect(titles).toContain('今天截止');
    expect(titles).toContain('计划今天但截止已过');
    expect(titles).not.toContain('逾期无计划');
    expect(titles).not.toContain('更早逾期');
  });

  it('与日待办的「当天」部分一致，但只留未完成', () => {
    const dayTitles = selectDayTasks(TASKS, TODAY)
      .filter((entry) => entry.source !== 'carryover')
      .map((entry) => entry.task.title);
    const smartTitles = selectTodayList(TASKS, TODAY).map((item) => item.title);
    expect(new Set(smartTitles)).toEqual(
      new Set(dayTitles.filter((title) => title !== '本周已完成')),
    );
  });

  it('横幅「今日到期」仍只认截止日，因此数字可能小于今日列表', () => {
    const digest = buildVaultDigest(TASKS, TODAY, INBOX);
    expect(digest.dueToday.map((item) => item.id)).toEqual(['due-today']);
    expect(selectTodayList(TASKS, TODAY).length).toBeGreaterThan(digest.dueToday.length);
  });
});

describe('智能列表：无日期与收件箱', () => {
  it('无日期排除收件箱；开始日不算已有日期', () => {
    const list = selectNoDateList(TASKS, INBOX).map((item) => item.title);
    expect(list).toContain('无日期');
    expect(list).toContain('只有开始日');
    expect(list).not.toContain('收件箱裸任务');
    expect(list).not.toContain('今天计划');
    expect(list).not.toContain('今天截止');
  });

  it('无日期的成员与收件箱成员不重叠', () => {
    const buckets = buildSmartLists(TASKS, TODAY, INBOX);
    const inbox = new Set(buckets.inbox.map((item) => item.id));
    for (const item of buckets.nodate) expect(inbox.has(item.id)).toBe(false);
  });

  it('收件箱只含收件箱文件里的未完成项', () => {
    const buckets = buildSmartLists(TASKS, TODAY, INBOX);
    expect(buckets.inbox.map((item) => item.id)).toEqual(['inbox-open']);
  });
});

describe('智能列表：逾期与本周', () => {
  it('逾期只看截止日，有计划日的逾期也必须出现', () => {
    const buckets = buildSmartLists(TASKS, TODAY, INBOX);
    const ids = buckets.overdue.map((item) => item.id);
    expect(ids).toContain('overdue-only');
    expect(ids).toContain('overdue-scheduled');
    expect(ids).toContain('carryover-past');
    expect(ids).not.toContain('due-today');
  });

  it('本周与周待办同一周界、同一落列日期，上周逾期不出现', () => {
    const buckets = buildSmartLists(TASKS, TODAY, INBOX);
    const ids = buckets.week.map((item) => item.id);
    expect(ids).toContain('week-mon');
    expect(ids).toContain('week-sun-due');
    expect(ids).toContain('sched-today-due-past');
    expect(ids).not.toContain('last-week');
    expect(ids).not.toContain('next-week');
    expect(ids).not.toContain('done-week');

    const board = buildWeek(TASKS, TODAY, TODAY);
    const weekIds = board.columns.flatMap((column) =>
      column.entries.filter((entry) => entry.task.status !== 'done').map((entry) => entry.task.id),
    );
    // 周待办看板含全部落列任务；智能「本周」只留未完成的同一批。
    expect(new Set(ids)).toEqual(new Set(weekIds));
    expect(ids).not.toContain('done-week');
  });

  it('切换条计数覆盖六个固定列表', () => {
    const buckets = buildSmartLists(TASKS, TODAY, INBOX);
    const counts = smartListCounts(TASKS, buckets);
    expect(Object.keys(counts).sort()).toEqual(
      ['inbox', 'nodate', 'overdue', 'quadrants', 'today', 'week'].sort(),
    );
    expect(counts.inbox).toBe(1);
    expect(counts.quadrants).toBe(TASKS.filter((item) => item.status !== 'done').length);
  });

  it('非法列表 id 回落到四象限', () => {
    expect(normalizeTodoListId('unknown')).toBe('quadrants');
    expect(normalizeTodoListId(undefined)).toBe('quadrants');
    expect(normalizeTodoListId('week')).toBe('week');
  });

  it('今日列表 title 按锁定口径写明计划日优先，而不是计划日或截止日', () => {
    expect(smartListHint('today', TODAY)).toBe(
      `计划日是 ${TODAY}，或还没有计划日但截止日是 ${TODAY} 的未完成任务`,
    );
  });
});
