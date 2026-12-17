/**
 * 任务 icon 可选集（纯静态定义，解析器与界面共用）。
 *
 * Markdown 写法：`🧩 <id>`（例如 `🧩 flag`）。只接受这里列出的 id，
 * 因此旧任务标题里即使出现 `🧩` 也不会被误吞。
 */
export interface TaskIconDef {
  id: string;
  svg: string;
}

function icon(paths: string): string {
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
  );
}

export const TASK_ICONS: readonly TaskIconDef[] = [
  { id: 'flag', svg: icon('<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>') },
  { id: 'star', svg: icon('<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/>') },
  { id: 'fire', svg: icon('<path d="M12 3.5c1.2 3.2-.8 4.4-1.8 6.1-1 1.6-.6 3.1.4 3.9-.2-1.6.7-2.6 1.8-3.4 2.7 2 4.3 4 4.3 6.5A4.7 4.7 0 0 1 12 21a4.7 4.7 0 0 1-4.7-4.4c0-3.4 2.2-5.5 4.7-13.1z"/>') },
  { id: 'bookmark', svg: icon('<path d="M6.5 3.5h11v17l-5.5-3.7-5.5 3.7z"/>') },
  { id: 'heart', svg: icon('<path d="M12 20.3S4.5 15.7 4.5 10.2A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.8c0 5.5-7.5 10.1-7.5 10.1z"/>') },
  { id: 'bolt', svg: icon('<path d="M13.4 2.8L5.8 13h5.1l-1.1 8.2L18.2 11h-5.1z"/>') },
  { id: 'pin', svg: icon('<path d="M9 3.5h6M10 3.5v6l-3 3v1.5h10V12.5l-3-3v-6M12 14v6.5"/>') },
  { id: 'check', svg: icon('<path d="M5 12.5l4.2 4.2L19 7"/>') },
];

export const TASK_ICON_IDS: readonly string[] = TASK_ICONS.map((item) => item.id);

export function taskIconDef(id: string | undefined): TaskIconDef | undefined {
  if (!id) return undefined;
  return TASK_ICONS.find((item) => item.id === id);
}

export function isTaskIconId(value: unknown): value is string {
  return typeof value === 'string' && TASK_ICONS.some((item) => item.id === value);
}
