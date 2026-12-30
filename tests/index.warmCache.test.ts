/**
 * 冷启动温缓存（index-cache.json）：水合、未变文件复用、变更对账、
 * 写回安全拦截、损坏 / 缺失降级，以及不写入 data.json。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { ObsidianVaultPort } from '../src/storage/vaultPort';
import {
  INDEX_CACHE_VERSION,
  computeScanScopeKey,
  parseIndexCache,
} from '../src/storage/indexCache';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const CACHE = '.config/plugins/tend/index-cache.json';
const A = 'Tend/a.md';
const B = 'Tend/b.md';
const C = 'Tend/c.md';
const D = 'Tend/d.md';

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

class TrackPort extends MemoryVaultPort {
  readCounts = new Map<string, number>();
  writePaths: string[] = [];
  diskWrites: string[] = [];
  blockedReads: { promise: Promise<void> } | null = null;

  override async read(path: string): Promise<string> {
    this.readCounts.set(path, (this.readCounts.get(path) ?? 0) + 1);
    if (this.blockedReads) await this.blockedReads.promise;
    return super.read(path);
  }

  override async write(path: string, data: string): Promise<void> {
    this.writePaths.push(path);
    return super.write(path, data);
  }

  override async writeDisk(path: string, data: string): Promise<void> {
    this.diskWrites.push(path);
    return super.writeDisk(path, data);
  }

  resetCounts(): void {
    this.readCounts.clear();
    this.writePaths = [];
    this.diskWrites = [];
  }

  totalReads(): number {
    let total = 0;
    for (const count of this.readCounts.values()) total += count;
    return total;
  }
}

const INITIAL: Record<string, string> = {
  [A]: '- [ ] 甲一\n- [ ] 甲二\n',
  [B]: '- [ ] 乙一\n',
  [C]: '- [ ] 丙一\n',
};

async function createWarmCache(
  files: Record<string, string> = INITIAL,
  extra: { rootFolder?: string; scanInclude?: string[]; scanExclude?: string[] } = {},
): Promise<string> {
  const port = new TrackPort(files);
  const repo = new MarkdownTendRepository({
    port,
    now: NOW,
    indexCachePath: CACHE,
    rootFolder: extra.rootFolder,
    scanInclude: extra.scanInclude,
    scanExclude: extra.scanExclude,
  });
  await repo.initialize();
  await repo.flushIndexCache();
  const raw = await port.readDisk(CACHE);
  repo.dispose();
  return raw;
}

function titles(tasks: Array<{ title: string }>): string[] {
  return tasks.map((task) => task.title).sort();
}

describe('温缓存：冷启动水合与增量对账', () => {
  it('冷启动立刻从 index-cache.json 水合 peekTasks，并发出变更通知', async () => {
    const cacheRaw = await createWarmCache();
    const port = new TrackPort(INITIAL);
    await port.writeDisk(CACHE, cacheRaw);
    let releaseReads!: () => void;
    port.blockedReads = { promise: new Promise<void>((resolve) => { releaseReads = resolve; }) };

    const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
    const changes: string[] = [];
    repo.onChange((change) => changes.push(`${change.entity}:${change.type}`));
    const init = repo.initialize();
    await Promise.resolve();
    await Promise.resolve();

    // 真实扫描还卡在读取阶段，但 peekTasks 已经能同步给出缓存快照。
    expect(repo.hasTaskSnapshot()).toBe(true);
    expect(titles(repo.peekTasks() ?? [])).toEqual(['丙一', '乙一', '甲一', '甲二'].sort());
    expect(changes.some((change) => change.startsWith('task:'))).toBe(true);

    releaseReads();
    await init;
    expect(titles(await repo.listTasks())).toEqual(['丙一', '乙一', '甲一', '甲二'].sort());
    // 未变更文件的 (mtime, size) 与缓存一致：后台校验没有重新读取任何任务文件。
    expect(port.totalReads()).toBe(0);
  });

  it('后台校验复用未变文件，重读修改 / 新增文件并移除已删除文件', async () => {
    const cacheRaw = await createWarmCache();
    const port = new TrackPort(INITIAL);
    await port.writeDisk(CACHE, cacheRaw);
    // 在仓储构造前改变磁盘状态（不触发事件，模拟跨会话文件变化）。
    port.seed(B, '- [ ] 乙已改\n- [ ] 乙新增\n');
    port.seed(D, '- [ ] 丁新增\n');
    await port.trash(C);

    const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
    const init = repo.initialize();
    await Promise.resolve();
    await Promise.resolve();
    // 水合先给出旧快照（包含随后会被移除的 C）。
    expect(titles(repo.peekTasks() ?? [])).toContain('丙一');

    await init;
    expect(titles(await repo.listTasks())).toEqual(
      ['甲一', '甲二', '乙已改', '乙新增', '丁新增'].sort(),
    );
    expect(port.readCounts.get(B)).toBe(1);
    expect(port.readCounts.get(D)).toBe(1);
    expect(port.readCounts.get(A)).toBeUndefined();
    expect(port.readCounts.get(C)).toBeUndefined();

    // 完整 build 之后缓存（经防抖）被更新为最新文件集合。
    await repo.flushIndexCache();
    const persisted = await port.readDisk(CACHE);
    const parsed = parseIndexCache(
      persisted,
      computeScanScopeKey({ rootFolder: 'Tend', scanInclude: [], scanExclude: [] }),
    );
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!.files).sort()).toEqual([A, B, D].sort());
  });

  it('扫描规则变化导致 scanScopeKey 不匹配时不水合旧缓存', async () => {
    const cacheRaw = await createWarmCache();
    const port = new TrackPort(INITIAL);
    await port.writeDisk(CACHE, cacheRaw);
    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      indexCachePath: CACHE,
      scanInclude: [A],
    });
    const init = repo.initialize();
    await Promise.resolve();
    await Promise.resolve();
    // 指纹不匹配：不水合旧快照。
    expect(repo.peekTasks()).toBeNull();
    await init;
    expect(titles(await repo.listTasks())).toEqual(['甲一', '甲二']);
  });
});

describe('温缓存写回安全', () => {
  it('温缓存水合后 whenTaskScanSettled 与写回仍等待真实完整扫描', async () => {
    const cacheRaw = await createWarmCache();
    const port = new TrackPort(INITIAL);
    await port.writeDisk(CACHE, cacheRaw);
    // 让一个文件发生变化，后台校验必须真的读盘；借此把真实完整扫描卡在读取阶段。
    port.seed(B, '- [ ] 乙待校验\n');
    let releaseReads!: () => void;
    port.blockedReads = { promise: new Promise<void>((resolve) => { releaseReads = resolve; }) };

    const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
    const init = repo.initialize();
    await Promise.resolve();
    await Promise.resolve();
    const cachedTask = repo.peekTasks()?.find((task) => task.title === '甲一');
    expect(cachedTask).toBeDefined();

    let scanSettled = false;
    const settled = repo.whenTaskScanSettled().then(() => { scanSettled = true; });
    let updated = false;
    const update = repo
      .updateTask(cachedTask!.id, { status: 'done' }, cachedTask!.raw)
      .then(() => { updated = true; });

    await delay(20);
    expect(scanSettled).toBe(false);
    expect(updated).toBe(false);
    // 真实扫描还没完成，任务文件一个字节都不能改。
    expect(port.writePaths).toEqual([]);
    expect(port.peek(A)).toBe(INITIAL[A]);

    releaseReads();
    await init;
    await settled;
    await update;
    expect(scanSettled).toBe(true);
    expect(updated).toBe(true);
    expect(port.peek(A)).toContain('- [x] 甲一');
  });
});

describe('温缓存降级与持久化', () => {
  it('缺失或损坏的缓存安静回退到真实扫描，不影响任务加载', async () => {
    for (const raw of [null, '{bad json', JSON.stringify({ version: 999 }), '[]']) {
      const port = new TrackPort(INITIAL);
      if (raw !== null) await port.writeDisk(CACHE, raw);
      const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
      expect(repo.peekTasks()).toBeNull();
      await expect(repo.initialize()).resolves.toBeUndefined();
      expect(titles(await repo.listTasks())).toEqual(['丙一', '乙一', '甲一', '甲二'].sort());
      repo.dispose();
    }
  });

  it('缓存只通过 writeDisk 写 index-cache.json，不碰 data.json 或笔记写入通道', async () => {
    const port = new TrackPort(INITIAL);
    const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
    await repo.initialize();
    await repo.flushIndexCache();

    expect(port.writePaths).toEqual([]);
    expect(port.diskWrites.length).toBeGreaterThan(0);
    expect(port.diskWrites.every((path) => path === CACHE)).toBe(true);
    expect(port.diskWrites.some((path) => path.endsWith('data.json'))).toBe(false);
    const raw = await port.readDisk(CACHE);
    expect(raw).not.toContain('scanInclude');
    const parsed = JSON.parse(raw) as { version: number };
    expect(parsed.version).toBe(INDEX_CACHE_VERSION);
    repo.dispose();
  });

  it('增量更新后缓存自动更新，dispose 后仍保留最新结果', async () => {
    const port = new TrackPort(INITIAL);
    const repo = new MarkdownTendRepository({ port, now: NOW, indexCachePath: CACHE });
    await repo.initialize();

    port.externalEdit(A, '- [ ] 甲改后\n');
    await repo.idle();
    await repo.initialize();
    await repo.flushIndexCache();
    const raw = await port.readDisk(CACHE);
    expect(raw).toContain('甲改后');
    expect(raw).not.toContain('甲一');

    repo.dispose();
    await delay(5);
    const afterDispose = await port.readDisk(CACHE);
    expect(afterDispose).toContain('甲改后');
  });

  it('ObsidianVaultPort.writeDisk 走 adapter.write，并确保父目录存在', async () => {
    const calls: string[] = [];
    const dirs = new Set<string>(['.config', '.config/plugins', '.config/plugins/tend']);
    const app = {
      metadataCache: {
        on: () => ({ event: 'resolved', callback: () => {} }),
        offref: () => {},
      },
      vault: {
        adapter: {
          exists: async (path: string) => dirs.has(path),
          mkdir: async (path: string) => {
            calls.push(`mkdir:${path}`);
            dirs.add(path);
          },
          write: async (path: string, data: string) => {
            calls.push(`write:${path}:${data}`);
          },
        },
      },
    };
    const port = new ObsidianVaultPort(app as never);
    await port.writeDisk(CACHE, '{"ok":true}');
    port.dispose();
    expect(calls).toEqual([`write:${CACHE}:{"ok":true}`]);

    // 父目录缺失时会逐级补建再写。
    calls.length = 0;
    dirs.clear();
    await port.writeDisk(CACHE, '{}');
    expect(calls).toEqual([
      'mkdir:.config',
      'mkdir:.config/plugins',
      'mkdir:.config/plugins/tend',
      `write:${CACHE}:{}`,
    ]);
  });
});
