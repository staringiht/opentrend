/**
 * 预览用内存 vault（只用于 dev 预览，不进入插件包）。
 *
 * 第 1 阶段的 PreviewVault 是「空 vault」，预览只能看到空态。第 2 阶段起首页要
 * 展示真实渲染，所以这里放一套中性假数据：几个项目、十几条分布在 Q1–Q4 的任务、
 * 几张便签、目标与循环规则。全部用通用例子，不含任何真实个人信息。
 *
 * 只实现 ObsidianVaultPort 真正用到的接口；metadataCache 从文件内容即时推导，
 * 因此预览里的勾选、拖拽、新建便签都能走真实的存储层写回。
 */
import type { CachedMetadata } from 'obsidian';
import {
  addDays,
  addMonths,
  daysInMonth,
  formatDate,
  todayLocal,
  weekdayOf,
} from '../src/storage/date';
import { scanTaskLineNumbers } from '../src/storage/scan';
import { isTaskLine } from '../src/storage/taskLine';
import { extractFrontMatter, normalizePath } from '../src/storage/vaultPort';

export interface PreviewFile {
  path: string;
  content: string;
}

/** 一个假文件的形状，足够 ObsidianVaultPort 使用。 */
export interface PreviewTFile {
  path: string;
  name: string;
  basename: string;
  extension: string;
  stat: { mtime: number; ctime: number; size: number };
}

export interface PreviewTFolder {
  path: string;
  name: string;
}

type Listener = (...args: unknown[]) => unknown;

function frontMatter(lines: Record<string, string | number | boolean | undefined>): string {
  const out = ['---'];
  for (const [key, value] of Object.entries(lines)) {
    if (value === undefined) continue;
    if (typeof value === 'string' && value === '') out.push(`${key}: ""`);
    else out.push(`${key}: ${String(value)}`);
  }
  out.push('---');
  return out.join('\n');
}

function noteContent(
  date: string,
  start: string,
  duration: number,
  color: string,
  body: string,
): string {
  return `${frontMatter({
    tend: 'note',
    date,
    start: start || undefined,
    duration,
    color,
    created: `${date}T09:00:00.000Z`,
    updated: `${date}T09:00:00.000Z`,
  })}\n${body}\n`;
}

function projectContent(
  name: string,
  tag: string,
  color: string,
  goal: string,
  status = 'active',
  start?: string,
  end?: string,
  tasks: string[] = [],
  created = '2025-11-03T02:00:00.000Z',
): string {
  const body = [goal, ...tasks].filter(Boolean).join('\n');
  return `${frontMatter({
    tend: 'project',
    name,
    tag,
    color,
    status,
    goal,
    start,
    end,
    created,
    updated: '2025-11-03T02:00:00.000Z',
  })}\n${body}\n`;
}

function goalContent(
  title: string,
  level: string,
  progress: number,
  status: string,
  due: string,
  project: string,
  extra: { parent?: string; order?: number } = {},
): string {
  return `${frontMatter({
    tend: 'goal',
    title,
    level,
    progress,
    status,
    due,
    project,
    parent: extra.parent,
    order: extra.order,
    created: '2026-01-06T02:00:00.000Z',
    updated: '2026-01-06T02:00:00.000Z',
  })}\n${title}\n`;
}

/** 目标文件路径（parent 用路径引用，与 Repository 的 goal.id 一致）。 */
const goalPath = (title: string): string => `Tend/目标/${title}.md`;

function ruleContent(
  title: string,
  rule: string,
  status: string,
  project: string,
  nextDue: string,
  estimate: number,
  extra: { start?: string; generatedCount?: number; note?: string } = {},
): string {
  const note = extra.note ?? title;
  return `${frontMatter({
    tend: 'recurrence',
    title,
    rule,
    status,
    project,
    nextDue,
    start: extra.start ?? nextDue,
    estimate,
    generatedCount: extra.generatedCount,
    created: '2026-01-06T02:00:00.000Z',
    updated: '2026-01-06T02:00:00.000Z',
  })}\n${note}\n`;
}

/**
 * 生成预览假数据。相对「今天」构造，保证首页有今日便签、本月有完成数。
 */
