import { describe, expect, it } from 'vitest';
import type { Goal, Project, Task } from '../src/model/types';
import {
  REVIEW_EMPTY_DONE,
  REVIEW_EMPTY_GOALS,
  REVIEW_EMPTY_OPEN,
  REVIEW_FENCE_END,
  REVIEW_FENCE_START,
  buildDailyReview,
  buildWeeklyReview,
  composeReviewNote,
  createReviewNote,
  dailyReviewPath,
  mergeReviewNote,
  reviewGoalProgress,
  weeklyReviewPath,
  weeklyReviewTitle,
} from '../src/model/review';
import { startOfIsoWeek } from '../src/model/week';
import { isTaskLine } from '../src/storage/taskLine';

function task(input: Partial<Task> & Pick<Task, 'id' | 'title' | 'status'>): Task {
  return {
    filePath: 'Tend/收件箱.md',
    raw: `- [${input.status === 'done' ? 'x' : ' '}] ${input.title}`,
    line: 0,
    tags: [],
    ...input,
  };
}

function project(input: Partial<Project> & Pick<Project, 'id' | 'name' | 'slug'>): Project {
  return {
    filePath: `Tend/项目/${input.name}.md`,
    status: 'active',
    ...input,
  };
}

function goal(input: Partial<Goal> & Pick<Goal, 'id' | 'title'>): Goal {
  return {
    level: 'week',
    progress: 0,
    status: 'open',
    ...input,
  };
}

const PROJECT = project({ id: 'p1', name: '晨间工作台', slug: '晨间工作台' });
const OTHER_PROJECT = project({ id: 'p2', name: '知识库', slug: '知识库' });

describe('回顾落点', () => {
  it('日回顾用传入的显示日，不用今天的日期', () => {
    const doc = buildDailyReview({
      date: '2026-03-03',
      rootFolder: 'Tend',
      tasks: [],
    });
    expect(doc.filePath).toBe('Tend/回顾/2026-03-03.md');
    expect(dailyReviewPath('Tend', '2026-03-03')).toBe('Tend/回顾/2026-03-03.md');
  });

  it('根目录非默认时跟随根目录，不写死 Tend', () => {
    const doc = buildDailyReview({
      date: '2026-03-03',
      rootFolder: 'Work',
      tasks: [],
    });
    expect(doc.filePath).toBe('Work/回顾/2026-03-03.md');
    expect(doc.filePath).not.toContain('Tend/');
  });

  it('跨年周用 ISO 周年，周号补零两位', () => {
    expect(startOfIsoWeek('2025-12-29')).toBe('2025-12-29');
    expect(weeklyReviewPath('Tend', '2025-12-29')).toBe('Tend/回顾/2026-W01.md');
    // 2025-12-31 仍属于 2026 年第 1 周（周四在 2026-01-01）。
    expect(weeklyReviewPath('Tend', '2025-12-31')).toBe('Tend/回顾/2026-W01.md');
    // 2027-01-01 周五属于 2026 年第 53 周，不是 2027-W01。
    expect(weeklyReviewPath('Tend', '2027-01-01')).toBe('Tend/回顾/2026-W53.md');
    expect(weeklyReviewTitle('2025-12-29')).toBe('# 周回顾 · 2026-W01');
    expect(weeklyReviewTitle('2027-01-01')).toBe('# 周回顾 · 2026-W53');
  });
});

