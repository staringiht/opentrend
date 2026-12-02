/**
 * 待办清单 · 四象限（F-23–F-33）。
 *
 * 布局对照 orig-B-topnav.html：顶部快速输入卡 + 2×2 宫格；
 * Q1 暖红 / Q2 橄榄 / Q3 暖黄 / Q4 中性，标题「重要 · 紧急」等。
 *
 * 数据边界：任务与项目全部走 `TendRepository`，订阅 onChange 刷新。
 * 写回只改对应 token（由存储层保证），冲突时用 Toast 明确提示，绝不静默覆盖。
 */
import type { Quadrant, Task } from '../model/types';
import { QUADRANTS } from '../model/types';
import type { Project } from '../model/types';
import {
  DEFAULT_QUADRANT,
  QUADRANT_META,
  countOpen,
  formatEstimateLabel,
  formatCompletedAtLabel,
  formatScheduledDateLabel,
  groupTasksByQuadrant,
  listUnassignedTasks,
  parseQuickTask,
  quadrantMeta,
  resolveProject,
} from '../model/todo';
import { onTaskLocate, takeTaskLocate } from '../model/locate';
import { dueTone, dueToneLabel } from '../model/attention';
import { todayLocal } from '../storage/date';
import { openTaskEditor } from '../ui/taskEditor';
import type { ViewRenderer } from './types';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

/** 行内编辑按钮：铅笔。 */
const EDIT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h4.2L19 9.2a2.1 2.1 0 0 0 0-3L17.8 5a2.1 2.1 0 0 0-3 0L4 15.8V20z"/>' +
  '<path d="M13.4 6.4l4.2 4.2"/></svg>';

/** 行内删除按钮：垃圾桶（与项目 / 便签删除图标同一套描边）。 */
const DELETE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4.6 7.2h14.8"/><path d="M9.4 7.2V5.4a1.4 1.4 0 0 1 1.4-1.4h2.4a1.4 1.4 0 0 1 1.4 1.4v1.8"/>' +
  '<path d="M6.8 7.2l.8 11.2a1.6 1.6 0 0 0 1.6 1.5h5.6a1.6 1.6 0 0 0 1.6-1.5l.8-11.2"/>' +
  '<path d="M10.4 10.6v5.6M13.6 10.6v5.6"/></svg>';

/** 待分配列在拖拽落点上的标记；与四象限的 Q1–Q4 区分开。 */
const UNASSIGNED_TARGET = 'none';

