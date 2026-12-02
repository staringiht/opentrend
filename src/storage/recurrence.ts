/**
 * 循环规则：解析、下一次、实例行生成（纯函数，不依赖 obsidian）。
 *
 * 支持（大小写不敏感）：
 *   every day
 *   every 2 days
 *   every week
 *   every week on Mon,Wed
 *   every 2 weeks on Monday and Thursday
 *   every month
 *   every month on 15 / on the 15th / on the last day
 *   every 3 months
 *   every quarter
 *   every year / every year on 11-20 / every year on November 20
 *
 * 约定：
 * - 日期均按 `YYYY-MM-DD` 做 UTC 日历日算术，不含时间与时区。
 * - 月规则遇到不存在的日（如 2 月 31 日）时落到当月最后一天。
 * - `nextOccurrence(…, after)` 默认严格晚于 after；inclusive=true 时允许等于。
 */
import { addDays, daysInMonth, formatDate, parseDate, weekdayOf } from './date';

export type RecurrenceUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface RecurrenceSpec {
  /** 原始表达式。 */
  expression: string;
  unit: RecurrenceUnit;
  /** 间隔，默认 1。 */
  interval: number;
  /** 每周几：0=周日 … 6=周六；unit=week 时使用。 */
  weekdays?: number[];
  /** 每月几号；unit=month/quarter 时使用；'last' 表示最后一天。 */
  monthDay?: number | 'last';
  /** 每年几月；unit=year 时使用。 */
  month?: number;
  /** 每年几号；unit=year 时使用。 */
  day?: number;
}

export interface RecurrenceAnchor {
  /** 锚点日期 `YYYY-MM-DD`，决定间隔的起点与默认月/日。 */
  startDate: string;
}

const WEEKDAY_NAMES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function cleanExpression(expression: string): string {
  return expression
    .trim()
    .replace(/^🔁\uFE0F?\s*/, '')
    .replace(/\s+/g, ' ')
    .replace(/[。；;]+$/, '');
}

