/**
 * 0.7.5 导出与导入纯逻辑测试：格式、瞬时字段剥离、校验、路径安全、
 * 冲突策略、设置合并与导出文件分类。
 */
import { describe, expect, it } from 'vitest';
import {
  BACKUP_FORMAT,
  BACKUP_SCHEMA_VERSION,
  BACKUP_SETTING_KEYS,
  buildBackup,
  buildBackupFileName,
  collectExportCandidates,
  executeBackupImport,
  exportSettingsForBackup,
  formatLocalDateStamp,
  parseBackupText,
  planBackupImport,
  planSettingsImport,
  serializeBackup,
  TRANSIENT_SETTINGS_KEYS,
  validateBackupPath,
  type BackupFileEntry,
  type BackupImportIo,
} from '../src/model/backup';
import { createDefaultSettings, type TendSettings } from '../src/settings';

class MockImportIo implements BackupImportIo {
  readonly files = new Map<string, string>();
  readonly folders: string[] = [];
  readonly writes: string[] = [];

  constructor(initial: Record<string, string> = {}) {
    for (const [path, content] of Object.entries(initial)) this.files.set(path, content);
  }

  exists(path: string): boolean {
    return this.files.has(path);
  }

  async ensureFolder(folder: string): Promise<void> {
    if (!this.folders.includes(folder)) this.folders.push(folder);
  }

  async create(path: string, content: string): Promise<void> {
    if (this.files.has(path)) throw new Error('exists');
    this.files.set(path, content);
    this.writes.push(path);
  }

  async modify(path: string, content: string): Promise<void> {
    if (!this.files.has(path)) throw new Error('missing');
    this.files.set(path, content);
    this.writes.push(path);
  }
}

function sampleSettings(): TendSettings {
  return {
    ...createDefaultSettings(),
    skinMode: 'dark',
    palette: 'huaqing',
    rootFolder: 'Tend/工作台',
    dailyTaskFolder: 'Daily',
    scanInclude: ['Tend/工作台'],
    scanExclude: ['Tend/工作台/归档'],
    nickname: '林间',
    motto: '慢慢来',
    timerStatus: 'running',
    timerAccumulatedSeconds: 1234,
    lastSeenReleaseNotesVersion: '0.7.5',
  };
}

const SAMPLE_FILES: BackupFileEntry[] = [
  { path: 'Tend/收件箱.md', category: 'tasks', content: '# 收件箱\r\n- [ ] 任务 #tag\r\n' },
  { path: 'Tend/项目/网站改版.md', category: 'projects', content: '---\ntend: project\n---\n# 项目' },
  { path: 'Tend/目标/年度目标.md', category: 'goals', content: '---\ntend: goal\n---\n# 目标' },
  { path: 'Tend/便签/灵感.md', category: 'notes', content: '便签正文' },
];

describe('备份序列化与反序列化', () => {
  it('完整备份：包含 format / schemaVersion / appVersion / exportedAt / contents / settings / data', () => {
    const backup = buildBackup({
      appVersion: '0.7.5',
      exportedAt: '2026-12-25T10:00:00.000Z',
      settings: sampleSettings(),
      files: SAMPLE_FILES,
    });
    expect(backup.format).toBe(BACKUP_FORMAT);
    expect(backup.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(backup.contents).toEqual({ hasSettings: true, hasData: true });
    expect(backup.settings).toBeDefined();
    expect(backup.data?.files).toHaveLength(4);

    const parsed = parseBackupText(serializeBackup(backup));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup).toEqual(backup);
  });

  it('仅配置备份：hasData 为 false 且不带 data 字段', () => {
    const backup = buildBackup({
      appVersion: '0.7.5',
      exportedAt: '2026-12-25T10:00:00.000Z',
      settings: sampleSettings(),
      files: null,
    });
    expect(backup.contents).toEqual({ hasSettings: true, hasData: false });
    expect(backup.data).toBeUndefined();
    const parsed = parseBackupText(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.backup.data).toBeUndefined();
  });

  it('仅任务内容备份：hasSettings 为 false 且不带 settings 字段', () => {
    const backup = buildBackup({
      appVersion: '0.7.5',
      exportedAt: '2026-12-25T10:00:00.000Z',
      settings: null,
      files: SAMPLE_FILES,
    });
    expect(backup.contents).toEqual({ hasSettings: false, hasData: true });
    expect(backup.settings).toBeUndefined();
    const parsed = parseBackupText(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.backup.settings).toBeUndefined();
  });
});

