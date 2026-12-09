// @vitest-environment jsdom
/**
 * 收件箱安排面板（M6-1 补计划日 + M6-2 移出）的界面契约：
 * 勾选 + 补计划日 → 移出收件箱，未勾选的一律留在原处。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import type { TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { openInboxPlanner } from '../src/ui/inboxPlanner';
import { openModal as openModalSync } from '../src/ui/modal';
import { selectInboxTasks } from '../src/model/attention';

const TODAY = '2026-03-04';
const NOW = new Date(2026, 2, 4, 9, 0, 0);
const INBOX = 'Tend/收件箱.md';
const PROJECT = 'Tend/项目/晨间工作台.md';

const PROJECTS: Record<string, string> = {
  [PROJECT]: `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---
晨间工作台
`,
};

const TASKS = `# 收件箱

- [ ] 逾期一项 #Q1 #项目/晨间工作台 📅 2026-03-01 ⏱ 45m
- [ ] 今天到期 #Q2 📅 ${TODAY} ⏱ 30m
- [ ] 收件箱裸任务 #Q4
- [ ] 未来任务 #Q3 📅 2026-04-09
`;

function createHost(): TendPluginHost {
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings: { ...createDefaultSettings() },
    repository: null as never,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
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

async function setup(files: Record<string, string> = {}): Promise<{
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  host: TendPluginHost;
}> {
  const port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();
  const host = createHost();
  (host as { repository: unknown }).repository = repo;
  return { repo, port, host };
}

async function flush(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('收件箱安排：补计划日 + 移出', () => {
  it('勾选有项目的一条 → 进项目笔记，未勾选的留在收件箱', async () => {
    const { repo, port } = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];

    const handle = openInboxPlanner(
      { tasks, projects: await repo.listProjects(), rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const rows = [...container.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    expect(rows).toHaveLength(4);
    // 勾第一条（带项目 + 逾期）
    rows[0]!.querySelector<HTMLElement>('.tend-inbox-plan-check')!.click();
    await flush(1);
    expect(container.querySelector('.tend-inbox-plan-hint')?.textContent).toContain(PROJECT);

    const save = [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')].find(
      (button) => button.textContent === '保存安排',
    );
    save!.click();
    await flush(8);

    expect(port.peek(INBOX)).toContain('- [ ] 今天到期');
    expect(port.peek(INBOX)).toContain('- [ ] 收件箱裸任务');
    expect(port.peek(INBOX)).not.toContain('逾期一项');
    expect(port.peek(PROJECT)).toContain('- [ ] 逾期一项');
    // 没有计划日、但有截止日：日期框预填截止日，保存时把它写成计划日。
    expect(port.peek(PROJECT)).toContain('⏳ 2026-03-01');
    expect(toasts).toEqual(['移出收件箱 1 项（计划日 2026-03-01）']);
    expect(handle.isOpen).toBe(false);
  });

  it('没有项目的一条 → 进每日任务文件，且计划日按输入写入', async () => {
    const { repo, port } = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];
    openInboxPlanner(
      { tasks, projects: await repo.listProjects(), rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const rows = [...container.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    const bare = rows.find((row) => row.textContent?.includes('收件箱裸任务'))!;
    const input = bare.querySelector<HTMLInputElement>('input')!;
    input.value = '2026-05-09';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush(1);

    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(8);

    expect(port.peek('Tend/任务/2026-05-09.md')).toContain('收件箱裸任务');
    expect(port.peek('Tend/任务/2026-05-09.md')).toContain('⏳ 2026-05-09');
    expect(port.peek(INBOX)).not.toContain('收件箱裸任务');
    expect(toasts).toEqual(['移出收件箱 1 项（计划日 2026-05-09）']);
  });

  it('官方复现：toast 用本次填写的计划日，不是打开面板时的今天', async () => {
    const today = '2026-12-02';
    const { repo, port } = await setup({ [INBOX]: '- [ ] 临时-M6-收件箱-待安排移出\n' });
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];

    openInboxPlanner(
      { tasks, projects: [], rootFolder: 'Tend', today },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const row = container.querySelector<HTMLElement>('[data-tend-inbox-task]')!;
    const input = row.querySelector<HTMLInputElement>('input')!;
    // 无计划日 / 截止日，日期框预填 today；改成 2026-12-05 后保存。
    expect(input.value).toBe(today);
    input.value = '2026-12-05';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush(1);

    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(8);

    expect(port.peek('Tend/任务/2026-12-05.md')).toContain('临时-M6-收件箱-待安排移出');
    expect(port.peek('Tend/任务/2026-12-05.md')).toContain('⏳ 2026-12-05');
    expect(toasts).toEqual(['移出收件箱 1 项（计划日 2026-12-05）']);
    expect(toasts[0]).not.toContain('计划日 2026-12-02');
  });

  it('一次保存多个不同计划日：toast 按升序顿号并列，不拿今天凑单一日期', async () => {
    const today = '2026-12-02';
    const { repo, port } = await setup({
      [INBOX]: '- [ ] 待安排甲\n- [ ] 待安排乙\n',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];

    openInboxPlanner(
      { tasks, projects: [], rootFolder: 'Tend', today },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const rows = [...container.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    const setDate = (title: string, date: string): void => {
      const row = rows.find((item) => item.textContent?.includes(title))!;
      const input = row.querySelector<HTMLInputElement>('input')!;
      input.value = date;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setDate('待安排甲', '2026-12-05');
    setDate('待安排乙', '2026-12-08');
    await flush(1);

    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(8);

    expect(port.peek('Tend/任务/2026-12-05.md')).toContain('待安排甲');
    expect(port.peek('Tend/任务/2026-12-08.md')).toContain('待安排乙');
    expect(toasts).toEqual(['移出收件箱 2 项（计划日 2026-12-05、2026-12-08）']);
    expect(toasts[0]).not.toContain('计划日 2026-12-02');
  });

  it('没有任何实际改动时：保持「这几项的安排没有变化」，不硬接计划日', async () => {
    const today = '2026-12-02';
    const { repo, port } = await setup({ [INBOX]: '- [ ] 已安排 #Q4 ⏳ 2026-12-02\n' });
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];
    const writes = port.writeCount;
    // 没有 moveTask：同一天的同一条任务既不用移出，也没有日期变化。
    const repository = {
      updateTask: repo.updateTask.bind(repo),
      getInboxPath: repo.getInboxPath.bind(repo),
    };

    openInboxPlanner(
      { tasks, projects: [], rootFolder: 'Tend', today },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository,
      },
    );
    await flush(3);

    container.querySelector<HTMLElement>('.tend-inbox-plan-check')!.click();
    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(4);

    expect(port.writeCount).toBe(writes);
    expect(port.peek(INBOX)).toContain('已安排');
    expect(toasts).toEqual(['这几项的安排没有变化']);
  });

  it('自定义每日任务目录：面板保存写到设置目录，而不是默认 Tend/任务', async () => {
    const { repo, port } = await setup({ [INBOX]: '- [ ] 自定义目录条目 #Q4\n' });
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const toasts: string[] = [];

    openInboxPlanner(
      {
        tasks,
        projects: [],
        rootFolder: 'Tend',
        dailyTaskFolder: '日记/任务',
        today: TODAY,
      },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const row = container.querySelector<HTMLElement>('[data-tend-inbox-task]')!;
    const input = row.querySelector<HTMLInputElement>('input')!;
    input.value = '2026-05-09';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush(1);
    // 提示里显示真实目标路径，不是写死的「任务」。
    expect(container.querySelector('.tend-inbox-plan-hint')?.textContent).toContain(
      '日记/任务/2026-05-09.md',
    );

    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(8);

    expect(port.peek('日记/任务/2026-05-09.md')).toContain('自定义目录条目');
    expect(port.peek('Tend/任务/2026-05-09.md')).toBeUndefined();
    expect(port.peek(INBOX)).not.toContain('自定义目录条目');
    expect(toasts).toEqual(['移出收件箱 1 项（计划日 2026-05-09）']);
  });

  it('日期框预填优先级：计划日 → 截止日 → 今天；打开不写回，保存才写计划日', async () => {
    const customInbox = `# 收件箱

- [ ] 只有截止 📅 2026-04-09
- [ ] 既有计划又有截止 ⏳ 2026-04-05 📅 2026-04-20
- [ ] 收件箱裸任务
`;
    const { repo, port } = await setup({ [INBOX]: customInbox });
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = (await repo.listTasks()).filter((task) => task.status !== 'done');
    const writesBeforeOpen = port.writeCount;
    const toasts: string[] = [];

    openInboxPlanner(
      { tasks, projects: await repo.listProjects(), rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);

    const rows = [...container.querySelectorAll<HTMLElement>('[data-tend-inbox-task]')];
    const valueOf = (title: string): string => {
      const row = rows.find((item) => item.textContent?.includes(title))!;
      return row.querySelector<HTMLInputElement>('input')!.value;
    };
    expect(valueOf('只有截止')).toBe('2026-04-09');
    expect(valueOf('既有计划又有截止')).toBe('2026-04-05');
    expect(valueOf('收件箱裸任务')).toBe(TODAY);
    // 打开面板本身不写盘
    expect(port.writeCount).toBe(writesBeforeOpen);

    // 不修改预填的截止日，直接勾选并保存：显式写成计划日
    const onlyDue = rows.find((item) => item.textContent?.includes('只有截止'))!;
    onlyDue.querySelector<HTMLElement>('.tend-inbox-plan-check')!.click();
    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(8);

    expect(port.writeCount).toBeGreaterThan(writesBeforeOpen);
    expect(port.peek('Tend/任务/2026-04-09.md')).toContain('只有截止');
    expect(port.peek('Tend/任务/2026-04-09.md')).toContain('⏳ 2026-04-09');
    expect(port.peek(INBOX)).not.toContain('只有截止');
    expect(port.peek(INBOX)).toContain('既有计划又有截止');
    expect(toasts).toEqual(['移出收件箱 1 项（计划日 2026-04-09）']);
  });

  it('一条都不勾就保存：给出提示且不写盘', async () => {
    const { repo, port } = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);
    const tasks = await repo.listTasks();
    const writes = port.writeCount;
    const toasts: string[] = [];
    openInboxPlanner(
      { tasks, projects: [], rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);
    [...container.querySelectorAll<HTMLElement>('.tend-modal-btn')]
      .find((button) => button.textContent === '保存安排')!
      .click();
    await flush(4);

    expect(container.querySelector('.tend-inbox-plan-error')?.textContent).toContain('先勾选');
    expect(port.writeCount).toBe(writes);
    expect(toasts).toEqual([]);
  });

  it('面板条目来自仓储当前扫描结果，与磁盘收件箱未完成行一致', async () => {
    const { repo, port } = await setup();
    container = document.createElement('div');
    document.body.appendChild(container);

    // 与横幅 / 待办 / 日待办共用 selectInboxTasks + repo.listTasks，不另造一套扫描。
    const before = selectInboxTasks(await repo.listTasks(), repo.getInboxPath());
    expect(before).toHaveLength(4);
    expect(port.peek(INBOX)?.match(/^- \[ \]/gm)).toHaveLength(4);

    const toasts: string[] = [];
    openInboxPlanner(
      { tasks: before, projects: await repo.listProjects(), rootFolder: 'Tend', today: TODAY },
      {
        doc: document,
        openModal: (options) => openModalSync({ ...options, container: container!, doc: document }),
        toast: (message) => toasts.push(message),
        repository: repo,
      },
    );
    await flush(3);
    expect(container.querySelectorAll('[data-tend-inbox-task]')).toHaveLength(4);
    expect(container.textContent).not.toContain('收件箱已经清空');

    // 磁盘新增一行、索引跟上之后，同一次扫描立即包含它，不会停在旧快照。
    port.externalEdit(INBOX, `${TASKS}- [ ] 磁盘后来新增的任务\n`);
    await flush(6);
    const after = selectInboxTasks(await repo.listTasks(), repo.getInboxPath());
    expect(after).toHaveLength(5);
    expect(after.some((task) => task.title === '磁盘后来新增的任务')).toBe(true);
    expect(toasts).toEqual([]);
  });
});
