/**
 * 跨视图的「定位到某个任务」请求。
 *
 * 搜索面板选中结果后先登记任务 id，再切到四象限；四象限视图渲染时取走这条请求，
 * 把对应行滚动到视野内并短暂高亮。只存在内存里，不落盘、不跨会话。
 *
 * 两种场景都覆盖：
 * - 从别的视图切过来：视图挂载后的首次刷新取走请求；
 * - 已经在四象限里搜索：已挂载的视图通过订阅立即消费请求。
 */

import { t } from '../i18n';

type LocateListener = () => void;

let pendingTaskId: string | null = null;
const listeners = new Set<LocateListener>();

/** 登记一条定位请求并通知已挂载的四象限视图。 */
export function requestTaskLocate(taskId: string): void {
  pendingTaskId = taskId;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error(t('locate.listenerFailed'), error);
    }
  }
}

/** 取走当前定位请求；没有时返回 null。 */
export function takeTaskLocate(): string | null {
  const id = pendingTaskId;
  pendingTaskId = null;
  return id;
}

/** 是否有待消费的定位请求。 */
export function hasPendingTaskLocate(): boolean {
  return pendingTaskId !== null;
}

/** 订阅「有新的定位请求」，返回取消订阅函数。 */
export function onTaskLocate(listener: LocateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 清空定位请求与订阅（壳销毁时调用）。 */
export function clearTaskLocate(): void {
  pendingTaskId = null;
  listeners.clear();
}
