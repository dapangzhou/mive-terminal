/**
 * 后台数据面板·可观测性专项（2026-10-31）。
 *
 * 这组钉住四件事：
 *   ① **口径准**：页面浏览只算成功页面请求，API / 静态资源 / 机器人各自单列，UV 只按"看过页面"的 IP 去重；
 *   ② **看得见长尾**：延迟给 p50 / p95 / max，而不是一个平均值；nginx 耗时字段缺失时如实标覆盖率；
 *   ③ **有多元维度**：来源拆分（外链/站内/直接）、设备/浏览器/系统、时段分布、API 端点错误与延迟；
 *   ④ **数据质量自己说话**：日志坏行、日志新鲜度、AI 账本坏行、内容扫描耗时与缓存状态，以及确定性异常提示。
 *
 * 🔴 注意：这里的 fixture 同时包含**带耗时**的新格式行与**不带耗时**的旧格式行 —— 线上轮转日志两种都有，
 *    解析器必须都认，旧行只是延迟为 null，不能整行被当成坏行。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import { collectAdminDashboard, defaultAccessLogs, normalizeApiPath, parseAccessLine, percentile } from "../src/admin_dashboard.ts";
import type { GeoLookup } from "../src/geoip.ts";
import { aiLimits } from "../src/usage_guard.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NOW = new Date("2026-10-31T18:00:00+08:00");

const CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";
const EDGE_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.0.0";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

/** 新格式：combined + `$request_time $upstream_response_time`。 */
function line(ip: string, when: string, req: string, status: number, bytes: number, ref: string, ua: string, rt = "-", up = "-"): string {
  return `${ip} - - [${when}] "${req}" ${status} ${bytes} "${ref}" "${ua}" ${rt} ${up}`;
}

const TODAY = [
  line("1.2.3.4", "31/Oct/2026:09:00:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.100"),
  line("1.2.3.4", "31/Oct/2026:09:05:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.090"),
  line("1.2.3.4", "31/Oct/2026:09:01:00 +0800", "GET /api/page/review?days=3 HTTP/2.0", 200, 5000, "-", CHROME_MAC, "0.420", "0.410"),
  line("5.6.7.8", "31/Oct/2026:08:00:00 +0800", "GET /api/notify HTTP/2.0", 200, 3269, "https://mive.top/", CHROME_MAC, "0.250", "0.240"),
  line("6.6.6.6", "31/Oct/2026:10:00:00 +0800", "GET /api/runs/20261027151928.-300124-936dc4bc/report HTTP/2.0", 500, 200, "-", EDGE_WIN, "0.780", "0.700"),
  line("7.7.7.7", "31/Oct/2026:10:01:00 +0800", "GET /api/runs/abc123/report HTTP/2.0", 401, 100, "-", EDGE_WIN, "0.030", "0.020"),
  line("8.8.8.8", "31/Oct/2026:11:00:00 +0800", "GET /login HTTP/2.0", 404, 700, "https://mive.top/login", EDGE_WIN, "0.040"),
  line("9.9.9.9", "31/Oct/2026:12:00:00 +0800", "GET /admin HTTP/2.0", 200, 900, "https://www.google.com/search?q=mive", SAFARI_IPHONE, "0.200"),
  line("66.249.66.1", "31/Oct/2026:07:00:00 +0800", "GET /robots.txt HTTP/2.0", 200, 50, "-", GOOGLEBOT, "0.010"),
  line("66.249.66.2", "31/Oct/2026:07:10:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", GOOGLEBOT, "0.020"),
  line("10.0.0.1", "31/Oct/2026:13:00:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", "-", "0.030"),
  line("5.6.7.8", "31/Oct/2026:08:00:30 +0800", "GET /favicon.ico HTTP/2.0", 200, 100, "https://mive.top/", CHROME_MAC, "0.002"),
  line("5.6.7.8", "31/Oct/2026:08:00:31 +0800", "GET /assets/index-abc.js HTTP/2.0", 200, 100, "https://mive.top/", CHROME_MAC, "0.003"),
];

const YESTERDAY = [
  line("3.3.3.3", "30/Oct/2026:15:00:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.120"),
  // 旧格式（没有耗时字段）：线上轮转日志里大量存在，必须照常解析、只是延迟为 null。
  '2.2.2.2 - - [30/Oct/2026:15:30:00 +0800] "GET /api/notify HTTP/2.0" 200 3269 "-" "' + CHROME_MAC + '"',
];

