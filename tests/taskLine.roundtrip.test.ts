import { describe, expect, it } from 'vitest';
import {
  parseTaskLine,
  serializeTaskLine,
  updateTaskLine,
  type TaskToken,
  type TaskTokenKind,
} from '../src/storage/taskLine';

/**
 * 可复现的伪随机数（mulberry32）：失败时能用同一种子复现。
 * 不用 Math.random，避免 CI 上偶发红。
 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Generator {
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
}

function createGenerator(seed: number): Generator {
  const random = createRandom(seed);
  const int = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
  const pick = <T,>(items: readonly T[]): T => items[int(0, items.length - 1)];
  const chance = (probability: number): boolean => random() < probability;
  return { int, pick, chance };
}

const TITLES = [
  '写周报',
  '整理会议纪要',
  '复盘上周目标',
  '跟供应商确认交付时间',
  '阅读《深度工作》第三章',
  'English title with spaces',
  '带数字 2026 的标题',
  '含标点：，。！？；',
  'a',
  '短',
  '含 emoji 的标题 🚀 起飞',
];

const EXTRA_TAGS = ['计划', '等待', '本周', '标签/嵌套', 'review', '需要确认'];
const PROJECTS = ['alpha', '项目一', 'beta-2', 'long-project-name', '中文'];
const QUADRANTS = ['Q1', 'Q2', 'Q3', 'Q4'] as const;
const PRIORITIES = ['⏫', '🔼', '🔽', '⏬'] as const;
const INDENTS = ['', '', '', '  ', '    ', '\t', '      '];
const MARKERS = ['-', '-', '-', '*', '+'];

function dateOf(g: Generator): string {
  const year = g.int(1990, 2035);
  const month = g.int(1, 12);
  const day = g.int(1, 28);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function blockIdOf(g: Generator): string {
  return `${g.pick(['blk', 'id', 'x', '任务'])}-${g.int(1, 999)}`;
}

/**
 * 生成一条「脏」任务行：token 顺序随机、重复 emoji、各种空白、链接、注释、
 * 缩进子任务、块引用、未知标签混在一起。
 */
function generateLine(g: Generator): string {
  const indent = g.pick(INDENTS);
  const marker = g.pick(MARKERS);
  const statusChar = g.pick([' ', ' ', ' ', 'x', 'X', '/']);
  const parts: string[] = [g.pick(TITLES)];

  if (g.chance(0.25)) parts.push('[[另一篇笔记]]');
  if (g.chance(0.2)) parts.push('[链接](https://example.com/a?b=1)');
  if (g.chance(0.1)) parts.push('`行内代码 #Q1`');
  if (g.chance(0.1)) parts.push('<!-- 行尾注释 -->');

  const optional: Array<() => string> = [
    () => `#Q${g.int(1, 4)}`,
    () => `#项目/${g.pick(PROJECTS)}`,
    () => `⏱ ${g.int(5, 240)}m`,
    () => `⏱ ${g.int(1, 8)}h`,
    () => `📅 ${dateOf(g)}`,
    () => `⏳ ${dateOf(g)}`,
    () => `🛫 ${dateOf(g)}`,
    () => `✅ ${dateOf(g)}`,
    () => `➕ ${dateOf(g)}`,
    () => g.pick(PRIORITIES),
    () => g.pick(PRIORITIES),
    () => `#${g.pick(EXTRA_TAGS)}`,
    () => (g.chance(0.2) ? '#Q1#Q2' : `#${g.pick(EXTRA_TAGS)}/嵌套`),
    () => '🔁 every week on Mon,Wed',
    () => '🔁 every 2 months on 15',
    () => '🔁 every day',
  ];

  const count = g.int(0, 8);
  for (let i = 0; i < count; i++) parts.push(g.pick(optional)());

  // 随机空白：1~3 个空格或 Tab，制造「📅  2026-01-01」这类脏数据
  let body = '';
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) body += g.chance(0.15) ? '\t' : ' '.repeat(g.int(1, 3));
    body += parts[i];
  }
  if (g.chance(0.15)) body += ' '.repeat(g.int(1, 3));
  if (g.chance(0.35)) {
    body += ` ^${blockIdOf(g)}`;
  }
  return `${indent}${marker} [${statusChar}] ${body}`;
}

function generateLines(seed: number, total: number): string[] {
  const g = createGenerator(seed);
  const lines: string[] = [];
  for (let i = 0; i < total; i++) lines.push(generateLine(g));
  return lines;
}

/** 取第一个 token。 */
function tokenOf(line: string, kind: TaskTokenKind): TaskToken | undefined {
  return parseTaskLine(line).tokens.find((token) => token.kind === kind);
}

