/**
 * 主线程让出工具（0.7.8 启动优化）。
 *
 * 大批量扫描 / 校验 / 序列化时在 8–10ms 或 25–50 项后主动让出一次主线程，
 * 避免长时间占用导致 Obsidian 卡顿甚至被判定无响应。
 *
 * 刻意不依赖 `requestAnimationFrame`：后台窗口 / 部分宿主里 rAF 会被暂停，
 * 只用它会让扫描永远停住。优先 `MessageChannel`（宏任务、延迟最低），
 * 不可用时退回 `setTimeout(0)`。
 */

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

let sharedChannel: MessageChannel | null = null;
let sharedChannelCtor: typeof MessageChannel | null = null;
let sharedChannelBroken = false;
const yieldQueue: Array<() => void> = [];
let yieldScheduled = false;

function getSharedChannel(): MessageChannel | null {
  if (typeof MessageChannel === 'undefined') return null;
  if (sharedChannel && sharedChannelCtor !== MessageChannel) {
    // Global constructor was replaced (e.g., polyfill/instrumentation): recreate once.
    if (!yieldQueue.length) {
      try {
        sharedChannel.port1.close();
        sharedChannel.port2.close();
      } catch {
        // Ignore close errors.
      }
      sharedChannel = null;
      sharedChannelBroken = false;
    }
  }
  if (sharedChannelBroken) return null;
  if (!sharedChannel) {
    try {
      const channel = new MessageChannel();
      sharedChannelCtor = MessageChannel;
      channel.port1.onmessage = () => {
        yieldScheduled = false;
        const count = yieldQueue.length;
        for (let i = 0; i < count; i++) {
          const resolve = yieldQueue.shift();
          resolve?.();
        }
        if (yieldQueue.length && !yieldScheduled) {
          yieldScheduled = true;
          try {
            channel.port2.postMessage(null);
          } catch {
            flushYieldQueue();
          }
        }
      };
      // Avoid keeping Node.js / Vitest event loops alive on idle port.
      (channel.port1 as unknown as { unref?: () => void }).unref?.();
      (channel.port2 as unknown as { unref?: () => void }).unref?.();
      sharedChannel = channel;
    } catch {
      sharedChannelBroken = true;
      return null;
    }
  }
  return sharedChannel;
}

function flushYieldQueue(): void {
  yieldScheduled = false;
  while (yieldQueue.length) {
    yieldQueue.shift()?.();
  }
}

export function yieldToMain(): Promise<void> {
  const channel = getSharedChannel();
  if (channel) {
    return new Promise((resolve) => {
      yieldQueue.push(resolve);
      if (!yieldScheduled) {
        yieldScheduled = true;
        try {
          channel.port2.postMessage(null);
        } catch {
          sharedChannelBroken = true;
          sharedChannel = null;
          flushYieldQueue();
        }
      }
    });
  }
  return new Promise((resolve) => {
    scheduleTimer(resolve, 0);
  });
}

/** 判断距离上次让出是否已经超过预算。 */
export function shouldYield(lastYieldAt: number, budgetMs = 8): boolean {
  return nowMs() - lastYieldAt >= budgetMs;
}

export interface TimeSlicer {
  /** 记录从何时开始计时。 */
  reset(): void;
  /** 达到时间预算或条数上限时让出主线程；返回是否真的让出过。 */
  maybeYield(itemsSinceYield?: number): Promise<boolean>;
}

/**
 * 创建一个时间片让出器：每 `budgetMs`（默认 8ms）或 `maxItems`（默认 32）
 * 让出一次主线程。调用方在循环里 `await slicer.maybeYield()` 即可。
 */
export function createTimeSlicer(options: { budgetMs?: number; maxItems?: number } = {}): TimeSlicer {
  const budgetMs = options.budgetMs ?? 8;
  const maxItems = options.maxItems ?? 32;
  let lastYieldAt = nowMs();
  let count = 0;
  return {
    reset(): void {
      lastYieldAt = nowMs();
      count = 0;
    },
    async maybeYield(itemsSinceYield = 1): Promise<boolean> {
      count += itemsSinceYield;
      if (count < maxItems && !shouldYield(lastYieldAt, budgetMs)) return false;
      await yieldToMain();
      lastYieldAt = nowMs();
      count = 0;
      return true;
    },
  };
}

export type TimerHandle = ReturnType<typeof setTimeout> | number;

const nodeTimers: {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
} = { setTimeout, clearTimeout };

/** 浏览器/Obsidian 宿主走 window.setTimeout，纯 Node 单测回退宿主定时器。 */
export function scheduleTimer(fn: () => void, ms: number): TimerHandle {
  if (typeof window !== 'undefined') return window.setTimeout(fn, ms);
  return nodeTimers.setTimeout(fn, ms);
}

export function cancelTimer(handle: TimerHandle): void {
  if (typeof window !== 'undefined') {
    window.clearTimeout(handle as number);
    return;
  }
  nodeTimers.clearTimeout(handle);
}