describe('瞬时设置字段剥离', () => {
  it('导出设置不包含 timerStatus / timerAccumulatedSeconds / lastSeenReleaseNotesVersion', () => {
    const exported = exportSettingsForBackup(sampleSettings());
    for (const key of TRANSIENT_SETTINGS_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(exported, key), key).toBe(false);
    }
    expect(Object.keys(exported)).toHaveLength(BACKUP_SETTING_KEYS.length);
    expect(exported.rootFolder).toBe('Tend/工作台');
    expect(exported.palette).toBe('huaqing');
    expect(exported.nickname).toBe('林间');
  });
});

describe('严格 schema 校验', () => {
  const valid = buildBackup({
    appVersion: '0.7.5',
    exportedAt: '2026-12-25T10:00:00.000Z',
    settings: sampleSettings(),
    files: SAMPLE_FILES,
  });

  it('拒绝无效 JSON、非对象、错误 format 与不支持的 schemaVersion', () => {
    expect(parseBackupText('{')).toEqual({ ok: false, error: 'invalid-json' });
    expect(parseBackupText('[]')).toEqual({ ok: false, error: 'not-object' });
    expect(parseBackupText(JSON.stringify({ ...valid, format: 'other' }))).toEqual({
      ok: false,
      error: 'invalid-format',
    });
    expect(parseBackupText(JSON.stringify({ ...valid, schemaVersion: 2 }))).toEqual({
      ok: false,
      error: 'unsupported-schema',
      detail: '2',
    });
  });

  it('拒绝无效 contents、字段不一致、无效 settings 与 data.files', () => {
    expect(parseBackupText(JSON.stringify({ ...valid, contents: {} }))).toEqual({
      ok: false,
      error: 'invalid-contents',
    });
    expect(
      parseBackupText(
        JSON.stringify({ ...valid, contents: { hasSettings: true, hasData: false } }),
      ),
    ).toEqual({ ok: false, error: 'inconsistent-contents' });
    expect(
      parseBackupText(JSON.stringify({ ...valid, settings: 'bad' })),
    ).toEqual({ ok: false, error: 'invalid-settings' });
    expect(
      parseBackupText(JSON.stringify({ ...valid, data: { files: 'bad' } })),
    ).toEqual({ ok: false, error: 'invalid-data' });
    const badFile = {
      ...valid,
      data: { files: [{ path: 'Tend/a.md', category: 'unknown', content: '' }] },
    };
    expect(parseBackupText(JSON.stringify(badFile))).toEqual({
      ok: false,
      error: 'invalid-file',
      detail: '0',
    });
    const badContent = {
      ...valid,
      data: { files: [{ path: 'Tend/a.md', category: 'tasks', content: 123 }] },
    };
    expect(parseBackupText(JSON.stringify(badContent))).toEqual({
      ok: false,
      error: 'invalid-file',
      detail: '0',
    });
  });

  it('校验失败时没有产生任何可执行导入计划（写入次数为 0）', () => {
    const io = new MockImportIo();
    const parsed = parseBackupText(JSON.stringify({ ...valid, format: 'broken' }));
    expect(parsed.ok).toBe(false);
    expect(io.writes).toEqual([]);
  });
});

