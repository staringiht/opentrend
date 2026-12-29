import { describe, expect, it } from 'vitest';
import {
  DAY_HEIGHT,
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DURATION,
  HOUR_HEIGHT,
  completionSummary,
  countOverview,
  dateRelation,
  filterHomeNotes,
  formatChineseDate,
  formatMonthDay,
  formatNoteMeta,
  formatShortDate,
  greetingForHour,
  greetingText,
  groupHomeNotes,
  hourLabels,
  isDueToday,
  minutesToPercent,
  minutesToTime,
  noteGroupLabel,
  noteLayout,
  noteSummary,
  noteTitle,
  notesForDate,
  normalizeNoteColor,
  nowLinePercent,
  nowLabel,
  pointToMinutes,
  snapMinutes,
  timeToMinutes,
} from '../src/model/home';
import { t } from '../src/i18n';
import type { Note, Project, Task } from '../src/model/types';

function task(partial: Partial<Task>): Task {
  return {
    id: partial.id ?? Math.random().toString(36),
    filePath: 'Tend/收件箱.md',
    raw: '- [ ] x',
    line: 0,
    title: '任务',
    status: 'open',
    tags: [],
    ...partial,
  };
}

function note(partial: Partial<Note>): Note {
  return {
    id: partial.id ?? Math.random().toString(36),
    filePath: 'Tend/便签/x.md',
    content: '便签',
    date: '2026-03-04',
    startTime: '10:00',
    durationMinutes: 60,
    ...partial,
  };
}

function project(partial: Partial<Project>): Project {
  return {
    id: partial.id ?? Math.random().toString(36),
    filePath: 'Tend/项目/x.md',
    name: '项目',
    slug: '项目',
    status: 'active',
    ...partial,
  };
}

describe('问候语分档（F-14）', () => {
  it('按小时给出 7 档问候语', () => {
    expect(greetingForHour(0)).toBe('夜深了');
    expect(greetingForHour(4)).toBe('夜深了');
    expect(greetingForHour(5)).toBe('早上好');
    expect(greetingForHour(8)).toBe('早上好');
    expect(greetingForHour(9)).toBe('上午好');
    expect(greetingForHour(11)).toBe('上午好');
    expect(greetingForHour(12)).toBe('中午好');
    expect(greetingForHour(13)).toBe('中午好');
    expect(greetingForHour(14)).toBe('下午好');
    expect(greetingForHour(17)).toBe('下午好');
    expect(greetingForHour(18)).toBe('晚上好');
    expect(greetingForHour(22)).toBe('晚上好');
    expect(greetingForHour(23)).toBe('夜深了');
  });

  it('不带昵称时只有问候语；昵称为空串 / 全空白也不拼接', () => {
    const now = new Date(2026, 2, 4, 9, 0, 0);
    expect(greetingText(now)).toBe('上午好');
    expect(greetingText(now, '')).toBe('上午好');
    expect(greetingText(now, '   ')).toBe('上午好');
    expect(greetingText(now, '小满')).toBe('上午好，小满');
  });
});

describe('实时日期（F-15）', () => {
  it('格式为 `YYYY年M月D日 周X`', () => {
    expect(formatChineseDate(new Date(2026, 10, 13, 9, 0, 0))).toBe('2026年11月13日 周五');
    expect(formatChineseDate(new Date(2026, 2, 4, 9, 0, 0))).toBe('2026年3月4日 周三');
  });

  it('时间轴标签只到日与星期', () => {
    expect(formatMonthDay(new Date(2026, 2, 4, 9, 0, 0))).toBe('3月4日 周三');
  });
});

describe('本月 / 本年完成数（F-16）', () => {
  const now = new Date(2026, 2, 4, 9, 0, 0);

  it('按 ✅ 日期归入本月 / 本年；未完成但本月到期的进分母', () => {
    const tasks = [
      task({ id: 'a', status: 'done', completedAt: '2026-03-02' }),
      task({ id: 'b', status: 'done', completedAt: '2026-02-22' }),
      task({ id: 'c', status: 'done', completedAt: '2026-03-20' }),
      task({ id: 'd', dueDate: '2026-03-10' }),
      task({ id: 'e', dueDate: '2026-04-10' }),
      task({ id: 'f', dueDate: '2025-03-10' }),
    ];
    const summary = completionSummary(tasks, now);
    expect(summary.month).toEqual({ done: 2, total: 3 });
    expect(summary.year).toEqual({ done: 3, total: 5 });
  });

  it('没有 ✅ 也没有本期到期时是 0 / 0', () => {
    const summary = completionSummary([task({ id: 'x' })], now);
    expect(summary.month).toEqual({ done: 0, total: 0 });
    expect(summary.year).toEqual({ done: 0, total: 0 });
  });

  it('非法 ✅ 日期不计入任何分母', () => {
    const summary = completionSummary(
      [task({ id: 'bad', status: 'done', completedAt: 'not-a-date' })],
      now,
    );
    expect(summary.month.total).toBe(0);
    expect(summary.year.total).toBe(0);
  });

  it('已勾选但没有 ✅ 日期的任务不会凭空算进本月', () => {
    const summary = completionSummary([task({ id: 'done', status: 'done' })], now);
    expect(summary.month).toEqual({ done: 0, total: 0 });
  });
});

