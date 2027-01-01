// @vitest-environment jsdom
/**
 * 日待办视图（F-34–F-43）交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 今日列表只含今天相关任务（计划日 / 截止日 / 结转），无日期不出现；
 * - 标题栏计数与预计时长、完成度环随勾选实时变化，且写回 `- [x]`；
 * - 结转项带「承接自 MM-DD」；
 * - ⚡ 只起停番茄钟，把秒数累加到 data.json（host），不勾选任务；
 * - 任务结果四档写回 `#结果/…` 标签并刷新；
 * - 空态文案与跳转按钮；
 * - ＋任务跳到四象限并聚焦快速输入框。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
/** 可推进的时钟：番茄钟测试用，其他用例保持 NOW。 */
let current = new Date(NOW.getTime());
const TODAY = '2026-03-04';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 修复导出边界 #Q1 #项目/晨间工作台 ⏱ 90m 📅 ${TODAY}
- [ ] 计划日任务 #Q2 ⏳ ${TODAY} 📅 2026-03-09 ⏱ 30m
- [ ] 承接一项 #Q1 📅 2026-03-01 ⏱ 45m
- [x] 今天完成 #Q2 📅 ${TODAY} ✅ ${TODAY} ⏱ 15m
- [ ] 无日期任务 #Q3
- [ ] 未来任务 #Q3 📅 2026-03-09
- [x] 已完成逾期 #Q4 📅 2026-02-20 ✅ 2026-02-21
- [ ] 结果已有 #Q4 📅 ${TODAY} #结果/顺利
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

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
  saved: TendSettings[];
} {
  const listeners = new Set<(next: TendSettings) => void>();
  const saved: TendSettings[] = [];
  const host = {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides },
    repository: null as never,
    saved,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    async setTimerStatus(status: TendSettings['timerStatus']) {
      host.settings = { ...host.settings, timerStatus: status };
      saved.push({ ...host.settings });
      listeners.forEach((listener) => listener(host.settings));
    },
    async addTimerSeconds(seconds: number) {
      host.settings = {
        ...host.settings,
        timerAccumulatedSeconds: host.settings.timerAccumulatedSeconds + Math.floor(seconds),
      };
      saved.push({ ...host.settings });
      listeners.forEach((listener) => listener(host.settings));
    },
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let port: MemoryVaultPort | null = null;

async function mountDay(files: Record<string, string> = {}): Promise<{
  shell: TendShell;
  host: ReturnType<typeof createHost>;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
  current = new Date(NOW.getTime());
  const repo = new MarkdownTendRepository({ port, now: () => current });
  await repo.initialize();

  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = repo;

  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => current,
    initialView: 'day',
  });
  await flush();
  return { shell, host, repo, port, root: shell.root };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function rowsIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-day-task')];
}

