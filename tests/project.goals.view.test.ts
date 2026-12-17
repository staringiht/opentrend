// @vitest-environment jsdom
/**
 * 目标拆解 + 甘特（F-81–F-97）交互测试。
 *
 * 用内存 vault + 真 Repository + 真壳，覆盖：
 * - 五层折叠卡与默认展开（F-92 / F-93 / F-97）；
 * - 勾选写回 status / progress（F-94）；
 * - 同层父子树与「└」引导（F-95）；
 * - 层内添加真正写入 Tend/目标（F-85）；
 * - 删除二次确认 + 回收站 + 子目标提升；
 * - 排序真实重排（F-81）、缩放真实改列宽（F-82）、今天回跳（F-83）；
 * - 周轴 / 小时轴 / 指针 / FAB / 目标条（F-84 / F-86–F-91）；
 * - 汇总脚注用真实项目名（F-96）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createClock, type TendClock } from '../src/ui/clock';
import { createDefaultSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0); // 周三
const PROJECT_PATH = 'Tend/项目/晨间工作台.md';

const PROJECT = `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
start: 2026-02-01
end: 2026-03-20
goal: 让每天开始工作的前 30 分钟不被打断
created: 2026-01-05T01:30:00.000Z
---
`;

function goalFile(
  title: string,
  level: string,
  progress: number,
  status: string,
  due: string,
  extra: { parent?: string; order?: number } = {},
): string {
  const lines = [
    '---',
    'tend: goal',
    `title: ${title}`,
    `level: ${level}`,
    `progress: ${progress}`,
    `status: ${status}`,
    `due: ${due}`,
    `project: ${PROJECT_PATH}`,
    ...(extra.parent ? [`parent: ${extra.parent}`] : []),
    ...(extra.order === undefined ? [] : [`order: ${extra.order}`]),
    '---',
    title,
    '',
  ];
  return lines.join('\n');
}

const GOALS: Record<string, string> = {
  'Tend/目标/全年稳定守住晨间时段.md': goalFile(
    '全年稳定守住晨间时段',
    'year',
    62,
    'open',
    '2026-12-20',
    { order: 0 },
  ),
  'Tend/目标/里程碑：连续两周按计划开始.md': goalFile(
    '连续两周按计划开始',
    'milestone',
    60,
    'open',
    '2026-03-05',
  ),
  'Tend/目标/本月稳定七点前开始.md': goalFile('本月稳定七点前开始', 'month', 65, 'open', '2026-03-06', {
    order: 0,
  }),
  'Tend/目标/本周连续五天按时开始.md': goalFile(
    '本周连续五天按时开始',
    'week',
    70,
    'open',
    '2026-03-08',
    { order: 0 },
  ),
  'Tend/目标/记录每天实际起床时间.md': goalFile(
    '记录每天实际起床时间',
    'week',
    100,
    'done',
    '2026-03-06',
    {
      parent: 'Tend/目标/本周连续五天按时开始.md',
      order: 0,
    },
  ),
  'Tend/目标/别的项目的目标.md': `---
tend: goal
title: 别的项目的目标
level: week
progress: 10
status: open
due: 2026-03-05
project: Tend/项目/年度回顾.md
---
`,
};

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let port: MemoryVaultPort | null = null;

async function mountGoals(
  files: Record<string, string> = {},
  clock?: TendClock,
): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  vault: MemoryVaultPort;
}> {
  port = new MemoryVaultPort({ [PROJECT_PATH]: PROJECT, ...GOALS, ...files });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();

  container = createDiv();
  document.body.appendChild(container);
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' };
  const listeners = new Set<(next: typeof settings) => void>();
  const host = {
    settings,
    repository: repo,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe(listener: (next: typeof settings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as TendPluginHost;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'project',
    ...(clock ? { clock } : {}),
  });
  await flush();
  shell.root.querySelector<HTMLElement>(`[data-tend-project="${PROJECT_PATH}"]`)?.click();
  await flush();
  shell.root.querySelector<HTMLButtonElement>('[data-tend-tab="goals"]')!.click();
  await flush();
  return { root: shell.root, repo, vault: port };
}

/** 甘特在「任务视图」Tab 里（F-84–F-91）。 */
async function openGantt(root: HTMLElement): Promise<void> {
  root.querySelector<HTMLButtonElement>('[data-tend-tab="tasks"]')!.click();
  await flush();
}

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function cards(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-pjgcard')];
}

