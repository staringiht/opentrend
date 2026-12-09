// @vitest-environment jsdom
/**
 * 0.6.8：编辑任务与安排收件箱共用自然语言日期。
 *
 * 编辑任务两个框各司其职（⏳ / 📅），收件箱只补计划日并拒绝「截止」；
 * 月历点选与 YYYY-MM-DD 仍然可用。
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

- [ ] 补计划日 #Q2
- [ ] 补截止日 #Q2
- [ ] 两个日期一起改 #Q2
- [ ] 月历点选 #Q2
- [ ] 无法识别时保留原值 #Q2
- [ ] 收件箱裸任务 #Q4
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
  container = document.createElement('div');
  document.body.appendChild(container);
  return { repo, port, toasts: [] };
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function openEditor(repo: MarkdownTendRepository, toasts: string[], title: string) {
  const task = (await repo.listTasks()).find((item) => item.title === title)!;
  openTaskEditor(
    task,
    await repo.listProjects(),
    {
      doc: document,
      openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
      toast: (message) => toasts.push(message),
      repository: repo,
      today: TODAY,
    },
  );
  await flush(2);
  return document.querySelector<HTMLElement>('.tend-modal')!;
}

function primary(modal: HTMLElement): HTMLButtonElement {
  return modal.querySelector<HTMLButtonElement>('.tend-modal-btn-primary')!;
}

function lineWith(port: MemoryVaultPort, prefix: string): string {
  return port.peek(INBOX)!.split('\n').find((line) => line.includes(prefix))!;
}

describe('编辑任务：两个日期框各司其职', () => {
  it('计划日框「下周一」写 ⏳，截止框「后天」写 📅', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '两个日期一起改');

    const scheduled = modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!;
    const due = modal.querySelector<HTMLInputElement>('[data-tend-field="dueDate"]')!;
    scheduled.value = '下周一';
    due.value = '后天';
    primary(modal).click();
    await flush();

    const line = lineWith(port, '两个日期一起改');
    expect(line).toContain('⏳ 2026-03-09');
    expect(line).toContain('📅 2026-03-06');
  });

  it('YYYY-MM-DD 仍然合法', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '补计划日');
    modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!.value = '2026-04-09';
    primary(modal).click();
    await flush();
    expect(lineWith(port, '补计划日')).toContain('⏳ 2026-04-09');
  });

  it('月历点选仍然可用', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '月历点选');
    const field = modal.querySelector<HTMLElement>('[data-tend-field="scheduledDate"]')!;
    const picker = field.closest('.tend-datepicker') as HTMLElement;
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-20"]')!.click();
    primary(modal).click();
    await flush();
    expect(lineWith(port, '月历点选')).toContain('⏳ 2026-03-20');
  });

  it('计划日框写「截止明天」被拒绝，原值不动并提示去截止框', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '无法识别时保留原值');
    const before = lineWith(port, '无法识别时保留原值');
    const scheduled = modal.querySelector<HTMLInputElement>('[data-tend-field="scheduledDate"]')!;
    scheduled.value = '截止明天';
    primary(modal).click();
    await flush();

    const error = modal.querySelector<HTMLElement>('[data-tend-error="scheduledDate"]')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('截止日期');
    expect(modal.isConnected).toBe(true);
    expect(lineWith(port, '无法识别时保留原值')).toBe(before);
  });

  it('无法识别的日期不改原值并显示具体提示', async () => {
    const { repo, port, toasts } = await setup();
    const modal = await openEditor(repo, toasts, '补截止日');
    const before = lineWith(port, '补截止日');
    const due = modal.querySelector<HTMLInputElement>('[data-tend-field="dueDate"]')!;
    due.value = '下下周一';
    primary(modal).click();
    await flush();

    const error = modal.querySelector<HTMLElement>('[data-tend-error="dueDate"]')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('下周一');
    expect(lineWith(port, '补截止日')).toBe(before);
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

  it('输入「明天」只补 ⏳，不写 📅', async () => {
    const { repo, port, toasts } = await setup();
    const { root } = await openPlanner(repo, toasts);
    const row = rowByTitle(root, '收件箱裸任务');
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = '明天';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    save(root);
    await flush();

    const target = port.peek('Tend/任务/2026-03-05.md')!;
    expect(target).toContain('收件箱裸任务');
    expect(target).toContain('⏳ 2026-03-05');
    expect(target).not.toContain('📅');
  });

  it('输入「截止明天」不写 📅，提示只补计划日且不写回', async () => {
    const { repo, port, toasts } = await setup();
    const { root } = await openPlanner(repo, toasts);
    const before = port.peek(INBOX);
    const row = rowByTitle(root, '收件箱裸任务');
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = '截止明天';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    save(root);
    await flush();

    const error = root.querySelector<HTMLElement>('.tend-inbox-plan-error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('安排收件箱只补计划日');
    expect(port.peek(INBOX)).toBe(before);
    expect(port.peek('Tend/任务/2026-03-05.md')).toBeUndefined();
  });
});
