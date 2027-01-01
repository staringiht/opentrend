/**
 * 任务行扫描：把「文件里有哪几行是任务」这件事收敛成一个纯函数。
 *
 * 为什么需要它：`VaultIndex` 的主路径依赖 `metadataCache.listItems`（真实 Obsidian
 * 会跳过围栏代码块与 frontmatter 里的 YAML 列表）。但 metadataCache 尚未就绪时
 * 需要读文件兜底；兜底若只按正则逐行扫，就会把代码块里「看起来像任务」的示例行
 * 也当成真任务，写回时改到示例代码里——这是不可接受的数据损坏。
 *
 * 因此这里按 CommonMark 的块结构做最小但正确的建模：
 * - 开头 YAML frontmatter（`---` … `---` / `...`）整段跳过；
 * - ``` / ~~~ 围栏代码块（含未闭合到文件末尾的情况）整段跳过；
 * - 其余行沿用 `isTaskLine` 判定。
 *
 * 只做块级过滤，不改任务行语法；metadataCache 与兜底扫描、测试替身、预览 vault
 * 都走同一个函数，避免三套实现互相漂移。
 */
import { isTaskLine } from './taskLine';

/** 开围栏：最多 3 个前导空格 + 至少 3 个 ` 或 ~。 */
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** 闭围栏：同字符、长度不小于开围栏，后面只允许空白。 */
function isFenceClose(line: string, char: string, length: number): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const marker = match[1] ?? '';
  return marker[0] === char && marker.length >= length;
}

/** 扫描到的一条任务行：0-based 行号 + 去掉行尾 `\r` 的整行原文。 */
export interface ScannedTaskLine {
  line: number;
  raw: string;
}

/**
 * 扫描内容里所有任务行（0-based 行号 + 行原文）。
 *
 * 跳过 frontmatter 与围栏代码块；行尾 `\r` 在返回前去掉。
 * 写回定位需要「行号 + 原文」一起用，所以这里一次扫描直接返回两条信息，
 * 避免调用方再拆一次行造成 O(行数) 的重复成本。
 */
export function scanTaskLines(content: string): ScannedTaskLine[] {
  if (!content) return [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.endsWith('\r')) lines[i] = line.slice(0, -1);
  }
  return scanTaskLinesFromLines(lines);
}

/**
 * 在已按行拆好（且已去掉行尾 `\r`）的数组上扫描任务行，
 * 供 `parseTasksFromContent` 复用同一份行数组，避免二次拆行。
 */
export function scanTaskLinesFromLines(lines: readonly string[]): ScannedTaskLine[] {
  if (!lines.length) return [];
  const result: ScannedTaskLine[] = [];
  let index = 0;

  // frontmatter 只认「开头 --- 且有闭合 ---/...」的块。
  // 开头单独一行 --- 也可能只是分隔线（未闭合时 Obsidian 不会把它当 frontmatter），
  // 这种情况必须继续往下扫，否则整篇笔记的任务都会被吞掉。
  if (/^\uFEFF?---[ \t]*$/.test(lines[0] ?? '')) {
    let close = -1;
    for (let probe = 1; probe < lines.length; probe++) {
      const raw = lines[probe] ?? '';
      if (raw === '---' || raw === '...') {
        close = probe;
        break;
      }
    }
    if (close >= 0) index = close + 1;
  }

  let fenceChar = '';
  let fenceLength = 0;
  for (; index < lines.length; index++) {
    const raw = lines[index] ?? '';
    if (fenceChar) {
      if (isFenceClose(raw, fenceChar, fenceLength)) {
        fenceChar = '';
        fenceLength = 0;
      }
      continue;
    }
    const open = FENCE_OPEN_RE.exec(raw);
    if (open) {
      const marker = open[1] ?? '```';
      const info = (open[2] ?? '').trim();
      // CommonMark：反引号围栏的 info string 里不能再出现反引号（否则是行内代码）。
      if (marker[0] !== '`' || !info.includes('`')) {
        fenceChar = marker[0] ?? '`';
        fenceLength = marker.length;
        continue;
      }
    }
    if (isTaskLine(raw)) result.push({ line: index, raw });
  }
  return result;
}

/**
 * 扫描内容里所有任务行的行号（0-based）。
 *
 * 跳过 frontmatter 与围栏代码块；行尾 `\r` 由调用方按需处理，
 * 这里只用于判断结构，不返回行内容。
 */
export function scanTaskLineNumbers(content: string): number[] {
  return scanTaskLines(content).map((item) => item.line);
}
