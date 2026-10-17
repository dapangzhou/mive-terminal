/**
 * 取数额度护栏(问财这类"按外部账号计额度"的端点)。
 *
 * 🔴 要守的三条:
 *   ① 只挡**公开**(经反代、带 X-Real-IP)的请求 —— 本机直连(运维 / 脚本)不受限;
 *   ② 只挡**列出的端点**(默认问财两个),别的端点一律照常;
 *   ③ 只在**真取**时计数:快照命中不占上游额度,失败(failed,多半是没配 Key / 401)也不计。
 * 计数按日、按 IP + 全站,落盘一份独立日志(与 AI 用量分开,免得互相污染),重启从日志重建。
 *
 * 🔴 2026-10-16 全检一遗留项:护栏**下沉到 service.fetchEndpoint** —— /fetch、/page/*、/view/*
 *    三个公开入口在同一处过检(拦在路由层会被后两个绕过);顺带纠正:快照命中连**拒绝**都不该有
 *    (旧实现在路由层先挡,超限时连缓存好的答案也给 429)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import { createApiServer } from "../src/api.ts";
import { currentPlugin, type PageQueryDef } from "../src/plugin.ts";
import type { EndpointDef } from "../src/registry.ts";
import { ServiceError, effectiveArgsFor, fetchEndpoint, type ServiceContext } from "../src/service.ts";
import { snapshotKey, writeSnapshot } from "../src/snapshot.ts";
import { meteredEndpoints, meteredGuard, meteredLimits, recordMeteredFetch } from "../src/usage_guard.ts";
import { registerView } from "../src/views.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "m".repeat(32);

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-metered-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

test("默认挡的是问财两个端点;限额默认每 IP 30 / 全站 80(压在账号额度 ~100 之下),可用环境变量覆盖且 0 = 不限", () => {
  const cur = { ...process.env };
  try {
    for (const k of ["VRA_METERED_FETCH_ENDPOINTS", "VRA_METERED_FETCH_PER_IP_DAILY", "VRA_METERED_FETCH_TOTAL_DAILY"]) delete process.env[k];
    assert.deepEqual([...meteredEndpoints()].sort(), ["iwencai_query", "iwencai_search"]);
    assert.deepEqual(meteredLimits(), { perIp: 30, total: 80 });
    process.env.VRA_METERED_FETCH_ENDPOINTS = "a_endpoint,b_endpoint";
    assert.deepEqual([...meteredEndpoints()].sort(), ["a_endpoint", "b_endpoint"]);
    process.env.VRA_METERED_FETCH_PER_IP_DAILY = "5";
    process.env.VRA_METERED_FETCH_TOTAL_DAILY = "0";
    assert.deepEqual(meteredLimits(), { perIp: 5, total: 0 }, "0 = 不限(不是被当成没配)");
    process.env.VRA_METERED_FETCH_PER_IP_DAILY = "  ";
    assert.equal(meteredLimits().perIp, 30, "空值回退默认,不当成 0");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in cur)) delete process.env[k];
    Object.assign(process.env, cur);
  }
});

test("护栏:每 IP 超限与全站超限各给一条人话(说自己,不说别人);未列端点与未超限都放行", () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    process.env.VRA_METERED_FETCH_ENDPOINTS = "iwencai_query";
    process.env.VRA_METERED_FETCH_PER_IP_DAILY = "2";
    process.env.VRA_METERED_FETCH_TOTAL_DAILY = "3";
    assert.equal(meteredGuard(t.ctx.dataRoot, "1.2.3.4", "iwencai_query").ok, true);
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "iwencai_query", { status: "ok" });
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "iwencai_query", { status: "ok" });
    const v = meteredGuard(t.ctx.dataRoot, "1.2.3.4", "iwencai_query");
    assert.equal(v.ok, false);
    assert.equal(v.code, 429);
    assert.match(v.message ?? "", /本 IP 今天/);
    assert.match(v.message ?? "", /明天自动恢复/);
    assert.doesNotMatch(v.message ?? "", /全站/, "说自己超限时不该提全站额度");
    // 另一个 IP 还没到 —— 但它一到就把全站(3)顶掉
    assert.equal(meteredGuard(t.ctx.dataRoot, "5.6.7.8", "iwencai_query").ok, true);
    recordMeteredFetch(t.ctx.dataRoot, "5.6.7.8", "iwencai_query", { status: "ok" });
    const v2 = meteredGuard(t.ctx.dataRoot, "9.9.9.9", "iwencai_query");
    assert.equal(v2.ok, false);
    assert.match(v2.message ?? "", /全站上限/);
    assert.match(v2.message ?? "", /本机直连/);
    // 没列出的端点:这条护栏不管它
    assert.equal(meteredGuard(t.ctx.dataRoot, "1.2.3.4", "em_market_trend").ok, true);
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("计数落盘、重启重建:新进程(清掉内存)按日志继续算额度", () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    process.env.VRA_METERED_FETCH_PER_IP_DAILY = "1";
    recordMeteredFetch(t.ctx.dataRoot, "1.1.1.1", "iwencai_query", { status: "ok" });
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const log = path.join(t.ctx.dataRoot, "usage", `fetch-metered-${day}.log`);
    assert.ok(fs.existsSync(log), "要落盘到 usage/fetch-metered-<日>.log");
    const line = JSON.parse(fs.readFileSync(log, "utf8").trim()) as { ip: string; endpoint: string };
    assert.equal(line.ip, "1.1.1.1");
    assert.equal(line.endpoint, "iwencai_query");
    assert.equal(meteredGuard(t.ctx.dataRoot, "1.1.1.1", "iwencai_query").ok, false, "同一天再算就该超限");
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

async function withApi(ctx: ServiceContext, fn: (call: (body: unknown, realIp?: string) => Promise<Response>,
                                                       callView: (id: string, realIp?: string) => Promise<Response>,
                                                       callPage: (name: string, realIp?: string) => Promise<Response>) => Promise<void>): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const head = (realIp?: string) => ({ Authorization: `Bearer ${TOKEN}`, ...(realIp ? { "X-Real-IP": realIp } : {}) });
  const call = (body: unknown, realIp?: string) => fetch(`${base}/fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...head(realIp) },
    body: JSON.stringify(body),
  });
  const callView = (id: string, realIp?: string) => fetch(`${base}/view/${id}`, { headers: head(realIp) });
  const callPage = (name: string, realIp?: string) => fetch(`${base}/page/${name}`, { headers: head(realIp) });
  try { await fn(call, callView, callPage); } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test("接口层:公开请求超限 → 429 带人话;本机直连(无 X-Real-IP)照常走取数路径", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    process.env.VRA_METERED_FETCH_ENDPOINTS = "iwencai_query";
    process.env.VRA_METERED_FETCH_PER_IP_DAILY = "1";
    process.env.VRA_METERED_FETCH_TOTAL_DAILY = "99";
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "iwencai_query", { status: "ok" });
    await withApi(t.ctx, async (call) => {
      const pub = await call({ endpoint: "iwencai_query", args: { query: "x" } }, "1.2.3.4");
      assert.equal(pub.status, 429);
      const body = await pub.json() as { error: string; message: string };
      assert.equal(body.error, "fetch_quota_ip");
      assert.match(body.message, /明天自动恢复/);
      // 本机直连不受限:它会真的去取数(测试环境没配 Key ⇒ failed 信封),但**不是** 429
      const local = await call({ endpoint: "iwencai_query", args: { query: "x" } });
      assert.notEqual(local.status, 429, "本机直连不该被取数额度挡下");
      assert.equal((await local.json() as { envelope?: { status?: string } }).envelope?.status, "failed", "没配 Key 时如实失败");
    });
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

/** 一个"根本起不来"的解释器:护栏若在真取**之后**才判,错误就会是 spawn_failed 而不是额度错 */
const DEAD_PY = "/nonexistent-python-for-quota-test";

