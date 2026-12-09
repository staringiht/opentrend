/**
 * 第 4 阶段 4B：数据完整性 / 写回回归（仓库级，真落盘）。
 *
 * 与 `taskLine.roundtrip.test.ts` 的分工：
 * - 那个文件测纯函数 `parse → serialize → updateTaskLine`；
 * - 这里每一条都经过 `MarkdownTendRepository` → `VaultIndex` → `VaultPort`，
 *   断言的是**文件字节**，而不是内存对象。
 *
 * 覆盖 PRD §12「数据安全」门禁里可自动化的部分：
 * - 1000 次随机写回 round-trip：diff 只含目标 token（固定种子，可复现）；
 * - 重复写回幂等、不累积 token、不产生空写；
 * - frontmatter / 未知字段 / 无关正文（标题、普通列表、围栏代码块、段落）字节稳定；
 * - 围栏代码块里的「示例任务行」不会被当成真任务；
 * - 循环规则隔离：删除规则不删实例、生成不碰无关笔记、暂停不生成；
 * - 卸载（dispose）后取消订阅、零写入。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { StorageDisposedError } from '../src/storage/lifecycle';
import { parseTaskLine, updateTaskLine } from '../src/storage/taskLine';
import { scanTaskLineNumbers } from '../src/storage/scan';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const TODAY = '2026-03-04';

async function setup(initial: Record<string, string> = {}): Promise<{
  port: MemoryVaultPort;
  repo: MarkdownTendRepository;
}> {
  const port = new MemoryVaultPort(initial);
  const repo = new MarkdownTendRepository({ port, now: NOW });
  await repo.initialize();
  return { port, repo };
}

// ---- 可复现伪随机（与 taskLine.roundtrip 同一算法，失败时同种子可复现） ----

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Generator {
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
}

function createGenerator(seed: number): Generator {
  const random = createRandom(seed);
  return {
    int: (min, max) => min + Math.floor(random() * (max - min + 1)),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)],
    chance: (probability) => random() < probability,
  };
}

/** 无关正文：标题、普通段落、普通列表、引用、围栏代码块（含像任务的示例行）。 */
const NOISE_BLOCKS = [
  '# 项目笔记',
  '这是一个普通段落，写回任务时不应被改动。',
  '普通列表项：\n- 不是任务\n- 也不是任务',
  '> 引用块里的内容',
  '```md\n- [ ] 围栏里的示例任务 #Q1 📅 2026-01-01\n```',
  '~~~\n- [x] 波浪线围栏示例\n~~~',
  '   缩进代码块不是围栏，按 Markdown 语义这里仍是正文',
  '<!-- 行尾注释保留 -->',
  '| 表头 | 值 |\n|---|---|\n| 甲 | 乙 |',
];

/**
 * 拼一篇「脏」笔记：多个无关块 + 若干任务行。
 * 任务行由固定的脏语法样本构成，保证测试稳定、失败可复现。
 */
function buildNote(g: Generator, taskCount: number): { content: string; taskLines: string[] } {
  const due = () => `2026-${String(g.int(1, 12)).padStart(2, '0')}-${String(g.int(1, 28)).padStart(2, '0')}`;
  // 每行带一个唯一序号后缀：本门禁验证的是「一次写回只改目标 token」，
  // 相同的重复行会触发 B3 的 ambiguous 拒绝（那是另一条用例的职责），
  // 若放任重复，1000 轮里会混入大量「本该拒绝」的写回，门禁就测不到字节正确性。
  const builders: Array<(seq: string) => string> = [
    (seq) => `- [ ] 写周报 ${seq} #Q1 ⏱ 30m`,
    (seq) => `  - [ ] 子任务 ${seq} #Q2 #项目/alpha`,
    (seq) => `- [ ] 约会议 ${seq} 📅 ${due()} #Q3`,
    (seq) => `- [x] 已完成的事 ${seq} ✅ ${due()} #Q4`,
    (seq) => `- [ ] 带行尾注释 ${seq} <!-- keep --> #Q1`,
    (seq) => `- [ ] 有块引用 ${seq} ^blk-${g.int(1, 999)}`,
    (seq) => `* [ ] 星号列表 ${seq} ⏳ ${due()} #Q2`,
    (seq) => `+ [ ] 加号列表 ${seq} 🔁 every week on Mon #Q1`,
    (seq) => `- [ ] 重复优先级 ${seq} ⏫ ⏫ #Q3`,
    (seq) => `- [ ] 带链接 ${seq} [[另一篇笔记]] #Q4`,
    (seq) => `- [ ] 多空格 ${seq}   📅   ${due()}    #Q2`,
    (seq) => `    - [ ] 深层子任务 ${seq} #Q1 ⏱ 1h`,
  ];

  const taskLines: string[] = [];
  for (let i = 0; i < taskCount; i++) {
    taskLines.push(g.pick(builders)(`〔行${i}〕`));
  }

  // 任务行之间插入无关块，制造「目标行夹在正文中间」的真实场景。
  const chunks: string[] = [];
  let cursor = 0;
  for (const line of taskLines) {
    if (g.chance(0.45)) chunks.push(g.pick(NOISE_BLOCKS));
    chunks.push(line);
    // 偶尔连续两行任务，避免每条都被正文隔开
    if (g.chance(0.2)) cursor++;
  }
  if (cursor === 0) chunks.unshift(g.pick(NOISE_BLOCKS));
  chunks.push(g.pick(NOISE_BLOCKS));
  return { content: `${chunks.join('\n')}\n`, taskLines };
}

