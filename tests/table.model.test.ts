import { describe, expect, it } from 'vitest';
import {
  buildTableGroups,
  computeSubtaskProgress,
  filterTableTasks,
  formatEstimate,
  groupTableTasks,
  isTaskDueToday,
  isTaskOverdue,
  quadrantLabel,
  sortTableTasks,
} from '../src/model/table';
import type { Project, Task } from '../src/model/types';

const TODAY = '2026-12-15';

function task(partial: Partial<Task> & { id: string }): Task {
  return {
    filePath: 'Tend/任务/发布计划.md',
    raw: '- [ ] x',
    line: 0,
    title: partial.id,
    status: 'open',
    tags: [],
    ...partial,
  };
}

const PROJECTS: Project[] = [
  {
    id: 'Tend/项目/发布计划.md',
    filePath: 'Tend/项目/发布计划.md',
    name: '发布计划',
    slug: '发布计划',
    status: 'active',
  },
];

describe('任务表模型', () => {
  it('筛选：未完成 / 已完成 / 今日 / 逾期 / 无日期', () => {
    const tasks = [
      task({ id: 'overdue', dueDate: '2026-12-13' }),
      task({ id: 'dueToday', dueDate: TODAY }),
      task({ id: 'plannedToday', scheduledDate: TODAY }),
      task({ id: 'done', status: 'done', completedAt: '2026-12-14' }),
      task({ id: 'nodate' }),
      task({ id: 'future', dueDate: '2026-12-20' }),
    ];
    expect(filterTableTasks(tasks, { filter: 'open', today: TODAY }).map((t) => t.id)).toEqual([
      'overdue',
      'dueToday',
      'plannedToday',
      'nodate',
      'future',
    ]);
    expect(filterTableTasks(tasks, { filter: 'done', today: TODAY }).map((t) => t.id)).toEqual([
      'done',
    ]);
    expect(filterTableTasks(tasks, { filter: 'today', today: TODAY }).map((t) => t.id)).toEqual([
      'dueToday',
      'plannedToday',
    ]);
    expect(filterTableTasks(tasks, { filter: 'overdue', today: TODAY }).map((t) => t.id)).toEqual([
      'overdue',
    ]);
    expect(filterTableTasks(tasks, { filter: 'nodate', today: TODAY }).map((t) => t.id)).toEqual([
      'nodate',
    ]);
  });

  it('搜索匹配标题、描述、项目名；不匹配时为空', () => {
    const tasks = [
      task({ id: 'a', title: '写发布说明', projectId: '发布计划', description: '先写三条主线' }),
      task({ id: 'b', title: '整理书架', description: '周末再做' }),
    ];
    const byTitle = filterTableTasks(tasks, { query: '发布', projects: PROJECTS, today: TODAY });
    expect(byTitle.map((t) => t.id)).toEqual(['a']);
    const byDesc = filterTableTasks(tasks, { query: '周末', projects: PROJECTS, today: TODAY });
    expect(byDesc.map((t) => t.id)).toEqual(['b']);
    expect(filterTableTasks(tasks, { query: '不存在', projects: PROJECTS, today: TODAY })).toEqual(
      [],
    );
  });

  it('按项目分组时使用项目名，无项目单独一组排在后面', () => {
    const tasks = [
      task({ id: 'p1', projectId: '发布计划' }),
      task({ id: 'none' }),
      task({ id: 'p2', projectId: '发布计划' }),
    ];
    const groups = groupTableTasks(tasks, 'project', PROJECTS);
    expect(groups.map((g) => g.label)).toEqual(['发布计划', '无项目']);
    expect(groups[0].tasks.map((t) => t.id)).toEqual(['p1', 'p2']);
    expect(groups[1].tasks.map((t) => t.id)).toEqual(['none']);
  });

  it('按四象限分组：Q1–Q4 顺序，无象限最后；不使用状态分组', () => {
    const tasks = [
      task({ id: 'q4', quadrant: 'Q4' }),
      task({ id: 'q1', quadrant: 'Q1' }),
      task({ id: 'none' }),
      task({ id: 'q2', quadrant: 'Q2' }),
      task({ id: 'q3', quadrant: 'Q3' }),
    ];
    const groups = groupTableTasks(tasks, 'quadrant');
    expect(groups.map((g) => g.label)).toEqual([
      expect.stringContaining('Q1'),
      expect.stringContaining('Q2'),
      expect.stringContaining('Q3'),
      expect.stringContaining('Q4'),
      '无象限',
    ]);
    expect(groups[0].tasks.map((t) => t.id)).toEqual(['q1']);
    expect(quadrantLabel('Q1')).toBe('Q1 · 重要 · 紧急');
    expect(quadrantLabel(undefined)).toBe('');
  });

  it('排序按截止日缺失值靠后，同值按标题稳定排序', () => {
    const tasks = [
      task({ id: 'none', title: 'B' }),
      task({ id: 'late', title: 'A', dueDate: '2026-12-20' }),
      task({ id: 'soon', title: 'C', dueDate: '2026-12-16' }),
      task({ id: 'soonB', title: 'D', dueDate: '2026-12-16' }),
    ];
    expect(sortTableTasks(tasks, 'due').map((t) => t.id)).toEqual([
      'soon',
      'soonB',
      'late',
      'none',
    ]);
    expect(sortTableTasks(tasks, 'source').map((t) => t.id)).toEqual([
      'none',
      'late',
      'soon',
      'soonB',
    ]);
  });

  it('构建分组：按项目预设只留未完成并按截止日排序', () => {
    const tasks = [
      task({ id: 'done', status: 'done', projectId: '发布计划', dueDate: '2026-12-10' }),
      task({ id: 'b', projectId: '发布计划', dueDate: '2026-12-20' }),
      task({ id: 'a', projectId: '发布计划', dueDate: '2026-12-16' }),
      task({ id: 'no-project' }),
    ];
    const groups = buildTableGroups(tasks, {
      filter: 'open',
      groupBy: 'project',
      sort: 'due',
      today: TODAY,
      projects: PROJECTS,
    });
    expect(groups.map((g) => g.label)).toEqual(['发布计划', '无项目']);
    expect(groups[0].tasks.map((t) => t.id)).toEqual(['a', 'b']);
    expect(groups[1].tasks.map((t) => t.id)).toEqual(['no-project']);
  });

  it('子任务进度按 Markdown 缩进统计连续更深任务，没有子任务不产出', () => {
    const tasks = [
      task({ id: 'parent', line: 0, raw: '- [ ] parent' }),
      task({ id: 'child1', line: 1, raw: '  - [x] child1', status: 'done' }),
      task({ id: 'child2', line: 2, raw: '    - [ ] grandchild' }),
      task({ id: 'sibling', line: 3, raw: '- [ ] sibling' }),
      task({ id: 'other-parent', line: 0, filePath: 'Tend/任务/b.md', raw: '- [ ] other' }),
      task({ id: 'other-child', line: 1, filePath: 'Tend/任务/b.md', raw: '\t- [ ] child' }),
    ];
    const progress = computeSubtaskProgress(tasks);
    expect(progress.get('parent')).toEqual({ done: 1, total: 2 });
    expect(progress.get('child1')).toEqual({ done: 0, total: 1 });
    expect(progress.get('child2')).toBeUndefined();
    expect(progress.get('sibling')).toBeUndefined();
    expect(progress.get('other-parent')).toEqual({ done: 0, total: 1 });
    expect(progress.get('other-child')).toBeUndefined();
  });

  it('预估时长格式与今日到期 / 逾期判断', () => {
    expect(formatEstimate(undefined)).toBe('');
    expect(formatEstimate(0)).toBe('');
    expect(formatEstimate(45)).toBe('45m');
    expect(formatEstimate(120)).toBe('2h');
    expect(formatEstimate(90)).toBe('90m');
    expect(isTaskOverdue(task({ id: 'a', dueDate: '2026-12-14' }), TODAY)).toBe(true);
    expect(isTaskOverdue(task({ id: 'b', dueDate: TODAY }), TODAY)).toBe(false);
    expect(isTaskOverdue(task({ id: 'c', dueDate: '2026-12-14', status: 'done' }), TODAY)).toBe(false);
    expect(isTaskDueToday(task({ id: 'd', dueDate: TODAY }), TODAY)).toBe(true);
    expect(isTaskDueToday(task({ id: 'e', dueDate: TODAY, status: 'done' }), TODAY)).toBe(false);
  });
});
