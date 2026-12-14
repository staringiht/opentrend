/**
 * 自然语言日期（0.6.8 中文，0.6.13 补英文）：本地规则解析，不联网、不引入 AI。
 *
 * 只识别产品说明里列出的那一小撮说法，写回仍是标准 `YYYY-MM-DD`：
 * - 中文：今天 / 今日、明天、后天、昨天；本周一 … 本周日、下周一 … 下周日
 *   （ISO 周，周一起、周日止）；`N天后` / `N 天后`（1–366，中文一到十）；
 * - 英文（大小写不敏感）：today、tomorrow、the day after tomorrow、yesterday、
 *   this / next Monday … Sunday、in N days（1–366）。
 *
 * 所有日期都相对调用方注入的「今天」计算；视图传用户本地日历日，
 * 测试固定 `today`，绝不在解析里写死 `new Date()`。
 *
 * 快速添加的日期片段还必须满足「独立片段」：位于输入起止、空白两侧，
 * 或紧贴整段输入的开头 / 结尾；被「的」夹住的词一律不当日期。
 * 英文说法还必须是独立的英文词，不能从单词内部抠出来。
 */
import { addDays, isDateString, todayLocal } from '../storage/date';
import { t } from '../i18n';
import { addWeeks, startOfIsoWeek } from './week';
import {
  findIncompleteIntl,
  foldIntl,
  hasLatinLetters,
  INTL_DUE_MARKERS,
  isIntlWordChar,
  matchIntlDateAt,
  parseIntlPhrase,
  type IntlScript,
} from './naturalDateIntl';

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

const EN_WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
};

const EN_WEEKDAY =
  'monday|tuesday|wednesday|thursday|friday|saturday|sunday';

/** 英文词内字符：用于保证 due / deadline / 日期说法不是单词的一部分。 */
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

function isWordChar(char: string | undefined): boolean {
  return typeof char === 'string' && WORD_CHAR_RE.test(char);
}

function isEnglishPhrase(phrase: string): boolean {
  return /[A-Za-z]/.test(phrase);
}

/** 英文日期 token 前后都不能再粘着英文 / 数字。 */
function hasEnglishBoundaries(text: string, start: number, end: number): boolean {
  return !isWordChar(text[start - 1]) && !isWordChar(text[end]);
}

function baseToday(today?: string): string {
  return today && isDateString(today) ? today : todayLocal();
}

