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
import { setIcon, setIconText, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { language, t } from '../i18n';
import { openNewTaskModal } from '../ui/newTaskModal';
import { mountTodayFocusCard } from '../ui/todayFocusCard';
import { createTaskQuickActionsController } from '../ui/taskQuickActions';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import { subscribeRepositoryRefresh } from '../ui/refreshThrottle';
import { buildRenderSignature, contentFingerprint } from './renderSignature';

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
  Q1: t('day.quadrant.q1'),
  Q2: t('day.quadrant.q2'),
  Q3: t('day.quadrant.q3'),
  Q4: t('day.quadrant.q4'),
};

const DAY_LIST_PAGE_SIZE = 100;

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
    /** 当前列表可见行数上限。 */
    visibleLimit: DAY_LIST_PAGE_SIZE,
  };

  const root = createDivIn(doc);
  root.className = 'tend-day';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);
  const focusSlot = createDivIn(doc);
  focusSlot.className = 'tend-today-focus-slot';
  const quickActions = createTaskQuickActionsController({
    doc,
    repository: ctx.plugin.repository,
    projects: () => state.projects,
    today: () => state.today,
    focusTimer: ctx.focusTimer,
    toast: (message) => ctx.toast.show(message),
    onChanged: () => {
      void refresh();
    },
  });
  const focusCard = mountTodayFocusCard({
    container: focusSlot,
    doc,
    tasks: state.tasks,
    projects: state.projects,
    today: state.today,
    onToggle: (task) => toggleTask(task),
    onBeforeRender: (container) => quickActions.pruneWithin(container),
    onRowMount: (row, task) => quickActions.attach(row, task),
  });

  // ---- F-34 标题栏 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-day-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-day-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-day-title';
  const headingDate = createSpanIn(doc);
  headingDate.className = 'tend-day-date';
  const meta = createSpanIn(doc);
  meta.className = 'tend-day-meta';
  heading.append(headingDate, meta);
  const sub = createElIn(doc, 'p');
  sub.className = 'tend-day-sub';
  // 原型用词：关键词加粗，不把 ⏳ / 📅 token 符号写进说明。
  sub.append(t('day.scope.prefix'));
  const todayScope = createElIn(doc, 'b');
  todayScope.textContent = t('day.scope.today');
  const targetDate = createElIn(doc, 'b');
  targetDate.textContent = t('day.scope.target');
  sub.append(todayScope, ' + ', targetDate, t('day.scope.suffix'));
  headText.append(heading, sub);

  const actions = createDivIn(doc);
  actions.className = 'tend-day-actions';

  const addButton = createElIn(doc, 'button');
  addButton.type = 'button';
  addButton.className = 'tend-day-btn';
  addButton.setAttribute('data-tend-day-add', '');
  setIconText(addButton, PLUS_ICON, t('day.addTask'));
  addButton.setAttribute('title', t('day.addTaskTitle'));
  addButton.addEventListener('click', () => addTask());

  const focusButton = createElIn(doc, 'button');
  focusButton.type = 'button';
  focusButton.className = 'tend-day-btn';
  focusButton.setAttribute('data-tend-day-focus', '');
  const focusIcon = createSpanIn(doc);
  focusIcon.className = 'tend-day-btnico';
  setIcon(focusIcon, BOLT_ICON);
  const focusLabel = createSpanIn(doc);
  focusLabel.textContent = t('day.focus');
  focusButton.append(focusIcon, focusLabel);
  focusButton.addEventListener('click', () => void toggleFocus(undefined));

  // ---- M6-4 批量结转：只做「逾期 / 今日到期」这一件事 ----
  const carryButton = createElIn(doc, 'button');
  carryButton.type = 'button';
  carryButton.className = 'tend-day-btn tend-day-btn-carry';
  carryButton.setAttribute('data-tend-day-carry-all', '');
  carryButton.setAttribute('title', t('day.carryoverTitle'));
  carryButton.textContent = t('day.carryover');
  carryButton.addEventListener('click', () => void runCarryover());

  const reviewButton = createElIn(doc, 'button');
  reviewButton.type = 'button';
  reviewButton.className = 'tend-day-btn';
  reviewButton.setAttribute('data-tend-day-review', '');
  reviewButton.setAttribute('title', t('day.reviewTitle'));
  reviewButton.setAttribute('aria-label', t('day.reviewTitle'));
  reviewButton.textContent = t('day.review');
  reviewButton.addEventListener('click', () => void openReview());

  actions.append(addButton, carryButton, focusButton, reviewButton);
  head.append(headText, actions);

  // ---- F-38 时间轴列表 ----
  const body = createDivIn(doc);
  body.className = 'tend-day-body';

  const listCard = createElIn(doc, 'section');
  listCard.className = 'tend-day-card tend-day-listcard';
  const listHead = createElIn(doc, 'h3');
  listHead.className = 'tend-day-cardhead';
  listHead.textContent = t('day.timeline');
  const list = createDivIn(doc);
  list.className = 'tend-day-list';
  list.setAttribute('role', 'list');
  listCard.append(listHead, list);

  // ---- F-40 / F-41 右侧：完成度 + 任务结果 ----
  const side = createElIn(doc, 'section');
  side.className = 'tend-day-card tend-day-side';

  const progressHead = createElIn(doc, 'h3');
  progressHead.className = 'tend-day-cardhead';
  progressHead.textContent = t('day.progressTitle');

  const ringWrap = createDivIn(doc);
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

  const ringText = createDivIn(doc);
  ringText.className = 'tend-day-ringtext';
  const ringPercent = createDivIn(doc);
  ringPercent.className = 'tend-day-percent';
  const ringCaption = createDivIn(doc);
  ringCaption.className = 'tend-day-caption';
  ringText.append(ringPercent, ringCaption);
  ringWrap.append(svg, ringText);

  const resultHead = createElIn(doc, 'h3');
  resultHead.className = 'tend-day-cardhead tend-day-resulthead';
  const resultHeadLabel = createSpanIn(doc);
  resultHeadLabel.textContent = t('day.result.title');
  const resultHeadSub = createSpanIn(doc);
  resultHeadSub.className = 'tend-day-resultsub';
  resultHeadSub.textContent = t('day.result.sub');
  resultHead.append(resultHeadLabel, resultHeadSub);

  // 原型这组视觉只有「任务结果 完成情况」+ 编号汇总；「先选任务再点一档结果」的
  // 能力保留在一个只读屏的选择器里，不占可见版面（说明行同理去掉）。
  const resultTarget = createElIn(doc, 'select');
  resultTarget.className = 'tend-day-select';
  resultTarget.setAttribute('aria-label', t('day.result.targetAria'));
  resultTarget.setAttribute('data-tend-day-result-target', '');
  resultTarget.addEventListener('change', () => {
    state.resultTargetId = resultTarget.value || null;
    paintResults();
  });

  const resultPick = createDivIn(doc);
  resultPick.className = 'tend-day-resultpick tend-sr-only';
  resultPick.append(resultTarget);

  const resultPills = createDivIn(doc);
  resultPills.className = 'tend-day-resultpills';
  const resultButtons = new Map<TaskResult, HTMLButtonElement>();
  TASK_RESULTS.forEach((result, index) => {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-day-resultpill';
    button.setAttribute('data-tend-day-result', result);
    button.setAttribute('aria-pressed', 'false');
    // 原型是「1 顺利 / 2 完成 / 3 部分 / 4 待定」的编号状态汇总。
    const order = createElIn(doc, 'i');
    order.className = 'tend-day-resultnum';
    order.setAttribute('aria-hidden', 'true');
    order.textContent = String(index + 1);
    const label = createSpanIn(doc);
    label.textContent = resultLabel(result);
    const count = createElIn(doc, 'b');
    count.textContent = '0';
    button.append(order, label, count);
    button.addEventListener('click', () => void applyResult(result));
    resultPills.appendChild(button);
    resultButtons.set(result, button);
  });

  side.append(progressHead, ringWrap, resultHead, resultPick, resultPills);

  body.append(listCard, side);

  // ---- F-43 空态 ----
  const empty = createElIn(doc, 'section');
  empty.className = 'tend-day-empty';
  empty.hidden = true;
  const emptyIcon = createDivIn(doc);
  emptyIcon.className = 'tend-day-emptyico';
  setIcon(
    emptyIcon,
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3.4" y="4.6" width="17.2" height="15.4" rx="3.2"/><path d="M3.4 9.4h17.2"/>' +
      '<path d="M8.6 13.4h6.8M8.6 16.4h4.2"/></svg>',
  );
  const emptyText = createElIn(doc, 'p');
  emptyText.className = 'tend-day-emptytext';
  emptyText.textContent = t('day.empty.text');
  const emptyButton = createElIn(doc, 'button');
  emptyButton.type = 'button';
  emptyButton.className = 'tend-day-btn tend-day-emptybtn';
  emptyButton.setAttribute('data-tend-day-empty-go', '');
  emptyButton.textContent = t('day.empty.action');
  emptyButton.addEventListener('click', () => ctx.navigate('todo'));
  empty.append(emptyIcon, emptyText, emptyButton);

  root.append(head, focusSlot, body, empty);

  const toast = (message: string): void => ctx.toast.show(message);
  let lastRenderSignature: string | null = null;

  function renderSignature(): string | null {
    return buildRenderSignature(repository, [
      todayLocal(ctx.clock.now()),
      language,
      state.resultTargetId,
      contentFingerprint(state.projects),
    ]);
  }

  // 命令「跳到今日」：与日待办里的「今天」同一效果 —— 查看日重置为今天并重绘。
  const onTodayIntent = (): void => {
    if (state.disposed) return;
    state.today = todayLocal(ctx.clock.now());
    paint();
  };
  ctx.root.addEventListener('tend:day-today', onTodayIntent);

  // ---- 数据加载 ----

  const refresh = async (): Promise<void> => {
    if (!repository || typeof repository.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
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
      const signature = renderSignature();
      if (signature === null || signature !== lastRenderSignature) {
        paint();
        if (signature !== null) lastRenderSignature = signature;
      }
    } catch (error) {
      if (!state.disposed) toast(t('day.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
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
    quickActions.reset();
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
    focusCard.update({ tasks: state.tasks, projects: state.projects, today: state.today });

    list.textContent = '';
    const hasAny = rows.length > 0;
    body.hidden = !hasAny;
    empty.hidden = hasAny;
    if (!hasAny) return;

    for (const entry of rows.slice(0, state.visibleLimit)) {
      list.appendChild(buildRow(entry));
    }
    if (rows.length > state.visibleLimit) {
      const remaining = rows.length - state.visibleLimit;
      const moreWrap = createDivIn(doc);
      moreWrap.className = 'tend-todo-loadmore';
      const moreButton = createElIn(doc, 'button');
      moreButton.type = 'button';
      moreButton.className = 'ot-load-more';
      moreButton.setAttribute('data-tend-day-load-more', '');
      moreButton.textContent = t('table.loadMore', { count: remaining });
      moreButton.addEventListener('click', () => {
        state.visibleLimit += DAY_LIST_PAGE_SIZE;
        paint();
      });
      moreWrap.appendChild(moreButton);
      list.appendChild(moreWrap);
    }
  }

  /** 批量结转按钮的可点状态与数字：没有候选就禁用，不摆假按钮。 */
  function paintCarryover(): void {
    const candidates = selectCarryoverCandidates(state.tasks, state.today);
    carryButton.textContent = formatCarryoverLabel(candidates);
    carryButton.disabled = candidates.length === 0;
    carryButton.setAttribute('aria-label', formatCarryoverLabel(candidates));
  }

  /** 批量结转：计划日补成今天，截止日原样保留（逾期事实不能抹掉）。 */
  async function runCarryover(): Promise<void> {
    if (!repository) return;
    if (carryButton.disabled) {
      // 没有候选时按钮是禁用的，这里再兜一层：键盘 / 程序触发也不该写盘
      toast(formatCarryoverLabel([]));
      return;
    }
    const candidates = selectCarryoverCandidates(state.tasks, state.today);
    if (!candidates.length) {
      toast(formatCarryoverLabel([]));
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
      toast(t('day.carryoverFailed', { error: (error as Error).message }));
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
      t('day.progressAria', {
        percent: summary.percent,
        progress: formatDayProgress(summary),
      }),
    );
  }

  function paintResults(rows: DayEntry[] = entries()): void {
    const counts = countResults(rows);
    const initialCurrent = rows.find((entry) => entry.task.id === state.resultTargetId);
    for (const [result, button] of resultButtons) {
      const badge = button.querySelector('b');
      if (badge) badge.textContent = String(counts[result]);
      const pressed = initialCurrent ? resultOf(initialCurrent.task) === result : false;
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      button.classList.toggle('tend-on', pressed);
    }

    const previous = state.resultTargetId;
    resultTarget.textContent = '';
    if (!rows.length) {
      const option = createElIn(doc, 'option');
      option.value = '';
      option.textContent = t('day.result.empty');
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
    const optionRows = rows.slice(0, state.visibleLimit);
    if (
      state.resultTargetId &&
      !optionRows.some((entry) => entry.task.id === state.resultTargetId)
    ) {
      const selectedEntry = rows.find((entry) => entry.task.id === state.resultTargetId);
      if (selectedEntry) optionRows.push(selectedEntry);
    }
    for (const entry of optionRows) {
      const option = createElIn(doc, 'option');
      option.value = entry.task.id;
      option.textContent =
        entry.task.status === 'done'
          ? t('day.result.doneOption', { title: entry.task.title })
          : entry.task.title;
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
    const row = createElIn(doc, 'article');
    row.className = 'tend-day-task';
    row.setAttribute('data-tend-day-task', task.id);
    row.setAttribute('data-tend-day-source', entry.source);
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    if (task.status === 'done') row.classList.add('tend-day-task-done');
    if (entry.source === 'carryover') row.classList.add('tend-day-task-carry');

    const checkbox = createElIn(doc, 'button');
    checkbox.type = 'button';
    checkbox.className = 'tend-day-cb';
    checkbox.setAttribute('role', 'checkbox');
    checkbox.setAttribute('aria-checked', task.status === 'done' ? 'true' : 'false');
    checkbox.setAttribute(
      'aria-label',
      task.status === 'done'
        ? t('day.checkbox.uncheck', { title: task.title })
        : t('day.checkbox.check', { title: task.title }),
    );
    setIcon(checkbox, CHECK_ICON);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleTask(task);
    });

    const bodyEl = createDivIn(doc);
    bodyEl.className = 'tend-day-taskbody';

    const title = createDivIn(doc);
    title.className = 'tend-day-tasktitle';
    title.textContent = task.title || t('day.untitled');

    const pills = createDivIn(doc);
    pills.className = 'tend-day-pills';
    if (task.quadrant) {
      const quadrant = createSpanIn(doc);
      quadrant.className = `tend-day-pill tend-day-pill-q tend-day-pill-${task.quadrant.toLowerCase()}`;
      quadrant.textContent = task.quadrant;
      quadrant.setAttribute('title', QUADRANT_LABEL[task.quadrant]);
      pills.appendChild(quadrant);
    }
    if (task.estimatedMinutes !== undefined && task.estimatedMinutes > 0) {
      const estimate = createSpanIn(doc);
      estimate.className = 'tend-day-pill tend-day-pill-est';
      estimate.textContent = formatDuration(task.estimatedMinutes);
      estimate.setAttribute('title', t('day.estimateTitle', { minutes: task.estimatedMinutes }));
      pills.appendChild(estimate);
    }
    const project = projectOf(task.projectId);
    if (project || task.projectId) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-day-pill tend-day-pill-project';
      pill.textContent = project?.name ?? task.projectId ?? '';
      pill.setAttribute('title', t('day.projectTitle', { name: project?.name ?? task.projectId ?? '' }));
      pills.appendChild(pill);
    }
    const completed = formatCompletedAtLabel(task.completedAt);
    if (completed) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-day-pill tend-day-pill-done';
      pill.textContent = completed;
      pill.setAttribute('title', t('day.completedTitle', { date: task.completedAt ?? '' }));
      pills.appendChild(pill);
    }
    const result = resultOf(task);
    if (result) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-day-pill tend-day-pill-result';
      pill.setAttribute('data-tend-day-row-result', result);
      pill.textContent = resultLabel(result);
      pills.appendChild(pill);
    }
    // 到期 / 逾期标记：与月 / 年视图同一套视觉词，已完成的结转项不再标记。
    const tone = dueTone(task, state.today);
    if (tone) {
      const due = createSpanIn(doc);
      due.className = `tend-day-pill tend-day-pill-${tone}`;
      due.setAttribute('data-tend-due-tone', tone);
      due.textContent = dueToneLabel(tone);
      due.setAttribute(
        'title',
        t('day.dueTitle', { label: dueToneLabel(tone), date: task.dueDate ?? '' }),
      );
      pills.appendChild(due);
    }
    if (entry.source === 'carryover' && entry.carriedFrom) {
      const carry = createSpanIn(doc);
      carry.className = 'tend-day-carry';
      carry.setAttribute('data-tend-day-carry', entry.carriedFrom);
      carry.textContent = t('day.carryover.from', {
        date: formatMonthDay(entry.carriedFrom),
      });
      carry.setAttribute('title', t('day.carryover.hint', { date: entry.carriedFrom }));
      pills.appendChild(carry);
    }

    bodyEl.append(title, pills);
    row.append(checkbox, bodyEl);

    const focus = createElIn(doc, 'button');
    focus.type = 'button';
    focus.className = 'tend-day-focus';
    focus.setAttribute('data-tend-day-task-focus', task.id);
    setIcon(focus, BOLT_ICON);
    const running = isTimerFor(task.id);
    focus.classList.toggle('tend-on', running);
    focus.setAttribute('aria-pressed', running ? 'true' : 'false');
    focus.setAttribute(
      'aria-label',
      running
        ? t('day.focus.stopAria', { title: task.title })
        : t('day.focus.startAria', { title: task.title }),
    );
    focus.setAttribute('title', running ? t('day.focus.stop') : t('day.focus.start'));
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
    quickActions.attach(row, task);

    return row;
  }

  // ---- F-39 勾选写回 ----

  async function toggleTask(task: Task): Promise<void> {
    if (!repository) return;
    const next = task.status === 'done' ? 'open' : 'done';
    try {
      await repository.updateTask(task.id, { status: next }, task.raw);
      toast(next === 'done' ? t('day.toast.done') : t('day.toast.reopened'));
      await refresh();
    } catch (error) {
      toast(
        next === 'done'
          ? t('day.toast.completeFailed', { error: (error as Error).message })
          : t('day.toast.restoreFailed', { error: (error as Error).message }),
      );
      await refresh();
    }
  }

  // ---- F-35 打开全局新建任务弹框（0.8 去掉就地输入栏） ----

  function addTask(): void {
    if (ctx.openNewTask) {
      ctx.openNewTask({ defaultDate: state.today });
      return;
    }
    openNewTaskModal({
      container: ctx.root,
      doc,
      repository: ctx.plugin.repository,
      projects: state.projects,
      today: state.today,
      defaultDate: state.today,
      toast: (message) => toast(message),
      resolveLanding: (date) => ctx.plugin.resolveTaskLanding?.(date),
    });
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
      ? state.timer?.taskId
        ? t('day.timer.focusing', { time: formatTimer(elapsed) })
        : t('day.timer.todayFocus', { time: formatTimer(elapsed) })
      : t('day.focus');
    // 行内按钮与 header 的状态同步（不重建整行，避免点 ⚡ 时丢失焦点）
    for (const button of root.querySelectorAll<HTMLElement>('[data-tend-day-task-focus]')) {
      const taskId = button.getAttribute('data-tend-day-task-focus') ?? undefined;
      const on = isTimerFor(taskId);
      button.classList.toggle('tend-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.setAttribute('title', on ? t('day.focus.stop') : t('day.focus.start'));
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
      toast(t('day.timer.statusFailed', { error: (error as Error).message }));
    }
    const task = taskId ? state.tasks.find((item) => item.id === taskId) : undefined;
    toast(
      task
        ? t('day.timer.startedTask', { title: task.title })
        : t('day.timer.startedToday'),
    );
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
      toast(t('day.timer.accumulateFailed', { error: (error as Error).message }));
    } finally {
      paintTimer();
    }
    const task = taskId ? state.tasks.find((item) => item.id === taskId) : undefined;
    if (elapsed > 0) {
      toast(
        task
          ? t('day.timer.recordedTask', { title: task.title, time: formatTimer(elapsed) })
          : t('day.timer.recordedToday', { time: formatTimer(elapsed) }),
      );
    } else {
      toast(task ? t('day.timer.stoppedTask', { title: task.title }) : t('day.timer.stoppedToday'));
    }
  }

  // ---- F-41 任务结果写回 ----

  async function applyResult(result: TaskResult): Promise<void> {
    if (!repository) return;
    const id = state.resultTargetId;
    if (!id) {
      toast(t('day.result.pickFirst'));
      return;
    }
    const task = state.tasks.find((item) => item.id === id);
    if (!task) {
      toast(t('day.result.gone'));
      await refresh();
      return;
    }
    try {
      await repository.updateTask(id, { result }, task.raw);
      toast(t('day.result.recorded', { result: resultLabel(result) }));
      await refresh();
    } catch (error) {
      toast(t('day.result.failed', { error: (error as Error).message }));
      await refresh();
    }
  }

  // ---- 订阅与清理 ----

  const unsubscribe = subscribeRepositoryRefresh(repository, refresh, undefined, ctx.suspension);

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
    focusCard.destroy();
    quickActions.destroy();
    ctx.root.removeEventListener('tend:day-today', onTodayIntent);
    root.remove();
  });

  // 上次会话遗留的 running 状态无法恢复起点（data.json 不存任务与时刻），
  // 这里落到 idle，绝不伪造正在计时。
  if (ctx.plugin.settings?.timerStatus === 'running') {
    void ctx.plugin.setTimerStatus?.('idle');
  }

  const tasksSnapshot = peekTasks(repository);
  const projectsSnapshot = peekProjects(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  paint();
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};
