// @vitest-environment jsdom
/**
 * 0.6.8：快速添加的自然语言日期真正写回任务行。
 *
 * 覆盖待办清单与周待办列底两条入口；固定今天 2026-03-04（周三）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const PROJECTS: Record<string, string> = {
  'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---
晨间工作台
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

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(
  view: 'todo' | 'week',
  tasks = '# 收件箱\n',
): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort({ [INBOX]: tasks, ...PROJECTS });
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
  });
  await flush();
  return { root: shell.root, repo, port };
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function submitTodo(root: HTMLElement, value: string): Promise<HTMLInputElement> {
  const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
  setInput(input, value);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  return input;
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

function lineOf(port: MemoryVaultPort, title: string): string {
  return port.peek(INBOX)!.split('\n').find((line) => line.includes(title))!;
}

function countTaskLines(port: MemoryVaultPort): number {
  return port.peek(INBOX)!.split('\n').filter((line) => /^- \[[ x]\]/.test(line)).length;
}

describe('待办清单快速添加', () => {
  it('「写周报 明天 /q1 /30m」写明天的 ⏳，标题不再残留明天', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, '写周报 明天 /q1 /30m');

    const line = lineOf(port, '写周报');
    expect(line).toMatch(/^- \[ \] 写周报 /);
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).toContain('#Q1');
    expect(line).toContain('⏱ 30m');
    expect(line).not.toContain('明天');
    expect(line).not.toContain('📅');
  });

  it('「讨论明天的会议」照常创建，标题完整且没有日期', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, '讨论明天的会议');

    const line = lineOf(port, '讨论明天的会议');
    expect(line).toMatch(/^- \[ \] 讨论明天的会议/);
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('📅');
  });

  it('「写周报 明天截止」只写 📅 不写 ⏳', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, '写周报 明天截止');

    const line = lineOf(port, '写周报');
    expect(line).toContain('📅 2026-03-05');
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('截止');
  });

  it('「写周报 下下周一」不创建任务，toast 说明原因，输入框保留原文', async () => {
    const { root, port } = await mount('todo');
    const before = countTaskLines(port);
    const input = await submitTodo(root, '写周报 下下周一');

    expect(countTaskLines(port)).toBe(before);
    expect(toastText(root)).toContain('下下周');
    expect(toastText(root)).toContain('下周一');
    expect(input.value).toBe('写周报 下下周一');
  });

  it('「写周报 本周」「写周报 周一」不猜日期，输入保留', async () => {
    for (const raw of ['写周报 本周', '写周报 周一']) {
      const { root, port } = await mount('todo');
      const before = countTaskLines(port);
      const input = await submitTodo(root, raw);
      expect(countTaskLines(port)).toBe(before);
      expect(toastText(root)).toContain('完整说法');
      expect(input.value).toBe(raw);
      shell?.destroy();
      shell = null;
      container?.remove();
      container = null;
      document.body.innerHTML = '';
    }
  });

  it('停在「无日期」时只写标题，不自动盖今天', async () => {
    const { root, port } = await mount('todo');
    root.querySelector<HTMLElement>('[data-tend-todo-list="nodate"]')!.click();
    await flush(2);
    await submitTodo(root, '只写标题');

    const line = lineOf(port, '只写标题');
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('📅');
  });

  it('停在「今日」时只写标题，也不自动盖今天', async () => {
    const { root, port } = await mount('todo');
    root.querySelector<HTMLElement>('[data-tend-todo-list="today"]')!.click();
    await flush(2);
    await submitTodo(root, '裸任务不加日期');

    const line = lineOf(port, '裸任务不加日期');
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('📅');
  });
});

describe('周待办列底添加（与快速添加同一套解析）', () => {
  async function addInColumn(
    root: HTMLElement,
    date: string,
    value: string,
  ): Promise<void> {
    root
      .querySelector<HTMLElement>(`.tend-week-col[data-tend-week-col="${date}"] [data-tend-week-add]`)!
      .click();
    await flush(2);
    const input = root.querySelector<HTMLInputElement>(
      `[data-tend-week-quick="${date}"]`,
    )!;
    input.value = value;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
  }

  it('没有日期说法时仍写列日期', async () => {
    const { root, port } = await mount('week');
    await addInColumn(root, '2026-03-07', '买菜');
    expect(lineOf(port, '买菜')).toContain('⏳ 2026-03-07');
  });

  it('解析出计划日时以解析结果为准，不被列日期覆盖', async () => {
    const { root, port } = await mount('week');
    await addInColumn(root, '2026-03-07', '整理 明天');
    const line = lineOf(port, '整理');
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).not.toContain('⏳ 2026-03-07');
  });

  it('只解析出截止日时不再用列日期补计划日', async () => {
    const { root, port } = await mount('week');
    await addInColumn(root, '2026-03-07', '截止任务 明天截止');
    const line = lineOf(port, '截止任务');
    expect(line).toContain('📅 2026-03-05');
    expect(line).not.toContain('⏳');
  });
});
