// @vitest-environment jsdom
/**
 * 四象限视图交互测试：内存 vault + 真 Repository + 真壳。
 *
 * 覆盖：
 * - 2×2 宫格渲染、计数、空态、估时 / 项目 pill；
 * - 快速输入：Enter 与按钮都能提交，`/qN`、`/NNm`、`#项目` 真正写回任务行；
 * - 项目找不到时 toast 提示且不创建；
 * - 象限内添加把默认象限设为该宫格；
 * - 勾选只替换状态字符，并刷新计数与顶栏统计胶囊；
 * - 跨象限拖拽写回 `#Q` token；
 * - 写回冲突时 toast 且不静默覆盖；
 * - 待办清单任务行删除：二次确认、取消不写盘、确认只去掉该行。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';

const NOW = new Date(2026, 2, 4, 9, 30, 0);
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [ ] 修复导出边界 #Q1 #项目/晨间工作台 ⏱ 90m
- [ ] 回复合作方邮件 #Q1 ⏱ 15m
- [x] 提交月度报表 #Q1 ✅ 2026-03-02
- [ ] 重写说明页 #Q2 #项目/晨间工作台
- [ ] 梳理下季度目标 #Q2 ⏱ 45m
- [ ] 预约设备检修 #Q3
- [ ] 整理书架 #Q4
- [ ] 未分类任务
`;

const PROJECTS: Record<string, string> = {
  'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
color: "#C2410C"
status: active
---
晨间工作台
`,
  'Tend/项目/年度回顾.md': `---
tend: project
name: 年度回顾
tag: 年度回顾
color: "#65743A"
status: active
---
年度回顾
`,
};

function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
} {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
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
    async setNickname(nickname: string) {
      host.settings = { ...host.settings, nickname };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setMotto(motto: string) {
      host.settings = { ...host.settings, motto };
      listeners.forEach((listener) => listener(host.settings));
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

async function mountTodo(
  files: Record<string, string> = {},
): Promise<{
  shell: TendShell;
  repo: MarkdownTendRepository;
  port: MemoryVaultPort;
  root: HTMLElement;
  host: TendPluginHost;
}> {
  port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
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
    initialView: 'todo',
  });
  await flush();
  return { shell, repo, port, root: shell.root, host };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function submitWithEnter(root: HTMLElement, value: string): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
  setInput(input, value);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
}

function qbox(root: HTMLElement, quadrant: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-tend-quadrant="${quadrant}"].tend-todo-q`)!;
}

function tasksIn(root: HTMLElement, quadrant: string): HTMLElement[] {
  return [...qbox(root, quadrant).querySelectorAll<HTMLElement>('.tend-todo-task')];
}

function unassignedBox(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('[data-tend-unassigned]')!;
}

function unassignedTasks(root: HTMLElement): HTMLElement[] {
  return [...unassignedBox(root).querySelectorAll<HTMLElement>('.tend-todo-task')];
}

function toastText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>('.tend-toast')?.textContent ?? '';
}

/** jsdom 没有 elementFromPoint：按需装一个可还原的桩。 */
function stubElementFromPoint(hit: Element | null): { restore(): void } {
  const doc = document as Document & {
    elementFromPoint?: (x: number, y: number) => Element | null;
  };
  const original = doc.elementFromPoint?.bind(doc);
  doc.elementFromPoint = () => hit;
  return {
    restore(): void {
      if (original) doc.elementFromPoint = original;
      else (doc as { elementFromPoint?: unknown }).elementFromPoint = undefined;
    },
  };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('四象限渲染（F-27–F-31）', () => {
  it('渲染四个宫格与「重要 · 紧急」等标题', async () => {
    const { root } = await mountTodo();
    const boxes = [...root.querySelectorAll<HTMLElement>('.tend-todo-q')];
    expect(boxes).toHaveLength(4);
    expect(boxes.map((box) => box.querySelector('.tend-todo-qtitle')?.textContent)).toEqual([
      '重要 · 紧急',
      '重要 · 不紧急',
      '不重要 · 紧急',
      '不重要 · 不紧急',
    ]);
    expect(boxes.map((box) => box.querySelector('.tend-todo-qhint')?.textContent)).toEqual([
      '马上做',
      '计划做',
      '委托做',
      '有空做',
    ]);
  });

  it('每个象限只显示本象限任务，右侧计数只算未完成', async () => {
    const { root } = await mountTodo();
    expect(tasksIn(root, 'Q1').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent)).toEqual([
      '修复导出边界',
      '回复合作方邮件',
      '提交月度报表',
    ]);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('2');
    expect(qbox(root, 'Q2').querySelector('.tend-todo-qcount')?.textContent).toBe('2');
    expect(qbox(root, 'Q3').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
    expect(qbox(root, 'Q4').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
  });

  it('未分类任务不进入任何象限，只出现在待分配列', async () => {
    const { root } = await mountTodo();
    for (const quadrant of ['Q1', 'Q2', 'Q3', 'Q4'] as const) {
      const titles = tasksIn(root, quadrant).map(
        (row) => row.querySelector('.tend-todo-tasktitle')?.textContent,
      );
      expect(titles).not.toContain('未分类任务');
    }
    const unassigned = unassignedTasks(root).map(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent,
    );
    expect(unassigned).toContain('未分类任务');
  });

  it('任务行渲染估时 pill 与项目 pill，有项目才显示项目 pill', async () => {
    const { root } = await mountTodo();
    const [first, second] = tasksIn(root, 'Q1');
    expect(first.querySelector('.tend-todo-pill-est')?.textContent).toBe('90m');
    expect(first.querySelector('.tend-todo-pill-project')?.textContent).toBe('晨间工作台');
    expect(first.querySelector('.tend-todo-pill-done')).toBeNull();
    expect(second.querySelector('.tend-todo-pill-est')?.textContent).toBe('15m');
    expect(second.querySelector('.tend-todo-pill-project')).toBeNull();
  });

  it('设置了完成时间时，在任务名称下、项目名称后显示完成时间标签', async () => {
    const { root } = await mountTodo({
      [INBOX]: `# 收件箱

- [x] 完成带项目 #Q1 #项目/晨间工作台 ⏱ 30m ✅ 2026-03-01
- [x] 仅有完成 #Q1 ✅ 2026-03-02
- [ ] 未完成有项目 #Q1 #项目/晨间工作台
`,
    });
    const rows = tasksIn(root, 'Q1');
    const byTitle = (title: string) => {
      const row = rows.find((el) => el.querySelector('.tend-todo-tasktitle')?.textContent === title);
      expect(row, title).toBeDefined();
      return row!;
    };
    const withProject = byTitle('完成带项目');
    const onlyDone = byTitle('仅有完成');
    const openTask = byTitle('未完成有项目');
    expect(
      [...withProject.querySelectorAll('.tend-todo-pill')].map((el) => el.textContent),
    ).toEqual(['30m', '晨间工作台', '完成 2026-03-01']);
    expect(withProject.querySelector('.tend-todo-pill-done')?.getAttribute('title')).toBe(
      '完成时间：2026-03-01',
    );
    expect(
      [...onlyDone.querySelectorAll('.tend-todo-pill')].map((el) => el.textContent),
    ).toEqual(['完成 2026-03-02']);
    expect(openTask.querySelector('.tend-todo-pill-done')).toBeNull();
    expect(openTask.querySelector('.tend-todo-pill-project')?.textContent).toBe('晨间工作台');
  });

  it('计划日标签插在项目名之后；没有 ⏳ 时不用 📅 兜底，完成标签仍在', async () => {
    const { root } = await mountTodo({
      [INBOX]: `# 收件箱

- [ ] 逾期且有计划 #Q1 #项目/晨间工作台 ⏳ 2026-03-05 📅 2026-03-01
- [ ] 今天到期且有计划 #Q1 #项目/晨间工作台 ⏳ 2026-03-06 📅 2026-03-04
- [ ] 只有截止日 #Q1 #项目/晨间工作台 📅 2026-03-04
- [x] 计划且完成 #Q1 ⏳ 2026-03-09 ✅ 2026-03-08
`,
    });
    const rows = tasksIn(root, 'Q1');
    const byTitle = (title: string) => {
      const row = rows.find((el) => el.querySelector('.tend-todo-tasktitle')?.textContent === title);
      expect(row, title).toBeDefined();
      return row!;
    };
    const pills = (row: HTMLElement) =>
      [...row.querySelectorAll<HTMLElement>('.tend-todo-pill')].map((el) => el.textContent);

    const overdue = byTitle('逾期且有计划');
    expect(pills(overdue)).toEqual(['逾期', '晨间工作台', '计划日 2026-03-05']);
    expect(overdue.querySelector('[data-tend-due-tone="overdue"]')?.textContent).toBe('逾期');
    expect(overdue.querySelector('.tend-todo-pill-scheduled')?.getAttribute('title')).toBe(
      '计划日：2026-03-05',
    );

    const today = byTitle('今天到期且有计划');
    expect(pills(today)).toEqual(['今日到期', '晨间工作台', '计划日 2026-03-06']);
    expect(today.querySelector('[data-tend-due-tone="due-today"]')?.textContent).toBe('今日到期');

    const onlyDue = byTitle('只有截止日');
    expect(pills(onlyDue)).toEqual(['今日到期', '晨间工作台']);
    expect(onlyDue.querySelector('.tend-todo-pill-scheduled')).toBeNull();

    const done = byTitle('计划且完成');
    expect(pills(done)).toEqual(['计划日 2026-03-09', '完成 2026-03-08']);
    expect(done.querySelector('.tend-todo-pill-done')?.textContent).toBe('完成 2026-03-08');
  });

  it('已完成任务带完成态样式（灰化 + 删除线）', async () => {
    const { root } = await mountTodo();
    const done = tasksIn(root, 'Q1').find((row) => row.classList.contains('tend-todo-task-done'));
    expect(done).toBeDefined();
    expect(done!.querySelector('.tend-todo-cb')?.getAttribute('aria-checked')).toBe('true');
  });

  it('象限里没有任务时显示「暂无任务」', async () => {
    const { root } = await mountTodo({ [INBOX]: '# 收件箱\n\n- [ ] 只有 Q2 #Q2\n' });
    expect(qbox(root, 'Q1').querySelector<HTMLElement>('.tend-todo-empty')?.hidden).toBe(false);
    expect(qbox(root, 'Q2').querySelector<HTMLElement>('.tend-todo-empty')?.hidden).toBe(true);
    expect(qbox(root, 'Q1').querySelector('.tend-todo-empty')?.textContent).toBe('暂无任务');
  });

  it('待分配列在四象限网格内、Q1 之前，显示标题 / 未完成数 / 行路径', async () => {
    const diary = '日记/2026-03-04.md';
    const { root } = await mountTodo({
      [diary]: `# 日记

- [x] 日记里已完成未分类 ✅ 2026-03-03
- [ ] 日记里未分类
`,
    });
    const box = unassignedBox(root);
    const grid = root.querySelector<HTMLElement>('.tend-todo-grid')!;
    expect(box.closest('.tend-todo-grid')).toBe(grid);
    expect(grid.firstElementChild).toBe(box);
    expect(box.querySelector('.tend-todo-qtitle')?.textContent).toBe('待分配任务');
    expect(box.classList.contains('tend-todo-q')).toBe(false);
    expect(box.querySelector('.tend-todo-qcount')?.textContent).toBe('2');

    const titles = unassignedTasks(root).map(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent,
    );
    expect(titles).toContain('未分类任务');
    expect(titles).toContain('日记里未分类');
    for (const row of unassignedTasks(root)) {
      expect(row.getAttribute('data-tend-quadrant')).toBe('none');
      const path = row.querySelector<HTMLElement>('.tend-todo-pill-path');
      expect(path?.getAttribute('title')).toBe(`所在笔记：${path?.textContent}`);
    }
    const inboxRow = unassignedTasks(root).find(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === '未分类任务',
    )!;
    expect(inboxRow.querySelector('.tend-todo-pill-path')?.textContent).toBe(INBOX);
    const diaryRow = unassignedTasks(root).find(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === '日记里未分类',
    )!;
    expect(diaryRow.querySelector('.tend-todo-pill-path')?.textContent).toBe(diary);
    // 四象限行不多出路径
    expect(tasksIn(root, 'Q3')[0]?.querySelector('.tend-todo-pill-path')).toBeNull();
  });

  it('待分配行未完成在前、已完成在后，且计数只算未完成', async () => {
    const { root } = await mountTodo({
      [INBOX]: `# 收件箱

- [x] 未分类完成 ✅ 2026-03-03
- [ ] 未分类未完成
- [ ] 有象限 #Q1
`,
    });
    expect(
      unassignedTasks(root).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toEqual(['未分类未完成', '未分类完成']);
    expect(unassignedBox(root).querySelector('.tend-todo-qcount')?.textContent).toBe('1');
  });

  it('没有待分配任务时显示「暂无待分配任务」', async () => {
    const { root } = await mountTodo({ [INBOX]: '# 收件箱\n\n- [ ] 只有 Q2 #Q2\n' });
    const empty = unassignedBox(root).querySelector<HTMLElement>('.tend-todo-empty')!;
    expect(empty.hidden).toBe(false);
    expect(empty.textContent).toBe('暂无待分配任务');
  });
});

describe('快速输入（F-23–F-25）', () => {
  it('Enter 提交并清空输入，任务出现在默认象限 Q2', async () => {
    const { root, port: vault } = await mountTodo();
    await submitWithEnter(root, '写季度总结');

    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    expect(input.value).toBe('');
    const titles = tasksIn(root, 'Q2').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent);
    expect(titles).toContain('写季度总结');
    expect(vault.peek(INBOX)).toContain('- [ ] 写季度总结 #Q2');
  });

  it('「添加」按钮与 Enter 等价', async () => {
    const { root, port: vault } = await mountTodo();
    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    setInput(input, '按钮提交的任务');
    root.querySelector<HTMLButtonElement>('.tend-todo-add')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('按钮提交的任务');
  });

  it('/q1 定象限、/30m 写估时、#项目 挂到已有项目', async () => {
    const { root, port: vault } = await mountTodo();
    await submitWithEnter(root, '整理会议纪要 /q1 /45m #晨间工作台');

    const line = vault
      .peek(INBOX)!
      .split('\n')
      .find((item) => item.includes('整理会议纪要'));
    expect(line).toBeDefined();
    expect(line).toContain('#Q1');
    expect(line).toContain('⏱ 45m');
    expect(line).toContain('#项目/晨间工作台');
    expect(line).not.toContain('/q1');
    expect(line).not.toContain('/45m');
    // 标题里不再残留快捷语法
    expect(line).toMatch(/- \[ \] 整理会议纪要/);

    const row = tasksIn(root, 'Q1').find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === '整理会议纪要',
    );
    expect(row?.querySelector('.tend-todo-pill-est')?.textContent).toBe('45m');
    expect(row?.querySelector('.tend-todo-pill-project')?.textContent).toBe('晨间工作台');
  });

  it('#项目/<slug> 也能解析', async () => {
    const { root, port: vault } = await mountTodo();
    await submitWithEnter(root, '排期 /q2 #项目/年度回顾');
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('排期'));
    expect(line).toContain('#项目/年度回顾');
  });

  it('项目不存在时 toast 提示且不创建任务', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    await submitWithEnter(root, '写材料 #不存在的项目');

    expect(toastText(root)).toContain('不存在的项目');
    expect(vault.peek(INBOX)).toBe(before);
    const titles = [...root.querySelectorAll('.tend-todo-tasktitle')].map((el) => el.textContent);
    expect(titles).not.toContain('写材料');
  });

  it('空输入不创建任务', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    await submitWithEnter(root, '   ');
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('/0m 报错且不创建', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    await submitWithEnter(root, '写材料 /0m');
    expect(toastText(root)).toContain('估时');
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('输入区展示 /q1、/30m、#项目 的 kbd 说明', async () => {
    const { root } = await mountTodo();
    const hints = [...root.querySelectorAll('.tend-todo-grammar .tend-kbd')].map(
      (el) => el.textContent,
    );
    expect(hints).toEqual(['/q1', '/30m', '#项目']);
    const text = root.querySelector('.tend-todo')!.textContent ?? '';
    expect(text).not.toContain('TaskNote');
    expect(text).not.toContain('时序');
    expect(text).not.toContain('同原 App');
  });
});

describe('象限内添加（F-26）', () => {
  it('点击某宫格的「＋ 添加」把默认象限设为该宫格并聚焦输入框', async () => {
    const { root, port: vault } = await mountTodo();
    const addQ3 = qbox(root, 'Q3').querySelector<HTMLButtonElement>('.tend-todo-qadd')!;
    addQ3.click();
    await flush();

    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    expect(document.activeElement).toBe(input);
    expect(root.querySelector('.tend-todo-target')?.getAttribute('data-tend-target')).toBe('Q3');

    await submitWithEnter(root, '临时插入的任务');
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('临时插入的任务'));
    expect(line).toContain('#Q3');
  });

  it('提交后默认象限回到 Q2', async () => {
    const { root } = await mountTodo();
    qbox(root, 'Q1').querySelector<HTMLButtonElement>('.tend-todo-qadd')!.click();
    await submitWithEnter(root, '任务甲');
    expect(root.querySelector('.tend-todo-target')?.getAttribute('data-tend-target')).toBe('Q2');
  });

  it('点待分配「添加」后提交：不写 #Q，任务留在待分配；下一次回到 Q2', async () => {
    const { root, port: vault } = await mountTodo();
    const add = unassignedBox(root).querySelector<HTMLButtonElement>('[data-tend-add="none"]')!;
    add.click();
    await flush();
    const input = root.querySelector<HTMLInputElement>('.tend-todo-input')!;
    expect(document.activeElement).toBe(input);
    expect(root.querySelector('.tend-todo-target')?.getAttribute('data-tend-target')).toBe('none');

    await submitWithEnter(root, '待分配新增');
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('待分配新增'))!;
    expect(line).not.toMatch(/#Q[1-4]/);
    expect(
      unassignedTasks(root).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('待分配新增');
    expect(root.querySelector('.tend-todo-target')?.getAttribute('data-tend-target')).toBe('Q2');

    // 提交成功后 pending 已回到 Q2，下一条默认进 Q2。
    await submitWithEnter(root, '下一次默认');
    const next = vault.peek(INBOX)!.split('\n').find((item) => item.includes('下一次默认'))!;
    expect(next).toContain('#Q2');
  });

  it('待分配 pending 下 /q1 仍覆盖为 Q1', async () => {
    const { root, port: vault } = await mountTodo();
    unassignedBox(root).querySelector<HTMLButtonElement>('[data-tend-add="none"]')!.click();
    await submitWithEnter(root, '强制象限 /q1');
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('强制象限'))!;
    expect(line).toContain('#Q1');
    expect(
      unassignedTasks(root).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).not.toContain('强制象限');
  });

  it('Q4「添加」仍把 pending 设为 Q4', async () => {
    const { root, port: vault } = await mountTodo();
    qbox(root, 'Q4').querySelector<HTMLButtonElement>('.tend-todo-qadd')!.click();
    await submitWithEnter(root, '进 Q4 的任务');
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('进 Q4 的任务'))!;
    expect(line).toContain('#Q4');
    expect(root.querySelector('.tend-todo-target')?.getAttribute('data-tend-target')).toBe('Q2');
  });
});

