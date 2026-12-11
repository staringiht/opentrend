/**
 * 界面语言与取词。
 *
 * 跟随 Obsidian 的界面语言：`moment.locale()` 是 Obsidian 从 1.5.0 起就有的
 * 能力（探针值形如 `zh-cn` / `en-gb`），不引入 `getLanguage()`，也不抬高
 * `minAppVersion`。语言在插件加载时决定一次；切换语言后 Obsidian 会要求重载，
 * 重载后按新语言取词。
 *
 * 规则（产品说明 2026-12-10）：
 * - `zh` 开头（含 zh-CN / zh-TW / zh-HK）：中文界面；
 * - 其它语言：英文界面；
 * - 读不到语言：中文界面。
 *
 * 所有固定文案集中在 `zh.ts` / `en.ts`，视图只调 `t()`，不各写一套 if。
 */
import { moment } from 'obsidian';
import { en } from './en';
import { zh, type MessageKey } from './zh';

export type Language = 'zh' | 'en';

/** 纯函数，便于单测：任何异常输入都回落到中文。 */
export function detectLanguage(locale: unknown): Language {
  if (typeof locale !== 'string') return 'zh';
  const normalized = locale.trim().toLowerCase();
  if (!normalized) return 'zh';
  return normalized.startsWith('zh') ? 'zh' : 'en';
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
  const text = lang === 'en' ? en[key] : zh[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}

export { zh, en, type MessageKey };
