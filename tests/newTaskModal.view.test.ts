// @vitest-environment jsdom
/**
 * 0.8 全局新建任务弹框 v3：收起 / 展开布局、标题聚焦、日期快捷与无日期、
 * 象限 / 项目下拉、标签回车新增与移除、完整写回与「钟点时间绝不进入日期 / 估时 token」红线。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { Task } from '../src/model/types';
import { parseTaskLine } from '../src/storage/taskLine';
import { openNewTaskModal } from '../src/ui/newTaskModal';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const PROJECTS: Record<string, string> = {
  'Tend/项目/司库产品.md': `---
tend: project
name: 司库产品
tag: 司库产品
color: "#C2410C"
status: active
---
司库产品
`,
  'Tend/项目/Tend.md': `---
tend: project
name: Tend
tag: Tend
color: "#1F5A86"
status: active
---
Tend
`,
};

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.8.0' };
  const listeners = new Set<(next: TendSettings) => void>();
  return {
    settings,
    repository: null as never,
    getVersion: () => '0.8.0',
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
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function mount(): Promise<{
  root: HTMLElement;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
}> {
  const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n', ...PROJECTS });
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
    initialView: 'home',
  });
  await flush();
  return { root: shell.root, repo, port };
}

async function openModal(root: HTMLElement): Promise<HTMLElement> {
  root.querySelector<HTMLButtonElement>('[data-tend-new-task]')!.click();
  const modal = root.querySelector<HTMLElement>('.tend-modal');
  expect(modal).not.toBeNull();
  await flush(4);
  return modal!;
}

function titleInput(modal: HTMLElement): HTMLInputElement {
  return modal.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
}

function setTitle(modal: HTMLElement, value: string): void {
  const input = titleInput(modal);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function expandMore(modal: HTMLElement): HTMLElement {
  const toggle = modal.querySelector<HTMLButtonElement>('[data-tend-more-toggle]')!;
  if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
  return modal.querySelector<HTMLElement>('[data-tend-more]')!;
}

function chooseSelect(modal: HTMLElement, kind: string, optionSelector: string): void {
  modal.querySelector<HTMLButtonElement>(`[data-tend-select-btn="${kind}"]`)!.click();
  const menu = modal.querySelector<HTMLElement>(`[data-tend-select-menu="${kind}"]`)!;
  expect(menu.hidden).toBe(false);
  menu.querySelector<HTMLButtonElement>(optionSelector)!.click();
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('0.8 全局新建任务：入口与快捷键', () => {
  it('顶栏有全局「+ 新建任务」主按钮（带 N 提示），并移除旧就地表单', async () => {
    const { root } = await mount();
    const button = root.querySelector<HTMLElement>('[data-tend-new-task]');
    expect(button).not.toBeNull();
    expect(button!.textContent).toContain('新建任务');
    expect(button!.querySelector('kbd')?.textContent).toBe('N');
    shell!.setView('todo');
    await flush();
    expect(root.querySelector('.tend-todo-input')).toBeNull();
    expect(root.querySelector('.tend-todo-quick')).toBeNull();
    shell!.setView('week');
    await flush();
    expect(root.querySelector('.tend-week-add')).toBeNull();
    expect(root.querySelector('.tend-week-quick')).toBeNull();
  });

  it('N 打开弹框；输入框聚焦时不触发；已有弹框时不重复打开', async () => {
    const { root } = await mount();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    expect(root.querySelector('.tend-modal')).toBeNull();
    input.blur();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', bubbles: true }));
    await flush();
    expect(root.querySelectorAll('.tend-modal')).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    await flush();
    expect(root.querySelectorAll('.tend-modal')).toHaveLength(1);
  });
});

describe('新建任务弹框 v3：布局与交互', () => {
  it('v3 结构：默认收起、更多选项可展开收起、无自然语言输入 / 示例 / chips', async () => {
    const { root } = await mount();
    const modal = await openModal(root);
    const card = modal.querySelector<HTMLElement>('.tend-newtask-card')!;
    expect(card).not.toBeNull();
    expect(card.style.maxWidth).toBe('640px');
    expect(modal.querySelector('.tend-newtask-headico')).not.toBeNull();
    expect(modal.querySelector('.tend-modal-title')?.textContent).toBe('新建任务');
    expect(modal.querySelector('.tend-modal-sub')).toBeNull();

    // 自然语言相关节点全部不存在
    expect(modal.querySelector('[data-tend-natural-input]')).toBeNull();
    expect(modal.querySelector('[data-tend-sample]')).toBeNull();
    expect(modal.querySelector('[data-tend-chips]')).toBeNull();
    expect(modal.querySelector('textarea[data-tend-natural-input]')).toBeNull();

    // 默认收起态
    const toggle = modal.querySelector<HTMLButtonElement>('[data-tend-more-toggle]')!;
    const more = modal.querySelector<HTMLElement>('[data-tend-more]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(more.hidden).toBe(true);
    expect(toggle.textContent).toContain('更多选项');

    // 展开态字段齐全
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(more.hidden).toBe(false);
    expect(toggle.textContent).toContain('收起更多选项');
    expect(modal.querySelector('[data-tend-select-btn="duration"]')).not.toBeNull();
    expect(modal.querySelector('[data-tend-tag-input]')).not.toBeNull();
    expect(modal.querySelectorAll('[data-tend-color]')).toHaveLength(5);
    expect(modal.querySelectorAll('[data-tend-icon]')).toHaveLength(8);
    expect(modal.querySelector<HTMLTextAreaElement>('[data-tend-field="description"]')).not.toBeNull();

    // 填写次级项后收起，折叠条右侧显示轻量摘要
    chooseSelect(modal, 'duration', '[data-tend-duration-option="45"]');
    const tagInput = modal.querySelector<HTMLInputElement>('[data-tend-tag-input]')!;
    tagInput.value = '发布';
    tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(more.hidden).toBe(true);
    expect(modal.querySelector('[data-tend-more-summary]')?.textContent).toContain('45m');
    expect(modal.querySelector('[data-tend-more-summary]')?.textContent).toContain('1 个标签');
  });

  it('打开时自动聚焦标题输入框，Enter 可提交', async () => {
    const { root, repo } = await mount();
    const modal = await openModal(root);
    const input = titleInput(modal);
    expect(document.activeElement).toBe(input);
    expect(input.placeholder).toBe('输入任务标题…');
    setTitle(modal, '回车创建任务');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const created = (await repo.listTasks()).find((task) => task.title === '回车创建任务');
    expect(created).toBeDefined();
    expect(root.querySelector('.tend-modal')).toBeNull();
  });

  it('日期快捷选择：今天 / 明天 / 下周一 / 无日期；手动日期同步', async () => {
    const { root } = await mount();
    const modal = await openModal(root);
    const dateInput = modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!;
    const timeInput = modal.querySelector<HTMLInputElement>('[data-tend-field="time"]')!;
    expect(dateInput.type).toBe('date');
    expect(timeInput.type).toBe('time');
    expect(dateInput.value).toBe('');
    expect(modal.querySelectorAll('[data-tend-date-key]').length).toBe(4);

    modal.querySelector<HTMLButtonElement>('[data-tend-date-key="today"]')!.click();
    expect(dateInput.value).toBe('2026-03-04');
    expect(modal.querySelector('[data-tend-date-key="today"]')!.classList.contains('tend-on')).toBe(true);

    modal.querySelector<HTMLButtonElement>('[data-tend-date-key="tomorrow"]')!.click();
    expect(dateInput.value).toBe('2026-03-05');

    modal.querySelector<HTMLButtonElement>('[data-tend-date-key="nextMonday"]')!.click();
    expect(dateInput.value).toBe('2026-03-09');

    modal.querySelector<HTMLButtonElement>('[data-tend-date-key="none"]')!.click();
    expect(dateInput.value).toBe('');
    expect(modal.querySelector('[data-tend-date-key="none"]')!.classList.contains('tend-on')).toBe(true);

    dateInput.value = '2026-03-10';
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(modal.querySelector('[data-tend-date-key="tomorrow"]')!.classList.contains('tend-on')).toBe(false);
    expect(modal.querySelector('[data-tend-date-key="none"]')!.classList.contains('tend-on')).toBe(false);
  });

  it('象限下拉（带未设置）与项目下拉（含无项目与项目色点）', async () => {
    const { root } = await mount();
    const modal = await openModal(root);

    const quadBtn = modal.querySelector<HTMLButtonElement>('[data-tend-select-btn="quadrant"]')!;
    expect(quadBtn.textContent).toContain('未设置');
    quadBtn.click();
    const quadMenu = modal.querySelector<HTMLElement>('[data-tend-select-menu="quadrant"]')!;
    expect(quadMenu.hidden).toBe(false);
    expect(
      [...quadMenu.querySelectorAll('[data-tend-quadrant-option]')].map((el) =>
        el.getAttribute('data-tend-quadrant-option'),
      ),
    ).toEqual(['', 'Q1', 'Q2', 'Q3', 'Q4']);
    quadMenu.querySelector<HTMLButtonElement>('[data-tend-quadrant-option="Q3"]')!.click();
    expect(quadMenu.hidden).toBe(true);
    expect(quadBtn.textContent).toContain('Q3');
    expect(quadBtn.querySelector('.tend-newtask-dot.q3')).not.toBeNull();

    const projectBtn = modal.querySelector<HTMLButtonElement>('[data-tend-select-btn="project"]')!;
    expect(projectBtn.textContent).toContain('无项目');
    projectBtn.click();
    const projectMenu = modal.querySelector<HTMLElement>('[data-tend-select-menu="project"]')!;
    expect(projectMenu.hidden).toBe(false);
    expect(projectMenu.querySelector('[data-tend-project-option=""]')).not.toBeNull();
    expect(projectMenu.querySelector('[data-tend-project-option="司库产品"]')).not.toBeNull();
    expect(projectMenu.querySelector('[data-tend-project-option="Tend"]')).not.toBeNull();
    projectMenu.querySelector<HTMLButtonElement>('[data-tend-project-option="司库产品"]')!.click();
    expect(projectMenu.hidden).toBe(true);
    expect(projectBtn.textContent).toContain('司库产品');

    // 回到无项目
    projectBtn.click();
    projectMenu.querySelector<HTMLButtonElement>('[data-tend-project-option=""]')!.click();
    expect(projectBtn.textContent).toContain('无项目');
  });

  it('标签：回车新增为小胶囊、可点 × 移除、下拉建议可多选', async () => {
    const { root } = await mount();
    const modal = await openModal(root);
    expandMore(modal);
    const tagInput = modal.querySelector<HTMLInputElement>('[data-tend-tag-input]')!;
    tagInput.value = '发布';
    tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    tagInput.value = '评审';
    tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect([...modal.querySelectorAll('[data-tend-tag-chip]')].map((el) => el.getAttribute('data-tend-tag-chip'))).toEqual([
      '发布',
      '评审',
    ]);
    expect(tagInput.value).toBe('');

    modal.querySelector<HTMLButtonElement>('[data-tend-tag-remove="发布"]')!.click();
    expect(modal.querySelector('[data-tend-tag-chip="发布"]')).toBeNull();
    expect(modal.querySelector('[data-tend-tag-chip="评审"]')).not.toBeNull();

    modal.querySelector<HTMLButtonElement>('[data-tend-tag-menu-btn]')!.click();
    const tagMenu = modal.querySelector<HTMLElement>('[data-tend-tag-menu]')!;
    expect(tagMenu.hidden).toBe(false);
    expect(tagMenu.querySelector('[data-tend-tag-option="发布"]')).not.toBeNull();
    tagMenu.querySelector<HTMLButtonElement>('[data-tend-tag-option="发布"]')!.click();
    expect(modal.querySelector('[data-tend-tag-chip="发布"]')).not.toBeNull();
    tagMenu.querySelector<HTMLButtonElement>('[data-tend-tag-option="评审"]')!.click();
    expect(modal.querySelector('[data-tend-tag-chip="评审"]')).toBeNull();
  });

  it('完整提交写回：估时 / 颜色 / 图标 / 备注 / 时间只进备注，📅⏳⏱ 不含钟点', async () => {
    const { root, repo } = await mount();
    const modal = await openModal(root);
    setTitle(modal, '完成 0.8 发布评审');
    modal.querySelector<HTMLButtonElement>('[data-tend-date-key="tomorrow"]')!.click();
    chooseSelect(modal, 'quadrant', '[data-tend-quadrant-option="Q1"]');
    chooseSelect(modal, 'project', '[data-tend-project-option="司库产品"]');
    expandMore(modal);

    chooseSelect(modal, 'duration', '[data-tend-duration-option="45"]');
    modal.querySelector<HTMLButtonElement>('[data-tend-color="official"]')!.click();
    modal.querySelector<HTMLButtonElement>('[data-tend-icon="flag"]')!.click();

    const tagInput = modal.querySelector<HTMLInputElement>('[data-tend-tag-input]')!;
    for (const tag of ['发布', '评审']) {
      tagInput.value = tag;
      tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    modal.querySelector<HTMLInputElement>('[data-tend-field="time"]')!.value = '14:30';
    modal.querySelector<HTMLInputElement>('[data-tend-field="time"]')!.dispatchEvent(
      new Event('change', { bubbles: true }),
    );
    const note = modal.querySelector<HTMLTextAreaElement>('[data-tend-field="description"]')!;
    note.value = '对齐发布范围';
    note.dispatchEvent(new Event('input', { bubbles: true }));

    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '完成 0.8 发布评审') as Task;
    expect(task).toBeDefined();
    expect(task.scheduledDate).toBe('2026-03-05');
    expect(task.dueDate).toBeUndefined();
    expect(task.estimatedMinutes).toBe(45);
    expect(task.quadrant).toBe('Q1');
    expect(task.projectId).toBe('司库产品');
    expect(task.tags).toEqual(['发布', '评审']);
    expect(task.taskColor).toBe('official');
    expect(task.taskIcon).toBe('flag');
    expect(task.description).toContain('14:30');
    expect(task.description).toContain('对齐发布范围');
    expect(root.ownerDocument.querySelector('.tend-toast')?.textContent ?? '').toContain('已新建任务');

    const line = (await repo.readVaultFile(INBOX))!
      .split('\n')
      .find((item) => item.includes('完成 0.8 发布评审'))!;
    expect(line).toMatch(/⏳ 2026-03-05(?:\s|$)/);
    expect(line).toMatch(/⏱ 45m(?:\s|$)/);
    expect(line).not.toMatch(/(?:📅|⏳)\s*\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}/);
    expect(line).not.toMatch(/⏱\s*\d{1,2}:\d{2}/);
    const parsed = parseTaskLine(line);
    for (const token of parsed.tokens) {
      if (token.kind === 'due' || token.kind === 'scheduled' || token.kind === 'estimate') {
        expect(token.value).not.toContain(':');
      }
    }
    expect(parsed.fields.scheduledDate).toBe('2026-03-05');
    expect(parsed.fields.estimatedMinutes).toBe(45);
  });

  it('标题必填：空标题不创建并给出提示', async () => {
    const { root, repo } = await mount();
    const modal = await openModal(root);
    const before = await repo.listTasks();
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    expect(await repo.listTasks()).toHaveLength(before.length);
    const input = titleInput(modal);
    expect(input.classList.contains('tend-newtask-error')).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(root.ownerDocument.querySelector('.tend-toast')?.textContent ?? '').toContain('先给任务起个标题');
  });

  it('Esc 关闭、Cmd/Ctrl+Enter 提交；顶部按钮仍可再次打开', async () => {
    const { root, repo } = await mount();
    let modal = await openModal(root);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('.tend-modal')).toBeNull();

    modal = await openModal(root);
    setTitle(modal, 'Ctrl 回车任务');
    titleInput(modal).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
    );
    await flush();
    expect((await repo.listTasks()).some((task) => task.title === 'Ctrl 回车任务')).toBe(true);
    expect(root.querySelector('.tend-modal')).toBeNull();

    modal = await openModal(root);
    setTitle(modal, 'Cmd 回车任务');
    titleInput(modal).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
    );
    await flush();
    expect((await repo.listTasks()).some((task) => task.title === 'Cmd 回车任务')).toBe(true);
    expect(root.querySelector('.tend-modal')).toBeNull();
  });
});

describe('新建任务弹框 v3：默认值与 initialText', () => {
  it('initialText 只作为标题初始值，不做自然语言解析', async () => {
    const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n', ...PROJECTS });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const host = createDiv();
    document.body.appendChild(host);
    const handle = openNewTaskModal({
      container: host,
      doc: document,
      repository: repo,
      today: '2026-03-04',
      initialText: '明天 14:30 完成评审 #Tend @司库产品 P1 45m',
    });
    const modal = host.querySelector<HTMLElement>('.tend-modal')!;
    expect(titleInput(modal).value).toBe('明天 14:30 完成评审 #Tend @司库产品 P1 45m');
    expect(modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value).toBe('');
    expect(modal.querySelector<HTMLInputElement>('[data-tend-field="time"]')!.value).toBe('');
    expect(modal.querySelector('[data-tend-natural-input]')).toBeNull();
    handle.close();
    host.remove();
  });

  it('保留 defaultDate / defaultQuadrant / defaultProjectId 行为', async () => {
    const port = new MemoryVaultPort({ [INBOX]: '# 收件箱\n', ...PROJECTS });
    const repo = new MarkdownTendRepository({ port, now: () => NOW });
    await repo.initialize();
    const host = createDiv();
    document.body.appendChild(host);
    const handle = openNewTaskModal({
      container: host,
      doc: document,
      repository: repo,
      today: '2026-03-04',
      defaultDate: '2026-03-06',
      defaultQuadrant: 'Q2',
      defaultProjectId: 'Tend',
    });
    await flush();
    const modal = host.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value).toBe(
      '2026-03-06',
    );
    expect(modal.querySelector('[data-tend-select-text="quadrant"]')?.textContent).toContain('Q2');
    expect(modal.querySelector('[data-tend-select-text="project"]')?.textContent).toBe('Tend');
    setTitle(modal, '默认值任务');
    modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
    await flush();
    const task = (await repo.listTasks()).find((item) => item.title === '默认值任务')!;
    expect(task.scheduledDate).toBe('2026-03-06');
    expect(task.quadrant).toBe('Q2');
    expect(task.projectId).toBe('Tend');
    expect(handle.modal.isOpen).toBe(false);
    host.remove();
  });
});
