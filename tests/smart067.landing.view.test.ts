// @vitest-environment jsdom
/**
 * 新建落点：待办快速添加 / 周待办列底添加按设置改文件位置，仍保留各自语义。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TaskLanding } from '../src/model/landing';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

function createHost(landing: (date: string) => TaskLanding): TendPluginHost {
  return {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' },
    repository: null as never,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    setSkinMode: async () => {},
    setLastView: async () => {},
    setRootFolder: async () => {},
    setTasksCompat: async () => {},
    setNickname: async () => {},
    setMotto: async () => {},
    resolveTaskLanding: landing,
    subscribe: () => () => {},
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

async function flush(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function mount(
  view: 'todo' | 'week',
  landing: (date: string) => TaskLanding,
): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n' });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(landing);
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
  return { root: shell.root, repo, port };
}

describe('新建落点：待办清单快速添加', () => {
  it('日记落点写到每日任务目录下的今天文件，不自动写日期', async () => {
    const { root, repo, port } = await mount('todo', () => ({
      filePath: '日记/任务/2026-03-04.md',
      fellBack: false,
    }));
    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    input.value = '今日随手记';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '今日随手记')!;
    expect(task.filePath).toBe('日记/任务/2026-03-04.md');
    expect(task.scheduledDate).toBeUndefined();
    expect(task.dueDate).toBeUndefined();
    expect(port.peek('日记/任务/2026-03-04.md')).toContain('今日随手记');
  });

  it('当前文件落点写到活动笔记', async () => {
    const { root, repo } = await mount('todo', () => ({
      filePath: '笔记/当前.md',
      fellBack: false,
    }));
    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    input.value = '写进当前笔记';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '写进当前笔记')!;
    expect(task.filePath).toBe('笔记/当前.md');
  });
});

describe('新建落点：周待办列底添加', () => {
  it('落点跟设置走，但仍给该列写计划日', async () => {
    const { root, repo, port } = await mount('week', (date) => ({
      filePath: `日记/任务/${date}.md`,
      fellBack: false,
    }));
    root.querySelector<HTMLButtonElement>('[data-tend-week-add="2026-03-05"]')!.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('[data-tend-week-quick="2026-03-05"]')!;
    input.value = '周四任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '周四任务')!;
    expect(task.filePath).toBe('日记/任务/2026-03-05.md');
    expect(task.scheduledDate).toBe('2026-03-05');
    expect(port.peek('日记/任务/2026-03-05.md')).toContain('⏳ 2026-03-05');
  });

  it('当前文件不可用时回退收件箱，仍写该列计划日并提示', async () => {
    const { root, repo } = await mount('week', () => ({ filePath: INBOX, fellBack: true }));
    root.querySelector<HTMLButtonElement>('[data-tend-week-add="2026-03-06"]')!.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('[data-tend-week-quick="2026-03-06"]')!;
    input.value = '周五任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '周五任务')!;
    expect(task.filePath).toBe(INBOX);
    expect(task.scheduledDate).toBe('2026-03-06');
    expect(root.querySelector('.tend-toast')?.textContent).toContain(
      '当前没有可写入的笔记，已放入收件箱',
    );
  });
});
