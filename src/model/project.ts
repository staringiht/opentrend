/**
 * 项目视图的纯逻辑（F-71–F-108）。
 *
 * 只做计算，不碰 DOM、不读仓库：
 * - 状态标签与三态循环（F-100）；
 * - 四筛选的分组与计数（F-73）；
 * - 项目卡的已进行 / 剩余天数、任务进度（F-74）；
 * - 基本信息里的完成率、时长汇总、时间跨度（F-102–F-105）；
 * - 创建时间 / 项目标识的展示格式（F-107）。
 *
 * 日期一律 `YYYY-MM-DD`，统一用 `src/storage/date.ts` 的日历日算术，
 * 避免本地时区把 00:00 算成前一天。任务与项目都取真实字段，缺日期时不编造数字。
 */
import type { Project, ProjectReviewUnit, ProjectStatus, Task } from './types';
import { PROJECT_STATUSES } from './types';
import { addDays, addMonths, compareDates, parseDate, todayLocal, weekdayOf } from '../storage/date';
import { t } from '../i18n';
import { WEEKDAY_LABELS, monthLabel } from '../i18n/datetime';

/** 五个筛选：原四个状态 + 「该回顾」。`all` 表示不过滤。 */
export type ProjectFilter = 'all' | ProjectStatus | 'review';

export interface ProjectFilterDefinition {
  id: ProjectFilter;
  label: string;
}

export const PROJECT_FILTERS: readonly ProjectFilterDefinition[] = [
  { id: 'all', label: t('proj.filter.all') },
  { id: 'active', label: t('proj.filter.active') },
  { id: 'archived', label: t('proj.filter.archived') },
  { id: 'closed', label: t('proj.filter.closed') },
  { id: 'review', label: t('proj.filter.review') },
] as const;

/** 状态徽章 / 状态胶囊文案。 */
export const PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  active: t('proj.status.active'),
  archived: t('proj.status.archived'),
  closed: t('proj.status.closed'),
};

export function projectStatusLabel(status: ProjectStatus): string {
  return PROJECT_STATUS_LABELS[status] ?? PROJECT_STATUS_LABELS.active;
}

/** 三态循环：进行中 → 已归档 → 已关闭 → 进行中（F-100）。 */
export function nextProjectStatus(status: ProjectStatus): ProjectStatus {
  const index = PROJECT_STATUSES.indexOf(status);
  return PROJECT_STATUSES[(index + 1) % PROJECT_STATUSES.length] ?? 'active';
}

/** 按筛选过滤项目；保持 Repository 的原始顺序。 */
export function filterProjects(
  projects: readonly Project[],
  filter: ProjectFilter,
  today: string = todayLocal(),
): Project[] {
  if (filter === 'all') return [...projects];
  if (filter === 'review') return projects.filter((project) => isReviewDue(project, today));
  return projects.filter((project) => project.status === filter);
}

/** 五筛选的实时计数。 */
export function countProjectsByStatus(
  projects: readonly Project[],
  today: string = todayLocal(),
): Record<ProjectFilter, number> {
  const counts: Record<ProjectFilter, number> = {
    all: projects.length,
    active: 0,
    archived: 0,
    closed: 0,
    review: 0,
  };
  for (const project of projects) {
    counts[project.status] += 1;
    if (isReviewDue(project, today)) counts.review += 1;
  }
  return counts;
}

/** 项目是否已设置完整、合法的回顾间隔。 */
export function hasProjectReview(
  project: Pick<Project, 'reviewEvery' | 'reviewUnit'>,
): project is Pick<Project, 'reviewEvery' | 'reviewUnit'> & {
  reviewEvery: number;
  reviewUnit: ProjectReviewUnit;
} {
  return (
    Number.isInteger(project.reviewEvery) &&
    (project.reviewEvery ?? 0) >= 1 &&
    (project.reviewUnit === 'day' ||
      project.reviewUnit === 'week' ||
      project.reviewUnit === 'month')
  );
}

/**
 * 是否「该回顾」：进行中 + 有效间隔 + 下次回顾日已到或已过。
 * 已归档 / 已关闭不计入，即使日期已经到期。
 */
export function isReviewDue(
  project: Pick<Project, 'status' | 'reviewEvery' | 'reviewUnit' | 'nextReview'>,
  today: string,
): boolean {
  if (project.status !== 'active') return false;
  if (!hasProjectReview(project)) return false;
  const next = normalizeDate(project.nextReview);
  if (!next || !normalizeDate(today)) return false;
  return next <= today;
}

