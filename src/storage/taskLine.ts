/**
 * Markdown 任务行解析 / 序列化（纯函数，不依赖 obsidian）。
 *
 * 设计目标（本阶段最硬的需求）：
 * - `parseTaskLine(raw)` 返回结构化字段 **以及每个 token 的绝对位置区间**；
 * - `serializeTaskLine(parsed)` 在没有任何改动时逐字节返回原行。这不是偷懒：
 *   任务行里永远存在插件不认识的内容（链接、行尾注释、重复 emoji、奇怪缩进……），
 *   任何「重新拼装」都会悄悄改写它们。序列化因此采用 **源码切片 + 局部编辑**：
 *   parse 只记录区间，patch 只对目标 token 做 splice，其余字节原样保留。
 * - `applyTaskPatch` 每次只改一个字段对应的 token：替换值、插入新 token 或删除 token，
 *   绝不对整行做 trim / 重排 / 格式化。
 *
 * 兼容 Tasks 插件 emoji 语法：
 *   📅 due · ⏳ scheduled · 🛫 start · ✅ done · ➕ created
 *   ⏫ highest · 🔼 high · 🔽 low · ⏬ lowest
 *   🔁 recurrence · ⏱ estimate
 * Tend 自有：`#Q1`–`#Q4` 象限、`#项目/<slug>` 项目标签。
 */
import type { Quadrant, Task, TaskColor, TaskPriority, TaskResult, TaskStatus } from '../model/types';
import { normalizeTaskColor } from '../model/types';
import { TASK_ICON_IDS, isTaskIconId } from '../model/taskIcons';
import { resultFromTagName, resultTagName } from '../model/result';

/** token 种类。 */
export type TaskTokenKind =
  | 'due'
  | 'scheduled'
  | 'start'
  | 'done'
  | 'created'
  | 'estimate'
  | 'quadrant'
  | 'project'
  | 'priority'
  | 'recurrence'
  | 'description'
  | 'linkedNote'
  | 'taskColor'
  | 'taskIcon'
  | 'taskType';

/** 行内 token：保留绝对区间，更新时只替换 value 区间。 */
export interface TaskToken {
  kind: TaskTokenKind;
  /** token 在整行中的起点（含 emoji / `#`）。 */
  start: number;
  /** token 在整行中的终点（不含）。 */
  end: number;
  /** 原始子串（可能带变体选择符、多个空格）。 */
  raw: string;
  /**
   * 语义值：日期 = `YYYY-MM-DD`；估时 = 分钟数字符串；象限 = `Q1`；
   * 项目 = slug；优先级 = `highest`…；循环 = 规则表达式。
   */
  value: string;
  /** 可编辑值区间的起点（日期数字、估时 `30m`、slug、规则文本…）。 */
  valueStart: number;
  /** 可编辑值区间的终点（不含）。 */
  valueEnd: number;
}

/** 普通标签（非保留标签）的位置。 */
export interface TaskTagSpan {
  /** 不含 `#`。 */
  name: string;
  start: number;
  end: number;
}

/** 块引用 `^id` 的位置。 */
export interface TaskBlockIdSpan {
  id: string;
  /** `^` 的位置。 */
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
}

/** 解析出的语义字段（写回时仍以区间为准）。 */
export interface ParsedTaskFields {
  status: TaskStatus;
  title: string;
  dueDate?: string;
  scheduledDate?: string;
  startDate?: string;
  completedAt?: string;
  createdAt?: string;
  estimatedMinutes?: number;
  quadrant?: Quadrant;
  projectId?: string;
  priority?: TaskPriority;
  recurrence?: string;
  /** 任务描述（行内 `📝「…」`，源文件里仍是一行，换行以 `\n` 转义）。 */
  description?: string;
  /** 关联笔记的 wikilink 目标（不含外层 `[[ ]]`）。 */
  linkedNote?: string;
  /** 任务颜色（`🎨 official|huaqing|qingshan|daizi|#rrggbb`，兼容旧四色）。 */
  taskColor?: TaskColor;
  /** 任务 icon id（`🧩 flag` 等）。 */
  taskIcon?: string;
  /** 任务类型自定义标签（`🏷️ <label>`）；缺省表示未设置。 */
  taskType?: string;
  /** 任务结果（`#结果/顺利` 等）。 */
  result?: TaskResult;
  tags: string[];
  blockId?: string;
}

/** 解析结果。 */
export interface ParsedTaskLine {
  /** 原始整行。 */
  raw: string;
  /** 结构上是否是一个 Markdown 任务行（`- [ ]` / `- [x]`）。 */
  isTask: boolean;
  /** 行首缩进（原样）。 */
  indent: string;
  /** 列表符号 `-` `*` `+`。 */
  marker: string;
  /** 方括号内的状态字符（保留 `-` 等自定义状态）。 */
  statusChar: string;
  status: TaskStatus;
  /** 状态字符的绝对位置。 */
  statusStart: number;
  statusEnd: number;
  /** 复选框之后正文的起点。 */
  bodyStart: number;
  /** 正文（从复选框后到行尾）。 */
  body: string;
  /** 去掉 token / 标签 / 块引用后的标题（空白折叠）。 */
  title: string;
  /** 标题文本片段（绝对区间，已去首尾空白）。 */
  titleSegments: Array<{ start: number; end: number }>;
  tokens: TaskToken[];
  tags: TaskTagSpan[];
  blockId?: TaskBlockIdSpan;
  fields: ParsedTaskFields;
}

/** 单字段补丁。`null` 表示删除该 token。 */
export interface TaskLinePatch {
  status?: TaskStatus;
  title?: string;
  dueDate?: string | null;
  scheduledDate?: string | null;
  startDate?: string | null;
  completedAt?: string | null;
  createdAt?: string | null;
  estimatedMinutes?: number | null;
  quadrant?: Quadrant | null;
  projectId?: string | null;
  priority?: TaskPriority | null;
  recurrence?: string | null;
  description?: string | null;
  linkedNote?: string | null;
  taskColor?: TaskColor | null;
  taskIcon?: string | null;
  taskType?: string | null;
  result?: TaskResult | null;
  tags?: string[];
  blockId?: string | null;
}

/** 新建任务行所需的字段（比 TaskLinePatch 更完整）。 */
export interface TaskLineSpec {
  title: string;
  status?: TaskStatus;
  indent?: string;
  marker?: string;
  dueDate?: string;
  scheduledDate?: string;
  startDate?: string;
  completedAt?: string;
  createdAt?: string;
  estimatedMinutes?: number;
  quadrant?: Quadrant;
  projectId?: string;
  priority?: TaskPriority;
  recurrence?: string;
  description?: string;
  linkedNote?: string;
  taskColor?: TaskColor;
  taskIcon?: string;
  taskType?: string;
  tags?: string[];
  result?: TaskResult;
  blockId?: string;
}

const TASK_LINE_RE = /^([ \t]*)([-*+])([ \t]+)\[([^\]\r\n])\](?:([ \t]+)([\s\S]*))?$/;

