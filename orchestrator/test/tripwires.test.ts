import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register_tasks.ts";
import { createApiServer } from "../src/api.ts";
import type { ServiceContext } from "../src/service.ts";
import {
  TRIPWIRE_COOLDOWN_MS,
  checkRuleMatch,
  loadTripwires,
  tripwireCheckJob,
  tripwiresAct,
  tripwiresView,
  type TripwireRule,
} from "../src/finance/tripwires.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-tripwire-"));
  return {
    ctx: { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath },
    cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }),
  };
}

test("Tripwire CRUD 增删改启停与校验", async () => {
  const { ctx, cleanup } = tmpCtx();
  try {
    const sig = new AbortController().signal;
    const init = await tripwiresView(ctx, {}, sig);
    assert.deepEqual(init.rules, []);

    const added = await tripwiresAct(ctx, {
      action: "upsert",
      kind: "stock",
      symbol: "600519",
      name: "贵州茅台",
      op: "lte",
      threshold: 1450,
      note: "跌破支撑线复查现金流",
    }, sig);
    const rules1 = added.rules as TripwireRule[];
    assert.equal(rules1.length, 1);
    const id = rules1[0]!.id;
    assert.equal(rules1[0]!.symbol, "600519");
    assert.equal(rules1[0]!.enabled, true);

    await tripwiresAct(ctx, { action: "toggle", id, enabled: false }, sig);
    assert.equal(loadTripwires(ctx.dataRoot)[0]!.enabled, false);

    await assert.rejects(
      () => tripwiresAct(ctx, { action: "upsert", kind: "stock", symbol: "600519", op: "lte", threshold: -10 }, sig),
      /价格阈值不能为负数/,
    );

    await tripwiresAct(ctx, { action: "delete", id }, sig);
    assert.equal(loadTripwires(ctx.dataRoot).length, 0);
  } finally {
    cleanup();
  }
});

test("Tripwire 规则匹配支持四种比较符与 4 小时冷却防重复", () => {
  const base: TripwireRule = {
    id: "r1",
    symbol: "CU0",
    name: "沪铜主力",
    kind: "futures",
    op: "gte",
    threshold: 75000,
    note: "测试预案",
    enabled: true,
    created_at: "2026-11-24T00:00:00Z",
    last_triggered_at: null,
  };
  const t0 = Date.parse("2026-11-24T02:00:00Z");

  assert.equal(checkRuleMatch(base, { price: 75100, changePct: 1.5 }, t0).matched, true);
  assert.equal(checkRuleMatch(base, { price: 74900, changePct: 1.5 }, t0).matched, false);
  assert.equal(checkRuleMatch({ ...base, op: "lte", threshold: 74000 }, { price: 73800, changePct: -1.5 }, t0).matched, true);
  assert.equal(checkRuleMatch({ ...base, op: "chg_gte", threshold: 3 }, { price: 76000, changePct: 3.2 }, t0).matched, true);
  assert.equal(checkRuleMatch({ ...base, op: "chg_lte", threshold: -2 }, { price: 72000, changePct: -2.4 }, t0).matched, true);

  // 冷却期检查
  const recentlyHit: TripwireRule = { ...base, last_triggered_at: new Date(t0 - 60_000).toISOString() };
  const cooled = checkRuleMatch(recentlyHit, { price: 75500, changePct: 2 }, t0, true);
  assert.equal(cooled.matched, false);
  assert.equal(cooled.cooledDown, true);

  const expiredHit: TripwireRule = { ...base, last_triggered_at: new Date(t0 - TRIPWIRE_COOLDOWN_MS - 1000).toISOString() };
  assert.equal(checkRuleMatch(expiredHit, { price: 75500, changePct: 2 }, t0, true).matched, true);
});

test("Tripwire 定时任务无启用规则快速空返回，且 /view/tripwires 对匿名访问返回 403", async () => {
  const { ctx, cleanup } = tmpCtx();
  const prevOpen = process.env.VRA_OPERATOR_OPEN;
  delete process.env.VRA_OPERATOR_OPEN;
  try {
    const res = await tripwireCheckJob({
      ctx,
      day: "2026-11-24",
      now: new Date("2026-11-24T06:55:00Z"),
      signal: new AbortController().signal,
      state: undefined,
      manual: false,
    });
    assert.deepEqual(res.messages, []);
    assert.match(res.note ?? "", /没有已启用/);

    const token = "t".repeat(32);
    const server = createApiServer(ctx, { token });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    try {
      const rGet = await fetch(`http://127.0.0.1:${port}/view/tripwires`, {
        headers: { Authorization: `Bearer ${token}`, "X-Real-IP": "203.0.113.9" },
      });
      assert.equal(rGet.status, 403);
      const rPost = await fetch(`http://127.0.0.1:${port}/view/tripwires`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Real-IP": "203.0.113.9" },
        body: JSON.stringify({ action: "evaluate" }),
      });
      assert.equal(rPost.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevOpen !== undefined) process.env.VRA_OPERATOR_OPEN = prevOpen;
    cleanup();
  }
});
