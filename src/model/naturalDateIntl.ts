/**
 * 0.6.13 新增 11 种语言的自然语言日期说法。
 *
 * 与简体中文 / 英文的既有解析并存：这里只补 Turkish、German、French、Spanish、
 * Traditional Chinese、Japanese、Russian、Italian、Brazilian Portuguese、Korean。
 * 日期说法不跟界面语言绑定，任一界面都能输入这里列出的说法。
 *
 * 规则口径与中文集合一致：
 * - 今天 / 明天 / 后天 / 昨天；
 * - 本周一 … 本周日、下周一 … 下周日（ISO 周，周一起、周日止）；
 * - N 天后（1–366）；
 * - 截止 / 到期标记由调用方决定是否接受。
 *
 * 所有匹配都在「折叠后」的文本上做：去掉拉丁字母的重音、统一小写、
 * 保留 CJK / 西里尔 / 韩文。折叠逐码点进行且长度不变，所以下标可以直接
 * 映射回原文。
 */
import { addDays } from '../storage/date';
import { t } from '../i18n';
import { addWeeks, startOfIsoWeek } from './week';

export type IntlDateParse =
  | { ok: true; date: string }
  | { ok: false; message: string };

export type IntlScript = 'latin' | 'zh-TW' | 'ja' | 'ko';

export interface IntlDateMatch {
  /** 命中片段在原文里的结束下标（不含）。 */
  end: number;
  script: IntlScript;
  result: IntlDateParse;
}

/** 单个拉丁重音字符 → ASCII。保持 1:1，长度不变。 */
const FOLD_MAP: Readonly<Record<string, string>> = {
  à: 'a', á: 'a', â: 'a', ã: 'a', ä: 'a', å: 'a', ā: 'a', ă: 'a', ą: 'a',
  ç: 'c', ć: 'c', č: 'c', ď: 'd', đ: 'd',
  è: 'e', é: 'e', ê: 'e', ë: 'e', ē: 'e', ė: 'e', ę: 'e', ě: 'e',
  ì: 'i', í: 'i', î: 'i', ï: 'i', ī: 'i', į: 'i', ı: 'i',
  ñ: 'n', ń: 'n', ň: 'n',
  ò: 'o', ó: 'o', ô: 'o', õ: 'o', ö: 'o', ø: 'o', ō: 'o', ő: 'o',
  ù: 'u', ú: 'u', û: 'u', ü: 'u', ū: 'u', ů: 'u', ű: 'u', ụ: 'u',
  ý: 'y', ÿ: 'y', š: 's', ś: 's', ş: 's', ţ: 't', ť: 't',
  ž: 'z', ź: 'z', ż: 'z', ğ: 'g',
  '’': "'", '‘': "'", '`': "'", '´': "'",
  '–': '-', '—': '-',
};

/** 折叠文本：小写、去拉丁重音；长度保持不变。 */
export function foldIntl(text: string): string {
  // 先把土耳其语大写 İ 与普通 I 都落成 i，避免 toLowerCase 展开成两个码点。
  const lowered = text.replace(/İ/g, 'i').replace(/I/g, 'i').toLowerCase();
  let out = '';
  for (const char of lowered) out += FOLD_MAP[char] ?? char;
  return out;
}

/** 拉丁 / 西里尔词内字符；CJK 与韩文不算，保持与英文边界一致。 */
const WORD_CHAR_RE = /[A-Za-z0-9_\u00c0-\u02af\u0400-\u052f]/;

export function isIntlWordChar(char: string | undefined): boolean {
  return typeof char === 'string' && WORD_CHAR_RE.test(char);
}

/** 判断一段（已折叠）文本是否以拉丁 / 西里尔字母开头。 */
export function hasLatinLetters(text: string): boolean {
  return /[A-Za-z\u00c0-\u02af\u0400-\u052f]/.test(text);
}

interface FixedEntry {
  phrase: string;
  kind: 'fixed' | 'week';
  script: IntlScript;
  offset?: number;
  week?: 0 | 1;
  weekday?: number;
}

const FIXED_ENTRIES: FixedEntry[] = [];
const AMBIGUOUS = new Set<string>();

function addFixed(phrase: string, offset: number, script: IntlScript): void {
  FIXED_ENTRIES.push({ phrase: foldIntl(phrase), kind: 'fixed', script, offset });
}

