// @vitest-environment jsdom
/**
 * 任务表视图（0.7）：真实任务字段、四象限优先级、按项目分组与写回。
 *
 * 锁住：不按进行中 / 已完成分组、优先级显示四象限、不伪造 type/icon/color/subtask 列；
 * 勾选、编辑、删除全部走 Repository 写回。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { groupOf, getView } from '../src/router';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const TODAY = '2026-12-15';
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

- [ ] 逾期任务 #Q1 #项目/发布计划 ⏳ 2026-12-10 📅 2026-12-13 ⏱ 90m 📝「先写三条主线」 📄 [[Tend/笔记/说明]]
- [ ] 今日到期任务 #Q2 #项目/发布计划 ⏳ 2026-12-15 📅 2026-12-15 ⏱ 120m
- [ ] 今日计划任务 #Q3 ⏳ 2026-12-15
- [ ] 无日期任务 #Q4
- [ ] 未分类任务
- [x] 已完成任务 #Q2 #项目/发布计划 ✅ 2026-12-14 📅 2026-12-14
`;

function createHost(): TendPluginHost & { settings: TendSettings; opened: string[] } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.13' };
  const listeners = new Set<(next: TendSettings) => void>();
  const opened: string[] = [];
  const host = {
    settings,
    repository: null as never,
    opened,
    getVersion: () => '0.6.13',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    listMarkdownFiles: () => ['Tend/笔记/说明.md', 'Tend/笔记/其他.md'],
    resolveLink: (linkpath: string) => (/\.md$/i.test(linkpath) ? linkpath : `${linkpath}.md`),
    async openFile(path: string) {
      opened.push(path);
      return true;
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

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountTable(): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  vault: MemoryVaultPort;
  host: TendPluginHost & { settings: TendSettings; opened: string[] };
}> {
  port = new MemoryVaultPort({
    [INBOX]: TASKS,
    [PROJECT]: PROJECT_MD,
    'Tend/笔记/说明.md': '# 说明\n',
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
    initialView: 'table',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, vault: port, host };
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
    (row) => row.querySelector('.t-title')?.textContent === title,
  )!;
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

/**
 * 模拟 Obsidian 祖先容器 contain / transform 建立的包含块：
 * position: fixed 弹框的视口坐标 = 包含块偏移 (originLeft, originTop) + style.left/top。
 */
function mockContainingBlock(originLeft: number, originTop: number): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect');
  const original = (el: HTMLElement): DOMRect =>
    Element.prototype.getBoundingClientRect.call(el);
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    const isEditor = this.classList.contains('ot-cell-editor');
    const isMenu = this.classList.contains('ot-cell-menu');
    if (isEditor || isMenu) {
      const left = Number.parseFloat(this.style.left || '0') || 0;
      const top = Number.parseFloat(this.style.top || '0') || 0;
      return isEditor
        ? makeRect(originLeft + left, originTop + top, 320, 140)
        : makeRect(originLeft + left, originTop + top, 180, 120);
    }
    return original(this);
  };
  return () => {
    if (descriptor) {
      Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', descriptor);
    }
  };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('任务表视图 · 导航与布局', () => {
  it('导航位置在「待办任务」下，页面标题与副标题来自路由表', async () => {
    expect(groupOf('table').id).toBe('task');
    expect(getView('table')?.title).toBe('任务表');
    const { root } = await mountTable();
    expect(root.querySelector('.tend-nav-item[data-tend-view="table"]')).not.toBeNull();
    expect(root.querySelector('.tend-view-title')?.textContent).toBe('任务表');
  });

  it('按 Operon 默认表顺序补齐类型 / icon / 颜色 / 子任务进度列', async () => {
    const { root } = await mountTable();
    const cols = [...root.querySelectorAll<HTMLElement>('th[data-tend-col]')].map((th) =>
      th.getAttribute('data-tend-col'),
    );
    expect(cols).toEqual([
      'check',
      'num',
      'type',
      'icon',
      'color',
      'title',
      'desc',
      'linked',
      'priority',
      'status',
      'subtasks',
      'project',
      'estimate',
      'scheduled',
      'due',
      'completed',
      'actions',
    ]);
    // 类型 / icon / 颜色在任务名之前；子任务进度在状态之后、计划日之前。
    expect(cols.indexOf('type')).toBeLessThan(cols.indexOf('title'));
    expect(cols.indexOf('icon')).toBeLessThan(cols.indexOf('title'));
    expect(cols.indexOf('color')).toBeLessThan(cols.indexOf('title'));
    expect(cols.indexOf('subtasks')).toBeGreaterThan(cols.indexOf('status'));
    expect(cols.indexOf('subtasks')).toBeLessThan(cols.indexOf('scheduled'));
    const headers = [...root.querySelectorAll<HTMLElement>('th')].map((th) => th.textContent ?? '');
    expect(headers.join('|')).toContain('类型');
    expect(headers.join('|')).toContain('图标');
    expect(headers.join('|')).toContain('颜色');
    expect(headers.join('|')).toContain('子任务进度');
    // Operon 默认隐藏列不补。
    for (const hidden of ['duration', 'totalDuration', 'totalEstimate', 'checkboxProgress', 'location', 'parentTask', 'source', 'trackers', 'tags', 'sourceFormat', 'sourceLine']) {
      expect(cols).not.toContain(hidden);
    }
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(6);
    expect(root.querySelector('.ot-foot-count')?.textContent).toBe('6 项任务');
    // 顶部旧标签栏已移除，工具栏与表头保留。
    expect(root.querySelector('.ot-tabbar')).toBeNull();
    expect(root.querySelector('.ot-head')).not.toBeNull();
    expect(root.querySelector('table.ot-table thead')).not.toBeNull();
  });
});