function card(root: HTMLElement, level: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(`[data-tend-goal-card="${level}"]`);
  if (!found) throw new Error(`没有找到目标卡：${level}`);
  return found;
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

function setSelect(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('五层折叠卡（F-92 / F-93 / F-97）', () => {
  it('只渲染当前项目的目标，五层都有卡、标签与「N 项」', async () => {
    const { root } = await mountGoals();
    expect(cards(root)).toHaveLength(5);
    expect(cards(root).map((item) => item.getAttribute('data-tend-goal-card'))).toEqual([
      'milestone',
      'year',
      'quarter',
      'month',
      'week',
    ]);
    expect(card(root, 'week').querySelector('.tend-pjgtag')?.textContent).toBe('周目标');
    expect(card(root, 'week').querySelector('.tend-pjgcount')?.textContent).toBe('2 项');
    expect(card(root, 'week').querySelector('.tend-pjgsum')?.textContent).toBe('85%');
    // 别的项目的目标不出现
    expect(root.querySelector('.tend-pjgoals')?.textContent).not.toContain('别的项目的目标');
    expect(root.querySelector('[data-tend-goal="Tend/目标/别的项目的目标.md"]')).toBeNull();
  });

  it('默认展开年目标与周目标，其余折叠；点卡头切换', async () => {
    const { root } = await mountGoals();
    expect(card(root, 'year').querySelector<HTMLElement>('.tend-pjgbody')?.hidden).toBe(false);
    expect(card(root, 'week').querySelector<HTMLElement>('.tend-pjgbody')?.hidden).toBe(false);
    expect(card(root, 'milestone').querySelector<HTMLElement>('.tend-pjgbody')?.hidden).toBe(true);

    card(root, 'week').querySelector<HTMLElement>('[data-tend-goal-card-head="week"]')!.click();
    await flush();
    expect(card(root, 'week').querySelector<HTMLElement>('.tend-pjgbody')?.hidden).toBe(true);

    card(root, 'milestone').querySelector<HTMLElement>('[data-tend-goal-card-head="milestone"]')!.click();
    await flush();
    expect(card(root, 'milestone').querySelector<HTMLElement>('.tend-pjgbody')?.hidden).toBe(false);
  });

  it('汇总脚注用真实项目名与真实节点数', async () => {
    const { root } = await mountGoals();
    expect(root.querySelector('[data-tend-goals-foot]')?.textContent).toBe(
      '共 5 个目标节点 · 拆解自「晨间工作台」',
    );
  });
});

describe('目标行（F-94 / F-95）', () => {
  it('行内显示日期、百分比与进度条；勾选写回 status 与 progress', async () => {
    const { root, repo, vault } = await mountGoals();
    const row = root.querySelector<HTMLElement>('[data-tend-goal="Tend/目标/本周连续五天按时开始.md"]')!;
    expect(row.querySelector('.tend-pjgdate')?.textContent).toBe('03-08');
    expect(row.querySelector('.tend-pjgpct')?.textContent).toBe('70%');
    expect(row.querySelector<HTMLElement>('.tend-pjgbar i')?.style.width).toBe('70%');

    row.querySelector<HTMLButtonElement>('.tend-pjgtick')!.click();
    await flush();
    const updated = await repo.getGoal('Tend/目标/本周连续五天按时开始.md');
    expect(updated?.status).toBe('done');
    expect(updated?.progress).toBe(100);
    expect(vault.peek('Tend/目标/本周连续五天按时开始.md')).toContain('status: done');
  });

  it('子目标用「└」引导缩进展示', async () => {
    const { root } = await mountGoals();
    const kid = root.querySelector<HTMLElement>('[data-tend-goal="Tend/目标/记录每天实际起床时间.md"]')!;
    expect(kid.classList.contains('tend-pjgitem-kid')).toBe(true);
    expect(kid.querySelector('.tend-pjgkdash')?.textContent).toBe('└');
    // 子目标挂在父目标的 kids 容器里
    expect(kid.parentElement?.className).toContain('tend-pjgkids');
  });

  it('点行打开编辑模态，改标题 / 层级 / 日期都写回', async () => {
    const { root, repo } = await mountGoals();
    root.querySelector<HTMLButtonElement>(
      '[data-tend-goal="Tend/目标/本月稳定七点前开始.md"] .tend-pjgname',
    )!.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('[data-tend-goal-title]')!;
    expect(input.value).toBe('本月稳定七点前开始');
    input.value = '本月稳定六点半前开始';
    setSelect(root.querySelector<HTMLSelectElement>('[data-tend-goal-level]')!, 'week');
    const date = root.querySelector<HTMLInputElement>('[data-tend-goal-date]')!;
    date.value = '2026-03-09';
    const save = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '保存',
    )!;
    save.click();
    await flush();

    const updated = await repo.getGoal('Tend/目标/本月稳定七点前开始.md');
    expect(updated?.title).toBe('本月稳定六点半前开始');
    expect(updated?.level).toBe('week');
    expect(updated?.targetDate).toBe('2026-03-09');
  });

  it('目标日期可用月历面板点选，也能清空', async () => {
    const { root, repo } = await mountGoals();
    root.querySelector<HTMLButtonElement>(
      '[data-tend-goal="Tend/目标/本月稳定七点前开始.md"] .tend-pjgname',
    )!.click();
    await flush();
    const date = root.querySelector<HTMLInputElement>('[data-tend-goal-date]')!;
    expect(date.value).toBe('2026-03-06');

    // 打开面板并点一天 → 保存后写回 YYYY-MM-DD
    const picker = root.querySelector<HTMLElement>('.tend-datepicker')!;
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    const panel = picker.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    panel.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-21"]')!.click();
    expect(date.value).toBe('2026-03-21');

    let save = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '保存',
    )!;
    save.click();
    await flush();
    expect((await repo.getGoal('Tend/目标/本月稳定七点前开始.md'))?.targetDate).toBe('2026-03-21');

    // 重新打开，用清除按钮清空可选日期
    root.querySelector<HTMLButtonElement>(
      '[data-tend-goal="Tend/目标/本月稳定七点前开始.md"] .tend-pjgname',
    )!.click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-dp-clear]')!.click();
    expect(root.querySelector<HTMLInputElement>('[data-tend-goal-date]')!.value).toBe('');
    save = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '保存',
    )!;
    save.click();
    await flush();
    expect((await repo.getGoal('Tend/目标/本月稳定七点前开始.md'))?.targetDate).toBeUndefined();
  });
});

