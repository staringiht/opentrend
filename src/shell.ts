import { cancelTimer, scheduleTimer, type TimerHandle } from './storage/yieldToMain';
/**
 * Tend 主视图壳：顶部分组导航 + 内容区 + 底部状态栏。
 *
 * 本模块不依赖 obsidian，便于在 dev 预览与测试中直接复用。
 * 壳只构建一次；切换视图时不重建导航与状态栏，但会卸载上一个视图：
 * 视图的时钟订阅、仓库订阅与模态都在那时释放，回到该视图时重新渲染。
 */
import {
  NAV_GROUPS,
  VIEWS,
  groupOf,
  navTitleOf,
  resolveViewId,
  type ViewId,
} from './router';
import { CHEVRON_ICON, LOGO_ICON, RELEASE_NOTES_ICON, SKIN_ICONS, VIEW_ICONS } from './icons';
import { t } from './i18n';
import { createSkinController, type SkinController } from './skin';
import { SKIN_MODES, normalizePalette, skinModeLabel, type Palette, type SkinMode } from './settings';
import { getRenderer } from './views';
import type { TendPluginHost } from './host';
import type { ViewContext } from './views/types';
import { createClock, formatClock, type TendClock } from './ui/clock';
import { createToast, type ToastController } from './ui/toast';
import { closeAllModals, confirmDialog, openModal } from './ui/modal';
import { mountStatsChips, type StatsChips } from './ui/stats';
import { mountAttentionBanner, type AttentionBanner } from './ui/digest';
import { mountMessagesChip, type MessagesChip } from './ui/messagesChip';
import type { TendRepository } from './model/repository';
import type { Quadrant, Task } from './model/types';
import { selectInboxTasks } from './model/attention';
import { todayLocal } from './storage/date';
import { openInboxPlanner } from './ui/inboxPlanner';
import { openReleaseNotesModal } from './ui/releaseNotes';
import { openSearchPanel, openViewPalette, type PanelHandle } from './ui/panel';
import { openNewTaskModal } from './ui/newTaskModal';
import { openShortcutHelpModal } from './ui/shortcutHelpModal';
import { createFocusTimer } from './ui/focusTimer';
import { clearTaskLocate, requestTaskLocate } from './model/locate';
import { clearJumpIntents } from './model/jumpIntent';
import { appendIcon, createDivIn, createElIn, createSpanIn, setIcon } from './ui/dom';
import type { TodoListId } from './model/smartList';

export interface TendShellOptions {
  /** 挂载点（会被清空）。 */
  container: HTMLElement;
  host: TendPluginHost;
  /** 初始视图；缺省用 host.settings.lastView。 */
  initialView?: ViewId;
  /** 文档对象，便于测试注入。 */
  doc?: Document;
  /** 订阅 Obsidian 的 css-change；返回解绑函数。 */
  subscribeCssChange?: (listener: () => void) => () => void;
  /** 时钟源，测试可注入。 */
  now?: () => Date;
  /** 时钟实例，测试可注入（用于断言订阅数 / 卸载后不再 tick）；缺省按 now 建一个。 */
  clock?: TendClock;
  /**
   * 打开库汇总横幅（M6-1）。
   *
   * 默认开启；宿主传入 `() => false` 表示本会话已经显示过（每个库会话最多一次），
   * 测试也可以关掉它来隔离别的断言。
   */
  attention?: boolean | {
    shouldShow?: () => boolean;
    onShown?: () => void;
    /** 用户点了横幅上的 ×：宿主据此记录本会话已被关闭。 */
    onDismissed?: () => void;
    /** 顶栏「消息」手动重开前：宿主清除会话 dismissed。 */
    prepareManualReopen?: () => void;
    /** 首轮出示尝试完成（已插入或判定无需出示）；打开库补生成据此排队。 */
    onFirstAttempt?: () => void;
  };
}

