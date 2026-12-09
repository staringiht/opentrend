// @vitest-environment jsdom
/**
 * 打开库补生成循环实例（or-r1）的插件级回归。
 *
 * 覆盖产品口径：只在 workspace layout ready 后开始；等 metadata 就绪；
 * 有主视图横幅时等首轮出示尝试（插入 DOM 或判定无需出示）后再写回；
 * 没有横幅宿主时只等很短宽限；写回走仓储已有 generationQueue；自动路径
 * 0 条保持安静，命令路径仍提示「没有需要生成的新实例」。另覆盖官方宿主
 * 恢复视图时 leaf 已存在、attachShell 晚于 200ms 的时序回归。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CachedMetadata } from 'obsidian';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import TendPlugin from '../main';
import { MarkdownTendRepository } from '../src/storage/repository';
import { MemoryVaultPort } from './helpers/memoryVault';
import { todayLocal } from '../src/storage/date';
import { VIEW_TYPE } from '../src/constants';

installDomExtensions();

const manifest = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.7',
  minAppVersion: '1.5.0',
  description: 'Tend open recurrence test',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

const RULE = 'Tend/循环/每日整理.md';
const INSTANCES = 'Tend/循环/实例.md';
const INBOX = 'Tend/收件箱.md';
const NOW = new Date(2026, 2, 4, 9, 0, 0);
const TODAY = '2026-03-04';

/** 正式窗口夹具：英文工程规则写独立实例文件，应补 3 条。 */
const OR_RULE = 'Tend/循环/OR-open-gen.md';
const OR_INSTANCES = 'Tend/循环/OR-open-instances.md';
/** 正式窗口夹具：中文文件名、无 nextDue，默认写到 `循环/实例.md`，应补 1 条。 */
const DAILY_RULE = 'Tend/循环/每日站会.md';

let plugin: TendPlugin | null = null;

afterEach(() => {
  plugin?.onunload();
  plugin = null;
  document.body.className = '';
  document.body.innerHTML = '';
});

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function ruleContent(nextDue = '2026-03-01'): string {
  return [
    '---',
    'tend: recurrence',
    'title: 每日整理',
    'rule: every day',
    'status: active',
    `start: ${nextDue}`,
    `nextDue: ${nextDue}`,
    'estimate: 30',
    'generatedCount: 0',
    '---',
    '规则备注',
  ].join('\n');
}

/** 对应正式窗口的 OR-open-gen：start / nextDue / targetFile 齐全，补 3 天。 */
function orRuleContent(): string {
  return [
    '---',
    'tend: recurrence',
    'title: OR-open-gen',
    'rule: every day',
    'status: active',
    'start: 2026-03-02',
    'nextDue: 2026-03-02',
    `targetFile: ${OR_INSTANCES}`,
    'generatedCount: 0',
    '---',
    '工程规则备注',
  ].join('\n');
}

/** 对应正式窗口的每日站会：中文路径、无 nextDue，默认写到 `循环/实例.md`。 */
function dailyRuleContent(): string {
  return [
    '---',
    'tend: recurrence',
    'title: 每日站会',
    'rule: every day',
    'status: active',
    'start: 2026-03-04',
    'generatedCount: 0',
    '---',
    '站会规则备注',
  ].join('\n');
}

/** 完整写回前集合：今日到期 0 / 逾期 5 / 收件箱 2（与 2026-12-01 正式窗口同口径）。 */
function fullPreWriteFiles(): Record<string, string> {
  return {
    [INBOX]: '- [ ] 收件箱一\n- [ ] 收件箱二\n',
    'Tend/项目/验收项目.md': '# 验收项目\n\n- [ ] 逾期一 📅 2026-03-01\n',
    'Tend/临时-M6-演示.md': '- [ ] 逾期二 📅 2026-03-02\n',
    'fixture-A.md': '- [ ] 逾期三 📅 2026-03-01\n',
    'fixture-B.md': '- [ ] 逾期四 📅 2026-03-02\n',
    'fixture-C.md': '- [ ] 逾期五 📅 2026-03-03\n',
  };
}

