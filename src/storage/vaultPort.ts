/**
 * Vault 端口：存储层与 Obsidian 之间唯一的缝。
 *
 * 为什么需要它：写回安全、索引、增量更新这些逻辑必须能用内存 vault 测试，
 * 而 vitest 里没有 Obsidian 运行时。`ObsidianVaultPort` 是真实适配器，
 * 测试里用 `MemoryVaultPort`（tests/helpers/memoryVault.ts）走同一套接口。
 *
 * 说明：本文件只 import 类型；测试环境用 `dev/obsidian-shim.ts` 顶替
 * `obsidian`，不会触发 `app` 未定义的错误。
 */
import type { App, CachedMetadata, EventRef, TAbstractFile, TFile } from 'obsidian';

/**
 * 把库内抽象条目收窄成文件。
 *
 * `TFile` 带 `extension`，文件夹没有；预览 / 测试宿主的文件对象也是这个形状，
 * 所以用结构判断而不是 `instanceof`，两种宿主都能工作。
 */
function isTFileLike(file: TAbstractFile | null | undefined): file is TFile {
  return Boolean(file) && typeof (file as { extension?: unknown }).extension === 'string';
}

/** 文件清单条目：路径、修改时间与文件大小（用于增量 / 温缓存比对）。 */
export interface VaultFileInfo {
  path: string;
  mtime: number;
  /** 磁盘文件字节数；旧端口可能不提供，按 0 处理。 */
  size?: number;
}

/** 解析后的 frontmatter（值保持 YAML 原始类型）。 */
export type FrontMatterRecord = Record<string, unknown>;

/** 文件事件种类。 */
export type VaultFileEvent = 'modify' | 'create' | 'delete' | 'rename';

/** 元数据事件（metadataCache 'changed'）。 */
export interface MetadataChange {
  path: string;
  metadata: CachedMetadata | null;
}

/** 取消订阅函数。 */
export type VaultUnsubscribe = () => void;

/**
 * 存储层依赖的全部 vault 能力。刻意保持小：多一个方法，内存 mock 就多一份维护成本。
 */
