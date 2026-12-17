import { describe, expect, it } from 'vitest';
import {
  LEGACY_TASK_COLOR_HEX,
  TASK_COLOR_ACCENTS,
  TASK_COLOR_IDS,
  isTaskColor,
  normalizeTaskColor,
} from '../src/model/types';
import { taskColorHex, taskColorLabel } from '../src/ui/taskAppearance';

describe('taskColor: 四套皮肤强调色 + 自定义取色', () => {
  it('选择器只提供砖红 / 花青 / 青绿 / 湖蓝，不含 classic 与旧四色', () => {
    expect(TASK_COLOR_IDS).toEqual(['official', 'huaqing', 'qingshan', 'daizi']);
    expect(TASK_COLOR_IDS).not.toContain('classic');
    for (const legacy of ['blue', 'red', 'orange', 'gray']) {
      expect(TASK_COLOR_IDS).not.toContain(legacy);
    }
  });

  it('皮肤色浅 / 深强调值按表映射；旧四色固定原色；自定义色返回自身', () => {
    expect(TASK_COLOR_ACCENTS).toEqual({
      official: { light: '#c2410c', dark: '#e08a62' },
      huaqing: { light: '#1f5a86', dark: '#7eadd0' },
      qingshan: { light: '#14665c', dark: '#6fbfb4' },
      daizi: { light: '#3f84a8', dark: '#3f84a8' },
    });
    expect(LEGACY_TASK_COLOR_HEX).toEqual({
      blue: '#3f84a8',
      red: '#e41a1b',
      orange: '#ff7124',
      gray: '#787878',
    });
    for (const skin of TASK_COLOR_IDS) {
      expect(taskColorHex(skin, 'light')).toBe(TASK_COLOR_ACCENTS[skin].light);
      expect(taskColorHex(skin, 'dark')).toBe(TASK_COLOR_ACCENTS[skin].dark);
    }
    expect(taskColorHex('blue')).toBe('#3f84a8');
    expect(taskColorHex('red')).toBe('#e41a1b');
    expect(taskColorHex('orange')).toBe('#ff7124');
    expect(taskColorHex('gray')).toBe('#787878');
    expect(taskColorHex('#AABBCC', 'dark')).toBe('#aabbcc');
    expect(taskColorHex(undefined)).toBeUndefined();
  });

  it('校验与规整：新旧颜色合法，未知文本非法，自定义 hex 统一小写', () => {
    for (const value of ['official', 'huaqing', 'qingshan', 'daizi', 'blue', 'red', 'orange', 'gray', '#aabbcc', '#AABBCC']) {
      expect(isTaskColor(value)).toBe(true);
    }
    for (const value of ['classic', 'purple', '#abc', '#gggggg', '', null, 42]) {
      expect(isTaskColor(value)).toBe(false);
    }
    expect(normalizeTaskColor('#AABBCC')).toBe('#aabbcc');
    expect(normalizeTaskColor('official')).toBe('official');
    expect(normalizeTaskColor('purple')).toBeUndefined();
  });

  it('标签：皮肤名 / 旧色名 / 自定义 hex', () => {
    expect(taskColorLabel('official')).toBe('砖红');
    expect(taskColorLabel('huaqing')).toBe('花青');
    expect(taskColorLabel('qingshan')).toBe('青绿');
    expect(taskColorLabel('daizi')).toBe('湖蓝');
    expect(taskColorLabel('blue')).toBe('蓝色');
    expect(taskColorLabel('red')).toBe('红色');
    expect(taskColorLabel('orange')).toBe('橙色');
    expect(taskColorLabel('gray')).toBe('灰色');
    expect(taskColorLabel('#AABBCC')).toBe('#aabbcc');
  });
});