/** 日期类 emoji token 的定义。 */
const DATE_TOKEN_DEFS: ReadonlyArray<{ kind: TaskTokenKind; emoji: string; re: RegExp }> = [
  { kind: 'due', emoji: '📅', re: /📅\uFE0F?\s*(\d{4}-\d{2}-\d{2})/g },
  { kind: 'scheduled', emoji: '⏳', re: /⏳\uFE0F?\s*(\d{4}-\d{2}-\d{2})/g },
  { kind: 'start', emoji: '🛫', re: /🛫\uFE0F?\s*(\d{4}-\d{2}-\d{2})/g },
  { kind: 'done', emoji: '✅', re: /✅\uFE0F?\s*(\d{4}-\d{2}-\d{2})/g },
  { kind: 'created', emoji: '➕', re: /➕\uFE0F?\s*(\d{4}-\d{2}-\d{2})/g },
];

const ESTIMATE_RE = /⏱\uFE0F?\s*(\d+(?:\.\d+)?)(?:\s*(m|min|mins|h|hr|hrs|hour|hours|d|day|days))?\b/i;
const ESTIMATE_RE_GLOBAL = /⏱\uFE0F?\s*(\d+(?:\.\d+)?)(?:\s*(m|min|mins|h|hr|hrs|hour|hours|d|day|days))?\b/gi;

const MASK_PATTERNS: ReadonlyArray<RegExp> = [
  /`[^`\n]*`/g,
  /\[\[[^\]\n]*\]\]/g,
  /\[[^\]\n]*\]\([^)\n]*\)/g,
  /<[^>\n]*>/g,
  /https?:\/\/[^\s)]+/g,
  /<!--[\s\S]*?-->/g,
];

function mayNeedMasking(raw: string): boolean {
  return (
    raw.indexOf('`') >= 0 ||
    raw.indexOf('[') >= 0 ||
    raw.indexOf('<') >= 0 ||
    raw.indexOf('http') >= 0
  );
}

/** 任务颜色 token：四套皮肤 / 自定义 `#rrggbb` / 旧四色。 */
const TASK_COLOR_RE =
  /🎨\uFE0F?\s*(official|huaqing|qingshan|daizi|blue|red|orange|gray|#[0-9a-fA-F]{6})(?![A-Za-z0-9_-])/g;

/** 任务 icon token：`🧩 <iconId>`；只认固定集合里的 id。 */
const TASK_ICON_RE = new RegExp(
  `🧩\\uFE0F?\\s*(${TASK_ICON_IDS.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|')})(?![A-Za-z0-9_-])`,
  'g',
);

/**
 * 任务类型 token：`🏷️ <label>`。
 *
 * 标签按「单 token」规则存储（不包含空白），因此中文 / 英文 / 数字 / 标点都能
 * 在任意位置被逐字节精准 round-trip；emoji 后必须至少有一个空白，避免把标题里
 * 随手写的 `🏷️贴纸` 误当成类型 token。
 */
const TASK_TYPE_RE = /🏷\uFE0F?[ \t]+([^\s]+)/g;

/** 清理自定义任务类型标签：trim、去换行，内部空白折叠为 `-`（单 token）。 */
export function sanitizeTaskType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/[\r\n\t]+/g, ' ').trim();
  if (!trimmed) return undefined;
  const token = trimmed.replace(/\s+/g, '-');
  return token || undefined;
}

/** 收集当前任务中已使用的非空自定义类型标签（去重排序）。 */
export function collectTaskTypes(
  tasks: readonly Pick<Task, 'taskType'>[],
): string[] {
  const found = new Set<string>();
  for (const task of tasks) {
    const type = sanitizeTaskType(task.taskType);
    if (type) found.add(type);
  }
  return [...found].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/**
 * 任务描述 token：`📝「…」`。
 *
 * 必须找完整、成对的有界 token；标题里随手写的 `📝` 或未闭合的 `📝「` 仍是标题。
 * 内容里用 `\n` / `\\` / `\」` 转义，保证整条描述永远留在同一物理行。
 */
const DESCRIPTION_OPEN = '📝「';
const DESCRIPTION_CLOSE = '」';
const LINKED_NOTE_RE = /📄\uFE0F?\s*\[\[([^\]\n]*)\]\]/g;

/** 描述里的转义还原（`\n`、`\\`、`\」`；其它反斜杠原样保留）。 */
export function decodeDescription(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = value[i + 1];
    if (next === 'n') {
      out += '\n';
      i++;
    } else if (next === '\\') {
      out += '\\';
      i++;
    } else if (next === DESCRIPTION_CLOSE) {
      out += DESCRIPTION_CLOSE;
      i++;
    } else {
      out += char;
    }
  }
  return out;
}

/** 描述写入源文件前的转义（换行、反斜杠、右书名号）。 */
export function encodeDescription(value: string): string {
  const normalized = value.replace(/\r\n?/g, '\n');
  let out = '';
  for (const char of normalized) {
    if (char === '\\') out += '\\\\';
    else if (char === '\n') out += '\\n';
    else if (char === DESCRIPTION_CLOSE) out += `\\${DESCRIPTION_CLOSE}`;
    else out += char;
  }
  return out;
}
const PRIORITY_EMOJI: Record<string, TaskPriority> = {
  '⏫': 'highest',
  '🔼': 'high',
  '🔽': 'low',
  '⏬': 'lowest',
};
const PRIORITY_TO_EMOJI: Record<TaskPriority, string | null> = {
  highest: '⏫',
  high: '🔼',
  medium: null,
  low: '🔽',
  lowest: '⏬',
};
const PRIORITY_RE = /(⏫|🔼|🔽|⏬)\uFE0F?/g;
const QUADRANT_RE = /(^|[\s(])#Q([1-4])(?=$|[\s,.;:!?)\]])/g;
const PROJECT_RE = /(^|[\s(])#项目\/([^\s#]+)/g;
const TAG_RE = /#([\p{L}\p{N}_/-]+)/gu;
const BLOCK_ID_RE = /(^|\s)\^([A-Za-z0-9_-]+)\s*$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把「不应参与 token 识别」的区域替换成等长空格：链接、行内代码、URL、HTML 注释。
 * 保持长度不变，因此后续正则的 index 可以直接当整行偏移使用。
 * 注意：emoji 等非 BMP 字符在 JS 字符串里是 2 个 UTF-16 码元，按 code unit 替换才不变长。
 */
function maskNonText(raw: string, extraRanges: Array<[number, number]> = []): string {
  const hasExtra = extraRanges.length > 0;
  const checkPatterns = mayNeedMasking(raw);
  if (!hasExtra && !checkPatterns) return raw;

  const ranges: Array<[number, number]> = hasExtra ? extraRanges.slice() : [];
  if (checkPatterns) {
    for (const pattern of MASK_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(raw)) !== null) {
        if (match[0].length > 0) {
          ranges.push([match.index, match.index + match[0].length]);
        }
      }
    }
  }
  if (ranges.length === 0) return raw;

  ranges.sort((a, b) => a[0] - b[0]);
  let result = '';
  let cursor = 0;
  const len = raw.length;
  for (let i = 0; i < ranges.length; i++) {
    const start = Math.max(cursor, ranges[i][0]);
    const end = Math.min(len, ranges[i][1]);
    if (start >= end) continue;
    if (start > cursor) {
      result += raw.slice(cursor, start);
    }
    result += ' '.repeat(end - start);
    cursor = end;
  }
  if (cursor < len) {
    result += raw.slice(cursor);
  }
  return result;
}

