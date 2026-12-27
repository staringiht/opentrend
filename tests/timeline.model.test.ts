import { describe, expect, it } from 'vitest';
import {
  buildTempoStats,
  buildTimelineRows,
  buildTracks,
  centerXForTrack,
  collectTimelineItems,
  filterTimelineItems,
  formatMonthDay,
  itemTrackIds,
  maxTracksForWidth,
  resolveTrackSelection,
  selectRangeItems,
  tempoAxisDates,
  timelineGroupKey,
  todayInsertIndex,
  trackIndicesForItem,
  tracksWidthFor,
  type ContentTypeFilter,
  type TimelineItem,
} from '../src/model/timeline';
import type { Goal, Note, Project, Task } from '../src/model/types';

function task(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    filePath: 'Tend/收件箱.md',
    raw: `- [ ] ${overrides.title}`,
    line: 0,
    status: 'open',
    tags: [],
    ...overrides,
  };
}

function note(overrides: Partial<Note> & { id: string }): Note {
  return {
    filePath: `Tend/便签/${overrides.id}.md`,
    content: '便签正文',
    date: '2026-12-22',
    startTime: '09:00',
    durationMinutes: 30,
    ...overrides,
  };
}

function project(overrides: Partial<Project> & { id: string; name: string }): Project {
  return {
    filePath: `Tend/项目/${overrides.name}.md`,
    slug: overrides.name,
    status: 'active',
    ...overrides,
  };
}

function goal(overrides: Partial<Goal> & { id: string; title: string }): Goal {
  return {
    level: 'milestone',
    progress: 0,
    status: 'open',
    ...overrides,
  };
}

const ALL_ON: ContentTypeFilter = {
  done: true,
  planned: true,
  milestone: true,
  note: true,
};

const PROJECTS: Project[] = [
  project({
    id: 'Tend/项目/发布计划.md',
    name: '发布计划',
    slug: '发布计划',
    startDate: '2026-11-01',
    endDate: '2026-12-31',
  }),
  project({
    id: 'Tend/项目/阅读.md',
    name: '阅读',
    slug: '阅读',
  }),
];

function sampleCollections() {
  const tasks: Task[] = [
    task({
      id: 't1',
      title: '已完成任务',
      status: 'done',
      completedAt: '2026-12-20',
      dueDate: '2026-12-18',
      projectId: '发布计划',
      taskType: 'work',
      quadrant: 'Q1',
      tags: ['深度工作', '复盘'],
    }),
    task({
      id: 't2',
      title: '计划任务',
      scheduledDate: '2026-12-21',
      projectId: '阅读',
      quadrant: 'Q2',
      tags: ['阅读'],
    }),
    task({
      id: 't3',
      title: '里程碑任务',
      dueDate: '2026-12-25',
      projectId: '发布计划',
      taskType: 'work',
      quadrant: 'Q3',
      tags: ['里程碑', '复盘'],
    }),
  ];
  const goals: Goal[] = [
    goal({
      id: 'Tend/目标/发布目标.md',
      title: '发布目标里程碑',
      projectId: '发布计划',
      targetDate: '2026-12-30',
    }),
    goal({
      id: 'Tend/目标/年度目标.md',
      title: '年度目标',
      level: 'year',
      targetDate: '2026-12-31',
    }),
  ];
  const notes: Note[] = [
    note({ id: 'n1', content: '年末盘点', date: '2026-12-22' }),
  ];
  return { tasks, projects: PROJECTS, goals, notes };
}

