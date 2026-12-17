// @vitest-environment jsdom
/**
 * 周待办视图（F-44–F-50）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 标题用真实 ISO 周数 / 日期区间 / 本周项数，今天列按真实日期高亮；
 * - 翻页只渲染该周真实任务（不生成占位），「今天」回到含今天的一周；
 * - 卡片跨列拖拽经 Repository 写回 `⏳`，先翻周再拖也写成目标那天；
 * - 列底 ＋ 真正 createTask，并把 `⏳` 设成该列日期；
 * - 无 `📅`/`⏳` 的任务不出现在任何列；
 * - 冲突时给 Toast，不静默覆盖。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

// 2026-11-11 是周三：故意不用周四，避免「今天 = 第 4 列」的巧合掩盖写死索引的 bug。
const NOW = new Date(2026, 10, 11, 9, 30, 0);
const TODAY = '2026-11-11';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 周一的排期 #Q2 ⏳ 2026-11-09 ⏱ 30m
- [ ] 计划日与截止日不同 #Q2 ⏳ ${TODAY} 📅 2026-11-13 ⏱ 25m
- [ ] 只看截止日 #Q3 📅 2026-11-12 ⏱ 15m
- [x] 周一已完成 #Q4 ⏳ 2026-11-09 ✅ 2026-11-09
- [ ] 无日期任务 #Q1
- [ ] 下周任务 #Q1 ⏳ 2026-11-16
- [ ] 项目里的周三 #Q1 #项目/晨间工作台 ⏳ 2026-11-11 ⏱ 45m
`;

const PROJECTS: Record<string, string> = {
  'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
---
晨间工作台
`,
};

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
let port: MemoryVaultPort | null = null;
let current = new Date(NOW.getTime());

async function mountWeek(files: Record<string, string> = {}): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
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
    initialView: 'week',
  });
  await flush();
  return { repo, port, root: shell.root };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function column(root: HTMLElement, date: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(`.tend-week-col[data-tend-week-col="${date}"]`);
  if (!el) throw new Error(`找不到列：${date}`);
  return el;
}

function titlesInColumn(root: HTMLElement, date: string): string[] {
  return [...column(root, date).querySelectorAll<HTMLElement>('.tend-week-cardtitle')].map(
    (el) => el.textContent ?? '',
  );
}

function allTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-week-cardtitle')].map(
    (el) => el.textContent ?? '',
  );
}

function cardByTitle(root: HTMLElement, title: string): HTMLElement {
  const card = [...root.querySelectorAll<HTMLElement>('.tend-week-card')].find(
    (el) => el.querySelector('.tend-week-cardtitle')?.textContent === title,
  );
  if (!card) throw new Error(`找不到任务卡：${title}`);
  return card;
}

function drag(card: HTMLElement, target: HTMLElement): void {
  const dataTransfer = {
    data: {} as Record<string, string>,
    effectAllowed: 'all',
    dropEffect: 'none',
    setData(type: string, value: string) {
      this.data[type] = value;
    },
    getData(type: string) {
      return this.data[type] ?? '';
    },
  };
  card.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }));
  target.dispatchEvent(
    Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer }),
  );
  target.dispatchEvent(
    Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }),
  );
}

function toastText(root: HTMLElement): string {
  return root.ownerDocument.querySelector('.tend-toast')?.textContent ?? '';
}

function lineOf(vault: MemoryVaultPort, title: string): string {
  return (vault.peek(INBOX) ?? '').split('\n').find((line) => line.includes(title)) ?? '';
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  port = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('周标题与七列（F-44 / F-46）', () => {
  it('标题是真实 ISO 周数、日期区间与项数', async () => {
    const { root } = await mountWeek();
    expect(root.querySelector('.tend-week-range')?.textContent).toBe('第 46 周 · 11/09 – 11/15');
    // 本周 5 条有日期的任务（下周任务、无日期任务都不算）
    expect(root.querySelector('.tend-week-meta')?.textContent).toBe('本周 5 项');
    expect(root.querySelector('.tend-week')?.getAttribute('data-tend-week-start')).toBe(
      '2026-11-09',
    );
  });

  it('七列都是真实日期，只有今天（周三）列高亮', async () => {
    const { root } = await mountWeek();
    const cols = [...root.querySelectorAll<HTMLElement>('.tend-week-col')];
    expect(cols).toHaveLength(7);
    expect(cols.map((el) => el.getAttribute('data-tend-week-col'))).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
    ]);
    const todayCols = cols.filter((el) => el.classList.contains('tend-week-col-today'));
    expect(todayCols).toHaveLength(1);
    expect(todayCols[0].getAttribute('data-tend-week-col')).toBe(TODAY);
    // 今日列只靠暖底高亮，列头不插「今天」。
    expect(todayCols[0].querySelector('.tend-week-todaybadge')).toBeNull();
    expect(todayCols[0].querySelector('.tend-week-colweekday')?.textContent).not.toContain('今天');
    // 今天不是第 4 列
    expect(cols.findIndex((el) => el.classList.contains('tend-week-col-today'))).toBe(2);
  });

  it('列头是「周X 日号」再加条数，不含月', async () => {
    const { root } = await mountWeek();
    const col = column(root, TODAY);
    expect(col.querySelector('.tend-week-colweekday')?.textContent).toBe('周三 11');
    expect(col.querySelector('.tend-week-coldate')).toBeNull();
    expect(col.querySelector('.tend-week-colcount')?.textContent).toBe('2');
    expect(column(root, '2026-11-15').querySelector('.tend-week-colcount')?.textContent).toBe('0');
  });
});

describe('落列口径（F-46 / F-49）', () => {
  it('⏳ 优先，无 ⏳ 才用 📅，无日期任务不出现在任何列', async () => {
    const { root } = await mountWeek();
    // 有 ⏳ 11-11 与 📅 11-13：应落在 11-11
    expect(titlesInColumn(root, TODAY)).toContain('计划日与截止日不同');
    expect(titlesInColumn(root, '2026-11-13')).not.toContain('计划日与截止日不同');
    // 只有 📅：落在 11-12
    expect(titlesInColumn(root, '2026-11-12')).toContain('只看截止日');
    // 无日期任务：哪一列都没有
    expect(allTitles(root)).not.toContain('无日期任务');
  });

  it('卡片只留标题与「本周 / 今天」，象限、项目与估时收进 title 提示', async () => {
    const { root } = await mountWeek();
    const card = cardByTitle(root, '项目里的周三');
    // 原型事件块不铺 token：可见子节点只有标题行 + 本周/今天。
    expect(card.querySelector('.tend-week-pill')).toBeNull();
    expect(card.querySelector('.tend-week-cardinfo')).toBeNull();
    expect(card.querySelector('.tend-week-cardtitle')?.textContent).toBe('项目里的周三');
    expect(card.querySelector('.tend-week-cardwhen')?.textContent).toBe('今天');
    // 信息没丢：象限、项目、估时都还在 title 提示里。
    const title = card.getAttribute('title') ?? '';
    expect(title).toContain('重要 · 紧急');
    expect(title).toContain('项目：晨间工作台');
    expect(title).toContain('估时 45m');
    expect(card.getAttribute('draggable')).toBe('true');
  });

  it('只看截止日落列的卡片在 title 里标出「按截止日落列」', async () => {
    const { root } = await mountWeek();
    const card = cardByTitle(root, '只看截止日');
    expect(card.getAttribute('data-tend-week-source')).toBe('due');
    expect(card.querySelector('.tend-week-pill-due')).toBeNull();
    expect(card.getAttribute('title')).toContain('按截止日（📅）落列');
  });
});

describe('翻页（F-45 / F-49）', () => {
  it('下一周只显示该周真实任务，不生成占位', async () => {
    const { root } = await mountWeek();
    root.querySelector<HTMLElement>('[data-tend-week-next]')!.click();
    await flush();
    expect(root.querySelector('.tend-week-range')?.textContent).toBe('第 47 周 · 11/16 – 11/22');
    expect(root.querySelector('.tend-week-meta')?.textContent).toBe('本周 1 项');
    expect(allTitles(root)).toEqual(['下周任务']);
    // 今天不在这一周，不亮
    expect(root.querySelectorAll('.tend-week-col-today')).toHaveLength(0);
  });

  it('翻到没有任务的一周，每列都是空列，没有「例行事项」', async () => {
    const { root } = await mountWeek();
    for (let i = 0; i < 3; i++) root.querySelector<HTMLElement>('[data-tend-week-next]')!.click();
    await flush();
    expect(allTitles(root)).toHaveLength(0);
    expect(root.querySelectorAll('.tend-week-colempty')).toHaveLength(7);
    expect(root.textContent).not.toContain('例行');
  });

  it('上一周与「今天」按钮', async () => {
    const { root } = await mountWeek();
    root.querySelector<HTMLElement>('[data-tend-week-prev]')!.click();
    await flush();
    expect(root.querySelector('.tend-week-range')?.textContent).toBe('第 45 周 · 11/02 – 11/08');
    root.querySelector<HTMLElement>('[data-tend-week-today]')!.click();
    await flush();
    expect(root.querySelector('.tend-week-range')?.textContent).toBe('第 46 周 · 11/09 – 11/15');
    expect(
      column(root, TODAY).classList.contains('tend-week-col-today'),
    ).toBe(true);
  });
});

describe('拖拽改期（F-50）', () => {
  it('跨列拖拽把 ⏳ 改成目标列日期', async () => {
    const { root, port: vault } = await mountWeek();
    drag(cardByTitle(root, '只看截止日'), column(root, '2026-11-14'));
    await flush();

    expect(lineOf(vault, '只看截止日')).toContain('⏳ 2026-11-14');
    // 原来的 📅 保留，只换日期 token
    expect(lineOf(vault, '只看截止日')).toContain('📅 2026-11-12');
    expect(titlesInColumn(root, '2026-11-14')).toContain('只看截止日');
    expect(titlesInColumn(root, '2026-11-12')).not.toContain('只看截止日');
  });

  it('先翻到下一周再拖，日期写成该周目标列那天', async () => {
    const { root, port: vault } = await mountWeek();
    root.querySelector<HTMLElement>('[data-tend-week-next]')!.click();
    await flush();
    drag(cardByTitle(root, '下周任务'), column(root, '2026-11-20'));
    await flush();
    expect(lineOf(vault, '下周任务')).toContain('⏳ 2026-11-20');
    expect(titlesInColumn(root, '2026-11-20')).toContain('下周任务');
    expect(root.querySelector('.tend-week-meta')?.textContent).toBe('本周 1 项');
  });

  it('拖回同一列不写回', async () => {
    const { root, port: vault } = await mountWeek();
    const before = vault.peek(INBOX);
    drag(cardByTitle(root, '周一的排期'), column(root, '2026-11-09'));
    await flush();
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('写回冲突时 Toast 提示，不静默覆盖', async () => {
    const { root, port: vault } = await mountWeek();
    vault.externalEditBeforeRead = (path, content) =>
      path === INBOX
        ? content.replace('- [ ] 周一的排期', '- [ ] 周一的排期（外部改动）')
        : null;
    drag(cardByTitle(root, '周一的排期'), column(root, '2026-11-13'));
    await flush();
    expect(toastText(root)).toContain('失败');
    expect(vault.peek(INBOX)).toContain('周一的排期（外部改动）');
  });
});

describe('列底添加（F-48）', () => {
  it('＋ 打开就地输入，回车创建任务并把 ⏳ 设成该列日期', async () => {
    const { root, port: vault } = await mountWeek();
    column(root, '2026-11-14').querySelector<HTMLElement>('[data-tend-week-add]')!.click();
    await flush();

    const input = column(root, '2026-11-14').querySelector<HTMLInputElement>(
      '[data-tend-week-quick="2026-11-14"]',
    );
    expect(input).not.toBeNull();
    input!.value = '周六买菜';
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    const line = lineOf(vault, '周六买菜');
    expect(line).toContain('⏳ 2026-11-14');
    expect(titlesInColumn(root, '2026-11-14')).toContain('周六买菜');
    // 输入框收起
    expect(
      column(root, '2026-11-14').querySelector('[data-tend-week-quick]'),
    ).toBeNull();
  });

  it('快速输入支持 /q1 与 /30m', async () => {
    const { root, port: vault } = await mountWeek();
    column(root, '2026-11-15').querySelector<HTMLElement>('[data-tend-week-add]')!.click();
    await flush();
    const input = column(root, '2026-11-15').querySelector<HTMLInputElement>(
      '[data-tend-week-quick="2026-11-15"]',
    )!;
    input.value = '周日的整理 /q1 /30m';
    column(root, '2026-11-15')
      .querySelector<HTMLElement>('[data-tend-week-quicksave="2026-11-15"]')!
      .click();
    await flush();
    const line = lineOf(vault, '周日的整理');
    expect(line).toContain('#Q1');
    expect(line).toContain('⏱ 30m');
    expect(line).toContain('⏳ 2026-11-15');
  });

  it('空标题不创建任务并提示', async () => {
    const { root, port: vault } = await mountWeek();
    const before = vault.peek(INBOX);
    column(root, '2026-11-14').querySelector<HTMLElement>('[data-tend-week-add]')!.click();
    await flush();
    column(root, '2026-11-14')
      .querySelector<HTMLElement>('[data-tend-week-quicksave="2026-11-14"]')!
      .click();
    await flush();
    expect(vault.peek(INBOX)).toBe(before);
    expect(toastText(root)).toContain('标题');
  });
});

describe('勾选（顺手可用）', () => {
  it('点卡片写回 - [x]，仍留在原列', async () => {
    const { root, port: vault } = await mountWeek();
    cardByTitle(root, '周一的排期').click();
    await flush();
    expect(lineOf(vault, '周一的排期')).toContain('- [x]');
    expect(titlesInColumn(root, '2026-11-09')).toContain('周一的排期');
  });
});
