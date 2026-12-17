// @vitest-environment jsdom
/**
 * 批量结转（M6-4）的界面契约：日待办按钮一次把逾期 / 到期任务
 * 计划日补成今天，截止日保留，整批可撤销。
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

describe('批量结转（日待办）', () => {
  it('按钮文案带数字，点击后计划日补成今天、截止日保留', async () => {
    const { root, port } = await mount('day');
    const button = root.querySelector<HTMLButtonElement>('[data-tend-day-carry-all]');
    expect(button).not.toBeNull();
    expect(button!.textContent).toBe('结转 2 项（逾期 1 · 今日到期 1）');
    expect(button!.disabled).toBe(false);

    button!.click();
    await flush(10);

    expect(port.peek(INBOX)).toContain('- [ ] 逾期一项 #Q1 #项目/晨间工作台 📅 2026-03-01 ⏱ 45m ⏳ 2026-03-04');
    expect(port.peek(INBOX)).toContain(`- [ ] 今天到期 #Q2 📅 ${TODAY} ⏱ 30m ⏳ ${TODAY}`);
    // 未来任务不动
    expect(port.peek(INBOX)).toContain('- [ ] 未来任务 #Q3 📅 2026-04-09');
  });

  it('结转后按钮变成禁用（候选清零），且再点不写盘', async () => {
    const { root, port } = await mount('day');
    root.querySelector<HTMLButtonElement>('[data-tend-day-carry-all]')!.click();
    await flush(10);

    // 结转后计划日都等于今天 → 不再是候选，按钮真的禁用并换文案，
    // 不能靠「补丁幂等不落盘」撑着：那样按钮看着有活干，点下去什么也不发生。
    const writes = port.writeCount;
    const button = root.querySelector<HTMLButtonElement>('[data-tend-day-carry-all]')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('没有要结转的任务');
    button.click();
    await flush(10);
    expect(port.writeCount).toBe(writes);
  });

  it('一次撤销把整批结转还原', async () => {
    const { repo, port } = await mount('day');
    const before = port.peek(INBOX);
    const button = document.querySelector<HTMLButtonElement>('[data-tend-day-carry-all]')!;
    button.click();
    await flush(10);
    expect(port.peek(INBOX)).not.toBe(before);

    await repo.undoLastWrite();
    await flush(4);
    expect(port.peek(INBOX)).toBe(before);
  });

  it('没有可结转任务时按钮禁用并说明原因（不摆假按钮）', async () => {
    container = createDiv();
    document.body.appendChild(container);
    const port = new MemoryVaultPort({ [INBOX]: '- [ ] 未来 📅 2026-06-01\n' });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const host = createHost();
    (host as { repository: unknown }).repository = repo;
    shell = mountTendShell({ container, host, doc: document, now: () => NOW, initialView: 'day' });
    await flush(6);
    const button = shell.root.querySelector<HTMLButtonElement>('[data-tend-day-carry-all]')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('没有要结转的任务');
  });
});