describe('日回顾底稿', () => {
  const tasks = [
    task({
      id: 'done-listed',
      title: '今天完成',
      status: 'done',
      dueDate: '2026-03-03',
      completedAt: '2026-03-03',
    }),
    task({
      id: 'done-no-completed',
      title: '无完成日但今天到期',
      status: 'done',
      dueDate: '2026-03-03',
    }),
    task({
      id: 'done-outside',
      title: '完成日不在本期',
      status: 'done',
      dueDate: '2026-03-03',
      completedAt: '2026-02-28',
    }),
    task({
      id: 'done-extra',
      title: '昨天截止今天补记',
      status: 'done',
      dueDate: '2026-03-01',
      completedAt: '2026-03-03',
      projectId: '晨间工作台',
    }),
    task({
      id: 'open-carry',
      title: '结转未完成',
      status: 'open',
      dueDate: '2026-03-01',
    }),
    task({
      id: 'open-scheduled',
      title: '计划日未完成',
      status: 'open',
      scheduledDate: '2026-03-03',
    }),
    task({ id: 'open-nodate', title: '无日期任务', status: 'open' }),
    task({
      id: 'done-future-completed',
      title: '以后完成',
      status: 'done',
      dueDate: '2026-03-03',
      completedAt: '2026-03-04',
    }),
  ];

  it('三块都在，完成与未完成跟 selectDayTasks 口径一致', () => {
    const doc = buildDailyReview({
      date: '2026-03-03',
      rootFolder: 'Tend',
      tasks,
      projects: [PROJECT],
      goals: [goal({ id: 'g1', title: '完成周报', projectId: '晨间工作台' })],
    });
    expect(doc.generated).toContain('## 本期完成');
    expect(doc.generated).toContain('## 未完成或结转');
    expect(doc.generated).toContain('## 相关目标进展');

    expect(doc.generated).toContain('- 今天完成');
    expect(doc.generated).toContain('- 无完成日但今天到期');
    // 没有 completedAt 时，出现在当天列表且已完成才算本期完成。
    expect(doc.generated).toContain('- 昨天截止今天补记');
    // completedAt 不在本期，即使日期在列表里也不进本期完成。
    expect(doc.generated).not.toContain('- 完成日不在本期');
    expect(doc.generated).not.toContain('- 以后完成');

    expect(doc.generated).toContain('- 计划日未完成');
    expect(doc.generated).toContain('- 结转未完成');
    expect(doc.generated).not.toContain('无日期任务');
  });

  it('空态固定三句，不编造条目', () => {
    const doc = buildDailyReview({ date: '2026-03-03', tasks: [] });
    expect(doc.generated).toContain(REVIEW_EMPTY_DONE);
    expect(doc.generated).toContain(REVIEW_EMPTY_OPEN);
    expect(doc.generated).toContain(REVIEW_EMPTY_GOALS);
  });

  it('生成区没有任务行，不会被任务扫描吃掉', () => {
    const doc = buildDailyReview({
      date: '2026-03-03',
      tasks: [task({ id: 'x', title: '[ ] 伪装任务', status: 'open', scheduledDate: '2026-03-03' })],
    });
    for (const line of doc.generated.split('\n')) {
      expect(isTaskLine(line)).toBe(false);
    }
    expect(doc.generated).toContain('- \\[ ] 伪装任务');
  });
});

describe('周回顾底稿', () => {
  it('完成 / 未完成来自 buildWeek 七列，周外逾期不额外塞入', () => {
    const doc = buildWeeklyReview({
      weekStart: '2025-12-29',
      today: '2025-12-31',
      tasks: [
        task({
          id: 'w-done',
          title: '周一完成',
          status: 'done',
          scheduledDate: '2025-12-29',
          completedAt: '2025-12-29',
        }),
        task({
          id: 'w-open',
          title: '周三未完成',
          status: 'open',
          scheduledDate: '2025-12-31',
        }),
        task({
          id: 'w-old',
          title: '周外逾期',
          status: 'open',
          dueDate: '2025-12-20',
        }),
        task({ id: 'w-nodate', title: '无日期', status: 'open' }),
      ],
    });
    expect(doc.filePath).toBe('Tend/回顾/2026-W01.md');
    expect(doc.generated).toContain('- 周一完成');
    expect(doc.generated).toContain('- 周三未完成');
    expect(doc.generated).not.toContain('周外逾期');
    expect(doc.generated).not.toContain('无日期');
  });
});

