/**
 * 主插件提供给视图与设置页的能力。刻意用窄接口，避免视图反向依赖 main.ts。
 */
import type { ViewId } from './router';
import type { SkinMode, TendSettings, TimerStatus } from './settings';
import type { TendRepository } from './model/repository';

/** 取消订阅函数。 */
export type Unsubscribe = () => void;

export interface TendPluginHost {
  /** 当前设置（只读语义；修改请走 setSkinMode / setLastView）。 */
  readonly settings: TendSettings;
  /**
   * 统一数据入口。第 1 阶段视图仍是空状态，不读数据；
   * 接口先暴露，第 2 阶段起视图只通过它访问存储层。
   */
  readonly repository: TendRepository;
  /** manifest 中的版本号。 */
  getVersion(): string;
  /** 状态栏「存储」文案，例如 `存储：Tend`。 */
  getStorageLabel(): string;
  /** 切换皮肤并持久化。 */
  setSkinMode(mode: SkinMode): Promise<void>;
  /** 记住上次打开的视图并持久化。 */
  setLastView(view: ViewId): Promise<void>;
  /** 修改 Tend 根目录并持久化（会重建任务索引）。 */
  setRootFolder(rootFolder: string): Promise<void>;
  /**
   * 修改每日任务目录并持久化（库内相对路径；空串表示 `{根目录}/任务`）。
   * 只影响之后「安排收件箱」的写落点，不搬动、不合并任何已有文件。
   */
  setDailyTaskFolder?(dailyTaskFolder: string): Promise<void>;
  /** 切换 Tasks 插件语法兼容开关并持久化。 */
  setTasksCompat(enabled: boolean): Promise<void>;
  /** 修改问候语里的可选昵称并持久化（空串表示不显示昵称）。 */
  setNickname(nickname: string): Promise<void>;
  /** 修改首页格言并持久化（空串回落到默认格言）。 */
  setMotto(motto: string): Promise<void>;
  /**
   * 修改人生热力图起点并持久化（`YYYY-MM-DD`；空串表示未设置）。
   * 非法输入按空串落盘，热力图会走「最早完成记录 / 今年」的回落规则。
   * 加法接口：第三方宿主可以不实现，设置页写入由主插件提供。
   */
  setLifetimeStartDate?(date: string): Promise<void>;
  /**
   * 写入番茄钟状态（只落 `data.json`，不碰任何笔记）。
   * 加法接口：测试或第三方宿主可以不实现，视图会用可选链兜底。
   */
  setTimerStatus?(status: TimerStatus): Promise<void>;
  /**
   * 把本次专注的秒数累加到 `timerAccumulatedSeconds`（`data.json`）。
   * 只接受非负有限数；写入前取整。
   */
  addTimerSeconds?(seconds: number): Promise<void>;
  /** 订阅设置变化（设置页改了皮肤 / 根目录，视图内的按钮与状态栏同步）。 */
  subscribe(listener: (settings: TendSettings) => void): Unsubscribe;
  /**
   * 加法接口：打开源笔记并定位到某一行（0-based）。
   * 宿主实现应走 `revealLeaf` + `setEphemeralState({ line })`；
   * 测试 / 第三方宿主可以不实现，视图会退化为「复制路径 + 提示」。
   * 返回是否成功定位。
   */
  revealLine?(filePath: string, line: number): Promise<boolean>;
}
