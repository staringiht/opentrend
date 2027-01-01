/**
 * 周待办（F-44–F-50）。
 *
 * 布局对照 orig-B-topnav.html：标题卡（ISO 周数 + 日期区间 + 本周项数 + 翻页）
 * 下方七列等宽看板；今天列青碧描边 + 渐变底。
 *
 * 与原型刻意不同（原型是桩 / 写死）：
 * - 标题按**真实**的今天所在 ISO 周计算，不锚定 2026-11-09；
 * - 翻到其他周只渲染该周真实任务，跨周占位（F-49 的「例行事项」）不做；
 * - 今天列由真实日期比对高亮，不写死索引；
 * - 卡片颜色不冒充状态，只按象限 / 项目给出可用信息；
 * - 列底 `＋` 打开一个就地快速输入并真正 createTask（`⏳` = 该列日期）；
 * - 卡片可拖到任意列，经 Repository 把 `⏳` 改成目标列日期（支持跨周）。
 */
import type { Project, Quadrant, Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import { resolveProject } from '../model/todo';
import {
  addWeeks,
  buildWeek,
  formatWeekCount,
  formatWeekHeading,
  startOfIsoWeek,
  type WeekBoard,
  type WeekColumn,
  type WeekEntry,
} from '../model/week';
import {
  buildWeekLoop,
  formatLoopDiff,
  formatLoopHours,
  loopBarPercent,
  type WeekLoop,
  type WeekLoopDay,
} from '../model/weekLoop';
import { formatDuration } from '../model/day';
import { todayLocal } from '../storage/date';
import { createDailySummaryStore } from '../storage/dailySummaryStore';
import { applyCssProps, setIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { language, t } from '../i18n';
import {
  openWeeklyReviewNote,
  reviewFailureMessage,
  reviewOutcomeMessage,
} from '../review';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { createTaskQuickActionsController } from '../ui/taskQuickActions';
import { buildRenderSignature, contentFingerprint } from './renderSignature';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const QUADRANT_LABEL: Readonly<Record<Quadrant, string>> = {
  Q1: t('week.quadrant.q1'),
  Q2: t('week.quadrant.q2'),
  Q3: t('week.quadrant.q3'),
  Q4: t('week.quadrant.q4'),
};

/** 渲染周待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;
  const state = {
    /** 当前周的周一（`YYYY-MM-DD`）。 */
    weekStart: startOfIsoWeek(todayLocal(ctx.clock.now())),
    /** 上次渲染时的真实今天，跨天时重画。 */
    today: todayLocal(ctx.clock.now()),
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 正在拖拽的任务 id。 */
    draggingId: null as string | null,
    loading: false,
    pendingReload: false,
    disposed: false,
    summaries: new Map<string, string>(),
  };

  const root = createDivIn(doc);
  root.className = 'tend-week';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- F-44 / F-45 标题 + 翻页 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-week-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-week-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-week-title';
  const headingRange = createSpanIn(doc);
  headingRange.className = 'tend-week-range';
  const meta = createSpanIn(doc);
  meta.className = 'tend-week-meta';
  heading.append(headingRange, meta);
  // 原型标题下没有说明行：落列口径收在标题的 title 提示里。
  headText.append(heading);

  const actions = createDivIn(doc);
  actions.className = 'tend-week-actions';

  const prev = navButton('‹', t('week.prev'));
  prev.setAttribute('data-tend-week-prev', '');
  const todayButton = navButton(t('common.today'), t('week.thisWeekTitle'));
  todayButton.setAttribute('data-tend-week-today', '');
  todayButton.classList.add('tend-week-todaybtn');
  const next = navButton('›', t('week.next'));
  next.setAttribute('data-tend-week-next', '');
  const reviewButton = navButton(t('week.review'), t('week.reviewTitle'));
  reviewButton.setAttribute('data-tend-week-review', '');
  reviewButton.classList.add('tend-week-reviewbtn');
  reviewButton.addEventListener('click', () => void openReview());
  actions.append(prev, todayButton, next, reviewButton);

  head.append(headText, actions);

  // ---- F-46 七列看板 + 周度闭环汇总 ----
  const loopSummary = createDivIn(doc);
  loopSummary.className = 'tend-week-loop';
  loopSummary.setAttribute('data-tend-week-loop', '');

  const board = createDivIn(doc);
  board.className = 'tend-week-board';
  board.setAttribute('role', 'list');

  root.append(head, loopSummary, board);

  let toast = (message: string): void => ctx.toast.show(message);

  const quickActions = createTaskQuickActionsController({
    doc,
    repository: ctx.plugin.repository,
    projects: () => state.projects,
    today: () => state.today,
    focusTimer: ctx.focusTimer,
    toast: (message) => toast(message),
    onChanged: () => {
      void refresh();
    },
  });

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-week-navbtn';
    button.textContent = label;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  }

  prev.addEventListener('click', () => shiftWeek(-1));
  next.addEventListener('click', () => shiftWeek(1));
  todayButton.addEventListener('click', () => {
    state.weekStart = startOfIsoWeek(todayLocal(ctx.clock.now()));
    paint();
  });

  function shiftWeek(delta: number): void {
    state.weekStart = addWeeks(state.weekStart, delta);
    paint();
  }

  /** 生成或打开周回顾：用当前显示的 `state.weekStart`，先归一到周一。 */
  async function openReview(): Promise<void> {
    try {
      const outcome = await openWeeklyReviewNote(
        ctx.plugin,
        startOfIsoWeek(state.weekStart),
        state.today,
      );
      toast(reviewOutcomeMessage('week', outcome));
    } catch (error) {
      toast(reviewFailureMessage('week', error));
    }
  }

  // ---- 数据加载 ----

  let lastRenderSignature: string | null = null;

  function renderSignature(): string | null {
    const summaries = [...state.summaries.entries()].sort(([a], [b]) => a.localeCompare(b));
    return buildRenderSignature(repository, [
      state.weekStart,
      todayLocal(ctx.clock.now()),
      language,
      repository?.getRootFolder?.() ?? ctx.plugin.settings.rootFolder ?? 'Tend',
      contentFingerprint(state.projects),
      contentFingerprint(summaries),
    ]);
  }

  const refresh = async (): Promise<void> => {
    if (!repository || typeof repository.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    try {
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      if (typeof repository.readVaultFile === 'function') {
        try {
          const store = createDailySummaryStore(repository, summaryRootFolder());
          const loaded = await store.readAll();
          if (state.disposed) return;
          state.summaries = loaded;
        } catch {
          // 读取每日小结失败不阻断周任务看板；下次保存时会重新读写。
        }
      }
      const signature = renderSignature();
      if (signature === null || signature !== lastRenderSignature) {
        paint();
        if (signature !== null) lastRenderSignature = signature;
      }
    } catch (error) {
      if (!state.disposed) toast(t('week.loadFailed', { error: (error as Error).message }));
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

  const projectOf = (slug: string | undefined): Project | undefined =>
    slug ? resolveProject(state.projects, slug) : undefined;

  function paint(): void {
    if (state.disposed) return;
    quickActions.reset();
    const today = todayLocal(ctx.clock.now());
    state.today = today;
    const data = buildWeek(state.tasks, state.weekStart, today);
    // 外部把周切到了别的日期（时钟跨天 / 仓库刷新）时保持当前周不变，
    // 但周起点由 state 决定，这里只把「今天」重新算一遍。
    ctx.setReviewAnchor?.('week', data.start);
    headingRange.textContent = formatWeekHeading(data);
    heading.setAttribute(
      'aria-label',
      t('week.headingAria', {
        heading: formatWeekHeading(data),
        count: formatWeekCount(data.total),
      }),
    );
    // 落列口径不再单独占一行说明，收成标题的 title 提示。
    heading.setAttribute('title', t('week.ruleHint'));
    meta.textContent = formatWeekCount(data.total);
    root.setAttribute('data-tend-week-start', data.start);
    const loop = buildWeekLoop(state.tasks, state.weekStart, today);
    paintLoopSummary(loop, data);
    paintBoard(data, loop);
  }

  function summaryRootFolder(): string {
    return repository?.getRootFolder?.() ?? ctx.plugin.settings.rootFolder ?? 'Tend';
  }

  function paintLoopSummary(loop: WeekLoop, data: WeekBoard): void {
    loopSummary.textContent = '';
    const plan = formatLoopHours(loop.totals.planMinutes);
    const actual = formatLoopHours(loop.totals.actualMinutes);
    const diff = formatLoopDiff(loop.totals.diffMinutes);
    const rate = loop.totals.completionPercent;
    loopSummary.setAttribute('data-tend-week-plan', String(loop.totals.planMinutes));
    loopSummary.setAttribute('data-tend-week-actual', String(loop.totals.actualMinutes));
    loopSummary.setAttribute('data-tend-week-rate', String(rate));
    const diffTone =
      loop.totals.diffMinutes < 0 ? 'behind' : loop.totals.diffMinutes > 0 ? 'over' : 'on';
    loopSummary.setAttribute('data-tend-week-diff-tone', diffTone);

    const top = createDivIn(doc);
    top.className = 'tend-week-loop-head';
    const title = createElIn(doc, 'h3');
    title.className = 'tend-week-loop-title';
    title.textContent = t('week.loop.title');
    const range = createSpanIn(doc);
    range.className = 'tend-week-loop-range';
    range.textContent = formatWeekHeading(data);
    const legend = createDivIn(doc);
    legend.className = 'tend-week-loop-legend';
    const legendPlan = createSpanIn(doc);
    legendPlan.className = 'tend-week-loop-legend-item';
    const planDot = createSpanIn(doc);
    planDot.className = 'tend-week-loop-dot plan';
    legendPlan.append(planDot, t('week.loop.legendPlan'));
    const legendActual = createSpanIn(doc);
    legendActual.className = 'tend-week-loop-legend-item';
    const actualDot = createSpanIn(doc);
    actualDot.className = 'tend-week-loop-dot actual';
    legendActual.append(actualDot, t('week.loop.legendActual'));
    legend.append(legendPlan, legendActual);
    top.append(title, range, legend);

    const metrics = createDivIn(doc);
    metrics.className = 'tend-week-loop-metrics';
    const metric = (label: string, value: string, attr: string, sub: string, tone?: string): HTMLElement => {
      const box = createDivIn(doc);
      box.className = 'tend-week-loop-metric';
      const labelEl = createSpanIn(doc);
      labelEl.className = 'tend-week-loop-k';
      labelEl.textContent = label;
      const valueEl = createElIn(doc, 'b');
      valueEl.className = `tend-week-loop-v${tone ? ` is-${tone}` : ''}`;
      valueEl.setAttribute(`data-tend-week-${attr}`, '');
      valueEl.textContent = value;
      const subEl = createSpanIn(doc);
      subEl.className = 'tend-week-loop-s';
      subEl.textContent = sub;
      box.append(labelEl, valueEl, subEl);
      return box;
    };
    const diffSub =
      loop.totals.diffMinutes < 0
        ? t('week.loop.diffBehind', { diff: formatLoopHours(Math.abs(loop.totals.diffMinutes)) })
        : loop.totals.diffMinutes > 0
          ? t('week.loop.diffOver', { diff: formatLoopHours(loop.totals.diffMinutes) })
          : t('week.loop.diffEven');
    metrics.append(
      metric(
        t('week.loop.plan'),
        plan,
        'plan',
        t('week.loop.planSub', { count: loop.totals.totalCount }),
      ),
      metric(t('week.loop.actual'), actual, 'actual', t('week.loop.actualSub', {
        done: loop.totals.completedCount,
        total: loop.totals.totalCount,
      })),
      metric(t('week.loop.diff'), diff, 'diff', diffSub, diffTone),
    );

    const rateBox = createDivIn(doc);
    rateBox.className = 'tend-week-loop-rate';
    const rateTop = createDivIn(doc);
    rateTop.className = 'tend-week-loop-rate-top';
    const rateLabel = createSpanIn(doc);
    rateLabel.textContent = t('week.loop.rate');
    const rateValue = createElIn(doc, 'b');
    rateValue.setAttribute('data-tend-week-rate-percent', '');
    rateValue.textContent = `${rate}%`;
    rateTop.append(rateLabel, rateValue);
    const bar = createDivIn(doc);
    bar.className = 'tend-week-loop-bar';
    const barPlan = createSpanIn(doc);
    barPlan.className = 'tend-week-loop-bar-plan';
    const barActual = createSpanIn(doc);
    barActual.className = 'tend-week-loop-bar-actual';
    applyCssProps(barActual, {
      '--tend-week-rate-width': `${Math.max(0, Math.min(100, rate))}%`,
    });
    bar.append(barPlan, barActual);
    const cap = createDivIn(doc);
    cap.className = 'tend-week-loop-cap';
    const capLeft = createSpanIn(doc);
    capLeft.textContent = t('week.loop.capActual', { actual });
    const capRight = createSpanIn(doc);
    capRight.textContent = t('week.loop.capPlan', { plan });
    cap.append(capLeft, capRight);
    rateBox.append(rateTop, bar, cap);
    metrics.appendChild(rateBox);

    const summary = createDivIn(doc);
    summary.className = 'tend-week-loop-summary';
    summary.setAttribute('data-tend-week-summary', '');
    summary.textContent = t('week.loop.summary', { plan, actual, rate });

    loopSummary.append(top, metrics, summary);
  }

  function paintBoard(data: WeekBoard, loop: WeekLoop): void {
    board.textContent = '';
    let maxDayMinutes = 1;
    for (const day of loop.days) {
      maxDayMinutes = Math.max(maxDayMinutes, day.planMinutes, day.actualMinutes);
    }
    const dayByDate = new Map(loop.days.map((day) => [day.date, day]));
    for (const column of data.columns) {
      const day = dayByDate.get(column.date);
      if (day) board.appendChild(buildColumn(column, day, maxDayMinutes));
    }
  }

  function buildColumn(column: WeekColumn, loopDay: WeekLoopDay, maxDayMinutes: number): HTMLElement {
    const el = createElIn(doc, 'section');
    el.className = 'tend-week-col';
    el.setAttribute('data-tend-week-col', column.date);
    el.setAttribute('role', 'listitem');
    if (column.isToday) el.classList.add('tend-week-col-today');
    el.setAttribute(
      'aria-label',
      t('week.columnAria', {
        weekday: column.weekday,
        date: column.shortDate,
        count: column.entries.length,
      }),
    );

    const headEl = createElIn(doc, 'header');
    headEl.className = 'tend-week-colhead';
    // 原型列头是「周X + 日号」，今日列只靠暖底高亮，不插「今天」。
    const day = createElIn(doc, 'b');
    day.className = 'tend-week-colweekday';
    day.textContent = `${column.weekday} ${column.day}`;
    const count = createSpanIn(doc);
    count.className = 'tend-week-colcount';
    count.textContent = String(column.entries.length);
    count.setAttribute('data-tend-week-count', column.date);
    headEl.append(day, count);

    // 每日「计划 vs 实际」双条对比条：上方计划、下方实际；悬停显示精确小时数与状态。
    const planActual = createDivIn(doc);
    planActual.className = 'tend-week-planactual';
    planActual.setAttribute('data-tend-week-planactual', column.date);
    planActual.setAttribute('data-tend-week-status', loopDay.status);
    const statusLabel = t(`week.loop.status.${loopDay.status}` as const);
    const tip = t('week.loop.dayTitle', {
      plan: formatLoopHours(loopDay.planMinutes),
      actual: formatLoopHours(loopDay.actualMinutes),
      status: statusLabel,
    });
    planActual.setAttribute('title', tip);
    planActual.setAttribute('aria-label', tip);
    const planRow = createDivIn(doc);
    planRow.className = 'tend-week-pa-row tend-week-pa-plan';
    const planFill = createSpanIn(doc);
    planFill.className = 'tend-week-pa-fill';
    applyCssProps(planFill, {
      '--tend-week-bar': `${loopBarPercent(loopDay.planMinutes, maxDayMinutes)}%`,
    });
    planRow.appendChild(planFill);
    const actualRow = createDivIn(doc);
    actualRow.className = `tend-week-pa-row tend-week-pa-actual is-${loopDay.status}`;
    const actualFill = createSpanIn(doc);
    actualFill.className = 'tend-week-pa-fill';
    applyCssProps(actualFill, {
      '--tend-week-bar': `${loopBarPercent(loopDay.actualMinutes, maxDayMinutes)}%`,
    });
    actualRow.appendChild(actualFill);
    const paMeta = createDivIn(doc);
    paMeta.className = 'tend-week-pa-meta';
    const paHours = createSpanIn(doc);
    paHours.textContent = `${formatLoopHours(loopDay.planMinutes)} / ${formatLoopHours(loopDay.actualMinutes)}`;
    const paState = createSpanIn(doc);
    paState.className = `tend-week-pa-state is-${loopDay.status}`;
    paState.textContent = statusLabel;
    paMeta.append(paHours, paState);
    planActual.append(planRow, actualRow, paMeta);

    const list = createDivIn(doc);
    list.className = 'tend-week-list';
    list.setAttribute('data-tend-week-list', column.date);
    list.setAttribute('role', 'list');

    for (const entry of column.entries) {
      list.appendChild(buildCard(entry, column));
    }

    // 空列留白：原型空列什么都不写（保留 footer 的 ＋）。
    if (!column.entries.length) {
      const empty = createElIn(doc, 'p');
      empty.className = 'tend-week-colempty';
      empty.setAttribute('aria-hidden', 'true');
      list.appendChild(empty);
    }

    const foot = createDivIn(doc);
    foot.className = 'tend-week-foot';
    const noteWrap = createDivIn(doc);
    noteWrap.className = 'tend-week-notewrap';
    const noteLabel = createSpanIn(doc);
    noteLabel.className = 'tend-week-notelabel';
    noteLabel.textContent = t('week.note.label');
    const note = createDivIn(doc);
    note.className = 'tend-week-note';
    note.setAttribute('contenteditable', 'true');
    note.setAttribute('spellcheck', 'false');
    note.setAttribute('role', 'textbox');
    note.setAttribute('data-tend-week-note', column.date);
    note.setAttribute(
      'aria-label',
      t('week.note.aria', { weekday: column.weekday, date: column.shortDate }),
    );
    note.setAttribute('data-placeholder', t('week.note.placeholder'));
    let originalNote = state.summaries.get(column.date) ?? '';
    note.textContent = originalNote;
    const commitNote = (): void => {
      const next = (note.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (next === originalNote) return;
      const previous = originalNote;
      originalNote = next;
      void saveSummary(column.date, next, note, previous).then((ok) => {
        if (!ok) originalNote = previous;
      });
    };
    note.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitNote();
        note.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        note.textContent = originalNote;
        note.blur();
      }
    });
    note.addEventListener('blur', () => {
      commitNote();
    });
    noteWrap.append(noteLabel, note);
    foot.appendChild(noteWrap);

    el.append(headEl, planActual, list, foot);

    // ---- F-50 拖拽改期（支持跨周） ----
    el.addEventListener('dragover', (event) => {
      if (!state.draggingId) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      el.classList.add('tend-week-drop');
    });
    el.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget as Node | null;
      if (related && el.contains(related)) return;
      el.classList.remove('tend-week-drop');
    });
    el.addEventListener('drop', (event) => {
      event.preventDefault();
      el.classList.remove('tend-week-drop');
      let id = state.draggingId;
      try {
        id = event.dataTransfer?.getData('text/plain') || id;
      } catch {
        // dataTransfer 不可用时退回内部拖拽状态
      }
      state.draggingId = null;
      if (id) void moveTask(id, column.date);
    });

    return el;
  }

  /**
   * 事件块：对照原型的左色条卡片 —— 只有标题 +「本周 / 今天」小字。
   * 交互（勾选、拖拽改期）保留；勾选框做成 hover / 键盘聚焦时才显形的叠层，
   * 不把卡片撑成带方框的任务行。象限 / 项目 / 估时 / 截止不再铺成 token，
   * 只留在 title 提示里（信息没丢，版面回到原型）。
   */
  function buildCard(entry: WeekEntry, column: WeekColumn): HTMLElement {
    const task = entry.task;
    const card = createElIn(doc, 'article');
    card.className = 'tend-week-card';
    card.setAttribute('data-tend-week-task', task.id);
    card.setAttribute('data-tend-week-source', entry.source);
    card.setAttribute('role', 'listitem');
    card.setAttribute('draggable', 'true');
    card.tabIndex = 0;
    if (task.status === 'done') card.classList.add('tend-week-card-done');
    if (task.quadrant) card.classList.add(`tend-week-card-${task.quadrant.toLowerCase()}`);

    const top = createDivIn(doc);
    top.className = 'tend-week-cardtop';

    const title = createDivIn(doc);
    title.className = 'tend-week-cardtitle';
    title.textContent = task.title || t('week.untitled');

    const checkbox = createElIn(doc, 'button');
    checkbox.type = 'button';
    checkbox.className = 'tend-week-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('week.checkbox.uncheck', { title: task.title })
        : t('week.checkbox.check', { title: task.title }),
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(task);
    });

    top.append(checkbox, title);

    // 原型事件块第二行：本周 / 今天。
    const when = createDivIn(doc);
    when.className = 'tend-week-cardwhen';
    when.textContent = column.isToday ? t('common.today') : t('week.thisWeek');

    card.append(top, when);

    // 卡片上的 token 全部收进 title：象限、项目、估时、截止来源、改期提示。
    const hints: string[] = [];
    if (task.quadrant) hints.push(QUADRANT_LABEL[task.quadrant]);
    const project = projectOf(task.projectId);
    if (project || task.projectId) {
      hints.push(t('week.projectTitle', { name: project?.name ?? task.projectId ?? '' }));
    }
    if (task.estimatedMinutes && task.estimatedMinutes > 0) {
      hints.push(t('week.estimateTitle', { duration: formatDuration(task.estimatedMinutes) }));
    }
    if (entry.source === 'due') hints.push(t('week.dueSource'));
    card.setAttribute(
      'title',
      [task.title, ...hints, t('week.dragHint')]
        .filter(Boolean)
        .join(t('week.titleSeparator')),
    );

    card.addEventListener('dragstart', (event) => {
      state.draggingId = task.id;
        card.classList.add('tend-week-card-dragging');
      try {
        event.dataTransfer?.setData('text/plain', task.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      } catch {
        // jsdom / 老浏览器没有 dataTransfer
      }
    });
    card.addEventListener('dragend', () => {
      state.draggingId = null;
      card.classList.remove('tend-week-card-dragging');
      for (const el of board.querySelectorAll('.tend-week-drop')) {
        el.classList.remove('tend-week-drop');
      }
    });
    card.addEventListener('click', () => {
      if (state.draggingId) return;
      void toggleTask(task);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void toggleTask(task);
      }
    });
    quickActions.attach(card, task);

    return card;
  }

  // ---- 每日小结：Enter 保存、Esc 取消、失焦保存并写回 Markdown ----

  async function saveSummary(
    date: string,
    summary: string,
    noteEl: HTMLElement,
    previous: string,
  ): Promise<boolean> {
    if (!repository) return false;
    try {
      const store = createDailySummaryStore(repository, summaryRootFolder());
      await store.write(date, summary);
      state.summaries.set(date, summary);
      toast(t('week.note.saved', { date }));
      return true;
    } catch (error) {
      noteEl.textContent = previous;
      toast(t('week.note.saveFailed', { error: (error as Error).message }));
      return false;
    }
  }

  // ---- F-50 拖拽改期 ----

  async function moveTask(id: string, targetDate: string): Promise<void> {
    if (!repository) return;
    const task = state.tasks.find((item) => item.id === id);
    if (!task) {
      toast(t('week.moveStale'));
      await refresh();
      return;
    }
    if (task.scheduledDate === targetDate) return;
    try {
      await repository.updateTask(id, { scheduledDate: targetDate }, task.raw);
      toast(t('week.moved', { date: targetDate }));
      await refresh();
    } catch (error) {
      toast(t('week.moveFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 勾选（顺手可用，不改变落列口径） ----

  async function toggleTask(task: Task): Promise<void> {
    if (!repository) return;
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? t('week.toast.done') : t('week.toast.reopened'));
      await refresh();
    } catch (error) {
      toast(
        next === 'done'
          ? t('week.toast.completeFailed', { error: (error as Error).message })
          : t('week.toast.restoreFailed', { error: (error as Error).message }),
      );
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  const unsubscribe = subscribeRepositoryRefresh(repository, refresh, undefined, ctx.suspension);

  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    // 只在跨天时重画：每秒重建看板会打断列底快速输入的焦点。
    if (todayLocal(ctx.clock.now()) !== state.today) paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeClock();
    quickActions.destroy();
    root.remove();
  });

  const tasksSnapshot = peekTasks(repository);
  const projectsSnapshot = peekProjects(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  paint();
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};
