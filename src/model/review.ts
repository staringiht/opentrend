/**
 * 轻量日 / 周回顾的纯逻辑：落点、底稿三块与幂等合并。
 *
 * 不读写 vault、不碰 DOM。视图、命令与测试都调用这里：
 * - 落点固定在 `{根目录}/回顾/`，不复用每日任务文件；
 * - 日回顾复用 `selectDayTasks`，周回顾复用 `buildWeek`，不另写筛选；
 * - 生成区用注释围栏圈出，只替换围栏内内容，围栏外用户正文原样保留；
 * - 生成区只输出普通项目符号，绝不输出 `- [ ]` / `- [x]` 这类任务行。
 */
import type { Goal, Project, Task } from './types';
import { goalLevelLabel, goalsOfProject, sortGoals } from './goals';
import { selectDayTasks } from './day';
import { compareZh } from './collator';
import { buildWeek, isoWeekOf, startOfIsoWeek } from './week';
import { resolveProject } from './todo';
import { parseDate } from '../storage/date';
import { normalizePath } from '../storage/vaultPort';

/** 生成区围栏：明确圈出可刷新范围，避免和用户标题撞车。 */
export const REVIEW_FENCE_START = '<!-- tend-review:start -->';
export const REVIEW_FENCE_END = '<!-- tend-review:end -->';

/** 回顾目录名（相对 Tend 根目录）。 */
const REVIEW_FOLDER = '回顾';

/** 空态文案；目标块必须是这一句，不能编造进度或目标名。 */
export const REVIEW_EMPTY_DONE = '本期没有已完成的任务';
export const REVIEW_EMPTY_OPEN = '本期没有未完成或结转的任务';
export const REVIEW_EMPTY_GOALS = '本期未见关联目标进展';

export type ReviewKind = 'day' | 'week';

/** 一份回顾笔记的生成结果（不含用户正文）。 */
export interface ReviewDocument {
  kind: ReviewKind;
  /** 围栏外标题；仅新建时写入，再次生成不改用户改过的标题。 */
  title: string;
  /** 库内相对路径。 */
  filePath: string;
  /** 两个围栏之间的生成区正文。 */
  generated: string;
}

export interface ReviewSources {
  tasks: readonly Task[];
  projects?: readonly Project[];
  goals?: readonly Goal[];
}

export interface DailyReviewInput extends ReviewSources {
  /** 日待办当前显示日（不一定是今天）。 */
  date: string;
  /** Tend 根目录；缺省 `Tend`。 */
  rootFolder?: string;
}

export interface WeeklyReviewInput extends ReviewSources {
  /** 目标周任意一天；内部归一为周一。 */
  weekStart: string;
  /** 真实今天，仅用于 `buildWeek` 的今天列高亮。 */
  today?: string;
  /** Tend 根目录；缺省 `Tend`。 */
  rootFolder?: string;
}

/** `{根目录}/回顾`。 */
export function reviewFolderPath(rootFolder = 'Tend'): string {
  return `${normalizePath(rootFolder || 'Tend')}/${REVIEW_FOLDER}`;
}

/** 日回顾落点：`{根目录}/回顾/YYYY-MM-DD.md`。 */
export function dailyReviewPath(rootFolder: string | undefined, date: string): string {
  return `${reviewFolderPath(rootFolder)}/${date}.md`;
}

/** 周回顾落点：`{根目录}/回顾/YYYY-Www.md`，年份用 ISO 周年，周号两位。 */
export function weeklyReviewPath(rootFolder: string | undefined, weekStart: string): string {
  const start = startOfIsoWeek(weekStart);
  const { week, year } = isoWeekOf(start);
  return `${reviewFolderPath(rootFolder)}/${year}-W${String(week).padStart(2, '0')}.md`;
}

/** `# 日回顾 · YYYY-MM-DD`。 */
export function dailyReviewTitle(date: string): string {
  return `# 日回顾 · ${date}`;
}

/** `# 周回顾 · YYYY-Www`。 */
export function weeklyReviewTitle(weekStart: string): string {
  const start = startOfIsoWeek(weekStart);
  const { week, year } = isoWeekOf(start);
  return `# 周回顾 · ${year}-W${String(week).padStart(2, '0')}`;
}