/**
 * 1000 次写回的正确性门禁。
 *
 * 超时：Vitest 默认 5000ms。本用例在 4C 定位到的实现缺陷（逐条 `lineAt`
 * 的 O(任务数 × 行数) 扫描、写回后全量 drop+重建索引、未合并的事件重索引）
 * 修掉之前，全量并行时实测 4.4–7.7s，会踩线误杀；修完后单跑约 2.0–2.5s、
 * 全量并行约 2.5–3.7s。因此这里给正确性门禁一个**有说明的** 30s 上限，
 * 只防「机器卡死/死循环」，不承担性能判断；真正的成本回归由文件末尾的
 * 预算用例与 `writeback.index.test.ts` 的增量契约用例来抓。
 */
describe('仓库级随机写回：1000 次 round-trip，diff 只含目标 token', () => {
  it('每次写回只改目标行，文件其余字节完全不变', async () => {
    const g = createGenerator(20261118);
    const { content, taskLines } = buildNote(g, 40);
    const FILE = '日记/2026-03-04.md';
    const { port, repo } = await setup({ [FILE]: content });

    const tasks = await repo.listTasks();
    expect(tasks.length).toBeGreaterThanOrEqual(40);
    expect(taskLines.length).toBeGreaterThanOrEqual(40);

    let writes = 0;
    let noops = 0;
    for (let round = 0; round < 1000; round++) {
      // 每轮重读索引，保证拿到当前行号（写回会刷新索引）
      const current = await repo.listTasks();
      expect(current.length).toBe(tasks.length);
      const beforeTask = g.pick(current);
      const beforeRaw = beforeTask.raw;
      const beforeParsed = parseTaskLine(beforeRaw);

      // 每条补丁都先根据当前值挑一个「一定会变」的目标，
      // 保证 1000 轮里绝大多数是真写回，而不是空转的幂等写。
      type Patch = {
        label: string;
        patch: Record<string, unknown>;
        expect: (raw: string, next: string) => void;
      };
      // 目标截止日在两个固定值间切换，保证「一定会变」而不是撞上现值空转
      const nextDue = beforeParsed.fields.dueDate === '2031-01-02' ? '2031-02-03' : '2031-01-02';
      const candidates: Patch[] = [
        {
          label: 'toggle',
          patch: { status: beforeTask.status === 'done' ? 'open' : 'done' },
          expect: (raw, next) => {
            const parsed = parseTaskLine(raw);
            expect(next[parsed.statusStart]).toBe(raw[parsed.statusStart] === 'x' ? ' ' : 'x');
          },
        },
        {
          label: 'due',
          patch: { dueDate: nextDue },
          expect: (raw, next) => {
            const due = beforeParsed.tokens.find((token) => token.kind === 'due');
            if (!due) {
              // 无截止日：只允许「插入一个 📅 token」，不允许重排任何既有字节。
              // 插入位受块引用 / 行尾 🔁 约束，这里只校验「删掉新 token 就回到原行」。
              expect(next.replace(` 📅 ${nextDue}`, '')).toBe(raw);
              expect(next.match(/📅/g) ?? []).toHaveLength(1);
              return;
            }
            expect(next).toBe(raw.slice(0, due.valueStart) + nextDue + raw.slice(due.valueEnd));
          },
        },
        {
          label: 'quadrant',
          patch: { quadrant: beforeParsed.fields.quadrant === 'Q4' ? 'Q3' : 'Q4' },
          expect: (raw, next) => {
            const quadrant = beforeParsed.tokens.find((token) => token.kind === 'quadrant');
            if (!quadrant) {
              expect(parseTaskLine(next).fields.quadrant).toBe(
                beforeParsed.fields.quadrant === 'Q4' ? 'Q3' : 'Q4',
              );
              return;
            }
            const value = beforeParsed.fields.quadrant === 'Q4' ? '#Q3' : '#Q4';
            expect(next).toBe(raw.slice(0, quadrant.valueStart) + value + raw.slice(quadrant.valueEnd));
          },
        },
        {
          label: 'estimate',
          patch: { estimatedMinutes: beforeParsed.fields.estimatedMinutes === 45 ? 50 : 45 },
          expect: (_raw, next) => {
            expect(parseTaskLine(next).fields.estimatedMinutes).toBe(
              beforeParsed.fields.estimatedMinutes === 45 ? 50 : 45,
            );
            // 行首缩进 / 列表符号 / 复选框 / 标题都不动
            const after = parseTaskLine(next);
            expect(after.indent).toBe(beforeParsed.indent);
            expect(after.marker).toBe(beforeParsed.marker);
            expect(after.statusChar).toBe(beforeParsed.statusChar);
            expect(after.title).toBe(beforeParsed.title);
          },
        },
        {
          label: 'project',
          patch: { projectId: beforeParsed.fields.projectId === 'beta-2' ? 'alpha' : 'beta-2' },
          expect: (_raw, next) => {
            expect(parseTaskLine(next).fields.projectId).toBe(
              beforeParsed.fields.projectId === 'beta-2' ? 'alpha' : 'beta-2',
            );
          },
        },
      ];
      const choice = g.pick(candidates);
      const beforeContent = port.peek(FILE)!;
      await repo.updateTask(beforeTask.id, choice.patch as never);
      const afterContent = port.peek(FILE)!;

      if (afterContent === beforeContent) {
        noops++;
        continue;
      }
      writes++;

      // 1) 行数不变：没有插行 / 删行
      const beforeLines = beforeContent.split('\n');
      const afterLines = afterContent.split('\n');
      expect(afterLines).toHaveLength(beforeLines.length);
      // 2) 有且只有目标行变化：其余行逐字节一致
      const changed = afterLines
        .map((line, index) => (line === beforeLines[index] ? null : index))
        .filter((index): index is number => index !== null);
      expect(changed).toHaveLength(1);
      const changedLine = changed[0]!;
      const updated = (await repo.listTasks()).find((task) => task.raw === afterLines[changedLine]);
      expect(updated).toBeDefined();
      for (let i = 0; i < beforeLines.length; i++) {
        if (i === changedLine) continue;
        expect(afterLines[i]).toBe(beforeLines[i]);
      }
      // 3) 目标行的一行级 diff：只允许目标 token 变化
      choice.expect(beforeRaw, afterLines[changedLine]!);
      // 4) 仍是同一条任务（标题 / 块引用 / 循环规则不丢）
      const afterParsed = parseTaskLine(afterLines[changedLine]!);
      expect(afterParsed.title).toBe(beforeParsed.title);
      expect(afterParsed.blockId?.id).toBe(beforeParsed.blockId?.id);
      expect(afterParsed.fields.recurrence).toBe(beforeParsed.fields.recurrence);
    }
    // PRD §12 门禁：1000 次随机写回。允许少量「目标值已相同」的空转，
    // 但真实落盘的写回必须占绝大多数。
    expect(writes + noops).toBe(1000);
    expect(writes).toBeGreaterThanOrEqual(950);
    // 反复写回后任务总数不变、无重复 id
    const finalTasks = await repo.listTasks();
    expect(finalTasks).toHaveLength(tasks.length);
    expect(new Set(finalTasks.map((task) => task.id)).size).toBe(tasks.length);
    expect(new Set(finalTasks.map((task) => task.raw)).size).toBeGreaterThan(1);
  }, 30_000);
});

