// @vitest-environment jsdom
/**
 * 预览链路冒烟：用 dev/obsidian-shim.ts 真实走一遍插件入口
 * （onload → 注册视图 → activateView → ItemView.onOpen → 挂载视图壳）。
 *
 * 这条测试是回归保护：预览页曾因 shim 的 WorkspaceLeaf 缺少 containerEl
 * 而整页报错，浏览器截图前先在这里挡住。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import TendPlugin from '../main';
import { VIEW_TYPE } from '../src/constants';
import { todayLocal } from '../src/storage/date';

installDomExtensions();

const manifest = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.7',
  minAppVersion: '1.5.0',
  description: 'Tend preview',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

let plugin: TendPlugin | null = null;

afterEach(() => {
  plugin?.onunload();
  plugin = null;
  document.body.className = '';
  document.body.innerHTML = '';
});

describe('preview: 插件入口到视图壳', () => {
  it('onload + activateView 后能在 shim 的 leaf 里挂出 .tend-root', async () => {
    document.body.className = 'theme-dark';
    const app = new App();
    plugin = new TendPlugin(app as never, manifest);

    await plugin.onload();
    await plugin.activateView();

    const leaves = app.workspace.getLeavesOfType(VIEW_TYPE);
    expect(leaves).toHaveLength(1);
    const leaf = leaves[0];
    expect(leaf.containerEl).toBeInstanceOf(HTMLElement);

    const mount = createDiv();
    document.body.appendChild(mount);
    mount.appendChild(leaf.containerEl!);

    const root = mount.querySelector<HTMLElement>('.tend-root');
    expect(root).not.toBeNull();
    expect(root!.getAttribute('data-tend-skin')).toBe('dark');
    expect(root!.querySelector('.tend-view-title')?.textContent).toBe('首页');
    expect(root!.querySelector('.tend-status .tend-storage')?.textContent).toBe('存储：Tend');
    // 状态栏右侧只有时钟与存储两项，没有其它占位文案
    expect(root!.querySelectorAll('.tend-status-right > *')).toHaveLength(2);
    expect(root!.querySelector('.tend-status')?.textContent?.trim()).toMatch(
      /^Tend\d{2}:\d{2}:\d{2}存储：Tend$/,
    );
  });

  it('shim 的中性假数据让存储层初始化后能读到任务 / 便签 / 项目', async () => {
    const app = new App();
    plugin = new TendPlugin(app as never, manifest);
    await plugin.onload();
    const tasks = await plugin.repository.listTasks();
    expect(tasks.length).toBeGreaterThanOrEqual(10);
    expect(new Set(tasks.map((task) => task.quadrant))).toEqual(
      new Set(['Q1', 'Q2', 'Q3', 'Q4']),
    );
    await expect(plugin.repository.listNotes()).resolves.toHaveLength(5);
    await expect(plugin.repository.listProjects()).resolves.toHaveLength(3);
    await expect(plugin.repository.listGoals()).resolves.toHaveLength(11);
    const rules = await plugin.repository.listRecurrenceRules();
    expect(rules).toHaveLength(5);
    // 周 / 月 / 季 / 年四种频率齐全，活跃与暂停都有，且至少一条下次执行就是今天
    expect(new Set(rules.map((rule) => rule.frequency))).toEqual(
      new Set(['day', 'week', 'month', 'quarter', 'year']),
    );
    expect(rules.some((rule) => rule.status === 'active')).toBe(true);
    expect(rules.some((rule) => rule.status === 'paused')).toBe(true);
    expect(rules.filter((rule) => rule.nextRun === todayLocal(new Date()))).toHaveLength(1);
    expect(rules.every((rule) => Boolean(rule.note))).toBe(true);
  });

  it('shim 的 fileManager.trashFile 可用：移入回收站后文件离开库', async () => {
    const app = new App([]);
    const file = await app.vault.create('Tend/待删.md', '# 待删\n');
    expect(app.vault.getMarkdownFiles().map((item) => item.path)).toContain('Tend/待删.md');
    await app.fileManager.trashFile(file);
    expect(app.vault.getMarkdownFiles().map((item) => item.path)).not.toContain('Tend/待删.md');
  });

  it('预览壳里的循环任务与搜索面板都能用真实假数据渲染', async () => {
    document.body.className = 'theme-light';
    const app = new App();
    plugin = new TendPlugin(app as never, manifest);
    await plugin.onload();
    await plugin.activateView();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const leaves = app.workspace.getLeavesOfType(VIEW_TYPE);
    const mount = createDiv();
    document.body.appendChild(mount);
    mount.appendChild(leaves[0].containerEl!);
    const root = mount.querySelector<HTMLElement>('.tend-root')!;

    // 新版本首次打开会自动弹出更新内容说明；本用例只测视图渲染，先关掉它。
    const releaseModal = root.querySelector<HTMLElement>('.tend-modal');
    expect(releaseModal).not.toBeNull();
    expect(releaseModal!.querySelector('.tend-modal-title')?.textContent).toBe('更新内容说明');
    releaseModal!.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    expect(root.querySelector('.tend-modal')).toBeNull();

    // 循环任务：左列表有 5 条规则，右侧先空态
    root.querySelector<HTMLElement>('.tend-nav-item[data-tend-view="recur"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const recur = root.querySelector<HTMLElement>('.tend-view-recur');
    expect(recur).not.toBeNull();
    expect(recur!.querySelectorAll('.tend-rcard')).toHaveLength(5);
    expect(recur!.querySelector('[data-tend-recur-blank]')).not.toBeNull();

    // 搜索面板：Ctrl+K 打开，空查询给前 6 条任务
    root.querySelector<HTMLButtonElement>('[data-tend-search-open]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const panel = root.querySelector<HTMLElement>('.tend-panel');
    expect(panel).not.toBeNull();
    expect(panel!.querySelectorAll('.tend-sitem')).toHaveLength(6);
    expect(panel!.textContent).toContain('Esc 关闭 · 回车取第一条');
  });
});