const GUARD_ENV = (eps: string) => {
  process.env.VRA_METERED_FETCH_ENDPOINTS = eps;
  process.env.VRA_METERED_FETCH_PER_IP_DAILY = "1";
  process.env.VRA_METERED_FETCH_TOTAL_DAILY = "99";
};

test("护栏下沉到 fetchEndpoint:公开来源超限当场拒(取数进程根本不会起),本机直连不受限", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    GUARD_ENV("fetch_trade_calendar");
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "fetch_trade_calendar", { status: "ok" });
    const dead = { ...t.ctx, python: DEAD_PY };
    // 公开来源(X-Real-IP 传来的 publicIp):超限 → 服务层直接拒,不会去起取数进程
    await assert.rejects(
      () => fetchEndpoint({ ...dead, publicIp: "1.2.3.4" }, { endpoint: "fetch_trade_calendar", symbol: "300308" }),
      (e: unknown) => e instanceof ServiceError && e.code === "fetch_quota_ip" && /明天自动恢复/.test((e as Error).message),
    );
    // 本机直连(没有 publicIp):不被额度挡 —— 它真去起进程了(解释器不存在 ⇒ 如实报 spawn_failed)
    await assert.rejects(
      () => fetchEndpoint(dead, { endpoint: "fetch_trade_calendar", symbol: "300308" }),
      (e: unknown) => e instanceof ServiceError && e.code === "spawn_failed",
    );
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("快照命中不再被拒:超限时缓存好的答案照常给(没打到上游,就不该按额度拦)", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    GUARD_ENV("cls_telegraph");
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "cls_telegraph", { status: "ok" });
    // 直接写一份合法快照(不经过真取;真取在这里只会 spawn_failed)。
    // 🔴 键要按**有效参数**(注册表默认值也在内)算 —— 与 fetchEndpoint 用同一个合并函数,手抄会漂移。
    const epDef = (JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "registry.json"), "utf8")) as { endpoints: EndpointDef[] })
      .endpoints.find((e) => e.id === "cls_telegraph");
    assert.ok(epDef, "registry 里要有 cls_telegraph");
    const key = snapshotKey("cls_telegraph", "", effectiveArgsFor(epDef, {}));
    const wrote = writeSnapshot(t.ctx.dataRoot, key, { endpoint: "cls_telegraph", symbol: "" },
      { envelope: { status: "ok", evidence: [{ id: "e1", field: "v", value: 1, source: "test" }] }, exit_code: 0, out_dir: "mcp/test/fetch", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: new Date().toISOString() },
      () => true);
    assert.ok(wrote, "测试前提:快照要写得进去");
    const r = await fetchEndpoint({ ...t.ctx, python: DEAD_PY, publicIp: "1.2.3.4" }, { endpoint: "cls_telegraph" });
    assert.equal(r.cached, true, "超限也只该拦真取;快照命中照常返回");
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("view 公开入口也过检:探针视图 → 公开超限 429,本机直连走到取数(不被额度挡)", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    // 垂类视图是运行期注册的:注册一个只取一次的探针,专门验证 /view 路由把公开来源传进服务层
    registerView({ id: "quota_probe", label: "额度探针(只测试用)", run: async (ctx) => {
      const r = await fetchEndpoint(ctx, { endpoint: "cls_telegraph" });
      return { status: String((r.envelope as { status?: unknown })?.status ?? ""), cached: r.cached === true };
    } });
    GUARD_ENV("cls_telegraph");
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "cls_telegraph", { status: "ok" });
    const ctx = { ...t.ctx, python: DEAD_PY };
    await withApi(ctx, async (call, callView) => {
      const pub = await callView("quota_probe", "1.2.3.4");
      assert.equal(pub.status, 429, "公开请求经 /view 真取被计额端点时要在服务层被拒");
      assert.equal((await pub.json() as { error: string }).error, "fetch_quota_ip");
      // 本机直连不受限:它真的去取数了(解释器不存在 ⇒ 走到 spawn 失败,而不是 429)
      const local = await callView("quota_probe");
      assert.notEqual(local.status, 429, "本机直连不该被取数额度挡下");
      assert.equal((await local.json() as { error: string }).error, "spawn_failed");
    });
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

