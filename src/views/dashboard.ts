/**
 * Dashboard · 重新设计后的首页概览（0.7）＋ 今日便签时间线。
 *
 * 上方：问候 / 本月·本年完成度 / 今天先做 / 今天要处理六项统计。
 * 中部：四象限分区 / 今日清单 / 需要关注 / 今日便签时间线。
 * 底部：近 14 日完成量 / 按项目完成 / 接下来 7 天。
 *
 * 所有任务、便签、项目都走 `TendRepository` 真实数据，订阅 onChange 刷新；
 * 保留 0.6.13 的便签新建 / 编辑 / 删除 / 拖拽与 24 小时时间线能力。
 */
import {
  applyCssProps,
  setIcon,
  setIconText,
  createDivIn,
  createElIn,
  createSpanIn,
} from '../ui/dom';
import { language, t } from '../i18n';
import type { ViewRenderer } from './types';
import { mountTodayFocusCard } from '../ui/todayFocusCard';
import { createTaskQuickActionsController } from '../ui/taskQuickActions';
import { createLoadingState, peekNotes, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { buildRenderSignature, contentFingerprint } from './renderSignature';
import type { ModalHandle } from '../ui/modal';
import type { TodoListId } from '../model/smartList';
import type { Note, NoteSummary, Project, Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import {
  DAY_HEIGHT,
  NOTE_COLORS,
  clampNoteDuration,
  completionSummary,
  formatChineseDate,
  formatMonthDay,
  formatNoteMeta,
  formatShortDate,
  greetingText,
  hourLabels,
  minutesToPercent,
  minutesToTime,
  normalizeNoteColor,
  noteLayout,
  noteTitle,
  notesForDate,
  nowLabel,
  nowLinePercent,
  pointToMinutes,
  snapMinutes,
  timeToMinutes,
  todayOf,
} from '../model/home';
import {
  buildDailyHeatmap,
  buildDashboard,
  computeHeatmapWeeks,
  daysBetween,
  shortMonthDay,
  weekdayFullKey,
  weekdayShortKey,
  type AttentionItem,
  type DailyHeatmapData,
  type DailyHeatmapDay,
  type DashboardData,
  type DashboardReason,
  type DashboardStatKey,
  type DayCompletion,
  type FocusItem,
  type ProjectCompletion,
  type UpcomingDay,
} from '../model/dashboard';
import { addDays, parseDate } from '../storage/date';
import {
  requestCalendarJump,
  requestHomeNoteJump,
  requestProjectJump,
  requestTableJump,
  requestTodoJump,
} from '../model/jumpIntent';
import {
  materializeNote as materializeNoteSummary,
  toNoteSummary,
} from './dashboard/noteSummary';
import {
  createDashboardTooltip,
  type DashTipSource,
  type DashTipSpec,
} from './dashboard/tips';

const PENCIL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h4.2L19 9.2a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8V20z"/>' +
  '<path d="M13.6 6.6l3.8 3.8"/></svg>';

const TRASH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4.6 7.2h14.8"/><path d="M9.4 7.2V5.4a1.4 1.4 0 0 1 1.4-1.4h2.4a1.4 1.4 0 0 1 1.4 1.4v1.8"/>' +
  '<path d="M6.8 7.2l.8 11.2a1.6 1.6 0 0 0 1.6 1.5h5.6a1.6 1.6 0 0 0 1.6-1.5l.8-11.2"/>' +
  '<path d="M10.4 10.6v5.6M13.6 10.6v5.6"/></svg>';



const MONTH_KEYS = [
  'date.month.jan',
  'date.month.feb',
  'date.month.mar',
  'date.month.apr',
  'date.month.may',
  'date.month.jun',
  'date.month.jul',
  'date.month.aug',
  'date.month.sep',
  'date.month.oct',
  'date.month.nov',
  'date.month.dec',
] as const;

/** 渲染首页。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    notes: [] as Note[],
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 正在拖拽的便签 id，防止 onChange 重绘把拖拽节点换掉。 */
    dragging: false,
    disposed: false,
    /** 首次加载完成后滚动到当前时间。 */
    scrolled: false,
    /** 当前渲染的日期，跨天时用来触发重绘。 */
    lastDate: todayOf(ctx.clock.now()),
  };

  let refreshToken = 0;
  let lastRenderSignature: string | null = null;
  /** 便签元数据缓存 + 已按需水合的正文。 */
  let noteSummaries: NoteSummary[] = [];
  const noteCacheById = new Map<string, Note>();
  /** Dashboard 各列表首屏上限（B6）：默认 30，点「加载更多」再 +30。 */
  const DASH_LIST_PAGE = 30;
  const listLimits = new Map<string, number>();
  const listLimit = (key: string): number => listLimits.get(key) ?? DASH_LIST_PAGE;
  const expandListLimit = (key: string): number => {
    const next = listLimit(key) + DASH_LIST_PAGE;
    listLimits.set(key, next);
    return next;
  };

  function materializeNote(summary: NoteSummary): Note {
    return materializeNoteSummary(summary, noteCacheById);
  }

  function rebuildStateNotes(): void {
    state.notes = noteSummaries.map(materializeNote);
  }

  function captureTaskVersion(): number | undefined {
    try {
      const version = ctx.plugin.repository?.snapshotVersion;
      return typeof version === 'number' && Number.isFinite(version) ? version : undefined;
    } catch {
      return undefined;
    }
  }

  function captureTaskSnapshot(): { version?: number; tasks?: readonly Task[] } {
    const repository = ctx.plugin.repository;
    try {
      if (typeof repository?.getTaskSnapshot === 'function') {
        const snapshot = repository.getTaskSnapshot();
        if (snapshot) {
          return {
            version:
              typeof snapshot.version === 'number' && Number.isFinite(snapshot.version)
                ? snapshot.version
                : undefined,
            tasks: snapshot.tasks,
          };
        }
      }
    } catch {
      // 回退到读取 snapshotVersion / listTasks
    }
    return { version: captureTaskVersion() };
  }
  let latestData: DashboardData | null = null;
  let latestSummary = completionSummary([], ctx.clock.now());
  let latestHeatmap: DailyHeatmapData | null = null;
  let pinnedHeatmapDate: string | null = null;
  let heatmapWeeks = computeHeatmapWeeks(0);
  let heatmapPlotEl: HTMLElement | null = null;
  let heatmapMonthRowEl: HTMLElement | null = null;
  let heatmapGridEl: HTMLElement | null = null;

  const root = createDivIn(doc);
  root.className = 'tend-home home';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);
  const focusSlot = createDivIn(doc);
  focusSlot.className = 'tend-today-focus-slot';
  root.appendChild(focusSlot);
  const quickActions = createTaskQuickActionsController({
    doc,
    repository: ctx.plugin.repository,
    projects: () => state.projects,
    today: () => todayOf(ctx.clock.now()),
    focusTimer: ctx.focusTimer,
    toast: (message) => ctx.toast.show(message),
    onChanged: () => {
      void refresh();
    },
  });
  const focusCard = mountTodayFocusCard({
    container: focusSlot,
    doc,
    tasks: state.tasks,
    projects: state.projects,
    today: todayOf(ctx.clock.now()),
    onToggle: (task) => toggleHomeTask(task),
    onBeforeRender: (container) => quickActions.pruneWithin(container),
    onRowMount: (row, task) => quickActions.attach(row, task),
  });

  // ---- 自绘悬停浮层：跟随皮肤变量，固定在当前项旁边，不挡正在看的项 ----
  const tipCtrl = createDashboardTooltip({
    doc,
    root,
    onBeforeShow: () => {
      if (pinnedHeatmapDate) setHeatmapPinned(null);
    },
  });
  const field = (label: string, value: string): string =>
    t('home.dash.tip.field', { label, value });
  const taskTitle = (task: Task): string => task.title || t('todo.untitled');
  const quadrantTitle = (quadrant: Quadrant): string => {
    const key = `todo.quadrant.${quadrant.toLowerCase() as 'q1' | 'q2' | 'q3' | 'q4'}.title` as const;
    return `${quadrant} · ${t(key)}`;
  };

  function setHeatmapPinned(date: string | null): void {
    pinnedHeatmapDate = date;
    if (!heatmapGridEl) return;
    for (const cell of heatmapGridEl.querySelectorAll<HTMLElement>(
      '.tend-dash-hm-cell[data-date]',
    )) {
      const selected = cell.getAttribute('data-date') === date;
      cell.classList.toggle('is-selected', selected);
      cell.setAttribute('aria-pressed', selected ? 'true' : 'false');
    }
  }

  function hideTip(): void {
    tipCtrl.hide();
    if (pinnedHeatmapDate) setHeatmapPinned(null);
  }

  function attachTip(target: HTMLElement, source: DashTipSource): void {
    tipCtrl.attach(target, source);
  }

  function bindDblclick(target: HTMLElement, handler: () => void): void {
    target.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      event.preventDefault();
      handler();
    });
  }

  function listFields(tasks: readonly Task[]): Pick<DashTipSpec, 'list' | 'more' | 'empty'> {
    if (tasks.length === 0) return { empty: t('home.dash.tip.empty') };
    return {
      list: tasks.slice(0, 5).map(taskTitle),
      ...(tasks.length > 5
        ? { more: t('home.dash.tip.more', { count: tasks.length - 5 }) }
        : {}),
    };
  }

  function progressTip(label: string, pair: { done: number; total: number }): DashTipSpec {
    const percent = pair.total > 0 ? Math.round((pair.done / pair.total) * 100) : 0;
    return {
      title: label,
      meta: [
        t('home.dash.tip.progress', {
          done: pair.done,
          total: pair.total,
          percent,
        }),
        t('home.dash.tip.monthFormula'),
      ],
    };
  }

  function quadrantTip(quadrant: Quadrant): DashTipSpec {
    const bucket = latestData?.quadrants.find((item) => item.quadrant === quadrant);
    const tasks = bucket?.tasks ?? [];
    const openCount = bucket?.openCount ?? 0;
    return {
      title: quadrantTitle(quadrant),
      meta: [t('home.dash.tip.open', { count: openCount })],
      ...listFields(tasks),
    };
  }

  function deriveTaskReason(
    task: Task,
    today: string,
  ): { reason: DashboardReason; overdueDays?: number } | null {
    const due = task.dueDate && parseDate(task.dueDate) ? task.dueDate : undefined;
    const scheduled =
      task.scheduledDate && parseDate(task.scheduledDate) ? task.scheduledDate : undefined;
    if (task.status !== 'done') {
      if (due && due < today) {
        return { reason: 'overdue', overdueDays: daysBetween(due, today) };
      }
      if (due === today) return { reason: 'due-today' };
      if (scheduled === today) return { reason: 'planned-today' };
      if (task.filePath === inboxPath()) return { reason: 'inbox' };
    }
    return null;
  }

  function taskTip(
    task: Task,
    reason?: DashboardReason,
    overdueDays?: number,
  ): DashTipSpec {
    const meta: string[] = [];
    if (task.quadrant) {
      meta.push(field(t('home.dash.tip.quadrant'), quadrantTitle(task.quadrant)));
    }
    const project = projectName(task.projectId);
    if (project) meta.push(field(t('home.dash.tip.project'), project));
    if (task.scheduledDate && parseDate(task.scheduledDate)) {
      meta.push(field(t('home.dash.tip.scheduled'), task.scheduledDate));
    }
    if (task.dueDate && parseDate(task.dueDate)) {
      meta.push(field(t('home.dash.tip.due'), task.dueDate));
    }
    const effective =
      reason !== undefined
        ? { reason, overdueDays }
        : deriveTaskReason(task, latestData?.today ?? todayOf(ctx.clock.now()));
    if (effective) {
      meta.push(
        field(t('home.dash.tip.reason'), reasonLabel(effective.reason, effective.overdueDays)),
      );
    }
    return { title: taskTitle(task), meta };
  }

  function dayTip(day: DayCompletion): DashTipSpec {
    return {
      title: `${shortMonthDay(day.date)} · ${day.date}`,
      meta: [t('home.dash.tip.completedCount', { count: day.count })],
      ...listFields(day.tasks),
    };
  }

  function projectTip(row: ProjectCompletion): DashTipSpec {
    return {
      title: row.name,
      meta: [t('home.dash.tip.projectCount', { count: row.count })],
      ...listFields(row.tasks),
    };
  }

  function upcomingTip(day: UpcomingDay): DashTipSpec {
    return {
      title: day.date,
      meta: [
        field(t('home.dash.tip.weekday'), t(weekdayFullKey(day.weekday))),
        field(t('home.dash.tip.count'), String(day.count)),
      ],
      ...listFields(day.tasks),
    };
  }

  function noteTip(note: Note): DashTipSpec {
    return { title: note.startTime, body: note.content };
  }

  function focusPanelTip(): DashTipSpec {
    const items = latestData?.todayFocus ?? [];
    return {
      title: t('home.dash.todayFocus'),
      ...(items.length > 0
        ? { meta: [field(t('home.dash.tip.count'), String(items.length))] }
        : {}),
      ...listFields(items.map((item) => item.task)),
    };
  }

  function openTodoListIntent(list: TodoListId): void {
    hideTip();
    requestTodoJump({ list });
    ctx.navigate('todo');
  }

  function openTodoQuadrantIntent(quadrant: Quadrant): void {
    hideTip();
    requestTodoJump({ list: 'quadrants', quadrant });
    ctx.navigate('todo');
  }

  function openTaskIntent(taskId: string): void {
    hideTip();
    requestTableJump({ taskId });
    ctx.navigate('table');
  }

  function openDoneTableIntent(): void {
    hideTip();
    requestTableJump({ filter: 'done' });
    ctx.navigate('table');
  }

  function openCalendarIntent(date: string): void {
    hideTip();
    requestCalendarJump(date);
    ctx.navigate('calendar');
  }

  function openProjectIntent(projectId: string): void {
    hideTip();
    requestProjectJump(projectId);
    ctx.navigate('project');
  }

  function openNoteIntent(note: Note): void {
    hideTip();
    requestHomeNoteJump(note.id);
    ctx.navigate('home');
  }

  // ---- Hero：问候 + 完成度 + 今天先做 ----
  const hero = createDivIn(doc);
  hero.className = 'home-hero';

  const hello = createElIn(doc, 'section');
  hello.className = 'home-hello tend-greet';
  hello.setAttribute('aria-label', t('home.aria.greeting'));

  const greetDate = createDivIn(doc);
  greetDate.className = 'home-kicker tend-greet-date';

  const greetRow = createDivIn(doc);
  greetRow.className = 'home-hi tend-greet-hi';
  const greetText = createSpanIn(doc);
  greetText.className = 'tend-greet-text';
  greetRow.append(greetText);

  const motto = createElIn(doc, 'p');
  motto.className = 'home-motto tend-greet-motto';

  // ---- 每日投入热力图：嵌在问候卡内，格言下方、完成度上方 ----
  function heatmapTip(day: DailyHeatmapDay, pinned: boolean): DashTipSpec {
    const badges: string[] = [];
    if (day.isToday) badges.push(t('home.dash.hm.today'));
    if (pinned) badges.push(t('home.dash.hm.pinned'));
    const list = day.items.map((item) => {
      const title =
        item.title || (item.kind === 'task' ? t('todo.untitled') : t('note.unnamed'));
      return item.kind === 'note' ? `${title}${t('home.dash.hm.noteSuffix')}` : title;
    });
    return {
      title: `${day.date} · ${formatShortDate(day.date)}`,
      badges,
      meta: [
        t('home.dash.hm.counts', {
          done: day.completedCount,
          notes: day.noteCount,
        }),
      ],
      ...(list.length > 0
        ? {
            listHead: '',
            list,
            ...(day.totalItems > 3
              ? { more: t('home.dash.hm.more', { count: day.totalItems - 3 }) }
              : {}),
          }
        : { empty: t('home.dash.hm.empty') }),
    };
  }

  function showHeatmapTip(cell: HTMLElement, date: string, pinned: boolean): void {
    const day = latestHeatmap?.days.find((item) => item.date === date);
    if (!day || day.isFuture) return;
    tipCtrl.show(cell, heatmapTip(day, pinned), { pinned });
    tipCtrl.element.setAttribute('data-tend-tooltip-for', date);
  }

  function restoreHeatmapTip(): void {
    if (!pinnedHeatmapDate) {
      hideTip();
      return;
    }
    const cell = heatmapGridEl?.querySelector<HTMLElement>(
      `.tend-dash-hm-cell[data-date="${pinnedHeatmapDate}"]`,
    );
    if (cell) showHeatmapTip(cell, pinnedHeatmapDate, true);
    else {
      setHeatmapPinned(null);
      hideTip();
    }
  }

  function bindHeatmapCell(cell: HTMLElement, day: DailyHeatmapDay): void {
    const show = (): void => showHeatmapTip(cell, day.date, pinnedHeatmapDate === day.date);
    const restore = (): void => restoreHeatmapTip();
    cell.addEventListener('mouseenter', show);
    cell.addEventListener('mouseover', show);
    cell.addEventListener('mouseleave', restore);
    cell.addEventListener('mouseout', (event) => {
      const related = event.relatedTarget as Node | null;
      if (related && cell.contains(related)) return;
      restore();
    });
    cell.addEventListener('focus', show);
    cell.addEventListener('focusin', show);
    cell.addEventListener('blur', restore);
    cell.addEventListener('focusout', restore);
    cell.addEventListener('click', (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (pinnedHeatmapDate === day.date) {
        setHeatmapPinned(null);
        hideTip();
        return;
      }
      setHeatmapPinned(day.date);
      showHeatmapTip(cell, day.date, true);
    });
  }

  const heatmapEmbed = createDivIn(doc);
  heatmapEmbed.className = 'tend-dash-hm';
  heatmapEmbed.setAttribute('aria-label', t('home.dash.hm.title'));

  const heatmapHead = createDivIn(doc);
  heatmapHead.className = 'tend-dash-hm-head';
  const heatmapTitle = createElIn(doc, 'h3');
  heatmapTitle.className = 'tend-dash-hm-title';
  heatmapTitle.textContent = t('home.dash.hm.title');
  const heatmapLegend = createDivIn(doc);
  heatmapLegend.className = 'tend-dash-hm-legend';
  heatmapLegend.setAttribute('aria-label', t('home.dash.hm.legendAria'));
  const legendLess = createSpanIn(doc);
  legendLess.textContent = t('home.dash.hm.legendLess');
  heatmapLegend.appendChild(legendLess);
  for (let level = 0; level <= 4; level++) {
    const swatch = createElIn(doc, 'i');
    swatch.className = `tend-dash-hm-lv${level}`;
    heatmapLegend.appendChild(swatch);
  }
  const legendMore = createSpanIn(doc);
  legendMore.textContent = t('home.dash.hm.legendMore');
  heatmapLegend.appendChild(legendMore);
  heatmapHead.append(heatmapTitle, heatmapLegend);

  const heatmapPlot = createDivIn(doc);
  heatmapPlot.className = 'tend-dash-hm-plot';
  applyCssProps(heatmapPlot, { '--tend-hm-weeks': String(heatmapWeeks) });
  heatmapPlotEl = heatmapPlot;

  const heatmapMonths = createDivIn(doc);
  heatmapMonths.className = 'tend-dash-hm-months';
  const heatmapMonthGutter = createSpanIn(doc);
  const heatmapMonthRow = createDivIn(doc);
  heatmapMonthRow.className = 'tend-dash-hm-mrow';
  heatmapMonthRowEl = heatmapMonthRow;
  heatmapMonths.append(heatmapMonthGutter, heatmapMonthRow);

  const heatmapBody = createDivIn(doc);
  heatmapBody.className = 'tend-dash-hm-body';
  const heatmapWeekdays = createDivIn(doc);
  heatmapWeekdays.className = 'tend-dash-hm-wdays';
  heatmapWeekdays.setAttribute('aria-hidden', 'true');
  for (let row = 0; row < 7; row++) {
    const weekday = createSpanIn(doc);
    if (row === 1) weekday.textContent = t('date.weekday.tue.short');
    else if (row === 3) weekday.textContent = t('date.weekday.thu.short');
    else if (row === 5) weekday.textContent = t('date.weekday.sat.short');
    heatmapWeekdays.appendChild(weekday);
  }
  const heatmapGrid = createDivIn(doc);
  heatmapGrid.className = 'tend-dash-hm-grid';
  heatmapGrid.setAttribute('role', 'grid');
  heatmapGrid.setAttribute(
    'aria-label',
    t('home.dash.hm.gridAria', { weeks: heatmapWeeks }),
  );
  heatmapGridEl = heatmapGrid;
  heatmapBody.append(heatmapWeekdays, heatmapGrid);
  heatmapPlot.append(heatmapMonths, heatmapBody);
  heatmapEmbed.append(heatmapHead, heatmapPlot);

  const progress = createDivIn(doc);
  progress.className = 'home-progress';
  const monthLabel = t('home.dash.monthDone');
  const yearLabel = t('home.dash.yearDone');
  const monthBox = progressBox(doc, monthLabel, 'month');
  const yearBox = progressBox(doc, yearLabel, 'year');
  progress.append(monthBox.box, yearBox.box);
  attachTip(monthBox.box, () => progressTip(monthLabel, latestSummary.month));
  attachTip(yearBox.box, () => progressTip(yearLabel, latestSummary.year));
  bindDblclick(monthBox.box, () => openDoneTableIntent());
  bindDblclick(yearBox.box, () => openDoneTableIntent());

  const focusPanel = createDivIn(doc);
  focusPanel.className = 'home-focus';
  const focusKicker = createDivIn(doc);
  focusKicker.className = 'home-focus-k';
  focusKicker.textContent = t('home.dash.todayFocus');
  const focusList = createDivIn(doc);
  focusList.className = 'home-focus-list';
  focusPanel.append(focusKicker, focusList);
  attachTip(focusPanel, () => focusPanelTip());

  hello.append(greetDate, greetRow, motto, heatmapEmbed, progress, focusPanel);

  // ---- 今天要处理：六项统计 ----
  const side = createElIn(doc, 'section');
  side.className = 'home-side';
  const pulseTitle = createElIn(doc, 'h3');
  pulseTitle.textContent = t('home.dash.todayPulse');
  const pulse = createDivIn(doc);
  pulse.className = 'pulse';
  const statLabels: Record<DashboardStatKey, string> = {
    overdue: t('attention.tone.overdue'),
    dueToday: t('attention.tone.dueToday'),
    plannedToday: t('home.dash.plannedToday'),
    inbox: t('todo.list.inbox'),
    noDate: t('todo.list.nodate'),
    weekDone: t('home.dash.weekDone'),
  };
  const statHints: Record<DashboardStatKey, string> = {
    overdue: t('home.dash.overdueHint'),
    dueToday: t('home.dash.dueTodayHint'),
    plannedToday: t('home.dash.plannedTodayHint'),
    inbox: t('home.dash.inboxHint'),
    noDate: t('home.dash.noDateHint'),
    weekDone: t('home.dash.weekDoneHint'),
  };
  const statRefs = {
    overdue: statCard(doc, 'overdue', 'q1', statLabels.overdue, statHints.overdue),
    dueToday: statCard(doc, 'dueToday', 'q3', statLabels.dueToday, statHints.dueToday),
    plannedToday: statCard(doc, 'plannedToday', 'q2', statLabels.plannedToday, statHints.plannedToday),
    inbox: statCard(doc, 'inbox', 'q4', statLabels.inbox, statHints.inbox),
    noDate: statCard(doc, 'noDate', 'q4', statLabels.noDate, statHints.noDate),
    weekDone: statCard(doc, 'weekDone', 'q2', statLabels.weekDone, statHints.weekDone),
  };
  const statActions: Record<DashboardStatKey, () => void> = {
    overdue: () => openTodoListIntent('overdue'),
    dueToday: () => openTodoListIntent('today'),
    plannedToday: () => openTodoListIntent('today'),
    inbox: () => openTodoListIntent('inbox'),
    noDate: () => openTodoListIntent('nodate'),
    weekDone: () => openDoneTableIntent(),
  };
  for (const key of Object.keys(statRefs) as DashboardStatKey[]) {
    const card = statRefs[key];
    attachTip(card.box, () => {
      const tasks = latestData?.statTasks[key] ?? [];
      const count = latestData?.stats[key] ?? 0;
      return {
        title: statLabels[key],
        meta: [field(t('home.dash.tip.count'), String(count)), statHints[key]],
        ...listFields(tasks),
      };
    });
    bindDblclick(card.box, statActions[key]);
  }
  pulse.append(
    statRefs.overdue.box,
    statRefs.dueToday.box,
    statRefs.plannedToday.box,
    statRefs.inbox.box,
    statRefs.noDate.box,
    statRefs.weekDone.box,
  );
  side.append(pulseTitle, pulse);
  hero.append(hello, side);

  // ---- 四象限分区 ----
  const quads = createDivIn(doc);
  quads.className = 'quads';
  const quadRefs = new Map<
    Quadrant,
    { article: HTMLElement; count: HTMLElement; list: HTMLElement }
  >();
  for (const quadrant of QUADRANTS) {
    const qid = quadrant.toLowerCase() as 'q1' | 'q2' | 'q3' | 'q4';
    const article = createElIn(doc, 'article');
    article.className = `hq ${qid}`;
    article.setAttribute('data-tend-quadrant', quadrant);
    const top = createDivIn(doc);
    top.className = 'hq-top';
    const name = createDivIn(doc);
    name.className = 'hq-name';
    name.textContent = `${quadrant} · ${t(`todo.quadrant.${qid}.title`)}`;
    const act = createDivIn(doc);
    act.className = 'hq-act';
    act.textContent = t(`todo.quadrant.${qid}.hint`);
    top.append(name, act);
    const count = createDivIn(doc);
    count.className = 'hq-count';
    const countNum = createSpanIn(doc);
    countNum.className = 'hq-count-num';
    countNum.textContent = '0';
    const countLabel = createElIn(doc, 'small');
    countLabel.textContent = t('home.dash.open');
    count.append(countNum, countLabel);
    const list = createElIn(doc, 'ul');
    list.className = 'hq-list';
    article.append(top, count, list);
    attachTip(article, () => quadrantTip(quadrant));
    article.addEventListener('dblclick', (event) => {
      const node = event.target as Element | null;
      if (node && typeof node.closest === 'function' && node.closest('[data-tend-task]')) {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      openTodoQuadrantIntent(quadrant);
    });
    quads.appendChild(article);
    quadRefs.set(quadrant, { article, count: countNum, list });
  }

  // ---- 中部：今日清单 / 需要关注 / 今日便签 ----
  const mid = createDivIn(doc);
  mid.className = 'home-mid';

  const todayPanel = createElIn(doc, 'section');
  todayPanel.className = 'hpanel tend-dash-today';
  const todayHead = createElIn(doc, 'header');
  const todayTitle = createElIn(doc, 'h3');
  todayTitle.textContent = t('home.dash.todayList');
  const todayHint = createSpanIn(doc);
  todayHint.textContent = t('home.dash.todayListHint');
  todayHead.append(todayTitle, todayHint);
  const todayListEl = createDivIn(doc);
  todayListEl.className = 'todo';
  todayPanel.append(todayHead, todayListEl);

  const attentionPanel = createElIn(doc, 'section');
  attentionPanel.className = 'hpanel tend-dash-attention';
  const attentionHead = createElIn(doc, 'header');
  const attentionTitle = createElIn(doc, 'h3');
  attentionTitle.textContent = t('home.dash.attention');
  const attentionHint = createSpanIn(doc);
  attentionHint.textContent = t('home.dash.attentionHint');
  attentionHead.append(attentionTitle, attentionHint);
  const attentionListEl = createElIn(doc, 'ul');
  attentionListEl.className = 'att';
  attentionPanel.append(attentionHead, attentionListEl);

  const notesPanel = createElIn(doc, 'section');
  notesPanel.className = 'hpanel tend-dash-notes';
  const notesHead = createElIn(doc, 'header');
  const notesTitle = createElIn(doc, 'h3');
  notesTitle.textContent = t('home.dash.todayNotes');
  const notesHint = createSpanIn(doc);
  notesHint.textContent = t('home.dash.todayNotesHint');
  notesHead.append(notesTitle, notesHint);
  const notesListEl = createElIn(doc, 'ul');
  notesListEl.className = 'notes tend-notes-list';

  // ---- 右：24 小时便签时间线（保留拖拽 / 双击新建，默认折叠在今日便签下方） ----
  const timeline = createElIn(doc, 'section');
  timeline.className = 'tend-tl';
  timeline.setAttribute('aria-label', t('home.aria.timeline'));

  const tlHead = createElIn(doc, 'h2');
  tlHead.className = 'tend-tl-head';
  const tlHeadDot = createElIn(doc, 'i');
  const tlHeadLabel = createSpanIn(doc);
  tlHeadLabel.textContent = t('home.timeline');
  tlHead.append(tlHeadDot, tlHeadLabel);

  const canvas = createDivIn(doc);
  canvas.className = 'tend-tl-canvas';

  const hours = createDivIn(doc);
  hours.className = 'tend-hours';

  const labels = createDivIn(doc);
  labels.className = 'tend-hrs';
  labels.setAttribute('aria-hidden', 'true');
  for (const label of hourLabels()) {
    const cell = createDivIn(doc);
    cell.className = 'tend-hr';
    cell.textContent = label;
    labels.appendChild(cell);
  }

  const grid = createDivIn(doc);
  grid.className = 'tend-grid';
  grid.setAttribute('data-tend-grid', '');
  grid.style.height = `${DAY_HEIGHT}px`;

  const dayCol = createDivIn(doc);
  dayCol.className = 'tend-daycol';
  dayCol.setAttribute('aria-hidden', 'true');

  const nowline = createDivIn(doc);
  nowline.className = 'tend-nowline';
  nowline.style.top = `${nowLinePercent(ctx.clock.now())}%`;
  const nowlineLabel = createSpanIn(doc);
  nowlineLabel.className = 'tend-nowline-label';
  nowlineLabel.textContent = nowLabel(ctx.clock.now());
  nowline.appendChild(nowlineLabel);

  const cardLayer = createDivIn(doc);
  cardLayer.className = 'tend-stickies';
  cardLayer.setAttribute('data-tend-stickies', '');

  const empty = createDivIn(doc);
  empty.className = 'tend-tl-empty';
  empty.hidden = true;
  const emptyIcon = createDivIn(doc);
  emptyIcon.className = 'tend-tl-empty-icon';
  setIcon(emptyIcon, PENCIL_ICON);
  const emptyTitle = createDivIn(doc);
  emptyTitle.className = 'tend-tl-empty-title';
  emptyTitle.textContent = t('home.empty.title');
  const emptyHint = createDivIn(doc);
  emptyHint.className = 'tend-tl-empty-hint';
  emptyHint.textContent = t('home.empty.hint');
  empty.append(emptyIcon, emptyTitle, emptyHint);
  attachTip(empty, () => ({
    title: t('home.dash.todayNotes'),
    empty: t('home.dash.tip.empty'),
  }));

  const dayLabel = createDivIn(doc);
  dayLabel.className = 'tend-daylbl';

  grid.append(dayCol, nowline, cardLayer, empty, dayLabel);
  hours.append(labels, grid);
  canvas.appendChild(hours);
  timeline.append(tlHead, canvas);

  const timelineDetails = createElIn(doc, 'details');
  timelineDetails.className = 'tend-tl-details';
  const timelineSummary = createElIn(doc, 'summary');
  timelineSummary.textContent = t('home.dash.timelineToggle');
  timelineDetails.append(timelineSummary, timeline);
  notesPanel.append(notesHead, notesListEl, timelineDetails);

  mid.append(todayPanel, attentionPanel, notesPanel);

  // ---- 底部：近 14 日完成量 / 按项目完成 / 接下来 7 天 ----
  const bot = createDivIn(doc);
  bot.className = 'home-bot';

  const chartPanel = createElIn(doc, 'section');
  chartPanel.className = 'hpanel tend-dash-chart14';
  const chartHead = createElIn(doc, 'header');
  const chartTitle = createElIn(doc, 'h3');
  chartTitle.textContent = t('home.dash.chart14');
  const chartHint = createSpanIn(doc);
  chartHint.textContent = t('home.dash.chart14Hint');
  chartHead.append(chartTitle, chartHint);
  const chartEl = createDivIn(doc);
  chartEl.className = 'chart';
  chartEl.setAttribute('aria-hidden', 'true');
  const chartX = createDivIn(doc);
  chartX.className = 'chart-x';
  chartX.setAttribute('aria-hidden', 'true');
  chartPanel.append(chartHead, chartEl, chartX);

  const projectPanel = createElIn(doc, 'section');
  projectPanel.className = 'hpanel tend-dash-projects';
  const projectHead = createElIn(doc, 'header');
  const projectTitle = createElIn(doc, 'h3');
  projectTitle.textContent = t('home.dash.byProject');
  const projectHint = createSpanIn(doc);
  projectHint.textContent = t('home.dash.byProjectHint');
  projectHead.append(projectTitle, projectHint);
  const projectBars = createDivIn(doc);
  projectBars.className = 'project-bars';
  projectPanel.append(projectHead, projectBars);

  const upcomingPanel = createElIn(doc, 'section');
  upcomingPanel.className = 'hpanel tend-dash-upcoming';
  const upcomingHead = createElIn(doc, 'header');
  const upcomingTitle = createElIn(doc, 'h3');
  upcomingTitle.textContent = t('home.dash.upcoming');
  const upcomingHint = createSpanIn(doc);
  upcomingHint.textContent = t('home.dash.upcomingHint');
  upcomingHead.append(upcomingTitle, upcomingHint);
  const weekEl = createDivIn(doc);
  weekEl.className = 'week';
  upcomingPanel.append(upcomingHead, weekEl);

  bot.append(chartPanel, projectPanel, upcomingPanel);
  root.append(hero, quads, mid, bot);

  // ---- 数据加载与渲染 ----

  const updateHeader = (now: Date): void => {
    greetText.textContent = greetingText(now, ctx.plugin.settings.nickname);
    greetDate.textContent = formatChineseDate(now);
    motto.textContent = `「${ctx.plugin.settings.motto}」`;
    dayLabel.textContent = formatMonthDay(now);
  };

  const renderStats = (): void => {
    const summary = completionSummary(state.tasks, ctx.clock.now());
    latestSummary = summary;
    setProgress(monthBox, summary.month.done, summary.month.total);
    setProgress(yearBox, summary.year.done, summary.year.total);
  };

  const inboxPath = (): string => {
    const repo = ctx.plugin.repository as { getInboxPath?: () => string } | undefined;
    return typeof repo?.getInboxPath === 'function' ? repo.getInboxPath() : '';
  };

  const projectName = (projectId: string | undefined): string => {
    if (!projectId) return '';
    const found = state.projects.find(
      (project) => project.slug === projectId || project.id === projectId,
    );
    return found?.name ?? projectId;
  };

  const reasonLabel = (reason: DashboardReason, overdueDays?: number): string => {
    if (reason === 'overdue') {
      return overdueDays && overdueDays > 0
        ? t('home.dash.overdueDays', { days: overdueDays })
        : t('attention.tone.overdue');
    }
    if (reason === 'due-today') return t('attention.tone.dueToday');
    if (reason === 'planned-today') return t('home.dash.plannedToday');
    return t('todo.list.inbox');
  };

  const taskDateLabel = (task: Task, today: string): string => {
    const due = task.dueDate && parseDate(task.dueDate) ? task.dueDate : undefined;
    const scheduled =
      task.scheduledDate && parseDate(task.scheduledDate) ? task.scheduledDate : undefined;
    const tomorrow = addDays(today, 1);
    if (due) {
      if (due < today) return t('home.dash.overdueDays', { days: daysBetween(due, today) });
      if (due === today) return t('common.today');
      if (due === tomorrow) return t('common.tomorrow');
      return shortMonthDay(due);
    }
    if (scheduled) {
      if (scheduled === today) return t('common.today');
      if (scheduled === tomorrow) return t('common.tomorrow');
      if (scheduled < today) return t('attention.tone.overdue');
      return shortMonthDay(scheduled);
    }
    if (task.filePath === inboxPath()) return t('todo.list.inbox');
    return '';
  };

  function renderHeatmap(): void {
    if (!heatmapGridEl || !heatmapPlotEl || !heatmapMonthRowEl) return;
    const data = buildDailyHeatmap(
      state.tasks,
      state.notes,
      ctx.clock.now(),
      heatmapWeeks,
    );
    latestHeatmap = data;
    heatmapWeeks = data.weeks;
    if (pinnedHeatmapDate) {
      const pinnedDay = data.days.find((day) => day.date === pinnedHeatmapDate);
      if (!pinnedDay || pinnedDay.isFuture) pinnedHeatmapDate = null;
    }
    applyCssProps(heatmapPlotEl, { '--tend-hm-weeks': String(data.weeks) });
    heatmapGridEl.setAttribute(
      'aria-label',
      t('home.dash.hm.gridAria', { weeks: data.weeks }),
    );
    heatmapMonthRowEl.textContent = '';
    for (const month of data.months) {
      const label = createSpanIn(doc);
      label.textContent = month ? t(MONTH_KEYS[month - 1]) : '';
      heatmapMonthRowEl.appendChild(label);
    }
    heatmapGridEl.textContent = '';
    const fragment = doc.createDocumentFragment();
    for (const day of data.days) {
      const cell = createElIn(doc, 'button');
      cell.type = 'button';
      cell.className = 'tend-dash-hm-cell';
      if (day.isFuture) {
        cell.classList.add('is-future');
        cell.tabIndex = -1;
        cell.setAttribute('aria-hidden', 'true');
        cell.disabled = true;
      } else {
        cell.classList.add(`tend-dash-hm-lv${day.level}`);
        cell.setAttribute('data-date', day.date);
        cell.setAttribute(
          'aria-label',
          t('home.dash.hm.cellAria', {
            date: `${day.date} ${formatShortDate(day.date)}`,
            done: day.completedCount,
            notes: day.noteCount,
          }),
        );
        if (day.isToday) cell.classList.add('is-today');
        const selected = pinnedHeatmapDate === day.date;
        if (selected) cell.classList.add('is-selected');
        cell.setAttribute('aria-pressed', selected ? 'true' : 'false');
        bindHeatmapCell(cell, day);
      }
      fragment.appendChild(cell);
    }
    heatmapGridEl.appendChild(fragment);
  }

  function measureHeatmapWidth(): number {
    if (!heatmapGridEl || !heatmapPlotEl) return 0;
    const gridWidth = heatmapGridEl.getBoundingClientRect().width;
    if (gridWidth > 0) return gridWidth;
    return heatmapPlotEl.getBoundingClientRect().width;
  }

  function syncHeatmapWeeks(): void {
    const next = computeHeatmapWeeks(measureHeatmapWidth());
    if (next === heatmapWeeks) return;
    heatmapWeeks = next;
    renderHeatmap();
    restoreHeatmapTip();
  }

  function renderSignature(taskVersion?: number): string | null {
    return buildRenderSignature(
      ctx.plugin.repository,
      [
        todayOf(ctx.clock.now()),
        language,
        ctx.plugin.settings.nickname,
        ctx.plugin.settings.motto,
        heatmapWeeks,
        pinnedHeatmapDate,
        contentFingerprint(state.notes),
        contentFingerprint(state.projects),
      ],
      taskVersion,
    );
  }

  const renderDashboard = (): void => {
    const now = ctx.clock.now();
    const today = todayOf(now);
    const data = buildDashboard(
      state.tasks,
      state.notes,
      state.projects,
      today,
      inboxPath(),
    );
    latestData = data;

    // 六项统计
    statRefs.overdue.value.textContent = String(data.stats.overdue);
    statRefs.dueToday.value.textContent = String(data.stats.dueToday);
    statRefs.plannedToday.value.textContent = String(data.stats.plannedToday);
    statRefs.inbox.value.textContent = String(data.stats.inbox);
    statRefs.noDate.value.textContent = String(data.stats.noDate);
    statRefs.weekDone.value.textContent = String(data.stats.weekDone);

    paintFocus(data.todayFocus);
    paintQuadrants(data);
    paintTodayList(data.todayList, data.today);
    paintAttention(data.attention);
    paintCharts(data);
    renderHeatmap();
  };

  function createLoadMoreButton(key: string, remaining: number): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-dash-more-btn';
    button.setAttribute('data-tend-dash-more', key);
    button.textContent = t('home.dash.loadMore', { count: remaining });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      expandListLimit(key);
      renderDashboard();
    });
    return button;
  }

  function paintFocus(items: FocusItem[]): void {
    focusList.textContent = '';
    for (const item of items) {
      const row = createDivIn(doc);
      row.className = 'home-focus-row';
      row.setAttribute('data-tend-task', item.task.id);
      const tag = createSpanIn(doc);
      const quadrant = item.task.quadrant;
      tag.className = `qtag ${quadrant ? quadrant.toLowerCase() : 'q4'}`;
      tag.textContent = quadrant ?? '—';
      const title = createSpanIn(doc);
      title.textContent = item.task.title || t('todo.untitled');
      const em = createElIn(doc, 'em');
      em.textContent = reasonLabel(item.reason, item.overdueDays);
      row.append(tag, title, em);
      attachTip(row, () => taskTip(item.task, item.reason, item.overdueDays));
      bindDblclick(row, () => openTaskIntent(item.task.id));
      focusList.appendChild(row);
    }
  }

  function paintQuadrants(data: DashboardData): void {
    for (const bucket of data.quadrants) {
      const refs = quadRefs.get(bucket.quadrant);
      if (!refs) continue;
      refs.count.textContent = String(bucket.openCount);
      refs.list.textContent = '';
      const key = `quadrant:${bucket.quadrant}`;
      const visible = bucket.tasks.slice(0, listLimit(key));
      for (const task of visible) {
        const li = createElIn(doc, 'li');
        li.setAttribute('data-tend-task', task.id);
        const title = createSpanIn(doc);
        title.textContent = task.title || t('todo.untitled');
        const date = createSpanIn(doc);
        date.textContent = taskDateLabel(task, data.today);
        li.append(title, date);
        attachTip(li, () => {
          const reason = deriveTaskReason(task, data.today);
          return taskTip(task, reason?.reason, reason?.overdueDays);
        });
        bindDblclick(li, () => openTaskIntent(task.id));
        refs.list.appendChild(li);
      }
      if (bucket.tasks.length > visible.length) {
        const more = createElIn(doc, 'li');
        more.className = 'tend-dash-more';
        more.appendChild(
          createLoadMoreButton(key, bucket.tasks.length - visible.length),
        );
        refs.list.appendChild(more);
      }
    }
  }

  function paintTodayList(items: FocusItem[], today: string): void {
    todayListEl.textContent = '';
    if (items.length === 0) {
      const emptyRow = createDivIn(doc);
      emptyRow.className = 'todo-empty';
      emptyRow.textContent = t('todo.empty.today');
      attachTip(emptyRow, () => ({
        title: t('home.dash.todayList'),
        empty: t('home.dash.tip.empty'),
      }));
      todayListEl.appendChild(emptyRow);
      return;
    }
    const todayKey = 'today';
    const visibleItems = items.slice(0, listLimit(todayKey));
    for (const item of visibleItems) {
      const task = item.task;
      const row = createDivIn(doc);
      row.className = 'todo-row';
      row.setAttribute('data-tend-task', task.id);

      const check = createElIn(doc, 'button');
      check.type = 'button';
      check.className = 'box';
      check.setAttribute('role', 'checkbox');
      check.setAttribute('aria-checked', 'false');
      check.setAttribute(
        'aria-label',
        t('todo.aria.completeTask', { title: task.title || t('todo.untitled') }),
      );
      let lastToggleAt = 0;
      check.addEventListener('click', (event) => {
        event.stopPropagation();
        const now = Date.now();
        if (event.detail > 1 || now - lastToggleAt < 350) {
          event.preventDefault();
          return;
        }
        lastToggleAt = now;
        void toggleHomeTask(task);
      });
      check.addEventListener('dblclick', (event) => {
        event.stopPropagation();
        event.preventDefault();
      });

      const body = createDivIn(doc);
      body.className = 'todo-body';
      const title = createDivIn(doc);
      title.className = 'todo-title';
      title.textContent = task.title || t('todo.untitled');
      const meta = createDivIn(doc);
      meta.className = 'meta';
      const parts: string[] = [];
      const project = projectName(task.projectId);
      if (project) parts.push(project);
      parts.push(reasonLabel(item.reason, item.overdueDays));
      if (task.estimatedMinutes && task.estimatedMinutes > 0) {
        parts.push(t('note.minutes', { minutes: task.estimatedMinutes }));
      }
      meta.textContent = parts.join(' · ');
      body.append(title, meta);

      const tag = createSpanIn(doc);
      const quadrant = task.quadrant;
      tag.className = `qtag ${quadrant ? quadrant.toLowerCase() : 'q4'}`;
      tag.textContent = quadrant ?? '—';

      row.append(check, body, tag);
      attachTip(row, () => taskTip(task, item.reason, item.overdueDays));
      row.addEventListener('dblclick', (event) => {
        const node = event.target as Element | null;
        if (node && typeof node.closest === 'function' && node.closest('.box')) return;
        event.stopPropagation();
        event.preventDefault();
        openTaskIntent(task.id);
      });
      void today;
      todayListEl.appendChild(row);
    }
    if (items.length > visibleItems.length) {
      const more = createDivIn(doc);
      more.className = 'tend-dash-more todo-more';
      more.appendChild(
        createLoadMoreButton(todayKey, items.length - visibleItems.length),
      );
      todayListEl.appendChild(more);
    }
  }

  function paintAttention(items: AttentionItem[]): void {
    attentionListEl.textContent = '';
    if (items.length === 0) {
      const emptyItem = createElIn(doc, 'li');
      emptyItem.className = 'att-empty';
      emptyItem.textContent = t('todo.empty.overdue');
      attachTip(emptyItem, () => ({
        title: t('home.dash.attention'),
        empty: t('home.dash.tip.empty'),
      }));
      attentionListEl.appendChild(emptyItem);
      return;
    }
    const attentionKey = 'attention';
    const visibleItems = items.slice(0, listLimit(attentionKey));
    for (const item of visibleItems) {
      const task = item.task;
      const li = createElIn(doc, 'li');
      li.setAttribute('data-tend-task', task.id);
      const dot = createElIn(doc, 'i');
      const quadrant = task.quadrant;
      dot.className = `att-dot ${quadrant ? quadrant.toLowerCase() : 'q4'}`;
      const body = createDivIn(doc);
      const title = createElIn(doc, 'b');
      title.textContent = task.title || t('todo.untitled');
      const sub = createDivIn(doc);
      sub.className = 'sub';
      const parts = [reasonLabel(item.reason, item.overdueDays)];
      const project = projectName(task.projectId);
      if (project) parts.push(project);
      sub.textContent = parts.join(' · ');
      body.append(title, sub);
      li.append(dot, body);
      attachTip(li, () => taskTip(task, item.reason, item.overdueDays));
      bindDblclick(li, () => openTaskIntent(task.id));
      attentionListEl.appendChild(li);
    }
    if (items.length > visibleItems.length) {
      const more = createElIn(doc, 'li');
      more.className = 'tend-dash-more att-more';
      more.appendChild(
        createLoadMoreButton(attentionKey, items.length - visibleItems.length),
      );
      attentionListEl.appendChild(more);
    }
  }

  function paintCharts(data: DashboardData): void {
    // 近 14 日完成量
    chartEl.textContent = '';
    chartX.textContent = '';
    const max = Math.max(1, ...data.last14.map((day) => day.count));
    for (const day of data.last14) {
      const col = createDivIn(doc);
      col.className = 'chart-col';
      const value = createSpanIn(doc);
      value.className = 'chart-val';
      value.textContent = t('home.dash.chart14Count', { count: day.count });
      const bar = createElIn(doc, 'i');
      bar.setAttribute('data-date', day.date);
      bar.setAttribute('data-count', String(day.count));
      bar.style.height = `${Math.max(6, Math.round((day.count / max) * 80))}px`;
      col.append(value, bar);
      chartEl.appendChild(col);
      attachTip(col, () => dayTip(day));
      bindDblclick(col, () => openCalendarIntent(day.date));
      const label = createSpanIn(doc);
      label.setAttribute('data-date', day.date);
      label.textContent = String(day.day);
      attachTip(label, () => dayTip(day));
      bindDblclick(label, () => openCalendarIntent(day.date));
      chartX.appendChild(label);
    }

    // 按项目完成（近 7 日）
    projectBars.textContent = '';
    if (data.byProject.length === 0) {
      const emptyRow = createDivIn(doc);
      emptyRow.className = 'tend-dash-empty';
      emptyRow.textContent = t('todo.empty.default');
      attachTip(emptyRow, () => ({
        title: t('home.dash.byProject'),
        empty: t('home.dash.tip.empty'),
      }));
      projectBars.appendChild(emptyRow);
    } else {
      const maxProject = Math.max(1, ...data.byProject.map((row) => row.count));
      data.byProject.forEach((row, index) => {
        projectBars.appendChild(buildProjectRow(row, maxProject, index));
      });
    }

    // 接下来 7 天
    weekEl.textContent = '';
    for (const day of data.upcoming) {
      const cell = createDivIn(doc);
      cell.className = `week-day${day.isToday ? ' today' : ''}`;
      cell.setAttribute('data-date', day.date);
      cell.setAttribute('data-count', String(day.count));
      const d = createDivIn(doc);
      d.className = 'd';
      d.textContent = t(weekdayShortKey(day.weekday));
      const n = createDivIn(doc);
      n.className = 'n';
      n.textContent = String(day.day);
      const c = createDivIn(doc);
      c.className = 'c';
      c.textContent = String(day.count);
      const dots = createDivIn(doc);
      dots.className = 'dots';
      for (const quadrant of day.quadrants) {
        const dot = createElIn(doc, 'i');
        dot.className = quadrant.toLowerCase();
        dots.appendChild(dot);
      }
      cell.append(d, n, c, dots);
      attachTip(cell, () => upcomingTip(day));
      bindDblclick(cell, () => openCalendarIntent(day.date));
      weekEl.appendChild(cell);
    }
  }

  function buildProjectRow(
    row: ProjectCompletion,
    maxProject: number,
    index: number,
  ): HTMLElement {
    const wrap = createDivIn(doc);
    wrap.className = 'prow';
    wrap.setAttribute('data-project-id', row.projectId);
    const name = createSpanIn(doc);
    name.className = 'prow-name';
    name.textContent = row.name;
    const track = createDivIn(doc);
    track.className = 'ptrack';
    const fill = createDivIn(doc);
    fill.className = `pfill pfill-${(index % 4) + 1}`;
    fill.style.width = `${Math.round((row.count / maxProject) * 100)}%`;
    track.appendChild(fill);
    const count = createSpanIn(doc);
    count.className = 'prow-count';
    count.textContent = String(row.count);
    wrap.append(name, track, count);
    attachTip(wrap, () => projectTip(row));
    bindDblclick(wrap, () => openProjectIntent(row.projectId));
    return wrap;
  }

  const renderNotes = (): void => {
    const today = todayOf(ctx.clock.now());
    const notes = notesForDate(state.notes, today);
    // 今日便签时间线列表（原型紧凑样式）
    notesListEl.textContent = '';
    if (notes.length === 0) {
      const emptyItem = createElIn(doc, 'li');
      emptyItem.className = 'notes-empty';
      emptyItem.textContent = t('home.empty.title');
      attachTip(emptyItem, () => ({
        title: t('home.dash.todayNotes'),
        empty: t('home.dash.tip.empty'),
      }));
      notesListEl.appendChild(emptyItem);
    } else {
      for (const note of notes) {
        const item = createElIn(doc, 'li');
        item.setAttribute('data-tend-note', note.id);
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        item.setAttribute('aria-label', t('home.editAria', { title: noteTitle(note.content) }));
        const time = createElIn(doc, 'time');
        time.textContent = note.startTime;
        const body = createElIn(doc, 'p');
        body.textContent = note.content;
        item.append(time, body);
        attachTip(item, () => noteTip(note));
        let editHandle: ModalHandle | null = null;
        item.addEventListener('click', (event) => {
          event.stopPropagation();
          if (event.detail > 1 || editHandle?.isOpen) return;
          editHandle = openNoteEditor(note);
        });
        item.addEventListener('dblclick', (event) => {
          event.stopPropagation();
          event.preventDefault();
          if (editHandle?.isOpen) {
            editHandle.close();
            editHandle = null;
          }
          openNoteIntent(note);
        });
        item.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            editHandle = openNoteEditor(note);
          }
        });
        notesListEl.appendChild(item);
      }
    }
    if (state.dragging) return;
    cardLayer.textContent = '';
    for (const note of notes) cardLayer.appendChild(buildNoteCard(note));
    empty.hidden = notes.length > 0;
    timeline.classList.toggle('tend-tl-has-notes', notes.length > 0);
  };

  const paintAll = (taskVersion?: number): void => {
    if (state.disposed) return;
    quickActions.reset();
    hideTip();
    updateHeader(ctx.clock.now());
    renderStats();
    focusCard.update({
      tasks: state.tasks,
      projects: state.projects,
      today: todayOf(ctx.clock.now()),
    });
    renderNotes();
    renderDashboard();
    // 记录本次绘制的签名，避免首次挂载 / 紧随 refresh 在数据未变时必双绘（B8）。
    lastRenderSignature = renderSignature(taskVersion);
  };

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    // 极端情况（宿主替换了数据源）下不能让首页崩掉
    if (typeof repository?.listNotes !== 'function' || typeof repository.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    const token = ++refreshToken;
    // B7：在 await 之前捕获任务快照与它对应的版本号；await 期间后台全量扫描
    // 可能推进 snapshotVersion，签名必须绑定「本次状态实际来自的版本」。
    const captured = captureTaskSnapshot();
    const taskVersion = captured.version;
    const tasksPromise = captured.tasks
      ? Promise.resolve([...captured.tasks])
      : repository.listTasks();
    try {
      const useSummaries =
        typeof repository.listNoteSummaries === 'function' &&
        typeof repository.hydrateNotes === 'function';
      let tasks: Task[];
      let projects: Project[];
      if (useSummaries && repository.listNoteSummaries && repository.hydrateNotes) {
        const [summaries, nextTasks, nextProjects] = await Promise.all([
          repository.listNoteSummaries(),
          tasksPromise,
          typeof repository.listProjects === 'function'
            ? repository.listProjects()
            : Promise.resolve([] as Project[]),
        ]);
        if (state.disposed || token !== refreshToken) return;
        tasks = nextTasks;
        projects = nextProjects;
        const alive = new Set(summaries.map((summary) => summary.id));
        for (const id of [...noteCacheById.keys()]) {
          if (!alive.has(id)) noteCacheById.delete(id);
        }
        // Dashboard 的便签卡片 / 今日时间线只需要当日便签正文；其余只读元数据。
        const today = todayOf(ctx.clock.now());
        const ids = summaries
          .filter((summary) => summary.date === today)
          .map((summary) => summary.id);
        if (ids.length > 0) {
          const hydrated = await repository.hydrateNotes(ids);
          if (state.disposed || token !== refreshToken) return;
          for (const note of hydrated) noteCacheById.set(note.id, note);
        }
        noteSummaries = summaries;
        rebuildStateNotes();
      } else {
        const [notes, nextTasks, nextProjects] = await Promise.all([
          repository.listNotes(),
          tasksPromise,
          typeof repository.listProjects === 'function'
            ? repository.listProjects()
            : Promise.resolve([] as Project[]),
        ]);
        if (state.disposed || token !== refreshToken) return;
        tasks = nextTasks;
        projects = nextProjects;
        noteSummaries = notes.map(toNoteSummary);
        noteCacheById.clear();
        for (const note of notes) noteCacheById.set(note.id, note);
        state.notes = notes;
      }
      state.tasks = tasks;
      state.projects = projects;
      const signature = renderSignature(taskVersion);
      if (signature === null || signature !== lastRenderSignature) {
        paintAll(taskVersion);
      }
      if (!state.scrolled) {
        state.scrolled = true;
        // 打开首页时把视口挪到当前时间附近，省得每次手动滚
        const target = (nowLinePercent(ctx.clock.now()) / 100) * DAY_HEIGHT - canvas.clientHeight / 2;
        canvas.scrollTop = Math.max(0, target);
      }
    } catch (error) {
      if (state.disposed || token !== refreshToken) return;
      ctx.toast.show(t('home.loadFailed', { error: (error as Error).message }));
    } finally {
      if (!state.disposed && token === refreshToken) loadingState.clear();
    }
  };

  async function toggleHomeTask(task: Task): Promise<void> {
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await ctx.plugin.repository.updateTask(task.id, { status: next }, task.raw);
      ctx.toast.show(next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'));
    } catch (error) {
      ctx.toast.show(
        t(next === 'done' ? 'todo.toast.completeFailed' : 'todo.toast.restoreFailed', {
          error: (error as Error).message,
        }),
      );
      await refresh();
    }
  }

  // ---- 便签卡 ----

  function buildNoteCard(note: Note): HTMLElement {
    const card = createElIn(doc, 'article');
    card.className = 'tend-sticky';
    card.setAttribute('data-tend-note', note.id);
    card.setAttribute('data-tend-color', normalizeNoteColor(note.color));
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', t('home.editAria', { title: noteTitle(note.content) }));

    const layout = noteLayout(note);
    card.style.top = `${layout.top}%`;
    card.style.height = `${Math.max(layout.height, 4)}%`;

    const title = createDivIn(doc);
    title.className = 'tend-sticky-title';
    title.textContent = noteTitle(note.content);
    const meta = createElIn(doc, 'small');
    meta.className = 'tend-sticky-meta';
    meta.textContent = formatNoteMeta(note);
    card.append(title, meta);
    attachTip(card, () => noteTip(note));

    let editHandle: ModalHandle | null = null;
    // 单击（不是拖拽）打开编辑
    card.addEventListener('click', (event) => {
      if (state.dragging) return;
      event.stopPropagation();
      if (event.detail > 1 || editHandle?.isOpen) return;
      editHandle = openNoteEditor(note);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        editHandle = openNoteEditor(note);
      }
    });
    card.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (editHandle?.isOpen) {
        editHandle.close();
        editHandle = null;
      }
      openNoteIntent(note);
    });

    // 拖拽改 start（吸附 15 分钟）
    card.addEventListener('mousedown', (event) => beginDrag(event, note, card));
    card.addEventListener('dragstart', (event) => event.preventDefault());
    return card;
  }

  function beginDrag(event: MouseEvent, note: Note, card: HTMLElement): void {
    if (event.button !== 0) return;
    // 不阻止默认行为的话，文字会被选中；这里只在真正开始拖动后阻止
    const startY = event.clientY;
    const baseMinutes = snapMinutes(timeToMinutes(note.startTime));
    const gridHeight = grid.getBoundingClientRect().height || DAY_HEIGHT;
    let moved = false;
    let nextMinutes = baseMinutes;
    const doc = card.ownerDocument;

    const onMove = (move: MouseEvent): void => {
      const delta = move.clientY - startY;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      state.dragging = true;
      card.classList.add('tend-sticky-drag');
      const deltaMinutes = (delta / gridHeight) * 24 * 60;
      nextMinutes = snapMinutes(baseMinutes + deltaMinutes);
      card.style.top = `${minutesToPercent(nextMinutes)}%`;
      card.style.height = `${Math.max(noteLayout({ ...note, startTime: minutesToTime(nextMinutes) }).height, 4)}%`;
      const meta = card.querySelector<HTMLElement>('.tend-sticky-meta');
      if (meta) meta.textContent = `${minutesToTime(nextMinutes)} · ${t('note.minutes', { minutes: clampNoteDuration(note.durationMinutes) })}`;
      move.preventDefault();
    };

    const finish = (): void => {
      doc.removeEventListener('mousemove', onMove);
      doc.removeEventListener('mouseup', onUp);
      card.classList.remove('tend-sticky-drag');
      if (!moved) {
        // 没有位移：交给 click 打开编辑
        return;
      }
      const startTime = minutesToTime(nextMinutes);
      // 等这一轮事件走完再解除 dragging，避免 click 紧跟着打开编辑
      window.setTimeout(() => {
        state.dragging = false;
        if (startTime === note.startTime) return;
        void ctx.plugin.repository
          .updateNote(note.id, { startTime })
          .then(() => {
            ctx.toast.show(t('home.moveDone', { time: startTime }));
            void refresh();
          })
          .catch((error: Error) => {
            ctx.toast.show(t('home.moveFailed', { error: error.message }));
            void refresh();
          });
      }, 0);
    };

    const onUp = (): void => finish();

    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', onUp);
  }

  // ---- 新建：双击空白处（F-22） ----

  // 命令「新建便签」：打开与双击时间轴相同的表单，开始时间取当前时刻并吸附 15 分钟。
  const onNewNoteIntent = (): void => {
    if (state.disposed) return;
    const start = minutesToTime(snapMinutes(timeToMinutes(nowLabel(ctx.clock.now()))));
    openNoteEditor(null, start);
  };
  ctx.root.addEventListener('tend:home-new-note', onNewNoteIntent);

  grid.addEventListener('dblclick', (event) => {
    if ((event.target as HTMLElement).closest('.tend-sticky')) return;
    const rect = grid.getBoundingClientRect();
    const height = rect.height || DAY_HEIGHT;
    const minutes = snapMinutes(pointToMinutes(event.clientY, rect.top, height));
    openNoteEditor(null, minutesToTime(minutes));
  });

  // ---- 编辑 / 新建模态 ----

  function openNoteEditor(note: Note | null, startTime?: string): ModalHandle | null {
    const isNew = note === null;
    const initialStart = startTime ?? note?.startTime ?? nowLabel(ctx.clock.now());
    const initialDuration = note ? clampNoteDuration(note.durationMinutes) : 60;
    const initialColor = normalizeNoteColor(note?.color);

    const body = createDivIn(doc);
    body.className = 'tend-note-form';

    const titleLabel = createElIn(doc, 'label');
    titleLabel.className = 'tend-field';
    const titleSpan = createSpanIn(doc);
    titleSpan.className = 'tend-field-label';
    titleSpan.textContent = t('home.note.content');
    const titleInput = createElIn(doc, 'textarea');
    titleInput.className = 'tend-input tend-textarea';
    titleInput.rows = 3;
    titleInput.value = note?.content ?? '';
    titleInput.placeholder = t('home.note.placeholder');
    titleInput.setAttribute('aria-label', t('home.note.content'));
    titleLabel.append(titleSpan, titleInput);

    const row = createDivIn(doc);
    row.className = 'tend-note-form-row';

    const durationLabel = createElIn(doc, 'label');
    durationLabel.className = 'tend-field';
    const durationSpan = createSpanIn(doc);
    durationSpan.className = 'tend-field-label';
    durationSpan.textContent = t('home.note.duration');
    const durationInput = createElIn(doc, 'input');
    durationInput.type = 'number';
    durationInput.className = 'tend-input';
    durationInput.min = '5';
    durationInput.max = '1440';
    durationInput.step = '5';
    durationInput.value = String(initialDuration);
    durationInput.setAttribute('aria-label', t('home.note.duration'));
    durationLabel.append(durationSpan, durationInput);

    const startLabel = createElIn(doc, 'label');
    startLabel.className = 'tend-field';
    const startSpan = createSpanIn(doc);
    startSpan.className = 'tend-field-label';
    startSpan.textContent = t('home.note.start');
    const startInput = createElIn(doc, 'input');
    startInput.type = 'time';
    startInput.className = 'tend-input';
    startInput.step = '900';
    startInput.value = initialStart;
    startInput.setAttribute('aria-label', t('home.note.startAria'));
    startLabel.append(startSpan, startInput);

    row.append(durationLabel, startLabel);

    const colorField = createDivIn(doc);
    colorField.className = 'tend-field';
    const colorSpan = createSpanIn(doc);
    colorSpan.className = 'tend-field-label';
    colorSpan.textContent = t('home.note.color');
    const swatches = createDivIn(doc);
    swatches.className = 'tend-swatches';
    let selectedColor = initialColor;
    const colorButtons = new Map<string, HTMLButtonElement>();
    for (const color of NOTE_COLORS) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-swatch';
      button.setAttribute('data-tend-color', color.id);
      button.setAttribute('aria-label', color.label);
      button.setAttribute('aria-pressed', color.id === initialColor ? 'true' : 'false');
      button.addEventListener('click', () => {
        selectedColor = color.id;
        colorButtons.forEach((element, id) => {
          element.setAttribute('aria-pressed', id === color.id ? 'true' : 'false');
        });
      });
      colorButtons.set(color.id, button);
      swatches.appendChild(button);
    }
    colorField.append(colorSpan, swatches);
    body.append(titleLabel, row, colorField);

    const submit = (): boolean => {
      const content = titleInput.value.trim();
      if (!content) {
        titleInput.focus();
        titleInput.classList.add('tend-input-error');
        return false;
      }
      const duration = clampNoteDuration(Number(durationInput.value));
      const start = minutesToTime(snapMinutes(timeToMinutes(startInput.value)));
      if (isNew) {
        void ctx.plugin.repository
          .createNote({
            content,
            date: todayOf(ctx.clock.now()),
            startTime: start,
            durationMinutes: duration,
            color: selectedColor,
          })
          .then(() => {
            ctx.toast.show(t('home.note.created', { time: start }));
            void refresh();
          })
          .catch((error: Error) => ctx.toast.show(t('home.note.createFailed', { error: error.message })));
      } else {
        void ctx.plugin.repository
          .updateNote(note.id, {
            content,
            startTime: start,
            durationMinutes: duration,
            color: selectedColor,
          })
          .then(() => {
            ctx.toast.show(t('home.note.updated'));
            void refresh();
          })
          .catch((error: Error) => ctx.toast.show(t('home.note.saveFailed', { error: error.message })));
      }
      return true;
    };

    const buttons = [
      { label: t('common.cancel') },
      {
        label: isNew ? t('home.note.create') : t('common.save'),
        primary: true,
        onClick: submit,
      },
    ];

    if (!isNew) {
      const handle = ctx.openModal({
        title: t('home.note.editTitle'),
        subtitle: initialStart,
        body,
        buttons,
      });
      // 删除放按钮栏最左，与「取消 / 保存」拉开距离
      const deleteButton = createElIn(doc, 'button');
      deleteButton.type = 'button';
      deleteButton.className = 'tend-modal-btn tend-modal-btn-danger tend-modal-btn-start';
      setIconText(deleteButton, TRASH_ICON, t('common.delete'));
      deleteButton.addEventListener('click', () => {
        handle.close();
        void removeNote(note);
      });
      handle.card.querySelector('.tend-modal-foot')?.prepend(deleteButton);
      return handle;
    }

    return ctx.openModal({ title: t('home.note.newTitle'), subtitle: initialStart, body, buttons });
  }

  async function removeNote(note: Note): Promise<void> {
    const confirmed = await ctx.confirm({
      title: t('home.note.deleteTitle'),
      message: t('home.note.deleteMessage', { title: noteTitle(note.content) }),
      confirmLabel: t('home.note.trash'),
      cancelLabel: t('common.cancel'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await ctx.plugin.repository.deleteNote(note.id);
      ctx.toast.show(t('home.note.trashed'));
      await refresh();
    } catch (error) {
      ctx.toast.show(t('home.note.deleteFailed', { error: (error as Error).message }));
    }
  }

  // ---- 热力图：响应式周数与浮层外部关闭 ----

  const ResizeObserverCtor =
    typeof ResizeObserver !== 'undefined'
      ? ResizeObserver
      : doc.defaultView?.ResizeObserver;
  let heatmapResizeObserver: ResizeObserver | null = null;
  if (ResizeObserverCtor && heatmapPlot) {
    heatmapResizeObserver = new ResizeObserverCtor(() => {
      if (!state.disposed) syncHeatmapWeeks();
    });
    heatmapResizeObserver.observe(heatmapPlot);
  }

  const onDocumentClick = (event: MouseEvent): void => {
    if (!pinnedHeatmapDate) return;
    const target = event.target as Element | null;
    if (
      target &&
      typeof target.closest === 'function' &&
      (target.closest('.tend-dash-hm-cell') || target.closest('.tend-dash-tooltip'))
    ) {
      return;
    }
    setHeatmapPinned(null);
    hideTip();
  };

  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && pinnedHeatmapDate) {
      setHeatmapPinned(null);
      hideTip();
    }
  };

  doc.addEventListener('click', onDocumentClick);
  doc.addEventListener('keydown', onDocumentKeydown);

  // ---- 订阅 ----

  // 后台索引 / 外部事件 100–150ms 节流合并，避免几百条任务逐条重绘整套 Dashboard；
  // 用户直接编辑（source='user'）仍立即刷新。
  const unsubscribeRepository = subscribeRepositoryRefresh(
    ctx.plugin.repository,
    refresh,
    undefined,
    ctx.suspension,
  );

  let lastClockMinute = '';
  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    const label = nowLabel(now);
    const today = todayOf(now);
    if (label !== lastClockMinute) {
      lastClockMinute = label;
      updateHeader(now);
      nowline.style.top = `${nowLinePercent(now)}%`;
      nowlineLabel.textContent = label;
    }
    // 跨天时重算「今日」列与完成数
    if (today !== state.lastDate) {
      state.lastDate = today;
      renderStats();
      renderNotes();
      renderDashboard();
    }
  });

  const unsubscribeSettings = ctx.plugin.subscribe(() => {
    if (state.disposed) return;
    updateHeader(ctx.clock.now());
  });

  ctx.onDispose(() => {
    state.disposed = true;
    refreshToken += 1;
    heatmapResizeObserver?.disconnect();
    doc.removeEventListener('click', onDocumentClick);
    doc.removeEventListener('keydown', onDocumentKeydown);
    tipCtrl.destroy();
    unsubscribeRepository();
    unsubscribeClock();
    unsubscribeSettings();
    focusCard.destroy();
    quickActions.destroy();
    ctx.root.removeEventListener('tend:home-new-note', onNewNoteIntent);
    root.remove();
  });

  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const notesSnapshot = peekNotes(ctx.plugin.repository);
  const projectsSnapshot = peekProjects(ctx.plugin.repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (notesSnapshot !== null) {
    state.notes = notesSnapshot;
    noteSummaries = notesSnapshot.map(toNoteSummary);
    noteCacheById.clear();
    for (const note of notesSnapshot) noteCacheById.set(note.id, note);
  }
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  const initialCaptured = captureTaskSnapshot();
  if (initialCaptured.tasks) state.tasks = [...initialCaptured.tasks];
  paintAll(initialCaptured.version);
  if (tasksSnapshot === null && notesSnapshot === null && projectsSnapshot === null) {
    loadingState.show();
  }
  void refresh();
};

