/** 日期显示用的公共取词：周几、月份名、月/日模板。 */
import { t } from './index';

export const WEEKDAY_LABELS: readonly string[] = [
  t('date.weekday.sun'),
  t('date.weekday.mon'),
  t('date.weekday.tue'),
  t('date.weekday.wed'),
  t('date.weekday.thu'),
  t('date.weekday.fri'),
  t('date.weekday.sat'),
];

/** 月历表头用的短周几（中文「一」… / 英文「Mon」…）。 */
export const WEEKDAY_SHORT_LABELS: readonly string[] = [
  t('date.weekday.sun.short'),
  t('date.weekday.mon.short'),
  t('date.weekday.tue.short'),
  t('date.weekday.wed.short'),
  t('date.weekday.thu.short'),
  t('date.weekday.fri.short'),
  t('date.weekday.sat.short'),
];

const MONTH_KEYS = [
  'date.month.jan',
  'date.month.feb',
  'date.month.mar',
  'date.month.apr',
  'date.month.may',
  'date.month.jun',
  'date.month.jul',
  'date.month.aug',
  'date.month.sep',
  'date.month.oct',
  'date.month.nov',
  'date.month.dec',
] as const;

/** 0–11 → 「11月」/「Nov」。 */
export function monthLabel(monthIndex: number): string {
  const key = MONTH_KEYS[((monthIndex % 12) + 12) % 12];
  return t(key);
}