export interface VaultPort {
  /** 列出全部 Markdown 文件（含 mtime）。 */
  listMarkdownFiles(): VaultFileInfo[];
  /**
   * 递归列出某个目录下的全部 Markdown 文件（可选）。
   *
   * `listMarkdownFiles()` 走 Obsidian 的 `vault.getMarkdownFiles()`，打开库时这份
   * 快照可能还没包含磁盘上已有的文件；生成循环实例前需要一份不依赖该快照的
   * 目录列举（真实实现走 `vault.adapter.list` 并递归子目录）。不实现时调用方
   * 保留快照结果。
   */
  listMarkdownFilesInFolder?(folder: string): Promise<VaultFileInfo[]>;
  /** 文件是否存在（`getAbstractFileByPath` 能看到 TFile）。 */
  exists(path: string): boolean;
  /** 读文本；文件不存在时抛错。 */
  read(path: string): Promise<string>;
  /**
   * 绕过 TFile 直接读磁盘文件（可选，真实实现走 `adapter.read`）。
   *
   * 只在 `read()` 抛错、或 `read()` 返回空内容而 `statDisk()` 显示 size > 0 时
   * 调用；不能把空 `cachedRead` 当成「这个文件确实没有任务」。
   */
  readDisk?(path: string): Promise<string>;
  /**
   * 绕过 TFile 直接取磁盘文件信息（可选，真实实现走 `adapter.stat`）。
   *
   * `size` 用来识别「内容为空但磁盘上明明有内容」的不可信缓存；文件不存在时
   * 返回 null。
   */
  statDisk?(path: string): Promise<{ size: number; mtime: number } | null>;
  /**
   * 绕过 vault 笔记索引直接写磁盘文件（可选，真实实现走 `adapter.write`）。
   * 用于插件目录内的温缓存 `index-cache.json`，不触发笔记事件。
   */
  writeDisk?(path: string, data: string): Promise<void>;
  /**
   * 重命名 / 替换磁盘文件（可选，真实实现走 `adapter.rename`）。
   * 温缓存优先写 `index-cache.json.tmp` 再重命名，避免半截 JSON；
   * 不提供时调用方安静退回直接 `writeDisk`。
   */
  renameDisk?(from: string, to: string): Promise<void>;
  /**
   * 单文件 stat（可选）。用于事件重索引时 O(1) 判断签名是否变化，
   * 避免为了找一个文件的 mtime/size 而线性扫全库清单。
   */
  statFile?(path: string): Promise<VaultFileInfo | null>;
  /** 覆盖写；文件不存在时按 Obsidian 语义创建。 */
  write(path: string, data: string): Promise<void>;
  /** 在文件末尾追加（自动补换行）；文件不存在时创建。 */
  append(path: string, data: string): Promise<void>;
  /** 确保目录存在（逐级创建）。 */
  ensureFolder(path: string): Promise<void>;
  /** 读取 frontmatter；没有 frontmatter 时返回空对象。 */
  readFrontMatter(path: string): Promise<FrontMatterRecord>;
  /** 原子更新 frontmatter（真实实现用 processFrontMatter）。 */
  updateFrontMatter(path: string, mutate: (frontMatter: FrontMatterRecord) => void): Promise<void>;
  /** 移入系统回收站，绝不永久删除。 */
  trash(path: string): Promise<void>;
  /** 文件的 metadataCache；没有缓存时返回 null。 */
  getMetadata(path: string): CachedMetadata | null;
  /** 订阅文件修改/创建/删除/重命名。 */
  onFileEvent(listener: (event: VaultFileEvent, path: string, oldPath?: string) => void): VaultUnsubscribe;
  /** 订阅 metadataCache 变化（含删除）。 */
  onMetadataChange(listener: (change: MetadataChange) => void): VaultUnsubscribe;
  /**
   * metadataCache 是否已完成初始解析（可选）。
   *
   * `listItems: []` 既可能是「文件里没有任务」，也可能是「缓存还没解析这个文件」。
   * 未解析完时空数组必须回退内容扫描，否则整库会扫出 0 条任务（M6 基线实测）。
   * 实现方只能以真正的 `resolved` 为准，不能用 `workspace.layoutReady` 代替：
   * 官方宿主上 layoutReady 成立时 metadataCache 可能仍在解析。
   * 不实现此方法（内存 mock / 第三方端口）时按「已就绪」处理。
   */
  metadataSettled?(): boolean;
  /**
   * metadataCache 是否已完成初始解析（可选，性能优化用）。
   *
   * `listMarkdownFiles()` 走 `vault.getMarkdownFiles()`，打开库早期快照可能漏文件；
   * 当 metadataCache 已经 resolved 且快照非空时，文件清单可信，无需再递归走
   * `listMarkdownFilesInFolder`（adapter.list）。未实现该方法的测试端口仍走目录直列兜底。
   */
  isMetadataResolved?(): boolean;
  /**
   * 订阅「初始解析完成」（可选）。宿主只在 onload 之后才收到 `resolved` 事件，
   * 因此这里要求的是**之后**这一次；已经就绪时实现方应立即回调订阅者。
   */
  onMetadataResolved?(listener: () => void): VaultUnsubscribe;
  /** 释放端口自己注册的宿主监听（可选）。 */
  dispose?(): void;
}

/** 是否以 .md 结尾（大小写不敏感）。 */
export function isMarkdownPath(path: string): boolean {
  return /\.md$/i.test(path);
}

/** 把路径拆成目录与文件名。 */
export function splitPath(path: string): { dir: string; name: string } {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf('/');
  if (index < 0) return { dir: '', name: normalized };
  return { dir: normalized.slice(0, index), name: normalized.slice(index + 1) };
}

/** 规整路径：去掉首尾 `/`，把 `\\` 转成 `/`，合并重复斜杠。 */
export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

/** 确保以 .md 结尾。 */
export function withMarkdownExt(path: string): string {
  return isMarkdownPath(path) ? path : `${path}.md`;
}

