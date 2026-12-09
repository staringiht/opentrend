/**
 * 扫描包含 / 排除：过滤必须发生在索引层。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';

const NOW = new Date(2026, 2, 4, 9, 0, 0);

function files(): Record<string, string> {
  return {
    'Tend/收件箱.md': '- [ ] 收件箱任务\n',
    '日记/2026-03-04.md': '- [ ] 日记任务\n',
    '日记/子目录/2026-03-05.md': '- [ ] 日记子目录任务\n',
    '归档/旧任务.md': '- [ ] 归档任务\n',
    '笔记/单篇.md': '- [ ] 单篇任务\n',
    '其它/散落.md': '- [ ] 其它任务\n',
    'Tend/项目/晨间工作台.md': `---
tend: project
name: 晨间工作台
tag: 晨间工作台
status: active
---

- [ ] 项目里的任务
`,
  };
}

async function setup(scanInclude: string[] = [], scanExclude: string[] = []) {
  const port = new MemoryVaultPort(files());
  const repo = new MarkdownTendRepository({ port, now: () => NOW, scanInclude, scanExclude });
  await repo.initialize();
  return { port, repo };
}

function titles(tasks: Array<{ title: string }>): string[] {
  return tasks.map((task) => task.title).sort();
}

describe('扫描范围：默认与过滤', () => {
  it('未设置时仍全库扫描，默认排除为空', async () => {
    const { repo } = await setup();
    expect(titles(await repo.listTasks())).toEqual(
      ['其它任务', '单篇任务', '收件箱任务', '归档任务', '日记任务', '日记子目录任务', '项目里的任务'].sort(),
    );
  });

  it('排除文件夹后其中的任务立即从索引消失，去掉后又回来', async () => {
    const { repo } = await setup([], ['归档']);
    expect(titles(await repo.listTasks())).not.toContain('归档任务');

    await repo.setScanRules([], []);
    expect(titles(await repo.listTasks())).toContain('归档任务');
  });

  it('包含列表非空时只扫描包含路径，排除仍然优先', async () => {
    const { repo } = await setup(['日记', '笔记/单篇.md'], []);
    expect(titles(await repo.listTasks())).toEqual(
      ['单篇任务', '日记任务', '日记子目录任务'].sort(),
    );

    await repo.setScanRules(['日记', '笔记/单篇.md'], ['日记/子目录']);
    expect(titles(await repo.listTasks())).toEqual(['单篇任务', '日记任务'].sort());
  });

  it('被排除文件里的任务无法再通过写回候选改到', async () => {
    const { port, repo } = await setup();
    const archived = (await repo.listTasks()).find((task) => task.title === '归档任务')!;
    expect(archived).toBeTruthy();
    const before = port.peek('归档/旧任务.md');

    await repo.setScanRules([], ['归档']);
    expect((await repo.listTasks()).some((task) => task.title === '归档任务')).toBe(false);
    await expect(repo.updateTask(archived.id, { status: 'done' })).rejects.toThrow();
    expect(port.peek('归档/旧任务.md')).toBe(before);
  });

  it('向被排除文件新建任务只落盘，不进入任务列表', async () => {
    const { port, repo } = await setup([], ['归档']);
    await repo.createTask({ title: '显式写进排除文件', filePath: '归档/旧任务.md' });
    expect(port.peek('归档/旧任务.md')).toContain('显式写进排除文件');
    expect((await repo.listTasks()).some((task) => task.title === '显式写进排除文件')).toBe(false);
  });

  it('实体笔记读取不受扫描范围影响', async () => {
    const { repo } = await setup(['日记'], ['归档']);
    expect((await repo.listProjects()).map((project) => project.name)).toEqual(['晨间工作台']);
  });

  it('手动 rebuild 同样尊重当前扫描规则', async () => {
    const { port, repo } = await setup(['日记'], []);
    port.seed('日记/2026-03-06.md', '- [ ] 重扫后出现\n');
    await repo.rebuild();
    expect(titles(await repo.listTasks())).toContain('重扫后出现');
    expect(titles(await repo.listTasks())).not.toContain('其它任务');
  });
});
