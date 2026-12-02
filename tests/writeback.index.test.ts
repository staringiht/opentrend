/**
 * 第 4 阶段 4C：写回索引的增量契约（回归测试）。
 *
 * 背景：4B 的 1000 次写回正确性门禁在全量套件里偶发越过 Vitest 默认 5s。
 * 定位到的不是断言本身，而是 `VaultIndex` 的三处多余成本：
 *   1) 索引文件时对每条任务调 `lineAt`（每次都从文件头数换行）→ O(任务数 × 行数)；
 *   2) 写回后 `dropFile` 把整个文件的任务删掉再加回 → 一次单行写回广播
 *      「文件里其余 39 条任务全被删除」，每个订阅者都整页重绘；
 *   3) 一次落盘同时触发文件事件与 metadataCache 事件，各排一次全文件重索引。
 *
 * 这些测试不依赖墙钟（机器快慢不影响结论），断言的是**复杂度与事件语义**：
 * 一次写回 = 最多两次读盘 + 一条 update 事件 + 不误发 delete。谁把
 * `dropFile` 的全量广播或未合并的重索引加回来，这里会立刻变红。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { VaultIndex, splitContentLines } from '../src/storage/vaultIndex';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const FILE = '日记/2026-03-04.md';

/** 40 条任务 + 交替的正文段落，和 1000 次写回门禁的场景同量级。 */
function buildNote(taskCount = 40): string {
  const lines: string[] = [];
  for (let i = 0; i < taskCount; i++) {
    lines.push(`- [ ] 任务 ${i} #Q${(i % 4) + 1} 📅 2026-05-06 ⏱ 30m`);
    if (i % 3 === 0) lines.push(`正文段落 ${i}，写回时不应被改动。`);
  }
  return `${lines.join('\n')}\n`;
}

/** 记录 `port.read` 次数（每次重索引至少一次读盘）。 */
function countReads(port: MemoryVaultPort): { reads: () => number } {
  let reads = 0;
  const original = port.read.bind(port);
  port.read = async (path: string) => {
    reads++;
    return original(path);
  };
  return { reads: () => reads };
}

describe('写回索引：增量而不是全量重建', () => {
  it('一次单行写回只广播一条 update，不会把同文件其它任务报成 delete', async () => {
    const port = new MemoryVaultPort({ [FILE]: buildNote() });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(40);

    const changes: Array<{ entity: string; type: string; id: string }> = [];
    repo.onChange((change) => changes.push(change));
    // 让宿主事件（modify + metadata changed）排完，再看这一轮到底广播了什么
    await repo.updateTask(tasks[0]!.id, { status: 'done' });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(changes).toEqual([
      { entity: 'task', type: 'update', id: tasks[0]!.id },
    ]);
  });

  it('一次写回最多读两次盘：定位一次 + 合并后的重索引一次', async () => {
    const port = new MemoryVaultPort({ [FILE]: buildNote() });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const tasks = await repo.listTasks();

    const counter = countReads(port);
    await repo.updateTask(tasks[3]!.id, { status: 'done' });
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 旧实现是 3 次：定位 1 次 + modify / metadata changed 各重索引 1 次
    expect(counter.reads()).toBe(2);
  });

  it('同一文件的 modify + metadataCache changed 合并成一次重索引', async () => {
    const port = new MemoryVaultPort({ [FILE]: buildNote(8) });
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: NOW });
    await index.build();
    index.watch();

    const counter = countReads(port);
    port.externalEdit(FILE, `${buildNote(8)}- [ ] 外部追加 #Q2\n`);
    await index.idle();

    expect(counter.reads()).toBe(1);
    expect(index.listByPath(FILE)).toHaveLength(9);
  });

  it('外部改动后只报真正变化的任务，其它任务不产生 delete / create', async () => {
    const initial = buildNote(8);
    const port = new MemoryVaultPort({ [FILE]: initial });
    const recorded: Array<{ type: string; taskId: string }> = [];
    // VaultIndex 的 onChange 只能在构造时注入，所以先建索引再订阅事件。
    const index = new VaultIndex({
      port,
      rootFolder: 'Tend',
      now: NOW,
      onChange: (change) => recorded.push(change),
    });
    await index.build();
    const before = index.listByPath(FILE);
    index.watch();

    port.externalEdit(FILE, initial.replace('- [ ] 任务 0 #Q1', '- [ ] 任务 0（改过） #Q1'));
    await index.idle();

    expect(recorded.map((change) => change.type)).toEqual(['update']);
    expect(recorded[0]!.taskId).toBe(before[0]!.id);
    expect(index.listByPath(FILE)).toHaveLength(8);
  });
});

describe('lineAt 批量取行：一次拆行，语义与 lineAt 一致', () => {
  it('LF / CRLF / 末尾无换行 / 空文件都对得上 lineAt', async () => {
    const cases = [
      { content: '- [ ] 甲\n- [ ] 乙\n', lines: 3 },
      { content: '- [ ] 甲\r\n- [ ] 乙\r\n', lines: 3 },
      { content: '- [ ] 甲\n- [ ] 乙', lines: 2 },
      { content: '', lines: 1 },
    ];
    for (const item of cases) {
      const lines = splitContentLines(item.content);
      expect(lines).toHaveLength(item.lines);
      // 与 lineAt 逐行对齐（splitContentLines 去掉了行尾 \r，lineAt 本来就不含）
      const { lineAt } = await import('../src/storage/vaultIndex');
      for (let index = 0; index < lines.length; index++) {
        const expected = lineAt(item.content, index);
        if (expected === null) continue;
        expect(lines[index]).toBe(expected);
      }
    }
  });
});
