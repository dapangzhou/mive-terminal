/**
 * **全站时间显示一律北京时间**(用户要求,2026-10-16)。
 *
 * 🔴 守两件事:
 *   ① 助手本身在"给定时刻"上产出北京时间的值 —— 断言写的是**绝对时刻对应的北京墙上时间**,
 *      所以不管跑测试的机器是什么时区,错了就会红(本机是 +08:00 时,用本机时区的实现恰好也"对",
 *      所以断言必须覆盖跨日边界:UTC 16:30 = 北京次日 00:30)。
 *   ② 源码棘轮:凡是**带时间选项**的 `toLocale*`(hour/month/day/year/weekday…)都必须显式写
 *      `timeZone` —— 不写就是用访客浏览器时区,同一份数据在不同机器上显示成不同时刻。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { cnClock, cnDay, cnDayKey, cnDateTime, cnMonthDay, cnMonthDayClock, cnTodayKey } from "../src/verticals/finance/lib/time.ts";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

test("北京时间助手:绝对时刻 → 北京墙上时间(跨日按北京切)", () => {
  // 2026-10-16 11:21:27Z = 北京 19:21:27
  assert.equal(cnClock("2026-10-16T11:21:27Z"), "19:21");
  assert.equal(cnDateTime("2026-10-16T11:21:27Z"), "2026-10-16 19:21");
  assert.equal(cnDay("2026-10-16T11:21:27Z"), "2026-10-16");
  assert.equal(cnMonthDayClock("2026-10-16T11:21:27Z"), "10-16 19:21");
  assert.equal(cnMonthDay("2026-10-16T11:21:27Z"), "10-16");
  assert.equal(cnDayKey("2026-10-16T11:21:27Z"), "2026-10-16");
  // 🔴 跨日边界:UTC 16:30 已经是北京次日 00:30 —— 本机时区实现会在这里露馅
  assert.equal(cnClock("2026-10-16T16:30:00Z"), "00:30");
  assert.equal(cnDay("2026-10-16T16:30:00Z"), "2026-10-17");
  assert.equal(cnDateTime("2026-10-16T16:30:00Z"), "2026-10-17 00:30");
  // 带时区偏移的字符串也一样(服务端给的就是 +08:00)
  assert.equal(cnClock("2026-10-16T19:21:27+08:00"), "19:21");
  // 时间戳 / Date 两种入参
  assert.equal(cnClock(Date.parse("2026-10-16T11:21:27Z")), "19:21");
  assert.equal(cnClock(new Date("2026-10-16T11:21:27Z")), "19:21");
});

test("取不到 / 非法值不显示成 1970:给 fallback", () => {
  assert.equal(cnClock(null), "—");
  assert.equal(cnClock(undefined), "—");
  assert.equal(cnClock(""), "—");
  assert.equal(cnClock("不是时间"), "—");
  assert.equal(cnDateTime(""), "—");
  assert.equal(cnDay(""), "");
  assert.equal(cnDayKey("x"), null);
});

test("cnTodayKey 按北京日切", () => {
  // 北京 2026-10-17 00:30(UTC 16:30)当天,键必须是 10-17
  assert.equal(cnTodayKey(new Date("2026-10-16T16:30:00Z")), "2026-10-17");
  assert.equal(cnTodayKey(new Date("2026-10-16T15:59:59Z")), "2026-10-16");
});

/** 时间选项(出现这些就说明这条 toLocale 是在格式化时间,而不是数字/货币) */
const TIME_OPT = /(hour|minute|second|month|day|year|weekday|dateStyle|timeStyle)/i;

function sourceFiles(dir = SRC, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".mimosa") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

test("🔴 源码棘轮:带时间选项的 toLocale* 必须显式写 timeZone(否则按访客浏览器时区渲染)", () => {
  const bad: string[] = [];
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/toLocale(?:String|DateString|TimeString)\(([^)]*)\)/g)) {
      const args = m[1] ?? "";
      if (!TIME_OPT.test(args)) continue;          // 数字格式化(maximumFractionDigits 那类)不在此列
      if (/timeZone\s*:/.test(args)) continue;     // 已显式指定时区
      const line = text.slice(0, m.index ?? 0).split("\n").length;
      bad.push(`${path.relative(SRC, file)}:${line} → toLocale*(${args.slice(0, 60)}…)`);
    }
  }
  assert.deepEqual(bad, [], `这些地方在用访客本机时区渲染时间,请改用 @/lib/time 的 cn* 助手:\n${bad.join("\n")}`);
});
