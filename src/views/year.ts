/**
 * 年待办（F-57–F-60）。
 *
 * 布局对照 orig-B-topnav.html：标题卡（`YYYY 年` + 本年完成数 / 总数 + 翻页）
 * 下方 6 列 × 2 行的十二张月卡；每张 = 月份 + `完成 N · 逾期 M` + 进度条。
 *
 * 与原型刻意不同（原型是写死 / 伪随机）：
 * - 无论当年还是其他年份，十二张月卡都从仓库现算，不用 `(i*3+…) % 9`；
 * - 进度条宽度 = 该月落格任务数 / 全年最多的那个月，不是随手编的数值；
 * - 「完成」「逾期」按 `status` 与 `📅`（或 `⏳`）现算，不另存盘；
 * - 点月卡登记目标年月并切到月待办（真下钻），不弹「查看 X 月 详情」的 toast。
 */
import type { Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import {
  buildYear,
  formatMonthCard,
  formatYearMeta,
  shiftYear,
  yearTitle,
  type YearMonthCard,
  type YearSummary,
} from '../model/year';
import { requestMonthFocus } from '../model/monthFocus';
import { todayLocal } from '../storage/date';
import { setIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import { monthLabel } from '../i18n/datetime';
import type { ViewRenderer } from './types';
import { createLoadingState, peekTasks } from './loading';

const ARROW_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

/** 渲染年待办。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;

  const state = {
    year: ctx.clock.now().getFullYear(),
    today: todayLocal(ctx.clock.now()),
    tasks: [] as Task[],
    loading: false,
    pendingReload: false,
    disposed: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-year';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- F-57 / F-59 标题 + 翻页 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-year-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-year-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-year-title';
  const headingYear = createSpanIn(doc);
  headingYear.className = 'tend-year-range';
  const meta = createSpanIn(doc);
  meta.className = 'tend-year-meta';
  heading.append(headingYear, meta);
  // 原型标题下没有说明行，也不再往页头叠新的渐变。
  headText.append(heading);

  const actions = createDivIn(doc);
  actions.className = 'tend-year-actions';

  const prev = navButton('‹', t('year.prev'));
  prev.setAttribute('data-tend-year-prev', '');
  const thisYear = navButton(t('year.thisYear'), t('year.thisYearTitle'));
  thisYear.setAttribute('data-tend-year-today', '');
  thisYear.classList.add('tend-year-todaybtn');
  const next = navButton('›', t('year.next'));
  next.setAttribute('data-tend-year-next', '');
  actions.append(prev, thisYear, next);
  head.append(headText, actions);

  // ---- F-58 十二月卡 ----
  const board = createDivIn(doc);
  board.className = 'tend-year-board';
  board.setAttribute('role', 'list');

  const empty = createElIn(doc, 'p');
  empty.className = 'tend-year-empty';
  empty.hidden = true;
  empty.textContent = t('year.empty');

  root.append(head, board, empty);

  const toast = (message: string): void => ctx.toast.show(message);

  function navButton(label: string, title: string): HTMLButtonElement {
    const button = createElIn(doc, 'button');
    button.type = 'button';
    button.className = 'tend-year-navbtn';
    button.textContent = label;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  }

  prev.addEventListener('click', () => {
    state.year = shiftYear(state.year, -1);
    paint();
  });
  next.addEventListener('click', () => {
    state.year = shiftYear(state.year, 1);
    paint();
  });
  thisYear.addEventListener('click', () => {
    state.year = ctx.clock.now().getFullYear();
    paint();
  });

  // ---- 数据 ----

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
      const tasks = await repository.listTasks();
      if (state.disposed) return;
      state.tasks = tasks;
      paint();
    } catch (error) {
      if (!state.disposed) toast(t('year.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  // ---- 渲染 ----

  function paint(): void {
    if (state.disposed) return;
    state.today = todayLocal(ctx.clock.now());
    const summary = buildYear(state.tasks, state.year, state.today);

    headingYear.textContent = yearTitle(summary.year);
    meta.textContent = formatYearMeta(summary);
    heading.setAttribute(
      'aria-label',
      t('year.headingAria', {
        title: yearTitle(summary.year),
        meta: formatYearMeta(summary),
        overdue: summary.overdue,
      }),
    );
    root.setAttribute('data-tend-year', String(summary.year));

    paintBoard(summary);
  }

  function paintBoard(summary: YearSummary): void {
    board.textContent = '';
    for (const card of summary.months) board.appendChild(buildCard(card, summary));
    empty.hidden = summary.total > 0;
    board.hidden = summary.total === 0;
  }

  function buildCard(card: YearMonthCard, summary: YearSummary): HTMLElement {
    // 用 div + role=button：卡片里是多行块级内容，放进 <button> 不合内容模型。
    const el = createDivIn(doc);
    el.className = 'tend-year-card';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('data-tend-year-month', String(card.month));
    el.setAttribute('role', 'listitem');
    el.setAttribute(
      'aria-label',
      t('year.cardAria', {
        year: summary.year,
        month: card.month,
        monthName: monthLabel(card.month - 1),
        detail: formatMonthCard(card),
        total: card.total,
      }),
    );
    el.setAttribute(
      'title',
      t('year.cardTitle', {
        year: summary.year,
        month: card.month,
        monthName: monthLabel(card.month - 1),
      }),
    );

    const headEl = createDivIn(doc);
    headEl.className = 'tend-year-cardhead';
    const name = createSpanIn(doc);
    name.className = 'tend-year-month';
    name.textContent = card.label;
    const count = createSpanIn(doc);
    count.className = 'tend-year-count';
    count.setAttribute('data-tend-year-total', String(card.month));
    // 右上角与条子同口径，显示完成数；空月 / 完成 0 也显示 0，不留白。
    // 任务总数仍保留在 aria-label 的「共 N 项」里。
    count.textContent = String(card.done);
    headEl.append(name, count);

    const bar = createDivIn(doc);
    bar.className = 'tend-year-bar';
    const fill = createElIn(doc, 'i');
    fill.className = 'tend-year-barfill';
    fill.setAttribute('data-tend-year-ratio', String(card.month));
    fill.style.width = `${card.ratio}%`;
    // 条子跟完成数同口径：完成 0 就是空条，不再补一段「有数据」的短条。
    if (card.done > 0) fill.classList.add('tend-year-barfill-min');
    bar.appendChild(fill);

    const detail = createDivIn(doc);
    detail.className = 'tend-year-detail';
    detail.setAttribute('data-tend-year-detail', String(card.month));
    detail.textContent = formatMonthCard(card);

    const arrow = createSpanIn(doc);
    arrow.className = 'tend-year-arrow';
    setIcon(arrow, ARROW_ICON);

    el.append(headEl, bar, detail, arrow);

    const open = (): void => {
      requestMonthFocus(summary.year, card.month);
      ctx.navigate('month');
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });

    return el;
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
    // 跨天会改变「逾期」的判定，只在跨天时重画。
    if (todayLocal(ctx.clock.now()) !== state.today) paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeClock();
    root.remove();
  });

  const tasksSnapshot = peekTasks(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  paint();
  if (tasksSnapshot === null) loadingState.show();
  void refresh();
};