/** 把正文里的空白折叠成单个空格并去首尾。 */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeMinutes(minutes: number): number {
  return Math.max(0, Math.round(minutes));
}

/** 行内被遮罩的原始区间（描述 / 关联笔记）。 */
interface ProtectedSpan {
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
  value: string;
}

function overlapsAny(start: number, end: number, spans: readonly ProtectedSpan[]): boolean {
  return spans.some((span) => start < span.end && end > span.start);
}

/**
 * 找完整的 `📝「…」` token。
 *
 * 只认闭合的右书名号；未闭合的 `📝「` 留在标题里。内容内部的反斜杠转义右书名号
 * 不会被当成分隔符。
 */
function findDescriptionSpans(
  raw: string,
  from: number,
  to: number,
): ProtectedSpan[] {
  const spans: ProtectedSpan[] = [];
  let cursor = raw.indexOf(DESCRIPTION_OPEN, from);
  while (cursor >= 0 && cursor < to) {
    const valueStart = cursor + DESCRIPTION_OPEN.length;
    let index = valueStart;
    let close = -1;
    while (index < to) {
      const char = raw[index];
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === DESCRIPTION_CLOSE) {
        close = index;
        break;
      }
      index++;
    }
    if (close < 0) break;
    spans.push({
      start: cursor,
      end: close + 1,
      valueStart,
      valueEnd: close,
      value: decodeDescription(raw.slice(valueStart, close)),
    });
    cursor = raw.indexOf(DESCRIPTION_OPEN, close + 1);
  }
  return spans;
}

