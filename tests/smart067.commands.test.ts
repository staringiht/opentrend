// @vitest-environment jsdom
/**
 * 快捷命令与壳层动作：只补四条，不改既有五条名称。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import TendPlugin from '../main';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import { createDefaultSettings } from '../src/settings';
import { mountTendShell, type TendShell } from '../src/shell';
import { VIEW_TYPE } from '../src/constants';

installDomExtensions();

let plugin: TendPlugin | null = null;
let shell: TendShell | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  plugin?.onunload();
  plugin = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

function hostFor(repository: TendRepository): TendPluginHost {
  return {
    settings: { ...createDefaultSettings(), lastSeenReleaseNotesVersion: '0.6.7' },
    repository,
    getVersion: () => '0.6.7',
    getStorageLabel: () => '存储：Tend',
    setSkinMode: async () => {},
    setLastView: async () => {},
    setRootFolder: async () => {},
    setTasksCompat: async () => {},
    setNickname: async () => {},
    setMotto: async () => {},
    subscribe: () => () => {},
  };
}

function mount(view: 'home' | 'todo' | 'day' = 'home'): TendShell {
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host: hostFor({} as TendRepository),
    doc: document,
    now: () => new Date(2026, 2, 4, 9, 30, 0),
    initialView: view,
    attention: false,
  });
  return shell;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('快捷命令：注册', () => {
  it('既有命令名称不变，新增导出与导入命令，且不注册默认快捷键', async () => {
    plugin = new TendPlugin(new App() as never, {
      id: 'tend',
      name: 'Tend',
      version: '0.6.7',
      minAppVersion: '1.5.0',
      description: 'commands',
      author: 'Eason Li',
      authorUrl: '',
      fundingUrl: '',
      isDesktopOnly: false,
    } as never);
    await plugin.onload();
    const commands = (plugin as unknown as { commands: Array<{ id: string; name: string }> }).commands;
    expect(commands.map((command) => command.name)).toEqual([
      '打开工作台',
      '撤销上一次写回',
      '生成循环任务实例',
      '生成或打开日回顾',
      '生成或打开周回顾',
      '快速添加任务',
      '跳到今日',
      '新建便签',
      '在新任务里插入当前时间',
      '导出与导入',
      '打开 Bases 任务表',
      '打开 Bases 项目表',
      '打开 Bases 目标表',
      '打开 Bases 便签表',
      '打开 Bases 循环规则表',
    ]);
    const backup = commands.find((command) => command.id === 'open-export-import');
    expect(backup?.name).toBe('导出与导入');
    expect(commands.every((command) => !('hotkeys' in command))).toBe(true);
  });

  it('命令执行后能打开对应视图（真实插件 + shim 宿主）', async () => {
    const app = new App();
    plugin = new TendPlugin(app as never, {
      id: 'tend',
      name: 'Tend',
      version: '0.6.7',
      minAppVersion: '1.5.0',
      description: 'commands',
      author: 'Eason Li',
      authorUrl: '',
      fundingUrl: '',
      isDesktopOnly: false,
    } as never);
    await plugin.onload();
    const commands = (plugin as unknown as {
      commands: Array<{ id: string; callback: () => unknown }>;
    }).commands;
    const jump = commands.find((command) => command.id === 'jump-to-today')!;
    await jump.callback();
    await flush();
    expect(plugin['shell']?.currentView).toBe('day');
    expect(app.workspace.getLeavesOfType(VIEW_TYPE)).toHaveLength(1);
  });
});

describe('壳层命令动作', () => {
  it('快速添加任务：打开全局新建任务弹框', async () => {
    const shellRef = mount('home');
    shellRef.focusTodoQuickAdd();
    const modal = shellRef.root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    expect(modal!.querySelector('[data-tend-field="title"]')).not.toBeNull();
    expect(modal!.querySelector('[data-tend-natural-input]')).toBeNull();
  });

  it('插入当前时间：作为标题输入框的初始值', async () => {
    const shellRef = mount('home');
    shellRef.focusTodoQuickAdd('09:30 ');
    const input = shellRef.root.querySelector<HTMLInputElement>('[data-tend-field="title"]')!;
    expect(input.value).toBe('09:30 ');
    expect(shellRef.root.querySelector('[data-tend-natural-input]')).toBeNull();
  });

  it('跳到今日：进入日待办且显示本地今天', async () => {
    const shellRef = mount('home');
    shellRef.openDayToday();
    expect(shellRef.currentView).toBe('day');
    const heading = shellRef.root.querySelector('.tend-day-date')?.textContent ?? '';
    expect(heading).toContain('3月4日');
  });

  it('新建便签：打开与双击时间轴相同的表单，时间按 15 分钟吸附', async () => {
    const shellRef = mount('home');
    shellRef.openNewNote();
    expect(shellRef.currentView).toBe('home');
    const modal = shellRef.root.querySelector<HTMLElement>('.tend-modal')!;
    expect(modal.textContent).toContain('新建便签');
    const time = modal.querySelector<HTMLInputElement>('input[type="time"]')!;
    expect(time.value).toBe('09:30');
  });
});
