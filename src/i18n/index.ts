/**
 * 界面语言与取词。
 *
 * 跟随 Obsidian 的界面语言：`moment.locale()` 是 Obsidian 从 1.5.0 起就有的
 * 能力（探针值形如 `zh-cn` / `en-gb` / `pt-br`），不引入 `getLanguage()`，
 * 也不抬高 `minAppVersion`。语言在插件加载时决定一次；切换语言后 Obsidian
 * 会要求重载，重载后按新语言取词。
 *
 * 0.6.13 起完整支持 12 种语言：
 * - English / Turkish / German / French / Spanish / Japanese / Russian /
 *   Italian / Brazilian Portuguese / Korean：代码本身或 `代码-地区`；
 * - Simplified Chinese：`zh`、`zh-CN`、`zh-SG`、`zh-Hans`；
 * - Traditional Chinese：`zh-TW`、`zh-HK`、`zh-MO`、`zh-Hant`。
 *
 * 未列出的语言显示英文（`pt-PT` 也按未点名语言处理）；读不到语言时回落
 * 简体中文。所有固定文案集中在各语言字典，视图只调 `t()`。
 */
import { moment } from 'obsidian';
import { de } from './de';
import { en } from './en';
import { es } from './es';
import { fr } from './fr';
import { it } from './it';
import { ja } from './ja';
import { ko } from './ko';
import { ptBR } from './pt-BR';
import { ru } from './ru';
import { tr } from './tr';
import { zh, type MessageKey } from './zh';
import { zhTW } from './zh-TW';

export type Language =
  | 'zh'
  | 'zh-TW'
  | 'en'
  | 'tr'
  | 'de'
  | 'fr'
  | 'es'
  | 'ja'
  | 'ru'
  | 'it'
  | 'pt-BR'
  | 'ko';

function getDictionary(lang: Language): Record<MessageKey, string> {
  switch (lang) {
    case 'zh':
      return zh;
    case 'zh-TW':
      return zhTW;
    case 'en':
      return en;
    case 'tr':
      return tr;
    case 'de':
      return de;
    case 'fr':
      return fr;
    case 'es':
      return es;
    case 'ja':
      return ja;
    case 'ru':
      return ru;
    case 'it':
      return it;
    case 'pt-BR':
      return ptBR;
    case 'ko':
      return ko;
  }
}

/** 纯函数，便于单测：任何异常输入都回落简体中文。 */
export function detectLanguage(locale: unknown): Language {
  if (typeof locale !== 'string') return 'zh';
  const normalized = locale.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return 'zh';

  if (
    normalized === 'zh' ||
    normalized.startsWith('zh-cn') ||
    normalized.startsWith('zh-sg') ||
    normalized.startsWith('zh-hans')
  ) {
    return 'zh';
  }
  if (
    normalized.startsWith('zh-tw') ||
    normalized.startsWith('zh-hk') ||
    normalized.startsWith('zh-mo') ||
    normalized.startsWith('zh-hant')
  ) {
    return 'zh-TW';
  }
  if (normalized === 'pt' || normalized.startsWith('pt-br')) return 'pt-BR';

  for (const code of ['en', 'tr', 'de', 'fr', 'es', 'ja', 'ru', 'it', 'ko'] as const) {
    if (normalized === code || normalized.startsWith(`${code}-`)) return code;
  }

  // 未列出的语言（含 pt-PT）继续显示英文。
  return 'en';
}

/** 读取宿主界面语言；没有 moment（测试 / 第三方宿主）时按读不到处理。 */
export function readHostLanguage(): Language {
  try {
    const locale = moment?.locale?.();
    return detectLanguage(typeof locale === 'string' ? locale : null);
  } catch {
    return 'zh';
  }
}

/** 插件加载时确定的界面语言。 */
export const language: Language = readHostLanguage();

export const isEnglish = language === 'en';

/**
 * 取当前语言文案。`vars` 用 `{name}` 占位。
 * `lang` 只给测试 / 预览显式指定，正常界面不传。
 */
export function t(
  key: MessageKey,
  vars?: Record<string, string | number>,
  lang: Language = language,
): string {
  const text = getDictionary(lang)[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}

export { zh, zhTW, en, tr, de, fr, es, ja, ru, it, ptBR, ko, type MessageKey };
