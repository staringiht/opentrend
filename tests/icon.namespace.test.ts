// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { LOGO_ICON, VIEW_ICONS } from '../src/icons';
import { appendIcon, createIcon, setIcon, setIconText } from '../src/ui/dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 断言图标根节点和所有图形子节点都落在 SVG 命名空间。 */
function expectSvgNamespace(node: SVGElement | null): void {
  expect(node).not.toBeNull();
  expect(node!.localName).toBe('svg');
  expect(node!.namespaceURI).toBe(SVG_NS);

  const shapes = node!.querySelectorAll('path, rect, circle');
  expect(shapes.length).toBeGreaterThan(0);
  for (const shape of shapes) {
    expect(shape.namespaceURI).toBe(SVG_NS);
  }
}

describe('createIcon 为内联 SVG 补齐命名空间', () => {
  it('品牌幼苗 LOGO_ICON 的 svg 与 path 都在 SVG 命名空间', () => {
    expectSvgNamespace(createIcon(LOGO_ICON));
  });

  it('「主功能」下拉里小便签 / 待办清单的视图图标在 SVG 命名空间', () => {
    // home 在导航里显示为「小便签」，todo 显示为「待办清单」。
    expectSvgNamespace(createIcon(VIEW_ICONS.home));
    expectSvgNamespace(createIcon(VIEW_ICONS.todo));
  });

  it('setIcon / appendIcon / setIconText 插入的节点同样带命名空间', () => {
    const doc = document;

    const replaced = doc.createElement('span');
    setIcon(replaced, LOGO_ICON);
    expectSvgNamespace(replaced.querySelector('svg'));

    const appended = doc.createElement('span');
    appendIcon(appended, VIEW_ICONS.todo);
    expectSvgNamespace(appended.querySelector('svg'));

    const labelled = doc.createElement('span');
    setIconText(labelled, VIEW_ICONS.home, '小便签', 'tend-nav-ico');
    expectSvgNamespace(labelled.querySelector('svg'));
    expect(labelled.textContent).toContain('小便签');
  });

  it('已经带 xmlns 的图标不会重复注入，仍能正常解析', () => {
    const withNamespace = LOGO_ICON.replace('<svg', `<svg xmlns="${SVG_NS}"`);
    const node = createIcon(withNamespace);
    expectSvgNamespace(node);
  });
});
