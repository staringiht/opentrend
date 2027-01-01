/**
 * Tend 数据模型（第 1 阶段：仅类型定义，不含任何读写实现）。
 *
 * 设计依据：PRD §5.2 任务行语法、§5.3 字段映射、§6 各视图数据来源，
 * 以及功能清单 F-01–F-127 中出现的实体与状态。
 *
 * 约定：
 * - 日期一律用 `YYYY-MM-DD` 字符串（与 Obsidian / Tasks 行内语法一致）。
 * - 时间点（便签）用 `HH:mm`。
 * - 实体 id 由仓库实现决定；这里只保证是字符串。
 */

/** 四象限。Q1 重要且紧急，Q2 重要不紧急，Q3 不重要但紧急，Q4 都不紧急。 */
export type Quadrant = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export const QUADRANTS: readonly Quadrant[] = ['Q1', 'Q2', 'Q3', 'Q4'] as const;

/** 任务状态：只认未完成 / 已完成两种（PRD ⊂5.2 状态行）。 */
export type TaskStatus = 'open' | 'done';

/** 任务类别：普通任务 / 计划。 */
export type TaskCategory = 'task' | 'plan';

/** 优先级，沿用 Tasks 插件的四档。 */
export type TaskPriority = 'highest' | 'high' | 'medium' | 'low' | 'lowest';

/** 任务可选的四套皮肤色：按皮肤身份存储，显示时跟随当前浅色 / 深色。 */
export type TaskSkinColor = 'official' | 'huaqing' | 'qingshan' | 'daizi';

/** 旧版任务颜色：仍可解析与显示，但不再出现在选择器里。 */
export type LegacyTaskColor = 'blue' | 'red' | 'orange' | 'gray';

/** 任务颜色：皮肤身份、自定义 `#rrggbb`，或旧的蓝 / 红 / 橙 / 灰。 */
export type TaskColor = TaskSkinColor | LegacyTaskColor | `#${string}`;

/** 选择器里可选的颜色（四套皮肤；classic 不参与任务颜色）。 */
export const TASK_COLOR_IDS: readonly TaskSkinColor[] = [
  'official',
  'huaqing',
  'qingshan',
  'daizi',
] as const;

/** 旧版四色，仅用于兼容解析与按原色显示。 */
export const LEGACY_TASK_COLOR_IDS: readonly LegacyTaskColor[] = [
  'blue',
  'red',
  'orange',
  'gray',
] as const;

/** 四套皮肤在浅色 / 深色模式下的强调色。 */
export const TASK_COLOR_ACCENTS: Record<TaskSkinColor, { light: string; dark: string }> = {
  official: { light: '#c2410c', dark: '#e08a62' },
  huaqing: { light: '#1f5a86', dark: '#7eadd0' },
  qingshan: { light: '#14665c', dark: '#6fbfb4' },
  daizi: { light: '#3f84a8', dark: '#3f84a8' },
};

/** 旧版四色固定显示值。 */
export const LEGACY_TASK_COLOR_HEX: Record<LegacyTaskColor, string> = {
  blue: '#3f84a8',
  red: '#e41a1b',
  orange: '#ff7124',
  gray: '#787878',
};

/** 浅色模式下的静态颜色表（含旧四色）；保留导出方便兼容。 */
export const TASK_COLOR_HEX: Record<TaskSkinColor | LegacyTaskColor, string> = {
  official: TASK_COLOR_ACCENTS.official.light,
  huaqing: TASK_COLOR_ACCENTS.huaqing.light,
  qingshan: TASK_COLOR_ACCENTS.qingshan.light,
  daizi: TASK_COLOR_ACCENTS.daizi.light,
  ...LEGACY_TASK_COLOR_HEX,
};

export function isTaskSkinColor(value: unknown): value is TaskSkinColor {
  return (
    value === 'official' || value === 'huaqing' || value === 'qingshan' || value === 'daizi'
  );
}

export function isLegacyTaskColor(value: unknown): value is LegacyTaskColor {
  return value === 'blue' || value === 'red' || value === 'orange' || value === 'gray';
}

