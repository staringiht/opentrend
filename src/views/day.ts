/**
 * 日待办（F-34–F-43）。
 *
 * 布局对照 orig-B-topnav.html：标题卡 + 左侧时间轴列表 + 右侧完成度环 / 任务结果。
 * 原型里的固定日期 / 固定项数 / 固定 60% 环、19:00 提醒与 ⋯ 菜单全部去掉：
 *
 * - 数据只经 `TendRepository` 读写，订阅 onChange 刷新；口径见 `model/day.ts`；
 * - 勾选整行（或复选框）写回 `- [x]`，标题计数与环形图立即跟着变；
 * - `⚡` 只控制番茄钟：起停写入 `timerStatus` / `timerAccumulatedSeconds`（data.json），
 *   结束把本次秒数累加，不碰任务行、也不顺带勾选；
 * - `＋任务` 跳到四象限并在短延迟后聚焦已有的快速输入框，不另建一套存储；
 * - 任务结果四档写回 `#结果/<档>`（PRD §5.3 的普通标签），不新增文件格式；
 * - 空列表显示空态与跳转按钮；提醒（F-42）与「⋯ 更多」菜单（F-37）本轮从简不摆假按钮。
 */
import type { Project, Quadrant, Task, TaskResult } from '../model/types';
import { TASK_RESULTS } from '../model/types';
import type { TendRepository } from '../model/repository';
import { formatCompletedAtLabel, resolveProject } from '../model/todo';
import {
  countResults,
  formatDayHeading,
  formatDayMeta,
  formatDayProgress,
  formatDuration,
  formatMonthDay,
  formatTimer,
  resultOf,
  ringDashArray,
  selectDayTasks,
  summarizeDay,
  type DayEntry,
} from '../model/day';
import { resultLabel } from '../model/result';
import { dueTone, dueToneLabel } from '../model/attention';
import {
  carryoverPatch,
  formatCarryoverLabel,
  formatCarryoverResult,
  selectCarryoverCandidates,
} from '../model/carryover';
import { todayLocal } from '../storage/date';
import {
  openDailyReviewNote,
  reviewFailureMessage,
  reviewOutcomeMessage,
} from '../review';
import { setIcon, setIconText } from '../ui/dom';
import type { ViewRenderer } from './types';

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

const BOLT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M13.2 2.8L5.4 13.4h5.4l-.6 7.8 7.8-10.6h-5.4z"/></svg>';

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';

/** 一次专注会话（只存在内存；跨会话不猜测起点）。 */
interface TimerSession {
  /** 关联任务；不传表示「今日专注」通用计时。 */
  taskId?: string;
  startedAt: number;
}

const QUADRANT_LABEL: Readonly<Record<Quadrant, string>> = {
  Q1: '重要 · 紧急',
  Q2: '重要 · 不紧急',
  Q3: '不重要 · 紧急',
  Q4: '不重要 · 不紧急',
};

