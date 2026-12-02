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
}

/** 判断 frontmatter 是否属于某类实体。 */
export function isEntityKind(frontMatter: FrontMatterRecord, kind: EntityKind): boolean {
  const marker = readString(frontMatter.tend);
  return marker === ENTITY_MARKERS[kind];
}

export class FrontmatterStore {
  private readonly port: VaultPort;
  private readonly now: () => Date;
  private rootFolder: string;

  constructor(options: FrontmatterStoreOptions) {
    this.port = options.port;
    this.rootFolder = normalizePath(options.rootFolder || 'Tend');
    this.now = options.now ?? (() => new Date());
  }

  get root(): string {
    return this.rootFolder;
  }

  /** 改根目录后，后续路径都按新目录算。 */
  setRootFolder(root: string): void {
    this.rootFolder = normalizePath(root || 'Tend');
  }

  /** 某类实体的目录。 */
  folderFor(kind: EntityKind): string {
    return normalizePath(`${this.rootFolder}/${ENTITY_FOLDERS[kind]}`);
  }

  /** 某类实体应有的所有文件路径（按路径排序）。 */
  listPaths(kind: EntityKind): string[] {
    const folder = this.folderFor(kind);
    return this.port
      .listMarkdownFiles()
      .map((file) => file.path)
      .filter((path) => path === folder || path.startsWith(`${folder}/`))
      .filter((path) => !path.slice(folder.length + 1).includes('/'))
      .sort((a, b) => a.localeCompare(b));
  }

  /** 读取一条实体；frontmatter 里没有对应 `tend` 标记时返回 null。 */
  async read(kind: EntityKind, path: string): Promise<StoredEntity | null> {
    if (!this.port.exists(path)) return null;
    const frontMatter = await this.port.readFrontMatter(path);
    if (!isEntityKind(frontMatter, kind)) return null;
    return {
      filePath: path,
      name: fileStem(path),
      frontMatter,
    };
  }

  /** 列出某类实体（跳过标记不符的文件）。 */
  async list(kind: EntityKind): Promise<StoredEntity[]> {
    const result: StoredEntity[] = [];
    for (const path of await this.listCandidatePaths(kind)) {
      const entity = await this.read(kind, path);
      if (entity) result.push(entity);
    }
    return result;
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
    void kind;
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
