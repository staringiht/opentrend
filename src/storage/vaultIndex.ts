import { cancelTimer, scheduleTimer, type TimerHandle } from './yieldToMain';
/**
 * 任务索引 + 安全写回。
 *
 * 索引来源：metadataCache 的 `listItems`（`task !== undefined` 即任务行）+ `vault.cachedRead`。
 * metadataCache 只给行号，行内容必须回读文件；两者一起构成「文件路径 + 行号 + 行原文」。
 *
 * 写回匹配（PRD §5.5）：
 *   1) 唯一块引用 `^id` 精确锚定 —— 行号漂移后的可靠路径；
 *   2) 否则按用户操作时的原文做全文唯一匹配 —— 命中 >1 处视为歧义，拒绝写入；
 *      即使行号与原文仍对得上，只要文件里还有另一条一模一样的任务行，也必须拒绝。
 *   3) 原文已不在文件里 —— 行号处的内容变了判 `content-changed`，否则 `line-moved`。
 * 任何一步对不上就抛 `TaskConflictError`，调用方展示冲突提示，绝不「猜一行写下去」。
 *
 * 撤销栈：每次写回前把「路径 + 原行 + 新行 + 行号」压栈，最多 20 条，供命令回滚。
 */
import type { CachedMetadata } from 'obsidian';
import type { Task } from '../model/types';
import {
  applyTaskPatch,
  isTaskLine,
  parseTaskLine,
  type ParsedTaskLine,
  type TaskLinePatch,
} from './taskLine';
import { StorageDisposedError } from './lifecycle';
import { scanTaskLines } from './scan';
import type { VaultFileInfo, VaultPort, VaultUnsubscribe } from './vaultPort';
import { isMarkdownPath, normalizePath as normalizeVaultPath } from './vaultPort';
import { isPathInScanScope, normalizeScanRules } from './scanScope';
import type { IndexCacheData, IndexCacheFileEntry } from './indexCache';
import { todayLocal } from './date';
import { createTimeSlicer } from './yieldToMain';

/** 冲突原因。 */
export type TaskConflictReason =
  /** 文件没了。 */
  | 'file-missing'
  /** 行号与原文都对不上，且全文搜索也找不到原行。 */
  | 'line-moved'
  /** 原行在文件里出现多次，无法判断该改哪一条。 */
  | 'ambiguous'
  /** 行内容被外部改动，与索引不一致。 */
  | 'content-changed';

/** 写回冲突。 */
export class TaskConflictError extends Error {
  readonly reason: TaskConflictReason;
  readonly taskId: string;
  readonly filePath: string;

  constructor(reason: TaskConflictReason, taskId: string, filePath: string, message?: string) {
    super(message ?? conflictMessage(reason));
    this.name = 'TaskConflictError';
    this.reason = reason;
    this.taskId = taskId;
    this.filePath = filePath;
  }
}

function conflictMessage(reason: TaskConflictReason): string {
  switch (reason) {
    case 'file-missing':
      return '任务所在文件已不存在';
    case 'line-moved':
      return '任务行已被移动或删除';
    case 'ambiguous':
      return '该任务行不唯一，请手动修改';
    case 'content-changed':
      return '任务行已被外部修改';
  }
}

/**
 * 撤销条目里的一步写回。
 *
 * 批量结转（M6-4）与移出收件箱（M6-2）都不是「改一行」：前者一次改多条、
 * 后者跨两个文件。撤销必须把整批一起还原，否则用户点一次撤销只回退最后一条。
 */
export interface UndoStep {
  filePath: string;
  /** 写回前该行在文件里的 0-based 行号。 */
  line: number;
  /** 写回前的整行。 */
  before: string;
  /** 写回后的整行。 */
  after: string;
}

/** 撤销栈条目。 */
export interface UndoEntry {
  taskId: string;
  filePath: string;
  line: number;
  /** 写回前的整行。 */
  before: string;
  /** 写回后的整行。 */
  after: string;
  at: number;
  /** 批量写回：非空时按 `steps` 整批撤销，忽略上面的单行字段。 */
  steps?: UndoStep[];
  /**
   * 移出收件箱：目标文件里新增了 `after` 这一行，源文件 `from` 少了 `raw`。
   * 撤销时删目标行、把 `raw` 放回源文件；只删目标行会让任务凭空消失。
   *
   * `fromLine` 是这一行原来在源文件里的 0-based 行号，`nextRaw` 是当时紧跟在它后面
   * 的那一行（没有则 `null`）。撤销时若这两个线索仍对得上，就把行插回原位，
   * 而不是一律追加到文件末尾——收件箱是按顺序读的，位置变了用户会以为串行。
   */
  move?: { from: string; raw: string; fromLine?: number; nextRaw?: string | null };
}

/** 索引变更事件。 */
export interface TaskIndexChange {
  type: 'create' | 'update' | 'delete';
  taskId: string;
  /** 批量合并时的原始变更（单条变更时不带）。 */
  changes?: TaskIndexChange[];
}

export interface VaultIndexOptions {
  port: VaultPort;
  /** Tend 根目录（相对 vault），用于判断哪些文件是实体笔记。 */
  rootFolder: string;
  /** 索引变化回调。 */
  onChange?: (change: TaskIndexChange) => void;
  /** 时钟，测试可注入。 */
  now?: () => Date;
  /** 撤销栈上限。 */
  undoLimit?: number;
  /**
   * 一轮建索引 / 单个文件重索引结束后回调。
   *
   * 调用方据此唤醒 `whenTaskScanSettled()`：只有文件真的变得可读、或宿主补发了
   * create / metadata 事件时，才重新枚举完整清单，而不是定时轮询。
   */
  onScanProgress?: () => void;
  /**
   * 兼容保留：索引不再用「是否 resolved」决定是否采信空 `listItems`。
   *
   * 空缓存可能只是这个文件还没解析（官方宿主第一次 `resolved` 后也会如此），
   * 一律回退内容扫描；非空行号表才直接采信。
   */
  metadataSettled?: () => boolean;
  /** 扫描包含路径；空数组表示全库。 */
  scanInclude?: readonly string[];
  /** 扫描排除路径；始终从结果里去掉。 */
  scanExclude?: readonly string[];
  /** 温缓存内容变脏（增量更新 / 完整扫描结束）时通知仓储落盘。 */
  onCacheDirty?: () => void;
  /** 冷启动优先索引的路径（活动视图当日笔记 / 当前文件等）。 */
  priorityPaths?: readonly string[];
  /** 冷启动优先批次完成、已有只读展示快照时通知（scanComplete 仍为 false）。 */
  onEarlySnapshot?: () => void;
  /** 事件合批窗口（默认 160ms）与最大等待（默认 500ms），测试可注入。 */
  eventDebounceMs?: number;
  eventMaxWaitMs?: number;
}

/** 单次扫描的轻量计数。 */
export interface VaultIndexScanStats {
  parsedFiles: number;
  reusedFiles: number;
  failedFiles: number;
  cacheHitFiles: number;
  droppedOutOfScopeEvents: number;
}

/** 根据解析结果生成稳定的任务 id。 */
export function taskIdFor(path: string, line: number, parsed: ParsedTaskLine): string {
  if (parsed.blockId?.id) return `${path}#^${parsed.blockId.id}`;
  return `${path}#L${line + 1}`;
}

/** 把解析结果映射为 Task。 */
export function toTask(path: string, line: number, parsed: ParsedTaskLine, mtime = 0): Task {
  const fields = parsed.fields;
  return {
    id: taskIdFor(path, line, parsed),
    filePath: path,
    raw: parsed.raw,
    line,
    title: fields.title,
    status: fields.status,
    blockId: fields.blockId,
    estimatedMinutes: fields.estimatedMinutes,
    quadrant: fields.quadrant,
    dueDate: fields.dueDate,
    scheduledDate: fields.scheduledDate,
    completedAt: fields.completedAt,
    projectId: fields.projectId,
    priority: fields.priority,
    recurrence: fields.recurrence,
    description: fields.description,
    linkedNote: fields.linkedNote,
    taskColor: fields.taskColor,
    taskIcon: fields.taskIcon,
    taskType: fields.taskType,
    result: fields.result,
    tags: fields.tags,
    createdAt: fields.createdAt,
    updatedAt: mtime ? new Date(mtime).toISOString() : undefined,
  };
}

/** 行号 → 该行在文件中的字符区间（不含换行符）。 */
export function lineRangeAt(content: string, line: number): { start: number; end: number } | null {
  if (line < 0) return null;
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = content.indexOf('\n', start);
    if (next < 0) return null;
    start = next + 1;
  }
  let end = content.indexOf('\n', start);
  if (end < 0) end = content.length;
  if (end > start && content[end - 1] === '\r') end -= 1;
  return { start, end };
}

/** 取某一行（不含换行）。 */
export function lineAt(content: string, line: number): string | null {
  const range = lineRangeAt(content, line);
  if (!range) return null;
  return content.slice(range.start, range.end);
}

/**
 * 一次拆行，供「按行号批量取行」使用（不含行尾 `\r`）。
 *
 * `lineAt` 每次都从头找换行，对 N 条任务就是 O(N × 行数)。索引一个文件时
 * 任务行号本来就是升序的，拆一次数组直接下标取，O(行数 + 任务数)。
 */