/** 晨间工作台的五层目标树：中性假数据，只用于预览。 */
function buildMorningGoals(today: string, year: number): PreviewFile[] {
  const project = 'Tend/项目/晨间工作台.md';
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const goals: Array<[string, string, number, string, string, string, { parent?: string; order?: number }?]> = [
    ['连续两周按计划开始一天', 'milestone', 60, 'open', addDays(today, 12), project, { order: 0 }],
    ['全年稳定守住晨间时段', 'year', 62, 'open', `${year}-12-20`, project, { order: 0 }],
    ['Q1 把起床与启动流程固定下来', 'quarter', 75, 'open', `${year}-03-31`, project, {
      parent: goalPath('全年稳定守住晨间时段'),
      order: 0,
    }],
    ['Q2 让晨间流程不依赖意志力', 'quarter', 40, 'open', `${year}-06-30`, project, {
      parent: goalPath('全年稳定守住晨间时段'),
      order: 1,
    }],
    ['本月：稳定 7 点前开始', 'month', 65, 'open', addDays(today, 9), project, {
      parent: goalPath('Q1 把起床与启动流程固定下来'),
      order: 0,
    }],
    ['本月：把灯光与桌面调整到位', 'month', 30, 'open', addDays(today, 20), project, {
      parent: goalPath('Q1 把起床与启动流程固定下来'),
      order: 1,
    }],
    ['本周：连续五天按时开始', 'week', 70, 'open', addDays(monday, 6), project, {
      parent: goalPath('本月：稳定 7 点前开始'),
      order: 0,
    }],
    ['本周：记录每天的实际起床时间', 'week', 100, 'done', addDays(monday, 4), project, {
      parent: goalPath('本周：连续五天按时开始'),
      order: 0,
    }],
    ['本周：挑一个早晨做复盘', 'week', 20, 'open', addDays(monday, 5), project, {
      parent: goalPath('本周：连续五天按时开始'),
      order: 1,
    }],
    ['把晨间清单缩到三件事', 'week', 50, 'open', addDays(today, 2), project, { order: 2 }],
  ];
  return goals.map(([title, level, progress, status, due, proj, extra]) => ({
    path: goalPath(title),
    content: goalContent(title, level, progress, status, due, proj, extra),
  }));
}

export interface PreviewBuildOptions {
  /**
   * 去掉所有与「今天」相关的任务，用来演示日待办空态（F-43）。
   * 只影响预览假数据，不影响任何真实存储逻辑。
   */
  emptyDay?: boolean;
}

/**
 * 人生热力图用的完成记录：近三年的若干周，每周 0–5 项不等。
 *
 * 只按「距离今天第 N 天」生成，因此不依赖构造时的年份，
 * 也不会把任何真实生日写进假数据。
 */
function buildLifeCompletions(today: string): string[] {
  const lines: string[] = [];
  const offsets: Array<[number, number, number]> = [
    // [距今天数, 条数, 象限种子]
    [2, 3, 1],
    [9, 2, 2],
    [16, 5, 0],
    [23, 1, 3],
    [37, 4, 2],
    [52, 2, 1],
    [66, 3, 3],
    [80, 1, 0],
    [97, 5, 2],
    [120, 2, 1],
    [150, 4, 3],
    [185, 1, 2],
    [220, 3, 0],
    [260, 2, 1],
    [300, 5, 3],
    [345, 1, 2],
    [400, 3, 1],
    [470, 2, 0],
    [540, 4, 3],
    [610, 1, 2],
    [680, 2, 1],
  ];
  for (const [offset, count, seed] of offsets) {
    const date = addDays(today, -offset);
    for (let i = 0; i < count; i++) {
      const quadrant = ((seed + i) % 4) + 1;
      lines.push(`- [x] 归档记录 ${offset}-${i + 1} #Q${quadrant} ✅ ${date} ⏱ 20m`);
    }
  }
  return lines;
}

/** 更早年份的完成记录（同一年里分散在多个周），让热力图有多行可看。 */
function buildArchivedCompletions(today: string): string[] {
  const lines: string[] = [];
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  const year = parts ? Number(parts[1]) : new Date().getFullYear();
  const patterns: Array<[number, number, number]> = [
    // [距今年数, 周序号, 条数]
    [2, 3, 2],
    [2, 14, 1],
    [2, 27, 4],
    [2, 41, 2],
    [3, 6, 3],
    [3, 19, 1],
    [3, 33, 5],
    [3, 47, 2],
  ];
  for (const [back, week, count] of patterns) {
    const base = `${year - back}-01-04`;
    const monday = addDays(base, -(((weekdayOf(base) + 6) % 7)) + (week - 1) * 7);
    for (let i = 0; i < count; i++) {
      const date = addDays(monday, i % 7);
      lines.push(`- [x] 旧记录 ${back}-${week}-${i + 1} #Q${(i % 4) + 1} ✅ ${date} ⏱ 15m`);
    }
  }
  return lines;
}