export interface TendShell {
  /** 当前视图 id。 */
  readonly currentView: ViewId;
  /** 当前日待办正在显示的日期；不在日待办时为 null。 */
  readonly currentDayDate: string | null;
  /** 当前周待办正在显示的周一；不在周待办时为 null。 */
  readonly currentWeekStart: string | null;
  /** 根节点。 */
  readonly root: HTMLElement;
  /** 切到某个视图（不重建壳）。 */
  setView(view: ViewId): void;
  /** 切到待办清单并打开某个固定列表。 */
  openTodoList(list: TodoListId): void;
  /** 切到待办清单并聚焦快速添加框；可插入一段文本到光标处。 */
  focusTodoQuickAdd(insertText?: string): void;
  /** 切到日待办并把查看日重置为今天。 */
  openDayToday(): void;
  /** 切到首页并打开「新建便签」表单。 */
  openNewNote(): void;
  /** 打开现有「安排收件箱」面板。 */
  openInboxPlanner(): Promise<void>;
  /** 打开全局居中「新建任务」弹框。 */
  openNewTask(initialText?: string): void;
  /** 脱离当前容器但保留壳 DOM / 状态，供标签页关闭后快速复用。 */
  detach(): void;
  /** 把脱离的壳重新挂回容器并恢复文档监听 / 时钟。 */
  reattach(container: HTMLElement): void;
  /** 销毁：定时器、监听、视图清理回调。 */
  destroy(): void;
}

const CLOCK_INTERVAL_MS = 1000;

/**
 * 挂载视图壳。
 */