describe('勾选（F-29 / F-30）', () => {
  it('勾选写回 [x] 并刷新计数与顶栏统计胶囊', async () => {
    const { root, port: vault } = await mountTodo();
    const before = root.querySelector('[data-tend-chip="openTasks"] b')?.textContent;
    const row = tasksIn(root, 'Q1')[0];
    row.querySelector<HTMLButtonElement>('.tend-todo-cb')!.click();
    await flush();

    expect(vault.peek(INBOX)).toContain('- [x] 修复导出边界 #Q1 #项目/晨间工作台 ⏱ 90m');
    expect(qbox(root, 'Q1').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
    const after = root.querySelector('[data-tend-chip="openTasks"] b')?.textContent;
    expect(Number(after)).toBe(Number(before) - 1);
  });

  it('再次勾选恢复未完成，并移除 ✅ 完成日', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q1').find((item) => item.classList.contains('tend-todo-task-done'))!;
    row.querySelector<HTMLButtonElement>('.tend-todo-cb')!.click();
    await flush();
    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('提交月度报表'));
    expect(line).toMatch(/- \[ \] 提交月度报表/);
  });

  it('键盘 Enter 在行上切换一次，不会因冒泡重复切换', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q2')[0];
    row.focus();
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 重写说明页');
    expect(vault.peek(INBOX)!.match(/- \[x\] 重写说明页/g)).toHaveLength(1);
  });

  it('点击任务行本身也能切换（与原型一致）', async () => {
    const { root, port: vault } = await mountTodo();
    tasksIn(root, 'Q2')[0].click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 重写说明页');
  });

  it('写回冲突时 toast 提示且不静默覆盖', async () => {
    const { root, port: vault } = await mountTodo();
    // 外部把目标行改掉，模拟并发编辑
    vault.externalEditBeforeRead = (path, content) =>
      path === INBOX
        ? content.replace('- [ ] 回复合作方邮件 #Q1 ⏱ 15m', '- [ ] 回复合作方邮件（外部改动） #Q1 ⏱ 15m')
        : null;

    tasksIn(root, 'Q1')[1].querySelector<HTMLButtonElement>('.tend-todo-cb')!.click();
    await flush();

    expect(toastText(root)).toContain('失败');
    expect(vault.peek(INBOX)).toContain('回复合作方邮件（外部改动）');
    expect(vault.peek(INBOX)).not.toContain('[x] 回复合作方邮件');
  });
});

