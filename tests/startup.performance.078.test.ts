// @vitest-environment jsdom
/**
 * 0.7.8 启动性能与健壮性门禁。
 *
 * 覆盖：
 * 1. 最小化 onload（<= 50ms、零缓存 / 笔记读取 / 写盘、指标不泄露正文）；
 * 2. 温缓存无变更启动（零笔记读取、零缓存写入）；
 * 3. 缓存单条任务损坏 → 整个文件条目失效并回退读 Markdown；
 * 4. 1000 事件风暴（范围外丢弃、事件合批、写盘有界）；
 * 5. 卸载 / 作用域变更取消在途扫描（零泄漏、零陈旧写回）；
 * 6. 配置损坏降级与单文件读取 / 解析失败隔离；
 * 7. 1000 / 5000 便签级内存库的冷 / 温启动与时间片让出；
 * 8. 活动视图优先冷启动（早期快照先可用，写回等待完整扫描）；
 * 9. 首页便签分页与跳转自动展开；
 * 10. 0.7.8 版本与 12 语言更新说明。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Plugin, installDomExtensions, Events } from '../dev/obsidian-shim';
import TendPlugin from '../main';
import type { TendPluginHost } from '../src/host';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { Task } from '../src/model/types';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { VaultIndex } from '../src/storage/vaultIndex';
import {
  INDEX_CACHE_VERSION,
  computeScanScopeKey,
  parseIndexCache,
  serializeIndexCache,
} from '../src/storage/indexCache';
import { mountTendShell, type TendShell } from '../src/shell';
import { clearJumpIntents, requestHomeNoteJump } from '../src/model/jumpIntent';
import { filterHomeNotes } from '../src/model/home';
import {
  RELEASE_NOTES_GROUPS,
  RELEASE_NOTES_ITEM_COUNT,
  getReleaseNotes,
} from '../src/model/releaseNotes';
import type { Language } from '../src/i18n';

installDomExtensions();

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const TODAY = '2026-03-04';
const CACHE = '.config/plugins/tend/index-cache.json';
const MANIFEST = {
  id: 'tend',
  name: 'Tend',
  version: '0.7.9',
  minAppVersion: '1.6.6',
  description: 'Tend startup performance test',
  author: 'Eason Li',
  authorUrl: 'https://github.com/staringiht',
  fundingUrl: '',
  isDesktopOnly: false,
};

const ALL_LANGUAGES: Language[] = [
  'zh',
  'zh-TW',
  'en',
  'tr',
  'de',
  'fr',
  'es',
  'ja',
  'ru',
  'it',
  'pt-BR',
  'ko',
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await delay(2);
  }
}

/** 带读取 / 写盘计数与可注入故障 / 阻塞的测试端口。 */
class InstrumentedPort extends MemoryVaultPort {
  readPaths: string[] = [];
  diskReadPaths: string[] = [];
  diskWritePaths: string[] = [];
  writePaths: string[] = [];
  failRead = new Set<string>();
  failMetadata = new Set<string>();
  gate: ((path: string) => Promise<void> | undefined) | null = null;

  override async read(filePath: string): Promise<string> {
    this.readPaths.push(filePath);
    const blocker = this.gate?.(filePath);
    if (blocker) await blocker;
    if (this.failRead.has(filePath)) throw new Error(`模拟读取失败：${filePath}`);
    return super.read(filePath);
  }

  override getMetadata(filePath: string) {
    if (this.failMetadata.has(filePath)) throw new Error(`模拟解析失败：${filePath}`);
    return super.getMetadata(filePath);
  }

  override async readDisk(filePath: string): Promise<string> {
    this.diskReadPaths.push(filePath);
    return super.readDisk(filePath);
  }

  override async writeDisk(filePath: string, data: string): Promise<void> {
    this.diskWritePaths.push(filePath);
    return super.writeDisk(filePath, data);
  }

  override async write(filePath: string, data: string): Promise<void> {
    this.writePaths.push(filePath);
    return super.write(filePath, data);
  }

  resetCounters(): void {
    this.readPaths = [];
    this.diskReadPaths = [];
    this.diskWritePaths = [];
    this.writePaths = [];
  }
}

type Listener = (...args: unknown[]) => unknown;

/** 假 Obsidian App 的事件源（保留 on/offref/trigger 语义）。 */
class SimpleEvents {
  private readonly handlers = new Map<string, Set<Listener>>();

  on(event: string, callback: Listener): { event: string; callback: Listener } {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)?.add(callback);
    return { event, callback };
  }

  offref(ref: { event: string; callback: Listener }): void {
    this.handlers.get(ref.event)?.delete(ref.callback);
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const callback of [...(this.handlers.get(event) ?? [])]) callback(...args);
  }
}

function fileName(filePath: string): string {
  const parts = filePath.split('/');
  return parts[parts.length - 1] ?? filePath;
}

