// @vitest-environment jsdom
/**
 * 任务「类型」自定义标签：无默认值；快速新增 / 完整编辑 / 任务表三列下拉。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 调研任务 #Q1 🏷️ 调研 ⏳ 2026-12-15
- [ ] 工作任务 #Q2 🏷️ 工作
- [ ] 无类型任务 #Q3
`;

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.7.1' };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.7.1',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    listMarkdownFiles: () => [],
    resolveLink: () => null,
    async openFile() {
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

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(
  view: 'table' | 'todo' | 'week',
  tasks = TASKS,
): Promise<{ root: HTMLElement; vault: MemoryVaultPort; repo: MarkdownTendRepository }> {
  const port = new MemoryVaultPort({ [INBOX]: tasks });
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
    initialView: view,
    attention: false,
  });
  await flush();
  return { root: shell.root, vault: port, repo };
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
    (row) => row.querySelector('.t-title')?.textContent === title,
  )!;
}

function lineWith(vault: MemoryVaultPort, title: string): string {
  return vault.peek(INBOX)!.split('\n').find((line) => line.includes(title))!;
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('任务表 · 类型列自定义标签', () => {
  it('有值显示自定义标签胶囊，空值显示 —，不再默认显示行内任务', async () => {
    const { root } = await mount('table');
    expect(rowByTitle(root, '调研任务').querySelector('[data-cell="type"]')?.textContent).toBe('调研');
    expect(rowByTitle(root, '工作任务').querySelector('[data-cell="type"]')?.textContent).toBe('工作');
    expect(rowByTitle(root, '无类型任务').querySelector('[data-cell="type"]')?.textContent).toBe('—');
    expect(root.textContent).not.toContain('行内任务');
  });

  it('点击类型列弹出单元格旁下拉列表：点选已有 / 输入新标签 / 清除均立即写回', async () => {
    const { root, vault } = await mount('table');
    const cell = rowByTitle(root, '无类型任务').querySelector<HTMLElement>('[data-cell="type"]')!;
    cell.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('.ot-cell-editor-layer')).toBeNull();
    const menu = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const optionValues = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-type-option]')].map(
      (option) => option.getAttribute('data-tend-type-option'),
    );
    expect(optionValues).toEqual(['', '调研', '工作']);
    expect(
      menu.querySelector<HTMLButtonElement>('[data-tend-type-option=""]')?.getAttribute('aria-selected'),
    ).toBe('true');

    menu.querySelector<HTMLButtonElement>('[data-tend-type-option="工作"]')!.click();
    await flush();
    expect(lineWith(vault, '无类型任务')).toContain('🏷️ 工作');
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    expect(
      rowByTitle(root, '无类型任务').querySelector('[data-cell="type"]')?.textContent,
    ).toBe('工作');

    // 重新打开后当前项高亮；输入新标签回车写回
    rowByTitle(root, '无类型任务').querySelector<HTMLElement>('[data-cell="type"]')!.click();
    const menu2 = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    expect(
      menu2.querySelector<HTMLButtonElement>('[data-tend-type-option="工作"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    const input = menu2.querySelector<HTMLInputElement>('[data-tend-type-input]')!;
    input.value = '  生活  ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(lineWith(vault, '无类型任务')).toContain('🏷️ 生活');
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    expect(
      rowByTitle(root, '无类型任务').querySelector('[data-cell="type"]')?.textContent,
    ).toBe('生活');

    // 再打开，输入新标签点确定按钮写回
    rowByTitle(root, '无类型任务').querySelector<HTMLElement>('[data-cell="type"]')!.click();
    const menu3 = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    const input3 = menu3.querySelector<HTMLInputElement>('[data-tend-type-input]')!;
    input3.value = '写作';
    menu3.querySelector<HTMLButtonElement>('[data-tend-type-confirm]')!.click();
    await flush();
    expect(lineWith(vault, '无类型任务')).toContain('🏷️ 写作');

    // 清除为空
    rowByTitle(root, '无类型任务').querySelector<HTMLElement>('[data-cell="type"]')!.click();
    const menu4 = root.querySelector<HTMLElement>('[data-tend-cell-menu="taskType"]')!;
    menu4.querySelector<HTMLButtonElement>('[data-tend-type-option=""]')!.click();
    await flush();
    expect(lineWith(vault, '无类型任务')).not.toContain('🏷️');
    expect(
      rowByTitle(root, '无类型任务').querySelector('[data-cell="type"]')?.textContent,
    ).toBe('—');
  });
});

describe('快速新增 · 自定义类型标签（无默认值）', () => {
  it('待办清单快速新增：默认为空，可选已有 / 输入新标签，写入后重置', async () => {
    const { root, vault } = await mount('todo');
    const control = root.querySelector<HTMLElement>('[data-tend-quick-type]')!;
    const trigger = control.querySelector<HTMLButtonElement>('.tend-quick-trigger')!;
    expect(trigger.getAttribute('aria-label')).toBe('无类型');
    expect(trigger.textContent?.trim()).toBe('');

    trigger.click();
    const menu = control.querySelector<HTMLElement>('.tend-task-type-menu')!;
    expect(menu.hidden).toBe(false);
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[data-tend-type-option]')];
    expect(options.map((option) => option.getAttribute('data-tend-type-option'))).toEqual([
      '',
      '调研',
      '工作',
    ]);

    // 不选类型时提交：不写 token
    const todoInput = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    todoInput.value = '无类型新任务';
    todoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(lineWith(vault, '无类型新任务')).not.toContain('🏷️');

    // 点选已有类型
    trigger.click();
    control.querySelector<HTMLButtonElement>('[data-tend-type-option="调研"]')!.click();
    expect(trigger.getAttribute('aria-label')).toBe('调研');
    todoInput.value = '快速标签任务';
    todoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(lineWith(vault, '快速标签任务')).toContain('🏷️ 调研');
    expect(trigger.getAttribute('aria-label')).toBe('无类型');
    expect(trigger.textContent?.trim()).toBe('');

    // 输入新自定义标签（菜单内输入框回车）
    trigger.click();
    const input = control.querySelector<HTMLInputElement>('[data-tend-type-input]')!;
    input.value = '生活';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(trigger.getAttribute('aria-label')).toBe('生活');
    todoInput.value = '生活标签任务';
    todoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(lineWith(vault, '生活标签任务')).toContain('🏷️ 生活');
    expect(trigger.getAttribute('aria-label')).toBe('无类型');
  });

  it('周视图快速新增：默认无类型，选择已有标签写回并刷新后重置', async () => {
    const { root, vault } = await mount('week');
    const add = root.querySelector<HTMLElement>('[data-tend-week-add]')!;
    const date = add.closest<HTMLElement>('[data-tend-week-col]')!.getAttribute('data-tend-week-col')!;
    add.click();
    await flush(2);
    const control = root.querySelector<HTMLElement>(`[data-tend-week-quick-type="${date}"]`)!;
    const trigger = control.querySelector<HTMLButtonElement>('.tend-quick-trigger')!;
    expect(trigger.getAttribute('aria-label')).toBe('无类型');

    trigger.click();
    control.querySelector<HTMLButtonElement>('[data-tend-type-option="工作"]')!.click();
    expect(trigger.getAttribute('aria-label')).toBe('工作');
    const input = root.querySelector<HTMLInputElement>(`[data-tend-week-quick="${date}"]`)!;
    input.value = '周视图标签任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const line = lineWith(vault, '周视图标签任务');
    expect(line).toContain('🏷️ 工作');
    expect(line).toContain(`⏳ ${date}`);

    // 再次打开列底快速新增：类型恢复为空
    const add2 = root.querySelector<HTMLElement>(`[data-tend-week-add="${date}"]`)!;
    add2.click();
    await flush(2);
    const control2 = root.querySelector<HTMLElement>(`[data-tend-week-quick-type="${date}"]`)!;
    expect(control2.querySelector('.tend-quick-trigger')?.getAttribute('aria-label')).toBe('无类型');
  });
});

describe('完整任务编辑框 · 类型标签字段', () => {
  it('为空时输入框为空；可选已有标签、输入新标签或留空清除', async () => {
    const { root, vault } = await mount('table');
    const openEditor = async (title: string): Promise<HTMLElement> => {
      rowByTitle(root, title).querySelector<HTMLButtonElement>('[data-edit]')!.click();
      await flush();
      return document.querySelector<HTMLElement>('.tend-modal')!;
    };
    const save = async (modal: HTMLElement): Promise<void> => {
      modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
      await flush();
    };

    const modal = await openEditor('无类型任务');
    const input = modal.querySelector<HTMLInputElement>('[data-tend-field="taskType"]')!;
    expect(input.value).toBe('');
    const suggestions = [
      ...modal.querySelectorAll<HTMLButtonElement>('[data-tend-task-type-option]'),
    ];
    expect(suggestions.map((button) => button.getAttribute('data-tend-task-type-option'))).toEqual([
      '调研',
      '工作',
    ]);
    // 点选已有标签
    suggestions.find((button) => button.getAttribute('data-tend-task-type-option') === '工作')!.click();
    expect(input.value).toBe('工作');
    await save(modal);
    expect(lineWith(vault, '无类型任务')).toContain('🏷️ 工作');

    // 输入新自定义标签
    const modal2 = await openEditor('无类型任务');
    const input2 = modal2.querySelector<HTMLInputElement>('[data-tend-field="taskType"]')!;
    input2.value = '生活';
    await save(modal2);
    expect(lineWith(vault, '无类型任务')).toContain('🏷️ 生活');

    // 留空清除
    const modal3 = await openEditor('无类型任务');
    const input3 = modal3.querySelector<HTMLInputElement>('[data-tend-field="taskType"]')!;
    expect(input3.value).toBe('生活');
    input3.value = '   ';
    await save(modal3);
    expect(lineWith(vault, '无类型任务')).not.toContain('🏷️');
  });
});