describe('跨象限拖拽（F-33）', () => {
  function drag(row: HTMLElement, target: HTMLElement): void {
    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'all',
      dropEffect: 'none',
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };
    row.dispatchEvent(
      Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }),
    );
    target.dispatchEvent(
      Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer }),
    );
    target.dispatchEvent(
      Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }),
    );
  }

  it('拖到另一宫格写回 #Q token，并刷新两个象限', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q2').find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === '梳理下季度目标',
    )!;
    drag(row, qbox(root, 'Q4'));
    await flush();

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('梳理下季度目标'));
    expect(line).toContain('#Q4');
    expect(line).not.toContain('#Q2');
    expect(
      tasksIn(root, 'Q4').map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('梳理下季度目标');
    // 只改这一个 token，估时保留
    expect(line).toContain('⏱ 45m');
  });

  it('拖拽时宫格有落点视觉反馈', async () => {
    const { root } = await mountTodo();
    const row = tasksIn(root, 'Q2')[0];
    row.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), {}));
    const target = qbox(root, 'Q3');
    target.dispatchEvent(
      Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), {
        dataTransfer: { dropEffect: 'none' },
      }),
    );
    expect(target.classList.contains('tend-todo-q-drop')).toBe(true);
  });

  it('拖回同一象限不写回', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    const row = tasksIn(root, 'Q2')[0];
    drag(row, qbox(root, 'Q2'));
    await flush();
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('无象限任务拖到 Q2 必须写回 #Q2（空象限 ≠ Q2 回归）', async () => {
    const { root, port: vault } = await mountTodo();
    const row = unassignedTasks(root).find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === '未分类任务',
    )!;
    drag(row, qbox(root, 'Q2'));
    await flush();

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('未分类任务'))!;
    expect(line).toContain('#Q2');
    expect(
      tasksIn(root, 'Q2').map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('未分类任务');
    expect(
      unassignedTasks(root).map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).not.toContain('未分类任务');
  });

  it('从象限拖回待分配会清除 #Q，toast 说待分配任务', async () => {
    const { root, port: vault } = await mountTodo();
    drag(tasksIn(root, 'Q1')[0], unassignedBox(root));
    await flush();

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('修复导出边界'))!;
    expect(line).not.toMatch(/#Q[1-4]/);
    expect(toastText(root)).toContain('待分配任务');
    expect(
      unassignedTasks(root).map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('修复导出边界');
    expect(
      tasksIn(root, 'Q1').map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).not.toContain('修复导出边界');
  });

  it('已在待分配再拖回待分配不写回', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    const row = unassignedTasks(root)[0];
    drag(row, unassignedBox(root));
    await flush();
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('待分配列同样有拖拽落点高亮', async () => {
    const { root } = await mountTodo();
    const row = tasksIn(root, 'Q1')[0];
    row.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), {}));
    const target = unassignedBox(root);
    target.dispatchEvent(
      Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), {
        dataTransfer: { dropEffect: 'none' },
      }),
    );
    expect(target.classList.contains('tend-todo-q-drop')).toBe(true);
  });

  it('指针拖拽到待分配列会清除象限', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q2')[0];
    const hit = unassignedBox(root).querySelector<HTMLElement>('.tend-todo-qhead')!;
    const spy = stubElementFromPoint(hit);

    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 40 }));
    expect(unassignedBox(root).classList.contains('tend-todo-q-drop')).toBe(true);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }));
    await flush();
    spy.restore();

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('重写说明页'))!;
    expect(line).not.toMatch(/#Q[1-4]/);
    expect(
      unassignedTasks(root).map((item) => item.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('重写说明页');
  });

  it('拖拽写回冲突时 toast 提示', async () => {
    const { root, port: vault } = await mountTodo();
    vault.externalEditBeforeRead = (path, content) =>
      path === INBOX ? content.replace('- [ ] 整理书架 #Q4', '- [ ] 整理书架（外部改动） #Q4') : null;

    drag(tasksIn(root, 'Q4')[0], qbox(root, 'Q1'));
    await flush();
    expect(toastText(root)).toContain('失败');
    expect(vault.peek(INBOX)).toContain('整理书架（外部改动）');
  });

  it('指针拖拽：5px 阈值后按 elementFromPoint 落点写回，且不误触完成切换', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q2').find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === '梳理下季度目标',
    )!;
    const target = qbox(root, 'Q1');
    // jsdom 没有布局：直接把 elementFromPoint 指向目标象限内部
    const hit = target.querySelector<HTMLElement>('.tend-todo-qhead')!;
    const spy = stubElementFromPoint(hit);

    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    // 未过阈值：不启动拖拽、不写入
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 12, clientY: 12 }));
    expect(target.classList.contains('tend-todo-q-drop')).toBe(false);
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 40 }));
    expect(target.classList.contains('tend-todo-q-drop')).toBe(true);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }));
    // 拖拽结束后紧跟的 click 不应把任务切换成完成
    row.click();
    await flush();
    spy.restore();

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('梳理下季度目标'));
    expect(line).toContain('#Q1');
    expect(line).not.toContain('#Q2');
    expect(line).toContain('⏱ 45m');
    expect(line).toMatch(/^- \[ \] 梳理下季度目标/);
  });

  it('指针拖到同一象限不写回', async () => {
    const { root, port: vault } = await mountTodo();
    const row = tasksIn(root, 'Q2')[0];
    const hit = qbox(root, 'Q2').querySelector<HTMLElement>('.tend-todo-qhead')!;
    const spy = stubElementFromPoint(hit);
    const before = vault.peek(INBOX);

    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 40 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }));
    await flush();
    spy.restore();

    expect(vault.peek(INBOX)).toBe(before);
  });

  it('任务行不带原生 draggable，避免 Electron 劫持指针拖拽', async () => {
    const { root } = await mountTodo();
    const row = tasksIn(root, 'Q1')[0];
    expect(row.hasAttribute('draggable')).toBe(false);
    expect((row as HTMLElement & { draggable?: boolean }).draggable).toBe(false);
  });
});

