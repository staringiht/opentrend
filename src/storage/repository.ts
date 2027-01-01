import { cancelTimer, scheduleTimer, yieldToMain, type TimerHandle } from './yieldToMain';
/**
 * TendRepository 的 Markdown 实现。
 *
 * 组合三块：
 * - `VaultIndex`：任务行索引 + 三重匹配安全写回 + 撤销栈；
 * - `FrontmatterStore`：项目 / 目标 / 便签 / 循环规则的 md 读写；
 * - `recurrence`：规则解析、下一次、实例行生成（幂等）。
 *
 * 视图只允许通过 `TendRepository` 访问数据；这里不出现任何 DOM 代码。
 */
import type {
  Goal,
  NewGoal,
  NewNote,
  NewProject,
  NewRecurrenceRule,
  NewTask,
  Note,
  NoteSummary,
  Project,
  RecurrenceRule,
  RepositoryChange,
  Task,
} from '../model/types';
import type {
  ChangeListener,
  GoalFieldPatch,
  ProjectFieldPatch,
  TendRepository,
  TaskUpdatePatch,
  Unsubscribe,
} from '../model/repository';
import { parseDate, todayLocal } from './date';
import {
  EntityKind,
  FrontmatterStore,
  isEntityKind,
  normalizeTags,
  projectSlug,
  renderFrontMatter,
  type StoredEntity,
} from './frontmatterStore';
import {
  clampProgress,
  goalFromFrontMatter,
  isoTimestamp,
  noteFromFrontMatter,
  projectFromFrontMatter,
  readDate,
  readNumber,
  readString,
  recurrenceFromFrontMatter,
  safeFileName,
} from './frontmatterFormat';
import {
  DEFAULT_INSTANCE_FILE,
  applyWhenDone,
  nextOccurrence,
  parseRecurrenceExpression,
  planRecurrenceInstances,
  removeOpenInstanceLine,
  syncOpenInstanceExpression,
  type RecurrenceSpec,
  type RecurrenceTemplate,
} from './recurrence';
import { StorageDisposedError } from './lifecycle';
import { formatTaskLine, type TaskLinePatch } from './taskLine';
import type { VaultPort } from './vaultPort';
import { normalizePath } from './vaultPort';
import { normalizeScanRules } from './scanScope';
import {
  INDEX_CACHE_VERSION,
  computeScanScopeKey,
  parseIndexCache,
  parseIndexCacheAsync,
  serializeIndexCacheAsync,
  type IndexCacheData,
} from './indexCache';
import { VaultIndex, type TaskIndexChange } from './vaultIndex';
import { createEmptyStartupMetrics, type StartupMetrics } from './startupMetrics';

/** 无活动笔记时的默认落点（相对 Tend 根目录）。 */
export const DEFAULT_INBOX = '收件箱.md';

/** 生成实例的统计。 */
export interface RecurrenceGenerationResult {
  /** 本次写入的实例行数。 */
  generated: number;
  /** 参与计算的活跃规则数。 */
  rules: number;
  /** 生成后的目标文件。 */
  files: string[];
}

/** 「跳过本次」的写回结果。 */
export interface RecurrenceSkipResult {
  /** 被跳过的那次日期。 */
  skippedDate: string;
  /** 跳过后下一次日期；超过结束日时为 null。 */
  nextDate: string | null;
  /** 是否因为跳过而走到结束日之外。 */
  ended: boolean;
  /** 是否真的移除了已有的未完成实例行。 */
  removed: boolean;
}

export interface TendRepositoryOptions {
  port: VaultPort;
  /** Tend 根目录，默认 `Tend`。 */
  rootFolder?: string;
  /** 默认任务落点（相对 Tend 根目录）。 */
  inboxFile?: string;
  /** 时钟，测试可注入。 */
  now?: () => Date;
  /** 撤销栈上限，默认 20。 */
  undoLimit?: number;
  /** 扫描包含路径；空数组表示全库。 */
  scanInclude?: readonly string[];
  /** 扫描排除路径。 */
  scanExclude?: readonly string[];
  /**
   * 插件目录内的温缓存文件路径（例如 `.../plugins/tend/index-cache.json`）。
   * 只通过 `VaultPort.readDisk` / `writeDisk` 读写，绝不写入 data.json。
   */
  indexCachePath?: string;
  /** 冷启动优先索引的路径（活动视图 / 今日笔记 / 当前文件）。 */
  priorityPaths?: readonly string[];
}

/** 温缓存静默窗口与最长等待：连续写入合并，初始化绝不等待落盘。 */
const CACHE_QUIET_MS = 2000;
const CACHE_MAX_WAIT_MS = 10000;

export class MarkdownTendRepository implements TendRepository {
  private readonly port: VaultPort;
  private readonly store: FrontmatterStore;
  private readonly index: VaultIndex;
  private readonly now: () => Date;
  private readonly listeners = new Set<ChangeListener>();
  private readonly inboxFile: string;
  private readonly indexCachePath?: string;
  private scanInclude: string[];
  private scanExclude: string[];
  /** 温缓存是否已经尝试读取过（只尝试一次，失败安静回退真实扫描）。 */
  private warmCacheAttempted = false;
  private cacheWriteQueue: Promise<unknown> = Promise.resolve();
  private cacheQuietTimer: TimerHandle | null = null;
  private cacheMaxTimer: TimerHandle | null = null;
  private rootFolder: string;
  private ready = false;
  private disposed = false;
  private building: Promise<void> | null = null;
  /** 生命周期代次：作用域变化 / 卸载立即使旧初始化失效。 */
  private buildToken = 0;
  /** 是否至少完成过一轮完整扫描（区分冷启动早期快照与后续 rebuild）。 */
  private everCompletedScan = false;
  /** 冷启动早期只读快照已发布（listTasks 可先返回它，写回仍等完整扫描）。 */
  private earlySnapshotReady = false;
  /** 用户直接操作的变更计数：用于区分立即刷新与后台节流。 */
  private userMutationDepth = 0;
  /** 同一轮同步任务变更合并成一条订阅通知。 */
  private pendingListenerChanges: RepositoryChange[] = [];
  private pendingChangeFlushScheduled = false;
  private readonly metrics: StartupMetrics = createEmptyStartupMetrics();
  /** metadata 就绪的等待者（打开库汇总用：未就绪时先不出数，避免闪 0）。 */
  private readonly metadataWaiters = new Set<() => void>();
  /** metadata 已就绪时置位，之后 `whenMetadataSettled()` 立即返回。 */
  private metadataSettledFlag = false;
  /** 是否从端口收到了真正的 `resolved` 事件（区别于可能偏早的 `metadataSettled()`）。 */
  private metadataResolvedByEvent = false;
  /** 是否已经至少跑过一次 initialize（构造阶段立即回调的 resolved 不主动触发建索引）。 */
  private startedOnce = false;
  /** metadata resolved 后索引需要按完整文件列表重建一次。 */
  private indexStale = false;
  /**
   * 最近一轮索引是否完整读到文件清单里的全部正文。
   *
   * `ready` 只表示「内存里有一份索引」，它可能是 TFile 还没进 vault、cachedRead
   * 返回空串时扫出的偏小快照。首次出示 / 打开库补生成必须等 `scanComplete`，
   * 不能把 `ready && !indexStale` 直接当成完整扫描。
   */
  private scanComplete = false;
  /** 每轮建索引 / 单个文件重索引结束自增，唤醒等完整扫描的调用方。 */
  private scanGeneration = 0;
  private readonly scanWaiters = new Set<() => void>();
  /** 取消端口 resolved 订阅。 */
  private unsubscribeMetadata: Unsubscribe = () => {};
  /** 便签正文的派生缓存；按文件路径失效，列表重复读取不再回读磁盘。 */
  private readonly noteCache = new Map<string, Note>();
  /** 便签正文读取去重：同一路径并发 hydrate 共享同一个 Promise。 */
  private readonly noteInFlight = new Map<string, Promise<Note>>();
  /** 循环规则备注的派生缓存；按文件路径失效。 */
  private readonly ruleCache = new Map<string, RecurrenceRule>();
  /** 循环规则缓存失效代次：并发水合期间被标脏时不回写陈旧规则。 */
  private readonly ruleCacheGenerations = new Map<string, number>();
  /**
   * 循环实例生成的串行队列。
   *
   * 生成过程是「读目标文件 → 算计划 → 追加 → 回写规则计数」。
   * 连点命令或 onload 与命令同时触发时，两次调用会各自读到同一个旧
   * `generatedCount`，把计数翻倍（文件行本身因计划去重不会重复）。
   * 串行化后第二次会读到已推进的 `nextDue`，自然零生成。
   */
  private generationQueue: Promise<unknown> = Promise.resolve();

  constructor(options: TendRepositoryOptions) {
    this.port = options.port;
    this.now = options.now ?? (() => new Date());
    this.rootFolder = normalizePath(options.rootFolder || 'Tend');
    this.inboxFile = options.inboxFile ?? DEFAULT_INBOX;
    this.indexCachePath = options.indexCachePath ? normalizePath(options.indexCachePath) : undefined;
    this.scanInclude = normalizeScanRules(options.scanInclude ?? []);
    this.scanExclude = normalizeScanRules(options.scanExclude ?? []);
    this.store = new FrontmatterStore({
      port: this.port,
      rootFolder: this.rootFolder,
      now: this.now,
      onInvalidate: (kind, path) => this.handleEntityInvalidation(kind, path),
    });
    this.index = new VaultIndex({
      port: this.port,
      rootFolder: this.rootFolder,
      now: this.now,
      undoLimit: options.undoLimit ?? 20,
      scanInclude: this.scanInclude,
      scanExclude: this.scanExclude,
      onChange: (change) => this.handleIndexChange(change),
      onScanProgress: () => this.notifyScanProgress(),
      onCacheDirty: () => this.scheduleIndexCachePersist(),
      onEarlySnapshot: () => this.handleEarlySnapshot(),
      priorityPaths: options.priorityPaths,
    });
    // 一开始就订阅：`resolved` 可能在横幅/补生成开始等待之前就到达；
    // 事件本身也要求索引按完整的文件列表再建一次。
    if (typeof this.port.onMetadataResolved === 'function') {
      this.unsubscribeMetadata = this.port.onMetadataResolved(() => {
        // 只把第一次 `resolved` 当成「初始解析完成」。宿主在之后的文件修改上
        // 也可能再发同名事件；那不该让每次写回都触发整库重建。
        if (!this.metadataResolvedByEvent) {
          this.metadataResolvedByEvent = true;
          this.metadataSettledFlag = true;
          this.indexStale = true;
          if (this.ready && !this.scanComplete) {
            if (!this.building) this.ready = false;
          } else if (this.ready && this.scanComplete) {
            // 已有完整快照：异步核对文件清单；若未变化则 initialize 直接跳过
            // 冗余全量重建（见 runInitialize 里的 matchesCurrentFiles 分支）。
            this.triggerResolvedReconcile();
          } else if (this.startedOnce && !this.building) {
            this.triggerResolvedReconcile();
          }
        }
        this.metadataSettledFlag = true;
        this.releaseMetadataWaiters();
      });
    }
  }

