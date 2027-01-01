/**
 * 目标树与甘特（F-81–F-97）的纯逻辑。
 *
 * 这里只做「数据 → 视图需要的形状」的转换，不碰 DOM、不读 vault：
 * - 五层顺序与配色（里程碑 → 年 → 季 → 月 → 周）；
 * - 目标过滤、排序、按层分组、同层父子树；
 * - 本周七天（真实周一为起点）与目标 / 任务条的日期区间；
 * - 缩放步进与进度收窄。
 *
 * 目标只有 targetDate（一个日期）是事实；跨日条需要的开始日按「层级窗口」
 * 推断，且不早于项目开始日。这个推断在 UI 上以半透明条呈现，避免被误读成
 * 用户显式设置的开始日期。
 */
import type { Goal, GoalLevel, Project, Task } from './types';
import { compareZh } from './collator';
import { GOAL_LEVELS } from './types';
import { addDays, compareDates, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';

/** 层级的展示信息。颜色照搬原型配色，写死在这里供甘特与树共用。 */
export interface GoalLevelMeta {
  id: GoalLevel;
  label: string;
  color: string;
  /** 目标条的高度序号（用于排序）。 */
  order: number;
}

export const GOAL_LEVEL_META: readonly GoalLevelMeta[] = [
  { id: 'milestone', label: t('proj.goalLevel.milestone'), color: '#7c3aed', order: 0 },
  { id: 'year', label: t('proj.goalLevel.year'), color: '#0f766e', order: 1 },
  { id: 'quarter', label: t('proj.goalLevel.quarter'), color: '#0e7490', order: 2 },
  { id: 'month', label: t('proj.goalLevel.month'), color: '#b45309', order: 3 },
  { id: 'week', label: t('proj.goalLevel.week'), color: '#be123c', order: 4 },
] as const;

const LEVEL_ORDER: Readonly<Record<GoalLevel, number>> = {
  milestone: 0,
  year: 1,
  quarter: 2,
  month: 3,
  week: 4,
};

export function goalLevelLabel(level: GoalLevel): string {
  return GOAL_LEVEL_META.find((meta) => meta.id === level)?.label ?? level;
}

export function goalLevelColor(level: GoalLevel): string {
  return GOAL_LEVEL_META.find((meta) => meta.id === level)?.color ?? '#7c3aed';
}

/** 树内「添加子目标」时默认的下一层；周目标没有更细一层，仍默认周。 */
export function childLevelOf(level: GoalLevel): GoalLevel {
  const order = LEVEL_ORDER[level];
  return GOAL_LEVELS[Math.min(GOAL_LEVELS.length - 1, order + 1)] ?? 'week';
}

/** 排序模式：manual 保留存储顺序，level 按「层级 + order/日期」重排。 */
export type GoalSortMode = 'manual' | 'level';

/**
 * 项目目标：projectId 允许写项目路径、slug 或项目名（历史数据与预览数据
 * 三种都出现过），只要命中其一即视为本项目目标。
 */
export function goalsOfProject(goals: readonly Goal[], project: Project): Goal[] {
  const keys = new Set(
    [project.id, project.slug, project.name, `Tend/项目/${project.name}.md`].filter(Boolean),
  );
  return goals.filter((goal) => goal.projectId !== undefined && keys.has(goal.projectId));
}

/** 目标排序（不改原数组）。 */
export function sortGoals(goals: readonly Goal[], mode: GoalSortMode): Goal[] {
  const list = [...goals];
  if (mode === 'manual') return list;
  return list.sort((a, b) => {
    const level = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level];
    if (level !== 0) return level;
    const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    if (a.targetDate && b.targetDate) {
      const byDate = compareDates(a.targetDate, b.targetDate);
      if (byDate !== 0) return byDate;
    } else if (a.targetDate) return -1;
    else if (b.targetDate) return 1;
    return compareZh(a.title, b.title);
  });
}

/** 按层分组：五层固定顺序，层内保持传入顺序。 */
export function groupGoalsByLevel(
  goals: readonly Goal[],
): Array<{ level: GoalLevelMeta; goals: Goal[] }> {
  return GOAL_LEVEL_META.map((meta) => ({
    level: meta,
    goals: goals.filter((goal) => goal.level === meta.id),
  }));
}

/** 同层父子树节点。 */
export interface GoalNode {
  goal: Goal;
  children: GoalNode[];
  /** 父目标在本层之外时为父标题，用于显示「└ 上级」提示。 */
  externalParentTitle?: string;
}

