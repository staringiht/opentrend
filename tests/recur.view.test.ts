// @vitest-environment jsdom
/**
 * 循环任务视图交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖 F-109–F-123 的关键路径：
 * - 双栏骨架、四筛选计数与过滤、「今日执行」按 nextRun 过滤；
 * - 真空库 / 筛选为空两种空态（一个带按钮、一个不带）；
 * - 规则卡与详情来自真实字段（不写死 12/14）；
 * - `＋` 与空态主按钮都走真实新建，写坏表达式只提示不落盘；
 * - `−` 真折叠左栏；暂停 / 恢复写回 status；
 * - 删除必须二次确认，确认后进回收站，取消则零执行。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { renderInstanceLine } from '../src/storage/recurrence';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const TODAY = '2026-03-04';

function ruleFile(
  title: string,
  expression: string,
  status: 'active' | 'paused',
  nextDue: string,
  extra: Record<string, string | number> = {},
  body = '备注文本',
): string {
  const fields = {
    tend: 'recurrence',
    title,
    rule: expression,
    status,
    nextDue,
    start: '2026-01-04',
    ...extra,
  };
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join('\n')}\n---\n${body}\n`;
}

const RULES: Record<string, string> = {
  'Tend/循环/今日收尾.md': ruleFile('今日收尾', 'every day', 'active', TODAY, {
    estimate: 15,
    generatedCount: 32,
  }, '关掉多余的标签页，把明天第一件事写下来。'),
  'Tend/循环/每周复盘.md': ruleFile('每周复盘', 'every week on Sunday', 'active', '2026-03-08', {
    estimate: 30,
    generatedCount: 9,
  }),
  'Tend/循环/月度整理.md': ruleFile('月度整理', 'every month on the last day', 'paused', '2026-03-31', {
    estimate: 60,
    generatedCount: 4,
  }),
};

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.7',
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
let port: MemoryVaultPort | null = null;

async function mountRecur(files: Record<string, string> = RULES): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  port = new MemoryVaultPort({ 'Tend/收件箱.md': '# 收件箱\n', ...files });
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
    initialView: 'recur',
  });
  await flush();
  return { shell, repo, port, root: shell.root };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function cards(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-rcard')];
}

function cardByName(root: HTMLElement, name: string): HTMLElement {
  const found = cards(root).find(
    (card) => card.querySelector('.tend-rcard-name')?.textContent === name,
  );
  if (!found) throw new Error(`没有找到规则卡：${name}`);
  return found;
}

function filterButton(root: HTMLElement, id: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`[data-tend-recur-filter="${id}"]`)!;
}

function filterCount(root: HTMLElement, id: string): string {
  return filterButton(root, id).querySelector('.tend-pjfilter-count')?.textContent ?? '';
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('循环任务：双栏与四筛选（F-109 / F-111 / F-115 / F-123）', () => {
  it('渲染 212px 左列表 + 右侧空态，规则卡来自真实字段', async () => {
    const { root } = await mountRecur();
    expect(root.querySelector('.tend-pjwrap')).not.toBeNull();
    expect(root.querySelector('.tend-pjside')).not.toBeNull();
    expect(root.querySelector('[data-tend-recur-blank]')).not.toBeNull();
    expect(
      root.querySelector('[data-tend-recur-blank]')?.textContent,
    ).toContain('选择一个循环任务开始');

    const first = cardByName(root, '今日收尾');
    expect(first.textContent).toContain('活跃');
    expect(first.textContent).toContain('every day');
    expect(first.textContent).toContain('今天');
    expect(first.textContent).toContain('已完成 32 次');
    // 不写死原型的 12/14
    expect(first.textContent).not.toContain('12/14');
    expect(cards(root)).toHaveLength(3);
  });

  it('四筛选计数实时，点击过滤列表', async () => {
    const { root } = await mountRecur();
    expect(filterCount(root, 'all')).toBe('3');
    expect(filterCount(root, 'today')).toBe('1');
    expect(filterCount(root, 'active')).toBe('2');
    expect(filterCount(root, 'paused')).toBe('1');

    filterButton(root, 'today').click();
    await flush();
    expect(cards(root)).toHaveLength(1);
    expect(cards(root)[0].querySelector('.tend-rcard-name')?.textContent).toBe('今日收尾');
    expect(filterButton(root, 'today').classList.contains('tend-on')).toBe(true);

    filterButton(root, 'paused').click();
    await flush();
    expect(cards(root)).toHaveLength(1);
    expect(cards(root)[0].querySelector('.tend-rcard-name')?.textContent).toBe('月度整理');
    expect(cards(root)[0].querySelector('.tend-rbadge')?.textContent).toBe('暂停');

    filterButton(root, 'all').click();
    await flush();
    expect(cards(root)).toHaveLength(3);
  });

  it('今日执行只认 nextRun 等于今天，不看 status', async () => {
    const { root, repo } = await mountRecur({
      'Tend/循环/今天暂停.md': ruleFile('今天暂停', 'every day', 'paused', TODAY),
      'Tend/循环/明天活跃.md': ruleFile('明天活跃', 'every day', 'active', '2026-03-05'),
    });
    await flush();
    filterButton(root, 'today').click();
    await flush();
    const names = cards(root).map((card) => card.querySelector('.tend-rcard-name')?.textContent);
    expect(names).toEqual(['今天暂停']);
    const rules = await repo.listRecurrenceRules();
    expect(rules.every((rule) => rule.status !== ('today' as unknown as 'active'))).toBe(true);
  });
});

describe('循环任务：空态（F-112 / F-113）', () => {
  it('真空库：图标 + 暂无循环任务 + 创建第一个循环任务', async () => {
    const { root } = await mountRecur({});
    const empty = root.querySelector<HTMLElement>('[data-tend-recur-empty="library"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('暂无循环任务');
    const button = empty?.querySelector<HTMLButtonElement>('[data-tend-recur-create]');
    expect(button?.textContent).toBe('创建第一个循环任务');
  });

  it('筛选为空：只有文案，没有按钮', async () => {
    // 只有一条活跃规则时点「暂停」，筛选必然为空
    const { root } = await mountRecur({
      'Tend/循环/每周复盘.md': RULES['Tend/循环/每周复盘.md'],
    });
    filterButton(root, 'paused').click();
    await flush();
    const empty = root.querySelector<HTMLElement>('[data-tend-recur-empty="filter"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('该分类下暂无循环任务');
    expect(empty?.querySelector('button')).toBeNull();
    expect(root.querySelector('[data-tend-recur-blank]')).not.toBeNull();
  });
});

describe('循环任务：详情（F-116 / F-117 / F-118 / F-119）', () => {
  it('三卡、完成次数与规则字段都来自真实规则', async () => {
    const { root } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();

    const detail = root.querySelector<HTMLElement>('[data-tend-recur-detail]');
    expect(detail).not.toBeNull();
    const boxes = [...detail!.querySelectorAll('.tend-rbox')];
    expect(boxes[0].textContent).toContain('重复规则');
    expect(boxes[0].textContent).toContain('every week on Sunday');
    expect(boxes[1].textContent).toContain('目标时间');
    expect(boxes[1].textContent).toContain('30 分钟');
    expect(boxes[2].textContent).toContain('下次执行');
    expect(boxes[2].textContent).toContain('还有 4 天');

    expect(detail?.textContent).toContain('已完成 9 次');
    // 没有计划总次数就不编造百分比
    expect(detail?.textContent).not.toMatch(/\d+%/);

    const fields = [...detail!.querySelectorAll('.tend-rfield')].map((chip) => chip.textContent);
    expect(fields.some((text) => text?.startsWith('频率：每周'))).toBe(true);
    expect(fields.some((text) => text?.startsWith('状态：活跃'))).toBe(true);
    expect(detail?.textContent).not.toMatch(/recurrenceType|targetTime|nextRun|recurring_tasks/);

    // 备注取规则笔记正文
    expect(detail?.textContent).toContain('备注文本');
  });

  it('未选中时右侧是空态，点中后出现详情', async () => {
    const { root } = await mountRecur();
    expect(root.querySelector('[data-tend-recur-detail]')).toBeNull();
    cardByName(root, '今日收尾').click();
    await flush();
    expect(root.querySelector('[data-tend-recur-blank]')).toBeNull();
    expect(root.querySelector('[data-tend-recur-detail]')).not.toBeNull();
  });
});

describe('循环任务：新建（F-110 / F-112 / F-114）', () => {
  function createButton(modal: HTMLElement): HTMLButtonElement {
    return [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '创建',
    )!;
  }

  it('`＋` 打开模态，点选「每季」创建真实规则文件并选中', async () => {
    const { root, repo, port: vault } = await mountRecur();
    root.querySelector<HTMLButtonElement>('[data-tend-recur-add]')!.click();
    await flush();

    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    const titleInput = modal!.querySelector<HTMLInputElement>('.tend-pjtext')!;
    setInput(titleInput, '季度检查');

    // 不再有英文表达式自由输入；点选「每季」即可。
    expect(modal!.querySelector('input[placeholder*="every"]')).toBeNull();
    modal!.querySelector<HTMLButtonElement>('[data-tend-recur-freq="quarter"]')!.click();

    createButton(modal!).click();
    await flush();

    expect(root.querySelector('.tend-modal')).toBeNull();
    const rules = await repo.listRecurrenceRules();
    const created = rules.find((rule) => rule.title === '季度检查');
    expect(created?.expression).toBe('every quarter');
    const paths = vault.paths().filter((path) => path.startsWith('Tend/循环/'));
    expect(paths.some((path) => path.includes('季度检查'))).toBe(true);
    expect(cards(root).some((card) => card.textContent?.includes('季度检查'))).toBe(true);
    expect(root.querySelector('[data-tend-recur-detail]')?.textContent).toContain('季度检查');
    expect(toastText(root)).toContain('已创建循环任务');
  });

  it('五个中文频率选项都可点选，映射到解析器接受的英文表达式', async () => {
    const cases = [
      { id: 'day', label: '每天', expression: 'every day' },
      { id: 'week', label: '每周', expression: 'every week' },
      { id: 'month', label: '每月', expression: 'every month' },
      { id: 'quarter', label: '每季', expression: 'every quarter' },
      { id: 'year', label: '每年', expression: 'every year' },
    ] as const;

    for (const item of cases) {
      const { root, repo } = await mountRecur({});
      root.querySelector<HTMLButtonElement>('[data-tend-recur-add]')!.click();
      await flush();
      const modal = root.querySelector<HTMLElement>('.tend-modal')!;

      const options = [...modal.querySelectorAll<HTMLButtonElement>('[data-tend-recur-freq]')];
      expect(options.map((button) => button.textContent)).toEqual([
        '每天',
        '每周',
        '每月',
        '每季',
        '每年',
      ]);
      // 默认选中「每天」，填个标题就能创建
      const defaultOption = modal.querySelector<HTMLButtonElement>('[data-tend-recur-freq="day"]')!;
      expect(defaultOption.getAttribute('aria-checked')).toBe('true');
      expect(defaultOption.classList.contains('tend-on')).toBe(true);

      const chosen = modal.querySelector<HTMLButtonElement>(
        `[data-tend-recur-freq="${item.id}"]`,
      )!;
      chosen.click();
      expect(chosen.getAttribute('aria-checked')).toBe('true');
      if (item.id !== 'day') {
        expect(defaultOption.getAttribute('aria-checked')).toBe('false');
      }

      setInput(modal.querySelector<HTMLInputElement>('.tend-pjtext')!, `规则-${item.id}`);
      createButton(modal).click();
      await flush();

      const created = (await repo.listRecurrenceRules()).find(
        (rule) => rule.title === `规则-${item.id}`,
      );
      expect(created?.expression).toBe(item.expression);
      shell!.destroy();
      shell = null;
      container!.remove();
      container = null;
      document.body.innerHTML = '';
    }
  });

  it('开始日期可用月历面板点选，存储仍为 YYYY-MM-DD', async () => {
    const { root, repo } = await mountRecur({});
    root.querySelector<HTMLButtonElement>('[data-tend-recur-add]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;

    const startInput = modal.querySelector<HTMLInputElement>('[data-tend-recur-start]')!;
    expect(startInput.value).toBe(TODAY);

    // 打开日历面板：星期标题 + 日期格 + 下月/上月
    const toggle = modal.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!;
    toggle.click();
    const panel = modal.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    expect(panel.querySelectorAll('.tend-dp-weekday')).toHaveLength(7);
    expect(panel.querySelector('[data-tend-dp-next]')).not.toBeNull();
    expect(panel.querySelector('[data-tend-dp-prev]')).not.toBeNull();

    panel.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-10"]')!.click();
    expect(startInput.value).toBe('2026-03-10');
    expect(panel.hidden).toBe(true);

    setInput(modal.querySelector<HTMLInputElement>('.tend-pjtext')!, '点选日期规则');
    createButton(modal).click();
    await flush();

    const created = (await repo.listRecurrenceRules()).find(
      (rule) => rule.title === '点选日期规则',
    );
    expect(created?.startDate).toBe('2026-03-10');
    expect(created?.nextRun).toBe('2026-03-10');
  });

  it('标题为空时只提示，不写文件，模态保持打开', async () => {
    const { root, port: vault } = await mountRecur();
    const before = vault.paths().length;
    filterButton(root, 'paused').click();
    await flush();

    root.querySelector<HTMLButtonElement>('[data-tend-recur-add]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    createButton(modal).click();
    await flush();

    expect(vault.paths().length).toBe(before);
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    expect(toastText(root)).toContain('循环任务名称');
  });

  it('空态主按钮打开同一个新建模态（不是演示灌入）', async () => {
    const { root, port: vault } = await mountRecur({});
    root.querySelector<HTMLButtonElement>('[data-tend-recur-create]')!.click();
    await flush();
    expect(root.querySelector('.tend-modal')).not.toBeNull();

    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    setInput(modal.querySelector<HTMLInputElement>('.tend-pjtext')!, '第一条规则');
    // 默认「每天」，无需选择
    createButton(modal).click();
    await flush();

    expect(vault.paths().some((path) => path.includes('第一条规则'))).toBe(true);
    // 只写入用户新建的那一条，没有演示种子
    expect(cards(root)).toHaveLength(1);
  });
});

describe('循环任务：折叠（F-110）', () => {
  it('`−` 真正折叠左栏，展开按钮复原', async () => {
    const { root } = await mountRecur();
    const side = root.querySelector<HTMLElement>('.tend-recur-side')!;
    const expand = root.querySelector<HTMLButtonElement>('[data-tend-recur-expand]')!;
    expect(side.hidden).toBe(false);
    expect(expand.hidden).toBe(true);

    root.querySelector<HTMLButtonElement>('[data-tend-recur-collapse]')!.click();
    expect(side.hidden).toBe(true);
    expect(expand.hidden).toBe(false);
    expect(root.querySelector('.tend-pjwrap')?.classList.contains('tend-pjwrap-collapsed')).toBe(
      true,
    );

    expand.click();
    expect(side.hidden).toBe(false);
    expect(expand.hidden).toBe(true);
  });
});

describe('循环任务：暂停 / 恢复与删除（F-120 / F-121）', () => {
  it('暂停写回 status 并刷新筛选计数', async () => {
    const { root, repo } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();
    const toggle = root.querySelector<HTMLButtonElement>('[data-tend-recur-toggle]')!;
    expect(toggle.textContent).toBe('暂停');
    toggle.click();
    await flush();

    const saved = await repo.getRecurrenceRule('Tend/循环/每周复盘.md');
    expect(saved?.status).toBe('paused');
    expect(filterCount(root, 'paused')).toBe('2');
    expect(filterCount(root, 'active')).toBe('1');
    expect(toastText(root)).toContain('已暂停');
    expect(root.querySelector<HTMLButtonElement>('[data-tend-recur-toggle]')!.textContent).toBe(
      '恢复',
    );

    root.querySelector<HTMLButtonElement>('[data-tend-recur-toggle]')!.click();
    await flush();
    expect((await repo.getRecurrenceRule('Tend/循环/每周复盘.md'))?.status).toBe('active');
    expect(toastText(root)).toContain('已恢复');
  });

  it('删除先二次确认，取消则零执行', async () => {
    const { root, port: vault } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();
    const path = 'Tend/循环/每周复盘.md';

    root.querySelector<HTMLButtonElement>('[data-tend-recur-delete]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal?.textContent).toContain('确定删除');
    const cancel = [...modal!.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '取消',
    );
    cancel!.click();
    await flush();

    expect(vault.paths()).toContain(path);
    expect(cards(root)).toHaveLength(3);
    expect(root.querySelector('[data-tend-recur-detail]')).not.toBeNull();
  });

  it('确认后移入回收站、清空选中并回到右侧空态', async () => {
    const { root, port: vault } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();
    const path = 'Tend/循环/每周复盘.md';

    root.querySelector<HTMLButtonElement>('[data-tend-recur-delete]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    const confirm = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '删除',
    );
    confirm!.click();
    await flush();

    expect(vault.paths()).not.toContain(path);
    expect(vault.trashedPaths).toContain(path);
    expect(cards(root)).toHaveLength(2);
    expect(root.querySelector('[data-tend-recur-detail]')).toBeNull();
    expect(root.querySelector('[data-tend-recur-blank]')).not.toBeNull();
    expect(toastText(root)).toContain('已移入回收站');
  });

  it('回收站失败（文件仍在库）：文件保留、不 toast 成功、给出失败提示（C4）', async () => {
    const { root, port: vault } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();
    const path = 'Tend/循环/每周复盘.md';
    vault.trashBehavior = 'keep';

    root.querySelector<HTMLButtonElement>('[data-tend-recur-delete]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '删除')!
      .click();
    await flush();

    // 文件还在库里，没有进回收站记录
    expect(vault.exists(path)).toBe(true);
    expect(vault.trashedPaths).not.toContain(path);
    expect(vault.trashCalls).toContain(path);
    // 卡片不会被假删除
    expect(cards(root)).toHaveLength(3);
    // 界面诚实：不出现成功文案，出现失败提示
    const text = toastText(root);
    expect(text).not.toContain('已移入回收站');
    expect(text).toContain('删除失败');
    expect(text).toContain('无法移入回收站');
  });

  it('trash 抛错：同样不误报成功，失败提示带底层信息（C4）', async () => {
    const { root, port: vault } = await mountRecur();
    cardByName(root, '每周复盘').click();
    await flush();
    const path = 'Tend/循环/每周复盘.md';
    vault.trashBehavior = 'throw';

    root.querySelector<HTMLButtonElement>('[data-tend-recur-delete]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '删除')!
      .click();
    await flush();

    expect(vault.exists(path)).toBe(true);
    const text = toastText(root);
    expect(text).not.toContain('已移入回收站');
    expect(text).toContain('删除失败');
  });
});

describe('循环任务：批量操作（F-110 `☰`）', () => {
  function bulkButton(root: HTMLElement, name: string): HTMLButtonElement {
    return root.querySelector<HTMLButtonElement>(`[data-tend-recur-bulk-${name}]`)!;
  }

  function enterBulk(root: HTMLElement): void {
    root.querySelector<HTMLButtonElement>('[data-tend-recur-bulk]')!.click();
  }

  it('`☰` 进入批量模式：出现批量条，卡片变可多选', async () => {
    const { root } = await mountRecur();
    const bar = root.querySelector<HTMLElement>('[data-tend-recur-bulkbar]')!;
    expect(bar.hidden).toBe(true);

    enterBulk(root);
    expect(bar.hidden).toBe(false);
    expect(root.querySelector('[data-tend-recur-bulk]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelectorAll('.tend-rcard[role="checkbox"]')).toHaveLength(3);
    expect(root.querySelector('[data-tend-recur-bulkblank]')).not.toBeNull();
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 0 / 3');

    // 点击不再打开详情，只是选中
    cardByName(root, '每周复盘').click();
    await flush();
    expect(cardByName(root, '每周复盘').getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('[data-tend-recur-detail]')).toBeNull();
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 1 / 3');

    // 再点一次取消选择
    cardByName(root, '每周复盘').click();
    await flush();
    expect(cardByName(root, '每周复盘').getAttribute('aria-checked')).toBe('false');
  });

  it('批量暂停只写选中项，保留未选中的状态并刷新筛选计数', async () => {
    const { root, repo } = await mountRecur();
    enterBulk(root);
    await flush();
    cardByName(root, '今日收尾').click();
    cardByName(root, '每周复盘').click();
    await flush();

    bulkButton(root, 'pause').click();
    await flush();

    expect((await repo.getRecurrenceRule('Tend/循环/今日收尾.md'))?.status).toBe('paused');
    expect((await repo.getRecurrenceRule('Tend/循环/每周复盘.md'))?.status).toBe('paused');
    // 未选中的规则保持原状
    expect((await repo.getRecurrenceRule('Tend/循环/月度整理.md'))?.status).toBe('paused');
    expect(filterCount(root, 'paused')).toBe('3');
    expect(filterCount(root, 'active')).toBe('0');
    expect(toastText(root)).toContain('已暂停 2 条');
    // 动作完成后清空选择，避免重复执行
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 0 / 3');
  });

  it('批量恢复只改动暂停中的那几条', async () => {
    const { root, repo } = await mountRecur();
    enterBulk(root);
    await flush();
    bulkButton(root, 'all').click();
    await flush();
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 3 / 3');

    bulkButton(root, 'resume').click();
    await flush();

    expect((await repo.getRecurrenceRule('Tend/循环/月度整理.md'))?.status).toBe('active');
    expect((await repo.getRecurrenceRule('Tend/循环/今日收尾.md'))?.status).toBe('active');
    expect(filterCount(root, 'active')).toBe('3');
    expect(toastText(root)).toMatch(/已恢复 1 条/);
    expect(toastText(root)).toContain('2 条已是恢复状态');
  });

  it('批量删除二次确认，取消则什么都不执行', async () => {
    const { root, port: vault, repo } = await mountRecur();
    enterBulk(root);
    await flush();
    cardByName(root, '今日收尾').click();
    cardByName(root, '月度整理').click();
    await flush();

    bulkButton(root, 'delete').click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal?.textContent).toContain('确定删除 2 条循环任务');
    const cancel = [...modal!.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '取消',
    );
    cancel!.click();
    await flush();

    expect(vault.paths()).toContain('Tend/循环/今日收尾.md');
    expect(vault.paths()).toContain('Tend/循环/月度整理.md');
    expect(await repo.getRecurrenceRule('Tend/循环/今日收尾.md')).not.toBeNull();
    expect(cards(root)).toHaveLength(3);
    // 取消后仍留在批量模式与原有选择
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 2 / 3');
  });

  it('确认后逐条移入回收站，退出批量模式回到普通列表', async () => {
    const { root, port: vault } = await mountRecur();
    enterBulk(root);
    await flush();
    cardByName(root, '今日收尾').click();
    cardByName(root, '月度整理').click();
    await flush();

    bulkButton(root, 'delete').click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    const confirm = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '删除',
    );
    confirm!.click();
    await flush();

    expect(vault.paths()).not.toContain('Tend/循环/今日收尾.md');
    expect(vault.paths()).not.toContain('Tend/循环/月度整理.md');
    expect(vault.trashedPaths).toContain('Tend/循环/今日收尾.md');
    expect(vault.trashedPaths).toContain('Tend/循环/月度整理.md');
    expect(cards(root)).toHaveLength(1);
    expect(toastText(root)).toContain('已将 2 条循环任务移入回收站');

    // 退出批量模式：批量条隐藏，卡片恢复普通语义
    bulkButton(root, 'exit').click();
    await flush();
    expect(root.querySelector<HTMLElement>('[data-tend-recur-bulkbar]')!.hidden).toBe(true);
    expect(root.querySelectorAll('.tend-rcard[role="checkbox"]')).toHaveLength(0);
    expect(root.querySelector('.tend-rcard')?.getAttribute('role')).toBe('listitem');
    expect(root.querySelector('[data-tend-recur-blank]')).not.toBeNull();
  });

  it('没有选中时动作不写回，只提示', async () => {
    const { root, repo } = await mountRecur();
    enterBulk(root);
    await flush();
    expect(bulkButton(root, 'pause').disabled).toBe(true);

    bulkButton(root, 'pause').click();
    await flush();
    expect((await repo.listRecurrenceRules()).filter((rule) => rule.status === 'active')).toHaveLength(2);
  });

  it('批量模式切换筛选后，选中项收敛到仍可见的规则', async () => {
    const { root } = await mountRecur();
    enterBulk(root);
    await flush();
    bulkButton(root, 'all').click();
    await flush();
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 3 / 3');

    filterButton(root, 'paused').click();
    await flush();
    // 暂停筛选下只有「月度整理」，其余两条的选中被丢弃
    expect(cards(root)).toHaveLength(1);
    expect(root.querySelector('[data-tend-recur-bulkcount]')?.textContent).toBe('已选 1 / 1');
  });
});


describe('循环任务：按完成日计算与结束日（补强）', () => {
  function createButton(modal: HTMLElement): HTMLButtonElement {
    return [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '创建',
    )!;
  }

  function modalButton(modal: HTMLElement, label: string): HTMLButtonElement {
    return [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent === label,
    )!;
  }

  it('新建开关落盘为 when done，结束日期用月历选择并能显示', async () => {
    const { root, repo } = await mountRecur({});
    root.querySelector<HTMLButtonElement>('[data-tend-recur-add]')!.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;

    const switchInput = modal.querySelector<HTMLInputElement>('[data-tend-recur-whendone]')!;
    expect(switchInput.checked).toBe(false);
    expect(modal.textContent).toContain('下次按完成日计算');
    expect(modal.textContent).not.toContain('when done');
    switchInput.click();
    expect(switchInput.checked).toBe(true);

    // 结束日期用共用月历面板，不是纯文本框
    const endInput = modal.querySelector<HTMLInputElement>('[data-tend-recur-end]')!;
    const endPicker = endInput.closest<HTMLElement>('.tend-datepicker')!;
    endPicker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    endPicker.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-20"]')!.click();
    expect(endInput.value).toBe('2026-03-20');

    setInput(modal.querySelector<HTMLInputElement>('.tend-pjtext')!, '按完成日复盘');
    createButton(modal).click();
    await flush();

    const created = (await repo.listRecurrenceRules()).find(
      (rule) => rule.title === '按完成日复盘',
    );
    expect(created?.expression).toBe('every day when done');
    expect(created?.whenDone).toBe(true);
    expect(created?.endDate).toBe('2026-03-20');
    const detail = root.querySelector<HTMLElement>('[data-tend-recur-detail]');
    expect(detail?.textContent).toContain('every day when done · 按完成日计算');
    expect(detail?.textContent).toContain('结束日期：2026年3月20日');
  });

  it('结束日期可修改与清空，详情不再显示结束项', async () => {
    const { root, repo } = await mountRecur({
      'Tend/循环/带结束日.md': ruleFile('带结束日', 'every week', 'active', '2026-03-08', {
        end: '2026-03-10',
      }),
    });
    await flush();
    cardByName(root, '带结束日').click();
    await flush();
    expect(root.querySelector('[data-tend-recur-detail]')?.textContent).toContain(
      '结束日期：2026年3月10日',
    );

    const edit = root.querySelector<HTMLButtonElement>('[data-tend-recur-end-edit]')!;
    expect(edit.textContent).toBe('修改结束日期');
    edit.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    const input = modal.querySelector<HTMLInputElement>('[data-tend-recur-end-edit-input]')!;
    expect(input.value).toBe('2026-03-10');
    modal.querySelector<HTMLButtonElement>('[data-tend-recur-end-edit-clear]')!.click();
    expect(input.value).toBe('');
    modalButton(modal, '保存').click();
    await flush();

    expect((await repo.getRecurrenceRule('Tend/循环/带结束日.md'))?.endDate).toBeUndefined();
    expect(root.querySelector('[data-tend-recur-detail]')?.textContent).not.toContain('结束日期：');
    expect(toastText(root)).toContain('已清除结束日期');
  });

  it('结束日期短弹层点开月历后，当月网格挂在弹层内且可见标记为未隐藏', async () => {
    const { root } = await mountRecur({
      'Tend/循环/带结束日.md': ruleFile('带结束日', 'every week', 'active', '2026-03-08', {
        end: '2026-03-10',
      }),
    });
    await flush();
    cardByName(root, '带结束日').click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-recur-end-edit]')!.click();
    await flush();

    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    const card = modal.querySelector<HTMLElement>('.tend-modal-card')!;
    expect(card.classList.contains('tend-modal-card-calendar')).toBe(true);

    const toggle = modal.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!;
    toggle.click();
    await flush();

    const panel = modal.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(card.contains(panel)).toBe(true);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    expect(panel.querySelectorAll('.tend-dp-weekday')).toHaveLength(7);
    expect(panel.querySelector('[data-tend-dp-day="2026-03-10"]')).not.toBeNull();
    expect(panel.querySelector('[data-tend-dp-day="2026-03-18"]')).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('已结束规则显示已结束、跳过按钮禁用，不改 status 为暂停', async () => {
    const { root, repo } = await mountRecur({
      'Tend/循环/过期规则.md': ruleFile('过期规则', 'every week', 'active', '2026-03-08', {
        end: '2026-03-01',
      }),
    });
    await flush();
    cardByName(root, '过期规则').click();
    await flush();

    expect(root.querySelector('.tend-rcard .tend-rbadge')?.textContent).toBe('已结束');
    expect(root.querySelector('[data-tend-recur-detail]')?.textContent).toContain('状态：已结束');
    expect(root.querySelector<HTMLButtonElement>('[data-tend-recur-skip]')!.disabled).toBe(true);
    expect((await repo.getRecurrenceRule('Tend/循环/过期规则.md'))?.status).toBe('active');
  });

  it('跳过本次先确认；确认后只删未完成行，已完成实例与规则都保留', async () => {
    const open = renderInstanceLine(
      {
        id: 'Tend/循环/每周复盘.md',
        title: '每周复盘',
        expression: 'every week on Sunday',
      },
      '2026-03-08',
    );
    const done = renderInstanceLine(
      {
        id: 'Tend/循环/每周复盘.md',
        title: '每周复盘',
        expression: 'every week on Sunday',
      },
      '2026-03-01',
    ).replace('- [ ]', '- [x]');
    const { root, repo, port: vault } = await mountRecur({
      ...RULES,
      'Tend/循环/实例.md': `# 循环实例\n\n${done}\n${open}\n`,
    });
    await flush();
    cardByName(root, '每周复盘').click();
    await flush();

    const skip = root.querySelector<HTMLButtonElement>('[data-tend-recur-skip]')!;
    expect(skip.disabled).toBe(false);
    skip.click();
    await flush();
    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal.textContent).toContain('规则继续');
    expect(modal.textContent).toContain('已完成的实例不会改动');
    expect(modal.textContent).toContain('2026年3月8日');
    modalButton(modal, '跳过本次').click();
    await flush();

    const saved = await repo.getRecurrenceRule('Tend/循环/每周复盘.md');
    expect(saved?.status).toBe('active');
    expect(saved?.nextRun).toBe('2026-03-15');
    const content = vault.peek('Tend/循环/实例.md')!;
    expect(content).toContain('- [x] 每周复盘');
    expect(content).toContain('📅 2026-03-01');
    expect(content).not.toContain('📅 2026-03-08');
    expect(toastText(root)).toContain('已跳过');
    expect(toastText(root)).toContain('下一次');
  });

  it('详情开关默认反映当前规则，打开后只改 rule 与未完成行的 🔁', async () => {
    const open = renderInstanceLine(
      {
        id: 'Tend/循环/每周复盘.md',
        title: '每周复盘',
        expression: 'every week on Sunday',
      },
      '2026-03-08',
    );
    const done = renderInstanceLine(
      {
        id: 'Tend/循环/每周复盘.md',
        title: '每周复盘',
        expression: 'every week on Sunday',
      },
      '2026-03-01',
    ).replace('- [ ]', '- [x]');
    const { root, repo, port: vault } = await mountRecur({
      ...RULES,
      'Tend/循环/实例.md': `# 循环实例\n\n${done}\n${open}\n`,
    });
    await flush();
    cardByName(root, '每周复盘').click();
    await flush();

    const detail = root.querySelector<HTMLElement>('[data-tend-recur-detail]')!;
    const switchInput = detail.querySelector<HTMLInputElement>(
      '[data-tend-recur-detail-whendone]',
    )!;
    expect(switchInput.checked).toBe(false);
    expect(detail.textContent).toContain('下次按完成日计算');
    expect(detail.querySelector('.tend-rswitch')?.textContent).not.toContain('when done');

    switchInput.click();
    await flush();

    const saved = await repo.getRecurrenceRule('Tend/循环/每周复盘.md');
    expect(saved?.expression).toBe('every week on Sunday when done');
    expect(saved?.whenDone).toBe(true);
    expect(saved?.startDate).toBe('2026-01-04');
    const content = vault.peek('Tend/循环/实例.md')!;
    expect(content).toContain('🔁 every week on Sunday when done');
    expect(content).toContain('- [x] 每周复盘');
    const doneLine = content.split('\n').find((line) => line.includes('📅 2026-03-01'))!;
    expect(doneLine).toContain('🔁 every week on Sunday');
    expect(doneLine).not.toContain('when done');
    expect(toastText(root)).toContain('按完成日计算');
    const refreshed = root.querySelector<HTMLElement>('[data-tend-recur-detail]')!;
    expect(
      refreshed.querySelector<HTMLInputElement>('[data-tend-recur-detail-whendone]')!.checked,
    ).toBe(true);
    expect(refreshed.textContent).toContain('every week on Sunday when done · 按完成日计算');
  });

  it('详情开关关闭后去掉 when done 后缀，未完成行同步，已完成实例不变', async () => {
    const open = renderInstanceLine(
      {
        id: 'Tend/循环/按完成日.md',
        title: '按完成日',
        expression: 'every day when done',
      },
      '2026-03-04',
    );
    const done = renderInstanceLine(
      {
        id: 'Tend/循环/按完成日.md',
        title: '按完成日',
        expression: 'every day when done',
      },
      '2026-03-01',
    ).replace('- [ ]', '- [x]');
    const { root, repo, port: vault } = await mountRecur({
      'Tend/循环/按完成日.md': ruleFile('按完成日', 'every day when done', 'active', '2026-03-04', {
        start: '2026-03-01',
      }),
      'Tend/循环/实例.md': `# 循环实例\n\n${done}\n${open}\n`,
    });
    await flush();
    cardByName(root, '按完成日').click();
    await flush();

    const switchInput = root.querySelector<HTMLInputElement>(
      '[data-tend-recur-detail-whendone]',
    )!;
    expect(switchInput.checked).toBe(true);
    switchInput.click();
    await flush();

    const saved = await repo.getRecurrenceRule('Tend/循环/按完成日.md');
    expect(saved?.expression).toBe('every day');
    expect(saved?.whenDone).toBe(false);
    expect(saved?.startDate).toBe('2026-03-01');
    const content = vault.peek('Tend/循环/实例.md')!;
    const openLine = content.split('\n').find((line) => line.includes('📅 2026-03-04'))!;
    const doneLine = content.split('\n').find((line) => line.includes('📅 2026-03-01'))!;
    expect(openLine).toContain('- [ ]');
    expect(openLine).toContain('🔁 every day');
    expect(openLine).not.toContain('when done');
    expect(doneLine).toContain('- [x]');
    expect(doneLine).toContain('🔁 every day when done');
    expect(toastText(root)).toContain('按计划日补齐到今天');
    expect(
      root.querySelector<HTMLInputElement>('[data-tend-recur-detail-whendone]')!.checked,
    ).toBe(false);
  });
});
