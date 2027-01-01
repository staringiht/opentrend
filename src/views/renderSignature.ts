/**
 * 视图刷新去重签名。
 *
 * 只有仓库提供同步快照版本号时才允许跳过重复渲染；测试替身 / 旧宿主没有
 * `snapshotVersion` 时一律返回 null，保证每次 refresh 都绘制。
 */
import type { TendRepository } from '../model/repository';

export function buildRenderSignature(
  repository: TendRepository | undefined,
  parts: readonly unknown[],
  versionOverride?: number,
): string | null {
  let version: unknown;
  if (typeof versionOverride === 'number' && Number.isFinite(versionOverride)) {
    version = versionOverride;
  } else {
    try {
      version = repository?.snapshotVersion;
    } catch {
      return null;
    }
  }
  if (typeof version !== 'number' || !Number.isFinite(version)) return null;
  try {
    return JSON.stringify([version, ...parts]);
  } catch {
    return null;
  }
}

function fastStringHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 轻量内容指纹：避免对大数组（如含正文的 notes）执行同步 JSON.stringify。 */
export function contentFingerprint(value: unknown): string {
  if (Array.isArray(value)) {
    const parts = new Array<string>(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i] as Record<string, unknown> | null | undefined;
      if (item && typeof item === 'object') {
        const id = typeof item.id === 'string' ? item.id : String(item.filePath ?? i);
        const contentStamp =
          typeof item.content === 'string'
            ? `${item.content.length}:${fastStringHash(item.content).toString(36)}`
            : '';
        const metaStamp =
          typeof item.updatedAt === 'string'
            ? item.updatedAt
            : typeof item.mtime === 'number'
              ? String(item.mtime)
              : typeof item.name === 'string'
                ? item.name
                : '';
        const dateStamp = typeof item.date === 'string' ? item.date : '';
        const extraStamp =
          typeof item.startTime === 'string' ||
          typeof item.durationMinutes === 'number' ||
          typeof item.color === 'string' ||
          typeof item.starred === 'boolean' ||
          typeof item.status === 'string'
            ? `${String(item.startTime ?? '')}:${String(item.durationMinutes ?? '')}:${String(item.color ?? '')}:${item.starred ? '1' : '0'}:${String(item.status ?? '')}`
            : '';
        parts[i] = `${id}|${dateStamp}|${metaStamp}|${extraStamp}|${contentStamp}`;
      } else {
        parts[i] = String(item);
      }
    }
    return parts.join(';');
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}
