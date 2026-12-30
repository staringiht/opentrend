/**
 * 内存 VaultPort：实现 src/storage/vaultPort.ts 的全部接口，
 * 行为按 Obsidian 的语义建模（含 metadataCache 的同步刷新与事件），供 vitest 使用。
 *
 * 刻意不复用 dev/obsidian-shim.ts：那个是给浏览器预览用的最小 DOM mock，
 * 这里是给存储层用的「文件系统 + metadataCache」mock，职责不同。
 */
import type { CachedMetadata } from 'obsidian';
import type {
  FrontMatterRecord,
  MetadataChange,
  VaultFileEvent,
  VaultFileInfo,
  VaultPort,
  VaultUnsubscribe,
} from '../../src/storage/vaultPort';
import { extractFrontMatter, isMarkdownPath, normalizePath } from '../../src/storage/vaultPort';
import { scanTaskLineNumbers } from '../../src/storage/scan';
import { isTaskLine } from '../../src/storage/taskLine';

interface MemoryFile {
  content: string;
  mtime: number;
  /** 是否是 Markdown（用于 getMarkdownFiles）。 */
  markdown: boolean;
}

type FileListener = (event: VaultFileEvent, path: string, oldPath?: string) => void;
type MetaListener = (change: MetadataChange) => void;

function splitLines(content: string): string[] {
  return content.split('\n');
}

/** 根据文件内容 + frontmatter 估算 metadataCache 的 listItems。 */
function buildMetadata(content: string): CachedMetadata {
  const frontMatter = extractFrontMatter(content);
  const lines = splitLines(content);
  const listItems: NonNullable<CachedMetadata['listItems']> = [];
  // 与真实 metadataCache 一致：跳过 frontmatter 与围栏代码块里的示例行。
  for (const line of scanTaskLineNumbers(content)) {
    const raw = (lines[line] ?? '').replace(/\r$/, '');
    if (!isTaskLine(raw)) continue;
    const match = /^([ \t]*)([-*+])\s+\[[^\]]\]/.exec(raw);
    if (!match) continue;
    const statusChar = /\[([^\]])\]/.exec(raw)?.[1] ?? ' ';
    const start = (match[1] ?? '').length;
    const end = raw.length;
    listItems.push({
      task: statusChar,
      parent: -line,
      position: {
        start: { line, col: start, offset: 0 },
        end: { line, col: end, offset: 0 },
      },
    });
  }
  const cache: CachedMetadata = {
    listItems,
    frontmatter: Object.keys(frontMatter).length ? frontMatter : undefined,
    frontmatterPosition: Object.keys(frontMatter).length
      ? {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 0, offset: 0 },
        }
      : undefined,
  };
  return cache;
}

