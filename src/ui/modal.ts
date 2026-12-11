/**
 * 通用模态（F-12）：560px 白卡、顶部 12vh、遮罩点击关闭、Esc 关闭。
 *
 * 只接受「配置 + 回调」，不把业务塞进来；确认框是它的一个薄封装。
 * 节点挂在传入的宿主（通常是 `.tend-root`）里，样式因此完全走 `--tend-*` 变量，
 * 深浅皮肤自动适配，也不会污染 Obsidian 全局。
 */
import { setIcon, createDivIn, createElIn, createSpanIn } from './dom';
import { t } from '../i18n';

export interface ModalButton {
  /** 按钮文字。 */
  label: string;
  /** 是否主按钮。 */
  primary?: boolean;
  /** 是否为危险操作（删除）。 */
  danger?: boolean;
  /** 点击回调；返回 false 时不关闭模态（用于表单校验失败）。 */
  onClick?: () => void | boolean | Promise<void | boolean>;
}

export interface ModalOptions {
  /** 挂载宿主；缺省取 `document.body`。 */
  container?: HTMLElement;
  /** 标题。 */
  title?: string;
  /** 标题右侧的小字。 */
  subtitle?: string;
  /** 内容区节点。 */
  body?: HTMLElement;
  /** 底部按钮；缺省只放一个「关闭」。 */
  buttons?: ModalButton[];
  /** 打开的模态宽度，默认 560。 */
  width?: number;
  /** 关闭回调（无论是点遮罩、Esc 还是按钮）。 */
  onClose?: () => void;
  /** 文档对象，测试注入。 */
  doc?: Document;
}

export interface ModalHandle {
  /** 模态根节点（遮罩层）。 */
  readonly root: HTMLElement;
  /** 内容卡片节点。 */
  readonly card: HTMLElement;
  /** 关闭。 */
  close(): void;
  /** 是否仍打开。 */
  readonly isOpen: boolean;
}

const FOCUSABLE =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** 当前打开的模态栈（Esc 只关最上面一层）。 */
const openModals: ModalHandle[] = [];

const KEYDOWN_HANDLERS = new WeakMap<Document, (event: KeyboardEvent) => void>();

function bindEscape(doc: Document): void {
  if (KEYDOWN_HANDLERS.has(doc)) return;
  const handler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    const top = openModals[openModals.length - 1];
    if (!top) return;
    event.preventDefault();
    event.stopPropagation();
    top.close();
  };
  doc.addEventListener('keydown', handler, true);
  KEYDOWN_HANDLERS.set(doc, handler);
}

function unbindEscape(doc: Document): void {
  if (openModals.length > 0) return;
  const handler = KEYDOWN_HANDLERS.get(doc);
  if (!handler) return;
  doc.removeEventListener('keydown', handler, true);
  KEYDOWN_HANDLERS.delete(doc);
}

/**
 * 打开一个模态。内容与按钮都由调用方给，返回值用于关闭。
 */