const PREVIOUS = [
  line("4.4.4.4", "24/Oct/2026:15:00:00 +0800", "GET /radar HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.110"),
];

const ACCESS = [...TODAY, ...YESTERDAY, ...PREVIOUS, "this is not a log line"].join("\n") + "\n";

const AI_TODAY = [
  '{"at":"2026-10-31T01:00:00.000Z","ip":"1.2.3.4","route":"/chat","status":200,"ms":1200}',
  '{"at":"2026-10-31T02:00:00.000Z","ip":"5.6.7.8","route":"/chat","status":200,"ms":800}',
  '{"at":"2026-10-31T03:00:00.000Z","ip":"6.6.6.6","route":"/research","status":429,"ms":2,"rejected":true}',
  '{"at":"2026-10-31T04:00:00.000Z","ip":"1.2.3.4","route":"/debate","status":500,"ms":5000}',
  '{"at":"2026-10-31T05:00:00.000Z","ip":"1.2.3.4","route":"/translate-headlines","status":200,"ms":300}',
  '{"naughty"',
].join("\n") + "\n";

const AI_YESTERDAY = '{"at":"2026-10-30T04:00:00.000Z","ip":"1.2.3.4","route":"/debate","status":200,"ms":5000}\n';

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-admin-obs-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

function write(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const FAKE_GEO: GeoLookup = {
  status: {
    available: true, city_db: "test-city.mmdb", asn_db: "test-asn.mmdb",
    city_build_at: "2026-10-01T00:00:00.000Z", asn_build_at: "2026-10-01T00:00:00.000Z", error: "",
  },
  lookup(ip: string) {
    if (ip === "10.0.0.1") return { country: "内网", country_code: "", region: "", city: "", asn: "", org: "", private: true };
    if (ip.startsWith("1.")) return { country: "中国", country_code: "CN", region: "Zhejiang", city: "Hangzhou", asn: "AS56041", org: "China Mobile", private: false };
    if (ip.startsWith("5.")) return { country: "美国", country_code: "US", region: "California", city: "Mountain View", asn: "AS15169", org: "Google LLC", private: false };
    return null;
  },
};

function fixture(t: { ctx: ServiceContext }): string {
  const log = path.join(t.ctx.dataRoot, "access.log");
  write(log, ACCESS);
  write(path.join(t.ctx.dataRoot, "usage", "ai-usage-2026-10-31.log"), AI_TODAY);
  write(path.join(t.ctx.dataRoot, "usage", "ai-usage-2026-10-30.log"), AI_YESTERDAY);
  write(path.join(t.ctx.dataRoot, "runs", "run1", "manifest.json"), JSON.stringify({
    run_id: "20261027151928.-300124-936dc4bc", symbol: "300124",
    started_at: "2026-10-27T23:19:29.839+08:00", finished_at: "2026-10-27T23:50:00.000+08:00",
    status: "complete", engine_version: "direct-api/opencode-go/deepseek-v4.1-flash",
    stages: [{ stage: "profile", status: "complete" }, { stage: "financials", status: "incomplete" }],
  }));
  write(path.join(t.ctx.dataRoot, "runs", "run2", "manifest.json"), JSON.stringify({
    run_id: "run2", symbol: "600519",
    started_at: "2026-10-28T09:00:00.000+08:00", finished_at: "2026-10-28T09:08:00.000+08:00",
    status: "failed", engine_version: "direct-api/opencode-go/deepseek-v4.1-flash",
    stages: [{ stage: "profile", status: "complete" }, { stage: "financials", status: "failed" }],
  }));
  write(path.join(t.ctx.dataRoot, "runs", "run3", "manifest.json"), JSON.stringify({
    run_id: "run3", symbol: "000001",
    started_at: "2026-10-31T10:00:00.000+08:00",
    status: "running", engine_version: "direct-api/opencode-go/deepseek-v4.1-flash",
    stages: [{ stage: "profile", status: "complete" }, { stage: "financials", status: "incomplete" }],
  }));
  // 未来时间的运行只用于证明 last_7d 不会把未来算进"近 7 天"。
  write(path.join(t.ctx.dataRoot, "runs", "run4", "manifest.json"), JSON.stringify({
    run_id: "run4", symbol: "000002",
    started_at: "2026-11-05T10:00:00.000+08:00", finished_at: "2026-11-05T10:10:00.000+08:00",
    status: "complete", engine_version: "direct-api/opencode-go/deepseek-v4.1-flash",
    stages: [{ stage: "profile", status: "complete" }],
  }));
  write(path.join(t.ctx.dataRoot, "runs", "broken", "manifest.json"), "{not json");
  write(path.join(t.ctx.dataRoot, "runs", "run1", "report.md"), "# 报告\n");
  write(path.join(t.ctx.dataRoot, "chat-web", "a.json"), "{}");
  write(path.join(t.ctx.dataRoot, "mcp", "2026-10-31", "x.json"), "12345");
  write(path.join(t.ctx.dataRoot, "notify", "inbox.json"), JSON.stringify({
    items: [{ at: "2026-10-31T09:00:00.000Z" }, { at: "2026-10-29T09:00:00.000Z" }],
  }));
  write(path.join(t.ctx.dataRoot, "knowledge", "manifest.json"), JSON.stringify({ companies: { "XX:002466": {}, "XX:300124": {} } }));
  write(path.join(t.ctx.dataRoot, "ledger", "watch.json"), JSON.stringify({ records: [{ id: "w1" }] }));
  return log;
}

test("纯函数：分位用线性插值、动态 API 路径归一化、缺 UA 记为 no-ua", async () => {
  assert.equal(percentile([], 0.95), 0);
  assert.equal(percentile([1], 0.95), 1);
  assert.equal(percentile([250, 420], 0.5), 335);
  assert.equal(percentile([250, 420], 0.95), 412);
  assert.equal(percentile([480, 1830], 0.5), 1155);

  assert.equal(normalizeApiPath("/api/runs/20261027151928.-300124-936dc4bc/report"), "/api/runs/:id/report");
  assert.equal(normalizeApiPath("/api/runs/abc123/report"), "/api/runs/:id/report");
  assert.equal(normalizeApiPath("/api/debate/abc/advance"), "/api/debate/:id/advance");
  assert.equal(normalizeApiPath("/api/notify"), "/api/notify");
  assert.equal(normalizeApiPath("/api/page/review"), "/api/page/review");

  const noUa = parseAccessLine(line("1.1.1.1", "31/Oct/2026:01:00:00 +0800", "GET / HTTP/1.1", 200, 1, "-", "-", "0.010"))!;
  assert.equal(noUa.bot, "no-ua");
});

test("日志解析：新格式读出耗时，旧格式照常解析但延迟为 null，'-' 与多段 upstream 都不猜", async () => {
  const fresh = parseAccessLine(TODAY[2]!)!;
  assert.equal(fresh.requestMs, 420);
  assert.equal(fresh.upstreamMs, 410);

  const old = parseAccessLine(YESTERDAY[1]!)!;
  assert.equal(old.path, "/api/notify");
  assert.equal(old.requestMs, null);
  assert.equal(old.upstreamMs, null);

  const multi = parseAccessLine(line("1.1.1.1", "31/Oct/2026:01:00:00 +0800", "GET /api/x HTTP/1.1", 200, 1, "-", "curl/8.0", "0.300", "0.100, 0.200"))!;
  assert.equal(multi.requestMs, 300);
  assert.equal(multi.upstreamMs, 100, "多次尝试取第一段，不把逗号串当数字");

  const dash = parseAccessLine(line("1.1.1.1", "31/Oct/2026:01:00:00 +0800", "GET / HTTP/1.1", 200, 1, "-", "curl/8.0", "-", "-"))!;
  assert.equal(dash.requestMs, null);
});

test("流量口径：页面浏览与 API / 静态资源 / 机器人分离，UV 只算看过页面的 IP", async () => {
  const t = tmpCtx();
  try {
    const log = fixture(t);
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });
    const tr = d.traffic;

    assert.deepEqual(d.window, {
      start: "2026-10-25", end: "2026-10-31", days: 7,
      timezone: "Asia/Shanghai (+08:00)", today: "2026-10-31",
    });
    assert.equal(tr.available, true);
    assert.equal(tr.daily.length, 7);

    const today = tr.daily.at(-1)!;
    assert.equal(today.date, "2026-10-31");
    assert.equal(today.page_views, 3, "只算 200 的页面请求：/ ×2 + /admin");
    assert.equal(today.page_requests, 4, "含 404 的 /login，用来观察失败页面");
    assert.equal(today.api_requests, 4);
    assert.equal(today.requests, 10, "人类全部请求，含 favicon / assets");
    assert.equal(today.bot_requests, 3, "googlebot ×2 + 缺 UA ×1");
    assert.equal(today.uv, 2, "今天看过页面的只有 1.2.3.4 与 9.9.9.9");
    assert.equal(today.errors_4xx, 2);
    assert.equal(today.errors_5xx, 1);

    assert.equal(tr.today.page_views, 3);
    assert.equal(tr.today.api_requests, 4);
    assert.equal(tr.today.requests, 10);
    assert.equal(tr.today.bot_requests, 3);
    assert.equal(tr.today.errors_5xx, 1);

    assert.equal(tr.unique_ips, 3, "窗口内看过页面的 IP：1.2.3.4 / 9.9.9.9 / 3.3.3.3");
    assert.equal(tr.active_ips, 8, "窗口内任何人类请求的 IP（含只看 API 的）");
    assert.equal(tr.bot_share, 0.2, "窗口内 3 个机器人 / (12 个人类 + 3 个机器人)");

    assert.deepEqual(tr.status, [
      { code: "2xx", count: 9 },
      { code: "4xx", count: 2 },
      { code: "5xx", count: 1 },
    ]);
    assert.deepEqual(tr.status_api, [
      { code: "2xx", count: 3 },
      { code: "4xx", count: 1 },
      { code: "5xx", count: 1 },
    ]);

    assert.deepEqual(tr.top_pages[0], { path: "/", views: 3, requests: 3 }, "窗口口径：今天 2 次 + 昨天 1 次");
    assert.deepEqual(tr.top_pages.find((p) => p.path === "/login"), { path: "/login", views: 0, requests: 1 });

    const runsApi = tr.top_api.find((p) => p.path === "/api/runs/:id/report")!;
    assert.equal(runsApi.calls, 2);
    assert.equal(runsApi.errors, 2, "401 + 500 都算这个端点的错误");
    assert.equal(runsApi.p95_ms, null, "没有成功耗时样本时给 null，不能伪装成 0 ms");
    assert.equal(tr.top_api.find((p) => p.path === "/api/page/review")?.p95_ms, 420);
    assert.equal(tr.slow_api[0]?.path, "/api/page/review");

    const first = tr.ips.items[0]!;
    assert.equal(first.ip, "1.2.3.4");
    assert.equal(first.requests, 3);
    assert.equal(first.page_views, 2);
    assert.equal(first.api_requests, 1);

    assert.deepEqual(tr.referrers.external, [{ host: "www.google.com", count: 1 }]);
    assert.deepEqual(tr.referrers.internal, [{ host: "mive.top", count: 1 }]);
    assert.equal(tr.referrers.direct, 3, "窗口内页面请求里没有 Referer 的算直接访问（含昨天 1 次）");
    assert.deepEqual(tr.devices, [{ name: "desktop", count: 4 }, { name: "mobile", count: 1 }]);
    assert.deepEqual(tr.browsers, [{ name: "Chrome", count: 3 }, { name: "Edge", count: 1 }, { name: "Safari", count: 1 }]);
    assert.deepEqual(tr.os, [{ name: "macOS", count: 3 }, { name: "Windows", count: 1 }, { name: "iOS", count: 1 }]);

    assert.equal(tr.hourly.length, 24);
    assert.deepEqual(tr.hourly.find((h) => h.hour === "09"), { hour: "09", page_views: 2, api_requests: 1, bot_requests: 0 });
    assert.deepEqual(tr.hourly.find((h) => h.hour === "13"), { hour: "13", page_views: 0, api_requests: 0, bot_requests: 1 });

    assert.equal(tr.bots.find((b) => b.name === "googlebot")?.count, 2);
    assert.equal(tr.bots.find((b) => b.name === "no-ua")?.count, 1);
    assert.deepEqual(tr.bots[0], { name: "googlebot", count: 2, share: 0.667 });

    assert.equal(tr.latency.p50_ms, 335);
    assert.equal(tr.latency.p95_ms, 412);
    assert.equal(tr.latency.max_ms, 420);
    assert.equal(tr.latency.upstream_p95_ms, 402);
    assert.equal(tr.latency.coverage, 0.8, "窗口内 5 个 API 请求，4 个有耗时字段（旧日志那行没有）");
    assert.equal(tr.latency.since, new Date("2026-10-31T08:00:00+08:00").toISOString());

    assert.deepEqual(tr.yesterday_same_time, {
      date: "2026-10-30", until_hour: "18:00",
      page_views: 1, api_requests: 1, uv: 1, available: true,
    });
    assert.deepEqual(tr.previous, {
      start: "2026-10-18", end: "2026-10-24",
      page_views: 1, api_requests: 0, requests: 1, uv: 1, available: true,
    });

    assert.equal(d.quality.access.available, true);
    assert.equal(d.quality.access.bad_lines, 1);
    assert.equal(d.quality.access.latency_coverage, 0.8);
    assert.equal(d.quality.access.latest_at, new Date("2026-10-31T13:00:00+08:00").toISOString());
    assert.equal(d.quality.access.since, new Date("2026-10-30T15:00:00+08:00").toISOString(), "日志覆盖起点：窗口内最早一条访问");
    assert.equal(d.quality.content.cached, false);
  } finally {
    t.cleanup();
  }
});