export function isHexTaskColor(value: unknown): value is `#${string}` {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** 判断是否是合法任务颜色（皮肤色 / 旧四色 / `#rrggbb` 自定义色）。 */
export function isTaskColor(value: unknown): value is TaskColor {
  return isTaskSkinColor(value) || isLegacyTaskColor(value) || isHexTaskColor(value);
}

/** 规整任务颜色：自定义十六进制统一小写，非法值回 undefined。 */
export function normalizeTaskColor(value: unknown): TaskColor | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (isTaskSkinColor(text) || isLegacyTaskColor(text)) return text;
  if (isHexTaskColor(text)) return text.toLowerCase() as `#${string}`;
  return undefined;
}

/** 任务结果，用于日待办的结果记录（PRD §6.3）。 */
export type TaskResult = 'smooth' | 'done' | 'partial' | 'undecided';

export const TASK_RESULTS: readonly TaskResult[] = [
  'smooth',
  'done',
  'partial',
  'undecided',
] as const;

/** 项目状态：进行中 / 已归档 / 已关闭（PRD §6.9，三态循环）。 */
export type ProjectStatus = 'active' | 'archived' | 'closed';

export const PROJECT_STATUSES: readonly ProjectStatus[] = [
  'active',
  'archived',
  'closed',
] as const;

/** 目标层级：里程碑 / 年 / 季 / 月 / 周（PRD §6.9 FR-P2 五层泳道）。 */
export type GoalLevel = 'milestone' | 'year' | 'quarter' | 'month' | 'week';

export const GOAL_LEVELS: readonly GoalLevel[] = [
  'milestone',
  'year',
  'quarter',
  'month',
  'week',
] as const;

/** 循环规则状态：活跃 / 暂停（功能清单 F-111）。 */
export type RecurrenceStatus = 'active' | 'paused';

/** 循环频率单位。 */
export type RecurrenceFrequency = 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * 任务（对应 Markdown 中的一行 `- [ ] ...`）。
 * 字段刻意保持「稀疏」：除 id/title/status 外都可缺省。
 */
export interface Task {
  id: string;
  /** 所属笔记相对 vault 的路径。 */
  filePath: string;
  /** 原始整行，写回时的基准。 */
  raw: string;
  /** 0-based 行号，仅作写回提示，跨会话不可信。 */
  line: number;
  title: string;
  status: TaskStatus;
  /** 块引用 id（行尾 `^id`），用于稳定锚定。 */
  blockId?: string;
  /** 估时（分钟），来源于 `⏱ 30m`。 */
  estimatedMinutes?: number;
  /** 四象限；缺省表示未分类。 */
  quadrant?: Quadrant;
  /** 截止日 `📅`。 */
  dueDate?: string;
  /** 计划日 `⏳`；日待办优先用它。 */
  scheduledDate?: string;
  /** 开始日 `🛫`（Tasks 原生 start date）。 */
  startDate?: string;
  /** 完成日 `✅`。 */
  completedAt?: string;
  /** 项目标签（slug，不含 `#项目/` 前缀）。 */
  projectId?: string;
  category?: TaskCategory;
  priority?: TaskPriority;
  /** 循环规则的原始自然语言表达式（`🔁 every ...`）。 */
  recurrence?: string;
  /** 任务描述（行内 `📝「…」`；源文件里仍是一行）。 */
  description?: string;
  /** 关联笔记的 wikilink 目标（不含外层 `[[ ]]`）；本版只关联 1 篇。 */
  linkedNote?: string;
  /** 任务颜色；缺省不画任务名前的彩色竖线。 */
  taskColor?: TaskColor;
  /** 任务 icon 的 id；缺省不显示图标。 */
  taskIcon?: string;
  /** 任务类型：用户自定义标签（如「工作」「调研」）；缺省为空，不写 token。 */
  taskType?: string;
  /** 结果记录。 */
  result?: TaskResult;
  /** 除保留标签外的其他标签。 */
  tags: string[];
  createdAt?: string;
  updatedAt?: string;
}

