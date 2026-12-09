import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import { extractFrontMatter } from '../src/storage/vaultPort';

const NOW = () => new Date(2026, 2, 4, 9, 30, 0);

async function setup(initial: Record<string, string> = {}): Promise<{
  port: MemoryVaultPort;
  repo: MarkdownTendRepository;
}> {
  const port = new MemoryVaultPort(initial);
  const repo = new MarkdownTendRepository({ port, now: NOW });
  await repo.initialize();
  return { port, repo };
}

/** 读出笔记的 frontmatter（直接从文件内容解析，验证真的落盘了）。 */
function frontMatterOf(port: MemoryVaultPort, path: string): Record<string, unknown> {
  const content = port.peek(path);
  expect(content, path).toBeDefined();
  return extractFrontMatter(content!);
}

describe('frontmatter 存储：项目', () => {
  it('创建项目写入 Tend/项目/<名称>.md 的 frontmatter', async () => {
    const { port, repo } = await setup();
    const project = await repo.createProject({
      name: '季度复盘',
      status: 'active',
      color: '#c2410c',
      startDate: '2026-01-01',
      endDate: '2026-03-31',
      goal: '把复盘流程固定下来',
      description: '每季度一次',
      slug: 'quarterly-review',
    });

    expect(project.id).toBe('Tend/项目/季度复盘.md');
    expect(project.name).toBe('季度复盘');
    expect(project.slug).toBe('quarterly-review');
    expect(project.status).toBe('active');
    expect(project.color).toBe('#c2410c');

    const frontMatter = frontMatterOf(port, project.filePath);
    expect(frontMatter).toMatchObject({
      tend: 'project',
      name: '季度复盘',
      tag: 'quarterly-review',
      status: 'active',
      color: '#c2410c',
      start: '2026-01-01',
      end: '2026-03-31',
      goal: '把复盘流程固定下来',
      description: '每季度一次',
      created: '2026-03-04T01:30:00.000Z',
      updated: '2026-03-04T01:30:00.000Z',
    });
  });

  it('重名项目自动加序号，不覆盖已有笔记', async () => {
    const { port, repo } = await setup();
    const first = await repo.createProject({ name: '同名项目' });
    const second = await repo.createProject({ name: '同名项目' });
    expect(first.filePath).toBe('Tend/项目/同名项目.md');
    expect(second.filePath).toBe('Tend/项目/同名项目 2.md');
    expect(port.exists(first.filePath)).toBe(true);
    expect(port.exists(second.filePath)).toBe(true);
  });

  it('更新项目字段，保留 created 与其它未知字段', async () => {
    const { port, repo } = await setup();
    const project = await repo.createProject({ name: '客户交付', status: 'active' });
    const path = project.filePath;

    // 用户手动加了一个 Tend 不认识的 frontmatter 字段
    const before = port.peek(path)!;
    port.seed(path, before.replace('status: active', 'status: active\ncustom-note: 保留我'));

    const updated = await repo.updateProject(path, {
      name: '客户交付（二期）',
      status: 'archived',
      endDate: '2026-06-30',
      starred: true,
    });

    expect(updated.name).toBe('客户交付（二期）');
    expect(updated.status).toBe('archived');
    expect(updated.endDate).toBe('2026-06-30');
    expect(updated.starred).toBe(true);

    const frontMatter = frontMatterOf(port, path);
    expect(frontMatter['custom-note']).toBe('保留我');
    expect(frontMatter.created).toBe('2026-03-04T01:30:00.000Z');
    // tag（slug）创建后不变，避免任务行里的 #项目/ 标签失效
    expect(frontMatter.tag).toBe('客户交付');
  });

  it('列表只返回项目目录下带 tend: project 的笔记', async () => {
    const { repo } = await setup({
      'Tend/项目/已有项目.md': '---\ntend: project\nname: 已有项目\ntag: existing\n---\n',
      'Tend/项目/随笔.md': '---\ntend: note\n---\n正文\n',
      'Tend/目标/某个目标.md': '---\ntend: goal\ntitle: 某个目标\n---\n',
      'Tend/项目/嵌套/别的.md': '---\ntend: project\nname: 嵌套\n---\n',
    });
    const projects = await repo.listProjects();
    expect(projects.map((project) => project.name)).toEqual(['已有项目']);
  });
});

