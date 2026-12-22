/**
 * 视图首帧：同步快照读取 + 轻量加载态。
 *
 * 温缓存或已完成扫描时，`peek*()` 可以直接给出内存数组，视图挂载时先同步
 * 画第一帧，再静默刷新对账；冷启动尚无快照时才显示一个本地化的加载提示，
 * 异步刷新完成或失败后立即移除。
 */
import type { TendRepository } from '../model/repository';
import type { Goal, Note, Project, RecurrenceRule, Task } from '../model/types';
import { t } from '../i18n';
import { createDivIn } from '../ui/dom';

function readSnapshot<T>(reader: () => T[] | null | undefined): T[] | null {
  try {
    const value = reader();
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function peekTasks(repository: TendRepository | undefined): Task[] | null {
  return readSnapshot(() => repository?.peekTasks?.());
}

export function peekProjects(repository: TendRepository | undefined): Project[] | null {
  return readSnapshot(() => repository?.peekProjects?.());
}

export function peekGoals(repository: TendRepository | undefined): Goal[] | null {
  return readSnapshot(() => repository?.peekGoals?.());
}

export function peekNotes(repository: TendRepository | undefined): Note[] | null {
  return readSnapshot(() => repository?.peekNotes?.());
}

export function peekRecurrenceRules(
  repository: TendRepository | undefined,
): RecurrenceRule[] | null {
  return readSnapshot(() => repository?.peekRecurrenceRules?.());
}

export interface ViewLoadingState {
  /** 插入并显示加载提示；重复调用不会叠加节点。 */
  show(): void;
  /** 移除加载提示（刷新完成或失败后调用）。 */
  clear(): void;
}

/** 在视图根节点内管理一个 `.tend-view-loading` 轻量加载态。 */
export function createLoadingState(root: HTMLElement, doc: Document): ViewLoadingState {
  let element: HTMLElement | null = null;
  return {
    show(): void {
      if (element) return;
      element = createDivIn(doc);
      element.className = 'tend-view-loading';
      element.setAttribute('role', 'status');
      element.setAttribute('aria-live', 'polite');
      element.textContent = t('common.loading');
      root.appendChild(element);
    },
    clear(): void {
      if (!element) return;
      element.remove();
      element = null;
    },
  };
}
