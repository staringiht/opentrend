/**
 * 0.7.5 「导出与导入」模态。
 *
 * 交互与视觉对齐已确认原型：导出 / 导入双 Tab、卡片式选择、导入三步防呆流。
 * 所有节点都用 Obsidian DOM helper 建立，不使用 HTML 字符串赋值；不依赖任何 Node API。
 */
import { App, Modal, TFile, TAbstractFile } from 'obsidian';
import { t, type MessageKey } from '../i18n';
import {
  buildBackup,
  buildBackupFileName,
  collectExportCandidates,
  executeBackupImport,
  exportSettingsForBackup,
  formatByteSize,
  formatLocalDateStamp,
  formatLocalDateTime,
  parseBackupText,
  planBackupImport,
  planSettingsImport,
  utf8ByteLength,
  isBackupCategory,
  type BackupCategory,
  type BackupFileEntry,
  type BackupImportExecution,
  type BackupImportIo,
  type BackupParseError,
  type BackupSettingKey,
  type ConflictPolicy,
  type ExportCandidate,
  type ImportPlan,
  type SettingsImportPlan,
  type TendBackup,
} from '../model/backup';
import {
  isNewTaskLanding,
  isPalette,
  isSkinMode,
  paletteLabel,
  skinModeLabel,
  type TendSettings,
} from '../settings';
import { applyPalette, applySkin, resolveSkin } from '../skin';
import { isViewId, VIEWS } from '../router';
import { isTodoListId, todoListLabel } from '../model/smartList';
import { setIcon } from './dom';
import type { Unsubscribe } from '../host';
import type { TendRepository } from '../model/repository';

/** 模态需要的插件能力（TendPlugin 直接满足）。 */
export interface BackupModalHost {
  readonly settings: TendSettings;
  readonly repository?: TendRepository;
  getVersion(): string;
  subscribe?(listener: (settings: TendSettings) => void): Unsubscribe;
  applyImportedSettings(next: TendSettings): Promise<void>;
  refreshAfterImport(): Promise<void>;
}

function svg(inner: string): string {
  return (
    '<svg class="tend-backup-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    `stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  );
}

const ICONS = {
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  download: svg('<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19h14"/>'),
  upload: svg('<path d="M12 20V9"/><path d="M7.5 13.5L12 9l4.5 4.5"/><path d="M5 5h14"/>'),
  shield: svg(
    '<path d="M12 3.5l7 2.5v5.3c0 4.2-2.8 7.5-7 9.2-4.2-1.7-7-5-7-9.2V6z"/>' +
      '<path d="M8.8 12l2.2 2.2 4.2-4.4"/>',
  ),
  sliders: svg(
    '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/>' +
      '<circle cx="9" cy="17" r="2"/>',
  ),
  layers: svg(
    '<path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4"/><path d="M4 16l8 4 8-4"/>',
  ),
  file: svg(
    '<path d="M7 3.5h7l4 4V20.5H7z"/><path d="M14 3.5v4h4"/><path d="M9.5 12h6M9.5 15.5h4"/>',
  ),
  folder: svg('<path d="M3.5 7.5h6l2 2h9v9.5h-17z"/>'),
  note: svg('<path d="M5 4.5h14v15H5z"/><path d="M8 9h8M8 12.5h8M8 16h5"/>'),
  archive: svg(
    '<path d="M4 5h16v4H4z"/><path d="M6 9v10h12V9"/><path d="M10 13h4"/>',
  ),
  info: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 10.5V16"/><circle cx="12" cy="7.8" r=".8" fill="currentColor" stroke="none"/>'),
  alertCircle: svg(
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V13"/><circle cx="12" cy="16.2" r=".8" fill="currentColor" stroke="none"/>',
  ),
  alert: svg(
    '<path d="M12 4l8.5 15h-17z"/><path d="M12 9v4.5"/><circle cx="12" cy="16.3" r=".8" fill="currentColor" stroke="none"/>',
  ),
  swap: svg('<path d="M7 4L3.5 7.5 7 11"/><path d="M3.5 7.5H17"/><path d="M17 20l3.5-3.5L17 13"/><path d="M20.5 16.5H7"/>'),
  fileCheck: svg(
    '<path d="M7 3.5h7l4 4V20.5H7z"/><path d="M14 3.5v4h4"/><path d="M9.5 15l2 2 3.5-4"/>',
  ),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  checkCircle: svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12.2l2.6 2.6L16 9"/>'),
  chevron: svg('<path d="M6 9.5l6 6 6-6"/>'),
} as const;

interface ExportFeedback {
  fileName: string;
  bytes: number;
}

interface LastExport {
  json: string;
  fileName: string;
}

interface ExportCatalogEntry extends ExportCandidate {
  content: string;
}

interface ExportSelection {
  settings: boolean;
  tasks: boolean;
  projectGoals: boolean;
  notes: boolean;
}

interface ImportErrorState {
  key: MessageKey;
  vars?: Record<string, string | number>;
}

interface ImportResultSnapshot {
  configApplied: number;
  added: number;
  skipped: number;
  renamed: number;
  overwritten: number;
  failed: number;
  invalid: number;
  totalFiles: number;
  conflicts: number;
  policy: ConflictPolicy;
  fileName: string;
  rootKept: boolean;
  rootFolder: string;
}

interface ImportState {
  step: 1 | 2 | 3;
  fileName: string;
  rawText: string;
  backup: TendBackup | null;
  cfgInclude: boolean;
  keepRoot: boolean;
  dataInclude: boolean;
  policy: ConflictPolicy;
  executing: boolean;
  result: ImportResultSnapshot | null;
  error: ImportErrorState | null;
  plan: ImportPlan | null;
}

interface ConfigRow {
  key: string;
  label: string;
  current: string;
  backup: string;
  changed: boolean;
  kept: boolean;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isTFileLike(file: TAbstractFile | null): file is TFile {
  if (!file) return false;
  if (file instanceof TFile) return true;
  return 'extension' in file && typeof file.extension === 'string';
}

function formatSettingScalar(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '—';
}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsText(file, 'utf-8');
  });
}

export class BackupModal extends Modal {
  private readonly host: BackupModalHost;
  private activeTab: 'export' | 'import' = 'export';
  private opened = false;
  private unsubscribeHost: Unsubscribe | null = null;

  private exportSettings = true;
  private exportContent = true;
  private exportSubs = { tasks: true, projectGoals: true, notes: true };
  private exportExpanded = true;
  private exportFeedback: ExportFeedback | null = null;
  private lastExport: LastExport | null = null;
  private exportCatalog: ExportCatalogEntry[] = [];
  private exportDataLoading = false;

  private importState: ImportState = this.createInitialImportState();

  constructor(app: App, host: BackupModalHost) {
    super(app);
    this.host = host;
  }

  onOpen(): void {
    this.opened = true;
    this.containerEl.addClass('tend-root');
    this.containerEl.addClass('tend-backup-overlay');
    this.modalEl.addClass('tend-backup-modal');
    this.removeNativeCloseButtons();
    this.titleEl.hidden = true;
    this.titleEl.empty();
    this.contentEl.empty();
    this.contentEl.addClass('tend-backup-content');
    this.applyTheme();
    if (this.host.subscribe) {
      this.unsubscribeHost = this.host.subscribe(() => {
        this.applyTheme();
      });
    }
    this.render();
    void this.loadExportCatalog();
  }

  private removeNativeCloseButtons(): void {
    this.modalEl
      .querySelectorAll(':scope > .modal-header-button, :scope > .modal-close-button')
      .forEach((el) => el.remove());
  }

  onClose(): void {
    this.opened = false;
    this.unsubscribeHost?.();
    this.unsubscribeHost = null;
    this.contentEl.empty();
  }

  private createInitialImportState(): ImportState {
    return {
      step: 1,
      fileName: '',
      rawText: '',
      backup: null,
      cfgInclude: false,
      keepRoot: true,
      dataInclude: false,
      policy: 'skip',
      executing: false,
      result: null,
      error: null,
      plan: null,
    };
  }

  private applyTheme(): void {
    const doc = this.modalEl.ownerDocument ?? activeDocument;
    const body = doc.body;
    const skin = resolveSkin(this.host.settings.skinMode, {
      contains: (className) => Boolean(body?.classList.contains(className)),
    });
    applySkin(this.containerEl, skin);
    applyPalette(this.containerEl, this.host.settings.palette);
  }

