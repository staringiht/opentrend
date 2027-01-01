// @vitest-environment jsdom
/**
 * 0.8 周待办「计划 vs 实际」闭环与每日小结安全写回。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import { buildWeekLoop, dayLoopStatus } from '../src/model/weekLoop';
import {
  createDailySummaryStore,
  dailySummaryPath,
  parseDailySummaries,
  updateDailySummaryContent,
} from '../src/storage/dailySummaryStore';
import type { Task } from '../src/model/types';

const NOW = new Date(2026, 10, 11, 9, 30, 0);
const TODAY = '2026-11-11';
const INBOX = 'Tend/收件箱.md';

const TASKS = `# 收件箱

- [x] 周一已完成 #Q1 ⏳ 2026-11-09 ⏱ 60m
- [ ] 周一未完成 #Q2 ⏳ 2026-11-09 ⏱ 30m
- [x] 周三完成 #Q1 ⏳ ${TODAY} ⏱ 45m
- [ ] 周三未完成 #Q2 ⏳ ${TODAY} ⏱ 15m
- [ ] 周五计划 #Q1 ⏳ 2026-11-13 ⏱ 30m
`;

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
    subscribe: () => () => {},
  };
}

function task(id: string, patch: Partial<Task>): Task {
  return { id, filePath: INBOX, raw: '- [ ] x', line: 0, title: id, status: 'open', tags: [], ...patch };
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('weekLoop 模型', () => {
  it('计算 7 日计划 / 实际 / 状态与周度完成率', () => {
    expect(dayLoopStatus(0, 0)).toBe('rest');
    expect(dayLoopStatus(60, 30)).toBe('behind');
    expect(dayLoopStatus(60, 90)).toBe('over');
    expect(dayLoopStatus(60, 60)).toBe('on');
    const tasks = [
      task('a', { status: 'done', estimatedMinutes: 60, scheduledDate: TODAY }),
      task('b', { estimatedMinutes: 30, scheduledDate: TODAY }),
      task('c', { estimatedMinutes: 30, scheduledDate: '2026-11-13' }),
    ];
    const loop = buildWeekLoop(tasks, TODAY, TODAY);
    expect(loop.days).toHaveLength(7);
    const day = loop.days.find((item) => item.date === TODAY)!;
    expect(day.planMinutes).toBe(90);
    expect(day.actualMinutes).toBe(60);
    expect(day.status).toBe('behind');
    expect(loop.totals.planMinutes).toBe(120);
    expect(loop.totals.actualMinutes).toBe(60);
    expect(loop.totals.diffMinutes).toBe(-60);
    expect(loop.totals.completionPercent).toBe(50);
  });
});

describe('dailySummaryStore 安全读写', () => {
  it('幂等局部更新：保留其它内容、支持空串清空', () => {
    const initial = '# 我的小结\n\n其它文字\n- 2026-11-10: 昨天很好\n\n<!-- keep -->\n';
    const added = updateDailySummaryContent(initial, '2026-11-11', '今天专注');
    expect(added.changed).toBe(true);
    expect(added.content).toContain('# 我的小结');
    expect(added.content).toContain('其它文字');
    expect(added.content).toContain('- 2026-11-10: 昨天很好');
    expect(added.content).toContain('<!-- keep -->');
    expect(added.content).toContain('- 2026-11-11: 今天专注');
    expect(updateDailySummaryContent(added.content, '2026-11-11', '今天专注').changed).toBe(false);
    const replaced = updateDailySummaryContent(added.content, '2026-11-11', '改一下');
    expect(replaced.content).toContain('- 2026-11-11: 改一下');
    expect(replaced.content).not.toContain('今天专注');
    const cleared = updateDailySummaryContent(replaced.content, '2026-11-11', '');
    expect(cleared.content).not.toContain('2026-11-11');
    expect(cleared.content).toContain('2026-11-10');
    expect(parseDailySummaries(replaced.content).get('2026-11-11')).toBe('改一下');
    expect(dailySummaryPath('Tend')).toBe('Tend/每日小结.md');
  });

  it('store 通过 repository.readVaultFile / writeVaultFile 读写且相同内容不写盘', async () => {
    const files: Record<string, string> = { 'Tend/每日小结.md': '# 标题\n' };
    let writes = 0;
    const store = createDailySummaryStore(
      {
        readVaultFile: async (path) => files[path] ?? null,
        writeVaultFile: async (path, content) => {
          files[path] = content;
          writes += 1;
        },
      },
      'Tend',
    );
    await store.write('2026-11-11', '第一版');
    expect(files['Tend/每日小结.md']).toContain('- 2026-11-11: 第一版');
    expect(files['Tend/每日小结.md']).toContain('# 标题');
    expect(writes).toBe(1);
    await store.write('2026-11-11', '第一版');
    expect(writes).toBe(1);
    expect((await store.readAll()).get('2026-11-11')).toBe('第一版');
  });
});

describe('0.8 周待办闭环视图', () => {
  async function mountWeek(extraFiles: Record<string, string> = {}): Promise<{ root: HTMLElement; repo: MarkdownTendRepository; port: MemoryVaultPort }> {
    const port = new MemoryVaultPort({ [INBOX]: TASKS, ...extraFiles });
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
      initialView: 'week',
      attention: false,
    });
    await flush();
    return { root: shell.root, repo, port };
  }

  it('顶部周度汇总栏与 7 日双条对比条', async () => {
    const { root } = await mountWeek();
    const loop = root.querySelector<HTMLElement>('[data-tend-week-loop]')!;
    expect(loop).not.toBeNull();
    expect(loop.getAttribute('data-tend-week-plan')).toBe('180');
    expect(loop.getAttribute('data-tend-week-actual')).toBe('105');
    expect(loop.getAttribute('data-tend-week-rate')).toBe('58');
    expect(loop.querySelector('[data-tend-week-summary]')?.textContent).toContain('计划 3.0h');
    expect(loop.querySelector('[data-tend-week-summary]')?.textContent).toContain('完成率 58%');
    expect(root.querySelectorAll('[data-tend-week-planactual]')).toHaveLength(7);
    const todayBar = root.querySelector<HTMLElement>(`[data-tend-week-planactual="${TODAY}"]`)!;
    expect(todayBar.getAttribute('data-tend-week-status')).toBe('behind');
    expect(todayBar.getAttribute('title')).toContain('计划 1.0h');
    expect(todayBar.getAttribute('title')).toContain('实际 0.8h');
  });

  it('每日小结 Enter / 失焦保存并安全写回，Esc 取消，空串清空', async () => {
    const initialSummary = '# 保留标题\n- 2026-11-10: 原有内容\n';
    const { root, port } = await mountWeek({ 'Tend/每日小结.md': initialSummary });
    const note = root.querySelector<HTMLElement>(`[data-tend-week-note="${TODAY}"]`)!;
    note.textContent = '今天完成评审';
    note.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(port.peek('Tend/每日小结.md')).toContain('# 保留标题');
    expect(port.peek('Tend/每日小结.md')).toContain('- 2026-11-10: 原有内容');
    expect(port.peek('Tend/每日小结.md')).toContain(`- ${TODAY}: 今天完成评审`);

    const note2 = root.querySelector<HTMLElement>(`[data-tend-week-note="${TODAY}"]`)!;
    expect(note2.textContent).toBe('今天完成评审');
    note2.textContent = '这次不保存';
    note2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(note2.textContent).toBe('今天完成评审');
    expect(port.peek('Tend/每日小结.md')).not.toContain('这次不保存');

    note2.textContent = '';
    note2.dispatchEvent(new Event('blur'));
    await flush();
    expect(port.peek('Tend/每日小结.md')).not.toContain(`- ${TODAY}:`);
    expect(port.peek('Tend/每日小结.md')).toContain('# 保留标题');
  });
});