/**
 * 把同一层的一组目标整理成父子树。
 *
 * - 父目标也在本层：正常嵌套；
 * - 父目标在其它层：作为本层根节点，并带一个「上级」提示，
 *   这样每个目标在五层卡里只出现一次，不会为了展示父子关系重复渲染。
 * - 父目标缺失（被删 / 跨项目）：当作根节点，不丢数据。
 */
export function buildLevelTree(
  goals: readonly Goal[],
  allGoals: readonly Goal[] = goals,
  mode: GoalSortMode = 'level',
): GoalNode[] {
  const byId = new Map(goals.map((goal) => [goal.id, goal]));
  const nodes = new Map<string, GoalNode>();
  for (const goal of goals) nodes.set(goal.id, { goal, children: [] });

  const roots: GoalNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.goal.parentId ? byId.get(node.goal.parentId) : undefined;
    if (parent && parent.id !== node.goal.id) {
      nodes.get(parent.id)!.children.push(node);
    } else {
      // 父目标在别的层 / 已被删除：本层显示为根节点，并标出上级标题
      if (node.goal.parentId) {
        const outside = allGoals.find((goal) => goal.id === node.goal.parentId);
        if (outside) node.externalParentTitle = outside.title;
      }
      roots.push(node);
    }
  }
  // 稳定的显示顺序：先按 order / 日期，再按标题
  const compare = (a: GoalNode, b: GoalNode): number => {
    const orderA = a.goal.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.goal.order ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    if (a.goal.targetDate && b.goal.targetDate) {
      const byDate = compareDates(a.goal.targetDate, b.goal.targetDate);
      if (byDate !== 0) return byDate;
    } else if (a.goal.targetDate) return -1;
    else if (b.goal.targetDate) return 1;
    return compareZh(a.goal.title, b.goal.title);
  };
  // manual：保留存储顺序（排序按钮未开启）；level：同层按 order → 日期 → 标题
  if (mode === 'manual') return roots;
  const sortTree = (list: GoalNode[]): void => {
    list.sort(compare);
    for (const node of list) sortTree(node.children);
  };
  sortTree(roots);
  return roots;
}

/** 同层树的展开计数（含所有后代）。 */
export function countNodes(nodes: readonly GoalNode[]): number {
  let total = 0;
  for (const node of nodes) total += 1 + countNodes(node.children);
  return total;
}

