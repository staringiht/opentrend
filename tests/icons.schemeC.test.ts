// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  CHEVRON_ICON,
  LOGO_ICON,
  RELEASE_NOTES_ICON,
  SKIN_ICONS,
  VIEW_ICONS,
} from '../src/icons';
import { createIcon } from '../src/ui/dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 方案 C（圆润锚点）15 枚图标的内部图形，逐字取自 menu-icons-preview.html。 */
const SCHEME_C_VIEW_INNERS: Record<string, string> = {
    'home': "<path d=\"M5 3.6h8.8l5.2 5.2v10.2a1.4 1.4 0 0 1-1.4 1.4H6.4A1.4 1.4 0 0 1 5 19z\"/><path d=\"M13.8 3.6v3.8a1.4 1.4 0 0 0 1.4 1.4H19\" /><path d=\"M13.8 3.6l5.2 5.2h-3.8a1.4 1.4 0 0 1-1.4-1.4z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M8.4 12.6h6.6M8.4 16h4.2\"/>",
    'dashboard': "<rect x=\"3.4\" y=\"3.6\" width=\"7.8\" height=\"16.8\" rx=\"2.6\" fill=\"currentColor\" stroke=\"none\"/><rect x=\"13.2\" y=\"3.6\" width=\"7.4\" height=\"7.4\" rx=\"2.6\"/><rect x=\"13.2\" y=\"13\" width=\"7.4\" height=\"7.4\" rx=\"2.6\"/>",
    'todo': "<rect x=\"3\" y=\"3.4\" width=\"7.2\" height=\"7.2\" rx=\"2.2\"/><path d=\"M4.7 7l1.5 1.5 2.7-3\" stroke-width=\"2.1\"/><path d=\"M12.8 7h8.2\"/><rect x=\"3\" y=\"13.4\" width=\"7.2\" height=\"7.2\" rx=\"2.2\"/><path d=\"M12.8 17h6\"/>",
    'day': "<circle cx=\"12\" cy=\"12\" r=\"4\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4\"/>",
    'week': "<rect x=\"3\" y=\"4.8\" width=\"18\" height=\"14.4\" rx=\"3\"/><path d=\"M3 9.2h18M9 9.2v10M15 9.2v10\"/><circle cx=\"12\" cy=\"14.1\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/>",
    'month': "<path d=\"M20.2 14.4A8.6 8.6 0 0 1 9.6 3.8a8.6 8.6 0 1 0 10.6 10.6z\" fill=\"currentColor\" stroke=\"none\"/>",
    'year': "<path d=\"M13.6 3.75A8.4 8.4 0 0 1 20.25 10.4\" /><path d=\"M20.25 13.6A8.4 8.4 0 0 1 13.6 20.25\"/><path d=\"M10.4 20.25A8.4 8.4 0 0 1 3.75 13.6\"/><path d=\"M3.75 10.4A8.4 8.4 0 0 1 10.4 3.75\"/><circle cx=\"12\" cy=\"12\" r=\"2.5\" fill=\"currentColor\" stroke=\"none\"/>",
    'table': "<rect x=\"3.4\" y=\"4.6\" width=\"17.2\" height=\"14.8\" rx=\"3\"/><path d=\"M3.6 9.2h16.8\"/><path d=\"M3.4 7.6a3 3 0 0 1 3-3h11.2a3 3 0 0 1 3 3v1.6H3.4z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M9.2 9.2v10.2M9.2 14.2h11.4\"/>",
    'project': "<path d=\"M3.4 18.4V6.6a2.2 2.2 0 0 1 2.2-2.2h3.6l2.1 2.5h7.1a2.2 2.2 0 0 1 2.2 2.2v9.3a2.2 2.2 0 0 1-2.2 2.2H5.6a2.2 2.2 0 0 1-2.2-2.2z\"/><path d=\"M5.6 4.4h3.6l2.1 2.5H3.4V6.6a2.2 2.2 0 0 1 2.2-2.2z\" fill=\"currentColor\" stroke=\"none\"/>",
    'recur': "<path d=\"M19.4 12a7.4 7.4 0 0 1-12.6 5.3\"/><path d=\"M4.6 12A7.4 7.4 0 0 1 17.2 6.7\"/><path d=\"M17.4 3.6v3.4h-3.4\"/><path d=\"M6.6 20.4V17h3.4\"/><circle cx=\"12\" cy=\"12\" r=\"1.9\" fill=\"currentColor\" stroke=\"none\"/>",
    'gantt': "<path d=\"M3.8 3.8v16.4\"/><rect x=\"6.4\" y=\"5.3\" width=\"9.6\" height=\"3.4\" rx=\"1.7\" fill=\"currentColor\" stroke=\"none\"/><rect x=\"9\" y=\"10.3\" width=\"10.6\" height=\"3.4\" rx=\"1.7\" fill=\"currentColor\" fill-opacity=\"0.55\" stroke=\"none\"/><rect x=\"6.4\" y=\"15.3\" width=\"7.2\" height=\"3.4\" rx=\"1.7\" fill=\"currentColor\" fill-opacity=\"0.3\" stroke=\"none\"/>",
    'calendar': "<rect x=\"3.4\" y=\"5\" width=\"17.2\" height=\"15.4\" rx=\"3\"/><path d=\"M3.4 9.6h17.2M8 3.2v3.4M16 3.2v3.4\"/><rect x=\"6.5\" y=\"12\" width=\"3.3\" height=\"3.3\" rx=\"1\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M12.6 13.6h.01M16.4 13.6h.01M8.2 17.4h.01M12.6 17.4h.01M16.4 17.4h.01\"/>",
    'timeline': "<path d=\"M3.6 6.6h16.8M3.6 12h16.8M3.6 17.4h16.8\" stroke-opacity=\"0.5\"/><circle cx=\"7.6\" cy=\"6.6\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"15.4\" cy=\"12\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"10.2\" cy=\"17.4\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/>",
    'life': "<rect x=\"3.60\" y=\"3.60\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.2\" stroke=\"none\"/><rect x=\"9.50\" y=\"3.60\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.48\" stroke=\"none\"/><rect x=\"15.40\" y=\"3.60\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.3\" stroke=\"none\"/><rect x=\"3.60\" y=\"9.50\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.66\" stroke=\"none\"/><rect x=\"9.50\" y=\"9.50\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.2\" stroke=\"none\"/><rect x=\"15.40\" y=\"9.50\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"1\" stroke=\"none\"/><rect x=\"3.60\" y=\"15.40\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.36\" stroke=\"none\"/><rect x=\"9.50\" y=\"15.40\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.82\" stroke=\"none\"/><rect x=\"15.40\" y=\"15.40\" width=\"5\" height=\"5\" rx=\"1.6\" fill=\"currentColor\" fill-opacity=\"0.5\" stroke=\"none\"/>",
};
const SCHEME_C_RELEASE_NOTES_INNER = "<path d=\"M5 3.8h7.8l3.4 3.4v11.8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z\"/><path d=\"M12.8 3.8v3.4h3.4\"/><path d=\"M8 12.2h5.2M8 15.8h3.6\"/><path d=\"M18.7 2.6l.95 2.25 2.25.95-2.25.95-.95 2.25-.95-2.25-2.25-.95 2.25-.95z\" fill=\"currentColor\" stroke=\"none\"/>";

