/**
 * 「更新内容说明」居中模态弹框。
 *
 * 复用 `openModal` 的遮罩、关闭按钮、Esc 与皮肤变量；主体按版本从新到旧
 * 分组展示，最新/当前版本带「当前版本」标记。
 */
import { language, t, type Language } from '../i18n';
import { getReleaseNotes, RELEASE_NOTES_GROUPS } from '../model/releaseNotes';
import { createDivIn, createElIn, createSpanIn } from './dom';
import { openModal, type ModalHandle } from './modal';

export interface ReleaseNotesModalOptions {
  /** 挂载宿主（通常是 `.tend-root`）。 */
  container: HTMLElement;
  /** 当前插件版本号，用于头部徽标与「当前版本」标记。 */
  currentVersion: string;
  /** 文档对象，测试可注入。 */
  doc?: Document;
  /** 指定语言；正常界面不传，跟随当前界面语言。 */
  lang?: Language;
  /** 关闭回调。 */
  onClose?: () => void;
}

/** 打开「更新内容说明」模态弹框。 */
export function openReleaseNotesModal(options: ReleaseNotesModalOptions): ModalHandle {
  const doc = options.doc ?? options.container.ownerDocument ?? activeDocument;
  const lang = options.lang ?? language;
  const currentVersion = options.currentVersion || RELEASE_NOTES_GROUPS[0].version;
  const entries = getReleaseNotes(lang);
  const hasCurrent = entries.some((section) => section.version === currentVersion);

  const body = createDivIn(doc);
  body.className = 'tend-release-notes';
  body.setAttribute('data-tend-release-notes', '');

  entries.forEach((section, index) => {
    const sectionEl = createDivIn(doc);
    sectionEl.className = 'tend-rn-section';
    sectionEl.setAttribute('data-tend-release-version', section.version);
    const isCurrent = section.version === currentVersion || (!hasCurrent && index === 0);
    if (isCurrent) sectionEl.classList.add('tend-rn-current');

    const heading = createDivIn(doc);
    heading.className = 'tend-rn-head';
    const versionEl = createSpanIn(doc);
    versionEl.className = 'tend-rn-version';
    versionEl.textContent = `v${section.version}`;
    heading.appendChild(versionEl);
    if (isCurrent) {
      const badge = createSpanIn(doc);
      badge.className = 'tend-rn-current-badge';
      badge.textContent = t('releaseNotes.currentVersion', undefined, lang);
      heading.appendChild(badge);
    }
    sectionEl.appendChild(heading);

    const list = createElIn(doc, 'ul');
    list.className = 'tend-rn-list';
    for (const item of section.items) {
      const li = createElIn(doc, 'li');
      li.className = 'tend-rn-item';
      li.textContent = item;
      list.appendChild(li);
    }
    sectionEl.appendChild(list);
    body.appendChild(sectionEl);
  });

  const handle = openModal({
    container: options.container,
    doc,
    title: t('releaseNotes.title', undefined, lang),
    subtitle: `v${currentVersion}`,
    width: 760,
    body,
    buttons: [{ label: t('releaseNotes.close', undefined, lang), primary: true }],
    onClose: options.onClose,
  });
  handle.root.classList.add('tend-release-modal');
  handle.card.classList.add('tend-modal-card-release');
  return handle;
}