describe('新建与删除（F-85）', () => {
  it('层内 ＋ 真正创建该层目标并写入 Tend/目标', async () => {
    const { root, repo } = await mountGoals();
    root.querySelector<HTMLButtonElement>('[data-tend-add-goal-card="month"]')!.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('[data-tend-goal-title]')!;
    input.value = '补齐月度复盘模板';
    const date = root.querySelector<HTMLInputElement>('[data-tend-goal-date]')!;
    date.value = '2026-03-27';
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();

    const created = (await repo.listGoals()).find((goal) => goal.title === '补齐月度复盘模板');
    expect(created).toBeDefined();
    expect(created?.level).toBe('month');
    expect(created?.targetDate).toBe('2026-03-27');
    expect(created?.projectId).toBe(PROJECT_PATH);
    expect(root.querySelector('.tend-pjgoals')?.textContent).toContain('补齐月度复盘模板');
  });

  it('甘特泳道里的 ＋ 以点击列为目标日期', async () => {
    const { root, repo } = await mountGoals();
    await openGantt(root);
    const plus = root.querySelector<HTMLButtonElement>(
      '[data-tend-layer="quarter"] [data-tend-add-goal="quarter"][data-tend-add-date="2026-03-05"]',
    )!;
    plus.click();
    await flush();
    expect(root.querySelector<HTMLInputElement>('[data-tend-goal-date]')?.value).toBe('2026-03-05');
    const input = root.querySelector<HTMLInputElement>('[data-tend-goal-title]')!;
    input.value = 'Q1 收尾';
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    const created = (await repo.listGoals()).find((goal) => goal.title === 'Q1 收尾');
    expect(created?.level).toBe('quarter');
    expect(created?.targetDate).toBe('2026-03-05');
  });

  it('删除二次确认后进回收站，子目标提升为顶层', async () => {
    const { root, repo, vault } = await mountGoals();
    const parent = 'Tend/目标/本周连续五天按时开始.md';
    root.querySelector<HTMLButtonElement>(`[data-tend-goal-delete="${parent}"]`)!.click();
    await flush();
    expect(root.querySelector('.tend-modal')?.textContent).toContain('子目标会提升');
    const confirm = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '删除',
    )!;
    confirm.click();
    await flush();

    expect(await repo.getGoal(parent)).toBeNull();
    expect(vault.trashedPaths).toContain(parent);
    const child = await repo.getGoal('Tend/目标/记录每天实际起床时间.md');
    expect(child?.parentId).toBeUndefined();
  });

  it('取消确认时什么都不删', async () => {
    const { root, repo, vault } = await mountGoals();
    const target = 'Tend/目标/本月稳定七点前开始.md';
    root.querySelector<HTMLButtonElement>(`[data-tend-goal-delete="${target}"]`)!.click();
    await flush();
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '取消',
    )!;
    cancel.click();
    await flush();
    expect(await repo.getGoal(target)).not.toBeNull();
    expect(vault.trashedPaths).not.toContain(target);
  });

  it('回收站失败（trash 静默保留文件）：目标保留、子目标不悬空、不 toast 成功（D6）', async () => {
    const { root, repo, vault } = await mountGoals();
    const parent = 'Tend/目标/本周连续五天按时开始.md';
    const child = 'Tend/目标/记录每天实际起床时间.md';
    vault.trashBehavior = 'keep';

    root.querySelector<HTMLButtonElement>(`[data-tend-goal-delete="${parent}"]`)!.click();
    await flush();
    [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '删除')!
      .click();
    await flush();

    // 文件仍在库里，没有进回收站记录
    expect(vault.exists(parent)).toBe(true);
    expect(vault.trashedPaths).not.toContain(parent);
    expect(vault.trashCalls).toContain(parent);
    expect(await repo.getGoal(parent)).not.toBeNull();
    // 子目标已经被提升为顶层（这一步发生在删除之前，不因删除失败而回滚），
    // 但绝不能因为父目标仍在而变成悬空 parentId。
    const childGoal = await repo.getGoal(child);
    expect(childGoal).not.toBeNull();
    expect(childGoal?.parentId).toBeUndefined();

    const text = toastText(root);
    expect(text).not.toContain('目标已移入回收站');
    expect(text).toContain('删除失败');
    expect(text).toContain('无法移入回收站');
  });

  it('trash 抛错：目标删除同样诚实失败（D6）', async () => {
    const { root, repo, vault } = await mountGoals();
    const target = 'Tend/目标/本月稳定七点前开始.md';
    vault.trashBehavior = 'throw';

    root.querySelector<HTMLButtonElement>(`[data-tend-goal-delete="${target}"]`)!.click();
    await flush();
    [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '删除')!
      .click();
    await flush();

    expect(vault.exists(target)).toBe(true);
    expect(await repo.getGoal(target)).not.toBeNull();
    const text = toastText(root);
    expect(text).not.toContain('目标已移入回收站');
    expect(text).toContain('删除失败');
  });
});