describe('任务表视图 · 字段渲染', () => {
  it('优先级用四象限文案，状态只显示未完成 / 已完成', async () => {
    const { root } = await mountTable();
    const overdue = rowByTitle(root, '逾期任务');
    expect(overdue.querySelector('[data-cell="priority"]')?.textContent).toBe('Q1 · 重要 · 紧急');
    expect(overdue.querySelector('[data-cell="priority"]')?.textContent).not.toMatch(/^[A-Z]$/);
    expect(rowByTitle(root, '今日到期任务').querySelector('[data-cell="priority"]')?.textContent).toBe(
      'Q2 · 重要 · 不紧急',
    );
    expect(rowByTitle(root, '今日计划任务').querySelector('[data-cell="priority"]')?.textContent).toBe(
      'Q3 · 不重要 · 紧急',
    );
    expect(rowByTitle(root, '无日期任务').querySelector('[data-cell="priority"]')?.textContent).toBe(
      'Q4 · 不重要 · 不紧急',
    );
    expect(overdue.querySelector('[data-cell="status"]')?.textContent).toContain('未完成');
    expect(rowByTitle(root, '已完成任务').querySelector('[data-cell="status"]')?.textContent).toContain(
      '已完成',
    );
    // 不按进行中 / 已完成分组：默认表同时出现未完成与已完成行，没有状态分组行
    expect(root.querySelector('tr.ot-group')).toBeNull();
    expect(rowByTitle(root, '已完成任务')).not.toBeUndefined();
  });

  it('补齐描述、笔记、项目、预估时长、计划日、截止日、完成日期、今日到期或逾期', async () => {
    const { root } = await mountTable();
    const overdue = rowByTitle(root, '逾期任务');
    expect(overdue.querySelector('[data-cell="desc"]')?.getAttribute('title')).toContain('先写三条主线');
    expect(overdue.querySelector('[data-cell="desc"]')?.textContent).toBe('描述');
    expect(overdue.querySelector('[data-cell="linked"]')?.getAttribute('title')).toContain(
      'Tend/笔记/说明',
    );
    expect(overdue.querySelector('[data-cell="linked"]')?.textContent).toBe('笔记');
    expect(overdue.querySelector('[data-cell="project"]')?.textContent).toBe('发布计划');
    expect(overdue.querySelector('.ot-est')?.textContent).toBe('90m');
    expect(overdue.querySelector('[data-cell="scheduled"]')?.textContent).toContain('2026-12-10');
    expect(overdue.querySelector('[data-cell="due"]')?.textContent).toContain('2026-12-13');
    expect(overdue.querySelector('.ot-tone.overdue')?.textContent).toBe('逾期');

    const todayDue = rowByTitle(root, '今日到期任务');
    expect(todayDue.querySelector('.ot-tone.due-today')?.textContent).toBe('今日到期');
    expect(todayDue.querySelector('.ot-est')?.textContent).toBe('2h');

    const done = rowByTitle(root, '已完成任务');
    expect(done.querySelector('.ot-completed')?.textContent).toBe('完成 2026-12-14');
    expect(done.classList.contains('ot-done')).toBe(true);
    expect(done.querySelector<HTMLInputElement>('.ot-check')?.checked).toBe(true);

    expect(rowByTitle(root, '未分类任务').querySelector('[data-cell="priority"]')?.textContent).toBe('—');
  });

  it('按项目分组：组头显示项目名与条数，未归项目单独成组', async () => {
    const { root } = await mountTable();
    const groupSelect = root.querySelector<HTMLSelectElement>('[data-tend-table-group]')!;
    setSelectValue(groupSelect, 'project');
    const groups = [...root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups.map((g) => g.querySelector('.gname')?.textContent)).toEqual([
      '发布计划',
      '无项目',
    ]);
    expect(groups[0].querySelector('.gcount')?.textContent).toBe('3 项');
    expect(groups[1].querySelector('.gcount')?.textContent).toBe('3 项');
    // 组头可折叠
    groups[0].click();
    expect(root.querySelector('tr.ot-group.collapsed')).not.toBeNull();
    expect([...root.querySelectorAll('tr.ot-row')].map((r) => r.querySelector('.t-title')?.textContent)).toEqual([
      '今日计划任务',
      '无日期任务',
      '未分类任务',
    ]);
  });

  it('预设「按项目」筛选未完成并按项目分组，搜索可过滤行', async () => {
    const { root } = await mountTable();
    const preset = root.querySelector<HTMLSelectElement>('[data-tend-table-preset]')!;
    setSelectValue(preset, 'project');
    expect([...root.querySelectorAll('tr.ot-row .t-title')].map((n) => n.textContent)).not.toContain(
      '已完成任务',
    );
    expect(root.querySelectorAll('tr.ot-group').length).toBe(2);

    setSelectValue(preset, 'all');
    const search = root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search.value = '今日到期';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(1);
    expect(root.querySelector('tr.ot-row .t-title')?.textContent).toBe('今日到期任务');
  });
});