describe('统计胶囊（F-06）', () => {
  const today = '2026-03-04';

  it('便签 / 未完成任务 / 进行中项目 / 今日到期四项独立计数', () => {
    const tasks = [
      task({ id: '1', dueDate: today }),
      task({ id: '2', dueDate: today, status: 'done', completedAt: today }),
      task({ id: '3', dueDate: '2026-03-05' }),
      task({ id: '4' }),
    ];
    const notes = [note({ id: 'n1' }), note({ id: 'n2', starred: true })];
    const projects = [
      project({ id: 'p1', status: 'active', starred: true }),
      project({ id: 'p2', status: 'archived' }),
      project({ id: 'p3', status: 'closed' }),
    ];
    expect(countOverview(tasks, notes, projects, today)).toEqual({
      notes: 2,
      openTasks: 3,
      activeProjects: 1,
      dueToday: 1,
      // 收藏数的是 frontmatter 的 starred：1 条笔记 + 1 个项目。
      favorites: 2,
    });
  });

  it('今日到期只认未完成且 📅 恰好是今天', () => {
    expect(isDueToday(task({ dueDate: today }), today)).toBe(true);
    expect(isDueToday(task({ dueDate: today, status: 'done' }), today)).toBe(false);
    expect(isDueToday(task({ dueDate: '2026-03-03' }), today)).toBe(false);
    expect(isDueToday(task({ scheduledDate: today }), today)).toBe(false);
  });

  it('空库五项都是 0（胶囊不隐藏）', () => {
    expect(countOverview([], [], [], today)).toEqual({
      notes: 0,
      openTasks: 0,
      activeProjects: 0,
      dueToday: 0,
      favorites: 0,
    });
  });
});