/** 慢取数器:睡够时间,让"在飞的同键取数"有窗口可搭 */
function slowPy(dir: string, seconds: number): string {
  const p = path.join(dir, `slow_${seconds}.py`);
  fs.writeFileSync(p, `#!/usr/bin/env python3\nimport json, time\ntime.sleep(${seconds})\nprint(json.dumps(${JSON.stringify({ status: "ok", evidence: [{ id: "e1", field: "v", value: 1, source: "stub" }] })}))\n`, { mode: 0o755 });
  return p;
}

test("🔴 跟跑者也要过额度检查:公开请求搭上本机发起的同键在飞取数,不许凭此绕开(2026-10-17)", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    GUARD_ENV("cls_telegraph");
    const slow = slowPy(t.ctx.dataRoot, 1.2);
    // 本机直连先发起(在飞请求由它占着);fetchEndpoint 返回前就已登记在飞表
    const first = fetchEndpoint({ ...t.ctx, python: slow }, { endpoint: "cls_telegraph" });
    // 掐着点让"已超限的公开 IP"来搭这趟车 —— 修前它会 join 在飞请求、直接拿到数据
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", "cls_telegraph", { status: "ok" });
    await assert.rejects(
      () => fetchEndpoint({ ...t.ctx, python: slow, publicIp: "1.2.3.4" }, { endpoint: "cls_telegraph" }),
      (e: unknown) => e instanceof ServiceError && e.code === "fetch_quota_ip",
      "超限的公开请求即使能搭上在飞请求,也要按额度拒",
    );
    // 对照:没超限的公开 IP 照常搭上同一份在飞结果(修完不能把共享这条路弄坏)
    const rider = await fetchEndpoint({ ...t.ctx, python: slow, publicIp: "5.6.7.8" }, { endpoint: "cls_telegraph" });
    assert.equal(String((rider.envelope as { status?: unknown }).status), "ok", "没超限的跟跑者照常拿结果");
    assert.equal((await first).cached, false, "发起者那次是真取");
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("page 公开入口也过检:把该页全部端点都列为计额端点,公开超限 → 每块如实失败、零取数进程", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    const pages: Record<string, PageQueryDef> = currentPlugin().pageQueries ?? {};
    const name = Object.keys(pages)[0];
    assert.ok(name, "垂类至少声明了一屏");
    const eps = new Set<string>();
    const ctxDef = currentPlugin().pageContext;
    if (ctxDef) eps.add(ctxDef.endpoint);
    for (const b of pages[name]!.blocks) { eps.add(b.endpoint); if (b.fallback) eps.add(b.fallback.endpoint); }
    GUARD_ENV([...eps].join(","));
    recordMeteredFetch(t.ctx.dataRoot, "1.2.3.4", [...eps][0]!, { status: "ok" });
    const ctx = { ...t.ctx, python: DEAD_PY };
    await withApi(ctx, async (call, callView, callPage) => {
      const r = await callPage(name, "1.2.3.4");
      assert.equal(r.status, 200, "页面照常渲染(块级如实失败),不该整屏 500");
      const body = await r.json() as { blocks: { status: string; error?: string }[] };
      assert.ok(body.blocks.length > 0, "这一屏有块");
      assert.ok(body.blocks.every((b) => b.status === "missing"), `每块都该如实失败:${JSON.stringify(body.blocks.map((b) => [b.status, b.error]))}`);
      assert.ok(body.blocks.some((b) => /上限/.test(b.error ?? "")), "至少一块如实说出「取数额度上限」");
      // 零取数进程:解释器不存在,只要有任何一次真取,错误里就会是 spawn 失败
      assert.ok(body.blocks.every((b) => !/取数进程失败|spawn/.test(b.error ?? "")), "不该有任何一次真的起了取数进程");
    });
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});
