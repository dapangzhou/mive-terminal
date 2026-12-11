/**
 * 后台面板增强：服务端快照缓存 + 运维巡检新鲜度。
 * 缓存：30s 内同 days 命中、跨 days 隔离、clear 复位、并发合并为同一次聚合。
 * 巡检：过期 / 备份 / 证书告警为纯函数 opsObservations，读不到的项不告警。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import {
  collectAdminDashboard, collectAdminDashboardCached, clearAdminDashboardCache,
  opsObservations, OPS_STALE, OPS_CERT_WARN_DAYS, OPS_CERT_CRITICAL_DAYS,
  type OpsFreshness,
} from "../src/admin_dashboard.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-admin-ops-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

function ops(over: Partial<OpsFreshness> = {}): OpsFreshness {
  return {
    available: true,
    reports: [
      { key: "global-news", label: "全球新闻", latest_at: "2026-11-14T00:00:00Z", age_hours: 10, stale_after_hours: OPS_STALE.report },
      { key: "astock", label: "A股盘中", latest_at: null, age_hours: null, stale_after_hours: OPS_STALE.report, remote: true },
    ],
    xuanxue: { latest_at: "2026-11-14T00:00:00Z", age_hours: 5, stale_after_hours: OPS_STALE.xuanxue },
    backups: { latest_at: "2026-11-13T00:00:00Z", age_hours: 24, count: 3, stale_after_hours: OPS_STALE.backup },
    cert: { available: true, not_after: "2027-02-01T00:00:00Z", days_left: 80 },
    ...over,
  };
}

test("巡检:一切新鲜时不产生告警", () => {
  assert.deepEqual(opsObservations(ops()), []);
});

test("巡检:报告过期告警,远端与读不到的不告警", () => {
  const o = ops();
  o.reports[0]!.age_hours = OPS_STALE.report + 5;
  const codes = opsObservations(o).map((x) => x.code);
  assert.deepEqual(codes, ["ops_report_stale"]);
  // remote(astock) 与 null 不告警:上面 reports[1] 是 remote+null,未产生额外告警
});

test("巡检:卜卦刷新过期告警(阈值含周末)", () => {
  const o = ops();
  o.xuanxue.age_hours = OPS_STALE.xuanxue + 1;
  assert.deepEqual(opsObservations(o).map((x) => x.code), ["ops_xuanxue_stale"]);
});

test("巡检:无备份=info,备份久未更新=warn", () => {
  assert.deepEqual(opsObservations(ops({ backups: { latest_at: null, age_hours: null, count: 0, stale_after_hours: OPS_STALE.backup } })).map((x) => [x.code, x.level]), [["ops_backup_none", "info"]]);
  const o = ops();
  o.backups.age_hours = OPS_STALE.backup + 24;
  assert.deepEqual(opsObservations(o).map((x) => [x.code, x.level]), [["ops_backup_stale", "warn"]]);
});

test("巡检:证书临期 warn / 紧急 critical / 读不到不告警", () => {
  const warn = ops(); warn.cert.days_left = OPS_CERT_WARN_DAYS;
  assert.deepEqual(opsObservations(warn).map((x) => [x.code, x.level]), [["ops_cert_expiring", "warn"]]);
  const crit = ops(); crit.cert.days_left = OPS_CERT_CRITICAL_DAYS;
  assert.deepEqual(opsObservations(crit).map((x) => [x.code, x.level]), [["ops_cert_expiring", "critical"]]);
  const none = ops(); none.cert = { available: false, not_after: null, days_left: null };
  assert.deepEqual(opsObservations(none), []);
});

test("collect 返回 ops 与 cache 字段,四个报告家族且 astock 标远端", async () => {
  const { ctx, cleanup } = tmpCtx();
  try {
    const d = await collectAdminDashboard(ctx, { days: 7 });
    assert.equal(d.cache.cached, false);
    assert.ok(d.ops.available);
    assert.deepEqual(d.ops.reports.map((r) => r.key), ["global-news", "radar", "close-review", "astock"]);
    assert.equal(d.ops.reports.find((r) => r.key === "astock")?.remote, true);
    assert.equal(d.ops.reports.find((r) => r.key === "astock")?.latest_at, null);
  } finally { cleanup(); }
});

test("快照缓存:同 days 命中、跨 days 隔离、clear 复位", async () => {
  clearAdminDashboardCache();
  const { ctx, cleanup } = tmpCtx();
  try {
    const a = await collectAdminDashboardCached(ctx, { days: 7 });
    assert.equal(a.cache.cached, false);
    const b = await collectAdminDashboardCached(ctx, { days: 7 });
    assert.equal(b.cache.cached, true);
    assert.equal(b.generated_at, a.generated_at, "命中应返回同一快照");
    assert.ok(b.cache.age_sec >= 0 && b.cache.ttl_sec > 0);
    const c = await collectAdminDashboardCached(ctx, { days: 1 });
    assert.equal(c.cache.cached, false, "不同 days 不共享快照");
    clearAdminDashboardCache();
    const e = await collectAdminDashboardCached(ctx, { days: 7 });
    assert.equal(e.cache.cached, false, "clear 后重新聚合");
  } finally { cleanup(); clearAdminDashboardCache(); }
});

test("快照缓存:并发请求合并为同一次聚合", async () => {
  clearAdminDashboardCache();
  const { ctx, cleanup } = tmpCtx();
  try {
    const [x, y] = await Promise.all([
      collectAdminDashboardCached(ctx, { days: 7 }),
      collectAdminDashboardCached(ctx, { days: 7 }),
    ]);
    assert.equal(x.generated_at, y.generated_at, "并发应共享同一次聚合结果");
  } finally { cleanup(); clearAdminDashboardCache(); }
});