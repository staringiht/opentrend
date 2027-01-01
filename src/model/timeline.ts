/**
 * 脉络 / Timeline 视图的纯模型层（0.7.5）。
 *
 * 只做「真实数据 → 时间轴需要的形状」的纯计算，不读 vault、不碰 DOM：
 * - 任务 / 目标里程碑 / 便签四类内容聚合；
 * - 项目 / 标签 / 任务类型 / 四象限四种维度分轨；
 * - 多标签跨轨 trackIndices、活跃区间带起止日；
 * - 最新在上的日期分桶（空日不占高度）、日期间隔、同日同轨超过 2 条折叠 +N；
 * - 近 30 / 90 天 / 全部范围过滤与「加载更早」分页；
 * - 底部近 60 天节奏堆叠统计。
 */
import type { Goal, Note, Project, Quadrant, Task } from './types';
import { compareDefault } from './collator';
import { addDays, parseDate, weekdayOf } from '../storage/date';
import { t } from '../i18n';

export const DATE_COLUMN_WIDTH = 56;
export const TRACK_STEP = 24;
export const TRACK_PADDING = 6;
export const TRACK_WIDTH_MAX = 204;
export const TRACK_PALETTE_SIZE = 8;
export const PILL_HEIGHT = 28;
export const SLOT_HEIGHT = 34;
export const ROW_PADDING = 8;
export const PAGE_SIZE = 12;
export const TEMPO_DAYS = 60;
export const FOLD_THRESHOLD = 2;

export const MILESTONE_TAGS: readonly string[] = ['里程碑', 'milestone'];

export type TimelineDimension = 'project' | 'tag' | 'type' | 'quadrant';
export type TimelineContentType = 'done' | 'planned' | 'milestone' | 'note';
export type TimelineRange = '30' | '90' | 'all';
export type TimelineKind = TimelineContentType;
export type TimelineSource = 'task' | 'goal' | 'note';

export type ContentTypeFilter = Record<TimelineContentType, boolean>;

export const TIMELINE_CONTENT_TYPES: readonly TimelineContentType[] = [
  'done',
  'planned',
  'milestone',
  'note',
] as const;

export const TIMELINE_DIMENSIONS: readonly TimelineDimension[] = [
  'project',
  'tag',
  'type',
  'quadrant',
] as const;

export const TIMELINE_RANGES: readonly TimelineRange[] = ['30', '90', 'all'] as const;

export const UNASSIGNED_PROJECT_TRACK = 'p:__none__';
export const UNTAGGED_TRACK = 't:__untagged__';
export const UNTYPED_TRACK = 'k:__none__';
export const UNASSIGNED_QUADRANT_TRACK = 'q:__none__';

export interface TimelineItem {
  id: string;
  kind: TimelineKind;
  source: TimelineSource;
  title: string;
  /** `YYYY-MM-DD`。 */
  date: string;
  filePath: string;
  line: number;
  taskId?: string;
  goalId?: string;
  noteId?: string;
  projectId?: string;
  taskType?: string;
  quadrant?: Quadrant;
  tags: string[];
}

export interface TimelineCollections {
  tasks?: readonly Task[];
  projects?: readonly Project[];
  goals?: readonly Goal[];
  notes?: readonly Note[];
}

export interface TimelineTrack {
  id: string;
  name: string;
  /** 0–7，对应 CSS 里 8 轨柔和色盘。 */
  colorIndex: number;
  band: boolean;
  startDate?: string;
  endDate?: string;
  count: number;
  dimension: TimelineDimension;
}

export interface TimelineEvent {
  item: TimelineItem;
  trackIds: string[];
  trackIndices: number[];
  primaryTrackId: string;
}

export interface TimelineSlot {
  kind: 'event' | 'more';
  event?: TimelineEvent;
  groupKey?: string;
  hiddenCount?: number;
  expanded?: boolean;
  trackId?: string;
  column: 0 | 1;
  rowIndex: number;
  y: number;
  cy: number;
}