/**
 * 写回耗时预算（回归哨兵，不是用户 SLA）。
 *
 * 与上面 1000 次正确性门禁刻意分开：
 * - 正确性门禁用例只关心字节/事件，超时上限 30s 只防死循环，不承担性能判断；
 * - 预算用例给出可重复的耗时数字，用来抓「重新引入全量重建 / 未合并重索引 /
 *   逐条 O(任务数 × 行数) 扫描」这类整体劣化。
 *
 * 4C 修复后同一台机器（8 vCPU）的实测：
 *   300 次写回（40 条任务）：总 0.33s，p50 1.1ms，p95 1.34ms，max 1.6ms；
 *     全量并行的几轮里总 0.42–0.67s。
 *   单次写回中位数：40 条任务 ≈ 1.1ms，640 条任务 ≈ 15.7ms（比值 ≈ 14.6）。
 *     这个比值接近 16 是预期的：每次写回都要重扫整个文件，成本是 O(行数)；
 *     修复前 640 条任务的中位数是 32.9ms（比值 ≈ 25+），因为同样的重扫被
 *     事件放大成 2–3 次。平方级实现会到 250+。
 * 因此两个判据都留足跨机器余量：
 *   1) 绝对预算：300 次写回总墙钟 ≤ 4s、p95 ≤ 40ms（约为实测的 8–12 倍 /
 *      30 倍），慢机器不会误杀，但单次写回退化到 13ms+ 就会红；
 *   2) 形状判据：16 倍任务量的每写回中位数比值 < 60（线性实测 ≈ 15，
 *      平方级 ≈ 250），跨机器稳定，专门抓复杂度回退。
 */
describe('写回耗时预算：单次写回不随文件规模劣化', () => {
  /** 40 条任务 + 交替正文，与 1000 次门禁同一量级。 */
  function buildBudgetNote(taskCount: number): string {
    const lines: string[] = [];
    for (let i = 0; i < taskCount; i++) {
      lines.push(`- [ ] 预算任务 ${i} #Q${(i % 4) + 1} 📅 2026-05-06 ⏱ 30m`);
      if (i % 3 === 0) lines.push(`正文段落 ${i}，写回时不应被改动。`);
    }
    return `${lines.join('\n')}\n`;
  }

  /** 跑 rounds 次勾选/取消，返回按耗时排序的单轮样本（ms）。 */
  async function measure(taskCount: number, rounds: number): Promise<number[]> {
    const FILE = '日记/预算.md';
    const port = new MemoryVaultPort({ [FILE]: buildBudgetNote(taskCount) });
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(taskCount);
    // 预热：头几轮包含 JIT / 首次解析，不计入预算
    for (let i = 0; i < Math.min(30, taskCount); i++) {
      const task = tasks[i % tasks.length]!;
      const current = (await repo.getTask(task.id))!;
      await repo.updateTask(task.id, { status: current.status === 'done' ? 'open' : 'done' });
    }
    const samples: number[] = [];
    for (let round = 0; round < rounds; round++) {
      const task = tasks[round % tasks.length]!;
      const current = (await repo.getTask(task.id))!;
      const started = performance.now();
      await repo.updateTask(task.id, { status: current.status === 'done' ? 'open' : 'done' });
      samples.push(performance.now() - started);
    }
    return samples.sort((a, b) => a - b);
  }

  const median = (samples: number[]): number => samples[Math.floor(samples.length / 2)]!;

  it('300 次写回总墙钟在预算内，p95 不出现长尾', async () => {
    const samples = await measure(40, 300);
    const total = samples.reduce((sum, value) => sum + value, 0);
    const p95 = samples[Math.floor(0.95 * samples.length)]!;
    // 预算：绝对上限，不是用户 SLA；本机实测 0.33s（并行时 0.42–0.67s）
    expect(total).toBeLessThanOrEqual(4_000);
    expect(p95).toBeLessThanOrEqual(40);
  }, 60_000);

  it('任务量 ×16 时单次写回仍近似线性（形状判据）', async () => {
    // 样本取 60 轮：中位数已经足够稳，同时把这条哨兵对全量并行的干扰压到最小。
    const small = median(await measure(40, 60));
    const large = median(await measure(640, 60));
    const ratio = large / small;
    // O(行数)/次 的实现实测 ≈ 15；平方级 ≈ 250。阈值 60 吸收机器抖动又不放跑回退。
    expect(ratio).toBeLessThan(60);
  }, 120_000);
});

