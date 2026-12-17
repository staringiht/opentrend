import { describe, expect, it } from 'vitest';
import {
  GANTT_DAY_COUNT,
  GANTT_LOOKBACK_DAYS,
  buildGanttDays,
  buildGanttGroups,
  buildGanttMarker,
} from '../src/model/gantt';
import type { Project, Task } from '../src/model/types';

const TODAY = '2026-12-15';

function task(partial: Partial<Task> & { id: string }): Task {
  return {
    filePath: 'Tend/任务/发布计划.md',
    raw: '- [ ] x',
    line: 0,
    title: partial.id,
    status: 'open',
    tags: [],
    ...partial,
  };
}

const PROJECTS: Project[] = [
  {
    id: 'Tend/项目/发布计划.md',
    filePath: 'Tend/项目/发布计划.md',
    name: '发布计划',
    slug: '发布计划',
    status: 'active',
  },
];

describe('甘特图模型 · 日期窗口', () => {
  it('21 天窗口从今天往前 7 天开始，今天落在窗口内', () => {
    const days = buildGanttDays(TODAY);
    expect(days).toHaveLength(GANTT_DAY_COUNT);
    expect(GANTT_DAY_COUNT).toBe(21);
    expect(GANTT_LOOKBACK_DAYS).toBe(7);
    expect(days[0].date).toBe('2026-12-08');
    expect(days[20].date).toBe('2026-12-28');
    const today = days.find((day) => day.isToday)!;
    expect(today.date).toBe(TODAY);
    expect(today).toMatchObject({ month: 12, day: 15, weekday: 2, weekend: false });
    expect(days[5].weekend).toBe(true); // 2026-12-13 周日
    expect(days[6].weekend).toBe(false); // 2026-12-14 周一
  });
});

describe('甘特图模型 · 条与菱形', () => {
  const days = buildGanttDays(TODAY);

  it('计划日与截止日都有时画从计划日到截止日的条', () => {
    const marker = buildGanttMarker(
      task({ id: 'a', scheduledDate: '2026-12-15', dueDate: '2026-12-18' }),
      days,
    )!;
    expect(marker.shape).toBe('bar');
    expect(marker.startIndex).toBe(7);
    expect(marker.endIndex).toBe(10);
    expect(marker.leftPct).toBeCloseTo((7 / 21) * 100, 5);
    expect(marker.widthPct).toBeCloseTo((4 / 21) * 100, 5);
  });

  it('截止日早于计划日时仍覆盖两端的最小到最大区间，不产生负宽度', () => {
    const marker = buildGanttMarker(
      task({ id: 'a', scheduledDate: '2026-12-18', dueDate: '2026-12-15' }),
      days,
    )!;
    expect(marker.shape).toBe('bar');
    expect(marker.startIndex).toBe(7);
    expect(marker.endIndex).toBe(10);
    expect(marker.widthPct).toBeGreaterThan(0);
  });

  it('只有计划日或只有截止日时画菱形', () => {
    const onlyScheduled = buildGanttMarker(
      task({ id: 's', scheduledDate: '2026-12-16' }),
      days,
    )!;
    expect(onlyScheduled.shape).toBe('diamond');
    expect(onlyScheduled.startIndex).toBe(8);
    expect(onlyScheduled.endIndex).toBe(8);
    expect(onlyScheduled.leftPct).toBeCloseTo((8.5 / 21) * 100, 5);
    expect(onlyScheduled.widthPct).toBe(0);

    const onlyDue = buildGanttMarker(task({ id: 'd', dueDate: '2026-12-20' }), days)!;
    expect(onlyDue.shape).toBe('diamond');
    expect(onlyDue.startIndex).toBe(12);
    expect(onlyDue.endIndex).toBe(12);
  });

  it('两端都没有时不生成占位，也不读取 startDate 作为新开始日', () => {
    expect(buildGanttMarker(task({ id: 'none' }), days)).toBeNull();
    expect(
      buildGanttMarker(task({ id: 'startOnly', startDate: '2026-12-16' }), days),
    ).toBeNull();
  });

  it('两端超出窗口时夹在窗口边缘，仍是有效条', () => {
    const marker = buildGanttMarker(
      task({ id: 'wide', scheduledDate: '2026-11-01', dueDate: '2027-01-30' }),
      days,
    )!;
    expect(marker.shape).toBe('bar');
    expect(marker.startIndex).toBe(0);
    expect(marker.endIndex).toBe(20);
    expect(marker.leftPct).toBe(0);
    expect(marker.widthPct).toBe(100);
  });
});

describe('甘特图模型 · 按项目分组', () => {
  it('只含未完成任务，按项目名分组，无项目排最后', () => {
    const days = buildGanttDays(TODAY);
    const groups = buildGanttGroups(
      [
        task({ id: 'done', status: 'done', projectId: '发布计划' }),
        task({ id: 'b', projectId: '发布计划', scheduledDate: '2026-12-16', dueDate: '2026-12-18' }),
        task({ id: 'none', dueDate: '2026-12-20' }),
      ],
      PROJECTS,
      days,
    );
    expect(groups.map((g) => g.label)).toEqual(['发布计划', '']);
    expect(groups[0].tasks.map((row) => row.task.id)).toEqual(['b']);
    expect(groups[0].tasks[0].marker?.shape).toBe('bar');
    expect(groups[1].tasks.map((row) => row.task.id)).toEqual(['none']);
    expect(groups[1].tasks[0].marker?.shape).toBe('diamond');
  });
});
