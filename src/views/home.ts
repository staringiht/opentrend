/**
 * 首页 · 小便签（F-13–F-22）＋ 0.7.6 全部便签历史列表。
 *
 * 左：紧凑问候卡 +「全部便签」列表卡（搜索 / 全部·今天·更早筛选 / 日期分组）。
 * 右：24 小时便签时间线（按日切换、当前时间线、便签卡、空态、双击新建、拖拽改时间）。
 *
 * 数据边界：便签与任务全部走 `TendRepository`，订阅 onChange 刷新；
 * 时间由壳的全局时钟驱动，视图卸载时取消订阅。
 */
import {
  createIcon,
  createDivIn,
  createElIn,
  createSpanIn,
  setIcon,
  setIconText,
} from '../ui/dom';
import { language, t } from '../i18n';
import type { ViewRenderer } from './types';
import { mountTodayFocusCard } from '../ui/todayFocusCard';
import { createTaskQuickActionsController } from '../ui/taskQuickActions';
import { createLoadingState, peekNotes, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { buildRenderSignature, contentFingerprint } from './renderSignature';
import type { Note, NoteSummary, Project, Task } from '../model/types';
import { takeHomeNoteJump } from '../model/jumpIntent';
import {
  DAY_HEIGHT,
  NOTE_COLORS,
  clampNoteDuration,
  completionSummary,
  dateRelation,
  filterHomeNotes,
  formatChineseDate,
  formatNoteMeta,
  formatShortDate,
  greetingText,
  groupHomeNotes,
  hourLabels,
  minutesToPercent,
  minutesToTime,
  normalizeNoteColor,
  noteGroupLabel,
  noteLayout,
  noteMatchesQuery,
  noteSummary,
  noteTimeLabel,
  noteTitle,
  notesForDate,
  nowLabel,
  nowLinePercent,
  pointToMinutes,
  shiftDay,
  snapMinutes,
  timeToMinutes,
  todayOf,
} from '../model/home';
import type { HomeNoteFilter } from '../model/home';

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

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.4 15.4L20.5 20.5"/></svg>';

const CHEVRON_LEFT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M14.5 6l-6 6 6 6"/></svg>';

const CHEVRON_RIGHT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9.5 6l6 6-6 6"/></svg>';

const BACK_TODAY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

const FILTERS: readonly HomeNoteFilter[] = ['all', 'today', 'earlier'];
const FILTER_LABEL_KEYS = {
  all: 'home.notes.filter.all',
  today: 'home.notes.filter.today',
  earlier: 'home.notes.filter.earlier',
} as const;

/** 渲染首页。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  let pendingNoteId = takeHomeNoteJump();
  const pulseTimers = new Set<number>();
  const initialToday = todayOf(ctx.clock.now());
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
    lastDate: initialToday,
    /** 右侧时间线当前查看的日期。 */
    displayedDate: initialToday,
    /** 左右两侧共同选中的便签 id。 */
    selectedId: null as string | null,
    /** 左侧搜索词与分段筛选。 */
    query: '',
    filter: 'all' as HomeNoteFilter,
  };
  /** 左侧「全部便签」分页渲染上限：首屏 50 条，滚动到底再 +50。 */
  let noteRenderLimit = 50;
  let refreshToken = 0;
  let lastRenderSignature: string | null = null;
  /** 全量便签元数据（只含 frontmatter），用于计数 / 筛选 / 日期分组。 */
  let noteSummaries: NoteSummary[] = [];
  /** 已水合的便签正文/完整字段，按 id 缓存，避免未展示便签触发正文读盘。 */
  const noteCacheById = new Map<string, Note>();

  function toNoteSummary(note: Note): NoteSummary {
    return {
      id: note.id,
      filePath: note.filePath,
      date: note.date,
      startTime: note.startTime,
      durationMinutes: note.durationMinutes,
      color: note.color,
      width: note.width,
      height: note.height,
      starred: note.starred,
      linkedNote: note.linkedNote,
    };
  }

  function materializeNote(summary: NoteSummary): Note {
    const cached = noteCacheById.get(summary.id);
    return {
      ...(cached ?? { id: summary.id, filePath: summary.filePath, content: '' }),
      id: summary.id,
      filePath: summary.filePath,
      date: summary.date,
      startTime: summary.startTime,
      durationMinutes: summary.durationMinutes,
      color: summary.color,
      width: summary.width,
      height: summary.height,
      starred: summary.starred,
      linkedNote: summary.linkedNote,
      content: cached?.content ?? '',
    };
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

  function renderSignature(taskVersion?: number): string | null {
    return buildRenderSignature(
      ctx.plugin.repository,
      [
        todayOf(ctx.clock.now()),
        state.displayedDate,
        state.selectedId,
        state.query,
        state.filter,
        noteRenderLimit,
        language,
        ctx.plugin.settings.nickname,
        ctx.plugin.settings.motto,
        contentFingerprint(state.notes),
        contentFingerprint(state.projects),
      ],
      taskVersion,
    );
  }

  const root = createDivIn(doc);
  root.className = 'tend-home';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);
  const focusSlot = createDivIn(doc);
  focusSlot.className = 'tend-today-focus-slot';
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
    today: initialToday,
    onToggle: (task) => toggleHomeFocusTask(task),
    onBeforeRender: (container) => quickActions.pruneWithin(container),
    onRowMount: (row, task) => quickActions.attach(row, task),
  });

  // ---- 左栏：问候卡 + 全部便签列表 ----
  const side = createDivIn(doc);
  side.className = 'tend-home-side';

  const greet = createElIn(doc, 'section');
  greet.className = 'tend-greet';
  greet.setAttribute('aria-label', t('home.aria.greeting'));

  const greetTop = createDivIn(doc);
  greetTop.className = 'tend-greet-top';
  const greetRow = createDivIn(doc);
  greetRow.className = 'tend-greet-hi';
  const greetText = createSpanIn(doc);
  greetText.className = 'tend-greet-text';
  greetRow.appendChild(greetText);

  const greetDate = createDivIn(doc);
  greetDate.className = 'tend-greet-date';
  greetTop.append(greetRow, greetDate);

  const duo = createDivIn(doc);
  duo.className = 'tend-greet-duo';
  const monthBox = metricBox(doc, t('home.metric.month'));
  const yearBox = metricBox(doc, t('home.metric.year'));
  duo.append(monthBox.box, yearBox.box);

  const motto = createElIn(doc, 'p');
  motto.className = 'tend-greet-motto';

  greet.append(greetTop, duo, motto);

  // ---- 全部便签列表卡 ----
  const notesCard = createElIn(doc, 'section');
  notesCard.className = 'tend-notes';
  notesCard.setAttribute('aria-label', t('home.notes.aria'));

  const notesHead = createDivIn(doc);
  notesHead.className = 'tend-notes-head';

  const notesTitleRow = createDivIn(doc);
  notesTitleRow.className = 'tend-notes-titlerow';
  const notesTitle = createElIn(doc, 'h2');
  notesTitle.className = 'tend-notes-title';
  const notesTitleBar = createElIn(doc, 'i');
  const notesTitleText = createSpanIn(doc);
  notesTitleText.textContent = t('home.notes.title');
  notesTitle.append(notesTitleBar, notesTitleText);
  const notesCount = createSpanIn(doc);
  notesCount.className = 'tend-notes-count';
  notesTitleRow.append(notesTitle, notesCount);

  const search = createDivIn(doc);
  search.className = 'tend-search';
  const searchIcon = createIcon(SEARCH_ICON, doc);
  if (searchIcon) search.appendChild(searchIcon);
  const searchInput = createElIn(doc, 'input');
  searchInput.type = 'search';
  searchInput.className = 'tend-search-input';
  searchInput.placeholder = t('home.notes.searchPlaceholder');
  searchInput.setAttribute('aria-label', t('home.notes.searchAria'));
  searchInput.autocomplete = 'off';
  const searchClear = createElIn(doc, 'button');
  searchClear.type = 'button';
  searchClear.className = 'tend-search-clear';
  searchClear.setAttribute('aria-label', t('home.notes.clearSearch'));
  searchClear.textContent = '×';
  searchClear.hidden = true;
  search.append(searchInput, searchClear);

  const seg = createDivIn(doc);
  seg.className = 'tend-seg';
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', t('home.notes.filterAria'));
  const segButtons = new Map<HomeNoteFilter, HTMLButtonElement>();
  for (const filter of FILTERS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.setAttribute('data-filter', filter);
    button.setAttribute('aria-pressed', filter === 'all' ? 'true' : 'false');
    button.textContent = t(FILTER_LABEL_KEYS[filter]);
    button.addEventListener('click', () => {
      state.filter = filter;
      noteRenderLimit = 50;
      renderNotesList();
    });
    segButtons.set(filter, button);
    seg.appendChild(button);
  }

  notesHead.append(notesTitleRow, search, seg);

  const notesListEl = createDivIn(doc);
  notesListEl.className = 'tend-notes-list';
  const onNotesScroll = (): void => {
    if (state.disposed) return;
    const nearBottom =
      notesListEl.scrollTop + notesListEl.clientHeight >= notesListEl.scrollHeight - 80;
    if (!nearBottom) return;
    const today = todayOf(ctx.clock.now());
    const total = filterHomeNotes(state.notes, today, state.query, state.filter).length;
    if (noteRenderLimit >= total) return;
    noteRenderLimit += 50;
    renderNotesList();
    void hydrateVisibleNotes();
  };
  notesListEl.addEventListener('scroll', onNotesScroll);

  notesCard.append(notesHead, notesListEl);
  side.append(greet, notesCard);

  // ---- 右：便签时间轴（F-18–F-22） ----
  const timeline = createElIn(doc, 'section');
  timeline.className = 'tend-tl';
  timeline.setAttribute('aria-label', t('home.aria.timeline'));

  const tlHead = createElIn(doc, 'h2');
  tlHead.className = 'tend-tl-head';
  const tlHeadDot = createElIn(doc, 'i');
  tlHeadDot.className = 'bar';
  const tlHeadLabel = createSpanIn(doc);
  tlHeadLabel.textContent = t('home.timeline');
  const tlTag = createSpanIn(doc);
  tlTag.className = 'tend-tl-tag';
  tlTag.hidden = true;

  const tlNav = createSpanIn(doc);
  tlNav.className = 'tend-tl-nav';
  const dayNav = createSpanIn(doc);
  dayNav.className = 'tend-daynav';
  dayNav.setAttribute('role', 'group');
  dayNav.setAttribute('aria-label', t('home.tl.daynavAria'));

  const dayPrev = createElIn(doc, 'button');
  dayPrev.type = 'button';
  dayPrev.setAttribute('aria-label', t('home.tl.prevDay'));
  setIcon(dayPrev, CHEVRON_LEFT_ICON);
  const dayNavLabel = createSpanIn(doc);
  dayNavLabel.className = 'tend-daynav-label';
  const dayNext = createElIn(doc, 'button');
  dayNext.type = 'button';
  dayNext.setAttribute('aria-label', t('home.tl.nextDay'));
  setIcon(dayNext, CHEVRON_RIGHT_ICON);
  dayNav.append(dayPrev, dayNavLabel, dayNext);

  const backToday = createElIn(doc, 'button');
  backToday.type = 'button';
  backToday.className = 'tend-back-today';
  backToday.hidden = true;
  setIconText(backToday, BACK_TODAY_ICON, t('home.tl.backToday'));

  tlNav.append(dayNav, backToday);
  tlHead.append(tlHeadDot, tlHeadLabel, tlTag, tlNav);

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

  const dayLabel = createDivIn(doc);
  dayLabel.className = 'tend-daylbl';

  grid.append(dayCol, nowline, cardLayer, empty, dayLabel);
  hours.append(labels, grid);
  canvas.appendChild(hours);
  timeline.append(tlHead, canvas);

  root.append(focusSlot, side, timeline);

  // ---- 数据加载与渲染 ----

  const updateHeader = (now: Date): void => {
    greetText.textContent = greetingText(now, ctx.plugin.settings.nickname);
    greetDate.textContent = formatChineseDate(now);
    motto.textContent = `「${ctx.plugin.settings.motto}」`;
  };

  const renderStats = (): void => {
    const summary = completionSummary(state.tasks, ctx.clock.now());
    setMetric(monthBox, summary.month.done, summary.month.total);
    setMetric(yearBox, summary.year.done, summary.year.total);
  };

  const updateTimelineHeader = (): void => {
    const now = ctx.clock.now();
    const today = todayOf(now);
    const relation = dateRelation(state.displayedDate, today);
    const dateLabel = formatShortDate(state.displayedDate);
    dayNavLabel.textContent = dateLabel;
    dayLabel.textContent = dateLabel;
    tlTag.hidden = relation === 'today';
    tlTag.textContent =
      relation === 'past' ? t('home.tl.tag.history') : t('home.tl.tag.future');
    backToday.hidden = relation === 'today';
    nowline.hidden = relation !== 'today';
    if (relation === 'today') {
      nowline.style.top = `${nowLinePercent(now)}%`;
      nowlineLabel.textContent = nowLabel(now);
    }
  };

  function appendHighlighted(el: HTMLElement, text: string, query: string): void {
    const needle = query.trim();
    if (!needle) {
      el.appendChild(doc.createTextNode(text));
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerNeedle = needle.toLowerCase();
    let cursor = 0;
    while (cursor < text.length) {
      const found = lowerText.indexOf(lowerNeedle, cursor);
      if (found < 0) break;
      if (found > cursor) el.appendChild(doc.createTextNode(text.slice(cursor, found)));
      const mark = doc.createElement('mark');
      mark.textContent = text.slice(found, found + needle.length);
      el.appendChild(mark);
      cursor = found + needle.length;
    }
    if (cursor < text.length) el.appendChild(doc.createTextNode(text.slice(cursor)));
    if (!el.firstChild) el.appendChild(doc.createTextNode(text));
  }

  function resetHomeFilters(): void {
    state.query = '';
    state.filter = 'all';
    searchInput.value = '';
    noteRenderLimit = 50;
    renderNotesList();
  }

  function ensureNoteRendered(note: Note): void {
    const today = todayOf(ctx.clock.now());
    const filtered = filterHomeNotes(state.notes, today, state.query, state.filter);
    const index = filtered.findIndex((item) => item.id === note.id);
    if (index >= noteRenderLimit) noteRenderLimit = index + 1;
  }

  function visibleNoteIds(limit: number): string[] {
    if (state.query.trim() !== '') return state.notes.map((note) => note.id);
    const today = todayOf(ctx.clock.now());
    return filterHomeNotes(state.notes, today, '', state.filter)
      .slice(0, limit)
      .map((note) => note.id);
  }

  async function hydrateNoteIds(ids: string[], force = false): Promise<boolean> {
    const repository = ctx.plugin.repository;
    if (typeof repository?.hydrateNotes !== 'function') return false;
    const unique = [...new Set(ids)].filter((id) => force || !noteCacheById.has(id));
    if (unique.length === 0) return false;
    try {
      const hydrated = await repository.hydrateNotes(unique);
      if (state.disposed) return false;
      for (const note of hydrated) noteCacheById.set(note.id, note);
      if (noteSummaries.length > 0) rebuildStateNotes();
      return hydrated.length > 0;
    } catch {
      return false;
    }
  }

  async function hydrateVisibleNotes(): Promise<void> {
    const ids = visibleNoteIds(noteRenderLimit);
    const changed = await hydrateNoteIds(ids);
    if (changed && !state.disposed) {
      renderNotesList();
      if (state.selectedId) scrollSelectedIntoList();
    }
  }

  async function hydrateDateNotes(date: string): Promise<void> {
    const ids = noteSummaries.filter((summary) => summary.date === date).map((summary) => summary.id);
    const changed = await hydrateNoteIds(ids);
    if (changed && !state.disposed && state.displayedDate === date) renderTimeline();
  }

  async function hydrateAllForSearch(): Promise<void> {
    const ids = noteSummaries.map((summary) => summary.id);
    const changed = await hydrateNoteIds(ids);
    if (changed && !state.disposed && state.query.trim() !== '') renderNotesList();
  }

  function renderNotesList(): void {
    const today = todayOf(ctx.clock.now());
    const filtered = filterHomeNotes(state.notes, today, state.query, state.filter);
    const visible = filtered.slice(0, noteRenderLimit);
    const isFiltered = state.query.trim() !== '' || state.filter !== 'all';
    notesCount.textContent = isFiltered
      ? `${filtered.length} / ${state.notes.length}`
      : String(state.notes.length);
    notesCount.classList.toggle('is-filtered', isFiltered);
    searchClear.hidden = state.query === '';
    segButtons.forEach((button, filter) => {
      button.setAttribute('aria-pressed', filter === state.filter ? 'true' : 'false');
    });

    notesListEl.textContent = '';
    if (filtered.length === 0) {
      const emptyBox = createDivIn(doc);
      emptyBox.className = 'tend-notes-empty';
      const text = createElIn(doc, 'p');
      text.textContent =
        state.notes.length === 0 ? t('home.notes.empty') : t('home.notes.noMatch');
      emptyBox.appendChild(text);
      if (state.notes.length > 0) {
        const resetButton = createElIn(doc, 'button');
        resetButton.type = 'button';
        resetButton.textContent = t('home.notes.resetFilters');
        resetButton.addEventListener('click', () => resetHomeFilters());
        emptyBox.appendChild(resetButton);
      }
      notesListEl.appendChild(emptyBox);
      return;
    }

    for (const group of groupHomeNotes(visible)) {
      const groupHead = createDivIn(doc);
      groupHead.className = 'tend-notes-group';
      const label = createElIn(doc, 'b');
      const groupTitle = noteGroupLabel(group.date, today);
      label.textContent = groupTitle;
      groupHead.appendChild(label);
      if (group.date === today || group.date === shiftDay(today, -1)) {
        const dateSuffix = createSpanIn(doc);
        dateSuffix.textContent = ` · ${formatShortDate(group.date)}`;
        groupHead.appendChild(dateSuffix);
      }
      notesListEl.appendChild(groupHead);

      for (const note of group.notes) {
        const item = createElIn(doc, 'button');
        item.type = 'button';
        item.className = 'tend-note-item';
        item.setAttribute('data-tend-note-id', note.id);
        item.setAttribute('data-tend-color', normalizeNoteColor(note.color));
        const selected = state.selectedId === note.id;
        item.classList.toggle('is-selected', selected);
        item.setAttribute('aria-pressed', selected ? 'true' : 'false');

        const bar = createSpanIn(doc);
        bar.className = 'tend-note-bar';
        const main = createSpanIn(doc);
        main.className = 'tend-note-main';
        const title = createSpanIn(doc);
        title.className = 'tend-note-t';
        appendHighlighted(title, noteTitle(note.content), state.query);
        const summary = createSpanIn(doc);
        summary.className = 'tend-note-s';
        appendHighlighted(summary, noteSummary(note.content), state.query);
        main.append(title, summary);
        const time = createSpanIn(doc);
        time.className = 'tend-note-time';
        time.textContent = noteTimeLabel(note);
        item.append(bar, main, time);
        item.addEventListener('click', () => selectNoteFromList(note.id));
        notesListEl.appendChild(item);
      }
    }
  }

  function renderTimeline(): void {
    if (state.dragging) return;
    updateTimelineHeader();
    const notes = notesForDate(state.notes, state.displayedDate);
    cardLayer.textContent = '';
    for (const note of notes) cardLayer.appendChild(buildNoteCard(note));
    empty.hidden = notes.length > 0;
    timeline.classList.toggle('tend-tl-has-notes', notes.length > 0);
  }

  async function toggleHomeFocusTask(task: Task): Promise<void> {
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await ctx.plugin.repository.updateTask(task.id, { status: next }, task.raw);
      ctx.toast.show(next === 'done' ? t('todo.toast.done') : t('todo.toast.restored'));
      await refresh();
    } catch (error) {
      ctx.toast.show(t('todo.toast.completeFailed', { error: (error as Error).message }));
      await refresh();
    }
  }

  function paintAll(taskVersion?: number): void {
    if (state.disposed) return;
    quickActions.reset();
    updateHeader(ctx.clock.now());
    renderStats();
    focusCard.update({
      tasks: state.tasks,
      projects: state.projects,
      today: todayOf(ctx.clock.now()),
    });
    renderNotesList();
    renderTimeline();
    // 记录本次绘制对应的签名，避免紧随其后的 refresh 在数据未变时必双绘（B8）。
    lastRenderSignature = renderSignature(taskVersion);
  }

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    // 极端情况（宿主替换了数据源）下不能让首页崩掉
    if (typeof repository?.listNotes !== 'function' || typeof repository.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    const token = ++refreshToken;
    const taskVersion = captureTaskVersion();
    try {
      const useSummaries =
        typeof repository.listNoteSummaries === 'function' &&
        typeof repository.hydrateNotes === 'function';
      let tasks: Task[];
      let projects: Project[];
      if (useSummaries && repository.listNoteSummaries && repository.hydrateNotes) {
        const [summaries, nextTasks, nextProjects] = await Promise.all([
          repository.listNoteSummaries(),
          repository.listTasks(),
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
        // 首屏按需水合：当前页可见便签（首屏 50 条）+ 当前展示日期的时间轴便签。
        const ids = new Set<string>();
        const today = todayOf(ctx.clock.now());
        if (state.query.trim() !== '') {
          for (const summary of summaries) ids.add(summary.id);
        } else {
          const placeholderNotes = summaries.map((summary) => materializeNote(summary));
          const visible = filterHomeNotes(placeholderNotes, today, '', state.filter).slice(
            0,
            noteRenderLimit,
          );
          for (const note of visible) ids.add(note.id);
        }
        for (const summary of summaries) {
          if (summary.date === state.displayedDate) ids.add(summary.id);
        }
        if (pendingNoteId) ids.add(pendingNoteId);
        if (ids.size > 0) {
          const hydrated = await repository.hydrateNotes([...ids]);
          if (state.disposed || token !== refreshToken) return;
          for (const note of hydrated) noteCacheById.set(note.id, note);
        }
        noteSummaries = summaries;
        rebuildStateNotes();
      } else {
        const [notes, nextTasks, nextProjects] = await Promise.all([
          repository.listNotes(),
          repository.listTasks(),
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
      locatePendingNote();
      if (!state.scrolled) {
        state.scrolled = true;
        // 打开首页时把视口挪到当前时间附近，省得每次手动滚
        if (state.displayedDate === todayOf(ctx.clock.now())) centerNow(false);
      }
    } catch (error) {
      if (state.disposed || token !== refreshToken) return;
      ctx.toast.show(t('home.loadFailed', { error: (error as Error).message }));
    } finally {
      if (!state.disposed && token === refreshToken) loadingState.clear();
    }
  };

  // ---- 滚动 / 定位工具 ----

  function scrollCanvasTo(y: number, smooth: boolean): void {
    const max = Math.max(
      0,
      (canvas.scrollHeight || 0) - (canvas.clientHeight || 0),
    );
    const target = Math.max(0, Math.min(y, max));
    if (
      'scrollTo' in canvas &&
      typeof (canvas as { scrollTo?: unknown }).scrollTo === 'function'
    ) {
      try {
        canvas.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
        return;
      } catch {
        // jsdom 没有实现 scrollTo，继续走 scrollTop fallback
      }
    }
    canvas.scrollTop = target;
  }

  function findCard(id: string): HTMLElement | null {
    return (
      [...cardLayer.querySelectorAll<HTMLElement>('[data-tend-note]')].find(
        (item) => item.getAttribute('data-tend-note') === id,
      ) ?? null
    );
  }

  function centerCard(id: string, smooth: boolean): void {
    const card = findCard(id);
    if (!card) return;
    const canvasRect = canvas.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    let target: number;
    if (canvasRect.height > 0 && cardRect.height > 0) {
      target =
        canvas.scrollTop +
        (cardRect.top - canvasRect.top) -
        canvasRect.height / 2 +
        cardRect.height / 2;
    } else {
      const note = state.notes.find((item) => item.id === id);
      const layout = note
        ? noteLayout(note)
        : { top: Number.parseFloat(card.style.top) || 0, height: 4 };
      const cardHeight = Math.max((layout.height / 100) * DAY_HEIGHT, 70);
      target =
        grid.offsetTop +
        (layout.top / 100) * DAY_HEIGHT +
        cardHeight / 2 -
        (canvas.clientHeight || 0) / 2;
    }
    scrollCanvasTo(target, smooth);
  }

  function centerNow(smooth: boolean): void {
    const nowTop = (nowLinePercent(ctx.clock.now()) / 100) * DAY_HEIGHT;
    const target = grid.offsetTop + nowTop - (canvas.clientHeight || 0) / 2;
    scrollCanvasTo(target, smooth);
  }

  function pulseCard(id: string): void {
    const card = findCard(id);
    if (!card) return;
    card.classList.remove('is-pulse', 'tend-note-located');
    // 强制重排，确保连续点击同一条也能重新播放动画
    card.getBoundingClientRect();
    card.classList.add('is-pulse', 'tend-note-located');
    const timer = window.setTimeout(() => {
      pulseTimers.delete(timer);
      card.classList.remove('is-pulse', 'tend-note-located');
    }, 1300);
    pulseTimers.add(timer);
  }

  function scrollSelectedIntoList(): void {
    const item = notesListEl.querySelector<HTMLElement>('.tend-note-item.is-selected');
    if (!item) return;
    if (
      'scrollIntoView' in item &&
      typeof (item as { scrollIntoView?: unknown }).scrollIntoView === 'function'
    ) {
      item.scrollIntoView({ block: 'nearest' });
      return;
    }
    const listRect = notesListEl.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < listRect.top || itemRect.bottom > listRect.bottom) {
      const target =
        notesListEl.scrollTop +
        (itemRect.top - listRect.top) -
        notesListEl.clientHeight / 2 +
        itemRect.height / 2;
      notesListEl.scrollTop = Math.max(0, target);
    }
  }

  function ensureNoteVisibleInList(note: Note): void {
    const today = todayOf(ctx.clock.now());
    const filteredOutBySeg =
      (state.filter === 'today' && note.date !== today) ||
      (state.filter === 'earlier' && note.date >= today);
    if (filteredOutBySeg || !noteMatchesQuery(note, state.query)) {
      state.query = '';
      state.filter = 'all';
      searchInput.value = '';
    }
  }

  // ---- 双向联动 ----

  function selectNoteFromList(id: string): void {
    const note = state.notes.find((item) => item.id === id);
    if (!note) return;
    state.selectedId = id;
    state.displayedDate = note.date;
    renderNotesList();
    renderTimeline();
    scrollSelectedIntoList();
    centerCard(id, true);
    pulseCard(id);
  }

  function selectNoteFromTimeline(id: string): void {
    const note = state.notes.find((item) => item.id === id);
    if (!note) return;
    state.selectedId = id;
    state.displayedDate = note.date;
    ensureNoteVisibleInList(note);
    ensureNoteRendered(note);
    renderNotesList();
    renderTimeline();
    scrollSelectedIntoList();
  }

  function goDate(nextDate: string, smooth: boolean): void {
    if (!nextDate) return;
    state.displayedDate = nextDate;
    if (state.selectedId) {
      const selected = state.notes.find((item) => item.id === state.selectedId);
      if (!selected || selected.date !== nextDate) state.selectedId = null;
    }
    renderNotesList();
    renderTimeline();
    if (state.selectedId) {
      centerCard(state.selectedId, smooth);
      void hydrateDateNotes(nextDate);
      return;
    }
    if (nextDate === todayOf(ctx.clock.now())) {
      centerNow(smooth);
      return;
    }
    const first = notesForDate(state.notes, nextDate)[0];
    if (first) centerCard(first.id, smooth);
    else scrollCanvasTo(grid.offsetTop + (8 / 24) * DAY_HEIGHT - 12, smooth);
    void hydrateDateNotes(nextDate);
  }

  // ---- Dashboard 双击便签跳转：让目标便签可见 ----
  function locatePendingNote(): void {
    if (!pendingNoteId) return;
    const note = state.notes.find((item) => item.id === pendingNoteId);
    if (!note) return;
    pendingNoteId = null;
    state.selectedId = note.id;
    state.displayedDate = note.date;
    ensureNoteVisibleInList(note);
    ensureNoteRendered(note);
    renderNotesList();
    renderTimeline();
    scrollSelectedIntoList();
    centerCard(note.id, true);
    pulseCard(note.id);
  }

  // ---- 便签卡 ----

  function buildNoteCard(note: Note): HTMLElement {
    const card = createElIn(doc, 'article');
    card.className = 'tend-sticky';
    card.setAttribute('data-tend-note', note.id);
    card.setAttribute('data-tend-note-id', note.id);
    card.setAttribute('data-tend-color', normalizeNoteColor(note.color));
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', t('home.editAria', { title: noteTitle(note.content) }));
    if (state.selectedId === note.id) card.classList.add('is-selected');

    const layout = noteLayout(note);
    card.style.top = `${layout.top}%`;
    card.style.height = `${Math.max(layout.height, 4)}%`;

    const title = createDivIn(doc);
    title.className = 'tend-sticky-title';
    title.textContent = noteTitle(note.content);
    const body = createDivIn(doc);
    body.className = 'tend-sticky-body';
    body.textContent = noteSummary(note.content);
    const meta = createElIn(doc, 'small');
    meta.className = 'tend-sticky-meta';
    meta.textContent = formatNoteMeta(note);
    const resizeHandle = createDivIn(doc);
    resizeHandle.className = 'tend-sticky-resize';
    resizeHandle.setAttribute('aria-hidden', 'true');
    card.append(title, body, meta, resizeHandle);

    // 单击（不是拖拽）同步左侧选中并打开编辑
    card.addEventListener('click', (event) => {
      if (state.dragging) return;
      event.stopPropagation();
      selectNoteFromTimeline(note.id);
      openNoteEditor(note);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectNoteFromTimeline(note.id);
        openNoteEditor(note);
      }
    });
    card.addEventListener('dblclick', (event) => event.stopPropagation());

    // 拖拽改 start（吸附 15 分钟）
    card.addEventListener('mousedown', (event) => beginDrag(event, note, card));
    card.addEventListener('dragstart', (event) => event.preventDefault());
    resizeHandle.addEventListener('mousedown', (event) => beginResize(event, note, card));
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
      card.style.height = `${Math.max(
        noteLayout({ ...note, startTime: minutesToTime(nextMinutes) }).height,
        4,
      )}%`;
      const meta = card.querySelector<HTMLElement>('.tend-sticky-meta');
      if (meta) {
        meta.textContent = `${minutesToTime(nextMinutes)} · ${t('note.minutes', {
          minutes: clampNoteDuration(note.durationMinutes),
        })}`;
      }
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

  function beginResize(event: MouseEvent, note: Note, card: HTMLElement): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const startY = event.clientY;
    const baseDuration = clampNoteDuration(note.durationMinutes);
    const gridHeight = grid.getBoundingClientRect().height || DAY_HEIGHT;
    let moved = false;
    let nextDuration = baseDuration;
    const doc = card.ownerDocument;

    const onMove = (move: MouseEvent): void => {
      const delta = move.clientY - startY;
      if (!moved && Math.abs(delta) < 2) return;
      moved = true;
      state.dragging = true;
      card.classList.add('tend-sticky-resizeing');
      const deltaMinutes = (delta / gridHeight) * 24 * 60;
      nextDuration = clampNoteDuration(baseDuration + deltaMinutes);
      card.style.height = `${Math.max(
        (nextDuration / (24 * 60)) * 100,
        4,
      )}%`;
      const meta = card.querySelector<HTMLElement>('.tend-sticky-meta');
      if (meta) {
        meta.textContent = `${note.startTime} · ${t('note.minutes', { minutes: nextDuration })}`;
      }
      move.preventDefault();
    };

    const onUp = (): void => {
      doc.removeEventListener('mousemove', onMove);
      doc.removeEventListener('mouseup', onUp);
      card.classList.remove('tend-sticky-resizeing');
      if (!moved) {
        state.dragging = false;
        return;
      }
      window.setTimeout(() => {
        state.dragging = false;
        if (nextDuration === baseDuration) return;
        void ctx.plugin.repository
          .updateNote(note.id, { durationMinutes: nextDuration })
          .then(() => {
            void refresh();
          })
          .catch((error: Error) => {
            ctx.toast.show(t('home.note.saveFailed', { error: error.message }));
            void refresh();
          });
      }, 0);
    };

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
    openNoteEditor(null, minutesToTime(minutes), state.displayedDate);
  });

  dayPrev.addEventListener('click', () => goDate(shiftDay(state.displayedDate, -1), true));
  dayNext.addEventListener('click', () => goDate(shiftDay(state.displayedDate, 1), true));
  backToday.addEventListener('click', () => {
    state.selectedId = null;
    goDate(todayOf(ctx.clock.now()), true);
  });

  let searchHydratedForQuery = false;

  searchInput.addEventListener('input', () => {
    const nextValue = searchInput.value;
    state.query = nextValue;
    noteRenderLimit = 50;
    renderNotesList();
    if (nextValue.trim() === '') {
      searchHydratedForQuery = false;
      return;
    }
    if (!searchHydratedForQuery) {
      searchHydratedForQuery = true;
      void hydrateAllForSearch();
    }
  });
  searchClear.addEventListener('click', () => {
    searchHydratedForQuery = false;
    state.query = '';
    searchInput.value = '';
    noteRenderLimit = 50;
    renderNotesList();
    searchInput.focus();
  });

  // ---- 编辑 / 新建模态 ----

  function openNoteEditor(note: Note | null, startTime?: string, date?: string): void {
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
            date: date ?? todayOf(ctx.clock.now()),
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
      return;
    }

    ctx.openModal({ title: t('home.note.newTitle'), subtitle: initialStart, body, buttons });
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
      if (state.selectedId === note.id) state.selectedId = null;
      ctx.toast.show(t('home.note.trashed'));
      await refresh();
    } catch (error) {
      ctx.toast.show(t('home.note.deleteFailed', { error: (error as Error).message }));
    }
  }

  // ---- 订阅 ----

  const unsubscribeRepository = subscribeRepositoryRefresh(
    ctx.plugin.repository,
    refresh,
    undefined,
    ctx.suspension,
  );

  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    updateHeader(now);
    const today = todayOf(now);
    if (today !== state.lastDate) {
      const wasViewingToday = state.displayedDate === state.lastDate;
      state.lastDate = today;
      if (wasViewingToday) state.displayedDate = today;
      renderStats();
      renderNotesList();
      renderTimeline();
      return;
    }
    if (state.displayedDate === today) {
      nowline.style.top = `${nowLinePercent(now)}%`;
      nowlineLabel.textContent = nowLabel(now);
    }
  });

  const unsubscribeSettings = ctx.plugin.subscribe(() => {
    if (state.disposed) return;
    updateHeader(ctx.clock.now());
  });

  ctx.onDispose(() => {
    state.disposed = true;
    refreshToken += 1;
    for (const timer of pulseTimers) window.clearTimeout(timer);
    pulseTimers.clear();
    notesListEl.removeEventListener('scroll', onNotesScroll);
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
  if (tasksSnapshot !== null || notesSnapshot !== null) {
    paintAll(captureTaskVersion());
  } else {
    updateHeader(ctx.clock.now());
    loadingState.show();
  }
  void refresh();
};

interface MetricBox {
  box: HTMLElement;
  done: HTMLElement;
  total: HTMLElement;
}

function metricBox(doc: Document, label: string): MetricBox {
  const box = createDivIn(doc);
  box.className = 'tend-metric';
  const caption = createElIn(doc, 'small');
  caption.className = 'tend-metric-label';
  caption.textContent = label;
  const value = createElIn(doc, 'p');
  value.className = 'tend-metric-value';
  const done = createElIn(doc, 'b');
  done.textContent = '0';
  const slash = createSpanIn(doc);
  slash.textContent = ' / ';
  const total = createSpanIn(doc);
  total.textContent = '0';
  value.append(done, slash, total);
  box.append(caption, value);
  return { box, done, total };
}

function setMetric(box: MetricBox, done: number, total: number): void {
  box.done.textContent = String(done);
  box.total.textContent = String(total);
}