function addWeek(phrase: string, week: 0 | 1, weekday: number, script: IntlScript): void {
  FIXED_ENTRIES.push({ phrase: foldIntl(phrase), kind: 'week', script, week, weekday });
}

const CN_NUMBER: Readonly<Record<string, number>> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 两: 2,
};

function registerRelative(
  language: {
    today: string[];
    tomorrow: string[];
    afterTomorrow: string[];
    yesterday: string[];
  },
  script: IntlScript = 'latin',
): void {
  for (const phrase of language.today) addFixed(phrase, 0, script);
  for (const phrase of language.tomorrow) addFixed(phrase, 1, script);
  for (const phrase of language.afterTomorrow) addFixed(phrase, 2, script);
  for (const phrase of language.yesterday) addFixed(phrase, -1, script);
}

function registerWeek(
  days: string[][],
  thisPrefixes: string[],
  nextPrefixes: string[],
  options: { noSpace?: boolean; postfixThis?: string[]; postfixNext?: string[] } = {},
  script: IntlScript = 'latin',
): void {
  days.forEach((forms, weekday) => {
    for (const form of forms) {
      for (const prefix of thisPrefixes) {
        addWeek(`${prefix} ${form}`, 0, weekday, script);
        if (options.noSpace) addWeek(`${prefix}${form}`, 0, weekday, script);
      }
      for (const prefix of nextPrefixes) {
        addWeek(`${prefix} ${form}`, 1, weekday, script);
        if (options.noSpace) addWeek(`${prefix}${form}`, 1, weekday, script);
      }
      for (const postfix of options.postfixThis ?? []) addWeek(`${form} ${postfix}`, 0, weekday, script);
      for (const postfix of options.postfixNext ?? []) addWeek(`${form} ${postfix}`, 1, weekday, script);
    }
  });
}

// ---- Turkish ----
registerRelative({
  today: ['bugün'],
  tomorrow: ['yarın'],
  afterTomorrow: ['öbür gün', 'yarından sonraki gün'],
  yesterday: ['dün'],
});
registerWeek(
  [
    ['pazartesi'], ['salı'], ['çarşamba'], ['perşembe'],
    ['cuma'], ['cumartesi'], ['pazar'],
  ],
  ['bu'],
  ['gelecek', 'önümüzdeki'],
);

// ---- German ----
registerRelative({
  today: ['heute'],
  tomorrow: ['morgen'],
  afterTomorrow: ['übermorgen'],
  yesterday: ['gestern'],
});
registerWeek(
  [
    ['montag'], ['dienstag'], ['mittwoch'], ['donnerstag'],
    ['freitag'], ['samstag', 'sonnabend'], ['sonntag'],
  ],
  ['diesen'],
  ['nächsten', 'kommenden'],
);

// ---- French ----
registerRelative({
  today: ["aujourd'hui"],
  tomorrow: ['demain'],
  afterTomorrow: ['après-demain', 'apres-demain'],
  yesterday: ['hier'],
});
registerWeek(
  [
    ['lundi'], ['mardi'], ['mercredi'], ['jeudi'],
    ['vendredi'], ['samedi'], ['dimanche'],
  ],
  ['ce'],
  [],
  { postfixNext: ['prochain'] },
);

// ---- Spanish ----
registerRelative({
  today: ['hoy'],
  tomorrow: ['mañana'],
  afterTomorrow: ['pasado mañana'],
  yesterday: ['ayer'],
});
registerWeek(
  [
    ['lunes'], ['martes'], ['miércoles'], ['jueves'],
    ['viernes'], ['sábado'], ['domingo'],
  ],
  ['este'],
  ['próximo', 'el próximo'],
);
for (const [weekday, day] of [
  [0, 'lunes'], [1, 'martes'], [2, 'miércoles'], [3, 'jueves'],
  [4, 'viernes'], [5, 'sábado'], [6, 'domingo'],
] as const) {
  addWeek(`${day} próximo`, 1, weekday, 'latin');
  addWeek(`${day} que viene`, 1, weekday, 'latin');
}

