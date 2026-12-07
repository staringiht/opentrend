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

/** 把静态 SVG 字符串解析成当前文档可插入的节点；解析失败时返回 null。 */
export function createIcon(icon: string, doc: Document = document): SVGElement | null {
  if (!icon.trimStart().startsWith('<svg')) return null;
  const parsed = new DOMParser().parseFromString(icon, 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.localName !== 'svg') return null;
  return doc.importNode(root, true) as unknown as SVGElement;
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
  const label = doc.createElement('span');
  label.textContent = text;
  if (iconClass) {
    const iconEl = doc.createElement('span');
    iconEl.className = iconClass;
    if (iconNode) iconEl.appendChild(iconNode);
    el.replaceChildren(iconEl, label);
    return;
  }
  if (iconNode) el.replaceChildren(iconNode, label);
  else el.replaceChildren(label);
}
