/**
 * 存储层生命周期错误。
 *
 * 插件被禁用 / 重载时，`onunload` 之后仍可能有视图的异步回调在跑。
 * 这些回调绝不允许再写用户笔记（PRD §12：禁用插件后库内只多 `Tend/` 目录）。
 * 卸载后的写操作统一抛这个错误，由调用方提示或直接丢弃。
 */
export class StorageDisposedError extends Error {
  constructor(message = 'Tend 存储层已卸载，拒绝写入') {
    super(message);
    this.name = 'StorageDisposedError';
  }
}
