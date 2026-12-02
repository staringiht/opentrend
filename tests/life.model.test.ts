/**
 * 人生热力图纯逻辑（F-66–F-70）单测。
 *
 * 覆盖：
 * - 起点解析：设置值优先、未填走「最早 ✅ 所在年」、无完成记录走今年、非法值回落；
 * - 网格：每年一行 53 格、无数据周是最浅档（不是空白）、颜色与计数单调对应；
 * - 分档：completionLevel 随 count 单调不减，max 一定落在第 4 档；
 * - 点击筛选：tasksInWeek 只取该周、只取合法完成日。
 */
import { describe, expect, it } from 'vitest';
import type { Task } from '../src/model/types';
import {
  buildLifeHeatmap,
  completionLevel,
  firstWeekMonday,
  isoWeekOfDate,
  levelRange,
  lifeStartHint,
  lifeStartLabel,
  lifeWeekTooltip,
  resolveLifeStart,
  tasksInWeek,
  weekRange,
  LIFE_WEEKS_PER_YEAR,
} from '../src/model/life';

const TODAY = '2026-11-18';

function task(title: string, completedAt?: string, extra: Partial<Task> = {}): Task {
  return {
    id: `task:${title}`,
    filePath: 'Tend/收件箱.md',
    raw: '',
    line: 0,
    title,
    status: 'done',
    tags: [],
    ...(completedAt ? { completedAt } : {}),
    ...extra,
  };
}

describe('起点解析（F-66 / 硬性禁用生日默认值）', () => {
  it('设置值合法时优先使用，来源记作 setting', () => {
    const start = resolveLifeStart('2020-05-04', [task('a', '2019-01-01')], TODAY);
    expect(start).toEqual({ date: '2020-05-04', source: 'setting', year: 2020 });
  });

  it('默认空串时回落到最早一条 ✅ 所在年的 1 月 1 日', () => {
    const start = resolveLifeStart(
      '',
      [task('a', '2022-07-09'), task('b', '2021-03-02'), task('c')],
      TODAY,
    );
    expect(start.source).toBe('completion');
    expect(start.date).toBe('2021-01-01');
    expect(start.year).toBe(2021);
    expect(lifeStartLabel(start)).toBe('2021 年起');
  });

  it('库里没有完成日期时从今年第 1 周起算', () => {
    const start = resolveLifeStart('', [task('a'), task('b')], TODAY);
    expect(start).toEqual({ date: '2026-01-01', source: 'today', year: 2026 });
    expect(lifeStartLabel(start)).toBe('2026 年起');
    expect(lifeStartHint(start)).toContain('今年');
  });

  it('非法 / 未来日期当作未填写', () => {
    for (const value of ['', '  ', '1999-9-9', '2026-02-30', 'tomorrow', '2030-01-01']) {
      const start = resolveLifeStart(value, [task('a', '2024-04-04')], TODAY);
      expect(start.source, value).toBe('completion');
      expect(start.date).toBe('2024-01-01');
    }
  });

  it('默认设置里没有写死任何具体日期（空串 → 今年回落）', () => {
    // 默认空串，因此只会走到「今年第 1 周」，不会凭空出现某个人的生日。
    expect(resolveLifeStart('', [], TODAY)).toEqual({
      date: '2026-01-01',
      source: 'today',
      year: 2026,
    });
  });
});

describe('周几何', () => {
  it('firstWeekMonday 落在 1 月 4 日所在周的周一', () => {
    expect(firstWeekMonday(2026)).toBe('2025-12-29');
    expect(firstWeekMonday(2024)).toBe('2024-01-01');
  });

  it('isoWeekOfDate 与周区间自洽', () => {
    const iso = isoWeekOfDate(TODAY)!;
    expect(iso.year).toBe(2026);
    expect(iso.week).toBe(47);
    const range = weekRange(iso.year, iso.week);
    expect(range.start).toBe(iso.monday);
    expect(range.end).toBe('2026-11-22');
  });
});