interface ProgressBox {
  box: HTMLElement;
  ring: HTMLElement;
  ringLabel: HTMLElement;
  done: HTMLElement;
  total: HTMLElement;
}

function progressBox(doc: Document, label: string, kind: 'month' | 'year'): ProgressBox {
  const box = createDivIn(doc);
  box.className = 'hp tend-metric';
  box.setAttribute('data-metric', kind);
  const ring = createDivIn(doc);
  ring.className = `ring ${kind}`;
  const ringLabel = createElIn(doc, 'b');
  ringLabel.textContent = '0%';
  ring.appendChild(ringLabel);
  const info = createDivIn(doc);
  const caption = createDivIn(doc);
  caption.className = 'lbl';
  caption.textContent = label;
  const value = createDivIn(doc);
  value.className = 'num tend-metric-value';
  const done = createElIn(doc, 'b');
  done.textContent = '0';
  const slash = createSpanIn(doc);
  slash.textContent = ' / ';
  const total = createSpanIn(doc);
  total.textContent = '0';
  value.append(done, slash, total);
  info.append(caption, value);
  box.append(ring, info);
  return { box, ring, ringLabel, done, total };
}

function setProgress(box: ProgressBox, done: number, total: number): void {
  box.done.textContent = String(done);
  box.total.textContent = String(total);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  box.ringLabel.textContent = `${percent}%`;
  box.ring.style.setProperty('--ring-p', `${percent}%`);
  box.box.setAttribute('data-percent', String(percent));
}

interface StatCard {
  box: HTMLElement;
  value: HTMLElement;
}

function statCard(
  doc: Document,
  key: string,
  tone: 'q1' | 'q2' | 'q3' | 'q4',
  label: string,
  hint: string,
): StatCard {
  const box = createDivIn(doc);
  box.className = `pulse-cell ${tone}`;
  box.setAttribute('data-tend-stat', key);
  const k = createDivIn(doc);
  k.className = 'k';
  k.textContent = label;
  const value = createDivIn(doc);
  value.className = 'v';
  value.textContent = '0';
  const s = createDivIn(doc);
  s.className = 's';
  s.textContent = hint;
  box.append(k, value, s);
  return { box, value };
}