export interface TimelineRow {
  date: string;
  monthKey: string;
  showMonth: boolean;
  week: number;
  showWeekTick: boolean;
  gapDays: number;
  slots: TimelineSlot[];
  height: number;
  count: number;
  previousDate: string | null;
  nextDate: string | null;
}

export interface BuildRowsOptions {
  dimension: TimelineDimension;
  projects?: readonly Project[];
  tracks: readonly TimelineTrack[];
  expanded?: ReadonlySet<string>;
  singleColumn?: boolean;
}

export interface RangeSelection {
  visible: TimelineItem[];
  olderPool: TimelineItem[];
  revealedOlder: number;
  olderRemaining: number;
}

export interface TempoSegment {
  trackId: string;
  colorIndex: number;
  count: number;
}

export interface TempoDay {
  date: string;
  total: number;
  segments: TempoSegment[];
  isToday: boolean;
}

function validDate(value: string | undefined): string | undefined {
  return typeof value === 'string' && parseDate(value) ? value : undefined;
}

function firstDate(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const date = validDate(value);
    if (date) return date;
  }
  return undefined;
}

function normalizeTag(tag: string): string {
  return tag.replace(/^#/, '').trim();
}

export function isMilestoneTag(tag: string): boolean {
  const text = normalizeTag(tag);
  if (!text) return false;
  return text === '里程碑' || text.toLowerCase() === 'milestone';
}

function hasMilestoneTag(tags: readonly string[] | undefined): boolean {
  return (tags ?? []).some((tag) => isMilestoneTag(tag));
}

/** 便签正文第一行非空文字作为标题；没有正文时回退到本地化占位。 */
export function timelineNoteTitle(note: Note): string {
  const line = (note.content ?? '')
    .split('\n')
    .map((text) => text.trim())
    .find((text) => text.length > 0);
  if (!line) return t('timeline.noteUntitled');
  return line.length > 28 ? `${line.slice(0, 28)}…` : line;
}

/**
 * 把真实数据转换为时间轴条目。
 *
 * - 带 `#里程碑` / `#milestone` 的任务与 Goal 中 `level === 'milestone'` 的目标
 *   归入 `milestone`，不再重复进入 done / planned；
 * - 已完成任务按 completedAt → dueDate → scheduledDate → updatedAt → createdAt；
 * - 计划中任务按 scheduledDate → dueDate → startDate；
 * - 便签按 date → updatedAt → createdAt。
 */
export function collectTimelineItems(input: TimelineCollections): TimelineItem[] {
  const items: TimelineItem[] = [];

  for (const task of input.tasks ?? []) {
    const tags = (task.tags ?? []).map(normalizeTag).filter(Boolean);
    const milestone = hasMilestoneTag(task.tags);
    const done = task.status === 'done';
    const kind: TimelineKind = milestone ? 'milestone' : done ? 'done' : 'planned';
    const date = milestone
      ? firstDate(task.dueDate, task.scheduledDate, task.completedAt)
      : done
        ? firstDate(
            task.completedAt,
            task.dueDate,
            task.scheduledDate,
            task.updatedAt,
            task.createdAt,
          )
        : firstDate(task.scheduledDate, task.dueDate, task.startDate);
    if (!date) continue;
    items.push({
      id: `task:${task.id}:${kind}`,
      kind,
      source: 'task',
      title: task.title.trim() || t('timeline.taskUntitled'),
      date,
      filePath: task.filePath,
      line: task.line,
      taskId: task.id,
      projectId: task.projectId,
      taskType: task.taskType?.trim() || undefined,
      quadrant: task.quadrant,
      tags,
    });
  }

  for (const goal of input.goals ?? []) {
    if (goal.level !== 'milestone') continue;
    const date = firstDate(goal.targetDate);
    if (!date) continue;
    items.push({
      id: `goal:${goal.id}`,
      kind: 'milestone',
      source: 'goal',
      title: goal.title.trim() || t('timeline.goalUntitled'),
      date,
      // Goal.id 就是目标笔记的 vault 路径（与仓库实现一致）。
      filePath: goal.id,
      line: 0,
      goalId: goal.id,
      projectId: goal.projectId,
      tags: [],
    });
  }

  for (const note of input.notes ?? []) {
    const date = firstDate(note.date, note.updatedAt, note.createdAt);
    if (!date) continue;
    items.push({
      id: `note:${note.id}`,
      kind: 'note',
      source: 'note',
      title: timelineNoteTitle(note),
      date,
      filePath: note.filePath,
      line: 0,
      noteId: note.id,
      tags: [],
    });
  }

  return items;
}

/** 4 类内容多选筛选；默认全选。 */
export function filterTimelineItems(
  items: readonly TimelineItem[],
  filter: ContentTypeFilter,
): TimelineItem[] {
  return items.filter((item) => filter[item.kind]);
}

function buildProjectLookup(projects: readonly Project[]): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const project of projects) {
    const trackId = `p:${project.id}`;
    for (const alias of [project.id, project.slug, project.name]) {
      const key = alias.trim();
      if (key && !lookup.has(key)) lookup.set(key, trackId);
    }
  }
  return lookup;
}

