// @vitest-environment jsdom
/**
 * 0.8.0 首次打开提速回归：
 * - B7 Dashboard 冷启动：await 期间全量扫描推进 snapshotVersion，不能被错误签名卡在旧数据；
 * - B8 Home / Dashboard 首次挂载后数据未变不双绘；
 * - Home 大库首屏仅按需水合前 50 条 + 当日时间轴便签；
 * - B6 Dashboard 列表首屏上限与「加载更多」。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Note, Project, Task } from '../src/model/types';

const NOW = () => new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';

function noteFile(date: string, start: string, content: string): string {
  return `---\ntend: note\ndate: ${date}\nstart: ${start}\nduration: 30\ncolor: sand\n---\n\n${content}\n`;
}

function makeTask(partial: Partial<Task>): Task {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] 任务',
    line: 0,
    title: '任务',
    status: 'open',
    tags: [],
    ...partial,
  };
}

function makeNote(content: string, date = TODAY): Note {
  return {
    id: `Tend/便签/${date}-0900.md`,
    filePath: `Tend/便签/${date}-0900.md`,
    content,
    date,
    startTime: '09:00',
    durationMinutes: 30,
  };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function createHost(repository: TendRepository): TendPluginHost & { settings: TendSettings } {
  const settings = {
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

interface FakeBundle {
  repo: TendRepository;
  state: { tasks: Task[]; notes: Note[]; projects: Project[] };
  setVersion(version: number): void;
  emit(): void;
}

function createFakeRepository() {
  const state = {
    tasks: [] as Task[],
    notes: [] as Note[],
    projects: [] as Project[],
  };
  let version = 0;
  const listeners = new Set<(change?: { source?: 'user' | 'background' }) => void>();
  const repo = {
    get snapshotVersion(): number {
      return version;
    },
    getTaskSnapshot: () => ({ version, tasks: state.tasks.map((task) => ({ ...task })) }),
    peekTasks: () => state.tasks.map((task) => ({ ...task })),
    peekNotes: () => state.notes.map((note) => ({ ...note })),
    peekProjects: () => state.projects.map((project) => ({ ...project })),
    peekGoals: () => [],
    peekRecurrenceRules: () => [],
    listTasks: async () => state.tasks.map((task) => ({ ...task })),
    listProjects: async () => state.projects.map((project) => ({ ...project })),
    listNotes: async () => state.notes.map((note) => ({ ...note })),
    listNoteSummaries: async () =>
      state.notes.map((note) => ({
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
      })),
    hydrateNotes: async (ids: string[]) =>
      state.notes.filter((note) => ids.includes(note.id)).map((note) => ({ ...note })),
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
  const bundle: FakeBundle = {
    repo,
    state,
    setVersion(next: number): void {
      version = next;
    },
    emit(): void {
      for (const listener of listeners) listener({ source: 'user' });
    },
  };
  return bundle;
}

class CountingNotePort extends MemoryVaultPort {
  readPaths: string[] = [];

  override async read(path: string): Promise<string> {
    this.readPaths.push(path);
    return super.read(path);
  }

  noteReads(): string[] {
    return this.readPaths.filter((path) => path.startsWith('Tend/便签/'));
  }

  resetNoteReads(): void {
    this.readPaths = [];
  }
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

describe('0.8.0 B7 Dashboard 冷启动签名', () => {
  it('首次刷新拿到早期任务快照，await 期间版本推进后第二次刷新必须追上全量数据', async () => {
    const bundle = createFakeRepository();
    bundle.state.tasks = [
      makeTask({ id: 'early', title: '早期任务', dueDate: TODAY, quadrant: 'Q1' }),
    ];
    bundle.state.notes = [makeNote('冷启动便签')];
    bundle.setVersion(1);

    let summaryCalls = 0;
    let bumped = false;
    const originalSummaries = bundle.repo.listNoteSummaries!.bind(bundle.repo);
    bundle.repo.listNoteSummaries = async () => {
      summaryCalls += 1;
      if (summaryCalls === 2) {
        // 模拟 Dashboard 刷新 await 期间后台全量扫描完成并推进版本号。
        await new Promise<void>((resolve) => {
          setTimeout(() => {
            if (!bumped) {
              bumped = true;
              bundle.state.tasks = [
                makeTask({ id: 'full', title: '全量任务', dueDate: TODAY, quadrant: 'Q1' }),
              ];
              bundle.setVersion(2);
            }
            resolve();
          }, 5);
        });
      }
      return originalSummaries();
    };

    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(bundle.repo),
      doc: document,
      now: NOW,
      initialView: 'dashboard',
      attention: false,
    });
    await flush(6);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await flush();

    // 触发第二次用户刷新：必须追上全量任务，不能被上一轮错误记录的新版本签名跳过。
    bundle.emit();
    await flush();

    expect(shell.root.querySelector('.home-focus-row')?.textContent).toContain('全量任务');
  });
});

describe('0.8.0 B8 首次挂载不双绘', () => {
  it('Dashboard 首次挂载有同步快照，随后的 refresh 数据未变时不重建行节点', async () => {
    const bundle = createFakeRepository();
    bundle.state.tasks = [
      makeTask({ id: 'stable', title: '稳定任务', dueDate: TODAY, quadrant: 'Q1' }),
    ];
    bundle.state.notes = [makeNote('稳定便签')];
    bundle.setVersion(1);
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(bundle.repo),
      doc: document,
      now: NOW,
      initialView: 'dashboard',
      attention: false,
    });
    const firstRow = shell.root.querySelector<HTMLElement>('.home-focus-row');
    expect(firstRow).not.toBeNull();
    await flush();
    const afterRefresh = shell.root.querySelector<HTMLElement>('.home-focus-row');
    expect(afterRefresh).toBe(firstRow);
  });

  it('Home 首次挂载有同步快照，随后的 refresh 数据未变时不重建便签节点', async () => {
    const bundle = createFakeRepository();
    bundle.state.tasks = [makeTask({ id: 'stable', title: '稳定任务' })];
    bundle.state.notes = [makeNote('稳定便签')];
    bundle.setVersion(1);
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(bundle.repo),
      doc: document,
      now: NOW,
      initialView: 'home',
      attention: false,
    });
    const firstItem = shell.root.querySelector<HTMLElement>('.tend-note-item');
    expect(firstItem).not.toBeNull();
    await flush();
    const afterRefresh = shell.root.querySelector<HTMLElement>('.tend-note-item');
    expect(afterRefresh).toBe(firstItem);
  });
});

describe('0.8.0 Home 按需水合便签正文', () => {
  it('大数量便签下首屏只水合前 50 条 + 当日时间轴，滚动加载下一批再按需水合', async () => {
    const files: Record<string, string> = { 'Tend/收件箱.md': '- [ ] 任务\n' };
    for (let index = 0; index < 60; index += 1) {
      const minutes = index;
      const start = `${String(8 + Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      files[`Tend/便签/future-${index}.md`] = noteFile('2026-03-05', start, `未来 ${index}`);
    }
    for (let index = 0; index < 15; index += 1) {
      const start = `${String(8 + Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`;
      files[`Tend/便签/today-${index}.md`] = noteFile(TODAY, start, `今日 ${index}`);
    }
    for (let index = 0; index < 30; index += 1) {
      const start = `${String(8 + Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`;
      files[`Tend/便签/past-${index}.md`] = noteFile('2026-03-03', start, `过去 ${index}`);
    }
    const port = new CountingNotePort(files);
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.resetNoteReads();

    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(repo),
      doc: document,
      now: NOW,
      initialView: 'home',
      attention: false,
    });
    await flush();
    await waitFor(() => {
      const stickies = shell!.root.querySelectorAll<HTMLElement>('.tend-sticky');
      return (
        shell!.root.querySelectorAll('.tend-note-item').length === 50 &&
        stickies.length === 15 &&
        [...stickies].every((card) =>
          card.querySelector('.tend-sticky-title')?.textContent?.startsWith('今日'),
        )
      );
    });

    const items = [...shell.root.querySelectorAll<HTMLElement>('.tend-note-item')];
    expect(items).toHaveLength(50);
    const stickies = [...shell.root.querySelectorAll<HTMLElement>('.tend-sticky')];
    expect(stickies).toHaveLength(15);
    expect(stickies.every((card) => card.querySelector('.tend-sticky-title')?.textContent?.startsWith('今日'))).toBe(true);
    // 首屏前 50 条（未来） + 当日时间轴 15 条 = 65，不读全部 105 条正文。
    expect(port.noteReads()).toHaveLength(65);
    expect(port.noteReads().length).toBeLessThan(105);

    const list = shell.root.querySelector<HTMLElement>('.tend-notes-list')!;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 4000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 3500,
    });
    list.dispatchEvent(new Event('scroll'));
    await flush();
    await waitFor(() => shell!.root.querySelectorAll('.tend-note-item').length === 100);

    expect(shell.root.querySelectorAll('.tend-note-item')).toHaveLength(100);
    expect(port.noteReads().length).toBeGreaterThan(65);
    expect(port.noteReads().length).toBeLessThanOrEqual(100);
    repo.dispose();
  });
});

describe('0.8.0 B6 Dashboard 列表首屏上限与加载更多', () => {
  it('象限 / 今日清单 / 需要关注默认各 30 条，点击加载更多追加下一批', async () => {
    const lines: string[] = ['# 收件箱', ''];
    for (let index = 0; index < 45; index += 1) {
      lines.push(`- [ ] 逾期任务 ${index} #Q1 📅 2026-03-01`);
    }
    const port = new MemoryVaultPort({
      'Tend/收件箱.md': `${lines.join('\n')}\n`,
      'Tend/便签/2026-03-04-0900.md': noteFile(TODAY, '09:00', '今日便签'),
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(repo),
      doc: document,
      now: NOW,
      initialView: 'dashboard',
      attention: false,
    });
    await flush();

    const q1Rows = () =>
      shell!.root.querySelectorAll<HTMLElement>('.hq.q1 li[data-tend-task]');
    expect(q1Rows()).toHaveLength(30);
    const q1More = shell.root.querySelector<HTMLButtonElement>(
      '[data-tend-dash-more="quadrant:Q1"]',
    );
    expect(q1More).not.toBeNull();
    expect(q1More!.textContent).toContain('15');
    expect(shell.root.querySelectorAll('.todo-row').length).toBeLessThanOrEqual(30);
    expect(shell.root.querySelector('.todo-row')).not.toBeNull();
    expect(shell.root.querySelector('[data-tend-dash-more="today"]')).not.toBeNull();
    expect(
      shell.root.querySelectorAll('.att li[data-tend-task]').length,
    ).toBeLessThanOrEqual(30);
    expect(shell.root.querySelector('[data-tend-dash-more="attention"]')).not.toBeNull();

    q1More!.click();
    expect(q1Rows()).toHaveLength(45);
    expect(
      shell.root.querySelector('[data-tend-dash-more="quadrant:Q1"]'),
    ).toBeNull();

    const todayMore = shell.root.querySelector<HTMLButtonElement>(
      '[data-tend-dash-more="today"]',
    )!;
    todayMore.click();
    expect(shell.root.querySelectorAll('.todo-row').length).toBe(45);
    repo.dispose();
  });
});
