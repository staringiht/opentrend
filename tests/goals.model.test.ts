import { describe, expect, it } from 'vitest';
import {
  GOAL_LEVEL_META,
  averageProgress,
  buildLevelTree,
  childLevelOf,
  clampProgress,
  clampZoom,
  countNodes,
  dayIndexInWeek,
  daysBetween,
  goalSpanInWeek,
  goalsOfProject,
  ganttColumnWidth,
  groupGoalsByLevel,
  mondayOf,
  nextGoalOrder,
  sortGoals,
  spanGeometry,
  stepZoom,
  taskSpanInWeek,
  weekDays,
} from '../src/model/goals';
import type { Goal, Project, Task } from '../src/model/types';

const PROJECT: Project = {
  id: 'Tend/项目/晨间工作台.md',
  filePath: 'Tend/项目/晨间工作台.md',
  name: '晨间工作台',
  slug: '晨间工作台',
  status: 'active',
  startDate: '2026-02-01',
};

function goal(partial: Partial<Goal> & Pick<Goal, 'id' | 'title'>): Goal {
  return {
    level: 'week',
    progress: 0,
    status: 'open',
    ...partial,
  };
}

describe('目标分层与排序（F-81 / F-84）', () => {
  const goals: Goal[] = [
    goal({ id: 'w2', title: '周目标乙', level: 'week', order: 1 }),
    goal({ id: 'y1', title: '年目标', level: 'year', targetDate: '2026-12-31' }),
    goal({ id: 'm1', title: '里程碑', level: 'milestone', targetDate: '2026-03-10' }),
    goal({ id: 'q1', title: '季目标', level: 'quarter', targetDate: '2026-03-31' }),
    goal({ id: 'w1', title: '周目标甲', level: 'week', order: 0 }),
  ];

  it('五层顺序固定：里程碑 → 年 → 季 → 月 → 周', () => {
    expect(GOAL_LEVEL_META.map((meta) => meta.label)).toEqual([
      '里程碑',
      '年目标',
      '季目标',
      '月目标',
      '周目标',
    ]);
    expect(GOAL_LEVEL_META.map((meta) => meta.color)).toEqual([
      '#7c3aed',
      '#0f766e',
      '#0e7490',
      '#b45309',
      '#be123c',
    ]);
  });

  it('按层级排序，同层用 order 再按日期', () => {
    const sorted = sortGoals(goals, 'level').map((item) => item.id);
    expect(sorted).toEqual(['m1', 'y1', 'q1', 'w1', 'w2']);
  });

  it('manual 保留传入顺序，且不改原数组', () => {
    const input = [...goals];
    expect(sortGoals(input, 'manual').map((item) => item.id)).toEqual(input.map((item) => item.id));
    expect(input.map((item) => item.id)).toEqual(goals.map((item) => item.id));
  });

  it('分组时五层都有位置，空层也返回空数组', () => {
    const groups = groupGoalsByLevel(goals);
    expect(groups).toHaveLength(5);
    expect(groups.find((group) => group.level.id === 'month')?.goals).toEqual([]);
  });

  it('下一层：里程碑 → 年 → 季 → 月 → 周，周不再往下', () => {
    expect(childLevelOf('milestone')).toBe('year');
    expect(childLevelOf('month')).toBe('week');
    expect(childLevelOf('week')).toBe('week');
  });
});

describe('目标归属与进度', () => {
  const project = PROJECT;
  const goals: Goal[] = [
    goal({ id: 'a', title: '按路径归属', projectId: 'Tend/项目/晨间工作台.md' }),
    goal({ id: 'b', title: '按 slug 归属', projectId: '晨间工作台' }),
    goal({ id: 'c', title: '按名称归属', projectId: '晨间工作台' }),
    goal({ id: 'd', title: '别的项目', projectId: 'Tend/项目/年度回顾.md' }),
    goal({ id: 'e', title: '没有项目' }),
  ];

  it('projectId 命中路径 / slug / 名称都算本项目，其它项目与无归属不算', () => {
    const ids = goalsOfProject(goals, project).map((item) => item.id);
    expect(ids).toEqual(['a', 'b', 'c']);
  });

  it('平均进度四舍五入，空层为 0；单个进度收窄到 0–100', () => {
    expect(averageProgress([])).toBe(0);
    expect(averageProgress([goal({ id: '1', title: '甲', progress: 40 }), goal({ id: '2', title: '乙', progress: 61 })])).toBe(51);
    expect(clampProgress(-10)).toBe(0);
    expect(clampProgress(130)).toBe(100);
    expect(clampProgress(Number.NaN)).toBe(0);
  });

  it('下一个排序值取同层最大值 + 1', () => {
    expect(nextGoalOrder([goal({ id: '1', title: '甲', level: 'week', order: 3 })], 'week')).toBe(4);
    expect(nextGoalOrder([], 'week')).toBe(0);
  });
});

