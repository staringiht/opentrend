/**
 * 跨视图的一次性跳转意图（0.7 Dashboard 双击跳转）。
 *
 * 壳的 `navigate(view)` 只能带视图 id；Dashboard 双击需要带上要定位的任务 /
 * 列表 / 日期 / 项目 / 便签。这里只把意图暂存在内存里，目标视图挂载后取走一次，
 * 不落盘、不写用户设置（尤其不改 `todoList`）。
 */
import type { Quadrant } from './types';
import type { TodoListId } from './smartList';
import type { TableFilter } from './table';

export interface TodoJumpIntent {
  list: TodoListId;
  /** 四象限列表里要滚动到的象限。 */
  quadrant?: Quadrant;
}

export interface TableJumpIntent {
  filter?: TableFilter;
  /** 要定位并短暂标出的任务 id。 */
  taskId?: string;
}

let pendingTodo: TodoJumpIntent | null = null;
let pendingTable: TableJumpIntent | null = null;
let pendingCalendarDate: string | null = null;
let pendingProjectRef: string | null = null;
let pendingHomeNoteId: string | null = null;

export function requestTodoJump(intent: TodoJumpIntent): void {
  pendingTodo = intent;
}

export function takeTodoJump(): TodoJumpIntent | null {
  const intent = pendingTodo;
  pendingTodo = null;
  return intent;
}

export function requestTableJump(intent: TableJumpIntent): void {
  pendingTable = intent;
}

export function takeTableJump(): TableJumpIntent | null {
  const intent = pendingTable;
  pendingTable = null;
  return intent;
}

export function requestCalendarJump(date: string): void {
  pendingCalendarDate = date;
}

export function takeCalendarJump(): string | null {
  const date = pendingCalendarDate;
  pendingCalendarDate = null;
  return date;
}

export function requestProjectJump(projectRef: string): void {
  pendingProjectRef = projectRef;
}

export function takeProjectJump(): string | null {
  const ref = pendingProjectRef;
  pendingProjectRef = null;
  return ref;
}

export function requestHomeNoteJump(noteId: string): void {
  pendingHomeNoteId = noteId;
}

export function takeHomeNoteJump(): string | null {
  const id = pendingHomeNoteId;
  pendingHomeNoteId = null;
  return id;
}

/** 清空所有待消费意图（壳销毁时调用）。 */
export function clearJumpIntents(): void {
  pendingTodo = null;
  pendingTable = null;
  pendingCalendarDate = null;
  pendingProjectRef = null;
  pendingHomeNoteId = null;
}