function titlesIn(root: HTMLElement): string[] {
  return rowsIn(root).map((row) => row.querySelector('.tend-day-tasktitle')?.textContent ?? '');
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  const row = rowsIn(root).find(
    (item) => item.querySelector('.tend-day-tasktitle')?.textContent === title,
  );
  if (!row) throw new Error(`找不到任务行：${title}`);
  return row;
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  port = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('日待办数据口径（F-34 / F-38）', () => {
  it('只渲染计划日 / 截止日等于今天与逾期未完成的任务', async () => {
    const { root } = await mountDay();
    expect(titlesIn(root)).toEqual([
      '修复导出边界',
      '承接一项',
      '计划日任务',
      '今天完成',
      '结果已有',
    ]);
  });

  it('标题栏是真实日期、未完成数与估时合计', async () => {
    const { root } = await mountDay();
    expect(root.querySelector('.tend-day-date')?.textContent).toBe('今日 · 3月4日 周三');
    // 未完成：90 + 45 + 30 = 165 → 2h45m；「今天完成」「结果已有」不计估时
    expect(root.querySelector('.tend-day-meta')?.textContent).toBe('4 项 · 预计 2h45m');
  });

  it('结转项标注「承接自 MM-DD」，非结转项没有', async () => {
    const { root } = await mountDay();
    const carry = rowByTitle(root, '承接一项');
    expect(carry.getAttribute('data-tend-day-source')).toBe('carryover');
    expect(carry.querySelector('.tend-day-carry')?.textContent).toBe('承接自 03-01');
    expect(rowByTitle(root, '修复导出边界').querySelector('.tend-day-carry')).toBeNull();
  });

  it('每行渲染 Qn / 估时 / 项目 pill', async () => {
    const { root } = await mountDay();
    const row = rowByTitle(root, '修复导出边界');
    expect(row.querySelector('.tend-day-pill-q')?.textContent).toBe('Q1');
    expect(row.querySelector('.tend-day-pill-est')?.textContent).toBe('1h30m');
    expect(row.querySelector('.tend-day-pill-project')?.textContent).toBe('晨间工作台');
    expect(row.querySelector('.tend-day-pill-done')).toBeNull();
  });

  it('设置了完成时间时，在项目名称后显示完成时间标签', async () => {
    const { root } = await mountDay();
    const row = rowByTitle(root, '今天完成');
    const pills = [...row.querySelectorAll('.tend-day-pill')].map((el) => el.textContent);
    expect(pills).toContain('完成 2026-03-04');
    const projectIndex = pills.indexOf(row.querySelector('.tend-day-pill-project')?.textContent ?? '');
    const doneIndex = pills.indexOf('完成 2026-03-04');
    if (projectIndex >= 0) {
      expect(doneIndex).toBeGreaterThan(projectIndex);
    }
    expect(row.querySelector('.tend-day-pill-done')?.textContent).toBe('完成 2026-03-04');
  });
});

describe('勾选与完成度（F-39 / F-40）', () => {
  it('点整行写回 - [x] 并实时更新计数、时长与环形图', async () => {
    const { root, port: vault } = await mountDay();
    expect(root.querySelector('.tend-day-percent')?.textContent).toBe('20%');
    expect(root.querySelector('[data-tend-day-ring]')?.getAttribute('stroke-dasharray')).toBe(
      '20 100',
    );
    expect(root.querySelector('.tend-day-caption')?.textContent).toBe('1 / 5 已完成');

    rowByTitle(root, '修复导出边界').click();
    await flush();

    expect(vault.peek(INBOX)).toContain(`- [x] 修复导出边界`);
    expect(root.querySelector('.tend-day-meta')?.textContent).toBe('3 项 · 预计 1h15m');
    expect(root.querySelector('.tend-day-caption')?.textContent).toBe('2 / 5 已完成');
    expect(root.querySelector('.tend-day-percent')?.textContent).toBe('40%');
    expect(root.querySelector('[data-tend-day-ring]')?.getAttribute('stroke-dasharray')).toBe(
      '40 100',
    );
  });

  it('复选框点击只切换一次完成状态（不会因冒泡切两次）', async () => {
    const { root, port: vault } = await mountDay();
    rowByTitle(root, '计划日任务').querySelector<HTMLElement>('.tend-day-cb')!.click();
    await flush();
    const line = (vault.peek(INBOX) ?? '')
      .split('\n')
      .find((item: string) => item.includes('计划日任务')) ?? '';
    expect(line?.startsWith('- [x]')).toBe(true);
  });
});

describe('番茄钟（F-36）', () => {
  it('点 ⚡ 开始、再点停止，秒数累加进设置且不勾选任务', async () => {
    const { root, host, port: vault } = await mountDay();
    const before = vault.peek(INBOX);
    const row = rowByTitle(root, '修复导出边界');
    const bolt = row.querySelector<HTMLElement>('[data-tend-day-task-focus]')!;

    bolt.click();
    await flush();
    expect(host.settings.timerStatus).toBe('running');
    expect(bolt.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.tend-day-btn.tend-on')).not.toBeNull();

    current = new Date(NOW.getTime() + 125_000);
    bolt.click();
    await flush();

    expect(host.settings.timerStatus).toBe('idle');
    expect(host.settings.timerAccumulatedSeconds).toBe(125);
    expect(host.saved.some((item) => item.timerStatus === 'running')).toBe(true);
    // 闪电不切换完成，也不写任何内容进笔记
    expect(vault.peek(INBOX)).toBe(before);
    expect(bolt.getAttribute('aria-pressed')).toBe('false');
  });

  it('没有进行中的专注时，标题栏「专注」按钮开始通用计时', async () => {
    const { root, host } = await mountDay();
    const head = root.querySelector<HTMLElement>('[data-tend-day-focus]')!;
    head.click();
    await flush();
    expect(host.settings.timerStatus).toBe('running');

    current = new Date(NOW.getTime() + 60_000);
    head.click();
    await flush();
    expect(host.settings.timerStatus).toBe('idle');
    expect(host.settings.timerAccumulatedSeconds).toBe(60);
  });
});

describe('任务结果（F-41）', () => {
  it('选中任务后点结果 pill，写回 #结果/… 并刷新计数', async () => {
    const { root, port: vault } = await mountDay();
    const select = root.querySelector<HTMLSelectElement>('[data-tend-day-result-target]')!;
    const id = [...select.options].find((option) => option.textContent === '修复导出边界')!.value;
    select.value = id;
    select.dispatchEvent(new Event('change'));
    await flush();

    root.querySelector<HTMLElement>('[data-tend-day-result="partial"]')!.click();
    await flush();

    expect(vault.peek(INBOX)).toContain('#结果/部分');
    expect(
      rowByTitle(root, '修复导出边界').querySelector('.tend-day-pill-result')?.textContent,
    ).toBe('部分');
    // 已有结果的「结果已有」原本是顺利，总数应为顺利 1 + 部分 1
    expect(
      root.querySelector('[data-tend-day-result="partial"] b')?.textContent,
    ).toBe('1');
    expect(
      root.querySelector('[data-tend-day-result="smooth"] b')?.textContent,
    ).toBe('1');
  });

  it('再点同一档结果保留记录（幂等，不重复加标签）', async () => {
    const { root, port: vault } = await mountDay();
    root.querySelector<HTMLElement>('[data-tend-day-result="smooth"]')!.click();
    await flush();
    root.querySelector<HTMLElement>('[data-tend-day-result="smooth"]')!.click();
    await flush();
    const line = (vault.peek(INBOX) ?? '')
      .split('\n')
      .find((item: string) => item.includes('修复导出边界')) ?? '';
    expect(line?.match(/#结果\/顺利/g)).toHaveLength(1);
  });
});

describe('空态与跳转（F-43 / F-35）', () => {
  it('今天没有任务时显示空态与按钮，列表隐藏', async () => {
    const { root, port: vault } = await mountDay({
      [INBOX]: '# 收件箱\n\n- [ ] 无日期任务 #Q1\n- [ ] 未来任务 #Q1 📅 2026-03-09\n',
    });
    expect(vault).not.toBeNull();
    expect(rowsIn(root)).toHaveLength(0);
    const empty = root.querySelector<HTMLElement>('.tend-day-empty')!;
    expect(empty.hidden).toBe(false);
    expect(empty.querySelector('.tend-day-emptytext')?.textContent).toBe(
      '今天没有任务，去四象限挑一件',
    );
    expect(root.querySelector<HTMLElement>('.tend-day-body')?.hidden).toBe(true);
    expect(root.querySelector('.tend-day-meta')?.textContent).toBe('今天没有任务');

    empty.querySelector<HTMLElement>('[data-tend-day-empty-go]')!.click();
    await flush();
    expect(shell?.currentView).toBe('todo');
  });

  it('＋任务 打开全局新建任务弹框并默认今天日期', async () => {
    const { root } = await mountDay();
    root.querySelector<HTMLElement>('[data-tend-day-add]')!.click();
    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    const input = modal!.querySelector<HTMLInputElement>('[data-tend-field="title"]');
    expect(input).not.toBeNull();
    expect(modal!.querySelector('[data-tend-natural-input]')).toBeNull();
    expect(modal!.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value).toBe(
      '2026-03-04',
    );
  });
});