describe('frontmatter 存储：目标', () => {
  it('创建目标写入 Tend/目标 下的 frontmatter', async () => {
    const { port, repo } = await setup();
    const goal = await repo.createGoal({
      title: '完成第一阶段验收',
      projectId: 'Tend/项目/客户交付.md',
      level: 'quarter',
      progress: 35,
      status: 'open',
      targetDate: '2026-06-30',
      order: 2,
    });

    expect(goal.id).toBe('Tend/目标/完成第一阶段验收.md');
    expect(goal.level).toBe('quarter');
    expect(goal.progress).toBe(35);

    const frontMatter = frontMatterOf(port, goal.id);
    expect(frontMatter).toMatchObject({
      tend: 'goal',
      title: '完成第一阶段验收',
      project: 'Tend/项目/客户交付.md',
      level: 'quarter',
      progress: 35,
      status: 'open',
      due: '2026-06-30',
      order: 2,
    });
  });

  it('更新目标进度并收窄到 0–100', async () => {
    const { port, repo } = await setup();
    const goal = await repo.createGoal({ title: '目标甲', progress: 10 });

    const updated = await repo.updateGoal(goal.id, { progress: 140, status: 'done' });
    expect(updated.progress).toBe(100);
    expect(updated.status).toBe('done');
    expect(frontMatterOf(port, goal.id).progress).toBe(100);

    const lowered = await repo.updateGoal(goal.id, { progress: -20, title: '目标甲（改）' });
    expect(lowered.progress).toBe(0);
    expect(lowered.title).toBe('目标甲（改）');
  });

  it('patchGoal 用 null 清空父目标 / 目标日期，缺省保持不变', async () => {
    const { port, repo } = await setup();
    const goal = await repo.createGoal({
      title: '带父子关系的目标',
      parentId: 'Tend/目标/上级.md',
      level: 'week',
      targetDate: '2026-03-08',
      progress: 40,
    });
    const patched = await repo.patchGoal!(goal.id, {
      parentId: null,
      targetDate: null,
      progress: 55,
    });
    expect(patched.parentId).toBeUndefined();
    expect(patched.targetDate).toBeUndefined();
    expect(patched.progress).toBe(55);
    const frontMatter = frontMatterOf(port, goal.id);
    expect(frontMatter.parent).toBeUndefined();
    expect(frontMatter.due).toBeUndefined();
    expect(frontMatter.level).toBe('week');
  });

  it('列表读取已有目标并跳过坏字段', async () => {
    const { repo } = await setup({
      'Tend/目标/正常.md':
        '---\ntend: goal\ntitle: 正常目标\nlevel: milestone\nprogress: 40\n---\n',
      'Tend/目标/脏数据.md':
        '---\ntend: goal\ntitle: 脏数据\nlevel: 未知层级\nprogress: 999\ndue: 2026-02-30\n---\n',
    });
    const goals = await repo.listGoals();
    const normal = goals.find((goal) => goal.title === '正常目标');
    const dirty = goals.find((goal) => goal.title === '脏数据');
    expect(normal?.progress).toBe(40);
    expect(dirty?.level).toBe('milestone');
    expect(dirty?.progress).toBe(100);
    expect(dirty?.targetDate).toBeUndefined();
  });
});

