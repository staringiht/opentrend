/**
 * 四象限待办的纯逻辑测试（F-23–F-28）。
 *
 * 重点锁住原型缺口：项目名必须解析成 slug 并保留，而不是解析后丢掉。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUADRANT,
  QUADRANT_META,
  countOpen,
  formatCompletedAtLabel,
  formatEstimateLabel,
  formatScheduledDateLabel,
  groupTasksByQuadrant,
  listUnassignedTasks,
  normalizeProjectRef,
  parseQuickTask,
  quadrantMeta,
  resolveProject,
} from '../src/model/todo';
import type { Project, Task } from '../src/model/types';

function project(id: string, name: string, slug: string): Project {
  return {
    id,
    filePath: `Tend/项目/${name}.md`,
    name,
    slug,
    status: 'active',
  };
}

const PROJECTS: Project[] = [
  project('p1', '晨间工作台', '晨间工作台'),
  project('p2', '年度回顾', '年度回顾'),
  project('p3', '资料归档', '资料归档'),
];

function parse(input: string, projects: Project[] = PROJECTS, defaultQuadrant?: 'Q1' | 'Q2' | 'Q3' | 'Q4' | null) {
  return parseQuickTask(input, { projects, defaultQuadrant });
}

function task(id: string, title: string, quadrant: Task['quadrant'], status: Task['status'] = 'open'): Task {
  return {
    id,
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${title}`,
    line: 0,
    title,
    status,
    quadrant,
    tags: [],
  };
}

describe('象限元数据（F-27）', () => {
  it('四个象限的标题与提示照搬原型', () => {
    expect(QUADRANT_META.map((meta) => meta.title)).toEqual([
      '重要 · 紧急',
      '重要 · 不紧急',
      '不重要 · 紧急',
      '不重要 · 不紧急',
    ]);
    expect(QUADRANT_META.map((meta) => meta.hint)).toEqual([
      '马上做',
      '计划做',
      '委托做',
      '有空做',
    ]);
    expect(quadrantMeta('Q3').id).toBe('Q3');
  });

  it('默认象限是 Q2（重要不紧急）', () => {
    expect(DEFAULT_QUADRANT).toBe('Q2');
  });
});

describe('快捷语法 · 象限', () => {
  it('没有 /qN 时进入默认象限 Q2', () => {
    const result = parse('写周报');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBe('Q2');
    expect(result.task.title).toBe('写周报');
  });

  it('「象限内添加」的 pending 象限会覆盖默认值', () => {
    const result = parse('写周报', PROJECTS, 'Q4');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBe('Q4');
  });

  it('/q1–/q4 都能解析，且从标题里移除', () => {
    for (const digit of ['1', '2', '3', '4'] as const) {
      const result = parse(`整理资料 /q${digit}`);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.task.quadrant).toBe(`Q${digit}`);
      expect(result.task.title).toBe('整理资料');
    }
  });

  it('/qN 覆盖 pending 象限', () => {
    const result = parse('临时任务 /q1', PROJECTS, 'Q3');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBe('Q1');
  });

  it('显式 defaultQuadrant: null 表示待分配，不会被回退成 Q2', () => {
    const result = parse('待分配任务', PROJECTS, null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBeUndefined();
  });

  it('待分配状态下 /q1 仍覆盖为 Q1', () => {
    const result = parse('指定象限 /q1', PROJECTS, null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBe('Q1');
  });

  it('非法的 /q9 当作普通文本，不会被误删', () => {
    const result = parse('版本 /q9 说明');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.quadrant).toBe('Q2');
    expect(result.task.title).toContain('/q9');
  });
});

describe('快捷语法 · 估时', () => {
  it('/30m 写入 estimatedMinutes 并从标题移除', () => {
    const result = parse('写材料 /30m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.estimatedMinutes).toBe(30);
    expect(result.task.title).toBe('写材料');
  });

  it('/0m 报错而不是写入 0', () => {
    const result = parse('写材料 /0m');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('估时');
  });

  it('多个 /NNm 以最后一个为准', () => {
    const result = parse('写材料 /15m /45m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.estimatedMinutes).toBe(45);
  });

  it('估时 pill：整小时用 h，否则用 m', () => {
    expect(formatEstimateLabel(undefined)).toBe('');
    expect(formatEstimateLabel(0)).toBe('');
    expect(formatEstimateLabel(60)).toBe('1h');
    expect(formatEstimateLabel(120)).toBe('2h');
    expect(formatEstimateLabel(90)).toBe('90m');
  });

  it('完成时间 pill：有值才显示，并保留原始日期或时刻', () => {
    expect(formatCompletedAtLabel(undefined)).toBe('');
    expect(formatCompletedAtLabel('')).toBe('');
    expect(formatCompletedAtLabel('  ')).toBe('');
    expect(formatCompletedAtLabel('2026-03-02')).toBe('完成 2026-03-02');
    expect(formatCompletedAtLabel('2026-03-02 18:00')).toBe('完成 2026-03-02 18:00');
  });

  it('计划日 pill：有 ⏳ 才显示，没有则返回空串', () => {
    expect(formatScheduledDateLabel(undefined)).toBe('');
    expect(formatScheduledDateLabel('')).toBe('');
    expect(formatScheduledDateLabel('  ')).toBe('');
    expect(formatScheduledDateLabel('2026-03-10')).toBe('计划日 2026-03-10');
  });
});

describe('快捷语法 · 项目解析（原型缺口）', () => {
  it('按项目中文名解析并写回 slug', () => {
    const result = parse('整理会议纪要 #晨间工作台');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.projectId).toBe('晨间工作台');
    expect(result.task.projectName).toBe('晨间工作台');
    expect(result.task.title).toBe('整理会议纪要');
  });

  it('按 #项目/<slug> 解析', () => {
    const result = parse('整理会议纪要 #项目/年度回顾');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.projectId).toBe('年度回顾');
    expect(result.task.projectName).toBe('年度回顾');
    expect(result.task.title).toBe('整理会议纪要');
  });

  it('名称里带空格时也能解析（最长匹配优先）', () => {
    const projects = [...PROJECTS, project('p4', '晨间工作台 二期', '晨间工作台-二期')];
    const result = parse('排期 #晨间工作台 二期', projects);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.projectId).toBe('晨间工作台-二期');
  });

  it('找不到项目时报错，不静默丢弃 #标签', () => {
    const result = parse('写材料 #不存在的项目');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('不存在的项目');
  });

  it('#项目/<slug> 找不到时报错', () => {
    const result = parse('写材料 #项目/nope');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('nope');
  });

  it('一次只允许一个项目，多余项目明确报错', () => {
    const result = parse('写材料 #晨间工作台 #年度回顾');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('只能关联一个项目');
  });

  it('两个 #项目/<slug> 也明确报错', () => {
    const result = parse('写材料 #项目/晨间工作台 #项目/年度回顾');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('只能关联一个项目');
  });

  it('没有 # 时 projectId 为空', () => {
    const result = parse('纯文本任务');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.projectId).toBeUndefined();
  });

  it('resolveProject 同时认名称、slug 与文件路径', () => {
    expect(resolveProject(PROJECTS, '晨间工作台')?.id).toBe('p1');
    expect(resolveProject(PROJECTS, '#项目/晨间工作台')?.id).toBe('p1');
    expect(resolveProject(PROJECTS, '  年度回顾 ')?.id).toBe('p2');
    expect(resolveProject(PROJECTS, 'Tend/项目/资料归档.md')?.id).toBe('p3');
    expect(resolveProject(PROJECTS, '')).toBeUndefined();
  });

  it('normalizeProjectRef 去掉 # 与 项目/ 前缀', () => {
    expect(normalizeProjectRef('#项目/晨间工作台')).toBe('晨间工作台');
    expect(normalizeProjectRef('#晨间工作台')).toBe('晨间工作台');
    expect(normalizeProjectRef('  晨间工作台  ')).toBe('晨间工作台');
  });
});

describe('快捷语法 · 组合与校验', () => {
  it('三种语法可以同时出现，顺序不限', () => {
    const result = parse('/q1 整理会议纪要 #晨间工作台 /45m');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task).toMatchObject({
      title: '整理会议纪要',
      quadrant: 'Q1',
      estimatedMinutes: 45,
      projectId: '晨间工作台',
    });
  });

  it('标题为空时报错', () => {
    expect(parse('').ok).toBe(false);
    expect(parse('/q1 /30m').ok).toBe(false);
    expect(parse('   ').ok).toBe(false);
  });

  it('连续空白折叠，标题不带首尾空格', () => {
    const result = parse('  整理   会议纪要   /q3  ');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('整理 会议纪要');
  });

  it('换行被折叠成空格', () => {
    const result = parse('第一行\n第二行');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe('第一行 第二行');
  });
});

describe('四象限分组（F-27 / F-31）', () => {
  it('按象限分组，未完成在前、已完成在后', () => {
    const groups = groupTasksByQuadrant([
      task('a', 'Q1 完成', 'Q1', 'done'),
      task('b', 'Q1 未完成', 'Q1'),
      task('c', 'Q2 未完成', 'Q2'),
      task('d', 'Q3 未完成', 'Q3'),
      task('e', '未分类', undefined),
    ]);
    expect(groups.Q1.map((item) => item.id)).toEqual(['b', 'a']);
    expect(groups.Q2.map((item) => item.id)).toEqual(['c']);
    expect(groups.Q3.map((item) => item.id)).toEqual(['d']);
    expect(groups.Q4).toEqual([]);
  });

  it('同状态内保持 Repository 的原始顺序', () => {
    const groups = groupTasksByQuadrant([
      task('1', '甲', 'Q2'),
      task('2', '乙', 'Q2'),
      task('3', '丙', 'Q2'),
    ]);
    expect(groups.Q2.map((item) => item.id)).toEqual(['1', '2', '3']);
  });

  it('未完成计数排除已完成', () => {
    expect(
      countOpen([task('a', '甲', 'Q1'), task('b', '乙', 'Q1', 'done'), task('c', '丙', 'Q1')]),
    ).toBe(2);
    expect(countOpen([])).toBe(0);
  });
});

describe('待分配任务（quadrant 缺省）', () => {
  it('只收未分类任务，未完成在前、已完成在后，各自保持原顺序', () => {
    const tasks: Task[] = [
      task('done', '已完成未分类', undefined, 'done'),
      task('q1', '有象限', 'Q1'),
      { ...task('open-a', '甲笔记未分类', undefined), filePath: '笔记/甲.md' },
      task('q4', '也有象限', 'Q4'),
      { ...task('open-b', '收件箱未分类', undefined), filePath: 'Tend/收件箱.md' },
    ];
    expect(listUnassignedTasks(tasks).map((item) => item.id)).toEqual([
      'open-a',
      'open-b',
      'done',
    ]);
  });

  it('groupTasksByQuadrant 仍只装 Q1–Q4，未分类不会混进任何宫格', () => {
    const groups = groupTasksByQuadrant([
      task('a', '未分类', undefined),
      task('b', 'Q2', 'Q2'),
    ]);
    expect(groups.Q1).toEqual([]);
    expect(groups.Q2.map((item) => item.id)).toEqual(['b']);
    expect(groups.Q3).toEqual([]);
    expect(groups.Q4).toEqual([]);
  });
});
