/**
 * 任务表（0.7 / 0.8.0）的纯计算：筛选、分组、排序与展示格式。
 *
 * 只读 `Task` / `Project` 已有字段，不引入新 Markdown 字段，也不改任何 task token。
 * - 优先级只用四象限 `#Q1`–`#Q4`；
 * - 状态只有未完成 / 已完成两种；
 * - 分组支持不分组 / 按象限 / 按项目 / 按状态。
 */
import type { Project, Quadrant, Task } from './types';
import { compareZh } from './collator';
import { t } from '../i18n';
import { parseDate } from '../storage/date';

export type TableFilter = 'all' | 'open' | 'done' | 'today' | 'overdue' | 'nodate' | 'q1';
export type TableGroupBy = 'none' | 'quadrant' | 'project' | 'status';
export type TableSort =
  | 'source'
  | 'id'
  | 'done'
  | 'title'
  | 'type'
  | 'quadrant'
  | 'status'
  | 'project'
  | 'sub'
  | 'est'
  | 'sched'
  | 'due'
  | 'note'
  | 'desc'
  | 'doneAt';
export type TableSortDir = 1 | -1;
export type TablePresetId = 'default' | 'all' | 'project';

export interface TablePreset {
  id: TablePresetId;
  filter: TableFilter;
  groupBy: TableGroupBy;
  sort: TableSort;
}

export const TABLE_PRESETS: readonly TablePreset[] = [
  { id: 'default', filter: 'all', groupBy: 'none', sort: 'source' },
  { id: 'all', filter: 'all', groupBy: 'none', sort: 'due' },
  { id: 'project', filter: 'open', groupBy: 'project', sort: 'due' },
] as const;

export const TABLE_FILTERS: readonly TableFilter[] = [
  'all',
  'open',
  'done',
  'today',
  'overdue',
  'nodate',
  'q1',
] as const;

export const TABLE_QUICK_FILTERS: readonly TableFilter[] = [
  'all',
  'open',
  'today',
  'overdue',
  'done',
  'q1',
] as const;

export const TABLE_GROUPS: readonly TableGroupBy[] = [
  'none',
  'quadrant',
  'project',
  'status',
] as const;

export interface TableGroup {
  /** 分组键；不分组时为 ''，无项目 / 无象限用空键表示。 */
  key: string;
  label: string;
  tasks: Task[];
}

export interface TableViewOptions {
  filter?: TableFilter;
  groupBy?: TableGroupBy;
  sort?: TableSort;
  sortDir?: TableSortDir;
  subtasks?: ReadonlyMap<string, SubtaskProgress>;
  query?: string;
  today?: string;
}

function isOpen(task: Task): boolean {
  return task.status !== 'done';
}

function validDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}

/** 未完成任务且截止日早于今天（按本地日期字符串比较）。 */
export function isTaskOverdue(task: Task, today: string): boolean {
  const due = validDate(task.dueDate);
  return isOpen(task) && Boolean(due && due < today);
}

/** 未完成任务且截止日就是今天。 */
export function isTaskDueToday(task: Task, today: string): boolean {
  const due = validDate(task.dueDate);
  return isOpen(task) && due === today;
}

