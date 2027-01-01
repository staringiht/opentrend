/**
 * 四象限待办（F-23–F-33）的纯逻辑。
 *
 * 只做「文本 → 结构化草稿」与「任务 → 象限分组」，不碰 DOM、不读写 vault。
 * 视图拿到 Repository 的项目列表后调用 `parseQuickTask`，把结果原样交给
 * `createTask`，因此快捷语法里的项目名不会被解析后丢掉（原型 F-25 的缺口）。
 */
import type { Project, Quadrant, Task } from './types';
import { QUADRANTS } from './types';
import { extractQuickDates } from './naturalDate';
import { t } from '../i18n';

/** 一个象限的展示元数据，文案与配色类名都照搬原型。 */
export interface QuadrantMeta {
  id: Quadrant;
  title: string;
  hint: string;
  /** 短标签，用于 toast 与移动提示。 */
  short: string;
}

export const QUADRANT_META: readonly QuadrantMeta[] = [
  { id: 'Q1', title: t('todo.quadrant.q1.title'), hint: t('todo.quadrant.q1.hint'), short: 'Q1' },
  { id: 'Q2', title: t('todo.quadrant.q2.title'), hint: t('todo.quadrant.q2.hint'), short: 'Q2' },
  { id: 'Q3', title: t('todo.quadrant.q3.title'), hint: t('todo.quadrant.q3.hint'), short: 'Q3' },
  { id: 'Q4', title: t('todo.quadrant.q4.title'), hint: t('todo.quadrant.q4.hint'), short: 'Q4' },
] as const;

/** 没有 `/qN` 时的默认象限（与「象限内添加」的 pending 象限配合）。 */
export const DEFAULT_QUADRANT: Quadrant = 'Q2';

export function quadrantMeta(quadrant: Quadrant): QuadrantMeta {
  return QUADRANT_META.find((meta) => meta.id === quadrant) ?? QUADRANT_META[1];
}

/** 解析成功后的任务草稿；`projectId` 是任务行里的 slug。 */
export interface QuickTaskDraft {
  title: string;
  /** 缺省表示「待分配」：不写 `#Qn`。 */
  quadrant?: Quadrant;
  estimatedMinutes?: number;
  /** 项目 slug（写进 `#项目/<slug>`）。 */
  projectId?: string;
  /** 项目中文名，用于提示与 pill 展示。 */
  projectName?: string;
  /** 自然语言日期解析出的计划日（`YYYY-MM-DD`，写回 `⏳`）。 */
  scheduledDate?: string;
  /** 自然语言日期解析出的截止日（`YYYY-MM-DD`，写回 `📅`）。 */
  dueDate?: string;
}

export type QuickTaskParseResult =
  | { ok: true; task: QuickTaskDraft }
  | { ok: false; message: string };

