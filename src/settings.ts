/**
 * 设置模型：只存界面偏好与计时状态，不存任何任务 / 实体数据。
 *
 * - `rootFolder`：Tend 根目录（默认 `Tend`），项目/目标/便签/循环都在它下面；
 * - `dailyTaskFolder`：没有项目的收件箱条目移出后写入的每日任务目录（库内相对路径）；
 *   默认空串表示跟随当前根目录下的 `任务`；
 * - `tasksCompat`：是否兼容 Tasks 插件 emoji 语法（默认开；关掉时仍解析，
 *   只是新建任务不再写 emoji，留给后续阶段使用）；
 * - `timerStatus` / `timerAccumulatedSeconds`：番茄钟状态，按 PRD §5.3 落 data.json；
 * - `lifetimeStartDate`：人生热力图的起点（PRD §6.8 `lifetime_start_date`）。
 *   默认空串：不写死任何人的生日，未填时热力图按库里最早的 `✅` 现算。
 *
 * 任务正文、项目 frontmatter、便签内容一律在 vault 的 Markdown 里，绝不进 data.json。
 */
import { DEFAULT_VIEW, isViewId, type ViewId } from './router';
import { t } from './i18n';
import { normalizeTodoListId, type TodoListId } from './model/smartList';
import { parseDate } from './storage/date';
import { QUADRANTS, type Quadrant } from './model/types';

/** 皮肤模式：跟随 Obsidian / 强制浅色 / 强制深色。 */
export type SkinMode = 'follow' | 'light' | 'dark';

export const SKIN_MODES: readonly SkinMode[] = ['follow', 'light', 'dark'] as const;

export const DEFAULT_SKIN_MODE: SkinMode = 'follow';

/** 配色皮肤：暖纸 / 花青 / 青杉 / 黛紫 / 经典 / 原生。 */
export type Palette = 'official' | 'huaqing' | 'qingshan' | 'daizi' | 'classic' | 'native';

export const PALETTES: readonly Palette[] = [
  'official',
  'huaqing',
  'qingshan',
  'daizi',
  'classic',
  'native',
] as const;

export const DEFAULT_PALETTE: Palette = 'official';

/** 计时器状态。 */
export type TimerStatus = 'idle' | 'running' | 'paused';

export const TIMER_STATUSES: readonly TimerStatus[] = ['idle', 'running', 'paused'] as const;

/** 新建任务的默认落点。 */
export type NewTaskLanding = 'inbox' | 'daily' | 'current';

export const NEW_TASK_LANDINGS: readonly NewTaskLanding[] = [
  'inbox',
  'daily',
  'current',
] as const;

export const DEFAULT_NEW_TASK_LANDING: NewTaskLanding = 'inbox';

/** 默认 Tend 根目录。 */
export const DEFAULT_ROOT_FOLDER = 'Tend';

/** 默认格言：中性、不绑定任何具体的人或事。 */
export const DEFAULT_MOTTO = t('settings.motto.default');

/** 问候卡里可选昵称的最大长度。 */
export const MAX_NICKNAME_LENGTH = 20;

/** 四象限按象限保存的布尔状态。 */
export type QuadrantFlags = Record<Quadrant, boolean>;

/** 每个象限一个新的默认状态（全部 false）。 */
export function defaultQuadrantFlags(): QuadrantFlags {
  return { Q1: false, Q2: false, Q3: false, Q4: false };
}

/** 规整按象限保存的布尔映射：只接受对象里的布尔值，缺省 / 非法值回落 false。 */
export function normalizeQuadrantFlags(value: unknown): QuadrantFlags {
  const result = defaultQuadrantFlags();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const input = value as Record<string, unknown>;
  for (const quadrant of QUADRANTS) {
    if (typeof input[quadrant] === 'boolean') result[quadrant] = input[quadrant];
  }
  return result;
}

/** 落盘的设置结构。 */
export interface TendSettings {
  skinMode: SkinMode;
  /** 配色皮肤；默认暖纸，非法值回落到暖纸。 */
  palette: Palette;
  lastView: ViewId;
  /** 待办清单上次停留的固定列表；非法值回落到四象限。 */
  todoList: TodoListId;
  /** 四象限折叠状态（最小化 / 最大化），按象限独立保存；默认全部展开。 */
  todoCollapsed: QuadrantFlags;
  /** 四象限隐藏已完成任务状态，按象限独立保存；默认全部显示。 */
  todoHideCompleted: QuadrantFlags;
  /** Tend 根目录，相对 vault。 */
  rootFolder: string;
  /**
   * 每日任务目录，库内相对路径；默认空串表示 `{当前根目录}/任务`。
   *
   * 只影响「安排收件箱」保存并移出、且没有项目时的落点；不搬动已有文件。
   */
  dailyTaskFolder: string;
  /** 扫描包含的库内相对路径；空数组表示全库。 */
  scanInclude: string[];
  /** 扫描排除的库内相对路径；始终从结果里去掉。 */
  scanExclude: string[];
  /** 新建任务落点；默认收件箱。 */
  newTaskLanding: NewTaskLanding;
  /** 是否兼容 Tasks 插件 emoji 语法。 */
  tasksCompat: boolean;
  timerStatus: TimerStatus;
  timerAccumulatedSeconds: number;
  /**
   * 问候语里的可选昵称；默认空串，此时只显示「晚上好」。
   * 绝不从系统或 vault 里猜用户名。
   */
  nickname: string;
  /** 首页问候卡底部的格言，可在设置里修改。 */
  motto: string;
  /**
   * 人生热力图起点 `YYYY-MM-DD`；默认空串。
   *
   * 空串 / 非法值都不参与计算，热力图回落到「最早一条 ✅ 所在年」或今年。
   * 这是 UI 偏好，落 data.json，不改变任何任务 / 项目文件格式。
   */
  lifetimeStartDate: string;
  /**
   * 最近一次已经看过「更新内容说明」弹框的插件版本号；默认空串。
   *
   * 每次打开工作台壳时与当前 `getVersion()` 比较：不同就立即写入并保存，
   * 再自动弹出一次更新说明。空串 / 非字符串统一回落空串。
   */
  lastSeenReleaseNotesVersion: string;
}

