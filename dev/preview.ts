/**
 * 预览页启动器。
 *
 * 用 dev/obsidian-shim.ts 顶替 obsidian 运行时，真实走一遍插件入口：
 * onload → 注册视图 → 激活视图 → ItemView.onOpen → 挂载视图壳。
 *
 * URL 参数：
 *   ?skin=dark|light   设置预览宿主主题（body.theme-dark / theme-light），
 *                      插件默认 skinMode=follow，因此壳会跟着变。
 *   ?view=<name>       初始视图，取值见 src/router.ts（home/todo/day/week/month/year/
 *                      calendar/life/project/recur）。
 */
import type { Plugin as PluginType } from 'obsidian';
import TendPlugin from '../main';
import { VIEW_TYPE } from '../src/constants';
import { resolveViewId, VIEWS } from '../src/router';
import type { SkinMode } from '../src/settings';
import { buildPreviewFiles } from './previewVault';

interface PreviewState {
  skin: 'dark' | 'light';
  view: string;
}

function readParams(): PreviewState {
  const params = new URLSearchParams(window.location.search);
  const skin = params.get('skin') === 'dark' ? 'dark' : 'light';
  const view = resolveViewId(params.get('view'));
  return { skin, view };
}

function applyHostTheme(skin: 'dark' | 'light'): void {
  document.body.classList.toggle('theme-dark', skin === 'dark');
  document.body.classList.toggle('theme-light', skin === 'light');
  document.documentElement.setAttribute('data-tend-preview-skin', skin);
}

async function boot(): Promise<void> {
  const state = readParams();
  applyHostTheme(state.skin);

  const mount = document.getElementById('tend-preview-mount');
  if (!mount) throw new Error('缺少 #tend-preview-mount');

  // 动态 import，确保 body class 先就位（follow 模式第一次解析才正确）
  const shim = await import('obsidian');
  (shim as any).installDomExtensions?.();
  // ?day=empty 只用于预览空态（F-43）：去掉今天相关任务，其余数据保持不变。
  const params = new URLSearchParams(window.location.search);
  const app = new (shim as any).App(
    params.get('day') === 'empty' ? buildPreviewFiles(new Date(), { emptyDay: true }) : undefined,
  );
  const manifest = {
    id: 'tend',
    name: 'Tend',
    version: '0.6.7',
    minAppVersion: '1.5.0',
    description: 'Tend preview',
    author: 'Tend',
    authorUrl: '',
    fundingUrl: '',
    isDesktopOnly: false,
  };
  const plugin = new TendPlugin(app as any, manifest as any) as TendPlugin & PluginType;

  await plugin.onload();

  // 预览固定 follow + 本次 URL 指定的初始视图
  plugin.settings = {
    ...plugin.settings,
    skinMode: 'follow' as SkinMode,
    lastView: state.view as any,
  };
  await plugin.saveData(plugin.settings);

  await plugin.activateView();

  const leaves = app.workspace.getLeavesOfType(VIEW_TYPE);
  const leaf = leaves[0];
  if (!leaf) throw new Error('视图未创建');
  mount.appendChild(leaf.containerEl);

  // 预览页自己的小工具条：只在预览里出现，不属于插件 UI
  // 预览工具条在 preview.html 里只有 class，没有 id；两处都兼容
  const bar =
    document.getElementById('tend-preview-bar') ??
    document.querySelector<HTMLElement>('.tend-preview-bar');
  if (bar) {
    const select = bar.querySelector<HTMLSelectElement>('[data-preview-view]');
    if (select) {
      const current = resolveViewId(state.view);
      for (const view of VIEWS) {
        const option = document.createElement('option');
        option.value = view.id;
        option.textContent = view.title;
        if (view.id === current) option.selected = true;
        select.appendChild(option);
      }
      select.addEventListener('change', () => {
        const shell = (plugin as any).shell as { setView: (id: string) => void } | null;
        shell?.setView(select.value);
      });
    }

    const themeToggle = bar.querySelector<HTMLButtonElement>('[data-preview-theme]');
    if (themeToggle) {
      themeToggle.addEventListener('click', () => {
        const dark = !document.body.classList.contains('theme-dark');
        applyHostTheme(dark ? 'dark' : 'light');
        app.workspace.trigger('css-change');
        themeToggle.textContent = dark ? '预览宿主：深色' : '预览宿主：浅色';
      });
      themeToggle.textContent = state.skin === 'dark' ? '预览宿主：深色' : '预览宿主：浅色';
    }
  }
}

boot().catch((error) => {
  console.error(error);
  const mount = document.getElementById('tend-preview-mount');
  if (mount) {
    const message = document.createElement('pre');
    message.className = 'tend-preview-error';
    message.textContent = `预览启动失败：${String(error)}\n\n${(error as Error)?.stack ?? ''}`;
    mount.appendChild(message);
  }
});