function extensionOf(filePath: string): string {
  const name = fileName(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

function basenameOf(filePath: string): string {
  const name = fileName(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

interface VaultFileLike {
  path: string;
  name: string;
  basename: string;
  extension: string;
  stat: { mtime: number; ctime: number; size: number };
}

/**
 * 用 InstrumentedPort 驱动真实的 ObsidianVaultPort / TendPlugin。
 * 只实现插件 onload、设置降级与生命周期所需的最小宿主接口。
 */
function createPluginHarness(initialFiles: Record<string, string> = {}): {
  app: unknown;
  port: InstrumentedPort;
  workspace: Events;
} {
  const port = new InstrumentedPort(initialFiles);
  const workspace = new Events();
  const layoutReadyCallbacks: Array<() => void> = [];
  let layoutReady = true;
  Object.assign(workspace, {
    get layoutReady() {
      return layoutReady;
    },
    onLayoutReady(callback: () => void) {
      if (layoutReady) callback();
      else layoutReadyCallbacks.push(callback);
    },
    getLayout() {
      return {
        main: { type: 'split', direction: 'vertical', children: [] },
        left: { type: 'split', direction: 'horizontal', children: [] },
        right: { type: 'split', direction: 'horizontal', children: [] },
        active: null,
      };
    },
    getLeavesOfType() {
      return [];
    },
    iterateAllLeaves() {
      /* 无恢复视图 */
    },
    detachLeavesOfType() {
      /* 无视图 */
    },
    getLeaf() {
      return {
        view: null,
        openedPath: null,
        setViewState: async () => undefined,
        setEphemeralState: () => undefined,
        openFile: async () => undefined,
      };
    },
    revealLeaf: async () => undefined,
    markLayoutReady() {
      layoutReady = true;
      for (const callback of layoutReadyCallbacks.splice(0)) callback();
    },
  });

  const vaultEvents = new SimpleEvents();
  const metaEvents = new SimpleEvents();
  const dirs = new Set(['.config', '.config/plugins', '.config/plugins/tend']);

  const fileObject = (filePath: string): VaultFileLike | null => {
    const info = port.listMarkdownFiles().find((file) => file.path === filePath);
    if (!info) {
      const normalized = filePath.replace(/^\/+|\/+$/g, '');
      if (!port.exists(normalized)) return null;
      const stat = { mtime: 0, ctime: 0, size: 0 };
      return {
        path: normalized,
        name: fileName(normalized),
        basename: basenameOf(normalized),
        extension: extensionOf(normalized),
        stat,
      };
    }
    return {
      path: info.path,
      name: fileName(info.path),
      basename: basenameOf(info.path),
      extension: extensionOf(info.path),
      stat: { mtime: info.mtime, ctime: info.mtime, size: info.size ?? 0 },
    };
  };

  const adapter = {
    exists: async (diskPath: string) => dirs.has(diskPath) || port.exists(diskPath),
    mkdir: async (diskPath: string) => {
      dirs.add(diskPath);
    },
    write: async (diskPath: string, data: string) => port.writeDisk(diskPath, data),
    read: async (diskPath: string) => port.readDisk(diskPath),
    stat: async (diskPath: string) => {
      const stat = await port.statDisk(diskPath);
      return stat ? { ...stat, ctime: stat.mtime, type: 'file' } : null;
    },
    rename: async (from: string, to: string) => {
      await port.writeDisk(to, await port.readDisk(from));
    },
    list: async (folder: string) => {
      const normalized = folder.replace(/^\/+|\/+$/g, '');
      const prefix = `${normalized}/`;
      const files = port.paths().filter((item) => item.startsWith(prefix));
      const folders = new Set<string>();
      for (const file of files) {
        const rest = file.slice(prefix.length);
        const slash = rest.indexOf('/');
        if (slash > 0) folders.add(`${prefix}${rest.slice(0, slash)}`);
      }
      return { files, folders: [...folders] };
    },
  };

  const vault = {
    configDir: '.config',
    adapter,
    on: vaultEvents.on.bind(vaultEvents),
    offref: vaultEvents.offref.bind(vaultEvents),
    trigger: vaultEvents.trigger.bind(vaultEvents),
    getMarkdownFiles: () => port.listMarkdownFiles().map((info) => fileObject(info.path)).filter((file): file is VaultFileLike => file !== null),
    getAbstractFileByPath: (filePath: string) => fileObject(filePath),
    cachedRead: async (file: { path: string }) => port.read(file.path),
    read: async (file: { path: string }) => port.read(file.path),
    create: async (filePath: string, data: string) => {
      await port.write(filePath, data);
      return fileObject(filePath);
    },
    modify: async (file: { path: string }, data: string) => {
      await port.write(file.path, data);
    },
    createFolder: async (folderPath: string) => {
      dirs.add(folderPath);
    },
    delete: async (file: { path: string }) => {
      await port.trash(file.path);
    },
    trash: async (file: { path: string }) => {
      await port.trash(file.path);
    },
  };

  const metadataCache = {
    getFileCache: (file: { path: string }) => port.getMetadata(file.path),
    on: (event: string, callback: Listener) => {
      const ref = metaEvents.on(event, callback);
      if (event === 'resolved') callback();
      return ref;
    },
    offref: metaEvents.offref.bind(metaEvents),
    trigger: metaEvents.trigger.bind(metaEvents),
  };

  port.onFileEvent((event, changedPath, oldPath) => {
    const file = fileObject(changedPath) ?? { path: changedPath };
    vaultEvents.trigger(event, file, oldPath);
  });
  port.onMetadataChange((change) => {
    const file = fileObject(change.path) ?? { path: change.path };
    metaEvents.trigger('changed', file, null, change.metadata);
  });

  const app = {
    workspace,
    vault,
    metadataCache,
    fileManager: {
      processFrontMatter: async (
        file: { path: string },
        mutate: (frontMatter: Record<string, unknown>) => void,
      ) => {
        const current = await port.readFrontMatter(file.path);
        const next = { ...current };
        mutate(next);
        await port.updateFrontMatter(file.path, (frontMatter) => {
          for (const key of Object.keys(frontMatter)) delete frontMatter[key];
          Object.assign(frontMatter, next);
        });
      },
      trashFile: async (file: { path: string }) => {
        await port.trash(file.path);
      },
    },
  };

  return { app, port, workspace };
}

/** 构造 N 篇单任务笔记，用于大库冷 / 温启动基准。 */
function buildManyNotes(count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 0; index < count; index += 1) {
    const id = String(index).padStart(4, '0');
    files[`Tend/notes/note-${id}.md`] = `- [ ] 任务 ${id} #Q${(index % 4) + 1}\n`;
  }
  return files;
}

interface YieldCounter {
  count: number;
  active: boolean;
  restore(): void;
}

/**
 * 统计 yieldToMain() 的 MessageChannel 宏任务让出次数。
 * 只在被测时间窗内计数，避免影响其它调度。
 */
function countMainThreadYields(): YieldCounter {
  let yields = 0;
  let active = false;
  const original = globalThis.MessageChannel;
  const wrapped = function CountingMessageChannel() {
    const channel = new original();
    const originalPost = channel.port2.postMessage.bind(channel.port2);
    const port2 = new Proxy(channel.port2, {
      get(target, prop) {
        if (prop === 'postMessage') {
          return (message: unknown, transfer?: Transferable[]) => {
            if (active) yields += 1;
            if (transfer) return originalPost(message, transfer);
            return originalPost(message);
          };
        }
        const value: unknown = Reflect.get(target, prop);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    Object.defineProperty(channel, 'port2', { value: port2 });
    return channel;
  };
  Object.defineProperty(globalThis, 'MessageChannel', {
    value: wrapped,
    configurable: true,
    writable: true,
  });
  return {
    get count() {
      return yields;
    },
    set active(value: boolean) {
      active = value;
    },
    restore() {
      Object.defineProperty(globalThis, 'MessageChannel', {
        value: original,
        configurable: true,
        writable: true,
      });
    },
  };
}

function noteFile(date: string, start: string, content: string): string {
  return `---\ntend: note\ndate: ${date}\nstart: ${start}\nduration: 30\ncolor: sand\n---\n\n${content}\n`;
}

function createHomeHost(repository: MarkdownTendRepository): TendPluginHost & {
  settings: TendSettings;
} {
  const settings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: '0.7.8',
  };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository,
    getVersion: () => '0.7.8',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

async function flush(times = 6): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
  await delay(0);
}

let activePlugin: TendPlugin | null = null;
let activeShell: TendShell | null = null;
let activeContainer: HTMLElement | null = null;

afterEach(() => {
  clearJumpIntents();
  activeShell?.destroy();
  activeShell = null;
  activeContainer?.remove();
  activeContainer = null;
  activePlugin?.onunload();
  activePlugin = null;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('0.7.8 P0：最小化 onload 与温缓存启动', () => {
  it('onload() <= 50ms，返回前零缓存读、零笔记读、零磁盘写，指标不泄露正文', async () => {
    const secret = 'SECRET_NOTE_CONTENT_SHOULD_NEVER_LEAK_0.7.8';
    const harness = createPluginHarness({
      'Tend/收件箱.md': `- [ ] ${secret} #Q1\n`,
    });
    const plugin = new TendPlugin(harness.app as never, MANIFEST);
    activePlugin = plugin;

    const started = performance.now();
    await plugin.onload();
    const elapsed = performance.now() - started;

    expect(harness.port.readPaths).toEqual([]);
    expect(harness.port.diskReadPaths).toEqual([]);
    expect(harness.port.diskWritePaths).toEqual([]);
    expect(harness.port.writePaths).toEqual([]);
    expect(elapsed).toBeLessThanOrEqual(50);

    const metrics = plugin.getStartupMetrics();
    expect(metrics.onloadMs).toBeGreaterThanOrEqual(0);
    expect(metrics.onloadMs).toBeLessThanOrEqual(50);
    for (const value of Object.values(metrics)) {
      expect(typeof value).toBe('number');
      expect(Number.isFinite(value)).toBe(true);
    }
    const serialized = JSON.stringify(metrics);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('收件箱');
    expect(Object.keys(metrics).sort()).toEqual(
      [
        'cacheHitFiles',
        'cacheWrites',
        'droppedOutOfScopeEvents',
        'firstPaintReadyMs',
        'indexCompleteMs',
        'indexStartMs',
        'layoutReadyMs',
        'onloadMs',
        'parsedFiles',
      ].sort(),
    );

    plugin.onunload();
    activePlugin = null;
    await delay(20);
    expect(harness.port.readPaths).toEqual([]);
    expect(harness.port.diskWritePaths).toEqual([]);
    expect(harness.port.writePaths).toEqual([]);
  });

  it('温缓存签名全部命中：零笔记读取、零缓存写入，cacheHitFiles > 0 且 cacheWrites === 0', async () => {
    const initial = {
      'Tend/a.md': '- [ ] 甲一\n- [ ] 甲二\n',
      'Tend/b.md': '- [ ] 乙一\n',
      'Tend/c.md': '- [ ] 丙一\n',
    };
    const sourcePort = new InstrumentedPort(initial);
    const sourceRepo = new MarkdownTendRepository({
      port: sourcePort,
      now: NOW,
      indexCachePath: CACHE,
    });
    await sourceRepo.initialize();
    await sourceRepo.flushIndexCache();
    const cacheRaw = await sourcePort.readDisk(CACHE);
    sourceRepo.dispose();

    const port = new InstrumentedPort(initial);
    await port.writeDisk(CACHE, cacheRaw);
    port.resetCounters();

    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      indexCachePath: CACHE,
    });
    await repo.initialize();

    const tasks = await repo.listTasks();
    expect(tasks.map((task) => task.title).sort()).toEqual(['丙一', '乙一', '甲一', '甲二'].sort());
    expect(port.readPaths).toEqual([]);
    expect(port.diskWritePaths).toEqual([]);
    const metrics = repo.getStartupMetrics();
    expect(metrics.cacheHitFiles).toBeGreaterThan(0);
    expect(metrics.cacheWrites).toBe(0);
    expect(metrics.parsedFiles).toBe(0);
    repo.dispose();
  });

  it('缓存文件条目内一条任务损坏：整个文件条目作废并回退 Markdown 恢复全部任务', () => {
    const filePath = 'Tend/corrupt.md';
    const content = '- [ ] 好任务一\n- [ ] 坏任务二\n';
    const scopeKey = computeScanScopeKey({ rootFolder: 'Tend', scanInclude: [], scanExclude: [] });
    const port = new InstrumentedPort({ [filePath]: content });
    const info = port.listMarkdownFiles().find((file) => file.path === filePath);
    expect(info).toBeDefined();
    const goodTask: Task = {
      id: `${filePath}#L1`,
      filePath,
      raw: '- [ ] 好任务一',
      line: 0,
      title: '好任务一',
      status: 'open',
      tags: [],
    };
    const raw = JSON.stringify({
      version: INDEX_CACHE_VERSION,
      scanScopeKey: scopeKey,
      files: {
        [filePath]: {
          mtime: info?.mtime ?? 0,
          size: info?.size ?? content.length,
          tasks: [goodTask, { id: 'bad', filePath, raw: 123, line: 'x', status: 'open' }],
        },
      },
    });

    const parsed = parseIndexCache(raw, scopeKey);
    expect(parsed).not.toBeNull();
    expect(parsed?.files[filePath]).toBeUndefined();
    expect(Object.keys(parsed?.files ?? {})).toEqual([]);

    // 即使把这份缓存塞回仓储，也不能保留坏文件的签名 / 单条任务。
    return (async () => {
      await port.writeDisk(CACHE, raw);
      port.resetCounters();
      const repo = new MarkdownTendRepository({
        port,
        now: NOW,
        indexCachePath: CACHE,
      });
      await repo.initialize();
      const tasks = await repo.listTasks();
      expect(tasks.map((task) => task.title).sort()).toEqual(['坏任务二', '好任务一'].sort());
      expect(port.readPaths).toContain(filePath);
      repo.dispose();
    })();
  });
});

describe('0.7.8 P0：事件合批与生命周期取消', () => {
  it('1000 事件风暴：范围外零读取、droppedOutOfScopeEvents > 0、防抖后最多 1–2 次缓存写', async () => {
    const files: Record<string, string> = {
      'Tend/a.md': '- [ ] 甲初始\n',
      'Tend/b.md': '- [ ] 乙初始\n',
      'Other/out-0.md': '- [ ] 范围外零\n',
      'Other/out-1.md': '- [ ] 范围外一\n',
    };
    const port = new InstrumentedPort(files);
    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      indexCachePath: CACHE,
      scanInclude: ['Tend'],
    });
    await repo.initialize();
    await repo.flushIndexCache();
    port.resetCounters();
    const outOfScope = ['Other/out-0.md', 'Other/out-1.md', 'Other/out-2.md'];

    for (let index = 0; index < 1000; index += 1) {
      const kind = index % 10;
      if (kind <= 2) {
        const event = kind === 0 ? 'modify' : kind === 1 ? 'create' : 'delete';
        port.emitFileEvent(event, outOfScope[index % outOfScope.length]);
      } else if (kind === 3) {
        port.emitMetadataChange(outOfScope[index % outOfScope.length]);
      } else if (kind === 4) {
        // rename 的旧路径与新路径都在扫描范围外：必须整条丢弃。
        port.emitFileEvent('rename', `Other/new-${index}.md`, `Other/old-${index}.md`);
      } else if (kind === 5) {
        port.emitFileEvent('modify', `Assets/image-${index}.png`);
      } else if (kind === 6) {
        port.emitMetadataChange(index % 2 === 0 ? 'Tend/a.md' : 'Tend/b.md');
      } else if (kind === 7) {
        port.emitFileEvent('modify', index % 2 === 0 ? 'Tend/a.md' : 'Tend/b.md');
      } else if (kind === 8) {
        port.emitMetadataChange(index % 2 === 0 ? 'Tend/b.md' : 'Tend/a.md');
      } else if (index % 100 === 99) {
        port.externalEdit('Tend/a.md', `- [ ] 甲风暴 ${index}\n`);
      } else {
        port.emitFileEvent('modify', 'Tend/a.md');
      }
    }

    await repo.idle();
    // 事件窗防抖后只应落盘一次（500ms 最长等待覆盖整批，而不是 1000 次写）。
    await delay(2300);
    expect(port.readPaths.filter((filePath) => filePath.startsWith('Other/'))).toEqual([]);
    expect(port.readPaths.filter((filePath) => filePath.endsWith('.png'))).toEqual([]);
    expect(port.diskWritePaths.length).toBeGreaterThanOrEqual(1);
    expect(port.diskWritePaths.length).toBeLessThanOrEqual(2);
    expect(port.diskWritePaths.every((filePath) => filePath === CACHE)).toBe(true);
    expect(repo.getStartupMetrics().droppedOutOfScopeEvents).toBeGreaterThan(0);
    expect(repo.getStartupMetrics().cacheWrites).toBeLessThanOrEqual(2);
    expect(repo.getStartupMetrics().cacheWrites).toBeGreaterThanOrEqual(1);
    const last = (await repo.listTasks()).find((task) => task.filePath === 'Tend/a.md');
    expect(last?.title).toContain('甲风暴');
    repo.dispose();
  });

  it('扫描中 dispose()：旧扫描立即取消，释放阻塞后无读 / 写 / 定时器泄漏', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 80; index += 1) {
      files[`Tend/big/f-${index}.md`] = `- [ ] 大库任务 ${index}\n`;
    }
    const port = new InstrumentedPort(files);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    port.gate = (filePath) => (filePath.startsWith('Tend/big/') ? blocked : undefined);

    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      indexCachePath: CACHE,
    });
    const init = repo.initialize();
    await waitFor(() => port.readPaths.length > 0);
    expect(port.readPaths.length).toBeLessThanOrEqual(12);

    repo.dispose();
    await expect(init).resolves.toBeUndefined();
    expect(port.writePaths).toEqual([]);
    expect(port.diskWritePaths).toEqual([]);

    release();
    await delay(20);
    const readsAfterDispose = port.readPaths.length;
    port.emitFileEvent('modify', 'Tend/big/f-0.md');
    port.emitMetadataChange('Tend/big/f-0.md');
    await delay(250);
    expect(port.readPaths.length).toBe(readsAfterDispose);
    expect(port.writePaths).toEqual([]);
    expect(port.diskWritePaths).toEqual([]);
  });

  it('扫描中变更 rootFolder / 扫描范围：旧代次取消，新结果不被覆盖且无陈旧缓存写', async () => {
    const files: Record<string, string> = {
      'Alt/keep.md': '- [ ] 新范围任务\n',
    };
    for (let index = 0; index < 60; index += 1) {
      files[`Tend/old/f-${index}.md`] = `- [ ] 旧范围任务 ${index}\n`;
    }
    const port = new InstrumentedPort(files);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    port.gate = (filePath) => (filePath.startsWith('Tend/old/') ? blocked : undefined);

    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      indexCachePath: CACHE,
      scanInclude: ['Tend'],
    });
    const oldInit = repo.initialize();
    await waitFor(() => port.readPaths.some((filePath) => filePath.startsWith('Tend/old/')));

    await repo.setScanRules(['Alt'], []);
    await oldInit;
    // 旧扫描被取消后，即便随后释放旧读取，也不能覆盖新范围的结果。
    release();
    await delay(30);
    expect(port.writePaths).toEqual([]);
    expect(port.diskWritePaths).toEqual([]);
    const tasks = await repo.listTasks();
    expect(tasks.map((task) => task.title)).toEqual(['新范围任务']);

    await repo.flushIndexCache();
    const cached = await port.readDisk(CACHE);
    const parsed = parseIndexCache(
      cached,
      computeScanScopeKey({ rootFolder: 'Tend', scanInclude: ['Alt'], scanExclude: [] }),
    );
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed?.files ?? {})).toEqual(['Alt/keep.md']);
    expect(port.writePaths).toEqual([]);
    repo.dispose();
  });
});