// ---- Traditional Chinese ----
registerRelative({
  today: ['今天', '今日'],
  tomorrow: ['明天'],
  afterTomorrow: ['後天'],
  yesterday: ['昨天'],
}, 'zh-TW');
registerWeek(
  [['一'], ['二'], ['三'], ['四'], ['五'], ['六'], ['日', '天']],
  ['本週', '這週', '本星期', '這禮拜', '這個禮拜'],
  ['下週', '下星期', '下禮拜', '下個禮拜'],
  { noSpace: true },
  'zh-TW',
);

// ---- Japanese ----
registerRelative({
  today: ['今日', 'きょう'],
  tomorrow: ['明日', 'あした'],
  afterTomorrow: ['明後日', 'あさって'],
  yesterday: ['昨日', 'きのう'],
}, 'ja');
registerWeek(
  [
    ['月曜日', '月曜'], ['火曜日', '火曜'], ['水曜日', '水曜'], ['木曜日', '木曜'],
    ['金曜日', '金曜'], ['土曜日', '土曜'], ['日曜日', '日曜'],
  ],
  ['今週', '今週の'],
  ['来週', '来週の'],
  { noSpace: true },
  'ja',
);

// ---- Russian ----
registerRelative({
  today: ['сегодня'],
  tomorrow: ['завтра'],
  afterTomorrow: ['послезавтра'],
  yesterday: ['вчера'],
});
registerWeek(
  [
    ['понедельник'], ['вторник'], ['среда'], ['четверг'],
    ['пятница'], ['суббота'], ['воскресенье'],
  ],
  ['этот', 'в этот'],
  ['следующий', 'в следующий'],
);
// 俄语周几有性：среда / пятница / суббота 阴性，воскресенье 中性。
for (const [weekday, nominative, accusative] of [
  [2, 'среда', 'среду'],
  [4, 'пятница', 'пятницу'],
  [5, 'суббота', 'субботу'],
] as const) {
  addWeek(`эта ${nominative}`, 0, weekday, 'latin');
  addWeek(`в эту ${accusative}`, 0, weekday, 'latin');
  addWeek(`следующая ${nominative}`, 1, weekday, 'latin');
  addWeek(`в следующую ${accusative}`, 1, weekday, 'latin');
}
addWeek('это воскресенье', 0, 6, 'latin');
addWeek('в это воскресенье', 0, 6, 'latin');
addWeek('следующее воскресенье', 1, 6, 'latin');
addWeek('в следующее воскресенье', 1, 6, 'latin');

// ---- Italian ----
registerRelative({
  today: ['oggi'],
  tomorrow: ['domani'],
  afterTomorrow: ['dopodomani'],
  yesterday: ['ieri'],
});
registerWeek(
  [
    ['lunedì'], ['martedì'], ['mercoledì'], ['giovedì'],
    ['venerdì'], ['sabato'], ['domenica'],
  ],
  ['questo'],
  ['prossimo'],
  { postfixNext: ['prossimo'] },
);
// domenica 是阴性：questa domenica / domenica prossima / prossima domenica。
for (const [weekday, day] of [
  [0, 'lunedì'], [1, 'martedì'], [2, 'mercoledì'], [3, 'giovedì'],
  [4, 'venerdì'], [5, 'sabato'], [6, 'domenica'],
] as const) {
  addWeek(`questa ${day}`, 0, weekday, 'latin');
  addWeek(`prossima ${day}`, 1, weekday, 'latin');
  addWeek(`${day} prossima`, 1, weekday, 'latin');
}

// ---- Brazilian Portuguese ----
registerRelative({
  today: ['hoje'],
  tomorrow: ['amanhã'],
  afterTomorrow: ['depois de amanhã'],
  yesterday: ['ontem'],
});
registerWeek(
  [
    ['segunda-feira', 'segunda'], ['terça-feira', 'terça'], ['quarta-feira', 'quarta'],
    ['quinta-feira', 'quinta'], ['sexta-feira', 'sexta'], ['sábado'], ['domingo'],
  ],
  ['esta', 'nesta'],
  ['próxima'],
);
// sábado / domingo 是阳性：este sábado / próximo domingo。
for (const [weekday, day] of [
  [0, 'segunda-feira'], [1, 'terça-feira'], [2, 'quarta-feira'],
  [3, 'quinta-feira'], [4, 'sexta-feira'], [5, 'sábado'], [6, 'domingo'],
] as const) {
  addWeek(`${day} que vem`, 1, weekday, 'latin');
}
for (const [weekday, day] of [
  [5, 'sábado'], [6, 'domingo'],
] as const) {
  addWeek(`este ${day}`, 0, weekday, 'latin');
  addWeek(`neste ${day}`, 0, weekday, 'latin');
  addWeek(`próximo ${day}`, 1, weekday, 'latin');
}

