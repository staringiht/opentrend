/**
 * 循环任务（F-109–F-123）。
 *
 * 布局对照 orig-B-topnav.html：内容区 212px 左列表 + 右侧空态 / 详情，
 * 与项目管理共用 `.tend-pjwrap` 双栏骨架（这里复用同一套网格与配色变量）。
 *
 * 数据边界：
 * - 规则全部走 `TendRepository` 的 `Tend/循环/*.md`，订阅 onChange 重绘；
 * - 新建写入真实规则文件，表达式先过 `parseRecurrenceExpression`，不写坏文件；
 * - 暂停 / 恢复只改 `status`；删除先 `ctx.confirm` 二次确认再进回收站；
 * - 「今日执行」按 `nextRun === 今天` 过滤（原型拿 status 比 today 恒空，这里已修）；
 * - 完成次数只展示仓库真实的 `completedCount`，仓库没有计划总次数，因此不做百分比。
 */
import type { RecurrenceRule, RecurrenceStatus } from '../model/types';
import {
  RECURRENCE_FILTERS,
  bulkDeleteMessage,
  bulkOutcome,
  bulkStatusMessage,
  bulkToggleSelection,
  completedCount,
  completionLabel,
  canSkipRule,
  countRecurrenceRules,
  estimateLabel,
  filterRecurrenceRules,
  formatRuleDate,
  isRuleEnded,
  recurrenceStatusLabel,
  remainingLabel,
  ruleExpressionLabel,
  ruleFields,
  ruleStatusLabel,
  rulesNeedingStatus,
  validateNewRule,
  type BulkSelectTarget,
  type RecurrenceFilter,
} from '../model/recurrence';
import type { TendRepository } from '../model/repository';
import { parseDate, todayLocal } from '../storage/date';
import { applyWhenDone } from '../storage/recurrence';
import { createDatePicker, type DatePickerHandle } from '../ui/datePicker';
import { setIcon, setIconText, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import type { ViewRenderer } from './types';
import { createLoadingState, peekRecurrenceRules } from './loading';

/** 循环频率点选项：本地化标签 → 现有解析器接受的英文表达式。 */
const RECUR_FREQUENCIES = [
  { id: 'day', label: t('recur.freq.day'), expression: 'every day' },
  { id: 'week', label: t('recur.freq.week'), expression: 'every week' },
  { id: 'month', label: t('recur.freq.month'), expression: 'every month' },
  { id: 'quarter', label: t('recur.freq.quarter'), expression: 'every quarter' },
  { id: 'year', label: t('recur.freq.year'), expression: 'every year' },
] as const;

type RecurFrequencyId = (typeof RECUR_FREQUENCIES)[number]['id'];

const RULE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9.2a8.2 8.2 0 0 1 13.6-3.4L20 8.2"/><path d="M20 4.4v3.8h-3.8"/>' +
  '<path d="M20 14.8a8.2 8.2 0 0 1-13.6 3.4L4 15.8"/><path d="M4 19.6v-3.8h3.8"/></svg>';

const CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/>' +
  '<path d="M8 3v3M16 3v3M3.5 9.5h17"/><path d="M12 13v3.2M10.6 14.6h2.8"/></svg>';

const FOLDER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7.5a2.5 2.5 0 0 1 2.5-2.5h3.1c.7 0 1.35.28 1.84.78l.9.9c.47.47 1.11.74 1.78.74h5.38A2.5 2.5 0 0 1 21 9.92v7.58a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>' +
  '<path d="M3 10.5h18"/></svg>';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

const MENU_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" aria-hidden="true">' +
  '<path d="M4 7h16M4 12h16M4 17h16"/></svg>';

const FILTER_ICONS: Readonly<Record<RecurrenceFilter, string>> = {
  all:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3.2l8.4 4.4-8.4 4.4L3.6 7.6z"/><path d="M3.6 12.4l8.4 4.4 8.4-4.4"/>' +
    '<path d="M3.6 16.8l8.4 4.4 8.4-4.4"/></svg>',
  today:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.4V12l3 1.8"/></svg>',
  active:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  paused:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" aria-hidden="true"><path d="M9.5 5.5v13M14.5 5.5v13"/></svg>',
};

/** 渲染循环任务。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    rules: [] as RecurrenceRule[],
    selectedId: null as string | null,
    filter: 'all' as RecurrenceFilter,
    sidebar: true,
    disposed: false,
    /** 首次数据到位前不渲染「暂无循环任务」，避免空态闪一下。 */
    loaded: false,
    loading: false,
    pendingReload: false,
    /** 批量模式（F-110 `☰`）：进入后列表可多选，动作只作用于选中项。 */
    bulk: false,
    selected: new Set<string>(),
  };

  const today = (): string => todayLocal(ctx.clock.now());

  const root = createDivIn(doc);
  root.className = 'tend-recur';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- 骨架：左栏 + 主区（与项目管理同一套 .tend-pj 骨架） ----
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjwrap tend-recur-wrap';

  const side = createElIn(doc, 'aside');
  side.className = 'tend-pjside tend-recur-side';
  side.setAttribute('aria-label', t('recur.aria.list'));

  const sideHead = createDivIn(doc);
  sideHead.className = 'tend-pjside-head';
  const sideIcon = createSpanIn(doc);
  sideIcon.className = 'tend-pjside-ico';
  setIcon(sideIcon, RULE_ICON);
  const sideTitle = createSpanIn(doc);
  sideTitle.className = 'tend-pjside-title';
  sideTitle.textContent = t('recur.title');
  const sideActions = createSpanIn(doc);
  sideActions.className = 'tend-pjside-acts';

  const addButton = iconButton(doc, 'tend-pjside-btn', t('recur.create'), PLUS_ICON);
  addButton.setAttribute('data-tend-recur-add', '');
  const bulkButton = iconButton(doc, 'tend-pjside-btn', t('recur.bulk.title'), MENU_ICON);
  bulkButton.setAttribute('data-tend-recur-bulk', '');
  bulkButton.setAttribute('aria-pressed', 'false');
  const collapseButton = iconButton(doc, 'tend-pjside-btn', t('recur.collapse'), '−');
  collapseButton.setAttribute('data-tend-recur-collapse', '');
  sideActions.append(addButton, bulkButton, collapseButton);
  sideHead.append(sideIcon, sideTitle, sideActions);

  const filters = createDivIn(doc);
  filters.className = 'tend-pjfilters';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('recur.aria.filters'));
  const filterButtons = new Map<RecurrenceFilter, HTMLButtonElement>();
  const filterCounts = new Map<RecurrenceFilter, HTMLElement>();
  for (const definition of RECURRENCE_FILTERS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-pjfilter';
    button.setAttribute('data-tend-recur-filter', definition.id);
    const icon = createSpanIn(doc);
    icon.className = 'tend-pjfilter-ico';
    setIcon(icon, FILTER_ICONS[definition.id]);
    const label = createSpanIn(doc);
    label.className = 'tend-pjfilter-label';
    label.textContent = definition.label;
    const count = createElIn(doc, 'b');
    count.className = 'tend-pjfilter-count';
    count.textContent = '0';
    button.append(icon, label, count);
    button.addEventListener('click', () => {
      state.filter = definition.id;
      // 批量模式下切换筛选：丢掉已不可见的选中项，避免误改看不见的规则
      if (state.bulk) {
        const stillVisible = new Set(
          filterRecurrenceRules(state.rules, state.filter, today()).map((rule) => rule.id),
        );
        state.selected = new Set(
          [...state.selected].filter((id) => stillVisible.has(id)),
        );
      }
      paint();
    });
    filters.appendChild(button);
    filterButtons.set(definition.id, button);
    filterCounts.set(definition.id, count);
  }

  const list = createDivIn(doc);
  list.className = 'tend-pjlist';
  list.setAttribute('role', 'list');
  list.setAttribute('data-tend-recur-list', '');

  // ---- 批量操作条（F-110 `☰`）：只在批量模式显示，动作都写回 Repository ----
  const bulkBar = createDivIn(doc);
  bulkBar.className = 'tend-rbulk';
  bulkBar.setAttribute('data-tend-recur-bulkbar', '');
  bulkBar.hidden = true;

  const bulkHead = createDivIn(doc);
  bulkHead.className = 'tend-rbulk-head';
  const bulkCount = createSpanIn(doc);
  bulkCount.className = 'tend-rbulk-count';
  bulkCount.setAttribute('data-tend-recur-bulkcount', '');
  bulkCount.setAttribute('aria-live', 'polite');
  const bulkPick = createSpanIn(doc);
  bulkPick.className = 'tend-rbulk-picks';
  const allButton = miniButton(doc, t('recur.bulk.selectAll'), t('recur.bulk.selectAllTitle'));
  allButton.setAttribute('data-tend-recur-bulk-all', '');
  const clearButton = miniButton(doc, t('recur.bulk.clear'), t('recur.bulk.clearTitle'));
  clearButton.setAttribute('data-tend-recur-bulk-clear', '');
  bulkPick.append(allButton, clearButton);
  bulkHead.append(bulkCount, bulkPick);

  const bulkActions = createDivIn(doc);
  bulkActions.className = 'tend-rbulk-acts';
  const pauseButton = miniButton(doc, t('recur.pause'), t('recur.bulk.pauseTitle'));
  pauseButton.setAttribute('data-tend-recur-bulk-pause', '');
  const resumeButton = miniButton(doc, t('recur.resume'), t('recur.bulk.resumeTitle'));
  resumeButton.setAttribute('data-tend-recur-bulk-resume', '');
  const deleteButton = miniButton(doc, t('common.delete'), t('recur.bulk.deleteSelectedTitle'));
  deleteButton.classList.add('tend-rbulk-danger');
  deleteButton.setAttribute('data-tend-recur-bulk-delete', '');
  const exitButton = miniButton(doc, t('recur.bulk.exitShort'), t('recur.bulk.exitTitle'));
  exitButton.setAttribute('data-tend-recur-bulk-exit', '');
  bulkActions.append(pauseButton, resumeButton, deleteButton, exitButton);

  const bulkHint = createDivIn(doc);
  bulkHint.className = 'tend-rbulk-hint';
  bulkHint.textContent = t('recur.bulk.hint');

  bulkBar.append(bulkHead, bulkActions, bulkHint);

  side.append(sideHead, filters, bulkBar, list);

  const main = createDivIn(doc);
  main.className = 'tend-pjmain tend-recur-main';

  const expandButton = createElIn(doc, 'button');
  expandButton.type = 'button';
  expandButton.className = 'tend-pj-expand';
  setIconText(expandButton, RULE_ICON, t('recur.title'));
  expandButton.hidden = true;
  expandButton.setAttribute('data-tend-recur-expand', '');
  expandButton.addEventListener('click', () => setSidebar(true));

  const body = createDivIn(doc);
  body.className = 'tend-recur-body';
  main.append(expandButton, body);

  wrap.append(side, main);
  root.appendChild(wrap);

  // ---- 折叠 / 展开左栏（F-110 的 `−` 真折叠） ----
  function setSidebar(visible: boolean): void {
    state.sidebar = visible;
    wrap.classList.toggle('tend-pjwrap-collapsed', !visible);
    side.hidden = !visible;
    expandButton.hidden = visible;
    collapseButton.setAttribute('aria-expanded', visible ? 'true' : 'false');
    collapseButton.setAttribute('title', visible ? t('recur.collapse') : t('recur.expand'));
  }
  collapseButton.addEventListener('click', () => setSidebar(!state.sidebar));
  addButton.addEventListener('click', () => openCreateModal());
  bulkButton.addEventListener('click', () => setBulkMode(!state.bulk));

  // ---- 批量模式（F-110 `☰`）：进入可多选，退出恢复普通列表 ----
  function setBulkMode(on: boolean): void {
    state.bulk = on;
    state.selected.clear();
    if (on) state.selectedId = null;
    bulkButton.classList.toggle('tend-on', on);
    bulkButton.setAttribute('aria-pressed', on ? 'true' : 'false');
    bulkButton.setAttribute(
      'title',
      on ? t('recur.bulk.exit') : t('recur.bulk.title'),
    );
    bulkButton.setAttribute('aria-label', on ? t('recur.bulk.exit') : t('recur.bulk.title'));
    side.classList.toggle('tend-recur-bulk-mode', on);
    if (!state.loaded) return;
    paint();
  }

  const visibleRules = (): RecurrenceRule[] =>
    filterRecurrenceRules(state.rules, state.filter, today());

  function setSelection(target: BulkSelectTarget): void {
    state.selected = bulkToggleSelection(visibleRules(), state.selected, target);
    paint();
  }

  allButton.addEventListener('click', () => setSelection('all'));
  clearButton.addEventListener('click', () => setSelection('none'));

  pauseButton.addEventListener('click', () => void bulkSetStatus('paused'));
  resumeButton.addEventListener('click', () => void bulkSetStatus('active'));
  deleteButton.addEventListener('click', () => void bulkDelete());
  exitButton.addEventListener('click', () => setBulkMode(false));

  /** 批量暂停 / 恢复：只写回状态不一致的规则，逐条走 Repository.updateRecurrenceRule。 */
  async function bulkSetStatus(status: RecurrenceStatus): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast(t('recur.toast.repoBulkStatus'));
      return;
    }
    const chosen = state.rules.filter((rule) => state.selected.has(rule.id));
    if (!chosen.length) {
      toast(t('recur.toast.selectFirst'));
      return;
    }
    const targets = rulesNeedingStatus(state.rules, state.selected, status);
    let done = 0;
    let failed = 0;
    for (const rule of targets) {
      try {
        await repo.updateRecurrenceRule(rule.id, { status });
        done += 1;
      } catch {
        failed += 1;
      }
    }
    const message = bulkStatusMessage(
      status === 'paused' ? 'pause' : 'resume',
      bulkOutcome(done, chosen.length - targets.length, failed),
    );
    toast(failed > 0 ? t('recur.bulk.withRetry', { message }) : message);
    state.selected.clear();
    await refresh();
  }

  /** 批量删除：一次二次确认；取消则零执行，确认后逐条走删除（回收站）路径。 */
  async function bulkDelete(): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast(t('recur.toast.repoBulkDelete'));
      return;
    }
    const chosen = state.rules.filter((rule) => state.selected.has(rule.id));
    if (!chosen.length) {
      toast(t('recur.toast.selectFirst'));
      return;
    }
    const confirmed = await ctx.confirm({
      title: t('recur.bulk.deleteTitle'),
      message: bulkDeleteMessage(chosen.map((rule) => rule.title ?? '')),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    let done = 0;
    let failed = 0;
    for (const rule of chosen) {
      try {
        await repo.deleteRecurrenceRule(rule.id);
        done += 1;
      } catch {
        failed += 1;
      }
    }
    state.selected.clear();
    if (done > 0) toast(t('recur.toast.bulkDeleted', { count: done }));
    if (failed > 0) toast(t('recur.toast.bulkDeleteFailed', { count: failed }));
    await refresh();
  }

  // ---- Toast ----
  const toast = (message: string): void => ctx.toast.show(message);

  const repository = (): TendRepository | null => {
    const repo = ctx.plugin.repository;
    if (!repo || typeof repo.listRecurrenceRules !== 'function') return null;
    return repo;
  };

  // ---- 数据加载 ----
  const refresh = async (): Promise<void> => {
    const repo = repository();
    if (!repo) {
      loadingState.clear();
      return;
    }
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    try {
      const rules = await repo.listRecurrenceRules();
      if (state.disposed) return;
      state.rules = rules;
      state.loaded = true;
      if (state.selectedId && !rules.some((rule) => rule.id === state.selectedId)) {
        state.selectedId = null;
      }
      // 批量选择也要收敛到仍存在的规则，避免删完后残留幽灵选中
      const alive = new Set(rules.map((rule) => rule.id));
      for (const id of [...state.selected]) if (!alive.has(id)) state.selected.delete(id);
      paint();
    } catch (error) {
      if (!state.disposed) toast(t('recur.toast.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 渲染 ----
  function paint(): void {
    if (state.disposed) return;
    const day = today();
    const counts = countRecurrenceRules(state.rules, day);
    filterButtons.forEach((button, id) => {
      button.classList.toggle('tend-on', id === state.filter);
      button.setAttribute('aria-pressed', id === state.filter ? 'true' : 'false');
    });
    filterCounts.forEach((element, id) => {
      element.textContent = String(counts[id]);
    });

    paintBulkBar();
    paintList(day);
    paintDetail(day);
  }

  /** 批量条：显示选中数 / 可见数，按钮在没有选中时禁用。 */
  function paintBulkBar(): void {
    bulkBar.hidden = !state.bulk;
    if (!state.bulk) return;
    const visible = visibleRules();
    // 清掉已不存在的选中项（删除 / 外部改动后）
    const ids = new Set(state.rules.map((rule) => rule.id));
    for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
    const count = visible.filter((rule) => state.selected.has(rule.id)).length;
    bulkCount.textContent = t('recur.bulk.count', { count, total: visible.length });
    const none = count === 0;
    pauseButton.disabled = none;
    resumeButton.disabled = none;
    deleteButton.disabled = none;
    clearButton.disabled = state.selected.size === 0;
    allButton.disabled = visible.length === 0 || count === visible.length;
  }

  function paintList(day: string): void {
    list.textContent = '';
    if (!state.loaded) {
      list.hidden = true;
      return;
    }
    const visible = filterRecurrenceRules(state.rules, state.filter, day);
    if (!visible.length) {
      list.appendChild(buildEmpty());
      list.hidden = false;
      return;
    }
    for (const rule of visible) list.appendChild(buildCard(rule, day));
    list.hidden = false;
  }

  /** 真空库空态（F-112） vs 筛选空态（F-113）。 */
  function buildEmpty(): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-rempty';
    const icon = createDivIn(doc);
    icon.className = 'tend-rempty-ico';
    setIcon(icon, CALENDAR_ICON);
    const text = createDivIn(doc);
    text.className = 'tend-rempty-text';
    const trulyEmpty = state.rules.length === 0;
    text.textContent = trulyEmpty ? t('recur.empty.library') : t('recur.empty.filter');
    box.append(icon, text);
    if (trulyEmpty) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-rempty-btn';
      button.setAttribute('data-tend-recur-create', '');
      button.textContent = t('recur.empty.create');
      button.addEventListener('click', () => openCreateModal());
      box.appendChild(button);
    }
    box.setAttribute('data-tend-recur-empty', trulyEmpty ? 'library' : 'filter');
    return box;
  }

  function buildCard(rule: RecurrenceRule, day: string): HTMLElement {
    const card = createElIn(doc, 'article');
    card.className = 'tend-rcard';
    card.setAttribute('data-tend-recur-rule', rule.id);
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;
    const picked = state.bulk && state.selected.has(rule.id);
    if (rule.id === state.selectedId && !state.bulk) card.classList.add('tend-on');
    if (picked) card.classList.add('tend-picked');

    const titleRow = createDivIn(doc);
    titleRow.className = 'tend-rcard-title';
    if (state.bulk) {
      // 批量模式：卡片头部出现勾选框，语义上是 checkbox，可键盘操作
      const box = createSpanIn(doc);
      box.className = 'tend-rpick';
      box.setAttribute('aria-hidden', 'true');
      box.textContent = picked ? '✓' : '';
      card.setAttribute('role', 'checkbox');
      card.setAttribute('aria-checked', picked ? 'true' : 'false');
      titleRow.appendChild(box);
    }
    const icon = createSpanIn(doc);
    icon.className = 'tend-rcard-ico';
    setIcon(icon, RULE_ICON);
    const name = createSpanIn(doc);
    name.className = 'tend-rcard-name';
    name.textContent = rule.title?.trim() || t('recur.untitled');
    titleRow.append(icon, name);

    const metaRow = createDivIn(doc);
    metaRow.className = 'tend-rcard-meta';
    metaRow.appendChild(buildStatusBadge(rule, day));
    const expression = createSpanIn(doc);
    expression.className = 'tend-rcard-expr';
    expression.textContent = rule.expression || t('recur.expression.empty');
    metaRow.appendChild(expression);

    const footRow = createDivIn(doc);
    footRow.className = 'tend-rcard-meta';
    const remaining = createSpanIn(doc);
    remaining.className = 'tend-rcard-remaining';
    remaining.setAttribute('data-tend-recur-remaining', rule.id);
    remaining.textContent = remainingLabel(rule.nextRun, day);
    const dot = createSpanIn(doc);
    dot.className = 'tend-rcard-dot';
    dot.textContent = '·';
    const completed = createSpanIn(doc);
    completed.className = 'tend-rcard-completed';
    completed.textContent = completionLabel(rule);
    footRow.append(remaining, dot, completed);

    card.append(titleRow, metaRow, footRow);
    const select = (): void => {
      if (state.bulk) {
        if (state.selected.has(rule.id)) state.selected.delete(rule.id);
        else state.selected.add(rule.id);
        paint();
        return;
      }
      state.selectedId = rule.id;
      paint();
    };
    card.addEventListener('click', select);
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      select();
    });
    card.setAttribute(
      'aria-label',
      state.bulk
        ? t(picked ? 'recur.aria.cardSelected' : 'recur.aria.cardUnselected', {
            name: name.textContent ?? '',
          })
        : t('recur.aria.card', {
            name: name.textContent ?? '',
            status: recurrenceStatusLabel(rule.status),
            remaining: remainingLabel(rule.nextRun, day),
          }),
    );
    return card;
  }

  function buildStatusBadge(rule: RecurrenceRule, day: string): HTMLElement {
    const badge = createSpanIn(doc);
    badge.className = 'tend-rbadge';
    badge.setAttribute('data-tend-recur-status', isRuleEnded(rule, day) ? 'ended' : rule.status);
    badge.textContent = ruleStatusLabel(rule, day);
    return badge;
  }

  function paintDetail(day: string): void {
    body.textContent = '';
    if (state.bulk) {
      body.appendChild(buildBulkBlank());
      return;
    }
    const rule = state.rules.find((item) => item.id === state.selectedId);
    if (!rule) {
      body.appendChild(buildBlank());
      return;
    }
    body.appendChild(buildDetail(rule, day));
  }

  /** 批量模式下的右侧说明（F-110）：不显示单条详情，避免误操作。 */
  function buildBulkBlank(): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-rblank';
    box.setAttribute('data-tend-recur-bulkblank', '');
    const field = createDivIn(doc);
    field.className = 'tend-rblank-ico';
    setIcon(field, FOLDER_ICON);
    const heading = createElIn(doc, 'h4');
    heading.className = 'tend-rblank-title';
    heading.textContent = t('recur.bulk.title');
    const hint = createElIn(doc, 'p');
    hint.className = 'tend-rblank-hint';
    hint.textContent = t('recur.bulk.blankHint');
    box.append(field, heading, hint);
    return box;
  }

  /** 右侧空态（F-122）。 */
  function buildBlank(): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-rblank';
    box.setAttribute('data-tend-recur-blank', '');
    const field = createDivIn(doc);
    field.className = 'tend-rblank-ico';
    setIcon(field, FOLDER_ICON);
    const heading = createElIn(doc, 'h4');
    heading.className = 'tend-rblank-title';
    heading.textContent = t('recur.blank.title');
    const hint = createElIn(doc, 'p');
    hint.className = 'tend-rblank-hint';
    hint.textContent = t('recur.blank.hint');
    box.append(field, heading, hint);
    return box;
  }

  function buildDetail(rule: RecurrenceRule, day: string): HTMLElement {
    const detail = createDivIn(doc);
    detail.className = 'tend-rdet';
    detail.setAttribute('data-tend-recur-detail', rule.id);

    const heading = createElIn(doc, 'h3');
    heading.className = 'tend-rdet-title';
    const headIcon = createSpanIn(doc);
    headIcon.className = 'tend-rdet-ico';
    setIcon(headIcon, RULE_ICON);
    const headText = createSpanIn(doc);
    headText.textContent = rule.title?.trim() || t('recur.untitled');
    heading.append(headIcon, headText, buildStatusBadge(rule, day));

    // 三卡（F-116）：重复规则 / 目标时间 / 下次执行
    const grid = createDivIn(doc);
    grid.className = 'tend-rgrid';
    grid.append(
      buildBox(t('recur.box.expression'), ruleExpressionLabel(rule)),
      buildBox(t('recur.box.estimate'), estimateLabel(rule.estimatedMinutes)),
      buildBox(t('recur.field.nextRun'), `${formatRuleDate(rule.nextRun)} · ${remainingLabel(rule.nextRun, day)}`),
    );

    // 完成情况（F-117）：只有真实完成次数，不编造总次数与百分比
    const progress = createDivIn(doc);
    progress.className = 'tend-rbox tend-rbox-progress';
    const progressLabel = createDivIn(doc);
    progressLabel.className = 'tend-rbox-k';
    const count = completedCount(rule);
    progressLabel.textContent =
      count > 0 ? t('recur.progress.count', { count }) : t('recur.progress.none');
    const progressHint = createDivIn(doc);
    progressHint.className = 'tend-rbox-note';
    progressHint.textContent = count > 0
      ? t('recur.progress.hintCount')
      : t('recur.progress.hintNone');
    progress.append(progressLabel, progressHint);

    // 规则字段（F-118）：中文标签 + 真实值
    const fields = createDivIn(doc);
    fields.className = 'tend-rfields';
    for (const field of ruleFields(rule, day)) {
      const chip = createSpanIn(doc);
      chip.className = 'tend-rfield';
      chip.setAttribute('data-tend-recur-field', field.key);
      chip.textContent = t('recur.field.pair', { label: field.label, value: field.value });
      fields.appendChild(chip);
    }

    // 备注（F-119）：规则笔记正文即备注，没有正文时说明暂无
    const note = createDivIn(doc);
    note.className = 'tend-rbox tend-rbox-note';
    const noteLabel = createDivIn(doc);
    noteLabel.className = 'tend-rbox-k';
    noteLabel.textContent = t('recur.note.label');
    const noteText = createDivIn(doc);
    noteText.className = 'tend-rbox-v tend-rbox-note-text';
    noteText.textContent = rule.note?.trim() || t('recur.note.empty');
    note.append(noteLabel, noteText);

    // 动作（F-120 暂停 / 恢复，F-121 删除）
    const actions = createDivIn(doc);
    actions.className = 'tend-ractions';
    const toggle = createElIn(doc, 'button');
    toggle.type = 'button';
    toggle.className = 'tend-rbtn';
    toggle.setAttribute('data-tend-recur-toggle', '');
    toggle.textContent = rule.status === 'active' ? t('recur.pause') : t('recur.resume');
    toggle.addEventListener('click', () => void toggleStatus(rule));

    const skip = createElIn(doc, 'button');
    skip.type = 'button';
    skip.className = 'tend-rbtn';
    skip.setAttribute('data-tend-recur-skip', '');
    skip.textContent = t('recur.skip');
    const skipAllowed = canSkipRule(rule, day);
    skip.disabled = !skipAllowed;
    skip.setAttribute(
      'title',
      skipAllowed
        ? t('recur.skip.title')
        : rule.status !== 'active'
          ? t('recur.skip.disabledPaused')
          : t('recur.skip.disabledEnded'),
    );
    skip.addEventListener('click', () => void skipOccurrence(rule));

    const endEdit = createElIn(doc, 'button');
    endEdit.type = 'button';
    endEdit.className = 'tend-rbtn';
    endEdit.setAttribute('data-tend-recur-end-edit', '');
    endEdit.textContent = rule.endDate ? t('recur.endDate.edit') : t('recur.endDate.set');
    endEdit.addEventListener('click', () => openEndDateModal(rule));

    const remove = createElIn(doc, 'button');
    remove.type = 'button';
    remove.className = 'tend-rbtn tend-rbtn-danger';
    remove.setAttribute('data-tend-recur-delete', '');
    remove.textContent = t('common.delete');
    remove.addEventListener('click', () => void confirmDelete(rule));

    actions.append(toggle, skip, endEdit, remove);

    const whenDone = buildWhenDoneSwitch({
      checked: Boolean(rule.whenDone),
      testId: 'data-tend-recur-detail-whendone',
    });
    whenDone.input.addEventListener('change', () =>
      void setWhenDone(rule, whenDone.input.checked),
    );

    detail.append(heading, grid, progress, fields, whenDone.row, note, actions);
    return detail;
  }

  /** 新建 / 详情共用的「下次按完成日计算」开关，文案不含英文 when done。 */
  function buildWhenDoneSwitch(options: { checked: boolean; testId: string }): {
    row: HTMLLabelElement;
    input: HTMLInputElement;
  } {
    const row = createElIn(doc, 'label');
    row.className = 'tend-rswitch';
    const input = createElIn(doc, 'input');
    input.type = 'checkbox';
    input.checked = options.checked;
    input.setAttribute(options.testId, '');
    input.setAttribute('aria-label', t('recur.whenDone.label'));
    const text = createSpanIn(doc);
    text.className = 'tend-rswitch-text';
    const title = createElIn(doc, 'b');
    title.textContent = t('recur.whenDone.label');
    const hint = createElIn(doc, 'small');
    hint.textContent = t('recur.whenDone.hint');
    text.append(title, hint);
    row.append(input, text);
    return { row, input };
  }

  function buildBox(label: string, value: string): HTMLElement {
    const box = createDivIn(doc);
    box.className = 'tend-rbox';
    const key = createDivIn(doc);
    key.className = 'tend-rbox-k';
    key.textContent = label;
    const text = createDivIn(doc);
    text.className = 'tend-rbox-v';
    text.textContent = value;
    box.append(key, text);
    return box;
  }

  // ---- 新建（F-110 `＋` / F-112 主按钮 / F-114）：真写入规则 md ----
  function openCreateModal(): void {
    const form = createDivIn(doc);
    form.className = 'tend-pjform';

    const titleInput = textInput(doc, t('recur.form.title'), t('recur.form.titlePlaceholder'));

    // 频率点选（每天 / 每周 / 每月 / 每季 / 每年）：映射成现有解析器接受的英文表达式，
    // 不再给用户英文自由输入。默认「每天」，填个标题就能创建。
    let frequency: RecurFrequencyId = 'day';
    const frequencyGroup = createDivIn(doc);
    frequencyGroup.className = 'tend-recur-freq';
    frequencyGroup.setAttribute('role', 'radiogroup');
    frequencyGroup.setAttribute('aria-label', t('recur.form.frequency'));
    frequencyGroup.setAttribute('data-tend-recur-freq-group', '');
    const frequencyButtons = new Map<RecurFrequencyId, HTMLButtonElement>();
    for (const option of RECUR_FREQUENCIES) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-recur-freqbtn';
      button.setAttribute('role', 'radio');
      button.setAttribute('data-tend-recur-freq', option.id);
      button.textContent = option.label;
      button.addEventListener('click', () => {
        frequency = option.id;
        paintFrequency();
      });
      frequencyButtons.set(option.id, button);
      frequencyGroup.appendChild(button);
    }
    const paintFrequency = (): void => {
      frequencyButtons.forEach((button, id) => {
        const active = id === frequency;
        button.classList.toggle('tend-on', active);
        button.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    };

    const statusSelect = createElIn(doc, 'select');
    statusSelect.className = 'tend-pjselect';
    statusSelect.setAttribute('aria-label', t('recur.form.initialStatus'));
    for (const status of ['active', 'paused'] as const) {
      const option = createElIn(doc, 'option');
      option.value = status;
      option.textContent = recurrenceStatusLabel(status);
      statusSelect.appendChild(option);
    }

    const startPicker = createDatePicker({
      doc,
      label: t('recur.field.start'),
      value: today(),
      today: today(),
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-recur-start': '' },
    });

    const endPicker = createDatePicker({
      doc,
      label: t('recur.field.end'),
      value: '',
      today: today(),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-recur-end': '' },
      clearAttributes: { 'data-tend-recur-end-clear': '' },
    });

    const whenDone = buildWhenDoneSwitch({
      checked: false,
      testId: 'data-tend-recur-whendone',
    });
    const whenDoneRow = whenDone.row;
    const whenDoneInput = whenDone.input;

    const estimateInput = textInput(doc, t('recur.form.estimate'), t('recur.form.estimatePlaceholder'));
    estimateInput.setAttribute('inputmode', 'numeric');
    estimateInput.spellcheck = false;

    const row = createDivIn(doc);
    row.className = 'tend-pjform-row tend-rform-row3';
    row.append(
      field(doc, t('recur.form.initialStatus'), statusSelect),
      dateField(doc, t('recur.field.start'), startPicker),
      dateField(doc, t('recur.form.endOptional'), endPicker),
    );

    const hint = createElIn(doc, 'p');
    hint.className = 'tend-rform-hint';
    hint.textContent = t('recur.form.hint');

    form.append(
      field(doc, t('recur.form.title'), titleInput),
      field(doc, t('recur.form.frequency'), frequencyGroup),
      row,
      whenDoneRow,
      field(doc, t('recur.form.estimateOptional'), estimateInput),
      hint,
    );
    paintFrequency();

    ctx.openModal({
      title: t('recur.create'),
      subtitle: t('recur.form.subtitle'),
      width: 520,
      body: form,
      buttons: [
        { label: t('common.cancel') },
        {
          label: t('recur.createButton'),
          primary: true,
          onClick: async () => {
            const baseExpression =
              RECUR_FREQUENCIES.find((option) => option.id === frequency)?.expression ??
              'every day';
            const expression = applyWhenDone(baseExpression, whenDoneInput.checked);
            const result = validateNewRule(
              titleInput.value,
              expression,
              statusSelect.value as RecurrenceStatus,
              startPicker.getValue(),
              estimateInput.value,
              today(),
              endPicker.getValue(),
            );
            if (!result.ok) {
              toast(result.message);
              if (!titleInput.value.trim()) titleInput.focus();
              return false;
            }
            const repo = repository();
            if (!repo) {
              toast(t('recur.toast.repoCreate'));
              return false;
            }
            try {
              const created = await repo.createRecurrenceRule({
                title: result.draft.title,
                expression: result.draft.expression,
                status: result.draft.status,
                startDate: result.draft.startDate,
                endDate: result.draft.endDate,
                estimatedMinutes: result.draft.estimatedMinutes,
                nextRun: result.draft.startDate,
              });
              state.selectedId = created.id;
              // 新规则不在当前筛选里时回到「总数」，否则用户看不到刚建的那条
              if (state.filter === 'today' && created.nextRun !== today()) state.filter = 'all';
              if (state.filter === 'paused' && created.status !== 'paused') state.filter = 'all';
              if (state.filter === 'active' && created.status !== 'active') state.filter = 'all';
              toast(t('recur.toast.created', { title: created.title ?? result.draft.title }));
              await refresh();
              return true;
            } catch (error) {
              toast(t('recur.toast.createFailed', { error: (error as Error).message }));
              return false;
            }
          },
        },
      ],
    });
  }

  // ---- 跳过本次：只跳过这一档，规则继续 ----
  async function skipOccurrence(rule: RecurrenceRule): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast(t('recur.toast.repoSkip'));
      return;
    }
    if (typeof repo.skipRecurrenceOccurrence !== 'function') {
      toast(t('recur.toast.skipUnsupported'));
      return;
    }
    const confirmed = await ctx.confirm({
      title: t('recur.skip'),
      message: t('recur.skip.message', { date: formatRuleDate(rule.nextRun) }),
      confirmLabel: t('recur.skip'),
    });
    if (!confirmed) return;
    try {
      const result = await repo.skipRecurrenceOccurrence(rule.id, today());
      if (result.ended || !result.nextDate) {
        toast(t('recur.toast.skippedEnded', { date: formatRuleDate(result.skippedDate) }));
      } else {
        toast(
          t('recur.toast.skippedNext', {
            date: formatRuleDate(result.skippedDate),
            next: formatRuleDate(result.nextDate),
          }),
        );
      }
      await refresh();
    } catch (error) {
      toast(t('recur.toast.skipFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 详情开关：只改 when done 后缀，不改频率和开始日期 ----
  async function setWhenDone(rule: RecurrenceRule, whenDone: boolean): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast(t('recur.toast.repoSave'));
      await refresh();
      return;
    }
    if (typeof repo.setRecurrenceWhenDone !== 'function') {
      toast(t('recur.toast.whenDoneUnsupported'));
      await refresh();
      return;
    }
    try {
      await repo.setRecurrenceWhenDone(rule.id, whenDone);
      toast(whenDone ? t('recur.toast.whenDoneOn') : t('recur.toast.whenDoneOff'));
      await refresh();
    } catch (error) {
      toast(t('recur.toast.saveFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 结束日期：给已有规则补上 / 修改 / 清空 ----
  function openEndDateModal(rule: RecurrenceRule): void {
    const form = createDivIn(doc);
    form.className = 'tend-pjform';
    const picker = createDatePicker({
      doc,
      label: t('recur.field.end'),
      value: rule.endDate ?? '',
      today: today(),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-recur-end-edit-input': '' },
      clearAttributes: { 'data-tend-recur-end-edit-clear': '' },
    });
    const hint = createElIn(doc, 'p');
    hint.className = 'tend-rform-hint';
    hint.textContent = t('recur.endDate.hint');
    form.append(dateField(doc, t('recur.endDate.labelClearable'), picker), hint);

    const modal = ctx.openModal({
      title: rule.endDate ? t('recur.endDate.edit') : t('recur.endDate.set'),
      subtitle: t('recur.endDate.subtitle'),
      width: 420,
      body: form,
      buttons: [
        { label: t('common.cancel') },
        {
          label: t('common.save'),
          primary: true,
          onClick: async () => {
            const value = picker.getValue().trim();
            if (value && !parseDate(value)) {
              toast(t('recur.validate.endFormat'));
              return false;
            }
            if (value && rule.startDate && value < rule.startDate) {
              toast(t('recur.validate.endBeforeStart'));
              return false;
            }
            const repo = repository();
            if (!repo) {
              toast(t('recur.toast.repoSave'));
              return false;
            }
            try {
              await repo.updateRecurrenceRule(rule.id, { endDate: value });
              toast(value ? t('recur.toast.endSet') : t('recur.toast.endCleared'));
              await refresh();
              return true;
            } catch (error) {
              toast(t('recur.toast.endSaveFailed', { error: (error as Error).message }));
              return false;
            }
          },
        },
      ],
    });
    modal.card.classList.add('tend-modal-card-calendar');
  }

  // ---- 暂停 / 恢复（F-120） ----
  async function toggleStatus(rule: RecurrenceRule): Promise<void> {
    const repo = repository();
    if (!repo) return;
    const next: RecurrenceStatus = rule.status === 'active' ? 'paused' : 'active';
    try {
      await repo.updateRecurrenceRule(rule.id, { status: next });
      toast(next === 'active' ? t('recur.toast.resumed') : t('recur.toast.paused'));
      await refresh();
    } catch (error) {
      toast(t('recur.toast.statusFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 删除（F-121）：二次确认 + 回收站 ----
  async function confirmDelete(rule: RecurrenceRule): Promise<void> {
    const confirmed = await ctx.confirm({
      title: t('recur.delete.title'),
      message: t('recur.delete.message', { title: rule.title ?? t('recur.untitled') }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!confirmed) return;
    const repo = repository();
    if (!repo) return;
    try {
      await repo.deleteRecurrenceRule(rule.id);
      if (state.selectedId === rule.id) state.selectedId = null;
      toast(t('recur.toast.deleted'));
      await refresh();
    } catch (error) {
      toast(t('recur.toast.deleteFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // 有同步快照时首帧直接画真实数据；冷启动先显示加载态，不等异步数据。
  const rulesSnapshot = peekRecurrenceRules(ctx.plugin.repository);
  if (rulesSnapshot !== null) {
    state.rules = rulesSnapshot;
    state.loaded = true;
  }
  paint();
  if (rulesSnapshot === null) loadingState.show();

  // ---- 订阅与清理 ----
  const unsubscribe =
    typeof ctx.plugin.repository?.onChange === 'function'
      ? ctx.plugin.repository.onChange(() => {
          void refresh();
        })
      : () => {};

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    root.remove();
  });

  setSidebar(true);
  void refresh();
};

// ---- 小型 DOM 工具 ----

function iconButton(
  doc: Document,
  className: string,
  label: string,
  inner: string,
): HTMLButtonElement {
  const button = createElIn(doc, 'button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('title', label);
  button.setAttribute('aria-label', label);
  if (inner.trimStart().startsWith('<svg')) {
    setIcon(button, inner);
  } else {
    button.textContent = inner;
  }
  return button;
}

function miniButton(doc: Document, label: string, title: string): HTMLButtonElement {
  const button = createElIn(doc, 'button');
  button.type = 'button';
  button.className = 'tend-rbulk-btn';
  button.textContent = label;
  button.setAttribute('title', title);
  return button;
}

/** 日期字段：label 指向真正承载值的输入框，而不是选择器外壳。 */
function dateField(doc: Document, label: string, picker: DatePickerHandle): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjfield';
  const text = createElIn(doc, 'label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-rule-date-${Math.random().toString(36).slice(2, 8)}`;
  picker.input.id = id;
  text.htmlFor = id;
  wrap.append(text, picker.element);
  return wrap;
}

function field(doc: Document, label: string, control: HTMLElement): HTMLElement {
  const wrap = createDivIn(doc);
  wrap.className = 'tend-pjfield';
  const text = createElIn(doc, 'label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-rule-field-${Math.random().toString(36).slice(2, 8)}`;
  control.id = id;
  text.htmlFor = id;
  wrap.append(text, control);
  return wrap;
}

function textInput(doc: Document, label: string, placeholder: string): HTMLInputElement {
  const input = createElIn(doc, 'input');
  input.type = 'text';
  input.className = 'tend-pjtext';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  return input;
}
