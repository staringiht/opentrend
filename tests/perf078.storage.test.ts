// @vitest-environment jsdom
/**
 * 0.8.0 P0/P1 存储层性能回归：
 * - hydrateNote 并发去重（同一便签并发 listNotes / hydrateNote 只读一次正文）；
 * - listNoteSummaries 只读 frontmatter，不读便签正文；hydrateNotes 有限并发并复用缓存；
 * - stats.ts 统计胶囊零便签正文读盘；
 * - FrontmatterStore.list() 有限并发与同波次共享全库文件枚举。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { FrontmatterStore } from '../src/storage/frontmatterStore';
import { mountStatsChips } from '../src/ui/stats';
import type { NoteSummary } from '../src/model/types';
import type { TendRepository } from '../src/model/repository';

const NOW = () => new Date(2026, 2, 4, 9, 30, 0);

function noteMd(date: string, start: string, body: string, starred = false): string {
  return `---\ntend: note\ndate: ${date}\nstart: ${start}\nduration: 30\ncolor: sand\nstarred: ${starred}\n---\n\n${body}\n`;
}

class InstrumentedPort extends MemoryVaultPort {
  readPaths: string[] = [];
  listCalls = 0;
  readFrontMatterPaths: string[] = [];

  override listMarkdownFiles() {
    this.listCalls += 1;
    return super.listMarkdownFiles();
  }

  override async read(path: string): Promise<string> {
    this.readPaths.push(path);
    return super.read(path);
  }

  override async readFrontMatter(path: string) {
    this.readFrontMatterPaths.push(path);
    return super.readFrontMatter(path);
  }

  resetCounters(): void {
    this.readPaths = [];
    this.listCalls = 0;
    this.readFrontMatterPaths = [];
  }
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('0.8.0 便签按需水合', () => {
  it('hydrateNote 并发去重：并发 listNotes / getNote 同一路径只读一次正文', async () => {
    const path = 'Tend/便签/2026-03-04-0900.md';
    const port = new InstrumentedPort({ [path]: noteMd('2026-03-04', '09:00', '去重正文') });
    const reads: string[] = [];
    const originalRead = port.read.bind(port);
    port.read = async (filePath: string) => {
      reads.push(filePath);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return originalRead(filePath);
    };
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.resetCounters();
    reads.length = 0;

    const [a, b, c] = await Promise.all([
      repo.listNotes(),
      repo.listNotes(),
      repo.getNote(path),
    ]);
    expect(a[0]?.content).toBe('去重正文');
    expect(b[0]?.content).toBe('去重正文');
    expect(c?.content).toBe('去重正文');
    expect(reads.filter((item) => item === path)).toHaveLength(1);

    // 缓存命中后再次读取不再回读磁盘。
    await repo.listNotes();
    expect(reads.filter((item) => item === path)).toHaveLength(1);
    repo.dispose();
  });

  it('listNoteSummaries 只读 frontmatter 元数据，不触发便签正文读盘', async () => {
    const paths = [
      'Tend/便签/2026-03-04-0900.md',
      'Tend/便签/2026-03-04-1000.md',
      'Tend/便签/2026-03-03-0900.md',
    ];
    const port = new InstrumentedPort({
      [paths[0]]: noteMd('2026-03-04', '09:00', '正文甲'),
      [paths[1]]: noteMd('2026-03-04', '10:00', '正文乙', true),
      [paths[2]]: noteMd('2026-03-03', '09:00', '正文丙'),
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.resetCounters();

    const summaries = await repo.listNoteSummaries();
    expect(summaries).toHaveLength(3);
    expect(summaries.find((item) => item.id === paths[1])).toMatchObject({
      id: paths[1],
      filePath: paths[1],
      date: '2026-03-04',
      startTime: '10:00',
      durationMinutes: 30,
      color: 'sand',
      starred: true,
    });
    expect('content' in summaries[0]).toBe(false);
    expect(port.readPaths.filter((item) => item.startsWith('Tend/便签/'))).toEqual([]);

    // 批量水合只读被指定的正文，并复用缓存。
    const hydrated = await repo.hydrateNotes([paths[0], paths[2], 'Tend/便签/不存在.md']);
    expect(hydrated.map((note) => note.content)).toEqual(['正文甲', '正文丙']);
    expect(port.readPaths.filter((item) => item.startsWith('Tend/便签/'))).toEqual([
      paths[0],
      paths[2],
    ]);
    await repo.hydrateNotes([paths[0]]);
    expect(port.readPaths.filter((item) => item.startsWith('Tend/便签/'))).toEqual([
      paths[0],
      paths[2],
    ]);
    repo.dispose();
  });

  it('hydrateNotes 批量水合有限并发（<= 12）', async () => {
    const files: Record<string, string> = {};
    const paths: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const path = `Tend/便签/2026-03-04-${String(index).padStart(4, '0')}.md`;
      paths.push(path);
      files[path] = noteMd('2026-03-04', '09:00', `正文 ${index}`);
    }
    const port = new InstrumentedPort(files);
    let active = 0;
    let maxActive = 0;
    const originalRead = port.read.bind(port);
    port.read = async (filePath: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return await originalRead(filePath);
      } finally {
        active -= 1;
      }
    };
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const notes = await repo.hydrateNotes(paths);
    expect(notes).toHaveLength(30);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(12);
    repo.dispose();
  });
});

describe('0.8.0 统计胶囊零便签正文读盘', () => {
  it('recompute 优先 listNoteSummaries，读取便签正文次数为 0', async () => {
    const notePath = 'Tend/便签/2026-03-04-0900.md';
    const port = new InstrumentedPort({
      [notePath]: noteMd('2026-03-04', '09:00', '正文不应被顶栏读取', true),
    });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    port.resetCounters();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const chips = mountStatsChips(container, {
      repository: repo,
      navigate: () => {},
      now: NOW,
    });
    await flush();
    expect(chips.counts().notes).toBe(1);
    expect(chips.counts().favorites).toBe(1);
    const noteBodyReads = port.readPaths.filter((path) => path.startsWith('Tend/便签/'));
    expect(noteBodyReads).toEqual([]);
    chips.destroy();
    repo.dispose();
  });

  it('兼容仅实现 listNoteSummaries 的仓库，不回退 listNotes', async () => {
    const listNotes = vi.fn(async () => {
      throw new Error('不应读取全量便签正文');
    });
    const summary: NoteSummary = {
      id: 'Tend/便签/a.md',
      filePath: 'Tend/便签/a.md',
      date: '2026-03-04',
      startTime: '09:00',
      durationMinutes: 30,
      starred: true,
    };
    const repo = {
      snapshotVersion: 1,
      listTaskSnapshot: null,
      listTasks: async () => [],
      listNoteSummaries: async () => [summary],
      listNotes,
      listProjects: async () => [],
      onChange: () => () => {},
    } as unknown as TendRepository;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const chips = mountStatsChips(container, {
      repository: repo,
      navigate: () => {},
      now: NOW,
    });
    await flush();
    expect(chips.counts().notes).toBe(1);
    expect(chips.counts().favorites).toBe(1);
    expect(listNotes).not.toHaveBeenCalled();
    chips.destroy();
  });
});

describe('0.8.0 FrontmatterStore 有限并发与共享枚举', () => {
  it('list() 逐文件读取有限并发（<= 12）且返回全部实体', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 40; index += 1) {
      files[`Tend/便签/2026-03-04-${String(index).padStart(4, '0')}.md`] = noteMd(
        '2026-03-04',
        '09:00',
        `正文 ${index}`,
      );
    }
    const port = new MemoryVaultPort(files);
    let active = 0;
    let maxActive = 0;
    const original = port.readFrontMatter.bind(port);
    port.readFrontMatter = async (path: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return await original(path);
      } finally {
        active -= 1;
      }
    };
    const store = new FrontmatterStore({ port, rootFolder: 'Tend', now: NOW });
    const entities = await store.list('note');
    expect(entities).toHaveLength(40);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(12);
    store.dispose();
  });

  it('同波次 project / goal / note / recurrence 共享一次全库枚举，文件事件后立即失效', async () => {
    const port = new InstrumentedPort({
      'Tend/项目/甲.md': '---\ntend: project\nname: 甲\n---\n',
      'Tend/目标/一.md': '---\ntend: goal\ntitle: 一\n---\n',
      'Tend/便签/2026-03-04-0900.md': noteMd('2026-03-04', '09:00', '正文'),
      'Tend/循环/日.md': '---\ntend: recurrence\ntitle: 日\nrule: every day\n---\n',
    });
    const store = new FrontmatterStore({ port, rootFolder: 'Tend', now: NOW });
    port.resetCounters();

    const [projects, goals, notes, rules] = await Promise.all([
      store.list('project'),
      store.list('goal'),
      store.list('note'),
      store.list('recurrence'),
    ]);
    expect(projects).toHaveLength(1);
    expect(goals).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(rules).toHaveLength(1);
    expect(port.listCalls).toBe(1);

    // 同波次内再次枚举仍命中缓存。
    store.listPaths('note');
    expect(port.listCalls).toBe(1);

    // 新建文件事件立即失效波次枚举缓存（不依赖 TTL 过期）。
    await port.write('Tend/便签/2026-03-04-1000.md', noteMd('2026-03-04', '10:00', '新正文'));
    const next = await store.list('note');
    expect(next).toHaveLength(2);
    expect(port.listCalls).toBe(2);
    store.dispose();
  });
});