describe('重复写回：幂等、不累积 token、不产生空写', () => {
  const FILE = 'Tend/收件箱.md';

  it('勾选 ↔ 取消各 5 轮后，文件逐字节回到初始状态', async () => {
    const originals = [
      '- [ ] 整理周报 #Q1',
      '  - [ ] 子任务 ⏱ 30m #Q2',
      '- [ ] 带块引用 ^blk-1',
      '* [ ] 星号列表 #Q4 📅 2026-03-01',
      '- [ ] 带行尾注释 <!-- keep -->',
    ];
    const initial = `${originals.join('\n')}\n`;
    const { port, repo } = await setup({ [FILE]: initial });

    for (let round = 0; round < 5; round++) {
      for (const raw of [...originals].reverse()) {
        const task = (await repo.listTasks()).find((item) => item.raw === raw);
        expect(task).toBeDefined();
        await repo.updateTask(task!.id, { status: 'done' });
        const done = (await repo.listTasks()).find((item) => item.id === task!.id)!;
        expect(done.status).toBe('done');
        await repo.updateTask(task!.id, { status: 'open' });
      }
    }
    // 状态补丁是可逆的：✅ 是勾选时补的，取消时按 PRD §5.5 移除，因此回到原字节
    expect(port.peek(FILE)).toBe(initial);
    expect(port.peek(FILE)!.match(/✅/g) ?? []).toHaveLength(0);
  });

  it('取消勾选会移除该行的 ✅（PRD §5.5 契约，不是数据丢失）', async () => {
    const { port, repo } = await setup({
      [FILE]: '- [ ] 甲 📅 2026-03-01\n- [x] 乙 ✅ 2026-02-01 #Q2\n',
    });
    const completed = (await repo.listTasks()).find((task) => task.status === 'done')!;
    expect(completed.completedAt).toBe('2026-02-01');
    await repo.updateTask(completed.id, { status: 'open' });
    const content = port.peek(FILE)!;
    // 只动这一行的 ✅ 与复选框；截止日、象限、另一条任务都保留
    expect(content).toBe('- [ ] 甲 📅 2026-03-01\n- [ ] 乙 #Q2\n');
  });

  it('同一补丁重复写 5 次：第 2 次起零写盘，文件字节不变', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲 ⏱ 1h #Q2\n' });
    const [task] = await repo.listTasks();
    await repo.updateTask(task.id, { estimatedMinutes: 90 });
    const once = port.peek(FILE);
    // 原单位是 h，但 90 分钟不是整小时：按 m 写出，不编造 1.5h
    expect(once).toBe('- [ ] 甲 ⏱ 90m #Q2\n');

    const writes = port.writeCount;
    for (let i = 0; i < 4; i++) {
      await repo.updateTask(task.id, { estimatedMinutes: 90 });
    }
    expect(port.peek(FILE)).toBe(once);
    // 幂等写不落盘、也不进撤销栈（否则撤销会「撤销回同一个状态」）
    expect(port.writeCount).toBe(writes);
    expect(repo.peekUndo()).not.toBeNull();
  });

  it('结果标签重复写回幂等，且不会被普通 tags 补丁误删', async () => {
    const { port, repo } = await setup({
      [FILE]: '- [ ] 甲 #Q1 #结果/顺利 #等待\n',
    });
    const [task] = await repo.listTasks();
    expect(task.result).toBe('smooth');
    expect(task.tags).toEqual(['等待']);

    for (let i = 0; i < 3; i++) {
      await repo.updateTask(task.id, { result: 'smooth' });
    }
    expect(port.peek(FILE)).toBe('- [ ] 甲 #Q1 #结果/顺利 #等待\n');

    // 改普通 tags：结果标签是另一套补丁口，必须原样保留
    await repo.updateTask(task.id, { tags: ['等待', '本周'] });
    const content = port.peek(FILE)!;
    expect(content).toContain('#结果/顺利');
    expect(content).toContain('#本周');
    expect(parseTaskLine(content.split('\n')[0]!).fields.result).toBe('smooth');
  });

  it('改期 / 改字段不累积 token：连续 20 次只保留一个 📅', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲 #Q1\n' });
    const [task] = await repo.listTasks();
    for (let i = 1; i <= 20; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      await repo.updateTask(task.id, { dueDate: `2031-01-${day}` });
    }
    const content = port.peek(FILE)!;
    expect(content.match(/📅/g) ?? []).toHaveLength(1);
    expect(content).toContain('📅 2031-01-21');
  });

  it('并发勾选同一任务：串行执行，不丢失更新、不重复计数', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲 #Q1\n' });
    const [task] = await repo.listTasks();
    await Promise.all([
      repo.updateTask(task.id, { status: 'done' }),
      repo.updateTask(task.id, { dueDate: '2031-01-02' }),
      repo.updateTask(task.id, { quadrant: 'Q3' }),
    ]);
    const content = port.peek(FILE)!;
    expect(content.match(/^- \[x\]/m)).not.toBeNull();
    expect(content).toContain('📅 2031-01-02');
    expect(content).toContain('#Q3');
    expect(content.match(/✅/g) ?? []).toHaveLength(1);
  });

  it('并发写回失败时不影响后续写回（队列不被一次异常卡死）', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲\n- [ ] 乙\n' });
    const tasks = await repo.listTasks();
    const original = port.write.bind(port);
    let failed = 0;
    (port as unknown as { write: typeof port.write }).write = async (path, data) => {
      if (!failed) {
        failed++;
        throw new Error('磁盘暂时不可写');
      }
      return original(path, data);
    };
    const first = repo.updateTask(tasks[0]!.id, { status: 'done' });
    const second = repo.updateTask(tasks[1]!.id, { status: 'done' });
    await expect(first).rejects.toThrow('磁盘暂时不可写');
    await expect(second).resolves.toBeDefined();
    expect(port.peek(FILE)).toBe('- [ ] 甲\n- [x] 乙 ✅ 2026-03-04\n');
  });
});