/** 判断 `child` 是否在 `parent` 目录下（parent 为空表示 vault 根）。 */
export function isUnderFolder(path: string, parent: string): boolean {
  const folder = normalizePath(parent);
  const normalized = normalizePath(path);
  if (!folder) return true;
  return normalized === folder || normalized.startsWith(`${folder}/`);
}

/**
 * 真实 Obsidian 适配器：实现全部 VaultPort 方法。
 * 只允许在插件运行时（有 App）里构造。
 */
export class ObsidianVaultPort implements VaultPort {
  private readonly disposers: VaultUnsubscribe[] = [];
  /** metadataCache 是否已经发过 `resolved`。 */
  private metadataResolved = false;
  private readonly resolvedListeners = new Set<() => void>();

  constructor(private readonly app: App) {
    // `resolved` 只发一次；构造时先挂上监听。listener 真正触发前不能把
    // `layoutReady` 当成「metadataCache 已解析完所有文件」——官方宿主上
    // layoutReady 成立时仍在 Loading workspace，空 `listItems` 只是还没解析。
    try {
      const ref: EventRef = this.app.metadataCache.on('resolved', () => {
        this.markResolved();
      });
      this.disposers.push(() => this.app.metadataCache.offref(ref));
    } catch {
      // 老宿主 / 测试替身没有 resolved 事件：保持 false，索引一律走内容兜底。
    }
  }

  private markResolved(): void {
    if (this.metadataResolved) return;
    this.metadataResolved = true;
    for (const listener of [...this.resolvedListeners]) {
      try {
        listener();
      } catch {
        // 订阅方自己的错误不能影响端口
      }
    }
  }

  metadataSettled(): boolean {
    // 只认真正的 `resolved`。`workspace.layoutReady` 在官方 1.15.1 上会早于
    // metadataCache 完成首轮解析，用它兜底会把偏小的空缓存当成「已就绪」。
    return this.metadataResolved;
  }

  isMetadataResolved(): boolean {
    // 官方宿主暴露 metadataCache.resolved；测试替身 / 老宿主没有该字段时
    // 退回自己监听到的 resolved 事件标记。
    const cache = this.app.metadataCache as { resolved?: unknown } | undefined;
    if (typeof cache?.resolved === 'boolean') return cache.resolved;
    return this.metadataResolved;
  }

  onMetadataResolved(listener: () => void): VaultUnsubscribe {
    // 已经 resolved 的端口立即回调，调用方不必再等一个不会再发的事件。
    if (this.metadataResolved) {
      try {
        listener();
      } catch {
        // 订阅方自己的错误不能影响端口
      }
      return () => {};
    }
    this.resolvedListeners.add(listener);
    return () => {
      this.resolvedListeners.delete(listener);
    };
  }

  dispose(): void {
    for (const off of this.disposers.splice(0)) {
      try {
        off();
      } catch {
        // 宿主已经卸载时 offref 可能抛错，忽略
      }
    }
    this.resolvedListeners.clear();
  }

  private get vault() {
    return this.app.vault;
  }

  listMarkdownFiles(): VaultFileInfo[] {
    return this.vault.getMarkdownFiles().map((file) => ({
      path: file.path,
      mtime: file.stat?.mtime ?? 0,
      size: file.stat?.size ?? 0,
    }));
  }

  /**
   * 绕过 `getMarkdownFiles()` 快照，直接递归列目录。
   *
   * 打开库刚 layoutReady 时 `getMarkdownFiles()` 可能漏掉已经在磁盘上的规则
   *（正式窗口里中文名 `每日站会.md` 就被漏过一次），并且只列 Tend 根下一层会
   * 漏掉子目录里的任务。`adapter.list` 直接读目录，这里递归走完全部子目录，
   * 任务索引与自动路径据此补齐文件清单。
   */
  async listMarkdownFilesInFolder(folder: string): Promise<VaultFileInfo[]> {
    const normalized = normalizePath(folder);
    if (!normalized) return [];
    const result: VaultFileInfo[] = [];
    const pending = [normalized];
    while (pending.length > 0) {
      const current = pending.pop() as string;
      try {
        const listing = await this.vault.adapter.list(current);
        for (const path of listing.files) {
          if (!isMarkdownPath(path)) continue;
          const file = this.vault.getAbstractFileByPath(path);
          result.push({
            path,
            mtime: isTFileLike(file) ? file.stat.mtime : 0,
            size: isTFileLike(file) ? file.stat.size : 0,
          });
        }
        // 子目录也要走完：只列根目录一层会漏掉「项目 / 循环 / 日志」里的任务。
        for (const child of listing.folders) pending.push(child);
      } catch {
        // 某个子目录读不到时保留已经列到的文件；调用方仍能按这份清单工作。
      }
    }
    return result;
  }