/** 起一个 layout 尚未就绪的插件；测试自己决定何时放行 layout。 */
async function createPendingPlugin(): Promise<App> {
  const app = new App([]);
  app.workspace.layoutReady = false;
  plugin = new TendPlugin(app as never, manifest as never);
  await plugin.onload();
  return app;
}

/**
 * 把插件内部存储替换成可控的内存仓储。
 *
 * 真实 Obsidian 里 metadata 是由宿主解析的；这里用 MemoryVaultPort 手动控制
 * `metadataSettled` 的时序，才能断言「metadata 就绪前不写回」。
 */
async function useMemoryRepository(
  options: {
    metadataSettled?: boolean;
    /** 是否已经在订阅时 resolved；缺省跟 `metadataSettled` 一致。 */
    metadataResolved?: boolean;
    files?: Record<string, string>;
    includeDefaultRule?: boolean;
    /** 在仓储初始化之前配置端口（模拟 TFile 不可见 / 直读失败等宿主时序）。 */
    configurePort?(port: MemoryVaultPort): void;
  } = {},
): Promise<{
  port: MemoryVaultPort;
  repo: MarkdownTendRepository;
  releaseMetadata(): void;
}> {
  if (!plugin) throw new Error('plugin 尚未创建');
  const holder = plugin as unknown as { store: MarkdownTendRepository };
  // 先收掉 onload 建的空仓储，避免测试结束后留下后台建索引任务。
  await holder.store.initialize();
  holder.store.dispose();

  const port = new MemoryVaultPort({
    ...(options.includeDefaultRule === false ? {} : { [RULE]: ruleContent() }),
    ...options.files,
  });
  options.configurePort?.(port);
  let settled = options.metadataSettled ?? true;
  const initiallyResolved = options.metadataResolved ?? settled;
  const waiters = new Set<() => void>();
  Object.assign(port, {
    metadataSettled: () => settled,
    onMetadataResolved: (listener: () => void) => {
      // 真实端口已经 resolved 时会立即回调；这里同样支持「事件晚于订阅」。
      if (initiallyResolved) {
        listener();
        return () => {};
      }
      waiters.add(listener);
      return () => waiters.delete(listener);
    },
  });

  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  holder.store = repo;
  plugin.repository = repo;

  return {
    port,
    repo,
    releaseMetadata(): void {
      settled = true;
      for (const listener of [...waiters]) listener();
      waiters.clear();
    },
  };
}

function notices(): string[] {
  return [...document.querySelectorAll('.tend-preview-notice')].map(
    (el) => el.textContent ?? '',
  );
}

/** 当前横幅三项计数；横幅还没插入时返回 null。 */
function bannerCounts(app: App): string[] | null {
  const leaf = app.workspace.getLeavesOfType(VIEW_TYPE)[0] as unknown as {
    containerEl?: HTMLElement;
  };
  const banner = leaf?.containerEl?.querySelector<HTMLElement>('[data-tend-attention]');
  if (!banner) return null;
  return (['due', 'overdue', 'inbox'] as const).map(
    (tone) =>
      banner.querySelector(`[data-tend-attention-count="${tone}"] b`)?.textContent ?? '',
  );
}

function generatedCount(port: MemoryVaultPort): number {
  const content = port.peek(RULE) ?? '';
  const match = /generatedCount:\s*(\d+)/.exec(content);
  return match ? Number(match[1]) : 0;
}

function generatedCountFor(port: MemoryVaultPort, path: string): number {
  const content = port.peek(path) ?? '';
  const match = /generatedCount:\s*(\d+)/.exec(content);
  return match ? Number(match[1]) : 0;
}

function countLines(content: string | undefined, title: string): number {
  return (content?.match(new RegExp(`^- \\[ \\] ${title}`, 'gm')) ?? []).length;
}

