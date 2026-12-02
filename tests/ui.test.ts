// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClock, formatClock } from '../src/ui/clock';
import { createToast } from '../src/ui/toast';
import { closeAllModals, confirmDialog, openModal } from '../src/ui/modal';
import { mountStatsChips } from '../src/ui/stats';
import type { TendRepository } from '../src/model/repository';
import type { Note, Project, Task } from '../src/model/types';

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('全局时钟（F-09）', () => {
  it('订阅时立即回调一次，之后按间隔 tick', () => {
    vi.useFakeTimers();
    let current = new Date(2026, 2, 4, 9, 0, 0);
    const clock = createClock({ now: () => current, intervalMs: 1000 });
    const seen: string[] = [];
    const off = clock.subscribe((now) => seen.push(formatClock(now)));
    expect(seen).toEqual(['09:00:00']);

    current = new Date(2026, 2, 4, 9, 0, 1);
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(['09:00:00', '09:00:01']);

    off();
    current = new Date(2026, 2, 4, 9, 0, 2);
    vi.advanceTimersByTime(3000);
    expect(seen).toHaveLength(2);
    clock.dispose();
  });

  it('多个订阅共用一个定时器，最后一个退订后停表', () => {
    vi.useFakeTimers();
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clock = createClock({ now: () => new Date(2026, 2, 4, 9, 0, 0), intervalMs: 1000 });
    const a = clock.subscribe(() => undefined);
    const b = clock.subscribe(() => undefined);
    expect(setSpy).toHaveBeenCalledTimes(1);
    a();
    expect(vi.getTimerCount()).toBe(1);
    b();
    expect(vi.getTimerCount()).toBe(0);
    clock.dispose();
  });

  it('dispose 后不再触发回调，重复订阅安全', () => {
    vi.useFakeTimers();
    const clock = createClock({ now: () => new Date(), intervalMs: 1000 });
    let calls = 0;
    clock.subscribe(() => calls++);
    expect(calls).toBe(1);
    clock.dispose();
    vi.advanceTimersByTime(5000);
    expect(calls).toBe(1);
    const off = clock.subscribe(() => calls++);
    off();
    expect(calls).toBe(1);
  });

  it('单个监听器抛错不影响其它监听器', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const clock = createClock({ now: () => new Date(), intervalMs: 1000 });
    let reached = 0;
    clock.subscribe(() => {
      throw new Error('boom');
    });
    clock.subscribe(() => reached++);
    expect(reached).toBe(1);
    clock.dispose();
  });
});

describe('Toast（F-11）', () => {
  it('显示在宿主内、可被新消息覆盖、超时后隐藏', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    host.className = 'tend-root';
    document.body.appendChild(host);
    const toast = createToast({ container: host, durationMs: 400 });

    toast.show('已保存');
    const element = host.querySelector<HTMLElement>('.tend-toast');
    expect(element).not.toBeNull();
    expect(element!.textContent).toBe('已保存');
    expect(element!.hidden).toBe(false);

    toast.show('已删除');
    expect(host.querySelectorAll('.tend-toast')).toHaveLength(1);
    expect(element!.textContent).toBe('已删除');

    vi.advanceTimersByTime(400 + 200);
    expect(element!.hidden).toBe(true);
    toast.destroy();
    expect(host.querySelector('.tend-toast')).toBeNull();
  });

  it('destroy 清掉定时器，不会再往宿主里插节点', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    const toast = createToast({ container: host, durationMs: 100 });
    toast.show('x');
    toast.destroy();
    vi.advanceTimersByTime(1000);
    expect(host.querySelector('.tend-toast')).toBeNull();
  });
});

describe('通用模态与确认框（F-12）', () => {
  it('渲染标题 / 内容 / 按钮，点主按钮后关闭并回调', async () => {
    const host = document.createElement('div');
    host.className = 'tend-root';
    document.body.appendChild(host);
    const onClick = vi.fn();
    const onClose = vi.fn();
    const body = document.createElement('p');
    body.textContent = '内容';

    const handle = openModal({
      container: host,
      title: '新建便签',
      body,
      buttons: [
        { label: '取消' },
        { label: '创建', primary: true, onClick },
      ],
      onClose,
    });

    expect(handle.isOpen).toBe(true);
    expect(host.querySelector('.tend-modal-title')?.textContent).toBe('新建便签');
    expect(host.querySelector('.tend-modal-body')?.textContent).toBe('内容');
    const primary = host.querySelector<HTMLElement>('.tend-modal-btn-primary');
    expect(primary).not.toBeNull();
    expect(primary?.tagName).toBe('BUTTON');
    expect(primary?.textContent).toBe('创建');
    primary!.click();
    await Promise.resolve();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(handle.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.tend-modal')).toBeNull();
  });

  it('点遮罩与 Esc 都关闭；点卡片内部不关', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const first = openModal({ container: host, title: 'A', body: document.createElement('div') });
    const overlay = first.root;
    first.card.click();
    expect(first.isOpen).toBe(true);
    overlay.click();
    expect(first.isOpen).toBe(false);

    const second = openModal({ container: host, title: 'B' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(second.isOpen).toBe(false);
  });

  it('按钮回调返回 false 时保持打开（表单校验失败）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = openModal({
      container: host,
      title: '校验',
      buttons: [{ label: '提交', primary: true, onClick: () => false }],
    });
    handle.card.querySelector<HTMLElement>('.tend-modal-btn-primary')!.click();
    await Promise.resolve();
    expect(handle.isOpen).toBe(true);
    handle.close();
  });

  it('确认框：确认返回 true，取消 / 遮罩返回 false', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const yes = confirmDialog({ container: host, message: '删除？', danger: true });
    expect(host.querySelector('.tend-modal-btn-danger')?.textContent?.includes('确认')).toBe(true);
    host.querySelector<HTMLElement>('.tend-modal-btn-danger')!.click();
    await expect(yes).resolves.toBe(true);

    const no = confirmDialog({ container: host, message: '删除？' });
    host.querySelector<HTMLElement>('.tend-modal-btn')!.click();
    await expect(no).resolves.toBe(false);

    const dismiss = confirmDialog({ container: host, message: '删除？' });
    host.querySelector<HTMLElement>('.tend-modal')!.click();
    await expect(dismiss).resolves.toBe(false);
  });
});


