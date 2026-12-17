// @vitest-environment jsdom
/**
 * 回顾入口的集成测试：内存 vault + 真 Repository + 真壳。
 *
 * 只验证入口与落点 / 打开 / 幂等，不跑正式 Obsidian 窗口。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { openDailyReviewNote, openWeeklyReviewNote } from '../src/review';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 今天未完成 #Q1 ⏳ ${TODAY}
- [x] 今天完成 #Q2 📅 ${TODAY} ✅ ${TODAY}
`;

const PROJECTS: Record<string, string> = {
  'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
---
晨间工作台
`,
};

const GOALS: Record<string, string> = {
  'Tend/目标/完成周报.md': `---
tend: goal
title: 完成周报
level: week
project: 晨间工作台
progress: 0
status: open
---
完成周报
`,
};

function createHost(
  repository: MarkdownTendRepository,
  overrides: Partial<TendSettings> = {},
): TendPluginHost & { openFile: ReturnType<typeof vi.fn> } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
  const listeners = new Set<(next: TendSettings) => void>();
  return {
    settings,
    repository,
    openFile: vi.fn(async () => true),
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
let port: MemoryVaultPort | null = null;

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(
  view: 'day' | 'week',
  options: { rootFolder?: string; files?: Record<string, string> } = {},
): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  host: ReturnType<typeof createHost>;
  port: MemoryVaultPort;
}> {
  port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...GOALS, ...options.files });
  const repo = new MarkdownTendRepository({
    port,
    rootFolder: options.rootFolder,
    now: () => NOW,
  });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(repo, options.rootFolder ? { rootFolder: options.rootFolder } : {});
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: view,
  });
  await flush();
  return { root: shell.root, repo, host, port };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  port = null;
  document.body.innerHTML = '';
});

describe('日待办回顾入口', () => {
  it('按钮生成并打开当前显示日的回顾，不改任务数', async () => {
    const { root, repo, host, port: vault } = await mount('day');
    const button = root.querySelector<HTMLButtonElement>('[data-tend-day-review]');
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('回顾');
    expect(button?.getAttribute('title')).toBe('生成或打开日回顾');
    const before = (await repo.listTasks()).length;

    button?.click();
    await flush();

    expect(host.openFile).toHaveBeenCalledWith(`Tend/回顾/${TODAY}.md`);
    expect(vault.peek(`Tend/回顾/${TODAY}.md`)).toContain('# 日回顾 · 2026-03-04');
    expect(await repo.listTasks()).toHaveLength(before);
    expect(document.querySelector('.tend-toast')?.textContent).toBe('已生成日回顾');
  });

  it('再次点击只刷新围栏内，不覆盖用户写在围栏外的正文', async () => {
    const { root, host } = await mount('day');
    const path = `Tend/回顾/${TODAY}.md`;
    root.querySelector<HTMLButtonElement>('[data-tend-day-review]')?.click();
    await flush();
    const first = port?.peek(path) ?? '';
    const withUserText = `用户开头。\n\n${first}\n用户结尾。\n`;
    await port?.write(path, withUserText);

    root.querySelector<HTMLButtonElement>('[data-tend-day-review]')?.click();
    await flush();

    const next = port?.peek(path) ?? '';
    expect(next).toContain('用户开头。');
    expect(next).toContain('用户结尾。');
    expect(next).toContain('- 今天完成');
    expect(host.openFile).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.tend-toast')?.textContent).toBe('已打开日回顾');
  });
});

describe('周待办回顾入口', () => {
  it('按钮生成并打开当前周的回顾', async () => {
    const { root, host, port: vault } = await mount('week');
    const button = root.querySelector<HTMLButtonElement>('[data-tend-week-review]');
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('回顾');

    button?.click();
    await flush();

    expect(host.openFile).toHaveBeenCalledWith('Tend/回顾/2026-W10.md');
    expect(vault.peek('Tend/回顾/2026-W10.md')).toContain('# 周回顾 · 2026-W10');
  });
});

describe('回顾服务落点', () => {
  it('传入显示日 2026-03-03 而时钟是 03-04 时，写 03-03 那篇', async () => {
    const vault = new MemoryVaultPort({ [INBOX]: TASKS });
    const repo = new MarkdownTendRepository({ port: vault, now: () => NOW });
    await repo.initialize();
    const host = createHost(repo);

    const outcome = await openDailyReviewNote(host, '2026-03-03');
    expect(outcome.filePath).toBe('Tend/回顾/2026-03-03.md');
    expect(vault.peek('Tend/回顾/2026-03-03.md')).toContain('# 日回顾 · 2026-03-03');
    expect(vault.exists('Tend/回顾/2026-03-04.md')).toBe(false);
  });

  it('根目录为 Work 时写到 Work/回顾，不写死 Tend', async () => {
    const vault = new MemoryVaultPort({ [INBOX]: TASKS });
    const repo = new MarkdownTendRepository({
      port: vault,
      rootFolder: 'Work',
      now: () => NOW,
    });
    await repo.initialize();
    const host = createHost(repo, { rootFolder: 'Work' });

    const outcome = await openDailyReviewNote(host, '2026-03-03');
    expect(outcome.filePath).toBe('Work/回顾/2026-03-03.md');
    expect(vault.exists('Work/回顾/2026-03-03.md')).toBe(true);
    expect(vault.exists('Tend/回顾/2026-03-03.md')).toBe(false);
  });

  it('周服务用 ISO 周年与两位周号', async () => {
    const vault = new MemoryVaultPort({ [INBOX]: TASKS });
    const repo = new MarkdownTendRepository({ port: vault, now: () => NOW });
    await repo.initialize();
    const host = createHost(repo);

    const outcome = await openWeeklyReviewNote(host, '2025-12-29', '2025-12-31');
    expect(outcome.filePath).toBe('Tend/回顾/2026-W01.md');
    expect(vault.peek('Tend/回顾/2026-W01.md')).toContain('# 周回顾 · 2026-W01');
  });

  it('缓存读到空串时按磁盘正文兜底，不覆盖用户围栏外内容', async () => {
    const vault = new MemoryVaultPort({ [INBOX]: TASKS });
    const repo = new MarkdownTendRepository({ port: vault, now: () => NOW });
    await repo.initialize();
    const host = createHost(repo);
    const path = 'Tend/回顾/2026-03-03.md';
    vault.seed(path, '用户手写正文，不能被清空。\n');
    vault.emptyCachedRead.add(path);

    const outcome = await openDailyReviewNote(host, '2026-03-03');
    expect(outcome.filePath).toBe(path);
    const content = vault.peek(path) ?? '';
    expect(content).toContain('用户手写正文，不能被清空。');
    expect(content).toContain('<!-- tend-review:start -->');
  });

  it('缺少 openFile 时用 revealLine(path, 0) 兜底，不删除已写笔记', async () => {
    const vault = new MemoryVaultPort({ [INBOX]: TASKS });
    const repo = new MarkdownTendRepository({ port: vault, now: () => NOW });
    await repo.initialize();
    const host = createHost(repo);
    delete (host as { openFile?: unknown }).openFile;
    const revealLine = vi.fn(async () => true);
    host.revealLine = revealLine;

    const outcome = await openDailyReviewNote(host, '2026-03-03');
    expect(revealLine).toHaveBeenCalledWith('Tend/回顾/2026-03-03.md', 0);
    expect(outcome.opened).toBe(true);
    expect(vault.exists('Tend/回顾/2026-03-03.md')).toBe(true);
  });
});
