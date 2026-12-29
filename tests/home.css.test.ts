/**
 * 首页 0.7.6 CSS 回归测试：
 * 宿主 Obsidian 默认 button { height: var(--input-height); }（32px）不能压扁
 * 0.7.6 新增的便签列表项与各类按钮；每个按钮都必须显式声明 height 或 height: auto。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

function declarationsFor(selector: string): string {
  const needle = `\n${selector} {`;
  const index = styles.indexOf(needle);
  if (index < 0) return '';
  const start = styles.indexOf('{', index) + 1;
  const end = styles.indexOf('}', start);
  return end < 0 ? '' : styles.slice(start, end);
}

describe('首页 0.7.6 按钮高度隔离', () => {
  it('.tend-root .tend-note-item 显式 height: auto 与 min-height: 0', () => {
    const body = declarationsFor('.tend-root .tend-note-item');
    expect(body).toMatch(/(?:^|[;\s])height\s*:\s*auto\s*;/);
    expect(body).toMatch(/(?:^|[;\s])min-height\s*:\s*0\s*;/);
    expect(body).not.toContain('!important');
  });

  it('0.7.6 新增按钮均有显式高度，不会被宿主 input-height 压扁或拉伸', () => {
    const selectors = [
      '.tend-root .tend-search-clear',
      '.tend-root .tend-seg button',
      '.tend-root .tend-notes-empty button',
      '.tend-root .tend-daynav button',
      '.tend-root .tend-back-today',
    ];
    for (const selector of selectors) {
      const body = declarationsFor(selector);
      expect(body, `${selector} 缺少规则`).not.toBe('');
      expect(body, `${selector} 缺少显式高度`).toMatch(
        /(?:^|[;\s])height\s*:\s*(?:auto|\d+(?:\.\d+)?(?:px|em|rem|%|vh|vmin|vmax|calc\([^;]+\)))\s*;/,
      );
      expect(body, `${selector} 不应使用 !important`).not.toContain('!important');
    }
  });

  it('首页相关规则不使用 !important / ui-monospace / display: contents', () => {
    const start = styles.indexOf('/* ---------- 首页 · 小便签（F-13–F-22 / 0.7.6） ---------- */');
    const end = styles.indexOf('/* ============================================================\n * 第 2 阶段 · 2B：待办清单 / 四象限（F-23–F-33）', start);
    const section = styles.slice(start, end > 0 ? end : undefined);
    expect(section).not.toBe('');
    expect(section).not.toContain('!important');
    expect(section).not.toContain('ui-monospace');
    expect(section).not.toMatch(/display\s*:\s*contents/);
  });
});
