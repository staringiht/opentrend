// @vitest-environment jsdom
/**
 * 四象限标题控制按钮：最小化 / 最大化、隐藏 / 显示已完成任务。
 *
 * 覆盖：
 * - 四个象限标题各有两个按钮，待分配列没有；
 * - 默认显示已完成，按钮位于计数右侧且带 12 语言可访问名称 / 提示；
 * - 折叠只折叠当前象限，标题行保留，仍可拖入任务；
 * - 隐藏已完成按象限独立生效，不影响其他象限与未完成计数；
 * - 设置持久化到宿主并在重开后恢复，非法值回落默认；
 * - 无专用宿主 setter 时回退到 settings + saveSettings。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { Quadrant } from '../src/model/types';
import { t } from '../src/i18n';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] Q1 未完成 #Q1
- [x] Q1 已完成 #Q1 ✅ 2026-03-02
- [ ] Q2 未完成 #Q2
- [x] Q2 已完成 #Q2 ✅ 2026-03-02
- [ ] Q3 未完成 #Q3
- [ ] Q4 未完成 #Q4
- [ ] 未分类任务
`;

interface TestHost extends TendPluginHost {
  settings: TendSettings;
}

function createHost(
  overrides: Partial<TendSettings> = {},
  options: { withoutSetters?: boolean } = {},
): {
  host: TestHost;
  state: {
    collapsedWrites: Array<[Quadrant, boolean]>;
    hideWrites: Array<[Quadrant, boolean]>;
    saved: number;
  };
} {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: '0.6.7',
    ...overrides,
  };
  const listeners = new Set<(next: TendSettings) => void>();
  const state = {
    collapsedWrites: [] as Array<[Quadrant, boolean]>,
    hideWrites: [] as Array<[Quadrant, boolean]>,
    saved: 0,
  };
  const host: TestHost = {
    settings,
    repository: null as never,
    getVersion: () => '0.7.3',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async saveSettings() {
      state.saved += 1;
    },
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  if (!options.withoutSetters) {
    host.setTodoCollapsed = async (quadrant, collapsed) => {
      state.collapsedWrites.push([quadrant, collapsed]);
      host.settings = {
        ...host.settings,
        todoCollapsed: { ...host.settings.todoCollapsed, [quadrant]: collapsed },
      };
      listeners.forEach((listener) => listener(host.settings));
    };
    host.setTodoHideCompleted = async (quadrant, hidden) => {
      state.hideWrites.push([quadrant, hidden]);
      host.settings = {
        ...host.settings,
        todoHideCompleted: { ...host.settings.todoHideCompleted, [quadrant]: hidden },
      };
      listeners.forEach((listener) => listener(host.settings));
    };
  }
  return { host, state };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountTodo(
  {
    settings = {},
    withoutSetters = false,
  }: { settings?: Partial<TendSettings>; withoutSetters?: boolean } = {},
): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
  host: TestHost;
  state: {
    collapsedWrites: Array<[Quadrant, boolean]>;
    hideWrites: Array<[Quadrant, boolean]>;
    saved: number;
  };
}> {
  if (shell) {
    shell.destroy();
    shell = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  const port = new MemoryVaultPort({ [INBOX]: TASKS });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();

  container = createDiv();
  document.body.appendChild(container);
  const { host, state } = createHost(settings, { withoutSetters });
  (host as { repository: unknown }).repository = repo;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'todo',
  });
  await flush();
  return { shell, repo, port, root: shell.root, host, state };
}

function qbox(root: HTMLElement, quadrant: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-tend-quadrant="${quadrant}"].tend-todo-q`)!;
}

function unassignedBox(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-tend-unassigned]')!;
}

function tasksIn(root: HTMLElement, quadrant: string): HTMLElement[] {
  return [...qbox(root, quadrant).querySelectorAll<HTMLElement>('.tend-todo-task')];
}

function taskTitles(root: HTMLElement, quadrant: string): string[] {
  return tasksIn(root, quadrant).map(
    (row) => row.querySelector('.tend-todo-tasktitle')?.textContent ?? '',
  );
}

function collapseButton(root: HTMLElement, quadrant: string): HTMLButtonElement {
  return qbox(root, quadrant).querySelector<HTMLButtonElement>(
    `[data-tend-quadrant-collapse="${quadrant}"]`,
  )!;
}

function hideButton(root: HTMLElement, quadrant: string): HTMLButtonElement {
  return qbox(root, quadrant).querySelector<HTMLButtonElement>(
    `[data-tend-quadrant-hide-completed="${quadrant}"]`,
  )!;
}

function drag(row: HTMLElement, target: HTMLElement): void {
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
    Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer }),
  );
  target.dispatchEvent(
    Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }),
  );
}

function stubElementFromPoint(hit: Element | null): { restore(): void } {
  const doc = document as Document & {
    elementFromPoint?: (x: number, y: number) => Element | null;
  };
  const original = doc.elementFromPoint?.bind(doc);
  doc.elementFromPoint = () => hit;
  return {
    restore(): void {
      if (original) doc.elementFromPoint = original;
      else (doc as { elementFromPoint?: unknown }).elementFromPoint = undefined;
    },
  };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('四象限标题按钮', () => {
  it('四个象限标题各有最小化与隐藏已完成两个按钮，位于计数右侧；待分配列没有', async () => {
    const { root } = await mountTodo();
    for (const quadrant of ['Q1', 'Q2', 'Q3', 'Q4']) {
      const header = qbox(root, quadrant).querySelector<HTMLElement>('.tend-todo-qhead')!;
      const buttons = [...header.querySelectorAll<HTMLButtonElement>('button')];
      expect(buttons, quadrant).toHaveLength(2);
      expect(buttons[0]).toBe(collapseButton(root, quadrant));
      expect(buttons[1]).toBe(hideButton(root, quadrant));
      const count = header.querySelector<HTMLElement>('.tend-todo-qcount')!;
      const actions = header.querySelector<HTMLElement>('.tend-todo-qactions')!;
      expect(count.nextElementSibling, quadrant).toBe(actions);
      expect(header.lastElementChild, quadrant).toBe(actions);
      expect(actions.querySelectorAll('button')).toHaveLength(2);
      for (const button of buttons) {
        expect(button.getAttribute('aria-label')?.trim(), quadrant).toBeTruthy();
        expect(button.getAttribute('title')?.trim(), quadrant).toBeTruthy();
      }
    }
    const unassignedHeader = unassignedBox(root).querySelector<HTMLElement>('.tend-todo-qhead')!;
    expect(unassignedHeader.querySelectorAll('button')).toHaveLength(0);
    expect(unassignedHeader.querySelector('.tend-todo-qactions')).toBeNull();
  });

  it('默认显示已完成，计数仍只算未完成，按钮文案随状态切换', async () => {
    const { root } = await mountTodo();
    expect(taskTitles(root, 'Q1')).toEqual(['Q1 未完成', 'Q1 已完成']);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('1');

    expect(collapseButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.minimizeQuadrant'),
    );
    expect(collapseButton(root, 'Q1').getAttribute('title')).toBe(
      t('todo.action.minimizeQuadrant'),
    );
    expect(collapseButton(root, 'Q1').getAttribute('aria-expanded')).toBe('true');
    expect(hideButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.hideCompleted'),
    );
    expect(hideButton(root, 'Q1').getAttribute('title')).toBe(t('todo.action.hideCompleted'));
    expect(hideButton(root, 'Q1').getAttribute('aria-pressed')).toBe('false');
  });

  it('最小化只折叠当前象限、保留标题行，再点恢复该面板', async () => {
    const { root } = await mountTodo();
    collapseButton(root, 'Q1').click();

    const q1 = qbox(root, 'Q1');
    expect(q1.classList.contains('tend-todo-q-collapsed')).toBe(true);
    expect(q1.getAttribute('data-tend-collapsed')).toBe('true');
    expect(q1.querySelector('.tend-todo-qhead')).not.toBeNull();
    expect(q1.querySelector('.tend-todo-qtitle')?.textContent).toBe('重要 · 紧急');
    expect(q1.querySelector<HTMLElement>('.tend-todo-list')?.hidden).toBe(true);
    expect(q1.querySelector<HTMLElement>('.tend-todo-qfoot')?.hidden).toBe(true);
    expect(q1.querySelector<HTMLElement>('.tend-todo-empty')?.hidden).toBe(true);
    expect(collapseButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.maximizeQuadrant'),
    );
    expect(collapseButton(root, 'Q1').getAttribute('title')).toBe(
      t('todo.action.maximizeQuadrant'),
    );
    expect(collapseButton(root, 'Q1').getAttribute('aria-expanded')).toBe('false');
    // 只影响 Q1，计数与已完成显隐不变
    expect(qbox(root, 'Q2').classList.contains('tend-todo-q-collapsed')).toBe(false);
    expect(qbox(root, 'Q2').querySelector<HTMLElement>('.tend-todo-list')?.hidden).toBe(false);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
    expect(taskTitles(root, 'Q1')).toEqual([]);

    collapseButton(root, 'Q1').click();
    expect(qbox(root, 'Q1').classList.contains('tend-todo-q-collapsed')).toBe(false);
    expect(qbox(root, 'Q1').querySelector<HTMLElement>('.tend-todo-list')?.hidden).toBe(false);
    expect(qbox(root, 'Q1').querySelector<HTMLElement>('.tend-todo-qfoot')?.hidden).toBe(false);
    expect(collapseButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.minimizeQuadrant'),
    );
    expect(taskTitles(root, 'Q1')).toEqual(['Q1 未完成', 'Q1 已完成']);
  });

  it('隐藏已完成仅作用于当前象限，不影响其他象限与未完成计数，再点恢复', async () => {
    const { root } = await mountTodo();
    hideButton(root, 'Q1').click();

    expect(taskTitles(root, 'Q1')).toEqual(['Q1 未完成']);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
    expect(hideButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.showCompleted'),
    );
    expect(hideButton(root, 'Q1').getAttribute('title')).toBe(t('todo.action.showCompleted'));
    expect(hideButton(root, 'Q1').getAttribute('aria-pressed')).toBe('true');
    // 其他象限仍显示已完成
    expect(taskTitles(root, 'Q2')).toEqual(['Q2 未完成', 'Q2 已完成']);

    // 再隐藏 Q2：两个象限各自独立
    hideButton(root, 'Q2').click();
    expect(taskTitles(root, 'Q2')).toEqual(['Q2 未完成']);
    // 恢复 Q1 不影响 Q2
    hideButton(root, 'Q1').click();
    expect(taskTitles(root, 'Q1')).toEqual(['Q1 未完成', 'Q1 已完成']);
    expect(taskTitles(root, 'Q2')).toEqual(['Q2 未完成']);
    expect(hideButton(root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.hideCompleted'),
    );
    expect(hideButton(root, 'Q2').getAttribute('aria-label')).toBe(
      t('todo.action.showCompleted'),
    );
    // 计数始终只算未完成
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
    expect(qbox(root, 'Q2').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
  });

  it('折叠后仍能把任务拖进该象限（合成拖放与指针拖拽）', async () => {
    const { root, port } = await mountTodo();
    collapseButton(root, 'Q2').click();
    expect(qbox(root, 'Q2').classList.contains('tend-todo-q-collapsed')).toBe(true);

    const row = tasksIn(root, 'Q1').find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === 'Q1 未完成',
    )!;
    drag(row, qbox(root, 'Q2'));
    await flush();
    const line = port.peek(INBOX)!.split('\n').find((item) => item.includes('Q1 未完成'))!;
    expect(line).toContain('#Q2');
    expect(line).not.toContain('#Q1');
    // 拖入后仍保持折叠状态
    expect(qbox(root, 'Q2').classList.contains('tend-todo-q-collapsed')).toBe(true);

    // 指针拖拽：落点只在折叠后的标题行内，也仍属于整个象限面板
    const source = tasksIn(root, 'Q1').find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === 'Q1 已完成',
    )!;
    const hit = qbox(root, 'Q2').querySelector<HTMLElement>('.tend-todo-qhead')!;
    const spy = stubElementFromPoint(hit);
    source.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
    );
    document.dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 40 }),
    );
    expect(qbox(root, 'Q2').classList.contains('tend-todo-q-drop')).toBe(true);
    document.dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }),
    );
    await flush();
    spy.restore();
    const moved = port.peek(INBOX)!.split('\n').find((item) => item.includes('Q1 已完成'))!;
    expect(moved).toContain('#Q2');
  });

  it('折叠与隐藏已完成按象限持久化，重开后恢复', async () => {
    const first = await mountTodo();
    collapseButton(first.root, 'Q1').click();
    hideButton(first.root, 'Q2').click();
    await flush();

    expect(first.state.collapsedWrites).toEqual([['Q1', true]]);
    expect(first.state.hideWrites).toEqual([['Q2', true]]);
    expect(first.host.settings.todoCollapsed).toEqual({
      Q1: true,
      Q2: false,
      Q3: false,
      Q4: false,
    });
    expect(first.host.settings.todoHideCompleted).toEqual({
      Q1: false,
      Q2: true,
      Q3: false,
      Q4: false,
    });

    // 模拟重启：用持久化后的设置重新挂载
    const persisted = first.host.settings;
    const second = await mountTodo({ settings: persisted });
    expect(qbox(second.root, 'Q1').classList.contains('tend-todo-q-collapsed')).toBe(true);
    expect(taskTitles(second.root, 'Q2')).toEqual(['Q2 未完成']);
    // Q1 未隐藏已完成，但折叠中不渲染列表；展开后仍应看到已完成
    expect(collapseButton(second.root, 'Q1').getAttribute('aria-label')).toBe(
      t('todo.action.maximizeQuadrant'),
    );
    collapseButton(second.root, 'Q1').click();
    expect(taskTitles(second.root, 'Q1')).toEqual(['Q1 未完成', 'Q1 已完成']);
  });

  it('非法持久化值按默认兜底：非法象限状态不折叠、不隐藏', async () => {
    const { root } = await mountTodo({
      settings: {
        todoCollapsed: { Q1: 'yes', Q2: false, Q3: true, Q4: null } as never,
        todoHideCompleted: ['Q1', 'Q2'] as never,
      },
    });
    expect(qbox(root, 'Q1').classList.contains('tend-todo-q-collapsed')).toBe(false);
    expect(qbox(root, 'Q2').classList.contains('tend-todo-q-collapsed')).toBe(false);
    expect(qbox(root, 'Q3').classList.contains('tend-todo-q-collapsed')).toBe(true);
    expect(qbox(root, 'Q4').classList.contains('tend-todo-q-collapsed')).toBe(false);
    expect(taskTitles(root, 'Q1')).toEqual(['Q1 未完成', 'Q1 已完成']);
    expect(taskTitles(root, 'Q2')).toEqual(['Q2 未完成', 'Q2 已完成']);
  });

  it('宿主没有专用 setter 时回退到 settings + saveSettings 持久化', async () => {
    const { root, host, state } = await mountTodo({ withoutSetters: true });
    collapseButton(root, 'Q1').click();
    hideButton(root, 'Q3').click();
    await flush();

    expect(host.settings.todoCollapsed.Q1).toBe(true);
    expect(host.settings.todoHideCompleted.Q3).toBe(true);
    expect(host.settings.todoCollapsed.Q2).toBe(false);
    expect(state.saved).toBeGreaterThanOrEqual(2);
    expect(qbox(root, 'Q1').classList.contains('tend-todo-q-collapsed')).toBe(true);
    expect(taskTitles(root, 'Q3')).toEqual(['Q3 未完成']);
  });
});