/**
 * 便签（对应 `Tend/便签/*.md` 的 frontmatter）。
 * 时间轴上的一张卡片：某天的某个开始时刻 + 持续分钟数。
 */
export interface Note {
  id: string;
  /** 相对 vault 的路径。 */
  filePath: string;
  /** 正文。 */
  content: string;
  /** 归属日期 `YYYY-MM-DD`。 */
  date: string;
  /** 开始时刻 `HH:mm`。 */
  startTime: string;
  /** 持续分钟数。 */
  durationMinutes: number;
  /** 卡片颜色（十六进制或主题色名）。 */
  color?: string;
  /** 时间轴上的宽度 / 高度（相对单位）。 */
  width?: number;
  height?: number;
  /** 是否收藏。 */
  starred?: boolean;
  /** 关联笔记的 wikilink 目标（预留，不实现 UI）。 */
  linkedNote?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * 便签的轻量摘要：只含 frontmatter 元数据，不含正文。
 *
 * 列表 / 统计 / 首屏只读它，避免为展示计数或日期分组触发全量便签正文读盘；
 * 需要正文时再按 id 批量水合（`hydrateNotes`）。
 */
export interface NoteSummary {
  id: string;
  /** 相对 vault 的路径。 */
  filePath: string;
  /** 归属日期 `YYYY-MM-DD`。 */
  date: string;
  /** 开始时刻 `HH:mm`。 */
  startTime: string;
  /** 持续分钟数。 */
  durationMinutes: number;
  /** 卡片颜色（十六进制或主题色名）。 */
  color?: string;
  /** 时间轴上的宽度 / 高度（相对单位）。 */
  width?: number;
  height?: number;
  /** 是否收藏。 */
  starred?: boolean;
  /** 关联笔记的 wikilink 目标（预留，不实现 UI）。 */
  linkedNote?: string;
}

/** 项目（对应 `Tend/项目/*.md` 的 frontmatter）。 */
export interface Project {
  id: string;
  /** 相对 vault 的路径。 */
  filePath: string;
  /** 完整中文名。 */
  name: string;
  /** 无空格 slug，与任务行 `#项目/<slug>` 一致。 */
  slug: string;
  status: ProjectStatus;
  /** 颜色（十六进制）。 */
  color?: string;
  /** 开始日 `YYYY-MM-DD`。 */
  startDate?: string;
  /** 结束日 `YYYY-MM-DD`。 */
  endDate?: string;
  /** 项目目标（纯文本）。 */
  goal?: string;
  /** 项目说明。 */
  description?: string;
  /** 是否收藏。 */
  starred?: boolean;
  createdAt?: string;
  updatedAt?: string;
  /** 定期回顾间隔数量（正整数，最小 1）；未设置时为 undefined。 */
  reviewEvery?: number;
  /** 定期回顾间隔单位；磁盘上用英文，界面上只出现中文。 */
  reviewUnit?: ProjectReviewUnit;
  /** 下次回顾日 `YYYY-MM-DD`。 */
  nextReview?: string;
}

/** 项目定期回顾的间隔单位。 */
export type ProjectReviewUnit = 'day' | 'week' | 'month';

/**
 * 循环规则（对应 `Tend/循环/*.md` 的 frontmatter）。
 *
 * 与 PRD 的差异：PRD 早期版本把规则放在任务行的 `🔁` 上；第 1 阶段存储方案
 * 拍板为「规则单独一篇 md」，任务行上的 `🔁` 只用于已生成实例的展示。
 */
export interface RecurrenceRule {
  id: string;
  /** 关联任务 id（可为规则笔记路径自身）。 */
  taskId: string;
  /** 规则标题（实例行使用）。 */
  title?: string;
  /** 原始表达式，如 `every week on Tuesday`。 */
  expression: string;
  /** 项目 slug（写入实例行的 `#项目/<slug>`）。 */
  projectId?: string;
  /** 实例任务的象限。 */
  quadrant?: Quadrant;
  /** 实例任务的估时（分钟）。 */
  estimatedMinutes?: number;
  /** 生成实例的目标文件（相对 vault 或 Tend 根目录）。 */
  targetFile?: string;
  /** 上次生成到的日期 `YYYY-MM-DD`（派生，缓存）。 */
  lastGenerated?: string;
  frequency: RecurrenceFrequency;
  /** 间隔，如每 2 周 = 2。 */
  interval: number;
  /** 每周几触发（0=周日 … 6=周六），仅 week 频率使用。 */
  weekdays?: number[];
  /** 每月几号触发，仅 month 频率使用。 */
  monthDay?: number;
  /** 起始日 `YYYY-MM-DD`。 */
  startDate?: string;
  /** 结束日 `YYYY-MM-DD`。 */
  endDate?: string;
  /** 表达式是否带 Tasks 的 `when done`（派生，不单独落盘）。 */
  whenDone?: boolean;
  status: RecurrenceStatus;
  /** 下次触发日 `YYYY-MM-DD`（派生，可缓存）。 */
  nextRun?: string;
  /** 已执行次数（派生）。 */
  completedCount?: number;
  /**
   * 备注（派生，只读）：取规则笔记正文，正文为空或与标题相同时视为没有备注。
   * 不新增 frontmatter 字段，也不改变文件格式。
   */
  note?: string;
}

/** 目标（项目内五层目标树的一个节点）。 */
export interface Goal {
  id: string;
  /** 所属项目 id；可为空表示独立目标。 */
  projectId?: string;
  /** 父目标 id，构成树。 */
  parentId?: string;
  title: string;
  level: GoalLevel;
  /** 完成度 0–100。 */
  progress: number;
  status: 'open' | 'done';
  /** 目标日期 `YYYY-MM-DD`。 */
  targetDate?: string;
  /** 排序权重，越小越靠前。 */
  order?: number;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * 新建实体时的入参。
 *
 * 存储层会自己决定文件路径 / 派生字段（项目 slug、规则 taskId、频率等），
 * 调用方只需要给出内容。因此用 `Partial` + `Pick` 把「由存储层生成」的字段放开，
 * 而不是要求调用方伪造一个 filePath。
 */
export type NewTask = Pick<Task, 'title'> &
  Partial<Omit<Task, 'id' | 'title' | 'raw' | 'filePath' | 'line' | 'tags'>> & {
    id?: string;
    filePath?: string;
    tags?: string[];
  };

export type NewNote = Pick<Note, 'content'> &
  Partial<Omit<Note, 'id' | 'content' | 'filePath'>> & {
    id?: string;
    filePath?: string;
  };

export type NewProject = Pick<Project, 'name'> &
  Partial<Omit<Project, 'id' | 'name' | 'filePath'>> & {
    id?: string;
    filePath?: string;
  };

export type NewRecurrenceRule = Pick<RecurrenceRule, 'expression'> &
  Partial<Omit<RecurrenceRule, 'id' | 'expression' | 'taskId'>> & {
    id?: string;
    taskId?: string;
  };

export type NewGoal = Pick<Goal, 'title'> &
  Partial<Omit<Goal, 'id' | 'title'>> & {
    id?: string;
  };

/** 仓库变更事件类型。 */
export type RepositoryChangeType = 'create' | 'update' | 'delete';

/** 仓库变更事件。 */
export interface RepositoryChange {
  entity: 'task' | 'note' | 'project' | 'recurrence' | 'goal';
  type: RepositoryChangeType;
  id: string;
  /** 变更来源：用户直接编辑需要立即刷新；后台扫描 / 外部事件可节流合并。 */
  source?: 'user' | 'background';
  /** 合并通知时的原始变更明细（可选）。 */
  changes?: RepositoryChange[];
  /** 受影响的实体类型集合（可选，供订阅方短路过滤）。 */
  kinds?: ReadonlyArray<'task' | 'note' | 'project' | 'recurrence' | 'goal'>;
  /** 受影响的文件路径集合（可选，供订阅方短路过滤）。 */
  paths?: readonly string[];
}

/** 实体名 → 实体类型。 */
export interface EntityMap {
  task: Task;
  note: Note;
  project: Project;
  recurrence: RecurrenceRule;
  goal: Goal;
}
