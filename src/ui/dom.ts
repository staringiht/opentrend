/**
 * 安全 DOM 助手。
 *
 * 插件里有一批内联 SVG 图标常量（`src/icons.ts` 与各视图内的少量图标）。
 * 它们只包含静态 SVG 标记，但直接写 `element.innerHTML = icon` 会被社区
 * Scorecard 判为不安全赋值。这里用 `DOMParser` 解析后 `importNode` 到目标
 * 文档，既保留原有 DOM 结构，又不经过 `innerHTML`。
 *
 * 动态文本一律走 `textContent`，不要把这些助手当成「任意 HTML 渲染器」。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 每个文档一份 SVG 模板缓存：同一图标字符串只解析一次，返回时克隆模板。 */
const svgTemplateCache = new WeakMap<Document, Map<string, SVGElement>>();

/**
 * 给 `<svg>` 根节点补上 `xmlns`。
 *
 * `src/icons.ts` 与各视图里的图标常量都是不带 `xmlns` 的片段。`DOMParser`
 * 以 `image/svg+xml` 解析这种片段时，根节点会落在 null 命名空间，浏览器
 * 不按 SVG 绘制（表现为只剩图标底色）。这里只调整解析输入，仍然走
 * `DOMParser` + `importNode`，不经过 `innerHTML`。
 */
function withSvgNamespace(icon: string): string {
  const openTag = /<svg\b[^>]*>/i.exec(icon);
  if (!openTag || /(?:^|\s)xmlns\s*=/.test(openTag[0])) return icon;
  const insertAt = openTag.index + '<svg'.length;
  return `${icon.slice(0, insertAt)} xmlns="${SVG_NS}"${icon.slice(insertAt)}`;
}

/** 把静态 SVG 字符串解析成当前文档可插入的节点；解析失败时返回 null。 */
export function createIcon(icon: string, doc: Document = activeDocument): SVGElement | null {
  if (!icon.trimStart().startsWith('<svg')) return null;
  let templates = svgTemplateCache.get(doc);
  if (!templates) {
    templates = new Map<string, SVGElement>();
    svgTemplateCache.set(doc, templates);
  }
  const cached = templates.get(icon);
  if (cached) return cached.cloneNode(true) as SVGElement;
  const parsed = new DOMParser().parseFromString(withSvgNamespace(icon), 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.localName !== 'svg') return null;
  const template = doc.importNode(root, true) as unknown as SVGElement;
  templates.set(icon, template);
  // 模板节点只留在缓存里，绝不直接插入 DOM。
  return template.cloneNode(true) as SVGElement;
}

/** 用一枚图标替换元素内容（图标常量必须是静态 SVG 字符串）。 */
export function setIcon(el: Element, icon: string): void {
  const node = createIcon(icon, el.ownerDocument);
  if (node) el.replaceChildren(node);
}

/** 在元素末尾追加一枚图标，保留已有子节点。 */
export function appendIcon(el: Element, icon: string): void {
  const node = createIcon(icon, el.ownerDocument);
  if (node) el.appendChild(node);
}

/**
 * 用「图标 + 文本」替换元素内容。
 * 可选的 `iconClass` 用来保留原模板里图标外层 span 的类名。
 */
export function setIconText(
  el: Element,
  icon: string,
  text: string,
  iconClass?: string,
): void {
  const doc = el.ownerDocument;
  const iconNode = createIcon(icon, doc);
  const label = createSpanIn(doc);
  label.textContent = text;
  if (iconClass) {
    const iconEl = createSpanIn(doc);
    iconEl.className = iconClass;
    if (iconNode) iconEl.appendChild(iconNode);
    el.replaceChildren(iconEl, label);
    return;
  }
  if (iconNode) el.replaceChildren(iconNode, label);
  else el.replaceChildren(label);
}

/**
 * 在**指定文档**里创建节点，但不挂到文档上。
 *
 * 2026-12-11 的官方宿主回归：`Document` 上同样继承了 Obsidian 的
 * `createEl` / `createDiv` / `createSpan`（Node.prototype），实际实现会把
 * 新节点 `appendChild` 到 `this`；在 `Document` 上调用就会抛
 * `HierarchyRequestError: Only one element on document allowed`，整个视图空白。
 *
 * 这里统一封装「属于该 doc、但未挂载」的建法：
 * 1. 优先用该文档自己的 `defaultView.createEl`（真实 Obsidian 每个窗口都有，
 *    它用该窗口的 document 建节点，且不设 parent）；
 * 2. 窗口上没有该方法时，退到该 doc 的 `DocumentFragment` 上建，再摘下来；
 *    片段属于该 doc，节点建好后 `ownerDocument` 一定是传入的 doc。
 *
 * 不直接用全局 `createEl`：全局函数固定用**主窗口**的 document，
 * 弹出窗口（popout）里会建出错误文档的节点。
 */
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** 按 Obsidian `createEl` 的选项语义配置节点（仅 fallback 路径使用）。 */
function applyDomOptions(el: HTMLElement, options?: DomElementInfo | string): void {
  if (typeof options === 'string') {
    el.className = options;
    return;
  }
  if (!options) return;
  if (options.cls) el.className = Array.isArray(options.cls) ? options.cls.join(' ') : options.cls;
  if (options.text !== undefined) {
    if (typeof options.text === 'string') el.textContent = options.text;
    else el.replaceChildren(options.text);
  }
  if (options.attr) {
    for (const [key, value] of Object.entries(options.attr)) {
      el.setAttribute(key, String(value));
    }
  }
  if (options.title !== undefined) el.title = options.title;
  if (options.value !== undefined) (el as HTMLElement & { value?: string }).value = options.value;
  if (options.type !== undefined) (el as HTMLElement & { type?: string }).type = options.type;
  if (options.placeholder !== undefined) {
    (el as HTMLElement & { placeholder?: string }).placeholder = options.placeholder;
  }
  if (options.href !== undefined) (el as HTMLElement & { href?: string }).href = options.href;
}

