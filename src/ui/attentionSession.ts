/**
 * 打开库汇总横幅的**会话态**（M6-1）。
 *
 * 横幅自己只记得「这一条 DOM 是否还在」，但关闭 Tend 主视图会销毁壳与横幅；
 * 「本会话是否已自动出示过 / 用户是否点过 ×」必须活得比壳久，否则重新打开
 * 主视图会再次自动弹横幅。状态放在插件宿主（main.ts）里，通过 attachShell
 * 注入横幅，不写进单个壳实例。
 *
 * 纯对象、不碰 DOM，方便独立测试；插件生命周期内只建一个实例。
 */
export interface AttentionSession {
  /** 本次自动出示额度是否已经用掉（真的插进过 DOM 才算）。 */
  readonly autoShown: boolean;
  /** 用户是否在本会话点过横幅上的 ×。 */
  readonly dismissed: boolean;
  /** 自动路径是否还允许出示：本会话没出示过、也没被用户关掉。 */
  shouldAutoShow(): boolean;
  /** 横幅真的显示了：用掉本会话的自动出示额度。 */
  markAutoShown(): void;
  /** 用户点了 ×：本会话不再自动出现。 */
  markDismissed(): void;
  /**
   * 用户点「消息」手动重开：清掉 dismissed，并把自动额度记为已用。
   *
   * 手动路径必须绕过「只自动一次」，但重开后再次挂壳仍不能自动出现；
   * 所以这里只清 dismissed，不重置 autoShown。
   */
  prepareManualReopen(): void;
}

export function createAttentionSession(): AttentionSession {
  let autoShown = false;
  let dismissed = false;

  return {
    get autoShown(): boolean {
      return autoShown;
    },
    get dismissed(): boolean {
      return dismissed;
    },
    shouldAutoShow(): boolean {
      return !autoShown && !dismissed;
    },
    markAutoShown(): void {
      autoShown = true;
    },
    markDismissed(): void {
      dismissed = true;
    },
    prepareManualReopen(): void {
      dismissed = false;
      autoShown = true;
    },
  };
}
