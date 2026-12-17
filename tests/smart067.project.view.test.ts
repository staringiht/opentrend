// @vitest-environment jsdom
/**
 * 项目定期回顾界面：第五筛选、项目卡「已回顾」、基本信息区块写回。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const DUE = 'Tend/项目/到期回顾.md';
const FUTURE = 'Tend/项目/未来回顾.md';
const ARCHIVED = 'Tend/项目/已归档.md';
const CLOSED = 'Tend/项目/已关闭.md';
const NONE = 'Tend/项目/无回顾.md';

const FILES: Record<string, string> = {
  'Tend/收件箱.md': '- [ ] 不应该被回顾改动的任务 #项目/到期回顾\n',
  [DUE]: `---
tend: project
name: 到期回顾
tag: 到期回顾
status: active
reviewEvery: 1
reviewUnit: week
nextReview: 2026-03-01
---
`,
  [FUTURE]: `---
tend: project
name: 未来回顾
tag: 未来回顾
status: active
nextReview: 2026-03-01
---
`,
  [ARCHIVED]: `---
tend: project
name: 已归档
tag: 已归档
status: archived
reviewEvery: 1
reviewUnit: day
nextReview: 2026-01-01
---
`,
  [CLOSED]: `---
tend: project
name: 已关闭
tag: 已关闭
status: closed
reviewEvery: 1
reviewUnit: day
nextReview: 2026-01-01
---
`,
  [NONE]: `---
tend: project
name: 无回顾
tag: 无回顾
status: active
---
`,
};

function createHost(): TendPluginHost & { settings: ReturnType<typeof createDefaultSettings> } {
  const listeners = new Set<(next: ReturnType<typeof createDefaultSettings>) => void>();
  const host = {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' },
    repository: null as never,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe(listener: (next: ReturnType<typeof createDefaultSettings>) => void) {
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

async function flush(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function mount(): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
  const port = new MemoryVaultPort(FILES);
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
    attention: false,
  });
  await flush();
  return { root: shell.root, repo, port };
}

function selectProject(root: HTMLElement, name: string): void {
  const card = [...root.querySelectorAll<HTMLElement>('[data-tend-project]')].find(
    (node) => node.querySelector('.tend-pjcard-name')?.textContent === name,
  );
  card!.click();
}

function reviewFilter(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-tend-filter="review"]')!;
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

describe('项目回顾：该回顾筛选', () => {
  it('第五个筛选实时计数，只含进行中且日期已到的项目', async () => {
    const { root } = await mount();
    const filters = [...root.querySelectorAll<HTMLElement>('.tend-pjfilter')].map((node) =>
      node.querySelector('.tend-pjfilter-label')?.textContent,
    );
    expect(filters).toEqual(['总数', '进行中', '已归档', '已关闭', '该回顾']);
    expect(reviewFilter(root).querySelector('.tend-pjfilter-count')?.textContent).toBe('1');

    reviewFilter(root).click();
    await flush();
    expect([...root.querySelectorAll('[data-tend-project]')].map((node) => node.getAttribute('data-tend-project'))).toEqual([
      DUE,
    ]);
  });

  it('该回顾为空时使用指定中文空态', async () => {
    const { root } = await mount();
    selectProject(root, '到期回顾');
    // 先把唯一的到期项目推到未来
    reviewFilter(root).click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-project-reviewed]')!.click();
    await flush();
    expect(root.querySelector('.tend-pjlist-empty')?.textContent).toBe('目前没有需要回顾的项目');
  });

  it('项目卡勾选已回顾：从今天 + 间隔推算，状态与任务行不变', async () => {
    const { root, repo, port } = await mount();
    const beforeTasks = port.peek('Tend/收件箱.md');
    reviewFilter(root).click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-project-reviewed]')!.click();
    await flush();

    const project = await repo.getProject(DUE);
    expect(project?.nextReview).toBe('2026-03-11');
    expect(project?.status).toBe('active');
    expect(port.peek('Tend/收件箱.md')).toBe(beforeTasks);
    expect(toastText(root)).toContain('下次回顾日：2026-03-11');
    expect(reviewFilter(root).querySelector('.tend-pjfilter-count')?.textContent).toBe('0');
  });

  it('只有日期没有间隔时先提示补间隔，不推算日期', async () => {
    const { root, repo } = await mount();
    selectProject(root, '未来回顾');
    root.querySelector<HTMLElement>('[data-tend-tab="info"]')!.click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-review-done]')!.click();
    await flush();
    const project = await repo.getProject(FUTURE);
    expect(project?.nextReview).toBe('2026-03-01');
    expect(toastText(root)).toContain('请先设置回顾间隔');
  });
});

describe('项目回顾：基本信息区块', () => {
  it('能从「不回顾」设置间隔，默认下次回顾日为今天 + 间隔', async () => {
    const { root, repo } = await mount();
    selectProject(root, '无回顾');
    root.querySelector<HTMLElement>('[data-tend-tab="info"]')!.click();
    await flush();
    const panel = root.querySelector<HTMLElement>('.tend-pjreview')!;
    expect(panel.textContent).toContain('定期回顾');
    expect(panel.querySelector('.tend-pjopt')?.textContent).toBe('可选');
    const select = panel.querySelector<HTMLSelectElement>('[data-tend-review-interval]')!;
    expect(select.value).toBe('none');
    select.value = 'month';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const project = await repo.getProject(NONE);
    expect(project?.reviewEvery).toBe(1);
    expect(project?.reviewUnit).toBe('month');
    expect(project?.nextReview).toBe('2026-04-04');
    expect(toastText(root)).toContain('定期回顾已设置');
  });

  it('关闭回顾会删除三个字段，其它 frontmatter 保留', async () => {
    const { root, repo, port } = await mount();
    selectProject(root, '到期回顾');
    root.querySelector<HTMLElement>('[data-tend-tab="info"]')!.click();
    await flush();
    const select = root.querySelector<HTMLSelectElement>('[data-tend-review-interval]')!;
    select.value = 'none';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const project = await repo.getProject(DUE);
    expect(project?.reviewEvery).toBeUndefined();
    expect(project?.reviewUnit).toBeUndefined();
    expect(project?.nextReview).toBeUndefined();
    const content = port.peek(DUE)!;
    expect(content).toContain('name: 到期回顾');
    expect(content).not.toContain('reviewEvery');
    expect(content).not.toContain('reviewUnit');
    expect(content).not.toContain('nextReview');
    expect(toastText(root)).toContain('已关闭定期回顾');
  });

  it('月历面板可清空下次回顾日，但保留间隔', async () => {
    const { root, repo } = await mount();
    selectProject(root, '到期回顾');
    root.querySelector<HTMLElement>('[data-tend-tab="info"]')!.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('.tend-pjreview input[data-tend-date="nextReview"]')!;
    input.value = '';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    const project = await repo.getProject(DUE);
    expect(project?.nextReview).toBeUndefined();
    expect(project?.reviewEvery).toBe(1);
    expect(project?.reviewUnit).toBe('week');
    expect(toastText(root)).toContain('已清除下次回顾日');
  });

  it('基本信息里的已回顾同样从今天起算', async () => {
    const { root, repo } = await mount();
    selectProject(root, '到期回顾');
    root.querySelector<HTMLElement>('[data-tend-tab="info"]')!.click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-tend-review-done]')!.click();
    await flush();
    const project = await repo.getProject(DUE);
    expect(project?.nextReview).toBe('2026-03-11');
    expect(toastText(root)).toContain('已回顾，下次回顾日：2026-03-11');
  });
});