test("访客 IP 不再只给 Top 10：全量返回并带归属地、来源与统计汇总", async () => {
  const t = tmpCtx();
  try {
    const lines: string[] = [];
    for (let i = 1; i <= 15; i += 1) {
      const ip = i <= 8 ? `1.0.0.${i}` : `5.0.0.${i}`;
      const hour = String(9 + (i % 3)).padStart(2, "0");
      lines.push(line(ip, `31/Oct/2026:${hour}:00:00 +0800`, "GET / HTTP/2.0", 200, 1000,
        i === 1 ? "https://www.google.com/search" : "-", i % 2 ? CHROME_MAC : EDGE_WIN, "0.050"));
    }
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, `${lines.join("\n")}\n`);
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 1, geoLookup: FAKE_GEO });
    assert.equal(d.traffic.active_ips, 15);
    assert.equal(d.traffic.ips.total, 15);
    assert.equal(d.traffic.ips.truncated, false);
    assert.equal(d.traffic.ips.items.length, 15, "Top 10 之外的人也要看得到");
    assert.equal(d.traffic.ips.items[0]?.ip, "1.0.0.1");
    assert.equal(d.traffic.ips.items[0]?.geo?.city, "Hangzhou");
    assert.equal(d.traffic.ips.items[0]?.source, "www.google.com", "首个页面请求的 Referer 作为来源");
    assert.equal(d.traffic.ips.items[0]?.device, "desktop");
    assert.equal(d.traffic.ips.items[0]?.first_at, d.traffic.ips.items[0]?.last_at);
    assert.equal(d.quality.geo.available, true);
    assert.deepEqual(d.traffic.geo.countries, [
      { code: "CN", name: "中国", ips: 8, page_views: 8 },
      { code: "US", name: "美国", ips: 7, page_views: 7 },
    ]);
    assert.deepEqual(d.traffic.geo.regions[0], { country: "中国", name: "Zhejiang", ips: 8, page_views: 8 });
    assert.deepEqual(d.ai.top_ips, [], "本测试没有 AI 账本，Top IP 为空而不是编造");
  } finally { t.cleanup(); }
});

