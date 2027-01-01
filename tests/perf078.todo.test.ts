// @vitest-environment jsdom
/**
 * 0.8.0 待办清单性能回归：
 * - 首次打开 / 切回标签页仅构建 1 帧（完整快照签名后续 refresh 不重绘）；
 * - 每个分区首屏最多 60 行 + 「加载更多」按 60 行追加，不重建已渲染行；
 * - 搜索 locateTask 自动展开超过首屏分块的批次并高亮聚焦；
 * - 列表级事件委托覆盖初始行与加载更多行上的勾选 / 编辑 / 删除 / 键盘 / 拖拽；
 * - buildProjectLookup 与 resolveProject 语义等价且大列表查询仍是 O(1)。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { Project } from '../src/model/types';
import { buildProjectLookup, resolveProject } from '../src/model/todo';
import { clearTaskLocate, requestTaskLocate } from '../src/model/locate';
import { t } from '../src/i18n';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';
const PROJECT_FILE: Record<string, string> = {
  'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
---
晨间工作台
`,
};

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  return {
    settings,
    repository: null as never,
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

async function flush(times = 8): Promise<void> {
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

function inboxFiles(lines: readonly string[]): Record<string, string> {
  return {
    [INBOX]: `# 收件箱\n\n${lines.join('\n')}\n`,
    ...PROJECT_FILE,
  };
}

function pad(index: number): string {
  return String(index).padStart(4, '0');
}

function qbox(root: HTMLElement, quadrant: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-tend-quadrant="${quadrant}"].tend-todo-q`)!;
}

function listOf(root: HTMLElement, key: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-tend-list="${key}"]`)!;
}

function rowsIn(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>('.tend-todo-task')];
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
    (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === title,
  );
  expect(row, title).toBeDefined();
  return row!;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let repo: MarkdownTendRepository | null = null;

async function createRepo(
  files: Record<string, string>,
): Promise<{ repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort(files);
  const instance = new MarkdownTendRepository({ port, now: () => NOW });
  await instance.initialize();
  // 预热项目快照缓存，模拟启动时任务与项目快照都已就绪的挂载路径。
  await instance.listProjects();
  repo = instance;
  return { repo: instance, port };
}

function mountRepo(
  instance: MarkdownTendRepository,
  options: { initialView?: 'todo' | 'table' } = {},
): { shell: TendShell; root: HTMLElement } {
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = instance;
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: options.initialView ?? 'todo',
    attention: false,
  });
  return { shell, root: shell.root };
}

async function mountTodo(
  files: Record<string, string>,
  options: { flushAfter?: boolean; initialView?: 'todo' | 'table' } = {},
): Promise<{ shell: TendShell; root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const created = await createRepo(files);
  const mounted = mountRepo(created.repo, options);
  if (options.flushAfter !== false) await flush();
  return { ...mounted, ...created };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  repo?.dispose();
  repo = null;
  clearTaskLocate();
  document.body.innerHTML = '';
  document.querySelectorAll('.tend-modal').forEach((node) => node.remove());
});

describe('0.8.0 待办清单 T1 首次打开不双绘', () => {
  it('首次挂载有完整快照时，紧随的 refresh 数据未变不重建任务行', async () => {
    const { root } = await mountTodo(
      inboxFiles([
        '- [ ] 任务 0001 #Q1 #项目/晨间工作台',
        '- [ ] 任务 0002 #Q2',
        '- [ ] 未分类任务',
      ]),
      { flushAfter: false },
    );
    const firstRow = listOf(root, 'Q1').querySelector<HTMLElement>('.tend-todo-task');
    expect(firstRow).not.toBeNull();
    await flush();
    const afterRefresh = listOf(root, 'Q1').querySelector<HTMLElement>('.tend-todo-task');
    expect(afterRefresh).toBe(firstRow);
    expect(rowByTitle(root, '任务 0001').querySelector('.tend-todo-pill-project')?.textContent).toBe(
      '晨间工作台',
    );
  });

  it('切到别的视图再切回待办标签页，同样只画一帧', async () => {
    const { root } = await mountTodo(
      inboxFiles(['- [ ] 任务 0001 #Q1', '- [ ] 任务 0002 #Q1']),
    );
    shell!.setView('table');
    await flush();
    shell!.setView('todo');
    const returnedFirst = listOf(root, 'Q1').querySelector<HTMLElement>('.tend-todo-task');
    expect(returnedFirst).not.toBeNull();
    await flush();
    expect(listOf(root, 'Q1').querySelector<HTMLElement>('.tend-todo-task')).toBe(returnedFirst);
  });
});

describe('0.8.0 待办清单分块首屏与加载更多', () => {
  it('四象限与待分配每区首屏 60 行，加载更多只追加下一批且标题计数保持全量准确', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 150; index += 1) {
      lines.push(`- [ ] Q1 任务 ${pad(index)} #Q1`);
    }
    for (let index = 0; index < 80; index += 1) {
      lines.push(`- [ ] 待分配 ${pad(index)}`);
    }
    const { root } = await mountTodo(inboxFiles(lines));
    const q1List = listOf(root, 'Q1');
    const unassignedList = listOf(root, 'none');
    expect(rowsIn(q1List)).toHaveLength(60);
    expect(rowsIn(unassignedList)).toHaveLength(60);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('150');
    expect(
      root.querySelector('[data-tend-unassigned] .tend-todo-qcount')?.textContent,
    ).toBe('80');

    const firstQ1Row = rowsIn(q1List)[0];
    const lastFirstChunkRow = rowsIn(q1List)[59];
    const q1More = q1List.querySelector<HTMLButtonElement>('[data-tend-load-more="Q1"]')!;
    expect(q1More.textContent).toBe(t('todo.loadMore', { count: 90 }));
    q1More.click();
    expect(rowsIn(q1List)).toHaveLength(120);
    expect(rowsIn(q1List)[0]).toBe(firstQ1Row);
    expect(rowsIn(q1List)[59]).toBe(lastFirstChunkRow);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('150');
    const q1MoreNext = q1List.querySelector<HTMLButtonElement>('[data-tend-load-more="Q1"]')!;
    expect(q1MoreNext.textContent).toBe(t('todo.loadMore', { count: 30 }));
    q1MoreNext.click();
    expect(rowsIn(q1List)).toHaveLength(150);
    expect(q1List.querySelector('[data-tend-load-more="Q1"]')).toBeNull();
    // 其它分区不受影响，仍保持自己的首屏分块。
    expect(rowsIn(unassignedList)).toHaveLength(60);

    const unassignedMore = unassignedList.querySelector<HTMLButtonElement>(
      '[data-tend-load-more="unassigned"]',
    )!;
    expect(unassignedMore.textContent).toBe(t('todo.loadMore', { count: 20 }));
    unassignedMore.click();
    expect(rowsIn(unassignedList)).toHaveLength(80);
    expect(unassignedList.querySelector('[data-tend-load-more="unassigned"]')).toBeNull();
    expect(
      root.querySelector('[data-tend-unassigned] .tend-todo-qcount')?.textContent,
    ).toBe('80');
  });

  it('智能列表首屏 60 行、加载更多追加、计数全量准确，切换列表后重置分块', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 130; index += 1) {
      lines.push(`- [ ] 收件箱任务 ${pad(index)}`);
    }
    const { root } = await mountTodo(inboxFiles(lines));
    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="inbox"]')!.click();
    const smartList = root.querySelector<HTMLElement>('.tend-todo-smartlist')!;
    expect(rowsIn(smartList)).toHaveLength(60);
    expect(root.querySelector('.tend-todo-smartcount')?.textContent).toBe(
      t('todo.count.items', { count: 130 }),
    );
    const firstRow = rowsIn(smartList)[0];
    smartList.querySelector<HTMLButtonElement>('[data-tend-load-more="smart"]')!.click();
    expect(rowsIn(smartList)).toHaveLength(120);
    expect(rowsIn(smartList)[0]).toBe(firstRow);
    expect(
      smartList.querySelector('[data-tend-load-more="smart"]')?.textContent,
    ).toBe(t('todo.loadMore', { count: 10 }));
    smartList.querySelector<HTMLButtonElement>('[data-tend-load-more="smart"]')!.click();
    expect(rowsIn(smartList)).toHaveLength(130);
    expect(smartList.querySelector('[data-tend-load-more="smart"]')).toBeNull();
    expect(root.querySelector('.tend-todo-smartcount')?.textContent).toBe(
      t('todo.count.items', { count: 130 }),
    );

    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="today"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="inbox"]')!.click();
    expect(rowsIn(smartList)).toHaveLength(60);
  });
});

describe('0.8.0 待办清单 locateTask 跨分块定位', () => {
  it('四象限目标在 60 行之后时自动展开分区、追加缺失行并高亮聚焦', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 150; index += 1) {
      lines.push(`- [ ] 定位任务 ${pad(index)} #Q1`);
    }
    const created = await createRepo(inboxFiles(lines));
    const tasks = await created.repo.listTasks();
    const target = tasks[125];
    requestTaskLocate(target.id);
    const { root } = mountRepo(created.repo);
    await flush();
    await waitFor(
      () =>
        root.querySelector<HTMLElement>(
          `.tend-todo-task-located[data-tend-task="${target.id}"]`,
        ) !== null,
    );
    const located = root.querySelector<HTMLElement>(
      `.tend-todo-task-located[data-tend-task="${target.id}"]`,
    );
    expect(located).not.toBeNull();
    expect(located!.querySelector('.tend-todo-tasktitle')?.textContent).toBe(target.title);
    expect(rowsIn(listOf(root, 'Q1')).length).toBeGreaterThanOrEqual(126);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('150');
  });

  it('智能列表目标在当前桶的分块之后时同样自动展开并定位', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 130; index += 1) {
      lines.push(`- [ ] 智能定位 ${pad(index)}`);
    }
    const { root, repo: instance } = await mountTodo(inboxFiles(lines));
    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="inbox"]')!.click();
    const smartList = root.querySelector<HTMLElement>('.tend-todo-smartlist')!;
    expect(rowsIn(smartList)).toHaveLength(60);
    const tasks = await instance.listTasks();
    const target = tasks[120];
    requestTaskLocate(target.id);
    const located = root.querySelector<HTMLElement>(
      `.tend-todo-task-located[data-tend-task="${target.id}"]`,
    );
    expect(located).not.toBeNull();
    expect(located!.querySelector('.tend-todo-tasktitle')?.textContent).toBe(target.title);
    expect(rowsIn(smartList).length).toBeGreaterThanOrEqual(121);
  });
});

describe('0.8.0 待办清单事件委托与追加行交互', () => {
  it('初始行与加载更多追加行的勾选 / 键盘 / 编辑 / 删除仍正常，且展开上限保留', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 70; index += 1) {
      lines.push(`- [ ] 交互任务 ${pad(index)} #Q1`);
    }
    const { root, port } = await mountTodo(inboxFiles(lines));
    const q1List = listOf(root, 'Q1');
    expect(rowsIn(q1List)).toHaveLength(60);
    q1List.querySelector<HTMLButtonElement>('[data-tend-load-more="Q1"]')!.click();
    expect(rowsIn(q1List)).toHaveLength(70);

    // 初始行：复选框写回
    rowByTitle(root, '交互任务 0000')
      .querySelector<HTMLButtonElement>('.tend-todo-cb')!
      .click();
    await flush();
    expect(port.peek(INBOX)).toContain('- [x] 交互任务 0000');

    // 加载更多追加行：复选框写回
    rowByTitle(root, '交互任务 0065')
      .querySelector<HTMLButtonElement>('.tend-todo-cb')!
      .click();
    await flush();
    expect(port.peek(INBOX)).toContain('- [x] 交互任务 0065');

    // 加载更多追加行：空格键切换一次（不会重复切换）
    const keyboardRow = rowByTitle(root, '交互任务 0066');
    keyboardRow.focus();
    keyboardRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await flush();
    expect(port.peek(INBOX)).toContain('- [x] 交互任务 0066');
    expect(port.peek(INBOX)!.match(/- \[x\] 交互任务 0066/g)).toHaveLength(1);

    // 加载更多追加行：编辑按钮打开共用编辑器且不误触完成切换
    rowByTitle(root, '交互任务 0067')
      .querySelector<HTMLButtonElement>('.tend-todo-edit')!
      .click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    expect(
      modal!.querySelector<HTMLInputElement>('[data-tend-field="title"]')?.value,
    ).toBe('交互任务 0067');
    modal!.querySelector<HTMLElement>('.tend-modal-x')!.click();
    await flush();
    expect(port.peek(INBOX)).toContain('- [ ] 交互任务 0067');

    // 加载更多追加行：删除二确认后只移除该行，展开后的 120 行上限仍保留
    rowByTitle(root, '交互任务 0069')
      .querySelector<HTMLButtonElement>('.tend-todo-delete')!
      .click();
    await flush();
    document.querySelector<HTMLButtonElement>('.tend-modal .tend-modal-btn-danger')!.click();
    await flush();
    expect(port.peek(INBOX)).not.toContain('交互任务 0069');
    expect(rowsIn(q1List)).toHaveLength(69);
  });

  it('拖拽委托覆盖初始行与加载更多行，并保持待分区的拖拽写回', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 70; index += 1) {
      lines.push(`- [ ] 拖拽任务 ${pad(index)} #Q1`);
    }
    const { root, port } = await mountTodo(inboxFiles(lines));
    const drag = (row: HTMLElement, target: HTMLElement): void => {
      const dataTransfer = {
        data: {} as Record<string, string>,
        effectAllowed: 'all',
        dropEffect: 'none',
        setData(type: string, value: string) {
          this.data[type] = value;
        },
        getData(type: string) {
          return this.data[type] ?? '';
        },
      };
      row.dispatchEvent(
        Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }),
      );
      target.dispatchEvent(
        Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), {
          dataTransfer,
        }),
      );
      target.dispatchEvent(
        Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
          dataTransfer,
        }),
      );
    };

    // 初始行拖到 Q4
    drag(rowByTitle(root, '拖拽任务 0000'), qbox(root, 'Q4'));
    await flush();
    const movedInitial = port
      .peek(INBOX)!
      .split('\n')
      .find((line) => line.includes('拖拽任务 0000'))!;
    expect(movedInitial).toContain('#Q4');
    expect(movedInitial).not.toContain('#Q1');
    expect(rowsIn(qbox(root, 'Q4'))).toHaveLength(1);

    // 加载更多后的新行拖回待分配
    const q1List = listOf(root, 'Q1');
    q1List.querySelector<HTMLButtonElement>('[data-tend-load-more="Q1"]')!.click();
    expect(rowsIn(q1List)).toHaveLength(69);
    drag(rowByTitle(root, '拖拽任务 0065'), root.querySelector<HTMLElement>('[data-tend-unassigned]')!);
    await flush();
    const movedLoaded = port
      .peek(INBOX)!
      .split('\n')
      .find((line) => line.includes('拖拽任务 0065'))!;
    expect(movedLoaded).not.toMatch(/#Q[1-4]/);
    expect(
      root
        .querySelector('[data-tend-unassigned]')
        ?.textContent,
    ).toContain('拖拽任务 0065');
  });

  it('待分配分区加载更多后的新行也能拖进象限', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 70; index += 1) {
      lines.push(`- [ ] 待分配拖拽 ${pad(index)}`);
    }
    const { root, port } = await mountTodo(inboxFiles(lines));
    const unassignedList = listOf(root, 'none');
    unassignedList.querySelector<HTMLButtonElement>('[data-tend-load-more="unassigned"]')!.click();
    expect(rowsIn(unassignedList)).toHaveLength(70);
    const row = rowByTitle(root, '待分配拖拽 0069');
    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'all',
      dropEffect: 'none',
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };
    row.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }));
    const target = qbox(root, 'Q2');
    target.dispatchEvent(
      Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer }),
    );
    target.dispatchEvent(
      Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }),
    );
    await flush();
    const moved = port
      .peek(INBOX)!
      .split('\n')
      .find((line) => line.includes('待分配拖拽 0069'))!;
    expect(moved).toContain('#Q2');
    expect(rowsIn(qbox(root, 'Q2')).map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent)).toContain(
      '待分配拖拽 0069',
    );
  });
});

describe('0.8.0 buildProjectLookup', () => {
  const projects: Project[] = [
    {
      id: 'p1',
      filePath: 'Tend/项目/Alpha.md',
      name: 'Alpha Project',
      slug: 'alpha',
      status: 'active',
    },
    {
      id: 'p2',
      filePath: 'Tend/项目/Beta.md',
      name: '  Beta  ',
      slug: 'beta',
      status: 'active',
    },
    {
      // id 与 p1 的 slug 相同，但索引更靠后：必须仍取最早的 p1。
      id: 'alpha',
      filePath: 'Tend/项目/Dup.md',
      name: 'Alpha',
      slug: 'gamma',
      status: 'active',
    },
    {
      // 与 p2 重复 filePath，取最早的 p2。
      id: 'p4',
      filePath: 'Tend/项目/Beta.md',
      name: 'Beta Two',
      slug: 'beta2',
      status: 'active',
    },
    {
      id: 'p5',
      filePath: 'Tend/项目/Mixed.md',
      name: '混合项目',
      slug: 'MixedSlug',
      status: 'active',
    },
  ];

  it('与 resolveProject 结果逐项一致（精确 id / 路径、大小写、#项目/、最早项）', () => {
    const lookup = buildProjectLookup(projects);
    const references = new Set<string>(['', '   ', '#', '#项目/', 'missing', '  missing  ']);
    for (const project of projects) {
      for (const raw of [project.id, project.filePath, project.name, project.slug, project.name.trim()]) {
        references.add(raw);
        references.add(`#${raw}`);
        references.add(`#项目/${raw}`);
        references.add(raw.toUpperCase());
        references.add(raw.toLowerCase());
        references.add(`  ${raw}  `);
      }
    }
    for (const reference of references) {
      expect(lookup(reference), reference).toBe(resolveProject(projects, reference));
    }
    expect(lookup(undefined)).toBeUndefined();
    expect(lookup('alpha')).toBe(projects[0]);
    expect(lookup('P4')).toBeUndefined();
    expect(lookup('p4')).toBe(projects[3]);
  });

  it('3000 个项目列表上重复查询耗时保持线性可忽略（O(1) 查表）', () => {
    const big: Project[] = Array.from({ length: 3000 }, (_, index) => ({
      id: `project-${index}`,
      filePath: `Tend/项目/项目-${index}.md`,
      name: `项目 ${index}`,
      slug: `slug-${index}`,
      status: 'active' as const,
    }));
    const lookup = buildProjectLookup(big);
    const started = performance.now();
    let hits = 0;
    for (let index = 0; index < 20000; index += 1) {
      const project = lookup(`slug-${index % 3000}`);
      if (project) hits += 1;
    }
    const elapsed = performance.now() - started;
    expect(hits).toBe(20000);
    expect(lookup('slug-2999')?.id).toBe('project-2999');
    expect(lookup('missing-slug')).toBeUndefined();
    expect(elapsed).toBeLessThan(500);
  });
});
