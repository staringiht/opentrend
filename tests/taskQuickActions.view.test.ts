// @vitest-environment jsdom
/**
 * 0.8 任务行 Hover 快捷操作、专注计时胶囊与 ? 快捷键帮助。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 今日任务一 #Q1 ⏱ 45m ⏳ ${TODAY}
- [ ] 今日任务二 #Q2 ⏱ 30m ⏳ ${TODAY}
`;

const PROJECTS: Record<string, string> = {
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

function createHost() {
  const settings: TendSettings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  const listeners = new Set<(next: TendSettings) => void>();
  const state = { timerStatus: settings.timerStatus, addedSeconds: 0 };
  const host = {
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
    async setTimerStatus(status: TendSettings['timerStatus']) {
      state.timerStatus = status;
      host.settings = { ...host.settings, timerStatus: status };
      listeners.forEach((listener) => listener(host.settings));
    },
    async addTimerSeconds(seconds: number) {
      state.addedSeconds += seconds;
    },
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state,
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(view: 'day' | 'todo' | 'week' | 'home' = 'day'): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  host: ReturnType<typeof createHost>;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = repo;
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: view,
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, port, host };
}

function dayRow(root: HTMLElement, title: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
    (el) => el.querySelector('.tend-todo-tasktitle')?.textContent === title,
  );
  if (!row) throw new Error(`missing row ${title}`);
  return row;
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('0.8 任务行 Hover 快捷操作', () => {
  it('日待办行挂载 4 项快捷操作；改期 / 改象限 / 改项目 / 清空日期全部走 Repository', async () => {
    const { root, repo } = await mount('todo');
    let row = dayRow(root, '今日任务一');
    const id = row.getAttribute('data-tend-task')!;
    const actions = row.querySelector<HTMLElement>('.tend-row-actions')!;
    expect(actions.querySelectorAll('button')).toHaveLength(4);

    // 改期 → 明天
    actions.querySelector<HTMLButtonElement>('[data-tend-action="date"]')!.click();
    let menu = row.querySelector<HTMLElement>('[data-tend-action-menu]')!;
    expect(menu).not.toBeNull();
    menu.querySelector<HTMLButtonElement>('[data-tend-date-option="tomorrow"]')!.click();
    await flush();
    expect((await repo.listTasks()).find((task) => task.id === id)!.scheduledDate).toBe('2026-03-05');

    // 清空日期
    row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="date"]')!.click();
    row.querySelector<HTMLButtonElement>('[data-tend-date-option="clear"]')!.click();
    await flush();
    expect((await repo.listTasks()).find((task) => task.id === id)!.scheduledDate).toBeUndefined();

    // 改象限 → Q3
    row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="quadrant"]')!.click();
    row.querySelector<HTMLButtonElement>('[data-tend-quadrant-option="Q3"]')!.click();
    await flush();
    expect((await repo.listTasks()).find((task) => task.id === id)!.quadrant).toBe('Q3');

    // 改项目 → 晨间工作台
    row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="project"]')!.click();
    menu = row.querySelector<HTMLElement>('[data-tend-action-menu]')!;
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-project-option]')];
    expect(options.length).toBeGreaterThanOrEqual(2);
    const projectOption = options.find((option) => option.getAttribute('data-tend-project-option'));
    projectOption!.click();
    await flush();
    expect((await repo.listTasks()).find((task) => task.id === id)!.projectId).toBeTruthy();

    // 改回无项目
    row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="project"]')!.click();
    row.querySelector<HTMLButtonElement>('[data-tend-project-option=""]')!.click();
    await flush();
    expect((await repo.listTasks()).find((task) => task.id === id)!.projectId).toBeUndefined();
  });

  it('四类视图（今日焦点卡 / 日待办 / 待办清单 / 周待办）任务行均有快捷操作', async () => {
    for (const view of ['home', 'day', 'todo'] as const) {
      const { root } = await mount(view);
      const hostRow = root.querySelector<HTMLElement>('.tend-today-focus-row, .tend-day-task, .tend-todo-task');
      expect(hostRow, view).not.toBeNull();
      expect(hostRow!.querySelector('.tend-row-actions'), view).not.toBeNull();
      shell?.destroy();
      shell = null;
      container?.remove();
      container = null;
    }
    const { root: weekRoot } = await mount('week');
    const weekCard = weekRoot.querySelector<HTMLElement>('.tend-week-card');
    expect(weekCard).not.toBeNull();
    expect(weekCard!.querySelector('.tend-row-actions')).not.toBeNull();
  });

  it('靠近视口底边时三种子菜单向上翻转，空间充足时保持向下并在关闭时清理状态', async () => {
    const { root } = await mount('todo');
    type RectFn = (this: HTMLElement) => DOMRect;
    let rectOwner: object = HTMLElement.prototype;
    let originalRect: RectFn | undefined;
    for (;;) {
      const candidate: unknown = (rectOwner as { getBoundingClientRect?: unknown }).getBoundingClientRect;
      if (typeof candidate === 'function') {
        originalRect = candidate as RectFn;
        break;
      }
      const parent = Object.getPrototypeOf(rectOwner) as object | null;
      if (!parent) throw new Error('getBoundingClientRect missing');
      rectOwner = parent;
    }
    let rowTop = 300;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.classList.contains('tend-todo-task')) {
        return { x: 0, y: rowTop, left: 0, top: rowTop, right: 600, bottom: rowTop + 32, width: 600, height: 32, toJSON: () => ({}) };
      }
      if (this.classList.contains('tend-action-menu')) {
        return { x: 400, y: 0, left: 400, top: 0, right: 580, bottom: 150, width: 180, height: 150, toJSON: () => ({}) };
      }
      return originalRect.call(this);
    };
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    for (const kind of ['date', 'quadrant', 'project'] as const) {
      rowTop = 300;
      let row = dayRow(root, '今日任务一');
      row.querySelector<HTMLButtonElement>(`[data-tend-action="${kind}"]`)!.click();
      let menu = row.querySelector<HTMLElement>('[data-tend-action-menu]')!;
      expect(menu.classList.contains('tend-action-menu-up'), `${kind} 空间充足不应翻转`).toBe(false);
      expect(menu.style.maxHeight, `${kind} 空间充足不应限制高度`).toBe('');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(root.querySelector('.tend-action-menu')).toBeNull();

      rowTop = 730;
      row = dayRow(root, '今日任务一');
      row.querySelector<HTMLButtonElement>(`[data-tend-action="${kind}"]`)!.click();
      menu = row.querySelector<HTMLElement>('[data-tend-action-menu]')!;
      expect(menu.classList.contains('tend-action-menu-up'), `${kind} 底部应向上翻转`).toBe(true);
      expect(menu.style.maxHeight).toBe('');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(root.querySelector('.tend-action-menu')).toBeNull();
    }

    // 上下空间都不足时，翻转后仍限制最大高度并允许内部滚动，夹紧在视口内。
    Object.defineProperty(window, 'innerHeight', { value: 260, configurable: true });
    rowTop = 120;
    const row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="quadrant"]')!.click();
    const tightMenu = row.querySelector<HTMLElement>('[data-tend-action-menu]')!;
    expect(tightMenu.classList.contains('tend-action-menu-up')).toBe(true);
    expect(tightMenu.style.maxHeight).toBe('114px');
    expect(tightMenu.style.overflowY).toBe('auto');
    delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('.tend-action-menu')).toBeNull();
  });

  it('菜单支持 Esc 关闭，视图切换后彻底清理浮层', async () => {
    const { root } = await mount('todo');
    const row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="quadrant"]')!.click();
    expect(root.querySelector('.tend-action-menu')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('.tend-action-menu')).toBeNull();

    row.querySelector<HTMLButtonElement>('[data-tend-action="date"]')!.click();
    shell!.setView('day');
    await flush();
    expect(root.querySelector('.tend-action-menu')).toBeNull();
  });

  it('启动计时：顶栏胶囊实时显示任务名与时间，支持暂停 / 继续 / 结束并安全清理', async () => {
    const { root } = await mount('todo');
    const row = dayRow(root, '今日任务一');
    row.querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!.click();
    const capsule = root.querySelector<HTMLElement>('[data-tend-focus-timer]')!;
    expect(capsule.hidden).toBe(false);
    expect(capsule.textContent).toContain('⏱');
    expect(capsule.textContent).toContain('今日任务一');
    expect(capsule.getAttribute('title')).toBe('今日任务一');
    expect(capsule.getAttribute('aria-label')).toBe('今日任务一');
    expect(capsule.querySelector('[data-tend-timer-name]')?.getAttribute('title')).toBe('今日任务一');
    expect(capsule.querySelector('[data-tend-timer-clock]')?.textContent).toMatch(/^\d{2}:\d{2}$/);

    capsule.querySelector<HTMLButtonElement>('[data-tend-timer-pause]')!.click();
    expect(capsule.classList.contains('is-paused')).toBe(true);
    capsule.querySelector<HTMLButtonElement>('[data-tend-timer-pause]')!.click();
    expect(capsule.classList.contains('is-running')).toBe(true);
    capsule.querySelector<HTMLButtonElement>('[data-tend-timer-stop]')!.click();
    expect(capsule.hidden).toBe(true);
    expect(row.querySelector('[data-tend-action="timer"]')?.classList.contains('tend-on')).toBe(false);

    // 再次启动后销毁壳层：胶囊节点移除且不再残留。
    dayRow(root, '今日任务二').querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!.click();
    expect(root.querySelector<HTMLElement>('[data-tend-focus-timer]')!.hidden).toBe(false);
    shell!.destroy();
    shell = null;
    expect(root.querySelector('[data-tend-focus-timer]')).toBeNull();
  });
});

describe('0.8 ? 快捷键帮助弹框', () => {
  it('按 ? 打开分组帮助，Esc 关闭；输入框聚焦时不触发；顶栏轻入口可打开', async () => {
    const { root } = await mount('todo');
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(root.querySelector('.tend-help-modal')).toBeNull();
    input.blur();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    const modal = root.querySelector<HTMLElement>('.tend-help-modal');
    expect(modal).not.toBeNull();
    expect(modal!.textContent).toContain('快捷键');
    expect(modal!.textContent).toContain('全局');
    expect(modal!.textContent).toContain('视图切换');
    expect(modal!.textContent).toContain('任务快捷操作');
    expect(modal!.querySelectorAll('.tend-help-group')).toHaveLength(3);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('.tend-help-modal')).toBeNull();

    root.querySelector<HTMLButtonElement>('[data-tend-shortcut-help]')!.click();
    expect(root.querySelector('.tend-help-modal')).not.toBeNull();
  });
});
