/**
 * 界面语言选择与中英字典：语言代码规则、取词、占位符。
 *
 * 这里不重载整个插件；渲染层共用 `t()`，语言判定是纯函数，覆盖这两点即可。
 */
import { describe, expect, it } from 'vitest';
import { detectLanguage, en, t, zh } from '../src/i18n';

describe('detectLanguage：跟随 Obsidian 界面语言', () => {
  it('中文（含简繁）保持中文', () => {
    for (const locale of ['zh', 'zh-cn', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-hant']) {
      expect(detectLanguage(locale)).toBe('zh');
    }
  });

  it('其他语言显示英文', () => {
    for (const locale of ['en', 'en-GB', 'fr', 'de', 'ja', 'ko', 'ru']) {
      expect(detectLanguage(locale)).toBe('en');
    }
  });

  it('读不到语言时回落中文', () => {
    for (const locale of [undefined, null, '', '   ', 42]) {
      expect(detectLanguage(locale)).toBe('zh');
    }
  });
});

describe('字典与取词', () => {
  it('中英字典键完全一致，英文值都非空', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    for (const [key, value] of Object.entries(en)) {
      expect(value.trim(), key).not.toBe('');
    }
  });

  it('按语言取词，并替换占位符', () => {
    expect(t('view.home.title', undefined, 'zh')).toBe('首页');
    expect(t('view.home.title', undefined, 'en')).toBe('Home');
    expect(t('settings.about.version', { version: '0.6.12' }, 'zh')).toBe('版本 0.6.12');
    expect(t('settings.about.version', { version: '0.6.12' }, 'en')).toBe('Version 0.6.12');
  });

  it('导航、外壳、命令、设置标题在英文下没有残留中文', () => {
    const visible = Object.entries(en)
      .filter(([key]) => /^(nav\.|view\.|shell\.|main\.command|main\.ribbon|settings\.heading|ui\.)/.test(key))
      // 英文提示里允许保留中文示例（自然语言日期解析只支持中文），这些不在上述前缀内；
      // editor / settings 的日期提示同理，单独由上面的取词用例覆盖。
      .map(([, value]) => value);
    for (const value of visible) expect(value).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
