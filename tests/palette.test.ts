// @vitest-environment jsdom
/**
 * 0.6.4 配色皮肤：data-tend-palette 属性、data.json 持久化，
 * 以及 styles.css 里六块 Curry token 的逐项核对。
 *
 * 官方 B 是默认值，不写 data-tend-palette，B 的 hex 必须保持原样。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import TendPlugin from '../main';
import {
  PALETTES,
  createDefaultSettings,
  mergeSettings,
  serializeSettings,
  type Palette,
} from '../src/settings';

installDomExtensions();

const manifest = {
  id: 'tend',
  name: 'Tend',
  version: '0.6.7',
  minAppVersion: '1.5.0',
  description: 'Tend palette test',
  author: 'Tend',
  authorUrl: '',
  fundingUrl: '',
  isDesktopOnly: false,
};

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

/** 取第 occurrence 个完全匹配 selector 的规则体（只用于无嵌套的变量块）。 */
function blockOf(selector: string, occurrence = 0): string {
  let index = -1;
  let from = 0;
  for (let i = 0; i <= occurrence; i += 1) {
    index = styles.indexOf(`\n${selector} {`, from);
    if (index < 0) throw new Error(`styles.css 找不到规则：${selector} #${i}`);
    from = index + 1;
  }
  const start = styles.indexOf('{', index) + 1;
  const end = styles.indexOf('}', start);
  return styles.slice(start, end);
}

function varsOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(--tend-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body))) {
    out[match[1]] = match[2].replace(/\s+/g, ' ').trim();
  }
  return out;
}

/** 在全部 .tend-root 规则里找包含指定 token/值的变量块。 */
function findBlockContaining(token: string, value: string): Record<string, string> {
  const re = /\.tend-root(?:\.tend-skin-dark)? \{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(styles))) {
    const vars = varsOf(match[1]);
    if (vars[token] === value) return vars;
  }
  throw new Error(`找不到 ${token}: ${value}`);
}

const light = (slug: Palette): Record<string, string> =>
  varsOf(blockOf(`.tend-root[data-tend-palette="${slug}"]`));
const dark = (slug: Palette): Record<string, string> =>
  varsOf(blockOf(`.tend-root[data-tend-palette="${slug}"].tend-skin-dark`));

const bLight = varsOf(blockOf('.tend-root'));
const bDark = varsOf(blockOf('.tend-root.tend-skin-dark'));
const bLifeLight = findBlockContaining('--tend-life-0', '#efece4');
const bLifeDark = findBlockContaining('--tend-life-0', '#2a2723');

const DAYCOL = 'color-mix(in srgb, var(--tend-accent) 8%, transparent)';
const CAL_ALIASES = {
  '--tend-cal-task': 'var(--tend-accent)',
  '--tend-cal-task-soft': 'var(--tend-accent-soft)',
  '--tend-cal-note': 'var(--tend-amber)',
  '--tend-cal-note-soft': 'var(--tend-amber-soft)',
  '--tend-cal-mile': 'var(--tend-olive)',
  '--tend-cal-mile-soft': 'var(--tend-olive-soft)',
} as const;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('palette: data.json 持久化', () => {
  it('setPalette 通过 saveSettings 把 slug 写入 data.json，重启可还原', async () => {
    const plugin = new TendPlugin(new App() as never, manifest as never);
    expect(plugin.settings.palette).toBe('official');

    await plugin.setPalette('huaqing');
    expect(plugin.settings.palette).toBe('huaqing');
    expect(await plugin.loadData()).toMatchObject({
      palette: 'huaqing',
      skinMode: 'follow',
    });

    // 模拟重启：loadData 走 mergeSettings。
    const restored = mergeSettings(await plugin.loadData());
    expect(restored.palette).toBe('huaqing');
  });

  it('非法 slug 落盘前回落官方 B', async () => {
    const plugin = new TendPlugin(new App() as never, manifest as never);
    await plugin.setPalette('huaqing');
    await plugin.setPalette('ivy' as Palette);
    expect(plugin.settings.palette).toBe('official');
    expect(await plugin.loadData()).toMatchObject({ palette: 'official' });
  });

  it('默认 / 缺失 / 非法 / 显式 official 都保持官方 B', () => {
    for (const raw of [{}, { palette: 'ivy' }, { palette: 42 }, { palette: 'official' }]) {
      const settings = mergeSettings(raw);
      expect(settings.palette).toBe('official');
      expect(serializeSettings(settings).palette).toBe('official');
    }
    for (const slug of PALETTES.slice(1)) {
      const roundTrip = mergeSettings(
        JSON.parse(JSON.stringify(serializeSettings({ ...createDefaultSettings(), palette: slug }))),
      );
      expect(roundTrip.palette).toBe(slug);
    }
  });
});