function projectTrackId(
  projectRef: string | undefined,
  lookup: ReadonlyMap<string, string>,
): string {
  const key = projectRef?.trim();
  if (!key) return UNASSIGNED_PROJECT_TRACK;
  return lookup.get(key) ?? UNASSIGNED_PROJECT_TRACK;
}

function itemTrackIdsWithLookup(
  item: TimelineItem,
  dimension: TimelineDimension,
  lookup: ReadonlyMap<string, string>,
): string[] {
  if (dimension === 'project') {
    return [projectTrackId(item.projectId, lookup)];
  }
  if (dimension === 'tag') {
    const tags = Array.from(
      new Set((item.tags ?? []).map(normalizeTag).filter((tag) => tag.length > 0)),
    );
    if (tags.length === 0) return [UNTAGGED_TRACK];
    return tags.map((tag) => `t:${tag}`);
  }
  if (dimension === 'type') {
    const type = item.taskType?.trim();
    return [type ? `k:${type}` : UNTYPED_TRACK];
  }
  return [item.quadrant ? `q:${item.quadrant}` : UNASSIGNED_QUADRANT_TRACK];
}

/** 单条在指定维度下命中的轨道 id（标签维度可返回多个）。 */
export function itemTrackIds(
  item: TimelineItem,
  dimension: TimelineDimension,
  projects: readonly Project[] = [],
): string[] {
  return itemTrackIdsWithLookup(item, dimension, buildProjectLookup(projects));
}

interface TrackSeed {
  id: string;
  name: string;
  band: boolean;
  startDate?: string;
  endDate?: string;
  order: number;
}

