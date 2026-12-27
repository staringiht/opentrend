/**
 * 视图路由表：14 个视图的 id、标题、副标题与导航分组。
 *
 * 分组与顺序照搬 orig-B-topnav.html：
 *   主功能（首页/待办清单）→ 待办任务（日/周/月/年）→ 任务规划（项目/循环任务）→ 探索（日历/脉络/人生热力图）。
 */

import { t } from './i18n';

/** 视图标识，也是 URL 参数 `?view=` 的取值。 */
export type ViewId =
  | 'home'
  | 'dashboard'
  | 'todo'
  | 'day'
  | 'week'
  | 'month'
  | 'year'
  | 'table'
  | 'gantt'
  | 'calendar'
  | 'timeline'
  | 'life'
  | 'project'
  | 'recur';

/** 导航分组 id。 */
export type NavGroupId = 'main' | 'task' | 'plan' | 'explore';

export interface ViewDefinition {
  id: ViewId;
  /** 页面 / 顶栏标题（原型 TITLES）。 */
  title: string;
  /**
   * 下拉导航项标题。
   *
   * 原型里下拉的 home 项写「小便签」，但页面标题（TITLES.home）仍是「首页」，
   * 所以导航标题不能直接复用 title；缺省时回退到 title。
   */
  navTitle?: string;
  /** 顶栏副标题。 */
  subtitle: string;
  /** 导航项里的短说明。 */
  hint: string;
  group: NavGroupId;
}

export interface NavGroupDefinition {
  id: NavGroupId;
  title: string;
  views: ViewId[];
}

/** 全部视图定义，顺序即导航顺序。 */
export const VIEWS: readonly ViewDefinition[] = [
  {
    id: 'home',
    title: t('view.home.title'),
    navTitle: t('view.home.navTitle'),
    subtitle: t('view.home.subtitle'),
    hint: t('view.home.hint'),
    group: 'main',
  },
  {
    id: 'dashboard',
    title: t('view.dashboard.title'),
    subtitle: t('view.dashboard.subtitle'),
    hint: t('view.dashboard.hint'),
    group: 'main',
  },
  {
    id: 'todo',
    title: t('view.todo.title'),
    subtitle: t('view.todo.subtitle'),
    hint: t('view.todo.hint'),
    group: 'main',
  },
  {
    id: 'day',
    title: t('view.day.title'),
    subtitle: t('view.day.subtitle'),
    hint: t('view.day.hint'),
    group: 'task',
  },
  {
    id: 'week',
    title: t('view.week.title'),
    subtitle: t('view.week.subtitle'),
    hint: t('view.week.subtitle'),
    group: 'task',
  },
  {
    id: 'month',
    title: t('view.month.title'),
    subtitle: t('view.month.subtitle'),
    hint: t('view.month.hint'),
    group: 'task',
  },
  {
    id: 'year',
    title: t('view.year.title'),
    subtitle: t('view.year.subtitle'),
    hint: t('view.year.hint'),
    group: 'task',
  },
  {
    id: 'table',
    title: t('view.table.title'),
    subtitle: t('view.table.subtitle'),
    hint: t('view.table.hint'),
    group: 'task',
  },
  {
    id: 'project',
    title: t('view.project.title'),
    subtitle: t('view.project.subtitle'),
    hint: t('view.project.hint'),
    group: 'plan',
  },
  {
    id: 'recur',
    title: t('view.recur.title'),
    subtitle: t('view.recur.subtitle'),
    hint: t('view.recur.hint'),
    group: 'plan',
  },
  {
    id: 'gantt',
    title: t('view.gantt.title'),
    subtitle: t('view.gantt.subtitle'),
    hint: t('view.gantt.hint'),
    group: 'plan',
  },
  {
    id: 'calendar',
    title: t('view.calendar.title'),
    subtitle: t('view.calendar.subtitle'),
    hint: t('view.calendar.hint'),
    group: 'explore',
  },
  {
    id: 'timeline',
    title: t('view.timeline.title'),
    subtitle: t('view.timeline.subtitle'),
    hint: t('view.timeline.hint'),
    group: 'explore',
  },
  {
    id: 'life',
    title: t('view.life.title'),
    subtitle: t('view.life.subtitle'),
    hint: t('view.life.hint'),
    group: 'explore',
  },
] as const;

/** 导航分组，顺序即顶栏顺序。 */
export const NAV_GROUPS: readonly NavGroupDefinition[] = [
  { id: 'main', title: t('nav.group.main'), views: ['home', 'dashboard', 'todo'] },
  { id: 'task', title: t('nav.group.task'), views: ['day', 'week', 'month', 'year', 'table'] },
  { id: 'plan', title: t('nav.group.plan'), views: ['project', 'recur', 'gantt'] },
  { id: 'explore', title: t('nav.group.explore'), views: ['calendar', 'timeline', 'life'] },
] as const;

/** 默认视图。 */
export const DEFAULT_VIEW: ViewId = 'home';

const VIEW_BY_ID = new Map<string, ViewDefinition>(VIEWS.map((v) => [v.id, v]));

/** 判断一个任意字符串是否是合法视图 id。 */
export function isViewId(value: unknown): value is ViewId {
  return typeof value === 'string' && VIEW_BY_ID.has(value);
}

/** 取视图定义；未知 id 返回 undefined（调用方应回落到 DEFAULT_VIEW）。 */
export function getView(id: string): ViewDefinition | undefined {
  return VIEW_BY_ID.get(id);
}

/**
 * 下拉导航项标题：优先 navTitle，没写的视图回退到页面标题。
 *
 * 原型下拉的 home 项是「小便签」，页面标题仍是「首页」；其它视图两者一致。
 */
export function navTitleOf(view: ViewDefinition): string {
  return view.navTitle ?? view.title;
}

/** 把任意输入解析成合法视图 id（含 null / 未知 / 空串）。 */
export function resolveViewId(value: unknown): ViewId {
  return isViewId(value) ? value : DEFAULT_VIEW;
}

/** 视图所属分组。 */
export function groupOf(id: ViewId): NavGroupDefinition {
  const found = NAV_GROUPS.find((g) => g.views.includes(id));
  // NAV_GROUPS 覆盖全部 ViewId，这里的兜底只为满足类型收窄。
  return found ?? NAV_GROUPS[0];
}

/** 视图在整张路由表中的序号（0-based），用于测试与键盘导航。 */
export function indexOf(id: ViewId): number {
  return VIEWS.findIndex((v) => v.id === id);
}
