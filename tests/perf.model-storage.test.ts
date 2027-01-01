import { describe, expect, it } from 'vitest';
import { isDateString, parseDate } from '../src/storage/date';
import { parseTaskLine } from '../src/storage/taskLine';
import { filterTableTasks, sortTableTasks } from '../src/model/table';
import type { Project, Task } from '../src/model/types';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? 't-1',
    title: overrides.title ?? 'Default task',
    status: overrides.status ?? 'open',
    tags: overrides.tags ?? [],
    ...overrides,
  } as Task;
}

describe('perf.model-storage: parseDate edge cases', () => {
  it('parses valid dates and leap years', () => {
    expect(parseDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseDate('2000-02-29')).toEqual({ year: 2000, month: 2, day: 29 });
    expect(parseDate('2026-01-31')).toEqual({ year: 2026, month: 1, day: 31 });
    expect(isDateString('2024-02-29')).toBe(true);
  });

  it('rejects invalid dates and malformed strings', () => {
    expect(parseDate('2025-02-29')).toBeNull();
    expect(parseDate('2026-02-30')).toBeNull();
    expect(parseDate('2026-13-01')).toBeNull();
    expect(parseDate('2026-00-10')).toBeNull();
    expect(parseDate('2026-2-1')).toBeNull();
    expect(parseDate(' 2026-01-01')).toBeNull();
    expect(parseDate('2026-01-01 ')).toBeNull();
    expect(parseDate('2026/01/01')).toBeNull();
    expect(parseDate('abcd-01-01')).toBeNull();
    expect(isDateString('2026-02-30')).toBe(false);
    expect(isDateString(12345)).toBe(false);
  });

  it('returns consistent frozen results on repeat calls', () => {
    const first = parseDate('2026-05-15');
    const second = parseDate('2026-05-15');
    expect(first).toEqual({ year: 2026, month: 5, day: 15 });
    expect(second).toEqual({ year: 2026, month: 5, day: 15 });
    expect(Object.isFrozen(first)).toBe(true);
  });
});

describe('perf.model-storage: maskNonText via parseTaskLine', () => {
  it('handles plain text, CJK, code spans, wikilinks, markdown links, tags, and unclosed delimiters', () => {
    const plain = parseTaskLine('- [ ] 普通任务 #Q1');
    expect(plain.isTask).toBe(true);
    expect(plain.fields.quadrant).toBe('Q1');
    expect(plain.title).toBe('普通任务');

    const masked = parseTaskLine('- [ ] 看 `#Q1` 和 [[#Q2]] 以及 [#Q3](https://example.com) #Q4 #标签');
    expect(masked.fields.quadrant).toBe('Q4');
    expect(masked.fields.tags).toContain('标签');
    expect(masked.title).toBe('看 `#Q1` 和 [[#Q2]] 以及 [#Q3](https://example.com)');

    const unclosed = parseTaskLine('- [ ] 未闭合 `code 和 [[wikilink #Q1');
    expect(unclosed.isTask).toBe(true);
    expect(unclosed.fields.quadrant).toBe('Q1');
  });
});

describe('perf.model-storage: table sort & filter', () => {
  const projects: Project[] = [
    { id: 'p1', name: 'Alpha Project', slug: 'alpha', status: 'active', filePath: 'projects/alpha.md' },
  ];
  const tasks: Task[] = [
    makeTask({ id: 't1', title: 'Banana', dueDate: '2026-05-10', quadrant: 'Q2', projectId: 'p1' }),
    makeTask({ id: 't2', title: 'Apple', dueDate: '2026-05-05', quadrant: 'Q1', tags: ['urgent'] }),
    makeTask({ id: 't3', title: 'Cherry', quadrant: 'Q1' }),
  ];

  it('sorts deterministically by due, title, and quadrant', () => {
    const byDue = sortTableTasks(tasks, 'due', projects);
    expect(byDue.map((t) => t.id)).toEqual(['t2', 't1', 't3']);

    const byTitle = sortTableTasks(tasks, 'title', projects);
    expect(byTitle.map((t) => t.id)).toEqual(['t2', 't1', 't3']);

    const byQuadrant = sortTableTasks(tasks, 'quadrant', projects);
    expect(byQuadrant.map((t) => t.id)).toEqual(['t2', 't3', 't1']);
  });

  it('filters accurately by query with and without projects', () => {
    expect(filterTableTasks(tasks, { query: 'apple' }).map((t) => t.id)).toEqual(['t2']);
    expect(filterTableTasks(tasks, { query: 'urgent' }).map((t) => t.id)).toEqual(['t2']);
    expect(filterTableTasks(tasks, { query: 'alpha project', projects }).map((t) => t.id)).toEqual(['t1']);
    // Repeat call exercises WeakMap cache
    expect(filterTableTasks(tasks, { query: 'banana' }).map((t) => t.id)).toEqual(['t1']);
  });
});
