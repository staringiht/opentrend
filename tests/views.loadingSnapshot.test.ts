// @vitest-environment jsdom
/**
 * 视图首帧：有同步 peek 快照时立即绘制再后台对账；无快照时显示本地化加载态，
 * 异步刷新完成或失败后移除。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Goal, Note, Project, RecurrenceRule, Task } from '../src/model/types';
import type { ViewId } from '../src/router';
import { t } from '../src/i18n';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const VERSION = '0.7.5';

function makeTask(title: string, extra: Partial<Task> = {}): Task {
  return {
    id: `Tend/收件箱.md#L1`,
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${title} #Q1 📅 2026-12-15 ⏳ 2026-12-15`,
    line: 0,
    title,
    status: 'open',
    quadrant: 'Q1',
    dueDate: '2026-12-15',
    scheduledDate: '2026-12-15',
    tags: [],
    ...extra,
  };
}

function makeNote(content: string): Note {
  return {
    id: 'Tend/便签/2026-12-15-0900.md',
    filePath: 'Tend/便签/2026-12-15-0900.md',
    content,
    date: '2026-12-15',
    startTime: '09:00',
    durationMinutes: 30,
  };
}

function makeProject(): Project {
  return {
    id: 'Tend/项目/发布计划.md',
    filePath: 'Tend/项目/发布计划.md',
    name: '发布计划',
    slug: '发布计划',
    status: 'active',
  };
}


function makeRule(title: string): RecurrenceRule {
  return {
    id: `Tend/循环/${title}.md`,
    taskId: `Tend/循环/${title}.md`,
    title,
    expression: 'every day',
    frequency: 'day',
    interval: 1,
    status: 'active',
    nextRun: '2026-12-15',
    startDate: '2026-12-01',
    completedCount: 0,
  };
}

interface SnapshotData {
  tasks: Task[] | null;
  projects: Project[] | null;
  goals: Goal[] | null;
  notes: Note[] | null;
  rules: RecurrenceRule[] | null;
}

interface DeferredList {
  promise: Promise<unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function deferred(): DeferredList {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // 某些实体列表在单个视图里不会被消费；附一个空 catch 防测试进程报未处理拒绝。
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function createHost(snapshot: SnapshotData) {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: VERSION,
  };
  const lists = {
    tasks: deferred(),
    projects: deferred(),
    goals: deferred(),
    notes: deferred(),
    rules: deferred(),
  };
  let onChange: (() => void) | null = null;
  const repo = {
    peekTasks: () => (snapshot.tasks ? snapshot.tasks.map((task) => ({ ...task })) : null),
    peekProjects: () =>
      snapshot.projects ? snapshot.projects.map((project) => ({ ...project })) : null,
    peekGoals: () => (snapshot.goals ? snapshot.goals.map((goal) => ({ ...goal })) : null),
    peekNotes: () => (snapshot.notes ? snapshot.notes.map((note) => ({ ...note })) : null),
    peekRecurrenceRules: () =>
      snapshot.rules ? snapshot.rules.map((rule) => ({ ...rule })) : null,
    hasTaskSnapshot: () => snapshot.tasks !== null,
    listTasks: () => lists.tasks.promise as Promise<Task[]>,
    listProjects: () => lists.projects.promise as Promise<Project[]>,
    listGoals: () => lists.goals.promise as Promise<Goal[]>,
    listNotes: () => lists.notes.promise as Promise<Note[]>,
    listRecurrenceRules: () => lists.rules.promise as Promise<RecurrenceRule[]>,
    getInboxPath: () => 'Tend/收件箱.md',
    getRootFolder: () => 'Tend',
    onChange(listener: () => void) {
      onChange = listener;
      return () => {
        if (onChange === listener) onChange = null;
      };
    },
  } as unknown as TendRepository;
  const host: TendPluginHost & { settings: TendSettings } = {
    settings,
    repository: repo,
    getVersion: () => VERSION,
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
  return {
    host,
    release(data: {
      tasks?: Task[];
      projects?: Project[];
      goals?: Goal[];
      notes?: Note[];
      rules?: RecurrenceRule[];
    }) {
      lists.tasks.resolve(data.tasks ?? []);
      lists.projects.resolve(data.projects ?? []);
      lists.goals.resolve(data.goals ?? []);
      lists.notes.resolve(data.notes ?? []);
      lists.rules.resolve(data.rules ?? []);
    },
    fail() {
      lists.tasks.reject(new Error('boom'));
      lists.projects.reject(new Error('boom'));
      lists.goals.reject(new Error('boom'));
      lists.notes.reject(new Error('boom'));
      lists.rules.reject(new Error('boom'));
    },
  };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

function mount(initialView: ViewId, snapshot: SnapshotData) {
  container = createDiv();
  document.body.appendChild(container);
  const created = createHost(snapshot);
  shell = mountTendShell({
    container,
    host: created.host,
    doc: document,
    now: () => NOW,
    initialView,
    attention: false,
  });
  return { created, root: shell.root };
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function cleanup(): void {
  if (shell) shell.destroy();
  shell = null;
  if (container) container.remove();
  container = null;
  document.body.innerHTML = '';
}

const EMPTY: SnapshotData = {
  tasks: null,
  projects: null,
  goals: null,
  notes: null,
  rules: null,
};

describe('视图同步快照首帧', () => {
  it('待办清单：挂载即画出 peek 任务，随后用异步结果对账', async () => {
    const { created, root } = mount('todo', {
      tasks: [makeTask('快照任务')],
      projects: [],
      goals: null,
      notes: null,
      rules: null,
    });
    expect(root.textContent).toContain('快照任务');
    expect(root.querySelector('.tend-view-loading')).toBeNull();

    created.release({ tasks: [makeTask('后台任务')], projects: [] });
    await flush();
    expect(root.textContent).toContain('后台任务');
  });

  it('首页：便签与任务都从同步快照立即绘制', async () => {
    const { created, root } = mount('home', {
      tasks: [makeTask('快照任务')],
      projects: null,
      goals: null,
      notes: [makeNote('快照便签')],
      rules: null,
    });
    expect(root.querySelector('.tend-sticky-title')?.textContent).toBe('快照便签');

    created.release({
      tasks: [makeTask('后台任务')],
      projects: [],
      notes: [makeNote('后台便签')],
    });
    await flush();
    expect(root.querySelector('.tend-sticky-title')?.textContent).toBe('后台便签');
  });

  it('Dashboard / 甘特图 / 任务表 / 循环任务：挂载即画出同步快照', async () => {
    const dashboard = mount('dashboard', {
      tasks: [makeTask('快照任务')],
      projects: [makeProject()],
      goals: null,
      notes: [makeNote('快照便签')],
      rules: null,
    });
    expect(dashboard.root.textContent).toContain('快照任务');
    dashboard.created.release({ tasks: [], projects: [], notes: [] });
    await flush();
    expect(dashboard.root.textContent).not.toContain('快照任务');
    cleanup();

    const gantt = mount('gantt', {
      tasks: [makeTask('快照任务')],
      projects: [makeProject()],
      goals: null,
      notes: null,
      rules: null,
    });
    expect(gantt.root.textContent).toContain('快照任务');
    gantt.created.release({ tasks: [makeTask('后台任务')], projects: [makeProject()] });
    await flush();
    expect(gantt.root.textContent).toContain('后台任务');
    cleanup();

    const table = mount('table', {
      tasks: [makeTask('快照任务')],
      projects: [makeProject()],
      goals: null,
      notes: null,
      rules: null,
    });
    expect(table.root.textContent).toContain('快照任务');
    table.created.release({ tasks: [makeTask('后台任务')], projects: [makeProject()] });
    await flush();
    expect(table.root.textContent).toContain('后台任务');
    cleanup();

    const recur = mount('recur', {
      tasks: null,
      projects: null,
      goals: null,
      notes: null,
      rules: [makeRule('快照规则')],
    });
    expect(recur.root.querySelector('.tend-rcard-name')?.textContent).toBe('快照规则');
    recur.created.release({ rules: [makeRule('后台规则')] });
    await flush();
    expect(recur.root.querySelector('.tend-rcard-name')?.textContent).toBe('后台规则');
    cleanup();

    const timeline = mount('timeline', {
      tasks: [makeTask('快照任务')],
      projects: [makeProject()],
      goals: null,
      notes: [makeNote('快照便签')],
      rules: null,
    });
    expect(timeline.root.textContent).toContain('快照任务');
    expect(timeline.root.textContent).toContain('快照便签');
    expect(timeline.root.querySelector('.tend-view-loading')).toBeNull();
    timeline.created.release({
      tasks: [makeTask('后台任务')],
      projects: [makeProject()],
      notes: [makeNote('后台便签')],
    });
    await flush();
    expect(timeline.root.textContent).toContain('后台任务');
    expect(timeline.root.textContent).toContain('后台便签');
  });
});

describe('视图冷启动加载态', () => {
  const ALL_VIEWS: ViewId[] = [
    'home',
    'dashboard',
    'todo',
    'day',
    'week',
    'month',
    'year',
    'table',
    'calendar',
    'timeline',
    'life',
    'project',
    'recur',
    'gantt',
  ];

  it('无同步快照时显示本地化加载态，异步刷新完成后清除', async () => {
    for (const view of ALL_VIEWS) {
      const { created, root } = mount(view, EMPTY);
      const loading = root.querySelector<HTMLElement>('.tend-view-loading');
      expect(loading, view).not.toBeNull();
      expect(loading!.textContent, view).toBe(t('common.loading', undefined, 'zh'));

      created.release({});
      await flush();
      expect(root.querySelector('.tend-view-loading'), view).toBeNull();
      cleanup();
    }
  });

  it('刷新失败时也会清除加载态，不留下永久加载提示', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { created, root } = mount('todo', EMPTY);
    expect(root.querySelector('.tend-view-loading')).not.toBeNull();
    created.fail();
    await flush();
    expect(root.querySelector('.tend-view-loading')).toBeNull();
    cleanup();
    errorSpy.mockRestore();
  });
});
