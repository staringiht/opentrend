import { describe, expect, it } from 'vitest';
import {
  parseTaskLine,
  serializeTaskLine,
  updateTaskLine,
  formatTaskLine,
  findToken,
  isTaskLine,
} from '../src/storage/taskLine';

const SAMPLES: string[] = [
  '- [ ] 写周报 #Q1 #项目/alpha ⏱ 30m 📅 2026-11-20 ⏳ 2026-11-18 🛫 2026-11-17 ✅ 2026-11-21 🔁 every week ^blk-1',
  '  - [x] 中文任务 [[链接]] [别名](https://example.com) #Q2 #标签 #项目/beta ⏱ 1h 📅 2025-06-04 ⏫ ⏫ ⏫ ^id',
  '\t* [X] Tab 缩进 + 星号列表',
  '+ [/] 自定义状态保留',
  '- [ ] 任务  📅  2026-01-01   多空格',
  '- [ ] emoji ⏱️ 2h 带变体选择符',
  '- [ ] 行尾注释 <!-- note --> #Q4',
  '- [ ] `#Q1` 在行内代码里不算标签',
  '- [ ] [链接](https://example.com/#Q1) 也不算标签',
  '- [ ] 尾随空格   ',
  '- [ ] 🔁 every 2 weeks on Friday',
  '- [ ] 前 #Q3 后 #Q4',
  '- [ ] 任务 ^block-id',
  '- [ ] 标题里有 #井号 与 #标签/嵌套 和 #项目/x',
  '- [x] 已完成 📅 2024-02-29 ✅ 2024-03-01',
  '- [] 不是标准任务行',
  '普通段落，不是任务',
  '',
  '- [ ]',
  '- [x] ',
];

