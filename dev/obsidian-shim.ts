/**
 * 最小 Obsidian API mock —— 只覆盖第 1 阶段 dev 预览真正用到的接口：
 * ItemView / Plugin / PluginSettingTab / Setting / Notice / WorkspaceLeaf / App。
 *
 * 这不是完整实现，也不打算成为完整实现：预览页的价值是「不开 Obsidian 也能看壳」，
 * 所以 API 行为以「够壳跑起来」为准，不模拟 vault / metadataCache / 编辑器。
 */

/** 预览 shim 总是按最新 API 工作；正式插件里由 Obsidian 真实实现。 */
export function requireApiVersion(_version: string): boolean {
  return true;
}

/**
 * 最小文件类型：真实 Obsidian 的 `TFile` / `TFolder` 有运行时构造器，
 * 源码里按社区规则用 `instanceof TFile` 收窄；预览与测试宿主也必须提供，
 * 否则这行检查会在无宿主环境里抛「Right-hand side of 'instanceof' is not an object」。
 * 预览自己的文件是鸭子类型（`PreviewTFile`），仍可走 `extension` 回退。
 */
export abstract class TAbstractFile {
  path = '';
  name = '';
  parent: TAbstractFile | null = null;
}

export class TFile extends TAbstractFile {
  basename = '';
  extension = '';
  stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

/**
 * 界面语言探测：真实 Obsidian 从 `obsidian` 导出 moment，`moment.locale()`
 * 跟随 Obsidian 的界面语言。测试默认中文；需要验证英文时用
 * {@link setMomentLocale} 切换后再动态导入 i18n 模块。
 */
let currentMomentLocale = 'zh-cn';

export function setMomentLocale(locale: string): void {
  currentMomentLocale = locale;
}

export const moment = {
  locale(): string {
    return currentMomentLocale;
  },
};

interface DomElementOptions {
  text?: string | DocumentFragment;
  cls?: string | string[];
  attr?: Record<string, unknown>;
  title?: string;
  value?: string;
  type?: string;
  placeholder?: string;
  href?: string;
}

/** Obsidian 给 DOM 节点挂的便捷方法；只在预览页补到原型上。 */
type ObsidianDomElement = Omit<HTMLElement, 'createEl' | 'createDiv' | 'createSpan'> & {
  createEl(tag: string, options?: DomElementOptions): HTMLElement;
  createDiv(options?: DomElementOptions): HTMLElement;
  createSpan(options?: DomElementOptions): HTMLElement;
};

/** 按 Obsidian 的语义给新节点设置 cls / text / attr 等选项。 */
function applyElementOptions(el: HTMLElement, options?: DomElementOptions | string): void {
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

/** 直接建一个不挂载的节点，用当前窗口的 document。 */
function createDetachedElement(tag: string, options?: DomElementOptions | string): HTMLElement {
  const el = document.createElementNS('http://www.w3.org/1999/xhtml', tag);
  applyElementOptions(el, options);
  return el;
}

/**
 * 给 Node.prototype 补 createEl / createDiv / createSpan（真实 Obsidian 也这么做）。
 *
 * 关键：真实 Obsidian 的实现会把新节点 appendChild 到 `this`。这里保持同样行为，
 * **包括 `this` 是 Document 的情况** —— 对 Document appendChild 元素节点会抛
 * HierarchyRequestError，和 2026-12-11 官方宿主的表现一致。测试环境不再为
 * Document 特判跳过插入，否则「视图壳能开」的假绿会再次漏掉这个回归。
 */
function createChildElement(
  parent: Node,
  tag: string,
  options?: DomElementOptions | string,
  callback?: (el: HTMLElement) => void,
): HTMLElement {
  const doc =
    parent.nodeType === Node.DOCUMENT_NODE
      ? (parent as unknown as Document)
      : (parent.ownerDocument ?? document);
  const el = doc.createElementNS('http://www.w3.org/1999/xhtml', tag);
  applyElementOptions(el, options);
  callback?.(el);
  parent.appendChild(el);
  return el;
}

function installCreateElHelpers(): void {
  if (typeof Node === 'undefined') return;
  const proto = Node.prototype as unknown as {
    createEl?: unknown;
    createDiv?: unknown;
    createSpan?: unknown;
  };
  if (typeof proto.createEl === 'function') return;
  proto.createEl = function createEl(
    this: Node,
    tag: string,
    options?: DomElementOptions | string,
    callback?: (el: HTMLElement) => void,
  ): HTMLElement {
    return createChildElement(this, tag, options, callback);
  };
  proto.createDiv = function createDiv(
    this: Node,
    options?: DomElementOptions | string,
    callback?: (el: HTMLElement) => void,
  ): HTMLElement {
    return createChildElement(this, 'div', options, callback);
  };
  proto.createSpan = function createSpan(
    this: Node,
    options?: DomElementOptions | string,
    callback?: (el: HTMLElement) => void,
  ): HTMLElement {
    return createChildElement(this, 'span', options, callback);
  };
}

/** 把 Obsidian 的裸 createEl / createDiv / createSpan 与 activeDocument 补到全局。 */
function installGlobalHelpers(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const scope = window as unknown as {
    createEl?: (
      tag: string,
      options?: DomElementOptions | string,
      callback?: (el: HTMLElement) => void,
    ) => HTMLElement;
    createDiv?: (
      options?: DomElementOptions | string,
      callback?: (el: HTMLElement) => void,
    ) => HTMLElement;
    createSpan?: (
      options?: DomElementOptions | string,
      callback?: (el: HTMLElement) => void,
    ) => HTMLElement;
    activeDocument?: Document;
    activeWindow?: Window;
  };
  if (typeof scope.createEl !== 'function') {
    // 全局 createEl 与真实 Obsidian 一样「不设 parent」，不能转去 doc.createEl，
    // 否则 Document 开始抛错后全局调用也会被误伤。
    scope.createEl = (tag, options, callback) => {
      const el = createDetachedElement(tag, options);
      callback?.(el);
      return el;
    };
  }
  if (typeof scope.createDiv !== 'function') {
    scope.createDiv = (options, callback) => {
      const el = createDetachedElement('div', options);
      callback?.(el);
      return el;
    };
  }
  if (typeof scope.createSpan !== 'function') {
    scope.createSpan = (options, callback) => {
      const el = createDetachedElement('span', options);
      callback?.(el);
      return el;
    };
  }
  if (!scope.activeDocument) scope.activeDocument = document;
  if (!scope.activeWindow) scope.activeWindow = window;
}

/**
 * Obsidian 给 DOM 节点挂了一批便捷方法，
 * 插件代码（含 main.ts 的 contentEl.empty()）依赖它们。
 * 预览环境需要在 shim 加载时补上，且只影响本页。
 */
export function installDomExtensions(): void {
  if (typeof HTMLElement === 'undefined') return;
  installCreateElHelpers();
  installGlobalHelpers();
  const proto = HTMLElement.prototype as unknown as ObsidianDomElement;
  if ((proto as unknown as { empty?: unknown }).empty !== undefined) return;

  proto.empty = function empty(): void {
    while (this.firstChild) this.removeChild(this.firstChild);
  };
  proto.addClass = function addClass(...classes: string[]): void {
    this.classList.add(...classes.filter(Boolean));
  };
  proto.removeClass = function removeClass(...classes: string[]): void {
    this.classList.remove(...classes.filter(Boolean));
  };
  proto.toggleClass = function toggleClass(classes: string | string[], value: boolean): void {
    const list = Array.isArray(classes) ? classes : [classes];
    for (const cls of list) this.classList.toggle(cls, value);
  };
  proto.hasClass = function hasClass(cls: string): boolean {
    return this.classList.contains(cls);
  };
  proto.setText = function setText(text: string): void {
    this.textContent = text;
  };
  proto.setAttr = function setAttr(name: string, value: string): void {
    this.setAttribute(name, value);
  };
  proto.detach = function detach(): void {
    this.remove();
  };
}

installDomExtensions();


type Listener = (...args: never[]) => unknown;

/** 极简事件总线，模拟 Obsidian 的 Events。 */
export class Events {
  private readonly handlers = new Map<string, Set<Listener>>();

  on(name: string, callback: Listener): { name: string; callback: Listener } {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(callback);
    return { name, callback };
  }

  off(name: string, callback: Listener): void {
    this.handlers.get(name)?.delete(callback);
  }

  offref(ref: { name: string; callback: Listener }): void {
    this.off(ref.name, ref.callback);
  }

  trigger(name: string, ...args: unknown[]): void {
    for (const callback of this.handlers.get(name) ?? []) {
      (callback as (...values: unknown[]) => unknown)(...args);
    }
  }
}

/** 模拟 Workspace：只实现 getLeavesOfType / iterateAllLeaves / getLeaf / revealLeaf / on。 */
export class Workspace extends Events {
  private readonly leaves: WorkspaceLeaf[] = [];
  /**
   * 真实 Obsidian 在首轮 metadata 解析完成后把 `layoutReady` 置 true，
   * 但它**不保证** metadataCache 已经解析完所有文件；预览的 metadataCache
   * 是现算的，会在订阅 `resolved` 时立即回调，所以这里仍保留这个字段给布局用。
   */
  private _layoutReady = true;
  private readonly layoutReadyCallbacks: Array<() => void> = [];
  /**
   * 模拟 `workspace.getLayout()` 返回的布局树。
   *
   * 默认是一个已恢复、但没有 Tend 主视图的空布局：短宽限后可以确定走无宿主
   * 路径，不会让已有测试空等 8 秒。回归用例可用 {@link setLayout} 写入官方
   * `workspace.json` 形状的节点（叶子 `type: "leaf"`、`state.type: "tend-main"`）。
   */
  private layout: Record<string, unknown> = {
    main: { type: 'split', direction: 'vertical', children: [] },
    left: { type: 'split', direction: 'horizontal', children: [] },
    right: { type: 'split', direction: 'horizontal', children: [] },
    active: null,
  };

  /** 真实宿主也把这个字段当只读状态；测试既可直接赋值，也可调 markLayoutReady。 */
  get layoutReady(): boolean {
    return this._layoutReady;
  }

  set layoutReady(value: boolean) {
    if (value) this.markLayoutReady();
    else this._layoutReady = false;
  }

  /**
   * 与真实 Obsidian 一致：layout 已就绪时立即执行，否则等
   * {@link markLayoutReady} 后按登记顺序执行一次。
   */
  onLayoutReady(callback: () => void): void {
    if (this._layoutReady) {
      callback();
      return;
    }
    this.layoutReadyCallbacks.push(callback);
  }

  /** 测试用：把 layout 标记为就绪并放行登记过的回调。 */
  markLayoutReady(): void {
    if (this._layoutReady) return;
    this._layoutReady = true;
    for (const callback of this.layoutReadyCallbacks.splice(0)) callback();
  }

  /** 与官方宿主一致：布局未就绪时返回 null，就绪后返回布局树。 */
  getLayout(): Record<string, unknown> | null {
    return this._layoutReady ? this.layout : null;
  }

  /**
   * 测试用：设置布局树并触发 `layout-change`。
   *
   * 官方 `workspace.json` 里的 Tend 叶子形如
   * `{ type: 'leaf', state: { type: 'tend-main' } }`。
   */
  setLayout(layout: Record<string, unknown>): void {
    this.layout = layout;
    this.trigger('layout-change');
  }

  getLeavesOfType(type: string): WorkspaceLeaf[] {
    return this.leaves.filter(
      (leaf) => leaf.view?.getViewType?.() === type || leaf.getViewState().type === type,
    );
  }

  iterateAllLeaves(callback: (leaf: WorkspaceLeaf) => void): void {
    for (const leaf of [...this.leaves]) callback(leaf);
  }

  getLeaf(_newLeaf?: boolean): WorkspaceLeaf {
    const leaf = new WorkspaceLeaf();
    this.leaves.push(leaf);
    return leaf;
  }

  async revealLeaf(_leaf: WorkspaceLeaf): Promise<void> {
    /* 预览没有标签页概念，空实现 */
  }

  /**
   * 与真实 Obsidian 语义一致：移除该类型的所有 leaf，并触发对应视图的 `onClose`。
   * 卸载插件时 `main.ts` 会调它；若这里是空实现，预览与测试就无法发现
   * 「卸载后视图仍挂在宿主里」的回归。
   */
  detachLeavesOfType(type: string): void {
    for (let i = this.leaves.length - 1; i >= 0; i--) {
      const leaf = this.leaves[i];
      if (leaf?.view?.getViewType?.() !== type) continue;
      const closed = leaf.view?.onClose?.();
      if (closed && typeof closed.catch === 'function') closed.catch(() => undefined);
      if (leaf.containerEl?.isConnected) leaf.containerEl.remove();
      this.leaves.splice(i, 1);
    }
  }
}

import { buildPreviewFiles, PreviewMetadataCache, PreviewVault } from './previewVault';

export { PreviewMetadataCache, PreviewVault };

/** 模拟 App：vault / metadataCache / fileManager 用预览假数据的真实现。 */
export class App {
  workspace = new Workspace();
  vault: PreviewVault;
  metadataCache: PreviewMetadataCache;
  fileManager: PreviewVault['fileManager'];

  constructor(files = buildPreviewFiles()) {
    this.vault = new PreviewVault(files);
    this.metadataCache = this.vault.metadataCache;
    this.fileManager = this.vault.fileManager;
  }
}

/** 预览里 leaf 持有的最小视图形状；真实 ItemView 结构性满足它。 */
interface ShimView {
  containerEl?: HTMLElement;
  file?: { path: string };
  onOpen?(): void | Promise<void>;
  onClose?(): void | Promise<void>;
  getViewType?(): string;
}

/** 模拟 WorkspaceLeaf。 */
export class WorkspaceLeaf {
  view: ShimView | null = null;
  /** 最近一次 setViewState 收到的类型；恢复中的 leaf 可能已有类型但 view 还没构造完。 */
  private viewStateType: string | null = null;
  /** 最近一次 setEphemeralState 的状态；预览里用它做「定位到行」的可见反馈。 */
  ephemeralState: { line?: number } | null = null;

  /** 真实 Obsidian 的 leaf 也有 containerEl；预览页用它把视图挂到宿主里。 */
  get containerEl(): HTMLElement | undefined {
    return this.view?.containerEl;
  }

  /**
   * 预览里没有 Markdown 编辑器：把状态记下来并用 Notice 显示「已定位」，
   * 插件代码走的是与真实 Obsidian 相同的调用序列（openFile → setEphemeralState）。
   */
  async openFile(file: { path: string }): Promise<void> {
    this.openedPath = file?.path ?? null;
    if (!this.view) this.view = { containerEl: createDiv() };
  }

  openedPath: string | null = null;

  setEphemeralState(state: { line?: number } | null): void {
    this.ephemeralState = state;
    // 预览没有编辑器：用一个可见的小浮条显示「源笔记 + 第 N 行」，
    // 证明点条目真的定位到了源笔记，而不是只弹一句提示。
    if (typeof document === 'undefined') return;
    const line = Number(state?.line);
    const label = `${this.openedPath ?? '（未打开文件）'}${
      Number.isFinite(line) ? ` · 第 ${Math.floor(line) + 1} 行` : ''
    }`;
    let banner = document.getElementById('tend-preview-jump');
    if (!banner) {
      banner = createDiv();
      banner.id = 'tend-preview-jump';
      banner.className = 'tend-preview-jump';
      document.body.appendChild(banner);
    }
    banner.textContent = `已定位源笔记：${label}`;
    banner.classList.add('tend-on');
    window.setTimeout(() => banner?.classList.remove('tend-on'), 2600);
  }

  /**
   * 恢复中的 leaf 在 View 完全构造前就已经带着类型；插件据判断本会话会挂横幅。
   * 真实宿主同样提供这个方法。
   */
  getViewState(): { type: string } {
    return { type: this.view?.getViewType?.() ?? this.viewStateType ?? '' };
  }

  async setViewState(state: { type: string; active?: boolean; deferOpen?: boolean }): Promise<void> {
    this.viewStateType = state.type;
    const factory = viewFactories.get(state.type);
    this.view = factory ? factory(this) : null;
    // 真实 Obsidian 会在 setViewState 后调用 onOpen；预览也照做。
    // 回归测试用 deferOpen 模拟官方宿主：视图已构造、leaf 已有类型，但
    // onOpen / attachShell 被刻意推迟。
    if (!state.deferOpen) await this.view?.onOpen?.();
  }

  /** 测试用：完成被 {@link setViewState} 的 deferOpen 推迟的 onOpen。 */
  async finishOpen(): Promise<void> {
    await this.view?.onOpen?.();
  }
}

const viewFactories = new Map<string, (leaf: WorkspaceLeaf) => ShimView>();

/** 模拟 View / ItemView。 */
export abstract class ItemView {
  app: App;
  leaf: WorkspaceLeaf;
  containerEl: HTMLElement;
  contentEl: HTMLElement;

  constructor(leaf: WorkspaceLeaf) {
    this.leaf = leaf;
    this.app = new App();
    // 用真实 DOM 构造节点，方便预览页和测试直接断言
    this.containerEl = createDetachedElement('div');
    this.containerEl.className = 'tend-preview-leaf';
    this.contentEl = createDetachedElement('div');
    this.containerEl.appendChild(this.contentEl);
  }

  abstract getViewType(): string;
  abstract getDisplayText(): string;

  getIcon(): string {
    return 'sprout';
  }

  async onOpen(): Promise<void> {
    /* 子类覆写 */
  }

  async onClose(): Promise<void> {
    /* 子类覆写 */
  }

  addAction(_icon: string, _title: string, _callback: (evt: MouseEvent) => unknown): HTMLElement {
    const button = createEl('button');
    this.containerEl.appendChild(button);
    return button;
  }
}

/** 模拟 Component：Bases 视图在真实 Obsidian 里继承它。 */
export class Component {
  private loaded = false;

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.onload();
  }

  onload(): void {
    /* 子类覆写 */
  }

  unload(): void {
    if (!this.loaded) return;
    this.loaded = false;
    this.onunload();
  }

  onunload(): void {
    /* 子类覆写 */
  }

  register(cb: () => unknown): void {
    void cb;
  }

  addChild<T>(component: T): T {
    return component;
  }

  removeChild<T>(component: T): T {
    return component;
  }
}

/** 模拟 Plugin。 */
export class Plugin extends Events {
  app = new App();
  manifest = { id: 'tend', name: 'Tend', version: '0.0.0' };
  private data: unknown = null;
  /** 已注册命令；预览 / 测试用于确认命令面板条目。 */
  readonly commands: Array<{ id: string; name: string; callback: () => unknown }> = [];

