/**
 * 跨视图的「打开某个月的月待办」请求。
 *
 * 年待办的月卡被点击后先登记目标年月，再切到月待办；月视图挂载时取走它，
 * 首屏就直接落在目标月。只存在内存里，不落盘、不跨会话。
 */

export interface MonthFocus {
  year: number;
  month: number;
}

let pending: MonthFocus | null = null;

/** 登记一条月份定位请求（后登记的覆盖先登记的）。 */
export function requestMonthFocus(year: number, month: number): void {
  if (!Number.isFinite(year) || !Number.isFinite(month)) return;
  if (month < 1 || month > 12) return;
  pending = { year: Math.trunc(year), month: Math.trunc(month) };
}

/** 取走当前月份定位请求；没有时返回 null。 */
export function takeMonthFocus(): MonthFocus | null {
  const focus = pending;
  pending = null;
  return focus;
}

/** 清空请求（测试与壳销毁时调用）。 */
export function clearMonthFocus(): void {
  pending = null;
}
