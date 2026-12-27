/**
 * 线性图标（内联 SVG，全部来自 orig-B-topnav.html 的导航图标，
 * 只保留 path 部分并把 stroke 属性放到外层）。
 */
import type { ViewId } from './router';

function svg(inner: string, className = 'tend-ic', strokeWidth = '1.7'): string {
  return (
    `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  );
}

/** 品牌图标：一株幼苗。 */
export const LOGO_ICON = svg(
  '<path d="M12 21V9"/><path d="M12 12.5c0-3.6 2.6-6.5 6-6.5 0 3.6-2.6 6.5-6 6.5z"/>' +
    '<path d="M12 16.5c0-2.8-2-5-4.6-5 0 2.8 2 5 4.6 5z"/>',
  'tend-logo-ic',
);

/** 分组下拉箭头。 */
export const CHEVRON_ICON = svg(
  '<path d="M6 9.5l6 6 6-6"/>',
  'tend-chev',
);

/** 皮肤模式图标。 */
export const SKIN_ICONS: Record<'follow' | 'light' | 'dark', string> = {
  follow: svg(
    '<circle cx="12" cy="12" r="8.4"/><path d="M12 3.6v16.8" /><path d="M12 3.6a8.4 8.4 0 0 1 0 16.8z" fill="currentColor" fill-opacity=".55" stroke="none"/>',
  ),
  light: svg(
    '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.2M12 19v2.2M4.5 4.5l1.6 1.6M17.9 17.9l1.6 1.6M2.8 12H5M19 12h2.2M4.5 19.5l1.6-1.6M17.9 6.1l1.6-1.6"/>',
  ),
  dark: svg('<path d="M20.4 14.6A8.6 8.6 0 0 1 9.4 3.6a8.6 8.6 0 1 0 11 11z"/>'),
};

/** 「探索」菜单里的更新内容说明图标（带星标的文档）。 */
export const RELEASE_NOTES_ICON = svg(
  '<path d="M5 3.8h7.8l3.4 3.4v11.8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/>' +
    '<path d="M12.8 3.8v3.4h3.4"/><path d="M8 12.2h5.2M8 15.8h3.6"/>' +
    '<path d="M18.7 2.6l.95 2.25 2.25.95-2.25.95-.95 2.25-.95-2.25-2.25-.95 2.25-.95z" fill="currentColor" stroke="none"/>',
  'tend-ic',
  '1.85',
);

/** 各视图在导航项里的图标。 */
export const VIEW_ICONS: Record<ViewId, string> = {
  home: svg(
    '<path d="M5 3.6h8.8l5.2 5.2v10.2a1.4 1.4 0 0 1-1.4 1.4H6.4A1.4 1.4 0 0 1 5 19z"/>' +
      '<path d="M13.8 3.6v3.8a1.4 1.4 0 0 0 1.4 1.4H19" />' +
      '<path d="M13.8 3.6l5.2 5.2h-3.8a1.4 1.4 0 0 1-1.4-1.4z" fill="currentColor" stroke="none"/>' +
      '<path d="M8.4 12.6h6.6M8.4 16h4.2"/>',
    'tend-ic',
    '1.85',
  ),
  dashboard: svg(
    '<rect x="3.4" y="3.6" width="7.8" height="16.8" rx="2.6" fill="currentColor" stroke="none"/>' +
      '<rect x="13.2" y="3.6" width="7.4" height="7.4" rx="2.6"/>' +
      '<rect x="13.2" y="13" width="7.4" height="7.4" rx="2.6"/>',
    'tend-ic',
    '1.85',
  ),
  todo: svg(
    '<rect x="3" y="3.4" width="7.2" height="7.2" rx="2.2"/>' +
      '<path d="M4.7 7l1.5 1.5 2.7-3" stroke-width="2.1"/>' +
      '<path d="M12.8 7h8.2"/><rect x="3" y="13.4" width="7.2" height="7.2" rx="2.2"/>' +
      '<path d="M12.8 17h6"/>',
    'tend-ic',
    '1.85',
  ),
  day: svg(
    '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>' +
      '<path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
    'tend-ic',
    '1.85',
  ),
  week: svg(
    '<rect x="3" y="4.8" width="18" height="14.4" rx="3"/>' +
      '<path d="M3 9.2h18M9 9.2v10M15 9.2v10"/>' +
      '<circle cx="12" cy="14.1" r="2" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  month: svg(
    '<path d="M20.2 14.4A8.6 8.6 0 0 1 9.6 3.8a8.6 8.6 0 1 0 10.6 10.6z" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  year: svg(
    '<path d="M13.6 3.75A8.4 8.4 0 0 1 20.25 10.4" />' +
      '<path d="M20.25 13.6A8.4 8.4 0 0 1 13.6 20.25"/>' +
      '<path d="M10.4 20.25A8.4 8.4 0 0 1 3.75 13.6"/>' +
      '<path d="M3.75 10.4A8.4 8.4 0 0 1 10.4 3.75"/>' +
      '<circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  project: svg(
    '<path d="M3.4 18.4V6.6a2.2 2.2 0 0 1 2.2-2.2h3.6l2.1 2.5h7.1a2.2 2.2 0 0 1 2.2 2.2v9.3a2.2 2.2 0 0 1-2.2 2.2H5.6a2.2 2.2 0 0 1-2.2-2.2z"/>' +
      '<path d="M5.6 4.4h3.6l2.1 2.5H3.4V6.6a2.2 2.2 0 0 1 2.2-2.2z" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  recur: svg(
    '<path d="M19.4 12a7.4 7.4 0 0 1-12.6 5.3"/>' +
      '<path d="M4.6 12A7.4 7.4 0 0 1 17.2 6.7"/>' +
      '<path d="M17.4 3.6v3.4h-3.4"/><path d="M6.6 20.4V17h3.4"/>' +
      '<circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  table: svg(
    '<rect x="3.4" y="4.6" width="17.2" height="14.8" rx="3"/>' +
      '<path d="M3.6 9.2h16.8"/>' +
      '<path d="M3.4 7.6a3 3 0 0 1 3-3h11.2a3 3 0 0 1 3 3v1.6H3.4z" fill="currentColor" stroke="none"/>' +
      '<path d="M9.2 9.2v10.2M9.2 14.2h11.4"/>',
    'tend-ic',
    '1.85',
  ),
  gantt: svg(
    '<path d="M3.8 3.8v16.4"/>' +
      '<rect x="6.4" y="5.3" width="9.6" height="3.4" rx="1.7" fill="currentColor" stroke="none"/>' +
      '<rect x="9" y="10.3" width="10.6" height="3.4" rx="1.7" fill="currentColor" fill-opacity="0.55" stroke="none"/>' +
      '<rect x="6.4" y="15.3" width="7.2" height="3.4" rx="1.7" fill="currentColor" fill-opacity="0.3" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  calendar: svg(
    '<rect x="3.4" y="5" width="17.2" height="15.4" rx="3"/>' +
      '<path d="M3.4 9.6h17.2M8 3.2v3.4M16 3.2v3.4"/>' +
      '<rect x="6.5" y="12" width="3.3" height="3.3" rx="1" fill="currentColor" stroke="none"/>' +
      '<path d="M12.6 13.6h.01M16.4 13.6h.01M8.2 17.4h.01M12.6 17.4h.01M16.4 17.4h.01"/>',
    'tend-ic',
    '1.85',
  ),
  timeline: svg(
    '<path d="M3.6 6.6h16.8M3.6 12h16.8M3.6 17.4h16.8" stroke-opacity="0.5"/>' +
      '<circle cx="7.6" cy="6.6" r="2" fill="currentColor" stroke="none"/>' +
      '<circle cx="15.4" cy="12" r="2" fill="currentColor" stroke="none"/>' +
      '<circle cx="10.2" cy="17.4" r="2" fill="currentColor" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
  life: svg(
    '<rect x="3.60" y="3.60" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.2" stroke="none"/>' +
      '<rect x="9.50" y="3.60" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.48" stroke="none"/>' +
      '<rect x="15.40" y="3.60" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.3" stroke="none"/>' +
      '<rect x="3.60" y="9.50" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.66" stroke="none"/>' +
      '<rect x="9.50" y="9.50" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.2" stroke="none"/>' +
      '<rect x="15.40" y="9.50" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="1" stroke="none"/>' +
      '<rect x="3.60" y="15.40" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.36" stroke="none"/>' +
      '<rect x="9.50" y="15.40" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.82" stroke="none"/>' +
      '<rect x="15.40" y="15.40" width="5" height="5" rx="1.6" fill="currentColor" fill-opacity="0.5" stroke="none"/>',
    'tend-ic',
    '1.85',
  ),
};