/** 从某天起按间隔推算下一次回顾日。月末 / 跨月交给 `addMonths` 回落。 */
export function shiftReviewDate(
  from: string,
  every: number,
  unit: ProjectReviewUnit,
): string {
  const count = Math.max(1, Math.round(every));
  if (unit === 'week') return addDays(from, count * 7);
  if (unit === 'month') return addMonths(from, count);
  return addDays(from, count);
}

/** 回顾间隔的中文说明（界面上不写英文单位）。 */
export function reviewUnitLabel(unit: ProjectReviewUnit): string {
  if (unit === 'week') return t('proj.review.unit.week');
  if (unit === 'month') return t('proj.review.unit.month');
  return t('proj.review.unit.day');
}

/**
 * 项目的「起点」：优先真实 start，其次创建日期。
 * 两者都没有时返回 undefined —— 视图不该编造天数。
 */
export function projectAnchorDate(
  project: Pick<Project, 'startDate' | 'createdAt'>,
): string | undefined {
  return normalizeDate(project.startDate) ?? createdDate(project.createdAt);
}

/** 从 ISO / 日期时间字符串里取本地日历日（`YYYY-MM-DD`）。 */
export function createdDate(createdAt: string | undefined): string | undefined {
  if (!createdAt) return undefined;
  const text = createdAt.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
  if (dateOnly && parseDate(dateOnly)) return dateOnly;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return todayLocal(parsed);
}

/** 两个日历日之间的天数差（b - a）；非法日期返回 undefined。 */
export function daysBetween(a: string | undefined, b: string | undefined): number | undefined {
  const left = normalizeDate(a);
  const right = normalizeDate(b);
  if (!left || !right) return undefined;
  const start = parseDate(left);
  const end = parseDate(right);
  if (!start || !end) return undefined;
  const from = Date.UTC(start.year, start.month - 1, start.day);
  const to = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((to - from) / 86_400_000);
}

/**
 * 已进行天数（含开始当天）。start 缺省时退回创建日期；
 * 起点在未来时返回 0。
 */
export function elapsedDays(
  project: Pick<Project, 'startDate' | 'createdAt'>,
  today: string,
): number | undefined {
  const anchor = projectAnchorDate(project);
  const diff = daysBetween(anchor, today);
  if (diff === undefined) return undefined;
  return Math.max(0, diff + 1);
}

/** 剩余天数；没有 end 或日期非法时返回 undefined。已过期返回 0。 */
export function remainingDays(
  project: Pick<Project, 'endDate'>,
  today: string,
): number | undefined {
  const diff = daysBetween(today, project.endDate);
  if (diff === undefined) return undefined;
  return Math.max(0, diff);
}

/** 项目卡上的任务进度（真实已完成 / 总数）。 */
export interface ProjectTaskStats {
  done: number;
  total: number;
  open: number;
  /** 0–100 的整数；没有任务时为 0。 */
  percent: number;
}

/** 判断任务是否属于项目：slug（任务行 `#项目/<slug>`）或项目名 / 文件路径。 */
export function taskBelongsToProject(task: Task, project: Project): boolean {
  const reference = task.projectId?.trim();
  if (!reference) return false;
  const needle = reference.toLowerCase();
  return (
    needle === project.slug.toLowerCase() ||
    needle === project.name.trim().toLowerCase() ||
    needle === project.id.toLowerCase() ||
    needle === project.filePath.toLowerCase()
  );
}

/** 取项目下的任务；保持仓库顺序（文件 + 行号）。 */
export function tasksOfProject(tasks: readonly Task[], project: Project): Task[] {
  return tasks.filter((task) => taskBelongsToProject(task, project));
}

/** 完成率统计（F-102 / F-104）。 */
export function projectTaskStats(tasks: readonly Task[]): ProjectTaskStats {
  let done = 0;
  for (const task of tasks) if (task.status === 'done') done += 1;
  const total = tasks.length;
  return {
    done,
    total,
    open: total - done,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
  };
}

/** 项目任务里各象限的分布，供任务表排序/展示以外的地方复用。 */

/**
 * 规划时长（小时）：仓库里只有估时（分钟），没有实际工时记录。
 * `estimatedMinutes` 求和后换算，保留一位小数；没有估时返回 0。
 */
