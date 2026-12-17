import { describe, expect, it } from 'vitest';
import { MemoryVaultPort } from './helpers/memoryVault';
import { MarkdownTendRepository } from '../src/storage/repository';
import {
  collectTaskTypes,
  formatTaskLine,
  parseTaskLine,
  sanitizeTaskType,
  serializeTaskLine,
  updateTaskLine,
} from '../src/storage/taskLine';

const NOW = () => new Date(2026, 2, 4, 9, 0, 0);
const FILE = 'Tend/收件箱.md';

describe('taskLine: 自定义任务类型 🏷️', () => {
  it('解析中英文标签并保持标题 / 象限 / 项目 / 标签等现有语法不变', () => {
    const line = '- [ ] 写周报 #Q1 #项目/alpha #标签 🏷️ 工作 📅 2026-12-10 ⏱ 30m';
    const parsed = parseTaskLine(line);
    expect(parsed.title).toBe('写周报');
    expect(parsed.fields.taskType).toBe('工作');
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.projectId).toBe('alpha');
    expect(parsed.fields.tags).toEqual(['标签']);
    expect(parsed.fields.dueDate).toBe('2026-12-10');
    expect(parsed.fields.estimatedMinutes).toBe(30);
    const token = parsed.tokens.find((item) => item.kind === 'taskType')!;
    expect(token).toBeDefined();
    expect(line.slice(token.start, token.end)).toBe('🏷️ 工作');
    expect(line.slice(token.valueStart, token.valueEnd)).toBe('工作');
    expect(serializeTaskLine(parsed)).toBe(line);
  });

  it('英文 / 数字 / 标点 / 带变体选择符的标签都精确 round-trip', () => {
    for (const label of ['work', 'research-2026', 'R&D', '调研', '工作_2', 'a.b']) {
      const line = `- [ ] 任务 🏷️ ${label} #Q2`;
      const parsed = parseTaskLine(line);
      expect(parsed.title).toBe('任务');
      expect(parsed.fields.taskType).toBe(label);
      expect(parsed.fields.quadrant).toBe('Q2');
      expect(serializeTaskLine(parsed)).toBe(line);
    }
    const noVs = '- [ ] 任务 🏷 调研';
    expect(parseTaskLine(noVs).fields.taskType).toBe('调研');
  });

  it('未设置 / 空值不写 token，且不误伤标题里的 #Q1 / #项目 与普通 🏷️ 文本', () => {
    const plain = '- [ ] 标题 #Q1 #项目/alpha 🏷️贴纸';
    const parsed = parseTaskLine(plain);
    expect(parsed.fields.taskType).toBeUndefined();
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.projectId).toBe('alpha');
    expect(parsed.title).toBe('标题 🏷️贴纸');
    expect(updateTaskLine(plain, {})).toBe(plain);
    expect(updateTaskLine(plain, { taskType: undefined })).toBe(plain);
    expect(updateTaskLine(plain, { taskType: '' })).toBe(plain);
    expect(formatTaskLine({ title: '新任务' })).toBe('- [ ] 新任务');
    expect(formatTaskLine({ title: '新任务', taskType: '   ' })).toBe('- [ ] 新任务');
  });

  it('sanitize 会 trim、去换行并把内部空白折叠成单 token', () => {
    expect(sanitizeTaskType('  工作  调研 \n')).toBe('工作-调研');
    expect(sanitizeTaskType('\t\n')).toBeUndefined();
    expect(sanitizeTaskType(undefined)).toBeUndefined();
    const line = updateTaskLine('- [ ] 甲', { taskType: '  工作   调研  ' });
    expect(line).toBe('- [ ] 甲 🏷️ 工作-调研');
    expect(parseTaskLine(line).fields.taskType).toBe('工作-调研');
  });

  it('写入 / 替换 / 清除只动类型 token，其余字节与行尾注释保留', () => {
    const base = '- [ ] 甲  #Q1  <!-- 注释 -->  ';
    const withType = updateTaskLine(base, { taskType: '工作' });
    expect(withType).toBe('- [ ] 甲  #Q1 🏷️ 工作  <!-- 注释 -->  ');
    expect(updateTaskLine(withType, { taskType: '生活' })).toBe(
      '- [ ] 甲  #Q1 🏷️ 生活  <!-- 注释 -->  ',
    );
    // 幂等
    expect(updateTaskLine(withType, { taskType: '工作' })).toBe(withType);
    expect(updateTaskLine(withType, { taskType: null })).toBe(base);
    expect(updateTaskLine(withType, { taskType: '' })).toBe(base);
  });

  it('formatTaskLine 写入任务类型，解析可读回', () => {
    const line = formatTaskLine({ title: '新建', taskType: '调研', quadrant: 'Q1' });
    expect(line).toBe('- [ ] 新建 🏷️ 调研 #Q1');
    const parsed = parseTaskLine(line);
    expect(parsed.fields.title).toBe('新建');
    expect(parsed.fields.taskType).toBe('调研');
    expect(parsed.fields.quadrant).toBe('Q1');
  });

  it('collectTaskTypes 收集非空 taskType 去重排序', () => {
    const types = collectTaskTypes([
      { taskType: '工作' },
      { taskType: ' 调研 ' },
      { taskType: '工作' },
      { taskType: '' },
      {},
      { taskType: '   ' },
    ]);
    expect(types).toEqual(
      ['工作', '调研'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    );
    expect(collectTaskTypes([])).toEqual([]);
  });
});

describe('repository: 自定义任务类型写回', () => {
  async function setup(initial: Record<string, string> = {}) {
    const port = new MemoryVaultPort(initial);
    const repo = new MarkdownTendRepository({ port, now: NOW });
    await repo.initialize();
    return { port, repo };
  }

  it('createTask 写 taskType token；未设置时不写 token', async () => {
    const { port, repo } = await setup();
    const withType = await repo.createTask({ title: '甲', taskType: '工作', filePath: FILE });
    const withoutType = await repo.createTask({ title: '乙', filePath: FILE });
    expect(withType.taskType).toBe('工作');
    expect(withoutType.taskType).toBeUndefined();
    const content = port.peek(FILE)!;
    expect(content).toContain('- [ ] 甲 🏷️ 工作');
    expect(content).toContain('- [ ] 乙\n');
    expect(content.match(/🏷️/g)).toHaveLength(1);
  });

  it('updateTask 只增删 / 替换类型 token，保留行内其他字节', async () => {
    const raw = '- [ ] 丙 #Q1  ⏱ 30m  <!-- keep -->  ';
    const { port, repo } = await setup({ [FILE]: `${raw}\n` });
    const [task] = await repo.listTasks();
    expect(task.taskType).toBeUndefined();

    await repo.updateTask(task.id, { taskType: '调研' });
    expect(port.peek(FILE)).toBe(
      '- [ ] 丙 #Q1  ⏱ 30m 🏷️ 调研  <!-- keep -->  \n',
    );
    const changed = await repo.updateTask(task.id, { taskType: '生活' });
    expect(changed.taskType).toBe('生活');
    expect(port.peek(FILE)).toBe(
      '- [ ] 丙 #Q1  ⏱ 30m 🏷️ 生活  <!-- keep -->  \n',
    );
    await repo.updateTask(task.id, { taskType: null as unknown as string | undefined });
    expect(port.peek(FILE)).toBe(`${raw}\n`);
    const [after] = await repo.listTasks();
    expect(after.taskType).toBeUndefined();
  });
});
