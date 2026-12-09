/**
 * 项目视图纯逻辑单测（F-71–F-108 里可计算的部分）。
 *
 * 重点盯住「不写死」：天数、剩余、进度、时长、跨度都必须来自真实字段，
 * 缺数据时返回 undefined / 0，而不是原型里那个 73 天 / 364 天。
 */
import { describe, expect, it } from 'vitest';
import type { Project, Task } from '../src/model/types';
import {
  countProjectsByStatus,
  createdDate,
  elapsedDays,
  filterProjects,
  formatCreatedAt,
  formatDueDate,
  formatHours,
  formatProjectDate,
  nextProjectStatus,
  normalizeHexColor,
  plannedHours,
  projectAnchorDate,
  projectColor,
  projectIdentifier,
  projectSpanDays,
  projectStatusLabel,
  projectTaskStats,
  remainingDays,
  sortProjectTasks,
  spanProgress,
  tasksOfProject,
  DEFAULT_PROJECT_COLOR,
} from '../src/model/project';

const TODAY = '2026-03-04';

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: 'Tend/项目/示例项目.md',
    filePath: 'Tend/项目/示例项目.md',
    name: '示例项目',
    slug: '示例项目',
    status: 'active',
    ...overrides,
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'Tend/收件箱.md#L3',
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] 任务',
    line: 2,
    title: '任务',
    status: 'open',
    tags: [],
    ...overrides,
  };
}