/** 某层平均进度：没有任何目标时为 0。 */
export function averageProgress(goals: readonly Goal[]): number {
  if (goals.length === 0) return 0;
  const sum = goals.reduce((total, goal) => total + clampProgress(goal.progress), 0);
  return Math.round(sum / goals.length);
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 某层下一个排序值。 */
export function nextGoalOrder(goals: readonly Goal[], level: GoalLevel): number {
  let max = -1;
  for (const goal of goals) {
    if (goal.level === level && typeof goal.order === 'number') max = Math.max(max, goal.order);
  }
  return max + 1;
}

// ---- 周与甘特 ----

/** 某个日期所在周的周一。 */
export function mondayOf(date: string): string {
  const offset = (weekdayOf(date) + 6) % 7;
  return addDays(date, -offset);
}

/** 从周一起的七天。 */
export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** `YYYY-MM-DD` 相差的天数（b - a）。 */
export function daysBetween(a: string, b: string): number {
  const left = parseDate(a);
  const right = parseDate(b);
  if (!left || !right) return 0;
  const start = Date.UTC(left.year, left.month - 1, left.day);
  const end = Date.UTC(right.year, right.month - 1, right.day);
  return Math.round((end - start) / 86_400_000);
}

/** 五天工作日的短标签。 */
export const WEEKDAY_LABELS: readonly string[] = [
  t('date.weekday.mon'),
  t('date.weekday.tue'),
  t('date.weekday.wed'),
  t('date.weekday.thu'),
  t('date.weekday.fri'),
  t('date.weekday.sat'),
  t('date.weekday.sun'),
];

/** 某天在周内的序号；不在本周返回 -1。 */
export function dayIndexInWeek(date: string, days: readonly string[]): number {
  return days.indexOf(date);
}

/**
 * 目标条在周内的区间。
 *
 * 事实：目标是「目标日期」而不是区间。跨日条由层级窗口推断：
 * 里程碑 1 天、年 120 天、季 45 天、月 21 天、周 7 天；
 * 推断出的开始日不早于项目开始日。返回 null 表示本周完全看不到。
 */
export interface GoalSpan {
  start: string;
  end: string;
  /** 目标日期是否被周窗口裁掉（用于条形两端的箭头）。 */
  clippedStart: boolean;
  clippedEnd: boolean;
  /** 推断开始日（targetDate 是唯一的用户事实）。 */
  inferred: boolean;
}

const LEVEL_WINDOW_DAYS: Readonly<Record<GoalLevel, number>> = {
  milestone: 1,
  year: 120,
  quarter: 45,
  month: 21,
  week: 7,
};

export function goalSpanInWeek(
  goal: Goal,
  project: Project,
  days: readonly string[],
): GoalSpan | null {
  if (!goal.targetDate) return null;
  const window = Math.max(1, LEVEL_WINDOW_DAYS[goal.level]);
  // 周目标本身就是「一周内的事」：只有目标日期时只标那一天，不推断区间
  let start = goal.level === 'week' ? goal.targetDate : addDays(goal.targetDate, -(window - 1));
  if (project.startDate && compareDates(project.startDate, start) > 0) {
    start = project.startDate;
  }
  if (compareDates(start, goal.targetDate) > 0) start = goal.targetDate;
  return clipSpan(start, goal.targetDate, days, window > 1);
}

/** 任务条：有开始日 + 截止日才画跨日条，只有截止日就画单日标记。 */
export function taskSpanInWeek(
  task: Task,
  days: readonly string[],
): GoalSpan | null {
  const start = task.startDate ?? task.dueDate ?? task.scheduledDate;
  const end = task.dueDate ?? task.scheduledDate ?? task.startDate;
  if (!start || !end) return null;
  return clipSpan(
    compareDates(start, end) <= 0 ? start : end,
    compareDates(start, end) <= 0 ? end : start,
    days,
    Boolean(task.startDate && task.dueDate),
  );
}

/** 截到本周窗口内；forInference 只影响 `inferred` 标记。 */
function clipSpan(
  start: string,
  end: string,
  days: readonly string[],
  inferred: boolean,
): GoalSpan | null {
  const weekStart = days[0];
  const weekEnd = days[days.length - 1];
  if (!weekStart || !weekEnd) return null;
  if (compareDates(end, weekStart) < 0 || compareDates(start, weekEnd) > 0) return null;
  return {
    start: compareDates(start, weekStart) < 0 ? weekStart : start,
    end: compareDates(end, weekEnd) > 0 ? weekEnd : end,
    clippedStart: compareDates(start, weekStart) < 0,
    clippedEnd: compareDates(end, weekEnd) > 0,
    inferred,
  };
}

/** 条在周内的百分比几何（left/width 都是 0–100）。 */
export function spanGeometry(
  span: GoalSpan,
  days: readonly string[],
): { left: number; width: number; startIndex: number; endIndex: number } {
  const startIndex = Math.max(0, dayIndexInWeek(span.start, days));
  const endIndex = Math.max(startIndex, dayIndexInWeek(span.end, days));
  const left = (startIndex / days.length) * 100;
  const width = ((endIndex - startIndex + 1) / days.length) * 100;
  return { left, width, startIndex, endIndex };
}

// ---- 缩放 ----

export const MIN_ZOOM = 0.6;
export const MAX_ZOOM = 2;
export const ZOOM_STEP = 0.1;

/** 0.6–2.0，步长 0.1；浮点误差在结果里消掉。 */
export function stepZoom(value: number, delta: number): number {
  const next = Math.round((clampZoom(value) + delta) * 10) / 10;
  return clampZoom(next);
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 10) / 10));
}

/** 甘特列宽（px）：缩放只改列宽，日期位置由百分比自动跟随。 */
export const GANTT_COLUMN_BASE = 84;

export function ganttColumnWidth(zoom: number): number {
  return Math.round(GANTT_COLUMN_BASE * clampZoom(zoom));
}

/**
 * 甘特小时轴行高（F-87）：原型 26px/小时，24 小时共 624px。
 * 不允许再压缩行高来藏内容；超出视口时由容器纵向滚动访问 00:00–24:00。
 */
export const GANTT_HOUR_HEIGHT = 26;

/** 小时轴总高（px）：24 小时完整覆盖 00:00–24:00。 */
export const GANTT_AXIS_HEIGHT = GANTT_HOUR_HEIGHT * 24;
