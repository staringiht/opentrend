/**
 * 导出与导入（0.7.5）：纯逻辑模块。
 *
 * 这里只放可单测的序列化、校验、路径安全检查、冲突规划、文件执行与设置合并；
 * 不依赖 DOM / Obsidian / Node 运行时（桌面与移动端共用同一套逻辑）。
 */
import {
  isSkinMode,
  normalizeDailyTaskFolder,
  normalizeLifetimeStartDate,
  normalizeMotto,
  normalizeNewTaskLanding,
  normalizeNickname,
  normalizePalette,
  normalizeQuadrantFlags,
  normalizeRootFolder,
  normalizeScanPaths,
  serializeSettings,
  type TendSettings,
} from '../settings';
import { isViewId } from '../router';
import { isTodoListId } from './smartList';
import { isPathInScanScope, scanRuleMatches } from '../storage/scanScope';
import { scanTaskLines } from '../storage/scan';

export const BACKUP_FORMAT = 'tend-backup' as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

export const BACKUP_CATEGORIES = ['tasks', 'projects', 'goals', 'notes'] as const;
export type BackupCategory = (typeof BACKUP_CATEGORIES)[number];

export function isBackupCategory(value: unknown): value is BackupCategory {
  return value === 'tasks' || value === 'projects' || value === 'goals' || value === 'notes';
}

/** 导出时不能带走的运行时字段。 */
export const TRANSIENT_SETTINGS_KEYS = [
  'timerStatus',
  'timerAccumulatedSeconds',
  'lastSeenReleaseNotesVersion',
] as const;

/** 可以随备份保存 / 恢复的持久设置键。 */
export const BACKUP_SETTING_KEYS = [
  'skinMode',
  'palette',
  'lastView',
  'todoList',
  'todoCollapsed',
  'todoHideCompleted',
  'rootFolder',
  'dailyTaskFolder',
  'scanInclude',
  'scanExclude',
  'newTaskLanding',
  'tasksCompat',
  'nickname',
  'motto',
  'lifetimeStartDate',
] as const;

export type BackupSettingKey = (typeof BACKUP_SETTING_KEYS)[number];

export interface BackupFileEntry {
  path: string;
  category: BackupCategory;
  content: string;
}

export interface BackupData {
  files: BackupFileEntry[];
}

export interface BackupContents {
  hasSettings: boolean;
  hasData: boolean;
}

export interface TendBackup {
  format: typeof BACKUP_FORMAT;
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  appVersion: string;
  exportedAt: string;
  contents: BackupContents;
  settings?: Record<string, unknown>;
  data?: BackupData;
}

export type BackupParseError =
  | 'invalid-json'
  | 'not-object'
  | 'invalid-format'
  | 'invalid-schema'
  | 'unsupported-schema'
  | 'invalid-version'
  | 'invalid-exported-at'
  | 'invalid-contents'
  | 'inconsistent-contents'
  | 'invalid-settings'
  | 'invalid-data'
  | 'invalid-file'
  | 'empty';

export type BackupParseResult =
  | { ok: true; backup: TendBackup }
  | { ok: false; error: BackupParseError; detail?: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** 只导出持久设置；瞬时运行态字段一律剥离。 */
export function exportSettingsForBackup(settings: TendSettings): Record<string, unknown> {
  const serialized = serializeSettings(settings);
  const result: Record<string, unknown> = {};
  for (const key of BACKUP_SETTING_KEYS) {
    result[key] = serialized[key];
  }
  return result;
}

export interface BuildBackupOptions {
  appVersion: string;
  exportedAt?: string;
  settings?: TendSettings | null;
  files?: readonly BackupFileEntry[] | null;
}

/** 构造标准 .tend.json 备份对象。 */
export function buildBackup(options: BuildBackupOptions): TendBackup {
  const hasSettings = options.settings !== undefined && options.settings !== null;
  const hasData = options.files !== undefined && options.files !== null;
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const backup: TendBackup = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: options.appVersion,
    exportedAt,
    contents: { hasSettings, hasData },
  };
  if (hasSettings && options.settings) {
    backup.settings = exportSettingsForBackup(options.settings);
  }
  if (hasData && options.files) {
    backup.data = {
      files: options.files.map((file) => ({
        path: file.path,
        category: file.category,
        content: file.content,
      })),
    };
  }
  return backup;
}

export function serializeBackup(backup: TendBackup, pretty = true): string {
  return JSON.stringify(backup, null, pretty ? 2 : 0);
}