export function buildPreviewFiles(
  now: Date = new Date(),
  options: PreviewBuildOptions = {},
): PreviewFile[] {
  const today = todayLocal(now);
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const thisMonth = (day: number): string => formatDate(year, month, Math.min(day, 28));
  const lastMonth = addMonths(today, -1);
  const lastMonthDay = (day: number): string =>
    `${lastMonth.slice(0, 7)}-${String(Math.min(day, 28)).padStart(2, '0')}`;
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  // 日待办（3A）：三条逾期未完成（📅 早于今天）用于「承接自 MM-DD」标注，
  // 一条用 ⏳ 计划今天（优先于 📅），一条今天完成（完成度环分子）。
  const overdueA = addDays(today, -3);
  const overdueB = addDays(today, -9);
  // 周待办（3B）：本周一 … 本周日。多列都有任务、必含今天，
  // 另外保留没有 📅/⏳ 的任务，用来验证它不出现在任何列。
  const weekMonday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const dayOfWeek = (index: number): string => addDays(weekMonday, index);

  const dayTasks = options.emptyDay
    ? []
    : [
        // 日待办「今天」：不同象限 / 估时 / 项目；含计划日优先与当日完成
        `- [ ] 核对今日排期 #Q1 #项目/晨间工作台 📅 ${today} ⏱ 25m`,
        `- [x] 记录晨间打卡 #Q2 #项目/晨间工作台 ✅ ${today} 📅 ${today} ⏱ 10m`,
        `- [ ] 整理收件箱 #Q3 📅 ${today} ⏱ 20m`,
        `- [ ] 读两页手册 #Q4 📅 ${today} ⏱ 15m`,
        `- [ ] 用计划日锚定的任务 #Q2 ⏳ ${today} 📅 ${addDays(today, 5)} ⏱ 30m`,
        // 日待办「承接」：未完成且截止日已过
        `- [ ] 补齐上周的验收记录 #Q1 #项目/资料归档 📅 ${overdueA} ⏱ 45m`,
        `- [ ] 回复未读消息 #Q3 📅 ${overdueB}`,
        `- [ ] 整理旧截图 #Q4 📅 ${overdueB} ⏱ 20m`,
      ];

  const tasks = [
    // Q1 · 重要且紧急
    `- [ ] 整理本周会议纪要 #Q1 #项目/晨间工作台 📅 ${today}`,
    `- [ ] 回复合作方邮件 #Q1 📅 ${today} ⏱ 15m`,
    `- [x] 提交月度数据报表 #Q1 ✅ ${thisMonth(3)}`,
    `- [ ] 修复导出功能的边界问题 #Q1 #项目/晨间工作台 📅 ${today} ⏱ 90m`,
    // Q2 · 重要不紧急
    `- [ ] 重写项目说明页 #Q2 #项目/晨间工作台 ⏱ 120m 📅 ${addDays(today, 6)}`,
    `- [ ] 读完《深度工作》第三章 #Q2 📅 ${addDays(today, 9)}`,
    `- [ ] 梳理下季度目标 #Q2 ⏱ 45m`,
    `- [x] 完成季度复盘初稿 #Q2 ✅ ${thisMonth(8)}`,
    // Q3 · 不重要但紧急
    `- [ ] 预约设备检修 #Q3 📅 ${tomorrow} ⏱ 10m`,
    `- [ ] 回复群里关于排班的消息 #Q3`,
    `- [ ] 核对资料归档清单 #Q3 #项目/资料归档 ⏱ 20m`,
    `- [x] 寄出退货包裹 #Q3 ✅ ${yesterday}`,
    // Q4 · 都不紧急
    `- [ ] 整理书架和旧资料 #Q4 📅 ${addDays(today, 20)}`,
    `- [ ] 看看新的笔记模板 #Q4`,
    `- [ ] 写年度回顾提纲 #Q4 #项目/年度回顾 ⏱ 60m`,
    `- [x] 更新个人简介 #Q4 ✅ ${lastMonthDay(21)}`,
    ...dayTasks,
    // 本年更早的完成项，让「本年」分母更真实
    `- [x] 完成春季计划 #Q2 ✅ ${formatDate(year, 2, 18)}`,
    `- [x] 清理旧备份 #Q4 ✅ ${formatDate(year, 3, 9)}`,
    `- [x] 整理年度照片 #Q4 ✅ ${formatDate(year, 1, 22)}`,
    `- [ ] 准备年终总结素材 #Q2 #项目/年度回顾 📅 ${addDays(today, 30)}`,
  ];

  const weekTasks = [
    // 周一至周日：⏳ 计划日决定落列；今天列由真实日期高亮，不写死索引。
    `- [ ] 排下周的三件要事 #Q2 #项目/晨间工作台 ⏳ ${dayOfWeek(0)} ⏱ 30m`,
    `- [ ] 整理会议记录 #Q3 ⏳ ${dayOfWeek(0)} ⏱ 20m`,
    `- [ ] 走一遍发布检查单 #Q1 #项目/晨间工作台 ⏳ ${dayOfWeek(1)} ⏱ 45m`,
    `- [ ] 和同事对齐接口边界 #Q2 ⏳ ${dayOfWeek(2)} ⏱ 25m`,
    `- [ ] 写本周进度小结 #Q2 ⏳ ${dayOfWeek(3)} ⏱ 40m`,
    `- [x] 归档上周的截图 #Q4 ⏳ ${dayOfWeek(3)} ✅ ${dayOfWeek(3)}`,
    `- [ ] 只看截止日的任务 #Q3 📅 ${dayOfWeek(4)} ⏱ 15m`,
    `- [ ] 准备周末的读书笔记 #Q4 ⏳ ${dayOfWeek(5)}`,
    `- [ ] 收拾工作台 #Q4 ⏳ ${dayOfWeek(6)} ⏱ 10m`,
  ];

  // 月待办（3C）：本月多天都有任务、含今天与已完成/逾期；上个月留几条，
  // 用来验证翻页到别的月是真实数据；再往前的月份留空，便于演示空月。
  const monthDay = (day: number): string => formatDate(year, month, Math.min(day, 28));
  // 日历视图（3D）：带 #里程碑 的任务行（紫），日期用 📅；也留一条没有日期的，
  // 用来验证「无日期的任务不进日历」。
  const milestoneTasks = [
    `- [ ] 完成晨间流程的第一版 #里程碑 #Q2 #项目/晨间工作台 📅 ${addDays(today, 3)} ⏱ 60m`,
    `- [ ] 回收这一轮的设备预算 #里程碑 #Q1 📅 ${monthDay(19)} ⏱ 30m`,
    `- [x] 定下季度复盘的范围 #里程碑 #Q2 ✅ ${addDays(today, -6)} 📅 ${addDays(today, -6)} ⏱ 45m`,
    `- [ ] 没有日期的里程碑 #里程碑 #Q3 ⏱ 20m`,
  ];

  const monthTasks = [
    `- [ ] 月初排期 #Q2 #项目/晨间工作台 ⏳ ${monthDay(2)} ⏱ 30m`,
    `- [ ] 整理本月素材 #Q3 📅 ${monthDay(4)} ⏱ 20m`,
    `- [x] 归档上个月的记录 #Q4 ✅ ${monthDay(5)} 📅 ${monthDay(5)} ⏱ 15m`,
    `- [ ] 月中检查进度 #Q2 📅 ${monthDay(9)} ⏱ 45m`,
    `- [ ] 准备月度复盘 #Q1 #项目/年度回顾 📅 ${monthDay(12)} ⏱ 60m`,
    `- [ ] 核对预算与报销 #Q3 📅 ${monthDay(12)} ⏱ 25m`,
    `- [ ] 整理一份阅读清单 #Q4 📅 ${monthDay(17)} ⏱ 30m`,
    `- [x] 换掉旧的收纳盒 #Q4 ✅ ${monthDay(18)} 📅 ${monthDay(18)}`,
    `- [ ] 约一次设备检修 #Q1 📅 ${monthDay(22)} ⏱ 15m`,
    `- [ ] 写月度小结 #Q2 #项目/晨间工作台 ⏳ ${monthDay(26)} ⏱ 40m`,
    `- [ ] 预留一个空档 #Q4 📅 ${monthDay(26)}`,
    `- [ ] 上月的收尾 #Q3 📅 ${lastMonthDay(20)} ⏱ 20m`,
    `- [x] 上月的复盘 #Q2 ✅ ${lastMonthDay(9)} 📅 ${lastMonthDay(9)}`,
  ];

  // 年待办（3C）：今年其他月份各留一两条（含已完成与逾期），让「完成 N · 逾期 M」
  // 与进度条都有真实数据；明年 / 更早的年份仍然为空，便于演示空年。
  const before = (m: number, d: number): string =>
    formatDate(year, m, Math.min(d, daysInMonth(year, m)));
  const otherMonths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter((m) => m !== month);
  // 每月任务条数不同（不是一套模板复制十二份），这样月卡与进度条都能看出差异。
  const yearTasks = otherMonths.flatMap((m, index) => {
    const lines: string[] = [];
    const doneCount = (index % 3) + 1;
    const openCount = ((index + 1) % 3) + 1;
    for (let i = 0; i < doneCount; i++) {
      const day = before(m, 5 + i * 3);
      lines.push(`- [x] ${m} 月已完成 ${i + 1} #Q${((index + i) % 4) + 1} ✅ ${day} 📅 ${day} ⏱ 20m`);
    }
    for (let i = 0; i < openCount; i++) {
      const day = before(m, 13 + i * 4);
      lines.push(`- [ ] ${m} 月待办 ${i + 1} #Q${((index + i + 1) % 4) + 1} 📅 ${day} ⏱ 25m`);
    }
    if (index % 2 === 0) {
      lines.push(
        `- [ ] ${m} 月排期的一项 #Q${((index + 2) % 4) + 1} ⏳ ${before(m, 22)} ⏱ 30m`,
      );
    }
    // 过去月份留一条已过期的未完成项，用来演示「逾期」现算；未来月份不造逾期。
    if (m < month) {
      lines.push(`- [ ] ${m} 月遗留的一项 #Q3 📅 ${before(m, 24)} ⏱ 15m`);
    }
    return lines;
  });

  // 人生热力图（3E）：跨年、跨周的真实 ✅ 完成记录，让格子有 1–4 档深浅，
  // 同时留出大量空周（最浅档）与今年未来的周。日期全部相对今天现算，
  // 不用任何人的生日，也不写死具体年份。
  const lifeTasks = buildLifeCompletions(today);

  const files: PreviewFile[] = [
    {
      path: 'Tend/收件箱.md',
      content: `# 收件箱\n\n${tasks.join('\n')}\n\n${weekTasks.join('\n')}\n\n${monthTasks.join('\n')}\n\n${yearTasks.join('\n')}\n\n${milestoneTasks.join('\n')}\n\n${lifeTasks.join('\n')}\n`,
    },
    {
      // 跨年的完成记录放在独立笔记里，验证热力图扫的是全库而不是单文件。
      path: 'Tend/归档/往年完成.md',
      content: `# 往年完成\n\n${buildArchivedCompletions(today).join('\n')}\n`,
    },
    {
      // 进行中：带颜色 / 起止日期 / 目标，并挂几条不同象限与估时的任务
      path: 'Tend/项目/晨间工作台.md',
      content: projectContent(
        '晨间工作台',
        '晨间工作台',
        '#C2410C',
        '让每天开始工作的前 30 分钟不被打断',
        'active',
        addDays(today, -18),
        addDays(today, 42),
        [
          '## 任务',
          `- [x] 定下晨间启动清单 #Q2 #项目/晨间工作台 ✅ ${addDays(today, -12)} ⏱ 30m`,
          `- [x] 记录一周的起床时间 #Q2 #项目/晨间工作台 ✅ ${addDays(today, -9)} ⏱ 45m`,
          `- [ ] 调整桌面与灯光 #Q2 #项目/晨间工作台 📅 ${addDays(today, 4)} ⏱ 40m`,
          `- [ ] 试跑三日晨间流程 #Q1 #项目/晨间工作台 📅 ${today} ⏱ 60m`,
          `- [ ] 找同事确认安静的时段 #Q3 #项目/晨间工作台 📅 ${tomorrow} ⏱ 15m`,
          `- [ ] 挑一个周末做复盘 #Q4 #项目/晨间工作台 ⏱ 30m`,
        ],
        `${addDays(today, -45)}T01:30:00.000Z`,
      ),
    },
    {
      // 已关闭：没有进行中的任务
      path: 'Tend/项目/年度回顾.md',
      content: projectContent(
        '年度回顾',
        '年度回顾',
        '#65743A',
        '在年底前整理出一份能回看的年度记录',
        'closed',
        addDays(today, -120),
        addDays(today, -10),
        [
          '## 任务',
          `- [x] 收集四季度照片 #Q4 #项目/年度回顾 ✅ ${addDays(today, -80)} ⏱ 60m`,
          `- [x] 整理十二个月的素材索引 #Q2 #项目/年度回顾 ✅ ${addDays(today, -40)} ⏱ 120m`,
          `- [x] 写一页年度小结 #Q1 #项目/年度回顾 ✅ ${addDays(today, -15)} ⏱ 90m`,
        ],
        `${addDays(today, -150)}T03:10:00.000Z`,
      ),
    },
    {
      // 已归档：旧资料，没有任务
      path: 'Tend/项目/资料归档.md',
      content: projectContent(
        '资料归档',
        '资料归档',
        '#8A6A4A',
        '把散落的资料收进一个能检索的结构',
        'archived',
        `${year - 1}-09-01`,
        `${year - 1}-12-31`,
        [],
        `${year - 1}-08-20T06:20:00.000Z`,
      ),
    },
    // 晨间工作台：完整五层目标树（里程碑 / 年 / 季 / 月 / 周，含父子与不同状态）
    ...buildMorningGoals(today, year),
    {
      path: 'Tend/目标/年度回顾 · 里程碑.md',
      content: goalContent('整理出十二个月的素材索引', 'quarter', 35, 'open', addDays(today, 45), 'Tend/项目/年度回顾.md'),
    },
    // 循环规则：覆盖周 / 月 / 季 / 年，活跃与暂停都有；其中一条下次执行就是今天
    {
      path: 'Tend/循环/每周复盘.md',
      content: ruleContent(
        '每周复盘',
        'every week on Sunday',
        'active',
        '年度回顾',
        addDays(today, 3),
        30,
        { start: addDays(today, -25), generatedCount: 9, note: '回看本周的三件要事，只写结论与下一步。' },
      ),
    },
    {
      path: 'Tend/循环/月度整理.md',
      content: ruleContent(
        '月度整理',
        'every month on the last day',
        'paused',
        '资料归档',
        addDays(today, 15),
        60,
        { start: addDays(today, -60), generatedCount: 4, note: '暂停中，等这一轮资料归档收尾后恢复。' },
      ),
    },
    {
      path: 'Tend/循环/今日收尾.md',
      content: ruleContent(
        '今日收尾',
        'every day',
        'active',
        '晨间工作台',
        today,
        15,
        { start: addDays(today, -40), generatedCount: 32, note: '关掉多余的标签页，把明天第一件事写下来。' },
      ),
    },
    {
      path: 'Tend/循环/季度检查.md',
      content: ruleContent(
        '季度检查',
        'every quarter on the 5th',
        'active',
        '年度回顾',
        addDays(today, 30),
        45,
        { start: addDays(today, -95), generatedCount: 2, note: '对照季度目标，只保留三件真正推进的事。' },
      ),
    },
    {
      path: 'Tend/循环/年度归档.md',
      content: ruleContent(
        '年度归档',
        'every year on 12-20',
        'paused',
        '资料归档',
        addDays(today, 120),
        90,
        { start: `${year}-01-06`, note: '把一年的素材与结论收进同一处索引，恢复后再启用。' },
      ),
    },
    // 今日便签：覆盖几种颜色与不同时长
    {
      path: `Tend/便签/${today}-0900.md`,
      content: noteContent(today, '09:00', 60, 'sand', '把今天想做的三件事写下来\n先做最难的那一件。'),
    },
    {
      path: `Tend/便签/${today}-1130.md`,
      content: noteContent(today, '11:30', 90, 'olive', '整理会议纪要\n只留结论和下一步。'),
    },
    {
      path: `Tend/便签/${today}-1500.md`,
      content: noteContent(today, '15:00', 45, 'amber', '给下周留一点空白\n不要把日程排满。'),
    },
    {
      path: `Tend/便签/${today}-1830.md`,
      content: noteContent(today, '18:30', 30, 'rose', '下班前收尾\n关掉多余的标签页。'),
    },
    {
      // 日历视图（3D）：一条没有具体钟点的便签，用来验证日模式的「未定时」块。
      path: `Tend/便签/${addDays(today, 2)}-晚上.md`,
      content: noteContent(
        addDays(today, 2),
        '',
        0,
        'blue',
        '后天随手记一笔\n这条便签没有开始时间，应该落在「未定时」。',
      ),
    },
  ];

  if (options.emptyDay) {
    // 空态演示：把所有「今天」相关的任务行都去掉（含项目笔记里的），
    // 只保留跟今天无关的任务，证明空态不是靠清空整个 vault 伪造的。
    const pattern = new RegExp(`(📅|⏳)\\s*${today}`);
    return files.map((file) => ({
      ...file,
      content: file.content
        .split('\n')
        .filter((line) => !(isTaskLine(line) && pattern.test(line)))
        .join('\n'),
    }));
  }

  return files;
}

