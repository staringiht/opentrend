/**
 * 脉络视图（0.7.5）CSS 隔离测试：
 * 新脉络段的所有 `.tend-tl-*` 选择器必须限定在专属 `.tend-timeline-view` 作用域内，
 * 不能命中旧首页时间轴，也不能反过来被旧 `.tend-tl-*` 规则盖住。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');
const marker = '/* ---------- 脉络 / Timeline（0.7.5） ----------';
const sectionEnd = styles.indexOf(
  '/* ============================================================\n * Tend 0.7.5 UI 精修层',
);
const section = styles.slice(styles.indexOf(marker), sectionEnd > 0 ? sectionEnd : undefined);

const PALETTES = ['official', 'huaqing', 'qingshan', 'daizi', 'classic', 'native'] as const;

/** Timeline 语义 token 依赖的壳层基础变量。 */
const TIMELINE_BASE_TOKENS = [
  '--tend-bg',
  '--tend-panel',
  '--tend-panel2',
  '--tend-line',
  '--tend-line-soft',
  '--tend-line2',
  '--tend-ink',
  '--tend-ink-2',
  '--tend-ink-3',
  '--tend-faint',
  '--tend-accent',
  '--tend-accent-ink',
  '--tend-accent-soft',
  '--tend-accent-line',
  '--tend-sans',
] as const;

function blocksFor(selector: string): string[] {
  const needle = `\n${selector} {`;
  const blocks: string[] = [];
  let from = 0;
  while (true) {
    const index = styles.indexOf(needle, from);
    if (index < 0) break;
    const start = styles.indexOf('{', index) + 1;
    const end = styles.indexOf('}', start);
    if (end < 0) break;
    blocks.push(styles.slice(start, end));
    from = end + 1;
  }
  return blocks;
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

describe('timeline CSS 隔离', () => {
  it('新脉络段所有 .tend-tl-* 选择器都限定在 .tend-timeline-view 内', () => {
    expect(section).toContain('.tend-root .tend-timeline-view');
    const unscoped: string[] = [];
    for (const prelude of collectSelectors(section)) {
      for (const selector of prelude.split(',')) {
        const trimmed = selector.trim();
        if (!trimmed) continue;
        if (trimmed.includes('.tend-tl') && !trimmed.includes('.tend-timeline-view')) {
          unscoped.push(trimmed);
        }
      }
    }
    expect(unscoped).toEqual([]);
  });

  it('新脉络段不使用 !important / ui-monospace / display: contents', () => {
    expect(section).not.toContain('!important');
    expect(section).not.toContain('ui-monospace');
    expect(section).not.toMatch(/display\s*:\s*contents/);
  });
});

describe('timeline CSS 窄屏容器查询', () => {
  it('窄屏规则使用 @container tend，且不再有按视口宽度的 @media', () => {
    for (const width of [980, 719, 560]) {
      expect(section).toContain(`@container tend (max-width: ${width}px)`);
    }
    expect(section).not.toMatch(/@media[^{]*\b(?:min|max)-width\b/);
    const medias = section.match(/@media[^{]+/g) ?? [];
    expect(medias.length).toBeGreaterThan(0);
    for (const media of medias) {
      expect(media).toContain('prefers-reduced-motion');
    }
  });

  it('窄屏容器查询中的选择器仍全部限定在 .tend-timeline-view 内', () => {
    const containerBlocks = [...section.matchAll(/@container\s+tend[^{]*\{([\s\S]*?)\n\}/g)].map(
      (match) => match[1],
    );
    expect(containerBlocks.length).toBeGreaterThanOrEqual(3);
    for (const block of containerBlocks) {
      for (const prelude of collectSelectors(block)) {
        for (const selector of prelude.split(',')) {
          const trimmed = selector.trim();
          if (!trimmed) continue;
          expect(trimmed).toContain('.tend-timeline-view');
        }
      }
    }
  });
});

describe('timeline CSS 配色 token', () => {
  it('native 与全部 6 套配色的浅色 / 深色都定义 Timeline 依赖的语义变量', () => {
    for (const palette of PALETTES) {
      for (const dark of [false, true]) {
        const vars = effectiveVars(palette, dark);
        for (const token of TIMELINE_BASE_TOKENS) {
          expect(vars[token], `${palette} ${dark ? 'dark' : 'light'} 缺少 ${token}`).toBeTruthy();
        }
      }
    }
  });

  it('Timeline token 映射与 8 轨色盘在浅色 / 深色下都完整', () => {
    const timeline = {
      ...varsOf(blocksFor('.tend-root .tend-timeline-view').join('\n')),
      ...varsOf(blocksFor('.tend-root.tend-skin-dark .tend-timeline-view').join('\n')),
    };
    const mapped = [
      '--tend-tl-bg',
      '--tend-tl-surface',
      '--tend-tl-surface2',
      '--tend-tl-line',
      '--tend-tl-line-soft',
      '--tend-tl-line-strong',
      '--tend-tl-ink',
      '--tend-tl-ink-2',
      '--tend-tl-ink-3',
      '--tend-tl-faint',
      '--tend-tl-accent',
      '--tend-tl-accent-ink',
      '--tend-tl-accent-soft',
      '--tend-tl-accent-line',
    ];
    for (const token of mapped) expect(timeline[token]).toBeTruthy();
    for (let index = 1; index <= 8; index += 1) {
      expect(timeline[`--tend-tl-t${index}`]).toBeTruthy();
    }
  });
});
