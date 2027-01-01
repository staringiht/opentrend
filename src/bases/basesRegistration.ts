/**
 * 向 Obsidian Bases 注册 Tend 自定义任务视图。
 *
 * 运行时检测 `plugin.registerBasesView`：Obsidian < 1.10 没有 Bases 时静默降级，
 * 绝不抛错。所有接口用结构性类型定义，不直接依赖 1.10+ 的 BasesView 类型，
 * 以满足 minAppVersion 1.6.6 的 API 兼容检查。
 */
import { t } from '../i18n';
import {
  BASES_TASK_QUADRANT_FILTERS,
  BASES_TASK_SORTS,
} from '../model/basesTasks';
import {
  BASES_TASKS_VIEW_TYPE,
  TendBasesTasksView,
  type BasesTasksHost,
  type BasesViewControllerLike,
  type BasesViewInstanceLike,
  type BasesViewConfigLike as ViewConfigLike,
} from '../views/basesTasksView';

export interface BasesEntryFileLike {
  path?: string;
}

export interface BasesEntryLike {
  file?: BasesEntryFileLike | null;
}

export interface BasesQueryResultLike {
  data?: readonly BasesEntryLike[] | null;
  groupedData?: readonly unknown[] | null;
}

export interface BasesToggleOptionLike {
  key: string;
  type: 'toggle';
  displayName: string;
  default?: boolean;
}

export interface BasesDropdownOptionLike {
  key: string;
  type: 'dropdown';
  displayName: string;
  default?: string;
  options: Record<string, string>;
}

export type BasesOptionLike = BasesToggleOptionLike | BasesDropdownOptionLike;

export interface BasesViewFactoryResult {
  readonly type: string;
  onDataUpdated(): void;
  onunload?(): void;
}

export interface BasesViewRegistrationLike {
  name: string;
  icon: string;
  factory: (
    controller: BasesViewControllerLike,
    containerEl: HTMLElement,
  ) => BasesViewFactoryResult;
  options?: (config: ViewConfigLike) => BasesOptionLike[];
}

export interface BasesCapablePlugin extends BasesTasksHost {
  registerBasesView?: (
    viewId: string,
    registration: BasesViewRegistrationLike,
  ) => boolean;
}

/** 3 个任务级视图选项（showCompleted / quadrantFilter / sortBy）。 */
export function buildBasesTaskViewOptions(): BasesOptionLike[] {
  const quadrantOptions: Record<string, string> = {};
  for (const filter of BASES_TASK_QUADRANT_FILTERS) {
    quadrantOptions[filter] = t(`bases.option.quadrant.${filter}`);
  }
  const sortOptions: Record<string, string> = {};
  for (const sort of BASES_TASK_SORTS) {
    sortOptions[sort] = t(`bases.option.sort.${sort}`);
  }
  return [
    {
      key: 'showCompleted',
      type: 'toggle',
      displayName: t('bases.option.showCompleted'),
      default: false,
    },
    {
      key: 'quadrantFilter',
      type: 'dropdown',
      displayName: t('bases.option.quadrantFilter'),
      default: 'all',
      options: quadrantOptions,
    },
    {
      key: 'sortBy',
      type: 'dropdown',
      displayName: t('bases.option.sortBy'),
      default: 'default',
      options: sortOptions,
    },
  ];
}

function asHost(value: unknown): BasesTasksHost | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value;
}

/**
 * 注册 `tend-tasks` 视图。
 * 返回是否真正注册成功；缺少 API、返回 false 或抛异常都安静返回 false。
 */
export function registerTendBasesView(plugin: unknown): boolean {
  try {
    if (!plugin || typeof plugin !== 'object') return false;
    const capable = plugin as BasesCapablePlugin;
    const register = capable.registerBasesView;
    if (typeof register !== 'function') return false;
    const host = asHost(plugin);
    const registration: BasesViewRegistrationLike = {
      name: t('bases.view.tasksName'),
      icon: 'list-checks',
      factory: (controller, containerEl) =>
        new TendBasesTasksView(controller, containerEl, host),
      options: () => buildBasesTaskViewOptions(),
    };
    const result = register.call(capable, BASES_TASKS_VIEW_TYPE, registration);
    return result !== false;
  } catch {
    return false;
  }
}

export { BASES_TASKS_VIEW_TYPE, TendBasesTasksView };
export { createBasesTasksView } from '../views/basesTasksView';
export type {
  BasesTasksHost,
  ViewConfigLike as BasesViewConfigLike,
  BasesViewControllerLike,
  BasesViewInstanceLike,
};