function buildMetadata(content: string): CachedMetadata {
  const frontMatter = extractFrontMatter(content) as Record<string, unknown>;
  const lines = content.split('\n');
  const listItems: NonNullable<CachedMetadata['listItems']> = [];
  // 与真实 metadataCache 一致：跳过 frontmatter 与围栏代码块里的示例行。
  for (const line of scanTaskLineNumbers(content)) {
    const raw = (lines[line] ?? '').replace(/\r$/, '');
    if (!isTaskLine(raw)) continue;
    const match = /^([ \t]*)([-*+])\s+\[[^\]]\]/.exec(raw);
    if (!match) continue;
    const statusChar = /\[([^\]])\]/.exec(raw)?.[1] ?? ' ';
    const start = (match[1] ?? '').length;
    listItems.push({
      task: statusChar,
      parent: -line,
      position: {
        start: { line, col: start, offset: 0 },
        end: { line, col: raw.length, offset: 0 },
      },
    });
  }
  return {
    listItems,
    frontmatter: Object.keys(frontMatter).length ? frontMatter : undefined,
    frontmatterPosition: Object.keys(frontMatter).length
      ? {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 0, offset: 0 },
        }
      : undefined,
  };
}

function renderYamlValue(value: unknown): string {
  if (typeof value === 'string') {
    if (!value) return '""';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    if (/^[\w\u4e00-\u9fa5./-]+$/.test(value)) return value;
    return JSON.stringify(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map((item) => renderYamlValue(item)).join(', ')}]`;
  return '""';
}

/**
 * 预览用内存 vault。
 *
 * - 文件与目录都放在同一个 Map 里，`getAbstractFileByPath` 按后缀判断类型；
 * - 每次写入后重建 metadataCache，并触发 modify/create + metadata changed；
 * - `trashFile` 真的删掉（预览里没有系统回收站）。
 */
export class PreviewVault {
  private readonly files = new Map<string, string>();
  private readonly folders = new Set<string>(['Tend']);
  private readonly mtimes = new Map<string, number>();
  private readonly handlers = new Map<string, Set<Listener>>();
  private clock = Date.now();
  readonly metadataCache: PreviewMetadataCache;

  constructor(files: PreviewFile[] = buildPreviewFiles()) {
    this.metadataCache = new PreviewMetadataCache(this);
    for (const file of files) this.seed(file.path, file.content);
  }

  private seed(path: string, content: string): void {
    const normalized = normalizePath(path);
    this.files.set(normalized, content);
    this.mtimes.set(normalized, this.clock++);
    const segments = normalized.split('/');
    let current = '';
    for (let i = 0; i < segments.length - 1; i++) {
      current = current ? `${current}/${segments[i]}` : segments[i];
      this.folders.add(current);
    }
  }

  // ---- Obsidian Vault 接口（ObsidianVaultPort 用到的那部分） ----

  getMarkdownFiles(): PreviewTFile[] {
    return [...this.files.keys()]
      .filter((path) => path.toLowerCase().endsWith('.md'))
      .sort()
      .map((path) => this.fileFor(path));
  }

  getFiles(): PreviewTFile[] {
    return [...this.files.keys()].sort().map((path) => this.fileFor(path));
  }

  getAbstractFileByPath(rawPath: string): PreviewTFile | PreviewTFolder | null {
    const path = normalizePath(rawPath);
    if (this.files.has(path)) return this.fileFor(path);
    if (this.folders.has(path)) return { path, name: path.split('/').pop() ?? path };
    return null;
  }

  async cachedRead(file: PreviewTFile): Promise<string> {
    return this.files.get(normalizePath(file.path)) ?? '';
  }

  async read(file: PreviewTFile): Promise<string> {
    return this.cachedRead(file);
  }

  async create(path: string, data: string): Promise<PreviewTFile> {
    const normalized = normalizePath(path);
    if (!this.files.has(normalized)) {
      this.seed(normalized, data);
      this.emit('create', this.fileFor(normalized));
    } else {
      await this.modify(this.fileFor(normalized), data);
    }
    return this.fileFor(normalized);
  }

  async modify(file: PreviewTFile, data: string): Promise<void> {
    const normalized = normalizePath(file.path);
    this.files.set(normalized, data);
    this.mtimes.set(normalized, this.clock++);
    this.emit('modify', this.fileFor(normalized));
  }

  async createFolder(path: string): Promise<void> {
    const normalized = normalizePath(path);
    if (!normalized || this.folders.has(normalized)) return;
    const segments = normalized.split('/');
    let current = '';
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      this.folders.add(current);
    }
    this.emit('create', { path: normalized });
  }

  async delete(file: PreviewTFile): Promise<void> {
    this.trash(file);
  }

  /** 预览里没有系统回收站：直接移除并触发 delete。 */
  trash(file: PreviewTFile): void {
    const normalized = normalizePath(file.path);
    if (!this.files.delete(normalized)) return;
    this.mtimes.delete(normalized);
    this.metadataCache.drop(normalized);
    this.emit('delete', { path: normalized });
  }

  async rename(file: PreviewTFile, nextPath: string): Promise<void> {
    const from = normalizePath(file.path);
    const to = normalizePath(nextPath);
    const content = this.files.get(from);
    if (content === undefined) return;
    this.files.delete(from);
    this.files.set(to, content);
    this.emit('rename', this.fileFor(to), from);
  }

  on(event: string, callback: Listener): { event: string; callback: Listener } {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)?.add(callback);
    return { event, callback };
  }

  offref(ref: { event: string; callback: Listener }): void {
    this.handlers.get(ref.event)?.delete(ref.callback);
  }

  trigger(event: string, ...args: unknown[]): void {
    this.emit(event, ...args);
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const callback of this.handlers.get(event) ?? []) callback(...args);
  }

  private fileFor(path: string): PreviewTFile {
    const name = path.split('/').pop() ?? path;
    const dot = name.lastIndexOf('.');
    return {
      path,
      name,
      basename: dot > 0 ? name.slice(0, dot) : name,
      extension: dot > 0 ? name.slice(dot + 1) : '',
      stat: {
        mtime: this.mtimes.get(path) ?? this.clock,
        ctime: this.mtimes.get(path) ?? this.clock,
        size: (this.files.get(path) ?? '').length,
      },
    };
  }

  /** 供 metadataCache 取内容。 */
  contentOf(path: string): string {
    return this.files.get(normalizePath(path)) ?? '';
  }

  // ---- fileManager 的最小实现 ----

  readonly fileManager = {
    processFrontMatter: async (
      file: PreviewTFile,
      mutate: (frontMatter: Record<string, unknown>) => void,
    ): Promise<void> => {
      const content = this.files.get(normalizePath(file.path)) ?? '';
      const current = extractFrontMatter(content) as Record<string, unknown>;
      const next: Record<string, unknown> = { ...current };
      mutate(next);
      const lines = ['---'];
      for (const [key, value] of Object.entries(next)) {
        if (value === undefined || value === null) continue;
        lines.push(`${key}: ${renderYamlValue(value)}`);
      }
      lines.push('---');
      const bodyMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
      const body = bodyMatch ? content.slice(bodyMatch[0].length) : content;
      const nextContent = body ? `${lines.join('\n')}\n${body}` : `${lines.join('\n')}\n`;
      await this.modify(file, nextContent);
      this.metadataCache.refresh(file.path);
    },
    trashFile: async (file: PreviewTFile): Promise<void> => {
      this.trash(file);
    },
  };
}

/**
 * 预览用 metadataCache：按文件内容即时推导，不缓存过期数据。
 * 只实现 ObsidianVaultPort 与 VaultIndex 需要的方法。
 */
export class PreviewMetadataCache {
  private readonly vault: PreviewVault;
  private readonly handlers = new Map<string, Set<Listener>>();

  constructor(vault: PreviewVault) {
    this.vault = vault;
  }

  getFileCache(file: PreviewTFile): CachedMetadata | null {
    const path = normalizePath(file.path);
    const content = this.vault.contentOf(path);
    return content ? buildMetadata(content) : null;
  }

  on(event: string, callback: Listener): { event: string; callback: Listener } {
    const ref = { event, callback };
    // 预览没有真实宿主的解析延迟：metadataCache 一开始就是现算的完整状态，
    // 立刻回调 `resolved`，等价于「插件加载时已经解析完成」。
    if (event === 'resolved') callback();
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)?.add(callback);
    return ref;
  }

  offref(ref: { event: string; callback: Listener }): void {
    this.handlers.get(ref.event)?.delete(ref.callback);
  }

  /** 写入后通知订阅者（Obsidian 的 metadataCache 'changed'）。 */
  refresh(path: string): void {
    const file = this.vault.getAbstractFileByPath(path);
    if (!file) return;
    for (const callback of this.handlers.get('changed') ?? []) {
      callback(file, null, this.getFileCache(file as PreviewTFile));
    }
  }

  drop(path: string): void {
    // metadataCache 是按内容现算的，删除时只需要通知索引重建
    this.refresh(path);
  }
}
