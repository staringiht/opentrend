/**
 * 循环规则补强：when done、跳过本次、结束日的仓库级行为。
 *
 * 走真 Repository + 内存 vault，锁住「完成当场写回下一条」「跳过不当成完成」
 * 以及结束日截断，避免只测纯函数而漏掉落盘路径。
 */
import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';

const INSTANCES = 'Tend/循环/实例.md';

function setup(now: Date, initial: Record<string, string> = {}) {
  const port = new MemoryVaultPort(initial);
  const repo = new MarkdownTendRepository({ port, now: () => now });
  return { port, repo };
}

async function ruleNote(port: MemoryVaultPort, path: string): Promise<string> {
  return port.peek(path) ?? '';
}

describe('循环规则：when done 落盘', () => {
  it('打开库只生成一条，已有未完成实例就不再堆积', async () => {
    const now = new Date(2026, 2, 10, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每日站会',
      expression: 'every day when done',
      startDate: '2026-03-01',
      status: 'active',
    });

    const first = await repo.generateRecurrenceInstances('2026-03-10');
    expect(first.generated).toBe(1);
    const content = port.peek(INSTANCES)!;
    expect(content.match(/^- \[ \]/gm)).toHaveLength(1);
    expect(content).toContain('📅 2026-03-10');
    expect(content).toContain('🔁 every day when done');
    expect(await ruleNote(port, rule.id)).toContain('nextDue: 2026-03-10');

    // 再推进几天：仍有未完成实例，不再为错过的日期补一串
    const second = await repo.generateRecurrenceInstances('2026-03-15');
    expect(second.generated).toBe(0);
    expect(port.peek(INSTANCES)).toBe(content);
  });

  it('勾选完成后当场按完成日生成下一次（周三完成 → 下周三）', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0); // 周三
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每周复盘',
      expression: 'every week when done',
      startDate: '2026-03-02', // 周一
      status: 'active',
    });

    // 周一先生成这一次
    expect((await repo.generateRecurrenceInstances('2026-03-02')).generated).toBe(1);
    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    expect(task.raw).toContain('📅 2026-03-02');

    // 周三在 Tend 里勾选完成：完成写回下一条，日期为完成日加一周
    await repo.updateTask(task.id, { status: 'done' }, task.raw);
    const content = port.peek(INSTANCES)!;
    expect(content).toContain('- [x] 每周复盘');
    expect(content).toContain('✅ 2026-03-04');
    expect(content).toContain('📅 2026-03-11');
    expect(content.match(/^- \[ \]/gm)).toHaveLength(1);
    expect(await ruleNote(port, rule.id)).toContain('nextDue: 2026-03-11');

    // 后续打开库不会把 03-05 ~ 03-10 之间的日期补出来
    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(0);
    expect(port.peek(INSTANCES)).toBe(content);
  });

  it('显式星期的 when done 按表达式落在该星期，完成日只做锚点', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0); // 周三
    const { port, repo } = setup(now);
    await repo.initialize();
    await repo.createRecurrenceRule({
      title: '周二复盘',
      expression: 'every week on Tuesday when done',
      startDate: '2026-03-03', // 周二
      status: 'active',
    });

    expect((await repo.generateRecurrenceInstances('2026-03-03')).generated).toBe(1);
    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    await repo.updateTask(task.id, { status: 'done' }, task.raw);
    const content = port.peek(INSTANCES)!;
    expect(content).toContain('✅ 2026-03-04');
    expect(content).toContain('📅 2026-03-10');
    expect(content).not.toContain('📅 2026-03-11');
  });
});