describe('元数据与无关正文：写回后字节稳定', () => {
  it('带 YAML frontmatter 与未知字段的笔记，改任务行后 frontmatter 原样保留', async () => {
    const frontMatter = [
      '---',
      'title: 我的工作日',
      'tags: [工作, 记录]',
      'custom-field: keep me',
      'nested:',
      '  - 甲',
      '  - 乙',
      'date: 2026-03-01',
      '---',
    ].join('\n');
    const body = ['', '# 今日', '', '- [ ] 真任务 #Q2', '', '正文段落保持不动。', ''].join('\n');
    const FILE = '日记/2026-03-04.md';
    const { port, repo } = await setup({ [FILE]: `${frontMatter}\n${body}` });
    const [task] = await repo.listTasks();

    await repo.updateTask(task.id, { status: 'done', dueDate: '2031-01-02' });
    const content = port.peek(FILE)!;
    expect(content.startsWith(`${frontMatter}\n`)).toBe(true);
    expect(content).toContain('custom-field: keep me');
    expect(content).toContain('nested:\n  - 甲\n  - 乙');
    expect(content).toContain('正文段落保持不动。');
    expect(content).toContain('📅 2031-01-02');
  });

  it('标题 / 普通列表 / 引用 / 表格 / 段落：写回后逐字节不变', async () => {
    const noise = NOISE_BLOCKS.join('\n\n');
    const FILE = 'Tend/收件箱.md';
    const { port, repo } = await setup({ [FILE]: `${noise}\n\n- [ ] 真任务 #Q1\n` });
    const [task] = await repo.listTasks();
    await repo.updateTask(task.id, { status: 'done' });
    const content = port.peek(FILE)!;
    expect(content).toBe(`${noise}\n\n- [x] 真任务 #Q1 ✅ ${TODAY}\n`);
    // 围栏里的示例任务保持未完成
    expect(content).toContain('- [ ] 围栏里的示例任务 #Q1 📅 2026-01-01');
    expect(content).toContain('- [x] 波浪线围栏示例');
  });

  it('围栏代码块里的「任务行」不会被索引，也永远不会被写回', async () => {
    const FILE = '日记/代码笔记.md';
    const content = [
      '# 代码笔记',
      '',
      '```md',
      '- [ ] 示例任务 #Q1',
      '- [x] 已完成的示例',
      '```',
      '',
      '~~~',
      '- [ ] 波浪线示例',
      '~~~',
      '',
      '- [ ] 真任务 #Q2',
      '',
    ].join('\n');
    const { port, repo } = await setup({ [FILE]: content });
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.raw).toBe('- [ ] 真任务 #Q2');

    await repo.updateTask(tasks[0]!.id, { status: 'done' });
    const after = port.peek(FILE)!;
    expect(after).toContain('```md\n- [ ] 示例任务 #Q1\n- [x] 已完成的示例\n```');
    expect(after).toContain('~~~\n- [ ] 波浪线示例\n~~~');
    expect(after).not.toContain('- [x] 示例任务');
  });

  it('未闭合围栏不吞掉后面的真任务（宁可少扫，不可误判）', async () => {
    const cases = [
      { content: '```\n- [ ] 围栏内\n', expected: [] as string[] },
      { content: '- [ ] 围栏前\n```\n- [ ] 围栏内\n', expected: ['- [ ] 围栏前'] },
      { content: '```\n- [ ] 围栏内\n```\n- [ ] 围栏后\n', expected: ['- [ ] 围栏后'] },
      { content: '````md\n```\n- [ ] 内层\n````\n- [ ] 后\n', expected: ['- [ ] 后'] },
      // 开头单独的 --- 是分隔线而不是 frontmatter（没有闭合）：不能吞掉全文
      { content: '---\n\n- [ ] 分隔线之后\n', expected: ['- [ ] 分隔线之后'] },
      { content: '---\na: 1\n---\n- [ ] frontmatter 之后\n', expected: ['- [ ] frontmatter 之后'] },
      { content: '---\na: 1\n...\n- [ ] 用 ... 闭合\n', expected: ['- [ ] 用 ... 闭合'] },
    ];
    for (const item of cases) {
      const lines = item.content.split('\n');
      const found = scanTaskLineNumbers(item.content).map((line) => lines[line]);
      expect(found, item.content).toEqual(item.expected);
    }
  });

  it('YAML frontmatter 里的任务样式列表不会被当成任务', async () => {
    const FILE = 'Tend/收件箱.md';
    const content = [
      '---',
      'tend: project',
      'name: 甲',
      'tag: 项目/甲',
      'notes:',
      '  - "- [ ] 这是 YAML 里的字符串"',
      '  - 普通值',
      '---',
      '',
      '- [ ] 真任务 #Q1',
      '',
    ].join('\n');
    const { port, repo } = await setup({ [FILE]: content });
    const tasks = await repo.listTasks();
    expect(tasks.map((task) => task.raw)).toEqual(['- [ ] 真任务 #Q1']);
    await repo.updateTask(tasks[0]!.id, { dueDate: '2031-01-02' });
    const after = port.peek(FILE)!;
    expect(after.startsWith('---\ntend: project\nname: 甲\ntag: 项目/甲\nnotes:\n  - "- [ ] 这是 YAML 里的字符串"\n  - 普通值\n---\n')).toBe(true);
  });

  it('CRLF 文件：只改目标行，换行风格与其余行保持不变', async () => {
    const FILE = 'Tend/收件箱.md';
    const content = '# 标题\r\n\r\n- [ ] 甲\r\n- [ ] 乙\r\n';
    const { port, repo } = await setup({ [FILE]: content });
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(2);
    await repo.updateTask(tasks[0]!.id, { status: 'done' });
    expect(port.peek(FILE)).toBe(`# 标题\r\n\r\n- [x] 甲 ✅ ${TODAY}\r\n- [ ] 乙\r\n`);
  });

  it('文件末尾无换行：写回后既不丢末行也不凭空补换行', async () => {
    const FILE = 'Tend/收件箱.md';
    const { port, repo } = await setup({ [FILE]: '# 标题\n\n- [ ] 甲' });
    const [task] = await repo.listTasks();
    await repo.updateTask(task.id, { status: 'done' });
    expect(port.peek(FILE)).toBe(`# 标题\n\n- [x] 甲 ✅ ${TODAY}`);
  });

  it('删除任务后索引立即重编号，下一次写回不会改错行', async () => {
    const FILE = 'Tend/收件箱.md';
    const content = '---\na: 1\n---\n\n# 标题\n\n- [ ] 甲\r\n- [ ] 乙\r\n\r\n结尾段落\r\n';
    const { port, repo } = await setup({ [FILE]: content });
    const tasks = await repo.listTasks();
    await repo.deleteTask(tasks[0]!.id);
    expect(port.peek(FILE)).toBe('---\na: 1\n---\n\n# 标题\n\n- [ ] 乙\r\n\r\n结尾段落\r\n');
    // 删最后一条任务后，索引必须立刻反映新的行号（不能等 metadataCache 事件）
    const remaining = await repo.listTasks();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.raw).toBe('- [ ] 乙');
    // 关键不变量：紧接着的写回必须命中「乙」这一行，而不是旧行号上的空行/正文
    await repo.updateTask(remaining[0]!.id, { status: 'done' });
    expect(port.peek(FILE)).toBe(
      '---\na: 1\n---\n\n# 标题\n\n- [x] 乙 ✅ 2026-03-04\r\n\r\n结尾段落\r\n',
    );
    await repo.deleteTask(remaining[0]!.id);
    expect(port.peek(FILE)).toBe('---\na: 1\n---\n\n# 标题\n\n\r\n结尾段落\r\n');
  });

  it('新建任务落到带 frontmatter / 围栏的文件末尾：行号索引正确、内容不串行', async () => {
    const FILE = 'Tend/收件箱.md';
    const content = [
      '---',
      'tend: note',
      '---',
      '',
      '```md',
      '- [ ] 示例',
      '```',
      '',
      '# 收件箱',
      '',
    ].join('\n');
    const { port, repo } = await setup({ [FILE]: content });
    const created = await repo.createTask({ title: '新任务', filePath: FILE });
    expect(port.peek(FILE)).toBe(`${content}- [ ] 新任务\n`);
    // 行号必须指向真实的那一行，而不是按换行数的粗算
    expect(created.line).toBe(content.split('\n').length - 1);
    const listed = await repo.listTasks();
    expect(listed.map((task) => [task.line, task.raw])).toEqual([
      [created.line, '- [ ] 新任务'],
    ]);
    const updated = await repo.updateTask(created.id, { status: 'done' });
    expect(updated.raw).toBe(`- [x] 新任务 ✅ ${TODAY}`);
  });
});