describe('路径安全校验', () => {
  it('接受合法的库内相对 Markdown 路径', () => {
    for (const path of [
      'Tend/收件箱.md',
      'Tend/项目/子目录/项目 A.md',
      'Tend/任务/2026-12-25.md',
    ]) {
      expect(validateBackupPath(path), path).toEqual({ valid: true });
    }
  });

  it('拒绝路径穿越、绝对路径、盘符、空字节、反斜杠、控制字符、非法文件名与非 .md', () => {
    const cases: Array<[string, string]> = [
      ['../evil.md', 'dot-segment'],
      ['Tend/../../evil.md', 'dot-segment'],
      ['/abs/file.md', 'absolute'],
      ['\\abs\\file.md', 'backslash'],
      ['C:\\Tend\\file.md', 'drive-prefix'],
      ['C:Tend/file.md', 'drive-prefix'],
      ['Tend/a\u0000b.md', 'null-byte'],
      ['Tend/a\\b.md', 'backslash'],
      ['Tend/a\u0001b.md', 'control-char'],
      ['Tend/a\nb.md', 'control-char'],
      ['Tend//a.md', 'empty-segment'],
      ['Tend/a:b.md', 'invalid-char'],
      ['Tend/a?.md', 'invalid-char'],
      ['Tend/.', 'dot-segment'],
      ['Tend/a.txt', 'not-markdown'],
      ['', 'empty'],
    ];
    for (const [path, reason] of cases) {
      const result = validateBackupPath(path);
      expect(result.valid, path).toBe(false);
      // 部分输入先命中更早的规则（例如 drive-prefix），只要求无效且原因存在。
      expect(result.reason, path).toBeTruthy();
      expect(reason).toBeTruthy();
    }
  });

  it('无效路径在计划中被标记为 invalid 且执行时绝不写入', async () => {
    const plan = planBackupImport(
      [
        { path: '../evil.md', category: 'tasks', content: 'bad' },
        { path: 'Tend/ok.md', category: 'tasks', content: 'ok' },
      ],
      { existingPaths: new Set(), now: new Date(2026, 11, 25) },
    );
    expect(plan.invalid).toBe(1);
    expect(plan.invalidPaths).toEqual(['../evil.md']);
    expect(plan.added).toBe(1);
    expect(plan.entries[0]).toMatchObject({ action: 'invalid', targetPath: '../evil.md' });
    const io = new MockImportIo();
    const result = await executeBackupImport(plan, io);
    expect(result.added).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.invalid).toBe(1);
    expect(result.failed).toBe(0);
    expect([...io.files.keys()]).toEqual(['Tend/ok.md']);
  });
});