describe('0.7.8 P0：故障隔离', () => {
  it.each([
    ['loadData 抛错', () => Promise.reject(new Error('data.json 损坏'))],
    ['loadData 返回非法结构（数组）', () => Promise.resolve(['not', 'an', 'object'])],
    ['loadData 返回非法结构（字符串）', () => Promise.resolve('corrupt')],
  ])('配置损坏：%s → onload 不抛错、进入降级、saveSettings / saveData 不覆盖 data.json、循环写回不运行', async (_label, corrupted) => {
    const rule = `---
tend: recurrence
title: 每日站会
rule: every day
status: active
nextDue: ${TODAY}
estimate: 15
created: 2026-03-01T00:00:00.000Z
updated: 2026-03-01T00:00:00.000Z
---
每日站会
`;
    const harness = createPluginHarness({ 'Tend/循环/每日站会.md': rule });
    const plugin = new TendPlugin(harness.app as never, MANIFEST);
    activePlugin = plugin;
    vi.spyOn(plugin, 'loadData').mockImplementation(corrupted);
    const saveDataSpy = vi.spyOn(Plugin.prototype, 'saveData');

    await expect(plugin.onload()).resolves.toBeUndefined();
    expect(plugin.configDegraded).toBe(true);
    expect(plugin.getVersion()).toBe('0.7.9');

    await plugin.saveSettings();
    await plugin.saveData({ ...createDefaultSettings(), nickname: '不应写入' });
    await plugin.generateRecurrenceInstances();
    await delay(40);

    expect(saveDataSpy).not.toHaveBeenCalled();
    expect(harness.port.writePaths).toEqual([]);
    expect(harness.port.diskWritePaths).toEqual([]);
    expect(harness.port.readPaths).toEqual([]);

    plugin.onunload();
    activePlugin = null;
  });

  it('单文件读取 / 解析失败：扫描隔离坏文件、其它文件可读，scanComplete 保持 false 阻止写回', async () => {
    const files: Record<string, string> = {
      'Tend/good.md': '- [ ] 正常任务\n',
      'Tend/bad.md': '- [ ] 坏文件任务\n',
    };
    const modes: Array<'read' | 'parse'> = ['read', 'parse'];

    for (const mode of modes) {
      const port = new InstrumentedPort(files);
      if (mode === 'read') {
        port.failRead.add('Tend/bad.md');
        port.diskReadFails.add('Tend/bad.md');
      } else {
        port.failMetadata.add('Tend/bad.md');
      }
      const repo = new MarkdownTendRepository({ port, now: NOW });
      await repo.initialize();

      const tasks = await repo.listTasks();
      expect(tasks.map((task) => task.title)).toEqual(['正常任务']);
      const good = tasks[0];
      const writesBefore = port.writeCount;
      let settled = false;
      let rejected = false;
      const update = repo
        .updateTask(good.id, { status: 'done' }, good.raw)
        .then(
          () => {
            settled = true;
          },
          () => {
            rejected = true;
          },
        );

      await delay(30);
      expect(settled).toBe(false);
      expect(port.writeCount).toBe(writesBefore);
      expect(port.writePaths).toEqual([]);

      repo.dispose();
      await update;
      expect(rejected || !settled).toBe(true);
      expect(port.writePaths).toEqual([]);
    }
  });
});

