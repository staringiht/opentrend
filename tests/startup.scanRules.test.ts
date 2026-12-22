/**
 * 重启 Obsidian 时，仓储初始化必须立即遵守已保存的扫描包含 / 排除规则，
 * 而不是先扫全库再等设置变更。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);

describe('启动时应用已保存的扫描规则', () => {
  it('初始化时只索引匹配 scanInclude / scanExclude 的文件', async () => {
    const port = new MemoryVaultPort({
      '日记/2026-03-04.md': '- [ ] 日记任务\n',
      '日记/归档/旧.md': '- [ ] 归档任务\n',
      '笔记/单篇.md': '- [ ] 单篇任务\n',
      '其它/散落.md': '- [ ] 其它任务\n',
    });
    const repo = new MarkdownTendRepository({
      port,
      now: NOW,
      scanInclude: ['日记', '笔记/单篇.md'],
      scanExclude: ['日记/归档'],
    });

    await repo.initialize();

    const titles = (await repo.listTasks()).map((task) => task.title).sort();
    expect(titles).toEqual(['单篇任务', '日记任务']);
  });
});