/**
 * 严格解析并校验备份文本。只做结构校验；路径安全在预览 / 执行阶段单独处理。
 */
export function parseBackupText(rawText: string): BackupParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'not-object' };
  }
  if (parsed.format !== BACKUP_FORMAT) {
    return { ok: false, error: 'invalid-format' };
  }
  if (typeof parsed.schemaVersion !== 'number' || !Number.isFinite(parsed.schemaVersion)) {
    return { ok: false, error: 'invalid-schema' };
  }
  if (parsed.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: 'unsupported-schema',
      detail: String(parsed.schemaVersion),
    };
  }
  if (typeof parsed.appVersion !== 'string' || !parsed.appVersion.trim()) {
    return { ok: false, error: 'invalid-version' };
  }
  if (
    typeof parsed.exportedAt !== 'string' ||
    !parsed.exportedAt.trim() ||
    Number.isNaN(Date.parse(parsed.exportedAt))
  ) {
    return { ok: false, error: 'invalid-exported-at' };
  }
  const contentsRaw = parsed.contents;
  if (
    !isPlainObject(contentsRaw) ||
    typeof contentsRaw.hasSettings !== 'boolean' ||
    typeof contentsRaw.hasData !== 'boolean'
  ) {
    return { ok: false, error: 'invalid-contents' };
  }
  const hasSettings = contentsRaw.hasSettings;
  const hasData = contentsRaw.hasData;
  if (!hasSettings && !hasData) {
    return { ok: false, error: 'empty' };
  }

  const hasSettingsField = hasOwn(parsed, 'settings');
  const hasDataField = hasOwn(parsed, 'data');
  if (hasSettings !== hasSettingsField || hasData !== hasDataField) {
    return { ok: false, error: 'inconsistent-contents' };
  }

  let settings: Record<string, unknown> | undefined;
  if (hasSettings) {
    if (!isPlainObject(parsed.settings)) {
      return { ok: false, error: 'invalid-settings' };
    }
    settings = { ...parsed.settings };
  }

  let data: BackupData | undefined;
  if (hasData) {
    if (!isPlainObject(parsed.data) || !Array.isArray(parsed.data.files)) {
      return { ok: false, error: 'invalid-data' };
    }
    const files: BackupFileEntry[] = [];
    for (let index = 0; index < parsed.data.files.length; index += 1) {
      const item: unknown = parsed.data.files[index];
      if (!isPlainObject(item)) {
        return { ok: false, error: 'invalid-file', detail: String(index) };
      }
      if (typeof item.path !== 'string' || !item.path.trim()) {
        return { ok: false, error: 'invalid-file', detail: String(index) };
      }
      if (typeof item.content !== 'string') {
        return { ok: false, error: 'invalid-file', detail: String(index) };
      }
      if (!isBackupCategory(item.category)) {
        return { ok: false, error: 'invalid-file', detail: String(index) };
      }
      files.push({
        path: item.path,
        category: item.category,
        content: item.content,
      });
    }
    data = { files };
  }

  const backup: TendBackup = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: parsed.appVersion,
    exportedAt: parsed.exportedAt,
    contents: { hasSettings, hasData },
  };
  if (settings) backup.settings = settings;
  if (data) backup.data = data;
  return { ok: true, backup };
}

export type BackupPathError =
  | 'not-string'
  | 'empty'
  | 'null-byte'
  | 'control-char'
  | 'backslash'
  | 'absolute'
  | 'drive-prefix'
  | 'empty-segment'
  | 'dot-segment'
  | 'invalid-char'
  | 'trailing-dot-or-space'
  | 'not-markdown';

