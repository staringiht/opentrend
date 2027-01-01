// @vitest-environment jsdom
/**
 * 待办清单固定智能列表的界面契约：切换、记忆、空态、横幅跳转与快速添加落点。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TaskLanding } from '../src/model/landing';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const INBOX_CONTENT = `# 收件箱

- [ ] 收件箱裸任务
- [ ] 今日计划任务 ⏳ ${TODAY}
- [ ] 今日截止任务 📅 ${TODAY}
- [ ] 逾期任务 📅 2026-03-01
- [ ] 逾期但已排计划 📅 2026-03-01 ⏳ 2026-03-02
- [x] 收件箱已完成 ✅ 2026-03-02
`;

const OTHER = `# 任务

- [ ] 无日期任务
- [ ] 只有开始日任务 🛫 2026-03-02
- [ ] 本周一任务 ⏳ 2026-03-02
- [ ] 本周日截止任务 📅 2026-03-08
- [ ] 上周截止任务 📅 2026-03-01
- [ ] 下周计划任务 ⏳ 2026-03-09
`;

function createHost(overrides: Partial<TendSettings> = {}, landing?: TaskLanding) {
  const listeners = new Set<(next: TendSettings) => void>();
  const state = {
    landing,
    todoListWrites: [] as string[],
    plannerOpened: 0,
  };
  const host = {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides },
    repository: null as never,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    async setTodoList(list: string) {
      state.todoListWrites.push(list);
      host.settings = { ...host.settings, todoList: list as TendSettings['todoList'] };
      listeners.forEach((listener) => listener(host.settings));
    },
    resolveTaskLanding() {
      return state.landing ?? { filePath: INBOX, fellBack: false };
    },
    openInboxPlanner() {
      state.plannerOpened += 1;
    },
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host: host as unknown as TendPluginHost, state };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function flush(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function mount(
  settings: Partial<TendSettings> = {},
  options: { attention?: boolean; landing?: TaskLanding } = {},
): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
  state: { todoListWrites: string[]; plannerOpened: number; landing?: TaskLanding };
}> {
  const port = new MemoryVaultPort({ [INBOX]: INBOX_CONTENT, 'Tend/任务/2026-03-04.md': OTHER });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  const { host, state } = createHost(settings, options.landing);
  (host as { repository: unknown }).repository = repo;
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'todo',
    attention: options.attention ?? false,
  });
  await flush();
  return { shell, repo, port, root: shell.root, state };
}

function listButton(root: HTMLElement, id: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`[data-tend-todo-list="${id}"]`)!;
}

function panel(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>('[data-tend-smart-panel]');
}

function smartTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-tend-smart-panel] .tend-todo-tasktitle')].map(
    (node) => node.textContent ?? '',
  );
}

function clickList(root: HTMLElement, id: string): Promise<void> {
  listButton(root, id).click();
  return flush();
}

describe('待办清单：切换条与记忆', () => {
  it('默认四象限，切换条固定六项且不新增主视图导航', async () => {
    const { root } = await mount();
    expect(root.querySelector('.tend-todo-grid')).not.toBeNull();
    expect(panel(root)?.hidden).toBe(true);
    expect([...root.querySelectorAll('.tend-todo-listtab')].map((node) => node.textContent?.replace(/\d+$/, ''))).toEqual([
      '四象限',
      '收件箱',
      '今日',
      '逾期',
      '无日期',
      '本周',
    ]);
    // 主视图数量与路由表一致
    expect(root.querySelectorAll('.tend-nav-item[data-tend-view]')).toHaveLength(14);
  });

  it('切换后记住设置；再次打开待办回到上次列表', async () => {
    const first = await mount();
    await clickList(first.root, 'overdue');
    expect(first.state.todoListWrites).toEqual(['overdue']);
    expect(panel(first.root)?.getAttribute('data-tend-smart')).toBe('overdue');

    shell?.destroy();
    shell = null;
    container?.remove();
    container = null;

    const second = await mount({ todoList: 'overdue' });
    expect(panel(second.root)?.getAttribute('data-tend-smart')).toBe('overdue');
    expect(listButton(second.root, 'overdue').getAttribute('aria-pressed')).toBe('true');
  });

  it('非法记忆值回落到四象限', async () => {
    const { root } = await mount({ todoList: 'not-a-list' as never });
    expect(panel(root)?.hidden).toBe(true);
    expect(root.querySelector('.tend-todo-grid')).not.toBeNull();
  });

  it('顶栏「任务」「收藏」仍进四象限，不沿用上次智能列表', async () => {
    const { root, state } = await mount({ todoList: 'week' });
    expect(panel(root)?.getAttribute('data-tend-smart')).toBe('week');
    root.querySelector<HTMLElement>('[data-tend-chip="openTasks"]')!.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-todo-grid')?.hidden).toBe(false);
    expect(state.todoListWrites).toEqual(['quadrants']);
  });

  it('切到智能列表时宫格隐藏，旧的顶部就地输入栏已移除', async () => {
    const { root } = await mount();
    await clickList(root, 'inbox');
    expect(root.querySelector<HTMLElement>('.tend-todo-grid')?.hidden).toBe(true);
    expect(root.querySelector('.tend-todo-quick')).toBeNull();
    expect(root.querySelector('.tend-todo-input')).toBeNull();
  });
});

describe('智能列表：成员口径', () => {
  it('收件箱列表只列未完成项，标明路径，并提供安排入口', async () => {
    const { root, state } = await mount();
    await clickList(root, 'inbox');
    expect(new Set(smartTitles(root))).toEqual(
      new Set(['收件箱裸任务', '今日计划任务', '今日截止任务', '逾期任务', '逾期但已排计划']),
    );
    const rows = root.querySelectorAll('[data-tend-smart-panel] .tend-todo-task');
    expect(rows[0]?.querySelector('.tend-todo-pill-path')?.textContent).toBe(INBOX);
    const plan = root.querySelector<HTMLButtonElement>('[data-tend-smart-plan]')!;
    expect(plan.hidden).toBe(false);
    plan.click();
    expect(state.plannerOpened).toBe(1);
  });

  it('今日认计划日，不含逾期结转；数字可大于横幅今日到期', async () => {
    const { root } = await mount();
    await clickList(root, 'today');
    const titles = smartTitles(root);
    expect(titles).toContain('今日计划任务');
    expect(titles).toContain('今日截止任务');
    expect(titles).not.toContain('逾期任务');
    expect(titles).not.toContain('收件箱裸任务');
    const todayCount = Number(listButton(root, 'today').querySelector('b')?.textContent);
    // 收件箱里只有一条「📅 今天」，今日列表还多一条「⏳ 今天」。
    expect(todayCount).toBeGreaterThan(1);
  });

  it('逾期只看截止日，有计划日的逾期也出现', async () => {
    const { root } = await mount();
    await clickList(root, 'overdue');
    const titles = smartTitles(root);
    expect(titles).toContain('逾期任务');
    expect(titles).toContain('逾期但已排计划');
    expect(titles).not.toContain('今日计划任务');
  });

  it('无日期排除收件箱，开始日不算已有日期；补计划日后离开', async () => {
    const { root, repo } = await mount();
    await clickList(root, 'nodate');
    const titles = smartTitles(root);
    expect(titles).toContain('无日期任务');
    expect(titles).toContain('只有开始日任务');
    expect(titles).not.toContain('收件箱裸任务');

    const task = (await repo.listTasks()).find((item) => item.title === '无日期任务')!;
    await repo.updateTask(task.id, { scheduledDate: TODAY }, task.raw);
    await flush();
    expect(smartTitles(root)).not.toContain('无日期任务');
  });

  it('本周与周待办同一周界，上周逾期不出现', async () => {
    const { root } = await mount();
    await clickList(root, 'week');
    const titles = smartTitles(root);
    expect(titles).toContain('本周一任务');
    expect(titles).toContain('本周日截止任务');
    expect(titles).not.toContain('上周截止任务');
    expect(titles).not.toContain('下周计划任务');
  });

  it('空态用完整中文句子', async () => {
    const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n' });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    container = createDiv();
    document.body.appendChild(container);
    const { host } = createHost();
    (host as { repository: unknown }).repository = repo;
    shell = mountTendShell({
      container,
      host,
      doc: document,
      now: () => NOW,
      initialView: 'todo',
      attention: false,
    });
    await flush();
    await clickList(shell.root, 'nodate');
    const empty = shell.root.querySelector<HTMLElement>('[data-tend-smart-panel] .tend-todo-empty')!;
    expect(empty.textContent).toContain('没有未安排日期的任务');
    expect(empty.textContent).toContain('收件箱里尚未安排的项请到收件箱查看。');
  });
});

describe('智能列表：横幅跳转与快速添加落点', () => {
  it('点横幅「逾期」「收件箱」进入对应列表，「今日到期」仍进日待办', async () => {
    const { root } = await mount({}, { attention: true });
    root.querySelector<HTMLElement>('[data-tend-attention-count="overdue"]')!.click();
    await flush();
    expect(panel(root)?.getAttribute('data-tend-smart')).toBe('overdue');

    root.querySelector<HTMLElement>('[data-tend-attention-count="inbox"]')!.click();
    await flush();
    expect(panel(root)?.getAttribute('data-tend-smart')).toBe('inbox');

    root.querySelector<HTMLElement>('[data-tend-attention-count="due"]')!.click();
    await flush();
    expect(shell?.currentView).toBe('day');
    expect(root.querySelector('.tend-view-today')).toBeNull();
    expect(root.querySelector('.tend-day-title')).not.toBeNull();
  });

  it('全局新建弹框：回退收件箱并 toast，不自动盖今天', async () => {
    const { root, repo } = await mount(
      { newTaskLanding: 'current' },
      { landing: { filePath: INBOX, fellBack: true } },
    );
    root.querySelector<HTMLButtonElement>('[data-tend-new-task]')!.click();
    await flush(2);
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    const input = modal.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
    input.value = '随手记一条';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush(2);
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    const created = (await repo.listTasks()).find((task) => task.title === '随手记一条')!;
    expect(created.filePath).toBe(INBOX);
    expect(created.scheduledDate).toBeUndefined();
    expect(created.dueDate).toBeUndefined();
    expect(root.querySelector('.tend-toast')?.textContent).toContain('已回退到收件箱');
  });
});