function countTrackHits(
  items: readonly TimelineItem[],
  dimension: TimelineDimension,
  lookup: ReadonlyMap<string, string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const id of itemTrackIdsWithLookup(item, dimension, lookup)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function seedTracks(
  dimension: TimelineDimension,
  items: readonly TimelineItem[],
  projects: readonly Project[],
  counts: ReadonlyMap<string, number>,
): TrackSeed[] {
  if (dimension === 'project') {
    const seeds: TrackSeed[] = projects.map((project, index) => {
      const startDate = validDate(project.startDate);
      const endDate = validDate(project.endDate);
      return {
        id: `p:${project.id}`,
        name: project.name || t('timeline.untracked'),
        band: Boolean(startDate && endDate),
        startDate,
        endDate,
        order: index,
      };
    });
    seeds.push({
      id: UNASSIGNED_PROJECT_TRACK,
      name: t('timeline.untracked'),
      band: false,
      order: projects.length,
    });
    return seeds;
  }

  if (dimension === 'tag') {
    const tagOrder = new Map<string, number>();
    for (const item of items) {
      for (const tag of item.tags ?? []) {
        const clean = normalizeTag(tag);
        if (clean && !tagOrder.has(clean)) tagOrder.set(clean, tagOrder.size);
      }
    }
    const seeds: TrackSeed[] = [...tagOrder.entries()].map(([tag, order]) => ({
      id: `t:${tag}`,
      name: `#${tag}`,
      band: false,
      order,
    }));
    if ((counts.get(UNTAGGED_TRACK) ?? 0) > 0) {
      seeds.push({
        id: UNTAGGED_TRACK,
        name: t('timeline.untagged'),
        band: false,
        order: seeds.length,
      });
    }
    return seeds;
  }

  if (dimension === 'type') {
    const typeOrder = new Map<string, number>();
    for (const item of items) {
      const type = item.taskType?.trim();
      if (type && !typeOrder.has(type)) typeOrder.set(type, typeOrder.size);
    }
    const seeds: TrackSeed[] = [...typeOrder.entries()].map(([type, order]) => ({
      id: `k:${type}`,
      name: type,
      band: false,
      order,
    }));
    if ((counts.get(UNTYPED_TRACK) ?? 0) > 0) {
      seeds.push({
        id: UNTYPED_TRACK,
        name: t('timeline.noType'),
        band: false,
        order: seeds.length,
      });
    }
    return seeds;
  }

  const quadrantNames: Array<[Quadrant, string]> = [
    ['Q1', t('todo.q1')],
    ['Q2', t('todo.q2')],
    ['Q3', t('todo.q3')],
    ['Q4', t('todo.q4')],
  ];
  const seeds: TrackSeed[] = quadrantNames.map(([quadrant, label], order) => ({
    id: `q:${quadrant}`,
    name: `${quadrant} · ${label}`,
    band: false,
    order,
  }));
  if ((counts.get(UNASSIGNED_QUADRANT_TRACK) ?? 0) > 0) {
    seeds.push({
      id: UNASSIGNED_QUADRANT_TRACK,
      name: t('timeline.noQuadrant'),
      band: false,
      order: seeds.length,
    });
  }
  return seeds;
}

/**
 * 生成指定维度的全部轨道，按事件数从多到少排序并分配 0–7 色盘序号。
 *
 * 项目维度始终包含「未归属」轨，并保留项目 startDate / endDate 作为活跃区间带；
 * 标签 / 类型 / 象限维度按实际数据生成轨道。
 */
export function buildTracks(
  dimension: TimelineDimension,
  items: readonly TimelineItem[],
  projects: readonly Project[] = [],
): TimelineTrack[] {
  const lookup = buildProjectLookup(projects);
  const counts = countTrackHits(items, dimension, lookup);
  const seeds = seedTracks(dimension, items, projects, counts);
  const sorted =
    dimension === 'quadrant'
      ? [...seeds].sort((a, b) => a.order - b.order)
      : [...seeds].sort((a, b) => {
          const byCount = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0);
          if (byCount !== 0) return byCount;
          if (dimension === 'project') return a.order - b.order;
          return compareDefault(a.name, b.name);
        });
  return sorted.map((seed, index) => ({
    id: seed.id,
    name: seed.name,
    colorIndex: index % TRACK_PALETTE_SIZE,
    band: seed.band,
    startDate: seed.startDate,
    endDate: seed.endDate,
    count: counts.get(seed.id) ?? 0,
    dimension,
  }));
}

/** 默认选中前 max 条轨道；保留已有选择里仍然有效的项并截断到 max。 */
export function resolveTrackSelection(
  allTracks: readonly TimelineTrack[],
  current: readonly string[] | undefined,
  maxTracks: number,
): string[] {
  const max = Math.max(1, maxTracks);
  const allIds = new Set(allTracks.map((track) => track.id));
  const existing = (current ?? []).filter((id) => allIds.has(id));
  if (existing.length === 0) return allTracks.slice(0, max).map((track) => track.id);
  return existing.slice(0, max);
}

