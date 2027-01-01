/**
 * TendRepository：数据访问的抽象边界。
 *
 * 第 1 阶段只定义接口，不提供任何实现——存储方式（Markdown 扫描 / data.json /
 * 其他）尚未拍板。第 2 阶段起由具体实现类接入，视图只依赖此接口。
 */
import type {
  Goal,
  NewGoal,
  NewNote,
  NewProject,
  NewRecurrenceRule,
  NewTask,
  Note,
  NoteSummary,
  Project,
  Quadrant,
  RecurrenceRule,
  RepositoryChange,
  Task,
  TaskColor,
  TaskPriority,
  TaskResult,
} from './types';

/**
 * 项目字段的「可清空」补丁。
 *
 * `updateProject` 沿用 `Partial<Project>`，`undefined` 表示「不改」；
 * 但排期与目标需要「清空」这一动作，`undefined` 表达不了。
 * 因此补一个加法接口：值为 `null` 时删除该 frontmatter 字段。
 * 不改变既有方法语义，也不改文件格式。
 */
export interface ProjectFieldPatch {
  name?: string;
  status?: Project['status'];
  color?: string;
  startDate?: string | null;
  endDate?: string | null;
  goal?: string | null;
  description?: string | null;
  starred?: boolean;
  reviewEvery?: number | null;
  reviewUnit?: Project['reviewUnit'] | null;
  nextReview?: string | null;
}

/**
 * 目标字段的「可清空」补丁（加法接口）。
 *
 * `updateGoal` 的 `undefined` 表示「不改」，因此清空父目标 / 目标日期需要
 * `null`。不改变既有方法语义，也不改文件格式。
 */
export interface GoalFieldPatch {
  title?: string;
  projectId?: string | null;
  parentId?: string | null;
  level?: Goal['level'];
  progress?: number;
  status?: Goal['status'];
  targetDate?: string | null;
  order?: number;
}


/**
 * 任务更新补丁：日期 / 文本 / 标签等可清空字段允许 `null`（写回时删除 token），
 * `undefined` 仍表示「不改」。
 */
export type TaskUpdatePatch = Partial<
  Omit<
    Task,
    | 'dueDate'
    | 'scheduledDate'
    | 'startDate'
    | 'completedAt'
    | 'createdAt'
    | 'description'
    | 'linkedNote'
    | 'quadrant'
    | 'projectId'
    | 'priority'
    | 'recurrence'
    | 'taskColor'
    | 'taskIcon'
    | 'taskType'
    | 'result'
    | 'blockId'
  >
> & {
  dueDate?: string | null;
  scheduledDate?: string | null;
  startDate?: string | null;
  completedAt?: string | null;
  createdAt?: string | null;
  description?: string | null;
  linkedNote?: string | null;
  quadrant?: Quadrant | null;
  projectId?: string | null;
  priority?: TaskPriority | null;
  recurrence?: string | null;
  taskColor?: TaskColor | null;
  taskIcon?: string | null;
  taskType?: string | null;
  result?: TaskResult | null;
  blockId?: string | null;
};

/** 取消订阅函数。 */
export type Unsubscribe = () => void;

/** 变更监听器。 */
export type ChangeListener = (change: RepositoryChange) => void;

/**
 * 各实体的增删改查。所有方法均为异步，实现方自行决定并发与缓存策略。
 */
