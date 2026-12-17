// @vitest-environment jsdom
/**
 * 项目视图交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 左栏四筛选计数与过滤、空态文案（F-73 / F-77 / F-108）；
 * - 项目卡：真实天数 / 剩余 / 进度条（F-74）；
 * - 点卡选中并同步重绘（F-75）；
 * - 新建项目真正写入 Tend/ 下 md（F-72 / F-78）；
 * - 删除必须二次确认，确认后进回收站（F-76）；
 * - 三 Tab 互斥、项目头日期取 start（F-79 / F-80）；
 * - 任务表 5 列、截止取真实到期日、勾选写回（F-98）；
 * - 状态胶囊循环写回并刷新计数（F-100）；
 * - 颜色 / 排期 / 目标写回（F-103 / F-105 / F-106）；
 * - 完成率环与三栏统计来自真实任务（F-102 / F-104）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { Project } from '../src/model/types';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const PROJECT_PATH = 'Tend/项目/晨间工作台.md';

const INBOX = `# 收件箱

- [x] 定下启动清单 #Q2 #项目/晨间工作台 ✅ 2026-02-20 ⏱ 30m
- [x] 记录一周起床时间 #Q2 #项目/晨间工作台 ✅ 2026-02-24 ⏱ 45m
- [ ] 调整桌面与灯光 #Q2 #项目/晨间工作台 📅 2026-03-08 ⏱ 40m
- [ ] 试跑三日晨间流程 #Q1 #项目/晨间工作台 📅 2026-03-10 ⏱ 60m
- [ ] 找同事确认安静时段 #Q3 #项目/晨间工作台 📅 2026-03-05 ⏱ 15m
- [ ] 无关任务 #Q4
`;

const PROJECTS: Record<string, string> = {
  [PROJECT_PATH]: `---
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

让每天开始工作的前 30 分钟不被打断
`,
  'Tend/项目/年度回顾.md': `---
tend: project
name: 年度回顾
tag: 年度回顾
color: "#65743A"
status: closed
start: 2025-11-01
end: 2025-12-20
created: 2025-10-20T02:00:00.000Z
---

整理年度记录
`,
  'Tend/项目/资料归档.md': `---
tend: project
name: 资料归档
tag: 资料归档
status: archived
created: 2025-08-20T06:20:00.000Z
---

把资料收进能检索的结构
`,
};

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
} {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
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
    async setNickname(nickname: string) {
      host.settings = { ...host.settings, nickname };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setMotto(motto: string) {
      host.settings = { ...host.settings, motto };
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

async function mountProject(
  files: Record<string, string> = {},
): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  port = new MemoryVaultPort({ 'Tend/收件箱.md': INBOX, ...PROJECTS, ...files });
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
    initialView: 'project',
  });
  await flush();
  // 项目按路径排序，默认选中第一个（年度回顾）；多数用例针对「晨间工作台」
  const home = shell.root.querySelector<HTMLElement>('[data-tend-project="Tend/项目/晨间工作台.md"]');
  home?.click();
  await flush();
  return { shell, repo, port, root: shell.root };
}

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function cards(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-pjcard')];
}

function cardByName(root: HTMLElement, name: string): HTMLElement {
  const found = cards(root).find(
    (card) => card.querySelector('.tend-pjcard-name')?.textContent === name,
  );
  if (!found) throw new Error(`没有找到项目卡：${name}`);
  return found;
}

function filterButton(root: HTMLElement, id: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`[data-tend-filter="${id}"]`)!;
}

function tabButton(root: HTMLElement, id: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`[data-tend-tab="${id}"]`)!;
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function frontMatterOf(content: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content ?? '');
  if (!block) return result;
  for (const line of block[1].split('\n')) {
    const match = /^([\w-]+):\s*(.*)$/.exec(line.trim());
    if (match) result[match[1]] = match[2].replace(/^"|"$/g, '');
  }
  return result;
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

describe('列表与筛选（F-71–F-74 / F-77 / F-108）', () => {
  it('渲染双栏、列表头与四筛选计数', async () => {
    const { root } = await mountProject();
    expect(root.querySelector('.tend-pjwrap')).not.toBeNull();
    expect(root.querySelector('.tend-pjside-title')?.textContent).toBe('项目管理');
    expect(filterButton(root, 'all').querySelector('.tend-pjfilter-count')?.textContent).toBe('3');
    expect(filterButton(root, 'active').querySelector('.tend-pjfilter-count')?.textContent).toBe('1');
    expect(filterButton(root, 'archived').querySelector('.tend-pjfilter-count')?.textContent).toBe('1');
    expect(filterButton(root, 'closed').querySelector('.tend-pjfilter-count')?.textContent).toBe('1');
    expect(cards(root)).toHaveLength(3);
  });

  it('点筛选只显示对应状态的项目', async () => {
    const { root } = await mountProject();
    filterButton(root, 'archived').click();
    await flush();
    expect(cards(root).map((card) => card.querySelector('.tend-pjcard-name')?.textContent)).toEqual([
      '资料归档',
    ]);
    filterButton(root, 'active').click();
    await flush();
    expect(cards(root)).toHaveLength(1);
    expect(cards(root)[0].classList.contains('tend-on')).toBe(true);
  });

  it('项目卡显示真实进度、剩余天数与状态徽章', async () => {
    const { root } = await mountProject();
    const card = cardByName(root, '晨间工作台');
    expect(card.querySelector('.tend-pjbadge')?.textContent).toBe('进行中');
    // 2026-02-01 → 2026-03-04 含当天 = 32 天
    expect(card.querySelector('.tend-pjcard-days')?.textContent).toBe('已进行 32 天');
    expect(card.querySelector('.tend-pjcard-left')?.textContent).toBe('· 剩 16 天');
    const fill = card.querySelector<HTMLElement>('.tend-pjcard-bar i')!;
    expect(fill.style.width).toBe('40%');
    expect(card.querySelector('.tend-pjcard-count')?.textContent).toBe('2/5');

  });

  it('筛选为空时显示「该分类下暂无项目」', async () => {
    const { root } = await mountProject({
      'Tend/项目/年度回顾.md': PROJECTS['Tend/项目/年度回顾.md'].replace('status: closed', 'status: active'),
    });
    filterButton(root, 'closed').click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-pjlist-empty')?.hidden).toBe(false);
    expect(root.querySelector('.tend-pjlist-empty')?.textContent).toBe('该分类下暂无项目');
  });

  it('完全没有项目时显示「还没有项目，点左上 ＋ 新建」', async () => {
    const { root } = await mountProject({
      [PROJECT_PATH]: '',
      'Tend/项目/年度回顾.md': '',
      'Tend/项目/资料归档.md': '',
    });
    expect(root.querySelector('.tend-pjlist-empty')?.textContent).toBe('还没有项目，点左上 ＋ 新建');
    expect(root.querySelector('.tend-pjempty-title')?.textContent).toBe('还没有项目，点左上 ＋ 新建');
  });

  it('「−」隐藏左栏，「☰」恢复', async () => {
    const { root } = await mountProject();
    root.querySelector<HTMLButtonElement>('[data-tend-project-expand]')!.click();
    await flush();
    // 展开按钮只在折叠后可见；先点「−」
    const collapse = root.querySelectorAll<HTMLButtonElement>('.tend-pjside-btn')[2];
    collapse.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-pjside')?.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-tend-project-expand]')?.hidden).toBe(false);

    root.querySelector<HTMLButtonElement>('[data-tend-project-expand]')!.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.tend-pjside')?.hidden).toBe(false);
  });

  it('归档入口切到「已归档」筛选', async () => {
    const { root } = await mountProject();
    const archive = root.querySelectorAll<HTMLButtonElement>('.tend-pjside-btn')[1];
    archive.click();
    await flush();
    expect(cards(root).map((card) => card.querySelector('.tend-pjcard-name')?.textContent)).toEqual([
      '资料归档',
    ]);
  });
});

describe('新建与删除（F-72 / F-76 / F-78）', () => {
  it('「＋」打开模态，填写后真正写入 Tend/ 下的项目 md', async () => {
    const { root, repo, port: vault } = await mountProject();
    root.querySelector<HTMLButtonElement>('[data-tend-project-add]')!.click();
    await flush();

    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal.querySelector('.tend-modal-title')?.textContent).toBe('新建项目');

    const nameInput = modal.querySelector<HTMLInputElement>('.tend-pjtext')!;
    setInput(nameInput, '读书计划');
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();

    const projects = await repo.listProjects();
    const created = projects.find((project) => project.name === '读书计划');
    expect(created).toBeDefined();
    expect(vault.exists(created!.filePath)).toBe(true);
    expect(frontMatterOf(vault.peek(created!.filePath))).toMatchObject({
      tend: 'project',
      name: '读书计划',
    });
    // 新项目被选中，基本信息里能看到
    expect(root.querySelector('.tend-pjinfo-name')?.textContent).toBe('读书计划');
  });

  it('新建项目的开始 / 计划完成日期可用月历面板点选', async () => {
    const { root, repo, port: vault } = await mountProject();
    root.querySelector<HTMLButtonElement>('[data-tend-project-add]')!.click();
    await flush();

    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    setInput(modal.querySelector<HTMLInputElement>('.tend-pjtext')!, '读书计划');

    const pickers = [...modal.querySelectorAll<HTMLElement>('.tend-datepicker')];
    expect(pickers).toHaveLength(2);
    expect(pickers[0].querySelector<HTMLInputElement>('[data-tend-date="startDate"]')).not.toBeNull();
    expect(pickers[1].querySelector<HTMLInputElement>('[data-tend-date="endDate"]')).not.toBeNull();

    pickers[0].querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    pickers[0].querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-01"]')!.click();
    pickers[1].querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    // 打开第二个面板时第一个应自动收起，同一文档只留一个展开面板
    expect(pickers[0].querySelector<HTMLElement>('[data-tend-dp-panel]')!.hidden).toBe(true);
    pickers[1].querySelector<HTMLButtonElement>('[data-tend-dp-next]')!.click();
    pickers[1].querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-04-15"]')!.click();

    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();

    const created = (await repo.listProjects()).find((project) => project.name === '读书计划')!;
    expect(created.startDate).toBe('2026-03-01');
    expect(created.endDate).toBe('2026-04-15');
    expect(frontMatterOf(vault.peek(created.filePath))).toMatchObject({
      start: '2026-03-01',
      end: '2026-04-15',
    });
  });

  it('项目名为空时不创建，模态保持打开', async () => {
    const { root, repo } = await mountProject();
    root.querySelector<HTMLButtonElement>('[data-tend-project-add]')!.click();
    await flush();
    root.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    expect(await repo.listProjects()).toHaveLength(3);
    expect(toastText(root)).toContain('项目名称');
  });

  it('删除需二次确认；取消不删，确认后进回收站', async () => {
    const { root, repo } = await mountProject();
    const del = cardByName(root, '晨间工作台').querySelector<HTMLButtonElement>(
      '[data-tend-project-delete]',
    )!;
    del.click();
    await flush();

    expect(root.querySelector('.tend-modal')?.textContent).toContain('回收站');
    expect(await repo.listProjects()).toHaveLength(3);

    // 取消
    root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')[0].click();
    await flush();
    expect(await repo.listProjects()).toHaveLength(3);

    // 再来一次并确认
    cardByName(root, '晨间工作台')
      .querySelector<HTMLButtonElement>('[data-tend-project-delete]')!
      .click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    const projects = await repo.listProjects();
    expect(projects.map((project) => project.name)).not.toContain('晨间工作台');
    expect(port!.trashedPaths).toContain(PROJECT_PATH);
    // 任务行本身不动，只是项目笔记进了回收站
    expect(port!.exists('Tend/收件箱.md')).toBe(true);
    expect(cards(root)).toHaveLength(2);
  });

  it('「更多」里的删除项目也走二次确认', async () => {    const { root, repo } = await mountProject();
    tabButton(root, 'info').click();
    await flush();
    root.querySelector<HTMLButtonElement>('.tend-pjmore')!.click();
    await flush();
    const danger = root.querySelector<HTMLButtonElement>('.tend-modal .tend-modal-btn-danger')!;
    danger.click();
    await flush();
    expect(root.querySelector('.tend-modal')?.textContent).toContain('回收站');
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();
    expect((await repo.listProjects()).map((project) => project.name)).not.toContain('晨间工作台');
  });

  it('回收站失败（trash 静默保留文件）：项目保留、不 toast 成功、提示删除失败（D6）', async () => {
    const { root, repo, port: vault } = await mountProject();
    vault.trashBehavior = 'keep';

    cardByName(root, '晨间工作台')
      .querySelector<HTMLButtonElement>('[data-tend-project-delete]')!
      .click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    // 文件真的还在库里，没有进回收站记录
    expect(vault.exists(PROJECT_PATH)).toBe(true);
    expect(vault.trashedPaths).not.toContain(PROJECT_PATH);
    expect(vault.trashCalls).toContain(PROJECT_PATH);
    // 项目仍可见，任务行也没被碰
    expect((await repo.listProjects()).map((project) => project.name)).toContain('晨间工作台');
    expect(cards(root)).toHaveLength(3);
    expect(vault.exists('Tend/收件箱.md')).toBe(true);

    const text = toastText(root);
    expect(text).not.toContain('项目已移入回收站');
    expect(text).toContain('删除失败');
    expect(text).toContain('无法移入回收站');
  });

  it('trash 抛错：项目删除同样诚实失败，不误报成功（D6）', async () => {
    const { root, repo, port: vault } = await mountProject();
    vault.trashBehavior = 'throw';

    cardByName(root, '晨间工作台')
      .querySelector<HTMLButtonElement>('[data-tend-project-delete]')!
      .click();
    await flush();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')];
    buttons[buttons.length - 1].click();
    await flush();

    expect(vault.exists(PROJECT_PATH)).toBe(true);
    expect((await repo.listProjects()).map((project) => project.name)).toContain('晨间工作台');
    const text = toastText(root);
    expect(text).not.toContain('项目已移入回收站');
    expect(text).toContain('删除失败');
  });
});

describe('三 Tab 与项目头（F-79 / F-80）', () => {
  it('三个 Tab 互斥，默认任务视图，选中项带 tend-on', async () => {
    const { root } = await mountProject();
    expect([...root.querySelectorAll('.tend-ptab')].map((tab) => tab.textContent?.trim())).toEqual([
      '任务视图',
      '目标拆解',
      '基本信息',
    ]);
    expect(tabButton(root, 'tasks').classList.contains('tend-on')).toBe(true);

    tabButton(root, 'info').click();
    await flush();
    expect(tabButton(root, 'info').classList.contains('tend-on')).toBe(true);
    expect(tabButton(root, 'tasks').classList.contains('tend-on')).toBe(false);
    expect(root.querySelector('.tend-pjinfo')).not.toBeNull();
    expect(root.querySelector('.tend-ptask')).toBeNull();
  });

  it('项目头日期取真实 start', async () => {
    const { root } = await mountProject();
    expect(root.querySelector('.tend-pjhead-date')?.textContent).toBe('2月1日 · 周日');

    tabButton(root, 'info').click();
    await flush();
    expect(root.querySelector('.tend-pjinfo-meta')?.textContent).toBe('已进行 32 天');
  });

  it('没有 start 时项目头用创建日期', async () => {
    const { root } = await mountProject();
    filterButton(root, 'archived').click();
    await flush();
    expect(root.querySelector('.tend-pjhead-date')?.textContent).toBe('8月20日 · 周三');
  });

  it('「目标拆解」渲染五层折叠卡（没有目标时给空态）', async () => {
    const { root } = await mountProject();
    tabButton(root, 'goals').click();
    await flush();
    expect(root.querySelector('.tend-pjempty-title')?.textContent).toBe('这个项目还没有目标');
    expect(root.querySelectorAll('.tend-pjgcard')).toHaveLength(0);
  });
});

describe('任务视图表（F-98）', () => {
  it('5 列表头，只显示该项目下的任务，截止取任务自己的到期日', async () => {
    const { root } = await mountProject();
    const headers = [...root.querySelectorAll('.tend-ptask thead th')].map((th) => th.textContent);
    expect(headers).toEqual(['任务', '象限', '估时', '截止', '状态']);

    const rows = [...root.querySelectorAll<HTMLElement>('.tend-ptask tbody tr')];
    expect(rows).toHaveLength(5);
    const titles = rows.map((row) => row.querySelector('.tend-ptask-title')?.textContent);
    expect(titles).not.toContain('无关任务');

    const flow = rows.find(
      (row) => row.querySelector('.tend-ptask-title')?.textContent === '试跑三日晨间流程',
    )!;
    const cells = [...flow.querySelectorAll('td')].map((td) => td.textContent?.trim());
    expect(cells[1]).toBe('Q1');
    expect(cells[2]).toBe('1h');
    expect(cells[3]).toBe('2026-03-10');
    expect(cells[4]).toBe('进行中');
  });

  it('勾选完成走 Repository 写回，并刷新进度', async () => {
    const { root, repo, port: vault } = await mountProject();
    const row = [...root.querySelectorAll<HTMLElement>('.tend-ptask tbody tr')].find(
      (item) => item.querySelector('.tend-ptask-title')?.textContent === '调整桌面与灯光',
    )!;
    row.querySelector<HTMLButtonElement>('.tend-pjcheck')!.click();
    await flush();

    const line = vault.peek('Tend/收件箱.md')!.split('\n').find((item) => item.includes('调整桌面与灯光'))!;
    expect(line).toContain('- [x]');
    const tasks = await repo.listTasks();
    expect(tasks.find((task) => task.title === '调整桌面与灯光')?.status).toBe('done');
    expect(cardByName(root, '晨间工作台').querySelector('.tend-pjcard-count')?.textContent).toBe(
      '3/5',
    );
  });

  it('没有任务时给空态', async () => {
    const { root } = await mountProject();
    filterButton(root, 'archived').click();
    await flush();
    expect(root.querySelector('.tend-pjempty')?.textContent).toBe('该项目下暂无任务');
  });
});

describe('基本信息（F-99–F-107）', () => {
  async function openInfo(): Promise<{ root: HTMLElement; repo: MarkdownTendRepository }> {
    const mounted = await mountProject();
    tabButton(mounted.root, 'info').click();
    await flush();
    return { root: mounted.root, repo: mounted.repo };
  }

  it('头卡：名称、状态胶囊、真实创建时间', async () => {
    const { root } = await openInfo();
    expect(root.querySelector('.tend-pjinfo-name')?.textContent).toBe('晨间工作台');
    expect(root.querySelector('.tend-pjstatus')?.textContent).toContain('进行中');
    const metas = [...root.querySelectorAll('.tend-pjinfo-meta')].map((el) => el.textContent);
    // 创建于本地时区 2026-01-05 09:30（UTC+8）
    expect(metas).toContain('创建于 2026-01-05 09:30');
  });

  it('状态胶囊循环写回并刷新筛选计数，筛选保持当前选择', async () => {
    const { root, repo } = await openInfo();
    filterButton(root, 'active').click();
    await flush();
    expect(cards(root)).toHaveLength(1);

    root.querySelector<HTMLButtonElement>('.tend-pjstatus')!.click();
    await flush();

    const updated = (await repo.listProjects()).find((project) => project.name === '晨间工作台')!;
    expect(updated.status).toBe('archived');
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).status).toBe('archived');
    // 筛选仍是「进行中」，项目已经离开列表，这是预期行为
    expect(filterButton(root, 'active').classList.contains('tend-on')).toBe(true);
    expect(filterButton(root, 'archived').querySelector('.tend-pjfilter-count')?.textContent).toBe('2');
    expect(cards(root)).toHaveLength(0);
    expect(toastText(root)).toContain('已归档');
  });

  it('完成率环用真实任务完成率', async () => {
    const { root } = await openInfo();
    const ring = root.querySelector<HTMLElement>('[data-tend-ring]')!;
    // 5 条任务里 2 条完成 = 40%
    expect(ring.style.background).toContain('144deg');
    expect(ring.querySelector('.tend-pjring-value b')?.textContent).toBe('40%');
  });

  it('颜色按钮写回 frontmatter 并刷新列表卡与环', async () => {
    const { root, repo } = await openInfo();
    const swatch = root.querySelector<HTMLButtonElement>('[data-color="#65743A"]')!;
    swatch.click();
    await flush();

    const updated = (await repo.listProjects()).find((project) => project.name === '晨间工作台')!;
    expect(updated.color).toBe('#65743A');
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).color).toBe('#65743A');
    expect(root.querySelector('.tend-pjhex')?.textContent).toBe('#65743A');
    expect(root.querySelector<HTMLElement>('[data-tend-ring]')!.style.background).toContain('144deg');

    // 回列表卡确认色点跟着变
    tabButton(root, 'tasks').click();
    await flush();
    const card = cardByName(root, '晨间工作台');
    expect(card.style.getPropertyValue('--tend-pj-color')).toBe('#65743A');
  });

  it('三栏统计：任务进度、规划时长、时间跨度', async () => {
    const { root } = await openInfo();
    const stats = [...root.querySelectorAll<HTMLElement>('.tend-pjstat')];
    expect(stats).toHaveLength(3);
    expect(stats[0].querySelector('.tend-pjstat-big')?.textContent).toBe('2/ 5');
    // 30 + 45 + 40 + 60 + 15 = 190 分钟 = 3.2 小时
    expect(stats[1].textContent).toContain('3.2h');
    expect(stats[1].textContent).toContain('0h');
    expect(stats[2].querySelector('.tend-pjspanends')?.textContent).toBe('02-0103-20');
    expect(stats[2].textContent).toContain('剩 16 天 · 共 48 天');
  });

  it('排期修改与清空都写回 frontmatter', async () => {
    const { root, repo } = await openInfo();
    const start = root.querySelector<HTMLInputElement>('[data-tend-date="startDate"]')!;
    expect(start.value).toBe('2026-02-01');
    start.value = '2026-02-10';
    start.dispatchEvent(new Event('change'));
    await flush();
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).start).toBe('2026-02-10');

    // 清空结束日期
    root.querySelector<HTMLButtonElement>('[data-tend-clear="endDate"]')!.click();
    await flush();
    const updated = (await repo.listProjects()).find((project) => project.name === '晨间工作台')!;
    expect(updated.endDate).toBeUndefined();
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).end).toBeUndefined();
    expect(toastText(root)).toBe('已清除该日期');
  });

  it('排期可用月历面板点选并写回 YYYY-MM-DD', async () => {
    const { root } = await openInfo();
    const start = root.querySelector<HTMLInputElement>('[data-tend-date="startDate"]')!;
    // 打开日历面板：真实星期标题 + 当月日期格 + 上下月
    const toggle = root.querySelector<HTMLButtonElement>(
      '.tend-datepicker [data-tend-dp-toggle]',
    )!;
    toggle.click();
    const panel = root.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 2 月');
    expect(panel.querySelectorAll('.tend-dp-weekday')).toHaveLength(7);
    expect(panel.querySelector('[data-tend-dp-prev]')).not.toBeNull();
    expect(panel.querySelector('[data-tend-dp-next]')).not.toBeNull();

    // 翻到下月再点一天，验证面板导航也真实换月
    panel.querySelector<HTMLButtonElement>('[data-tend-dp-next]')!.click();
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    panel.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-12"]')!.click();
    await flush();

    expect(start.value).toBe('2026-03-12');
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).start).toBe('2026-03-12');

    // 面板上的「清除」也走同一条可选日期清空路径
    const endField = [...root.querySelectorAll<HTMLElement>('.tend-pjfield')].find(
      (field) => field.querySelector('[data-tend-date="endDate"]'),
    )!;
    endField.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    endField.querySelector<HTMLButtonElement>('[data-tend-dp-panel-clear]')!.click();
    await flush();
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).end).toBeUndefined();
  });

  it('排期输入非法日期时提示且不写回', async () => {
    const { root } = await openInfo();
    const start = root.querySelector<HTMLInputElement>('[data-tend-date="startDate"]')!;
    start.value = '2026/02/10';
    start.dispatchEvent(new Event('change'));
    await flush();
    expect(toastText(root)).toContain('YYYY-MM-DD');
    expect(start.value).toBe('2026-02-01');
    expect(frontMatterOf(port!.peek(PROJECT_PATH)).start).toBe('2026-02-01');
  });

  it('项目目标写回并显示字数', async () => {
    const { root, repo } = await openInfo();
    const textarea = root.querySelector<HTMLTextAreaElement>('[data-tend-goal]')!;
    setInput(textarea, '新的项目目标');
    expect(root.querySelector('[data-tend-goal-count]')?.textContent).toBe('6 字');
    textarea.dispatchEvent(new Event('change'));
    await flush();

    const updated = (await repo.listProjects()).find((project) => project.name === '晨间工作台')!;
    expect(updated.goal).toBe('新的项目目标');
    expect(port!.peek(PROJECT_PATH)).toContain('goal: 新的项目目标');
  });

  it('页脚显示真实创建时间与文件路径，没有原型残留', async () => {
    const { root } = await openInfo();
    const foot = root.querySelector('.tend-pjfoot')!;
    expect(foot.textContent).toContain('2026-01-05 09:30');
    expect(foot.textContent).toContain(PROJECT_PATH);
    expect(foot.textContent).not.toMatch(/b5196566|tnd-\d+|工银|星夜|starinight/i);
  });

  it('没有日期时时间跨度给空态而不是 364 天', async () => {
    const { root } = await mountProject();
    filterButton(root, 'archived').click();
    await flush();
    tabButton(root, 'info').click();
    await flush();
    expect(root.querySelector('.tend-pjstat-empty')?.textContent).toBe(
      '设置开始与计划完成日期后显示时间跨度',
    );
  });
});

describe('视图订阅', () => {
  it('外部写入项目后视图刷新', async () => {
    const { root, repo } = await mountProject();
    expect(cards(root)).toHaveLength(3);
    await repo.createProject({ name: '新项目' });
    await flush();
    expect(cards(root)).toHaveLength(4);
  });

  it('切走视图后取消订阅，不再报错', async () => {
    const { shell: mounted, repo } = await mountProject();
    mounted.setView('home');
    await flush();
    await expect(repo.createProject({ name: '切走后创建' })).resolves.toBeDefined();
  });
});

describe('ProjectFieldPatch（Repository 加法接口）', () => {
  it('null 清空字段，缺省保持不变', async () => {
    const { repo } = await mountProject();
    const updated = await repo.patchProject(PROJECT_PATH, {
      endDate: null,
      goal: null,
    });
    expect(updated.endDate).toBeUndefined();
    expect(updated.goal).toBeUndefined();
    expect(updated.startDate).toBe('2026-02-01');
    const frontMatter = frontMatterOf(port!.peek(PROJECT_PATH));
    expect(frontMatter.end).toBeUndefined();
    expect(frontMatter.start).toBe('2026-02-01');
  });

  it('传入值正常写回', async () => {
    const { repo } = await mountProject();
    const updated: Project = await repo.patchProject(PROJECT_PATH, {
      startDate: '2026-01-15',
      goal: '一句话目标',
    });
    expect(updated.startDate).toBe('2026-01-15');
    expect(updated.goal).toBe('一句话目标');
  });
});
