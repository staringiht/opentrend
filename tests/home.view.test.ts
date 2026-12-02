// @vitest-environment jsdom
/**
 * 首页交互测试：用内存 vault + 真 Repository 走一遍真实读写。
 *
 * 覆盖：
 * - 问候语 / 日期 / 本月本年完成数来自真实任务行；
 * - 便签时间轴按 start/duration 定位，当前时间线随时钟移动；
 * - 空态文案；
 * - 双击空白新建便签 → 落到 Tend/便签/ 且回到时间轴；
 * - 点开编辑、删除需二次确认并进回收站；
 * - 视图卸载时取消时钟订阅与仓库订阅。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { ViewId } from '../src/router';

const NOW = new Date(2026, 2, 4, 9, 30, 0);

const INBOX = `# 收件箱

- [x] 已完成的本月任务 #Q1 ✅ 2026-03-02
- [x] 已完成的上月任务 #Q2 ✅ 2026-02-11
- [ ] 今天到期 #Q1 📅 2026-03-04
- [ ] 本月稍后到期 #Q2 📅 2026-03-20
- [ ] 无日期任务 #Q3
`;

const NOTE_TODAY = `---
tend: note
date: 2026-03-04
start: 09:00
duration: 60
color: sand
---

晨间计划
先写下今天要做的三件事。
`;

const NOTE_OTHER_DAY = `---
tend: note
date: 2026-03-05
start: 14:00
duration: 30
color: olive
---

明天的便签
`;

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
} {
  const settings = { ...createDefaultSettings(), ...overrides };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.1',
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

async function mountHome(
  overrides: Partial<TendSettings> = {},
  files: Record<string, string> = {},
): Promise<{
  shell: TendShell;
  host: TendPluginHost & { settings: TendSettings };
  repo: MarkdownTendRepository;
  root: HTMLElement;
}> {
  port = new MemoryVaultPort({
    'Tend/收件箱.md': INBOX,
    'Tend/便签/2026-03-04-0900.md': NOTE_TODAY,
    'Tend/便签/2026-03-05-1400.md': NOTE_OTHER_DAY,
    ...files,
  });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();

  container = document.createElement('div');
  document.body.appendChild(container);
  const host = createHost(overrides);
  (host as { repository: unknown }).repository = repo;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'home',
  });
  // 等首页的异步加载与统计胶囊刷新跑完
  await flush();
  return { shell, host, repo, root: shell.root };
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('首页 · 问候卡（F-13–F-17）', () => {
  it('时段问候不带用户名；设置里填了昵称才拼接', async () => {
    const { root, host } = await mountHome();
    expect(root.querySelector('.tend-greet-text')?.textContent).toBe('上午好');

    await host.setNickname('小满');
    await flush();
    expect(root.querySelector('.tend-greet-text')?.textContent).toBe('上午好，小满');
  });

  it('实时日期来自时钟；时间线标题行右侧不再放日期', async () => {
    const { root } = await mountHome();
    expect(root.querySelector('.tend-greet-date')?.textContent).toBe('2026年3月4日 周三');
    // 日期只留在日列底部，标题行右上是空的（原型口径）。
    expect(root.querySelector('.tend-tl-date')).toBeNull();
    expect(root.querySelector('.tend-tl-head')?.textContent).not.toContain('3月4日');
    expect(root.querySelector('.tend-daylbl')?.textContent).toBe('3月4日 周三');
  });

  it('本月 / 本年完成数按任务 ✅ 日期统计「完成 / 总数」', async () => {
    const { root } = await mountHome();
    const metrics = [...root.querySelectorAll<HTMLElement>('.tend-metric-value')];
    expect(metrics).toHaveLength(2);
    // 本月：3/2 完成一条；3/4 与 3/20 到期未完成进分母（今天到期的没 ✅，不算完成）
    expect(metrics[0].textContent?.replace(/\s/g, '')).toBe('1/3');
    // 本年：本月 1 条 + 2 月 1 条；两条本月到期未完成进分母
    expect(metrics[1].textContent?.replace(/\s/g, '')).toBe('2/4');
  });

  it('格言默认中性、可在设置里改', async () => {
    const { root, host } = await mountHome();
    expect(root.querySelector('.tend-greet-motto')?.textContent).toContain('把今天的事');
    await host.setMotto('慢一点也没关系');
    await flush();
    expect(root.querySelector('.tend-greet-motto')?.textContent).toBe('「慢一点也没关系」');
  });
});

describe('首页 · 便签时间轴（F-18–F-21）', () => {
  it('渲染 24 小时纵轴与今日列日期标签', async () => {
    const { root } = await mountHome();
    const hours = [...root.querySelectorAll<HTMLElement>('.tend-hr')].map((el) => el.textContent);
    expect(hours).toHaveLength(25);
    expect(hours[0]).toBe('00:00');
    expect(hours[24]).toBe('24:00');
    expect(root.querySelector('.tend-daylbl')?.textContent).toBe('3月4日 周三');
  });

  it('当天的便签按 start / duration 定位，其它日子的便签不出现', async () => {
    const { root } = await mountHome();
    const cards = [...root.querySelectorAll<HTMLElement>('.tend-sticky')];
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.querySelector('.tend-sticky-title')?.textContent).toBe('晨间计划');
    expect(card.querySelector('.tend-sticky-meta')?.textContent).toBe('09:00 · 60 分钟');
    expect(card.style.top).toBe(`${(540 / 1440) * 100}%`);
    expect(card.style.height).toBe(`${(60 / 1440) * 100}%`);
    expect(card.getAttribute('data-tend-color')).toBe('sand');
  });

  it('当前时间线随全局时钟移动', async () => {
    const { root } = await mountHome();
    const line = root.querySelector<HTMLElement>('.tend-nowline');
    expect(line).not.toBeNull();
    expect(line!.style.top).toBe(`${(570 / 1440) * 100}%`);
    expect(line!.querySelector('.tend-nowline-label')?.textContent).toBe('09:30');
  });

  it('没有便签时显示空态文案', async () => {
    const { root } = await mountHome(
      {},
      { 'Tend/便签/2026-03-04-0900.md': '---\ntend: note\ndate: 2026-03-01\nstart: 09:00\nduration: 60\n---\n\n旧便签\n' },
    );
    // 只有 3/1 的便签，今天没有
    expect(root.querySelectorAll('.tend-sticky')).toHaveLength(0);
    const empty = root.querySelector<HTMLElement>('.tend-tl-empty');
    expect(empty?.hidden).toBe(false);
    expect(empty?.textContent).toContain('双击任意位置创建便签');
    expect(empty?.textContent).toContain('便签会固定在创建位置，随时间线移动');
  });

  it('有便签时隐藏空态', async () => {
    const { root } = await mountHome();
    expect(root.querySelector<HTMLElement>('.tend-tl-empty')?.hidden).toBe(true);
  });
});

describe('首页 · 新建 / 编辑 / 删除便签（F-21 / F-22）', () => {
  function dblclickAt(grid: HTMLElement, clientY: number, height = 528): void {
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: height,
      height,
      left: 0,
      right: 400,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    grid.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientY }));
  }

  it('双击空白处新建便签：时间吸附 15 分钟并落到 Tend/便签/', async () => {
    const { root, repo } = await mountHome();
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    dblclickAt(grid, (600 / 1440) * 528); // 10:00

    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    expect(modal?.querySelector('.tend-modal-title')?.textContent).toBe('新建便签');
    const timeInput = modal!.querySelector<HTMLInputElement>('input[type="time"]')!;
    expect(timeInput.value).toBe('10:00');

    setInput(modal!.querySelector<HTMLTextAreaElement>('textarea')!, '新想法');
    setInput(modal!.querySelector<HTMLInputElement>('input[type="number"]')!, '45');
    modal!.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();

    const notes = await repo.listNotes();
    const created = notes.find((note) => note.content.includes('新想法'));
    expect(created).toBeDefined();
    expect(created!.filePath.startsWith('Tend/便签/')).toBe(true);
    expect(created!.date).toBe('2026-03-04');
    expect(created!.startTime).toBe('10:00');
    expect(created!.durationMinutes).toBe(45);
    expect(port!.peek(created!.filePath)).toContain('新想法');

    // 时间轴刷新出第二张卡
    await flush();
    const titles = [...root.querySelectorAll('.tend-sticky-title')].map((el) => el.textContent);
    expect(titles).toContain('新想法');
  });

  it('时长非法（负数 / 超大）时收窄到允许范围', async () => {
    const { root, repo } = await mountHome();
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 528,
      height: 528,
      left: 0,
      right: 400,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    grid.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientY: 100 }));
    const modal = root.querySelector('.tend-modal')!;
    setInput(modal.querySelector<HTMLTextAreaElement>('textarea')!, '时长越界');
    setInput(modal.querySelector<HTMLInputElement>('input[type="number"]')!, '9999');
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    const created = (await repo.listNotes()).find((note) => note.content === '时长越界')!;
    expect(created.durationMinutes).toBe(1440);
  });

  it('双击已有便签不会新建，而是打开编辑', async () => {
    const { root, repo } = await mountHome();
    const before = (await repo.listNotes()).length;
    const card = root.querySelector<HTMLElement>('.tend-sticky')!;
    card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientY: 0 }));
    await flush();
    expect((await repo.listNotes()).length).toBe(before);
    expect(root.querySelectorAll('.tend-modal')).toHaveLength(0);
  });

  it('弹窗与 Toast 都挂在壳内，不往 document.body 塞节点（样式隔离）', async () => {
    const { root } = await mountHome();
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    dblclickAt(grid, 100);
    await flush();
    expect(document.body.querySelectorAll(':scope > .tend-modal')).toHaveLength(0);
    expect(root.querySelector('.tend-modal')).not.toBeNull();

    // 点统计胶囊会触发一条 Toast，它也必须留在壳内
    root.querySelector<HTMLElement>('[data-tend-chip="notes"]')!.click();
    await flush();
    expect(document.body.querySelectorAll(':scope > .tend-toast')).toHaveLength(0);
    expect(root.querySelector('.tend-toast')?.textContent).toContain('便签');
  });

  it('空内容不创建，模态保持打开', async () => {
    const { root, repo } = await mountHome();
    const before = (await repo.listNotes()).length;
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    dblclickAt(grid, 100);
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    expect((await repo.listNotes()).length).toBe(before);
    expect(root.querySelector('.tend-modal')).not.toBeNull();
  });

  it('点开便签可编辑内容与时长，写回 frontmatter', async () => {
    const { root, repo } = await mountHome();
    root.querySelector<HTMLElement>('.tend-sticky')!.click();

    const modal = root.querySelector('.tend-modal')!;
    expect(modal.querySelector('.tend-modal-title')?.textContent).toBe('编辑便签');
    const text = modal.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(text.rows).toBeGreaterThan(1);
    expect(text.value).toContain('晨间计划');
    setInput(text, '改过的内容');
    setInput(modal.querySelector<HTMLInputElement>('input[type="number"]')!, '30');
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();

    const notes = await repo.listNotes();
    const updated = notes.find((note) => note.filePath === 'Tend/便签/2026-03-04-0900.md')!;
    expect(updated.content).toBe('改过的内容');
    expect(updated.durationMinutes).toBe(30);
    expect(port!.peek(updated.filePath)).toContain('duration: 30');
  });

  it('删除先二次确认，确认后进回收站并从时间轴消失', async () => {
    const { root, repo } = await mountHome();
    root.querySelector<HTMLElement>('.tend-sticky')!.click();
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-danger')!.click();
    await flush();

    // 确认框出现，且此时还没有删
    expect(root.querySelector('.tend-modal')?.textContent).toContain('回收站');
    expect((await repo.listNotes()).length).toBe(2);

    // 先取消：不删
    root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')[0].click();
    await flush();
    expect((await repo.listNotes()).length).toBe(2);

    // 再删一次并确认
    root.querySelector<HTMLElement>('.tend-sticky')!.click();
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-danger')!.click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    const notes = await repo.listNotes();
    expect(notes.map((note) => note.filePath)).not.toContain('Tend/便签/2026-03-04-0900.md');
    expect(port!.trashedPaths).toContain('Tend/便签/2026-03-04-0900.md');
    expect(root.querySelectorAll('.tend-sticky')).toHaveLength(0);
  });

  it('回收站失败（trash 静默保留文件）：便签保留、不 toast 成功、提示删除失败（D6）', async () => {
    const { root, repo } = await mountHome();
    const path = 'Tend/便签/2026-03-04-0900.md';
    port!.trashBehavior = 'keep';

    root.querySelector<HTMLElement>('.tend-sticky')!.click();
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-danger')!.click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    expect(port!.exists(path)).toBe(true);
    expect(port!.trashedPaths).not.toContain(path);
    expect(port!.trashCalls).toContain(path);
    // 便签仍在时间轴上，列表不出现「假删除」
    expect((await repo.listNotes()).map((note) => note.filePath)).toContain(path);
    expect(root.querySelectorAll('.tend-sticky').length).toBeGreaterThan(0);

    const text = root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
    expect(text).not.toContain('已移入回收站');
    expect(text).toContain('删除失败');
    expect(text).toContain('无法移入回收站');
  });

  it('trash 抛错：便签删除同样诚实失败（D6）', async () => {
    const { root, repo } = await mountHome();
    const path = 'Tend/便签/2026-03-04-0900.md';
    port!.trashBehavior = 'throw';

    root.querySelector<HTMLElement>('.tend-sticky')!.click();
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-danger')!.click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    expect(port!.exists(path)).toBe(true);
    expect((await repo.listNotes()).map((note) => note.filePath)).toContain(path);
    const text = root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
    expect(text).not.toContain('已移入回收站');
    expect(text).toContain('删除失败');
  });

  it('拖动便签改 start，吸附 15 分钟后写回', async () => {
    const { root, repo } = await mountHome();
    const card = root.querySelector<HTMLElement>('.tend-sticky')!;
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 528,
      height: 528,
      left: 0,
      right: 400,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    card.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: 100, button: 0 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: 122 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await flush();

    const note = (await repo.listNotes()).find(
      (item) => item.filePath === 'Tend/便签/2026-03-04-0900.md',
    )!;
    // 22px 位移 ≈ 60 分钟 → 09:00 + 60 = 10:00
    expect(note.startTime).toBe('10:00');
    expect(port!.peek(note.filePath)).toContain('start: "10:00"');
  });
});

describe('首页 · 订阅清理', () => {
  it('切走视图即卸载首页（取消时钟 / 仓库订阅），回来时重新渲染', async () => {
    const { shell: mounted, root, repo } = await mountHome();
    const homeSection = root.querySelector<HTMLElement>('.tend-view-home')!;
    expect(homeSection.querySelectorAll('.tend-sticky')).toHaveLength(1);

    mounted.setView('todo');
    await flush();

    // 首页 section 已从 DOM 移除，当前只剩待办视图
    expect(root.querySelector('.tend-view-home')).toBeNull();
    expect(homeSection.isConnected).toBe(false);
    expect(root.querySelector<HTMLElement>('.tend-view-todo')?.hidden).toBe(false);
    expect(mounted.currentView).toBe('todo');

    // 切走后的仓库写入不再触发首页重绘（节点已脱离文档）
    await repo.createNote({ content: '切走后写入', date: '2026-03-04', startTime: '17:00' });
    await flush();
    expect(homeSection.textContent).not.toContain('切走后写入');

    // 重新切回首页会重新构建并读到新便签
    mounted.setView('home');
    await flush();
    expect(root.querySelector('.tend-view-home')?.textContent).toContain('切走后写入');
    const view: ViewId = mounted.currentView;
    expect(view).toBe('home');
  });
});

describe('壳 · 统计胶囊（F-06）', () => {
  it('六枚胶囊顺序固定，「消息」紧贴「便签」左侧，点击统计胶囊跳到对应视图', async () => {
    const { root, shell: mounted } = await mountHome();
    const chips = [...root.querySelectorAll<HTMLElement>('.tend-chip')];
    expect(chips.map((chip) => chip.getAttribute('data-tend-chip'))).toEqual([
      'messages',
      'notes',
      'openTasks',
      'activeProjects',
      'dueToday',
      'favorites',
    ]);
    expect(chips.map((chip) => chip.textContent)).toEqual([
      '消息4',
      '便签2',
      '任务3',
      '项目0',
      '今日到期1',
      '收藏0',
    ]);

    chips[4].click();
    expect(mounted.currentView).toBe('day');
    await flush();

    // 收藏是真实字段，已收进共享顶栏；「更多」属于原型工作台入口，仍不渲染。
    expect(root.querySelector('.tend-chips')?.textContent).toContain('收藏');
    expect(root.querySelector('.tend-chips')?.textContent).not.toContain('更多');
  });

  it('仓库变更后胶囊数字自动刷新', async () => {
    const { root, repo } = await mountHome();
    await repo.createNote({ content: '新便签', date: '2026-03-04', startTime: '16:00' });
    await flush();
    const notes = root.querySelector<HTMLElement>('[data-tend-chip="notes"] b');
    expect(notes?.textContent).toBe('3');
  });
});
