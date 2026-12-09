/**
 * 格式化：frontmatter 值的规整与读取（纯函数）。
 *
 * Obsidian 的 `processFrontMatter` 交给回调的是 YAML 解析后的对象，
 * 值可能是字符串、数字、布尔、数组，也可能是 `undefined`。
 * 这里集中做「宽松读取 + 规整」，避免每个实体各写一遍。
 */
import type {
  Goal,
  GoalLevel,
  Note,
  Project,
  ProjectReviewUnit,
  ProjectStatus,
  Quadrant,
  RecurrenceRule,
  RecurrenceStatus,
  TaskPriority,
} from '../model/types';
import { GOAL_LEVELS, PROJECT_STATUSES } from '../model/types';
import { isDateString } from './date';
import { parseRecurrenceExpression } from './recurrence';

/** 读取字符串 frontmatter 字段。 */
export function readString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** 读取必填字符串，缺失时用兜底值。 */
export function readStringOr(value: unknown, fallback: string): string {
  return readString(value) ?? fallback;
}

/** 读取数字 frontmatter 字段。 */
export function readNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** 读取布尔字段；字符串 "true"/"false" 也认。 */
export function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

/** 读取日期字段；非法日期视为缺失。 */
export function readDate(value: unknown): string | undefined {
  const text = readString(value);
  return text && isDateString(text) ? text : undefined;
}

/** 读取 `HH:mm` 时间。 */
export function readTime(value: unknown): string | undefined {
  const text = readString(value);
  if (!text) return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

/** 读取字符串数组；标量会被包成单元素数组。 */
export function readStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => readString(item)).filter((item): item is string => Boolean(item));
  }
  const single = readString(value);
  return single ? [single] : [];
}

/** 项目状态收窄。 */
export function normalizeProjectStatus(value: unknown): ProjectStatus {
  const text = readString(value);
  if (text && (PROJECT_STATUSES as readonly string[]).includes(text)) {
    return text as ProjectStatus;
  }
  if (text === '进行中') return 'active';
  if (text === '已归档') return 'archived';
  if (text === '已关闭') return 'closed';
  return 'active';
}

/** 目标层级收窄。 */
export function normalizeGoalLevel(value: unknown): GoalLevel {
  const text = readString(value);
  if (text && (GOAL_LEVELS as readonly string[]).includes(text)) return text as GoalLevel;
  return 'milestone';
}

/** 循环规则状态收窄。 */
export function normalizeRecurrenceStatus(value: unknown): RecurrenceStatus {
  const text = readString(value);
  return text === 'paused' || text === '暂停' ? 'paused' : 'active';
}

/** 优先级收窄。 */
export function normalizePriority(value: unknown): TaskPriority | undefined {
  const text = readString(value);
  if (!text) return undefined;
  const valid: TaskPriority[] = ['highest', 'high', 'medium', 'low', 'lowest'];
  return valid.includes(text as TaskPriority) ? (text as TaskPriority) : undefined;
}

/** 象限收窄。 */
export function normalizeQuadrant(value: unknown): Quadrant | undefined {
  const text = readString(value);
  if (!text) return undefined;
  const upper = text.toUpperCase();
  if (upper === 'Q1' || upper === 'Q2' || upper === 'Q3' || upper === 'Q4') return upper;
  if (upper === '1' || upper === '2' || upper === '3' || upper === '4') return `Q${upper}` as Quadrant;
  return undefined;
}

/** 便签字段 → Note（不含 id / filePath / content，由调用方补）。 */
export function noteFromFrontMatter(frontMatter: Record<string, unknown>): Omit<Note, 'id' | 'filePath'> {
  return {
    content: '',
    date: readDate(frontMatter.date) ?? '',
    startTime: readTime(frontMatter.start) ?? '00:00',
    durationMinutes: readNumber(frontMatter.duration) ?? 0,
    color: readString(frontMatter.color),
    width: readNumber(frontMatter.w),
    height: readNumber(frontMatter.h),
    starred: readBoolean(frontMatter.starred),
    linkedNote: readString(frontMatter.link),
    createdAt: readString(frontMatter.created),
    updatedAt: readString(frontMatter.updated),
  };
}

/** 项目回顾单位收窄；非法值返回 undefined（视为未设置回顾）。 */
export function normalizeProjectReviewUnit(value: unknown): ProjectReviewUnit | undefined {
  const text = readString(value);
  return text === 'day' || text === 'week' || text === 'month' ? text : undefined;
}

