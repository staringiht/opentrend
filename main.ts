import { cancelTimer, scheduleTimer, type TimerHandle } from './src/storage/yieldToMain';
/**
 * Tend 插件入口（第 1 阶段：骨架 + 存储层）。
 *
 * 职责：
 * 1. 注册主视图 tend-main（ItemView），ribbon 图标与命令都打开/聚焦它
 * 2. 用一个始终存活的壳容器承载主视图
 * 3. 设置页（外观 / 存储 / 关于）与 data.json 持久化（只存 UI 偏好与计时状态）
 * 4. 实例化存储层 `MarkdownTendRepository`，注册「撤销上一次写回」命令
 *
 * 视图仍是空状态：不渲染任何真实数据（第 2 阶段起再由视图读取 repository）。
 */
import {
  App,
  EventRef,
  ItemView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  type SettingDefinitionItem,
  TAbstractFile,
  TFile,
  WorkspaceLeaf,
  requireApiVersion,
} from 'obsidian';
import { VIEW_TYPE } from './src/constants';
import { DEFAULT_VIEW, resolveViewId, type ViewId } from './src/router';
import {
  DEFAULT_MOTTO,
  mergeSettings,
  normalizeLifetimeStartDate,
  normalizeMotto,
  normalizeNickname,
  normalizePalette,
  normalizeRootFolder,
  normalizeDailyTaskFolder,
  normalizeNewTaskLanding,
  normalizeQuadrantFlags,
  normalizeScanPath,
  normalizeScanPaths,
  isNewTaskLanding,
  isPalette,
  isSkinMode,
  type NewTaskLanding,
  paletteLabel,
  PALETTES,
  serializeSettings,
  skinModeLabel,
  SKIN_MODES,
  type Palette,
  type SkinMode,
  type TendSettings,
  type TimerStatus,
} from './src/settings';
import type { TendPluginHost, Unsubscribe } from './src/host';
import { mountTendShell, type TendShell } from './src/shell';
import type { TendRepository } from './src/model/repository';
import { MarkdownTendRepository } from './src/storage/repository';
import { ObsidianVaultPort, normalizePath } from './src/storage/vaultPort';
import { timeLocal, todayLocal } from './src/storage/date';
import { createEmptyStartupMetrics, type StartupMetrics } from './src/storage/startupMetrics';
import { normalizeTodoListId, type TodoListId } from './src/model/smartList';
import type { Quadrant } from './src/model/types';
import { resolveTaskLanding as resolveLanding, type TaskLanding } from './src/model/landing';
import { createDatePicker } from './src/ui/datePicker';
import { waitForMetadata } from './src/ui/digest';
import { createAttentionSession } from './src/ui/attentionSession';
import { DONATE_HINT, DONATE_TITLE, openDonateModal } from './src/ui/donate';
import { BackupModal } from './src/ui/backupModal';
import { mountSkinPreviewGrid, type SkinPreviewGridHandle } from './src/ui/skinPreviewGrid';
import { registerTendBasesView } from './src/bases/basesRegistration';
import { openOrCreateBaseFile } from './src/storage/basesFiles';
import type { BasesTemplateId } from './src/model/basesTemplates';
import { t, language } from './src/i18n';
import {
  openDailyReviewNote,
  openWeeklyReviewNote,
  reviewFailureMessage,
  reviewOutcomeMessage,
} from './src/review';

/** 自动与命令共用同一套提示文案，避免两条路径口径漂移。 */
const NOTICE_STORAGE_NOT_READY = t('main.notice.storageNotReady');
const NOTICE_RECURRENCE_NONE = t('main.notice.recurrenceNone');
const noticeRecurrenceGenerated = (count: number): string =>
  t('main.notice.recurrenceGenerated', { count });
const noticeRecurrenceFailed = (error: unknown): string =>
  t('main.notice.recurrenceFailed', { error: (error as Error).message });

/**
 * 确认「本会话会挂打开库汇总横幅宿主」的短宽限。
 *
 * layout + metadata 就绪后如果用户还没打开 Tend，不能为了等横幅无限拖住写回；
 * 先给界面一个很短的确认窗口。窗口内一旦出现主视图 leaf / 视图工厂 / 壳等
 * 任一信号，就说明横幅宿主已存在，必须转为等壳与首次出示，不能再按「无宿主」
 * 提前写盘（官方宿主上恢复视图的 attachShell 可能晚于 metadata 几百毫秒）。
 */
const BANNER_HOST_GRACE_MS = 200;

/**
 * 已确认有横幅宿主时等壳的安全上限（与 metadata 的 8 秒一致）。
 *
 * 残留 leaf 可能永远不再调用 attachShell；到期仍无壳就按现有无宿主路径继续，
 * 避免打开库补生成被一个死 leaf 永久卡住。
 */
const BANNER_HOST_WAIT_LIMIT_MS = 8000;

/** 后台索引在首帧 + layout 就绪后的延迟（500–1000ms 区间内避免与首屏抢主线程）。 */
const DEFERRED_INDEX_DELAY_MS = 600;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** 从 workspace 布局判断「本会话会恢复 Tend 主视图」的三态结果。 */
type BannerLayoutState = 'present' | 'absent' | 'unknown';

/** 等横幅宿主信号的等待者；`forced === false` 表示卸载时强制按无宿主放行。 */
type BannerHostWaiter = (forced?: boolean) => void;

/**
 * 布局对象是否已经恢复到可检查的结构。
 *
 * 官方 `workspace.getLayout()` 返回 `{ main, left, right, … }`，每个容器都是带
 * `children` 的节点。空对象 / 只有 active 之类字段时无法判断有没有 `tend-main`，
 * 必须按「未知」处理，不能据此走无宿主写盘。
 */
function isInspectableLayout(layout: Record<string, unknown>): boolean {
  if (Array.isArray(layout.children)) return true;
  return ['main', 'left', 'right', 'bottom'].some((key) => {
    const value = layout[key];
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  });
}

/**
 * 递归查找布局里是否写明了某个视图类型。
 *
 * 官方 `workspace.json` 的叶子节点自身是 `type: "leaf"`，视图类型在
 * `state.type`；也兼容节点直接以视图类型作为 `type` 的测试 / 旧格式。
 */
function layoutMentionsView(value: unknown, viewType: string): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => layoutMentionsView(item, viewType));
  }
  const node = value as Record<string, unknown>;
  if (node.type === viewType) return true;
  const state = node.state;
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    if ((state as Record<string, unknown>).type === viewType) return true;
  }
  if (Array.isArray(node.children)) {
    if (node.children.some((child) => layoutMentionsView(child, viewType))) return true;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === 'children' || key === 'state') continue;
    if (layoutMentionsView(child, viewType)) return true;
  }
  return false;
}

/**
 * 把库内抽象条目收窄成文件。
 *
 * 真实 Obsidian 的 TFile 一定带 `extension`；预览 / 测试宿主的文件对象是
 * 鸭子类型（见 `dev/obsidian-shim.ts`），不能用单一 `instanceof` 排除。
 * 文件夹没有 `extension`，因此这个判断对两种宿主都成立。
 */
function isTFileLike(file: TAbstractFile | null | undefined): file is TFile {
  return (
    file instanceof TFile ||
    (Boolean(file) && typeof (file as { extension?: unknown }).extension === 'string')
  );
}

export default class TendPlugin extends Plugin implements TendPluginHost {
  settings: TendSettings = mergeSettings(null);

  /** 存储层实现；onload 里实例化，视图只通过它访问数据。 */
  repository!: TendRepository;

