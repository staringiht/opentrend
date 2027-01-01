/**
 * 通用弹层关闭与重定位控制器（0.8 架构收敛）。
 *
 * 统一处理：
 * - 外部点击（pointerdown / mousedown / click 可选）
 * - Escape 键关闭
 * - 捕获阶段 passive scroll + passive resize，经 requestAnimationFrame 节流重定位
 */

export interface PopoverDismissOptions {
  doc: Document;
  /** 弹层元素；内部点击不触发关闭。 */
  el: HTMLElement;
  /** 触发锚点；锚点内点击也不触发关闭。 */
  anchor?: HTMLElement | null;
  /** 外部点击 / Escape 时调用。 */
  onClose: () => void;
  /** 滚动或窗口尺寸变化时调用；传了才挂载 scroll/resize 监听。 */
  reposition?: () => void;
  /** 滚动或窗口尺寸变化时立即同步关闭弹层（无布局读取，零 rAF 延迟）。 */
  closeOnScroll?: boolean;
  /** 是否监听 Escape（默认 false，由调用方按需开启）。 */
  closeOnEscape?: boolean;
  /** 是否监听外部点击（默认 false，由调用方按需开启）。 */
  closeOnOutsideClick?: boolean;
  /** 外部点击事件名（默认 'mousedown'）。 */
  outsideEvent?: 'mousedown' | 'click' | 'pointerdown';
}

export function bindPopoverDismiss(options: PopoverDismissOptions): () => void {
  const { doc, el, anchor, onClose, reposition } = options;
  const win = doc.defaultView;
  let rafId: number | null = null;
  let disposed = false;

  const scheduleReposition = (): void => {
    if (disposed || !reposition) return;
    if (rafId !== null) return;
    if (win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        if (!disposed) reposition();
      });
    } else {
      reposition();
    }
  };

  const onScroll = (event: Event): void => {
    if (disposed) return;
    const target = event.target;
    if (target instanceof Node && el.contains(target)) return;
    if (options.closeOnScroll) {
      onClose();
      return;
    }
    scheduleReposition();
  };

  const onResize = (): void => {
    if (disposed) return;
    if (options.closeOnScroll) {
      onClose();
      return;
    }
    scheduleReposition();
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (disposed) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
  };

  const onOutside = (event: Event): void => {
    if (disposed) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (el.contains(target)) return;
    if (anchor && anchor.contains(target)) return;
    onClose();
  };

  const watchViewport = Boolean(reposition || options.closeOnScroll);
  if (watchViewport) {
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    win?.addEventListener('resize', onResize, { passive: true });
  }
  if (options.closeOnEscape) {
    doc.addEventListener('keydown', onKeydown, true);
  }
  const outsideEvent = options.outsideEvent ?? 'mousedown';
  if (options.closeOnOutsideClick) {
    doc.addEventListener(outsideEvent, onOutside, true);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (rafId !== null) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = null;
    }
    if (watchViewport) {
      doc.removeEventListener('scroll', onScroll, true);
      win?.removeEventListener('resize', onResize);
    }
    if (options.closeOnEscape) {
      doc.removeEventListener('keydown', onKeydown, true);
    }
    if (options.closeOnOutsideClick) {
      doc.removeEventListener(outsideEvent, onOutside, true);
    }
  };
}
