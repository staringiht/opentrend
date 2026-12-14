// @vitest-environment jsdom
/**
 * 0.6.13：编辑任务与安排收件箱的英文日期入口。
 *
 * 计划日框写 ⏳、截止框写 📅；收件箱仍只补计划日，due / deadline 要提示
 * 且不写 📅、不改原值。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { openTaskEditor } from '../src/ui/taskEditor';
import { openInboxPlanner } from '../src/ui/inboxPlanner';
import { openModal as openModalSync } from '../src/ui/modal';

const TODAY = '2026-03-04';
const NOW = new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const PROJECT_PATH = 'Tend/项目/晨间工作台.md';

const PROJECTS: Record<string, string> = {
  [PROJECT_PATH]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---
晨间工作台
`,
};

const TASKS = `# 收件箱

- [ ] 英文两个日期 #Q2
- [ ] 英文计划日 #Q2
- [ ] 收件箱英文计划 #Q4
- [ ] 收件箱英文截止 #Q4
- [ ] 无法识别英文日期 #Q2
`;

let container: HTMLElement | null = null;

afterEach(() => {
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

async function setup(): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  toasts: string[];
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  container = createDiv();
  document.body.appendChild(container);
  return { repo, port, toasts: [] };
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function openEditor(repo: MarkdownTendRepository, toasts: string[], title: string) {
  const task = (await repo.listTasks()).find((item) => item.title === title)!;
  openTaskEditor(task, await repo.listProjects(), {
    doc: document,
    openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
    toast: (message) => toasts.push(message),
    repository: repo,
    today: TODAY,
  });
  await flush(2);
  return document.querySelector<HTMLElement>('.tend-modal')!;
}

function primary(modal: HTMLElement): HTMLButtonElement {
  return modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!;
}

function lineWith(port: MemoryVaultPort, prefix: string): string {
  return port.peek(INBOX)!.split('\n').find((line) => line.includes(prefix))!;
}

describe('编辑任务：英文日期框', () => {
  it('计划日框 next Monday、截止框 the day after tomorrow 各写各的', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '英文两个日期');

    modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value =
      'next Monday';
    modal.querySelector<HTMLInputElement>('[data-tend-field="dueDate"]')!.value =
      'the day after tomorrow';
    primary(modal).click();
    await flush();

    const line = lineWith(port, '英文两个日期');
    expect(line).toContain('⏳ 2026-03-09');
    expect(line).toContain('📅 2026-03-06');
  });

  it('计划日框 in 3 days 写 ⏳', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '英文计划日');
    modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value = 'in 3 days';
    primary(modal).click();
    await flush();
    expect(lineWith(port, '英文计划日')).toContain('⏳ 2026-03-07');
  });

  it('计划日框写 due tomorrow 被拒绝，原值不动并提示去截止框', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '无法识别英文日期');
    const before = lineWith(port, '无法识别英文日期');
    modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value =
      'due tomorrow';
    primary(modal).click();
    await flush();

    const error = modal.querySelector<HTMLElement>('[data-tend-error="scheduledDate"]')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('截止日期');
    expect(modal.isConnected).toBe(true);
    expect(lineWith(port, '无法识别英文日期')).toBe(before);
  });

  it('next next Monday 不改原值并显示具体提示', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '无法识别英文日期');
    const before = lineWith(port, '无法识别英文日期');
    modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value =
      'next next Monday';
    primary(modal).click();
    await flush();

    const error = modal.querySelector<HTMLElement>('[data-tend-error="scheduledDate"]')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('next Monday');
    expect(lineWith(port, '无法识别英文日期')).toBe(before);
  });
});

describe('安排收件箱：只补计划日', () => {
  async function openPlanner(repo: MarkdownTendRepository, toasts: string[]) {
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const handle = openInboxPlanner(
      { tasks, projects: await repo.listProjects(), rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(2);
    return { handle, root: container! };
  }

  function rowByTitle(root: HTMLElement, title: string): HTMLElement {
    return [...root.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')].find((row) =>
      row.textContent?.includes(title),
    )!;
  }

  function save(root: HTMLElement): void {
    [...root.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
  }

  it('输入 tomorrow 只补 ⏳，不写 📅', async () => {
    const { repo, port, toasts } = await setup();
    const { root } = await openPlanner(repo, toasts);
    const row = rowByTitle(root, '收件箱英文计划');
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = 'tomorrow';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    save(root);
    await flush();

    const target = port.peek('Tend/任务/2026-03-05.md')!;
    expect(target).toContain('收件箱英文计划');
    expect(target).toContain('⏳ 2026-03-05');
    expect(target).not.toContain('📅');
  });

  it('输入 due tomorrow 不写 📅，提示只补计划日且不写回', async () => {
    const { repo, port, toasts } = await setup();
    const { root } = await openPlanner(repo, toasts);
    const before = port.peek(INBOX);
    const row = rowByTitle(root, '收件箱英文截止');
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = 'due tomorrow';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    save(root);
    await flush();

    const error = root.querySelector<HTMLElement>('.tend-inbox-plan-error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('安排收件箱只补计划日');
    expect(port.peek(INBOX)).toBe(before);
    expect(port.peek('Tend/任务/2026-03-05.md')).toBeUndefined();
  });

  it('输入 deadline next Monday 同样提示，不写 📅', async () => {
    const { repo, port, toasts } = await setup();
    const { root } = await openPlanner(repo, toasts);
    const before = port.peek(INBOX);
    const row = rowByTitle(root, '收件箱英文截止');
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = 'deadline next Monday';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    save(root);
    await flush();

    const error = root.querySelector<HTMLElement>('.tend-inbox-plan-error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('安排收件箱只补计划日');
    expect(port.peek(INBOX)).toBe(before);
    expect(port.peek('Tend/任务/2026-03-09.md')).toBeUndefined();
  });
});