describe('frontmatter 存储：便签', () => {
  it('创建便签：frontmatter 存时间轴字段，正文存卡片文字', async () => {
    const { port, repo } = await setup();
    const note = await repo.createNote({
      content: '记一下今天想到的三件事',
      date: '2026-03-04',
      startTime: '09:15',
      durationMinutes: 20,
      color: '#65743a',
      starred: true,
    });

    expect(note.filePath).toBe('Tend/便签/2026-03-04-0915.md');
    expect(note.content).toBe('记一下今天想到的三件事');
    expect(note.startTime).toBe('09:15');
    expect(note.durationMinutes).toBe(20);

    const frontMatter = frontMatterOf(port, note.filePath);
    expect(frontMatter).toMatchObject({
      tend: 'note',
      date: '2026-03-04',
      start: '09:15',
      duration: 20,
      color: '#65743a',
      starred: true,
    });
    expect(port.peek(note.filePath)).toContain('记一下今天想到的三件事');
  });

  it('同一天同一时刻的便签不会互相覆盖', async () => {
    const { repo } = await setup();
    const first = await repo.createNote({
      content: '第一条',
      date: '2026-03-04',
      startTime: '09:15',
      durationMinutes: 10,
    });
    const second = await repo.createNote({
      content: '第二条',
      date: '2026-03-04',
      startTime: '09:15',
      durationMinutes: 10,
    });
    expect(first.filePath).toBe('Tend/便签/2026-03-04-0915.md');
    expect(second.filePath).toBe('Tend/便签/2026-03-04-0915-2.md');
    expect((await repo.listNotes()).map((note) => note.content).sort()).toEqual([
      '第一条',
      '第二条',
    ]);
  });

  it('更新便签正文只替换正文，保留 frontmatter 与用户自定义字段', async () => {
    const { port, repo } = await setup();
    const note = await repo.createNote({
      content: '旧正文',
      date: '2026-03-04',
      startTime: '10:00',
      durationMinutes: 5,
    });

    const before = port.peek(note.filePath)!;
    port.seed(note.filePath, before.replace('duration: 5', 'duration: 5\ncustom: 保留'));

    const updated = await repo.updateNote(note.filePath, {
      content: '新正文\n第二行',
      durationMinutes: 45,
      starred: true,
    });

    expect(updated.content).toBe('新正文\n第二行');
    expect(updated.durationMinutes).toBe(45);
    expect(updated.starred).toBe(true);

    const content = port.peek(note.filePath)!;
    expect(content).toContain('custom: 保留');
    expect(content).toContain('duration: 45');
    expect(content).toContain('新正文\n第二行');
    expect(content).not.toContain('旧正文');
  });
});

describe('frontmatter 存储：循环规则', () => {
  it('创建规则写入 frontmatter，并把 start 作为锚点', async () => {
    const { port, repo } = await setup();
    const rule = await repo.createRecurrenceRule({
      title: '每周整理',
      expression: 'every week on Mon,Wed',
      startDate: '2026-03-04',
      quadrant: 'Q2',
      estimatedMinutes: 30,
      projectId: 'alpha',
      targetFile: '循环/每周.md',
      status: 'active',
      frequency: 'week',
      interval: 1,
    });

    expect(rule.id).toBe('Tend/循环/每周整理.md');
    expect(rule.expression).toBe('every week on Mon,Wed');
    expect(rule.nextRun).toBe('2026-03-04');

    const frontMatter = frontMatterOf(port, rule.id);
    expect(frontMatter).toMatchObject({
      tend: 'recurrence',
      title: '每周整理',
      rule: 'every week on Mon,Wed',
      start: '2026-03-04',
      nextDue: '2026-03-04',
      quadrant: 'Q2',
      estimate: 30,
      project: 'alpha',
      targetFile: '循环/每周.md',
      status: 'active',
    });
  });

  it('创建时拒绝无法解析的规则表达式', async () => {
    const { repo } = await setup();
    await expect(
      repo.createRecurrenceRule({
        title: '坏规则',
        expression: 'every blue moon',
        frequency: 'week',
        interval: 1,
        status: 'active',
      }),
    ).rejects.toThrow('无法解析循环规则');
  });

  it('更新规则表达式与状态，并刷新 nextRun', async () => {
    const { port, repo } = await setup();
    const rule = await repo.createRecurrenceRule({
      title: '每月对账',
      expression: 'every month on 15',
      startDate: '2026-01-15',
      frequency: 'month',
      interval: 1,
      status: 'active',
    });

    const updated = await repo.updateRecurrenceRule(rule.id, {
      expression: 'every month on 25',
      nextRun: '2026-03-25',
      status: 'paused',
      estimatedMinutes: 60,
    });

    expect(updated.expression).toBe('every month on 25');
    expect(updated.nextRun).toBe('2026-03-25');
    expect(updated.status).toBe('paused');
    expect(updated.estimatedMinutes).toBe(60);
    expect(frontMatterOf(port, rule.id)).toMatchObject({
      rule: 'every month on 25',
      nextDue: '2026-03-25',
      status: 'paused',
      estimate: 60,
    });
  });

  it('更新为无法解析的表达式时拒绝，文件保持原样', async () => {
    const { port, repo } = await setup();
    const rule = await repo.createRecurrenceRule({
      title: '每周例会',
      expression: 'every week on Friday',
      startDate: '2026-03-06',
      frequency: 'week',
      interval: 1,
      status: 'active',
    });
    const before = port.peek(rule.id);

    await expect(
      repo.updateRecurrenceRule(rule.id, { expression: 'every other blue moon' }),
    ).rejects.toThrow('无法解析循环规则');
    expect(port.peek(rule.id)).toBe(before);
  });

  it('列表按 tend: recurrence 过滤', async () => {
    const { repo } = await setup({
      'Tend/循环/真实规则.md':
        '---\ntend: recurrence\ntitle: 真实规则\nrule: every day\nstatus: active\n---\n',
      'Tend/循环/普通笔记.md': '---\ntend: note\n---\n不是规则\n',
    });
    const rules = await repo.listRecurrenceRules();
    expect(rules.map((rule) => rule.title)).toEqual(['真实规则']);
    expect(rules[0].frequency).toBe('day');
  });
});