describe('统计胶囊（F-06）', () => {
  function fakeRepository(initial: {
    tasks?: Task[];
    notes?: Note[];
    projects?: Project[];
  }): TendRepository & { emit(): void } {
    const state = {
      tasks: initial.tasks ?? [],
      notes: initial.notes ?? [],
      projects: initial.projects ?? [],
    };
    const listeners = new Set<(change: unknown) => void>();
    const notFound = async () => {
      throw new Error('not used');
    };
    return {
      listTasks: async () => state.tasks,
      listNotes: async () => state.notes,
      listProjects: async () => state.projects,
      getTask: notFound,
      createTask: notFound,
      updateTask: notFound,
      deleteTask: notFound,
      getNote: notFound,
      createNote: notFound,
      updateNote: notFound,
      deleteNote: notFound,
      getProject: notFound,
      createProject: notFound,
      updateProject: notFound,
      deleteProject: notFound,
      listRecurrenceRules: async () => [],
      getRecurrenceRule: notFound,
      createRecurrenceRule: notFound,
      updateRecurrenceRule: notFound,
      deleteRecurrenceRule: notFound,
      listGoals: async () => [],
      getGoal: notFound,
      createGoal: notFound,
      updateGoal: notFound,
      deleteGoal: notFound,
      onChange(listener: (change: unknown) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      emit() {
        for (const listener of listeners) listener({ entity: 'note', type: 'create', id: 'x' });
      },
    } as unknown as TendRepository & { emit(): void };
  }

  const task = (id: string, partial: Partial<Task> = {}): Task => ({
    id,
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] x',
    line: 0,
    title: id,
    status: 'open',
    tags: [],
    ...partial,
  });

  it('五项数字来自仓库，0 值也显示；点击跳对应视图并给反馈', async () => {
    const repository = fakeRepository({
      tasks: [task('a', { dueDate: '2026-03-04' }), task('b')],
      notes: [{ id: 'n', filePath: 'x', content: '', date: '', startTime: '09:00', durationMinutes: 30 }],
      projects: [
        { id: 'p', filePath: 'p', name: 'p', slug: 'p', status: 'active' },
        { id: 'q', filePath: 'q', name: 'q', slug: 'q', status: 'closed' },
      ],
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const visited: string[] = [];
    const toasts: string[] = [];
    const chips = mountStatsChips(host, {
      repository,
      navigate: (view) => visited.push(view),
      toast: (message) => toasts.push(message),
      now: () => new Date(2026, 2, 4, 9, 0, 0),
    });
    await chips.refresh();

    const values = [...host.querySelectorAll<HTMLElement>('.tend-chip b')].map((el) => el.textContent);
    expect(values).toEqual(['1', '2', '1', '1', '0']);
    expect(host.querySelectorAll('.tend-chip')).toHaveLength(5);
    // 「收藏」是真实字段（frontmatter 的 starred），不再是刻意不做的占位。
    expect(host.textContent).toContain('收藏');
    // 「更多」属于原型工作台入口，仍然不做。
    expect(host.textContent).not.toContain('更多');

    host.querySelectorAll<HTMLElement>('.tend-chip')[0].click();
    host.querySelectorAll<HTMLElement>('.tend-chip')[3].click();
    host.querySelectorAll<HTMLElement>('.tend-chip')[4].click();
    expect(visited).toEqual(['home', 'day', 'todo']);
    expect(toasts[0]).toContain('便签');
    expect(toasts[2]).toContain('收藏');

    chips.destroy();
    repository.emit();
    expect(host.querySelectorAll('.tend-chip')).toHaveLength(0);
  });

  it('仓库变更后自动重算，且并发变更合并成有限次刷新', async () => {
    const repository = fakeRepository({ tasks: [task('a')] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const chips = mountStatsChips(host, {
      repository,
      navigate: () => undefined,
      now: () => new Date(2026, 2, 4, 9, 0, 0),
    });
    await chips.refresh();
    expect(host.querySelector('[data-tend-chip="openTasks"] b')?.textContent).toBe('1');

    (repository as unknown as { listTasks: () => Promise<Task[]> }).listTasks = async () => [
      task('a'),
      task('b'),
    ];
    repository.emit();
    repository.emit();
    repository.emit();
    await chips.refresh();
    expect(host.querySelector('[data-tend-chip="openTasks"] b')?.textContent).toBe('2');
    chips.destroy();
  });
});
