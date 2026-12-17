// @vitest-environment jsdom
/**
 * 到期 / 逾期高亮（M6-1）：待办与日待办都带 `data-tend-due-tone`。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const TODAY = '2026-03-04';
const NOW = new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const PROJECT = 'Tend/项目/晨间工作台.md';

const PROJECTS: Record<string, string> = {
  [PROJECT]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---
晨间工作台
`,
};

const TASKS = `# 收件箱

- [ ] 逾期一项 #Q1 #项目/晨间工作台 📅 2026-03-01 ⏱ 45m
- [ ] 今天到期 #Q2 📅 ${TODAY} ⏱ 30m
- [ ] 收件箱裸任务 #Q4
- [ ] 未来任务 #Q3 📅 2026-04-09
`;

function createHost(): TendPluginHost {
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' },
    repository: null as never,
    getVersion: () => '0.6.7',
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

async function setup(files: Record<string, string> = {}): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  host: TendPluginHost;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  const host = createHost();
  (host as { repository: unknown }).repository = repo;
  return { repo, port, host };
}

async function flush(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(view: 'day' | 'todo' | 'home', files: Record<string, string> = {}) {
  const context = await setup(files);
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host: context.host,
    doc: document,
    now: () => NOW,
    initialView: view,
  });
  await flush(6);
  return { ...context, root: shell.root };
}

describe('到期 / 逾期高亮', () => {
  it('四象限与日待办都带 data-tend-due-tone，已完成不标', async () => {
    const todo = await mount('todo');
    const tones = [...todo.root.querySelectorAll('[data-tend-due-tone]')].map((el) =>
      el.getAttribute('data-tend-due-tone'),
    );
    expect(tones).toContain('overdue');
    expect(tones).toContain('due-today');
    expect(todo.root.querySelectorAll('.tend-todo-task-done [data-tend-due-tone]')).toHaveLength(0);
    shell?.destroy();
    shell = null;

    const day = await mount('day');
    const dayTones = [...day.root.querySelectorAll('[data-tend-due-tone]')].map((el) =>
      el.getAttribute('data-tend-due-tone'),
    );
    expect(dayTones).toContain('overdue');
    expect(dayTones).toContain('due-today');
  });
});
