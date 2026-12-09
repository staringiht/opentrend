/**
 * 新建任务落点的纯计算（本轮）。
 *
 * 设置里的「新建任务落点」只影响**没有显式传入 `filePath`** 的 `createTask`
 * 调用方：待办清单快速添加、周待办列底添加。循环实例、安排收件箱后的移出、
 * 回顾笔记都走各自既有落点，不使用这里的结果。
 */
import { isDateString, todayLocal } from '../storage/date';
import { bucketPath, resolveDailyTaskFolder } from './inbox';
import { normalizeScanPath, type NewTaskLanding } from '../settings';

export interface TaskLandingInput {
  mode: NewTaskLanding;
  /** 收件箱文件的 vault 相对路径。 */
  inboxPath: string;
  rootFolder: string;
  dailyTaskFolder: string;
  /** 待办快速添加用今天，周待办用该列日期。 */
  date: string;
  /** 当前打开且可写入的 Markdown 路径；null 表示没有。 */
  activeFilePath?: string | null;
}

export interface TaskLanding {
  filePath: string;
  /** 当前文件模式不可用时回退到收件箱，调用方据此提示。 */
  fellBack: boolean;
}

/**
 * 解析一次新建任务的落点。
 *
 * - 收件箱：`getInboxPath()`；
 * - 日记：每日任务目录下的 `YYYY-MM-DD.md`（日期非法时由调用方保证传入今天）；
 * - 当前文件：活动 Markdown；不可用时回退收件箱并置 `fellBack`。
 */
export function resolveTaskLanding(input: TaskLandingInput): TaskLanding {
  const inboxPath = normalizeScanPath(input.inboxPath) || 'Tend/收件箱.md';
  if (input.mode === 'daily') {
    const date = isDateString(input.date) ? input.date : todayLocal();
    const folder = resolveDailyTaskFolder(input.dailyTaskFolder, input.rootFolder);
    return { filePath: bucketPath(folder, date), fellBack: false };
  }
  if (input.mode === 'current') {
    const active = normalizeScanPath(input.activeFilePath ?? '');
    if (active) return { filePath: active, fellBack: false };
    return { filePath: inboxPath, fellBack: true };
  }
  return { filePath: inboxPath, fellBack: false };
}