describe('timeline model：数据转换与 4 类内容筛选', () => {
  it('聚合任务 / 里程碑任务 / Goal 里程碑 / 便签，日期按各类型回退顺序', () => {
    const tasks: Task[] = [
      task({
        id: 'done',
        title: '完成任务',
        status: 'done',
        updatedAt: '2026-12-19',
      }),
      task({
        id: 'planned',
        title: '计划任务',
        startDate: '2026-12-18',
      }),
      task({
        id: 'ms-task',
        title: '任务里程碑',
        status: 'done',
        completedAt: '2026-12-17',
        tags: ['#milestone'],
      }),
      task({
        id: 'done-ms',
        title: '已完成里程碑',
        status: 'done',
        dueDate: '2026-12-16',
        tags: ['里程碑'],
      }),
      task({
        id: 'no-date',
        title: '没有日期',
      }),
    ];
    const goals: Goal[] = [
      goal({ id: 'g1', title: '目标里程碑', targetDate: '2026-12-15' }),
      goal({ id: 'g2', title: '非里程碑目标', level: 'month', targetDate: '2026-12-14' }),
      goal({ id: 'g3', title: '无日期里程碑' }),
    ];
    const notes: Note[] = [
      note({ id: 'note1', content: '便签一', date: '2026-12-13' }),
      note({ id: 'note2', content: '便签二', date: '', updatedAt: '2026-12-12' }),
      note({ id: 'note3', content: '便签三', date: '', createdAt: '2026-12-11' }),
    ];

    const items = collectTimelineItems({ tasks, projects: PROJECTS, goals, notes });
    const byTitle = new Map(items.map((item) => [item.title, item]));

    expect(byTitle.get('完成任务')?.kind).toBe('done');
    expect(byTitle.get('完成任务')?.date).toBe('2026-12-19');
    expect(byTitle.get('计划任务')?.kind).toBe('planned');
    expect(byTitle.get('计划任务')?.date).toBe('2026-12-18');
    expect(byTitle.get('任务里程碑')?.kind).toBe('milestone');
    expect(byTitle.get('任务里程碑')?.date).toBe('2026-12-17');
    expect(byTitle.get('已完成里程碑')?.kind).toBe('milestone');
    expect(byTitle.get('已完成里程碑')?.date).toBe('2026-12-16');
    expect(byTitle.get('没有日期')).toBeUndefined();
    expect(byTitle.get('目标里程碑')?.source).toBe('goal');
    expect(byTitle.get('目标里程碑')?.filePath).toBe('g1');
    expect(byTitle.get('非里程碑目标')).toBeUndefined();
    expect(byTitle.get('无日期里程碑')).toBeUndefined();
    expect(byTitle.get('便签一')?.kind).toBe('note');
    expect(byTitle.get('便签一')?.date).toBe('2026-12-13');
    expect(byTitle.get('便签一')?.filePath).toBe('Tend/便签/note1.md');
    expect(byTitle.get('便签二')?.date).toBe('2026-12-12');
    expect(byTitle.get('便签三')?.date).toBe('2026-12-11');

    const noteDates = items
      .filter((item) => item.source === 'note')
      .map((item) => item.date)
      .sort();
    expect(noteDates).toEqual(['2026-12-11', '2026-12-12', '2026-12-13']);
  });

  it('4 类内容可独立开关；里程碑任务不重复出现在 done / planned', () => {
    const items = collectTimelineItems(sampleCollections());
    expect(new Set(items.map((item) => item.kind))).toEqual(
      new Set(['done', 'planned', 'milestone', 'note']),
    );

    const only = (kind: keyof ContentTypeFilter): TimelineItem[] =>
      filterTimelineItems(items, {
        ...ALL_ON,
        done: kind === 'done',
        planned: kind === 'planned',
        milestone: kind === 'milestone',
        note: kind === 'note',
      });

    expect(only('done').every((item) => item.kind === 'done')).toBe(true);
    expect(only('planned').every((item) => item.kind === 'planned')).toBe(true);
    const milestones = only('milestone');
    expect(milestones.some((item) => item.source === 'task')).toBe(true);
    expect(milestones.some((item) => item.source === 'goal')).toBe(true);
    expect(only('note').every((item) => item.kind === 'note')).toBe(true);
    expect(filterTimelineItems(items, ALL_ON)).toHaveLength(items.length);
  });
});

