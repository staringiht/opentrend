/**
 * frontmatter 实体存储：项目 / 目标 / 便签 / 循环规则。
 *
 * 每类实体 = `<Tend 根目录>/<分类>/<名称>.md` 一篇笔记，字段全部写在 frontmatter，
 * 正文只放用户自己的内容（便签正文就是卡片文字）。
 *
 * 硬约束：
 * - 写入走 `VaultPort.updateFrontMatter`（真实实现在 Obsidian 里是
 *   `app.fileManager.processFrontMatter`），不自己拼 YAML 字符串；
 * - 删除走 `VaultPort.trash`（系统回收站），绝不 `vault.delete` 永久删除；
 * - 删除项目不动任何任务行：任务上的 `#项目/<slug>` 只是一个普通标签。
 */
import { isDateString, todayLocal } from './date';
import {
  isoTimestamp,
  noteFileStem,
  readString,
  safeFileName,
  slugify,
  unique,
} from './frontmatterFormat';
import type { FrontMatterRecord, VaultPort } from './vaultPort';
import { isMarkdownPath, normalizePath, withMarkdownExt } from './vaultPort';
import { createTimeSlicer } from './yieldToMain';

/** 实体分类。 */
export type EntityKind = 'project' | 'goal' | 'note' | 'recurrence';

/** 各分类的目录名与 `tend` 标记值。 */
export const ENTITY_FOLDERS: Readonly<Record<EntityKind, string>> = {
  project: '项目',
  goal: '目标',
  note: '便签',
  recurrence: '循环',
};

export const ENTITY_MARKERS: Readonly<Record<EntityKind, string>> = {
  project: 'project',
  goal: 'goal',
  note: 'note',
  recurrence: 'recurrence',
};

/** 一条 frontmatter 实体的通用形状。 */
export interface StoredEntity {
  /** 相对 vault 的路径。 */
  filePath: string;
  /** 文件名去扩展名。 */
  name: string;
  frontMatter: FrontMatterRecord;
}

export interface FrontmatterStoreOptions {
  port: VaultPort;
  /** Tend 根目录，默认 `Tend`。 */
  rootFolder: string;
  /** 时钟，测试可注入。 */
  now?: () => Date;
  /** 某类实体的单文件缓存失效时通知上层（仓储自己的派生缓存用）。 */
  onInvalidate?: (kind: EntityKind, path: string) => void;
}

/** 判断 frontmatter 是否属于某类实体。 */
export function isEntityKind(frontMatter: FrontMatterRecord, kind: EntityKind): boolean {
  const marker = readString(frontMatter.tend);
  return marker === ENTITY_MARKERS[kind];
}

export class FrontmatterStore {
  private readonly port: VaultPort;
  private readonly now: () => Date;
  private readonly onInvalidate?: (kind: EntityKind, path: string) => void;
  private rootFolder: string;
  /** 每类实体按文件路径缓存读到的实体（null 表示文件存在但不是该分类）。 */
  private readonly pathCaches = new Map<EntityKind, Map<string, StoredEntity | null>>();
  /** 每类实体的列表缓存；失效时只丢弃受影响分类。 */
  private readonly listCaches = new Map<EntityKind, StoredEntity[]>();
  /** 被文件 / metadata 事件标脏、等待下轮 list() 重算的分类。 */
  private readonly dirtyKinds = new Set<EntityKind>();
  /** 并发 list() 去重：同分类同时只跑一条加载链，多个调用方共享同一 Promise。 */
  private readonly inflightLists = new Map<EntityKind, Promise<StoredEntity[]>>();
  /** 每类失效代次：加载过程中若被事件标脏，完成后不写入陈旧列表缓存。 */
  private readonly kindGenerations = new Map<EntityKind, number>();
  /** 同波次共享全库文件清单（短 TTL，路径变更立即失效）。 */
  private snapshotCache: { paths: string[]; expiresAt: number } | null = null;
  private readonly disposers: Array<() => void> = [];
  private readonly listConcurrency = 12;
  private readonly snapshotTtlMs = 100;

