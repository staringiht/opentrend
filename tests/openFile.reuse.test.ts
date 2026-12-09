// @vitest-environment jsdom
/**
 * 回顾笔记打开：同一路径已有标签时复用，不再多开一个标签。
 */
import { describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import TendPlugin from '../main';

installDomExtensions();

const manifest = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.7',
  minAppVersion: '1.5.0',
  description: 'Tend open file test',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

const NOTE = 'Tend/收件箱.md';
const OTHER = 'Tend/归档/往年完成.md';

function leafCount(app: App): number {
  let count = 0;
  app.workspace.iterateAllLeaves(() => {
    count += 1;
  });
  return count;
}

describe('openFile：复用已打开的回顾笔记标签', () => {
  it('同一路径已有标签时 reveal 已有 leaf，不新建标签', async () => {
    const app = new App();
    const plugin = new TendPlugin(app as never, manifest as never);
    const existing = app.workspace.getLeaf(true);
    existing.view = { file: { path: NOTE }, getViewType: () => 'markdown' };
    const before = leafCount(app);

    await expect(plugin.openFile(NOTE)).resolves.toBe(true);
    expect(leafCount(app)).toBe(before);
    expect(existing.openedPath).toBeNull();
  });

  it('没有已打开标签时仍走原来的 getLeaf(false) + openFile', async () => {
    const app = new App();
    const plugin = new TendPlugin(app as never, manifest as never);
    const before = leafCount(app);

    await expect(plugin.openFile(OTHER)).resolves.toBe(true);
    expect(leafCount(app)).toBe(before + 1);
    let opened: string | null = null;
    app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.openedPath === OTHER) opened = leaf.openedPath;
    });
    expect(opened).toBe(OTHER);
  });
});

describe('resolveLink：wikilink 目标 → 库内路径', () => {
  it('能按库内相对路径与唯一笔记名解析，找不到时返回 null', () => {
    const app = new App();
    const plugin = new TendPlugin(app as never, manifest as never);

    expect(plugin.resolveLink('Tend/归档/往年完成', NOTE)).toBe(OTHER);
    expect(plugin.resolveLink('往年完成', NOTE)).toBe(OTHER);
    expect(plugin.resolveLink('不存在的笔记', NOTE)).toBeNull();
    expect(plugin.listMarkdownFiles()).toContain(OTHER);
  });

  it('优先使用宿主 metadataCache.getFirstLinkpathDest', () => {
    const app = new App();
    const plugin = new TendPlugin(app as never, manifest as never);
    const calls: Array<[string, string]> = [];
    (app.metadataCache as unknown as {
      getFirstLinkpathDest: (linkpath: string, sourcePath: string) => { path: string };
    }).getFirstLinkpathDest = (linkpath, sourcePath) => {
      calls.push([linkpath, sourcePath]);
      return { path: '宿主/解析结果.md' };
    };

    expect(plugin.resolveLink('[[任意目标]]', NOTE)).toBe('宿主/解析结果.md');
    expect(calls).toEqual([['任意目标', NOTE]]);
  });
});