describe('循环规则隔离：独立 md、删除/生成都不碰无关笔记', () => {
  const RULE = 'Tend/循环/每日整理.md';
  const OTHER = '日记/2026-03-04.md';
  const INSTANCES = 'Tend/循环/实例.md';

  function ruleFile(status: 'active' | 'paused', extra = ''): string {
    return [
      '---',
      'tend: recurrence',
      'title: 每日整理',
      'rule: every day',
      `status: ${status}`,
      'start: 2026-03-01',
      'nextDue: 2026-03-01',
      extra,
      '---',
      '',
      '每日整理规则备注',
      '',
    ]
      .filter((line) => line !== '')
      .join('\n');
  }

  it('生成实例只写实例文件与规则笔记，无关笔记字节不变', async () => {
    const otherContent = '# 今天的日记\n\n- [ ] 无关任务 #Q1\n\n正文段落。\n';
    const { port, repo } = await setup({
      [RULE]: ruleFile('active'),
      [OTHER]: otherContent,
      'Tend/便签/2026-03-04-0900.md': '---\ntend: note\ndate: 2026-03-04\n---\n\n便签正文\n',
    });
    const result = await repo.generateRecurrenceInstances(TODAY);
    expect(result.generated).toBe(4);
    expect(port.peek(OTHER)).toBe(otherContent);
    expect(port.peek('Tend/便签/2026-03-04-0900.md')).toContain('便签正文');
    const instances = port.peek(INSTANCES)!;
    expect(instances.match(/^- \[ \] 每日整理/gm)).toHaveLength(4);
  });

  it('删除规则只把规则笔记移入回收站，已生成实例与无关任务行全部保留', async () => {
    const otherContent = '# 日记\n\n- [ ] 无关任务 #Q1\n';
    const { port, repo } = await setup({ [RULE]: ruleFile('active'), [OTHER]: otherContent });
    await repo.generateRecurrenceInstances(TODAY);
    const instancesBefore = port.peek(INSTANCES)!;
    expect(instancesBefore).toContain('每日整理');

    const rule = (await repo.listRecurrenceRules())[0]!;
    await repo.deleteRecurrenceRule(rule.id);

    expect(port.exists(RULE)).toBe(false);
    expect(port.trashedPaths).toContain(RULE);
    // 实例行原样保留，且仍是被索引的真任务
    expect(port.peek(INSTANCES)).toBe(instancesBefore);
    expect(port.peek(OTHER)).toBe(otherContent);
    const instanceTasks = (await repo.listTasks()).filter((task) => task.filePath === INSTANCES);
    expect(instanceTasks).toHaveLength(4);
  });

  it('暂停的规则不生成；恢复后才生成，且不重复已生成日期', async () => {
    const { port, repo } = await setup({ [RULE]: ruleFile('paused') });
    expect((await repo.generateRecurrenceInstances(TODAY)).generated).toBe(0);
    expect(port.exists(INSTANCES)).toBe(false);

    const rule = (await repo.listRecurrenceRules())[0]!;
    await repo.updateRecurrenceRule(rule.id, { status: 'active' });
    const first = await repo.generateRecurrenceInstances(TODAY);
    expect(first.generated).toBe(4);

    // 再跑一次：幂等，文件字节不变
    const content = port.peek(INSTANCES)!;
    expect((await repo.generateRecurrenceInstances(TODAY)).generated).toBe(0);
    expect(port.peek(INSTANCES)).toBe(content);

    // 暂停后推进日期：不补生成
    await repo.updateRecurrenceRule(rule.id, { status: 'paused' });
    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(0);
    expect(port.peek(INSTANCES)).toBe(content);
  });

  it('when done 完成写回只追加下一次并更新规则，不碰无关任务行', async () => {
    const RULE_WHEN_DONE = 'Tend/循环/每周复盘.md';
    const other = '# 日记\n\n- [ ] 无关任务 #Q1\n\n正文段落。\n';
    const note = [
      '---',
      'tend: recurrence',
      'title: 每周复盘',
      'rule: every week when done',
      'status: active',
      'start: 2026-03-02',
      'nextDue: 2026-03-02',
      'custom: 保留我',
      '---',
      '',
      '每周复盘备注',
      '',
    ].join('\n');
    const { port, repo } = await setup({ [RULE_WHEN_DONE]: note, [OTHER]: other });
    expect((await repo.generateRecurrenceInstances('2026-03-02')).generated).toBe(1);

    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    await repo.updateTask(task.id, { status: 'done' }, task.raw);

    // 无关笔记逐字节不变
    expect(port.peek(OTHER)).toBe(other);
    const instances = port.peek(INSTANCES)!;
    expect(instances).toContain('- [x] 每周复盘');
    expect(instances).toContain('✅ 2026-03-04');
    expect(instances.match(/^- \[ \]/gm)).toHaveLength(1);
    expect(instances).toContain('📅 2026-03-11');
    const ruleNote = port.peek(RULE_WHEN_DONE)!;
    expect(ruleNote).toContain('nextDue: 2026-03-11');
    expect(ruleNote).toContain('custom: 保留我');
    expect(ruleNote).toContain('每周复盘备注');
  });

  it('并发触发两次生成：实例不重复、generatedCount 不翻倍（连点命令）', async () => {
    const { port, repo } = await setup({ [RULE]: ruleFile('active') });
    // 模拟 onload 补生成与命令同一 tick 并发触发
    const [a, b] = await Promise.all([
      repo.generateRecurrenceInstances(TODAY),
      repo.generateRecurrenceInstances(TODAY),
    ]);
    expect(a.generated).toBe(4);
    expect(b.generated).toBe(0);
    const instances = port.peek(INSTANCES)!;
    expect(instances.match(/^- \[ \] 每日整理/gm)).toHaveLength(4);
    // 每条实例的块引用唯一，没有重复写入
    expect(instances.match(/\^tend-/g) ?? []).toHaveLength(4);
    const frontMatter = port.peek(RULE)!;
    expect(frontMatter).toContain('generatedCount: 4');
    expect(frontMatter).not.toContain('generatedCount: 8');
  });

  it('混合存储契约不变：任务仍是 md 行，规则/项目/目标/便签仍是 Tend/ 下 frontmatter', async () => {
    const { port, repo } = await setup({ [RULE]: ruleFile('active') });
    const project = await repo.createProject({ name: '甲项目' });
    const goal = await repo.createGoal({ title: '甲目标' });
    const note = await repo.createNote({
      content: '便签正文',
      date: '2026-03-04',
      startTime: '10:00',
      durationMinutes: 30,
    });
    const task = await repo.createTask({ title: '甲任务', filePath: 'Tend/收件箱.md' });

    expect(task.raw.startsWith('- [ ] 甲任务')).toBe(true);
    // 目标没有独立 filePath 字段，id 就是路径
    for (const path of [project.filePath, goal.id, note.filePath]) {
      expect(path.startsWith('Tend/')).toBe(true);
      expect(path.endsWith('.md')).toBe(true);
      expect(port.peek(path)).toMatch(/^---\n/);
    }
    // data.json 不归存储层管：仓库不写任何 JSON
    expect(port.paths().some((path) => path.endsWith('.json'))).toBe(false);
  });
});

