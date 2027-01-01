// @vitest-environment jsdom
/**
 * Dashboard 交互（0.7）：悬停浮层与双击跳转。
 *
 * 锁住：浮层内容按块展示、空状态不空白、任务定位到任务表、统计 / 象限 / 图表 /
 * 项目 / 便签一次性跳转不改写 todoList 设置，以及原有单击 / 时间线双击行为。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const PROJECT_PATH = 'Tend/项目/发布计划.md';
const INBOX_PATH = 'Tend/收件箱.md';

const PROJECT = `---
tend: project
name: 发布计划
tag: 发布计划
status: active
---

项目正文
`;

const PROJECT_TASKS = `# 发布计划

- [ ] 逾期任务 #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 90m
- [ ] 今日到期任务 #Q1 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-15
- [ ] 今日计划任务 #Q2 #项目/发布计划 ⏳ 2026-12-15
- [x] 本周完成任务 #Q3 #项目/发布计划 ✅ 2026-12-14
- [x] 今天完成另一项 #Q3 #项目/发布计划 ✅ 2026-12-15
- [ ] 未来任务 #Q2 #项目/发布计划 ⏳ 2026-12-18 📅 2026-12-20
- [ ] 仅计划日任务 #Q2 #项目/发布计划 ⏳ 2026-12-18
- [ ] 无日期任务 #Q4
- [x] 上月完成任务 #Q2 #项目/发布计划 ✅ 2026-11-30
`;

const INBOX = `# 收件箱

- [ ] 收件箱任务 #Q2
`;

const NOTE_TODAY = `---
tend: note
date: 2026-12-15
start: 08:40
duration: 45
color: sand
---

晨间便签
先核对首页统计。
`;

function createHost(): TendPluginHost & {
  settings: TendSettings;
  setTodoList: ReturnType<typeof vi.fn>;
} {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.13' };
  const listeners = new Set<(next: TendSettings) => void>();
  const setTodoList = vi.fn(async (list: TendSettings['todoList']) => {
    settings.todoList = list;
  });
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.13',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    setTodoList,
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountDashboard(): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  host: ReturnType<typeof createHost>;
}> {
  const port = new MemoryVaultPort({
    [PROJECT_PATH]: PROJECT,
    'Tend/任务/发布计划.md': PROJECT_TASKS,
    [INBOX_PATH]: INBOX,
    'Tend/便签/2026-12-15-0840.md': NOTE_TODAY,
  });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = document.createElement('div');
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = repo;
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'dashboard',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, host };
}

function tip(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[role="tooltip"]')!;
}

function hover(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
}

function dblclick(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('Dashboard 悬停浮层', () => {
  it('进度 / 统计卡 / 任务 / 象限 / 图表 / 项目 / 接下来 7 天 / 便签各有内容', async () => {
    const { root } = await mountDashboard();
    const tooltip = tip(root);
    expect(tooltip.hidden).toBe(true);

    hover(root.querySelector<HTMLElement>('.hp[data-metric="month"]')!);
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('本月完成');
    expect(tooltip.textContent).toMatch(/2\s*\/\s*5/);
    expect(tooltip.textContent).toContain('40%');
    expect(tooltip.textContent).toContain('完成日');

    const overdueCard = root.querySelector<HTMLElement>('[data-tend-stat="overdue"]')!;
    hover(overdueCard);
    expect(tooltip.textContent).toContain('逾期');
    expect(tooltip.textContent).toContain('截止日早于今天');
    expect(tooltip.textContent).toContain('逾期任务');

    const noDateCard = root.querySelector<HTMLElement>('[data-tend-stat="noDate"]')!;
    hover(noDateCard);
    expect(tooltip.textContent).toContain('无日期任务');
    expect(tooltip.textContent).toContain('没有计划日和截止日');

    const taskRow = root.querySelector<HTMLElement>('.home-focus-row')!;
    hover(taskRow);
    expect(tooltip.textContent).toContain('逾期任务');
    expect(tooltip.textContent).toContain('项目：发布计划');
    expect(tooltip.textContent).toContain('计划日：2026-12-10');
    expect(tooltip.textContent).toContain('截止日：2026-12-13');
    expect(tooltip.textContent).toContain('原因：逾期 2 天');

    const noDateTask = root.querySelector<HTMLElement>('.hq.q4 li')!;
    hover(noDateTask);
    expect(tooltip.textContent).toContain('无日期任务');
    expect(tooltip.textContent).not.toContain('计划日：');
    expect(tooltip.textContent).not.toContain('截止日：');

    const quad = root.querySelector<HTMLElement>('.hq.q1')!;
    hover(quad.querySelector<HTMLElement>('.hq-name')!);
    expect(tooltip.textContent).toContain('Q1 · 重要 · 紧急');
    expect(tooltip.textContent).toContain('未完成数量：2');
    expect(tooltip.textContent).toContain('逾期任务');

    const bar = root.querySelector<HTMLElement>('.chart i[data-date="2026-12-14"]')!;
    expect(bar.getAttribute('title')).toBeNull();
    hover(bar);
    expect(tooltip.textContent).toContain('2026-12-14');
    expect(tooltip.textContent).toContain('完成数量：1');
    expect(tooltip.textContent).toContain('本周完成任务');

    const projectRow = root.querySelector<HTMLElement>('.prow')!;
    expect(projectRow.querySelector('.prow-name')?.getAttribute('title')).toBeNull();
    hover(projectRow.querySelector<HTMLElement>('.prow-name')!);
    expect(tooltip.textContent).toContain('发布计划');
    expect(tooltip.textContent).toContain('近 7 日完成数量：2');
    expect(tooltip.textContent).toContain('本周完成任务');

    const day = root.querySelector<HTMLElement>('.week-day[data-date="2026-12-18"]')!;
    hover(day);
    expect(tooltip.textContent).toContain('2026-12-18');
    expect(tooltip.textContent).toContain('星期');
    expect(tooltip.textContent).toContain('未来任务');

    const note = root.querySelector<HTMLElement>('.notes li')!;
    hover(note);
    expect(tooltip.textContent).toContain('08:40');
    expect(tooltip.textContent).toContain('晨间便签');
    expect(tooltip.textContent).toContain('先核对首页统计。');

    note.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.hidden).toBe(true);
  });

  it('空状态悬停也说明没有内容，不显示空白浮层', async () => {
    const { root } = await mountDashboard();
    const tooltip = tip(root);
    const emptyQuad = root.querySelector<HTMLElement>('.hq.q3')!;
    hover(emptyQuad.querySelector<HTMLElement>('.hq-name')!);
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('这里没有内容');

    const emptyDay = root.querySelector<HTMLElement>('.week-day[data-date="2026-12-15"]')!;
    hover(emptyDay);
    expect(tooltip.hidden).toBe(false);
    const dayCount = emptyDay.getAttribute('data-count');
    expect(dayCount).not.toBe('0'); // 今天有任务；换成无任务的一天
    const noneDay = [...root.querySelectorAll<HTMLElement>('.week-day')].find(
      (el) => el.getAttribute('data-count') === '0',
    )!;
    hover(noneDay);
    expect(tooltip.textContent).toContain('这里没有内容');
  });

  it('超过 5 条时最多列 5 条并写还剩几条', async () => {
    const { root, repo } = await mountDashboard();
    for (let i = 1; i <= 6; i++) {
      await repo.createTask({
        title: `额外无日期 ${i}`,
        quadrant: 'Q4',
        filePath: 'Tend/任务/发布计划.md',
      });
    }
    await flush();
    const tooltip = tip(root);
    const card = root.querySelector<HTMLElement>('[data-tend-stat="noDate"]')!;
    hover(card);
    const items = [...tooltip.querySelectorAll('.tend-dash-tip-list li')];
    expect(items).toHaveLength(5);
    expect(tooltip.textContent).toContain('还剩 3 条');
  });
});

describe('Dashboard 双击跳转', () => {
  it('任务双击打开任务表并定位标出该行', async () => {
    const { root } = await mountDashboard();
    const row = root.querySelector<HTMLElement>('.home-focus-row')!;
    const taskId = row.getAttribute('data-tend-task')!;
    dblclick(row);
    await flush();
    expect(shell!.currentView).toBe('table');
    const tr = root.querySelector<HTMLElement>(`tr[data-tend-task="${taskId}"]`);
    expect(tr).not.toBeNull();
    expect(tr!.classList.contains('tend-table-row-located')).toBe(true);
    const allChip = root.querySelector<HTMLButtonElement>('[data-tend-table-chip="all"]');
    expect(allChip?.classList.contains('is-active')).toBe(true);
    expect(allChip?.getAttribute('aria-pressed')).toBe('true');
    // 单击不跳转
  });

  it('统计卡双击进入待办对应列表且不改写 todoList 设置', async () => {
    const { root, host } = await mountDashboard();
    const card = root.querySelector<HTMLElement>('[data-tend-stat="overdue"]')!;
    dblclick(card);
    await flush();
    expect(shell!.currentView).toBe('todo');
    expect(root.querySelector('[data-tend-smart="overdue"]')).not.toBeNull();
    expect(root.querySelector('.tend-todo-listtab.tend-on')?.getAttribute('data-tend-todo-list')).toBe('overdue');
    expect(host.setTodoList.mock.calls).toHaveLength(0);
    expect(host.settings.todoList).toBe('quadrants');

    shell!.setView('dashboard');
    await flush();
    const inbox = root.querySelector<HTMLElement>('[data-tend-stat="inbox"]')!;
    dblclick(inbox);
    await flush();
    expect(root.querySelector('[data-tend-smart="inbox"]')).not.toBeNull();
    expect(host.setTodoList.mock.calls).toHaveLength(0);
  });

  it('四象限卡片双击打开四象限并滚动高亮目标象限', async () => {
    const { root } = await mountDashboard();
    const quad = root.querySelector<HTMLElement>('.hq.q3')!;
    dblclick(quad.querySelector<HTMLElement>('.hq-name')!);
    await flush();
    expect(shell!.currentView).toBe('todo');
    const target = root.querySelector<HTMLElement>('.tend-todo-q[data-tend-quadrant="Q3"]')!;
    expect(target).not.toBeNull();
    expect(target.classList.contains('tend-todo-q-located')).toBe(true);
  });

  it('本周 / 本月 / 本年完成双击打开任务表并筛选已完成', async () => {
    const { root } = await mountDashboard();
    dblclick(root.querySelector<HTMLElement>('[data-tend-stat="weekDone"]')!);
    await flush();
    expect(shell!.currentView).toBe('table');
    const doneChip = root.querySelector<HTMLButtonElement>('[data-tend-table-chip="done"]');
    expect(doneChip?.classList.contains('is-active')).toBe(true);
    expect(doneChip?.getAttribute('aria-pressed')).toBe('true');
    const rows = root.querySelectorAll<HTMLElement>('.ot-row');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.classList.contains('ot-done')).toBe(true);

    shell!.setView('dashboard');
    await flush();
    dblclick(root.querySelector<HTMLElement>('.hp[data-metric="year"]')!);
    await flush();
    expect(shell!.currentView).toBe('table');
    expect(
      root.querySelector<HTMLButtonElement>('[data-tend-table-chip="done"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('图表与接下来 7 天双击打开日历并落到那一天', async () => {
    const { root } = await mountDashboard();
    dblclick(root.querySelector<HTMLElement>('.chart i[data-date="2026-12-14"]')!);
    await flush();
    expect(shell!.currentView).toBe('calendar');
    expect(root.querySelector('[data-tend-calendar-view="day:2026-12-14"]')).not.toBeNull();
    expect(root.querySelector('[data-tend-calendar-daterange]')?.textContent).toContain(
      '2026-12-14 周一',
    );
    expect(root.querySelector('.tend-calendar-dayview')?.textContent).toContain('本周完成任务');

    shell!.setView('dashboard');
    await flush();
    dblclick(root.querySelector<HTMLElement>('.week-day[data-date="2026-12-18"]')!);
    await flush();
    expect(shell!.currentView).toBe('calendar');
    expect(root.querySelector('[data-tend-calendar-view="day:2026-12-18"]')).not.toBeNull();
    expect(root.querySelector('[data-tend-calendar-daterange]')?.textContent).toContain(
      '2026-12-18 周五',
    );
    const dayText = root.querySelector('.tend-calendar-dayview')?.textContent ?? '';
    expect(dayText).toContain('未来任务');
    expect(dayText).toContain('仅计划日任务');
  });

  it('按项目完成双击打开项目管理并选中项目', async () => {
    const { root } = await mountDashboard();
    dblclick(root.querySelector<HTMLElement>('.prow')!);
    await flush();
    expect(shell!.currentView).toBe('project');
    const selected = root.querySelector<HTMLElement>('.tend-pjcard.tend-on');
    expect(selected?.querySelector('.tend-pjcard-name')?.textContent).toBe('发布计划');
  });

  it('今日便签单击打开编辑，双击打开小便签并让便签可见；时间线便签双击不触发新建', async () => {
    const { root } = await mountDashboard();
    const item = root.querySelector<HTMLElement>('.notes.tend-notes-list li')!;
    item.click();
    expect(root.querySelector('.tend-modal .tend-modal-title')?.textContent).toBe('编辑便签');
    await flush();
    root.querySelector<HTMLButtonElement>('.tend-modal-x')!.click();

    const noteId = item.getAttribute('data-tend-note')!;
    dblclick(item);
    await flush();
    expect(shell!.currentView).toBe('home');
    expect(root.querySelector('.tend-modal')).toBeNull();
    const card = [...root.querySelectorAll<HTMLElement>('[data-tend-note]')].find(
      (el) => el.getAttribute('data-tend-note') === noteId,
    )!;
    expect(card.classList.contains('tend-note-located')).toBe(true);

    shell!.setView('dashboard');
    await flush();
    const sticky = root.querySelector<HTMLElement>('.tend-sticky')!;
    dblclick(sticky);
    await flush();
    expect(shell!.currentView).toBe('home');
    expect(root.querySelector('.tend-modal')).toBeNull();
  });

  it('今日清单勾选框双击不跳转，也不连点两次改乱状态', async () => {
    const { root, repo } = await mountDashboard();
    const row = [...root.querySelectorAll<HTMLElement>('.todo-row')].find((item) =>
      item.textContent?.includes('今日计划任务'),
    )!;
    const box = row.querySelector<HTMLButtonElement>('.box')!;
    box.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    box.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    dblclick(box);
    await flush();
    expect(shell!.currentView).toBe('dashboard');
    const updated = (await repo.listTasks()).find((item) => item.title === '今日计划任务');
    expect(updated?.status).toBe('done');
  });

  it('时间线空白双击仍新建便签，不跳转', async () => {
    const { root } = await mountDashboard();
    const grid = root.querySelector<HTMLElement>('[data-tend-grid]')!;
    grid.getBoundingClientRect = () => ({
      top: 0,
      bottom: 528,
      height: 528,
      left: 0,
      right: 400,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    grid.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientY: 100 }));
    expect(shell!.currentView).toBe('dashboard');
    expect(root.querySelector('.tend-modal .tend-modal-title')?.textContent).toBe('新建便签');
  });
});