describe('任务表视图 · 写回', () => {
  it('勾选完成走 updateTask 写回并刷新统计与状态', async () => {
    const { root, repo, vault } = await mountTable();
    const row = rowByTitle(root, '今日计划任务');
    row.querySelector<HTMLInputElement>('.ot-check')!.click();
    await flush();
    const updated = (await repo.listTasks()).find((task) => task.title === '今日计划任务');
    expect(updated?.status).toBe('done');
    expect(updated?.completedAt).toBe(TODAY);
    expect(vault.peek(INBOX)).toContain('- [x] 今日计划任务');
    const refreshed = rowByTitle(root, '今日计划任务');
    expect(refreshed.querySelector('[data-cell="status"]')?.textContent).toContain('已完成');
    expect(refreshed.querySelector('.ot-completed')?.textContent).toBe(`完成 ${TODAY}`);
  });

  it('状态下拉列表选择已完成写回 status 与完成日期，不打开整张编辑框', async () => {
    const { root, vault } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    row.querySelector<HTMLElement>('[data-cell="status"] button')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('.ot-cell-editor-layer')).toBeNull();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="status"]')!;
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-status-option]')];
    expect(options.map((option) => option.getAttribute('data-tend-status-option'))).toEqual([
      'open',
      'done',
    ]);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    options[1].click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 无日期任务 #Q4 ✅ ' + TODAY);
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    const refreshed = rowByTitle(root, '无日期任务');
    refreshed.querySelector<HTMLElement>('[data-cell="status"] button')!.click();
    const reopen = root.querySelector<HTMLElement>('[data-tend-cell-menu="status"]')!;
    reopen.querySelector<HTMLButtonElement>('[data-tend-status-option="open"]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 无日期任务 #Q4');
    expect(vault.peek(INBOX)).not.toContain('无日期任务 #Q4 ✅');
  });

  it('编辑按钮打开任务编辑器，保存标题走 updateTask 并刷新表格', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    const titleInput = modal!.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
    expect(titleInput.value).toBe('无日期任务');
    titleInput.value = '改过的无日期任务';
    const primary = [...modal!.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find((button) =>
      button.classList.contains('tend-modal-btn-primary'),
    )!;
    primary.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 改过的无日期任务 #Q4');
    expect(rowByTitle(root, '改过的无日期任务')).not.toBeUndefined();
  });

  it('删除按钮二次确认后走 deleteTask 写回', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLButtonElement>('[data-del]')!.click();
    await flush();
    const danger = document.querySelector<HTMLButtonElement>(
      '.tend-modal .tend-modal-btn-danger',
    );
    expect(danger).not.toBeNull();
    danger!.click();
    await flush();
    expect(vault.peek(INBOX)).not.toContain('无日期任务');
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(5);
  });

  it('描述按钮只打开描述列内输入并聚焦描述框，不打开整张编辑框', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '逾期任务').querySelector<HTMLButtonElement>('[data-cell="desc"]')!.click();
    expect(document.querySelector<HTMLElement>('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="description"]')!;
    expect(editor).not.toBeNull();
    const input = editor.querySelector<HTMLTextAreaElement>('textarea[data-tend-field="description"]')!;
    expect(document.activeElement).toBe(input);
    input.value = '新的描述';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📝「新的描述」');
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();
  });
});

