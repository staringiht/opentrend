/**
 * 日历视图（F-61–F-65）。
 *
 * 这是唯一跨数据源聚合的视图，三源必须同时出现且颜色可辨：
 * - 任务行 `📅`（青碧）；
 * - `Tend/便签/*.md` 的 `date`（金）；
 * - 带 `#里程碑` 的任务行（紫）。
 *
 * 布局对照 orig-B-topnav.html：顶部一张卡（标题 + 三色图例 + 月/周/日分段控件 +
 * 翻页）下方是内容卡；月历 7 列周一起始，格内小圆点 + 标题，溢出 `+N`。
 *
 * 与原型刻意不同（原型是桩 / 写死）：
 * - 三种模式都由真实日期与真实数据重绘，切换不是只改选中样式；
 * - 今日高亮按真实今天，不写死 `i === 3` / `d === 12`；
 * - 周模式 7 张日卡按该周真实条目渲染，不消费 `WSEED`；
 * - 日模式只按便签 `start` 分块，任务行没有钟点，一律进「未定时」——
 *   不写死「原型对齐」「周例会」；
 * - 点条目经宿主 `revealLine` 打开源笔记并 `setEphemeralState({ line })`，
 *   不是弹一句「查看 11 月 X 日」；
 * - 点日期真的下钻到日模式，内容与该日数据一致。
 */