describe('任务编辑器（B6-B：dueDate / estimatedMinutes / projectId / quadrant）', () => {
  const TOKEN_LINE =
    '- [ ] 令牌写回任务  #Q1  ⏱ 30m  📅 2026-03-10  #项目/验收  <!-- 行尾注释 -->  ';
  const TOKEN_RAW = `# 收件箱\n\n- [ ] 整理书架 #Q4\n${TOKEN_LINE}\n`;

  function tokenRow(root: HTMLElement): HTMLElement {
    // 行尾 HTML 注释按既有语义保留在标题里，这里按前缀匹配。
    return [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find((row) =>
      (row.querySelector('.tend-todo-tasktitle')?.textContent ?? '').startsWith('令牌写回任务'),
    )!;
  }

  async function openEditor(root: HTMLElement): Promise<HTMLElement> {
    tokenRow(root).querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    return modal!;
  }

  /** 按标题前缀打开任意任务行（标题 / 链接等用例用自己的 fixture）。 */
  async function openEditorFor(root: HTMLElement, titlePrefix: string): Promise<HTMLElement> {
    const row = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find((item) =>
      (item.querySelector('.tend-todo-tasktitle')?.textContent ?? '').startsWith(titlePrefix),
    )!;
    row.querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    return modal!;
  }

  function fieldInput<T extends HTMLElement>(modal: HTMLElement, field: string): T {
    return modal.querySelector<T>(`[data-tend-field="${field}"]`)!;
  }

  async function save(modal: HTMLElement): Promise<void> {
    const primary = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find((button) =>
      button.classList.contains('tend-modal-btn-primary'),
    )!;
    primary.click();
    await flush();
  }

  function lineOf(vault: MemoryVaultPort): string {
    return vault.peek(INBOX)!.split('\n').find((line) => line.includes('令牌写回任务'))!;
  }

  it('只改 dueDate：仅替换 📅，双空格与行尾注释逐字节保留', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const input = fieldInput<HTMLInputElement>(modal, 'dueDate');
    expect(input.value).toBe('2026-03-10');
    input.value = '2026-03-11';
    await save(modal);

    expect(lineOf(vault)).toBe(TOKEN_LINE.replace('2026-03-10', '2026-03-11'));
  });

  it('截止日期可用月历面板点选，面板还提供清除', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const input = fieldInput<HTMLInputElement>(modal, 'dueDate');
    expect(input.value).toBe('2026-03-10');

    const picker = modal.querySelector<HTMLElement>('.tend-datepicker')!;
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    const panel = picker.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelectorAll('.tend-dp-weekday')).toHaveLength(7);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    panel.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-18"]')!.click();
    await save(modal);

    expect(lineOf(vault)).toBe(TOKEN_LINE.replace('2026-03-10', '2026-03-18'));
  });

  it('面板清除按钮清空可选截止日期并移除 📅', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const picker = modal.querySelector<HTMLElement>('.tend-datepicker')!;
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-clear]')!.click();
    expect(fieldInput<HTMLInputElement>(modal, 'dueDate').value).toBe('');
    await save(modal);

    expect(lineOf(vault)).not.toContain('📅');
    expect(lineOf(vault)).toContain('⏱ 30m');
  });

  it('只改 estimatedMinutes：仅替换 ⏱', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'estimatedMinutes').value = '45';
    await save(modal);

    expect(lineOf(vault)).toBe(TOKEN_LINE.replace('⏱ 30m', '⏱ 45m'));
  });

  it('无单位 ⏱ 30：标题框只预填标题、估时框预填 30，只改标题不丢估时', async () => {
    const line = '- [ ] OW-063-q-old 📅 2026-12-10 ⏳ 2026-12-05 ⏱ 30 #Q1 #项目/ow063';
    const raw = `# 收件箱\n\n${line}\n`;
    const { root, port: vault } = await mountTodo({ [INBOX]: raw });
    const modal = await openEditorFor(root, 'OW-063-q-old');
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    const estimate = fieldInput<HTMLInputElement>(modal, 'estimatedMinutes');
    expect(title.value).toBe('OW-063-q-old');
    expect(title.value).not.toContain('⏱');
    expect(estimate.value).toBe('30');

    title.value = 'OW-063-q-new';
    await save(modal);

    const saved = vault
      .peek(INBOX)!
      .split('\n')
      .find((item) => item.includes('OW-063-q-new'))!;
    expect(saved).toBe(line.replace('OW-063-q-old', 'OW-063-q-new'));
    expect(saved).toMatch(/⏱️? 30m?(?:\s|$)/);
    expect(saved).toContain('📅 2026-12-10');
    expect(saved).toContain('⏳ 2026-12-05');
    expect(saved).toContain('#Q1');
    expect(saved).toContain('#项目/ow063');
  });

  it('⏱ 30m：标题框不含估时、估时框为 30，只改标题保留 ⏱ 30m', async () => {
    const line = '- [ ] OW-063-q-old 📅 2026-12-10 ⏳ 2026-12-05 ⏱ 30m #Q1 #项目/ow063';
    const raw = `# 收件箱\n\n${line}\n`;
    const { root, port: vault } = await mountTodo({ [INBOX]: raw });
    const modal = await openEditorFor(root, 'OW-063-q-old');
    expect(fieldInput<HTMLInputElement>(modal, 'title').value).toBe('OW-063-q-old');
    expect(fieldInput<HTMLInputElement>(modal, 'estimatedMinutes').value).toBe('30');

    fieldInput<HTMLInputElement>(modal, 'title').value = 'OW-063-q-new';
    await save(modal);

    const saved = vault
      .peek(INBOX)!
      .split('\n')
      .find((item) => item.includes('OW-063-q-new'))!;
    expect(saved).toBe(line.replace('OW-063-q-old', 'OW-063-q-new'));
    expect(saved).toContain('⏱ 30m');
  });

  it('只改 projectId：仅替换项目 slug', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLSelectElement>(modal, 'projectId').value = '晨间工作台';
    await save(modal);

    expect(lineOf(vault)).toBe(TOKEN_LINE.replace('#项目/验收', '#项目/晨间工作台'));
  });

  it('只改 quadrant：仅替换 #Q token', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLSelectElement>(modal, 'quadrant').value = 'Q3';
    await save(modal);

    expect(lineOf(vault)).toBe(TOKEN_LINE.replace('#Q1', '#Q3'));
  });

  it('一次改两个字段也只动这两个 token', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '2026-04-01';
    fieldInput<HTMLSelectElement>(modal, 'quadrant').value = 'Q2';
    await save(modal);

    expect(lineOf(vault)).toBe(
      TOKEN_LINE.replace('2026-03-10', '2026-04-01').replace('#Q1', '#Q2'),
    );
  });

  it('清空 dueDate / estimatedMinutes 会移除对应 token，其余保留', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '';
    fieldInput<HTMLInputElement>(modal, 'estimatedMinutes').value = '';
    await save(modal);

    const line = lineOf(vault);
    expect(line).not.toContain('📅');
    expect(line).not.toContain('⏱');
    expect(line).toContain('#Q1');
    expect(line).toContain('#项目/验收');
    expect(line).toContain('<!-- 行尾注释 -->');
  });

  it('无项目笔记的自定义 slug 能保留，也能改成新的自定义 slug', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const select = fieldInput<HTMLSelectElement>(modal, 'projectId');
    // 当前 slug「验收」没有 Tend/项目/验收.md，必须作为保留项出现在下拉里
    expect([...select.options].map((option) => option.value)).toContain('验收');
    expect(select.value).toBe('验收');

    select.value = '__custom__';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const custom = fieldInput<HTMLInputElement>(modal, 'projectCustom');
    expect(custom.hidden).toBe(false);
    custom.value = '新 项目';
    await save(modal);

    expect(lineOf(vault)).toContain('#项目/新-项目');
  });

  it('「无项目」选项清空 #项目 token', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const select = fieldInput<HTMLSelectElement>(modal, 'projectId');
    select.value = '';
    await save(modal);

    expect(lineOf(vault)).not.toContain('#项目/');
  });

  it('缺少 token 的新增字段插在行尾注释之前', async () => {
    const raw = '# 收件箱\n\n- [ ] 甲 #Q1  <!-- 注释 -->\n';
    const { root, port: vault } = await mountTodo({ [INBOX]: raw });
    const row = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')][0];
    row.querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal')!;
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '2026-03-11';
    await save(modal);

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('甲'))!;
    expect(line).toBe('- [ ] 甲 #Q1 📅 2026-03-11  <!-- 注释 -->');
  });

  it('日期格式错误就地提示且不写盘', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const input = fieldInput<HTMLInputElement>(modal, 'dueDate');
    input.value = '2026-02-30';
    await save(modal);

    expect(modal.querySelector('[data-tend-error="dueDate"]')?.textContent).toContain('YYYY-MM-DD');
    expect(vault.peek(INBOX)).toContain(TOKEN_LINE);
    expect(modal.isConnected).toBe(true);
  });

  it('没改任何字段时保存不写盘，只提示', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const before = vault.peek(INBOX);
    const modal = await openEditor(root);
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    // 标题原样（只多出首尾空白）也不算改动。
    title.value = `  ${title.value}  `;
    await save(modal);

    expect(vault.peek(INBOX)).toBe(before);
    expect(toastText(root)).toContain('没有需要保存的改动');
  });

  it('标题输入框在截止日期之前，预填 task.title，且不再显示只读副标题', async () => {
    const { root } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    const due = fieldInput<HTMLInputElement>(modal, 'dueDate');

    expect(title.type).toBe('text');
    expect(title.classList.contains('tend-input')).toBe(true);
    expect(title.getAttribute('aria-label')).toBe('任务标题');
    // 行尾 HTML 注释按既有解析契约属于 task.title。
    expect(title.value).toBe('令牌写回任务 <!-- 行尾注释 -->');
    expect(
      title.closest('.tend-field')?.querySelector('.tend-field-label')?.textContent,
    ).toBe('任务标题');
    expect(
      [...modal.querySelectorAll('[data-tend-field]')].slice(0, 4).map((element) =>
        element.getAttribute('data-tend-field'),
      ),
    ).toEqual(['title', 'description', 'linkedNote', 'dueDate']);
    expect(title.compareDocumentPosition(due) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(modal.querySelector('.tend-modal-title')?.textContent).toBe('编辑任务');
    expect(modal.querySelector('.tend-modal-sub')).toBeNull();
  });

  it('铅笔按钮 tooltip 包含「任务标题」', async () => {
    const { root } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const edit = tokenRow(root).querySelector<HTMLButtonElement>('.tend-todo-edit')!;
    expect(edit.getAttribute('title')).toContain('任务标题');
  });

  it('只改标题：其余 token、双空格与行尾注释逐字节保留', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    expect(title.value).toBe('令牌写回任务 <!-- 行尾注释 -->');
    // title 包含行尾注释（解析契约）：改标题正文时注释仍作为标题文本写回。
    title.value = '令牌写回任务（已改） <!-- 行尾注释 -->';
    await save(modal);

    expect(lineOf(vault)).toBe(
      '- [ ] 令牌写回任务（已改） <!-- 行尾注释 -->  #Q1  ⏱ 30m  📅 2026-03-10  #项目/验收  ',
    );
  });

  it('标题与 dueDate 一起改时只动这两处', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'title').value =
      '令牌写回任务（双改） <!-- 行尾注释 -->';
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '2026-04-01';
    await save(modal);

    expect(lineOf(vault)).toBe(
      '- [ ] 令牌写回任务（双改） <!-- 行尾注释 -->  #Q1  ⏱ 30m  📅 2026-04-01  #项目/验收  ',
    );
    expect(lineOf(vault)).toContain('⏱ 30m');
    expect(lineOf(vault)).toContain('#项目/验收');
  });

  it('标题 trim 后为空：就地提示，模态保持打开且不写盘', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const before = vault.peek(INBOX);
    const modal = await openEditor(root);
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    title.value = '  \n\t  ';
    await save(modal);

    const error = modal.querySelector<HTMLElement>('[data-tend-error="title"]')!;
    expect(error.textContent).toContain('请先输入任务标题');
    expect(error.hidden).toBe(false);
    expect(title.classList.contains('tend-input-error')).toBe(true);
    expect(modal.isConnected).toBe(true);
    expect(vault.peek(INBOX)).toBe(before);
  });

  it('标题里的换行写回后折成空格，仍是单行', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    // 单行 input 的 value 会按 HTML 规则吞掉换行；直接覆盖实例属性模拟
    // 程序化传入含换行的标题，验证编辑器仍走 sanitizeTitle 而不会拆行。
    Object.defineProperty(title, 'value', {
      configurable: true,
      get: () => '令牌写回任务\n第二行 <!-- 行尾注释 -->',
    });
    await save(modal);

    const line = lineOf(vault);
    expect(line).toBe(
      '- [ ] 令牌写回任务 第二行 <!-- 行尾注释 -->  #Q1  ⏱ 30m  📅 2026-03-10  #项目/验收  ',
    );
    expect(line).not.toContain('\n');
  });

  it('标题里的 [[链接]] / Markdown 链接按纯文本预填并写回', async () => {
    const raw = '- [ ] 看 [[旧链接]] 和 [旧别名](https://example.com/old)  #Q1  ⏱ 30m\n';
    const { root, port: vault } = await mountTodo({ [INBOX]: `# 收件箱\n\n${raw}` });
    const modal = await openEditorFor(root, '看 [[旧链接]]');
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    expect(title.value).toBe('看 [[旧链接]] 和 [旧别名](https://example.com/old)');

    title.value = '看 [[新链接]] 和 [新别名](https://example.com/new)';
    await save(modal);

    const line = vault.peek(INBOX)!.split('\n').find((item) => item.includes('新链接'))!;
    expect(line).toBe('- [ ] 看 [[新链接]] 和 [新别名](https://example.com/new)  #Q1  ⏱ 30m');
  });

  it('B4：编辑标题期间外部改写该行，保存按 expectedRaw 报冲突且不覆盖', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'title').value = '令牌写回任务（冲突改）';
    vault.externalEditBeforeRead = (path, content) =>
      path === INBOX ? content.replace('令牌写回任务  #Q1', '令牌写回任务（外部改动）  #Q1') : null;

    await save(modal);

    const content = vault.peek(INBOX)!;
    expect(toastText(root)).toContain('失败');
    expect(content).toContain('令牌写回任务（外部改动）');
    expect(content).not.toContain('令牌写回任务（冲突改）');
  });

  it('取消编辑标题不写盘', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const before = vault.peek(INBOX);
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'title').value = '取消的标题';
    const cancel = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent?.trim() === '取消',
    )!;
    cancel.click();
    await flush();

    expect(vault.peek(INBOX)).toBe(before);
    expect(document.querySelector('.tend-modal')).toBeNull();
  });

  it('保存失败时不删除任务行或整篇笔记', async () => {
    const { root, repo, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const before = vault.peek(INBOX);
    vi.spyOn(repo, 'updateTask').mockRejectedValueOnce(new Error('磁盘只读'));
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'title').value = '令牌写回任务（失败）';
    await save(modal);

    expect(toastText(root)).toContain('保存失败：磁盘只读');
    expect(vault.peek(INBOX)).toBe(before);
    expect(vault.peek(INBOX)).toContain('- [ ] 令牌写回任务');
    expect(vault.peek(INBOX)).toContain('整理书架');
  });

  it('待分配列里的任务打开同一套编辑器，也能改标题', async () => {
    const { root, port: vault } = await mountTodo();
    const row = unassignedTasks(root).find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === '未分类任务',
    )!;
    row.querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal')!;
    const title = fieldInput<HTMLInputElement>(modal, 'title');
    expect(title.value).toBe('未分类任务');

    title.value = '未分类任务（已改）';
    await save(modal);

    const line = vault
      .peek(INBOX)!
      .split('\n')
      .find((item) => item.includes('未分类任务（已改）'))!;
    expect(line).toBe('- [ ] 未分类任务（已改）');
    expect(line).not.toContain('#Q');
  });

  it('点击编辑按钮不会切换完成状态，点击行本身仍会切换', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    tokenRow(root).querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [ ] 令牌写回任务');
    // 关掉模态，再点行本身
    document.querySelector<HTMLElement>('.tend-modal .tend-modal-x')?.dispatchEvent(
      new Event('click', { bubbles: true }),
    );
    await flush();
    tokenRow(root).click();
    await flush();
    expect(vault.peek(INBOX)).toContain('- [x] 令牌写回任务');
  });

  it('B4：编辑期间外部改写该行，保存按 expectedRaw 报冲突且不覆盖', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: TOKEN_RAW });
    const modal = await openEditor(root);
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '2026-05-05';
    vault.externalEditBeforeRead = (path, content) =>
      path === INBOX ? content.replace('令牌写回任务  #Q1', '令牌写回任务（外部改动）  #Q1') : null;

    await save(modal);

    const content = vault.peek(INBOX)!;
    expect(toastText(root)).toContain('失败');
    expect(content).toContain('令牌写回任务（外部改动）');
    expect(content).not.toContain('2026-05-05');
  });
});

