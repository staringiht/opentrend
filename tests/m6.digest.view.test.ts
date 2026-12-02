// @vitest-environment jsdom
/**
 * 打开库汇总横幅（M6-1）的界面契约：等 metadata 就绪后才出数、只出现一条、
 * 关掉后本会话不再出现、三项全 0 时不摆空横幅。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { mountAttentionBanner } from '../src/ui/digest';
import { createAttentionSession } from '../src/ui/attentionSession';
import type { TendRepository } from '../src/model/repository';
import type { Task } from '../src/model/types';
import type { TendClock } from '../src/ui/clock';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { buildPreviewFiles } from '../dev/previewVault';
import TendPlugin from '../main';

installDomExtensions();

const PLUGIN_MANIFEST = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.1',
  minAppVersion: '1.5.0',
  description: 'Tend attention chip test',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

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
    settings: { ...createDefaultSettings() },
    repository: null as never,
    getVersion: () => '0.6.1',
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
let plugin: TendPlugin | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  plugin?.onunload();
  plugin = null;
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

function task(overrides: Partial<Task> & { id: string }): Task {
  return {
    filePath: INBOX,
    raw: '- [ ] x',
    line: 0,
    title: overrides.id,
    status: 'open',
    tags: [],
    ...overrides,
  };
}

/** 可控的仓储替身：测试自己决定下一次 listTasks 返回哪一份快照。 */
function stubRepository(initial: readonly Task[]): {
  repository: TendRepository;
  set(next: readonly Task[]): void;
} {
  let tasks = [...initial];
  const listeners = new Set<() => void>();
  const repository = {
    async listTasks() {
      return [...tasks];
    },
    getInboxPath() {
      return INBOX;
    },
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as TendRepository;
  return {
    repository,
    set(next) {
      tasks = [...next];
      for (const listener of [...listeners]) listener();
    },
  };
}

/** 手动推进的时钟：用来模拟自然跨日，不依赖真实定时器。 */
function manualClock(start: Date): { clock: TendClock; set(next: Date): void } {
  let current = start;
  const listeners = new Set<(now: Date) => void>();
  return {
    clock: {
      now: () => current,
      subscribe(listener) {
        listeners.add(listener);
        listener(current);
        return () => listeners.delete(listener);
      },
      dispose() {
        listeners.clear();
      },
    },
    set(next) {
      current = next;
      for (const listener of [...listeners]) listener(current);
    },
  };
}

function countText(root: ParentNode, tone: 'due' | 'overdue' | 'inbox'): string | null {
  return root.querySelector(`[data-tend-attention-count="${tone}"] b`)?.textContent ?? null;
}

async function mount(view: 'day' | 'todo' | 'home', files: Record<string, string> = {}) {
  const context = await setup(files);
  container = document.createElement('div');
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

describe('打开库汇总横幅', () => {
  it('有到期 / 逾期 / 收件箱时出现一条，并列出三项数字', async () => {
    const { root } = await mount('home');
    const banners = root.querySelectorAll('[data-tend-attention]');
    expect(banners).toHaveLength(1);
    const banner = banners[0] as HTMLElement;
    expect(banner.querySelector('[data-tend-attention-count="due"] b')?.textContent).toBe('1');
    expect(banner.querySelector('[data-tend-attention-count="overdue"] b')?.textContent).toBe('1');
    expect(banner.querySelector('[data-tend-attention-count="inbox"] b')?.textContent).toBe('4');
    expect(banner.textContent).toContain('今日到期 1 项');
  });

  it('三项全 0 时不显示空横幅', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const port = new MemoryVaultPort({
      'Tend/杂记.md': '- [ ] 没有日期的任务\n- [x] 已完成 📅 2026-01-01 ✅ 2026-01-02\n',
    });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const host = createHost();
    (host as { repository: unknown }).repository = repo;
    shell = mountTendShell({ container, host, doc: document, now: () => NOW, initialView: 'home' });
    await flush(6);
    expect(shell.root.querySelector('[data-tend-attention]')).toBeNull();
  });

  it('关闭后重挂壳不在本会话再次显示（shouldShow 只允一次）', async () => {
    const context = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    let allowed = true;
    const first = mountTendShell({
      container,
      host: context.host,
      doc: document,
      now: () => NOW,
      initialView: 'home',
      attention: { shouldShow: () => allowed, onShown: () => (allowed = false) },
    });
    await flush(6);
    const banner = first.root.querySelector<HTMLElement>('[data-tend-attention]');
    expect(banner).not.toBeNull();
    banner!.querySelector<HTMLElement>('.tend-attention-x')!.click();
    expect(first.root.querySelector('[data-tend-attention]')).toBeNull();
    first.destroy();

    const second = mountTendShell({
      container,
      host: context.host,
      doc: document,
      now: () => NOW,
      initialView: 'home',
      attention: { shouldShow: () => allowed, onShown: () => (allowed = false) },
    });
    await flush(6);
    expect(second.root.querySelector('[data-tend-attention]')).toBeNull();
    second.destroy();
  });

  it('attention: false 时不挂横幅（测试与不需要汇总的宿主）', async () => {
    const context = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = mountTendShell({
      container,
      host: context.host,
      doc: document,
      now: () => NOW,
      initialView: 'home',
      attention: false,
    });
    await flush(6);
    expect(mounted.root.querySelector('[data-tend-attention]')).toBeNull();
    mounted.destroy();
  });

  it('metadata 未就绪时不出数（避免先闪 0）', async () => {
    const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS });
    let settled = false;
    let fire: (() => void) | null = null;
    (port as unknown as { metadataSettled?: () => boolean }).metadataSettled = () => settled;
    (port as unknown as { onMetadataResolved?: (fn: () => void) => () => void }).onMetadataResolved =
      (fn) => {
        fire = fn;
        return () => {
          fire = null;
        };
      };
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    const host = createHost();
    (host as { repository: unknown }).repository = repo;

    container = document.createElement('div');
    document.body.appendChild(container);
    const bannerHost = document.createElement('div');
    container.appendChild(bannerHost);
    const banner = mountAttentionBanner({
      container: bannerHost,
      repository: repo,
      now: () => NOW,
    });
    const pending = banner.refresh();
    await flush(3);
    // 还没 resolved：索引没建、横幅也没出数
    expect(bannerHost.querySelector('[data-tend-attention]')).toBeNull();

    settled = true;
    const emit = fire as (() => void) | null;
    emit?.();
    await pending;
    await repo.initialize();
    await banner.refresh();
    expect(bannerHost.querySelector('[data-tend-attention]')).not.toBeNull();
    banner.destroy();
  });

  it('点「补计划日」打开收件箱安排面板', async () => {
    const { root } = await mount('home');
    const plan = root.querySelector<HTMLElement>('[data-tend-attention-plan]');
    expect(plan).not.toBeNull();
    plan!.click();
    await flush(6);
    expect(root.querySelector('.tend-inbox-plan')).not.toBeNull();
    // 四条未处理都在面板里，没勾选前不显示落点
    expect(root.querySelectorAll('[data-tend-inbox-task]')).toHaveLength(4);
    expect(root.querySelector('.tend-inbox-plan-hint')?.textContent).toBe('');
  });

  it('宿主永不给 resolved：等待有上限，到点仍按当前索引出数（不能静默不显示）', async () => {
    const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS });
    // 端口「支持」metadataSettled 但永远 false，onMetadataResolved 也订阅得到、
    // 却永远不触发。没有上限时 `whenMetadataSettled()` 会一直挂起，横幅永远空着。
    (port as unknown as { metadataSettled?: () => boolean }).metadataSettled = () => false;
    (port as unknown as { onMetadataResolved?: (fn: () => void) => () => void }).onMetadataResolved =
      () => () => {};
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();

    const bannerHost = document.createElement('div');
    document.body.appendChild(bannerHost);
    const banner = mountAttentionBanner({ container: bannerHost, repository: repo, now: () => NOW });
    vi.useFakeTimers();
    try {
      const pending = banner.refresh();
      // 还没到上限：不出数
      await vi.advanceTimersByTimeAsync(1000);
      expect(bannerHost.querySelector('[data-tend-attention]')).toBeNull();
      await vi.advanceTimersByTimeAsync(8000);
      await pending;
      expect(bannerHost.querySelector('[data-tend-attention]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
      banner.destroy();
    }
  });

  it('一次偏小的快照不会冻成终态：仓库补全后计数与预览自动纠正', async () => {
    const bannerHost = document.createElement('div');
    document.body.appendChild(bannerHost);
    const overdue = task({ id: 'late', title: '逾期一项', dueDate: '2026-03-01', filePath: 'Tend/任务/2026-03.md' });
    const due = task({ id: 'due', title: '今天到期', dueDate: TODAY, filePath: 'Tend/临时.md' });
    const inboxTask = task({ id: 'inbox', title: '收件箱一项' });
    const stub = stubRepository([overdue]);
    const banner = mountAttentionBanner({
      container: bannerHost,
      repository: stub.repository,
      now: () => NOW,
    });

    await banner.refresh();
    expect(countText(bannerHost, 'due')).toBe('0');
    expect(countText(bannerHost, 'overdue')).toBe('1');
    expect(countText(bannerHost, 'inbox')).toBe('0');

    // 索引 / metadata 补全后，仓库广播变化，横幅必须跟上，而不是保留首次快照。
    stub.set([overdue, due, inboxTask]);
    await flush(6);

    expect(countText(bannerHost, 'due')).toBe('1');
    expect(countText(bannerHost, 'overdue')).toBe('1');
    expect(countText(bannerHost, 'inbox')).toBe('1');
    expect(bannerHost.textContent).toContain('收件箱一项');
    expect(bannerHost.querySelector('[data-tend-attention-plan]')?.textContent).toBe(
      '给 1 项补计划日',
    );
    banner.destroy();
  });

  it('首次快照为空不消耗「每会话一次」，补全后仍会显示', async () => {
    const bannerHost = document.createElement('div');
    document.body.appendChild(bannerHost);
    const stub = stubRepository([]);
    let shown = 0;
    const banner = mountAttentionBanner({
      container: bannerHost,
      repository: stub.repository,
      now: () => NOW,
      onShown: () => {
        shown++;
      },
    });

    await banner.refresh();
    expect(bannerHost.querySelector('[data-tend-attention]')).toBeNull();
    expect(shown).toBe(0);

    stub.set([task({ id: 'inbox', title: '后到的收件箱任务' })]);
    await flush(6);
    expect(bannerHost.querySelector('[data-tend-attention]')).not.toBeNull();
    expect(shown).toBe(1);
    banner.destroy();
  });

  it('metadata 到上限后才就绪：先按当前索引出数，迟到 resolved 自动纠正', async () => {
    vi.useFakeTimers();
    const bannerHost = document.createElement('div');
    document.body.appendChild(bannerHost);
    let resolveMetadata!: () => void;
    const metadata = new Promise<void>((resolve) => {
      resolveMetadata = resolve;
    });
    let tasks = [task({ id: 'late', title: '逾期一项', dueDate: '2026-03-01', filePath: 'Tend/任务/2026-03.md' })];
    const repository = {
      async listTasks() {
        return [...tasks];
      },
      getInboxPath() {
        return INBOX;
      },
      whenMetadataSettled() {
        return metadata;
      },
    } as unknown as TendRepository;
    const banner = mountAttentionBanner({ container: bannerHost, repository, now: () => NOW });

    try {
      const pending = banner.refresh();
      await vi.advanceTimersByTimeAsync(8000);
      await pending;
      expect(countText(bannerHost, 'due')).toBe('0');
      expect(countText(bannerHost, 'overdue')).toBe('1');

      tasks = [
        task({ id: 'late', title: '逾期一项', dueDate: '2026-03-01', filePath: 'Tend/任务/2026-03.md' }),
        task({ id: 'due', title: '今天到期', dueDate: TODAY, filePath: 'Tend/临时.md' }),
        task({ id: 'inbox', title: '收件箱一项' }),
      ];
      resolveMetadata();
      // 不手动 call refresh：metadata 迟到就绪本身应触发一次纠正。
      for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0);
      expect(countText(bannerHost, 'due')).toBe('1');
      expect(countText(bannerHost, 'overdue')).toBe('1');
      expect(countText(bannerHost, 'inbox')).toBe('1');
    } finally {
      vi.useRealTimers();
      banner.destroy();
    }
  });

  it('自然跨日：到期 / 逾期按新日期重算，不把昨天数字留到今天', async () => {
    const bannerHost = document.createElement('div');
    document.body.appendChild(bannerHost);
    const manual = manualClock(NOW);
    const stub = stubRepository([
      task({ id: 'late', title: '早就逾期', dueDate: '2026-03-01', filePath: 'Tend/任务/2026-03.md' }),
      task({ id: 'today', title: '今天到期', dueDate: TODAY, filePath: 'Tend/临时.md' }),
      task({ id: 'tomorrow', title: '明天到期', dueDate: '2026-03-05', filePath: 'Tend/临时.md' }),
      task({ id: 'inbox', title: '收件箱一项' }),
    ]);
    const banner = mountAttentionBanner({
      container: bannerHost,
      repository: stub.repository,
      now: () => manual.clock.now(),
      clock: manual.clock,
    });

    await banner.refresh();
    expect(countText(bannerHost, 'due')).toBe('1');
    expect(countText(bannerHost, 'overdue')).toBe('1');
    expect(countText(bannerHost, 'inbox')).toBe('1');

    manual.set(new Date(2026, 2, 5, 0, 0, 1));
    await flush(6);

    // 3/4 的今日到期变成逾期；3/5 的未来任务变成今日到期；收件箱不因换日变化。
    expect(countText(bannerHost, 'due')).toBe('1');
    expect(countText(bannerHost, 'overdue')).toBe('2');
    expect(countText(bannerHost, 'inbox')).toBe('1');
    expect(bannerHost.textContent).toContain('另有 2 项已逾期');
    banner.destroy();
  });

  it('壳注入的时钟跨日：横幅与顶栏「今日到期」芯片一起重算', async () => {
    const context = await setup();
    const manual = manualClock(NOW);
    container = document.createElement('div');
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: context.host,
      doc: document,
      now: () => manual.clock.now(),
      clock: manual.clock,
      initialView: 'home',
    });
    await flush(6);
    expect(countText(shell.root, 'due')).toBe('1');
    expect(
      shell.root.querySelector('[data-tend-chip="dueToday"] .tend-chip-value')?.textContent,
    ).toBe('1');

    manual.set(new Date(2026, 2, 5, 0, 0, 1));
    await flush(6);

    // 3/4 的今日到期在 3/5 变成逾期；同窗口的芯片不能还停在 1。
    expect(countText(shell.root, 'due')).toBe('0');
    expect(countText(shell.root, 'overdue')).toBe('2');
    expect(
      shell.root.querySelector('[data-tend-chip="dueToday"] .tend-chip-value')?.textContent,
    ).toBe('0');
  });

  it('安排面板打开时重扫仓储，不沿用点击瞬间的横幅旧快照', async () => {
    const { root, repo, port } = await mount('home');
    expect(root.querySelector('[data-tend-attention-plan]')?.textContent).toBe('给 4 项补计划日');

    // 在横幅自己的 onChange 之后注册：索引刚补全、横幅 refresh 还在 await 时同步点开面板。
    // 此时横幅 digest 仍是 4；面板若直接吃 snapshot 就只会显示 4。
    let clicked = false;
    const off = repo.onChange(() => {
      if (clicked) return;
      clicked = true;
      root.querySelector<HTMLElement>('[data-tend-attention-plan]')!.click();
    });
    port.externalEdit(INBOX, `${TASKS}- [ ] 面板打开瞬间新增的任务\n`);
    await flush(10);
    off();

    expect(clicked).toBe(true);
    const rows = [...root.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    expect(rows).toHaveLength(5);
    expect(rows.some((row) => row.textContent?.includes('面板打开瞬间新增的任务'))).toBe(true);
  });

  it('安排面板与磁盘收件箱一致：新增一行后打开面板也出现新行', async () => {
    const { root, port } = await mount('home');
    const plan = root.querySelector<HTMLElement>('[data-tend-attention-plan]');
    expect(plan?.textContent).toBe('给 4 项补计划日');

    port.externalEdit(INBOX, `${TASKS}- [ ] 后来新增的收件箱任务\n`);
    await flush(6);
    expect(root.querySelector('[data-tend-attention-plan]')?.textContent).toBe(
      '给 5 项补计划日',
    );

    root.querySelector<HTMLElement>('[data-tend-attention-plan]')!.click();
    await flush(8);
    const rows = [...root.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    expect(rows).toHaveLength(5);
    expect(rows.some((row) => row.textContent?.includes('后来新增的收件箱任务'))).toBe(true);
  });
});

