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
import { setIcon, setIconText } from '../ui/dom';
import type { ViewRenderer } from './types';

/** 循环频率点选项：中文标签 → 现有解析器接受的英文表达式。 */
const RECUR_FREQUENCIES = [
  { id: 'day', label: '每天', expression: 'every day' },
  { id: 'week', label: '每周', expression: 'every week' },
  { id: 'month', label: '每月', expression: 'every month' },
  { id: 'quarter', label: '每季', expression: 'every quarter' },
  { id: 'year', label: '每年', expression: 'every year' },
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

  const root = doc.createElement('div');
  root.className = 'tend-recur';
  container.appendChild(root);

  // ---- 骨架：左栏 + 主区（与项目管理同一套 .tend-pj 骨架） ----
  const wrap = doc.createElement('div');
  wrap.className = 'tend-pjwrap tend-recur-wrap';

  const side = doc.createElement('aside');
  side.className = 'tend-pjside tend-recur-side';
  side.setAttribute('aria-label', '循环任务列表');

  const sideHead = doc.createElement('div');
  sideHead.className = 'tend-pjside-head';
  const sideIcon = doc.createElement('span');
  sideIcon.className = 'tend-pjside-ico';
  setIcon(sideIcon, RULE_ICON);
  const sideTitle = doc.createElement('span');
  sideTitle.className = 'tend-pjside-title';
  sideTitle.textContent = '循环任务';
  const sideActions = doc.createElement('span');
  sideActions.className = 'tend-pjside-acts';

  const addButton = iconButton(doc, 'tend-pjside-btn', '新建循环任务', PLUS_ICON);
  addButton.setAttribute('data-tend-recur-add', '');
  const bulkButton = iconButton(doc, 'tend-pjside-btn', '批量操作', MENU_ICON);
  bulkButton.setAttribute('data-tend-recur-bulk', '');
  bulkButton.setAttribute('aria-pressed', 'false');
  const collapseButton = iconButton(doc, 'tend-pjside-btn', '折叠循环任务列表', '−');
  collapseButton.setAttribute('data-tend-recur-collapse', '');
  sideActions.append(addButton, bulkButton, collapseButton);
  sideHead.append(sideIcon, sideTitle, sideActions);

  const filters = doc.createElement('div');
  filters.className = 'tend-pjfilters';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '循环任务筛选');
  const filterButtons = new Map<RecurrenceFilter, HTMLButtonElement>();
  const filterCounts = new Map<RecurrenceFilter, HTMLElement>();
  for (const definition of RECURRENCE_FILTERS) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'tend-pjfilter';
    button.setAttribute('data-tend-recur-filter', definition.id);
    const icon = doc.createElement('span');
    icon.className = 'tend-pjfilter-ico';
    setIcon(icon, FILTER_ICONS[definition.id]);
    const label = doc.createElement('span');
    label.className = 'tend-pjfilter-label';
    label.textContent = definition.label;
    const count = doc.createElement('b');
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

  const list = doc.createElement('div');
  list.className = 'tend-pjlist';
  list.setAttribute('role', 'list');
  list.setAttribute('data-tend-recur-list', '');

  // ---- 批量操作条（F-110 `☰`）：只在批量模式显示，动作都写回 Repository ----
  const bulkBar = doc.createElement('div');
  bulkBar.className = 'tend-rbulk';
  bulkBar.setAttribute('data-tend-recur-bulkbar', '');
  bulkBar.hidden = true;

  const bulkHead = doc.createElement('div');
  bulkHead.className = 'tend-rbulk-head';
  const bulkCount = doc.createElement('span');
  bulkCount.className = 'tend-rbulk-count';
  bulkCount.setAttribute('data-tend-recur-bulkcount', '');
  bulkCount.setAttribute('aria-live', 'polite');
  const bulkPick = doc.createElement('span');
  bulkPick.className = 'tend-rbulk-picks';
  const allButton = miniButton(doc, '全选', '选择当前筛选下全部循环任务');
  allButton.setAttribute('data-tend-recur-bulk-all', '');
  const clearButton = miniButton(doc, '清空', '清空选择');
  clearButton.setAttribute('data-tend-recur-bulk-clear', '');
  bulkPick.append(allButton, clearButton);
  bulkHead.append(bulkCount, bulkPick);

  const bulkActions = doc.createElement('div');
  bulkActions.className = 'tend-rbulk-acts';
  const pauseButton = miniButton(doc, '暂停', '批量暂停选中的循环任务');
  pauseButton.setAttribute('data-tend-recur-bulk-pause', '');
  const resumeButton = miniButton(doc, '恢复', '批量恢复选中的循环任务');
  resumeButton.setAttribute('data-tend-recur-bulk-resume', '');
  const deleteButton = miniButton(doc, '删除', '批量删除选中的循环任务');
  deleteButton.classList.add('tend-rbulk-danger');
  deleteButton.setAttribute('data-tend-recur-bulk-delete', '');
  const exitButton = miniButton(doc, '退出', '退出批量模式');
  exitButton.setAttribute('data-tend-recur-bulk-exit', '');
  bulkActions.append(pauseButton, resumeButton, deleteButton, exitButton);

  const bulkHint = doc.createElement('div');
  bulkHint.className = 'tend-rbulk-hint';
  bulkHint.textContent = '暂停 / 恢复只作用于选中项；删除先确认再进回收站。';

  bulkBar.append(bulkHead, bulkActions, bulkHint);

  side.append(sideHead, filters, bulkBar, list);

  const main = doc.createElement('div');
  main.className = 'tend-pjmain tend-recur-main';

  const expandButton = doc.createElement('button');
  expandButton.type = 'button';
  expandButton.className = 'tend-pj-expand';
  setIconText(expandButton, RULE_ICON, '循环任务');
  expandButton.hidden = true;
  expandButton.setAttribute('data-tend-recur-expand', '');
  expandButton.addEventListener('click', () => setSidebar(true));

  const body = doc.createElement('div');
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
    collapseButton.setAttribute('title', visible ? '折叠循环任务列表' : '展开循环任务列表');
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
      on ? '退出批量操作' : '批量操作',
    );
    bulkButton.setAttribute('aria-label', on ? '退出批量操作' : '批量操作');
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
      toast('数据源未就绪，暂时无法批量修改');
      return;
    }
    const chosen = state.rules.filter((rule) => state.selected.has(rule.id));
    if (!chosen.length) {
      toast('请先选择要批量操作的循环任务');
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
    toast(failed > 0 ? `${message}，请稍后重试` : message);
    state.selected.clear();
    await refresh();
  }

  /** 批量删除：一次二次确认；取消则零执行，确认后逐条走删除（回收站）路径。 */
  async function bulkDelete(): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast('数据源未就绪，暂时无法批量删除');
      return;
    }
    const chosen = state.rules.filter((rule) => state.selected.has(rule.id));
    if (!chosen.length) {
      toast('请先选择要批量操作的循环任务');
      return;
    }
    const confirmed = await ctx.confirm({
      title: '批量删除循环任务',
      message: bulkDeleteMessage(chosen.map((rule) => rule.title ?? '')),
      confirmLabel: '删除',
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
    if (done > 0) toast(`已将 ${done} 条循环任务移入回收站`);
    if (failed > 0) toast(`有 ${failed} 条删除失败，请稍后重试`);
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
    if (!repo) return;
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
      if (!state.disposed) toast(`循环任务加载失败：${(error as Error).message}`);
    } finally {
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
    bulkCount.textContent = `已选 ${count} / ${visible.length}`;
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
    const box = doc.createElement('div');
    box.className = 'tend-rempty';
    const icon = doc.createElement('div');
    icon.className = 'tend-rempty-ico';
    setIcon(icon, CALENDAR_ICON);
    const text = doc.createElement('div');
    text.className = 'tend-rempty-text';
    const trulyEmpty = state.rules.length === 0;
    text.textContent = trulyEmpty ? '暂无循环任务' : '该分类下暂无循环任务';
    box.append(icon, text);
    if (trulyEmpty) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'tend-rempty-btn';
      button.setAttribute('data-tend-recur-create', '');
      button.textContent = '创建第一个循环任务';
      button.addEventListener('click', () => openCreateModal());
      box.appendChild(button);
    }
    box.setAttribute('data-tend-recur-empty', trulyEmpty ? 'library' : 'filter');
    return box;
  }

  function buildCard(rule: RecurrenceRule, day: string): HTMLElement {
    const card = doc.createElement('article');
    card.className = 'tend-rcard';
    card.setAttribute('data-tend-recur-rule', rule.id);
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;
    const picked = state.bulk && state.selected.has(rule.id);
    if (rule.id === state.selectedId && !state.bulk) card.classList.add('tend-on');
    if (picked) card.classList.add('tend-picked');

    const titleRow = doc.createElement('div');
    titleRow.className = 'tend-rcard-title';
    if (state.bulk) {
      // 批量模式：卡片头部出现勾选框，语义上是 checkbox，可键盘操作
      const box = doc.createElement('span');
      box.className = 'tend-rpick';
      box.setAttribute('aria-hidden', 'true');
      box.textContent = picked ? '✓' : '';
      card.setAttribute('role', 'checkbox');
      card.setAttribute('aria-checked', picked ? 'true' : 'false');
      titleRow.appendChild(box);
    }
    const icon = doc.createElement('span');
    icon.className = 'tend-rcard-ico';
    setIcon(icon, RULE_ICON);
    const name = doc.createElement('span');
    name.className = 'tend-rcard-name';
    name.textContent = rule.title?.trim() || '未命名循环任务';
    titleRow.append(icon, name);

    const metaRow = doc.createElement('div');
    metaRow.className = 'tend-rcard-meta';
    metaRow.appendChild(buildStatusBadge(rule, day));
    const expression = doc.createElement('span');
    expression.className = 'tend-rcard-expr';
    expression.textContent = rule.expression || '未设置表达式';
    metaRow.appendChild(expression);

    const footRow = doc.createElement('div');
    footRow.className = 'tend-rcard-meta';
    const remaining = doc.createElement('span');
    remaining.className = 'tend-rcard-remaining';
    remaining.setAttribute('data-tend-recur-remaining', rule.id);
    remaining.textContent = remainingLabel(rule.nextRun, day);
    const dot = doc.createElement('span');
    dot.className = 'tend-rcard-dot';
    dot.textContent = '·';
    const completed = doc.createElement('span');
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
        ? `${name.textContent}，${picked ? '已选中' : '未选中'}`
        : `${name.textContent}，${recurrenceStatusLabel(rule.status)}，${remainingLabel(rule.nextRun, day)}`,
    );
    return card;
  }

  function buildStatusBadge(rule: RecurrenceRule, day: string): HTMLElement {
    const badge = doc.createElement('span');
    badge.className = 'tend-rbadge';
    badge.setAttribute('data-tend-recur-status', ruleStatusLabel(rule, day) === '已结束' ? 'ended' : rule.status);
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
    const box = doc.createElement('div');
    box.className = 'tend-rblank';
    box.setAttribute('data-tend-recur-bulkblank', '');
    const field = doc.createElement('div');
    field.className = 'tend-rblank-ico';
    setIcon(field, FOLDER_ICON);
    const heading = doc.createElement('h4');
    heading.className = 'tend-rblank-title';
    heading.textContent = '批量操作';
    const hint = doc.createElement('p');
    hint.className = 'tend-rblank-hint';
    hint.textContent = '在左侧勾选循环任务，然后暂停、恢复或删除。删除会先二次确认。';
    box.append(field, heading, hint);
    return box;
  }

  /** 右侧空态（F-122）。 */
  function buildBlank(): HTMLElement {
    const box = doc.createElement('div');
    box.className = 'tend-rblank';
    box.setAttribute('data-tend-recur-blank', '');
    const field = doc.createElement('div');
    field.className = 'tend-rblank-ico';
    setIcon(field, FOLDER_ICON);
    const heading = doc.createElement('h4');
    heading.className = 'tend-rblank-title';
    heading.textContent = '选择一个循环任务开始';
    const hint = doc.createElement('p');
    hint.className = 'tend-rblank-hint';
    hint.textContent = '从左侧列表中选择循环任务';
    box.append(field, heading, hint);
    return box;
  }

  function buildDetail(rule: RecurrenceRule, day: string): HTMLElement {
    const detail = doc.createElement('div');
    detail.className = 'tend-rdet';
    detail.setAttribute('data-tend-recur-detail', rule.id);

    const heading = doc.createElement('h3');
    heading.className = 'tend-rdet-title';
    const headIcon = doc.createElement('span');
    headIcon.className = 'tend-rdet-ico';
    setIcon(headIcon, RULE_ICON);
    const headText = doc.createElement('span');
    headText.textContent = rule.title?.trim() || '未命名循环任务';
    heading.append(headIcon, headText, buildStatusBadge(rule, day));

    // 三卡（F-116）：重复规则 / 目标时间 / 下次执行
    const grid = doc.createElement('div');
    grid.className = 'tend-rgrid';
    grid.append(
      buildBox('重复规则', ruleExpressionLabel(rule)),
      buildBox('目标时间', estimateLabel(rule.estimatedMinutes)),
      buildBox('下次执行', `${formatRuleDate(rule.nextRun)} · ${remainingLabel(rule.nextRun, day)}`),
    );

    // 完成情况（F-117）：只有真实完成次数，不编造总次数与百分比
    const progress = doc.createElement('div');
    progress.className = 'tend-rbox tend-rbox-progress';
    const progressLabel = doc.createElement('div');
    progressLabel.className = 'tend-rbox-k';
    const count = completedCount(rule);
    progressLabel.textContent =
      count > 0 ? `完成情况 · 已完成 ${count} 次` : '完成情况 · 尚无完成记录';
    const progressHint = doc.createElement('div');
    progressHint.className = 'tend-rbox-note';
    progressHint.textContent = count > 0
      ? '规则笔记只记录已生成并完成的次数，没有计划总次数，因此不显示百分比。'
      : '这条规则还没有已完成的实例，生成后会在规则笔记里累计次数。';
    progress.append(progressLabel, progressHint);

    // 规则字段（F-118）：中文标签 + 真实值
    const fields = doc.createElement('div');
    fields.className = 'tend-rfields';
    for (const field of ruleFields(rule, day)) {
      const chip = doc.createElement('span');
      chip.className = 'tend-rfield';
      chip.setAttribute('data-tend-recur-field', field.key);
      chip.textContent = `${field.label}：${field.value}`;
      fields.appendChild(chip);
    }

    // 备注（F-119）：规则笔记正文即备注，没有正文时说明暂无
    const note = doc.createElement('div');
    note.className = 'tend-rbox tend-rbox-note';
    const noteLabel = doc.createElement('div');
    noteLabel.className = 'tend-rbox-k';
    noteLabel.textContent = '备注';
    const noteText = doc.createElement('div');
    noteText.className = 'tend-rbox-v tend-rbox-note-text';
    noteText.textContent = rule.note?.trim() || '暂无备注（写在规则笔记正文里会显示在这里）';
    note.append(noteLabel, noteText);

    // 动作（F-120 暂停 / 恢复，F-121 删除）
    const actions = doc.createElement('div');
    actions.className = 'tend-ractions';
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'tend-rbtn';
    toggle.setAttribute('data-tend-recur-toggle', '');
    toggle.textContent = rule.status === 'active' ? '暂停' : '恢复';
    toggle.addEventListener('click', () => void toggleStatus(rule));

    const skip = doc.createElement('button');
    skip.type = 'button';
    skip.className = 'tend-rbtn';
    skip.setAttribute('data-tend-recur-skip', '');
    skip.textContent = '跳过本次';
    const skipAllowed = canSkipRule(rule, day);
    skip.disabled = !skipAllowed;
    skip.setAttribute(
      'title',
      skipAllowed
        ? '跳过下一次，规则继续'
        : rule.status !== 'active'
          ? '已暂停的规则不能跳过本次'
          : '规则已结束，没有可跳过的本次',
    );
    skip.addEventListener('click', () => void skipOccurrence(rule));

    const endEdit = doc.createElement('button');
    endEdit.type = 'button';
    endEdit.className = 'tend-rbtn';
    endEdit.setAttribute('data-tend-recur-end-edit', '');
    endEdit.textContent = rule.endDate ? '修改结束日期' : '设置结束日期';
    endEdit.addEventListener('click', () => openEndDateModal(rule));

    const remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'tend-rbtn tend-rbtn-danger';
    remove.setAttribute('data-tend-recur-delete', '');
    remove.textContent = '删除';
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
    const row = doc.createElement('label');
    row.className = 'tend-rswitch';
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.checked = options.checked;
    input.setAttribute(options.testId, '');
    input.setAttribute('aria-label', '下次按完成日计算');
    const text = doc.createElement('span');
    text.className = 'tend-rswitch-text';
    const title = doc.createElement('b');
    title.textContent = '下次按完成日计算';
    const hint = doc.createElement('small');
    hint.textContent =
      '勾选后，下一次日期从完成那天起算；漏做时不会在过去堆积多条。默认按计划日补齐到今天。';
    text.append(title, hint);
    row.append(input, text);
    return { row, input };
  }

  function buildBox(label: string, value: string): HTMLElement {
    const box = doc.createElement('div');
    box.className = 'tend-rbox';
    const key = doc.createElement('div');
    key.className = 'tend-rbox-k';
    key.textContent = label;
    const text = doc.createElement('div');
    text.className = 'tend-rbox-v';
    text.textContent = value;
    box.append(key, text);
    return box;
  }

  // ---- 新建（F-110 `＋` / F-112 主按钮 / F-114）：真写入规则 md ----
  function openCreateModal(): void {
    const form = doc.createElement('div');
    form.className = 'tend-pjform';

    const titleInput = textInput(doc, '循环任务名称', '例如：每周复盘');

    // 频率点选（每天 / 每周 / 每月 / 每季 / 每年）：映射成现有解析器接受的英文表达式，
    // 不再给用户英文自由输入。默认「每天」，填个标题就能创建。
    let frequency: RecurFrequencyId = 'day';
    const frequencyGroup = doc.createElement('div');
    frequencyGroup.className = 'tend-recur-freq';
    frequencyGroup.setAttribute('role', 'radiogroup');
    frequencyGroup.setAttribute('aria-label', '循环频率');
    frequencyGroup.setAttribute('data-tend-recur-freq-group', '');
    const frequencyButtons = new Map<RecurFrequencyId, HTMLButtonElement>();
    for (const option of RECUR_FREQUENCIES) {
      const button = doc.createElement('button');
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

    const statusSelect = doc.createElement('select');
    statusSelect.className = 'tend-pjselect';
    statusSelect.setAttribute('aria-label', '初始状态');
    for (const status of ['active', 'paused'] as const) {
      const option = doc.createElement('option');
      option.value = status;
      option.textContent = recurrenceStatusLabel(status);
      statusSelect.appendChild(option);
    }

    const startPicker = createDatePicker({
      doc,
      label: '开始日期',
      value: today(),
      today: today(),
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-recur-start': '' },
    });

    const endPicker = createDatePicker({
      doc,
      label: '结束日期',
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

    const estimateInput = textInput(doc, '估时（分钟）', '例如：30');
    estimateInput.setAttribute('inputmode', 'numeric');
    estimateInput.spellcheck = false;

    const row = doc.createElement('div');
    row.className = 'tend-pjform-row tend-rform-row3';
    row.append(
      field(doc, '初始状态', statusSelect),
      dateField(doc, '开始日期', startPicker),
      dateField(doc, '结束日期（可选）', endPicker),
    );

    const hint = doc.createElement('p');
    hint.className = 'tend-rform-hint';
    hint.textContent =
      '点选频率即可：每周 / 每月 / 每年会按开始日期推导星期与日期。规则保存为 Tend/循环 下的一篇笔记。';

    form.append(
      field(doc, '循环任务名称', titleInput),
      field(doc, '循环频率', frequencyGroup),
      row,
      whenDoneRow,
      field(doc, '估时（分钟，可选）', estimateInput),
      hint,
    );
    paintFrequency();

    ctx.openModal({
      title: '新建循环任务',
      subtitle: '保存到 Tend/循环',
      width: 520,
      body: form,
      buttons: [
        { label: '取消' },
        {
          label: '创建',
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
              toast('数据源未就绪，暂时无法创建');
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
              toast(`已创建循环任务「${created.title ?? result.draft.title}」`);
              await refresh();
              return true;
            } catch (error) {
              toast(`创建失败：${(error as Error).message}`);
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
      toast('数据源未就绪，暂时无法跳过');
      return;
    }
    if (typeof repo.skipRecurrenceOccurrence !== 'function') {
      toast('当前数据源暂不支持跳过本次');
      return;
    }
    const confirmed = await ctx.confirm({
      title: '跳过本次',
      message:
        `将跳过 ${formatRuleDate(rule.nextRun)} 这一次，规则继续；` +
        '已完成的实例不会改动。',
      confirmLabel: '跳过本次',
    });
    if (!confirmed) return;
    try {
      const result = await repo.skipRecurrenceOccurrence(rule.id, today());
      if (result.ended || !result.nextDate) {
        toast(`已跳过 ${formatRuleDate(result.skippedDate)}，规则已结束`);
      } else {
        toast(
          `已跳过 ${formatRuleDate(result.skippedDate)}，下一次：${formatRuleDate(result.nextDate)}`,
        );
      }
      await refresh();
    } catch (error) {
      toast(`跳过失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 详情开关：只改 when done 后缀，不改频率和开始日期 ----
  async function setWhenDone(rule: RecurrenceRule, whenDone: boolean): Promise<void> {
    const repo = repository();
    if (!repo) {
      toast('数据源未就绪，暂时无法保存');
      await refresh();
      return;
    }
    if (typeof repo.setRecurrenceWhenDone !== 'function') {
      toast('当前数据源暂不支持修改此项');
      await refresh();
      return;
    }
    try {
      await repo.setRecurrenceWhenDone(rule.id, whenDone);
      toast(whenDone ? '已改为按完成日计算下一次' : '已改为按计划日补齐到今天');
      await refresh();
    } catch (error) {
      toast(`保存失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 结束日期：给已有规则补上 / 修改 / 清空 ----
  function openEndDateModal(rule: RecurrenceRule): void {
    const form = doc.createElement('div');
    form.className = 'tend-pjform';
    const picker = createDatePicker({
      doc,
      label: '结束日期',
      value: rule.endDate ?? '',
      today: today(),
      clearable: true,
      inputClass: 'tend-pjdate',
      inputAttributes: { 'data-tend-recur-end-edit-input': '' },
      clearAttributes: { 'data-tend-recur-end-edit-clear': '' },
    });
    const hint = doc.createElement('p');
    hint.className = 'tend-rform-hint';
    hint.textContent =
      '留空表示没有结束日；结束日当天仍可生成实例，晚于结束日的实例不会再写出。只改结束日期，不改频率和开始日期。';
    form.append(dateField(doc, '结束日期（可清空）', picker), hint);

    const modal = ctx.openModal({
      title: rule.endDate ? '修改结束日期' : '设置结束日期',
      subtitle: '规则继续按现有频率生成',
      width: 420,
      body: form,
      buttons: [
        { label: '取消' },
        {
          label: '保存',
          primary: true,
          onClick: async () => {
            const value = picker.getValue().trim();
            if (value && !parseDate(value)) {
              toast('结束日期格式应为 YYYY-MM-DD');
              return false;
            }
            if (value && rule.startDate && value < rule.startDate) {
              toast('结束日期不能早于开始日期');
              return false;
            }
            const repo = repository();
            if (!repo) {
              toast('数据源未就绪，暂时无法保存');
              return false;
            }
            try {
              await repo.updateRecurrenceRule(rule.id, { endDate: value });
              toast(value ? '已设置结束日期' : '已清除结束日期');
              await refresh();
              return true;
            } catch (error) {
              toast(`结束日期保存失败：${(error as Error).message}`);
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
      toast(next === 'active' ? '循环任务已恢复' : '循环任务已暂停');
      await refresh();
    } catch (error) {
      toast(`状态切换失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 删除（F-121）：二次确认 + 回收站 ----
  async function confirmDelete(rule: RecurrenceRule): Promise<void> {
    const confirmed = await ctx.confirm({
      title: '删除循环任务',
      message: `确定删除「${rule.title ?? '未命名循环任务'}」？规则笔记会移入回收站，已生成的实例任务行保持不变。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    const repo = repository();
    if (!repo) return;
    try {
      await repo.deleteRecurrenceRule(rule.id);
      if (state.selectedId === rule.id) state.selectedId = null;
      toast('循环任务已移入回收站');
      await refresh();
    } catch (error) {
      toast(`删除失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // 让 renderer 首帧就展示空态，不必等异步数据
  paint();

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
  const button = doc.createElement('button');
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
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'tend-rbulk-btn';
  button.textContent = label;
  button.setAttribute('title', title);
  return button;
}

/** 日期字段：label 指向真正承载值的输入框，而不是选择器外壳。 */
function dateField(doc: Document, label: string, picker: DatePickerHandle): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'tend-pjfield';
  const text = doc.createElement('label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-rule-date-${Math.random().toString(36).slice(2, 8)}`;
  picker.input.id = id;
  text.htmlFor = id;
  wrap.append(text, picker.element);
  return wrap;
}

function field(doc: Document, label: string, control: HTMLElement): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'tend-pjfield';
  const text = doc.createElement('label');
  text.className = 'tend-pjfield-label';
  text.textContent = label;
  const id = `tend-rule-field-${Math.random().toString(36).slice(2, 8)}`;
  control.id = id;
  text.htmlFor = id;
  wrap.append(text, control);
  return wrap;
}

function textInput(doc: Document, label: string, placeholder: string): HTMLInputElement {
  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'tend-pjtext';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  return input;
}
