/**
 * 管理员后台数据面板：日志解析 / AI 用量 / 运行与内容统计 / 管理员闸门。
 *
 * 🔴 为什么要有这组：
 *   ① nginx 按 +0800 写日期，按 UTC 切日会把 00:00-08:00 的访问算到前一天；
 *   ② 页面进程给所有 /api/* 注入同一枚 Bearer，后台面板若只认 Bearer 就等于公开；
 *   ③ 面板要显示完整访客 IP，所以它必须是**管理员 cookie 专属**，匿名 403 且不回吐任何数据。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import { createApiServer } from "../src/api.ts";
import { collectAdminDashboard, parseAccessLine } from "../src/admin_dashboard.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "a".repeat(32);
const NOW = new Date("2026-10-31T18:00:00+08:00");

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-admin-dash-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

function write(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const ACCESS = [
  '1.2.3.4 - - [31/Oct/2026:09:00:00 +0800] "GET / HTTP/2.0" 200 1000 "-" "Mozilla/5.0 (Macintosh) Chrome/156.0.0.0 Safari/537.36"',
  '1.2.3.4 - - [31/Oct/2026:09:01:00 +0800] "GET /api/page/review?days=3 HTTP/2.0" 200 5000 "-" "Mozilla/5.0 (Macintosh) Chrome/156.0.0.0 Safari/537.36"',
  '5.6.7.8 - - [31/Oct/2026:08:00:00 +0800] "GET /api/notify HTTP/2.0" 200 3269 "https://mive.top/" "Mozilla/5.0 (Macintosh) Chrome/156.0.0.0 Safari/537.36"',
  '9.9.9.9 - - [30/Oct/2026:23:30:00 +0800] "GET /login HTTP/2.0" 200 800 "-" "Mozilla/5.0 (Macintosh) Chrome/156.0.0.0 Safari/537.36"',
  '66.249.66.1 - - [31/Oct/2026:07:00:00 +0800] "GET /robots.txt HTTP/2.0" 200 50 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"',
].join("\n");

/** API 用例走真实时钟:夹具日期必须落在 +0800 的「今天」,否则随日子推移滑出 days=7 窗口
 *  (时间炸弹,2026-11-14 实测红)。纯解析/聚合用例仍用固定 ACCESS + 固定 NOW,不受真实日期影响。 */
function accessLogForApiTest(): string {
  const bj = new Date(Date.now() + 8 * 3_600_000);
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][bj.getUTCMonth()]!;
  const stamp = `${String(bj.getUTCDate()).padStart(2, "0")}/${mon}/${bj.getUTCFullYear()}`;
  const ua = "Mozilla/5.0 (Macintosh) Chrome/156.0.0.0 Safari/537.36";
  return [
    `1.2.3.4 - - [${stamp}:00:30:00 +0800] "GET / HTTP/2.0" 200 1000 "-" "${ua}"`,
    `1.2.3.4 - - [${stamp}:00:31:00 +0800] "GET /api/page/review?days=3 HTTP/2.0" 200 5000 "-" "${ua}"`,
    `5.6.7.8 - - [${stamp}:00:32:00 +0800] "GET /api/notify HTTP/2.0" 200 3269 "https://mive.top/" "${ua}"`,
  ].join("\n");
}

test("nginx 日志：+0800 切日、去查询串、识别 API / 机器人与坏行", async () => {
  const hit = parseAccessLine(ACCESS.split("\n")[1]!)!;
  assert.equal(hit.ip, "1.2.3.4");
  assert.equal(hit.day, "2026-10-31");
  assert.equal(hit.method, "GET");
  assert.equal(hit.path, "/api/page/review");
  assert.equal(hit.status, 200);
  assert.equal(hit.api, true);
  assert.equal(hit.bytes, 5000);

  // 北京时间 00:30 在 UTC 还是前一天 —— 必须按 +08 落到 10-31
  const early = parseAccessLine('1.2.3.4 - - [31/Oct/2026:00:30:00 +0800] "GET / HTTP/2.0" 200 1 "-" "-"')!;
  assert.equal(early.day, "2026-10-31");

  const ipv6 = parseAccessLine('240d:c000:f05f:8b00:a032:c76c:a42c:0 - - [31/Oct/2026:09:00:00 +0800] "GET /ai HTTP/1.1" 200 2 "-" "curl/8.0"')!;
  assert.equal(ipv6.ip, "240d:c000:f05f:8b00:a032:c76c:a42c:0");
  assert.equal(ipv6.bot, "curl");

  const bot = parseAccessLine(ACCESS.split("\n")[4]!)!;
  assert.equal(bot.bot, "googlebot");
  assert.equal(parseAccessLine("garbage"), null);
});

