/**
 * 移出收件箱（M6-2）的存储层契约。
 *
 * 面板只负责「什么时候移」；真正跨文件搬行的安全性在这里锁：
 * - 目标追加 + 源删行一次完成，其余字节不动；
 * - 一条撤销记录能把两笔一起还原（不能只回退一半）；
 * - 目标文件已有同文行时拒绝，不制造「写回永远 ambiguous」的文件；
 * - 改写字段与移动可以一次落盘。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const BUCKET = 'Tend/任务/2026-03.md';

function setup(files: Record<string, string>) {
  const port = new MemoryVaultPort(files);
  const repo = new MarkdownTendRepository({ port, now: NOW });
  return { port, repo };
}

describe('移出收件箱：跨文件搬行', () => {
  it('目标文件追加、源文件删这一行，其它任务不动', async () => {
    const { port, repo } = setup({
      [INBOX]: '# 收件箱\n\n- [ ] 要搬走 #Q2\n- [ ] 留在原处\n',
    });
    await repo.initialize();
    const task = (await repo.listTasks()).find((item) => item.title === '要搬走')!;

    await repo.moveTask!(task.id, BUCKET, { expectedRaw: task.raw });

    expect(port.peek(INBOX)).toBe('# 收件箱\n\n- [ ] 留在原处\n');
    expect(port.peek(BUCKET)).toContain('- [ ] 要搬走 #Q2');
    // 索引跟着走：任务出现在新文件里，旧路径下不再有它
    const after = await repo.listTasks();
    expect(after.find((item) => item.title === '要搬走')?.filePath).toBe(BUCKET);
  });

  it('一次撤销把「目标删除 + 源追加」整批还原', async () => {
    const { port, repo } = setup({
      [INBOX]: '- [ ] 要搬走 #Q2\n- [ ] 留在原处\n',
    });
    await repo.initialize();
    const before = port.peek(INBOX);
    const task = (await repo.listTasks()).find((item) => item.title === '要搬走')!;

    await repo.moveTask!(task.id, BUCKET, { expectedRaw: task.raw });
    expect(port.peek(INBOX)).not.toBe(before);

    await repo.undoLastWrite();

    expect(port.peek(INBOX)).toBe(before);
    // 目标文件里的那一行也删掉了，任务没有变成两份
    const inBucket = port.peek(BUCKET) ?? '';
    expect(inBucket).not.toContain('要搬走');
    expect((await repo.listTasks()).filter((item) => item.title === '要搬走')).toHaveLength(1);
  });

  it('移动同时改计划日：只落一次盘，⏳ 写进目标行', async () => {
    const { port, repo } = setup({ [INBOX]: '- [ ] 要搬走 #Q4\n' });
    await repo.initialize();
    const task = (await repo.listTasks())[0]!;

    await repo.moveTask!(task.id, BUCKET, {
      expectedRaw: task.raw,
      patch: { scheduledDate: '2026-03-04' },
    });

    expect(port.peek(BUCKET)).toContain('- [ ] 要搬走 #Q4 ⏳ 2026-03-04');
    expect(port.peek(INBOX)).not.toContain('要搬走');
  });

  it('目标文件已有同文行 → ambiguous，两边都不写', async () => {
    const { port, repo } = setup({
      [INBOX]: '- [ ] 要搬走 #Q2\n',
      [BUCKET]: '- [ ] 要搬走 #Q2\n',
    });
    await repo.initialize();
    const task = (await repo.listTasks()).find((item) => item.filePath === INBOX)!;
    const inboxBefore = port.peek(INBOX);
    const bucketBefore = port.peek(BUCKET);
    const writes = port.writeCount;

    await expect(repo.moveTask!(task.id, BUCKET, { expectedRaw: task.raw })).rejects.toThrow();

    expect(port.writeCount).toBe(writes);
    expect(port.peek(INBOX)).toBe(inboxBefore);
    expect(port.peek(BUCKET)).toBe(bucketBefore);
  });

  it('原文快照过期 → content-changed，不移动', async () => {
    const { port, repo } = setup({ [INBOX]: '- [ ] 要搬走 #Q2\n' });
    await repo.initialize();
    const task = (await repo.listTasks())[0]!;
    await port.write(INBOX, '- [ ] 要搬走 #Q2 外部改过\n');

    await expect(
      repo.moveTask!(task.id, BUCKET, { expectedRaw: task.raw }),
    ).rejects.toThrow(/外部修改/);
    expect(port.peek(BUCKET) ?? '').not.toContain('要搬走');
  });

  it('目标就是当前文件：按普通字段写回处理，不往返搬行', async () => {
    const { port, repo } = setup({ [INBOX]: '- [ ] 要搬走 #Q4\n' });
    await repo.initialize();
    const task = (await repo.listTasks())[0]!;

    const moved = await repo.moveTask!(task.id, INBOX, {
      expectedRaw: task.raw,
      patch: { scheduledDate: '2026-03-04' },
    });

    expect(moved.filePath).toBe(INBOX);
    expect(port.peek(INBOX)).toBe('- [ ] 要搬走 #Q4 ⏳ 2026-03-04\n');
  });
});