describe('taskLine: 解析', () => {
  it('解析标准任务行的全部字段', () => {
    const parsed = parseTaskLine(SAMPLES[0]);
    expect(parsed.isTask).toBe(true);
    expect(parsed.status).toBe('open');
    expect(parsed.title).toBe('写周报');
    expect(parsed.fields).toMatchObject({
      quadrant: 'Q1',
      projectId: 'alpha',
      estimatedMinutes: 30,
      dueDate: '2026-11-20',
      scheduledDate: '2026-11-18',
      startDate: '2026-11-17',
      completedAt: '2026-11-21',
      recurrence: 'every week',
      blockId: 'blk-1',
    });
  });

  it('区分任务行与非任务行', () => {
    expect(isTaskLine('- [ ] 甲')).toBe(true);
    expect(isTaskLine('  * [x] 乙')).toBe(true);
    expect(isTaskLine('- [] 丙')).toBe(false);
    expect(isTaskLine('丁')).toBe(false);
    expect(isTaskLine('')).toBe(false);
  });

  it('缩进、列表符号与状态字符原样保留', () => {
    const parsed = parseTaskLine('\t* [X] 丙');
    expect(parsed.indent).toBe('\t');
    expect(parsed.marker).toBe('*');
    expect(parsed.statusChar).toBe('X');
    expect(parsed.status).toBe('done');
  });

  it('链接 / 行内代码里的 #Q1 不算象限', () => {
    expect(parseTaskLine('- [ ] `#Q1` 代码').fields.quadrant).toBeUndefined();
    expect(parseTaskLine('- [ ] [x](https://a/#Q1) 链接').fields.quadrant).toBeUndefined();
    expect(parseTaskLine('- [ ] #Q1#Q2 粘连').fields.quadrant).toBeUndefined();
    expect(parseTaskLine('- [ ] 前 #Q3 后 #Q4').fields.quadrant).toBe('Q3');
  });

  it('链接与行尾注释留在标题里', () => {
    const parsed = parseTaskLine(SAMPLES[1]);
    expect(parsed.title).toBe('中文任务 [[链接]] [别名](https://example.com)');
    expect(parseTaskLine('- [ ] 行尾注释 <!-- note --> #Q4').title).toBe('行尾注释 <!-- note -->');
  });

  it('重复优先级全部记录，首个别名生效', () => {
    const parsed = parseTaskLine('- [ ] 甲 ⏫ ⏫ ⏫');
    const priorities = parsed.tokens.filter((token) => token.kind === 'priority');
    expect(priorities).toHaveLength(3);
    expect(parsed.fields.priority).toBe('highest');
  });

  it('每个 token 的位置区间都能精确切出原文', () => {
    for (const raw of SAMPLES) {
      const parsed = parseTaskLine(raw);
      for (const token of parsed.tokens) {
        expect(raw.slice(token.start, token.end)).toBe(token.raw);
        expect(token.valueStart).toBeGreaterThanOrEqual(token.start);
        expect(token.valueEnd).toBeLessThanOrEqual(token.end);
        expect(token.valueStart).toBeLessThanOrEqual(token.valueEnd);
      }
      for (const tag of parsed.tags) {
        expect(raw.slice(tag.start, tag.end)).toBe(`#${tag.name}`);
      }
      if (parsed.blockId) {
        expect(raw.slice(parsed.blockId.start, parsed.blockId.end)).toBe(`^${parsed.blockId.id}`);
      }
    }
  });

  it('token 按位置排序', () => {
    const parsed = parseTaskLine(SAMPLES[0]);
    const starts = parsed.tokens.map((token) => token.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });
});

describe('taskLine: round-trip', () => {
  it('未修改时 serialize 逐字节还原', () => {
    for (const raw of SAMPLES) {
      expect(serializeTaskLine(parseTaskLine(raw))).toBe(raw);
    }
  });

  it('空标题 / 只有 token 的行也能还原', () => {
    for (const raw of ['- [ ] #Q1', '- [ ] ⏱ 30m', '- [ ] ^abc', '- [ ]']) {
      expect(serializeTaskLine(parseTaskLine(raw))).toBe(raw);
    }
  });
});

describe('taskLine: 改一个字段只动对应 token', () => {
  const raw = SAMPLES[0];

  it('改象限', () => {
    const next = updateTaskLine(raw, { quadrant: 'Q3' });
    expect(next).toBe(raw.replace('#Q1', '#Q3'));
  });

  it('改截止日', () => {
    const next = updateTaskLine(raw, { dueDate: '2027-01-02' });
    expect(next).toBe(raw.replace('2026-11-20', '2027-01-02'));
  });

  it('删除截止日只移除该 token', () => {
    const next = updateTaskLine(raw, { dueDate: null });
    expect(next).toBe(raw.replace(' 📅 2026-11-20', ''));
  });

  it('改标题不动其它 token', () => {
    const next = updateTaskLine(raw, { title: '新标题' });
    expect(next).toBe(raw.replace('写周报', '新标题'));
  });

  it('改状态不动正文', () => {
    const next = updateTaskLine(raw, { status: 'done' });
    expect(next).toBe(raw.replace('- [ ]', '- [x]'));
  });

  it('改估时保留原单位', () => {
    const h = '- [ ] 甲 ⏱ 1h';
    expect(updateTaskLine(h, { estimatedMinutes: 120 })).toBe('- [ ] 甲 ⏱ 2h');
    expect(updateTaskLine(h, { estimatedMinutes: 45 })).toBe('- [ ] 甲 ⏱ 45m');
  });

  it('改优先级只改优先级 token', () => {
    const dirty = '- [ ] 甲 ⏫ ⏫ ⏫ #Q1';
    expect(updateTaskLine(dirty, { priority: 'low' })).toBe('- [ ] 甲 🔽 🔽 🔽 #Q1');
    expect(updateTaskLine(dirty, { priority: 'medium' })).toBe('- [ ] 甲 #Q1');
  });

  it('新增 token 插在已有 token 之后、块引用之前', () => {
    const next = updateTaskLine('- [ ] 甲 ^blk', { dueDate: '2026-01-01' });
    expect(next).toBe('- [ ] 甲 📅 2026-01-01 ^blk');
  });

  it('新增 token 不会排到循环规则后面', () => {
    const next = updateTaskLine('- [ ] 甲 🔁 every week', { quadrant: 'Q4' });
    expect(next).toBe('- [ ] 甲 #Q4 🔁 every week');
  });

  it('改项目标签会清理 slug 里的空格', () => {
    const next = updateTaskLine('- [ ] 甲 #项目/old', { projectId: '新 项目' });
    expect(next).toBe('- [ ] 甲 #项目/新-项目');
  });

  it('改块引用', () => {
    expect(updateTaskLine('- [ ] 甲 ^old', { blockId: 'new-id' })).toBe('- [ ] 甲 ^new-id');
    expect(updateTaskLine('- [ ] 甲 ^old', { blockId: null })).toBe('- [ ] 甲');
  });

  it('未提供的字段不做任何改动', () => {
    expect(updateTaskLine(raw, {})).toBe(raw);
    expect(updateTaskLine(raw, { quadrant: undefined })).toBe(raw);
  });

  it('保持行尾注释与未知标签原样', () => {
    const line = '- [ ] 甲 #Q1 #未知标签 <!-- 注释 --> ⏱ 15m';
    const next = updateTaskLine(line, { status: 'done', quadrant: 'Q2' });
    expect(next).toBe('- [x] 甲 #Q2 #未知标签 <!-- 注释 --> ⏱ 15m');
  });

  it('缩进子任务改字段后缩进不变', () => {
    const line = '    - [ ] 子任务 #Q1';
    expect(updateTaskLine(line, { quadrant: 'Q2' })).toBe('    - [ ] 子任务 #Q2');
  });
});

describe('taskLine: 无单位估时 ⏱ 30', () => {
  const LINE =
    '- [ ] OW-063-q-old 📅 2026-12-10 ⏳ 2026-12-05 ⏱ 30 #Q1 #项目/ow063';

  it('把无单位 ⏱ 30 识别为 30 分钟，不并入标题', () => {
    const parsed = parseTaskLine(LINE);
    expect(parsed.title).toBe('OW-063-q-old');
    expect(parsed.fields.estimatedMinutes).toBe(30);
    expect(parsed.title).not.toContain('⏱');
    expect(parsed.title).not.toContain('30');
  });

  it('识别带变体选择符的 ⏱️ 30', () => {
    const parsed = parseTaskLine('- [ ] OW-063-q-old ⏱️ 30 #Q1');
    expect(parsed.title).toBe('OW-063-q-old');
    expect(parsed.fields.estimatedMinutes).toBe(30);
  });

  it('只改标题时保留无单位估时，其它 token 逐字节不变', () => {
    const next = updateTaskLine(LINE, { title: 'OW-063-q-new' });
    expect(next).toBe(LINE.replace('OW-063-q-old', 'OW-063-q-new'));
    const parsed = parseTaskLine(next);
    expect(parsed.fields.estimatedMinutes).toBe(30);
    expect(parsed.fields.dueDate).toBe('2026-12-10');
    expect(parsed.fields.scheduledDate).toBe('2026-12-05');
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.projectId).toBe('ow063');
  });

  it('只改标题时不动 ⏱ 30m', () => {
    const raw = '- [ ] OW-063-q-old 📅 2026-12-10 ⏳ 2026-12-05 ⏱ 30m #Q1 #项目/ow063';
    const next = updateTaskLine(raw, { title: 'OW-063-q-new' });
    expect(next).toBe(raw.replace('OW-063-q-old', 'OW-063-q-new'));
    expect(parseTaskLine(next).fields.estimatedMinutes).toBe(30);
  });

  it('改无单位估时的分钟数时按分钟写回，不拼出错误数字', () => {
    expect(updateTaskLine('- [ ] 甲 ⏱ 30', { estimatedMinutes: 45 })).toBe('- [ ] 甲 ⏱ 45m');
  });

  it('无单位数字后紧跟单词字符不误识别为估时', () => {
    const parsed = parseTaskLine('- [ ] 标题 ⏱ 30foo');
    expect(parsed.fields.estimatedMinutes).toBeUndefined();
    expect(parsed.title).toContain('⏱ 30foo');
  });
});