describe('timeline model：4 种维度分轨与多标签跨轨', () => {
  it('project 维度按事件数排序，含未归属轨与项目活跃区间带', () => {
    const items = collectTimelineItems(sampleCollections());
    const tracks = buildTracks('project', items, PROJECTS);
    const ids = tracks.map((track) => track.id);
    expect(ids[0]).toBe('p:Tend/项目/发布计划.md');
    expect(ids).toContain('p:__none__');
    expect(ids).toContain('p:Tend/项目/阅读.md');

    const release = tracks.find((track) => track.id === 'p:Tend/项目/发布计划.md')!;
    expect(release.band).toBe(true);
    expect(release.startDate).toBe('2026-11-01');
    expect(release.endDate).toBe('2026-12-31');
    expect(release.count).toBeGreaterThanOrEqual(3);
    expect(release.colorIndex).toBe(0);

    const reading = tracks.find((track) => track.id === 'p:Tend/项目/阅读.md')!;
    expect(reading.band).toBe(false);

    const untracked = tracks.find((track) => track.id === 'p:__none__')!;
    expect(untracked.name).toBe('未归属');

    const done = items.find((item) => item.title === '已完成任务')!;
    expect(itemTrackIds(done, 'project', PROJECTS)).toEqual(['p:Tend/项目/发布计划.md']);
  });

  it('tag 维度单条多标签返回多个 trackIndices，可画跨轨连线', () => {
    const items = collectTimelineItems(sampleCollections());
    const tracks = buildTracks('tag', items, PROJECTS);
    const tagIds = tracks.map((track) => track.id);
    expect(tagIds).toContain('t:深度工作');
    expect(tagIds).toContain('t:复盘');
    expect(tagIds).toContain('t:阅读');
    expect(tagIds).toContain('t:里程碑');

    const tagged = items.find((item) => item.title === '已完成任务')!;
    const indices = trackIndicesForItem(tagged, 'tag', tracks, PROJECTS);
    expect(indices).toHaveLength(2);
    expect(new Set(indices).size).toBe(2);
    expect(itemTrackIds(tagged, 'tag', PROJECTS).sort()).toEqual(['t:复盘', 't:深度工作']);

    const untagged = collectTimelineItems({ notes: [note({ id: 'x' })] });
    const untaggedTracks = buildTracks('tag', untagged, []);
    expect(untaggedTracks.some((track) => track.id === 't:__untagged__')).toBe(true);
  });

  it('type 维度按 task.taskType 分轨，无类型归入未分类轨', () => {
    const items = collectTimelineItems(sampleCollections());
    const tracks = buildTracks('type', items, PROJECTS);
    expect(tracks.map((track) => track.id).sort()).toEqual(['k:__none__', 'k:work']);
    const work = tracks.find((track) => track.id === 'k:work')!;
    expect(work.name).toBe('work');
    expect(work.count).toBe(2);
    const noType = tracks.find((track) => track.id === 'k:__none__')!;
    expect(noType.name).toBe('未分类');
  });

  it('quadrant 维度固定 Q1–Q4，并给未设象限生成未设轨', () => {
    const items = collectTimelineItems(sampleCollections());
    const tracks = buildTracks('quadrant', items, PROJECTS);
    const ids = tracks.map((track) => track.id);
    expect(ids).toEqual(['q:Q1', 'q:Q2', 'q:Q3', 'q:Q4', 'q:__none__']);
    expect(tracks[0].name).toContain('Q1');
    expect(tracks[4].name).toBe('未设象限');
    expect(tracks[3].count).toBe(0);
    expect(tracks[4].count).toBe(2);
  });

  it('默认选中与窄屏 4 轨上限、几何常量符合原型', () => {
    const items = collectTimelineItems(sampleCollections());
    const tracks = buildTracks('project', items, PROJECTS);
    expect(resolveTrackSelection(tracks, undefined, 4)).toEqual(
      tracks.slice(0, 4).map((track) => track.id),
    );
    expect(resolveTrackSelection(tracks, ['missing', 'p:__none__'], 4)).toEqual(['p:__none__']);
    expect(maxTracksForWidth(719)).toBe(4);
    expect(maxTracksForWidth(720)).toBe(8);
    expect(tracksWidthFor(8)).toBe(204);
    expect(tracksWidthFor(4)).toBe(108);
    expect(centerXForTrack(0)).toBe(18);
    expect(centerXForTrack(7)).toBe(186);
  });
});