describe('工具条（F-81–F-83）', () => {
  it('排序按钮按层级重排目标卡顺序', async () => {
    const { root } = await mountGoals();
    const sort = root.querySelector<HTMLButtonElement>('[data-tend-goal-sort]')!;
    expect(sort.getAttribute('aria-pressed')).toBe('false');
    expect(cards(root).map((item) => item.getAttribute('data-tend-goal-card'))).toEqual([
      'milestone',
      'year',
      'quarter',
      'month',
      'week',
    ]);
    sort.click();
    await flush();
    expect(
      root.querySelector<HTMLButtonElement>('[data-tend-goal-sort]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    // 五层卡顺序固定；排序影响的是层内顺序与甘特条堆叠
    expect(cards(root)).toHaveLength(5);
    expect(cards(root)[0].getAttribute('data-tend-goal-card')).toBe('milestone');
    expect(toastText(root)).toContain('层级');
  });

  it('缩放步长 0.1、范围 0.6–2.0，并真实改变甘特列宽', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const gantt = (): HTMLElement => root.querySelector<HTMLElement>('[data-tend-gantt]')!;
    const zoomIn = root.querySelector<HTMLButtonElement>('[data-tend-goal-zoom-step="in"]')!;
    const zoomOut = root.querySelector<HTMLButtonElement>('[data-tend-goal-zoom-step="out"]')!;
    expect(gantt().style.getPropertyValue('--tend-gantt-col')).toBe('84px');

    zoomIn.click();
    await flush();
    expect(root.querySelector('[data-tend-goal-zoom]')?.textContent).toBe('110%');
    expect(gantt().style.getPropertyValue('--tend-gantt-col')).toBe('92px');

    zoomOut.click();
    zoomOut.click();
    await flush();
    expect(root.querySelector('[data-tend-goal-zoom]')?.textContent).toBe('90%');
    expect(gantt().style.getPropertyValue('--tend-gantt-col')).toBe('76px');

    // 点比例数字重置
    root.querySelector<HTMLButtonElement>('[data-tend-goal-zoom]')!.click();
    await flush();
    expect(gantt().style.getPropertyValue('--tend-gantt-col')).toBe('84px');

    // 下限
    for (let i = 0; i < 8; i++) {
      root.querySelector<HTMLButtonElement>('[data-tend-goal-zoom-step="out"]')!.click();
      await flush();
    }
    expect(root.querySelector('[data-tend-goal-zoom]')?.textContent).toBe('60%');
  });

  it('今天按钮把查看日拉回真实今天并重绘周轴', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const cells = (): HTMLElement[] => [
      ...root.querySelectorAll<HTMLElement>('[data-tend-day]'),
    ];
    // 先切到周一，再从周日点「今天」
    cells()[6].click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-goal-today]')!.click();
    await flush();
    expect(cells()[2].classList.contains('tend-on')).toBe(true);
    expect(toastText(root)).toContain('已回到今天');
  });
});

