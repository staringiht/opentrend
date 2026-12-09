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
 *   every day when done / every week on Tuesday when done
 *
 * 约定：
 * - 日期均按 `YYYY-MM-DD` 做 UTC 日历日算术，不含时间与时区。
 * - 月规则遇到不存在的日（如 2 月 31 日）时落到当月最后一天。
 * - `nextOccurrence(…, after)` 默认严格晚于 after；inclusive=true 时允许等于。
 */
import { addDays, daysInMonth, formatDate, parseDate, weekdayOf } from './date';
import { parseTaskLine, updateTaskLine } from './taskLine';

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
  /** 是否带 Tasks 的 `when done`：下一次从完成日算，而不是从计划日补齐。 */
  whenDone: boolean;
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

interface CleanedExpression {
  /** 去掉 `when done` 后的频率部分。 */
  source: string;
  /** 原表达式是否带 Tasks 的 `when done` 后缀。 */
  whenDone: boolean;
}

function splitWhenDone(expression: string): CleanedExpression {
  const cleaned = expression
    .trim()
    .replace(/^🔁\uFE0F?\s*/, '')
    .replace(/\s+/g, ' ')
    .replace(/[。；;]+$/, '')
    .trim();
  const match = /\s+when\s+done$/i.exec(cleaned);
  if (!match) return { source: cleaned, whenDone: false };
  return { source: cleaned.slice(0, match.index).trim(), whenDone: true };
}

/**
 * 把用户可选的「按完成日计算」落成 Tasks 兼容的 `when done` 后缀。
 * 不发明私有 token；不开时原样返回频率部分。
 */
