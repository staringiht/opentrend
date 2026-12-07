/**
 * 设置页「关于」里的打赏入口。
 * 点击后弹出微信赞赏码和支付宝收款码，图片以 data URL 打进生产包。
 */
import { App, Modal } from 'obsidian';
import alipayQr from '../../assets/donate/alipay-qr.png';
import wechatQr from '../../assets/donate/wechat-qr.png';

export const DONATE_TITLE = '打赏作者';
export const DONATE_HINT = '支持作者能继续制作下去';
export const DONATE_DISCLAIMER = '这是自愿打赏，不是购买正式版，也不等于开通许可。';

function appendQr(parent: HTMLElement, label: string, src: string, kind: 'wechat' | 'alipay'): void {
  const item = parent.createDiv({ cls: 'tend-donate-qr', attr: { 'data-tend-donate': kind } });
  item.createEl('img', {
    attr: {
      src,
      alt: `${label}收款码`,
      'data-tend-donate-img': kind,
    },
  });
  item.createEl('div', { cls: 'tend-donate-qr-label', text: label });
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
    appendQr(grid, '微信', wechatQr, 'wechat');
    appendQr(grid, '支付宝', alipayQr, 'alipay');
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
