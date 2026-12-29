/**
 * Dashboard 主题配色守卫（0.7.7）：
 * - src/views/dashboard.ts 不再出现硬编码 hex 颜色；
 * - styles.css 的 6 套皮肤 × 浅 / 深色共 12 个主题块都声明图表与四象限语义 token；
 * - Dashboard 相关 CSS 不再硬编码颜色，且全局零 !important。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dashboardSource = readFileSync(resolve(process.cwd(), 'src/views/dashboard.ts'), 'utf8');
const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

const REQUIRED_TOKENS = [
  '--tend-chart-month',
  '--tend-chart-year',
  '--tend-chart-track',
  '--tend-chart-1',
  '--tend-chart-2',
  '--tend-chart-3',
  '--tend-chart-4',
  '--tend-dash-q1',
  '--tend-dash-q2',
  '--tend-dash-q3',
  '--tend-dash-q4',
] as const;

/** 取指定 selector 第一次出现的规则体。主题块都是扁平变量声明。 */
function block(selector: string): string {
  const needle = `\n${selector} {`;
  const index = styles.indexOf(needle);
  if (index < 0) throw new Error(`styles.css 找不到规则：${selector}`);
  const start = styles.indexOf('{', index) + 1;
  const end = styles.indexOf('}', start);
  if (end < 0) throw new Error(`styles.css 规则未闭合：${selector}`);
  return styles.slice(start, end);
}

const THEME_SELECTORS = [
  '.tend-root',
  '.tend-root.tend-skin-dark',
  '.tend-root[data-tend-palette="huaqing"]',
  '.tend-root[data-tend-palette="huaqing"].tend-skin-dark',
  '.tend-root[data-tend-palette="qingshan"]',
  '.tend-root[data-tend-palette="qingshan"].tend-skin-dark',
  '.tend-root[data-tend-palette="daizi"]',
  '.tend-root[data-tend-palette="daizi"].tend-skin-dark',
  '.tend-root[data-tend-palette="classic"]',
  '.tend-root[data-tend-palette="classic"].tend-skin-dark',
  '.tend-root[data-tend-palette="native"]',
  '.tend-root[data-tend-palette="native"].tend-skin-dark',
] as const;

describe('Dashboard 主题配色守卫', () => {
  it('dashboard.ts 不含任何硬编码 hex 颜色字面量', () => {
    expect(dashboardSource).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it('12 个主题块（6 套 × 浅/深）都定义图表与四象限语义 token', () => {
    for (const selector of THEME_SELECTORS) {
      const body = block(selector);
      for (const token of REQUIRED_TOKENS) {
        expect(body, `${selector} 缺少 ${token}`).toMatch(
          new RegExp(`${token}\\s*:\\s*[^;]+;`),
        );
      }
    }
  });

  it('native 浅 / 深主题的图表与四象限 token 从 Obsidian 强调色派生', () => {
    for (const selector of [
      '.tend-root[data-tend-palette="native"]',
      '.tend-root[data-tend-palette="native"].tend-skin-dark',
    ]) {
      const body = block(selector);
      expect(body).toContain('--interactive-accent');
      expect(body).toContain('color-mix(in srgb,');
    }
  });

  it('Dashboard 样式区（圆环 / 柱状图 / 进度条 / qtag / 四象限圆点）不再含硬编码 hex', () => {
    const start = styles.indexOf('/* ---------- 首页 Dashboard 重设计');
    const end = styles.indexOf('/* ---------- 任务表（0.7）', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const homeCss = styles.slice(start, end);
    expect(homeCss).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(homeCss).toContain('var(--tend-chart-month)');
    expect(homeCss).toContain('var(--tend-chart-year)');
    expect(homeCss).toContain('var(--tend-chart-track)');
    expect(homeCss).toContain('var(--tend-chart-1)');
    expect(homeCss).toContain('var(--tend-chart-4)');
    expect(homeCss).toContain('var(--tend-dash-q1)');
    expect(homeCss).toContain('var(--tend-dash-q4)');
  });

  it('styles.css 零 !important', () => {
    expect(styles).not.toMatch(/!important/i);
  });
});
