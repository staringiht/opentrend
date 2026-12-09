// @vitest-environment jsdom
/**
 * 设置页：扫描包含 / 排除路径列表的交互与非法路径拦截。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { createDefaultSettings, type TendSettings } from '../src/settings';

installDomExtensions();

function fakePlugin() {
  const state = {
    settings: createDefaultSettings() as TendSettings,
    writes: [] as Array<{ include: string[]; exclude: string[] }>,
  };
  const plugin = {
    settings: state.settings,
    getVersion: () => '0.6.7',
    async setScanRules(include: string[], exclude: string[]) {
      state.writes.push({ include: [...include], exclude: [...exclude] });
      plugin.settings = { ...plugin.settings, scanInclude: [...include], scanExclude: [...exclude] };
    },
    async setNewTaskLanding() {},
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

function mountTab(): { tab: TendSettingTab; plugin: ReturnType<typeof fakePlugin>['plugin']; state: ReturnType<typeof fakePlugin>['state'] } {
  const { plugin, state } = fakePlugin();
  const tab = new TendSettingTab(new App() as never, plugin as never);
  tab.display();
  document.body.appendChild(tab.containerEl);
  return { tab, plugin, state };
}

afterEach(() => {
  document.body.innerHTML = '';
});

function settingNamed(root: HTMLElement, name: string): HTMLElement {
  return [...root.querySelectorAll<HTMLElement>('.setting-item')].find(
    (item) => item.querySelector('.setting-item-name')?.textContent === name,
  )!;
}

async function addPath(setting: HTMLElement, value: string): Promise<void> {
  const input = setting.querySelector<HTMLInputElement>('.tend-scanpath-input')!;
  input.value = value;
  setting.querySelector<HTMLButtonElement>('.tend-scanpath-btn')!.click();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('设置页：扫描包含 / 排除', () => {
  it('紧挨每日任务目录之后，两项都有路径列表', () => {
    const { tab } = mountTab();
    const daily = settingNamed(tab.containerEl, '每日任务目录');
    const include = settingNamed(tab.containerEl, '扫描包含');
    const exclude = settingNamed(tab.containerEl, '扫描排除');
    const items = [...tab.containerEl.querySelectorAll<HTMLElement>('.setting-item')];
    expect(items.indexOf(include)).toBe(items.indexOf(daily) + 1);
    expect(items.indexOf(exclude)).toBe(items.indexOf(include) + 1);
    expect(include.querySelector('.tend-scanpath-empty')?.textContent).toContain('扫描全库');
    expect(exclude.querySelector('.tend-scanpath-empty')?.textContent).toContain('不排除');
  });

  it('拒绝 .. / 绝对路径 / 不存在 / 非 Markdown 文件，不写入设置', async () => {
    const { tab, state } = mountTab();
    const include = settingNamed(tab.containerEl, '扫描包含');
    await addPath(include, '../库外');
    await addPath(include, '/绝对');
    await addPath(include, '不存在的目录');
    await addPath(include, 'assets');
    expect(state.writes).toEqual([]);
    expect(include.querySelectorAll('.tend-scanpath-row')).toHaveLength(0);
  });

  it('接受已有文件夹与单篇 Markdown；每条可删除', async () => {
    const { tab, state } = mountTab();
    const include = settingNamed(tab.containerEl, '扫描包含');
    await addPath(include, 'Tend');
    expect(state.writes[state.writes.length - 1]?.include).toEqual(['Tend']);
    expect(include.querySelector('.tend-scanpath-row')?.textContent).toContain('Tend');

    const refreshed = settingNamed(tab.containerEl, '扫描包含');
    await addPath(refreshed, 'Tend/收件箱.md');
    expect(state.writes[state.writes.length - 1]?.include).toEqual(['Tend', 'Tend/收件箱.md']);

    const row = settingNamed(tab.containerEl, '扫描包含').querySelector<HTMLElement>('.tend-scanpath-row')!;
    row.querySelector<HTMLButtonElement>('.tend-scanpath-del')!.click();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.writes[state.writes.length - 1]?.include).toEqual(['Tend/收件箱.md']);
  });

  it('排除列表走同一套校验与写入', async () => {
    const { tab, state } = mountTab();
    const exclude = settingNamed(tab.containerEl, '扫描排除');
    await addPath(exclude, 'Tend');
    expect(state.writes[state.writes.length - 1]?.exclude).toEqual(['Tend']);
    expect(state.writes[state.writes.length - 1]?.include).toEqual([]);
  });
});
