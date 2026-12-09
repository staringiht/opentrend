// @vitest-environment jsdom
/**
 * 设置页「外观」：配色下拉与皮肤模式下拉并存。
 *
 * 配色选项必须是 官方 B / 花青 / 青杉 / 黛紫，写入走 setPalette；
 * 顶栏的皮肤模式语义不变，设置页的皮肤模式下拉仍然只给 follow/light/dark。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import {
  createDefaultSettings,
  PALETTES,
  type Palette,
  type SkinMode,
  type TendSettings,
} from '../src/settings';

installDomExtensions();

function fakePlugin() {
  const state = {
    settings: createDefaultSettings() as TendSettings,
    paletteWrites: [] as Palette[],
    skinWrites: [] as SkinMode[],
  };
  const plugin = {
    settings: state.settings,
    app: new App(),
    manifest: { version: '0.6.7' },
    getVersion: () => '0.6.7',
    async setSkinMode(mode: SkinMode) {
      state.skinWrites.push(mode);
      plugin.settings = { ...plugin.settings, skinMode: mode };
    },
    async setPalette(palette: Palette) {
      state.paletteWrites.push(palette);
      plugin.settings = { ...plugin.settings, palette };
    },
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
  const { plugin, state } = fakePlugin();
  const tab = new TendSettingTab(new App() as never, plugin as never);
  tab.display();
  document.body.appendChild(tab.containerEl);
  return { tab, plugin, state };
}

afterEach(() => {
  document.body.innerHTML = '';
});

function settingNamed(root: HTMLElement, name: string): HTMLElement | null {
  return (
    [...root.querySelectorAll<HTMLElement>('.setting-item')].find(
      (item) => item.querySelector('.setting-item-name')?.textContent === name,
    ) ?? null
  );
}

describe('设置页：配色皮肤', () => {
  it('外观区保留皮肤模式，并新增配色皮肤下拉', () => {
    const { tab } = mountTab();
    const skin = settingNamed(tab.containerEl, '皮肤模式');
    const palette = settingNamed(tab.containerEl, '配色皮肤');
    expect(skin).not.toBeNull();
    expect(palette).not.toBeNull();

    const items = [...tab.containerEl.querySelectorAll<HTMLElement>('.setting-item')];
    expect(items.indexOf(palette!)).toBe(items.indexOf(skin!) + 1);
  });

  it('配色选项依次为 官方 B / 花青 / 青杉 / 黛紫，默认选中官方 B', () => {
    const { tab } = mountTab();
    const palette = settingNamed(tab.containerEl, '配色皮肤')!;
    const select = palette.querySelector<HTMLSelectElement>('select')!;
    expect([...select.options].map((option) => option.value)).toEqual([...PALETTES]);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      '官方 B',
      '花青',
      '青杉',
      '黛紫',
    ]);
    expect(select.value).toBe('official');
  });

  it('皮肤模式下拉仍只有跟随 / 强制浅色 / 强制深色', () => {
    const { tab } = mountTab();
    const skin = settingNamed(tab.containerEl, '皮肤模式')!;
    const select = skin.querySelector<HTMLSelectElement>('select')!;
    expect([...select.options].map((option) => option.value)).toEqual(['follow', 'light', 'dark']);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      '跟随 Obsidian',
      '强制浅色',
      '强制深色',
    ]);
  });

  it('改配色走 setPalette，改皮肤模式仍走 setSkinMode', () => {
    const { tab, state } = mountTab();
    const paletteSelect = settingNamed(tab.containerEl, '配色皮肤')!.querySelector('select')!;
    paletteSelect.value = 'qingshan';
    paletteSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(state.paletteWrites).toEqual(['qingshan']);

    const skinSelect = settingNamed(tab.containerEl, '皮肤模式')!.querySelector('select')!;
    skinSelect.value = 'dark';
    skinSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(state.skinWrites).toEqual(['dark']);
    expect(state.paletteWrites).toEqual(['qingshan']);
  });
});