/** 预估时长的短写法：整小时用 `2h`，否则用 `90m`；0 / 缺省为空串。 */
export function formatEstimate(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return '';
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** 短日期 `M/D`（如 `2026-01-09` → `1/9`）；非法或空值返回空串。 */
export function formatShortDate(iso: string | undefined): string {
  const value = validDate(iso);
  if (!value) return '';
  const [, month, day] = value.split('-');
  return `${Number(month)}/${Number(day)}`;
}

/** 合计时长（小时，保留 1 位小数，整数不带 `.0`）；0 / 非法值返回 `0h`。 */
export function formatTotalHours(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0h';
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours}h`;
}

/** 项目显示名：优先项目表里的名字，找不到时回退 task.projectId。 */
export function projectLabel(
  projectId: string | undefined,
  projects: readonly Project[] | ReadonlyMap<string, string>,
): string {
  const key = (projectId ?? '').trim();
  if (!key) return '';
  if (projects instanceof Map) {
    const lookup: ReadonlyMap<string, string> = projects;
    return lookup.get(key) ?? key;
  }
  const found = (projects as readonly Project[]).find(
    (project) => project.slug === key || project.id === key,
  );
  return found?.name ?? key;
}

/** 构造项目 id → 名称的查找表。 */
export function projectNameMap(projects: readonly Project[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const project of projects) {
    if (project.slug) map.set(project.slug, project.name);
    if (project.id) map.set(project.id, project.name);
  }
  return map;
}

/** 四象限优先级文案：`Q1 · 重要 · 紧急`。 */
export function quadrantLabel(quadrant: Quadrant | undefined): string {
  if (!quadrant) return '';
  const key = quadrant.toLowerCase() as 'q1' | 'q2' | 'q3' | 'q4';
  return `${quadrant} · ${t(`todo.quadrant.${key}.title`)}`;
}

function matchesFilter(task: Task, filter: TableFilter, today: string): boolean {
  switch (filter) {
    case 'open':
      return isOpen(task);
    case 'done':
      return !isOpen(task);
    case 'today': {
      if (!isOpen(task)) return false;
      return validDate(task.scheduledDate) === today || validDate(task.dueDate) === today;
    }
    case 'overdue':
      return isTaskOverdue(task, today);
    case 'nodate':
      return isOpen(task) && !validDate(task.scheduledDate) && !validDate(task.dueDate);
    case 'q1':
      return task.quadrant === 'Q1';
    case 'all':
    default:
      return true;
  }
}

const TASK_HAYSTACK_CACHE = new WeakMap<Task, string>();

function getTaskBaseHaystack(task: Task): string {
  let cached = TASK_HAYSTACK_CACHE.get(task);
  if (cached !== undefined) return cached;
  cached = [
    task.id,
    task.title,
    task.description ?? '',
    task.projectId ?? '',
    task.taskType ?? '',
    task.linkedNote ?? '',
    task.quadrant ?? '',
    (task.tags ?? []).join(' '),
  ]
    .join('\n')
    .toLowerCase();
  TASK_HAYSTACK_CACHE.set(task, cached);
  return cached;
}

/** 按筛选条件与搜索词过滤任务，保持输入顺序。 */
export function filterTableTasks(
  tasks: readonly Task[],
  options: TableViewOptions & { projects?: readonly Project[] } = {},
): Task[] {
  const filter = options.filter ?? 'all';
  const today = options.today ?? '';
  const query = (options.query ?? '').trim().toLowerCase();
  const names = options.projects ? projectNameMap(options.projects) : null;
  return tasks.filter((task) => {
    if (!matchesFilter(task, filter, today)) return false;
    if (!query) return true;
    if (getTaskBaseHaystack(task).includes(query)) return true;
    if (names) {
      return projectLabel(task.projectId, names).toLowerCase().includes(query);
    }
    return false;
  });
}

/** 单次遍历统计各筛选项的数量。 */
export function computeTableFilterCounts(
  tasks: readonly Task[],
  today: string,
): Record<TableFilter, number> {
  const counts: Record<TableFilter, number> = {
    all: 0,
    open: 0,
    done: 0,
    today: 0,
    overdue: 0,
    nodate: 0,
    q1: 0,
  };
  for (const task of tasks) {
    counts.all += 1;
    if (isOpen(task)) counts.open += 1;
    else counts.done += 1;
    if (matchesFilter(task, 'today', today)) counts.today += 1;
    if (isTaskOverdue(task, today)) counts.overdue += 1;
    if (matchesFilter(task, 'nodate', today)) counts.nodate += 1;
    if (task.quadrant === 'Q1') counts.q1 += 1;
  }
  return counts;
}

function compareText(a: string, b: string): number {
  return compareZh(a, b);
}

function compareNumber(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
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

function statusRank(task: Task): number {
  return task.status === 'done' ? 1 : 0;
}

/** 按排序方式与方向返回新数组；`source` 保持原顺序。 */
export function sortTableTasks(
  tasks: readonly Task[],
  sort: TableSort,
  projects: readonly Project[] = [],
  sortDir: TableSortDir = 1,
  subtasks?: ReadonlyMap<string, SubtaskProgress>,
): Task[] {
  if (sort === 'source') return [...tasks];
  const names = projectNameMap(projects);
  const isNumericSort =
    sort === 'done' ||
    sort === 'quadrant' ||
    sort === 'status' ||
    sort === 'sub' ||
    sort === 'est';

  const keyed = tasks.map((task) => {
    let key: string | number = '';
    switch (sort) {
      case 'id':
        key = task.id;
        break;
      case 'done':
      case 'status':
        key = statusRank(task);
        break;
      case 'title':
        key = task.title;
        break;
      case 'type':
        key = task.taskType ?? '';
        break;
      case 'quadrant':
        key = quadrantRank(task.quadrant);
        break;
      case 'project':
        key = projectLabel(task.projectId, names);
        break;
      case 'sub': {
        const progress = subtasks?.get(task.id);
        key = !progress || progress.total <= 0 ? Number.POSITIVE_INFINITY : progress.done / progress.total;
        break;
      }
      case 'est':
        key = task.estimatedMinutes ?? Number.POSITIVE_INFINITY;
        break;
      case 'sched':
        key = validDate(task.scheduledDate) ?? '9999-99-99';
        break;
      case 'due':
        key = validDate(task.dueDate) ?? '9999-99-99';
        break;
      case 'note':
        key = task.linkedNote ?? '';
        break;
      case 'desc':
        key = task.description ?? '';
        break;
      case 'doneAt':
        key = validDate(task.completedAt) ?? '9999-99-99';
        break;
      default:
        key = 0;
    }
    const due = validDate(task.dueDate) ?? '9999-99-99';
    return { task, key, due };
  });

  keyed.sort((a, b) => {
    let value = 0;
    if (isNumericSort) {
      value = compareNumber(a.key as number, b.key as number);
    } else if (sort === 'sched' || sort === 'due' || sort === 'doneAt') {
      value = a.key === b.key ? 0 : a.key < b.key ? -1 : 1;
    } else {
      value = compareText(a.key as string, b.key as string);
    }
    if (value !== 0) return value * sortDir;
    // 稳定兜底：按截止日、标题排序，保证同值行顺序可复现。
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    return compareText(a.task.title, b.task.title);
  });

  return keyed.map((item) => item.task);
}

/**
 * 把任务按项目、四象限或状态分组；`none` 返回单个无标题组。
 * 组内任务顺序跟随 `sortTableTasks` 的排序结果。
 */
export function groupTableTasks(
  tasks: readonly Task[],
  groupBy: TableGroupBy,
  projects: readonly Project[] = [],
): TableGroup[] {
  if (groupBy === 'none') {
    return [{ key: '', label: '', tasks: [...tasks] }];
  }
  const names = projectNameMap(projects);
  const buckets = new Map<string, Task[]>();
  for (const task of tasks) {
    let key: string;
    if (groupBy === 'project') {
      key = (task.projectId ?? '').trim();
    } else if (groupBy === 'status') {
      key = task.status === 'done' ? 'done' : 'open';
    } else {
      key = task.quadrant ?? '';
    }
    const list = buckets.get(key);
    if (list) list.push(task);
    else buckets.set(key, [task]);
  }
  const keys = [...buckets.keys()];
  if (groupBy === 'quadrant') {
    keys.sort((a, b) => quadrantRank(a as Quadrant | undefined) - quadrantRank(b as Quadrant | undefined));
  } else if (groupBy === 'status') {
    keys.sort((a, b) => {
      if (a === b) return 0;
      return a === 'open' ? -1 : 1;
    });
  } else {
    keys.sort((a, b) => {
      const la = a ? projectLabel(a, names) : t('table.noProject');
      const lb = b ? projectLabel(b, names) : t('table.noProject');
      if (!a && b) return 1;
      if (a && !b) return -1;
      return compareText(la, lb);
    });
  }
  return keys.map((key) => ({
    key,
    label:
      groupBy === 'project'
        ? key
          ? projectLabel(key, names)
          : t('table.noProject')
        : groupBy === 'status'
          ? key === 'done'
            ? t('table.status.done')
            : t('table.status.open')
          : key
            ? quadrantLabel(key as Quadrant)
            : t('table.noQuadrant'),
    tasks: buckets.get(key) ?? [],
  }));
}

/** 子任务进度：已完成数 / 子任务数。 */
export interface SubtaskProgress {
  done: number;
  total: number;
}

/** Markdown 缩进宽度：空格按 1，Tab 按 4（只用于比较深浅）。 */
function indentWidth(raw: string): number {
  const leading = /^[ \t]*/.exec(raw)?.[0] ?? '';
  let width = 0;
  for (const char of leading) width += char === '\t' ? 4 : 1;
  return width;
}

/**
 * 按 Markdown 缩进统计每条任务的连续子任务进度。
 *
 * 同一文件内按行号排列；任务下方、缩进更深的连续任务都算它的子任务
 * （含更深层的后代），遇到缩进不深于自己的任务即停止。没有子任务的任务
 * 不出现在结果表里，界面上显示为空。
 */
export function computeSubtaskProgress(
  tasks: readonly Task[],
): ReadonlyMap<string, SubtaskProgress> {
  const byFile = new Map<string, Task[]>();
  for (const task of tasks) {
    const list = byFile.get(task.filePath);
    if (list) list.push(task);
    else byFile.set(task.filePath, [task]);
  }
  const result = new Map<string, SubtaskProgress>();
  for (const list of byFile.values()) {
    const ordered = [...list].sort((a, b) => a.line - b.line);
    for (let index = 0; index < ordered.length; index += 1) {
      const parent = ordered[index];
      const parentIndent = indentWidth(parent.raw);
      let total = 0;
      let done = 0;
      for (let next = index + 1; next < ordered.length; next += 1) {
        const child = ordered[next];
        if (indentWidth(child.raw) <= parentIndent) break;
        total += 1;
        if (child.status === 'done') done += 1;
      }
      if (total > 0) result.set(parent.id, { done, total });
    }
  }
  return result;
}

/** 筛选 → 排序 → 分组，一步产出任务表视图所需行。 */
export function buildTableGroups(
  tasks: readonly Task[],
  options: TableViewOptions & { projects?: readonly Project[] } = {},
): TableGroup[] {
  const projects = options.projects ?? [];
  const today = options.today ?? '';
  const filtered = filterTableTasks(tasks, { ...options, today, projects });
  const sorted = sortTableTasks(
    filtered,
    options.sort ?? 'source',
    projects,
    options.sortDir ?? 1,
    options.subtasks,
  );
  return groupTableTasks(sorted, options.groupBy ?? 'none', projects);
}

/** 缓存命中 / 失效计数，便于单测直接断言快照版本化缓存行为。 */
export interface TableModelCacheStats {
  subtaskHits: number;
  subtaskMisses: number;
  groupsHits: number;
  groupsMisses: number;
}

interface VersionCacheEntry<T> {
  key: string;
  value: T;
}

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function identityOf(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const obj = value;
  let id = objectIds.get(obj);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(obj, id);
  }
  return String(id);
}

function versionKey(snapshotVersion: number | undefined, optimisticRev: number): string | null {
  if (typeof snapshotVersion !== 'number' || !Number.isFinite(snapshotVersion)) return null;
  return `${snapshotVersion}:${optimisticRev}`;
}

function projectsSignature(projects: readonly Project[] | undefined): string {
  if (!projects || projects.length === 0) return '0';
  let signature = String(projects.length);
  for (const project of projects) {
    signature += `\u0001${project.id}\u0002${project.slug ?? ''}\u0002${project.name}`;
  }
  return signature;
}

function groupsSignature(
  options: TableViewOptions & { projects?: readonly Project[] },
): string {
  const parts = [
    options.filter ?? 'all',
    options.groupBy ?? 'none',
    options.sort ?? 'source',
    options.sortDir ?? 1,
    options.query ?? '',
    options.today ?? '',
    projectsSignature(options.projects),
  ];
  // 子任务排序时，进度映射也参与排序结果；用对象身份做 O(1) 签名。
  if ((options.sort ?? 'source') === 'sub' && options.subtasks) {
    parts.push(`sub:${identityOf(options.subtasks)}`);
  } else {
    parts.push('sub:');
  }
  return parts.join('\u0001');
}

/**
 * 0.8.0 任务表模型缓存：
 * - 子任务进度按 (repository snapshotVersion, optimisticRev) 缓存；
 * - 分组 / 排序 / 筛选结果按 (snapshotVersion, optimisticRev, 筛选+分组+排序签名) 缓存。
 *
 * 本地乐观补丁 / 回滚会递增 optimisticRev 主动失效；无 snapshotVersion 的
 * 测试替身 / 旧宿主不缓存，保持原有「每次重算」语义。
 */
export class TableModelCache {
  private subtasks: VersionCacheEntry<ReadonlyMap<string, SubtaskProgress>> | null = null;
  private groupsCache: VersionCacheEntry<TableGroup[]> | null = null;
  readonly stats: TableModelCacheStats = {
    subtaskHits: 0,
    subtaskMisses: 0,
    groupsHits: 0,
    groupsMisses: 0,
  };

  subtaskProgress(
    tasks: readonly Task[],
    snapshotVersion?: number,
    optimisticRev = 0,
  ): ReadonlyMap<string, SubtaskProgress> {
    const key = versionKey(snapshotVersion, optimisticRev);
    if (key !== null && this.subtasks?.key === key) {
      this.stats.subtaskHits += 1;
      return this.subtasks.value;
    }
    this.stats.subtaskMisses += 1;
    const value = computeSubtaskProgress(tasks);
    if (key !== null) this.subtasks = { key, value };
    return value;
  }

  tableGroups(
    tasks: readonly Task[],
    options: TableViewOptions & { projects?: readonly Project[] } = {},
    snapshotVersion?: number,
    optimisticRev = 0,
  ): TableGroup[] {
    const base = versionKey(snapshotVersion, optimisticRev);
    const key = base === null ? null : `${base}\u0003${groupsSignature(options)}`;
    if (key !== null && this.groupsCache?.key === key) {
      this.stats.groupsHits += 1;
      return this.groupsCache.value;
    }
    this.stats.groupsMisses += 1;
    const value = buildTableGroups(tasks, options);
    if (key !== null) this.groupsCache = { key, value };
    return value;
  }

  /** 清空两类缓存（仓库重建 / 视图强制刷新时用）。 */
  clear(): void {
    this.subtasks = null;
    this.groupsCache = null;
  }

  resetStats(): void {
    this.stats.subtaskHits = 0;
    this.stats.subtaskMisses = 0;
    this.stats.groupsHits = 0;
    this.stats.groupsMisses = 0;
  }
}

const cachesByOwner = new WeakMap<object, TableModelCache>();

/** 同一仓库 / 视图壳共享一份缓存（重新打开未变更数据的视图也能命中）。 */
export function getTableModelCache(owner: object): TableModelCache {
  let cache = cachesByOwner.get(owner);
  if (!cache) {
    cache = new TableModelCache();
    cachesByOwner.set(owner, cache);
  }
  return cache;
}

/** 显式创建一个独立缓存实例（单测 / 多视图隔离用）。 */
export function createTableModelCache(): TableModelCache {
  return new TableModelCache();
}

const defaultTableModelCache = new TableModelCache();

/** 便捷缓存包装：未传 cache 时使用模块级默认实例。 */
export function computeSubtaskProgressCached(
  tasks: readonly Task[],
  snapshotVersion?: number,
  optimisticRev = 0,
  cache: TableModelCache = defaultTableModelCache,
): ReadonlyMap<string, SubtaskProgress> {
  return cache.subtaskProgress(tasks, snapshotVersion, optimisticRev);
}

/** 便捷缓存包装：未传 cache 时使用模块级默认实例。 */
export function buildTableGroupsCached(
  tasks: readonly Task[],
  options: TableViewOptions & { projects?: readonly Project[] } = {},
  snapshotVersion?: number,
  optimisticRev = 0,
  cache: TableModelCache = defaultTableModelCache,
): TableGroup[] {
  return cache.tableGroups(tasks, options, snapshotVersion, optimisticRev);
}

/** 清空模块级默认缓存（单测隔离 / 重载用）。 */
export function clearTableModelCaches(): void {
  defaultTableModelCache.clear();
  defaultTableModelCache.resetStats();
}
