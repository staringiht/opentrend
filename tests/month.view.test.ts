// @vitest-environment jsdom
/**
 * 月待办视图（F-51–F-56）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 标题 / 完成数来自真实数据，翻页跨年、回本月；
 * - 7 列周一起始、真实天数、今日按真实日期高亮（不是写死的 12 号）；
 * - 格内最多 2 条标题 + `+N`；
 * - 点格子真正下钻出该日任务列表，与该日格内条目一致，勾选写回；
 * - 无 `📅`/`⏳` 的任务不出现在月历。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

// 2026-11-11 是周三：不用 12 号，避免「今天 = 写死的 12」这种巧合掩盖 bug。
const NOW = new Date(2026, 10, 11, 9, 30, 0);
const TODAY = '2026-11-11';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 十一号的任务 #Q1 ⏳ ${TODAY} ⏱ 30m
- [ ] 计划日与截止日不同 #Q2 ⏳ 2026-11-13 📅 2026-11-20
- [ ] 只看截止日 #Q3 📅 2026-11-13
- [ ] 三号的任务 #Q2 📅 2026-11-03
- [x] 五号已完成 #Q4 📅 2026-11-05 ✅ 2026-11-05
- [ ] 十二号第一条 #Q1 📅 2026-11-12
- [ ] 十二号第二条 #Q2 📅 2026-11-12
- [ ] 十二号第三条 #Q3 📅 2026-11-12
- [ ] 无日期任务 #Q1
- [ ] 下个月的任务 #Q2 ⏳ 2026-12-02
- [ ] 去年的任务 #Q3 📅 2025-11-11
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

async function mountMonth(initialView: 'month' | 'year' = 'month'): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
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
    initialView,
  });
  await flush();
  return { repo, port, root: shell.root };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function cell(root: HTMLElement, date: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(`.tend-month-cell[data-tend-month-day="${date}"]`);
  if (!el) throw new Error(`找不到格子：${date}`);
  return el;
}

function drillTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-month-rowtitle')].map(
    (el) => el.textContent ?? '',
  );
}

function allMarkTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-month-marktitle')].map(
    (el) => el.textContent ?? '',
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

describe('月标题与翻页（F-51 / F-55）', () => {
  it('标题与完成数是真实数据，不是「本月 0 / 0」', async () => {
    const { root } = await mountMonth();
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2026 年 11 月');
    // 11 月落格 8 条（十一号 1 + 十三号 3 + 三号 1 + 五号 1 + 十二号 3），完成 1
    expect(root.querySelector('.tend-month-meta')?.textContent).toBe('本月 1 / 8');
    expect(root.querySelector('.tend-month')?.getAttribute('data-tend-month')).toBe('2026-11');
  });

  it('下一月显示该月真实数据，跨年自动进位', async () => {
    const { root } = await mountMonth();
    root.querySelector<HTMLElement>('[data-tend-month-next]')!.click();
    await flush();
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2026 年 12 月');
    expect(root.querySelector('.tend-month-meta')?.textContent).toBe('本月 0 / 1');
    expect(allMarkTitles(root)).toEqual(['下个月的任务']);

    // 连点两次到次年 1 月
    root.querySelector<HTMLElement>('[data-tend-month-next]')!.click();
    await flush();
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2027 年 1 月');
    expect(root.querySelector('.tend-month-meta')?.textContent).toBe('本月 0 / 0');
  });

  it('上一月跨年进位，「本月」回到含今天的一月', async () => {
    const { root } = await mountMonth();
    // 先退 11 个月到 2025-12（跨年）
    for (let i = 0; i < 11; i++) {
      root.querySelector<HTMLElement>('[data-tend-month-prev]')!.click();
      await flush();
    }
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2025 年 12 月');
    root.querySelector<HTMLElement>('[data-tend-month-today]')!.click();
    await flush();
    expect(root.querySelector('.tend-month-range')?.textContent).toBe('2026 年 11 月');
  });
});

describe('月历网格与今日高亮（F-52 / F-53）', () => {
  it('7 列、周一起始、真实天数，补空灰格不带任务', async () => {
    const { root } = await mountMonth();
    const cells = [...root.querySelectorAll<HTMLElement>('.tend-month-cell')];
    expect(cells.length % 7).toBe(0);
    expect(root.querySelectorAll('.tend-month-weekday')).toHaveLength(7);
    // 原型星期头是单字「一–日」，不是「周一–周日」。
    expect(
      [...root.querySelectorAll<HTMLElement>('.tend-month-weekday')].map((el) => el.textContent),
    ).toEqual(['一', '二', '三', '四', '五', '六', '日']);
    const inMonth = cells.filter((el) => el.hasAttribute('data-tend-month-day'));
    expect(inMonth).toHaveLength(30);
    const out = cells.filter((el) => el.classList.contains('tend-month-cell-out'));
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((el) => el.textContent === '')).toBe(true);
  });

  it('今日高亮跟着真实今天走，不写死 12 号', async () => {
    const { root } = await mountMonth();
    const todayCells = root.querySelectorAll('.tend-month-cell-today');
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0].getAttribute('data-tend-month-day')).toBe(TODAY);
    expect(cell(root, '2026-11-12').classList.contains('tend-month-cell-today')).toBe(false);
  });

  it('格内最多 2 条标题，超出显示 +N', async () => {
    const { root } = await mountMonth();
    const day12 = cell(root, '2026-11-12');
    // 3 条任务 → 2 条标题 + +1
    expect(day12.querySelectorAll('.tend-month-marktitle')).toHaveLength(2);
    expect(day12.querySelector('.tend-month-more')?.textContent).toBe('+1');
    expect(day12.querySelector('.tend-month-daycount')?.textContent).toBe('3');
    // 只有 1 条的不显示 +N
    expect(cell(root, TODAY).querySelector('.tend-month-more')).toBeNull();
  });

  it('无日期任务与别的月份的任务不出现在格子里', async () => {
    const { root } = await mountMonth();
    const marks = allMarkTitles(root);
    expect(marks).not.toContain('无日期任务');
    expect(marks).not.toContain('下个月的任务');
    expect(marks).not.toContain('去年的任务');
  });

  it('落格用 ⏳ 优先：有 ⏳ 时不会出现在 📅 那天', async () => {
    const { root } = await mountMonth();
    expect(allMarkTitles(cell(root, '2026-11-13'))).toContain('计划日与截止日不同');
    const day20 = [...cell(root, '2026-11-20').querySelectorAll<HTMLElement>(
      '.tend-month-marktitle',
    )].map((el) => el.textContent);
    expect(day20).not.toContain('计划日与截止日不同');
    expect(day20).toHaveLength(0);
  });
});

describe('点日期下钻（F-56）', () => {
  it('点格子展开该日任务列表，结果与该日格内条目一致', async () => {
    const { root } = await mountMonth();
    const drill = root.querySelector<HTMLElement>('.tend-month-drill')!;
    expect(drill.hidden).toBe(true);

    cell(root, '2026-11-12').click();
    await flush();
    expect(drill.hidden).toBe(false);
    expect(drill.getAttribute('data-tend-month-drill')).toBe('');
    expect(root.querySelector('.tend-month-drilltitle')?.textContent).toBe('11月12日 周四');
    expect(root.querySelector('.tend-month-drillsummary')?.textContent).toBe(
      '共 3 项 · 已完成 0',
    );
    expect(drillTitles(root)).toHaveLength(3);
    expect(drillTitles(root)).toEqual(
      expect.arrayContaining(['十二号第一条', '十二号第二条', '十二号第三条']),
    );
    // 被点中的格子有选中态
    expect(cell(root, '2026-11-12').classList.contains('tend-month-cell-selected')).toBe(true);
  });

  it('下钻别的日期会换成那一天的任务', async () => {
    const { root } = await mountMonth();
    cell(root, '2026-11-12').click();
    await flush();
    cell(root, '2026-11-05').click();
    await flush();
    expect(root.querySelector('.tend-month-drilltitle')?.textContent).toBe('11月5日 周四');
    expect(drillTitles(root)).toEqual(['五号已完成']);
    expect(root.querySelector('.tend-month-drillsummary')?.textContent).toBe(
      '共 1 项 · 已完成 1',
    );
  });

  it('再点一次同一格收起，收起按钮也能收起', async () => {
    const { root } = await mountMonth();
    cell(root, '2026-11-12').click();
    await flush();
    cell(root, '2026-11-12').click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-month-drill')!.hidden).toBe(true);

    cell(root, '2026-11-12').click();
    await flush();
    root.querySelector<HTMLElement>('[data-tend-month-drill-close]')!.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-month-drill')!.hidden).toBe(true);
  });

  it('没有任务的那天下钻给空态，不编造任务', async () => {
    const { root } = await mountMonth();
    cell(root, '2026-11-07').click();
    await flush();
    expect(root.querySelector('.tend-month-drillsummary')?.textContent).toBe(
      '共 0 项 · 已完成 0',
    );
    expect(root.querySelector('.tend-month-drilempty')).not.toBeNull();
    expect(drillTitles(root)).toHaveLength(0);
  });

  it('下钻里勾选会经 Repository 写回，统计随之更新', async () => {
    const { root, repo, port } = await mountMonth();
    cell(root, '2026-11-12').click();
    await flush();
    const row = [...root.querySelectorAll<HTMLElement>('.tend-month-row')].find(
      (el) => el.querySelector('.tend-month-rowtitle')?.textContent === '十二号第一条',
    );
    expect(row).toBeTruthy();
    row!.querySelector<HTMLElement>('.tend-month-cb')!.click();
    await flush();

    const line = (port.peek(INBOX) ?? '')
      .split('\n')
      .find((text) => text.includes('十二号第一条'));
    expect(line).toContain('- [x]');
    const task = (await repo.listTasks()).find((item) => item.title === '十二号第一条');
    expect(task?.status).toBe('done');
    expect(root.querySelector('.tend-month-meta')?.textContent).toBe('本月 2 / 8');
    expect(root.querySelector('.tend-month-drillsummary')?.textContent).toBe(
      '共 3 项 · 已完成 1',
    );
  });

  it('翻月会收起下钻，不留上个月的任务', async () => {
    const { root } = await mountMonth();
    cell(root, '2026-11-12').click();
    await flush();
    root.querySelector<HTMLElement>('[data-tend-month-next]')!.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-month-drill')!.hidden).toBe(true);
    expect(drillTitles(root)).toHaveLength(0);
  });
});
