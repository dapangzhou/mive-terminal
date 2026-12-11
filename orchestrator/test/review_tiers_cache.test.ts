import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { reviewTiers, TIERS_SOURCE } from "../src/finance/review_tiers.ts";
import type { ServiceContext } from "../src/service.ts";

function makeSample(date: string) {
  return {
    date,
    prev_dates: ["2026-11-23", "2026-11-20"] as [string, string],
    total: 2,
    groups: [],
    tiers: [
      { id: "mainline" as const, label: "连续集中", rule: "r", industries: 0, stocks: 0 },
      { id: "today" as const, label: "今天集中", rule: "r", industries: 0, stocks: 0 },
      { id: "scattered" as const, label: "零散", rule: "r", industries: 0, stocks: 0 },
      { id: "single" as const, label: "单只", rule: "r", industries: 0, stocks: 0 },
    ],
    fetched_at: `${date}T15:10:00+08:00`,
    cached: false,
    generated_at: `${date}T15:10:01.000Z`,
    gaps: [],
    source: TIERS_SOURCE,
  };
}

test("review_tiers 磁盘快照命中与 SWR 降级快速返回（不阻塞在慢取数路径）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mive-rt-cache-"));
  const ctx: ServiceContext = { repoRoot: dir, dataRoot: dir, python: "false", node: process.execPath };
  try {
    fs.mkdirSync(path.join(dir, "snapshots"), { recursive: true });
    const D = "2026-11-24";
    const sample = makeSample(D);
    // 1. 历史日(now > D)且 fetched_at 在收盘后(15:10)：直接命中磁盘缓存
    fs.writeFileSync(
      path.join(dir, "snapshots", `view_review_tiers_${D}.json`),
      JSON.stringify({ schema: 1, saved_at: "2026-11-24T07:10:00.000Z", result: sample }),
      "utf8",
    );
    const ac = new AbortController();
    const pastHit = await reviewTiers(ctx, { date: D }, ac.signal, new Date("2026-11-25T02:00:00.000Z"));
    assert.equal(pastHit.cached, true);
    assert.equal(pastHit.total, 2);

    // 2. 当天 5 分钟内直接命中磁盘缓存
    const freshHit = await reviewTiers(ctx, { date: D }, ac.signal, new Date("2026-11-24T07:12:00.000Z"));
    assert.equal(freshHit.cached, true);
    assert.equal(freshHit.date, D);

    // 3. 当天超过 5 分钟但在 4 小时内走 SWR：立刻秒返缓存(cached: true)，后台静默刷新(python="false" 失败不抛给前台)
    const swrHit = await reviewTiers(ctx, { date: D }, ac.signal, new Date("2026-11-24T08:00:00.000Z"));
    assert.equal(swrHit.cached, true);
    assert.equal(swrHit.total, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
