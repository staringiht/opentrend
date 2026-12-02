/**
 * M6 扫描 / 写回基线测量（合成库，不碰真实库）。
 *
 * 为什么要有这个脚本：旧需求书 §7.3 曾写「全库任务扫描（2000 篇）≤ 200ms、只用 metadataCache、
 * 不读文件内容」，而现行 `VaultIndex.build()` 对每个 md 都 `cachedRead`（写回要有行原文）。
 * 这是契约差，不是尚未测到的巧合。现行口径已写入 `例外与兼容说明.md`：不再把旧的 200ms
 * 字面当作验收门，冷启动与暖启动分开记录；本包不做性能改造。
 *
 * 做法：用真实的 `VaultIndex` + 一个直接读文件系统的 `VaultPort`，
 * 在**仓库外**的合成库里跑四种场景：
 *   1. 冷启动：metadataCache 完全不可用 → 只能走内容兜底（读全文 + 扫描）；
 *   2. 暖启动：metadataCache 已给出 listItems（行号）→ 仍要读正文，但不必扫描找行；
 *   3. 增量：改一个文件后 modify + metadata changed 合并重索引；
 *   4. 写回：单文件 40 条任务上连续 updateTask（与既有写回哨兵同形状）。
 *
 * 注意：
 * - 不写回真实库；合成库默认生成在 `/tmp/tend-m6-bench-vault`，不提交进 git；
 * - 数字只代表本机本进程，不是用户 SLA；写回 4s/40ms 的门禁仍按测试原口径；
 * - 结果打印到 stdout，并可顺手写一份 Markdown 报告。
 *
 * 运行：
 *   npx vite-node scripts/m6-scan-baseline.ts -- --files 2000 \
 *     --out /path/to/report.md
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CachedMetadata } from 'obsidian';
import type {
  FrontMatterRecord,
  MetadataChange,
  VaultFileEvent,
  VaultFileInfo,
  VaultPort,
  VaultUnsubscribe,
} from '../src/storage/vaultPort';
import { extractFrontMatter, normalizePath } from '../src/storage/vaultPort';
import { scanTaskLines } from '../src/storage/scan';
import { VaultIndex } from '../src/storage/vaultIndex';

/** 合成库里的一个文件。 */
interface BenchFile {
  path: string;
  content: string;
}

function splitLines(content: string): string[] {
  return content.split('\n');
}

/**
 * 模拟 metadataCache.listItems。
 *
 * 真实 Obsidian 会跳过 frontmatter / 围栏代码块，并给出行号与列号；
 * 这里用同一个 `scanTaskLines` 造等价数据，保证行号口径一致。
 */
function buildMetadata(content: string): CachedMetadata {
  const lines = splitLines(content);
  const listItems: NonNullable<CachedMetadata['listItems']> = [];
  for (const item of scanTaskLines(content)) {
    const raw = (lines[item.line] ?? '').replace(/\r$/, '');
    const match = /^([ \t]*)([-*+])\s+\[[^\]]\]/.exec(raw);
    if (!match) continue;
    const statusChar = /\[([^\]])\]/.exec(raw)?.[1] ?? ' ';
    listItems.push({
      task: statusChar,
      parent: -item.line,
      position: {
        start: { line: item.line, col: (match[1] ?? '').length, offset: 0 },
        end: { line: item.line, col: raw.length, offset: 0 },
      },
    });
  }
  const frontMatter = extractFrontMatter(content);
  return {
    listItems,
    frontmatter: Object.keys(frontMatter).length ? frontMatter : undefined,
  };
}

/** metadata 模式：`none` = 缓存未就绪，`full` = 已 resolved，`empty` = 有缓存但 listItems 为空。 */
type MetadataMode = 'none' | 'full' | 'empty';

/**
 * 直接读文件系统的 VaultPort。
 *
 * 只实现 `VaultIndex` 真正走到的路径；补齐接口是为了让 `VaultIndex` 的类型检查通过。
 * metadata 由 `metadataMode` 控制，用来区分冷 / 暖启动。
 */
class FsBenchPort implements VaultPort {
  /** 合成库根目录。 */
  readonly root: string;
  metadataMode: MetadataMode = 'none';
  /** 统计：真实读了多少次正文、多少字节。 */
  readCount = 0;
  readBytes = 0;
  /** 写次数。 */
  writeCount = 0;

