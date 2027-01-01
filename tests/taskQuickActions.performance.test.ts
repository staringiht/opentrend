// @vitest-environment jsdom
/**
 * 0.8.0 回归：大行数 attach 不再触发 O(N²) SVG 解析 / 图标替换；
 * reset() 清空旧 binding；updateTimerBindings() 只更新状态变化的行。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../src/model/types';
import type { FocusTimerController } from '../src/ui/focusTimer';
import type { TendRepository } from '../src/model/repository';
import { createTaskQuickActionsController } from '../src/ui/taskQuickActions';

function task(id: string): Task {
  return {
    id,
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${id}`,
    line: 0,
    title: id,
    status: 'open',
    tags: [],
  };
}

interface FakeTimer {
  controller: FocusTimerController;
  set(taskId: string | undefined, running?: boolean): void;
}

function createFakeTimer(initial?: { taskId: string; running?: boolean }): FakeTimer {
  let activeId = initial?.taskId;
  let running = initial?.running ?? false;
  const listeners = new Set<() => void>();
  const controller = {
    isActive(id?: string): boolean {
      return id !== undefined && id === activeId;
    },
    isRunning(id?: string): boolean {
      return id !== undefined && id === activeId && running;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle(next: { id: string }): void {
      activeId = next.id;
      running = true;
      for (const listener of listeners) listener();
    },
  } as unknown as FocusTimerController;
  return {
    controller,
    set(nextId, nextRunning = true): void {
      activeId = nextId;
      running = nextRunning;
      for (const listener of listeners) listener();
    },
  };
}

function fakeRepository(): TendRepository {
  return {
    updateTask: async () => task('x'),
  } as unknown as TendRepository;
}

function freshDoc(): Document {
  return document.implementation.createHTMLDocument('quick-actions-test');
}

function rowIn(doc: Document): HTMLElement {
  const row = doc.createElement('div');
  doc.body.appendChild(row);
  return row;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('0.8.0 任务快捷操作性能回归', () => {
  it.each([400, 1000])('%i 行 attach：解析次数受唯一图标数约束，且不逐行重复写图标', (count) => {
    const doc = freshDoc();
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    let timerIconWrites = 0;
    const replaceSpy = vi
      .spyOn(Element.prototype, 'replaceChildren')
      .mockImplementation(function (this: Element, ...nodes: (Node | string)[]): void {
        if (
          this instanceof HTMLButtonElement &&
          this.getAttribute('data-tend-action') === 'timer'
        ) {
          timerIconWrites += 1;
        }
        while (this.firstChild) this.removeChild(this.firstChild);
        for (const node of nodes) {
          this.appendChild(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node);
        }
      });

    try {
      const timer = createFakeTimer();
      const controller = createTaskQuickActionsController({
        doc,
        repository: fakeRepository(),
        focusTimer: timer.controller,
      });
      for (let i = 0; i < count; i += 1) {
        controller.attach(rowIn(doc), task(`t-${i}`));
      }
      // 四个静态图标（日期 / 象限 / 项目 / 播放）每个文档每个字符串只解析一次。
      expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(4);
      expect(parseSpy.mock.calls.length).toBeLessThan(count);
      // 每行只初始化自己的计时按钮一次；旧实现会在每次 attach 时重写所有旧行。
      expect(timerIconWrites).toBe(count);
      controller.destroy();
    } finally {
      replaceSpy.mockRestore();
    }
  });

  it('reset() 清空旧 binding 并关闭已打开的子菜单', () => {
    const doc = freshDoc();
    const timer = createFakeTimer();
    const controller = createTaskQuickActionsController({
      doc,
      repository: fakeRepository(),
      focusTimer: timer.controller,
    });
    const row = rowIn(doc);
    controller.attach(row, task('a'));
    const timerButton = row.querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!;
    const originalIcon = timerButton.firstElementChild;
    const originalLabel = timerButton.getAttribute('aria-label');

    row.querySelector<HTMLButtonElement>('[data-tend-action="date"]')!.click();
    expect(row.querySelector('.tend-action-menu')).not.toBeNull();
    expect(row.classList.contains('tend-task-actions-open')).toBe(true);

    controller.reset();
    expect(row.querySelector('.tend-action-menu')).toBeNull();
    expect(row.classList.contains('tend-task-actions-open')).toBe(false);

    // binding 已被清空：后续计时状态变化不再触碰旧行按钮。
    timer.set('a', true);
    expect(timerButton.firstElementChild).toBe(originalIcon);
    expect(timerButton.getAttribute('aria-label')).toBe(originalLabel);
    controller.destroy();
  });

  it('updateTimerBindings() 只替换 active 状态变化的行图标，并剔除断开连接的 binding', () => {
    const doc = freshDoc();
    const timer = createFakeTimer();
    const controller = createTaskQuickActionsController({
      doc,
      repository: fakeRepository(),
      focusTimer: timer.controller,
    });
    const rowA = rowIn(doc);
    const rowB = rowIn(doc);
    controller.attach(rowA, task('a'));
    controller.attach(rowB, task('b'));
    const buttonA = rowA.querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!;
    const buttonB = rowB.querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!;
    const iconA0 = buttonA.firstElementChild;
    const iconB0 = buttonB.firstElementChild;

    timer.set('a', true);
    expect(buttonA.firstElementChild).not.toBe(iconA0);
    expect(buttonB.firstElementChild).toBe(iconB0);
    expect(buttonA.classList.contains('tend-on')).toBe(true);
    expect(buttonA.classList.contains('is-running')).toBe(true);
    expect(buttonB.classList.contains('tend-on')).toBe(false);

    // active 不变、仅 running 变化时不替换图标；class 照常同步。
    const iconA1 = buttonA.firstElementChild;
    timer.set('a', false);
    expect(buttonA.firstElementChild).toBe(iconA1);
    expect(buttonA.classList.contains('tend-on')).toBe(true);
    expect(buttonA.classList.contains('is-running')).toBe(false);

    // 断开连接的行在下次同步时被剔除；重新挂回也不会被旧 binding 更新。
    rowB.remove();
    const labelB = buttonB.getAttribute('aria-label');
    timer.set('a', true);
    doc.body.appendChild(rowB);
    timer.set('b', true);
    expect(buttonB.getAttribute('aria-label')).toBe(labelB);
    expect(buttonB.classList.contains('tend-on')).toBe(false);
    controller.destroy();
  });

  it('先 attach 再挂进列表的行不会被当成旧行剔除，计时状态仍会同步', () => {
    const doc = freshDoc();
    const timer = createFakeTimer();
    const controller = createTaskQuickActionsController({
      doc,
      repository: fakeRepository(),
      focusTimer: timer.controller,
    });
    // 视图的真实顺序：先构建行并 attach，之后才 appendChild 到列表。
    const row = doc.createElement('div');
    controller.attach(row, task('late'));
    // 挂载前发生一次计时同步（例如其它行触发），不能把这行剔除。
    timer.set(undefined, false);
    doc.body.appendChild(row);
    const button = row.querySelector<HTMLButtonElement>('[data-tend-action="timer"]')!;
    timer.set('late', true);
    expect(button.classList.contains('tend-on')).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');

    // 连接过之后再移除，才按旧行剔除。
    row.remove();
    timer.set(undefined, false);
    doc.body.appendChild(row);
    // 移除前这行是 active；若旧 binding 仍在，这次关闭会把 tend-on 去掉。
    timer.set(undefined, false);
    expect(button.classList.contains('tend-on')).toBe(true);
    controller.destroy();
  });
});