describe('状态与筛选（F-73 / F-100）', () => {
  it('三态循环：进行中 → 已归档 → 已关闭 → 进行中', () => {
    expect(nextProjectStatus('active')).toBe('archived');
    expect(nextProjectStatus('archived')).toBe('closed');
    expect(nextProjectStatus('closed')).toBe('active');
  });

  it('状态文案', () => {
    expect(projectStatusLabel('active')).toBe('进行中');
    expect(projectStatusLabel('archived')).toBe('已归档');
    expect(projectStatusLabel('closed')).toBe('已关闭');
  });

  it('四筛选实时计数', () => {
    const projects = [
      project({ id: 'a', status: 'active' }),
      project({ id: 'b', status: 'active' }),
      project({ id: 'c', status: 'archived' }),
      project({ id: 'd', status: 'closed' }),
    ];
    expect(countProjectsByStatus(projects)).toEqual({
      all: 4,
      active: 2,
      archived: 1,
      closed: 1,
      review: 0,
    });
  });

  it('筛选只返回对应状态，all 保持原顺序', () => {
    const projects = [
      project({ id: 'a', status: 'closed' }),
      project({ id: 'b', status: 'active' }),
      project({ id: 'c', status: 'archived' }),
    ];
    expect(filterProjects(projects, 'all').map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(filterProjects(projects, 'active').map((item) => item.id)).toEqual(['b']);
    expect(filterProjects(projects, 'archived').map((item) => item.id)).toEqual(['c']);
    expect(filterProjects(projects, 'closed').map((item) => item.id)).toEqual(['a']);
  });
});

describe('项目卡日期与进度（F-74）', () => {
  it('已进行天数从真实 start 起算（含当天）', () => {
    expect(elapsedDays(project({ startDate: '2026-02-01' }), TODAY)).toBe(32);
    expect(elapsedDays(project({ startDate: TODAY }), TODAY)).toBe(1);
  });

  it('没有 start 时退回创建日期，而不是写死', () => {
    expect(projectAnchorDate(project({ createdAt: '2026-01-01T09:00:00.000Z' }))).toBe('2026-01-01');
    expect(elapsedDays(project({ createdAt: '2026-03-01T09:00:00.000Z' }), TODAY)).toBe(4);
  });

  it('完全没有日期时返回 undefined，视图给空态', () => {
    expect(projectAnchorDate(project())).toBeUndefined();
    expect(elapsedDays(project(), TODAY)).toBeUndefined();
  });

  it('start 在未来时已进行天数为 0', () => {
    expect(elapsedDays(project({ startDate: '2026-04-01' }), TODAY)).toBe(0);
  });

  it('剩 M 天来自真实 end；过期记 0；没有 end 返回 undefined', () => {
    expect(remainingDays(project({ endDate: '2026-03-20' }), TODAY)).toBe(16);
    expect(remainingDays(project({ endDate: '2026-03-01' }), TODAY)).toBe(0);
    expect(remainingDays(project(), TODAY)).toBeUndefined();
  });

  it('真实任务进度：完成 / 总数 / 百分比', () => {
    const stats = projectTaskStats([
      task({ status: 'done' }),
      task({ status: 'open' }),
      task({ status: 'done' }),
      task({ status: 'open' }),
    ]);
    expect(stats).toEqual({ done: 2, total: 4, open: 2, percent: 50 });
    expect(projectTaskStats([])).toEqual({ done: 0, total: 0, open: 0, percent: 0 });
  });

  it('任务归属按项目 slug 匹配，也兼容项目名', () => {
    const target = project({ slug: '晨间工作台', name: '晨间工作台' });
    const tasks = [
      task({ id: '1', projectId: '晨间工作台' }),
      task({ id: '2', projectId: '年度回顾' }),
      task({ id: '3' }),
      task({ id: '4', projectId: '晨间工作台' }),
    ];
    expect(tasksOfProject(tasks, target).map((item) => item.id)).toEqual(['1', '4']);
  });

  it('未完在前、截止日早的在前', () => {
    const tasks = [
      task({ id: 'done', status: 'done', dueDate: '2026-01-01' }),
      task({ id: 'late', status: 'open', dueDate: '2026-04-01' }),
      task({ id: 'early', status: 'open', dueDate: '2026-03-10' }),
      task({ id: 'none', status: 'open' }),
    ];
    expect(sortProjectTasks(tasks).map((item) => item.id)).toEqual(['early', 'late', 'none', 'done']);
  });
});

describe('基本信息统计（F-104）', () => {
  it('规划时长按任务估时汇总成小时', () => {
    expect(plannedHours([task({ estimatedMinutes: 90 }), task({ estimatedMinutes: 30 })])).toBe(2);
    expect(plannedHours([task({ estimatedMinutes: undefined })])).toBe(0);
    expect(formatHours(0)).toBe('0');
    expect(formatHours(172)).toBe('172.0');
    expect(formatHours(2.5)).toBe('2.5');
  });

  it('时间跨度用真实 start / end，缺日期时返回 undefined', () => {
    expect(projectSpanDays(project({ startDate: '2026-03-01', endDate: '2026-03-10' }))).toBe(10);
    expect(projectSpanDays(project({ startDate: '2026-03-01' }))).toBeUndefined();
    expect(projectSpanDays(project())).toBeUndefined();
  });

  it('跨度条进度随时间推进，且夹在 0–100', () => {
    const span = project({ startDate: '2026-03-01', endDate: '2026-03-10' });
    expect(spanProgress(span, '2026-03-01')).toBe(0);
    expect(spanProgress(span, '2026-03-06')).toBe(50);
    expect(spanProgress(span, '2026-04-01')).toBe(100);
    expect(spanProgress(project(), TODAY)).toBe(0);
  });
});

describe('展示格式（F-80 / F-107）', () => {
  it('项目头日期取 start，格式为 M月D日 · 周X', () => {
    expect(formatProjectDate('2026-03-04')).toBe('3月4日 · 周三');
    expect(formatProjectDate(undefined)).toBe('未设置开始日期');
    expect(formatProjectDate('2026-02-30')).toBe('未设置开始日期');
  });

  it('创建时间展示到分钟', () => {
    const local = new Date(2026, 0, 8, 9, 40, 0);
    expect(formatCreatedAt(local.toISOString())).toBe('2026-01-08 09:40');
    expect(formatCreatedAt(undefined)).toBe('未知');
  });

  it('createdAt 只取日期部分', () => {
    expect(createdDate('2026-01-08T09:40:00.000Z')).toBe('2026-01-08');
    expect(createdDate('')).toBeUndefined();
  });

  it('项目标识用文件路径，不用原型里的哈希', () => {
    expect(projectIdentifier(project())).toBe('Tend/项目/示例项目.md');
    expect(projectIdentifier(project({ id: 'only-id', filePath: '' }))).toBe('only-id');
  });

  it('截止日缺失时显示占位符', () => {
    expect(formatDueDate('2026-03-09')).toBe('2026-03-09');
    expect(formatDueDate(undefined)).toBe('—');
  });
});

describe('颜色（F-103）', () => {
  it('接受 #RRGGBB 与 #RGB 并统一大写', () => {
    expect(normalizeHexColor('#c2410c')).toBe('#C2410C');
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(normalizeHexColor('red')).toBeUndefined();
  });

  it('非法颜色回落到主题强调色', () => {
    expect(projectColor(project({ color: '#65743A' }))).toBe('#65743A');
    expect(projectColor(project({ color: 'olive' }))).toBe(DEFAULT_PROJECT_COLOR);
    expect(projectColor(project())).toBe(DEFAULT_PROJECT_COLOR);
  });
});