function parseOrdinal(token: string): number | null {
  const match = /^(\d{1,2})(?:st|nd|rd|th)?$/i.exec(token);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseWeekdays(segment: string): number[] | undefined {
  const names = segment
    .replace(/^on\s+/i, '')
    .split(/[,，、/]|\band\b|\s+/i)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const days: number[] = [];
  for (const name of names) {
    const key = name.replace(/[.。]/g, '');
    const value = WEEKDAY_NAMES[key];
    if (value === undefined) return undefined;
    if (!days.includes(value)) days.push(value);
  }
  if (!days.length) return undefined;
  days.sort((a, b) => a - b);
  return days;
}

/**
 * 解析规则表达式。无法识别时返回 null（调用方应保留原行，不生成实例）。
 */
export function parseRecurrenceExpression(
  expression: string,
  anchor: RecurrenceAnchor | string,
): RecurrenceSpec | null {
  const source = cleanExpression(expression);
  if (!source) return null;
  const anchorDate = typeof anchor === 'string' ? anchor : anchor.startDate;
  const anchorParts = parseDate(anchorDate);
  if (!anchorParts) return null;

  const match = /^every\s+(.+)$/i.exec(source);
  const body = match ? match[1] : source;
  if (!body) return null;

  let rest = body.trim();
  let interval = 1;
  const countMatch = /^(\d+)\s+/i.exec(rest);
  if (countMatch) {
    interval = Math.max(1, Number(countMatch[1]));
    rest = rest.slice(countMatch[0].length);
  }

  const wordMatch = /^([a-z]+)/i.exec(rest);
  if (!wordMatch) return null;
  const word = wordMatch[1].toLowerCase();
  rest = rest.slice(word.length).trim();

  let unit: RecurrenceUnit;
  if (word === 'day' || word === 'days' || word === 'daily') unit = 'day';
  else if (word === 'week' || word === 'weeks' || word === 'weekly') unit = 'week';
  else if (word === 'month' || word === 'months' || word === 'monthly') unit = 'month';
  else if (word === 'quarter' || word === 'quarters' || word === 'quarterly') unit = 'quarter';
  else if (word === 'year' || word === 'years' || word === 'yearly' || word === 'annually') unit = 'year';
  else return null;

  const spec: RecurrenceSpec = { expression: source, unit, interval };

  if (unit === 'week') {
    const weekdays = rest ? parseWeekdays(rest) : undefined;
    spec.weekdays = weekdays ?? [weekdayOf(anchorDate)];
  }

  if (unit === 'month' || unit === 'quarter') {
    if (rest) {
      const dayMatch = /^on\s+(?:the\s+)?(.+)$/i.exec(rest);
      const dayText = dayMatch ? dayMatch[1].trim().toLowerCase() : rest;
      if (dayText === 'last' || dayText === 'last day' || dayText === 'the last day') {
        spec.monthDay = 'last';
      } else {
        const day = parseOrdinal(dayText);
        if (day === null || day < 1 || day > 31) return null;
        spec.monthDay = day;
      }
    } else {
      spec.monthDay = anchorParts.day;
    }
  }

  if (unit === 'year') {
    if (rest) {
      const onMatch = /^on\s+(.+)$/i.exec(rest);
      const dateText = (onMatch ? onMatch[1] : rest).trim();
      const iso = /^(\d{1,2})-(\d{1,2})$/.exec(dateText);
      if (iso) {
        spec.month = Number(iso[1]);
        spec.day = Number(iso[2]);
      } else {
        const monthDay = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(dateText);
        if (!monthDay || MONTH_NAMES[monthDay[1].toLowerCase()] === undefined) return null;
        spec.month = MONTH_NAMES[monthDay[1].toLowerCase()];
        spec.day = Number(monthDay[2]);
      }
      if (!spec.month || spec.month < 1 || spec.month > 12) return null;
      if (!spec.day || spec.day < 1 || spec.day > 31) return null;
    } else {
      spec.month = anchorParts.month;
      spec.day = anchorParts.day;
    }
  }

  return spec;
}

function dateOnly(value: string): string {
  return value;
}

function monthsPerStep(spec: RecurrenceSpec): number {
  if (spec.unit === 'quarter') return 3 * spec.interval;
  return spec.interval;
}

function resolveMonthDay(spec: RecurrenceSpec, year: number, month: number): number {
  if (spec.monthDay === 'last') return daysInMonth(year, month);
  if (spec.monthDay === undefined) return 1;
  return Math.min(spec.monthDay, daysInMonth(year, month));
}

function nextMonthly(spec: RecurrenceSpec, after: string, inclusive: boolean): string | null {
  const parts = parseDate(after);
  if (!parts) return null;
  const step = monthsPerStep(spec);
  let year = parts.year;
  let month = parts.month;

  for (let i = 0; i < 2400; i++) {
    const day = resolveMonthDay(spec, year, month);
    const candidate = formatDate(year, month, day);
    if (candidate > after || (inclusive && candidate === after)) return candidate;
    const nextIndex = month - 1 + step;
    year += Math.floor(nextIndex / 12);
    month = ((nextIndex % 12) + 12) % 12 + 1;
  }
  return null;
}

function nextWeekly(spec: RecurrenceSpec, after: string, inclusive: boolean): string | null {
  const weekdays = spec.weekdays && spec.weekdays.length ? spec.weekdays : [weekdayOf(after)];
  const startParts = parseDate(after);
  if (!startParts) return null;
  // 以「after 所在周的周日」为基准，按 interval 周对齐
  const base = addDays(after, -weekdayOf(after));
  for (let week = 0; week < 5200; week++) {
    const weekStart = addDays(base, week * 7 * spec.interval);
    const ordered = [...weekdays].sort((a, b) => a - b);
    for (const weekday of ordered) {
      const offset = weekday;
      const candidate = addDays(weekStart, offset);
      if (inclusive ? candidate >= after : candidate > after) return candidate;
    }
  }
  return null;
}

function nextYearly(spec: RecurrenceSpec, after: string, inclusive: boolean): string | null {
  const startParts = parseDate(after);
  if (!startParts) return null;
  const month = spec.month ?? startParts.month;
  const day = Math.min(spec.day ?? startParts.day, daysInMonth(startParts.year, month));
  let year = startParts.year;
  for (let i = 0; i < 400; i++) {
    const candidate = formatDate(year, month, Math.min(day, daysInMonth(year, month)));
    if (candidate > after || (inclusive && candidate === after)) return candidate;
    year += Math.max(1, spec.interval);
  }
  return null;
}

function daysPerStep(spec: RecurrenceSpec): number {
  return spec.interval;
}

/**
 * 计算下一次触发日。
 * @param after 基准日期（不含）；inclusive=true 时允许返回 after 本身。
 */
export function nextOccurrence(
  spec: RecurrenceSpec,
  after: string,
  inclusive = false,
): string | null {
  const base = dateOnly(after);
  if (!parseDate(base)) return null;
  switch (spec.unit) {
    case 'day': {
      const step = daysPerStep(spec);
      if (!inclusive) return addDays(base, step);
      return base;
    }
    case 'week':
      return nextWeekly(spec, base, inclusive);
    case 'month':
    case 'quarter':
      return nextMonthly(spec, base, inclusive);
    case 'year':
      return nextYearly(spec, base, inclusive);
    default:
      return null;
  }
}

/**
 * 列出 [from, to] 闭区间内的所有触发日；最多 max 条，防止历史规则一次生成上万条。
 */
export function occurrencesBetween(
  spec: RecurrenceSpec,
  from: string,
  to: string,
  max = 366,
): string[] {
  const result: string[] = [];
  if (!parseDate(from) || !parseDate(to) || from > to) return result;
  let cursor = nextOccurrence(spec, from, true);
  while (cursor && cursor <= to && result.length < max) {
    result.push(cursor);
    cursor = nextOccurrence(spec, cursor, false);
  }
  return result;
}

/** 规则对应的目标文件默认路径（相对 Tend 根目录）。 */
export const DEFAULT_INSTANCE_FILE = '循环/实例.md';

/** 实例行生成所需的字段（与规则 md 的 frontmatter 对应）。 */
export interface RecurrenceTemplate {
  /** 规则 id，用于生成稳定的块引用。 */
  id: string;
  title: string;
  projectId?: string;
  quadrant?: string;
  estimatedMinutes?: number;
  /** 完整表达式（写进实例行的 🔁 与块引用锚点）。 */
  expression: string;
}

function safeBlockFragment(value: string): string {
  return value
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** 实例任务的稳定块引用：同一规则同一天永远相同。 */
export function instanceBlockId(ruleId: string, date: string): string {
  const stamp = date.replace(/-/g, '');
  return `tend-${safeBlockFragment(ruleId) || 'rule'}-${stamp}`;
}

/** 生成一条实例任务行（带 🔁，便于 Tasks 识别；带块引用，便于幂等检测）。 */
export function renderInstanceLine(template: RecurrenceTemplate, date: string): string {
  const parts: string[] = [];
  const title = template.title.replace(/\s+/g, ' ').trim();
  if (title) parts.push(title);
  if (template.estimatedMinutes !== undefined && template.estimatedMinutes > 0) {
    parts.push(`⏱ ${template.estimatedMinutes}m`);
  }
  if (template.quadrant && /^Q[1-4]$/.test(template.quadrant)) parts.push(`#${template.quadrant}`);
  if (template.projectId) parts.push(`#项目/${template.projectId.replace(/\s+/g, '-')}`);
  parts.push(`📅 ${date}`);
  parts.push(`⏳ ${date}`);
  parts.push(`🔁 ${template.expression}`);
  parts.push(`^${instanceBlockId(template.id, date)}`);
  return `- [ ] ${parts.join(' ')}`;
}

/** 从已有实例行里判断某规则某天是否已生成。 */
export function hasInstance(lines: readonly string[], ruleId: string, date: string): boolean {
  const blockId = instanceBlockId(ruleId, date);
  return lines.some((line) => line.includes(`^${blockId}`) || line.includes(`^${blockId} `));
}

/** 生成计划：要追加的行、覆盖的触发日、新的 nextDue。 */
export interface RecurrencePlan {
  /** 需要追加到目标文件末尾的行（已按日期排序）。 */
  appendLines: string[];
  /** 本次覆盖的触发日。 */
  occurrences: string[];
  /** 生成后应写回规则 frontmatter 的 nextDue。 */
  nextDue: string;
  /** 生成后应写回规则 frontmatter 的 lastGenerated。 */
  lastGenerated?: string;
}

/**
 * 计算实例生成计划（幂等：同规则同日期不会重复生成）。
 *
 * @param template 规则字段
 * @param existingLines 目标文件当前的所有行
 * @param from 本次生成起点（通常是规则 frontmatter 的 nextDue）
 * @param today 截止日（含），一般是本地「今天」
 * @param max 单次最多生成条数
 */
export function planRecurrenceInstances(
  template: RecurrenceTemplate,
  existingLines: readonly string[],
  from: string,
  today: string,
  max = 366,
): RecurrencePlan {
  const empty: RecurrencePlan = { appendLines: [], occurrences: [], nextDue: from };
  const spec = parseRecurrenceExpression(template.expression, from);
  if (!spec) return empty;
  if (!parseDate(from) || !parseDate(today)) return empty;
  if (from > today) return empty;
  const occurrences = occurrencesBetween(spec, from, today, max).filter(
    (date) => !hasInstance(existingLines, template.id, date),
  );
  if (!occurrences.length) {
    return { appendLines: [], occurrences: [], nextDue: from };
  }
  const appendLines = occurrences.map((date) => renderInstanceLine(template, date));
  const last = occurrences[occurrences.length - 1];
  const next = nextOccurrence(spec, last, false);
  return {
    appendLines,
    occurrences,
    nextDue: next ?? last,
    lastGenerated: last,
  };
}

/** 解析规则后返回人类可读的下一次日期；解析失败返回 null。 */
export function previewNextOccurrence(expression: string, anchor: string): string | null {
  const spec = parseRecurrenceExpression(expression, anchor);
  if (!spec) return null;
  return nextOccurrence(spec, anchor, true);
}
