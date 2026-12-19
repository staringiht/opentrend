/**
 * M6-3 的存储层契约：metadataCache 未就绪时，空 `listItems` 必须回退内容扫描
 * （否则宿主刚加载的整库会扫出 0 条任务，打开库汇总额先闪一个 0）。
 */
import { describe, expect, it, vi } from 'vitest';
import type { CachedMetadata } from 'obsidian';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { ObsidianVaultPort } from '../src/storage/vaultPort';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const PROJECT = 'Tend/项目/晨间工作台.md';

function repoWith(files: Record<string, string>, extra: { settled?: () => boolean } = {}) {
  const port = new MemoryVaultPort(files);
  if (extra.settled) {
    // 端口替身：模拟「metadataCache 还没解析完」
    const settledFn = extra.settled;
    (port as unknown as { metadataSettled?: () => boolean }).metadataSettled = settledFn;
    // 未 resolved 时宿主给的空 listItems
    const original = port.getMetadata.bind(port);
    port.getMetadata = (path: string): CachedMetadata | null =>
      settledFn() ? original(path) : ({ listItems: [] });
  }
  const repo = new MarkdownTendRepository({ port, now: NOW });
  return { port, repo };
}

describe('metadata 未就绪：空 listItems 不能当成「这个文件没有任务」', () => {
  it('layoutReady 不再被当成 metadata 已解析完所有文件', () => {
    let fireResolved: (() => void) | null = null;
    const app = {
      workspace: { layoutReady: true },
      metadataCache: {
        on: (_event: string, callback: () => void) => {
          fireResolved = callback;
          return { event: 'resolved', callback };
        },
        offref: () => {},
      },
    };
    const port = new ObsidianVaultPort(app as never);
    // 官方宿主：布局已就绪时 metadataCache 可能还在解析，不能据此采信空 listItems。
    expect(port.metadataSettled()).toBe(false);
    fireResolved!();
    expect(port.metadataSettled()).toBe(true);
    // 已经 resolved 的端口，后订阅者也要立即收到通知。
    let notified = 0;
    const off = port.onMetadataResolved(() => {
      notified++;
    });
    expect(notified).toBe(1);
    off();
    port.dispose();
  });

  it('未 resolved 时回退内容扫描，任务数不是 0', async () => {
    const { repo } = repoWith(
      { [INBOX]: '- [ ] 甲 📅 2026-03-04\n- [ ] 乙\n' },
      { settled: () => false },
    );
    await repo.initialize();
    await expect(repo.listTasks()).resolves.toHaveLength(2);
  });

  it('resolved 之后空 listItems 仍回退内容扫描：不能把未解析文件当成没任务', async () => {
    let settled = false;
    const port = new MemoryVaultPort({ [INBOX]: '- [ ] 甲\n' });
    (port as unknown as { metadataSettled?: () => boolean }).metadataSettled = () => settled;
    // 模拟官方 1.15.1：resolved 已到，但该文件的缓存仍是空数组（尚未解析），
    // 文件正文里其实有任务。空数组不能锁死成「整库 0 条」。
    port.getMetadata = () => ({ listItems: [] });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    await expect(repo.listTasks()).resolves.toHaveLength(1);

    settled = true;
    await repo.rebuild();
    await expect(repo.listTasks()).resolves.toHaveLength(1);
  });

  it('内容确实没有任务时，空 listItems 扫出的结果才是 0', async () => {
    const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n\n只有说明文字。\n' });
    port.getMetadata = () => ({ listItems: [] });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    await expect(repo.listTasks()).resolves.toHaveLength(0);
  });

  it('端口没有 metadataSettled 时按已就绪处理（内存 mock / 第三方端口）', async () => {
    const { repo } = repoWith({ [INBOX]: '- [ ] 甲\n- [ ] 乙\n' });
    await repo.initialize();
    await expect(repo.listTasks()).resolves.toHaveLength(2);
  });

  it('whenMetadataSettled 在端口给信号后 resolve，且只 resolve 一次', async () => {
    const port = new MemoryVaultPort({ [INBOX]: '- [ ] 甲\n' });
    let settled = false;
    let fire: (() => void) | null = null;
    (port as unknown as { metadataSettled?: () => boolean }).metadataSettled = () => settled;
    (
      port as unknown as { onMetadataResolved?: (fn: () => void) => (() => void) | void }
    ).onMetadataResolved = (fn) => {
      fire = fn;
      return () => {
        fire = null;
      };
    };
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();

    const waiting = repo.whenMetadataSettled();
    expect(repo.metadataSettled()).toBe(false);
    settled = true;
    const emit = fire as (() => void) | null;
    emit?.();
    await expect(waiting).resolves.toBeUndefined();
    expect(repo.metadataSettled()).toBe(true);
    // 之后立即返回，不再挂等待者
    await expect(repo.whenMetadataSettled()).resolves.toBeUndefined();
  });

  it('getInboxPath 给出默认收件箱路径（打开库汇总按它筛未处理）', async () => {
    const { repo } = repoWith({ [PROJECT]: '# 项目\n' });
    await repo.initialize();
    expect(repo.getInboxPath()).toBe(INBOX);
  });

  it('目录直列递归覆盖子目录：快照漏掉深层文件时仍建全索引', async () => {
    const deep = 'Tend/项目/子目录/深层任务.md';
    const port = new MemoryVaultPort({ [deep]: '- [ ] 深层任务\n' });
    // 打开库时 getMarkdownFiles() 还没包含子目录里的文件；目录直列必须补上。
    port.omittedFromMarkdownList.add(deep);
    const repo = new MarkdownTendRepository({ port, now: NOW });

    await repo.initialize();
    await expect(repo.listTasks()).resolves.toHaveLength(1);
    expect((await repo.listTasks())[0].filePath).toBe(deep);
  });

  it('ObsidianVaultPort.trash 走 FileManager.trashFile，不再调用 Vault.trash', async () => {
    const file = {
      path: 'Tend/项目/待删.md',
      name: '待删.md',
      basename: '待删',
      extension: 'md',
      stat: { ctime: 0, mtime: 0, size: 0 },
    };
    const trashFile = vi.fn(async (_file: unknown) => {});
    const vaultTrash = vi.fn(async () => {});
    const app = {
      metadataCache: {
        on: () => ({ event: 'resolved', callback: () => {} }),
        offref: () => {},
      },
      vault: {
        getAbstractFileByPath: (path: string) => (path === file.path ? file : null),
        trash: vaultTrash,
      },
      fileManager: { trashFile },
    };
    const port = new ObsidianVaultPort(app as never);
    await port.trash(file.path);
    expect(trashFile).toHaveBeenCalledTimes(1);
    expect(trashFile).toHaveBeenCalledWith(file);
    expect(vaultTrash).not.toHaveBeenCalled();
    port.dispose();
  });

  it('ObsidianVaultPort 的目录直列递归子目录，不只列 Tend 根一层', async () => {
    const tree: Record<string, { files: string[]; folders: string[] }> = {
      Tend: {
        files: ['Tend/收件箱.md'],
        folders: ['Tend/项目', 'Tend/循环'],
      },
      'Tend/项目': {
        files: ['Tend/项目/验收项目.md'],
        folders: ['Tend/项目/子目录'],
      },
      'Tend/项目/子目录': {
        files: ['Tend/项目/子目录/深层任务.md'],
        folders: [],
      },
      'Tend/循环': {
        files: ['Tend/循环/每日站会.md'],
        folders: [],
      },
    };
    const app = {
      metadataCache: {
        on: () => ({ event: 'resolved', callback: () => {} }),
        offref: () => {},
      },
      vault: {
        adapter: {
          list: async (dir: string) => tree[dir] ?? { files: [], folders: [] },
        },
        getAbstractFileByPath: () => null,
      },
    };
    const port = new ObsidianVaultPort(app as never);
    const listed = await port.listMarkdownFilesInFolder('Tend');
    port.dispose();

    expect(new Set(listed.map((file) => file.path))).toEqual(
      new Set([
        'Tend/循环/每日站会.md',
        'Tend/项目/子目录/深层任务.md',
        'Tend/项目/验收项目.md',
        'Tend/收件箱.md',
      ]),
    );
  });
});
