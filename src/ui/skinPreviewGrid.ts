/**
 * 设置页 6 套皮肤九宫格预览卡（0.8）。
 *
 * 桌面 3 列排布；每张卡片包含名称、描述、当前选中态、浅 / 深双态徽标、
 * 微缩 UI 预览（面板 / 文字 / 柱状图条 / 5 级热力图 --tend-life-0..4）
 * 与语义色块。点击卡片立即切换当前皮肤并高亮选中态。
 */
import { PALETTES, paletteLabel, type Palette, type SkinMode } from '../settings';
import { createDivIn, createElIn, createSpanIn } from './dom';
import { t, type MessageKey } from '../i18n';

export interface SkinPreviewGridOptions {
  doc: Document;
  container: HTMLElement;
  selected: Palette;
  /** 读取当前皮肤模式（跟随 / 浅色 / 深色）。 */
  getSkinMode?: () => SkinMode;
  onSelect(palette: Palette): void | Promise<void>;
}

export interface SkinPreviewGridHandle {
  readonly element: HTMLElement;
  setSelected(palette: Palette): void;
  refresh(): void;
  destroy(): void;
}

interface SkinCardRefs {
  palette: Palette;
  card: HTMLButtonElement;
  preview: HTMLElement;
  using: HTMLElement;
  lightBadge: HTMLElement;
  darkBadge: HTMLElement;
}

const PALETTE_DESC_KEYS: Record<Palette, MessageKey> = {
  official: 'palette.official.desc',
  huaqing: 'palette.huaqing.desc',
  qingshan: 'palette.qingshan.desc',
  daizi: 'palette.daizi.desc',
  classic: 'palette.classic.desc',
  native: 'palette.native.desc',
};

const SWATCHES: ReadonlyArray<{ cls: string; labelKey: MessageKey }> = [
  { cls: 'bg', labelKey: 'skinPreview.swatch.bg' },
  { cls: 'panel', labelKey: 'skinPreview.swatch.panel' },
  { cls: 'card', labelKey: 'skinPreview.swatch.card' },
  { cls: 'accent', labelKey: 'skinPreview.swatch.accent' },
  { cls: 'ink', labelKey: 'skinPreview.swatch.ink' },
];

