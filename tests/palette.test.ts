// @vitest-environment jsdom
/**
 * 0.6.4 配色皮肤：data-tend-palette 属性、data.json 持久化，
 * 以及 styles.css 里六块 Curry token 的逐项核对。
 *
 * 暖纸是默认值，不写 data-tend-palette，暖纸的 hex 必须保持原样。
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
  '--tend-cal-note': 'var(--tend-rdx-q3-11)',
  '--tend-cal-note-soft': 'var(--tend-rdx-q3-3)',
  '--tend-cal-mile': 'var(--tend-rdx-ok-11)',
  '--tend-cal-mile-soft': 'var(--tend-rdx-ok-3)',
} as const;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('palette: data.json 持久化', () => {
  it('setPalette 通过 saveSettings 把 slug 写入 data.json，重启可还原', async () => {
    const plugin = new TendPlugin(new App() as never, manifest);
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

  it('非法 slug 落盘前回落暖纸', async () => {
    const plugin = new TendPlugin(new App() as never, manifest);
    await plugin.setPalette('huaqing');
    await plugin.setPalette('ivy' as Palette);
    expect(plugin.settings.palette).toBe('official');
    expect(await plugin.loadData()).toMatchObject({ palette: 'official' });
  });

  it('默认 / 缺失 / 非法 / 显式 official 都保持暖纸', () => {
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

describe('palette: styles.css 暖纸 0.7.5 token', () => {
  it('暖纸浅色 / 深色符合 shadcn Stone 75° + 半透明深色细边 + AA 对比度', () => {
    expect(bLight).toMatchObject({
      '--tend-bg': '#faf9f6',
      '--tend-paper': '#faf9f6',
      '--tend-panel': '#ffffff',
      '--tend-card': '#ece8e0',
      '--tend-faint': '#6b655e',
      '--tend-accent': '#c2410c',
      '--tend-nowline': 'var(--tend-accent)',
      '--tend-hero-height': '44px',
      '--tend-status-height': '26px',
    });
    expect(bDark).toMatchObject({
      '--tend-bg': '#181715',
      '--tend-paper': '#181715',
      '--tend-panel': '#201e1c',
      '--tend-card': '#2f2c28',
      '--tend-line': 'rgba(255, 255, 255, 0.1)',
      '--tend-faint': '#a19b92',
      '--tend-accent': '#ea8c61',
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

describe('palette: 六套 0.7.5 配色 token', () => {
  it('每块都覆盖暖纸的全部变量，且只声明 --tend-*（不改布局）', () => {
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
      // 保持紧凑壳层尺寸与热力图格子尺寸一致。
      expect(lightVars['--tend-r']).toBe('8px');
      expect(lightVars['--tend-hero-height']).toBe('44px');
      expect(lightVars['--tend-status-height']).toBe('26px');
      expect(lightVars['--tend-life-cell']).toBe('11px');
      expect(lightVars['--tend-life-gap']).toBe('3px');
    }
  });

  it('花青：浅 / 深 shadcn Slate-Porcelain + 矿蓝强调 + Cool Mineral 语义', () => {
    expect(light('huaqing')).toMatchObject({
      '--tend-bg': '#f7f9fc',
      '--tend-paper': '#f7f9fc',
      '--tend-panel': '#ffffff',
      '--tend-card': '#e5edf5',
      '--tend-faint': '#5c6a7a',
      '--tend-accent': '#1d5d96',
      '--tend-accent-ink': '#144470',
      '--tend-olive': '#566b34',
      '--tend-amber': '#945d07',
      '--tend-life-0': '#eaeff5',
      '--tend-life-4': '#1d5d96',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(dark('huaqing')).toMatchObject({
      '--tend-bg': '#13171d',
      '--tend-paper': '#13171d',
      '--tend-card': '#28313d',
      '--tend-line': 'rgba(255, 255, 255, 0.1)',
      '--tend-faint': '#95a5b8',
      '--tend-accent': '#7cb4e8',
      '--tend-life-0': '#212832',
      '--tend-life-4': '#7cb4e8',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
  });

  it('青杉：强调与偏黄橄榄可区分，Botanical Calm 语义', () => {
    const l = light('qingshan');
    const d = dark('qingshan');
    expect(l).toMatchObject({
      '--tend-bg': '#f6faf8',
      '--tend-paper': '#f6faf8',
      '--tend-card': '#e3ede8',
      '--tend-faint': '#586a61',
      '--tend-accent': '#0f6e62',
      '--tend-accent-ink': '#0a4f46',
      '--tend-olive': '#68732d',
      '--tend-amber': '#945d07',
      '--tend-life-0': '#e8f0ec',
      '--tend-life-4': '#0f6e62',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(d).toMatchObject({
      '--tend-bg': '#121815',
      '--tend-paper': '#121815',
      '--tend-card': '#26322c',
      '--tend-line': 'rgba(255, 255, 255, 0.1)',
      '--tend-faint': '#93a89d',
      '--tend-accent': '#6cc9bc',
      '--tend-olive': '#b6c26e',
      '--tend-life-0': '#1f2924',
      '--tend-life-4': '#6cc9bc',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    // 青杉橄榄偏黄绿，不能和青绿强调同色；浅深两套都必须如此。
    expect(l['--tend-olive']).not.toBe(l['--tend-accent']);
    expect(d['--tend-olive']).not.toBe(d['--tend-accent']);
  });

  it('黛紫：回归烟紫主色（shadcn Iris-Zinc + Studio Plum 语义）', () => {
    expect(light('daizi')).toMatchObject({
      '--tend-bg': '#f8f7fb',
      '--tend-paper': '#f8f7fb',
      '--tend-card': '#e8e3f2',
      '--tend-faint': '#655d78',
      '--tend-accent': '#6847a8',
      '--tend-accent-ink': '#4d3185',
      '--tend-olive': '#566b34',
      '--tend-amber': '#945d07',
      '--tend-life-0': '#efecf5',
      '--tend-life-4': '#6847a8',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
    expect(dark('daizi')).toMatchObject({
      '--tend-bg': '#16141c',
      '--tend-paper': '#16141c',
      '--tend-card': '#2d283a',
      '--tend-line': 'rgba(255, 255, 255, 0.1)',
      '--tend-faint': '#a197b8',
      '--tend-accent': '#b093eb',
      '--tend-life-0': '#252130',
      '--tend-life-4': '#b093eb',
      '--tend-daycol': DAYCOL,
      '--tend-nowline': 'var(--tend-accent)',
      ...CAL_ALIASES,
    });
  });

  it('native：跟随 Obsidian 原生变量，主色回退 shadcn Blue（无紫色）', () => {
    expect(light('native')).toMatchObject({
      '--tend-bg': 'var(--background-primary, #ffffff)',
      '--tend-accent': 'var(--interactive-accent, #2563eb)',
      '--tend-accent-ink': 'var(--text-accent, #1d4ed8)',
      ...CAL_ALIASES,
    });
    expect(dark('native')).toMatchObject({
      '--tend-bg': 'var(--background-primary, #141517)',
      '--tend-accent': 'var(--interactive-accent, #60a5fa)',
      '--tend-accent-ink': 'var(--text-accent, #93c5fd)',
      ...CAL_ALIASES,
    });
  });

  it('新皮肤的玫瑰便签不复用陶土 / 暖纸深色玫瑰强调', () => {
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
