/**
 * 每日小结的纯 Markdown 安全读写（0.8）。
 *
 * 文件：`{rootFolder}/每日小结.md`，每行 `- YYYY-MM-DD: <summary>`。
 * - 幂等：相同内容不写盘；
 * - 局部更新：只改目标日期那一行，文件中其它文字 / 标题 / 注释一字节不动；
 * - 空串清空：删除目标日期行；
 * - 零启动 I/O：只有用户在周视图点击并保存时才调用 repository 读写。
 */
import type { TendRepository } from '../model/repository';
import { normalizeRootFolder } from '../settings';
import { isDateString } from './date';

export const DAILY_SUMMARY_FILE = '每日小结.md';

export interface DailySummaryUpdate {
  content: string;
  changed: boolean;
}

/** `{rootFolder}/每日小结.md`（路径内的根目录按设置规则归一化）。 */
export function dailySummaryPath(rootFolder: string): string {
  return `${normalizeRootFolder(rootFolder)}/${DAILY_SUMMARY_FILE}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function summaryLinePattern(date: string): RegExp {
  return new RegExp(`^-\\s+${escapeRegExp(date)}:\\s?(.*)$`);
}

function cleanSummary(summary: string): string {
  return summary.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 解析文件里的全部每日小结（只认合法日期与 `- YYYY-MM-DD:` 行）。 */
export function parseDailySummaries(content: string): Map<string, string> {
  const result = new Map<string, string>();
  if (!content) return result;
  for (const line of content.split(/\r?\n/)) {
    const match = /^-\s+(\d{4}-\d{2}-\d{2}):\s?(.*)$/.exec(line);
    if (!match) continue;
    const date = match[1] ?? '';
    if (!isDateString(date)) continue;
    const text = (match[2] ?? '').trim();
    if (text) result.set(date, text);
  }
  return result;
}

export function readDailySummary(content: string, date: string): string {
  return parseDailySummaries(content).get(date) ?? '';
}

/** 把一行目标日期小结写入 / 替换 / 移出内容，其它行原样保留。 */
export function updateDailySummaryContent(
  content: string,
  date: string,
  summary: string,
): DailySummaryUpdate {
  if (!isDateString(date)) return { content, changed: false };
  const original = content ?? '';
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailing = /(?:\r?\n)$/.test(original);
  const lines = original ? original.split(/\r?\n/) : [];
  if (hadTrailing && lines.length > 0) lines.pop();

  const cleaned = cleanSummary(summary);
  const line = cleaned ? `- ${date}: ${cleaned}` : '';
  const matcher = summaryLinePattern(date);
  const nextLines: string[] = [];
  let replaced = false;
  for (const existing of lines) {
    if (matcher.test(existing)) {
      if (!cleaned) continue;
      if (!replaced) {
        nextLines.push(line);
        replaced = true;
      }
      continue;
    }
    nextLines.push(existing);
  }
  if (cleaned && !replaced) nextLines.push(line);

  let next: string;
  if (nextLines.length === 0) {
    next = '';
  } else {
    next = nextLines.join(newline);
    if (hadTrailing || !original) next += newline;
  }
  return { content: next, changed: next !== original };
}

export interface DailySummaryStore {
  readonly path: string;
  readAll(): Promise<Map<string, string>>;
  read(date: string): Promise<string>;
  write(date: string, summary: string): Promise<DailySummaryUpdate>;
}

/** 创建绑定仓库与根目录的每日小结存储。 */
export function createDailySummaryStore(
  repository: Pick<TendRepository, 'readVaultFile' | 'writeVaultFile'>,
  rootFolder: string,
): DailySummaryStore {
  const path = dailySummaryPath(rootFolder);
  const readContent = async (): Promise<string> => {
    if (typeof repository.readVaultFile !== 'function') return '';
    return (await repository.readVaultFile(path)) ?? '';
  };
  return {
    path,
    async readAll(): Promise<Map<string, string>> {
      return parseDailySummaries(await readContent());
    },
    async read(date: string): Promise<string> {
      return readDailySummary(await readContent(), date);
    },
    async write(date: string, summary: string): Promise<DailySummaryUpdate> {
      const content = await readContent();
      const update = updateDailySummaryContent(content, date, summary);
      if (!update.changed) return update;
      if (typeof repository.writeVaultFile !== 'function') {
        throw new Error('repository does not support writing vault files');
      }
      await repository.writeVaultFile(path, update.content);
      return update;
    },
  };
}
