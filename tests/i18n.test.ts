/**
 * 界面语言选择与 12 种语言字典：语言代码规则、取词、占位符、繁体不是简体。
 *
 * 这里不重载整个插件；渲染层共用 `t()`，语言判定是纯函数，覆盖这两点即可。
 */
import { describe, expect, it } from 'vitest';
import { PALETTES } from '../src/settings';
import {
  de,
  detectLanguage,
  en,
  es,
  fr,
  it as italian,
  ja,
  ko,
  ptBR,
  ru,
  t,
  tr,
  zh,
  zhTW,
  type Language,
  type MessageKey,
} from '../src/i18n';

const DICTIONARIES: Record<Language, Record<MessageKey, string>> = {
  zh,
  'zh-TW': zhTW,
  en,
  tr,
  de,
  fr,
  es,
  ja,
  ru,
  it: italian,
  'pt-BR': ptBR,
  ko,
};

const ALL_LANGUAGES = Object.keys(DICTIONARIES) as Language[];

function placeholders(value: string): string[] {
  return (value.match(/\{(\w+)\}/g) ?? []).sort();
}

describe('detectLanguage：跟随 Obsidian 界面语言', () => {
  it('English / Turkish / German / French / Spanish / Japanese / Russian / Italian / Korean 含地区代码', () => {
    const cases: Array<[string, Language]> = [
      ['en', 'en'],
      ['en-GB', 'en'],
      ['en_US', 'en'],
      ['tr', 'tr'],
      ['tr-TR', 'tr'],
      ['de', 'de'],
      ['de-AT', 'de'],
      ['fr', 'fr'],
      ['fr-CA', 'fr'],
      ['es', 'es'],
      ['es-MX', 'es'],
      ['ja', 'ja'],
      ['ja-JP', 'ja'],
      ['ru', 'ru'],
      ['ru-RU', 'ru'],
      ['it', 'it'],
      ['it-IT', 'it'],
      ['ko', 'ko'],
      ['ko-KR', 'ko'],
    ];
    for (const [locale, expected] of cases) expect(detectLanguage(locale), locale).toBe(expected);
  });

  it('简体中文：zh、zh-CN、zh-SG、zh-Hans；繁体中文：zh-TW、zh-HK、zh-MO、zh-Hant', () => {
    for (const locale of ['zh', 'zh-CN', 'zh-cn', 'zh-SG', 'zh-Hans', 'zh-Hans-CN']) {
      expect(detectLanguage(locale), locale).toBe('zh');
    }
    for (const locale of ['zh-TW', 'zh-tw', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW']) {
      expect(detectLanguage(locale), locale).toBe('zh-TW');
    }
  });

  it('巴西葡萄牙语：pt、pt-BR；pt-PT 按未点名语言显示英文', () => {
    for (const locale of ['pt', 'pt-BR', 'pt-br']) expect(detectLanguage(locale), locale).toBe('pt-BR');
    expect(detectLanguage('pt-PT')).toBe('en');
  });

  it('未列出的语言显示英文', () => {
    for (const locale of ['nl', 'sv-SE', 'pl', 'zh-XX', 'xx']) {
      expect(detectLanguage(locale), locale).toBe('en');
    }
  });

  it('读不到语言时回落简体中文', () => {
    for (const locale of [undefined, null, '', '   ', 42, {}]) {
      expect(detectLanguage(locale)).toBe('zh');
    }
  });
});

describe('12 种语言字典完整性', () => {
  it('12 种语言键完全一致，值都非空且没有换行', () => {
    const keys = Object.keys(zh).sort();
    for (const lang of ALL_LANGUAGES) {
      const dict = DICTIONARIES[lang];
      expect(Object.keys(dict).sort(), lang).toEqual(keys);
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim(), `${lang}:${key}`).not.toBe('');
        expect(value, `${lang}:${key}`).not.toMatch(/[\r\n]/);
      }
    }
  });

  it('占位符落在中英模板允许的集合内，不会漏掉 {name} / {count}', () => {
    for (const lang of ALL_LANGUAGES) {
      for (const key of Object.keys(zh) as MessageKey[]) {
        const enSet = new Set(placeholders(en[key]));
        const zhSet = new Set(placeholders(zh[key]));
        const common = [...enSet].filter((name) => zhSet.has(name));
        const union = new Set([...enSet, ...zhSet]);
        const got = new Set(placeholders(DICTIONARIES[lang][key]));
        for (const name of common) expect(got.has(name), `${lang}:${key} 缺少 ${name}`).toBe(true);
        for (const name of got) expect(union.has(name), `${lang}:${key} 多出 ${name}`).toBe(true);
      }
    }
  });

  it('每种语言都有独立的固定文案（不是整份英文或整份简体）', () => {
    for (const lang of ALL_LANGUAGES) {
      const dict = DICTIONARIES[lang];
      if (lang !== 'en') {
        const englishMatches = Object.keys(zh).filter(
          (key) => dict[key as MessageKey] === en[key as MessageKey],
        );
        // 允许品牌、格式模板和月份缩写相同；但整份字典不能有大量英文原样残留。
        expect(englishMatches.length, lang).toBeLessThan(80);
      }
      if (lang !== 'zh' && lang !== 'zh-TW') {
        const chineseMatches = Object.keys(zh).filter(
          (key) => /[\u4e00-\u9fff]/.test(dict[key as MessageKey]) && dict[key as MessageKey] === zh[key as MessageKey],
        );
        // 日期提示里允许举中文例子，但不能整段照抄中文界面。
        expect(chineseMatches.length, lang).toBeLessThan(60);
      }
    }
  });

  it('繁体中文显示繁体，不再是简体', () => {
    expect(t('view.home.title', undefined, 'zh-TW')).not.toBe(t('view.home.title', undefined, 'zh'));
    expect(t('common.save', undefined, 'zh-TW')).toBe('儲存');
    expect(t('settings.heading.appearance', undefined, 'zh-TW')).toContain('外觀');
    expect(t('view.week.title', undefined, 'zh-TW')).not.toContain('周');

    const simplifiedOnly = /[设项视删确认关闭发这为与数据网络资载择务动变单击]/;
    for (const [key, value] of Object.entries(zhTW)) {
      // `#项目/<slug>` 是写进库文件的固定语法，必须保持原样，不算简体残留。
      const copy = value.replace(/#项目/g, '');
      expect(simplifiedOnly.test(copy), `zh-TW:${key} => ${value}`).toBe(false);
    }
  });

  it('6 套配色显示名：中文与英文新标签，内部 slug 不变，旧名称不再出现', () => {
    expect(PALETTES).toEqual(['official', 'huaqing', 'qingshan', 'daizi', 'classic', 'native']);
    expect(
      PALETTES.map((slug) => DICTIONARIES.zh[`palette.${slug}` as MessageKey]),
    ).toEqual(['暖纸', '花青', '青杉', '黛紫', '经典', '原生']);
    expect(
      PALETTES.map((slug) => DICTIONARIES.en[`palette.${slug}` as MessageKey]),
    ).toEqual(['Warm Paper', 'Huaqing', 'Qingshan', 'Daizi', 'Classic', 'Native']);
    for (const lang of ALL_LANGUAGES) {
      const labels = PALETTES.map((slug) => DICTIONARIES[lang][`palette.${slug}` as MessageKey]);
      for (const label of labels) {
        expect(label.trim(), lang).not.toBe('');
        expect(label, lang).not.toMatch(/[\r\n]/);
        expect(label, lang).not.toBe('classic');
        expect(label, lang).not.toMatch(
          /Official B|官方 B|Obsidian Native|Obsidian Nativ|Obsidian Nativo|Nativo de Obsidian|Obsidian ネイティブ|Obsidian 기본|Obsidian Yerel|Тема Obsidian|跟随 Obsidian|跟隨 Obsidian/,
        );
      }
    }
  });

  it('四象限标题按钮文案键在 12 种语言都齐全且状态切换文案不同', () => {
    const keys: MessageKey[] = [
      'todo.action.minimizeQuadrant',
      'todo.action.maximizeQuadrant',
      'todo.action.hideCompleted',
      'todo.action.showCompleted',
    ];
    for (const lang of ALL_LANGUAGES) {
      for (const key of keys) {
        expect(DICTIONARIES[lang][key].trim(), `${lang}:${key}`).not.toBe('');
        expect(DICTIONARIES[lang][key], `${lang}:${key}`).not.toMatch(/[\r\n]/);
      }
      expect(DICTIONARIES[lang]['todo.action.minimizeQuadrant']).not.toBe(
        DICTIONARIES[lang]['todo.action.maximizeQuadrant'],
      );
      expect(DICTIONARIES[lang]['todo.action.hideCompleted']).not.toBe(
        DICTIONARIES[lang]['todo.action.showCompleted'],
      );
    }
    expect(t('todo.action.minimizeQuadrant', undefined, 'zh')).toBe('最小化象限');
    expect(t('todo.action.maximizeQuadrant', undefined, 'en')).toBe('Maximize quadrant');
    expect(t('todo.action.hideCompleted', undefined, 'zh-TW')).toBe('隱藏已完成任務');
    expect(t('todo.action.showCompleted', undefined, 'ja')).toBe('完了したタスクを表示');
  });

  it('自定义任务类型文案键在 12 种语言都齐全且非空', () => {
    const keys: MessageKey[] = [
      'editor.taskType',
      'editor.taskTypePlaceholder',
      'editor.taskTypeNone',
      'editor.taskTypeCustom',
      'editor.taskTypeHint',
    ];
    for (const lang of ALL_LANGUAGES) {
      for (const key of keys) {
        expect(DICTIONARIES[lang][key].trim(), `${lang}:${key}`).not.toBe('');
        expect(DICTIONARIES[lang][key], `${lang}:${key}`).not.toMatch(/[\r\n]/);
      }
    }
  });

  it('按语言取词，并替换占位符', () => {
    expect(t('view.home.title', undefined, 'zh')).toBe('首页');
    expect(t('view.home.title', undefined, 'en')).toBe('Home');
    expect(t('view.home.title', undefined, 'de')).toBe('Start');
    expect(t('view.home.title', undefined, 'ja')).toBe('ホーム');
    expect(t('settings.about.version', { version: '0.6.13' }, 'zh')).toBe('版本 0.6.13');
    expect(t('settings.about.version', { version: '0.6.13' }, 'en')).toBe('Version 0.6.13');
    expect(t('settings.about.version', { version: '0.6.13' }, 'tr')).toContain('0.6.13');
  });

  it('英文界面没有残留中文（日期提示里的中文示例单独放行）', () => {
    const visible = Object.entries(en)
      .filter(([key]) =>
        /^(nav\.|view\.|shell\.|main\.command|main\.ribbon|settings\.heading|ui\.)/.test(key),
      )
      .map(([, value]) => value);
    for (const value of visible) expect(value).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