export function centerXForTrack(trackIndex: number): number {
  return TRACK_PADDING + TRACK_STEP / 2 + trackIndex * TRACK_STEP;
}

export function tracksWidthFor(trackCount: number): number {
  return Math.max(1, trackCount) * TRACK_STEP + TRACK_PADDING * 2;
}

export function maxTracksForWidth(width: number): number {
  return width < 720 ? 4 : 8;
}

export function isSingleColumnWidth(width: number): boolean {
  return width < 560;
}

/** 某条在可见轨道集合里命中的轨道索引（升序；多标签可多个）。 */
export function trackIndicesForItem(
  item: TimelineItem,
  dimension: TimelineDimension,
  tracks: readonly TimelineTrack[],
  projects: readonly Project[] = [],
): number[] {
  const lookup = buildProjectLookup(projects);
  const ids = new Set(itemTrackIdsWithLookup(item, dimension, lookup));
  const indices: number[] = [];
  tracks.forEach((track, index) => {
    if (ids.has(track.id)) indices.push(index);
  });
  return indices;
}

const KIND_ORDER: Readonly<Record<TimelineKind, number>> = {
  done: 0,
  planned: 1,
  milestone: 2,
  note: 3,
};

export function timelineGroupKey(date: string, trackId: string): string {
  return `${date}|${trackId}`;
}

function daysBetween(later: string, earlier: string): number {
  const a = parseDate(later);
  const b = parseDate(earlier);
  if (!a || !b) return 0;
  const timeA = Date.UTC(a.year, a.month - 1, a.day);
  const timeB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((timeA - timeB) / 86_400_000);
}

/** 周序号（周一为一周开始；1 月 1 日所在周为第 1 周）。 */
export function timelineWeekNumber(date: string): number {
  const parts = parseDate(date);
  if (!parts) return 1;
  const current = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const day = (current.getUTCDay() + 6) % 7;
  current.setUTCDate(current.getUTCDate() - day);
  const jan1 = new Date(Date.UTC(current.getUTCFullYear(), 0, 1));
  return 1 + Math.floor((current.getTime() - jan1.getTime()) / 604_800_000);
}

export function formatMonthDay(date: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  return `${String(parts.month).padStart(2, '0')}/${String(parts.day).padStart(2, '0')}`;
}

export function timelineWeekdayLabel(date: string): string {
  return t(
    (
      [
        'date.weekday.sun',
        'date.weekday.mon',
        'date.weekday.tue',
        'date.weekday.wed',
        'date.weekday.thu',
        'date.weekday.fri',
        'date.weekday.sat',
      ] as const
    )[weekdayOf(date)],
  );
}

/**
 * 日期分桶与同日同轨折叠。
 *
 * 只输出有事件的日期（最新在上），空日不占高度；每行带与上一行的日期间隔、
 * 月 / 周刻度标记。同一天、同一主轨道超过 2 条时折叠为前 2 条 + 一个 +N 槽，
 * 展开状态由 `expanded` 里的 `date|trackId` 键控制。
 */