export interface TendRepository {
  // ---- Task ----
  listTasks(): Promise<Task[]>;
  /** 同步取内存中的任务快照；尚无快照（温缓存或完整扫描）时返回 null。 */
  peekTasks?(): Task[] | null;
  /** 是否已有可同步展示的任务快照。 */
  hasTaskSnapshot?(): boolean;
  /** 当前同步任务快照版本号（任何任务内容变化时自增）。 */
  readonly snapshotVersion?: number;
  /** 实体集合单调版本号（可选，供视图签名替代深序列化）。 */
  readonly projectsVersion?: number;
  readonly notesVersion?: number;
  readonly goalsVersion?: number;
  readonly rulesVersion?: number;
  /** 仓储是否已经释放（加法接口；视图复用缓存据此判断仓库是否仍活跃）。 */
  isDisposed?(): boolean;
  /** 版本化只读排序任务快照；同版本在多个消费者之间共享。 */
  getTaskSnapshot?(): { version: number; tasks: readonly Task[] } | null;
  getTask(id: string): Promise<Task | null>;
  createTask(input: NewTask): Promise<Task>;
  /**
   * 更新任务。`expectedRaw` 是用户操作时手里的整行原文快照；
   * 外部改动后必须按它判 content-changed，而不是按索引刚刷新的 raw。
   */
  updateTask(id: string, patch: TaskUpdatePatch, expectedRaw?: string): Promise<Task>;
  /** 切换完成状态（加法接口，等价于按当前状态写回 updateTask）。 */
  toggleTask?(id: string, expectedRaw?: string): Promise<Task>;
  /** 显式设置是否完成（加法接口，等价于写回 updateTask 的 status）。 */
  setTaskCompleted?(id: string, completed: boolean, expectedRaw?: string): Promise<Task>;
  /**
   * 批量更新任务（加法接口）。
   *
   * 全部定位成功才写盘；整批共享一条撤销记录。用于「批量结转逾期 / 到期任务」。
   */
  updateTasks?(
    updates: ReadonlyArray<{ id: string; patch: TaskUpdatePatch; expectedRaw?: string }>,
  ): Promise<Task[]>;
  /**
   * 把任务移到另一个文件（加法接口）。
   *
   * 目标文件追加 + 源文件删行，同一次写回、同一条可整批撤销的记录。
   * `patch` 会在移动的同时应用（「补计划日 + 移出收件箱」只落一次盘）。
   * 用于「收件箱补了计划日 / 象限 / 项目后移出」这一显式动作。
   */
  moveTask?(
    id: string,
    targetPath: string,
    options?: { expectedRaw?: string; patch?: Partial<Task> },
  ): Promise<Task>;
  /**
   * 收件箱文件的 vault 相对路径（加法接口）。
   * 打开库汇总需要按路径筛「收件箱未处理」，不引入新的扫描排除设置。
   */
  getInboxPath?(): string;
  /**
   * 当前 Tend 根目录（加法接口）。回顾落点要跟随用户设置，不能写死 `Tend/`。
   */
  getRootFolder?(): string;
  /**
   * 读任意库内 Markdown（加法接口）；文件不存在时返回 null。
   *
   * 回顾笔记是库内可编辑正文，不能复用便签的 `createNote`。
   */
  readVaultFile?(path: string): Promise<string | null>;
  /**
   * 写任意库内 Markdown（加法接口）。调用方负责保留围栏外用户正文。
   * 实现内部走既有 `VaultPort`，会自动确保父目录存在。
   */
  writeVaultFile?(path: string, content: string): Promise<void>;
  /**
   * 等到 metadataCache 初始解析完成（加法接口）。
   *
   * 打开库汇总必须在它之后才出数，避免宿主刚加载时先闪一个 0。
   */
  whenMetadataSettled?(): Promise<void>;
  /**
   * 等到第一轮**完整任务扫描**就绪（加法接口）。
   *
   * 官方宿主上第一次 `resolved` 可能早于每个文件的缓存真值：此时
   * `metadataSettled()` 已是 true，空 `listItems` 却还可能只是「尚未解析」。
   * 该等待在 resolved 后再保证索引按完整文件清单重建完成：目录直列已经看到、
   * 但 TFile 还没进入 vault 的文件要通过适配器直读补进索引；读失败或对有内容
   * 文件返回空串都不算完成，必须等文件事件后重扫。调用方拿到的 `listTasks()`
   * 才是写回前的稳定快照。打开库横幅与自动补生成用它排队；不实现时退回
   * {@link whenMetadataSettled} 的既有语义。
   */
  whenTaskScanSettled?(): Promise<void>;
  deleteTask(id: string): Promise<void>;
  /**
   * 手动重建任务索引（加法接口）：全库重扫，不新建存储层。
   *
   * 待办列表的「扫描」按钮用它反映增量监听没收到、但磁盘已变的笔记；
   * 实现应在成功后广播一次既有 `onChange`，让统计胶囊等订阅者同步。
   */
  rebuild?(): Promise<void>;
  /**
   * 更新扫描包含 / 排除并立即重建索引（加法接口）。
   * 空包含 = 全库；排除始终从结果里去掉。
   */
  setScanRules?(include: readonly string[], exclude: readonly string[]): Promise<void>;