export function mountTendShell(options: TendShellOptions): TendShell {
  const doc = options.doc ?? options.container.ownerDocument ?? activeDocument;
  const host = options.host;
  const cssChangeListeners = new Set<() => void>();
  const notifyCssChange = (): void => {
    for (const listener of [...cssChangeListeners]) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
  };
  const externalCssChange = options.subscribeCssChange;
  let unsubscribeExternalCssChange: (() => void) | null = null;
  const subscribeCssChange = (listener: () => void): (() => void) => {
    cssChangeListeners.add(listener);
    if (externalCssChange && !unsubscribeExternalCssChange) {
      unsubscribeExternalCssChange = externalCssChange(notifyCssChange);
    }
    return () => {
      cssChangeListeners.delete(listener);
      if (cssChangeListeners.size === 0 && unsubscribeExternalCssChange) {
        unsubscribeExternalCssChange();
        unsubscribeExternalCssChange = null;
      }
    };
  };
  const now = options.now ?? (() => new Date());
  const initialView = options.initialView ?? resolveViewId(host.settings.lastView);

  const root = createDivIn(doc);
  root.className = 'tend-root';
  root.setAttribute('data-tend-view', initialView);

  // ---- 顶栏：品牌 + 分组导航 + 皮肤切换 ----
  const topnav = createElIn(doc, 'header');
  topnav.className = 'tend-topnav';

  const brand = createDivIn(doc);
  brand.className = 'tend-brand';
  const logo = createSpanIn(doc);
  logo.className = 'tend-logo';
  setIcon(logo, LOGO_ICON);
  const brandText = createSpanIn(doc);
  brandText.className = 'tend-brand-text';
  const brandRow = createSpanIn(doc);
  brandRow.className = 'tend-brand-row';
  const brandName = createElIn(doc, 'b');
  brandName.className = 'tend-brand-name';
  brandName.textContent = 'Tend';
  const version = createSpanIn(doc);
  version.className = 'tend-version';
  version.textContent = host.getVersion();
  brandRow.append(brandName, version);
  const tagline = createSpanIn(doc);
  tagline.className = 'tend-tagline';
  tagline.textContent = 'Tend to your goals';
  brandText.append(brandRow, tagline);
  brand.append(logo, brandText);

  const menu = createElIn(doc, 'nav');
  menu.className = 'tend-menu';
  menu.setAttribute('aria-label', t('shell.mainNav'));

  const groupButtons = new Map<string, HTMLButtonElement>();
  const groupPanels = new Map<string, HTMLDivElement>();
  const navItems = new Map<ViewId, HTMLButtonElement>();

  const closeAllGroups = (): void => {
    groupButtons.forEach((button, id) => {
      button.setAttribute('aria-expanded', 'false');
      const panel = groupPanels.get(id);
      if (panel) panel.hidden = true;
    });
  };

  const openReleaseNotes = (): void => {
    if (root.querySelector('.tend-modal')) return;
    openReleaseNotesModal({
      container: root,
      doc,
      currentVersion: host.getVersion(),
    });
  };

  const openGroup = (id: string, focusFirst: boolean): void => {
    groupButtons.forEach((button, key) => {
      const isTarget = key === id;
      button.setAttribute('aria-expanded', isTarget ? 'true' : 'false');
      const panel = groupPanels.get(key);
      if (panel) panel.hidden = !isTarget;
    });
    if (focusFirst) {
      const panel = groupPanels.get(id);
      const first = panel?.querySelector<HTMLButtonElement>('.tend-nav-item');
      first?.focus();
    }
  };

  for (const group of NAV_GROUPS) {
    const wrap = createDivIn(doc);
    wrap.className = 'tend-gwrap';

    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-gbtn';
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    const groupLabel = createSpanIn(doc);
    groupLabel.className = 'tend-gbtn-label';
    groupLabel.textContent = group.title;
    button.append(groupLabel);
    appendIcon(button, CHEVRON_ICON);

    const panel = createDivIn(doc);
    panel.className = 'tend-dd';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', group.title);
    panel.hidden = true;

    for (const viewId of group.views) {
      const def = VIEWS.find((v) => v.id === viewId);
      if (!def) continue;
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-nav-item';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-tend-view', def.id);
      const navIcon = createSpanIn(doc);
      navIcon.className = 'tend-nav-ico';
      setIcon(navIcon, VIEW_ICONS[def.id]);
      const navText = createSpanIn(doc);
      navText.className = 'tend-nav-text';
      const navTitle = createSpanIn(doc);
      navTitle.className = 'tend-nav-title';
      navTitle.textContent = navTitleOf(def);
      const navHint = createSpanIn(doc);
      navHint.className = 'tend-nav-hint';
      navHint.textContent = def.hint;
      navText.append(navTitle, navHint);
      item.append(navIcon, navText);
      item.addEventListener('click', () => {
        closeAllGroups();
        setView(def.id);
        groupButtons.get(groupOf(def.id).id)?.focus();
      });
      panel.appendChild(item);
      navItems.set(def.id, item);
    }

    // 「探索」菜单末尾追加弹框动作项：点击后关闭下拉并弹出更新内容说明，
    // 不切当前视图；结构与其它子菜单项一致（图标 + 标题 + 说明）。
    if (group.id === 'explore') {
      const item = createElIn(doc, 'button');
      item.type = 'button';
      item.className = 'tend-nav-item tend-nav-action';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-tend-action', 'release-notes');
      const navIcon = createSpanIn(doc);
      navIcon.className = 'tend-nav-ico';
      setIcon(navIcon, RELEASE_NOTES_ICON);
      const navText = createSpanIn(doc);
      navText.className = 'tend-nav-text';
      const navTitle = createSpanIn(doc);
      navTitle.className = 'tend-nav-title';
      navTitle.textContent = t('nav.explore.releaseNotes');
      const navHint = createSpanIn(doc);
      navHint.className = 'tend-nav-hint';
      navHint.textContent = t('nav.explore.releaseNotesHint');
      navText.append(navTitle, navHint);
      item.append(navIcon, navText);
      item.addEventListener('click', () => {
        closeAllGroups();
        groupButtons.get(group.id)?.focus();
        openReleaseNotes();
      });
      panel.appendChild(item);
    }

    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const expanded = button.getAttribute('aria-expanded') === 'true';
      if (expanded) closeAllGroups();
      else openGroup(group.id, false);
    });
    button.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        openGroup(group.id, true);
      }
    });

    wrap.append(button, panel);
    menu.appendChild(wrap);
    groupButtons.set(group.id, button);
    groupPanels.set(group.id, panel);
  }

  // 顶栏右侧工具：搜索（Cmd/Ctrl+K）与视图跳转。不放评论 / 设置等原型桩。
  const tools = createDivIn(doc);
  tools.className = 'tend-tools';

  const SEARCH_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.4 15.4L20.5 20.5"/></svg>';
  const PALETTE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3.4" y="3.4" width="7" height="7" rx="1.6"/>' +
    '<rect x="13.6" y="3.4" width="7" height="7" rx="1.6"/>' +
    '<rect x="3.4" y="13.6" width="7" height="7" rx="1.6"/>' +
    '<rect x="13.6" y="13.6" width="7" height="7" rx="1.6"/></svg>';

  const NEW_TASK_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';
  const newTaskButton = createElIn(doc, 'button');
  newTaskButton.type = 'button';
  newTaskButton.className = 'tend-newtask-btn';
  newTaskButton.setAttribute('data-tend-new-task', '');
  newTaskButton.setAttribute('aria-label', t('shell.newTask'));
  newTaskButton.setAttribute('title', t('shell.newTaskTitle'));
  const newTaskIcon = createSpanIn(doc);
  newTaskIcon.className = 'tend-newtask-btn-icon';
  setIcon(newTaskIcon, NEW_TASK_ICON);
  const newTaskLabel = createSpanIn(doc);
  newTaskLabel.className = 'tend-newtask-btn-label';
  newTaskLabel.textContent = t('shell.newTask');
  const newTaskKbd = createElIn(doc, 'kbd');
  newTaskKbd.className = 'tend-newtask-btn-kbd';
  newTaskKbd.textContent = 'N';
  newTaskButton.append(newTaskIcon, newTaskLabel, newTaskKbd);

  const searchButton = createElIn(doc, 'button');
  searchButton.type = 'button';
  searchButton.className = 'tend-tool-btn';
  searchButton.setAttribute('data-tend-search-open', '');
  searchButton.setAttribute('aria-label', t('shell.searchTasks'));
  searchButton.setAttribute('title', t('shell.searchTasks'));
  setIcon(searchButton, SEARCH_ICON);

  const paletteButton = createElIn(doc, 'button');
  paletteButton.type = 'button';
  paletteButton.className = 'tend-tool-btn';
  paletteButton.setAttribute('data-tend-palette-open', '');
  paletteButton.setAttribute('aria-label', t('shell.jumpToView'));
  paletteButton.setAttribute('title', t('shell.jumpToView'));
  setIcon(paletteButton, PALETTE_ICON);

  const helpButton = createElIn(doc, 'button');
  helpButton.type = 'button';
  helpButton.className = 'tend-tool-btn tend-help-btn';
  helpButton.setAttribute('data-tend-shortcut-help', '');
  helpButton.setAttribute('aria-label', t('shell.shortcutHelp'));
  helpButton.setAttribute('title', t('shell.shortcutHelp'));
  helpButton.textContent = '?';

  const skinButton = createElIn(doc, 'button');
  skinButton.type = 'button';
  skinButton.className = 'tend-skin-btn';
  tools.append(newTaskButton, searchButton, paletteButton, helpButton, skinButton);

  topnav.append(brand, menu, tools);

  // ---- 标题栏 ----
  const topbar = createDivIn(doc);
  topbar.className = 'tend-topbar';
  const titleBox = createDivIn(doc);
  titleBox.className = 'tend-ttl';
  const heading = createElIn(doc, 'h1');
  heading.className = 'tend-view-title';
  const subtitle = createSpanIn(doc);
  subtitle.className = 'tend-view-subtitle';
  titleBox.append(heading, subtitle);
  topbar.appendChild(titleBox);

  // ---- 全局时钟与 Toast：壳只建一份，视图订阅 ----
  const clock: TendClock = options.clock ?? createClock({ now, intervalMs: CLOCK_INTERVAL_MS });
  // Toast / 模态挂在 root 内，但 root 还在挂载点里时才有效；先挂到内容区，
  // 保证 absolute 定位相对壳而不是相对某个局部容器。
  const toast: ToastController = createToast({
    container: root,
    doc: doc ?? undefined,
  });
  (root as HTMLElement & { __tendToast?: ToastController }).__tendToast = toast;

  const focusTimer = createFocusTimer({
    doc,
    clock,
    host,
    toast: (message) => toast.show(message),
  });
  tools.insertBefore(focusTimer.element, searchButton);

  // ---- 顶栏统计胶囊：数字来自 Repository，点击跳对应视图 ----
  const stats: StatsChips = mountStatsChips(topbar, {
    repository: host.repository,
    now,
    clock,
    // 顶栏「任务」「收藏」仍进四象限；从导航 / 跳转面板正常打开待办时，
    // 仍回到上次停留的固定列表。
    navigate: (next) => {
      if (next === 'todo') openTodoList('quadrants');
      else setView(next);
    },
    toast: (message) => toast.show(message),
  });

  // ---- 内容区 ----
  const content = createElIn(doc, 'main');
  content.className = 'tend-content';
  content.setAttribute('role', 'main');

  // ---- 打开库汇总（M6-1）：内容区顶部一条，会话级，每个库会话最多一次 ----
  const attentionOption = options.attention ?? true;
  let attention: AttentionBanner | null = null;
  let messagesChip: MessagesChip | null = null;
  if (attentionOption !== false) {
    const gate = typeof attentionOption === 'object' ? attentionOption : {};
    let shown = false;
    attention = mountAttentionBanner({
      container: content,
      repository: host.repository,
      now,
      clock,
      shouldShow: () => (gate.shouldShow ? gate.shouldShow() : !shown),
      onShown: () => {
        shown = true;
        gate.onShown?.();
      },
      onDismissed: () => {
        gate.onDismissed?.();
      },
      prepareManualReopen: () => {
        gate.prepareManualReopen?.();
      },
      onFirstAttempt: () => {
        gate.onFirstAttempt?.();
      },
      navigate: (next) => setView(next),
      openTodoList: (list) => openTodoList(list),
      openInboxPlanner: (tasks) => {
        void openPlanner(tasks);
      },
    });
    void attention.refresh();
  }

  // 「消息」是顶栏第一枚特殊胶囊：即使本次不挂横幅也保持位置与数字，
  // 数字口径与横幅一致；点击只重开 / 滚动横幅，不走统计胶囊的 toast + 跳转。
  messagesChip = mountMessagesChip(stats.root, {
    repository: host.repository,
    now,
    clock,
    onOpen: () => {
      const result = attention?.reopen();
      if (result === 'empty') toast.show(t('shell.noMessages'));
    },
  });

  /**
   * 打开「安排收件箱」面板；数据与写入都走仓储，这里只补壳级 UI 能力。
   *
   * 不能直接用横幅传进来的 `snapshot`：横幅可能是上一轮刷新算出的列表，
   * 而面板必须以「打开这一刻仓储里的收件箱」为准，否则会出现磁盘还有两行、
   * 面板却说「已清空」。重新 listTasks 与待办 / 日待办是同一套扫描。
   */
  async function openPlanner(snapshot: readonly Task[]): Promise<void> {
    const inboxPath = host.repository.getInboxPath?.() ?? '';
    let tasks: readonly Task[] = snapshot;
    try {
      if (typeof host.repository.listTasks === 'function') {
        tasks = selectInboxTasks(await host.repository.listTasks(), inboxPath);
      }
    } catch {
      // 读任务失败时退回横幅快照，至少不把面板卡死；写回仍会照常报冲突。
      tasks = snapshot;
    }
    let projects: Awaited<ReturnType<TendRepository['listProjects']>> = [];
    try {
      projects = await host.repository.listProjects();
    } catch {
      projects = [];
    }
    const withRoot = host.repository as { getRootFolder?: () => string };
    const rootFolder =
      typeof withRoot.getRootFolder === 'function' ? withRoot.getRootFolder() : 'Tend';
    openInboxPlanner(
      {
        tasks,
        projects,
        rootFolder,
        dailyTaskFolder: host.settings.dailyTaskFolder,
        today: todayLocal(now()),
        // 写回会广播 onChange，当前视图自己会刷新；这里只需把汇总重算一次。
        onSaved: () => {
          void attention?.refresh();
          void messagesChip?.refresh();
          void stats.refresh();
        },
      },
      {
        doc,
        openModal: (modalOptions) => openModal({ ...modalOptions, container: root, doc }),
        toast: (message) => toast.show(message),
        repository: host.repository,
      },
    );
  }

  // ---- 底部状态栏 ----
  const status = createElIn(doc, 'footer');
  status.className = 'tend-status';
  const statusBrand = createSpanIn(doc);
  statusBrand.className = 'tend-status-brand';
  statusBrand.textContent = 'Tend';
  const statusRight = createDivIn(doc);
  statusRight.className = 'tend-status-right';
  const clockEl = createSpanIn(doc);
  clockEl.className = 'tend-clock';
  clockEl.textContent = formatClock(now());
  const storage = createSpanIn(doc);
  storage.className = 'tend-storage';
  storage.textContent = host.getStorageLabel();
  statusRight.append(clockEl, storage);
  status.append(statusBrand, statusRight);

  root.append(topnav, topbar, content, status);
  options.container.appendChild(root);

  // ---- 皮肤：控制器 + 切换按钮 ----
  let skinMode: SkinMode = host.settings.skinMode;
  let palette: Palette = normalizePalette(host.settings.palette);
  const skinController: SkinController = createSkinController({
    root,
    mode: skinMode,
    palette,
    doc,
    onCssChange: subscribeCssChange,
  });

  const renderSkinButton = (): void => {
    skinButton.replaceChildren();
    appendIcon(skinButton, SKIN_ICONS[skinMode]);
    const skinLabel = createSpanIn(doc);
    skinLabel.className = 'tend-skin-label';
    skinLabel.textContent = skinModeLabel(skinMode);
    skinButton.appendChild(skinLabel);
    skinButton.setAttribute('aria-label', t('shell.skinButton', { name: skinModeLabel(skinMode) }));
    skinButton.setAttribute('title', t('shell.skinButton', { name: skinModeLabel(skinMode) }));
    skinButton.setAttribute('data-tend-skin-mode', skinMode);
  };
  renderSkinButton();

  skinButton.addEventListener('click', () => {
    const index = SKIN_MODES.indexOf(skinMode);
    const next = SKIN_MODES[(index + 1) % SKIN_MODES.length];
    applySkinMode(next);
    void host.setSkinMode(next);
  });

  function applySkinMode(next: SkinMode): void {
    skinMode = next;
    skinController.setMode(next);
    renderSkinButton();
    notifyCssChange();
  }

  const unsubscribeHost = host.subscribe((settings) => {
    if (settings.skinMode !== skinMode) applySkinMode(settings.skinMode);
    if (settings.palette !== palette) {
      palette = normalizePalette(settings.palette);
      skinController.setPalette(palette);
      notifyCssChange();
    }
  });

  // ---- 视图缓存与切换 ----
  const sections = new Map<ViewId, HTMLElement>();
  const disposers = new Map<ViewId, Array<() => void>>();
  let currentView: ViewId = initialView;
  /** 日 / 周视图在 paint 时登记的回顾锚点；切走时由 cleanupView 清空。 */
  let currentDayDate: string | null = null;
  let currentWeekStart: string | null = null;

  const cleanupView = (id: ViewId): void => {
    if (id === 'day') currentDayDate = null;
    if (id === 'week') currentWeekStart = null;
    const callbacks = disposers.get(id);
    if (!callbacks) return;
    while (callbacks.length) {
      const fn = callbacks.pop();
      try {
        fn?.();
      } catch (error) {
        console.error(t('shell.cleanupFailed'), error);
      }
    }
    disposers.delete(id);
  };

  const shellResumeListeners = new Set<() => void>();

  const ensureSection = (id: ViewId): HTMLElement => {
    const existing = sections.get(id);
    if (existing) return existing;

    const section = createElIn(doc, 'section');
    section.className = `tend-view tend-view-${id}`;
    section.setAttribute('data-tend-view', id);
    section.hidden = true;

    const callbacks: Array<() => void> = [];
    disposers.set(id, callbacks);
    const resumeListeners = new Set<() => void>();
    const suspension = {
      isSuspended: () => detached,
      onResume: (fn: () => void) => {
        resumeListeners.add(fn);
        return () => {
          resumeListeners.delete(fn);
        };
      },
    };
    const notifySectionResume = (): void => {
      for (const listener of [...resumeListeners]) listener();
    };
    shellResumeListeners.add(notifySectionResume);
    callbacks.push(() => {
      shellResumeListeners.delete(notifySectionResume);
      resumeListeners.clear();
    });
    const ctx: ViewContext = {
      view: id,
      plugin: host,
      root: section,
      onCssChange: subscribeCssChange,
      navigate: (next) => setView(next),
      onDispose: (fn) => {
        callbacks.push(fn);
      },
      clock,
      toast,
      focusTimer,
      suspension,
      setReviewAnchor: (kind, value) => {
        if (kind === 'day') currentDayDate = value;
        else currentWeekStart = value;
      },
      openModal: (options) => openModal({ ...options, container: root, doc: doc ?? undefined }),
      confirm: (options) => confirmDialog({ ...options, container: root, doc: doc ?? undefined }),
      openNewTask: (options) => showNewTask(options),
    };

    const renderer = getRenderer(id);
    if (renderer) {
      try {
        renderer(section, ctx);
      } catch (error) {
        console.error(t('shell.renderFailed', { id }), error);
        const message = createElIn(doc, 'p');
        message.className = 'tend-view-error';
        message.textContent = t('shell.viewLoadFailed');
        section.appendChild(message);
      }
    } else {
      const missing = createElIn(doc, 'p');
      missing.className = 'tend-view-error';
      missing.textContent = t('shell.viewMissing');
      section.appendChild(missing);
    }

    content.appendChild(section);
    sections.set(id, section);
    return section;
  };

  function setView(next: ViewId): void {
    const id = resolveViewId(next);
    if (id !== currentView) closePanels();
    if (id !== currentView && sections.has(currentView)) {
      // 切走即卸载：取消时钟 / 仓库订阅，移除 section；回来时重新渲染
      cleanupView(currentView);
      sections.get(currentView)?.remove();
      sections.delete(currentView);
    }
    if (!sections.has(id)) {
      const def = VIEWS.find((v) => v.id === id);
      if (!def) return;
      ensureSection(id);
    }
    sections.forEach((section, key) => {
      section.hidden = key !== id;
      section.setAttribute('aria-hidden', key === id ? 'false' : 'true');
    });

    const def = VIEWS.find((v) => v.id === id);
    if (def) {
      heading.textContent = def.title;
      subtitle.textContent = def.subtitle;
    }
    root.setAttribute('data-tend-view', id);
    navItems.forEach((item, key) => item.classList.toggle('tend-on', key === id));
    groupButtons.forEach((button, key) => {
      button.classList.toggle('tend-on', groupOf(id).id === key);
    });
    currentView = id;
    if (host.settings.lastView !== id) void host.setLastView(id);
  }

  /** 向当前视图 section 派发一个命令意图；视图未挂载时忽略。 */
  const dispatchIntent = (id: ViewId, type: string, detail?: unknown): void => {
    const section = sections.get(id);
    if (!section) return;
    const CustomEventCtor = doc.defaultView?.CustomEvent ?? CustomEvent;
    section.dispatchEvent(new CustomEventCtor(type, { detail }));
  };

  function openTodoList(list: TodoListId): void {
    setView('todo');
    dispatchIntent('todo', 'tend:todo-list', { list });
  }

  function focusTodoQuickAdd(insertText?: string): void {
    openNewTask(insertText);
  }

  function openDayToday(): void {
    setView('day');
    dispatchIntent('day', 'tend:day-today');
  }

  function openNewNote(): void {
    setView('home');
    dispatchIntent('home', 'tend:home-new-note');
  }

  function showNewTask(options: {
    initialText?: string;
    defaultDate?: string;
    defaultQuadrant?: Quadrant | null;
    defaultProjectId?: string;
  } = {}): void {
    if (root.querySelector('.tend-modal')) return;
    closePanels();
    closeAllGroups();
    openNewTaskModal({
      container: root,
      doc,
      repository: host.repository,
      today: todayLocal(now()),
      initialText: options.initialText,
      defaultDate: options.defaultDate,
      defaultQuadrant: options.defaultQuadrant,
      defaultProjectId: options.defaultProjectId,
      toast: (message) => toast.show(message),
      resolveLanding: (date) => host.resolveTaskLanding?.(date),
    });
  }

  function openNewTask(initialText?: string): void {
    showNewTask({ initialText });
  }

  newTaskButton.addEventListener('click', () => openNewTask());

  function openShortcutHelp(): void {
    if (root.querySelector('.tend-modal')) return;
    closePanels();
    closeAllGroups();
    openShortcutHelpModal({ container: root, doc });
  }
  helpButton.addEventListener('click', () => openShortcutHelp());

  async function openPlannerPanel(): Promise<void> {
    await openPlanner([]);
  }

  // ---- 搜索 / 跳转面板（F-124–F-127）：壳只建一份，切视图时自动关 ----
  let searchPanel: PanelHandle | null = null;
  let palettePanel: PanelHandle | null = null;
  const closePanels = (): void => {
    searchPanel?.close();
    palettePanel?.close();
    searchPanel = null;
    palettePanel = null;
  };
  const openSearch = (): void => {
    // 模态是更上层的交互，别让搜索盖在新建表单上
    if (root.querySelector('.tend-modal')) return;
    palettePanel?.close();
    palettePanel = null;
    searchPanel?.close();
    const panel = openSearchPanel({
      container: root,
      doc: doc ?? undefined,
      repository: host.repository,
      onSelect: (task) => {
        searchPanel = null;
        requestTaskLocate(task.id);
        setView('todo');
        toast.show(t('shell.taskLocated'));
      },
      onClose: () => {
        if (searchPanel === panel) searchPanel = null;
      },
    });
    searchPanel = panel;
  };
  const openPalette = (): void => {
    if (root.querySelector('.tend-modal')) return;
    searchPanel?.close();
    searchPanel = null;
    palettePanel?.close();
    const panel = openViewPalette({
      container: root,
      doc: doc ?? undefined,
      onSelect: (next) => {
        palettePanel = null;
        setView(next);
      },
      onClose: () => {
        if (palettePanel === panel) palettePanel = null;
      },
    });
    palettePanel = panel;
  };
  searchButton.addEventListener('click', openSearch);
  paletteButton.addEventListener('click', openPalette);

  // ---- 全局交互：点外部收起下拉、Esc 收起 ----
  const onDocumentClick = (event: MouseEvent): void => {
    const target = event.target as Node | null;
    if (target && root.contains(target)) {
      const inGroup = (target as Element).closest?.('.tend-gwrap');
      if (inGroup) return;
    }
    closeAllGroups();
  };
  const isTypingTarget = (target: EventTarget | null): boolean => {
    if (!target || typeof (target as Element).closest !== 'function') return false;
    const element = target as HTMLElement;
    const tag = element.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (element.isContentEditable) return true;
    return Boolean(element.closest?.('[contenteditable="true"], [contenteditable=""]'));
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && searchPanel === null && palettePanel === null) {
      closeAllGroups();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (searchPanel) {
        closePanels();
        return;
      }
      openSearch();
      return;
    }
    if (isTypingTarget(event.target) || isTypingTarget(doc.activeElement)) return;
    if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (root.querySelector('.tend-modal')) return;
      event.preventDefault();
      openShortcutHelp();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (root.querySelector('.tend-modal')) return;
    if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openNewTask();
      return;
    }
    if (event.key === '1') {
      event.preventDefault();
      setView('home');
      return;
    }
    if (event.key === '2') {
      event.preventDefault();
      setView('day');
      return;
    }
    if (event.key === '3') {
      event.preventDefault();
      setView('week');
      return;
    }
    if (event.key === '4') {
      event.preventDefault();
      setView('todo');
    }
  };
  doc.addEventListener('click', onDocumentClick);
  doc.addEventListener('keydown', onKeydown);

  // ---- 时钟：状态栏订阅全局 tick ----
  const unsubscribeClock = clock.subscribe((current) => {
    clockEl.textContent = formatClock(current);
  });

  setView(initialView);

  // ---- 新版本首次打开自动弹一次更新内容说明 ----
  // 先把已看版本写入设置并持久化；弹框推迟到首帧之后（rAF / 宏任务），
  // 避免启动瞬间同步构造大块模态阻塞 onload 后的首次绘制。
  const currentVersionRaw = host.getVersion();
  const currentVersion = typeof currentVersionRaw === 'string' ? currentVersionRaw.trim() : '';
  let destroyed = false;
  let detached = false;
  let releaseNotesTimer: TimerHandle | null = null;
  let releaseNotesRaf: number | null = null;
  const cancelReleaseNotesTimer = (): void => {
    if (releaseNotesTimer !== null) {
      cancelTimer(releaseNotesTimer);
      releaseNotesTimer = null;
    }
    if (releaseNotesRaf !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(releaseNotesRaf);
      }
      releaseNotesRaf = null;
    }
  };
  if (currentVersion && host.settings.lastSeenReleaseNotesVersion !== currentVersion) {
    host.settings.lastSeenReleaseNotesVersion = currentVersion;
    if (typeof host.saveSettings === 'function') {
      try {
        void Promise.resolve(host.saveSettings()).catch((error) => {
          console.error(error);
        });
      } catch (error) {
        console.error(error);
      }
    }
    const showDeferredReleaseNotes = (): void => {
      releaseNotesTimer = null;
      releaseNotesRaf = null;
      if (!destroyed) openReleaseNotes();
    };
    // 宏任务推迟到首帧之后；不依赖 rAF（后台窗口里 rAF 可能被挂起）。
    releaseNotesTimer = scheduleTimer(showDeferredReleaseNotes, 0);
  }

  return {
    get currentView(): ViewId {
      return currentView;
    },
    get currentDayDate(): string | null {
      return currentView === 'day' ? currentDayDate : null;
    },
    get currentWeekStart(): string | null {
      return currentView === 'week' ? currentWeekStart : null;
    },
    root,
    setView,
    openTodoList,
    focusTodoQuickAdd,
    openDayToday,
    openNewNote,
    openInboxPlanner: openPlannerPanel,
    openNewTask,
    detach(): void {
      if (destroyed || detached) return;
      detached = true;
      closePanels();
      closeAllGroups();
      closeAllModals();
      doc.removeEventListener('click', onDocumentClick);
      doc.removeEventListener('keydown', onKeydown);
      clock.pause?.();
      stats.pause?.();
      messagesChip?.pause?.();
      attention?.pause?.();
      root.remove();
    },
    reattach(container: HTMLElement): void {
      if (destroyed) return;
      if (!detached && root.parentElement === container) return;
      detached = false;
      container.appendChild(root);
      doc.addEventListener('click', onDocumentClick);
      doc.addEventListener('keydown', onKeydown);
      clock.resume?.();
      stats.resume?.();
      messagesChip?.resume?.();
      attention?.resume?.();
      for (const notify of [...shellResumeListeners]) notify();
    },
    destroy(): void {
      destroyed = true;
      detached = false;
      cancelReleaseNotesTimer();
      closePanels();
      clearTaskLocate();
      clearJumpIntents();
      unsubscribeClock();
      clock.dispose();
      stats.destroy();
      messagesChip?.destroy();
      messagesChip = null;
      attention?.destroy();
      attention = null;
      focusTimer.destroy();
      closeAllModals();
      toast.destroy();
      doc.removeEventListener('click', onDocumentClick);
      doc.removeEventListener('keydown', onKeydown);
      unsubscribeHost();
      skinController.destroy();
      sections.forEach((_section, id) => cleanupView(id));
      sections.clear();
      root.remove();
    },
  };
}