// ---- Korean ----
registerRelative({
  today: ['오늘'],
  tomorrow: ['내일'],
  afterTomorrow: ['모레'],
  yesterday: ['어제'],
}, 'ko');
registerWeek(
  [
    ['월요일'], ['화요일'], ['수요일'], ['목요일'],
    ['금요일'], ['토요일'], ['일요일'],
  ],
  ['이번 주', '이번주'],
  ['다음 주', '다음주'],
  {},
  'ko',
);

// 同一个写法若在不同语言里会算出不同日期，就不猜：从匹配表里剔除。
const lookup = new Map<string, FixedEntry[]>();
for (const entry of FIXED_ENTRIES) {
  const list = lookup.get(entry.phrase) ?? [];
  list.push(entry);
  lookup.set(entry.phrase, list);
}
for (const [phrase, entries] of lookup) {
  const seen = new Set(
    entries.map((entry) =>
      entry.kind === 'fixed' ? `f:${entry.offset}` : `w:${entry.week}:${entry.weekday}`,
    ),
  );
  if (seen.size > 1) AMBIGUOUS.add(phrase);
}

/** 同一写法在不同语言里会算出不同日期的，集中列出来（测试用）。 */
export const INTL_AMBIGUOUS_PHRASES: readonly string[] = [...AMBIGUOUS].sort();

const FIXED_ALTERNATIVES = [...lookup.keys()]
  .filter((phrase) => !AMBIGUOUS.has(phrase))
  .sort((a, b) => b.length - a.length)
  .map((phrase) => phrase.replace(/\s+/g, '\\s+'));

const FIXED_RE = FIXED_ALTERNATIVES.length
  ? new RegExp(`^(?:${FIXED_ALTERNATIVES.join('|')})`)
  : null;

interface DaysRule {
  re: RegExp;
  script: IntlScript;
  /** 中文数字需要单独换算。 */
  chinese?: boolean;
}

const DAYS_RULES: DaysRule[] = [
  { re: /^(\d{1,4})\s*g[üu]n\s*sonra/, script: 'latin' },
  { re: /^in\s+(\d{1,4})\s+tag(?:en)?/, script: 'latin' },
  { re: /^dans\s+(\d{1,4})\s+jours?/, script: 'latin' },
  { re: /^(?:en|dentro\s+de)\s+(\d{1,4})\s+dias?/, script: 'latin' },
  { re: /^(\d{1,4})\s*日後/, script: 'ja' },
  { re: /^через\s+(\d{1,4})\s+(?:день|дня|дней)/, script: 'latin' },
  { re: /^(?:tra|in)\s+(\d{1,4})\s+giorn[oi]/, script: 'latin' },
  { re: /^(?:em|daqui\s+a)\s+(\d{1,4})\s+dias?/, script: 'latin' },
  { re: /^(\d{1,4})\s*tage?\s+spater/, script: 'latin' },
  { re: /^(\d{1,4})\s*jours?\s+apres/, script: 'latin' },
  { re: /^(\d{1,4})\s*dias?\s+despues/, script: 'latin' },
  { re: /^(\d{1,4})\s*giorn[oi]\s+dopo/, script: 'latin' },
  { re: /^(\d{1,4})\s*dias?\s+depois/, script: 'latin' },
  { re: /^(\d{1,4})\s*일\s*(?:후|뒤)/, script: 'ko' },
  { re: /^(\d{1,4})\s*天(?:後|之后|之後)/, script: 'zh-TW' },
  { re: /^([一二三四五六七八九十两]{1,2})\s*天後/, script: 'zh-TW', chinese: true },
];