describe('任务表视图 · 按列编辑（0.7 修正）', () => {
  it('只有「编辑」打开整张编辑框；点标题只改标题，取消不改', async () => {
    const { root, vault } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    // 点行号 / 完成日期等其它位置不弹整张编辑框
    row.querySelector<HTMLElement>('.ot-num')!.click();
    row.querySelector<HTMLElement>('.ot-completed')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    row.querySelector<HTMLElement>('[data-cell="title"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    expect(document.activeElement).toBe(input);
    input.value = '只改标题';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 只改标题 #Q4');
    expect(rowByTitle(root, '只改标题')).not.toBeUndefined();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    rowByTitle(root, '只改标题').querySelector<HTMLElement>('[data-cell="title"]')!.click();
    const editor2 = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    const input2 = editor2.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    input2.value = '取消的标题';
    editor2.querySelector<HTMLButtonElement>('[data-tend-cell-cancel]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 只改标题 #Q4');
    expect(vault.peek(INBOX)).not.toContain('取消的标题');
  });

  it('优先级下拉列表含 Q1–Q4 与清除象限，选择写回', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="priority"] button')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('.ot-cell-editor-layer')).toBeNull();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-quadrant-option]')];
    expect(options.map((option) => option.getAttribute('data-tend-quadrant-option'))).toEqual([
      '',
      'Q1',
      'Q2',
      'Q3',
      'Q4',
    ]);
    expect(
      options.find((option) => option.getAttribute('data-tend-quadrant-option') === 'Q4')?.getAttribute('aria-selected'),
    ).toBe('true');
    options.find((option) => option.getAttribute('data-tend-quadrant-option') === 'Q2')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 无日期任务 #Q2');

    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="priority"] button')!.click();
    const clearMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    clearMenu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option=""]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 无日期任务\n');
  });

  it('项目下拉含现有项目与无项目，选择写回', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="project"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const select = root.querySelector<HTMLSelectElement>(
      '[data-tend-cell-editor="projectId"] select[data-tend-field="projectId"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual(['', '发布计划']);
    setSelectValue(select, '发布计划');
    await flush();
    expect(vault.peek(INBOX)).toContain('#项目/发布计划');

    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="project"]')!.click();
    const clear = root.querySelector<HTMLSelectElement>(
      '[data-tend-cell-editor="projectId"] select[data-tend-field="projectId"]',
    )!;
    setSelectValue(clear, '');
    await flush();
    const clearedLine = vault.peek(INBOX)!.split('\n').find((line) => line.includes('无日期任务'))!;
    expect(clearedLine).not.toContain('#项目/发布计划');
  });

  it('计划日 / 截止日只打开该列日期选择，选择后写回', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="scheduled"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="scheduledDate"]')!;
    expect(editor.querySelector('.tend-dp-panel')?.hasAttribute('hidden')).toBe(false);
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="scheduledDate"]')!;
    input.value = '2026-12-20';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    const scheduledLine = vault.peek(INBOX)!.split('\n').find((line) => line.includes('无日期任务'))!;
    expect(scheduledLine).toContain('⏳ 2026-12-20');
    expect(scheduledLine).not.toContain('📅');

    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="due"]')!.click();
    const dueEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="dueDate"]')!;
    expect(document.querySelector('.tend-modal')).toBeNull();
    const dueInput = dueEditor.querySelector<HTMLInputElement>('input[data-tend-field="dueDate"]')!;
    dueInput.value = '2026-12-21';
    dueEditor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📅 2026-12-21');
  });

  it('预估时长只改估时', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '今日计划任务').querySelector<HTMLElement>('[data-cell="estimate"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="estimatedMinutes"]')!;
    const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="estimatedMinutes"]')!;
    input.value = '35';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('⏱ 35m');
    expect(rowByTitle(root, '今日计划任务').querySelector('.ot-est')?.textContent).toBe('35m');
  });

  it('点笔记保持打开关联笔记；改关联用笔记选择写回，不打开整张编辑框', async () => {
    const { root, vault, host } = await mountTable();
    rowByTitle(root, '逾期任务').querySelector<HTMLElement>('[data-cell="linked"]')!.click();
    await flush();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(host.opened).toContain('Tend/笔记/说明.md');

    rowByTitle(root, '逾期任务').querySelector<HTMLButtonElement>('[data-tend-pick-linked]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const picker = root.querySelector<HTMLElement>('[data-tend-cell-editor="linkedNote"]')!;
    const other = picker.querySelector<HTMLButtonElement>('[data-tend-note="Tend/笔记/其他.md"]')!;
    other.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📄 [[Tend/笔记/其他]]');

    rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="linked"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor="linkedNote"]')).not.toBeNull();
  });

  it('编辑按钮仍打开整张任务编辑框', async () => {
    const { root } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    expect(document.querySelector('.tend-modal')).not.toBeNull();
    expect(document.querySelector('[data-tend-field="dueDate"]')).not.toBeNull();
  });
  it('列级编辑器直接挂在 root 下并锚定单元格正下方左对齐，点外部 / Esc / 滚动 / resize 关闭', async () => {
    const { root } = await mountTable();
    const cell = rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="title"]')!;
    cell.getBoundingClientRect = () => makeRect(140, 220, 180, 34);
    cell.click();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    expect(editor.closest<HTMLElement>('.ot-cell-editor-layer')).toBeNull();
    expect(editor.parentElement?.classList.contains('tend-table-view')).toBe(true);
    expect(editor.classList.contains('tend-popover-anchored')).toBe(true);
    expect(editor.style.left).toBe('140px');
    expect(editor.style.top).toBe('258px');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    cell.click();
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    cell.click();
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    document.dispatchEvent(new Event('scroll'));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    cell.click();
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    window.dispatchEvent(new Event('resize'));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    rowByTitle(root, '无日期任务').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    expect(document.querySelector('.tend-modal')).not.toBeNull();
  });

  it('Obsidian 包含块偏移下，所有可编辑单元格弹框均精准扣除 origin 并对齐 cell 左下方', async () => {
    const { root } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    const restore = mockContainingBlock(48, 80);
    const cases: Array<{
      name: string;
      trigger: HTMLElement;
      selector: string;
    }> = [
      {
        name: 'priority',
        trigger: row.querySelector<HTMLElement>('[data-cell="priority"] button')!,
        selector: '[data-tend-cell-menu="quadrant"]',
      },
      {
        name: 'status',
        trigger: row.querySelector<HTMLElement>('[data-cell="status"] button')!,
        selector: '[data-tend-cell-menu="status"]',
      },
      {
        name: 'type',
        trigger: row.querySelector<HTMLElement>('[data-cell="type"]')!,
        selector: '[data-tend-cell-menu="taskType"]',
      },
      {
        name: 'icon',
        trigger: row.querySelector<HTMLElement>('[data-cell="icon"]')!,
        selector: '[data-tend-cell-editor="taskIcon"]',
      },
      {
        name: 'color',
        trigger: row.querySelector<HTMLElement>('[data-cell="color"]')!,
        selector: '[data-tend-cell-editor="taskColor"]',
      },
      {
        name: 'title',
        trigger: row.querySelector<HTMLElement>('[data-cell="title"]')!,
        selector: '[data-tend-cell-editor="title"]',
      },
      {
        name: 'description',
        trigger: row.querySelector<HTMLElement>('[data-cell="desc"]')!,
        selector: '[data-tend-cell-editor="description"]',
      },
      {
        name: 'linkedNote',
        trigger: row.querySelector<HTMLElement>('[data-cell="linked"]')!,
        selector: '[data-tend-cell-editor="linkedNote"]',
      },
      {
        name: 'project',
        trigger: row.querySelector<HTMLElement>('[data-cell="project"]')!,
        selector: '[data-tend-cell-editor="projectId"]',
      },
      {
        name: 'estimatedMinutes',
        trigger: row.querySelector<HTMLElement>('[data-cell="estimate"]')!,
        selector: '[data-tend-cell-editor="estimatedMinutes"]',
      },
      {
        name: 'scheduledDate',
        trigger: row.querySelector<HTMLElement>('[data-cell="scheduled"]')!,
        selector: '[data-tend-cell-editor="scheduledDate"]',
      },
      {
        name: 'dueDate',
        trigger: row.querySelector<HTMLElement>('[data-cell="due"]')!,
        selector: '[data-tend-cell-editor="dueDate"]',
      },
    ];
    try {
      for (let index = 0; index < cases.length; index += 1) {
        const item = cases[index];
        const cell = item.trigger.closest<HTMLElement>('td')!;
        expect(cell, item.name).not.toBeNull();
        const left = 120 + index * 4;
        const top = 200 + index * 3;
        const cellRect = makeRect(left, top, 150, 36);
        cell.getBoundingClientRect = () => cellRect;
        item.trigger.click();
        const popup = root.querySelector<HTMLElement>(item.selector)!;
        expect(popup, item.name).not.toBeNull();
        expect(popup.classList.contains('tend-popover-anchored')).toBe(true);
        // style.left/top 已扣除包含块偏移 (48, 80)。
        expect(Number.parseFloat(popup.style.left), item.name).toBe(left - 48);
        expect(Number.parseFloat(popup.style.top), item.name).toBe(top + 36 + 4 - 80);
        // 模拟真实浏览器：最终视口坐标精确对齐单元格左下。
        const finalRect = popup.getBoundingClientRect();
        expect(finalRect.left, item.name).toBe(cellRect.left);
        expect(finalRect.top, item.name).toBe(cellRect.bottom + 4);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(root.querySelector(item.selector), item.name).toBeNull();
      }
    } finally {
      restore();
    }
  });
});


