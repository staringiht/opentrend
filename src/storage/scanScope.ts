/**
 * 扫描范围匹配（本轮）。
 *
 * 规则只存规整后的库内相对路径：
 * - 以 `.md` 结尾：单篇，只匹配该文件；
 * - 其余：文件夹，匹配该目录及其全部子路径。
 *
 * 包含为空 = 全库；排除始终从结果里去掉。纯函数，索引层与测试共用。
 */
import { normalizeScanPaths } from '../settings';

/** 单条规则是否命中某个文件路径。 */
export function scanRuleMatches(rule: string, filePath: string): boolean {
  if (!rule || !filePath) return false;
  if (rule.endsWith('.md')) return filePath === rule;
  return filePath === rule || filePath.startsWith(`${rule}/`);
}

/** 文件是否在扫描范围内（先应用包含，再应用排除）。 */
export function isPathInScanScope(
  filePath: string,
  include: readonly string[],
  exclude: readonly string[],
): boolean {
  const included = include.length === 0 || include.some((rule) => scanRuleMatches(rule, filePath));
  if (!included) return false;
  return !exclude.some((rule) => scanRuleMatches(rule, filePath));
}

/** 规整后仍有意义的规则列表（给索引层用）。 */
export function normalizeScanRules(value: unknown): string[] {
  return normalizeScanPaths(value);
}