describe('taskLine: 新建', () => {
  it('formatTaskLine 生成的行走一遍解析能读回字段', () => {
    const line = formatTaskLine({
      title: '新建任务',
      quadrant: 'Q1',
      projectId: 'alpha',
      dueDate: '2026-11-20',
      scheduledDate: '2026-11-18',
      estimatedMinutes: 45,
      recurrence: 'every week on Mon',
      tags: ['计划'],
      blockId: 'new-1',
    });
    expect(line).toBe(
      '- [ ] 新建任务 ⏱ 45m #Q1 #项目/alpha 📅 2026-11-20 ⏳ 2026-11-18 #计划 🔁 every week on Mon ^new-1',
    );
    const parsed = parseTaskLine(line);
    expect(parsed.fields.title).toBe('新建任务');
    expect(parsed.fields.estimatedMinutes).toBe(45);
    expect(parsed.fields.tags).toEqual(['计划']);
    expect(findToken(parsed, 'recurrence')?.value).toBe('every week on Mon');
  });

  it('空标题的新建行不会被当成任务', () => {
    const line = formatTaskLine({ title: '   ' });
    expect(isTaskLine(line)).toBe(true);
    expect(parseTaskLine(line).title).toBe('');
  });
});

describe('taskLine: 任务结果 #结果/…（F-41，PRD §5.3）', () => {
  it('解析 #结果/顺利 到 result，且不混进普通 tags', () => {
    const parsed = parseTaskLine('- [ ] 甲 #Q1 #结果/顺利 #本周');
    expect(parsed.fields.result).toBe('smooth');
    expect(parsed.fields.tags).toEqual(['本周']);
    expect(parsed.title).toBe('甲');
  });

  it('四档结果都能写回并读回，写回只改标签不动其它 token', () => {
    const raw = '- [ ] 甲 #Q1 #项目/alpha ⏱ 30m 📅 2026-03-04';
    const smooth = updateTaskLine(raw, { result: 'smooth' });
    expect(smooth).toBe(`${raw} #结果/顺利`);
    expect(updateTaskLine(smooth, { result: 'partial' })).toBe(
      '- [ ] 甲 #Q1 #项目/alpha ⏱ 30m 📅 2026-03-04 #结果/部分',
    );
    expect(updateTaskLine(smooth, { result: null })).toBe(raw);
    expect(parseTaskLine(updateTaskLine(smooth, { result: null })).fields.result).toBeUndefined();
  });

  it('同一结果重复写回保持幂等，不重复插入标签', () => {
    const raw = '- [ ] 甲 #结果/待定';
    expect(updateTaskLine(raw, { result: 'undecided' })).toBe(raw);
  });

  it('formatTaskLine 能写出结果标签，并在读回时还原', () => {
    const line = formatTaskLine({ title: '乙', quadrant: 'Q2', result: 'done' });
    expect(line).toBe('- [ ] 乙 #Q2 #结果/完成');
    expect(parseTaskLine(line).fields.result).toBe('done');
  });

  it('无结果的普通行补丁为 undefined 时一个字节都不改', () => {
    const raw = '- [ ] 甲 #Q1 ⏱ 30m';
    expect(updateTaskLine(raw, { result: undefined })).toBe(raw);
  });
});