  constructor(options: FrontmatterStoreOptions) {
    this.port = options.port;
    this.rootFolder = normalizePath(options.rootFolder || 'Tend');
    this.now = options.now ?? (() => new Date());
    this.onInvalidate = options.onInvalidate;
    this.disposers.push(
      this.port.onFileEvent((event, path, oldPath) => {
        // 任何可能改变文件清单的事件都让全库枚举缓存立即失效。
        this.invalidateSnapshot();
        if (event === 'rename' && oldPath) {
          this.invalidatePath(oldPath);
          this.invalidatePath(path);
          return;
        }
        this.invalidatePath(path);
      }),
    );
    this.disposers.push(
      this.port.onMetadataChange((change) => {
        this.invalidatePath(change.path);
      }),
    );
  }

  get root(): string {
    return this.rootFolder;
  }

  /** 改根目录后，后续路径都按新目录算；所有实体缓存清空。 */
  setRootFolder(root: string): void {
    this.rootFolder = normalizePath(root || 'Tend');
    this.pathCaches.clear();
    this.listCaches.clear();
    this.dirtyKinds.clear();
    this.inflightLists.clear();
    this.invalidateSnapshot();
    for (const kind of Object.keys(ENTITY_FOLDERS) as EntityKind[]) {
      this.kindGenerations.set(kind, (this.kindGenerations.get(kind) ?? 0) + 1);
    }
  }

  /** 释放事件订阅（仓储 dispose 时调用）。 */
  dispose(): void {
    this.inflightLists.clear();
    this.invalidateSnapshot();
    for (const off of this.disposers.splice(0)) {
      try {
        off();
      } catch {
        // 宿主已经卸载时取消订阅可能抛错，忽略。
      }
    }
  }

  /** 同步取出某类实体的缓存列表；未加载或已标脏时返回 null。 */
  peekList(kind: EntityKind): StoredEntity[] | null {
    if (this.dirtyKinds.has(kind)) return null;
    const cached = this.listCaches.get(kind);
    return cached ? cached.map(cloneEntity) : null;
  }

  private pathCache(kind: EntityKind): Map<string, StoredEntity | null> {
    let cache = this.pathCaches.get(kind);
    if (!cache) {
      cache = new Map();
      this.pathCaches.set(kind, cache);
    }
    return cache;
  }

  private kindForPath(path: string): EntityKind | null {
    const normalized = normalizePath(path);
    if (!normalized || !isMarkdownPath(normalized)) return null;
    for (const kind of Object.keys(ENTITY_FOLDERS) as EntityKind[]) {
      const folder = this.folderFor(kind);
      if (!normalized.startsWith(`${folder}/`)) continue;
      const rest = normalized.slice(folder.length + 1);
      if (rest.includes('/')) continue;
      return kind;
    }
    return null;
  }

  private markKindDirty(kind: EntityKind): void {
    this.dirtyKinds.add(kind);
    this.listCaches.delete(kind);
    this.kindGenerations.set(kind, (this.kindGenerations.get(kind) ?? 0) + 1);
  }

  private invalidateSnapshot(): void {
    this.snapshotCache = null;
  }

  /** 同波次共享的全库 Markdown 路径清单（短 TTL）。 */
  private snapshotPaths(): string[] {
    const now = Date.now();
    if (this.snapshotCache && now < this.snapshotCache.expiresAt) {
      return this.snapshotCache.paths;
    }
    const paths = this.port.listMarkdownFiles().map((file) => file.path);
    this.snapshotCache = { paths, expiresAt: now + this.snapshotTtlMs };
    return paths;
  }

  private invalidatePath(path: string): void {
    const normalized = normalizePath(path);
    const kind = this.kindForPath(normalized);
    if (!kind) return;
    this.invalidateKindPath(kind, normalized);
  }

  private invalidateKindPath(kind: EntityKind, path: string): void {
    const normalized = normalizePath(path);
    this.invalidateSnapshot();
    this.pathCache(kind).delete(normalized);
    this.markKindDirty(kind);
    this.onInvalidate?.(kind, normalized);
  }

  /** 某类实体的目录。 */
  folderFor(kind: EntityKind): string {
    return normalizePath(`${this.rootFolder}/${ENTITY_FOLDERS[kind]}`);
  }

