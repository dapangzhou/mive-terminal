// 「读存档」:盘上存下来的那一份,不该被端点时效上限判成"没有"。
//
// 线上症状(2026-10-15 晚,资讯雷达):rss_news 上限 900 秒,访问者隔了 20 分钟再打开,
// 服务端明明存着上一次的结果,页面却显示「还没有抓取资讯,点上方刷新拉取(约 20-40 秒)」——
// 106 个公开源重抓一轮要几十秒,而他只是想再看一眼上次看到的东西。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SNAPSHOT_SCHEMA, resetSnapshotMemory, snapshotKey, snapshotUsable, type Consistency, type Snapshot } from "../src/snapshot.ts";
import type { EndpointDef } from "../src/registry.ts";
import { effectiveArgsFor, fetchEndpoint, type ServiceContext } from "../src/service.ts";
import { resetWarm, warmStatus } from "../src/warm.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ctx = (): ServiceContext =>
  ({ repoRoot: REPO, dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-archive-")), python: process.env.VRA_PYTHON ?? "python3", node: process.execPath }) as ServiceContext;

/**
 * 按"真取时会算出的那把键"种快照:有效参数 = 注册表默认值 + 显式(与 service 用**同一个函数**合并)。
 * 手抄默认值迟早与注册表漂移,种出的键就会对不上 —— 这类"种了快照却读不到"的假红最难查。
 */
const EP_DEFS = new Map<string, EndpointDef>(
  (JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: EndpointDef[] })
    .endpoints.map((e) => [e.id, e]),
);
function keyFor(id: string, symbol: string, args: Record<string, unknown> = {}): string {
  const ep = EP_DEFS.get(id);
  if (!ep) throw new Error(`注册表里没有 ${id}`);
  return snapshotKey(id, symbol, effectiveArgsFor(ep, args));
}

const snap = (ageMs: number): Snapshot => ({
  schema: SNAPSHOT_SCHEMA, key: "k", endpoint: "rss_news", symbol: "",
  fetched_at: new Date(Date.now() - ageMs).toISOString(), payload: {},
});

/** 直接往盘上写一份**旧**快照(writeSnapshot 只写"此刻",模拟不了隔夜存档) */
function seedOldSnapshot(dataRoot: string, key: string, endpoint: string, symbol: string, iso: string, payload: unknown): void {
  const dir = path.join(dataRoot, "snapshots");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ schema: SNAPSHOT_SCHEMA, key, endpoint, symbol, fetched_at: iso, payload }));
}

test("读存档不问年代:超出端点时效上限(900 秒)的存档仍然可用", () => {
  const archive: Consistency = { mode: "archive" };
  const twoHours = 2 * 3600_000;
  assert.equal(snapshotUsable(snap(twoHours), archive, 900_000), true, "存档比上限旧 2 小时,读存档仍要拿到");
  assert.equal(snapshotUsable(snap(twoHours), { mode: "prefer_cache" }, 900_000), false, "普通读法照旧被上限卡住");
});

test("🔴 端点声明 cache_max_age_sec=0(从不缓存)的,读存档也不给 —— 那是按此刻算出来的数", () => {
  const archive: Consistency = { mode: "archive" };
  assert.equal(snapshotUsable(snap(1000), archive, 0), false);
  assert.equal(snapshotUsable(snap(0), archive, 0), false, "连刚存的也不给:这个端点压根不该有存档");
});

test("fresh(点刷新 / 体检)任何模式下都不用快照", () => {
  assert.equal(snapshotUsable(snap(0), { mode: "fresh" }, 900_000), false);
  assert.equal(snapshotUsable(snap(0), { mode: "fresh" }, 0), false);
  assert.equal(snapshotUsable(null, { mode: "archive" }, 900_000), false, "没有存档就是没有,调用方去真取");
});

test("archive 与 refresh 同时给时,refresh 赢(刷新就是真取)", async () => {
  resetSnapshotMemory();
  const c = ctx();
  const args = { industry: "ai", per_source: 6 };
  const key = keyFor("rss_news", "", args);
  // 盘上有一份**很新**的存档;带着 refresh 读就不该碰它。
  seedOldSnapshot(c.dataRoot, key, "rss_news", "", new Date().toISOString(), { envelope: { status: "ok" }, duration_ms: 1 });
  /**
   * ⚠️ 这里**不断言"一定抛错"**:本机没有 `.venv` 时取数脚本会秒回一个失败信封(那也是真取,
   *    不是走存档),那次断言就落空了 —— 实测红过一次,红得与环境有关而与被测行为无关。
   *    要断的是"没走存档"这件事本身:取不到(抛错)也算数,取到了就必须 `cached: false`。
   */
  const r = await fetchEndpoint(c, { endpoint: "rss_news", args, refresh: true, archive: true, timeout_ms: 1500 })
    .catch((e: unknown) => e as Error);
  if (r instanceof Error) return;
  assert.equal((r as { cached?: boolean }).cached, false, "refresh 必须穿透存档(否则会拿盘上那份旧的顶数)");
});

test("🔴 读存档真的把盘上的旧快照取出来了(不必跑一次取数)", async () => {
  resetSnapshotMemory();
  const c = ctx();
  const args = { industry: "ai", per_source: 6 };
  const key = keyFor("rss_news", "", args);
  const iso = new Date(Date.now() - 3 * 3600_000).toISOString();
  const envelope = { status: "ok", evidence: [{ id: "ev-1", field: "news_title", value: "标题" }], errors: [], missing: [] };
  seedOldSnapshot(c.dataRoot, key, "rss_news", "", iso, { envelope, duration_ms: 1234, cached: false });
  const r = await fetchEndpoint(c, { endpoint: "rss_news", args, archive: true });
  assert.equal(r.cached, true);
  assert.equal(r.fetched_at, iso, "必须原样带出这份存档的取数时刻 —— 页面靠它说'更新于'");
  assert.deepEqual(r.envelope, envelope, "拿到的是存档里的信封,不是重新取的");
});

test("🔴 预取器自己的取数不算热读 —— 否则每条条目会被自己永远保鲜下去", async () => {
  resetSnapshotMemory();
  resetWarm();
  const c = ctx();
  const args = { industry: "ai", per_source: 6 };
  const key = keyFor("rss_news", "", args);
  seedOldSnapshot(c.dataRoot, key, "rss_news", "", new Date().toISOString(), { envelope: { status: "ok" }, duration_ms: 1 });
  await fetchEndpoint(c, { endpoint: "rss_news", args, archive: true, warm: true });
  assert.equal((warmStatus(c.dataRoot, 600).entries as unknown[]).length, 0, "预取的调用不该留下热条目");
  await fetchEndpoint(c, { endpoint: "rss_news", args, archive: true });
  assert.match(JSON.stringify(warmStatus(c.dataRoot, 600).entries), /rss_news/, "真读一次之后才进热条目表");
});
