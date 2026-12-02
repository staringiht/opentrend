/**
 * M6-1 打开库汇总的纯逻辑。
 *
 * 这里锁的是口径，不是 DOM：
 * - 今日到期复用 `isDueToday`；逾期只看截止日；
 * - 收件箱按路径识别，不看任何新设置。
 */
import { describe, expect, it } from 'vitest';
import {
  buildVaultDigest,
  dueTone,
  dueToneLabel,
  formatDigestText,
  hasAttention,
} from '../src/model/attention';
import type { Task } from '../src/model/types';

const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

function task(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? 'Tend/收件箱.md#L1',
    filePath: overrides.filePath ?? INBOX,
    raw: overrides.raw ?? '- [ ] x',
    line: overrides.line ?? 0,
    title: overrides.title ?? '任务',
    status: overrides.status ?? 'open',
    tags: [],
    ...overrides,
  };
}

describe('打开库汇总：今日到期 / 逾期 / 收件箱', () => {
  const tasks = [
    task({ id: 'due', title: '今天到期', dueDate: TODAY }),
    task({ id: 'late', title: '早就逾期', dueDate: '2026-02-20' }),
    task({ id: 'done-due', title: '完成但今天到期', dueDate: TODAY, status: 'done' }),
    task({ id: 'done-late', title: '完成但逾期', dueDate: '2026-02-01', status: 'done' }),
    task({ id: 'future', title: '未来', dueDate: '2026-04-01', filePath: 'Tend/任务/2026-04.md' }),
    task({ id: 'inbox-only', title: '收件箱裸任务' }),
    task({ id: 'elsewhere', title: '别的文件', filePath: 'Tend/任务/2026-03.md' }),
    task({ id: 'bad', title: '非法日期', dueDate: '2026-02-30', filePath: 'Tend/任务/2026-02.md' }),
  ];

  it('三项各按自己的口径：今日到期 / 逾期只看截止日、只看未完成', () => {
    const digest = buildVaultDigest(tasks, TODAY, INBOX);
    expect(digest.dueToday.map((item) => item.id)).toEqual(['due']);
    expect(digest.overdue.map((item) => item.id)).toEqual(['late']);
    // 收件箱只按路径：due / late / done-due / done-late / inbox-only 都在收件箱，
    // 但已完成的剔除
    expect(digest.inbox.map((item) => item.id).sort()).toEqual(
      ['due', 'inbox-only', 'late'].sort(),
    );
  });

  it('没有收件箱路径时收件箱列表为空（不猜默认路径）', () => {
    const digest = buildVaultDigest(tasks, TODAY, '');
    expect(digest.inbox).toEqual([]);
  });

  it('非法的今天：不把任何任务算成逾期', () => {
    const digest = buildVaultDigest(tasks, 'not-a-date', INBOX);
    expect(digest.overdue).toEqual([]);
    expect(digest.dueToday).toEqual([]);
  });

  it('排序：先截止日，再标题', () => {
    const digest = buildVaultDigest(
      [
        task({ id: 'b', title: '乙', dueDate: '2026-02-10' }),
        task({ id: 'a', title: '甲', dueDate: '2026-02-10' }),
        task({ id: 'c', title: '丙', dueDate: '2026-01-01' }),
      ],
      TODAY,
      INBOX,
    );
    expect(digest.overdue.map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('日期很稀时文案降级，不让人以为功能没做', () => {
    expect(formatDigestText({ dueToday: [], overdue: [], inbox: [] }).headline).toBe(
      '今天没有带截止日期的到期任务，也没有逾期任务',
    );
    expect(formatDigestText({ dueToday: [], overdue: [], inbox: [] }).detail).toBe(
      '收件箱已清空。',
    );
    expect(
      formatDigestText({ dueToday: [], overdue: [task({ id: 'x' })], inbox: [] }).headline,
    ).toBe('今天没有到期任务；1 项已逾期');
  });

  it('三项全 0 时 hasAttention 为 false（不弹空横幅）', () => {
    expect(hasAttention({ dueToday: [], overdue: [], inbox: [] })).toBe(false);
    expect(hasAttention({ dueToday: [], overdue: [], inbox: [task({ id: 'x' })] })).toBe(true);
  });

  it('行级标记：今日到期 > 逾期；已完成不标记；计划日不影响判定', () => {
    expect(dueTone(task({ dueDate: TODAY }), TODAY)).toBe('due-today');
    expect(dueTone(task({ dueDate: '2026-03-01' }), TODAY)).toBe('overdue');
    expect(dueTone(task({ dueDate: TODAY, status: 'done' }), TODAY)).toBeNull();
    expect(dueTone(task({}), TODAY)).toBeNull();
    // 有计划日也要标：标的是截止日事实，不是「今天该不该出现」
    expect(dueTone(task({ dueDate: '2026-03-01', scheduledDate: '2026-03-09' }), TODAY)).toBe(
      'overdue',
    );
    expect(dueToneLabel('due-today')).toBe('今日到期');
    expect(dueToneLabel('overdue')).toBe('逾期');
  });
});
