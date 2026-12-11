/**
 * 自然语言日期（0.6.8）：本地规则解析，不联网、不引入 AI。
 *
 * 只识别产品说明里列出的那一小撮中文说法，写回仍是标准 `YYYY-MM-DD`：
 * - 今天 / 今日、明天、后天、昨天；
 * - 本周一 … 本周日、下周一 … 下周日（ISO 周，周一起、周日止）；
 * - `N天后` / `N 天后`（1–366，中文一到十）。
 *
 * 所有日期都相对调用方注入的「今天」计算；视图传用户本地日历日，
 * 测试固定 `today`，绝不在解析里写死 `new Date()`。
 *
 * 快速添加的日期片段还必须满足「独立片段」：位于输入起止、空白两侧，
 * 或紧贴整段输入的开头 / 结尾；被「的」夹住的词一律不当日期。
 */
import { addDays, isDateString, todayLocal } from '../storage/date';
import { t } from '../i18n';
import { addWeeks, startOfIsoWeek } from './week';

/** 解析单个完整日期说法的结果。 */
export type NaturalDateResult =
  | { ok: true; date: string }
  | { ok: false; message: string };

/** 完整输入框（编辑任务 / 安排收件箱）的解析结果。 */
export interface NaturalDateInputResult {
  ok: boolean;
  date?: string;
  /** 输入里是否明确写了「截止 / 到期」。 */
  dueMarker?: boolean;
  message?: string;
}

/** 快速添加里抽出的日期。 */
export interface QuickDateExtraction {
  ok: boolean;
  /** 去掉日期片段后的标题文本（成功时）。 */
  text?: string;
  scheduledDate?: string;
  dueDate?: string;
  message?: string;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  六: 5,
  日: 6,
  天: 6,
};

const CN_NUMBER: Readonly<Record<string, number>> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  两: 2,
};

const DUE_MARKERS = ['截止', '到期'] as const;

function baseToday(today?: string): string {
  return today && isDateString(today) ? today : todayLocal();
}

function unknownPhrase(phrase: string, suffix = ''): NaturalDateResult {
  return {
    ok: false,
    message: t('natural.unknown', { phrase, suffix }),
  };
}

/**
 * 解析一个**完整**的日期说法（不能夹在标题中间）。
 *
 * 这是三个入口共享的语法表；新增说法必须同时补测试。
 */
export function parseNaturalDatePhrase(
  phrase: string,
  today?: string,
): NaturalDateResult {
  const base = baseToday(today);
  const display = (phrase ?? '').trim();
  // 中文说法内部允许空格（例如「3 天后」）；比较时统一去掉。
  const value = display.replace(/\s+/g, '');
  if (!value) {
    return { ok: false, message: t('natural.empty') };
  }

  if (value === '今天' || value === '今日') return { ok: true, date: base };
  if (value === '明天') return { ok: true, date: addDays(base, 1) };
  if (value === '后天') return { ok: true, date: addDays(base, 2) };
  if (value === '昨天') return { ok: true, date: addDays(base, -1) };

  const week = /^(本周|本星期|下周|下星期)([一二三四五六日天])$/.exec(value);
  if (week) {
    const offset = WEEKDAY_INDEX[week[2] ?? ''];
    if (offset === undefined) return unknownPhrase(display);
    const start = startOfIsoWeek(base);
    const weekStart = week[1] === '下周' || week[1] === '下星期' ? addWeeks(start, 1) : start;
    return { ok: true, date: addDays(weekStart, offset) };
  }

  if (/^下下(?:周|星期)[一二三四五六日天]$/.test(value)) {
    return {
      ok: false,
      message: t('natural.unknownWeek', { phrase: display }),
    };
  }

  const days = /^(\d{1,4}|[一二三四五六七八九十两]{1,2})天后$/.exec(value);
  if (days) {
    const raw = days[1] ?? '';
    let amount: number | undefined;
    if (/^\d+$/.test(raw)) {
      amount = Number(raw);
      if (!Number.isInteger(amount) || amount < 1 || amount > 366) {
        return {
          ok: false,
          message: t('natural.outOfRange', { phrase: display }),
        };
      }
    } else {
      amount = CN_NUMBER[raw];
      if (amount === undefined) {
        return {
          ok: false,
          message: t('natural.chineseNumber', { phrase: display }),
        };
      }
    }
    return { ok: true, date: addDays(base, amount) };
  }

  if (value === '大后天') {
    return {
      ok: false,
      message: t('natural.bigAfter', { phrase: display }),
    };
  }
  if (value === '下下周') {
    return {
      ok: false,
      message: t('natural.unknownWeek', { phrase: display }),
    };
  }

  return unknownPhrase(display);
}