export interface BackupPathValidation {
  valid: boolean;
  reason?: BackupPathError;
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 严格校验备份里的库内相对 Markdown 路径。 */
export function validateBackupPath(path: string): BackupPathValidation {
  if (typeof path !== 'string') return { valid: false, reason: 'not-string' };
  if (!path) return { valid: false, reason: 'empty' };
  if (path.includes('\0')) return { valid: false, reason: 'null-byte' };
  if (hasControlChar(path)) return { valid: false, reason: 'control-char' };
  if (path.includes('\\')) return { valid: false, reason: 'backslash' };
  if (path.startsWith('/')) return { valid: false, reason: 'absolute' };
  if (/^[a-zA-Z]:/.test(path)) return { valid: false, reason: 'drive-prefix' };
  if (path.endsWith('/')) return { valid: false, reason: 'empty-segment' };

  const segments = path.split('/');
  for (const segment of segments) {
    if (!segment) return { valid: false, reason: 'empty-segment' };
    if (segment === '.' || segment === '..') return { valid: false, reason: 'dot-segment' };
    if (/[<>:"|?*]/.test(segment)) return { valid: false, reason: 'invalid-char' };
    if (/[. ]$/.test(segment)) return { valid: false, reason: 'trailing-dot-or-space' };
  }
  if (!/\.md$/i.test(path)) return { valid: false, reason: 'not-markdown' };
  return { valid: true };
}

export function isValidBackupPath(path: string): boolean {
  return validateBackupPath(path).valid;
}

export type ConflictPolicy = 'skip' | 'rename' | 'overwrite';
export type PlannedImportAction = 'add' | 'skip' | 'rename' | 'overwrite' | 'invalid';

export interface ImportPlanEntry extends BackupFileEntry {
  action: PlannedImportAction;
  targetPath: string;
  reason?: BackupPathError;
}

export interface ImportPlan {
  policy: ConflictPolicy;
  stamp: string;
  total: number;
  added: number;
  conflicts: number;
  invalid: number;
  invalidPaths: string[];
  entries: ImportPlanEntry[];
}

export interface ImportPlanOptions {
  existingPaths?: ReadonlySet<string>;
  exists?: (path: string) => boolean;
  policy?: ConflictPolicy;
  now?: Date;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地日期 YYYYMMDD（用于重命名后缀）。 */
export function formatLocalDateStamp(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** 本地时间 YYYY-MM-DD HH:mm（预览展示）。非法日期返回空串。 */
export function formatLocalDateTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/** 本地时间文件名片段 YYYY-MM-DD-HHmm。 */
export function formatLocalFileTimestamp(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}`
  );
}

export function buildBackupFileName(date: Date): string {
  return `tend-backup-${formatLocalFileTimestamp(date)}.tend.json`;
}

function renameTargetFor(path: string, stamp: string, exists: (path: string) => boolean): string {
  const slash = path.lastIndexOf('/');
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const stem = name.replace(/\.md$/i, '');
  let candidate = `${dir}${stem}-imported-${stamp}.md`;
  let index = 2;
  while (exists(candidate)) {
    candidate = `${dir}${stem}-imported-${stamp}-${index}.md`;
    index += 1;
  }
  return candidate;
}

/** 根据当前库状态与冲突策略规划导入动作。 */
export function planBackupImport(
  files: readonly BackupFileEntry[],
  options: ImportPlanOptions = {},
): ImportPlan {
  const policy = options.policy ?? 'skip';
  const now = options.now ?? new Date();
  const stamp = formatLocalDateStamp(now);
  const existingPaths = options.existingPaths ?? new Set<string>();
  const exists = options.exists ?? ((path: string) => existingPaths.has(path));
  const reserved = new Set<string>(existingPaths);
  const entries: ImportPlanEntry[] = [];
  const invalidPaths: string[] = [];
  let added = 0;
  let conflicts = 0;
  let invalid = 0;

  for (const file of files) {
    const validation = validateBackupPath(file.path);
    if (!validation.valid) {
      invalid += 1;
      invalidPaths.push(file.path);
      entries.push({
        ...file,
        action: 'invalid',
        targetPath: file.path,
        reason: validation.reason,
      });
      continue;
    }

    if (exists(file.path) || reserved.has(file.path)) {
      conflicts += 1;
      if (policy === 'skip') {
        entries.push({ ...file, action: 'skip', targetPath: file.path });
      } else if (policy === 'rename') {
        const target = renameTargetFor(
          file.path,
          stamp,
          (candidate) => reserved.has(candidate) || exists(candidate),
        );
        reserved.add(target);
        entries.push({ ...file, action: 'rename', targetPath: target });
      } else {
        reserved.add(file.path);
        entries.push({ ...file, action: 'overwrite', targetPath: file.path });
      }
    } else {
      added += 1;
      reserved.add(file.path);
      entries.push({ ...file, action: 'add', targetPath: file.path });
    }
  }

  return { policy, stamp, total: files.length, added, conflicts, invalid, invalidPaths, entries };
}

export interface BackupImportIo {
  exists(path: string): boolean;
  ensureFolder(folder: string): Promise<void>;
  create(path: string, content: string): Promise<void>;
  modify(path: string, content: string): Promise<void>;
}

export interface BackupImportExecution {
  added: number;
  skipped: number;
  renamed: number;
  overwritten: number;
  failed: number;
  invalid: number;
}

function parentFolder(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

/** 执行导入计划：无效路径与策略跳过的条目绝不写盘。 */
export async function executeBackupImport(
  plan: ImportPlan,
  io: BackupImportIo,
): Promise<BackupImportExecution> {
  const result: BackupImportExecution = {
    added: 0,
    skipped: 0,
    renamed: 0,
    overwritten: 0,
    failed: 0,
    invalid: 0,
  };

  for (const entry of plan.entries) {
    if (entry.action === 'invalid') {
      result.invalid += 1;
      result.skipped += 1;
      continue;
    }
    if (entry.action === 'skip') {
      result.skipped += 1;
      continue;
    }
    try {
      const folder = parentFolder(entry.targetPath);
      if (folder) await io.ensureFolder(folder);
      if (entry.action === 'add') {
        if (io.exists(entry.targetPath)) throw new Error('file already exists');
        await io.create(entry.targetPath, entry.content);
        result.added += 1;
      } else if (entry.action === 'rename') {
        if (io.exists(entry.targetPath)) throw new Error('file already exists');
        await io.create(entry.targetPath, entry.content);
        result.renamed += 1;
      } else if (entry.action === 'overwrite') {
        if (io.exists(entry.targetPath)) await io.modify(entry.targetPath, entry.content);
        else await io.create(entry.targetPath, entry.content);
        result.overwritten += 1;
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => valuesEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => hasOwn(b, key) && valuesEqual(a[key], b[key]));
  }
  return false;
}

export interface SettingsImportOptions {
  keepRoot: boolean;
}

export interface SettingsImportPlan {
  next: TendSettings;
  appliedKeys: BackupSettingKey[];
  changedKeys: BackupSettingKey[];
  skippedKeys: string[];
}

/**
 * 把备份里的设置校验、过滤并合并进当前设置。
 *
 * - 未知键 / 瞬时字段丢弃；
 * - 根目录与每日任务目录在 keepRoot 时保留当前值；
 * - 无效值按 sanitizer 规整或忽略。
 */
export function planSettingsImport(
  current: TendSettings,
  raw: Record<string, unknown>,
  options: SettingsImportOptions,
): SettingsImportPlan {
  const next: TendSettings = {
    ...current,
    todoCollapsed: { ...current.todoCollapsed },
    todoHideCompleted: { ...current.todoHideCompleted },
    scanInclude: [...current.scanInclude],
    scanExclude: [...current.scanExclude],
  };
  const appliedKeys: BackupSettingKey[] = [];
  const changedKeys: BackupSettingKey[] = [];
  const skippedKeys: string[] = [];
  const known = new Set<string>(BACKUP_SETTING_KEYS);

  for (const key of Object.keys(raw)) {
    if (!known.has(key)) skippedKeys.push(key);
  }

  const apply = <K extends BackupSettingKey>(
    key: K,
    value: TendSettings[K],
    rawValue: unknown,
  ): void => {
    void rawValue;
    appliedKeys.push(key);
    if (!valuesEqual(current[key], value)) changedKeys.push(key);
    next[key] = value;
  };

  for (const key of BACKUP_SETTING_KEYS) {
    if (!hasOwn(raw, key)) continue;
    if (options.keepRoot && (key === 'rootFolder' || key === 'dailyTaskFolder')) {
      continue;
    }
    const value = raw[key];
    switch (key) {
      case 'skinMode':
        if (!isSkinMode(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('skinMode', value, value);
        break;
      case 'palette':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('palette', normalizePalette(value), value);
        break;
      case 'lastView':
        if (!isViewId(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('lastView', value, value);
        break;
      case 'todoList':
        if (!isTodoListId(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('todoList', value, value);
        break;
      case 'todoCollapsed':
        if (!isPlainObject(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('todoCollapsed', normalizeQuadrantFlags(value), value);
        break;
      case 'todoHideCompleted':
        if (!isPlainObject(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('todoHideCompleted', normalizeQuadrantFlags(value), value);
        break;
      case 'rootFolder':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('rootFolder', normalizeRootFolder(value), value);
        break;
      case 'dailyTaskFolder':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('dailyTaskFolder', normalizeDailyTaskFolder(value), value);
        break;
      case 'scanInclude':
        if (!Array.isArray(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('scanInclude', normalizeScanPaths(value), value);
        break;
      case 'scanExclude':
        if (!Array.isArray(value)) {
          skippedKeys.push(key);
          break;
        }
        apply('scanExclude', normalizeScanPaths(value), value);
        break;
      case 'newTaskLanding':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('newTaskLanding', normalizeNewTaskLanding(value), value);
        break;
      case 'tasksCompat':
        if (typeof value !== 'boolean') {
          skippedKeys.push(key);
          break;
        }
        apply('tasksCompat', value, value);
        break;
      case 'nickname':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('nickname', normalizeNickname(value), value);
        break;
      case 'motto':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('motto', normalizeMotto(value), value);
        break;
      case 'lifetimeStartDate':
        if (typeof value !== 'string') {
          skippedKeys.push(key);
          break;
        }
        apply('lifetimeStartDate', normalizeLifetimeStartDate(value), value);
        break;
    }
  }

  return { next: serializeSettings(next), appliedKeys, changedKeys, skippedKeys };
}

export type ExportSource = 'tasks' | 'projects' | 'goals' | 'notes' | 'recurrence';
export type ExportGroup = 'tasks' | 'projectGoals' | 'notes';

export interface ExportCandidate {
  path: string;
  category: BackupCategory;
  source: ExportSource;
  group: ExportGroup;
}

export interface ExportClassificationOptions {
  rootFolder: string;
  dailyTaskFolder?: string;
  scanInclude?: readonly string[];
  scanExclude?: readonly string[];
  /** 库内 Markdown 路径 -> 原文；用于判断根目录外文件是否含任务行。 */
  contents?: ReadonlyMap<string, string>;
}

function isMarkdownFile(path: string): boolean {
  return /\.md$/i.test(path);
}

function isUnderFolder(path: string, folder: string): boolean {
  if (!folder) return true;
  return path === folder || path.startsWith(`${folder}/`);
}

/**
 * 按 Tend 管理的路径分类导出文件。
 *
 * - 实体目录（项目 / 目标 / 便签 / 循环）全部纳入，循环归入 projects 类别；
 * - 任务只收 Tend 根目录（及每日任务目录 / 显式扫描包含路径）内、扫描规则命中的
 *   Markdown，排除实体目录，避免把库里无关笔记一起导出。
 */
export function collectExportCandidates(
  paths: readonly string[],
  options: ExportClassificationOptions,
): ExportCandidate[] {
  const root = normalizeRootFolder(options.rootFolder);
  const daily = normalizeDailyTaskFolder(options.dailyTaskFolder);
  const effectiveDaily = daily || `${root}/任务`;
  const scanInclude = normalizeScanPaths(options.scanInclude ?? []);
  const scanExclude = normalizeScanPaths(options.scanExclude ?? []);
  const uniquePaths = [...new Set(paths)].filter((path) => isMarkdownFile(path)).sort();

  const tasks: ExportCandidate[] = [];
  const projects: ExportCandidate[] = [];
  const goals: ExportCandidate[] = [];
  const notes: ExportCandidate[] = [];
  const recurrences: ExportCandidate[] = [];

  for (const path of uniquePaths) {
    if (isUnderFolder(path, `${root}/项目`)) {
      projects.push({ path, category: 'projects', source: 'projects', group: 'projectGoals' });
    } else if (isUnderFolder(path, `${root}/目标`)) {
      goals.push({ path, category: 'goals', source: 'goals', group: 'projectGoals' });
    } else if (isUnderFolder(path, `${root}/便签`)) {
      notes.push({ path, category: 'notes', source: 'notes', group: 'notes' });
    } else if (isUnderFolder(path, `${root}/循环`)) {
      recurrences.push({ path, category: 'projects', source: 'recurrence', group: 'projectGoals' });
    } else {
      const explicitlyIncluded =
        scanInclude.length > 0 && scanInclude.some((rule) => scanRuleMatches(rule, path));
      if (!isPathInScanScope(path, scanInclude, scanExclude)) continue;
      const inManagedScope =
        isUnderFolder(path, root) ||
        isUnderFolder(path, effectiveDaily) ||
        explicitlyIncluded;
      if (!inManagedScope) {
        const content = options.contents?.get(path);
        // 与索引一致：跳过 frontmatter / 围栏代码块后按 isTaskLine 判定，
        // 只纳入确实含任务行的根目录外文件，避免把普通笔记一并导出。
        if (content === undefined || scanTaskLines(content).length === 0) continue;
      }
      tasks.push({ path, category: 'tasks', source: 'tasks', group: 'tasks' });
    }
  }

  return [...tasks, ...projects, ...goals, ...notes, ...recurrences];
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1000) return `${bytes} B`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  return `${(bytes / 1000).toFixed(1)} KB`;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