export function applyWhenDone(expression: string, whenDone: boolean): string {
  const { source } = splitWhenDone(expression);
  return whenDone ? `${source} when done` : source;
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
  const cleaned = splitWhenDone(expression);
  const source = cleaned.source;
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

  const spec: RecurrenceSpec = {
    expression: source,
    unit,
    interval,
    whenDone: cleaned.whenDone,
  };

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
  /** 规则开始日 `YYYY-MM-DD`，when done 首次生成时用作下限。 */
  startDate?: string;
  /** 规则结束日 `YYYY-MM-DD`（含）；生成与跳过都不得越过它。 */
  endDate?: string;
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

function instanceBlockPrefix(ruleId: string): string {
  return `^${instanceBlockId(ruleId, '')}`;
}

function instanceLineMatches(
  line: string,
  ruleId: string,
  expression?: string,
  title?: string,
): boolean {
  if (!line.includes(instanceBlockPrefix(ruleId))) return false;
  // 块引用片段会丢掉中文，同一目录下的中文规则可能撞前缀；表达式与标题是
  // 实例行自带的第二重证据，避免把别的规则当成自己的实例。
  if (expression && !line.includes(`🔁 ${expression.trim()}`)) return false;
  if (title && !line.includes(title.trim())) return false;
  return true;
}

/** 是否已有该规则的未完成实例行。 */
export function hasOpenInstance(
  lines: readonly string[],
  ruleId: string,
  expression?: string,
  title?: string,
): boolean {
  return lines.some(
    (line) =>
      /^\s*[-*+]\s+\[ \]/.test(line) &&
      instanceLineMatches(line, ruleId, expression, title),
  );
}

/** 该规则实例行里最近一次完成日（取 `✅ YYYY-MM-DD`）；没有完成过返回 null。 */
export function latestCompletionDate(
  lines: readonly string[],
  ruleId: string,
  expression?: string,
  title?: string,
): string | null {
  let latest: string | null = null;
  for (const line of lines) {
    if (!/^\s*[-*+]\s+\[[xX]\]/.test(line)) continue;
    if (!instanceLineMatches(line, ruleId, expression, title)) continue;
    const match = /✅\s*(\d{4}-\d{2}-\d{2})/.exec(line);
    if (!match || !parseDate(match[1])) continue;
    if (!latest || match[1] > latest) latest = match[1];
  }
  return latest;
}

/** 从文件内容里去掉该规则某一天的未完成实例行；已完成实例与其他行原样保留。 */
export function removeOpenInstanceLine(
  content: string,
  ruleId: string,
  date: string,
  expression?: string,
  title?: string,
): { content: string; removed: boolean } {
  const lines = content.split(/\r?\n/);
  const blockId = instanceBlockId(ruleId, date);
  const index = lines.findIndex(
    (line) =>
      /^\s*[-*+]\s+\[ \]/.test(line) &&
      line.includes(`^${blockId}`) &&
      instanceLineMatches(line, ruleId, expression, title),
  );
  if (index < 0) return { content, removed: false };
  lines.splice(index, 1);
  return { content: lines.join('\n'), removed: true };
}

/**
 * 把该规则未完成实例行上的 `🔁` 改成新表达式。已完成实例与其他行原样保留。
 * 只替换循环标记，不改日期、标题或完成状态。
 */
export function syncOpenInstanceExpression(
  content: string,
  ruleId: string,
  fromExpression: string,
  toExpression: string,
  title?: string,
): { content: string; updated: number } {
  const from = fromExpression.trim();
  const to = toExpression.trim();
  if (!from || from === to) return { content, updated: 0 };
  const lines = content.split(/\r?\n/);
  let updated = 0;
  const next = lines.map((line) => {
    if (!/^\s*[-*+]\s+\[ \]/.test(line)) return line;
    if (!line.includes(instanceBlockPrefix(ruleId))) return line;
    if (title && !line.includes(title.trim())) return line;
    const current = parseTaskLine(line).fields.recurrence?.trim();
    if (current !== from) return line;
    const patched = updateTaskLine(line, { recurrence: to });
    if (patched !== line) updated += 1;
    return patched;
  });
  return { content: next.join('\n'), updated };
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
export function hasInstance(
  lines: readonly string[],
  ruleId: string,
  date: string,
  expression?: string,
  title?: string,
): boolean {
  const blockId = instanceBlockId(ruleId, date);
  return lines.some(
    (line) =>
      (line.includes(`^${blockId}`) || line.includes(`^${blockId} `)) &&
      instanceLineMatches(line, ruleId, expression, title),
  );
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
  const endDate =
    template.endDate && parseDate(template.endDate) ? template.endDate : undefined;

  if (spec.whenDone) {
    return planWhenDone(template, existingLines, from, today, endDate);
  }

  if (from > today) return empty;
  // 结束日当天允许生成；只把截止日截到 endDate，不影响没有结束日的旧行为。
  const through = endDate && endDate < today ? endDate : today;
  if (from > through) return empty;
  const occurrences = occurrencesBetween(spec, from, through, max).filter(
    (date) => !hasInstance(existingLines, template.id, date, template.expression, template.title),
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

/**
 * `when done` 规则：最多一条未完成实例。
 *
 * - 已有未完成实例：不再为错过的过去日期补一串；
 * - 没有未完成实例但有完成记录：最近完成日 + 间隔，只生成一条；
 * - 从未完成过：一条，日期取「开始日 / 当前锚点」与今天中较晚的那个。
 *
 * 计算间隔时用完成日重新解析表达式，让 `every week` 这类默认星期的规则
 * 从完成那天起算（周三完成 → 下周三），显式 `on Tuesday` 仍按 Tuesday。
 */
function planWhenDone(
  template: RecurrenceTemplate,
  existingLines: readonly string[],
  from: string,
  today: string,
  endDate: string | undefined,
): RecurrencePlan {
  const empty: RecurrencePlan = { appendLines: [], occurrences: [], nextDue: from };
  if (hasOpenInstance(existingLines, template.id, template.expression, template.title)) {
    return empty;
  }

  const completed = latestCompletionDate(
    existingLines,
    template.id,
    template.expression,
    template.title,
  );
  let candidate: string | null;
  if (completed) {
    const completionSpec = parseRecurrenceExpression(template.expression, completed);
    if (!completionSpec) return empty;
    candidate = nextOccurrence(completionSpec, completed, false);
    // 跳过本次会把 nextDue 推过被跳过的日期；完成日算出的候选不能倒回到那里。
    if (candidate && from > candidate) candidate = from;
  } else {
    candidate = from > today ? from : today;
  }
  if (!candidate || !parseDate(candidate)) return empty;
  if (endDate && candidate > endDate) {
    // 不写实例，但把「下一次已越过结束日」记回 nextDue，详情才能显示已结束。
    return { appendLines: [], occurrences: [], nextDue: candidate };
  }
  if (hasInstance(existingLines, template.id, candidate, template.expression, template.title)) {
    return empty;
  }
  if (hasOpenInstance(existingLines, template.id, template.expression, template.title)) {
    return empty;
  }
  return {
    appendLines: [renderInstanceLine(template, candidate)],
    occurrences: [candidate],
    nextDue: candidate,
    lastGenerated: candidate,
  };
}

/** 解析规则后返回人类可读的下一次日期；解析失败返回 null。 */
export function previewNextOccurrence(expression: string, anchor: string): string | null {
  const spec = parseRecurrenceExpression(expression, anchor);
  if (!spec) return null;
  return nextOccurrence(spec, anchor, true);
}
