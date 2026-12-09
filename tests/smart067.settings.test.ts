/**
 * 设置、扫描范围、新建落点与项目回顾的纯逻辑 / 存储契约。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import {
  createDefaultSettings,
  mergeSettings,
  normalizeScanPath,
  normalizeScanPaths,
  serializeSettings,
} from '../src/settings';
import { isPathInScanScope, scanRuleMatches } from '../src/storage/scanScope';
import { resolveTaskLanding } from '../src/model/landing';
import {
  countProjectsByStatus,
  filterProjects,
  hasProjectReview,
  isReviewDue,
  shiftReviewDate,
} from '../src/model/project';
import type { Project } from '../src/model/types';
import { MarkdownTendRepository } from '../src/storage/repository';

const TODAY = '2026-03-04';
const NOW = new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';

function project(overrides: Partial<Project> & { id: string }): Project {
  return {
    filePath: `${overrides.id}.md`,
    name: overrides.id,
    slug: overrides.id,
    status: 'active',
    ...overrides,
  };
}

describe('设置：默认值仍为全库 + 收件箱', () => {
  it('新增字段有安全默认值，旧 data.json 合并后不丢已有字段', () => {
    const defaults = createDefaultSettings();
    expect(defaults.todoList).toBe('quadrants');
    expect(defaults.scanInclude).toEqual([]);
    expect(defaults.scanExclude).toEqual([]);
    expect(defaults.newTaskLanding).toBe('inbox');

    const merged = mergeSettings({
      rootFolder: 'Tend',
      scanInclude: ['日记', '日记', '../库外', '/绝对'],
      scanExclude: ['归档'],
      newTaskLanding: 'current',
      todoList: 'week',
    });
    expect(merged.scanInclude).toEqual(['日记']);
    expect(merged.scanExclude).toEqual(['归档']);
    expect(merged.newTaskLanding).toBe('current');
    expect(merged.todoList).toBe('week');
  });

  it('非法落点 / 列表回落到默认值；序列化只白名单', () => {
    const merged = mergeSettings({ newTaskLanding: 'journal', todoList: 'nope' });
    expect(merged.newTaskLanding).toBe('inbox');
    expect(merged.todoList).toBe('quadrants');
    const serialized = serializeSettings({
      ...createDefaultSettings(),
      scanInclude: ['日记'],
      scanExclude: ['/绝对', '归档'],
    });
    expect(serialized.scanInclude).toEqual(['日记']);
    expect(serialized.scanExclude).toEqual(['归档']);
  });

  it('扫描路径拒绝空、绝对、盘符与 ..', () => {
    expect(normalizeScanPath('  日记/任务  ')).toBe('日记/任务');
    expect(normalizeScanPath('日记\\任务')).toBe('日记/任务');
    expect(normalizeScanPath('')).toBe('');
    expect(normalizeScanPath('/日记')).toBe('');
    expect(normalizeScanPath('C:/vault/日记')).toBe('');
    expect(normalizeScanPath('../库外')).toBe('');
    expect(normalizeScanPath('日记/../任务')).toBe('');
    expect(normalizeScanPaths([' 日记 ', '日记', ''])).toEqual(['日记']);
  });
});

describe('扫描范围：包含 / 排除匹配', () => {
  it('文件夹匹配全部子路径，单篇只匹配该文件', () => {
    expect(scanRuleMatches('日记', '日记/2026-03-04.md')).toBe(true);
    expect(scanRuleMatches('日记', '日记子目录/2026-03-04.md')).toBe(false);
    expect(scanRuleMatches('笔记/索引.md', '笔记/索引.md')).toBe(true);
    expect(scanRuleMatches('笔记/索引.md', '笔记/索引2.md')).toBe(false);
  });

  it('包含为空扫描全库；包含非空只留包含，排除始终优先', () => {
    expect(isPathInScanScope('任意/笔记.md', [], [])).toBe(true);
    expect(isPathInScanScope('日记/a.md', ['日记'], [])).toBe(true);
    expect(isPathInScanScope('归档/a.md', ['日记'], [])).toBe(false);
    expect(isPathInScanScope('日记/a.md', ['日记'], ['日记/a.md'])).toBe(false);
    expect(isPathInScanScope('归档/a.md', [], ['归档'])).toBe(false);
  });
});

describe('新建任务落点', () => {
  it('收件箱 / 日记 / 当前文件三种去向', () => {
    const base = {
      rootFolder: 'Tend',
      dailyTaskFolder: '日记/任务',
      inboxPath: INBOX,
      date: TODAY,
    };
    expect(resolveTaskLanding({ ...base, mode: 'inbox' })).toEqual({
      filePath: INBOX,
      fellBack: false,
    });
    expect(resolveTaskLanding({ ...base, mode: 'daily' })).toEqual({
      filePath: `日记/任务/${TODAY}.md`,
      fellBack: false,
    });
    expect(
      resolveTaskLanding({ ...base, mode: 'current', activeFilePath: '笔记/当前.md' }),
    ).toEqual({ filePath: '笔记/当前.md', fellBack: false });
  });

  it('当前文件不可用时回退收件箱并标记 fallback', () => {
    expect(
      resolveTaskLanding({
        mode: 'current',
        rootFolder: 'Tend',
        dailyTaskFolder: '',
        inboxPath: INBOX,
        date: TODAY,
        activeFilePath: null,
      }),
    ).toEqual({ filePath: INBOX, fellBack: true });
  });

  it('日记模式目录为空时仍用根目录下的任务目录', () => {
    expect(
      resolveTaskLanding({
        mode: 'daily',
        rootFolder: '我的工作台/Tend',
        dailyTaskFolder: '',
        inboxPath: INBOX,
        date: TODAY,
      }).filePath,
    ).toBe(`我的工作台/Tend/任务/${TODAY}.md`);
  });
});

describe('项目回顾：字段、筛选与推算', () => {
  it('有效间隔 + 进行中 + 日期已到才计入「该回顾」', () => {
    const due = project({ id: 'due', reviewEvery: 1, reviewUnit: 'week', nextReview: TODAY });
    const future = project({ id: 'future', reviewEvery: 1, reviewUnit: 'week', nextReview: '2026-03-05' });
    const archived = project({ id: 'archived', status: 'archived', reviewEvery: 1, reviewUnit: 'week', nextReview: '2026-01-01' });
    const missing = project({ id: 'missing', nextReview: TODAY });
    const invalid = project({ id: 'invalid', reviewEvery: 0, reviewUnit: 'week', nextReview: TODAY });
    const list = [due, future, archived, missing, invalid];

    expect(isReviewDue(due, TODAY)).toBe(true);
    expect(isReviewDue(future, TODAY)).toBe(false);
    expect(isReviewDue(archived, TODAY)).toBe(false);
    expect(isReviewDue(missing, TODAY)).toBe(false);
    expect(isReviewDue(invalid, TODAY)).toBe(false);
    expect(filterProjects(list, 'review', TODAY).map((item) => item.id)).toEqual(['due']);
    expect(countProjectsByStatus(list, TODAY)).toEqual({
      all: 5,
      active: 4,
      archived: 1,
      closed: 0,
      review: 1,
    });
  });

  it('已回顾从勾选当天起算，月末用 addMonths 回落', () => {
    expect(shiftReviewDate('2026-03-04', 1, 'day')).toBe('2026-03-05');
    expect(shiftReviewDate('2026-03-04', 2, 'week')).toBe('2026-03-18');
    expect(shiftReviewDate('2026-01-31', 1, 'month')).toBe('2026-02-28');
    expect(shiftReviewDate('2028-01-31', 1, 'month')).toBe('2028-02-29');
    expect(shiftReviewDate('2026-12-15', 1, 'month')).toBe('2027-01-15');
    expect(hasProjectReview({ reviewEvery: 1, reviewUnit: 'month' })).toBe(true);
    expect(hasProjectReview({ reviewEvery: 0, reviewUnit: 'month' })).toBe(false);
  });
});

describe('项目回顾：frontmatter 读写', () => {
  it('读取合法字段，非法单位 / 非正整数视为未设置', async () => {
    const port = new MemoryVaultPort({
      'Tend/项目/周回顾.md': `---
tend: project
name: 周回顾
tag: 周回顾
status: active
reviewEvery: 2
reviewUnit: week
nextReview: 2026-03-10
---
`,
      'Tend/项目/坏字段.md': `---
tend: project
name: 坏字段
tag: 坏字段
status: active
reviewEvery: 0
reviewUnit: fortnight
nextReview: 2026-02-30
---
`,
    });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const projects = await repo.listProjects();
    const good = projects.find((item) => item.name === '周回顾')!;
    expect(good.reviewEvery).toBe(2);
    expect(good.reviewUnit).toBe('week');
    expect(good.nextReview).toBe('2026-03-10');
    const bad = projects.find((item) => item.name === '坏字段')!;
    expect(bad.reviewEvery).toBeUndefined();
    expect(bad.reviewUnit).toBeUndefined();
    expect(bad.nextReview).toBeUndefined();
    expect(hasProjectReview(bad)).toBe(false);
  });

  it('patchProject 写三项，null 删除三项且不动其它 frontmatter', async () => {
    const path = 'Tend/项目/晨间工作台.md';
    const port = new MemoryVaultPort({
      [path]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
description: 保留我
---
`,
    });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const projects = await repo.listProjects();
    const id = projects[0]!.id;

    const updated = await repo.patchProject!(id, {
      reviewEvery: 1,
      reviewUnit: 'month',
      nextReview: '2026-04-04',
    });
    expect(updated.reviewEvery).toBe(1);
    expect(updated.reviewUnit).toBe('month');
    expect(updated.nextReview).toBe('2026-04-04');
    const content = port.peek(path)!;
    expect(content).toContain('reviewEvery: 1');
    expect(content).toContain('reviewUnit: month');
    expect(content).toContain('nextReview: 2026-04-04');
    expect(content).toContain('description: 保留我');

    const cleared = await repo.patchProject!(id, {
      reviewEvery: null,
      reviewUnit: null,
      nextReview: null,
    });
    expect(cleared.reviewEvery).toBeUndefined();
    expect(content).toContain('description: 保留我');
    expect(port.peek(path)).not.toContain('reviewEvery');
    expect(port.peek(path)).not.toContain('reviewUnit');
    expect(port.peek(path)).not.toContain('nextReview');
  });
});
