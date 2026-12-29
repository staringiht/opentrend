// @vitest-environment jsdom
/**
 * Dashboard 视图（0.7）：真实任务 / 便签 / 项目驱动的所有区块。
 *
 * 锁住：六项统计、四象限分区、今天先做、今日清单、需要关注、今日便签时间线、
 * 近 14 日完成量、按项目完成、接下来 7 天；并确认没有把原型示例数据写进首页。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { buildDashboard } from '../src/model/dashboard';
import type { Task } from '../src/model/types';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const TODAY = '2026-12-15';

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

- [ ] 逾期任务 #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 90m 📝「先写三条主线」
- [ ] 今日到期任务 #Q1 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-15 ⏱ 45m
- [ ] 今日计划任务 #Q2 #项目/发布计划 ⏳ 2026-12-15
- [x] 本周完成任务 #Q3 #项目/发布计划 ✅ 2026-12-14
- [x] 今天完成另一项 #Q3 #项目/发布计划 ✅ 2026-12-15
- [ ] 未来任务 #Q2 #项目/发布计划 ⏳ 2026-12-18 📅 2026-12-20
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

const NOTE_OTHER = `---
tend: note
date: 2026-12-16
start: 10:00
duration: 30
---

明天的便签
`;

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.13' };
  const listeners = new Set<(next: TendSettings) => void>();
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
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mountHome(): Promise<{ root: HTMLElement; repo: MarkdownTendRepository }> {
  const port = new MemoryVaultPort({
    [PROJECT_PATH]: PROJECT,
    'Tend/任务/发布计划.md': PROJECT_TASKS,
    [INBOX_PATH]: INBOX,
    'Tend/便签/2026-12-15-0840.md': NOTE_TODAY,
    'Tend/便签/2026-12-16-1000.md': NOTE_OTHER,
  });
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
    initialView: 'dashboard',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo };
}

function task(partial: Partial<Task>): Task {
  return {
    id: partial.id ?? Math.random().toString(36),
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] x',
    line: 0,
    title: '任务',
    status: 'open',
    tags: [],
    ...partial,
  };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('Dashboard · 纯计算', () => {
  it('六项统计与未来 7 天来自真实任务日期', () => {
    const tasks = [
      task({ id: 'a', dueDate: '2026-12-13', quadrant: 'Q1', filePath: 'Tend/任务/a.md' }),
      task({ id: 'b', dueDate: TODAY, scheduledDate: TODAY, quadrant: 'Q1' }),
      task({ id: 'c', scheduledDate: TODAY, quadrant: 'Q2', filePath: 'Tend/任务/x.md' }),
      task({ id: 'd', quadrant: 'Q2' }),
      task({ id: 'e', quadrant: 'Q4', filePath: 'Tend/任务/x.md' }),
      task({ id: 'f', status: 'done', completedAt: '2026-12-14', quadrant: 'Q3' }),
      task({ id: 'g', scheduledDate: '2026-12-18', dueDate: '2026-12-20', quadrant: 'Q2' }),
    ];
    const data = buildDashboard(tasks, [], [], TODAY, INBOX_PATH);
    expect(data.stats).toEqual({
      overdue: 1,
      dueToday: 1,
      plannedToday: 2,
      inbox: 3,
      noDate: 2,
      weekDone: 1,
    });
    expect(data.todayFocus.map((item) => item.task.id)).toContain('a');
    expect(data.todayFocus[0].reason).toBe('overdue');
    expect(data.todayFocus[0].overdueDays).toBe(2);
    expect(data.upcoming).toHaveLength(7);
    expect(data.upcoming[0]).toMatchObject({ date: TODAY, count: 2, isToday: true });
    expect(data.upcoming[3]).toMatchObject({ date: '2026-12-18', count: 1 });
    expect(data.upcoming[5]).toMatchObject({ date: '2026-12-20', count: 1 });
    expect(data.last14).toHaveLength(14);
    expect(data.last14[13]).toMatchObject({ date: TODAY, count: 0 });
    expect(data.last14[12]).toMatchObject({ date: '2026-12-14', count: 1 });
  });
});

describe('Dashboard · 视图区块', () => {
  it('渲染问候、本月 / 本年完成度与今天先做', async () => {
    const { root } = await mountHome();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe('Dashboard');
    expect(root.querySelector('.tend-nav-item[data-tend-view="dashboard"] .tend-nav-title')?.textContent).toBe('Dashboard');
    expect(root.querySelector('.tend-greet-text')?.textContent).toBe('上午好');
    expect(root.querySelector('.tend-greet-date')?.textContent).toBe('2026年12月15日 周二');
    const metrics = [...root.querySelectorAll<HTMLElement>('.tend-metric-value')];
    expect(metrics[0].textContent?.replace(/\s/g, '')).toBe('2/5');
    expect(metrics[1].textContent?.replace(/\s/g, '')).toBe('3/6');
    const focus = root.querySelector('.home-focus-k')?.textContent;
    expect(focus).toBe('今天先做');
    const focusTitles = [...root.querySelectorAll('.home-focus-row')].map((row) => row.textContent);
    expect(focusTitles.some((text) => text?.includes('逾期任务'))).toBe(true);
    expect(focusTitles.some((text) => text?.includes('逾期 2 天'))).toBe(true);
  });

  it('六项统计卡片顺序与数字正确，颜色使用四象限色', async () => {
    const { root } = await mountHome();
    const cards = [...root.querySelectorAll<HTMLElement>('.pulse .pulse-cell')];
    expect(cards.map((card) => card.getAttribute('data-tend-stat'))).toEqual([
      'overdue',
      'dueToday',
      'plannedToday',
      'inbox',
      'noDate',
      'weekDone',
    ]);
    expect(cards.map((card) => card.querySelector('.v')?.textContent)).toEqual([
      '1',
      '1',
      '2',
      '1',
      '2',
      '2',
    ]);
    expect(cards[0].classList.contains('q1')).toBe(true);
    expect(cards[1].classList.contains('q3')).toBe(true);
    expect(cards[2].classList.contains('q2')).toBe(true);
    expect(cards[3].classList.contains('q4')).toBe(true);
    expect(root.querySelector('.home-side h3')?.textContent).toBe('今天要处理');
  });

  it('四个象限分区带名称、未完成计数和真实任务', async () => {
    const { root } = await mountHome();
    const quads = [...root.querySelectorAll<HTMLElement>('.hq')];
    expect(quads).toHaveLength(4);
    expect(quads.map((q) => q.getAttribute('data-tend-quadrant'))).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect(quads[0].querySelector('.hq-name')?.textContent).toBe('Q1 · 重要 · 紧急');
    expect(quads[1].querySelector('.hq-name')?.textContent).toBe('Q2 · 重要 · 不紧急');
    expect(quads[2].querySelector('.hq-name')?.textContent).toBe('Q3 · 不重要 · 紧急');
    expect(quads[3].querySelector('.hq-name')?.textContent).toBe('Q4 · 不重要 · 不紧急');
    expect(quads[0].querySelector('.hq-count-num')?.textContent).toBe('2');
    expect(quads[1].querySelector('.hq-count-num')?.textContent).toBe('3');
    expect(quads[0].querySelector('.hq-list')?.textContent).toContain('逾期任务');
    expect(quads[0].querySelector('.hq-list')?.textContent).toContain('逾期 2 天');
  });

  it('今日清单、需要关注、今日便签时间线均来自真实数据', async () => {
    const { root } = await mountHome();
    const todoRows = [...root.querySelectorAll<HTMLElement>('.todo-row')];
    expect(todoRows).toHaveLength(4);
    expect(todoRows.map((row) => row.textContent).join('|')).toContain('收件箱任务');
    expect(todoRows.map((row) => row.textContent).join('|')).toContain('今日计划任务');

    const attention = [...root.querySelectorAll<HTMLElement>('.att li')];
    expect(attention).toHaveLength(3);
    expect(attention[0].textContent).toContain('逾期任务');
    expect(attention[0].textContent).toContain('逾期 2 天');
    expect(attention.map((item) => item.textContent).join('|')).toContain('今日到期任务');

    const notes = [...root.querySelectorAll<HTMLElement>('.notes.tend-notes-list li')];
    expect(notes).toHaveLength(1);
    expect(notes[0].querySelector('time')?.textContent).toBe('08:40');
    expect(notes[0].querySelector('p')?.textContent).toContain('晨间便签');
    expect(root.querySelector('.notes.tend-notes-list')?.textContent).not.toContain('明天的便签');
    // 保留了可展开的旧 24 小时时间线能力
    expect(root.querySelector('details.tend-tl-details .tend-tl')).not.toBeNull();
  });

  it('近 14 日完成量、按项目完成、接下来 7 天都渲染真实数字', async () => {
    const { root } = await mountHome();
    const chart = [...root.querySelectorAll<HTMLElement>('.chart i')];
    expect(chart).toHaveLength(14);
    expect(chart[13].getAttribute('data-date')).toBe(TODAY);
    expect(chart[13].getAttribute('data-count')).toBe('1');
    expect(chart[12].getAttribute('data-count')).toBe('1');
    expect([...root.querySelectorAll('.chart-x span')]).toHaveLength(14);
    const chartValues = [...root.querySelectorAll<HTMLElement>('.chart-col .chart-val')];
    expect(chartValues).toHaveLength(14);
    expect(chartValues[13].textContent).toBe('1 项');
    expect(chartValues[0].textContent).toBe('0 项');

    const projectRows = [...root.querySelectorAll<HTMLElement>('.prow')];
    expect(projectRows).toHaveLength(1);
    expect(projectRows[0].querySelector('.prow-name')?.textContent).toBe('发布计划');
    expect(projectRows[0].querySelector('.prow-count')?.textContent).toBe('2');
    const fill = projectRows[0].querySelector<HTMLElement>('.pfill');
    expect(fill?.style.width).toBe('100%');
    expect(fill?.classList.contains('pfill-1')).toBe(true);

    const days = [...root.querySelectorAll<HTMLElement>('.week .week-day')];
    expect(days).toHaveLength(7);
    expect(days[0].getAttribute('data-date')).toBe(TODAY);
    expect(days[0].getAttribute('data-count')).toBe('2');
    expect(days[0].classList.contains('today')).toBe(true);
    expect(days[0].querySelector('.c')?.textContent).toBe('2');
    expect(days[3].getAttribute('data-count')).toBe('1');
    expect(root.querySelector('.home')?.textContent).not.toContain('写竞聘述职提纲');
  });

  it('点今日清单的完成勾选走现有 updateTask 写回并刷新统计', async () => {
    const { root, repo } = await mountHome();
    const row = [...root.querySelectorAll<HTMLElement>('.todo-row')].find((item) =>
      item.textContent?.includes('今日计划任务'),
    )!;
    row.querySelector<HTMLButtonElement>('.box')!.click();
    await flush();
    const updated = (await repo.listTasks()).find((item) => item.title === '今日计划任务');
    expect(updated?.status).toBe('done');
    expect(updated?.completedAt).toBe(TODAY);
    const cards = [...root.querySelectorAll<HTMLElement>('.pulse .pulse-cell')];
    expect(cards[2].querySelector('.v')?.textContent).toBe('1');
    expect(cards[5].querySelector('.v')?.textContent).toBe('3');
  });
});
