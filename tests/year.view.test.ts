// @vitest-environment jsdom
/**
 * 年待办视图（F-57–F-60）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 标题与「本年 完成数 / 总数」来自真实数据；
 * - 12 张月卡在当年 / 其他年份都现算（不是伪随机），进度条与右上角都按完成数；
 * - 翻页与「今年」按钮；
 * - 点月卡真的进入该月的月待办（下钻），月标题与数据都对。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 10, 11, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [x] 一月完成 #Q2 📅 2026-01-05 ✅ 2026-01-05
- [ ] 一月未完成 #Q3 📅 2026-01-20
- [ ] 二月任务 #Q2 📅 2026-02-06
- [ ] 三月 A #Q1 📅 2026-03-02
- [x] 三月 B #Q4 📅 2026-03-03
- [ ] 三月 C #Q2 📅 2026-03-04
- [ ] 本月任务 #Q1 ⏳ 2026-11-11
- [ ] 无日期任务 #Q1
- [ ] 去年的任务 #Q3 📅 2025-06-10
`;

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
} {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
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
    async setNickname(nickname: string) {
      host.settings = { ...host.settings, nickname };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setMotto(motto: string) {
      host.settings = { ...host.settings, motto };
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

async function mountYear(): Promise<{
  repo: MarkdownTendRepository;
  root: HTMLElement;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS });
  current = new Date(NOW.getTime());
  const repo = new MarkdownTendRepository({ port, now: () => current });
  await repo.initialize();

  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = repo;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => current,
    initialView: 'year',
  });
  await flush();
  return { repo, root: shell.root };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function card(root: HTMLElement, month: number): HTMLElement {
  const el = root.querySelector<HTMLElement>(`.tend-year-card[data-tend-year-month="${month}"]`);
  if (!el) throw new Error(`找不到月卡：${month}`);
  return el;
}

function ratioOf(root: HTMLElement, month: number): string {
  return (
    root.querySelector<HTMLElement>(`[data-tend-year-ratio="${month}"]`)?.style.width ?? ''
  );
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('年标题（F-57）', () => {
  it('标题与完成数来自真实数据', async () => {
    const { root } = await mountYear();
    expect(root.querySelector('.tend-year-range')?.textContent).toBe('2026 年');
    // 2026 落格 7 条（含本月 11-11 一条），完成 2
    expect(root.querySelector('.tend-year-meta')?.textContent).toBe('本年 2 / 7 已完成');
    expect(root.querySelector('.tend-year')?.getAttribute('data-tend-year')).toBe('2026');
  });
});

describe('十二月卡（F-58）', () => {
  it('固定 12 张卡，按 1–12 月排列', async () => {
    const { root } = await mountYear();
    const cards = [...root.querySelectorAll<HTMLElement>('.tend-year-card')];
    expect(cards).toHaveLength(12);
    expect(cards.map((el) => el.getAttribute('data-tend-year-month'))).toEqual(
      Array.from({ length: 12 }, (_, i) => String(i + 1)),
    );
    expect(card(root, 1).querySelector('.tend-year-month')?.textContent).toBe('1 月');
    expect(card(root, 12).querySelector('.tend-year-month')?.textContent).toBe('12 月');
  });

  it('标题「本年 X / Y」与十二张月卡的数字一致', async () => {
    const { root } = await mountYear();
    const cards = [...root.querySelectorAll<HTMLElement>('.tend-year-card')];
    let done = 0;
    let total = 0;
    for (const el of cards) {
      const detail = el.querySelector('.tend-year-detail')?.textContent ?? '';
      const match = /完成 (\d+) · 逾期 (\d+)/.exec(detail);
      expect(match).not.toBeNull();
      done += Number(match![1]);
      // 右上角与条子同口径，是完成数，不是任务总数。
      const count = el.querySelector('.tend-year-count')?.textContent ?? '';
      expect(Number(count)).toBe(Number(match![1]));
      // 任务总数仍在 aria-label 的「共 N 项」里。
      const label = el.getAttribute('aria-label') ?? '';
      const totalMatch = /共 (\d+) 项/.exec(label);
      expect(totalMatch).not.toBeNull();
      total += Number(totalMatch![1]);
    }
    expect(root.querySelector('.tend-year-meta')?.textContent).toBe(`本年 ${done} / ${total} 已完成`);
  });

  it('每月「完成 N · 逾期 M」是现算值', async () => {
    const { root } = await mountYear();
    expect(card(root, 1).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 1 · 逾期 1',
    );
    expect(card(root, 2).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 0 · 逾期 1',
    );
    // 三月 A / C 未完成且早于今天 → 逾期 2
    expect(card(root, 3).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 1 · 逾期 2',
    );
    // 11 月只有一条计划日今天，未逾期
    expect(card(root, 11).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 0 · 逾期 0',
    );
    // 没有任务的月份
    expect(card(root, 4).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 0 · 逾期 0',
    );
  });

  it('进度条按完成数占比，空月右上角显示 0', async () => {
    const { root } = await mountYear();
    // 全年单月最多完成 1（1 月、3 月各 1 条）→ 这两张满条；完成 0 的月为空条。
    expect(ratioOf(root, 3)).toBe('100%');
    expect(ratioOf(root, 1)).toBe('100%');
    expect(ratioOf(root, 11)).toBe('0%');
    expect(ratioOf(root, 4)).toBe('0%');
    // 右上角显示完成数，与条子同口径：3 月「完成 1 · 逾期 2」→ 1。
    expect(card(root, 3).querySelector('.tend-year-count')?.textContent).toBe('1');
    expect(card(root, 1).querySelector('.tend-year-count')?.textContent).toBe('1');
    // 完成 0 的月份右上是 0（2 月有逾期、11 月无逾期、4 月空月都一样）。
    expect(card(root, 2).querySelector('.tend-year-count')?.textContent).toBe('0');
    expect(card(root, 11).querySelector('.tend-year-count')?.textContent).toBe('0');
    expect(card(root, 4).querySelector('.tend-year-count')?.textContent).toBe('0');
  });

  it('月卡没有「暂无任务 / 共 N 项 / 已全部完成」脚注行', async () => {
    const { root } = await mountYear();
    expect(root.querySelector('.tend-year-foot')).toBeNull();
    expect(root.textContent).not.toContain('暂无任务');
    expect(root.textContent).not.toContain('已全部完成');
  });
});

describe('年翻页（F-59）', () => {
  it('上一年 / 下一年显示各自真实数据，不是伪随机', async () => {
    const { root } = await mountYear();
    root.querySelector<HTMLElement>('[data-tend-year-next]')!.click();
    await flush();
    expect(root.querySelector('.tend-year-range')?.textContent).toBe('2027 年');
    expect(root.querySelector('.tend-year-meta')?.textContent).toBe('本年 0 / 0 已完成');
    expect([...root.querySelectorAll<HTMLElement>('.tend-year-barfill')].map(
      (el) => el.style.width,
    )).toEqual(Array(12).fill('0%'));
    expect(root.querySelector<HTMLElement>('.tend-year-empty')?.hidden).toBe(false);

    root.querySelector<HTMLElement>('[data-tend-year-prev]')!.click();
    await flush();
    root.querySelector<HTMLElement>('[data-tend-year-prev]')!.click();
    await flush();
    expect(root.querySelector('.tend-year-range')?.textContent).toBe('2025 年');
    expect(root.querySelector('.tend-year-meta')?.textContent).toBe('本年 0 / 1 已完成');
    expect(card(root, 6).querySelector('.tend-year-detail')?.textContent).toBe(
      '完成 0 · 逾期 1',
    );
  });

  it('「今年」按钮回到今年', async () => {
    const { root } = await mountYear();
    root.querySelector<HTMLElement>('[data-tend-year-next]')!.click();
    await flush();
    root.querySelector<HTMLElement>('[data-tend-year-today]')!.click();
    await flush();
    expect(root.querySelector('.tend-year-range')?.textContent).toBe('2026 年');
  });
});

describe('点月份下钻（F-60）', () => {
  it('点月卡进入该月的月待办，标题与数据都对', async () => {
    const { root } = await mountYear();
    card(root, 3).click();
    await flush();

    expect(shell!.currentView).toBe('month');
    const month = root.querySelector<HTMLElement>('.tend-view-month');
    expect(month).not.toBeNull();
    expect(month!.querySelector('.tend-month-range')?.textContent).toBe('2026 年 3 月');
    expect(month!.querySelector('.tend-month-meta')?.textContent).toBe('本月 1 / 3');
    const titles = [...month!.querySelectorAll<HTMLElement>('.tend-month-marktitle')].map(
      (el) => el.textContent,
    );
    expect(titles).toEqual(
      expect.arrayContaining(['三月 A', '三月 B', '三月 C']),
    );
  });

  it('从别的年份点月卡也进入对应年月', async () => {
    const { root } = await mountYear();
    root.querySelector<HTMLElement>('[data-tend-year-prev]')!.click();
    await flush();
    card(root, 6).click();
    await flush();
    expect(shell!.currentView).toBe('month');
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2025 年 6 月');
    expect(root.querySelector('.tend-month-meta')?.textContent).toBe('本月 0 / 1');
  });
});
