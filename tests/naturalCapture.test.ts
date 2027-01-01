import { describe, expect, it } from 'vitest';
import {
  composeNaturalCapture,
  formatCaptureDuration,
  highlightCaptureSegments,
  parseNaturalCapture,
  removeCaptureToken,
} from '../src/model/naturalCapture';
import { parseTaskLine } from '../src/storage/taskLine';

const TODAY = '2026-03-04';

describe('naturalCapture：自然语言解析与高亮', () => {
  it('解析示例短句：日期 / 时间 / 象限 / 标签 / 项目 / 估时', () => {
    const result = parseNaturalCapture(
      '明天 14:30 完成 0.8 发布评审 #Tend @司库产品 P1 45m',
      { today: TODAY },
    );
    expect(result.fields.title).toBe('完成 0.8 发布评审');
    expect(result.fields.scheduledDate).toBe('2026-03-05');
    expect(result.fields.time).toBe('14:30');
    expect(result.fields.quadrant).toBe('Q1');
    expect(result.fields.tags).toEqual(['Tend']);
    expect(result.fields.project).toBe('司库产品');
    expect(result.fields.estimatedMinutes).toBe(45);
    expect(result.tokens.map((token) => token.type)).toEqual([
      'date',
      'time',
      'tag',
      'project',
      'quad',
      'estimate',
    ]);
  });

  it('绝不让钟点时间进入日期 / 估时字段', () => {
    const result = parseNaturalCapture('明天 14:30 评审 1.5h', { today: TODAY });
    expect(result.fields.scheduledDate).toBe('2026-03-05');
    expect(result.fields.estimatedMinutes).toBe(90);
    expect(result.fields.time).toBe('14:30');
    expect(result.fields.scheduledDate).not.toContain(':');
    expect(String(result.fields.estimatedMinutes)).not.toContain(':');
    const parsedLine = parseTaskLine(
      '- [ ] 评审 ⏱ 90m ⏳ 2026-03-05 📝「14:30」',
    );
    expect(parsedLine.fields.scheduledDate).toBe('2026-03-05');
    expect(parsedLine.fields.estimatedMinutes).toBe(90);
    const timeTokens = parsedLine.tokens.filter(
      (token) => token.kind === 'due' || token.kind === 'scheduled' || token.kind === 'estimate',
    );
    for (const token of timeTokens) expect(token.value).not.toContain(':');
  });

  it('#Q1–#Q4 / #P1–#P4 解析为象限并剥离整个 token，不进入自定义标签', () => {
    const text = '明天 15:30 评审方案 45m #Q1 @验收项目';
    const result = parseNaturalCapture(text, { today: TODAY });
    expect(result.fields.title).toBe('评审方案');
    expect(result.fields.scheduledDate).toBe('2026-03-05');
    expect(result.fields.time).toBe('15:30');
    expect(result.fields.estimatedMinutes).toBe(45);
    expect(result.fields.quadrant).toBe('Q1');
    expect(result.fields.project).toBe('验收项目');
    expect(result.fields.tags).toEqual([]);
    const quadToken = result.tokens.find((token) => token.type === 'quad')!;
    expect(quadToken.raw).toBe('#Q1');
    expect(quadToken.start).toBe(text.indexOf('#Q1'));
    expect(quadToken.end).toBe(text.indexOf('#Q1') + 3);
    expect(text.slice(quadToken.start, quadToken.end)).toBe('#Q1');
    expect(highlightCaptureSegments(text, result)).toContainEqual({ type: 'quad', text: '#Q1' });

    for (const [input, expected] of [
      ['任务 #Q2', 'Q2'],
      ['任务 #q3', 'Q3'],
      ['任务 #P2', 'Q2'],
      ['任务 #p4', 'Q4'],
      ['任务 P3', 'Q3'],
    ] as const) {
      const parsed = parseNaturalCapture(input, { today: TODAY });
      expect(parsed.fields.quadrant, input).toBe(expected);
      expect(parsed.fields.title, input).toBe('任务');
      expect(parsed.fields.tags, input).toEqual([]);
    }
  });

  it('不把 #Q5 / #Q1x / #Project 当作象限', () => {
    for (const input of ['任务 #Q5', '任务 #Q1x', '任务 #Project', '任务 #P0', '任务 #P9']) {
      const parsed = parseNaturalCapture(input, { today: TODAY });
      expect(parsed.fields.quadrant, input).toBeUndefined();
      expect(parsed.tokens.some((token) => token.type === 'quad'), input).toBe(false);
      expect(parsed.fields.title, input).toBe('任务');
    }
  });

  it('高亮片段、移除 token 与结构化反向拼接', () => {
    const text = '明天 14:30 写周报 #工作 @Tend Q2 30m';
    const parsed = parseNaturalCapture(text, { today: TODAY });
    const segments = highlightCaptureSegments(text, parsed);
    expect(segments.filter((segment) => segment.type !== 'text').map((segment) => segment.type)).toEqual([
      'date',
      'time',
      'tag',
      'project',
      'quad',
      'estimate',
    ]);
    const timeToken = parsed.tokens.find((token) => token.type === 'time')!;
    const removed = removeCaptureToken(text, timeToken);
    expect(removed).not.toContain('14:30');
    expect(parseNaturalCapture(removed, { today: TODAY }).fields.time).toBeUndefined();

    const composed = composeNaturalCapture(
      {
        title: '整理反馈',
        scheduledDate: '2026-03-09',
        quadrant: 'Q1',
        project: 'Tend',
        tags: ['设计'],
        estimatedMinutes: 60,
      },
      { today: TODAY },
    );
    expect(composed).toContain('整理反馈');
    expect(composed).toContain('下周一');
    expect(composed).toContain('Q1');
    expect(composed).toContain('@Tend');
    expect(composed).toContain('#设计');
    expect(composed).toContain('1h');
    expect(formatCaptureDuration(90)).toBe('1.5h');
  });
});
