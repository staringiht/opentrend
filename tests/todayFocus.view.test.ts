// @vitest-environment jsdom
/**
 * 0.8 今日焦点卡：Top 3 排序、汇总文案、切换完整列表与 F 快捷键输入保护。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { buildTodayFocus, selectTodayFocus } from '../src/model/todayFocus';
import type { Task } from '../src/model/types';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 重要紧急 A #Q1 ⏳ ${TODAY} ⏱ 60m
- [ ] 重要不紧急 B #Q2 ⏳ ${TODAY} ⏱ 45m
- [x] 已完成 C #Q3 ⏳ ${TODAY} ⏱ 30m
- [ ] 不重要 D #Q4 ⏳ ${TODAY} ⏱ 15m
`;

function makeTask(id: string, patch: Partial<Task>): Task {
  return {
    id,
    filePath: INBOX,
    raw: '- [ ] x',
    line: 0,
    title: id,
    status: 'open',
    tags: [],
    ...patch,
  };
}

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  const listeners = new Set<(next: TendSettings) => void>();
  return {
    settings,
    repository: null as never,
    getVersion: () => '0.8.0',
    getStorageLabel: () => '存储：Tend',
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
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(view: 'home' | 'dashboard' | 'day'): Promise<{ root: HTMLElement; repo: MarkdownTendRepository }> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS });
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
    initialView: view,
    attention: false,
  });
  await flush();
  return { root: shell.root, repo };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('todayFocus 模型', () => {
  it('未完成优先，按 Q1→Q4、估时排序，取 Top 3 并汇总', () => {
    const tasks = [
      makeTask('done-q1', { status: 'done', quadrant: 'Q1', estimatedMinutes: 999 }),
      makeTask('q4', { quadrant: 'Q4', estimatedMinutes: 90 }),
      makeTask('q2', { quadrant: 'Q2', estimatedMinutes: 30 }),
      makeTask('q1-b', { quadrant: 'Q1', estimatedMinutes: 15 }),
      makeTask('q1-a', { quadrant: 'Q1', estimatedMinutes: 60 }),
    ].map((task) => ({ ...task, scheduledDate: TODAY }));
    const data = buildTodayFocus(tasks, TODAY);
    expect(data.top.map((item) => item.task.id)).toEqual(['q1-a', 'q1-b', 'q2']);
    expect(selectTodayFocus(tasks, TODAY, 3)).toHaveLength(3);
    expect(data.focusSummary.count).toBe(3);
    expect(data.focusSummary.totalMinutes).toBe(105);
    expect(data.allSummary.count).toBe(5);
  });
});

describe('0.8 今日焦点卡视图', () => {
  it('首页 / Dashboard / 日待办顶部均呈现焦点卡，默认 Top 3 与预计总时长/进度', async () => {
    for (const view of ['home', 'dashboard', 'day'] as const) {
      const { root } = await mount(view);
      const card = root.querySelector<HTMLElement>('[data-tend-today-focus]');
      expect(card, view).not.toBeNull();
      expect(card!.querySelectorAll('.tend-today-focus-row')).toHaveLength(3);
      const meta = card!.querySelector<HTMLElement>('[data-tend-focus-meta]')!.textContent ?? '';
      expect(meta).toContain('今日聚焦 3 件事');
      expect(meta).toContain('预计总时长');
      expect(meta).toContain('已完成');
      expect(card!.querySelectorAll('.tend-today-focus-row [data-tend-focus-check]')).toHaveLength(3);
      expect(card!.querySelector('.tend-today-focus-q')).not.toBeNull();
      shell?.destroy();
      shell = null;
      container?.remove();
      container = null;
    }
  });

  it('切换按钮与 F 快捷键在焦点 / 完整列表间切换，输入框聚焦时 F 被忽略', async () => {
    const { root } = await mount('day');
    const card = root.querySelector<HTMLElement>('[data-tend-today-focus]')!;
    const toggle = card.querySelector<HTMLButtonElement>('[data-tend-focus-toggle]')!;
    expect(card.getAttribute('data-tend-focus-mode')).toBe('focus');
    expect(card.querySelectorAll('.tend-today-focus-row')).toHaveLength(3);

    toggle.click();
    expect(card.getAttribute('data-tend-focus-mode')).toBe('all');
    expect(card.querySelectorAll('.tend-today-focus-row')).toHaveLength(4);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    expect(card.getAttribute('data-tend-focus-mode')).toBe('focus');

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    expect(card.getAttribute('data-tend-focus-mode')).toBe('focus');
  });

  it('勾选焦点任务写回完成状态并刷新进度', async () => {
    const { root, repo } = await mount('day');
    const card = root.querySelector<HTMLElement>('[data-tend-today-focus]')!;
    const first = card.querySelector<HTMLButtonElement>('[data-tend-focus-check]')!;
    const id = first.getAttribute('data-tend-focus-check')!;
    first.click();
    await flush();
    const task = (await repo.listTasks()).find((item) => item.id === id)!;
    expect(task.status).toBe('done');
    expect(root.querySelector('[data-tend-today-focus] [data-tend-focus-meta]')?.textContent).toContain('已完成 1/3');
  });
});
