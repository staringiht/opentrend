// @vitest-environment jsdom
/**
 * 回归：Document 上不能建「会挂载」的节点。
 *
 * 2026-12-11 官方 Obsidian 1.15.1 里，`Document` 继承了 Node.prototype 的
 * `createEl` / `createDiv` / `createSpan`，实现会把新节点 appendChild 到 `this`，
 * 于是在 Document 上调用就抛 HierarchyRequestError，整个 Tend 视图空白。
 *
 * 这里同时锁三件事：
 * 1. 测试 shim 必须和真实 Obsidian 一样：Document 上调用要尝试挂载并失败；
 * 2. 全局 createEl / createDiv / createSpan 仍然可用，但返回未挂载、属于当前
 *    document 的节点；
 * 3. 统一封装 createElIn / createDivIn / createSpanIn 在传入的文档里建节点，
 *    不挂载，且 ownerDocument 就是传入的 doc（popout 文档也不串）。
 */
import { describe, expect, it } from 'vitest';
import { applyCssStyles, createDivIn, createElIn, createSpanIn } from '../src/ui/dom';

function expectDocumentAppendFailure(run: () => unknown): void {
  let error: unknown;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeDefined();
  // 浏览器抛 DOMException(HierarchyRequestError)；jsdom 的实现信息里会带这句。
  expect(String(error)).toMatch(/Only one element on document allowed|HierarchyRequest/i);
}

describe('Document 上的 createEl / createDiv / createSpan', () => {
  it('会像真实 Obsidian 一样尝试挂载并失败', () => {
    expectDocumentAppendFailure(() => document.createDiv());
    expectDocumentAppendFailure(() => document.createEl('div'));
    expectDocumentAppendFailure(() => document.createSpan());
  });

  it('Document 失败后不会留下元素子节点', () => {
    expect(document.documentElement).not.toBeNull();
    expect(document.querySelector('body > div')).toBeNull();
  });
});

describe('全局 createEl / createDiv / createSpan', () => {
  it('返回未挂载且属于当前 document 的节点', () => {
    const div = createDiv();
    const el = createEl('section');
    const span = createSpan();

    for (const node of [div, el, span]) {
      expect(node.parentNode).toBeNull();
      expect(node.ownerDocument).toBe(document);
    }
  });
});

describe('createElIn / createDivIn / createSpanIn', () => {
  it('在当前文档里建未挂载节点', () => {
    const div = createDivIn(document);
    const el = createElIn(document, 'section');
    const span = createSpanIn(document);

    for (const node of [div, el, span]) {
      expect(node.parentNode).toBeNull();
      expect(node.ownerDocument).toBe(document);
    }
  });

  it('在另一个文档（模拟 popout）里建节点时保留 ownerDocument', () => {
    const popout = document.implementation.createHTMLDocument('popout');
    let callbackDoc: Document | null = null;

    const div = createDivIn(popout);
    const el = createElIn(popout, 'section', { cls: 'tend-popout', text: 'x' }, (node) => {
      callbackDoc = node.ownerDocument;
    });
    const span = createSpanIn(popout, 'tend-span');

    expect(div.ownerDocument).toBe(popout);
    expect(el.ownerDocument).toBe(popout);
    expect(span.ownerDocument).toBe(popout);
    expect(callbackDoc).toBe(popout);

    for (const node of [div, el, span]) {
      expect(node.parentNode).toBeNull();
    }
    expect(popout.documentElement.querySelector('section')).toBeNull();
    expect(el.className).toBe('tend-popout');
    expect(el.textContent).toBe('x');
    expect(span.className).toBe('tend-span');
  });
});

describe('applyCssStyles：Obsidian setCssStyles 优先，jsdom 回退等价', () => {
  it('真实宿主有 setCssStyles 时走该方法，不直接写 style 属性', () => {
    const el = createDivIn(document);
    const seen: Array<Record<string, string>> = [];
    Object.defineProperty(el, 'setCssStyles', {
      value: (styles: Partial<CSSStyleDeclaration>) => {
        seen.push({ left: styles.left ?? '', top: styles.top ?? '' });
      },
    });
    applyCssStyles(el, { left: '12px', top: '34px' });
    expect(seen).toEqual([{ left: '12px', top: '34px' }]);
    expect(el.style.left).toBe('');
  });

  it('jsdom 没有 setCssStyles 时通过 setProperty 写入同样的像素坐标', () => {
    const el = createDivIn(document);
    applyCssStyles(el, { left: '140px', top: '258px' });
    expect(el.style.left).toBe('140px');
    expect(el.style.top).toBe('258px');
  });
});