describe('timeline model：日期分桶、折叠 +N 与展开', () => {
  it('最新在上、空日不占高度、带日期间隔与今天插入位置', () => {
    const base = { projectId: '阅读', tags: [] as string[] };
    const items = collectTimelineItems({
      tasks: [
        task({ id: 'a', title: 'A', scheduledDate: '2026-12-22', ...base }),
        task({ id: 'b', title: 'B', scheduledDate: '2026-12-20', ...base }),
        task({ id: 'c', title: 'C', scheduledDate: '2026-12-10', ...base }),
      ],
    });
    const tracks = buildTracks('project', items, PROJECTS);
    const rows = buildTimelineRows(items, {
      dimension: 'project',
      projects: PROJECTS,
      tracks,
    });
    expect(rows.map((row) => row.date)).toEqual(['2026-12-22', '2026-12-20', '2026-12-10']);
    expect(rows.map((row) => row.gapDays)).toEqual([0, 2, 10]);
    expect(rows[0].showMonth).toBe(true);
    expect(rows[1].showMonth).toBe(false);
    expect(rows[0].height).toBeLessThanOrEqual(rows[2].height);
    expect(todayInsertIndex(rows, '2026-12-21')).toBe(1);
    expect(todayInsertIndex(rows, '2026-12-23')).toBe(0);
    expect(todayInsertIndex(rows, '2026-12-01')).toBe(3);
  });

  it('同日同轨超过 2 条折成 +N 徽章，点击展开后显示全部；不同轨不合并', () => {
    const tasks: Task[] = [
      task({ id: '1', title: '一', scheduledDate: '2026-12-22', projectId: '阅读' }),
      task({ id: '2', title: '二', scheduledDate: '2026-12-22', projectId: '阅读' }),
      task({ id: '3', title: '三', scheduledDate: '2026-12-22', projectId: '阅读' }),
      task({ id: '4', title: '四', scheduledDate: '2026-12-22', projectId: '发布计划' }),
    ];
    const items = collectTimelineItems({ tasks, projects: PROJECTS });
    const tracks = buildTracks('project', items, PROJECTS);
    const collapsed = buildTimelineRows(items, {
      dimension: 'project',
      projects: PROJECTS,
      tracks,
    });
    const row = collapsed[0];
    const eventSlots = row.slots.filter((slot) => slot.kind === 'event');
    const moreSlots = row.slots.filter((slot) => slot.kind === 'more');
    expect(eventSlots).toHaveLength(3);
    expect(moreSlots).toHaveLength(1);
    expect(moreSlots[0].hiddenCount).toBe(1);
    expect(moreSlots[0].expanded).toBe(false);
    expect(moreSlots[0].groupKey).toBe(timelineGroupKey('2026-12-22', 'p:Tend/项目/阅读.md'));

    const expanded = buildTimelineRows(items, {
      dimension: 'project',
      projects: PROJECTS,
      tracks,
      expanded: new Set([timelineGroupKey('2026-12-22', 'p:Tend/项目/阅读.md')]),
    });
    expect(expanded[0].slots.filter((slot) => slot.kind === 'event')).toHaveLength(4);
    const moreExpanded = expanded[0].slots.find((slot) => slot.kind === 'more')!;
    expect(moreExpanded.expanded).toBe(true);
    expect(moreExpanded.hiddenCount).toBe(0);
  });

  it('同一天多轨圆点：trackIndices 保留多标签顺序并支持单列布局', () => {
    const items = collectTimelineItems({
      tasks: [
        task({
          id: 'multi',
          title: '多标签',
          scheduledDate: '2026-12-22',
          tags: ['alpha', 'beta'],
        }),
      ],
    });
    const tracks = buildTracks('tag', items, []);
    const rows = buildTimelineRows(items, {
      dimension: 'tag',
      tracks: tracks.slice(0, 2),
      singleColumn: true,
    });
    const event = rows[0].slots[0].event!;
    expect(event.trackIndices).toHaveLength(2);
    expect(rows[0].slots[0].column).toBe(0);
  });
});

