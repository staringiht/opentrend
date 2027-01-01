// @vitest-environment jsdom
/**
 * 「更新内容说明」子菜单、新版本首次自动弹窗与 12 语言完整性。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';
import { openReleaseNotesModal } from '../src/ui/releaseNotes';
import { t, type Language, type MessageKey } from '../src/i18n';
import {
  RELEASE_NOTES,
  RELEASE_NOTES_GROUPS,
  RELEASE_NOTES_ITEM_COUNT,
  RELEASE_NOTES_TEXTS,
  getReleaseNotes,
} from '../src/model/releaseNotes';

const ALL_LANGUAGES: Language[] = [
  'zh',
  'zh-TW',
  'en',
  'tr',
  'de',
  'fr',
  'es',
  'ja',
  'ru',
  'it',
  'pt-BR',
  'ko',
];

interface TestHost extends TendPluginHost {
  settings: TendSettings;
  saved: number;
  setVersion(version: string): void;
}

function createHost(overrides: Partial<TendSettings> = {}, initialVersion = '0.7.6'): TestHost {
  const settings: TendSettings = { ...createDefaultSettings(), ...overrides };
  let version = initialVersion;
  const listeners = new Set<(next: TendSettings) => void>();
  const host: TestHost = {
    settings,
    repository: {} as TendRepository,
    saved: 0,
    setVersion(next: string) {
      version = next;
    },
    getVersion: () => version,
    getStorageLabel: () => '存储：Tend',
    async saveSettings() {
      host.saved += 1;
    },
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe(listener: (next: TendSettings) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return host;
}

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.className = '';
  vi.useRealTimers();
});

function mount(host: TestHost, initialView: 'home' | 'calendar' | 'life' = 'calendar'): {
  shell: TendShell;
  root: HTMLElement;
} {
  container = createDiv();
  document.body.appendChild(container);
  shell = mountTendShell({
    container,
    host,
    doc: document,
    initialView,
    now: () => new Date(2026, 11, 15, 9, 30, 0),
  });
  return { shell, root: shell.root };
}

async function flushReleaseNotes(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('探索菜单：更新内容说明子菜单', () => {
  it('探索菜单末尾有「更新内容说明」项，带图标与说明，点击只弹框不切视图', () => {
    const host = createHost({ lastSeenReleaseNotesVersion: '0.7.6', lastView: 'life' });
    const { shell: mounted, root } = mount(host, 'life');

    const panel = [...root.querySelectorAll<HTMLElement>('.tend-dd')].find((el) =>
      el.querySelector('[data-tend-action="release-notes"]'),
    );
    expect(panel).toBeDefined();
    const items = [...panel!.querySelectorAll<HTMLButtonElement>('.tend-nav-item')];
    expect(items).toHaveLength(4);
    expect(items[1].getAttribute('data-tend-view')).toBe('timeline');
    expect(items[2].getAttribute('data-tend-view')).toBe('life');
    const action = items[3];
    expect(action.getAttribute('data-tend-action')).toBe('release-notes');
    expect(action.getAttribute('role')).toBe('menuitem');
    expect(action.querySelector('.tend-nav-ico svg')).not.toBeNull();
    expect(action.querySelector('.tend-nav-title')?.textContent).toBe(
      t('nav.explore.releaseNotes', undefined, 'zh'),
    );
    expect(action.querySelector('.tend-nav-hint')?.textContent).toBe(
      t('nav.explore.releaseNotesHint', undefined, 'zh'),
    );

    const groupButton = action.closest('.tend-gwrap')!.querySelector<HTMLButtonElement>('.tend-gbtn')!;
    groupButton.click();
    expect(groupButton.getAttribute('aria-expanded')).toBe('true');

    action.click();
    expect(groupButton.getAttribute('aria-expanded')).toBe('false');
    expect(mounted.currentView).toBe('life');
    expect(root.getAttribute('data-tend-view')).toBe('life');
    expect(root.querySelector<HTMLElement>('.tend-view-title')?.textContent).toBe(
      t('view.life.title', undefined, 'zh'),
    );

    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    expect(modal!.querySelector('.tend-modal-title')?.textContent).toBe(
      t('releaseNotes.title', undefined, 'zh'),
    );
    expect(modal!.querySelector('.tend-modal-sub')?.textContent).toBe('v0.7.6');
    // 最新版本组带当前版本标记
    const latest = modal!.querySelector<HTMLElement>('.tend-rn-section[data-tend-release-version="0.7.6"]');
    expect(latest).not.toBeNull();
    expect(latest!.querySelector('.tend-rn-current-badge')?.textContent).toBe(
      t('releaseNotes.currentVersion', undefined, 'zh'),
    );
  });

  it('模态支持点遮罩、关闭按钮、底部「知道了」与 Esc 关闭', () => {
    const host = createHost({ lastSeenReleaseNotesVersion: '0.7.6' });
    const { root } = mount(host);
    const open = (): HTMLElement => {
      root.querySelector<HTMLButtonElement>('[data-tend-action="release-notes"]')!.click();
      const modal = root.querySelector<HTMLElement>('.tend-modal');
      expect(modal).not.toBeNull();
      return modal!;
    };

    // 底部「知道了」按钮
    let modal = open();
    const footerButton = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (button) => button.textContent?.trim() === t('releaseNotes.close', undefined, 'zh'),
    );
    expect(footerButton).toBeDefined();
    footerButton!.click();
    expect(root.querySelector('.tend-modal')).toBeNull();

    // 右上角关闭按钮
    modal = open();
    modal.querySelector<HTMLButtonElement>('.tend-modal-x')!.click();
    expect(root.querySelector('.tend-modal')).toBeNull();

    // 点遮罩关闭；点卡片内部不关闭
    modal = open();
    modal.querySelector<HTMLElement>('.tend-modal-card')!.click();
    expect(root.querySelector('.tend-modal')).not.toBeNull();
    modal.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(root.querySelector('.tend-modal')).toBeNull();

    // Esc 关闭
    modal = open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root.querySelector('.tend-modal')).toBeNull();
  });
});

describe('新版本首次自动弹出与持久化', () => {
  it('首次打开自动弹窗、立即写入并保存当前版本号', async () => {
    const host = createHost({}, '0.7.6');
    const { root } = mount(host);
    await flushReleaseNotes();

    expect(host.settings.lastSeenReleaseNotesVersion).toBe('0.7.6');
    expect(host.saved).toBe(1);
    const modal = root.querySelector<HTMLElement>('.tend-modal');
    expect(modal).not.toBeNull();
    expect(modal!.querySelector('.tend-modal-sub')?.textContent).toBe('v0.7.6');
    expect(root.querySelector('.tend-release-notes')).not.toBeNull();
  });

  it('同版本第二次打开不再自动弹出（切视图 / 重开标签页）', async () => {
    const host = createHost({}, '0.7.6');
    const first = mount(host);
    await flushReleaseNotes();
    expect(first.root.querySelector('.tend-modal')).not.toBeNull();
    first.shell.destroy();
    shell = null;
    first.root.remove();
    container = null;

    // 模拟重开标签页：用已经持久化的 settings 重新挂壳
    const secondHost = createHost(
      { lastSeenReleaseNotesVersion: host.settings.lastSeenReleaseNotesVersion },
      '0.7.6',
    );
    const second = mount(secondHost);
    await flushReleaseNotes();
    expect(second.root.querySelector('.tend-modal')).toBeNull();
    expect(secondHost.saved).toBe(0);

    // 同会话切换视图也不会再次弹出
    second.shell.setView('home');
    second.shell.setView('life');
    expect(second.root.querySelector('.tend-modal')).toBeNull();
  });

  it('版本升级（0.7.5 → 0.7.6）后首次打开再次自动弹出一次', async () => {
    const host = createHost({ lastSeenReleaseNotesVersion: '0.7.5' }, '0.7.6');
    const first = mount(host);
    await flushReleaseNotes();
    expect(host.settings.lastSeenReleaseNotesVersion).toBe('0.7.6');
    expect(host.saved).toBe(1);
    expect(first.root.querySelector('.tend-modal')).not.toBeNull();

    // 同版本第二次打开不弹
    first.shell.destroy();
    shell = null;
    first.root.remove();
    container = null;
    const same = mount(createHost({ lastSeenReleaseNotesVersion: host.settings.lastSeenReleaseNotesVersion }, '0.7.6'));
    await flushReleaseNotes();
    expect(same.root.querySelector('.tend-modal')).toBeNull();

    // 未来再升到 0.7.8 又弹一次
    same.shell.destroy();
    shell = null;
    same.root.remove();
    container = null;
    const upgradedHost = createHost({ lastSeenReleaseNotesVersion: '0.7.7' }, '0.7.8');
    const upgraded = mount(upgradedHost);
    await flushReleaseNotes();
    expect(upgradedHost.settings.lastSeenReleaseNotesVersion).toBe('0.7.8');
    expect(upgradedHost.saved).toBe(1);
    expect(upgraded.root.querySelector('.tend-modal-sub')?.textContent).toBe('v0.7.8');
  });

  it('版本号为空时不自动弹窗也不写入设置', async () => {
    const host = createHost({}, '');
    const { root } = mount(host);
    await flushReleaseNotes();
    expect(root.querySelector('.tend-modal')).toBeNull();
    expect(host.settings.lastSeenReleaseNotesVersion).toBe('');
    expect(host.saved).toBe(0);
  });
});

describe('12 种语言更新日志完整性与语言切换', () => {
  it('12 种语言、17 个版本分组、46 条说明全部非空且无缺漏', () => {
    expect(RELEASE_NOTES_GROUPS.map((group) => group.version)).toEqual([
      '0.8.0',
      '0.7.9',
      '0.7.8',
      '0.7.7',
      '0.7.6',
      '0.7.5',
      '0.7.4',
      '0.7.3',
      '0.7.2',
      '0.7.1',
      '0.6.13',
      '0.6.12',
      '0.6.8–0.6.10',
      '0.6.7',
      '0.6.4–0.6.6',
      '0.6.0–0.6.2',
      '0.5.0',
    ]);
    expect(RELEASE_NOTES_ITEM_COUNT).toBe(46);
    expect(RELEASE_NOTES_GROUPS[0]).toEqual({ version: '0.8.0', count: 6 });
    expect(RELEASE_NOTES_GROUPS[1]).toEqual({ version: '0.7.9', count: 2 });
    expect(RELEASE_NOTES_GROUPS[2]).toEqual({ version: '0.7.8', count: 3 });
    expect(RELEASE_NOTES_GROUPS[3]).toEqual({ version: '0.7.7', count: 2 });
    expect(RELEASE_NOTES_GROUPS[4]).toEqual({ version: '0.7.6', count: 2 });
    expect(RELEASE_NOTES_GROUPS.some((group) => group.version === '0.7.5')).toBe(true);
    expect(RELEASE_NOTES_GROUPS.some((group) => group.version === '0.7.4')).toBe(true);
    expect(RELEASE_NOTES['zh'][0].items).toHaveLength(6);
    expect(RELEASE_NOTES['zh'][0].items.join(' ')).toContain('今日焦点');
    expect(RELEASE_NOTES['en'][0].items).toHaveLength(6);
    expect(RELEASE_NOTES['en'][0].items.join(' ').toLowerCase()).toContain('focus');
    expect(RELEASE_NOTES['zh'][1].items).toHaveLength(2);
    expect(RELEASE_NOTES['zh'][1].items.join(' ')).toContain('Bases');
    expect(RELEASE_NOTES['en'][1].items).toHaveLength(2);
    expect(RELEASE_NOTES['en'][1].items.join(' ').toLowerCase()).toContain('bases');
    expect(RELEASE_NOTES['zh'][2].items).toHaveLength(3);
    expect(RELEASE_NOTES['zh'][2].items.join(' ')).toContain('onload()');
    expect(RELEASE_NOTES['zh'][2].items.join(' ')).toContain('防抖');
    expect(RELEASE_NOTES['zh'][2].items.join(' ')).toContain('main.js');
    expect(RELEASE_NOTES['en'][2].items).toHaveLength(3);
    expect(RELEASE_NOTES['en'][2].items.join(' ').toLowerCase()).toContain('onload()');
    expect(RELEASE_NOTES['en'][2].items.join(' ').toLowerCase()).toContain('debounced');
    expect(RELEASE_NOTES['en'][2].items.join(' ').toLowerCase()).toContain('main.js');
    expect(RELEASE_NOTES['zh'][3].items).toHaveLength(2);
    expect(RELEASE_NOTES['zh'][3].items.join(' ')).toContain('每日投入热力图');
    expect(RELEASE_NOTES['zh'][3].items.join(' ')).toContain('16–52');
    expect(RELEASE_NOTES['zh'][3].items.join(' ')).toContain('Dashboard 图表与可视化配色全面联动当前主题与浅/深色模式');
    expect(RELEASE_NOTES['en'][3].items.join(' ').toLowerCase()).toContain('heatmap');
    expect(RELEASE_NOTES['en'][3].items.join(' ').toLowerCase()).toContain('16–52');
    expect(Object.keys(RELEASE_NOTES_TEXTS).sort()).toEqual([...ALL_LANGUAGES].sort());
    expect(RELEASE_NOTES['zh'][4].items).toHaveLength(2);
    expect(RELEASE_NOTES['zh'][4].items.join(' ')).toContain('全部便签');
    expect(RELEASE_NOTES['zh'][4].items.join(' ')).toContain('双向联动');
    expect(RELEASE_NOTES['en'][4].items.join(' ').toLowerCase()).toContain('all notes');
    expect(RELEASE_NOTES['en'][4].items.join(' ').toLowerCase()).toContain('pulse');
    expect(RELEASE_NOTES['zh'][5].items).toHaveLength(6);
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('导出与导入');
    expect(RELEASE_NOTES['en'][5].items.join(' ')).toContain('Export & import');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('脉络');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('快照');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('额外全库扫描');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('壳层');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('@container');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('暖纸');
    expect(RELEASE_NOTES['zh'][5].items.join(' ')).toContain('原生');
    expect(RELEASE_NOTES['en'][5].items.join(' ').toLowerCase()).toContain('timeline');
    expect(RELEASE_NOTES['en'][5].items.join(' ').toLowerCase()).toContain('snapshot');
    expect(RELEASE_NOTES['en'][5].items.join(' ').toLowerCase()).toContain('scan');
    expect(RELEASE_NOTES['en'][5].items.join(' ')).toContain('Native');
    expect(RELEASE_NOTES['en'][5].items.join(' ')).toContain('Warm Paper');
    expect(RELEASE_NOTES['en'][5].items.join(' ')).toContain('@container');
    expect(RELEASE_NOTES['zh'][6].items).toHaveLength(3);
    expect(RELEASE_NOTES['zh'][6].items.join(' ')).toContain('温缓存');
    expect(RELEASE_NOTES['zh'][6].items.join(' ')).toContain('加载');
    expect(RELEASE_NOTES['zh'][6].items.join(' ')).toContain('空白屏');
    expect(RELEASE_NOTES['en'][6].items.join(' ').toLowerCase()).toContain('cache');
    expect(RELEASE_NOTES['en'][6].items.join(' ').toLowerCase()).toContain('loading');
    expect(RELEASE_NOTES['en'][6].items.join(' ').toLowerCase()).toContain('blank');
    expect(RELEASE_NOTES['zh'][7].items).toHaveLength(2);
    expect(RELEASE_NOTES['zh'][7].items.join(' ')).toContain('1.6.6');
    expect(RELEASE_NOTES['zh'][7].items.join(' ')).toContain('类型断言');
    expect(RELEASE_NOTES['en'][7].items.join(' ').toLowerCase()).toContain('1.6.6');
    expect(RELEASE_NOTES['en'][7].items.join(' ').toLowerCase()).toContain('type assertion');
    expect(RELEASE_NOTES['zh'][8].items).toHaveLength(3);
    expect(RELEASE_NOTES['zh'][8].items.join(' ')).toContain('最小化');
    expect(RELEASE_NOTES['zh'][8].items.join(' ')).toContain('最大化');
    expect(RELEASE_NOTES['zh'][8].items.join(' ')).toContain('隐藏');
    expect(RELEASE_NOTES['zh'][8].items.join(' ')).toContain('显示');
    expect(RELEASE_NOTES['en'][8].items.join(' ').toLowerCase()).toContain('minimize');
    expect(RELEASE_NOTES['en'][8].items.join(' ').toLowerCase()).toContain('maximize');
    expect(RELEASE_NOTES['en'][8].items.join(' ').toLowerCase()).toContain('hide');
    expect(RELEASE_NOTES['en'][8].items.join(' ').toLowerCase()).toContain('show');

    for (const lang of ALL_LANGUAGES) {
      const texts = RELEASE_NOTES_TEXTS[lang];
      expect(texts, lang).toHaveLength(RELEASE_NOTES_ITEM_COUNT);
      const sections = RELEASE_NOTES[lang];
      expect(sections, lang).toHaveLength(RELEASE_NOTES_GROUPS.length);
      expect(sections.map((section) => section.version)).toEqual(
        RELEASE_NOTES_GROUPS.map((group) => group.version),
      );

      // 整体校验：每个版本每条说明都非空、单行
      for (const section of sections) {
        expect(section.items.length, `${lang}:${section.version}`).toBeGreaterThan(0);
        for (const item of section.items) {
          expect(item.trim(), `${lang}:${section.version}`).not.toBe('');
          expect(item, `${lang}:${section.version}`).not.toMatch(/[\r\n]/);
        }
      }
      expect(getReleaseNotes(lang)).toEqual(sections);

      // 非中/英语言不能整句照抄中文或英文，避免占位 / 混用
      if (lang !== 'zh' && lang !== 'zh-TW' && lang !== 'en') {
        for (let index = 0; index < texts.length; index += 1) {
          expect(texts[index], `${lang}#${index} 不应等于中文`).not.toBe(RELEASE_NOTES_TEXTS.zh[index]);
          expect(texts[index], `${lang}#${index} 不应等于英文`).not.toBe(RELEASE_NOTES_TEXTS.en[index]);
        }
      }
    }
  });

  it('12 语种 0.8.0 第一条不再宣称自然语言实时高亮 / 解析 chips / 双向联动', () => {
    const forbidden: Record<Language, string[]> = {
      zh: ['自然语言', '实时语义高亮', '解析 chips', '双向联动'],
      'zh-TW': ['自然語言', '即時語意高亮', '解析 chips', '雙向連動'],
      en: ['natural-language', 'natural language', 'highlight', 'parsed chips', 'chips', 'two-way'],
      tr: ['doğal dil', 'vurgulama', 'ayrıştırılan', 'çift yönlü'],
      de: ['natürlicher sprache', 'hervorhebung', 'chips', 'bidirektional'],
      fr: ['langage naturel', 'surlignage', 'analysées', 'bidirectionnels'],
      es: ['lenguaje natural', 'resaltado', 'chips analizados', 'bidireccionales'],
      ja: ['自然言語', 'リアルタイム強調', '解析チップ', '双方向'],
      ru: ['естественного языка', 'подсветкой', 'распознанными метками', 'двусторонними'],
      it: ['linguaggio naturale', 'evidenziazione', 'chip analizzati', 'bidirezionali'],
      'pt-BR': ['linguagem natural', 'destaque ao vivo', 'chips analisados', 'bidirecionais'],
      ko: ['자연어', '실시간 강조', '분석 칩', '양방향'],
    };
    for (const lang of ALL_LANGUAGES) {
      const latest = getReleaseNotes(lang)[0];
      expect(latest.version, lang).toBe('0.8.0');
      expect(latest.items, lang).toHaveLength(6);
      const first = latest.items[0];
      const normalized = first.toLowerCase();
      expect(first, `${lang} 第一条应描述居中弹框`).toContain('N');
      for (const word of forbidden[lang]) {
        expect(normalized, `${lang} 第一条仍含「${word}」`).not.toContain(word.toLowerCase());
      }
    }
    expect(RELEASE_NOTES_GROUPS[0]).toEqual({ version: '0.8.0', count: 6 });
    expect(RELEASE_NOTES_ITEM_COUNT).toBe(46);
  });

  it('菜单 / 标题 / 按钮 / 当前版本标记等 UI 文案 12 语言齐全', () => {
    const keys: MessageKey[] = [
      'nav.explore.releaseNotes',
      'nav.explore.releaseNotesHint',
      'releaseNotes.title',
      'releaseNotes.close',
      'releaseNotes.currentVersion',
    ];
    for (const lang of ALL_LANGUAGES) {
      for (const key of keys) {
        const value = t(key, undefined, lang);
        expect(value.trim(), `${lang}:${key}`).not.toBe('');
        expect(value, `${lang}:${key}`).not.toMatch(/[\r\n]/);
      }
    }
    expect(t('nav.explore.releaseNotes', undefined, 'zh')).toBe('更新内容说明');
    expect(t('nav.explore.releaseNotes', undefined, 'en')).toBe("What's new");
    expect(t('releaseNotes.currentVersion', undefined, 'zh')).toBe('当前版本');
    expect(t('releaseNotes.close', undefined, 'en')).toBe('Got it');
  });

  it('切换语言后弹框展示对应语言的标题、按钮与每条更新说明', () => {
    container = createDiv();
    document.body.appendChild(container);
    const seenTitles = new Set<string>();
    for (const lang of ALL_LANGUAGES) {
      const handle = openReleaseNotesModal({
        container,
        doc: document,
        currentVersion: '0.7.6',
        lang,
      });
      const modal = handle.root;
      expect(modal.querySelector('.tend-modal-title')?.textContent).toBe(
        t('releaseNotes.title', undefined, lang),
      );
      const closeButton = [...modal.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
        (button) => button.textContent?.trim() === t('releaseNotes.close', undefined, lang),
      );
      expect(closeButton, `${lang}:close`).toBeDefined();
      expect(modal.querySelector('.tend-modal-sub')?.textContent).toBe('v0.7.6');

      const sections = [...modal.querySelectorAll<HTMLElement>('.tend-rn-section')];
      expect(sections, lang).toHaveLength(RELEASE_NOTES_GROUPS.length);
      const expected = RELEASE_NOTES[lang];
      sections.forEach((sectionEl, sectionIndex) => {
        const section = expected[sectionIndex];
        expect(sectionEl.getAttribute('data-tend-release-version')).toBe(section.version);
        expect(sectionEl.querySelector('.tend-rn-version')?.textContent).toBe(`v${section.version}`);
        const items = [...sectionEl.querySelectorAll('.tend-rn-item')].map(
          (item) => item.textContent ?? '',
        );
        expect(items, `${lang}:${section.version}`).toEqual([...section.items]);
      });
      expect(modal.querySelector('.tend-rn-current-badge')?.textContent).toBe(
        t('releaseNotes.currentVersion', undefined, lang),
      );
      seenTitles.add(modal.querySelector('.tend-modal-title')?.textContent ?? '');
      handle.close();
    }
    // 至少中文 / 英文 / 日文等标题互不相同，确认真的切换了语言
    expect(seenTitles.size).toBeGreaterThan(6);
  });
});

describe('0.8.0 版本号与首页样式规范', () => {
  const rootDir = process.cwd();

  function readJson(fileName: string): Record<string, unknown> {
    return JSON.parse(
      fs.readFileSync(path.join(rootDir, fileName), 'utf8'),
    ) as Record<string, unknown>;
  }

  it('manifest / package / versions 与 12 语种 releaseNotes 一致为 0.8.0', () => {
    const manifest = readJson('manifest.json');
    const pkg = readJson('package.json');
    const lock = readJson('package-lock.json') as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    const versions = readJson('versions.json');

    expect(manifest.version).toBe('0.8.0');
    expect(manifest.minAppVersion).toBe('1.6.6');
    expect(manifest.author).toBe('Eason Li');
    expect(manifest.authorUrl).toBe('https://github.com/staringiht');
    expect(manifest.isDesktopOnly).toBe(false);
    expect(pkg.version).toBe('0.8.0');
    expect(lock.version).toBe('0.8.0');
    expect(lock.packages?.['']?.version).toBe('0.8.0');
    expect(versions['0.7.6']).toBe('1.6.6');
    expect(versions['0.7.7']).toBe('1.6.6');
    expect(versions['0.7.8']).toBe('1.6.6');
    expect(versions['0.7.9']).toBe('1.6.6');
    expect(versions['0.8.0']).toBe('1.6.6');

    for (const lang of ALL_LANGUAGES) {
      const latest = getReleaseNotes(lang)[0];
      expect(latest.version, lang).toBe('0.8.0');
      expect(latest.items, lang).toHaveLength(6);
      for (const item of latest.items) {
        expect(item.trim(), lang).not.toBe('');
      }
    }
  });

  it('styles.css 首页相关样式零 !important / ui-monospace / display: contents，且每小时 36px', () => {
    const css = fs.readFileSync(path.join(rootDir, 'styles.css'), 'utf8');
    expect(css).not.toMatch(/!important/i);
    expect(css).not.toContain('ui-monospace');
    expect(css).not.toMatch(/display\s*:\s*contents/i);
    expect(css).toContain('--hh: 36px');
  });
});