describe('任务编辑器 · 计划日（⏳）', () => {
  const RAW = `# 收件箱

- [ ] 计划日任务 ⏳ 2026-03-08 📅 2026-03-10  #Q1  ⏱ 30m
- [ ] 无计划日任务 📅 2026-03-10 #Q1
`;

  function rowByTitle(root: HTMLElement, title: string): HTMLElement {
    return [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === title,
    )!;
  }

  async function openEditor(root: HTMLElement, title: string): Promise<HTMLElement> {
    rowByTitle(root, title).querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    const modal = document.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    return modal!;
  }

  function fieldInput<T extends HTMLElement>(modal: HTMLElement, field: string): T {
    return modal.querySelector<T>(`[data-tend-field="${field}"]`)!;
  }

  async function save(modal: HTMLElement): Promise<void> {
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
  }

  function lineOf(vault: MemoryVaultPort, title: string): string {
    return vault.peek(INBOX)!.split('\n').find((line) => line.includes(title))!;
  }

  it('计划日字段紧挨截止日期、可清空，有值预填 ⏳', async () => {
    const { root } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '计划日任务');
    const scheduled = fieldInput<HTMLInputElement>(modal, 'scheduledDate');
    const due = fieldInput<HTMLInputElement>(modal, 'dueDate');
    expect(scheduled.value).toBe('2026-03-08');
    expect(due.value).toBe('2026-03-10');
    const picker = scheduled.closest<HTMLElement>('.tend-datepicker')!;
    expect(picker.querySelector('[data-tend-dp-clear]')).not.toBeNull();
    // 两个字段同时可见且相邻（计划日在截止日期之后）
    const labels = [...modal.querySelectorAll('.tend-field-label')].map((el) => el.textContent);
    expect(labels.indexOf('计划日')).toBe(labels.indexOf('截止日期') + 1);
  });

  it('没有计划日时框为空，不用截止日或今天预填', async () => {
    const { root } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '无计划日任务');
    expect(fieldInput<HTMLInputElement>(modal, 'scheduledDate').value).toBe('');
    expect(fieldInput<HTMLInputElement>(modal, 'dueDate').value).toBe('2026-03-10');
  });

  it('只改计划日：只替换 / 插入 ⏳，📅 原样保留', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '计划日任务');
    fieldInput<HTMLInputElement>(modal, 'scheduledDate').value = '2026-03-12';
    await save(modal);

    const line = lineOf(vault, '计划日任务');
    expect(line).toContain('⏳ 2026-03-12');
    expect(line).not.toContain('⏳ 2026-03-08');
    expect(line).toContain('📅 2026-03-10');
    expect(line).toContain('#Q1');
  });

  it('给没有计划日的任务写入 ⏳ 不会自动写 dueDate', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '无计划日任务');
    fieldInput<HTMLInputElement>(modal, 'scheduledDate').value = '2026-03-15';
    await save(modal);

    const line = lineOf(vault, '无计划日任务');
    expect(line).toContain('⏳ 2026-03-15');
    expect(line).toContain('📅 2026-03-10');
    expect(line.match(/📅/g)).toHaveLength(1);
  });

  it('清空计划日只移除 ⏳，不改 📅', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '计划日任务');
    const scheduled = fieldInput<HTMLInputElement>(modal, 'scheduledDate');
    const picker = scheduled.closest<HTMLElement>('.tend-datepicker')!;
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-clear]')!.click();
    expect(scheduled.value).toBe('');
    await save(modal);

    const line = lineOf(vault, '计划日任务');
    expect(line).not.toContain('⏳');
    expect(line).toContain('📅 2026-03-10');
  });

  it('只改截止日不会改写或清除已存在的 ⏳', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: RAW });
    const modal = await openEditor(root, '计划日任务');
    fieldInput<HTMLInputElement>(modal, 'dueDate').value = '2026-03-11';
    await save(modal);

    const line = lineOf(vault, '计划日任务');
    expect(line).toContain('⏳ 2026-03-08');
    expect(line).toContain('📅 2026-03-11');
  });

  it('计划日格式错误就地提示且不写盘', async () => {
    const { root, port: vault } = await mountTodo({ [INBOX]: RAW });
    const before = vault.peek(INBOX);
    const modal = await openEditor(root, '计划日任务');
    fieldInput<HTMLInputElement>(modal, 'scheduledDate').value = '2026-02-30';
    await save(modal);

    expect(modal.querySelector('[data-tend-error="scheduledDate"]')?.textContent).toContain(
      'YYYY-MM-DD',
    );
    expect(vault.peek(INBOX)).toBe(before);
    expect(modal.isConnected).toBe(true);
  });
});