  private async loadExportCatalog(): Promise<void> {
    if (this.exportDataLoading) return;
    this.exportDataLoading = true;
    const settings = this.host.settings;
    const markdownFiles = this.app.vault.getMarkdownFiles();
    const paths = markdownFiles.map((file) => file.path);
    const contents = new Map<string, string>();
    for (const file of markdownFiles) {
      if (!isTFileLike(file)) continue;
      try {
        contents.set(file.path, await this.app.vault.read(file));
      } catch {
        // 单个文件读不到时跳过；不阻塞其余导出项。
      }
    }
    const candidates = collectExportCandidates(paths, {
      rootFolder: settings.rootFolder,
      dailyTaskFolder: settings.dailyTaskFolder,
      scanInclude: settings.scanInclude,
      scanExclude: settings.scanExclude,
      contents,
    });
    const entries: ExportCatalogEntry[] = [];
    for (const candidate of candidates) {
      const content = contents.get(candidate.path);
      if (content === undefined) continue;
      entries.push({ ...candidate, content });
    }
    this.exportCatalog = entries;
    this.exportDataLoading = false;
    if (this.opened) this.render();
  }

  private icon(parent: HTMLElement, icon: string, cls = ''): HTMLSpanElement {
    const span = parent.createSpan({
      cls: `tend-backup-icon-wrap${cls ? ` ${cls}` : ''}`,
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(span, icon);
    return span;
  }

  private button(
    parent: HTMLElement,
    options: {
      text: string;
      cls?: string;
      icon?: string;
      disabled?: boolean;
      title?: string;
      ariaLabel?: string;
      onClick?: () => void;
    },
  ): HTMLButtonElement {
    const button = parent.createEl('button', {
      cls: `tend-backup-btn${options.cls ? ` ${options.cls}` : ''}`,
    });
    button.type = 'button';
    if (options.title) button.title = options.title;
    if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
    if (options.disabled) button.disabled = true;
    if (options.icon) this.icon(button, options.icon, 'tend-backup-btn-ic');
    button.createSpan({ text: options.text });
    if (options.onClick) {
      button.addEventListener('click', () => options.onClick?.());
    }
    return button;
  }

  private checkbox(
    parent: HTMLElement,
    options: {
      checked: boolean;
      disabled?: boolean;
      ariaLabel?: string;
      onChange: (checked: boolean) => void;
    },
  ): HTMLInputElement {
    const input = parent.createEl('input', { attr: { type: 'checkbox' } });
    input.checked = options.checked;
    if (options.disabled) input.disabled = true;
    if (options.ariaLabel) input.setAttribute('aria-label', options.ariaLabel);
    const ui = parent.createSpan({
      cls: 'tend-backup-check-ui',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(ui, ICONS.check);
    input.addEventListener('change', () => options.onChange(input.checked));
    return input;
  }

  private radio(
    parent: HTMLElement,
    options: { name: string; value: string; checked: boolean; onChange: () => void },
  ): HTMLInputElement {
    const input = parent.createEl('input', {
      attr: { type: 'radio', name: options.name, value: options.value },
    });
    input.checked = options.checked;
    parent.createSpan({
      cls: 'tend-backup-radio-ui',
      attr: { 'aria-hidden': 'true' },
    });
    input.addEventListener('change', () => {
      if (input.checked) options.onChange();
    });
    return input;
  }

  private render(): void {
    if (!this.opened) return;
    this.contentEl.empty();
    this.renderHeader();

    const tabs = this.contentEl.createDiv({
      cls: 'tend-backup-tabs',
      attr: { role: 'tablist', 'aria-label': t('backup.title') },
    });
    const exportTab = this.renderTab(tabs, 'export', t('backup.tab.export'), ICONS.download);
    const importTab = this.renderTab(tabs, 'import', t('backup.tab.import'), ICONS.upload);
    exportTab.id = 'tend-backup-tab-export';
    importTab.id = 'tend-backup-tab-import';
    const note = tabs.createSpan({ cls: 'tend-backup-tabs-note', attr: { 'aria-hidden': 'true' } });
    this.icon(note, ICONS.shield);
    note.createSpan({ text: t('backup.tabsNote') });

    const body = this.contentEl.createDiv({
      cls: 'tend-backup-body',
      attr: {
        role: 'tabpanel',
        'aria-labelledby': this.activeTab === 'export' ? exportTab.id : importTab.id,
      },
    });
    const foot = this.contentEl.createDiv({ cls: 'tend-backup-foot' });
    if (this.activeTab === 'export') {
      this.renderExport(body);
      this.renderExportFooter(foot);
    } else {
      this.renderImport(body);
      this.renderImportFooter(foot);
    }
  }

  private renderHeader(): void {
    const head = this.contentEl.createEl('header', { cls: 'tend-backup-head' });
    const copy = head.createDiv({ cls: 'tend-backup-head-copy' });
    copy.createSpan({
      cls: 'tend-backup-eyebrow',
      text: t('backup.eyebrow', { version: this.host.getVersion() }),
    });
    copy.createEl('h1', { cls: 'tend-backup-title', text: t('backup.title') });
    copy.createEl('p', { cls: 'tend-backup-sub', text: t('backup.subtitle') });
    const close = head.createEl('button', {
      cls: 'tend-backup-x',
      attr: {
        type: 'button',
        'aria-label': t('backup.close'),
        title: t('backup.close'),
      },
    });
    setIcon(close, ICONS.close);
    close.addEventListener('click', () => this.close());
  }

  private renderTab(
    parent: HTMLElement,
    tab: 'export' | 'import',
    label: string,
    icon: string,
  ): HTMLButtonElement {
    const active = this.activeTab === tab;
    const button = parent.createEl('button', {
      cls: `tend-backup-tab${active ? ' is-active' : ''}`,
      attr: {
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
        tabindex: active ? '0' : '-1',
      },
    });
    this.icon(button, icon);
    button.createSpan({ text: label });
    button.addEventListener('click', () => {
      if (this.activeTab === tab) return;
      this.activeTab = tab;
      this.render();
      if (tab === 'export' && this.exportCatalog.length === 0 && !this.exportDataLoading) {
        void this.loadExportCatalog();
      }
    });
    return button;
  }

  // ---- 导出 ----

  private exportSelection(): ExportSelection {
    const anySub =
      this.exportSubs.tasks || this.exportSubs.projectGoals || this.exportSubs.notes;
    const contentOn = this.exportContent && anySub;
    return {
      settings: this.exportSettings,
      tasks: contentOn && this.exportSubs.tasks,
      projectGoals: contentOn && this.exportSubs.projectGoals,
      notes: contentOn && this.exportSubs.notes,
    };
  }

  private hasExportSelection(selection: ExportSelection): boolean {
    return (
      selection.settings ||
      selection.tasks ||
      selection.projectGoals ||
      selection.notes
    );
  }

  private countsForCatalog(): {
    tasks: number;
    projects: number;
    goals: number;
    recurrences: number;
    notes: number;
    total: number;
  } {
    let tasks = 0;
    let projects = 0;
    let goals = 0;
    let recurrences = 0;
    let notes = 0;
    for (const entry of this.exportCatalog) {
      if (entry.source === 'tasks') tasks += 1;
      else if (entry.source === 'projects') projects += 1;
      else if (entry.source === 'goals') goals += 1;
      else if (entry.source === 'recurrence') recurrences += 1;
      else if (entry.source === 'notes') notes += 1;
    }
    return { tasks, projects, goals, recurrences, notes, total: this.exportCatalog.length };
  }

  private selectedExportFiles(selection: ExportSelection): BackupFileEntry[] {
    const files: BackupFileEntry[] = [];
    for (const entry of this.exportCatalog) {
      if (entry.group === 'tasks' && selection.tasks) {
        files.push({ path: entry.path, category: entry.category, content: entry.content });
      } else if (entry.group === 'projectGoals' && selection.projectGoals) {
        files.push({ path: entry.path, category: entry.category, content: entry.content });
      } else if (entry.group === 'notes' && selection.notes) {
        files.push({ path: entry.path, category: entry.category, content: entry.content });
      }
    }
    return files;
  }

  private buildExportBackup(selection: ExportSelection): TendBackup | null {
    if (!this.hasExportSelection(selection)) return null;
    const filesSelected = selection.tasks || selection.projectGoals || selection.notes;
    return buildBackup({
      appVersion: this.host.getVersion(),
      settings: selection.settings ? this.host.settings : null,
      files: filesSelected ? this.selectedExportFiles(selection) : null,
    });
  }

  private renderExport(parent: HTMLElement): void {
    const pane = parent.createDiv({ cls: 'tend-backup-pane' });
    const lead = pane.createDiv({ cls: 'tend-backup-pane-lead' });
    lead.createEl('strong', { text: t('backup.export.leadTitle') });
    lead.createSpan({ text: t('backup.export.leadNote') });

    if (this.exportFeedback) {
      this.renderExportFeedback(pane, this.exportFeedback);
    }

    const stack = pane.createDiv({ cls: 'tend-backup-stack' });
    const settingsCount = Object.keys(exportSettingsForBackup(this.host.settings)).length;

    // 配置卡片
    const settingsCard = stack.createEl('section', {
      cls:
        'tend-backup-card' +
        (this.exportSettings ? ' is-selected' : ' is-off'),
    });
    const settingsHead = settingsCard.createDiv({ cls: 'tend-backup-option-head' });
    const settingsLabel = settingsHead.createEl('label', {
      cls: 'tend-backup-check tend-backup-option-check',
    });
    this.checkbox(settingsLabel, {
      checked: this.exportSettings,
      ariaLabel: t('backup.export.settingsTitle'),
      onChange: (checked) => {
        this.exportSettings = checked;
        this.render();
      },
    });
    this.icon(settingsLabel, ICONS.sliders, 'tend-backup-option-icon');
    const settingsTitles = settingsLabel.createSpan({ cls: 'tend-backup-option-titles' });
    const settingsTitle = settingsTitles.createSpan({ cls: 'tend-backup-option-title' });
    settingsTitle.createSpan({ text: t('backup.export.settingsTitle') });
    settingsTitle.createSpan({ cls: 'tend-backup-option-en', text: t('backup.option.settingsEn') });
    settingsTitles.createSpan({ cls: 'tend-backup-option-sub', text: t('backup.export.settingsDesc') });
    settingsHead.createSpan({
      cls: 'tend-backup-badge',
      text: t('backup.export.items', { count: settingsCount }),
    });

    // 任务内容卡片
    const contentCard = stack.createEl('section', {
      cls:
        'tend-backup-card' +
        (this.exportContent ? ' is-selected' : ' is-off'),
    });
    const contentHead = contentCard.createDiv({ cls: 'tend-backup-option-head' });
    const contentLabel = contentHead.createEl('label', {
      cls: 'tend-backup-check tend-backup-option-check',
    });
    const contentInput = this.checkbox(contentLabel, {
      checked: this.exportContent,
      ariaLabel: t('backup.export.contentTitle'),
      onChange: (checked) => {
        this.exportContent = checked;
        this.render();
      },
    });
    this.icon(contentLabel, ICONS.layers, 'tend-backup-option-icon');
    const contentTitles = contentLabel.createSpan({ cls: 'tend-backup-option-titles' });
    const contentTitle = contentTitles.createSpan({ cls: 'tend-backup-option-title' });
    contentTitle.createSpan({ text: t('backup.export.contentTitle') });
    contentTitle.createSpan({ cls: 'tend-backup-option-en', text: t('backup.option.tasksEn') });
    contentTitles.createSpan({ cls: 'tend-backup-option-sub', text: t('backup.export.contentDesc') });

    const counts = this.countsForCatalog();
    const selection = this.exportSelection();
    const selectedFiles =
      (selection.tasks ? counts.tasks : 0) +
      (selection.projectGoals ? counts.projects + counts.goals + counts.recurrences : 0) +
      (selection.notes ? counts.notes : 0);
    contentHead.createSpan({
      cls: 'tend-backup-badge',
      text: t('backup.export.filesBadge', { selected: selectedFiles, total: counts.total }),
    });
    const expand = contentHead.createEl('button', {
      cls: 'tend-backup-expand',
      attr: {
        type: 'button',
        'aria-expanded': this.exportExpanded ? 'true' : 'false',
        'aria-controls': 'tend-backup-export-subs',
        'aria-label': this.exportExpanded
          ? t('backup.export.collapseAria')
          : t('backup.export.expandAria'),
        title: this.exportExpanded
          ? t('backup.export.collapseTitle')
          : t('backup.export.expandTitle'),
      },
    });
    setIcon(expand, ICONS.chevron);
    expand.addEventListener('click', () => {
      this.exportExpanded = !this.exportExpanded;
      this.render();
    });

    const anySub = this.exportSubs.tasks || this.exportSubs.projectGoals || this.exportSubs.notes;
    const allSub = this.exportSubs.tasks && this.exportSubs.projectGoals && this.exportSubs.notes;
    contentInput.indeterminate = Boolean(this.exportContent && anySub && !allSub);

    const subitems = contentCard.createDiv({
      cls: `tend-backup-subitems${this.exportContent ? '' : ' is-dim'}`,
      attr: { id: 'tend-backup-export-subs' },
    });
    if (!this.exportExpanded) subitems.hidden = true;

    const projectGoalCount = counts.projects + counts.goals + counts.recurrences;
    const subDefinitions: Array<{
      key: 'tasks' | 'projectGoals' | 'notes';
      icon: string;
      title: string;
      desc: string;
      count: number;
    }> = [
      {
        key: 'tasks',
        icon: ICONS.file,
        title: t('backup.export.tasksTitle'),
        desc: t('backup.export.tasksDesc'),
        count: counts.tasks,
      },
      {
        key: 'projectGoals',
        icon: ICONS.folder,
        title: t('backup.export.projectGoalsTitle'),
        desc: t('backup.export.projectGoalsDesc', {
          projects: counts.projects,
          goals: counts.goals,
          recurrences: counts.recurrences,
        }),
        count: projectGoalCount,
      },
      {
        key: 'notes',
        icon: ICONS.note,
        title: t('backup.export.notesTitle'),
        desc: t('backup.export.notesDesc', { count: counts.notes }),
        count: counts.notes,
      },
    ];

    for (const def of subDefinitions) {
      const row = subitems.createEl('label', {
        cls: `tend-backup-subitem${this.exportContent ? '' : ' is-dim'}`,
      });
      this.checkbox(row, {
        checked: this.exportContent && this.exportSubs[def.key],
        disabled: !this.exportContent,
        ariaLabel: def.title,
        onChange: (checked) => {
          this.exportSubs[def.key] = checked;
          this.render();
        },
      });
      this.icon(row, def.icon, 'tend-backup-subitem-icon');
      const info = row.createSpan({ cls: 'tend-backup-subitem-info' });
      info.createSpan({ cls: 'tend-backup-subitem-title', text: def.title });
      info.createSpan({ cls: 'tend-backup-subitem-desc', text: def.desc });
      row.createSpan({
        cls: 'tend-backup-subitem-meta',
        text: t('backup.export.filesCount', { count: def.count }),
      });
    }

    // 格式说明
    const formatNote = stack.createDiv({ cls: 'tend-backup-format-note' });
    this.icon(formatNote, ICONS.file, 'tend-backup-format-icon');
    const formatCopy = formatNote.createDiv({ cls: 'tend-backup-format-copy' });
    const formatTitle = formatCopy.createEl('strong');
    formatTitle.createSpan({ text: t('backup.export.formatTitle') });
    formatTitle.createSpan({ text: ' ' });
    formatTitle.createEl('code', { text: '.tend.json' });
    formatCopy.createSpan({ cls: 'tend-backup-format-desc', text: t('backup.export.formatDesc') });

    // 摘要
    const payload = this.buildExportBackup(selection);
    const hasSelection = Boolean(payload);
    const summary = stack.createDiv({
      cls: `tend-backup-summary${hasSelection ? '' : ' is-empty'}`,
    });
    const summaryMain = summary.createDiv({ cls: 'tend-backup-summary-main' });
    this.icon(summaryMain, hasSelection ? ICONS.archive : ICONS.info);
    if (hasSelection) {
      const parts: string[] = [];
      if (selection.settings) {
        parts.push(t('backup.export.summaryConfig', { count: settingsCount }));
      }
      if (selection.tasks) {
        parts.push(t('backup.export.summaryTasks', { count: counts.tasks }));
      }
      if (selection.projectGoals) {
        parts.push(
          t('backup.export.summaryProjectGoals', {
            projects: counts.projects,
            goals: counts.goals,
            recurrences: counts.recurrences,
          }),
        );
      }
      if (selection.notes) {
        parts.push(t('backup.export.summaryNotes', { count: counts.notes }));
      }
      summaryMain.createSpan({ text: parts.join(' · ') });
      const size = utf8ByteLength(JSON.stringify(payload, null, 2));
      summary.createSpan({
        cls: 'tend-backup-summary-size',
        text: t('backup.export.estimate', { size: formatByteSize(size) }),
      });
    } else {
      summaryMain.createSpan({ text: t('backup.export.empty') });
      const warn = summary.createSpan({ cls: 'tend-backup-summary-size is-warn' });
      this.icon(warn, ICONS.alertCircle);
      warn.createSpan({ text: t('backup.export.needOne') });
    }
  }

  private renderExportFeedback(parent: HTMLElement, feedback: ExportFeedback): void {
    const bar = parent.createDiv({ cls: 'tend-backup-success', attr: { role: 'status' } });
    this.icon(bar, ICONS.check, 'tend-backup-success-icon');
    const copy = bar.createDiv({ cls: 'tend-backup-success-copy' });
    copy.createSpan({ cls: 'tend-backup-success-title', text: t('backup.export.successTitle') });
    const meta = copy.createSpan({ cls: 'tend-backup-success-meta' });
    meta.createEl('code', { text: feedback.fileName });
    meta.createSpan({ text: ` · ${t('backup.export.successMeta', { size: formatByteSize(feedback.bytes) })}` });
    this.button(bar, {
      text: t('backup.export.testImport'),
      cls: 'is-secondary is-sm',
      icon: ICONS.upload,
      onClick: () => {
        const last = this.lastExport;
        if (!last) return;
        this.activeTab = 'import';
        this.loadImportText(last.json, last.fileName);
      },
    });
  }

  private renderExportFooter(parent: HTMLElement): void {
    const selection = this.exportSelection();
    const hasSelection = this.hasExportSelection(selection);
    const hint = parent.createDiv({
      cls: `tend-backup-foot-hint${hasSelection ? '' : ' is-warn'}`,
    });
    this.icon(hint, hasSelection ? ICONS.info : ICONS.alertCircle);
    hint.createSpan({ text: hasSelection ? t('backup.export.footerHint') : t('backup.export.needOne') });
    const actions = parent.createDiv({ cls: 'tend-backup-foot-actions' });
    this.button(actions, {
      text: t('backup.export.submit'),
      cls: 'is-primary',
      icon: ICONS.download,
      disabled: !hasSelection,
      onClick: () => this.doExport(),
    });
  }

  private triggerDownload(blob: Blob, fileName: string): void {
    const doc = this.modalEl.ownerDocument ?? activeDocument;
    const win = doc.defaultView ?? activeWindow;
    const urlApi = typeof URL === 'undefined' ? null : URL;
    if (!urlApi || typeof urlApi.createObjectURL !== 'function') return;
    const url = urlApi.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    link.classList.add('tend-backup-download-link');
    doc.body.appendChild(link);
    link.click();
    link.remove();
    win.setTimeout(() => urlApi.revokeObjectURL(url), 2000);
  }

  private doExport(): void {
    const selection = this.exportSelection();
    const payload = this.buildExportBackup(selection);
    if (!payload) return;
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const bytes = blob.size || utf8ByteLength(json);
    const fileName = buildBackupFileName(new Date());
    this.triggerDownload(blob, fileName);
    this.lastExport = { json, fileName };
    this.exportFeedback = { fileName, bytes };
    this.render();
  }

  // ---- 导入 ----

  private computeImportPlan(backup: TendBackup | null): ImportPlan | null {
    if (!backup || !backup.contents.hasData || !backup.data) return null;
    const files = backup.data.files;
    const existingPaths = new Set(this.app.vault.getMarkdownFiles().map((file) => file.path));
    return planBackupImport(files, {
      existingPaths,
      exists: (path) => this.app.vault.getAbstractFileByPath(path) !== null,
      policy: this.importState.policy,
      now: new Date(),
    });
  }

  private parseErrorMessage(error: BackupParseError, detail?: string): ImportErrorState {
    switch (error) {
      case 'invalid-json':
        return { key: 'backup.import.error.invalidJson' };
      case 'not-object':
        return { key: 'backup.import.error.notObject' };
      case 'invalid-format':
        return { key: 'backup.import.error.invalidFormat' };
      case 'invalid-schema':
        return { key: 'backup.import.error.invalidSchema' };
      case 'unsupported-schema':
        return { key: 'backup.import.error.unsupportedSchema', vars: { version: detail ?? '' } };
      case 'invalid-version':
        return { key: 'backup.import.error.invalidVersion' };
      case 'invalid-exported-at':
        return { key: 'backup.import.error.invalidExportedAt' };
      case 'invalid-contents':
        return { key: 'backup.import.error.invalidContents' };
      case 'inconsistent-contents':
        return { key: 'backup.import.error.inconsistent' };
      case 'invalid-settings':
        return { key: 'backup.import.error.invalidSettings' };
      case 'invalid-data':
        return { key: 'backup.import.error.invalidData' };
      case 'invalid-file':
        return { key: 'backup.import.error.invalidFile', vars: { index: detail ?? '?' } };
      case 'empty':
        return { key: 'backup.import.error.empty' };
    }
  }

  private resetImport(): void {
    this.importState = this.createInitialImportState();
    this.render();
  }

  private showImportError(error: ImportErrorState): void {
    this.activeTab = 'import';
    const next = this.createInitialImportState();
    next.error = error;
    this.importState = next;
    this.render();
  }

  private loadImportText(rawText: string, fileName: string): boolean {
    const parsed = parseBackupText(rawText);
    if (!parsed.ok) {
      this.showImportError(this.parseErrorMessage(parsed.error, parsed.detail));
      return false;
    }
    const backup = parsed.backup;
    this.activeTab = 'import';
    const hasSettings = backup.contents.hasSettings && Boolean(backup.settings);
    const hasData = backup.contents.hasData && Boolean(backup.data && backup.data.files.length > 0);
    this.importState = {
      step: 2,
      fileName,
      rawText,
      backup,
      cfgInclude: hasSettings,
      keepRoot: true,
      dataInclude: hasData,
      policy: 'skip',
      executing: false,
      result: null,
      error: null,
      plan: null,
    };
    this.importState.plan = this.computeImportPlan(backup);
    this.render();
    return true;
  }

  private async handleFile(file: File | null | undefined): Promise<void> {
    if (!file) return;
    if (!/\.json$/i.test(file.name)) {
      this.showImportError({ key: 'backup.import.error.fileType' });
      return;
    }
    if (file.size === 0) {
      this.showImportError({ key: 'backup.import.error.emptyFile' });
      return;
    }
    let text = '';
    try {
      text = await readFileText(file);
    } catch {
      this.showImportError({ key: 'backup.import.error.readFailed' });
      return;
    }
    this.loadImportText(text, file.name);
  }

  private renderImport(parent: HTMLElement): void {
    if (this.importState.step === 3) {
      if (this.importState.executing) {
        this.renderImportExecuting(parent);
        return;
      }
      if (this.importState.result) {
        this.renderImportResult(parent);
        return;
      }
    }
    if (this.importState.step === 2 && this.importState.backup) {
      this.renderImportPreview(parent);
      return;
    }
    this.renderImportStepOne(parent);
  }

  private renderStepper(parent: HTMLElement): void {
    const current = Math.min(3, Math.max(1, this.importState.step));
    const labels = [
      t('backup.import.step.select'),
      t('backup.import.step.preview'),
      t('backup.import.step.result'),
    ];
    const list = parent.createEl('ol', {
      cls: 'tend-backup-stepper',
      attr: { 'aria-label': t('backup.import.stepperAria') },
    });
    labels.forEach((label, index) => {
      const stepNumber = index + 1;
      const cls =
        stepNumber < current
          ? 'tend-backup-step is-done'
          : stepNumber === current
            ? 'tend-backup-step is-active'
            : 'tend-backup-step';
      const item = list.createEl('li', {
        cls,
        attr: stepNumber === current ? { 'aria-current': 'step' } : {},
      });
      const num = item.createSpan({ cls: 'tend-backup-step-num', attr: { 'aria-hidden': 'true' } });
      if (stepNumber < current) setIcon(num, ICONS.check);
      else num.textContent = String(stepNumber);
      item.createSpan({ cls: 'tend-backup-step-label', text: label });
    });
  }

  private renderImportStepOne(parent: HTMLElement): void {
    const pane = parent.createDiv({ cls: 'tend-backup-pane' });
    this.renderStepper(pane);

    const dropzone = pane.createDiv({
      cls: 'tend-backup-dropzone',
      attr: {
        role: 'button',
        tabindex: '0',
        'aria-label': t('backup.import.dropAria'),
      },
    });
    const dropIcon = dropzone.createSpan({ cls: 'tend-backup-drop-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(dropIcon, ICONS.upload);
    const dropTitle = dropzone.createSpan({ cls: 'tend-backup-drop-title' });
    dropTitle.createSpan({ text: t('backup.import.dropTitlePrefix') });
    dropTitle.createSpan({ text: ' ' });
    dropTitle.createEl('code', { text: '.tend.json' });
    dropTitle.createSpan({ text: ' ' });
    dropTitle.createSpan({ text: t('backup.import.dropTitleSuffix') });
    dropzone.createSpan({ cls: 'tend-backup-drop-sub', text: t('backup.import.dropSub') });
    const cta = dropzone.createSpan({ cls: 'tend-backup-drop-cta' });
    this.icon(cta, ICONS.folder);
    cta.createSpan({ text: t('backup.import.pick') });

    const input = pane.createEl('input', {
      cls: 'tend-backup-file-input',
      attr: {
        type: 'file',
        accept: '.json,.tend.json',
        tabindex: '-1',
        'aria-hidden': 'true',
      },
    });
    const openPicker = (): void => input.click();
    dropzone.addEventListener('click', openPicker);
    dropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openPicker();
      }
    });
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('is-dragging');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragging');
    });
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragging');
      const file = event.dataTransfer?.files?.[0];
      if (file) void this.handleFile(file);
    });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void this.handleFile(file);
    });

    if (this.importState.error) {
      const error = pane.createDiv({
        cls: 'tend-backup-error',
        attr: { role: 'alert' },
      });
      this.icon(error, ICONS.alertCircle);
      const copy = error.createDiv({ cls: 'tend-backup-error-copy' });
      copy.createEl('strong', { text: t('backup.import.errorTitle') });
      copy.createSpan({
        text: t(this.importState.error.key, this.importState.error.vars),
      });
    }

    const localNote = pane.createEl('p', { cls: 'tend-backup-local-note' });
    this.icon(localNote, ICONS.shield);
    localNote.createSpan({ text: t('backup.import.localNote') });
  }

  private formatSettingValue(key: BackupSettingKey | 'theme', value: unknown, current: TendSettings): string {
    if (value === undefined || value === null) return '—';
    switch (key) {
      case 'theme':
        return this.formatTheme(current);
      case 'skinMode':
        return isSkinMode(value) ? skinModeLabel(value) : formatSettingScalar(value);
      case 'palette':
        return isPalette(value) ? paletteLabel(value) : formatSettingScalar(value);
      case 'lastView':
        if (!isViewId(value)) return formatSettingScalar(value);
        return VIEWS.find((view) => view.id === value)?.title ?? formatSettingScalar(value);
      case 'todoList':
        return isTodoListId(value) ? todoListLabel(value) : formatSettingScalar(value);
      case 'newTaskLanding':
        if (!isNewTaskLanding(value)) return formatSettingScalar(value);
        if (value === 'inbox') return t('settings.landing.inbox');
        if (value === 'daily') return t('settings.landing.daily');
        return t('settings.landing.current');
      case 'tasksCompat':
        return typeof value === 'boolean'
          ? value
            ? t('backup.value.on')
            : t('backup.value.off')
          : formatSettingScalar(value);
      case 'scanInclude':
      case 'scanExclude':
        if (!Array.isArray(value)) return formatSettingScalar(value);
        return value.length
          ? value.map((item) => formatSettingScalar(item)).join(' · ')
          : '—';
      case 'rootFolder':
      case 'dailyTaskFolder':
      case 'nickname':
      case 'motto':
      case 'lifetimeStartDate':
        return formatSettingScalar(value);
      case 'todoCollapsed':
      case 'todoHideCompleted':
        return typeof value === 'boolean'
          ? value
            ? t('backup.value.on')
            : t('backup.value.off')
          : formatSettingScalar(value);
    }
  }

  private formatTheme(settings: TendSettings): string {
    return `${paletteLabel(settings.palette)} · ${skinModeLabel(settings.skinMode)}`;
  }

  private buildConfigRows(
    raw: Record<string, unknown>,
    keepRoot: boolean,
    plan: SettingsImportPlan,
  ): ConfigRow[] {
    const current = this.host.settings;
    const rows: ConfigRow[] = [];
    const present = (key: string): boolean => hasOwn(raw, key);
    if (present('palette') || present('skinMode')) {
      const previewSettings: TendSettings = {
        ...current,
        palette: isPalette(raw.palette) ? raw.palette : current.palette,
        skinMode: isSkinMode(raw.skinMode) ? raw.skinMode : current.skinMode,
      };
      rows.push({
        key: 'theme',
        label: t('backup.setting.theme'),
        current: this.formatTheme(current),
        backup: this.formatTheme(previewSettings),
        changed:
          plan.changedKeys.includes('palette') || plan.changedKeys.includes('skinMode'),
        kept: false,
      });
    }

    const simple: Array<{ key: BackupSettingKey; label: string; keptKey?: boolean }> = [
      { key: 'lastView', label: t('backup.setting.lastView') },
      { key: 'todoList', label: t('backup.setting.todoList') },
      { key: 'rootFolder', label: t('settings.rootFolder'), keptKey: true },
      { key: 'dailyTaskFolder', label: t('settings.dailyFolder'), keptKey: true },
      { key: 'scanInclude', label: t('settings.scanInclude') },
      { key: 'scanExclude', label: t('settings.scanExclude') },
      { key: 'newTaskLanding', label: t('settings.newTaskLanding') },
      { key: 'tasksCompat', label: t('settings.tasksCompat') },
      { key: 'nickname', label: t('settings.nickname') },
      { key: 'motto', label: t('settings.motto') },
      { key: 'lifetimeStartDate', label: t('settings.lifetime') },
    ];

    for (const def of simple) {
      if (!present(def.key)) continue;
      rows.push({
        key: def.key,
        label: def.label,
        current: this.formatSettingValue(def.key, current[def.key], current),
        backup: this.formatSettingValue(def.key, raw[def.key], current),
        changed: plan.changedKeys.includes(def.key),
        kept: Boolean(keepRoot && def.keptKey),
      });
    }
    return rows;
  }

  private renderConfigCard(
    parent: HTMLElement,
    backup: TendBackup,
  ): void {
    const has = backup.contents.hasSettings && Boolean(backup.settings);
    const include = has && this.importState.cfgInclude;
    const card = parent.createEl('section', {
      cls:
        'tend-backup-card tend-backup-import-card' +
        (has ? '' : ' is-unavailable') +
        (include ? ' is-selected' : ' is-off'),
    });
    const head = card.createDiv({ cls: 'tend-backup-option-head' });
    const label = head.createEl('label', {
      cls: 'tend-backup-check tend-backup-option-check',
    });
    this.checkbox(label, {
      checked: include,
      disabled: !has,
      ariaLabel: t('backup.import.configTitle'),
      onChange: (checked) => {
        if (!has) return;
        this.importState.cfgInclude = checked;
        this.render();
      },
    });
    this.icon(label, ICONS.sliders, 'tend-backup-option-icon');
    const titles = label.createSpan({ cls: 'tend-backup-option-titles' });
    const title = titles.createSpan({ cls: 'tend-backup-option-title' });
    title.createSpan({ text: t('backup.import.configTitle') });
    title.createSpan({ cls: 'tend-backup-option-en', text: t('backup.option.settingsEn') });
    titles.createSpan({ cls: 'tend-backup-option-sub', text: t('backup.import.configDesc') });

    if (!has || !backup.settings) {
      head.createSpan({ cls: 'tend-backup-tag', text: t('backup.import.configMissingBadge') });
      const note = card.createEl('p', { cls: 'tend-backup-unavailable-note' });
      this.icon(note, ICONS.info);
      note.createSpan({ text: t('backup.import.configMissingNote') });
      return;
    }

    const raw = backup.settings;
    const settingsCount = Object.keys(raw).length;
    head.createSpan({
      cls: 'tend-backup-badge',
      text: t('backup.export.items', { count: settingsCount }),
    });

    if (!include) {
      const off = card.createEl('p', { cls: 'tend-backup-off-note' });
      this.icon(off, ICONS.info);
      off.createSpan({ text: t('backup.import.offConfig') });
      return;
    }

    const plan = planSettingsImport(this.host.settings, raw, {
      keepRoot: this.importState.keepRoot,
    });
    const detail = card.createDiv({ cls: 'tend-backup-detail' });
    const detailHead = detail.createDiv({ cls: 'tend-backup-detail-head' });
    detailHead.createSpan({ text: t('backup.import.previewHead') });
    detailHead.createSpan({
      cls: 'tend-backup-detail-meta',
      text: t('backup.import.appliedSummary', {
        applied: plan.appliedKeys.length,
        changes:
          plan.changedKeys.length > 0
            ? t('backup.import.changesSome', { count: plan.changedKeys.length })
            : t('backup.import.changesNone'),
      }),
    });

    const table = detail.createDiv({
      cls: 'tend-backup-cfg-table',
      attr: { role: 'table', 'aria-label': t('backup.import.previewHead') },
    });
    const headRow = table.createDiv({ cls: 'tend-backup-cfg-row tend-backup-cfg-head', attr: { role: 'row' } });
    headRow.createSpan({ attr: { role: 'columnheader' }, text: t('backup.import.cfgItem') });
    headRow.createSpan({ attr: { role: 'columnheader' }, text: t('backup.import.cfgCurrent') });
    headRow.createSpan({ attr: { role: 'columnheader' }, text: t('backup.import.cfgBackup') });

    const rows = this.buildConfigRows(raw, this.importState.keepRoot, plan);
    if (rows.length === 0) {
      table.createDiv({ cls: 'tend-backup-cfg-empty', text: t('backup.import.cfgEmpty') });
    } else {
      for (const row of rows) {
        const rowEl = table.createDiv({
          cls:
            'tend-backup-cfg-row' +
            (row.changed ? ' is-changed' : '') +
            (row.kept ? ' is-kept' : ''),
          attr: { role: 'row' },
        });
        rowEl.createSpan({ cls: 'tend-backup-cfg-key', attr: { role: 'rowheader' }, text: row.label });
        rowEl.createSpan({ cls: 'tend-backup-cfg-current', attr: { role: 'cell' }, text: row.current });
        const backupCell = rowEl.createSpan({ cls: 'tend-backup-cfg-backup', attr: { role: 'cell' } });
        backupCell.createSpan({ cls: 'tend-backup-cfg-arrow', attr: { 'aria-hidden': 'true' }, text: '→' });
        backupCell.createSpan({ cls: 'tend-backup-cfg-val', text: row.backup });
        if (row.kept) {
          backupCell.createSpan({ cls: 'tend-backup-keep-tag', text: t('backup.import.keepTag') });
        }
      }
    }

    const keepLabel = detail.createEl('label', { cls: 'tend-backup-keep-root' });
    this.checkbox(keepLabel, {
      checked: this.importState.keepRoot,
      ariaLabel: t('backup.import.keepRoot'),
      onChange: (checked) => {
        this.importState.keepRoot = checked;
        this.render();
      },
    });
    const keepText = keepLabel.createSpan({ cls: 'tend-backup-keep-text' });
    keepText.createEl('b', { text: t('backup.import.keepRoot') });
    keepText.createEl('small', { text: t('backup.import.keepRootDesc') });
  }

  private renderDataCard(parent: HTMLElement, backup: TendBackup): void {
    const files = backup.contents.hasData && backup.data ? backup.data.files : [];
    const available = backup.contents.hasData && files.length > 0;
    const include = available && this.importState.dataInclude;
    const card = parent.createEl('section', {
      cls:
        'tend-backup-card tend-backup-import-card' +
        (available ? '' : ' is-unavailable') +
        (include ? ' is-selected' : ' is-off'),
    });
    const head = card.createDiv({ cls: 'tend-backup-option-head' });
    const label = head.createEl('label', {
      cls: 'tend-backup-check tend-backup-option-check',
    });
    this.checkbox(label, {
      checked: include,
      disabled: !available,
      ariaLabel: t('backup.import.dataTitle'),
      onChange: (checked) => {
        if (!available) return;
        this.importState.dataInclude = checked;
        this.render();
      },
    });
    this.icon(label, ICONS.layers, 'tend-backup-option-icon');
    const titles = label.createSpan({ cls: 'tend-backup-option-titles' });
    const title = titles.createSpan({ cls: 'tend-backup-option-title' });
    title.createSpan({ text: t('backup.import.dataTitle') });
    title.createSpan({ cls: 'tend-backup-option-en', text: t('backup.option.tasksEn') });
    titles.createSpan({ cls: 'tend-backup-option-sub', text: t('backup.import.dataDesc') });

    if (!available) {
      head.createSpan({ cls: 'tend-backup-tag', text: t('backup.import.dataMissingBadge') });
      const note = card.createEl('p', { cls: 'tend-backup-unavailable-note' });
      this.icon(note, ICONS.info);
      note.createSpan({ text: t('backup.import.dataMissingNote') });
      return;
    }

    head.createSpan({
      cls: 'tend-backup-badge',
      text: t('backup.export.filesCount', { count: files.length }),
    });

    if (!include) {
      const off = card.createEl('p', { cls: 'tend-backup-off-note' });
      this.icon(off, ICONS.info);
      off.createSpan({ text: t('backup.import.offData') });
      return;
    }

    const plan = this.importState.plan ?? this.computeImportPlan(backup);
    if (plan) this.importState.plan = plan;
    const added = plan?.added ?? 0;
    const conflicts = plan?.conflicts ?? 0;
    const invalid = plan?.invalid ?? 0;
    const invalidPaths = plan?.invalidPaths ?? [];

    const detail = card.createDiv({ cls: 'tend-backup-detail' });
    const overview = detail.createDiv({ cls: 'tend-backup-data-overview' });
    const main = overview.createDiv({ cls: 'tend-backup-data-main' });
    main.createSpan({
      cls: 'tend-backup-data-total',
      text: t('backup.import.dataTotal', { count: files.length }),
    });
    const breakdown = main.createSpan({ cls: 'tend-backup-data-breakdown' });
    breakdown.createSpan({ cls: 'is-new', text: t('backup.import.dataNew', { count: added }) });
    breakdown.createEl('i', { attr: { 'aria-hidden': 'true' } });
    breakdown.createSpan({
      cls: conflicts ? 'is-conflict' : '',
      text: t('backup.import.dataConflicts', { count: conflicts }),
    });
    if (invalid > 0) {
      breakdown.createEl('i', { attr: { 'aria-hidden': 'true' } });
      breakdown.createSpan({
        cls: 'is-invalid',
        text: t('backup.import.dataInvalid', { count: invalid }),
      });
    }

    const chipCounts: Record<BackupCategory, number> = {
      tasks: 0,
      projects: 0,
      goals: 0,
      notes: 0,
    };
    for (const file of files) {
      if (isBackupCategory(file.category)) chipCounts[file.category] += 1;
    }
    const chips = overview.createDiv({ cls: 'tend-backup-data-chips' });
    for (const category of ['tasks', 'projects', 'goals', 'notes'] as const) {
      const count = chipCounts[category];
      if (!count) continue;
      const chip = chips.createSpan({ cls: 'tend-backup-data-chip' });
      chip.createSpan({ text: t(`backup.chip.${category}`) });
      chip.createEl('b', { text: String(count) });
    }

    if (invalid > 0) {
      const invalidNote = detail.createDiv({ cls: 'tend-backup-invalid-note', attr: { role: 'status' } });
      this.icon(invalidNote, ICONS.alert);
      invalidNote.createSpan({
        text: t('backup.import.dataInvalidNote', { count: invalid }),
      });
      const list = detail.createDiv({ cls: 'tend-backup-invalid-list' });
      for (const path of invalidPaths) {
        list.createEl('code', { text: path });
      }
    }

    if (conflicts > 0) {
      const stamp = plan?.stamp ?? formatLocalDateStamp(new Date());
      const fieldset = detail.createEl('fieldset', { cls: 'tend-backup-policy-set' });
      fieldset.createEl('legend', { text: t('backup.import.policyTitle') });
      const policyList = fieldset.createDiv({ cls: 'tend-backup-policy-list' });

      const policies: Array<{
        value: ConflictPolicy;
        title: string;
        desc: string;
        recommended?: boolean;
      }> = [
        {
          value: 'skip',
          title: t('backup.import.policySkip'),
          desc: t('backup.import.policySkipDesc', { count: conflicts }),
          recommended: true,
        },
        {
          value: 'rename',
          title: t('backup.import.policyRename'),
          desc: t('backup.import.policyRenameDesc', { date: stamp }),
        },
        {
          value: 'overwrite',
          title: t('backup.import.policyOverwrite'),
          desc: t('backup.import.policyOverwriteDesc'),
        },
      ];

      for (const policy of policies) {
        const selected = this.importState.policy === policy.value;
        const row = policyList.createEl('label', {
          cls: `tend-backup-policy${selected ? ' is-selected' : ''}`,
        });
        this.radio(row, {
          name: 'tend-backup-conflict-policy',
          value: policy.value,
          checked: selected,
          onChange: () => {
            this.importState.policy = policy.value;
            this.importState.plan = this.computeImportPlan(backup);
            this.render();
          },
        });
        const body = row.createSpan({ cls: 'tend-backup-policy-body' });
        const titleRow = body.createSpan({ cls: 'tend-backup-policy-title-row' });
        titleRow.createSpan({ cls: 'tend-backup-policy-title', text: policy.title });
        if (policy.recommended) {
          titleRow.createSpan({ cls: 'tend-backup-rec-tag', text: t('backup.import.recommended') });
        }
        body.createSpan({ cls: 'tend-backup-policy-desc', text: policy.desc });
      }

      if (this.importState.policy === 'overwrite') {
        const risk = detail.createDiv({ cls: 'tend-backup-risk', attr: { role: 'alert' } });
        this.icon(risk, ICONS.alert);
        const riskCopy = risk.createDiv({ cls: 'tend-backup-risk-copy' });
        riskCopy.createEl('strong', { text: t('backup.import.riskTitle') });
        riskCopy.createEl('p', {
          text: t('backup.import.riskDesc', { count: conflicts }),
        });
      }
    } else {
      const noConflict = detail.createEl('p', { cls: 'tend-backup-no-conflict' });
      this.icon(noConflict, ICONS.checkCircle);
      noConflict.createSpan({
        text: t('backup.import.noConflicts', { count: files.length - invalid }),
      });
    }
  }

  private renderImportPreview(parent: HTMLElement): void {
    const backup = this.importState.backup;
    if (!backup) return;
    const pane = parent.createDiv({ cls: 'tend-backup-pane' });
    this.renderStepper(pane);

    const bar = pane.createDiv({ cls: 'tend-backup-bar' });
    this.icon(bar, ICONS.fileCheck, 'tend-backup-bar-icon');
    const info = bar.createDiv({ cls: 'tend-backup-bar-info' });
    const nameRow = info.createDiv({ cls: 'tend-backup-bar-name' });
    const strong = nameRow.createEl('strong', { text: this.importState.fileName });
    strong.title = this.importState.fileName;
    const validTag = nameRow.createSpan({ cls: 'tend-backup-valid-tag' });
    this.icon(validTag, ICONS.check);
    validTag.createSpan({ text: t('backup.import.validTag') });

    const meta = info.createDiv({ cls: 'tend-backup-bar-meta' });
    const exportedText = formatLocalDateTime(backup.exportedAt);
    meta.createSpan({
      text: t('backup.import.exportedAt', {
        time: exportedText || t('backup.import.unknownTime'),
      }),
    });
    meta.createEl('i', { attr: { 'aria-hidden': 'true' } });
    const versionText = backup.appVersion
      ? backup.appVersion.startsWith('v')
        ? backup.appVersion
        : `v${backup.appVersion}`
      : t('backup.import.unknownVersion');
    meta.createSpan({ text: t('backup.import.sourceVersion', { version: versionText }) });
    meta.createEl('i', { attr: { 'aria-hidden': 'true' } });
    meta.createSpan({
      text: t('backup.import.schema', { version: String(backup.schemaVersion) }),
    });

    this.button(bar, {
      text: t('backup.import.replaceFile'),
      cls: 'is-secondary is-sm',
      icon: ICONS.swap,
      onClick: () => this.resetImport(),
    });

    const cards = pane.createDiv({ cls: 'tend-backup-cards' });
    this.renderConfigCard(cards, backup);
    this.renderDataCard(cards, backup);
  }

  private renderImportExecuting(parent: HTMLElement): void {
    const pane = parent.createDiv({ cls: 'tend-backup-pane' });
    this.renderStepper(pane);
    const card = pane.createDiv({
      cls: 'tend-backup-progress',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    card.createSpan({ cls: 'tend-backup-spinner', attr: { 'aria-hidden': 'true' } });
    const copy = card.createDiv({ cls: 'tend-backup-progress-copy' });
    copy.createEl('h2', { text: t('backup.import.executingTitle') });
    copy.createEl('p', { text: t('backup.import.executingDesc') });
    const track = card.createDiv({
      cls: 'tend-backup-progress-track',
      attr: {
        role: 'progressbar',
        'aria-label': t('backup.import.progressAria'),
        'aria-valuemin': '0',
        'aria-valuemax': '100',
      },
    });
    track.createSpan({ cls: 'tend-backup-progress-fill' });
  }

  private resultTile(
    parent: HTMLElement,
    label: string,
    value: number,
    unit: string,
    sub: string,
    extraClass = '',
  ): void {
    const tile = parent.createDiv({
      cls: `tend-backup-result-tile${extraClass ? ` ${extraClass}` : ''}`,
    });
    tile.createSpan({ cls: 'tend-backup-tile-label', text: label });
    const valueEl = tile.createEl('strong', { cls: 'tend-backup-tile-value' });
    valueEl.createSpan({ text: String(value) });
    valueEl.createEl('small', { text: unit });
    tile.createSpan({ cls: 'tend-backup-tile-sub', text: sub });
  }

  private renderImportResult(parent: HTMLElement): void {
    const result = this.importState.result;
    const pane = parent.createDiv({ cls: 'tend-backup-pane' });
    this.renderStepper(pane);
    if (!result) {
      const fallback = pane.createEl('p', { cls: 'tend-backup-off-note' });
      this.icon(fallback, ICONS.info);
      fallback.createSpan({ text: t('backup.import.fallback') });
      return;
    }

    const card = pane.createDiv({ cls: 'tend-backup-result' });
    const hero = card.createDiv({ cls: 'tend-backup-result-hero' });
    this.icon(hero, ICONS.check, 'tend-backup-result-mark');
    const copy = hero.createDiv({ cls: 'tend-backup-result-copy' });
    copy.createSpan({ cls: 'tend-backup-result-eyebrow', text: t('backup.import.completeEyebrow') });
    copy.createEl('h2', { text: t('backup.import.completeTitle') });
    const desc = copy.createEl('p');
    desc.createSpan({ text: t('backup.import.completeDescPrefix') });
    desc.createSpan({ text: ' ' });
    desc.createEl('code', { text: result.fileName });
    desc.createSpan({ text: ' ' });
    desc.createSpan({ text: t('backup.import.completeDescSuffix') });

    const grid = card.createDiv({ cls: 'tend-backup-result-grid' });
    const cfgSub =
      result.configApplied > 0
        ? result.rootKept
          ? t('backup.import.result.configSubKept')
          : t('backup.import.result.configSub')
        : t('backup.import.result.configSubNone');
    const addSub =
      result.added > 0
        ? t('backup.import.result.addedSub')
        : t('backup.import.result.addedSubNone');
    const skipSub =
      result.skipped > 0
        ? result.invalid > 0
          ? t('backup.import.result.skippedSubInvalid')
          : t('backup.import.result.skippedSub')
        : t('backup.import.result.skippedSubNone');
    const renameSub =
      result.renamed > 0
        ? t('backup.import.result.renamedSub', { date: formatLocalDateStamp(new Date()) })
        : t('backup.import.result.renamedSubNone');
    const overSub =
      result.overwritten > 0
        ? t('backup.import.result.overwrittenSub')
        : t('backup.import.result.overwrittenSubNone');
    const failSub =
      result.failed === 0
        ? t('backup.import.result.failedSubNone')
        : t('backup.import.result.failedSubSome');
    this.resultTile(
      grid,
      t('backup.import.result.config'),
      result.configApplied,
      t('backup.import.result.unitConfig'),
      cfgSub,
      result.configApplied > 0 ? 'is-accent' : '',
    );
    this.resultTile(
      grid,
      t('backup.import.result.added'),
      result.added,
      t('backup.import.result.unitFile'),
      addSub,
    );
    this.resultTile(
      grid,
      t('backup.import.result.skipped'),
      result.skipped,
      t('backup.import.result.unitFile'),
      skipSub,
    );
    this.resultTile(
      grid,
      t('backup.import.result.renamed'),
      result.renamed,
      t('backup.import.result.unitFile'),
      renameSub,
    );
    this.resultTile(
      grid,
      t('backup.import.result.overwritten'),
      result.overwritten,
      t('backup.import.result.unitFile'),
      overSub,
    );
    this.resultTile(
      grid,
      t('backup.import.result.failed'),
      result.failed,
      t('backup.import.result.unitFile'),
      failSub,
      result.failed === 0 ? 'is-ok' : '',
    );

    let note = t('backup.import.result.noteNone');
    if (result.configApplied > 0 && result.totalFiles > 0) {
      note = t('backup.import.result.noteConfigFiles', {
        config: result.configApplied,
        files: result.totalFiles,
        failed: result.failed,
      });
    } else if (result.configApplied > 0) {
      note = t('backup.import.result.noteConfigOnly', {
        config: result.configApplied,
        failed: result.failed,
      });
    } else if (result.totalFiles > 0) {
      note =
        result.conflicts > 0
          ? t('backup.import.result.noteFilesOnly', {
              policy: this.policyLabel(result.policy),
              files: result.totalFiles,
              failed: result.failed,
            })
          : t('backup.import.result.noteFilesNoConflict', {
              files: result.totalFiles,
              failed: result.failed,
            });
    }
    if (result.configApplied > 0 && result.rootKept) {
      note += ` ${t('backup.import.result.noteRootKept', { root: result.rootFolder })}`;
    }
    if (result.invalid > 0) {
      note += ` ${t('backup.import.result.noteInvalid', { count: result.invalid })}`;
    }
    const noteEl = card.createEl('p', { cls: 'tend-backup-result-note' });
    this.icon(noteEl, ICONS.shield);
    noteEl.createSpan({ text: note });
  }

  private policyLabel(policy: ConflictPolicy): string {
    if (policy === 'rename') return t('backup.import.policyRename');
    if (policy === 'overwrite') return t('backup.import.policyOverwrite');
    return t('backup.import.policySkip');
  }

  private renderImportFooter(parent: HTMLElement): void {
    const state = this.importState;
    if (state.step === 1) {
      const hint = parent.createDiv({ cls: 'tend-backup-foot-hint' });
      this.icon(hint, ICONS.info);
      hint.createSpan({ text: t('backup.import.footerSelectHint') });
      const actions = parent.createDiv({ cls: 'tend-backup-foot-actions' });
      this.button(actions, {
        text: t('ui.modal.close'),
        cls: 'is-secondary',
        onClick: () => this.close(),
      });
      return;
    }

    if (state.step === 3 && state.executing) {
      const hint = parent.createDiv({ cls: 'tend-backup-foot-hint' });
      this.icon(hint, ICONS.clock);
      hint.createSpan({ text: t('backup.import.footerExecuting') });
      const actions = parent.createDiv({ cls: 'tend-backup-foot-actions' });
      this.button(actions, {
        text: t('backup.import.importing'),
        cls: 'is-primary',
        icon: ICONS.upload,
        disabled: true,
      });
      return;
    }

    if (state.step === 3 && state.result) {
      const failed = state.result.failed;
      const hint = parent.createDiv({ cls: 'tend-backup-foot-hint' });
      this.icon(hint, ICONS.checkCircle);
      hint.createSpan({ text: t('backup.import.result.footerHint', { failed }) });
      const actions = parent.createDiv({ cls: 'tend-backup-foot-actions' });
      this.button(actions, {
        text: t('backup.import.finish'),
        cls: 'is-secondary',
        onClick: () => this.close(),
      });
      this.button(actions, {
        text: t('backup.import.continue'),
        cls: 'is-primary',
        icon: ICONS.upload,
        onClick: () => this.resetImport(),
      });
      return;
    }

    const backup = state.backup;
    const settingsPlan =
      state.cfgInclude && backup?.settings
        ? planSettingsImport(this.host.settings, backup.settings, { keepRoot: state.keepRoot })
        : null;
    const configApplied = settingsPlan?.appliedKeys.length ?? 0;
    const filesCount =
      state.dataInclude && backup?.data ? backup.data.files.length : 0;
    const plan = filesCount > 0 ? state.plan ?? this.computeImportPlan(backup) : null;
    const any = configApplied > 0 || filesCount > 0;
    const hint = parent.createDiv({
      cls: `tend-backup-foot-hint${any ? '' : ' is-warn'}`,
    });
    this.icon(hint, any ? ICONS.info : ICONS.alertCircle);
    if (any) {
      const actionsText: string[] = [];
      if (configApplied > 0 && backup?.settings) {
        const rootKeysPresent = hasOwn(backup.settings, 'rootFolder') || hasOwn(backup.settings, 'dailyTaskFolder');
        actionsText.push(
          state.keepRoot && rootKeysPresent
            ? t('backup.import.footerWriteConfigKeep', { count: configApplied })
            : t('backup.import.footerWriteConfig', { count: configApplied }),
        );
      }
      if (filesCount > 0) {
        const conflicts = plan?.conflicts ?? 0;
        actionsText.push(
          conflicts > 0
            ? t('backup.import.footerProcessFiles', {
                count: filesCount,
                policy: this.policyLabel(state.policy),
              })
            : t('backup.import.footerProcessFilesNoConflict', { count: filesCount }),
        );
      }
      hint.createSpan({
        text: t('backup.import.footerWill', { actions: actionsText.join(' · ') }),
      });
    } else {
      hint.createSpan({ text: t('backup.import.needOne') });
    }
    const actions = parent.createDiv({ cls: 'tend-backup-foot-actions' });
    this.button(actions, {
      text: t('backup.import.start'),
      cls: 'is-primary',
      icon: ICONS.upload,
      disabled: !any || state.executing,
      onClick: () => void this.startImport(),
    });
  }

  private async ensureVaultFolder(folder: string): Promise<void> {
    const normalized = folder.replace(/^\/+|\/+$/g, '');
    if (!normalized) return;
    const segments = normalized.split('/');
    let current = '';
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (this.app.vault.getAbstractFileByPath(current)) continue;
      try {
        await this.app.vault.createFolder(current);
      } catch (error) {
        if (!this.app.vault.getAbstractFileByPath(current)) throw error;
      }
    }
  }

  private async startImport(): Promise<void> {
    const state = this.importState;
    if (state.executing || state.step !== 2 || !state.backup) return;
    const backup = state.backup;
    state.executing = true;
    state.step = 3;
    state.result = null;
    this.render();

    const plan = state.plan ?? this.computeImportPlan(backup);
    let configApplied = 0;
    let rootKept = false;
    let failed = 0;

    if (state.cfgInclude && backup.settings) {
      const settingsPlan = planSettingsImport(this.host.settings, backup.settings, {
        keepRoot: state.keepRoot,
      });
      if (settingsPlan.appliedKeys.length > 0) {
        try {
          await this.host.applyImportedSettings(settingsPlan.next);
          configApplied = settingsPlan.appliedKeys.length;
          rootKept =
            state.keepRoot &&
            (hasOwn(backup.settings, 'rootFolder') || hasOwn(backup.settings, 'dailyTaskFolder'));
        } catch {
          failed += 1;
        }
      }
    }

    let filesExec: BackupImportExecution = {
      added: 0,
      skipped: 0,
      renamed: 0,
      overwritten: 0,
      failed: 0,
      invalid: 0,
    };
    if (state.dataInclude && backup.data && plan) {
      const io: BackupImportIo = {
        exists: (path) => this.app.vault.getAbstractFileByPath(path) !== null,
        ensureFolder: (folder) => this.ensureVaultFolder(folder),
        create: async (path, content) => {
          await this.app.vault.create(path, content);
        },
        modify: async (path, content) => {
          const abstract = this.app.vault.getAbstractFileByPath(path);
          if (!isTFileLike(abstract)) throw new Error(`Not a file: ${path}`);
          await this.app.vault.modify(abstract, content);
        },
      };
      try {
        filesExec = await executeBackupImport(plan, io);
      } catch {
        failed += 1;
      }
    }

    try {
      await this.host.refreshAfterImport();
    } catch {
      failed += 1;
    }

    const result: ImportResultSnapshot = {
      configApplied,
      added: filesExec.added,
      skipped: filesExec.skipped,
      renamed: filesExec.renamed,
      overwritten: filesExec.overwritten,
      failed: failed + filesExec.failed,
      invalid: filesExec.invalid,
      totalFiles: state.dataInclude && backup.data ? backup.data.files.length : 0,
      conflicts: plan?.conflicts ?? 0,
      policy: state.policy,
      fileName: state.fileName,
      rootKept,
      rootFolder: this.host.settings.rootFolder,
    };
    state.executing = false;
    state.result = result;
    if (this.opened) this.render();
  }
}

/** 打开「导出与导入」模态。 */
export function openBackupModal(app: App, host: BackupModalHost): BackupModal {
  const modal = new BackupModal(app, host);
  modal.open();
  return modal;
}