describe('时间轴几何（F-18–F-21）', () => {
  it('小时刻度从 00:00 到 24:00，共 25 条', () => {
    const labels = hourLabels();
    expect(labels).toHaveLength(25);
    expect(labels[0]).toBe('00:00');
    expect(labels[24]).toBe('24:00');
    expect(HOUR_HEIGHT).toBe(36);
    expect(DAY_HEIGHT).toBe(864);
  });

  it('HH:mm 与分钟互转，非法输入按 0 处理', () => {
    expect(timeToMinutes('00:00')).toBe(0);
    expect(timeToMinutes('09:15')).toBe(555);
    expect(timeToMinutes('23:59')).toBe(1439);
    expect(timeToMinutes('24:00')).toBe(0);
    expect(timeToMinutes('9:05')).toBe(545);
    expect(timeToMinutes('oops')).toBe(0);
    expect(minutesToTime(0)).toBe('00:00');
    expect(minutesToTime(555)).toBe('09:15');
    expect(minutesToTime(1440)).toBe('00:00');
  });

  it('吸附到 15 分钟并夹在一天内', () => {
    expect(snapMinutes(0)).toBe(0);
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(22)).toBe(15);
    expect(snapMinutes(23)).toBe(30);
    expect(snapMinutes(1439)).toBe(1425);
    expect(snapMinutes(-30)).toBe(0);
    expect(snapMinutes(Number.NaN)).toBe(0);
  });

  it('便签按 start / duration 定位与定高', () => {
    const layout = noteLayout({ startTime: '06:00', durationMinutes: 120 });
    expect(layout.top).toBeCloseTo(25, 5);
    expect(layout.height).toBeCloseTo((120 / 1440) * 100, 5);
    const snapped = noteLayout({ startTime: '06:07', durationMinutes: 45 });
    expect(snapped.top).toBeCloseTo(minutesToPercent(360), 5);
  });

  it('时长收窄到 5–1440 分钟', () => {
    expect(noteLayout({ startTime: '10:00', durationMinutes: 0 }).height).toBeCloseTo(
      (5 / 1440) * 100,
      5,
    );
    expect(noteLayout({ startTime: '10:00', durationMinutes: 5000 }).height).toBeCloseTo(
      (1440 / 1440) * 100,
      5,
    );
  });

  it('当前时间线的百分比与胶囊文案（F-20）', () => {
    const now = new Date(2026, 2, 4, 12, 0, 0);
    expect(nowLinePercent(now)).toBeCloseTo(50, 5);
    expect(nowLabel(now)).toBe('12:00');
    expect(nowLabel(new Date(2026, 2, 4, 9, 5, 0))).toBe('09:05');
  });

  it('客户端坐标换算成吸附后的分钟（双击新建）', () => {
    expect(pointToMinutes(110, 0, 528)).toBe(300);
    expect(snapMinutes(pointToMinutes(110, 0, 528))).toBe(300);
    expect(pointToMinutes(60, 10, 500)).toBe(144);
    expect(snapMinutes(pointToMinutes(60, 10, 500))).toBe(150);
  });

  it('便签正文首行即标题，跳过空行', () => {
    expect(noteTitle('第一行\n第二行')).toBe('第一行');
    expect(noteTitle('\n\n  真正的标题  \n')).toBe('真正的标题');
    expect(noteTitle('   ')).toBe('未命名便签');
  });

  it('按日期筛便签并按开始时间排序', () => {
    const notes = [
      note({ id: 'b', startTime: '15:00' }),
      note({ id: 'a', startTime: '09:00' }),
      note({ id: 'other', date: '2026-03-05' }),
    ];
    expect(notesForDate(notes, '2026-03-04').map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('便签颜色只接受已知值，未知回落到默认', () => {
    expect(normalizeNoteColor('olive')).toBe('olive');
    expect(normalizeNoteColor(undefined)).toBe(DEFAULT_NOTE_COLOR);
    expect(normalizeNoteColor('neon')).toBe(DEFAULT_NOTE_COLOR);
  });

  it('便签卡小字带开始时间与时长', () => {
    expect(formatNoteMeta({ startTime: '10:04', durationMinutes: 60 })).toBe('10:04 · 60 分钟');
    expect(formatNoteMeta({ startTime: '10:04', durationMinutes: 0 })).toBe(
      `10:04 · ${DEFAULT_NOTE_DURATION === 60 ? 5 : 5} 分钟`,
    );
  });
});

describe('全部便签列表与日期分组（0.7.6）', () => {
  const today = '2026-03-04';

  it('正文摘要取首行标题之后的其余内容并压成一行', () => {
    expect(noteSummary('标题\n第一行正文\n\n第二行正文')).toBe('第一行正文 第二行正文');
    expect(noteSummary('只有标题')).toBe('');
    expect(noteSummary('\n\n标题\n正文')).toBe('正文');
  });

  it('按日期倒序分组，同日按开始时间升序', () => {
    const notes = [
      note({ id: 'late-today', date: '2026-03-04', startTime: '15:00' }),
      note({ id: 'old', date: '2026-03-01', startTime: '09:00' }),
      note({ id: 'early-today', date: '2026-03-04', startTime: '08:30' }),
      note({ id: 'yesterday', date: '2026-03-03', startTime: '10:00' }),
    ];
    const sorted = filterHomeNotes(notes, today);
    expect(sorted.map((item) => item.id)).toEqual([
      'early-today',
      'late-today',
      'yesterday',
      'old',
    ]);
    const groups = groupHomeNotes(sorted);
    expect(groups.map((group) => group.date)).toEqual([
      '2026-03-04',
      '2026-03-03',
      '2026-03-01',
    ]);
    expect(groups[0].notes.map((item) => item.id)).toEqual(['early-today', 'late-today']);
  });

  it('实时搜索匹配标题与正文摘要，可与 all/today/earlier 组合', () => {
    const notes = [
      note({ id: 'today', date: '2026-03-04', content: '晨间计划\n整理周报' }),
      note({ id: 'old', date: '2026-03-01', content: '周会纪要\n跟进事项' }),
      note({ id: 'other', date: '2026-03-04', content: '买菜\n牛奶和面包' }),
    ];
    expect(filterHomeNotes(notes, today, '周报').map((item) => item.id)).toEqual(['today']);
    expect(filterHomeNotes(notes, today, '周', 'today').map((item) => item.id)).toEqual(['today']);
    expect(filterHomeNotes(notes, today, '周', 'earlier').map((item) => item.id)).toEqual(['old']);
    expect(filterHomeNotes(notes, today, '归').map((item) => item.id)).toEqual([]);
  });

  it('分组标签区分今天 / 昨天 / 更早日期，且不带硬编码星期', () => {
    expect(noteGroupLabel('2026-03-04', today)).toBe(t('home.notes.group.today'));
    expect(noteGroupLabel('2026-03-03', today)).toBe(t('home.notes.group.yesterday'));
    expect(noteGroupLabel('2026-03-01', today)).toBe(formatShortDate('2026-03-01'));
    expect(noteGroupLabel('2026-03-01', today)).toContain('周日');
  });

  it('日期关系用于历史 / 未来标签与红线显隐', () => {
    expect(dateRelation(today, today)).toBe('today');
    expect(dateRelation('2026-03-03', today)).toBe('past');
    expect(dateRelation('2026-03-05', today)).toBe('future');
  });
});
