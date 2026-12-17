// @vitest-environment jsdom
/**
 * 日历视图（F-61–F-65）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 月/周/日三档切换会真正换数据（不是只改选中样式）；
 * - 三源（任务 📅 / 便签 date / #里程碑）同时出现且标记不同类型；
 * - 今日高亮按真实今天，不是写死的 12 号 / 周四；
 * - 周模式 7 张日卡、日模式时间块与「未定时」；
 * - 点条目调用宿主 revealLine 且行号正确（F-65），点日期下钻到日模式；
 * - Repository.onChange 后日历自动刷新。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

// 2026-11-11 是周三：故意不用 12 号 / 周四，避免“写死”巧合掩盖 bug。
const NOW = new Date(2026, 10, 11, 9, 30, 0);
const TODAY = '2026-11-11';
const INBOX = 'Tend/收件箱.md';
const PROJECT = 'Tend/项目/甲项目.md';

const TASKS = `# 收件箱

- [ ] 十一号的任务 #Q1 📅 ${TODAY} ⏱ 30m
- [ ] 十二号的任务 #Q2 📅 2026-11-12
- [ ] 无日期任务 #Q1
- [ ] 十一号的里程碑 #里程碑 #Q2 📅 ${TODAY}
- [x] 完成的里程碑 #里程碑 #Q3 ✅ 2026-11-10 📅 2026-11-10
- [ ] 项目里的任务 #Q1 #项目/甲项目 📅 2026-11-13
`;

const PROJECT_FILE = `---
tend: project
name: 甲项目
tag: 甲项目
color: "#C2410C"
status: active
---
甲项目的目标说明
`;

function noteFile(date: string, start: string, duration: number, body: string): string {
  return `---
tend: note
date: ${date}
start: "${start}"
duration: ${duration}
color: sand
---
${body}
`;
}

const NOTE_A = noteFile(TODAY, '09:00', 60, '今天的便签');
const NOTE_B = noteFile(TODAY, '15:30', 45, '下午的便签');
const NOTE_C = noteFile('2026-11-12', '10:00', 30, '明天的便签');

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
let current = new Date(NOW.getTime());
let revealCalls: Array<{ path: string; line: number }> = [];

async function mountCalendar(options: { reveal?: boolean } = {}): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  const port = new MemoryVaultPort({
    [INBOX]: TASKS,
    [PROJECT]: PROJECT_FILE,
    'Tend/便签/2026-11-11-0900.md': NOTE_A,
    'Tend/便签/2026-11-11-1530.md': NOTE_B,
    'Tend/便签/2026-11-12-1000.md': NOTE_C,
  });
  current = new Date(NOW.getTime());
  const repo = new MarkdownTendRepository({ port, now: () => current });
  await repo.initialize();

  revealCalls = [];
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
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
    initialView: 'calendar',
  });
  await flush();
  return { repo, port, root: shell.root };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function mode(root: HTMLElement, value: 'month' | 'week' | 'day'): void {
  root.querySelector<HTMLElement>(`[data-tend-calendar-mode="${value}"]`)!.click();
}

function entries(root: HTMLElement, date: string): string[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      `[data-tend-calendar-day="${date}"] [data-tend-calendar-entry]`,
    ),
  ].map((el) => el.querySelector('.tend-calendar-entrytitle')?.textContent ?? '');
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('三源聚合渲染（F-61 / 验收）', () => {
  it('月模式同时出现任务、便签、里程碑，且类型标记不同', async () => {
    const { root } = await mountCalendar();
    // 11 号有 4 条：格内最多 2 条 + `+2`，所以计数徽章是 4。
    const cell = root.querySelector<HTMLElement>(`[data-tend-calendar-day="${TODAY}"]`)!;
    expect(cell.querySelector('.tend-calendar-daycount')?.textContent).toBe('4');
    expect(cell.querySelector('.tend-calendar-more')?.textContent).toBe('+2');

    const titles = entries(root, TODAY);
    expect(titles).toEqual(expect.arrayContaining(['今天的便签', '下午的便签']));

    // 页头不再有图例 / 说明行：三类条目仍靠格内色点与 data 属性区分。
    expect(root.querySelector('[data-tend-calendar-legend]')).toBeNull();
    const monthKinds = new Set(
      [...root.querySelectorAll<HTMLElement>('[data-tend-calendar-entry]')].map((el) =>
        el.getAttribute('data-tend-calendar-kind'),
      ),
    );
    expect(monthKinds).toEqual(new Set(['task', 'note', 'milestone']));

    // 下钻到当天后三类条目都出现（格内预览受 3 条上限约束）。
    cell.click();
    await flush();
    const dayKinds = new Set(
      [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentry')].map((el) =>
        el.getAttribute('data-tend-calendar-kind'),
      ),
    );
    expect(dayKinds).toEqual(new Set(['task', 'note', 'milestone']));
    expect(
      [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentrytitle')].map(
        (el) => el.textContent,
      ),
    ).toContain('十一号的任务');

    // 页头明确可见显示日期 / 范围，而不只是 aria-label / data 属性。
    expect(
      root.querySelector('[data-tend-calendar-daterange]')?.textContent,
    ).toBe('2026-11-11 周三 · 今天');

    // 页头不再有旧的小字 / 标题图标 / 今天按钮。
    expect(root.querySelector('.tend-calendar-sub')).toBeNull();
    expect(root.querySelector('.tend-calendar-titleico')).toBeNull();
    expect(root.querySelector('[data-tend-calendar-today]')).toBeNull();
    expect(root.querySelectorAll('.tend-calendar-segbtn')).toHaveLength(3);
  });

  it('无日期任务不进任何一天', async () => {
    const { root } = await mountCalendar();
    const all = [...root.querySelectorAll<HTMLElement>('.tend-calendar-entrytitle')].map(
      (el) => el.textContent,
    );
    expect(all).not.toContain('无日期任务');
  });
});

describe('月/周/日切换（F-61）', () => {
  it('切换后重绘不同结构，选中态可见且真的换了数据', async () => {
    const { root } = await mountCalendar();
    const monthBtn = root.querySelector<HTMLElement>('[data-tend-calendar-mode="month"]')!;
    expect(monthBtn.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.tend-calendar-grid')).not.toBeNull();

    mode(root, 'week');
    await flush();
    expect(root.querySelector('.tend-calendar-grid')).toBeNull();
    expect(root.querySelectorAll('.tend-calendar-daycard')).toHaveLength(7);
    expect(
      root.querySelector('[data-tend-calendar-mode="week"]')!.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      root.querySelector('[data-tend-calendar-mode="month"]')!.getAttribute('aria-pressed'),
    ).toBe('false');

    mode(root, 'day');
    await flush();
    expect(root.querySelectorAll('.tend-calendar-daycard')).toHaveLength(0);
    expect(root.querySelector('.tend-calendar-dayview')).not.toBeNull();
    expect(root.querySelector('.tend-calendar')!.getAttribute('data-tend-calendar-view')).toBe(
      `day:${TODAY}`,
    );
    expect(root.querySelector('[data-tend-calendar-daterange]')?.textContent).toBe(
      '2026-11-11 周三 · 今天',
    );
  });

  it('翻页在三种模式都改变真实范围', async () => {
    const { root } = await mountCalendar();
    const title = (): string =>
      root.querySelector('.tend-calendar')?.getAttribute('data-tend-calendar-range') ?? '';
    expect(title()).toBe('2026 年 11 月');
    root.querySelector<HTMLElement>('[data-tend-calendar-next]')!.click();
    await flush();
    expect(title()).toBe('2026 年 12 月');

    mode(root, 'day');
    await flush();
    root.querySelector<HTMLElement>('[data-tend-calendar-next]')!.click();
    await flush();
    expect(title()).toBe('2026-11-12 周四');

    // 没有「今天」按钮：翻页回到当天即可（11-12 的上一天是 11-11）。
    root.querySelector<HTMLElement>('[data-tend-calendar-prev]')!.click();
    await flush();
    expect(title()).toBe('2026-11-11 周三 · 今天');
  });
});

describe('今日高亮（F-62 / F-63）', () => {
  it('月模式只高亮真实今天，不是 12 号', async () => {
    const { root } = await mountCalendar();
    const todayCells = root.querySelectorAll('.tend-calendar-cell-today');
    expect(todayCells).toHaveLength(1);
    expect(todayCells[0].getAttribute('data-tend-calendar-day')).toBe(TODAY);
    expect(
      root
        .querySelector('[data-tend-calendar-day="2026-11-12"]')!
        .classList.contains('tend-calendar-cell-today'),
    ).toBe(false);
  });

  it('周模式今天列是周三（索引 2），不是写死的周四', async () => {
    const { root } = await mountCalendar();
    mode(root, 'week');
    await flush();
    const cards = [...root.querySelectorAll<HTMLElement>('.tend-calendar-daycard')];
    expect(cards).toHaveLength(7);
    const todayCards = root.querySelectorAll('.tend-calendar-daycard-today');
    expect(todayCards).toHaveLength(1);
    expect(todayCards[0].getAttribute('data-tend-calendar-weekday')).toBe(TODAY);
    expect(cards[3].classList.contains('tend-calendar-daycard-today')).toBe(false);
    expect(cards.map((card) => card.getAttribute('data-tend-calendar-weekday'))).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
    ]);
  });
});

describe('日模式时间块（F-64）', () => {
  it('便签按 start 分块，任务进未定时，不出现原型写死文案', async () => {
    const { root } = await mountCalendar();
    mode(root, 'day');
    await flush();

    const blocks = [...root.querySelectorAll<HTMLElement>('.tend-calendar-block')];
    const hours = blocks.map((block) => block.getAttribute('data-tend-calendar-block'));
    expect(hours).toContain('09:00');
    expect(hours).toContain('15:00');
    expect(hours).toContain('untimed');
    // 只画有数据的钟点，不补 24 小时
    expect(hours).not.toContain('00:00');
    expect(hours).not.toContain('12:00');

    const untimed = root.querySelector<HTMLElement>('[data-tend-calendar-block="untimed"]')!;
    const untimedTitles = [...untimed.querySelectorAll('.tend-calendar-dayentrytitle')].map(
      (el) => el.textContent,
    );
    expect(untimedTitles.sort()).toEqual(['十一号的里程碑', '十一号的任务'].sort());

    const body = root.querySelector('.tend-calendar-body')?.textContent ?? '';
    expect(body).not.toContain('原型对齐');
    expect(body).not.toContain('周例会');
  });

  it('没有数据的一天显示空态，不编造条目', async () => {
    const { root } = await mountCalendar();
    mode(root, 'day');
    await flush();
    // 11-11 → 11-20：预览测试数据在这天没有任何条目。
    for (let i = 0; i < 9; i++) {
      root.querySelector<HTMLElement>('[data-tend-calendar-next]')!.click();
      await flush();
    }
    expect(
      root.querySelector('.tend-calendar')?.getAttribute('data-tend-calendar-range'),
    ).toBe('2026-11-20 周五');
    const empty = root.querySelector<HTMLElement>('[data-tend-calendar-empty]');
    expect(empty).not.toBeNull();
    expect(root.querySelectorAll('.tend-calendar-dayentry')).toHaveLength(0);
  });
});

describe('点条目跳源笔记 / 点日期下钻（F-65）', () => {
  it('点任务条目调用 revealLine，路径与行号来自源笔记索引', async () => {
    const { root } = await mountCalendar();
    mode(root, 'day');
    await flush();
    const target = [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentry')].find(
      (el) => el.querySelector('.tend-calendar-dayentrytitle')?.textContent === '十一号的任务',
    )!;
    expect(target).toBeTruthy();
    target.click();
    await flush();

    // TASKS 第 0 行是 `# 收件箱`，任务行在索引里的 0-based 行号应为 2。
    expect(revealCalls).toHaveLength(1);
    expect(revealCalls[0]).toEqual({ path: INBOX, line: 2 });
  });

  it('点便签条目定位到便签文件（frontmatter 第 0 行）', async () => {
    const { root } = await mountCalendar();
    mode(root, 'day');
    await flush();
    const target = [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentry')].find(
      (el) => el.querySelector('.tend-calendar-dayentrytitle')?.textContent === '今天的便签',
    )!;
    target.click();
    await flush();
    expect(revealCalls).toEqual([
      { path: 'Tend/便签/2026-11-11-0900.md', line: 0 },
    ]);
  });

  it('日模式点条目同样跳转，并带上任务行号', async () => {
    const { root } = await mountCalendar();
    mode(root, 'day');
    await flush();
    const rows = [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentry')];
    const row = rows.find(
      (el) => el.querySelector('.tend-calendar-dayentrytitle')?.textContent === '十一号的任务',
    )!;
    row.click();
    await flush();
    expect(revealCalls[0]).toEqual({ path: INBOX, line: 2 });
  });

  it('点日期下钻到日模式，内容与该日数据一致', async () => {
    const { root } = await mountCalendar();
    root.querySelector<HTMLElement>('[data-tend-calendar-day="2026-11-12"]')!.click();
    await flush();
    expect(root.querySelector('.tend-calendar')!.getAttribute('data-tend-calendar-view')).toBe(
      'day:2026-11-12',
    );
    expect(
      root.querySelector('.tend-calendar')?.getAttribute('data-tend-calendar-range'),
    ).toBe('2026-11-12 周四');
    expect(root.querySelector('[data-tend-calendar-daterange]')?.textContent).toBe(
      '2026-11-12 周四',
    );
    const titles = [...root.querySelectorAll('.tend-calendar-dayentrytitle')].map(
      (el) => el.textContent,
    );
    expect(titles.sort()).toEqual(['十二号的任务', '明天的便签'].sort());
  });

  it('宿主未提供 revealLine 时给提示，不静默失败', async () => {
    const { root } = await mountCalendar({ reveal: false });
    mode(root, 'day');
    await flush();
    const target = [...root.querySelectorAll<HTMLElement>('.tend-calendar-dayentry')].find(
      (el) => el.querySelector('.tend-calendar-dayentrytitle')?.textContent === '十一号的任务',
    )!;
    target.click();
    await flush();
    expect(document.body.textContent).toContain('当前宿主不支持定位');
    expect(revealCalls).toHaveLength(0);
  });
});

describe('订阅 onChange', () => {
  it('仓库变更后日历自动重绘（新任务出现在对应日期）', async () => {
    const { root, repo } = await mountCalendar();
    expect(entries(root, '2026-11-14')).toEqual([]);

    await repo.createTask({ title: '新加的任务', dueDate: '2026-11-14' });
    await flush();

    expect(entries(root, '2026-11-14')).toContain('新加的任务');
  });
});