test("归属地库缺失时 IP 照常统计，状态与自动检查如实说明", async () => {
  const t = tmpCtx();
  try {
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, line("1.2.3.4", "31/Oct/2026:09:00:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.050") + "\n");
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 1 });
    assert.equal(d.traffic.ips.items.length, 1);
    assert.equal(d.traffic.ips.items[0]?.geo, null);
    assert.equal(d.quality.geo.available, false);
    assert.match(d.quality.geo.error, /未安装城市归属地库/);
    assert.ok(d.observations.some((o) => o.code === "geo_unavailable"), "库缺失要在自动检查里说出来，不能只显示未知");
    assert.deepEqual(d.traffic.geo.countries, []);
  } finally { t.cleanup(); }
});

test("页面浏览只认 2xx：3xx 重定向算页面请求但不计浏览，也不进时段/热门页浏览", async () => {
  const t = tmpCtx();
  try {
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, [
      line("1.1.1.1", "31/Oct/2026:09:00:00 +0800", "GET / HTTP/2.0", 200, 1000, "-", CHROME_MAC, "0.020"),
      line("1.1.1.1", "31/Oct/2026:09:01:00 +0800", "GET /old HTTP/2.0", 301, 0, "-", CHROME_MAC, "0.001", "-"),
      line("1.1.1.1", "31/Oct/2026:09:02:00 +0800", "GET /missing HTTP/2.0", 404, 700, "-", CHROME_MAC, "0.003"),
    ].join("\n") + "\n");
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 1 });
    const today = d.traffic.today;
    assert.equal(today.page_views, 1, "只有 200 的 / 算浏览；301 与 404 都不算");
    assert.equal(today.page_requests, 3, "301/404 仍算页面请求，用来发现跳转与坏链");
    assert.equal(today.uv, 1);
    assert.equal(d.traffic.hourly.find((h) => h.hour === "09")?.page_views, 1);
    assert.deepEqual(d.traffic.top_pages.find((p) => p.path === "/old"), { path: "/old", views: 0, requests: 1 });
    assert.deepEqual(d.traffic.status.map((s) => s.code), ["2xx", "3xx", "4xx"]);
  } finally {
    t.cleanup();
  }
});