describe('taskLine: 行尾注释与最小写回（B6-B 回归）', () => {
  const RAW =
    '- [ ] 令牌写回任务  #Q1  ⏱ 30m  📅 2026-03-10  #项目/验收  <!-- 行尾注释 -->  ';

  it('逐字段改写只动对应 token，双空格与行尾注释逐字节保留', () => {
    expect(updateTaskLine(RAW, { dueDate: '2026-03-11' })).toBe(
      RAW.replace('📅 2026-03-10', '📅 2026-03-11'),
    );
    expect(updateTaskLine(RAW, { estimatedMinutes: 45 })).toBe(RAW.replace('⏱ 30m', '⏱ 45m'));
    expect(updateTaskLine(RAW, { projectId: '新项目' })).toBe(
      RAW.replace('#项目/验收', '#项目/新项目'),
    );
    expect(updateTaskLine(RAW, { quadrant: 'Q3' })).toBe(RAW.replace('#Q1', '#Q3'));
    // 四个字段一起写也只改这四个 token
    expect(
      updateTaskLine(RAW, {
        dueDate: '2026-03-11',
        estimatedMinutes: 45,
        projectId: '新项目',
        quadrant: 'Q3',
      }),
    ).toBe(
      '- [ ] 令牌写回任务  #Q3  ⏱ 45m  📅 2026-03-11  #项目/新项目  <!-- 行尾注释 -->  ',
    );
  });

  it('清空 token 后其余 token 与行尾注释保持不变', () => {
    const noDue = updateTaskLine(RAW, { dueDate: null });
    expect(noDue).not.toContain('📅');
    expect(noDue).toContain('<!-- 行尾注释 -->  ');
    expect(noDue).toContain('#项目/验收');
    const noEst = updateTaskLine(RAW, { estimatedMinutes: null });
    expect(noEst).not.toContain('⏱');
    expect(noEst).toContain('#Q1');
  });

  it('行尾注释后没有 token 时，新 token 插在注释之前而不是注释之后', () => {
    expect(updateTaskLine('- [ ] 甲 #Q1  <!-- 注释 -->  ', { dueDate: '2026-03-11' })).toBe(
      '- [ ] 甲 #Q1 📅 2026-03-11  <!-- 注释 -->  ',
    );
    expect(updateTaskLine('- [ ] 甲 <!-- 注释 -->', { quadrant: 'Q2' })).toBe(
      '- [ ] 甲 #Q2 <!-- 注释 -->',
    );
    // 注释不在行尾时仍然是普通文本，不改变既有插入语义
    expect(updateTaskLine('- [ ] 甲 <!-- 注释 --> 尾巴', { quadrant: 'Q2' })).toBe(
      '- [ ] 甲 <!-- 注释 --> 尾巴 #Q2',
    );
  });

  it('插入新 token 后解析仍然稳定，重复写回幂等', () => {
    const once = updateTaskLine('- [ ] 甲 #Q1 <!-- 注释 -->', { dueDate: '2026-03-11' });
    expect(parseTaskLine(once).fields.dueDate).toBe('2026-03-11');
    expect(parseTaskLine(once).fields.quadrant).toBe('Q1');
    expect(updateTaskLine(once, { dueDate: '2026-03-11' })).toBe(once);
  });
});