describe('palette: styles.css 官方 B 不变', () => {
  it('官方 B 浅色 / 深色锁定值仍是 Curry 表里的原值', () => {
    expect(bLight).toMatchObject({
      '--tend-bg': '#fbfaf7',
      '--tend-paper': '#fbfaf7',
      '--tend-card': '#f5f2ea',
      '--tend-accent': '#c2410c',
      '--tend-nowline': 'var(--tend-accent)',
    });
    expect(bDark).toMatchObject({
      '--tend-bg': '#1f1d1a',
      '--tend-paper': '#1f1d1a',
      '--tend-card': '#2c2924',
      '--tend-accent': '#e08a62',
      '--tend-nowline': 'var(--tend-accent)',
    });
    expect(bLifeLight).toMatchObject({
      '--tend-life-0': '#efece4',
      '--tend-life-1': '#f3e2d6',
      '--tend-life-2': '#e4c1ab',
      '--tend-life-3': '#c9885f',
      '--tend-life-4': '#b45309',
    });
    expect(bLifeDark).toMatchObject({
      '--tend-life-0': '#2a2723',
      '--tend-life-1': '#3a2a21',
      '--tend-life-2': '#5a3a28',
      '--tend-life-3': '#8a4a2a',
      '--tend-life-4': '#c2410c',
    });
  });
});

