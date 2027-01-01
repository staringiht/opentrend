// @vitest-environment jsdom
/**
 * 0.6.8 / 0.8：自然语言日期从全局新建任务弹框写入任务行。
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
  return {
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

async function mount(): Promise<{ root: HTMLElement; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n', ...PROJECTS });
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
    initialView: 'todo',
  });
  await flush();
  return { root: shell.root, port };
}

async function openV3(root: HTMLElement): Promise<HTMLElement> {
  root.querySelector<HTMLButtonElement>('[data-tend-new-task]')!.click();
  await flush(2);
  return root.querySelector<HTMLElement>('.tend-modal')!;
}

function setTitle(modal: HTMLElement, value: string): void {
  const input = modal.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function choose(modal: HTMLElement, kind: string, optionSelector: string): void {
  modal.querySelector<HTMLButtonElement>(`[data-tend-select-btn="${kind}"]`)!.click();
  modal.querySelector<HTMLButtonElement>(optionSelector)!.click();
}

async function submit(root: HTMLElement, title: string, setup?: (modal: HTMLElement) => void): Promise<void> {
  const modal = await openV3(root);
  setTitle(modal, title);
  setup?.(modal);
  modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
  await flush();
}

function lineOf(port: MemoryVaultPort, title: string): string {
  return port.peek(INBOX)!.split('\n').find((line) => line.includes(title))!;
}

describe('全局新建任务：日期与结构化字段写回', () => {
  it('选择明天、Q1 与 30 分钟：写 ⏳、象限与估时，标题不残留日期词', async () => {
    const { root, port } = await mount();
    await submit(root, '写周报', (modal) => {
      modal.querySelector<HTMLButtonElement>('[data-tend-date-key="tomorrow"]')!.click();
      choose(modal, 'quadrant', '[data-tend-quadrant-option="Q1"]');
      modal.querySelector<HTMLButtonElement>('[data-tend-more-toggle]')!.click();
      choose(modal, 'duration', '[data-tend-duration-option="30"]');
    });
    const line = lineOf(port, '写周报');
    expect(line).toMatch(/^- \[ \] 写周报 /);
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).toContain('#Q1');
    expect(line).toContain('⏱ 30m');
    expect(line).not.toContain('📅');
  });

  it('手动选择日期只写计划日 ⏳，不写截止日 📅', async () => {
    const { root, port } = await mount();
    await submit(root, '写周报', (modal) => {
      const dateInput = modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!;
      dateInput.value = '2026-03-05';
      dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const line = lineOf(port, '写周报');
    expect(line).toContain('⏳ 2026-03-05');
    expect(line).not.toContain('📅');
  });

  it('没有填写日期时只写标题，不自动盖今天', async () => {
    const { root, port } = await mount();
    await submit(root, '只写标题');
    const line = lineOf(port, '只写标题');
    expect(line).not.toContain('⏳');
    expect(line).not.toContain('📅');
  });
});
