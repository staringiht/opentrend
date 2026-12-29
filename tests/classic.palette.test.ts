// @vitest-environment jsdom
/**
 * classic 配色皮肤（0.7）：
 * - 接到现有 palette 设置与顶栏 / 设置页切换，不另做开关；
 * - 名称按语言本地化（经典等），不出现 Operon；
 * - 强调色蓝 #3f84a8，选中色蓝 #397ef4；
 * - 默认仍是暖纸，花青 / 青杉 / 黛紫保留；
 * - classic 首页仍用四象限强调色，不用粉色；左上角标志可仍是粉色。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PALETTES,
  createDefaultSettings,
  mergeSettings,
  normalizePalette,
  paletteLabel,
  serializeSettings,
  type TendSettings,
} from '../src/settings';
import { applyPalette } from '../src/skin';
import { mountTendShell, type TendShell } from '../src/shell';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import { en, t, zh } from '../src/i18n';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

function block(selector: string): string {
  const index = styles.indexOf(`\n${selector} {`);
  if (index < 0) throw new Error(`找不到规则：${selector}`);
  const start = styles.indexOf('{', index) + 1;
  const end = styles.indexOf('}', start);
  return styles.slice(start, end);
}

function ruleFrom(marker: string): string {
  const index = styles.indexOf(marker);
  if (index < 0) throw new Error(`找不到规则：${marker}`);
  const start = styles.indexOf('{', index) + 1;
  const end = styles.indexOf('}', start);
  return styles.slice(start, end);
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('classic 配色：设置与界面名称', () => {
  it('classic 接入现有 palette；默认仍是暖纸，原有配色都保留', () => {
    expect(PALETTES).toEqual(['official', 'huaqing', 'qingshan', 'daizi', 'classic', 'native']);
    expect(createDefaultSettings().palette).toBe('official');
    expect(normalizePalette('classic')).toBe('classic');
    expect(mergeSettings({ palette: 'classic' }).palette).toBe('classic');
    expect(serializeSettings({ ...createDefaultSettings(), palette: 'classic' }).palette).toBe(
      'classic',
    );
  });

  it('界面名称是 经典 / Classic 等本地化名称，不是 Operon；12 种语言都不出现 Operon', () => {
    expect(paletteLabel('classic')).toBe('经典');
    const expected = {
      zh: '经典',
      'zh-TW': '經典',
      en: 'Classic',
      tr: 'Klasik',
      de: 'Klassisch',
      fr: 'Classique',
      es: 'Clásico',
      ja: 'クラシック',
      ru: 'Классика',
      it: 'Classico',
      'pt-BR': 'Clássico',
      ko: '클래식',
    } as const;
    for (const [lang, label] of Object.entries(expected)) {
      expect(t('palette.classic', undefined, lang as keyof typeof expected)).toBe(label);
      expect(t('palette.classic', undefined, lang as keyof typeof expected)).not.toMatch(/operon/i);
    }
    expect(zh['palette.classic']).not.toMatch(/operon/i);
    expect(en['palette.classic']).not.toMatch(/operon/i);
  });

  it('applyPalette 把 classic 写到既有 data-tend-palette，不新增独立开关', () => {
    const root = createDiv();
    applyPalette(root, 'classic');
    expect(root.getAttribute('data-tend-palette')).toBe('classic');
    applyPalette(root, 'official');
    expect(root.hasAttribute('data-tend-palette')).toBe(false);
  });

  it('壳按现有设置应用 classic，并通过 host 设置订阅即时切换', async () => {
    const settings: TendSettings = { ...createDefaultSettings(), palette: 'classic', lastSeenReleaseNotesVersion: '0.6.13' };
    const listeners = new Set<(next: TendSettings) => void>();
    const host: TendPluginHost = {
      settings,
      repository: {} as TendRepository,
      getVersion: () => '0.6.13',
      getStorageLabel: () => '存储：Tend',
      setSkinMode: async () => {},
      setLastView: async () => {},
      setRootFolder: async () => {},
      setTasksCompat: async () => {},
      setNickname: async () => {},
      setMotto: async () => {},
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host,
      doc: document,
      initialView: 'home',
      attention: false,
    });
    expect(shell.root.getAttribute('data-tend-palette')).toBe('classic');
    expect(container.querySelector('.tend-logo')).not.toBeNull();

    // 通过既有设置订阅切回暖纸：属性被移除，没有额外独立开关。
    const next: TendSettings = { ...settings, palette: 'official' };
    (host as { settings: TendSettings }).settings = next;
    for (const listener of listeners) listener(next);
    expect(shell.root.hasAttribute('data-tend-palette')).toBe(false);
  });
});

describe('classic 配色：颜色与首页', () => {
  it('classic 浅色 / 深色符合 shadcn Zinc + 钢蓝 / 选中蓝', () => {
    const light = block('.tend-root[data-tend-palette="classic"]');
    const dark = block('.tend-root[data-tend-palette="classic"].tend-skin-dark');
    expect(light).toContain('--tend-accent: #36789c;');
    expect(dark).toContain('--tend-accent: #63a4c9;');
    expect(light).toContain('--tend-select: #2563eb;');
    expect(light).toContain('--tend-select-soft: #eff6ff;');
    expect(dark).toContain('--tend-select: #60a5fa;');
    // classic 不出现旧粉色 / 紫色。
    for (const old of ['#db2777', '#be185d', '#f472b6', '#f9a8d4', '#fce7f3', '#fdf2f8', '#fbcfe8', '#9d174d', '#7c5cbf', '#5a4580', '#8b5cf6', '#7c3aed']) {
      expect(light.toLowerCase()).not.toContain(old);
      expect(dark.toLowerCase()).not.toContain(old);
    }
    expect(light).toContain('--tend-sticky-accent: #5e6b78;');
    expect(dark).toContain('--tend-sticky-accent: #8c96a3;');
    expect(light).toContain('--tend-life-4: #36789c;');
    expect(dark).toContain('--tend-life-4: #63a4c9;');
  });

  it('classic 选中态覆盖用蓝色变量，不用粉色强调', () => {
    const marker = '.tend-root[data-tend-palette="classic"] .tend-nav-item.tend-on';
    const index = styles.indexOf(marker);
    expect(index).toBeGreaterThan(-1);
    const rule = styles.slice(index, styles.indexOf('}', index) + 1);
    expect(rule).toContain('var(--tend-select-soft)');
    expect(rule).toContain('var(--tend-select)');
    expect(rule).toContain('var(--tend-select-ink)');
    expect(rule).not.toContain('var(--tend-accent)');
  });

  it('classic 首页图表与四象限色彩统一走主题语义变量，不再硬编码颜色', () => {
    const start = styles.indexOf('/* ---------- 首页 Dashboard 重设计');
    const end = styles.indexOf('/* ---------- 任务表（0.7）');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const homeCss = styles.slice(start, end);
    // 0.7.7 每日投入热力图的标题竖条 / 今天 / 选中描边按设计跟随皮肤强调色
    // （classic 下是钢蓝 #36789c，不是旧粉色）；其余首页图表与四象限走语义变量。
    const heatmapStart = homeCss.indexOf('/* 每日投入热力图');
    expect(heatmapStart).toBeGreaterThan(-1);
    expect(homeCss.slice(0, heatmapStart)).not.toContain('var(--tend-accent)');
    expect(homeCss.slice(heatmapStart)).toContain('var(--tend-accent)');
    expect(homeCss).not.toContain('#db2777');
    expect(homeCss).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(homeCss).toContain('var(--tend-chart-month)');
    expect(homeCss).toContain('var(--tend-chart-year)');
    expect(homeCss).toContain('var(--tend-dash-q1)');
    expect(homeCss).toContain('var(--tend-dash-q4)');
  });

  it('classic 左上角品牌标志跟随强调色（由 --tend-accent 提供）', () => {
    const logoRule = block('.tend-root .tend-logo');
    expect(logoRule).toContain('background: var(--tend-accent);');
  });
});

describe('classic 配色：项目页签选中框', () => {
  it('classic 页签左右留白且选中/未选中一致，其他皮肤仍是下划线选中', () => {
    const classicTab = block('.tend-root[data-tend-palette="classic"] .tend-ptab');
    expect(classicTab).toContain('padding-left: 10px;');
    expect(classicTab).toContain('padding-right: 10px;');
    const baseTab = block('.tend-root .tend-ptab');
    expect(baseTab).toContain('padding: 11px 0 9px;');
  });
});

describe('classic 配色：深色任务表与甘特图表面', () => {
  it('任务表顶部旧标签栏样式已移除，工具栏与表头样式保留', () => {
    expect(styles).not.toContain('.ot-tabbar');
    expect(styles).not.toContain('.tend-table-view .ot-tab ');
    expect(styles).toContain('.tend-root .tend-table-view .ot-head {');
    expect(styles).toContain('.tend-root .tend-table-view table.ot-table');
  });

  it('深色 classic 甘特周末列用深色叠加，浅色仍保留 #f5f5f5', () => {
    const lightGrid = ruleFrom(
      '.tend-root[data-tend-palette="classic"] .tend-gantt-view .gantt-grid i.weekend',
    );
    const lightDays = ruleFrom(
      '.tend-root[data-tend-palette="classic"] .tend-gantt-view .gantt-days span.weekend',
    );
    expect(lightGrid).toContain('background: #f5f5f5;');
    expect(lightDays).toContain('background: #f5f5f5;');

    const darkGrid = ruleFrom(
      '.tend-root[data-tend-palette="classic"].tend-skin-dark .tend-gantt-view .gantt-grid i.weekend',
    );
    const darkDays = ruleFrom(
      '.tend-root[data-tend-palette="classic"].tend-skin-dark .tend-gantt-view .gantt-days span.weekend',
    );
    expect(darkGrid).toContain('var(--tend-ink)');
    expect(darkDays).toContain('var(--tend-ink)');
    expect(darkGrid).not.toContain('#f5f5f5');
    expect(darkDays).not.toContain('#f5f5f5');
  });

  it('深色 classic 甘特条和菱形改成深色可读灰，浅色仍保留 #f5f5f5 灰条', () => {
    const lightBars = ruleFrom(
      '.tend-root[data-tend-palette="classic"] .tend-gantt-view .bar,',
    );
    const lightMilestone = block(
      '.tend-root[data-tend-palette="classic"] .tend-gantt-view .bar.milestone',
    );
    expect(lightBars).toContain('background-color: #f5f5f5;');
    expect(lightBars).toContain('color: #5f5f5f;');
    expect(lightBars).toContain('border: 1px solid #b7b7b7;');
    expect(lightMilestone).toContain('background-color: #f5f5f5;');

    const darkBars = ruleFrom(
      '.tend-root[data-tend-palette="classic"].tend-skin-dark .tend-gantt-view .bar,',
    );
    const darkMilestone = ruleFrom(
      '.tend-root[data-tend-palette="classic"].tend-skin-dark .tend-gantt-view .bar.milestone',
    );
    expect(darkBars).toContain('background-color: var(--tend-card);');
    expect(darkBars).toContain('color: var(--tend-ink-2);');
    expect(darkBars).toContain('border: 1px solid var(--tend-line2);');
    expect(darkBars).not.toContain('#f5f5f5');
    expect(darkMilestone).toContain('background-color: var(--tend-card);');
    expect(darkMilestone).not.toContain('#f5f5f5');
  });

  it('深色 classic 任务表控件边框跟随深色描边，浅色仍保留 #b3b3b3', () => {
    const light = ruleFrom(
      '.tend-root[data-tend-palette="classic"] .tend-table-view .ot-chip,',
    );
    expect(light).toContain('border-color: #b3b3b3;');
    const dark = ruleFrom(
      '.tend-root[data-tend-palette="classic"].tend-skin-dark .tend-table-view .ot-chip,',
    );
    expect(dark).toContain('border-color: var(--tend-line2);');
    expect(dark).not.toContain('#b3b3b3');
  });
});