describe('同层父子树（F-95）', () => {
  const goals: Goal[] = [
    goal({ id: 'm', title: '月目标', level: 'month' }),
    goal({ id: 'w1', title: '周目标一', level: 'week', parentId: 'm' }),
    goal({ id: 'w2', title: '周目标二', level: 'week', parentId: 'w1' }),
    goal({ id: 'w3', title: '周目标三', level: 'week' }),
    goal({ id: 'w4', title: '父目标已删除', level: 'week', parentId: 'gone' }),
  ];
  const weeks = goals.filter((item) => item.level === 'week');

  it('同层父子嵌套，父在别的层时作为根并带上级标题', () => {
    const tree = buildLevelTree(weeks, goals);
    const titles = tree.map((node) => node.goal.title);
    expect(titles).toContain('周目标一');
    expect(titles).toContain('周目标三');
    const root = tree.find((node) => node.goal.id === 'w1')!;
    expect(root.children.map((node) => node.goal.id)).toEqual(['w2']);
    expect(root.externalParentTitle).toBe('月目标');
  });

  it('manual 模式保留存储顺序，level 模式按 order 重排', () => {
    const order: Goal[] = [
      goal({ id: 'b', title: '乙', level: 'week', order: 2 }),
      goal({ id: 'a', title: '甲', level: 'week', order: 1 }),
    ];
    expect(buildLevelTree(order, order, 'manual').map((node) => node.goal.id)).toEqual(['b', 'a']);
    expect(buildLevelTree(order, order, 'level').map((node) => node.goal.id)).toEqual(['a', 'b']);
  });

  it('父目标缺失时当作根节点，不丢数据', () => {
    const tree = buildLevelTree(weeks, goals);
    const orphan = tree.find((node) => node.goal.id === 'w4');
    expect(orphan).toBeDefined();
    expect(orphan?.externalParentTitle).toBeUndefined();
    expect(countNodes(tree)).toBe(4);
  });
});

describe('周与甘特几何（F-86 / F-89 / F-91）', () => {
  const days = weekDays('2026-03-02');

  it('本周从真实周一起算，共 7 天；周末在末尾', () => {
    expect(days).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(mondayOf('2026-03-04')).toBe('2026-03-02');
    expect(mondayOf('2026-03-08')).toBe('2026-03-02');
    expect(dayIndexInWeek('2026-03-08', days)).toBe(6);
    expect(daysBetween('2026-03-02', '2026-03-08')).toBe(6);
  });

  it('只有目标日期的周目标落单日，并按层推断跨日条', () => {
    const weekGoal = goal({ id: 'w', title: '周目标', level: 'week', targetDate: '2026-03-04' });
    const span = goalSpanInWeek(weekGoal, PROJECT, days)!;
    expect(span.start).toBe('2026-03-04');
    expect(span.end).toBe('2026-03-04');
    expect(span.inferred).toBe(true);

    const yearGoal = goal({ id: 'y', title: '年目标', level: 'year', targetDate: '2026-03-04' });
    const yearSpan = goalSpanInWeek(yearGoal, PROJECT, days)!;
    expect(yearSpan.start).toBe('2026-03-02');
    expect(yearSpan.clippedStart).toBe(true);
    expect(yearSpan.end).toBe('2026-03-04');
  });

  it('推断开始日不早于项目开始日；没有目标日期不画条', () => {
    const milestone = goal({ id: 'm', title: '里程碑', level: 'milestone', targetDate: '2026-03-04' });
    expect(goalSpanInWeek(milestone, { ...PROJECT, startDate: '2026-03-04' }, days)?.start).toBe('2026-03-04');
    expect(goalSpanInWeek(goal({ id: 'n', title: '无日期' }), PROJECT, days)).toBeNull();
  });

  it('不在本周的目标返回 null；跨周条被裁剪', () => {
    const far = goal({ id: 'f', title: '远期', targetDate: '2026-04-20' });
    expect(goalSpanInWeek(far, PROJECT, days)).toBeNull();
    const spanning = goal({ id: 's', title: '跨周', level: 'year', targetDate: '2026-03-20' });
    const span = goalSpanInWeek(spanning, { ...PROJECT, startDate: '2026-02-01' }, days)!;
    expect(span.start).toBe('2026-03-02');
    expect(span.end).toBe('2026-03-08');
    expect(span.clippedEnd).toBe(true);
  });

  it('条的百分比几何按列计算', () => {
    const span = { start: '2026-03-03', end: '2026-03-05', clippedStart: false, clippedEnd: false, inferred: false };
    const geometry = spanGeometry(span, days);
    expect(geometry.startIndex).toBe(1);
    expect(geometry.endIndex).toBe(3);
    expect(geometry.left).toBeCloseTo(14.285, 2);
    expect(geometry.width).toBeCloseTo(42.857, 2);
  });

  it('任务只有截止日画单日标记，有开始日才画跨日条', () => {
    const base: Task = {
      id: 't1',
      filePath: 'Tend/收件箱.md',
      raw: '',
      line: 0,
      title: '调整桌面',
      status: 'open',
      tags: [],
      dueDate: '2026-03-05',
    };
    const single = taskSpanInWeek(base, days)!;
    expect(single.start).toBe('2026-03-05');
    expect(single.end).toBe('2026-03-05');
    const ranged = taskSpanInWeek({ ...base, startDate: '2026-03-03' }, days)!;
    expect(ranged.start).toBe('2026-03-03');
    expect(ranged.end).toBe('2026-03-05');
    expect(ranged.inferred).toBe(true);
  });
});

describe('缩放（F-82）', () => {
  it('步长 0.1，范围 0.6–2.0，浮点误差消掉', () => {
    expect(stepZoom(1, 0.1)).toBe(1.1);
    expect(stepZoom(0.6, -0.1)).toBe(0.6);
    expect(stepZoom(2, 0.1)).toBe(2);
    expect(stepZoom(1.7, -0.2)).toBe(1.5);
    expect(clampZoom(9)).toBe(2);
    expect(clampZoom(0)).toBe(0.6);
  });

  it('列宽随缩放真实变化', () => {
    expect(ganttColumnWidth(1)).toBe(84);
    expect(ganttColumnWidth(1.5)).toBe(126);
    expect(ganttColumnWidth(0.6)).toBe(50);
  });
});