/** 不完整 / 只写周几 / 只写周：交给调用方提示失败，绝不猜日期。 */
const INCOMPLETE_PHRASES: string[] = [];
for (const day of [
  'pazartesi', 'salı', 'çarşamba', 'perşembe', 'cuma', 'cumartesi', 'pazar',
  'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonnabend', 'sonntag',
  'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche',
  'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo',
  '月曜日', '月曜', '火曜日', '火曜', '水曜日', '水曜', '木曜日', '木曜',
  '金曜日', '金曜', '土曜日', '土曜', '日曜日', '日曜',
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
  'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica',
  'segunda-feira', 'segunda', 'terça-feira', 'terça', 'quarta-feira', 'quarta',
  'quinta-feira', 'quinta', 'sexta-feira', 'sexta', 'sábado',
  '월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일',
  '本週', '下週', '這週', '本星期', '下星期',
  '週一', '週二', '週三', '週四', '週五', '週六', '週日', '週天',
  '禮拜一', '禮拜二', '禮拜三', '禮拜四', '禮拜五', '禮拜六', '禮拜日', '禮拜天',
  '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期天',
  'この週', '今週', '来週',
  'bu hafta', 'gelecek hafta', 'diese woche', 'nächste woche',
  'cette semaine', 'semaine prochaine', 'esta semana', 'próxima semana',
  'questa settimana', 'settimana prossima', 'esta semana',
  'на этой неделе', 'следующая неделя', '이번 주', '다음 주', '이번주', '다음주',
]) {
  INCOMPLETE_PHRASES.push(foldIntl(day));
}
const INCOMPLETE_SET = new Set(INCOMPLETE_PHRASES);
const INCOMPLETE_ALT = [...INCOMPLETE_SET]
  .sort((a, b) => b.length - a.length)
  .map((phrase) => phrase.replace(/\s+/g, '\\s+'));
const INCOMPLETE_RE = INCOMPLETE_ALT.length
  ? new RegExp(`^(?:${INCOMPLETE_ALT.join('|')})`)
  : null;

/** 只写「N + 天/日/일」但没有「后/後/뒤」等完整标记：失败，不猜日期。 */
const INCOMPLETE_DAY_UNITS: Array<{ re: RegExp; script: IntlScript }> = [
  { re: /^(\d{1,4})\s*tage?n?/, script: 'latin' },
  { re: /^(\d{1,4})\s*jours?/, script: 'latin' },
  { re: /^(\d{1,4})\s*dias?/, script: 'latin' },
  { re: /^(\d{1,4})\s*giorn[oi]/, script: 'latin' },
  { re: /^(\d{1,4})\s*g[üu]n/, script: 'latin' },
  { re: /^(\d{1,4})\s*(?:день|дня|дней)/, script: 'latin' },
  { re: /^(\d{1,4})\s*日/, script: 'ja' },
  { re: /^(\d{1,4})\s*일/, script: 'ko' },
  { re: /^(\d{1,4})\s*天/, script: 'zh-TW' },
];

function weekDate(base: string, week: 0 | 1, weekday: number): string {
  const start = startOfIsoWeek(base);
  return addDays(week === 1 ? addWeeks(start, 1) : start, weekday);
}

function daysAmount(match: RegExpExecArray, rule: DaysRule): number | null {
  if (rule.chinese) {
    const amount = CN_NUMBER[match[1] ?? ''];
    return amount === undefined ? null : amount;
  }
  const amount = Number(match[1]);
  return Number.isInteger(amount) ? amount : null;
}

/**
 * 从 `index` 起匹配一个完整日期说法（已折叠文本上调用）。
 * 只返回命中；不完整说法由 `findIncompleteIntl` 处理。
 */
