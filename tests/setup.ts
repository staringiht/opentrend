/**
 * vitest 全局 setup：在 jsdom 用例里补 Obsidian 的 DOM 便捷方法。
 *
 * 插件源码现在按社区规范改用 `createEl` / `createDiv` / `createSpan`，
 * 这些方法由 Obsidian 挂在 `Node.prototype` 上。测试环境没有宿主，
 * 这里加载 `dev/obsidian-shim.ts` 的同一套补丁，顺便补上全局
 * `createEl` / `createDiv` / `createSpan` 与 `activeDocument`。
 *
 * node 环境的用例没有 `HTMLElement`，`installDomExtensions()` 会直接返回，
 * 不会污染存储层测试。
 */
import { installDomExtensions } from '../dev/obsidian-shim';

installDomExtensions();