describe('0.7.8 P1：1000 / 5000 笔记冷 / 温启动与时间片让出', () => {
  it.each([1000, 5000])('%i 篇笔记：冷扫描分片让出、温缓存零读零写并输出耗时日志', async (count) => {
    const files = buildManyNotes(count);
    const coldPort = new InstrumentedPort(files);
    const coldRepo = new MarkdownTendRepository({
      port: coldPort,
      now: NOW,
      indexCachePath: CACHE,
    });
    let earlyAvailableMs = -1;
    let earlyTaskCount = 0;
    const coldStarted = performance.now();
    coldRepo.onChange(() => {
      if (earlyAvailableMs >= 0) return;
      const snapshot = coldRepo.peekTasks();
      if (snapshot && snapshot.length > 0) {
        earlyAvailableMs = performance.now() - coldStarted;
        earlyTaskCount = snapshot.length;
      }
    });

    const yieldCounter = countMainThreadYields();
    yieldCounter.active = true;
    try {
      await coldRepo.initialize();
    } finally {
      yieldCounter.active = false;
    }
    const coldMs = performance.now() - coldStarted;
    const coldYields = yieldCounter.count;
    yieldCounter.restore();
    await coldRepo.flushIndexCache();

    const coldTasks = await coldRepo.listTasks();
    expect(coldTasks).toHaveLength(count);
    expect(coldYields).toBeGreaterThan(1);
    expect(earlyAvailableMs).toBeGreaterThanOrEqual(0);
    expect(earlyAvailableMs).toBeLessThanOrEqual(coldMs);
    expect(earlyTaskCount).toBeGreaterThan(0);
    expect(earlyTaskCount).toBeLessThan(count);

    const cacheRaw = await coldPort.readDisk(CACHE);
    coldRepo.dispose();

    const warmPort = new InstrumentedPort(files);
    await warmPort.writeDisk(CACHE, cacheRaw);
    warmPort.resetCounters();
    const warmRepo = new MarkdownTendRepository({
      port: warmPort,
      now: NOW,
      indexCachePath: CACHE,
    });
    const warmStarted = performance.now();
    await warmRepo.initialize();
    const warmMs = performance.now() - warmStarted;
    const warmTasks = await warmRepo.listTasks();
    const warmMetrics = warmRepo.getStartupMetrics();

    expect(warmTasks).toHaveLength(count);
    expect(warmPort.readPaths).toEqual([]);
    expect(warmPort.diskWritePaths).toEqual([]);
    expect(warmMetrics.cacheHitFiles).toBeGreaterThan(0);
    expect(warmMetrics.cacheWrites).toBe(0);
    expect(warmMetrics.parsedFiles).toBe(0);

    console.log(
      `[0.7.8 perf] ${count} notes: cold=${coldMs.toFixed(1)}ms ` +
        `warm=${warmMs.toFixed(1)}ms early=${earlyAvailableMs.toFixed(1)}ms ` +
        `(earlyTasks=${earlyTaskCount}) coldYields=${coldYields}`,
    );
    warmRepo.dispose();
  }, 40000);
});

