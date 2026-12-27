// @vitest-environment jsdom
/**
 * 导出与导入入口与模态的轻量 UI 测试：设置页新区块、命令入口、模态渲染。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { App, installDomExtensions } from '../dev/obsidian-shim';
import { TendSettingTab } from '../main';
import { BackupModal, openBackupModal, type BackupModalHost } from '../src/ui/backupModal';
import { createDefaultSettings, type TendSettings } from '../src/settings';

installDomExtensions();

afterEach(() => {
  document.body.innerHTML = '';
});

function createHost(): BackupModalHost {
  const settings: TendSettings = createDefaultSettings();
  return {
    settings,
    getVersion: () => '0.7.5',
    subscribe: () => () => {},
    applyImportedSettings: async () => {},
    refreshAfterImport: async () => {},
  };
}

describe('导出与导入入口', () => {
  it('设置页末尾新增「数据与备份」分区与打开模态的按钮', () => {
    const app = new App();
    const plugin = {
      settings: createDefaultSettings(),
      app,
      manifest: { version: '0.7.5' },
      getVersion: () => '0.7.5',
      async setSkinMode() {},
      async setPalette() {},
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
    const tab = new TendSettingTab(app as never, plugin as never);
    tab.display();
    document.body.appendChild(tab.containerEl);

    const blocks = [...tab.containerEl.querySelectorAll<HTMLElement>('.setting-item')];
    const heading = blocks[blocks.length - 2];
    expect(heading.classList.contains('setting-item-heading')).toBe(true);
    expect(heading.querySelector('.setting-item-name')?.textContent).toBe('数据与备份');
    const last = blocks[blocks.length - 1];
    expect(last.querySelector('.setting-item-description')?.textContent).toContain('.tend.json');
    const button = last.querySelector<HTMLButtonElement>('button');
    expect(button?.textContent).toBe('导入与导出');
    button!.click();
    expect(document.querySelector('.tend-backup-modal')).not.toBeNull();
    expect(document.querySelector('.tend-backup-title')?.textContent).toBe('导入与导出');
  });

  it('无效备份只显示错误，不向 vault 写入任何文件', async () => {
    const app = new App();
    const modal = openBackupModal(app as never, createHost());
    const before = app.vault.getMarkdownFiles().length;
    const load = (
      modal as unknown as { loadImportText(text: string, name: string): boolean }
    ).loadImportText('{not json', 'broken.tend.json');
    expect(load).toBe(false);
    expect(document.querySelector('.tend-backup-error')?.textContent).toContain('无法载入这份备份');
    expect(app.vault.getMarkdownFiles().length).toBe(before);
    modal.close();
  });

  it('预览只含任务内容的备份：显示新增/冲突统计并可执行覆盖导入', async () => {
    const app = new App();
    const host = createHost();
    const modal = openBackupModal(app as never, host);
    const backup = {
      format: 'tend-backup',
      schemaVersion: 1,
      appVersion: '0.7.5',
      exportedAt: '2026-12-25T10:00:00.000Z',
      contents: { hasSettings: false, hasData: true },
      data: {
        files: [
          { path: 'Tend/备份导入测试/新文件.md', category: 'tasks', content: '- [ ] 新任务\n' },
        ],
      },
    };
    const load = (
      modal as unknown as { loadImportText(text: string, name: string): boolean }
    ).loadImportText(JSON.stringify(backup), 'tend-backup-test.tend.json');
    expect(load).toBe(true);
    expect(document.body.textContent).toContain('此备份未包含配置');
    expect(document.body.textContent).toContain('新增 1 个');
    const start = [...document.querySelectorAll<HTMLButtonElement>('.tend-backup-btn')].find(
      (button) => button.textContent?.includes('开始导入'),
    );
    expect(start).toBeDefined();
    start!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(app.vault.getAbstractFileByPath('Tend/备份导入测试/新文件.md')).not.toBeNull();
    expect(document.body.textContent).toContain('导入完成');
    modal.close();
  });

  it('打开时移除 Obsidian 1.16.2 原生关闭按钮（modal-header-button 与 modal-close-button），只保留一个自定义 ×', () => {
    const app = new App();
    const modal = new BackupModal(app as never, createHost());
    const headerButton = document.createElement('div');
    headerButton.className = 'modal-header-button mod-raised clickable-icon';
    const closeButton = document.createElement('div');
    closeButton.className = 'modal-close-button';
    modal.modalEl.append(headerButton, closeButton);
    modal.open();
    expect(modal.modalEl.querySelector('.modal-header-button')).toBeNull();
    expect(modal.modalEl.querySelector('.modal-close-button')).toBeNull();
    expect(modal.modalEl.querySelectorAll('.tend-backup-x').length).toBe(1);
    modal.close();
  });

  it('模态打开后显示导出卡片，默认勾选配置与任务内容', async () => {
    const app = new App();
    const modal = openBackupModal(app as never, createHost());
    expect(modal).toBeInstanceOf(BackupModal);
    const root = document.querySelector<HTMLElement>('.tend-backup-modal');
    expect(root).not.toBeNull();
    expect(root!.classList.contains('tend-backup-modal')).toBe(true);
    expect(document.querySelector('.tend-backup-overlay')?.classList.contains('tend-root')).toBe(true);
    const checkboxes = [...document.querySelectorAll<HTMLInputElement>('.tend-backup-card input[type="checkbox"]')];
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    expect(checkboxes.every((input) => input.checked)).toBe(true);
    expect(document.body.textContent).toContain('导出备份文件');
    await Promise.resolve();
    modal.close();
  });
});