/** 渲染四象限待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    /** 下一次快速输入的默认象限；`null` 表示待分配。 */
    pending: DEFAULT_QUADRANT as Quadrant | null,
    /** 正在拖拽的任务 id（指针拖拽与合成 drag 事件共用）。 */
    draggingId: null as string | null,
    /** 提交中，避免 Enter 连发重复创建。 */
    submitting: false,
    disposed: false,
    /** 今天（`YYYY-MM-DD`），到期 / 逾期标记用。 */
    today: todayLocal(ctx.clock.now()),
  };

  const root = doc.createElement('div');
  root.className = 'tend-todo';
  container.appendChild(root);

  // ---- 快速输入（F-23–F-25） ----
  const quick = doc.createElement('section');
  quick.className = 'tend-todo-quick';
  quick.setAttribute('aria-label', '快速添加任务');

  const inputRow = doc.createElement('div');
  inputRow.className = 'tend-todo-inputrow';

  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'tend-todo-input';
  input.placeholder = '添加任务，回车即存…  /q1 定象限、/30m 估时、#项目 关联项目';
  input.setAttribute('aria-label', '任务标题与快捷语法');

  const addButton = doc.createElement('button');
  addButton.type = 'button';
  addButton.className = 'tend-todo-add';
  addButton.textContent = '添加';

  inputRow.append(input, addButton);

  // 撰写辅助行对照原型：「任务分类：普通任务 / 计划；快捷语法写入 象限、预计用时」。
  // 真实快捷语法（/q1、/30m、#项目）保留在 kbd 里，不另造一套输入方式。
  // 默认象限提示不占可见版面：原型没有这句，这里只留屏幕阅读器可读的状态。
  const fieldHint = doc.createElement('div');
  fieldHint.className = 'tend-todo-hint';

  const targetHint = doc.createElement('span');
  targetHint.className = 'tend-todo-target tend-sr-only';

  const grammar = doc.createElement('div');
  grammar.className = 'tend-todo-grammar';
  grammar.append(
    hintItem(doc, '/q1', '象限'),
    hintItem(doc, '/30m', '预计用时'),
    hintItem(doc, '#项目', '关联项目'),
  );

  const category = doc.createElement('span');
  category.className = 'tend-todo-category';
  category.textContent = '任务分类：普通任务 / 计划；快捷语法写入 ';
  category.append(grammar);

  fieldHint.append(category, targetHint);
  quick.append(inputRow, fieldHint);

  // ---- 2×2 宫格 + 左侧待分配列（F-27） ----
  const grid = doc.createElement('div');
  grid.className = 'tend-todo-grid';

  // 待分配列：中性面板，不做成第五个着色象限；桌面跨两行，窄屏排在四象限之前。
  const unassignedBox = doc.createElement('section');
  unassignedBox.className = 'tend-todo-unassigned';
  unassignedBox.setAttribute('data-tend-quadrant', UNASSIGNED_TARGET);
  unassignedBox.setAttribute('data-tend-unassigned', '');
  unassignedBox.setAttribute('aria-label', '待分配任务');

  const unassignedHeader = doc.createElement('header');
  unassignedHeader.className = 'tend-todo-qhead';
  const unassignedTitle = doc.createElement('b');
  unassignedTitle.className = 'tend-todo-qtitle';
  unassignedTitle.textContent = '待分配任务';
  const unassignedCount = doc.createElement('span');
  unassignedCount.className = 'tend-todo-qcount';
  unassignedCount.textContent = '0';
  unassignedCount.setAttribute('title', '未完成任务数');
  unassignedHeader.append(unassignedTitle, unassignedCount);

  const unassignedList = doc.createElement('div');
  unassignedList.className = 'tend-todo-list';
  unassignedList.setAttribute('data-tend-list', UNASSIGNED_TARGET);
  unassignedList.setAttribute('role', 'list');

  const unassignedEmpty = doc.createElement('div');
  unassignedEmpty.className = 'tend-todo-empty';
  unassignedEmpty.textContent = '暂无待分配任务';
  unassignedEmpty.hidden = true;

  const unassignedFoot = doc.createElement('div');
  unassignedFoot.className = 'tend-todo-qfoot';
  const unassignedAdd = doc.createElement('button');
  unassignedAdd.type = 'button';
  unassignedAdd.className = 'tend-todo-qadd';
  unassignedAdd.setAttribute('data-tend-add', UNASSIGNED_TARGET);
  unassignedAdd.innerHTML = `${PLUS_ICON}<span>添加</span>`;
  unassignedAdd.addEventListener('click', () => {
    state.pending = null;
    renderTarget();
    input.focus();
    input.scrollIntoView?.({ block: 'nearest' });
  });
  unassignedFoot.appendChild(unassignedAdd);

  unassignedBox.append(unassignedHeader, unassignedList, unassignedEmpty, unassignedFoot);
  grid.appendChild(unassignedBox);

  const quadrantRoots = new Map<
    Quadrant,
    { box: HTMLElement; list: HTMLElement; count: HTMLElement }
  >();

  for (const meta of QUADRANT_META) {
    const box = doc.createElement('section');
    box.className = `tend-todo-q tend-todo-${meta.id.toLowerCase()}`;
    box.setAttribute('data-tend-quadrant', meta.id);
    box.setAttribute('aria-label', `${meta.title} · ${meta.hint}`);

    const header = doc.createElement('header');
    header.className = 'tend-todo-qhead';
    const title = doc.createElement('b');
    title.className = 'tend-todo-qtitle';
    title.textContent = meta.title;
    const hint = doc.createElement('span');
    hint.className = 'tend-todo-qhint';
    hint.textContent = meta.hint;
    const count = doc.createElement('span');
    count.className = 'tend-todo-qcount';
    count.textContent = '0';
    count.setAttribute('title', '未完成任务数');
    header.append(title, hint, count);

    const list = doc.createElement('div');
    list.className = 'tend-todo-list';
    list.setAttribute('data-tend-list', meta.id);
    list.setAttribute('role', 'list');

    const empty = doc.createElement('div');
    empty.className = 'tend-todo-empty';
    empty.textContent = '暂无任务';
    empty.hidden = true;

    const foot = doc.createElement('div');
    foot.className = 'tend-todo-qfoot';
    const add = doc.createElement('button');
    add.type = 'button';
    add.className = 'tend-todo-qadd';
    add.setAttribute('data-tend-add', meta.id);
    add.innerHTML = `${PLUS_ICON}<span>添加</span>`;
    add.addEventListener('click', () => {
      state.pending = meta.id;
      renderTarget();
      input.focus();
      input.scrollIntoView?.({ block: 'nearest' });
    });
    foot.appendChild(add);

    box.append(header, list, empty, foot);
    grid.appendChild(box);
    quadrantRoots.set(meta.id, { box, list, count });
  }

  root.append(quick, grid);

  // ---- 状态提示 ----

  const renderTarget = (): void => {
    if (state.pending === null) {
      targetHint.textContent = '新任务默认进入 待分配任务';
      targetHint.setAttribute('data-tend-target', UNASSIGNED_TARGET);
      return;
    }
    const meta = quadrantMeta(state.pending);
    targetHint.textContent = `新任务默认进入 ${meta.short} · ${meta.title}`;
    targetHint.setAttribute('data-tend-target', state.pending);
  };

  const toast = (message: string): void => ctx.toast.show(message);

  // ---- 数据加载 ----

  let pendingReload = false;
  let loading = false;

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    if (typeof repository?.listTasks !== 'function') return;
    if (loading) {
      pendingReload = true;
      return;
    }
    loading = true;
    try {
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function' ? repository.listProjects() : Promise.resolve([]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      paint();
      locatePendingTask();
    } catch (error) {
      if (!state.disposed) toast(`待办加载失败：${(error as Error).message}`);
    } finally {
      loading = false;
      if (pendingReload && !state.disposed) {
        pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 渲染 ----

  const projectOf = (slug: string | undefined): Project | undefined =>
    slug ? resolveProject(state.projects, slug) : undefined;

  function paint(): void {
    if (state.disposed) return;
    const groups = groupTasksByQuadrant(state.tasks);

    // 待分配：全库无象限任务；未完成在前、已完成在后。
    const unassigned = listUnassignedTasks(state.tasks);
    unassignedList.textContent = '';
    for (const task of unassigned) {
      unassignedList.appendChild(buildTaskRow(task, { showPath: true }));
    }
    unassignedCount.textContent = String(countOpen(unassigned));
    unassignedEmpty.hidden = unassigned.length > 0;
    unassignedBox.classList.toggle('tend-todo-q-empty', unassigned.length === 0);

    for (const quadrant of QUADRANTS) {
      const refs = quadrantRoots.get(quadrant);
      if (!refs) continue;
      const tasks = groups[quadrant];
      refs.list.textContent = '';
      for (const task of tasks) refs.list.appendChild(buildTaskRow(task));
      refs.count.textContent = String(countOpen(tasks));
      const empty = refs.box.querySelector<HTMLElement>('.tend-todo-empty');
      if (empty) empty.hidden = tasks.length > 0;
      refs.box.classList.toggle('tend-todo-q-empty', tasks.length === 0);
    }
  }

  function buildTaskRow(
    task: Task,
    options: { showPath?: boolean } = {},
  ): HTMLElement {
    const row = doc.createElement('article');
    row.className = 'tend-todo-task';
    row.setAttribute('data-tend-task', task.id);
    // 未分类行绝不能借用 state.pending 被误标成 Q1–Q4。
    row.setAttribute(
      'data-tend-quadrant',
      task.quadrant ?? UNASSIGNED_TARGET,
    );
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    if (task.status === 'done') row.classList.add('tend-todo-task-done');

    const checkbox = doc.createElement('button');
    checkbox.type = 'button';
    checkbox.className = 'tend-todo-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute('aria-label', task.status === 'done' ? `取消完成：${task.title}` : `完成：${task.title}`);
    checkbox.innerHTML = CHECK_ICON;
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(task);
    });

    const body = doc.createElement('div');
    body.className = 'tend-todo-taskbody';

    const title = doc.createElement('div');
    title.className = 'tend-todo-tasktitle';
    title.textContent = task.title || '（无标题任务）';

    const pills = doc.createElement('div');
    pills.className = 'tend-todo-pills';
    // 到期 / 逾期标记：与月 / 年视图同一套视觉词（今日到期实心、逾期虚线）
    const tone = dueTone(task, state.today);
    if (tone) {
      const due = doc.createElement('span');
      due.className = `tend-todo-pill tend-todo-pill-${tone}`;
      due.setAttribute('data-tend-due-tone', tone);
      due.textContent = dueToneLabel(tone);
      due.setAttribute('title', `${dueToneLabel(tone)}：${task.dueDate ?? ''}`);
      pills.appendChild(due);
    }
    const estimate = formatEstimateLabel(task.estimatedMinutes);
    if (estimate) {
      const pill = doc.createElement('span');
      pill.className = 'tend-todo-pill tend-todo-pill-est';
      pill.textContent = estimate;
      pills.appendChild(pill);
    }
    const project = projectOf(task.projectId);
    if (project || task.projectId) {
      const pill = doc.createElement('span');
      pill.className = 'tend-todo-pill tend-todo-pill-project';
      pill.textContent = project?.name ?? task.projectId ?? '';
      pill.setAttribute('title', `项目：${project?.name ?? task.projectId}`);
      pills.appendChild(pill);
    }
    // 计划日：只认 ⏳；没有就不显示，绝不用 📅 兜底。
    const scheduled = formatScheduledDateLabel(task.scheduledDate);
    if (scheduled) {
      const pill = doc.createElement('span');
      pill.className = 'tend-todo-pill tend-todo-pill-scheduled';
      pill.textContent = scheduled;
      pill.setAttribute('title', `计划日：${task.scheduledDate}`);
      pills.appendChild(pill);
    }
    const completed = formatCompletedAtLabel(task.completedAt);
    if (completed) {
      const pill = doc.createElement('span');
      pill.className = 'tend-todo-pill tend-todo-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', `完成时间：${task.completedAt}`);
      pills.appendChild(pill);
    }
    // 待分配行额外带所在笔记路径；四象限行不带。
    if (options.showPath) {
      const pill = doc.createElement('span');
      pill.className = 'tend-todo-pill tend-todo-pill-path';
      pill.textContent = task.filePath;
      pill.setAttribute('title', `所在笔记：${task.filePath}`);
      pills.appendChild(pill);
    }
    body.append(title, pills);

    // 右侧操作簇：在流布局里只保留编辑按钮的 22px，删除按钮绝对定位在其左侧，
    // 这样空闲态不会把标题再挤窄一截。点击必须 stopPropagation，避免切换完成或启动拖拽。
    const titleText = task.title || '（无标题任务）';
    const actions = doc.createElement('div');
    actions.className = 'tend-todo-actions';

    const remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'tend-todo-delete';
    remove.innerHTML = DELETE_ICON;
    remove.setAttribute('aria-label', `删除任务：${titleText}`);
    remove.setAttribute('title', '删除任务');
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      event.preventDefault();
      void confirmDeleteTask(task);
    });
    remove.addEventListener('mousedown', (event) => event.stopPropagation());

    const edit = doc.createElement('button');
    edit.type = 'button';
    edit.className = 'tend-todo-edit';
    edit.innerHTML = EDIT_ICON;
    edit.setAttribute('aria-label', `编辑任务：${titleText}`);
    edit.setAttribute('title', '编辑计划日 / 截止日 / 估时 / 项目 / 象限');
    edit.addEventListener('click', (event) => {
      event.stopPropagation();
      event.preventDefault();
      openTaskEditor(
        task,
        state.projects,
        {
          doc,
          openModal: (options) => ctx.openModal(options),
          toast,
          repository: ctx.plugin.repository,
        },
        () => void refresh(),
      );
    });
    edit.addEventListener('mousedown', (event) => event.stopPropagation());

    actions.append(remove, edit);
    row.append(checkbox, body, actions);

    row.addEventListener('click', () => {
      if (state.draggingId) return;
      void toggleTask(task);
    });
    row.addEventListener('keydown', (event) => {
      // 焦点在复选框上时，空格 / 回车会先触发按钮自己的 click；
      // 这里只处理行本身获得焦点的情况，避免同一次按键切换两次。
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void toggleTask(task);
      }
    });

    // ---- 跨象限拖拽（F-33） ----
    // 原生 HTML5 `draggable` 在 Electron / Chromium 里不可靠（B6），
    // 这里改用指针事件；`dragstart/dragover/drop` 处理器保留给合成事件测试。
    row.addEventListener('mousedown', (event) => beginPointerDrag(event, task, row));
    row.addEventListener('dragstart', (event) => {
      if (event.isTrusted) {
        // 真机残留的原生拖拽（文本/文件）一律取消，交给指针拖拽。
        event.preventDefault();
        return;
      }
      state.draggingId = task.id;
      row.classList.add('tend-todo-task-dragging');
      try {
        event.dataTransfer?.setData('text/plain', task.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      } catch {
        // jsdom / 老浏览器没有 dataTransfer，不影响内部拖拽状态
      }
    });
    row.addEventListener('dragend', () => {
      state.draggingId = null;
      row.classList.remove('tend-todo-task-dragging');
      clearDropHighlights();
    });

    return row;
  }

  // ---- 指针拖拽：5px 阈值，elementFromPoint 找目标象限 ----

  /** 当前指针拖拽的清理函数；视图销毁或重新开始时解除文档级监听。 */
  let detachPointerDrag: (() => void) | null = null;

  function beginPointerDrag(event: MouseEvent, task: Task, row: HTMLElement): void {
    if (event.button !== 0) return;
    // 复选框、编辑按钮等交互控件自己处理点击，不启动拖拽。
    const origin = event.target as HTMLElement | null;
    if (origin?.closest('.tend-todo-cb, .tend-todo-edit, .tend-todo-delete, button, a, input, select')) return;
    detachPointerDrag?.();

    const doc = row.ownerDocument;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let hovered: HTMLElement | null = null;

    const quadrantAt = (x: number, y: number): HTMLElement | null => {
      if (typeof doc.elementFromPoint !== 'function') return null;
      const hit = doc.elementFromPoint(x, y) as HTMLElement | null;
      return hit?.closest<HTMLElement>('[data-tend-quadrant]') ?? null;
    };

    const onMove = (move: MouseEvent): void => {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (!started) {
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        started = true;
        state.draggingId = task.id;
        row.classList.add('tend-todo-task-dragging');
      }
      const target = quadrantAt(move.clientX, move.clientY);
      if (hovered && hovered !== target) hovered.classList.remove('tend-todo-q-drop');
      if (target) {
        target.classList.add('tend-todo-q-drop');
        hovered = target;
      } else {
        hovered = null;
      }
      // 避免拖拽时选中文本 / 触发原生拖拽
      move.preventDefault();
      doc.getSelection?.()?.removeAllRanges?.();
    };

    const onUp = (up: MouseEvent): void => {
      detach();
      if (!started) return;
      const target = quadrantAt(up.clientX, up.clientY);
      const targetQuadrant = target?.getAttribute('data-tend-quadrant') ?? '';
      row.classList.remove('tend-todo-task-dragging');
      clearDropHighlights();
      // 让紧随其后的 click 看到 draggingId，从而不误触完成状态切换。
      setTimeout(() => {
        state.draggingId = null;
      }, 0);
      if ((QUADRANTS as readonly string[]).includes(targetQuadrant)) {
        void moveTask(task.id, targetQuadrant as Quadrant);
      } else if (targetQuadrant === UNASSIGNED_TARGET) {
        void moveTask(task.id, null);
      }
    };

    function detach(): void {
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('mouseup', onUp, true);
      if (detachPointerDrag === detach) detachPointerDrag = null;
    }

    detachPointerDrag = detach;
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('mouseup', onUp, true);
  }

  // ---- 删除：二次确认后只去掉这一行任务，不把整篇笔记送进回收站 ----

  async function confirmDeleteTask(task: Task): Promise<void> {
    const title = task.title || '（无标题任务）';
    const confirmed = await ctx.confirm({
      title: '删除任务',
      message: `确定删除「${title}」？会从原笔记中去掉这一行任务，不会删除整篇笔记。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await ctx.plugin.repository.deleteTask(task.id);
      toast(`已删除「${title}」`);
      await refresh();
    } catch (error) {
      toast(`删除失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 勾选（F-29 / F-30） ----

  async function toggleTask(task: Task): Promise<void> {
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await ctx.plugin.repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? '已完成' : '已恢复');
      await refresh();
    } catch (error) {
      toast(`${next === 'done' ? '完成' : '恢复'}失败：${(error as Error).message}`);
      // 冲突时重新加载，让视图回到磁盘的真实状态
      await refresh();
    }
  }

  // ---- 搜索定位（F-126）：滚动到目标行并短暂高亮 ----
  let locateTimer: ReturnType<typeof setTimeout> | null = null;
  function locatePendingTask(): void {
    const id = takeTaskLocate();
    if (!id) return;
    const row = root.querySelector<HTMLElement>(`[data-tend-task="${cssEscape(id)}"]`);
    if (!row) {
      // 目标任务可能刚被删除或在别的筛选里：退回四象限顶部，不做假定位
      toast('任务已不在四象限中');
      return;
    }
    row.scrollIntoView?.({ block: 'center' });
    row.classList.add('tend-todo-task-located');
    row.focus?.();
    if (locateTimer !== null) clearTimeout(locateTimer);
    locateTimer = setTimeout(() => {
      locateTimer = null;
      row.classList.remove('tend-todo-task-located');
    }, 2000);
  }

  // ---- 添加（F-23–F-26） ----

  async function submit(): Promise<void> {
    if (state.submitting) return;
    const raw = input.value;
    if (!raw.trim()) {
      input.focus();
      return;
    }

    const parsed = parseQuickTask(raw, {
      projects: state.projects,
      defaultQuadrant: state.pending,
    });
    if (!parsed.ok) {
      toast(parsed.message);
      input.focus();
      return;
    }

    state.submitting = true;
    addButton.disabled = true;
    try {
      const draft = parsed.task;
      await ctx.plugin.repository.createTask({
        title: draft.title,
        // undefined = 待分配：createTask / formatTaskLine 不写 #Qn。
        quadrant: draft.quadrant,
        estimatedMinutes: draft.estimatedMinutes,
        projectId: draft.projectId,
      });
      input.value = '';
      state.pending = DEFAULT_QUADRANT;
      renderTarget();
      if (!draft.quadrant) {
        toast(
          draft.projectName
            ? `已添加到 待分配任务 · ${draft.projectName}`
            : '已添加到 待分配任务',
        );
      } else {
        const meta = quadrantMeta(draft.quadrant);
        toast(
          draft.projectName
            ? `已添加到 ${meta.short} · ${draft.projectName}`
            : `已添加到 ${meta.short} · ${meta.title}`,
        );
      }
      addButton.disabled = false;
      input.focus();
      await refresh();
    } catch (error) {
      toast(`添加失败：${(error as Error).message}`);
    } finally {
      state.submitting = false;
      addButton.disabled = false;
    }
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  });
  addButton.addEventListener('click', () => void submit());

  // ---- 拖拽落点 ----

  function clearDropHighlights(): void {
    quadrantRoots.forEach(({ box }) => box.classList.remove('tend-todo-q-drop'));
    unassignedBox.classList.remove('tend-todo-q-drop');
  }

  function bindDropTarget(box: HTMLElement, target: Quadrant | null): void {
    box.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      if (!state.draggingId) return;
      box.classList.add('tend-todo-q-drop');
    });
    box.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget as Node | null;
      if (related && box.contains(related)) return;
      box.classList.remove('tend-todo-q-drop');
    });
    box.addEventListener('drop', (event) => {
      event.preventDefault();
      clearDropHighlights();
      let id = state.draggingId;
      try {
        id = event.dataTransfer?.getData('text/plain') || id;
      } catch {
        // dataTransfer 不可用时退回内部状态
      }
      state.draggingId = null;
      if (id) void moveTask(id, target);
    });
  }

  for (const quadrant of QUADRANTS) {
    const refs = quadrantRoots.get(quadrant);
    if (refs) bindDropTarget(refs.box, quadrant);
  }
  bindDropTarget(unassignedBox, null);

  async function moveTask(id: string, target: Quadrant | null): Promise<void> {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) return;
    // 空象限 ≠ Q2：用实际值比较，undefined / null 不能被填成默认象限。
    if ((task.quadrant ?? null) === target) return;
    try {
      await ctx.plugin.repository.updateTask(
        id,
        { quadrant: target } as Partial<Task>,
        task.raw,
      );
      if (target === null) {
        toast('已移到 待分配任务');
      } else {
        const meta = quadrantMeta(target);
        toast(`已移到 ${meta.short} · ${meta.title}`);
      }
      await refresh();
    } catch (error) {
      toast(`移动失败：${(error as Error).message}`);
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  const unsubscribe =
    typeof ctx.plugin.repository?.onChange === 'function'
      ? ctx.plugin.repository.onChange(() => {
          void refresh();
        })
      : () => {};

  // 已经在四象限里搜索时，不用等下一次刷新也能立刻定位
  const unsubscribeLocate = onTaskLocate(() => {
    if (state.disposed) return;
    locatePendingTask();
  });

  // 跨零点时到期 / 逾期标记要跟着换日，否则「今日到期」会停在昨天。
  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    const today = todayLocal(ctx.clock.now());
    if (today === state.today) return;
    state.today = today;
    paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribeClock();
    detachPointerDrag?.();
    detachPointerDrag = null;
    if (locateTimer !== null) {
      clearTimeout(locateTimer);
      locateTimer = null;
    }
    unsubscribe();
    unsubscribeLocate();
    root.remove();
  });

  renderTarget();
  void refresh();
};

/** 属性选择器里的 id 转义（任务 id 是文件路径 + 行号，可能含引号或反斜杠）。 */
function cssEscape(value: string): string {
  const global = globalThis as { CSS?: { escape?: (input: string) => string } };
  if (typeof global.CSS?.escape === 'function') return global.CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function hintItem(doc: Document, code: string, label: string): HTMLElement {
  const wrap = doc.createElement('span');
  wrap.className = 'tend-todo-hintitem';
  const kbd = doc.createElement('kbd');
  kbd.className = 'tend-kbd';
  kbd.textContent = code;
  const text = doc.createElement('span');
  text.textContent = label;
  wrap.append(kbd, text);
  return wrap;
}
