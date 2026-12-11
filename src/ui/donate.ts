/**
 * 设置页「关于」里的打赏入口。
 * 点击后弹出微信赞赏码和支付宝收款码，图片以 data URL 打进生产包。
 */
import { App, Modal } from 'obsidian';
import alipayQr from '../../assets/donate/alipay-qr.png';
import wechatQr from '../../assets/donate/wechat-qr.png';
import { t } from '../i18n';

export const DONATE_TITLE = t('ui.donate.title');
export const DONATE_HINT = t('ui.donate.hint');
export const DONATE_DISCLAIMER = t('ui.donate.disclaimer');

function appendQr(parent: HTMLElement, label: string, src: string, kind: 'wechat' | 'alipay'): void {
  const item = parent.createDiv({ cls: 'tend-donate-qr', attr: { 'data-tend-donate': kind } });
  item.createEl('img', {
    attr: {
      src,
      alt: t('ui.donate.qrAlt', { label }),
      'data-tend-donate-img': kind,
    },
  });
  item.createDiv({ cls: 'tend-donate-qr-label', text: label });
}

/** 同时展示微信赞赏码和支付宝收款码，方便扫码付款。 */
export class DonateModal extends Modal {
  constructor(app: App) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.textContent = DONATE_TITLE;
    const { contentEl, modalEl } = this;
    modalEl.addClass('tend-donate-window');
    contentEl.empty();
    contentEl.addClass('tend-donate-modal');
    contentEl.createEl('p', { cls: 'tend-donate-hint', text: DONATE_HINT });
    contentEl.createEl('p', {
      cls: 'tend-donate-hint tend-donate-disclaimer',
      text: DONATE_DISCLAIMER,
    });
    const grid = contentEl.createDiv({ cls: 'tend-donate-qrs' });
    appendQr(grid, t('ui.donate.wechat'), wechatQr, 'wechat');
    appendQr(grid, t('ui.donate.alipay'), alipayQr, 'alipay');
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export function openDonateModal(app: App): DonateModal {
  const modal = new DonateModal(app);
  modal.open();
  return modal;
}