/** 默认设置。 */
export function createDefaultSettings(): TendSettings {
  return {
    skinMode: DEFAULT_SKIN_MODE,
    palette: DEFAULT_PALETTE,
    lastView: DEFAULT_VIEW,
    todoList: 'quadrants',
    todoCollapsed: defaultQuadrantFlags(),
    todoHideCompleted: defaultQuadrantFlags(),
    rootFolder: DEFAULT_ROOT_FOLDER,
    dailyTaskFolder: '',
    scanInclude: [],
    scanExclude: [],
    newTaskLanding: DEFAULT_NEW_TASK_LANDING,
    tasksCompat: true,
    timerStatus: 'idle',
    timerAccumulatedSeconds: 0,
    nickname: '',
    motto: DEFAULT_MOTTO,
    lifetimeStartDate: '',
    lastSeenReleaseNotesVersion: '',
  };
}

/** 规整可选昵称：去首尾空白、压缩内部空白、截断到上限；非字符串回落空串。 */
export function normalizeNickname(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_NICKNAME_LENGTH);
}

/** 规整格言：去首尾空白、压缩空白；空串回落到默认格言。 */
export function normalizeMotto(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_MOTTO;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned || DEFAULT_MOTTO;
}

/**
 * 规整人生热力图起点：合法 `YYYY-MM-DD` 原样保留，其余（含非字符串、空串）回落空串。
 *
 * 空串是合法的「未设置」，不是错误；未来日期留给热力图按「晚于今天」回落处理。
 */
export function normalizeLifetimeStartDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  return parseDate(cleaned) ? cleaned : '';
}

/** 规整「已看过更新说明的版本」：只接受字符串，非字符串回落空串。 */
export function normalizeLastSeenReleaseNotesVersion(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

/** 判断任意值是否是合法皮肤模式。 */
export function isSkinMode(value: unknown): value is SkinMode {
  return value === 'follow' || value === 'light' || value === 'dark';
}

/** 判断任意值是否是合法配色 slug。 */
export function isPalette(value: unknown): value is Palette {
  return (
    value === 'official' ||
    value === 'huaqing' ||
    value === 'qingshan' ||
    value === 'daizi' ||
    value === 'classic' ||
    value === 'native'
  );
}

/** 规整配色 slug：缺失 / 非法值一律回落到暖纸。 */
export function normalizePalette(value: unknown): Palette {
  return isPalette(value) ? value : DEFAULT_PALETTE;
}

/** 判断任意值是否是合法计时器状态。 */
export function isTimerStatus(value: unknown): value is TimerStatus {
  return value === 'idle' || value === 'running' || value === 'paused';
}

/**
 * 规整 Tend 根目录：去首尾空白与斜杠；非法输入回落到默认值。
 * 不允许 `..`（防止写到 vault 外），也不允许空串。
 */
export function normalizeRootFolder(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_ROOT_FOLDER;
  const cleaned = value
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!cleaned) return DEFAULT_ROOT_FOLDER;
  if (cleaned.split('/').some((segment) => segment === '..' || segment === '.')) {
    return DEFAULT_ROOT_FOLDER;
  }
  return cleaned;
}

/**
 * 规整每日任务目录：只接受库内相对路径。
 *
 * 空串 / 纯空白表示「跟随根目录」（合法默认）；绝对路径、盘符路径、
 * 含 `.` / `..` 片段或其它指向库外的输入一律回落空串，不把它带进写路径。
 */
export function normalizeDailyTaskFolder(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return '';
  // 绝对路径（Unix 前导斜杠 / Windows 盘符）不是库内相对路径。
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return '';
  const cleaned = raw.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (cleaned.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    return '';
  }
  return cleaned;
}

/** 判断任意值是否是合法的新建任务落点。 */
export function isNewTaskLanding(value: unknown): value is NewTaskLanding {
  return value === 'inbox' || value === 'daily' || value === 'current';
}