test("聚合：人类流量按天/按 IP 统计，机器人单列；AI 被拒次数只留痕不计调用", async () => {
  const t = tmpCtx();
  try {
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, ACCESS);
    write(path.join(t.ctx.dataRoot, "usage", "ai-usage-2026-10-31.log"), [
      '{"at":"2026-10-31T01:00:00.000Z","ip":"1.2.3.4","route":"/chat","status":200,"ms":1200}',
      '{"at":"2026-10-31T02:00:00.000Z","ip":"5.6.7.8","route":"/chat","status":200,"ms":800}',
      '{"at":"2026-10-31T03:00:00.000Z","ip":"6.6.6.6","route":"/research","status":429,"ms":2,"rejected":true}',
    ].join("\n") + "\n");
    write(path.join(t.ctx.dataRoot, "usage", "ai-usage-2026-10-30.log"),
      '{"at":"2026-10-30T04:00:00.000Z","ip":"1.2.3.4","route":"/debate","status":200,"ms":5000}\n');
    write(path.join(t.ctx.dataRoot, "runs", "run1", "manifest.json"), JSON.stringify({
      run_id: "20261027151928.-300124-936dc4bc",
      symbol: "300124",
      started_at: "2026-10-27T23:19:29.839+08:00",
      finished_at: "2026-10-27T23:50:00.000+08:00",
      status: "complete",
      engine_version: "direct-api/opencode-go/deepseek-v4.1-flash",
      model: "deepseek-v4.1-flash",
      stages: [
        { stage: "profile", status: "complete", attempts: 1 },
        { stage: "financials", status: "incomplete", attempts: 2 },
      ],
    }));
    write(path.join(t.ctx.dataRoot, "runs", "run1", "report.md"), "# 报告\n");
    write(path.join(t.ctx.dataRoot, "chat-web", "a.json"), "{}");
    write(path.join(t.ctx.dataRoot, "chat-web", "b.json"), "{}");
    write(path.join(t.ctx.dataRoot, "mcp", "2026-10-31", "x.json"), "12345");
    write(path.join(t.ctx.dataRoot, "notify", "inbox.json"), JSON.stringify({
      version: 1,
      items: [
        { id: "n1", at: "2026-10-31T09:00:00.000Z", title: "新提醒" },
        { id: "n2", at: "2026-10-29T09:00:00.000Z", title: "旧提醒" },
      ],
    }));
    write(path.join(t.ctx.dataRoot, "knowledge", "manifest.json"), JSON.stringify({
      schema_version: 1,
      companies: { "XX:002466": { dir: "XX_002466" }, "XX:300124": { dir: "XX_300124" } },
    }));
    write(path.join(t.ctx.dataRoot, "ledger", "watch.json"), JSON.stringify({ records: [{ id: "w1" }, { id: "w2" }] }));
    write(path.join(t.ctx.dataRoot, "ledger", "position.json"), JSON.stringify({ records: [] }));

    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });

    assert.equal(d.traffic.available, true);
    assert.equal(d.traffic.daily.length, 7);
    const today = d.traffic.daily.at(-1)!;
    assert.equal(today.date, "2026-10-31");
    assert.equal(today.page_views, 1, "只有首页是成功页面浏览；API 不再混进 PV");
    assert.equal(today.page_requests, 1);
    assert.equal(today.api_requests, 2);
    assert.equal(today.requests, 3);
    assert.equal(today.bot_requests, 1, "googlebot 不该算进人类访问量");
    assert.equal(today.uv, 1);
    assert.equal(d.traffic.daily.at(-2)!.page_views, 1, "昨天的 /login 也是页面浏览");
    assert.equal(d.traffic.unique_ips, 2, "窗口内看过页面的 IP");
    assert.equal(d.traffic.active_ips, 3);
    assert.equal(d.traffic.bots[0]?.name, "googlebot");
    assert.equal(d.traffic.ips.items[0]?.ip, "1.2.3.4");
    assert.equal(d.traffic.top_pages[0]?.path, "/", "热门页面只收页面请求");
    assert.ok(!d.traffic.top_pages.some((p) => p.path.startsWith("/api/")), "API 不该出现在热门页面里");
    assert.equal(d.traffic.top_api.length, 2);
    assert.equal(d.traffic.latency.coverage, 0, "这组 fixture 是旧格式，没有耗时字段");

    assert.equal(d.ai.today.calls, 2);
    assert.equal(d.ai.today.users, 2);
    assert.equal(d.ai.today.rejected, 1);
    assert.equal(d.ai.totals.calls, 3);
    assert.equal(d.ai.totals.errors, 0);
    assert.equal(d.ai.avg_ms, 2333, "只按真实调用算：1200/800/5000");
    assert.equal(d.ai.error_rate, 0);
    assert.equal(d.ai.by_route.find((r) => r.route === "/chat")?.calls, 2);
    assert.equal(d.ai.top_ips.find((r) => r.ip === "1.2.3.4")?.calls, 2);

    assert.deepEqual(d.research.runs, { total: 1, complete: 1, failed: 0, incomplete: 0, last_7d: 1 });
    assert.equal(d.research.completion_rate, 1);
    assert.equal(d.research.durations.p50_sec, 1830);
    assert.equal(d.research.recent[0]?.run_id, "20261027151928.-300124-936dc4bc");
    assert.equal(d.research.recent[0]?.stages_done, 1);
    assert.equal(d.research.recent[0]?.duration_sec, 1830);
    assert.equal(d.research.engines[0]?.engine, "direct-api/opencode-go/deepseek-v4.1-flash");

    assert.equal(d.content.reports, 1, "研究运行产出的 report.md 也要计入内容产出");
    assert.equal(d.content.chat_web, 2);
    assert.equal(d.content.mcp_files, 1);
    assert.equal(d.content.notify.total, 2);
    assert.equal(d.content.notify.last_24h, 1);
    assert.equal(d.content.knowledge_companies, 2);
    assert.equal(d.content.ledger.find((l) => l.kind === "watch")?.count, 2);

    assert.ok(d.system.mem_total_mb > 0);
    assert.ok(d.system.cpu_count >= 1);
  } finally {
    t.cleanup();
  }
});