  private store: MarkdownTendRepository | null = null;
  private shell: TendShell | null = null;
  /**
   * 标签页关闭后保留的壳缓存：下次打开同一视图且数据 / 皮肤 / 配色 / 语言
   * 未变时直接挂回原 DOM，跳过整棵壳与视图重建。
   */
  private detachedShell: {
    shell: TendShell;
    key: string;
    repository: TendRepository | null;
  } | null = null;
  private readonly listeners = new Set<(settings: TendSettings) => void>();
  /** 状态栏「存储」节点，根目录变更时原地更新。 */
  private storageEl: HTMLElement | null = null;
  /**
   * 打开库自动补生成的令牌。
   *
   * 卸载时自增，让还停在「等 layout / metadata / 横幅」的异步步骤直接退出，
   * 不再写回、也不再发提示。
   */
  private openGenerationToken = 0;
  /** 本会话横幅是否已完成首次出示尝试：已插入 DOM，或已判定无需出示。 */
  private bannerFirstAttempted = false;
  /**
   * 打开库汇总的会话态：自动出示额度与用户关闭记录。
   *
   * 必须活在插件实例上而不是单个壳里：`releaseShell()` 会销毁横幅，重新
   * `attachShell()` 时还要沿用「本会话已自动出现过 / 已被 × 关闭」。
   */
  private readonly attentionSession = createAttentionSession();
  /**
   * 本会话 Tend 主视图工厂是否已经跑过。
   *
   * 官方宿主恢复主视图时，视图可能已经构造、leaf 已经在 workspace 里，但
   * `onOpen` / `attachShell` 还要再晚几百毫秒。工厂跑过同样是「本会话会挂横幅
   * 宿主」的信号，不能因为壳还没挂上就按无宿主提前写盘。
   */
  private bannerViewConstructed = false;
  /** 等「本会话会挂横幅宿主」信号的短宽限等待者。 */
  private readonly bannerHostWaiters = new Set<BannerHostWaiter>();
  /** workspace `layout-change` 订阅；布局恢复晚于短宽限时用它唤醒等待方。 */
  private layoutChangeRef: EventRef | null = null;
  /** 等主视图挂载的等待者。 */
  private readonly shellWaiters = new Set<() => void>();
  /** 等横幅首次出示尝试的等待者。 */
  private readonly bannerWaiters = new Set<() => void>();
  /** 打开库补生成任务；测试用它确认没有迟到的写回。 */
  private openGenerationTask: Promise<void> | null = null;
  /** 配置 / 初始化异常时进入降级模式：不写回 data.json，不跑循环补生成。 */
  configDegraded = false;
  private unloaded = false;
  private startupStartedAt = 0;
  private onloadMs = 0;
  private layoutReadyMs = 0;
  private firstPaintReadyMs = 0;
  /** 后台索引是否已经启动（延迟定时器或视图提前打开触发）。 */
  private indexingTriggered = false;
  private deferredIndexTimer: TimerHandle | null = null;
  private deferredFirstPaintTimer: TimerHandle | null = null;
  private deferredFirstPaintRaf: number | null = null;
  private retryCommandRegistered = false;
  private readonly indexStartWaiters = new Set<() => void>();

  async onload(): Promise<void> {
    const startedAt = nowMs();
    this.startupStartedAt = startedAt;
    this.unloaded = false;
    this.indexingTriggered = false;
    this.configDegraded = false;
    this.onloadMs = 0;
    this.layoutReadyMs = 0;
    this.firstPaintReadyMs = 0;

    // P0.1：onload 只读 data.json 设置 + 轻量构造 + 注册视图 / 命令 / 设置页；
    // 不读 index-cache / 笔记，不写盘，不 await 索引。任何配置异常都不允许
    // 抛出 onload 导致 Obsidian 禁用插件。
    try {
      await this.loadPluginSettings();
    } catch (error) {
      this.enterDegradedMode(error);
    }
    try {
      this.initializeStore();
    } catch (error) {
      console.error(t('main.notice.indexInitFailed'), error);
      this.enterDegradedMode(error);
    }

    this.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => {
      // 工厂已经跑过就说明本会话有横幅宿主，哪怕 onOpen / attachShell 还没完成。
      this.bannerViewConstructed = true;
      this.notifyBannerHostSignal();
      return new TendMainView(leaf, this);
    });

    // Plan A：注册 Bases 自定义视图。纯运行时能力探测，零读盘 / 零写盘；
    // 旧 Obsidian / 测试宿主没有 registerBasesView 时安静返回 false。
    registerTendBasesView(this);

    // 布局恢复 / 关闭视图都可能改变「本会话是否挂横幅宿主」；事件驱动唤醒，
    // 不新做轮询或保活定时器。
    this.layoutChangeRef = this.app.workspace.on('layout-change', () => {
      this.notifyBannerHostSignal();
    });

    // 首帧 + 延迟后启动后台索引；恢复的 Tend 视图 / 打开视图会提前触发。
    this.app.workspace.onLayoutReady(() => {
      if (this.unloaded) return;
      this.layoutReadyMs = nowMs() - this.startupStartedAt;
      this.store?.updateStartupMetrics({ layoutReadyMs: this.layoutReadyMs });
      this.scheduleFirstPaintAndDeferredIndex();
      if (this.configDegraded) return;
      const task = this.generateRecurrenceInstancesOnOpen();
      this.openGenerationTask = task;
      // 内部已经按路径提示失败；这里只兜住 Promise，避免宿主控制台出现未处理拒绝。
      void task.catch((error) => {
        console.error(t('main.notice.openGenerationFailed'), error);
      });
    });

    this.addRibbonIcon('sprout', t('main.ribbon.open'), () => {
      void this.activateView();
    });

    this.addCommand({
      id: 'open-workspace',
      name: t('main.command.openWorkspace'),
      callback: () => {
        void this.activateView();
      },
    });

    this.addCommand({
      id: 'undo-last-write',
      name: t('main.command.undo'),
      callback: () => {
        void this.undoLastWrite();
      },
    });

    this.addCommand({
      id: 'generate-recurrence-instances',
      name: t('main.command.generateRecurrence'),
      callback: () => {
        void this.generateRecurrenceInstances();
      },
    });

    if (this.configDegraded) this.ensureRetryCommand();

    this.addCommand({
      id: 'open-daily-review',
      name: t('main.command.dailyReview'),
      callback: () => {
        void this.openReviewDaily();
      },
    });

    this.addCommand({
      id: 'open-weekly-review',
      name: t('main.command.weeklyReview'),
      callback: () => {
        void this.openReviewWeekly();
      },
    });

    // 本轮 补齐的四条命令：只注册命令，不抢默认全局快捷键。
    this.addCommand({
      id: 'quick-add-task',
      name: t('main.command.quickAdd'),
      callback: () => {
        void this.openTodoQuickAdd();
      },
    });

    this.addCommand({
      id: 'jump-to-today',
      name: t('main.command.today'),
      callback: () => {
        void this.jumpToToday();
      },
    });

    this.addCommand({
      id: 'new-note',
      name: t('main.command.newNote'),
      callback: () => {
        void this.openNewNote();
      },
    });

    this.addCommand({
      id: 'insert-current-time',
      name: t('main.command.insertTime'),
      callback: () => {
        void this.insertCurrentTime();
      },
    });

    this.addCommand({
      id: 'open-export-import',
      name: t('main.command.exportImport'),
      callback: () => {
        new BackupModal(this.app, this).open();
      },
    });

    // Plan B：5 个原生 .base 模板的一键打开 / 创建命令。
    this.addCommand({
      id: 'open-base-tasks',
      name: t('bases.command.openTasks'),
      callback: () => this.openBaseTemplate('tasks'),
    });

    this.addCommand({
      id: 'open-base-projects',
      name: t('bases.command.openProjects'),
      callback: () => this.openBaseTemplate('projects'),
    });

    this.addCommand({
      id: 'open-base-goals',
      name: t('bases.command.openGoals'),
      callback: () => this.openBaseTemplate('goals'),
    });

    this.addCommand({
      id: 'open-base-notes',
      name: t('bases.command.openNotes'),
      callback: () => this.openBaseTemplate('notes'),
    });

    this.addCommand({
      id: 'open-base-recurrences',
      name: t('bases.command.openRecurrences'),
      callback: () => this.openBaseTemplate('recurrences'),
    });

    this.addSettingTab(new TendSettingTab(this.app, this));

