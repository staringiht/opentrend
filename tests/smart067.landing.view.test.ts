// @vitest-environment jsdom
/**
 * 新建落点：全局新建任务弹框按设置写到每日任务 / 当前文件 / 收件箱。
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

async function createFromModal(root: HTMLElement, text: string): Promise<void> {
  root.querySelector<HTMLButtonElement>('[data-tend-new-task]')!.click();
  await flush(2);
  const modal = root.querySelector<HTMLElement>('.tend-modal')!;
  const input = modal.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flush(2);
  modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
  await flush();
}

describe('新建落点：全局新建任务弹框', () => {
  it('日记落点写到每日任务目录下的今天文件，不自动写日期', async () => {
    const { root, repo, port } = await mount('todo', () => ({
      filePath: '日记/任务/2026-03-04.md',
      fellBack: false,
    }));
    await createFromModal(root, '今日随手记');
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
    await createFromModal(root, '写进当前笔记');
    const task = (await repo.listTasks()).find((item) => item.title === '写进当前笔记')!;
    expect(task.filePath).toBe('笔记/当前.md');
  });

  it('当前文件不可用时回退收件箱并提示', async () => {
    const { root, repo } = await mount('todo', () => ({ filePath: INBOX, fellBack: true }));
    await createFromModal(root, '回退收件箱');
    const task = (await repo.listTasks()).find((item) => item.title === '回退收件箱')!;
    expect(task.filePath).toBe(INBOX);
    expect(root.querySelector('.tend-toast')?.textContent).toContain('已回退到收件箱');
  });
});
