/**
 * 带时区的时间格式化(Core 通用件:不含任何领域词,垂类再用它绑定自己的时区)。
 *
 * 🔴 为什么必须有:`new Date(x).toLocaleString()` / `toLocaleTimeString()` 用的是**运行环境
 *    (浏览器)的时区** —— 同一份数据在不同机器上显示成不同时刻,而且同一屏里不同位置的时区
 *    还可能不一致。凡是要"展示给人看"的时间,都从带 `timeZone` 的这一份出。
 */
export type ZoneTimeInput = number | string | Date | null | undefined;

/**
 * 产品的显示时区:**北京时间**。全站给人看的时间都用它(用户要求)。
 * 放在 Core 是因为它是"部署事实",不属于任何一个垂类;垂类从 `@/lib/time` 复用它。
 */
export const CN_TZ = "Asia/Shanghai";

/** 能解析出有效时刻就给 Date,否则 null(不把"取不到"显示成 1970-01-01) */
export function toValidDate(v: ZoneTimeInput): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 在指定时区格式化;值不合法时给 fallback */
export function formatInZone(v: ZoneTimeInput, timeZone: string, opts: Intl.DateTimeFormatOptions = {}, fallback = "—"): string {
  const d = toValidDate(v);
  if (!d) return fallback;
  return new Intl.DateTimeFormat("zh-CN", { timeZone, ...opts }).format(d);
}

/**
 * 某个时刻在指定时区是哪一天(`YYYY-MM-DD`)。
 * 做"今天/昨天"这类判断要用它:按本机时区切日,晚上的记录会被算成"昨天"。
 */
export function dayKeyInZone(v: ZoneTimeInput, timeZone: string): string | null {
  return formatInZone(v, timeZone, { year: "numeric", month: "2-digit", day: "2-digit" }, "").replace(/\//g, "-") || null;
}