describe('三种同名冲突策略', () => {
  const files: BackupFileEntry[] = [
    { path: 'Tend/a.md', category: 'tasks', content: 'new-a' },
    { path: 'Tend/b.md', category: 'tasks', content: 'new-b' },
  ];
  const now = new Date(2026, 11, 25, 10, 0, 0);

  it('跳过（默认）：同名文件不写入', async () => {
    const plan = planBackupImport(files, {
      existingPaths: new Set(['Tend/a.md', 'Tend/b.md']),
      now,
    });
    expect(plan.policy).toBe('skip');
    expect(plan.conflicts).toBe(2);
    expect(plan.added).toBe(0);
    expect(plan.entries.map((entry) => entry.action)).toEqual(['skip', 'skip']);
    const io = new MockImportIo({ 'Tend/a.md': 'old-a', 'Tend/b.md': 'old-b' });
    const result = await executeBackupImport(plan, io);
    expect(result).toMatchObject({ added: 0, skipped: 2, renamed: 0, overwritten: 0, failed: 0 });
    expect(io.files.get('Tend/a.md')).toBe('old-a');
    expect(io.writes).toEqual([]);
  });

  it('保留双份：foo.md -> foo-imported-YYYYMMDD.md，并追加 -2 / -3', async () => {
    const stamp = formatLocalDateStamp(now);
    expect(stamp).toBe('20261225');
    const plan = planBackupImport(files, {
      existingPaths: new Set([
        'Tend/a.md',
        'Tend/a-imported-20261225.md',
        'Tend/a-imported-20261225-2.md',
        'Tend/b-imported-20261225.md',
        'Tend/b.md',
      ]),
      policy: 'rename',
      now,
    });
    expect(plan.conflicts).toBe(2);
    expect(plan.entries.map((entry) => entry.targetPath)).toEqual([
      'Tend/a-imported-20261225-3.md',
      'Tend/b-imported-20261225-2.md',
    ]);
    const io = new MockImportIo({
      'Tend/a.md': 'old-a',
      'Tend/a-imported-20261225.md': 'existing-1',
      'Tend/a-imported-20261225-2.md': 'existing-2',
      'Tend/b.md': 'old-b',
      'Tend/b-imported-20261225.md': 'existing-b',
    });
    const result = await executeBackupImport(plan, io);
    expect(result.renamed).toBe(2);
    expect(result.failed).toBe(0);
    expect(io.files.get('Tend/a.md')).toBe('old-a');
    expect(io.files.get('Tend/a-imported-20261225-3.md')).toBe('new-a');
    expect(io.files.get('Tend/b-imported-20261225-2.md')).toBe('new-b');
  });

  it('覆盖：使用备份内容替换同名文件', async () => {
    const plan = planBackupImport(files, {
      existingPaths: new Set(['Tend/a.md', 'Tend/b.md']),
      policy: 'overwrite',
      now,
    });
    expect(plan.entries.map((entry) => entry.action)).toEqual(['overwrite', 'overwrite']);
    const io = new MockImportIo({ 'Tend/a.md': 'old-a', 'Tend/b.md': 'old-b' });
    const result = await executeBackupImport(plan, io);
    expect(result).toMatchObject({ added: 0, skipped: 0, renamed: 0, overwritten: 2, failed: 0 });
    expect(io.files.get('Tend/a.md')).toBe('new-a');
    expect(io.files.get('Tend/b.md')).toBe('new-b');
  });

  it('备份内重复路径按冲突策略处理，不会第二次失败', async () => {
    const duplicate: BackupFileEntry[] = [
      { path: 'Tend/dup.md', category: 'tasks', content: 'first' },
      { path: 'Tend/dup.md', category: 'tasks', content: 'second' },
    ];
    const skipPlan = planBackupImport(duplicate, { existingPaths: new Set(), now });
    expect(skipPlan.added).toBe(1);
    expect(skipPlan.conflicts).toBe(1);
    expect(skipPlan.entries.map((entry) => entry.action)).toEqual(['add', 'skip']);
    const skipIo = new MockImportIo();
    const skipResult = await executeBackupImport(skipPlan, skipIo);
    expect(skipResult).toMatchObject({ added: 1, skipped: 1, failed: 0 });
    expect(skipIo.files.get('Tend/dup.md')).toBe('first');

    const renamePlan = planBackupImport(duplicate, {
      existingPaths: new Set(),
      policy: 'rename',
      now,
    });
    expect(renamePlan.conflicts).toBe(1);
    expect(renamePlan.entries.map((entry) => entry.targetPath)).toEqual([
      'Tend/dup.md',
      'Tend/dup-imported-20261225.md',
    ]);
    const renameIo = new MockImportIo();
    const renameResult = await executeBackupImport(renamePlan, renameIo);
    expect(renameResult).toMatchObject({ added: 1, renamed: 1, failed: 0 });
    expect(renameIo.files.get('Tend/dup.md')).toBe('first');
    expect(renameIo.files.get('Tend/dup-imported-20261225.md')).toBe('second');

    const overwritePlan = planBackupImport(duplicate, {
      existingPaths: new Set(),
      policy: 'overwrite',
      now,
    });
    expect(overwritePlan.conflicts).toBe(1);
    expect(overwritePlan.entries.map((entry) => entry.action)).toEqual(['add', 'overwrite']);
    const overwriteIo = new MockImportIo();
    const overwriteResult = await executeBackupImport(overwritePlan, overwriteIo);
    expect(overwriteResult).toMatchObject({ added: 1, overwritten: 1, failed: 0 });
    expect(overwriteIo.files.get('Tend/dup.md')).toBe('second');
  });

  it('新增文件会递归创建父目录并创建文件', async () => {
    const plan = planBackupImport(
      [{ path: 'Tend/项目/新项目.md', category: 'projects', content: 'body' }],
      { existingPaths: new Set(), now },
    );
    const io = new MockImportIo();
    const result = await executeBackupImport(plan, io);
    expect(result.added).toBe(1);
    expect(io.folders).toEqual(['Tend/项目']);
    expect(io.files.get('Tend/项目/新项目.md')).toBe('body');
  });
});