describe('颜色分档（F-67 / F-68）', () => {
  it('无数据是 0 档（最浅），且随计数单调不减', () => {
    expect(completionLevel(0, 5)).toBe(0);
    let previous = 0;
    for (let count = 0; count <= 10; count++) {
      const level = completionLevel(count, 10);
      expect(level).toBeGreaterThanOrEqual(previous);
      expect(level).toBeLessThanOrEqual(4);
      previous = level;
    }
    expect(completionLevel(10, 10)).toBe(4);
  });

  it('maxCount 为 0 时任何正数都至少 1 档，不会显示成空白', () => {
    expect(completionLevel(1, 0)).toBe(1);
    expect(completionLevel(0, 0)).toBe(0);
  });

  it('levelRange 给出各档的计数区间，供图例说明', () => {
    expect(levelRange(1, 4)).toEqual({ min: 1, max: 1 });
    expect(levelRange(4, 4)).toEqual({ min: 4, max: 4 });
    expect(levelRange(1, 0)).toBeNull();
  });
});

describe('整张热力图（F-68）', () => {
  const tasks = [
    task('第 46 周 3 项 A', '2026-11-09', { line: 1 }),
    task('第 46 周 3 项 B', '2026-11-10', { line: 2 }),
    task('第 46 周 3 项 C', '2026-11-15', { line: 3 }),
    task('第 45 周 1 项', '2026-11-03', { line: 4 }),
    task('去年同期', '2025-06-10', { line: 5 }),
  ];

  it('每年一行、每行 53 格，且无数据周是 0 档而非缺格', () => {
    const data = buildLifeHeatmap({ tasks, today: TODAY, settingStart: '2025-01-01' });
    expect(data.years.map((year) => year.year)).toEqual([2025, 2026]);
    for (const year of data.years) {
      expect(year.weeks).toHaveLength(LIFE_WEEKS_PER_YEAR);
      expect(year.weeks.filter((week) => week.level === 0).length).toBeGreaterThan(40);
    }
    const week46 = data.years[1].weeks.find((week) => week.week === 46)!;
    expect(week46.count).toBe(3);
    expect(week46.level).toBe(4);
    const week45 = data.years[1].weeks.find((week) => week.week === 45)!;
    expect(week45.count).toBe(1);
    expect(week45.level).toBeGreaterThan(0);
    expect(week45.level).toBeLessThan(week46.level);
  });

  it('起点之后的计数才计入；起点前 / 未来的格子标记出来但仍存在', () => {
    const data = buildLifeHeatmap({ tasks, today: TODAY, settingStart: '2026-11-01' });
    const year = data.years.find((item) => item.year === 2026)!;
    expect(year.total).toBe(4);
    expect(data.total).toBe(4);
    const first = year.weeks[0];
    expect(first.beforeStart).toBe(true);
    expect(first.count).toBe(0);
    expect(first.level).toBe(0);
    const future = year.weeks.find((week) => week.future)!;
    expect(future.count).toBe(0);
    expect(future.level).toBe(0);
  });

  it('未来完成日不计入（不把计划误当完成）', () => {
    const data = buildLifeHeatmap({
      tasks: [task('未来', '2027-01-01'), task('今天', TODAY)],
      today: TODAY,
      settingStart: '2026-01-01',
    });
    expect(data.total).toBe(1);
  });

  it('同一年同一周的完成数累加，tooltip 文案带真实数量', () => {
    const data = buildLifeHeatmap({ tasks, today: TODAY, settingStart: '2026-01-01' });
    const week = data.years[0].weeks.find((item) => item.week === 46)!;
    expect(lifeWeekTooltip(week)).toBe('2026 第 46 周 · 完成 3 项');
    expect(lifeWeekTooltip({ year: 2026, week: 1, count: 0 })).toBe('2026 第 1 周 · 完成 0 项');
  });

  it('第 N 年按实际起点现算', () => {
    const data = buildLifeHeatmap({ tasks, today: TODAY, settingStart: '2023-06-01' });
    expect(data.yearIndex).toBe(4);
    expect(data.endYear).toBe(2026);
  });
});

describe('点格子筛选（F-69）', () => {
  const tasks = [
    task('本周一', '2026-11-16', { line: 1, quadrant: 'Q1' }),
    task('本周日', '2026-11-22', { line: 2 }),
    task('下周', '2026-11-23', { line: 3 }),
    task('非完成日', undefined, { line: 4 }),
  ];
  const iso = isoWeekOfDate(TODAY)!;

  it('只返回该周已完成的任务', () => {
    const items = tasksInWeek(tasks, iso.year, iso.week);
    expect(items.map((item) => item.title)).toEqual(['本周一', '本周日']);
  });

  it('起点之后、今天之前之外的完成日被排除', () => {
    const items = tasksInWeek(tasks, iso.year, iso.week, {
      startDate: '2026-11-17',
      today: '2026-11-18',
    });
    expect(items.map((item) => item.title)).toEqual([]);
  });
});
