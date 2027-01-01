/**
 * Tend 原生 Obsidian Bases 模板（`.base` YAML）。
 *
 * 字段名严格对应 Tend 真实 frontmatter（见 frontmatterStore / repository）：
 * - project:   tend/name/tag/status/color/start/end/goal/starred/nextReview
 * - goal:      tend/title/project/parent/level/progress/status/due
 * - note:      tend/date/start/duration/color/starred/link
 * - recurrence:tend/title/rule/status/nextDue/project/quadrant/estimate
 * - tasks:     Markdown 任务行，由自定义 Bases 视图 `tend-tasks` 渲染
 */
export type BasesTemplateId = 'projects' | 'goals' | 'notes' | 'recurrences' | 'tasks';

export interface BasesTemplate {
  id: BasesTemplateId;
  /** 写入 `<root>/Bases/` 下的固定文件名。 */
  fileName: string;
  /** 视图名称。 */
  viewName: string;
  /** 过滤表达式（同时写进 YAML）。 */
  filter: string;
  /** 需要展示的列 / 属性键。 */
  columns: readonly string[];
  /** 排序配置。 */
  sorts: ReadonlyArray<{ property: string; direction: 'ASC' | 'DESC' }>;
  /** 视图类型；仅任务表使用自定义 `tend-tasks`。 */
  viewType: string;
  /** 自定义视图配置（仅 tend-tasks 使用）。 */
  viewConfig?: Readonly<Record<string, string | boolean>>;
  /** 完整 `.base` 文件内容（合法 YAML）。 */
  yaml: string;
}

function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildTableTemplate(input: {
  id: BasesTemplateId;
  fileName: string;
  viewName: string;
  filter: string;
  columns: readonly string[];
  sorts: ReadonlyArray<{ property: string; direction: 'ASC' | 'DESC' }>;
}): BasesTemplate {
  const lines: string[] = [
    'filters:',
    '  and:',
    `    - ${quote(input.filter)}`,
    'views:',
    '  - type: table',
    `    name: ${input.viewName}`,
    '    order:',
  ];
  for (const column of input.columns) lines.push(`      - ${column}`);
  if (input.sorts.length > 0) {
    lines.push('    sort:');
    for (const sort of input.sorts) {
      lines.push(`      - property: ${sort.property}`);
      lines.push(`        direction: ${sort.direction}`);
    }
  }
  return {
    id: input.id,
    fileName: input.fileName,
    viewName: input.viewName,
    filter: input.filter,
    columns: [...input.columns],
    sorts: [...input.sorts],
    viewType: 'table',
    yaml: `${lines.join('\n')}\n`,
  };
}

function buildTasksTemplate(): BasesTemplate {
  const filter = 'file.ext == "md"';
  const viewName = 'Tend 任务表';
  const lines = [
    'filters:',
    '  and:',
    `    - ${quote(filter)}`,
    'views:',
    '  - type: tend-tasks',
    `    name: ${viewName}`,
    '    showCompleted: false',
    '    quadrantFilter: all',
    '    sortBy: default',
  ];
  return {
    id: 'tasks',
    fileName: 'Tend 任务表.base',
    viewName,
    filter,
    columns: [],
    sorts: [],
    viewType: 'tend-tasks',
    viewConfig: {
      showCompleted: false,
      quadrantFilter: 'all',
      sortBy: 'default',
    },
    yaml: `${lines.join('\n')}\n`,
  };
}

export const BASES_TEMPLATES: readonly BasesTemplate[] = [
  buildTableTemplate({
    id: 'projects',
    fileName: '项目.base',
    viewName: '项目',
    filter: 'tend == "project"',
    columns: ['file.name', 'name', 'status', 'start', 'end', 'goal', 'starred', 'nextReview'],
    sorts: [
      { property: 'status', direction: 'ASC' },
      { property: 'name', direction: 'ASC' },
    ],
  }),
  buildTableTemplate({
    id: 'goals',
    fileName: '目标.base',
    viewName: '目标',
    filter: 'tend == "goal"',
    columns: ['file.name', 'title', 'project', 'level', 'status', 'progress', 'due'],
    sorts: [
      { property: 'status', direction: 'ASC' },
      { property: 'due', direction: 'ASC' },
    ],
  }),
  buildTableTemplate({
    id: 'notes',
    fileName: '便签.base',
    viewName: '便签',
    filter: 'tend == "note"',
    columns: ['file.name', 'date', 'start', 'duration', 'color', 'starred', 'link'],
    sorts: [
      { property: 'date', direction: 'DESC' },
      { property: 'start', direction: 'ASC' },
    ],
  }),
  buildTableTemplate({
    id: 'recurrences',
    fileName: '循环规则.base',
    viewName: '循环规则',
    filter: 'tend == "recurrence"',
    columns: [
      'file.name',
      'title',
      'rule',
      'status',
      'nextDue',
      'project',
      'quadrant',
      'estimate',
    ],
    sorts: [
      { property: 'status', direction: 'ASC' },
      { property: 'nextDue', direction: 'ASC' },
    ],
  }),
  buildTasksTemplate(),
] as const;

/** 兼容别名：有些调用方按 BASE_TEMPLATES 命名。 */
export const BASE_TEMPLATES = BASES_TEMPLATES;
export const BASES_TEMPLATE_DEFS = BASES_TEMPLATES;

export const BASES_TEMPLATE_IDS: readonly BasesTemplateId[] = BASES_TEMPLATES.map(
  (template) => template.id,
);

export function getBasesTemplate(id: BasesTemplateId): BasesTemplate {
  const template = BASES_TEMPLATES.find((item) => item.id === id);
  if (!template) throw new Error(`Unknown Bases template: ${id}`);
  return template;
}

export const getBaseTemplate = getBasesTemplate;

/** 直接拿到某模板的 YAML 文本。 */
export function renderBasesTemplate(id: BasesTemplateId): string {
  return getBasesTemplate(id).yaml;
}
