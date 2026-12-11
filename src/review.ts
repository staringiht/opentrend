/**
 * 回顾的生成 / 打开流程（I/O 胶水）。
 *
 * 纯内容口径在 `model/review.ts`；这里只负责从仓储读任务 / 项目 / 目标，
 * 按仓储根目录落点写笔记，再交给宿主打开。缺少加法接口时给出明确失败，
 * 不退回 `createNote`（那是 Tend/便签），也不在失败时删除刚写的笔记。
 */
import { t } from './i18n';
import type { TendPluginHost } from './host';
import type { Goal, Project, Task } from './model/types';
import {
  buildDailyReview,
  buildWeeklyReview,
  composeReviewNote,
  type ReviewDocument,
  type ReviewKind,
} from './model/review';

export interface ReviewOutcome {
  filePath: string;
  /** 本次是否新建了笔记。 */
  created: boolean;
  /** 宿主是否成功打开（缺少 openFile / revealLine 时为 false）。 */
  opened: boolean;
}

/** 生成或打开日回顾；`date` 由视图 / 命令传入，函数内不再取「今天」。 */
export async function openDailyReviewNote(
  host: TendPluginHost,
  date: string,
): Promise<ReviewOutcome> {
  const sources = await loadSources(host);
  const document = buildDailyReview({
    date,
    rootFolder: resolveRootFolder(host),
    ...sources,
  });
  return persistAndOpen(host, document);
}

/** 生成或打开周回顾；`weekStart` 可以是该周任意一天，内部归一到周一。 */
export async function openWeeklyReviewNote(
  host: TendPluginHost,
  weekStart: string,
  today?: string,
): Promise<ReviewOutcome> {
  const sources = await loadSources(host);
  const document = buildWeeklyReview({
    weekStart,
    today: today ?? weekStart,
    rootFolder: resolveRootFolder(host),
    ...sources,
  });
  return persistAndOpen(host, document);
}

/** 成功 / 打开失败时的短句；调用方决定加 Toast 还是 Notice。 */
export function reviewOutcomeMessage(kind: ReviewKind, outcome: ReviewOutcome): string {
  const label = kind === 'day' ? t('review.day') : t('review.week');
  if (outcome.opened) return outcome.created ? t('review.created', { label }) : t('review.opened', { label });
  return t('review.writeOpenFailed', { label, path: outcome.filePath });
}

/** 视图 / 命令共用的失败短句。 */
export function reviewFailureMessage(kind: ReviewKind, error: unknown): string {
  const label = kind === 'day' ? t('review.day') : t('review.week');
  return t('review.failed', { label, error: (error as Error).message });
}

async function loadSources(
  host: TendPluginHost,
): Promise<{ tasks: Task[]; projects: Project[]; goals: Goal[] }> {
  const repository = host.repository;
  const [tasks, projects, goals] = await Promise.all([
    repository.listTasks(),
    typeof repository.listProjects === 'function'
      ? repository.listProjects()
      : Promise.resolve([]),
    typeof repository.listGoals === 'function' ? repository.listGoals() : Promise.resolve([]),
  ]);
  return { tasks, projects, goals };
}

function resolveRootFolder(host: TendPluginHost): string {
  const repository = host.repository as { getRootFolder?: () => string };
  const root =
    typeof repository.getRootFolder === 'function'
      ? repository.getRootFolder()
      : host.settings.rootFolder;
  return root || 'Tend';
}

async function persistAndOpen(
  host: TendPluginHost,
  document: ReviewDocument,
): Promise<ReviewOutcome> {
  const repository = host.repository;
  if (
    typeof repository.readVaultFile !== 'function' ||
    typeof repository.writeVaultFile !== 'function'
  ) {
    throw new Error(t('review.unsupported'));
  }
  const existing = await repository.readVaultFile(document.filePath);
  const content = composeReviewNote(existing, document);
  if (existing === content) {
    return {
      filePath: document.filePath,
      created: false,
      opened: await openReviewNote(host, document.filePath),
    };
  }
  await repository.writeVaultFile(document.filePath, content);
  return {
    filePath: document.filePath,
    created: existing === null,
    opened: await openReviewNote(host, document.filePath),
  };
}

/** 优先 openFile（不跳行），没有时用 revealLine(path, 0) 兜底。 */
async function openReviewNote(host: TendPluginHost, filePath: string): Promise<boolean> {
  try {
    if (typeof host.openFile === 'function') return await host.openFile(filePath);
    if (typeof host.revealLine === 'function') return await host.revealLine(filePath, 0);
  } catch {
    // 打开失败不影响已写入的笔记；调用方用短句提示路径。
  }
  return false;
}