    this.register(() => {
      this.store?.dispose();
    });
    this.onloadMs = nowMs() - startedAt;
    this.store?.updateStartupMetrics({ onloadMs: this.onloadMs });
  }

  onunload(): void {
    this.unloaded = true;
    this.clearDeferredTimers();
    this.cancelOpenGeneration();
    if (this.layoutChangeRef) {
      this.app.workspace.offref(this.layoutChangeRef);
      this.layoutChangeRef = null;
    }
    this.shell?.destroy();
    this.shell = null;
    this.clearDetachedShell();
    this.storageEl = null;
    this.listeners.clear();
    this.store?.dispose();
  }

  private async loadPluginSettings(): Promise<void> {
    const raw: unknown = await this.loadData();
    if (
      raw !== null &&
      raw !== undefined &&
      (typeof raw !== 'object' || Array.isArray(raw))
    ) {
      throw new Error('Invalid configuration data');
    }
    this.settings = mergeSettings(raw);
  }

  private ensureRetryCommand(): void {
    if (this.retryCommandRegistered) return;
    this.retryCommandRegistered = true;
    try {
      this.addCommand({
        id: 'retry-initialization',
        name: t('main.command.retryInit'),
        callback: () => {
          void this.retryInitialization();
        },
      });
    } catch {
      // 宿主命令注册尚不可用时忽略；onload 后续还会再尝试。
      this.retryCommandRegistered = false;
    }
  }

  private enterDegradedMode(error: unknown, resetSettings = true): void {
    this.configDegraded = true;
    if (resetSettings) this.settings = mergeSettings(null);
    const message = error instanceof Error ? error.message : String(error);
    const notice = t('main.notice.configDegraded', { error: message });
    console.error(notice, error);
    try {
      new Notice(notice);
    } catch {
      // 宿主尚未挂好 DOM 时 Notice 可能不可用，不能反过来影响 onload。
    }
    this.ensureRetryCommand();
  }

  private initializeStore(): void {
    const pluginDir =
      this.manifest.dir ||
      normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    const indexCachePath = normalizePath(`${pluginDir}/index-cache.json`);
    const previous = this.store;
    this.store = new MarkdownTendRepository({
      port: new ObsidianVaultPort(this.app),
      rootFolder: this.settings.rootFolder,
      scanInclude: this.settings.scanInclude,
      scanExclude: this.settings.scanExclude,
      indexCachePath,
      priorityPaths: this.currentPriorityPaths(),
    });
    this.repository = this.store;
    previous?.dispose();
    this.clearDetachedShell();
  }

  /** 冷启动优先索引：收件箱、今日任务文件、当前活动笔记。 */
  private currentPriorityPaths(): string[] {
    const root = this.settings.rootFolder || 'Tend';
    const today = todayLocal();
    const dailyFolder = this.settings.dailyTaskFolder
      ? normalizePath(this.settings.dailyTaskFolder)
      : normalizePath(`${root}/任务`);
    const paths = [
      normalizePath(`${root}/收件箱.md`),
      normalizePath(`${dailyFolder}/${today}.md`),
    ];
    try {
      const active = this.app.workspace.getActiveFile?.() ?? null;
      if (active?.path) paths.push(normalizePath(active.path));
    } catch {
      // 活动文件不可用时只保留默认优先路径。
    }
    return paths;
  }

  private clearDeferredTimers(): void {
    if (this.deferredIndexTimer !== null) {
      cancelTimer(this.deferredIndexTimer);
      this.deferredIndexTimer = null;
    }
    if (this.deferredFirstPaintTimer !== null) {
      cancelTimer(this.deferredFirstPaintTimer);
      this.deferredFirstPaintTimer = null;
    }
    if (this.deferredFirstPaintRaf !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.deferredFirstPaintRaf);
      }
      this.deferredFirstPaintRaf = null;
    }
  }

  /** layoutReady 后等首帧（宏任务），再延迟 600ms 启动后台索引。 */
  private scheduleFirstPaintAndDeferredIndex(): void {
    if (this.unloaded) return;
    const onFirstPaint = (): void => {
      this.deferredFirstPaintTimer = null;
      this.deferredFirstPaintRaf = null;
      if (this.unloaded) return;
      this.firstPaintReadyMs = nowMs() - this.startupStartedAt;
      this.store?.updateStartupMetrics({ firstPaintReadyMs: this.firstPaintReadyMs });
      this.scheduleDeferredIndexTimer();
    };
    // 宏任务推迟到当前布局 / 视图绘制之后；不依赖 rAF（后台窗口里 rAF 会被挂起）。
    this.deferredFirstPaintTimer = scheduleTimer(onFirstPaint, 0);
  }

  private scheduleDeferredIndexTimer(): void {
    if (this.unloaded || this.indexingTriggered || this.configDegraded) return;
    if (this.deferredIndexTimer !== null) cancelTimer(this.deferredIndexTimer);
    this.deferredIndexTimer = scheduleTimer(() => {
      this.deferredIndexTimer = null;
      this.beginBackgroundIndexing();
    }, DEFERRED_INDEX_DELAY_MS);
  }

  /** 启动后台索引（延迟到点 / 用户提前打开 Tend 视图时立即触发）。 */
  private beginBackgroundIndexing(): void {
    if (this.indexingTriggered || this.unloaded) return;
    this.indexingTriggered = true;
    this.clearDeferredTimers();
    this.resolveIndexStartWaiters();
    const store = this.store;
    if (!store) return;
    store.setPriorityPaths(this.currentPriorityPaths());
    const indexStartMs = nowMs() - this.startupStartedAt;
    this.store?.updateStartupMetrics({ indexStartMs });
    void store
      .initialize()
      .then(() => {
        if (this.unloaded) return;
        const indexCompleteMs = nowMs() - this.startupStartedAt;
        store.updateStartupMetrics({ indexCompleteMs });
      })
      .catch((error) => {
        if (this.unloaded) return;
        this.enterDegradedMode(error, false);
      });
  }

  private removeIndexStartWaiter(resolve: () => void): void {
    this.indexStartWaiters.delete(resolve);
  }

  private waitForIndexStart(): Promise<void> {
    if (this.indexingTriggered || this.unloaded) return Promise.resolve();
    return new Promise((resolve) => {
      const waiter = (): void => {
        this.removeIndexStartWaiter(waiter);
        resolve();
      };
      this.indexStartWaiters.add(waiter);
    });
  }

  private resolveIndexStartWaiters(): void {
    const waiters = [...this.indexStartWaiters];
    this.indexStartWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  /** 命令：配置降级 / 索引初始化失败后重试读取配置并重建存储。 */
  async retryInitialization(): Promise<void> {
    if (this.unloaded) return;
    try {
      await this.loadPluginSettings();
      this.configDegraded = false;
      this.indexingTriggered = false;
      this.cancelOpenGeneration();
      this.initializeStore();
      this.emit();
      this.beginBackgroundIndexing();
      if (this.app.workspace.layoutReady) {
        const task = this.generateRecurrenceInstancesOnOpen();
        this.openGenerationTask = task;
        void task.catch((error) => {
          console.error(t('main.notice.openGenerationFailed'), error);
        });
      }
    } catch (error) {
      this.enterDegradedMode(error);
    }
  }

  /** P1.3 启动诊断指标：只含数字，不含任何笔记正文 / 标题。 */
  getStartupMetrics(): StartupMetrics {
    const base = this.store?.getStartupMetrics() ?? createEmptyStartupMetrics();
    return {
      ...base,
      onloadMs: this.onloadMs,
      layoutReadyMs: this.layoutReadyMs || base.layoutReadyMs,
      firstPaintReadyMs: this.firstPaintReadyMs || base.firstPaintReadyMs,
    };
  }

  /** Bases 视图等独立视图取得现有仓库；不新建第二套索引。 */
  getRepository(): TendRepository {
    return this.repository;
  }

  /**
   * 如果延迟索引尚未启动，立即触发后台索引（异步执行，调用方无需 await）。
   * Bases 视图打开时按需触发，避免冷启动时白白等待。
   */
  ensureIndexingStarted(): void {
    if (this.unloaded || this.configDegraded) return;
    if (this.indexingTriggered) return;
    this.beginBackgroundIndexing();
  }

  /** 打开或创建某个原生 `.base` 模板（已有文件只打开不覆盖）。 */
  async openBaseTemplate(templateId: BasesTemplateId): Promise<void> {
    try {
      await openOrCreateBaseFile(this.app, this.settings.rootFolder, templateId);
    } catch (error) {
      try {
        new Notice(
          t('bases.openFailed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      } catch {
        // 宿主 Notice 不可用时不影响命令调用方。
      }
    }
  }

  // ---- TendPluginHost ----
  getVersion(): string {
    return this.manifest.version;
  }

  getStorageLabel(): string {
    return t('main.storageLabel', { root: this.settings.rootFolder });
  }

  async setSkinMode(mode: SkinMode): Promise<void> {
    if (this.settings.skinMode === mode) return;
    this.settings = { ...this.settings, skinMode: mode };
    await this.saveSettings();
    this.emit();
  }

  async setPalette(palette: Palette): Promise<void> {
    const next = normalizePalette(palette);
    if (this.settings.palette === next) return;
    this.settings = { ...this.settings, palette: next };
    await this.saveSettings();
    this.emit();
  }

  async setLastView(view: ViewId): Promise<void> {
    if (this.settings.lastView === view) return;
    this.settings = { ...this.settings, lastView: view };
    await this.saveSettings();
  }

  async setTodoList(list: TodoListId): Promise<void> {
    const next = normalizeTodoListId(list);
    if (this.settings.todoList === next) return;
    this.settings = { ...this.settings, todoList: next };
    await this.saveSettings();
    this.emit();
  }

  async setTodoCollapsed(quadrant: Quadrant, collapsed: boolean): Promise<void> {
    const next = normalizeQuadrantFlags({
      ...this.settings.todoCollapsed,
      [quadrant]: collapsed,
    });
    if (this.settings.todoCollapsed[quadrant] === next[quadrant]) return;
    this.settings = { ...this.settings, todoCollapsed: next };
    await this.saveSettings();
    this.emit();
  }

  async setTodoHideCompleted(quadrant: Quadrant, hidden: boolean): Promise<void> {
    const next = normalizeQuadrantFlags({
      ...this.settings.todoHideCompleted,
      [quadrant]: hidden,
    });
    if (this.settings.todoHideCompleted[quadrant] === next[quadrant]) return;
    this.settings = { ...this.settings, todoHideCompleted: next };
    await this.saveSettings();
    this.emit();
  }

  /**
   * 更新扫描包含 / 排除：先落 data.json，再由仓储重建索引。
   * 过滤在索引层完成；实体笔记的读取不受这里影响。
   */
  async setScanRules(include: string[], exclude: string[]): Promise<void> {
    const nextInclude = normalizeScanPaths(include);
    const nextExclude = normalizeScanPaths(exclude);
    this.settings = {
      ...this.settings,
      scanInclude: nextInclude,
      scanExclude: nextExclude,
    };
    await this.saveSettings();
    await this.store?.setScanRules(nextInclude, nextExclude);
    this.emit();
  }

  async setNewTaskLanding(landing: NewTaskLanding): Promise<void> {
    const next = normalizeNewTaskLanding(landing);
    if (this.settings.newTaskLanding === next) return;
    this.settings = { ...this.settings, newTaskLanding: next };
    await this.saveSettings();
    this.emit();
  }

  /**
   * 解析一次新建任务落点。
   *
   * 「当前文件」只认当前打开、库内可见且扩展名为 `.md` 的笔记；其余情况
   * 一律回退收件箱，由视图提示，绝不静默写丢。
   */
  resolveTaskLanding(date: string): TaskLanding {
    const rootFolder = this.store?.getRootFolder() ?? this.settings.rootFolder;
    const inboxPath = this.store?.getInboxPath() ?? `${rootFolder}/收件箱.md`;
    const active = this.app.workspace.getActiveFile?.() ?? null;
    let activePath: string | null = null;
    if (active && active.extension === 'md') {
      const abstract = this.app.vault.getAbstractFileByPath(active.path);
      if (abstract && typeof (abstract as { extension?: unknown }).extension === 'string') {
        activePath = active.path;
      }
    }
    return resolveLanding({
      mode: this.settings.newTaskLanding,
      inboxPath,
      rootFolder,
      dailyTaskFolder: this.settings.dailyTaskFolder,
      date,
      activeFilePath: activePath,
    });
  }

  /** 收件箱智能列表顶部的「安排收件箱」沿用壳里的现有面板。 */
  async openInboxPlanner(): Promise<void> {
    await this.shell?.openInboxPlanner();
  }

  /** 命令：打开待办清单并把焦点放到现有快速添加输入框。 */
  async openTodoQuickAdd(): Promise<void> {
    await this.activateView();
    this.shell?.focusTodoQuickAdd();
  }

  /** 命令：打开日待办并显示今天。 */
  async jumpToToday(): Promise<void> {
    await this.activateView();
    this.shell?.openDayToday();
  }

  /** 命令：打开首页与「新建便签」表单。 */
  async openNewNote(): Promise<void> {
    await this.activateView();
    this.shell?.openNewNote();
  }

  /** 命令：打开待办清单，在快速添加框光标处插入本地当前时间。 */
  async insertCurrentTime(): Promise<void> {
    await this.activateView();
    this.shell?.focusTodoQuickAdd(`${timeLocal()} `);
  }

  async setRootFolder(rootFolder: string): Promise<void> {
    const next = normalizeRootFolder(rootFolder);
    if (next === this.settings.rootFolder) return;
    this.settings = { ...this.settings, rootFolder: next };
    await this.saveSettings();
    await this.store?.setRootFolder(next);
    this.emit();
  }

  async setDailyTaskFolder(dailyTaskFolder: string): Promise<void> {
    const next = normalizeDailyTaskFolder(dailyTaskFolder);
    if (next === this.settings.dailyTaskFolder) return;
    this.settings = { ...this.settings, dailyTaskFolder: next };
    await this.saveSettings();
    this.emit();
  }

  async setTasksCompat(enabled: boolean): Promise<void> {
    if (this.settings.tasksCompat === enabled) return;
    this.settings = { ...this.settings, tasksCompat: enabled };
    await this.saveSettings();
    this.emit();
  }

  async setNickname(nickname: string): Promise<void> {
    const next = normalizeNickname(nickname);
    if (this.settings.nickname === next) return;
    this.settings = { ...this.settings, nickname: next };
    await this.saveSettings();
    this.emit();
  }

  async setLifetimeStartDate(date: string): Promise<void> {
    const next = normalizeLifetimeStartDate(date);
    if (this.settings.lifetimeStartDate === next) return;
    this.settings = { ...this.settings, lifetimeStartDate: next };
    await this.saveSettings();
    this.emit();
  }

  async setMotto(motto: string): Promise<void> {
    const next = normalizeMotto(motto);
    if (this.settings.motto === next) return;
    this.settings = { ...this.settings, motto: next };
    await this.saveSettings();
    this.emit();
  }

  async setTimerStatus(status: TimerStatus): Promise<void> {
    if (this.settings.timerStatus === status) return;
    this.settings = { ...this.settings, timerStatus: status };
    await this.saveSettings();
    this.emit();
  }

  async addTimerSeconds(seconds: number): Promise<void> {
    const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    if (!value) return;
    this.settings = {
      ...this.settings,
      timerAccumulatedSeconds: Math.max(0, Math.floor(this.settings.timerAccumulatedSeconds + value)),
    };
    await this.saveSettings();
    this.emit();
  }

  subscribe(listener: (settings: TendSettings) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 打开源笔记并定位到指定行（0-based）。
   *
   * 优先用 `getLeaf(false)` 打开文件，再对 leaf 调 `setEphemeralState({ line })`；
   * 这样不会在被点条目上做任何写回。文件已删除时返回 false，由视图提示。
   */
  async revealLine(filePath: string, line: number): Promise<boolean> {
    const path = typeof filePath === 'string' ? filePath.trim() : '';
    if (!path) return false;
    const abstract = this.app.vault.getAbstractFileByPath(path);
    // 鸭子类型判断：真实 Obsidian 的 TFile 与预览 shim 的 PreviewTFile 都带 extension。
    if (!isTFileLike(abstract)) {
      return false;
    }
    const leaf = this.app.workspace.getLeaf(false);
    if (!leaf) return false;
    await leaf.openFile(abstract);
    leaf.setEphemeralState({ line: Math.max(0, Math.floor(line)) });
    await this.revealCompat(leaf);
    return true;
  }

  /**
   * 把 leaf 切到前台，兼容 minAppVersion 1.5.0。
   *
   * `Workspace.revealLeaf` 从 1.7.2 起返回 Promise（此前返回 void），社区审查按
   * `await revealLeaf(...)` 判定需要 1.7.2。这里用 `requireApiVersion('1.7.2')` 守护：
   * 1.7.2+ 仍 await revealLeaf，旧版回退到 `setActiveLeaf(leaf, { focus: true })`
   * （对象参数形式从 0.16.3 起可用）。
   */
  private async revealCompat(leaf: WorkspaceLeaf): Promise<void> {
    if (requireApiVersion('1.7.2')) {
      await this.app.workspace.revealLeaf(leaf);
    } else {
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    }
  }

  /**
   * 查找已经打开同一路径笔记的标签页；没有时返回 null。
   *
   * 真实 Obsidian 的 MarkdownView 带 `file`；恢复中的 leaf 也可能只在
   * viewState.state.file 里记路径，所以两处都查，避免再开一个重复标签。
   */
  private findOpenNoteLeaf(filePath: string): WorkspaceLeaf | null {
    let found: WorkspaceLeaf | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (found) return;
      const viewFile = (leaf.view as { file?: { path?: unknown } } | null)?.file;
      if (viewFile?.path === filePath) {
        found = leaf;
        return;
      }
      const state = leaf.getViewState() as { state?: { file?: unknown } };
      if (state?.state?.file === filePath) found = leaf;
    });
    return found;
  }

  /** 打开库内笔记但不强制跳行；同样路径已有标签时直接复用。 */
  async openFile(filePath: string): Promise<boolean> {
    const path = typeof filePath === 'string' ? filePath.trim() : '';
    if (!path) return false;
    const abstract = this.app.vault.getAbstractFileByPath(path);
    if (!isTFileLike(abstract)) {
      return false;
    }
    const existing = this.findOpenNoteLeaf(path);
    if (existing) {
      await this.revealCompat(existing);
      return true;
    }
    const leaf = this.app.workspace.getLeaf(false);
    if (!leaf) return false;
    await leaf.openFile(abstract);
    await this.revealCompat(leaf);
    return true;
  }

  /** 列出库内 Markdown 路径，供任务编辑器的「关联笔记」选择器使用。 */
  listMarkdownFiles(): string[] {
    return this.app.vault.getMarkdownFiles().map((file) => file.path);
  }

  /**
   * 把任务行里的 wikilink 目标解析成库内路径。
   *
   * 优先走 Obsidian 的 `metadataCache.getFirstLinkpathDest(linkpath, sourcePath)`；
   * 预览 / 第三方宿主没有该方法时，按「库内完整路径 → 唯一笔记名」回退。
   * 返回 null 表示找不到（调用方提示，不得删掉任务里的 `📄` token）。
   */
  resolveLink(linkpath: string, sourcePath: string): string | null {
    const target = typeof linkpath === 'string'
      ? linkpath.trim().replace(/^\[\[/, '').replace(/\]\]$/, '').replace(/^\/+/, '')
      : '';
    if (!target) return null;
    const cache = this.app.metadataCache as {
      getFirstLinkpathDest?: (
        linkpath: string,
        sourcePath: string,
      ) => { path?: string } | null;
    };
    if (typeof cache?.getFirstLinkpathDest === 'function') {
      const dest = cache.getFirstLinkpathDest(target, sourcePath);
      if (dest?.path) return dest.path;
    }
    const files = this.listMarkdownFiles();
    const wanted = /\.md$/i.test(target) ? target : `${target}.md`;
    const exact =
      files.find((path) => path === wanted) ??
      files.find((path) => path.toLowerCase() === wanted.toLowerCase());
    if (exact) return exact;
    const basename = wanted.split('/').pop() ?? wanted;
    const byName = files.filter(
      (path) => (path.split('/').pop() ?? '').toLowerCase() === basename.toLowerCase(),
    );
    return byName.length === 1 ? byName[0] : null;
  }

  /** 命令：生成或打开日回顾（当前就在日待办时用显示日，否则用今天）。 */
  async openReviewDaily(): Promise<void> {
    const date = this.shell?.currentDayDate ?? todayLocal();
    try {
      const outcome = await openDailyReviewNote(this, date);
      new Notice(t('main.notice.review', { message: reviewOutcomeMessage('day', outcome) }));
    } catch (error) {
      new Notice(t('main.notice.review', { message: reviewFailureMessage('day', error) }));
    }
  }

  /** 命令：生成或打开周回顾（当前就在周待办时用该周，否则用含今天的一周）。 */
  async openReviewWeekly(): Promise<void> {
    const weekStart = this.shell?.currentWeekStart ?? todayLocal();
    try {
      const outcome = await openWeeklyReviewNote(this, weekStart, todayLocal());
      new Notice(t('main.notice.review', { message: reviewOutcomeMessage('week', outcome) }));
    } catch (error) {
      new Notice(t('main.notice.review', { message: reviewFailureMessage('week', error) }));
    }
  }

  /** 供设置页显示的只读统计。 */
  async describeStorage(): Promise<Awaited<ReturnType<MarkdownTendRepository['describeStorage']>>> {
    if (!this.store) throw new Error(t('main.notice.storageNotInitialized'));
    return this.store.describeStorage();
  }

  /** 命令：撤销上一次写回。 */
  async undoLastWrite(): Promise<void> {
    if (!this.store) {
      new Notice(t('main.notice.storageNotReady'));
      return;
    }
    const entry = this.store.peekUndo();
    if (!entry) {
      new Notice(t('main.notice.undoUnavailable'));
      return;
    }
    try {
      await this.store.undoLastWrite();
      new Notice(t('main.notice.undoDone', { path: entry.filePath, line: entry.line + 1 }));
    } catch (error) {
      new Notice(t('main.notice.undoFailed', { error: (error as Error).message }));
    }
  }

  /** 命令：按循环规则生成到今天为止的实例（幂等）。 */
  async generateRecurrenceInstances(): Promise<void> {
    if (!this.store || this.configDegraded) {
      new Notice(NOTICE_STORAGE_NOT_READY);
      return;
    }
    try {
      const result = await this.store.generateRecurrenceInstances();
      if (!result.generated) {
        new Notice(NOTICE_RECURRENCE_NONE);
        return;
      }
      new Notice(noticeRecurrenceGenerated(result.generated));
    } catch (error) {
      new Notice(noticeRecurrenceFailed(error));
    }
  }

  /**
   * 打开库时自动补生成（产品口径：只在打开 Obsidian 或手动命令时补）。
   *
   * 顺序不可颠倒：
   * 1. `workspace.onLayoutReady` 已由 onload 保证；
   * 2. 等仓储完整任务快照（沿用横幅的 8 秒上限）：不只是等 `resolved`，
   *    还要等首次索引按完整文件清单建完，避免拿空 `listItems` 当没任务；
   * 3. 先用一个很短的宽限确认本会话会不会挂横幅宿主：已存在壳 / 主视图 leaf /
   *    视图工厂 / 布局里已写明的 `tend-main` 时，必须等 `attachShell` 再等横幅
   *    首轮扫描完成；布局无法判断时，一直等到宿主信号或 8 秒安全上限，不能
   *    在 200ms 后默认按无宿主写盘。已确认有宿主但壳一直不来的残叶场景由同一
   *    8 秒上限兜底；
   * 4. 走仓储已有的 `generateRecurrenceInstances()`（内部 generationQueue 串行，
   *    与命令并发时第二次自然零生成）。
   *
   * 自动路径只在真的有新实例时提示；0 条保持安静，避免每次打开库都打扰。
   */
  private async generateRecurrenceInstancesOnOpen(): Promise<void> {
    const token = this.openGenerationToken;
    const store = this.store;
    if (!store) {
      new Notice(NOTICE_STORAGE_NOT_READY);
      return;
    }
    if (this.configDegraded) return;
    // 后台索引可能还在延迟窗口里：缓存的写回必须排在完整扫描之后，
    // 但也不能因为用户没打开 Tend 视图就永远不补生成。
    await this.waitForIndexStart();
    if (!this.isOpenGenerationActive(token) || this.configDegraded) return;
    try {
      await waitForMetadata(store);
      if (!this.isOpenGenerationActive(token) || this.configDegraded) return;

      // 短宽限只用来确认「本会话不会挂横幅宿主」；窗口内出现任何宿主信号
      //（含 workspace 布局里恢复的 `tend-main`），都必须取消无宿主写盘，
      // 转为等壳和首次出示尝试。布局无法判断时等到 8 秒安全上限再兜底。
      const expectsBannerHost = await this.waitForBannerHostSignal(
        BANNER_HOST_GRACE_MS,
        BANNER_HOST_WAIT_LIMIT_MS,
      );
      if (!this.isOpenGenerationActive(token)) return;

      if (this.configDegraded) return;
      if (expectsBannerHost) {
        // 先等壳（事件驱动 + 8 秒安全上限），再等首次出示尝试完成。
        await this.waitForShellAttached(BANNER_HOST_WAIT_LIMIT_MS);
        if (!this.isOpenGenerationActive(token) || this.configDegraded) return;
        // 有横幅宿主时必须等它完成首次出示尝试，保证首次汇总用写回前快照。
        if (this.shell) await this.waitForBannerFirstAttempt();
        if (!this.isOpenGenerationActive(token) || this.configDegraded) return;
      }

      const result = await store.generateRecurrenceInstances();
      if (!this.isOpenGenerationActive(token)) return;
      if (result.generated > 0) {
        new Notice(noticeRecurrenceGenerated(result.generated));
      }
    } catch (error) {
      if (!this.isOpenGenerationActive(token)) return;
      new Notice(noticeRecurrenceFailed(error));
    }
  }

  private isOpenGenerationActive(token: number): boolean {
    return token === this.openGenerationToken;
  }

  /** 本会话是否已经能判断会挂打开库汇总横幅宿主。 */
  private hasBannerHostSignal(): boolean {
    if (this.shell) return true;
    const workspace = this.app.workspace;
    if (workspace.getLeavesOfType(VIEW_TYPE).length > 0) return true;
    let typedLeaf = false;
    workspace.iterateAllLeaves?.((leaf) => {
      if (typedLeaf) return;
      if (leaf.view?.getViewType?.() === VIEW_TYPE) {
        typedLeaf = true;
        return;
      }
      // leaf 可能在 View 完全构造前就已经带着本类型。
      if (leaf.getViewState?.().type === VIEW_TYPE) typedLeaf = true;
    });
    if (typedLeaf) return true;
    if (this.bannerViewConstructed) return true;
    // 布局里已经写明会恢复 Tend 主视图：即使此刻叶子还没构造 / 工厂还没跑 /
    // 壳还没挂，也属于「本会话会挂横幅宿主」。
    return this.bannerLayoutState() === 'present';
  }

  /**
   * 从 workspace 布局判断本会话会不会恢复 Tend 主视图。
   *
   * `unknown` 表示拿不到布局或布局还明显未恢复，不能当成「确定没有」；
   * 调用方必须继续等宿主信号或安全上限，而不是在短宽限后直接写盘。
   */
  private bannerLayoutState(): BannerLayoutState {
    let layout: unknown;
    try {
      layout = this.app.workspace.getLayout?.();
    } catch {
      return 'unknown';
    }
    if (!layout || typeof layout !== 'object' || Array.isArray(layout)) return 'unknown';
    const root = layout as Record<string, unknown>;
    if (!isInspectableLayout(root)) return 'unknown';
    return layoutMentionsView(root, VIEW_TYPE) ? 'present' : 'absent';
  }

  /** 是否已经能明确判断本会话不会出示横幅（布局可检查且其中没有 Tend）。 */
  private canRuleOutBannerHost(): boolean {
    if (this.hasBannerHostSignal()) return false;
    return this.bannerLayoutState() === 'absent';
  }

  /**
   * 等「本会话会挂横幅宿主」的信号。
   *
   * - 已有信号：立即返回 true；
   * - 布局可检查且明确没有 Tend：只等短宽限，窗口内没出现宿主就返回 false，
   *   保持「确定无横幅」场景的短路径；
   * - 布局不可用 / 尚未恢复：一直等到宿主信号或安全上限，上限到了仍无信号
   *   才返回 false，允许走现有无宿主写回。
   *
   * 信号是事件驱动的：壳挂载 / 视图工厂运行 / `layout-change` 都会立即唤醒；
   * 只有一个收尾定时器，不做轮询或保活。
   */
  private waitForBannerHostSignal(graceMs: number, limitMs: number): Promise<boolean> {
    if (this.hasBannerHostSignal()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      let graceElapsed = false;
      let graceTimer: TimerHandle | null = null;
      let limitTimer: TimerHandle | null = null;
      const finish = (found: boolean): void => {
        if (settled) return;
        settled = true;
        this.bannerHostWaiters.delete(check);
        if (graceTimer !== null) cancelTimer(graceTimer);
        if (limitTimer !== null) cancelTimer(limitTimer);
        resolve(found);
      };
      const check = (forced?: boolean): void => {
        if (settled) return;
        if (forced === false) {
          finish(false);
          return;
        }
        if (this.hasBannerHostSignal()) {
          finish(true);
          return;
        }
        if (graceElapsed && this.canRuleOutBannerHost()) finish(false);
      };
      this.bannerHostWaiters.add(check);
      graceTimer = scheduleTimer(() => {
        graceElapsed = true;
        check();
      }, Math.max(0, graceMs));
      limitTimer = scheduleTimer(() => finish(false), Math.max(0, limitMs));
      if (graceMs <= 0) {
        graceElapsed = true;
        check();
      }
    });
  }

  /** 宿主信号变化 / 布局变化时唤醒等待方重新判定。 */
  private notifyBannerHostSignal(): void {
    for (const check of [...this.bannerHostWaiters]) check();
  }

  /** 等主视图挂载，最多 {@link limitMs}；已有壳时立即返回。 */
  private waitForShellAttached(limitMs: number): Promise<void> {
    if (this.shell) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: TimerHandle | null = null;
      const finish = (): void => {
        this.shellWaiters.delete(finish);
        if (timer !== null) cancelTimer(timer);
        resolve();
      };
      this.shellWaiters.add(finish);
      timer = scheduleTimer(finish, limitMs);
    });
  }

  /** 等横幅首轮出示尝试；宿主已消失（视图关闭 / 卸载）也会解除等待。 */
  private waitForBannerFirstAttempt(): Promise<void> {
    if (this.bannerFirstAttempted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        this.bannerWaiters.delete(finish);
        resolve();
      };
      this.bannerWaiters.add(finish);
    });
  }

  /** 横幅首轮扫描完成（或横幅宿主已不存在）时调用，只放行一次。 */
  private markBannerFirstAttempt(): void {
    if (this.bannerFirstAttempted) return;
    this.bannerFirstAttempted = true;
    for (const resolve of [...this.bannerWaiters]) resolve();
    this.bannerWaiters.clear();
  }

  /** 主视图挂载后唤醒「等横幅宿主」的短宽限。 */
  private notifyShellAttached(): void {
    for (const resolve of [...this.shellWaiters]) resolve();
    this.shellWaiters.clear();
  }

  /** 卸载时作废迟到的自动生成，并放行仍在等待的步骤。 */
  private cancelOpenGeneration(): void {
    this.openGenerationToken += 1;
    this.resolveIndexStartWaiters();
    for (const check of [...this.bannerHostWaiters]) check(false);
    this.bannerHostWaiters.clear();
    for (const resolve of [...this.shellWaiters]) resolve();
    this.shellWaiters.clear();
    for (const resolve of [...this.bannerWaiters]) resolve();
    this.bannerWaiters.clear();
  }

  /** 等本轮打开库补生成结束；没有任务时立即返回（测试 / 诊断用）。 */
  async whenOpenGenerationSettled(): Promise<void> {
    await this.openGenerationTask;
  }

  /** 当前标签页状态对应的壳复用键：视图 / 数据版本 / 皮肤 / 配色 / 语言。 */
  private shellCacheKey(view: ViewId): string {
    const version = this.repository?.snapshotVersion;
    const versionKey =
      typeof version === 'number' && Number.isFinite(version) ? String(version) : 'none';
    return [
      view,
      versionKey,
      this.settings.skinMode,
      normalizePalette(this.settings.palette),
      language,
    ].join('\u0000');
  }

  /** 仓储是否仍然活跃（测试替身 / 第三方仓储没有释放标记时按活跃处理）。 */
  private isRepositoryActive(): boolean {
    const repository = this.repository as
      | (TendRepository & { isDisposed?: () => boolean; disposed?: boolean })
      | null
      | undefined;
    if (!repository) return false;
    if (typeof repository.isDisposed === 'function') return !repository.isDisposed();
    if (typeof repository.disposed === 'boolean') return !repository.disposed;
    return true;
  }

  private clearDetachedShell(): void {
    const detached = this.detachedShell;
    this.detachedShell = null;
    detached?.shell.destroy();
  }

  /** 预览与测试之外的唯一入口：挂载/复用主视图壳。 */
  attachShell(container: HTMLElement): TendShell {
    // 用户打开 Tend：立即启动索引，取消延迟定时器。
    this.beginBackgroundIndexing();
    if (this.shell) return this.shell;
    const view = resolveViewId(this.settings.lastView);
    const key = this.shellCacheKey(view);
    const detached = this.detachedShell;
    if (detached) {
      this.detachedShell = null;
      if (
        detached.key === key &&
        detached.repository === this.repository &&
        this.isRepositoryActive()
      ) {
        this.shell = detached.shell;
        this.shell.reattach(container);
        this.storageEl = this.shell.root.querySelector<HTMLElement>('.tend-storage');
        this.notifyShellAttached();
        this.notifyBannerHostSignal();
        return this.shell;
      }
      detached.shell.destroy();
    }
    this.shell = mountTendShell({
      container,
      host: this,
      initialView: this.settings.lastView,
      // 打开库补生成要排在横幅首次出示尝试之后；壳在那里回调。
      attention: {
        shouldShow: () => this.attentionSession.shouldAutoShow(),
        onShown: () => this.attentionSession.markAutoShown(),
        onDismissed: () => this.attentionSession.markDismissed(),
        prepareManualReopen: () => this.attentionSession.prepareManualReopen(),
        onFirstAttempt: () => {
          this.markBannerFirstAttempt();
        },
      },
      subscribeCssChange: (listener) => {
        const ref = this.app.workspace.on('css-change', listener);
        return () => this.app.workspace.offref(ref);
      },
    });
    this.notifyShellAttached();
    this.notifyBannerHostSignal();
    this.storageEl = this.shell.root.querySelector<HTMLElement>('.tend-storage');
    return this.shell;
  }

  /** 主视图关闭时脱离壳并缓存，供下次打开同状态标签页秒开复用。 */
  releaseShell(): void {
    this.storageEl = null;
    const shell = this.shell;
    if (!shell) return;
    this.shell = null;
    this.clearDetachedShell();
    const key = this.shellCacheKey(resolveViewId(shell.currentView));
    this.detachedShell = {
      shell,
      key,
      repository: this.repository ?? null,
    };
    shell.detach();
  }

  private emit(): void {
    if (this.storageEl) this.storageEl.textContent = this.getStorageLabel();
    for (const listener of this.listeners) {
      try {
        listener(this.settings);
      } catch (error) {
        console.error(t('main.notice.settingListenerFailed'), error);
      }
    }
  }

  async saveSettings(): Promise<void> {
    // 降级模式绝不覆盖原始 data.json（默认设置写回去会抹掉用户配置）。
    if (this.configDegraded) return;
    // 只存 UI 偏好与计时状态。绝不在这里落任务正文或实体。
    await this.saveData(serializeSettings(this.settings));
  }

  override async saveData(data: unknown): Promise<void> {
    if (this.configDegraded) return;
    await super.saveData(data);
  }

  /**
   * 导入备份后一次性写入设置，并立即同步仓储 / 皮肤 / 打开视图。
   *
   * 走现有 saveSettings 落盘；根目录与扫描规则变化时复用仓储的
   * setRootFolder / setScanRules 重建索引，最后 emit 让壳更新皮肤与配色。
   */
  async applyImportedSettings(next: TendSettings): Promise<void> {
    const previous = this.settings;
    const sanitized = serializeSettings(next);
    this.settings = sanitized;
    await this.saveSettings();
    const rootChanged = sanitized.rootFolder !== previous.rootFolder;
    const scanChanged =
      sanitized.scanInclude.join('\u0000') !== previous.scanInclude.join('\u0000') ||
      sanitized.scanExclude.join('\u0000') !== previous.scanExclude.join('\u0000');
    if (rootChanged) await this.store?.setRootFolder(sanitized.rootFolder);
    if (scanChanged) await this.store?.setScanRules(sanitized.scanInclude, sanitized.scanExclude);
    this.emit();
  }

  /** 导入文件写入后重建任务索引并刷新所有打开的 Tend 视图。 */
  async refreshAfterImport(): Promise<void> {
    await this.store?.rebuild();
    this.emit();
  }

  async activateView(): Promise<void> {
    if (!this.configDegraded) this.beginBackgroundIndexing();
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    let leaf = existing[0];
    if (!leaf) {
      const created = this.app.workspace.getLeaf(true);
      if (!created) {
        new Notice(t('main.notice.cannotOpenView'));
        return;
      }
      await created.setViewState({ type: VIEW_TYPE, active: true });
      leaf = created;
    }
    await this.revealCompat(leaf);
  }
}

