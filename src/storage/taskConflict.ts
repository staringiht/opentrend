/**
 * 任务写回冲突类型、撤销条目与行级文本编辑纯函数（从 `vaultIndex.ts` 抽离）。
 */
import type { Task } from '../model/types';
import type { ParsedTaskLine } from './taskLine';

/** 冲突原因。 */
export type TaskConflictReason =
  /** 文件没了。 */
  | 'file-missing'
  /** 行号与原文都对不上，且全文搜索也找不到原行。 */
  | 'line-moved'
  /** 原行在文件里出现多次，无法判断该改哪一条。 */
  | 'ambiguous'
  /** 行内容被外部改动，与索引不一致。 */
  | 'content-changed';

/** 写回冲突。 */
export class TaskConflictError extends Error {
  readonly reason: TaskConflictReason;
  readonly taskId: string;
  readonly filePath: string;

  constructor(reason: TaskConflictReason, taskId: string, filePath: string, message?: string) {
    super(message ?? conflictMessage(reason));
    this.name = 'TaskConflictError';
    this.reason = reason;
    this.taskId = taskId;
    this.filePath = filePath;
  }
}

function conflictMessage(reason: TaskConflictReason): string {
  switch (reason) {
    case 'file-missing':
      return '任务所在文件已不存在';
    case 'line-moved':
      return '任务行已被移动或删除';
    case 'ambiguous':
      return '该任务行不唯一，请手动修改';
    case 'content-changed':
      return '任务行已被外部修改';
  }
}

/** 撤销条目里的一步写回。 */
export interface UndoStep {
  filePath: string;
  /** 写回前该行在文件里的 0-based 行号。 */
  line: number;
  /** 写回前的整行。 */
  before: string;
  /** 写回后的整行。 */
  after: string;
}

/** 撤销栈条目。 */
export interface UndoEntry {
  taskId: string;
  filePath: string;
  line: number;
  /** 写回前的整行。 */
  before: string;
  /** 写回后的整行。 */
  after: string;
  at: number;
  /** 批量写回：非空时按 `steps` 整批撤销，忽略上面的单行字段。 */
  steps?: UndoStep[];
  /** 移出收件箱时的源位置线索，供撤销插回原位。 */
  move?: { from: string; raw: string; fromLine?: number; nextRaw?: string | null };
}

/** 根据解析结果生成稳定的任务 id。 */
export function taskIdFor(path: string, line: number, parsed: ParsedTaskLine): string {
  if (parsed.blockId?.id) return `${path}#^${parsed.blockId.id}`;
  return `${path}#L${line + 1}`;
}

/** 把解析结果映射为 Task。 */
export function toTask(path: string, line: number, parsed: ParsedTaskLine, mtime = 0): Task {
  const fields = parsed.fields;
  return {
    id: taskIdFor(path, line, parsed),
    filePath: path,
    raw: parsed.raw,
    line,
    title: fields.title,
    status: fields.status,
    blockId: fields.blockId,
    estimatedMinutes: fields.estimatedMinutes,
    quadrant: fields.quadrant,
    dueDate: fields.dueDate,
    scheduledDate: fields.scheduledDate,
    completedAt: fields.completedAt,
    projectId: fields.projectId,
    priority: fields.priority,
    recurrence: fields.recurrence,
    description: fields.description,
    linkedNote: fields.linkedNote,
    taskColor: fields.taskColor,
    taskIcon: fields.taskIcon,
    taskType: fields.taskType,
    result: fields.result,
    tags: fields.tags,
    createdAt: fields.createdAt,
    updatedAt: mtime ? new Date(mtime).toISOString() : undefined,
  };
}

/** 行号 → 该行在文件中的字符区间（不含换行符）。 */
export function lineRangeAt(content: string, line: number): { start: number; end: number } | null {
  if (line < 0) return null;
  let start = 0;
  for (let i = 0; i < line; i++) {
    const next = content.indexOf('\n', start);
    if (next < 0) return null;
    start = next + 1;
  }
  let end = content.indexOf('\n', start);
  if (end < 0) end = content.length;
  if (end > start && content[end - 1] === '\r') end -= 1;
  return { start, end };
}

/** 取某一行（不含换行）。 */
export function lineAt(content: string, line: number): string | null {
  const range = lineRangeAt(content, line);
  if (!range) return null;
  return content.slice(range.start, range.end);
}

/** 一次拆行，供「按行号批量取行」使用（不含行尾 `\r`）。 */
export function splitContentLines(content: string): string[] {
  return content.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** 统计文件行数（最后一行没有换行也算）。 */
export function countLines(content: string): number {
  if (!content) return 0;
  let count = 1;
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') count++;
  return count;
}

/** 用新行替换指定行，保留其余字节与换行风格。 */
export function replaceLine(content: string, line: number, nextLine: string): string {
  const range = lineRangeAt(content, line);
  if (!range) return content;
  return content.slice(0, range.start) + nextLine + content.slice(range.end);
}

/** 删除指定行（连同换行符），保留其余字节。 */
export function removeLine(content: string, line: number): string {
  const range = lineRangeAt(content, line);
  if (!range) return content;
  let end = range.end;
  if (content[end] === '\r' && content[end + 1] === '\n') end += 2;
  else if (content[end] === '\n') end += 1;
  return content.slice(0, range.start) + content.slice(end);
}

/** 在第 `line` 行之前插入一行（0-based），保留其余字节与换行风格。 */
export function insertLine(content: string, line: number, raw: string): string {
  if (!content) return `${raw}\n`;
  if (line <= 0) {
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    return `${raw}${eol}${content}`;
  }
  const range = lineRangeAt(content, line);
  if (!range) return appendLine(content, raw);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  return content.slice(0, range.start) + raw + eol + content.slice(range.start);
}

/** 在文件末尾追加一行（保留原有缩进与结尾换行风格）。 */
export function appendLine(content: string, line: string): string {
  if (!content) return `${line}\n`;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  if (content.endsWith('\n')) return `${content}${line}${eol}`;
  return `${content}${eol}${line}${eol}`;
}

/** 双重校验：指定行号处的内容是否仍等于期望原行。 */
export function fileLineMatches(content: string, line: number, expected: string): boolean {
  const raw = lineAt(content, line);
  return raw !== null && raw === expected;
}