export function mountSkinPreviewGrid(options: SkinPreviewGridOptions): SkinPreviewGridHandle {
  const { doc } = options;
  let selected = options.selected;
  let destroyed = false;

  const wrapper = createDivIn(doc);
  wrapper.className = 'tend-root tend-skin-grid-wrap';
  wrapper.setAttribute('data-tend-skin-preview-grid', '');
  const grid = createDivIn(doc);
  grid.className = 'tend-skin-grid';
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', t('settings.skinGrid'));
  wrapper.appendChild(grid);
  options.container.appendChild(wrapper);

  const cards: SkinCardRefs[] = [];

  function effectiveDark(): boolean {
    const mode = options.getSkinMode?.() ?? 'follow';
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    return Boolean(doc.body?.classList.contains('theme-dark'));
  }

  function renderCard(palette: Palette): SkinCardRefs {
    const card = createElIn(doc, 'button');
    card.type = 'button';
    card.className = 'tend-skin-card';
    card.setAttribute('data-tend-skin-card', palette);
    card.setAttribute('data-tend-palette-card', palette);
    card.setAttribute('aria-pressed', palette === selected ? 'true' : 'false');

    const head = createDivIn(doc);
    head.className = 'tend-skin-card-head';
    const nameBlock = createDivIn(doc);
    nameBlock.className = 'tend-skin-card-nameblock';
    const name = createSpanIn(doc);
    name.className = 'tend-skin-card-name';
    name.textContent = paletteLabel(palette);
    const desc = createSpanIn(doc);
    desc.className = 'tend-skin-card-desc';
    desc.textContent = t(PALETTE_DESC_KEYS[palette]);
    nameBlock.append(name, desc);

    const using = createSpanIn(doc);
    using.className = 'tend-skin-card-using';
    using.textContent = t('skinPreview.using');

    const dual = createDivIn(doc);
    dual.className = 'tend-skin-dual';
    dual.setAttribute('aria-hidden', 'true');
    const lightBadge = createSpanIn(doc);
    lightBadge.className = 'tend-skin-dual-item tend-skin-dual-light';
    const lightMini = createSpanIn(doc);
    lightMini.className = 'tend-skin-dual-mini tend-root tend-skin-light';
    lightMini.setAttribute('data-tend-palette', palette);
    const lightText = createSpanIn(doc);
    lightText.className = 'tend-skin-dual-text';
    lightText.textContent = t('skinPreview.light');
    lightBadge.append(lightMini, lightText);
    const darkBadge = createSpanIn(doc);
    darkBadge.className = 'tend-skin-dual-item tend-skin-dual-dark';
    const darkMini = createSpanIn(doc);
    darkMini.className = 'tend-skin-dual-mini tend-root tend-skin-dark';
    darkMini.setAttribute('data-tend-palette', palette);
    const darkText = createSpanIn(doc);
    darkText.className = 'tend-skin-dual-text';
    darkText.textContent = t('skinPreview.dark');
    darkBadge.append(darkMini, darkText);

    dual.append(lightBadge, darkBadge);
    const right = createDivIn(doc);
    right.className = 'tend-skin-card-right';
    right.append(using, dual);
    head.append(nameBlock, right);

    // 微缩 UI 预览：当前宿主浅 / 深色下的该皮肤配色。
    const preview = createDivIn(doc);
    preview.className = 'tend-skin-preview tend-root tend-skin-light';
    preview.setAttribute('data-tend-palette', palette);
    preview.setAttribute('aria-hidden', 'true');

    const prevCard = createDivIn(doc);
    prevCard.className = 'tend-skin-prev-card';
    const prevTop = createDivIn(doc);
    prevTop.className = 'tend-skin-prev-top';
    const dot = createSpanIn(doc);
    dot.className = 'tend-skin-prev-dot';
    const titleLine = createSpanIn(doc);
    titleLine.className = 'tend-skin-prev-title-line';
    const pill = createSpanIn(doc);
    pill.className = 'tend-skin-prev-pill';
    prevTop.append(dot, titleLine, pill);

    const prevBody = createDivIn(doc);
    prevBody.className = 'tend-skin-prev-body';
    const side = createDivIn(doc);
    side.className = 'tend-skin-prev-side';
    for (let index = 0; index < 4; index += 1) {
      side.appendChild(createSpanIn(doc, { cls: 'tend-skin-prev-side-line' }));
    }
    const main = createDivIn(doc);
    main.className = 'tend-skin-prev-main';
    const lineLong = createSpanIn(doc);
    lineLong.className = 'tend-skin-prev-line is-long';
    const lineShort = createSpanIn(doc);
    lineShort.className = 'tend-skin-prev-line is-short';
    const chart = createDivIn(doc);
    chart.className = 'tend-skin-prev-chart';
    const chartHeights = [1, 2, 3, 4, 5];
    for (const level of chartHeights) {
      const bar = createSpanIn(doc);
      bar.className = `tend-skin-prev-bar tend-skin-prev-bar-${level}`;
      bar.setAttribute('data-tend-preview-bar', String(level));
      chart.appendChild(bar);
    }
    const heat = createDivIn(doc);
    heat.className = 'tend-skin-prev-heat';
    const heatLess = createSpanIn(doc);
    heatLess.className = 'tend-skin-prev-heat-cap';
    heatLess.textContent = t('skinPreview.less');
    heat.appendChild(heatLess);
    for (let level = 0; level <= 4; level += 1) {
      const cell = createSpanIn(doc);
      cell.className = `tend-skin-prev-heat-cell tend-skin-heat-${level}`;
      cell.setAttribute('data-tend-heat-level', String(level));
      heat.appendChild(cell);
    }
    const heatMore = createSpanIn(doc);
    heatMore.className = 'tend-skin-prev-heat-cap';
    heatMore.textContent = t('skinPreview.more');
    heat.appendChild(heatMore);
    main.append(lineLong, lineShort, chart, heat);
    prevBody.append(side, main);
    prevCard.append(prevTop, prevBody);
    preview.appendChild(prevCard);

    const swatches = createDivIn(doc);
    swatches.className = 'tend-skin-swatches';
    for (const swatch of SWATCHES) {
      const dotEl = createSpanIn(doc);
      dotEl.className = `tend-skin-swatch tend-skin-swatch-${swatch.cls}`;
      dotEl.setAttribute('title', t(swatch.labelKey));
      dotEl.setAttribute('data-tend-swatch', swatch.cls);
      swatches.appendChild(dotEl);
    }
    const inkSample = createSpanIn(doc);
    inkSample.className = 'tend-skin-ink-sample';
    inkSample.textContent = 'Aa';
    swatches.appendChild(inkSample);

    card.append(head, preview, swatches);
    card.addEventListener('click', () => {
      if (destroyed) return;
      setSelected(palette);
      try {
        void Promise.resolve(options.onSelect(palette)).catch(() => undefined);
      } catch {
        // 宿主写设置失败时保留当前选中态即可，不阻断预览。
      }
    });
    grid.appendChild(card);
    return { palette, card, preview, using, lightBadge, darkBadge };
  }

  for (const palette of PALETTES) cards.push(renderCard(palette));

  function refreshTheme(): void {
    const dark = effectiveDark();
    wrapper.classList.toggle('tend-skin-dark', dark);
    wrapper.classList.toggle('tend-skin-light', !dark);
    wrapper.setAttribute('data-tend-skin', dark ? 'dark' : 'light');
    for (const refs of cards) {
      refs.preview.classList.toggle('tend-skin-dark', dark);
      refs.preview.classList.toggle('tend-skin-light', !dark);
      refs.lightBadge.classList.toggle('is-active', !dark);
      refs.darkBadge.classList.toggle('is-active', dark);
    }
  }

  function setSelected(palette: Palette): void {
    selected = palette;
    for (const refs of cards) {
      const active = refs.palette === selected;
      refs.card.classList.toggle('tend-skin-card-on', active);
      refs.card.classList.toggle('is-selected', active);
      refs.card.setAttribute('aria-pressed', active ? 'true' : 'false');
      refs.using.hidden = !active;
    }
    wrapper.setAttribute('data-tend-selected-palette', selected);
  }

  setSelected(selected);
  refreshTheme();

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined' && doc.body) {
    observer = new MutationObserver(() => {
      if (!destroyed) refreshTheme();
    });
    observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  }

  return {
    element: wrapper,
    setSelected,
    refresh(): void {
      refreshTheme();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      observer = null;
      wrapper.remove();
    },
  };
}
