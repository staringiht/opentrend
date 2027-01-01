/**
 * 快捷键速查弹框（0.8）：`?` 或顶栏轻入口打开，分组展示全局 / 视图 / 任务快捷操作。
 */
import { createDivIn, createElIn, createSpanIn } from './dom';
import { openModal, type ModalHandle } from './modal';
import { t, type MessageKey } from '../i18n';

export interface ShortcutHelpModalOptions {
  container: HTMLElement;
  doc?: Document;
  onClose?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function keyCap(doc: Document, label: string): HTMLElement {
  const kbd = createElIn(doc, 'kbd');
  kbd.className = 'tend-help-kbd';
  kbd.textContent = label;
  return kbd;
}

export function openShortcutHelpModal(options: ShortcutHelpModalOptions): ModalHandle {
  const doc = options.doc ?? options.container.ownerDocument;
  const body = createDivIn(doc);
  body.className = 'tend-help-body';
  body.setAttribute('data-tend-help-body', '');

  const groups: Array<{ titleKey: MessageKey; rows: Array<{ keys: string[]; descKey: MessageKey; hintKey?: MessageKey }> }> = [
    {
      titleKey: 'shortcutHelp.group.global',
      rows: [
        { keys: ['N'], descKey: 'shortcutHelp.global.newTask' },
        { keys: ['?'], descKey: 'shortcutHelp.global.help', hintKey: 'shortcutHelp.global.helpHint' },
        { keys: ['Esc'], descKey: 'shortcutHelp.global.esc' },
        { keys: ['⌘ / Ctrl', 'Enter'], descKey: 'shortcutHelp.global.create' },
      ],
    },
    {
      titleKey: 'shortcutHelp.group.views',
      rows: [
        { keys: ['1'], descKey: 'shortcutHelp.views.home' },
        { keys: ['2'], descKey: 'shortcutHelp.views.day' },
        { keys: ['3'], descKey: 'shortcutHelp.views.week' },
        { keys: ['4'], descKey: 'shortcutHelp.views.todo' },
        { keys: ['F'], descKey: 'shortcutHelp.views.focus', hintKey: 'shortcutHelp.views.focusHint' },
      ],
    },
    {
      titleKey: 'shortcutHelp.group.task',
      rows: [
        { keys: ['Hover'], descKey: 'shortcutHelp.task.hover', hintKey: 'shortcutHelp.task.hoverHint' },
        { keys: ['Click'], descKey: 'shortcutHelp.task.check' },
        { keys: ['Click'], descKey: 'shortcutHelp.task.note', hintKey: 'shortcutHelp.task.noteHint' },
      ],
    },
  ];

  for (const group of groups) {
    const section = createElIn(doc, 'section');
    section.className = 'tend-help-group';
    const heading = createElIn(doc, 'h3');
    heading.className = 'tend-help-group-title';
    const dot = doc.createElementNS(SVG_NS, 'svg');
    dot.setAttribute('viewBox', '0 0 24 24');
    dot.setAttribute('width', '14');
    dot.setAttribute('height', '14');
    dot.setAttribute('aria-hidden', 'true');
    const circle = doc.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '7');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.8');
    dot.appendChild(circle);
    const titleText = createSpanIn(doc);
    titleText.textContent = t(group.titleKey);
    heading.append(dot, titleText);
    section.appendChild(heading);

    const list = createDivIn(doc);
    list.className = 'tend-help-rows';
    for (const row of group.rows) {
      const rowEl = createDivIn(doc);
      rowEl.className = 'tend-help-row';
      const keys = createDivIn(doc);
      keys.className = 'tend-help-keys';
      for (const key of row.keys) keys.appendChild(keyCap(doc, key));
      const desc = createDivIn(doc);
      desc.className = 'tend-help-desc';
      const descMain = createSpanIn(doc);
      descMain.textContent = t(row.descKey);
      desc.appendChild(descMain);
      if (row.hintKey) {
        const hint = createElIn(doc, 'small');
        hint.className = 'tend-help-hint';
        hint.textContent = t(row.hintKey);
        desc.appendChild(hint);
      }
      rowEl.append(keys, desc);
      list.appendChild(rowEl);
    }
    section.appendChild(list);
    body.appendChild(section);
  }

  const note = createDivIn(doc);
  note.className = 'tend-help-note';
  note.textContent = t('shortcutHelp.note');
  body.appendChild(note);

  const handle = openModal({
    container: options.container,
    doc,
    width: 640,
    title: t('shortcutHelp.title'),
    subtitle: t('shortcutHelp.subtitle'),
    body,
    buttons: [
      {
        label: t('shortcutHelp.close'),
        primary: true,
        onClick: () => true,
      },
    ],
    onClose: options.onClose,
  });
  handle.root.classList.add('tend-help-modal');
  handle.card.classList.add('tend-help-card');
  return handle;
}
