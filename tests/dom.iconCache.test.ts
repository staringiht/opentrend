// @vitest-environment jsdom
/**
 * 0.8.0 回归：SVG 模板按 Document 缓存，返回克隆且保留 SVG 命名空间。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIcon } from '../src/ui/dom';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">' +
  '<path d="M5 12l5 5L20 7"/></svg>';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createIcon 模板缓存', () => {
  it('同一图标同一文档只解析一次，每次返回独立克隆且保留 SVG 命名空间', () => {
    const doc = document.implementation.createHTMLDocument('icon-cache');
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');

    const first = createIcon(ICON, doc);
    const second = createIcon(ICON, doc);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    expect(first!.outerHTML).toBe(second!.outerHTML);
    expect(first!.namespaceURI).toBe(SVG_NS);
    expect(first!.querySelector('path')?.namespaceURI).toBe(SVG_NS);
    expect(first!.parentNode).toBeNull();
    expect(second!.parentNode).toBeNull();

    // 修改一次返回值不会污染缓存模板，也不会把模板节点插入 DOM。
    first!.setAttribute('data-mutated', '1');
    const third = createIcon(ICON, doc);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(third!.getAttribute('data-mutated')).toBeNull();
    expect(third!.parentNode).toBeNull();
    expect(doc.body.querySelector('svg')).toBeNull();
  });

  it('不同文档各自缓存；解析失败返回 null 且不缓存失败结果', () => {
    const docA = document.implementation.createHTMLDocument('a');
    const docB = document.implementation.createHTMLDocument('b');
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');

    createIcon(ICON, docA);
    createIcon(ICON, docA);
    createIcon(ICON, docB);
    expect(parseSpy).toHaveBeenCalledTimes(2);

    const bad = '<svg><';
    expect(createIcon(bad, docA)).toBeNull();
    expect(createIcon(bad, docA)).toBeNull();
    expect(parseSpy).toHaveBeenCalledTimes(4);
  });
});
