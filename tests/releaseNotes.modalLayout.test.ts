// @vitest-environment jsdom
/**
 * 0.8.0 回归：更新说明弹窗改为 760px 压矮布局、主体滚动、防重复打开。
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '../src/i18n';
import { openReleaseNotesModal } from '../src/ui/releaseNotes';
import { mountTendShell, type TendShell } from '../src/shell';
import { createDefaultSettings, type TendSettings } from '../src/settings';
import type { TendPluginHost } from '../src/host';
import type { TendRepository } from '../src/model/repository';

let shell: TendShell | null = null;
let container: HTMLElement | null = null;

function createHost(): TendPluginHost & { settings: TendSettings } {
  const settings: TendSettings = {
    ...createDefaultSettings(),
    lastSeenReleaseNotesVersion: '0.8.0',
  };
  return {
    settings,
    repository: {} as TendRepository,
    getVersion: () => '0.8.0',
    getStorageLabel: () => '存储：Tend',
    async setSkinMode() {},
    async setLastView() {},
    async setRootFolder() {},
    async setTasksCompat() {},
    async setNickname() {},
    async setMotto() {},
    subscribe() {
      return () => {};
    },
  };
}

afterEach(() => {
  shell?.destroy();
  shell = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('0.8.0 更新说明弹窗布局与防重', () => {
  it('styles.css 含通用 max-height 收紧与 release 专用压矮滚动规则', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');
    expect(css).toContain('max-height: min(calc(100vh - 32px), 100%);');
    expect(css).toContain('.tend-root .tend-modal-card.tend-modal-card-release');
    expect(css).toContain('width: 760px;');
    expect(css).toContain('max-height: min(68vh, 560px, 100%);');
    expect(css).toContain('overscroll-behavior: contain;');
    expect(css).not.toMatch(/!important/i);
    expect(css).not.toContain('ui-monospace');
    expect(css).not.toMatch(/display\s*:\s*contents/i);
  });

  it('openReleaseNotesModal：宽度 760、带 release class、点击「知道了」正常关闭', () => {
    container = createDiv();
    document.body.appendChild(container);
    const handle = openReleaseNotesModal({
      container,
      doc: document,
      currentVersion: '0.8.0',
    });
    expect(handle.card.style.maxWidth).toBe('760px');
    expect(handle.root.classList.contains('tend-release-modal')).toBe(true);
    expect(handle.card.classList.contains('tend-modal-card-release')).toBe(true);
    const button = [...handle.root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (item) => item.textContent?.trim() === t('releaseNotes.close'),
    );
    expect(button).toBeDefined();
    button!.click();
    expect(handle.isOpen).toBe(false);
    expect(container.querySelector('.tend-release-modal')).toBeNull();
  });

  it('shell 防重：连续打开不会叠加重复弹窗，关闭后可以再次打开', () => {
    container = createDiv();
    document.body.appendChild(container);
    shell = mountTendShell({
      container,
      host: createHost(),
      doc: document,
      initialView: 'life',
      now: () => new Date(2026, 11, 15, 9, 30, 0),
    });
    const root = shell.root;
    const action = root.querySelector<HTMLButtonElement>('[data-tend-action="release-notes"]')!;
    expect(action).not.toBeNull();
    action.click();
    action.click();
    expect(root.querySelectorAll('.tend-release-modal')).toHaveLength(1);
    expect(root.querySelectorAll('.tend-modal')).toHaveLength(1);

    const close = [...root.querySelectorAll<HTMLButtonElement>('.tend-modal-btn')].find(
      (item) => item.textContent?.trim() === t('releaseNotes.close'),
    );
    close!.click();
    expect(root.querySelector('.tend-release-modal')).toBeNull();

    action.click();
    expect(root.querySelectorAll('.tend-release-modal')).toHaveLength(1);
  });
});