export function openModal(options: ModalOptions): ModalHandle {
  const doc = options.doc ?? options.container?.ownerDocument ?? activeDocument;
  const host = options.container ?? doc.body ?? doc.documentElement;

  const root = createDivIn(doc);
  root.className = 'tend-modal';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  if (options.title) root.setAttribute('aria-label', options.title);

  const card = createDivIn(doc);
  card.className = 'tend-modal-card';

  /** 真正关闭：在 handle 建好之后赋值，避免按钮回调里引用到全局 close。 */
  let closeModal: () => void = () => {};
  if (options.width) card.style.maxWidth = `${options.width}px`;

  if (options.title) {
    const header = createElIn(doc, 'header');
    header.className = 'tend-modal-head';
    const heading = createElIn(doc, 'h2');
    heading.className = 'tend-modal-title';
    heading.textContent = options.title;
    header.appendChild(heading);
    if (options.subtitle) {
      const sub = createSpanIn(doc);
      sub.className = 'tend-modal-sub';
      sub.textContent = options.subtitle;
      header.appendChild(sub);
    }
    const closeButton = createElIn(doc, 'button');
    closeButton.type = 'button';
    closeButton.className = 'tend-modal-x';
    closeButton.setAttribute('aria-label', t('ui.modal.close'));
    setIcon(
      closeButton,
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    );
    closeButton.addEventListener('click', () => closeModal());
    header.appendChild(closeButton);
    card.appendChild(header);
  }

  const body = createDivIn(doc);
  body.className = 'tend-modal-body';
  if (options.body) body.appendChild(options.body);
  card.appendChild(body);

  if (options.buttons?.length) {
    const footer = createElIn(doc, 'footer');
    footer.className = 'tend-modal-foot';
    for (const spec of options.buttons) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-modal-btn';
      if (spec.primary) button.classList.add('tend-modal-btn-primary');
      if (spec.danger) button.classList.add('tend-modal-btn-danger');
      button.textContent = spec.label;
      button.addEventListener('click', () => {
        const result = spec.onClick?.();
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void (result as Promise<void | boolean>).then((value) => {
            if (value === false) return;
            closeModal();
          });
          return;
        }
        if (result === false) return;
        closeModal();
      });
      footer.appendChild(button);
    }
    card.appendChild(footer);
  }

  root.appendChild(card);
  host.appendChild(root);

  let open = true;
  const previousFocus = doc.activeElement as HTMLElement | null;
  const handle: ModalHandle = {
    root,
    card,
    get isOpen(): boolean {
      return open;
    },
    close(): void {
      if (!open) return;
      open = false;
      const index = openModals.indexOf(handle);
      if (index >= 0) openModals.splice(index, 1);
      root.remove();
      unbindEscape(doc);
      previousFocus?.focus?.();
      options.onClose?.();
    },
  };

  closeModal = () => handle.close();

  // 点遮罩关闭；点卡片内部不关
  root.addEventListener('click', (event) => {
    if (event.target === root) closeModal();
  });

  openModals.push(handle);
  bindEscape(doc);

  // 焦点给第一个可聚焦控件（一般是输入框），没有则给卡片
  const focusTarget = body.querySelector<HTMLElement>(FOCUSABLE) ?? card;
  if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
  focusTarget.focus?.();

  return handle;
}

/** 关闭所有打开的模态（壳销毁时调用）。 */
export function closeAllModals(): void {
  while (openModals.length) {
    openModals[openModals.length - 1].close();
  }
}

/** 确认框的结果。 */
export type ConfirmResult = boolean;

export interface ConfirmOptions {
  container?: HTMLElement;
  title?: string;
  message: string;
  /** 确认按钮文案，默认「确认」。 */
  confirmLabel?: string;
  /** 取消按钮文案，默认「取消」。 */
  cancelLabel?: string;
  /** 危险操作（删除）时用红色按钮。 */
  danger?: boolean;
  doc?: Document;
  /** 判断是否点确认的入口（默认由按钮回调决定）。 */
  onResult?: (confirmed: ConfirmResult) => void;
}

/**
 * 二次确认框。Promise 版本，删除等操作先 `await confirm()`。
 * 点遮罩 / Esc / 取消都返回 false。
 */
export function confirmDialog(options: ConfirmOptions): Promise<ConfirmResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: ConfirmResult): void => {
      if (settled) return;
      settled = true;
      options.onResult?.(value);
      resolve(value);
    };

    const body = createDivIn(options.doc ?? options.container?.ownerDocument ?? activeDocument);
    body.className = 'tend-confirm-body';
    const text = createElIn(options.doc ?? activeDocument, 'p');
    text.className = 'tend-confirm-text';
    text.textContent = options.message;
    body.appendChild(text);

    const handle = openModal({
      container: options.container,
      doc: options.doc,
      title: options.title ?? t('ui.modal.confirmTitle'),
      width: 420,
      body,
      buttons: [
        {
          label: options.cancelLabel ?? t('ui.modal.cancel'),
          onClick: () => {
            finish(false);
            return true;
          },
        },
        {
          label: options.confirmLabel ?? t('ui.modal.confirm'),
          primary: !options.danger,
          danger: options.danger,
          onClick: () => {
            finish(true);
            return true;
          },
        },
      ],
      onClose: () => finish(false),
    });

    // 默认焦点在「取消」上，避免误触删除
    const cancel = handle.card.querySelector<HTMLElement>('.tend-modal-foot .tend-modal-btn');
    cancel?.focus();
  });
}