export interface ParseQuickTaskOptions {
  /** 当前库里的项目，用于按名称 / slug 解析 `#项目`。 */
  projects: readonly Project[];
  /**
   * 默认象限；「象限内添加」会传入该宫格。
   *
   * 省略 = 回退到 `DEFAULT_QUADRANT`；显式 `null` = 默认不写象限（待分配）。
   */
  defaultQuadrant?: Quadrant | null;
  /** 「今天」，默认为用户本地日历日；测试注入固定日期。 */
  today?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把 `#项目/` 前缀与 `#` 去掉，便于比较名称与 slug。 */
export function normalizeProjectRef(value: string): string {
  return value
    .trim()
    .replace(/^#/, '')
    .replace(/^项目\//, '')
    .trim();
}

/**
 * 按名称、slug 或完整项目引用解析项目。
 * 名称比较忽略大小写与首尾空白；同名时以列表顺序为准。
 */
export function resolveProject(
  projects: readonly Project[],
  reference: string,
): Project | undefined {
  const needle = normalizeProjectRef(reference).toLowerCase();
  if (!needle) return undefined;
  return projects.find((project) => {
    if (project.id === reference || project.filePath === reference) return true;
    return (
      project.slug.toLowerCase() === needle ||
      project.name.trim().toLowerCase() === needle
    );
  });
}

interface ProjectLookupEntry {
  project: Project;
  index: number;
}

/**
 * 预构建项目查找表：与 `resolveProject` 语义完全一致（精确 id / filePath、
 * 规范化后忽略大小写的 slug / name、`#项目/` 前缀、同名取列表最早项），
 * 但每次查询从 O(P) 线性扫描降为 O(1)。
 */
export function buildProjectLookup(
  projects: readonly Project[],
): (reference: string | undefined) => Project | undefined {
  const exact = new Map<string, ProjectLookupEntry>();
  const normalized = new Map<string, ProjectLookupEntry>();
  const remember = (
    map: Map<string, ProjectLookupEntry>,
    key: string,
    entry: ProjectLookupEntry,
  ): void => {
    if (!map.has(key)) map.set(key, entry);
  };
  projects.forEach((project, index) => {
    const entry: ProjectLookupEntry = { project, index };
    remember(exact, project.id, entry);
    remember(exact, project.filePath, entry);
    remember(normalized, project.slug.toLowerCase(), entry);
    remember(normalized, project.name.trim().toLowerCase(), entry);
  });
  return (reference: string | undefined): Project | undefined => {
    if (typeof reference !== 'string') return undefined;
    const needle = normalizeProjectRef(reference).toLowerCase();
    if (!needle) return undefined;
    const candidates = [exact.get(reference), normalized.get(needle)];
    let best: ProjectLookupEntry | undefined;
    for (const candidate of candidates) {
      if (candidate && (!best || candidate.index < best.index)) best = candidate;
    }
    return best?.project;
  };
}

/**
 * 解析快速输入：
 * - `/q1`–`/q4` 定象限（默认取 `defaultQuadrant`）；
 * - `/NNm` 写估时（分钟，必须大于 0）；
 * - `#项目名` 或 `#项目/<slug>` 挂到已有项目；找不到时报错，不静默丢弃。
 *
 * 返回的标题已去掉所有快捷语法；连续空白会折叠。
 */
export function parseQuickTask(
  input: string,
  options: ParseQuickTaskOptions,
): QuickTaskParseResult {
  const projects = options.projects ?? [];
  let work = (input ?? '').replace(/[\r\n]+/g, ' ');
  // 只有「没传」才回退到 Q2；显式 null 表示待分配，不能把 null 当成 Q2。
  let quadrant: Quadrant | undefined =
    options.defaultQuadrant === undefined
      ? DEFAULT_QUADRANT
      : options.defaultQuadrant ?? undefined;

  // ---- 象限：允许出现在任意位置，但必须是独立 token ----
  const quadrantRe = /(^|\s)\/q([1-4])(?=\s|$)/gi;
  work = work.replace(quadrantRe, (_match, prefix: string, digit: string) => {
    quadrant = `Q${digit}` as Quadrant;
    return prefix;
  });

  // ---- 估时：/30m ----
  let estimatedMinutes: number | undefined;
  let estimateError: string | undefined;
  const estimateRe = /(^|\s)\/(\d{1,4})m(?=\s|$)/gi;
  work = work.replace(estimateRe, (_match, prefix: string, amount: string) => {
    const minutes = Number(amount);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      estimateError = t('todo.error.estimatePositive');
      return prefix;
    }
    estimatedMinutes = minutes;
    return prefix;
  });
  if (estimateError) return { ok: false, message: estimateError };

  // ---- 项目：先清掉显式 `#项目/<slug>`，再按项目名匹配，最后兜底 ----
  let project: Project | undefined;
  let projectError: string | undefined;

  work = work.replace(/#项目\/([^\s#]+)/g, (match, rawSlug: string) => {
    if (project) {
      projectError = t('todo.error.oneProject');
      return match;
    }
    const found = resolveProject(projects, rawSlug);
    if (!found) {
      projectError = t('todo.error.projectNotFound', { name: normalizeProjectRef(rawSlug) });
      return match;
    }
    project = found;
    return ' ';
  });
  if (projectError) return { ok: false, message: projectError };

  // 名称里可能带空格：优先匹配最长的已知项目名 / slug。
  const named = [...projects].sort((a, b) => b.name.length - a.name.length);
  for (const candidate of named) {
    if (project) break;
    for (const key of [candidate.name, candidate.slug]) {
      if (!key) continue;
      const re = new RegExp(`#${escapeRegExp(key)}(?=\\s|$)`, 'i');
      if (!re.test(work)) continue;
      project = candidate;
      work = work.replace(re, ' ');
      break;
    }
  }

  // 仍以 `#` 开头的 token：可能是拼错的项目名，明确报错而不是当标题保留。
  const leftover = /#([^\s#]+)/.exec(work);
  if (leftover && !project) {
    const reference = normalizeProjectRef(leftover[1] ?? '') || (leftover[1] ?? '');
    return {
      ok: false,
      message: t('todo.error.projectNotFound', { name: reference }),
    };
  }
  if (leftover) {
    // 已识别一个项目时，其余 `#` token 也按项目处理；只保留第一个，其余报错避免歧义。
    const extra = normalizeProjectRef(leftover[1] ?? '');
    if (extra) return { ok: false, message: t('todo.error.extraProject', { name: extra }) };
  }

  // ---- 自然语言日期：既有快捷语法处理完后再识别，最后剩下的才是标题 ----
  const dates = extractQuickDates(work, options.today);
  if (!dates.ok) return { ok: false, message: dates.message ?? t('todo.error.dateUnrecognized') };
  work = dates.text ?? '';

  const title = work.replace(/\s+/g, ' ').trim();
  if (!title) return { ok: false, message: t('todo.error.titleRequired') };

  const task: QuickTaskDraft = {
    title,
    estimatedMinutes,
    projectId: project?.slug,
    projectName: project?.name,
    scheduledDate: dates.scheduledDate,
    dueDate: dates.dueDate,
  };
  // 显式待分配时不带 quadrant 字段，交给 createTask 不写 #Qn。
  if (quadrant) task.quadrant = quadrant;
  return { ok: true, task };
}

/** 估时 pill 文案：整小时用 `1h`，否则 `30m`。 */
export function formatEstimateLabel(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return '';
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** 完成时间 pill 文案：有 ✅ 完成日（或带时刻）才显示。 */
export function formatCompletedAtLabel(completedAt: string | undefined): string {
  const value = completedAt?.trim() ?? '';
  return value ? t('todo.pill.completed', { value }) : '';
}

/** 计划日 pill 文案：有 ⏳ 才显示；缺省返回空串，绝不用 📅 兜底。 */
export function formatScheduledDateLabel(scheduledDate: string | undefined): string {
  const value = scheduledDate?.trim() ?? '';
  return value ? t('todo.pill.scheduled', { value }) : '';
}

/** 四象限分组；未完成在前、已完成在后，各自保持 Repository 的原始顺序。 */
export function groupTasksByQuadrant(
  tasks: readonly Task[],
): Record<Quadrant, Task[]> {
  const groups = { Q1: [], Q2: [], Q3: [], Q4: [] } as Record<Quadrant, Task[]>;
  for (const quadrant of QUADRANTS) {
    const ofQuadrant = tasks.filter((task) => task.quadrant === quadrant);
    groups[quadrant] = [
      ...ofQuadrant.filter((task) => task.status !== 'done'),
      ...ofQuadrant.filter((task) => task.status === 'done'),
    ];
  }
  return groups;
}

/**
 * 待分配任务：`quadrant` 缺省 / 为空的任务（含收件箱与各笔记里的任务）。
 * 未完成在前、已完成在后，各自保持 Repository 的原始顺序。
 */
export function listUnassignedTasks(tasks: readonly Task[]): Task[] {
  const unassigned = tasks.filter((task) => !task.quadrant);
  return [
    ...unassigned.filter((task) => task.status !== 'done'),
    ...unassigned.filter((task) => task.status === 'done'),
  ];
}

/** 某个象限里未完成任务的数量（右上角计数）。 */
export function countOpen(tasks: readonly Task[]): number {
  return tasks.filter((task) => task.status !== 'done').length;
}
