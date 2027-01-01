// @vitest-environment jsdom
/**
 * 0.8 设置页 6 套皮肤九宫格预览卡。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { createDefaultSettings, PALETTES, type Palette, type SkinMode } from '../src/settings';

installDomExtensions();

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

function ruleBody(selector: string): string {
  const needle = `\n${selector} {`;
  const start = styles.indexOf(needle);
  if (start < 0) return '';
  const begin = styles.indexOf('{', start) + 1;
  const finish = styles.indexOf('}', begin);
  return finish < 0 ? '' : styles.slice(begin, finish);
}

function fakePlugin() {
  const state = {
    settings: createDefaultSettings(),
    paletteWrites: [] as Palette[],
    skinWrites: [] as SkinMode[],
  };
  const plugin = {
    settings: state.settings,
    app: new App(),
    manifest: { version: '0.8.0' },
    getVersion: () => '0.8.0',
    async setSkinMode(mode: SkinMode) {
      state.skinWrites.push(mode);
      plugin.settings = { ...plugin.settings, skinMode: mode };
    },
    async setPalette(palette: Palette) {
      state.paletteWrites.push(palette);
      plugin.settings = { ...plugin.settings, palette };
    },
    async setNickname() {},
    async setMotto() {},
    async setRootFolder() {},
    async setDailyTaskFolder() {},
    async setTasksCompat() {},
    async setLastView() {},
    async setLifetimeStartDate() {},
    async describeStorage() {
      return { taskCount: 0, projectCount: 0, goalCount: 0, noteCount: 0, recurrenceCount: 0 };
    },
    subscribe() {
      return () => {};
    },
  };
  return { plugin, state };
}

function mountTab() {
  const { plugin, state } = fakePlugin();
  const tab = new TendSettingTab(new App() as never, plugin as never);
  tab.display();
  document.body.appendChild(tab.containerEl);
  return { tab, plugin, state };
}

afterEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('0.8 设置页 6 套皮肤九宫格预览卡', () => {
  it('呈现 6 张皮肤卡片，每张含名称 / 描述 / 双态徽标 / 柱图 / 5 级热力图 / 语义色块', () => {
    const { tab } = mountTab();
    const cards = [...tab.containerEl.querySelectorAll<HTMLElement>('[data-tend-skin-card]')];
    expect(cards.map((card) => card.getAttribute('data-tend-skin-card'))).toEqual([...PALETTES]);
    for (const [index, card] of cards.entries()) {
      expect(card.textContent?.trim()).not.toBe('');
      expect(card.querySelector('.tend-skin-card-name')?.textContent).toBeTruthy();
      expect(card.querySelector('.tend-skin-card-desc')?.textContent).toBeTruthy();
      expect(card.querySelectorAll('.tend-skin-dual-item')).toHaveLength(2);
      expect(card.querySelectorAll('.tend-skin-prev-bar')).toHaveLength(5);
      const cells = [...card.querySelectorAll<HTMLElement>('.tend-skin-prev-heat-cell')];
      expect(cells).toHaveLength(5);
      expect(cells.map((cell) => cell.getAttribute('data-tend-heat-level'))).toEqual([
        '0',
        '1',
        '2',
        '3',
        '4',
      ]);
      expect(card.querySelectorAll('.tend-skin-swatch')).toHaveLength(5);
      expect(card.querySelector('.tend-skin-card-using')?.hasAttribute('hidden')).toBe(index !== 0);
    }
    expect(cards[0].getAttribute('aria-pressed')).toBe('true');
    expect(cards[0].classList.contains('tend-skin-card-on')).toBe(true);
  });

  it('点击卡片立即切换皮肤、更新选中态与下拉框', () => {
    const { tab, state } = mountTab();
    const card = tab.containerEl.querySelector<HTMLElement>('[data-tend-skin-card="qingshan"]')!;
    card.click();
    expect(state.paletteWrites).toEqual(['qingshan']);
    expect(card.classList.contains('tend-skin-card-on')).toBe(true);
    expect(card.getAttribute('aria-pressed')).toBe('true');
    expect(card.querySelector('.tend-skin-card-using')?.hasAttribute('hidden')).toBe(false);
    const old = tab.containerEl.querySelector<HTMLElement>('[data-tend-skin-card="official"]')!;
    expect(old.classList.contains('tend-skin-card-on')).toBe(false);
    expect(old.getAttribute('aria-pressed')).toBe('false');
    expect(old.querySelector('.tend-skin-card-using')?.hasAttribute('hidden')).toBe(true);
    const select = [...tab.containerEl.querySelectorAll<HTMLSelectElement>('select')].find((el) =>
      [...el.options].some((option) => option.value === 'qingshan'),
    )!;
    expect(select.value).toBe('qingshan');
  });

  it('网格挂载为设置容器直接子级，卡片是 button，预览铺满且卡片不溢出', () => {
    const { tab } = mountTab();
    const host = tab.containerEl.querySelector<HTMLElement>(':scope > .tend-settings-skin-grid');
    expect(host).not.toBeNull();
    expect(host!.querySelector('[data-tend-skin-preview-grid]')).not.toBeNull();
    const cards = [...host!.querySelectorAll<HTMLElement>('.tend-skin-card')];
    expect(cards).toHaveLength(PALETTES.length);
    for (const card of cards) {
      expect(card.tagName).toBe('BUTTON');
      expect(card.querySelector('.tend-skin-preview.tend-root')).not.toBeNull();
    }

    const cardRule = ruleBody('.tend-root button.tend-skin-card');
    expect(cardRule).toMatch(/align-items:\s*stretch;/);
    expect(cardRule).toMatch(/justify-content:\s*flex-start;/);
    expect(cardRule).toMatch(/width:\s*100%;/);
    expect(cardRule).toMatch(/max-width:\s*100%;/);
    expect(cardRule).toMatch(/min-width:\s*0;/);
    expect(cardRule).toMatch(/box-sizing:\s*border-box;/);
    expect(cardRule).toMatch(/white-space:\s*normal;/);
    expect(cardRule).toMatch(/height:\s*auto;/);
    expect(cardRule).toMatch(/overflow:\s*hidden;/);

    const gridRule = ruleBody('.tend-root .tend-skin-grid');
    expect(gridRule).toMatch(/repeat\(auto-fit,\s*minmax\(min\(100%,\s*210px\),\s*1fr\)\)/);

    const previewRule = ruleBody('.tend-root .tend-skin-preview.tend-root');
    expect(previewRule).toMatch(/width:\s*100%;/);
    expect(previewRule).toMatch(/align-self:\s*stretch;/);
    expect(previewRule).toMatch(/min-width:\s*0;/);
    expect(previewRule).toMatch(/max-width:\s*100%;/);
    expect(previewRule).toMatch(/box-sizing:\s*border-box;/);

    const headRule = ruleBody('.tend-root .tend-skin-card-head');
    expect(headRule).toMatch(/flex-wrap:\s*wrap;/);
    const nameBlockRule = ruleBody('.tend-root .tend-skin-card-nameblock');
    expect(nameBlockRule).toMatch(/flex:\s*1 1 auto;/);
    expect(nameBlockRule).toMatch(/min-width:\s*0;/);
    const nameRule = ruleBody('.tend-root .tend-skin-card-name');
    expect(nameRule).toMatch(/color:\s*var\(--tend-ink\);/);
    const descRule = ruleBody('.tend-root .tend-skin-card-desc');
    expect(descRule).toMatch(/color:\s*var\(--tend-ink-3\);/);
  });

  it('兼容宿主深浅主题：深色宿主下预览与双态徽标同步', async () => {
    document.body.classList.add('theme-dark');
    const { tab } = mountTab();
    const card = tab.containerEl.querySelector<HTMLElement>('[data-tend-skin-card="official"]')!;
    const preview = card.querySelector<HTMLElement>('.tend-skin-preview')!;
    expect(preview.classList.contains('tend-skin-dark')).toBe(true);
    expect(card.querySelector('.tend-skin-dual-dark')?.classList.contains('is-active')).toBe(true);

    document.body.classList.remove('theme-dark');
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(preview.classList.contains('tend-skin-light')).toBe(true);
    expect(card.querySelector('.tend-skin-dual-light')?.classList.contains('is-active')).toBe(true);
  });
});