describe('循环规则：跳过本次', () => {
  it('默认规则跳过下一次：规则仍在，被跳过的日期不再生成', async () => {
    const now = new Date(2026, 2, 5, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每日整理',
      expression: 'every day',
      startDate: '2026-03-01',
      status: 'active',
    });
    await repo.generateRecurrenceInstances('2026-03-05');

    const skipped = await repo.skipRecurrenceOccurrence(rule.id, '2026-03-05');
    expect(skipped.skippedDate).toBe('2026-03-06');
    expect(skipped.nextDate).toBe('2026-03-07');
    expect(skipped.ended).toBe(false);
    expect(skipped.removed).toBe(false);
    expect((await repo.getRecurrenceRule(rule.id))?.status).toBe('active');

    await repo.generateRecurrenceInstances('2026-03-10');
    const content = port.peek(INSTANCES)!;
    expect(content).not.toContain('📅 2026-03-06');
    expect(content).toContain('📅 2026-03-07');
    expect(content).toContain('📅 2026-03-10');
  });

  it('when done 跳过：删掉这一次未完成行，不动已完成实例，也不当成完成', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0); // 周三
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每周复盘',
      expression: 'every week when done',
      startDate: '2026-03-02',
      status: 'active',
    });
    await repo.generateRecurrenceInstances('2026-03-02');
    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    await repo.updateTask(task.id, { status: 'done' }, task.raw);

    // 完成后下一次已经生成在 03-11；跳过它，应只去掉这一行并推进到 03-18
    const skipped = await repo.skipRecurrenceOccurrence(rule.id, '2026-03-04');
    expect(skipped).toMatchObject({
      skippedDate: '2026-03-11',
      nextDate: '2026-03-18',
      ended: false,
      removed: true,
    });
    const content = port.peek(INSTANCES)!;
    expect(content).toContain('- [x] 每周复盘');
    expect(content).toContain('✅ 2026-03-04');
    expect(content).not.toContain('📅 2026-03-11');
    expect((await repo.getRecurrenceRule(rule.id))?.nextRun).toBe('2026-03-18');

    // 再次补生成只写 03-18，不会把跳过的 03-11 写回来
    await repo.generateRecurrenceInstances('2026-03-20');
    const after = port.peek(INSTANCES)!;
    expect(after).not.toContain('📅 2026-03-11');
    expect(after).toContain('📅 2026-03-18');
  });

  it('下一次超过结束日时跳过后视为已结束，不再生成', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '限时规则',
      expression: 'every week',
      startDate: '2026-03-02',
      endDate: '2026-03-12',
      status: 'active',
    });
    await repo.generateRecurrenceInstances('2026-03-04');

    const skipped = await repo.skipRecurrenceOccurrence(rule.id, '2026-03-04');
    expect(skipped.ended).toBe(true);
    expect(skipped.nextDate).toBeNull();
    expect(port.peek(INSTANCES)).not.toContain('📅 2026-03-16');
    expect((await repo.generateRecurrenceInstances('2026-03-30')).generated).toBe(0);
  });
});

describe('循环规则：结束日接通', () => {
  it('结束日当天可以生成，晚于结束日不写出；可修改与清空', async () => {
    const now = new Date(2026, 2, 10, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '短周期',
      expression: 'every day',
      startDate: '2026-03-01',
      endDate: '2026-03-05',
      status: 'active',
    });
    expect((await repo.getRecurrenceRule(rule.id))?.endDate).toBe('2026-03-05');

    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(5);
    let content = port.peek(INSTANCES)!;
    expect(content).toContain('📅 2026-03-05');
    expect(content).not.toContain('📅 2026-03-06');

    await repo.updateRecurrenceRule(rule.id, { endDate: '2026-03-07' });
    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(2);
    content = port.peek(INSTANCES)!;
    expect(content).toContain('📅 2026-03-07');
    expect(content).not.toContain('📅 2026-03-08');

    await repo.updateRecurrenceRule(rule.id, { endDate: '' });
    expect((await repo.getRecurrenceRule(rule.id))?.endDate).toBeUndefined();
    expect((await repo.generateRecurrenceInstances('2026-03-09')).generated).toBe(2);
    content = port.peek(INSTANCES)!;
    expect(content).toContain('📅 2026-03-08');
    expect(content).toContain('📅 2026-03-09');
  });

  it('完成最后一条时下一次越过结束日：不写实例，记回下一次并显示已结束', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '限时每周',
      expression: 'every week when done',
      startDate: '2026-03-02',
      endDate: '2026-03-10',
      status: 'active',
    });
    await repo.generateRecurrenceInstances('2026-03-02');
    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    await repo.updateTask(task.id, { status: 'done' }, task.raw);

    const saved = await repo.getRecurrenceRule(rule.id);
    expect(saved?.nextRun).toBe('2026-03-11');
    expect(port.peek(INSTANCES)!.match(/^- \[ \]/gm)).toBeNull();
  });

  it('结束日期不能早于开始日期', async () => {
    const now = new Date(2026, 2, 10, 9, 0, 0);
    const { repo } = setup(now);
    await repo.initialize();
    await expect(
      repo.createRecurrenceRule({
        title: '错误结束日',
        expression: 'every day',
        startDate: '2026-03-05',
        endDate: '2026-03-04',
        status: 'active',
      }),
    ).rejects.toThrow(/结束日期不能早于开始日期/);

    const rule = await repo.createRecurrenceRule({
      title: '改结束日',
      expression: 'every day',
      startDate: '2026-03-05',
      status: 'active',
    });
    await expect(
      repo.updateRecurrenceRule(rule.id, { endDate: '2026-03-01' }),
    ).rejects.toThrow(/结束日期不能早于开始日期/);
  });
});

