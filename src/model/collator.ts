/**
 * Shared Intl.Collator instances so O(N log N) sort comparators don't
 * re-initialize ICU collation on every comparison.
 */
export const zhCollator = new Intl.Collator('zh-Hans-CN');
export const defaultCollator = new Intl.Collator();
export const compareZh = zhCollator.compare;
export const compareDefault = defaultCollator.compare;

/** Fast deterministic code-unit string comparison (for paths / ids). */
export function compareCodeUnit(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
