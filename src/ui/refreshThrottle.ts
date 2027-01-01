import { cancelTimer, scheduleTimer, type TimerHandle } from '../storage/yieldToMain';
/**
 * 后台驱动的 UI 刷新节流器（0.7.8）。
 *
 * 仓库外部事件 / 批量索引可能短时间内触发大量 onChange；统计胶囊、汇总横幅与
 * 各视图用 100–150ms 的节流窗口合并刷新，避免 O(N²) 重绘。用户主动操作由视图
 * 显式 await refresh() 或带 source='user' 的变更绕过节流立即刷新。
 */
export const UI_REFRESH_THROTTLE_MS = 120;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export interface ThrottledRefresh {
  /** 登记一次后台刷新；窗口内多次调用合并成一次尾部刷新。 */
  schedule(): void;
  /** 立即执行并清掉待触发的尾部刷新（用户操作 / 销毁前用）。 */
  flush(): void;
  /** 取消待触发的定时器（视图卸载时调用）。 */
  cancel(): void;
}

export function createThrottledRefresh(
  run: () => void | Promise<void>,
  intervalMs = UI_REFRESH_THROTTLE_MS,
): ThrottledRefresh {
  let timer: TimerHandle | null = null;
  let lastRunAt = -Infinity;
  const execute = (): void => {
    lastRunAt = nowMs();
    void Promise.resolve(run()).catch(() => undefined);
  };
  const clear = (): void => {
    if (timer !== null) {
      cancelTimer(timer);
      timer = null;
    }
  };
  return {
    schedule(): void {
      if (timer !== null) return;
      const elapsed = nowMs() - lastRunAt;
      if (elapsed >= intervalMs) {
        execute();
        return;
      }
      timer = scheduleTimer(() => {
        timer = null;
        execute();
      }, Math.max(0, intervalMs - elapsed));
    },
    flush(): void {
      clear();
      execute();
    },
    cancel(): void {
      clear();
    },
  };
}

export interface RefreshSuspensionGate {
  isSuspended(): boolean;
  onResume(listener: () => void): () => void;
}

/**
 * 订阅仓库变更：用户直接变更立即刷新，后台/外部事件按节流合并。
 * 可选传入 suspension gate：壳层 detach 时跳过后台刷新并记 dirty，reattach 时补刷一次。
 * 返回取消订阅函数（同时清理节流定时器）。
 */
export function subscribeRepositoryRefresh(
  repository: {
    onChange?: (listener: (change?: { source?: 'user' | 'background' }) => void) => () => void;
  } | undefined,
  refresh: () => void | Promise<void>,
  intervalMs = UI_REFRESH_THROTTLE_MS,
  suspension?: RefreshSuspensionGate,
): () => void {
  if (!repository || typeof repository.onChange !== 'function') return () => {};
  const throttle = createThrottledRefresh(refresh, intervalMs);
  let dirtyWhileSuspended = false;
  const unsubscribe = repository.onChange((change) => {
    if (suspension?.isSuspended()) {
      dirtyWhileSuspended = true;
      return;
    }
    if (change && change.source === 'user') {
      throttle.flush();
      return;
    }
    throttle.schedule();
  });
  const unsubscribeResume = suspension
    ? suspension.onResume(() => {
        if (!dirtyWhileSuspended) return;
        dirtyWhileSuspended = false;
        throttle.schedule();
      })
    : () => {};
  return () => {
    unsubscribeResume();
    unsubscribe();
    throttle.cancel();
  };
}