describe('禁用 / 卸载生命周期：取消订阅、零写入、不改笔记', () => {
  const FILE = 'Tend/收件箱.md';

  it('dispose 后取消全部订阅：外部改写不再触发索引更新，也不再回调监听器', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲\n' });
    const seen: string[] = [];
    repo.onChange((change) => seen.push(change.type));
    const before = port.peek(FILE)!;

    repo.dispose();
    port.externalEdit(FILE, '- [ ] 甲（外部改过）\n');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toEqual([]);
    expect(port.peek(FILE)).toBe('- [ ] 甲（外部改过）\n');
    expect(before).toBe('- [ ] 甲\n');
  });

  it('dispose 后所有写接口一律拒绝，且磁盘上一个字节都没变', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲 #Q1\n' });
    const [task] = await repo.listTasks();
    const snapshot = new Map(port.paths().map((path) => [path, port.peek(path)]));
    const writes = port.writeCount;

    repo.dispose();

    const attempts: Array<Promise<unknown>> = [
      repo.updateTask(task.id, { status: 'done' }),
      repo.deleteTask(task.id),
      repo.createTask({ title: '卸载后新建', filePath: FILE }),
      repo.undoLastWrite(),
      repo.createProject({ name: '卸载后项目' }),
      repo.createGoal({ title: '卸载后目标' }),
      repo.createNote({ content: '卸载后便签', date: TODAY, startTime: '11:00' }),
      repo.createRecurrenceRule({ title: '卸载后规则', expression: 'every day', startDate: TODAY }),
      repo.generateRecurrenceInstances(TODAY),
      repo.setRootFolder('其它'),
    ];
    for (const attempt of attempts) {
      await expect(attempt).rejects.toBeInstanceOf(StorageDisposedError);
    }
    expect(port.writeCount).toBe(writes);
    for (const [path, content] of snapshot) expect(port.peek(path)).toBe(content);
    expect(port.trashedPaths).toEqual([]);
    // 读接口仍可用（退回内存快照），不再访问 vault
    await expect(repo.listTasks()).resolves.toHaveLength(1);
  });

  it('dispose 幂等：重复调用不抛错，卸载后再 initialize 不会重新挂监听', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲\n' });
    repo.dispose();
    expect(() => repo.dispose()).not.toThrow();
    await expect(repo.initialize()).rejects.toBeInstanceOf(StorageDisposedError);
    const before = port.peek(FILE)!;
    port.externalEdit(FILE, '- [ ] 外部\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(port.peek(FILE)).toBe('- [ ] 外部\n');
    expect(before).toBe('- [ ] 甲\n');
  });

  it('模拟 onunload：卸载时不动用户笔记，库内只多 Tend/ 目录下的文件', async () => {
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲 #Q1\n- [ ] 乙 #Q2\n' });
    const [first] = await repo.listTasks();
    await repo.updateTask(first!.id, { status: 'done' });
    const afterWrite = new Map(port.paths().map((path) => [path, port.peek(path)]));
    const writes = port.writeCount;

    repo.dispose();
    // 卸载之后等待一段时间：不能有任何迟到的写
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(port.writeCount).toBe(writes);
    for (const [path, content] of afterWrite) expect(port.peek(path)).toBe(content);
    // 没有新建额外文件 / 目录；所有文件都是普通 Markdown
    expect(port.paths()).toEqual([FILE]);
    expect(port.paths().every((path) => path.endsWith('.md'))).toBe(true);
  });
});

