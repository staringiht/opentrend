/**
 * 主插件提供给视图与设置页的能力。刻意用窄接口，避免视图反向依赖 main.ts。
 */
import type { ViewId } from './router';
import type { NewTaskLanding, Palette, SkinMode, TendSettings, TimerStatus } from './settings';
import type { TodoListId } from './model/smartList';
import type { TaskLanding } from './model/landing';
import type { Quadrant } from './model/types';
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
  /**
   * 切换配色皮肤并持久化。
   * 加法接口：第三方宿主可以不实现；主插件设置页写入由自身提供。
   */
  setPalette?(palette: Palette): Promise<void>;
  /** 记住上次打开的视图并持久化。 */
  setLastView(view: ViewId): Promise<void>;
  /** 修改 Tend 根目录并持久化（会重建任务索引）。 */
  setRootFolder(rootFolder: string): Promise<void>;
  /**
   * 修改每日任务目录并持久化（库内相对路径；空串表示 `{根目录}/任务`）。
   * 只影响之后「安排收件箱」的写落点，不搬动、不合并任何已有文件。
   */
  setDailyTaskFolder?(dailyTaskFolder: string): Promise<void>;
  /** 记住待办清单上次停留的固定列表并持久化。 */
  setTodoList?(list: TodoListId): Promise<void>;
  /** 记住某个象限的折叠 / 展开状态并持久化。 */
  setTodoCollapsed?(quadrant: Quadrant, collapsed: boolean): Promise<void>;
  /** 记住某个象限是否隐藏已完成任务并持久化。 */
  setTodoHideCompleted?(quadrant: Quadrant, hidden: boolean): Promise<void>;
  /**
   * 更新扫描包含 / 排除并持久化，随后由实现重建任务索引。
   * 空包含 = 全库；排除始终从结果里去掉。
   */
  setScanRules?(include: string[], exclude: string[]): Promise<void>;
  /** 修改新建任务落点并持久化（默认收件箱）。 */
  setNewTaskLanding?(landing: NewTaskLanding): Promise<void>;
  /**
   * 解析一次「没有显式 filePath」的新建任务落点。
   * 视图据此把当前文件 / 日记 / 收件箱写进 createTask；不实现时保持收件箱默认。
   */
  resolveTaskLanding?(date: string): TaskLanding;
  /** 打开现有「安排收件箱」面板（收件箱智能列表顶部的入口）。 */
  openInboxPlanner?(): void | Promise<void>;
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
   * 将当前 `settings` 持久化到 `data.json`。
   *
   * 壳体在把 `lastSeenReleaseNotesVersion` 写成当前版本后调用，确保同一版本
   * 不会再次自动弹窗；第三方 / 测试宿主可以不实现。
   */
  saveSettings?(): Promise<void>;
  /**
   * 加法接口：打开源笔记并定位到某一行（0-based）。
   * 宿主实现应走 `revealLeaf` + `setEphemeralState({ line })`；
   * 测试 / 第三方宿主可以不实现，视图会退化为「复制路径 + 提示」。
   * 返回是否成功定位。
   */
  revealLine?: (filePath: string, line: number) => Promise<boolean>;
  /**
   * 加法接口：打开一篇库内笔记（不强制跳行）。
   * 宿主实现应走 `openFile` + `revealLeaf`；测试 / 第三方宿主可以不实现。
   * 返回是否成功打开。缺少时视图可退回 `revealLine(path, 0)` 或提示路径。
   */
  openFile?: (filePath: string) => Promise<boolean>;
  /**
   * 加法接口：把任务行里的 wikilink 目标解析成库内路径。
   * 宿主实现应走 `metadataCache.getFirstLinkpathDest(linkpath, sourcePath)`；
   * 解析不到时返回 null（视图据此提示，不得删任务字段）。
   */
  resolveLink?(linkpath: string, sourcePath: string): string | null;
  /**
   * 加法接口：列出库内 Markdown 路径（任务编辑器的笔记选择器用）。
   * 主插件实现走 `vault.getMarkdownFiles()`。
   */
  listMarkdownFiles?(): string[];
}