/** 按当前显示的日生成日回顾底稿。 */
export function buildDailyReview(input: DailyReviewInput): ReviewDocument {
  const date = input.date;
  const entries = selectDayTasks(input.tasks, date);
  const listedDone = entries
    .filter((entry) => entry.task.status === 'done')
    .map((entry) => entry.task);
  const completed = completedInPeriod(input.tasks, date, date, listedDone);
  const open = entries
    .filter((entry) => entry.task.status === 'open')
    .map((entry) => entry.task);
  const progress = reviewGoalProgress(completed, input.projects ?? [], input.goals ?? []);
  return {
    kind: 'day',
    title: dailyReviewTitle(date),
    filePath: dailyReviewPath(input.rootFolder, date),
    generated: renderGenerated(completed, open, progress),
  };
}

/** 按当前显示的周生成周回顾底稿；看板本身不含周外逾期，这里也不额外塞入。 */
export function buildWeeklyReview(input: WeeklyReviewInput): ReviewDocument {
  const start = startOfIsoWeek(input.weekStart);
  const board = buildWeek(input.tasks, start, input.today ?? start);
  const listedDone: Task[] = [];
  const open: Task[] = [];
  for (const column of board.columns) {
    for (const entry of column.entries) {
      if (entry.task.status === 'done') listedDone.push(entry.task);
      else open.push(entry.task);
    }
  }
  const completed = completedInPeriod(input.tasks, board.start, board.end, listedDone);
  const progress = reviewGoalProgress(completed, input.projects ?? [], input.goals ?? []);
  return {
    kind: 'week',
    title: weeklyReviewTitle(start),
    filePath: weeklyReviewPath(input.rootFolder, start),
    generated: renderGenerated(completed, open, progress),
  };
}

/** 目标块的一行：同一目标在本期的关联完成任务。 */
export interface ReviewGoalProgress {
  goal: Goal;
  tasks: Task[];
}

/**
 * 目标进展口径：只认「关联任务在本期完成」，绝不按文件 mtime / 目标自身
 * `updated` 推断「有推进」，也不把「本期还有未完成关联任务」算成进展。
 */
export function reviewGoalProgress(
  completedTasks: readonly Task[],
  projects: readonly Project[],
  goals: readonly Goal[],
): ReviewGoalProgress[] {
  const byGoal = new Map<string, ReviewGoalProgress>();
  for (const task of completedTasks) {
    if (!task.projectId) continue;
    const project = resolveProject(projects, task.projectId);
    if (!project) continue;
    for (const goal of goalsOfProject(goals, project)) {
      const existing = byGoal.get(goal.id);
      if (existing) {
        if (!existing.tasks.some((item) => item.id === task.id)) existing.tasks.push(task);
      } else {
        byGoal.set(goal.id, { goal, tasks: [task] });
      }
    }
  }
  // 复用目标排序：层级 → order / 日期 → 标题，保证每次生成顺序稳定。
  const ordered = sortGoals(
    [...byGoal.values()].map((item) => item.goal),
    'level',
  );
  return ordered
    .map((goal) => byGoal.get(goal.id))
    .filter((item): item is ReviewGoalProgress => Boolean(item));
}

/**
 * 本期完成的任务。
 *
 * 优先看 `completedAt`：落在本期闭区间内即算本期完成（即使计划日 / 截止日
 * 不在本期）；没有 `completedAt` 时，退回「因计划日 / 截止日出现在本期
 * 日 / 周列表里且已完成」这一条。列表已有的完成项保持原顺序，额外项按标题
 * 稳定补在后面。
 */
export function completedInPeriod(
  tasks: readonly Task[],
  start: string,
  end: string,
  listedDone: readonly Task[] = [],
): Task[] {
  const result: Task[] = [];
  const seen = new Set<string>();
  for (const task of listedDone) {
    if (task.status !== 'done' || seen.has(task.id)) continue;
    const completedAt = normalizeCompletionDate(task.completedAt);
    if (completedAt && !isInRange(completedAt, start, end)) continue;
    seen.add(task.id);
    result.push(task);
  }
  const extras: Task[] = [];
  for (const task of tasks) {
    if (task.status !== 'done' || seen.has(task.id)) continue;
    const completedAt = normalizeCompletionDate(task.completedAt);
    if (!completedAt || !isInRange(completedAt, start, end)) continue;
    seen.add(task.id);
    extras.push(task);
  }
  extras.sort((a, b) => compareZh(a.title || '', b.title || ''));
  return [...result, ...extras];
}

