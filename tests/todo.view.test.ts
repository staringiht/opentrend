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
  const settings = { ...createDefaultSettings(), ...overrides };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.6.1',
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
}> {
  port = new MemoryVaultPort({ [INBOX]: TASKS, ...PROJECTS, ...files });
  const repo = new MarkdownTendRepository({ port, now: () => NOW });
  await repo.initialize();

  container = document.createElement('div');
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
  return { shell, repo, port, root: shell.root };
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
  const original = doc.elementFromPoint;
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
    await save(modal);

    expect(vault.peek(INBOX)).toBe(before);
    expect(toastText(root)).toContain('没有需要保存的改动');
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