/**
 * 解析编辑任务 / 安排收件箱里的整个日期框。
 *
 * - `YYYY-MM-DD` 原样合法；
 * - 自然语言与快速添加共用 `parseNaturalDatePhrase`；
 * - 「截止 / 到期」会作为标记返回，由调用方决定是否接受（收件箱不接受）。
 */
export function parseNaturalDateInput(
  value: string,
  today?: string,
): NaturalDateInputResult {
  const raw = (value ?? '').trim();
  if (!raw) return { ok: false, message: t('natural.emptyShort') };
  const isYmd = isDateString(raw);
  if (isYmd) return { ok: true, date: raw, dueMarker: false };
  // 形如日期但日历上不存在的值仍按「格式错误」提示，保持原有文案。
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { ok: false, message: t('natural.badFormat') };
  }

  let body: string = raw;
  let dueMarker = false;

  const prefix = /^(截止|到期)\s*/.exec(body);
  if (prefix) {
    dueMarker = true;
    body = body.slice(prefix[0].length).trim();
  }
  const suffix = /\s*(截止|到期)$/.exec(body);
  if (suffix) {
    dueMarker = true;
    body = body.slice(0, suffix.index).trim();
  }
  if (!body) {
    return { ok: false, message: t('natural.duePrefix') };
  }

  const parsed = parseNaturalDatePhrase(body, today);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  return { ok: true, date: parsed.date, dueMarker };
}

/** 日期 token：按最长 / 最具体的说法优先匹配。 */
const DATE_TOKEN =
  '下下(?:周|星期)[一二三四五六日天]|' +
  '(?:本周|本星期|下周|下星期)[一二三四五六日天]|' +
  '(?:\\d{1,4}|[一二三四五六七八九十两]{1,2})\\s*天后|' +
  '今天|今日|明天|后天|昨天';

/** 未落到完整说法的词：只用于失败提示，绝不用来猜日期。 */
const INCOMPLETE_TOKEN =
  '下下(?:周|星期)[一二三四五六日天]?|' +
  '大后天|' +
  '(?:本周|下周|本星期|下星期)|' +
  '(?:周|星期)[一二三四五六日天]|' +
  '(?:\\d{1,4}|[一二三四五六七八九十两]{1,2})\\s*天(?:后|前)?|' +
  '今晚|明晚|今早|稍后';

function isDueMarkerAt(text: string, index: number): boolean {
  return DUE_MARKERS.some((marker) => text.startsWith(marker, index));
}

/** 日期前（跳过空白）是否紧挨「截止 / 到期」。 */
function prefixMarker(
  text: string,
  start: number,
): { start: number; end: number } | null {
  let index = start;
  while (index > 0 && /\s/.test(text[index - 1] ?? '')) index -= 1;
  const markerStart = index - 2;
  if (markerStart < 0) return null;
  if (!isDueMarkerAt(text, markerStart)) return null;
  return { start: markerStart, end: start };
}

/**
 * 日期后（跳过空白）是否紧挨「截止 / 到期」。
 *
 * 若标记后面还紧跟着另一个日期，则标记属于后一个日期（例如
 * 「明天 截止下周五」里的截止只修饰下周五），这里不吞掉。
 */
function suffixMarker(
  text: string,
  end: number,
): { start: number; end: number } | null {
  let index = end;
  while (index < text.length && /\s/.test(text[index] ?? '')) index += 1;
  if (!isDueMarkerAt(text, index)) return null;
  const markerEnd = index + 2;
  let after = markerEnd;
  while (after < text.length && /\s/.test(text[after] ?? '')) after += 1;
  if (matchesDateAt(text, after)) return null;
  return { start: end, end: markerEnd };
}

/** 从 `index` 开始是否恰好是一个日期 token（用于判断标记归属）。 */
function matchesDateAt(text: string, index: number): boolean {
  if (index >= text.length) return false;
  const re = new RegExp(`^(?:${DATE_TOKEN})`);
  return re.test(text.slice(index));
}

/**
 * 日期片段是否独立：
 * - 位于整段输入开头 / 结尾；
 * - 或前后都是空白；
 * - 被「的」夹住的词一律不算。
 */
function isStandaloneSpan(text: string, start: number, end: number): boolean {
  if (text[start - 1] === '的' || text[end] === '的') return false;
  if (start === 0 || end === text.length) return true;
  const left = /\s/.test(text[start - 1] ?? '');
  const right = /\s/.test(text[end] ?? '');
  return left && right;
}