/** 找 `📄 [[目标]]` token；描述正文里的同名文本不算。 */
function findLinkedNoteSpans(
  raw: string,
  from: number,
  to: number,
  descriptions: readonly ProtectedSpan[],
): ProtectedSpan[] {
  const spans: ProtectedSpan[] = [];
  LINKED_NOTE_RE.lastIndex = 0;
  for (const found of raw.matchAll(LINKED_NOTE_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index;
    if (tokenStart < from || tokenStart >= to) continue;
    const tokenEnd = tokenStart + found[0].length;
    if (tokenEnd > to) continue;
    if (overlapsAny(tokenStart, tokenEnd, descriptions)) continue;
    const inner = found[1] ?? '';
    const target = inner.trim();
    if (!target) continue;
    const leading = inner.length - inner.trimStart().length;
    const valueStart = tokenStart + found[0].indexOf('[[') + 2 + leading;
    spans.push({
      start: tokenStart,
      end: tokenEnd,
      valueStart,
      valueEnd: valueStart + target.length,
      value: target,
    });
  }
  return spans;
}

/** 关联笔记 wikilink 目标：去掉外层 `[[ ]]`、换行与多余空白。 */
export function sanitizeLinkedNote(value: string): string {
  return value
    .replace(/^\s*\[\[/, '')
    .replace(/\]\]\s*$/, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[|\]/g, '')
    .trim();
}

/** 估时格式化：尽量沿用原单位，避免把 `1h` 改成 `60m`。 */
export function formatEstimate(minutes: number, preferredUnit?: string): string {
  const value = normalizeMinutes(minutes);
  const unit = (preferredUnit ?? 'm').toLowerCase();
  if (unit.startsWith('d') && value % (60 * 24) === 0) return `${value / (60 * 24)}d`;
  if (unit.startsWith('h') && value % 60 === 0) return `${value / 60}h`;
  return `${value}m`;
}

function estimateUnitFromRaw(raw: string): string {
  const match = ESTIMATE_RE.exec(raw);
  return match?.[2]?.toLowerCase() ?? 'm';
}

/** 估时单位换算成分钟；无单位按分钟处理。 */
export function estimateToMinutes(amount: number, unit?: string): number {
  const normalized = (unit ?? 'm').toLowerCase();
  if (normalized.startsWith('d')) return Math.round(amount * 60 * 24);
  if (normalized.startsWith('h')) return Math.round(amount * 60);
  return Math.round(amount);
}

/** 把任意文本清理成可安全放进任务行的标题（不换行、去首尾）。 */
export function sanitizeTitle(title: string): string {
  return collapseWhitespace(title.replace(/[\r\n]+/g, ' '));
}

/** 创建一行标准任务行（新建任务时用）。 */
export function formatTaskLine(spec: TaskLineSpec): string {
  const indent = spec.indent ?? '';
  const marker = spec.marker ?? '-';
  const status = spec.status === 'done' ? 'x' : ' ';
  const parts: string[] = [];
  const title = sanitizeTitle(spec.title ?? '');
  if (title) parts.push(title);
  const taskColor = normalizeTaskColor(spec.taskColor);
  if (taskColor) parts.push(`🎨 ${taskColor}`);
  if (spec.taskIcon && isTaskIconId(spec.taskIcon)) parts.push(`🧩 ${spec.taskIcon}`);
  const taskType = sanitizeTaskType(spec.taskType);
  if (taskType) parts.push(`🏷️ ${taskType}`);
  if (spec.estimatedMinutes !== undefined && spec.estimatedMinutes !== null) {
    parts.push(`⏱ ${formatEstimate(spec.estimatedMinutes)}`);
  }
  if (spec.quadrant) parts.push(`#${spec.quadrant}`);
  if (spec.projectId) parts.push(`#项目/${spec.projectId}`);
  if (spec.description && spec.description.trim()) {
    parts.push(`📝「${encodeDescription(spec.description)}」`);
  }
  const linkedNote = spec.linkedNote ? sanitizeLinkedNote(spec.linkedNote) : '';
  if (linkedNote) parts.push(`📄 [[${linkedNote}]]`);
  if (spec.dueDate) parts.push(`📅 ${spec.dueDate}`);
  if (spec.scheduledDate) parts.push(`⏳ ${spec.scheduledDate}`);
  if (spec.startDate) parts.push(`🛫 ${spec.startDate}`);
  if (spec.completedAt) parts.push(`✅ ${spec.completedAt}`);
  if (spec.createdAt) parts.push(`➕ ${spec.createdAt}`);
  if (spec.priority) {
    const emoji = PRIORITY_TO_EMOJI[spec.priority];
    if (emoji) parts.push(emoji);
  }
  if (spec.tags && spec.tags.length) parts.push(...spec.tags.map((tag) => `#${tag}`));
  if (spec.recurrence) parts.push(`🔁 ${spec.recurrence}`);
  if (spec.result) parts.push(`#${resultTagName(spec.result)}`);
  let line = `${indent}${marker} [${status}] ${parts.join(' ')}`;
  line = line.replace(/[ \t]+$/, '');
  if (spec.blockId) line += ` ^${spec.blockId}`;
  return line;
}

/** 解析一行 Markdown；非任务行返回 isTask=false 的骨架结果。 */
export function parseTaskLine(raw: string): ParsedTaskLine {
  const match = TASK_LINE_RE.exec(raw);
  if (!match) {
    return {
      raw,
      isTask: false,
      indent: '',
      marker: '',
      statusChar: '',
      status: 'open',
      statusStart: -1,
      statusEnd: -1,
      bodyStart: raw.length,
      body: '',
      title: '',
      titleSegments: [],
      tokens: [],
      tags: [],
      fields: { status: 'open', title: '', tags: [] },
      blockId: undefined,
    };
  }

  const indent = match[1] ?? '';
  const marker = match[2] ?? '-';
  const checkboxSpace = match[3] ?? '';
  const statusChar = match[4] ?? ' ';
  const bodySpace = match[5] ?? '';
  const body = match[6] ?? '';

  const bracketStart = indent.length + marker.length + checkboxSpace.length;
  const statusStart = bracketStart + 1;
  const bodyStart = bracketStart + 3 + bodySpace.length;
  const status: TaskStatus = statusChar === 'x' || statusChar === 'X' ? 'done' : 'open';

  // 描述 / 关联笔记必须在遮罩 `[[…]]` 之前识别：否则关联笔记路径会被遮掉。
  // 找到后连同链接、代码、HTML 一起遮罩，描述正文里的任务语法就不会再被解析。
  const hasDescMarker = raw.indexOf(DESCRIPTION_OPEN, bodyStart) >= 0;
  const hasLinkedMarker = raw.indexOf('📄', bodyStart) >= 0;
  const descriptionSpans = hasDescMarker
    ? findDescriptionSpans(raw, bodyStart, raw.length)
    : [];
  const linkedNoteSpans = hasLinkedMarker
    ? findLinkedNoteSpans(raw, bodyStart, raw.length, descriptionSpans)
    : [];
  const baseProtected =
    descriptionSpans.length || linkedNoteSpans.length
      ? [...descriptionSpans, ...linkedNoteSpans]
      : [];
  const baseRanges = baseProtected.map((span) => [span.start, span.end] as [number, number]);
  const typeMasked = maskNonText(raw, baseRanges);
  const taskTypeSpans: ProtectedSpan[] = [];
  if (raw.indexOf('🏷', bodyStart) >= 0) {
    TASK_TYPE_RE.lastIndex = 0;
    for (const found of typeMasked.matchAll(TASK_TYPE_RE)) {
      if (found.index === undefined) continue;
      const tokenStart = found.index;
      const label = found[1] ?? '';
      if (!label) continue;
      const tokenEnd = tokenStart + found[0].length;
      if (tokenStart < bodyStart || tokenEnd > raw.length) continue;
      const valueStart = tokenEnd - label.length;
      taskTypeSpans.push({
        start: tokenStart,
        end: tokenEnd,
        valueStart,
        valueEnd: tokenEnd,
        value: label,
      });
    }
  }
  const protectedSpans = taskTypeSpans.length ? [...baseProtected, ...taskTypeSpans] : baseProtected;
  const masked = taskTypeSpans.length
    ? maskNonText(
        raw,
        protectedSpans.map((span) => [span.start, span.end] as [number, number]),
      )
    : typeMasked;

  // ---- 块引用：先扣掉，后面的 token 不再越界 ----
  let blockId: TaskBlockIdSpan | undefined;
  const blockMatch = BLOCK_ID_RE.exec(masked);
  if (blockMatch && blockMatch.index !== undefined) {
    const caret = blockMatch.index + (blockMatch[1] ?? '').length;
    const idStart = caret + 1;
    const idEnd = idStart + (blockMatch[2] ?? '').length;
    if (idEnd <= raw.length) {
      blockId = {
        id: blockMatch[2] ?? '',
        start: caret,
        end: idEnd,
        valueStart: idStart,
        valueEnd: idEnd,
      };
    }
  }

  const scanEnd = blockId ? blockId.start : raw.length;
  const protectedSorted = [...protectedSpans].sort((a, b) => a.start - b.start);

  // ---- 循环规则：从 🔁 吞到下一个 🔁 / 行尾（块引用之前），避免把规则文字当成标题 ----
  // 允许出现多个 🔁（脏数据）：每段各自成一个 token，互不吞并。
  // 描述 / 关联笔记是独立 token：循环规则不能把它们吞进规则文字里。
  const recurrenceTokens: TaskToken[] = [];
  {
    const markers: number[] = [];
    {
      let cursor = raw.indexOf('🔁', bodyStart);
      while (cursor >= 0 && cursor < scanEnd) {
        if (!overlapsAny(cursor, cursor + 2, protectedSpans)) markers.push(cursor);
        cursor = raw.indexOf('🔁', cursor + 2);
      }
    }
    for (let i = 0; i < markers.length; i++) {
      const tokenStart = markers[i];
      const nextMarker = i + 1 < markers.length ? markers[i + 1] : scanEnd;
      const nextProtected = protectedSorted.find((span) => span.start > tokenStart);
      const segmentEnd = Math.min(nextMarker, nextProtected?.start ?? scanEnd, scanEnd);
      const slice = raw.slice(tokenStart, segmentEnd);
      const match = /^🔁\uFE0F?\s*([\s\S]*)$/.exec(slice);
      if (!match) continue;
      const expression = (match[1] ?? '').replace(/\s+$/, '');
      if (!expression) continue;
      const valueStart = raw.indexOf(expression, tokenStart + 1);
      const valueEnd = valueStart + expression.length;
      recurrenceTokens.push({
        kind: 'recurrence',
        start: tokenStart,
        end: valueEnd,
        raw: raw.slice(tokenStart, valueEnd),
        value: expression,
        valueStart,
        valueEnd,
      });
    }
  }
  const recurrenceToken = recurrenceTokens[0];

  const tokens: TaskToken[] = [...recurrenceTokens];
  for (const span of descriptionSpans) {
    if (span.start < bodyStart || span.end > scanEnd) continue;
    tokens.push({
      kind: 'description',
      start: span.start,
      end: span.end,
      raw: raw.slice(span.start, span.end),
      value: span.value,
      valueStart: span.valueStart,
      valueEnd: span.valueEnd,
    });
  }
  for (const span of linkedNoteSpans) {
    if (span.start < bodyStart || span.end > scanEnd) continue;
    tokens.push({
      kind: 'linkedNote',
      start: span.start,
      end: span.end,
      raw: raw.slice(span.start, span.end),
      value: span.value,
      valueStart: span.valueStart,
      valueEnd: span.valueEnd,
    });
  }
  for (const span of taskTypeSpans) {
    if (span.start < bodyStart || span.end > scanEnd) continue;
    tokens.push({
      kind: 'taskType',
      start: span.start,
      end: span.end,
      raw: raw.slice(span.start, span.end),
      value: span.value,
      valueStart: span.valueStart,
      valueEnd: span.valueEnd,
    });
  }

  /** token 是否与循环规则区间重叠（循环规则优先，其它 token 不能切进去）。 */
  const insideRecurrence = (start: number, end: number): boolean =>
    recurrenceTokens.some((token) => start < token.end && end > token.start);

  const tokenRegionEnd = scanEnd;

  // ---- 日期类 token ----
  for (const def of DATE_TOKEN_DEFS) {
    if (masked.indexOf(def.emoji, bodyStart) < 0) continue;
    const re = def.re;
    re.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = re.exec(masked)) !== null) {
      const tokenStart = found.index;
      if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
      const value = found[1] ?? '';
      const valueStart = tokenStart + found[0].length - value.length;
      const tokenEnd = valueStart + value.length;
      if (tokenEnd > tokenRegionEnd || insideRecurrence(tokenStart, tokenEnd)) continue;
      tokens.push({
        kind: def.kind,
        start: tokenStart,
        end: tokenEnd,
        raw: raw.slice(tokenStart, tokenEnd),
        value,
        valueStart,
        valueEnd: tokenEnd,
      });
    }
  }

  // ---- 估时 ----
  if (masked.indexOf('⏱', bodyStart) >= 0) {
    ESTIMATE_RE_GLOBAL.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = ESTIMATE_RE_GLOBAL.exec(masked)) !== null) {
      const tokenStart = found.index;
      if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
      const valueStart = tokenStart + found[0].indexOf(found[1]);
      const valueEnd = tokenStart + found[0].length;
      if (valueEnd > tokenRegionEnd || insideRecurrence(tokenStart, valueEnd)) continue;
      const minutes = estimateToMinutes(Number(found[1]), found[2]);
      tokens.push({
        kind: 'estimate',
        start: tokenStart,
        end: valueEnd,
        raw: raw.slice(tokenStart, valueEnd),
        value: String(minutes),
        valueStart,
        valueEnd,
      });
    }
  }

  // ---- 任务颜色 / 任务 icon ----
  for (const found of masked.matchAll(TASK_COLOR_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index;
    if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
    const color = found[1] ?? '';
    const normalized = normalizeTaskColor(color);
    if (!normalized) continue;
    const valueStart = tokenStart + found[0].lastIndexOf(color);
    const valueEnd = valueStart + color.length;
    if (valueEnd > tokenRegionEnd || insideRecurrence(tokenStart, valueEnd)) continue;
    tokens.push({
      kind: 'taskColor',
      start: tokenStart,
      end: valueEnd,
      raw: raw.slice(tokenStart, valueEnd),
      value: normalized,
      valueStart,
      valueEnd,
    });
  }
  for (const found of masked.matchAll(TASK_ICON_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index;
    if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
    const icon = found[1] ?? '';
    if (!isTaskIconId(icon)) continue;
    const valueStart = tokenStart + found[0].lastIndexOf(icon);
    const valueEnd = valueStart + icon.length;
    if (valueEnd > tokenRegionEnd || insideRecurrence(tokenStart, valueEnd)) continue;
    tokens.push({
      kind: 'taskIcon',
      start: tokenStart,
      end: valueEnd,
      raw: raw.slice(tokenStart, valueEnd),
      value: icon,
      valueStart,
      valueEnd,
    });
  }

  // ---- 优先级（允许重复，全部记录） ----
  for (const found of masked.matchAll(PRIORITY_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index;
    if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
    const emoji = found[1];
    const priority = PRIORITY_EMOJI[emoji];
    if (!priority) continue;
    const tokenEnd = tokenStart + found[0].length;
    if (tokenEnd > tokenRegionEnd || insideRecurrence(tokenStart, tokenEnd)) continue;
    tokens.push({
      kind: 'priority',
      start: tokenStart,
      end: tokenEnd,
      raw: found[0],
      value: priority,
      valueStart: tokenStart,
      valueEnd: tokenEnd,
    });
  }

  // ---- 象限 ----
  for (const found of masked.matchAll(QUADRANT_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index + (found[1] ?? '').length;
    if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
    const tokenEnd = tokenStart + found[0].length - (found[1] ?? '').length;
    if (tokenEnd > tokenRegionEnd || insideRecurrence(tokenStart, tokenEnd)) continue;
    tokens.push({
      kind: 'quadrant',
      start: tokenStart,
      end: tokenEnd,
      raw: raw.slice(tokenStart, tokenEnd),
      value: `Q${found[2]}`,
      valueStart: tokenStart,
      valueEnd: tokenEnd,
    });
  }

  // ---- 项目 ----
  for (const found of masked.matchAll(PROJECT_RE)) {
    if (found.index === undefined) continue;
    const tokenStart = found.index + (found[1] ?? '').length;
    if (tokenStart < bodyStart || tokenStart >= tokenRegionEnd) continue;
    const slug = found[2] ?? '';
    const tokenEnd = tokenStart + found[0].length - (found[1] ?? '').length;
    if (!slug || tokenEnd > tokenRegionEnd || insideRecurrence(tokenStart, tokenEnd)) continue;
    tokens.push({
      kind: 'project',
      start: tokenStart,
      end: tokenEnd,
      raw: raw.slice(tokenStart, tokenEnd),
      value: slug,
      valueStart: tokenEnd - slug.length,
      valueEnd: tokenEnd,
    });
  }

  tokens.sort((a, b) => a.start - b.start || a.end - b.end);

  const overlaps = (start: number, end: number): boolean =>
    tokens.some((token) => start < token.end && end > token.start);

  // ---- 普通标签 ----
  const tags: TaskTagSpan[] = [];
  for (const found of masked.matchAll(TAG_RE)) {
    if (found.index === undefined) continue;
    const start = found.index;
    const end = start + found[0].length;
    if (start < bodyStart || end > scanEnd) continue;
    if (insideRecurrence(start, end)) continue;
    const previous = start > 0 ? masked[start - 1] : '';
    if (previous && !/[\s(（【，。；：、]/.test(previous)) continue;
    const name = found[1] ?? '';
    if (!name) continue;
    // 保留标签不算普通标签
    if (overlaps(start, end)) continue;
    tags.push({ name, start, end });
  }

  // ---- 标题：所有非 token / 非标签 / 非块引用的文本片段 ----
  const excluded: Array<[number, number]> = [
    ...tokens.map((token) => [token.start, token.end] as [number, number]),
    ...tags.map((tag) => [tag.start, tag.end] as [number, number]),
  ];
  if (blockId) excluded.push([blockId.start, blockId.end]);
  excluded.sort((a, b) => a[0] - b[0]);

  const titleSegments: Array<{ start: number; end: number }> = [];
  let cursor = bodyStart;
  for (const [start, end] of excluded) {
    if (start > cursor) {
      const segment = trimSegment(raw, cursor, start);
      if (segment) titleSegments.push(segment);
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < scanEnd) {
    const segment = trimSegment(raw, cursor, scanEnd);
    if (segment) titleSegments.push(segment);
  }

  const title = collapseWhitespace(titleSegments.map((seg) => raw.slice(seg.start, seg.end)).join(' '));

  const fields: ParsedTaskFields = {
    status,
    title,
    tags: tags.map((tag) => tag.name).filter((name) => !resultFromTagName(name)),
    blockId: blockId?.id,
  };
  const resultTag = tags.find((tag) => resultFromTagName(tag.name));
  if (resultTag) fields.result = resultFromTagName(resultTag.name);
  const take = (kind: TaskTokenKind): TaskToken | undefined => tokens.find((token) => token.kind === kind);

  const due = take('due');
  if (due) fields.dueDate = due.value;
  const scheduled = take('scheduled');
  if (scheduled) fields.scheduledDate = scheduled.value;
  const start = take('start');
  if (start) fields.startDate = start.value;
  const done = take('done');
  if (done) fields.completedAt = done.value;
  const created = take('created');
  if (created) fields.createdAt = created.value;
  const estimate = take('estimate');
  if (estimate) fields.estimatedMinutes = Number(estimate.value);
  const quadrant = take('quadrant');
  if (quadrant) fields.quadrant = quadrant.value as Quadrant;
  const project = take('project');
  if (project) fields.projectId = project.value;
  const priority = take('priority');
  if (priority) fields.priority = priority.value as TaskPriority;
  const description = take('description');
  if (description && description.value.trim() !== '') fields.description = description.value;
  const linkedNote = take('linkedNote');
  if (linkedNote) fields.linkedNote = linkedNote.value;
  const taskColor = take('taskColor');
  const normalizedTaskColor = normalizeTaskColor(taskColor?.value);
  if (normalizedTaskColor) fields.taskColor = normalizedTaskColor;
  const taskIcon = take('taskIcon');
  if (taskIcon && isTaskIconId(taskIcon.value)) fields.taskIcon = taskIcon.value;
  const taskType = take('taskType');
  if (taskType) {
    const normalized = sanitizeTaskType(taskType.value);
    if (normalized) fields.taskType = normalized;
  }
  if (recurrenceToken) fields.recurrence = recurrenceToken.value;

  return {
    raw,
    isTask: true,
    indent,
    marker,
    statusChar,
    status,
    statusStart,
    statusEnd: statusStart + 1,
    bodyStart,
    body,
    title,
    titleSegments,
    tokens,
    tags,
    blockId,
    fields,
  };
}

function trimSegment(raw: string, start: number, end: number): { start: number; end: number } | null {
  let left = start;
  let right = end;
  while (left < right && /\s/.test(raw[left])) left++;
  while (right > left && /\s/.test(raw[right - 1])) right--;
  return right > left ? { start: left, end: right } : null;
}

/** 序列化：没有改动时逐字节返回原行；parse 结果本身就是源码的切片视图。 */
export function serializeTaskLine(parsed: ParsedTaskLine): string {
  return parsed.raw;
}

/** 取某种 token 的全部实例。 */
export function tokensOfKind(parsed: ParsedTaskLine, kind: TaskTokenKind): TaskToken[] {
  return parsed.tokens.filter((token) => token.kind === kind);
}

/** 取某种 token 的第一个实例。 */
export function findToken(parsed: ParsedTaskLine, kind: TaskTokenKind): TaskToken | undefined {
  return parsed.tokens.find((token) => token.kind === kind);
}

function applyEdits(raw: string, edits: Array<{ start: number; end: number; text: string }>): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let result = raw;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const edit of sorted) {
    if (edit.start < 0 || edit.end > result.length || edit.start > edit.end) continue;
    if (edit.end > lastStart) continue; // 重叠编辑直接丢弃，避免破坏行
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    lastStart = edit.start;
  }
  return result;
}

/** 删除 token 时顺带吃掉一侧的空格，避免留下双空格。 */
function tokenRemovalRange(
  parsed: ParsedTaskLine,
  token: { start: number; end: number },
): { start: number; end: number } {
  let start = token.start;
  let end = token.end;
  if (start > parsed.bodyStart && /[ \t]/.test(parsed.raw[start - 1])) start--;
  else if (end < parsed.raw.length && /[ \t]/.test(parsed.raw[end])) end++;
  return { start, end };
}

/**
 * 插入位置：默认在最后一个 token 之后、块引用之前。
 * 但如果行尾是一条 `🔁 ...`（Tasks 约定规则放在行尾，否则会把后面的文字吞进规则），
 * 则插到这条规则之前——保持「🔁 永远在行尾」不被破坏。
 *
 * 行尾 `<!-- ... -->` 注释同理：它是被 mask 掉的非任务文本，新 token 必须插在
 * 注释之前（任务语义在注释前结束），且注释本身与它前面的空格一个字节都不动。
 */
function insertionPoint(parsed: ParsedTaskLine): { index: number } {
  const recurrences = tokensOfKind(parsed, 'recurrence');
  const trailing = recurrences[recurrences.length - 1];
  const lineEnd = parsed.blockId ? parsed.blockId.start : parsed.raw.length;
  if (trailing && isTrailingPadding(parsed.raw.slice(trailing.end, lineEnd))) {
    return { index: trailing.start };
  }
  // 插入点 = 最后一个「正文元素」（token 或普通标签）之后，块引用之前。
  // 只在边界处插入：若元素后面紧跟非空白字符（如 `#Q1#Q2`），退到行尾，
  // 绝不把一段连续文本从中间切开。
  const ends = [
    ...parsed.tokens.map((token) => token.end),
    ...parsed.tags.map((tag) => tag.end),
  ];
  const candidate = ends.length ? Math.max(...ends) : 0;
  // candidate 之后必须只剩空白或行尾 HTML 注释（或已到块引用/行尾）才允许在那里插入；
  // 否则说明后面还有不认识的文本，安全起见插到行尾（块引用之前）。
  if (candidate > 0 && isTrailingPadding(parsed.raw.slice(candidate, lineEnd))) {
    return { index: candidate };
  }
  // 整行还没有任何 token / 标签，且行尾是 HTML 注释时，新 token 插到注释之前。
  // （若注释前还有未识别的正文——例如「行尾备注 <!-- keep -->」——仍按旧语义
  // 追加到行尾，避免把新 token 塞进标题和注释之间。）
  if (candidate === 0) {
    const commentStart = trailingCommentStart(parsed.raw, parsed.bodyStart, lineEnd);
    if (commentStart >= 0) return { index: commentStart };
  }
  return { index: lineEnd };
}

/** 一段行尾文字是否只是空白与 HTML 注释（注释内部不参与任务语法）。 */
function isTrailingPadding(text: string): boolean {
  return text.replace(/<!--[\s\S]*?-->/g, '').trim() === '';
}

/** 行尾 HTML 注释的起点；注释之后只允许空白。没有则返回 -1。 */
function trailingCommentStart(raw: string, bodyStart: number, lineEnd: number): number {
  const region = raw.slice(bodyStart, lineEnd);
  const matches = [...region.matchAll(/<!--[\s\S]*?-->/g)];
  const last = matches[matches.length - 1];
  if (!last || last.index === undefined) return -1;
  const after = region.slice(last.index + last[0].length);
  if (after.trim() !== '') return -1;
  return bodyStart + last.index;
}

function insertToken(raw: string, parsed: ParsedTaskLine, text: string): string {
  const { index } = insertionPoint(parsed);
  // 行尾注释前插入：保留注释左侧原有空白（只插入，不回吞空格）
  if (index === trailingCommentStart(raw, parsed.bodyStart, parsed.blockId ? parsed.blockId.start : raw.length)) {
    return `${raw.slice(0, index)}${text} ${raw.slice(index)}`;
  }
  let at = index;
  // 吃掉插入点左侧的空格，统一补一个空格
  while (at > parsed.bodyStart && /[ \t]/.test(raw[at - 1])) at--;
  const suffix = raw.slice(index);
  const needTrailingSpace = suffix.length > 0 && !/^\s/.test(suffix);
  return raw.slice(0, at) + ' ' + text + (needTrailingSpace ? ' ' : '') + suffix;
}

function replaceTokenValue(raw: string, token: TaskToken, value: string): string {
  return raw.slice(0, token.valueStart) + value + raw.slice(token.valueEnd);
}

function updateTitle(raw: string, title: string): string {
  const parsed = parseTaskLine(raw);
  const next = sanitizeTitle(title);
  const segments = parsed.titleSegments;
  if (!segments.length) {
    if (!next) return raw;
    const at = parsed.bodyStart;
    const suffix = raw.slice(at);
    const before = raw.slice(0, at);
    // 空正文（`- [ ]`）时补一个空格，保持标准任务行格式
    if (!before.endsWith(' ') && !before.endsWith('\t')) {
      return `${before} ${next}${suffix}`;
    }
    if (!suffix) return `${raw}${next}`;
    return `${before}${next}${/^\s/.test(suffix) ? '' : ' '}${suffix}`;
  }
  const edits: Array<{ start: number; end: number; text: string }> = [];
  edits.push({ start: segments[0].start, end: segments[0].end, text: next });
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i];
    let start = segment.start;
    while (start > segments[i - 1].end && /[ \t]/.test(raw[start - 1])) start--;
    edits.push({ start, end: segment.end, text: '' });
  }
  let result = applyEdits(raw, edits);
  if (!next) {
    // 标题被删空时清理复选框后的多余空格
    result = result.replace(/^((?:[ \t]*[-*+][ \t]+\[[^\]]\])?)[ \t]+$/, '$1');
  }
  return result;
}

