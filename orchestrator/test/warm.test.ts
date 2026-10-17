// 后台预取(保热):只保热**真被读过的**快照,节奏跟着端点时效走,别把条目永远保鲜下去。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SNAPSHOT_SCHEMA } from "../src/snapshot.ts";
import {
  WARM_IDLE_MS, WARM_MAX_SECONDS, WARM_MIN_SECONDS,
  dueEntries, noteRead, resetWarm, startWarmer, warmBaseSec, warmIntervalSec, warmStatus,
} from "../src/warm.ts";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-warm-"));
const T0 = Date.parse("2026-10-15T12:00:00+08:00");

function seedSnapshot(dataRoot: string, key: string, iso: string): void {
  const dir = path.join(dataRoot, "snapshots");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ schema: SNAPSHOT_SCHEMA, key, endpoint: "x", symbol: "", fetched_at: iso, payload: { envelope: { status: "ok" } } }));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("节奏 = 端点时效 × 0.8,夹在 45 秒到 30 分钟之间;0 = 从不缓存,不预取", () => {
  assert.equal(warmIntervalSec(900, 600), 720);
  assert.equal(warmIntervalSec(300, 600), 240);
  assert.equal(warmIntervalSec(60, 600), 48, "60 秒上限 → 48 秒(不能比端点时效还慢)");
  assert.equal(warmIntervalSec(3600, 600), WARM_MAX_SECONDS, "一小时上限 → 封顶 30 分钟");
  assert.equal(warmIntervalSec(86400, 600), WARM_MAX_SECONDS);
  assert.equal(warmIntervalSec(null, 600), 600, "端点没声明上限 → 用基准节奏");
  assert.equal(warmIntervalSec(0, 600), null, "从不缓存的端点没有存档可保");
});

test("基准节奏:不设 VRA_WARM = 不启用(桌面用户不该被后台偷偷取数)", () => {
  assert.equal(warmBaseSec({}), 0);
  assert.equal(warmBaseSec({ VRA_WARM: "" }), 0);
  assert.equal(warmBaseSec({ VRA_WARM: "0" }), 0);
  assert.equal(warmBaseSec({ VRA_WARM: "abc" }), 0);
  assert.equal(warmBaseSec({ VRA_WARM: "600" }), 600);
});

test("首次读只登记、不排一轮:这一次调用自己刚取过", () => {
  resetWarm();
  const root = tmp();
  const e = noteRead(root, { key: "k1", endpoint: "rss_news", symbol: "", args: { industry: "ai" }, capSec: 900 }, T0);
  assert.ok(e);
  assert.equal(e.nextAt, T0 + 720_000);
  assert.equal(dueEntries(root, 600, T0).length, 0, "刚读过就不用马上预取");
  noteRead(root, { key: "k1", endpoint: "rss_news", symbol: "", args: { industry: "ai" }, capSec: 900 }, T0 + 1000);
  assert.equal(e.reads, 2, "同一条快照被读多次只算一条条目");
  assert.equal(dueEntries(root, 600, T0 + 719_000).length, 0);
  assert.equal(dueEntries(root, 600, T0 + 721_000).length, 1, "过了节奏就该预取");
});

test("从不缓存的端点不进热条目表(cap=0)", () => {
  resetWarm();
  assert.equal(noteRead(tmp(), { key: "cal", endpoint: "fetch_trade_calendar", symbol: "300308", args: {}, capSec: 0 }, T0), null);
});

test("🔴 没人读满 72 小时就不再预取 —— 预取不能变成无人访问也在猛打数据源", () => {
  resetWarm();
  const root = tmp();
  noteRead(root, { key: "k1", endpoint: "rss_news", symbol: "", args: {}, capSec: 300 }, T0);
  assert.equal(dueEntries(root, 600, T0 + WARM_IDLE_MS - 1000).length, 1);
  assert.equal(dueEntries(root, 600, T0 + WARM_IDLE_MS + 1000).length, 0);
});

test("预取到点会真取一次(带 warm 标记),并且失败也照实记下来", async () => {
  resetWarm();
  const root = tmp();
  const clock = { t: T0 };
  seedSnapshot(root, "k1", new Date(T0 - 3600_000).toISOString());   // 盘上那份已经一小时了(比节奏 720s 旧)
  noteRead(root, { key: "k1", endpoint: "rss_news", symbol: "", args: { industry: "ai" }, capSec: 900 }, T0);
  clock.t = T0 + 721_000;
  const calls: { endpoint: string; args?: Record<string, unknown>; warm?: boolean }[] = [];
  const logs: string[] = [];
  const warmer = startWarmer({
    dataRoot: root, baseSec: 600, tickMs: 5, gapMs: 0, log: (l) => logs.push(l), now: () => clock.t,
    fetch: async (r) => { calls.push(r); if (calls.length === 1) throw new Error("上游超时"); },
  });
  warmer.start();
  await sleep(40);
  warmer.stop();
  assert.equal(calls.length, 1, "到点应当预取一次(失败后顺延到下一拍,不重试)");
  assert.equal(calls[0]!.endpoint, "rss_news");
  assert.equal(calls[0]!.warm, true, "必须带 warm 标记 —— 否则预取会把自己算成一次真读");
  const st = warmStatus(root, 600, clock.t).entries as { endpoint: string; failed: number; last_error: string | null }[];
  assert.equal(st[0]!.endpoint, "rss_news");
  assert.equal(st[0]!.failed, 1);
  assert.match(String(st[0]!.last_error), /上游超时/);
  assert.match(logs.join("\n"), /\[warm\] rss_news 没取到/);
});

test("已经比节奏更新的快照不重复取数(访问者刚点过刷新)", async () => {
  resetWarm();
  const root = tmp();
  const clock = { t: T0 };
  seedSnapshot(root, "k1", new Date(T0 + 700_000).toISOString());   // 到点时它才 21 秒大:刚被谁刷过
  noteRead(root, { key: "k1", endpoint: "rss_news", symbol: "", args: {}, capSec: 900 }, T0);
  clock.t = T0 + 721_000;
  let calls = 0;
  const warmer = startWarmer({ dataRoot: root, baseSec: 600, tickMs: 5, gapMs: 0, log: () => {}, now: () => clock.t, fetch: async () => { calls++; } });
  warmer.start();
  await sleep(40);
  warmer.stop();
  assert.equal(calls, 0, "快照还新的时候不该再打一次上游");
});
