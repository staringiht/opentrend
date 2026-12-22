/**
 * 全量建索引：有界并发 worker 池 + 文件清单元数据一次收集（O(1) 次 list）。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { VaultIndex } from '../src/storage/vaultIndex';

class InstrumentedPort extends MemoryVaultPort {
  listCalls = 0;
  readCalls = 0;
  activeReads = 0;
  maxActiveReads = 0;

  override listMarkdownFiles() {
    this.listCalls += 1;
    return super.listMarkdownFiles();
  }

  override async read(path: string): Promise<string> {
    this.readCalls += 1;
    this.activeReads += 1;
    this.maxActiveReads = Math.max(this.maxActiveReads, this.activeReads);
    await new Promise((resolve) => setTimeout(resolve, 4));
    try {
      return await super.read(path);
    } finally {
      this.activeReads -= 1;
    }
  }
}

describe('VaultIndex 并发建索引', () => {
  it('并发读取受限且大于 1，listMarkdownFiles 在 build 中只调用一次', async () => {
    const initial: Record<string, string> = {};
    for (let i = 0; i < 36; i += 1) {
      initial[`Tend/f${i}.md`] = `- [ ] 任务 ${i}\n`;
    }
    const port = new InstrumentedPort(initial);
    const index = new VaultIndex({ port, rootFolder: 'Tend' });

    const complete = await index.build();

    expect(complete).toBe(true);
    expect(index.list()).toHaveLength(36);
    expect(port.readCalls).toBe(36);
    expect(port.maxActiveReads).toBeGreaterThan(1);
    expect(port.maxActiveReads).toBeLessThanOrEqual(12);
    expect(port.listCalls).toBe(1);
  });
});