describe('0.7.8 P1：活动视图优先冷启动', () => {
  it('优先路径任务先于全库扫描可用，写回等待完整扫描（scanComplete 仍为 false）', async () => {
    const priorityPath = `Tend/任务/${TODAY}.md`;
    const files: Record<string, string> = {
      [priorityPath]: '- [ ] 优先任务\n',
    };
    for (let index = 0; index < 80; index += 1) {
      files[`Tend/bg/bg-${index}.md`] = `- [ ] 背景任务 ${index}\n`;
    }
    const port = new InstrumentedPort(files);
    let release!: () => void;
    const backgroundGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    port.gate = (filePath) => (filePath.startsWith('Tend/bg/') ? backgroundGate : undefined);

    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      priorityPaths: [priorityPath],
    });
    let earlyResolved = false;
    const earlyReady = new Promise<void>((resolve) => {
      repo.onChange(() => {
        if (earlyResolved) return;
        const snapshot = repo.peekTasks();
        if (snapshot?.some((task) => task.title === '优先任务')) {
          earlyResolved = true;
          resolve();
        }
      });
    });

    const init = repo.initialize();
    await earlyReady;
    // 全库扫描仍被背景文件阻塞：优先任务已可展示，且 scanComplete 仍为 false。
    const earlyTasks = await repo.listTasks();
    expect(earlyTasks.map((task) => task.title)).toEqual(['优先任务']);
    const priorityTask = earlyTasks[0];

    let scanSettled = false;
    void repo.whenTaskScanSettled?.().then(() => {
      scanSettled = true;
    });
    let updateSettled = false;
    const update = repo
      .updateTask(priorityTask.id, { status: 'done' }, priorityTask.raw)
      .then(() => {
        updateSettled = true;
      });
    await delay(30);
    expect(scanSettled).toBe(false);
    expect(updateSettled).toBe(false);
    expect(port.writePaths).toEqual([]);
    expect(port.peek(priorityPath)).toBe('- [ ] 优先任务\n');

    release();
    await init;
    await update;
    expect(scanSettled).toBe(true);
    expect(updateSettled).toBe(true);
    expect(port.peek(priorityPath)).toContain('- [x] 优先任务');
    expect((await repo.listTasks()).length).toBe(81);
    repo.dispose();
  });

  it('VaultIndex onEarlySnapshot 仅发布只读早期快照，build() 仍返回完整结果', async () => {
    const files: Record<string, string> = {
      'Tend/priority.md': '- [ ] 早期任务\n- [ ] 早期任务二\n',
      'Tend/z-1.md': '- [ ] 背景一\n',
      'Tend/z-2.md': '- [ ] 背景二\n',
    };
    const port = new InstrumentedPort(files);
    let earlySnapshotCalls = 0;
    let earlyTaskCount = 0;
    const index = new VaultIndex({
      port,
      rootFolder: 'Tend',
      now: NOW,
      priorityPaths: ['Tend/priority.md'],
      onEarlySnapshot: () => {
        earlySnapshotCalls += 1;
        earlyTaskCount = index.peekTasks()?.length ?? 0;
      },
    });
    const complete = await index.build();
    expect(complete).toBe(true);
    expect(earlySnapshotCalls).toBeGreaterThan(0);
    expect(earlyTaskCount).toBe(2);
    expect(index.list()).toHaveLength(4);
  });
});