describe('frontmatter 存储：删除走回收站，不动任务行', () => {
  it('删除项目调用 trash 而不是永久删除，项目文件进回收站', async () => {
    const { port, repo } = await setup();
    const project = await repo.createProject({ name: '要归档的项目' });

    await repo.deleteProject(project.id);

    expect(port.exists(project.filePath)).toBe(false);
    expect(port.trashedPaths).toContain(project.filePath);
    expect(await repo.getProject(project.filePath)).toBeNull();
  });

  it('删除项目不改任何任务行：任务上的 #项目/<slug> 原样保留', async () => {
    const taskLines = [
      '- [ ] 跟进客户 #项目/alpha 📅 2026-03-10',
      '- [x] 已完成的事 #项目/alpha ✅ 2026-03-01',
      '- [ ] 无关任务 #Q1',
    ];
    const { port, repo } = await setup({
      'Tend/收件箱.md': `${taskLines.join('\n')}\n`,
    });
    const project = await repo.createProject({ name: 'alpha', slug: 'alpha' });
    const before = port.peek('Tend/收件箱.md');

    await repo.deleteProject(project.id);

    expect(port.peek('Tend/收件箱.md')).toBe(before);
    expect(port.peek('Tend/收件箱.md')).toContain('#项目/alpha');
    const tasks = await repo.listTasks();
    expect(tasks.map((task) => task.raw)).toEqual(taskLines);
  });

  it('删除目标 / 便签 / 规则都走 trash', async () => {
    const { port, repo } = await setup();
    const goal = await repo.createGoal({ title: '临时目标' });
    const note = await repo.createNote({
      content: '临时便签',
      date: '2026-03-04',
      startTime: '12:00',
      durationMinutes: 5,
    });
    const rule = await repo.createRecurrenceRule({
      title: '临时规则',
      expression: 'every day',
      startDate: '2026-03-04',
      frequency: 'day',
      interval: 1,
      status: 'active',
    });

    await repo.deleteGoal(goal.id);
    await repo.deleteNote(note.filePath);
    await repo.deleteRecurrenceRule(rule.id);

    expect(port.trashedPaths).toEqual(
      expect.arrayContaining([goal.id, note.filePath, rule.id]),
    );
    for (const path of [goal.id, note.filePath, rule.id]) {
      expect(port.exists(path)).toBe(false);
    }
    expect(await repo.listGoals()).toEqual([]);
    expect(await repo.listNotes()).toEqual([]);
    expect(await repo.listRecurrenceRules()).toEqual([]);
  });

  it('删除已不存在的实体返回 null / false，不抛错也不误删', async () => {
    const { repo, port } = await setup();
    await expect(repo.getProject('Tend/项目/没有这个.md')).resolves.toBeNull();
    await expect(repo.deleteProject('Tend/项目/没有这个.md')).resolves.toBeUndefined();
    expect(port.trashedPaths).toEqual([]);
  });
});

