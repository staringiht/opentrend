import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEW,
  NAV_GROUPS,
  VIEWS,
  getView,
  groupOf,
  indexOf,
  isViewId,
  navTitleOf,
  resolveViewId,
  type ViewId,
} from '../src/router';
import { VIEW_RENDERERS, getRenderer } from '../src/views';

/**
 * 骨架侧验收：路由表全部视图注册、分组覆盖完整、未知 id 安全回落。
 * 这里只做纯数据断言；实际切换行为见 shell.test.ts。
 */
describe('router: 路由表', () => {
  it('恰好注册 14 个视图，id 唯一', () => {
    expect(VIEWS).toHaveLength(14);
    const ids = VIEWS.map((view) => view.id);
    expect(new Set(ids).size).toBe(14);
    expect(ids).toEqual([
      'home',
      'dashboard',
      'todo',
      'day',
      'week',
      'month',
      'year',
      'table',
      'project',
      'recur',
      'gantt',
      'calendar',
      'timeline',
      'life',
    ]);
  });

  it('14 个视图都有渲染器（路由表与渲染表一一对应）', () => {
    const rendererIds = Object.keys(VIEW_RENDERERS).sort();
    const viewIds = VIEWS.map((view) => view.id).sort();
    expect(rendererIds).toEqual(viewIds);
    for (const view of VIEWS) {
      expect(getRenderer(view.id)).toBeTypeOf('function');
    }
  });

  it('每个视图的标题、副标题、导航提示都不为空', () => {
    for (const view of VIEWS) {
      expect(view.title.trim(), view.id).not.toBe('');
      expect(view.subtitle.trim(), view.id).not.toBe('');
      expect(view.hint.trim(), view.id).not.toBe('');
    }
  });

  it('导航分组覆盖全部视图且不重复', () => {
    const grouped: ViewId[] = NAV_GROUPS.flatMap((group) => [...group.views]);
    expect(grouped.sort()).toEqual(VIEWS.map((view) => view.id).sort());
    expect(new Set(grouped).size).toBe(VIEWS.length);
    expect(NAV_GROUPS.map((group) => group.id)).toEqual(['main', 'task', 'plan', 'explore']);
  });

  it('groupOf / indexOf 与路由表一致', () => {
    for (const group of NAV_GROUPS) {
      for (const id of group.views) {
        expect(groupOf(id).id).toBe(group.id);
      }
    }
    expect(indexOf('home')).toBe(0);
    expect(indexOf('dashboard')).toBe(1);
    expect(indexOf('todo')).toBe(2);
    expect(indexOf('calendar')).toBe(11);
    expect(indexOf('timeline')).toBe(12);
    expect(indexOf('life')).toBe(13);
    expect(indexOf('project')).toBe(8);
    expect(indexOf('table')).toBe(7);
    expect(indexOf('gantt')).toBe(10);
    expect(NAV_GROUPS.find((group) => group.id === 'main')?.views).toEqual([
      'home',
      'dashboard',
      'todo',
    ]);
    expect(NAV_GROUPS.find((group) => group.id === 'explore')?.views).toEqual([
      'calendar',
      'timeline',
      'life',
    ]);
  });

  it('未知 / 空 / 非字符串视图 id 回落到默认视图', () => {
    expect(DEFAULT_VIEW).toBe('home');
    expect(resolveViewId('home')).toBe('home');
    expect(resolveViewId('nope')).toBe('home');
    expect(resolveViewId('')).toBe('home');
    expect(resolveViewId(null)).toBe('home');
    expect(resolveViewId(undefined)).toBe('home');
    expect(resolveViewId(42)).toBe('home');
    expect(isViewId('recur')).toBe(true);
    expect(isViewId('Recur')).toBe(false);
    expect(getView('missing')).toBeUndefined();
  });

  it('下拉导航标题：home 是「小便签」，页面标题仍是「首页」；其它视图回退到 title', () => {
    const home = getView('home')!;
    expect(home.title).toBe('首页');
    expect(home.navTitle).toBe('小便签');
    expect(navTitleOf(home)).toBe('小便签');

    for (const view of VIEWS) {
      if (view.id === 'home') continue;
      expect(view.navTitle, view.id).toBeUndefined();
      expect(navTitleOf(view), view.id).toBe(view.title);
    }
  });
});