function createDetached<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options?: DomElementInfo | string,
  callback?: (el: HTMLElementTagNameMap[K]) => void,
): HTMLElementTagNameMap[K] {
  const view = doc.defaultView;
  if (view && typeof view.createEl === 'function') {
    const el = view.createEl(tag, options, callback);
    // 正常情况下 defaultView 的 document 就是 doc；万一宿主实现不一致，
    // 退回下面的原生命名空间路径，保证返回节点的 ownerDocument 正确。
    if (el.ownerDocument === doc) return el;
  }

  const el = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  applyDomOptions(el, options);
  callback?.(el);
  return el;
}

/** 在 `doc` 里建一个未挂载的任意标签元素（参数语义同 Obsidian 的 `createEl`）。 */
export function createElIn<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options?: DomElementInfo | string,
  callback?: (el: HTMLElementTagNameMap[K]) => void,
): HTMLElementTagNameMap[K] {
  return createDetached(doc, tag, options, callback);
}

/** 在 `doc` 里建一个未挂载的 `<div>`（参数语义同 Obsidian 的 `createDiv`）。 */
export function createDivIn(
  doc: Document,
  options?: DomElementInfo | string,
  callback?: (el: HTMLDivElement) => void,
): HTMLDivElement {
  return createDetached(doc, 'div', options, callback);
}

/** 在 `doc` 里建一个未挂载的 `<span>`（参数语义同 Obsidian 的 `createSpan`）。 */
export function createSpanIn(
  doc: Document,
  options?: DomElementInfo | string,
  callback?: (el: HTMLSpanElement) => void,
): HTMLSpanElement {
  return createDetached(doc, 'span', options, callback);
}

/**
 * 设置运行期动态 CSS 属性（含 `--*` 自定义属性），兼容 Obsidian 与 jsdom。
 *
 * 真实 Obsidian 的 `HTMLElement.setCssProps` 会逐项走 `style.setProperty`，
 * 能正确写入自定义属性；`setCssStyles` 只是 `style[key] = value`，写不了
 * `--*`。预览与 jsdom 没有 `setCssProps` 时同样退回标准 `setProperty`。
 */
export function applyCssProps(el: HTMLElement, props: Record<string, string>): void {
  const target = el as HTMLElement & {
    setCssProps?: (props: Record<string, string>) => void;
  };
  if (typeof target.setCssProps === 'function') {
    target.setCssProps(props);
    return;
  }
  for (const [name, value] of Object.entries(props)) {
    el.style.setProperty(name, value);
  }
}

/**
 * 给元素写运行期动态样式（如弹框像素坐标），兼容 Obsidian 与 jsdom。
 *
 * 静态样式一律写在 CSS 类里；这里只处理必须现算的内联值。普通属性真实
 * Obsidian 的 `HTMLElement.setCssStyles` 会走宿主推荐通道；自定义属性
 * (`--*`) 走 `applyCssProps`，避免被 `setCssStyles` 丢值。预览与 jsdom
 * 没有宿主方法时退回标准 `CSSStyleDeclaration.setProperty`。
 */
export function applyCssStyles(el: HTMLElement, styles: Record<string, string>): void {
  const customProps: Record<string, string> = {};
  const regularStyles: Record<string, string> = {};
  for (const [name, value] of Object.entries(styles)) {
    if (name.startsWith('--')) customProps[name] = value;
    else regularStyles[name] = value;
  }
  if (Object.keys(customProps).length > 0) applyCssProps(el, customProps);
  if (Object.keys(regularStyles).length === 0) return;

  const target = el as HTMLElement & {
    setCssStyles?: (styles: Partial<CSSStyleDeclaration>) => void;
  };
  if (typeof target.setCssStyles === 'function') {
    target.setCssStyles(regularStyles);
    return;
  }
  for (const [name, value] of Object.entries(regularStyles)) {
    const cssName = name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
    el.style.setProperty(cssName, value);
  }
}