type Call = (p: string, extra?: Record<string, string>) => Promise<Response>;

async function withApi(ctx: ServiceContext, fn: (call: Call) => Promise<void>): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const call: Call = (p, extra) => fetch(`${base}${p}`, { headers: { Authorization: `Bearer ${TOKEN}`, ...(extra ?? {}) } });
  try { await fn(call); } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test("后台数据接口：匿名（即使代理注入了 Bearer）403，管理员 cookie 200，且 403 不回吐任何 IP", async () => {
  const t = tmpCtx();
  const before = { ng: process.env.VRA_NGINX_ACCESS_LOG };
  try {
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, accessLogForApiTest());
    process.env.VRA_NGINX_ACCESS_LOG = log;
    await withApi(t.ctx, async (call) => {
      const pub = await call("/admin/dashboard?days=7", { "X-Real-IP": "203.0.113.9" });
      assert.equal(pub.status, 403);
      const denied = await pub.text();
      assert.match(denied, /operator_only/);
      assert.doesNotMatch(denied, /1\.2\.3\.4/, "拒绝时不能带出访客 IP");

      const admin = await call("/admin/dashboard?days=7", { "X-Real-IP": "203.0.113.9", Cookie: `vra_token=${TOKEN}` });
      assert.equal(admin.status, 200);
      const body = await admin.json() as { days: number; traffic: { ips: { items: { ip: string }[] } }; ai: { totals: { calls: number } } };
      assert.equal(body.days, 7);
      assert.equal(body.traffic.ips.items[0]?.ip, "1.2.3.4", "管理员看到完整 IP");
      assert.equal(body.ai.totals.calls, 0);

      // 本机直连（运维 / 脚本没有 X-Real-IP）照常可用
      const local = await call("/admin/dashboard");
      assert.equal(local.status, 200);
    });
  } finally {
    if (before.ng === undefined) delete process.env.VRA_NGINX_ACCESS_LOG;
    else process.env.VRA_NGINX_ACCESS_LOG = before.ng;
    t.cleanup();
  }
});