describe('顶栏「消息」胶囊', () => {
  it('位于「便签」左侧，数字按今日到期 + 逾期 + 收件箱求和', async () => {
    const { root } = await mount('home');
    const chips = [...root.querySelectorAll<HTMLElement>('.tend-chips > .tend-chip')];
    expect(chips.map((chip) => chip.getAttribute('data-tend-chip'))).toEqual([
      'messages',
      'notes',
      'openTasks',
      'activeProjects',
      'dueToday',
      'favorites',
    ]);
    expect(chips[0]?.nextElementSibling?.getAttribute('data-tend-chip')).toBe('notes');
    expect(
      root.querySelector('[data-tend-chip="messages"] .tend-chip-label')?.textContent,
    ).toBe('消息');
    // 今日到期 1 + 逾期 1 + 收件箱 4 = 6（与横幅同一套 buildVaultDigest）
    expect(
      root.querySelector('[data-tend-chip="messages"] .tend-chip-value')?.textContent,
    ).toBe('6');
  });

  it('关闭横幅后点「消息」重新打开', async () => {
    const { root } = await mount('home');
    expect(root.querySelectorAll('[data-tend-attention]')).toHaveLength(1);

    root.querySelector<HTMLElement>('.tend-attention-x')!.click();
    expect(root.querySelector('[data-tend-attention]')).toBeNull();

    root.querySelector<HTMLElement>('[data-tend-chip="messages"]')!.click();
    expect(root.querySelectorAll('[data-tend-attention]')).toHaveLength(1);
  });

  it('横幅已显示时点「消息」只滚到可见，不关闭', async () => {
    const { root } = await mount('home');
    const banner = root.querySelector<HTMLElement>('[data-tend-attention]')!;
    const scroll = vi.fn();
    (banner as HTMLElement & { scrollIntoView: typeof scroll }).scrollIntoView = scroll;

    root.querySelector<HTMLElement>('[data-tend-chip="messages"]')!.click();

    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(root.querySelectorAll('[data-tend-attention]')).toHaveLength(1);
  });

  it('三项全 0 时不弹空横幅，点「消息」提示暂无新消息', async () => {
    const { root } = await mount('home', {
      [INBOX]: '# 收件箱\n\n- [x] 已完成 📅 2026-03-01 ✅ 2026-03-02\n',
    });
    expect(root.querySelector('[data-tend-attention]')).toBeNull();
    expect(
      root.querySelector('[data-tend-chip="messages"] .tend-chip-value')?.textContent,
    ).toBe('0');

    root.querySelector<HTMLElement>('[data-tend-chip="messages"]')!.click();

    expect(root.querySelector('[data-tend-attention]')).toBeNull();
    expect(root.querySelector('.tend-toast')?.textContent).toBe('暂无新消息');
  });

  it('会话对象：手动重开清除 dismissed，但不恢复自动出示额度', () => {
    const session = createAttentionSession();
    expect(session.shouldAutoShow()).toBe(true);
    session.markAutoShown();
    session.markDismissed();
    expect(session.shouldAutoShow()).toBe(false);

    session.prepareManualReopen();
    expect(session.dismissed).toBe(false);
    expect(session.autoShown).toBe(true);
    expect(session.shouldAutoShow()).toBe(false);
  });

  it('关闭主视图再挂壳不会自动出示；之后点「消息」仍可重开（插件会话态接线）', async () => {
    const app = new App(buildPreviewFiles(NOW));
    plugin = new TendPlugin(app as never, PLUGIN_MANIFEST as never);
    await plugin.onload();
    await plugin.repository.whenTaskScanSettled?.();

    const firstHost = document.createElement('div');
    document.body.appendChild(firstHost);
    const first = plugin.attachShell(firstHost);
    await flush(8);
    expect(first.root.querySelector('[data-tend-attention]')).not.toBeNull();
    first.root.querySelector<HTMLElement>('.tend-attention-x')!.click();
    expect(first.root.querySelector('[data-tend-attention]')).toBeNull();

    plugin.releaseShell();

    const secondHost = document.createElement('div');
    document.body.appendChild(secondHost);
    const second = plugin.attachShell(secondHost);
    await flush(8);
    // 会话态在插件宿主上：重挂壳不会让自动额度复位。
    expect(second.root.querySelector('[data-tend-attention]')).toBeNull();

    second.root.querySelector<HTMLElement>('[data-tend-chip="messages"]')!.click();
    expect(second.root.querySelectorAll('[data-tend-attention]')).toHaveLength(1);
  });
});