test("API 端点没有成功耗时样本时 p95 为 null，慢端点表不拿 0 ms 充数", async () => {
  const t = tmpCtx();
  try {
    const log = path.join(t.ctx.dataRoot, "access.log");
    write(log, [
      '1.1.1.1 - - [31/Oct/2026:09:00:00 +0800] "GET /api/untimed HTTP/2.0" 200 100 "-" "' + CHROME_MAC + '"',
      line("1.1.1.1", "31/Oct/2026:09:01:00 +0800", "GET /api/failed HTTP/2.0", 500, 100, "-", CHROME_MAC, "0.700", "0.600"),
    ].join("\n") + "\n");
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 1 });
    assert.equal(d.traffic.top_api.find((r) => r.path === "/api/untimed")?.p95_ms, null);
    assert.equal(d.traffic.top_api.find((r) => r.path === "/api/failed")?.p95_ms, null, "失败调用不产生成功分位");
    assert.equal(d.traffic.slow_api.length, 0, "没有任何成功耗时样本就不该有慢端点排名");
    assert.equal(d.traffic.latency.coverage, 0.5, "覆盖率只看耗时字段有没有，不看成功失败");
    assert.equal(d.traffic.latency.p95_ms, 0, "没有成功样本时分位保持 0，但 UI 用 since 为空显示 —");
  } finally {
    t.cleanup();
  }
});