/** 渲染日待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    today: todayLocal(ctx.clock.now()),
    loading: false,
    pendingReload: false,
    disposed: false,
    /** 当前番茄钟会话。 */
    timer: null as TimerSession | null,
    /** 任务结果面板正在编辑的任务 id。 */
    resultTargetId: null as string | null,
  };

  let focusTimer: ReturnType<typeof setTimeout> | null = null;

  const root = doc.createElement('div');
  root.className = 'tend-day';
  container.appendChild(root);

  // ---- F-34 标题栏 ----
  const head = doc.createElement('section');
  head.className = 'tend-day-head';

  const headText = doc.createElement('div');
  headText.className = 'tend-day-headtext';
  const heading = doc.createElement('h2');
  heading.className = 'tend-day-title';
  const headingDate = doc.createElement('span');
  headingDate.className = 'tend-day-date';
  const meta = doc.createElement('span');
  meta.className = 'tend-day-meta';
  heading.append(headingDate, meta);
  const sub = doc.createElement('p');
  sub.className = 'tend-day-sub';
  // 原型用词：关键词加粗，不把 ⏳ / 📅 token 符号写进说明。
  sub.append('按 ');
  const todayScope = doc.createElement('b');
  todayScope.textContent = '今日范围';
  const targetDate = doc.createElement('b');
  targetDate.textContent = '目标日期';
  sub.append(todayScope, ' + ', targetDate, ' 聚合；未完成自动顺延（顺延次数 +1）');
  headText.append(heading, sub);

  const actions = doc.createElement('div');
  actions.className = 'tend-day-actions';

  const addButton = doc.createElement('button');
  addButton.type = 'button';
  addButton.className = 'tend-day-btn';
  addButton.setAttribute('data-tend-day-add', '');
  setIconText(addButton, PLUS_ICON, '任务');
  addButton.setAttribute('title', '去四象限添加任务');
  addButton.addEventListener('click', () => addTask());

  const focusButton = doc.createElement('button');
  focusButton.type = 'button';
  focusButton.className = 'tend-day-btn';
  focusButton.setAttribute('data-tend-day-focus', '');
  const focusIcon = doc.createElement('span');
  focusIcon.className = 'tend-day-btnico';
  setIcon(focusIcon, BOLT_ICON);
  const focusLabel = doc.createElement('span');
  focusLabel.textContent = '专注';
  focusButton.append(focusIcon, focusLabel);
  focusButton.addEventListener('click', () => void toggleFocus(undefined));

  // ---- M6-4 批量结转：只做「逾期 / 今日到期」这一件事 ----
  const carryButton = doc.createElement('button');
  carryButton.type = 'button';
  carryButton.className = 'tend-day-btn tend-day-btn-carry';
  carryButton.setAttribute('data-tend-day-carry-all', '');
  carryButton.setAttribute('title', '把逾期和今日到期的未完成任务，计划日补成今天');
  carryButton.textContent = '批量结转';
  carryButton.addEventListener('click', () => void runCarryover());

  const reviewButton = doc.createElement('button');
  reviewButton.type = 'button';
  reviewButton.className = 'tend-day-btn';
  reviewButton.setAttribute('data-tend-day-review', '');
  reviewButton.setAttribute('title', '生成或打开日回顾');
  reviewButton.setAttribute('aria-label', '生成或打开日回顾');
  reviewButton.textContent = '回顾';
  reviewButton.addEventListener('click', () => void openReview());

  actions.append(addButton, carryButton, focusButton, reviewButton);
  head.append(headText, actions);

  // ---- F-38 时间轴列表 ----
  const body = doc.createElement('div');
  body.className = 'tend-day-body';

  const listCard = doc.createElement('section');
  listCard.className = 'tend-day-card tend-day-listcard';
  const listHead = doc.createElement('h3');
  listHead.className = 'tend-day-cardhead';
  listHead.textContent = '时间轴';
  const list = doc.createElement('div');
  list.className = 'tend-day-list';
  list.setAttribute('role', 'list');
  listCard.append(listHead, list);

  // ---- F-40 / F-41 右侧：完成度 + 任务结果 ----
  const side = doc.createElement('section');
  side.className = 'tend-day-card tend-day-side';

  const progressHead = doc.createElement('h3');
  progressHead.className = 'tend-day-cardhead';
  progressHead.textContent = '完成度';

  const ringWrap = doc.createElement('div');
  ringWrap.className = 'tend-day-ring';
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', '92');
  svg.setAttribute('height', '92');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('role', 'img');
  const track = doc.createElementNS(svgNs, 'circle');
  track.setAttribute('cx', '18');
  track.setAttribute('cy', '18');
  track.setAttribute('r', '15.5');
  track.setAttribute('fill', 'none');
  track.setAttribute('class', 'tend-day-ring-track');
  track.setAttribute('stroke-width', '4');
  const arc = doc.createElementNS(svgNs, 'circle');
  arc.setAttribute('cx', '18');
  arc.setAttribute('cy', '18');
  arc.setAttribute('r', '15.5');
  arc.setAttribute('fill', 'none');
  arc.setAttribute('class', 'tend-day-ring-arc');
  arc.setAttribute('stroke-width', '4');
  arc.setAttribute('stroke-linecap', 'round');
  arc.setAttribute('transform', 'rotate(-90 18 18)');
  arc.setAttribute('data-tend-day-ring', '');
  svg.append(track, arc);

  const ringText = doc.createElement('div');
  ringText.className = 'tend-day-ringtext';
  const ringPercent = doc.createElement('div');
  ringPercent.className = 'tend-day-percent';
  const ringCaption = doc.createElement('div');
  ringCaption.className = 'tend-day-caption';
  ringText.append(ringPercent, ringCaption);
  ringWrap.append(svg, ringText);

  const resultHead = doc.createElement('h3');
  resultHead.className = 'tend-day-cardhead tend-day-resulthead';
  const resultHeadLabel = doc.createElement('span');
  resultHeadLabel.textContent = '任务结果';
  const resultHeadSub = doc.createElement('span');
  resultHeadSub.className = 'tend-day-resultsub';
  resultHeadSub.textContent = '完成情况';
  resultHead.append(resultHeadLabel, resultHeadSub);

  // 原型这组视觉只有「任务结果 完成情况」+ 编号汇总；「先选任务再点一档结果」的
  // 能力保留在一个只读屏的选择器里，不占可见版面（说明行同理去掉）。
  const resultTarget = doc.createElement('select');
  resultTarget.className = 'tend-day-select';
  resultTarget.setAttribute('aria-label', '选择要记录结果的任务');
  resultTarget.setAttribute('data-tend-day-result-target', '');
  resultTarget.addEventListener('change', () => {
    state.resultTargetId = resultTarget.value || null;
    paintResults();
  });

  const resultPick = doc.createElement('div');
  resultPick.className = 'tend-day-resultpick tend-sr-only';
  resultPick.append(resultTarget);

  const resultPills = doc.createElement('div');
  resultPills.className = 'tend-day-resultpills';
  const resultButtons = new Map<TaskResult, HTMLButtonElement>();
  TASK_RESULTS.forEach((result, index) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'tend-day-resultpill';
    button.setAttribute('data-tend-day-result', result);
    button.setAttribute('aria-pressed', 'false');
    // 原型是「1 顺利 / 2 完成 / 3 部分 / 4 待定」的编号状态汇总。
    const order = doc.createElement('i');
    order.className = 'tend-day-resultnum';
    order.setAttribute('aria-hidden', 'true');
    order.textContent = String(index + 1);
    const label = doc.createElement('span');
    label.textContent = resultLabel(result);
    const count = doc.createElement('b');
    count.textContent = '0';
    button.append(order, label, count);
    button.addEventListener('click', () => void applyResult(result));
    resultPills.appendChild(button);
    resultButtons.set(result, button);
  });

  side.append(progressHead, ringWrap, resultHead, resultPick, resultPills);

  body.append(listCard, side);

  // ---- F-43 空态 ----
  const empty = doc.createElement('section');
  empty.className = 'tend-day-empty';
  empty.hidden = true;
  const emptyIcon = doc.createElement('div');
  emptyIcon.className = 'tend-day-emptyico';
  setIcon(
    emptyIcon,
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3.4" y="4.6" width="17.2" height="15.4" rx="3.2"/><path d="M3.4 9.4h17.2"/>' +
      '<path d="M8.6 13.4h6.8M8.6 16.4h4.2"/></svg>',
  );
  const emptyText = doc.createElement('p');
  emptyText.className = 'tend-day-emptytext';
  emptyText.textContent = '今天没有任务，去四象限挑一件';
  const emptyButton = doc.createElement('button');
  emptyButton.type = 'button';
  emptyButton.className = 'tend-day-btn tend-day-emptybtn';
  emptyButton.setAttribute('data-tend-day-empty-go', '');
  emptyButton.textContent = '去四象限';
  emptyButton.addEventListener('click', () => ctx.navigate('todo'));
  empty.append(emptyIcon, emptyText, emptyButton);

  root.append(head, body, empty);

  const toast = (message: string): void => ctx.toast.show(message);

  // 命令「跳到今日」：与日待办里的「今天」同一效果 —— 查看日重置为今天并重绘。
  const onTodayIntent = (): void => {
    if (state.disposed) return;
    state.today = todayLocal(ctx.clock.now());
    paint();
  };
  ctx.root.addEventListener('tend:day-today', onTodayIntent);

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
        typeof repository.listProjects === 'function' ? repository.listProjects() : Promise.resolve([]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      paint();
    } catch (error) {
      if (!state.disposed) toast(`日待办加载失败：${(error as Error).message}`);
    } finally {
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 今日列表 ----

  function entries(): DayEntry[] {
    return selectDayTasks(state.tasks, state.today);
  }

  const projectOf = (slug: string | undefined): Project | undefined =>
    slug ? resolveProject(state.projects, slug) : undefined;

  function paint(): void {
    if (state.disposed) return;
    const today = todayLocal(ctx.clock.now());
    if (today !== state.today) {
      state.today = today;
    }
    ctx.setReviewAnchor?.('day', state.today);
    headingDate.textContent = formatDayHeading(state.today);
    paintCarryover();

    const rows = entries();
    const summary = summarizeDay(rows);
    meta.textContent = formatDayMeta(summary);
    paintProgress(summary);
    paintResults(rows);
    paintTimer();

    list.textContent = '';
    const hasAny = rows.length > 0;
    body.hidden = !hasAny;
    empty.hidden = hasAny;
    if (!hasAny) return;

    for (const entry of rows) list.appendChild(buildRow(entry));
  }

  /** 批量结转按钮的可点状态与数字：没有候选就禁用，不摆假按钮。 */
  function paintCarryover(): void {
    const candidates = selectCarryoverCandidates(state.tasks, state.today);
    carryButton.textContent = formatCarryoverLabel(candidates);
    carryButton.disabled = candidates.length === 0;
    carryButton.setAttribute(
      'aria-label',
      candidates.length ? formatCarryoverLabel(candidates) : '没有要结转的任务',
    );
  }

  /** 批量结转：计划日补成今天，截止日原样保留（逾期事实不能抹掉）。 */
  async function runCarryover(): Promise<void> {
    if (!repository) return;
    if (carryButton.disabled) {
      // 没有候选时按钮是禁用的，这里再兜一层：键盘 / 程序触发也不该写盘
      toast('没有要结转的任务');
      return;
    }
    const candidates = selectCarryoverCandidates(state.tasks, state.today);
    if (!candidates.length) {
      toast('没有要结转的任务');
      return;
    }
    const today = state.today;
    const patch = carryoverPatch(today);
    try {
      if (typeof repository.updateTasks === 'function') {
        // 一次批量写回：要么全成，要么一条都没改；整批共享一条撤销记录
        await repository.updateTasks(
          candidates.map((item) => ({
            id: item.task.id,
            patch,
            expectedRaw: item.task.raw,
          })),
        );
      } else {
        for (const item of candidates) {
          await repository.updateTask(item.task.id, patch, item.task.raw);
        }
      }
      toast(formatCarryoverResult(candidates.length, today));
      await refresh();
    } catch (error) {
      toast(`批量结转失败：${(error as Error).message}`);
      await refresh();
    }
  }

  /** 生成或打开日回顾：落点用当前显示的 `state.today`，不在函数里再取今天。 */
  async function openReview(): Promise<void> {
    const date = state.today;
    try {
      const outcome = await openDailyReviewNote(ctx.plugin, date);
      toast(reviewOutcomeMessage('day', outcome));
    } catch (error) {
      toast(reviewFailureMessage('day', error));
    }
  }

  function paintProgress(summary: ReturnType<typeof summarizeDay>): void {
    arc.setAttribute('stroke-dasharray', ringDashArray(summary.percent));
    ringPercent.textContent = `${summary.percent}%`;
    ringCaption.textContent = formatDayProgress(summary);
    svg.setAttribute(
      'aria-label',
      `完成度 ${summary.percent}%，${formatDayProgress(summary)}`,
    );
  }

  function paintResults(rows: DayEntry[] = entries()): void {
    const counts = countResults(rows);
    for (const [result, button] of resultButtons) {
      const badge = button.querySelector('b');
      if (badge) badge.textContent = String(counts[result]);
      const current = rows.find((entry) => entry.task.id === state.resultTargetId);
      const pressed = current ? resultOf(current.task) === result : false;
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      button.classList.toggle('tend-on', pressed);
    }

    const previous = state.resultTargetId;
    resultTarget.textContent = '';
    if (!rows.length) {
      const option = doc.createElement('option');
      option.value = '';
      option.textContent = '今天没有可记录的任务';
      resultTarget.appendChild(option);
      resultTarget.disabled = true;
      resultButtons.forEach((button) => {
        button.disabled = true;
      });
      state.resultTargetId = null;
      return;
    }

    if (!previous || !rows.some((entry) => entry.task.id === previous)) {
      state.resultTargetId = rows[0]?.task.id ?? null;
    }
    for (const entry of rows) {
      const option = doc.createElement('option');
      option.value = entry.task.id;
      option.textContent =
        entry.task.status === 'done' ? `${entry.task.title}（已完成）` : entry.task.title;
      if (entry.task.id === state.resultTargetId) option.selected = true;
      resultTarget.appendChild(option);
    }
    resultTarget.disabled = false;
    resultButtons.forEach((button) => {
      button.disabled = false;
    });
    // 目标确定后同步一次按下态（前面的循环可能在默认目标确定前跑过）
    const current = rows.find((entry) => entry.task.id === state.resultTargetId);
    const currentResult = current ? resultOf(current.task) : undefined;
    for (const [result, button] of resultButtons) {
      const pressed = currentResult === result;
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      button.classList.toggle('tend-on', pressed);
    }
  }

  function buildRow(entry: DayEntry): HTMLElement {
    const task = entry.task;
    const row = doc.createElement('article');
    row.className = 'tend-day-task';
    row.setAttribute('data-tend-day-task', task.id);
    row.setAttribute('data-tend-day-source', entry.source);
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    if (task.status === 'done') row.classList.add('tend-day-task-done');
    if (entry.source === 'carryover') row.classList.add('tend-day-task-carry');

    const checkbox = doc.createElement('button');
    checkbox.type = 'button';
    checkbox.className = 'tend-day-cb';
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

    const bodyEl = doc.createElement('div');
    bodyEl.className = 'tend-day-taskbody';

    const title = doc.createElement('div');
    title.className = 'tend-day-tasktitle';
    title.textContent = task.title || '（无标题任务）';

    const pills = doc.createElement('div');
    pills.className = 'tend-day-pills';
    if (task.quadrant) {
      const quadrant = doc.createElement('span');
      quadrant.className = `tend-day-pill tend-day-pill-q tend-day-pill-${task.quadrant.toLowerCase()}`;
      quadrant.textContent = task.quadrant;
      quadrant.setAttribute('title', QUADRANT_LABEL[task.quadrant]);
      pills.appendChild(quadrant);
    }
    if (task.estimatedMinutes !== undefined && task.estimatedMinutes > 0) {
      const estimate = doc.createElement('span');
      estimate.className = 'tend-day-pill tend-day-pill-est';
      estimate.textContent = formatDuration(task.estimatedMinutes);
      estimate.setAttribute('title', `估时 ${task.estimatedMinutes} 分钟`);
      pills.appendChild(estimate);
    }
    const project = projectOf(task.projectId);
    if (project || task.projectId) {
      const pill = doc.createElement('span');
      pill.className = 'tend-day-pill tend-day-pill-project';
      pill.textContent = project?.name ?? task.projectId ?? '';
      pill.setAttribute('title', `项目：${project?.name ?? task.projectId}`);
      pills.appendChild(pill);
    }
    const completed = formatCompletedAtLabel(task.completedAt);
    if (completed) {
      const pill = doc.createElement('span');
      pill.className = 'tend-day-pill tend-day-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', `完成时间：${task.completedAt}`);
      pills.appendChild(pill);
    }
    const result = resultOf(task);
    if (result) {
      const pill = doc.createElement('span');
      pill.className = 'tend-day-pill tend-day-pill-result';
      pill.setAttribute('data-tend-day-row-result', result);
      pill.textContent = resultLabel(result);
      pills.appendChild(pill);
    }
    // 到期 / 逾期标记：与月 / 年视图同一套视觉词，已完成的结转项不再标记。
    const tone = dueTone(task, state.today);
    if (tone) {
      const due = doc.createElement('span');
      due.className = `tend-day-pill tend-day-pill-${tone}`;
      due.setAttribute('data-tend-due-tone', tone);
      due.textContent = dueToneLabel(tone);
      due.setAttribute('title', `${dueToneLabel(tone)}：${task.dueDate ?? ''}`);
      pills.appendChild(due);
    }
    if (entry.source === 'carryover' && entry.carriedFrom) {
      const carry = doc.createElement('span');
      carry.className = 'tend-day-carry';
      carry.setAttribute('data-tend-day-carry', entry.carriedFrom);
      carry.textContent = `承接自 ${formatMonthDay(entry.carriedFrom)}`;
      carry.setAttribute('title', `截止日是 ${entry.carriedFrom}，未完成顺延到今天`);
      pills.appendChild(carry);
    }

    bodyEl.append(title, pills);
    row.append(checkbox, bodyEl);

    const focus = doc.createElement('button');
    focus.type = 'button';
    focus.className = 'tend-day-focus';
    focus.setAttribute('data-tend-day-task-focus', task.id);
    setIcon(focus, BOLT_ICON);
    const running = isTimerFor(task.id);
    focus.classList.toggle('tend-on', running);
    focus.setAttribute('aria-pressed', running ? 'true' : 'false');
    focus.setAttribute(
      'aria-label',
      running ? `停止专注：${task.title}` : `开始专注：${task.title}`,
    );
    focus.setAttribute('title', running ? '停止专注' : '开始专注');
    focus.addEventListener('click', (event) => {
      // 只控制计时，不切换完成（原型把闪电等同勾选，是桩）。
      event.stopPropagation();
      void toggleFocus(task.id);
    });
    row.appendChild(focus);

    row.addEventListener('click', () => void toggleTask(task));
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void toggleTask(task);
      }
    });

    return row;
  }

  // ---- F-39 勾选写回 ----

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

  // ---- F-35 去四象限并聚焦快速输入 ----

  function addTask(): void {
    ctx.navigate('todo');
    if (focusTimer !== null) clearTimeout(focusTimer);
    // 视图在 navigate 后立刻被壳清理，因此这个定时器不能因为 disposed 而失效；
    // 落地前再确认四象限确实可见，避免用户在 80ms 内又切走时抢焦点。
    focusTimer = setTimeout(() => {
      focusTimer = null;
      const doc2 = root.ownerDocument;
      const section = doc2.querySelector<HTMLElement>('.tend-view[data-tend-view="todo"]');
      if (!section || section.hidden) return;
      section.querySelector<HTMLInputElement>('.tend-todo-input')?.focus?.();
    }, 80);
  }

  // ---- F-36 番茄钟 ----

  function isTimerFor(taskId: string | undefined): boolean {
    return state.timer !== null && state.timer.taskId === taskId;
  }

  function timerElapsedSeconds(): number {
    if (!state.timer) return 0;
    return Math.max(0, Math.floor((ctx.clock.now().getTime() - state.timer.startedAt) / 1000));
  }

  function paintTimer(): void {
    const running = state.timer !== null;
    focusButton.classList.toggle('tend-on', running);
    focusButton.setAttribute('aria-pressed', running ? 'true' : 'false');
    const elapsed = running ? timerElapsedSeconds() : 0;
    focusLabel.textContent = running
      ? `${state.timer?.taskId ? '专注中' : '今日专注'} ${formatTimer(elapsed)}`
      : '专注';
    // 行内按钮与 header 的状态同步（不重建整行，避免点 ⚡ 时丢失焦点）
    for (const button of root.querySelectorAll<HTMLElement>('[data-tend-day-task-focus]')) {
      const taskId = button.getAttribute('data-tend-day-task-focus') ?? undefined;
      const on = isTimerFor(taskId);
      button.classList.toggle('tend-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.setAttribute('title', on ? '停止专注' : '开始专注');
    }
  }

  async function toggleFocus(taskId: string | undefined): Promise<void> {
    if (state.timer && state.timer.taskId === taskId) {
      await stopTimer();
      return;
    }
    if (state.timer) await stopTimer();
    await startTimer(taskId);
  }

  async function startTimer(taskId: string | undefined): Promise<void> {
    state.timer = { taskId, startedAt: ctx.clock.now().getTime() };
    try {
      await ctx.plugin.setTimerStatus?.('running');
    } catch (error) {
      toast(`计时状态写入失败：${(error as Error).message}`);
    }
    const task = taskId ? state.tasks.find((item) => item.id === taskId) : undefined;
    toast(task ? `开始专注「${task.title}」` : '开始今日专注');
    paintTimer();
  }

  async function stopTimer(): Promise<void> {
    if (!state.timer) return;
    const elapsed = timerElapsedSeconds();
    const taskId = state.timer.taskId;
    state.timer = null;
    try {
      if (elapsed > 0) await ctx.plugin.addTimerSeconds?.(elapsed);
      await ctx.plugin.setTimerStatus?.('idle');
    } catch (error) {
      toast(`专注秒数累加失败：${(error as Error).message}`);
    } finally {
      paintTimer();
    }
    const task = taskId ? state.tasks.find((item) => item.id === taskId) : undefined;
    const name = task ? `「${task.title}」` : '今日专注';
    toast(elapsed > 0 ? `${name}已记录 ${formatTimer(elapsed)}` : `${name}已停止`);
  }

  // ---- F-41 任务结果写回 ----

  async function applyResult(result: TaskResult): Promise<void> {
    if (!repository) return;
    const id = state.resultTargetId;
    if (!id) {
      toast('先选一条今日任务');
      return;
    }
    const task = state.tasks.find((item) => item.id === id);
    if (!task) {
      toast('任务已不在今日列表中');
      await refresh();
      return;
    }
    try {
      await repository.updateTask(id, { result }, task.raw);
      toast(`已记录「${resultLabel(result)}」`);
      await refresh();
    } catch (error) {
      toast(`结果写入失败：${(error as Error).message}`);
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
    const today = todayLocal(ctx.clock.now());
    if (today !== state.today) {
      state.today = today;
      paint();
      return;
    }
    if (state.timer) paintTimer();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    // 注意：不清理 focusTimer——从「＋任务」跳到四象限时视图已被卸载，
    // 但聚焦输入框仍应发生（定时器内部会确认四象限可见）。
    focusTimer = null;
    // 切走视图时把进行中的专注结算掉，避免秒数丢失。
    if (state.timer) {
      const elapsed = timerElapsedSeconds();
      const pending = elapsed > 0 ? ctx.plugin.addTimerSeconds?.(elapsed) : undefined;
      void Promise.resolve(pending).catch(() => undefined);
      void ctx.plugin.setTimerStatus?.('idle').catch(() => undefined);
      state.timer = null;
    }
    unsubscribe();
    unsubscribeClock();
    ctx.root.removeEventListener('tend:day-today', onTodayIntent);
    root.remove();
  });

  // 上次会话遗留的 running 状态无法恢复起点（data.json 不存任务与时刻），
  // 这里落到 idle，绝不伪造正在计时。
  if (ctx.plugin.settings?.timerStatus === 'running') {
    void ctx.plugin.setTimerStatus?.('idle');
  }

  paint();
  void refresh();
};
