// @vitest-environment jsdom
/**
 * 设置页「存储」分组：每日任务目录必须出现在 Tend 根目录下、Tasks 兼容项上。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { createDefaultSettings, type TendSettings } from '../src/settings';

installDomExtensions();

function fakePlugin() {
  const state = {
    settings: {
      ...createDefaultSettings(),
      rootFolder: '我的工作台/Tend',
      dailyTaskFolder: '日记/任务',
    } as TendSettings,
    dailyFolderWrites: [] as string[],
  };
  const plugin = {
    settings: state.settings,
    app: new App(),
    manifest: { version: '0.6.7' },
    getVersion: () => '0.6.7',
    async setSkinMode() {},
    async setNickname() {},
    async setMotto() {},
    async setRootFolder() {},
    async setDailyTaskFolder(value: string) {
      state.dailyFolderWrites.push(value);
      plugin.settings = { ...plugin.settings, dailyTaskFolder: value };
    },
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

describe('设置页：每日任务目录', () => {
  it('存储分组按「根目录 → 每日任务目录 → 扫描包含 → 扫描排除 → 新建任务落点 → Tasks 兼容」排列', () => {
    const { tab } = mountTab();
    const root = settingNamed(tab.containerEl, 'Tend 根目录');
    const daily = settingNamed(tab.containerEl, '每日任务目录');
    const include = settingNamed(tab.containerEl, '扫描包含');
    const exclude = settingNamed(tab.containerEl, '扫描排除');
    const landing = settingNamed(tab.containerEl, '新建任务落点');
    const compat = settingNamed(tab.containerEl, '兼容 Tasks 插件语法');
    expect(root).not.toBeNull();
    expect(daily).not.toBeNull();
    expect(include).not.toBeNull();
    expect(exclude).not.toBeNull();
    expect(landing).not.toBeNull();
    expect(compat).not.toBeNull();

    const items = [...tab.containerEl.querySelectorAll<HTMLElement>('.setting-item')];
    expect(items.indexOf(daily!)).toBe(items.indexOf(root!) + 1);
    expect(items.indexOf(include!)).toBe(items.indexOf(daily!) + 1);
    expect(items.indexOf(exclude!)).toBe(items.indexOf(include!) + 1);
    expect(items.indexOf(landing!)).toBe(items.indexOf(exclude!) + 1);
    expect(items.indexOf(compat!)).toBe(items.indexOf(landing!) + 1);
  });

  it('是文本输入：显示当前库内相对路径，placeholder 说明默认落点', () => {
    const { tab } = mountTab();
    const daily = settingNamed(tab.containerEl, '每日任务目录')!;
    const input = daily.querySelector<HTMLInputElement>('input')!;
    expect(input).not.toBeNull();
    expect(input.value).toBe('日记/任务');
    expect(input.placeholder).toContain('我的工作台/Tend/任务');
  });

  it('键入时走 setDailyTaskFolder 持久化', () => {
    const { tab, state } = mountTab();
    const daily = settingNamed(tab.containerEl, '每日任务目录')!;
    const input = daily.querySelector<HTMLInputElement>('input')!;
    input.value = '归档/每日';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(state.dailyFolderWrites).toEqual(['归档/每日']);
  });
});
