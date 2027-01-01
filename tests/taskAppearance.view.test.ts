// @vitest-environment jsdom
/**
 * 任务外观（0.7 修正）：颜色 / icon / 类型 / 子任务进度列，编辑框与快速新增。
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

- [ ] 带外观 #Q1 🎨 red 🧩 flag ⏳ 2026-12-15 📅 2026-12-16
  - [x] 子任务完成
  - [ ] 子任务未完成
- [ ] 无外观 #Q2
- [ ] 清空外观 #Q3 🎨 blue 🧩 star
  - [ ] 单个子任务
`;

const SKIN_TASKS = `# 收件箱

- [ ] 官方任务 #Q1 🎨 official
- [ ] 花青任务 #Q2 🎨 huaqing
- [ ] 青杉任务 #Q3 🎨 qingshan
- [ ] 黛紫任务 #Q4 🎨 daizi
- [ ] 自定义任务 #Q1 🎨 #AbCdEf 📅 2026-12-20 ⏳ 2026-12-19 ✅ 2026-12-18 ⏱ 30m 📝「说明」 #项目/alpha
- [ ] 旧橙任务 #Q2 🎨 orange
`;

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.13', ...overrides };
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
    listMarkdownFiles: () => ['Tend/笔记/说明.md'],
    resolveLink: (linkpath: string) => (/\.md$/i.test(linkpath) ? linkpath : `${linkpath}.md`),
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
let port: MemoryVaultPort | null = null;

async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(
  view: 'table' | 'todo' | 'week',
  tasks = TASKS,
  settings: Partial<TendSettings> = {},
): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; vault: MemoryVaultPort }> {
  port = new MemoryVaultPort({ [INBOX]: tasks });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(settings);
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
  return { root: shell.root, repo, vault: port };
}

function rowByTitle(root: HTMLElement, title: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
    (row) => row.querySelector('.t-title')?.textContent === title,
  )!;
}

function lineWith(vault: MemoryVaultPort, title: string): string {
  return vault.peek(INBOX)!.split('\n').find((line) => line.includes(title))!;
}

function expectColor(value: string, hex: string): void {
  const normalized = value.toLowerCase();
  const n = parseInt(hex.slice(1), 16);
  const rgb = `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  const compact = `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
  expect(normalized.includes(hex.toLowerCase()) || normalized.includes(rgb) || normalized.includes(compact)).toBe(
    true,
  );
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('任务表 · 任务属性列', () => {
  it('自定义类型为空显示 —、不伪造默认类型；icon、颜色、子任务进度正常显示', async () => {
    const { root } = await mount('table');
    const row = rowByTitle(root, '带外观');

    // 解析后标题里没有 token；类型为空时显示占位，不默认显示「行内任务」。
    expect(row.querySelector('.t-title')?.textContent).toBe('带外观');
    expect(row.querySelector('[data-cell="type"]')?.textContent).toBe('—');
    expect(row.querySelector('[data-cell="type"] svg')).toBeNull();
    expect(row.querySelector('[data-cell="type"]')?.textContent).not.toContain('行内任务');
    expect(new Set([...root.querySelectorAll('[data-cell="type"]')].map((cell) => cell.textContent)).size).toBe(1);

    // 0.8.0 Airtable：颜色竖条与图标都在任务名称列内，不再单独占列。
    const colorBar = row.querySelector<HTMLElement>('[data-col="task"] .ot-task-colorbar')!;
    expect(colorBar).not.toBeNull();
    expect(colorBar.getAttribute('data-task-color')).toBe('red');
    expect(colorBar.getAttribute('data-tend-task-color')).toBe('red');
    expectColor(colorBar.style.background, '#e41a1b');

    const iconBtn = row.querySelector<HTMLElement>('[data-col="task"] .ot-task-ico')!;
    expect(iconBtn.querySelector('svg')).not.toBeNull();
    expect(iconBtn.getAttribute('data-tend-task-icon')).toBe('flag');

    const subtasks = row.querySelector<HTMLElement>('[data-col="sub"]')!;
    expect(subtasks.textContent).toBe('1/2');
    expect(subtasks.getAttribute('data-done')).toBe('1');
    expect(subtasks.getAttribute('data-total')).toBe('2');

    const plain = rowByTitle(root, '无外观');
    expect(plain.querySelector('.ot-task-colorbar')?.classList.contains('is-empty')).toBe(true);
    expect(plain.querySelector('.ot-task-colorbar')?.getAttribute('data-task-color')).toBe('');
    expect(plain.querySelector('.ot-task-ico')?.classList.contains('is-empty')).toBe(true);
    expect(plain.querySelector('.ot-task-ico')?.getAttribute('data-tend-task-icon')).toBeNull();
    expect(plain.querySelector('[data-col="sub"]')?.textContent).toBe('—');

    expect(rowByTitle(root, '清空外观').querySelector('[data-col="sub"]')?.textContent).toBe(
      '0/1',
    );
  });

  it('皮肤色显示名称与实际强调色，自定义色显示 hex，旧色按原色显示且不破坏其它字段', async () => {
    const { root, vault } = await mount('table', SKIN_TASKS);
    const expectations: Array<[string, string, string]> = [
      ['官方任务', '砖红', '#c2410c'],
      ['花青任务', '花青', '#1f5a86'],
      ['青杉任务', '青绿', '#14665c'],
      ['黛紫任务', '湖蓝', '#3f84a8'],
      ['自定义任务', '#abcdef', '#abcdef'],
      ['旧橙任务', '橙色', '#ff7124'],
    ];
    for (const [title, label, hex] of expectations) {
      const row = rowByTitle(root, title);
      const bar = row.querySelector<HTMLElement>('.ot-task-colorbar')!;
      expect(bar).not.toBeNull();
      expectColor(bar.style.background, hex);
      expect(bar.title).toContain(label);
      expect(row.querySelector('[data-col="color"], [data-col="icon"]')).toBeNull();
    }
    // 旧数据不自动改写，其它 token 原样保留
    expect(lineWith(vault, '自定义任务')).toBe(
      '- [ ] 自定义任务 #Q1 🎨 #AbCdEf 📅 2026-12-20 ⏳ 2026-12-19 ✅ 2026-12-18 ⏱ 30m 📝「说明」 #项目/alpha',
    );
    expect(rowByTitle(root, '自定义任务').querySelector('.t-title')?.textContent).toBe('自定义任务');

    // 切换深色后肤色跟随当前模式更新
    const skinBtn = root.querySelector<HTMLButtonElement>('.tend-skin-btn')!;
    skinBtn.click(); // follow -> light
    skinBtn.click(); // light -> dark
    await flush(2);
    const darkExpectations: Array<[string, string]> = [
      ['官方任务', '#e08a62'],
      ['花青任务', '#7eadd0'],
      ['青杉任务', '#6fbfb4'],
      ['黛紫任务', '#3f84a8'],
    ];
    for (const [title, hex] of darkExpectations) {
      const row = rowByTitle(root, title);
      expectColor(row.querySelector<HTMLElement>('.ot-task-colorbar')!.style.background, hex);
    }
    // 旧色与自定义色在深色下保持自身颜色
    expectColor(
      rowByTitle(root, '旧橙任务').querySelector<HTMLElement>('.ot-task-colorbar')!.style.background,
      '#ff7124',
    );
    expectColor(
      rowByTitle(root, '自定义任务').querySelector<HTMLElement>('.ot-task-colorbar')!.style.background,
      '#abcdef',
    );
  });

  it('点颜色列只开四套皮肤 + 自定义取色选择器，选择/清除写回 Markdown，不弹整张编辑框', async () => {
    const { root, vault } = await mount('table');
    rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-colorbar')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="taskColor"]')!;
    const options = [...editor.querySelectorAll<HTMLButtonElement>('button[data-tend-color]')];
    expect(options.map((button) => button.getAttribute('data-tend-color'))).toEqual([
      'official',
      'huaqing',
      'qingshan',
      'daizi',
      '',
    ]);
    // 选择器里不再出现蓝 / 红 / 橙 / 灰
    expect(options.map((button) => button.getAttribute('data-tend-color'))).not.toContain('blue');
    expect(options.map((button) => button.getAttribute('data-tend-color'))).not.toContain('red');
    expect(options.map((button) => button.getAttribute('data-tend-color'))).not.toContain('orange');
    expect(options.map((button) => button.getAttribute('data-tend-color'))).not.toContain('gray');
    const customInput = editor.querySelector<HTMLInputElement>('input[type="color"]')!;
    expect(customInput).not.toBeNull();

    editor.querySelector<HTMLButtonElement>('button[data-tend-color="official"]')!.click();
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🎨 official');
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-task-color')).toBe(
      'official',
    );
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('title')).toContain('砖红');
    expectColor(
      rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-colorbar')!.style.background,
      '#c2410c',
    );
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-colorbar')!.click();
    const editor2 = root.querySelector<HTMLElement>('[data-tend-cell-editor="taskColor"]')!;
    const customInput2 = editor2.querySelector<HTMLInputElement>('input[type="color"]')!;
    customInput2.value = '#12ab34';
    customInput2.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🎨 #12ab34');
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-task-color')).toBe(
      '#12ab34',
    );
    expectColor(
      rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-colorbar')!.style.background,
      '#12ab34',
    );

    rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-colorbar')!.click();
    root
      .querySelector<HTMLButtonElement>(
        '[data-tend-cell-editor="taskColor"] button[data-tend-color=""]',
      )!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).not.toContain('🎨');
    const clearedBar = rowByTitle(root, '无外观').querySelector('.ot-task-colorbar');
    expect(clearedBar?.classList.contains('is-empty')).toBe(true);
    expect(clearedBar?.getAttribute('data-task-color')).toBe('');
  });

  it('点 icon 列只开图标选择器，选择/清除写回 Markdown，不弹整张编辑框', async () => {
    const { root, vault } = await mount('table');
    rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-ico')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="taskIcon"]')!;
    expect(editor.querySelectorAll('button[data-tend-icon]').length).toBeGreaterThan(2);
    editor.querySelector<HTMLButtonElement>('button[data-tend-icon="star"]')!.click();
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🧩 star');
    expect(rowByTitle(root, '无外观').querySelector('[data-tend-task-icon="star"]')).not.toBeNull();

    rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-task-ico')!.click();
    root
      .querySelector<HTMLButtonElement>(
        '[data-tend-cell-editor="taskIcon"] button[data-tend-icon=""]',
      )!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).not.toContain('🧩');
  });

  it('类型列点击弹出单元格旁下拉列表，不弹整张编辑框或居中列编辑器；子任务进度仍只读', async () => {
    const { root } = await mount('table');
    const row = rowByTitle(root, '带外观');
    row.querySelector<HTMLElement>('[data-cell="type"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();
    expect(root.querySelector('[data-tend-cell-menu="taskType"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
    row.querySelector<HTMLElement>('[data-col="sub"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();
    expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();
  });

  it('编辑任务对话框可选皮肤色 / 自定义色和 icon，保存与清除都写回 Markdown', async () => {
    const { root, vault } = await mount('table');
    rowByTitle(root, '无外观').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal')!;
    const colorField = modal.querySelector<HTMLElement>('[data-tend-field="taskColor"]')!;
    const iconField = modal.querySelector<HTMLElement>('[data-tend-field="taskIcon"]')!;
    expect(colorField).not.toBeNull();
    expect(iconField).not.toBeNull();
    colorField.querySelector<HTMLButtonElement>('[data-tend-color="qingshan"]')!.click();
    iconField.querySelector<HTMLButtonElement>('[data-tend-icon="heart"]')!.click();
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🎨 qingshan');
    expect(lineWith(vault, '无外观')).toContain('🧩 heart');
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-task-color')).toBe(
      'qingshan',
    );

    // 再打开改为自定义颜色
    rowByTitle(root, '无外观').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    const modalCustom = document.querySelector<HTMLElement>('.tend-modal')!;
    const modalCustomInput = modalCustom.querySelector<HTMLInputElement>(
      '[data-tend-field="taskColor"] input[type="color"]',
    )!;
    modalCustomInput.value = '#336699';
    modalCustomInput.dispatchEvent(new Event('input', { bubbles: true }));
    [...modalCustom.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🎨 #336699');
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-task-color')).toBe(
      '#336699',
    );

    // 再打开清空
    rowByTitle(root, '无外观').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    const modal2 = document.querySelector<HTMLElement>('.tend-modal')!;
    modal2.querySelector<HTMLButtonElement>('[data-tend-field="taskColor"] [data-tend-color=""]')!.click();
    modal2.querySelector<HTMLButtonElement>('[data-tend-field="taskIcon"] [data-tend-icon=""]')!.click();
    [...modal2.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).not.toContain('🎨');
    expect(lineWith(vault, '无外观')).not.toContain('🧩');
  });

  it('旧颜色在对话框里不显示为选项，未修改保存不自动改写笔记', async () => {
    const { root, vault } = await mount('table');
    const before = lineWith(vault, '带外观');
    rowByTitle(root, '带外观').querySelector<HTMLButtonElement>('[data-edit]')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal')!;
    const options = [...modal.querySelectorAll<HTMLButtonElement>('[data-tend-field="taskColor"] button[data-tend-color]')];
    expect(options.map((button) => button.getAttribute('data-tend-color'))).toEqual([
      'official',
      'huaqing',
      'qingshan',
      'daizi',
      '',
    ]);
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
    expect(lineWith(vault, '带外观')).toBe(before);
  });
});

describe('四象限 / 待办列表任务行 · 颜色竖条与图标', () => {
  it('有 taskColor / taskIcon 时显示，无则不占位，肤色随浅深模式解析', async () => {
    const tasks = `# 收件箱

- [ ] 四象限外观 #Q1 🎨 qingshan 🧩 star
- [ ] 旧色外观 #Q2 🎨 red
- [ ] 自定义外观 #Q3 🎨 #AbCdEf 🧩 flag
- [ ] 无外观任务 #Q4
`;
    const { root } = await mount('todo', tasks);
    const rowFor = (title: string): HTMLElement =>
      [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
        (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === title,
      )!;

    const skinned = rowFor('四象限外观');
    const bar = skinned.querySelector<HTMLElement>('.tend-todo-tasktitle .ot-task-colorbar')!;
    expect(bar).not.toBeNull();
    expect(bar.getAttribute('data-tend-task-color')).toBe('qingshan');
    expectColor(bar.style.background, '#14665c');
    const icon = skinned.querySelector<HTMLElement>('.tend-todo-tasktitle [data-tend-task-icon="star"]')!;
    expect(icon).not.toBeNull();
    expect(icon.querySelector('svg')).not.toBeNull();
    // 颜色竖条在图标与标题之前，标题文本不带 token。
    expect(skinned.querySelector('.tend-todo-tasktitle')?.textContent).toBe('四象限外观');

    const legacy = rowFor('旧色外观');
    expectColor(
      legacy.querySelector<HTMLElement>('.tend-todo-tasktitle .ot-task-colorbar')!.style.background,
      '#e41a1b',
    );
    expect(legacy.querySelector('.tend-todo-tasktitle [data-tend-task-icon]')).toBeNull();

    const custom = rowFor('自定义外观');
    expectColor(
      custom.querySelector<HTMLElement>('.tend-todo-tasktitle .ot-task-colorbar')!.style.background,
      '#abcdef',
    );
    expect(
      custom.querySelector('.tend-todo-tasktitle [data-tend-task-icon="flag"] svg'),
    ).not.toBeNull();

    const plain = rowFor('无外观任务');
    expect(plain.querySelector('.tend-todo-tasktitle .ot-task-colorbar')).toBeNull();
    expect(plain.querySelector('.tend-todo-tasktitle [data-tend-task-icon]')).toBeNull();

    const skinBtn = root.querySelector<HTMLButtonElement>('.tend-skin-btn')!;
    skinBtn.click(); // follow -> light
    skinBtn.click(); // light -> dark
    await flush(2);
    expectColor(
      rowFor('四象限外观').querySelector<HTMLElement>('.tend-todo-tasktitle .ot-task-colorbar')!.style
        .background,
      '#6fbfb4',
    );
  });
});

