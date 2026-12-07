// @vitest-environment jsdom
/**
 * 插件级禁用 / 卸载生命周期（内存宿主，不是真实 Obsidian）。
 *
 * PRD §12：「禁用插件后，库内只多 `Tend/` 目录，删掉即完全干净」。
 * 这里用预览 shim 的 App + PreviewVault 走一遍真实插件入口
 * `onload → 操作 → onunload`，断言：
 * - 卸载后不再有订阅回调（外部改文件不会惊动已禁用插件）；
 * - 卸载后所有写接口抛 StorageDisposedError，vault 内容一个字节都不变；
 * - 卸载本身不写任何笔记（它只释放壳、释放存储层，不 detach 用户视图）。
 *
 * 明确不代表真实 Obsidian 的「禁用插件」验收：真实宿主里还要考虑
 * 延迟视图、其它插件同时写、系统回收站行为等，需父代理实机执行。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { buildPreviewFiles } from '../dev/previewVault';
import TendPlugin from '../main';
import { VIEW_TYPE } from '../src/constants';
import { StorageDisposedError } from '../src/storage/lifecycle';

installDomExtensions();

const manifest = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.7',
  minAppVersion: '1.5.0',
  description: 'Tend lifecycle test',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

/** 一份固定的中性假数据（不依赖当天日期，便于逐字节比较）。 */
const FIXED_NOW = new Date(2026, 2, 4, 9, 0, 0);

let plugin: TendPlugin | null = null;

afterEach(() => {
  plugin?.onunload();
  plugin = null;
  document.body.className = '';
  document.body.innerHTML = '';
});

/** 快照 vault 里所有文件的字节，用于「卸载前后完全一致」断言。 */
function snapshot(app: App): Map<string, string> {
  const files = new Map<string, string>();
  for (const file of app.vault.getMarkdownFiles()) {
    files.set(file.path, app.vault.contentOf(file.path));
  }
  return files;
}

describe('插件卸载：取消订阅、零写入、不改用户笔记', () => {
  it('onunload 本身不写任何笔记：卸载前后 vault 字节完全一致，且只多 Tend/ 目录', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    // 跑一遍真实读路径，确认索引已建立
    expect((await plugin.repository.listTasks()).length).toBeGreaterThan(0);

    const before = snapshot(app);
    plugin.onunload();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = snapshot(app);

    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [path, content] of before) expect(after.get(path)).toBe(content);
    // 没有「卸载时顺手格式化 / 重排」的痕迹：所有文件仍是 Markdown
    expect([...after.keys()].every((path) => path.endsWith('.md'))).toBe(true);
  });

  it('禁用后再触发可见视图 / 命令：不会写笔记，也不会抛到宿主', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    await plugin.activateView();
    const before = snapshot(app);

    plugin.onunload();

    // 卸载后模拟「命令仍然可达」：旧命令回调、旧视图引用都不应再写盘
    await expect(plugin.repository.listTasks()).resolves.toBeDefined();
    await expect(plugin.generateRecurrenceInstances()).resolves.toBeUndefined();
    await expect(plugin.undoLastWrite()).resolves.toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const after = snapshot(app);
    for (const [path, content] of before) expect(after.get(path)).toBe(content);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  });

  it('卸载后 repository 写接口一律 StorageDisposedError，vault 零变化', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    const tasks = await plugin.repository.listTasks();
    const task = tasks[0]!;
    const before = snapshot(app);

    plugin.onunload();

    await expect(
      plugin.repository.updateTask(task.id, { status: 'done' }),
    ).rejects.toBeInstanceOf(StorageDisposedError);
    await expect(plugin.repository.deleteTask(task.id)).rejects.toBeInstanceOf(
      StorageDisposedError,
    );
    await expect(
      plugin.repository.createTask({ title: '禁用后新建', filePath: task.filePath }),
    ).rejects.toBeInstanceOf(StorageDisposedError);

    const after = snapshot(app);
    for (const [path, content] of before) expect(after.get(path)).toBe(content);
  });

  it('onunload 不 detach 视图叶子：保留用户摆放位置', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    await plugin.activateView();
    expect(app.workspace.getLeavesOfType(VIEW_TYPE)).toHaveLength(1);
    const detach = vi.spyOn(app.workspace, 'detachLeavesOfType');

    plugin.onunload();
    expect(detach).not.toHaveBeenCalled();
    expect(app.workspace.getLeavesOfType(VIEW_TYPE)).toHaveLength(1);
  });

  it('卸载后外部改文件不会惊动已禁用插件（订阅已取消）', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    const notifications: string[] = [];
    plugin.repository.onChange((change) => notifications.push(change.type));

    plugin.onunload();
    const file = app.vault.getMarkdownFiles()[0]!;
    app.vault.trigger('modify', file);
    app.metadataCache.refresh(file.path);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notifications).toEqual([]);
  });

  it('生命周期幂等：重复 onunload 安全，不抛错也不写盘', async () => {
    const app = new App(buildPreviewFiles(FIXED_NOW));
    plugin = new TendPlugin(app as never, manifest as never);
    await plugin.onload();
    const before = snapshot(app);
    plugin.onunload();
    expect(() => plugin!.onunload()).not.toThrow();
    for (const [path, content] of before) {
      expect(app.vault.contentOf(path)).toBe(content);
    }
  });
});
