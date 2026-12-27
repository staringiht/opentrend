/**
 * 导出与导入（0.7.5）CSS 隔离测试：
 * 追加到 styles.css 末尾的备份样式必须全部以 .tend-backup 开头，
 * 不含 !important / ui-monospace / display: contents，且按钮显式去掉阴影。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');
const marker = '/* ============================================================\n * 导出与导入（0.7.5）';
const markerIndex = styles.indexOf(marker);
const section = markerIndex >= 0 ? styles.slice(markerIndex) : '';

function collectSelectors(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors: string[] = [];
  let start = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '{') {
      const prelude = clean.slice(start, i).trim();
      if (prelude && !prelude.startsWith('@')) selectors.push(prelude);
      start = i + 1;
    } else if (ch === '}') {
      start = i + 1;
    }
  }
  return selectors;
}

describe('backup CSS 隔离', () => {
  it('styles.css 末尾存在导出与导入段，且之前没有 .tend-backup 规则', () => {
    expect(markerIndex).toBeGreaterThan(0);
    expect(section.length).toBeGreaterThan(100);
    expect(styles.slice(0, markerIndex)).not.toContain('.tend-backup');
  });

  it('追加段的所有选择器都以 .tend-backup 开头', () => {
    const selectors = collectSelectors(section);
    expect(selectors.length).toBeGreaterThan(20);
    const bad: string[] = [];
    for (const prelude of selectors) {
      for (const selector of prelude.split(',')) {
        const trimmed = selector.trim();
        if (!trimmed) continue;
        if (!trimmed.startsWith('.tend-backup')) bad.push(trimmed);
      }
    }
    expect(bad).toEqual([]);
  });

  it('追加段不使用 !important / ui-monospace / display: contents', () => {
    expect(section).not.toContain('!important');
    expect(section).not.toContain('ui-monospace');
    expect(section).not.toMatch(/display\s*:\s*contents/);
  });

  it('弹窗内按钮显式声明 box-shadow: none，避免 Obsidian 默认阴影泄漏', () => {
    expect(section).toMatch(/\.tend-backup-modal button\s*\{[^}]*box-shadow:\s*none/);
  });

  it('弹窗容器类 .tend-backup-modal 存在并继承现有主题变量', () => {
    expect(section).toContain('.tend-backup-modal {');
    expect(section).toContain('var(--tend-panel)');
    expect(section).toContain('var(--tend-shadow-pop)');
  });

  it('隐藏原生关闭按钮同时覆盖 modal-header-button 与 modal-close-button，且不使用 !important', () => {
    const clean = section.replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /([^{}]+)\{([^{}]*display\s*:\s*none[^{}]*)\}/g;
    const matched: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = rule.exec(clean)) !== null) {
      const selector = match[1];
      if (
        selector.includes('.tend-backup-modal') &&
        selector.includes('.modal-header-button') &&
        selector.includes('.modal-close-button') &&
        selector.includes('> .modal-header-button') &&
        selector.includes('> .modal-close-button')
      ) {
        matched.push(match[0]);
      }
    }
    expect(matched.length).toBeGreaterThanOrEqual(1);
    expect(matched.join('\n')).not.toContain('!important');
  });
});