describe('任务表视图 · 单元格轻量下拉列表', () => {
  it('优先级 / 状态 / 类型单元格保留 role=button、tabIndex=0，可用回车 / 空格打开', async () => {
    const { root } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    for (const field of ['priority', 'status', 'type']) {
      const cell = row.querySelector<HTMLElement>(`[data-cell="${field}"]`)!;
      expect(cell.getAttribute('role')).toBe('button');
      expect(cell.tabIndex).toBe(0);
    }
    const priority = row.querySelector<HTMLElement>('[data-cell="priority"]')!;
    priority.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu="quadrant"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    const status = row.querySelector<HTMLElement>('[data-cell="status"]')!;
    status.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu="status"]')).not.toBeNull();
    status.click();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
  });

  it('下拉列表 position: fixed：下方空间不足翻到上方，水平夹紧在视口内', async () => {
    const { root } = await mountTable();
    const cell = rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="priority"]')!;
    cell.getBoundingClientRect = () =>
      ({
        left: window.innerWidth - 16,
        right: window.innerWidth - 2,
        top: window.innerHeight - 36,
        bottom: window.innerHeight - 2,
        width: 14,
        height: 34,
        x: window.innerWidth - 16,
        y: window.innerHeight - 36,
        toJSON: () => ({}),
      });
    cell.click();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left).toBeLessThanOrEqual(window.innerWidth - 200 - 8);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top).toBeLessThanOrEqual(window.innerHeight - 160 - 8);
    // 下方放不下 → 菜单底边在单元格上方
    expect(top).toBeLessThan(window.innerHeight - 36);
  });

  it('点菜单外、再点同一单元格、Esc、滚动或重绘都会关闭菜单', async () => {
    const { root } = await mountTable();
    const cell = rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="status"]')!;

    cell.click();
    expect(root.querySelector('[data-tend-cell-menu="status"]')).not.toBeNull();
    document.body.click();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    cell.click();
    cell.click();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    cell.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    cell.click();
    document.dispatchEvent(new Event('scroll'));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

    cell.click();
    const search = root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search.value = '无日期';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
  });

  it('选择当前已选项时直接关闭且不写盘', async () => {
    const { root, vault } = await mountTable();
    const cell = rowByTitle(root, '无日期任务').querySelector<HTMLElement>('[data-cell="priority"]')!;
    cell.click();
    const writes = vault.writeCount;
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    menu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option="Q4"]')!.click();
    await flush();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    expect(vault.writeCount).toBe(writes);
  });
});