  /** 首次 resolved 到达后主动核对 / 增量重建（已有一次 initialize 运行过）。 */
  private triggerResolvedReconcile(): void {
    if (this.disposed || !this.startedOnce || this.building) return;
    void this.initialize().catch((error) => {
      console.error('Tend: 任务索引核对失败', error);
    });
  }

  /**
   * metadataCache 是否已完成初始解析。
   *
   * 端口给了 `onMetadataResolved` 时只认真正收到的事件：`metadataSettled()` 可能是
   * layoutReady 之类的偏早启发式，不能拿它放行打开库首次出示。
   * 端口没有事件能力时退回 `metadataSettled()`；再不实现就按已就绪处理
   * （内存 mock / 第三方端口没有真实宿主的解析延迟）。
   */
  metadataSettled(): boolean {
    if (this.metadataSettledFlag) return true;
    if (typeof this.port.onMetadataResolved === 'function') return false;
    const settled = this.port.metadataSettled?.() ?? true;
    if (settled) this.metadataSettledFlag = true;
    return settled;
  }

  /**
   * 等到 metadataCache 就绪（打开库汇总用）。
   *
   * 为什么要等：宿主刚加载时 metadataCache 还没解析完，`listItems` 可能是空数组；
   * 这时无论索引怎么兜底，都不该拿它当「库里没有任务」对外报数。
   * 端口没有 `onMetadataResolved` 时不等待（没有可等的信号，索引已走内容兜底）。
   */
  whenMetadataSettled(): Promise<void> {
    if (this.metadataSettled()) return Promise.resolve();
    if (typeof this.port.onMetadataResolved !== 'function') return Promise.resolve();
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      this.metadataWaiters.add(resolve);
    });
  }

  /**
   * 等到第一轮完整任务扫描就绪。
   *
   * `resolved` 只说明宿主发过初始解析事件，官方 1.15.1 上它仍可能早于每个
   * 文件的缓存真值（空 `listItems` 还会被当成没任务）。因此这里在事件之后
   * 再确保索引按完整文件清单建完一轮：`indexFile()` 对空缓存走内容扫描，
   * TFile 还没进 vault 时走适配器直读，这一轮拿到的才是写回前的稳定集合。
   *
   * 关键：`ready && !indexStale` **不等于**扫描完整。目录直列已经看到路径、
   * 但 TFile / cachedRead 仍不可用时，`build()` 会返回 false；此时只能等文件
   * create / metadata 事件（或直读成功）后重新枚举，不得返回、不得放行写回。
   * 8 秒上限由调用方（横幅 / 打开库补生成）兜底，这里不自己轮询。
   *
   * 循环而非单次 await：resolved / 文件事件可能在收尾瞬间到达并让索引再次
   * 变旧，必须再建一轮才能放行，否则仍可能读到偏小快照。端口没有 resolved
   * 事件能力时，构建完成且读全就是能拿到的最完整快照。
   */
  async whenTaskScanSettled(): Promise<void> {
    const waitsForEvent = typeof this.port.onMetadataResolved === 'function';
    while (!this.disposed) {
      if (waitsForEvent && !this.metadataResolvedByEvent) {
        await this.whenMetadataSettled();
        if (this.disposed) return;
        continue;
      }
      // 正在建索引时直接等这一轮结束，避免 initialize() 因 ready 已置位而
      // 立即返回、把等待循环变成空转。
      if (this.building) {
        await this.building;
        continue;
      }
      if (this.ready && !this.indexStale) {
        if (this.scanComplete) return;
        // 这一轮空建索引 / 读失败：等一次真实进度事件后再完整重扫。
        // 不能用定时器轮询，也不能在这里把偏小快照当成「无需出示」。
        const generation = this.scanGeneration;
        await this.waitForScanProgress(generation);
        if (this.disposed) return;
        this.ready = false;
        continue;
      }
      await this.initialize();
    }
  }

  private notifyScanProgress(): void {
    this.scanGeneration++;
    for (const resolve of [...this.scanWaiters]) resolve();
    this.scanWaiters.clear();
  }

  private waitForScanProgress(generation: number): Promise<void> {
    if (this.scanGeneration !== generation) return Promise.resolve();
    return new Promise((resolve) => {
      this.scanWaiters.add(resolve);
    });
  }

  private releaseMetadataWaiters(): void {
    const waiters = [...this.metadataWaiters];
    this.metadataWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  /** 全量建索引并注册增量监听。插件 onload 后台延迟调用。 */
  async initialize(): Promise<void> {
    // 卸载后不再建索引 / 订阅事件：插件禁用后不应再响应全库变化。
    if (this.disposed) throw new StorageDisposedError();
    if (this.ready && !this.indexStale && this.scanComplete) return;
    if (this.building) {
      await this.building;
      return;
    }
    this.startedOnce = true;
    const hadCompleteSnapshot = this.ready && this.scanComplete;
    if (!hadCompleteSnapshot) this.ready = false;
    const token = ++this.buildToken;
    const isCurrent = (): boolean => !this.disposed && token === this.buildToken;
    let run!: Promise<void>;
    run = (async () => {
      try {
        // 真实扫描之前先读温缓存（只用于首帧展示，scanComplete 仍保持 false）。
        await this.tryHydrateWarmCache(token);
        if (!isCurrent()) return;
        let didBuild = false;
        while (isCurrent() && (this.indexStale || !this.ready)) {
          if (this.indexStale && this.ready && this.scanComplete) {
            // 已经有一份完整扫描快照：先核对当前文件清单与签名是否完全一致，
            // 一致就跳过这轮冗余重建（避免启动时连续扫两遍整库）。
            const unchanged = await this.index.matchesCurrentFiles();
            if (!isCurrent()) return;
            if (unchanged) {
              this.indexStale = false;
              this.notifyScanProgress();
              break;
            }
          }
          // metadata resolved 可能在 build 期间到达：那一轮用的是偏小的
          // getMarkdownFiles() 快照；循环会再核对 / 增量重建一次。
          this.indexStale = false;
          const complete = await this.index.build();
          if (!isCurrent()) return;
          this.scanComplete = complete;
          didBuild = true;
          this.index.watch();
          this.ready = true;
          if (complete) this.everCompletedScan = true;
          this.earlySnapshotReady = false;
          const stats = this.index.getScanStats();
          this.metrics.parsedFiles = stats.parsedFiles;
          this.metrics.cacheHitFiles = stats.cacheHitFiles;
          this.metrics.droppedOutOfScopeEvents = stats.droppedOutOfScopeEvents;
          this.notifyScanProgress();
          // 读不全时不要在这里反复重扫：等真实的文件 / metadata 事件唤醒，
          // 否则空库或暂时读不到的文件会把初始化变成忙循环。
          if (!this.scanComplete) break;
        }
        // 缓存落盘完全异步：初始化绝不等待磁盘写入；由防抖定时器负责。
        if (didBuild && isCurrent() && this.ready && this.scanComplete && !hadCompleteSnapshot) {
          this.emit({ entity: 'task', type: 'update', id: '', source: 'background' });
        }
      } finally {
        if (this.building === run) this.building = null;
      }
    })();
    this.building = run;
    await run;
  }

  private currentScanScopeKey(): string {
    return computeScanScopeKey({
      rootFolder: this.rootFolder,
      scanInclude: this.scanInclude,
      scanExclude: this.scanExclude,
    });
  }

  /**
   * 读取插件目录内的温缓存并立即水合内存索引（scanComplete 仍为 false）。
   * 任何读取 / 解析失败都安静忽略，缓存永远不能拖垮 Tend 启动。
   */
  private async tryHydrateWarmCache(token: number): Promise<void> {
    if (this.warmCacheAttempted || !this.indexCachePath) return;
    if (this.index.hasSnapshot()) {
      this.warmCacheAttempted = true;
      return;
    }
    this.warmCacheAttempted = true;
    if (typeof this.port.readDisk !== 'function') return;
    let raw: string;
    try {
      raw = await this.port.readDisk(this.indexCachePath);
    } catch {
      return;
    }
    if (this.disposed || token !== this.buildToken) return;
    // 小缓存同步校验（不额外插入微任务，保证首帧立即水合）；大缓存先让出主线程，
    // 避免 JSON 解析阻塞壳的同步首屏绘制。
    const scopeKey = this.currentScanScopeKey();
    let parsed: IndexCacheData | null;
    if (raw.length > 50_000) {
      await yieldToMain();
      if (this.disposed || token !== this.buildToken) return;
      parsed = await parseIndexCacheAsync(raw, scopeKey);
    } else {
      parsed = parseIndexCache(raw, scopeKey);
    }
    if (this.disposed || token !== this.buildToken) return;
    if (!parsed) return;
    const hydrated = this.index.hydrateFromCache(parsed);
    this.metrics.cacheHitFiles = hydrated;
    this.earlySnapshotReady = true;
    // 通知已挂载视图：马上用展示快照画首帧（写回仍被 scanComplete 拦住）。
    this.emit({ entity: 'task', type: 'update', id: '', source: 'background' });
  }

  private handleEarlySnapshot(): void {
    this.earlySnapshotReady = true;
    this.metrics.parsedFiles = this.index.getScanStats().parsedFiles;
    if (this.disposed) return;
    this.emit({ entity: 'task', type: 'update', id: '', source: 'background' });
  }

  private clearCacheTimers(): void {
    if (this.cacheQuietTimer !== null) {
      cancelTimer(this.cacheQuietTimer);
      this.cacheQuietTimer = null;
    }
    if (this.cacheMaxTimer !== null) {
      cancelTimer(this.cacheMaxTimer);
      this.cacheMaxTimer = null;
    }
  }

  private scheduleIndexCachePersist(): void {
    if (!this.indexCachePath || this.disposed) return;
    if (this.cacheQuietTimer !== null) cancelTimer(this.cacheQuietTimer);
    this.cacheQuietTimer = scheduleTimer(() => {
      this.cacheQuietTimer = null;
      this.flushScheduledCache();
    }, CACHE_QUIET_MS);
    if (this.cacheMaxTimer === null) {
      this.cacheMaxTimer = scheduleTimer(() => {
        this.cacheMaxTimer = null;
        this.flushScheduledCache();
      }, CACHE_MAX_WAIT_MS);
    }
  }

  private flushScheduledCache(): void {
    this.clearCacheTimers();
    if (this.disposed) return;
    if (!this.ready || !this.scanComplete) return;
    if (!this.index.isCacheDirty()) return;
    void this.writeIndexCache();
  }

  private writeIndexCache(): Promise<void> {
    const run = this.cacheWriteQueue.then(() => this.persistIndexCache());
    this.cacheWriteQueue = run.catch(() => undefined);
    return run;
  }

  private async writeCacheFile(path: string, raw: string): Promise<void> {
    if (typeof this.port.writeDisk !== 'function') return;
    if (typeof this.port.renameDisk === 'function') {
      const tmpPath = `${path}.tmp`;
      try {
        await this.port.writeDisk(tmpPath, raw);
        await this.port.renameDisk(tmpPath, path);
        return;
      } catch {
        // 原子重命名不可用时退回直接写目标文件。
      }
    }
    await this.port.writeDisk(path, raw);
  }

  private async persistIndexCache(): Promise<void> {
    const path = this.indexCachePath;
    if (!path || typeof this.port.writeDisk !== 'function') return;
    if (!this.index.isCacheDirty()) return;
    const version = this.index.cacheVersion();
    const scopeKey = this.currentScanScopeKey();
    try {
      const files = await this.index.cacheSnapshotAsync();
      const data: IndexCacheData = {
        version: INDEX_CACHE_VERSION,
        scanScopeKey: scopeKey,
        files,
      };
      const raw = await serializeIndexCacheAsync(data);
      if (this.currentScanScopeKey() !== scopeKey) return;
      await this.writeCacheFile(path, raw);
      this.index.markCacheClean(version);
      this.metrics.cacheWrites += 1;
    } catch {
      // 缓存写入失败不影响插件正常工作；下次完整扫描再尝试。
    }
  }

  /** 立即冲刷待落盘的温缓存（测试 / 卸载前用）；初始化本身从不等待它。 */
  async flushIndexCache(): Promise<void> {
    this.clearCacheTimers();
    if (this.indexCachePath && this.index.isCacheDirty()) {
      await this.writeIndexCache();
    } else {
      await this.cacheWriteQueue;
    }
  }

  /** 等待当前排队中的索引事件 / 构建结束（测试与读后写用）。 */
  async idle(): Promise<void> {
    if (this.building) await this.building;
    await this.index.idle();
  }

  /** 设置冷启动优先索引路径（活动视图 / 当前文件）。 */
  setPriorityPaths(paths: readonly string[]): void {
    this.index.setPriorityPaths(paths);
  }

  /** 轻量启动诊断指标（只含数字，不含任何笔记正文 / 标题）。 */
  getStartupMetrics(): StartupMetrics {
    return {
      ...this.metrics,
      droppedOutOfScopeEvents: this.index.getScanStats().droppedOutOfScopeEvents,
    };
  }

  updateStartupMetrics(patch: Partial<StartupMetrics>): void {
    Object.assign(this.metrics, patch);
  }

  /** 只读地确保索引已建好（懒加载兜底）。 */
  private async ensureReady(): Promise<void> {
    // 卸载后不再重建索引、不再读盘；读接口用卸载时的快照兜底，
    // 写接口由 VaultIndex / 下面的 assertActive 拒绝。
    if (this.disposed) return;
    if (this.building) {
      // 冷启动早期快照已可展示：活动视图先画出来，不阻塞等全库扫完。
      if (this.earlySnapshotReady && !this.everCompletedScan) return;
      await this.building;
    }
    if (this.disposed || (this.ready && !this.indexStale)) return;
    await this.initialize();
  }

  /**
   * 写回前必须等到真实完整扫描完成（温缓存只能展示，不能放行写回）。
   */
  private async ensureWritable(): Promise<void> {
    this.assertActive();
    await this.ensureReady();
    if (this.building) await this.building;
    if (this.disposed) throw new StorageDisposedError();
    if (!this.ready || this.indexStale || !this.scanComplete) {
      await this.whenTaskScanSettled();
    }
    if (this.disposed) throw new StorageDisposedError();
  }

  /**
   * 卸载：取消事件订阅、清空监听器。
   *
   * 之后任何写操作都必须失败（否则禁用插件后仍会改用户笔记），
   * 读操作退回内存快照，不再访问 vault。
   */
  dispose(): void {
    if (this.disposed) return;
    this.clearCacheTimers();
    if (this.indexCachePath && this.index.isCacheDirty()) {
      void this.writeIndexCache();
    }
    this.disposed = true;
    this.buildToken += 1;
    this.building = null;
    this.pendingListenerChanges = [];
    this.pendingChangeFlushScheduled = false;
    this.index.dispose();
    this.store.dispose();
    this.noteCache.clear();
    this.noteInFlight.clear();
    this.ruleCache.clear();
    this.ruleCacheGenerations.clear();
    this.listeners.clear();
    this.unsubscribeMetadata();
    this.unsubscribeMetadata = () => {};
    this.releaseMetadataWaiters();
    for (const resolve of [...this.scanWaiters]) resolve();
    this.scanWaiters.clear();
    this.port.dispose?.();
  }

  /** 取消当前在途初始化 / 扫描（作用域变化时立即调用）。 */
  private cancelActiveBuild(): void {
    this.buildToken += 1;
    this.building = null;
    this.earlySnapshotReady = false;
    this.index.cancelPendingWork();
  }

  /** 卸载后拒绝写操作。 */
  private assertActive(): void {
    if (this.disposed) throw new StorageDisposedError();
  }

  // ---- 根目录 ----

  getRootFolder(): string {
    return this.rootFolder;
  }

  /** 读任意库内 Markdown；不存在时返回 null（回顾笔记用）。 */
  async readVaultFile(path: string): Promise<string | null> {
    const normalized = normalizePath(path);
    if (!normalized || !this.port.exists(normalized)) return null;
    const content = await this.port.read(normalized);
    // 首次加载时 cachedRead 可能对有内容的文件返回空串；回顾会据此追加生成区，
    // 若把空串当成「文件没有正文」就会盖掉用户写在围栏外的内容。这里按
    // 既有磁盘大小兜底直读，写回前必须拿到真实正文。
    if (content.length === 0 && typeof this.port.statDisk === 'function') {
      const stat = await this.port.statDisk(normalized);
      if (stat && stat.size > 0) {
        if (typeof this.port.readDisk === 'function') {
          return this.port.readDisk(normalized);
        }
        throw new Error(`无法读取回顾笔记正文：${normalized}`);
      }
    }
    return content;
  }

  /** 写任意库内 Markdown（回顾笔记用）；父目录与文件创建交给端口。 */
  async writeVaultFile(path: string, content: string): Promise<void> {
    this.assertActive();
    const normalized = normalizePath(path);
    if (!normalized) throw new Error('回顾笔记路径为空');
    await this.port.write(normalized, content);
  }

  /** 收件箱文件的 vault 相对路径（默认 `Tend/收件箱.md`）。打开库汇总按它筛未处理项。 */
  getInboxPath(): string {
    return normalizePath(`${this.rootFolder}/${this.inboxFile}`);
  }

  /** 改根目录。索引与实体路径都随之切换；不改任何文件内容。 */
  async setRootFolder(rootFolder: string): Promise<void> {
    this.assertActive();
    const next = normalizePath(rootFolder || 'Tend');
    if (next === this.rootFolder) return;
    this.cancelActiveBuild();
    this.clearCacheTimers();
    this.rootFolder = next;
    this.store.setRootFolder(next);
    this.index.setRootFolder(next);
    this.noteCache.clear();
    this.noteInFlight.clear();
    this.ruleCache.clear();
    this.ruleCacheGenerations.clear();
    this.ready = false;
    this.scanComplete = false;
    this.indexStale = false;
    this.warmCacheAttempted = false;
    this.everCompletedScan = false;
    await this.rebuild();
  }

  /**
   * 更新扫描包含 / 排除并立即重建索引。
   *
   * 过滤发生在索引层：被排除的文件不再出现在任务列表、横幅、智能列表或
   * 写回候选里；实体笔记（项目 / 目标 / 便签 / 循环）仍按根目录既有规则读取。
   */
  async setScanRules(include: readonly string[], exclude: readonly string[]): Promise<void> {
    this.assertActive();
    const nextInclude = normalizeScanRules(include);
    const nextExclude = normalizeScanRules(exclude);
    const changed =
      nextInclude.join('\u0000') !== this.scanInclude.join('\u0000') ||
      nextExclude.join('\u0000') !== this.scanExclude.join('\u0000');
    this.cancelActiveBuild();
    if (changed) this.clearCacheTimers();
    this.scanInclude = nextInclude;
    this.scanExclude = nextExclude;
    this.index.setScanRules(this.scanInclude, this.scanExclude);
    this.ready = false;
    this.scanComplete = false;
    this.indexStale = false;
    if (changed) this.warmCacheAttempted = false;
    await this.rebuild();
  }

  /** 重建任务索引（设置变更后或用户手动刷新时用）。 */
  async rebuild(): Promise<void> {
    this.assertActive();
    this.cancelActiveBuild();
    this.ready = false;
    this.scanComplete = false;
    this.indexStale = false;
    await this.initialize();
    // 手动扫描可能补进/删掉增量监听没看到的行：成功后广播一次既有变更，
    // 让统计胶囊等 onChange 订阅者与本次索引保持一致。
    this.emit({ entity: 'task', type: 'update', id: '', source: 'background' });
  }

  // ---- 订阅 ----

  onChange(listener: ChangeListener): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private projectsVersionCounter = 0;
  private notesVersionCounter = 0;
  private goalsVersionCounter = 0;
  private rulesVersionCounter = 0;

  /** 同步任务快照版本号（供统计 / 汇总 / 视图共享）。 */
  get snapshotVersion(): number {
    return this.index.snapshotVersion;
  }

  get projectsVersion(): number {
    return this.projectsVersionCounter;
  }

  get notesVersion(): number {
    return this.notesVersionCounter;
  }

  get goalsVersion(): number {
    return this.goalsVersionCounter;
  }

  get rulesVersion(): number {
    return this.rulesVersionCounter;
  }

  getSnapshotVersion(): number {
    return this.index.snapshotVersion;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /** 版本化只读排序任务快照；无快照时返回 null。 */
  getTaskSnapshot(): { version: number; tasks: readonly Task[] } | null {
    return this.index.getTaskSnapshot();
  }

  private bumpEntityVersion(entity: RepositoryChange['entity']): void {
    switch (entity) {
      case 'project':
        this.projectsVersionCounter += 1;
        break;
      case 'note':
        this.notesVersionCounter += 1;
        break;
      case 'goal':
        this.goalsVersionCounter += 1;
        break;
      case 'recurrence':
        this.rulesVersionCounter += 1;
        break;
      default:
        break;
    }
  }

  private emit(change: RepositoryChange): void {
    let kinds: ReadonlyArray<RepositoryChange['entity']> | undefined;
    let paths: readonly string[] | undefined;
    if (change.changes?.length) {
      const seenKinds = new Set<RepositoryChange['entity']>();
      const seenPaths = new Set<string>();
      for (const item of change.changes) {
        this.bumpEntityVersion(item.entity);
        seenKinds.add(item.entity);
        if (item.id) {
          const hashIdx = item.id.indexOf('#');
          seenPaths.add(hashIdx >= 0 ? item.id.slice(0, hashIdx) : item.id);
        }
      }
      kinds = [...seenKinds];
      if (seenPaths.size > 0) paths = [...seenPaths];
    } else {
      this.bumpEntityVersion(change.entity);
      kinds = [change.entity];
      if (change.id) {
        const hashIdx = change.id.indexOf('#');
        paths = [hashIdx >= 0 ? change.id.slice(0, hashIdx) : change.id];
      }
    }
    if (!change.kinds && kinds) {
      Object.defineProperty(change, 'kinds', {
        value: kinds,
        enumerable: false,
        configurable: true,
      });
    }
    if (!change.paths && paths) {
      Object.defineProperty(change, 'paths', {
        value: paths,
        enumerable: false,
        configurable: true,
      });
    }
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error('Tend: 仓库监听器出错', error);
      }
    }
  }

  private queueListenerChange(change: RepositoryChange): void {
    if (this.disposed) return;
    this.pendingListenerChanges.push(change);
    if (this.pendingChangeFlushScheduled) return;
    this.pendingChangeFlushScheduled = true;
    queueMicrotask(() => {
      this.pendingChangeFlushScheduled = false;
      if (!this.disposed) this.flushListenerChanges();
    });
  }

  private withSource(
    change: RepositoryChange,
    source: 'user' | 'background',
  ): RepositoryChange {
    Object.defineProperty(change, 'source', {
      value: source,
      enumerable: false,
      configurable: true,
    });
    return change;
  }

  private flushListenerChanges(): void {
    if (!this.pendingListenerChanges.length) return;
    const changes = this.pendingListenerChanges;
    this.pendingListenerChanges = [];
    const hasUser = changes.some((change) => change.source === 'user');
    const source: 'user' | 'background' = hasUser ? 'user' : 'background';
    if (changes.length === 1) {
      const single = { ...changes[0] };
      delete single.changes;
      this.emit(this.withSource(single, source));
      return;
    }
    this.emit({
      entity: 'task',
      type: changes.every((change) => change.type === changes[0].type)
        ? changes[0].type
        : 'update',
      id: '',
      source,
      changes,
    });
  }

  private async withUserMutation<T>(work: () => Promise<T>): Promise<T> {
    this.userMutationDepth += 1;
    try {
      return await work();
    } finally {
      this.userMutationDepth = Math.max(0, this.userMutationDepth - 1);
      if (this.userMutationDepth === 0) this.flushListenerChanges();
    }
  }

  private handleIndexChange(change: TaskIndexChange): void {
    const source: 'user' | 'background' = this.userMutationDepth > 0 ? 'user' : 'background';
    this.queueListenerChange({
      entity: 'task',
      type: change.type,
      id: change.taskId,
      source,
    });
    // 批量变更的明细只保留原始条目，不必把嵌套数组继续往下传。
    if (change.changes?.length) {
      for (const nested of change.changes) {
        if (nested.type !== change.type || nested.taskId !== change.taskId) {
          this.queueListenerChange({
            entity: 'task',
            type: nested.type,
            id: nested.taskId,
            source,
          });
        }
      }
    }
  }

  private handleEntityInvalidation(kind: EntityKind, path: string): void {
    if (kind === 'note') {
      this.noteCache.delete(path);
      this.noteInFlight.delete(path);
    }
    if (kind === 'recurrence') {
      this.ruleCache.delete(path);
      this.ruleCacheGenerations.set(path, (this.ruleCacheGenerations.get(path) ?? 0) + 1);
    }
  }

  // ---- Task ----

  async listTasks(): Promise<Task[]> {
    await this.ensureReady();
    return this.index.list();
  }

  /** 同步内存任务快照：有快照立即返回，没有时给视图层返回 null 以展示加载态。 */
  peekTasks(): Task[] | null {
    return this.index.peekTasks();
  }

  /** 同步只读快照查询（供加载态 / 首帧用）。 */

  /** 是否已有任务快照（温缓存水合或完整扫描完成后为 true）。 */
  hasTaskSnapshot(): boolean {
    return this.index.hasSnapshot();
  }

  async getTask(id: string): Promise<Task | null> {
    await this.ensureReady();
    return this.index.get(id);
  }

  async createTask(input: NewTask): Promise<Task> {
    this.assertActive();
    await this.ensureWritable();
    const filePath = normalizePath(
      input.filePath || `${this.rootFolder}/${this.inboxFile}`,
    );
    const title = input.title?.trim();
    if (!title) throw new Error('任务标题不能为空');
    const line = formatTaskLine({
      title,
      status: input.status ?? 'open',
      dueDate: input.dueDate,
      scheduledDate: input.scheduledDate,
      startDate: input.startDate,
      completedAt: input.completedAt,
      createdAt: input.createdAt,
      estimatedMinutes: input.estimatedMinutes,
      quadrant: input.quadrant,
      projectId: input.projectId,
      priority: input.priority,
      recurrence: input.recurrence,
      description: input.description,
      linkedNote: input.linkedNote,
      taskColor: input.taskColor,
      taskIcon: input.taskIcon,
      taskType: input.taskType,
      result: input.result,
      tags: input.tags,
      blockId: input.blockId,
    });
    return this.withUserMutation(() => this.index.appendTask(filePath, line));
  }

  /**
   * 更新任务字段。
   *
   * `expectedRaw` 是视图点击时手里那条任务的整行原文（用户操作时的快照）。
   * 写回冲突必须以它为准：外部 modify 可能已经把索引刷新成新内容，
   * 若退回索引当前 raw 就会把补丁写到外部刚改过的行上（B4）。
   */
  async updateTask(id: string, patch: TaskUpdatePatch, expectedRaw?: string): Promise<Task> {
    this.assertActive();
    await this.ensureWritable();
    // 读当前值只为算 completedAt，不能刷新 baseline：用户手里的原文快照
    // 是发起写回时的基准，外部 modify 刚刷进索引的新 raw 不能顶替它。
    const current = this.index.peekTask(id);
    if (!current) throw new Error('任务不存在或已被外部修改');

    const today = todayLocal(this.now());
    let status = patch.status;
    let completedAt: string | null | undefined = patch.completedAt;
    if (status === 'done' && completedAt === undefined && current.status !== 'done') {
      completedAt = today;
    }
    if (status === 'open' && completedAt === undefined && patch.status !== undefined) {
      completedAt = null;
    }

    const updated = await this.withUserMutation(() =>
      this.index.updateTask(id, {
        status,
        title: patch.title,
        dueDate: patch.dueDate,
        scheduledDate: patch.scheduledDate,
        startDate: patch.startDate,
        completedAt,
        createdAt: patch.createdAt,
        estimatedMinutes: patch.estimatedMinutes,
        quadrant: patch.quadrant,
        projectId: patch.projectId,
        priority: patch.priority,
        recurrence: patch.recurrence,
        description: patch.description,
        linkedNote: patch.linkedNote,
        taskColor: patch.taskColor,
        taskIcon: patch.taskIcon,
        taskType: patch.taskType,
        result: patch.result,
        tags: patch.tags && normalizeTags(patch.tags),
        blockId: patch.blockId,
      }, expectedRaw),
    );

    // `when done` 的完成写回：完成一条实例后当场补齐下一条。仍在既有
    // generationQueue 里串行，不是后台定时器；失败不推翻已经成功的勾选。
    if (status === 'done' && completedAt) {
      try {
        await this.generateWhenDoneNext(updated, completedAt);
      } catch (error) {
        console.error('Tend: 完成 when done 实例后生成下一次失败', error);
      }
    }
    return updated;
  }

  /** 切换完成状态；写回与撤销记录完全复用 updateTask。 */
  async toggleTask(id: string, expectedRaw?: string): Promise<Task> {
    this.assertActive();
    await this.ensureWritable();
    const current = this.index.peekTask(id);
    if (!current) throw new Error('任务不存在或已被外部修改');
    const next = current.status === 'done' ? 'open' : 'done';
    return this.updateTask(id, { status: next }, expectedRaw ?? current.raw);
  }

  /** 显式设置完成状态；写回与撤销记录完全复用 updateTask。 */
  async setTaskCompleted(id: string, completed: boolean, expectedRaw?: string): Promise<Task> {
    this.assertActive();
    await this.ensureWritable();
    const current = this.index.peekTask(id);
    if (!current) throw new Error('任务不存在或已被外部修改');
    return this.updateTask(
      id,
      { status: completed ? 'done' : 'open' },
      expectedRaw ?? current.raw,
    );
  }

  async deleteTask(id: string): Promise<void> {
    this.assertActive();
    await this.ensureWritable();
    await this.withUserMutation(() => this.index.removeTask(id));
  }

  /**
   * 批量更新任务（M6-4 批量结转用）：
   * 全部定位成功才写盘，整批共享一条撤销记录。
   */
  async updateTasks(
    updates: ReadonlyArray<{ id: string; patch: Partial<Task>; expectedRaw?: string }>,
  ): Promise<Task[]> {
    if (!updates.length) return [];
    this.assertActive();
    await this.ensureWritable();
    return this.withUserMutation(() =>
      this.index.updateTasks(updates.map((update) => this.toLinePatch(update))),
    );
  }

  /**
   * 把任务移到另一个文件（M6-2 移出收件箱用）。
   *
   * 目标文件追加 + 源文件删行，走同一次写回与同一条撤销记录；
   * 与 `updateTask` 一样带用户手里的原文快照，冲突时拒绝而不是猜一行。
   */
  async moveTask(
    id: string,
    targetPath: string,
    options?: { expectedRaw?: string; patch?: Partial<Task> },
  ): Promise<Task> {
    this.assertActive();
    await this.ensureWritable();
    const patch = options?.patch
      ? this.toLinePatch({
          id,
          patch: { scheduledDate: options.patch.scheduledDate, quadrant: options.patch.quadrant,
            projectId: options.patch.projectId, dueDate: options.patch.dueDate,
            description: options.patch.description, linkedNote: options.patch.linkedNote },
          expectedRaw: options?.expectedRaw,
        }).patch
      : undefined;
    const moved = await this.withUserMutation(() =>
      this.index.moveTask(id, targetPath, patch, options?.expectedRaw),
    );
    return moved;
  }

  /** 把 UI 侧的 `Partial<Task>` 收窄成行补丁，字段口径与 `updateTask` 完全一致。 */
  private toLinePatch(update: { id: string; patch: TaskUpdatePatch; expectedRaw?: string }): {
    id: string;
    patch: TaskLinePatch;
    expectedRaw?: string;
  } {
    const patch = update.patch;
    let status = patch.status;
    let completedAt: string | null | undefined = patch.completedAt;
    const current = this.index.peekTask(update.id);
    if (current) {
      if (status === 'done' && completedAt === undefined && current.status !== 'done') {
        completedAt = todayLocal(this.now());
      }
      if (status === 'open' && completedAt === undefined && patch.status !== undefined) {
        completedAt = null;
      }
    }
    return {
      id: update.id,
      expectedRaw: update.expectedRaw,
      patch: {
        status,
        title: patch.title,
        dueDate: patch.dueDate,
        scheduledDate: patch.scheduledDate,
        startDate: patch.startDate,
        completedAt,
        createdAt: patch.createdAt,
        estimatedMinutes: patch.estimatedMinutes,
        quadrant: patch.quadrant,
        projectId: patch.projectId,
        priority: patch.priority,
        recurrence: patch.recurrence,
        description: patch.description,
        linkedNote: patch.linkedNote,
        taskColor: patch.taskColor,
        taskIcon: patch.taskIcon,
        taskType: patch.taskType,
        result: patch.result,
        tags: patch.tags && normalizeTags(patch.tags),
        blockId: patch.blockId,
      },
    };
  }

  /** 撤销最近一次任务写回。 */
  async undoLastWrite(): Promise<boolean> {
    this.assertActive();
    await this.ensureWritable();
    if (!this.index.peekUndo()) return false;
    await this.withUserMutation(() => this.index.undo());
    return true;
  }

  /** 最近一条撤销记录（用于状态栏/命令提示）。 */
  peekUndo(): ReturnType<VaultIndex['peekUndo']> {
    return this.index.peekUndo();
  }

  // ---- Note ----

  async listNotes(): Promise<Note[]> {
    const entities = await this.store.list('note');
    this.pruneNoteCaches(entities);
    return Promise.all(entities.map((entity) => this.hydrateNote(entity)));
  }

  /**
   * 轻量便签摘要：只读 frontmatter 元数据，不触发任何便签正文读盘。
   */
  async listNoteSummaries(): Promise<NoteSummary[]> {
    const entities = await this.store.list('note');
    this.pruneNoteCaches(entities);
    return entities.map((entity) => this.noteSummaryFromEntity(entity));
  }

  /**
   * 按需批量水合指定便签 id 的正文：复用 noteCache / noteInFlight，有限并发 12。
   */
  async hydrateNotes(ids: string[]): Promise<Note[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const results: Array<Note | null> = new Array<Note | null>(uniqueIds.length).fill(null);
    let cursor = 0;
    const concurrency = Math.min(this.noteHydrateConcurrency, uniqueIds.length);
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= uniqueIds.length) return;
        const entity = await this.store.read('note', uniqueIds[index]);
        if (!entity) continue;
        results[index] = await this.hydrateNote(entity);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return results.filter((note): note is Note => note !== null);
  }

  private readonly noteHydrateConcurrency = 12;

  private pruneNoteCaches(entities: readonly StoredEntity[]): void {
    const alive = new Set(entities.map((entity) => entity.filePath));
    for (const path of [...this.noteCache.keys()]) {
      if (!alive.has(path)) this.noteCache.delete(path);
    }
    for (const path of [...this.noteInFlight.keys()]) {
      if (!alive.has(path)) this.noteInFlight.delete(path);
    }
  }

  private noteSummaryFromEntity(entity: StoredEntity): NoteSummary {
    const meta = noteFromFrontMatter(entity.frontMatter);
    return {
      id: entity.filePath,
      filePath: entity.filePath,
      date: meta.date,
      startTime: meta.startTime,
      durationMinutes: meta.durationMinutes,
      color: meta.color,
      width: meta.width,
      height: meta.height,
      starred: meta.starred,
      linkedNote: meta.linkedNote,
    };
  }

  /** 同步已加载的便签快照；列表尚未加载（或正文缓存不全）时返回 null。 */
  peekNotes(): Note[] | null {
    const entities = this.store.peekList('note');
    if (!entities) return null;
    const notes: Note[] = [];
    for (const entity of entities) {
      const cached = this.noteCache.get(entity.filePath);
      if (!cached) return null;
      notes.push(cloneNote(cached));
    }
    return notes;
  }

  async getNote(id: string): Promise<Note | null> {
    const entity = await this.store.read('note', id);
    if (!entity) return null;
    return this.hydrateNote(entity);
  }

  async createNote(input: NewNote): Promise<Note> {
    this.assertActive();
    const date = readDate(input.date) ?? todayLocal(this.now());
    const start = input.startTime || '00:00';
    const path = this.store.notePath(date, start);
    const content = input.content ?? '';
    const entity = await this.store.create(
      'note',
      path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, ''),
      {
        date,
        start,
        duration: Math.max(0, input.durationMinutes ?? 0),
        color: input.color,
        w: input.width,
        h: input.height,
        starred: input.starred,
        link: input.linkedNote,
      },
      content,
    );
    this.emit({ entity: 'note', type: 'create', id: entity.filePath });
    return this.hydrateNote(entity);
  }

  async updateNote(id: string, patch: Partial<Note>): Promise<Note> {
    this.assertActive();
    const existing = await this.store.read('note', id);
    if (!existing) throw new Error('便签不存在');
    if (patch.content !== undefined) {
      await this.writeBody(id, patch.content);
    }
    const entity = await this.store.update('note', id, (frontMatter) => {
      if (patch.date !== undefined) frontMatter.date = patch.date;
      if (patch.startTime !== undefined) frontMatter.start = patch.startTime;
      if (patch.durationMinutes !== undefined) frontMatter.duration = patch.durationMinutes;
      if (patch.color !== undefined) frontMatter.color = patch.color;
      if (patch.width !== undefined) frontMatter.w = patch.width;
      if (patch.height !== undefined) frontMatter.h = patch.height;
      if (patch.starred !== undefined) frontMatter.starred = patch.starred;
      if (patch.linkedNote !== undefined) frontMatter.link = patch.linkedNote;
    });
    this.emit({ entity: 'note', type: 'update', id });
    return this.hydrateNote(entity);
  }

  async deleteNote(id: string): Promise<void> {
    this.assertActive();
    const removed = await this.store.remove('note', id);
    if (removed) this.emit({ entity: 'note', type: 'delete', id });
  }

  private async hydrateNote(entity: StoredEntity): Promise<Note> {
    const path = entity.filePath;
    const cached = this.noteCache.get(path);
    if (cached) return cloneNote(cached);
    const existing = this.noteInFlight.get(path);
    if (existing) return existing.then(cloneNote);
    const load = (async (): Promise<Note> => {
      const content = await this.port.read(path);
      const note: Note = {
        id: path,
        filePath: path,
        ...noteFromFrontMatter(entity.frontMatter),
        // 落盘时正文末尾会补一个换行（Markdown 文件惯例），读回时去掉，
        // 保证 createNote/updateNote 的入参与返回值一致。
        content: extractBody(content).replace(/\r?\n$/, ''),
      };
      this.noteCache.set(path, note);
      return note;
    })();
    this.noteInFlight.set(path, load);
    const cleanup = (): void => {
      if (this.noteInFlight.get(path) === load) this.noteInFlight.delete(path);
    };
    void load.then(cleanup, cleanup);
    return load.then(cloneNote);
  }

  /** 只替换正文，保留 frontmatter 原样（含用户手动加的其他字段）。 */
  private async writeBody(path: string, body: string): Promise<void> {
    const content = await this.port.read(path);
    const match = /^(---\r?\n[\s\S]*?\r?\n---\r?\n?)/.exec(content);
    const prefix = match ? match[1] : renderFrontMatter({});
    const normalizedBody = body.replace(/^\n+/, '');
    const next = normalizedBody ? `${prefix}\n${normalizedBody}` : prefix;
    await this.port.write(path, next.endsWith('\n') ? next : `${next}\n`);
  }

  // ---- Project ----

  async listProjects(): Promise<Project[]> {
    const entities = await this.store.list('project');
    return entities.map((entity) => this.hydrateProject(entity));
  }

  /** 同步已加载的项目快照；未加载时返回 null。 */
  peekProjects(): Project[] | null {
    const entities = this.store.peekList('project');
    return entities ? entities.map((entity) => this.hydrateProject(entity)) : null;
  }

  async getProject(id: string): Promise<Project | null> {
    const entity = await this.store.read('project', id);
    return entity ? this.hydrateProject(entity) : null;
  }

  async createProject(input: NewProject): Promise<Project> {
    this.assertActive();
    const name = (input.name || '').trim();
    if (!name) throw new Error('项目名称不能为空');
    const slug = safeFileName(input.slug || projectSlug(name)).replace(/\s+/g, '-');
    const entity = await this.store.create('project', input.name, {
      name,
      tag: slug,
      color: input.color,
      status: input.status ?? 'active',
      start: input.startDate,
      end: input.endDate,
      goal: input.goal,
      description: input.description,
      starred: input.starred,
      reviewEvery: input.reviewEvery,
      reviewUnit: input.reviewUnit,
      nextReview: input.nextReview,
    });
    this.emit({ entity: 'project', type: 'create', id: entity.filePath });
    return this.hydrateProject(entity);
  }

  async updateProject(id: string, patch: Partial<Project>): Promise<Project> {
    this.assertActive();
    const existing = await this.store.read('project', id);
    if (!existing) throw new Error('项目不存在');
    // 改名在写回层核验重名：只改 name，slug 与文件路径都不动。
    const nextName =
      patch.name !== undefined
        ? await this.assertProjectNameAvailable(patch.name, id)
        : undefined;
    const entity = await this.store.update('project', id, (frontMatter) => {
      // 只改 name；tag（slug）创建后不变，避免任务行里的标签失效
      if (nextName !== undefined) frontMatter.name = nextName;
      if (patch.color !== undefined) frontMatter.color = patch.color;
      if (patch.status !== undefined) frontMatter.status = patch.status;
      if (patch.startDate !== undefined) frontMatter.start = patch.startDate;
      if (patch.endDate !== undefined) frontMatter.end = patch.endDate;
      if (patch.goal !== undefined) frontMatter.goal = patch.goal;
      if (patch.description !== undefined) frontMatter.description = patch.description;
      if (patch.starred !== undefined) frontMatter.starred = patch.starred;
      if (patch.reviewEvery !== undefined) frontMatter.reviewEvery = patch.reviewEvery;
      if (patch.reviewUnit !== undefined) frontMatter.reviewUnit = patch.reviewUnit;
      if (patch.nextReview !== undefined) frontMatter.nextReview = patch.nextReview;
    });
    this.emit({ entity: 'project', type: 'update', id });
    return this.hydrateProject(entity);
  }

  /**
   * 项目字段补丁（加法接口）。
   *
   * 与 `updateProject` 的区别只有一点：`null` 表示删除该 frontmatter 字段，
   * 用于排期 / 目标的「清空」。值为 `undefined` 的键保持不变。
   * 只动对应 key，其余字段（含用户手动加的）原样保留。
   */
  async patchProject(id: string, patch: ProjectFieldPatch): Promise<Project> {
    this.assertActive();
    const existing = await this.store.read('project', id);
    if (!existing) throw new Error('项目不存在');
    const nextName =
      patch.name !== undefined
        ? await this.assertProjectNameAvailable(patch.name, id)
        : undefined;
    const entity = await this.store.update('project', id, (frontMatter) => {
      if (nextName !== undefined) frontMatter.name = nextName;
      if (patch.color !== undefined) frontMatter.color = patch.color;
      if (patch.status !== undefined) frontMatter.status = patch.status;
      if (patch.startDate !== undefined) {
        if (patch.startDate === null) delete frontMatter.start;
        else frontMatter.start = patch.startDate;
      }
      if (patch.endDate !== undefined) {
        if (patch.endDate === null) delete frontMatter.end;
        else frontMatter.end = patch.endDate;
      }
      if (patch.goal !== undefined) {
        if (patch.goal === null) delete frontMatter.goal;
        else frontMatter.goal = patch.goal;
      }
      if (patch.description !== undefined) {
        if (patch.description === null) delete frontMatter.description;
        else frontMatter.description = patch.description;
      }
      if (patch.starred !== undefined) frontMatter.starred = patch.starred;
      if (patch.reviewEvery !== undefined) {
        if (patch.reviewEvery === null) delete frontMatter.reviewEvery;
        else frontMatter.reviewEvery = patch.reviewEvery;
      }
      if (patch.reviewUnit !== undefined) {
        if (patch.reviewUnit === null) delete frontMatter.reviewUnit;
        else frontMatter.reviewUnit = patch.reviewUnit;
      }
      if (patch.nextReview !== undefined) {
        if (patch.nextReview === null) delete frontMatter.nextReview;
        else frontMatter.nextReview = patch.nextReview;
      }
    });
    this.emit({ entity: 'project', type: 'update', id });
    return this.hydrateProject(entity);
  }

  async deleteProject(id: string): Promise<void> {
    this.assertActive();
    // 只把项目笔记移入回收站；任务行里的 #项目/<slug> 保持不动。
    const removed = await this.store.remove('project', id);
    if (removed) this.emit({ entity: 'project', type: 'delete', id });
  }

  /**
   * 项目显示名去重（写回层，不靠界面拦）：
   * - 首尾空白忽略，大小写不敏感；
   * - 自己当前的名字（含仅大小写 / 空白不同）不算冲突；
   * - 不改 slug，也不碰任务行。
   */
  private async assertProjectNameAvailable(
    name: string,
    currentId: string,
  ): Promise<string> {
    const trimmed = (name ?? '').trim();
    if (!trimmed) throw new Error('项目名称不能为空');
    const needle = trimmed.toLowerCase();
    const projects = await this.store.list('project');
    for (const entity of projects) {
      if (entity.filePath === currentId) continue;
      const existing = (readString(entity.frontMatter.name) ?? entity.name).trim();
      if (existing.toLowerCase() === needle) {
        throw new Error(`已有同名项目「${existing}」，请换一个名称`);
      }
    }
    return trimmed;
  }

  private hydrateProject(entity: StoredEntity): Project {
    return {
      id: entity.filePath,
      filePath: entity.filePath,
      ...projectFromFrontMatter(entity.frontMatter, entity.name),
    };
  }

  // ---- RecurrenceRule ----

  async listRecurrenceRules(): Promise<RecurrenceRule[]> {
    const entities = await this.store.list('recurrence');
    const alive = new Set(entities.map((entity) => entity.filePath));
    for (const path of [...this.ruleCache.keys()]) {
      if (!alive.has(path)) this.ruleCache.delete(path);
    }
    return Promise.all(entities.map((entity) => this.hydrateRuleCached(entity)));
  }

  /** 同步已加载的循环规则快照；未加载（或备注缓存不全）时返回 null。 */
  peekRecurrenceRules(): RecurrenceRule[] | null {
    const entities = this.store.peekList('recurrence');
    if (!entities) return null;
    const rules: RecurrenceRule[] = [];
    for (const entity of entities) {
      const cached = this.ruleCache.get(entity.filePath);
      if (!cached) return null;
      rules.push(cloneRecurrenceRule(cached));
    }
    return rules;
  }

  async getRecurrenceRule(id: string): Promise<RecurrenceRule | null> {
    const entity = await this.store.read('recurrence', id);
    if (!entity) return null;
    return this.hydrateRuleCached(entity);
  }

  private async hydrateRuleCached(entity: StoredEntity): Promise<RecurrenceRule> {
    const path = entity.filePath;
    const cached = this.ruleCache.get(path);
    if (cached) return cloneRecurrenceRule(cached);
    const generation = this.ruleCacheGenerations.get(path) ?? 0;
    const rule = this.hydrateRecurrence(entity, await this.readRuleNote(entity));
    if ((this.ruleCacheGenerations.get(path) ?? 0) === generation) {
      this.ruleCache.set(path, rule);
    }
    return cloneRecurrenceRule(rule);
  }

  /**
   * 规则备注：只读地取规则笔记正文（去掉 frontmatter）。
   * 正文为空、或与标题重复时视为「没有备注」，不额外造字段。
   */
  private async readRuleNote(entity: StoredEntity): Promise<string | undefined> {
    const title = readString(entity.frontMatter.title) ?? entity.name;
    try {
      const content = await this.port.read(entity.filePath);
      const body = extractBody(content).trim();
      if (!body || body === title.trim()) return undefined;
      return body;
    } catch {
      return undefined;
    }
  }

  async createRecurrenceRule(input: NewRecurrenceRule): Promise<RecurrenceRule> {
    this.assertActive();
    const title = (input.title || '').trim();
    if (!title) throw new Error('循环规则标题不能为空');
    const expression = (input.expression || '').trim();
    if (!expression) throw new Error('循环规则表达式不能为空');
    const anchor = input.startDate ?? input.nextRun ?? todayLocal(this.now());
    if (!parseRecurrenceExpression(expression, anchor)) {
      throw new Error(`无法解析循环规则：${expression}`);
    }
    const startDate = input.startDate ?? todayLocal(this.now());
    const endDate = readDate(input.endDate);
    if (input.endDate && !endDate) throw new Error('结束日期格式应为 YYYY-MM-DD');
    if (endDate && endDate < startDate) throw new Error('结束日期不能早于开始日期');
    const nextDue = readDate(input.nextRun) ?? startDate;
    const entity = await this.store.create('recurrence', title, {
      title,
      rule: expression,
      project: input.projectId,
      quadrant: input.quadrant,
      estimate: input.estimatedMinutes,
      nextDue,
      lastGenerated: input.lastGenerated,
      targetFile: input.targetFile,
      status: input.status ?? 'active',
      task: input.taskId || undefined,
      start: startDate,
      end: endDate,
    });
    this.emit({ entity: 'recurrence', type: 'create', id: entity.filePath });
    return this.hydrateRuleCached(entity);
  }

  async updateRecurrenceRule(id: string, patch: Partial<RecurrenceRule>): Promise<RecurrenceRule> {
    this.assertActive();
    const existing = await this.store.read('recurrence', id);
    if (!existing) throw new Error('循环规则不存在');
    if (patch.endDate !== undefined) {
      const end = (patch.endDate ?? '').trim();
      if (end) {
        if (!parseDate(end)) throw new Error('结束日期格式应为 YYYY-MM-DD');
        const start =
          readDate(existing.frontMatter.start) ?? readDate(existing.frontMatter.nextDue);
        if (start && end < start) throw new Error('结束日期不能早于开始日期');
      }
    }
    if (patch.expression !== undefined) {
      const anchor = readDate(patch.startDate) ?? readString(existing.frontMatter.start) ??
        readDate(existing.frontMatter.nextDue) ?? todayLocal(this.now());
      if (!parseRecurrenceExpression(patch.expression, anchor)) {
        throw new Error(`无法解析循环规则：${patch.expression}`);
      }
    }
    const entity = await this.store.update('recurrence', id, (frontMatter) => {
      if (patch.title !== undefined) frontMatter.title = patch.title;
      if (patch.expression !== undefined) frontMatter.rule = patch.expression;
      if (patch.projectId !== undefined) frontMatter.project = patch.projectId;
      if (patch.quadrant !== undefined) frontMatter.quadrant = patch.quadrant;
      if (patch.estimatedMinutes !== undefined) frontMatter.estimate = patch.estimatedMinutes;
      if (patch.targetFile !== undefined) frontMatter.targetFile = patch.targetFile;
      if (patch.lastGenerated !== undefined) frontMatter.lastGenerated = patch.lastGenerated;
      if (patch.status !== undefined) frontMatter.status = patch.status;
      if (patch.nextRun !== undefined) frontMatter.nextDue = patch.nextRun;
      if (patch.startDate !== undefined) frontMatter.start = patch.startDate;
      if (patch.endDate !== undefined) frontMatter.end = (patch.endDate ?? '').trim() || undefined;
      if (patch.taskId !== undefined) frontMatter.task = patch.taskId;
    });
    this.emit({ entity: 'recurrence', type: 'update', id });
    return this.hydrateRuleCached(entity);
  }

  async deleteRecurrenceRule(id: string): Promise<void> {
    this.assertActive();
    // 只删规则笔记；已经生成的实例任务行保留。
    const removed = await this.store.remove('recurrence', id);
    if (removed) this.emit({ entity: 'recurrence', type: 'delete', id });
  }

  private hydrateRecurrence(entity: StoredEntity, note?: string): RecurrenceRule {
    const fields = recurrenceFromFrontMatter(entity.frontMatter);
    const taskId = readString(entity.frontMatter.task) ?? entity.filePath;
    return {
      id: entity.filePath,
      taskId,
      ...fields,
      title: readString(entity.frontMatter.title) ?? entity.name,
      note,
    };
  }

  // ---- Goal ----

  async listGoals(): Promise<Goal[]> {
    const entities = await this.store.list('goal');
    return entities.map((entity) => this.hydrateGoal(entity));
  }

  /** 同步已加载的目标快照；未加载时返回 null。 */
  peekGoals(): Goal[] | null {
    const entities = this.store.peekList('goal');
    return entities ? entities.map((entity) => this.hydrateGoal(entity)) : null;
  }

  async getGoal(id: string): Promise<Goal | null> {
    const entity = await this.store.read('goal', id);
    return entity ? this.hydrateGoal(entity) : null;
  }

  async createGoal(input: NewGoal): Promise<Goal> {
    this.assertActive();
    const title = (input.title || '').trim();
    if (!title) throw new Error('目标标题不能为空');
    const entity = await this.store.create('goal', title, {
      title,
      project: input.projectId,
      parent: input.parentId,
      level: input.level ?? 'milestone',
      progress: clampProgress(input.progress ?? 0),
      status: input.status ?? 'open',
      due: input.targetDate,
      order: input.order,
    });
    this.emit({ entity: 'goal', type: 'create', id: entity.filePath });
    return this.hydrateGoal(entity);
  }

  async updateGoal(id: string, patch: Partial<Goal>): Promise<Goal> {
    this.assertActive();
    const existing = await this.store.read('goal', id);
    if (!existing) throw new Error('目标不存在');
    const entity = await this.store.update('goal', id, (frontMatter) => {
      if (patch.title !== undefined) frontMatter.title = patch.title;
      if (patch.projectId !== undefined) frontMatter.project = patch.projectId;
      if (patch.parentId !== undefined) frontMatter.parent = patch.parentId;
      if (patch.level !== undefined) frontMatter.level = patch.level;
      if (patch.progress !== undefined) frontMatter.progress = clampProgress(patch.progress);
      if (patch.status !== undefined) frontMatter.status = patch.status;
      if (patch.targetDate !== undefined) frontMatter.due = patch.targetDate;
      if (patch.order !== undefined) frontMatter.order = patch.order;
    });
    this.emit({ entity: 'goal', type: 'update', id });
    return this.hydrateGoal(entity);
  }

  /**
   * 目标字段补丁：`null` 清空对应 frontmatter 字段（父目标 / 目标日期），
   * 缺省保持不变。与 `patchProject` 同一套语义。
   */
  async patchGoal(id: string, patch: GoalFieldPatch): Promise<Goal> {
    this.assertActive();
    const existing = await this.store.read('goal', id);
    if (!existing) throw new Error('目标不存在');
    const entity = await this.store.update('goal', id, (frontMatter) => {
      if (patch.title !== undefined) frontMatter.title = patch.title;
      if (patch.level !== undefined) frontMatter.level = patch.level;
      if (patch.progress !== undefined) frontMatter.progress = clampProgress(patch.progress);
      if (patch.status !== undefined) frontMatter.status = patch.status;
      if (patch.order !== undefined) frontMatter.order = patch.order;
      if (patch.projectId !== undefined) {
        if (patch.projectId === null) delete frontMatter.project;
        else frontMatter.project = patch.projectId;
      }
      if (patch.parentId !== undefined) {
        if (patch.parentId === null) delete frontMatter.parent;
        else frontMatter.parent = patch.parentId;
      }
      if (patch.targetDate !== undefined) {
        if (patch.targetDate === null) delete frontMatter.due;
        else frontMatter.due = patch.targetDate;
      }
    });
    this.emit({ entity: 'goal', type: 'update', id });
    return this.hydrateGoal(entity);
  }

  async deleteGoal(id: string): Promise<void> {
    this.assertActive();
    const removed = await this.store.remove('goal', id);
    if (removed) this.emit({ entity: 'goal', type: 'delete', id });
  }

  private hydrateGoal(entity: StoredEntity): Goal {
    return {
      id: entity.filePath,
      ...goalFromFrontMatter(entity.frontMatter),
    };
  }

  // ---- 循环实例生成 ----

  /**
   * 按规则生成到今天为止的实例任务行（幂等：同规则同日期只生成一次）。
   *
   * 规则字段 → 实例行：title / project / quadrant / estimate / rule。
   * 默认写到 `<Tend>/循环/实例.md` 末尾；规则 frontmatter 的 `targetFile` 可覆盖。
   * 生成完成后把 `nextDue` / `lastGenerated` 写回规则笔记。
   */
  async generateRecurrenceInstances(today = todayLocal(this.now())): Promise<RecurrenceGenerationResult> {
    this.assertActive();
    const run = this.generationQueue.then(() => {
      this.assertActive();
      return this.runGeneration(today);
    });
    this.generationQueue = run.catch(() => undefined);
    return run;
  }

  private async runGeneration(today: string): Promise<RecurrenceGenerationResult> {
    await this.ensureWritable();
    const rules = await this.store.list('recurrence');
    const result: RecurrenceGenerationResult = { generated: 0, rules: 0, files: [] };
    for (const entity of rules) {
      const frontMatter = entity.frontMatter;
      if (!isEntityKind(frontMatter, 'recurrence')) continue;
      if ((readString(frontMatter.status) ?? 'active') !== 'active') continue;
      const expression = readString(frontMatter.rule);
      if (!expression) continue;
      const start = readDate(frontMatter.start) ?? readDate(frontMatter.nextDue) ?? today;
      const from = readDate(frontMatter.nextDue) ?? start;
      const spec = parseRecurrenceExpression(expression, start);
      if (!spec) continue;
      result.rules++;

      const targetRelative = readString(frontMatter.targetFile) ?? DEFAULT_INSTANCE_FILE;
      const targetPath = this.resolveTargetFile(targetRelative);
      const template: RecurrenceTemplate = {
        id: entity.filePath,
        title: readString(frontMatter.title) ?? entity.name,
        projectId: readString(frontMatter.project),
        quadrant: readString(frontMatter.quadrant),
        estimatedMinutes: readNumber(frontMatter.estimate),
        expression,
        startDate: start,
        endDate: readDate(frontMatter.end),
      };
      const existing = this.port.exists(targetPath) ? await this.port.read(targetPath) : '';
      const lines = existing ? existing.split(/\r?\n/) : [];
      const plan = planRecurrenceInstances(template, lines, from, today);
      if (!plan.appendLines.length) {
        if (plan.nextDue !== from) {
          await this.store.update('recurrence', entity.filePath, (fm) => {
            fm.nextDue = plan.nextDue;
            fm.updated = isoTimestamp(this.now());
          });
          this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
        }
        continue;
      }

      if (!this.port.exists(targetPath)) {
        await this.port.ensureFolder(parentOfPath(targetPath));
        await this.port.write(targetPath, '# 循环实例\n\n');
      }
      await this.port.append(targetPath, plan.appendLines.join('\n') + '\n');
      await this.store.update('recurrence', entity.filePath, (fm) => {
        fm.nextDue = plan.nextDue;
        fm.lastGenerated = plan.lastGenerated;
        fm.generatedCount = (readNumber(fm.generatedCount) ?? 0) + plan.occurrences.length;
        fm.updated = isoTimestamp(this.now());
      });
      result.generated += plan.occurrences.length;
      if (!result.files.includes(targetPath)) result.files.push(targetPath);
      this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
      await this.index.reindexFile(targetPath);
    }
    return result;
  }

  /** 在既有 generationQueue 里完成 when done 的下一次生成（完成写回的一部分）。 */
  private async generateWhenDoneNext(task: Task, completedDate: string): Promise<void> {
    const expression = (task.recurrence ?? '').trim();
    if (!expression || !parseDate(completedDate)) return;
    const spec = parseRecurrenceExpression(expression, completedDate);
    if (!spec?.whenDone) return;

    const run = this.generationQueue.then(async () => {
      this.assertActive();
      const entity = await this.findRuleForInstance(task);
      if (!entity) return;
      const frontMatter = entity.frontMatter;
      if ((readString(frontMatter.status) ?? 'active') !== 'active') return;
      const ruleExpression = readString(frontMatter.rule);
      if (!ruleExpression) return;
      const start = readDate(frontMatter.start) ?? readDate(frontMatter.nextDue) ?? completedDate;
      const from = readDate(frontMatter.nextDue) ?? start;
      const targetRelative = readString(frontMatter.targetFile) ?? DEFAULT_INSTANCE_FILE;
      const targetPath = this.resolveTargetFile(targetRelative);
      const template: RecurrenceTemplate = {
        id: entity.filePath,
        title: readString(frontMatter.title) ?? entity.name,
        projectId: readString(frontMatter.project),
        quadrant: readString(frontMatter.quadrant),
        estimatedMinutes: readNumber(frontMatter.estimate),
        expression: ruleExpression,
        startDate: start,
        endDate: readDate(frontMatter.end),
      };
      const existing = this.port.exists(targetPath) ? await this.port.read(targetPath) : '';
      const lines = existing ? existing.split(/\r?\n/) : [];
      const plan = planRecurrenceInstances(template, lines, from, completedDate);
      if (!plan.appendLines.length) {
        if (plan.nextDue !== from) {
          await this.store.update('recurrence', entity.filePath, (fm) => {
            fm.nextDue = plan.nextDue;
            fm.updated = isoTimestamp(this.now());
          });
          this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
        }
        return;
      }

      if (!this.port.exists(targetPath)) {
        await this.port.ensureFolder(parentOfPath(targetPath));
        await this.port.write(targetPath, '# 循环实例\n\n');
      }
      await this.port.append(targetPath, plan.appendLines.join('\n') + '\n');
      await this.store.update('recurrence', entity.filePath, (fm) => {
        fm.nextDue = plan.nextDue;
        fm.lastGenerated = plan.lastGenerated;
        fm.generatedCount = (readNumber(fm.generatedCount) ?? 0) + plan.occurrences.length;
        fm.updated = isoTimestamp(this.now());
      });
      this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
      await this.index.reindexFile(targetPath);
    });
    this.generationQueue = run.catch(() => undefined);
    await run;
  }

  /** 完成一条实例时，按表达式 + 标题找到它所属的规则（块引用会丢中文，不能单独用）。 */
  private async findRuleForInstance(task: Task): Promise<StoredEntity | null> {
    const expression = (task.recurrence ?? '').trim();
    if (!expression) return null;
    const title = task.title.trim();
    const rules = await this.store.list('recurrence');
    const matches = rules.filter(
      (entity) => (readString(entity.frontMatter.rule) ?? '').trim() === expression,
    );
    if (!matches.length) return null;
    return (
      matches.find(
        (entity) => (readString(entity.frontMatter.title) ?? entity.name).trim() === title,
      ) ?? (matches.length === 1 ? matches[0] : null)
    );
  }

  /**
   * 跳过本次：规则继续，不暂停也不删除。
   *
   * 有未完成实例行时只删这一行；没有时只推进 nextDue。下一次按被跳过的日期
   * 重新锚定后算一档，`when done` 也不把跳过当成完成。
   */
  async skipRecurrenceOccurrence(
    id: string,
    today = todayLocal(this.now()),
  ): Promise<RecurrenceSkipResult> {
    this.assertActive();
    await this.ensureWritable();
    const entity = await this.store.read('recurrence', id);
    if (!entity) throw new Error('循环规则不存在');
    const frontMatter = entity.frontMatter;
    if ((readString(frontMatter.status) ?? 'active') !== 'active') {
      throw new Error('已暂停的规则不能跳过本次');
    }
    const expression = readString(frontMatter.rule);
    if (!expression) throw new Error('循环规则表达式为空');
    const start = readDate(frontMatter.start) ?? readDate(frontMatter.nextDue) ?? today;
    const skippedDate = readDate(frontMatter.nextDue) ?? start;
    if (!parseDate(skippedDate)) throw new Error('规则的下次执行日无效');
    const end = readDate(frontMatter.end);
    if (end && skippedDate > end) throw new Error('规则已结束，没有可跳过的本次');

    const baseSpec: RecurrenceSpec | null = parseRecurrenceExpression(expression, start);
    if (!baseSpec) throw new Error(`无法解析循环规则：${expression}`);
    // 从被跳过的那次日期重新锚定：默认星期 / 月日跟着这次走，跳过不当成完成。
    const anchoredSpec = parseRecurrenceExpression(expression, skippedDate) ?? baseSpec;
    const next = nextOccurrence(anchoredSpec, skippedDate, false);
    if (!next) throw new Error('无法计算跳过后的下一次');

    const title = readString(frontMatter.title) ?? entity.name;
    const targetRelative = readString(frontMatter.targetFile) ?? DEFAULT_INSTANCE_FILE;
    const targetPath = this.resolveTargetFile(targetRelative);
    const original = this.port.exists(targetPath) ? await this.port.read(targetPath) : '';
    const removal = original
      ? removeOpenInstanceLine(original, entity.filePath, skippedDate, expression, title)
      : { content: original, removed: false };

    try {
      if (removal.removed) {
        await this.port.write(targetPath, removal.content);
      }
      await this.store.update('recurrence', entity.filePath, (fm) => {
        fm.nextDue = next;
        fm.updated = isoTimestamp(this.now());
      });
    } catch (error) {
      if (removal.removed) {
        try {
          await this.port.write(targetPath, original);
        } catch {
          // 回滚失败时保留底层错误，至少让调用方知道这次写回没有完成。
        }
      }
      throw error;
    }

    this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
    if (removal.removed) await this.index.reindexFile(targetPath);
    const ended = Boolean(end && next > end);
    return {
      skippedDate,
      nextDate: ended ? null : next,
      ended,
      removed: removal.removed,
    };
  }

  /**
   * 只开关「下次按完成日计算」：用 applyWhenDone 改 `rule` 字段，
   * 不改频率和开始日期。未完成实例行的 `🔁` 一并同步；已完成实例不动。
   */
  async setRecurrenceWhenDone(id: string, whenDone: boolean): Promise<RecurrenceRule> {
    this.assertActive();
    await this.ensureWritable();
    const entity = await this.store.read('recurrence', id);
    if (!entity) throw new Error('循环规则不存在');
    const current = readString(entity.frontMatter.rule);
    if (!current) throw new Error('循环规则表达式为空');
    const next = applyWhenDone(current, whenDone);
    if (next === current) {
      return this.hydrateRuleCached(entity);
    }
    const start =
      readDate(entity.frontMatter.start) ??
      readDate(entity.frontMatter.nextDue) ??
      todayLocal(this.now());
    if (!parseRecurrenceExpression(next, start)) {
      throw new Error(`无法解析循环规则：${next}`);
    }

    const title = readString(entity.frontMatter.title) ?? entity.name;
    const targetRelative = readString(entity.frontMatter.targetFile) ?? DEFAULT_INSTANCE_FILE;
    const targetPath = this.resolveTargetFile(targetRelative);
    const original = this.port.exists(targetPath) ? await this.port.read(targetPath) : '';
    const sync = original
      ? syncOpenInstanceExpression(original, entity.filePath, current, next, title)
      : { content: original, updated: 0 };

    try {
      if (sync.updated) {
        await this.port.write(targetPath, sync.content);
      }
      await this.store.update('recurrence', entity.filePath, (fm) => {
        fm.rule = next;
        fm.updated = isoTimestamp(this.now());
      });
    } catch (error) {
      if (sync.updated) {
        try {
          await this.port.write(targetPath, original);
        } catch {
          // 回滚失败时保留底层错误，至少让调用方知道这次写回没有完成。
        }
      }
      throw error;
    }

    this.emit({ entity: 'recurrence', type: 'update', id: entity.filePath });
    if (sync.updated) await this.index.reindexFile(targetPath);
    const updated = await this.store.read('recurrence', entity.filePath);
    if (!updated) throw new Error('循环规则不存在');
    return this.hydrateRuleCached(updated);
  }

  /** 把规则里的 targetFile 解析成 vault 相对路径。 */
  resolveTargetFile(target: string): string {
    const cleaned = normalizePath(target);
    if (!cleaned) return normalizePath(`${this.rootFolder}/${DEFAULT_INSTANCE_FILE}`);
    if (this.port.exists(cleaned)) return cleaned;
    if (cleaned.startsWith(`${this.rootFolder}/`)) return cleaned;
    return normalizePath(`${this.rootFolder}/${cleaned}`);
  }

  // ---- 诊断 ----

  /** 数据快照，供设置页显示只读统计（第 1 阶段不渲染到视图）。 */
  async describeStorage(): Promise<{
    rootFolder: string;
    taskCount: number;
    projectCount: number;
    goalCount: number;
    noteCount: number;
    recurrenceCount: number;
    undoSize: number;
  }> {
    await this.ensureReady();
    const [projects, goals, notes, rules] = await Promise.all([
      this.store.list('project'),
      this.store.list('goal'),
      this.store.list('note'),
      this.store.list('recurrence'),
    ]);
    return {
      rootFolder: this.rootFolder,
      taskCount: this.index.list().length,
      projectCount: projects.length,
      goalCount: goals.length,
      noteCount: notes.length,
      recurrenceCount: rules.length,
      undoSize: this.index.undoSize,
    };
  }
}

function cloneNote(note: Note): Note {
  return { ...note };
}

function cloneRecurrenceRule(rule: RecurrenceRule): RecurrenceRule {
  return {
    ...rule,
    ...(rule.weekdays ? { weekdays: [...rule.weekdays] } : {}),
  };
}

function parentOfPath(path: string): string {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf('/');
  return index < 0 ? '' : normalized.slice(0, index);
}

/** 去掉 frontmatter，返回正文。 */
export function extractBody(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
  if (!match) return content;
  return content.slice(match[0].length).replace(/^\n+/, '');
}

/** 去掉 slug 中的空白，供外部调用。 */
export function normalizeSlug(value: string): string {
  return projectSlug(value);
}

/** 实体分类的只读导出，避免调用方拼字符串。 */
export const ENTITY_KINDS: readonly EntityKind[] = ['project', 'goal', 'note', 'recurrence'];
