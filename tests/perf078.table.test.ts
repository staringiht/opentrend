// @vitest-environment jsdom
/**
 * 0.8.0 任务表性能回归：
 * - 首次打开仅构建 1 次 tbody（无双绘，T1）；
 * - 超过首屏行数时分批渲染 + 滚动 / 点击「加载更多」追加 + locateTask 跨首屏定位；
 * - tbody 级事件委托（监听数 O(1)，行内勾选 / 下拉 / 编辑 / 删除正常）；
 * - 搜索防抖与卸载清理定时器。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { requestTableJump } from '../src/model/jumpIntent';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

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

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function taskLines(count: number): string {
  const lines = ['# 收件箱', ''];
  for (let index = 0; index < count; index += 1) {
    lines.push(`- [ ] 任务 ${String(index).padStart(4, '0')} #Q1`);
  }
  return `${lines.join('\n')}\n`;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;
let repo: MarkdownTendRepository | null = null;

async function mountTable(
  count: number,
): Promise<{ root: HTMLElement; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort({ [INBOX]: taskLines(count) });
  const instance = new MarkdownTendRepository({ port, now: () => NOW });
  await instance.initialize();
  repo = instance;
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost();
  (host as { repository: unknown }).repository = instance;
  shell = mountTendShell({
    container,
    host,
    doc: document,
    now: () => NOW,
    initialView: 'table',
    attention: false,
  });
  await flush();
  return { root: shell.root, port };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  repo?.dispose();
  repo = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('0.8.0 任务表 T1 首次打开不双绘', () => {
  it('首次挂载与紧随的 refresh 数据未变时不重建 tbody 行节点', async () => {
    const port = new MemoryVaultPort({ [INBOX]: taskLines(4) });
    const instance = new MarkdownTendRepository({ port, now: () => NOW });
    await instance.initialize();
    repo = instance;
    container = createDiv();
    document.body.appendChild(container);
    const host = createHost();
    (host as { repository: unknown }).repository = instance;
    shell = mountTendShell({
      container,
      host,
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    const firstRow = shell.root.querySelector<HTMLElement>('tr.ot-row');
    expect(firstRow).not.toBeNull();
    await flush();
    const afterRefresh = shell.root.querySelector<HTMLElement>('tr.ot-row');
    expect(afterRefresh).toBe(firstRow);
  });
});

describe('0.8.0 任务表分批渲染与定位', () => {
  it('400 行首屏只渲染 150 行，点击加载更多 / 滚动到底分两批追加到全部，计数准确', async () => {
    const { root } = await mountTable(400);
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);
    expect(root.querySelector('.ot-foot-count')?.textContent).toBe('400 项任务');
    let more = root.querySelector<HTMLButtonElement>('.ot-load-more');
    expect(more).not.toBeNull();
    expect(more!.textContent).toContain('250');

    more!.click();
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(300);
    more = root.querySelector<HTMLButtonElement>('.ot-load-more');
    expect(more?.textContent).toContain('100');

    const scroller = root.querySelector<HTMLElement>('.ot-left')!;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 4000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 3500,
    });
    scroller.dispatchEvent(new Event('scroll'));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(400);
    expect(root.querySelector('.ot-load-more')).toBeNull();
    expect(root.querySelector('.ot-foot-count')?.textContent).toBe('400 项任务');
  });

  it('分组下保留所有分组头与准确组计数，任务行仍按首屏上限分批', async () => {
    const lines = ['# 收件箱', ''];
    for (let index = 0; index < 180; index += 1) {
      lines.push(`- [ ] 任务 ${index} #Q${index % 2 === 0 ? '1' : '2'}`);
    }
    const port = new MemoryVaultPort({ [INBOX]: `${lines.join('\n')}\n` });
    const instance = new MarkdownTendRepository({ port, now: () => NOW });
    await instance.initialize();
    repo = instance;
    container = createDiv();
    document.body.appendChild(container);
    const host = createHost();
    (host as { repository: unknown }).repository = instance;
    shell = mountTendShell({
      container,
      host,
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    await flush();

    const groupSelect = shell.root.querySelector<HTMLSelectElement>('[data-tend-table-group]')!;
    groupSelect.value = 'quadrant';
    groupSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const groups = [...shell.root.querySelectorAll<HTMLElement>('tr.ot-group')];
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.querySelector('.gcount')?.textContent)).toEqual([
      '90 项',
      '90 项',
    ]);
    expect(shell.root.querySelectorAll('tr.ot-row')).toHaveLength(150);
    expect(shell.root.querySelector('.ot-foot-count')?.textContent).toBe('180 项任务');
    expect(shell.root.querySelector('.ot-load-more')?.textContent).toContain('30');
  });

  it('locateTask 目标在第 150 行之后时自动展开到包含它的批次并高亮定位', async () => {
    const port = new MemoryVaultPort({ [INBOX]: taskLines(400) });
    const instance = new MarkdownTendRepository({ port, now: () => NOW });
    await instance.initialize();
    repo = instance;
    const tasks = await instance.listTasks();
    const target = tasks[320] ?? tasks[tasks.length - 1];
    expect(target).toBeDefined();
    requestTableJump({ taskId: target.id });
    container = createDiv();
    document.body.appendChild(container);
    const host = createHost();
    (host as { repository: unknown }).repository = instance;
    shell = mountTendShell({
      container,
      host,
      doc: document,
      now: () => NOW,
      initialView: 'table',
      attention: false,
    });
    await flush();
    await waitFor(
      () =>
        shell!.root.querySelector<HTMLElement>(
          `tr.ot-row.tend-table-row-located[data-tend-task="${target.id}"]`,
        ) !== null,
    );
    const located = shell.root.querySelector<HTMLElement>(
      `tr.ot-row.tend-table-row-located[data-tend-task="${target.id}"]`,
    );
    expect(located).not.toBeNull();
    expect(shell.root.querySelectorAll('tr.ot-row').length).toBeGreaterThanOrEqual(321);
  });

  it('大行数下 tbody 监听数量固定为 O(1)，行内勾选 / 下拉 / 编辑 / 删除仍正常', async () => {
    const addListenerSpy = vi.spyOn(HTMLTableSectionElement.prototype, 'addEventListener');
    try {
      const { root, port } = await mountTable(180);
      expect(addListenerSpy.mock.calls.length).toBeLessThanOrEqual(4);
      expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);

      // 勾选写回
      const firstTitle = root.querySelector<HTMLElement>('tr.ot-row .t-title')?.textContent ?? '';
      const firstRow = root.querySelector<HTMLElement>('tr.ot-row')!;
      firstRow.querySelector<HTMLInputElement>('.ot-check')!.click();
      await flush();
      const updated = (await repo!.listTasks()).find((task) => task.title === firstTitle);
      expect(updated?.status).toBe('done');
      expect(port.peek(INBOX)).toContain(`- [x] ${firstTitle}`);

      // 状态下拉
      const rowNow = [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
        (row) => row.querySelector('.t-title')?.textContent === firstTitle,
      )!;
      rowNow.querySelector<HTMLElement>('[data-cell="status"] button')!.click();
      expect(root.querySelector('[data-tend-cell-menu="status"]')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(root.querySelector('[data-tend-cell-menu]')).toBeNull();

      // 标题行内编辑
      rowNow.querySelector<HTMLElement>('[data-cell="title"]')!.click();
      const editor = root.querySelector<HTMLElement>('[data-tend-cell-editor="title"]')!;
      expect(editor).not.toBeNull();
      const input = editor.querySelector<HTMLInputElement>('input[data-tend-field="title"]')!;
      input.value = '行内改写任务';
      editor.querySelector<HTMLButtonElement>('[data-tend-cell-save]')!.click();
      await flush();
      expect(port.peek(INBOX)).toContain('行内改写任务');

      // 删除（二次确认）
      const editableRow = [...root.querySelectorAll<HTMLElement>('tr.ot-row')].find(
        (row) => row.querySelector('.t-title')?.textContent === '行内改写任务',
      )!;
      editableRow.querySelector<HTMLButtonElement>('[data-del]')!.click();
      await flush();
      document.querySelector<HTMLButtonElement>('.tend-modal .tend-modal-btn-danger')!.click();
      await flush();
      expect(port.peek(INBOX)).not.toContain('行内改写任务');
      expect(root.querySelectorAll('tr.ot-row')).toHaveLength(150);
      expect(root.querySelector('.ot-foot-count')?.textContent).toBe('179 项任务');
      expect(addListenerSpy.mock.calls.length).toBeLessThanOrEqual(4);
    } finally {
      addListenerSpy.mockRestore();
    }
  });
});

describe('0.8.0 任务表搜索防抖与卸载清理', () => {
  it('输入防抖 160ms 后才过滤，回车立即过滤，卸载时清理定时器', async () => {
    const { root } = await mountTable(6);
    const search = root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search.value = '任务 0003';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(6);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(6);
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(1);
    expect(root.querySelector('tr.ot-row .t-title')?.textContent).toBe('任务 0003');

    // 清空立即恢复
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(6);

    // 回车立即应用（不等防抖）
    search.value = '任务 0002';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(root.querySelectorAll('tr.ot-row')).toHaveLength(1);

    // 卸载 cleanup：挂起防抖后销毁视图，不抛出且清掉定时器。
    shell!.setView('table');
    const search2 = shell!.root.querySelector<HTMLInputElement>('[data-tend-table-search]')!;
    search2.value = '任务 0001';
    search2.dispatchEvent(new Event('input', { bubbles: true }));
    const clearSpy = vi.spyOn(window, 'clearTimeout');
    shell!.destroy();
    shell = null;
    expect(clearSpy).toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 220));
  });
});