describe('编辑象限为未分类 / 具体象限', () => {
  async function openEditorOf(root: HTMLElement, title: string): Promise<HTMLElement> {
    const row = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
      (item) => item.querySelector('.tend-todo-tasktitle')?.textContent === title,
    )!;
    row.querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    return document.querySelector<HTMLElement>('.tend-modal')!;
  }

  async function save(modal: HTMLElement): Promise<void> {
    [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')]
      .find((button) => button.classList.contains('tend-modal-btn-primary'))!
      .click();
    await flush();
  }

  it('改成「未分类」后进入待分配，再改 Q3 后离开待分配', async () => {
    const { root, port: vault } = await mountTodo();
    const modal = await openEditorOf(root, '修复导出边界');
    modal.querySelector<HTMLSelectElement>('[data-tend-field="quadrant"]')!.value = '';
    await save(modal);

    expect(vault.peek(INBOX)).not.toContain('修复导出边界 #Q1');
    expect(
      unassignedTasks(root).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('修复导出边界');
    expect(
      tasksIn(root, 'Q1').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).not.toContain('修复导出边界');

    const again = await openEditorOf(root, '修复导出边界');
    again.querySelector<HTMLSelectElement>('[data-tend-field="quadrant"]')!.value = 'Q3';
    await save(again);

    const q3Line = vault
      .peek(INBOX)!
      .split('\n')
      .find((line) => line.includes('修复导出边界'))!;
    expect(q3Line).toContain('#Q3');
    expect(
      unassignedTasks(root).map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).not.toContain('修复导出边界');
    expect(
      tasksIn(root, 'Q3').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('修复导出边界');
  });
});

describe('任务行删除', () => {
  function rowByTitle(root: HTMLElement, title: string): HTMLElement | undefined {
    return [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === title,
    );
  }

  async function cancelConfirm(root: HTMLElement): Promise<void> {
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal .tend-modal-btn')].find(
      (button) => !button.classList.contains('tend-modal-btn-danger'),
    )!;
    cancel.click();
    await flush();
  }

  async function confirmDelete(root: HTMLElement): Promise<void> {
    root.querySelector<HTMLButtonElement>('.tend-modal .tend-modal-btn-danger')!.click();
    await flush();
  }

  it('每条渲染出的任务行都有删除按钮，aria-label 带任务标题', async () => {
    const { root } = await mountTodo();
    const rows = [...root.querySelectorAll<HTMLElement>('.tend-todo-task')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const title = row.querySelector('.tend-todo-tasktitle')?.textContent ?? '';
      const del = row.querySelector<HTMLButtonElement>('.tend-todo-delete');
      expect(del).not.toBeNull();
      expect(del!.getAttribute('aria-label')).toBe(`删除任务：${title}`);
      expect(del!.getAttribute('title')).toBe('删除任务');
    }
  });

  it('点击删除不会切换完成状态', async () => {
    const { root, port: vault } = await mountTodo();
    const row = rowByTitle(root, '预约设备检修')!;
    const before = vault.peek(INBOX);
    row.querySelector<HTMLButtonElement>('.tend-todo-delete')!.click();
    await flush();

    expect(row.querySelector('.tend-todo-cb')?.getAttribute('aria-checked')).toBe('false');
    expect(vault.peek(INBOX)).toBe(before);
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    await cancelConfirm(root);
  });

  it('取消确认后不改笔记，任务行保持不变', async () => {
    const { root, port: vault } = await mountTodo();
    const before = vault.peek(INBOX);
    const row = rowByTitle(root, '预约设备检修')!;
    row.querySelector<HTMLButtonElement>('.tend-todo-delete')!.click();
    await flush();

    expect(root.querySelector('.tend-modal')?.textContent).toContain(
      '确定删除「预约设备检修」？会从原笔记中去掉这一行任务，不会删除整篇笔记。',
    );
    await cancelConfirm(root);

    expect(root.querySelector('.tend-modal')).toBeNull();
    expect(vault.peek(INBOX)).toBe(before);
    expect(rowByTitle(root, '预约设备检修')).toBeTruthy();
    expect(qbox(root, 'Q3').querySelector('.tend-todo-qcount')?.textContent).toBe('1');
  });

  it('确认删除只去掉该任务行，非收件箱笔记整篇保留，并更新象限计数', async () => {
    const diary = '日记/2026-03-04.md';
    const { root, port: vault } = await mountTodo({
      [diary]: `# 日记

- [ ] 回顾当日安排 #Q3
- [ ] 还要保留的另一行 #Q3
`,
    });
    expect(qbox(root, 'Q3').querySelector('.tend-todo-qcount')?.textContent).toBe('3');
    expect(tasksIn(root, 'Q3').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent)).toEqual([
      '预约设备检修',
      '回顾当日安排',
      '还要保留的另一行',
    ]);

    rowByTitle(root, '回顾当日安排')!.querySelector<HTMLButtonElement>('.tend-todo-delete')!.click();
    await flush();
    expect(root.querySelector('.tend-modal')?.textContent).toContain(
      '确定删除「回顾当日安排」？会从原笔记中去掉这一行任务，不会删除整篇笔记。',
    );
    await confirmDelete(root);

    expect(vault.exists(diary)).toBe(true);
    expect(vault.trashedPaths).not.toContain(diary);
    const content = vault.peek(diary)!;
    expect(content).toContain('# 日记');
    expect(content).not.toContain('回顾当日安排');
    expect(content).toContain('还要保留的另一行');
    expect(rowByTitle(root, '回顾当日安排')).toBeUndefined();
    expect(rowByTitle(root, '还要保留的另一行')).toBeTruthy();
    expect(rowByTitle(root, '预约设备检修')).toBeTruthy();
    expect(qbox(root, 'Q3').querySelector('.tend-todo-qcount')?.textContent).toBe('2');
    expect(toastText(root)).toContain('已删除「回顾当日安排」');
  });

  it('点击删除不会启动指针拖拽', async () => {
    const { root, port: vault } = await mountTodo();
    const row = rowByTitle(root, '梳理下季度目标')!;
    const del = row.querySelector<HTMLButtonElement>('.tend-todo-delete')!;
    const target = qbox(root, 'Q1');
    const hit = target.querySelector<HTMLElement>('.tend-todo-qhead')!;
    const spy = stubElementFromPoint(hit);
    const before = vault.peek(INBOX);

    del.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 40 }));
    expect(target.classList.contains('tend-todo-q-drop')).toBe(false);
    expect(row.classList.contains('tend-todo-task-dragging')).toBe(false);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 40 }));
    del.click();
    await flush();
    spy.restore();

    expect(vault.peek(INBOX)).toBe(before);
    expect(rowByTitle(root, '梳理下季度目标')).toBeTruthy();
    expect(qbox(root, 'Q2').querySelector('.tend-todo-qcount')?.textContent).toBe('2');
    // 删除的 click 仍应打开确认框，但不应把任务拖到 Q1 或勾成完成
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    await cancelConfirm(root);
  });
});

