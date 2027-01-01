// @vitest-environment jsdom
/**
 * 0.8.0 回归：视图 refresh() 在快照版本与视图状态不变时跳过重复全量重建；
 * 数据 / 筛选 / 日期 / 便签变化时必须重新渲染。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Note, Project, Task } from '../src/model/types';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';

const TODAY = '2026-12-15';

function makeTask(partial: Partial<Task>): Task {
  return {
    id: 'task-a',
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] 任务 A #Q1',
    line: 0,
    title: '任务 A',
    status: 'open',
    quadrant: 'Q1',
    tags: [],
    ...partial,
  };
}

function makeNote(content: string): Note {
  return {
    id: 'Tend/便签/n1.md',
    filePath: 'Tend/便签/n1.md',
    content,
    date: TODAY,
    startTime: '09:00',
    durationMinutes: 30,
  };
}

interface FakeRepositoryBundle {
  repo: TendRepository;
  state: { tasks: Task[]; notes: Note[]; projects: Project[] };
  version: number | undefined;
  bump(): void;
  emit(): void;
}

function createFakeRepository(initial?: {
  tasks?: Task[];
  notes?: Note[];
  projects?: Project[];
  withVersion?: boolean;
}): FakeRepositoryBundle {
  const state = {
    tasks: initial?.tasks ?? [],
    notes: initial?.notes ?? [],
    projects: initial?.projects ?? [],
  };
  let version: number | undefined = initial?.withVersion === false ? undefined : 1;
  const listeners = new Set<(change?: { source?: 'user' | 'background' }) => void>();
  const repo = {
    get snapshotVersion(): number | undefined {
      return version;
    },
    peekTasks: () => state.tasks.map((item) => ({ ...item })),
    peekProjects: () => state.projects.map((item) => ({ ...item })),
    peekNotes: () => state.notes.map((item) => ({ ...item })),
    peekGoals: () => [],
    peekRecurrenceRules: () => [],
    listTasks: async () => state.tasks.map((item) => ({ ...item })),
    listProjects: async () => state.projects.map((item) => ({ ...item })),
    listNotes: async () => state.notes.map((item) => ({ ...item })),
    listGoals: async () => [],
    listRecurrenceRules: async () => [],
    getInboxPath: () => 'Tend/收件箱.md',
    getRootFolder: () => 'Tend',
    onChange(listener: (change?: { source?: 'user' | 'background' }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as TendRepository;
  return {
    repo,
    state,
    get version(): number | undefined {
      return version;
    },
    bump(): void {
      version = (version ?? 0) + 1;
    },
    emit(): void {
      for (const listener of listeners) listener({ source: 'user' });
    },
  };
}

function createHost(repository: TendRepository): TendPluginHost & { settings: TendSettings } {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: '0.8.0',
  };
  return {
    settings,
    repository,
    getVersion: () => '0.8.0',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe() {
      return () => {};
    },
  };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function mountView(
  view: 'todo' | 'home' | 'table' | 'day',
  repository: TendRepository,
  now: () => Date,
): { root: HTMLElement; shell: TendShell } {
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(repository);
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now,
    initialView: view,
    attention: false,
  });
  return { root: shell.root, shell };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('0.8.0 视图 refresh 去重', () => {
  it('待办清单：版本与状态不变时不重建行节点；版本变化后重新渲染', async () => {
    const bundle = createFakeRepository({
      tasks: [makeTask({ scheduledDate: TODAY })],
    });
    const { root } = mountView('todo', bundle.repo, () => new Date(2026, 11, 15, 9, 0, 0));
    await flush();
    const row = root.querySelector<HTMLElement>('.tend-todo-task');
    expect(row).not.toBeNull();

    bundle.emit();
    await flush();
    expect(root.querySelector('.tend-todo-task')).toBe(row);

    bundle.state.tasks = [makeTask({ scheduledDate: TODAY, title: '任务 B' })];
    bundle.bump();
    bundle.emit();
    await flush();
    const next = root.querySelector<HTMLElement>('.tend-todo-task');
    expect(next).not.toBeNull();
    expect(next).not.toBe(row);
    expect(next!.textContent).toContain('任务 B');
  });

  it('没有 snapshotVersion 的测试替身不跳过渲染', async () => {
    const bundle = createFakeRepository({
      tasks: [makeTask({ scheduledDate: TODAY })],
      withVersion: false,
    });
    const { root } = mountView('todo', bundle.repo, () => new Date(2026, 11, 15, 9, 0, 0));
    await flush();
    const row = root.querySelector<HTMLElement>('.tend-todo-task');
    expect(row).not.toBeNull();
    bundle.emit();
    await flush();
    expect(root.querySelector('.tend-todo-task')).not.toBe(row);
  });

  it('首页：同版本同内容不重建；便签内容变化（版本不变）时重新渲染', async () => {
    const bundle = createFakeRepository({ notes: [makeNote('旧内容')] });
    const { root } = mountView('home', bundle.repo, () => new Date(2026, 11, 15, 9, 30, 0));
    await flush();
    const card = root.querySelector<HTMLElement>('.tend-sticky[data-tend-note="Tend/便签/n1.md"]');
    expect(card).not.toBeNull();
    expect(card!.querySelector('.tend-sticky-title')?.textContent).toContain('旧内容');

    bundle.emit();
    await flush();
    expect(root.querySelector('.tend-sticky[data-tend-note="Tend/便签/n1.md"]')).toBe(card);

    bundle.state.notes = [makeNote('新内容')];
    bundle.emit();
    await flush();
    const updated = root.querySelector<HTMLElement>('.tend-sticky[data-tend-note="Tend/便签/n1.md"]');
    expect(updated).not.toBeNull();
    expect(updated).not.toBe(card);
    expect(updated!.querySelector('.tend-sticky-title')?.textContent).toContain('新内容');
  });

  it('任务表：筛选变化会重渲染；之后同状态刷新可稳定跳过', async () => {
    const bundle = createFakeRepository({
      tasks: [
        makeTask({ id: 'open-1', title: '未完成', scheduledDate: TODAY }),
        makeTask({ id: 'done-1', title: '已完成', status: 'done', completedAt: TODAY }),
      ],
    });
    const { root } = mountView('table', bundle.repo, () => new Date(2026, 11, 15, 9, 0, 0));
    await flush();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(2);

    const filterChip = root.querySelector<HTMLButtonElement>('[data-tend-table-chip="done"]')!;
    filterChip.click();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(1);
    expect(root.querySelector('tr.ot-row')?.getAttribute('data-tend-task')).toBe('done-1');

    bundle.emit();
    await flush();
    const row = root.querySelector<HTMLElement>('tr.ot-row');
    expect(row).not.toBeNull();
    bundle.emit();
    await flush();
    expect(root.querySelector('tr.ot-row')).toBe(row);
  });

  it('日待办：日期切换后旧日期的行被清掉，后续刷新不会跳过', async () => {
    let now = new Date(2026, 11, 15, 9, 0, 0);
    const bundle = createFakeRepository({
      tasks: [makeTask({ scheduledDate: TODAY })],
    });
    const { root } = mountView('day', bundle.repo, () => now);
    await flush();
    expect(root.querySelector('.tend-day-task')).not.toBeNull();

    now = new Date(2026, 11, 16, 9, 0, 0);
    root.dispatchEvent(new CustomEvent('tend:day-today', { bubbles: true }));
    bundle.emit();
    await flush();
    expect(root.querySelector('.tend-day-task')).toBeNull();
  });
});
