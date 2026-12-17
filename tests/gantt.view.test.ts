// @vitest-environment jsdom
/**
 * 甘特图视图（0.7）：按项目分组的时间条、只有一端时的菱形、不写回 / 不做占位。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { groupOf, getView } from '../src/router';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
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

- [ ] 两端都有 #Q1 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-18 ⏱ 90m
- [ ] 仅计划日 #Q2 #项目/发布计划 ⏳ 2026-12-16
- [ ] 仅截止日 #Q3 📅 2026-12-20
- [ ] 只有原生开始日 #Q4 🛫 2026-12-17
- [ ] 两端都没有 #Q4
- [x] 已完成不该出现 #Q2 #项目/发布计划 ✅ 2026-12-14 ⏳ 2026-12-12 📅 2026-12-14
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

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountGantt(): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  vault: MemoryVaultPort;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, [PROJECT]: PROJECT_MD });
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
    initialView: 'gantt',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, vault: port };
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('.gantt-row[data-tend-task]')].find(
    (row) => row.querySelector('.gantt-label .t')?.textContent === title,
  )!;
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('甘特图视图', () => {
  it('导航位置在「任务规划」下，有 21 天刻度与今天竖线', async () => {
    expect(groupOf('gantt').id).toBe('plan');
    expect(getView('gantt')?.title).toBe('甘特图');
    const { root } = await mountGantt();
    expect(root.querySelector('.tend-nav-item[data-tend-view="gantt"]')).not.toBeNull();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe('甘特图');
    const days = [...root.querySelectorAll<HTMLElement>('.gantt-days span[data-date]')];
    expect(days).toHaveLength(21);
    expect(days[0].getAttribute('data-date')).toBe('2026-12-08');
    expect(days[20].getAttribute('data-date')).toBe('2026-12-28');
    expect(root.querySelectorAll('.today-line').length).toBeGreaterThan(0);
    expect(root.querySelector('.gantt-days .today')?.getAttribute('data-date')).toBe('2026-12-15');
  });

  it('两端都有画条，只有一端画菱形，已完成不出现，无占位虚线', async () => {
    const { root } = await mountGantt();
    // 已完成任务不进入甘特图
    expect(root.textContent).not.toContain('已完成不该出现');

    const barRow = rowByTitle(root, '两端都有');
    const bar = barRow.querySelector<HTMLElement>('.bar')!;
    expect(bar.getAttribute('data-tend-gantt-shape')).toBe('bar');
    expect(bar.classList.contains('milestone')).toBe(false);
    expect(bar.style.left).toBe(`${(7 / 21) * 100}%`);
    expect(bar.style.width).toBe(`${(4 / 21) * 100}%`);
    expect(bar.getAttribute('title')).toBe('⏳ 2026-12-15 → 📅 2026-12-18');

    const scheduledRow = rowByTitle(root, '仅计划日');
    const scheduledDia = scheduledRow.querySelector<HTMLElement>('.bar')!;
    expect(scheduledDia.classList.contains('milestone')).toBe(true);
    expect(scheduledDia.getAttribute('data-tend-gantt-shape')).toBe('diamond');
    expect(scheduledDia.style.left).toBe(`${(8.5 / 21) * 100}%`);
    expect(scheduledDia.getAttribute('title')).toBe('仅计划日 ⏳ 2026-12-16');

    const dueRow = rowByTitle(root, '仅截止日');
    const dueDia = dueRow.querySelector<HTMLElement>('.bar')!;
    expect(dueDia.classList.contains('milestone')).toBe(true);
    expect(dueDia.getAttribute('data-tend-gantt-shape')).toBe('diamond');
    expect(dueDia.getAttribute('title')).toBe('仅截止日 📅 2026-12-20');

    // 不把原生 startDate 当新的开始日，也不给缺端 / 无日期任务画占位
    expect(rowByTitle(root, '只有原生开始日').querySelector('.bar')).toBeNull();
    expect(rowByTitle(root, '两端都没有').querySelector('.bar')).toBeNull();
    expect(root.querySelector('.bar.ghost')).toBeNull();
    expect(root.textContent).not.toContain('待定');
  });

  it('按项目分组：项目行显示未完成数量，无项目单独成组', async () => {
    const { root } = await mountGantt();
    const groups = [...root.querySelectorAll<HTMLElement>('.proj-row')];
    expect(groups.map((g) => g.querySelector('.gantt-label .t')?.textContent)).toEqual([
      '发布计划',
      '无项目',
    ]);
    expect(groups[0].querySelector('.gantt-label .m')?.textContent).toBe('2 项未完成');
    expect(groups[1].querySelector('.gantt-label .m')?.textContent).toBe('3 项未完成');
  });

  it('只读视图：挂载与刷新不写回、不新增日期 token', async () => {
    const { vault } = await mountGantt();
    expect(vault.peek(INBOX)).toBe(TASKS);
  });

  it('图例只有条与菱形，不包含缺一端的虚线占位说明', async () => {
    const { root } = await mountGantt();
    const items = [...root.querySelectorAll<HTMLElement>('.legend span')].map((s) => s.textContent);
    expect(items).toEqual([
      '计划日 → 截止日（两端都有）',
      '仅计划日 / 仅截止日（菱形）',
    ]);
  });
});