describe('打开库补生成：时序、提示与并发', () => {
  it('layout / metadata 就绪前不写回；无横幅宿主时等短宽限后生成并提示', async () => {
    await createPendingPlugin();
    const { port, releaseMetadata } = await useMemoryRepository({ metadataSettled: false });
    const writesBefore = port.writeCount;

    // layout 还没 ready：onLayoutReady 回调不能触发任何写回。
    await delay(300);
    expect(port.writeCount).toBe(writesBefore);
    expect(port.exists(INSTANCES)).toBe(false);

    const app = plugin!.app as unknown as App;
    app.workspace.markLayoutReady();
    // layout 已就绪但 metadata 未就绪：继续等，不抢跑。
    await delay(300);
    expect(port.writeCount).toBe(writesBefore);
    expect(port.exists(INSTANCES)).toBe(false);

    // metadata 到位后没有打开 Tend（没有横幅宿主），短宽限后自动生成。
    releaseMetadata();
    await plugin!.whenOpenGenerationSettled();

    expect(port.exists(INSTANCES)).toBe(true);
    expect((port.peek(INSTANCES)?.match(/^- \[ \] 每日整理/gm) ?? []).length).toBe(4);
    expect(notices()).toContain('Tend：已生成 4 条循环实例');
  });

  it('主视图会挂横幅时，等首轮出示尝试完成后再写回', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      files: {
        [INBOX]: `- [ ] 今天到期的一项 📅 ${todayLocal()}\n`,
      },
    });

    // 拦住宿主的任务扫描：横幅首轮 refresh 会停在这里，模拟界面尚未出示。
    const originalList = repo.listTasks.bind(repo);
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    repo.listTasks = async () => {
      scanStarted();
      await scanGate;
      return originalList();
    };

    // 先打开 Tend：壳挂载横幅，但首轮扫描被挡住。
    await plugin!.activateView();
    app.workspace.markLayoutReady();

    await started;
    await delay(50);
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);

    // 放行首轮扫描：横幅完成首次出示尝试后，补生成才入队。
    releaseScan();
    await plugin!.whenOpenGenerationSettled();

    const leaf = app.workspace.getLeavesOfType(VIEW_TYPE)[0] as unknown as {
      containerEl?: HTMLElement;
    };
    expect(leaf.containerEl?.querySelector('[data-tend-attention]')).not.toBeNull();
    expect(port.exists(INSTANCES)).toBe(true);
    expect(notices()).toContain('Tend：已生成 4 条循环实例');
  });

  it('官方宿主时序：恢复的 leaf 已存在但 onOpen 晚于 200ms 时，不得提前写盘', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      files: {
        [INBOX]: `- [ ] 今天到期的一项 📅 ${todayLocal()}\n`,
      },
    });

    // 还原官方宿主：workspace 里已有 Tend leaf、视图工厂已跑过，但 onOpen /
    // attachShell 比 metadata 就绪晚了几百毫秒。
    const leaf = app.workspace.getLeaf();
    await leaf.setViewState({ type: VIEW_TYPE, deferOpen: true });
    expect(app.workspace.getLeavesOfType(VIEW_TYPE)).toContain(leaf);
    expect(leaf.getViewState().type).toBe(VIEW_TYPE);

    // 记录真正调用仓储生成时，横幅是否已经完成首次出示尝试（已插入 DOM）。
    let bannerPresentAtGenerate: boolean | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      bannerPresentAtGenerate =
        leaf.containerEl?.querySelector('[data-tend-attention]') != null;
      return originalGenerate(today);
    };

    app.workspace.markLayoutReady();

    // 超过旧的 200ms 宽限：不得写盘、不得出现实例文件、不得发「已生成」提示。
    await delay(450);
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);
    expect(notices()).toEqual([]);

    // onOpen 完成、横幅首轮出示插入 DOM 之后，补生成才允许写回。
    await leaf.finishOpen();
    await plugin!.whenOpenGenerationSettled();

    expect(bannerPresentAtGenerate).toBe(true);
    expect(port.exists(INSTANCES)).toBe(true);
    expect(notices()).toContain('Tend：已生成 4 条循环实例');
  });

  it('短宽限内出现恢复中的 leaf 时，取消无宿主提前写盘', async () => {
    const app = await createPendingPlugin();
    const { port } = await useMemoryRepository();

    app.workspace.markLayoutReady();
    // 短宽限开始后才收到恢复中的 leaf：工厂先跑，onOpen / attachShell 仍未开始。
    await delay(50);
    const leaf = app.workspace.getLeaf();
    await leaf.setViewState({ type: VIEW_TYPE, deferOpen: true });

    // 已经超过旧的 200ms 宽限，但宿主信号在窗口内出现过，必须继续等壳。
    await delay(400);
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);
    expect(notices()).toEqual([]);

    await leaf.finishOpen();
    await plugin!.whenOpenGenerationSettled();
    expect(port.exists(INSTANCES)).toBe(true);
  });

  it('自动路径 0 条保持安静；命令路径仍提示没有需要生成的新实例', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      files: { [RULE]: ruleContent(TODAY) },
    });
    // 打开库前实例已经是今天的最新状态，自动补生成应为 0。
    const prepared = await repo.generateRecurrenceInstances(TODAY);
    expect(prepared.generated).toBe(1);
    document.body.innerHTML = '';

    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    expect(notices()).toEqual([]);
    expect(port.exists(INSTANCES)).toBe(true);

    await plugin!.generateRecurrenceInstances();
    expect(notices()).toEqual(['Tend：没有需要生成的新实例']);
  });

  it('when done 打开库只生成一条，不会把错过的过去日期补一串', async () => {
    const app = await createPendingPlugin();
    const { port } = await useMemoryRepository({
      includeDefaultRule: false,
      files: {
        'Tend/循环/按完成日每日.md': [
          '---',
          'tend: recurrence',
          'title: 按完成日每日',
          'rule: every day when done',
          'status: active',
          'start: 2026-03-01',
          'nextDue: 2026-03-01',
          '---',
          '',
        ].join('\n'),
      },
    });

    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    const content = port.peek(INSTANCES) ?? '';
    expect((content.match(/^- \[ \]/gm) ?? []).length).toBe(1);
    expect(content).toContain('📅 2026-03-04');
    expect(content).not.toContain('📅 2026-03-01');
    expect(notices()).toEqual(['Tend：已生成 1 条循环实例']);
  });

  it('与生成命令并发触发时走同一队列：实例行与 generatedCount 都不翻倍', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository();

    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    let autoStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      autoStarted = resolve;
    });
    let firstCall = true;
    repo.generateRecurrenceInstances = (today?: string) => {
      if (firstCall) {
        firstCall = false;
        autoStarted();
      }
      return originalGenerate(today);
    };

    app.workspace.markLayoutReady();
    // 等自动路径真正进入仓储生成，再同一时刻触发命令。
    await started;
    const command = plugin!.generateRecurrenceInstances();
    const auto = plugin!.whenOpenGenerationSettled();
    await Promise.all([auto, command]);

    const content = port.peek(INSTANCES) ?? '';
    expect((content.match(/^- \[ \] 每日整理/gm) ?? []).length).toBe(4);
    expect((content.match(/\^tend-/g) ?? []).length).toBe(4);
    expect(generatedCount(port)).toBe(4);
  });
  it('布局已写明会恢复 Tend、但叶子 200ms 内还观察不到时，等壳与首次出示后再写回', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      files: {
        [INBOX]: `- [ ] 今天到期的一项 📅 ${todayLocal()}\n`,
      },
    });

    // 官方 workspace.json 形状：布局里已有 Tend 叶子，但此时 leaf 还没构造，
    // getLeavesOfType / iterateAllLeaves / 工厂 / 壳都没有信号。
    app.workspace.setLayout({
      main: {
        id: 'main',
        type: 'split',
        direction: 'vertical',
        children: [
          { id: 'restored-tend', type: 'leaf', state: { type: VIEW_TYPE } },
        ],
      },
      left: { id: 'left', type: 'split', direction: 'horizontal', children: [] },
      right: { id: 'right', type: 'split', direction: 'horizontal', children: [] },
      active: 'restored-tend',
    });

    let generateCalls = 0;
    let bannerPresentAtGenerate: boolean | null = null;
    let leaf: Awaited<ReturnType<typeof app.workspace.getLeaf>> | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      generateCalls++;
      bannerPresentAtGenerate =
        leaf?.containerEl?.querySelector('[data-tend-attention]') != null;
      return originalGenerate(today);
    };

    app.workspace.markLayoutReady();

    // 超过旧的 200ms 宽限：布局说会恢复 Tend，就不得按无宿主提前写盘。
    await delay(450);
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);
    expect(notices()).toEqual([]);
    expect(generateCalls).toBe(0);

    // 叶子这时才构造，onOpen / attachShell 完成后横幅才有机会首次出示。
    leaf = app.workspace.getLeaf();
    await leaf.setViewState({ type: VIEW_TYPE, deferOpen: true });
    await leaf.finishOpen();
    await plugin!.whenOpenGenerationSettled();

    expect(bannerPresentAtGenerate).toBe(true);
    expect(port.exists(INSTANCES)).toBe(true);
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
  });

  it('快照漏掉中文规则时仍一次补齐两条规则：4 条实例、两份计数，不留到下次开库', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      includeDefaultRule: false,
      files: {
        [OR_RULE]: orRuleContent(),
        [DAILY_RULE]: dailyRuleContent(),
      },
    });

    // 模拟正式窗口：getMarkdownFiles() 还没有列出中文规则；metadataCache 也只是
    // 一个空 frontmatter 对象。文件本身 exists 且可直接读，生成前必须能看到它。
    port.omittedFromMarkdownList.add(DAILY_RULE);
    port.stubEmptyFrontMatter(DAILY_RULE);

    const generatedSizes: number[] = [];
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      const result = await originalGenerate(today);
      generatedSizes.push(result.generated);
      return result;
    };

    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    // 只允许一次生成把两条规则都算进去，不能先写 3 条、另一条留到下次开库。
    expect(generatedSizes).toEqual([4]);
    expect(countLines(port.peek(OR_INSTANCES), 'OR-open-gen')).toBe(3);
    expect(countLines(port.peek(INSTANCES), '每日站会')).toBe(1);
    expect(generatedCountFor(port, OR_RULE)).toBe(3);
    expect(generatedCountFor(port, DAILY_RULE)).toBe(1);
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
  });

  it('正式窗口残差：layoutReady 提前说 metadata 就绪时，首次横幅仍等完整写回前集合', async () => {
    // 完整写回前集合：今日到期 0 / 逾期 5 / 收件箱 2（与正式窗口同口径）。
    const fullFiles = fullPreWriteFiles();
    const app = await createPendingPlugin();
    const { port, repo, releaseMetadata } = await useMemoryRepository({
      metadataSettled: true,
      // 官方宿主 layoutReady 已为 true 但 metadataCache 还在解析：端口会误报
      // 「已就绪」，真正的 resolved 要到完整文件列表可用后才来。
      metadataResolved: false,
      files: fullFiles,
    });

    // 第一轮只让一份文件可见（对应正式窗口的 0/1/0）；目录直列先也不完整。
    const visible = new Set(['Tend/项目/验收项目.md']);
    for (const path of Object.keys(fullFiles)) {
      if (visible.has(path)) continue;
      port.omittedFromMarkdownList.add(path);
      port.omittedFromFolderList.add(path);
    }
    await repo.rebuild();
    expect(await repo.listTasks()).toHaveLength(1);

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      const leaf = app.workspace.getLeavesOfType(VIEW_TYPE)[0] as unknown as {
        containerEl?: HTMLElement;
      };
      const banner = leaf.containerEl?.querySelector<HTMLElement>('[data-tend-attention]');
      countsAtGenerate = banner
        ? (['due', 'overdue', 'inbox'] as const).map(
            (tone) =>
              banner.querySelector(`[data-tend-attention-count="${tone}"] b`)?.textContent ??
              '',
          )
        : null;
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await delay(150);

    const leaf = app.workspace.getLeavesOfType(VIEW_TYPE)[0] as unknown as {
      containerEl?: HTMLElement;
    };
    // 偏小快照期间：横幅不得插入、首次出示不得上报（写回也就不会开始）。
    expect(leaf.containerEl?.querySelector('[data-tend-attention]')).toBeNull();
    expect(port.writeCount).toBe(0);
    expect(notices()).toEqual([]);

    // 文件列表补全 + 真正的 resolved 到达：首次插入必须是完整写回前集合。
    port.omittedFromMarkdownList.clear();
    port.omittedFromFolderList.clear();
    releaseMetadata();
    await plugin!.whenOpenGenerationSettled();

    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(leaf.containerEl?.querySelector('[data-tend-attention]')).not.toBeNull();
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
  });

  it('第一次 resolved 已到但各文件 listItems 仍为空时，正文兜底扫全并在写回前出示 0/5/2', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      metadataSettled: true,
      // 官方 1.15.1：resolved 已经到，但每个文件的缓存还是空 listItems（未解析）。
      metadataResolved: true,
      files: fullPreWriteFiles(),
    });
    port.getMetadata = () => ({ listItems: [] } as CachedMetadata);
    await repo.rebuild();

    // 空数组不是「整库没有任务」：正文兜底必须扫出完整写回前 7 条。
    expect(await repo.listTasks()).toHaveLength(7);

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      countsAtGenerate = bannerCounts(app);
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    // 写回开始的那一刻横幅已经插入，且仍是写回前的稳定计数，不是 2/8/2。
    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(bannerCounts(app)).not.toBeNull();
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
  });

  it('目录直列已看到正文但 TFile 还没进 vault：适配器直读扫全，先 0/5/2 再写回', async () => {
    const app = await createPendingPlugin();
    const files = fullPreWriteFiles();
    const { port, repo } = await useMemoryRepository({
      metadataSettled: true,
      metadataResolved: true,
      files,
      configurePort(port) {
        // 官方 8895b34：adapter.list 已能看到全部正文，但 getAbstractFileByPath
        // 仍为 null、cachedRead 抛错。旧实现会把这些路径直接 dropFile，
        // 整库任务数冻成 0 后立刻放行写回。
        for (const path of Object.keys(files)) {
          if (path.startsWith('Tend/')) port.hiddenFromVault.add(path);
        }
      },
    });

    // 真实索引必须靠 adapter.read 直读扫出完整写回前集合，而不是 0。
    expect(await repo.listTasks()).toHaveLength(7);

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      countsAtGenerate = bannerCounts(app);
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(port.exists(INSTANCES)).toBe(true);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
  });

  it('列到路径但 cachedRead 与适配器直读都不可用：whenTaskScanSettled 不返回，放行事件后才 0/5/2 再写回', async () => {
    const app = await createPendingPlugin();
    const files = fullPreWriteFiles();
    const { port, repo } = await useMemoryRepository({
      metadataSettled: true,
      metadataResolved: true,
      files,
      configurePort(port) {
        // 保留一个逾期项可读：若把「已经读到的部分注意力项」当成完整快照，
        // 旧实现会先闪 0/1/0 并放行写回。其余文件一半 TFile 不可见且直读失败，
        // 一半 cachedRead 返回空串且直读失败。
        Object.keys(files).forEach((path, index) => {
          if (path === 'Tend/项目/验收项目.md') return;
          port.diskReadFails.add(path);
          if (index % 2 === 0) port.hiddenFromVault.add(path);
          else port.emptyCachedRead.add(path);
        });
      },
    });

    // 这一轮确实读不全：不能返回「已就绪」，也不能把 0 当成完整快照。
    let scanSettled = false;
    const scan = repo.whenTaskScanSettled().then(() => {
      scanSettled = true;
    });
    await delay(120);
    expect(scanSettled).toBe(false);

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      countsAtGenerate = bannerCounts(app);
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await delay(250);
    // 空快照 / 读失败：不插入、不上报、不写盘。
    expect(bannerCounts(app)).toBeNull();
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);
    expect(notices()).toEqual([]);

    // TFile 迟到：真实 create / metadata 事件唤醒完整重扫，走缓存读成功。
    for (const path of Object.keys(files)) port.revealInVault(path);
    await scan;
    await plugin!.whenOpenGenerationSettled();

    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(bannerCounts(app)).not.toBeNull();
    expect(port.exists(INSTANCES)).toBe(true);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
  });

  it('cachedRead 对有内容的文件返回空串：不得当成 0 任务，直读后仍先 0/5/2 再写回', async () => {
    const app = await createPendingPlugin();
    const files = fullPreWriteFiles();
    const { port, repo } = await useMemoryRepository({
      metadataSettled: true,
      metadataResolved: true,
      files,
      configurePort(port) {
        // Loading 期间 cachedRead 返回空串但不抛错；stat 明说磁盘上 size > 0。
        for (const path of Object.keys(files)) port.emptyCachedRead.add(path);
      },
    });

    expect(await repo.listTasks()).toHaveLength(7);

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      countsAtGenerate = bannerCounts(app);
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(port.exists(INSTANCES)).toBe(true);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
  });

  it('真正空库：完整扫描立即结束，不卡 8 秒、不上横幅、自动路径保持安静', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      includeDefaultRule: false,
      metadataSettled: true,
      metadataResolved: true,
    });

    const settled = await Promise.race([
      repo.whenTaskScanSettled().then(() => true),
      delay(500).then(() => false),
    ]);
    expect(settled).toBe(true);
    expect(await repo.listTasks()).toHaveLength(0);

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await plugin!.whenOpenGenerationSettled();

    expect(bannerCounts(app)).toBeNull();
    expect(port.writeCount).toBe(0);
    expect(notices()).toEqual([]);
  });

  it('resolved 已到、任务索引仍为 0 而循环规则已可见时，完整快照出示前不得写盘', async () => {
    const app = await createPendingPlugin();
    const { port, repo } = await useMemoryRepository({
      metadataSettled: true,
      metadataResolved: true,
      files: fullPreWriteFiles(),
    });

    // 规则列举已经能看到循环规则（走目录直列，不依赖任务索引）。
    expect(await repo.listRecurrenceRules()).toHaveLength(1);

    // 模拟正式窗口：任务索引仍是 0，完整写回前集合要晚一步才拿到。
    let scanComplete = false;
    const originalList = repo.listTasks.bind(repo);
    repo.listTasks = async () => (scanComplete ? originalList() : []);
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    const originalScan = repo.whenTaskScanSettled.bind(repo);
    repo.whenTaskScanSettled = async () => {
      await scanGate;
      await originalScan();
    };

    let countsAtGenerate: string[] | null = null;
    const originalGenerate = repo.generateRecurrenceInstances.bind(repo);
    repo.generateRecurrenceInstances = async (today?: string) => {
      countsAtGenerate = bannerCounts(app);
      return originalGenerate(today);
    };

    await plugin!.activateView();
    app.workspace.markLayoutReady();
    await delay(250);

    // 芯片 / 任务索引还是 0、规则已经能列出来：不得据此提前写盘。
    expect(port.writeCount).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);
    expect(notices()).toEqual([]);
    expect(bannerCounts(app)).toBeNull();

    // 完整写回前快照到位：先插入 0/5/2，再放行补生成。
    scanComplete = true;
    releaseScan();
    await plugin!.whenOpenGenerationSettled();

    expect(countsAtGenerate).toEqual(['0', '5', '2']);
    expect(bannerCounts(app)).not.toBeNull();
    expect(notices()).toEqual(['Tend：已生成 4 条循环实例']);
    expect(countLines(port.peek(INSTANCES), '每日整理')).toBe(4);
  });
});

