/**
 * 收件箱落点决策（M6 每日任务目录）的纯逻辑契约。
 *
 * 锁的是「日期优先级 / 目录解析 / 项目优先」三件事，不碰 DOM：
 * - 计划日优先，其次截止日，都没有用当天；非法日期不能冒充有效日期；
 * - 有项目仍进项目笔记；
 * - 默认空串跟随根目录下的 `任务`，自定义库内相对路径独立于根目录；
 * - 非法目录（`..`、绝对路径、空白）回落默认。
 */
import { describe, expect, it } from 'vitest';
import {
  bucketDate,
  bucketPath,
  resolveDailyTaskFolder,
  resolveInboxLanding,
  type InboxLanding,
} from '../src/model/inbox';
import type { Project, Task } from '../src/model/types';

const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const PROJECT: Project = {
  id: 'Tend/项目/晨间工作台.md',
  filePath: 'Tend/项目/晨间工作台.md',
  name: '晨间工作台',
  slug: '晨间工作台',
  status: 'active',
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? `${INBOX}#L1`,
    filePath: overrides.filePath ?? INBOX,
    raw: overrides.raw ?? '- [ ] 任务',
    line: overrides.line ?? 0,
    title: overrides.title ?? '任务',
    status: overrides.status ?? 'open',
    tags: [],
    ...overrides,
  };
}

describe('收件箱落点：日期优先级', () => {
  it('计划日优先于截止日', () => {
    expect(
      resolveInboxLanding(
        task({ scheduledDate: '2026-05-09', dueDate: '2026-04-09' }),
        [],
        'Tend',
        TODAY,
      ),
    ).toEqual({ path: 'Tend/任务/2026-05-09.md', reason: 'day' });
  });

  it('没有计划日时用截止日', () => {
    expect(resolveInboxLanding(task({ dueDate: '2026-04-09' }), [], 'Tend', TODAY)).toEqual({
      path: 'Tend/任务/2026-04-09.md',
      reason: 'day',
    });
  });

  it('两个有效日期都没有时用当天', () => {
    expect(resolveInboxLanding(task({ quadrant: 'Q2' }), [], 'Tend', TODAY)).toEqual({
      path: 'Tend/任务/2026-03-04.md',
      reason: 'day',
    });
  });

  it('非法计划日 / 截止日不能当成有效日期，回落到当天', () => {
    expect(
      resolveInboxLanding(
        task({ scheduledDate: '2026-02-30', dueDate: '2026-04-09' }),
        [],
        'Tend',
        TODAY,
      ).path,
    ).toBe('Tend/任务/2026-04-09.md');
    expect(
      resolveInboxLanding(
        task({ scheduledDate: 'not-a-date', dueDate: '2026-02-30' }),
        [],
        'Tend',
        TODAY,
      ).path,
    ).toBe('Tend/任务/2026-03-04.md');
  });

  it('bucketDate 只返回第一个合法日期', () => {
    expect(bucketDate(task({ scheduledDate: '2026-05-09', dueDate: '2026-04-09' }))).toBe(
      '2026-05-09',
    );
    expect(bucketDate(task({ scheduledDate: '2026-02-30', dueDate: '2026-04-09' }))).toBe(
      '2026-04-09',
    );
    expect(bucketDate(task())).toBeNull();
  });
});

describe('收件箱落点：项目与目录', () => {
  it('有项目仍进项目笔记，即使同时有日期', () => {
    const landing = resolveInboxLanding(
      task({ projectId: '晨间工作台', scheduledDate: '2026-05-09' }),
      [PROJECT],
      'Tend',
      TODAY,
    );
    expect(landing).toEqual({ path: PROJECT.filePath, reason: 'project' });
  });

  it('项目按 id / 路径也能匹配', () => {
    expect(
      resolveInboxLanding(task({ projectId: PROJECT.id }), [PROJECT], 'Tend', TODAY),
    ).toMatchObject({ path: PROJECT.filePath, reason: 'project' });
  });

  it('默认空串 → {根目录}/任务/YYYY-MM-DD.md', () => {
    expect(resolveInboxLanding(task({ dueDate: '2026-04-09' }), [], 'Tend', TODAY, '')).toEqual({
      path: 'Tend/任务/2026-04-09.md',
      reason: 'day',
    });
  });

  it('根目录变更且目录为空 → 跟随新的 {根目录}/任务', () => {
    expect(resolveInboxLanding(task(), [], '我的工作台/Tend', TODAY)?.path).toBe(
      '我的工作台/Tend/任务/2026-03-04.md',
    );
    expect(resolveDailyTaskFolder('', '我的工作台/Tend')).toBe('我的工作台/Tend/任务');
  });

  it('自定义合法库内路径生效，且不跟随根目录改写', () => {
    expect(resolveInboxLanding(task({ dueDate: '2026-04-09' }), [], 'Tend', TODAY, '日记/任务'))
      .toEqual({ path: '日记/任务/2026-04-09.md', reason: 'day' });
    expect(resolveDailyTaskFolder('日记/任务', '另一个根')).toBe('日记/任务');
  });

  it('非法目录回落默认：空白 / .. / 库外 / 绝对路径', () => {
    for (const invalid of ['', '   ', '..', '日记/../任务', '/日记/任务', 'C:/vault/任务']) {
      const landing: InboxLanding = resolveInboxLanding(
        task({ dueDate: '2026-04-09' }),
        [],
        'Tend',
        TODAY,
        invalid,
      );
      expect(landing.path).toBe('Tend/任务/2026-04-09.md');
    }
  });

  it('bucketPath 直接按日期拼文件名，不再切月份', () => {
    expect(bucketPath('Tend/任务', '2026-05-09')).toBe('Tend/任务/2026-05-09.md');
    expect(bucketPath('/Tend/任务/', '2026-05-09')).toBe('Tend/任务/2026-05-09.md');
  });
});
