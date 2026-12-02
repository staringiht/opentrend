/**
 * 批量结转（M6-4）的存储层契约：`updateTasks` 要么全成、要么一条都不改。
 *
 * 界面上的按钮只是入口；真正的安全要求在这里：
 * - 任何一条冲突都在写第一个字节之前抛出（不留半批）；
 * - 整批共享**一条**撤销记录，点一次撤销回到批量之前；
 * - 幂等项不落盘（重复点结转不该产生一堆无意义的写）。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';
const OTHER = 'Tend/任务/2026-03.md';

function setup(files: Record<string, string>) {
  const port = new MemoryVaultPort(files);
  const repo = new MarkdownTendRepository({ port, now: NOW });
  return { port, repo };
}

describe('批量结转：一次写回、一条撤销', () => {
  it('跨文件的多条任务一起补计划日，同一文件只写一次', async () => {
    const { port, repo } = setup({
      [INBOX]: '- [ ] 甲 📅 2026-03-01\n- [ ] 乙 📅 2026-03-02\n',
      [OTHER]: '- [ ] 丙 📅 2026-03-03\n',
    });
    await repo.initialize();
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const writes = port.writeCount;

    await repo.updateTasks!(
      tasks.map((task) => ({ id: task.id, patch: { scheduledDate: TODAY }, expectedRaw: task.raw })),
    );

    expect(port.peek(INBOX)).toBe(
      `- [ ] 甲 📅 2026-03-01 ⏳ ${TODAY}\n- [ ] 乙 📅 2026-03-02 ⏳ ${TODAY}\n`,
    );
    expect(port.peek(OTHER)).toBe(`- [ ] 丙 📅 2026-03-03 ⏳ ${TODAY}\n`);
    // 两个文件各写一次，不是三条各写一次
    expect(port.writeCount - writes).toBe(2);
  });

  it('一条冲突 → 整批都不写，撤销栈也不留假记录', async () => {
    const { port, repo } = setup({
      [INBOX]: '- [ ] 甲 📅 2026-03-01\n- [ ] 乙 📅 2026-03-02\n',
    });
    await repo.initialize();
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const undoBefore = repo.peekUndo();
    // 外部把第二条改掉：它的原文快照过期
    await port.write(INBOX, '- [ ] 甲 📅 2026-03-01\n- [ ] 乙 📅 2026-03-02 外部改过\n');
    const writes = port.writeCount;

    await expect(
      repo.updateTasks!(
        tasks.map((task) => ({
          id: task.id,
          patch: { scheduledDate: TODAY },
          expectedRaw: task.raw,
        })),
      ),
    ).rejects.toThrow(/外部修改/);

    // 一条都没写：第一条的计划日也没有被偷偷补上
    expect(port.peek(INBOX)).not.toContain('⏳');
    expect(port.peek(INBOX)).toContain('外部改过');
    expect(port.writeCount).toBe(writes);
    expect(repo.peekUndo()).toEqual(undoBefore);
  });

  it('一次撤销把整批还原（跨两个文件）', async () => {
    const { port, repo } = setup({
      [INBOX]: '- [ ] 甲 📅 2026-03-01\n- [ ] 乙 📅 2026-03-02\n',
      [OTHER]: '- [ ] 丙 📅 2026-03-03\n',
    });
    await repo.initialize();
    const inboxBefore = port.peek(INBOX);
    const otherBefore = port.peek(OTHER);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');

    await repo.updateTasks!(
      tasks.map((task) => ({ id: task.id, patch: { scheduledDate: TODAY }, expectedRaw: task.raw })),
    );
    expect(port.peek(INBOX)).not.toBe(inboxBefore);

    await repo.undoLastWrite();

    expect(port.peek(INBOX)).toBe(inboxBefore);
    expect(port.peek(OTHER)).toBe(otherBefore);
  });

  it('补丁与现状相同：不写盘（重复点结转不产生垃圾写）', async () => {
    const { port, repo } = setup({ [INBOX]: `- [ ] 甲 📅 2026-03-01 ⏳ ${TODAY}\n` });
    await repo.initialize();
    const task = (await repo.listTasks())[0]!;
    const writes = port.writeCount;

    await repo.updateTasks!([
      { id: task.id, patch: { scheduledDate: TODAY }, expectedRaw: task.raw },
    ]);

    expect(port.writeCount).toBe(writes);
  });

  it('同一份清单里重复出现同一行 → 拒绝，而不是后写覆盖先写', async () => {
    const { port, repo } = setup({ [INBOX]: '- [ ] 甲 📅 2026-03-01\n' });
    await repo.initialize();
    const task = (await repo.listTasks())[0]!;
    const writes = port.writeCount;

    await expect(
      repo.updateTasks!([
        { id: task.id, patch: { scheduledDate: TODAY }, expectedRaw: task.raw },
        { id: task.id, patch: { scheduledDate: '2026-03-05' }, expectedRaw: task.raw },
      ]),
    ).rejects.toThrow();

    expect(port.writeCount).toBe(writes);
  });

  it('空清单：不写盘、不新增撤销记录', async () => {
    const { port, repo } = setup({ [INBOX]: '- [ ] 甲\n' });
    await repo.initialize();
    const writes = port.writeCount;
    const undoBefore = repo.peekUndo();

    await expect(repo.updateTasks!([])).resolves.toEqual([]);

    expect(port.writeCount).toBe(writes);
    expect(repo.peekUndo()).toEqual(undoBefore);
  });
});
