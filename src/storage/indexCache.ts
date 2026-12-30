/**
 * 冷启动温缓存（`index-cache.json`）的 schema、序列化与校验。
 *
 * 缓存文件存放在插件目录内，通过 `VaultPort.readDisk` / `writeDisk` 读写，
 * 绝不写入 `data.json`。它只是展示快照：`scanComplete` 仍必须等真实
 * `build()` 完成，写回与 `whenTaskScanSettled()` 不会被温缓存提前放行。
 */
import type { Task } from '../model/types';
import { QUADRANTS, TASK_RESULTS, isTaskColor } from '../model/types';
import { normalizeScanRules } from './scanScope';
import { normalizePath } from './vaultPort';
import { createTimeSlicer, type TimeSlicer } from './yieldToMain';

export const INDEX_CACHE_VERSION = 1;
export const INDEX_CACHE_FILENAME = 'index-cache.json';

export interface IndexCacheFileEntry {
  mtime: number;
  size: number;
  tasks: Task[];
}

export interface IndexCacheData {
  version: typeof INDEX_CACHE_VERSION;
  scanScopeKey: string;
  files: Record<string, IndexCacheFileEntry>;
}

export interface IndexCacheScopeInput {
  rootFolder: string;
  scanInclude?: readonly string[];
  scanExclude?: readonly string[];
}

/** 扫描范围指纹：规则或根目录变化时旧缓存自动失效。 */
export function computeScanScopeKey(input: IndexCacheScopeInput): string {
  return JSON.stringify({
    root: normalizePath(input.rootFolder || 'Tend'),
    include: normalizeScanRules(input.scanInclude ?? []),
    exclude: normalizeScanRules(input.scanExclude ?? []),
  });
}

type TaskPriority = NonNullable<Task['priority']>;
const PRIORITIES: readonly TaskPriority[] = ['highest', 'high', 'medium', 'low', 'lowest'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && allowed.some((item) => item === value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 校验并还原一条缓存任务；任何字段类型不符都宁可丢弃这一条。 */
function parseCachedTask(value: unknown, expectedPath: string): Task | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || !value.id) return null;
  if (typeof value.filePath !== 'string' || value.filePath !== expectedPath) return null;
  if (typeof value.raw !== 'string') return null;
  if (typeof value.line !== 'number' || !Number.isInteger(value.line) || value.line < 0) return null;
  if (typeof value.title !== 'string') return null;
  if (value.status !== 'open' && value.status !== 'done') return null;
  if (!Array.isArray(value.tags) || !value.tags.every((tag) => typeof tag === 'string')) {
    return null;
  }
  const task: Task = {
    id: value.id,
    filePath: value.filePath,
    raw: value.raw,
    line: value.line,
    title: value.title,
    status: value.status,
    tags: [...value.tags],
  };
  const blockId = optionalString(value.blockId);
  if (blockId !== undefined) task.blockId = blockId;
  const estimatedMinutes = optionalNumber(value.estimatedMinutes);
  if (estimatedMinutes !== undefined) task.estimatedMinutes = estimatedMinutes;
  if (isOneOf(value.quadrant, QUADRANTS)) task.quadrant = value.quadrant;
  const dueDate = optionalString(value.dueDate);
  if (dueDate !== undefined) task.dueDate = dueDate;
  const scheduledDate = optionalString(value.scheduledDate);
  if (scheduledDate !== undefined) task.scheduledDate = scheduledDate;
  const startDate = optionalString(value.startDate);
  if (startDate !== undefined) task.startDate = startDate;
  const completedAt = optionalString(value.completedAt);
  if (completedAt !== undefined) task.completedAt = completedAt;
  const projectId = optionalString(value.projectId);
  if (projectId !== undefined) task.projectId = projectId;
  if (value.category === 'task' || value.category === 'plan') task.category = value.category;
  if (isOneOf(value.priority, PRIORITIES)) task.priority = value.priority;
  const recurrence = optionalString(value.recurrence);
  if (recurrence !== undefined) task.recurrence = recurrence;
  const description = optionalString(value.description);
  if (description !== undefined) task.description = description;
  const linkedNote = optionalString(value.linkedNote);
  if (linkedNote !== undefined) task.linkedNote = linkedNote;
  if (isTaskColor(value.taskColor)) task.taskColor = value.taskColor;
  const taskIcon = optionalString(value.taskIcon);
  if (taskIcon !== undefined) task.taskIcon = taskIcon;
  const taskType = optionalString(value.taskType);
  if (taskType !== undefined) task.taskType = taskType;
  if (isOneOf(value.result, TASK_RESULTS)) task.result = value.result;
  const createdAt = optionalString(value.createdAt);
  if (createdAt !== undefined) task.createdAt = createdAt;
  const updatedAt = optionalString(value.updatedAt);
  if (updatedAt !== undefined) task.updatedAt = updatedAt;
  return task;
}

