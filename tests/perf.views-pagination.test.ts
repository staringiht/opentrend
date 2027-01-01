// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Goal, Note, Project, RepositoryChange, Task } from '../src/model/types';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';

function makeTask(index: number, overrides: Partial<Task> = {}): Task {
  return {
    id: `task-${index}`,
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] 任务 ${index} #Q1`,
    line: index,
    title: `任务 ${index}`,
    status: 'open',
    quadrant: 'Q1',
    tags: [],
    dueDate: TODAY,
    scheduledDate: TODAY,
    ...overrides,
  };
}

function makeProject(name = 'Alpha'): Project {
  return {
    id: `Tend/项目/${name}.md`,
    filePath: `Tend/项目/${name}.md`,
    name,
    slug: name,
    status: 'active',
    color: '#C2410C',
    startDate: '2026-02-01',
    endDate: '2026-03-20',
  };
}

function createRepo(tasks: Task[], projects: Project[] = []): TendRepository {
  const listeners = new Set<(change: RepositoryChange) => void>();
  return {
    listTasks: async () => tasks,
    listProjects: async () => projects,
    listGoals: async () => [] as Goal[],
    listNotes: async () => [] as Note[],
    listTasksSync: () => tasks,
    listProjectsSync: () => projects,
    listGoalsSync: () => [] as Goal[],
    listNotesSync: () => [] as Note[],
    onChange: (cb: (change: RepositoryChange) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as unknown as TendRepository;
}

function createHost(repo: TendRepository): TendPluginHost {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: '0.8.0',
  };
  return {
    settings,
    repository: repo,
    getVersion: () => '0.8.0',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setNewTaskDefaults() {},
    async setFocusTimerSettings() {},
    async setTimelineTracks() {},
    async setLastSeenReleaseNotesVersion() {},
    async updateSettings() {},
    onSettingsChange: () => () => {},
    subscribe: () => () => {},
    openFile: async () => {},
    openVaultFile: async () => {},
    getVaultFolderPath: () => '',
  } as unknown as TendPluginHost;
}

const TEST_CLOCK = {
  now: () => NOW,
  subscribe: () => () => {},
  dispose: () => {},
};

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Stage 2 view pagination (day, timeline, project)', () => {
  let shell: TendShell | null = null;

  afterEach(() => {
    shell?.destroy();
    shell = null;
    document.body.innerHTML = '';
  });

  it('day view caps initial rows and resultTarget options, preserves totals, and loads more on click', async () => {
    const tasks = Array.from({ length: 250 }, (_, i) => makeTask(i + 1));
    const host = createHost(createRepo(tasks));
    const root = document.createElement('div');
    document.body.appendChild(root);

    shell = mountTendShell({
      container: root,
      host,
      initialView: 'day',
      clock: TEST_CLOCK,
    });
    await flush();

    const rows = root.querySelectorAll('.tend-day .tend-day-task');
    expect(rows.length).toBe(100);

    const options = root.querySelectorAll('.tend-day select option');
    expect(options.length).toBe(100);

    const dayText = root.querySelector('.tend-day')?.textContent ?? '';
    expect(dayText).toContain('250');

    const loadMoreBtn = root.querySelector<HTMLButtonElement>('[data-tend-day-load-more]');
    expect(loadMoreBtn).not.toBeNull();
    loadMoreBtn!.click();

    expect(root.querySelectorAll('.tend-day .tend-day-task').length).toBe(200);
    expect(root.querySelectorAll('.tend-day select option').length).toBe(200);
    expect(root.querySelector('[data-tend-day-load-more]')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tend-day-load-more]')!.click();
    expect(root.querySelectorAll('.tend-day .tend-day-task').length).toBe(250);
    expect(root.querySelector('[data-tend-day-load-more]')).toBeNull();
  });

  it('timeline view caps initial date rows and expands when clicking load more', async () => {
    const project = makeProject('Alpha');
    const tasks = Array.from({ length: 180 }, (_, i) => {
      const d = new Date(NOW.getTime());
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      return makeTask(i + 1, {
        projectId: 'Alpha',
        dueDate: dateStr,
        scheduledDate: dateStr,
      });
    });
    const host = createHost(createRepo(tasks, [project]));
    const root = document.createElement('div');
    document.body.appendChild(root);

    shell = mountTendShell({
      container: root,
      host,
      initialView: 'timeline',
      clock: TEST_CLOCK,
    });
    await flush();

    // Switch to 'all' range so >14 date rows are in selection
    const allRangeBtn = root.querySelector<HTMLButtonElement>('[data-tl-range="all"]');
    allRangeBtn?.click();

    const initialRows = root.querySelectorAll('.tend-tl-row').length;
    expect(initialRows).toBe(14);

    const loadMoreBtn = root.querySelector<HTMLButtonElement>('[data-tend-timeline-load-more]');
    expect(loadMoreBtn).not.toBeNull();
    loadMoreBtn!.click();

    expect(root.querySelectorAll('.tend-tl-row').length).toBe(28);
    expect(root.querySelector('[data-tend-timeline-load-more]')).not.toBeNull();
  });

  it('project view caps initial task rows, preserves total stats, and expands on click', async () => {
    const project = makeProject('Alpha');
    const tasks = Array.from({ length: 250 }, (_, i) =>
      makeTask(i + 1, {
        projectId: 'Alpha',
        tags: ['项目/Alpha'],
      }),
    );
    const host = createHost(createRepo(tasks, [project]));
    const root = document.createElement('div');
    document.body.appendChild(root);

    shell = mountTendShell({
      container: root,
      host,
      initialView: 'project',
      clock: TEST_CLOCK,
    });
    await flush();

    const taskRows = () =>
      root.querySelectorAll('.tend-project tbody tr:not(.ot-load-more-row)').length;

    expect(taskRows()).toBe(100);
    const footText = root.querySelector('.tend-pjtask-foot')?.textContent ?? '';
    expect(footText).toContain('250');

    const loadMoreBtn = root.querySelector<HTMLButtonElement>('[data-tend-project-load-more]');
    expect(loadMoreBtn).not.toBeNull();
    loadMoreBtn!.click();

    expect(taskRows()).toBe(200);
    root.querySelector<HTMLButtonElement>('[data-tend-project-load-more]')!.click();
    expect(taskRows()).toBe(250);
    expect(root.querySelector('[data-tend-project-load-more]')).toBeNull();
  });
});
