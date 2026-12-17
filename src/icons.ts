/**
 * 线性图标（内联 SVG，全部来自 orig-B-topnav.html 的导航图标，
 * 只保留 path 部分并把 stroke 属性放到外层）。
 */
import type { ViewId } from './router';

function svg(inner: string, className = 'tend-ic'): string {
  return (
    `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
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
  '<path d="M6.4 3.8h8.2l3 3v13.4H6.4z"/><path d="M14.6 3.8v3h3"/>' +
    '<path d="M9 11.4h6M9 14.8h4.4"/><path d="M17.6 14.4l.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9z"/>',
);

/** 各视图在导航项里的图标。 */
export const VIEW_ICONS: Record<ViewId, string> = {
  home: svg(
    '<rect x="4.2" y="3.4" width="15.6" height="17.2" rx="3.4" fill="currentColor" fill-opacity=".10"/>' +
      '<path d="M8 8.2h8M8 12h8M8 15.8h4.6"/>',
  ),
  dashboard: svg(
    '<rect x="3.4" y="4.6" width="7.4" height="6.2" rx="1.8" fill="currentColor" fill-opacity=".16"/>' +
      '<rect x="13.2" y="4.6" width="7.4" height="6.2" rx="1.8"/>' +
      '<rect x="3.4" y="13.2" width="7.4" height="6.2" rx="1.8"/>' +
      '<rect x="13.2" y="13.2" width="7.4" height="6.2" rx="1.8" fill="currentColor" fill-opacity=".16"/>',
  ),
  todo: svg(
    '<rect x="3.4" y="3.4" width="7.4" height="7.4" rx="2.2" fill="currentColor" fill-opacity=".12"/>' +
      '<rect x="13.2" y="3.4" width="7.4" height="7.4" rx="2.2"/>' +
      '<rect x="3.4" y="13.2" width="7.4" height="7.4" rx="2.2"/>' +
      '<rect x="13.2" y="13.2" width="7.4" height="7.4" rx="2.2"/>',
  ),
  day: svg(
    '<rect x="3.4" y="4.6" width="17.2" height="15.4" rx="3.2" fill="currentColor" fill-opacity=".10"/>' +
      '<path d="M3.4 9.4h17.2"/><path d="M12 12.6v4.2M10.2 14.4h3.6"/>',
  ),
  week: svg(
    '<rect x="3.2" y="6.6" width="4.2" height="10.8" rx="2" fill="currentColor" fill-opacity=".24"/>' +
      '<rect x="9.9" y="4.2" width="4.2" height="13.2" rx="2" fill="currentColor" fill-opacity=".14"/>' +
      '<rect x="16.6" y="8.4" width="4.2" height="9" rx="2"/>',
  ),
  month: svg(
    '<rect x="3.4" y="4.6" width="17.2" height="15.4" rx="3.2" fill="currentColor" fill-opacity=".10"/>' +
      '<rect x="7" y="11.6" width="3.2" height="3.2" rx="1" fill="currentColor"/>' +
      '<rect x="13.8" y="11.6" width="3.2" height="3.2" rx="1" fill="currentColor" fill-opacity=".45"/>',
  ),
  year: svg(
    '<path d="M4.4 19.4V12.6" stroke-width="3"/><path d="M12 19.4V8.2" stroke-width="3" opacity=".6"/>' +
      '<path d="M19.6 19.4V4.6" stroke-width="3" opacity=".32"/>',
  ),
  project: svg(
    '<rect x="3.2" y="4.4" width="5.2" height="15.2" rx="2" fill="currentColor" fill-opacity=".22"/>' +
      '<rect x="9.6" y="4.4" width="5.2" height="10" rx="2" fill="currentColor" fill-opacity=".12"/>' +
      '<rect x="16" y="4.4" width="5.2" height="13" rx="2"/>',
  ),
  recur: svg(
    '<path d="M4.6 12a7.4 7.4 0 0 1 12.4-5.4"/><path d="M17.6 3.6v4h-4"/>' +
      '<path d="M19.4 12a7.4 7.4 0 0 1-12.4 5.4"/><path d="M6.4 20.4v-4h4"/>',
  ),
  table: svg(
    '<rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.4" fill="currentColor" fill-opacity=".10"/>' +
      '<path d="M3.4 9.2h17.2M9.4 9.2v10.2M9.4 14.2h11.2"/>',
  ),
  gantt: svg(
    '<path d="M4 6.4h9" stroke-width="3"/><path d="M7 12h11" stroke-width="3" opacity=".7"/>' +
      '<path d="M5 17.6h7" stroke-width="3" opacity=".45"/>',
  ),
  calendar: svg(
    '<rect x="3.4" y="4.6" width="17.2" height="15.4" rx="3.2" fill="currentColor" fill-opacity=".10"/>' +
      '<path d="M3.4 9.4h17.2"/><circle cx="8.4" cy="13.4" r="1.4" fill="currentColor"/>' +
      '<circle cx="12.6" cy="13.4" r="1.4" fill="currentColor" opacity=".5"/>' +
      '<circle cx="16.8" cy="13.4" r="1.4" fill="currentColor" opacity=".28"/>',
  ),
  life: svg(
    '<circle cx="8" cy="8" r="2.1" fill="currentColor" fill-opacity=".28"/>' +
      '<circle cx="16" cy="8" r="2.1" fill="currentColor" fill-opacity=".7"/>' +
      '<circle cx="8" cy="16" r="2.1" fill="currentColor"/>' +
      '<circle cx="16" cy="16" r="2.1" fill="currentColor" fill-opacity=".45"/>',
  ),
};