export function buildTimelineRows(
  items: readonly TimelineItem[],
  options: BuildRowsOptions,
): TimelineRow[] {
  const { dimension, projects = [], tracks, expanded, singleColumn = false } = options;
  const lookup = buildProjectLookup(projects);
  const trackOrder = new Map<string, number>();
  tracks.forEach((track, index) => trackOrder.set(track.id, index));

  const byDate = new Map<string, TimelineEvent[]>();
  for (const item of items) {
    const ids = itemTrackIdsWithLookup(item, dimension, lookup)
      .filter((id) => trackOrder.has(id))
      .sort((a, b) => (trackOrder.get(a) ?? 0) - (trackOrder.get(b) ?? 0));
    if (ids.length === 0) continue;
    const trackIndices = ids.map((id) => trackOrder.get(id) ?? 0);
    const event: TimelineEvent = {
      item,
      trackIds: ids,
      trackIndices,
      primaryTrackId: ids[0],
    };
    const list = byDate.get(item.date);
    if (list) list.push(event);
    else byDate.set(item.date, [event]);
  }

  const dates = [...byDate.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const rows: TimelineRow[] = [];

  dates.forEach((date, dateIndex) => {
    const keyedEvents = (byDate.get(date) ?? []).map((event) => ({
      event,
      trackIdx: event.trackIndices[0] ?? (trackOrder.get(event.primaryTrackId) ?? 0),
      kindOrder: KIND_ORDER[event.item.kind],
    }));
    keyedEvents.sort((a, b) => {
      const byTrack = a.trackIdx - b.trackIdx;
      if (byTrack !== 0) return byTrack;
      const byKind = a.kindOrder - b.kindOrder;
      if (byKind !== 0) return byKind;
      return compareDefault(a.event.item.title, b.event.item.title);
    });
    const events = keyedEvents.map((e) => e.event);

    const groups: Array<{ trackId: string; list: TimelineEvent[] }> = [];
    for (const event of events) {
      const last = groups.length > 0 ? groups[groups.length - 1] : undefined;
      if (!last || last.trackId !== event.primaryTrackId) {
        groups.push({ trackId: event.primaryTrackId, list: [event] });
      } else {
        last.list.push(event);
      }
    }

    const slots: TimelineSlot[] = [];
    for (const group of groups) {
      const key = timelineGroupKey(date, group.trackId);
      const isExpanded = Boolean(expanded?.has(key));
      const folded = group.list.length > FOLD_THRESHOLD;
      const shown = folded && !isExpanded ? group.list.slice(0, FOLD_THRESHOLD) : group.list;
      for (const event of shown) {
        slots.push({ kind: 'event', event, column: 0, rowIndex: 0, y: 0, cy: 0 });
      }
      if (folded) {
        slots.push({
          kind: 'more',
          groupKey: key,
          hiddenCount: isExpanded ? 0 : group.list.length - FOLD_THRESHOLD,
          expanded: isExpanded,
          trackId: group.trackId,
          column: 0,
          rowIndex: 0,
          y: 0,
          cy: 0,
        });
      }
    }

    const multi = slots.length > 1;
    const startColumn = singleColumn ? 0 : multi ? (dateIndex % 2) : dateIndex % 3 === 1 ? 1 : 0;
    const columnCounts: [number, number] = [0, 0];
    slots.forEach((slot, index) => {
      const column: 0 | 1 =
        singleColumn || (startColumn + index) % 2 === 0 ? 0 : 1;
      const rowIndex = columnCounts[column];
      columnCounts[column] += 1;
      slot.column = column;
      slot.rowIndex = rowIndex;
      slot.y = ROW_PADDING + rowIndex * SLOT_HEIGHT;
      slot.cy = slot.y + PILL_HEIGHT / 2;
    });
    const maxRows = Math.max(columnCounts[0], columnCounts[1], 1);
    const height = ROW_PADDING * 2 + (maxRows - 1) * SLOT_HEIGHT + PILL_HEIGHT;

    const previousDate = dateIndex > 0 ? dates[dateIndex - 1] : null;
    const nextDate = dateIndex < dates.length - 1 ? dates[dateIndex + 1] : null;
    const prev = previousDate ?? rows[rows.length - 1]?.date ?? null;
    const week = timelineWeekNumber(date);
    const prevWeek = prev ? timelineWeekNumber(prev) : null;
    rows.push({
      date,
      monthKey: date.slice(0, 7),
      showMonth: !prev || prev.slice(0, 7) !== date.slice(0, 7),
      week,
      showWeekTick: !prev || prevWeek !== week,
      gapDays: prev ? daysBetween(prev, date) : 0,
      slots,
      height,
      count: events.length,
      previousDate,
      nextDate,
    });
  });

  return rows;
}

/** 把「今天」分隔行插到未来与过去之间；返回插入位置（0..rows.length）。 */
export function todayInsertIndex(rows: readonly TimelineRow[], today: string): number {
  const index = rows.findIndex((row) => row.date <= today);
  return index === -1 ? rows.length : index;
}

/**
 * 日期范围过滤与「加载更早」分页。
 *
 * 近 30 / 90 天保留 [today - N 天, ∞)（未来计划项始终显示）；更早的进入
 * olderPool，按日期从新到旧每批 PAGE_SIZE 条增量显示。范围「全部」时全部可见。
 */
export function selectRangeItems(
  items: readonly TimelineItem[],
  today: string,
  range: TimelineRange,
  olderBatches = 0,
  pageSize = PAGE_SIZE,
): RangeSelection {
  if (range === 'all') {
    return {
      visible: [...items],
      olderPool: [],
      revealedOlder: 0,
      olderRemaining: 0,
    };
  }
  const cutoff = addDays(today, -Number.parseInt(range, 10));
  const olderPool = items
    .filter((item) => item.date < cutoff)
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const revealCount = Math.min(Math.max(0, olderBatches) * pageSize, olderPool.length);
  const revealedIds = new Set(olderPool.slice(0, revealCount).map((item) => item.id));
  const visible = items.filter((item) => {
    if (item.date > today) return true;
    if (item.date >= cutoff) return true;
    return revealedIds.has(item.id);
  });
  return {
    visible,
    olderPool,
    revealedOlder: revealCount,
    olderRemaining: olderPool.length - revealCount,
  };
}

/** 近 N 天节奏统计：每天按主轨道色堆叠，用于底部可折叠柱状条。 */
export function buildTempoStats(
  items: readonly TimelineItem[],
  today: string,
  dimension: TimelineDimension,
  tracks: readonly TimelineTrack[],
  projects: readonly Project[] = [],
  days = TEMPO_DAYS,
): TempoDay[] {
  const lookup = buildProjectLookup(projects);
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const trackOrder = new Map(tracks.map((track, index) => [track.id, index]));
  const start = addDays(today, -(days - 1));
  const byDate = new Map<string, Map<string, TempoSegment>>();

  for (const item of items) {
    if (item.date < start || item.date > today) continue;
    const ids = itemTrackIdsWithLookup(item, dimension, lookup)
      .filter((id) => trackById.has(id))
      .sort((a, b) => (trackOrder.get(a) ?? 0) - (trackOrder.get(b) ?? 0));
    const primary = ids[0] ?? itemTrackIdsWithLookup(item, dimension, lookup)[0];
    if (!primary) continue;
    const track = trackById.get(primary);
    const colorIndex = track ? track.colorIndex : TRACK_PALETTE_SIZE - 1;
    let segments = byDate.get(item.date);
    if (!segments) {
      segments = new Map<string, TempoSegment>();
      byDate.set(item.date, segments);
    }
    const existing = segments.get(primary);
    if (existing) existing.count += 1;
    else segments.set(primary, { trackId: primary, colorIndex, count: 1 });
  }

  const result: TempoDay[] = [];
  for (let index = 0; index < days; index += 1) {
    const date = addDays(start, index);
    const map = byDate.get(date);
    const segments: TempoSegment[] = [];
    let total = 0;
    if (map) {
      for (const track of tracks) {
        const segment = map.get(track.id);
        if (!segment) continue;
        segments.push(segment);
        total += segment.count;
      }
      for (const [trackId, segment] of map) {
        if (trackById.has(trackId)) continue;
        segments.push(segment);
        total += segment.count;
      }
    }
    result.push({ date, total, segments, isToday: date === today });
  }
  return result;
}

/** 节奏条底部 5 个日期刻度：起点、+15、+30、+45、今天。 */
export function tempoAxisDates(today: string, days = TEMPO_DAYS): string[] {
  const start = addDays(today, -(days - 1));
  const step = Math.round((days - 1) / 4);
  return [start, addDays(start, step), addDays(start, step * 2), addDays(start, step * 3), today];
}
