// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { applySkin, createSkinController, resolveSkin, type BodyThemeSource } from '../src/skin';

/** 构造一个只回答指定 class 的 body 主题源。 */
function bodyWith(classes: string[]): BodyThemeSource {
  const set = new Set(classes);
  return { contains: (className: string) => set.has(className) };
}

describe('skin: 皮肤模式解析', () => {
  it('follow 跟随 body 主题', () => {
    expect(resolveSkin('follow', bodyWith(['theme-dark']))).toBe('dark');
    expect(resolveSkin('follow', bodyWith(['theme-light']))).toBe('light');
    expect(resolveSkin('follow', bodyWith(['theme-dark', 'theme-light']))).toBe('dark');
    expect(resolveSkin('follow', bodyWith([]))).toBe('light');
  });

  it('follow 在 body 缺失时按浅色处理', () => {
    expect(resolveSkin('follow', null)).toBe('light');
    expect(resolveSkin('follow', undefined)).toBe('light');
  });

  it('light 强制浅色，忽略 body 主题', () => {
    expect(resolveSkin('light', bodyWith(['theme-dark']))).toBe('light');
    expect(resolveSkin('light', bodyWith(['theme-light']))).toBe('light');
  });

  it('dark 强制深色，忽略 body 主题', () => {
    expect(resolveSkin('dark', bodyWith(['theme-light']))).toBe('dark');
    expect(resolveSkin('dark', bodyWith(['theme-dark']))).toBe('dark');
  });

  it('applySkin 只动 tend- 作用域内的皮肤类与 data 属性', () => {
    document.body.className = 'theme-dark';
    const root = document.createElement('div');
    root.className = 'tend-root';
    applySkin(root, 'dark');
    expect(root.classList.contains('tend-skin-dark')).toBe(true);
    expect(root.classList.contains('tend-skin-light')).toBe(false);
    expect(root.getAttribute('data-tend-skin')).toBe('dark');

    applySkin(root, 'light');
    expect(root.classList.contains('tend-skin-light')).toBe(true);
    expect(root.classList.contains('tend-skin-dark')).toBe(false);
    expect(root.getAttribute('data-tend-skin')).toBe('light');
    // 不触碰 body 的 Obsidian 主题类
    expect(document.body.classList.contains('theme-dark')).toBe(true);
  });

  it('控制器在 follow 模式下响应 css-change，切到强制模式后不再跟随', () => {
    document.body.className = 'theme-light';
    const root = document.createElement('div');
    let listener: (() => void) | null = null;
    const notify = (): void => {
      listener?.();
    };
    const controller = createSkinController({
      root,
      mode: 'follow',
      doc: document,
      onCssChange: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    });

    expect(root.getAttribute('data-tend-skin')).toBe('light');

    document.body.className = 'theme-dark';
    notify();
    expect(root.getAttribute('data-tend-skin')).toBe('dark');

    controller.setMode('light');
    expect(root.getAttribute('data-tend-skin')).toBe('light');

    document.body.className = 'theme-dark';
    notify();
    expect(root.getAttribute('data-tend-skin')).toBe('light');

    controller.setMode('dark');
    expect(root.getAttribute('data-tend-skin')).toBe('dark');

    controller.destroy();
    expect(listener).toBeNull();
  });
});
