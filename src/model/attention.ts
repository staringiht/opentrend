/**
 * 打开库汇总（M6-1）的纯逻辑：今日到期 / 逾期 / 收件箱未处理。
 *
 * 口径（必须与现有视图一致，不另造第二套判定）：
 * - 今日到期：未完成且 `📅` == 今天，直接复用 `src/model/home.ts` 的 `isDueToday`；
 * - 逾期：未完成且 `📅` 早于今天。与月 / 年视图「落格日期早于今天且未完成」同一方向，
 *   但这里只看**截止日**；日待办的展示用结转还多一个「没有 `⏳` 计划日」的前提
 *   （有计划日的任务由计划日决定出现在哪天）。汇总不复制那个前提，否则同一批
 *   逾期任务会因为在别处排过计划日而漏报；
 * - 收件箱未处理：`<Tend 根目录>/收件箱.md` 里 `status !== 'done'` 的行。
 *   收件箱不是一等实体，只是 `createTask` 的默认落点，所以按路径过滤即可。
 *
 * 纯函数：不读 vault、不碰 DOM，视图与测试都调用这里。
 */
import type { Task } from './types';
import { compareZh } from './collator';
import { isDueToday } from './home';
import { parseDate } from '../storage/date';
import { t } from '../i18n';

/** 汇总结果。三个列表都按「先截止日、后标题」稳定排序。 */
export interface VaultDigest {
  /** 未完成且 `📅` == 今天。 */
  dueToday: Task[];
  /** 未完成且 `📅` 早于今天。 */
  overdue: Task[];
  /** 收件箱文件里未完成的行。 */
  inbox: Task[];
}

/** 任务是否落在某个文件里（路径已规整，直接比较）。 */
export function isInFile(task: Task, filePath: string): boolean {
  return task.filePath === filePath;
}

/** 是否未完成。存储层只认 `open` / `done`，这里再兜一层非 done 判断。 */
function isOpen(task: Task): boolean {
  return task.status !== 'done';
}

function sortByDueThenTitle(a: Task, b: Task): number {
  const da = a.dueDate ?? '';
  const db = b.dueDate ?? '';
  if (da !== db) return da < db ? -1 : 1;
  return compareZh(a.title, b.title);
}

/**
 * 从全库任务里挑出收件箱未处理项。
 *
 * 横幅数字、预览与「安排收件箱」面板必须共用这一个筛选口径，不能各扫各的：
 * 面板一旦拿横幅的旧快照当输入，就会出现「磁盘上还有两行、面板说已清空」。
 */
export function selectInboxTasks(tasks: readonly Task[], inboxPath: string): Task[] {
  if (!inboxPath) return [];
  return tasks
    .filter((task) => isOpen(task) && isInFile(task, inboxPath))
    .sort(sortByDueThenTitle);
}

/**
 * 计算打开库时的汇总。
 *
 * @param tasks     仓库当前全部任务（含已完成；这里只挑未完成的）
 * @param today     真实今天 `YYYY-MM-DD`
 * @param inboxPath 收件箱文件的 vault 相对路径，例如 `Tend/收件箱.md`
 */
export function buildVaultDigest(
  tasks: readonly Task[],
  today: string,
  inboxPath: string,
): VaultDigest {
  const dueToday: Task[] = [];
  const overdue: Task[] = [];
  const todayValid = parseDate(today) !== null;

  for (const task of tasks) {
    if (!isOpen(task)) continue;
    if (isDueToday(task, today)) dueToday.push(task);
    const due = task.dueDate ?? '';
    if (todayValid && parseDate(due) && due < today) overdue.push(task);
  }

  dueToday.sort(sortByDueThenTitle);
  overdue.sort(sortByDueThenTitle);
  return { dueToday, overdue, inbox: selectInboxTasks(tasks, inboxPath) };
}

/** 三项之和：顶栏「消息」胶囊与横幅共用同一口径，不另写筛选。 */
export function countAttention(digest: VaultDigest): number {
  return digest.dueToday.length + digest.overdue.length + digest.inbox.length;
}

/** 有没有值得看一眼的东西。三项全 0 时不弹横幅，避免每次开库都刷一条空提示。 */
export function hasAttention(digest: VaultDigest): boolean {
  return countAttention(digest) > 0;
}

/** 汇总横幅的两行文案。日期稀疏时主动降级，不让人以为功能没做。 */
export interface DigestText {
  /** 第一行：到期 / 逾期。 */
  headline: string;
  /** 第二行：收件箱。 */
  detail: string;
}

export function formatDigestText(digest: VaultDigest): DigestText {
  const due = digest.dueToday.length;
  const late = digest.overdue.length;
  let headline: string;
  if (due > 0 && late > 0) headline = t('attention.headline.both', { due, late });
  else if (due > 0) headline = t('attention.headline.due', { due });
  else if (late > 0) headline = t('attention.headline.late', { late });
  else headline = t('attention.headline.none');

  const inbox = digest.inbox.length;
  const detail = inbox > 0 ? t('attention.detail.inbox', { inbox }) : t('attention.detail.clear');
  return { headline, detail };
}

/** 行级到期标记：今日到期 / 逾期。与月 / 年视图共用一套视觉词。 */
export type DueTone = 'due-today' | 'overdue';

/**
 * 一条任务的到期标记。已完成的任务不再标记（逾期是「还没做完」的状态）。
 * 有计划日不影响这里的判定：标记的是截止日的事实，不是「今天该不该出现」。
 */
export function dueTone(task: Task, today: string): DueTone | null {
  if (!isOpen(task)) return null;
  if (isDueToday(task, today)) return 'due-today';
  const due = task.dueDate ?? '';
  if (parseDate(due) && parseDate(today) && due < today) return 'overdue';
  return null;
}

/** 标记文案。 */
export function dueToneLabel(tone: DueTone): string {
  return tone === 'due-today' ? t('attention.tone.dueToday') : t('attention.tone.overdue');
}