  constructor(app?: App, manifest?: { id: string; name: string; version: string }) {
    super();
    if (app) this.app = app;
    if (manifest) this.manifest = manifest;
  }

  registerView(type: string, factory: (leaf: WorkspaceLeaf) => ShimView): void {
    viewFactories.set(type, factory);
  }

  addRibbonIcon(_icon: string, _title: string, _callback: (evt: MouseEvent) => unknown): HTMLElement {
    return createDiv();
  }

  addCommand(command: { id: string; name: string; callback: () => unknown }): void {
    this.commands.push(command);
  }

  addSettingTab(_tab: PluginSettingTab): void {
    /* 空实现 */
  }

  async loadData(): Promise<unknown> {
    return this.data;
  }

  async saveData(data: unknown): Promise<void> {
    this.data = data;
  }

  async activateView(): Promise<void> {
    /* 空实现 */
  }

  register(_cleanup: () => unknown): void {
    /* 空实现 */
  }
}

/** 模拟 PluginSettingTab。 */
export class PluginSettingTab {
  app: App;
  plugin: Plugin;
  containerEl: HTMLElement;

  constructor(app: App, plugin: Plugin) {
    this.app = app;
    this.plugin = plugin;
    this.containerEl = createDiv();
  }

  display(): void {
    /* 子类覆写 */
  }