  private readonly fileListeners = new Set<
    (event: VaultFileEvent, path: string, oldPath?: string) => void
  >();
  private readonly metaListeners = new Set<(change: MetadataChange) => void>();
  private readonly cache = new Map<string, string>();
  /**
   * 预热的 metadataCache 替身。
   *
   * 真实宿主在插件扫描前就已完成解析，`metadataCache.getFileCache()` 是 O(1) 字典查找。
   * 若这里每次 `getMetadata()` 都现扫一遍正文，就把宿主的解析成本算进了「暖启动」，
   * 冷 / 暖的差别会被抹平。因此用 `primeMetadata()` 先把缓存填好，计时里只剩查表。
   */
  private readonly metaCache = new Map<string, CachedMetadata>();
  /**
   * 文件清单缓存。
   *
   * 真实 Obsidian 的 `vault.getMarkdownFiles()` 返回宿主内存里的数组，
   * 每次调用都很便宜；`VaultIndex.indexFile` 会按文件调一次 `fileMtime()`
   * （内部就是 `listMarkdownFiles()`）。若 mock 每次都重新遍历目录，就变成
   * O(N²) 的 stat，测出来的是 mock 的代价而不是索引的代价。这里按真实宿主
   * 的行为缓存清单，写入 / 外部改动时失效。
   */
  private listing: VaultFileInfo[] | null = null;

  constructor(root: string) {
    this.root = root;
  }

  private abs(relative: string): string {
    return path.join(this.root, normalizePath(relative));
  }

  listMarkdownFiles(): VaultFileInfo[] {
    if (this.listing) return this.listing;
    const out: VaultFileInfo[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.toLowerCase().endsWith('.md')) continue;
        out.push({
          path: normalizePath(path.relative(this.root, full)),
          mtime: fs.statSync(full).mtimeMs,
        });
      }
    };
    walk(this.root);
    out.sort((a, b) => a.path.localeCompare(b.path));
    this.listing = out;
    return out;
  }

  /** 让文件清单缓存失效（写 / 外部改动后调用）。 */
  private invalidateListing(): void {
    this.listing = null;
  }

  exists(relative: string): boolean {
    return fs.existsSync(this.abs(relative));
  }

  async read(relative: string): Promise<string> {
    const content = await fsp.readFile(this.abs(relative), 'utf8');
    this.readCount += 1;
    this.readBytes += Buffer.byteLength(content);
    this.cache.set(normalizePath(relative), content);
    if (!this.metaCache.has(normalizePath(relative))) {
      this.metaCache.set(normalizePath(relative), buildMetadata(content));
    }
    return content;
  }

  async write(relative: string, data: string): Promise<void> {
    const target = this.abs(relative);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data, 'utf8');
    this.writeCount += 1;
    this.invalidateListing();
  }

  async append(relative: string, data: string): Promise<void> {
    const target = this.abs(relative);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.appendFile(target, data, 'utf8');
    this.writeCount += 1;
    this.invalidateListing();
  }

  async ensureFolder(): Promise<void> {
    // 写文件时已经 mkdir -p
  }

  async readFrontMatter(relative: string): Promise<FrontMatterRecord> {
    return extractFrontMatter(await this.read(relative));
  }

  async updateFrontMatter(): Promise<void> {
    throw new Error('基线测量不写 frontmatter');
  }

  async trash(): Promise<void> {
    throw new Error('基线测量不进回收站');
  }

  getMetadata(relative: string): CachedMetadata | null {
    if (this.metadataMode === 'none') return null;
    const normalized = normalizePath(relative);
    if (!this.cache.has(normalized)) return null;
    if (this.metadataMode === 'empty') return { listItems: [] };
    return this.metaCache.get(normalized) ?? buildMetadata(this.cache.get(normalized) ?? '');
  }

  /** 预热 metadataCache 替身（不计入任何计时）。 */
  async primeMetadata(): Promise<void> {
    this.metaCache.clear();
    for (const file of this.listMarkdownFiles()) {
      const content = await fsp.readFile(this.abs(file.path), 'utf8');
      this.cache.set(file.path, content);
      this.metaCache.set(file.path, buildMetadata(content));
    }
  }

  onFileEvent(
    listener: (event: VaultFileEvent, path: string, oldPath?: string) => void,
  ): VaultUnsubscribe {
    this.fileListeners.add(listener);
    return () => {
      this.fileListeners.delete(listener);
    };
  }

  onMetadataChange(listener: (change: MetadataChange) => void): VaultUnsubscribe {
    this.metaListeners.add(listener);
    return () => {
      this.metaListeners.delete(listener);
    };
  }

  /** 模拟外部改一个文件并触发事件（增量测量的输入）。 */
  async externalEdit(relative: string, content: string): Promise<void> {
    await this.write(relative, content);
    const normalized = normalizePath(relative);
    this.cache.set(normalized, content);
    this.metaCache.set(normalized, buildMetadata(content));
    for (const listener of this.fileListeners) listener('modify', normalized);
    for (const listener of this.metaListeners) {
      listener({ path: normalized, metadata: buildMetadata(content) });
    }
  }
}