describe('循环规则：详情开关下次按完成日计算', () => {
  it('打开开关只改 rule 后缀并同步未完成行的 🔁，已完成实例与开始日不变', async () => {
    const now = new Date(2026, 2, 4, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每日站会',
      expression: 'every day',
      startDate: '2026-03-01',
      status: 'active',
    });

    expect((await repo.generateRecurrenceInstances('2026-03-01')).generated).toBe(1);
    const task = (await repo.listTasks()).find((item) => item.filePath === INSTANCES)!;
    await repo.updateTask(task.id, { status: 'done' }, task.raw);
    expect((await repo.generateRecurrenceInstances('2026-03-04')).generated).toBe(3);

    const before = port.peek(INSTANCES)!;
    expect(before).toContain('- [x] 每日站会');
    expect(before.match(/🔁 every day(?! when done)/g)?.length).toBeGreaterThanOrEqual(1);

    const updated = await repo.setRecurrenceWhenDone(rule.id, true);
    expect(updated.expression).toBe('every day when done');
    expect(updated.whenDone).toBe(true);
    expect(updated.startDate).toBe('2026-03-01');
    const note = await ruleNote(port, rule.id);
    expect(note).toMatch(/rule: ["']?every day when done["']?/);
    expect(note).toContain('start: 2026-03-01');

    const after = port.peek(INSTANCES)!;
    const openLines = after.split('\n').filter((line) => /^- \[ \]/.test(line));
    const doneLines = after.split('\n').filter((line) => /^- \[x\]/.test(line));
    expect(openLines.length).toBeGreaterThan(0);
    expect(openLines.every((line) => line.includes('🔁 every day when done'))).toBe(true);
    expect(doneLines.length).toBe(1);
    expect(doneLines[0]).toContain('🔁 every day');
    expect(doneLines[0]).not.toContain('when done');

    // 打开后不再为错过的过去日期堆积
    const contentAfterToggle = after;
    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(0);
    expect(port.peek(INSTANCES)).toBe(contentAfterToggle);
  });

  it('关闭开关恢复按计划日补齐到今天，并同步未完成行的 🔁', async () => {
    const now = new Date(2026, 2, 10, 9, 0, 0);
    const { port, repo } = setup(now);
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '每日站会',
      expression: 'every day when done',
      startDate: '2026-03-01',
      status: 'active',
    });
    expect((await repo.generateRecurrenceInstances('2026-03-04')).generated).toBe(1);
    const openBefore = port.peek(INSTANCES)!;
    expect(openBefore).toContain('🔁 every day when done');
    expect(openBefore.match(/^- \[ \]/gm)).toHaveLength(1);

    const updated = await repo.setRecurrenceWhenDone(rule.id, false);
    expect(updated.expression).toBe('every day');
    expect(updated.whenDone).toBe(false);
    expect(updated.startDate).toBe('2026-03-01');
    expect(await ruleNote(port, rule.id)).toMatch(/rule: ["']?every day["']?/);
    expect(port.peek(INSTANCES)).toContain('🔁 every day');
    expect(port.peek(INSTANCES)).not.toContain('when done');

    const filled = await repo.generateRecurrenceInstances('2026-03-10');
    expect(filled.generated).toBeGreaterThan(0);
    const content = port.peek(INSTANCES)!;
    expect(content).toContain('📅 2026-03-10');
    expect(content.match(/^- \[ \]/gm)!.length).toBeGreaterThan(1);
  });
});