  /** 某类实体应有的所有文件路径（按路径排序）。 */
  listPaths(kind: EntityKind): string[] {
    const folder = this.folderFor(kind);
    return this.snapshotPaths()
      .filter((path) => path === folder || path.startsWith(`${folder}/`))
      .filter((path) => !path.slice(folder.length + 1).includes('/'))
      .sort((a, b) => a.localeCompare(b));
  }

  /** 读取一条实体；frontmatter 里没有对应 `tend` 标记时返回 null。 */
  async read(kind: EntityKind, path: string): Promise<StoredEntity | null> {
    const entity = await this.readEntity(kind, path);
    return entity ? cloneEntity(entity) : null;
  }

  private async readEntity(kind: EntityKind, path: string): Promise<StoredEntity | null> {
    const normalized = normalizePath(path);
    const cache = this.pathCache(kind);
    if (cache.has(normalized)) {
      const cached = cache.get(normalized) ?? null;
      return cached ? cloneEntity(cached) : null;
    }
    if (!this.port.exists(normalized)) return null;
    const frontMatter = await this.port.readFrontMatter(normalized);
    if (!isEntityKind(frontMatter, kind)) {
      cache.set(normalized, null);
      return null;
    }
    const entity: StoredEntity = {
      filePath: normalized,
      name: fileStem(normalized),
      frontMatter: cloneFrontMatter(frontMatter),
    };
    cache.set(normalized, entity);
    return cloneEntity(entity);
  }

