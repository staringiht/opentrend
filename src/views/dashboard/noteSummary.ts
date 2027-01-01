/**
 * Dashboard 便签摘要与按需正文水合合并辅助（从 `dashboard.ts` 抽离）。
 */
import type { Note, NoteSummary } from '../../model/types';

export function toNoteSummary(note: Note): NoteSummary {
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

export function materializeNote(
  summary: NoteSummary,
  cacheById: ReadonlyMap<string, Note>,
): Note {
  const cached = cacheById.get(summary.id);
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
