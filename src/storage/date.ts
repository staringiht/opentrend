/**
 * 日期工具（纯函数，不依赖 obsidian）。
 *
 * Tend 在任务行与 frontmatter 里统一使用 `YYYY-MM-DD`。
 * 所有计算都走 UTC 的「日历日」算术，避免本地时区把 00:00 变成前一天。
 */

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

const DATE_CACHE_LIMIT = 4096;
const DATE_CACHE = new Map<string, DateParts | null>();

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function digit(code: number): number {
  return code >= 48 && code <= 57 ? code - 48 : -1;
}

/** 解析 `YYYY-MM-DD`；非法日期（含 2026-02-30）返回 null。 */
export function parseDate(value: string): DateParts | null {
  if (value.length !== 10 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) {
    return null;
  }
  const cached = DATE_CACHE.get(value);
  if (cached !== undefined) return cached;

  const y0 = digit(value.charCodeAt(0));
  const y1 = digit(value.charCodeAt(1));
  const y2 = digit(value.charCodeAt(2));
  const y3 = digit(value.charCodeAt(3));
  const m0 = digit(value.charCodeAt(5));
  const m1 = digit(value.charCodeAt(6));
  const d0 = digit(value.charCodeAt(8));
  const d1 = digit(value.charCodeAt(9));

  let result: DateParts | null = null;
  if (y0 >= 0 && y1 >= 0 && y2 >= 0 && y3 >= 0 && m0 >= 0 && m1 >= 0 && d0 >= 0 && d1 >= 0) {
    const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
    const month = m0 * 10 + m1;
    const day = d0 * 10 + d1;
    if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
      result = Object.freeze({ year, month, day });
    }
  }

  if (DATE_CACHE.size >= DATE_CACHE_LIMIT) {
    DATE_CACHE.clear();
  }
  DATE_CACHE.set(value, result);
  return result;
}

/** 是否是合法的 `YYYY-MM-DD`。 */
export function isDateString(value: unknown): value is string {
  return typeof value === 'string' && parseDate(value) !== null;
}

/** 把年月日格式化成 `YYYY-MM-DD`。 */
export function formatDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** 某年某月的天数。 */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  if (month >= 1 && month <= 12) return MONTH_DAYS[month];
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function toUtc(parts: DateParts): Date {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

function fromUtc(date: Date): string {
  return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** 日期加减天数。 */
export function addDays(value: string, days: number): string {
  const parts = parseDate(value);
  if (!parts) return value;
  const date = toUtc(parts);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
}

/** 日期加减月数；目标月没有该日时回落到当月最后一天（1 月 31 日 + 1 月 = 2 月 28/29 日）。 */
export function addMonths(value: string, months: number, preferredDay?: number): string {
  const parts = parseDate(value);
  if (!parts) return value;
  const targetMonthIndex = parts.month - 1 + months;
  const year = parts.year + Math.floor(targetMonthIndex / 12);
  const month = ((targetMonthIndex % 12) + 12) % 12 + 1;
  const day = Math.min(preferredDay ?? parts.day, daysInMonth(year, month));
  return formatDate(year, month, day);
}

/** 星期几：0=周日 … 6=周六。 */
export function weekdayOf(value: string): number {
  const parts = parseDate(value);
  if (!parts) return 0;
  return toUtc(parts).getUTCDay();
}

/** 比较两个日期字符串：<0、0、>0。非法日期按字符串比较兜底。 */
export function compareDates(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 是否落在闭区间 [start, end]。 */
export function isBetween(value: string, start?: string, end?: string): boolean {
  if (start && compareDates(value, start) < 0) return false;
  if (end && compareDates(value, end) > 0) return false;
  return true;
}

/** 本地日期（用户看到的「今天」）。 */
export function todayLocal(now: Date = new Date()): string {
  return formatDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** 本地时间 `HH:mm`。 */
export function timeLocal(now: Date = new Date()): string {
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

/** 给日期加减天数，保留非法输入原样返回。 */
export function shiftDate(value: string, days: number): string {
  return addDays(value, days);
}