export function splitContentLines(content: string): string[] {
  return content.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** 统计文件行数（最后一行没有换行也算）。 */
export function countLines(content: string): number {
  if (!content) return 0;
  let count = 1;
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') count++;
  return count;
}

/** 用新行替换指定行，保留其余字节与换行风格。 */
export function replaceLine(content: string, line: number, nextLine: string): string {
  const range = lineRangeAt(content, line);
  if (!range) return content;
  return content.slice(0, range.start) + nextLine + content.slice(range.end);
}

/** 删除指定行（连同换行符），保留其余字节。 */
export function removeLine(content: string, line: number): string {
  const range = lineRangeAt(content, line);
  if (!range) return content;
  let end = range.end;
  if (content[end] === '\r' && content[end + 1] === '\n') end += 2;
  else if (content[end] === '\n') end += 1;
  return content.slice(0, range.start) + content.slice(end);
}

/**
 * 在第 `line` 行之前插入一行（0-based），保留其余字节与换行风格。
 *
 * 越界或空文件时退化为追加：调用方（撤销搬行）已经有「位置对不上就追加」的兜底，
 * 这里只保证不吞掉任何字节。
 */
export function insertLine(content: string, line: number, raw: string): string {
  if (!content) return `${raw}\n`;
  if (line <= 0) {
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    return `${raw}${eol}${content}`;
  }
  const range = lineRangeAt(content, line);
  if (!range) return appendLine(content, raw);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  return content.slice(0, range.start) + raw + eol + content.slice(range.start);
}

/** 在文件末尾追加一行（保留原有缩进与结尾换行风格）。 */
export function appendLine(content: string, line: string): string {
  if (!content) return `${line}\n`;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  if (content.endsWith('\n')) return `${content}${line}${eol}`;
  return `${content}${eol}${line}${eol}`;
}

/** 从 metadataCache 中取任务行号；缓存不可用时返回 null。 */
function taskLinesFromMetadata(metadata: CachedMetadata | null): number[] | null {
  if (!metadata || !metadata.listItems) return null;
  const lines: number[] = [];
  for (const item of metadata.listItems) {
    if (item.task === undefined) continue;
    const line = item.position?.start?.line;
    if (typeof line === 'number') lines.push(line);
  }
  return lines;
}

/**
 * 扫描全文找任务行号（metadataCache 不可用时的兜底）。
 *
 * 必须跳过 frontmatter 与围栏代码块：示例代码里常写着 `- [ ] ...`，
 * 把它当真任务会让写回改到代码块里，破坏用户笔记。
 */
function taskLinesFromContent(content: string): number[] {
  return scanTaskLines(content).map((item) => item.line);
}

/** 每轮全量建索引时最多同时读取 / 解析的文件数（8–16 之间）。 */
const BUILD_CONCURRENCY = 12;

export interface FileSignature {
  mtime: number;
  size: number;
}

interface FileMeta extends FileSignature {
  path: string;
}

function normalizeSize(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export class VaultIndex {
  private readonly port: VaultPort;
  private readonly onChange?: (change: TaskIndexChange) => void;
  private readonly now: () => Date;
  private readonly undoLimit: number;
  private readonly onScanProgress?: () => void;
  private readonly onCacheDirty?: () => void;
  private readonly onEarlySnapshot?: () => void;
  private readonly eventDebounceMs: number;
  private readonly eventMaxWaitMs: number;
  private scanInclude: string[];
  private scanExclude: string[];
  private priorityPaths: string[];

  rootFolder: string;

  private tasks = new Map<string, Task>();
  private idsByPath = new Map<string, Set<string>>();
  /** 每个文件最近一次成功索引 / 温缓存水合时的 (mtime, size) 签名。 */
  private fileStats = new Map<string, FileSignature>();
  /** 最近一次文件清单的 O(1) 路径签名索引（避免单文件查找线性扫全库）。 */
  private fileInfoByPath = new Map<string, FileMeta>();
  private readonly undoStack: UndoEntry[] = [];
  private readonly disposers: VaultUnsubscribe[] = [];
  /**
   * 待处理的增量事件。modify/create/metadata 合并到 pendingIndex，
   * delete/rename 源路径合并到 pendingDrops；在 150–200ms 静默窗口
   * （最长等待 500ms）内合并成一次处理。
   */
  private readonly pendingIndex = new Set<string>();
  private readonly pendingDrops = new Set<string>();
  private eventQuietTimer: TimerHandle | null = null;
  private eventMaxTimer: TimerHandle | null = null;
  private eventFlushQueued = false;
  private eventsBufferedDuringBuild = false;
  private activeBuilds = 0;
  private queue: Promise<void> = Promise.resolve();
  /** 当前扫描 / 排队代次：作用域变更或卸载时自增，旧任务据此立即退出。 */
  private lifecycleGeneration = 0;
  private cancelBuildWaiters: Array<() => void> = [];
  private retryTimers = new Map<string, TimerHandle>();
  private retryAttempts = new Map<string, number>();
  private lastScanStats = {
    parsedFiles: 0,
    reusedFiles: 0,
    failedFiles: 0,
    cacheHitFiles: 0,
    droppedOutOfScopeEvents: 0,
  };
  private droppedOutOfScopeEvents = 0;
  /**
   * 单次同步操作内累积的变更：外部一次重索引 200 条任务只向仓储
   * 发一条合并通知，避免订阅者被 O(N) 事件打爆。
   */
  private pendingChanges: TaskIndexChange[] = [];
  private changeBatching = 0;
  /** 版本化排序快照缓存：同一份内容只排序一次，供多个 UI / 统计共享。 */
  private readonly sortedTaskCache: { version: number; tasks: readonly Task[] } = {
    version: 0,
    tasks: [],
  };
  private sortedCacheValid = false;
  private snapshotVersionCounter = 0;
  private cacheHydratedFileCount = 0;
  /**
   * 写回串行队列。
   *
   * 每次写回都是「读文件 → 定位 → 改一行 → 覆盖写」。若两次写回并发执行，
   * 后一次会用旧内容覆盖前一次的结果（丢失更新），也会让幂等操作重复计数。
   * 所有写操作在同一队列里排队，读后写之间不会被另一次写回插队。
   */
  private writeQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  /**
   * 建索引期间不广播变更。
   *
   * `build()` 只是把磁盘现状读进内存，不是用户发起的变更；onload 时若为全库
   * 任务各发一次 create，订阅者会在首帧收到成百上千次无意义刷新。
   */
  private suppressEvents = false;
  /**
   * 每个任务「最后一次交给调用方」的整行原文，即用户操作时看到的快照。
   *
   * 冲突判定的基准必须是这份快照，而不是写回前索引里的 `task.raw`：
   * 外部编辑会先触发 modify，索引把 `task.raw` 刷新成新内容；此时若拿新 raw
   * 当基准，就会认为「用户手里的旧行」变了而误报，或者更糟——把补丁写到
   * 外部刚改过的那一行上（B4 真机路径）。所以：
   *   - `list()` / `get()` / `listByPath()` 交付任务时记录 baseline；
   *   - `indexFile()` 等事件重索引**不覆盖**已知 id 的 baseline；
   *   - 插件自己写回 / 撤销成功后刷新 baseline；
   *   - 冲突被拒时不改 baseline，用户重试仍按原快照判定。
   */
  private baselines = new Map<string, string>();
  /**
   * 删行导致后续任务改 id 后，旧 id → 新 id 的兼容别名。
   * 视图手里的任务快照可能仍持有旧 id；写回时优先按当前 id 精确匹配，
   * 找不到再走别名，避免同文件删行后后续操作报 line-moved。
   */
  private idAliases = new Map<string, string>();
  /** 是否已经有一份可同步展示的内存快照（完整扫描或温缓存水合）。 */
  private hasSnapshotFlag = false;
  private cacheDirty = false;
  private cacheVersionCounter = 0;

  constructor(options: VaultIndexOptions) {
    this.port = options.port;
    this.rootFolder = options.rootFolder;
    this.onChange = options.onChange;
    this.now = options.now ?? (() => new Date());
    this.undoLimit = Math.max(1, options.undoLimit ?? 20);
    this.onScanProgress = options.onScanProgress;
    this.onCacheDirty = options.onCacheDirty;
    this.onEarlySnapshot = options.onEarlySnapshot;
    this.eventDebounceMs = Math.max(0, options.eventDebounceMs ?? 160);
    this.eventMaxWaitMs = Math.max(this.eventDebounceMs, options.eventMaxWaitMs ?? 500);
    this.scanInclude = normalizeScanRules(options.scanInclude ?? []);
    this.scanExclude = normalizeScanRules(options.scanExclude ?? []);
    this.priorityPaths = (options.priorityPaths ?? []).map((path) => normalizeVaultPath(path));
  }

  /** 更新活动视图优先路径（冷启动先索引这些文件）。 */
  setPriorityPaths(paths: readonly string[]): void {
    this.priorityPaths = paths.map((path) => normalizeVaultPath(path)).filter(Boolean);
  }

  /** 更新扫描规则。调用方（仓储设置变更）负责随后 rebuild。 */
  setScanRules(include: readonly string[], exclude: readonly string[]): void {
    const nextInclude = normalizeScanRules(include);
    const nextExclude = normalizeScanRules(exclude);
    const changed =
      nextInclude.join('\u0000') !== this.scanInclude.join('\u0000') ||
      nextExclude.join('\u0000') !== this.scanExclude.join('\u0000');
    this.scanInclude = nextInclude;
    this.scanExclude = nextExclude;
    this.cancelPendingWork();
    // 被新规则排除的文件不再保留签名；新纳入的文件没有签名，会在下一轮
    // build() 里重新读取。仍被包含的未变更文件继续复用。
    for (const path of [...this.fileStats.keys()]) {
      if (!this.isScanned(path)) this.fileStats.delete(path);
    }
    for (const path of [...this.fileInfoByPath.keys()]) {
      if (!this.isScanned(path)) this.fileInfoByPath.delete(path);
    }
    if (changed) this.markCacheDirty();
  }

  /** 改根目录：取消在途扫描、清空旧快照与队列；调用方随后 rebuild。 */
  setRootFolder(rootFolder: string): void {
    const next = normalizeVaultPath(rootFolder || 'Tend');
    if (next === this.rootFolder) return;
    this.rootFolder = next;
    this.cancelPendingWork();
    this.tasks = new Map();
    this.idsByPath = new Map();
    this.fileStats = new Map();
    this.fileInfoByPath = new Map();
    this.baselines = new Map();
    this.idAliases = new Map();
    this.hasSnapshotFlag = false;
    this.cacheDirty = false;
    this.cacheVersionCounter += 1;
    this.bumpSnapshotVersion();
    this.lastScanStats = {
      parsedFiles: 0,
      reusedFiles: 0,
      failedFiles: 0,
      cacheHitFiles: 0,
      droppedOutOfScopeEvents: this.droppedOutOfScopeEvents,
    };
  }

  getScanStats(): VaultIndexScanStats {
    return {
      parsedFiles: this.lastScanStats.parsedFiles,
      reusedFiles: this.lastScanStats.reusedFiles,
      failedFiles: this.lastScanStats.failedFiles,
      cacheHitFiles: this.cacheHydratedFileCount,
      droppedOutOfScopeEvents: this.droppedOutOfScopeEvents,
    };
  }

  private clearEventTimers(): void {
    if (this.eventQuietTimer !== null) {
      cancelTimer(this.eventQuietTimer);
      this.eventQuietTimer = null;
    }
    if (this.eventMaxTimer !== null) {
      cancelTimer(this.eventMaxTimer);
      this.eventMaxTimer = null;
    }
    this.eventFlushQueued = false;
  }

  private clearRetryTimers(): void {
    for (const timer of this.retryTimers.values()) cancelTimer(timer);
    this.retryTimers.clear();
    this.retryAttempts.clear();
  }

  /**
   * 立即取消在途扫描 / 排队事件与重试定时器（作用域变化或卸载时调用）。
   * 旧代次的 build 会在下一个检查点 / Promise 竞速点返回，不会写回新状态。
   */
  cancelPendingWork(): void {
    this.lifecycleGeneration += 1;
    const waiters = this.cancelBuildWaiters;
    this.cancelBuildWaiters = [];
    for (const resolve of waiters) resolve();
    this.clearEventTimers();
    this.clearRetryTimers();
    this.pendingIndex.clear();
    this.pendingDrops.clear();
    this.pendingChanges = [];
    this.changeBatching = 0;
    this.eventsBufferedDuringBuild = false;
    this.queue = Promise.resolve();
  }

  private isLifecycleCurrent(generation: number): boolean {
    return !this.disposed && generation === this.lifecycleGeneration;
  }

  /** 将异步读/解析与取消信号竞速：作用域变化或卸载时立刻放行。 */
  private raceWithCancel<T>(
    promise: Promise<T>,
    generation: number,
  ): Promise<{ cancelled: true } | { cancelled: false; value: T }> {
    if (!this.isLifecycleCurrent(generation)) {
      void promise.catch(() => undefined);
      return Promise.resolve({ cancelled: true });
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const remove = (): void => {
        const index = this.cancelBuildWaiters.indexOf(cancel);
        if (index >= 0) this.cancelBuildWaiters.splice(index, 1);
      };
      const cancel = (): void => {
        if (settled) return;
        settled = true;
        resolve({ cancelled: true });
      };
      this.cancelBuildWaiters.push(cancel);
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          remove();
          resolve({ cancelled: false, value });
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          remove();
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  /** 文件是否在索引范围内。 */
  private isScanned(path: string): boolean {
    return isPathInScanScope(path, this.scanInclude, this.scanExclude);
  }

  /**
   * 全量建索引。插件 onload 与测试用。
   *
   * 返回这一轮是否**完整**：文件清单（快照 + 递归目录直列）里的每个路径都真的
   * 读到了可信正文。为 false 时调用方不能把当前内存快照当成「整库真相」放行
   * 首次出示 / 写回，必须等文件事件或直读成功后再建一轮。
   */
  /** 收集本轮要扫描的文件清单（快照 + 目录直列并集），每个文件带签名。 */
  private async collectFiles(generation = this.lifecycleGeneration): Promise<Map<string, FileMeta>> {
    // 打开库时 `vault.getMarkdownFiles()` 可能还没包含磁盘上已有的文件
    //（正式窗口漏过中文名 `每日站会.md`）。有目录直列能力时取并集，递归
    // 走完 Tend 根，保证子目录里的任务也进入这一轮建索引。
    const files = new Map<string, FileMeta>();
    const addFile = (file: VaultFileInfo): void => {
      if (!isMarkdownPath(file.path) || !this.isScanned(file.path)) return;
      files.set(file.path, {
        path: file.path,
        mtime: file.mtime,
        size: normalizeSize(file.size),
      });
    };
    for (const file of this.port.listMarkdownFiles()) addFile(file);
    if (typeof this.port.listMarkdownFilesInFolder === 'function') {
      try {
        const listed = await this.port.listMarkdownFilesInFolder(this.rootFolder);
        if (!this.isLifecycleCurrent(generation)) return new Map();
        for (const file of listed) addFile(file);
      } catch {
        // 目录列举失败时保留快照结果；调用方仍能按已有列表工作。
      }
    }
    return files;
  }

  /** 当前磁盘文件清单与最近一次 build 的完整快照是否路径、签名都一致。 */
  async matchesCurrentFiles(): Promise<boolean> {
    const files = await this.collectFiles();
    if (!files.size && this.fileStats.size) return false;
    if (files.size !== this.fileStats.size) return false;
    for (const [path, file] of files) {
      const stat = this.fileStats.get(path);
      if (!stat) return false;
      if (stat.mtime !== file.mtime || stat.size !== file.size) return false;
    }
    return true;
  }

  /** 冷启动优先级：活动视图路径 / 今日笔记 / 收件箱 / Tend 根目录优先。 */
  private priorityFor(path: string, today: string): number {
    if (this.priorityPaths.includes(path)) return 0;
    if (path === `${this.rootFolder}/收件箱.md`) return 1;
    if (path === `${this.rootFolder}/任务/${today}.md` || path.includes(today)) return 2;
    if (path === this.rootFolder || path.startsWith(`${this.rootFolder}/`)) {
      const rest = path.slice(this.rootFolder.length + 1);
      return rest.includes('/') ? 4 : 3;
    }
    return 5;
  }

  private sortEntriesForColdStart(entries: FileMeta[]): FileMeta[] {
    const today = todayLocal(this.now());
    return [...entries].sort((a, b) => {
      const diff = this.priorityFor(a.path, today) - this.priorityFor(b.path, today);
      return diff !== 0 ? diff : a.path.localeCompare(b.path);
    });
  }

  /** 同一文件的旧任务与 staging 新任务是否等价（用于决定是否弄脏缓存）。 */
  private fileTasksMatchStaging(
    path: string,
    staging: { idsByPath: Map<string, Set<string>>; tasks: Map<string, Task> },
  ): boolean {
    const prevIds = this.idsByPath.get(path);
    const nextIds = staging.idsByPath.get(path);
    if (!prevIds || !nextIds) return !prevIds && !nextIds;
    if (prevIds.size !== nextIds.size) return false;
    for (const id of nextIds) {
      const prev = this.tasks.get(id);
      const next = staging.tasks.get(id);
      if (!prev || !next) return false;
      if (
        prev.raw !== next.raw ||
        prev.line !== next.line ||
        prev.status !== next.status ||
        prev.title !== next.title ||
        prev.filePath !== next.filePath
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * 全量建索引。插件 onload 与测试用。
   *
   * 增量 + 原子替换：不在开头清空内存索引，而是先基于上一轮快照构建局部
   * staging maps；签名 (mtime, size) 未变化的文件直接复用旧任务，不读盘；
   * 读取完成后一次性同步换入，因此 build 期间 peekTasks() / list() 始终看到
   * 一份完整一致的旧快照或新快照，不会闪成 0。
   *
   * 冷启动（尚无快照）时先按活动视图 / 今日 / 根目录优先级索引一小批，
   * 立刻发布只读展示快照，再继续扫完整个库；完整扫描完成前返回值仍为 false
   * 用于标记不完整（scanComplete 由仓储控制）。
   *
   * 返回这一轮是否**完整**：文件清单（快照 + 递归目录直列）里的每个路径都真的
   * 读到了可信正文。为 false 时调用方不能把当前内存快照当成「整库真相」放行
   * 首次出示 / 写回，必须等文件事件或直读成功后再建一轮。
   */
  async build(): Promise<boolean> {
    if (this.disposed) return false;
    const generation = this.lifecycleGeneration;
    const hadSnapshot = this.hasSnapshotFlag;
    const coldStart = !hadSnapshot;
    this.activeBuilds += 1;
    this.suppressEvents = true;
    this.clearEventTimers();
    if (this.pendingIndex.size || this.pendingDrops.size) {
      this.eventsBufferedDuringBuild = true;
    }
    let complete = true;
    let changed = coldStart;
    const parsedPaths = new Set<string>();
    const failedPaths: string[] = [];
    const nextTasks = new Map<string, Task>();
    const nextIdsByPath = new Map<string, Set<string>>();
    const nextFileStats = new Map<string, FileSignature>();
    const nextBaselines = new Map<string, string>();
    const nextBaselinesRef = nextBaselines;
    const staging = {
      tasks: nextTasks,
      idsByPath: nextIdsByPath,
      fileStats: nextFileStats,
      baselines: nextBaselinesRef,
    };
    const slicer = createTimeSlicer({ budgetMs: 8, maxItems: 32 });
    let earlyCommitted = false;
    try {
      const files = await this.collectFiles(generation);
      if (!this.isLifecycleCurrent(generation)) return false;
      const rawEntries = [...files.values()];
      const entries = coldStart ? this.sortEntriesForColdStart(rawEntries) : rawEntries;

      const commitEarlySnapshot = (): void => {
        if (earlyCommitted || nextFileStats.size === 0) return;
        // 冷启动早期只读快照：先让活动视图用这一小批数据画出来。
        this.tasks = nextTasks;
        this.idsByPath = nextIdsByPath;
        this.fileStats = nextFileStats;
        this.baselines = nextBaselinesRef;
        this.hasSnapshotFlag = true;
        this.bumpSnapshotVersion();
        earlyCommitted = true;
        this.onEarlySnapshot?.();
      };

      const runEntries = async (list: FileMeta[], trackChange: boolean): Promise<void> => {
        let cursor = 0;
        const worker = async (): Promise<void> => {
          while (cursor < list.length) {
            if (!this.isLifecycleCurrent(generation)) return;
            const file = list[cursor];
            cursor++;
            if (!file) break;
            const outcome = await this.indexFileIntoStaging(file, staging, generation);
            if (!this.isLifecycleCurrent(generation)) return;
            if (outcome === 'failed') {
              complete = false;
              failedPaths.push(file.path);
            } else if (outcome === 'parsed') {
              parsedPaths.add(file.path);
              if (trackChange) {
                const prevStat = this.fileStats.get(file.path);
                if (!prevStat || prevStat.mtime !== file.mtime || prevStat.size !== file.size) {
                  changed = true;
                } else if (!this.fileTasksMatchStaging(file.path, staging)) {
                  changed = true;
                }
              }
            }
            await slicer.maybeYield(1);
          }
        };
        const workers = Math.min(BUILD_CONCURRENCY, list.length);
        await Promise.all(Array.from({ length: workers }, () => worker()));
      };

      if (coldStart && entries.length > 0) {
        // 先单独索引最高优先级文件（活动视图 / 今日 / 根目录）并立刻发布
        // 早期只读快照，不等其它文件（包括可能很慢的无关文件）。
        await runEntries([entries[0]], false);
        if (!this.isLifecycleCurrent(generation)) return false;
        commitEarlySnapshot();
        if (entries.length > 1) await runEntries(entries.slice(1), true);
        if (!this.isLifecycleCurrent(generation)) return false;
        commitEarlySnapshot();
      } else {
        await runEntries(entries, true);
      }
      if (!this.isLifecycleCurrent(generation)) return false;
      if (!earlyCommitted && coldStart) changed = true;

      // 检查文件集合是否少了条目（删除 / 规则变化）→ 缓存必须更新。
      if (this.fileStats.size || this.idsByPath.size) {
        for (const path of this.fileStats.keys()) {
          if (!nextFileStats.has(path)) {
            changed = true;
            break;
          }
        }
      }

      // 保留仍指向现存任务的旧 id 别名（供视图手里的旧任务快照写回）。
      const nextIdAliases = new Map<string, string>();
      for (const [alias, target] of this.idAliases) {
        if (nextTasks.has(target)) nextIdAliases.set(alias, target);
      }

      // 旧任务集合里有新集合没有的 id（删文件 / 规则排除）也必须视为变化。
      if (!changed) {
        if (this.tasks.size !== nextTasks.size) {
          changed = true;
        } else {
          for (const id of nextTasks.keys()) {
            if (!this.tasks.has(id)) {
              changed = true;
              break;
            }
          }
        }
      }
      // 原子换入：同一个同步块里替换全部引用，外部不会看到半成品。
      this.tasks = nextTasks;
      this.idsByPath = nextIdsByPath;
      this.fileStats = nextFileStats;
      this.idAliases = nextIdAliases;
      this.baselines = nextBaselinesRef;
      this.hasSnapshotFlag = true;
      if (changed || earlyCommitted || coldStart) {
        this.bumpSnapshotVersion();
      }
      this.fileInfoByPath = new Map(files);
      this.lastScanStats = {
        parsedFiles: parsedPaths.size,
        reusedFiles: Math.max(0, entries.length - parsedPaths.size - failedPaths.length),
        failedFiles: failedPaths.length,
        cacheHitFiles: this.cacheHydratedFileCount,
        droppedOutOfScopeEvents: this.droppedOutOfScopeEvents,
      };
      if (complete && changed) this.markCacheDirty();
    } finally {
      this.activeBuilds = Math.max(0, this.activeBuilds - 1);
      this.suppressEvents = this.activeBuilds > 0;
      if (this.isLifecycleCurrent(generation)) {
        this.onScanProgress?.();
        if (this.activeBuilds === 0 && this.eventsBufferedDuringBuild) {
          this.eventsBufferedDuringBuild = false;
          await this.startEventFlush();
        }
        for (const path of failedPaths) this.scheduleFileRetry(path);
      }
    }
    return complete && this.isLifecycleCurrent(generation);
  }

  private async indexFileIntoStaging(
    file: FileMeta,
    staging: {
      tasks: Map<string, Task>;
      idsByPath: Map<string, Set<string>>;
      fileStats: Map<string, FileSignature>;
      baselines: Map<string, string>;
    },
    generation = this.lifecycleGeneration,
  ): Promise<'parsed' | 'reused' | 'failed'> {
    const path = file.path;
    const prevStat = this.fileStats.get(path);
    const prevIds = this.idsByPath.get(path);
    const hasUsableStat = Boolean(prevStat && (prevStat.mtime > 0 || prevStat.size > 0));
    if (
      prevStat &&
      prevIds &&
      hasUsableStat &&
      prevStat.mtime === file.mtime &&
      prevStat.size === file.size
    ) {
      const ids = new Set<string>();
      for (const id of prevIds) {
        const task = this.tasks.get(id);
        if (!task) continue;
        staging.tasks.set(id, task);
        staging.baselines.set(id, this.baselines.get(id) ?? task.raw);
        ids.add(id);
      }
      staging.idsByPath.set(path, ids);
      staging.fileStats.set(path, { mtime: prevStat.mtime, size: prevStat.size });
      return 'reused';
    }

    try {
      const raced = await this.raceWithCancel(this.readForIndex(path, file), generation);
      if (raced.cancelled) return 'failed';
      const read = raced.value;
      if (!read) {
        this.preservePreviousFileTasks(path, staging);
        return 'failed';
      }

      const next = this.parseTasksFromContent(path, read.content, read.mtime);
      const ids = new Set<string>();
      for (const [id, task] of next) {
        staging.tasks.set(id, task);
        staging.baselines.set(
          id,
          this.tasks.has(id) && this.baselines.has(id)
            ? (this.baselines.get(id) ?? task.raw)
            : task.raw,
        );
        ids.add(id);
      }
      staging.idsByPath.set(path, ids);
      staging.fileStats.set(path, { mtime: read.mtime, size: read.size });
      this.fileInfoByPath.set(path, { path, mtime: read.mtime, size: read.size });
      return 'parsed';
    } catch {
      // 单文件读取 / 解析失败不能拖垮整轮扫描：保留旧任务展示，
      // 不写签名，本轮返回不完整，由重试 / 文件事件补齐。
      this.preservePreviousFileTasks(path, staging);
      return 'failed';
    }
  }

  private preservePreviousFileTasks(
    path: string,
    staging: {
      tasks: Map<string, Task>;
      idsByPath: Map<string, Set<string>>;
      baselines: Map<string, string>;
    },
  ): void {
    const prevIds = this.idsByPath.get(path);
    if (!prevIds) return;
    const ids = new Set<string>();
    for (const id of prevIds) {
      const task = this.tasks.get(id);
      if (!task) continue;
      staging.tasks.set(id, task);
      staging.baselines.set(id, this.baselines.get(id) ?? task.raw);
      ids.add(id);
    }
    staging.idsByPath.set(path, ids);
  }

  private parseTasksFromContent(path: string, content: string, mtime: number): Map<string, Task> {
    const metadata = this.port.getMetadata(path);
    const metadataLines = taskLinesFromMetadata(metadata);
    // 空数组不代表「这个文件没有任务」：未 resolved 时它只是还没解析，而官方宿主
    // 证明 resolved 之后也可能先给空数组。只有拿到**非空**行号表才采信 metadata，
    // 否则退回内容扫描（正文已经读了，结果确定且便宜），避免把整库扫成 0。
    const lines =
      metadataLines !== null && metadataLines.length > 0
        ? metadataLines
        : taskLinesFromContent(content);
    // 一次拆行按下标取：任务行号是升序的，逐条 `lineAt` 会退化成 O(任务数 × 行数)。
    const contentLines = splitContentLines(content);
    const next = new Map<string, Task>();
    for (const line of lines) {
      const raw = contentLines[line];
      if (raw === undefined) continue;
      // 解析一次同时拿到 isTask 与字段：`isTaskLine` 内部也是 parse，先判再解析等于白解析一遍。
      const parsed = parseTaskLine(raw);
      if (!parsed.isTask) continue;
      const task = toTask(path, line, parsed, mtime);
      // 同一文件内 id 冲突（重复块引用）时退化为行号 id
      if (next.has(task.id)) task.id = `${path}#L${line + 1}`;
      next.set(task.id, task);
    }
    return next;
  }

  /** 注册增量监听：vault modify/create/delete/rename + metadataCache changed。 */
  watch(): void {
    // 卸载后绝不再订阅：否则一次迟到的 listTasks 会把监听器重新挂上，
    // 插件已经禁用却仍在响应全库事件。
    if (this.disposed || this.disposers.length) return;
    this.disposers.push(
      this.port.onFileEvent((event, path, oldPath) => {
        if (this.disposed) return;
        if (event === 'rename' && oldPath) {
          const oldRelevant = isMarkdownPath(oldPath) && this.isScanned(oldPath);
          const newRelevant = isMarkdownPath(path) && this.isScanned(path);
          if (!oldRelevant && !newRelevant) {
            this.droppedOutOfScopeEvents += 1;
            return;
          }
          if (oldRelevant) {
            this.pendingIndex.delete(oldPath);
            this.pendingDrops.add(oldPath);
          }
          if (newRelevant) {
            this.pendingDrops.delete(path);
            this.pendingIndex.add(path);
          } else {
            this.pendingIndex.delete(path);
          }
          this.scheduleEventFlush();
          return;
        }
        if (!isMarkdownPath(path) || !this.isScanned(path)) {
          this.droppedOutOfScopeEvents += 1;
          return;
        }
        if (event === 'delete') {
          this.pendingIndex.delete(path);
          this.pendingDrops.add(path);
        } else {
          this.pendingDrops.delete(path);
          this.pendingIndex.add(path);
        }
        this.scheduleEventFlush();
      }),
    );
    this.disposers.push(
      this.port.onMetadataChange((change) => {
        if (this.disposed) return;
        if (!isMarkdownPath(change.path) || !this.isScanned(change.path)) {
          this.droppedOutOfScopeEvents += 1;
          return;
        }
        this.pendingDrops.delete(change.path);
        this.pendingIndex.add(change.path);
        this.scheduleEventFlush();
      }),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingWork();
    this.pendingIndex.clear();
    this.pendingDrops.clear();
    for (const off of this.disposers.splice(0)) {
      try {
        off();
      } catch {
        // 卸载时取消订阅可能已失效，忽略。
      }
    }
  }

  /** 立即让出事件处理（测试 / 读后写）；受活跃 build 保护不会并发重入。 */
  private scheduleEventFlush(): void {
    if (this.disposed) return;
    if (this.activeBuilds > 0) {
      this.eventsBufferedDuringBuild = true;
      return;
    }
    if (this.eventQuietTimer !== null) cancelTimer(this.eventQuietTimer);
    this.eventQuietTimer = scheduleTimer(() => {
      void this.startEventFlush();
    }, this.eventDebounceMs);
    if (this.eventMaxTimer === null) {
      this.eventMaxTimer = scheduleTimer(() => {
        void this.startEventFlush();
      }, this.eventMaxWaitMs);
    }
    this.eventFlushQueued = true;
  }

  private startEventFlush(): Promise<void> {
    this.clearEventTimers();
    if (this.disposed) return Promise.resolve();
    if (this.activeBuilds > 0) {
      this.eventsBufferedDuringBuild = true;
      return Promise.resolve();
    }
    const drops = [...this.pendingDrops];
    const indexes = [...this.pendingIndex];
    this.pendingDrops.clear();
    this.pendingIndex.clear();
    if (!drops.length && !indexes.length) return Promise.resolve();
    const generation = this.lifecycleGeneration;
    return this.schedule(async () => {
      if (!this.isLifecycleCurrent(generation)) return;
      for (const path of drops) {
        if (!this.isLifecycleCurrent(generation)) return;
        this.dropFile(path);
      }
      for (const path of indexes) {
        if (!this.isLifecycleCurrent(generation)) return;
        await this.indexFile(path);
      }
    });
  }

  /**
   * 把写操作排进串行队列。
   *
   * `disposed` 在入队时与真正执行时各检查一次：入队后插件被卸载时，
   * 排队中的写操作也不会再落盘。队列本身不中断，保证前一个失败不会卡住后面的。
   */
  private enqueueWrite<T>(work: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new StorageDisposedError());
    const run = this.writeQueue.then(() => {
      if (this.disposed) throw new StorageDisposedError();
      return work();
    });
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * 记录「这条任务现在长这样」为调用方手里的快照。
   *
   * 只在把任务交给调用方（list / get / listByPath）或插件自己成功写回后调用；
   * 文件事件触发的重索引**不调用**，否则外部改动会把用户操作时的原文冲掉。
   */
  private rememberBaseline(task: Task): Task {
    this.baselines.set(task.id, task.raw);
    return task;
  }

  /**
   * 取某条任务的冲突基准原文：优先用交付给调用方时的快照，
   * 没有快照（例如刚建好索引还没人读过）才退回索引当前 raw。
   */
  private baselineFor(task: Task): string {
    return this.baselines.get(task.id) ?? task.raw;
  }

  /** 是否已有可同步展示的快照。 */
  hasSnapshot(): boolean {
    return this.hasSnapshotFlag;
  }

  /** 当前快照版本号：任何任务内容 / 集合变化时自增。 */
  get snapshotVersion(): number {
    return this.snapshotVersionCounter;
  }

  private bumpSnapshotVersion(): void {
    this.sortedCacheValid = false;
    this.snapshotVersionCounter += 1;
  }

  /** 同步快照：有快照时返回当前任务列表，否则返回 null。 */
  peekTasks(): Task[] | null {
    return this.hasSnapshotFlag ? this.list() : null;
  }

  /** 同步只读排序快照（同一版本共享同一数组，供统计 / 汇总 / 视图复用）。 */
  getTaskSnapshot(): { version: number; tasks: readonly Task[] } | null {
    if (!this.hasSnapshotFlag) return null;
    return { version: this.snapshotVersionCounter, tasks: this.getSortedTasksReadonly() };
  }

  private getSortedTasksReadonly(): readonly Task[] {
    if (!this.sortedCacheValid) {
      const sorted = [...this.tasks.values()].sort(
        (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
      );
      this.sortedTaskCache.version = this.snapshotVersionCounter;
      this.sortedTaskCache.tasks = Object.freeze(sorted);
      this.sortedCacheValid = true;
    }
    return this.sortedTaskCache.tasks;
  }

  /** 温缓存是否还有未落盘的变更。 */
  isCacheDirty(): boolean {
    return this.cacheDirty;
  }

  /** 当前缓存版本号（异步落盘期间若有新变更，可据此避免误清 dirty）。 */
  cacheVersion(): number {
    return this.cacheVersionCounter;
  }

  markCacheClean(version: number): void {
    if (this.cacheVersionCounter === version) this.cacheDirty = false;
  }

  private markCacheDirty(): void {
    this.cacheDirty = true;
    this.cacheVersionCounter += 1;
    this.onCacheDirty?.();
  }

  /**
   * 用温缓存数据水合内存快照：只建立展示用的任务 / 签名映射，不读取文件。
   * 是否完整扫描仍由调用方（仓储）单独用 `scanComplete` 控制。
   */
  hydrateFromCache(data: IndexCacheData): number {
    const nextTasks = new Map<string, Task>();
    const nextIdsByPath = new Map<string, Set<string>>();
    const nextFileStats = new Map<string, FileSignature>();
    const nextBaselines = new Map<string, string>();
    const nextFileInfo = new Map<string, FileMeta>();
    let hydrated = 0;
    for (const [rawPath, entry] of Object.entries(data.files)) {
      const path = normalizeVaultPath(rawPath);
      if (path !== rawPath || !isMarkdownPath(path) || !this.isScanned(path)) continue;
      const ids = new Set<string>();
      for (const task of entry.tasks) {
        nextTasks.set(task.id, task);
        nextBaselines.set(task.id, task.raw);
        ids.add(task.id);
      }
      nextIdsByPath.set(path, ids);
      nextFileStats.set(path, { mtime: entry.mtime, size: entry.size });
      nextFileInfo.set(path, { path, mtime: entry.mtime, size: entry.size });
      hydrated += 1;
    }
    this.tasks = nextTasks;
    this.idsByPath = nextIdsByPath;
    this.fileStats = nextFileStats;
    this.fileInfoByPath = nextFileInfo;
    this.baselines = nextBaselines;
    this.idAliases = new Map();
    this.hasSnapshotFlag = true;
    this.cacheHydratedFileCount = hydrated;
    this.lastScanStats = {
      parsedFiles: 0,
      reusedFiles: 0,
      failedFiles: 0,
      cacheHitFiles: hydrated,
      droppedOutOfScopeEvents: this.droppedOutOfScopeEvents,
    };
    this.bumpSnapshotVersion();
    return hydrated;
  }

  private buildCacheEntryFile(
    path: string,
    files: Record<string, IndexCacheFileEntry>,
  ): void {
    const stat = this.fileStats.get(path);
    if (!stat) return;
    const ids = this.idsByPath.get(path);
    const tasks: Task[] = [];
    if (ids) {
      for (const id of ids) {
        const task = this.tasks.get(id);
        if (task) tasks.push(task);
      }
      tasks.sort((a, b) => a.line - b.line);
    }
    files[path] = { mtime: stat.mtime, size: stat.size, tasks };
  }

  /** 导出当前内存索引的温缓存快照（只包含最近一次成功索引的文件签名）。 */
  cacheSnapshot(): Record<string, IndexCacheFileEntry> {
    const files: Record<string, IndexCacheFileEntry> = {};
    const paths = [...this.fileStats.keys()].sort((a, b) => a.localeCompare(b));
    for (const path of paths) this.buildCacheEntryFile(path, files);
    return files;
  }

  /** 异步快照：大库按时间片让出主线程，输出与 {@link cacheSnapshot} 一致。 */
  async cacheSnapshotAsync(): Promise<Record<string, IndexCacheFileEntry>> {
    const files: Record<string, IndexCacheFileEntry> = {};
    const paths = [...this.fileStats.keys()].sort((a, b) => a.localeCompare(b));
    const slicer = createTimeSlicer({ budgetMs: 8, maxItems: 32 });
    for (const path of paths) {
      this.buildCacheEntryFile(path, files);
      await slicer.maybeYield();
    }
    return files;
  }

  /** 列出当前索引中的任务（按路径、行号排序；复用版本化排序缓存）。 */
  list(): Task[] {
    const tasks = [...this.getSortedTasksReadonly()];
    for (const task of tasks) this.rememberBaseline(task);
    return tasks;
  }

  /** 把可能已因删行前移而失效的旧 id 解析成当前 id。 */
  private resolveTaskId(id: string): string {
    if (this.tasks.has(id)) return id;
    return this.idAliases.get(id) ?? id;
  }

  get(id: string): Task | null {
    const task = this.tasks.get(this.resolveTaskId(id)) ?? null;
    return task ? this.rememberBaseline(task) : null;
  }

  /** 内部只读查询：不刷新 baseline，避免仓库自己的前置读把用户快照冲掉。 */
  peekTask(id: string): Task | null {
    return this.tasks.get(this.resolveTaskId(id)) ?? null;
  }

  /** 取某个文件里的任务。 */
  listByPath(path: string): Task[] {
    return this.list().filter((task) => task.filePath === path);
  }

  // ---- 索引维护 ----

  private schedule(work: () => Promise<void>): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const run = this.queue.then(work).catch((error) => {
      console.error('Tend: 任务索引更新失败', error);
    });
    this.queue = run;
    return run;
  }

  private queueChange(change: TaskIndexChange): void {
    if (this.suppressEvents) return;
    this.pendingChanges.push(change);
    if (this.changeBatching === 0) this.flushChanges();
  }

  private flushChanges(): void {
    if (!this.pendingChanges.length) return;
    const changes = this.pendingChanges;
    this.pendingChanges = [];
    if (changes.length === 1) {
      this.onChange?.(changes[0]);
      return;
    }
    this.onChange?.({ type: 'update', taskId: changes[0].taskId, changes });
  }

  private async withAsyncChangeBatch<T>(work: () => Promise<T>): Promise<T> {
    this.changeBatching += 1;
    try {
      return await work();
    } finally {
      this.changeBatching -= 1;
      if (this.changeBatching === 0) this.flushChanges();
    }
  }

  /** 等待当前排队中的索引任务全部跑完（测试与读后写用）。 */
  async idle(): Promise<void> {
    for (let round = 0; round < 8; round += 1) {
      if (this.activeBuilds > 0) break;
      if (this.eventFlushQueued || this.pendingIndex.size || this.pendingDrops.size) {
        this.clearEventTimers();
        this.eventFlushQueued = false;
        void this.startEventFlush();
      }
      const current = this.queue;
      await current;
      if (
        current === this.queue &&
        !this.eventFlushQueued &&
        !this.pendingIndex.size &&
        !this.pendingDrops.size
      ) {
        break;
      }
    }
  }

  /** O(1) 文件签名查询：优先用最近一次清单映射，绝不线性扫全库。 */
  private fileInfo(path: string): FileSignature {
    const found = this.fileInfoByPath.get(path);
    return {
      mtime: found?.mtime ?? 0,
      size: normalizeSize(found?.size),
    };
  }

  /** 单文件增量更新（watch / 写回刷新）回退用；全量 build 走收集好的元数据。 */
  private fileMtime(path: string): number {
    return this.fileInfo(path).mtime;
  }

  /** 事件重索引前获取单文件最新签名；端口不支持 O(1) stat 时返回 null。 */
  private async resolveFileSignature(
    path: string,
  ): Promise<{ mtime: number; size: number } | null> {
    if (typeof this.port.statFile === 'function') {
      try {
        const stat = await this.port.statFile(path);
        if (stat) return { mtime: stat.mtime, size: normalizeSize(stat.size) };
      } catch {
        // 继续尝试 statDisk。
      }
    }
    if (typeof this.port.statDisk === 'function') {
      try {
        const stat = await this.port.statDisk(path);
        if (stat) return { mtime: stat.mtime, size: normalizeSize(stat.size) };
      } catch {
        // 文件不存在 / 不可读；不跳过读取。
      }
    }
    return null;
  }

  private resetRetry(path: string): void {
    const timer = this.retryTimers.get(path);
    if (timer) cancelTimer(timer);
    this.retryTimers.delete(path);
    this.retryAttempts.delete(path);
  }

  /** 单文件失败的有界重试：最多 3 次，100/200/400ms 指数退避。 */
  private scheduleFileRetry(path: string): void {
    if (this.disposed || !this.isScanned(path)) return;
    if (this.retryTimers.has(path)) return;
    const attempts = this.retryAttempts.get(path) ?? 0;
    if (attempts >= 3) return;
    const generation = this.lifecycleGeneration;
    const delay = 100 * 2 ** attempts;
    const timer = scheduleTimer(() => {
      this.retryTimers.delete(path);
      if (!this.isLifecycleCurrent(generation)) return;
      this.retryAttempts.set(path, attempts + 1);
      void this.schedule(async () => {
        if (!this.isLifecycleCurrent(generation)) return;
        const ok = await this.indexFile(path);
        if (ok) this.resetRetry(path);
      });
    }, delay);
    this.retryTimers.set(path, timer);
  }

  /**
   * 重新索引单个文件。
   *
   * 返回是否读到了可信正文。以下情况都返回 false，且**不**把文件当成「确实没有
   * 任务」：TFile 还没进入 vault、`read()` 抛错、`cachedRead` 对 size > 0 的文件
   * 返回空串、适配器直读也失败。调用方（`build()` / `whenTaskScanSettled()`）
   * 必须据此判定这一轮扫描不完整。
   */
  private async indexFile(path: string, meta?: FileMeta): Promise<boolean> {
    // 排除 / 不在包含范围内：立刻清掉这个文件的索引，且不从磁盘读任务行。
    // 返回 true 表示「这个文件已被规则有意跳过」，不算扫描不完整。
    if (!this.isScanned(path)) {
      this.dropFile(path);
      this.onScanProgress?.();
      return true;
    }
    this.changeBatching += 1;
    try {
      let signature: { mtime: number; size: number } | null = meta
        ? { mtime: meta.mtime, size: meta.size }
        : await this.resolveFileSignature(path);
      if (!meta && signature) {
        const prev = this.fileStats.get(path);
        const usable = Boolean(prev && (prev.mtime > 0 || prev.size > 0));
        if (
          usable &&
          prev &&
          prev.mtime === signature.mtime &&
          prev.size === signature.size &&
          this.idsByPath.has(path)
        ) {
          // 签名未变：跳过读盘（早启动时 0/0 占位签名不走这里，保留空读直读兜底）。
          this.resetRetry(path);
          this.fileInfoByPath.set(path, { path, mtime: signature.mtime, size: signature.size });
          return true;
        }
      }
      if (!signature) signature = { mtime: 0, size: 0 };
      const fileMeta: FileMeta = { path, ...signature };
      const read = await this.raceWithCancel(
        this.readForIndex(path, fileMeta),
        this.lifecycleGeneration,
      );
      if (read.cancelled) return false;
      const value = read.value;
      if (!value) {
        this.scheduleFileRetry(path);
        return false;
      }
      const next = this.parseTasksFromContent(path, value.content, value.mtime);
      const prevStat = this.fileStats.get(path);
      const tasksChanged = this.replaceFileTasks(path, next);
      const statChanged =
        !prevStat ||
        prevStat.mtime !== value.mtime ||
        prevStat.size !== value.size;
      this.fileStats.set(path, { mtime: value.mtime, size: value.size });
      this.fileInfoByPath.set(path, { path, mtime: value.mtime, size: value.size });
      if (tasksChanged || statChanged) this.markCacheDirty();
      this.resetRetry(path);
      return true;
    } catch {
      this.scheduleFileRetry(path);
      return false;
    } finally {
      this.changeBatching = Math.max(0, this.changeBatching - 1);
      if (this.changeBatching === 0) this.flushChanges();
      this.onScanProgress?.();
    }
  }

  /**
   * 读一份可用来建索引的正文。
   *
   * `ObsidianVaultPort.read()` 只认 `getAbstractFileByPath` + `cachedRead`；打开库
   * 时 `adapter.list` 已经能看到磁盘文件，但 TFile 还没进入 vault，旧实现会把
   * 这些路径直接 `dropFile` 并当成处理完，整库任务数因此冻成 0。现在：
   * - TFile 不可用 / `read()` 抛错：退回 `adapter.read` 直读；
   * - `read()` 返回空串但 `adapter.stat.size > 0`：同样不能采信，退回直读；
   * - 直读也失败或仍为空：返回 null，让这一轮扫描标记为不完整。
   */
  private async readForIndex(
    path: string,
    meta?: FileMeta,
  ): Promise<{ content: string; mtime: number; size: number } | null> {
    let content: string | null = null;
    try {
      // 即使 `exists()` 为 false 也先试一次：部分端口（测试替身 / 第三方实现）
      // 不区分两者，直接读成功就能省掉一次 adapter 往返。
      content = await this.port.read(path);
    } catch {
      content = null;
    }
    // 非空正文已经可信，不必再为每个文件多打一次 adapter.stat。
    // 全量 build 已把文件清单映射成 path -> { mtime, size }，直接用元数据；
    // 只有单文件增量更新（watch / 写回刷新）才回退逐文件查找清单。
    if (content !== null && content.length > 0) {
      const signature = meta ?? this.fileInfo(path);
      return { content, mtime: signature.mtime, size: signature.size };
    }

    let diskStat: { size: number; mtime: number } | null = null;
    if (typeof this.port.statDisk === 'function') {
      try {
        diskStat = await this.port.statDisk(path);
      } catch {
        diskStat = null;
      }
    }

    // 空内容和读失败一样不可信：只要磁盘上 size > 0 就必须直读确认真身。
    const suspiciousEmpty = content !== null && content.length === 0 && (diskStat?.size ?? 0) > 0;
    if (content === null || suspiciousEmpty) {
      if (typeof this.port.readDisk === 'function') {
        try {
          content = await this.port.readDisk(path);
        } catch {
          content = null;
        }
      } else {
        content = null;
      }
    }

    if (content === null) return null;
    // 直读也给出空串、但 stat 明说文件有内容：仍视为读取失败，不能当成 0 任务。
    if (content.length === 0 && (diskStat?.size ?? 0) > 0) return null;
    const signature = meta ?? this.fileInfo(path);
    return {
      content,
      mtime: diskStat?.mtime ?? signature.mtime,
      size: diskStat?.size ?? signature.size,
    };
  }

  /**
   * 用新的任务集合替换某个文件的索引，只对**真正变化**的任务发事件。
   *
   * 之前的实现是「dropFile 把该文件所有任务删掉并逐个发 delete，再加回」：
   * 一次单行写回会广播「文件里 40 条任务全被删除」，每个视图都跟着整页重绘，
   * 而索引本身也被全量重建。按 id 对账后，一次写回只有一条 update。
   *
   * 判定只看 raw / 行号 / 状态，不看 mtime：写回会让整个文件的 mtime 前移，
   * 若把它算作变化，等于又回到「一次写回广播全文件」，而 `updatedAt` 目前
   * 没有渲染消费者。真正被改的那一条由 `updateTask` / `removeTask` 自己发事件。
   */
  private replaceFileTasks(path: string, next: Map<string, Task>): boolean {
    const previousIds = this.idsByPath.get(path) ?? new Set<string>();
    const ids = new Set<string>();
    let changed = false;
    for (const [id, task] of next) {
      const previous = this.tasks.get(id);
      this.tasks.set(id, task);
      // 新出现的任务记一次基准；已存在的 id 不覆盖——外部改行不能冲掉
      // 用户操作时手里的原文（否则 B4 的 content-changed 会被稀释成成功）。
      if (!previous) this.rememberBaseline(task);
      ids.add(id);
      if (!previous) {
        changed = true;
        this.queueChange({ type: 'create', taskId: id });
      } else if (
        previous.raw !== task.raw ||
        previous.line !== task.line ||
        previous.status !== task.status
      ) {
        changed = true;
        this.queueChange({ type: 'update', taskId: id });
      }
    }
    for (const id of previousIds) {
      if (ids.has(id)) continue;
      this.tasks.delete(id);
      this.baselines.delete(id);
      changed = true;
      this.queueChange({ type: 'delete', taskId: id });
    }
    this.idsByPath.set(path, ids);
    if (changed) this.bumpSnapshotVersion();
    return changed;
  }

  private dropFile(path: string): void {
    const ids = this.idsByPath.get(path);
    const hadStat = this.fileStats.has(path);
    let removed = false;
    if (ids) {
      for (const id of ids) {
        this.tasks.delete(id);
        this.baselines.delete(id);
        removed = true;
        this.queueChange({ type: 'delete', taskId: id });
      }
    }
    this.idsByPath.delete(path);
    this.fileStats.delete(path);
    this.fileInfoByPath.delete(path);
    if (removed) this.bumpSnapshotVersion();
    if (ids || hadStat) this.markCacheDirty();
  }

  /** 供 repository 在写入前后调用。 */
  async reindexFile(path: string): Promise<void> {
    await this.withAsyncChangeBatch(async () => {
      await this.indexFile(path);
      this.queueChange({ type: 'update', taskId: path });
    });
  }

  // ---- 写回 ----

  /**
   * 定位任务行：块引用优先；否则按「用户手里的原文」做全文唯一匹配。
   * 成功时返回当前行号与行内容（保证与文件现状一致）。
   *
   * `expected` 是发起写回时用户看到的原文，不一定是索引里刚被文件事件刷新过的
   * `task.raw`：外部改行后若拿新 raw 当基准，就会把 `[x]` 写到已被改过的行上。
   *
   * 唯一性必须每次都扫全文：即使行号与原文仍对得上，只要文件里还有另一条
   * 一模一样的任务行，就无法判断该改哪一条，必须拒绝（B3 真机路径）。
   */
  private locate(
    content: string,
    task: Task,
    expected: string,
  ): { line: number; raw: string } {
    // 一次扫描同时服务块引用与全文匹配：写回本就每次都要扫全文（见上），
    // 再拆成两遍等于把单次写回的成本乘 2。
    const scanned = scanTaskLines(content);

    // 1) 唯一块引用：行号漂移也可靠。
    if (task.blockId) {
      const suffix = `^${task.blockId}`;
      const matched = scanned.filter((item) => item.raw.trimEnd().endsWith(suffix));
      if (matched.length === 1) return matched[0];
      if (matched.length > 1) {
        throw new TaskConflictError('ambiguous', task.id, task.filePath);
      }
    }

    // 2) 全文按原文匹配：命中恰好一条才允许写入；同文多次出现时，若用户点击的
    //    那一行（task.line）仍逐字节等于 expected，说明行号没有漂移，目标明确
    //    就是这一行（同一文件里两条完全相同的任务行也能分别完成 / 编辑 / 删除）。
    const matches = scanned.filter((item) => item.raw === expected);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      if (matches.some((item) => item.line === task.line)) {
        return { line: task.line, raw: expected };
      }
      throw new TaskConflictError('ambiguous', task.id, task.filePath);
    }

    // 3) 原文已不在文件里：行号上还是旧行 → 行被挪走/删了；否则被外部改过。
    const atLine = lineAt(content, task.line);
    if (atLine !== null && atLine !== expected) {
      throw new TaskConflictError('content-changed', task.id, task.filePath);
    }
    throw new TaskConflictError('line-moved', task.id, task.filePath);
  }

  /**
   * 更新任务的若干字段。只替换/插入/删除对应 token，其余字节原样保留。
   * 写回前重新读文件做三重匹配；不匹配抛 TaskConflictError。
   *
   * `expectedRaw` 由调用方（视图 / UI 交互）传入用户手里的原文；缺省时退回
   * 索引记录的「上一次交给调用方的原文」，仍不是刚被外部事件刷新的 raw。
   */
  async updateTask(id: string, patch: TaskLinePatch, expectedRaw?: string): Promise<Task> {
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(() => this.applyUpdateTask(id, patch, expectedRaw)),
    );
  }

  /**
   * 批量更新多条任务（M6-4 批量结转用）。
   *
   * 与逐条 `updateTask` 的区别：
   * 1. **先全部定位、再统一落盘**：任何一条冲突都在写第一个字节之前抛出，
   *    不会出现「前 3 条结转了、第 4 条冲突」的半批状态；
   * 2. 同一文件只写一次（批量结转通常集中在少数文件）；
   * 3. 整批共享**一条**撤销记录，用户点一次「撤销上一次写回」回到批量之前。
   *
   * 语义与单条一致：只替换补丁涉及的 token，其余字节原样保留；幂等项不落盘。
   */
  async updateTasks(
    updates: ReadonlyArray<{ id: string; patch: TaskLinePatch; expectedRaw?: string }>,
  ): Promise<Task[]> {
    if (!updates.length) return [];
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(() => this.applyUpdateTasks(updates)),
    );
  }

  private async applyUpdateTasks(
    updates: ReadonlyArray<{ id: string; patch: TaskLinePatch; expectedRaw?: string }>,
  ): Promise<Task[]> {
    // ---- 1) 先全部定位并算好新行，任何冲突都在写盘前抛出 ----
    const planned: Array<{
      task: Task;
      line: number;
      before: string;
      after: string;
    }> = [];
    const contents = new Map<string, string>();

    for (const update of updates) {
      const task = this.tasks.get(this.resolveTaskId(update.id));
      if (!task) throw new TaskConflictError('line-moved', update.id, '');
      if (!this.port.exists(task.filePath)) {
        throw new TaskConflictError('file-missing', update.id, task.filePath);
      }
      let content = contents.get(task.filePath);
      if (content === undefined) {
        content = await this.port.read(task.filePath);
        contents.set(task.filePath, content);
      }
      const expected = update.expectedRaw ?? this.baselineFor(task);
      const located = this.locate(content, task, expected);
      if (!fileLineMatches(content, located.line, expected)) {
        throw new TaskConflictError('content-changed', update.id, task.filePath);
      }
      const after = applyTaskPatch(located.raw, update.patch);
      if (!isTaskLine(after)) {
        throw new TaskConflictError(
          'content-changed',
          update.id,
          task.filePath,
          '写回结果不是合法任务行',
        );
      }
      // 同一文件内两批更新落到同一行：说明更新清单自己重复了，拒绝而不是后写覆盖先写。
      if (planned.some((item) => item.task.filePath === task.filePath && item.line === located.line)) {
        throw new TaskConflictError('ambiguous', update.id, task.filePath);
      }
      planned.push({ task, line: located.line, before: located.raw, after });
    }

    // ---- 2) 按文件合并写入 ----
    const byFile = new Map<string, Array<{ line: number; after: string }>>();
    for (const item of planned) {
      if (item.after === item.before) continue;
      if (!byFile.has(item.task.filePath)) byFile.set(item.task.filePath, []);
      byFile.get(item.task.filePath)!.push({ line: item.line, after: item.after });
    }
    const steps: UndoStep[] = [];
    for (const [filePath, edits] of byFile) {
      let next = contents.get(filePath) ?? (await this.port.read(filePath));
      // 倒序替换：即使将来改成会改变行数的编辑，行号也不会互相踩。
      for (const edit of [...edits].sort((a, b) => b.line - a.line)) {
        next = replaceLine(next, edit.line, edit.after);
      }
      await this.port.write(filePath, next);
      for (const edit of edits) {
        const item = planned.find(
          (candidate) => candidate.task.filePath === filePath && candidate.line === edit.line,
        );
        if (!item) continue;
        steps.push({ filePath, line: edit.line, before: item.before, after: edit.after });
      }
    }

    // ---- 3) 刷新索引并整批记一条撤销 ----
    const refreshed = planned.map((item) =>
      this.rememberBaseline(this.refreshTaskAfterWrite(item.task, item.line, item.after)),
    );
    if (steps.length) {
      this.pushUndo({
        taskId: refreshed[0]?.id ?? '',
        filePath: refreshed[0]?.filePath ?? '',
        line: steps[0].line,
        before: steps[0].before,
        after: steps[0].after,
        at: this.now().getTime(),
        steps,
      });
      for (const task of refreshed) this.queueChange({ type: 'update', taskId: task.id });
    }
    return refreshed;
  }

  /**
   * 把一条任务移到另一个文件（M6-2 移出收件箱用）。
   *
   * 一次写操作里完成「目标文件追加 + 源文件删行」，并记**一条**可整批撤销的记录：
   * 撤销时删掉目标行、把原行还回源文件。不用「先删再建」两笔：那样中途失败会让
   * 任务凭空消失，也会让撤销只回退一半。
   *
   * `patch` 可选，用于「改字段 + 移动」一次完成（当前 UI 不做隐式移动，
   * 但写回层保留能力，测试与后续显式动作可复用）。
   */
  async moveTask(
    id: string,
    targetPath: string,
    patch?: TaskLinePatch,
    expectedRaw?: string,
  ): Promise<Task> {
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(() => this.applyMoveTask(id, targetPath, patch, expectedRaw)),
    );
  }

  private async applyMoveTask(
    id: string,
    targetPath: string,
    patch?: TaskLinePatch,
    expectedRaw?: string,
  ): Promise<Task> {
    const task = this.tasks.get(this.resolveTaskId(id));
    if (!task) throw new TaskConflictError('line-moved', id, '');
    const target = normalizeVaultPath(targetPath);
    if (!target) throw new Error('目标路径不能为空');
    if (!this.port.exists(task.filePath)) {
      throw new TaskConflictError('file-missing', id, task.filePath);
    }
    if (target === task.filePath) {
      return this.applyUpdateTask(id, patch ?? {}, expectedRaw);
    }

    const source = await this.port.read(task.filePath);
    const expected = expectedRaw ?? this.baselineFor(task);
    const located = this.locate(source, task, expected);
    const nextLine = patch ? applyTaskPatch(located.raw, patch) : located.raw;
    if (!isTaskLine(nextLine)) {
      throw new TaskConflictError('content-changed', id, task.filePath, '移动结果不是合法任务行');
    }

    // 目标文件里已经有同文的一行：移动后行号 id 仍不同，但之后的写回会因为
    // 全文匹配不唯一被拒绝（locate 的既有契约）。这里提前拦住，别制造这种文件。
    const targetContent = this.port.exists(target) ? await this.port.read(target) : '';
    const duplicate = scanTaskLines(targetContent).some((item) => item.raw === nextLine);
    if (duplicate) {
      throw new TaskConflictError(
        'ambiguous',
        id,
        target,
        `目标文件中已有一模一样的任务行：${target}`,
      );
    }

    const nextTargetContent = appendLine(targetContent, nextLine);
    await this.port.write(target, nextTargetContent);
    await this.port.write(task.filePath, removeLine(source, located.line));

    // 目标行号：按真实扫描结果算（文件可能有 frontmatter / 围栏代码块）
    const scanned = scanTaskLines(nextTargetContent)
      .filter((item) => item.raw === nextLine)
      .map((item) => item.line);
    const targetLine = scanned.length ? scanned[scanned.length - 1] : countLines(nextTargetContent) - 1;

    // 源文件索引：删掉这条，并把同文件后续任务的行号 / id 立即前移。
    this.tasks.delete(task.id);
    this.baselines.delete(task.id);
    this.idsByPath.get(task.filePath)?.delete(task.id);
    this.shiftTasksAfterLineRemoval(task.filePath, located.line);

    const moved = this.rememberBaseline(
      toTask(target, targetLine, parseTaskLine(nextLine), this.fileMtime(target)),
    );
    // 目标文件被扫描规则排除时，任务已经写进磁盘，但不能进入索引（否则会
    // 从「排除范围」漏回列表与写回候选）。等规则放开后由 rebuild 收录。
    if (this.isScanned(target)) {
      this.tasks.set(moved.id, moved);
      if (!this.idsByPath.has(target)) this.idsByPath.set(target, new Set());
      this.idsByPath.get(target)!.add(moved.id);
    }
    this.bumpSnapshotVersion();
    this.markCacheDirty();

    this.pushUndo({
      taskId: moved.id,
      filePath: target,
      line: targetLine,
      before: '',
      after: nextLine,
      at: this.now().getTime(),
      move: {
        from: task.filePath,
        raw: located.raw,
        fromLine: located.line,
        nextRaw: lineAt(source, located.line + 1),
      },
    });

    this.queueChange({ type: 'delete', taskId: id });
    if (this.isScanned(target)) this.queueChange({ type: 'create', taskId: moved.id });
    return moved;
  }



  private async applyUpdateTask(
    id: string,
    patch: TaskLinePatch,
    expectedRaw?: string,
  ): Promise<Task> {
    const resolvedId = this.resolveTaskId(id);
    const task = this.tasks.get(resolvedId);
    if (!task) throw new TaskConflictError('line-moved', id, '');
    if (!this.port.exists(task.filePath)) {
      throw new TaskConflictError('file-missing', id, task.filePath);
    }
    const expected = expectedRaw ?? this.baselineFor(task);
    const content = await this.port.read(task.filePath);
    const located = this.locate(content, task, expected);
    if (!fileLineMatches(content, located.line, expected)) {
      // 双重保险：locate 之后文件又被改（同步读，一般不会发生）
      throw new TaskConflictError('content-changed', id, task.filePath);
    }

    let nextLine = applyTaskPatch(located.raw, patch);
    if (!isTaskLine(nextLine)) {
      throw new TaskConflictError('content-changed', id, task.filePath, '写回结果不是合法任务行');
    }
    if (nextLine === located.raw) {
      return this.rememberBaseline(this.refreshTaskAfterWrite(task, located.line, nextLine));
    }

    this.pushUndo({
      taskId: id,
      filePath: task.filePath,
      line: located.line,
      before: located.raw,
      after: nextLine,
      at: this.now().getTime(),
    });

    const nextContent = replaceLine(content, located.line, nextLine);
    await this.port.write(task.filePath, nextContent);

    const refreshed = this.refreshTaskAfterWrite(task, located.line, nextLine);
    this.rememberBaseline(refreshed);
    this.queueChange({ type: 'update', taskId: refreshed.id });
    return refreshed;
  }

  /** 删除任务行（只删这一行，不碰文件其它内容）。 */
  async removeTask(id: string, expectedRaw?: string): Promise<void> {
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(() => this.applyRemoveTask(id, expectedRaw)),
    );
  }

  private async applyRemoveTask(id: string, expectedRaw?: string): Promise<void> {
    const resolvedId = this.resolveTaskId(id);
    const task = this.tasks.get(resolvedId);
    if (!task) throw new TaskConflictError('line-moved', id, '');
    if (!this.port.exists(task.filePath)) {
      throw new TaskConflictError('file-missing', id, task.filePath);
    }
    const expected = expectedRaw ?? this.baselineFor(task);
    const content = await this.port.read(task.filePath);
    const located = this.locate(content, task, expected);
    this.pushUndo({
      taskId: id,
      filePath: task.filePath,
      line: located.line,
      before: located.raw,
      after: '',
      at: this.now().getTime(),
    });
    await this.port.write(task.filePath, removeLine(content, located.line));
    this.tasks.delete(task.id);
    this.baselines.delete(task.id);
    this.idsByPath.get(task.filePath)?.delete(task.id);
    this.shiftTasksAfterLineRemoval(task.filePath, located.line);
    this.markCacheDirty();
    this.queueChange({ type: 'delete', taskId: id });
  }

  /**
   * 删除某一行后，立刻把同文件位于其后方的任务行号前移 1，并同步更新
   * 行号型 id（`path#L<n>`；有块引用的任务 id 仍按块引用）。
   *
   * 不能只等文件事件触发的异步重索引：删完立刻 `list()` / 下一次写回时，
   * 索引里的行号与 id 也必须已经指向磁盘上的真实位置。
   */
  private shiftTasksAfterLineRemoval(filePath: string, removedLine: number): void {
    const affected = [...this.tasks.values()]
      .filter((task) => task.filePath === filePath && task.line > removedLine)
      .sort((a, b) => a.line - b.line);
    for (const task of affected) {
      const oldId = task.id;
      const baseline = this.baselines.get(oldId);
      this.tasks.delete(oldId);
      this.baselines.delete(oldId);
      this.idsByPath.get(filePath)?.delete(oldId);
      const line = task.line - 1;
      const nextId = task.blockId ? oldId : `${filePath}#L${line + 1}`;
      this.tasks.set(nextId, { ...task, id: nextId, line });
      if (baseline !== undefined) this.baselines.set(nextId, baseline);
      if (!this.idsByPath.has(filePath)) this.idsByPath.set(filePath, new Set());
      this.idsByPath.get(filePath)!.add(nextId);
      if (nextId !== oldId) {
        for (const [alias, targetId] of this.idAliases) {
          if (targetId === oldId) this.idAliases.set(alias, nextId);
        }
        this.idAliases.set(oldId, nextId);
      }
    }
    if (affected.length) this.bumpSnapshotVersion();
    this.markCacheDirty();
  }

  /** 追加一行任务到指定文件（文件不存在时创建）。 */
  async appendTask(filePath: string, line: string): Promise<Task> {
    if (!isTaskLine(line)) throw new Error('不是合法的任务行');
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(async () => {
        let content = '';
      if (this.port.exists(filePath)) content = await this.port.read(filePath);
      const nextContent = appendLine(content, line);
      await this.port.write(filePath, nextContent);
      // 用真实扫描结果算行号：内容里可能有 frontmatter / 围栏代码块，
      // 直接按换行数推算会偏移，导致新任务 id 指向错误的行。
      // 追加行在文件末尾，若有同文重复行取最后一个。
      const scanned = scanTaskLines(nextContent)
        .filter((item) => item.raw === line)
        .map((item) => item.line);
      const resolved = scanned.length
        ? scanned[scanned.length - 1]
        : countLines(nextContent) - 1;
      const parsed = parseTaskLine(line);
      const task = toTask(filePath, resolved, parsed, this.fileMtime(filePath));
      // 目标文件被排除时只落盘、不进索引；它不应出现在任何任务列表里。
      if (this.isScanned(filePath)) {
        this.tasks.set(task.id, task);
        this.rememberBaseline(task);
        if (!this.idsByPath.has(filePath)) this.idsByPath.set(filePath, new Set());
        this.idsByPath.get(filePath)?.add(task.id);
        this.bumpSnapshotVersion();
        this.queueChange({ type: 'create', taskId: task.id });
      }
      this.markCacheDirty();
      return task;
      }),
    );
  }

  private refreshTaskAfterWrite(previous: Task, line: number, raw: string): Task {
    const parsed = parseTaskLine(raw);
    const next = toTask(previous.filePath, line, parsed, this.fileMtime(previous.filePath));
    if (parsed.blockId?.id) {
      this.tasks.delete(previous.id);
      this.baselines.delete(previous.id);
      this.idsByPath.get(previous.filePath)?.delete(previous.id);
      this.tasks.set(next.id, next);
      if (!this.idsByPath.has(previous.filePath)) {
        this.idsByPath.set(previous.filePath, new Set());
      }
      this.idsByPath.get(previous.filePath)?.add(next.id);
      if (next.id !== previous.id) {
        for (const [alias, targetId] of this.idAliases) {
          if (targetId === previous.id) this.idAliases.set(alias, next.id);
        }
        this.idAliases.set(previous.id, next.id);
        this.queueChange({ type: 'update', taskId: next.id });
      }
      this.bumpSnapshotVersion();
      this.markCacheDirty();
      return next;
    }
    this.tasks.set(previous.id, { ...next, id: previous.id });
    this.bumpSnapshotVersion();
    this.markCacheDirty();
    return this.tasks.get(previous.id)!;
  }

  // ---- 撤销 ----

  private pushUndo(entry: UndoEntry): void {
    this.undoStack.push(entry);
    while (this.undoStack.length > this.undoLimit) this.undoStack.shift();
  }

  /** 最近一条可撤销记录。 */
  peekUndo(): UndoEntry | null {
    return this.undoStack.length ? this.undoStack[this.undoStack.length - 1] : null;
  }

  get undoSize(): number {
    return this.undoStack.length;
  }

  /**
   * 撤销最近一次写回。若文件当前行与撤销记录不符（又被改过）则拒绝，保持栈不变。
   */
  async undo(): Promise<UndoEntry> {
    return this.enqueueWrite(() =>
      this.withAsyncChangeBatch(() => this.applyUndo()),
    );
  }

  private async applyUndo(): Promise<UndoEntry> {
    const entry = this.undoStack[this.undoStack.length - 1];
    if (!entry) throw new Error('没有可撤销的写回');
    if (entry.steps?.length) return this.applyBatchUndo(entry);

    // 移出收件箱：目标行删除 + 原行还回源文件，两笔必须一起做。
    if (entry.move) return this.applyMoveUndo(entry);

    if (!this.port.exists(entry.filePath)) {
      throw new TaskConflictError('file-missing', entry.taskId, entry.filePath);
    }
    const content = await this.port.read(entry.filePath);
    let target: number | null = null;
    const atLine = lineAt(content, entry.line);
    if (atLine === entry.after) target = entry.line;
    else if (!entry.after) target = null;
    else if (atLine === entry.before) {
      // 已经是撤销后的状态：直接出栈，避免重复撤销
      this.undoStack.pop();
      return entry;
    }
    if (target === null && entry.after) {
      let occurrences = 0;
      let foundLine = -1;
      let cursor = 0;
      let index = 0;
      while (cursor <= content.length) {
        const end = content.indexOf('\n', cursor);
        const lineEnd = end < 0 ? content.length : end;
        const raw = content.slice(cursor, lineEnd).replace(/\r$/, '');
        if (raw === entry.after) {
          occurrences++;
          foundLine = index;
        }
        if (end < 0) break;
        cursor = end + 1;
        index++;
      }
      if (occurrences !== 1) {
        throw new TaskConflictError('ambiguous', entry.taskId, entry.filePath);
      }
      target = foundLine;
    }

    let restored: string;
    if (!entry.after) {
      restored = appendLine(content, entry.before);
    } else if (target !== null) {
      restored = replaceLine(content, target, entry.before);
    } else {
      throw new TaskConflictError('line-moved', entry.taskId, entry.filePath);
    }
    await this.port.write(entry.filePath, restored);
    this.undoStack.pop();
    // 撤销也是插件自己的写回：刷新基准，之后按恢复后的行继续操作。
    this.baselines.delete(entry.taskId);
    await this.reindexFile(entry.filePath);
    return entry;
  }

  /** 撤销「移出收件箱」：删掉目标行，把原行追加回源文件。 */
  private async applyMoveUndo(entry: UndoEntry): Promise<UndoEntry> {
    const move = entry.move!;
    if (!this.port.exists(entry.filePath)) {
      throw new TaskConflictError('file-missing', entry.taskId, entry.filePath);
    }
    const targetContent = await this.port.read(entry.filePath);
    const atLine = lineAt(targetContent, entry.line);
    if (atLine !== entry.after) {
      const occurrences = scanTaskLines(targetContent).filter((item) => item.raw === entry.after);
      if (occurrences.length !== 1) {
        throw new TaskConflictError('ambiguous', entry.taskId, entry.filePath);
      }
      entry.line = occurrences[0].line;
    }
    const sourceContent = this.port.exists(move.from) ? await this.port.read(move.from) : '';
    // 源文件里已经有这一行（用户手动搬回来过）：不再重复写一行。
    const alreadyThere = scanTaskLines(sourceContent).some((item) => item.raw === move.raw);
    await this.port.write(entry.filePath, removeLine(targetContent, entry.line));
    if (!alreadyThere) {
      await this.port.write(move.from, this.restoreMovedLine(sourceContent, move));
    }
    this.undoStack.pop();
    this.baselines.delete(entry.taskId);
    await this.reindexFile(entry.filePath);
    if (!alreadyThere) await this.reindexFile(move.from);
    return entry;
  }

  /**
   * 整批撤销：一次性把每一行都还原。
   *
   * 先把所有文件读完、全部定位成功再写盘——中途发现某一行被外部改过时，
   * 一个字节都不写，撤销栈也保持原样（与单条撤销的契约一致）。
   */
  private async applyBatchUndo(entry: UndoEntry): Promise<UndoEntry> {
    const steps = entry.steps ?? [];
    const contents = new Map<string, string>();
    const plans: Array<{ filePath: string; line: number; restored: string }> = [];

    for (const step of steps) {
      if (!step.after) continue; // 批量写回不新增行，防御性跳过
      if (!this.port.exists(step.filePath)) {
        throw new TaskConflictError('file-missing', entry.taskId, step.filePath);
      }
      let content = contents.get(step.filePath);
      if (content === undefined) {
        content = await this.port.read(step.filePath);
        contents.set(step.filePath, content);
      }
      const atLine = lineAt(content, step.line);
      if (atLine === step.before) continue; // 已经是撤销后的状态
      let target: number | null = atLine === step.after ? step.line : null;
      if (target === null) {
        const occurrences = scanTaskLines(content).filter((item) => item.raw === step.after);
        if (occurrences.length !== 1) {
          throw new TaskConflictError('ambiguous', entry.taskId, step.filePath);
        }
        target = occurrences[0].line;
      }
      plans.push({ filePath: step.filePath, line: target, restored: step.before });
    }

    if (!plans.length) {
      this.undoStack.pop();
      return entry;
    }

    for (const [filePath, content] of contents) {
      let next = content;
      for (const plan of plans.filter((item) => item.filePath === filePath)) {
        next = replaceLine(next, plan.line, plan.restored);
      }
      if (next !== content) await this.port.write(filePath, next);
    }

    this.undoStack.pop();
    // 撤销也是插件自己的写回：清掉这批任务旧的行原文基准，下次 list 会重新记录。
    for (const task of [...this.tasks.values()]) {
      if (steps.some((step) => step.filePath === task.filePath && step.after === task.raw)) {
        this.baselines.delete(task.id);
      }
    }
    for (const filePath of contents.keys()) await this.reindexFile(filePath);
    return entry;
  }

  /**
   * 把移出去的那一行放回源文件。
   *
   * 原位置仍对得上（`fromLine` 处还是当时紧随其后的那一行）就插回去，
   * 否则退化为追加到末尾：文件被外部改过时，猜位置比位置不准更糟。
   */
  private restoreMovedLine(sourceContent: string, move: NonNullable<UndoEntry['move']>): string {
    const fromLine = move.fromLine;
    if (typeof fromLine === 'number' && fromLine >= 0) {
      const nextRaw = move.nextRaw ?? null;
      const at = lineAt(sourceContent, fromLine);
      const stillSamePlace =
        nextRaw === null
          ? at === null || (fromLine <= countLines(sourceContent) && at === '')
          : at === nextRaw;
      if (stillSamePlace) return insertLine(sourceContent, fromLine, move.raw);
    }
    return appendLine(sourceContent, move.raw);
  }
}

/** 双重校验：指定行号处的内容是否仍等于期望原行。 */
function fileLineMatches(content: string, line: number, expected: string): boolean {
  const raw = lineAt(content, line);
  return raw !== null && raw === expected;
}
