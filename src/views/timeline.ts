/**
 * 脉络 / Timeline 视图（0.7.5）。
 *
 * 视觉对照 `tend-timeline-preview.html`：左日期轴 56px、中间紧凑多轨道区
 * （每轨 24px，8 轨总宽 204px，绝不用 1fr 撑开）、右事件胶囊区 1fr。
 *
 * 数据边界：
 * - 挂载时若任意 peek 快照可用，立刻同步画出首帧；同时后台静默
 *   `Promise.all([listTasks, listProjects, listGoals, listNotes])` 对账；
 * - 冷启动没有任何快照时只显示 `createLoadingState` 轻量加载态；
 * - 订阅 `repository.onChange` 与时钟，数据变更 / 跨零点实时刷新；
 * - 点击任务打开真实任务编辑器，点击便签 / 目标文件走宿主 `openFile`。
 */
import { t } from '../i18n';
import { monthLabel } from '../i18n/datetime';
import type { Goal, Note, Project, Task } from '../model/types';
import type { ViewRenderer } from './types';
import { createLoadingState, peekGoals, peekNotes, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import {
  DATE_COLUMN_WIDTH,
  PAGE_SIZE,
  TIMELINE_CONTENT_TYPES,
  TIMELINE_DIMENSIONS,
  TIMELINE_RANGES,
  buildTempoStats,
  buildTimelineRows,
  buildTracks,
  centerXForTrack,
  collectTimelineItems,
  filterTimelineItems,
  formatMonthDay,
  isSingleColumnWidth,
  maxTracksForWidth,
  resolveTrackSelection,
  selectRangeItems,
  tempoAxisDates,
  timelineWeekdayLabel,
  tracksWidthFor,
  type ContentTypeFilter,
  type RangeSelection,
  type TimelineContentType,
  type TimelineDimension,
  type TimelineEvent,
  type TimelineItem,
  type TimelineRange,
  type TimelineRow,
  type TimelineSlot,
  type TimelineTrack,
} from '../model/timeline';
import { collectTaskTypes } from '../storage/taskLine';
import { todayLocal } from '../storage/date';
import { openTaskEditor } from '../ui/taskEditor';
import { createDivIn, createElIn, createSpanIn } from '../ui/dom';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TIMELINE_ROW_PAGE_SIZE = 14;
const MAX_TEMPO_SEGMENTS_PER_DAY = 12;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function closestFromEvent(event: Event, selector: string): HTMLElement | null {
  const target = event.target;
  if (!target || typeof (target as Element).closest !== 'function') return null;
  return (target as Element).closest<HTMLElement>(selector);
}

function setCssVar(el: HTMLElement | SVGElement, name: string, value: string): void {
  el.style.setProperty(name, value);
}

function trackColorVar(track: TimelineTrack | undefined, fallbackIndex = 7): string {
  const index = track ? track.colorIndex : fallbackIndex;
  return `var(--tend-tl-t${index + 1})`;
}

function kindLabel(kind: TimelineItem['kind']): string {
  return t(`timeline.kind.${kind}`);
}

function weekdayOfDate(date: string): string {
  return timelineWeekdayLabel(date);
}

interface TimelineState {
  tasks: Task[];
  projects: Project[];
  goals: Goal[];
  notes: Note[];
  today: string;
  dimension: TimelineDimension;
  types: ContentTypeFilter;
  range: TimelineRange;
  trackSelections: Partial<Record<TimelineDimension, string[]>>;
  trackSelectionCustomized: Partial<Record<TimelineDimension, boolean>>;
  focusTrack: string | null;
  expanded: Set<string>;
  olderBatches: number;
  visibleRowLimit: number;
  hoverId: string | null;
  tempoOpen: boolean;
  trackPopOpen: boolean;
  disposed: boolean;
  loading: boolean;
  pendingReload: boolean;
}

export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const viewWindow = doc.defaultView;
  const state: TimelineState = {
    tasks: [],
    projects: [],
    goals: [],
    notes: [],
    today: todayLocal(ctx.clock.now()),
    dimension: 'project',
    types: {
      done: true,
      planned: true,
      milestone: true,
      note: true,
    },
    range: '90',
    trackSelections: {},
    trackSelectionCustomized: {},
    focusTrack: null,
    expanded: new Set<string>(),
    olderBatches: 0,
    visibleRowLimit: TIMELINE_ROW_PAGE_SIZE,
    hoverId: null,
    tempoOpen: false,
    trackPopOpen: false,
    disposed: false,
    loading: false,
    pendingReload: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-timeline-view';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // 分屏面板里视口可能很宽，但脉络容器很窄：优先量自身宽度，未布局（0）再退回容器 / 窗口宽度。
  const readWidth = (): number => {
    if (root.clientWidth > 0) return root.clientWidth;
    const shellRoot = container.closest<HTMLElement>('.tend-root');
    if (shellRoot && shellRoot.clientWidth > 0) return shellRoot.clientWidth;
    return viewWindow?.innerWidth ?? 1024;
  };

  let currentAllTracks: TimelineTrack[] = [];
  let currentVisibleTracks: TimelineTrack[] = [];
  let currentSelectedTrackIds: string[] = [];
  let currentMaxTracks = maxTracksForWidth(readWidth());
  let currentSelection: RangeSelection = {
    visible: [],
    olderPool: [],
    revealedOlder: 0,
    olderRemaining: 0,
  };
  let currentItemsById = new Map<string, TimelineItem>();
  let currentEventsById = new Map<string, TimelineEvent>();
  const timers = new Set<number>();

  const schedule = (callback: () => void, delay: number): void => {
    const handle = (viewWindow ?? window).setTimeout(() => {
      timers.delete(handle);
      if (!state.disposed) callback();
    }, delay);
    timers.add(handle);
  };

  // ---- 顶栏工具条（紧凑 1–2 行） ----
  const bar = createDivIn(doc);
  bar.className = 'tend-tl-bar';

  const dimSeg = createDivIn(doc);
  dimSeg.className = 'tend-tl-seg';
  dimSeg.setAttribute('role', 'group');
  dimSeg.setAttribute('aria-label', t('timeline.dimAria'));
  const dimButtons = new Map<TimelineDimension, HTMLButtonElement>();
  const dimensionLabels: Record<TimelineDimension, string> = {
    project: t('timeline.dim.project'),
    tag: t('timeline.dim.tag'),
    type: t('timeline.dim.type'),
    quadrant: t('timeline.dim.quadrant'),
  };
  for (const dimension of TIMELINE_DIMENSIONS) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-tl-segbtn';
    button.setAttribute('data-tl-dim', dimension);
    button.textContent = dimensionLabels[dimension];
    button.addEventListener('click', () => {
      if (state.dimension === dimension) return;
      state.dimension = dimension;
      state.focusTrack = null;
      state.trackPopOpen = false;
      state.expanded.clear();
      state.visibleRowLimit = TIMELINE_ROW_PAGE_SIZE;
      render();
    });
    dimButtons.set(dimension, button);
    dimSeg.appendChild(button);
  }
  bar.appendChild(dimSeg);

  const divider1 = createSpanIn(doc);
  divider1.className = 'tend-tl-bar-divider';
  divider1.setAttribute('aria-hidden', 'true');
  bar.appendChild(divider1);

  const typeChips = createDivIn(doc);
  typeChips.className = 'tend-tl-chips';
  typeChips.setAttribute('role', 'group');
  typeChips.setAttribute('aria-label', t('timeline.typesAria'));
  const typeGlyphs: Record<TimelineContentType, string> = {
    done: '✓',
    planned: '○',
    milestone: '◆',
    note: '▢',
  };
  const typeButtons = new Map<TimelineContentType, HTMLButtonElement>();
  for (const kind of TIMELINE_CONTENT_TYPES) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-tl-chip';
    button.setAttribute('data-tl-type', kind);
    const glyph = createSpanIn(doc);
    glyph.className = 'tend-tl-chipglyph';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = typeGlyphs[kind];
    const label = createSpanIn(doc);
    label.textContent = kindLabel(kind);
    button.append(glyph, label);
    button.addEventListener('click', () => {
      const next = !state.types[kind];
      if (!next) {
        const onCount = TIMELINE_CONTENT_TYPES.filter((key) => state.types[key]).length;
        if (onCount <= 1) return;
      }
      state.types[kind] = next;
      state.olderBatches = 0;
      state.visibleRowLimit = TIMELINE_ROW_PAGE_SIZE;
      render();
    });
    typeButtons.set(kind, button);
    typeChips.appendChild(button);
  }
  bar.appendChild(typeChips);

  const divider2 = createSpanIn(doc);
  divider2.className = 'tend-tl-bar-divider';
  divider2.setAttribute('aria-hidden', 'true');
  bar.appendChild(divider2);

  const rangeSeg = createDivIn(doc);
  rangeSeg.className = 'tend-tl-seg';
  rangeSeg.setAttribute('role', 'group');
  rangeSeg.setAttribute('aria-label', t('timeline.rangeAria'));
  const rangeLabels: Record<TimelineRange, string> = {
    '30': t('timeline.range.30'),
    '90': t('timeline.range.90'),
    all: t('timeline.range.all'),
  };
  const rangeButtons = new Map<TimelineRange, HTMLButtonElement>();
  for (const range of TIMELINE_RANGES) {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-tl-segbtn';
    button.setAttribute('data-tl-range', range);
    button.textContent = rangeLabels[range];
    button.addEventListener('click', () => {
      if (state.range === range) return;
      state.range = range;
      state.olderBatches = 0;
      state.visibleRowLimit = TIMELINE_ROW_PAGE_SIZE;
      render();
    });
    rangeButtons.set(range, button);
    rangeSeg.appendChild(button);
  }
  bar.appendChild(rangeSeg);

  const barSpacer = createSpanIn(doc);
  barSpacer.className = 'tend-tl-bar-spacer';
  bar.appendChild(barSpacer);

  const trackCtl = createDivIn(doc);
  trackCtl.className = 'tend-tl-trackctl';
  const trackButton = createElIn(doc, 'button');
  trackButton.type = 'button';
  trackButton.className = 'tend-tl-tb-btn';
  trackButton.setAttribute('data-tl-moretracks', '');
  trackButton.setAttribute('aria-haspopup', 'true');
  trackButton.setAttribute('aria-expanded', 'false');
  trackButton.setAttribute('title', t('timeline.trackPicker', { max: 8 }));
  const trackLabel = createSpanIn(doc);
  trackLabel.textContent = t('timeline.tracks');
  const trackCountEl = createElIn(doc, 'b');
  trackCountEl.className = 'tend-tl-tb-count';
  const trackSlash = createSpanIn(doc);
  trackSlash.textContent = '/';
  const trackMaxEl = createSpanIn(doc);
  trackMaxEl.className = 'tend-tl-tb-max';
  const trackCaret = createSpanIn(doc);
  trackCaret.className = 'tend-tl-caret';
  trackCaret.setAttribute('aria-hidden', 'true');
  trackCaret.textContent = '▾';
  trackButton.append(trackLabel, trackCountEl, trackSlash, trackMaxEl, trackCaret);

  const trackPop = createDivIn(doc);
  trackPop.className = 'tend-tl-trackpop';
  trackPop.hidden = true;
  trackPop.setAttribute('role', 'menu');
  trackPop.setAttribute('aria-label', t('timeline.trackPicker', { max: 8 }));
  const trackPopHead = createDivIn(doc);
  trackPopHead.className = 'tend-tl-trackpop-head';
  const trackPopList = createDivIn(doc);
  trackPopList.className = 'tend-tl-trackpop-list';
  trackPop.append(trackPopHead, trackPopList);
  trackCtl.append(trackButton, trackPop);
  bar.appendChild(trackCtl);

  const todayButton = createElIn(doc, 'button');
  todayButton.type = 'button';
  todayButton.className = 'tend-tl-today-btn';
  todayButton.setAttribute('data-tl-today-btn', '');
  todayButton.setAttribute('title', t('timeline.todayTitle'));
  const todayGlyph = createSpanIn(doc);
  todayGlyph.className = 'tend-tl-today-glyph';
  todayGlyph.setAttribute('aria-hidden', 'true');
  todayGlyph.textContent = '◎';
  const todayText = createSpanIn(doc);
  todayText.textContent = t('timeline.today');
  todayButton.append(todayGlyph, todayText);
  bar.appendChild(todayButton);

  root.appendChild(bar);

  // ---- 主画布 ----
  const shell = createDivIn(doc);
  shell.className = 'tend-tl-shell';
  shell.setAttribute('aria-label', t('view.timeline.title'));
  const scroller = createDivIn(doc);
  scroller.className = 'tend-tl-scroll';

  const head = createDivIn(doc);
  head.className = 'tend-tl-head';
  const headDate = createDivIn(doc);
  headDate.className = 'tend-tl-head-date';
  headDate.textContent = t('timeline.dateColumn');
  const headTracks = createDivIn(doc);
  headTracks.className = 'tend-tl-head-tracks';
  headTracks.setAttribute('aria-label', t('timeline.hint'));
  const headCards = createDivIn(doc);
  headCards.className = 'tend-tl-head-cards';
  const summaryEl = createSpanIn(doc);
  summaryEl.className = 'tend-tl-summary';
  const hintEl = createSpanIn(doc);
  hintEl.className = 'tend-tl-head-hint';
  hintEl.textContent = t('timeline.hint');
  headCards.append(summaryEl, hintEl);
  head.append(headDate, headTracks, headCards);

  const body = createDivIn(doc);
  body.className = 'tend-tl-body';
  const foot = createDivIn(doc);
  foot.className = 'tend-tl-foot';

  scroller.append(head, body, foot);
  shell.appendChild(scroller);
  root.appendChild(shell);

  // ---- 底部近 60 天节奏（默认折叠） ----
  const tempo = createElIn(doc, 'section');
  tempo.className = 'tend-tl-tempo';
  tempo.setAttribute('aria-label', t('timeline.tempo.aria'));
  const tempoInner = createDivIn(doc);
  tempoInner.className = 'tend-tl-tempo-inner';
  const tempoHead = createElIn(doc, 'button');
  tempoHead.type = 'button';
  tempoHead.className = 'tend-tl-tempo-head';
  tempoHead.setAttribute('data-tl-tempo-toggle', '');
  tempoHead.setAttribute('aria-expanded', 'false');
  const tempoChev = createSpanIn(doc);
  tempoChev.className = 'tend-tl-tempo-chev';
  tempoChev.setAttribute('aria-hidden', 'true');
  tempoChev.textContent = '▾';
  const tempoTitle = createSpanIn(doc);
  tempoTitle.className = 'tend-tl-tempo-title';
  tempoTitle.textContent = t('timeline.tempo.title');
  const tempoSub = createSpanIn(doc);
  tempoSub.className = 'tend-tl-tempo-sub';
  tempoSub.textContent = t('timeline.tempo.subtitle');
  const tempoState = createSpanIn(doc);
  tempoState.className = 'tend-tl-tempo-state';
  tempoHead.append(tempoChev, tempoTitle, tempoSub, tempoState);

  const tempoBody = createDivIn(doc);
  tempoBody.className = 'tend-tl-tempo-body';
  tempoBody.hidden = true;
  const tempoScroll = createDivIn(doc);
  tempoScroll.className = 'tend-tl-tempo-scroll';
  const tempoInnerChart = createDivIn(doc);
  tempoInnerChart.className = 'tend-tl-tempo-inchart';
  const tempoChart = createDivIn(doc);
  tempoChart.className = 'tend-tl-tempo-chart';
  const tempoAxis = createDivIn(doc);
  tempoAxis.className = 'tend-tl-tempo-axis';
  tempoInnerChart.append(tempoChart, tempoAxis);
  tempoScroll.appendChild(tempoInnerChart);
  tempoBody.appendChild(tempoScroll);
  tempoInner.append(tempoHead, tempoBody);
  tempo.appendChild(tempoInner);
  root.appendChild(tempo);

  function syncTempo(): void {
    tempo.classList.toggle('is-collapsed', !state.tempoOpen);
    tempoHead.setAttribute('aria-expanded', state.tempoOpen ? 'true' : 'false');
    tempoBody.hidden = !state.tempoOpen;
    tempoState.textContent = t(
      state.tempoOpen ? 'timeline.tempo.collapse' : 'timeline.tempo.expand',
    );
  }

  tempoHead.addEventListener('click', () => {
    state.tempoOpen = !state.tempoOpen;
    syncTempo();
  });

  function syncToolbar(): void {
    for (const [dimension, button] of dimButtons) {
      const active = state.dimension === dimension;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const [range, button] of rangeButtons) {
      const active = state.range === range;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const [kind, button] of typeButtons) {
      const active = state.types[kind];
      button.classList.toggle('is-on', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    trackCountEl.textContent = String(currentVisibleTracks.length);
    trackMaxEl.textContent = String(currentMaxTracks);
    trackButton.setAttribute('aria-expanded', state.trackPopOpen ? 'true' : 'false');
    trackButton.setAttribute('title', t('timeline.trackPicker', { max: currentMaxTracks }));
    trackPop.hidden = !state.trackPopOpen;
    syncTempo();
  }

  function renderTrackPop(): void {
    trackPopHead.textContent = t('timeline.trackPicker', { max: currentMaxTracks });
    const selected = new Set(currentSelectedTrackIds);
    const children: HTMLElement[] = [];
    for (const track of currentAllTracks) {
      const on = selected.has(track.id);
      const option = createElIn(doc, 'button');
      option.type = 'button';
      option.className = `tend-tl-trackopt${on ? ' is-on' : ''}`;
      option.setAttribute('data-tl-opt', track.id);
      option.setAttribute('role', 'menuitemcheckbox');
      option.setAttribute('aria-checked', on ? 'true' : 'false');
      option.setAttribute('title', track.name);
      setCssVar(option, '--tend-tl-track-color', trackColorVar(track));
      const dot = createElIn(doc, 'i');
      dot.className = 'tend-tl-optdot';
      dot.setAttribute('aria-hidden', 'true');
      const name = createSpanIn(doc);
      name.className = 'tend-tl-optname';
      name.textContent = track.name;
      const box = createSpanIn(doc);
      box.className = 'tend-tl-optbox';
      box.setAttribute('aria-hidden', 'true');
      box.textContent = on ? '✓' : '';
      option.append(dot, name, box);
      children.push(option);
    }
    trackPopList.replaceChildren(...children);
  }

  // ---- 摘要 / 表头 ----
  function applyHover(): void {
    const id = state.hoverId;
    shell.classList.toggle('has-hover', Boolean(id));
    for (const el of root.querySelectorAll<HTMLElement>('[data-item-id]')) {
      el.classList.toggle('is-hover', el.getAttribute('data-item-id') === id);
    }
    const hot = new Set<string>();
    if (id) {
      const event = currentEventsById.get(id);
      event?.trackIds.forEach((trackId) => hot.add(trackId));
    }
    for (const el of root.querySelectorAll<HTMLElement>('[data-track-id]')) {
      el.classList.toggle('is-hot', hot.has(el.getAttribute('data-track-id') ?? ''));
    }
  }

  function renderHead(): void {
    const counts = new Map<string, number>();
    for (const item of currentSelection.visible) {
      const event = currentEventsById.get(item.id);
      if (!event) continue;
      for (const trackId of event.trackIds) {
        counts.set(trackId, (counts.get(trackId) ?? 0) + 1);
      }
    }
    const labels: HTMLElement[] = [];
    for (const track of currentVisibleTracks) {
      const focused = state.focusTrack === track.id;
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className =
        'tend-tl-trklabel' +
        (focused ? ' is-focus' : '') +
        (state.focusTrack && !focused ? ' is-dim' : '');
      button.setAttribute('data-track-id', track.id);
      button.setAttribute('data-tl-trk', '');
      button.setAttribute('aria-pressed', focused ? 'true' : 'false');
      const count = counts.get(track.id) ?? track.count;
      button.setAttribute(
        'title',
        t('timeline.trackLabelTitle', { name: track.name, count }),
      );
      button.setAttribute(
        'aria-label',
        t('timeline.trackLabelAria', { name: track.name, count }),
      );
      setCssVar(button, '--tend-tl-track-color', trackColorVar(track));
      const dot = createElIn(doc, 'i');
      dot.className = 'tend-tl-trkdot';
      dot.setAttribute('aria-hidden', 'true');
      const name = createSpanIn(doc);
      name.className = 'tend-tl-trkname';
      name.textContent = track.name;
      button.append(dot, name);
      labels.push(button);
    }
    headTracks.replaceChildren(...labels);
    const renderedCount = currentSelection.visible.length;
    summaryEl.textContent = t('timeline.summary', {
      count: renderedCount,
      tracks: currentVisibleTracks.length,
    });
  }

  function buildTodaySeparator(): HTMLElement {
    const row = createDivIn(doc);
    row.className = 'tend-tl-today';
    row.setAttribute('data-tl-today', '');
    row.setAttribute('role', 'separator');
    const date = formatMonthDay(state.today);
    const weekday = weekdayOfDate(state.today);
    row.setAttribute('aria-label', t('timeline.todayAria', { date, weekday }));
    const label = createSpanIn(doc);
    label.className = 'tend-tl-today-date';
    label.textContent = t('timeline.todayLine');
    const rule = createDivIn(doc);
    rule.className = 'tend-tl-today-rule';
    const pill = createSpanIn(doc);
    pill.className = 'tend-tl-today-pill';
    pill.textContent = t('timeline.todayPill', { date, weekday });
    const note = createSpanIn(doc);
    note.className = 'tend-tl-today-note';
    note.textContent = t('timeline.todayNote');
    rule.append(pill, note);
    row.append(label, rule);
    return row;
  }

  function slotPositionClass(slot: TimelineSlot, singleCol: boolean): string {
    if (singleCol) return 'tend-tl-slot--single';
    return slot.column === 0 ? 'tend-tl-slot--col0' : 'tend-tl-slot--col1';
  }

  function buildLeader(
    slot: TimelineSlot,
    leadX: number,
    trackColor: string,
    dimClass: string,
    itemId: string | null,
  ): HTMLElement {
    const leader = createSpanIn(doc);
    leader.className = `tend-tl-leader${dimClass}`;
    if (itemId) leader.setAttribute('data-item-id', itemId);
    const contentWidth = DATE_COLUMN_WIDTH + tracksWidthFor(currentVisibleTracks.length);
    setCssVar(leader, '--tend-tl-lead-left', `${(DATE_COLUMN_WIDTH + leadX).toFixed(1)}px`);
    setCssVar(leader, '--tend-tl-lead-top', `${slot.cy}px`);
    setCssVar(
      leader,
      '--tend-tl-lead-right',
      slot.column === 0
        ? `calc(100% - ${(contentWidth + 18).toFixed(1)}px)`
        : `calc(50% - ${(contentWidth / 2 + 4).toFixed(1)}px)`,
    );
    setCssVar(leader, '--tend-tl-track-color', trackColor);
    return leader;
  }

  function buildRow(
    row: TimelineRow,
    singleCol: boolean,
    trackById: ReadonlyMap<string, { track: TimelineTrack; index: number }>,
  ): HTMLElement {
    const rowEl = createDivIn(doc);
    rowEl.className = 'tend-tl-row';
    rowEl.setAttribute('data-tl-row', '');
    rowEl.setAttribute('data-date', row.date);
    setCssVar(rowEl, '--tend-tl-row-h', `${row.height}px`);

    // ---- 左日期轴 ----
    const dateCell = createDivIn(doc);
    dateCell.className = 'tend-tl-date';
    if (row.showWeekTick) {
      const tick = createSpanIn(doc);
      tick.className = 'tend-tl-weektick';
      tick.setAttribute('title', t('timeline.weekNo', { week: row.week }));
      tick.setAttribute('aria-hidden', 'true');
      dateCell.appendChild(tick);
    }
    if (row.showMonth) {
      const month = createSpanIn(doc);
      month.className = 'tend-tl-month';
      const year = row.date.slice(0, 4);
      const monthIndex = Number.parseInt(row.date.slice(5, 7), 10) - 1;
      const prefix = year !== state.today.slice(0, 4) ? `${row.date.slice(2, 4)} ` : '';
      month.textContent = `${prefix}${monthLabel(monthIndex)}`;
      dateCell.appendChild(month);
    }
    const dateLine = createSpanIn(doc);
    dateLine.className = 'tend-tl-dateline';
    const day = createSpanIn(doc);
    day.className = 'tend-tl-day';
    day.textContent = formatMonthDay(row.date);
    const weekday = createSpanIn(doc);
    weekday.className = 'tend-tl-wd';
    weekday.textContent = weekdayOfDate(row.date);
    dateLine.append(day, weekday);
    dateCell.appendChild(dateLine);
    if (row.gapDays > 2) {
      const gap = createSpanIn(doc);
      gap.className = 'tend-tl-gap';
      gap.setAttribute('title', t('timeline.gapDays', { days: row.gapDays }));
      gap.textContent = t('timeline.gapDays', { days: row.gapDays });
      dateCell.appendChild(gap);
    }

    // ---- 中间多轨道区 ----
    const tracksEl = createDivIn(doc);
    tracksEl.className = 'tend-tl-tracks';
    const focus = state.focusTrack;
    currentVisibleTracks.forEach((track, index) => {
      const x = centerXForTrack(index);
      const focusClass = focus ? (focus === track.id ? ' is-focus' : ' is-dim') : '';
      const guide = createDivIn(doc);
      guide.className = `tend-tl-guide${focusClass}`;
      guide.setAttribute('data-track-id', track.id);
      setCssVar(guide, '--tend-tl-x', `${x.toFixed(1)}px`);
      setCssVar(guide, '--tend-tl-track-color', trackColorVar(track));
      tracksEl.appendChild(guide);

      if (
        track.band &&
        track.startDate &&
        track.endDate &&
        row.date >= track.startDate &&
        row.date <= track.endDate
      ) {
        const contTop = Boolean(
          row.previousDate &&
            row.previousDate >= track.startDate &&
            row.previousDate <= track.endDate,
        );
        const contBottom = Boolean(
          row.nextDate && row.nextDate >= track.startDate && row.nextDate <= track.endDate,
        );
        const band = createDivIn(doc);
        band.className =
          `tend-tl-band${focusClass}` +
          (contTop ? ' tend-tl-band-cont-top' : '') +
          (contBottom ? ' tend-tl-band-cont-bottom' : '');
        band.setAttribute('data-track-id', track.id);
        setCssVar(band, '--tend-tl-x', `${x.toFixed(1)}px`);
        setCssVar(band, '--tend-tl-track-color', trackColorVar(track));
        tracksEl.appendChild(band);
      }
    });

    const lineSpecs: Array<{
      event: TimelineEvent;
      x1: number;
      x2: number;
      cy: number;
      color: string;
      dimClass: string;
    }> = [];
    for (const slot of row.slots) {
      if (slot.kind !== 'event' || !slot.event) continue;
      const event = slot.event;
      if (event.trackIndices.length <= 1) continue;
      const first = event.trackIndices[0];
      const last = event.trackIndices[event.trackIndices.length - 1];
      const primary = trackById.get(event.primaryTrackId)?.track;
      const itemDim = Boolean(focus && !event.trackIds.includes(focus));
      lineSpecs.push({
        event,
        x1: centerXForTrack(first),
        x2: centerXForTrack(last),
        cy: slot.cy,
        color: trackColorVar(primary),
        dimClass: itemDim ? ' is-dim' : '',
      });
    }
    if (lineSpecs.length > 0) {
      const svg = doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'tend-tl-svg');
      svg.setAttribute('viewBox', `0 0 ${tracksWidthFor(currentVisibleTracks.length)} ${row.height}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');
      for (const spec of lineSpecs) {
        const line = doc.createElementNS(SVG_NS, 'line');
        line.setAttribute('class', `tend-tl-conn${spec.dimClass}`);
        line.setAttribute('data-item-id', spec.event.item.id);
        line.setAttribute('x1', spec.x1.toFixed(1));
        line.setAttribute('y1', spec.cy.toFixed(1));
        line.setAttribute('x2', spec.x2.toFixed(1));
        line.setAttribute('y2', spec.cy.toFixed(1));
        setCssVar(line, '--tend-tl-track-color', spec.color);
        svg.appendChild(line);
      }
      tracksEl.appendChild(svg);
    }

    for (const slot of row.slots) {
      if (slot.kind !== 'event' || !slot.event) continue;
      const event = slot.event;
      const item = event.item;
      const itemDim = Boolean(focus && !event.trackIds.includes(focus));
      const dimClass = itemDim ? ' is-dim' : '';
      event.trackIds.forEach((trackId, trackPosition) => {
        const trackIndex = event.trackIndices[trackPosition] ?? 0;
        const track = currentVisibleTracks[trackIndex];
        const x = centerXForTrack(trackIndex);
        const color = trackColorVar(track);
        const node = createElIn(doc, 'button');
        node.type = 'button';
        node.className = `tend-tl-node tend-tl-node--${item.kind}${dimClass}`;
        node.setAttribute('data-item-id', item.id);
        node.setAttribute('data-track-id', trackId);
        setCssVar(node, '--tend-tl-node-left', `${x.toFixed(1)}px`);
        setCssVar(node, '--tend-tl-node-top', `${slot.cy}px`);
        setCssVar(node, '--tend-tl-track-color', color);
        const dateText = formatMonthDay(item.date);
        node.setAttribute(
          'title',
          t('timeline.itemTitle', { title: item.title, kind: kindLabel(item.kind), date: dateText }),
        );
        node.setAttribute(
          'aria-label',
          t('timeline.nodeAria', {
            kind: kindLabel(item.kind),
            title: item.title,
            date: dateText,
          }),
        );
        const shape = createSpanIn(doc);
        shape.className = 'tend-tl-shape';
        node.appendChild(shape);
        tracksEl.appendChild(node);
      });
    }

    // ---- 右事件胶囊区 ----
    const cardsEl = createDivIn(doc);
    cardsEl.className = 'tend-tl-cards';
    const leaders: HTMLElement[] = [];
    for (const slot of row.slots) {
      if (slot.kind === 'event' && slot.event) {
        const event = slot.event;
        const item = event.item;
        const itemDim = Boolean(focus && !event.trackIds.includes(focus));
        const dimClass = itemDim ? ' is-dim' : '';
        const primary = trackById.get(event.primaryTrackId)?.track;
        const primaryColor = trackColorVar(primary);
        const lastTrackIndex = event.trackIndices[event.trackIndices.length - 1] ?? 0;
        leaders.push(
          buildLeader(slot, centerXForTrack(lastTrackIndex), primaryColor, dimClass, item.id),
        );

        const slotEl = createDivIn(doc);
        slotEl.className = `tend-tl-slot ${slotPositionClass(slot, singleCol)}`;
        setCssVar(slotEl, '--tend-tl-slot-top', `${slot.y}px`);

        const pill = createElIn(doc, 'button');
        pill.type = 'button';
        pill.className = `tend-tl-pill${dimClass}`;
        pill.setAttribute('data-item-id', item.id);
        setCssVar(pill, '--tend-tl-track-color', primaryColor);
        const dateText = formatMonthDay(item.date);
        pill.setAttribute(
          'title',
          t('timeline.itemTitle', { title: item.title, kind: kindLabel(item.kind), date: dateText }),
        );
        pill.setAttribute(
          'aria-label',
          t('timeline.itemAria', { title: item.title, kind: kindLabel(item.kind), date: dateText }),
        );
        const dots = createSpanIn(doc);
        dots.className = 'tend-tl-pilldots';
        dots.setAttribute('aria-hidden', 'true');
        event.trackIds.slice(0, 3).forEach((trackId) => {
          const track = trackById.get(trackId)?.track;
          const dot = createSpanIn(doc);
          dot.className = 'tend-tl-pilldot';
          setCssVar(dot, '--tend-tl-track-color', trackColorVar(track));
          dots.appendChild(dot);
        });
        const title = createSpanIn(doc);
        title.className = 'tend-tl-pilltitle';
        title.textContent = item.title;
        const date = createSpanIn(doc);
        date.className = 'tend-tl-pilldate';
        date.textContent = dateText;
        pill.append(dots, title, date);
        slotEl.appendChild(pill);
        cardsEl.appendChild(slotEl);
      } else if (slot.kind === 'more') {
        const trackId = slot.trackId ?? '';
        const trackEntry = trackById.get(trackId);
        const track = trackEntry?.track;
        const color = trackColorVar(track);
        const itemDim = Boolean(focus && focus !== trackId);
        const dimClass = itemDim ? ' is-dim' : '';
        const trackIndex = trackEntry?.index ?? -1;
        leaders.push(
          buildLeader(slot, centerXForTrack(trackIndex < 0 ? 0 : trackIndex), color, dimClass, null),
        );

        const slotEl = createDivIn(doc);
        slotEl.className = `tend-tl-slot ${slotPositionClass(slot, singleCol)}`;
        setCssVar(slotEl, '--tend-tl-slot-top', `${slot.y}px`);
        const more = createElIn(doc, 'button');
        more.type = 'button';
        more.className = `tend-tl-morebtn${dimClass}`;
        more.setAttribute('data-tl-group', slot.groupKey ?? '');
        more.setAttribute('aria-expanded', slot.expanded ? 'true' : 'false');
        more.setAttribute(
          'title',
          slot.expanded
            ? t('timeline.collapse')
            : t('timeline.moreHidden', { count: slot.hiddenCount ?? 0 }),
        );
        setCssVar(more, '--tend-tl-track-color', color);
        more.textContent = slot.expanded ? t('timeline.collapse') : `+${slot.hiddenCount ?? 0}`;
        slotEl.appendChild(more);
        cardsEl.appendChild(slotEl);
      }
    }

    rowEl.append(dateCell, tracksEl, cardsEl, ...leaders);
    return rowEl;
  }

  function renderBody(rows: TimelineRow[], singleCol: boolean): void {
    const children: HTMLElement[] = [];
    if (rows.length === 0) {
      const empty = createDivIn(doc);
      empty.className = 'tend-tl-empty';
      const title = createElIn(doc, 'b');
      title.textContent = t('timeline.empty.title');
      const hint = createSpanIn(doc);
      hint.textContent = t('timeline.empty.body');
      empty.append(title, hint);
      children.push(empty);
      body.replaceChildren(...children);
      return;
    }
    let todayInserted = false;
    const trackById = new Map(
      currentVisibleTracks.map((track, index) => [track.id, { track, index }]),
    );
    const visibleRows = rows.slice(0, state.visibleRowLimit);
    for (const row of visibleRows) {
      if (!todayInserted && row.date <= state.today) {
        children.push(buildTodaySeparator());
        todayInserted = true;
      }
      children.push(buildRow(row, singleCol, trackById));
    }
    if (!todayInserted) children.push(buildTodaySeparator());
    if (rows.length > visibleRows.length) {
      const remaining = rows.length - visibleRows.length;
      const moreWrap = createDivIn(doc);
      moreWrap.className = 'tend-todo-loadmore';
      const moreButton = createElIn(doc, 'button');
      moreButton.type = 'button';
      moreButton.className = 'ot-load-more';
      moreButton.setAttribute('data-tend-timeline-load-more', '');
      moreButton.textContent = t('table.loadMore', { count: remaining });
      moreButton.addEventListener('click', () => {
        state.visibleRowLimit += TIMELINE_ROW_PAGE_SIZE;
        renderBody(rows, singleCol);
      });
      moreWrap.appendChild(moreButton);
      children.push(moreWrap);
    }
    body.replaceChildren(...children);
  }

  function renderFoot(hasRows: boolean): void {
    if (!hasRows) {
      foot.replaceChildren();
      return;
    }
    const olderRemaining = currentSelection.olderRemaining;
    if (olderRemaining > 0) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-tl-load-earlier';
      button.setAttribute('data-tl-load-earlier', '');
      const label = createSpanIn(doc);
      label.textContent = t('timeline.loadEarlier');
      const small = createElIn(doc, 'small');
      small.textContent = t('timeline.olderRemaining', { count: olderRemaining });
      button.append(label, small);
      foot.replaceChildren(button);
      return;
    }
    const note = createSpanIn(doc);
    note.className = 'tend-tl-foot-note';
    if (state.range === 'all') {
      note.textContent = t('timeline.allShown', { count: currentSelection.visible.length });
    } else if (currentSelection.olderPool.length > 0) {
      note.textContent = t('timeline.allOlderLoaded');
    } else {
      note.textContent = t('timeline.noOlder');
    }
    foot.replaceChildren(note);
  }

  function renderTempo(items: readonly TimelineItem[], allTracks: readonly TimelineTrack[]): void {
    const days = buildTempoStats(
      items,
      state.today,
      state.dimension,
      allTracks,
      state.projects,
    );
    const dayNodes: HTMLElement[] = [];
    for (const day of days) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className =
        'tend-tl-tempo-day' +
        (day.total === 0 ? ' is-empty' : '') +
        (day.isToday ? ' is-today' : '');
      button.setAttribute('data-date', day.date);
      if (day.total === 0) button.disabled = true;
      const dateText = formatMonthDay(day.date);
      const weekday = weekdayOfDate(day.date);
      button.setAttribute(
        'title',
        t('timeline.tempo.dayTitle', { date: dateText, weekday, count: day.total }),
      );
      button.setAttribute(
        'aria-label',
        day.total > 0
          ? t('timeline.tempo.dayAriaJump', { date: dateText, count: day.total })
          : t('timeline.tempo.dayAriaEmpty', { date: dateText }),
      );
      const stack = createSpanIn(doc);
      stack.className = 'tend-tl-tempo-stack';
      let remainingCap = MAX_TEMPO_SEGMENTS_PER_DAY;
      for (const segment of day.segments) {
        if (remainingCap <= 0) break;
        const count =
          day.total <= MAX_TEMPO_SEGMENTS_PER_DAY
            ? segment.count
            : Math.min(
                remainingCap,
                Math.max(1, Math.round((segment.count / day.total) * MAX_TEMPO_SEGMENTS_PER_DAY)),
              );
        remainingCap -= count;
        for (let i = 0; i < count; i += 1) {
          const seg = createSpanIn(doc);
          seg.className = 'tend-tl-tempo-seg';
          setCssVar(seg, '--tend-tl-track-color', `var(--tend-tl-t${segment.colorIndex + 1})`);
          stack.appendChild(seg);
        }
      }
      button.appendChild(stack);
      dayNodes.push(button);
    }
    tempoChart.replaceChildren(...dayNodes);

    const axisDates = tempoAxisDates(state.today);
    const axisNodes = axisDates.map((date, index) => {
      const label = createSpanIn(doc);
      const text = formatMonthDay(date);
      label.textContent =
        index === axisDates.length - 1
          ? t('timeline.tempo.today', { date: text })
          : text;
      return label;
    });
    tempoAxis.replaceChildren(...axisNodes);
  }

  function render(): void {
    if (state.disposed) return;
    const width = readWidth();
    const maxTracks = maxTracksForWidth(width);
    currentMaxTracks = maxTracks;
    const singleCol = isSingleColumnWidth(width);

    const allItems = collectTimelineItems({
      tasks: state.tasks,
      projects: state.projects,
      goals: state.goals,
      notes: state.notes,
    });
    currentItemsById = new Map(allItems.map((item) => [item.id, item]));
    const allTracks = buildTracks(state.dimension, allItems, state.projects);
    currentAllTracks = allTracks;

    const customized = Boolean(state.trackSelectionCustomized[state.dimension]);
    const selection = resolveTrackSelection(
      allTracks,
      customized ? state.trackSelections[state.dimension] : undefined,
      maxTracks,
    );
    if (customized) state.trackSelections[state.dimension] = selection;
    currentSelectedTrackIds = selection;
    const selectedSet = new Set(selection);
    const visibleTracks = allTracks.filter((track) => selectedSet.has(track.id));
    currentVisibleTracks = visibleTracks;
    if (state.focusTrack && !visibleTracks.some((track) => track.id === state.focusTrack)) {
      state.focusTrack = null;
    }

    setCssVar(root, '--tend-tl-tracks-w', `${tracksWidthFor(visibleTracks.length)}px`);

    const typedItems = filterTimelineItems(allItems, state.types);
    const rangeSelection = selectRangeItems(
      typedItems,
      state.today,
      state.range,
      state.olderBatches,
    );
    currentSelection = rangeSelection;

    const rows = buildTimelineRows(rangeSelection.visible, {
      dimension: state.dimension,
      projects: state.projects,
      tracks: visibleTracks,
      expanded: state.expanded,
      singleColumn: singleCol,
    });

    currentEventsById = new Map();
    for (const row of rows) {
      for (const slot of row.slots) {
        if (slot.kind === 'event' && slot.event) {
          currentEventsById.set(slot.event.item.id, slot.event);
        }
      }
    }

    const hasRows = rows.length > 0;
    renderHead();
    renderBody(rows, singleCol);
    renderFoot(hasRows);
    renderTempo(typedItems, allTracks);
    if (state.trackPopOpen) renderTrackPop();
    syncToolbar();
    state.hoverId = null;
    applyHover();
  }

  // ---- 滚动辅助 ----
  function scrollElementTo(el: HTMLElement, block: 'center' | 'start' = 'center'): void {
    if (typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block });
        return;
      } catch {
        // jsdom / 旧宿主不支持滚动参数时走下面的兜底。
      }
    }
    const viewRect = scroller.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    scroller.scrollTop += rect.top - viewRect.top - (viewRect.height - rect.height) / 2;
  }

  function flashRow(row: HTMLElement): void {
    row.classList.remove('is-flash');
    row.classList.add('is-flash');
    schedule(() => row.classList.remove('is-flash'), 1600);
  }

  function findRowElement(date: string): HTMLElement | null {
    return body.querySelector<HTMLElement>(`.tend-tl-row[data-date="${date}"]`);
  }

  function jumpToDate(date: string): void {
    let row = findRowElement(date);
    let expandedRange = false;
    if (!row && state.range !== 'all') {
      state.range = 'all';
      state.olderBatches = 0;
      expandedRange = true;
      render();
      row = findRowElement(date);
    }
    if (!row) {
      let changedTypes = false;
      for (const kind of TIMELINE_CONTENT_TYPES) {
        if (!state.types[kind]) {
          state.types[kind] = true;
          changedTypes = true;
        }
      }
      if (changedTypes) {
        render();
        row = findRowElement(date);
      }
    }
    const label = formatMonthDay(date);
    if (row) {
      scrollElementTo(row, 'center');
      flashRow(row);
      ctx.toast.show(
        expandedRange
          ? t('timeline.jumpExpanded', { date: label })
          : t('timeline.tempoJump', { date: label }),
      );
    } else {
      ctx.toast.show(t('timeline.jumpMissing', { date: label }));
    }
  }

  // ---- 事件处理 ----
  headTracks.addEventListener('click', (event) => {
    const button = closestFromEvent(event, '.tend-tl-trklabel');
    if (!button) return;
    const trackId = button.getAttribute('data-track-id');
    if (!trackId) return;
    if (state.focusTrack === trackId) {
      state.focusTrack = null;
      render();
      ctx.toast.show(t('timeline.trackUnfocus'));
      return;
    }
    state.focusTrack = trackId;
    const track = currentVisibleTracks.find((candidate) => candidate.id === trackId);
    render();
    ctx.toast.show(t('timeline.trackFocus', { name: track?.name ?? trackId }));
  });

  body.addEventListener('mouseover', (event) => {
    const itemEl = closestFromEvent(event, '[data-item-id]');
    const id = itemEl?.getAttribute('data-item-id') ?? null;
    if (id === state.hoverId) return;
    state.hoverId = id;
    applyHover();
  });

  body.addEventListener('mouseout', (event) => {
    const itemEl = closestFromEvent(event, '[data-item-id]');
    if (!itemEl) return;
    const related = event.relatedTarget;
    if (related instanceof Element) {
      const to = related.closest('[data-item-id]');
      if (to && to.getAttribute('data-item-id') === state.hoverId) return;
    }
    if (state.hoverId !== null) {
      state.hoverId = null;
      applyHover();
    }
  });

  body.addEventListener('mouseleave', () => {
    if (state.hoverId === null) return;
    state.hoverId = null;
    applyHover();
  });

  async function activateItem(item: TimelineItem): Promise<void> {
    if (item.source === 'task' && item.taskId) {
      const task = state.tasks.find((candidate) => candidate.id === item.taskId);
      if (!task) return;
      openTaskEditor(
        task,
        state.projects,
        {
          doc,
          openModal: (options) => ctx.openModal(options),
          toast: (message) => ctx.toast.show(message),
          repository: ctx.plugin.repository,
          listMarkdownFiles: () =>
            (ctx.plugin.listMarkdownFiles?.() ?? []).map((path) => ({ path })),
          resolveLink: (linkpath, sourcePath) =>
            ctx.plugin.resolveLink?.(linkpath, sourcePath) ?? null,
          openFile: (path) => ctx.plugin.openFile?.(path) ?? Promise.resolve(false),
          taskTypes: collectTaskTypes(state.tasks),
          today: state.today,
        },
        () => void refresh(),
      );
      return;
    }
    const path = item.filePath;
    if (!ctx.plugin.openFile) {
      ctx.toast.show(t('timeline.openUnavailable', { path }));
      return;
    }
    try {
      const opened = await ctx.plugin.openFile(path);
      if (!opened) ctx.toast.show(t('timeline.openFailed', { path }));
    } catch {
      ctx.toast.show(t('timeline.openFailed', { path }));
    }
  }

  body.addEventListener('click', (event) => {
    const more = closestFromEvent(event, '.tend-tl-morebtn');
    if (more) {
      const groupKey = more.getAttribute('data-tl-group');
      if (!groupKey) return;
      if (state.expanded.has(groupKey)) state.expanded.delete(groupKey);
      else state.expanded.add(groupKey);
      render();
      return;
    }
    const itemEl = closestFromEvent(event, '[data-item-id]');
    if (!itemEl) return;
    const itemId = itemEl.getAttribute('data-item-id');
    if (!itemId) return;
    const item = currentItemsById.get(itemId);
    if (!item) return;
    void activateItem(item);
  });

  foot.addEventListener('click', (event) => {
    const button = closestFromEvent(event, '[data-tl-load-earlier]');
    if (!button) return;
    const remaining = currentSelection.olderRemaining;
    if (remaining <= 0) return;
    const batch = Math.min(PAGE_SIZE, remaining);
    state.olderBatches += 1;
    state.visibleRowLimit += batch;
    render();
    ctx.toast.show(t('timeline.loadedOlder', { count: batch }));
  });

  todayButton.addEventListener('click', () => {
    const todayLine = body.querySelector<HTMLElement>('[data-tl-today]');
    if (todayLine) scrollElementTo(todayLine, 'center');
    else scroller.scrollTop = 0;
  });

  tempoChart.addEventListener('click', (event) => {
    const day = closestFromEvent(event, '.tend-tl-tempo-day');
    if (!day) return;
    const date = day.getAttribute('data-date');
    if (date) jumpToDate(date);
  });

  trackButton.addEventListener('click', (event) => {
    event.stopPropagation();
    state.trackPopOpen = !state.trackPopOpen;
    if (state.trackPopOpen) renderTrackPop();
    syncToolbar();
  });

  trackPopList.addEventListener('click', (event) => {
    event.stopPropagation();
    const option = closestFromEvent(event, '[data-tl-opt]');
    if (!option) return;
    const trackId = option.getAttribute('data-tl-opt');
    if (!trackId) return;
    const selected = currentSelectedTrackIds.slice();
    const position = selected.indexOf(trackId);
    if (position !== -1) {
      selected.splice(position, 1);
      if (state.focusTrack === trackId) state.focusTrack = null;
    } else {
      if (selected.length >= currentMaxTracks) {
        ctx.toast.show(t('timeline.trackMax', { max: currentMaxTracks }));
        return;
      }
      selected.push(trackId);
    }
    const selectedSet = new Set(selected);
    state.trackSelectionCustomized[state.dimension] = true;
    state.trackSelections[state.dimension] = currentAllTracks
      .filter((track) => selectedSet.has(track.id))
      .map((track) => track.id);
    render();
  });

  const onDocumentClick = (event: MouseEvent): void => {
    if (!state.trackPopOpen) return;
    const target = event.target;
    if (target instanceof Node && trackCtl.contains(target)) return;
    state.trackPopOpen = false;
    syncToolbar();
  };
  doc.addEventListener('click', onDocumentClick);

  // ---- 仓库 / 时钟订阅 ----
  const repository = ctx.plugin.repository;
  const unsubscribeRepository = subscribeRepositoryRefresh(repository, refresh);

  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    const today = todayLocal(now);
    if (today === state.today) return;
    state.today = today;
    render();
  });

  let lastWidth = readWidth();
  const onResize = (): void => {
    if (state.disposed) return;
    const width = readWidth();
    if (width === lastWidth) return;
    const previousWidth = lastWidth;
    lastWidth = width;
    if (
      maxTracksForWidth(previousWidth) !== maxTracksForWidth(width) ||
      isSingleColumnWidth(previousWidth) !== isSingleColumnWidth(width)
    ) {
      render();
    }
  };
  viewWindow?.addEventListener('resize', onResize);

  // 分屏拖动只改变容器宽度，不触发 window.resize；监听容器自身尺寸。
  const ResizeObserverCtor =
    typeof ResizeObserver !== 'undefined' ? ResizeObserver : viewWindow?.ResizeObserver;
  let resizeObserver: ResizeObserver | null = null;
  if (ResizeObserverCtor) {
    resizeObserver = new ResizeObserverCtor(() => onResize());
    resizeObserver.observe(root);
  }

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribeRepository();
    unsubscribeClock();
    doc.removeEventListener('click', onDocumentClick);
    viewWindow?.removeEventListener('resize', onResize);
    resizeObserver?.disconnect();
    resizeObserver = null;
    for (const handle of timers) (viewWindow ?? window).clearTimeout(handle);
    timers.clear();
    root.remove();
  });

  async function refresh(): Promise<void> {
    if (!repository) {
      loadingState.clear();
      return;
    }
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    try {
      const [tasks, projects, goals, notes] = await Promise.all([
        typeof repository.listTasks === 'function' ? repository.listTasks() : Promise.resolve([] as Task[]),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([] as Project[]),
        typeof repository.listGoals === 'function'
          ? repository.listGoals()
          : Promise.resolve([] as Goal[]),
        typeof repository.listNotes === 'function'
          ? repository.listNotes()
          : Promise.resolve([] as Note[]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      state.goals = goals;
      state.notes = notes;
      render();
    } catch (error) {
      if (!state.disposed) {
        ctx.toast.show(t('timeline.loadFailed', { error: errorText(error) }));
      }
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  }

  // ---- 首帧：任意同步快照可用就立刻画，不触发额外全库扫描 ----
  const tasksSnapshot = peekTasks(repository);
  const projectsSnapshot = peekProjects(repository);
  const goalsSnapshot = peekGoals(repository);
  const notesSnapshot = peekNotes(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  if (goalsSnapshot !== null) state.goals = goalsSnapshot;
  if (notesSnapshot !== null) state.notes = notesSnapshot;
  const hasAnySnapshot =
    tasksSnapshot !== null ||
    projectsSnapshot !== null ||
    goalsSnapshot !== null ||
    notesSnapshot !== null;
  if (hasAnySnapshot) {
    render();
  } else {
    loadingState.show();
  }
  void refresh();
};