describe('timeline model：范围过滤、分页与近 60 天节奏', () => {
  it('近 30 天保留未来与范围内条目，更早条目按批加载', () => {
    const tasks: Task[] = [];
    tasks.push(task({ id: 'future', title: '未来', scheduledDate: '2027-01-05' }));
    tasks.push(task({ id: 'recent', title: '近', scheduledDate: '2026-12-10' }));
    for (let day = 1; day <= 14; day += 1) {
      const month = day <= 14 ? '11' : '12';
      const date = `2026-${month}-${String(day).padStart(2, '0')}`;
      tasks.push(task({ id: `old${day}`, title: `旧${day}`, scheduledDate: date }));
    }
    const items = collectTimelineItems({ tasks });
    const first = selectRangeItems(items, '2026-12-22', '30', 0);
    expect(first.visible.map((item) => item.title)).toEqual(['未来', '近']);
    expect(first.olderPool).toHaveLength(14);
    expect(first.olderPool[0].date > first.olderPool[13].date).toBe(true);
    expect(first.revealedOlder).toBe(0);
    expect(first.olderRemaining).toBe(14);

    const second = selectRangeItems(items, '2026-12-22', '30', 1);
    expect(second.revealedOlder).toBe(12);
    expect(second.olderRemaining).toBe(2);
    expect(second.visible).toHaveLength(14);

    const third = selectRangeItems(items, '2026-12-22', '30', 2);
    expect(third.revealedOlder).toBe(14);
    expect(third.olderRemaining).toBe(0);
    expect(third.visible).toHaveLength(16);

    const all = selectRangeItems(items, '2026-12-22', 'all', 0);
    expect(all.visible).toHaveLength(16);
    expect(all.olderRemaining).toBe(0);
  });

  it('近 60 天节奏按轨道色堆叠统计，起点与今天轴刻度正确', () => {
    const today = '2026-12-22';
    const tasks: Task[] = [
      task({ id: 'a', title: '今天A', scheduledDate: today, projectId: '阅读' }),
      task({ id: 'b', title: '今天B', scheduledDate: today, projectId: '阅读' }),
      task({ id: 'c', title: '昨天', scheduledDate: '2026-12-21', projectId: '发布计划' }),
      task({ id: 'old', title: '太早', scheduledDate: '2026-10-01', projectId: '发布计划' }),
    ];
    const items = collectTimelineItems({ tasks, projects: PROJECTS });
    const tracks = buildTracks('project', items, PROJECTS);
    const stats = buildTempoStats(items, today, 'project', tracks, PROJECTS);
    expect(stats).toHaveLength(60);
    expect(stats[0].date).toBe('2026-10-24');
    expect(stats[59].date).toBe(today);
    expect(stats[59].isToday).toBe(true);
    expect(stats[59].total).toBe(2);
    expect(stats[59].segments).toHaveLength(1);
    expect(stats[59].segments[0].count).toBe(2);
    expect(stats[58].total).toBe(1);
    expect(stats[58].segments[0].trackId).toBe('p:Tend/项目/发布计划.md');

    const axis = tempoAxisDates(today);
    expect(axis).toHaveLength(5);
    expect(axis[0]).toBe('2026-10-24');
    expect(axis[4]).toBe(today);
    expect(formatMonthDay('2026-12-22')).toBe('12/22');
  });
});