describe('frontmatter 存储：回收站失败必须诚实报错（C4 / D6）', () => {
  /** 建四类实体各一个，返回路径。 */
  async function seed(repo: MarkdownTendRepository): Promise<{
    project: string;
    goal: string;
    note: string;
    rule: string;
  }> {
    const project = await repo.createProject({ name: '回收站项目' });
    const goal = await repo.createGoal({ title: '回收站目标' });
    const note = await repo.createNote({
      content: '回收站便签',
      date: '2026-03-04',
      startTime: '12:00',
      durationMinutes: 5,
    });
    const rule = await repo.createRecurrenceRule({
      title: '回收站规则',
      expression: 'every day',
      startDate: '2026-03-04',
      frequency: 'day',
      interval: 1,
      status: 'active',
    });
    return { project: project.id, goal: goal.id, note: note.filePath, rule: rule.id };
  }

  it('trash 静默失败（文件仍在库）：remove 抛错、不返回成功、文件保留', async () => {
    const { port, repo } = await setup();
    const paths = await seed(repo);
    port.trashBehavior = 'keep';

    // 四类删除都走同一条 trash/remove 规则，逐个真实调用对应接口
    const removals: Array<[string, string, () => Promise<void>]> = [
      ['项目', paths.project, () => repo.deleteProject(paths.project)],
      ['目标', paths.goal, () => repo.deleteGoal(paths.goal)],
      ['便签', paths.note, () => repo.deleteNote(paths.note)],
      ['规则', paths.rule, () => repo.deleteRecurrenceRule(paths.rule)],
    ];
    for (const [label, path, remove] of removals) {
      await expect(remove()).rejects.toThrow('无法移入回收站');
      // 文件必须还在（只是没进回收站），且没有进 trashed 记录
      expect(port.exists(path), `${label} 不应消失`).toBe(true);
      expect(port.trashedPaths).not.toContain(path);
    }
    expect(port.trashCalls).toEqual(
      expect.arrayContaining(Object.values(paths).map((path) => path)),
    );
    // 实体仍在数据源里，列表不会出现「假删除」
    expect(await repo.getProject(paths.project)).not.toBeNull();
    expect(await repo.getGoal(paths.goal)).not.toBeNull();
    expect(await repo.getNote(paths.note)).not.toBeNull();
    expect(await repo.getRecurrenceRule(paths.rule)).not.toBeNull();
  });

  it('trash 直接抛错：错误信息透传为「无法移入回收站：…」', async () => {
    const { port, repo } = await setup();
    const project = await repo.createProject({ name: '会抛错的项目' });
    port.trashBehavior = 'throw';

    await expect(repo.deleteProject(project.id)).rejects.toThrow(
      /无法移入回收站：.*无法移入系统回收站/,
    );
    expect(port.exists(project.id)).toBe(true);
    expect(port.trashedPaths).not.toContain(project.id);
  });

  it('trash 成功时仍返回正常：文件离开库并入回收站记录', async () => {
    const { port, repo } = await setup();
    const paths = await seed(repo);

    await repo.deleteProject(paths.project);
    await repo.deleteGoal(paths.goal);
    await repo.deleteNote(paths.note);
    await repo.deleteRecurrenceRule(paths.rule);

    for (const path of Object.values(paths)) {
      expect(port.exists(path)).toBe(false);
      expect(port.trashedPaths).toContain(path);
    }
    expect(await repo.listProjects()).toEqual([]);
    expect(await repo.listGoals()).toEqual([]);
    expect(await repo.listNotes()).toEqual([]);
    expect(await repo.listRecurrenceRules()).toEqual([]);
  });
});

