// @vitest-environment jsdom
/**
 * 设置页「关于」的打赏入口：必须出现指定文案，
 * 点击后弹出可付款的微信赞赏码和支付宝收款码（图片已打进包）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { DONATE_DISCLAIMER, DONATE_HINT, DONATE_TITLE } from '../src/ui/donate';
import { createDefaultSettings, type TendSettings } from '../src/settings';

installDomExtensions();

function fakePlugin() {
  const state = { settings: createDefaultSettings() as TendSettings };
  const plugin = {
    settings: state.settings,
    app: new App(),
    manifest: { version: '0.6.7' },
    getVersion: () => '0.6.7',
    async setSkinMode() {},
    async setNickname() {},
    async setMotto() {},
    async setRootFolder() {},
    async setDailyTaskFolder() {},
    async setTasksCompat() {},
    async setLastView() {},
    async setLifetimeStartDate() {},
    async describeStorage() {
      return { taskCount: 0, projectCount: 0, goalCount: 0, noteCount: 0, recurrenceCount: 0 };
    },
    subscribe() {
      return () => {};
    },
  };
  return { plugin, state };
}

function mountTab() {
  const { plugin } = fakePlugin();
  const tab = new TendSettingTab(new App() as never, plugin as never);
  tab.display();
  document.body.appendChild(tab.containerEl);
  return { tab, plugin };
}

afterEach(() => {
  document.body.innerHTML = '';
});

function donateSetting(root: HTMLElement): HTMLElement {
  const setting = [...root.querySelectorAll('.setting-item')].find(
    (el) => el.querySelector('.setting-item-name')?.textContent === DONATE_TITLE,
  );
  if (!setting) throw new Error('设置页没有「打赏作者」一项');
  return setting as HTMLElement;
}

describe('设置页：打赏作者', () => {
  it('关于分区出现「打赏作者」和「支持作者能继续制作下去」', () => {
    const { tab } = mountTab();
    const setting = donateSetting(tab.containerEl);
    expect(setting.querySelector('.setting-item-name')?.textContent).toBe('打赏作者');
    expect(setting.querySelector('.setting-item-description')?.textContent).toBe(
      '支持作者能继续制作下去',
    );
    expect(DONATE_TITLE).toBe('打赏作者');
    expect(DONATE_HINT).toBe('支持作者能继续制作下去');
    const button = setting.querySelector('button');
    expect(button?.textContent).toBe('打赏作者');
  });

  it('点击后弹出微信和支付宝收款码，图片源已内联', () => {
    const { tab } = mountTab();
    const button = donateSetting(tab.containerEl).querySelector('button');
    expect(button).not.toBeNull();
    button!.click();

    const modal = document.querySelector('.tend-donate-window, .tend-donate-modal');
    expect(modal).not.toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).toContain('打赏作者');
    expect(text).toContain('支持作者能继续制作下去');
    expect(text).toContain('这是自愿打赏，不是购买正式版，也不等于开通许可。');
    expect(text).toContain('微信');
    expect(text).toContain('支付宝');

    const wechat = document.querySelector<HTMLImageElement>('[data-tend-donate-img="wechat"]');
    const alipay = document.querySelector<HTMLImageElement>('[data-tend-donate-img="alipay"]');
    expect(wechat).not.toBeNull();
    expect(alipay).not.toBeNull();
    expect(wechat!.getAttribute('alt')).toBe('微信收款码');
    expect(alipay!.getAttribute('alt')).toBe('支付宝收款码');
    expect(wechat!.src).toMatch(/^data:image\/png;base64,/);
    expect(alipay!.src).toMatch(/^data:image\/png;base64,/);
    expect(wechat!.src.length).toBeGreaterThan(1000);
    expect(alipay!.src.length).toBeGreaterThan(1000);
    expect(wechat!.src).not.toBe(alipay!.src);

    const labels = [...document.querySelectorAll('.tend-donate-qr-label')].map((el) => el.textContent);
    expect(labels).toEqual(['微信', '支付宝']);
  });

  it('弹窗仍是一段自愿打赏说明，不出现账号名或旧标题', () => {
    const { tab } = mountTab();
    donateSetting(tab.containerEl).querySelector('button')!.click();

    const text = document.body.textContent ?? '';
    expect(DONATE_DISCLAIMER).toBe('这是自愿打赏，不是购买正式版，也不等于开通许可。');
    expect(text).not.toContain('Starinight');
    expect(text).not.toContain('Starinight 的赞赏码');
    // 两张图都在弹窗里，顺序为先微信、后支付宝。
    expect([...document.querySelectorAll('[data-tend-donate-img]')].map((el) =>
      el.getAttribute('data-tend-donate-img'),
    )).toEqual(['wechat', 'alipay']);
  });
});