import type { Note, Project, Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import {
  addWeeks,
  buildCalendarDay,
  buildCalendarMonth,
  buildCalendarWeek,
  collectCalendarEntries,
  entryTarget,
  kindLabel,
  shiftMonth,
  startOfWeek,
  todayMonth,
  type CalendarDay,
  type CalendarEntry,
  type CalendarMonth,
  type CalendarWeek,
} from '../model/calendar';
import { resolveProject } from '../model/todo';
import { formatDuration } from '../model/day';
import { parseDate, todayLocal } from '../storage/date';
import { takeCalendarJump } from '../model/jumpIntent';
import { setIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import type { ViewRenderer } from './types';
import { createLoadingState, peekNotes, peekProjects, peekTasks } from './loading';
import { createVersionedMemo } from './modelCache';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';

type CalendarMode = 'month' | 'week' | 'day';

const MODE_LABEL: Readonly<Record<CalendarMode, string>> = {
  month: t('calendar.mode.month'),
  week: t('calendar.mode.week'),
  day: t('calendar.mode.day'),
};

const CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.4" y="4.6" ' +
  'width="17.2" height="15.4" rx="3.2"/><path d="M3.4 9.4h17.2"/><path d="M8.2 3.2v3"/>' +
  '<path d="M15.8 3.2v3"/></svg>';

/** 渲染日历视图。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;

  const initialToday = todayLocal(ctx.clock.now());
  const jumpDate = takeCalendarJump();
  const initialDate = jumpDate && parseDate(jumpDate) ? jumpDate : initialToday;
  const initialMonth = todayMonth(initialDate);

  const state = {
    mode: (jumpDate && parseDate(jumpDate) ? 'day' : 'month') as CalendarMode,
    /** 月模式锚点。 */
    year: initialMonth.year,
    month: initialMonth.month,
    /** 周模式锚点（该周任意一天）。 */
    weekAnchor: startOfWeek(initialDate),
    /** 日模式日期。 */
    dayDate: initialDate,
    today: initialToday,
    tasks: [] as Task[],
    notes: [] as Note[],
    projects: [] as Project[],
    /** 最近一次定位的条目 id，用于短暂高亮。 */
    locatedId: null as string | null,
    loading: false,
    pendingReload: false,
    disposed: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-calendar';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- 标题卡 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-calendar-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-calendar-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-calendar-title';
  // 原型页头只有「日历总览 任务 + 便签 + 里程碑」：标题前无图标，
  // 标题下也没有范围 / 图例说明行；月 / 周 / 日分段保持在右上。
  const headingTitle = createSpanIn(doc);
  headingTitle.className = 'tend-calendar-heading';
  headingTitle.textContent = t('calendar.title');
  const headingScope = createSpanIn(doc);
  headingScope.className = 'tend-calendar-scope';
  headingScope.textContent = t('calendar.scope');
  heading.append(headingTitle, headingScope);
  const headingRange = createSpanIn(doc);
  headingRange.className = 'tend-calendar-daterange';
  headingRange.setAttribute('data-tend-calendar-daterange', '');
  headText.append(heading, headingRange);

  const tools = createDivIn(doc);
  tools.className = 'tend-calendar-tools';

  // 月 / 周 / 日分段控件
  const segment = createDivIn(doc);
  segment.className = 'tend-calendar-seg';
  segment.setAttribute('role', 'group');
  segment.setAttribute('aria-label', t('calendar.modeAria'));
  const modeButtons = new Map<CalendarMode, HTMLButtonElement>();
  for (const mode of ['month', 'week', 'day'] as CalendarMode[]) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-calendar-segbtn';
    button.textContent = MODE_LABEL[mode];
    button.setAttribute('data-tend-calendar-mode', mode);
    button.setAttribute('aria-pressed', mode === state.mode ? 'true' : 'false');
    button.addEventListener('click', () => setMode(mode));
    segment.appendChild(button);
    modeButtons.set(mode, button);
  }

  // 翻页控件：原型没有，保留能力但收成次级（跟随分段控件的次级字号）。
  // 「今天」按钮已按原型删除，不再占页头一层。
  const nav = createDivIn(doc);
  nav.className = 'tend-calendar-nav tend-calendar-nav-secondary';
  const prev = navButton('‹', t('calendar.prev'));
  prev.setAttribute('data-tend-calendar-prev', '');
  const next = navButton('›', t('calendar.next'));
  next.setAttribute('data-tend-calendar-next', '');
  nav.append(prev, next);

  tools.append(segment, nav);
  head.append(headText, tools);

  // ---- 内容卡 ----
  const card = createElIn(doc, 'section');
  card.className = 'tend-calendar-card';

  const body = createDivIn(doc);
  body.className = 'tend-calendar-body';
  body.setAttribute('data-tend-calendar-mode', state.mode);

  card.appendChild(body);
  root.append(head, card);

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-calendar-navbtn';
    button.textContent = label;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  }

  // ---- 模式切换（F-61） ----

  function setMode(mode: CalendarMode): void {
    if (mode === state.mode) return;
    state.mode = mode;
    paint();
  }

  function shift(delta: number): void {
    if (state.mode === 'month') {
      const next = shiftMonth(state.year, state.month, delta);
      state.year = next.year;
      state.month = next.month;
    } else if (state.mode === 'week') {
      state.weekAnchor = addWeeks(state.weekAnchor, delta);
      state.dayDate = state.weekAnchor;
    } else {
      state.dayDate = addDay(state.dayDate, delta);
    }
    paint();
  }

  prev.addEventListener('click', () => shift(-1));
  next.addEventListener('click', () => shift(1));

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
      const [tasks, notes, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listNotes === 'function'
          ? repository.listNotes()
          : Promise.resolve([] as Note[]),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([] as Project[]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.notes = notes;
      state.projects = projects;
      paint();
    } catch (error) {
      if (!state.disposed) {
        ctx.toast.show(t('calendar.loadFailed', { error: (error as Error).message }));
      }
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

  const entriesMemo = createVersionedMemo(
    (tasks: readonly Task[], notes: readonly Note[]) => collectCalendarEntries(tasks, notes),
  );

  function paint(): void {
    if (state.disposed) return;
    state.today = todayLocal(ctx.clock.now());
    const entries = entriesMemo.get(state.tasks, state.notes);

    body.textContent = '';
    body.setAttribute('data-tend-calendar-mode', state.mode);
    for (const [mode, button] of modeButtons) {
      const on = mode === state.mode;
      button.classList.toggle('tend-calendar-segbtn-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    if (state.mode === 'month') {
      const data = buildCalendarMonth(entries, state.year, state.month, state.today);
      paintMonth(data);
    } else if (state.mode === 'week') {
      const data = buildCalendarWeek(entries, state.weekAnchor, state.today);
      paintWeek(data);
    } else {
      const data = buildCalendarDay(entries, state.dayDate, state.today);
      paintDay(data);
    }
  }

  function paintHead(title: string, counts: { total: number }): void {
    // 当前日期 / 范围在页头明确可见；条数等信息仍收进 aria-label。
    headingRange.textContent = title;
    heading.setAttribute(
      'aria-label',
      t('calendar.headingAria', { title, total: counts.total }),
    );
    root.setAttribute('data-tend-calendar-range', title);
  }

  // ---- F-62 月模式 ----

  function paintMonth(data: CalendarMonth): void {
    paintHead(data.title, data.counts);
    root.setAttribute('data-tend-calendar-view', `month:${data.year}-${pad2(data.month)}`);

    const grid = createDivIn(doc);
    grid.className = 'tend-calendar-grid';
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', t('calendar.gridAria'));

    const weekdays = createDivIn(doc);
    weekdays.className = 'tend-calendar-weekdays';
    weekdays.setAttribute('role', 'row');
    for (const label of data.weekdayLabels) {
      const cell = createDivIn(doc);
      cell.className = 'tend-calendar-weekday';
      cell.setAttribute('role', 'columnheader');
      cell.textContent = label;
      weekdays.appendChild(cell);
    }

    const days = createDivIn(doc);
    days.className = 'tend-calendar-days';
    days.setAttribute('role', 'rowgroup');

    for (let start = 0; start < data.cells.length; start += 7) {
      const row = createDivIn(doc);
      row.className = 'tend-calendar-week';
      row.setAttribute('role', 'row');
      for (const cell of data.cells.slice(start, start + 7)) {
        row.appendChild(buildMonthCell(cell));
      }
      days.appendChild(row);
    }

    grid.append(weekdays, days);
    body.appendChild(grid);
  }

  function buildMonthCell(cell: CalendarMonth['cells'][number]): HTMLElement {
    const el = createDivIn(doc);
    el.className = 'tend-calendar-cell';
    el.setAttribute('role', 'gridcell');

    if (!cell.date) {
      el.classList.add('tend-calendar-cell-out');
      el.setAttribute('aria-hidden', 'true');
      return el;
    }

    el.setAttribute('data-tend-calendar-day', cell.date);
    el.tabIndex = 0;
    if (cell.isToday) el.classList.add('tend-calendar-cell-today');
    if (state.dayDate === cell.date && state.mode === 'day') {
      el.classList.add('tend-calendar-cell-selected');
    }

    const top = createDivIn(doc);
    top.className = 'tend-calendar-celltop';
    const number = createSpanIn(doc);
    number.className = 'tend-calendar-daynum';
    number.textContent = String(cell.day);
    top.appendChild(number);
    // 今日只靠浅描边高亮，格内不再叠「今天」徽章（原型没有）。
    if (cell.entries.length) {
      const count = createSpanIn(doc);
      count.className = 'tend-calendar-daycount';
      count.setAttribute('data-tend-calendar-count', cell.date);
      count.textContent = String(cell.entries.length);
      top.appendChild(count);
    }

    const list = createDivIn(doc);
    list.className = 'tend-calendar-marks';
    // 格内最多 2 条 + `+N`：与月待办（F-54）同一口径，避免标题被裁成半行。
    const preview = cell.entries.slice(0, 2);
    for (const entry of preview) list.appendChild(buildSmallEntry(entry));
    if (cell.entries.length > preview.length) {
      const more = createSpanIn(doc);
      more.className = 'tend-calendar-more';
      more.textContent = `+${cell.entries.length - preview.length}`;
      list.appendChild(more);
    }

    el.append(top, list);

    const openDay = (): void => {
      state.dayDate = cell.date!;
      state.mode = 'day';
      paint();
    };
    el.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.tend-calendar-entry')) return;
      openDay();
    });
    el.addEventListener('keydown', (event) => {
      if (event.target !== el) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openDay();
      }
    });

    el.setAttribute(
      'aria-label',
      t('calendar.cellAria', { date: cell.date, count: cell.entries.length }),
    );
    return el;
  }

  /** 格内 / 日卡里的小条目。 */
  function buildSmallEntry(entry: CalendarEntry): HTMLElement {
    const item = createElIn(doc, 'button');
    item.type = 'button';
    item.className = `tend-calendar-entry tend-calendar-kind-${entry.kind}`;
    item.setAttribute('data-tend-calendar-entry', entry.id);
    item.setAttribute('data-tend-calendar-kind', entry.kind);
    if (state.locatedId === entry.id) item.classList.add('tend-calendar-entry-located');
    if (entry.done) item.classList.add('tend-calendar-entry-done');
    item.setAttribute('title', entryTitle(entry));
    const dot = createElIn(doc, 'i');
    dot.className = 'tend-calendar-dot';
    const text = createSpanIn(doc);
    text.className = 'tend-calendar-entrytitle';
    text.textContent = entry.title;
    // 格内只留短标题 + 色点（原型口径）；钟点留在 title 提示与日模式下钻里。
    item.append(dot, text);
    item.addEventListener('click', (event) => {
      event.stopPropagation();
      void openSource(entry);
    });
    return item;
  }

  // ---- F-63 周模式 ----

  function paintWeek(data: CalendarWeek): void {
    paintHead(t('calendar.weekTitle', { week: data.isoWeek, range: data.title }), data.counts);
    root.setAttribute('data-tend-calendar-view', `week:${data.start}`);

    const board = createDivIn(doc);
    board.className = 'tend-calendar-weekboard';
    board.setAttribute('role', 'list');

    for (const day of data.days) {
      const cardEl = createElIn(doc, 'section');
      cardEl.className = 'tend-calendar-daycard';
      cardEl.setAttribute('data-tend-calendar-weekday', day.date);
      cardEl.setAttribute('role', 'listitem');
      if (day.isToday) cardEl.classList.add('tend-calendar-daycard-today');

      const headEl = createElIn(doc, 'header');
      headEl.className = 'tend-calendar-daycardhead';
      headEl.tabIndex = 0;
      const weekday = createElIn(doc, 'b');
      weekday.className = 'tend-calendar-daycardweekday';
      weekday.textContent = day.weekday;
      // 今日列只靠暖底 / 描边高亮，不在列头插「今天」徽章（与原型周视图一致）。
      const date = createSpanIn(doc);
      date.className = 'tend-calendar-daycarddate';
      date.textContent = day.shortDate;
      const count = createSpanIn(doc);
      count.className = 'tend-calendar-daycardcount';
      count.textContent = String(day.entries.length);
      headEl.append(weekday, date, count);

      const openDay = (): void => {
        state.dayDate = day.date;
        state.mode = 'day';
        paint();
      };
      headEl.addEventListener('click', openDay);
      headEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openDay();
        }
      });
      headEl.setAttribute(
        'aria-label',
        t('calendar.dayCardAria', { weekday: day.weekday, date: day.shortDate }),
      );

      const list = createDivIn(doc);
      list.className = 'tend-calendar-daycardlist';
      list.setAttribute('role', 'list');
      if (!day.entries.length) {
        const empty = createElIn(doc, 'p');
        empty.className = 'tend-calendar-daycardempty';
        empty.textContent = day.isToday
          ? t('calendar.dayEmpty.today')
          : t('calendar.dayEmpty.none');
        list.appendChild(empty);
      } else {
        for (const entry of day.entries) list.appendChild(buildSmallEntry(entry));
      }

      cardEl.append(headEl, list);
      board.appendChild(cardEl);
    }

    body.appendChild(board);
  }

  // ---- F-64 日模式 ----

  function paintDay(data: CalendarDay): void {
    paintHead(
      data.isToday ? t('calendar.dayTitleToday', { title: data.title }) : data.title,
      data.counts,
    );
    root.setAttribute('data-tend-calendar-view', `day:${data.date}`);

    const wrap = createDivIn(doc);
    wrap.className = 'tend-calendar-dayview';

    if (!data.counts.total) {
      const empty = createDivIn(doc);
      empty.className = 'tend-calendar-empty';
      empty.setAttribute('data-tend-calendar-empty', '');
      const emptyIcon = createDivIn(doc);
      emptyIcon.className = 'tend-calendar-emptyico';
      setIcon(emptyIcon, CALENDAR_ICON);
      const emptyText = createElIn(doc, 'p');
      emptyText.className = 'tend-calendar-emptytext';
      emptyText.textContent = t('calendar.empty');
      empty.append(emptyIcon, emptyText);
      wrap.appendChild(empty);
    } else {
      // 定时块：只画有数据的钟点，不补齐 24 小时空行、不伪造时间。
      for (const block of data.timed) {
        const row = createDivIn(doc);
        row.className = 'tend-calendar-block';
        row.setAttribute('data-tend-calendar-block', block.hour);
        const hour = createDivIn(doc);
        hour.className = 'tend-calendar-blockhour';
        hour.textContent = block.hour;
        const list = createDivIn(doc);
        list.className = 'tend-calendar-blocklist';
        for (const entry of block.entries) list.appendChild(buildDayEntry(entry));
        row.append(hour, list);
        wrap.appendChild(row);
      }

      if (data.untimed.length) {
        const row = createDivIn(doc);
        row.className = 'tend-calendar-block tend-calendar-block-untimed';
        row.setAttribute('data-tend-calendar-block', 'untimed');
        const hour = createDivIn(doc);
        hour.className = 'tend-calendar-blockhour';
        hour.textContent = t('calendar.untimed');
        const list = createDivIn(doc);
        list.className = 'tend-calendar-blocklist';
        for (const entry of data.untimed) list.appendChild(buildDayEntry(entry));
        row.append(hour, list);
        wrap.appendChild(row);
      }
    }

    body.appendChild(wrap);
  }

  function buildDayEntry(entry: CalendarEntry): HTMLElement {
    const row = createElIn(doc, 'button');
    row.type = 'button';
    row.className = `tend-calendar-dayentry tend-calendar-kind-${entry.kind}`;
    row.setAttribute('data-tend-calendar-entry', entry.id);
    row.setAttribute('data-tend-calendar-kind', entry.kind);
    if (state.locatedId === entry.id) row.classList.add('tend-calendar-entry-located');
    if (entry.done) row.classList.add('tend-calendar-entry-done');

    const dot = createElIn(doc, 'i');
    dot.className = 'tend-calendar-dot';

    const main = createSpanIn(doc);
    main.className = 'tend-calendar-dayentrymain';
    const title = createSpanIn(doc);
    title.className = 'tend-calendar-dayentrytitle';
    title.textContent = entry.title;
    const metaLine = createSpanIn(doc);
    metaLine.className = 'tend-calendar-dayentrymeta';
    const parts: string[] = [kindLabel(entry.kind)];
    if (entry.projectId) parts.push(projectOf(entry.projectId)?.name ?? entry.projectId);
    if (entry.durationMinutes) parts.push(formatDuration(entry.durationMinutes));
    if (entry.time) parts.push(entry.time);
    metaLine.textContent = parts.join(' · ');
    main.append(title, metaLine);

    const path = createSpanIn(doc);
    path.className = 'tend-calendar-dayentrypath';
    path.textContent = entry.filePath;

    row.append(dot, main, path);
    row.setAttribute('title', entryTitle(entry));
    row.addEventListener('click', () => {
      void openSource(entry);
    });
    return row;
  }

  // ---- F-65 跳转源笔记对应行 ----

  function entryTitle(entry: CalendarEntry): string {
    const target = entryTarget(entry);
    return t('calendar.entryTitle', {
      title: entry.title,
      kind: kindLabel(entry.kind),
      path: target.path,
      line: target.line + 1,
    });
  }

  async function openSource(entry: CalendarEntry): Promise<void> {
    const target = entryTarget(entry);
    state.locatedId = entry.id;
    for (const el of body.querySelectorAll('.tend-calendar-entry-located')) {
      el.classList.remove('tend-calendar-entry-located');
    }
    const entryEl = body.querySelector<HTMLElement>(
      `[data-tend-calendar-entry="${window.CSS?.escape ? window.CSS.escape(entry.id) : entry.id.replace(/["\\]/g, '\\$&')}"]`,
    );
    if (entryEl) entryEl.classList.add('tend-calendar-entry-located');
    else paint();
    if (typeof ctx.plugin.revealLine === 'function') {
      try {
        const ok = await ctx.plugin.revealLine(target.path, target.line);
        if (ok) {
          ctx.toast.show(
            t('calendar.located', { path: target.path, line: target.line + 1 }),
          );
          clearLocated();
          return;
        }
        ctx.toast.show(t('calendar.openFailed', { path: target.path }));
      } catch (error) {
        ctx.toast.show(t('calendar.locateFailed', { error: (error as Error).message }));
      }
    } else {
      ctx.toast.show(
        t('calendar.locateUnsupported', { path: target.path, line: target.line + 1 }),
      );
    }
    clearLocated();
  }

  function clearLocated(): void {
    if (state.disposed) return;
    window.setTimeout(() => {
      if (state.disposed) return;
      state.locatedId = null;
      for (const el of body.querySelectorAll('.tend-calendar-entry-located')) {
        el.classList.remove('tend-calendar-entry-located');
      }
    }, 1600);
  }

  // ---- 订阅与清理 ----

  const unsubscribe = subscribeRepositoryRefresh(repository, refresh, undefined, ctx.suspension);

  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    // 只在跨天时重绘：每秒重画会打断按钮焦点与滚动位置。
    const today = todayLocal(ctx.clock.now());
    if (today === state.today) return;
    state.today = today;
    paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeClock();
    root.remove();
  });

  const tasksSnapshot = peekTasks(repository);
  const notesSnapshot = peekNotes(repository);
  const projectsSnapshot = peekProjects(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (notesSnapshot !== null) state.notes = notesSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  if (tasksSnapshot !== null || notesSnapshot !== null || projectsSnapshot !== null) {
    paint();
  } else {
    loadingState.show();
  }
  void refresh();
};

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function addDay(value: string, days: number): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return value;
  const date = new Date(
    Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]) + days),
  );
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}