  // ---- Note（便签） ----
  listNotes(): Promise<Note[]>;
  /**
   * 轻量便签摘要：只读 frontmatter 元数据，不读取正文（加法接口）。
   * 统计 / 列表 / 首屏用它减读盘；需要正文时再调用 {@link hydrateNotes}。
   */
  listNoteSummaries?(): Promise<NoteSummary[]>;
  /**
   * 按需批量水合便签正文（加法接口）：按 id 批量读取并复用缓存 / in-flight 去重。
   */
  hydrateNotes?(ids: string[]): Promise<Note[]>;
  /** 同步读取已加载的便签快照；未加载时返回 null。 */
  peekNotes?(): Note[] | null;
  getNote(id: string): Promise<Note | null>;
  createNote(input: NewNote): Promise<Note>;
  updateNote(id: string, patch: Partial<Note>): Promise<Note>;
  deleteNote(id: string): Promise<void>;

  // ---- Project ----
  listProjects(): Promise<Project[]>;
  /** 同步读取已加载的项目快照；未加载时返回 null。 */
  peekProjects?(): Project[] | null;
  getProject(id: string): Promise<Project | null>;
  createProject(input: NewProject): Promise<Project>;
  updateProject(id: string, patch: Partial<Project>): Promise<Project>;
  /**
   * 项目字段补丁（加法接口）：`null` 表示清空该字段，
   * 缺省表示保持不变。用于排期与项目目标的「清空」按钮。
   */
  patchProject?(id: string, patch: ProjectFieldPatch): Promise<Project>;
  deleteProject(id: string): Promise<void>;

  // ---- RecurrenceRule ----
  listRecurrenceRules(): Promise<RecurrenceRule[]>;
  /** 同步读取已加载的循环规则快照；未加载时返回 null。 */
  peekRecurrenceRules?(): RecurrenceRule[] | null;
  getRecurrenceRule(id: string): Promise<RecurrenceRule | null>;
  createRecurrenceRule(input: NewRecurrenceRule): Promise<RecurrenceRule>;
  updateRecurrenceRule(id: string, patch: Partial<RecurrenceRule>): Promise<RecurrenceRule>;
  deleteRecurrenceRule(id: string): Promise<void>;
  /**
   * 跳过下一次：删除这一次的未完成实例（若有）并推进 nextDue，规则保持活跃。
   * `when done` 规则也不把跳过当成完成。
   */
  skipRecurrenceOccurrence?(
    id: string,
    today?: string,
  ): Promise<{
    skippedDate: string;
    nextDate: string | null;
    ended: boolean;
    removed: boolean;
  }>;

  /**
   * 只开关「下次按完成日计算」：在现有表达式上追加或去掉 ` when done`，
   * 不改频率和开始日期。若有未完成实例行，同步其 `🔁`；已完成实例不动。
   */
  setRecurrenceWhenDone?(id: string, whenDone: boolean): Promise<RecurrenceRule>;

  // ---- Goal ----
  listGoals(): Promise<Goal[]>;
  /** 同步读取已加载的目标快照；未加载时返回 null。 */
  peekGoals?(): Goal[] | null;
  getGoal(id: string): Promise<Goal | null>;
  createGoal(input: NewGoal): Promise<Goal>;
  updateGoal(id: string, patch: Partial<Goal>): Promise<Goal>;
  /**
   * 目标字段补丁（加法接口）：`null` 表示删除该 frontmatter 字段，
   * 缺省表示保持不变。用于清空父目标 / 目标日期。
   */
  patchGoal?(id: string, patch: GoalFieldPatch): Promise<Goal>;
  deleteGoal(id: string): Promise<void>;

  /** 订阅任意实体变更，返回取消订阅函数。 */
  onChange(listener: ChangeListener): Unsubscribe;
}
