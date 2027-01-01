// @vitest-environment jsdom
/**
 * 任务表视图（0.8.0 · Airtable 冻结网格）。
 *
 * 锁住 14 列 / 默认 12 列显隐、左三列冻结、单元格焦点与键盘导航、
 * 行内编辑与轻量下拉写回、工具栏筛选 / 分组 / 排序 / 行高、多选批量条、
 * 底部固定汇总栏，以及所有写回都走 Repository。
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

const ALL_COLUMNS = [
  'id',
  'done',
  'task',
  'type',
  'quad',
  'status',
  'project',
  'sub',
  'est',
  'sched',
  'due',
  'note',
  'desc',
  'doneAt',
];

const DEFAULT_COLUMNS = ALL_COLUMNS.filter((key) => key !== 'desc' && key !== 'doneAt');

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

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountTable(
  tasks = TASKS,
): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  vault: MemoryVaultPort;
  host: TendPluginHost & { settings: TendSettings; opened: string[] };
}> {
  port = new MemoryVaultPort({
    [INBOX]: tasks,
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

function rowTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row .t-title')].map(
    (node) => node.textContent ?? '',
  );
}

function headerKeys(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('thead th[data-col]')].map(
    (th) => th.getAttribute('data-col') ?? '',
  );
}

function cellAt(root: HTMLElement, title: string, col: string): HTMLElement {
  return rowByTitle(root, title).querySelector<HTMLElement>(`td[data-col="${col}"]`)!;
}

function openColumnsMenu(root: HTMLElement): HTMLElement {
  const button = root.querySelector<HTMLButtonElement>('[data-tend-table-columns]')!;
  if (!root.querySelector<HTMLElement>('[data-tend-columns-menu]')) button.click();
  return root.querySelector<HTMLElement>('[data-tend-columns-menu]')!;
}

function toggleColumn(root: HTMLElement, key: string): void {
  openColumnsMenu(root);
  const input = root.querySelector<HTMLInputElement>(`[data-col-toggle="${key}"]`)!;
  input.click();
}

function showColumn(root: HTMLElement, key: string): void {
  const menu = openColumnsMenu(root);
  const input = menu.querySelector<HTMLInputElement>(`[data-col-toggle="${key}"]`)!;
  if (!input.checked) input.click();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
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

  it('Airtable 冻结网格默认 12/14 列：desc / doneAt 默认隐藏，列菜单可切到 14/14 再切回 12/14', async () => {
    const { root } = await mountTable();
    expect(headerKeys(root)).toEqual(DEFAULT_COLUMNS);
    expect(headerKeys(root)).toHaveLength(12);
    expect(root.querySelector('[data-col="desc"]')).toBeNull();
    expect(root.querySelector('[data-col="doneAt"]')).toBeNull();

    const columnsButton = root.querySelector<HTMLButtonElement>('[data-tend-table-columns]')!;
    expect(columnsButton.textContent).toContain('12/14');

    const menu = openColumnsMenu(root);
    expect(menu.querySelector('.ot-col-count')?.textContent).toContain('12/14');

    toggleColumn(root, 'desc');
    toggleColumn(root, 'doneAt');
    expect(headerKeys(root)).toEqual(ALL_COLUMNS);
    expect(columnsButton.textContent).toContain('14/14');
    expect(root.querySelector('.ot-col-count')?.textContent).toContain('14/14');

    toggleColumn(root, 'desc');
    toggleColumn(root, 'doneAt');
    expect(headerKeys(root)).toEqual(DEFAULT_COLUMNS);
    expect(columnsButton.textContent).toContain('12/14');
    expect(root.querySelector('.ot-col-count')?.textContent).toContain('12/14');
    // 左侧三列固定，始终保留冻结类。
    for (const sticky of ['1', '2', '3']) {
      expect(root.querySelectorAll(`th.col-sticky-${sticky}`).length).toBe(1);
      expect(root.querySelectorAll(`tr.ot-row td.col-sticky-${sticky}`).length).toBe(6);
    }
    // 顶部旧标签栏已移除，工具栏与表头保留。
    expect(root.querySelector('.ot-tabbar')).toBeNull();
    expect(root.querySelector('.ot-head')).not.toBeNull();
    expect(root.querySelector('table.ot-table thead')).not.toBeNull();
  });

  it('横向滚动 .ot-left 时切换 is-scrolled 以提示冻结列投影', async () => {
    const { root } = await mountTable();
    const scroller = root.querySelector<HTMLElement>('.ot-left')!;
    expect(scroller.classList.contains('is-scrolled')).toBe(false);
    scroller.scrollLeft = 120;
    scroller.dispatchEvent(new Event('scroll'));
    expect(scroller.classList.contains('is-scrolled')).toBe(true);
    scroller.scrollLeft = 0;
    scroller.dispatchEvent(new Event('scroll'));
    expect(scroller.classList.contains('is-scrolled')).toBe(false);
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

  it('补齐描述、笔记、项目、预计工时、计划日、截止日、完成时间、今日到期或逾期', async () => {
    const { root } = await mountTable();
    showColumn(root, 'desc');
    showColumn(root, 'doneAt');
    const overdue = rowByTitle(root, '逾期任务');
    expect(overdue.querySelector('[data-col="desc"] .ot-desc-text')?.getAttribute('title')).toContain(
      '先写三条主线',
    );
    expect(overdue.querySelector('[data-col="desc"]')?.textContent).toBe('先写三条主线');
    expect(overdue.querySelector('[data-col="note"] .ot-note-name')?.getAttribute('title')).toContain(
      'Tend/笔记/说明',
    );
    expect(overdue.querySelector('[data-col="note"]')?.textContent).toContain('Tend/笔记/说明');
    expect(overdue.querySelector('[data-col="project"]')?.textContent).toBe('发布计划');
    expect(overdue.querySelector('.ot-est-value')?.textContent).toBe('90m');
    expect(overdue.querySelector('[data-col="sched"]')?.textContent).toContain('12/10');
    expect(overdue.querySelector('[data-col="due"]')?.textContent).toContain('12/13');
    expect(overdue.querySelector('.ot-dtag.overdue')?.textContent).toBe('逾期');

    const todayDue = rowByTitle(root, '今日到期任务');
    expect(todayDue.querySelector('.ot-dtag.today')?.textContent).toBe('今天');
    expect(todayDue.querySelector('.ot-est-value')?.textContent).toBe('2h');

    const done = rowByTitle(root, '已完成任务');
    expect(done.querySelector('[data-col="doneAt"]')?.textContent).toBe('12/14');
    expect(done.classList.contains('ot-done')).toBe(true);
    expect(done.querySelector<HTMLInputElement>('.ot-check')?.checked).toBe(true);

    expect(rowByTitle(root, '未分类任务').querySelector('[data-cell="priority"]')?.textContent).toBe('—');
  });

  it('按项目分组：组头显示项目名、条数与预计工时小计，未归项目单独成组且可折叠', async () => {
    const { root } = await mountTable();
    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    const menu = root.querySelector<HTMLElement>('[data-tend-group-menu="group"]')!;
    menu.querySelector<HTMLButtonElement>('[data-group-value="project"]')!.click();
    const groups = [...root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups.map((g) => g.querySelector('.gname')?.textContent)).toEqual([
      '发布计划',
      '无项目',
    ]);
    expect(groups[0].querySelector('.gcount')?.textContent).toBe('3 项');
    expect(groups[1].querySelector('.gcount')?.textContent).toBe('3 项');
    expect(groups[0].querySelector('.gsubtotal')?.textContent).toContain('3.5h');
    // 组头可折叠
    groups[0].click();
    expect(root.querySelector('tr.ot-group.collapsed')).not.toBeNull();
    expect(rowTitles(root)).toEqual(['今日计划任务', '无日期任务', '未分类任务']);
    root.querySelector<HTMLElement>('tr.ot-group')!.click();
    expect(rowTitles(root)).toHaveLength(6);
  });

  it('预设「按项目」筛选未完成并按项目分组，搜索可过滤行', async () => {
    const { root } = await mountTable();
    const preset = root.querySelector<HTMLSelectElement>('[data-tend-table-preset]')!;
    setSelectValue(preset, 'project');
    expect(rowTitles(root)).not.toContain('已完成任务');
    expect(root.querySelectorAll('tr.ot-group').length).toBe(2);

    setSelectValue(preset, 'all');
    const search = root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search.value = '今日到期';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    // 搜索输入 160ms 防抖后再过滤。
    await new Promise((resolve) => setTimeout(resolve, 200));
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
    showColumn(root, 'doneAt');
    expect(rowByTitle(root, '今日计划任务').querySelector('[data-col="doneAt"]')?.textContent).toBe(
      '12/15',
    );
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
    expect(vault.peek(INBOX)).not.toMatch(/\d{1,2}:\d{2}/);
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

  it('双击描述单元格只打开描述列内输入并聚焦描述框，不打开整张编辑框', async () => {
    const { root, vault } = await mountTable();
    showColumn(root, 'desc');
    const descCell = cellAt(root, '逾期任务', 'desc');
    descCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(document.querySelector<HTMLElement>('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="description"]')!;
    expect(editor).not.toBeNull();
    const input = editor.querySelector<HTMLTextAreaElement>(
      'textarea[data-tend-field="description"]',
    )!;
    expect(document.activeElement).toBe(input);
    input.value = '新的描述';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📝「新的描述」');
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();
  });
});

describe('任务表视图 · 单元格焦点、键盘导航与行内编辑', () => {
  it('单击数据单元格设置焦点框；方向键 / Tab / Shift+Tab 移动，Escape 清除焦点', async () => {
    const { root } = await mountTable();
    const taskCell = cellAt(root, '无日期任务', 'task');
    taskCell.click();
    expect(taskCell.classList.contains('is-focused')).toBe(true);
    expect(taskCell.getAttribute('data-tend-cell-focused')).toBe('true');
    expect(document.activeElement).toBe(taskCell);

    const focusedCol = (): string | null =>
      root.querySelector<HTMLElement>('td.is-focused')?.getAttribute('data-col') ?? null;

    taskCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(focusedCol()).toBe('type');
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
    );
    expect(focusedCol()).toBe('task');

    taskCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(cellAt(root, '未分类任务', 'task').classList.contains('is-focused')).toBe(true);
    document
      .activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(cellAt(root, '无日期任务', 'task').classList.contains('is-focused')).toBe(true);

    taskCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(focusedCol()).toBe('type');
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(focusedCol()).toBe('task');

    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(root.querySelector('.is-focused')).toBeNull();
    expect(root.querySelector('[data-tend-cell-focused="true"]')).toBeNull();
  });

  it('Alt / 行内编辑：双击或 Enter 打开标题、估时、描述编辑器并写回 Markdown', async () => {
    const { root, vault } = await mountTable();
    // 双击标题
    cellAt(root, '无日期任务', 'task').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    let editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    expect(editor).not.toBeNull();
    let input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
    input.value = '双击改名';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 双击改名 #Q4');
    expect(rowByTitle(root, '双击改名')).not.toBeUndefined();

    // Enter 打开估时
    const estCell = cellAt(root, '今日计划任务', 'est');
    estCell.click();
    estCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="estimatedMinutes"]')!;
    expect(editor).not.toBeNull();
    input = editor.querySelector<HTMLInputElement>('input[data-tend-field="estimatedMinutes"]')!;
    input.value = '35';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('⏱ 35m');
    expect(vault.peek(INBOX)).not.toMatch(/\d{1,2}:\d{2}/);
    expect(cellAt(root, '今日计划任务', 'est').querySelector('.ot-est-value')?.textContent).toBe(
      '35m',
    );

    // 双击描述
    showColumn(root, 'desc');
    cellAt(root, '逾期任务', 'desc').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="description"]')!;
    expect(editor).not.toBeNull();
    const textarea = editor.querySelector<HTMLTextAreaElement>(
      'textarea[data-tend-field="description"]',
    )!;
    textarea.value = '行内新描述';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📝「行内新描述」');
    expect(document.querySelector('.tend-modal')).toBeNull();
  });

  it('焦点在 task / est / desc 时按 Enter 打开行内编辑器', async () => {
    const { root } = await mountTable();
    showColumn(root, 'desc');
    cellAt(root, '无日期任务', 'task').click();
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    const estCell = cellAt(root, '今日计划任务', 'est');
    estCell.click();
    estCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor="estimatedMinutes"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    const descCell = cellAt(root, '逾期任务', 'desc');
    descCell.click();
    descCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor="description"]')).not.toBeNull();
  });

  it('底部快速添加：输入标题回车创建任务并追加到表格', async () => {
    const { root, repo, vault } = await mountTable();
    const quick = root.querySelector<HTMLInputElement>('[data-tend-table-quick-add]')!;
    expect(quick).not.toBeNull();
    quick.value = '  快速新增任务  ';
    quick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush(14);
    expect(vault.peek(INBOX)).toContain('- [ ] 快速新增任务');
    expect(quick.value).toBe('');
    const created = (await repo.listTasks()).find((task) => task.title === '快速新增任务');
    expect(created).toBeDefined();
    expect(rowByTitle(root, '快速新增任务')).not.toBeUndefined();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(7);
  });

  it('单击单元格打开所有轻量下拉：象限 / 状态 / 项目 / 类型 / 计划日 / 截止日，写回无钟点时间', async () => {
    const { root, vault } = await mountTable();
    // 象限
    cellAt(root, '无日期任务', 'quad').click();
    let menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    expect(
      [...menu.querySelectorAll('[data-tend-quadrant-option]')].map((node) =>
        node.getAttribute('data-tend-quadrant-option'),
      ),
    ).toEqual(['', 'Q1', 'Q2', 'Q3', 'Q4']);
    menu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option="Q1"]')!.click();
    await flush();
    let line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('无日期任务'))!;
    expect(line).toContain('#Q1');
    expect(line).not.toMatch(/\d{1,2}:\d{2}/);

    // 状态
    cellAt(root, '无日期任务', 'status').click();
    menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="status"]')!;
    menu.querySelector<HTMLButtonElement>('[data-tend-status-option="done"]')!.click();
    await flush();
    line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('无日期任务'))!;
    expect(line).toContain('- [x] 无日期任务');
    expect(line).toContain('✅ ' + TODAY);
    expect(line).not.toMatch(/\d{1,2}:\d{2}/);

    // 项目
    cellAt(root, '无日期任务', 'project').click();
    menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="project"]')!;
    const projectOptions = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-project-option]')];
    expect(projectOptions.map((button) => button.getAttribute('data-tend-project-option'))).toEqual([
      '',
      '发布计划',
    ]);
    projectOptions[1].click();
    await flush();
    line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('无日期任务'))!;
    expect(line).toContain('#项目/发布计划');

    // 类型
    cellAt(root, '无日期任务', 'type').click();
    menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    expect(menu).not.toBeNull();
    const typeInput = menu.querySelector<HTMLInputElement>('[data-tend-type-input]')!;
    typeInput.value = '生活';
    typeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('无日期任务'))!;
    expect(line).toContain('🏷️ 生活');

    // 计划日
    cellAt(root, '未分类任务', 'sched').click();
    let editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="scheduledDate"]')!;
    let input = editor.querySelector<HTMLInputElement>('input[data-tend-field="scheduledDate"]')!;
    input.value = '2026-12-20';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('未分类任务'))!;
    expect(line).toContain('⏳ 2026-12-20');
    expect(line).not.toMatch(/\d{1,2}:\d{2}/);
    expect(line).not.toContain('📅');

    // 截止日
    cellAt(root, '未分类任务', 'due').click();
    editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="dueDate"]')!;
    input = editor.querySelector<HTMLInputElement>('input[data-tend-field="dueDate"]')!;
    input.value = '2026-12-21';
    editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('未分类任务'))!;
    expect(line).toContain('📅 2026-12-21');
    expect(line).not.toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('任务表视图 · 按列编辑', () => {
  it('只有「编辑」打开整张编辑框；单击标题只聚焦，双击后改标题、取消不改', async () => {
    const { root, vault } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    row.querySelector<HTMLElement>('td[data-col="id"]')!.click();
    row.querySelector<HTMLElement>('td[data-col="done"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    const titleCell = cellAt(root, '无日期任务', 'task');
    titleCell.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();
    expect(titleCell.classList.contains('is-focused')).toBe(true);

    titleCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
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

    cellAt(root, '只改标题', 'task').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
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
    cellAt(root, '无日期任务', 'quad').click();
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

    cellAt(root, '无日期任务', 'quad').click();
    const clearMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="quadrant"]')!;
    clearMenu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option=""]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 无日期任务\n');
  });

  it('项目下拉含现有项目与无项目，选择写回', async () => {
    const { root, vault } = await mountTable();
    cellAt(root, '无日期任务', 'project').click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="project"]')!;
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-project-option]')];
    expect(options.map((option) => option.getAttribute('data-tend-project-option'))).toEqual([
      '',
      '发布计划',
    ]);
    options.find((option) => option.getAttribute('data-tend-project-option') === '发布计划')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('#项目/发布计划');

    cellAt(root, '无日期任务', 'project').click();
    const clearMenu = root.querySelector<HTMLElement>('[data-tend-cell-menu="project"]')!;
    clearMenu.querySelector<HTMLButtonElement>('[data-tend-project-option=""]')!.click();
    await flush();
    const clearedLine = vault.peek(INBOX)!.split('\n').find((line) => line.includes('无日期任务'))!;
    expect(clearedLine).not.toContain('#项目/发布计划');
  });

  it('计划日 / 截止日只打开该列日期选择，选择后写回且不写钟点', async () => {
    const { root, vault } = await mountTable();
    cellAt(root, '无日期任务', 'sched').click();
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
    expect(scheduledLine).not.toMatch(/\d{1,2}:\d{2}/);

    cellAt(root, '无日期任务', 'due').click();
    const dueEditor = root.querySelector<HTMLElement>('[data-tend-cell-editor="dueDate"]')!;
    expect(document.querySelector('.tend-modal')).toBeNull();
    const dueInput = dueEditor.querySelector<HTMLInputElement>('input[data-tend-field="dueDate"]')!;
    dueInput.value = '2026-12-21';
    dueEditor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('📅 2026-12-21');
    expect(vault.peek(INBOX)).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it('点笔记保持打开关联笔记；改关联用笔记选择写回，不打开整张编辑框', async () => {
    const { root, vault, host } = await mountTable();
    cellAt(root, '逾期任务', 'note').click();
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

    cellAt(root, '无日期任务', 'note').click();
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
    const taskCell = cellAt(root, '无日期任务', 'task');
    taskCell.getBoundingClientRect = () => makeRect(140, 220, 180, 34);
    taskCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
    expect(editor.closest<HTMLElement>('.ot-cell-editor-layer')).toBeNull();
    expect(editor.parentElement?.classList.contains('tend-table-view')).toBe(true);
    expect(editor.classList.contains('tend-popover-anchored')).toBe(true);
    expect(editor.style.left).toBe('140px');
    expect(editor.style.top).toBe('258px');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    taskCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    taskCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    document.dispatchEvent(new Event('scroll'));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    taskCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(root.querySelector('[data-tend-cell-editor="title"]')).not.toBeNull();
    window.dispatchEvent(new Event('resize'));
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    rowByTitle(root, '无日期任务').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    expect(document.querySelector('.tend-modal')).not.toBeNull();
  });

  it('Obsidian 包含块偏移下，所有可编辑单元格弹框均精准扣除 origin 并对齐 cell 左下方', async () => {
    const { root } = await mountTable();
    showColumn(root, 'desc');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const restore = mockContainingBlock(48, 80);
    const cases: Array<{
      name: string;
      col: string;
      selector: string;
      open: (cell: HTMLElement) => void;
    }> = [
      {
        name: 'quadrant',
        col: 'quad',
        selector: '[data-tend-cell-menu="quadrant"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'status',
        col: 'status',
        selector: '[data-tend-cell-menu="status"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'type',
        col: 'type',
        selector: '[data-tend-cell-menu="taskType"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'icon',
        col: 'task',
        selector: '[data-tend-cell-editor="taskIcon"]',
        open: (cell) => cell.querySelector<HTMLElement>('.ot-task-ico')!.click(),
      },
      {
        name: 'color',
        col: 'task',
        selector: '[data-tend-cell-editor="taskColor"]',
        open: (cell) => cell.querySelector<HTMLElement>('.ot-task-colorbar')!.click(),
      },
      {
        name: 'title',
        col: 'task',
        selector: '[data-tend-cell-editor="title"]',
        open: (cell) => cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
      },
      {
        name: 'description',
        col: 'desc',
        selector: '[data-tend-cell-editor="description"]',
        open: (cell) => cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
      },
      {
        name: 'linkedNote',
        col: 'note',
        selector: '[data-tend-cell-editor="linkedNote"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'project',
        col: 'project',
        selector: '[data-tend-cell-menu="project"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'estimatedMinutes',
        col: 'est',
        selector: '[data-tend-cell-editor="estimatedMinutes"]',
        open: (cell) => cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
      },
      {
        name: 'scheduledDate',
        col: 'sched',
        selector: '[data-tend-cell-editor="scheduledDate"]',
        open: (cell) => cell.click(),
      },
      {
        name: 'dueDate',
        col: 'due',
        selector: '[data-tend-cell-editor="dueDate"]',
        open: (cell) => cell.click(),
      },
    ];
    try {
      for (let index = 0; index < cases.length; index += 1) {
        const item = cases[index];
        const cell = cellAt(root, '无日期任务', item.col);
        expect(cell, item.name).not.toBeNull();
        const left = 120 + index * 4;
        const top = 200 + index * 3;
        const cellRect = makeRect(left, top, 150, 36);
        cell.getBoundingClientRect = () => cellRect;
        item.open(cell);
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

describe('任务表视图 · 工具栏、分组、排序、行高与汇总栏', () => {
  it('快捷筛选芯片显示动态计数并准确过滤行', async () => {
    const { root } = await mountTable();
    const chips = [...root.querySelectorAll<HTMLButtonElement>('[data-tend-table-chip]')];
    expect(chips.map((chip) => chip.getAttribute('data-tend-table-chip'))).toEqual([
      'all',
      'open',
      'today',
      'overdue',
      'done',
      'q1',
    ]);
    const countOf = (key: string): string =>
      root.querySelector(`[data-tend-table-chip="${key}"] b`)?.textContent ?? '';
    expect(countOf('all')).toBe('6');
    expect(countOf('open')).toBe('5');
    expect(countOf('today')).toBe('2');
    expect(countOf('overdue')).toBe('1');
    expect(countOf('done')).toBe('1');
    expect(countOf('q1')).toBe('1');

    const expectations: Array<[string, string[]]> = [
      ['open', ['逾期任务', '今日到期任务', '今日计划任务', '无日期任务', '未分类任务']],
      ['today', ['今日到期任务', '今日计划任务']],
      ['overdue', ['逾期任务']],
      ['done', ['已完成任务']],
      ['q1', ['逾期任务']],
      ['all', ['逾期任务', '今日到期任务', '今日计划任务', '无日期任务', '未分类任务', '已完成任务']],
    ];
    for (const [key, titles] of expectations) {
      const chip = root.querySelector<HTMLButtonElement>(`[data-tend-table-chip="${key}"]`)!;
      chip.click();
      const active = root.querySelector<HTMLButtonElement>(`[data-tend-table-chip="${key}"]`)!;
      expect(active.classList.contains('is-active')).toBe(true);
      expect(active.getAttribute('aria-pressed')).toBe('true');
      expect(rowTitles(root)).toEqual(titles);
    }
  });

  it('分组下拉支持 none / quadrant / status，组头含条数与小计且可折叠', async () => {
    const { root } = await mountTable();
    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    const menu = root.querySelector<HTMLElement>('[data-tend-group-menu="group"]')!;
    expect(
      [...menu.querySelectorAll('[data-group-value]')].map((node) =>
        node.getAttribute('data-group-value'),
      ),
    ).toEqual(['none', 'quadrant', 'project', 'status']);

    menu.querySelector<HTMLButtonElement>('[data-group-value="quadrant"]')!.click();
    let groups = [...root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups.map((g) => g.querySelector('.gname')?.textContent)).toEqual([
      expect.stringContaining('Q1'),
      expect.stringContaining('Q2'),
      expect.stringContaining('Q3'),
      expect.stringContaining('Q4'),
      '无象限',
    ]);
    expect(groups[0].querySelector('.gcount')?.textContent).toBe('1 项');
    expect(groups[1].querySelector('.gcount')?.textContent).toBe('2 项');

    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    root
      .querySelector<HTMLButtonElement>('[data-tend-group-menu="group"] [data-group-value="status"]')!
      .click();
    groups = [...root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups.map((g) => g.querySelector('.gname')?.textContent)).toEqual([
      '未完成',
      '已完成',
    ]);
    expect(groups[0].querySelector('.gcount')?.textContent).toBe('5 项');
    expect(groups[1].querySelector('.gcount')?.textContent).toBe('1 项');

    root.querySelector<HTMLButtonElement>('[data-tend-table-group]')!.click();
    root
      .querySelector<HTMLButtonElement>('[data-tend-group-menu="group"] [data-group-value="none"]')!
      .click();
    expect(root.querySelectorAll('tr.ot-group')).toHaveLength(0);
    expect(rowTitles(root)).toHaveLength(6);
  });

  it('行高按钮在适中 / 紧凑之间切换 .is-compact', async () => {
    const { root } = await mountTable();
    const ot = root.querySelector<HTMLElement>('.ot')!;
    const button = root.querySelector<HTMLButtonElement>('[data-tend-table-density]')!;
    expect(ot.classList.contains('is-compact')).toBe(false);
    expect(button.textContent).toContain('适中');
    button.click();
    expect(ot.classList.contains('is-compact')).toBe(true);
    expect(button.textContent).toContain('紧凑');
    button.click();
    expect(ot.classList.contains('is-compact')).toBe(false);
    expect(button.textContent).toContain('适中');
  });

  it('点击列头先升序再降序，并更新 aria-sort 与排序标记', async () => {
    const tasks = `# 收件箱

- [ ] Bravo #Q2
- [ ] Alpha #Q1
- [ ] Charlie #Q3
`;
    const { root } = await mountTable(tasks);
    expect(rowTitles(root)).toEqual(['Bravo', 'Alpha', 'Charlie']);
    root.querySelector<HTMLElement>('th[data-col="task"]')!.click();
    const header = root.querySelector<HTMLElement>('th[data-col="task"]')!;
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    expect(header.classList.contains('is-sort')).toBe(true);
    expect(header.querySelector('.ot-sort-mark')?.textContent).toBe('▲');
    expect(rowTitles(root)).toEqual(['Alpha', 'Bravo', 'Charlie']);

    root.querySelector<HTMLElement>('th[data-col="task"]')!.click();
    const descHeader = root.querySelector<HTMLElement>('th[data-col="task"]')!;
    expect(descHeader.getAttribute('aria-sort')).toBe('descending');
    expect(descHeader.querySelector('.ot-sort-mark')?.textContent).toBe('▼');
    expect(rowTitles(root)).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });
});

describe('任务表视图 · 多选与批量条', () => {
  it('勾选行 / 表头全选显示浮动批量条；取消选择清空', async () => {
    const { root } = await mountTable();
    const batch = root.querySelector<HTMLElement>('[data-tend-table-batch]')!;
    expect(batch.classList.contains('is-show')).toBe(false);
    expect(batch.getAttribute('aria-hidden')).toBe('true');

    rowByTitle(root, '无日期任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    expect(batch.classList.contains('is-show')).toBe(true);
    expect(batch.getAttribute('aria-hidden')).toBe('false');
    expect(batch.querySelector('[data-tend-batch-count]')?.textContent).toContain('1');

    rowByTitle(root, '未分类任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    expect(batch.querySelector('[data-tend-batch-count]')?.getAttribute('data-count')).toBe('2');

    const selectAll = root.querySelector<HTMLInputElement>('[data-tend-table-select-all]')!;
    selectAll.click();
    expect(batch.querySelector('[data-tend-batch-count]')?.getAttribute('data-count')).toBe('6');
    expect(
      [...root.querySelectorAll<HTMLInputElement>('[data-tend-row-select]')].every(
        (checkbox) => checkbox.checked,
      ),
    ).toBe(true);

    root.querySelector<HTMLButtonElement>('[data-tend-batch-action="cancel"]')!.click();
    expect(batch.classList.contains('is-show')).toBe(false);
    expect(batch.getAttribute('aria-hidden')).toBe('true');
    expect(
      [...root.querySelectorAll<HTMLInputElement>('[data-tend-row-select]')].some(
        (checkbox) => checkbox.checked,
      ),
    ).toBe(false);
  });

  it('批量设象限写回所有选中行', async () => {
    const { root, vault } = await mountTable();
    rowByTitle(root, '无日期任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    rowByTitle(root, '未分类任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    root.querySelector<HTMLButtonElement>('[data-tend-batch-action="quadrant"]')!.click();
    const menu = root.querySelector<HTMLElement>('[data-tend-batch-menu="quadrant"]')!;
    menu.querySelector<HTMLButtonElement>('[data-tend-batch-quadrant="Q1"]')!.click();
    await flush();
    const lines = vault.peek(INBOX)!.split('\n');
    expect(lines.find((line) => line.includes('无日期任务'))).toContain('#Q1');
    expect(lines.find((line) => line.includes('无日期任务'))).not.toContain('#Q4');
    expect(lines.find((line) => line.includes('未分类任务'))).toContain('#Q1');
  });

  it('批量改状态与批量标记完成写回 status / completedAt', async () => {
    const { root, repo, vault } = await mountTable();
    rowByTitle(root, '今日到期任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    rowByTitle(root, '未分类任务').querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    root.querySelector<HTMLButtonElement>('[data-tend-batch-action="status"]')!.click();
    const statusMenu = root.querySelector<HTMLElement>('[data-tend-batch-menu="status"]')!;
    statusMenu.querySelector<HTMLButtonElement>('[data-tend-batch-status="done"]')!.click();
    await flush();
    let tasks = await repo.listTasks();
    expect(tasks.find((task) => task.title === '今日到期任务')?.status).toBe('done');
    expect(tasks.find((task) => task.title === '未分类任务')?.status).toBe('done');
    expect(tasks.find((task) => task.title === '未分类任务')?.completedAt).toBe(TODAY);
    expect(vault.peek(INBOX)).not.toMatch(/\d{1,2}:\d{2}/);

    // 重新选中未完成行并批量标记完成。
    const refreshed = rowByTitle(root, '今日计划任务');
    refreshed.querySelector<HTMLInputElement>('[data-tend-row-select]')!.click();
    root.querySelector<HTMLButtonElement>('[data-tend-batch-action="done"]')!.click();
    await flush();
    tasks = await repo.listTasks();
    const marked = tasks.find((task) => task.title === '今日计划任务');
    expect(marked?.status).toBe('done');
    expect(marked?.completedAt).toBe(TODAY);
    expect(vault.peek(INBOX)).toContain('- [x] 今日计划任务');
  });
});

describe('任务表视图 · 底部固定汇总栏', () => {
  it('显示条数、完成率、完成 / 未完成明细、预计合计与冻结提示', async () => {
    const { root } = await mountTable();
    expect(root.querySelector('.ot-foot')?.textContent).toContain('左侧三列已冻结');
    expect(root.querySelector('.ot-foot-count')?.textContent).toBe('6 项任务');
    expect(root.querySelector('.ot-foot-showing')?.textContent).toBe('当前 6 / 6 条记录');
    expect(root.querySelector('.ot-foot-rate')?.textContent).toBe('已完成率 17%');
    expect(root.querySelector('.ot-foot-breakdown')?.textContent).toBe('已完成 1 · 未完成 5');
    expect(root.querySelector('.ot-foot-est')?.textContent).toBe('预计合计 3.5h');
    expect(root.querySelector('.ot-foot-frozen')?.textContent).toBe('左侧三列已冻结');
    expect(root.querySelector('.ot-stats')?.textContent).toContain('6 项任务');
    expect(root.querySelector('.ot-stats')?.textContent).toContain('3.5h');

    root.querySelector<HTMLButtonElement>('[data-tend-table-chip="done"]')!.click();
    expect(root.querySelector('.ot-foot-showing')?.textContent).toBe('当前 1 / 6 条记录');
  });
});

describe('任务表视图 · 单元格轻量下拉列表', () => {
  it('交互单元格保留 role=button、tabIndex=0，可用回车 / 空格打开', async () => {
    const { root } = await mountTable();
    const row = rowByTitle(root, '无日期任务');
    for (const col of ['type', 'quad', 'status', 'project', 'sched', 'due']) {
      const cell = row.querySelector<HTMLElement>(`td[data-col="${col}"]`)!;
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
