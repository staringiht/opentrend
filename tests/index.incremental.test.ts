/**
 * 增量重建 + 原子替换 + metadata resolved 不重复全量扫描。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { VaultIndex } from '../src/storage/vaultIndex';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);

class GatedPort extends MemoryVaultPort {
  readCounts = new Map<string, number>();
  gates = new Map<string, Promise<void>>();

  override async read(path: string): Promise<string> {
    this.readCounts.set(path, (this.readCounts.get(path) ?? 0) + 1);
    const gate = this.gates.get(path);
    if (gate) await gate;
    return super.read(path);
  }

  resetCounts(): void {
    this.readCounts.clear();
  }

  totalReads(): number {
    let total = 0;
    for (const count of this.readCounts.values()) total += count;
    return total;
  }
}

class ResolvedPort extends GatedPort {
  private resolved = false;
  private readonly listeners = new Set<() => void>();

  metadataSettled(): boolean {
    return this.resolved;
  }

  onMetadataResolved(listener: () => void): () => void {
    if (this.resolved) {
      listener();
      return () => {};
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  resolveMetadata(): void {
    if (this.resolved) return;
    this.resolved = true;
    for (const listener of [...this.listeners]) listener();
  }
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe('增量构建：原子替换与复用', () => {
  it('build 期间 list() / peekTasks() 始终看到完整快照，不会闪成 0', async () => {
    const port = new GatedPort({
      'Tend/a.md': '- [ ] 旧一\n- [ ] 旧二\n',
      'Tend/b.md': '- [ ] 乙\n',
    });
    const index = new VaultIndex({ port, rootFolder: 'Tend' });
    await index.build();
    expect(index.list()).toHaveLength(3);

    port.seed('Tend/a.md', '- [ ] 新一\n- [ ] 新二\n- [ ] 新三\n');
    let release!: () => void;
    port.gates.set('Tend/a.md', new Promise<void>((resolve) => { release = resolve; }));
    const rebuilding = index.build();
    await delay(10);

    // 重建尚未完成：仍看到完整的旧快照，而不是空数组。
    expect(index.list()).toHaveLength(3);
    expect(index.peekTasks()?.map((task) => task.title)).toContain('旧一');

    release();
    expect(await rebuilding).toBe(true);
    expect(index.list()).toHaveLength(4);
    expect(index.peekTasks()?.map((task) => task.title)).toContain('新三');
  });

  it('仓库 peekTasks / listTasks 在重建中不闪空', async () => {
    const port = new GatedPort({ 'Tend/a.md': '- [ ] 旧一\n- [ ] 旧二\n' });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    expect(repo.peekTasks()).toHaveLength(2);

    port.seed('Tend/a.md', '- [ ] 新一\n- [ ] 新二\n- [ ] 新三\n');
    let release!: () => void;
    port.gates.set('Tend/a.md', new Promise<void>((resolve) => { release = resolve; }));
    const rebuilding = repo.rebuild();
    await delay(10);

    expect(repo.peekTasks()).toHaveLength(2);
    const listPromise = repo.listTasks();
    const race = await Promise.race([
      listPromise.then(() => 'resolved'),
      delay(10).then(() => 'pending'),
    ]);
    expect(race).toBe('pending');

    release();
    await rebuilding;
    expect(await listPromise).toHaveLength(3);
  });

  it('后续 rebuild 复用未变化文件，只重读改动的文件', async () => {
    const port = new GatedPort({
      'Tend/a.md': '- [ ] 甲\n',
      'Tend/b.md': '- [ ] 乙旧\n',
      'Tend/c.md': '- [ ] 丙\n',
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    expect(port.totalReads()).toBe(3);

    port.resetCounts();
    port.seed('Tend/b.md', '- [ ] 乙新\n- [ ] 乙二\n');
    await repo.rebuild();

    expect(port.readCounts.get('Tend/b.md')).toBe(1);
    expect(port.readCounts.get('Tend/a.md')).toBeUndefined();
    expect(port.readCounts.get('Tend/c.md')).toBeUndefined();
    expect((await repo.listTasks()).map((task) => task.title).sort()).toEqual(
      ['乙二', '乙新', '甲', '丙'].sort(),
    );
  });

  it('扫描规则变化时丢弃被排除文件签名，重新纳入的文件会被扫描', async () => {
    const port = new GatedPort({
      'Tend/a.md': '- [ ] 甲\n',
      'Tend/b.md': '- [ ] 乙\n',
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();

    await repo.setScanRules(['Tend/a.md'], []);
    expect((await repo.listTasks()).map((task) => task.title)).toEqual(['甲']);

    port.resetCounts();
    await repo.setScanRules(['Tend/a.md', 'Tend/b.md'], []);
    expect((await repo.listTasks()).map((task) => task.title).sort()).toEqual(['乙', '甲'].sort());
    expect(port.readCounts.get('Tend/b.md')).toBe(1);
    expect(port.readCounts.get('Tend/a.md')).toBeUndefined();
  });
});

describe('metadata resolved：清单未变时跳过重复全量重建', () => {
  it('初始完整扫描后 resolved 到达且文件未变：零次重读', async () => {
    const port = new ResolvedPort({
      'Tend/a.md': '- [ ] 甲\n',
      'Tend/b.md': '- [ ] 乙\n',
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.resetCounts();

    port.resolveMetadata();
    await repo.whenTaskScanSettled();
    await delay(10);

    expect(port.totalReads()).toBe(0);
    expect((await repo.listTasks()).map((task) => task.title).sort()).toEqual(['乙', '甲'].sort());
  });

  it('resolved 到达时发现新文件：增量重建只读新文件', async () => {
    const port = new ResolvedPort({ 'Tend/a.md': '- [ ] 甲\n' });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.seed('Tend/b.md', '- [ ] 乙\n');
    port.resetCounts();

    port.resolveMetadata();
    await repo.whenTaskScanSettled();

    expect(port.readCounts.get('Tend/b.md')).toBe(1);
    expect(port.readCounts.get('Tend/a.md')).toBeUndefined();
    expect((await repo.listTasks()).map((task) => task.title).sort()).toEqual(['乙', '甲'].sort());
  });
});
