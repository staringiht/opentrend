// @vitest-environment jsdom
/**
 * 脉络 / Timeline 视图（0.7.5）交互测试：
 * - 同步快照首帧零等待（不依赖异步 list 完成）与冷启动加载态；
 * - 4 维度 / 4 类内容筛选、单轨聚焦、+N 折叠展开；
 * - 点击任务胶囊打开真实任务编辑器，点击便签 / 目标里程碑调用 openFile；
 * - 窄屏降级 4 轨与「更多轨道」选择；底部节奏条默认折叠与展开跳转。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Goal, Note, Project, RepositoryChange, Task } from '../src/model/types';

const NOW = new Date(2026, 11, 22, 9, 30, 0);
const TODAY = '2026-12-22';
const VERSION = '0.7.5';

function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${overrides.title}`,
    line: 0,
    status: 'open',
    tags: [],
    ...overrides,
  };
}

function makeProject(name: string): Project {
  return {
    id: `Tend/项目/${name}.md`,
    filePath: `Tend/项目/${name}.md`,
    name,
    slug: name,
    status: 'active',
    startDate: '2026-11-01',
    endDate: '2027-01-31',
  };
}

interface TimelineData {
  tasks: Task[];
  projects: Project[];
  goals: Goal[];
  notes: Note[];
}

function sampleData(): TimelineData {
  const projects = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(makeProject);
  const tasks: Task[] = [
    makeTask({
      id: 'alpha01',
      title: '同日01',
      scheduledDate: TODAY,
      projectId: 'Alpha',
      quadrant: 'Q1',
      taskType: 'work',
      tags: [],
    }),
    makeTask({
      id: 'alpha02',
      title: '同日02',
      scheduledDate: TODAY,
      projectId: 'Alpha',
      quadrant: 'Q1',
      taskType: 'work',
      tags: [],
    }),
    makeTask({
      id: 'alpha03',
      title: '同日03',
      scheduledDate: TODAY,
      projectId: 'Alpha',
      quadrant: 'Q1',
      taskType: 'work',
      tags: [],
    }),
    makeTask({
      id: 'alpha04',
      title: '同日04',
      scheduledDate: TODAY,
      projectId: 'Alpha',
      quadrant: 'Q4',
      taskType: 'life',
      tags: ['复盘', '深度'],
    }),
    makeTask({
      id: 'done1',
      title: '已完成任务',
      status: 'done',
      completedAt: TODAY,
      projectId: 'Beta',
      quadrant: 'Q2',
      taskType: 'work',
      tags: ['复盘'],
    }),
    makeTask({
      id: 'ms1',
      title: '任务里程碑',
      dueDate: TODAY,
      projectId: 'Beta',
      quadrant: 'Q3',
      taskType: 'work',
      tags: ['里程碑'],
    }),
    makeTask({
      id: 'gamma1',
      title: '计划中任务',
      scheduledDate: '2026-12-20',
      projectId: 'Gamma',
      quadrant: 'Q2',
      taskType: 'life',
    }),
    makeTask({
      id: 'delta1',
      title: '三角洲任务',
      scheduledDate: '2026-12-18',
      projectId: 'Delta',
      quadrant: 'Q2',
      taskType: 'life',
    }),
    makeTask({
      id: 'epsilon1',
      title: 'Epsilon 任务',
      scheduledDate: '2026-12-17',
      projectId: 'Epsilon',
      quadrant: 'Q2',
      taskType: 'life',
    }),
    makeTask({
      id: 'zeta1',
      title: 'Zeta 任务',
      scheduledDate: '2026-12-16',
      projectId: 'Zeta',
      quadrant: 'Q2',
      taskType: 'life',
    }),
  ];
  const goals: Goal[] = [
    {
      id: 'Tend/目标/发布.md',
      title: '发布里程碑',
      level: 'milestone',
      progress: 0,
      status: 'open',
      targetDate: '2026-12-21',
      projectId: 'Alpha',
    },
    {
      id: 'Tend/目标/年度.md',
      title: '年度目标',
      level: 'year',
      progress: 0,
      status: 'open',
      targetDate: '2027-01-01',
    },
  ];
  const notes: Note[] = [
    {
      id: 'n1',
      filePath: 'Tend/便签/2026-12-22-0900.md',
      content: '今日便签',
      date: TODAY,
      startTime: '09:00',
      durationMinutes: 30,
    },
  ];
  return { tasks, projects, goals, notes };
}

interface Deferred {
  promise: Promise<unknown>;
  resolve(value: unknown): void;
}

function deferred(): Deferred {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  void promise.catch(() => undefined);
  return { promise, resolve };
}

interface FakeRepoOptions {
  snapshots?: boolean;
  snapshotProjects?: boolean;
  deferredLists?: boolean;
}

function createFakeRepo(data: TimelineData, options: FakeRepoOptions = {}) {
  const snapshots = options.snapshots !== false;
  const listeners = new Set<(change: RepositoryChange) => void>();
  const deferredLists = options.deferredLists
    ? {
        tasks: deferred(),
        projects: deferred(),
        goals: deferred(),
        notes: deferred(),
      }
    : null;
  let current: TimelineData = {
    tasks: [...data.tasks],
    projects: [...data.projects],
    goals: [...data.goals],
    notes: [...data.notes],
  };
  const listTasks = vi.fn(() =>
    deferredLists ? (deferredLists.tasks.promise as Promise<Task[]>) : Promise.resolve(current.tasks),
  );
  const listProjects = vi.fn(() =>
    deferredLists
      ? (deferredLists.projects.promise as Promise<Project[]>)
      : Promise.resolve(current.projects),
  );
  const listGoals = vi.fn(() =>
    deferredLists ? (deferredLists.goals.promise as Promise<Goal[]>) : Promise.resolve(current.goals),
  );
  const listNotes = vi.fn(() =>
    deferredLists ? (deferredLists.notes.promise as Promise<Note[]>) : Promise.resolve(current.notes),
  );
  const updateTask = vi.fn(async (id: string, patch: Partial<Task>) => {
    const found = current.tasks.find((task) => task.id === id);
    if (!found) throw new Error('missing task');
    const next = { ...found, ...patch };
    current = { ...current, tasks: current.tasks.map((task) => (task.id === id ? next : task)) };
    return next;
  });
  const repo = {
    peekTasks: () => (snapshots ? current.tasks.map((task) => ({ ...task })) : null),
    peekProjects: () =>
      snapshots && options.snapshotProjects !== false
        ? current.projects.map((project) => ({ ...project }))
        : null,
    peekGoals: () => (snapshots ? current.goals.map((goal) => ({ ...goal })) : null),
    peekNotes: () => (snapshots ? current.notes.map((note) => ({ ...note })) : null),
    listTasks,
    listProjects,
    listGoals,
    listNotes,
    updateTask,
    onChange(listener: (change: RepositoryChange) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as TendRepository;

  return {
    repo,
    listTasks,
    updateTask,
    release(overrides: Partial<TimelineData> = {}) {
      current = { ...current, ...overrides };
      deferredLists?.tasks.resolve(current.tasks);
      deferredLists?.projects.resolve(current.projects);
      deferredLists?.goals.resolve(current.goals);
      deferredLists?.notes.resolve(current.notes);
    },
    emit(change: RepositoryChange = { entity: 'task', type: 'update', id: 'alpha01' }) {
      listeners.forEach((listener) => listener(change));
    },
  };
}

function createHost(repo: TendRepository, openCalls: string[]): TendPluginHost & {
  settings: TendSettings;
} {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: VERSION,
    lastView: 'timeline',
  };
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
    async openFile(path: string) {
      openCalls.push(path);
      return true;
    },
    subscribe() {
      return () => {};
    },
  };
  return host;
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  trigger(): void {
    this.callback([], this);
  }
}

function installFakeResizeObserver(): () => void {
  FakeResizeObserver.instances = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: FakeResizeObserver,
  });
  return () => {
    if (original) Object.defineProperty(globalThis, 'ResizeObserver', original);
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
const openCalls: string[] = [];

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function mountTimeline(
  data: TimelineData,
  options: FakeRepoOptions = {},
): { repo: ReturnType<typeof createFakeRepo>; root: HTMLElement } {
  openCalls.length = 0;
  const repo = createFakeRepo(data, options);
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(repo.repo, openCalls);
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'timeline',
    attention: false,
  });
  return { repo, root: shell.root };
}

function pillByTitle(root: HTMLElement, title: string): HTMLButtonElement | null {
  return (
    [...root.querySelectorAll<HTMLButtonElement>('.tend-tl-pill')].find(
      (pill) => pill.querySelector('.tend-tl-pilltitle')?.textContent === title,
    ) ?? null
  );
}

function trackLabel(root: HTMLElement, name: string): HTMLButtonElement | null {
  return (
    [...root.querySelectorAll<HTMLButtonElement>('.tend-tl-trklabel')].find(
      (label) => label.querySelector('.tend-tl-trkname')?.textContent === name,
    ) ?? null
  );
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('脉络视图：首帧快照与冷启动加载态', () => {
  it('任意 peek 快照可用时挂载即同步画出首帧，不等待异步列表', async () => {
    const data = sampleData();
    const { repo, root } = mountTimeline(data, { deferredLists: true });
    expect(root.querySelector('.tend-tl-pill .tend-tl-pilltitle')?.textContent).toBeTruthy();
    expect(pillByTitle(root, '同日01')).not.toBeNull();
    expect(root.querySelector('.tend-view-loading')).toBeNull();

    repo.release({
      tasks: [makeTask({ id: 'bg', title: '后台刷新任务', scheduledDate: TODAY, projectId: 'Alpha' })],
    });
    await flush();
    expect(pillByTitle(root, '后台刷新任务')).not.toBeNull();
  });

  it('冷启动无快照时显示本地化加载态，首轮数据到达后立即清除', async () => {
    const { repo, root } = mountTimeline(sampleData(), {
      snapshots: false,
      deferredLists: true,
    });
    expect(root.querySelector('.tend-view-loading')).not.toBeNull();
    expect(root.querySelector('.tend-tl-pill')).toBeNull();

    repo.release();
    await flush();
    expect(root.querySelector('.tend-view-loading')).toBeNull();
    expect(pillByTitle(root, '同日01')).not.toBeNull();
  });

  it('冷启动仅有任务快照、项目稍后加载时，按项目默认轨道会自动补齐', async () => {
    const data = sampleData();
    data.projects = [makeProject('Alpha'), makeProject('Beta')];
    const { repo, root } = mountTimeline(data, {
      deferredLists: true,
      snapshotProjects: false,
    });
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(1);
    expect(trackLabel(root, 'Alpha')).toBeNull();

    repo.release();
    await flush();
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(3);
    expect(trackLabel(root, 'Alpha')).not.toBeNull();
    expect(trackLabel(root, 'Beta')).not.toBeNull();
    const trackButton = root.querySelector<HTMLButtonElement>('[data-tl-moretracks]')!;
    expect(trackButton.querySelector('.tend-tl-tb-count')?.textContent).toBe('3');
  });

  it('手动取消某轨后，后续 refresh/onChange 保留自定义选择，不自动加回', async () => {
    const data = sampleData();
    const { repo, root } = mountTimeline(data);
    await flush();
    expect(trackLabel(root, 'Alpha')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tl-moretracks]')!.click();
    const pop = root.querySelector<HTMLElement>('.tend-tl-trackpop')!;
    const alphaOption = [...pop.querySelectorAll<HTMLButtonElement>('[data-tl-opt]')].find(
      (option) => option.querySelector('.tend-tl-optname')?.textContent === 'Alpha',
    )!;
    expect(alphaOption.classList.contains('is-on')).toBe(true);
    alphaOption.click();
    expect(trackLabel(root, 'Alpha')).toBeNull();
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(6);

    repo.emit();
    await flush();
    expect(trackLabel(root, 'Alpha')).toBeNull();
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(6);

    repo.release({
      projects: [...data.projects, makeProject('New')],
      tasks: data.tasks,
    });
    repo.emit();
    await flush();
    expect(trackLabel(root, 'Alpha')).toBeNull();
    expect(trackLabel(root, 'New')).toBeNull();
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(6);
  });

  it('默认选择随窗口宽度 8/4 轨上限重算', async () => {
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    try {
      const { root } = mountTimeline(sampleData());
      await flush();
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(7);

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
      window.dispatchEvent(new Event('resize'));
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(4);

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
      window.dispatchEvent(new Event('resize'));
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(7);
    } finally {
      if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
      else Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    }
  });

  it('宽窗口中窄容器（约 650px）按容器宽度降级 4 轨', async () => {
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
    const restoreObserver = installFakeResizeObserver();
    try {
      const { root } = mountTimeline(sampleData());
      await flush();
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(7);

      const view = root.querySelector<HTMLElement>('.tend-timeline-view')!;
      Object.defineProperty(view, 'clientWidth', { configurable: true, value: 650 });
      expect(FakeResizeObserver.instances).toHaveLength(1);
      FakeResizeObserver.instances[0].trigger();

      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(4);
      const trackButton = root.querySelector<HTMLButtonElement>('[data-tl-moretracks]')!;
      expect(trackButton.querySelector('.tend-tl-tb-count')?.textContent).toBe('4');
      expect(trackButton.querySelector('.tend-tl-tb-max')?.textContent).toBe('4');
    } finally {
      restoreObserver();
      if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
      else Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    }
  });

  it('dispose 断开 ResizeObserver 并停止监听容器尺寸', async () => {
    const restoreObserver = installFakeResizeObserver();
    try {
      const { root } = mountTimeline(sampleData());
      await flush();
      const view = root.querySelector<HTMLElement>('.tend-timeline-view')!;
      expect(FakeResizeObserver.instances).toHaveLength(1);
      const observer = FakeResizeObserver.instances[0];
      expect(observer.observed).toContain(view);
      expect(observer.disconnected).toBe(false);

      shell?.destroy();
      shell = null;
      expect(observer.disconnected).toBe(true);
      expect(() => observer.trigger()).not.toThrow();
    } finally {
      restoreObserver();
    }
  });

  it('repository.onChange 触发实时刷新', async () => {
    const { repo, root } = mountTimeline(sampleData());
    await flush();
    expect(pillByTitle(root, '实时新增任务')).toBeNull();
    repo.release({
      tasks: [
        ...sampleData().tasks,
        makeTask({ id: 'live', title: '实时新增任务', scheduledDate: '2026-12-21', projectId: 'Alpha' }),
      ],
    });
    repo.emit();
    await flush();
    expect(pillByTitle(root, '实时新增任务')).not.toBeNull();
  });
});

describe('脉络视图：维度、筛选与聚焦', () => {
  it('切换四种维度并显示对应轨道；标签维度多标签画出跨轨圆点与 SVG 连线', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();

    const dimProject = root.querySelector<HTMLButtonElement>('[data-tl-dim="project"]')!;
    expect(dimProject.classList.contains('is-active')).toBe(true);
    expect(trackLabel(root, 'Alpha')).not.toBeNull();
    expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(7);

    root.querySelector<HTMLButtonElement>('[data-tl-dim="tag"]')!.click();
    expect(root.querySelector<HTMLButtonElement>('[data-tl-dim="tag"]')!.classList.contains('is-active')).toBe(true);
    expect(trackLabel(root, '#复盘')).not.toBeNull();
    expect(trackLabel(root, '#深度')).not.toBeNull();

    const multiPill = pillByTitle(root, '同日04')!;
    expect(multiPill.querySelectorAll('.tend-tl-pilldot')).toHaveLength(2);
    const row = root.querySelector<HTMLElement>(`.tend-tl-row[data-date="${TODAY}"]`)!;
    expect(row.querySelector('.tend-tl-svg .tend-tl-conn')).not.toBeNull();
    expect(root.querySelectorAll('.tend-tl-pilldot').length).toBeGreaterThanOrEqual(2);

    root.querySelector<HTMLButtonElement>('[data-tl-dim="type"]')!.click();
    expect(trackLabel(root, 'work')).not.toBeNull();
    expect(trackLabel(root, '未分类')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tl-dim="quadrant"]')!.click();
    expect(trackLabel(root, 'Q1 · 重要 · 紧急')).not.toBeNull();
    expect(root.querySelectorAll('.tend-tl-trklabel').length).toBeGreaterThanOrEqual(4);
  });

  it('4 类内容筛选可独立开关，至少保留一种', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();

    const noteChip = root.querySelector<HTMLButtonElement>('[data-tl-type="note"]')!;
    expect(noteChip.classList.contains('is-on')).toBe(true);
    expect(pillByTitle(root, '今日便签')).not.toBeNull();
    noteChip.click();
    expect(root.querySelector<HTMLButtonElement>('[data-tl-type="note"]')!.classList.contains('is-on')).toBe(false);
    expect(pillByTitle(root, '今日便签')).toBeNull();
    expect(pillByTitle(root, '同日01')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tl-type="done"]')!.click();
    expect(pillByTitle(root, '已完成任务')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-tl-type="milestone"]')!.click();
    expect(pillByTitle(root, '任务里程碑')).toBeNull();

    // 只剩 planned 时再点一次不应全部关掉
    root.querySelector<HTMLButtonElement>('[data-tl-type="planned"]')!.click();
    expect(root.querySelector<HTMLButtonElement>('[data-tl-type="planned"]')!.classList.contains('is-on')).toBe(true);

    root.querySelector<HTMLButtonElement>('[data-tl-type="note"]')!.click();
    expect(pillByTitle(root, '今日便签')).not.toBeNull();
  });

  it('点击轨道名切换单轨聚焦，再次点击取消', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();
    const alpha = trackLabel(root, 'Alpha')!;
    alpha.click();
    const focused = trackLabel(root, 'Alpha')!;
    expect(focused.classList.contains('is-focus')).toBe(true);
    expect(trackLabel(root, 'Beta')!.classList.contains('is-dim')).toBe(true);
    expect(pillByTitle(root, '同日01')!.classList.contains('is-dim')).toBe(false);
    expect(pillByTitle(root, '已完成任务')!.classList.contains('is-dim')).toBe(true);

    trackLabel(root, 'Alpha')!.click();
    expect(trackLabel(root, 'Alpha')!.classList.contains('is-focus')).toBe(false);
    expect(pillByTitle(root, '已完成任务')!.classList.contains('is-dim')).toBe(false);
  });

  it('同日同轨超过 2 条折成 +N 徽章，点击展开 / 收起', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();
    expect(pillByTitle(root, '同日01')).not.toBeNull();
    expect(pillByTitle(root, '同日02')).not.toBeNull();
    expect(pillByTitle(root, '同日03')).toBeNull();
    expect(pillByTitle(root, '同日04')).toBeNull();

    const more = root.querySelector<HTMLButtonElement>('.tend-tl-morebtn')!;
    expect(more.textContent).toBe('+2');
    more.click();
    expect(pillByTitle(root, '同日03')).not.toBeNull();
    expect(pillByTitle(root, '同日04')).not.toBeNull();
    expect(root.querySelector<HTMLButtonElement>('.tend-tl-morebtn')!.textContent).toBe('收起');

    root.querySelector<HTMLButtonElement>('.tend-tl-morebtn')!.click();
    expect(pillByTitle(root, '同日03')).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('.tend-tl-morebtn')!.textContent).toBe('+2');
  });
});

describe('脉络视图：真实交互', () => {
  it('点击任务胶囊与里程碑任务胶囊打开真实任务编辑器', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();
    pillByTitle(root, '已完成任务')!.click();
    await flush();
    const editor = root.querySelector<HTMLElement>('.tend-task-editor');
    expect(editor).not.toBeNull();
    const titleInput = editor!.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
    expect(titleInput.value).toBe('已完成任务');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    pillByTitle(root, '任务里程碑')!.click();
    await flush();
    const milestoneEditor = root.querySelector<HTMLElement>('.tend-task-editor');
    expect(milestoneEditor).not.toBeNull();
    expect(
      milestoneEditor!.querySelector<HTMLInputElement>('[data-tend-field="title"]')!.value,
    ).toBe('任务里程碑');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  it('点击便签胶囊与目标里程碑调用宿主 openFile', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();
    const notePill = root.querySelector<HTMLButtonElement>(
      '.tend-tl-pill[data-item-id="note:n1"]',
    )!;
    notePill.click();
    await flush();
    expect(openCalls).toContain('Tend/便签/2026-12-22-0900.md');

    const goalPill = root.querySelector<HTMLButtonElement>(
      '.tend-tl-pill[data-item-id="goal:Tend/目标/发布.md"]',
    )!;
    goalPill.click();
    await flush();
    expect(openCalls).toContain('Tend/目标/发布.md');
  });

  it('范围切换、回到今天与底部加载更早', async () => {
    const data = sampleData();
    for (let day = 1; day <= 14; day += 1) {
      data.tasks.push(
        makeTask({
          id: `old${day}`,
          title: `旧任务${day}`,
          scheduledDate: `2026-10-${String(day).padStart(2, '0')}`,
          projectId: 'Gamma',
          quadrant: 'Q2',
          taskType: 'life',
        }),
      );
    }
    const { root } = mountTimeline(data);
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tl-range="30"]')!.click();
    expect(pillByTitle(root, '旧任务1')).toBeNull();
    const loadEarlier = root.querySelector<HTMLButtonElement>('[data-tl-load-earlier]')!;
    expect(loadEarlier).not.toBeNull();
    expect(loadEarlier.textContent).toContain('还有 14 条');
    loadEarlier.click();
    expect(pillByTitle(root, '旧任务1')).toBeNull();
    expect(root.querySelector('[data-tl-load-earlier]')!.textContent).toContain('还有 2 条');
    root.querySelector<HTMLButtonElement>('[data-tl-load-earlier]')!.click();
    expect(pillByTitle(root, '旧任务1')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tl-range="all"]')!.click();
    expect(root.querySelector('[data-tl-load-earlier]')).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-tl-today-btn]')!.click();
  });

  it('窄屏（<720px）自动降级最多 4 轨，并可从「更多轨道」面板切换可见轨道', async () => {
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    try {
      const { root } = mountTimeline(sampleData());
      await flush();
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(4);
      const trackButton = root.querySelector<HTMLButtonElement>('[data-tl-moretracks]')!;
      expect(trackButton.querySelector('.tend-tl-tb-count')?.textContent).toBe('4');
      expect(trackButton.querySelector('.tend-tl-tb-max')?.textContent).toBe('4');

      trackButton.click();
      const pop = root.querySelector<HTMLElement>('.tend-tl-trackpop')!;
      expect(pop.hidden).toBe(false);
      const unselected = pop.querySelector<HTMLButtonElement>('[data-tl-opt]:not(.is-on)')!;
      expect(unselected).not.toBeNull();
      unselected.click();
      // 已达 4 轨上限：不增加，仍为 4 轨
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(4);

      const selected = root.querySelector<HTMLButtonElement>('[data-tl-opt].is-on')!;
      const removedId = selected.getAttribute('data-tl-opt');
      const removedName = selected.querySelector('.tend-tl-optname')?.textContent ?? '';
      selected.click();
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(3);
      expect(trackLabel(root, removedName)).toBeNull();

      const options = [...root.querySelectorAll<HTMLButtonElement>('[data-tl-opt]')];
      const replacement = options.find(
        (option) => option.getAttribute('data-tl-opt') !== removedId && !option.classList.contains('is-on'),
      )!;
      replacement.click();
      expect(root.querySelectorAll('.tend-tl-trklabel')).toHaveLength(4);
    } finally {
      if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
      else Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    }
  });
});

describe('脉络视图：底部近 60 天推进节奏', () => {
  it('默认折叠，点击展开后按轨道色堆叠，点击某天跳到对应日期', async () => {
    const { root } = mountTimeline(sampleData());
    await flush();
    const tempo = root.querySelector<HTMLElement>('.tend-tl-tempo')!;
    const toggle = root.querySelector<HTMLButtonElement>('[data-tl-tempo-toggle]')!;
    const body = root.querySelector<HTMLElement>('.tend-tl-tempo-body')!;
    expect(tempo.classList.contains('is-collapsed')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);

    toggle.click();
    expect(tempo.classList.contains('is-collapsed')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);

    const days = root.querySelectorAll<HTMLButtonElement>('.tend-tl-tempo-day');
    expect(days).toHaveLength(60);
    const todayCell = root.querySelector<HTMLButtonElement>(
      `.tend-tl-tempo-day[data-date="${TODAY}"]`,
    )!;
    expect(todayCell.classList.contains('is-today')).toBe(true);
    expect(todayCell.disabled).toBe(false);
    expect(todayCell.querySelectorAll('.tend-tl-tempo-seg').length).toBeGreaterThan(0);

    todayCell.click();
    const row = root.querySelector<HTMLElement>(`.tend-tl-row[data-date="${TODAY}"]`)!;
    expect(row.classList.contains('is-flash')).toBe(true);
  });
});