export function matchIntlDateAt(
  folded: string,
  index: number,
  base: string,
): IntlDateMatch | null {
  if (index < 0 || index >= folded.length) return null;

  if (FIXED_RE) {
    const match = FIXED_RE.exec(folded.slice(index));
    if (match) {
      const phrase = match[0].replace(/\s+/g, ' ').trim();
      const entries = lookup.get(phrase) ?? [];
      const entry = entries[0];
      if (entry && !AMBIGUOUS.has(phrase)) {
        const script = entries.some((candidate) => candidate.script === 'zh-TW')
          ? 'zh-TW'
          : entry.script;
        const end = index + match[0].length;
        // 拉丁 / 西里尔日期不能从单词内部抠出来；CJK 的独立性由调用方判定。
        if (
          !(hasLatinLetters(phrase) && isIntlWordChar(folded[end]))
        ) {
          const date =
            entry.kind === 'fixed'
              ? addDays(base, entry.offset ?? 0)
              : weekDate(base, entry.week ?? 0, entry.weekday ?? 0);
          return { end, script, result: { ok: true, date } };
        }
      }
    }
  }

  for (const rule of DAYS_RULES) {
    const match = rule.re.exec(folded.slice(index));
    if (!match) continue;
    const end = index + match[0].length;
    if (hasLatinLetters(match[0]) && isIntlWordChar(folded[end])) continue;
    const amount = daysAmount(match, rule);
    if (amount === null) {
      return {
        end,
        script: rule.script,
        result: { ok: false, message: t('natural.chineseNumber', { phrase: match[0] }) },
      };
    }
    if (amount < 1 || amount > 366) {
      return {
        end,
        script: rule.script,
        result: { ok: false, message: t('natural.outOfRange', { phrase: match[0] }) },
      };
    }
    return { end, script: rule.script, result: { ok: true, date: addDays(base, amount) } };
  }

  return null;
}

/** 解析一个完整的日期说法；不是这里列出的说法时返回 null。 */
export function parseIntlPhrase(display: string, base: string): IntlDateParse | null {
  const folded = foldIntl(display).trim().replace(/\s+/g, ' ');
  if (!folded) return null;
  const match = matchIntlDateAt(folded, 0, base);
  if (!match || match.end !== folded.length) return null;
  return match.result;
}

/**
 * 在剩余文本里找不完整 / 只写周几 / 只写周的说法。
 * 只用于失败提示，绝不据此猜日期。
 */
export function findIncompleteIntl(folded: string, original?: string): string | null {
  if (!INCOMPLETE_RE) return null;
  for (let index = 0; index < folded.length; index += 1) {
    if (index > 0 && isIntlWordChar(folded[index - 1])) continue;
    const match = INCOMPLETE_RE.exec(folded.slice(index));
    if (!match) continue;
    const end = index + match[0].length;
    if (hasLatinLetters(match[0]) && isIntlWordChar(folded[end])) continue;
    // CJK 只认独立片段：两侧是空白 / 标点 / 边界。
    if (!hasLatinLetters(match[0])) {
      const left = folded[index - 1];
      const right = folded[end];
      const boundary = (char: string | undefined): boolean =>
        char === undefined || /[\s,，.。;；:：!?！？、()（）\[\]【】"'“”‘’\/\\|·-]/.test(char);
      if (!boundary(left) || !boundary(right)) continue;
    }
    return original ? original.slice(index, end) : match[0];
  }

  // 只写「3 Tage」「3日」「3일」这类不完整说法：提示失败，不猜日期。
  for (let index = 0; index < folded.length; index += 1) {
    if (index > 0 && isIntlWordChar(folded[index - 1])) continue;
    for (const rule of INCOMPLETE_DAY_UNITS) {
      const match = rule.re.exec(folded.slice(index));
      if (!match) continue;
      const end = index + match[0].length;
      if (rule.script === 'latin') {
        if (isIntlWordChar(folded[end])) continue;
      } else {
        const boundary = (char: string | undefined): boolean =>
          char === undefined || /[\s,，.。;；:：!?！？、()（）\[\]【】"'“”‘’\/\\|·-]/.test(char);
        if (!boundary(folded[index - 1]) || !boundary(folded[end])) continue;
      }
      return original ? original.slice(index, end) : match[0];
    }
  }
  return null;
}

/** 所有语言里表示「截止 / 到期」的标记（已折叠，长词优先）。 */
export const INTL_DUE_MARKERS: readonly string[] = [
  '截止', '到期',
  'deadline', 'due',
  'son tarih', 'teslim tarihi', 'bitis tarihi', 'son gun',
  'abgabetermin', 'fallig am', 'frist', 'bis',
  'date limite', 'echeance', 'delai', "d'ici", 'avant',
  'fecha limite', 'vencimiento', 'plazo', 'hasta', 'vence',
  '締切', '期限', 'までに',
  'крайний срок', 'дедлайн', 'срок', 'до',
  'scadenza', 'entro',
  'vencimento', 'prazo', 'ate', 'vence',
  '마감', '기한', '까지',
]
  .map((marker) => foldIntl(marker))
  .sort((a, b) => b.length - a.length);
