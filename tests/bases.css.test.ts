/**
 * 0.7.9 Bases 视图 CSS 回归：
 * - 内联按钮 / 徽章显式覆盖宿主深色模式按钮样式；
 * - 单元格下拉浮层保持紧凑纵向列表，且浮层自带主题作用域；
 * - 所有相关颜色都使用 6 套配色与明暗模式共同定义的 Tend 变量。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');
const marker = '/* ---------- Obsidian Bases 自定义视图（0.7.9） ----------';
const endMarker = '/* ============================================================\n * 导出与导入（0.7.5）';
const start = styles.indexOf(marker);
const end = styles.indexOf(endMarker, start);
const section = start >= 0 ? styles.slice(start, end > 0 ? end : undefined) : '';

const PALETTES = ['official', 'huaqing', 'qingshan', 'daizi', 'classic', 'native'] as const;

function blocksFor(selector: string): string[] {
  const needle = `\n${selector} {`;
  const blocks: string[] = [];
  let from = 0;
  while (true) {
    const index = styles.indexOf(needle, from);
    if (index < 0) break;
    const begin = styles.indexOf('{', index) + 1;
    const finish = styles.indexOf('}', begin);
    if (finish < 0) break;
    blocks.push(styles.slice(begin, finish));
    from = finish + 1;
  }
  return blocks;
}

function varsOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(--tend-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body))) out[match[1]] = match[2].trim();
  return out;
}

function effectiveVars(palette: (typeof PALETTES)[number], dark: boolean): Record<string, string> {
  const selectors = ['.tend-root'];
  if (dark) selectors.push('.tend-root.tend-skin-dark');
  if (palette !== 'official') {
    selectors.push(`.tend-root[data-tend-palette="${palette}"]`);
    if (dark) selectors.push(`.tend-root[data-tend-palette="${palette}"].tend-skin-dark`);
  }
  const out: Record<string, string> = {};
  for (const selector of selectors) {
    for (const block of blocksFor(selector)) Object.assign(out, varsOf(block));
  }
  return out;
}

describe('Bases 内联按钮 / 徽章主题覆盖', () => {
  it('Bases 段存在，且不再使用无法命中同元素根容器的后代选择器', () => {
    expect(section).not.toBe('');
    expect(section).not.toContain('.tend-root .tend-bases-tasks-root');
    expect(section).toContain('.tend-root.tend-bases-tasks-root button.ot-mark');
    expect(section).toContain('.tend-root.tend-bases-tasks-root button.ot-chip');
    expect(section).toContain('.tend-root.tend-bases-tasks-root button.ot-cell-textbtn');
    expect(section).toContain('.tend-root.tend-bases-tasks-root .ot-actions button');
    expect(section).toContain('.tend-root.tend-bases-tasks-root button[class*="tend-bases-"]');
  });

  it('内联按钮 / 徽章显式设置背景、边框、文字、悬停与焦点，并去掉宿主阴影', () => {
    expect(section).toMatch(
      /\.tend-root\.tend-bases-tasks-root button\.ot-mark,[\s\S]*?\{[\s\S]*?background:\s*var\(--tend-panel\);[\s\S]*?background-color:\s*var\(--tend-panel\);[\s\S]*?border-color:\s*var\(--tend-line\);[\s\S]*?color:\s*var\(--tend-ink-2\);[\s\S]*?box-shadow:\s*none;/,
    );
    expect(section).toMatch(
      /\.tend-root\.tend-bases-tasks-root button\.ot-mark:hover,[\s\S]*?\{[\s\S]*?background-color:\s*var\(--tend-panel2\);[\s\S]*?border-color:\s*var\(--tend-accent-line\);[\s\S]*?color:\s*var\(--tend-ink\);[\s\S]*?box-shadow:\s*none;/,
    );
    expect(section).toMatch(
      /\.tend-root\.tend-bases-tasks-root button\.ot-mark:focus-visible,[\s\S]*?\{[\s\S]*?outline:\s*2px solid var\(--tend-accent\);/,
    );
    // 状态徽章保留完成 / 进行中的语义色，不被宿主深色按钮底色覆盖。
    expect(section).toContain('button.ot-chip.is-done');
    expect(section).toContain('button.ot-chip.is-doing');
    expect(section).toContain('button.ot-chip.is-cancelled');
    // 色块仍走子元素行内颜色，勾选框仍保留 accent-color。
    expect(section).toContain('.ot-color-dot');
    expect(section).toContain('accent-color: var(--tend-olive)');
  });

  it('不出现 !important / ui-monospace / display: contents', () => {
    expect(styles).not.toContain('!important');
    expect(styles).not.toContain('ui-monospace');
    expect(styles).not.toMatch(/display\s*:\s*contents/i);
  });
});

describe('Bases 单元格浮层纵向紧凑布局', () => {
  it('.ot-cell-menu.tend-bases-popover 是纵向 flex 列表并限制宽度', () => {
    expect(section).toContain('.tend-root.tend-bases-tasks-root .ot-cell-menu.tend-bases-popover');
    expect(section).toContain('.tend-root.tend-bases-tasks-root.ot-cell-menu.tend-bases-popover');
    expect(section).toMatch(
      /\.ot-cell-menu\.tend-bases-popover[\s\S]*?\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;[\s\S]*?min-width:\s*132px;[\s\S]*?max-width:\s*min\(260px, calc\(100vw - 16px\)\);/,
    );
    expect(section).toMatch(
      /\.ot-cell-menu button\.ot-cell-option,[\s\S]*?\{[\s\S]*?display:\s*flex;[\s\S]*?justify-content:\s*flex-start;[\s\S]*?width:\s*100%;[\s\S]*?border-color:\s*var\(--tend-line-soft\);[\s\S]*?background-color:\s*var\(--tend-panel\);[\s\S]*?color:\s*var\(--tend-ink-2\);[\s\S]*?text-align:\s*left;/,
    );
    expect(section).toMatch(
      /\.ot-cell-menu button\.ot-cell-option\.is-selected,[\s\S]*?\{[\s\S]*?background-color:\s*var\(--tend-select-soft\);[\s\S]*?border-color:\s*var\(--tend-select-line\);[\s\S]*?color:\s*var\(--tend-select-ink\);/,
    );
  });

  it('浮层挂到根容器之外时也能自行解析主题变量', () => {
    expect(section).toContain('.tend-root.tend-bases-tasks-root .tend-bases-popover');
    expect(section).toContain('.tend-root.tend-bases-tasks-root.tend-bases-popover');
    expect(section).toContain('.tend-root.tend-bases-tasks-root.ot-cell-editor');
  });
});

describe('Bases 浮层使用 6 套配色的明暗 token', () => {
  const tokens = [
    '--tend-panel',
    '--tend-panel2',
    '--tend-line',
    '--tend-line-soft',
    '--tend-line2',
    '--tend-ink',
    '--tend-ink-2',
    '--tend-accent',
    '--tend-accent-ink',
    '--tend-accent-soft',
    '--tend-accent-line',
    '--tend-select-soft',
    '--tend-select-ink',
    '--tend-select-line',
  ];

  it('全部配色与明暗模式都定义浮层依赖的变量', () => {
    for (const palette of PALETTES) {
      for (const dark of [false, true]) {
        const vars = effectiveVars(palette, dark);
        for (const token of tokens) {
          expect(vars[token], `${palette} ${dark ? 'dark' : 'light'} 缺少 ${token}`).toBeTruthy();
        }
      }
    }
  });
});