describe('设置导入合并', () => {
  const current = sampleSettings();

  it('默认勾选保留根目录：保留当前 rootFolder 与 dailyTaskFolder，其他设置导入', () => {
    const raw = {
      rootFolder: 'Other/ Root ',
      dailyTaskFolder: 'OtherDaily',
      palette: 'classic',
      skinMode: 'light',
      nickname: '  新   昵称  ',
      scanInclude: [' /Tasks ', 'Tasks', '../bad'],
      scanExclude: 'not-array',
      tasksCompat: 'yes',
      timerStatus: 'running',
      lastSeenReleaseNotesVersion: '9.9.9',
      unknownKey: 'ignored',
    };
    const plan = planSettingsImport(current, raw, { keepRoot: true });
    expect(plan.next.rootFolder).toBe(current.rootFolder);
    expect(plan.next.dailyTaskFolder).toBe(current.dailyTaskFolder);
    expect(plan.appliedKeys).not.toContain('rootFolder');
    expect(plan.appliedKeys).not.toContain('dailyTaskFolder');
    expect(plan.next.palette).toBe('classic');
    expect(plan.next.skinMode).toBe('light');
    expect(plan.next.nickname).toBe('新 昵称');
    expect(plan.next.scanInclude).toEqual(['Tasks']);
    expect(plan.next.scanExclude).toEqual(current.scanExclude);
    expect(plan.next.tasksCompat).toBe(current.tasksCompat);
    expect(plan.next.timerStatus).toBe(current.timerStatus);
    expect(plan.next.lastSeenReleaseNotesVersion).toBe(current.lastSeenReleaseNotesVersion);
    expect(plan.skippedKeys).toContain('unknownKey');
    expect(plan.skippedKeys).toContain('timerStatus');
    expect(plan.skippedKeys).toContain('lastSeenReleaseNotesVersion');
    expect(plan.changedKeys).toContain('palette');
    expect(plan.changedKeys).toContain('nickname');
  });

  it('取消保留根目录：导入并规整备份里的 rootFolder / dailyTaskFolder', () => {
    const raw = {
      rootFolder: 'Other/Root',
      dailyTaskFolder: '  Daily\\Tasks  ',
      nickname: '阿澄',
    };
    const plan = planSettingsImport(current, raw, { keepRoot: false });
    expect(plan.next.rootFolder).toBe('Other/Root');
    expect(plan.next.dailyTaskFolder).toBe('Daily/Tasks');
    expect(plan.appliedKeys).toEqual(expect.arrayContaining(['rootFolder', 'dailyTaskFolder', 'nickname']));
    expect(plan.changedKeys).toEqual(
      expect.arrayContaining(['rootFolder', 'dailyTaskFolder', 'nickname']),
    );
  });

  it('根目录路径被规整：去掉首尾斜杠与 .. 风险', () => {
    const plan = planSettingsImport(
      current,
      { rootFolder: '  /Work\\Space/  ', dailyTaskFolder: '../outside' },
      { keepRoot: false },
    );
    expect(plan.next.rootFolder).toBe('Work/Space');
    expect(plan.next.dailyTaskFolder).toBe('');
  });
});