export class MemoryVaultPort implements VaultPort {
  private readonly files = new Map<string, MemoryFile>();
  private readonly metadata = new Map<string, CachedMetadata>();
  private readonly fileListeners = new Set<FileListener>();
  private readonly metaListeners = new Set<MetaListener>();
  private readonly trashed: string[] = [];
  /** 每次写入后自增，测试可断言写次数。 */
  writeCount = 0;
  /** 置为 true 后，下一次读文件前先做一次外部改动（模拟并发编辑）。 */
  externalEditBeforeRead: ((path: string, content: string) => string | null) | null = null;
  /**
   * 模拟系统回收站行为：
   * - `ok`：文件真的离开库（默认，与 Obsidian 正常回收站一致）；
   * - `keep`：`trash` 静默失败，文件仍留在库里（真机 Linux 没有回收站）；
   * - `throw`：`trash` 直接抛错（宿主明确报错）。
   */
  trashBehavior: 'ok' | 'keep' | 'throw' = 'ok';
  /** `trash` 被调用的路径（含失败调用），测试可断言确实尝试过。 */
  readonly trashCalls: string[] = [];
  /**
   * 模拟宿主 `getMarkdownFiles()` 暂时漏掉的文件。
   *
   * 打开库刚 layoutReady 时官方快照可能还没包含磁盘上已有的文件；这些路径仍
   * 会出现在 {@link listMarkdownFilesInFolder}（adapter 直列目录）与 `exists` 中。
   */
  readonly omittedFromMarkdownList = new Set<string>();
  /**
   * 模拟 `adapter.list` 也还没看到某些文件。
   *
   * 只用于「文件列表整体偏小」的回归：正常残差里目录直列是完整的，
   * 因此默认不要把路径放进来。
   */
  readonly omittedFromFolderList = new Set<string>();
  /**
   * 模拟「adapter.list 已经能列到磁盘文件，但 TFile 还没进入 vault」。
   *
   * 对应官方 8895b34 窗口：主视图可见时目录直列已经看到规则 / 正文，但
   * `getAbstractFileByPath` 仍返回 null，`cachedRead` 抛错。真实端口应改用
   * `adapter.read` 直读，不能把路径当成已经处理完。
   */
  readonly hiddenFromVault = new Set<string>();
  /** 模拟适配器直读暂时失败（稍后由测试放行并触发文件事件）。 */
  readonly diskReadFails = new Set<string>();
  /**
   * 模拟 `cachedRead` 在 Loading 期间对有内容的文件返回空串。
   *
   * `read()` 仍不抛错，但正文是空的；只有 `statDisk().size > 0` 能拆穿它。
   */
  readonly emptyCachedRead = new Set<string>();
  private clock = 1_700_000_000_000;

  constructor(initial: Record<string, string> = {}) {
    for (const [path, content] of Object.entries(initial)) {
      this.seed(path, content);
    }
  }

  /** 直接放一个文件（不触发事件），用于构造初始状态。 */
  seed(path: string, content: string): void {
    const normalized = normalizePath(path);
    this.files.set(normalized, {
      content,
      mtime: this.clock++,
      markdown: isMarkdownPath(normalized),
    });
    this.refreshMetadata(normalized);
  }

  // ---- 读取 ----

