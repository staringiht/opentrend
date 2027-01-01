/**
 * 自然语言新建任务解析（0.8）。
 *
 * 纯函数：把一句自然语言拆成带位置区间的 token 与结构化字段，供居中新建任务
 * 弹框做实时高亮、chips 展示与结构化字段双向同步。
 *
 * 红线：钟点时间（如 `14:30`）只作为 time 字段 / 预览 chip 存在，绝不写入
 * 日期（`📅` / `⏳`）或估时（`⏱`）字段。
 */
import type { Quadrant } from './types';
import { addDays, isDateString, parseDate, todayLocal } from '../storage/date';
import { addWeeks, startOfIsoWeek } from './week';

export type CaptureTokenType = 'date' | 'time' | 'quad' | 'tag' | 'project' | 'estimate';

export interface CaptureToken {
  type: CaptureTokenType;
  /** 在原输入字符串里的起止位置（[start, end)）。 */
  start: number;
  end: number;
  /** 原文片段。 */
  raw: string;
  /** 语义值：日期 YYYY-MM-DD / 时间 HH:mm / 象限 Q1 / 标签或项目文本 / 估时分钟数字串。 */
  value: string;
  /** 估时 token 的分钟数。 */
  minutes?: number;
}

export interface NaturalCaptureFields {
  title: string;
  /** 计划日 `⏳`（只可能是 YYYY-MM-DD）。 */
  scheduledDate?: string;
  /** 截止日 `📅`（输入里带截止 / 到期标记时）。 */
  dueDate?: string;
  /** 钟点时间 `HH:mm`，仅预览 / 备注用。 */
  time?: string;
  quadrant?: Quadrant;
  /** 项目引用（原文 @ 后的文本，调用方再解析成 slug）。 */
  project?: string;
  tags: string[];
  /** 估时分钟数（来自 `30m` / `1h` / `1.5h` 等）。 */
  estimatedMinutes?: number;
  /** `14:30` 之后被剥离的原始 token（用于 chips 展示）。 */
  tokenTexts: CaptureToken[];
}

export interface NaturalCaptureResult {
  tokens: CaptureToken[];
  fields: NaturalCaptureFields;
}

export interface ParseNaturalCaptureOptions {
  /** 今天 YYYY-MM-DD；缺省本地今天。 */
  today?: string;
}

interface Candidate {
  type: CaptureTokenType;
  start: number;
  end: number;
  raw: string;
  value: string;
  minutes?: number;
}

const CN_WEEKDAY: Readonly<Record<string, number>> = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  六: 5,
  日: 6,
  天: 6,
};

const EN_WEEKDAY: Readonly<Record<string, number>> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
};

const DATE_PATTERN =
  /(?:the\s+day\s+after\s+tomorrow|day\s+after\s+tomorrow|(?:this|next)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:本周|本星期|下周|下星期)[一二三四五六日天]|today|tomorrow|yesterday|今天|今日|明天|后天|昨天|\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}日)/gi;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseDateCandidate(raw: string, today: string): string | undefined {
  const text = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return isDateString(text) ? text : undefined;
  }
  const md = /^(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (md) {
    const year = parseDate(today)?.year ?? new Date().getFullYear();
    const date = `${year}-${pad2(Number(md[1]))}-${pad2(Number(md[2]))}`;
    return isDateString(date) ? date : undefined;
  }
  const lower = text.toLowerCase().replace(/\s+/g, ' ');
  if (lower === 'today' || text === '今天' || text === '今日') return today;
  if (lower === 'tomorrow' || text === '明天') return addDays(today, 1);
  if (lower === 'yesterday' || text === '昨天') return addDays(today, -1);
  if (lower === 'the day after tomorrow' || lower === 'day after tomorrow' || text === '后天') {
    return addDays(today, 2);
  }
  const cnWeek = /^(本周|本星期|下周|下星期)([一二三四五六日天])$/.exec(text);
  if (cnWeek) {
    const offset = CN_WEEKDAY[cnWeek[2] ?? ''];
    if (offset === undefined) return undefined;
    const base = startOfIsoWeek(today);
    const week = cnWeek[1] === '下周' || cnWeek[1] === '下星期' ? addWeeks(base, 1) : base;
    return addDays(week, offset);
  }
  const enWeek = /^(this|next)\s+([a-z]+)$/.exec(lower);
  if (enWeek) {
    const offset = EN_WEEKDAY[enWeek[2] ?? ''];
    if (offset === undefined) return undefined;
    const base = startOfIsoWeek(today);
    const week = enWeek[1] === 'next' ? addWeeks(base, 1) : base;
    return addDays(week, offset);
  }
  return undefined;
}

function isBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  const previous = text[index - 1] ?? '';
  return /\s|[，,。；;（(【[]/.test(previous);
}

function isBoundaryAfter(text: string, end: number): boolean {
  if (end >= text.length) return true;
  const next = text[end] ?? '';
  return /\s|[，,。；;）)】\]]/.test(next);
}

/** 解析用正则的独立片段边界检查：时间 / 估时 / 象限 / 标签 / 项目都要求前后分隔。 */
function collectCandidates(text: string, today: string): Candidate[] {
  const candidates: Candidate[] = [];

  // 日期：支持中文相对日期、英文相对日期、M月D日、YYYY-MM-DD。
  DATE_PATTERN.lastIndex = 0;
  let found: RegExpExecArray | null;
  while ((found = DATE_PATTERN.exec(text)) !== null) {
    const raw = found[0];
    const start = found.index;
    const end = start + raw.length;
    const date = parseDateCandidate(raw, today);
    if (!date) continue;
    const before = text.slice(Math.max(0, start - 8), start);
    const after = text.slice(end, end + 8);
    const prefixMatch = /(?:截止|到期|due|by)\s*$/i.exec(before);
    const suffixMatch = /^\s*(?:截止|到期|due)/i.exec(after);
    const tokenStart = prefixMatch ? start - prefixMatch[0].length : start;
    const tokenEnd = suffixMatch ? end + suffixMatch[0].length : end;
    if (!isBoundaryBefore(text, tokenStart) || !isBoundaryAfter(text, tokenEnd)) continue;
    if (prefixMatch || suffixMatch) {
      // 截止标记本身单独作为一个 date token 的 raw 扩展，便于 chips 展示与移除。
      candidates.push({
        type: 'date',
        start: tokenStart,
        end: tokenEnd,
        raw: text.slice(tokenStart, tokenEnd),
        value: `due:${date}`,
      });
    } else {
      candidates.push({ type: 'date', start, end, raw, value: date });
    }
  }

  // 钟点时间：只认独立 HH:mm（00:00–23:59）。
  const timeRe = /(^|[\s，,。；;（(【[])((?:[01]?\d|2[0-3]):[0-5]\d)(?=$|[\s，,。；;）)】\]])/g;
  while ((found = timeRe.exec(text)) !== null) {
    const lead = found[1]?.length ?? 0;
    const raw = found[2] ?? '';
    const start = found.index + lead;
    const [hour = '0', minute = '00'] = raw.split(':');
    const value = `${hour.padStart(2, '0')}:${minute}`;
    candidates.push({ type: 'time', start, end: start + raw.length, raw, value });
  }

  // 象限：P1–P4 / Q1–Q4，兼容 Markdown 写回格式的可选前导 `#`（#Q1–#Q4 / #P1–#P4），前后需要分隔。
  const quadRe = /(^|[\s，,。；;（(【[])(#[PpQq][1-4]|[PpQq][1-4])(?=$|[\s，,。；;）)】\]])/g;
  while ((found = quadRe.exec(text)) !== null) {
    const lead = found[1]?.length ?? 0;
    const raw = found[2] ?? '';
    const start = found.index + lead;
    candidates.push({
      type: 'quad',
      start,
      end: start + raw.length,
      raw,
      value: `Q${raw.slice(-1)}`,
    });
  }

  // 估时：30m / 1h / 1.5h / 45 分钟 / 2 hours。
  const estimateRe =
    /(^|[\s，,。；;（(【[])(\d+(?:\.\d+)?)\s*(分钟|mins?|m|小时|hours?|hrs?|h)(?=$|[\s，,。；;）)】\]])/gi;
  while ((found = estimateRe.exec(text)) !== null) {
    const lead = found[1]?.length ?? 0;
    const sizeStart = found.index + lead;
    const raw = text.slice(sizeStart, found.index + found[0].length);
    const amount = Number(found[2]);
    const unit = (found[3] ?? '').toLowerCase();
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const minutes = Math.max(1, Math.round(unit.startsWith('h') || unit === '小时' ? amount * 60 : amount));
    candidates.push({
      type: 'estimate',
      start: sizeStart,
      end: found.index + found[0].length,
      raw,
      value: String(minutes),
      minutes,
    });
  }

  // 标签：#Tend / #项目/xxx（但不吞掉 @ 项目）。
  const tagRe = /(^|[\s，,。；;（(【[])#([^\s#，,。；;）)】\]]+)/g;
  while ((found = tagRe.exec(text)) !== null) {
    const lead = found[1]?.length ?? 0;
    const raw = `#${found[2] ?? ''}`;
    const start = found.index + lead;
    // `#Q1`–`#Q4` / `#P1`–`#P4` 已被象限识别，不让普通标签抢走。
    if (/^#[QqPp][1-4]$/.test(raw)) continue;
    candidates.push({
      type: 'tag',
      start,
      end: start + raw.length,
      raw,
      value: found[2] ?? '',
    });
  }

  // 项目：@司库产品 / @Tend。
  const projectRe = /(^|[\s，,。；;（(【[])(@([^\s@，,。；;）)】\]]+))/g;
  while ((found = projectRe.exec(text)) !== null) {
    const lead = found[1]?.length ?? 0;
    const raw = found[2] ?? '';
    const start = found.index + lead;
    candidates.push({
      type: 'project',
      start,
      end: start + raw.length,
      raw,
      value: found[3] ?? '',
    });
  }

  return candidates;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && a.end > b.start;
}

/** 解析一句自然语言：返回高亮 token 与已去 token 的标题。 */
export function parseNaturalCapture(
  input: string,
  options: ParseNaturalCaptureOptions = {},
): NaturalCaptureResult {
  const text = input ?? '';
  const today = options.today && isDateString(options.today) ? options.today : todayLocal();
  const candidates = collectCandidates(text, today);
  // 先按起点排序；起点相同优先更长的片段，避免时间/估时被短 token 切开。
  candidates.sort((a, b) => a.start - b.start || b.end - b.start);
  const tokens: CaptureToken[] = [];
  for (const candidate of candidates) {
    if (tokens.some((token) => overlaps(token, candidate))) continue;
    tokens.push({
      type: candidate.type,
      start: candidate.start,
      end: candidate.end,
      raw: candidate.raw,
      value: candidate.value,
      minutes: candidate.minutes,
    });
  }
  tokens.sort((a, b) => a.start - b.start);

  // 标题 = 去掉所有 token 后的剩余文字（保留 token 间隙，折叠空白）。
  let title = '';
  let cursor = 0;
  for (const token of tokens) {
    if (token.start > cursor) title += text.slice(cursor, token.start);
    cursor = Math.max(cursor, token.end);
  }
  if (cursor < text.length) title += text.slice(cursor);
  title = title.replace(/\s+/g, ' ').trim();

  const fields: NaturalCaptureFields = { title, tags: [], tokenTexts: tokens };
  for (const token of tokens) {
    if (token.type === 'date') {
      const due = token.value.startsWith('due:');
      const date = due ? token.value.slice(4) : token.value;
      if (!isDateString(date)) continue;
      if (due) fields.dueDate = date;
      else fields.scheduledDate = date;
    } else if (token.type === 'time') {
      fields.time = token.value;
    } else if (token.type === 'quad') {
      fields.quadrant = token.value as Quadrant;
    } else if (token.type === 'tag') {
      if (!fields.tags.includes(token.value)) fields.tags.push(token.value);
    } else if (token.type === 'project') {
      if (!fields.project) fields.project = token.value;
    } else if (token.type === 'estimate') {
      if (fields.estimatedMinutes === undefined) fields.estimatedMinutes = token.minutes;
    }
  }
  return { tokens, fields };
}

/** 把分钟格式化成估时 token 文本（15m / 1h / 1.5h）。 */
export function formatCaptureDuration(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return '';
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const hours = minutes / 60;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
  }
  return `${minutes}m`;
}

/** 日期 token 文本：今天 / 明天 / 后天 / 下周一 等快捷词，否则 YYYY-MM-DD。 */
export function formatCaptureDate(date: string | undefined, today: string): string {
  if (!date) return '';
  if (date === today) return '今天';
  if (date === addDays(today, 1)) return '明天';
  if (date === addDays(today, 2)) return '后天';
  const nextMonday = addDays(addWeeks(startOfIsoWeek(today), 1), 0);
  if (date === nextMonday) return '下周一';
  return date;
}

/** 从自然语言里移除某个 token（chip 的 × 用）。 */
export function removeCaptureToken(input: string, token: CaptureToken): string {
  const next = `${input.slice(0, token.start)}${input.slice(token.end)}`;
  return next.replace(/\s+/g, ' ').trim();
}

/** 去掉标题后的剩余 token 文本（标题 chip 移除时保留 token）。 */
export function captureTokensOnly(input: string, result: NaturalCaptureResult): string {
  const tokens = result.tokens.map((token) => token.raw).join(' ');
  if (tokens) return tokens;
  return input.trim();
}

export interface ComposeCaptureFields {
  title: string;
  scheduledDate?: string;
  dueDate?: string;
  time?: string;
  quadrant?: Quadrant;
  project?: string;
  tags: readonly string[];
  estimatedMinutes?: number;
}

/** 将结构化字段反向拼成自然语言文本（双向同步用）。 */
export function composeNaturalCapture(
  fields: ComposeCaptureFields,
  options: { today?: string } = {},
): string {
  const today = options.today && isDateString(options.today) ? options.today : todayLocal();
  const parts: string[] = [];
  if (fields.title.trim()) parts.push(fields.title.trim());
  if (fields.scheduledDate && isDateString(fields.scheduledDate)) {
    parts.push(formatCaptureDate(fields.scheduledDate, today));
  }
  if (fields.dueDate && isDateString(fields.dueDate)) {
    parts.push(`${formatCaptureDate(fields.dueDate, today)}截止`);
  }
  if (fields.time) parts.push(fields.time);
  if (fields.quadrant) parts.push(fields.quadrant);
  if (fields.project) parts.push(`@${fields.project}`);
  for (const tag of fields.tags) {
    if (tag.trim()) parts.push(`#${tag.trim()}`);
  }
  const duration = formatCaptureDuration(fields.estimatedMinutes);
  if (duration) parts.push(duration);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** 从文本中移除某类 token（结构化字段清空时同步自然语言）。 */
export function removeCaptureTokenOfType(input: string, type: CaptureTokenType): string {
  const result = parseNaturalCapture(input);
  const matches = result.tokens.filter((token) => token.type === type);
  let next = input;
  for (const token of [...matches].sort((a, b) => b.start - a.start)) {
    next = next.slice(0, token.start) + next.slice(token.end);
  }
  return next.replace(/\s+/g, ' ').trim();
}

/** 给实时高亮镜像生成的片段列表（文本 / token 交替）。 */
export interface CaptureHighlightSegment {
  type: 'text' | CaptureTokenType;
  text: string;
}

export function highlightCaptureSegments(
  input: string,
  result: NaturalCaptureResult,
): CaptureHighlightSegment[] {
  const segments: CaptureHighlightSegment[] = [];
  let cursor = 0;
  for (const token of result.tokens) {
    if (token.start > cursor) {
      segments.push({ type: 'text', text: input.slice(cursor, token.start) });
    }
    segments.push({ type: token.type, text: input.slice(token.start, token.end) });
    cursor = token.end;
  }
  if (cursor < input.length) segments.push({ type: 'text', text: input.slice(cursor) });
  return segments;
}