/**
 * 校验单个文件条目。任何一条任务损坏 / 非对象 / 字段校验失败都让整个文件
 * 条目作废（不能只丢掉坏任务却保留文件签名，否则该文件的真实任务会被缓存
 * 永久遮蔽）。返回 null 表示该文件不能使用缓存，必须重读原始 Markdown。
 */
function parseIndexFileEntry(path: string, entry: unknown): IndexCacheFileEntry | null {
  if (!isRecord(entry)) return null;
  const mtime = optionalNumber(entry.mtime);
  const size = optionalNumber(entry.size);
  if (mtime === undefined || size === undefined) return null;
  if (!Array.isArray(entry.tasks)) return null;
  const tasks: Task[] = [];
  for (const rawTask of entry.tasks) {
    const task = parseCachedTask(rawTask, path);
    if (!task) return null;
    tasks.push(task);
  }
  return { mtime, size, tasks };
}

function parseIndexCacheHeader(
  raw: string,
  expectedScopeKey: string,
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.version !== INDEX_CACHE_VERSION) return null;
  if (parsed.scanScopeKey !== expectedScopeKey) return null;
  if (!isRecord(parsed.files)) return null;
  return parsed;
}

/**
 * 解析并校验缓存 JSON。版本或扫描范围指纹不符、结构损坏、空串都返回 null，
 * 调用方据此安静回退到真实扫描。
 */
export function parseIndexCache(raw: string, expectedScopeKey: string): IndexCacheData | null {
  const parsed = parseIndexCacheHeader(raw, expectedScopeKey);
  if (!parsed) return null;
  const source = parsed.files as Record<string, unknown>;
  const files: Record<string, IndexCacheFileEntry> = {};
  for (const [path, entry] of Object.entries(source)) {
    const valid = parseIndexFileEntry(path, entry);
    if (!valid) continue;
    files[path] = valid;
  }
  return {
    version: INDEX_CACHE_VERSION,
    scanScopeKey: expectedScopeKey,
    files,
  };
}

/**
 * 异步版本：大缓存校验时按时间片让出主线程（小缓存不额外产生宏任务）。
 */
export async function parseIndexCacheAsync(
  raw: string,
  expectedScopeKey: string,
  slicer: TimeSlicer = createTimeSlicer(),
): Promise<IndexCacheData | null> {
  const parsed = parseIndexCacheHeader(raw, expectedScopeKey);
  if (!parsed) return null;
  const source = parsed.files as Record<string, unknown>;
  const files: Record<string, IndexCacheFileEntry> = {};
  let count = 0;
  for (const [path, entry] of Object.entries(source)) {
    const valid = parseIndexFileEntry(path, entry);
    if (valid) files[path] = valid;
    count += 1;
    if (count >= 32) {
      await slicer.maybeYield(count);
      count = 0;
    }
  }
  return {
    version: INDEX_CACHE_VERSION,
    scanScopeKey: expectedScopeKey,
    files,
  };
}

/** 序列化缓存数据（保持紧凑 JSON，便于大库快速读写）。 */
export function serializeIndexCache(data: IndexCacheData): string {
  return JSON.stringify(data);
}

/**
 * 异步序列化：逐文件条目拼接 JSON，并按时间片让出主线程。
 * 输出与 {@link serializeIndexCache} 等价的紧凑 JSON。
 */
export async function serializeIndexCacheAsync(
  data: IndexCacheData,
  slicer: TimeSlicer = createTimeSlicer(),
): Promise<string> {
  const parts: string[] = [];
  let count = 0;
  for (const [path, entry] of Object.entries(data.files)) {
    parts.push(`${JSON.stringify(path)}:${JSON.stringify(entry)}`);
    count += 1;
    if (count >= 32) {
      await slicer.maybeYield(count);
      count = 0;
    }
  }
  const header =
    `{"version":${JSON.stringify(data.version)},` +
    `"scanScopeKey":${JSON.stringify(data.scanScopeKey)},"files":{`;
  return `${header}${parts.join(',')}}}`;
}
