// @vitest-environment jsdom
/**
 * 0.8.0 Open Speed P0/P1 回归：
 * - 任务表行 DOM 精简（隐藏列不建 DOM，默认行节点数 <= 35）；
 * - 首屏分片渲染：同步首片 + setTimeout(0) 补齐，重绘 / 销毁可取消；
 * - 标签页关闭后脱离壳缓存：同键复用根 DOM，键变化 / onunload 彻底销毁；
 * - 存储冷/温启动：metadataCache 已 resolved 且快照非空时跳过多余目录直列，
 *   未 resolved / 空快照 / 未实现 isMetadataResolved 时保留兜底。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { VaultIndex } from '../src/storage/vaultIndex';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { buildPreviewFiles } from '../dev/previewVault';
import TendPlugin from '../main';

installDomExtensions();

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 逾期任务 #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 90m 📝「先写三条主线」 📄 [[Tend/笔记/说明]]
- [ ] 今日到期任务 #Q2 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-15 ⏱ 120m
- [ ] 今日计划任务 #Q3 ⏳ 2026-12-15
- [ ] 无日期任务 #Q4
- [ ] 未分类任务
- [x] 已完成任务 #Q2 #项目/发布计划 ✅ 2026-12-14 📅 2026-12-14
`;

const PROJECT_MD = `---
tend: project
name: 发布计划
tag: 发布计划
status: active
---
发布计划
`;

function taskLines(count: number): string {
  const lines = ['# 收件箱', ''];
  for (let index = 0; index < count; index += 1) {
    lines.push(`- [ ] 任务 ${String(index).padStart(4, '0')} #Q1`);
  }
  return `${lines.join('\n')}\n`;
}

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  return {
    settings,
    repository: null as never,
    getVersion: () => '0.8.0',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    listMarkdownFiles: () => [],
    subscribe() {
      return () => {};
    },
  };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let repo: MarkdownTendRepository | null = null;
let plugin: TendPlugin | null = null;

async function mountTableSync(
  countOrTasks: number | string,
): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const content = typeof countOrTasks === 'number' ? taskLines(countOrTasks) : countOrTasks;
  const port = new MemoryVaultPort({
    [INBOX]: content,
    'Tend/项目/发布计划.md': PROJECT_MD,
    'Tend/笔记/说明.md': '# 说明\n',
  });
  const instance = new MarkdownTendRepository({ port, now: () => NOW });
  await instance.initialize();
  repo = instance;
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host: { ...createHost(), repository: instance },
    doc: document,
    now: () => NOW,
    initialView: 'table',
    attention: false,
  });
  return { root: shell.root, repo: instance, port };
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
    (row) => row.querySelector('.t-title')?.textContent === title,
  )!;
}

async function flushRounds(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  repo?.dispose();
  repo = null;
  plugin?.onunload();
  plugin = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('0.8.0 P0 任务表行 DOM 精简与隐藏列跳过', () => {
  it('默认 12 列每行节点数显著低于 61（<= 35），desc / doneAt 切到可见后才建 DOM', async () => {
    const { root } = await mountTableSync(TASKS);
    await flush();
    const rows = [...root.querySelectorAll<HTMLElement>('tr.ot-row')];
    expect(rows).toHaveLength(6);
    const counts = rows.map((row) => 1 + row.querySelectorAll('*').length);
    expect(Math.max(...counts)).toBeLessThanOrEqual(35);
    expect(counts.every((count) => count < 40)).toBe(true);
    const overdue = rowByTitle(root, '逾期任务');
    expect(overdue.querySelectorAll('td[data-col]')).toHaveLength(12);
    expect(overdue.querySelector('td[data-col="desc"]')).toBeNull();
    expect(overdue.querySelector('td[data-col="doneAt"]')).toBeNull();
    expect(root.querySelectorAll('thead th[data-col]')).toHaveLength(12);

    root.querySelector<HTMLButtonElement>('[data-tend-table-columns]')!.click();
    const descToggle = root.querySelector<HTMLInputElement>('[data-col-toggle="desc"]')!;
    descToggle.click();
    const withDesc = rowByTitle(root, '逾期任务');
    expect(withDesc.querySelector('td[data-col="desc"]')).not.toBeNull();
    expect(withDesc.querySelectorAll('td[data-col]')).toHaveLength(13);
    expect(root.querySelectorAll('thead th[data-col]')).toHaveLength(13);

    root.querySelector<HTMLInputElement>('[data-col-toggle="doneAt"]')!.click();
    const withDoneAt = rowByTitle(root, '逾期任务');
    expect(withDoneAt.querySelector('td[data-col="doneAt"]')).not.toBeNull();
    expect(withDoneAt.querySelectorAll('td[data-col]')).toHaveLength(14);
    expect(rowByTitle(root, '已完成任务').querySelector('.ot-completed')?.textContent).toBe('12/14');
  });
});

describe('0.8.0 P0 任务表首屏分片渲染', () => {
  it('大行数首屏同步渲染首片（<= 30 行），setTimeout(0) 补齐当前 150 行页面', async () => {
    const port = new MemoryVaultPort({ [INBOX]: taskLines(400) });
    const instance = new MarkdownTendRepository({ port, now: () => NOW });
    await instance.initialize();
    repo = instance;
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: { ...createHost(), repository: instance },
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    const root = shell.root;
    const immediate = root.querySelectorAll('tr.ot-row').length;
    expect(immediate).toBeGreaterThan(0);
    expect(immediate).toBeLessThanOrEqual(30);
    const firstRow = root.querySelector<HTMLElement>('tr.ot-row');
    expect(firstRow).not.toBeNull();
    await flush();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);
    expect(root.querySelector<HTMLElement>('tr.ot-row')).toBe(firstRow);
    expect(root.querySelector('tr.ot-row .t-title')?.textContent).toBe('任务 0000');
    expect(root.querySelector('.ot-load-more')?.textContent).toContain('250');
  });

  it('卸载 / 重绘立即取消挂起分片，不产生重复行', async () => {
    const { root } = await mountTableSync(400);
    expect(root.querySelectorAll('tr.ot-row').length).toBeLessThanOrEqual(30);
    const clearSpy = vi.spyOn(window, 'clearTimeout');
    root.querySelector<HTMLButtonElement>('[data-tend-table-chip="all"]')!.click();
    expect(clearSpy).toHaveBeenCalled();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);
    await flush();
    await flush();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);

    // 重新挂载一个带挂起分片的视图，在定时器触发前销毁。
    shell!.destroy();
    shell = null;
    container?.remove();
    container = null;
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: { ...createHost(), repository: repo! },
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    const pendingRoot = shell.root;
    expect(pendingRoot.querySelectorAll('tr.ot-row').length).toBeLessThanOrEqual(30);
    const destroyClearSpy = vi.spyOn(window, 'clearTimeout');
    shell.destroy();
    shell = null;
    expect(destroyClearSpy).toHaveBeenCalled();
    await flush();
    expect(pendingRoot.querySelectorAll('tr.ot-row').length).toBeLessThanOrEqual(30);
  });
});

describe('0.8.0 P1 标签页关闭后脱离壳复用', () => {
  const MANIFEST = {
    id: 'tend',
    name: 'Tend',
    version: '0.8.0',
    minAppVersion: '1.6.6',
    description: 'Open Speed detached shell test',
    author: 'Eason Li',
    authorUrl: '',
    fundingUrl: '',
    isDesktopOnly: false,
  };

  async function bootPlugin(): Promise<TendPlugin> {
    const app = new App(buildPreviewFiles(NOW));
    const instance = new TendPlugin(app as never, MANIFEST);
    plugin = instance;
    await instance.onload();
    await instance.repository.whenTaskScanSettled?.();
    instance.settings = {
      ...instance.settings,
      lastSeenReleaseNotesVersion: instance.getVersion(),
    };
    return instance;
  }

  function host(): HTMLElement {
    const el = createDiv();
    document.body.appendChild(el);
    return el;
  }

  it('同缓存键（视图 / 数据版本 / 皮肤 / 配色 / 语言）复用同一壳与根 DOM', async () => {
    const instance = await bootPlugin();
    const firstHost = host();
    const first = instance.attachShell(firstHost);
    await flushRounds(3);
    const root = first.root;
    const titleNode = root.querySelector('.tend-view-title');
    expect(firstHost.querySelector('.tend-root')).toBe(root);

    instance.releaseShell();
    expect(firstHost.querySelector('.tend-root')).toBeNull();

    const secondHost = host();
    const second = instance.attachShell(secondHost);
    expect(second).toBe(first);
    expect(second.root).toBe(root);
    expect(second.root.querySelector('.tend-view-title')).toBe(titleNode);
    expect(secondHost.querySelector('.tend-root')).toBe(root);
    expect(secondHost.querySelectorAll('.tend-root')).toHaveLength(1);
  });

  it('snapshotVersion / 皮肤 / 配色 / 视图变化时销毁旧壳并重建', async () => {
    const instance = await bootPlugin();
    const firstHost = host();
    const first = instance.attachShell(firstHost);
    await flushRounds(3);
    const roots = [first.root];

    // 皮肤变化
    instance.releaseShell();
    instance.settings = { ...instance.settings, skinMode: 'dark' };
    const skinRoot = instance.attachShell(host()).root;
    expect(skinRoot).not.toBe(roots[0]);
    roots.push(skinRoot);

    // 配色变化
    instance.releaseShell();
    instance.settings = { ...instance.settings, palette: 'huaqing' };
    const paletteRoot = instance.attachShell(host()).root;
    expect(paletteRoot).not.toBe(skinRoot);
    roots.push(paletteRoot);

    // 视图变化
    instance.releaseShell();
    instance.settings = { ...instance.settings, lastView: 'table' };
    const viewShell = instance.attachShell(host());
    expect(viewShell.currentView).toBe('table');
    expect(viewShell.root).not.toBe(paletteRoot);
    roots.push(viewShell.root);

    // 数据版本变化
    instance.releaseShell();
    const beforeVersion = instance.repository.snapshotVersion;
    const tasks = await instance.repository.listTasks();
    await instance.repository.updateTask(
      tasks[0]!.id,
      { title: `${tasks[0]!.title} 缓存后更新` },
      tasks[0]!.raw,
    );
    expect(instance.repository.snapshotVersion).not.toBe(beforeVersion);
    const versionRoot = instance.attachShell(host()).root;
    expect(versionRoot).not.toBe(viewShell.root);

    instance.releaseShell();
  });

  it('onunload 销毁并清空脱离壳缓存（无残留监听 / 定时器）', async () => {
    const instance = await bootPlugin();
    const first = instance.attachShell(host());
    await flushRounds(3);
    const root = first.root;
    instance.releaseShell();
    const detached = (instance as unknown as {
      detachedShell: { shell: TendShell } | null;
    }).detachedShell;
    expect(detached).not.toBeNull();
    const destroySpy = vi.spyOn(detached!.shell, 'destroy');

    instance.onunload();
    plugin = null;
    expect(destroySpy).toHaveBeenCalled();
    expect(
      (instance as unknown as { detachedShell: unknown }).detachedShell,
    ).toBeNull();
    expect(root.isConnected).toBe(false);
    expect(() => instance.onunload()).not.toThrow();
  });
});

describe('0.8.0 P1 存储冷启动跳过目录直列', () => {
  class CountingFolderPort extends MemoryVaultPort {
    folderListCalls = 0;

    override async listMarkdownFilesInFolder(folder: string) {
      this.folderListCalls += 1;
      return super.listMarkdownFilesInFolder(folder);
    }
  }

  class ResolvedPort extends CountingFolderPort {
    constructor(
      files: Record<string, string>,
      private readonly resolved: boolean,
    ) {
      super(files);
    }

    isMetadataResolved(): boolean {
      return this.resolved;
    }
  }

  class ResolvedEmptySnapshotPort extends ResolvedPort {
    override listMarkdownFiles() {
      return [];
    }
  }

  const files = { 'Tend/a.md': '- [ ] 任务甲\n' };

  it('isMetadataResolved() 为 true 且 listMarkdownFiles() 非空：跳过多余 listMarkdownFilesInFolder', async () => {
    const port = new ResolvedPort(files, true);
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: () => NOW });
    await index.build();
    expect(port.folderListCalls).toBe(0);
    expect(index.list().map((task) => task.title)).toEqual(['任务甲']);
  });

  it('isMetadataResolved() 为 false 时保留目录直列兜底', async () => {
    const port = new ResolvedPort(files, false);
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: () => NOW });
    await index.build();
    expect(port.folderListCalls).toBeGreaterThan(0);
    expect(index.list().map((task) => task.title)).toEqual(['任务甲']);
  });

  it('listMarkdownFiles() 为空时即使 metadata resolved 也走目录直列', async () => {
    const port = new ResolvedEmptySnapshotPort(files, true);
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: () => NOW });
    await index.build();
    expect(port.folderListCalls).toBeGreaterThan(0);
    expect(index.list().map((task) => task.title)).toEqual(['任务甲']);
  });

  it('未实现 isMetadataResolved 的测试端口保留原有目录直列行为', async () => {
    const port = new CountingFolderPort(files);
    const index = new VaultIndex({ port, rootFolder: 'Tend', now: () => NOW });
    await index.build();
    expect(port.folderListCalls).toBeGreaterThan(0);
  });
});
