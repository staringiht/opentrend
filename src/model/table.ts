/**
 * 任务表（0.7）的纯计算：筛选、分组、排序与展示格式。
 *
 * 只读 `Task` / `Project` 已有字段，不引入新 Markdown 字段，也不改任何 task token。
 * - 优先级只用四象限 `#Q1`–`#Q4`；
 * - 状态只有未完成 / 已完成两种；
 * - 分组只支持不分组 / 按项目 / 按四象限，不按进行中 / 已完成分组。
 */
import type { Project, Quadrant, Task } from './types';
import { t } from '../i18n';
import { parseDate } from '../storage/date';

export type TableFilter = 'all' | 'open' | 'done' | 'today' | 'overdue' | 'nodate';
export type TableGroupBy = 'none' | 'project' | 'quadrant';
export type TableSort = 'source' | 'due' | 'title' | 'project' | 'quadrant';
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
] as const;

export const TABLE_GROUPS: readonly TableGroupBy[] = ['none', 'project', 'quadrant'] as const;

export interface TableGroup {
  /** 分组键；不分组时为 ''，无项目 / 无象限用空项目键表示。 */
  key: string;
  label: string;
  tasks: Task[];
}

export interface TableViewOptions {
  filter?: TableFilter;
  groupBy?: TableGroupBy;
  sort?: TableSort;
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
    case 'all':
    default:
      return true;
  }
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
    const haystack = [
      task.title,
      task.description ?? '',
      task.projectId ?? '',
      names ? projectLabel(task.projectId, names) : (task.projectId ?? ''),
    ]
      .join('\n')
      .toLowerCase();
    return haystack.includes(query);
  });
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'zh-Hans-CN');
}

function compareDate(a: string | undefined, b: string | undefined): number {
  const da = validDate(a) ?? '9999-99-99';
  const db = validDate(b) ?? '9999-99-99';
  if (da === db) return 0;
  return da < db ? -1 : 1;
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

/** 按排序方式返回新数组；`source` 保持原顺序。 */
export function sortTableTasks(
  tasks: readonly Task[],
  sort: TableSort,
  projects: readonly Project[] = [],
): Task[] {
  const rows = [...tasks];
  if (sort === 'source') return rows;
  const names = projectNameMap(projects);
  rows.sort((a, b) => {
    let value = 0;
    switch (sort) {
      case 'due':
        value = compareDate(a.dueDate, b.dueDate);
        break;
      case 'title':
        value = compareText(a.title, b.title);
        break;
      case 'project':
        value = compareText(projectLabel(a.projectId, names), projectLabel(b.projectId, names));
        break;
      case 'quadrant':
        value = quadrantRank(a.quadrant) - quadrantRank(b.quadrant);
        break;
      default:
        value = 0;
    }
    if (value !== 0) return value;
    // 稳定兜底：按截止日、标题排序，保证同值行顺序可复现。
    const due = compareDate(a.dueDate, b.dueDate);
    if (due !== 0) return due;
    return compareText(a.title, b.title);
  });
  return rows;
}

/**
 * 把任务按项目或四象限分组；`none` 返回单个无标题组。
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
  const sorted = sortTableTasks(filtered, options.sort ?? 'source', projects);
  return groupTableTasks(sorted, options.groupBy ?? 'none', projects);
}
