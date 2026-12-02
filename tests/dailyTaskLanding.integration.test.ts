/**
 * 每日任务目录与「一天一篇」的存储层契约。
 *
 * 这里锁的是触发时机，而不是面板 DOM：
 * - 新建 / 只补日期都不改路径，只有显式 `moveTask` 才写每日文件；
 * - 已有每日文件只在文末追加，不覆盖原文；
 * - 旧月度文件不自动拆分 / 迁移，仍能被全库扫描看见；
 * - 换自定义目录后旧文件留在原处。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { resolveInboxLanding } from '../src/model/inbox';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const OLD_MONTH = 'Tend/任务/2026-03.md';

function setup(files: Record<string, string> = {}) {
  const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n\n', ...files });
  const repo = new MarkdownTendRepository({ port, now: NOW });
  return { port, repo };
}

describe('每日任务目录：写入时机与兼容', () => {
  it('新建任务仍进收件箱；只补日期不改路径', async () => {
    const { port, repo } = await setup();
    await repo.initialize();

    const created = await repo.createTask({
      title: '新建就带日期',
      scheduledDate: '2026-05-09',
    });
    expect(created.filePath).toBe(INBOX);
    expect(port.peek(INBOX)).toContain('新建就带日期');
    expect(port.peek('Tend/任务/2026-05-09.md')).toBeUndefined();

    await repo.updateTask(created.id, { scheduledDate: '2026-05-10' });
    const after = (await repo.listTasks()).find((item) => item.title === '新建就带日期')!;
    expect(after.filePath).toBe(INBOX);
    expect(port.peek('Tend/任务/2026-05-10.md')).toBeUndefined();
  });

  it('显式 moveTask 才写入 {目录}/YYYY-MM-DD.md，并在已有文件末尾追加', async () => {
    const daily = 'Tend/任务/2026-05-09.md';
    const { port, repo } = await setup({
      [INBOX]: '- [ ] 要安排 #Q2\n',
      [daily]: '# 2026-05-09\n\n- [ ] 早就写好的另一条\n',
    });
    await repo.initialize();

    const task = (await repo.listTasks()).find((item) => item.title === '要安排')!;
    const landing = resolveInboxLanding(
      { ...task, scheduledDate: '2026-05-09' },
      [],
      'Tend',
      '2026-03-04',
    );
    expect(landing.path).toBe(daily);

    const before = port.peek(daily)!;
    await repo.moveTask!(task.id, landing.path, {
      expectedRaw: task.raw,
      patch: { scheduledDate: '2026-05-09' },
    });

    const after = port.peek(daily)!;
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain('早就写好的另一条');
    expect(after).toContain('- [ ] 要安排 #Q2 ⏳ 2026-05-09');
    expect(port.peek(INBOX)).not.toContain('要安排');
  });

  it('旧 YYYY-MM.md 不自动拆分，任务仍能被全库扫描看见', async () => {
    const { port, repo } = await setup({
      [OLD_MONTH]: '# 2026-03\n\n- [ ] 旧月度任务 #Q2 📅 2026-03-01\n',
    });
    await repo.initialize();

    const before = port.peek(OLD_MONTH);
    const tasks = await repo.listTasks();
    expect(tasks.map((item) => item.title)).toContain('旧月度任务');
    expect(tasks.find((item) => item.title === '旧月度任务')?.filePath).toBe(OLD_MONTH);
    // 初始化 / 列表不会写盘，更不会把旧文件拆成一天一篇。
    expect(port.peek(OLD_MONTH)).toBe(before);
    expect(port.peek('Tend/任务/2026-03-01.md')).toBeUndefined();
  });

  it('换自定义目录后旧文件留在原处，新写入只进新目录', async () => {
    const oldDaily = 'Tend/任务/2026-03-04.md';
    const customDaily = '日记/任务/2026-03-04.md';
    const { port, repo } = await setup({
      [INBOX]: '- [ ] 换目录前\n- [ ] 换目录后\n',
      [oldDaily]: '- [ ] 旧每日文件里的任务\n',
    });
    await repo.initialize();
    const tasks = await repo.listTasks();
    const first = tasks.find((item) => item.title === '换目录前')!;
    const second = tasks.find((item) => item.title === '换目录后')!;

    await repo.moveTask!(first.id, oldDaily, {
      expectedRaw: first.raw,
      patch: { scheduledDate: '2026-03-04' },
    });
    const oldBefore = port.peek(oldDaily)!;

    const landing = resolveInboxLanding(
      { ...second, scheduledDate: '2026-03-04' },
      [],
      'Tend',
      '2026-03-04',
      '日记/任务',
    );
    expect(landing.path).toBe(customDaily);
    await repo.moveTask!(second.id, landing.path, {
      expectedRaw: second.raw,
      patch: { scheduledDate: '2026-03-04' },
    });

    expect(port.peek(oldDaily)).toBe(oldBefore);
    expect(port.peek(oldDaily)).toContain('旧每日文件里的任务');
    expect(port.peek(customDaily)).toContain('换目录后');
  });
});