describe('待分配页脚：扫描与删除已完成', () => {
  const DIARY = '日记/2026-03-04.md';

  function footerButtons(root: HTMLElement): HTMLButtonElement[] {
    return [...unassignedBox(root).querySelectorAll<HTMLButtonElement>('.tend-todo-qadd')];
  }

  function scanButton(root: HTMLElement): HTMLButtonElement {
    return unassignedBox(root).querySelector<HTMLButtonElement>('[data-tend-scan]')!;
  }

  function deleteDoneButton(root: HTMLElement): HTMLButtonElement {
    return unassignedBox(root).querySelector<HTMLButtonElement>('[data-tend-delete-done]')!;
  }

  function rowByTitle(root: HTMLElement, title: string): HTMLElement | undefined {
    return [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent === title,
    );
  }

  function unassignedTitles(root: HTMLElement): Array<string | null | undefined> {
    return unassignedTasks(root).map(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent,
    );
  }

  async function cancelConfirm(root: HTMLElement): Promise<void> {
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal .tend-modal-btn')].find(
      (button) => !button.classList.contains('tend-modal-btn-danger'),
    )!;
    cancel.click();
    await flush();
  }

  async function confirmDelete(root: HTMLElement): Promise<void> {
    root.querySelector<HTMLButtonElement>('.tend-modal .tend-modal-btn-danger')!.click();
    await flush();
  }

  it('待分配页脚依次是添加 / 扫描 / 删除已完成，四象限仍只有添加', async () => {
    const { root } = await mountTodo();
    const buttons = footerButtons(root);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      '添加',
      '扫描',
      '删除已完成',
    ]);
    expect(buttons[1].getAttribute('data-tend-scan')).toBe('');
    expect(buttons[2].getAttribute('data-tend-delete-done')).toBe('');
    expect(buttons[1].hasAttribute('data-tend-add')).toBe(false);
    expect(buttons[2].hasAttribute('data-tend-add')).toBe(false);
    expect(buttons[1].querySelector('svg')).not.toBeNull();
    expect(buttons[2].querySelector('svg')).not.toBeNull();
    expect(buttons.every((button) => button.classList.contains('tend-todo-qadd'))).toBe(true);

    for (const quadrant of ['Q1', 'Q2', 'Q3', 'Q4'] as const) {
      const foot = qbox(root, quadrant).querySelector<HTMLElement>('.tend-todo-qfoot')!;
      const only = [...foot.querySelectorAll<HTMLButtonElement>('.tend-todo-qadd')];
      expect(only).toHaveLength(1);
      expect(only[0].textContent?.trim()).toBe('添加');
      expect(foot.querySelector('[data-tend-scan]')).toBeNull();
      expect(foot.querySelector('[data-tend-delete-done]')).toBeNull();
    }
  });

  it('扫描中按钮 disabled 并带 aria-busy，Promise settle 后恢复', async () => {
    const { root, repo } = await mountTodo();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rebuild = vi.spyOn(repo, 'rebuild').mockImplementation(() => pending);

    const scan = scanButton(root);
    scan.click();
    expect(scan.disabled).toBe(true);
    expect(scan.getAttribute('aria-busy')).toBe('true');

    // 扫描期间再次点击不能并发重入。
    scan.click();
    expect(rebuild).toHaveBeenCalledTimes(1);

    release();
    await flush();
    expect(scan.disabled).toBe(false);
    expect(scan.hasAttribute('aria-busy')).toBe(false);
    expect(toastText(root)).toContain('已扫描，待分配任务已更新');
  });

  it('扫描失败时 toast 带原因，按钮恢复可用', async () => {
    const { root, repo } = await mountTodo();
    vi.spyOn(repo, 'rebuild').mockRejectedValueOnce(new Error('索引损坏'));

    const scan = scanButton(root);
    scan.click();
    await flush();

    expect(toastText(root)).toContain('扫描失败：索引损坏');
    expect(scan.disabled).toBe(false);
    expect(scan.hasAttribute('aria-busy')).toBe(false);
  });

  it('点击扫描复用已有的 repository.rebuild()', async () => {
    const { root, repo } = await mountTodo();
    const rebuild = vi.spyOn(repo, 'rebuild').mockResolvedValue(undefined);

    scanButton(root).click();
    await flush();

    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  it('扫描全库：新增 / 修改 / 完成恢复 / 删除行与统计胶囊一起更新', async () => {
    const { root, repo, port: vault } = await mountTodo({
      [INBOX]: `${TASKS}- [ ] 待扫描完成\n- [x] 待扫描恢复\n`,
    });
    // seed 只改磁盘，不触发增量监听事件：证明「扫描」确实重新读了全库。
    vault.seed(
      DIARY,
      '# 日记\n\n- [ ] 全库新增任务\n- [x] 全库新增已完成\n- [ ] 四象限保留 #Q3\n',
    );
    const before = vault.peek(INBOX)!;
    vault.seed(
      INBOX,
      before
        .replace(
          '- [ ] 修复导出边界 #Q1 #项目/晨间工作台 ⏱ 90m',
          '- [ ] 修复导出边界（改） #Q1 #项目/晨间工作台 ⏱ 90m',
        )
        .replace('- [ ] 待扫描完成', '- [x] 待扫描完成')
        .replace('- [x] 待扫描恢复', '- [ ] 待扫描恢复')
        .replace('- [ ] 整理书架 #Q4\n', ''),
    );

    // 增量索引还没收到事件，扫描前看不到这些变化。
    expect((await repo.listTasks()).map((task) => task.title)).not.toContain('全库新增任务');

    scanButton(root).click();
    await flush();

    const titles = unassignedTitles(root);
    expect(titles).toContain('全库新增任务');
    expect(titles).toContain('全库新增已完成');
    expect(titles).toContain('待扫描完成');
    expect(titles).toContain('待扫描恢复');
    expect(titles).not.toContain('修复导出边界');
    expect(titles).not.toContain('修复导出边界（改）');
    expect(titles).not.toContain('整理书架');
    expect(titles).not.toContain('四象限保留');

    const q1Titles = tasksIn(root, 'Q1').map(
      (row) => row.querySelector('.tend-todo-tasktitle')?.textContent,
    );
    expect(q1Titles).toContain('修复导出边界（改）');
    expect(q1Titles).not.toContain('修复导出边界');

    expect(
      rowByTitle(root, '待扫描完成')!
        .querySelector('.tend-todo-cb')
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      rowByTitle(root, '待扫描恢复')!
        .querySelector('.tend-todo-cb')
        ?.getAttribute('aria-checked'),
    ).toBe('false');
    expect(tasksIn(root, 'Q3').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent)).toContain(
      '四象限保留',
    );

    const tasks = await repo.listTasks();
    const byTitle = new Map(tasks.map((task) => [task.title, task]));
    expect(byTitle.get('全库新增任务')?.filePath).toBe(DIARY);
    expect(byTitle.get('修复导出边界（改）')).toBeTruthy();
    expect(byTitle.has('修复导出边界')).toBe(false);
    expect(byTitle.has('整理书架')).toBe(false);
    expect(byTitle.get('待扫描完成')?.status).toBe('done');
    expect(byTitle.get('待扫描恢复')?.status).toBe('open');

    // rebuild 广播的既有 onChange 让顶栏统计胶囊也走原刷新路径。
    const openCount = tasks.filter((task) => task.status !== 'done').length;
    expect(Number(root.querySelector('[data-tend-chip="openTasks"] b')?.textContent)).toBe(
      openCount,
    );
    expect(toastText(root)).toContain('已扫描，待分配任务已更新');
    // 扫进来的已完成待分配任务让批量删除按钮变为可用。
    expect(deleteDoneButton(root).disabled).toBe(false);
  });

  it('删除已完成按待分配已完成条数确认，取消不写盘', async () => {
    const diary = `# 日记\n\n- [x] 待分配已完成甲\n- [x] 待分配已完成乙\n- [ ] 待分配未完成\n- [x] 四象限已完成 #Q3\n`;
    const { root, port: vault } = await mountTodo({ [DIARY]: diary });
    const writes = vault.writeCount;

    const remove = deleteDoneButton(root);
    expect(remove.disabled).toBe(false);
    remove.click();
    await flush();

    const modal = root.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal.textContent).toContain(
      '确定删除 2 条已完成的待分配任务？会从原笔记中去掉这些任务行，不会删除整篇笔记。',
    );
    expect(
      modal.querySelector('.tend-modal-btn-danger')?.textContent?.trim(),
    ).toBe('删除');

    await cancelConfirm(root);
    expect(vault.peek(DIARY)).toBe(diary);
    expect(vault.writeCount).toBe(writes);
    expect(unassignedTitles(root)).toContain('待分配已完成甲');
    expect(unassignedTitles(root)).toContain('待分配已完成乙');
  });

  it('确认后只去掉待分配已完成行：笔记保留、非目标行与其它象限完成项都不动', async () => {
    const { root, port: vault } = await mountTodo({
      [DIARY]: `# 日记\n\n- [x] 待分配已完成甲\n- [x] 待分配已完成乙\n- [ ] 待分配未完成\n- [x] 四象限已完成 #Q3\n`,
    });

    deleteDoneButton(root).click();
    await flush();
    await confirmDelete(root);

    expect(vault.exists(DIARY)).toBe(true);
    expect(vault.trashedPaths).not.toContain(DIARY);
    expect(vault.trashCalls).not.toContain(DIARY);
    const content = vault.peek(DIARY)!;
    expect(content).toContain('# 日记');
    expect(content).not.toContain('待分配已完成甲');
    expect(content).not.toContain('待分配已完成乙');
    expect(content).toContain('待分配未完成');
    expect(content).toContain('四象限已完成 #Q3');

    expect(unassignedTitles(root)).not.toContain('待分配已完成甲');
    expect(unassignedTitles(root)).not.toContain('待分配已完成乙');
    expect(unassignedTitles(root)).toContain('待分配未完成');
    expect(
      tasksIn(root, 'Q3').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent),
    ).toContain('四象限已完成');
    // 四象限与收件箱里其它已完成任务不受影响。
    expect(vault.peek(INBOX)).toContain('提交月度报表');
    expect(tasksIn(root, 'Q1').map((row) => row.querySelector('.tend-todo-tasktitle')?.textContent)).toContain(
      '提交月度报表',
    );
    expect(toastText(root)).toContain('已删除 2 条已完成任务');
    expect(deleteDoneButton(root).disabled).toBe(true);
  });

  it('没有待分配已完成时按钮禁用；仍被触发则提示没有可删项', async () => {
    const { root, port: vault } = await mountTodo();
    const remove = deleteDoneButton(root);
    expect(remove.disabled).toBe(true);

    const writes = vault.writeCount;
    // 绕过 disabled 直接触发监听器，验证空态守卫本身也不会写盘。
    remove.disabled = false;
    remove.click();
    await flush();

    expect(toastText(root)).toContain('没有可删除的已完成待分配任务');
    expect(vault.writeCount).toBe(writes);
  });
});


