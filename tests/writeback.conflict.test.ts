import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { TaskConflictError, VaultIndex } from '../src/storage/vaultIndex';

const FILE = 'Tend/收件箱.md';
const NOW = () => new Date(2026, 2, 4, 9, 0, 0);

/** 建一个已初始化的仓库（固定时钟，避免日期漂移）。 */
async function setup(initial: Record<string, string> = {}): Promise<{
  port: MemoryVaultPort;
  repo: MarkdownTendRepository;
}> {
  const port = new MemoryVaultPort(initial);
  const repo = new MarkdownTendRepository({ port, now: NOW });
  await repo.initialize();
  return { port, repo };
}

/** 捕获异步调用的异常，便于同时断言类型与原因。 */
async function capture(promise: Promise<unknown>): Promise<TaskConflictError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(TaskConflictError);
    return error as TaskConflictError;
  }
  throw new Error('期望写回被拒绝，但调用成功了');
}

describe('写回安全：文件被外部改动后拒绝写回', () => {
  it('目标行在写回前被外部改写：抛 content-changed，且不落盘', async () => {
    const original = '- [ ] 整理周报 #Q1';
    const { port, repo } = await setup({ [FILE]: `${original}\n- [ ] 另一条\n` });
    const [task] = await repo.listTasks();
    expect(task).toBeDefined();

    // 在「索引快照」与「实际读盘」之间，文件被另一个编辑器改掉
    port.externalEditBeforeRead = (path, content) =>
      path === FILE ? content.replace(original, '- [ ] 整理周报（改过） #Q1') : null;

    const error = await capture(repo.updateTask(task.id, { status: 'done' }));
    expect(error.reason).toBe('content-changed');
    expect(port.peek(FILE)).toContain('- [ ] 整理周报（改过） #Q1');
    expect(port.peek(FILE)).not.toContain('[x]');
  });

  it('行被外部删除：抛 line-moved，不追加也不重建', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 一行\n- [ ] 两行\n' });
    const [target] = await repo.listTasks();

    port.externalEditBeforeRead = (path, content) =>
      path === FILE ? content.replace('- [ ] 一行\n', '') : null;

    const error = await capture(repo.updateTask(target.id, { status: 'done' }));
    expect(['line-moved', 'content-changed']).toContain(error.reason);
    expect(port.peek(FILE)).toBe('- [ ] 两行\n');
  });

  it('行号漂移但块引用唯一时仍能安全写回（三重匹配第 2 层）', async () => {
    const target = '- [ ] 带锚点的任务 ^blk-42';
    const { port, repo } = await setup({ [FILE]: `# 标题\n\n${target}\n- [ ] 别的\n` });
    const task = (await repo.listTasks()).find((item) => item.blockId === 'blk-42');
    expect(task).toBeDefined();

    // 文件顶部插入两行：行号漂移，但 ^blk-42 仍唯一
    port.externalEditBeforeRead = (path, content) =>
      path === FILE ? content.replace('# 标题\n\n', '# 标题\n\n插入的一行\n再插入一行\n') : null;

    const updated = await repo.updateTask(task!.id, { status: 'done' });
    expect(updated.status).toBe('done');
    const content = port.peek(FILE)!;
    expect(content).toContain('插入的一行\n再插入一行');
    // 只动目标行：块引用与相邻行保持原样
    expect(content).toContain('- [x] 带锚点的任务');
    expect(content).toContain('^blk-42');
    expect(content).toContain('- [ ] 别的');
    expect(content.match(/^- \[ \] 带锚点的任务/gm)).toBeNull();
  });

  it('同一行文本在文件中出现多次且无块引用时拒绝写入（ambiguous）', async () => {
    const line = '- [ ] 重复的任务';
    const { port, repo } = await setup({
      [FILE]: `${line}\n- [ ] 中间\n${line}\n`,
    });
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(3);
    expect(tasks.filter((task) => task.raw === line)).toHaveLength(2);

    // 顶部插入一行：行号漂移，原行文本出现两次，无法判定改哪一条
    port.externalEditBeforeRead = (path, content) =>
      path === FILE ? `# 标题\n${content}` : null;

    const error = await capture(repo.updateTask(tasks[0].id, { status: 'done' }));
    expect(error.reason).toBe('ambiguous');
    expect(port.peek(FILE)).toBe(`# 标题\n${line}\n- [ ] 中间\n${line}\n`);
  });

  it('外部改动导致删除也拒绝，不误删别的行', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲\n- [ ] 乙\n' });
    const [first] = await repo.listTasks();

    port.externalEditBeforeRead = (path, content) =>
      path === FILE ? content.replace('- [ ] 甲', '- [ ] 甲（改）') : null;

    await capture(repo.deleteTask(first.id));
    expect(port.peek(FILE)).toBe('- [ ] 甲（改）\n- [ ] 乙\n');
  });

  it('索引未监听到文件被删除时写回抛 file-missing', async () => {
    // 直接建索引且不 watch：模拟「文件已从磁盘消失但快照还在」
    const port = new MemoryVaultPort({ [FILE]: '- [ ] 会被删掉的任务\n' });
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: NOW });
    await index.build();
    const [task] = index.list();
    expect(task).toBeDefined();

    await port.trash(FILE);
    const error = await capture(index.updateTask(task.id, { status: 'done' }));
    expect(error.reason).toBe('file-missing');
    expect(port.exists(FILE)).toBe(false);
  });

  it('未变动时写回成功，且撤销能逐字节还原原行', async () => {
    const original = '- [ ] 正常任务 #Q2 ⏱ 25m';
    const { port, repo } = await setup({ [FILE]: `${original}\n` });
    const [task] = await repo.listTasks();

    const updated = await repo.updateTask(task.id, { status: 'done' });
    expect(updated.status).toBe('done');
    expect(port.peek(FILE)).toContain('- [x] 正常任务 #Q2 ⏱ 25m');

    expect(await repo.undoLastWrite()).toBe(true);
    expect(port.peek(FILE)).toContain(original);
  });

  it('写回只改目标 token，行尾注释与多余空格原样保留', async () => {
    const raw = '  - [ ] 写材料  #Q1   行尾备注 <!-- keep -->';
    const { port, repo } = await setup({ [FILE]: `${raw}\n` });
    const [task] = await repo.listTasks();

    await repo.updateTask(task.id, { status: 'done' });
    const content = port.peek(FILE)!;
    expect(content.startsWith('  - [x] 写材料')).toBe(true);
    expect(content).toContain('  #Q1   行尾备注 <!-- keep -->');
  });

  it('同一 raw 重复行且行号未漂移：仍判 ambiguous，不得写盘（B3 真机路径）', async () => {
    const line = '- [ ] 重复的任务';
    const { port, repo } = await setup({
      [FILE]: `${line}\n- [ ] 中间\n${line}\n`,
    });
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(3);
    const duplicates = tasks.filter((task) => task.raw === line);
    expect(duplicates).toHaveLength(2);
    // 关键：不做任何外部插入，两条重复行的行号与索引完全一致
    expect(port.peek(FILE)).toBe(`${line}\n- [ ] 中间\n${line}\n`);

    for (const task of duplicates) {
      const error = await capture(repo.updateTask(task.id, { status: 'done' }));
      expect(error.reason).toBe('ambiguous');
      expect(error.message).toBe('该任务行不唯一，请手动修改');
      expect(port.peek(FILE)).toBe(`${line}\n- [ ] 中间\n${line}\n`);
      expect(port.peek(FILE)).not.toContain('[x]');
    }
  });

  it('重复行中带唯一块引用的那一条仍可按锚点安全写回', async () => {
    const plain = '- [ ] 重复的任务';
    const anchored = '- [ ] 重复的任务 ^anchor-9';
    const { port, repo } = await setup({ [FILE]: `${plain}\n- [ ] 中间\n${anchored}\n` });
    const tasks = await repo.listTasks();
    const target = tasks.find((task) => task.blockId === 'anchor-9');
    expect(target).toBeDefined();

    const updated = await repo.updateTask(target!.id, { status: 'done' });
    expect(updated.status).toBe('done');
    const content = port.peek(FILE)!;
    const lines = content.split('\n');
    expect(lines[0]).toBe(plain);
    expect(lines[1]).toBe('- [ ] 中间');
    // 只改锚点那一行：状态变 done，块引用保留
    expect(lines[2]!.startsWith('- [x] 重复的任务')).toBe(true);
    expect(lines[2]!).toContain('^anchor-9');
  });

  it('外部 modify + reindex 后仍按用户操作时的原文判 content-changed（B4 真机路径）', async () => {
    const original = '- [ ] 外部会改掉的任务 #Q2';
    const { port, repo } = await setup({ [FILE]: `${original}\n- [ ] 另一条\n` });
    // 用户在视图里拿到这条任务（快照即此时磁盘上的原文）
    const task = (await repo.listTasks()).find((item) => item.raw === original);
    expect(task).toBeDefined();

    // 证明索引真的通过 modify 事件重索引了（而不是关监听假装修好）：
    // 记下仓库广播的 index 变更，外部编辑后应当收到该任务的 update。
    const changes: Array<{ type: string; id: string }> = [];
    repo.onChange((change) => changes.push({ type: change.type, id: change.id }));

    // 外部把这一行改掉，触发 modify + metadata 事件链
    port.externalEdit(FILE, '- [ ] 外部会改掉的任务（外部改） #Q2\n- [ ] 另一条\n');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(changes).toContainEqual({ type: 'update', id: task!.id });

    const error = await capture(repo.updateTask(task!.id, { status: 'done' }));
    expect(error.reason).toBe('content-changed');
    const content = port.peek(FILE)!;
    expect(content).toContain('- [ ] 外部会改掉的任务（外部改） #Q2');
    expect(content).not.toContain('[x]');
  });

  it('插件自己写回成功后，再次写回按新原文判定（baseline 不卡死）', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 连续写回 #Q1\n' });
    const [task] = await repo.listTasks();

    await repo.updateTask(task.id, { status: 'done' });
    await repo.updateTask(task.id, { quadrant: 'Q3' });
    await repo.updateTask(task.id, { status: 'open' });

    const content = port.peek(FILE)!;
    expect(content).toContain('- [ ] 连续写回');
    expect(content).toContain('#Q3');
    expect(content).not.toContain('[x]');
    // 撤销仍能回到最近一次写回前的状态
    expect(await repo.undoLastWrite()).toBe(true);
    expect(port.peek(FILE)).toContain('- [x] 连续写回');
  });

  it('重复行且行号未漂移的删除也判 ambiguous，不误删任何一行', async () => {
    const line = '- [ ] 重复的任务';
    const { port, repo } = await setup({ [FILE]: `${line}\n- [ ] 中间\n${line}\n` });
    const tasks = await repo.listTasks();
    const duplicate = tasks.find((task) => task.raw === line)!;
    await capture(repo.deleteTask(duplicate.id));
    expect(port.peek(FILE)).toBe(`${line}\n- [ ] 中间\n${line}\n`);
  });
});
