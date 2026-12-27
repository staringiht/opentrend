// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mountTendShell, type TendShell } from '../src/shell';
import { VIEWS } from '../src/router';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import { createDefaultSettings } from '../src/settings';

const stylesheet = readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');

/** 取出某个选择器开头的第一条规则体（只用于本文件里这些扁平规则）。 */
function ruleBody(selector: string): string {
  const pattern = new RegExp(
    // 选择器后可跟空白，再跟 {，取到第一个 }，正则不跨规则
    `${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`,
  );
  const match = pattern.exec(stylesheet);
  expect(match, `styles.css 里找不到规则：${selector}`).not.toBeNull();
  return match![1].replace(/\s+/g, ' ');
}

function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const chunk of body.split(';')) {
    const index = chunk.indexOf(':');
    if (index < 0) continue;
    const property = chunk.slice(0, index).trim();
    const value = chunk.slice(index + 1).trim();
    if (property) map.set(property, value);
  }
  return map;
}

const itemRule = () => declarations(ruleBody('.tend-root .tend-nav-item'));

describe('顶栏二级下拉：按原型左对齐 + 条目高度', () => {
  it('条目从左侧排，不被宿主 button 居中', () => {
    const rule = itemRule();
    expect(rule.get('justify-content')).toBe('flex-start');
    expect(rule.get('text-align')).toBe('left');
    expect(rule.get('appearance')).toBe('none');
    expect(rule.get('-webkit-appearance')).toBe('none');
    expect(rule.get('justify-content')).not.toContain('center');
    expect(rule.get('align-items')).toBe('center');
    expect(rule.get('gap')).toBe('9px');
  });

  it('条目保留原型 7px 8px 内边距，并显式清掉宿主的高度/行高/底色/描边', () => {
    const rule = itemRule();
    expect(rule.get('padding')).toBe('7px 8px');
    expect(rule.get('height')).toBe('auto');
    expect(rule.get('min-height')).toBe('0');
    expect(rule.get('line-height')).toBe('normal');
    // 未选中项没有独立卡片：底色和 inset 阴影都清掉，选中项下面单独补回
    expect(rule.get('background')).toBe('none');
    expect(rule.get('box-shadow')).toBe('none');
    expect(rule.get('border')).toBe('0');
  });

  it('图标 26×26 圆角 7，标题/副标题字号行高与原型一致', () => {
    expect(itemRule().get('gap')).toBe('9px');

    const icon = declarations(ruleBody('.tend-root .tend-nav-ico'));
    expect(icon.get('width')).toBe('26px');
    expect(icon.get('height')).toBe('26px');
    expect(icon.get('border-radius')).toBe('7px');

    const title = declarations(ruleBody('.tend-root .tend-nav-title'));
    expect(title.get('font-size')).toBe('13px');
    expect(title.get('line-height')).toBe('1.35');

    const hint = declarations(ruleBody('.tend-root .tend-nav-hint'));
    expect(hint.get('font-size')).toBe('11px');
    expect(hint.get('line-height')).toBe('1.3');
    expect(hint.get('margin-top')).toBe('1px');
  });

  it('未选中项不上卡片底，只有 .tend-on 保留 card 背景与 2px 强调条', () => {
    const hover = declarations(ruleBody('.tend-root .tend-nav-item:hover'));
    expect(hover.get('box-shadow')).toBe('none');

    const on = declarations(ruleBody('.tend-root .tend-nav-item.tend-on'));
    expect(on.get('background')).toBe('var(--tend-card)');
    expect(on.get('box-shadow')).toBe('inset 2px 0 0 var(--tend-accent)');
  });

  it('结构：每项都是 图标 → 文本（标题在前、副标题在后）', () => {
    const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' };
    const host: TendPluginHost = {
      settings,
      repository: {} as TendRepository,
      getVersion: () => '0.6.7',
      getStorageLabel: () => '存储：Tend',
      setSkinMode: async () => {},
      setLastView: async () => {},
      setRootFolder: async () => {},
      setTasksCompat: async () => {},
      setNickname: async () => {},
      setMotto: async () => {},
      subscribe: () => () => {},
    };
    const container = createDiv();
    document.body.appendChild(container);
    let shell: TendShell | null = null;
    try {
      shell = mountTendShell({ container, host, doc: document });
      const items = [...container.querySelectorAll<HTMLButtonElement>('.tend-nav-item')];
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        const [first, second] = [...item.children];
        expect(first?.classList.contains('tend-nav-ico')).toBe(true);
        expect(second?.classList.contains('tend-nav-text')).toBe(true);
        const text = second as HTMLElement;
        const title = text.querySelector('.tend-nav-title');
        const hint = text.querySelector('.tend-nav-hint');
        expect(title).not.toBeNull();
        expect(hint).not.toBeNull();
        expect(title!.compareDocumentPosition(hint!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    } finally {
      shell?.destroy();
      container.remove();
    }
  });
});

describe('顶栏二级下拉：home 项叫「小便签」，页面标题仍是「首页」', () => {
  /** 挂一个只够壳用的宿主。 */
  function mountShell(): { shell: TendShell; container: HTMLElement } {
    const host: TendPluginHost = {
      settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' },
      repository: {} as TendRepository,
      getVersion: () => '0.6.7',
      getStorageLabel: () => '存储：Tend',
      setSkinMode: async () => {},
      setLastView: async () => {},
      setRootFolder: async () => {},
      setTasksCompat: async () => {},
      setNickname: async () => {},
      setMotto: async () => {},
      subscribe: () => () => {},
    };
    const container = createDiv();
    document.body.appendChild(container);
    const shell = mountTendShell({ container, host, doc: document });
    return { shell, container };
  }

  it('下拉 home 项的标题是「小便签」，副标题仍是「随手记下灵感」', () => {
    const { shell, container } = mountShell();
    try {
      const item = container.querySelector<HTMLElement>('.tend-nav-item[data-tend-view="home"]');
      expect(item).not.toBeNull();
      expect(item!.querySelector('.tend-nav-title')?.textContent).toBe('小便签');
      expect(item!.querySelector('.tend-nav-hint')?.textContent).toBe('随手记下灵感');
    } finally {
      shell.destroy();
      container.remove();
    }
  });

  it('页面标题（顶栏 h1）仍是「首页」，不跟着下拉项改名', () => {
    const { shell, container } = mountShell();
    try {
      expect(container.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe('首页');
      // 切走再切回，页面标题还是「首页」
      shell.setView('todo');
      shell.setView('home');
      expect(container.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe('首页');
    } finally {
      shell.destroy();
      container.remove();
    }
  });

  it('其它视图的下拉项没有 navTitle 时回退到页面标题', () => {
    const { shell, container } = mountShell();
    try {
      for (const view of VIEWS) {
        if (view.id === 'home') continue;
        const item = container.querySelector<HTMLElement>(
          `.tend-nav-item[data-tend-view="${view.id}"]`,
        );
        expect(item?.querySelector('.tend-nav-title')?.textContent, view.id).toBe(view.title);
      }
    } finally {
      shell.destroy();
      container.remove();
    }
  });
});

describe('顶栏闲置分组按钮：压住宿主 button 的芯片描边', () => {
  const gbtnRule = () => declarations(ruleBody('.tend-root .tend-gbtn'));

  it('闲置时清掉 appearance / 阴影 / 描边 / 底色', () => {
    const rule = gbtnRule();
    expect(rule.get('appearance')).toBe('none');
    expect(rule.get('-webkit-appearance')).toBe('none');
    expect(rule.get('box-shadow')).toBe('none');
    expect(rule.get('border')).toBe('0');
    expect(rule.get('background')).toBe('none');
  });

  it('保留原型尺寸：高 32 / 内边距 0 11px / 字号 13 / 圆角 7', () => {
    const rule = gbtnRule();
    expect(rule.get('height')).toBe('32px');
    expect(rule.get('padding')).toBe('0 11px');
    expect(rule.get('font-size')).toBe('13px');
    expect(rule.get('border-radius')).toBe('7px');
  });

  it('hover、展开、当前组各自补回底色，且不重新引入阴影', () => {
    const hover = declarations(ruleBody('.tend-root .tend-gbtn:hover'));
    expect(hover.get('background')).toBe('var(--tend-panel2)');
    expect(hover.get('box-shadow')).toBe('none');

    const expanded = declarations(ruleBody('.tend-root .tend-gbtn[aria-expanded="true"]'));
    expect(expanded.get('background')).toBe('var(--tend-panel2)');
    expect(expanded.get('box-shadow')).toBe('none');

    const on = declarations(ruleBody('.tend-root .tend-gbtn.tend-on'));
    expect(on.get('background')).toBe('var(--tend-accent-soft)');
    expect(on.get('box-shadow')).toBe('none');
  });
});

describe('顶栏分组按钮选中态：只保留下划线，去掉底色与方框', () => {
  interface ParsedRule {
    selectors: string[];
    body: string;
    index: number;
  }

  function parseRules(): ParsedRule[] {
    // 用等长空白替换注释，避免注释里的文字干扰选择器解析。
    const clean = stylesheet.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
      comment.replace(/[^\n]/g, ' '),
    );
    const rules: ParsedRule[] = [];
    const pattern = /([^{}]+)\{([^{}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(clean)) !== null) {
      const prelude = match[1].trim();
      if (!prelude || prelude.startsWith('@')) continue;
      rules.push({
        selectors: prelude
          .split(',')
          .map((selector) => selector.trim().replace(/\s+/g, ' '))
          .filter(Boolean),
        body: match[2],
        index: match.index,
      });
    }
    return rules;
  }

  const rules = parseRules();
  const classicRule = rules.find((rule) =>
    rule.selectors.some(
      (selector) =>
        selector.includes('[data-tend-palette="classic"]') &&
        selector.endsWith('.tend-gbtn.tend-on'),
    ),
  );
  const overrideRule = rules.find((rule) =>
    rule.selectors.includes('.tend-root[data-tend-palette] .tend-gbtn.tend-on'),
  );

  it('存在压过 classic 的分组选中态覆盖规则，底色透明且无阴影', () => {
    expect(classicRule).toBeDefined();
    expect(overrideRule).toBeDefined();
    expect(overrideRule!.index).toBeGreaterThan(classicRule!.index);
    expect(overrideRule!.selectors).toEqual(
      expect.arrayContaining([
        '.tend-root[data-tend-palette] .tend-gbtn.tend-on',
        '.tend-root[data-tend-palette] .tend-gbtn.tend-on:hover',
        '.tend-root[data-tend-palette] .tend-gbtn.tend-on:focus',
        '.tend-root[data-tend-palette] .tend-gbtn.tend-on:active',
      ]),
    );
    const override = declarations(overrideRule!.body);
    expect(override.get('background')).toBe('transparent');
    expect(override.get('box-shadow')).toBe('none');
    expect(override.get('border-color')).toBe('transparent');
  });

  it('选中态底部下划线 ::after 仍保留', () => {
    const afterRule = rules.find((rule) =>
      rule.selectors.some((selector) =>
        selector.endsWith('.tend-gbtn.tend-on::after'),
      ),
    );
    expect(afterRule).toBeDefined();
    const after = declarations(afterRule!.body);
    expect(after.get('content')).toBe('""');
    expect(after.get('bottom')).toBe('0');
    expect(after.get('background')).toBe('var(--tend-accent)');
  });

  it('鼠标聚焦与按下不出现方框或底色', () => {
    const mouseFocus = rules.find((rule) =>
      rule.selectors.includes('.tend-root .tend-gbtn:focus:not(:focus-visible)'),
    );
    expect(mouseFocus).toBeDefined();
    const focus = declarations(mouseFocus!.body);
    expect(focus.get('outline')).toBe('none');
    expect(focus.get('box-shadow')).toBe('none');
    expect(focus.get('background')).toBe('transparent');

    const active = rules.find((rule) =>
      rule.selectors.includes('.tend-root .tend-gbtn:active'),
    );
    expect(active).toBeDefined();
    const activeDecl = declarations(active!.body);
    expect(activeDecl.get('outline')).toBe('none');
    expect(activeDecl.get('box-shadow')).toBe('none');
    expect(activeDecl.get('background')).toBe('transparent');
  });

  it('键盘 :focus-visible 改用底部下划线而非方形外框', () => {
    const focusVisibleRules = rules.filter((rule) =>
      rule.selectors.includes('.tend-root .tend-gbtn:focus-visible'),
    );
    expect(focusVisibleRules.length).toBeGreaterThan(0);
    const latest = declarations(focusVisibleRules[focusVisibleRules.length - 1].body);
    expect(latest.get('outline')).toBe('none');
    expect(latest.get('box-shadow')).toBe('none');

    const focusAfter = rules.find((rule) =>
      rule.selectors.includes('.tend-root .tend-gbtn:focus-visible::after'),
    );
    expect(focusAfter).toBeDefined();
    const after = declarations(focusAfter!.body);
    expect(after.get('content')).toBe('""');
    expect(after.get('bottom')).toBe('0');
    expect(after.get('background')).toBe('var(--tend-accent)');
  });

  it('新增分组按钮规则不使用 !important', () => {
    const gbtnRules = rules.filter(
      (rule) =>
        classicRule !== undefined &&
        rule.index > classicRule.index &&
        rule.selectors.some((selector) => selector.includes('.tend-gbtn')),
    );
    expect(gbtnRules.length).toBeGreaterThan(0);
    for (const rule of gbtnRules) {
      expect(rule.body, rule.selectors.join(', ')).not.toContain('!important');
    }
  });
});
