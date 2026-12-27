/**
 * 视图注册表：视图 id → 渲染函数。
 *
 * 路由表（router.ts）决定「有哪些视图、顺序与分组」；
 * 这里决定「每个视图由哪个模块渲染」。两者必须一一对应（见 tests/router.test.ts）。
 */
import type { ViewId } from '../router';
import type { ViewRenderer } from './types';

import { render as renderHome } from './home';
import { render as renderDashboard } from './dashboard';
import { render as renderTodo } from './todo';
import { render as renderDay } from './day';
import { render as renderWeek } from './week';
import { render as renderMonth } from './month';
import { render as renderYear } from './year';
import { render as renderTable } from './table';
import { render as renderCalendar } from './calendar';
import { render as renderTimeline } from './timeline';
import { render as renderLife } from './life';
import { render as renderProject } from './project';
import { render as renderRecur } from './recur';
import { render as renderGantt } from './gantt';

/** 全部视图渲染器。 */
export const VIEW_RENDERERS: Readonly<Record<ViewId, ViewRenderer>> = {
  home: renderHome,
  dashboard: renderDashboard,
  todo: renderTodo,
  day: renderDay,
  week: renderWeek,
  month: renderMonth,
  year: renderYear,
  table: renderTable,
  calendar: renderCalendar,
  timeline: renderTimeline,
  life: renderLife,
  project: renderProject,
  recur: renderRecur,
  gantt: renderGantt,
};

/** 取渲染函数；未知 id 返回 undefined。 */
export function getRenderer(id: string): ViewRenderer | undefined {
  return (VIEW_RENDERERS as Record<string, ViewRenderer>)[id];
}