/** 英文完整说法；返回 null 表示不是已列入的英文说法。 */
function parseEnglishPhrase(
  display: string,
  base: string,
): NaturalDateResult | null {
  const value = display.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!value || !/[a-z]/.test(value)) return null;

  if (value === 'today') return { ok: true, date: base };
  if (value === 'tomorrow') return { ok: true, date: addDays(base, 1) };
  if (value === 'the day after tomorrow') return { ok: true, date: addDays(base, 2) };
  if (value === 'yesterday') return { ok: true, date: addDays(base, -1) };

  const week = new RegExp(`^(this|next)\\s+(${EN_WEEKDAY})$`).exec(value);
  if (week) {
    const offset = EN_WEEKDAY_INDEX[week[2] ?? ''];
    if (offset === undefined) return null;
    const start = startOfIsoWeek(base);
    const weekStart = week[1] === 'next' ? addWeeks(start, 1) : start;
    return { ok: true, date: addDays(weekStart, offset) };
  }

  const inDays = /^in\s+(\d{1,6})\s+days$/.exec(value);
  if (inDays) {
    const amount = Number(inDays[1]);
    if (!Number.isInteger(amount) || amount < 1 || amount > 366) {
      return {
        ok: false,
        message: t('natural.englishOutOfRange', { phrase: display }),
      };
    }
    return { ok: true, date: addDays(base, amount) };
  }

  if (new RegExp(`^next\\s+next\\s+(?:${EN_WEEKDAY})$`).test(value)) {
    return {
      ok: false,
      message: t('natural.englishNextNext', { phrase: display }),
    };
  }

  if (
    /^(?:the\s+)?day\s+before\s+yesterday$/.test(value) ||
    /^day\s+after\s+tomorrow$/.test(value) ||
    /^\d{1,6}\s+days?\s+ago$/.test(value) ||
    /^in\s+\d{1,6}\s+days?\s+ago$/.test(value)
  ) {
    return {
      ok: false,
      message: t('natural.englishUnsupported', { phrase: display }),
    };
  }

  if (
    new RegExp(`^(?:${EN_WEEKDAY})$`).test(value) ||
    /^(?:this|next)\s+week$/.test(value)
  ) {
    return {
      ok: false,
      message: t('natural.englishIncompleteWeek', { token: display }),
    };
  }

  if (/^\d{1,6}\s+days?$/.test(value) || /^in\s+\d{1,6}\s+days?$/.test(value)) {
    return {
      ok: false,
      message: t('natural.englishIncompleteAfter', { token: display }),
    };
  }

  return null;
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

  const english = parseEnglishPhrase(display, base);
  if (english) return english;

  // 0.6.13：其余 10 种语言（含繁体中文）的说法。不是这些说法时返回 null，
  // 继续走统一的失败提示，绝不猜日期。
  const intl = parseIntlPhrase(display, base);
  if (intl) return intl;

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

  // 0.6.13：截止 / 到期标记覆盖全部已支持语言；标记必须是独立片段。
  const prefixEnd = duePrefixStartingAt(foldIntl(body), 0);
  if (prefixEnd !== null) {
    dueMarker = true;
    body = body.slice(prefixEnd).trim();
  }
  const suffixStart = dueSuffixEndingAt(foldIntl(body), foldIntl(body).length);
  if (suffixStart !== null) {
    dueMarker = true;
    body = body.slice(0, suffixStart).trim();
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
  'the\\s+day\\s+after\\s+tomorrow|' +
  'the\\s+day\\s+before\\s+yesterday|' +
  'day\\s+after\\s+tomorrow|' +
  `next\\s+next\\s+(?:${EN_WEEKDAY})|` +
  '\\d{1,6}\\s+days?\\s+ago|' +
  'in\\s+\\d{1,6}\\s+days?\\s+ago|' +
  `(?:this|next)\\s+(?:${EN_WEEKDAY})|` +
  'in\\s+\\d{1,6}\\s+days|' +
  'today|tomorrow|yesterday|' +
  '下下(?:周|星期)[一二三四五六日天]|' +
  '(?:本周|本星期|下周|下星期)[一二三四五六日天]|' +
  '(?:\\d{1,4}|[一二三四五六七八九十两]{1,2})\\s*天后|' +
  '今天|今日|明天|后天|昨天';

/** 未落到完整说法的词：只用于失败提示，绝不用来猜日期。 */
const INCOMPLETE_TOKEN =
  `next\\s+next\\s+(?:${EN_WEEKDAY})|` +
  'the\\s+day\\s+before\\s+yesterday|' +
  'day\\s+after\\s+tomorrow|' +
  '\\d{1,6}\\s+days?\\s+ago|' +
  'in\\s+\\d{1,6}\\s+days?\\s+ago|' +
  `(?:${EN_WEEKDAY})|` +
  '(?:this|next)\\s+week|' +
  'in\\s+\\d{1,6}\\s+days?|' +
  '\\d{1,6}\\s+days?|' +
  '下下(?:周|星期)[一二三四五六日天]?|' +
  '大后天|' +
  '(?:本周|下周|本星期|下星期)|' +
  '(?:周|星期)[一二三四五六日天]|' +
  '(?:\\d{1,4}|[一二三四五六七八九十两]{1,2})\\s*天(?:后|前)?|' +
  '今晚|明晚|今早|稍后';

/**
 * 从 `end` 往前找结束于该位置的截止标记（文本已折叠）。
 * 拉丁 / 西里尔标记必须是独立词；CJK 标记不能从前一个词中间开始的情况由
 * 调用方的「独立片段」判断兜住。
 */
function duePrefixEndingAt(folded: string, end: number): number | null {
  for (const marker of INTL_DUE_MARKERS) {
    const start = end - marker.length;
    if (start < 0) continue;
    if (folded.slice(start, end) !== marker) continue;
    if (isIntlWordChar(folded[start - 1])) continue;
    if (hasLatinLetters(marker) && isIntlWordChar(folded[end])) continue;
    return start;
  }
  return null;
}

/** 从 `start` 起找开头的截止标记，返回标记结束位置。 */
function duePrefixStartingAt(folded: string, start: number): number | null {
  for (const marker of INTL_DUE_MARKERS) {
    if (!folded.startsWith(marker, start)) continue;
    if (isIntlWordChar(folded[start - 1])) continue;
    if (hasLatinLetters(marker) && isIntlWordChar(folded[start + marker.length])) continue;
    return start + marker.length;
  }
  return null;
}

/** 从 `end` 往前找结束于该位置的截止标记，返回标记起点。 */
function dueSuffixEndingAt(folded: string, end: number): number | null {
  for (const marker of INTL_DUE_MARKERS) {
    const start = end - marker.length;
    if (start < 0) continue;
    if (folded.slice(start, end) !== marker) continue;
    if (hasLatinLetters(marker) && isIntlWordChar(folded[start - 1])) continue;
    return start;
  }
  return null;
}

/** 日期前（跳过空白）是否紧挨任一语言的截止标记。 */
function prefixMarker(
  text: string,
  start: number,
): { start: number; end: number } | null {
  let index = start;
  while (index > 0 && /\s/.test(text[index - 1] ?? '')) index -= 1;
  const markerStart = duePrefixEndingAt(foldIntl(text), index);
  if (markerStart === null) return null;
  return { start: markerStart, end: start };
}

/**
 * 日期后（跳过空白）是否紧挨任一语言的截止标记。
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
  const folded = foldIntl(text);
  let resolvedEnd: number | null = null;
  for (const marker of INTL_DUE_MARKERS) {
    if (!folded.startsWith(marker, index)) continue;
    if (hasLatinLetters(marker) && isIntlWordChar(folded[index - 1])) continue;
    if (hasLatinLetters(marker) && isIntlWordChar(folded[index + marker.length])) continue;
    resolvedEnd = index + marker.length;
    break;
  }
  if (resolvedEnd === null) return null;

  let after = resolvedEnd;
  while (after < text.length && /\s/.test(text[after] ?? '')) after += 1;
  if (matchesDateAt(text, after) || matchesIntlDateAt(text, after)) return null;
  return { start: end, end: resolvedEnd };
}

/** 从 `index` 开始是否恰好是一个日期 token（用于判断标记归属）。 */
function matchesDateAt(text: string, index: number): boolean {
  if (index >= text.length) return false;
  const re = new RegExp(`^(?:${DATE_TOKEN})`, 'i');
  const match = re.exec(text.slice(index));
  if (!match) return false;
  const token = match[0];
  if (isEnglishPhrase(token) && !hasEnglishBoundaries(text, index, index + token.length)) {
    return false;
  }
  return true;
}

/** 从 `index` 开始是否恰好是某个新增语言的日期说法（用于标记归属）。 */
function matchesIntlDateAt(text: string, index: number): boolean {
  if (index >= text.length) return false;
  return matchIntlDateAt(foldIntl(text), index, '2000-01-01') !== null;
}

function isIntlBoundary(char: string | undefined): boolean {
  return (
    char === undefined ||
    /[\s,，.。;；:：!?！？、()（）\[\]【】"'“”‘’\/\\|·-]/.test(char)
  );
}

/**
 * 新增语言日期片段的独立性：
 * - 拉丁 / 西里尔：不能粘在单词内部；
 * - 繁体中文：沿用简体口径，开头 / 结尾或两侧空白；
 * - 日文 / 韩文：两侧必须是空白 / 标点 / 边界，避免从复合词里抠日期。
 */
function isStandaloneIntlSpan(
  text: string,
  folded: string,
  start: number,
  end: number,
  script: IntlScript,
): boolean {
  if (script === 'latin') {
    return !isIntlWordChar(folded[start - 1]) && !isIntlWordChar(folded[end]);
  }
  if (text[start - 1] === '的' || text[end] === '的') return false;
  if (script === 'zh-TW') {
    if (start === 0 || end === text.length) return true;
    return /\s/.test(text[start - 1] ?? '') && /\s/.test(text[end] ?? '');
  }
  return isIntlBoundary(folded[start - 1]) && isIntlBoundary(folded[end]);
}

/**
 * 日期片段是否独立：
 * - 位于整段输入开头 / 结尾；
 * - 或前后都是空白；
 * - 被「的」夹住的词一律不算。
 */
function isStandaloneSpan(
  text: string,
  start: number,
  end: number,
  englishDate = false,
): boolean {
  if (englishDate && !hasEnglishBoundaries(text, start, end)) return false;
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
  const token = text.slice(start, end);
  if (isEnglishPhrase(token) && !hasEnglishBoundaries(text, start, end)) return false;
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

  const tokenRe = new RegExp(DATE_TOKEN, 'gi');
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(source)) !== null) {
    const phrase = match[0];
    const start = match.index;
    const end = start + phrase.length;
    const englishDate = isEnglishPhrase(phrase);

    // 英文日期必须是独立英文词；绝不从 tomorrowland / 3daysago 内部抠词。
    if (englishDate && !hasEnglishBoundaries(source, start, end)) continue;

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

  // 新增语言的日期说法：单独扫描，避免与既有的中英文 token 表互相干扰。
  const foldedSource = foldIntl(source);
  for (let index = 0; index < source.length; index += 1) {
    const covering = consumed.find((span) => index >= span.start && index < span.end);
    if (covering) {
      index = covering.end - 1;
      continue;
    }
    const intlMatch = matchIntlDateAt(foldedSource, index, base);
    if (!intlMatch) continue;
    const intlEnd = intlMatch.end;
    if (consumed.some((span) => index < span.end && intlEnd > span.start)) {
      index = intlEnd - 1;
      continue;
    }

    // 「今日随笔 / 今日随手记」是常见标题：与简体中文口径一致，
    // 开头的「今日」紧贴标题时按标题处理。
    if (
      source.slice(index, intlEnd) === '今日' &&
      index === 0 &&
      intlEnd < source.length &&
      !/\s/.test(source[intlEnd] ?? '')
    ) {
      index = intlEnd - 1;
      continue;
    }

    const prefix = prefixMarker(source, index);
    const suffix = suffixMarker(source, intlEnd);
    const combinedStart = prefix ? prefix.start : index;
    const combinedEnd = suffix ? suffix.end : intlEnd;
    if (!isStandaloneIntlSpan(source, foldedSource, combinedStart, combinedEnd, intlMatch.script)) {
      index = intlEnd - 1;
      continue;
    }
    if (!intlMatch.result.ok) return { ok: false, message: intlMatch.result.message };

    const due = Boolean(prefix || suffix);
    if (due) {
      if (dueDate) return { ok: false, message: t('natural.oneEach') };
      dueDate = intlMatch.result.date;
    } else {
      if (scheduledDate) return { ok: false, message: t('natural.oneEach') };
      scheduledDate = intlMatch.result.date;
    }
    consumed.push({ start: combinedStart, end: combinedEnd });
    index = combinedEnd - 1;
  }

  // 从原文里挖掉识别出的片段，保留其它文字的相对顺序。
  let remaining = '';
  for (let index = 0; index < source.length; index += 1) {
    const inSpan = consumed.some((span) => index >= span.start && index < span.end);
    remaining += inSpan ? ' ' : (source[index] ?? '');
  }
  remaining = remaining.replace(/\s+/g, ' ').trim();

  // 失败要提示，不能把未识别的日期词悄悄留在标题里。
  const incompleteRe = new RegExp(INCOMPLETE_TOKEN, 'gi');
  let incomplete: RegExpExecArray | null;
  while ((incomplete = incompleteRe.exec(remaining)) !== null) {
    const token = incomplete[0];
    const start = incomplete.index;
    const end = start + token.length;
    if (!isStandaloneIncompleteSpan(remaining, start, end)) continue;
    return { ok: false, message: incompleteMessage(token) };
  }

  // 新增语言里只写周几 / 只写周的说法同样提示失败，不猜日期。
  const intlIncomplete = findIncompleteIntl(foldIntl(remaining), remaining);
  if (intlIncomplete) {
    return { ok: false, message: t('natural.unsupported', { token: intlIncomplete }) };
  }

  return { ok: true, text: remaining, scheduledDate, dueDate };
}

function incompleteMessage(token: string): string {
  const english = token.toLowerCase().replace(/\s+/g, ' ').trim();
  if (new RegExp(`^next\\s+next\\s+(?:${EN_WEEKDAY})$`).test(english)) {
    return t('natural.englishNextNext', { phrase: token });
  }
  if (
    /^(?:the\s+)?day\s+before\s+yesterday$/.test(english) ||
    /^\d{1,6}\s+days?\s+ago$/.test(english)
  ) {
    return t('natural.englishUnsupported', { phrase: token });
  }
  if (
    new RegExp(`^(?:${EN_WEEKDAY})$`).test(english) ||
    /^(?:this|next)\s+week$/.test(english)
  ) {
    return t('natural.englishIncompleteWeek', { token });
  }
  if (/^\d{1,6}\s+days?$/.test(english) || /^in\s+\d{1,6}\s+days?$/.test(english)) {
    return t('natural.englishIncompleteAfter', { token });
  }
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
