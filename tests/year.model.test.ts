/**
 * 年待办纯逻辑（F-57–F-60）单测：
 * 十二张月卡全部现算、完成 / 逾期口径、进度条比例与跨年数据隔离。
 */
import { describe, expect, it } from 'vitest';
import {
  buildYear,
  firstOfMonth,
  formatMonthCard,
  formatYearMeta,
  shiftYear,
  yearTitle,
} from '../src/model/year';
import type { Task } from '../src/model/types';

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

const TASKS: Task[] = [
  task({ id: 'jan-done', title: '一月完成', dueDate: '2026-01-05', status: 'done' }),
  task({ id: 'jan-two', title: '一月第二条', dueDate: '2026-01-20' }),
  task({ id: 'feb', title: '二月任务', scheduledDate: '2026-02-06' }),
  task({ id: 'mar-a', title: '三月 A', dueDate: '2026-03-02' }),
  task({ id: 'mar-b', title: '三月 B', dueDate: '2026-03-03', status: 'done' }),
  task({ id: 'mar-c', title: '三月 C', dueDate: '2026-03-04' }),
  // 无日期：不进年视图
  task({ id: 'none', title: '无日期', quadrant: 'Q1' }),
  // 别的年份：不能混进 2026
  task({ id: 'other', title: '去年的任务', dueDate: '2025-03-10' }),
  // ⏳ 优先：不该算进 11 月，而是算进 12 月
  task({ id: 'shift', title: '计划日跨月', scheduledDate: '2026-12-03', dueDate: '2026-11-28' }),
];

describe('年份标题与翻页（F-57 / F-59）', () => {
  it('标题是真实年份', () => {
    expect(yearTitle(2026)).toBe('2026 年');
    expect(yearTitle(2024)).toBe('2024 年');
  });

  it('年偏移可正可负', () => {
    expect(shiftYear(2026, 1)).toBe(2027);
    expect(shiftYear(2026, -1)).toBe(2025);
  });

  it('标题栏完成数文案是现算值', () => {
    const summary = buildYear(TASKS, 2026, '2026-06-01');
    expect(formatYearMeta(summary)).toBe(`本年 ${summary.done} / ${summary.total} 已完成`);
    expect(summary.total).toBe(7);
    expect(summary.done).toBe(2);
  });
});

describe('十二月卡（F-58）', () => {
  it('固定返回 1–12 月，缺数据的月份为 0', () => {
    const summary = buildYear(TASKS, 2026, '2026-06-01');
    expect(summary.months.map((card) => card.month)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(summary.months[3]!.total).toBe(0);
    expect(formatMonthCard(summary.months[3]!)).toBe('完成 0 · 逾期 0');
  });

  it('完成数 / 逾期数按状态与日期现算', () => {
    const summary = buildYear(TASKS, 2026, '2026-06-01');
    const jan = summary.months[0]!;
    expect(jan.total).toBe(2);
    expect(jan.done).toBe(1);
    // 一月第二条未完成且早于 6 月 → 逾期
    expect(jan.overdue).toBe(1);
    expect(formatMonthCard(jan)).toBe('完成 1 · 逾期 1');
    // 六月之后的任务不算逾期
    const dec = summary.months[11]!;
    expect(dec.overdue).toBe(0);
  });

  it('进度条按完成数占比（分母是当年单月最多完成数）', () => {
    const summary = buildYear(TASKS, 2026, '2026-06-01');
    const march = summary.months[2]!;
    expect(march.total).toBe(3);
    expect(march.done).toBe(1);
    expect(summary.maxTotal).toBe(3);
    expect(summary.maxDone).toBe(1);
    // 三月完成 1 = 全年单月最多完成 1 → 满条
    expect(march.ratio).toBe(100);
    // 二月完成 0 → 空条，不再按总任务数接近满条
    const feb = summary.months[1]!;
    expect(feb.total).toBe(1);
    expect(feb.ratio).toBe(0);
    expect(summary.months[3]!.ratio).toBe(0);
  });

  it('⏳ 优先于 📅，别的年份不混入', () => {
    const summary = buildYear(TASKS, 2026, '2026-06-01');
    expect(summary.months[10]!.total).toBe(0);
    expect(summary.months[11]!.total).toBe(1);
    expect(summary.months[11]!.overdue).toBe(0);
  });

  it('其他年份一律现算，不是伪随机', () => {
    const y2025 = buildYear(TASKS, 2025, '2025-12-31');
    expect(y2025.total).toBe(1);
    expect(y2025.months[2]!.total).toBe(1);
    expect(y2025.months[0]!.total).toBe(0);

    const y2027 = buildYear(TASKS, 2027, '2027-01-01');
    expect(y2027.total).toBe(0);
    expect(y2027.maxTotal).toBe(0);
    expect(y2027.months.every((card) => card.ratio === 0)).toBe(true);
  });

  it('标题计数与十二张月卡的加总严格一致（不差 1）', () => {
    // 每个月都放不同数量的任务，覆盖 12 个月都有数据的情况；
    // 标题的 total / done / overdue 只能是月卡的加总，不是另一套算法。
    const spread: Task[] = [];
    for (let month = 1; month <= 12; month++) {
      const done = month % 3;
      for (let i = 0; i < done; i++) {
        spread.push(
          task({
            id: `m${month}-done-${i}`,
            title: `${month} 月完成 ${i}`,
            dueDate: `2026-${String(month).padStart(2, '0')}-0${i + 1}`,
            status: 'done',
          }),
        );
      }
      spread.push(
        task({
          id: `m${month}-open`,
          title: `${month} 月待办`,
          dueDate: `2026-${String(month).padStart(2, '0')}-20`,
        }),
      );
    }

    const summary = buildYear(spread, 2026, '2026-12-31');
    const cards = summary.months;
    expect(cards.reduce((sum, card) => sum + card.total, 0)).toBe(summary.total);
    expect(cards.reduce((sum, card) => sum + card.done, 0)).toBe(summary.done);
    expect(cards.reduce((sum, card) => sum + card.overdue, 0)).toBe(summary.overdue);
    expect(formatYearMeta(summary)).toBe(
      `本年 ${cards.reduce((sum, card) => sum + card.done, 0)} / ${cards.reduce(
        (sum, card) => sum + card.total,
        0,
      )} 已完成`,
    );
    // 12 个月都有任务：每月至少 1 条未完成 + 0–2 条完成，共 12 + 12 条完成
    expect(summary.total).toBe(24);
    expect(summary.done).toBe(12);
  });

  it('空年份的月卡全是 0，不会凭空填数', () => {
    const summary = buildYear([], 2026, '2026-06-01');
    expect(summary.total).toBe(0);
    expect(summary.done).toBe(0);
    expect(summary.overdue).toBe(0);
    expect(summary.months.every((card) => card.total === 0 && card.ratio === 0)).toBe(true);
    expect(formatYearMeta(summary)).toBe('本年 0 / 0 已完成');
  });

  it('firstOfMonth 给出月卡下钻用的真实月初', () => {
    expect(firstOfMonth(2026, 3)).toBe('2026-03-01');
    expect(firstOfMonth(2026, 12)).toBe('2026-12-01');
  });
});