/** 新建时的完整笔记：标题在围栏外，再次生成不会改它。 */
export function createReviewNote(document: ReviewDocument): string {
  return `${document.title}\n\n${renderFence(document.generated)}\n`;
}

/**
 * 幂等合并：只替换两个围栏之间的内容，围栏外（含用户写在文首 / 文末的正文）
 * 逐字节保留。围栏缺失时把新的生成区追加到文末，绝不覆盖整篇。
 */
export function mergeReviewNote(existing: string, generated: string): string {
  const start = existing.indexOf(REVIEW_FENCE_START);
  const end =
    start >= 0
      ? existing.indexOf(REVIEW_FENCE_END, start + REVIEW_FENCE_START.length)
      : -1;
  if (start >= 0 && end > start) {
    return (
      existing.slice(0, start) +
      renderFence(generated) +
      existing.slice(end + REVIEW_FENCE_END.length)
    );
  }
  // 只有半个围栏（用户删过 / 老版本残留）：先剥掉孤立的围栏行，再追加。
  const cleaned =
    start >= 0 || existing.includes(REVIEW_FENCE_END)
      ? existing.replace(/^[ \t]*<!-- tend-review:(?:start|end) -->[ \t]*(?:\r?\n|$)/gm, '')
      : existing;
  return appendFence(cleaned, generated);
}

/** 已存在则合并、不存在则新建。 */
export function composeReviewNote(
  existing: string | null,
  document: ReviewDocument,
): string {
  if (existing === null || existing.trim() === '') return createReviewNote(document);
  return mergeReviewNote(existing, document.generated);
}

function renderGenerated(
  completed: readonly Task[],
  open: readonly Task[],
  progress: readonly ReviewGoalProgress[],
): string {
  const doneLines = completed.length
    ? completed.map((task) => taskLine(task.title))
    : [REVIEW_EMPTY_DONE];
  const openLines = open.length
    ? open.map((task) => taskLine(task.title))
    : [REVIEW_EMPTY_OPEN];
  const goalLines = progress.length
    ? progress.map((item) => goalLine(item))
    : [REVIEW_EMPTY_GOALS];
  return [
    section('本期完成', doneLines),
    section('未完成或结转', openLines),
    section('相关目标进展', goalLines),
  ].join('\n\n');
}

function section(title: string, lines: readonly string[]): string {
  return `## ${title}\n${lines.join('\n')}`;
}

/** 普通项目符号；标题以复选框开头时转义，避免被任务扫描吃掉。 */
function taskLine(title: string): string {
  const cleaned = (title || '（无标题任务）').replace(/[\r\n]+/g, ' ').trim() || '（无标题任务）';
  const safe = /^\[[ xX]\]/.test(cleaned) ? cleaned.replace(/^\[/, '\\[') : cleaned;
  return `- ${safe}`;
}

function goalLine(item: ReviewGoalProgress): string {
  const titles = [...new Set(item.tasks.map((task) => task.title || '（无标题任务）'))];
  const safeTitle = (item.goal.title || '（无标题目标）').replace(/[\r\n]+/g, ' ').trim();
  return `- [${goalLevelLabel(item.goal.level)}] ${safeTitle} — 关联完成：${titles.join('、')}`;
}

function renderFence(generated: string): string {
  return `${REVIEW_FENCE_START}\n${generated.trim()}\n${REVIEW_FENCE_END}`;
}

function appendFence(existing: string, generated: string): string {
  const block = renderFence(generated);
  if (!existing) return `${block}\n`;
  const prefix = existing.endsWith('\n\n')
    ? existing
    : existing.endsWith('\n')
      ? `${existing}\n`
      : `${existing}\n\n`;
  return `${prefix}${block}\n`;
}

function normalizeCompletionDate(value: string | undefined): string | undefined {
  return value && parseDate(value) ? value : undefined;
}

function isInRange(value: string, start: string, end: string): boolean {
  return value >= start && value <= end;
}
