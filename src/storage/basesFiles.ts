/**
 * 原生 `.base` 文件的打开 / 创建。
 *
 * 文件安全是第一原则：目标文件已存在时只打开它，绝不覆盖、修改或重写；
 * 只有不存在时才补目录并写入模板。目录为 `<rootFolder>/Bases/`。
 */
import {
  getBasesTemplate,
  type BasesTemplateId,
} from '../model/basesTemplates';
import { normalizePath } from './vaultPort';

export interface BasesVaultLike {
  getAbstractFileByPath(path: string): unknown;
  create(path: string, data: string): Promise<unknown>;
  createFolder?(path: string): Promise<unknown>;
}

export interface BasesLeafLike {
  openFile(file: unknown): Promise<void> | void;
}

export interface BasesAppLike {
  vault: BasesVaultLike;
  workspace: {
    getLeaf(newLeaf?: boolean): BasesLeafLike | null | undefined;
  };
}

// `App` from obsidian is structurally compatible with BasesAppLike; keep the
// parameter open so tests / preview hosts can pass lightweight mocks.
export type BasesApp = BasesAppLike;

export function baseFolderFor(rootFolder: string): string {
  const root = normalizePath(typeof rootFolder === 'string' ? rootFolder.trim() : '');
  return root ? normalizePath(`${root}/Bases`) : 'Bases';
}

export function baseFilePathFor(rootFolder: string, templateId: BasesTemplateId): string {
  const template = getBasesTemplate(templateId);
  return normalizePath(`${baseFolderFor(rootFolder)}/${template.fileName}`);
}

export const baseFilePath = baseFilePathFor;

async function ensureFolder(vault: BasesVaultLike, folder: string): Promise<void> {
  const normalized = normalizePath(folder);
  if (!normalized) return;
  const segments = normalized.split('/');
  let current = '';
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    if (vault.getAbstractFileByPath(current)) continue;
    try {
      if (typeof vault.createFolder === 'function') {
        await vault.createFolder(current);
      }
    } catch (error) {
      // 并发创建 / 宿主已建好目录时允许继续；确实仍不存在才抛出。
      if (!vault.getAbstractFileByPath(current)) throw error;
    }
  }
}

async function openWithLeaf(app: BasesAppLike, file: unknown): Promise<void> {
  const leaf = app.workspace.getLeaf(false);
  if (!leaf) throw new Error('无法获取工作区标签页');
  await leaf.openFile(file);
}

/**
 * 打开或创建 `<rootFolder>/Bases/<fileName>`。
 *
 * - 已有文件：直接打开，不创建目录、不调用 create / modify；
 * - 不存在：确保 `<rootFolder>` 与 `<rootFolder>/Bases` 存在，写入模板并打开。
 *
 * 返回目标文件的规范化路径。
 */
export async function openOrCreateBaseFile(
  app: BasesAppLike,
  rootFolder: string,
  templateId: BasesTemplateId,
): Promise<string> {
  const template = getBasesTemplate(templateId);
  const folder = baseFolderFor(rootFolder);
  const filePath = normalizePath(`${folder}/${template.fileName}`);
  const existing = app.vault.getAbstractFileByPath(filePath);
  if (existing) {
    await openWithLeaf(app, existing);
    return filePath;
  }

  const root = normalizePath(typeof rootFolder === 'string' ? rootFolder.trim() : '');
  if (root) await ensureFolder(app.vault, root);
  await ensureFolder(app.vault, folder);
  const created = await app.vault.create(filePath, template.yaml);
  await openWithLeaf(app, created);
  return filePath;
}
