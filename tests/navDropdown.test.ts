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
