/**
 * 百分比格式化 —— **全垂类唯一一份**(2026-10-16 全检十一)。
 *
 * 原来这段逻辑在各处各写各的(HomeDashboard / ScenarioReplay / marketReview / DailyReview /
 * Signals / klineView / perfView 七处近似但不相同的表达式),而且**同一个名字下有两种输入单位**:
 * `perfView.pctSigned` 收 0..1 的比例,别处的 `pct`/`AUCTION_PCT` 收已经是百分数的值 ——
 * 传错单位不会报错,只会静静显示出 100 倍/百分之一的数。所以这里按(**输入单位 × 要不要符号**)分三种,
 * 名字里带单位,调用方一眼能选对;要改口径只改这里。
 *
 * 缺值一律 `"—"`(不是 `0%`、不是空串)——「没有」与「是 0」必须分得开(全站同一条红线)。
 * 个别位置有刻意的不同位数(如标题里给 0 位),用 `digits` 显式写出来 —— **不留第四种写法**。
 */

/** **已是百分数**的涨跌幅 / 竞价涨幅(3.21 → `"+3.21%"`);正数带 +,0 不带。 */
export function pctValue(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

/** **0..1 的比例**、要符号:收益率族(0.0321 → `"+3.21%"`;原名 perfView.pctSigned,语义不变)。 */
export function pctSigned(v: number | null | undefined, digits = 2): string {
  return pctValue(v == null ? v : v * 100, digits);
}

/** **0..1 的比例**、不带符号:占比 / 概率(0.623 → `"62.3%"`)。 */
export function pctShare(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(digits)}%`;
}

/** **已是百分数**、不带符号:宏观读数一类(4.7 → `"4.7%"`;缺值给 `"—"` 而不是 `"—%"`)。 */
export function pctPlain(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}
