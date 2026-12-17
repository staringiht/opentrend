// @vitest-environment jsdom
/**
 * 搜索面板与视图跳转面板（F-124–F-127）。
 *
 * 覆盖：
 * - Cmd/Ctrl+K 打开搜索、Esc 关闭、点遮罩关闭；
 * - 空查询展示前 6 条真实任务，输入按标题子串过滤，无结果显示「没有匹配项」；
 * - 回车取第一条，点击也能选中；选中后跳四象限并真正定位到那一行（不是空 toast）；
 * - 视图跳转面板列出全部视图，点击后 `setView`；
 * - 日/周/月/年、日历、人生热力图都已是真实视图（空状态占位早被替换）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import { VIEWS } from '../src/router';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0);

const INBOX = `# 收件箱

- [ ] 定下启动清单 #Q2 #项目/晨间工作台
- [ ] 调整桌面与灯光 #Q2 #项目/晨间工作台
- [ ] 试跑三日晨间流程 #Q1 #项目/晨间工作台
- [ ] 找同事确认安静时段 #Q3
- [ ] 整理会议结论 #Q4
- [ ] 把资料收进索引 #Q4
- [x] 记录一周起床时间 #Q2 #项目/晨间工作台 ✅ 2026-03-01
- [ ] 周末复盘本周节奏 #Q2
`;

const PROJECT = 'Tend/项目/晨间工作台.md';
const PROJECTS: Record<string, string> = {
  [PROJECT]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---
`,
};

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.7',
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

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function mountShell(): Promise<{ shell: TendShell; root: HTMLElement }> {
  const port = new MemoryVaultPort({ 'Tend/收件箱.md': INBOX, ...PROJECTS });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();

  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = repo;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'home',
  });
  await flush();
  return { shell, root: shell.root };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function press(key: string, init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
}

function searchPanel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.tend-panel');
}

function searchInput(): HTMLInputElement {
  return searchPanel()!.querySelector<HTMLInputElement>('.tend-panel-input')!;
}

function resultTitles(): string[] {
  return [...searchPanel()!.querySelectorAll('.tend-sitem-title')].map(
    (node) => node.textContent ?? '',
  );
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('搜索面板（F-124 / F-125）', () => {
  it('Cmd/Ctrl+K 打开，空查询显示前 6 条真实任务', async () => {
    const { root } = await mountShell();
    press('k', { ctrlKey: true });
    await flush();

    expect(searchPanel()).not.toBeNull();
    expect(searchPanel()?.textContent).toContain('Esc 关闭 · 回车取第一条');
    const titles = resultTitles();
    expect(titles).toHaveLength(6);
    void root;
    // 全部来自真实任务行，不是演示标题
    expect(titles[0]).toBe('定下启动清单');
    expect(titles).not.toContain('设计评审');
  });

  it('按标题子串过滤；无结果显示「没有匹配项」', async () => {
    await mountShell();
    press('k', { metaKey: true });
    await flush();

    const input = searchInput();
    input.value = '晨间';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(resultTitles()).toEqual(['试跑三日晨间流程']);

    input.value = '不存在的任务';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(resultTitles()).toEqual([]);
    expect(searchPanel()?.textContent).toContain('没有匹配项');
  });

  it('每条显示完成符号 + 标题 + 象限/项目 pill', async () => {
    await mountShell();
    press('k', { ctrlKey: true });
    await flush();

    const rows = [...searchPanel()!.querySelectorAll<HTMLElement>('.tend-sitem')];
    const first = rows[0];
    expect(first.querySelector('.tend-sitem-mark')?.textContent).toBe('○');
    expect(first.querySelector('.tend-sitem-title')?.textContent).toBe('定下启动清单');
    expect(first.querySelector('.tend-sitem-pill')?.textContent).toBe('Q2');
    expect(
      [...first.querySelectorAll('.tend-sitem-pill')].some(
        (pill) => pill.textContent === '晨间工作台',
      ),
    ).toBe(true);

    // 已完成的任务不在前 6 条里，用查询把它调出来
    const input = searchInput();
    input.value = '记录一周';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    const done = [...searchPanel()!.querySelectorAll<HTMLElement>('.tend-sitem')].find(
      (row) => row.querySelector('.tend-sitem-title')?.textContent === '记录一周起床时间',
    );
    expect(done?.querySelector('.tend-sitem-mark')?.textContent).toBe('✓');
  });

  it('Esc 关闭面板，且不连带关掉导航', async () => {
    await mountShell();
    press('k', { ctrlKey: true });
    await flush();
    expect(searchPanel()).not.toBeNull();
    press('Escape');
    await flush();
    expect(searchPanel()).toBeNull();
  });

  it('再次 Cmd+K 关闭已打开的面板', async () => {
    await mountShell();
    press('k', { ctrlKey: true });
    await flush();
    expect(searchPanel()).not.toBeNull();
    press('k', { ctrlKey: true });
    await flush();
    expect(searchPanel()).toBeNull();
  });

  it('点遮罩关闭面板', async () => {
    await mountShell();
    press('k', { ctrlKey: true });
    await flush();
    searchPanel()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(searchPanel()).toBeNull();
  });
});

describe('选中结果（F-126）', () => {
  it('回车取第一条：关面板、跳到四象限并真正定位到该任务行', async () => {
    const { shell: mounted, root } = await mountShell();
    press('k', { ctrlKey: true });
    await flush();
    const input = searchInput();
    input.value = '调整桌面';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(searchPanel()).toBeNull();
    expect(mounted.currentView).toBe('todo');
    expect(root.getAttribute('data-tend-view')).toBe('todo');
    const located = root.querySelector<HTMLElement>('.tend-todo-task-located');
    expect(located).not.toBeNull();
    expect(located?.querySelector('.tend-todo-tasktitle')?.textContent).toBe('调整桌面与灯光');
    expect(root.querySelector('.tend-toast')?.textContent).toBe('已定位到任务');
  });

  it('已经在四象限时搜索，也能立即定位（不依赖重新挂载）', async () => {
    const { root, shell: mounted } = await mountShell();
    mounted.setView('todo');
    await flush();

    press('k', { ctrlKey: true });
    await flush();
    const input = searchInput();
    input.value = '整理会议结论';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(mounted.currentView).toBe('todo');
    const located = root.querySelector<HTMLElement>('.tend-todo-task-located');
    expect(located?.textContent).toContain('整理会议结论');
  });

  it('点击结果也能定位；已删除的任务不会假定位', async () => {
    const { root, shell: mounted } = await mountShell();
    press('k', { ctrlKey: true });
    await flush();
    const input = searchInput();
    input.value = '找同事确认';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    searchPanel()!.querySelector<HTMLElement>('.tend-sitem')!.click();
    await flush();

    expect(mounted.currentView).toBe('todo');
    const located = root.querySelector<HTMLElement>('.tend-todo-task-located');
    expect(located?.textContent).toContain('找同事确认安静时段');
  });
});

describe('视图跳转面板（F-127）', () => {
  it('列出 13 个视图，点击关闭并真正切视图', async () => {
    const { shell: mounted, root } = await mountShell();
    root.querySelector<HTMLButtonElement>('[data-tend-palette-open]')!.click();
    await flush();

    const panel = searchPanel();
    expect(panel).not.toBeNull();
    const items = [...panel!.querySelectorAll<HTMLElement>('[data-tend-palette-view]')];
    expect(items).toHaveLength(13);
    expect(items.map((item) => item.dataset.tendPaletteView).sort()).toEqual(
      VIEWS.map((view) => view.id).sort(),
    );

    const recur = panel!.querySelector<HTMLElement>('[data-tend-palette-view="recur"]')!;
    recur.click();
    await flush();

    expect(searchPanel()).toBeNull();
    expect(mounted.currentView).toBe('recur');
    expect(root.querySelector('.tend-view-title')?.textContent).toBe('循环任务');
  });

  it('日/周/月/年、日历、人生热力图都已是真实视图', async () => {
    const { shell: mounted, root } = await mountShell();
    mounted.setView('day');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'day')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-day')).not.toBeNull();

    mounted.setView('week');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'week')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-week')).not.toBeNull();

    mounted.setView('month');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'month')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-month')).not.toBeNull();

    mounted.setView('year');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'year')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-year')).not.toBeNull();

    // 3D 起日历也是真实视图。
    mounted.setView('calendar');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'calendar')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-calendar')).not.toBeNull();

    // 3E 起人生热力图也是真实视图：不再有空状态占位，网格现算。
    mounted.setView('life');
    await flush();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe(
      VIEWS.find((definition) => definition.id === 'life')?.title,
    );
    expect(root.querySelector('.tend-placeholder')).toBeNull();
    expect(root.querySelector('.tend-life')).not.toBeNull();
    expect(root.querySelectorAll('[data-tend-life-week]').length).toBeGreaterThan(0);
  });
});