describe('任务描述与关联笔记（0.6.5）', () => {
  const NOTE_TASKS = `# 收件箱

- [ ] 四象限任务 #Q1 📝「原有描述」 📄 [[笔记/A]]
- [ ] 待分配任务 📝「待分配说明」 📄 [[笔记/A]]
- [ ] 只有描述 #Q2 📝「说明」
- [ ] 只有笔记 #Q3 📄 [[笔记/B]]
- [ ] 两者都有 #Q4 📝「说明」 📄 [[笔记/A]]
- [ ] 两者都无
`;
  const NOTES: Record<string, string> = {
    '笔记/A.md': '# A\n',
    '笔记/B.md': '# B\n',
    '笔记/子目录/同名.md': '# 同名 1\n',
    '其它/同名.md': '# 同名 2\n',
  };

  function wireNotes(host: TendPluginHost, port: MemoryVaultPort): void {
    host.listMarkdownFiles = () => port.listMarkdownFiles().map((file) => file.path);
    host.resolveLink = (linkpath: string) =>
      linkpath ? `${linkpath}.md` : null;
    host.openFile = async () => true;
  }

  function taskRow(root: HTMLElement, prefix: string): HTMLElement {
    return [...root.querySelectorAll<HTMLElement>('.tend-todo-task')].find((row) =>
      (row.querySelector('.tend-todo-tasktitle')?.textContent ?? '').startsWith(prefix),
    )!;
  }

  async function openTaskEditorFor(root: HTMLElement, prefix: string): Promise<HTMLElement> {
    taskRow(root, prefix).querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    return document.querySelector<HTMLElement>('.tend-modal')!;
  }

  async function saveEditor(modal: HTMLElement): Promise<void> {
    const primary = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.classList.contains('tend-modal-btn-primary'),
    )!;
    primary.click();
    await flush();
  }

  function lineWith(port: MemoryVaultPort, prefix: string): string {
    return port.peek(INBOX)!.split('\n').find((line) => line.includes(prefix))!;
  }

  it('四象限与待分配都能读写描述与关联笔记；保存后写回同一行', async () => {
    const { root, port: vault, host } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);

    // 四象限：预填已有值，改描述并换一篇笔记
    const modal = await openTaskEditorFor(root, '四象限任务');
    const description = modal.querySelector<HTMLTextAreaElement>(
      '[data-tend-field="description"]',
    )!;
    const linked = modal.querySelector<HTMLInputElement>('[data-tend-field="linkedNote"]')!;
    expect(description.classList.contains('tend-textarea')).toBe(true);
    expect(description.value).toBe('原有描述');
    expect(linked.value).toBe('A');
    description.value = '四象限改过的描述';
    linked.focus();
    modal.querySelector<HTMLButtonElement>('[data-tend-note="笔记/B.md"]')!.click();
    await saveEditor(modal);

    let line = lineWith(vault, '四象限任务');
    expect(line).toContain('📝「四象限改过的描述」');
    expect(line).toContain('📄 [[笔记/B]]');
    expect(line).not.toContain('笔记/A');

    // 待分配：同一个 buildTaskRow / 同一个编辑器
    const modal2 = await openTaskEditorFor(root, '待分配任务');
    expect(modal2.querySelector('.tend-modal-title')?.textContent).toBe('编辑任务');
    modal2.querySelector<HTMLTextAreaElement>('[data-tend-field="description"]')!.value =
      '待分配描述';
    const linked2 = modal2.querySelector<HTMLInputElement>('[data-tend-field="linkedNote"]')!;
    linked2.focus();
    modal2.querySelector<HTMLButtonElement>('[data-tend-note="笔记/子目录/同名.md"]')!.click();
    await saveEditor(modal2);

    line = lineWith(vault, '待分配任务');
    expect(line).toContain('📝「待分配描述」');
    expect(line).toContain('📄 [[笔记/子目录/同名]]');
  });

  it('清空描述与关联会删掉 token，不留下空括号或只剩 emoji', async () => {
    const { root, port: vault, host } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);
    const modal = await openTaskEditorFor(root, '四象限任务');

    modal.querySelector<HTMLTextAreaElement>('[data-tend-field="description"]')!.value = '   ';
    modal.querySelector<HTMLButtonElement>('.tend-note-clear')!.click();
    await saveEditor(modal);

    const line = lineWith(vault, '四象限任务');
    expect(line).not.toContain('📝');
    expect(line).not.toContain('📄');
    expect(line).not.toContain('「」');
  });

  it('角标显隐：描述 / 笔记可同时出现，都没有则都不出现，且排在路径之前', async () => {
    const { root, host, port: vault } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);

    const texts = (prefix: string): string[] =>
      [...taskRow(root, prefix).querySelectorAll<HTMLElement>('.tend-todo-pill')].map(
        (pill) => pill.textContent ?? '',
      );
    expect(texts('只有描述')).toContain('描述');
    expect(texts('只有描述')).not.toContain('笔记');
    expect(texts('只有笔记')).toContain('笔记');
    expect(texts('只有笔记')).not.toContain('描述');
    expect(texts('两者都有')).toEqual(expect.arrayContaining(['描述', '笔记']));
    expect(texts('两者都无')).not.toContain('描述');
    expect(texts('两者都无')).not.toContain('笔记');

    // 待分配列的路径角标仍在最后
    const unassignedRow = taskRow(root, '待分配任务');
    const unassignedPills = [
      ...unassignedRow.querySelectorAll<HTMLElement>('.tend-todo-pill'),
    ].map((pill) => pill.textContent ?? '');
    expect(unassignedPills).toContain('描述');
    expect(unassignedPills).toContain('笔记');
    // 新角标插在「所在笔记路径」之前
    expect(unassignedPills[unassignedPills.length - 1]).toBe('Tend/收件箱.md');
  });

  it('「描述」角标打开编辑并定位到描述框；铅笔进入仍聚焦标题', async () => {
    const { root, host, port: vault } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);

    const descPill = taskRow(root, '只有描述').querySelector<HTMLButtonElement>(
      '[data-tend-pill="description"]',
    )!;
    descPill.click();
    await flush();
    let modal = document.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal).not.toBeNull();
    expect(document.activeElement?.getAttribute('data-tend-field')).toBe('description');
    expect(lineWith(vault, '只有描述')).toMatch(/^- \[ \] 只有描述/);
    modal.querySelector<HTMLButtonElement>('.tend-modal-x')!.click();
    await flush();

    taskRow(root, '四象限任务').querySelector<HTMLButtonElement>('.tend-todo-edit')!.click();
    await flush();
    modal = document.querySelector<HTMLElement>('.tend-modal')!;
    expect(document.activeElement?.getAttribute('data-tend-field')).toBe('title');
  });

  it('「笔记」角标解析目标后走 openFile，点击不切换完成状态', async () => {
    const { root, host, port: vault } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);
    const resolve = vi.fn((linkpath: string) => `${linkpath}.md`);
    const open = vi.fn(async () => true);
    host.resolveLink = resolve;
    host.openFile = open;

    taskRow(root, '只有笔记')
      .querySelector<HTMLButtonElement>('[data-tend-pill="linkedNote"]')!
      .click();
    await flush();

    expect(resolve).toHaveBeenCalledWith('笔记/B', INBOX);
    expect(open).toHaveBeenCalledWith('笔记/B.md');
    expect(lineWith(vault, '只有笔记')).toMatch(/^- \[ \] 只有笔记/);
    expect(lineWith(vault, '只有笔记')).toContain('📄 [[笔记/B]]');
  });

  it('关联笔记解析失败时只 Toast，不删字段', async () => {
    const { root, host, port: vault } = await mountTodo({ [INBOX]: NOTE_TASKS, ...NOTES });
    wireNotes(host, vault);
    host.resolveLink = () => null;

    taskRow(root, '只有笔记')
      .querySelector<HTMLButtonElement>('[data-tend-pill="linkedNote"]')!
      .click();
    await flush();

    expect(toastText(root)).toContain('找不到关联笔记');
    expect(lineWith(vault, '只有笔记')).toContain('📄 [[笔记/B]]');
  });

  it('只改描述不会删掉标题里原有的 [[wikilink]]，也不会把它升级为关联笔记', async () => {
    const raw = '# 收件箱\n\n- [ ] 看 [[旧链接]] #Q1\n';
    const { root, port: vault, host } = await mountTodo({ [INBOX]: raw, ...NOTES });
    wireNotes(host, vault);
    const modal = await openTaskEditorFor(root, '看');
    expect(modal.querySelector<HTMLInputElement>('[data-tend-field="linkedNote"]')!.value).toBe(
      '',
    );
    modal.querySelector<HTMLTextAreaElement>('[data-tend-field="description"]')!.value = '补充';
    await saveEditor(modal);

    const line = lineWith(vault, '看');
    expect(line).toContain('[[旧链接]]');
    expect(line).toContain('📝「补充」');
    expect(line).not.toContain('📄');
  });
});
