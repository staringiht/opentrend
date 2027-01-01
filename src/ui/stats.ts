/**
 * 顶栏统计胶囊（F-06）。
 *
 * 五枚：便签 / 任务 / 项目 / 今日到期 / 收藏。数字全部由 Repository 实时计算，
 * 点击分别跳到 home / todo / project / day / todo。
 *
 * 「收藏」是真实数字（笔记与项目 frontmatter 的 `starred`），不是占位；
 * 点它去四象限，因为收藏正是任务所在的清单。原型里的「更多」属于工作台入口，
 * 仍是刻意不做的假按钮。
 *
 * 刷新策略：`onChange` 只标记 dirty，用一次微任务合并同一轮的多条变更，
 * 避免批量生成任务时每行都全量重算。
 */
import type { ViewId } from '../router';
import { countOverview, type OverviewCounts } from '../model/home';
import type { TendRepository } from '../model/repository';
import { todayLocal } from '../storage/date';
import type { TendClock } from './clock';
import { t } from '../i18n';
import { createDivIn, createElIn, createSpanIn } from './dom';
import { subscribeRepositoryRefresh } from './refreshThrottle';


export interface StatsChipDefinition {
  id: keyof OverviewCounts;
  label: string;
  view: ViewId;
}

/** 五枚胶囊的固定顺序与跳转目标。 */
export const STATS_CHIPS: readonly StatsChipDefinition[] = [
  { id: 'notes', label: t('ui.stats.notes'), view: 'home' },
  { id: 'openTasks', label: t('ui.stats.tasks'), view: 'todo' },
  { id: 'activeProjects', label: t('ui.stats.projects'), view: 'project' },
  { id: 'dueToday', label: t('ui.stats.dueToday'), view: 'day' },
  { id: 'favorites', label: t('ui.stats.favorites'), view: 'todo' },
] as const;

export interface StatsChipsOptions {
  repository: TendRepository;
  /** 点击胶囊时跳转。 */
  navigate(view: ViewId): void;
  /** 显示一条轻提示（点击时反馈数量）。 */
  toast?(message: string): void;
  /** 时钟，测试注入。 */
  now?: () => Date;
  /** 全局时钟：跨日后「今日到期」要跟列表一起换日，不能停在昨天。 */
  clock?: TendClock;
}

export interface StatsChips {
  readonly root: HTMLElement;
  /** 立即重算一次。 */
  refresh(): Promise<void>;
  /** 壳层脱离容器时暂停仓库刷新。 */
  pause?(): void;
  /** 壳层挂回容器时恢复并在期间有变更时补刷一次。 */
  resume?(): void;
  /** 当前数字（测试 / 无障碍文案用）。 */
  counts(): OverviewCounts;
  destroy(): void;
}

/**
 * 在容器里渲染四枚胶囊并订阅仓库变更。
 */
export function mountStatsChips(container: HTMLElement, options: StatsChipsOptions): StatsChips {
  const doc = container.ownerDocument;
  const root = createDivIn(doc);
  root.className = 'tend-chips';

  // 测试与预览用空 Repository 时也要能跑：先占位，数据到位后刷新
  if (!container.querySelector('.tend-topbar')) {
    // 非顶栏挂载点（未来侧栏）时保持同样结构，不影响样式
  }
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', t('ui.stats.aria'));

  const values = new Map<keyof OverviewCounts, HTMLElement>();
  for (const chip of STATS_CHIPS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-chip';
    button.setAttribute('data-tend-chip', chip.id);
    button.setAttribute('title', t('ui.stats.view', { label: chip.label }));

    const label = createSpanIn(doc);
    label.className = 'tend-chip-label';
    label.textContent = chip.label;
    const value = createElIn(doc, 'b');
    value.className = 'tend-chip-value';
    value.textContent = '0';
    button.append(label, value);
    button.addEventListener('click', () => {
      const current = counts;
      options.toast?.(t('ui.stats.toast', { label: chip.label, count: current[chip.id] }));
      options.navigate(chip.view);
    });
    root.appendChild(button);
    values.set(chip.id, value);
  }
  container.appendChild(root);

  let counts: OverviewCounts = countOverview([], [], [], '');
  let disposed = false;
  let queued = false;
  let pending: Promise<void> | null = null;
  const currentNow = (): Date => options.clock?.now() ?? (options.now ?? (() => new Date()))();
  /** 上次算数用的日期；跨日必须重算，否则「今日到期」会停在昨天。 */
  let lastToday = todayLocal(currentNow());

  const paint = (): void => {
    for (const [id, element] of values) {
      const next = String(counts[id]);
      if (element.textContent !== next) element.textContent = next;
    }
    root.setAttribute(
      'aria-label',
      t('ui.stats.summary', {
        notes: counts.notes,
        tasks: counts.openTasks,
        projects: counts.activeProjects,
        due: counts.dueToday,
        favorites: counts.favorites,
      }),
    );
  };

  const recompute = async (): Promise<void> => {
    const repository = options.repository;
    if (!repository || typeof repository.listTasks !== 'function') return;
    try {
      const snapshot =
        typeof repository.getTaskSnapshot === 'function' ? repository.getTaskSnapshot() : null;
      // 顶栏只数便签数量与收藏，读 frontmatter 摘要即可；绝不触发全量正文读盘。
      const notesPromise =
        typeof repository.listNoteSummaries === 'function'
          ? repository.listNoteSummaries()
          : repository.listNotes();
      const [tasks, notes, projects] = await Promise.all([
        snapshot ? Promise.resolve([...snapshot.tasks]) : repository.listTasks(),
        notesPromise,
        repository.listProjects(),
      ]);
      if (disposed) return;
      const today = todayLocal(currentNow());
      counts = countOverview(tasks, notes, projects, today);
      lastToday = today;
      paint();
    } catch (error) {
      // 数据源失败时胶囊保留上一次的数字，不把视图搞崩
      console.error(t('ui.stats.refreshFailed'), error);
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

  // 与视图共用同一个 tick：日期变了就重算，任务本身没变也要换「今天」。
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
    counts(): OverviewCounts {
      return { ...counts };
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