  hide(): void {
    /* 空实现 */
  }
}

/** 模拟 Notice。 */
export class Notice {
  constructor(public message: string, public timeout?: number) {
    if (typeof document === 'undefined') return;
    const el = createDiv();
    el.className = 'tend-preview-notice';
    el.textContent = message;
    document.body.appendChild(el);
    window.setTimeout(() => el.remove(), timeout ?? 2500);
  }

  hide(): void {
    /* 空实现 */
  }
}

/** 预览用 Setting 控件的最小链式形状。 */
interface ShimDropdown {
  addOption(value: string, label: string): ShimDropdown;
  setValue(value: string): ShimDropdown;
  onChange(handler: (value: string) => unknown): ShimDropdown;
}

interface ShimText {
  setValue(value: string): ShimText;
  setPlaceholder(value: string): ShimText;
  onChange(handler: (value: string) => unknown): ShimText;
}

interface ShimToggle {
  setValue(value: boolean): ShimToggle;
  onChange(handler: (value: boolean) => unknown): ShimToggle;
}

interface ShimButton {
  setButtonText(label: string): ShimButton;
  setCta(): ShimButton;
  onClick(handler: () => unknown): ShimButton;
}

/** 模拟 Setting：链式 API，够设置页用。 */
export class Setting {
  settingEl: HTMLElement;
  nameEl: HTMLElement;
  descEl: HTMLElement;
  controlEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.settingEl = createDiv();
    this.settingEl.className = 'setting-item';
    this.nameEl = createDiv();
    this.nameEl.className = 'setting-item-name';
    this.descEl = createDiv();
    this.descEl.className = 'setting-item-description';
    this.controlEl = createDiv();
    this.controlEl.className = 'setting-item-control';
    this.settingEl.append(this.nameEl, this.descEl, this.controlEl);
    containerEl.appendChild(this.settingEl);
  }