describe('取消即零执行：仓储层不存在「半写」', () => {
  it('写回失败时原文件保持字节不变，撤销栈不产生可撤销的假记录', async () => {
    const FILE = 'Tend/收件箱.md';
    const content = '# 标题\n\n- [ ] 甲 #Q1\n\n正文\n';
    const { port, repo } = await setup({ [FILE]: content });
    const [task] = await repo.listTasks();
    const original = port.write.bind(port);
    (port as unknown as { write: typeof port.write }).write = async () => {
      throw new Error('写入被拒绝');
    };
    await expect(repo.updateTask(task.id, { status: 'done' })).rejects.toThrow('写入被拒绝');
    expect(port.peek(FILE)).toBe(content);
    (port as unknown as { write: typeof port.write }).write = original;
    // 恢复后仍能正常写回（冲突不会污染索引）
    await repo.updateTask(task.id, { status: 'done' });
    expect(port.peek(FILE)).toContain('- [x] 甲 #Q1');
  });

  it('删除未确认 / 未调用仓储时零执行：仓储层不会自己发起删除', async () => {
    const FILE = 'Tend/收件箱.md';
    const { port, repo } = await setup({ [FILE]: '- [ ] 甲\n- [ ] 乙\n' });
    // 只列不删：与视图里「点了取消」等价
    const tasks = await repo.listTasks();
    expect(tasks).toHaveLength(2);
    expect(port.trashedPaths).toEqual([]);
    expect(port.peek(FILE)).toBe('- [ ] 甲\n- [ ] 乙\n');
  });
});

describe('写回补丁的纯函数边界（与仓库级互补）', () => {
  it('改 tags 保留结果标签，且结果标签仍在正确语义位', () => {
    const raw = '- [ ] 甲 #Q1 #结果/部分 #等待 #项目/alpha';
    const next = updateTaskLine(raw, { tags: ['本周'] });
    const parsed = parseTaskLine(next);
    expect(parsed.fields.result).toBe('partial');
    expect(parsed.fields.tags).toEqual(['本周']);
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.projectId).toBe('alpha');
    expect(next).not.toContain('#等待');
  });

  it('无结果标签时改 tags 行为不变（不凭空插入）', () => {
    const raw = '- [ ] 甲 #Q1 #等待';
    expect(updateTaskLine(raw, { tags: ['本周'] })).toBe('- [ ] 甲 #Q1 #本周');
    expect(updateTaskLine(raw, { tags: [] })).toBe('- [ ] 甲 #Q1');
  });
});
