// @vitest-environment jsdom
/**
 * 设置页日期字段：人生热力图起点日期必须也能用可见日历面板写入 / 清空，
 * 存储值仍是 `YYYY-MM-DD`，并调用已有的 `plugin.setLifetimeStartDate`。
 *
 * 设置页不在 `.tend-root` 下，因此这里按真实 `TendSettingTab.display()` 挂载，
 * 断言面板选择器走 `.tend-settings-datepicker` 前缀而不是全局样式。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { createDefaultSettings, type TendSettings } from '../src/settings';

installDomExtensions();

function fakePlugin() {
  const state = { settings: createDefaultSettings() as TendSettings, lifetime: [] as string[] };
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
    async setLifetimeStartDate(value: string) {
      state.lifetime.push(value);
      plugin.settings = { ...plugin.settings, lifetimeStartDate: value };
    },
    async describeStorage() {
      return { taskCount: 0, projectCount: 0, goalCount: 0, noteCount: 0, recurrenceCount: 0 };
    },
    subscribe() {
      return () => {};
    },
  };
  return { plugin, state };
}

function mountTab(initial = '') {
  const { plugin, state } = fakePlugin();
  plugin.settings = { ...plugin.settings, lifetimeStartDate: initial };
  const tab = new TendSettingTab(new App() as never, plugin as never);
  tab.display();
  return { tab, state, plugin };
}

let host: HTMLElement | null = null;

afterEach(() => {
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

function mount(initial = '') {
  const mounted = mountTab(initial);
  host = document.createElement('div');
  host.className = 'tend-settings';
  host.appendChild(mounted.tab.containerEl);
  document.body.appendChild(host);
  return mounted;
}

function lifetimePicker(root: HTMLElement): HTMLElement {
  const picker = root.querySelector<HTMLElement>('.tend-settings-datepicker');
  if (!picker) throw new Error('设置页没有挂载日期选择器');
  return picker;
}

describe('设置页：人生热力图起点日期', () => {
  it('用可见月历面板点选，回调写入 YYYY-MM-DD', () => {
    // 用初始值把面板锚定在 2026 年 3 月，测试不依赖运行当天的真实日期。
    const { state } = mount('2026-03-01');
    const picker = lifetimePicker(host!);
    expect(picker.querySelector<HTMLInputElement>('[data-tend-field="lifetimeStartDate"]')).not.toBeNull();

    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    const panel = picker.querySelector<HTMLElement>('[data-tend-dp-panel]')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelectorAll('.tend-dp-weekday')).toHaveLength(7);
    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toMatch(/年 \d+ 月/);
    expect(panel.querySelector('[data-tend-dp-prev]')).not.toBeNull();
    expect(panel.querySelector('[data-tend-dp-next]')).not.toBeNull();

    expect(panel.querySelector('[data-tend-dp-title]')?.textContent).toContain('2026 年 3 月');
    panel.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-12"]')!.click();
    expect(state.lifetime).toEqual(['2026-03-12']);
    expect(
      picker.querySelector<HTMLInputElement>('[data-tend-field="lifetimeStartDate"]')!.value,
    ).toBe('2026-03-12');
  });

  it('可选日期可用清除按钮清空，回调收到空串', () => {
    const { state } = mount('2021-02-03');
    const picker = lifetimePicker(host!);
    const input = picker.querySelector<HTMLInputElement>('[data-tend-field="lifetimeStartDate"]')!;
    expect(input.value).toBe('2021-02-03');

    picker.querySelector<HTMLButtonElement>('[data-tend-dp-clear]')!.click();
    expect(input.value).toBe('');
    expect(state.lifetime).toEqual(['']);
  });

  it('手动键入也逐键持久化（设置页原来的行为不能丢）', () => {
    const { state } = mount('');
    const picker = lifetimePicker(host!);
    const input = picker.querySelector<HTMLInputElement>('[data-tend-field="lifetimeStartDate"]')!;
    input.value = '2026-03-09';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(state.lifetime).toEqual(['2026-03-09']);

    input.value = '2026-03-10';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(state.lifetime).toEqual(['2026-03-09', '2026-03-10']);
  });

  it('点选只回调一次（内部派发的 input 不重复记账）', () => {
    const { state } = mount('2026-03-01');
    const picker = lifetimePicker(host!);
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-day="2026-03-14"]')!.click();
    expect(state.lifetime).toEqual(['2026-03-14']);
  });

  it('面板「今天」写入今天，仍然走 setLifetimeStartDate', () => {
    const { state } = mount();
    const picker = lifetimePicker(host!);
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-toggle]')!.click();
    picker.querySelector<HTMLButtonElement>('[data-tend-dp-today]')!.click();
    expect(state.lifetime).toHaveLength(1);
    expect(state.lifetime[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('不误伤其它设置项：昵称 / 格言 / 根目录仍是文本输入', () => {
    mount();
    const controlInputs = host!.querySelectorAll('input');
    const pickerInputs = new Set(
      [...host!.querySelectorAll('.tend-settings-datepicker input')],
    );
    const plain = [...controlInputs].filter((input) => !pickerInputs.has(input));
    // 皮肤下拉、昵称、格言、根目录等仍是原生文本控件，没有被改成日期面板
    expect(plain.length).toBeGreaterThanOrEqual(3);
  });
});
