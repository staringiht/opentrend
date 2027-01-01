/**
 * 顶栏「消息」胶囊。
 *
 * 与统计胶囊同一套视觉（`.tend-chip`），但数字不是 `OverviewCounts` 的一项：
 * 口径是打开库汇总的三项之和 —— 今日到期 + 逾期 + 未处理收件箱，统一走
 * `buildVaultDigest` / `countAttention`，避免另写一套筛选。
 *
 * 点击由壳接到横幅的手动重开；这里只负责数字刷新与把点击事件交出去。
 */
import { buildVaultDigest, countAttention } from '../model/attention';
import type { TendRepository } from '../model/repository';
import { todayLocal } from '../storage/date';
import type { TendClock } from './clock';
import { t } from '../i18n';
import { createElIn, createSpanIn } from './dom';
import { subscribeRepositoryRefresh } from './refreshThrottle';


export interface MessagesChipOptions {
  repository: TendRepository;
  /** 点击「消息」：壳据此重开 / 滚动横幅，或提示暂无新消息。 */
  onOpen(): void;
  now?: () => Date;
  /** 与统计胶囊共用全局时钟：跨日后今日到期 / 逾期要跟着变。 */
  clock?: TendClock;
}

export interface MessagesChip {
  readonly root: HTMLElement;
  /** 当前数字（测试 / 诊断用）。 */
  count(): number;
  refresh(): Promise<void>;
  pause?(): void;
  resume?(): void;
  destroy(): void;
}

/**
 * 在 `.tend-chips` 行内插入第一枚胶囊（紧贴「便签」左侧）。
 *
 * 返回的根节点就是按钮本身；销毁时只移除这一枚，不影响其它统计胶囊。
 */
export function mountMessagesChip(
  container: HTMLElement,
  options: MessagesChipOptions,
): MessagesChip {
  const doc = container.ownerDocument;
  const root = createElIn(doc, 'button');
  root.type = 'button';
  root.className = 'tend-chip';
  root.setAttribute('data-tend-chip', 'messages');
  root.setAttribute('title', t('ui.messages.title'));

  const label = createSpanIn(doc);
  label.className = 'tend-chip-label';
  label.textContent = t('ui.messages.label');
  const value = createElIn(doc, 'b');
  value.className = 'tend-chip-value';
  value.textContent = '0';
  root.append(label, value);
  root.addEventListener('click', () => options.onOpen());
  container.insertBefore(root, container.firstChild);

  let attentionCount = 0;
  let disposed = false;
  let queued = false;
  let pending: Promise<void> | null = null;
  const currentNow = (): Date => options.clock?.now() ?? (options.now ?? (() => new Date()))();
  let lastToday = todayLocal(currentNow());

  const paint = (): void => {
    const next = String(attentionCount);
    if (value.textContent !== next) value.textContent = next;
    root.setAttribute('aria-label', t('ui.messages.aria', { count: attentionCount }));
  };

  const recompute = async (): Promise<void> => {
    const repository = options.repository;
    if (!repository || typeof repository.listTasks !== 'function') return;
    try {
      const snapshot =
        typeof repository.getTaskSnapshot === 'function' ? repository.getTaskSnapshot() : null;
      const tasks = snapshot ? [...snapshot.tasks] : await repository.listTasks();
      if (disposed) return;
      const inboxPath = repository.getInboxPath?.() ?? '';
      const today = todayLocal(currentNow());
      const digest = buildVaultDigest(tasks, today, inboxPath);
      attentionCount = countAttention(digest);
      lastToday = today;
      paint();
    } catch (error) {
      // 与统计胶囊一致：数据源失败时保留上一次数字，不把视图搞崩。
      console.error(t('ui.messages.refreshFailed'), error);
    }
  };

  const refresh = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (pending) {
      queued = true;
      return pending;
    }
    pending = recompute().finally(() => {
      pending = null;
      if (queued && !disposed) {
        queued = false;
        void refresh();
      }
    });
    return pending;
  };

  let suspended = false;
  let dirtyWhileSuspended = false;
  const resumeListeners = new Set<() => void>();
  const suspension = {
    isSuspended: () => suspended,
    onResume: (fn: () => void) => {
      resumeListeners.add(fn);
      return () => {
        resumeListeners.delete(fn);
      };
    },
  };

  const unsubscribe = subscribeRepositoryRefresh(
    options.repository,
    refresh,
    undefined,
    suspension,
  );

  // 跨日：任务没变，但今日到期 / 逾期会换类，数字必须跟着重算。
  const unsubscribeClock =
    options.clock?.subscribe(() => {
      if (disposed) return;
      if (suspended) {
        if (todayLocal(currentNow()) !== lastToday) dirtyWhileSuspended = true;
        return;
      }
      if (todayLocal(currentNow()) === lastToday) return;
      void refresh();
    }) ?? (() => {});

  void refresh();

  return {
    root,
    count(): number {
      return attentionCount;
    },
    refresh,
    pause(): void {
      suspended = true;
    },
    resume(): void {
      if (!suspended) return;
      suspended = false;
      const shouldRefresh = dirtyWhileSuspended || todayLocal(currentNow()) !== lastToday;
      dirtyWhileSuspended = false;
      for (const listener of [...resumeListeners]) listener();
      if (shouldRefresh && !disposed) void refresh();
    },
    destroy(): void {
      disposed = true;
      resumeListeners.clear();
      unsubscribeClock();
      unsubscribe();
      root.remove();
    },
  };
}
