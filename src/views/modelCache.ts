/**
 * 版本化模型记忆化工具（0.8 架构收敛）。
 *
 * 将 `TableModelCache` 模式泛化为可复用的轻量单槽缓存：
 * 只有传入的依赖键数组（引用 / 版本号 / 筛选条件）任一项发生 `Object.is` 变化时
 * 才重新计算，避免视图每次本地交互或同版本刷新都重复全量归类 / 排序。
 */

export interface VersionedMemo<TArgs extends readonly unknown[], TResult> {
  get(...args: TArgs): TResult;
  invalidate(): void;
}

export function createVersionedMemo<TArgs extends readonly unknown[], TResult>(
  compute: (...args: TArgs) => TResult,
): VersionedMemo<TArgs, TResult> {
  let hasValue = false;
  let lastArgs: readonly unknown[] = [];
  let lastResult!: TResult;

  return {
    get(...args: TArgs): TResult {
      if (hasValue && args.length === lastArgs.length) {
        let same = true;
        for (let i = 0; i < args.length; i++) {
          if (!Object.is(args[i], lastArgs[i])) {
            same = false;
            break;
          }
        }
        if (same) return lastResult;
      }
      lastResult = compute(...args);
      lastArgs = args;
      hasValue = true;
      return lastResult;
    },
    invalidate(): void {
      hasValue = false;
      lastArgs = [];
    },
  };
}
