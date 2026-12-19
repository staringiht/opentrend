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

function pickQuickOption(control: HTMLElement, attr: 'data-tend-color' | 'data-tend-icon', value: string): void {
  control.querySelector<HTMLButtonElement>('.tend-quick-trigger')!.click();
  control.querySelector<HTMLButtonElement>(`[${attr}="${value}"]`)!.click();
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

/** 模拟 Obsidian 包含块偏移：弹出菜单的视口坐标 = origin + style.left/top。 */
function mockQuickMenuContainingBlock(originLeft: number, originTop: number): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect');
  const original = (el: HTMLElement): DOMRect =>
    Element.prototype.getBoundingClientRect.call(el);
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this.classList.contains('tend-quick-menu')) {
      const left = Number.parseFloat(this.style.left || '0') || 0;
      const top = Number.parseFloat(this.style.top || '0') || 0;
      return makeRect(originLeft + left, originTop + top, 180, 120);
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

    const colorBar = row.querySelector<HTMLElement>('.t-title .ot-task-colorbar')!;
    expect(colorBar).not.toBeNull();
    expect(colorBar.getAttribute('data-tend-task-color')).toBe('red');
    expectColor(colorBar.style.background, '#e41a1b');

    const colorCell = row.querySelector<HTMLElement>('[data-cell="color"]')!;
    expect(colorCell.textContent).toContain('红色');
    expect(colorCell.querySelector('.ot-color-dot')).not.toBeNull();
    expectColor(colorCell.querySelector<HTMLElement>('.ot-color-dot')!.style.background, '#e41a1b');

    const iconCell = row.querySelector<HTMLElement>('[data-cell="icon"]')!;
    expect(iconCell.querySelector('svg')).not.toBeNull();
    expect(iconCell.querySelector('[data-tend-task-icon="flag"]')).not.toBeNull();

    const subtasks = row.querySelector<HTMLElement>('[data-cell="subtasks"]')!;
    expect(subtasks.textContent).toBe('1 / 2');
    expect(subtasks.getAttribute('data-done')).toBe('1');
    expect(subtasks.getAttribute('data-total')).toBe('2');

    const plain = rowByTitle(root, '无外观');
    expect(plain.querySelector('.t-title .ot-task-colorbar')).toBeNull();
    expect(plain.querySelector('[data-cell="color"]')?.textContent).toBe('—');
    expect(plain.querySelector('[data-cell="icon"]')?.textContent).toBe('—');
    expect(plain.querySelector('[data-cell="subtasks"]')?.textContent).toBe('');

    expect(rowByTitle(root, '清空外观').querySelector('[data-cell="subtasks"]')?.textContent).toBe(
      '0 / 1',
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
      const cell = row.querySelector<HTMLElement>('[data-cell="color"]')!;
      expect(cell.textContent).toContain(label);
      expectColor(cell.querySelector<HTMLElement>('.ot-color-dot')!.style.background, hex);
      const bar = row.querySelector<HTMLElement>('.t-title .ot-task-colorbar')!;
      expect(bar).not.toBeNull();
      expectColor(bar.style.background, hex);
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
      expectColor(
        row.querySelector<HTMLElement>('[data-cell="color"] .ot-color-dot')!.style.background,
        hex,
      );
      expectColor(row.querySelector<HTMLElement>('.t-title .ot-task-colorbar')!.style.background, hex);
    }
    // 旧色与自定义色在深色下保持自身颜色
    expectColor(
      rowByTitle(root, '旧橙任务').querySelector<HTMLElement>('.ot-color-dot')!.style.background,
      '#ff7124',
    );
    expectColor(
      rowByTitle(root, '自定义任务').querySelector<HTMLElement>('.ot-color-dot')!.style.background,
      '#abcdef',
    );
  });

  it('点颜色列只开四套皮肤 + 自定义取色选择器，选择/清除写回 Markdown，不弹整张编辑框', async () => {
    const { root, vault } = await mount('table');
    rowByTitle(root, '无外观').querySelector<HTMLElement>('[data-cell="color"]')!.click();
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
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-tend-task-color')).toBe(
      'official',
    );
    expect(rowByTitle(root, '无外观').querySelector('[data-cell="color"]')?.textContent).toContain('砖红');
    expectColor(
      rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-color-dot')!.style.background,
      '#c2410c',
    );
    expect(root.querySelector('[data-tend-cell-editor]')).toBeNull();

    rowByTitle(root, '无外观').querySelector<HTMLElement>('[data-cell="color"]')!.click();
    const editor2 = root.querySelector<HTMLElement>('[data-tend-cell-editor="taskColor"]')!;
    const customInput2 = editor2.querySelector<HTMLInputElement>('input[type="color"]')!;
    customInput2.value = '#12ab34';
    customInput2.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🎨 #12ab34');
    expect(rowByTitle(root, '无外观').querySelector('[data-cell="color"]')?.textContent).toContain('#12ab34');
    expectColor(
      rowByTitle(root, '无外观').querySelector<HTMLElement>('.ot-color-dot')!.style.background,
      '#12ab34',
    );

    rowByTitle(root, '无外观').querySelector<HTMLElement>('[data-cell="color"]')!.click();
    root
      .querySelector<HTMLButtonElement>(
        '[data-tend-cell-editor="taskColor"] button[data-tend-color=""]',
      )!
      .click();
    await flush();
    expect(lineWith(vault, '无外观')).not.toContain('🎨');
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')).toBeNull();
  });

  it('点 icon 列只开图标选择器，选择/清除写回 Markdown，不弹整张编辑框', async () => {
    const { root, vault } = await mount('table');
    rowByTitle(root, '无外观').querySelector<HTMLElement>('[data-cell="icon"]')!.click();
    expect(document.querySelector('.tend-modal')).toBeNull();
    const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="taskIcon"]')!;
    expect(editor.querySelectorAll('button[data-tend-icon]').length).toBeGreaterThan(2);
    editor.querySelector<HTMLButtonElement>('button[data-tend-icon="star"]')!.click();
    await flush();
    expect(lineWith(vault, '无外观')).toContain('🧩 star');
    expect(rowByTitle(root, '无外观').querySelector('[data-tend-task-icon="star"]')).not.toBeNull();

    rowByTitle(root, '无外观').querySelector<HTMLElement>('[data-cell="icon"]')!.click();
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
    row.querySelector<HTMLElement>('[data-cell="subtasks"]')!.click();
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
    expect(rowByTitle(root, '无外观').querySelector('.ot-task-colorbar')?.getAttribute('data-tend-task-color')).toBe(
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
    expect(rowByTitle(root, '无外观').querySelector('[data-cell="color"]')?.textContent).toContain('#336699');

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

describe('新建任务 · 快速新增可选颜色与 icon', () => {
  it('待办清单快速新增：按钮与选项只用色块 / 图标，不显示文字，写入 Markdown 后重置', async () => {
    const { root, vault } = await mount('todo');
    const color = root.querySelector<HTMLElement>('[data-tend-quick-color]')!;
    const icon = root.querySelector<HTMLElement>('[data-tend-quick-icon]')!;
    const colorCustom = root.querySelector<HTMLInputElement>('[data-tend-quick-color-custom]')!;
    expect(color).not.toBeNull();
    expect(icon).not.toBeNull();
    expect(color.textContent?.trim()).toBe('');
    expect(icon.textContent?.trim()).toBe('');
    expect(color.querySelector('.tend-quick-trigger .tend-task-color-swatch-none')).not.toBeNull();
    expect(icon.querySelector('.tend-quick-trigger .tend-task-icon-empty')).not.toBeNull();
    expect(color.querySelector('.tend-quick-trigger')?.getAttribute('aria-label')).toBe('无颜色');
    expect(icon.querySelector('.tend-quick-trigger')?.getAttribute('aria-label')).toBe('无图标');

    // 点开后的选项只画色块 / 图标，文字留在 aria-label 与 title。
    const colorOptions = [...color.querySelectorAll<HTMLButtonElement>('[data-tend-color]')];
    expect(colorOptions.map((option) => option.getAttribute('data-tend-color'))).toEqual([
      '',
      'official',
      'huaqing',
      'qingshan',
      'daizi',
      'custom',
    ]);
    expect(colorOptions.map((option) => option.textContent?.trim())).toEqual([
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
    expect(colorOptions.every((option) => option.querySelector('.tend-task-color-swatch'))).toBe(true);
    expect(colorOptions.map((option) => option.getAttribute('data-tend-color'))).not.toContain('blue');
    expect(colorOptions.map((option) => option.getAttribute('data-tend-color'))).not.toContain('red');
    expect(colorOptions.map((option) => option.getAttribute('data-tend-color'))).not.toContain('orange');
    expect(colorOptions.map((option) => option.getAttribute('data-tend-color'))).not.toContain('gray');
    expect(colorOptions.find((option) => option.dataset.tendColor === 'official')?.getAttribute('aria-label')).toBe(
      '砖红',
    );
    expect(colorOptions.find((option) => option.dataset.tendColor === 'custom')?.getAttribute('title')).toBe(
      '自定义取色',
    );
    const iconOptions = [...icon.querySelectorAll<HTMLButtonElement>('[data-tend-icon]')];
    expect(iconOptions.map((option) => option.getAttribute('data-tend-icon')).slice(0, 3)).toEqual([
      '',
      'flag',
      'star',
    ]);
    expect(iconOptions.every((option) => option.textContent?.trim() === '')).toBe(true);
    expect(iconOptions[0].querySelector('.tend-task-icon-empty')).not.toBeNull();
    expect(iconOptions[1].querySelector('svg')).not.toBeNull();
    expect(iconOptions[1].getAttribute('aria-label')).toBe('旗标');

    expect(colorCustom.hidden).toBe(true);
    pickQuickOption(color, 'data-tend-color', 'official');
    pickQuickOption(icon, 'data-tend-icon', 'star');
    expect(color.querySelector<HTMLElement>('.tend-quick-trigger .tend-task-color-swatch')?.style.background).not.toBe(
      '',
    );
    expect(color.querySelector('.tend-quick-trigger')?.getAttribute('aria-label')).toBe('砖红');
    expect(icon.querySelector('.tend-quick-trigger svg')).not.toBeNull();
    expect(icon.querySelector('.tend-quick-trigger')?.getAttribute('aria-label')).toBe('星标');

    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    input.value = '快速外观任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const line = lineWith(vault, '快速外观任务');
    expect(line).toContain('🎨 official');
    expect(line).toContain('🧩 star');
    expect(line).toMatch(/^- \[ \] 快速外观任务 /);
    expect(color.querySelector('.tend-quick-trigger .tend-task-color-swatch-none')).not.toBeNull();
    expect(icon.querySelector('.tend-quick-trigger .tend-task-icon-empty')).not.toBeNull();
    expect(colorCustom.hidden).toBe(true);

    pickQuickOption(color, 'data-tend-color', 'custom');
    expect(colorCustom.hidden).toBe(false);
    colorCustom.value = '#aabbcc';
    colorCustom.dispatchEvent(new Event('input', { bubbles: true }));
    expectColor(
      color.querySelector<HTMLElement>('.tend-quick-trigger .tend-task-color-swatch')!.style.background,
      '#aabbcc',
    );
    expect(color.querySelector('.tend-quick-trigger')?.textContent?.trim()).toBe('');
    input.value = '快速自定义任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(lineWith(vault, '快速自定义任务')).toContain('🎨 #aabbcc');
    expect(color.querySelector('.tend-quick-trigger .tend-task-color-swatch-none')).not.toBeNull();
    expect(colorCustom.hidden).toBe(true);
  });

  it('周待办列底快速新增同样只用色块 / 图标，可写皮肤色 / 自定义色与 icon', async () => {
    const { root, vault } = await mount('week');
    const add = root.querySelector<HTMLElement>('[data-tend-week-add]')!;
    const column = add.closest<HTMLElement>('[data-tend-week-col]')!;
    const date = column.getAttribute('data-tend-week-col')!;
    add.click();
    await flush(2);
    const color = root.querySelector<HTMLElement>(`[data-tend-week-quick-color="${date}"]`)!;
    const icon = root.querySelector<HTMLElement>(`[data-tend-week-quick-icon="${date}"]`)!;
    expect(color.textContent?.trim()).toBe('');
    expect(icon.textContent?.trim()).toBe('');
    expect(color.querySelector('.tend-quick-trigger .tend-task-color-swatch-none')).not.toBeNull();
    expect(icon.querySelector('.tend-quick-trigger .tend-task-icon-empty')).not.toBeNull();
    expect(
      [...color.querySelectorAll<HTMLButtonElement>('[data-tend-color]')].map((option) =>
        option.getAttribute('data-tend-color'),
      ),
    ).toEqual(['', 'official', 'huaqing', 'qingshan', 'daizi', 'custom']);
    expect(
      [...icon.querySelectorAll<HTMLButtonElement>('[data-tend-icon]')].every(
        (option) => option.textContent?.trim() === '',
      ),
    ).toBe(true);

    pickQuickOption(color, 'data-tend-color', 'custom');
    const colorCustom = root.querySelector<HTMLInputElement>(
      `[data-tend-week-quick-color-custom="${date}"]`,
    )!;
    expect(colorCustom.hidden).toBe(false);
    colorCustom.value = '#0f766e';
    colorCustom.dispatchEvent(new Event('input', { bubbles: true }));
    pickQuickOption(icon, 'data-tend-icon', 'bolt');
    expect(icon.querySelector('.tend-quick-trigger svg')).not.toBeNull();
    expect(color.querySelector('.tend-quick-trigger')?.textContent?.trim()).toBe('');
    const input = root.querySelector<HTMLInputElement>(`[data-tend-week-quick="${date}"]`)!;
    input.value = '周列外观任务';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const line = lineWith(vault, '周列外观任务');
    expect(line).toContain('🎨 #0f766e');
    expect(line).toContain('🧩 bolt');
    expect(line).toContain(`⏳ ${date}`);
  });
  it('快速新增颜色 / 图标菜单使用视口内 fixed 定位，点外部 / 再点 / Esc 收起', async () => {
    const { root } = await mount('todo');
    const color = root.querySelector<HTMLElement>('[data-tend-quick-color]')!;
    const trigger = color.querySelector<HTMLButtonElement>('.tend-quick-trigger')!;
    const menu = color.querySelector<HTMLElement>('.tend-quick-menu')!;
    expect(color.classList.contains('tend-quick-select')).toBe(true);
    expect(color.classList.contains('tend-task-quick-select')).toBe(true);
    trigger.getBoundingClientRect = () =>
      ({ left: 950, right: 988, top: 700, bottom: 738, width: 38, height: 38, x: 950, y: 700, toJSON: () => ({}) });
    trigger.click();
    expect(menu.hidden).toBe(false);
    expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left).toBeLessThanOrEqual(window.innerWidth - 200 - 8);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top).toBeLessThanOrEqual(window.innerHeight - 160 - 8);

    trigger.click();
    expect(menu.hidden).toBe(true);

    trigger.click();
    expect(menu.hidden).toBe(false);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.body.click();
    expect(menu.hidden).toBe(true);

    trigger.click();
    expect(menu.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.hidden).toBe(true);
  });
});

describe('快速新增 · 菜单锚定与 Obsidian 包含块偏移', () => {
  it('待办清单三个按钮在包含块偏移下正下方左对齐，scroll / resize 后重算保持对齐', async () => {
    const { root } = await mount('todo');
    const restore = mockQuickMenuContainingBlock(48, 80);
    try {
      const controls = [
        root.querySelector<HTMLElement>('[data-tend-quick-type]')!,
        root.querySelector<HTMLElement>('[data-tend-quick-color]')!,
        root.querySelector<HTMLElement>('[data-tend-quick-icon]')!,
      ];
      expect(controls.every(Boolean)).toBe(true);
      for (let index = 0; index < controls.length; index += 1) {
        const control = controls[index];
        const trigger = control.querySelector<HTMLButtonElement>('.tend-quick-trigger')!;
        const menu = control.querySelector<HTMLElement>('.tend-quick-menu')!;
        const anchorRect = makeRect(140 + index * 24, 220 + index * 10, 22, 22);
        trigger.getBoundingClientRect = () => anchorRect;
        trigger.click();
        expect(menu.hidden).toBe(false);
        expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
        expect(Number.parseFloat(menu.style.left)).toBe(anchorRect.left - 48);
        expect(Number.parseFloat(menu.style.top)).toBe(anchorRect.bottom + 4 - 80);
        const finalRect = menu.getBoundingClientRect();
        expect(finalRect.left).toBe(anchorRect.left);
        expect(finalRect.top).toBe(anchorRect.bottom + 4);

        if (index === 0) {
          // 容器滚动后菜单按新按钮位置重算。
          const movedRect = makeRect(260, 300, 22, 22);
          trigger.getBoundingClientRect = () => movedRect;
          document.dispatchEvent(new Event('scroll'));
          expect(menu.hidden).toBe(false);
          expect(Number.parseFloat(menu.style.left)).toBe(260 - 48);
          expect(Number.parseFloat(menu.style.top)).toBe(300 + 22 + 4 - 80);

          // 窗口 resize 后同样重算。
          const resizedRect = makeRect(180, 260, 22, 22);
          trigger.getBoundingClientRect = () => resizedRect;
          window.dispatchEvent(new Event('resize'));
          expect(menu.hidden).toBe(false);
          expect(Number.parseFloat(menu.style.left)).toBe(180 - 48);
          expect(Number.parseFloat(menu.style.top)).toBe(260 + 22 + 4 - 80);
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(menu.hidden).toBe(true);
      }
    } finally {
      restore();
    }
  });

  it('周视图列底快速新增三个按钮同样扣除包含块偏移并正下方左对齐', async () => {
    const { root } = await mount('week');
    root.querySelector<HTMLElement>('[data-tend-week-add]')!.click();
    await flush(2);
    const restore = mockQuickMenuContainingBlock(48, 80);
    try {
      const controls = [
        root.querySelector<HTMLElement>('[data-tend-quick-type]')!,
        root.querySelector<HTMLElement>('[data-tend-quick-color]')!,
        root.querySelector<HTMLElement>('[data-tend-quick-icon]')!,
      ];
      expect(controls.every(Boolean)).toBe(true);
      for (let index = 0; index < controls.length; index += 1) {
        const control = controls[index];
        const trigger = control.querySelector<HTMLButtonElement>('.tend-quick-trigger')!;
        const menu = control.querySelector<HTMLElement>('.tend-quick-menu')!;
        const anchorRect = makeRect(136 + index * 18, 240 + index * 8, 20, 20);
        trigger.getBoundingClientRect = () => anchorRect;
        trigger.click();
        expect(menu.hidden).toBe(false);
        expect(menu.classList.contains('tend-popover-anchored')).toBe(true);
        expect(Number.parseFloat(menu.style.left)).toBe(anchorRect.left - 48);
        expect(Number.parseFloat(menu.style.top)).toBe(anchorRect.bottom + 4 - 80);
        const finalRect = menu.getBoundingClientRect();
        expect(finalRect.left).toBe(anchorRect.left);
        expect(finalRect.top).toBe(anchorRect.bottom + 4);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(menu.hidden).toBe(true);
      }
    } finally {
      restore();
    }
  });
});