describe('相关目标进展口径', () => {
  it('同项目有本期完成的关联任务时列出目标与依据', () => {
    const completed = task({
      id: 't1',
      title: '写完周报',
      status: 'done',
      dueDate: '2026-03-03',
      completedAt: '2026-03-03',
      projectId: '晨间工作台',
    });
    const progress = reviewGoalProgress(
      [completed],
      [PROJECT],
      [goal({ id: 'g1', title: '完成周报', projectId: '晨间工作台' })],
    );
    expect(progress.map((item) => item.goal.id)).toEqual(['g1']);

    const doc = buildDailyReview({
      date: '2026-03-03',
      tasks: [{ ...completed, dueDate: '2026-03-03' }],
      projects: [PROJECT],
      goals: [goal({ id: 'g1', title: '完成周报', projectId: '晨间工作台' })],
    });
    expect(doc.generated).toContain('完成周报');
    expect(doc.generated).toContain('关联完成：写完周报');
    expect(doc.generated).not.toContain(REVIEW_EMPTY_GOALS);
  });

  it('只有未完成关联任务、没有关联任务或完成不在本期时都写空态', () => {
    const openOnly = task({
      id: 't2',
      title: '还没写',
      status: 'open',
      scheduledDate: '2026-03-03',
      projectId: '晨间工作台',
      updatedAt: '2026-03-03',
    });
    const completedOutside = task({
      id: 't3',
      title: '上期完成',
      status: 'done',
      dueDate: '2026-03-01',
      completedAt: '2026-02-28',
      projectId: '知识库',
    });
    const progress = reviewGoalProgress(
      [],
      [PROJECT, OTHER_PROJECT],
      [
        goal({ id: 'g1', title: '完成周报', projectId: '晨间工作台' }),
        goal({ id: 'g2', title: '整理资料', projectId: '知识库' }),
        goal({ id: 'g3', title: '独立目标' }),
      ],
    );
    expect(progress).toEqual([]);

    const doc = buildDailyReview({
      date: '2026-03-03',
      tasks: [openOnly, completedOutside],
      projects: [PROJECT, OTHER_PROJECT],
      goals: [
        goal({ id: 'g1', title: '完成周报', projectId: '晨间工作台' }),
        goal({
          id: 'g2',
          title: '整理资料',
          projectId: '知识库',
          updatedAt: '2026-03-03',
        }),
        goal({ id: 'g3', title: '独立目标', updatedAt: '2026-03-03' }),
      ],
    });
    expect(doc.generated).toContain(REVIEW_EMPTY_GOALS);
    expect(doc.generated).not.toContain('完成周报');
    expect(doc.generated).not.toContain('整理资料');
    expect(doc.generated).not.toContain('独立目标');
  });
});

describe('幂等合并', () => {
  const doc = buildDailyReview({
    date: '2026-03-03',
    tasks: [task({ id: 'a', title: '今天完成', status: 'done', dueDate: '2026-03-03' })],
  });

  it('第一次创建含标题与生成区，再次生成字节不变', () => {
    const first = createReviewNote(doc);
    expect(first).toContain('# 日回顾 · 2026-03-03');
    expect(first).toContain(REVIEW_FENCE_START);
    expect(first).toContain(REVIEW_FENCE_END);
    expect(mergeReviewNote(first, doc.generated)).toBe(first);
  });

  it('用户在围栏外写的段落再次生成仍在，只替换围栏内', () => {
    const first = createReviewNote(doc);
    const withUserText = `用户手写开头。\n\n${first}\n用户手写结尾。\n`;
    const start = withUserText.indexOf(REVIEW_FENCE_START);
    const end = withUserText.indexOf(REVIEW_FENCE_END) + REVIEW_FENCE_END.length;
    const merged = mergeReviewNote(withUserText, '## 本期完成\n- 刷新后的条目');
    expect(merged.startsWith('用户手写开头。')).toBe(true);
    expect(merged).toContain('用户手写结尾。');
    expect(merged.slice(0, start)).toBe(withUserText.slice(0, start));
    expect(merged.endsWith(withUserText.slice(end))).toBe(true);
    expect(merged).toContain('- 刷新后的条目');
    expect(merged).not.toContain('- 今天完成');
  });

  it('用户改过标题不会被再次生成改掉', () => {
    const renamed = createReviewNote(doc).replace('# 日回顾 · 2026-03-03', '# 我的回顾');
    const merged = mergeReviewNote(renamed, doc.generated);
    expect(merged).toContain('# 我的回顾');
    expect(merged).not.toContain('# 日回顾 · 2026-03-03');
  });

  it('围栏缺失时追加生成区，不覆盖全文', () => {
    const withoutFence = `# 日回顾 · 2026-03-03\n\n用户自己写的内容。\n`;
    const merged = mergeReviewNote(withoutFence, doc.generated);
    expect(merged.startsWith(withoutFence)).toBe(true);
    expect(merged).toContain(REVIEW_FENCE_START);
    expect(merged).toContain(REVIEW_FENCE_END);
    expect(merged.match(/<!-- tend-review:start -->/g)).toHaveLength(1);
  });

  it('composeReviewNote 不在已有笔记上重建标题', () => {
    const existing = `自定义标题\n\n${createReviewNote(doc)}`;
    expect(composeReviewNote(existing, doc)).toContain('自定义标题');
    expect(composeReviewNote(null, doc).startsWith('# 日回顾 · 2026-03-03')).toBe(true);
  });
});