describe('0.7.8 P1：首页便签分页与跳转展开', () => {
  it('130 条便签首屏只渲染 50 条，滚动到底追加到 100，跳转到 >100 的便签自动展开并选中', async () => {
    const files: Record<string, string> = {
      'Tend/收件箱.md': '- [ ] 首页任务\n',
    };
    for (let index = 0; index < 130; index += 1) {
      const minutes = index * 5;
      const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
      const minute = String(minutes % 60).padStart(2, '0');
      files[`Tend/便签/2026-03-04-${String(index).padStart(3, '0')}.md`] = noteFile(
        TODAY,
        `${hour}:${minute}`,
        `便签 ${index}\n正文 ${index}`,
      );
    }
    const port = new MemoryVaultPort(files);
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const sortedNotes = filterHomeNotes(await repo.listNotes(), TODAY);
    expect(sortedNotes).toHaveLength(130);
    const target = sortedNotes[120];
    expect(target).toBeDefined();

    const mountHome = async (): Promise<HTMLElement> => {
      activeContainer = createDiv();
      document.body.appendChild(activeContainer);
      activeShell = mountTendShell({
        container: activeContainer,
        host: createHomeHost(repo),
        doc: document,
        initialView: 'home',
        now: NOW,
      });
      await flush();
      return activeShell.root;
    };

    let root = await mountHome();
    let items = [...root.querySelectorAll<HTMLElement>('.tend-note-item')];
    expect(items).toHaveLength(50);
    expect(root.querySelectorAll('.tend-note-item').length).toBeLessThan(130);

    const list = root.querySelector<HTMLElement>('.tend-notes-list');
    expect(list).not.toBeNull();
    if (!list) throw new Error('missing notes list');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 4000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 3500,
    });
    list.dispatchEvent(new Event('scroll'));
    items = [...root.querySelectorAll<HTMLElement>('.tend-note-item')];
    expect(items).toHaveLength(100);

    // 重新挂壳并消费一次性跳转意图：index 120 超过当前分页上限，必须自动展开并高亮。
    activeShell?.destroy();
    activeShell = null;
    activeContainer?.remove();
    activeContainer = null;
    requestHomeNoteJump(target.id);
    root = await mountHome();

    const selected = root.querySelector<HTMLElement>(
      `.tend-note-item[data-tend-note-id="${target.id}"]`,
    );
    expect(selected).not.toBeNull();
    expect(selected?.classList.contains('is-selected')).toBe(true);
    expect(root.querySelectorAll('.tend-note-item').length).toBeGreaterThan(100);
    const sticky = root.querySelector<HTMLElement>(
      `.tend-sticky[data-tend-note="${target.id}"]`,
    );
    expect(sticky?.classList.contains('is-selected')).toBe(true);

    repo.dispose();
  });
});

