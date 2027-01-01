// @vitest-environment jsdom
/**
 * 0.7.9 Obsidian Bases 集成：
 * - Plan A：自定义视图注册 / 降级、严格按 Bases 文件路径过滤、选项、安全写回与卸载清理；
 * - Plan B：5 个原生 .base 模板、真实 frontmatter 字段匹配、已有文件只打开不覆盖；
 * - 命令 / 设置页入口与启动零回归。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { buildPreviewFiles } from '../dev/previewVault';
import TendPlugin from '../main';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendRepository } from '../src/model/repository';
import type { Task } from '../src/model/types';
import {
  buildBasesTaskViewOptions,
  registerTendBasesView,
  type BasesViewRegistrationLike,
} from '../src/bases/basesRegistration';
import {
  TendBasesTasksView,
  basesTaskStatus,
  statusPatchFor,
  type BasesControllerLike,
  type BasesTasksHost,
} from '../src/views/basesTasksView';
import {
  selectBasesTasks,
  extractBasesFilePaths,
  readBasesTaskOptions,
  DEFAULT_BASES_TASK_OPTIONS,
} from '../src/model/basesTasks';
import {
  BASES_TEMPLATES,
  BASES_TEMPLATE_IDS,
  getBasesTemplate,
  renderBasesTemplate,
  type BasesTemplateId,
} from '../src/model/basesTemplates';
import {
  baseFilePathFor,
  openOrCreateBaseFile,
  type BasesAppLike,
} from '../src/storage/basesFiles';

installDomExtensions();

const NOW = () => new Date(2026, 11, 15, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';
const OTHER = 'Tend/其他.md';
const PROJECT = 'Tend/项目/发布计划.md';

const PROJECT_MD = `---
tend: project
name: 发布计划
tag: 发布计划
status: active
---
发布计划
`;

const TASKS = `# 收件箱

- [ ] 任务A #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 30m
- [ ] 任务B #Q2 ⏳ 2026-12-12 📅 2026-12-15 ⏱ 60m
- [x] 已完成任务 #Q3 ✅ 2026-12-14
`;

const OTHER_TASKS = `- [ ] 其他任务 #Q4
`;

let container: HTMLElement | null = null;
let repo: MarkdownTendRepository | null = null;

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

afterEach(() => {
  container?.remove();
  container = null;
  repo?.dispose();
  repo = null;
  document.body.innerHTML = '';
  document.body.className = '';
  vi.restoreAllMocks();
});

function makeHost(
  repository: TendRepository,
  app?: unknown,
): BasesTasksHost & { registerBasesView: ReturnType<typeof vi.fn> } {
  const settings: TendSettings = createDefaultSettings();
  return {
    settings,
    app,
    repository,
    getRepository: () => repository,
    ensureIndexingStarted: vi.fn(),
    subscribe: () => () => {},
    listMarkdownFiles: () => [INBOX, OTHER],
    resolveLink: () => null,
    openFile: async () => false,
    registerBasesView: vi.fn(() => true),
  };
}

function captureRegistration(host: unknown): BasesViewRegistrationLike {
  let captured: BasesViewRegistrationLike | null = null;
  const plugin = host as { registerBasesView?: unknown };
  plugin.registerBasesView = vi.fn(
    (_viewId: string, registration: BasesViewRegistrationLike) => {
      captured = registration;
      return true;
    },
  );
  expect(registerTendBasesView(host)).toBe(true);
  expect(captured).not.toBeNull();
  return captured!;
}

function rowTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('tr.tend-bases-row')].map(
    (row) => row.querySelector('.t-title')?.textContent?.trim() ?? '',
  );
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>('tr.tend-bases-row')].find(
    (item) => item.querySelector('.t-title')?.textContent?.trim() === title,
  );
  expect(row, `missing row ${title}`).toBeDefined();
  return row!;
}

async function setupRepo(): Promise<{ repository: MarkdownTendRepository; vault: MemoryVaultPort }> {
  const vault = new MemoryVaultPort({
    [INBOX]: TASKS,
    [OTHER]: OTHER_TASKS,
    [PROJECT]: PROJECT_MD,
  });
  const repository = new MarkdownTendRepository({ port: vault, now: NOW });
  repo = repository;
  await repository.initialize();
  return { repository, vault: vault };
}

interface ViewHarness {
  root: HTMLElement;
  view: TendBasesTasksView;
  controller: BasesControllerLike;
  host: BasesTasksHost & { registerBasesView: ReturnType<typeof vi.fn> };
  registration: BasesViewRegistrationLike;
}

async function mountView(overrides: {
  repository: TendRepository;
  entries?: Array<{ file: { path: string } }>;
  options?: Record<string, unknown>;
  app?: unknown;
  settings?: Partial<TendSettings>;
}): Promise<ViewHarness> {
  container = createDiv();
  document.body.appendChild(container);
  const host = makeHost(overrides.repository, overrides.app);
  if (overrides.settings && host.settings) Object.assign(host.settings, overrides.settings);
  const registration = captureRegistration(host);
  const optionValues: Record<string, unknown> = { ...(overrides.options ?? {}) };
  const controller: BasesControllerLike = {
    data: {
      data: overrides.entries ?? [{ file: { path: INBOX } }],
    },
    config: {
      get: (key: string) => optionValues[key],
    },
  };
  const view = registration.factory(controller, container) as TendBasesTasksView;
  await flush();
  return { root: container, view, controller, host, registration };
}

describe('registerTendBasesView：运行时探测与静默降级', () => {
  it('存在 registerBasesView 时注册 tend-tasks，带名称 / 图标 / 工厂 / 3 个选项', () => {
    const register = vi.fn(() => true);
    const plugin = { registerBasesView: register };
    expect(registerTendBasesView(plugin)).toBe(true);
    expect(register).toHaveBeenCalledTimes(1);
    const [viewId, registration] = register.mock.calls[0] as unknown as [
      string,
      BasesViewRegistrationLike,
    ];
    expect(viewId).toBe('tend-tasks');
    expect(registration.name).toBe('Tend 任务表');
    expect(registration.icon).toBe('list-checks');
    expect(typeof registration.factory).toBe('function');
    expect(registration.options).toBeTypeOf('function');

    const options = registration.options!({ get: () => undefined });
    expect(options.map((option) => option.key)).toEqual([
      'showCompleted',
      'quadrantFilter',
      'sortBy',
    ]);
    expect(options[0]).toMatchObject({ type: 'toggle', default: false });
    const quadrant = options[1];
    expect(quadrant).toMatchObject({ type: 'dropdown', default: 'all' });
    if (quadrant.type === 'dropdown') {
      expect(Object.keys(quadrant.options)).toEqual(['all', 'q1', 'q2', 'q3', 'q4']);
    }
    const sort = options[2];
    expect(sort).toMatchObject({ type: 'dropdown', default: 'default' });
    if (sort.type === 'dropdown') {
      expect(Object.keys(sort.options)).toEqual([
        'default',
        'due',
        'scheduled',
        'priority',
        'title',
      ]);
    }
    for (const option of options) {
      expect(option.displayName.trim()).not.toBe('');
    }
  });

  it('缺少 registerBasesView / 返回 false / 抛错都安静返回 false', () => {
    expect(registerTendBasesView(undefined)).toBe(false);
    expect(registerTendBasesView({})).toBe(false);
    expect(registerTendBasesView({ registerBasesView: () => false })).toBe(false);
    expect(
      registerTendBasesView({
        registerBasesView: () => {
          throw new Error('bases unavailable');
        },
      }),
    ).toBe(false);
    expect(
      registerTendBasesView({
        registerBasesView: () => {
          // 旧宿主可能返回 undefined / 非布尔值，按调用未抛错成功处理。
          return undefined as unknown as boolean;
        },
      }),
    ).toBe(true);
  });

  it('注册工厂在无 BasesView 的 vitest / 旧 Obsidian 环境回退 Component 且不抛错', async () => {
    const { repository } = await setupRepo();
    const harness = await mountView({ repository });
    expect(harness.view).toBeInstanceOf(TendBasesTasksView);
    expect(harness.root.querySelector('.tend-root.tend-bases-tasks-root')).not.toBeNull();
    expect(harness.registration.options).toBeTypeOf('function');
    expect(buildBasesTaskViewOptions().length).toBe(3);
  });
});

describe('onload 启动零回归与 Bases 入口', () => {
  it('onload 同步探测 Bases、不读笔记不写盘且耗时 <= 50ms', async () => {
    const app = new App(buildPreviewFiles(NOW()));
    const plugin = new TendPlugin(app as never, {
      id: 'tend',
      name: 'Tend',
      version: '0.7.9',
      minAppVersion: '1.6.6',
      description: 'bases startup test',
      author: 'Eason Li',
      authorUrl: 'https://github.com/staringiht',
      fundingUrl: '',
      isDesktopOnly: false,
    } as never);
    const register = vi.fn((_id: string, _registration: BasesViewRegistrationLike) => true);
    (plugin as unknown as { registerBasesView: unknown }).registerBasesView = register;
    const readSpy = vi.spyOn(app.vault, 'read');
    const createSpy = vi.spyOn(app.vault, 'create');

    const started = performance.now();
    await plugin.onload();
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThanOrEqual(50);
    expect(plugin.getStartupMetrics().onloadMs).toBeLessThanOrEqual(50);
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]?.[0]).toBe('tend-tasks');
    expect(readSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    plugin.onunload();
  });

  it('命令面板注册 5 个 open-base-* 命令；设置页有 Obsidian Bases 分区与 5 个按钮', async () => {
    const app = new App(buildPreviewFiles(NOW()));
    const plugin = new TendPlugin(app as never, {
      id: 'tend',
      name: 'Tend',
      version: '0.7.9',
      minAppVersion: '1.6.6',
      description: 'bases commands test',
      author: 'Eason Li',
      authorUrl: 'https://github.com/staringiht',
      fundingUrl: '',
      isDesktopOnly: false,
    } as never);
    await plugin.onload();
    const commands = (plugin as unknown as { commands: Array<{ id: string }> }).commands;
    const ids = commands.map((command) => command.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'open-base-tasks',
        'open-base-projects',
        'open-base-goals',
        'open-base-notes',
        'open-base-recurrences',
      ]),
    );

    const { TendSettingTab } = await import('../main');
    const tab = new TendSettingTab(app as never, plugin);
    tab.display();
    expect(tab.containerEl.textContent).toContain('Obsidian Bases');
    const buttons = [...tab.containerEl.querySelectorAll<HTMLButtonElement>('[data-tend-open-base]')];
    expect(buttons.map((button) => button.getAttribute('data-tend-open-base'))).toEqual([
      'tasks',
      'projects',
      'goals',
      'notes',
      'recurrences',
    ]);
    plugin.onunload();
  });

  it('open-base-* 命令执行后创建并打开对应 .base 文件', async () => {
    const app = new App(buildPreviewFiles(NOW()));
    const plugin = new TendPlugin(app as never, {
      id: 'tend',
      name: 'Tend',
      version: '0.7.9',
      minAppVersion: '1.6.6',
      description: 'bases command run test',
      author: 'Eason Li',
      authorUrl: 'https://github.com/staringiht',
      fundingUrl: '',
      isDesktopOnly: false,
    } as never);
    await plugin.onload();
    const commands = (
      plugin as unknown as {
        commands: Array<{ id: string; callback: () => unknown }>;
      }
    ).commands;
    const tasksCommand = commands.find((command) => command.id === 'open-base-tasks')!;
    await tasksCommand.callback();
    expect(app.vault.getAbstractFileByPath('Tend/Bases/Tend 任务表.base')).not.toBeNull();
    expect(app.vault.contentOf('Tend/Bases/Tend 任务表.base')).toContain('type: tend-tasks');
    plugin.onunload();
  });
});

describe('Bases 任务视图：过滤、排序与选项', () => {
  it('严格只展示 BasesEntry 文件路径集合里的任务，并默认隐藏已完成', async () => {
    const { repository } = await setupRepo();
    const { root } = await mountView({ repository });
    expect(root.querySelector('.tend-root.tend-bases-tasks-root')).not.toBeNull();
    expect(rowTitles(root)).toEqual(['任务A', '任务B']);
    expect(root.textContent).not.toContain('其他任务');
    expect(root.textContent).not.toContain('已完成任务');
  });

  it('showCompleted / quadrantFilter / sortBy 来自 config.get', async () => {
    const { repository } = await setupRepo();
    const all = await mountView({
      repository,
      options: { showCompleted: true },
    });
    expect(rowTitles(all.root)).toEqual(['任务A', '任务B', '已完成任务']);
    all.view.onunload();

    const q1 = await mountView({
      repository,
      options: { quadrantFilter: 'q1' },
    });
    expect(rowTitles(q1.root)).toEqual(['任务A']);
    q1.view.onunload();

    const due = await mountView({
      repository,
      options: { sortBy: 'due' },
    });
    expect(rowTitles(due.root)).toEqual(['任务A', '任务B']);
    due.view.onunload();

    const titleSort = await mountView({
      repository,
      options: { sortBy: 'title', showCompleted: true },
    });
    expect(rowTitles(titleSort.root)).toHaveLength(3);
  });

  it('纯函数：readBasesTaskOptions 规整非法值与默认值', () => {
    expect(readBasesTaskOptions(undefined)).toEqual(DEFAULT_BASES_TASK_OPTIONS);
    expect(
      readBasesTaskOptions((key) => {
        if (key === 'showCompleted') return 'true';
        if (key === 'quadrantFilter') return 'Q3';
        if (key === 'sortBy') return 'priority';
        return undefined;
      }),
    ).toEqual({ showCompleted: true, quadrantFilter: 'q3', sortBy: 'priority' });
    expect(extractBasesFilePaths({ data: [{ file: { path: '/Tend//a.md' } }] })).toEqual(
      new Set(['Tend/a.md']),
    );
  });

  it('selectBasesTasks 按截止日 / 计划日 / 优先级 / 标题排序且缺失日期靠后', () => {
    const base = { filePath: 'Tend/a.md', raw: '', line: 0, status: 'open' as const, tags: [] };
    const tasks: Task[] = [
      { ...base, id: '1', title: 'Z', quadrant: 'Q4', dueDate: '2026-12-20' },
      { ...base, id: '2', title: 'A', quadrant: 'Q1', dueDate: '2026-12-18' },
      { ...base, id: '3', title: 'M', quadrant: 'Q2', scheduledDate: '2026-12-10' },
    ];
    const paths = new Set(['Tend/a.md']);
    expect(selectBasesTasks(tasks, paths, { ...DEFAULT_BASES_TASK_OPTIONS, sortBy: 'due' }).map((t) => t.title)).toEqual(['A', 'Z', 'M']);
    expect(selectBasesTasks(tasks, paths, { ...DEFAULT_BASES_TASK_OPTIONS, sortBy: 'priority' }).map((t) => t.title)).toEqual(['A', 'M', 'Z']);
    expect(selectBasesTasks(tasks, paths, { ...DEFAULT_BASES_TASK_OPTIONS, sortBy: 'title' }).map((t) => t.title)).toEqual(['A', 'M', 'Z']);
    expect(selectBasesTasks(tasks, new Set(['Tend/other.md']), DEFAULT_BASES_TASK_OPTIONS)).toEqual([]);
  });
});

describe('Bases 任务视图：写回、整表编辑与删除', () => {
  it('勾选完成、象限、状态、项目、计划日、估时、全量编辑与删除都走仓储写回', async () => {
    const { repository, vault } = await setupRepo();
    const { root, view } = await mountView({
      repository,
      options: { showCompleted: true },
    });

    // 1) 勾选完成
    rowByTitle(root, '任务A').querySelector<HTMLInputElement>('.ot-check')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 任务A');
    // 还原以便后续步骤继续操作未完成任务
    rowByTitle(root, '任务A').querySelector<HTMLInputElement>('.ot-check')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 任务A');

    // 2) 象限下拉
    rowByTitle(root, '任务B').querySelector<HTMLElement>('[data-cell="priority"]')!.click();
    const quadrantMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    expect(quadrantMenu).not.toBeNull();
    expect(quadrantMenu.classList.contains('tend-bases-popover')).toBe(true);
    expect([...quadrantMenu.querySelectorAll('[data-tend-quadrant-option]')].map((el) => el.getAttribute('data-tend-quadrant-option'))).toEqual([
      '',
      'Q1',
      'Q2',
      'Q3',
      'Q4',
    ]);
    quadrantMenu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option="Q1"]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 任务B #Q1');

    // 3) 状态下拉（todo / doing / done / cancelled）
    rowByTitle(root, '任务B').querySelector<HTMLElement>('[data-cell="status"]')!.click();
    const statusMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="status"]')!;
    expect([...statusMenu.querySelectorAll('[data-tend-status-option]')].map((el) => el.getAttribute('data-tend-status-option'))).toEqual([
      'todo',
      'doing',
      'done',
      'cancelled',
    ]);
    statusMenu.querySelector<HTMLButtonElement>('[data-tend-status-option="done"]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 任务B');

    // 4) 类型（taskType）
    rowByTitle(root, '任务A').querySelector<HTMLElement>('[data-cell="type"]')!.click();
    const typeMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    const typeInput = typeMenu.querySelector<HTMLInputElement>('[data-tend-type-input]')!;
    typeInput.value = '调研';
    typeMenu.querySelector<HTMLButtonElement>('[data-tend-type-confirm]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('🏷️ 调研');

    // 5) 项目下拉
    rowByTitle(root, '任务B').querySelector<HTMLElement>('[data-cell="project"]')!.click();
    const projectEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="projectId"]')!;
    const select = projectEditor.querySelector<HTMLSelectElement>('select')!;
    select.value = '发布计划';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(vault.peek(INBOX)).toContain('#项目/发布计划');

    // 6) 计划日
    rowByTitle(root, '任务A').querySelector<HTMLElement>('[data-cell="scheduled"]')!.click();
    const schedEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="scheduledDate"]')!;
    schedEditor.querySelector<HTMLInputElement>('input')!.value = '2026-12-21';
    schedEditor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('⏳ 2026-12-21');

    // 7) 截止日
    rowByTitle(root, '任务A').querySelector<HTMLElement>('[data-cell="due"]')!.click();
    const dueEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="dueDate"]')!;
    dueEditor.querySelector<HTMLInputElement>('input')!.value = '2026-12-25';
    dueEditor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📅 2026-12-25');

    // 8) 估时
    rowByTitle(root, '任务A').querySelector<HTMLElement>('[data-cell="estimate"]')!.click();
    const estEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="estimatedMinutes"]')!;
    estEditor.querySelector<HTMLInputElement>('input')!.value = '45';
    estEditor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('⏱ 45m');

    // 9) 整表编辑打开既有任务编辑器
    rowByTitle(root, '任务A').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('.tend-modal-x')!.click();

    // 10) 删除（二次确认）走 deleteTask
    rowByTitle(root, '任务B').querySelector<HTMLButtonElement>('[data-del]')!.click();
    await flush();
    const danger = root.querySelector<HTMLButtonElement>('.tend-modal-btn-danger');
    expect(danger).not.toBeNull();
    danger!.click();
    await flush();
    expect(vault.peek(INBOX)).not.toContain('任务B');

    view.onunload();
  });

  it('状态辅助：todo / doing / done / cancelled 写回补丁使用既有 Task 字段', () => {
    const task: Task = {
      id: 'Tend/a.md#L1',
      filePath: 'Tend/a.md',
      raw: '- [ ] 任务',
      line: 0,
      title: '任务',
      status: 'open',
      tags: [],
    };
    expect(basesTaskStatus(task)).toBe('todo');
    expect(statusPatchFor(task, 'doing')).toEqual({ status: 'open', tags: ['doing'] });
    expect(
      basesTaskStatus({ ...task, tags: ['doing'] }),
    ).toBe('doing');
    expect(statusPatchFor({ ...task, status: 'done' }, 'todo')).toEqual({ status: 'open' });
    expect(statusPatchFor(task, 'done')).toEqual({ status: 'done' });
  });
});

describe('TendBasesTasksView：浮层主题作用域', () => {
  it('宿主深色 + Tend 强制浅色时，单元格菜单与编辑器浮层自带浅色主题作用域与配色', async () => {
    document.body.className = 'theme-dark';
    const { repository } = await setupRepo();
    const { root, view } = await mountView({
      repository,
      settings: { skinMode: 'light', palette: 'huaqing' },
    });
    const rootEl = root.querySelector<HTMLElement>('.tend-root.tend-bases-tasks-root')!;
    expect(rootEl.classList.contains('tend-skin-light')).toBe(true);
    expect(rootEl.classList.contains('tend-skin-dark')).toBe(false);
    expect(rootEl.getAttribute('data-tend-palette')).toBe('huaqing');

    rowByTitle(root, '任务A').querySelector<HTMLElement>('[data-cell="priority"]')!.click();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    expect(menu.classList.contains('ot-cell-menu')).toBe(true);
    expect(menu.classList.contains('tend-bases-popover')).toBe(true);
    expect(menu.classList.contains('tend-root')).toBe(true);
    expect(menu.classList.contains('tend-bases-tasks-root')).toBe(true);
    expect(menu.classList.contains('tend-skin-light')).toBe(true);
    expect(menu.getAttribute('data-tend-palette')).toBe('huaqing');
    expect(menu.getAttribute('data-tend-skin')).toBe('light');

    // 关闭下拉后打开标题编辑器，同样验证浮层作用域。
    menu.remove();
    root.querySelector<HTMLElement>('[data-cell="title"]')!.click();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    expect(editor.classList.contains('tend-bases-popover')).toBe(true);
    expect(editor.classList.contains('tend-root')).toBe(true);
    expect(editor.classList.contains('tend-skin-light')).toBe(true);
    expect(editor.getAttribute('data-tend-palette')).toBe('huaqing');

    view.onunload();
  });
});

describe('TendBasesTasksView：卸载清理', () => {
  it('onunload 取消仓库订阅、关闭浮层、销毁皮肤监听并移除根节点', async () => {
    const unsubscribe = vi.fn();
    const onChange = vi.fn((_listener: (change?: { source?: 'user' | 'background' }) => void) => unsubscribe);
    const task: Task = {
      id: 'Tend/收件箱.md#L1',
      filePath: INBOX,
      raw: '- [ ] 清理测试 #Q1',
      line: 0,
      title: '清理测试',
      status: 'open',
      tags: [],
    };
    const fakeRepository = {
      listTasks: async () => [task],
      listProjects: async () => [],
      peekTasks: () => [task],
      onChange,
      updateTask: vi.fn(async () => task),
      deleteTask: vi.fn(async () => undefined),
    } as unknown as TendRepository;
    const { root, view } = await mountView({ repository: fakeRepository });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(root.querySelectorAll('tr.tend-bases-row')).toHaveLength(1);

    rowByTitle(root, '清理测试').querySelector<HTMLElement>('[data-cell="priority"]')!.click();
    expect(root.querySelector('[data-tend-cell-menu="quadrant"]')).not.toBeNull();

    view.onunload();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.tend-root.tend-bases-tasks-root')).toBeNull();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    // 幂等：再次 onunload 不抛错、不重复退订
    expect(() => view.onunload()).not.toThrow();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('Plan B：.base 模板与文件安全', () => {
  const realFields: Record<Exclude<BasesTemplateId, 'tasks'>, string[]> = {
    projects: ['name', 'status', 'start', 'end', 'goal', 'starred', 'nextReview'],
    goals: ['title', 'project', 'level', 'status', 'progress', 'due'],
    notes: ['date', 'start', 'duration', 'color', 'starred', 'link'],
    recurrences: ['title', 'rule', 'status', 'nextDue', 'project', 'quadrant', 'estimate'],
  };

  it('5 个模板 id / 文件名 / YAML 过滤与列 / 排序完整且匹配真实字段', () => {
    expect(BASES_TEMPLATE_IDS).toEqual(['projects', 'goals', 'notes', 'recurrences', 'tasks']);
    expect(BASES_TEMPLATES).toHaveLength(5);
    const expectedFiles: Record<BasesTemplateId, string> = {
      projects: '项目.base',
      goals: '目标.base',
      notes: '便签.base',
      recurrences: '循环规则.base',
      tasks: 'Tend 任务表.base',
    };
    for (const template of BASES_TEMPLATES) {
      expect(template.fileName).toBe(expectedFiles[template.id]);
      expect(template.yaml).toBe(renderBasesTemplate(template.id));
      expect(template.yaml.startsWith('filters:\n')).toBe(true);
      expect(template.yaml.endsWith('\n')).toBe(true);
      expect(template.yaml).not.toMatch(/\t/);
      expect(template.yaml).toContain(`'${template.filter}'`);
    }

    const markers: Record<'projects' | 'goals' | 'notes' | 'recurrences', string> = {
      projects: 'project',
      goals: 'goal',
      notes: 'note',
      recurrences: 'recurrence',
    };
    for (const id of ['projects', 'goals', 'notes', 'recurrences'] as const) {
      const template = getBasesTemplate(id);
      expect(template.filter).toBe(`tend == "${markers[id]}"`);
      expect(template.viewType).toBe('table');
      for (const field of realFields[id]) {
        expect(template.columns).toContain(field);
        expect(template.yaml).toContain(`      - ${field}`);
      }
      for (const sort of template.sorts) {
        expect(template.yaml).toContain(`      - property: ${sort.property}`);
        expect(template.yaml).toContain(`        direction: ${sort.direction}`);
      }
    }

    const projects = getBasesTemplate('projects');
    expect(projects.sorts).toEqual([
      { property: 'status', direction: 'ASC' },
      { property: 'name', direction: 'ASC' },
    ]);
    expect(getBasesTemplate('notes').sorts).toEqual([
      { property: 'date', direction: 'DESC' },
      { property: 'start', direction: 'ASC' },
    ]);

    const tasks = getBasesTemplate('tasks');
    expect(tasks.filter).toBe('file.ext == "md"');
    expect(tasks.viewType).toBe('tend-tasks');
    expect(tasks.yaml).toContain('  - type: tend-tasks');
    expect(tasks.yaml).toContain('showCompleted: false');
    expect(tasks.yaml).toContain('quadrantFilter: all');
    expect(tasks.yaml).toContain('sortBy: default');
  });

  it('目标 / 循环 / 便签 / 项目 frontmatter 真实字段与模板列一致', () => {
    const projectKeys = realFields.projects;
    const goalKeys = realFields.goals;
    const noteKeys = realFields.notes;
    const recurrenceKeys = realFields.recurrences;
    expect(getBasesTemplate('projects').columns.slice(1)).toEqual(projectKeys);
    expect(getBasesTemplate('goals').columns.slice(1)).toEqual(goalKeys);
    expect(getBasesTemplate('notes').columns.slice(1)).toEqual(noteKeys);
    expect(getBasesTemplate('recurrences').columns.slice(1)).toEqual(recurrenceKeys);
  });

  it('openOrCreateBaseFile：已有文件只打开，不覆盖、不重新创建目录', async () => {
    const existingContent = 'filters:\n  and:\n    - custom-user-edit\n';
    const existingFile = { path: 'Tend/Bases/项目.base', extension: 'base' };
    const opened: unknown[] = [];
    const create = vi.fn();
    const createFolder = vi.fn();
    const app: BasesAppLike = {
      vault: {
        getAbstractFileByPath: (path) =>
          path === 'Tend/Bases/项目.base' ? existingFile : { path },
        create,
        createFolder,
      },
      workspace: {
        getLeaf: () => ({ openFile: (file) => { opened.push(file); } }),
      },
    };
    await expect(openOrCreateBaseFile(app, 'Tend/', 'projects')).resolves.toBe(
      'Tend/Bases/项目.base',
    );
    expect(opened).toEqual([existingFile]);
    expect(create).not.toHaveBeenCalled();
    expect(createFolder).not.toHaveBeenCalled();
    expect(existingContent).toContain('custom-user-edit');
  });

  it('openOrCreateBaseFile：文件不存在时补目录、写入模板 YAML 并打开', async () => {
    const files = new Map<string, { path: string; content: string }>();
    const folders = new Set<string>();
    const opened: unknown[] = [];
    const createFolder = vi.fn(async (path: string) => {
      folders.add(path);
    });
    const create = vi.fn(async (path: string, content: string) => {
      const file = { path, extension: 'base', content };
      files.set(path, file);
      return file;
    });
    const app: BasesAppLike = {
      vault: {
        getAbstractFileByPath: (path) =>
          files.get(path) ?? (folders.has(path) ? { path } : null),
        create,
        createFolder,
      },
      workspace: {
        getLeaf: () => ({ openFile: (file) => { opened.push(file); } }),
      },
    };
    const path = await openOrCreateBaseFile(app, '  My/Tend  ', 'goals');
    expect(path).toBe('My/Tend/Bases/目标.base');
    expect(baseFilePathFor('My/Tend', 'goals')).toBe('My/Tend/Bases/目标.base');
    expect(folders.has('My')).toBe(true);
    expect(folders.has('My/Tend')).toBe(true);
    expect(folders.has('My/Tend/Bases')).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(files.get(path)?.content).toContain('tend == "goal"');
    expect(opened).toHaveLength(1);
  });
});
