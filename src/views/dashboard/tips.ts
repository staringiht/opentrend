/**
 * Dashboard 委托式悬停浮层控制器（从 `dashboard.ts` 抽离）。
 *
 * 使用根级捕获事件委托 + WeakMap 存储，只在浮层可见期间挂载 passive scroll / rAF resize。
 */
import { t } from '../../i18n';
import { applyCssStyles, createDivIn, createElIn } from '../../ui/dom';

export interface DashTipSpec {
  title?: string;
  badges?: string[];
  meta?: string[];
  body?: string;
  listHead?: string;
  list?: string[];
  more?: string;
  empty?: string;
}

export type DashTipSource = DashTipSpec | (() => DashTipSpec);

export interface DashboardTooltipController {
  readonly element: HTMLElement;
  show(anchor: HTMLElement, source: DashTipSource, options?: { pinned?: boolean }): void;
  hide(): void;
  attach(target: HTMLElement, source: DashTipSource): void;
  repositionIfVisible(): void;
  isActiveAnchor(el: HTMLElement): boolean;
  destroy(): void;
}

export function createDashboardTooltip(options: {
  doc: Document;
  root: HTMLElement;
  onBeforeShow?: () => void;
}): DashboardTooltipController {
  const { doc, root, onBeforeShow } = options;
  const tooltip = createDivIn(doc);
  tooltip.className = 'tend-dash-tooltip tend-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.setAttribute('data-tend-tooltip', '');
  tooltip.setAttribute('data-tend-dash-tooltip', '');
  tooltip.hidden = true;
  root.appendChild(tooltip);

  let activeAnchor: HTMLElement | null = null;
  const tipSources = new WeakMap<Element, DashTipSource>();
  let tipDelegatedInstalled = false;
  let viewportListenersActive = false;
  let viewportRafId: number | null = null;

  const onViewportChange = (): void => {
    if (viewportRafId !== null) return;
    const schedule = doc.defaultView?.requestAnimationFrame;
    if (typeof schedule === 'function') {
      viewportRafId = schedule(() => {
        viewportRafId = null;
        if (!tooltip.hidden && activeAnchor && activeAnchor.isConnected) {
          positionTip(activeAnchor);
        }
      });
    } else if (!tooltip.hidden && activeAnchor && activeAnchor.isConnected) {
      positionTip(activeAnchor);
    }
  };

  function setViewportListeners(active: boolean): void {
    if (active === viewportListenersActive) return;
    viewportListenersActive = active;
    if (active) {
      doc.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
      doc.defaultView?.addEventListener('resize', onViewportChange, { passive: true });
    } else {
      doc.removeEventListener('scroll', onViewportChange, true);
      doc.defaultView?.removeEventListener('resize', onViewportChange);
      if (viewportRafId !== null) {
        doc.defaultView?.cancelAnimationFrame?.(viewportRafId);
        viewportRafId = null;
      }
    }
  }

  function renderTip(spec: DashTipSpec): boolean {
    tooltip.textContent = '';
    if (spec.title) {
      const title = createDivIn(doc);
      title.className = 'tend-dash-tip-title';
      title.textContent = spec.title;
      if (spec.badges) {
        for (const badgeText of spec.badges) {
          const badge = createElIn(doc, 'small');
          badge.className = 'tend-dash-tip-badge';
          badge.textContent = badgeText;
          title.appendChild(badge);
        }
      }
      tooltip.appendChild(title);
    }
    if (spec.meta) {
      for (const line of spec.meta) {
        if (!line) continue;
        const meta = createDivIn(doc);
        meta.className = 'tend-dash-tip-line';
        meta.textContent = line;
        tooltip.appendChild(meta);
      }
    }
    if (spec.list && spec.list.length > 0) {
      if (spec.listHead !== '') {
        const head = createDivIn(doc);
        head.className = 'tend-dash-tip-listhead';
        head.textContent = spec.listHead ?? t('home.dash.tip.tasks');
        tooltip.appendChild(head);
      }
      const list = createElIn(doc, 'ul');
      list.className = 'tend-dash-tip-list';
      for (const item of spec.list) {
        const li = createElIn(doc, 'li');
        li.textContent = item;
        list.appendChild(li);
      }
      tooltip.appendChild(list);
    }
    if (spec.more) {
      const more = createDivIn(doc);
      more.className = 'tend-dash-tip-more';
      more.textContent = spec.more;
      tooltip.appendChild(more);
    }
    if (spec.body) {
      const body = createDivIn(doc);
      body.className = 'tend-dash-tip-body';
      body.textContent = spec.body;
      tooltip.appendChild(body);
    }
    if (spec.empty) {
      const empty = createDivIn(doc);
      empty.className = 'tend-dash-tip-empty';
      empty.textContent = spec.empty;
      tooltip.appendChild(empty);
    }
    return tooltip.childNodes.length > 0;
  }

  function positionTip(anchor: HTMLElement): void {
    activeAnchor = anchor;
    const win = doc.defaultView;
    const vw = win?.innerWidth || 1024;
    const vh = win?.innerHeight || 768;
    const rect = anchor.getBoundingClientRect();
    const text = tooltip.textContent ?? '';
    const gap = 8;
    applyCssStyles(tooltip, { left: '0px', top: '0px' });
    const origin = tooltip.getBoundingClientRect();
    const originX = origin.left;
    const originY = origin.top;
    const width = tooltip.offsetWidth || Math.min(320, Math.max(160, text.length * 12));
    const height = tooltip.offsetHeight || Math.min(220, 44 + text.length / 10);
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(8, Math.min(left, Math.max(8, vw - width - 8)));
    const aboveTop = rect.top - height - gap;
    const belowTop = rect.bottom + gap;
    const fitsAbove = aboveTop >= 8;
    const fitsBelow = belowTop + height <= vh - 8;
    let top: number;
    let placement: string;
    if (fitsAbove) {
      top = aboveTop;
      placement = 'top';
    } else if (fitsBelow) {
      top = belowTop;
      placement = 'bottom';
    } else {
      const spaceAbove = Math.max(0, rect.top - 8);
      const spaceBelow = Math.max(0, vh - rect.bottom - 8);
      if (spaceAbove >= spaceBelow) {
        top = aboveTop;
        placement = 'top';
      } else {
        top = belowTop;
        placement = 'bottom';
      }
    }
    applyCssStyles(tooltip, {
      left: `${left - originX}px`,
      top: `${top - originY}px`,
    });
    tooltip.setAttribute('data-placement', placement);
  }

  function hide(): void {
    tooltip.hidden = true;
    activeAnchor = null;
    setViewportListeners(false);
    tooltip.removeAttribute('data-tend-tooltip-for');
    tooltip.classList.remove('is-pinned');
  }

  function show(anchor: HTMLElement, source: DashTipSource, showOptions?: { pinned?: boolean }): void {
    onBeforeShow?.();
    const spec = typeof source === 'function' ? source() : source;
    if (!renderTip(spec)) {
      hide();
      return;
    }
    tooltip.hidden = false;
    tooltip.classList.toggle('is-pinned', Boolean(showOptions?.pinned));
    setViewportListeners(true);
    positionTip(anchor);
    const id =
      anchor.getAttribute('data-tend-task') ??
      anchor.getAttribute('data-date') ??
      anchor.getAttribute('data-project-id') ??
      '';
    if (id) tooltip.setAttribute('data-tend-tooltip-for', id);
    else tooltip.removeAttribute('data-tend-tooltip-for');
  }

  const onTipEnter = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const owner = target.closest('[data-tend-tip]');
    if (!owner) return;
    const source = tipSources.get(owner);
    if (!source) return;
    show(owner as HTMLElement, source);
  };

  const onTipLeave = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const owner = target.closest('[data-tend-tip]');
    if (!owner || !tipSources.has(owner)) return;
    const related = (event as MouseEvent).relatedTarget as Node | null;
    if (related && owner.contains(related)) return;
    hide();
  };

  function ensureTipDelegated(): void {
    if (tipDelegatedInstalled) return;
    tipDelegatedInstalled = true;
    root.addEventListener('mouseenter', onTipEnter, true);
    root.addEventListener('mouseover', onTipEnter, true);
    root.addEventListener('focus', onTipEnter, true);
    root.addEventListener('mouseleave', onTipLeave, true);
    root.addEventListener('mouseout', onTipLeave, true);
    root.addEventListener('blur', onTipLeave, true);
  }

  return {
    element: tooltip,
    show,
    hide,
    attach(target: HTMLElement, source: DashTipSource): void {
      ensureTipDelegated();
      tipSources.set(target, source);
      target.setAttribute('data-tend-tip', '');
    },
    repositionIfVisible(): void {
      if (!tooltip.hidden && activeAnchor && activeAnchor.isConnected) {
        positionTip(activeAnchor);
      }
    },
    isActiveAnchor(el: HTMLElement): boolean {
      return activeAnchor === el;
    },
    destroy(): void {
      hide();
      if (tipDelegatedInstalled) {
        root.removeEventListener('mouseenter', onTipEnter, true);
        root.removeEventListener('mouseover', onTipEnter, true);
        root.removeEventListener('focus', onTipEnter, true);
        root.removeEventListener('mouseleave', onTipLeave, true);
        root.removeEventListener('mouseout', onTipLeave, true);
        root.removeEventListener('blur', onTipLeave, true);
        tipDelegatedInstalled = false;
      }
    },
  };
}
