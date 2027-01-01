/**
 * 视图契约：每个视图模块导出 render(container, ctx)。
 *
 * 视图只允许往 container 内渲染，不得直接查询或修改壳层节点；
 * 返回一个可选的销毁函数，壳在切换视图时调用。
 *
 * 第 2 阶段起，壳统一提供三样公共能力：全局时钟、Toast、通用模态，
 * 视图不要自己 `setInterval`、不要往 `document.body` 塞提示节点。
 */
import type { TendPluginHost } from '../host';
import type { ViewId } from '../router';
import type { TendClock } from '../ui/clock';
import type { ConfirmOptions, ModalHandle, ModalOptions } from '../ui/modal';
import type { Quadrant } from '../model/types';
import type { FocusTimerController } from '../ui/focusTimer';
import type { ToastController } from '../ui/toast';

/** 壳层传给视图的上下文。 */
export interface ViewContext {
  /** 视图 id。 */
  readonly view: ViewId;
  /** 插件能力（设置读写、版本号、数据入口）。 */
  readonly plugin: TendPluginHost;
  /** 当前视图根节点，方便视图做局部作用域。 */
  readonly root: HTMLElement;
  /** 订阅 css-change，返回解绑函数。 */
  onCssChange(listener: () => void): () => void;
  /** 打开另一个视图（通过壳层路由，不重建壳）。 */
  navigate(view: ViewId): void;
  /** 注册清理回调，壳在切走视图时调用。 */
  onDispose(fn: () => void): void;
  /** 壳级 Toast；视图切走后自动失效，不要跨视图保存。 */
  readonly toast: ToastController;
  /** 壳级时钟；`onDispose` 里记得取消订阅。 */
  readonly clock: TendClock;
  /** 壳级专注计时器（0.8，加法接口）。 */
  readonly focusTimer?: FocusTimerController;
  /** 打开通用模态（挂在壳内，深浅皮肤自动适配）。 */
  openModal(options: Omit<ModalOptions, 'container'>): ModalHandle;
  /** 打开全局居中「新建任务」弹框（加法接口）。 */
  openNewTask?(options?: {
    initialText?: string;
    defaultDate?: string;
    defaultQuadrant?: Quadrant | null;
    defaultProjectId?: string;
  }): void;
  /** 二次确认框；用于删除等不可逆操作。 */
  confirm(options: Omit<ConfirmOptions, 'container'>): Promise<boolean>;
  /**
   * 登记当前视图的回顾锚点：日待办传显示日，周待办传该周周一。
   * 壳在切走视图时清理；命令据此按「正在显示的那一天 / 那一周」生成回顾。
   */
  setReviewAnchor?(kind: 'day' | 'week', value: string): void;
  /** 壳层脱离容器时的挂起门控（加法接口），供仓库订阅暂停后台刷新。 */
  readonly suspension?: {
    isSuspended(): boolean;
    onResume(listener: () => void): () => void;
  };
}

/** 每个视图模块导出的渲染函数签名。 */
export type ViewRenderer = (container: HTMLElement, ctx: ViewContext) => void;