test("AI 用量：错误率 / 分位 / 路由错误 / 额度占用都从账本算出来，被拒只留痕", async () => {
  const t = tmpCtx();
  try {
    const log = fixture(t);
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });
    const ai = d.ai;

    assert.equal(ai.available, true);
    assert.equal(ai.today.calls, 4);
    assert.equal(ai.today.users, 2, "使用者按独立 IP 算：1.2.3.4、5.6.7.8");
    assert.equal(ai.today.rejected, 1);
    assert.equal(ai.today.errors, 1);

    assert.equal(ai.totals.calls, 5);
    assert.equal(ai.totals.errors, 1);
    assert.equal(ai.totals.rejected, 1);
    assert.equal(ai.avg_ms, 2460);
    assert.equal(ai.p50_ms, 1000, "成功调用 [300,800,1200,5000] 的线性插值中位数");
    assert.equal(ai.p95_ms, 4430);
    assert.equal(ai.max_ms, 5000);
    assert.equal(ai.error_rate, 0.2, "5 次调用中 1 次 500");
    assert.equal(ai.rejected_rate, 0.167, "1 次被拒 / (5 次调用 + 1 次被拒)");

    const chat = ai.by_route.find((r) => r.route === "/chat")!;
    assert.equal(chat.calls, 2);
    assert.equal(chat.errors, 0);
    assert.equal(chat.p95_ms, 1180, "同一口径的线性插值：[800,1200] 的 95%");
    assert.equal(chat.avg_ms, 1000);
    const debate = ai.by_route.find((r) => r.route === "/debate")!;
    assert.equal(debate.calls, 2, "窗口口径：今天 1 次失败 + 昨天 1 次成功");
    assert.equal(debate.errors, 1);
    const research = ai.by_route.find((r) => r.route === "/research")!;
    assert.equal(research.calls, 0);
    assert.equal(research.rejected, 1, "被拒的路由也要能看出来，否则不知道为什么被挡");

    assert.equal(ai.top_ips[0]?.ip, "1.2.3.4");
    assert.equal(ai.top_ips[0]?.calls, 4, "窗口口径：今天 3 次 + 昨天 1 次");
    assert.equal(ai.quota.today.max_ip, "1.2.3.4");
    assert.equal(ai.quota.today.max_ip_calls, 3);
    // 🔴 必须与 usage_guard 的真实限额对得上：用 undefined === undefined 断言会把
    //    camelCase/snake_case 字段名写错的问题放过去（限额在页面上会显示成"不限"）。
    const expectedLimits = aiLimits();
    assert.equal(ai.limits.per_ip, expectedLimits.perIp);
    assert.equal(ai.limits.total, expectedLimits.total);
    assert.equal(ai.quota.limits.per_ip, expectedLimits.perIp);
    assert.equal(ai.quota.today.per_ip_used_pct, 1, "3 / 300 = 1.0%");
    assert.equal(ai.quota.today.total_used_pct, 0.1, "4 / 5000 = 0.08%，四舍五入到 0.1");

    assert.equal(ai.latest_at, "2026-10-31T05:00:00.000Z");
    assert.equal(d.quality.ai.bad_lines, 1);
    assert.equal(d.quality.research.bad_manifests, 1);
  } finally {
    t.cleanup();
  }
});

