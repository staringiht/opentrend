// @vitest-environment jsdom
/**
 * 0.8.0 待办清单四象限：顶部「先选象限再搜索」组合控件与固定高度卡片。
 *
 * 覆盖：
 * - 5 张卡片内无搜索框；固定高度 / 卡片内部滚动 CSS 结构；
 * - 范围多选下拉：全部切换、半选、单项勾选、仅看、文案与快捷键关闭；
 * - 实时搜索只过滤并高亮已选区域，计数切换为命中/总数，命中胶囊同步；
 * - 未选区域保持全量、无高亮、原计数；
 * - 清空按钮恢复；分块渲染 + 加载更多 + locateTask 回退 + 单绘去重。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { requestTaskLocate, clearTaskLocate } from '../src/model/locate';
import { t } from '../src/i18n';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 修复司库导出 #Q1 #项目/晨间工作台 #司库
- [ ] 回复客户邮件 #Q1 #标签A
- [x] 提交月度报表 #Q1 ✅ 2026-03-02
- [ ] 司库需求评审 #Q2 #项目/晨间工作台 #评审
- [ ] 梳理季度目标 #Q2
- [ ] 预约设备检修 #Q3 #司库
- [ ] 整理书架 #Q4
- [ ] 未分类司库任务 #待办
- [ ] 未分类普通任务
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

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  return {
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
    listMarkdownFiles: () => [],
    subscribe() {
      return () => {};
    },
  };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mountTodo(
  files: Record<string, string> = {},
): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  shell: TendShell;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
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
    initialView: 'todo',
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, port, shell };
}

function qbox(root: HTMLElement, quadrant: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-tend-quadrant="${quadrant}"].tend-todo-q`)!;
}

function unassignedBox(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-tend-unassigned]')!;
}

function rowsIn(card: HTMLElement): HTMLElement[] {
  return [...card.querySelectorAll<HTMLElement>('.tend-todo-task')];
}

function titlesIn(card: HTMLElement): string[] {
  return rowsIn(card).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent ?? '');
}

function countOf(card: HTMLElement): string {
  return card.querySelector('.tend-todo-qcount')?.textContent ?? '';
}

function scopeBtn(root: HTMLElement): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>('.tend-scopebtn')!;
}

function scopeMenu(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('.tend-scopemenu')!;
}

function scopeText(root: HTMLElement): string {
  return root.querySelector('.tend-scopetext')?.textContent ?? '';
}

function scopeOpt(root: HTMLElement, area: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`.tend-scope-opt[data-scope="${area}"]`)!;
}

function scopeOnly(root: HTMLElement, area: string): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`.tend-scope-only[data-scope-only="${area}"]`)!;
}

function searchInput(root: HTMLElement): HTMLInputElement {
  return root.querySelector<HTMLInputElement>('.tend-globalsearch-input')!;
}

function typeSearch(root: HTMLElement, value: string): void {
  const input = searchInput(root);
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function hitPill(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('.tend-hitpill')!;
}

function ruleBody(styles: string, selector: string): string {
  const needle = `\n${selector} {`;
  const start = styles.indexOf(needle);
  if (start < 0) return '';
  const begin = styles.indexOf('{', start) + 1;
  const finish = styles.indexOf('}', begin);
  return finish < 0 ? '' : styles.slice(begin, finish);
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  clearTaskLocate();
  document.body.innerHTML = '';
});

describe('四象限固定高度与卡片内部滚动 CSS', () => {
  const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

  it('四象限模式占满剩余视口高度，网格两行等分，卡片 flex 列且溢出隐藏', () => {
    const todo = ruleBody(styles, '.tend-root .tend-todo.tend-todo-quadrants');
    expect(todo).toMatch(/height:\s*100%;/);
    expect(todo).toMatch(/min-height:\s*0;/);

    const grid = ruleBody(styles, '.tend-root .tend-todo-grid');
    expect(grid).toMatch(/flex:\s*1;/);
    expect(grid).toMatch(/min-height:\s*0;/);
    expect(grid).toMatch(/grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);

    for (const selector of ['.tend-root .tend-todo-q', '.tend-root .tend-todo-unassigned']) {
      const card = ruleBody(styles, selector);
      expect(card, selector).toMatch(/display:\s*flex;/);
      expect(card, selector).toMatch(/flex-direction:\s*column;/);
      expect(card, selector).toMatch(/overflow:\s*hidden;/);
      expect(card, selector).toMatch(/min-height:\s*0;/);
    }
    expect(ruleBody(styles, '.tend-root .tend-todo-qhead')).toMatch(/flex:\s*none;/);
    expect(ruleBody(styles, '.tend-root .tend-todo-qfoot')).toMatch(/flex:\s*none;/);
  });

  it('任务列表内部纵向滚动，5px 细滚动条使用皮肤变量，窄屏回落 240px 固定高度', () => {
    const list = ruleBody(styles, '.tend-root .tend-todo-list');
    expect(list).toMatch(/flex:\s*1 1 auto;/);
    expect(list).toMatch(/min-height:\s*0;/);
    expect(list).toMatch(/overflow-y:\s*auto;/);
    expect(list).toMatch(/scrollbar-width:\s*thin;/);
    expect(list).toMatch(/scrollbar-color:\s*var\(--tend-[^)]+\)\s+transparent;/);

    const bar = ruleBody(styles, '.tend-root .tend-todo-list::-webkit-scrollbar');
    expect(bar).toMatch(/width:\s*5px;/);
    const thumb = ruleBody(styles, '.tend-root .tend-todo-list::-webkit-scrollbar-thumb');
    expect(thumb).toMatch(/background:\s*var\(--tend-[^)]+\);/);

    const narrowStart = styles.indexOf('@container tend (max-width: 780px)', styles.indexOf('待办清单 0.8.0：顶部组合筛选'));
    expect(narrowStart).toBeGreaterThan(0);
    const narrow = styles.slice(narrowStart, narrowStart + 1600);
    expect(narrow).toMatch(/grid-auto-rows:\s*240px;/);
    expect(narrow).toMatch(/min-height:\s*240px;/);
  });

  it('新增控件样式满足约束：0 !important、0 ui-monospace、0 display: contents，按钮无阴影', () => {
    const start = styles.indexOf('待办清单 0.8.0：顶部组合筛选');
    const end = styles.indexOf(' * 导出与导入（0.7.5）', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const section = styles.slice(start, end);
    expect(section).not.toContain('!important');
    expect(section).not.toContain('ui-monospace');
    expect(section).not.toMatch(/display\s*:\s*contents/);
    for (const selector of [
      '.tend-root .tend-scopebtn',
      '.tend-root .tend-scope-opt',
      '.tend-root .tend-scope-only',
      '.tend-root .tend-globalsearch-clear',
    ]) {
      expect(ruleBody(styles, selector), selector).toMatch(/box-shadow:\s*none;/);
    }
  });

  it('5 张卡片内部没有搜索输入框；只在四象限视图显示顶部组合筛选', async () => {
    const { root } = await mountTodo();
    const cards = [
      unassignedBox(root),
      qbox(root, 'Q1'),
      qbox(root, 'Q2'),
      qbox(root, 'Q3'),
      qbox(root, 'Q4'),
    ];
    expect(cards).toHaveLength(5);
    for (const card of cards) {
      expect(card.querySelectorAll('input')).toHaveLength(0);
    }
    const scopeBar = root.querySelector<HTMLElement>('.tend-todo-scopebar')!;
    expect(scopeBar.hidden).toBe(false);
    expect(root.querySelectorAll('.tend-todo-topbar .tend-globalsearch-input')).toHaveLength(1);

    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="inbox"]')!.click();
    expect(scopeBar.hidden).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-tend-todo-list="quadrants"]')!.click();
    expect(scopeBar.hidden).toBe(false);
    for (const card of cards) {
      expect(card.querySelectorAll('input')).toHaveLength(0);
    }
  });
});

describe('顶部范围多选下拉', () => {
  it('默认全部区域；单项勾选 / 取消与范围按钮文案同步，菜单保持展开', async () => {
    const { root } = await mountTodo();
    expect(scopeText(root)).toBe(t('todo.scope.allAreas'));
    expect(scopeMenu(root).hidden).toBe(true);

    scopeBtn(root).click();
    expect(scopeMenu(root).hidden).toBe(false);
    expect(scopeBtn(root).getAttribute('aria-expanded')).toBe('true');

    scopeOpt(root, 'Q2').click();
    expect(scopeMenu(root).hidden).toBe(false);
    expect(scopeOpt(root, 'Q2').getAttribute('aria-selected')).toBe('false');
    expect(scopeText(root)).toBe(t('todo.scope.selectedCount', { count: 4 }));

    scopeOpt(root, 'Q3').click();
    scopeOpt(root, 'Q4').click();
    expect(scopeText(root)).toBe('待分配 + Q1');

    scopeOpt(root, 'unassigned').click();
    expect(scopeText(root)).toBe('Q1');

    scopeOpt(root, 'Q1').click();
    expect(scopeText(root)).toBe(t('todo.scope.none'));

    const all = root.querySelector<HTMLButtonElement>('[data-scope-all]')!;
    expect(all.getAttribute('aria-selected')).toBe('false');
    expect(all.classList.contains('is-partial')).toBe(false);
    all.click();
    expect(scopeText(root)).toBe(t('todo.scope.allAreas'));
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(all.classList.contains('is-partial')).toBe(false);

    scopeOpt(root, 'Q2').click();
    expect(all.getAttribute('aria-selected')).toBe('false');
    expect(all.classList.contains('is-partial')).toBe(true);
    expect(scopeText(root)).toBe(t('todo.scope.selectedCount', { count: 4 }));

    all.click();
    expect(scopeText(root)).toBe(t('todo.scope.allAreas'));
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(all.classList.contains('is-partial')).toBe(false);
  });

  it('「仅看」只保留该区并关闭菜单；重复仅看同一区不重复重绘', async () => {
    const { root } = await mountTodo();
    scopeBtn(root).click();
    scopeOnly(root, 'Q1').click();
    expect(scopeMenu(root).hidden).toBe(true);
    expect(scopeBtn(root).getAttribute('aria-expanded')).toBe('false');
    expect(scopeText(root)).toBe('Q1');
    expect(scopeOpt(root, 'Q1').getAttribute('aria-selected')).toBe('true');
    expect(scopeOpt(root, 'Q2').getAttribute('aria-selected')).toBe('false');
    expect(scopeOpt(root, 'Q3').getAttribute('aria-selected')).toBe('false');
    expect(scopeOpt(root, 'Q4').getAttribute('aria-selected')).toBe('false');
    expect(scopeOpt(root, 'unassigned').getAttribute('aria-selected')).toBe('false');

    const row = rowsIn(qbox(root, 'Q1'))[0];
    scopeBtn(root).click();
    scopeOnly(root, 'Q1').click();
    expect(scopeMenu(root).hidden).toBe(true);
    expect(rowsIn(qbox(root, 'Q1'))[0]).toBe(row);
  });

  it('点击外部或按 Esc 关闭菜单', async () => {
    const { root } = await mountTodo();
    scopeBtn(root).click();
    expect(scopeMenu(root).hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(scopeMenu(root).hidden).toBe(true);

    scopeBtn(root).click();
    expect(scopeMenu(root).hidden).toBe(false);
    document.body.click();
    expect(scopeMenu(root).hidden).toBe(true);
  });
});

describe('实时搜索只过滤已选区域并高亮', () => {
  it('未分配 + Q1 搜索「司库」：仅选中区过滤高亮、计数 x/y，未选区原样，命中胶囊正确', async () => {
    const { root } = await mountTodo();
    scopeBtn(root).click();
    scopeOpt(root, 'Q2').click();
    scopeOpt(root, 'Q3').click();
    scopeOpt(root, 'Q4').click();
    expect(scopeText(root)).toBe('待分配 + Q1');

    typeSearch(root, '司库');

    const input = searchInput(root);
    expect(input.value).toBe('司库');
    expect(document.activeElement).toBe(input);
    const clear = root.querySelector<HTMLButtonElement>('.tend-globalsearch-clear')!;
    expect(clear.hidden).toBe(false);

    const unassigned = unassignedBox(root);
    expect(titlesIn(unassigned)).toEqual(['未分类司库任务']);
    expect(countOf(unassigned)).toBe('1/2');
    expect(unassigned.querySelector('.tend-todo-qcount')?.classList.contains('is-filtered')).toBe(true);
    expect(unassigned.querySelector('mark.tend-hl')?.textContent).toBe('司库');

    const q1 = qbox(root, 'Q1');
    expect(titlesIn(q1)).toEqual(['修复司库导出']);
    expect(countOf(q1)).toBe('1/3');
    expect(q1.querySelector('.tend-todo-qcount')?.classList.contains('is-filtered')).toBe(true);
    expect([...q1.querySelectorAll('mark.tend-hl')].map((node) => node.textContent)).toContain('司库');

    // 未选区域：即使含有「司库」也不受关键词影响，无高亮、计数保持原样
    const q2 = qbox(root, 'Q2');
    expect(titlesIn(q2)).toEqual(['司库需求评审', '梳理季度目标']);
    expect(countOf(q2)).toBe('2');
    expect(q2.querySelector('.tend-todo-qcount')?.classList.contains('is-filtered')).toBe(false);
    expect(q2.querySelectorAll('mark.tend-hl')).toHaveLength(0);

    const q3 = qbox(root, 'Q3');
    expect(titlesIn(q3)).toEqual(['预约设备检修']);
    expect(countOf(q3)).toBe('1');
    expect(q3.querySelectorAll('mark.tend-hl')).toHaveLength(0);

    const q4 = qbox(root, 'Q4');
    expect(titlesIn(q4)).toEqual(['整理书架']);
    expect(countOf(q4)).toBe('1');
    expect(q4.querySelectorAll('mark.tend-hl')).toHaveLength(0);

    expect(hitPill(root).hidden).toBe(false);
    expect(hitPill(root).textContent).toBe('命中 2 / 5 项');

    // 已有关键词时把 Q2 勾进范围：立即过滤并更新命中胶囊
    scopeOpt(root, 'Q2').click();
    expect(titlesIn(q2)).toEqual(['司库需求评审']);
    expect(countOf(q2)).toBe('1/2');
    expect(q2.querySelector('.tend-todo-qcount')?.classList.contains('is-filtered')).toBe(true);
    expect(q2.querySelector('mark.tend-hl')?.textContent).toBe('司库');
    expect(hitPill(root).textContent).toBe('命中 3 / 7 项');

    // 取消勾选 Q2：立即恢复原样
    scopeOpt(root, 'Q2').click();
    expect(titlesIn(q2)).toEqual(['司库需求评审', '梳理季度目标']);
    expect(countOf(q2)).toBe('2');
    expect(q2.querySelectorAll('mark.tend-hl')).toHaveLength(0);
    expect(hitPill(root).textContent).toBe('命中 2 / 5 项');
  });

  it('项目名与 #标签 命中同样高亮，且支持多 token、大小写不敏感与 AND 语义', async () => {
    const { root } = await mountTodo();
    scopeBtn(root).click();
    scopeOnly(root, 'Q1').click();

    typeSearch(root, '#标签a');
    const q1 = qbox(root, 'Q1');
    expect(titlesIn(q1)).toEqual(['回复客户邮件']);
    expect(countOf(q1)).toBe('1/3');
    const tagMark = q1.querySelector('.tend-todo-pill-tag mark.tend-hl');
    expect(tagMark?.textContent).toBe('标签A');
    expect(titlesIn(q1)[0]).not.toContain('标签A');

    typeSearch(root, '晨间工作台 司库');
    expect(titlesIn(q1)).toEqual(['修复司库导出']);
    const projectMark = q1.querySelector('.tend-todo-pill-project mark.tend-hl');
    expect(projectMark?.textContent).toBe('晨间工作台');
    expect(hitPill(root).textContent).toBe('命中 1 / 3 项');

    typeSearch(root, '晨间 不存在的词');
    expect(rowsIn(q1)).toHaveLength(0);
    const empty = q1.querySelector<HTMLElement>('.tend-todo-empty')!;
    expect(empty.hidden).toBe(false);
    expect(empty.textContent).toBe(t('todo.empty.noMatch'));
    expect(countOf(q1)).toBe('0/3');
    expect(hitPill(root).textContent).toBe('命中 0 / 3 项');
  });

  it('清空 × 立即清空关键词并恢复任务、计数与命中胶囊', async () => {
    const { root } = await mountTodo();
    typeSearch(root, '司库');
    expect(hitPill(root).hidden).toBe(false);
    expect(qbox(root, 'Q1').querySelectorAll('mark.tend-hl').length).toBeGreaterThan(0);

    const clear = root.querySelector<HTMLButtonElement>('.tend-globalsearch-clear')!;
    clear.click();

    expect(searchInput(root).value).toBe('');
    expect(clear.hidden).toBe(true);
    expect(document.activeElement).toBe(searchInput(root));
    expect(hitPill(root).hidden).toBe(true);
    expect(titlesIn(qbox(root, 'Q1'))).toEqual(['修复司库导出', '回复客户邮件', '提交月度报表']);
    expect(countOf(qbox(root, 'Q1'))).toBe('2');
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.classList.contains('is-filtered')).toBe(false);
    expect(root.querySelectorAll('mark.tend-hl')).toHaveLength(0);
    expect(titlesIn(unassignedBox(root))).toEqual(['未分类司库任务', '未分类普通任务']);
    expect(countOf(unassignedBox(root))).toBe('2');
  });
});

describe('分块渲染、定位回退与单绘去重', () => {
  it('搜索过滤不破坏 60 行分块与加载更多；被过滤掉的目标定位会清空搜索后定位', async () => {
    const lines: string[] = [];
    for (let index = 0; index < 65; index += 1) {
      lines.push(`- [ ] 批量任务 ${String(index).padStart(4, '0')} #Q1`);
    }
    lines.push('- [ ] 隐藏定位任务 #Q1');
    const { root, repo } = await mountTodo({
      [INBOX]: `# 收件箱\n\n${lines.join('\n')}\n`,
    });
    const q1 = qbox(root, 'Q1');
    expect(rowsIn(q1)).toHaveLength(60);
    q1.querySelector<HTMLButtonElement>('[data-tend-load-more="Q1"]')!.click();
    expect(rowsIn(q1)).toHaveLength(66);
    expect(countOf(q1)).toBe('66');

    typeSearch(root, '不存在的关键词');
    expect(rowsIn(q1)).toHaveLength(0);
    expect(countOf(q1)).toBe('0/66');
    expect(q1.querySelector<HTMLElement>('.tend-todo-empty')?.textContent).toBe(t('todo.empty.noMatch'));

    const tasks = await repo.listTasks();
    const target = tasks.find((task) => task.title === '隐藏定位任务')!;
    requestTaskLocate(target.id);
    await flush();

    expect(searchInput(root).value).toBe('');
    expect(root.querySelector('.tend-globalsearch-clear')?.hasAttribute('hidden')).toBe(true);
    const located = root.querySelector<HTMLElement>('.tend-todo-task-located');
    expect(located).not.toBeNull();
    expect(located!.getAttribute('data-tend-task')).toBe(target.id);
    expect(located!.querySelector('.tend-todo-tasktitle')?.textContent).toBe('隐藏定位任务');
    expect(rowsIn(q1).length).toBeGreaterThanOrEqual(66);
  });

  it('搜索 / 范围变化触发重绘，相同状态与同快照刷新不重复重绘', async () => {
    const { root, repo } = await mountTodo();
    const initialRow = rowsIn(qbox(root, 'Q1'))[0];

    typeSearch(root, '司库');
    const filteredRow = rowsIn(qbox(root, 'Q1'))[0];
    expect(filteredRow).not.toBe(initialRow);

    // 输入事件同值：不重复重绘
    typeSearch(root, '司库');
    expect(rowsIn(qbox(root, 'Q1'))[0]).toBe(filteredRow);

    // 相同快照的仓库刷新：签名包含关键词与范围，不重复重绘
    (repo as unknown as { emit(change: unknown): void }).emit({
      entity: 'task',
      type: 'update',
      id: '',
      source: 'user',
    });
    await flush();
    expect(rowsIn(qbox(root, 'Q1'))[0]).toBe(filteredRow);

    // 范围变化触发重绘，记住新范围后同快照刷新仍不重复重绘
    scopeBtn(root).click();
    scopeOpt(root, 'Q4').click();
    const afterScopeRow = rowsIn(qbox(root, 'Q1'))[0];
    expect(afterScopeRow).not.toBe(filteredRow);
    (repo as unknown as { emit(change: unknown): void }).emit({
      entity: 'task',
      type: 'update',
      id: '',
      source: 'user',
    });
    await flush();
    expect(rowsIn(qbox(root, 'Q1'))[0]).toBe(afterScopeRow);
    expect(rowsIn(qbox(root, 'Q1'))).toHaveLength(1);
    expect(qbox(root, 'Q4').querySelectorAll('mark.tend-hl')).toHaveLength(0);
  });
});