  setName(name: string | DocumentFragment): this {
    this.nameEl.textContent = typeof name === 'string' ? name : '';
    return this;
  }

  setDesc(desc: string | DocumentFragment): this {
    this.descEl.textContent = typeof desc === 'string' ? desc : '';
    return this;
  }

  setHeading(): this {
    this.settingEl.classList.add('setting-item-heading');
    return this;
  }

  addDropdown(callback: (dropdown: ShimDropdown) => unknown): this {
    const select = createEl('select');
    const dropdown = {
      addOption(value: string, label: string) {
        const option = createEl('option');
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
        return dropdown;
      },
      setValue(value: string) {
        select.value = value;
        return dropdown;
      },
      onChange(handler: (value: string) => unknown) {
        select.addEventListener('change', () => handler(select.value));
        return dropdown;
      },
    };
    this.controlEl.appendChild(select);
    callback(dropdown);
    return this;
  }

  addText(callback: (text: ShimText) => unknown): this {
    const input = createEl('input');
    const text = {
      setValue(value: string) {
        input.value = value;
        return text;
      },
      setPlaceholder(value: string) {
        input.placeholder = value;
        return text;
      },
      onChange(handler: (value: string) => unknown) {
        input.addEventListener('input', () => handler(input.value));
        return text;
      },
    };
    this.controlEl.appendChild(input);
    callback(text);
    return this;
  }

