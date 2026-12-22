/**
 * 实体列表内存缓存：重复 list 不重新列举 / 不重读文件；单文件事件只失效
 * 对应路径与对应分类；peekList / repository.peek* 同步可用且返回安全副本。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { FrontmatterStore } from '../src/storage/frontmatterStore';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);

class CountingPort extends MemoryVaultPort {
  listCalls = 0;
  folderListCalls = 0;
  readFrontMatterCalls: string[] = [];
  readCalls: string[] = [];

  override listMarkdownFiles() {
    this.listCalls += 1;
    return super.listMarkdownFiles();
  }

  override async listMarkdownFilesInFolder(folder: string) {
    this.folderListCalls += 1;
    return super.listMarkdownFilesInFolder(folder);
  }

  override async readFrontMatter(path: string) {
    this.readFrontMatterCalls.push(path);
    return super.readFrontMatter(path);
  }

  override async read(path: string) {
    this.readCalls.push(path);
    return super.read(path);
  }

  resetCounts(): void {
    this.listCalls = 0;
    this.folderListCalls = 0;
    this.readFrontMatterCalls = [];
    this.readCalls = [];
  }
}

const FILES: Record<string, string> = {
  'Tend/项目/甲项目.md': '---\ntend: project\nname: 甲项目\ntag: jia\nstatus: active\n---\n',
  'Tend/项目/乙项目.md': '---\ntend: project\nname: 乙项目\ntag: yi\nstatus: active\n---\n',
  'Tend/目标/目标一.md': '---\ntend: goal\ntitle: 目标一\nlevel: week\nprogress: 10\nstatus: open\n---\n',
  'Tend/便签/2026-03-04-0900.md':
    '---\ntend: note\ndate: 2026-03-04\nstart: 09:00\nduration: 30\n---\n便签正文\n',
  'Tend/循环/每日整理.md':
    '---\ntend: recurrence\ntitle: 每日整理\nrule: every day\nstatus: active\nnextDue: 2026-03-04\n---\n备注正文\n',
  'Tend/收件箱.md': '- [ ] 任务\n',
};

type Countable = CountingPort;

async function setup(): Promise<{
  port: Countable;
  repo: MarkdownTendRepository;
  store: FrontmatterStore;
}> {
  const port = new CountingPort(FILES);
  const store = new FrontmatterStore({ port, rootFolder: 'Tend', now: NOW });
  const repo = new MarkdownTendRepository({ port, now: NOW });
  await repo.initialize();
  port.resetCounts();
  return { port, repo, store };
}

describe('实体列表内存缓存', () => {
  it('重复 listProjects/listGoals/listNotes/listRecurrenceRules 命中缓存，不重新列举或重读', async () => {
    const { port, repo } = await setup();

    const projects = await repo.listProjects();
    const goals = await repo.listGoals();
    const notes = await repo.listNotes();
    const rules = await repo.listRecurrenceRules();
    expect(projects.map((item) => item.name).sort()).toEqual(['乙项目', '甲项目']);
    expect(goals.map((item) => item.title)).toEqual(['目标一']);
    expect(notes[0]?.content).toBe('便签正文');
    expect(rules[0]?.note).toBe('备注正文');

    const afterFirst = {
      list: port.listCalls,
      folder: port.folderListCalls,
      frontMatter: port.readFrontMatterCalls.length,
      read: port.readCalls.length,
    };
    expect(afterFirst.list).toBeGreaterThanOrEqual(0);

    const projects2 = await repo.listProjects();
    const goals2 = await repo.listGoals();
    const notes2 = await repo.listNotes();
    const rules2 = await repo.listRecurrenceRules();
    expect(projects2.map((item) => item.name)).toEqual(projects.map((item) => item.name));
    expect(goals2.map((item) => item.title)).toEqual(goals.map((item) => item.title));
    expect(notes2[0]?.content).toBe('便签正文');
    expect(rules2[0]?.note).toBe('备注正文');
    expect(port.listCalls).toBe(afterFirst.list);
    expect(port.folderListCalls).toBe(afterFirst.folder);
    expect(port.readFrontMatterCalls.length).toBe(afterFirst.frontMatter);
    expect(port.readCalls.length).toBe(afterFirst.read);
  });

  it('peekList / repository.peek* 同步返回已加载快照，且返回安全副本', async () => {
    const { repo, store } = await setup();
    expect(store.peekList('project')).toBeNull();
    expect(repo.peekProjects()).toBeNull();
    expect(repo.peekNotes()).toBeNull();
    expect(repo.peekRecurrenceRules()).toBeNull();

    const projects = await repo.listProjects();
    const goals = await repo.listGoals();
    const notes = await repo.listNotes();
    const rules = await repo.listRecurrenceRules();

    const peeked = repo.peekProjects();
    expect(peeked?.map((item) => item.name)).toEqual(projects.map((item) => item.name));
    expect(repo.peekGoals()?.map((item) => item.title)).toEqual(goals.map((item) => item.title));
    expect(repo.peekNotes()?.[0]?.content).toBe(notes[0]?.content);
    expect(repo.peekRecurrenceRules()?.[0]?.note).toBe(rules[0]?.note);

    await store.list('project');
    const storePeek = store.peekList('project');
    expect(storePeek).not.toBeNull();
    storePeek![0].frontMatter.name = '被外部改写';
    storePeek!.push({ filePath: 'x.md', name: 'x', frontMatter: {} });
    const again = store.peekList('project')!;
    expect(again).toHaveLength(2);
    expect(again.some((entity) => entity.frontMatter.name === '被外部改写')).toBe(false);

    peeked![0].name = '也被改写';
    expect(repo.peekProjects()![0].name).not.toBe('也被改写');
  });

  it('单文件修改只失效该项目及其分类，不重读其它项目或其它分类', async () => {
    const { port, repo, store } = await setup();
    await repo.listProjects();
    await repo.listGoals();
    await repo.listNotes();
    await repo.listRecurrenceRules();
    await store.list('project');
    await store.list('goal');
    await store.list('note');
    await store.list('recurrence');
    const goalsBefore = store.peekList('goal');
    expect(goalsBefore).not.toBeNull();

    port.resetCounts();
    port.externalEdit(
      'Tend/项目/甲项目.md',
      '---\ntend: project\nname: 甲项目改名\ntag: jia\nstatus: active\n---\n',
    );

    // 修改项目只让项目分类列表失效，其它分类的 peek 仍然可用。
    expect(repo.peekProjects()).toBeNull();
    expect(store.peekList('goal')).not.toBeNull();
    expect(store.peekList('note')).not.toBeNull();
    expect(store.peekList('recurrence')).not.toBeNull();

    const projects = await repo.listProjects();
    expect(projects.map((item) => item.name).sort()).toEqual(['乙项目', '甲项目改名']);
    expect(port.readFrontMatterCalls).toEqual(['Tend/项目/甲项目.md']);
    expect(port.readCalls.filter((path) => path.startsWith('Tend/项目/') && path !== 'Tend/项目/甲项目.md')).toEqual([]);

    // 被改的项目已更新，其它项目没有重读。
    await repo.listProjects();
    expect(port.readFrontMatterCalls).toEqual(['Tend/项目/甲项目.md']);
  });

  it('单文件新建 / 删除 / 重命名只更新对应缓存', async () => {
    const { port, repo } = await setup();
    await repo.listProjects();
    port.resetCounts();

    await port.write(
      'Tend/项目/丙项目.md',
      '---\ntend: project\nname: 丙项目\ntag: bing\nstatus: active\n---\n',
    );
    let projects = await repo.listProjects();
    expect(projects.map((item) => item.name).sort()).toEqual(['丙项目', '乙项目', '甲项目']);
    expect(port.readFrontMatterCalls).toEqual(['Tend/项目/丙项目.md']);

    port.resetCounts();
    await port.trash('Tend/项目/乙项目.md');
    projects = await repo.listProjects();
    expect(projects.map((item) => item.name).sort()).toEqual(['丙项目', '甲项目']);
    expect(port.readFrontMatterCalls).toEqual([]);

    port.resetCounts();
    port.rename('Tend/项目/丙项目.md', 'Tend/项目/丁项目.md');
    projects = await repo.listProjects();
    expect(projects.map((item) => item.filePath).sort()).toEqual([
      'Tend/项目/丁项目.md',
      'Tend/项目/甲项目.md',
    ]);
    expect(projects.some((item) => item.filePath === 'Tend/项目/丙项目.md')).toBe(false);
  });
});