  listMarkdownFiles(): VaultFileInfo[] {
    return [...this.files.entries()]
      .filter(([path, file]) => file.markdown && isMarkdownPath(path))
      .filter(([path]) => !this.omittedFromMarkdownList.has(path))
      .filter(([path]) => !this.hiddenFromVault.has(path))
      .map(([path, file]) => ({ path, mtime: file.mtime, size: file.content.length }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * 模拟 adapter 直接列目录：不受 `getMarkdownFiles()` 快照与 TFile 可见性影响。
   *
   * 递归匹配 Tend 根下全部子目录，对应真实端口 `adapter.list` 的递归实现。
   */
  async listMarkdownFilesInFolder(folder: string): Promise<VaultFileInfo[]> {
    const prefix = normalizePath(folder);
    if (!prefix) return [];
    return [...this.files.entries()]
      .filter(([path, file]) => file.markdown && isMarkdownPath(path))
      .filter(([path]) => !this.omittedFromFolderList.has(path))
      .filter(([path]) => path.startsWith(`${prefix}/`))
      .map(([path, file]) => ({ path, mtime: file.mtime, size: file.content.length }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  exists(path: string): boolean {
    const normalized = normalizePath(path);
    return this.files.has(normalized) && !this.hiddenFromVault.has(normalized);
  }

  async statDisk(path: string): Promise<{ size: number; mtime: number } | null> {
    const file = this.files.get(normalizePath(path));
    if (!file) return null;
    // 用字符数近似字节数；测试只关心 size > 0，不关心编码细节。
    return { size: file.content.length, mtime: file.mtime };
  }

  async readDisk(path: string): Promise<string> {
    const normalized = normalizePath(path);
    const file = this.files.get(normalized);
    if (!file) throw new Error(`文件不存在：${normalized}`);
    if (this.diskReadFails.has(normalized)) throw new Error(`直读暂时不可用：${normalized}`);
    return file.content;
  }

  async writeDisk(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    this.files.set(normalized, {
      content: data,
      mtime: this.clock++,
      markdown: isMarkdownPath(normalized),
    });
  }

  async read(path: string): Promise<string> {
    const normalized = normalizePath(path);
    const file = this.files.get(normalized);
    if (!file || this.hiddenFromVault.has(normalized)) {
      throw new Error(`文件不存在：${normalized}`);
    }
    if (this.externalEditBeforeRead) {
      const next = this.externalEditBeforeRead(normalized, file.content);
      this.externalEditBeforeRead = null;
      if (next !== null) {
        file.content = next;
        file.mtime = this.clock++;
        this.refreshMetadata(normalized);
        this.notifyFile('modify', normalized);
      }
    }
    if (this.emptyCachedRead.has(normalized)) return '';
    return file.content;
  }

  getMetadata(path: string): CachedMetadata | null {
    const normalized = normalizePath(path);
    if (this.hiddenFromVault.has(normalized)) return null;
    return this.metadata.get(normalized) ?? null;
  }

  /**
   * 模拟 TFile 迟到：让路径重新可见，并补发 create + metadata 事件。
   *
   * 扫描等待必须靠真实事件唤醒并重新枚举，不能由测试外挂一个 Promise 碰巧挡住。
   */
  revealInVault(path: string): void {
    const normalized = normalizePath(path);
    if (!this.files.has(normalized)) throw new Error(`文件不存在：${normalized}`);
    this.hiddenFromVault.delete(normalized);
    this.diskReadFails.delete(normalized);
    this.emptyCachedRead.delete(normalized);
    this.notifyFile('create', normalized);
    this.notifyMeta(normalized);
  }

  // ---- 写入 ----

  private touch(path: string): MemoryFile {
    const normalized = normalizePath(path);
    let file = this.files.get(normalized);
    if (!file) {
      file = { content: '', mtime: this.clock++, markdown: isMarkdownPath(normalized) };
      this.files.set(normalized, file);
    }
    file.mtime = this.clock++;
    return file;
  }

  async write(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    const existed = this.files.has(normalized);
    const file = this.touch(normalized);
    file.content = data;
    this.writeCount++;
    this.refreshMetadata(normalized);
    this.notifyFile(existed ? 'modify' : 'create', normalized);
    this.notifyMeta(normalized);
  }

  async append(path: string, data: string): Promise<void> {
    const normalized = normalizePath(path);
    let current = '';
    if (this.files.has(normalized)) current = await this.read(normalized);
    const separator = !current || current.endsWith('\n') ? '' : '\n';
    const chunk = data.endsWith('\n') ? data : `${data}\n`;
    await this.write(normalized, `${current}${separator}${chunk}`);
  }

  async ensureFolder(path: string): Promise<void> {
    void path;
  }

  async readFrontMatter(path: string): Promise<FrontMatterRecord> {
    const normalized = normalizePath(path);
    const metadata = this.metadata.get(normalized);
    const cached = metadata?.frontmatter;
    if (cached && Object.keys(cached).length > 0) return { ...cached };
    const content = await this.read(normalized);
    return extractFrontMatter(content);
  }

  async updateFrontMatter(
    path: string,
    mutate: (frontMatter: FrontMatterRecord) => void,
  ): Promise<void> {
    const normalized = normalizePath(path);
    const file = this.files.get(normalized);
    if (!file) throw new Error(`文件不存在：${normalized}`);
    const current = extractFrontMatter(file.content);
    const next: FrontMatterRecord = { ...current };
    mutate(next);
    const yamlLines = ['---'];
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined || value === null) continue;
      yamlLines.push(`${key}: ${renderYamlValue(value)}`);
    }
    yamlLines.push('---');
    const bodyMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(file.content);
    const body = bodyMatch ? file.content.slice(bodyMatch[0].length) : file.content;
    const nextContent = body ? `${yamlLines.join('\n')}\n${body}` : `${yamlLines.join('\n')}\n`;
    await this.write(normalized, nextContent);
    this.writeCount++;
    this.notifyMeta(normalized);
  }

  async trash(path: string): Promise<void> {
    const normalized = normalizePath(path);
    this.trashCalls.push(normalized);
    if (!this.files.has(normalized)) return;
    if (this.trashBehavior === 'throw') {
      throw new Error('无法移入系统回收站');
    }
    if (this.trashBehavior === 'keep') return;
    this.files.delete(normalized);
    this.metadata.delete(normalized);
    this.trashed.push(normalized);
    this.notifyFile('delete', normalized);
    this.notifyMeta(normalized);
  }

  // ---- 事件 ----

  onFileEvent(listener: FileListener): VaultUnsubscribe {
    this.fileListeners.add(listener);
    return () => this.fileListeners.delete(listener);
  }

  onMetadataChange(listener: MetaListener): VaultUnsubscribe {
    this.metaListeners.add(listener);
    return () => this.metaListeners.delete(listener);
  }

  private notifyFile(event: VaultFileEvent, path: string, oldPath?: string): void {
    for (const listener of this.fileListeners) listener(event, path, oldPath);
  }

  private notifyMeta(path: string): void {
    const change: MetadataChange = { path, metadata: this.metadata.get(path) ?? null };
    for (const listener of this.metaListeners) listener(change);
  }

  /** 测试注入：直接触发一次 vault 文件事件（不修改文件内容）。 */
  emitFileEvent(event: VaultFileEvent, path: string, oldPath?: string): void {
    this.notifyFile(event, path, oldPath);
  }

  /** 测试注入：直接触发一次 metadataCache 变更事件。 */
  emitMetadataChange(path: string): void {
    this.notifyMeta(path);
  }

  private refreshMetadata(path: string): void {
    const file = this.files.get(path);
    if (!file) return;
    this.metadata.set(path, buildMetadata(file.content));
  }

  /** 模拟 metadataCache 只给出空 frontmatter 对象（文件本身可直接读）。 */
  stubEmptyFrontMatter(path: string): void {
    const normalized = normalizePath(path);
    const existing = this.metadata.get(normalized) ?? ({});
    this.metadata.set(normalized, { ...existing, frontmatter: {} });
  }

  /** 模拟宿主重命名（不经过插件写入），触发 rename 事件链。 */
  rename(oldPath: string, newPath: string): void {
    const from = normalizePath(oldPath);
    const to = normalizePath(newPath);
    const file = this.files.get(from);
    if (!file) throw new Error(`文件不存在：${from}`);
    this.files.delete(from);
    file.mtime = this.clock++;
    this.files.set(to, file);
    const metadata = this.metadata.get(from);
    this.metadata.delete(from);
    if (metadata) this.metadata.set(to, metadata);
    this.refreshMetadata(to);
    this.notifyFile('rename', to, from);
    this.notifyMeta(to);
  }

  /** 模拟外部编辑（不经过插件写入），触发完整事件链。 */
  externalEdit(path: string, nextContent: string): void {
    const normalized = normalizePath(path);
    const file = this.files.get(normalized);
    if (!file) throw new Error(`文件不存在：${normalized}`);
    file.content = nextContent;
    file.mtime = this.clock++;
    this.refreshMetadata(normalized);
    this.notifyFile('modify', normalized);
    this.notifyMeta(normalized);
  }

  /** 直接拿内容（测试断言用，不触发事件）。 */
  peek(path: string): string | undefined {
    return this.files.get(normalizePath(path))?.content;
  }

  /** 当前所有文件路径。 */
  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  /** 回收站里的路径。 */
  get trashedPaths(): readonly string[] {
    return this.trashed;
  }
}

export function renderYamlValue(value: unknown): string {
  if (typeof value === 'string') {
    if (!value) return '""';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    if (/^[\w\u4e00-\u9fa5./-]+$/.test(value)) return value;
    return JSON.stringify(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map((item) => renderYamlValue(item)).join(', ')}]`;
  return '""';
}
