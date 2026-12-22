/**
 * 甘特图视图（0.7）：按项目分组的任务时间条。
 *
 * 仅用任务已有的 ⏳ 计划日与 📅 截止日：
 * - 两端都有：画从计划日到截止日的条；
 * - 只有一端：画菱形；
 * - 缺一端不画虚线占位，也不新增 / 写回日期 token；
 * - 不做拖拽改期与依赖线（原型未做）。
 */
import { t } from '../i18n';
import type { Project, Task } from '../model/types';
import type { ViewRenderer } from './types';
import { createLoadingState, peekProjects, peekTasks } from './loading';
import {
  buildGanttDays,
  buildGanttGroups,
  type GanttDay,
  type GanttMarker,
  type GanttTaskRow,
} from '../model/gantt';
import { createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { todayOf } from '../model/home';
import { shortMonthDay } from '../model/dashboard';

const GANTT_COLORS = ['p1', 'p2', 'p3'] as const;

export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  const state = {
    tasks: [] as Task[],
    projects: [] as Project[],
    today: todayOf(ctx.clock.now()),
    days: [] as GanttDay[],
    disposed: false,
    loading: false,
    pendingReload: false,
  };

  const root = createDivIn(doc);
  root.className = 'tend-gantt-view';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- 工具栏 ----
  const toolbar = createDivIn(doc);
  toolbar.className = 'gantt-toolbar';
  const rangeBadge = createSpanIn(doc);
  rangeBadge.className = 'gantt-badge gantt-range';
  const todayBadge = createSpanIn(doc);
  todayBadge.className = 'gantt-badge gantt-today';
  toolbar.append(rangeBadge, todayBadge);
  root.appendChild(toolbar);

  // ---- 主体 ----
  const gantt = createDivIn(doc);
  gantt.className = 'gantt';
  const inner = createDivIn(doc);
  inner.className = 'gantt-inner';
  gantt.appendChild(inner);
  root.appendChild(gantt);

  const legend = createDivIn(doc);
  legend.className = 'legend';
  const legendBar = createSpanIn(doc);
  legendBar.className = 'legend-bar';
  legendBar.textContent = t('gantt.legend.bar');
  const legendDiamond = createSpanIn(doc);
  legendDiamond.className = 'legend-diamond';
  legendDiamond.textContent = t('gantt.legend.diamond');
  legend.append(legendBar, legendDiamond);
  root.appendChild(legend);

  function markerTooltip(marker: GanttMarker): string {
    if (marker.shape === 'bar') {
      return t('gantt.barTitle', {
        scheduled: marker.scheduledDate ?? '',
        due: marker.dueDate ?? '',
      });
    }
    if (marker.scheduledDate) {
      return t('gantt.onlyScheduled', { date: marker.scheduledDate });
    }
    return t('gantt.onlyDue', { date: marker.dueDate ?? '' });
  }

  function renderGantt(): void {
    if (state.disposed) return;
    const today = todayOf(ctx.clock.now());
    state.today = today;
    const days = buildGanttDays(today);
    state.days = days;
    const count = days.length;
    const todayIndex = days.findIndex((day) => day.isToday);
    const gridCols = `repeat(${count}, 1fr)`;

    rangeBadge.textContent = t('gantt.range', {
      start: shortMonthDay(days[0]?.date ?? today),
      end: shortMonthDay(days[count - 1]?.date ?? today),
      days: count,
    });
    todayBadge.textContent = t('gantt.today', { date: shortMonthDay(today) });

    inner.textContent = '';

    const head = createDivIn(doc);
    head.className = 'gantt-head';
    const headLabel = createDivIn(doc);
    headLabel.className = 'gantt-label';
    const headTitle = createDivIn(doc);
    headTitle.className = 't';
    headTitle.textContent = t('gantt.axisTitle');
    headLabel.appendChild(headTitle);
    const scale = createDivIn(doc);
    scale.className = 'gantt-scale';
    const ganttDays = createDivIn(doc);
    ganttDays.className = 'gantt-days';
    ganttDays.style.gridTemplateColumns = gridCols;
    for (const day of days) {
      const span = createSpanIn(doc);
      span.className = `${day.weekend ? 'weekend' : ''}${day.isToday ? ' today' : ''}`.trim();
      span.setAttribute('data-date', day.date);
      span.textContent = `${day.month}/${day.day}`;
      ganttDays.appendChild(span);
    }
    scale.appendChild(ganttDays);
    if (todayIndex >= 0) {
      const todayLine = createDivIn(doc);
      todayLine.className = 'today-line';
      todayLine.style.left = `${((todayIndex + 0.5) / count) * 100}%`;
      scale.appendChild(todayLine);
    }
    head.append(headLabel, scale);
    inner.appendChild(head);

    const groups = buildGanttGroups(state.tasks, state.projects, days);
    if (groups.length === 0) {
      const empty = createDivIn(doc);
      empty.className = 'gantt-empty';
      empty.textContent = t('gantt.empty');
      inner.appendChild(empty);
      return;
    }

    const buildTrack = (): HTMLElement => {
      const track = createDivIn(doc);
      track.className = 'gantt-track';
      const grid = createDivIn(doc);
      grid.className = 'gantt-grid';
      grid.style.gridTemplateColumns = gridCols;
      for (const day of days) {
        const cell = createElIn(doc, 'i');
        if (day.weekend) cell.className = 'weekend';
        grid.appendChild(cell);
      }
      track.appendChild(grid);
      if (todayIndex >= 0) {
        const line = createDivIn(doc);
        line.className = 'today-line';
        line.style.left = `${((todayIndex + 0.5) / count) * 100}%`;
        track.appendChild(line);
      }
      return track;
    };

    groups.forEach((group, groupIndex) => {
      const color = GANTT_COLORS[groupIndex % GANTT_COLORS.length];
      const projectRow = createDivIn(doc);
      projectRow.className = 'gantt-row proj-row';
      projectRow.setAttribute('data-tend-gantt-group', group.key);
      const projectLabel = createDivIn(doc);
      projectLabel.className = 'gantt-label';
      const pt = createDivIn(doc);
      pt.className = 't';
      pt.textContent = group.label || t('table.noProject');
      const pm = createDivIn(doc);
      pm.className = 'm';
      pm.textContent = t('gantt.openCount', { count: group.tasks.length });
      projectLabel.append(pt, pm);
      projectRow.append(projectLabel, buildTrack());
      inner.appendChild(projectRow);

      const appendTaskRow = (row: GanttTaskRow): void => {
        const task = row.task;
        const taskRow = createDivIn(doc);
        taskRow.className = 'gantt-row';
        taskRow.setAttribute('data-tend-task', task.id);
        const label = createDivIn(doc);
        label.className = 'gantt-label';
        const title = createDivIn(doc);
        title.className = 't';
        title.textContent = task.title || t('todo.untitled');
        const meta = createDivIn(doc);
        meta.className = 'm';
        const scheduled = task.scheduledDate ?? '';
        const due = task.dueDate ?? '';
        meta.textContent = `${scheduled ? `⏳ ${scheduled}` : t('gantt.noPlan')} · ${due ? `📅 ${due}` : t('gantt.noDue')}`;
        label.append(title, meta);
        const track = buildTrack();

        if (row.marker) {
          const marker = row.marker;
          const el = createDivIn(doc);
          el.className = `bar ${color}${marker.shape === 'diamond' ? ' milestone' : ''}`;
          el.setAttribute('data-tend-gantt-shape', marker.shape);
          el.setAttribute('data-tend-task', task.id);
          el.style.left = `${marker.leftPct}%`;
          if (marker.shape === 'bar') {
            el.style.width = `${marker.widthPct}%`;
            el.textContent = task.title || t('todo.untitled');
          }
          el.setAttribute('title', markerTooltip(marker));
          el.setAttribute('aria-label', markerTooltip(marker));
          track.appendChild(el);
        }

        taskRow.append(label, track);
        inner.appendChild(taskRow);
      };

      for (const row of group.tasks) appendTaskRow(row);
    });
  }

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    if (typeof repository?.listTasks !== 'function') {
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
      renderGantt();
    } catch (error) {
      ctx.toast.show(t('gantt.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
      state.loading = false;
      if (state.pendingReload && !state.disposed) {
        state.pendingReload = false;
        void refresh();
      }
    }
  };

  let refreshScheduled = false;
  const scheduleRefresh = (): void => {
    if (state.disposed || refreshScheduled) return;
    refreshScheduled = true;
    queueMicrotask(() => {
      refreshScheduled = false;
      if (!state.disposed) void refresh();
    });
  };

  const unsubscribeRepository =
    typeof ctx.plugin.repository?.onChange === 'function'
      ? ctx.plugin.repository.onChange(() => scheduleRefresh())
      : () => {};

  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    const today = todayOf(now);
    if (today !== state.today) {
      state.today = today;
      renderGantt();
    }
  });

  ctx.onDispose(() => {
    state.disposed = true;
    unsubscribeRepository();
    unsubscribeClock();
    root.remove();
  });

  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const projectsSnapshot = peekProjects(ctx.plugin.repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (projectsSnapshot !== null) state.projects = projectsSnapshot;
  renderGantt();
  if (tasksSnapshot === null && projectsSnapshot === null) loadingState.show();
  void refresh();
};