/** 主视图：把壳挂到 leaf 的 contentEl 内。 */
class TendMainView extends ItemView {
  private readonly plugin: TendPlugin;

  constructor(leaf: WorkspaceLeaf, plugin: TendPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Tend';
  }

  getIcon(): string {
    return 'sprout';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('tend-leaf');
    this.plugin.attachShell(this.contentEl);
  }

  /** 恢复的标签页先显示轻量加载骨架，视图数据在后台索引 / 刷新后填入。 */

  async onClose(): Promise<void> {
    this.plugin.releaseShell();
    this.contentEl.empty();
  }
}

/** 设置页：外观 / 存储 / 关于。 */
export class TendSettingTab extends PluginSettingTab {
  private readonly plugin: TendPlugin;
  private skinPreviewGrid: SkinPreviewGridHandle | null = null;

  constructor(app: App, plugin: TendPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /** 「扫描包含 / 排除」的路径列表：文本框 + 添加，每条可删除。 */
  private addScanRuleSetting(
    containerEl: HTMLElement,
    name: string,
    desc: string,
    kind: 'include' | 'exclude',
  ): void {
    const setting = new Setting(containerEl).setName(name).setDesc(desc);
    const wrap = setting.controlEl.createDiv({ cls: 'tend-scanpaths' });
    const listEl = wrap.createDiv({ cls: 'tend-scanpath-list' });
    const row = wrap.createDiv({ cls: 'tend-scanpath-add' });
    const input = row.createEl('input', {
      cls: 'tend-scanpath-input',
      attr: { type: 'text', placeholder: t('settings.scan.placeholder') },
    });
    input.setAttribute('aria-label', t('settings.scan.inputAria', { name }));
    const add = row.createEl('button', { cls: 'tend-scanpath-btn', text: t('settings.scan.add') });
    add.setAttribute('type', 'button');

    const current = (): string[] =>
      kind === 'include'
        ? [...this.plugin.settings.scanInclude]
        : [...this.plugin.settings.scanExclude];

    const commit = async (paths: string[]): Promise<void> => {
      const include = kind === 'include' ? paths : this.plugin.settings.scanInclude;
      const exclude = kind === 'exclude' ? paths : this.plugin.settings.scanExclude;
      try {
        await this.plugin.setScanRules(include, exclude);
        render();
      } catch (error) {
        new Notice(t('settings.scan.saveFailed', { error: (error as Error).message }));
      }
    };

    const render = (): void => {
      listEl.empty();
      const paths = current();
      if (paths.length === 0) {
        listEl.createDiv({
          cls: 'tend-scanpath-empty',
          text: kind === 'include' ? t('settings.scan.emptyInclude') : t('settings.scan.emptyExclude'),
        });
        return;
      }
      for (const path of paths) {
        const item = listEl.createDiv({ cls: 'tend-scanpath-row' });
        item.createSpan({ cls: 'tend-scanpath-name', text: path });
        const del = item.createEl('button', {
          cls: 'tend-scanpath-del',
          text: t('settings.scan.delete'),
          attr: { type: 'button', 'aria-label': t('settings.scan.deleteAria', { path }) },
        });
        del.addEventListener('click', () => {
          void commit(paths.filter((candidate) => candidate !== path));
        });
      }
    };

    const submit = (): void => {
      const normalized = normalizeScanPath(input.value);
      if (!normalized) {
        new Notice(t('settings.scan.invalidPath'));
        input.focus();
        return;
      }
      const abstract = this.app.vault.getAbstractFileByPath(normalized);
      if (!abstract) {
        new Notice(t('settings.scan.notFound', { path: normalized }));
        input.focus();
        return;
      }
      // 不依赖运行时 `instanceof TFile`：预览 / 测试宿主的文件对象是鸭子类型。
      // 文件夹没有 extension；文件（含图片 / PDF）有 extension。只有 `.md` 文件可入库。
      const extension = (abstract as { extension?: unknown }).extension;
      const isFolder = extension === undefined;
      const isMarkdownFile =
        typeof extension === 'string' &&
        extension.toLowerCase() === 'md' &&
        normalized.toLowerCase().endsWith('.md');
      if (!isFolder && !isMarkdownFile) {
        new Notice(t('settings.scan.notFileOrFolder'));
        input.focus();
        return;
      }
      const paths = current();
      if (paths.includes(normalized)) {
        new Notice(t('settings.scan.duplicate'));
        return;
      }
      input.value = '';
      void commit([...paths, normalized]);
    };

    add.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    render();
  }

  hide(): void {
    this.skinPreviewGrid?.destroy();
    this.skinPreviewGrid = null;
  }

  /**
   * 声明式设置 API（Obsidian 1.13+）的兼容实现。
   *
   * 设置页仍由 `display()` 渲染：里面有人生热力图日期选择器等自定义控件，
   * 而 minAppVersion 仍是 1.5.0，旧版只认 `display()`。返回空数组时
   * Obsidian 1.13+ 会继续调用 `display()`，新旧版本行为保持一致；
   * 方法本身让 1.13+ 的设置搜索接口有据可查，不再报「未实现」。
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [];
  }

  display(): void {
    const { containerEl } = this;
    this.skinPreviewGrid?.destroy();
    this.skinPreviewGrid = null;
    containerEl.empty();
    containerEl.addClass('tend-settings');

    new Setting(containerEl).setName(t('settings.heading.appearance')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.skinMode'))
      .setDesc(t('settings.skinMode.desc'))
      .addDropdown((dropdown) => {
        for (const mode of SKIN_MODES) {
          dropdown.addOption(mode, skinModeLabel(mode));
        }
        dropdown.setValue(this.plugin.settings.skinMode);
        dropdown.onChange(async (value) => {
          if (!isSkinMode(value)) return;
          await this.plugin.setSkinMode(value);
          this.skinPreviewGrid?.refresh();
        });
      });

    const paletteSetting = new Setting(containerEl)
      .setName(t('settings.palette'))
      .setDesc(t('settings.palette.desc'));
    let paletteSelect: HTMLSelectElement | null = null;
    paletteSetting.addDropdown((dropdown) => {
      for (const palette of PALETTES) {
        dropdown.addOption(palette, paletteLabel(palette));
      }
      dropdown.setValue(this.plugin.settings.palette);
      paletteSelect = paletteSetting.controlEl.querySelector<HTMLSelectElement>('select');
      dropdown.onChange(async (value) => {
        if (!isPalette(value)) return;
        this.skinPreviewGrid?.setSelected(value);
        await this.plugin.setPalette(value);
      });
    });

    new Setting(containerEl)
      .setName(t('settings.skinGrid'))
      .setDesc(t('settings.skinGrid.desc'));
    const skinGridHost = containerEl.createDiv({ cls: 'tend-settings-skin-grid' });
    this.skinPreviewGrid = mountSkinPreviewGrid({
      doc: containerEl.ownerDocument,
      container: skinGridHost,
      selected: this.plugin.settings.palette,
      getSkinMode: () => this.plugin.settings.skinMode,
      onSelect: async (palette) => {
        if (paletteSelect) paletteSelect.value = palette;
        await this.plugin.setPalette(palette);
      },
    });

    new Setting(containerEl)
      .setName(t('settings.nickname'))
      .setDesc(t('settings.nickname.desc'))
      .addText((text) => {
        text.setValue(this.plugin.settings.nickname);
        text.setPlaceholder(t('settings.nickname.placeholder'));
        text.onChange(async (value) => {
          await this.plugin.setNickname(value);
        });
      });

    new Setting(containerEl)
      .setName(t('settings.motto'))
      .setDesc(t('settings.motto.desc'))
      .addText((text) => {
        text.setValue(this.plugin.settings.motto);
        text.setPlaceholder(DEFAULT_MOTTO);
        text.onChange(async (value) => {
          await this.plugin.setMotto(value);
        });
      });

    // 人生热力图起点日期：可留空，留空时由 life 视图按最早完成记录推算。
    // 设置页不属于 .tend-root：面板样式走 .tend-settings-datepicker 前缀。
    const lifetimeSetting = new Setting(containerEl)
      .setName(t('settings.lifetime'))
      .setDesc(t('settings.lifetime.desc'));
    const lifetimePicker = createDatePicker({
      doc: containerEl.ownerDocument,
      label: t('settings.lifetime'),
      value: this.plugin.settings.lifetimeStartDate,
      today: todayLocal(),
      clearable: true,
      inputAttributes: { 'data-tend-field': 'lifetimeStartDate' },
      onChange: (value) => {
        void this.plugin.setLifetimeStartDate(value);
      },
    });
    lifetimePicker.element.classList.add('tend-settings-datepicker');
    lifetimeSetting.controlEl.appendChild(lifetimePicker.element);

    new Setting(containerEl).setName(t('settings.heading.storage')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.rootFolder'))
      .setDesc(t('settings.rootFolder.desc'))
      .addText((text) => {
        text.setValue(this.plugin.settings.rootFolder);
        text.setPlaceholder('Tend');
        text.onChange(async (value) => {
          await this.plugin.setRootFolder(value);
        });
      });

    new Setting(containerEl)
      .setName(t('settings.dailyFolder'))
      .setDesc(t('settings.dailyFolder.desc'))
      .addText((text) => {
        text.setValue(this.plugin.settings.dailyTaskFolder);
        text.setPlaceholder(t('settings.dailyFolder.placeholder', { root: this.plugin.settings.rootFolder }));
        text.onChange(async (value) => {
          await this.plugin.setDailyTaskFolder(value);
        });
      });

    this.addScanRuleSetting(
      containerEl,
      t('settings.scanInclude'),
      t('settings.scanInclude.desc'),
      'include',
    );

    this.addScanRuleSetting(
      containerEl,
      t('settings.scanExclude'),
      t('settings.scanExclude.desc'),
      'exclude',
    );

    new Setting(containerEl)
      .setName(t('settings.newTaskLanding'))
      .setDesc(t('settings.newTaskLanding.desc'))
      .addDropdown((dropdown) => {
        dropdown.addOption('inbox', t('settings.landing.inbox'));
        dropdown.addOption('daily', t('settings.landing.daily'));
        dropdown.addOption('current', t('settings.landing.current'));
        dropdown.setValue(this.plugin.settings.newTaskLanding);
        dropdown.onChange(async (value) => {
          if (!isNewTaskLanding(value)) return;
          await this.plugin.setNewTaskLanding(value);
        });
      });

    new Setting(containerEl)
      .setName(t('settings.tasksCompat'))
      .setDesc(t('settings.tasksCompat.desc'))
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.tasksCompat);
        toggle.onChange(async (value) => {
          await this.plugin.setTasksCompat(value);
        });
      });

    const stats = containerEl.createDiv({ cls: 'tend-settings-stats' });
    stats.setText(t('settings.stats.loading'));
    void this.plugin
      .describeStorage()
      .then((info) => {
        stats.setText(
          t('settings.stats.summary', {
            tasks: info.taskCount,
            projects: info.projectCount,
            goals: info.goalCount,
            notes: info.noteCount,
            recurrences: info.recurrenceCount,
          }),
        );
      })
      .catch(() => {
        stats.setText(t('settings.stats.unavailable'));
      });

    new Setting(containerEl).setName(t('settings.heading.about')).setHeading();

    new Setting(containerEl)
      .setName('Tend')
      .setDesc(t('settings.about.version', { version: this.plugin.getVersion() }));

    new Setting(containerEl)
      .setName(t('settings.about.currentView'))
      .setDesc(t('settings.about.lastOpen', { view: this.plugin.settings.lastView || DEFAULT_VIEW }));

    new Setting(containerEl)
      .setName(t('settings.about.recur'))
      .setDesc(t('settings.about.recurDesc'));

    new Setting(containerEl)
      .setName(DONATE_TITLE)
      .setDesc(DONATE_HINT)
      .addButton((button) => {
        button.setButtonText(DONATE_TITLE).setCta().onClick(() => {
          openDonateModal(this.app);
        });
      });

    new Setting(containerEl).setName(t('bases.settings.heading')).setHeading();

    const basesSetting = new Setting(containerEl)
      .setName(t('bases.settings.name'))
      .setDesc(t('bases.settings.desc'));
    const basesButtons = basesSetting.controlEl.createDiv({
      cls: 'tend-bases-settings-buttons',
    });
    const baseEntries: Array<[BasesTemplateId, string]> = [
      ['tasks', t('bases.settings.openTasks')],
      ['projects', t('bases.settings.openProjects')],
      ['goals', t('bases.settings.openGoals')],
      ['notes', t('bases.settings.openNotes')],
      ['recurrences', t('bases.settings.openRecurrences')],
    ];
    for (const [templateId, label] of baseEntries) {
      const button = basesButtons.createEl('button', {
        cls: 'tend-bases-settings-btn',
        text: label,
        attr: { type: 'button', 'data-tend-open-base': templateId },
      });
      button.addEventListener('click', () => {
        void this.plugin.openBaseTemplate(templateId);
      });
    }

    new Setting(containerEl).setName(t('settings.heading.backup')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.backup.open'))
      .setDesc(t('settings.backup.desc'))
      .addButton((button) => {
        button.setButtonText(t('settings.backup.open')).onClick(() => {
          new BackupModal(this.app, this.plugin).open();
        });
      });
  }
}
