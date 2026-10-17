/**
 * **全站时间显示一律北京时间**(Asia/Shanghai)。
 *
 * 🔴 为什么要有这一份:`new Date(x).toLocaleString("zh-CN")` / `toLocaleTimeString()` 用的是**访客浏览器
 *    的时区** —— 出国访问、或系统时区不是 +08:00 的机器上,页面会把 19:21 显示成 11:21(UTC)之类,
 *    而且同一屏里不同位置的时区还可能不一致。凡是**展示给人看的时间**,都从这里出。
 *
 * 与"按市场当地时间"的逻辑分开:美股/港股的**开市时间、会话时段**本来就该按当地时区算
 * (见 lib/marketSymbol.ts、lib/homeDashboard.ts 的 ZONE 表)——那是市场事实,不是显示时区;
 * 但那些逻辑产出的**日期/时刻一旦要显示**,同样用这里的 helper。
 */
import { CN_TZ, dayKeyInZone, formatInZone, toValidDate, type ZoneTimeInput } from "../../../core/time.ts";

export { CN_TZ, toValidDate };
export type TimeInput = ZoneTimeInput;

/** 北京时间格式化(底层;不认的值给 fallback) */
export const cnFormat = (v: TimeInput, opts: Intl.DateTimeFormatOptions = { hour12: false }, fallback = "—"): string =>
  formatInZone(v, CN_TZ, opts, fallback);

/** 北京时间 HH:mm(首页"取数时刻"、会话时间这类时刻) */
export const cnClock = (v: TimeInput, fallback = "—"): string =>
  cnFormat(v, { hour: "2-digit", minute: "2-digit", hour12: false }, fallback);

/** 北京时间 YYYY-MM-DD(按北京日切,不按访客本机日切) */
export const cnDay = (v: TimeInput, fallback = ""): string =>
  dayKeyInZone(v, CN_TZ) ?? fallback;

/** 北京时间 YYYY-MM-DD HH:mm */
export const cnDateTime = (v: TimeInput, fallback = "—"): string =>
  cnFormat(v, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }, fallback)
    .replace(/\//g, "-");

/** 北京时间 MM-DD HH:mm */
export const cnMonthDayClock = (v: TimeInput, fallback = "—"): string =>
  cnFormat(v, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }, fallback).replace(/\//g, "-");

/** 北京时间 MM-DD(会话列表那种只到日的) */
export const cnMonthDay = (v: TimeInput, fallback = "—"): string =>
  cnFormat(v, { month: "2-digit", day: "2-digit" }, fallback).replace(/\//g, "-");

/** 某个时刻在**北京**是哪一天(YYYY-MM-DD);"今天/昨天"这类判断要用它 */
export const cnDayKey = (v: TimeInput): string | null => dayKeyInZone(v, CN_TZ);

/** 北京时间的"今天" */
export const cnTodayKey = (now: Date = new Date()): string => cnDayKey(now) ?? "";
