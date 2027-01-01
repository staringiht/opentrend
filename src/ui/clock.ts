/**
 * 全局时钟驱动（F-09）。
 *
 * 整个壳只跑一个 `setInterval`：状态栏、问候卡、日期、便签时间线的当前时间线
 * 都订阅同一个 tick。订阅者卸载时必须调用返回的解绑函数，最后一个订阅者离开时
 * 定时器会被真正清掉，避免视图切走后还空转。
 *
 * 测试可注入 `now()`（固定时间）与 `intervalMs`（配合 fake timers）。
 */

import { t } from '../i18n';

/** 取消订阅函数。 */
export type ClockUnsubscribe = () => void;

/** 时钟监听器：每个 tick 收到「现在」。 */
export type ClockListener = (now: Date) => void;

export interface TendClock {
  /** 当前时间（每次调用都重新取，不缓存）。 */
  now: () => Date;
  /**
   * 订阅 tick；订阅时立即用当前时间回调一次，保证首帧不空白。
   * 返回取消订阅函数。
   */
  subscribe(listener: ClockListener): ClockUnsubscribe;
  /** 暂停 tick 定时器但保留订阅（壳脱离 DOM 时使用，可选）。 */
  pause?(): void;
  /** 恢复 tick 定时器（重新挂载时使用，可选）。 */
  resume?(): void;
  /** 停止定时器并清空订阅（壳销毁时调用）。 */
  dispose(): void;
}

export interface ClockOptions {
  /** 时钟源，默认 `() => new Date()`。 */
  now?: () => Date;
  /** tick 间隔，默认 1000ms。 */
  intervalMs?: number;
  /** 定时器宿主，测试可注入。 */
  win?: Pick<Window, 'setInterval' | 'clearInterval'>;
}

/**
 * 创建时钟。只在第一个订阅者出现时启动定时器。
 */
export function createClock(options: ClockOptions = {}): TendClock {
  const now = options.now ?? (() => new Date());
  const intervalMs = Math.max(50, options.intervalMs ?? 1000);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const listeners = new Set<ClockListener>();
  let timer: number | null = null;
  let disposed = false;
  let paused = false;

  const tick = (): void => {
    const current = now();
    // 复制一份，允许监听器在回调里退订
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch (error) {
        console.error(t('ui.clock.listenerFailed'), error);
      }
    }
  };

  const start = (): void => {
    if (disposed || paused || timer !== null || !win) return;
    timer = win.setInterval(tick, intervalMs);
  };

  const stop = (): void => {
    if (timer === null) return;
    win?.clearInterval(timer);
    timer = null;
  };

  return {
    now,
    subscribe(listener: ClockListener): ClockUnsubscribe {
      if (disposed) return () => {};
      listeners.add(listener);
      start();
      try {
        listener(now());
      } catch (error) {
        console.error(t('ui.clock.listenerFailed'), error);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    pause(): void {
      if (disposed) return;
      paused = true;
      stop();
    },
    resume(): void {
      if (disposed) return;
      paused = false;
      if (listeners.size > 0) start();
    },
    dispose(): void {
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}

/** 两位补零。 */
export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 状态栏时钟文案 `HH:mm:ss`。 */
export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