  exists(path: string): boolean {
    const normalized = normalizePath(path);
    return Boolean(this.vault.getAbstractFileByPath(normalized));
  }

  async statDisk(path: string): Promise<{ size: number; mtime: number } | null> {
    try {
      const stat = await this.vault.adapter.stat(normalizePath(path));
      return stat ? { size: stat.size, mtime: stat.mtime } : null;
    } catch {
      return null;
    }
  }

  async readDisk(path: string): Promise<string> {
    return this.vault.adapter.read(normalizePath(path));
  }

  async writeDisk(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    await this.ensureDiskFolder(normalized);
    await this.vault.adapter.write(normalized, data);
  }

  private async ensureDiskFolder(normalizedPath: string): Promise<void> {
    const dir = splitPath(normalizedPath).dir;
    if (!dir) return;
    try {
      let current = '';
      for (const segment of dir.split('/')) {
        current = current ? `${current}/${segment}` : segment;
        if (!(await this.vault.adapter.exists(current))) {
          await this.vault.adapter.mkdir(current);
        }
      }
    } catch {
      // 父目录已存在或宿主不提供 exists/mkdir 时继续尝试写入。
    }
  }

  async renameDisk(from: string, to: string): Promise<void> {
    const normalizedFrom = normalizePath(from);
    const normalizedTo = normalizePath(to);
    await this.ensureDiskFolder(normalizedTo);
    await this.vault.adapter.rename(normalizedFrom, normalizedTo);
  }

  async statFile(path: string): Promise<VaultFileInfo | null> {
    const normalized = normalizePath(path);
    const cached = this.vault.getAbstractFileByPath(normalized);
    if (
      isTFileLike(cached) &&
      cached.stat &&
      typeof cached.stat.mtime === 'number' &&
      typeof cached.stat.size === 'number'
    ) {
      return { path: normalized, mtime: cached.stat.mtime, size: cached.stat.size };
    }
    try {
      const stat = await this.vault.adapter.stat(normalized);
      if (!stat) return null;
      return { path: normalized, mtime: stat.mtime, size: stat.size };
    } catch {
      return null;
    }
  }

  private getFile(path: string): TFile {
    const normalized = normalizePath(path);
    const file = this.vault.getAbstractFileByPath(normalized);
    if (!isTFileLike(file)) throw new Error(`文件不存在：${normalized}`);
    return file;
  }

  async read(path: string): Promise<string> {
    return this.vault.cachedRead(this.getFile(path));
  }

  async write(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    const file = this.vault.getAbstractFileByPath(normalized);
    if (file) {
      if (!isTFileLike(file)) throw new Error(`不是文件：${normalized}`);
      await this.vault.modify(file, data);
      return;
    }
    await this.ensureFolder(splitPath(normalized).dir);
    await this.vault.create(normalized, data);
  }

  async append(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    const file = this.vault.getAbstractFileByPath(normalized);
    const chunk = data.endsWith('\n') ? data : `${data}\n`;
    if (!file) {
      await this.write(normalized, chunk);
      return;
    }
    if (!isTFileLike(file)) throw new Error(`不是文件：${normalized}`);
    const current = await this.vault.cachedRead(file);
    const separator = current.length === 0 || current.endsWith('\n') ? '' : '\n';
    await this.vault.modify(file, `${current}${separator}${chunk}`);
  }

