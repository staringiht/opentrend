// @vitest-environment jsdom
/**
 * 0.8.0 Part 2 任务表交互性能回归：
 * 1. 单行 / 单格原地补丁（不影响排序 / 分组 / 筛选时 0 次 tbody 重建）；
 * 2. 乐观更新 + 失败回滚 + 本地化错误 toast + 同一行并发编辑回滚不覆盖较新编辑；
 * 3. 轻量浮层容器 .ot-popover-overlay（在滚动容器外、主题作用域内、卸载清理）；
 * 4. snapshotVersion / optimisticRev / 视图签名版本化的模型缓存命中与失效。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import type { Task } from '../src/model/types';
import {
  TableModelCache,
  getTableModelCache,
} from '../src/model/table';
import { t } from '../src/i18n';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const TODAY = '2026-12-15';
const INBOX = 'Tend/收件箱.md';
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

- [ ] 逾期任务 #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 90m 📝「先写三条主线」 📄 [[Tend/笔记/说明]]
- [ ] 今日到期任务 #Q2 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-15 ⏱ 120m
- [ ] 今日计划任务 #Q3 ⏳ 2026-12-15
- [ ] 无日期任务 #Q4
- [ ] 未分类任务
- [x] 已完成任务 #Q2 #项目/发布计划 ✅ 2026-12-14 📅 2026-12-14
`;

function createHost(repository: TendRepository): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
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
    listMarkdownFiles: () => [],
    subscribe() {
      return () => {};
    },
  };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
    (row) => row.querySelector('.t-title')?.textContent === title,
  )!;
}

function rowTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row .t-title')].map(
    (node) => node.textContent ?? '',
  );
}

function cellAt(root: HTMLElement, title: string, col: string): HTMLElement {
  return rowByTitle(root, title).querySelector<HTMLElement>(`td[data-col="${col}"]`)!;
}

function chipCount(root: HTMLElement, filter: string): string {
  return root.querySelector(`[data-tend-table-chip="${filter}"] b`)?.textContent ?? '';
}

function selectDropdownOption(
  root: HTMLElement,
  title: string,
  col: string,
  menuSelector: string,
  optionSelector: string,
): void {
  cellAt(root, title, col).click();
  const menu = root.querySelector<HTMLElement>(menuSelector);
  expect(menu).not.toBeNull();
  menu!.querySelector<HTMLButtonElement>(optionSelector)!.click();
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let repo: MarkdownTendRepository | null = null;

async function mountReal(
  tasks = TASKS,
): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort({
    [INBOX]: tasks,
    [PROJECT]: PROJECT_MD,
    'Tend/笔记/说明.md': '# 说明\n',
  });
  const instance = new MarkdownTendRepository({ port, now: () => NOW });
  await instance.initialize();
  repo = instance;
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host: createHost(instance),
    doc: document,
    now: () => NOW,
    initialView: 'table',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo: instance, port };
}

function makeTask(partial: Partial<Task> & { id: string }): Task {
  return {
    filePath: INBOX,
    raw: '- [ ] 任务',
    line: 0,
    title: partial.id,
    status: 'open',
    tags: [],
    ...partial,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeRepositoryBundle {
  repository: TendRepository;
  state: { tasks: Task[] };
  updateCalls: Array<{
    id: string;
    patch: Record<string, unknown>;
    expectedRaw?: string;
    deferred: Deferred<Task>;
  }>;
}

function createFakeRepository(tasks: Task[]): FakeRepositoryBundle {
  const state = { tasks: tasks.map((task) => ({ ...task })) };
  const listeners = new Set<(change?: { source?: 'user' | 'background' }) => void>();
  const updateCalls: FakeRepositoryBundle['updateCalls'] = [];
  const repository = {
    get snapshotVersion() {
      return 7;
    },
    getTaskSnapshot: () => ({
      version: 7,
      tasks: state.tasks.map((task) => ({ ...task })),
    }),
    peekTasks: () => state.tasks.map((task) => ({ ...task })),
    peekProjects: () => [],
    peekNotes: () => [],
    peekGoals: () => [],
    peekRecurrenceRules: () => [],
    listTasks: async () => state.tasks.map((task) => ({ ...task })),
    listProjects: async () => [],
    listNotes: async () => [],
    listGoals: async () => [],
    listRecurrenceRules: async () => [],
    getInboxPath: () => INBOX,
    getRootFolder: () => 'Tend',
    updateTask(id: string, patch: Record<string, unknown>, expectedRaw?: string) {
      const deferred = defer<Task>();
      updateCalls.push({ id, patch, expectedRaw, deferred });
      return deferred.promise;
    },
    onChange(listener: (change?: { source?: 'user' | 'background' }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as TendRepository;
  return { repository, state, updateCalls };
}

async function mountFake(tasks: Task[]): Promise<{
  root: HTMLElement;
  bundle: FakeRepositoryBundle;
}> {
  const bundle = createFakeRepository(tasks);
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host: createHost(bundle.repository),
    doc: document,
    now: () => NOW,
    initialView: 'table',
    attention: false,
  });
  await flush();
  return { root: shell.root, bundle };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  repo?.dispose();
  repo = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('0.8.0 Part 2 · P0 单行原地补丁与按需回退', () => {
  it('不影响排序 / 分组 / 筛选的下拉选择不重建 tbody，保留编辑行与兄弟行节点', async () => {
    const { root } = await mountReal();
    const before = new Map<string, HTMLElement>();
    for (const row of root.querySelectorAll<HTMLElement>('tr.ot-row')) {
      before.set(row.querySelector('.t-title')?.textContent ?? '', row);
    }
    const editedRow = before.get('无日期任务')!;
    const quadCell = editedRow.querySelector<HTMLElement>('td[data-col="quad"]')!;
    const q1Before = chipCount(root, 'q1');

    quadCell.click();
    root
      .querySelector<HTMLButtonElement>('[data-tend-cell-menu="quadrant"] [data-tend-quadrant-option="Q1"]')!
      .click();
    // 乐观更新同步落到单格。
    expect(quadCell.textContent).toContain('Q1');
    expect(chipCount(root, 'q1')).toBe(String(Number(q1Before) + 1));
    await flush();

    const afterEdited = rowByTitle(root, '无日期任务');
    expect(afterEdited).toBe(editedRow);
    expect(afterEdited.querySelector('td[data-col="quad"]')).toBe(quadCell);
    for (const [title, row] of before) {
      if (title === '无日期任务') continue;
      expect(rowByTitle(root, title), title).toBe(row);
    }
  });

  it('状态切换原地更新多格、芯片计数与汇总栏且不重建行节点', async () => {
    const { root } = await mountReal();
    const row = rowByTitle(root, '无日期任务');
    const sibling = rowByTitle(root, '未分类任务');
    const statusCell = row.querySelector<HTMLElement>('td[data-col="status"]')!;
    const doneBefore = Number(chipCount(root, 'done'));
    const openBefore = Number(chipCount(root, 'open'));

    selectDropdownOption(
      root,
      '无日期任务',
      'status',
      '[data-tend-cell-menu="status"]',
      '[data-tend-status-option="done"]',
    );
    expect(row.classList.contains('ot-done')).toBe(true);
    expect(statusCell.textContent).toContain('已完成');
    expect(chipCount(root, 'done')).toBe(String(doneBefore + 1));
    expect(chipCount(root, 'open')).toBe(String(openBefore - 1));
    expect(
      row.querySelector<HTMLInputElement>('td[data-col="done"] .ot-check')?.checked,
    ).toBe(true);
    expect(root.querySelector('.ot-foot-breakdown')?.textContent).toContain('已完成');

    await flush();
    expect(rowByTitle(root, '无日期任务')).toBe(row);
    expect(rowByTitle(root, '未分类任务')).toBe(sibling);
    expect(rowByTitle(root, '无日期任务').querySelector('td[data-col="status"]')).toBe(
      statusCell,
    );
  });

  it('编辑影响当前排序字段时回退整表重绘并保持排序正确', async () => {
    const { root } = await mountReal(`# 收件箱

- [ ] Bravo #Q2
- [ ] Alpha #Q1
- [ ] Charlie #Q3
`);
    root.querySelector<HTMLElement>('th[data-col="task"]')!.click();
    expect(rowTitles(root)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    const oldBravo = rowByTitle(root, 'Bravo');
    const oldSibling = rowByTitle(root, 'Alpha');

    const titleCell = cellAt(root, 'Bravo', 'task');
    titleCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    input.value = 'Aardvark';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();

    expect(rowTitles(root)).toEqual(['Aardvark', 'Alpha', 'Charlie']);
    const rebuilt = rowByTitle(root, 'Aardvark');
    expect(rebuilt).not.toBe(oldBravo);
    expect(rowByTitle(root, 'Alpha')).not.toBe(oldSibling);
    const rebuiltRef = rebuilt;
    await flush();
    // 乐观状态与仓储快照一致后，refresh 不再触发第二次整表重建。
    expect(rowByTitle(root, 'Aardvark')).toBe(rebuiltRef);
  });

  it('编辑影响当前分组字段时回退整表重绘并更新分组', async () => {
    const { root } = await mountReal();
    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    root
      .querySelector<HTMLButtonElement>('[data-tend-group-menu="group"] [data-group-value="quadrant"]')!
      .click();
    const oldRow = rowByTitle(root, '无日期任务');

    selectDropdownOption(
      root,
      '无日期任务',
      'quad',
      '[data-tend-cell-menu="quadrant"]',
      '[data-tend-quadrant-option="Q1"]',
    );
    const newRow = rowByTitle(root, '无日期任务');
    expect(newRow).not.toBe(oldRow);
    await flush();
    const groups = [...root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups.some((group) => group.querySelector('.gname')?.textContent?.includes('Q1'))).toBe(
      true,
    );
    expect(
      groups.find((group) => group.querySelector('.gname')?.textContent?.includes('Q1'))
        ?.querySelector('.gcount')?.textContent,
    ).toBe('2 项');
  });

  it('编辑改变当前筛选或搜索成员关系时回退重绘（任务按规则出现 / 消失）', async () => {
    const { root } = await mountReal();
    root.querySelector<HTMLButtonElement>('[data-tend-table-chip="open"]')!.click();
    const oldRow = rowByTitle(root, '无日期任务');

    selectDropdownOption(
      root,
      '无日期任务',
      'status',
      '[data-tend-cell-menu="status"]',
      '[data-tend-status-option="done"]',
    );
    expect(oldRow.isConnected).toBe(false);
    expect(
      [...root.querySelectorAll<HTMLElement>('tr.ot-row .t-title')].some(
        (node) => node.textContent === '无日期任务',
      ),
    ).toBe(false);
    await flush();
    expect(
      [...root.querySelectorAll<HTMLElement>('tr.ot-row .t-title')].some(
        (node) => node.textContent === '无日期任务',
      ),
    ).toBe(false);

    // 搜索成员关系：改名后不再命中查询。
    root.querySelector<HTMLButtonElement>('[data-tend-table-chip="all"]')!.click();
    const search = root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search.value = '未分类';
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(rowTitles(root)).toEqual(['未分类任务']);
    const oldSearchRow = rowByTitle(root, '未分类任务');
    cellAt(root, '未分类任务', 'task').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    input.value = '改名后不匹配';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    expect(oldSearchRow.isConnected).toBe(false);
    expect(rowTitles(root)).toEqual([]);
    await flush();
    expect(rowTitles(root)).toEqual([]);
  });
});

describe('0.8.0 Part 2 · P1 乐观更新、失败回滚与 toast', () => {
  it('下拉选择同步更新 DOM，updateTask 拒绝后完整回滚并显示本地化错误 toast', async () => {
    const task = makeTask({ id: 'task-a', title: '任务甲', quadrant: 'Q4' });
    const { root, bundle } = await mountFake([task]);
    const row = rowByTitle(root, '任务甲');
    const statusCell = row.querySelector<HTMLElement>('td[data-col="status"]')!;
    const doneBefore = chipCount(root, 'done');
    const rateBefore = root.querySelector('.ot-foot-rate')?.textContent ?? '';

    selectDropdownOption(
      root,
      '任务甲',
      'status',
      '[data-tend-cell-menu="status"]',
      '[data-tend-status-option="done"]',
    );
    // Promise 尚未 settle：DOM / 统计已立即反映乐观值。
    expect(bundle.updateCalls).toHaveLength(1);
    expect(statusCell.textContent).toContain('已完成');
    expect(row.classList.contains('ot-done')).toBe(true);
    expect(chipCount(root, 'done')).toBe(String(Number(doneBefore) + 1));
    expect(root.querySelector('.ot-foot-rate')?.textContent).not.toBe(rateBefore);

    bundle.updateCalls[0]!.deferred.reject(new Error('磁盘只读'));
    await flush();

    expect(rowByTitle(root, '任务甲')).toBe(row);
    expect(statusCell.textContent).toContain('未完成');
    expect(row.classList.contains('ot-done')).toBe(false);
    expect(chipCount(root, 'done')).toBe(doneBefore);
    expect(root.querySelector('.ot-foot-rate')?.textContent).toBe(rateBefore);
    const toast = root.querySelector<HTMLElement>('.tend-toast');
    expect(toast).not.toBeNull();
    expect(toast!.textContent).toContain('磁盘只读');
    expect(toast!.textContent).toContain(t('editor.saveFailed', { error: '' }).split('{error}')[0]!.trim());
  });

  it('行内编辑同样先乐观更新，失败后回到旧标题', async () => {
    const task = makeTask({ id: 'task-a', title: '原始标题', quadrant: 'Q4' });
    const { root, bundle } = await mountFake([task]);
    const row = rowByTitle(root, '原始标题');
    const titleCell = cellAt(root, '原始标题', 'task');

    cellAt(root, '原始标题', 'task').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    input.value = '新的标题';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();

    expect(bundle.updateCalls).toHaveLength(1);
    expect(row.querySelector('td[data-col="task"]')).toBe(titleCell);
    expect(row.querySelector('.t-title')?.textContent).toBe('新的标题');

    bundle.updateCalls[0]!.deferred.reject(new Error('冲突'));
    await flush();
    expect(rowByTitle(root, '原始标题')).toBe(row);
    expect(row.querySelector('.t-title')?.textContent).toBe('原始标题');
    expect(root.querySelector('.tend-toast')?.textContent).toContain('冲突');
  });

  it('同一行并发编辑：较早请求失败不会覆盖较新的乐观编辑', async () => {
    const task = makeTask({ id: 'task-a', title: '任务甲', quadrant: 'Q4' });
    const { root, bundle } = await mountFake([task]);
    const row = rowByTitle(root, '任务甲');
    const quadCell = row.querySelector<HTMLElement>('td[data-col="quad"]')!;

    selectDropdownOption(
      root,
      '任务甲',
      'quad',
      '[data-tend-cell-menu="quadrant"]',
      '[data-tend-quadrant-option="Q1"]',
    );
    expect(quadCell.textContent).toContain('Q1');
    selectDropdownOption(
      root,
      '任务甲',
      'quad',
      '[data-tend-cell-menu="quadrant"]',
      '[data-tend-quadrant-option="Q2"]',
    );
    expect(bundle.updateCalls).toHaveLength(2);
    expect(quadCell.textContent).toContain('Q2');

    // 先失败的较旧请求不能把较新的 Q2 回退成初始 Q4。
    bundle.updateCalls[0]!.deferred.reject(new Error('旧请求失败'));
    await flush();
    expect(rowByTitle(root, '任务甲')).toBe(row);
    expect(row.querySelector('td[data-col="quad"]')?.textContent).toContain('Q2');

    const updated: Task = { ...task, quadrant: 'Q2' };
    bundle.updateCalls[1]!.deferred.resolve(updated);
    await flush();
    expect(rowByTitle(root, '任务甲')).toBe(row);
    expect(row.querySelector('td[data-col="quad"]')?.textContent).toContain('Q2');
  });
});

describe('0.8.0 Part 2 · P1 轻量浮层容器', () => {
  it('单元格与工具栏下拉挂载到 .ot-popover-overlay：滚动容器之外、主题作用域之内、卸载清理', async () => {
    const { root } = await mountReal();
    const scrollWrapper = root.querySelector<HTMLElement>('.ot-left')!;
    const tableRoot = root.querySelector<HTMLElement>('.tend-table-view')!;

    cellAt(root, '无日期任务', 'status').click();
    const cellMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="status"]')!;
    expect(cellMenu).not.toBeNull();
    const overlay = root.querySelector<HTMLElement>('.ot-popover-overlay')!;
    expect(overlay).not.toBeNull();
    expect(cellMenu.parentElement).toBe(overlay);
    expect(overlay.parentElement).toBe(tableRoot);
    expect(overlay.closest('.ot-left')).toBeNull();
    expect(scrollWrapper.contains(cellMenu)).toBe(false);
    expect(cellMenu.closest('.tend-root')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    const toolMenu = root.querySelector<HTMLElement>('[data-tend-group-menu="group"]')!;
    expect(toolMenu).not.toBeNull();
    expect(toolMenu.parentElement).toBe(overlay);
    expect(toolMenu.closest('.tend-root')).not.toBeNull();

    const spy = vi.spyOn(HTMLTableSectionElement.prototype, 'querySelectorAll');
    // 打开下拉不做整表扫行 / 焦点遍历。
    cellAt(root, '无日期任务', 'quad').click();
    expect(root.querySelector('[data-tend-cell-menu="quadrant"]')).not.toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    shell!.destroy();
    shell = null;
    expect(document.querySelector('.ot-popover-overlay')).toBeNull();
    expect(root.isConnected).toBe(false);
  });
});

describe('0.8.0 Part 2 · P2 快照版本化模型缓存', () => {
  const fakeTasks = (): Task[] => [
    makeTask({ id: 'a', title: 'Alpha', quadrant: 'Q1', status: 'open' }),
    makeTask({ id: 'b', title: 'Bravo', quadrant: 'Q2', status: 'done', completedAt: TODAY }),
  ];

  it('computeSubtaskProgress 按 snapshotVersion + optimisticRev 命中并失效', () => {
    const cache = new TableModelCache();
    const tasks = fakeTasks();
    const first = cache.subtaskProgress(tasks, 1, 0);
    expect(cache.stats.subtaskMisses).toBe(1);
    expect(cache.stats.subtaskHits).toBe(0);
    const second = cache.subtaskProgress(tasks, 1, 0);
    expect(second).toBe(first);
    expect(cache.stats.subtaskHits).toBe(1);

    cache.subtaskProgress(tasks, 1, 1);
    expect(cache.stats.subtaskMisses).toBe(2);
    cache.subtaskProgress(tasks, 2, 1);
    expect(cache.stats.subtaskMisses).toBe(3);
    // 无 snapshotVersion 时不缓存（测试替身 / 旧宿主安全回退）。
    cache.subtaskProgress(tasks, undefined, 0);
    cache.subtaskProgress(tasks, undefined, 0);
    expect(cache.stats.subtaskMisses).toBe(5);
    expect(cache.stats.subtaskHits).toBe(1);
  });

  it('buildTableGroups 按 snapshotVersion + optimisticRev + 筛选/分组/排序签名命中并失效', () => {
    const cache = new TableModelCache();
    const tasks = fakeTasks();
    const options = {
      filter: 'all' as const,
      groupBy: 'none' as const,
      sort: 'title' as const,
      sortDir: 1 as const,
      query: '',
      today: TODAY,
    };
    const first = cache.tableGroups(tasks, options, 3, 0);
    expect(cache.stats.groupsMisses).toBe(1);
    const second = cache.tableGroups(tasks, options, 3, 0);
    expect(second).toBe(first);
    expect(cache.stats.groupsHits).toBe(1);

    // 视图签名变化（筛选 / 搜索 / 分组 / 排序）
    cache.tableGroups(tasks, { ...options, filter: 'done' }, 3, 0);
    cache.tableGroups(tasks, { ...options, query: 'alp' }, 3, 0);
    cache.tableGroups(tasks, { ...options, groupBy: 'quadrant' }, 3, 0);
    cache.tableGroups(tasks, { ...options, sort: 'due' }, 3, 0);
    expect(cache.stats.groupsMisses).toBe(5);
    expect(cache.stats.groupsHits).toBe(1);

    // 乐观版本 / 快照版本变化均失效
    cache.tableGroups(tasks, options, 3, 1);
    cache.tableGroups(tasks, options, 4, 1);
    expect(cache.stats.groupsMisses).toBe(7);
    expect(cache.stats.groupsHits).toBe(1);
  });

  it('视图内切换行高 / 列显隐复用同一缓存（命中），切换筛选签名失效', async () => {
    const { root, repo: instance } = await mountReal();
    const cache = getTableModelCache(instance);
    cache.resetStats();

    root.querySelector<HTMLButtonElement>('[data-tend-table-density]')!.click();
    expect(cache.stats.subtaskHits).toBeGreaterThanOrEqual(1);
    expect(cache.stats.groupsHits).toBeGreaterThanOrEqual(1);

    root.querySelector<HTMLButtonElement>('[data-tend-table-columns]')!.click();
    const descToggle = root.querySelector<HTMLInputElement>('[data-col-toggle="desc"]')!;
    descToggle.click();
    expect(cache.stats.groupsHits).toBeGreaterThanOrEqual(2);

    const missesBefore = cache.stats.groupsMisses;
    root.querySelector<HTMLButtonElement>('[data-tend-table-chip="done"]')!.click();
    expect(cache.stats.groupsMisses).toBe(missesBefore + 1);
  });

  it('重新打开未变更数据的任务表复用同一仓库缓存', async () => {
    const { repo: instance } = await mountReal();
    const cache = getTableModelCache(instance);
    cache.resetStats();

    shell!.destroy();
    shell = null;
    container?.remove();
    container = null;

    const nextContainer = createDiv();
    container = nextContainer;
    document.body.appendChild(nextContainer);
    shell = mountTendShell({
      container: nextContainer,
      host: createHost(instance),
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    await flush();
    expect(cache.stats.subtaskHits).toBeGreaterThanOrEqual(1);
    expect(cache.stats.groupsHits).toBeGreaterThanOrEqual(1);
  });
});
