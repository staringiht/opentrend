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
  Project,
  RecurrenceRule,
  RepositoryChange,
  Task,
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
  getTask(id: string): Promise<Task | null>;
  createTask(input: NewTask): Promise<Task>;
  /**
   * 更新任务。`expectedRaw` 是用户操作时手里的整行原文快照；
   * 外部改动后必须按它判 content-changed，而不是按索引刚刷新的 raw。
   */
  updateTask(id: string, patch: Partial<Task>, expectedRaw?: string): Promise<Task>;
  /**
   * 批量更新任务（加法接口）。
   *
   * 全部定位成功才写盘；整批共享一条撤销记录。用于「批量结转逾期 / 到期任务」。
   */
  updateTasks?(
    updates: ReadonlyArray<{ id: string; patch: Partial<Task>; expectedRaw?: string }>,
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

  // ---- Note（便签） ----
  listNotes(): Promise<Note[]>;
  getNote(id: string): Promise<Note | null>;
  createNote(input: NewNote): Promise<Note>;
  updateNote(id: string, patch: Partial<Note>): Promise<Note>;
  deleteNote(id: string): Promise<void>;

  // ---- Project ----
  listProjects(): Promise<Project[]>;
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
  getRecurrenceRule(id: string): Promise<RecurrenceRule | null>;
  createRecurrenceRule(input: NewRecurrenceRule): Promise<RecurrenceRule>;
  updateRecurrenceRule(id: string, patch: Partial<RecurrenceRule>): Promise<RecurrenceRule>;
  deleteRecurrenceRule(id: string): Promise<void>;

  // ---- Goal ----
  listGoals(): Promise<Goal[]>;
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
