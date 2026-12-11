import { createDivIn } from './dom';
/**
 * Toast（F-11）：底部居中的轻提示。
 *
 * 设计约束：
 * - 只在传入的宿主节点里插入，不碰 document.body，避免污染 Obsidian 全局 DOM；
 * - 同一时间只保留一条，新消息覆盖旧的并重置计时；
 * - 组件销毁时清掉定时器与节点。
 *
 * 视觉照搬原型：深色胶囊、底部居中、0.18s 透明度过渡、默认 1.4s 后淡出。
 */

export interface ToastOptions {
  /** 挂载宿主，默认取 `document.body`。 */
  container?: HTMLElement;
  /** 显示时长（ms），默认 1400。 */
  durationMs?: number;
  /** 文案前面加「已」之类的语气，由调用方决定，这里不加工。 */
  doc?: Document;
}

export interface ToastController {
  /** 显示一条提示；重复调用会覆盖上一条。 */
  show(message: string, durationMs?: number): void;
  /** 立即隐藏（不销毁节点）。 */
  hide(): void;
  /** 销毁：清定时器、移除节点。 */
  destroy(): void;
  /** 当前节点，测试用。 */
  readonly element: HTMLElement | null;
}

const DEFAULT_DURATION = 1400;

/**
 * 创建 Toast 控制器。样式类 `.tend-toast` 挂在宿主上，
 * 由 `styles.css` 里的 `.tend-root .tend-toast` 规则接管。
 */
export function createToast(options: ToastOptions = {}): ToastController {
  const doc = options.doc ?? options.container?.ownerDocument ?? activeDocument;
  const host =
    options.container ?? doc.body ?? doc.documentElement;
  const defaultDuration = Math.max(200, options.durationMs ?? DEFAULT_DURATION);

  let element: HTMLElement | null = null;
  let timer: number | null = null;
  let hideTimer: number | null = null;

  const clearTimers = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const ensureElement = (): HTMLElement => {
    if (element && element.isConnected) return element;
    const el = createDivIn(doc);
    el.className = 'tend-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    host.appendChild(el);
    element = el;
    return el;
  };

  return {
    get element(): HTMLElement | null {
      return element;
    },
    show(message: string, durationMs?: number): void {
      const el = ensureElement();
      clearTimers();
      el.textContent = message;
      el.hidden = false;
      // 先排到下一帧再加样式，保证过渡生效（jsdom 里 rAF 不存在时同步执行）
      const reveal = (): void => el.classList.add('tend-toast-on');
      if (typeof requestAnimationFrame === 'function') window.requestAnimationFrame(reveal);
      else reveal();

      const duration = Math.max(200, durationMs ?? defaultDuration);
      timer = window.setTimeout(() => {
        el.classList.remove('tend-toast-on');
        hideTimer = window.setTimeout(() => {
          el.hidden = true;
        }, 180);
      }, duration);
    },
    hide(): void {
      clearTimers();
      if (!element) return;
      element.classList.remove('tend-toast-on');
      element.hidden = true;
    },
    destroy(): void {
      clearTimers();
      element?.remove();
      element = null;
    },
  };
}

/**
 * 从任意节点向上找视图壳，拿到壳上的 Toast 实例。
 * 视图由壳统一提供 toast，避免每个视图都往 body 里塞节点。
 */
export function toastFrom(node: HTMLElement | null, message: string): void {
  const shell = node?.closest?.('.tend-root') as (HTMLElement & { __tendToast?: ToastController }) | null;
  const toast = shell?.__tendToast;
  if (toast) {
    toast.show(message);
    return;
  }
  // 兜底：没有壳时用一次性节点，保证提示不丢
  const fallback = createToast({ doc: node?.ownerDocument });
  fallback.show(message);
  window.setTimeout(() => fallback.destroy(), 2000);
}
