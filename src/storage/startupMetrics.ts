/**
 * 轻量启动耗时 / 索引诊断指标（0.7.8）。
 *
 * 只记录数字：绝不记录笔记正文、标题或任何用户文本。全部保存在内存里，
 * 不写 data.json / 缓存文件。
 */
export interface StartupMetrics {
  /** onload() 同步执行耗时（毫秒）。 */
  onloadMs: number;
  /** 从 onload 开始到 workspace layoutReady 的耗时（毫秒）。 */
  layoutReadyMs: number;
  /** 从 onload 开始到后台索引真正启动的耗时（毫秒）。 */
  indexStartMs: number;
  /** 从 onload 开始到首帧可绘制（rAF / 宏任务）的耗时（毫秒）。 */
  firstPaintReadyMs: number;
  /** 从 onload 开始到完整索引扫描完成的耗时（毫秒）。 */
  indexCompleteMs: number;
  /** 本次启动从 index-cache.json 水合的文件数。 */
  cacheHitFiles: number;
  /** 最近一轮完整扫描真正读盘解析的文件数。 */
  parsedFiles: number;
  /** 成功写入 index-cache.json 的次数（含原子重命名）。 */
  cacheWrites: number;
  /** 因不在扫描范围内而立即丢弃的 vault / metadata 事件数。 */
  droppedOutOfScopeEvents: number;
}

export function createEmptyStartupMetrics(): StartupMetrics {
  return {
    onloadMs: 0,
    layoutReadyMs: 0,
    indexStartMs: 0,
    firstPaintReadyMs: 0,
    indexCompleteMs: 0,
    cacheHitFiles: 0,
    parsedFiles: 0,
    cacheWrites: 0,
    droppedOutOfScopeEvents: 0,
  };
}
