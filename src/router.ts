/**
 * 视图路由表：10 个视图的 id、标题、副标题与导航分组。
 *
 * 分组与顺序照搬 orig-B-topnav.html：
 *   主功能（首页/待办清单）→ 待办任务（日/周/月/年）→ 任务规划（项目/循环任务）→ 探索（日历/人生热力图）。
 */

/** 视图标识，也是 URL 参数 `?view=` 的取值。 */
export type ViewId =
  | 'home'
  | 'todo'
  | 'day'
  | 'week'
  | 'month'
  | 'year'
  | 'calendar'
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
    title: '首页',
    navTitle: '小便签',
    subtitle: '今日概览 · 问候 + 便签时间线',
    hint: '随手记下灵感',
    group: 'main',
  },
  {
    id: 'todo',
    title: '待办清单',
    subtitle: '四象限待办 · 按重要 / 紧急分区',
    hint: '四象限待办管理',
    group: 'main',
  },
  {
    id: 'day',
    title: '日待办',
    subtitle: '今日任务 · 时间轴 + 完成度',
    hint: '今天的任务时间轴',
    group: 'task',
  },
  {
    id: 'week',
    title: '周待办',
    subtitle: '本周七天看板',
    hint: '本周七天看板',
    group: 'task',
  },
  {
    id: 'month',
    title: '月待办',
    subtitle: '整月日历 · 点击日期下钻',
    hint: '月度待办清单',
    group: 'task',
  },
  {
    id: 'year',
    title: '年待办',
    subtitle: '全年月度目标进度',
    hint: '年度待办清单',
    group: 'task',
  },
  {
    id: 'project',
    title: '项目管理',
    subtitle: '项目列表 + 任务视图 / 目标拆解 / 基本信息',
    hint: '目标树 · 里程碑',
    group: 'plan',
  },
  {
    id: 'recur',
    title: '循环任务',
    subtitle: '循环规则 · 重复任务与今日执行',
    hint: '重复规则 · 今日执行',
    group: 'plan',
  },
  {
    id: 'calendar',
    title: '日历视图',
    subtitle: '日历总览 · 任务 + 便签 + 里程碑',
    hint: '日历总览',
    group: 'explore',
  },
  {
    id: 'life',
    title: '人生热力图',
    subtitle: '人生格子图 · 一年一行',
    hint: '人生格子图',
    group: 'explore',
  },
] as const;

/** 导航分组，顺序即顶栏顺序。 */
export const NAV_GROUPS: readonly NavGroupDefinition[] = [
  { id: 'main', title: '主功能', views: ['home', 'todo'] },
  { id: 'task', title: '待办任务', views: ['day', 'week', 'month', 'year'] },
  { id: 'plan', title: '任务规划', views: ['project', 'recur'] },
  { id: 'explore', title: '探索', views: ['calendar', 'life'] },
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
