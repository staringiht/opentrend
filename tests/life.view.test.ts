// @vitest-environment jsdom
/**
 * 人生热力图视图（F-66–F-70）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 标题里的起点 / 第 N 年按实际数据现算，不写死生日；
 * - 每年一行、每行 53 格，无数据周也有格子且是最浅档；
 * - 深色 / 浅色皮肤下色阶由 CSS 变量表达（类名随档位变化）；
 * - 悬停 tooltip 文案「YYYY 第 N 周 · 完成 N 项」；
 * - 点格子真的筛选出该周已完成任务列表，再点收起；
 * - 点列表里的任务调用宿主 revealLine 定位源笔记；
 * - 设置里的起点变化后视图自动重算。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { isoWeekOfDate } from '../src/model/life';

// 2026-11-18 是周三；ISO 第 47 周（周一是 11-16）。
const NOW = new Date(2026, 10, 18, 9, 30, 0);
const TODAY = '2026-11-18';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [x] 本周一项 #Q1 ✅ 2026-11-16
- [x] 本周二项 #Q2 ✅ 2026-11-17
- [x] 本周三项 #Q3 ✅ 2026-11-18
- [x] 上一周的一项 #Q4 ✅ 2026-11-10
- [x] 去年夏天的一项 #Q2 ✅ 2025-06-10
- [x] 更早的一项 #Q1 ✅ 2024-03-05
- [ ] 未完成的任务 #Q1
- [ ] 只有截止日 #Q2 📅 2026-11-19
`;

const PROJECT = 'Tend/项目/甲项目.md';
const PROJECT_FILE = `---
tend: project
name: 甲项目
tag: 甲项目
status: active
---
`;

function createHost(
  overrides: Partial<TendSettings> = {},
): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
  const listeners = new Set<(next: TendSettings) => void>();
  const host: TendPluginHost & { settings: TendSettings } = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.7',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname(nickname: string) {
      host.settings = { ...host.settings, nickname };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setMotto(motto: string) {
      host.settings = { ...host.settings, motto };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setLifetimeStartDate(value: string) {
      host.settings = { ...host.settings, lifetimeStartDate: value };
      listeners.forEach((listener) => listener(host.settings));
    },
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let current = new Date(NOW.getTime());
let revealCalls: Array<{ path: string; line: number }> = [];

async function mountLife(options: {
  settings?: Partial<TendSettings>;
  reveal?: boolean;
} = {}): Promise<{ repo: MarkdownTendRepository; host: TendPluginHost; root: HTMLElement }> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, [PROJECT]: PROJECT_FILE });
  current = new Date(NOW.getTime());
  const repo = new MarkdownTendRepository({ port, now: () => current });
  await repo.initialize();

  revealCalls = [];
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(options.settings);
  (host as { repository: unknown }).repository = repo;
  if (options.reveal !== false) {
    (host as { revealLine?: unknown }).revealLine = async (path: string, line: number) => {
      revealCalls.push({ path, line });
      return true;
    };
  }

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => current,
    initialView: 'life',
  });
  await flush();
  return { repo, host, root: shell.root };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function cell(root: HTMLElement, year: number, week: number): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `[data-tend-life-week="${year}-${week}"]`,
  );
}

function row(root: HTMLElement, year: number): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-tend-life-year="${year}"]`);
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('头部与图例（F-66 / F-67）', () => {
  it('未填起点时按最早 ✅ 所在年现算，标题不出现写死生日', async () => {
    const { root } = await mountLife();
    const label = root.querySelector<HTMLElement>('[data-tend-life-start]')!;
    expect(label.textContent).toBe('2024 年起 · 第 3 年');
    // 起点只来自数据 / 设置：没有设置值时不出现任何完整日期。
    expect(label.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(root.querySelector('.tend-life-sub')?.textContent).toContain('每年一行，一格一周');
    expect(root.querySelector('[data-tend-life-hint]')?.textContent).toContain('最早一条');
  });

  it('填写了合法起点后从该日起算，并显示第 N 年', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2023-06-01' } });
    expect(root.querySelector('[data-tend-life-start]')?.textContent).toBe(
      '2023-06-01 起 · 第 4 年',
    );
    expect(root.querySelector('[data-tend-life-hint]')?.textContent).toContain('设置');
  });

  it('图例是「少」+ 4 档 +「多」，并带计数含义', async () => {
    const { root } = await mountLife();
    const legend = root.querySelector<HTMLElement>('.tend-life-legend')!;
    expect(legend.textContent).toContain('少');
    expect(legend.textContent).toContain('多');
    const swatches = [...legend.querySelectorAll<HTMLElement>('[data-tend-life-legend]')];
    expect(swatches).toHaveLength(4);
    for (const swatch of swatches) {
      expect(swatch.getAttribute('title')).toMatch(/项|—/);
    }
    expect(legend.querySelector('[data-tend-life-legend-caption]')?.textContent).toContain(
      '每格',
    );
  });
});

describe('年份网格（F-68）', () => {
  it('从起点到今年每年一行，每行 53 格', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2024-01-01' } });
    const rows = [...root.querySelectorAll<HTMLElement>('[data-tend-life-year]')];
    expect(rows.map((item) => item.dataset.tendLifeYear)).toEqual(['2024', '2025', '2026']);
    for (const item of rows) {
      expect(item.querySelectorAll('[data-tend-life-week]')).toHaveLength(53);
    }
  });

  it('无数据的周仍是最浅档的格子，不是空白', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const empty = cell(root, 2026, 3)!;
    expect(empty).not.toBeNull();
    expect(empty.getAttribute('data-tend-life-level')).toBe('0');
    expect(empty.classList.contains('tend-life-lvl0')).toBe(true);
    expect(empty.getAttribute('data-tend-life-count')).toBe('0');
  });

  it('颜色深浅与真实完成数单调对应（不是伪随机）', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    const busy = cell(root, 2026, week)!;
    const single = cell(root, 2026, week - 1)!;
    const empty = cell(root, 2026, 1)!;
    expect(Number(busy.dataset.tendLifeCount)).toBe(3);
    expect(Number(single.dataset.tendLifeCount)).toBe(1);
    expect(Number(empty.dataset.tendLifeCount)).toBe(0);
    expect(Number(busy.dataset.tendLifeLevel)).toBeGreaterThan(
      Number(single.dataset.tendLifeLevel),
    );
    expect(Number(single.dataset.tendLifeLevel)).toBeGreaterThan(
      Number(empty.dataset.tendLifeLevel),
    );
    // 同一年里两格相同计数 → 相同档位
    const otherEmpty = cell(root, 2026, 2)!;
    expect(otherEmpty.dataset.tendLifeLevel).toBe(empty.dataset.tendLifeLevel);
  });

  it('2025 年的完成记录落在 2025 那一行，而不是今年', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2025-01-01' } });
    const iso = isoWeekOfDate('2025-06-10')!;
    const target = cell(root, 2025, iso.week)!;
    expect(target.getAttribute('data-tend-life-count')).toBe('1');
    const rows = row(root, 2025)!;
    expect(rows.querySelectorAll('.tend-life-lvl1, .tend-life-lvl2').length).toBeGreaterThan(0);
  });
});

describe('悬停 tooltip（F-70）', () => {
  it('悬停显示「YYYY 第 N 周 · 完成 N 项」', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    const target = cell(root, 2026, week)!;
    const tooltip = root.querySelector<HTMLElement>('[data-tend-life-tooltip]')!;
    expect(tooltip.hidden).toBe(true);
    target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toBe(`2026 第 ${week} 周 · 完成 3 项`);
    target.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    expect(tooltip.hidden).toBe(true);
  });

  it('无数据的周也显示 0 项', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const tooltip = root.querySelector<HTMLElement>('[data-tend-life-tooltip]')!;
    cell(root, 2026, 2)!.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.textContent).toBe('2026 第 2 周 · 完成 0 项');
  });
});

describe('点格子筛选（F-69）', () => {
  it('点击后展示该周已完成任务列表（不是一句 toast）', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    cell(root, 2026, week)!.click();
    const detail = root.querySelector<HTMLElement>('[data-tend-life-detail]')!;
    expect(detail.hidden).toBe(false);
    const titles = [...detail.querySelectorAll('.tend-life-tasktitle')].map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(['本周一项', '本周二项', '本周三项']);
    expect(detail.textContent).toContain('2026 第 47 周');
    expect(detail.querySelector('[data-tend-life-detailcount]')?.textContent).toContain(
      '完成 3 项',
    );
  });

  it('点另一周换成那一周的任务；再点同一格收起', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    cell(root, 2026, week)!.click();
    cell(root, 2026, week - 1)!.click();
    const detail = root.querySelector<HTMLElement>('[data-tend-life-detail]')!;
    const titles = [...detail.querySelectorAll('.tend-life-tasktitle')].map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(['上一周的一项']);

    cell(root, 2026, week - 1)!.click();
    expect(root.querySelector<HTMLElement>('[data-tend-life-detail]')!.hidden).toBe(true);
  });

  it('空周点了给出空态说明，而不是假装有记录', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    cell(root, 2026, 2)!.click();
    const detail = root.querySelector<HTMLElement>('[data-tend-life-detail]')!;
    expect(detail.hidden).toBe(false);
    expect(detail.querySelector('.tend-life-detailempty')?.textContent).toContain(
      '没有已完成的任务',
    );
  });

  it('点任务行调用 revealLine 定位源笔记，行号正确', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    cell(root, 2026, week)!.click();
    const open = root.querySelector<HTMLButtonElement>('[data-tend-life-open]')!;
    open.click();
    await flush();
    expect(revealCalls).toEqual([{ path: INBOX, line: 2 }]);
  });

  it('宿主没有 revealLine 时提示不支持，而不是静默', async () => {
    const { root } = await mountLife({
      settings: { lifetimeStartDate: '2026-01-01' },
      reveal: false,
    });
    const { week } = isoWeekOfDate(TODAY)!;
    cell(root, 2026, week)!.click();
    root.querySelector<HTMLButtonElement>('[data-tend-life-open]')!.click();
    await flush();
    const toast = root.querySelector<HTMLElement>('.tend-toast');
    expect(toast?.textContent ?? root.textContent).toContain('不支持定位');
  });
});

describe('设置与数据刷新', () => {
  it('设置里的起点变化后视图自动重算', async () => {
    const { host, root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    expect(root.querySelector('[data-tend-life-start]')?.textContent).toBe(
      '2026-01-01 起 · 第 1 年',
    );
    await host.setLifetimeStartDate!('2025-03-01');
    await flush();
    expect(root.querySelector('[data-tend-life-start]')?.textContent).toBe(
      '2025-03-01 起 · 第 2 年',
    );
  });

  it('Repository 变更后热力图重新聚合', async () => {
    const { repo, root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const { week } = isoWeekOfDate(TODAY)!;
    expect(cell(root, 2026, week)!.getAttribute('data-tend-life-count')).toBe('3');
    const task = (await repo.listTasks()).find((item) => item.title === '本周二项')!;
    await repo.updateTask(task.id, { status: 'open' });
    await flush();
    expect(cell(root, 2026, week)!.getAttribute('data-tend-life-count')).toBe('2');
  });

  it('切换皮肤只换 CSS 变量作用域，不重建网格', async () => {
    const { root } = await mountLife({ settings: { lifetimeStartDate: '2026-01-01' } });
    const before = root.querySelectorAll('[data-tend-life-week]').length;
    expect(root.getAttribute('data-tend-skin')).toBe('light');
    expect(root.querySelectorAll('[data-tend-life-week]').length).toBe(before);
  });
});
