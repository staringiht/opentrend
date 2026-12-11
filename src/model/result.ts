/**
 * 任务结果分级（F-41 / PRD §5.3）。
 *
 * PRD 把 `taskResult` 映射为普通嵌套标签 `#结果/顺利` 等：不新增 frontmatter、
 * 不新增存储格式，仍是任务行里的一个标签。这里只提供标签 ↔ 类型之间的纯映射，
 * 真正的解析与写回在 `storage/taskLine.ts`，UI 在日待办视图。
 */
import type { TaskResult } from './types';
import { TASK_RESULTS } from './types';
import { t } from '../i18n';

/** 四档结果的显示文案（跟随界面语言；写回仍用下方中文标签）。 */
export const TASK_RESULT_LABELS: Readonly<Record<TaskResult, string>> = {
  smooth: t('result.smooth'),
  done: t('result.done'),
  partial: t('result.partial'),
  undecided: t('result.undecided'),
};

/** 标签名（不含 `#`）→ 结果类型。 */
const TAG_TO_RESULT: Readonly<Record<string, TaskResult>> = {
  '结果/顺利': 'smooth',
  '结果/完成': 'done',
  '结果/部分': 'partial',
  '结果/待定': 'undecided',
};

/** 结果类型 → 标签名（不含 `#`）。 */
const RESULT_TO_TAG: Readonly<Record<TaskResult, string>> = {
  smooth: '结果/顺利',
  done: '结果/完成',
  partial: '结果/部分',
  undecided: '结果/待定',
};

/** 是否是合法的结果类型。 */
export function isTaskResult(value: unknown): value is TaskResult {
  return typeof value === 'string' && (TASK_RESULTS as readonly string[]).includes(value);
}

/** 把标签名解析成结果；不是结果标签返回 undefined。 */
export function resultFromTagName(name: string): TaskResult | undefined {
  return TAG_TO_RESULT[name.replace(/^#/, '')];
}

/** 结果类型对应的标签名（不含 `#`）。 */
export function resultTagName(result: TaskResult): string {
  return RESULT_TO_TAG[result];
}

/** 结果类型的显示文案。 */
export function resultLabel(result: TaskResult): string {
  return TASK_RESULT_LABELS[result];
}
