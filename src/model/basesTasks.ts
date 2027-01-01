/**
 * Obsidian Bases 任务视图的纯过滤 / 排序辅助。
 *
 * 只读取 Bases entry 的文件路径与现有 Task 字段，不改变 Markdown 任务行存储，
 * 也不创建新的全库扫描。真正的任务数据始终来自 TendRepository。
 */
import type { Quadrant, Task } from './types';
import { compareZh } from './collator';
import { normalizePath } from '../storage/vaultPort';

export type BasesTaskQuadrantFilter = 'all' | 'q1' | 'q2' | 'q3' | 'q4';
export type BasesTaskSort = 'default' | 'due' | 'scheduled' | 'priority' | 'title';

export interface BasesTaskViewOptions {
  showCompleted: boolean;
  quadrantFilter: BasesTaskQuadrantFilter;
  sortBy: BasesTaskSort;
}

export const DEFAULT_BASES_TASK_OPTIONS: BasesTaskViewOptions = {
  showCompleted: false,
  quadrantFilter: 'all',
  sortBy: 'default',
} as const;

export const BASES_TASK_QUADRANT_FILTERS: readonly BasesTaskQuadrantFilter[] = [
  'all',
  'q1',
  'q2',
  'q3',
  'q4',
] as const;

export const BASES_TASK_SORTS: readonly BasesTaskSort[] = [
  'default',
  'due',
  'scheduled',
  'priority',
  'title',
] as const;

/** Bases entry 的最小结构；Obsidian 的真实 BasesEntry 也满足它。 */
export interface BasesEntryLike {
  file?: {
    path?: unknown;
  } | null;
}

export interface BasesQueryResultLike {
  data?: readonly BasesEntryLike[] | null;
}

/** 规整 Bases entry 里的文件路径。 */
export function normalizeBasesFilePath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  const normalized = normalizePath(trimmed);
  return normalized || null;
}

/** 从 Bases 查询结果（或 groupedData）提取去重后的笔记路径集合。 */
export function extractBasesFilePaths(source: unknown): Set<string> {
  const result = new Set<string>();
  const addEntry = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object') return;
    const file = (entry as BasesEntryLike).file;
    const normalized = normalizeBasesFilePath(file?.path);
    if (normalized) result.add(normalized);
  };

  if (!source || typeof source !== 'object') return result;
  const record = source as {
    data?: unknown;
    groupedData?: unknown;
  };
  if (Array.isArray(record.data)) {
    for (const entry of record.data) addEntry(entry);
  } else if (Array.isArray(record.groupedData)) {
    for (const group of record.groupedData) {
      if (!group || typeof group !== 'object') continue;
      const entries = (group as { entries?: unknown }).entries;
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) addEntry(entry);
    }
  }
  return result;
}

function normalizeQuadrantFilter(value: unknown): BasesTaskQuadrantFilter {
  if (typeof value !== 'string') return DEFAULT_BASES_TASK_OPTIONS.quadrantFilter;
  const text = value.trim().toLowerCase();
  if (text === 'q1' || text === 'q2' || text === 'q3' || text === 'q4') return text;
  if (text === '1' || text === '2' || text === '3' || text === '4') {
    return `q${text}` as BasesTaskQuadrantFilter;
  }
  return 'all';
}

function normalizeSort(value: unknown): BasesTaskSort {
  if (typeof value !== 'string') return DEFAULT_BASES_TASK_OPTIONS.sortBy;
  const text = value.trim().toLowerCase();
  if (
    text === 'due' ||
    text === 'scheduled' ||
    text === 'priority' ||
    text === 'title'
  ) {
    return text;
  }
  return 'default';
}

function normalizeShowCompleted(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return DEFAULT_BASES_TASK_OPTIONS.showCompleted;
}

/** 从 BasesViewConfigLike.get(key) 读取并规整三个任务级选项。 */
export function readBasesTaskOptions(
  getter: ((key: string) => unknown) | undefined | null,
): BasesTaskViewOptions {
  if (typeof getter !== 'function') return { ...DEFAULT_BASES_TASK_OPTIONS };
  const read = (key: string): unknown => {
    try {
      return getter(key);
    } catch {
      return undefined;
    }
  };
  return {
    showCompleted: normalizeShowCompleted(read('showCompleted')),
    quadrantFilter: normalizeQuadrantFilter(read('quadrantFilter')),
    sortBy: normalizeSort(read('sortBy')),
  };
}

function validDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function compareDate(a: string | undefined, b: string | undefined): number {
  const da = validDate(a) ?? '9999-99-99';
  const db = validDate(b) ?? '9999-99-99';
  if (da === db) return 0;
  return da < db ? -1 : 1;
}

function quadrantOf(filter: BasesTaskQuadrantFilter): Quadrant | null {
  switch (filter) {
    case 'q1':
      return 'Q1';
    case 'q2':
      return 'Q2';
    case 'q3':
      return 'Q3';
    case 'q4':
      return 'Q4';
    default:
      return null;
  }
}

function quadrantRank(quadrant: Quadrant | undefined): number {
  switch (quadrant) {
    case 'Q1':
      return 1;
    case 'Q2':
      return 2;
    case 'Q3':
      return 3;
    case 'Q4':
      return 4;
    default:
      return 5;
  }
}

function compareText(a: string, b: string): number {
  return compareZh(a, b);
}

/**
 * 严格按 Bases entry 路径过滤任务，再应用 showCompleted / quadrantFilter / sortBy。
 */
export function selectBasesTasks(
  tasks: readonly Task[],
  filePaths: ReadonlySet<string> | readonly string[],
  options: BasesTaskViewOptions = DEFAULT_BASES_TASK_OPTIONS,
): Task[] {
  const allowed = new Set<string>();
  for (const raw of filePaths) {
    const normalized = normalizeBasesFilePath(raw);
    if (normalized) allowed.add(normalized);
  }
  if (allowed.size === 0) return [];
  const wantedQuadrant = quadrantOf(options.quadrantFilter);
  const filtered = tasks.filter((task) => {
    const path = normalizeBasesFilePath(task.filePath);
    if (!path || !allowed.has(path)) return false;
    if (!options.showCompleted && task.status === 'done') return false;
    if (wantedQuadrant && task.quadrant !== wantedQuadrant) return false;
    return true;
  });
  const rows = [...filtered];
  if (options.sortBy === 'default') return rows;
  rows.sort((a, b) => {
    let value = 0;
    switch (options.sortBy) {
      case 'due':
        value = compareDate(a.dueDate, b.dueDate);
        break;
      case 'scheduled':
        value = compareDate(a.scheduledDate, b.scheduledDate);
        break;
      case 'priority':
        value = quadrantRank(a.quadrant) - quadrantRank(b.quadrant);
        break;
      case 'title':
        value = compareText(a.title, b.title);
        break;
      default:
        value = 0;
    }
    if (value !== 0) return value;
    const byFile = compareText(a.filePath, b.filePath);
    if (byFile !== 0) return byFile;
    if (a.line !== b.line) return a.line - b.line;
    return compareText(a.title, b.title);
  });
  return rows;
}
