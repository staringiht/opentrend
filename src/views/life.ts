/**
 * 人生热力图（F-66–F-70）。
 *
 * 布局对照 orig-B-topnav.html：顶部一张卡（标题 + 起点 / 第 N 年 + 图例），
 * 下面一张卡里每年一行、每行 53 格，横向可滚动。
 *
 * 与原型刻意不同（原型是写死 / 伪随机）：
 * - 颜色来自全库任务行 `✅ YYYY-MM-DD` 的真实周计数，不是 `(y*37+w*11)%100`；
 * - 起点来自设置项 `lifetimeStartDate`，默认空串；空 / 非法时按库里最早一条
 *   `✅` 所在年回落，再退到今年，绝不写死某个生日；
 * - 点格子真的筛选出该周已完成任务列表（不是一句「有记录 / 空白」的 toast）；
 * - 悬停有真实 tooltip（`YYYY 第 N 周 · 完成 N 项`），无数据周也显示 0 项，
 *   并保持最浅档而不是留空白格。
 */
import type { Project, Task } from '../model/types';
import type { TendRepository } from '../model/repository';
import {
  buildLifeHeatmap,
  levelRange,
  lifeStartHint,
  lifeStartLabel,
  lifeWeekRange,
  lifeWeekTooltip,
  tasksInWeek,
  type LifeHeatmap,
  type LifeWeek,
  type LifeYear,
} from '../model/life';
import { resolveProject } from '../model/todo';
import { todayLocal } from '../storage/date';
import { setIcon, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';

const LIFE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="8" cy="8" r="2.1" fill="currentColor" fill-opacity=".28"/>' +
  '<circle cx="16" cy="8" r="2.1" fill="currentColor" fill-opacity=".7"/>' +
  '<circle cx="8" cy="16" r="2.1" fill="currentColor"/>' +
  '<circle cx="16" cy="16" r="2.1" fill="currentColor" fill-opacity=".45"/></svg>';

/** 色阶中文说明：给图例与 tooltip 的辅助文字用，颜色不是唯一信息。 */
const LEVEL_LABELS = [
  t('life.level.none'),
  t('life.level.little'),
  t('life.level.some'),
  t('life.level.more'),
  t('life.level.most'),
] as const;

/** 渲染人生热力图。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const repository: TendRepository | undefined = ctx.plugin.repository;

  const state = {
    today: todayLocal(ctx.clock.now()),
    tasks: [] as Task[],
    projects: [] as Project[],
    selected: null as { year: number; week: number } | null,
    loading: false,
    pendingReload: false,
    disposed: false,
    /** 上一次渲染时用过的起点，用于在设置变化后重新计算。 */
    startSetting: ctx.plugin.settings.lifetimeStartDate ?? '',
  };

  const root = createDivIn(doc);
  root.className = 'tend-life';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- F-66 头部 ----
  const head = createElIn(doc, 'section');
  head.className = 'tend-life-head';

  const headText = createDivIn(doc);
  headText.className = 'tend-life-headtext';
  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-life-title';
  const icon = createSpanIn(doc);
  icon.className = 'tend-life-titleico';
  setIcon(icon, LIFE_ICON);
  // 原型内页头：「人生热力图」+ <span>起点 · 第 N 年</span>。
  const headingName = createSpanIn(doc);
  headingName.className = 'tend-life-name';
  headingName.textContent = t('life.title');
  const startLabel = createSpanIn(doc);
  startLabel.className = 'tend-life-start';
  startLabel.setAttribute('data-tend-life-start', '');
  heading.append(icon, headingName, startLabel);

  const sub = createElIn(doc, 'p');
  sub.className = 'tend-life-sub';
  sub.textContent = t('life.subtitle');

  const hint = createElIn(doc, 'p');
  hint.className = 'tend-life-hint';
  hint.setAttribute('data-tend-life-hint', '');
  headText.append(heading, sub, hint);

  // ---- F-67 图例：少 + 4 档色块 + 多 ----
  const legend = createDivIn(doc);
  legend.className = 'tend-life-legend';
  legend.setAttribute('aria-label', t('life.legendAria'));
  const legendLess = createSpanIn(doc);
  legendLess.className = 'tend-life-legendend';
  legendLess.textContent = t('life.legend.less');
  legend.appendChild(legendLess);
  const legendSwatches: HTMLElement[] = [];
  for (let level = 1; level <= 4; level++) {
    const swatch = createSpanIn(doc);
    swatch.className = `tend-life-swatch tend-life-lvl${level}`;
    swatch.setAttribute('data-tend-life-legend', String(level));
    legend.appendChild(swatch);
    legendSwatches.push(swatch);
  }
  const legendMore = createSpanIn(doc);
  legendMore.className = 'tend-life-legendend';
  legendMore.textContent = t('life.legend.more');
  legend.appendChild(legendMore);
  const legendCaption = createSpanIn(doc);
  legendCaption.className = 'tend-life-legendcaption';
  legendCaption.setAttribute('data-tend-life-legend-caption', '');
  legend.appendChild(legendCaption);

  head.append(headText, legend);

  // ---- F-68 图例网格 ----
  const card = createElIn(doc, 'section');
  card.className = 'tend-life-card';

  const grid = createDivIn(doc);
  grid.className = 'tend-life-grid';
  grid.setAttribute('role', 'list');

  const scroller = createDivIn(doc);
  scroller.className = 'tend-life-scroll';
  scroller.appendChild(grid);

  card.appendChild(scroller);

  // ---- F-69 点格子的结果列表 ----
  const detail = createElIn(doc, 'section');
  detail.className = 'tend-life-detail';
  detail.hidden = true;
  detail.setAttribute('data-tend-life-detail', '');
  card.appendChild(detail);

  // ---- F-70 悬停 tooltip ----
  const tooltip = createDivIn(doc);
  tooltip.className = 'tend-life-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.setAttribute('data-tend-life-tooltip', '');
  tooltip.hidden = true;
  card.appendChild(tooltip);

  root.append(head, card);

  /** 当前绘制的热力图数据；点击 / 悬停都用同一份，不重复聚合。 */
  let heatmap: LifeHeatmap | null = null;

  function toast(message: string): void {
    ctx.toast.show(message);
  }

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
      const [tasks, projects] = await Promise.all([
        repository.listTasks(),
        typeof repository.listProjects === 'function'
          ? repository.listProjects()
          : Promise.resolve([] as Project[]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      paint();
    } catch (error) {
      if (!state.disposed) toast(t('life.loadFailed', { error: (error as Error).message }));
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
    state.startSetting = ctx.plugin.settings.lifetimeStartDate ?? '';

    const data = buildLifeHeatmap({
      tasks: state.tasks,
      today: state.today,
      settingStart: state.startSetting,
    });
    heatmap = data;

    startLabel.textContent = t('life.startWithIndex', {
      start: lifeStartLabel(data.start),
      index: data.yearIndex,
    });
    heading.setAttribute(
      'aria-label',
      t('life.headingAria', {
        start: lifeStartLabel(data.start),
        index: data.yearIndex,
        total: data.total,
      }),
    );
    hint.textContent = lifeStartHint(data.start);
    root.setAttribute('data-tend-life', `${data.start.year}-${data.endYear}`);

    paintLegend(data);
    paintGrid(data);
    paintDetail(data);
  }

  function paintLegend(data: LifeHeatmap): void {
    for (let index = 0; index < legendSwatches.length; index++) {
      const level = index + 1;
      const range = levelRange(level, data.maxCount);
      const swatch = legendSwatches[index];
      const rangeText = range
        ? t('life.legend.range', { min: range.min, max: range.max })
        : '—';
      const label = t('life.legend.swatch', {
        label: LEVEL_LABELS[level],
        range: rangeText,
      });
      swatch.setAttribute('title', label);
      swatch.setAttribute('aria-label', label);
    }
    const top = levelRange(4, data.maxCount);
    legendCaption.textContent =
      data.maxCount > 0 && top
        ? t('life.legend.caption', { min: top.min })
        : t('life.legend.empty');
  }

  function paintGrid(data: LifeHeatmap): void {
    grid.textContent = '';
    for (const year of data.years) grid.appendChild(buildYearRow(year, data));
  }

  function buildYearRow(year: LifeYear, data: LifeHeatmap): HTMLElement {
    const row = createDivIn(doc);
    row.className = 'tend-life-row';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-life-year', String(year.year));
    row.setAttribute(
      'aria-label',
      t('life.yearAria', {
        year: year.year,
        total: year.total,
        weeks: year.weeks.length,
      }),
    );

    const label = createDivIn(doc);
    label.className = 'tend-life-yearlabel';
    label.setAttribute('data-tend-life-yearlabel', String(year.year));
    const yearText = createSpanIn(doc);
    yearText.className = 'tend-life-yearnum';
    yearText.textContent = String(year.year);
    const yearCount = createSpanIn(doc);
    yearCount.className = 'tend-life-yearcount';
    if (year.total > 0) yearCount.textContent = String(year.total);
    label.append(yearText, yearCount);

    const cells = createDivIn(doc);
    cells.className = 'tend-life-weeks';
    for (const week of year.weeks) cells.appendChild(buildCell(week, data));

    row.append(label, cells);
    return row;
  }

  function buildCell(week: LifeWeek, data: LifeHeatmap): HTMLElement {
    const cell = createElIn(doc, 'button');
    cell.type = 'button';
    cell.className = `tend-life-cell tend-life-lvl${week.level}`;
    cell.setAttribute('data-tend-life-week', `${week.year}-${week.week}`);
    cell.setAttribute('data-tend-life-level', String(week.level));
    cell.setAttribute('data-tend-life-count', String(week.count));
    if (week.beforeStart) cell.classList.add('tend-life-before');
    if (week.future) cell.classList.add('tend-life-future');
    if (state.selected && state.selected.year === week.year && state.selected.week === week.week) {
      cell.classList.add('tend-life-selected');
      cell.setAttribute('aria-pressed', 'true');
    } else {
      cell.setAttribute('aria-pressed', 'false');
    }
    if (week.year === data.currentWeek.year && week.week === data.currentWeek.week) {
      cell.classList.add('tend-life-now');
    }

    const label = lifeWeekTooltip(week);
    cell.setAttribute(
      'aria-label',
      t('life.cellAria', { label, range: lifeWeekRange(week) }),
    );
    cell.setAttribute('title', label);

    const show = (): void => showTooltip(cell, label);
    const hide = (): void => hideTooltip();
    cell.addEventListener('mouseenter', show);
    cell.addEventListener('focus', show);
    cell.addEventListener('mouseleave', hide);
    cell.addEventListener('blur', hide);
    cell.addEventListener('click', () => selectWeek(week));

    return cell;
  }

  // ---- F-70 tooltip ----

  function showTooltip(cell: HTMLElement, label: string): void {
    tooltip.textContent = label;
    tooltip.hidden = false;
    // 绝对定位在卡片内：优先格子上方居中；没有布局信息（jsdom）时停在卡片左上。
    const box = card.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    const left = rect.left - box.left + rect.width / 2;
    const top = rect.top - box.top;
    tooltip.style.left = `${Math.max(4, Math.round(left))}px`;
    tooltip.style.top = `${Math.max(0, Math.round(top - 6))}px`;
    tooltip.setAttribute('data-tend-life-tooltip-for', cell.getAttribute('data-tend-life-week') ?? '');
  }

  function hideTooltip(): void {
    tooltip.hidden = true;
    tooltip.removeAttribute('data-tend-life-tooltip-for');
  }

  // ---- F-69 点格子 → 筛选该周已完成任务 ----

  function selectWeek(week: LifeWeek): void {
    const same =
      state.selected && state.selected.year === week.year && state.selected.week === week.week;
    state.selected = same ? null : { year: week.year, week: week.week };
    // 只做局部状态更新，不重新聚合：直接把选中样式与详情卡重画。
    if (heatmap) {
      for (const cell of grid.querySelectorAll<HTMLElement>('[data-tend-life-week]')) {
        const value = cell.getAttribute('data-tend-life-week') ?? '';
        const on = value === `${week.year}-${week.week}`;
        cell.classList.toggle('tend-life-selected', on);
        cell.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      paintDetail(heatmap);
    }
    if (state.selected) {
      const panel = detail.querySelector<HTMLElement>('.tend-life-detaillist');
      if (panel) panel.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function paintDetail(data: LifeHeatmap): void {
    detail.textContent = '';
    const selected = state.selected;
    if (!selected) {
      detail.hidden = true;
      return;
    }
    const year = data.years.find((item) => item.year === selected.year);
    const week = year?.weeks.find((item) => item.week === selected.week);
    if (!week) {
      detail.hidden = true;
      return;
    }

    const items = tasksInWeek(state.tasks, week.year, week.week, {
      startDate: data.start.date,
      today: data.today,
    });

    detail.hidden = false;
    detail.setAttribute('data-tend-life-selected', `${week.year}-${week.week}`);

    const headEl = createDivIn(doc);
    headEl.className = 'tend-life-detailhead';
    const title = createElIn(doc, 'h3');
    title.className = 'tend-life-detailtitle';
    title.textContent = t('life.weekTitle', { year: week.year, week: week.week });
    const meta = createSpanIn(doc);
    meta.className = 'tend-life-detailmeta';
    meta.setAttribute('data-tend-life-detailcount', '');
    meta.textContent = t('life.weekMeta', {
      range: lifeWeekRange(week),
      count: week.count,
    });
    const spacer = createDivIn(doc);
    spacer.className = 'tend-life-detailspacer';
    const close = createElIn(doc, 'button');
    close.type = 'button';
    close.className = 'tend-life-detailbtn';
    close.setAttribute('data-tend-life-close', '');
    close.textContent = t('life.collapse');
    close.setAttribute('aria-label', t('life.collapseAria'));
    close.addEventListener('click', () => {
      state.selected = null;
      for (const cell of grid.querySelectorAll<HTMLElement>('.tend-life-selected')) {
        cell.classList.remove('tend-life-selected');
        cell.setAttribute('aria-pressed', 'false');
      }
      paintDetail(data);
    });
    headEl.append(title, meta, spacer, close);

    const list = createDivIn(doc);
    list.className = 'tend-life-detaillist';
    list.setAttribute('role', 'list');
    list.setAttribute('data-tend-life-list', `${week.year}-${week.week}`);

    if (items.length === 0) {
      const empty = createElIn(doc, 'p');
      empty.className = 'tend-life-detailempty';
      empty.textContent = week.beforeStart
        ? t('life.empty.before')
        : week.future
          ? t('life.empty.future')
          : t('life.empty.none');
      list.appendChild(empty);
    } else {
      for (const task of items) list.appendChild(buildTaskRow(task));
    }

    detail.append(headEl, list);
  }

  function buildTaskRow(task: Task): HTMLElement {
    const row = createDivIn(doc);
    row.className = 'tend-life-task';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-life-task', task.id);

    const body = createDivIn(doc);
    body.className = 'tend-life-taskbody';
    const title = createDivIn(doc);
    title.className = 'tend-life-tasktitle';
    title.textContent = task.title || t('life.untitled');
    const meta = createDivIn(doc);
    meta.className = 'tend-life-taskmeta';
    const date = createSpanIn(doc);
    date.className = 'tend-life-pill tend-life-pill-date';
    date.textContent = `✅ ${task.completedAt ?? ''}`;
    meta.appendChild(date);
    if (task.quadrant) {
      const quadrant = createSpanIn(doc);
      quadrant.className = `tend-life-pill tend-life-pill-q tend-life-pill-${task.quadrant.toLowerCase()}`;
      quadrant.textContent = task.quadrant;
      meta.appendChild(quadrant);
    }
    const project = task.projectId ? resolveProject(state.projects, task.projectId) : undefined;
    if (project || task.projectId) {
      const pill = createSpanIn(doc);
      pill.className = 'tend-life-pill tend-life-pill-project';
      pill.textContent = project?.name ?? task.projectId ?? '';
      meta.appendChild(pill);
    }
    const path = createSpanIn(doc);
    path.className = 'tend-life-taskpath';
    path.textContent = t('life.lineRef', {
      path: task.filePath,
      line: task.line + 1,
    });
    meta.appendChild(path);
    body.append(title, meta);

    const open = createElIn(doc, 'button');
    open.type = 'button';
    open.className = 'tend-life-open';
    open.setAttribute('data-tend-life-open', task.id);
    open.textContent = t('life.locate');
    open.setAttribute(
      'aria-label',
      t('life.openAria', { title: task.title || t('life.untitledShort') }),
    );
    open.addEventListener('click', () => {
      void openSource(task);
    });

    row.append(body, open);
    return row;
  }

  async function openSource(task: Task): Promise<void> {
    if (typeof ctx.plugin.revealLine === 'function') {
      try {
        const ok = await ctx.plugin.revealLine(task.filePath, task.line);
        if (ok) {
          toast(
            t('life.located', { path: task.filePath, line: task.line + 1 }),
          );
          return;
        }
        toast(t('life.openFailed', { path: task.filePath }));
      } catch (error) {
        toast(t('life.locateFailed', { error: (error as Error).message }));
      }
      return;
    }
    toast(
      t('life.locateUnsupported', { path: task.filePath, line: task.line + 1 }),
    );
  }

  // ---- 订阅与清理 ----

  const unsubscribe =
    typeof repository?.onChange === 'function'
      ? repository.onChange(() => {
          void refresh();
        })
      : () => {};

  const unsubscribeSettings = ctx.plugin.subscribe((settings) => {
    if (state.disposed) return;
    if ((settings.lifetimeStartDate ?? '') === state.startSetting) return;
    // 起点改了：选中项可能落到另一行，直接清掉再重画。
    state.selected = null;
    paint();
  });

  const unsubscribeClock = ctx.clock.subscribe(() => {
    if (state.disposed) return;
    const today = todayLocal(ctx.clock.now());
    if (today === state.today) return;
    state.today = today;
    paint();
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribe();
    unsubscribeSettings();
    unsubscribeClock();
    root.remove();
  });

  const tasksSnapshot = peekTasks(repository);
  const projectsSnapshot = peekProjects(repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  paint();
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};