describe('taskLine: 任务描述 📝「…」与关联笔记 📄 [[…]]', () => {
  const DESC_RAW =
    '- [ ] 写周报 #Q1 #项目/alpha ⏱ 30m 📅 2026-03-10 📝「第一行\\n第二行 \\」 #Q1 📅 2026-12-04 ⏱ 30m [[其它笔记]] - [ ]」 📄 [[文件夹/笔记]] ^blk-1';

  it('解析描述与关联笔记，并从标题中剥离；描述正文不再解析成字段或任务', () => {
    const parsed = parseTaskLine(DESC_RAW);
    expect(parsed.fields.description).toBe('第一行\n第二行 」 #Q1 📅 2026-12-04 ⏱ 30m [[其它笔记]] - [ ]');
    expect(parsed.fields.linkedNote).toBe('文件夹/笔记');
    expect(parsed.fields.title).toBe('写周报');
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.projectId).toBe('alpha');
    expect(parsed.fields.estimatedMinutes).toBe(30);
    expect(parsed.fields.dueDate).toBe('2026-03-10');
    expect(parsed.fields.completedAt).toBeUndefined();
    expect(parsed.fields.blockId).toBe('blk-1');
    expect(findToken(parsed, 'description')?.value).toContain('第一行\n第二行');
    expect(findToken(parsed, 'linkedNote')?.value).toBe('文件夹/笔记');
    expect(serializeTaskLine(parsed)).toBe(DESC_RAW);
  });

  it('描述多行写入同一物理行：换行、反斜杠、右书名号按约定转义并可还原', () => {
    const description = '第一行\n第二行 \\ 结尾」';
    const raw = updateTaskLine('- [ ] 甲', { description });
    expect(raw).toContain('📝「第一行\\n第二行 \\\\ 结尾\\」」');
    expect(raw).not.toContain('\n');
    expect(parseTaskLine(raw).fields.description).toBe(description);
    expect(updateTaskLine(raw, { description })).toBe(raw);
  });

  it('描述只改内容时保留原有 token 位置与其他字段', () => {
    const raw = '- [ ] 甲 #Q1 ⏱ 30m 📝「旧」 📄 [[笔记]]';
    const next = updateTaskLine(raw, { description: '新' });
    expect(next).toBe('- [ ] 甲 #Q1 ⏱ 30m 📝「新」 📄 [[笔记]]');
    expect(updateTaskLine(next, { dueDate: '2026-03-11' })).toBe(
      '- [ ] 甲 #Q1 ⏱ 30m 📝「新」 📄 [[笔记]] 📅 2026-03-11',
    );
  });

  it('清空描述 / 关联笔记会删除 token，不留空括号或只剩 emoji', () => {
    const raw = '- [ ] 甲 📝「说明」 📄 [[笔记]] #Q1';
    const noDesc = updateTaskLine(raw, { description: null });
    expect(noDesc).toBe('- [ ] 甲 📄 [[笔记]] #Q1');
    expect(noDesc).not.toContain('📝');
    const noNote = updateTaskLine(raw, { linkedNote: null });
    expect(noNote).toBe('- [ ] 甲 📝「说明」 #Q1');
    expect(noNote).not.toContain('📄');
    // 仅空白描述按空值处理
    expect(updateTaskLine(raw, { description: '   \n\t ' })).toBe('- [ ] 甲 📄 [[笔记]] #Q1');
  });

  it('未成对 📝「 与普通 📝 留在标题里，不被认成描述', () => {
    expect(parseTaskLine('- [ ] 标题 📝 普通符号').fields.description).toBeUndefined();
    expect(parseTaskLine('- [ ] 标题 📝 普通符号').fields.title).toBe('标题 📝 普通符号');
    expect(parseTaskLine('- [ ] 标题 📝「没有闭合').fields.description).toBeUndefined();
    expect(parseTaskLine('- [ ] 标题 📝「没有闭合').fields.title).toBe('标题 📝「没有闭合');
  });

  it('标题里已有的 [[wikilink]] 继续属于标题，不会被升级为关联笔记', () => {
    const raw = '- [ ] 看 [[旧链接]] 和 [[另一个]] #Q1';
    const parsed = parseTaskLine(raw);
    expect(parsed.fields.linkedNote).toBeUndefined();
    expect(parsed.title).toBe('看 [[旧链接]] 和 [[另一个]]');
    // 只改描述或只改关联时标题里的 wikilink 不被删掉
    const withDesc = updateTaskLine(raw, { description: '补充' });
    expect(withDesc).toContain('[[旧链接]]');
    expect(withDesc).toContain('[[另一个]]');
    expect(parseTaskLine(withDesc).title).toBe('看 [[旧链接]] 和 [[另一个]]');
    const withNote = updateTaskLine(raw, { linkedNote: '文件/笔记' });
    expect(withNote).toContain('[[旧链接]]');
    expect(parseTaskLine(withNote).fields.linkedNote).toBe('文件/笔记');
    expect(parseTaskLine(withNote).title).toBe('看 [[旧链接]] 和 [[另一个]]');
  });

  it('改标题不丢描述与关联，并保持 ⏱ 30 / ⏱ 30m 回归', () => {
    for (const estimate of ['⏱ 30', '⏱ 30m']) {
      const raw = `- [ ] 旧标题 #Q1 ${estimate} 📝「保留描述」 📄 [[文件夹/笔记]]`;
      const next = updateTaskLine(raw, { title: '新标题' });
      expect(next).toBe(`- [ ] 新标题 #Q1 ${estimate} 📝「保留描述」 📄 [[文件夹/笔记]]`);
      expect(parseTaskLine(next).fields.description).toBe('保留描述');
      expect(parseTaskLine(next).fields.linkedNote).toBe('文件夹/笔记');
      expect(parseTaskLine(next).fields.title).toBe('新标题');
    }
  });

  it('完成 / 取消完成 / 改象限都不丢描述与关联', () => {
    const raw = '- [ ] 甲 #Q1 ⏱ 30m 📝「说明」 📄 [[笔记]]';
    const done = updateTaskLine(raw, { status: 'done', completedAt: '2026-03-04' });
    expect(done).toContain('📝「说明」');
    expect(done).toContain('📄 [[笔记]]');
    const open = updateTaskLine(done, { status: 'open', completedAt: null });
    expect(open).toBe(raw);
    const moved = updateTaskLine(raw, { quadrant: 'Q3' });
    expect(moved).toBe('- [ ] 甲 #Q3 ⏱ 30m 📝「说明」 📄 [[笔记]]');
  });

  it('未包含在 patch 里的描述与关联不被改写或重排', () => {
    const raw = '- [ ] 甲  #Q1  📝「原样  保留」  📄 [[a/b]]  <!-- 注释 -->  ';
    expect(updateTaskLine(raw, { dueDate: '2026-03-11' })).toBe(
      '- [ ] 甲  #Q1  📝「原样  保留」  📄 [[a/b]] 📅 2026-03-11  <!-- 注释 -->  ',
    );
    // 与既有契约一致：直接传标题补丁会把标题片段（含行尾注释）整体替换；
    // 描述与关联笔记不是标题片段，必须原样保留。
    expect(updateTaskLine(raw, { title: '乙' })).toBe(
      '- [ ] 乙  #Q1  📝「原样  保留」  📄 [[a/b]]  ',
    );
  });

  it('formatTaskLine 能写出描述与关联笔记，并在读回时还原', () => {
    const line = formatTaskLine({
      title: '新建',
      description: '第一行\n第二行',
      linkedNote: '[[文件夹/笔记]]',
      quadrant: 'Q1',
    });
    expect(line).toBe('- [ ] 新建 #Q1 📝「第一行\\n第二行」 📄 [[文件夹/笔记]]');
    const parsed = parseTaskLine(line);
    expect(parsed.fields.description).toBe('第一行\n第二行');
    expect(parsed.fields.linkedNote).toBe('文件夹/笔记');
    expect(parsed.fields.title).toBe('新建');
  });
});


