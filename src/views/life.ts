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
import { setIcon } from '../ui/dom';
import type { ViewRenderer } from './types';

const LIFE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="8" cy="8" r="2.1" fill="currentColor" fill-opacity=".28"/>' +
  '<circle cx="16" cy="8" r="2.1" fill="currentColor" fill-opacity=".7"/>' +
  '<circle cx="8" cy="16" r="2.1" fill="currentColor"/>' +
  '<circle cx="16" cy="16" r="2.1" fill="currentColor" fill-opacity=".45"/></svg>';

/** 色阶中文说明：给图例与 tooltip 的辅助文字用，颜色不是唯一信息。 */
const LEVEL_LABELS = ['无完成', '少量', '一些', '较多', '很多'] as const;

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

  const root = doc.createElement('div');
  root.className = 'tend-life';
  container.appendChild(root);

  // ---- F-66 头部 ----
  const head = doc.createElement('section');
  head.className = 'tend-life-head';

  const headText = doc.createElement('div');
  headText.className = 'tend-life-headtext';
  const heading = doc.createElement('h2');
  heading.className = 'tend-life-title';
  const icon = doc.createElement('span');
  icon.className = 'tend-life-titleico';
  setIcon(icon, LIFE_ICON);
  // 原型内页头：「人生热力图」+ <span>起点 · 第 N 年</span>。
  const headingName = doc.createElement('span');
  headingName.className = 'tend-life-name';
  headingName.textContent = '人生热力图';
  const startLabel = doc.createElement('span');
  startLabel.className = 'tend-life-start';
  startLabel.setAttribute('data-tend-life-start', '');
  heading.append(icon, headingName, startLabel);

  const sub = doc.createElement('p');
  sub.className = 'tend-life-sub';
  sub.textContent = '每年一行，一格一周；深色 = 完成任务多 / 有里程碑';

  const hint = doc.createElement('p');
  hint.className = 'tend-life-hint';
  hint.setAttribute('data-tend-life-hint', '');
  headText.append(heading, sub, hint);

  // ---- F-67 图例：少 + 4 档色块 + 多 ----
  const legend = doc.createElement('div');
  legend.className = 'tend-life-legend';
  legend.setAttribute('aria-label', '完成数量色阶图例');
  const legendLess = doc.createElement('span');
  legendLess.className = 'tend-life-legendend';
  legendLess.textContent = '少';
  legend.appendChild(legendLess);
  const legendSwatches: HTMLElement[] = [];
  for (let level = 1; level <= 4; level++) {
    const swatch = doc.createElement('span');
    swatch.className = `tend-life-swatch tend-life-lvl${level}`;
    swatch.setAttribute('data-tend-life-legend', String(level));
    legend.appendChild(swatch);
    legendSwatches.push(swatch);
  }
  const legendMore = doc.createElement('span');
  legendMore.className = 'tend-life-legendend';
  legendMore.textContent = '多';
  legend.appendChild(legendMore);
  const legendCaption = doc.createElement('span');
  legendCaption.className = 'tend-life-legendcaption';
  legendCaption.setAttribute('data-tend-life-legend-caption', '');
  legend.appendChild(legendCaption);

  head.append(headText, legend);

  // ---- F-68 图例网格 ----
  const card = doc.createElement('section');
  card.className = 'tend-life-card';

  const grid = doc.createElement('div');
  grid.className = 'tend-life-grid';
  grid.setAttribute('role', 'list');

  const scroller = doc.createElement('div');
  scroller.className = 'tend-life-scroll';
  scroller.appendChild(grid);

  card.appendChild(scroller);

  // ---- F-69 点格子的结果列表 ----
  const detail = doc.createElement('section');
  detail.className = 'tend-life-detail';
  detail.hidden = true;
  detail.setAttribute('data-tend-life-detail', '');
  card.appendChild(detail);

  // ---- F-70 悬停 tooltip ----
  const tooltip = doc.createElement('div');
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
          : Promise.resolve([] as Project[]),
      ]);
      if (state.disposed) return;
      state.tasks = tasks;
      state.projects = projects;
      paint();
    } catch (error) {
      if (!state.disposed) toast(`人生热力图加载失败：${(error as Error).message}`);
    } finally {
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

    startLabel.textContent = `${lifeStartLabel(data.start)} · 第 ${data.yearIndex} 年`;
    heading.setAttribute(
      'aria-label',
      `人生热力图，${lifeStartLabel(data.start)} 起，第 ${data.yearIndex} 年，共完成 ${data.total} 项`,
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
      const rangeText = range ? `${range.min}–${range.max} 项` : '—';
      swatch.setAttribute('title', `${LEVEL_LABELS[level]}：${rangeText}`);
      swatch.setAttribute('aria-label', `${LEVEL_LABELS[level]}：${rangeText}`);
    }
    const top = levelRange(4, data.maxCount);
    legendCaption.textContent =
      data.maxCount > 0 && top
        ? `每格 = 该周完成数，最深档 ≥ ${top.min} 项`
        : '还没有完成记录，全部为最浅档';
  }

  function paintGrid(data: LifeHeatmap): void {
    grid.textContent = '';
    for (const year of data.years) grid.appendChild(buildYearRow(year, data));
  }

  function buildYearRow(year: LifeYear, data: LifeHeatmap): HTMLElement {
    const row = doc.createElement('div');
    row.className = 'tend-life-row';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-life-year', String(year.year));
    row.setAttribute(
      'aria-label',
      `${year.year} 年，完成 ${year.total} 项，共 ${year.weeks.length} 周`,
    );

    const label = doc.createElement('div');
    label.className = 'tend-life-yearlabel';
    label.setAttribute('data-tend-life-yearlabel', String(year.year));
    const yearText = doc.createElement('span');
    yearText.className = 'tend-life-yearnum';
    yearText.textContent = String(year.year);
    const yearCount = doc.createElement('span');
    yearCount.className = 'tend-life-yearcount';
    if (year.total > 0) yearCount.textContent = String(year.total);
    label.append(yearText, yearCount);

    const cells = doc.createElement('div');
    cells.className = 'tend-life-weeks';
    for (const week of year.weeks) cells.appendChild(buildCell(week, data));

    row.append(label, cells);
    return row;
  }

  function buildCell(week: LifeWeek, data: LifeHeatmap): HTMLElement {
    const cell = doc.createElement('button');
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
    cell.setAttribute('aria-label', `${label}，${lifeWeekRange(week)}`);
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

    const headEl = doc.createElement('div');
    headEl.className = 'tend-life-detailhead';
    const title = doc.createElement('h3');
    title.className = 'tend-life-detailtitle';
    title.textContent = `${week.year} 第 ${week.week} 周`;
    const meta = doc.createElement('span');
    meta.className = 'tend-life-detailmeta';
    meta.setAttribute('data-tend-life-detailcount', '');
    meta.textContent = `${lifeWeekRange(week)} · 完成 ${week.count} 项`;
    const spacer = doc.createElement('div');
    spacer.className = 'tend-life-detailspacer';
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'tend-life-detailbtn';
    close.setAttribute('data-tend-life-close', '');
    close.textContent = '收起';
    close.setAttribute('aria-label', '收起这一周的完成列表');
    close.addEventListener('click', () => {
      state.selected = null;
      for (const cell of grid.querySelectorAll<HTMLElement>('.tend-life-selected')) {
        cell.classList.remove('tend-life-selected');
        cell.setAttribute('aria-pressed', 'false');
      }
      paintDetail(data);
    });
    headEl.append(title, meta, spacer, close);

    const list = doc.createElement('div');
    list.className = 'tend-life-detaillist';
    list.setAttribute('role', 'list');
    list.setAttribute('data-tend-life-list', `${week.year}-${week.week}`);

    if (items.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'tend-life-detailempty';
      empty.textContent =
        week.beforeStart
          ? '这一周早于起点，没有计入的完成记录。'
          : week.future
            ? '这一周还没到，暂时没有完成记录。'
            : '这一周没有已完成的任务。';
      list.appendChild(empty);
    } else {
      for (const task of items) list.appendChild(buildTaskRow(task));
    }

    detail.append(headEl, list);
  }

  function buildTaskRow(task: Task): HTMLElement {
    const row = doc.createElement('div');
    row.className = 'tend-life-task';
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-tend-life-task', task.id);

    const body = doc.createElement('div');
    body.className = 'tend-life-taskbody';
    const title = doc.createElement('div');
    title.className = 'tend-life-tasktitle';
    title.textContent = task.title || '（无标题任务）';
    const meta = doc.createElement('div');
    meta.className = 'tend-life-taskmeta';
    const date = doc.createElement('span');
    date.className = 'tend-life-pill tend-life-pill-date';
    date.textContent = `✅ ${task.completedAt ?? ''}`;
    meta.appendChild(date);
    if (task.quadrant) {
      const quadrant = doc.createElement('span');
      quadrant.className = `tend-life-pill tend-life-pill-q tend-life-pill-${task.quadrant.toLowerCase()}`;
      quadrant.textContent = task.quadrant;
      meta.appendChild(quadrant);
    }
    const project = task.projectId ? resolveProject(state.projects, task.projectId) : undefined;
    if (project || task.projectId) {
      const pill = doc.createElement('span');
      pill.className = 'tend-life-pill tend-life-pill-project';
      pill.textContent = project?.name ?? task.projectId ?? '';
      meta.appendChild(pill);
    }
    const path = doc.createElement('span');
    path.className = 'tend-life-taskpath';
    path.textContent = `${task.filePath} 第 ${task.line + 1} 行`;
    meta.appendChild(path);
    body.append(title, meta);

    const open = doc.createElement('button');
    open.type = 'button';
    open.className = 'tend-life-open';
    open.setAttribute('data-tend-life-open', task.id);
    open.textContent = '定位';
    open.setAttribute('aria-label', `打开源笔记：${task.title || '无标题任务'}`);
    open.addEventListener('click', () => {
      void openSource(task);
    });

    row.append(body, open);
    return row;
  }

  async function openSource(task: Task): Promise<void> {
    const reveal = ctx.plugin.revealLine;
    if (typeof reveal === 'function') {
      try {
        const ok = await reveal.call(ctx.plugin, task.filePath, task.line);
        if (ok) {
          toast(`已定位到 ${task.filePath} 第 ${task.line + 1} 行`);
          return;
        }
        toast(`源笔记打不开或已移动：${task.filePath}`);
      } catch (error) {
        toast(`定位失败：${(error as Error).message}`);
      }
      return;
    }
    toast(`当前宿主不支持定位：${task.filePath} 第 ${task.line + 1} 行`);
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

  paint();
  void refresh();
};