function setDateField(
  raw: string,
  kind: TaskTokenKind,
  emoji: string,
  value: string | null | undefined,
): string {
  if (value === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, kind);
  if (value === null || value === '') {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  if (token) return replaceTokenValue(raw, token, value);
  return insertToken(raw, parsed, `${emoji} ${value}`);
}

function setStatus(raw: string, status: TaskStatus): string {
  const parsed = parseTaskLine(raw);
  if (!parsed.isTask) return raw;
  const current = raw[parsed.statusStart] ?? ' ';
  if (status === 'open') {
    // `[-]` 等自定义状态保留原字符，只把 x/X 改回空格
    if (current !== 'x' && current !== 'X') return raw;
    return raw.slice(0, parsed.statusStart) + ' ' + raw.slice(parsed.statusEnd);
  }
  if (current === 'x' || current === 'X') return raw;
  return raw.slice(0, parsed.statusStart) + 'x' + raw.slice(parsed.statusEnd);
}

function setEstimate(raw: string, minutes: number | null | undefined): string {
  if (minutes === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'estimate');
  if (minutes === null) {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  const text = formatEstimate(minutes, token ? estimateUnitFromRaw(token.raw) : undefined);
  if (token) return replaceTokenValue(raw, token, text);
  return insertToken(raw, parsed, `⏱ ${text}`);
}

function setQuadrant(raw: string, quadrant: Quadrant | null | undefined): string {
  if (quadrant === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'quadrant');
  if (quadrant === null) {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  if (token) return replaceTokenValue(raw, token, `#${quadrant}`);
  return insertToken(raw, parsed, `#${quadrant}`);
}

function sanitizeProjectSlug(projectId: string): string {
  return projectId.replace(/\s+/g, '-').replace(/#/g, '').trim();
}

function setProject(raw: string, projectId: string | null | undefined): string {
  if (projectId === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'project');
  if (projectId === null || projectId === '') {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  const slug = sanitizeProjectSlug(projectId);
  if (!slug) return raw;
  if (token) return replaceTokenValue(raw, token, slug);
  return insertToken(raw, parsed, `#项目/${slug}`);
}

function setPriority(raw: string, priority: TaskPriority | null | undefined): string {
  if (priority === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const tokens = tokensOfKind(parsed, 'priority');
  const emoji = priority === null ? null : PRIORITY_TO_EMOJI[priority];
  if (!emoji) {
    if (!tokens.length) return raw;
    const edits = tokens.map((token) => ({ ...tokenRemovalRange(parsed, token), text: '' }));
    return applyEdits(raw, edits);
  }
  if (tokens.length) {
    // 脏数据里同一个优先级可能重复出现（`⏫ ⏫ ⏫`）：
    // 全部替换成同一个值，token 数量与顺序保持不变，只动优先级 token 本身。
    const edits = tokens.map((token) => ({ start: token.start, end: token.end, text: emoji }));
    return applyEdits(raw, edits);
  }
  return insertToken(raw, parsed, emoji);
}

function setRecurrence(raw: string, expression: string | null | undefined): string {
  if (expression === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'recurrence');
  const trimmed = expression === null ? '' : expression.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  if (token) return replaceTokenValue(raw, token, trimmed);
  return insertToken(raw, parsed, `🔁 ${trimmed}`);
}

function setCreatedAt(raw: string, value: string | null | undefined): string {
  return setDateField(raw, 'created', '➕', value);
}

function removeTokens(
  raw: string,
  parsed: ParsedTaskLine,
  tokens: readonly TaskToken[],
): string {
  if (!tokens.length) return raw;
  return applyEdits(
    raw,
    tokens.map((token) => ({ ...tokenRemovalRange(parsed, token), text: '' })),
  );
}

/**
 * 任务描述：替换 / 插入 / 删除 `📝「…」`。
 * 空白描述按空值处理（删除 token），绝不留下 `📝「」` 或只剩 emoji。
 */
function setDescription(raw: string, description: string | null | undefined): string {
  if (description === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const tokens = tokensOfKind(parsed, 'description');
  const text = description === null ? '' : description.replace(/\r\n?/g, '\n');
  if (text.trim() === '') return removeTokens(raw, parsed, tokens);
  const encoded = encodeDescription(text);
  if (!tokens.length) return insertToken(raw, parsed, `📝「${encoded}」`);
  const [first, ...rest] = tokens;
  const edits = [
    { start: first.valueStart, end: first.valueEnd, text: encoded },
    ...rest.map((token) => ({ ...tokenRemovalRange(parsed, token), text: '' })),
  ];
  return applyEdits(raw, edits);
}

/** 关联笔记：替换 / 插入 / 删除 `📄 [[目标]]`；本版只维护一个。 */
function setLinkedNote(raw: string, linkedNote: string | null | undefined): string {
  if (linkedNote === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const tokens = tokensOfKind(parsed, 'linkedNote');
  const target = linkedNote === null ? '' : sanitizeLinkedNote(linkedNote);
  if (!target) return removeTokens(raw, parsed, tokens);
  if (!tokens.length) return insertToken(raw, parsed, `📄 [[${target}]]`);
  const [first, ...rest] = tokens;
  const edits = [
    { start: first.valueStart, end: first.valueEnd, text: target },
    ...rest.map((token) => ({ ...tokenRemovalRange(parsed, token), text: '' })),
  ];
  return applyEdits(raw, edits);
}

function setTaskColor(raw: string, color: TaskColor | null | undefined): string {
  if (color === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'taskColor');
  const next = color !== null ? normalizeTaskColor(color) ?? null : null;
  if (!next) {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  if (token) return replaceTokenValue(raw, token, next);
  return insertToken(raw, parsed, `🎨 ${next}`);
}

function setTaskIcon(raw: string, icon: string | null | undefined): string {
  if (icon === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = findToken(parsed, 'taskIcon');
  const next = icon !== null && isTaskIconId(icon) ? icon : null;
  if (!next) {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, token);
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  if (token) return replaceTokenValue(raw, token, next);
  return insertToken(raw, parsed, `🧩 ${next}`);
}

function setTaskType(raw: string, taskType: string | null | undefined): string {
  if (taskType === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const tokens = tokensOfKind(parsed, 'taskType');
  const next = taskType === null ? undefined : sanitizeTaskType(taskType);
  if (!next) return removeTokens(raw, parsed, tokens);
  if (!tokens.length) return insertToken(raw, parsed, `🏷️ ${next}`);
  const [first, ...rest] = tokens;
  const edits = [
    { start: first.valueStart, end: first.valueEnd, text: next },
    ...rest.map((token) => ({ ...tokenRemovalRange(parsed, token), text: '' })),
  ];
  return applyEdits(raw, edits);
}

function setBlockId(raw: string, blockId: string | null | undefined): string {
  if (blockId === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const token = parsed.blockId;
  if (blockId === null || blockId === '') {
    if (!token) return raw;
    const range = tokenRemovalRange(parsed, { ...token });
    return raw.slice(0, range.start) + raw.slice(range.end);
  }
  const clean = blockId.replace(/\s+/g, '-').replace(/[^A-Za-z0-9_-]/g, '');
  if (!clean) return raw;
  if (token) return raw.slice(0, token.valueStart) + clean + raw.slice(token.valueEnd);
  return `${raw.replace(/\s+$/, '')} ^${clean}`;
}

function setResult(raw: string, result: TaskResult | null | undefined): string {
  if (result === undefined) return raw;
  const parsed = parseTaskLine(raw);
  const spans = parsed.tags.filter((tag) => resultFromTagName(tag.name));
  // 已经是同一个结果时不重排标签，保持原行不变。
  if (spans.length === 1 && result && resultFromTagName(spans[0].name) === result) return raw;
  let next = raw;
  if (spans.length) {
    const edits = [...spans]
      .sort((a, b) => b.start - a.start)
      .map((tag) => {
        let start = tag.start;
        let end = tag.end;
        if (start > parsed.bodyStart && /[ \t]/.test(next[start - 1])) start--;
        else if (end < next.length && /[ \t]/.test(next[end])) end++;
        return { start, end, text: '' };
      });
    next = applyEdits(next, edits);
  }
  if (!result) return next;
  return insertToken(next, parseTaskLine(next), `#${resultTagName(result)}`);
}

function setTags(raw: string, tags: string[]): string {
  const parsed = parseTaskLine(raw);
  let result = raw;
  // 从后往前删，避免区间失效。
  // `#结果/…` 有自己的补丁口（patch.result），不属于普通 tags：
  // 改 tags 时既不能把它当普通标签删掉，也不能让它挡住插入点。
  const existing = [...parsed.tags]
    .filter((tag) => !resultFromTagName(tag.name))
    .sort((a, b) => b.start - a.start);
  for (const tag of existing) {
    let start = tag.start;
    let end = tag.end;
    if (start > parsed.bodyStart && /[ \t]/.test(result[start - 1])) start--;
    else if (end < result.length && /[ \t]/.test(result[end])) end++;
    result = result.slice(0, start) + result.slice(end);
  }
  const clean = tags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean);
  if (!clean.length) return result;
  const reparsed = parseTaskLine(result);
  const text = clean.map((tag) => `#${tag}`).join(' ');
  return insertToken(result, reparsed, text);
}

/**
 * 应用一个补丁：逐字段操作，每个字段只碰它对应的 token。
 * 未出现在补丁里的字段一律不动。
 */
export function applyTaskPatch(parsedOrRaw: ParsedTaskLine | string, patch: TaskLinePatch): string {
  let raw = typeof parsedOrRaw === 'string' ? parsedOrRaw : parsedOrRaw.raw;

  if (patch.status !== undefined) raw = setStatus(raw, patch.status);
  if (patch.title !== undefined) raw = updateTitle(raw, patch.title);
  raw = setDateField(raw, 'due', '📅', patch.dueDate);
  raw = setDateField(raw, 'scheduled', '⏳', patch.scheduledDate);
  raw = setDateField(raw, 'start', '🛫', patch.startDate);
  raw = setDateField(raw, 'done', '✅', patch.completedAt);
  raw = setCreatedAt(raw, patch.createdAt);
  raw = setEstimate(raw, patch.estimatedMinutes);
  raw = setQuadrant(raw, patch.quadrant);
  raw = setProject(raw, patch.projectId);
  raw = setPriority(raw, patch.priority);
  raw = setRecurrence(raw, patch.recurrence);
  raw = setDescription(raw, patch.description);
  raw = setLinkedNote(raw, patch.linkedNote);
  raw = setTaskColor(raw, patch.taskColor);
  raw = setTaskIcon(raw, patch.taskIcon);
  raw = setTaskType(raw, patch.taskType);
  raw = setResult(raw, patch.result);
  if (patch.tags !== undefined) raw = setTags(raw, patch.tags);
  raw = setBlockId(raw, patch.blockId);

  return raw;
}

/** 便捷函数：解析 → 改一个字段 → 序列化。 */
export function updateTaskLine(raw: string, patch: TaskLinePatch): string {
  return applyTaskPatch(parseTaskLine(raw), patch);
}

/** 判断一行是否是任务行。 */
export function isTaskLine(raw: string): boolean {
  return TASK_LINE_RE.test(raw);
}
