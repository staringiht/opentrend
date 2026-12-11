/**
 * 空视图的公共空状态。第 1 阶段所有视图都只渲染标题 + 空状态。
 */
import type { ViewDefinition } from '../router';
import { t } from '../i18n';
import { createDivIn, createElIn, setIcon } from '../ui/dom';

/**
 * 渲染「本视图将在后续阶段实现」空状态。
 * 只使用带 tend- 前缀的类名，作用域在 .tend-view 内。
 */
export function renderPlaceholder(container: HTMLElement, view: ViewDefinition): void {
  const doc = container.ownerDocument;
  const panel = createElIn(doc, 'section');
  panel.className = 'tend-placeholder';
  panel.setAttribute('aria-label', t('placeholder.aria', { title: view.title }));

  const badge = createDivIn(doc);
  badge.className = 'tend-placeholder-icon';
  setIcon(
    badge,
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3.6" y="4.4" width="16.8" height="15.2" rx="3"/>' +
      '<path d="M3.6 9.2h16.8"/><path d="M8 13h8M8 16.2h5"/></svg>',
  );

  const heading = createElIn(doc, 'h2');
  heading.className = 'tend-placeholder-title';
  heading.textContent = view.title;

  const note = createElIn(doc, 'p');
  note.className = 'tend-placeholder-text';
  note.textContent = t('placeholder.note');

  const hint = createElIn(doc, 'p');
  hint.className = 'tend-placeholder-hint';
  hint.textContent = view.subtitle;

  panel.append(badge, heading, note, hint);
  container.appendChild(panel);
}