describe('0.7.8 版本与 12 语言更新说明', () => {
  const rootDir = process.cwd();

  function readJson(fileName: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(path.join(rootDir, fileName), 'utf8')) as Record<
      string,
      unknown
    >;
  }

  it('manifest / package / lock / versions 与 12 语种 releaseNotes 全部为 0.8.0', () => {
    const manifest = readJson('manifest.json');
    const pkg = readJson('package.json');
    const lock = readJson('package-lock.json') as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    const versions = readJson('versions.json');

    expect(manifest.version).toBe('0.8.0');
    expect(manifest.minAppVersion).toBe('1.6.6');
    expect(manifest.author).toBe('Eason Li');
    expect(manifest.authorUrl).toBe('https://github.com/staringiht');
    expect(manifest.isDesktopOnly).toBe(false);
    expect(pkg.version).toBe('0.8.0');
    expect(lock.version).toBe('0.8.0');
    expect(lock.packages?.['']?.version).toBe('0.8.0');
    expect(versions['0.7.7']).toBe('1.6.6');
    expect(versions['0.7.8']).toBe('1.6.6');
    expect(versions['0.7.9']).toBe('1.6.6');
    expect(versions['0.8.0']).toBe('1.6.6');

    expect(RELEASE_NOTES_GROUPS[0]).toEqual({ version: '0.8.0', count: 6 });
    expect(RELEASE_NOTES_GROUPS[1]).toEqual({ version: '0.7.9', count: 2 });
    expect(RELEASE_NOTES_GROUPS[2]).toEqual({ version: '0.7.8', count: 3 });
    expect(RELEASE_NOTES_GROUPS.map((group) => group.version)).toEqual([
      '0.8.0',
      '0.7.9',
      '0.7.8',
      '0.7.7',
      '0.7.6',
      '0.7.5',
      '0.7.4',
      '0.7.3',
      '0.7.2',
      '0.7.1',
      '0.6.13',
      '0.6.12',
      '0.6.8–0.6.10',
      '0.6.7',
      '0.6.4–0.6.6',
      '0.6.0–0.6.2',
      '0.5.0',
    ]);
    expect(RELEASE_NOTES_ITEM_COUNT).toBe(46);

    for (const lang of ALL_LANGUAGES) {
      const latest = getReleaseNotes(lang)[0];
      expect(latest.version, lang).toBe('0.8.0');
      expect(latest.items, lang).toHaveLength(6);
      for (const item of latest.items) {
        expect(item.trim(), lang).not.toBe('');
        expect(item, lang).not.toMatch(/[\r\n]/);
      }
      if (lang === 'en') expect(latest.items.join(' ').toLowerCase()).toContain('focus');
      if (lang === 'zh') expect(latest.items.join(' ')).toContain('今日焦点');
    }
  });

  it('serializeIndexCache 与 parseIndexCache 结构往返稳定', () => {
    const scopeKey = computeScanScopeKey({
      rootFolder: 'Tend',
      scanInclude: [],
      scanExclude: [],
    });
    const serialized = serializeIndexCache({
      version: INDEX_CACHE_VERSION,
      scanScopeKey: scopeKey,
      files: {
        'Tend/x.md': {
          mtime: 1,
          size: 10,
          tasks: [
            {
              id: 'Tend/x.md#L1',
              filePath: 'Tend/x.md',
              raw: '- [ ] x',
              line: 0,
              title: 'x',
              status: 'open',
              tags: [],
            },
          ],
        },
      },
    });
    const parsed = parseIndexCache(serialized, scopeKey);
    expect(parsed?.files['Tend/x.md']?.tasks).toHaveLength(1);
  });
});
