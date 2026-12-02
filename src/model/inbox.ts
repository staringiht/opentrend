/**
 * 收件箱处理流（M6-2）的纯逻辑：一条任务该落到哪里。
 *
 * 背景：新建任务默认写进 `<Tend>/收件箱.md`（`createTask` 的默认落点）。用户给它补了
 * 计划日 / 象限 / 项目之后，需要一个**显式**动作把它移出收件箱；补字段本身绝不改路径。
 *
 * 落点规则：
 * 1. 有项目 → 该项目笔记（`Tend/项目/<名称>.md`）。项目笔记本来就是这类任务的归属；
 * 2. 没有项目、但有日期 → `<每日任务目录>/YYYY-MM-DD.md`，日期取「计划日 → 截止日」
 *    中第一个有效日期。一天一篇，不再按月分桶；四象限 / 日 / 周 / 月视图都读全库
 *    任务行，所以物理位置不影响任何视图的数据口径；
 * 3. 既没有项目也没有日期（只有象限）→ `<每日任务目录>/YYYY-MM-DD.md`，日期用当天。
 *    这样「只补了象限」也能移出，并且落点稳定、可预期。
 *
 * 每日任务目录默认是 `{当前根目录}/任务`，可在设置里改成库内相对路径。这里不改
 * `createTask` 的默认落点，也不自动迁移 / 拆分已有的旧月度文件。
 */
import type { Project, Task } from './types';
import { parseDate } from '../storage/date';
import { normalizeDailyTaskFolder, normalizeRootFolder } from '../settings';

/** 没有项目时的默认任务目录名（相对 Tend 根目录）。 */
export const TASK_BUCKET_FOLDER = '任务';

/** 落点决策的结果：为什么落在这里，供 UI 文案与测试断言。 */
export interface InboxLanding {
  /** 目标文件的 vault 相对路径。 */
  path: string;
  /** 依据：项目笔记 / 每日任务笔记。 */
  reason: 'project' | 'day';
}

/** 是否在收件箱里（路径比较）。 */
export function isInboxTask(task: Task, inboxPath: string): boolean {
  return Boolean(inboxPath) && task.filePath === inboxPath;
}

/**
 * 一条任务是否已经「安排过」：有计划日、象限或项目。
 *
 * 三者都没有时，移出收件箱只是把一行挪个位置，没有可依据的落点，UI 应当先提示补字段。
 */
export function isArranged(task: Task): boolean {
  return Boolean(task.scheduledDate || task.quadrant || task.projectId);
}

/** 用于落点的日期：计划日优先，其次截止日；都没有返回 null。非法日期不算。 */
export function bucketDate(task: Task): string | null {
  for (const value of [task.scheduledDate, task.dueDate]) {
    if (value && parseDate(value)) return value;
  }
  return null;
}

/**
 * 解析每日任务目录：自定义值优先；空串 / 非法值回落到 `{当前根目录}/任务`。
 *
 * 自定义值是库内相对路径，不跟着根目录改写；空串才跟随根目录变化。
 */
export function resolveDailyTaskFolder(
  dailyTaskFolder: string | undefined,
  rootFolder: string,
): string {
  const custom = normalizeDailyTaskFolder(dailyTaskFolder);
  if (custom) return custom;
  return `${normalizeRootFolder(rootFolder || 'Tend')}/${TASK_BUCKET_FOLDER}`;
}

/** 每日任务文件的完整路径：`<目录>/YYYY-MM-DD.md`。 */
export function bucketPath(dailyTaskFolder: string, date: string): string {
  const folder = dailyTaskFolder.replace(/^\/+|\/+$/g, '') || TASK_BUCKET_FOLDER;
  return `${folder}/${date}.md`;
}

/**
 * 解析落点。
 *
 * @param task             要移动的任务
 * @param projects         当前库里的项目（用于把 `#项目/<slug>` 映射到项目笔记）
 * @param rootFolder       Tend 根目录
 * @param today            今天 `YYYY-MM-DD`，只在任务没有任何有效日期时用于选日期
 * @param dailyTaskFolder  设置里的每日任务目录；默认空串表示 `{根目录}/任务`
 */
export function resolveInboxLanding(
  task: Task,
  projects: readonly Project[],
  rootFolder: string,
  today: string,
  dailyTaskFolder = '',
): InboxLanding {
  const slug = task.projectId?.trim();
  if (slug) {
    const project =
      projects.find((item) => item.slug === slug) ??
      projects.find((item) => item.id === slug || item.filePath === slug);
    if (project?.filePath) return { path: project.filePath, reason: 'project' };
  }
  const date = bucketDate(task) ?? (parseDate(today) ? today : '1970-01-01');
  return {
    path: bucketPath(resolveDailyTaskFolder(dailyTaskFolder, rootFolder), date),
    reason: 'day',
  };
}