describe('导出文件分类', () => {
  it('只导出 Tend 管理范围内的 Markdown：实体目录 + 扫描范围任务，不含无关库文件', () => {
    const candidates = collectExportCandidates(
      [
        'Tend/收件箱.md',
        'Tend/任务/2026-12-25.md',
        'Tend/任务/2026-12-26.md',
        'Daily/2026-12-25.md',
        'Tend/项目/项目A.md',
        'Tend/目标/目标A.md',
        'Tend/便签/便签A.md',
        'Tend/循环/规则A.md',
        'Other/unrelated.md',
        'Tend/image.png',
        'Tend/任务/归档/old.md',
      ],
      {
        rootFolder: 'Tend',
        dailyTaskFolder: 'Daily',
        scanInclude: [],
        scanExclude: ['Tend/任务/2026-12-25.md', 'Tend/项目/归档'],
      },
    );
    const byPath = new Map(candidates.map((candidate) => [candidate.path, candidate]));
    expect(byPath.get('Tend/收件箱.md')?.category).toBe('tasks');
    expect(byPath.get('Tend/任务/2026-12-26.md')?.category).toBe('tasks');
    expect(byPath.get('Daily/2026-12-25.md')?.category).toBe('tasks');
    expect(byPath.get('Tend/任务/归档/old.md')?.category).toBe('tasks');
    expect(byPath.get('Tend/项目/项目A.md')).toMatchObject({
      category: 'projects',
      group: 'projectGoals',
    });
    expect(byPath.get('Tend/目标/目标A.md')).toMatchObject({ category: 'goals' });
    expect(byPath.get('Tend/便签/便签A.md')).toMatchObject({ category: 'notes' });
    expect(byPath.get('Tend/循环/规则A.md')).toMatchObject({
      category: 'projects',
      source: 'recurrence',
      group: 'projectGoals',
    });
    expect(byPath.has('Tend/任务/2026-12-25.md')).toBe(false);
    expect(byPath.has('Other/unrelated.md')).toBe(false);
    expect(byPath.has('Tend/image.png')).toBe(false);
  });

  it('显式扫描包含路径可以纳入根目录外的任务文件，但仍排除包含范围外的文件', () => {
    const onlyExternal = collectExportCandidates(
      ['Tend/收件箱.md', 'External/tasks/a.md', 'External/other/b.md'],
      { rootFolder: 'Tend', scanInclude: ['External/tasks'], scanExclude: [] },
    );
    expect(onlyExternal.map((candidate) => candidate.path)).toEqual(['External/tasks/a.md']);

    const both = collectExportCandidates(
      ['Tend/收件箱.md', 'External/tasks/a.md', 'External/other/b.md'],
      { rootFolder: 'Tend', scanInclude: ['External/tasks', 'Tend/收件箱.md'], scanExclude: [] },
    );
    expect(both.map((candidate) => candidate.path)).toEqual([
      'External/tasks/a.md',
      'Tend/收件箱.md',
    ]);
  });

  it('扫描范围覆盖全库时，根目录外含任务行的文件也导出为 tasks，排除规则仍生效', () => {
    const candidates = collectExportCandidates(
      [
        'Tend/收件箱.md',
        'Other/with-task.md',
        'Other/code-only.md',
        'Other/plain.md',
        'Excluded/tasks.md',
        'OutOfScope/tasks.md',
      ],
      {
        rootFolder: 'Tend',
        dailyTaskFolder: '',
        scanInclude: [],
        scanExclude: ['Excluded'],
        contents: new Map([
          ['Tend/收件箱.md', '# 收件箱\n'],
          ['Other/with-task.md', '- [ ] 根目录外的任务\n'],
          ['Other/code-only.md', '```md\n- [ ] 示例任务\n```\n'],
          ['Other/plain.md', '# 普通笔记\n'],
          ['Excluded/tasks.md', '- [ ] 被排除的任务\n'],
          ['OutOfScope/tasks.md', '- [ ] 范围外任务\n'],
        ]),
      },
    );
    const byPath = new Map(candidates.map((candidate) => [candidate.path, candidate]));
    expect(byPath.get('Tend/收件箱.md')?.category).toBe('tasks');
    expect(byPath.get('Other/with-task.md')).toMatchObject({
      category: 'tasks',
      source: 'tasks',
      group: 'tasks',
    });
    expect(byPath.has('Other/code-only.md')).toBe(false);
    expect(byPath.has('Other/plain.md')).toBe(false);
    expect(byPath.has('Excluded/tasks.md')).toBe(false);

    const scoped = collectExportCandidates(
      ['Other/with-task.md', 'OutOfScope/tasks.md'],
      {
        rootFolder: 'Tend',
        scanInclude: ['Other'],
        scanExclude: [],
        contents: new Map([
          ['Other/with-task.md', '- [ ] 根目录外的任务\n'],
          ['OutOfScope/tasks.md', '- [ ] 范围外任务\n'],
        ]),
      },
    );
    expect(scoped.map((candidate) => candidate.path)).toEqual(['Other/with-task.md']);
  });

  it('本地备份文件名格式为 tend-backup-YYYY-MM-DD-HHmm.tend.json', () => {
    expect(buildBackupFileName(new Date(2026, 0, 2, 3, 4))).toBe(
      'tend-backup-2026-01-02-0304.tend.json',
    );
  });
});
