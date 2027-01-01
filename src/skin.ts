/**
 * 皮肤解析与应用。
 *
 * 规则：
 * - follow：读 Obsidian 的 body.theme-dark / body.theme-light（两者都没有时按浅色处理）
 * - light / dark：强制
 *
 * 结果以 `tend-skin-light` / `tend-skin-dark` 两个类挂在视图根节点上，
 * 真正的颜色由 styles.css 里 `.tend-root.tend-skin-dark { --tend-*: ... }` 提供。
 */
import { normalizePalette, type Palette, type SkinMode } from './settings';

export type ResolvedSkin = 'light' | 'dark';

/** 观察 body class 的能力，便于测试注入。 */
export interface BodyThemeSource {
  contains(className: string): boolean;
}

/**
 * 纯函数：根据皮肤模式与 body 的主题类算出实际皮肤。
 */
export function resolveSkin(mode: SkinMode, body: BodyThemeSource | null | undefined): ResolvedSkin {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  if (body && body.contains('theme-dark')) return 'dark';
  return 'light';
}

/** 从真实 DOM 读取 body 主题。 */
export function readBodyTheme(doc: Document): ResolvedSkin {
  const body = doc.body;
  if (body && body.classList.contains('theme-dark')) return 'dark';
  return 'light';
}

/** 当前 body 的主题类（供 resolveSkin 使用）。 */
function bodyThemeSource(doc: Document): BodyThemeSource {
  return { contains: (className) => Boolean(doc.body?.classList.contains(className)) };
}

/** 把皮肤写到视图根节点上（不触碰 Obsidian 全局样式）。 */
export function applySkin(root: HTMLElement, skin: ResolvedSkin): void {
  root.classList.toggle('tend-skin-dark', skin === 'dark');
  root.classList.toggle('tend-skin-light', skin === 'light');
  root.setAttribute('data-tend-skin', skin);
}

/**
 * 把配色写到视图根节点上。
 *
 * 暖纸是默认值，不写 `data-tend-palette`，保证未设置时仍然只命中
 * `.tend-root` / `.tend-root.tend-skin-dark` 里已有的暖纸变量。
 */
export function applyPalette(root: HTMLElement, palette: Palette): void {
  const next = normalizePalette(palette);
  if (next === 'official') {
    root.removeAttribute('data-tend-palette');
    return;
  }
  root.setAttribute('data-tend-palette', next);
}

/**
 * 皮肤控制器：负责在 follow 模式下响应 Obsidian 的 css-change。
 * 返回解绑函数。
 */
export interface SkinController {
  /** 立即按当前设置与 body 主题重算并应用。 */
  refresh(): void;
  /** 设置变化后调用（可切换强制模式）。 */
  setMode(mode: SkinMode): void;
  /** 设置变化后调用（可切换配色）。 */
  setPalette(palette: Palette): void;
  /** 解绑 css-change 监听。 */
  destroy(): void;
}

export interface SkinControllerOptions {
  root: HTMLElement;
  mode: SkinMode;
  /** 初始配色；缺省暖纸。 */
  palette?: Palette;
  doc: Document;
  /** 订阅 Obsidian 的 css-change；由调用方注册，返回解绑函数。 */
  onCssChange: (listener: () => void) => () => void;
}

/**
 * 监听皮肤 / 配色变化的便捷入口（Bases 等独立视图共用）。
 *
 * 行为与 createSkinController 完全一致；提供这个语义化名字让没有壳层的视图
 * 也能统一用 applySkin + applyPalette + watchSkin 跟随 6 套配色与明暗模式。
 */
export function watchSkin(options: SkinControllerOptions): SkinController {
  return createSkinController(options);
}

export function createSkinController(options: SkinControllerOptions): SkinController {
  const { root, doc, onCssChange } = options;
  let mode = options.mode;
  let palette = normalizePalette(options.palette);
  let disposed = false;
  let unsubscribe: (() => void) | null = null;

  const refresh = (): void => {
    if (disposed) return;
    applySkin(root, resolveSkin(mode, bodyThemeSource(doc)));
    applyPalette(root, palette);
  };

  // 始终订阅：follow 时用它实时跟随；强制模式时重算也无副作用。
  unsubscribe = onCssChange(refresh);
  refresh();

  return {
    refresh,
    setMode(next: SkinMode): void {
      mode = next;
      refresh();
    },
    setPalette(next: Palette): void {
      palette = normalizePalette(next);
      if (disposed) return;
      applyPalette(root, palette);
    },
    destroy(): void {
      disposed = true;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