  async ensureFolder(path: string): Promise<void> {
    const normalized = normalizePath(path);
    if (!normalized) return;
    const segments = normalized.split('/');
    let current = '';
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (!this.vault.getAbstractFileByPath(current)) {
        await this.vault.createFolder(current);
      }
    }
  }

  async readFrontMatter(path: string): Promise<FrontMatterRecord> {
    const metadata = this.getMetadata(path);
    const cached = metadata?.frontmatter;
    // 缓存里已有真实字段才可信；空对象（常见于尚未解析完的文件）不能当成
    //「不是规则」，必须走直接读文件的退路。
    if (cached && Object.keys(cached).length > 0) return { ...cached };
    const content = await this.read(path);
    return extractFrontMatter(content);
  }

  async updateFrontMatter(
    path: string,
    mutate: (frontMatter: FrontMatterRecord) => void,
  ): Promise<void> {
    const file = this.getFile(path);
    await this.app.fileManager.processFrontMatter(file, (frontMatter: FrontMatterRecord) => {
      mutate(frontMatter);
    });
  }

  async trash(path: string): Promise<void> {
    const file = this.getAbstractFile(path);
    if (!file) return;
    // 统一走 FileManager.trashFile，遵循用户配置的「删除文件」偏好
    // （系统回收站 / Obsidian 回收站 / 永久删除），不再直接调用 Vault.trash。
    // trashFile 自 Obsidian 1.6.6 起提供，minAppVersion 现为 1.6.6。
    // 保留运行时特性检测守卫以兼容 mock / 测试环境，缺失时明确失败，不静默留下文件。
    if (typeof this.app.fileManager.trashFile === 'function') {
      await this.app.fileManager.trashFile(file);
      return;
    }
    throw new Error('FileManager.trashFile 需要 Obsidian 1.6.6 或更高版本');
  }

  private getAbstractFile(path: string): TAbstractFile | null {
    return this.app.vault.getAbstractFileByPath(normalizePath(path));
  }

  getMetadata(path: string): CachedMetadata | null {
    const file = this.vault.getAbstractFileByPath(normalizePath(path));
    if (!isTFileLike(file)) return null;
    return this.app.metadataCache.getFileCache(file) ?? null;
  }

  onFileEvent(
    listener: (event: VaultFileEvent, path: string, oldPath?: string) => void,
  ): VaultUnsubscribe {
    const refs = [
      this.vault.on('modify', (file: TAbstractFile) => listener('modify', file.path)),
      this.vault.on('create', (file: TAbstractFile) => listener('create', file.path)),
      this.vault.on('delete', (file: TAbstractFile) => listener('delete', file.path)),
      this.vault.on('rename', (file: TAbstractFile, oldPath: string) =>
        listener('rename', file.path, oldPath),
      ),
    ];
    return () => {
      for (const ref of refs) this.vault.offref(ref);
    };
  }

  onMetadataChange(listener: (change: MetadataChange) => void): VaultUnsubscribe {
    const ref = this.app.metadataCache.on('changed', (file: TFile, _data, cache: CachedMetadata) => {
      listener({ path: file.path, metadata: cache ?? null });
    });
    return () => this.app.metadataCache.offref(ref);
  }
}

// YAML frontmatter 的轻量解析：只在 metadataCache 未就绪时用。
// 支持 `key: value`、`key: "value"`、数字、布尔、以及行内数组 `[a, b]`。
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** 从文件内容里提取 frontmatter（纯函数）。 */
export function extractFrontMatter(content: string): FrontMatterRecord {
  const match = FRONTMATTER_RE.exec(content);
  if (!match) return {};
  const result: FrontMatterRecord = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$/.exec(line);
    if (!item) continue;
    const key = item[1];
    const rawValue = item[2].trim();
    result[key] = parseScalar(rawValue);
  }
  return result;
}

function parseScalar(rawValue: string): unknown {
  if (!rawValue) return '';
  if (
    (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
  ) {
    return rawValue.slice(1, -1);
  }
  if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
    return rawValue
      .slice(1, -1)
      .split(',')
      .map((part) => part.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  if (rawValue === 'true') return true;
  if (rawValue === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) return Number(rawValue);
  return rawValue;
}