export function plannedHours(tasks: readonly Task[]): number {
  let minutes = 0;
  for (const task of tasks) {
    if (task.estimatedMinutes && task.estimatedMinutes > 0) minutes += task.estimatedMinutes;
  }
  return Math.round((minutes / 60) * 10) / 10;
}

/** 小时数展示：0 原样，其余保留一位小数（172.0h）。 */
export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0';
  return hours.toFixed(1);
}

/** 时间跨度（天，含首尾）；缺日期时返回 undefined。 */
export function projectSpanDays(
  project: Pick<Project, 'startDate' | 'endDate'>,
): number | undefined {
  const diff = daysBetween(project.startDate, project.endDate);
  if (diff === undefined) return undefined;
  return diff + 1;
}

/** 时间跨度条的已过比例（0–100）；缺日期时 0。 */
export function spanProgress(
  project: Pick<Project, 'startDate' | 'endDate'>,
  today: string,
): number {
  const total = projectSpanDays(project);
  const passed = daysBetween(project.startDate, today);
  if (!total || total <= 0 || passed === undefined) return 0;
  return Math.max(0, Math.min(100, Math.round((passed / total) * 100)));
}

/** 项目头/详情里显示的日期：`M月D日 · 周X`。 */
export function formatProjectDate(date: string | undefined): string {
  if (!date) return t('proj.card.noStart');
  const parts = parseDate(date);
  if (!parts) return t('proj.card.noStart');
  return t('proj.date.format', {
    month: monthLabel(parts.month - 1),
    day: t('date.dayNumber', { day: parts.day }),
    weekday: WEEKDAY_LABELS[weekdayOf(date)] ?? '',
  });
}

/** 创建时间展示：`YYYY-MM-DD HH:mm`；无法解析时原样返回日期部分。 */
export function formatCreatedAt(createdAt: string | undefined): string {
  if (!createdAt) return t('proj.info.unknown');
  const parsed = new Date(createdAt.trim());
  if (!Number.isNaN(parsed.getTime())) {
    const date = todayLocal(parsed);
    const hours = String(parsed.getHours()).padStart(2, '0');
    const minutes = String(parsed.getMinutes()).padStart(2, '0');
    return `${date} ${hours}:${minutes}`;
  }
  return createdDate(createdAt) ?? createdAt;
}

/** 日期 + 星期的短格式，用于任务表截止列。 */
export function formatDueDate(dueDate: string | undefined): string {
  return normalizeDate(dueDate) ?? '—';
}

/** 项目颜色兜底：仓库没写颜色时用主题强调色。 */
export const DEFAULT_PROJECT_COLOR = '#C2410C';

/** 基本信息里的 8 个色点（F-103）：与原型一致的暖色系。 */
export const PROJECT_SWATCHES: readonly string[] = [
  '#C2410C',
  '#9A3008',
  '#B45309',
  '#A16207',
  '#65743A',
  '#4F5C2C',
  '#8A6A4A',
  '#57534A',
] as const;

/** 校验十六进制颜色（支持 #RGB / #RRGGBB）。 */
export function normalizeHexColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    const [r, g, b] = text.slice(1).split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return undefined;
}

/** 项目实际颜色（非法 / 缺省时用兜底色）。 */
export function projectColor(project: Pick<Project, 'color'>): string {
  return normalizeHexColor(project.color) ?? DEFAULT_PROJECT_COLOR;
}

/** 安全转义，避免项目名里的尖括号破坏 innerHTML。 */

/** 项目标识展示：优先文件路径，没有路径时用 id。 */
export function projectIdentifier(project: Pick<Project, 'id' | 'filePath'>): string {
  return project.filePath || project.id;
}

/** 项目下任务的展示顺序：未完成在前，再按截止日，最后保持仓库顺序。 */
export function sortProjectTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'done' ? 1 : -1;
    if (a.dueDate && b.dueDate) {
      const diff = compareDates(a.dueDate, b.dueDate);
      if (diff !== 0) return diff;
    } else if (a.dueDate) {
      return -1;
    } else if (b.dueDate) {
      return 1;
    }
    return 0;
  });
}

function normalizeDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const dateOnly = /^\d{4}-\d{2}-\d{2}/.exec(value.trim())?.[0];
  return dateOnly && parseDate(dateOnly) ? dateOnly : undefined;
}
