/**
 * 打开库汇总横幅（M6-1）。
 *
 * 形态：主视图顶部**一条**会话级横幅（不是短暂 toast、不是系统通知、不后台保活、
 * 不重复弹出）。关闭后本次 Obsidian 会话不再出现；判断交给调用方（壳注入）。
 *
 * 数据口径全部走 `model/attention.ts` 的纯函数：
 * - 今日到期：未完成且 `📅` == 今天（复用 `isDueToday`）；
 * - 逾期：未完成且 `📅` 早于今天；
 * - 收件箱未处理：`<Tend 根目录>/收件箱.md` 里未完成的行。
 *
 * 关键实现约束：**等索引与 metadata 就绪后再出数**。宿主刚加载时 metadataCache
 * 可能还没解析完，`listItems: []` 不代表「库里没有任务」；先出 0 再跳成 12 比不显示更糟。
 */
import { t } from '../i18n';
import type { Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import { setIcon, createElIn, createDivIn, createSpanIn } from './dom';
import {
  buildVaultDigest,
  formatDigestText,
  hasAttention,
  type VaultDigest,
} from '../model/attention';
import { todayLocal } from '../storage/date';
import type { TendClock } from './clock';
import { subscribeRepositoryRefresh } from './refreshThrottle';

export interface AttentionBannerOptions {
  /** 横幅挂载点（主视图内容区，插在最前面）。 */
  container: HTMLElement;
  repository: TendRepository;
  now?: () => Date;
  /** 全局时钟：跨日时重算「今天」，与待办 / 日待办 / 统计芯片共用同一份 tick。 */
  clock?: TendClock;
  /** 是否允许这一次显示（壳用来实现「每个库会话最多一次」）。 */
  shouldShow?(): boolean;
  /** 横幅真的显示了：调用方据此标记本会话已用掉这一次。 */
  onShown?(): void;
  /** 用户点了横幅上的 ×：调用方据此记录「本会话已被用户关闭」。 */
  onDismissed?(): void;
  /** 手动重开确实要插入横幅前调用：清掉会话 dismissed，并保持自动额度已用。 */
  prepareManualReopen?(): void;
  /**
   * 首轮出示尝试结束：已经插入 DOM，或已判定当前无需出示（三项全 0）。
   *
   * 打开库补生成必须等这一步之后才写回，否则首次汇总拿到的是写回后的快照。
   * 只报一次；后续仓库变化触发的刷新不会重复报。
   */
  onFirstAttempt?(): void;
  /** 点击汇总里的数字跳到对应视图。 */
  navigate?(view: 'day' | 'todo'): void;
  /** 逾期 / 收件箱直接打开待办清单里对应的固定列表。 */
  openTodoList?(list: 'overdue' | 'inbox'): void;
  /** 打开「安排收件箱」面板。 */
  openInboxPlanner?(tasks: readonly Task[]): void;
  toast?(message: string): void;
}

/** 「消息」胶囊点击后的手动重开结果。 */
export type AttentionReopenResult = 'shown' | 'already-visible' | 'empty';

export interface AttentionBanner {
  readonly root: HTMLElement;
  /** 重新计算并重绘（数据变化后调用）。 */
  refresh(): Promise<void>;
  /**
   * 手动重开（顶栏「消息」调用）。
   *
   * - 已显示：滚到可见，不关闭；
   * - 已关闭 / 当前未显示且仍有待关注项：清除本地 dismissed 并重新插入；
   * - 三项全 0：不插入空横幅。
   *
   * 绕过 `shouldShow`：自动出示额度仍然算已用掉，但手动路径必须能重开。
   */
  reopen(): AttentionReopenResult;
  pause?(): void;
  resume?(): void;
  destroy(): void;
}

/** 横幅里最多列几条收件箱标题，避免长成第二个列表。 */
const INBOX_PREVIEW_LIMIT = 3;

/**
 * 等 metadata 就绪的上限。
 *
 * 正常宿主会在首轮解析后发 `resolved`（或早已 `layoutReady`），等不到才是异常。
 * 但「等一个永远不来的信号」的后果是功能静默不出现——比先出一次数更糟，
 * 所以设一个上限：超过就按当前索引出数，宁可数字可能偏小也不要一直空着。
 * 一次性定时器，不是轮询、不是后台保活。
 */
const METADATA_WAIT_LIMIT_MS = 8000;

/**
 * 等仓储的完整任务快照，最多等 {@link METADATA_WAIT_LIMIT_MS}。
 *
 * 优先用 `whenTaskScanSettled()`：官方宿主上第一次 `resolved` 可能早于每个文件
 * 的缓存真值，只等 metadata 会拿到空 `listItems` 扫出的 0。没有该能力时退回
 * `whenMetadataSettled()`，保持旧实现 / 测试替身的行为。
 *
 * 超时后把仍在等待的 promise 交回调用方：快照迟到就绪时必须再算一次，
 * 否则一次偏小的快照会被冻到整场会话（正式窗口实测 0/2/0）。
 * 打开库自动补生成也复用同一个等待上限，不再另做轮询或保活定时器。
 */
export async function waitForMetadata(
  repository: TendRepository,
): Promise<{ timedOut: boolean; pending: Promise<void> | null }> {
  const waitForScan =
    typeof repository.whenTaskScanSettled === 'function'
      ? () => repository.whenTaskScanSettled!()
      : typeof repository.whenMetadataSettled === 'function'
        ? () => repository.whenMetadataSettled!()
        : null;
  if (!waitForScan) {
    return { timedOut: false, pending: null };
  }
  const pending = waitForScan();
  let timer: number | null = null;
  const limit = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(true), METADATA_WAIT_LIMIT_MS);
  });
  try {
    const timedOut = await Promise.race([
      pending.then(
        () => false,
        () => false,
      ),
      limit,
    ]);
    // 等到的是完整任务快照；只有走满 8 秒上限时才按当前索引出数，
    // 并把仍挂着的快照 promise 交回调用方武装迟到纠正。
    return { timedOut, pending: timedOut ? pending : null };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

export function mountAttentionBanner(options: AttentionBannerOptions): AttentionBanner {
  const doc = options.container.ownerDocument;
  const repository = options.repository;
  const now = options.now ?? (() => new Date());
  /** 时钟优先：壳注入全局时钟，保证跨日与列表同步；测试可直接给 now。 */
  const currentNow = (): Date => options.clock?.now() ?? now();

  const root = createElIn(doc, 'section');
  root.className = 'tend-attention';
  root.setAttribute('data-tend-attention', '');
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');

  let digest: VaultDigest = { dueToday: [], overdue: [], inbox: [] };
  let dismissed = false;
  let disposed = false;
  /** 真的插进 DOM 才算用掉「每会话一次」，空快照 / 被 gate 拒绝都不算。 */
  let revealed = false;
  /** 当前是否在 DOM 里：手动重开据此区分「已显示，滚动」与「重新插入」。 */
  let visible = false;
  /** 首轮扫描 + 出示判定只报一次，供打开库补生成排队。 */
  let firstAttemptReported = false;
  const reportFirstAttempt = (): void => {
    if (firstAttemptReported) return;
    firstAttemptReported = true;
    options.onFirstAttempt?.();
  };
  /** 上次计算用的「今天」：跨日时重新算，不把昨天的到期口径留到明天。 */
  let lastToday = todayLocal(currentNow());
  /** metadata 的等待只做一次；之后仓库每次变化都直接按当前索引重算。 */
  let firstLoad = true;
  let metadataCorrectionArmed = false;
  /** 同一时刻只跑一条刷新链；计算期间来的变更合并成一次重跑。 */
  let refreshAgain = false;
  let refreshPromise: Promise<void> | null = null;

  const close = createElIn(doc, 'button');
  close.type = 'button';
  close.className = 'tend-attention-x';
  close.setAttribute('aria-label', t('digest.closeAria'));
  close.setAttribute('title', t('digest.closeTitle'));
  setIcon(
    close,
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  );
  close.addEventListener('click', () => {
    dismissed = true;
    visible = false;
    root.remove();
    options.onDismissed?.();
  });

  const body = createDivIn(doc);
  body.className = 'tend-attention-body';

  const headlineRow = createDivIn(doc);
  headlineRow.className = 'tend-attention-headline';
  const headlineText = createSpanIn(doc);
  headlineText.className = 'tend-attention-title';
  headlineRow.appendChild(headlineText);

  const counts = createDivIn(doc);
  counts.className = 'tend-attention-counts';

  const detailRow = createDivIn(doc);
  detailRow.className = 'tend-attention-detail';
  const detailText = createSpanIn(doc);
  detailText.className = 'tend-attention-detailtext';
  const inboxPreview = createSpanIn(doc);
  inboxPreview.className = 'tend-attention-inboxlist';

  const actions = createDivIn(doc);
  actions.className = 'tend-attention-actions';
  const planButton = createElIn(doc, 'button');
  planButton.type = 'button';
  planButton.className = 'tend-attention-btn tend-attention-btn-primary';
  planButton.setAttribute('data-tend-attention-plan', '');
  planButton.textContent = t('digest.plan');
  planButton.addEventListener('click', () => {
    options.openInboxPlanner?.(digest.inbox);
  });

  detailRow.append(detailText, inboxPreview);
  actions.append(planButton);
  body.append(headlineRow, counts, detailRow, actions);
  root.append(body, close);

  /** 一枚可点的数字胶囊：`今日到期 3`。 */
  const count = (label: string, value: number, tone: 'due' | 'overdue' | 'inbox'): HTMLElement => {
    const chip = createElIn(doc, 'button');
    chip.type = 'button';
    chip.className = `tend-attention-chip tend-attention-chip-${tone}`;
    chip.setAttribute('data-tend-attention-count', tone);
    chip.disabled = value === 0;
    const name = createSpanIn(doc);
    name.textContent = label;
    const number = createElIn(doc, 'b');
    number.textContent = String(value);
    chip.append(name, number);
    chip.addEventListener('click', () => {
      if (tone === 'due') {
        options.navigate?.('day');
        return;
      }
      if (options.openTodoList) {
        options.openTodoList(tone === 'inbox' ? 'inbox' : 'overdue');
        return;
      }
      options.navigate?.('todo');
    });
    return chip;
  };

  const paint = (): void => {
    if (disposed) return;
    const text = formatDigestText(digest);
    headlineText.textContent = text.headline;
    // 日期很稀时主动降级并给出「不是没做」的线索：三项全 0 时不摆一条空横幅。
    root.classList.toggle('tend-attention-quiet', !hasAttention(digest));
    root.classList.toggle('tend-attention-empty', digest.overdue.length === 0);

    counts.textContent = '';
    counts.append(
      count(t('digest.countDue'), digest.dueToday.length, 'due'),
      count(t('digest.countOverdue'), digest.overdue.length, 'overdue'),
      count(t('digest.countInbox'), digest.inbox.length, 'inbox'),
    );

    detailText.textContent = text.detail;
    inboxPreview.textContent = '';
    const preview = digest.inbox.slice(0, INBOX_PREVIEW_LIMIT);
    for (const task of preview) {
      const item = createSpanIn(doc);
      item.className = 'tend-attention-inboxitem';
      item.textContent = task.title || t('digest.untitled');
      item.setAttribute('title', t('digest.lineTitle', { path: task.filePath, line: task.line + 1 }));
      inboxPreview.appendChild(item);
    }
    if (digest.inbox.length > preview.length) {
      const more = createSpanIn(doc);
      more.className = 'tend-attention-inboxmore';
      more.textContent = t('digest.more', { count: digest.inbox.length });
      inboxPreview.appendChild(more);
    }

    planButton.hidden = digest.inbox.length === 0;
    planButton.textContent =
      digest.inbox.length > 0 ? t('digest.planCount', { count: digest.inbox.length }) : t('digest.plan');
  };

  const reveal = (): void => {
    if (disposed || dismissed || revealed) return;
    // 空快照（索引 / metadata 还没补齐）不消耗「每会话一次」：先不显示、也不置位，
    // 下一次 refresh 拿到真数仍然会弹。反过来，一旦真的插进 DOM 就不再重复。
    if (!hasAttention(digest)) return;
    if (options.shouldShow && !options.shouldShow()) return;
    options.onShown?.();
    revealed = true;
    visible = true;
    options.container.insertBefore(root, options.container.firstChild);
  };

  /** 手动重开：绕过自动额度，但空汇总不弹空横幅。 */
  const reopen = (): AttentionReopenResult => {
    if (disposed) return 'empty';
    if (visible) {
      root.scrollIntoView?.({ block: 'nearest' });
      return 'already-visible';
    }
    if (!hasAttention(digest)) return 'empty';
    // 会话态在插入前才清 dismissed：空汇总点击不应把「本会话已被关闭」抹掉。
    options.prepareManualReopen?.();
    dismissed = false;
    revealed = true;
    visible = true;
    options.container.insertBefore(root, options.container.firstChild);
    return 'shown';
  };

  /** 算一次并重绘；metadata 只在第一轮等，之后都按仓储当前扫描结果出数。 */
  const compute = async (): Promise<void> => {
    // 空 Repository（壳/预览的空实现）不是错误：直接不出数，与统计胶囊同口径。
    if (typeof repository.listTasks !== 'function') {
      reportFirstAttempt();
      return;
    }
    try {
      if (firstLoad) {
        firstLoad = false;
        const wait = await waitForMetadata(repository);
        if (disposed) return;
        // 等到上限仍没就绪：先按当前索引出数，但 metadata 真正补全后再纠正一次。
        // 没有这一步，一次偏小的快照会一直留到会话结束（正式宿主实测）。
        if (wait.timedOut && wait.pending && !metadataCorrectionArmed) {
          metadataCorrectionArmed = true;
          void wait.pending
            .then(() => {
              if (!disposed) void refresh();
            })
            .catch(() => {
              /* 等不到就维持当前数字；下一次仓库变化仍会重算 */
            });
        }
      }
      const inboxPath = repository.getInboxPath?.() ?? '';
      const snapshot =
        typeof repository.getTaskSnapshot === 'function' ? repository.getTaskSnapshot() : null;
      const tasks = snapshot ? [...snapshot.tasks] : await repository.listTasks();
      if (disposed) return;
      digest = buildVaultDigest(tasks, todayLocal(currentNow()), inboxPath);
      lastToday = todayLocal(currentNow());
      paint();
      reveal();
      // 插入 DOM 或判定无需出示都算「首次出示尝试」；写回必须排在这之后。
      reportFirstAttempt();
    } catch (error) {
      // 汇总失败不该影响主视图：静默降级，下次数据变化再试
      console.error(t('digest.failed'), error);
      // 扫描失败时横幅不会出现，不能让打开库补生成一直等下去。
      reportFirstAttempt();
    }
  };

  /**
   * 重新计算并重绘。
   *
   * 连续调用会合并：计算期间又来的变更只标记「再跑一次」，不会并发读索引，
   * 也不会让先发后到的旧结果覆盖新结果。返回值在所有合并重跑结束后才 resolve。
   */
  const refresh = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (refreshPromise) {
      refreshAgain = true;
      return refreshPromise;
    }
    refreshPromise = (async () => {
      try {
        do {
          refreshAgain = false;
          await compute();
        } while (refreshAgain && !disposed);
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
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

  // 仓库每次真实变化都重算：metadata 补全、外部编辑、安排面板写回都会走到这里。
  const unsubscribeRepository = subscribeRepositoryRefresh(
    repository,
    refresh,
    undefined,
    suspension,
  );

  // 跨日时必须重算：到期 / 逾期是按「今天」分类的，任务本身没变数字也会变。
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

  return {
    root,
    refresh,
    reopen,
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
      visible = false;
      resumeListeners.clear();
      unsubscribeClock();
      unsubscribeRepository();
      root.remove();
      // 视图在首轮扫描完成前就关掉：横幅宿主已不存在，别让打开库补生成无限等。
      reportFirstAttempt();
    },
  };
}
