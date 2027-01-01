/**
 * 任务表视图（0.8.0）列定义、常量与单元格纯辅助（从 `table.ts` 抽离）。
 */
import type { MessageKey } from '../../i18n';
import type { SubtaskProgress, TableSort } from '../../model/table';
import type { Task } from '../../model/types';
import type { currentTaskColorSkin } from '../../ui/taskAppearance';

export const TABLE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M9 14h12"/></svg>';

export const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';

export const TASK_PLACEHOLDER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="3"/></svg>';

export type ColumnKey =
  | 'id'
  | 'done'
  | 'task'
  | 'type'
  | 'quad'
  | 'status'
  | 'project'
  | 'sub'
  | 'est'
  | 'sched'
  | 'due'
  | 'note'
  | 'desc'
  | 'doneAt';

export interface TableColumnDef {
  key: ColumnKey;
  labelKey: MessageKey;
  width: number;
  right: boolean;
  defaultVisible: boolean;
  sortKey: TableSort;
  sticky?: 1 | 2 | 3;
}

/** 14 列固定顺序：左侧 3 列冻结，右侧 11 列可显隐；默认显示 12/14。 */
export const TABLE_COLUMNS: readonly TableColumnDef[] = [
  { key: 'id', labelKey: 'table.col.id', width: 82, right: false, defaultVisible: true, sortKey: 'id', sticky: 1 },
  { key: 'done', labelKey: 'table.col.done', width: 46, right: false, defaultVisible: true, sortKey: 'done', sticky: 2 },
  { key: 'task', labelKey: 'table.col.task', width: 280, right: false, defaultVisible: true, sortKey: 'title', sticky: 3 },
  { key: 'type', labelKey: 'table.col.type', width: 84, right: true, defaultVisible: true, sortKey: 'type' },
  { key: 'quad', labelKey: 'table.col.quad', width: 124, right: true, defaultVisible: true, sortKey: 'quadrant' },
  { key: 'status', labelKey: 'table.col.status', width: 92, right: true, defaultVisible: true, sortKey: 'status' },
  { key: 'project', labelKey: 'table.col.project', width: 116, right: true, defaultVisible: true, sortKey: 'project' },
  { key: 'sub', labelKey: 'table.col.sub', width: 92, right: true, defaultVisible: true, sortKey: 'sub' },
  { key: 'est', labelKey: 'table.col.est', width: 88, right: true, defaultVisible: true, sortKey: 'est' },
  { key: 'sched', labelKey: 'table.col.sched', width: 96, right: true, defaultVisible: true, sortKey: 'sched' },
  { key: 'due', labelKey: 'table.col.due', width: 114, right: true, defaultVisible: true, sortKey: 'due' },
  { key: 'note', labelKey: 'table.col.note', width: 170, right: true, defaultVisible: true, sortKey: 'note' },
  { key: 'desc', labelKey: 'table.col.desc', width: 190, right: true, defaultVisible: false, sortKey: 'desc' },
  { key: 'doneAt', labelKey: 'table.col.doneAt', width: 96, right: true, defaultVisible: false, sortKey: 'doneAt' },
] as const;

export const COLUMN_BY_KEY = new Map<ColumnKey, TableColumnDef>(
  TABLE_COLUMNS.map((column) => [column.key, column]),
);
export const RIGHT_COLUMNS = TABLE_COLUMNS.filter((column) => column.right);
export const POPOVER_COLUMNS: ReadonlySet<ColumnKey> = new Set([
  'type',
  'quad',
  'status',
  'project',
  'sched',
  'due',
]);
export const DEFAULT_VISIBLE_COLUMNS: readonly ColumnKey[] = TABLE_COLUMNS.filter(
  (column) => column.defaultVisible,
).map((column) => column.key);

export interface RowRenderEnv {
  today: string;
  names: ReadonlyMap<string, string>;
  colorSkin: ReturnType<typeof currentTaskColorSkin>;
  subtaskProgress: ReadonlyMap<string, SubtaskProgress>;
  selected: boolean;
  rowNumber?: number;
}

export function projectColorVar(name: string): string {
  const palette = [
    'var(--tend-accent)',
    'var(--tend-olive)',
    'var(--tend-amber)',
    'var(--tend-ink-3)',
  ];
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return palette[hash % palette.length] ?? palette[0];
}

/** 列内编辑器提交的补丁：允许 null 清除 token。 */
export type TaskCellPatch = Partial<{ [K in keyof Task]: Task[K] | null }>;

/** 首屏行数上限与滚动/按钮追加批次大小（0.8.0 任务表提速）。 */
export const INITIAL_TABLE_ROWS = 150;
export const TABLE_ROW_BATCH = 150;
/** 首屏同步渲染的立即切片：超过该行数时其余行走可取消的 setTimeout(0)。 */
export const TABLE_FIRST_SCREEN_ROWS = 30;
export const TABLE_SEARCH_DEBOUNCE_MS = 160;
