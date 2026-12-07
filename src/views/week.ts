/**
 * 周待办（F-44–F-50）。
 *
 * 布局对照 orig-B-topnav.html：标题卡（ISO 周数 + 日期区间 + 本周项数 + 翻页）
 * 下方七列等宽看板；今天列青碧描边 + 渐变底。
 *
 * 与原型刻意不同（原型是桩 / 写死）：
 * - 标题按**真实**的今天所在 ISO 周计算，不锚定 2026-11-09；
 * - 翻到其他周只渲染该周真实任务，跨周占位（F-49 的「例行事项」）不做；
 * - 今天列由真实日期比对高亮，不写死索引；
 * - 卡片颜色不冒充状态，只按象限 / 项目给出可用信息；
 * - 列底 `＋` 打开一个就地快速输入并真正 createTask（`⏳` = 该列日期）；
 * - 卡片可拖到任意列，经 Repository 把 `⏳` 改成目标列日期（支持跨周）。
 */
import type { Project, Quadrant, Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import { parseQuickTask, resolveProject } from '../model/todo';
import {
  addWeeks,
  buildWeek,
  formatWeekCount,
  formatWeekHeading,
  startOfIsoWeek,
  type WeekBoard,
  type WeekColumn,
  type WeekEntry,
} from '../model/week';
import { formatDuration } from '../model/day';
import { todayLocal } from '../storage/date';
import { setIcon } from '../ui/dom';
import {
  openWeeklyReviewNote,
  reviewFailureMessage,
  reviewOutcomeMessage,
} from '../review';
import type { ViewRenderer } from './types';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const QUADRANT_LABEL: Readonly<Record<Quadrant, string>> = {
  Q1: '重要 · 紧急',
  Q2: '重要 · 不紧急',
  Q3: '不重要 · 紧急',
  Q4: '不重要 · 不紧急',
};

/** 渲染周待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;
  const state = {
    /** 当前周的周一（`YYYY-MM-DD`）。 */
    weekStart: startOfIsoWeek(todayLocal(ctx.clock.now())),
    /** 上次渲染时的真实今天，跨天时重画。 */
    today: todayLocal(ctx.clock.now()),
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 正在拖拽的任务 id。 */
    draggingId: null as string | null,
    /** 正在就地输入的那一列（日期）；null 表示没有打开。 */
    addingDate: null as string | null,
    submitting: false,
    loading: false,
    pendingReload: false,
    disposed: false,
  };

  const root = doc.createElement('div');
  root.className = 'tend-week';
  container.appendChild(root);

  // ---- F-44 / F-45 标题 + 翻页 ----
  const head = doc.createElement('section');
  head.className = 'tend-week-head';

  const headText = doc.createElement('div');
  headText.className = 'tend-week-headtext';
  const heading = doc.createElement('h2');
  heading.className = 'tend-week-title';
  const headingRange = doc.createElement('span');
  headingRange.className = 'tend-week-range';
  const meta = doc.createElement('span');
  meta.className = 'tend-week-meta';
  heading.append(headingRange, meta);
  // 原型标题下没有说明行：落列口径收在标题的 title 提示里。
  headText.append(heading);

  const actions = doc.createElement('div');
  actions.className = 'tend-week-actions';

  const prev = navButton('‹', '上一周');
  prev.setAttribute('data-tend-week-prev', '');
  const todayButton = navButton('今天', '回到包含今天的那一周');
  todayButton.setAttribute('data-tend-week-today', '');
  todayButton.classList.add('tend-week-todaybtn');
  const next = navButton('›', '下一周');
  next.setAttribute('data-tend-week-next', '');
  const reviewButton = navButton('回顾', '生成或打开周回顾');
  reviewButton.setAttribute('data-tend-week-review', '');
  reviewButton.classList.add('tend-week-reviewbtn');
  reviewButton.addEventListener('click', () => void openReview());
  actions.append(prev, todayButton, next, reviewButton);

  head.append(headText, actions);

  // ---- F-46 七列看板 ----
  const board = doc.createElement('div');
  board.className = 'tend-week-board';
  board.setAttribute('role', 'list');

  root.append(head, board);

  let toast = (message: string): void => ctx.toast.show(message);

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'tend-week-navbtn';
    button.textContent = label;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  }

  prev.addEventListener('click', () => shiftWeek(-1));
  next.addEventListener('click', () => shiftWeek(1));
  todayButton.addEventListener('click', () => {
    state.addingDate = null;
    state.weekStart = startOfIsoWeek(todayLocal(ctx.clock.now()));
    paint();
  });

  function shiftWeek(delta: number): void {
    state.addingDate = null;
    state.weekStart = addWeeks(state.weekStart, delta);
    paint();
  }

  /** 生成或打开周回顾：用当前显示的 `state.weekStart`，先归一到周一。 */
  async function openReview(): Promise<void> {
    try {
      const outcome = await openWeeklyReviewNote(
        ctx.plugin,
        startOfIsoWeek(state.weekStart),
        state.today,
      );
      toast(reviewOutcomeMessage('week', outcome));
    } catch (error) {
      toast(reviewFailureMessage('week', error));
    }
  }

  // ---- 数据加载 ----

  const refresh = async (): Promise<void> => {
    if (!repository || typeof repository.listTasks !== 'function') return;
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    try {
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      paint();
    } catch (error) {
      if (!state.disposed) toast(`周待办加载失败：${(error as Error).message}`);
    } finally {
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 渲染 ----

  const projectOf = (slug: string | undefined): Project | undefined =>
    slug ? resolveProject(state.projects, slug) : undefined;

  function paint(): void {
    if (state.disposed) return;
    const today = todayLocal(ctx.clock.now());
    state.today = today;
    const data = buildWeek(state.tasks, state.weekStart, today);
    // 外部把周切到了别的日期（时钟跨天 / 仓库刷新）时保持当前周不变，
    // 但周起点由 state 决定，这里只把「今天」重新算一遍。
    ctx.setReviewAnchor?.('week', data.start);
    headingRange.textContent = formatWeekHeading(data);
    heading.setAttribute(
      'aria-label',
      `${formatWeekHeading(data)}，${formatWeekCount(data.total)}`,
    );
    // 落列口径不再单独占一行说明，收成标题的 title 提示。
    heading.setAttribute(
      'title',
      '按计划日（⏳）落列，没有计划日时才用截止日（📅）；两者都没有的任务不出现在看板。',
    );
    meta.textContent = formatWeekCount(data.total);
    root.setAttribute('data-tend-week-start', data.start);
    paintBoard(data);
  }

  function paintBoard(data: WeekBoard): void {
    board.textContent = '';
    for (const column of data.columns) {
      board.appendChild(buildColumn(column));
    }
  }

  function buildColumn(column: WeekColumn): HTMLElement {
    const el = doc.createElement('section');
    el.className = 'tend-week-col';
    el.setAttribute('data-tend-week-col', column.date);
    el.setAttribute('role', 'listitem');
    if (column.isToday) el.classList.add('tend-week-col-today');
    el.setAttribute('aria-label', `${column.weekday} ${column.shortDate}，${column.entries.length} 项`);

    const headEl = doc.createElement('header');
    headEl.className = 'tend-week-colhead';
    // 原型列头是「周X + 日号」，今日列只靠暖底高亮，不插「今天」。
    const day = doc.createElement('b');
    day.className = 'tend-week-colweekday';
    day.textContent = `${column.weekday} ${column.day}`;
    const count = doc.createElement('span');
    count.className = 'tend-week-colcount';
    count.textContent = String(column.entries.length);
    count.setAttribute('data-tend-week-count', column.date);
    headEl.append(day, count);

    const list = doc.createElement('div');
    list.className = 'tend-week-list';
    list.setAttribute('data-tend-week-list', column.date);
    list.setAttribute('role', 'list');

    for (const entry of column.entries) {
      list.appendChild(buildCard(entry, column));
    }

    // 空列留白：原型空列什么都不写（保留 footer 的 ＋）。
    if (!column.entries.length) {
      const empty = doc.createElement('p');
      empty.className = 'tend-week-colempty';
      empty.setAttribute('aria-hidden', 'true');
      list.appendChild(empty);
    }

    const foot = doc.createElement('div');
    foot.className = 'tend-week-foot';
    if (state.addingDate === column.date) {
      foot.appendChild(buildQuickInput(column));
    } else {
      const add = doc.createElement('button');
      add.type = 'button';
      add.className = 'tend-week-add';
      add.setAttribute('data-tend-week-add', column.date);
      add.setAttribute('aria-label', `在 ${column.weekday} ${column.shortDate} 添加任务`);
      add.setAttribute('title', `在 ${column.weekday} ${column.shortDate} 添加任务`);
      // 原型底栏只有一枚「＋」，不带「添加」二字。
      setIcon(add, PLUS_ICON);
      add.addEventListener('click', () => {
        state.addingDate = column.date;
        paint();
        board
          .querySelector<HTMLInputElement>(
            `.tend-week-quickinput[data-tend-week-quick="${column.date}"]`,
          )
          ?.focus();
      });
      foot.appendChild(add);
    }

    el.append(headEl, list, foot);

    // ---- F-50 拖拽改期（支持跨周） ----
    el.addEventListener('dragover', (event) => {
      if (!state.draggingId) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      el.classList.add('tend-week-drop');
    });
    el.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget as Node | null;
      if (related && el.contains(related)) return;
      el.classList.remove('tend-week-drop');
    });
    el.addEventListener('drop', (event) => {
      event.preventDefault();
      el.classList.remove('tend-week-drop');
      let id = state.draggingId;
      try {
        id = event.dataTransfer?.getData('text/plain') || id;
      } catch {
        // dataTransfer 不可用时退回内部拖拽状态
      }
      state.draggingId = null;
      if (id) void moveTask(id, column.date);
    });

    return el;
  }

  /**
   * 事件块：对照原型的左色条卡片 —— 只有标题 +「本周 / 今天」小字。
   * 交互（勾选、拖拽改期）保留；勾选框做成 hover / 键盘聚焦时才显形的叠层，
   * 不把卡片撑成带方框的任务行。象限 / 项目 / 估时 / 截止不再铺成 token，
   * 只留在 title 提示里（信息没丢，版面回到原型）。
   */
  function buildCard(entry: WeekEntry, column: WeekColumn): HTMLElement {
    const task = entry.task;
    const card = doc.createElement('article');
    card.className = 'tend-week-card';
    card.setAttribute('data-tend-week-task', task.id);
    card.setAttribute('data-tend-week-source', entry.source);
    card.setAttribute('role', 'listitem');
    card.setAttribute('draggable', 'true');
    card.tabIndex = 0;
    if (task.status === 'done') card.classList.add('tend-week-card-done');
    if (task.quadrant) card.classList.add(`tend-week-card-${task.quadrant.toLowerCase()}`);

    const top = doc.createElement('div');
    top.className = 'tend-week-cardtop';

    const title = doc.createElement('div');
    title.className = 'tend-week-cardtitle';
    title.textContent = task.title || '（无标题任务）';

    const checkbox = doc.createElement('button');
    checkbox.type = 'button';
    checkbox.className = 'tend-week-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      task.status === 'done' ? `取消完成：${task.title}` : `完成：${task.title}`,
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(task);
    });

    top.append(checkbox, title);

    // 原型事件块第二行：本周 / 今天。
    const when = doc.createElement('div');
    when.className = 'tend-week-cardwhen';
    when.textContent = column.isToday ? '今天' : '本周';

    card.append(top, when);

    // 卡片上的 token 全部收进 title：象限、项目、估时、截止来源、改期提示。
    const hints: string[] = [];
    if (task.quadrant) hints.push(QUADRANT_LABEL[task.quadrant]);
    const project = projectOf(task.projectId);
    if (project || task.projectId) hints.push(`项目：${project?.name ?? task.projectId}`);
    if (task.estimatedMinutes && task.estimatedMinutes > 0) {
      hints.push(`估时 ${formatDuration(task.estimatedMinutes)}`);
    }
    if (entry.source === 'due') hints.push('按截止日（📅）落列');
    card.setAttribute(
      'title',
      [task.title, ...hints, '拖到其他列可改期'].filter(Boolean).join('｜'),
    );

    card.addEventListener('dragstart', (event) => {
      state.draggingId = task.id;
      state.addingDate = null;
      card.classList.add('tend-week-card-dragging');
      try {
        event.dataTransfer?.setData('text/plain', task.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      } catch {
        // jsdom / 老浏览器没有 dataTransfer
      }
    });
    card.addEventListener('dragend', () => {
      state.draggingId = null;
      card.classList.remove('tend-week-card-dragging');
      for (const el of board.querySelectorAll('.tend-week-drop')) {
        el.classList.remove('tend-week-drop');
      }
    });
    card.addEventListener('click', () => {
      if (state.draggingId) return;
      void toggleTask(task);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void toggleTask(task);
      }
    });

    return card;
  }

  // ---- F-48 列底快速添加 ----

  function buildQuickInput(column: WeekColumn): HTMLElement {
    const wrap = doc.createElement('div');
    wrap.className = 'tend-week-quick';

    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'tend-week-quickinput';
    input.setAttribute('data-tend-week-quick', column.date);
    input.placeholder = `在 ${column.weekday} 添加，回车即存`;
    input.setAttribute('aria-label', `在 ${column.weekday} ${column.shortDate} 新建任务`);

    const hint = doc.createElement('div');
    hint.className = 'tend-week-quickhint';
    hint.textContent = `⏳ ${column.date}`;

    const submit = (): void => void submitQuick(column.date, input);

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        state.addingDate = null;
        paint();
      }
    });
    const ok = doc.createElement('button');
    ok.type = 'button';
    ok.className = 'tend-week-quickok';
    ok.textContent = '存';
    ok.setAttribute('data-tend-week-quicksave', column.date);
    ok.addEventListener('click', submit);

    wrap.append(input, hint, ok);
    return wrap;
  }

  async function submitQuick(date: string, input: HTMLInputElement): Promise<void> {
    if (!repository || state.submitting) return;
    const raw = input.value.trim();
    if (!raw) {
      toast('先输入任务标题');
      input.focus();
      return;
    }
    const parsed = parseQuickTask(raw, {
      projects: state.projects,
      today: state.today,
    });
    if (!parsed.ok) {
      toast(parsed.message);
      input.focus();
      return;
    }
    state.submitting = true;
    input.disabled = true;
    try {
      const landing = ctx.plugin.resolveTaskLanding?.(date);
      // 列日期只是「没写日期时」的默认计划日：
      // - 解析出计划日 → 以它为准；
      // - 只解析出截止日 → 不再用列日期补计划日，避免一条任务被写成两个日期。
      const scheduledDate = parsed.task.scheduledDate
        ? parsed.task.scheduledDate
        : parsed.task.dueDate
          ? undefined
          : date;
      await repository.createTask({
        title: parsed.task.title,
        quadrant: parsed.task.quadrant,
        estimatedMinutes: parsed.task.estimatedMinutes,
        projectId: parsed.task.projectId,
        scheduledDate,
        dueDate: parsed.task.dueDate,
        filePath: landing?.filePath,
      });
      state.addingDate = null;
      toast(
        landing?.fellBack
          ? '当前没有可写入的笔记，已放入收件箱'
          : `已添加到 ${date}`,
      );
      await refresh();
    } catch (error) {
      toast(`添加失败：${(error as Error).message}`);
      input.disabled = false;
      input.focus();
    } finally {
      state.submitting = false;
    }
  }

  // ---- F-50 拖拽改期 ----

  async function moveTask(id: string, targetDate: string): Promise<void> {
    if (!repository) return;
    const task = state.tasks.find((item) => item.id === id);
    if (!task) {
      toast('任务已被外部修改，已重新加载');
      await refresh();
      return;
    }
    if (task.scheduledDate === targetDate) return;
    try {
      await repository.updateTask(id, { scheduledDate: targetDate }, task.raw);
      toast(`已改期到 ${targetDate}`);
      await refresh();
    } catch (error) {
      toast(`改期失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 勾选（顺手可用，不改变落列口径） ----

  async function toggleTask(task: Task): Promise<void> {
    if (!repository) return;
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? '已完成' : '已恢复');
      await refresh();
    } catch (error) {
      toast(`${next === 'done' ? '完成' : '恢复'}失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  const unsubscribe =
    typeof repository?.onChange === 'function'
      ? repository.onChange(() => {
          void refresh();
        })
      : () => {};

  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    // 只在跨天时重画：每秒重建看板会打断列底快速输入的焦点。
    if (todayLocal(ctx.clock.now()) !== state.today) paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeClock();
    root.remove();
  });

  paint();
  void refresh();
};
