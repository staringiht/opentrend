import { describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../src/i18n';
import {
  DEFAULT_MOTTO,
  DEFAULT_PALETTE,
  DEFAULT_ROOT_FOLDER,
  DEFAULT_SKIN_MODE,
  PALETTES,
  createDefaultSettings,
  isPalette,
  isSkinMode,
  isTimerStatus,
  mergeSettings,
  normalizeDailyTaskFolder,
  normalizeLifetimeStartDate,
  normalizePalette,
  normalizeQuadrantFlags,
  normalizeRootFolder,
  paletteLabel,
  serializeSettings,
} from '../src/settings';

describe('settings: 默认值与合并', () => {
  it('空数据得到完整默认设置', () => {
    const settings = mergeSettings(null);
    expect(settings).toEqual({
      skinMode: 'follow',
      palette: 'official',
      lastView: 'home',
      rootFolder: 'Tend',
      dailyTaskFolder: '',
      todoList: 'quadrants',
      todoCollapsed: { Q1: false, Q2: false, Q3: false, Q4: false },
      todoHideCompleted: { Q1: false, Q2: false, Q3: false, Q4: false },
      scanInclude: [],
      scanExclude: [],
      newTaskLanding: 'inbox',
      tasksCompat: true,
      timerStatus: 'idle',
      timerAccumulatedSeconds: 0,
      nickname: '',
      motto: DEFAULT_MOTTO,
      lifetimeStartDate: '',
      lastSeenReleaseNotesVersion: '',
    });
    expect(createDefaultSettings()).toEqual(settings);
    expect(DEFAULT_SKIN_MODE).toBe('follow');
    expect(DEFAULT_PALETTE).toBe('official');
    expect(DEFAULT_ROOT_FOLDER).toBe('Tend');
  });

  it('缺失字段逐项回落，已有合法字段保留', () => {
    const settings = mergeSettings({
      skinMode: 'dark',
      tasksCompat: false,
      rootFolder: '我的工作台/Tend',
      dailyTaskFolder: '日记/任务',
    });
    expect(settings.skinMode).toBe('dark');
    expect(settings.tasksCompat).toBe(false);
    expect(settings.rootFolder).toBe('我的工作台/Tend');
    expect(settings.dailyTaskFolder).toBe('日记/任务');
    // 未给出的字段用默认值
    expect(settings.lastView).toBe('home');
    expect(settings.timerStatus).toBe('idle');
    expect(settings.timerAccumulatedSeconds).toBe(0);
  });

  it('全部字段都从 data.json 还原', () => {
    const settings = mergeSettings({
      skinMode: 'light',
      lastView: 'week',
      rootFolder: 'Tend',
      dailyTaskFolder: '日记/任务',
      tasksCompat: true,
      timerStatus: 'paused',
      timerAccumulatedSeconds: 125,
    });
    expect(settings).toMatchObject({
      skinMode: 'light',
      lastView: 'week',
      rootFolder: 'Tend',
      dailyTaskFolder: '日记/任务',
      tasksCompat: true,
      timerStatus: 'paused',
      timerAccumulatedSeconds: 125,
    });
  });

  it('非法字段回落，未知字段被丢弃', () => {
    const settings = mergeSettings({
      skinMode: 'neon',
      lastView: 'unknown-view',
      rootFolder: 42,
      tasksCompat: 'yes',
      timerStatus: 'exploded',
      timerAccumulatedSeconds: -5,
      injected: '不应保留',
    });
    expect(settings).toEqual(createDefaultSettings());
    expect(settings).not.toHaveProperty('injected');
  });

  it('非对象输入（字符串 / 数组 / 数字）按空数据处理', () => {
    expect(mergeSettings('oops')).toEqual(createDefaultSettings());
    expect(mergeSettings([1, 2])).toEqual(createDefaultSettings());
    expect(mergeSettings(7)).toEqual(createDefaultSettings());
  });

  it('rootFolder 归一化：去空白与斜杠、拒绝 ..', () => {
    expect(normalizeRootFolder('  Tend  ')).toBe('Tend');
    expect(normalizeRootFolder('/Tend/')).toBe('Tend');
    expect(normalizeRootFolder('//我的//Tend//')).toBe('我的/Tend');
    expect(normalizeRootFolder('a\\b')).toBe('a/b');
    expect(normalizeRootFolder('')).toBe('Tend');
    expect(normalizeRootFolder('   ')).toBe('Tend');
    expect(normalizeRootFolder('../outside')).toBe('Tend');
    expect(normalizeRootFolder('Tend/../outside')).toBe('Tend');
    expect(normalizeRootFolder('./Tend')).toBe('Tend');
    expect(normalizeRootFolder(undefined)).toBe('Tend');
  });

  it('dailyTaskFolder 归一化：空串保留，接受库内相对路径，拒绝库外路径', () => {
    expect(normalizeDailyTaskFolder('')).toBe('');
    expect(normalizeDailyTaskFolder('   ')).toBe('');
    expect(normalizeDailyTaskFolder(' 日记/任务 ')).toBe('日记/任务');
    expect(normalizeDailyTaskFolder('/日记//任务/')).toBe('');
    expect(normalizeDailyTaskFolder('日记\\任务')).toBe('日记/任务');
    expect(normalizeDailyTaskFolder('../库外')).toBe('');
    expect(normalizeDailyTaskFolder('日记/../任务')).toBe('');
    expect(normalizeDailyTaskFolder('./任务')).toBe('');
    expect(normalizeDailyTaskFolder('C:/vault/任务')).toBe('');
    expect(normalizeDailyTaskFolder('C:任务')).toBe('');
    expect(normalizeDailyTaskFolder(42)).toBe('');
    expect(mergeSettings({ dailyTaskFolder: '日记/任务' }).dailyTaskFolder).toBe('日记/任务');
    expect(mergeSettings({ dailyTaskFolder: '../库外' }).dailyTaskFolder).toBe('');
    expect(mergeSettings({}).dailyTaskFolder).toBe('');
    expect(
      serializeSettings({ ...createDefaultSettings(), dailyTaskFolder: '/日记/任务/' }),
    ).toMatchObject({ dailyTaskFolder: '' });
    expect(
      serializeSettings({ ...createDefaultSettings(), dailyTaskFolder: '日记/任务' }),
    ).toMatchObject({ dailyTaskFolder: '日记/任务' });
  });

  it('timerAccumulatedSeconds 只接受非负有限数', () => {
    expect(mergeSettings({ timerAccumulatedSeconds: 12.9 }).timerAccumulatedSeconds).toBe(12);
    expect(mergeSettings({ timerAccumulatedSeconds: Number.NaN }).timerAccumulatedSeconds).toBe(0);
    expect(mergeSettings({ timerAccumulatedSeconds: '60' }).timerAccumulatedSeconds).toBe(0);
  });

  it('serializeSettings 只写白名单字段并归一化', () => {
    const settings = createDefaultSettings();
    const serialized = serializeSettings({
      ...settings,
      rootFolder: '/Tend/',
      timerAccumulatedSeconds: 33.8,
    });
    expect(Object.keys(serialized).sort()).toEqual(
      [
        'lastView',
        'palette',
        'rootFolder',
        'dailyTaskFolder',
        'todoList',
        'todoCollapsed',
        'todoHideCompleted',
        'scanInclude',
        'scanExclude',
        'newTaskLanding',
        'skinMode',
        'tasksCompat',
        'timerAccumulatedSeconds',
        'timerStatus',
        'nickname',
        'motto',
        'lifetimeStartDate',
        'lastSeenReleaseNotesVersion',
      ].sort(),
    );
    expect(serialized.rootFolder).toBe('Tend');
    expect(serialized.timerAccumulatedSeconds).toBe(33);
  });

  it('人生热力图起点：默认空串，合法日期保留，非法回落空串', () => {
    expect(createDefaultSettings().lifetimeStartDate).toBe('');
    expect(normalizeLifetimeStartDate(' 2020-05-04 ')).toBe('2020-05-04');
    for (const value of ['', '   ', '1999-9-9', '2026-02-30', 42, null, undefined]) {
      expect(normalizeLifetimeStartDate(value)).toBe('');
    }
    expect(mergeSettings({ lifetimeStartDate: '2019-12-31' }).lifetimeStartDate).toBe(
      '2019-12-31',
    );
    expect(mergeSettings({ lifetimeStartDate: 'yesterday' }).lifetimeStartDate).toBe('');
    expect(mergeSettings({}).lifetimeStartDate).toBe('');
    // 旧 data.json 没有该字段时也是空串，不会凭空长出默认生日。
    expect(mergeSettings({ skinMode: 'dark' }).lifetimeStartDate).toBe('');
    expect(serializeSettings({ ...createDefaultSettings(), lifetimeStartDate: '2021-02-03' }))
      .toMatchObject({ lifetimeStartDate: '2021-02-03' });
  });

  it('已看更新内容说明版本：默认空串，字符串保留，非字符串回落空串', () => {
    expect(createDefaultSettings().lastSeenReleaseNotesVersion).toBe('');
    expect(mergeSettings({ lastSeenReleaseNotesVersion: '0.7.1' }).lastSeenReleaseNotesVersion).toBe(
      '0.7.1',
    );
    expect(mergeSettings({ lastSeenReleaseNotesVersion: 42 }).lastSeenReleaseNotesVersion).toBe('');
    expect(mergeSettings({ lastSeenReleaseNotesVersion: null }).lastSeenReleaseNotesVersion).toBe('');
    expect(
      serializeSettings({ ...createDefaultSettings(), lastSeenReleaseNotesVersion: ' 0.7.1 ' })
        .lastSeenReleaseNotesVersion,
    ).toBe('0.7.1');
  });

  it('四象限折叠 / 隐藏已完成状态：默认全关，按象限独立保留，非法值回落 false', () => {
    const defaults = createDefaultSettings();
    expect(defaults.todoCollapsed).toEqual({ Q1: false, Q2: false, Q3: false, Q4: false });
    expect(defaults.todoHideCompleted).toEqual({ Q1: false, Q2: false, Q3: false, Q4: false });
    // 每次返回新对象，修改一份默认设置不会污染另一份。
    defaults.todoCollapsed.Q1 = true;
    expect(createDefaultSettings().todoCollapsed.Q1).toBe(false);

    const merged = mergeSettings({
      todoCollapsed: { Q1: true, Q2: false, Q3: 'yes', Q4: 1, Q9: true },
      todoHideCompleted: { Q3: true, Q1: null },
    });
    expect(merged.todoCollapsed).toEqual({ Q1: true, Q2: false, Q3: false, Q4: false });
    expect(merged.todoHideCompleted).toEqual({ Q1: false, Q2: false, Q3: true, Q4: false });

    for (const invalid of [null, undefined, 'Q1', 42, ['Q1'], true]) {
      expect(normalizeQuadrantFlags(invalid)).toEqual({
        Q1: false,
        Q2: false,
        Q3: false,
        Q4: false,
      });
    }
    expect(mergeSettings({ todoCollapsed: ['Q1'] }).todoCollapsed).toEqual({
      Q1: false,
      Q2: false,
      Q3: false,
      Q4: false,
    });
    expect(
      serializeSettings({
        ...createDefaultSettings(),
        todoCollapsed: { Q1: true, Q2: 'x' } as never,
        todoHideCompleted: { Q4: true } as never,
      }),
    ).toMatchObject({
      todoCollapsed: { Q1: true, Q2: false, Q3: false, Q4: false },
      todoHideCompleted: { Q1: false, Q2: false, Q3: false, Q4: true },
    });
  });

  it('模式/状态的类型守卫', () => {
    for (const mode of ['follow', 'light', 'dark']) expect(isSkinMode(mode)).toBe(true);
    expect(isSkinMode('system')).toBe(false);
    for (const status of ['idle', 'running', 'paused']) expect(isTimerStatus(status)).toBe(true);
    expect(isTimerStatus('stopped')).toBe(false);
  });
});

describe('settings: 配色皮肤', () => {
  it('六个合法 slug、默认暖纸、标签固定（经典不叫 Operon）', () => {
    expect(PALETTES).toEqual(['official', 'huaqing', 'qingshan', 'daizi', 'classic', 'native']);
    expect(PALETTES.map((slug) => paletteLabel(slug))).toEqual([
      '暖纸',
      '花青',
      '青杉',
      '黛紫',
      '经典',
      '原生',
    ]);
    expect(PALETTES.map((slug) => t(`palette.${slug}` as MessageKey, undefined, 'en'))).toEqual([
      'Warm Paper',
      'Huaqing',
      'Qingshan',
      'Daizi',
      'Classic',
      'Native',
    ]);
    expect(createDefaultSettings().palette).toBe('official');
    for (const slug of PALETTES) {
      expect(isPalette(slug)).toBe(true);
      expect(normalizePalette(slug)).toBe(slug);
    }
    expect(isPalette('ivy')).toBe(false);
    expect(normalizePalette('ivy')).toBe('official');
  });

  it('缺失 / 非法 / 非字符串回落到暖纸，显式 official 保留', () => {
    expect(mergeSettings({}).palette).toBe('official');
    expect(mergeSettings({ palette: 'bogus' }).palette).toBe('official');
    expect(mergeSettings({ palette: 42 }).palette).toBe('official');
    expect(mergeSettings({ palette: null }).palette).toBe('official');
    expect(mergeSettings({ palette: 'official' }).palette).toBe('official');
    expect(mergeSettings({ palette: 'huaqing' }).palette).toBe('huaqing');
    expect(mergeSettings({ palette: 'qingshan' }).palette).toBe('qingshan');
    expect(mergeSettings({ palette: 'daizi' }).palette).toBe('daizi');
    expect(mergeSettings({ palette: 'classic' }).palette).toBe('classic');
    expect(mergeSettings({ palette: 'native' }).palette).toBe('native');
  });

  it('serializeSettings / mergeSettings 往返保留 slug', () => {
    for (const slug of PALETTES) {
      const serialized = serializeSettings({ ...createDefaultSettings(), palette: slug });
      expect(serialized.palette).toBe(slug);
      expect(mergeSettings(JSON.parse(JSON.stringify(serialized))).palette).toBe(slug);
    }
    const dirty = serializeSettings({
      ...createDefaultSettings(),
      palette: 'ivy' as never,
    });
    expect(dirty.palette).toBe('official');
  });
});
