/**
 * 月待办（F-51–F-56）。
 *
 * 布局对照 orig-B-topnav.html：标题卡（`YYYY 年 M 月` + 本月完成数 / 总数 + 翻页）
 * 下方是 7 列、周一起始的月历；格内小圆点 + 最多 2 条标题，超出显示 `+N`。
 *
 * 与原型刻意不同（原型是桩 / 写死）：
 * - 月份由真实日期决定，翻页跨年自动进位，不锚定「2026 年 11 月」；
 * - 今日格按真实今天描边高亮，不写死 `d === 12`；
 * - 格内标记全部来自仓库里的任务（`⏳` 优先、其次 `📅`），不用 `MARKS`；
 * - 点格子在该视图内下钻出这一天的任务列表（可勾选），不弹「查看 11 月 X 日」的 toast；
 * - 完成 / 逾期由当前状态现算，不另存盘。
 */
import type { Project, Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import { formatCompletedAtLabel, resolveProject } from '../model/todo';
import {
  buildMonth,
  cellPreview,
  entriesOn,
  formatDaySummary,
  formatDayTitle,
  formatMonthMeta,
  monthTitle,
  shiftMonth,
  sourceLabel,
  todayMonth,
  type MonthCell,
  type MonthEntry,
  type MonthGrid,
} from '../model/month';
import { takeMonthFocus } from '../model/monthFocus';
import { formatDuration } from '../model/day';
import { parseDate, todayLocal } from '../storage/date';
import { setIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import { monthLabel } from '../i18n/datetime';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

/** 渲染月待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;

  const initial = todayMonth(todayLocal(ctx.clock.now()));
  const focus = takeMonthFocus();
  const state = {
    year: focus?.year ?? initial.year,
    month: focus?.month ?? initial.month,
    /** 下钻的日期；null 表示未展开。 */
    selected: null as string | null,
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 上次渲染时的真实今天，跨天时重画。 */
    today: todayLocal(ctx.clock.now()),
    loading: false,
    pendingReload: false,
    disposed: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-month';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- F-51 / F-55 标题 + 翻页 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-month-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-month-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-month-title';
  const headingTitle = createSpanIn(doc);
  headingTitle.className = 'tend-month-range';
  const meta = createSpanIn(doc);
  meta.className = 'tend-month-meta';
  heading.append(headingTitle, meta);
  // 原型标题下没有说明行：落列口径留在单元格 title 与下钻里，不再占一行。
  headText.append(heading);

  const actions = createDivIn(doc);
  actions.className = 'tend-month-actions';

  const prev = navButton('‹', t('month.prev'));
  prev.setAttribute('data-tend-month-prev', '');
  const todayButton = navButton(t('month.thisMonth'), t('month.thisMonthTitle'));
  todayButton.setAttribute('data-tend-month-today', '');
  todayButton.classList.add('tend-month-todaybtn');
  const next = navButton('›', t('month.next'));
  next.setAttribute('data-tend-month-next', '');
  actions.append(prev, todayButton, next);
  head.append(headText, actions);

  // ---- F-52 / F-54 月历网格 ----
  const card = createElIn(doc, 'section');
  card.className = 'tend-month-card';

  const grid = createDivIn(doc);
  grid.className = 'tend-month-grid';
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', t('month.gridAria'));

  const weekdayRow = createDivIn(doc);
  weekdayRow.className = 'tend-month-weekdays';
  weekdayRow.setAttribute('role', 'row');

  const body = createDivIn(doc);
  body.className = 'tend-month-days';
  body.setAttribute('role', 'rowgroup');

  card.append(weekdayRow, body);

  // ---- F-56 下钻 ----
  const drill = createElIn(doc, 'section');
  drill.className = 'tend-month-drill';
  drill.hidden = true;
  drill.setAttribute('data-tend-month-drill', '');

  root.append(head, card, drill);

  const toast = (message: string): void => ctx.toast.show(message);

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-month-navbtn';
    button.textContent = label;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  }

  prev.addEventListener('click', () => {
    state.selected = null;
    shift(-1);
  });
  next.addEventListener('click', () => {
    state.selected = null;
    shift(1);
  });
  todayButton.addEventListener('click', () => {
    const current = todayMonth(todayLocal(ctx.clock.now()));
    state.year = current.year;
    state.month = current.month;
    state.selected = null;
    paint();
  });

  function shift(delta: number): void {
    const next = shiftMonth(state.year, state.month, delta);
    state.year = next.year;
    state.month = next.month;
    paint();
  }

  // ---- 数据 ----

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
      paint();
    } catch (error) {
      if (!state.disposed) toast(t('month.loadFailed', { error: (error as Error).message }));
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

  let current: MonthGrid = buildMonth([], state.year, state.month, state.today);

  function paint(): void {
    if (state.disposed) return;
    state.today = todayLocal(ctx.clock.now());
    current = buildMonth(state.tasks, state.year, state.month, state.today);

    headingTitle.textContent = current.title;
    meta.textContent = formatMonthMeta(current);
    heading.setAttribute(
      'aria-label',
      t('month.headingAria', {
        title: monthTitle(current.year, current.month),
        meta: formatMonthMeta(current),
      }),
    );
    root.setAttribute('data-tend-month', `${current.year}-${String(current.month).padStart(2, '0')}`);

    paintWeekdays(current);
    paintDays(current);
    paintDrill(current);
  }

  function paintWeekdays(data: MonthGrid): void {
    weekdayRow.textContent = '';
    for (const label of data.weekdayLabels) {
      const cell = createDivIn(doc);
      cell.className = 'tend-month-weekday';
      cell.setAttribute('role', 'columnheader');
      cell.textContent = label;
      weekdayRow.appendChild(cell);
    }
  }

  function paintDays(data: MonthGrid): void {
    body.textContent = '';
    // ARIA grid 要求 gridcell 落在 row 里；按 7 个一行切分，视觉上仍是一张月历。
    for (let start = 0; start < data.cells.length; start += 7) {
      const row = createDivIn(doc);
      row.className = 'tend-month-week';
      row.setAttribute('role', 'row');
      for (const cell of data.cells.slice(start, start + 7)) {
        row.appendChild(buildCell(cell, data));
      }
      body.appendChild(row);
    }
  }

  function buildCell(cell: MonthCell, data: MonthGrid): HTMLElement {
    const el = createDivIn(doc);
    el.className = 'tend-month-cell';
    el.setAttribute('role', 'gridcell');

    if (!cell.date) {
      el.classList.add('tend-month-cell-out');
      el.setAttribute('aria-hidden', 'true');
      return el;
    }

    el.setAttribute('data-tend-month-day', cell.date);
    if (cell.isToday) el.classList.add('tend-month-cell-today');
    if (state.selected === cell.date) el.classList.add('tend-month-cell-selected');

    const top = createDivIn(doc);
    top.className = 'tend-month-celltop';
    const number = createSpanIn(doc);
    number.className = 'tend-month-daynum';
    number.textContent = String(cell.day);
    const count = createSpanIn(doc);
    count.className = 'tend-month-daycount';
    if (cell.entries.length) {
      count.textContent = String(cell.entries.length);
      count.setAttribute('data-tend-month-count', cell.date);
    }
    top.append(number, count);

    const marks = createDivIn(doc);
    marks.className = 'tend-month-marks';

    const preview = cellPreview(cell.entries);
    for (const entry of preview.titles) {
      marks.appendChild(buildMark(entry));
    }
    if (preview.overflow > 0) {
      const more = createSpanIn(doc);
      more.className = 'tend-month-more';
      more.setAttribute('data-tend-month-more', cell.date);
      more.textContent = `+${preview.overflow}`;
      more.setAttribute('title', t('month.moreTitle', { count: preview.overflow }));
      marks.appendChild(more);
    }

    const label =
      t('month.cellAria', {
        year: data.year,
        month: data.month,
        monthName: monthLabel(data.month - 1),
        day: cell.day ?? 0,
        count: cell.entries.length,
      }) + (cell.isToday ? t('month.cellToday') : '');
    el.setAttribute('aria-label', label);
    el.setAttribute('title', label);
    el.tabIndex = 0;
    el.setAttribute('role', 'gridcell');

    el.append(top, marks);

    const open = (): void => {
      state.selected = state.selected === cell.date ? null : cell.date;
      paint();
      const target = root.querySelector<HTMLElement>('.tend-month-drill');
      if (target && !target.hidden) {
        target.scrollIntoView?.({ block: 'nearest' });
      }
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      } else if (event.key === 'Escape') {
        state.selected = null;
        paint();
      }
    });

    return el;
  }

  function buildMark(entry: MonthEntry): HTMLElement {
    const row = createSpanIn(doc);
    row.className = 'tend-month-mark';
    if (entry.task.status === 'done') row.classList.add('tend-month-mark-done');
    else if (entry.date < state.today) row.classList.add('tend-month-mark-overdue');
    else if (entry.source === 'due') row.classList.add('tend-month-mark-due');

    const dot = createElIn(doc, 'i');
    dot.className = 'tend-month-dot';
    const title = createSpanIn(doc);
    title.className = 'tend-month-marktitle';
    title.textContent = entry.task.title || t('month.untitled');
    row.append(dot, title);
    row.setAttribute(
      'title',
      [entry.task.title, `${sourceLabel(entry.source)} ${entry.date}`].join(
        t('month.titleSeparator'),
      ),
    );
    return row;
  }

  function paintDrill(data: MonthGrid): void {
    drill.textContent = '';
    const date = state.selected;
    if (!date) {
      drill.hidden = true;
      return;
    }
    drill.hidden = false;
    const entries = entriesOn(data, date);
    const parts = parseDate(date);

    const headEl = createDivIn(doc);
    headEl.className = 'tend-month-drillhead';
    const title = createElIn(doc, 'h3');
    title.className = 'tend-month-drilltitle';
    title.textContent = formatDayTitle(date);
    const summary = createSpanIn(doc);
    summary.className = 'tend-month-drillsummary';
    summary.textContent = formatDaySummary(entries);
    const spacer = createDivIn(doc);
    spacer.className = 'tend-month-drillspacer';

    // 日待办当前只呈现「今天」，所以只有下钻的正是今天时才给这个入口。
    const toDay =
      date === state.today ? createElIn(doc, 'button') : null;
    if (toDay) {
      toDay.type = 'button';
      toDay.className = 'tend-month-drillbtn';
      toDay.setAttribute('data-tend-month-goday', date);
      toDay.textContent = t('month.goDay');
      toDay.setAttribute('title', t('month.goDayTitle'));
      toDay.addEventListener('click', () => ctx.navigate('day'));
    }

    const close = createElIn(doc, 'button');
    close.type = 'button';
    close.className = 'tend-month-drillbtn';
    close.setAttribute('data-tend-month-drill-close', '');
    close.textContent = t('month.collapse');
    close.setAttribute('aria-label', t('month.collapseAria'));
    close.addEventListener('click', () => {
      state.selected = null;
      paint();
    });

    headEl.append(title, summary, spacer);
    if (toDay) headEl.appendChild(toDay);
    headEl.appendChild(close);

    const list = createDivIn(doc);
    list.className = 'tend-month-drilllist';
    list.setAttribute('data-tend-month-drill-list', date);
    list.setAttribute('role', 'list');

    if (!entries.length) {
      const empty = createElIn(doc, 'p');
      empty.className = 'tend-month-drilempty';
      empty.textContent = parts ? t('month.drillEmptySourced') : t('month.drillEmpty');
      list.appendChild(empty);
    }

    for (const entry of entries) list.appendChild(buildDrillRow(entry));

    drill.append(headEl, list);
  }

  function buildDrillRow(entry: MonthEntry): HTMLElement {
    const row = createDivIn(doc);
    row.className = 'tend-month-row';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-month-task', entry.task.id);
    if (entry.task.status === 'done') row.classList.add('tend-month-row-done');

    const checkbox = createElIn(doc, 'button');
    checkbox.type = 'button';
    checkbox.className = 'tend-month-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', entry.task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      entry.task.status === 'done'
        ? t('month.checkbox.uncheck', { title: entry.task.title })
        : t('month.checkbox.check', { title: entry.task.title }),
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(entry.task);
    });

    const main = createDivIn(doc);
    main.className = 'tend-month-rowmain';
    const title = createDivIn(doc);
    title.className = 'tend-month-rowtitle';
    title.textContent = entry.task.title || t('month.untitled');
    const info = createDivIn(doc);
    info.className = 'tend-month-rowinfo';

    const source = createSpanIn(doc);
    source.className = 'tend-month-pill tend-month-pill-source';
    source.textContent = `${sourceLabel(entry.source)} ${entry.date.slice(5)}`;
    info.appendChild(source);

    if (entry.task.quadrant) {
      const pill = createSpanIn(doc);
      pill.className = `tend-month-pill tend-month-pill-${entry.task.quadrant.toLowerCase()}`;
      pill.textContent = entry.task.quadrant;
      info.appendChild(pill);
    }

    const project = projectOf(entry.task.projectId);
    if (project || entry.task.projectId) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-month-pill tend-month-pill-project';
      pill.textContent = project?.name ?? entry.task.projectId ?? '';
      info.appendChild(pill);
    }

    const completed = formatCompletedAtLabel(entry.task.completedAt);
    if (completed) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-month-pill tend-month-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', t('month.completedTitle', { date: entry.task.completedAt ?? '' }));
      info.appendChild(pill);
    }

    if (entry.task.estimatedMinutes && entry.task.estimatedMinutes > 0) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-month-pill tend-month-pill-est';
      pill.textContent = formatDuration(entry.task.estimatedMinutes);
      pill.setAttribute('title', t('month.estimateTitle', { minutes: entry.task.estimatedMinutes }));
      info.appendChild(pill);
    }

    if (entry.task.status === 'open' && entry.date < state.today) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-month-pill tend-month-pill-overdue';
      pill.textContent = t('month.overdue');
      info.appendChild(pill);
    }

    main.append(title, info);
    row.append(checkbox, main);
    return row;
  }

  // ---- 勾选：不改变落格口径，只写回状态 ----

  async function toggleTask(task: Task): Promise<void> {
    if (!repository) return;
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? t('month.toast.done') : t('month.toast.reopened'));
      await refresh();
    } catch (error) {
      toast(
        next === 'done'
          ? t('month.toast.completeFailed', { error: (error as Error).message })
          : t('month.toast.restoreFailed', { error: (error as Error).message }),
      );
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  const unsubscribe =
    typeof repository?.onChange === 'function'
      ? repository.onChange(() => {
          void refresh();
        })
      : () => {};

  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    // 只在跨天时重画：每秒重建网格会打断正在点的格子。
    if (todayLocal(ctx.clock.now()) !== state.today) paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeClock();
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