/** 规整新建任务落点：缺失 / 非法回落到收件箱。 */
export function normalizeNewTaskLanding(value: unknown): NewTaskLanding {
  return isNewTaskLanding(value) ? value : DEFAULT_NEW_TASK_LANDING;
}

/**
 * 规整单条扫描路径：只接受库内相对路径，空串 / 绝对路径 / 含 `..` 的输入返回空串。
 *
 * 是否存在、是文件夹还是 `.md` 文件由设置页结合 vault 校验；这里只做语法层规整。
 */
export function normalizeScanPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return '';
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return '';
  const cleaned = raw.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (cleaned.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    return '';
  }
  return cleaned;
}

/** 规整路径列表：逐条规整、去重并保持输入顺序。 */
export function normalizeScanPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const path = normalizeScanPath(item);
    if (path && !result.includes(path)) result.push(path);
  }
  return result;
}

/**
 * 把 loadData() 拿到的任意值合并成完整设置：
 * - 缺失字段用默认值
 * - 非法字段回落到默认值
 * - 忽略未知字段
 */
export function mergeSettings(raw: unknown): TendSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return defaults;

  const input = raw as Record<string, unknown>;
  const accumulated =
    typeof input.timerAccumulatedSeconds === 'number' &&
    Number.isFinite(input.timerAccumulatedSeconds) &&
    input.timerAccumulatedSeconds >= 0
      ? Math.floor(input.timerAccumulatedSeconds)
      : defaults.timerAccumulatedSeconds;

  return {
    skinMode: isSkinMode(input.skinMode) ? input.skinMode : defaults.skinMode,
    palette: normalizePalette(input.palette),
    lastView: isViewId(input.lastView) ? input.lastView : defaults.lastView,
    todoList: normalizeTodoListId(input.todoList),
    todoCollapsed: normalizeQuadrantFlags(input.todoCollapsed),
    todoHideCompleted: normalizeQuadrantFlags(input.todoHideCompleted),
    rootFolder: normalizeRootFolder(input.rootFolder),
    dailyTaskFolder: normalizeDailyTaskFolder(input.dailyTaskFolder),
    scanInclude: normalizeScanPaths(input.scanInclude),
    scanExclude: normalizeScanPaths(input.scanExclude),
    newTaskLanding: normalizeNewTaskLanding(input.newTaskLanding),
    tasksCompat: typeof input.tasksCompat === 'boolean' ? input.tasksCompat : defaults.tasksCompat,
    timerStatus: isTimerStatus(input.timerStatus) ? input.timerStatus : defaults.timerStatus,
    timerAccumulatedSeconds: accumulated,
    nickname: normalizeNickname(input.nickname),
    motto: normalizeMotto(input.motto),
    lifetimeStartDate: normalizeLifetimeStartDate(input.lifetimeStartDate),
    lastSeenReleaseNotesVersion: normalizeLastSeenReleaseNotesVersion(
      input.lastSeenReleaseNotesVersion,
    ),
  };
}

/** 只挑要落盘的字段（防御性：绝不把运行时对象写进 data.json）。 */
export function serializeSettings(settings: TendSettings): TendSettings {
  return {
    skinMode: settings.skinMode,
    palette: normalizePalette(settings.palette),
    lastView: settings.lastView,
    todoList: normalizeTodoListId(settings.todoList),
    todoCollapsed: normalizeQuadrantFlags(settings.todoCollapsed),
    todoHideCompleted: normalizeQuadrantFlags(settings.todoHideCompleted),
    rootFolder: normalizeRootFolder(settings.rootFolder),
    dailyTaskFolder: normalizeDailyTaskFolder(settings.dailyTaskFolder),
    scanInclude: normalizeScanPaths(settings.scanInclude),
    scanExclude: normalizeScanPaths(settings.scanExclude),
    newTaskLanding: normalizeNewTaskLanding(settings.newTaskLanding),
    tasksCompat: settings.tasksCompat,
    timerStatus: settings.timerStatus,
    timerAccumulatedSeconds: Math.max(0, Math.floor(settings.timerAccumulatedSeconds)),
    nickname: normalizeNickname(settings.nickname),
    motto: normalizeMotto(settings.motto),
    lifetimeStartDate: normalizeLifetimeStartDate(settings.lifetimeStartDate),
    lastSeenReleaseNotesVersion: normalizeLastSeenReleaseNotesVersion(
      settings.lastSeenReleaseNotesVersion,
    ),
  };
}

/** 皮肤模式标签（跟随界面语言）。 */
export function skinModeLabel(mode: SkinMode): string {
  switch (mode) {
    case 'follow':
      return t('skin.follow');
    case 'light':
      return t('skin.light');
    case 'dark':
      return t('skin.dark');
  }
}

/** 配色皮肤标签（跟随界面语言）。 */
export function paletteLabel(palette: Palette): string {
  switch (palette) {
    case 'official':
      return t('palette.official');
    case 'huaqing':
      return t('palette.huaqing');
    case 'qingshan':
      return t('palette.qingshan');
    case 'daizi':
      return t('palette.daizi');
    case 'classic':
      return t('palette.classic');
    case 'native':
      return t('palette.native');
  }
}
