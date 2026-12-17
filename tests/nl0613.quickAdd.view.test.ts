// @vitest-environment jsdom
/**
 * 0.6.13：英文自然语言日期真正从待办清单 / 周待办列底写回任务行。
 *
 * 固定今天 2026-03-04（周三）；标题、计划日、截止日、toast 与输入框保留
 * 都按产品说明验收。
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
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.13' };
  const listeners = new Set<(next: TendSettings) => void>();
  return {
    settings,
    repository: null as never,
    getVersion: () => '0.6.13',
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

describe('待办清单快速添加：英文日期', () => {
  it('「Write weekly report tomorrow /q1 /30m」写计划日，标题不残留 tomorrow', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, 'Write weekly report tomorrow /q1 /30m');

    const line = lineOf(port, 'Write weekly report');
    expect(line).toMatch(/^- \[ \] Write weekly report /);
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).toContain('#Q1');
    expect(line).toContain('⏱ 30m');
    expect(line).not.toContain('tomorrow');
    expect(line).not.toContain('📅');
  });

  it('「Write weekly report due tomorrow」只写 📅', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, 'Write weekly report due tomorrow');

    const line = lineOf(port, 'Write weekly report');
    expect(line).toContain('📅 2026-03-05');
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('due');
  });

  it('「Write weekly report tomorrow due next Friday」两个日期都写对', async () => {
    const { root, port } = await mount('todo');
    await submitTodo(root, 'Write weekly report tomorrow due next Friday');

    const line = lineOf(port, 'Write weekly report');
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).toContain('📅 2026-03-13');
  });

  it('「next next Monday」不创建任务，toast 说明原因，输入框保留原文', async () => {
    const { root, port } = await mount('todo');
    const before = countTaskLines(port);
    const input = await submitTodo(root, 'Write weekly report next next Monday');

    expect(countTaskLines(port)).toBe(before);
    expect(toastText(root)).toContain('next next Monday');
    expect(toastText(root)).toContain('next Monday');
    expect(input.value).toBe('Write weekly report next next Monday');
  });

  it('只写 Monday 不猜日期，toast 提示改用 this Monday', async () => {
    const { root, port } = await mount('todo');
    const before = countTaskLines(port);
    const input = await submitTodo(root, 'Write weekly report Monday');

    expect(countTaskLines(port)).toBe(before);
    expect(toastText(root)).toContain('this Monday');
    expect(input.value).toBe('Write weekly report Monday');
  });
});

describe('周待办列底添加：英文日期走同一解析', () => {
  async function addInColumn(root: HTMLElement, date: string, value: string): Promise<void> {
    root
      .querySelector<HTMLElement>(
        `.tend-week-col[data-tend-week-col="${date}"] [data-tend-week-add]`,
      )!
      .click();
    await flush(2);
    const input = root.querySelector<HTMLInputElement>(
      `[data-tend-week-quick="${date}"]`,
    )!;
    input.value = value;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
  }

  it('解析出英文计划日时以解析结果为准', async () => {
    const { root, port } = await mount('week');
    await addInColumn(root, '2026-03-07', '整理 tomorrow');
    const line = lineOf(port, '整理');
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).not.toContain('⏳ 2026-03-07');
  });

  it('英文截止日不占用列日期', async () => {
    const { root, port } = await mount('week');
    await addInColumn(root, '2026-03-07', '截止任务 due tomorrow');
    const line = lineOf(port, '截止任务');
    expect(line).toContain('📅 2026-03-05');
    expect(line).not.toContain('⏳');
  });
});