describe('palette: 六块 Curry token', () => {
  it('每块都覆盖官方 B 的全部变量，且只声明 --tend-*（不改布局）', () => {
    const lightKeys = new Set([...Object.keys(bLight), ...Object.keys(bLifeLight)]);
    const darkKeys = new Set([
      ...Object.keys(bDark),
      ...Object.keys(bLifeDark),
      ...Object.keys(bLight),
      ...Object.keys(bLifeLight),
    ]);
    for (const slug of PALETTES.slice(1)) {
      const lightVars = light(slug);
      const darkVars = dark(slug);
      for (const key of lightKeys) expect(lightVars).toHaveProperty(key);
      for (const key of darkKeys) expect(darkVars).toHaveProperty(key);
      for (const body of [blockOf(`.tend-root[data-tend-palette="${slug}"]`), blockOf(`.tend-root[data-tend-palette="${slug}"].tend-skin-dark`)]) {
        for (const decl of body.split(';').map((part) => part.trim()).filter(Boolean)) {
          expect(decl.startsWith('--tend-')).toBe(true);
        }
      }
      // 保持原值的尺寸 / 字体不得被新皮肤改动。
      expect(lightVars['--tend-r']).toBe('8px');
      expect(lightVars['--tend-hero-height']).toBe('54px');
      expect(lightVars['--tend-status-height']).toBe('34px');
      expect(lightVars['--tend-life-cell']).toBe('11px');
      expect(lightVars['--tend-life-gap']).toBe('3px');
    }
  });

  it('花青：浅 / 深锁定值、热力图、四象限、问候、日历别名', () => {
    expect(light('huaqing')).toMatchObject({
      '--tend-bg': '#eef3f8',
      '--tend-paper': '#eef3f8',
      '--tend-panel': '#f7fafc',
      '--tend-card': '#d8e3ee',
      '--tend-accent': '#1f5a86',
      '--tend-accent-ink': '#16466a',
      '--tend-olive': '#5c6d38',
      '--tend-amber': '#9a6208',
      '--tend-sticky-rose-accent': '#a05548',
      '--tend-q1-bg': '#d5e4f0',
      '--tend-q1-line': '#adc5d8',
      '--tend-q2-bg': '#e4eadc',
      '--tend-q2-line': '#d0d8c4',
      '--tend-q3-bg': '#f3ead6',
      '--tend-q3-line': '#e5d6b4',
      '--tend-q4-bg': '#e2eaf2',
      '--tend-q4-line': '#c5d0db',
      '--tend-life-0': '#e4ebf2',
      '--tend-life-1': '#c5d8e8',
      '--tend-life-2': '#7fa8c4',
      '--tend-life-3': '#3d7aa3',
      '--tend-life-4': '#1f5a86',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #d5e4f0 0%, #e2eaf2 32%, #e4eadc 72%, #eef3f8 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(31, 90, 134, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(dark('huaqing')).toMatchObject({
      '--tend-bg': '#141920',
      '--tend-paper': '#141920',
      '--tend-card': '#262e38',
      '--tend-accent': '#7eadd0',
      '--tend-sticky-rose-accent': '#d08980',
      '--tend-q1-bg': '#1a2d3c',
      '--tend-q4-bg': '#212830',
      '--tend-life-0': '#212830',
      '--tend-life-1': '#1a2d3c',
      '--tend-life-2': '#2c4960',
      '--tend-life-3': '#3d7aa3',
      '--tend-life-4': '#7eadd0',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #1a2d3c 0%, #1c2630 32%, #2a3020 72%, #1b2128 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(126, 173, 208, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
  });

  it('青杉：强调与偏黄橄榄可区分，热力图 / 四象限 / 问候跟随青绿', () => {
    const l = light('qingshan');
    const d = dark('qingshan');
    expect(l).toMatchObject({
      '--tend-bg': '#eef5f1',
      '--tend-paper': '#eef5f1',
      '--tend-card': '#d3e3db',
      '--tend-accent': '#14665c',
      '--tend-accent-ink': '#0e4f47',
      '--tend-olive': '#6a7038',
      '--tend-olive-ink': '#53582c',
      '--tend-amber': '#9a6208',
      '--tend-sticky-rose-accent': '#a05548',
      '--tend-q1-bg': '#d4ebe6',
      '--tend-q4-bg': '#deeae4',
      '--tend-life-0': '#e4eee9',
      '--tend-life-1': '#c4ddd7',
      '--tend-life-2': '#7db3ab',
      '--tend-life-3': '#3d8a80',
      '--tend-life-4': '#14665c',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #d4ebe6 0%, #deeae4 32%, #e8ebda 72%, #eef5f1 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(20, 102, 92, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(d).toMatchObject({
      '--tend-bg': '#131916',
      '--tend-paper': '#131916',
      '--tend-card': '#252e29',
      '--tend-accent': '#6fbfb4',
      '--tend-olive': '#b3b86e',
      '--tend-olive-ink': '#c4c882',
      '--tend-sticky-rose-accent': '#d08980',
      '--tend-q1-bg': '#17332e',
      '--tend-life-0': '#202824',
      '--tend-life-1': '#17332e',
      '--tend-life-2': '#2a524c',
      '--tend-life-3': '#3d8a80',
      '--tend-life-4': '#6fbfb4',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #17332e 0%, #1a2621 32%, #2c3020 72%, #1a221e 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(111, 191, 180, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    // 青杉橄榄偏黄绿，不能和青绿强调同色；浅深两套都必须如此。
    expect(l['--tend-olive']).not.toBe(l['--tend-accent']);
    expect(d['--tend-olive']).not.toBe(d['--tend-accent']);
  });

  it('黛紫：浅 / 深锁定值、热力图、四象限、问候、日历别名', () => {
    expect(light('daizi')).toMatchObject({
      '--tend-bg': '#f2f0f6',
      '--tend-paper': '#f2f0f6',
      '--tend-card': '#ddd7eb',
      '--tend-accent': '#5a4580',
      '--tend-accent-ink': '#46356c',
      '--tend-olive': '#5c6d38',
      '--tend-amber': '#9a6208',
      '--tend-sticky-rose-accent': '#a05548',
      '--tend-q1-bg': '#e4def0',
      '--tend-q4-bg': '#e7e3f0',
      '--tend-life-0': '#eae6f2',
      '--tend-life-1': '#d4cce4',
      '--tend-life-2': '#a899c4',
      '--tend-life-3': '#7a68a0',
      '--tend-life-4': '#5a4580',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #e4def0 0%, #e7e3f0 32%, #e4eadc 72%, #f2f0f6 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(90, 69, 128, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(dark('daizi')).toMatchObject({
      '--tend-bg': '#17141d',
      '--tend-paper': '#17141d',
      '--tend-card': '#2c2735',
      '--tend-accent': '#b5a4d6',
      '--tend-sticky-rose-accent': '#d08980',
      '--tend-q1-bg': '#2a2340',
      '--tend-q4-bg': '#26222e',
      '--tend-life-0': '#26222e',
      '--tend-life-1': '#2a2340',
      '--tend-life-2': '#43366a',
      '--tend-life-3': '#7a68a0',
      '--tend-life-4': '#b5a4d6',
      '--tend-greet-grad':
        'radial-gradient(120% 95% at 100% 0%, #2a2340 0%, #221e2c 32%, #2a3020 72%, #1f1b27 100%)',
      '--tend-daycol': DAYCOL,
      '--tend-daycol-fallback': 'rgba(181, 164, 214, 0.08)',
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
  });

  it('新皮肤的玫瑰便签不复用陶土 / 官方 B 深色玫瑰强调', () => {
    for (const slug of PALETTES.slice(1)) {
      expect(light(slug)['--tend-sticky-rose-accent']).not.toBe('#c2410c');
      expect(dark(slug)['--tend-sticky-rose-accent']).not.toBe('#c2410c');
      expect(dark(slug)['--tend-sticky-rose-accent']).not.toBe('#e08a62');
      expect(light(slug)['--tend-sticky-rose']).not.toBe('#f8e3db');
    }
  });

  it('选择器特异度：浅色压过 B，深色压过 B 的深色与后段 life 定义', () => {
    const lightSel = '.tend-root[data-tend-palette="huaqing"]';
    const darkSel = `${lightSel}.tend-skin-dark`;
    expect(styles).toContain(`\n${lightSel} {`);
    expect(styles).toContain(`\n${darkSel} {`);
    // 浅色 palette 规则必须位于后段 life 的 .tend-root 之后，才能在层叠中覆盖。
    expect(styles.lastIndexOf(lightSel)).toBeGreaterThan(
      styles.lastIndexOf('--tend-life-0: #efece4'),
    );
    expect(styles.lastIndexOf(darkSel)).toBeGreaterThan(
      styles.lastIndexOf('--tend-life-4: #c2410c'),
    );
  });
});
