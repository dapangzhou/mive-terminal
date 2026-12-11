/**
 * /admin 后台数据面板：访客只见登录提示，管理员才看得到完整 IP / AI 用量 / 运行与系统指标。
 *
 * 🔴 这里断言的是**用户看得到的内容**：完整 IP 只在管理员视图出现；错误态要说清楚而不是空屏；
 *    可观测性相关的「自动检查 / 数据质量 / 延迟分位 / 错误率 / 额度」必须出现在页面上，
 *    否则后端算得再准，管理员也看不到。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";

import {
  ADMIN_SECTIONS, filterVisitors, fmtDelta, fmtDuration, fmtInt, fmtMb, fmtMs, fmtMsMaybe, fmtPct, fmtPctValue,
  fmtAgeHours, fmtWhen, geoLabel, sectionAlerts, sectionForObservation, sortVisitors, visitorsCsv, csvCell, type AdminDashboard,
} from "../src/verticals/finance/lib/admin.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const admin = { role: "admin" as const, admin_user: "zzw", user: null, quota: null, registration_mode: "open" as const, ready: true };
const visitor = { role: "visitor" as const, admin_user: "", user: null, quota: null, registration_mode: "open" as const, ready: true };
const member = {
  role: "user" as const,
  admin_user: "",
  user: {
    id: "u_1234567890abcdef",
    username: "alice",
    display_name: "Alice",
    role: "user" as const,
    status: "active" as const,
    daily_chat_limit: 20,
    daily_deep_limit: 1,
    report_quota_mb: 50,
    created_at: "2026-11-24T00:00:00.000Z",
    last_login_at: null,
  },
  quota: { day: "2026-11-24", chat_used: 3, chat_limit: 20, deep_used: 0, deep_limit: 1, report_quota_mb: 50 },
  registration_mode: "open" as const,
  ready: true,
};

const data: AdminDashboard = {
  generated_at: "2026-10-31T10:00:00.000Z",
  days: 7,
  window: { start: "2026-10-25", end: "2026-10-31", days: 7, timezone: "Asia/Shanghai (+08:00)", today: "2026-10-31" },
  quality: {
    access: { available: true, files: ["mive.top.access.log", "mive.top.access.log.1.gz"], since: "2026-10-25T00:00:00.000Z", latest_at: "2026-10-31T10:00:00.000Z", bad_lines: 2, latency_coverage: 0.92 },
    ai: { available: true, latest_at: "2026-10-31T09:30:00.000Z", bad_lines: 0 },
    research: { available: true, latest_at: "2026-10-31T08:00:00.000Z", bad_manifests: 1 },
    content: { available: true, as_of: "2026-10-31T09:55:00.000Z", cached: true, scan_ms: 37 },
    geo: { available: true, city_db: "dbip-city-lite.mmdb", asn_db: "dbip-asn-lite.mmdb", city_build_at: "2026-10-01T01:41:21.000Z", asn_build_at: "2026-10-01T01:41:36.000Z", error: "" },
  },
  observations: [
    { level: "warn", code: "http_5xx", message: "今日有 3 个 5xx 响应（占今日人类请求 1.2%）；先看 API 端点表的错误分布。" },
    { level: "info", code: "bot_share", message: "机器人请求占 34%，高于人类流量；这属于抓取而非故障。" },
  ],
  traffic: {
    available: true,
    note: "统计 2 个 mive.top 独立日志文件；页面浏览只算 2xx 页面请求，3xx 跳转只算页面请求；API / 静态资源 / 机器人各自单列，UV 按看过页面的 IP 去重。",
    log_files: ["mive.top.access.log", "mive.top.access.log.1.gz"],
    daily: [
      { date: "2026-10-30", page_views: 42, page_requests: 44, api_requests: 30, requests: 120, bot_requests: 8, errors_4xx: 2, errors_5xx: 0, uv: 12 },
      { date: "2026-10-31", page_views: 128, page_requests: 131, api_requests: 96, requests: 300, bot_requests: 33, errors_4xx: 4, errors_5xx: 3, uv: 37 },
    ],
    today: { date: "2026-10-31", page_views: 128, page_requests: 131, api_requests: 96, requests: 300, bot_requests: 33, errors_4xx: 4, errors_5xx: 3, uv: 37 },
    yesterday_same_time: { date: "2026-10-30", until_hour: "18:00", page_views: 101, api_requests: 80, uv: 30, available: true },
    previous: { start: "2026-10-18", end: "2026-10-24", page_views: 610, api_requests: 500, requests: 1500, uv: 120, available: true },
    unique_ips: 44,
    active_ips: 210,
    bot_share: 0.34,
    status: [{ code: "2xx", count: 260 }, { code: "4xx", count: 10 }, { code: "5xx", count: 3 }],
    status_api: [{ code: "2xx", count: 90 }, { code: "4xx", count: 5 }, { code: "5xx", count: 1 }],
    top_pages: [
      { path: "/", views: 60, requests: 62 },
      { path: "/finance/review", views: 40, requests: 40 },
      { path: "/admin", views: 20, requests: 21 },
    ],
    top_api: [
      { path: "/api/page/review", calls: 60, errors: 2, p95_ms: 180 },
      { path: "/api/runs/:id/report", calls: 12, errors: 3, p95_ms: 2400 },
      { path: "/api/untimed", calls: 3, errors: 0, p95_ms: null },
    ],
    slow_api: [{ path: "/api/runs/:id/report", calls: 12, p95_ms: 2400, max_ms: 5000 }],
    ips: {
      total: 12,
      truncated: false,
      items: [
        { ip: "1.2.3.4", requests: 51, page_views: 30, api_requests: 21, first_at: "2026-10-25T01:00:00.000Z", last_at: "2026-10-31T09:05:00.000Z", source: "google.com", device: "desktop", browser: "Chrome", os: "macOS", geo: { country: "中国", country_code: "CN", region: "Zhejiang", city: "Hangzhou", asn: "AS56041", org: "China Mobile", private: false } },
        ...Array.from({ length: 11 }, (_, i) => ({
          ip: `203.0.113.${i + 1}`, requests: 10 - i, page_views: 6 - (i % 5), api_requests: 4,
          first_at: "2026-10-30T01:00:00.000Z", last_at: `2026-10-31T0${i % 9}:00:00.000Z`,
          source: i % 2 ? "直接访问" : "www.baidu.com", device: i % 3 ? "desktop" : "mobile", browser: "Chrome", os: "Windows",
          geo: { country: "美国", country_code: "US", region: "California", city: "Mountain View", asn: "AS15169", org: "Google LLC", private: false },
        })),
      ],
    },
    geo: {
      available: true,
      countries: [{ code: "CN", name: "中国", ips: 8, page_views: 40 }, { code: "US", name: "美国", ips: 4, page_views: 12 }],
      regions: [{ country: "中国", name: "Zhejiang", ips: 8, page_views: 40 }, { country: "美国", name: "California", ips: 4, page_views: 12 }],
    },
    referrers: { external: [{ host: "google.com", count: 40 }], internal: [{ host: "mive.top", count: 5 }], direct: 100 },
    bots: [{ name: "googlebot", count: 20, share: 0.606 }, { name: "no-ua", count: 13, share: 0.394 }],
    hourly: Array.from({ length: 24 }, (_, i) => ({
      hour: String(i).padStart(2, "0"), page_views: i === 9 ? 40 : 0, api_requests: i === 9 ? 20 : 0, bot_requests: 0,
    })),
    devices: [{ name: "desktop", count: 100 }, { name: "mobile", count: 40 }],
    browsers: [{ name: "Chrome", count: 110 }, { name: "Safari", count: 30 }],
    os: [{ name: "macOS", count: 80 }, { name: "Windows", count: 40 }, { name: "iOS", count: 20 }],
    latency: { p50_ms: 120, p95_ms: 2400, max_ms: 5000, upstream_p95_ms: 2100, coverage: 0.92, since: "2026-10-25T00:00:00.000Z" },
  },
  ai: {
    available: true,
    daily: [{ date: "2026-10-31", calls: 31, users: 11, rejected: 2, errors: 3 }],
    today: { calls: 31, users: 11, rejected: 2, errors: 3 },
    totals: { calls: 240, users: 66, rejected: 7, errors: 12 },
    avg_ms: 4210,
    p50_ms: 2600,
    p95_ms: 9800,
    max_ms: 15000,
    error_rate: 0.05,
    rejected_rate: 0.028,
    by_route: [
      { route: "/chat", calls: 200, errors: 8, rejected: 4, avg_ms: 3800, p95_ms: 9000 },
      { route: "/research", calls: 40, errors: 4, rejected: 3, avg_ms: 8000, p95_ms: 15000 },
    ],
    top_ips: [{ ip: "1.2.3.4", calls: 18, rejected: 3, geo: { country: "中国", country_code: "CN", region: "Zhejiang", city: "Hangzhou", asn: "AS56041", org: "China Mobile", private: false } }],
    limits: { per_ip: 300, total: 5000 },
    quota: {
      limits: { per_ip: 300, total: 5000 },
      today: { calls: 31, max_ip_calls: 28, max_ip: "1.2.3.4", per_ip_used_pct: 9.3, total_used_pct: 0.6 },
    },
    latest_at: "2026-10-31T09:30:00.000Z",
  },
  research: {
    available: true,
    runs: { total: 4, complete: 2, failed: 1, incomplete: 1, last_7d: 3 },
    completion_rate: 0.5,
    durations: { p50_sec: 1155, p95_sec: 1763, max_sec: 1830 },
    stages: [{ stage: "profile", complete: 2, incomplete: 1, failed: 1, failure_rate: 0.25 }],
    engines: [{ engine: "direct-api/opencode-go/deepseek-v4.1-flash", count: 4 }],
    daily: [{ date: "2026-10-31", started: 1, complete: 0, failed: 0 }],
    recent: [{
      run_id: "20261027151928.-300124-936dc4bc",
      symbol: "300124",
      status: "complete",
      started_at: "2026-10-27T23:19:29.839+08:00",
      finished_at: "2026-10-28T00:00:00+08:00",
      duration_sec: 1830,
      engine: "direct-api/opencode-go/deepseek-v4.1-flash",
      stages_done: 6,
      stages_total: 6,
    }],
  },
  content: {
    reports: 2, knowledge_companies: 3, chat_web: 168,
    notify: { total: 12, last_24h: 3, latest_at: "2026-10-31T01:00:00.000Z" },
    ledger: [{ kind: "watch", count: 5 }, { kind: "note", count: 2 }],
    mcp_files: 99467, mcp_mb: 1730, snapshots_mb: 47,
  },
  system: {
    hostname: "vm-seoul", platform: "linux 6.8.0", node: "v24.4.0",
    uptime_sec: 93784, api_uptime_sec: 3600, load: [0.12, 0.2, 0.3], load_per_core: [0.06, 0.1, 0.15], cpu_count: 2,
    mem_total_mb: 3558, mem_free_mb: 512, mem_available_mb: 512, mem_used_pct: 85.6,
    disk_total_gb: 59, disk_free_gb: 8.4, disk_used_pct: 85.8, disk_reserved_gb: 0.7,
    inode_total: 3932160, inode_free: 3010000, inode_used_pct: 23.4,
    api_rss_mb: 186.4, api_heap_used_mb: 42.1, api_heap_total_mb: 64.8,
  },
  cache: { cached: true, age_sec: 12, ttl_sec: 30 },
  ops: {
    available: true,
    reports: [
      { key: "global-news", label: "全球新闻", latest_at: "2026-10-31T00:00:00.000Z", age_hours: 10, stale_after_hours: 36 },
      { key: "astock", label: "A股盘中", latest_at: null, age_hours: null, stale_after_hours: 36, remote: true },
    ],
    xuanxue: { latest_at: "2026-10-31T00:00:00.000Z", age_hours: 5, stale_after_hours: 96 },
    backups: { latest_at: "2026-10-30T00:00:00.000Z", age_hours: 34, count: 4, stale_after_hours: 336 },
    cert: { available: true, not_after: "2027-01-20T00:00:00.000Z", days_left: 80 },
  },
};

test("格式化：时长/容量/分位/占比/环比/千分位", () => {
  assert.equal(fmtDuration(93784), "1 天 2 小时");
  assert.equal(fmtDuration(1830), "30 分");
  assert.equal(fmtDuration(45), "45 秒");
  assert.equal(fmtMb(512), "512 MB");
  assert.equal(fmtMb(1730), "1.7 GB");
  assert.equal(fmtMs(120), "120 ms");
  assert.equal(fmtMs(2400), "2.4 s");
  assert.equal(fmtMsMaybe(120), "120 ms");
  assert.equal(fmtMsMaybe(null), "—", "没有耗时样本时不能显示 0 ms");
  assert.equal(fmtPct(0.5), "50%");
  assert.equal(fmtPct(0.606), "60.6%");
  assert.equal(fmtPct(0.0925, 2), "9.25%");
  assert.equal(fmtPctValue(9.3), "9.3%");
  assert.equal(fmtDelta(128, 101), "+26.7%");
  assert.equal(fmtDelta(80, 0), null, "没有基线时不能编造环比");
  assert.equal(fmtInt(99467), "99,467");
  assert.equal(fmtWhen("2026-10-31T01:00:00.000Z"), "10-31 09:00");
});

test("访客看后台：只说去登录，不出现任何访问数据或 IP", async () => {
  await withRenderer(async (r) => {
    const { AdminPageView } = await r.load("/src/verticals/finance/pages/Admin.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(MemoryRouter, { children: createElement(AdminPageView, { auth: visitor, data: null, loading: false }) });
    const text = textOf(html);
    assert.match(text, /后台数据只对管理员开放/);
    assert.match(text, /去登录/);
    assert.doesNotMatch(text, /1\.2\.3\.4/);
    assert.doesNotMatch(text, /128/, "访客页不该出现管理员数据");
  });
});

test("管理员看后台：可观测性数据齐全，IP 完整显示", async () => {
  await withRenderer(async (r) => {
    const { AdminPageView } = await r.load("/src/verticals/finance/pages/Admin.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(MemoryRouter, { children: createElement(AdminPageView, {
      auth: admin, data, loading: false, lastUpdatedAt: "2026-10-31T10:00:30.000Z", secondsToRefresh: 30,
    }) });
    const text = textOf(html);
    // 头部与范围
    assert.match(text, /后台数据/);
    assert.match(text, /07 天|7 天/);
    assert.match(text, /自动刷新/);
    // 自动检查必须先于数字出现
    assert.match(text, /自动检查/);
    assert.match(text, /今日有 3 个 5xx 响应/);
    assert.match(text, /机器人请求占 34%/);
    assert.ok(text.indexOf("今日有 3 个 5xx 响应") < text.indexOf("机器人请求占 34%"), "critical/warn 要排在 info 前面");
    // 摘要卡：今日 PV / 昨日同期环比 / API / AI / 研究 / 磁盘
    assert.match(text, /今日页面浏览/);
    assert.match(text, /128/);
    assert.match(text, /131 次页面请求/);
    assert.match(text, /37 位访客/);
    assert.match(text, /26\.7%/, "昨日同期环比要显示");
    assert.match(text, /今日 API 请求/);
    assert.match(text, /2\.4 s/, "p95 延迟要显示");
    assert.match(text, /今日 AI 调用/);
    assert.match(text, /研究运行/);
    assert.match(text, /完成率 50%/);
    assert.match(text, /磁盘/);
    assert.match(text, /8\.4 GB/);
    // 趋势 / 时段 / 对比
    assert.match(text, /访问趋势/);
    assert.match(text, /昨日同期/);
    assert.match(text, /上一窗口/);
    assert.match(text, /时段分布/);
    // 页面 / API / 慢端点
    assert.match(text, /热门页面/);
    assert.match(text, /API 端点/);
    assert.match(text, /\/api\/runs\/:id\/report/);
    assert.match(text, /\/api\/untimed/);
    assert.match(text, /只取 2xx 的 nginx/, "页面浏览与延迟口径要写 2xx，不能把 3xx 跳转算浏览");
    assert.match(text, /慢端点/);
    assert.match(text, /5\.0 s/, "最慢耗时");
    // 来源 / 机器人 / 设备
    assert.match(text, /来源/);
    assert.match(text, /google\.com/);
    assert.match(text, /直接访问/);
    assert.match(text, /googlebot/);
    assert.match(text, /Chrome/);
    assert.match(text, /macOS/);
    // 访客 IP 完整显示
    assert.match(text, /1\.2\.3\.4/, "管理员看到完整 IP");
    // AI：错误率 / 分位 / 额度 / 路由
    assert.match(text, /错误率/);
    assert.match(text, /22\.9%|9\.8 s|2\.6 s/);
    assert.match(text, /AI 额度/);
    assert.match(text, /28 \/ 300/);
    assert.match(text, /已用 9\.3%/);
    assert.match(text, /已用 0\.6%/);
    assert.match(text, /\/research/);
    // 研究：阶段失败率 / 时长
    assert.match(text, /阶段失败率/);
    assert.match(text, /profile/);
    assert.match(text, /300124/);
    assert.match(text, /19 分|30 分/);
    // 内容与系统
    assert.match(text, /99,467/);
    assert.match(text, /inode/);
    assert.match(text, /可用内存/);
    assert.match(text, /进程内存/);
    // 数据质量与口径
    assert.match(text, /数据质量/);
    assert.match(text, /归属地库/);
    assert.match(text, /2026-10-01/);
    assert.match(text, /离线查询，不发第三方/);
    assert.match(text, /起始/);
    assert.match(text, /10-25 08:00/, "日志覆盖起点要显示，避免把刚切日志的窗口当成零流量");
    assert.match(text, /坏行/);
    assert.match(text, /东八区/);
    assert.doesNotMatch(text, /后台数据只对管理员开放/);

    // 刷新状态：服务端快照 / 上次成功 / 倒计时
    assert.match(text, /服务端快照 10-31 18:00/);
    assert.match(text, /上次成功 10-31 18:00/);
    assert.match(text, /30 秒后自动刷新/);

    // 区块导航与告警跳转
    for (const section of ADMIN_SECTIONS) assert.match(text, new RegExp(section.label));
    assert.match(html, /id="admin-ai"/);
    assert.match(html, /id="admin-visitors"/);
    assert.match(html, /aria-label="跳到API区块：今日有 3 个 5xx 响应/);
    assert.match(html, /aria-label="跳到访问区块：机器人请求占 34%/);

    // 全量访客：第 12 个 IP 也渲染，不再是 Top 10
    assert.match(text, /访客 IP（12 个）/);
    assert.match(text, /203\.0\.113\.11/);
    assert.match(text, /Hangzhou · Zhejiang · 中国/);
    assert.match(text, /China Mobile/);
    assert.match(text, /归属地按独立 IP 统计/);
    assert.match(html, /aria-label="筛选访客"/);
    assert.match(text, /请求最多/);
    assert.match(html, /aria-label="复制IP 1\.2\.3\.4"/);
    assert.match(html, /aria-label="复制IP 203\.0\.113\.1"/);
    assert.match(html, /aria-label="复制运行 ID 20261027151928\.-300124-936dc4bc"/);

    // DB-IP 署名（CC BY 4.0 要求）
    assert.match(html, /href="https:\/\/db-ip\.com"/);
    assert.match(text, /IP Geolocation by DB-IP/);
    assert.doesNotMatch(text, /归属地库不可用/);
  });
});

test("接入 AI 页面三角色分工：访客见登录注册引导，注册用户可配个人 BYOK，管理员可见服务端运行配置", async () => {
  await withRenderer(async (r) => {
    const { SettingsGate } = await r.load("/src/verticals/finance/pages/Settings.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const visitorText = textOf(r.html(MemoryRouter, { children: createElement(SettingsGate, { auth: visitor }) }));
    assert.match(visitorText, /访客每日可试用站点免费对话/);
    assert.match(visitorText, /登录或注册账号/);
    assert.doesNotMatch(visitorText, /保存并测试|Base URL|WorkBuddy|数据与路径/);

    const userText = textOf(r.html(MemoryRouter, { children: createElement(SettingsGate, { auth: member }) }));
    assert.match(userText, /个人配额与 BYOK/);
    assert.match(userText, /3 \/ 20/);
    assert.match(userText, /50 MB/);
    assert.match(userText, /个人 API Key/);
    assert.doesNotMatch(userText, /WorkBuddy|数据与路径|SEC/);

    const loading = r.html(MemoryRouter, { children: createElement(SettingsGate, { auth: { ...visitor, ready: false } }) });
    assert.match(textOf(loading), /正在确认身份/);
  });
});

test("区块映射、告警计数与访客筛选排序是纯函数", () => {
  assert.equal(sectionForObservation("ai_rejected_rate"), "ai");
  assert.equal(sectionForObservation("http_5xx"), "api");
  assert.equal(sectionForObservation("research_failed"), "research");
  assert.equal(sectionForObservation("geo_unavailable"), "visitors");
  assert.equal(sectionForObservation("disk_pressure"), "system");
  assert.equal(sectionForObservation("access_bad_lines"), "quality");
  assert.equal(sectionForObservation("bot_share"), "traffic");
  assert.equal(sectionForObservation("unknown_code"), "checks");

  const alerts = sectionAlerts([
    { level: "warn", code: "ai_rejected_rate", message: "x" },
    { level: "critical", code: "ai_error_rate", message: "x" },
    { level: "info", code: "research_incomplete", message: "x" },
    { level: "ok", code: "all_clear", message: "x" },
  ]);
  assert.deepEqual(alerts.ai, { count: 2, level: "critical" });
  assert.deepEqual(alerts.research, { count: 1, level: "info" });
  assert.deepEqual(alerts.checks, { count: 0, level: "ok" });

  const rows = data.traffic.ips.items;
  assert.equal(filterVisitors(rows, "hangzhou", "all").length, 1);
  assert.equal(filterVisitors(rows, "google llc", "all").length, 11);
  assert.equal(filterVisitors(rows, "", "api").length, rows.length);
  assert.equal(filterVisitors(rows, "", "unknown-geo").length, 0);
  assert.equal(sortVisitors(rows, "requests")[0]?.ip, "1.2.3.4");
  assert.equal(sortVisitors(rows, "pages")[0]?.ip, "1.2.3.4");
  assert.equal(geoLabel(rows[0]?.geo), "Hangzhou · Zhejiang · 中国");
  assert.equal(geoLabel({ country: "内网", country_code: "", region: "", city: "", asn: "", org: "", private: true }), "内网");
  assert.equal(geoLabel(null), "未知");
});

test("加载失败：如实给原因和重试，不渲染成空数据", async () => {
  await withRenderer(async (r) => {
    const { AdminPageView } = await r.load("/src/verticals/finance/pages/Admin.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(MemoryRouter, { children: createElement(AdminPageView, { auth: admin, data: null, loading: false, error: "接口返回 500" }) });
    const text = textOf(html);
    assert.match(text, /接口返回 500/);
    assert.match(text, /重试/);
  });
});
// ---- 2026-11-14 后台增强：导出 / 巡检 / 运行钻取 / 缓存标识 ----

test("CSV 导出：BOM 头、表头、转义、归属地拍平", () => {
  const rows = [
    { ip: "1.2.3.4", requests: 10, page_views: 6, api_requests: 4, first_at: "2026-10-31T01:00:00.000Z", last_at: "2026-10-31T02:00:00.000Z", source: "direct", device: "desktop", browser: "Chrome", os: "macOS", geo: { city: "首尔", region: "首尔", country: "韩国", org: "某运营商", asn: "AS123", private: false } },
    { ip: "5.6.7.8", requests: 2, page_views: 1, api_requests: 1, first_at: "2026-10-31T01:00:00.000Z", last_at: "2026-10-31T02:00:00.000Z", source: 'a,b"c', device: "mobile", browser: "Safari", os: "iOS", geo: null },
  ];
  const csv = visitorsCsv(rows as never);
  assert.ok(csv.startsWith("﻿"), "必须带 BOM 防 Excel 中文乱码");
  const lines = csv.slice(1).trim().split("\r\n");
  assert.equal(lines.length, 3, "表头 + 两行");
  assert.match(lines[0]!, /^IP,归属地,ASN\/运营商,来源,设备,浏览器,系统,请求,页面,API,首次,最近$/);
  assert.match(lines[1]!, /首尔 · 首尔 · 韩国/, "归属地拍平为一列");
  assert.match(lines[2]!, /"a,b""c"/, "逗号与引号要转义");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
});

test("巡检年龄格式化：读不到显示 —，不冒充 0", () => {
  assert.equal(fmtAgeHours(null), "—");
  assert.equal(fmtAgeHours(undefined), "—");
  assert.equal(fmtAgeHours(0.5), "30 分钟");
  assert.equal(fmtAgeHours(10), "10.0 小时");
  assert.equal(fmtAgeHours(72), "3.0 天");
});

test("巡检告警归到「巡检」区块", () => {
  assert.equal(sectionForObservation("ops_report_stale"), "ops");
  assert.equal(sectionForObservation("ops_cert_expiring"), "ops");
  assert.equal(sectionForObservation("ops_backup_stale"), "ops");
});

test("管理员后台：导出按钮、巡检面板、运行筛选与缓存标识都在", async () => {
  await withRenderer(async (r) => {
    const { AdminPageView } = await r.load("/src/verticals/finance/pages/Admin.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(MemoryRouter, { children: createElement(AdminPageView, {
      auth: admin, data, loading: false, lastUpdatedAt: "2026-10-31T10:00:30.000Z", secondsToRefresh: 30,
    }) });
    const text = textOf(html);
    assert.match(text, /导出 JSON/);
    assert.match(text, /导出当前筛选 CSV/);
    assert.match(text, /运维巡检/);
    assert.match(text, /全球新闻/);
    assert.match(text, /A股盘中/);
    assert.match(text, /（远端）/, "远端家族要标明本机不统计");
    assert.match(text, /TLS 证书到期/);
    assert.match(text, /服务端缓存命中/, "缓存状态要可见");
    assert.match(text, /查看器/, "最近运行要能直达证据查看器");
    // 巡检在导航里
    assert.match(text, /巡检/);
  });
});