  /** 列出某类实体（跳过标记不符的文件）。并发调用共享同一条加载 Promise。 */
  list(kind: EntityKind): Promise<StoredEntity[]> {
    const cached = this.listCaches.get(kind);
    if (cached && !this.dirtyKinds.has(kind)) {
      return Promise.resolve(cached.map(cloneEntity));
    }
    const existing = this.inflightLists.get(kind);
    if (existing) return existing;
    const generation = this.kindGenerations.get(kind) ?? 0;
    const run = (async (): Promise<StoredEntity[]> => {
      const paths = await this.listCandidatePaths(kind);
      const pathSet = new Set(paths);
      const cache = this.pathCache(kind);
      for (const cachedPath of [...cache.keys()]) {
        if (!pathSet.has(cachedPath)) cache.delete(cachedPath);
      }
      const results: Array<StoredEntity | null> = new Array<StoredEntity | null>(paths.length).fill(null);
      const slicer = createTimeSlicer({ budgetMs: 8, maxItems: 32 });
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (true) {
          const index = cursor;
          cursor += 1;
          if (index >= paths.length) return;
          const entity = await this.readEntity(kind, paths[index]);
          results[index] = entity;
          await slicer.maybeYield();
        }
      };
      const workers = Math.min(this.listConcurrency, paths.length);
      await Promise.all(Array.from({ length: workers }, () => worker()));
      const result = results.filter((entity): entity is StoredEntity => entity !== null);
      if ((this.kindGenerations.get(kind) ?? 0) === generation) {
        this.listCaches.set(kind, result);
        this.dirtyKinds.delete(kind);
      } else {
        this.dirtyKinds.add(kind);
      }
      return result.map(cloneEntity);
    })();
    this.inflightLists.set(kind, run);
    const cleanup = (): void => {
      if (this.inflightLists.get(kind) === run) this.inflightLists.delete(kind);
    };
    void run.then(cleanup, cleanup);
    return run;
  }

  /**
   * 某类实体的候选路径：快照列表 + 目录直列。
   *
   * 打开库时 `vault.getMarkdownFiles()` 可能还没包含磁盘上已有的规则（正式窗口
   * 漏过中文名 `每日站会.md`）。有 `listMarkdownFilesInFolder` 时直接列实体
   * 目录并取并集，避免生成路径依赖一份不完整的快照；端口不提供该能力时保留
   * 原快照行为。
   */
  private async listCandidatePaths(kind: EntityKind): Promise<string[]> {
    const folder = this.folderFor(kind);
    const paths = new Set(this.listPaths(kind));
    if (typeof this.port.listMarkdownFilesInFolder === 'function') {
      try {
        const listed = await this.port.listMarkdownFilesInFolder(folder);
        for (const file of listed) {
          if (isMarkdownPath(file.path)) paths.add(normalizePath(file.path));
        }
      } catch {
        // 目录列举失败时保留快照结果；调用方仍能按已有列表工作。
      }
    }
    return [...paths]
      .filter((path) => path === folder || path.startsWith(`${folder}/`))
      .filter((path) => !path.slice(folder.length + 1).includes('/'))
      .sort((a, b) => a.localeCompare(b));
  }

  /** 在指定目录下解析一个不冲突的文件路径。 */
  resolvePath(kind: EntityKind, desiredName: string): string {
    const folder = this.folderFor(kind);
    const base = safeFileName(desiredName) || ENTITY_FOLDERS[kind];
    let candidate = normalizePath(`${folder}/${base}.md`);
    let index = 2;
    while (this.port.exists(candidate)) {
      candidate = normalizePath(`${folder}/${base} ${index}.md`);
      index++;
    }
    return candidate;
  }

  /**
   * 创建实体笔记：新建文件 + 写初始 frontmatter。
   * `seed` 里的 `undefined` 会被跳过，保证 frontmatter 干净。
   */
  async create(
    kind: EntityKind,
    desiredName: string,
    seed: FrontMatterRecord,
    body = '',
  ): Promise<StoredEntity> {
    const folder = this.folderFor(kind);
    await this.port.ensureFolder(folder);
    const path = this.resolvePath(kind, desiredName);
    const stamp = isoTimestamp(this.now());
    const frontMatter: FrontMatterRecord = {
      tend: ENTITY_MARKERS[kind],
      ...prune(seed),
      created: readString(seed.created) ?? stamp,
      updated: stamp,
    };
    const content = `${renderFrontMatter(frontMatter)}${body ? `\n${body.replace(/^\n+/, '')}` : ''}`;
    await this.port.write(path, content.endsWith('\n') ? content : `${content}\n`);
    this.invalidateKindPath(kind, path);
    return { filePath: path, name: fileStem(path), frontMatter };
  }

  /**
   * 更新 frontmatter。`mutate` 收到的是当前对象，可增删改；
   * `undefined` 值会被删除，`updated` 自动刷新。
   */
  async update(
    kind: EntityKind,
    path: string,
    mutate: (frontMatter: FrontMatterRecord) => void,
  ): Promise<StoredEntity> {
    if (!this.port.exists(path)) throw new Error(`实体不存在：${path}`);
    const stamp = isoTimestamp(this.now());
    await this.port.updateFrontMatter(path, (frontMatter) => {
      mutate(frontMatter);
      pruneInPlace(frontMatter);
      frontMatter.tend = ENTITY_MARKERS[kind];
      frontMatter.updated = stamp;
    });
    const frontMatter = await this.port.readFrontMatter(path);
    this.invalidateKindPath(kind, path);
    return { filePath: path, name: fileStem(path), frontMatter };
  }

  /**
   * 删除实体：移入回收站（Obsidian 的 trashFile 会按用户设置走系统回收站）。
   *
   * `trashFile` 失败时可能**不抛错**（这台 Linux 没有系统回收站就是这样），
   * 所以调用后必须回查文件是否真的离开库：仍在库里一律按失败处理，
   * 绝不返回 true、也不让上层 emit 删除成功或 toast 成功。
   */
  async remove(kind: EntityKind, path: string): Promise<boolean> {
    if (!this.port.exists(path)) return false;
    try {
      await this.port.trash(path);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`无法移入回收站：${reason}`);
    }
    if (this.port.exists(path)) {
      throw new Error('无法移入回收站：文件仍在库中');
    }
    this.invalidateKindPath(kind, path);
    return true;
  }

  // ---- 常用实体的便捷封装 ----

  /**
   * 确保某个分类目录存在，并保证一篇「实例」文件存在。
   * 循环规则生成实例时用；不覆盖已有内容。
   */
  async ensureInstanceFile(relativePath: string): Promise<string> {
    const path = normalizePath(
      relativePath.includes('/') ? relativePath : `${this.folderFor('recurrence')}/${relativePath}`,
    );
    if (!this.port.exists(path)) {
      await this.port.ensureFolder(parentOf(path));
      await this.port.write(path, '# 循环实例\n');
    }
    return path;
  }

  /** 生成一个便签文件名（同日同刻自动加序号）。 */
  notePath(date: string, start: string): string {
    const folder = this.folderFor('note');
    const stem = noteFileStem(isDateString(date) ? date : todayLocal(this.now()), start);
    let candidate = normalizePath(`${folder}/${stem}.md`);
    let index = 2;
    while (this.port.exists(candidate)) {
      candidate = normalizePath(`${folder}/${stem}-${index}.md`);
      index++;
    }
    return candidate;
  }

  /** 项目文件名（按 name）。 */
  projectPath(name: string): string {
    return this.resolvePath('project', name);
  }

  /** 目标文件名（按 title）。 */
  goalPath(title: string): string {
    return this.resolvePath('goal', title);
  }

  /** 规则文件名（按 title）。 */
  recurrencePath(title: string): string {
    return this.resolvePath('recurrence', title);
  }
}