// ---------------------------------------------------------------------------
// 合成库
// ---------------------------------------------------------------------------

const PROJECTS = ['晨间工作台', '读写系统', '花园整理', '工作室'];

function isoDate(offsetDays: number): string {
  const date = new Date(Date.UTC(2026, 10, 27 + offsetDays));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`;
}

function buildTaskLine(index: number, base: string): string {
  const quadrant = `Q${(index % 4) + 1}`;
  const project = PROJECTS[index % PROJECTS.length];
  const done = index % 5 === 4;
  const due = isoDate((index % 21) - 10);
  const estimate = [0, 15, 30, 45, 90][index % 5];
  const parts = [`- [${done ? 'x' : ' '}] ${base}-${index} #${quadrant} #项目/${project}`];
  if (estimate) parts.push(`⏱ ${estimate}m`);
  parts.push(`📅 ${due}`);
  if (index % 3 === 0) parts.push(`⏳ ${isoDate((index % 7) - 3)}`);
  if (done) parts.push(`✅ ${isoDate(index % 9)}`);
  if (index % 6 === 0) parts.push(`#结果/顺利`);
  parts.push(`^b${index}`);
  return parts.join(' ');
}

/** 生成合成库：普通笔记 + 一篇 49 条的密集笔记 + 收件箱。 */
function planVault(fileCount: number): BenchFile[] {
  const files: BenchFile[] = [];
  const perFile: number[] = [];
  for (let i = 0; i < fileCount; i++) perFile.push(i % 3);

  files.push({
    path: 'Tend/收件箱.md',
    content: `# 收件箱\n\n${[-1, 0, 1]
      .map((offset, index) =>
        buildTaskLine(index, `收件箱任务${isoDate(offset).slice(5)}`),
      )
      .join('\n')}\n`,
  });

  const dense = [`# 密集笔记`, '', '记录一天里零散的任务。', ''];
  for (let i = 0; i < 49; i++) dense.push(buildTaskLine(i, '密集'));
  const body: string[] = [];
  for (let i = 0; i < 120; i++) body.push(`正文第 ${i + 1} 行：随手记的文字。`);
  dense.push('', '## 正文', '', ...body);
  files.push({ path: 'Tend/项目/密集笔记.md', content: `${dense.join('\n')}\n` });

  let counter = 0;
  for (let i = 0; i < fileCount; i++) {
    const count = perFile[i] ?? 0;
    const lines = [`# 笔记 ${i + 1}`, ''];
    lines.push(`正文段落：这是第 ${i + 1} 篇笔记的说明。`, '');
    for (let t = 0; t < count; t++) lines.push(buildTaskLine(counter++, `任务${i + 1}`));
    lines.push('', '```md', '- [ ] 这是代码块里的示例，不该被当成任务', '```', '');
    files.push({ path: `Tend/笔记/笔记-${String(i + 1).padStart(4, '0')}.md`, content: `${lines.join('\n')}\n` });
  }
  return files;
}

async function materialize(files: BenchFile[], root: string): Promise<void> {
  await fsp.rm(root, { recursive: true, force: true });
  await fsp.mkdir(root, { recursive: true });
  for (const file of files) {
    const target = path.join(root, file.path);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, file.content, 'utf8');
  }
}

// ---------------------------------------------------------------------------
// 统计
// ---------------------------------------------------------------------------

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

function ms(value: number): string {
  return `${value.toFixed(1)} ms`;
}

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

async function measureBuild(
  port: FsBenchPort,
  rounds: number,
  options: { metadataSettled?: () => boolean } = {},
): Promise<number[]> {
  const durations: number[] = [];
  for (let round = 0; round < rounds; round++) {
    const index = new VaultIndex({
      port,
      rootFolder: 'Tend',
      metadataSettled: options.metadataSettled,
    });
    const started = performance.now();
    await index.build();
    durations.push(performance.now() - started);
    index.dispose();
  }
  return durations;
}

/** 在指定 metadata 模式下建一次索引，返回建索引耗时与扫到的任务数。 */
async function buildOnce(
  port: FsBenchPort,
  options: { metadataSettled?: () => boolean } = {},
): Promise<{ duration: number; tasks: number }> {
  const index = new VaultIndex({
    port,
    rootFolder: 'Tend',
    metadataSettled: options.metadataSettled,
  });
  const started = performance.now();
  await index.build();
  const duration = performance.now() - started;
  const tasks = index.list().length;
  index.dispose();
  return { duration, tasks };
}