/**
 * 未完整说法的边界更严：必须整段输入就是它，或前后都是空白。
 *
 * 「周六买菜」「今日随手记」这类标题会以日期词开头，不能仅凭开头就报错；
 * 只有用户明确把不完整说法当作独立片段时才提示。
 */
function isStandaloneIncompleteSpan(
  text: string,
  start: number,
  end: number,
): boolean {
  if (text[start - 1] === '的' || text[end] === '的') return false;
  const left = start === 0 || /\s/.test(text[start - 1] ?? '');
  const right = end === text.length || /\s/.test(text[end] ?? '');
  return left && right;
}

interface Span {
  start: number;
  end: number;
}

/**
 * 从快速添加文本里抽日期，并返回去掉日期后的标题文本。
 *
 * 调用方已经先处理过 `/qN`、`/NNm`、`#项目`，所以这里看到的空白 / 边界
 * 就是标题与日期片段的分界。任何无法可靠解析的日期词都会失败，不猜。
 */
export function extractQuickDates(
  text: string,
  today?: string,
): QuickDateExtraction {
  const base = baseToday(today);
  const source = text ?? '';
  const consumed: Span[] = [];
  let scheduledDate: string | undefined;
  let dueDate: string | undefined;

  const tokenRe = new RegExp(DATE_TOKEN, 'g');
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(source)) !== null) {
    const phrase = match[0];
    const start = match.index;
    const end = start + phrase.length;

    // 已经作为前一个日期片段被移除（理论上不会重叠，保险处理）。
    if (consumed.some((span) => start < span.end && end > span.start)) continue;

    // 「大后天」里的「后天」不是独立日期词；交给 incomplete 检测给出明确提示。
    if (
      ['今天', '今日', '明天', '后天', '昨天'].includes(phrase) &&
      source[start - 1] === '大'
    ) {
      continue;
    }

    // 「今日随笔 / 今日随手记」是常见标题；「今日」紧贴标题开头时按标题处理，
    // 带空白或单独出现时仍识别为日期（今天）。
    if (phrase === '今日' && start === 0 && end < source.length && !/\s/.test(source[end] ?? '')) {
      continue;
    }

    const prefix = prefixMarker(source, start);
    const suffix = suffixMarker(source, end);
    const combinedStart = prefix ? prefix.start : start;
    const combinedEnd = suffix ? suffix.end : end;
    if (!isStandaloneSpan(source, combinedStart, combinedEnd)) continue;

    const parsed = parseNaturalDatePhrase(phrase, base);
    if (!parsed.ok) return { ok: false, message: parsed.message };

    const due = Boolean(prefix || suffix);
    if (due) {
      if (dueDate) {
        return {
          ok: false,
          message: t('natural.oneEach'),
        };
      }
      dueDate = parsed.date;
    } else {
      if (scheduledDate) {
        return {
          ok: false,
          message: t('natural.oneEach'),
        };
      }
      scheduledDate = parsed.date;
    }
    consumed.push({ start: combinedStart, end: combinedEnd });
  }

  // 从原文里挖掉识别出的片段，保留其它文字的相对顺序。
  let remaining = '';
  for (let index = 0; index < source.length; index += 1) {
    const inSpan = consumed.some((span) => index >= span.start && index < span.end);
    remaining += inSpan ? ' ' : (source[index] ?? '');
  }
  remaining = remaining.replace(/\s+/g, ' ').trim();

  // 失败要提示，不能把未识别的日期词悄悄留在标题里。
  const incompleteRe = new RegExp(INCOMPLETE_TOKEN, 'g');
  let incomplete: RegExpExecArray | null;
  while ((incomplete = incompleteRe.exec(remaining)) !== null) {
    const token = incomplete[0];
    const start = incomplete.index;
    const end = start + token.length;
    if (!isStandaloneIncompleteSpan(remaining, start, end)) continue;
    return { ok: false, message: incompleteMessage(token) };
  }

  return { ok: true, text: remaining, scheduledDate, dueDate };
}

function incompleteMessage(token: string): string {
  if (/^下下/.test(token)) {
    return t('natural.unknownWeek', { phrase: token });
  }
  if (/^(?:本周|下周|本星期|下星期)$/.test(token)) {
    return t('natural.incompleteWeek', { token });
  }
  if (/^(?:周|星期)[一二三四五六日天]$/.test(token)) {
    return t('natural.incompleteWeek', { token });
  }
  if (/天/.test(token)) {
    return t('natural.incompleteAfter', { token });
  }
  if (token === '大后天') {
    return t('natural.incompleteBig');
  }
  return t('natural.unsupported', { token });
}
