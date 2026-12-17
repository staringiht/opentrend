// @vitest-environment jsdom
/**
 * 0.6.8：项目基本信息头卡可编辑显示名。
 *
 * 只改 frontmatter `name`；slug、文件路径、任务行里的 `#项目/<slug>` 不变；
 * 重名（含首尾空白 / 大小写）在写回层拒绝。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { parseQuickTask } from '../src/model/todo';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';
const HOME = 'Tend/项目/晨间工作台.md';
const ARCHIVE = 'Tend/项目/资料归档.md';
const ALPHA = 'Tend/项目/Alpha.md';
const BETA = 'Tend/项目/Beta.md';

const TASKS = `# 收件箱

- [ ] 已有任务 #Q2 #项目/晨间工作台
- [ ] 无关任务 #Q4
`;

const PROJECTS: Record<string, string> = {
  [HOME]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
start: 2026-02-01
goal: 让每天开始工作的前 30 分钟不被打断
created: 2026-01-05T01:30:00.000Z
---

让每天开始工作的前 30 分钟不被打断
`,
  [ARCHIVE]: `---
tend: project
name: 资料归档
tag: 资料归档
status: archived
created: 2025-08-20T06:20:00.000Z
---
`,
  [ALPHA]: `---
tend: project
name: Alpha
tag: Alpha
status: active
---
`,
  [BETA]: `---
tend: project
name: Beta
tag: Beta
status: active
---
`,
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

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

async function flush(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function mountProject(): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS });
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
  shell.root.querySelector<HTMLElement>(`[data-tend-project="${HOME}"]`)?.click();
  await flush();
  shell.root.querySelector<HTMLButtonElement>('[data-tend-tab="info"]')!.click();
  await flush();
  return { shell, repo, port, root: shell.root };
}

function cardNames(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('.tend-pjcard-name')].map(
    (element) => element.textContent ?? '',
  );
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

function modalInput(): HTMLInputElement {
  const modal = document.querySelector<HTMLElement>('.tend-modal')!;
  return modal.querySelector<HTMLInputElement>('[data-tend-project-name-input]')!;
}

function clickName(root: HTMLElement): void {
  root.querySelector<HTMLElement>('.tend-pjinfo-name')!.click();
}

function saveModal(): void {
  document.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!.click();
}

describe('项目基本信息：编辑名称', () => {
  it('头卡名称可点击编辑；保存后列表、详情、项目引用立即用新名称', async () => {
    const { root, repo, port } = await mountProject();
    const beforeInbox = port.peek(INBOX)!;

    clickName(root);
    await flush(2);
    expect(modalInput().value).toBe('晨间工作台');
    modalInput().value = '晨间流程';
    saveModal();
    await flush();

    expect(toastText(root)).toContain('项目已更名为「晨间流程」');
    expect(root.querySelector('.tend-pjinfo-name')?.textContent).toBe('晨间流程');
    expect(cardNames(root)).toContain('晨间流程');
    expect(cardNames(root)).not.toContain('晨间工作台');

    const project = (await repo.listProjects()).find((item) => item.filePath === HOME)!;
    expect(project.name).toBe('晨间流程');
    // 文件路径与 slug（frontmatter tag）都不变
    expect(project.filePath).toBe(HOME);
    expect(project.slug).toBe('晨间工作台');
    expect(port.exists(HOME)).toBe(true);
    const content = port.peek(HOME)!;
    expect(content).toContain('name: 晨间流程');
    expect(content).toContain('tag: 晨间工作台');
    // 任务行与无关行一个字都没动
    expect(port.peek(INBOX)).toBe(beforeInbox);

    // 旧 slug 引用仍指向该项目；新名称快捷添加也能挂上同一个 slug
    const projects = await repo.listProjects();
    const oldSlug = parseQuickTask('#项目/晨间工作台 新任务', { projects });
    expect(oldSlug.ok && oldSlug.task.projectId).toBe('晨间工作台');
    const newName = parseQuickTask('#晨间流程 新任务', {
      projects,
      today: '2026-03-04',
    });
    expect(newName.ok && newName.task.projectId).toBe('晨间工作台');
  });

  it('空名称不保存，提示「请填写项目名称」，保留原名称', async () => {
    const { root, repo, port } = await mountProject();
    const before = port.peek(HOME)!;
    clickName(root);
    await flush(2);
    modalInput().value = '   ';
    saveModal();
    await flush();

    expect(toastText(root)).toContain('请填写项目名称');
    expect(document.querySelector('.tend-modal')).not.toBeNull();
    expect((await repo.listProjects()).find((item) => item.filePath === HOME)!.name).toBe(
      '晨间工作台',
    );
    expect(port.peek(HOME)).toBe(before);
  });

  it('改成已有项目名（含首尾空白）在写回层拒绝，原名称不变', async () => {
    const { repo, port } = await mountProject();
    const before = port.peek(HOME)!;
    await expect(repo.updateProject(HOME, { name: '资料归档' })).rejects.toThrow(
      '已有同名项目「资料归档」',
    );
    await expect(repo.updateProject(HOME, { name: '  资料归档  ' })).rejects.toThrow(
      '已有同名项目「资料归档」',
    );
    // patchProject 走同一核验
    await expect(repo.patchProject(HOME, { name: '资料归档' })).rejects.toThrow(
      '已有同名项目',
    );
    expect(port.peek(HOME)).toBe(before);
    expect((await repo.listProjects()).find((item) => item.filePath === HOME)!.name).toBe(
      '晨间工作台',
    );
  });

  it('英文名大小写不同视为同名；改自己的当前名称不算冲突', async () => {
    const { repo } = await mountProject();
    await expect(repo.updateProject(BETA, { name: 'alpha' })).rejects.toThrow(
      '已有同名项目「Alpha」',
    );
    // 自己大小写调整（没有别的项目占用）可以保存
    const updated = await repo.updateProject(ALPHA, { name: 'ALPHA' });
    expect(updated.name).toBe('ALPHA');
    expect(updated.slug).toBe('Alpha');
  });

  it('界面提示重名原因，保留原名称与项目文件', async () => {
    const { root, repo, port } = await mountProject();
    clickName(root);
    await flush(2);
    modalInput().value = '资料归档';
    saveModal();
    await flush();

    expect(toastText(root)).toContain('已有同名项目「资料归档」');
    expect(document.querySelector('.tend-modal')).not.toBeNull();
    expect((await repo.listProjects()).find((item) => item.filePath === HOME)!.name).toBe(
      '晨间工作台',
    );
    expect(port.peek(HOME)).toContain('name: 晨间工作台');
  });
});