describe('taskLine: 任务颜色与任务 icon（0.7 修正）', () => {
  it('解析 🎨 四色与 🧩 icon，且不留在标题里', () => {
    const parsed = parseTaskLine(
      '- [ ] 写周报 #Q1 📅 2026-12-10 🎨 red 🧩 flag 📝「说明」 ⏱ 30m',
    );
    expect(parsed.title).toBe('写周报');
    expect(parsed.fields.taskColor).toBe('red');
    expect(parsed.fields.taskIcon).toBe('flag');
    expect(parsed.fields.quadrant).toBe('Q1');
    expect(parsed.fields.dueDate).toBe('2026-12-10');
    expect(parsed.fields.description).toBe('说明');
    expect(parsed.fields.estimatedMinutes).toBe(30);
    for (const color of ['blue', 'red', 'orange', 'gray'] as const) {
      expect(parseTaskLine(`- [ ] 任务 🎨 ${color}`).fields.taskColor).toBe(color);
      expect(parseTaskLine(`- [ ] 任务 🎨 ${color}`).title).toBe('任务');
    }
  });

  it('旧任务没有标记时逐字节保持原样，未知 emoji 文本不被误吞', () => {
    const old = '- [ ] 旧任务 #Q1 #项目/alpha 📅 2026-12-10 ⏳ 2026-12-09 ✅ 2026-12-11 ⏱ 30m 📝「描述」';
    expect(updateTaskLine(old, {})).toBe(old);
    const weird = '- [ ] 标题里的 🎨 purple 和 🧩 rocket 原样保留';
    const parsed = parseTaskLine(weird);
    expect(parsed.title).toBe('标题里的 🎨 purple 和 🧩 rocket 原样保留');
    expect(parsed.fields.taskColor).toBeUndefined();
    expect(parsed.fields.taskIcon).toBeUndefined();
  });

  it('写入 / 改写 / 清除只动对应 token，保留其它字节', () => {
    const base = '- [ ] 任务 #Q1 ⏳ 2026-12-10 📝「描述」 ⏱ 30m ^blk';
    const withColor = updateTaskLine(base, { taskColor: 'blue' });
    expect(withColor).toBe('- [ ] 任务 #Q1 ⏳ 2026-12-10 📝「描述」 ⏱ 30m 🎨 blue ^blk');
    expect(parseTaskLine(withColor).fields.taskColor).toBe('blue');
    expect(parseTaskLine(withColor).title).toBe('任务');

    const changed = updateTaskLine(withColor, { taskColor: 'orange' });
    expect(changed).toBe(withColor.replace('🎨 blue', '🎨 orange'));
    const cleared = updateTaskLine(changed, { taskColor: null });
    expect(cleared).toBe(base);

    const withIcon = updateTaskLine(base, { taskIcon: 'star' });
    expect(withIcon).toBe('- [ ] 任务 #Q1 ⏳ 2026-12-10 📝「描述」 ⏱ 30m 🧩 star ^blk');
    expect(updateTaskLine(withIcon, { taskIcon: null })).toBe(base);
  });

  it('formatTaskLine 写入颜色与 icon，解析可读回；其它字段顺序不变', () => {
    const line = formatTaskLine({
      title: '新建任务',
      taskColor: 'gray',
      taskIcon: 'check',
      quadrant: 'Q2',
      dueDate: '2026-12-20',
    });
    const parsed = parseTaskLine(line);
    expect(parsed.title).toBe('新建任务');
    expect(parsed.fields.taskColor).toBe('gray');
    expect(parsed.fields.taskIcon).toBe('check');
    expect(parsed.fields.quadrant).toBe('Q2');
    expect(parsed.fields.dueDate).toBe('2026-12-20');
  });

  it('解析四套皮肤色与自定义色，旧四色仍兼容且不破坏其它 token / 不自动改写', () => {
    for (const color of ['official', 'huaqing', 'qingshan', 'daizi'] as const) {
      const line = `- [ ] 任务 🎨 ${color}`;
      expect(parseTaskLine(line).fields.taskColor).toBe(color);
      expect(parseTaskLine(line).title).toBe('任务');
      expect(formatTaskLine({ title: '任务', taskColor: color })).toBe(line);
    }

    const customRaw =
      '- [ ] 自定义 #Q1 🎨 #AbCdEf 📅 2026-12-20 ⏳ 2026-12-19 ✅ 2026-12-18 ⏱ 30m 📝「说明」 #项目/alpha ^blk';
    const customParsed = parseTaskLine(customRaw);
    expect(customParsed.title).toBe('自定义');
    expect(customParsed.fields.taskColor).toBe('#abcdef');
    expect(customParsed.fields.quadrant).toBe('Q1');
    expect(customParsed.fields.dueDate).toBe('2026-12-20');
    expect(customParsed.fields.scheduledDate).toBe('2026-12-19');
    expect(customParsed.fields.completedAt).toBe('2026-12-18');
    expect(customParsed.fields.estimatedMinutes).toBe(30);
    expect(customParsed.fields.description).toBe('说明');
    expect(customParsed.fields.projectId).toBe('alpha');
    expect(customParsed.fields.blockId).toBe('blk');
    expect(customParsed.fields.tags).toEqual([]);
    // 未修改时逐字节保持原样（不自动改写已有笔记）
    expect(updateTaskLine(customRaw, {})).toBe(customRaw);

    // 旧四色重新选择后改写为新格式；清除旧四色也只动对应 token
    const legacy = '- [ ] 旧任务 #Q2 📅 2026-12-21 🎨 red ⏱ 10m';
    expect(updateTaskLine(legacy, { taskColor: 'huaqing' })).toBe(
      legacy.replace('🎨 red', '🎨 huaqing'),
    );
    expect(updateTaskLine(legacy, { taskColor: null })).toBe(
      '- [ ] 旧任务 #Q2 📅 2026-12-21 ⏱ 10m',
    );
    expect(updateTaskLine(customRaw, { taskColor: 'daizi' })).toBe(
      customRaw.replace('🎨 #AbCdEf', '🎨 daizi'),
    );
    expect(formatTaskLine({ title: '任务', taskColor: '#AABBCC' })).toBe(
      '- [ ] 任务 🎨 #aabbcc',
    );
  });
});