describe('taskLine round-trip（1000+ 条随机任务行）', () => {
  const lines = generateLines(20261113, 1200);

  it('生成器本身产出足够的多样性', () => {
    expect(lines.length).toBeGreaterThanOrEqual(1000);
    const withBlock = lines.filter((line) => parseTaskLine(line).blockId).length;
    const withIndent = lines.filter((line) => parseTaskLine(line).indent.length > 0).length;
    const withLinks = lines.filter((line) => line.includes('[[另一篇笔记]]')).length;
    const withDuplicate = lines.filter((line) => (line.match(/⏫|🔼|🔽|⏬/g) ?? []).length > 1).length;
    const withChinese = lines.filter((line) => /[\u4e00-\u9fa5]/.test(line)).length;
    expect(withBlock).toBeGreaterThan(100);
    expect(withIndent).toBeGreaterThan(100);
    expect(withLinks).toBeGreaterThan(50);
    expect(withDuplicate).toBeGreaterThan(20);
    expect(withChinese).toBeGreaterThan(800);
  });

  it('parse → serialize 逐字节相等', () => {
    let checked = 0;
    for (const raw of lines) {
      const parsed = parseTaskLine(raw);
      expect(parsed.isTask, raw).toBe(true);
      expect(serializeTaskLine(parsed), raw).toBe(raw);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(1000);
  });

  it('所有 token 区间都能切回原文', () => {
    for (const raw of lines) {
      const parsed = parseTaskLine(raw);
      for (const token of parsed.tokens) {
        expect(raw.slice(token.start, token.end), `${raw} / ${token.kind}`).toBe(token.raw);
      }
      if (parsed.blockId) {
        expect(raw.slice(parsed.blockId.start, parsed.blockId.end)).toBe(`^${parsed.blockId.id}`);
      }
    }
  });

  it('改一个字段时只有该 token 的区间变化（其余字节完全一致）', () => {
    const g = createGenerator(777);
    let exercised = 0;
    for (const raw of lines) {
      const parsed = parseTaskLine(raw);
      const due = parsed.tokens.find((token) => token.kind === 'due');
      if (due) {
        const next = dateOf(g);
        const expected = raw.slice(0, due.valueStart) + next + raw.slice(due.valueEnd);
        expect(updateTaskLine(raw, { dueDate: next }), raw).toBe(expected);
        exercised++;
      }
      const quadrant = parsed.tokens.find((token) => token.kind === 'quadrant');
      if (quadrant) {
        const next = g.pick(QUADRANTS);
        const expected =
          raw.slice(0, quadrant.valueStart) + `#${next}` + raw.slice(quadrant.valueEnd);
        expect(updateTaskLine(raw, { quadrant: next }), raw).toBe(expected);
        exercised++;
      }
      const estimate = parsed.tokens.find((token) => token.kind === 'estimate');
      if (estimate) {
        const minutes = parseTaskLine(raw).fields.estimatedMinutes ?? 0;
        const nextMinutes = minutes + 15;
        const nextLine = updateTaskLine(raw, { estimatedMinutes: nextMinutes });
        const reParsed = parseTaskLine(nextLine);
        expect(reParsed.fields.estimatedMinutes).toBe(nextMinutes);
        // 只允许估时那段字符变化：前后缀原样
        expect(nextLine.slice(0, estimate.start)).toBe(raw.slice(0, estimate.start));
        expect(nextLine.slice(nextLine.length - (raw.length - estimate.end))).toBe(
          raw.slice(estimate.end),
        );
        exercised++;
      }
      const project = parsed.tokens.find((token) => token.kind === 'project');
      if (project) {
        const next = `项目${g.int(1, 9)}`;
        const expected = raw.slice(0, project.valueStart) + next + raw.slice(project.valueEnd);
        expect(updateTaskLine(raw, { projectId: next }), raw).toBe(expected);
        exercised++;
      }
    }
    expect(exercised).toBeGreaterThan(500);
  });

  it('删除任意存在的 token 不改变其它字节', () => {
    for (const raw of lines.slice(0, 300)) {
      const due = tokenOf(raw, 'due');
      if (!due) continue;
      const next = updateTaskLine(raw, { dueDate: null });
      const before = raw.slice(0, due.start).replace(/[ \t]+$/, '');
      const after = raw.slice(due.end);
      expect(next.startsWith(before)).toBe(true);
      expect(next.endsWith(after)).toBe(true);
      expect(next.length).toBeLessThan(raw.length);
    }
  });

  it('新增 token 只做一次插入，不重排已有内容', () => {
    let exercised = 0;
    for (const raw of lines.slice(0, 400)) {
      const parsed = parseTaskLine(raw);
      if (parsed.blockId || tokenOf(raw, 'due') || tokenOf(raw, 'recurrence')) continue;
      const next = updateTaskLine(raw, { dueDate: '2031-01-02' });
      const inserted = ' 📅 2031-01-02';
      // 无块引用、无循环规则时，插入点在最后一个 token 之后 / 行尾；
      // 若行尾是 HTML 注释，B6 要求插在注释之前（只插入，不重排、不格式化）。
      const tailComment = /[ \t]*(<!--[\s\S]*?-->)[ \t]*$/.exec(raw);
      if (tailComment) {
        const commentStart = raw.indexOf('<!--', tailComment.index);
        expect(next, raw).toBe(
          `${raw.slice(0, commentStart)}📅 2031-01-02 ${raw.slice(commentStart)}`,
        );
      } else {
        const trimmed = raw.replace(/[ \t]+$/, '');
        // 行尾原有空白允许保留（我们只插入，不重排、不格式化）
        expect(next.replace(/[ \t]+$/, ''), raw).toBe(`${trimmed}${inserted}`);
      }
      exercised++;
    }
    expect(exercised).toBeGreaterThan(20);
  });

  it('行尾循环规则始终保持在行尾（新增的日期不能跑到 🔁 后面）', () => {
    const raw = '- [ ] 甲 ⏱ 30m 🔁 every week on Mon';
    expect(updateTaskLine(raw, { dueDate: '2031-01-02' })).toBe(
      '- [ ] 甲 ⏱ 30m 📅 2031-01-02 🔁 every week on Mon',
    );
    const withBlock = '- [ ] 乙 🔁 every day ^blk';
    expect(updateTaskLine(withBlock, { quadrant: 'Q2' })).toBe(
      '- [ ] 乙 #Q2 🔁 every day ^blk',
    );
  });
});