function cloneFrontMatter(frontMatter: FrontMatterRecord): FrontMatterRecord {
  const result: FrontMatterRecord = {};
  for (const [key, value] of Object.entries(frontMatter)) {
    result[key] = Array.isArray(value) ? Array.from<unknown>(value) : value;
  }
  return result;
}

function cloneEntity(entity: StoredEntity): StoredEntity {
  return {
    filePath: entity.filePath,
    name: entity.name,
    frontMatter: cloneFrontMatter(entity.frontMatter),
  };
}

function fileStem(path: string): string {
  const normalized = withMarkdownExt(normalizePath(path));
  const name = normalized.slice(normalized.lastIndexOf('/') + 1);
  return name.replace(/\.md$/i, '');
}

function parentOf(path: string): string {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf('/');
  return index < 0 ? '' : normalized.slice(0, index);
}

function prune(record: FrontMatterRecord): FrontMatterRecord {
  const result: FrontMatterRecord = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null) continue;
    result[key] = value;
  }
  return result;
}

function pruneInPlace(record: FrontMatterRecord): void {
  for (const key of Object.keys(record)) {
    if (record[key] === undefined || record[key] === null) delete record[key];
  }
}

/** 把 key 排序后的 frontmatter 渲染成 YAML（只用于新建文件；更新走 processFrontMatter）。 */
export function renderFrontMatter(frontMatter: FrontMatterRecord): string {
  const keys = Object.keys(frontMatter).filter((key) => frontMatter[key] !== undefined);
  const preferred = ['tend', 'name', 'tag', 'title', 'status', 'color'];
  keys.sort((a, b) => {
    const ai = preferred.indexOf(a);
    const bi = preferred.indexOf(b);
    if (ai >= 0 || bi >= 0) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    return a.localeCompare(b);
  });
  const lines = ['---'];
  for (const key of keys) {
    lines.push(`${key}: ${renderValue(frontMatter[key])}`);
  }
  lines.push('---');
  return `${lines.join('\n')}\n`;
}

function renderValue(value: unknown): string {
  if (typeof value === 'string') {
    if (!value) return '""';
    if (/^[\w\u4e00-\u9fa5./-]+$/.test(value) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      // 日期保持裸值，Obsidian 会解析成日期属性
      return value;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    return JSON.stringify(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => renderValue(item)).join(', ')}]`;
  }
  return '""';
}

/** 从路径列表里挑出某分类的实体。 */
export function filterEntityPaths(paths: readonly string[], root: string, kind: EntityKind): string[] {
  const prefix = normalizePath(`${normalizePath(root)}/${ENTITY_FOLDERS[kind]}/`);
  return paths.filter((path) => normalizePath(path).startsWith(prefix));
}

/** 生成项目 slug（去空格）。 */
export function projectSlug(name: string): string {
  return slugify(name);
}

/** 去重标签数组。 */
export function normalizeTags(tags: readonly string[]): string[] {
  return unique(tags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean));
}
