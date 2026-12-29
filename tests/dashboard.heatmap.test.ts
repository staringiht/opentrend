// @vitest-environment jsdom
/**
 * 0.7.7 每日投入热力图：纯计算、视图交互、响应式与样式隔离。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { Note, Task } from '../src/model/types';
import {
  DAILY_HEATMAP_CELL_PX,
  DAILY_HEATMAP_GAP_PX,
  DAILY_HEATMAP_MAX_WEEKS,
  DAILY_HEATMAP_MIN_WEEKS,
  buildDailyHeatmap,
  computeHeatmapMonthLabels,
  computeHeatmapWeeks,
  dailyInvestmentLevel,
  dailyInvestmentScore,
} from '../src/model/dashboard';

const NOW = new Date(2026, 11, 15, 9, 30, 0);
const TODAY = '2026-12-15';

function makeTask(partial: Partial<Task> & { id: string }): Task {
  return {
    filePath: 'Tend/任务/热力图.md',
    raw: '- [ ] task',
    line: 0,
    title: '任务',
    status: 'open',
    tags: [],
    ...partial,
  };
}

function makeNote(partial: Partial<Note> & { id: string }): Note {
  return {
    filePath: `Tend/便签/${partial.id}.md`,
    content: '便签标题',
    date: TODAY,
    startTime: '09:00',
    durationMinutes: 30,
    ...partial,
  };
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  trigger(): void {
    this.callback([], this);
  }
}

function installFakeResizeObserver(): () => void {
  FakeResizeObserver.instances = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: FakeResizeObserver,
  });
  return () => {
    if (original) Object.defineProperty(globalThis, 'ResizeObserver', original);
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  };
}

const TASK_FILE = `# 热力图

- [x] 今日任务甲 #Q1 ✅ 2026-12-15
- [x] 今日任务乙 #Q2 ✅ 2026-12-15
- [x] 昨日任务一 #Q1 ✅ 2026-12-14
- [x] 昨日任务二 #Q1 ✅ 2026-12-14
- [x] 昨日任务三 #Q1 ✅ 2026-12-14
- [x] 昨日任务四 #Q1 ✅ 2026-12-14
- [ ] 未完成任务 #Q3
`;

const NOTE_TODAY = `---
tend: note
date: 2026-12-15
start: 08:40
duration: 45
color: sand
---

今日便签标题
正文内容
`;

const NOTE_ONLY_DAY = `---
tend: note
date: 2026-12-13
start: 10:00
duration: 30
---

只有便签的一天
`;

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.7.7' };
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: null as never,
    getVersion: () => '0.7.7',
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

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}

async function mountHeatmap(): Promise<{ root: HTMLElement }> {
  const port = new MemoryVaultPort({
    'Tend/任务/热力图.md': TASK_FILE,
    'Tend/便签/2026-12-15-0840.md': NOTE_TODAY,
    'Tend/便签/2026-12-13-1000.md': NOTE_ONLY_DAY,
  });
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
    initialView: 'dashboard',
    attention: false,
  });
  await flush();
  return { root: shell.root };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('每日投入热力图纯计算', () => {
  it('常量与分数 / 等级边界', () => {
    expect(DAILY_HEATMAP_MIN_WEEKS).toBe(16);
    expect(DAILY_HEATMAP_MAX_WEEKS).toBe(52);
    expect(DAILY_HEATMAP_CELL_PX).toBe(13);
    expect(DAILY_HEATMAP_GAP_PX).toBe(3);

    expect(dailyInvestmentScore(0, 1)).toBe(0.5);
    expect(dailyInvestmentScore(0, 2)).toBe(1);
    expect(dailyInvestmentScore(0, 9)).toBe(1);
    expect(dailyInvestmentScore(3, 2)).toBe(4);
    expect(dailyInvestmentScore(2, 0)).toBe(2);

    expect(dailyInvestmentLevel(0)).toBe(0);
    expect(dailyInvestmentLevel(dailyInvestmentScore(0, 1))).toBe(1);
    expect(dailyInvestmentLevel(dailyInvestmentScore(0, 2))).toBe(1);
    expect(dailyInvestmentLevel(dailyInvestmentScore(1, 0))).toBe(1);
    expect(dailyInvestmentLevel(dailyInvestmentScore(2, 0))).toBe(2);
    expect(dailyInvestmentLevel(dailyInvestmentScore(3, 0))).toBe(2);
    expect(dailyInvestmentLevel(dailyInvestmentScore(4, 0))).toBe(3);
    expect(dailyInvestmentLevel(dailyInvestmentScore(5, 0))).toBe(3);
    expect(dailyInvestmentLevel(dailyInvestmentScore(5, 1))).toBe(4);
    expect(dailyInvestmentLevel(dailyInvestmentScore(6, 0))).toBe(4);
  });

  it('computeHeatmapWeeks 夹在 16–52 周', () => {
    expect(computeHeatmapWeeks(0)).toBe(16);
    expect(computeHeatmapWeeks(-50)).toBe(16);
    expect(computeHeatmapWeeks(Number.NaN)).toBe(16);
    expect(computeHeatmapWeeks(100)).toBe(16);
    expect(computeHeatmapWeeks(692)).toBe(Math.floor((692 + 3 + 0.01) / 16));
    expect(computeHeatmapWeeks(5000)).toBe(52);
    expect(computeHeatmapWeeks(400, 10, 5, 4, 20)).toBe(20);
    expect(computeHeatmapWeeks(0, 10, 5, 4, 20)).toBe(4);
  });

  it('computeHeatmapMonthLabels 相邻标签至少间隔 2 列', () => {
    expect(
      computeHeatmapMonthLabels([
        { col: 0, month: 11 },
        { col: 1, month: 12 },
        { col: 2, month: 1 },
        { col: 4, month: 2 },
        { col: 5, month: 3 },
      ]),
    ).toEqual([null, 12, null, 2, null]);

    expect(
      computeHeatmapMonthLabels([
        { col: 0, month: 10 },
        { col: 2, month: 11 },
        { col: 3, month: null },
      ]),
    ).toEqual([10, 11, null]);

    // 每个可见标签列差都 >= 2
    const columns = Array.from({ length: 20 }, (_, col) => ({
      col,
      month: col % 2 === 0 ? (col % 12) + 1 : null,
    }));
    const labels = computeHeatmapMonthLabels(columns);
    const visible = labels
      .map((month, index) => (month === null ? -1 : index))
      .filter((index) => index >= 0);
    for (let i = 1; i < visible.length; i++) {
      expect(visible[i] - visible[i - 1]).toBeGreaterThanOrEqual(2);
    }
  });

  it('buildDailyHeatmap 聚合任务完成日与便签日期，限制 3 条并给出 totalItems', () => {
    const tasks = [
      ...Array.from({ length: 3 }, (_, index) =>
        makeTask({
          id: `t${index}`,
          title: `今日任务 ${index + 1}`,
          status: 'done',
          completedAt: TODAY,
        }),
      ),
      makeTask({
        id: 'y1',
        title: '昨日完成',
        status: 'done',
        completedAt: '2026-12-14T12:00:00',
      }),
      makeTask({
        id: 'open',
        title: '未完成任务',
        status: 'open',
        completedAt: TODAY,
      }),
    ];
    const notes = [
      makeNote({ id: 'n1', content: '便签一', date: TODAY, startTime: '08:00' }),
      makeNote({ id: 'n2', content: '便签二', date: TODAY, startTime: '09:00' }),
    ];
    const data = buildDailyHeatmap(tasks, notes, NOW, 16);
    expect(data.weeks).toBe(16);
    expect(data.today).toBe(TODAY);
    expect(data.days).toHaveLength(16 * 7);
    expect(data.days[0].col).toBe(0);
    expect(data.days[0].row).toBe(0);
    expect(new Date(`${data.startDate}T00:00:00Z`).getUTCDay()).toBe(1);

    const today = data.days.find((day) => day.date === TODAY)!;
    expect(today.isToday).toBe(true);
    expect(today.isFuture).toBe(false);
    expect(today.completedCount).toBe(3);
    expect(today.noteCount).toBe(2);
    expect(today.score).toBe(4);
    expect(today.level).toBe(3);
    expect(today.totalItems).toBe(5);
    expect(today.items).toHaveLength(3);
    expect(today.items.map((item) => item.kind)).toEqual(['task', 'task', 'task']);
    expect(today.items[0].title).toBe('今日任务 1');

    const yesterday = data.days.find((day) => day.date === '2026-12-14')!;
    expect(yesterday.completedCount).toBe(1);
    expect(yesterday.items).toEqual([{ title: '昨日完成', kind: 'task' }]);

    const future = data.days.find((day) => day.date === '2026-12-16')!;
    expect(future.isFuture).toBe(true);
    expect(future.completedCount).toBe(0);
    expect(future.level).toBe(0);

    const empty = data.days.find((day) => day.date === '2026-12-10')!;
    expect(empty.totalItems).toBe(0);
    expect(empty.items).toEqual([]);

    // 周数越界会夹紧
    expect(buildDailyHeatmap([], [], NOW, 2).weeks).toBe(16);
    expect(buildDailyHeatmap([], [], NOW, 999).weeks).toBe(52);
  });

  it('仅有便签的日子也会亮起 1 级；月份标签覆盖跨年列', () => {
    const notes = [
      makeNote({ id: 'n1', content: '一', date: '2026-12-28' }),
      makeNote({ id: 'n2', content: '二', date: '2026-12-28' }),
    ];
    const data = buildDailyHeatmap([], notes, new Date(2026, 11, 29, 9, 0, 0), 20);
    const noteDay = data.days.find((day) => day.date === '2026-12-28')!;
    expect(noteDay.completedCount).toBe(0);
    expect(noteDay.noteCount).toBe(2);
    expect(noteDay.score).toBe(1);
    expect(noteDay.level).toBe(1);
    expect(data.months.some((month) => month === 1)).toBe(true);
    expect(data.months).toEqual(data.monthLabels);
  });
});

describe('每日投入热力图视图与交互', () => {
  it('热力图位于格言之后、完成度之前，结构完整且今天格高亮', async () => {
    const { root } = await mountHeatmap();
    const hello = root.querySelector<HTMLElement>('.home-hello')!;
    expect(hello).not.toBeNull();
    const children = [...hello.children].map((child) =>
      child.classList.contains('home-motto')
        ? 'motto'
        : child.classList.contains('tend-dash-hm')
          ? 'heatmap'
          : child.classList.contains('home-progress')
            ? 'progress'
            : child.classList.contains('home-focus')
              ? 'focus'
              : child.className,
    );
    expect(children.indexOf('motto')).toBeLessThan(children.indexOf('heatmap'));
    expect(children.indexOf('heatmap')).toBeLessThan(children.indexOf('progress'));
    expect(children.indexOf('progress')).toBeLessThan(children.indexOf('focus'));

    const hm = root.querySelector<HTMLElement>('.tend-dash-hm')!;
    expect(hm.getAttribute('aria-label')).toBe('每日投入热力图');
    expect(hm.querySelector('.tend-dash-hm-title')?.textContent).toBe('每日投入热力图');
    expect(hm.querySelectorAll('.tend-dash-hm-legend i')).toHaveLength(5);
    const plot = hm.querySelector<HTMLElement>('.tend-dash-hm-plot')!;
    expect(plot.style.getPropertyValue('--tend-hm-weeks')).toBe('16');
    const weekdays = [...hm.querySelectorAll('.tend-dash-hm-wdays span')];
    expect(weekdays).toHaveLength(7);
    expect(weekdays.map((span) => span.textContent)).toEqual(['', '二', '', '四', '', '六', '']);
    const grid = hm.querySelector<HTMLElement>('.tend-dash-hm-grid')!;
    expect(grid.getAttribute('role')).toBe('grid');
    const cells = [...grid.querySelectorAll<HTMLButtonElement>('.tend-dash-hm-cell')];
    expect(cells).toHaveLength(16 * 7);
    expect(cells.every((cell) => cell.style.gridColumn === '' && cell.style.gridRow === '')).toBe(
      true,
    );

    const todayCell = grid.querySelector<HTMLButtonElement>(
      `.tend-dash-hm-cell[data-date="${TODAY}"]`,
    )!;
    expect(todayCell.classList.contains('is-today')).toBe(true);
    expect(todayCell.classList.contains('tend-dash-hm-lv2')).toBe(true);
    expect(todayCell.getAttribute('aria-pressed')).toBe('false');
    expect(todayCell.getAttribute('aria-label')).toContain('2026-12-15');
    expect(todayCell.getAttribute('aria-label')).toContain('完成 2 项任务');
    expect(todayCell.getAttribute('aria-label')).toContain('1 条便签');

    const noteOnlyCell = grid.querySelector<HTMLButtonElement>(
      '.tend-dash-hm-cell[data-date="2026-12-13"]',
    )!;
    expect(noteOnlyCell.classList.contains('tend-dash-hm-lv1')).toBe(true);

    const futureCell = grid.querySelector<HTMLButtonElement>(
      '.tend-dash-hm-cell.is-future',
    )!;
    expect(futureCell).not.toBeNull();
    expect(futureCell.disabled).toBe(true);
    expect(futureCell.getAttribute('aria-hidden')).toBe('true');
    expect(futureCell.getAttribute('data-date')).toBeNull();
    expect(futureCell.tabIndex).toBe(-1);
  });

  it('悬停显示浮层，点击固定 / 再点取消，离开后恢复固定态，空白处与 Esc 关闭', async () => {
    const { root } = await mountHeatmap();
    const tooltip = root.querySelector<HTMLElement>('.tend-dash-tooltip')!;
    const todayCell = root.querySelector<HTMLElement>(
      `.tend-dash-hm-cell[data-date="${TODAY}"]`,
    )!;

    todayCell.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.classList.contains('is-pinned')).toBe(false);
    expect(tooltip.textContent).toContain('2026-12-15');
    expect(tooltip.textContent).toContain('周二');
    expect(tooltip.textContent).toContain('完成 2 项任务 · 1 条便签');
    const items = [...tooltip.querySelectorAll('.tend-dash-tip-list li')].map(
      (li) => li.textContent,
    );
    expect(items).toEqual(['今日任务甲', '今日任务乙', '今日便签标题（便签）']);

    todayCell.click();
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.classList.contains('is-pinned')).toBe(true);
    expect(todayCell.classList.contains('is-selected')).toBe(true);
    expect(todayCell.getAttribute('aria-pressed')).toBe('true');
    expect(tooltip.textContent).toContain('已固定');

    todayCell.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.classList.contains('is-pinned')).toBe(true);

    const yesterdayCell = root.querySelector<HTMLElement>(
      '.tend-dash-hm-cell[data-date="2026-12-14"]',
    )!;
    yesterdayCell.click();
    expect(yesterdayCell.classList.contains('is-selected')).toBe(true);
    expect(todayCell.classList.contains('is-selected')).toBe(false);
    expect(todayCell.getAttribute('aria-pressed')).toBe('false');
    expect(tooltip.textContent).toContain('还有 1 条');

    // 点另一格后离开，恢复被固定格的浮层
    yesterdayCell.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.textContent).toContain('昨日任务一');

    // 再次点击同一格取消
    yesterdayCell.click();
    expect(yesterdayCell.classList.contains('is-selected')).toBe(false);
    expect(tooltip.hidden).toBe(true);
    expect(tooltip.classList.contains('is-pinned')).toBe(false);

    // 空白处点击关闭
    todayCell.click();
    expect(tooltip.classList.contains('is-pinned')).toBe(true);
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(tooltip.hidden).toBe(true);
    expect(todayCell.classList.contains('is-selected')).toBe(false);

    // Esc 关闭
    todayCell.click();
    expect(tooltip.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(tooltip.hidden).toBe(true);
    expect(todayCell.classList.contains('is-selected')).toBe(false);
  });

  it('没有投入记录的日子显示空状态文案', async () => {
    const { root } = await mountHeatmap();
    const tooltip = root.querySelector<HTMLElement>('.tend-dash-tooltip')!;
    const emptyCell = root.querySelector<HTMLElement>(
      '.tend-dash-hm-cell[data-date="2026-12-10"]',
    )!;
    emptyCell.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('这一天没有投入记录');
    emptyCell.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.hidden).toBe(true);
  });

  it('ResizeObserver 按容器宽度重算周数，dispose 时断开', async () => {
    const restoreObserver = installFakeResizeObserver();
    try {
      const { root } = await mountHeatmap();
      expect(FakeResizeObserver.instances).toHaveLength(1);
      const observer = FakeResizeObserver.instances[0];
      const plot = root.querySelector<HTMLElement>('.tend-dash-hm-plot')!;
      expect(observer.observed).toContain(plot);
      expect(observer.disconnected).toBe(false);

      plot.getBoundingClientRect = () =>
        ({
          top: 0,
          left: 0,
          right: 300,
          bottom: 160,
          width: 300,
          height: 160,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });

      observer.trigger();
      const expectedWeeks = computeHeatmapWeeks(300);
      expect(plot.style.getPropertyValue('--tend-hm-weeks')).toBe(String(expectedWeeks));
      expect(root.querySelectorAll('.tend-dash-hm-cell')).toHaveLength(expectedWeeks * 7);

      // 周数不变时不会重建网格
      const firstCell = root.querySelector('.tend-dash-hm-cell');
      observer.trigger();
      expect(root.querySelector('.tend-dash-hm-cell')).toBe(firstCell);

      shell?.destroy();
      shell = null;
      expect(observer.disconnected).toBe(true);
    } finally {
      restoreObserver();
    }
  });

  it('真实 Obsidian setCssStyles 写不了自定义属性时，初始与 resize 仍把周数写到 --tend-hm-weeks', async () => {
    const restoreObserver = installFakeResizeObserver();
    const originalSetCssStyles = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'setCssStyles',
    );
    const originalSetCssProps = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'setCssProps',
    );
    try {
      // 模拟 Obsidian 1.15.1：setCssStyles 走 style[key] = value，自定义属性写不进去；
      // setCssProps 逐项走 style.setProperty，可以正常写入。
      Object.defineProperty(HTMLElement.prototype, 'setCssStyles', {
        configurable: true,
        writable: true,
        value(this: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
          for (const [key, value] of Object.entries(styles)) {
            if (value !== undefined) Reflect.set(this.style, key, value);
          }
        },
      });
      Object.defineProperty(HTMLElement.prototype, 'setCssProps', {
        configurable: true,
        writable: true,
        value(this: HTMLElement, props: Record<string, string>) {
          for (const [key, value] of Object.entries(props)) {
            this.style.setProperty(key, value);
          }
        },
      });

      const { root } = await mountHeatmap();
      const plot = root.querySelector<HTMLElement>('.tend-dash-hm-plot')!;
      const monthRow = root.querySelector<HTMLElement>('.tend-dash-hm-mrow')!;
      expect(plot.style.getPropertyValue('--tend-hm-weeks')).toBe('16');
      expect(monthRow.children).toHaveLength(16);

      plot.getBoundingClientRect = () =>
        ({
          top: 0,
          left: 0,
          right: 300,
          bottom: 160,
          width: 300,
          height: 160,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });

      FakeResizeObserver.instances[0].trigger();
      const expectedWeeks = computeHeatmapWeeks(300);
      expect(plot.style.getPropertyValue('--tend-hm-weeks')).toBe(String(expectedWeeks));
      expect(monthRow.children).toHaveLength(expectedWeeks);
      expect(root.querySelectorAll('.tend-dash-hm-cell')).toHaveLength(expectedWeeks * 7);
    } finally {
      if (originalSetCssStyles) {
        Object.defineProperty(HTMLElement.prototype, 'setCssStyles', originalSetCssStyles);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'setCssStyles');
      }
      if (originalSetCssProps) {
        Object.defineProperty(HTMLElement.prototype, 'setCssProps', originalSetCssProps);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'setCssProps');
      }
      restoreObserver();
    }
  });

  it('positionTip 考虑 fixed containing block 偏移，始终在锚点上方或下方留 8px 间隙', async () => {
    const { root } = await mountHeatmap();
    const tooltip = root.querySelector<HTMLElement>('.tend-dash-tooltip')!;
    const cell = root.querySelector<HTMLElement>(
      `.tend-dash-hm-cell[data-date="${TODAY}"]`,
    )!;
    const cellBox = { left: 500, top: 513.515625, width: 13, height: 13 };
    const rectFor = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    });
    cell.getBoundingClientRect = () => rectFor(cellBox.left, cellBox.top, 13, 13);

    // 复现 QA：宿主 containing block 相对视口偏移 (44, 40)。
    const tipWidth = 207.359375;
    const tipHeight = 136.34375;
    const offsetX = 44;
    const offsetY = 40;
    Object.defineProperty(tooltip, 'offsetWidth', {
      configurable: true,
      get: () => tipWidth,
    });
    Object.defineProperty(tooltip, 'offsetHeight', {
      configurable: true,
      get: () => tipHeight,
    });
    tooltip.getBoundingClientRect = () => {
      const styleLeft = Number.parseFloat(tooltip.style.left) || 0;
      const styleTop = Number.parseFloat(tooltip.style.top) || 0;
      return rectFor(styleLeft + offsetX, styleTop + offsetY, tipWidth, tipHeight);
    };

    cell.click();
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.classList.contains('is-pinned')).toBe(true);
    expect(tooltip.getAttribute('data-placement')).toBe('top');
    let tipRect = tooltip.getBoundingClientRect();
    let cellRect = cell.getBoundingClientRect();
    expect(tipRect.bottom).toBeLessThanOrEqual(cellRect.top - 8 + 1e-6);
    expect(tipRect.top).toBeLessThan(cellRect.top);

    // 再次点击同一单元格可靠关闭固定浮层。
    cell.click();
    expect(tooltip.hidden).toBe(true);
    expect(tooltip.classList.contains('is-pinned')).toBe(false);
    expect(cell.classList.contains('is-selected')).toBe(false);

    // 顶部空间不足时翻转到锚点下方，同样保持 8px 间隙。
    cellBox.top = 30;
    cell.click();
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.getAttribute('data-placement')).toBe('bottom');
    tipRect = tooltip.getBoundingClientRect();
    cellRect = cell.getBoundingClientRect();
    expect(tipRect.top).toBeGreaterThanOrEqual(cellRect.bottom + 8 - 1e-6);
    expect(tipRect.top).toBeGreaterThan(cellRect.bottom);

    // 容器滚动后（锚点进入视口顶部）重新定位，不遗留旧坐标盖住锚点。
    cellBox.top = 513.515625;
    document.dispatchEvent(new Event('scroll'));
    expect(tooltip.getAttribute('data-placement')).toBe('top');
    tipRect = tooltip.getBoundingClientRect();
    cellRect = cell.getBoundingClientRect();
    expect(tipRect.bottom).toBeLessThanOrEqual(cellRect.top - 8 + 1e-6);

    cellBox.top = 12;
    document.dispatchEvent(new Event('scroll'));
    expect(tooltip.getAttribute('data-placement')).toBe('bottom');
    tipRect = tooltip.getBoundingClientRect();
    cellRect = cell.getBoundingClientRect();
    expect(tipRect.top).toBeGreaterThanOrEqual(cellRect.bottom + 8 - 1e-6);

    // 空白处点击 / Esc 继续关闭。
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(tooltip.hidden).toBe(true);
    cell.click();
    expect(tooltip.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(tooltip.hidden).toBe(true);
    expect(cell.classList.contains('is-selected')).toBe(false);
  });
});

describe('每日投入热力图样式守卫', () => {
  const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

  function declarationsFor(selector: string): string {
    const needle = `\n${selector} {`;
    const index = styles.indexOf(needle);
    if (index < 0) return '';
    const start = styles.indexOf('{', index) + 1;
    const end = styles.indexOf('}', start);
    return end < 0 ? '' : styles.slice(start, end);
  }

  it('格子显式 13px 高度、清零最小高度并移除宿主按钮阴影', () => {
    const body = declarationsFor('.tend-root .tend-dash-hm-cell');
    expect(body).not.toBe('');
    expect(body).toMatch(/(?:^|[;\s])width\s*:\s*13px\s*;/);
    expect(body).toMatch(/(?:^|[;\s])height\s*:\s*13px\s*;/);
    expect(body).toMatch(/(?:^|[;\s])min-height\s*:\s*0\s*;/);
    expect(body).toMatch(/(?:^|[;\s])min-width\s*:\s*0\s*;/);
    expect(body).toMatch(/(?:^|[;\s])padding\s*:\s*0\s*;/);
    expect(body).toMatch(/(?:^|[;\s])box-shadow\s*:\s*none\s*;/);
  });

  it('5 级色阶只使用 --tend-life-0..4，且全站无 !important / ui-monospace / display: contents', () => {
    for (let level = 0; level <= 4; level++) {
      const body = declarationsFor(`.tend-root .tend-dash-hm-lv${level}`);
      expect(body, `lv${level}`).toContain(`var(--tend-life-${level})`);
      expect(body).not.toMatch(/#[0-9a-f]{3,8}/i);
    }
    expect(styles).not.toMatch(/!important/i);
    expect(styles).not.toContain('ui-monospace');
    expect(styles).not.toMatch(/display\s*:\s*contents/i);
  });

  it('月份行按周列排布并限制单行，标签固定 grid-row: 1 不会纵向堆叠', () => {
    const monthRow = declarationsFor('.tend-root .tend-dash-hm-mrow');
    expect(monthRow).toMatch(
      /grid-template-columns\s*:\s*repeat\(\s*var\(--tend-hm-weeks,\s*26\)\s*,\s*13px\s*\)/,
    );
    expect(monthRow).toMatch(/(?:^|[;\s])height\s*:\s*13px\s*;/);
    expect(monthRow).toMatch(/(?:^|[;\s])overflow\s*:\s*visible\s*;/);

    const label = declarationsFor('.tend-root .tend-dash-hm-mrow span');
    expect(label).toMatch(/(?:^|[;\s])grid-row\s*:\s*1\s*;/);
    expect(label).toMatch(/(?:^|[;\s])white-space\s*:\s*nowrap\s*;/);

    const grid = declarationsFor('.tend-root .tend-dash-hm-grid');
    expect(grid).toMatch(/repeat\(\s*var\(--tend-hm-weeks,\s*26\)/);
  });

  it('问候卡内边距收紧，固定浮层样式存在', () => {
    expect(
      declarationsFor('.tend-root .home .home-hello'),
    ).toMatch(/padding\s*:\s*18px 22px 16px\s*;/);
    expect(declarationsFor('.tend-root .home .home-motto')).toMatch(
      /margin\s*:\s*8px 0 12px\s*;/,
    );
    expect(declarationsFor('.tend-root .home .home-focus')).toMatch(
      /padding-top\s*:\s*10px\s*;/,
    );
    expect(declarationsFor('.tend-root .home .home-focus-row')).toMatch(
      /padding\s*:\s*5px 0\s*;/,
    );
    const pinned = declarationsFor('.tend-root .tend-dash-tooltip.is-pinned');
    expect(pinned).toContain('pointer-events: auto');
    expect(pinned).toContain('border-color: var(--tend-accent-line)');
  });
});