const SCHEME_C_ICONS: Array<[string, string]> = [
  ['home', VIEW_ICONS.home],
  ['dashboard', VIEW_ICONS.dashboard],
  ['todo', VIEW_ICONS.todo],
  ['day', VIEW_ICONS.day],
  ['week', VIEW_ICONS.week],
  ['month', VIEW_ICONS.month],
  ['year', VIEW_ICONS.year],
  ['table', VIEW_ICONS.table],
  ['project', VIEW_ICONS.project],
  ['recur', VIEW_ICONS.recur],
  ['gantt', VIEW_ICONS.gantt],
  ['calendar', VIEW_ICONS.calendar],
  ['timeline', VIEW_ICONS.timeline],
  ['life', VIEW_ICONS.life],
  ['releaseNotes', RELEASE_NOTES_ICON],
];

function openingTag(icon: string): string {
  const match = /^<svg\b[^>]*>/.exec(icon);
  expect(match).not.toBeNull();
  return match![0];
}

function innerOf(icon: string): string {
  const match = /^<svg\b[^>]*>([\s\S]*)<\/svg>$/.exec(icon);
  expect(match).not.toBeNull();
  return match![1];
}

describe('菜单图标（方案 C · 圆润锚点）', () => {
  it('VIEW_ICONS 覆盖全部 14 个视图，加更新说明共 15 枚', () => {
    expect(Object.keys(VIEW_ICONS).sort()).toEqual(Object.keys(SCHEME_C_VIEW_INNERS).sort());
    expect(SCHEME_C_ICONS).toHaveLength(15);
  });

  it.each(SCHEME_C_ICONS)('%s 的根节点属性、命名空间与线宽符合方案 C', (_key, icon) => {
    expect(icon).toMatch(/^<svg\b[\s\S]*<\/svg>$/);

    const open = openingTag(icon);
    expect(open).toContain('class="tend-ic"');
    expect(open).toContain('viewBox="0 0 24 24"');
    expect(open).toContain('fill="none"');
    expect(open).toContain('stroke="currentColor"');
    expect(open).toContain('stroke-width="1.85"');
    expect(open).toContain('stroke-linecap="round"');
    expect(open).toContain('stroke-linejoin="round"');
    expect(open).toContain('aria-hidden="true"');

    const node = createIcon(icon);
    expect(node).not.toBeNull();
    expect(node!.localName).toBe('svg');
    expect(node!.namespaceURI).toBe(SVG_NS);
    expect(node!.getAttribute('xmlns')).toBe(SVG_NS);
    expect(node!.getAttribute('class')).toBe('tend-ic');
    expect(node!.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(node!.getAttribute('aria-hidden')).toBe('true');
    expect(node!.getAttribute('stroke-width')).toBe('1.85');
  });

  it.each(SCHEME_C_ICONS)('%s 不含硬编码颜色，只允许 currentColor / none', (_key, icon) => {
    expect(icon).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(icon).not.toMatch(/rgba?\(/i);
    expect(icon).not.toMatch(/hsla?\(/i);
    for (const match of icon.matchAll(/(?:fill|stroke)="([^"]*)"/g)) {
      expect(['currentColor', 'none']).toContain(match[1]);
    }
  });

  it.each(SCHEME_C_ICONS)('%s 的内部图形与预览 HTML 中的方案 C 逐字一致', (key, icon) => {
    const expected = key === 'releaseNotes'
      ? SCHEME_C_RELEASE_NOTES_INNER
      : SCHEME_C_VIEW_INNERS[key];
    expect(innerOf(icon)).toBe(expected);
  });

  it('LOGO_ICON / CHEVRON_ICON / SKIN_ICONS 仍保持 stroke-width="1.7"', () => {
    expect(openingTag(LOGO_ICON)).toContain('stroke-width="1.7"');
    expect(openingTag(CHEVRON_ICON)).toContain('stroke-width="1.7"');
    for (const skin of Object.values(SKIN_ICONS)) {
      expect(openingTag(skin)).toContain('stroke-width="1.7"');
    }
  });
});
