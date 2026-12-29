/**
 * 字体栈统一（0.7.6）CSS 守卫测试：
 * 全部 6 套配色（浅色 / 深色）跟随 Obsidian 界面字体，
 * 回落到 PingFang / Microsoft YaHei 等现代无衬线字体，彻底移除宋体。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

const EXPECTED_SANS =
  'var(--font-interface, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", sans-serif)';

function declarations(name: string): string[] {
  const re = new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(styles))) out.push(match[1].replace(/\s+/g, ' ').trim());
  return out;
}

describe('字体栈统一 CSS 守卫', () => {
  it('styles.css 不含任何 Songti / STSong / Noto Serif / Georgia', () => {
    expect(styles).not.toMatch(/Songti\s+SC/i);
    expect(styles).not.toMatch(/STSong/i);
    expect(styles).not.toMatch(/Noto\s+Serif/i);
    expect(styles).not.toMatch(/Georgia/i);
  });

  it('每个 --tend-sans 定义都使用统一的界面字体栈', () => {
    const sans = declarations('--tend-sans');
    expect(sans.length).toBeGreaterThan(0);
    for (const value of sans) expect(value).toBe(EXPECTED_SANS);
  });

  it('每个 --tend-serif 定义都是 var(--tend-sans)', () => {
    const serif = declarations('--tend-serif');
    expect(serif.length).toBeGreaterThan(0);
    for (const value of serif) expect(value).toBe('var(--tend-sans)');
  });

  it('styles.css 不使用 !important', () => {
    expect(styles).not.toContain('!important');
  });
});
