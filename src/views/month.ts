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
import { setIcon } from '../ui/dom';
import type { ViewRenderer } from './types';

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

  const root = doc.createElement('div');
  root.className = 'tend-month';
  container.appendChild(root);

  // ---- F-51 / F-55 标题 + 翻页 ----
  const head = doc.createElement('section');
  head.className = 'tend-month-head';

  const headText = doc.createElement('div');
  headText.className = 'tend-month-headtext';
  const heading = doc.createElement('h2');
  heading.className = 'tend-month-title';
  const headingTitle = doc.createElement('span');
  headingTitle.className = 'tend-month-range';
  const meta = doc.createElement('span');
  meta.className = 'tend-month-meta';
  heading.append(headingTitle, meta);
  // 原型标题下没有说明行：落列口径留在单元格 title 与下钻里，不再占一行。
  headText.append(heading);

  const actions = doc.createElement('div');
  actions.className = 'tend-month-actions';

  const prev = navButton('‹', '上一月');
  prev.setAttribute('data-tend-month-prev', '');
  const todayButton = navButton('本月', '回到包含今天的那一月');
  todayButton.setAttribute('data-tend-month-today', '');
  todayButton.classList.add('tend-month-todaybtn');
  const next = navButton('›', '下一月');
  next.setAttribute('data-tend-month-next', '');
  actions.append(prev, todayButton, next);
  head.append(headText, actions);

  // ---- F-52 / F-54 月历网格 ----
  const card = doc.createElement('section');
  card.className = 'tend-month-card';

  const grid = doc.createElement('div');
  grid.className = 'tend-month-grid';
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', '月历');

  const weekdayRow = doc.createElement('div');
  weekdayRow.className = 'tend-month-weekdays';
  weekdayRow.setAttribute('role', 'row');

  const body = doc.createElement('div');
  body.className = 'tend-month-days';
  body.setAttribute('role', 'rowgroup');

  card.append(weekdayRow, body);

  // ---- F-56 下钻 ----
  const drill = doc.createElement('section');
  drill.className = 'tend-month-drill';
  drill.hidden = true;
  drill.setAttribute('data-tend-month-drill', '');

  root.append(head, card, drill);

  const toast = (message: string): void => ctx.toast.show(message);

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = doc.createElement('button');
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
    if (!repository || typeof repository.listTasks !== 'function') return;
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
      if (!state.disposed) toast(`月待办加载失败：${(error as Error).message}`);
    } finally {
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
      `${monthTitle(current.year, current.month)}，${formatMonthMeta(current)}`,
    );
    root.setAttribute('data-tend-month', `${current.year}-${String(current.month).padStart(2, '0')}`);

    paintWeekdays(current);
    paintDays(current);
    paintDrill(current);
  }

  function paintWeekdays(data: MonthGrid): void {
    weekdayRow.textContent = '';
    for (const label of data.weekdayLabels) {
      const cell = doc.createElement('div');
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
      const row = doc.createElement('div');
      row.className = 'tend-month-week';
      row.setAttribute('role', 'row');
      for (const cell of data.cells.slice(start, start + 7)) {
        row.appendChild(buildCell(cell, data));
      }
      body.appendChild(row);
    }
  }

  function buildCell(cell: MonthCell, data: MonthGrid): HTMLElement {
    const el = doc.createElement('div');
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

    const top = doc.createElement('div');
    top.className = 'tend-month-celltop';
    const number = doc.createElement('span');
    number.className = 'tend-month-daynum';
    number.textContent = String(cell.day);
    const count = doc.createElement('span');
    count.className = 'tend-month-daycount';
    if (cell.entries.length) {
      count.textContent = String(cell.entries.length);
      count.setAttribute('data-tend-month-count', cell.date);
    }
    top.append(number, count);

    const marks = doc.createElement('div');
    marks.className = 'tend-month-marks';

    const preview = cellPreview(cell.entries);
    for (const entry of preview.titles) {
      marks.appendChild(buildMark(entry));
    }
    if (preview.overflow > 0) {
      const more = doc.createElement('span');
      more.className = 'tend-month-more';
      more.setAttribute('data-tend-month-more', cell.date);
      more.textContent = `+${preview.overflow}`;
      more.setAttribute('title', `还有 ${preview.overflow} 项`);
      marks.appendChild(more);
    }

    const label =
      `${data.year} 年 ${data.month} 月 ${cell.day} 日，${cell.entries.length} 项` +
      (cell.isToday ? '，今天' : '');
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
    const row = doc.createElement('span');
    row.className = 'tend-month-mark';
    if (entry.task.status === 'done') row.classList.add('tend-month-mark-done');
    else if (entry.date < state.today) row.classList.add('tend-month-mark-overdue');
    else if (entry.source === 'due') row.classList.add('tend-month-mark-due');

    const dot = doc.createElement('i');
    dot.className = 'tend-month-dot';
    const title = doc.createElement('span');
    title.className = 'tend-month-marktitle';
    title.textContent = entry.task.title || '（无标题任务）';
    row.append(dot, title);
    row.setAttribute('title', `${entry.task.title}｜${sourceLabel(entry.source)} ${entry.date}`);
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

    const headEl = doc.createElement('div');
    headEl.className = 'tend-month-drillhead';
    const title = doc.createElement('h3');
    title.className = 'tend-month-drilltitle';
    title.textContent = formatDayTitle(date);
    const summary = doc.createElement('span');
    summary.className = 'tend-month-drillsummary';
    summary.textContent = formatDaySummary(entries);
    const spacer = doc.createElement('div');
    spacer.className = 'tend-month-drillspacer';

    // 日待办当前只呈现「今天」，所以只有下钻的正是今天时才给这个入口。
    const toDay =
      date === state.today ? doc.createElement('button') : null;
    if (toDay) {
      toDay.type = 'button';
      toDay.className = 'tend-month-drillbtn';
      toDay.setAttribute('data-tend-month-goday', date);
      toDay.textContent = '看日待办';
      toDay.setAttribute('title', '切到日待办（今天）');
      toDay.addEventListener('click', () => ctx.navigate('day'));
    }

    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'tend-month-drillbtn';
    close.setAttribute('data-tend-month-drill-close', '');
    close.textContent = '收起';
    close.setAttribute('aria-label', '收起这一天的任务');
    close.addEventListener('click', () => {
      state.selected = null;
      paint();
    });

    headEl.append(title, summary, spacer);
    if (toDay) headEl.appendChild(toDay);
    headEl.appendChild(close);

    const list = doc.createElement('div');
    list.className = 'tend-month-drilllist';
    list.setAttribute('data-tend-month-drill-list', date);
    list.setAttribute('role', 'list');

    if (!entries.length) {
      const empty = doc.createElement('p');
      empty.className = 'tend-month-drilempty';
      empty.textContent = parts
        ? `这一天没有带 ⏳ 或 📅 的任务。`
        : '这一天没有任务。';
      list.appendChild(empty);
    }

    for (const entry of entries) list.appendChild(buildDrillRow(entry));

    drill.append(headEl, list);
  }

  function buildDrillRow(entry: MonthEntry): HTMLElement {
    const row = doc.createElement('div');
    row.className = 'tend-month-row';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-month-task', entry.task.id);
    if (entry.task.status === 'done') row.classList.add('tend-month-row-done');

    const checkbox = doc.createElement('button');
    checkbox.type = 'button';
    checkbox.className = 'tend-month-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', entry.task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      entry.task.status === 'done' ? `取消完成：${entry.task.title}` : `完成：${entry.task.title}`,
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(entry.task);
    });

    const main = doc.createElement('div');
    main.className = 'tend-month-rowmain';
    const title = doc.createElement('div');
    title.className = 'tend-month-rowtitle';
    title.textContent = entry.task.title || '（无标题任务）';
    const info = document.createElement('div');
    info.className = 'tend-month-rowinfo';

    const source = doc.createElement('span');
    source.className = 'tend-month-pill tend-month-pill-source';
    source.textContent = `${sourceLabel(entry.source)} ${entry.date.slice(5)}`;
    info.appendChild(source);

    if (entry.task.quadrant) {
      const pill = doc.createElement('span');
      pill.className = `tend-month-pill tend-month-pill-${entry.task.quadrant.toLowerCase()}`;
      pill.textContent = entry.task.quadrant;
      info.appendChild(pill);
    }

    const project = projectOf(entry.task.projectId);
    if (project || entry.task.projectId) {
      const pill = doc.createElement('span');
      pill.className = 'tend-month-pill tend-month-pill-project';
      pill.textContent = project?.name ?? entry.task.projectId ?? '';
      info.appendChild(pill);
    }

    const completed = formatCompletedAtLabel(entry.task.completedAt);
    if (completed) {
      const pill = doc.createElement('span');
      pill.className = 'tend-month-pill tend-month-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', `完成时间：${entry.task.completedAt}`);
      info.appendChild(pill);
    }

    if (entry.task.estimatedMinutes && entry.task.estimatedMinutes > 0) {
      const pill = doc.createElement('span');
      pill.className = 'tend-month-pill tend-month-pill-est';
      pill.textContent = formatDuration(entry.task.estimatedMinutes);
      pill.setAttribute('title', `估时 ${entry.task.estimatedMinutes} 分钟`);
      info.appendChild(pill);
    }

    if (entry.task.status === 'open' && entry.date < state.today) {
      const pill = document.createElement('span');
      pill.className = 'tend-month-pill tend-month-pill-overdue';
      pill.textContent = '逾期';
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
      toast(next === 'done' ? '已完成' : '已恢复');
      await refresh();
    } catch (error) {
      toast(`${next === 'done' ? '完成' : '恢复'}失败：${(error as Error).message}`);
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

  paint();
  void refresh();
};