describe('frontmatter 存储：循环实例生成（落盘）', () => {
  it('生成实例写默认文件、回写 nextDue，重复执行不重复写', async () => {
    const port = new MemoryVaultPort();
    const repo = new MarkdownTendRepository({ port, now: () => new Date(2026, 2, 18, 9, 0, 0) });
    await repo.initialize();

    const rule = await repo.createRecurrenceRule({
      title: '隔天整理',
      expression: 'every 2 days',
      startDate: '2026-03-04',
      frequency: 'day',
      interval: 2,
      status: 'active',
    });

    const first = await repo.generateRecurrenceInstances('2026-03-10');
    expect(first.generated).toBe(4);
    const instances = 'Tend/循环/实例.md';
    expect(first.files).toEqual([instances]);
    const content = port.peek(instances)!;
    expect(content.match(/^- \[ \] 隔天整理/gm)).toHaveLength(4);
    expect(content).toContain('📅 2026-03-04');
    expect(content).toContain('📅 2026-03-10');
    expect(frontMatterOf(port, rule.id).nextDue).toBe('2026-03-12');

    // 同一截止日再跑一次：无新增
    const second = await repo.generateRecurrenceInstances('2026-03-10');
    expect(second.generated).toBe(0);
    expect(port.peek(instances)).toBe(content);

    // 推进三天：只补 03-12
    const third = await repo.generateRecurrenceInstances('2026-03-13');
    expect(third.generated).toBe(1);
    const after = port.peek(instances)!;
    expect(after).toContain('📅 2026-03-12');
    expect(after.match(/📅 2026-03-12/g)).toHaveLength(1);
  });

  it('暂停的规则不生成实例', async () => {
    const port = new MemoryVaultPort();
    const repo = new MarkdownTendRepository({ port, now: () => new Date(2026, 2, 10, 9, 0, 0) });
    await repo.initialize();
    await repo.createRecurrenceRule({
      title: '暂停规则',
      expression: 'every day',
      startDate: '2026-03-04',
      frequency: 'day',
      interval: 1,
      status: 'paused',
    });

    const result = await repo.generateRecurrenceInstances('2026-03-10');
    expect(result.generated).toBe(0);
    expect(result.rules).toBe(0);
    expect(port.exists('Tend/循环/实例.md')).toBe(false);
  });

  it('手写 / 旧规则笔记里的 end 也会截断生成，结束日当天仍可生成', async () => {
    const port = new MemoryVaultPort();
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const path = 'Tend/循环/手写结束日.md';
    port.seed(
      path,
      [
        '---',
        'tend: recurrence',
        'title: 手写结束日',
        'rule: every day',
        'status: active',
        'start: 2026-03-01',
        'nextDue: 2026-03-01',
        'end: 2026-03-04',
        '---',
        '',
      ].join('\n'),
    );
    const rule = (await repo.listRecurrenceRules()).find((item) => item.id === path);
    expect(rule?.endDate).toBe('2026-03-04');

    expect((await repo.generateRecurrenceInstances('2026-03-10')).generated).toBe(4);
    const content = port.peek('Tend/循环/实例.md')!;
    expect(content).toContain('📅 2026-03-04');
    expect(content).not.toContain('📅 2026-03-05');
  });

  it('新建规则写入 end，更新可修改 / 清空', async () => {
    const port = new MemoryVaultPort();
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '带结束日',
      expression: 'every day',
      startDate: '2026-03-01',
      endDate: '2026-03-10',
      status: 'active',
    });
    expect(frontMatterOf(port, rule.id).end).toBe('2026-03-10');

    await repo.updateRecurrenceRule(rule.id, { endDate: '2026-03-20' });
    expect((await repo.getRecurrenceRule(rule.id))?.endDate).toBe('2026-03-20');
    expect(frontMatterOf(port, rule.id).end).toBe('2026-03-20');

    await repo.updateRecurrenceRule(rule.id, { endDate: '' });
    expect((await repo.getRecurrenceRule(rule.id))?.endDate).toBeUndefined();
    expect(frontMatterOf(port, rule.id).end).toBeUndefined();
  });

  it('规则可指定 targetFile，生成结果进入该文件并写回 lastGenerated', async () => {
    const port = new MemoryVaultPort();
    const repo = new MarkdownTendRepository({ port, now: () => new Date(2026, 2, 9, 9, 0, 0) });
    await repo.initialize();
    const rule = await repo.createRecurrenceRule({
      title: '周一计划',
      expression: 'every week on Mon',
      startDate: '2026-03-02',
      targetFile: '循环/每周计划.md',
      frequency: 'week',
      interval: 1,
      status: 'active',
    });

    const result = await repo.generateRecurrenceInstances('2026-03-09');
    expect(result.generated).toBe(2);
    const path = 'Tend/循环/每周计划.md';
    expect(port.exists(path)).toBe(true);
    const frontMatter = frontMatterOf(port, rule.id);
    expect(frontMatter.lastGenerated).toBe('2026-03-09');
    expect(frontMatter.generatedCount).toBe(2);
    expect(frontMatter.nextDue).toBe('2026-03-16');
  });
});