test("AI 拒绝率高时自动检查给 warn，而不是只把数字摆在页面上", async () => {
  const t = tmpCtx();
  try {
    const rows = [JSON.stringify({ at: "2026-10-31T01:00:00.000Z", ip: "1.2.3.4", route: "/chat", status: 200, ms: 900 })];
    for (let i = 0; i < 12; i++) {
      rows.push(JSON.stringify({ at: `2026-10-31T01:${String(i + 1).padStart(2, "0")}:00.000Z`, ip: "5.6.7.8", route: "/chat", status: 429, ms: 2, rejected: true }));
    }
    write(path.join(t.ctx.dataRoot, "usage", "ai-usage-2026-10-31.log"), rows.join("\n") + "\n");
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [], days: 1 });
    assert.equal(d.ai.totals.rejected, 12);
    assert.equal(d.ai.rejected_rate, 0.923);
    const obs = d.observations.find((o) => o.code === "ai_rejected_rate");
    assert.equal(obs?.level, "warn");
    assert.match(obs!.message, /被拒/);
  } finally {
    t.cleanup();
  }
});

test("研究运行：完成率 / 时长分位 / 阶段失败率 / 近 7 天排除未来", async () => {
  const t = tmpCtx();
  try {
    const log = fixture(t);
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });
    const r = d.research;

    assert.deepEqual(r.runs, { total: 4, complete: 2, failed: 1, incomplete: 1, last_7d: 3 });
    assert.equal(r.completion_rate, 0.5);
    assert.deepEqual(r.durations, { p50_sec: 1155, p95_sec: 1763, max_sec: 1830 }, "只算有 finished_at 的运行");
    assert.equal(r.stages.find((s) => s.stage === "financials")?.failure_rate, 0.333);
    assert.equal(r.stages.find((s) => s.stage === "profile")?.failure_rate, 0);

    const done = r.recent.find((x) => x.run_id === "20261027151928.-300124-936dc4bc")!;
    assert.equal(done.duration_sec, 1830);
    assert.equal(done.finished_at, "2026-10-27T23:50:00.000+08:00");
    const running = r.recent.find((x) => x.run_id === "run3")!;
    assert.equal(running.duration_sec, null);

    const day = r.daily.find((x) => x.date === "2026-10-31")!;
    assert.equal(day.started, 1);
    assert.equal(day.complete, 0, "运行中的不算完成");
    assert.equal(r.daily.length, 7);
  } finally {
    t.cleanup();
  }
});

test("系统与自动检查：内存看可用值、磁盘区分保留块、分位阈值给出确定性提示", async () => {
  const t = tmpCtx();
  try {
    const log = fixture(t);
    const d = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });
    const sys = d.system;

    assert.equal(sys.load_per_core.length, sys.load.length, "1/5/15 分钟三个负载各自折成每核值");
    assert.ok(sys.mem_available_mb > 0);
    assert.ok(sys.mem_used_pct >= 0 && sys.mem_used_pct <= 100);
    assert.ok(sys.disk_used_pct >= 0 && sys.disk_used_pct <= 100);
    assert.ok(sys.disk_reserved_gb >= 0);
    assert.ok(sys.inode_used_pct >= 0 && sys.inode_used_pct <= 100);
    assert.ok(sys.api_rss_mb > 0);
    assert.ok(sys.api_heap_used_mb > 0);
    assert.ok(sys.api_heap_total_mb >= sys.api_heap_used_mb);

    const levels = d.observations.map((o) => o.level);
    assert.deepEqual([...levels].sort((a, b) => "critical warn info".split(" ").indexOf(a) - "critical warn info".split(" ").indexOf(b)), levels, "提示按严重程度排序");
    const byCode = new Map(d.observations.map((o) => [o.code, o]));
    assert.equal(byCode.get("http_5xx")?.level, "critical");
    assert.equal(byCode.get("access_bad_lines")?.level, "warn");
    assert.equal(byCode.get("ai_error_rate")?.level, "warn");
    for (const o of d.observations) assert.ok(o.message.length > 0);
  } finally {
    t.cleanup();
  }
});

