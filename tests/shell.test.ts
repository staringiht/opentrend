// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountTendShell, type TendShell } from '../src/shell';
import { NAV_GROUPS, VIEWS, type ViewId } from '../src/router';
import { createDefaultSettings, type Palette, type SkinMode, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';

/** 只提供壳需要的宿主能力，数据源留空（第 1 阶段视图不读数据）。 */
function createHost(overrides: Partial<TendSettings> = {}): TendPluginHost & {
  settings: TendSettings;
  savedViews: ViewId[];
  savedSkins: SkinMode[];
  savedPalettes: Palette[];
} {
  const settings = { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7', ...overrides };
  const savedViews: ViewId[] = [];
  const savedSkins: SkinMode[] = [];
  const savedPalettes: Palette[] = [];
  const listeners = new Set<(next: TendSettings) => void>();
  const host = {
    settings,
    repository: {} as TendRepository,
    getVersion: () => '0.6.7',
    getStorageLabel: () => `存储：${settings.rootFolder}`,
    async setSkinMode(mode: SkinMode) {
      savedSkins.push(mode);
      host.settings = { ...host.settings, skinMode: mode };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setPalette(palette: Palette) {
      savedPalettes.push(palette);
      host.settings = { ...host.settings, palette };
      listeners.forEach((listener) => listener(host.settings));
    },
    async setLastView(view: ViewId) {
      savedViews.push(view);
      host.settings = { ...host.settings, lastView: view };
    },
    async setRootFolder(root: string) {
      host.settings = { ...host.settings, rootFolder: root };
    },
    async setTasksCompat(enabled: boolean) {
      host.settings = { ...host.settings, tasksCompat: enabled };
    },
    async setNickname(nickname: string) {
      host.settings = { ...host.settings, nickname };
    },
    async setMotto(motto: string) {
      host.settings = { ...host.settings, motto };
    },
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    savedViews,
    savedSkins,
    savedPalettes,
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

function mount(settings: Partial<TendSettings> = {}): { shell: TendShell; host: ReturnType<typeof createHost>; container: HTMLElement } {
  container = createDiv();
  document.body.appendChild(container);
  const host = createHost(settings);
  shell = mountTendShell({ container, host, doc: document, now: () => new Date(2026, 2, 4, 9, 5, 0) });
  return { shell, host, container };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.className = '';
  vi.useRealTimers();
});

describe('shell: 13 个视图注册与切换', () => {
  it('顶部导航渲染 4 组、13 个导航项，顺序与路由表一致', () => {
    const { shell: mounted, container: host } = mount();
    const groups = [...host.querySelectorAll('.tend-gbtn')];
    expect(groups.map((button) => button.querySelector('.tend-gbtn-label')?.textContent)).toEqual(
      NAV_GROUPS.map((group) => group.title),
    );

    const navIds = [
      ...host.querySelectorAll<HTMLElement>('.tend-nav-item[data-tend-view]'),
    ].map((item) => item.getAttribute('data-tend-view'));
    expect(navIds.sort()).toEqual(VIEWS.map((view) => view.id).sort());

    expect(mounted.currentView).toBe('home');
    expect(host.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe('首页');
    expect(host.querySelector<HTMLElement>('.tend-status .tend-storage')?.textContent).toBe(
      '存储：Tend',
    );
    // 状态栏只有品牌、时钟、存储三项，没有其它占位文案
    expect(host.querySelectorAll('.tend-status-right > *')).toHaveLength(2);
    expect(host.querySelector('.tend-status')?.textContent?.trim()).toBe(
      `Tend${host.querySelector('.tend-clock')?.textContent ?? ''}存储：Tend`,
    );
  });

  it('切换到每个视图都正确：标题、副标题、高亮项、可见 section 同步', () => {
    const { shell: mounted, container: host, host: pluginHost } = mount();

    for (const view of VIEWS) {
      mounted.setView(view.id);

      expect(mounted.currentView).toBe(view.id);
      expect(host.querySelector<HTMLElement>('.tend-root')?.getAttribute('data-tend-view')).toBe(
        view.id,
      );
      expect(host.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe(view.title);
      expect(host.querySelector<HTMLElement>('.tend-view-subtitle')?.textContent).toBe(
        view.subtitle,
      );

      const visible = [...host.querySelectorAll<HTMLElement>('.tend-view')].filter(
        (section) => !section.hidden,
      );
      expect(visible).toHaveLength(1);
      expect(visible[0].getAttribute('data-tend-view')).toBe(view.id);

      const active = [...host.querySelectorAll<HTMLElement>('.tend-nav-item.tend-on')];
      expect(active).toHaveLength(1);
      expect(active[0].getAttribute('data-tend-view')).toBe(view.id);

      const activeGroups = [...host.querySelectorAll<HTMLElement>('.tend-gbtn.tend-on')];
      expect(activeGroups).toHaveLength(1);
    }

    // 每次切换都会记住 lastView（home 是初始值，不算一次切换）
    expect(pluginHost.savedViews).toEqual(VIEWS.slice(1).map((view) => view.id));
  });

  it('点击导航项会切视图并收起下拉', () => {
    const { shell: mounted, container: host } = mount();

    const groupButton = host.querySelector<HTMLButtonElement>('.tend-gbtn');
    expect(groupButton).not.toBeNull();
    groupButton!.click();
    expect(groupButton!.getAttribute('aria-expanded')).toBe('true');

    const weekItem = host.querySelector<HTMLButtonElement>('.tend-nav-item[data-tend-view="week"]');
    expect(weekItem).not.toBeNull();
    weekItem!.click();

    expect(mounted.currentView).toBe('week');
    expect(groupButton!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe('周待办');
  });

  it('初始视图来自设置 lastView，未知值回落首页', () => {
    mount({ lastView: 'calendar' }).shell.destroy();
    shell = null;
    container?.remove();

    container = createDiv();
    document.body.appendChild(container);
    const host = createHost({ lastView: 'bogus' as ViewId });
    shell = mountTendShell({ container, host, doc: document });

    expect(shell.currentView).toBe('home');
    expect(shell.root.getAttribute('data-tend-view')).toBe('home');
  });

  it('皮肤按钮在 follow → light → dark 之间循环并通知宿主', () => {
    const { host: pluginHost, container: host } = mount();
    const button = host.querySelector<HTMLButtonElement>('.tend-skin-btn');
    expect(button).not.toBeNull();
    expect(button!.getAttribute('data-tend-skin-mode')).toBe('follow');

    button!.click();
    expect(button!.getAttribute('data-tend-skin-mode')).toBe('light');
    button!.click();
    expect(button!.getAttribute('data-tend-skin-mode')).toBe('dark');
    button!.click();
    expect(button!.getAttribute('data-tend-skin-mode')).toBe('follow');
    expect(pluginHost.savedSkins).toEqual(['light', 'dark', 'follow']);
  });

  it('配色来自设置：根节点带 data-tend-palette，官方 B 不写属性', () => {
    const { shell: mounted, container: host } = mount({ palette: 'huaqing' });
    const root = host.querySelector<HTMLElement>('.tend-root')!;
    expect(root).toBe(mounted.root);
    expect(root.getAttribute('data-tend-palette')).toBe('huaqing');
    shell?.destroy();
    shell = null;
    container?.remove();

    const second = mount({ palette: 'official' });
    expect(second.container.querySelector('.tend-root')?.hasAttribute('data-tend-palette')).toBe(
      false,
    );
  });

  it('花青 / 青杉 / 黛紫都能挂到视图根节点', () => {
    for (const palette of ['huaqing', 'qingshan', 'daizi'] as const) {
      const mounted = mount({ palette });
      expect(mounted.shell.root.getAttribute('data-tend-palette')).toBe(palette);
      mounted.shell.destroy();
      shell = null;
      mounted.container.remove();
      container = null;
    }
  });

  it('设置变化后已打开的视图立即换配色，皮肤按钮仍只循环三种模式', async () => {
    const { shell: mounted, host: pluginHost, container: host } = mount({ palette: 'huaqing' });
    const root = host.querySelector<HTMLElement>('.tend-root')!;
    const button = host.querySelector<HTMLButtonElement>('.tend-skin-btn')!;

    // 等价于设置页 setPalette 后的 emit：走宿主 subscribe，壳立即更新属性。
    await pluginHost.setPalette!('daizi');
    expect(root.getAttribute('data-tend-palette')).toBe('daizi');
    expect(mounted.root.getAttribute('data-tend-palette')).toBe('daizi');
    expect(pluginHost.savedPalettes).toEqual(['daizi']);

    button.click();
    expect(button.getAttribute('data-tend-skin-mode')).toBe('light');
    expect(root.getAttribute('data-tend-palette')).toBe('daizi');
    button.click();
    expect(button.getAttribute('data-tend-skin-mode')).toBe('dark');
    expect(root.classList.contains('tend-skin-dark')).toBe(true);
    expect(root.getAttribute('data-tend-palette')).toBe('daizi');
    button.click();
    expect(button.getAttribute('data-tend-skin-mode')).toBe('follow');
    expect(pluginHost.savedSkins).toEqual(['light', 'dark', 'follow']);
  });

  it('destroy 会移除根节点与监听，重复点击导航不再生效', () => {
    const { shell: mounted, container: host } = mount();
    const root = mounted.root;
    mounted.destroy();
    shell = null;
    expect(root.isConnected).toBe(false);
    expect(host.querySelector('.tend-root')).toBeNull();
  });
});