describe('甘特泳道（F-84 / F-86–F-91）', () => {
  it('五层标签齐全，周目标行有浅底', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const labels = [...root.querySelectorAll<HTMLElement>('[data-tend-layer-label]')];
    expect(labels.map((label) => label.textContent?.trim())).toEqual([
      '里程碑',
      '年目标',
      '季目标',
      '月目标',
      '周目标',
    ]);
    expect(root.querySelector('[data-tend-layer="week"]')?.classList.contains('tend-pjgrow-band')).toBe(true);
  });

  it('周轴从本周一起算 7 列，周末红字，今天列高亮；点列切换查看日', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const cells = [...root.querySelectorAll<HTMLElement>('[data-tend-day]')];
    expect(cells.map((cell) => cell.getAttribute('data-tend-day'))).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(cells[5].classList.contains('tend-pjweekend')).toBe(true);
    expect(cells[6].classList.contains('tend-pjweekend')).toBe(true);
    // NOW 是周三 03-04：默认查看日就是今天，第 3 列高亮
    expect(cells[2].classList.contains('tend-on')).toBe(true);
    cells[0].click();
    await flush();
    expect(
      [...root.querySelectorAll<HTMLElement>('[data-tend-day]')][0].classList.contains('tend-on'),
    ).toBe(true);
    expect(root.querySelector('[data-tend-hourcol="2026-03-02"]')?.classList.contains('tend-on')).toBe(true);
  });

  it('小时轴 00:00–24:00，每 4 小时加粗', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const slots = [...root.querySelectorAll<HTMLElement>('.tend-pjghours-slot')];
    expect(slots.map((slot) => slot.textContent)).toEqual([
      '00:00',
      '04:00',
      '08:00',
      '12:00',
      '16:00',
      '20:00',
      '24:00',
    ]);
    const lines = [...root.querySelectorAll<HTMLElement>('[data-tend-hourcol="2026-03-04"] .tend-pjhlin')];
    expect(lines).toHaveLength(23);
    expect(lines.filter((line) => line.classList.contains('tend-major'))).toHaveLength(5);
  });

  it('小时轴按 26px/小时铺满 24 小时，24:00 落在轴末端', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const axis = root.querySelector<HTMLElement>('[data-tend-hour-axis]')!;
    expect(axis).not.toBeNull();
    // 行高不得再靠挤压藏内容：26px × 24 = 624px
    expect(axis.getAttribute('data-tend-hour-height')).toBe('26');
    expect(axis.style.height).toBe('624px');
    expect(axis.style.getPropertyValue('--tend-gantt-hours')).toBe('624px');
    const labels = [...axis.querySelectorAll<HTMLElement>('.tend-pjghours-slot')];
    // 两端必须都在轴内：00:00 在 0%，24:00 在 100%
    expect(labels[0].textContent).toBe('00:00');
    expect(labels[0].style.top).toBe('0%');
    expect(labels[0].classList.contains('tend-pjghours-first')).toBe(true);
    expect(labels[labels.length - 1].textContent).toBe('24:00');
    expect(labels[labels.length - 1].style.top).toBe('100%');
    expect(labels[labels.length - 1].classList.contains('tend-pjghours-last')).toBe(true);

    // 右侧网格同高（7 列都完整覆盖 24 小时），可纵向滚动访问两端
    const grid = root.querySelector<HTMLElement>('[data-tend-hourgrid]')!;
    expect(grid.style.height).toBe('624px');
    expect(grid.querySelectorAll('[data-tend-hourcol]')).toHaveLength(7);
    expect(root.querySelector<HTMLElement>('.tend-pjgantt')?.style.overflowY ?? '').not.toBe('hidden');
  });

  it('当前时间指针只落在今天列，并带时间胶囊', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const pointer = root.querySelector<HTMLElement>('[data-tend-now]')!;
    expect(pointer).not.toBeNull();
    expect(pointer.querySelector('.tend-pjnow-capsule')?.textContent).toBe('09:30');
    // 今天 = 周三，第 3 列中心 = (2 + 0.5) / 7
    expect(pointer.style.left).toBe('35.714%');

    // 切到别的一天：指针隐藏，避免错位
    [...root.querySelectorAll<HTMLElement>('[data-tend-day]')][0].click();
    await flush();
    expect(root.querySelector('[data-tend-now]')).toBeNull();
  });

  it('同步首回调不再抛 TDZ：订阅时针指针立即就位，stderr 无监听器错误', async () => {
    const current = new Date(NOW);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const clock = createClock({ now: () => current, intervalMs: 100 });
    try {
      const { root } = await mountGoals({}, clock);
      // 首次 subscribe 会同步回调：这里若踩 TDZ，clock 会 catch 后打「时钟监听器出错」
      await openGantt(root);
      const pointer = root.querySelector<HTMLElement>('[data-tend-now]')!;
      expect(pointer).not.toBeNull();
      expect(pointer.querySelector('.tend-pjnow-capsule')?.textContent).toBe('09:30');
      const subscribeCalls = errorSpy.mock.calls.filter((call) =>
        String(call[0] ?? '').includes('时钟监听器出错'),
      );
      expect(subscribeCalls).toHaveLength(0);
      const tdz = errorSpy.mock.calls.filter((call) =>
        call.some((arg) => String(arg ?? '').includes('unsubscribePointer')),
      );
      expect(tdz).toHaveLength(0);
    } finally {
      clock.dispose();
      errorSpy.mockRestore();
    }
  });

  it('重绘与卸载都取消指针订阅：监听器计数回到基线，卸载后再 tick 不碰旧节点', async () => {
    const current = new Date(NOW);
    const inner = createClock({ now: () => current, intervalMs: 100 });
    // 包一层计数：subscribe 加、退订减，用来证明没有泄漏的监听器
    const active = new Set<(now: Date) => void>();
    const counted: TendClock = {
      now: inner.now,
      subscribe(listener) {
        active.add(listener);
        const off = inner.subscribe(listener);
        return () => {
          active.delete(listener);
          off();
        };
      },
      dispose: () => inner.dispose(),
    };

    const { root } = await mountGoals({}, counted);
    try {
      await openGantt(root);
      // 基线 = 壳级时钟订阅（状态栏 + 统计芯片 + 消息胶囊 + 汇总横幅）；
      // 项目视图自己有一个跨日重算「该回顾」的订阅，再加上指针订阅。
      const baseline = 5;
      expect(active.size).toBe(baseline + 1);
      const firstPointer = root.querySelector<HTMLElement>('[data-tend-now]')!;
      expect(firstPointer.querySelector('.tend-pjnow-capsule')?.textContent).toBe('09:30');

      // 缩放重建甘特：旧指针卸离、旧订阅释放，总数不涨
      root.querySelector<HTMLButtonElement>('[data-tend-goal-zoom-step="in"]')!.click();
      await flush();
      const rebuilt = root.querySelector<HTMLElement>('[data-tend-now]')!;
      expect(rebuilt).not.toBe(firstPointer);
      expect(firstPointer.isConnected).toBe(false);
      expect(active.size).toBe(baseline + 1);

      // 新指针跟着同一个时钟走，旧节点不会被迟到 tick 改写
      current.setHours(10, 15);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await flush();
      expect(rebuilt.querySelector('.tend-pjnow-capsule')?.textContent).toBe('10:15');
      expect(firstPointer.querySelector('.tend-pjnow-capsule')?.textContent).toBe('09:30');

      // 切到别的查看日：指针不渲染，监听器同步退订回基线
      [...root.querySelectorAll<HTMLElement>('[data-tend-day]')][0].click();
      await flush();
      expect(root.querySelector('[data-tend-now]')).toBeNull();
      expect(active.size).toBe(baseline);

      // 切走整个项目视图（卸载）：再 tick 也不会碰到已卸节点
      const frozen = rebuilt.querySelector('.tend-pjnow-capsule')?.textContent;
      shell!.setView('home');
      await flush();
      // 只剩状态栏 + 首页自己的时钟订阅；项目视图的选择订阅与指针监听都已释放
      expect(active.size).toBe(baseline);
      current.setHours(12, 30);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await flush();
      expect(rebuilt.querySelector('.tend-pjnow-capsule')?.textContent).toBe(frozen);
      expect(rebuilt.isConnected).toBe(false);
    } finally {
      inner.dispose();
    }
  });

  it('FAB 收起 / 展开甘特', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const fab = root.querySelector<HTMLButtonElement>('[data-tend-gantt-fab]')!;
    fab.click();
    await flush();
    expect(root.querySelector<HTMLElement>('[data-tend-gantt]')?.hidden).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-tend-gantt-fab]')!.click();
    await flush();
    expect(root.querySelector<HTMLElement>('[data-tend-gantt]')?.hidden).toBe(false);
  });

  it('把条拖到别的层 / 日期会写回 level 和 targetDate', async () => {
    const { root, repo } = await mountGoals();
    await openGantt(root);
    const goalId = 'Tend/目标/本周连续五天按时开始.md';
    const lane = root.querySelector<HTMLElement>('[data-tend-layer="quarter"]')!;
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer?: { getData: (key: string) => string };
      clientX?: number;
    };
    drop.dataTransfer = { getData: (key: string) => (key === 'text/tend-goal' ? goalId : '') };
    drop.clientX = 0;
    lane.dispatchEvent(drop);
    await flush();

    const moved = await repo.getGoal(goalId);
    expect(moved?.level).toBe('quarter');
    expect(moved?.targetDate).toBe('2026-03-05'); // 宽度为 0 时落在中间列（周四）
    expect(toastText(root)).toContain('季目标');
  });

  it('真实目标画条，落在对应层与日期列，点条打开编辑', async () => {
    const { root } = await mountGoals();
    await openGantt(root);
    const bars = [...root.querySelectorAll<HTMLElement>('[data-tend-goal-bar]')];
    expect(bars.length).toBeGreaterThanOrEqual(3);
    const weekBar = root.querySelector<HTMLElement>(
      '[data-tend-goal-bar="Tend/目标/本周连续五天按时开始.md"]',
    )!;
    expect(weekBar.getAttribute('data-tend-level')).toBe('week');
    // 03-08 是第 7 列 → left 6/7，width 1/7
    expect(weekBar.style.left).toContain('85.714');
    expect(weekBar.style.width).toContain('14.285');

    weekBar.click();
    await flush();
    expect(root.querySelector('.tend-modal')?.textContent).toContain('编辑目标');
  });
});

describe('目标读写接口（Repository 加法）', () => {
  it('patchGoal 用 null 清空父目标 / 目标日期', async () => {
    const { repo } = await mountGoals();
    const path = 'Tend/目标/记录每天实际起床时间.md';
    await repo.patchGoal(path, { parentId: null, targetDate: null });
    const goal = await repo.getGoal(path);
    expect(goal?.parentId).toBeUndefined();
    expect(goal?.targetDate).toBeUndefined();
    expect(port!.peek(path)).not.toContain('parent:');
    expect(port!.peek(path)).not.toContain('due:');
  });
});