test("内容统计有 5 分钟缓存：第二次直接复用并标 cached，过期后重扫", async () => {
  const t = tmpCtx();
  try {
    const log = fixture(t);
    const first = await collectAdminDashboard(t.ctx, { now: NOW, accessLogFiles: [log], days: 7 });
    assert.equal(first.quality.content.cached, false);
    const asOf = first.quality.content.as_of;
    assert.ok(Number.isFinite(Date.parse(asOf)));
    assert.ok(first.quality.content.scan_ms >= 0);

    const second = await collectAdminDashboard(t.ctx, { now: new Date(NOW.getTime() + 60_000), accessLogFiles: [log], days: 7 });
    assert.equal(second.quality.content.cached, true);
    assert.equal(second.quality.content.as_of, asOf);

    const third = await collectAdminDashboard(t.ctx, { now: new Date(NOW.getTime() + 6 * 60_000), accessLogFiles: [log], days: 7 });
    assert.equal(third.quality.content.cached, false);
    assert.ok(Date.parse(third.quality.content.as_of) > Date.parse(asOf));
  } finally {
    t.cleanup();
  }
});

test("nginx 日志格式：配置里有耗时字段，站点用独立日志并启用 vra_combined（否则分位永远没有数据）", async () => {
  const conf = path.join(REPO, "deploy/nginx/conf.d/vibe-research-log-format.conf");
  const site = path.join(REPO, "deploy/nginx/sites-available/mive.top");
  assert.ok(fs.existsSync(conf), "缺少 log_format 配置文件");
  const format = fs.readFileSync(conf, "utf8");
  assert.match(format, /log_format\s+vra_combined/);
  assert.match(format, /\$request_time/);
  assert.match(format, /\$upstream_response_time/);
  assert.match(format, /\$http_user_agent/);
  const siteText = fs.readFileSync(site, "utf8");
  assert.match(siteText, /access_log\s+\/var\/log\/nginx\/mive\.top\.access\.log\s+vra_combined/, "必须用独立日志：共享 access.log 混有同机其他站点流量");
  assert.doesNotMatch(siteText, /access_log\s+\/var\/log\/nginx\/access\.log\s+vra_combined/);
});

test("默认日志路径：只读 mive.top 独立日志及其轮转件，不读共享 access.log", async () => {
  const prev = process.env.VRA_NGINX_ACCESS_LOG;
  delete process.env.VRA_NGINX_ACCESS_LOG;
  try {
    const files = defaultAccessLogs(3);
    assert.ok(files[0]?.endsWith("/mive.top.access.log"), `首个文件应是当前独立日志，实际 ${files[0]}`);
    assert.ok(files.some((f) => f.endsWith("/mive.top.access.log.1")), "应包含未压缩的轮转件");
    assert.ok(files.some((f) => f.endsWith("/mive.top.access.log.1.gz")), "应包含 logrotate 压缩后的轮转件");
    assert.ok(files.every((f) => !/(^|\/)access\.log(\.|$)/.test(f)), "共享日志混有其他站点的流量，不能作为默认来源");
  } finally {
    if (prev !== undefined) process.env.VRA_NGINX_ACCESS_LOG = prev;
  }
});

test("默认日志路径：VRA_NGINX_ACCESS_LOG 显式配置时按逗号/换行拆分并去空白", async () => {
  const prev = process.env.VRA_NGINX_ACCESS_LOG;
  process.env.VRA_NGINX_ACCESS_LOG = " /tmp/a.log , /tmp/b.log \n /tmp/c.log ";
  try {
    assert.deepEqual(defaultAccessLogs(7), ["/tmp/a.log", "/tmp/b.log", "/tmp/c.log"]);
  } finally {
    if (prev === undefined) delete process.env.VRA_NGINX_ACCESS_LOG;
    else process.env.VRA_NGINX_ACCESS_LOG = prev;
  }
});