  addToggle(callback: (toggle: ShimToggle) => unknown): this {
    const input = createEl('input');
    input.type = 'checkbox';
    const toggle = {
      setValue(value: boolean) {
        input.checked = value;
        return toggle;
      },
      onChange(handler: (value: boolean) => unknown) {
        input.addEventListener('change', () => handler(input.checked));
        return toggle;
      },
    };
    this.controlEl.appendChild(input);
    callback(toggle);
    return this;
  }

  addButton(callback: (button: ShimButton) => unknown): this {
    const el = createEl('button');
    const button = {
      setButtonText(label: string) {
        el.textContent = label;
        return button;
      },
      setCta() {
        el.classList.add('mod-cta');
        return button;
      },
      onClick(handler: () => unknown) {
        el.addEventListener('click', handler);
        return button;
      },
    };
    this.controlEl.appendChild(el);
    callback(button);
    return this;
  }
}

/** 模拟 Obsidian Modal，供设置页打赏弹窗在测试里打开。 */
export class Modal {
  app: App;
  containerEl: HTMLElement;
  modalEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  shouldRestoreSelection = false;

  constructor(app: App) {
    this.app = app;
    this.containerEl = createDetachedElement('div');
    this.containerEl.className = 'modal-container';
    this.modalEl = createDetachedElement('div');
    this.modalEl.className = 'modal';
    this.titleEl = createDetachedElement('div');
    this.titleEl.className = 'modal-title';
    this.contentEl = createDetachedElement('div');
    this.contentEl.className = 'modal-content';
    this.modalEl.append(this.titleEl, this.contentEl);
    this.containerEl.appendChild(this.modalEl);
    this.containerEl.addEventListener('click', (event) => {
      if (event.target === this.containerEl) this.close();
    });
  }

  setTitle(title: string): this {
    this.titleEl.textContent = title;
    return this;
  }

  open(): void {
    document.body.appendChild(this.containerEl);
    this.onOpen();
  }

  close(): void {
    this.onClose();
    this.containerEl.remove();
  }

  onOpen(): void {
    /* 子类覆写 */
  }

  onClose(): void {
    /* 子类覆写 */
  }
}