/** 项目字段 → Project（id / filePath 由调用方补）。 */
export function projectFromFrontMatter(
  frontMatter: Record<string, unknown>,
  fallbackName: string,
): Omit<Project, 'id' | 'filePath'> {
  const name = readString(frontMatter.name) ?? fallbackName;
  const slug = readString(frontMatter.tag) ?? readString(frontMatter.slug) ?? slugify(name);
  const every = readNumber(frontMatter.reviewEvery);
  const reviewEvery = every !== undefined && Number.isInteger(every) && every >= 1 ? every : undefined;
  return {
    name,
    slug,
    status: normalizeProjectStatus(frontMatter.status),
    color: readString(frontMatter.color),
    startDate: readDate(frontMatter.start),
    endDate: readDate(frontMatter.end),
    goal: readString(frontMatter.goal),
    description: readString(frontMatter.description),
    starred: readBoolean(frontMatter.starred),
    createdAt: readString(frontMatter.created),
    updatedAt: readString(frontMatter.updated),
    reviewEvery,
    reviewUnit: normalizeProjectReviewUnit(frontMatter.reviewUnit),
    nextReview: readDate(frontMatter.nextReview),
  };
}

/** 目标字段 → Goal（id / filePath 由调用方补）。 */
export function goalFromFrontMatter(frontMatter: Record<string, unknown>): Omit<Goal, 'id'> {
  return {
    projectId: readString(frontMatter.project),
    parentId: readString(frontMatter.parent),
    title: readString(frontMatter.title) ?? '',
    level: normalizeGoalLevel(frontMatter.level),
    progress: Math.max(0, Math.min(100, readNumber(frontMatter.progress) ?? 0)),
    status: readString(frontMatter.status) === 'done' ? 'done' : 'open',
    targetDate: readDate(frontMatter.due),
    order: readNumber(frontMatter.order),
    createdAt: readString(frontMatter.created),
    updatedAt: readString(frontMatter.updated),
  };
}

/** 循环规则字段 → RecurrenceRule 的补充部分。 */
export function recurrenceFromFrontMatter(
  frontMatter: Record<string, unknown>,
): Omit<RecurrenceRule, 'id' | 'taskId'> {
  const expression = readString(frontMatter.rule) ?? '';
  const startDate = readDate(frontMatter.start);
  // 规则的自然语言表达式才是完整事实来源：频率 / 间隔 / 星期 / 月日都从它派生，
  // frontmatter 里的 interval 只作为表达式缺失时的兜底。
  const spec = parseRecurrenceExpression(expression, startDate ?? readDate(frontMatter.nextDue) ?? '');
  return {
    expression,
    frequency: spec?.unit ?? frequencyFromExpression(expression),
    interval: Math.max(1, spec?.interval ?? readNumber(frontMatter.interval) ?? 1),
    weekdays: spec?.weekdays ?? [],
    monthDay: typeof spec?.monthDay === 'number' ? spec.monthDay : undefined,
    projectId: readString(frontMatter.project),
    quadrant: normalizeQuadrant(frontMatter.quadrant),
    estimatedMinutes: readNumber(frontMatter.estimate),
    targetFile: readString(frontMatter.targetFile),
    lastGenerated: readDate(frontMatter.lastGenerated),
    startDate,
    endDate: readDate(frontMatter.end),
    whenDone: spec?.whenDone ?? false,
    status: normalizeRecurrenceStatus(frontMatter.status),
    nextRun: readDate(frontMatter.nextDue),
    completedCount: readNumber(frontMatter.generatedCount),
  };
}

function frequencyFromExpression(expression: string): RecurrenceRule['frequency'] {
  if (/every\s+(?:\d+\s+)?day/i.test(expression)) return 'day';
  if (/every\s+(?:\d+\s+)?quarter/i.test(expression)) return 'quarter';
  if (/every\s+(?:\d+\s+)?month/i.test(expression)) return 'month';
  if (/every\s+(?:\d+\s+)?year/i.test(expression)) return 'year';
  return 'week';
}

/**
 * 生成 slug：项目标签不能含空格（Obsidian 标签在空格处截断）。
 * 保留中文、字母、数字、`-`、`_`，其余替换成 `-`。
 */
export function slugify(value: string): string {
  const cleaned = value
    .trim()
    .replace(/^#/, '')
    .replace(/^项目\//, '')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'project';
}

/** 去掉路径里对文件名非法的字符（Obsidian 禁止 * " \ / < > : | ?）。 */
export function safeFileName(value: string): string {
  return value
    .replace(/[\\/:*?"<>|#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** 便签默认文件名：`YYYY-MM-DD-HHmm`。 */
export function noteFileStem(date: string, start: string): string {
  return `${date}-${start.replace(':', '')}`;
}

/** ISO 时间戳（写 frontmatter 的 created / updated）。 */
export function isoTimestamp(now: Date = new Date()): string {
  return now.toISOString();
}

/** 把 0–100 的进度收窄。 */
export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 便签时间比较（HH:mm）。 */
export function compareTimes(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/** 去重并保序。 */
export function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