async function measureIncremental(port: FsBenchPort, target: string, rounds: number): Promise<number[]> {
  const index = new VaultIndex({ port, rootFolder: 'Tend' });
  port.metadataMode = 'full';
  await index.build();
  index.watch();
  const original = await fsp.readFile(path.join(port.root, target), 'utf8');
  const durations: number[] = [];
  for (let round = 0; round < rounds; round++) {
    const next = `${original}\n- [ ] 增量任务 ${round} #Q2 📅 2026-11-27\n`;
    const started = performance.now();
    await port.externalEdit(target, next);
    await index.idle();
    durations.push(performance.now() - started);
  }
  index.dispose();
  await fsp.writeFile(path.join(port.root, target), original, 'utf8');
  return durations;
}

async function measureWriteback(port: FsBenchPort, target: string, writes: number): Promise<number[]> {
  const index = new VaultIndex({ port, rootFolder: 'Tend' });
  port.metadataMode = 'full';
  await index.build();
  const ids = index
    .list()
    .filter((task) => task.filePath === target && task.status === 'open')
    .map((task) => task.id);
  const durations: number[] = [];
  for (let i = 0; i < writes && ids.length; i++) {
    // 每轮重新取一次当前任务：连续写同一行时，上一轮写回的 raw 才是下一个基准；
    // 拿着建索引时的旧原文会（正确地）被判成 content-changed。
    const current = index.get(ids[i % ids.length]!);
    if (!current) continue;
    const started = performance.now();
    await index.updateTask(current.id, { scheduledDate: isoDate(i % 5) }, current.raw);
    durations.push(performance.now() - started);
  }
  index.dispose();
  return durations;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

interface Options {
  files: number;
  vault: string;
  out?: string;
  rounds: number;
  writes: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    files: 2000,
    vault: '/tmp/tend-m6-bench-vault',
    rounds: 3,
    writes: 300,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--files' && next) options.files = Number(next);
    else if (arg === '--vault' && next) options.vault = next;
    else if (arg === '--out' && next) options.out = next;
    else if (arg === '--rounds' && next) options.rounds = Math.max(1, Number(next));
    else if (arg === '--writes' && next) options.writes = Math.max(1, Number(next));
  }
  return options;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2).filter((arg) => arg !== '--');
  const options = parseArgs(argv);
  const files = planVault(options.files);
  await materialize(files, options.vault);

  const taskCount = files.reduce((sum, file) => sum + scanTaskLines(file.content).length, 0);
  const totalBytes = files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);

  const port = new FsBenchPort(options.vault);

  // ---- 冷启动：metadata 不可用，只能内容兜底 ----
  port.metadataMode = 'none';
  port.readCount = 0;
  port.readBytes = 0;
  const cold = await measureBuild(port, options.rounds);
  const coldReads = port.readCount / options.rounds;
  const coldBytes = port.readBytes / options.rounds;

  // ---- 暖启动：metadata 已 resolved（宿主的解析结果已在缓存里）----
  await port.primeMetadata();
  port.metadataMode = 'full';
  port.readCount = 0;
  port.readBytes = 0;
  const warm = await measureBuild(port, options.rounds);
  const warmReads = port.readCount / options.rounds;

  // ---- 空 listItems：两种口径必须一起测，否则会得出相反的结论 ----
  //
  // `listItems: []` 有两个来源：
  //   a) 缓存还没解析这个文件（未 resolved）—— 这是 M6-3 的 bug 场景，
  //      旧实现把它当成「没有任务」，整库扫出 0 条；
  //   b) 文件里确实没有任务（resolved）—— 空数组是真值，应当采信。
  // 只看 a) 会以为索引一直坏；只看 b) 会以为兜底没生效。
  port.metadataMode = 'empty';
  const emptyRounds = Math.min(1, options.rounds);
  const emptyUnsettled = await buildOnce(port, { metadataSettled: () => false });
  const emptyDurations = [emptyUnsettled.duration];
  const emptyTasks = emptyUnsettled.tasks;
  const emptySettled = await buildOnce(port, { metadataSettled: () => true });
  void emptyRounds;

  // ---- 增量 ----
  port.metadataMode = 'full';
  const incremental = await measureIncremental(port, 'Tend/项目/密集笔记.md', 20);

  // ---- 写回 ----
  const writeback = await measureWriteback(port, 'Tend/项目/密集笔记.md', options.writes);

  const report = [
    '# M6 扫描 / 写回基线（合成库）',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 合成库：\`${options.vault}\`（仓库外，不提交）`,
    `- 机器：${os.cpus()[0]?.model ?? 'unknown'} · ${os.cpus().length} vCPU · ${(
      os.totalmem() /
      1024 ** 3
    ).toFixed(1)} GiB · ${os.platform()} ${os.release()} · Node ${process.version}`,
    `- 样本：${files.length} 个 Markdown 文件 · ${taskCount} 条任务行 · ${(
      totalBytes / 1024
    ).toFixed(1)} KiB`,
    '',
    '## 结论（本机本进程）',
    '',
    `- 冷启动全量扫描（metadata 不可用 → 内容兜底）：中位 ${ms(median(cold))}，` +
      `每轮读 ${coldReads} 次正文 / ${(coldBytes / 1024).toFixed(1)} KiB。`,
    `- 暖启动全量扫描（metadata 已给出 listItems，行原文仍要回读）：中位 ${ms(median(warm))}，` +
      `每轮读 ${warmReads} 次正文。`,
    `- 增量（改 1 个文件后 modify + metadata changed 合并）：中位 ${ms(median(incremental))}，` +
      `p95 ${ms(percentile(incremental, 95))}（20 次）。`,
    `- 写回（单文件 40 条任务，${options.writes} 次 updateTask）：总 ${ms(
      writeback.reduce((sum, value) => sum + value, 0),
    )}，p50 ${ms(percentile(writeback, 50))}，p95 ${ms(percentile(writeback, 95))}。`,
    '',
    '口径说明：',
    '',
    '- 冷 / 暖的差别只在 metadataCache 是否给出 `listItems`；两者都会 `cachedRead` 正文。' +
      '旧需求书「不读文件内容、2000 篇 ≤ 200ms」不再当作验收门，现行口径见 `例外与兼容说明.md`；本包不改扫描实现、不做性能改造。',
    '- 写回数字沿用既有哨兵的形状（单文件多任务、逐条写回），**不是**用户 SLA；' +
      '测试里的 4s / 40ms 门禁仍是回归哨兵，不放宽也不改写。',
    '- 空 `listItems` 分两种口径测：未 resolved 时走内容兜底（应扫到全部任务），' +
      '已 resolved 时采信空数组（应扫到 0）。旧实现两者都当 0，是本包要修的漏扫。',
    '- metadata 是测量脚本用 `scanTaskLines` 造的替身（与 `tests/helpers/memoryVault.ts` 同口径），' +
      '不是真机 `metadataCache`；真机数字尚未测到。',
    '',
    '## 明细',
    '',
    '| 场景 | 轮数 | 中位 | p95 | 全部（ms） |',
    '| --- | --- | --- | --- | --- |',
    `| 冷启动全量（无 metadata） | ${cold.length} | ${ms(median(cold))} | ${ms(
      percentile(cold, 95),
    )} | ${cold.map((v) => v.toFixed(1)).join(' / ')} |`,
    `| 暖启动全量（有 metadata） | ${warm.length} | ${ms(median(warm))} | ${ms(
      percentile(warm, 95),
    )} | ${warm.map((v) => v.toFixed(1)).join(' / ')} |`,
    `| 空 listItems + 未 resolved（内容兜底） | 1 | ${ms(median(emptyDurations))} | — | ${
      emptyDurations.map((v) => v.toFixed(1)).join(' / ')
    } |`,
    `| 索引到的任务数（未 resolved 兜底） | — | ${emptyTasks} | — | 期望 ${taskCount} |`,
    `| 空 listItems + 已 resolved（采信空数组） | 1 | ${ms(emptySettled.duration)} | — | ${
      emptySettled.duration.toFixed(1)
    } |`,
    `| 索引到的任务数（已 resolved） | — | ${emptySettled.tasks} | — | 期望 0 |`,
    `| 增量单文件重索引 | ${incremental.length} | ${ms(median(incremental))} | ${ms(
      percentile(incremental, 95),
    )} | — |`,
    `| 写回单条 | ${writeback.length} | ${ms(percentile(writeback, 50))} | ${ms(
      percentile(writeback, 95),
    )} | 总 ${ms(writeback.reduce((sum, value) => sum + value, 0))} |`,
    '',
  ].join('\n');

  process.stdout.write(`${report}\n`);
  if (options.out) {
    await fsp.mkdir(path.dirname(options.out), { recursive: true });
    await fsp.writeFile(options.out, report, 'utf8');
    process.stdout.write(`\n已写入 ${options.out}\n`);
  }
}

void main().catch((error) => {
  console.error('基线测量失败', error);
  process.exitCode = 1;
});
