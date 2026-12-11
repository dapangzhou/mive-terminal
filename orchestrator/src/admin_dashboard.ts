/**
 * 管理员后台数据面板的**只读聚合**（2026-10-31；2026-10-31 晚重构为可观测性口径）。
 *
 * 数据只来自本机已落盘的东西，不新增对外请求：
 * - nginx 访问日志（`/var/log/nginx/access.log*`，按 +0800 切日）
 * - AI 用量账本（`.local/usage/ai-usage-YYYY-MM-DD.log`，见 usage_guard.ts）
 * - 研究运行清单（`.local/runs/<id>/manifest.json`）、内容与台账（`.local/*`）
 * - 本机系统指标（os / statfs / process.memoryUsage）
 * - 离线 IP 归属地（`.local/geo/*.mmdb`，DB-IP Lite；不向第三方发访客 IP）
 *
 * ## 口径（页面底部也会原样展示，改动这里要同步文案）
 * - **页面浏览（page_views）**：人类、非 API、非静态资源、状态码 2xx 的请求。3xx 重定向只算页面请求：
 *   跳转本身不是一次内容浏览，计入浏览会把 HTTP→HTTPS 与 www→主域名的跳转重复算成访问。
 *   API 与静态资源不算。
 * - **页面请求（page_requests）**：同上但包含 4xx/5xx —— 用来发现"页面打不开"，与浏览分开。
 * - **UV**：窗口内**看过页面**的 IP 去重。按 IP 只是近似（NAT 会低估、动态 IP 会高估）。
 * - **机器人**：按 UA 识别（含 UA 缺失的 `no-ua`）。UA 可以伪装，所以这是**下限**而不是全量。
 * - **延迟**：来自 nginx 的 `$request_time` / `$upstream_response_time`（见
 *   `deploy/nginx/conf.d/vibe-research-log-format.conf`）。只对**成功 API** 取分位，
 *   不和失败混在一起（SRE 黄金信号：延迟要区分成功与失败）。
 * - **AI 使用者**：账本里只记 IP，所以是"独立 IP"的近似，不是账号数。
 * - **访客 IP**：窗口内全部人类请求 IP（上限 500，页面标出截断）；归属地是城市级粗定位，
 *   VPN / 代理会失真，只给管理员看。
 *
 * 🔴 这是**管理员专属**数据：访客 IP 完整显示，所以路由层必须用管理员 cookie 闸门，
 *    不能因为页面进程给所有请求注入了 Bearer 就当成"已登录"（见 api.ts 的 /admin/dashboard）。
 * 🔴 nginx 日志按 +0800 写；切日必须用同一口径，否则北京时间 00:00-08:00 会被算到前一天。
 * 🔴 日志读不到时**如实标 unavailable**，别把"没权限"显示成"今天没人访问"。
 * 🔴 旧日志没有耗时字段也要照常解析：线上轮转日志里新老格式会共存几周，旧行只是延迟为 null。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import tls from "node:tls";

import type { ServiceContext } from "./service.ts";
import { openGeo, type GeoInfo, type GeoLookup, type GeoStatus } from "./geoip.ts";
import { aiLimits, dayKey } from "./usage_guard.ts";

export interface AccessHit {
  ip: string;
  at: Date;
  /** 东八区日期（YYYY-MM-DD） */
  day: string;
  method: string;
  /** 去掉查询串的路径 */
  path: string;
  status: number;
  bytes: number;
  referer: string;
  ua: string;
  /** 归一化后的机器人名；人类访问为 null */
  bot: string | null;
  api: boolean;
  /** nginx `$request_time`（毫秒）；旧格式或 `-` 为 null */
  requestMs: number | null;
  /** nginx `$upstream_response_time`（毫秒，多次尝试取第一段）；不可用为 null */
  upstreamMs: number | null;
}

export interface AdminObservation {
  /** ok = 没有发现问题；critical/warn 需要处理，info 只是提示。 */
  level: "ok" | "info" | "warn" | "critical";
  code: string;
  message: string;
}

export interface TrafficDay {
  date: string;
  page_views: number;
  page_requests: number;
  api_requests: number;
  /** 人类全部请求（含静态资源，用来核对总量） */
  requests: number;
  bot_requests: number;
  errors_4xx: number;
  errors_5xx: number;
  uv: number;
}

export interface VisitorIp {
  ip: string;
  requests: number;
  page_views: number;
  api_requests: number;
  first_at: string;
  last_at: string;
  /** 页面请求的参考来源：外站域名 / `直接访问` / `站内跳转` */
  source: string;
  device: string;
  browser: string;
  os: string;
  geo: GeoInfo | null;
}

export interface AdminDashboard {
  generated_at: string;
  days: number;
  window: {
    start: string;
    end: string;
    days: number;
    timezone: string;
    today: string;
  };
  /** 数据质量：先看这里，再看数字——日志读不到 / 有坏行 / 字段缺失都在这里说清楚。 */
  quality: {
    access: {
      available: boolean;
      files: string[];
      /** 窗口内最早一条访问的时间；日志刚切换/轮转后用来解释为什么总量偏小 */
      since: string;
      latest_at: string;
      bad_lines: number;
      latency_coverage: number;
    };
    ai: { available: boolean; latest_at: string; bad_lines: number };
    research: { available: boolean; latest_at: string; bad_manifests: number };
    content: { available: boolean; as_of: string; cached: boolean; scan_ms: number };
    /** 离线归属地库状态：缺失时 IP 照常统计，只是归属地为 null。 */
    geo: GeoStatus;
  };
  observations: AdminObservation[];
  traffic: {
    available: boolean;
    note: string;
    log_files: string[];
    daily: TrafficDay[];
    today: TrafficDay;
    yesterday_same_time: {
      date: string;
      until_hour: string;
      page_views: number;
      api_requests: number;
      uv: number;
      available: boolean;
    };
    previous: {
      start: string;
      end: string;
      page_views: number;
      api_requests: number;
      requests: number;
      uv: number;
      available: boolean;
    };
    unique_ips: number;
    active_ips: number;
    bot_share: number;
    status: { code: string; count: number }[];
    status_api: { code: string; count: number }[];
    top_pages: { path: string; views: number; requests: number }[];
    top_api: { path: string; calls: number; errors: number; p95_ms: number | null }[];
    slow_api: { path: string; calls: number; p95_ms: number; max_ms: number }[];
    /** 窗口内全部人类访客（上限 500，按请求数排序；超出时 truncated=true）。 */
    ips: { total: number; truncated: boolean; items: VisitorIp[] };
    /** 按离线库粗定位的访客分布；数据库缺失时 available=false。 */
    geo: {
      available: boolean;
      countries: { code: string; name: string; ips: number; page_views: number }[];
      regions: { country: string; name: string; ips: number; page_views: number }[];
    };
    referrers: {
      external: { host: string; count: number }[];
      internal: { host: string; count: number }[];
      direct: number;
    };
    bots: { name: string; count: number; share: number }[];
    hourly: { hour: string; page_views: number; api_requests: number; bot_requests: number }[];
    devices: { name: string; count: number }[];
    browsers: { name: string; count: number }[];
    os: { name: string; count: number }[];
    latency: {
      p50_ms: number;
      p95_ms: number;
      max_ms: number;
      upstream_p95_ms: number;
      coverage: number;
      since: string;
    };
  };
  ai: {
    available: boolean;
    daily: { date: string; calls: number; users: number; rejected: number; errors: number }[];
    today: { calls: number; users: number; rejected: number; errors: number };
    totals: { calls: number; users: number; rejected: number; errors: number };
    avg_ms: number;
    p50_ms: number;
    p95_ms: number;
    max_ms: number;
    error_rate: number;
    rejected_rate: number;
    by_route: { route: string; calls: number; errors: number; rejected: number; avg_ms: number; p95_ms: number }[];
    top_ips: { ip: string; calls: number; rejected: number; geo: GeoInfo | null }[];
    limits: { per_ip: number; total: number };
    quota: {
      limits: { per_ip: number; total: number };
      today: {
        calls: number;
        max_ip_calls: number;
        max_ip: string;
        per_ip_used_pct: number;
        total_used_pct: number;
      };
    };
    latest_at: string;
  };
  research: {
    available: boolean;
    runs: { total: number; complete: number; failed: number; incomplete: number; last_7d: number };
    completion_rate: number;
    durations: { p50_sec: number; p95_sec: number; max_sec: number };
    stages: { stage: string; complete: number; incomplete: number; failed: number; failure_rate: number }[];
    engines: { engine: string; count: number }[];
    daily: { date: string; started: number; complete: number; failed: number }[];
    recent: {
      run_id: string;
      symbol: string;
      status: string;
      started_at: string;
      finished_at: string;
      duration_sec: number | null;
      engine: string;
      stages_done: number;
      stages_total: number;
    }[];
  };
  content: {
    reports: number;
    knowledge_companies: number;
    chat_web: number;
    notify: { total: number; last_24h: number; latest_at: string };
    ledger: { kind: string; count: number }[];
    mcp_files: number;
    mcp_mb: number;
    snapshots_mb: number;
  };
  system: {
    hostname: string;
    platform: string;
    node: string;
    uptime_sec: number;
    api_uptime_sec: number;
    load: number[];
    load_per_core: number[];
    cpu_count: number;
    mem_total_mb: number;
    mem_free_mb: number;
    mem_available_mb: number;
    mem_used_pct: number;
    disk_total_gb: number;
    disk_free_gb: number;
    disk_used_pct: number;
    disk_reserved_gb: number;
    inode_total: number;
    inode_free: number;
    inode_used_pct: number;
    api_rss_mb: number;
    api_heap_used_mb: number;
    api_heap_total_mb: number;
  };
  /** 服务端快照缓存状态：cached=命中缓存；age_sec=快照年龄；ttl_sec=缓存有效期。 */
  cache: { cached: boolean; age_sec: number; ttl_sec: number };
  /** 运维巡检：静态报告 / 卜卦刷新 / 备份 / 证书的新鲜度。读不到为 null，不冒充 0。 */
  ops: OpsFreshness;
}

export interface OpsReportFamily {
  key: string;
  label: string;
  /** 最近一次生成时间（ISO）；目录不存在 / 无产物为 null。 */
  latest_at: string | null;
  age_hours: number | null;
  /** 超过该小时数视为过期（各家族产出节奏不同）。 */
  stale_after_hours: number;
  remote?: boolean;
}
export interface OpsFreshness {
  available: boolean;
  reports: OpsReportFamily[];
  xuanxue: { latest_at: string | null; age_hours: number | null; stale_after_hours: number };
  backups: { latest_at: string | null; age_hours: number | null; count: number; stale_after_hours: number };
  cert: { available: boolean; not_after: string | null; days_left: number | null };
}

export interface AdminDashboardOptions {
  now?: Date;
  days?: number;
  /** 测试用：直接给访问日志文件列表（支持 .gz）；默认读 /var/log/nginx/access.log* */
  accessLogFiles?: string[];
  /** 测试用：注入归属地查询；默认从 `.local/geo/*.mmdb` 打开（缺失时降级为空）。 */
  geoLookup?: GeoLookup;
}

const MONTHS: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

/** 归一化机器人：只用于区分"人的访问"与"抓取/脚本"，不参与封禁判断。
 *  🔴 缺 UA 也单列成 `no-ua`：它既不是可识别的浏览器，也不该混进人类访问里把 UV / 请求量抬高。 */
const BOT_RULES: readonly [RegExp, string][] = [
  [/googlebot/i, "googlebot"],
  [/bingbot/i, "bingbot"],
  [/baiduspider/i, "baiduspider"],
  [/bytespider/i, "bytespider"],
  [/gptbot/i, "gptbot"],
  [/claudebot|anthropic-ai/i, "claudebot"],
  [/ahrefsbot/i, "ahrefsbot"],
  [/semrushbot/i, "semrushbot"],
  [/applebot/i, "applebot"],
  [/yandexbot/i, "yandexbot"],
  [/petalbot/i, "petalbot"],
  [/facebookexternalhit/i, "facebookexternalhit"],
  [/python-requests/i, "python-requests"],
  [/^curl\//i, "curl"],
  [/^wget\//i, "wget"],
  [/go-http-client/i, "go-http-client"],
  [/crawler|spider|slurp|\bbot\b/i, "bot"],
];

export function botOf(ua: string): string | null {
  const v = ua.trim();
  if (!v || v === "-") return "no-ua";
  for (const [re, name] of BOT_RULES) if (re.test(v)) return name;
  return null;
}

/** 秒（nginx 的三位小数）→ 毫秒；`-` 与逗号串里的非第一段都按不可用处理。 */
function msOf(raw: string | undefined): number | null {
  if (!raw) return null;
  const first = raw.replace(/,$/, "").split(",")[0]?.trim() ?? "";
  if (first === "-" || !/^\d+(?:\.\d+)?$/.test(first)) return null;
  return Math.round(Number(first) * 1000);
}

/** 解析一行 nginx combined 日志（可选尾部耗时字段）；坏行返回 null（不猜）。 */
export function parseAccessLine(line: string): AccessHit | null {
  // 先匹配到 UA 的结束引号（贪婪），剩余部分再当耗时字段解析：
  // 这样 `$upstream_response_time` 的 `0.100, 0.200` 也能处理，不会被当成第三个字段。
  const m = /^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}) (\d+|-) "([^"]*)" "(.*)"/.exec(line.trim());
  if (!m) return null;
  const [, ip, stamp, request, statusRaw, bytesRaw, referer, ua] = m;
  const t = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(stamp ?? "");
  if (!t) return null;
  const [, dd, mon, yyyy, hh, mi, ss, off] = t;
  const month = MONTHS[mon ?? ""];
  if (!month) return null;
  const at = new Date(`${yyyy}-${month}-${dd}T${hh}:${mi}:${ss}${off?.slice(0, 3)}:${off?.slice(3)}`);
  if (Number.isNaN(at.getTime())) return null;
  const req = (request ?? "").split(" ");
  const method = req[0] && req[0] !== "-" ? req[0] : "-";
  const rawPath = req[1] && req[1] !== "-" ? req[1] : "-";
  const clean = rawPath.split("?")[0] || "/";
  const rest = line.trim().slice(m[0].length).trim().split(/\s+/).filter(Boolean);
  return {
    ip: ip ?? "-",
    at,
    day: dayKey(at),
    method,
    path: clean,
    status: Number(statusRaw),
    bytes: bytesRaw === "-" ? 0 : Number(bytesRaw),
    referer: referer ?? "",
    ua: ua ?? "",
    bot: botOf(ua ?? ""),
    api: clean.startsWith("/api/"),
    requestMs: msOf(rest[0]),
    upstreamMs: msOf(rest[1]),
  };
}

/** 最近 N 天的日期键（含今天），从旧到新。 */
function dayList(days: number, now: Date): string[] {
  const today = dayKey(now);
  const base = Date.parse(`${today}T00:00:00Z`);
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(new Date(base - i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

function readText(file: string): string | null {
  try {
    if (file.endsWith(".gz")) return zlib.gunzipSync(fs.readFileSync(file)).toString("utf8");
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * 默认访问日志：mive.top 的独立日志 + 已轮转的 .1..N（压缩/未压缩两种都试；不存在的会自然跳过）。
 *
 * 🔴 不能用共享的 `/var/log/nginx/access.log`：同一台 nginx 还托管着别的站点（lhai.work 等），
 *    共享日志里混着它们的页面与 API，后台会把别人的流量算到自己头上（2026-10-31 线上实测：
 *    热门页面第一页出现过 lhai.work 的 /wp-admin/install.php）。
 *    站点配置里用 `access_log /var/log/nginx/mive.top.access.log vra_combined` 单独落盘。
 */
const ACCESS_LOG_BASE = "/var/log/nginx/mive.top.access.log";
export function defaultAccessLogs(days: number): string[] {
  const custom = String(process.env.VRA_NGINX_ACCESS_LOG ?? "").trim();
  if (custom) return custom.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const dir = "/var/log/nginx";
  const name = path.basename(ACCESS_LOG_BASE);
  const files = [path.join(dir, name)];
  for (let i = 1; i <= Math.max(2, days); i++) {
    files.push(path.join(dir, `${name}.${i}`));
    files.push(path.join(dir, `${name}.${i}.gz`));
  }
  return files;
}

/** 静态资源：按扩展名与已知路径判断。nginx 对 `/assets/` 关掉了访问日志，所以线上常见的是 favicon 等。 */
const STATIC_EXT = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|txt|xml|webmanifest)$/i;
function isStaticAsset(p: string): boolean {
  return STATIC_EXT.test(p) || p.startsWith("/assets/") || p.startsWith("/.well-known/");
}

/** 只有 2xx 才算一次页面浏览：3xx 是跳转（HTTP→HTTPS / www→主域名），不是内容本身。 */
function isPageView(status: number): boolean {
  return status >= 200 && status < 300;
}

function round(n: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** 线性插值分位（与常见监控口径一致）；空集合返回 0，不返回 NaN。 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const a = [...values].sort((x, y) => x - y);
  if (a.length === 1) return a[0]!;
  const idx = (a.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(a[lo]! + (a[hi]! - a[lo]!) * (idx - lo));
}

/** 动态 API 段归一化：`/api/runs/<id>/report` 与 `/api/debate/<id>/advance` 不按具体 id 拆散。 */
const ID_SEG = /^(?:\d{4,}|[0-9a-f]{8,}|[0-9a-f-]{16,}|[0-9]+[._-][0-9a-z._-]{6,})$/i;
export function normalizeApiPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  if (parts[0] !== "api") return p;
  if (parts[1] === "runs" && parts.length >= 3 && parts[2] !== ":id") parts[2] = ":id";
  else if (parts[1] === "debate" && parts.length >= 3 && parts[2] !== ":id") parts[2] = ":id";
  return "/" + parts.map((seg, i) => (i > 1 && ID_SEG.test(seg) ? ":id" : seg)).join("/");
}

/** 粗分设备/浏览器/系统：只用于占比观察，不追求指纹级准确。 */
function uaInfo(ua: string): { device: string; browser: string; os: string } {
  const v = ua || "";
  const device = /iPad|Tablet/i.test(v)
    ? "tablet"
    : /iPhone|Android.+Mobile|Mobile\/\w+/i.test(v) ? "mobile" : "desktop";
  const browser = /Edg\//i.test(v)
    ? "Edge"
    : /OPR\/|Opera/i.test(v)
      ? "Opera"
      : /Firefox\//i.test(v)
        ? "Firefox"
        : /Chrome\/|CriOS\//i.test(v) ? "Chrome" : /Safari\//i.test(v) ? "Safari" : "Other";
  const osName = /iPhone|iPad|iPod/i.test(v)
    ? "iOS"
    : /Android/i.test(v)
      ? "Android"
      : /Windows/i.test(v)
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(v) ? "macOS" : /Linux/i.test(v) ? "Linux" : "Other";
  return { device, browser, os: osName };
}

function topN<T>(m: Map<string, T>, score: (v: T) => number, n: number): { key: string; value: T }[] {
  return [...m.entries()]
    .sort((a, b) => score(b[1]) - score(a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, n)
    .map(([key, value]) => ({ key, value }));
}

function sortedCounts(m: Map<string, number>, n: number): { name: string; count: number }[] {
  return topN(m, (v) => v, n).map(({ key, value }) => ({ name: key, count: value }));
}

interface DayAgg {
  date: string;
  pageViews: number;
  pageRequests: number;
  apiRequests: number;
  requests: number;
  botRequests: number;
  errors4xx: number;
  errors5xx: number;
  uv: Set<string>;
}

function emptyDay(date: string): DayAgg {
  return { date, pageViews: 0, pageRequests: 0, apiRequests: 0, requests: 0, botRequests: 0, errors4xx: 0, errors5xx: 0, uv: new Set() };
}

function dayOut(d: DayAgg): TrafficDay {
  return {
    date: d.date,
    page_views: d.pageViews,
    page_requests: d.pageRequests,
    api_requests: d.apiRequests,
    requests: d.requests,
    bot_requests: d.botRequests,
    errors_4xx: d.errors4xx,
    errors_5xx: d.errors5xx,
    uv: d.uv.size,
  };
}

interface ApiAgg { calls: number; errors: number; ms: number[] }

interface IpAgg {
  requests: number;
  pages: number;
  api: number;
  first: Date;
  last: Date;
  source: string;
  device: string;
  browser: string;
  os: string;
}

function trafficBlock(files: string[], days: number, now: Date, geo: GeoLookup): {
  traffic: AdminDashboard["traffic"];
  quality: AdminDashboard["quality"]["access"];
} {
  const dates = dayList(days, now);
  const wanted = new Set(dates);
  const todayKey = dates.at(-1)!;
  const yesterdayKey = dayList(1, new Date(now.getTime() - 86_400_000))[0]!;
  const prevDates = dayList(days, new Date(now.getTime() - days * 86_400_000));
  const prevWanted = new Set(prevDates);

  const daily = new Map(dates.map((d) => [d, emptyDay(d)]));
  const hourly = Array.from({ length: 24 }, (_, i) => ({ hour: String(i).padStart(2, "0"), page_views: 0, api_requests: 0, bot_requests: 0 }));

  const ips = new Map<string, IpAgg>();
  const pages = new Map<string, { views: number; requests: number }>();
  const apis = new Map<string, ApiAgg>();
  const status = new Map<string, number>();
  const statusApi = new Map<string, number>();
  const external = new Map<string, number>();
  const internal = new Map<string, number>();
  const bots = new Map<string, number>();
  const devices = new Map<string, number>();
  const browsers = new Map<string, number>();
  const systems = new Map<string, number>();
  const pageUv = new Set<string>();
  const active = new Set<string>();
  const prev = { pageViews: 0, apiRequests: 0, requests: 0, uv: new Set<string>() };
  const yesterday = { pageViews: 0, apiRequests: 0, uv: new Set<string>() };
  const successMs: number[] = [];
  const upstreamSamples: number[] = [];
  let apiTotal = 0;
  let apiKnown = 0;
  let latencySince = "";
  let direct = 0;
  let botTotal = 0;
  let requestTotal = 0;
  let badLines = 0;
  let latestAt = "";
  let earliestAt = "";
  const seenDays = new Set<string>();
  const used: string[] = [];

  const todayStart = Date.parse(`${todayKey}T00:00:00+08:00`);
  const nowClock = now.getTime() - todayStart;
  const yesterdayStart = Date.parse(`${yesterdayKey}T00:00:00+08:00`);

  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    used.push(path.basename(file));
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const hit = parseAccessLine(line);
      if (!hit) { badLines += 1; continue; }
      seenDays.add(hit.day);
      if (!latestAt || hit.at.toISOString() > latestAt) latestAt = hit.at.toISOString();

      // 上一窗口 / 昨日同期：即使不在主窗口内也要读，才能给出对比。
      if (prevWanted.has(hit.day) && !hit.bot) {
        prev.requests += 1;
        if (hit.api) prev.apiRequests += 1;
        else if (!isStaticAsset(hit.path)) {
          if (isPageView(hit.status)) { prev.pageViews += 1; prev.uv.add(hit.ip); }
        }
      }
      if (hit.day === yesterdayKey && !hit.bot) {
        const clock = hit.at.getTime() - yesterdayStart;
        if (clock >= 0 && clock <= nowClock) {
          if (hit.api) yesterday.apiRequests += 1;
          else if (!isStaticAsset(hit.path)) {
            if (isPageView(hit.status)) { yesterday.pageViews += 1; yesterday.uv.add(hit.ip); }
          }
        }
      }

      if (!wanted.has(hit.day)) continue;
      if (!earliestAt || hit.at.toISOString() < earliestAt) earliestAt = hit.at.toISOString();
      if (hit.bot) {
        bots.set(hit.bot, (bots.get(hit.bot) ?? 0) + 1);
        botTotal += 1;
        daily.get(hit.day)!.botRequests += 1;
        if (hit.day === todayKey) hourly[Number(hourOf(hit.at))]!.bot_requests += 1;
        continue;
      }

      requestTotal += 1;
      active.add(hit.ip);
      const d = daily.get(hit.day)!;
      d.requests += 1;
      const ipRow = ips.get(hit.ip) ?? {
        requests: 0, pages: 0, api: 0, first: hit.at, last: hit.at,
        source: "", device: "", browser: "", os: "",
      };
      ipRow.requests += 1;
      if (!ipRow.first || hit.at < ipRow.first) ipRow.first = hit.at;
      if (!ipRow.last || hit.at > ipRow.last) ipRow.last = hit.at;
      ips.set(hit.ip, ipRow);
      status.set(`${Math.floor(hit.status / 100)}xx`, (status.get(`${Math.floor(hit.status / 100)}xx`) ?? 0) + 1);
      if (hit.status >= 400 && hit.status < 500) d.errors4xx += 1;
      if (hit.status >= 500) d.errors5xx += 1;

      if (hit.api) {
        d.apiRequests += 1;
        ipRow.api += 1;
        apiTotal += 1;
        if (hit.requestMs !== null) apiKnown += 1;
        statusApi.set(`${Math.floor(hit.status / 100)}xx`, (statusApi.get(`${Math.floor(hit.status / 100)}xx`) ?? 0) + 1);
        const key = normalizeApiPath(hit.path);
        const row = apis.get(key) ?? { calls: 0, errors: 0, ms: [] };
        row.calls += 1;
        if (hit.status >= 400) row.errors += 1;
        if (hit.status >= 200 && hit.status < 400) {
          if (hit.requestMs !== null) {
            row.ms.push(hit.requestMs);
            successMs.push(hit.requestMs);
            if (!latencySince || hit.at.toISOString() < latencySince) latencySince = hit.at.toISOString();
          }
          if (hit.upstreamMs !== null) upstreamSamples.push(hit.upstreamMs);
        }
        apis.set(key, row);
        if (hit.day === todayKey) hourly[Number(hourOf(hit.at))]!.api_requests += 1;
      } else if (!isStaticAsset(hit.path)) {
        d.pageRequests += 1;
        const view = isPageView(hit.status);
        if (view) {
          d.pageViews += 1;
          d.uv.add(hit.ip);
          pageUv.add(hit.ip);
          ipRow.pages += 1;
          if (hit.day === todayKey) hourly[Number(hourOf(hit.at))]!.page_views += 1;
        }
        const p = pages.get(hit.path) ?? { views: 0, requests: 0 };
        p.requests += 1;
        if (view) p.views += 1;
        pages.set(hit.path, p);

        // 来源 / 设备只按页面请求观察（与常见流量分析口径一致）。
        const info = uaInfo(hit.ua);
        devices.set(info.device, (devices.get(info.device) ?? 0) + 1);
        browsers.set(info.browser, (browsers.get(info.browser) ?? 0) + 1);
        systems.set(info.os, (systems.get(info.os) ?? 0) + 1);
        if (!ipRow.device) ipRow.device = info.device;
        if (!ipRow.browser) ipRow.browser = info.browser;
        if (!ipRow.os) ipRow.os = info.os;
        const ref = (hit.referer || "").trim();
        if (!ref || ref === "-") {
          direct += 1;
          if (!ipRow.source) ipRow.source = "直接访问";
        } else {
          try {
            const host = new URL(ref).host.toLowerCase();
            if (!host) {
              direct += 1;
              if (!ipRow.source) ipRow.source = "直接访问";
            } else if (host === "mive.top" || host.endsWith(".mive.top") || host === "localhost" || host.startsWith("127.0.0.1")) {
              internal.set(host, (internal.get(host) ?? 0) + 1);
              if (!ipRow.source) ipRow.source = "站内跳转";
            } else {
              external.set(host, (external.get(host) ?? 0) + 1);
              if (!ipRow.source) ipRow.source = host;
            }
          } catch {
            direct += 1;
            if (!ipRow.source) ipRow.source = "直接访问";
          }
        }
      }
      ips.set(hit.ip, ipRow);
    }
  }

  const dailyOut = dates.map((d) => dayOut(daily.get(d)!));
  const todayAgg = daily.get(todayKey)!;
  const available = used.length > 0;
  const totalBots = botTotal;
  const rows = [...apis.entries()].sort((a, b) => b[1].calls - a[1].calls || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const slowRows = rows
    .filter(([, v]) => v.ms.length > 0)
    .sort((a, b) => percentile(b[1].ms, 0.95) - percentile(a[1].ms, 0.95) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  // 全量访客（不再只给 Top 10）。上限 500 防止一次刷新返回过大；超出时页面明确标出。
  const ipRows = [...ips.entries()]
    .sort((a, b) => b[1].requests - a[1].requests || b[1].pages - a[1].pages || (a[0] < b[0] ? -1 : 1))
    .map(([ip, v]): VisitorIp => ({
      ip,
      requests: v.requests,
      page_views: v.pages,
      api_requests: v.api,
      first_at: v.first.toISOString(),
      last_at: v.last.toISOString(),
      source: v.source || "直接访问",
      device: v.device || "other",
      browser: v.browser || "Other",
      os: v.os || "Other",
      geo: geo.lookup(ip),
    }));
  const ipCap = 500;
  const visitorIps = ipRows.slice(0, ipCap);

  const countries = new Map<string, { code: string; name: string; ips: number; page_views: number }>();
  const regions = new Map<string, { country: string; name: string; ips: number; page_views: number }>();
  for (const row of ipRows) {
    if (!row.geo || row.geo.private) continue;
    const code = row.geo.country_code || row.geo.country;
    const country = countries.get(code) ?? { code, name: row.geo.country, ips: 0, page_views: 0 };
    country.ips += 1;
    country.page_views += row.page_views;
    countries.set(code, country);
    if (row.geo.region) {
      const regionKey = `${row.geo.country}|${row.geo.region}`;
      const region = regions.get(regionKey) ?? { country: row.geo.country, name: row.geo.region, ips: 0, page_views: 0 };
      region.ips += 1;
      region.page_views += row.page_views;
      regions.set(regionKey, region);
    }
  }
  const topCountries = [...countries.values()]
    .sort((a, b) => b.ips - a.ips || b.page_views - a.page_views || (a.name < b.name ? -1 : 1))
    .slice(0, 12);
  const topRegions = [...regions.values()]
    .sort((a, b) => b.ips - a.ips || b.page_views - a.page_views || (a.name < b.name ? -1 : 1))
    .slice(0, 12);

  return {
    traffic: {
      available,
      note: available
        ? `统计 ${used.length} 个 mive.top 独立日志文件；页面浏览只算 2xx 页面请求，3xx 跳转只算页面请求；API / 静态资源 / 机器人各自单列，UV 按看过页面的 IP 去重。`
        : `读不到 mive.top 的 nginx 访问日志（已尝试 ${files.length} 个文件）。服务器上把运行用户加入 adm 组后重启 API 即可。`,
      log_files: used,
      daily: dailyOut,
      today: dayOut(todayAgg),
      yesterday_same_time: {
        date: yesterdayKey,
        until_hour: new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(11, 16),
        page_views: yesterday.pageViews,
        api_requests: yesterday.apiRequests,
        uv: yesterday.uv.size,
        available: seenDays.has(yesterdayKey),
      },
      previous: {
        start: prevDates[0]!,
        end: prevDates.at(-1)!,
        page_views: prev.pageViews,
        api_requests: prev.apiRequests,
        requests: prev.requests,
        uv: prev.uv.size,
        available: prevDates.some((d) => seenDays.has(d)),
      },
      unique_ips: pageUv.size,
      active_ips: active.size,
      bot_share: requestTotal + totalBots > 0 ? round(totalBots / (requestTotal + totalBots)) : 0,
      status: topN(status, (v) => v, 8).map(({ key, value }) => ({ code: key, count: value })),
      status_api: topN(statusApi, (v) => v, 8).map(({ key, value }) => ({ code: key, count: value })),
      top_pages: [...pages.entries()]
        .sort((a, b) => b[1].views - a[1].views || b[1].requests - a[1].requests || (a[0] < b[0] ? -1 : 1))
        .slice(0, 10)
        .map(([p, v]) => ({ path: p, views: v.views, requests: v.requests })),
      top_api: rows.slice(0, 10).map(([p, v]) => ({
        path: p,
        calls: v.calls,
        errors: v.errors,
        // 没有成功耗时样本时给 null：0 ms 会被读成"很快"，与"没测到"是两件事。
        p95_ms: v.ms.length > 0 ? percentile(v.ms, 0.95) : null,
      })),
      slow_api: slowRows.slice(0, 5).map(([p, v]) => ({
        path: p,
        calls: v.calls,
        p95_ms: percentile(v.ms, 0.95),
        max_ms: Math.max(...v.ms),
      })),
      ips: { total: ipRows.length, truncated: ipRows.length > ipCap, items: visitorIps },
      geo: { available: geo.status.available, countries: topCountries, regions: topRegions },
      referrers: {
        external: topN(external, (v) => v, 8).map(({ key, value }) => ({ host: key, count: value })),
        internal: topN(internal, (v) => v, 8).map(({ key, value }) => ({ host: key, count: value })),
        direct,
      },
      bots: topN(bots, (v) => v, 8).map(({ key, value }) => ({
        name: key,
        count: value,
        share: totalBots > 0 ? round(value / totalBots) : 0,
      })),
      hourly,
      devices: sortedCounts(devices, 5),
      browsers: sortedCounts(browsers, 5),
      os: sortedCounts(systems, 5),
      latency: {
        p50_ms: percentile(successMs, 0.5),
        p95_ms: percentile(successMs, 0.95),
        max_ms: successMs.length > 0 ? Math.max(...successMs) : 0,
        upstream_p95_ms: percentile(upstreamSamples, 0.95),
        coverage: apiTotal > 0 ? round(apiKnown / apiTotal) : 0,
        since: latencySince,
      },
    },
    quality: {
      available,
      files: used,
      since: earliestAt,
      latest_at: latestAt,
      bad_lines: badLines,
      latency_coverage: apiTotal > 0 ? round(apiKnown / apiTotal) : 0,
    },
  };
}

/** 东八区小时键 `00`..`23`。 */
function hourOf(at: Date): string {
  return String(new Date(at.getTime() + 8 * 3_600_000).getUTCHours()).padStart(2, "0");
}

/* -------------------------------------------------------------------------- */
/* AI 用量                                                                     */
/* -------------------------------------------------------------------------- */

interface RouteAgg { calls: number; errors: number; rejected: number; ms: number[] }

interface AiDay {
  calls: number;
  users: Set<string>;
  rejected: number;
  errors: number;
  ms: number;
  successMs: number[];
  byRoute: Map<string, RouteAgg>;
  byIp: Map<string, number>;
  rejectedByIp: Map<string, number>;
  latestAt: string;
  badLines: number;
  read: boolean;
}

function emptyAiDay(): AiDay {
  return {
    calls: 0, users: new Set(), rejected: 0, errors: 0, ms: 0, successMs: [],
    byRoute: new Map(), byIp: new Map(), rejectedByIp: new Map(), latestAt: "", badLines: 0, read: false,
  };
}

function readAiDay(dataRoot: string, day: string): AiDay {
  const out = emptyAiDay();
  let text: string;
  try {
    text = fs.readFileSync(path.join(dataRoot, "usage", `ai-usage-${day}.log`), "utf8");
  } catch {
    return out;
  }
  out.read = true;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { at?: unknown; ip?: unknown; route?: unknown; ms?: unknown; status?: unknown; rejected?: unknown };
      if (!row || typeof row !== "object") { out.badLines += 1; continue; }
      const at = typeof row.at === "string" ? row.at : "";
      if (at && (!out.latestAt || Date.parse(at) > Date.parse(out.latestAt))) out.latestAt = at;
      const ip = typeof row.ip === "string" && row.ip ? row.ip : "-";
      const route = typeof row.route === "string" && row.route ? row.route : "-";
      const stats = out.byRoute.get(route) ?? { calls: 0, errors: 0, rejected: 0, ms: [] };
      if (row.rejected === true) {
        out.rejected += 1;
        stats.rejected += 1;
        out.byRoute.set(route, stats);
        if (ip !== "-") out.rejectedByIp.set(ip, (out.rejectedByIp.get(ip) ?? 0) + 1);
        continue;
      }
      out.calls += 1;
      out.ms += Number(row.ms) || 0;
      if (ip !== "-") {
        out.users.add(ip);
        out.byIp.set(ip, (out.byIp.get(ip) ?? 0) + 1);
      }
      stats.calls += 1;
      const status = Number(row.status);
      const ok = !(Number.isFinite(status) && status >= 400);
      if (!ok) {
        out.errors += 1;
        stats.errors += 1;
      } else {
        out.successMs.push(Number(row.ms) || 0);
        stats.ms.push(Number(row.ms) || 0);
      }
      out.byRoute.set(route, stats);
    } catch {
      out.badLines += 1;
    }
  }
  return out;
}

function aiBlock(dataRoot: string, days: number, now: Date, geo: GeoLookup): {
  ai: AdminDashboard["ai"];
  quality: AdminDashboard["quality"]["ai"];
} {
  const dates = dayList(days, now);
  // 🔴 usage_guard 的口径是 camelCase（perIp），面板契约是 snake_case（per_ip）：
  //    直接透传会让前端读到 undefined（限额显示成"不限"）。在这里显式映射一次。
  const configured = aiLimits();
  const limits = { per_ip: configured.perIp, total: configured.total };
  const byRoute = new Map<string, RouteAgg>();
  const byIp = new Map<string, number>();
  const rejectedByIp = new Map<string, number>();
  const allUsers = new Set<string>();
  const successMs: number[] = [];
  let calls = 0;
  let rejected = 0;
  let errors = 0;
  let ms = 0;
  let available = false;
  let badLines = 0;
  let latestAt = "";
  let todayAgg: AiDay = emptyAiDay();

  const daily = dates.map((date) => {
    const d = readAiDay(dataRoot, date);
    if (d.read) available = true;
    badLines += d.badLines;
    if (d.latestAt && (!latestAt || Date.parse(d.latestAt) > Date.parse(latestAt))) latestAt = d.latestAt;
    calls += d.calls;
    rejected += d.rejected;
    errors += d.errors;
    ms += d.ms;
    successMs.push(...d.successMs);
    for (const [k, v] of d.byRoute) {
      const row = byRoute.get(k) ?? { calls: 0, errors: 0, rejected: 0, ms: [] };
      row.calls += v.calls;
      row.errors += v.errors;
      row.rejected += v.rejected;
      row.ms.push(...v.ms);
      byRoute.set(k, row);
    }
    for (const [k, v] of d.byIp) { byIp.set(k, (byIp.get(k) ?? 0) + v); allUsers.add(k); }
    for (const [k, v] of d.rejectedByIp) rejectedByIp.set(k, (rejectedByIp.get(k) ?? 0) + v);
    for (const u of d.users) allUsers.add(u);
    if (date === dates.at(-1)) todayAgg = d;
    return { date, calls: d.calls, users: d.users.size, rejected: d.rejected, errors: d.errors };
  });

  const today = daily.at(-1)!;
  const maxIp = [...todayAgg.byIp.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const maxIpCalls = maxIp?.[1] ?? 0;
  return {
    ai: {
      available,
      daily,
      today: { calls: today.calls, users: today.users, rejected: today.rejected, errors: today.errors },
      totals: { calls, users: allUsers.size, rejected, errors },
      avg_ms: calls > 0 ? Math.round(ms / calls) : 0,
      p50_ms: percentile(successMs, 0.5),
      p95_ms: percentile(successMs, 0.95),
      max_ms: successMs.length > 0 ? Math.max(...successMs) : 0,
      error_rate: calls > 0 ? round(errors / calls) : 0,
      rejected_rate: calls + rejected > 0 ? round(rejected / (calls + rejected)) : 0,
      by_route: [...byRoute.entries()]
        .sort((a, b) => b[1].calls - a[1].calls || b[1].rejected - a[1].rejected || (a[0] < b[0] ? -1 : 1))
        .slice(0, 10)
        .map(([route, v]) => ({
          route,
          calls: v.calls,
          errors: v.errors,
          rejected: v.rejected,
          avg_ms: v.ms.length > 0 ? Math.round(v.ms.reduce((s, x) => s + x, 0) / v.ms.length) : 0,
          p95_ms: percentile(v.ms, 0.95),
        })),
      top_ips: topN(byIp, (v) => v, 10).map(({ key, value }) => ({
        ip: key, calls: value, rejected: rejectedByIp.get(key) ?? 0, geo: geo.lookup(key),
      })),
      limits,
      quota: {
        limits,
        today: {
          calls: today.calls,
          max_ip_calls: maxIpCalls,
          max_ip: maxIp?.[0] ?? "",
          per_ip_used_pct: limits.per_ip > 0 ? round(maxIpCalls / limits.per_ip * 100, 1) : 0,
          total_used_pct: limits.total > 0 ? round(today.calls / limits.total * 100, 1) : 0,
        },
      },
      latest_at: latestAt,
    },
    quality: { available, latest_at: latestAt, bad_lines: badLines },
  };
}

/* -------------------------------------------------------------------------- */
/* 研究运行                                                                    */
/* -------------------------------------------------------------------------- */

interface RunManifestRow {
  run_id?: unknown;
  symbol?: unknown;
  status?: unknown;
  started_at?: unknown;
  finished_at?: unknown;
  model?: unknown;
  engine_version?: unknown;
  stages?: unknown;
}

function researchBlock(dataRoot: string, days: number, now: Date): {
  research: AdminDashboard["research"];
  quality: AdminDashboard["quality"]["research"];
} {
  const dir = path.join(dataRoot, "runs");
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* 还没有运行 */ }
  const rows: RunManifestRow[] = [];
  let badManifests = 0;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      rows.push(JSON.parse(fs.readFileSync(path.join(dir, e.name, "manifest.json"), "utf8")) as RunManifestRow);
    } catch { badManifests += 1; }
  }

  const dates = dayList(days, now);
  const daily = new Map(dates.map((d) => [d, { date: d, started: 0, complete: 0, failed: 0 }]));
  const runs = { total: rows.length, complete: 0, failed: 0, incomplete: 0, last_7d: 0 };
  const stages = new Map<string, { stage: string; complete: number; incomplete: number; failed: number }>();
  const engines = new Map<string, number>();
  const durations: number[] = [];
  const sevenDays = 7 * 86_400_000;
  const recent: AdminDashboard["research"]["recent"] = [];
  let latestAt = "";

  for (const r of rows) {
    const status = String(r.status ?? "unknown");
    if (status === "complete") runs.complete += 1;
    else if (status === "failed") runs.failed += 1;
    else runs.incomplete += 1;

    const started = String(r.started_at ?? "");
    const at = Date.parse(started);
    const validStart = Number.isFinite(at);
    const isFuture = validStart && at > now.getTime();
    if (validStart && !isFuture) {
      if (now.getTime() - at <= sevenDays) runs.last_7d += 1;
      if (!latestAt || at > Date.parse(latestAt)) latestAt = new Date(at).toISOString();
    }
    const finished = String(r.finished_at ?? "");
    const fin = Date.parse(finished);
    const durationSec = validStart && Number.isFinite(fin) && !isFuture && fin >= at ? Math.round((fin - at) / 1000) : null;
    if (durationSec !== null) durations.push(durationSec);

    const day = validStart && !isFuture ? dayKey(new Date(at)) : "";
    const d = daily.get(day);
    if (d) {
      d.started += 1;
      if (status === "complete") d.complete += 1;
      if (status === "failed") d.failed += 1;
    }

    const engine = String(r.engine_version ?? r.model ?? "unknown");
    engines.set(engine, (engines.get(engine) ?? 0) + 1);
    const list = Array.isArray(r.stages) ? r.stages as { stage?: unknown; status?: unknown }[] : [];
    let done = 0;
    for (const s of list) {
      const name = String(s.stage ?? "?");
      const row = stages.get(name) ?? { stage: name, complete: 0, incomplete: 0, failed: 0 };
      const st = String(s.status ?? "");
      if (st === "complete") { row.complete += 1; done += 1; }
      else if (st === "failed") row.failed += 1;
      else row.incomplete += 1;
      stages.set(name, row);
    }
    recent.push({
      run_id: String(r.run_id ?? ""),
      symbol: String(r.symbol ?? ""),
      status,
      started_at: started,
      finished_at: finished,
      duration_sec: durationSec,
      engine,
      stages_done: done,
      stages_total: list.length,
    });
  }
  recent.sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0));

  return {
    research: {
      available: rows.length > 0,
      runs,
      completion_rate: runs.total > 0 ? round(runs.complete / runs.total) : 0,
      durations: {
        p50_sec: percentile(durations, 0.5),
        p95_sec: percentile(durations, 0.95),
        max_sec: durations.length > 0 ? Math.max(...durations) : 0,
      },
      stages: [...stages.values()]
        .map((s) => {
          const total = s.complete + s.incomplete + s.failed;
          return { ...s, failure_rate: total > 0 ? round(s.failed / total) : 0 };
        })
        .sort((a, b) => (b.complete + b.incomplete + b.failed) - (a.complete + a.incomplete + a.failed)),
      engines: topN(engines, (v) => v, 5).map(({ key, value }) => ({ engine: key, count: value })),
      daily: dates.map((d) => daily.get(d)!),
      recent: recent.slice(0, 10),
    },
    quality: { available: rows.length > 0, latest_at: latestAt, bad_manifests: badManifests },
  };
}

/* -------------------------------------------------------------------------- */
/* 内容与台账（5 分钟缓存：全量 walk 约 10 万文件，30 天面板每次重扫要 1.5 秒）      */
/* -------------------------------------------------------------------------- */

interface ContentValues { block: AdminDashboard["content"]; asOfMs: number; scanMs: number }
const CONTENT_TTL_MS = 5 * 60_000;
const contentCache = new Map<string, ContentValues>();

function walk(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        files += 1;
        try { bytes += fs.statSync(p).size; } catch { /* 文件刚被删 */ }
      }
    }
  }
  return { files, bytes };
}

function countFiles(dir: string, re: RegExp): number {
  let n = 0;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += countFiles(p, re);
    else if (e.isFile() && re.test(e.name)) n += 1;
  }
  return n;
}

function scanContent(dataRoot: string, now: Date): AdminDashboard["content"] {
  let knowledge = 0;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dataRoot, "knowledge", "manifest.json"), "utf8")) as { companies?: unknown };
    knowledge = m.companies && typeof m.companies === "object" ? Object.keys(m.companies).length : 0;
  } catch { /* 没有知识库 */ }

  let chatWeb = 0;
  try {
    chatWeb = fs.readdirSync(path.join(dataRoot, "chat-web"), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".json")).length;
  } catch { /* 还没有网页留档 */ }

  const notify = { total: 0, last_24h: 0, latest_at: "" };
  try {
    const inbox = JSON.parse(fs.readFileSync(path.join(dataRoot, "notify", "inbox.json"), "utf8")) as { items?: unknown };
    const items = Array.isArray(inbox.items) ? inbox.items as { at?: unknown }[] : [];
    notify.total = items.length;
    for (const it of items) {
      const at = Date.parse(String(it.at ?? ""));
      if (Number.isFinite(at)) {
        if (now.getTime() - at <= 86_400_000) notify.last_24h += 1;
        if (!notify.latest_at || at > Date.parse(notify.latest_at)) notify.latest_at = new Date(at).toISOString();
      }
    }
  } catch { /* 还没有收件箱 */ }

  const ledger: { kind: string; count: number }[] = [];
  try {
    for (const e of fs.readdirSync(path.join(dataRoot, "ledger"), { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith(".json")) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dataRoot, "ledger", e.name), "utf8")) as { records?: unknown };
        ledger.push({ kind: e.name.replace(/\.json$/, ""), count: Array.isArray(j.records) ? j.records.length : 0 });
      } catch { /* 坏文件跳过 */ }
    }
  } catch { /* 还没有台账 */ }
  ledger.sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  const mcp = walk(path.join(dataRoot, "mcp"));
  const snap = walk(path.join(dataRoot, "snapshots"));
  const reports = countFiles(path.join(dataRoot, "knowledge", "reports"), /\.(md|pdf|docx|csv)$/i)
    + countFiles(path.join(dataRoot, "reports"), /\.(md|pdf|docx|csv)$/i)
    // 研究运行的产物（<run>/report.md）也是内容产出；只数主报告，附录 / viewer 不算。
    + countFiles(path.join(dataRoot, "runs"), /^report\.md$/i);
  return {
    reports,
    knowledge_companies: knowledge,
    chat_web: chatWeb,
    notify,
    ledger,
    mcp_files: mcp.files,
    mcp_mb: Math.round(mcp.bytes / 1024 / 1024 * 10) / 10,
    snapshots_mb: Math.round(snap.bytes / 1024 / 1024 * 10) / 10,
  };
}

function contentBlock(dataRoot: string, now: Date): {
  content: AdminDashboard["content"];
  quality: AdminDashboard["quality"]["content"];
} {
  const key = path.resolve(dataRoot);
  const hit = contentCache.get(key);
  if (hit && now.getTime() - hit.asOfMs < CONTENT_TTL_MS) {
    return {
      content: hit.block,
      quality: { available: true, as_of: new Date(hit.asOfMs).toISOString(), cached: true, scan_ms: hit.scanMs },
    };
  }
  const started = Date.now();
  const block = scanContent(dataRoot, now);
  const scanMs = Math.max(0, Date.now() - started);
  contentCache.set(key, { block, asOfMs: now.getTime(), scanMs });
  return {
    content: block,
    quality: { available: true, as_of: new Date(now.getTime()).toISOString(), cached: false, scan_ms: scanMs },
  };
}

/* -------------------------------------------------------------------------- */
/* 系统指标                                                                    */
/* -------------------------------------------------------------------------- */

function memAvailableBytes(total: number): number {
  try {
    const text = fs.readFileSync("/proc/meminfo", "utf8");
    const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text);
    if (m) return Number(m[1]) * 1024;
  } catch { /* 非 Linux / 容器里没有 */ }
  return os.freemem();
}

function systemBlock(dataRoot: string): AdminDashboard["system"] {
  const total = os.totalmem();
  const available = memAvailableBytes(total);
  const cpuCount = os.cpus().length || 1;
  let diskTotal = 0;
  let diskFree = 0;
  let diskUsed = 0;
  let diskReserved = 0;
  let inodeTotal = 0;
  let inodeFree = 0;
  try {
    const st = fs.statfsSync(dataRoot);
    const block = Number(st.bsize) || 0;
    const blocks = Number(st.blocks) || 0;
    const bfree = Number(st.bfree) || 0;
    const bavail = Number(st.bavail) || 0;
    diskTotal = block * blocks;
    diskFree = block * bavail;
    diskUsed = block * (blocks - bfree);
    diskReserved = block * Math.max(0, bfree - bavail);
    inodeTotal = Number(st.files) || 0;
    inodeFree = Number(st.ffree) || 0;
  } catch { /* 平台不支持 statfs */ }
  const mem = process.memoryUsage();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    node: process.version,
    uptime_sec: Math.round(os.uptime()),
    api_uptime_sec: Math.round(process.uptime()),
    load: os.loadavg().map((v) => Math.round(v * 100) / 100),
    load_per_core: os.loadavg().map((v) => Math.round(v / cpuCount * 100) / 100),
    cpu_count: cpuCount,
    mem_total_mb: Math.round(total / 1024 / 1024),
    mem_free_mb: Math.round(available / 1024 / 1024),
    mem_available_mb: Math.round(available / 1024 / 1024),
    mem_used_pct: total > 0 ? Math.round((1 - available / total) * 1000) / 10 : 0,
    disk_total_gb: Math.round(diskTotal / 1024 / 1024 / 1024 * 10) / 10,
    disk_free_gb: Math.round(diskFree / 1024 / 1024 / 1024 * 10) / 10,
    disk_used_pct: diskTotal > 0 ? Math.round(diskUsed / diskTotal * 1000) / 10 : 0,
    disk_reserved_gb: Math.round(diskReserved / 1024 / 1024 / 1024 * 100) / 100,
    inode_total: inodeTotal,
    inode_free: inodeFree,
    inode_used_pct: inodeTotal > 0 ? Math.round((1 - inodeFree / inodeTotal) * 1000) / 10 : 0,
    api_rss_mb: Math.round(mem.rss / 1024 / 1024 * 10) / 10,
    api_heap_used_mb: Math.round(mem.heapUsed / 1024 / 1024 * 10) / 10,
    api_heap_total_mb: Math.round(mem.heapTotal / 1024 / 1024 * 10) / 10,
  };
}

/* -------------------------------------------------------------------------- */
/* 确定性异常提示                                                              */
/* -------------------------------------------------------------------------- */

const LEVEL_ORDER: Record<AdminObservation["level"], number> = { critical: 0, warn: 1, info: 2, ok: 3 };

function observationsOf(d: Omit<AdminDashboard, "observations">): AdminObservation[] {
  const out: AdminObservation[] = [];
  const t = d.traffic;
  const today = t.today;
  const pct = (part: number, whole: number) => whole > 0 ? round(part / whole * 100, 1) : 0;

  if (!d.quality.access.available) {
    out.push({ level: "critical", code: "access_unavailable", message: "读不到 nginx 访问日志，访问与延迟指标不可用；请检查 API 运行用户对 /var/log/nginx 的读权限。" });
  }
  if (d.quality.access.bad_lines > 0) {
    out.push({ level: "warn", code: "access_bad_lines", message: `有 ${d.quality.access.bad_lines} 行访问日志无法解析（已跳过，不影响其它统计）；可能是日志格式与解析器不一致。` });
  }
  if (today.api_requests > 0 && d.quality.access.latency_coverage < 0.5) {
    const coveragePct = round(d.quality.access.latency_coverage * 100, 1);
    out.push({ level: "warn", code: "latency_coverage", message: `nginx 日志的耗时字段覆盖率只有 ${coveragePct}%；延迟分位不具代表性，确认 vra_combined 日志格式已生效并等待新日志。` });
  }
  if (!d.quality.geo.available) {
    out.push({ level: "info", code: "geo_unavailable", message: d.quality.geo.error || "离线归属地库尚未安装；访客 IP 照常统计，但归属地列显示未知。" });
  } else if (d.quality.geo.city_build_at) {
    const ageDays = Math.floor((Date.parse(d.generated_at) - Date.parse(d.quality.geo.city_build_at)) / 86_400_000);
    if (Number.isFinite(ageDays) && ageDays > 60) {
      out.push({ level: "warn", code: "geo_stale", message: `离线归属地库已 ${ageDays} 天未更新（构建于 ${d.quality.geo.city_build_at.slice(0, 10)}）；IP 段会漂移，建议每月更新一次。` });
    }
  }
  if (today.errors_5xx > 0) {
    const rate = pct(today.errors_5xx, today.requests);
    out.push({
      level: rate >= 5 || today.errors_5xx >= 10 ? "critical" : "warn",
      code: "http_5xx",
      message: `今日有 ${today.errors_5xx} 个 5xx 响应（占今日人类请求 ${rate}%）；先看 API 端点表的错误分布。`,
    });
  }
  if (today.errors_4xx >= 10 && pct(today.errors_4xx, today.requests) > 10) {
    out.push({ level: "warn", code: "http_4xx", message: `今日 4xx 有 ${today.errors_4xx} 个（占 ${pct(today.errors_4xx, today.requests)}%），可能是登录过期、旧链接或爬虫试探。` });
  }
  if (t.latency.p95_ms >= 10_000) {
    out.push({ level: "critical", code: "latency_p95", message: `窗口内成功 API 的 p95 延迟 ${t.latency.p95_ms} ms，已超过 10 秒；先排查最慢端点与数据源超时。` });
  } else if (t.latency.p95_ms >= 2_000) {
    out.push({ level: "warn", code: "latency_p95", message: `窗口内成功 API 的 p95 延迟 ${t.latency.p95_ms} ms，超过 2 秒；看慢端点表判断是哪个上游。` });
  }
  if (t.bot_share >= 0.5) {
    out.push({ level: "info", code: "bot_share", message: `机器人请求占 ${Math.round(t.bot_share * 100)}%，高于人类流量；这属于抓取而非故障。` });
  }
  if (d.ai.totals.calls >= 5 && d.ai.error_rate >= 0.3) {
    out.push({ level: "critical", code: "ai_error_rate", message: `AI 调用错误率 ${Math.round(d.ai.error_rate * 100)}%（${d.ai.totals.errors}/${d.ai.totals.calls}），检查模型端点与密钥。` });
  } else if (d.ai.totals.calls >= 5 && d.ai.error_rate >= 0.1) {
    out.push({ level: "warn", code: "ai_error_rate", message: `AI 调用错误率 ${Math.round(d.ai.error_rate * 100)}%（${d.ai.totals.errors}/${d.ai.totals.calls}），看按路由表定位失败的入口。` });
  }
  if (d.ai.totals.rejected >= 10 && d.ai.rejected_rate >= 0.2) {
    out.push({
      level: "warn",
      code: "ai_rejected_rate",
      message: `窗口内 AI 请求被拒 ${d.ai.totals.rejected} 次（${Math.round(d.ai.rejected_rate * 100)}%）；多为每 IP 额度用尽，看用量 IP 与额度条判断是正常限流还是有人在刷。`,
    });
  }
  if (d.ai.quota.limits.per_ip > 0 && d.ai.quota.today.per_ip_used_pct >= 80) {
    out.push({ level: "warn", code: "ai_ip_quota", message: `今日单 IP 已用掉每 IP 额度的 ${d.ai.quota.today.per_ip_used_pct}%（${d.ai.quota.today.max_ip_calls}/${d.ai.quota.limits.per_ip}），再涨会被 429。` });
  }
  if (d.ai.quota.limits.total > 0 && d.ai.quota.today.total_used_pct >= 80) {
    out.push({ level: "warn", code: "ai_total_quota", message: `今日全站 AI 额度已用 ${d.ai.quota.today.total_used_pct}%（${d.ai.quota.today.calls}/${d.ai.quota.limits.total}），用满后所有人都会被 429。` });
  }
  if (d.research.runs.failed > 0) {
    out.push({ level: "warn", code: "research_failed", message: `有 ${d.research.runs.failed} 次研究运行失败；最近运行的阶段列能看到卡在哪一步。` });
  }
  if (d.research.runs.incomplete > 0) {
    out.push({ level: "info", code: "research_incomplete", message: `有 ${d.research.runs.incomplete} 次研究运行尚未完成；运行中的会随进度更新，长期不动则可能是 worker 已退出。` });
  }
  if (d.system.disk_used_pct >= 95) {
    out.push({ level: "critical", code: "disk_pressure", message: `磁盘已用 ${d.system.disk_used_pct}%，只剩 ${d.system.disk_free_gb} GB；先清理 .local 缓存与旧日志。` });
  } else if (d.system.disk_used_pct >= 85) {
    out.push({ level: "warn", code: "disk_pressure", message: `磁盘已用 ${d.system.disk_used_pct}%，剩 ${d.system.disk_free_gb} GB；留意快照与运行产物的增长。` });
  }
  if (d.system.inode_total > 0 && d.system.inode_used_pct >= 85) {
    out.push({ level: "warn", code: "inode_pressure", message: `inode 已用 ${d.system.inode_used_pct}%；文件数接近上限时磁盘还有空间也写不进新文件。` });
  }
  if (d.system.mem_used_pct >= 90) {
    out.push({ level: "warn", code: "mem_pressure", message: `内存已用 ${d.system.mem_used_pct}%（可用 ${d.system.mem_available_mb} MB）；注意 OOM 风险。` });
  }
  if (d.system.load_per_core[0] !== undefined && d.system.load_per_core[0] >= 2) {
    out.push({ level: "warn", code: "load_high", message: `每核 1 分钟负载 ${d.system.load_per_core[0]}，超过 2；看是否有取数进程堆积。` });
  }
  if (d.system.api_uptime_sec < 300) {
    out.push({ level: "info", code: "api_restarted", message: `API 刚启动 ${d.system.api_uptime_sec} 秒；重启窗口内的请求可能不在日志里。` });
  }

  out.push(...opsObservations(d.ops));

  if (out.length === 0) {
    out.push({ level: "ok", code: "all_clear", message: "没有发现需要处理的异常；继续观察今天的数据即可。" });
  }
  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** 巡检阈值（小时）：各报告家族每日产出，留一天余量；卜卦周末不刷新，故阈值放宽。 */
export const OPS_STALE = { report: 36, xuanxue: 96, backup: 24 * 14 } as const;
export const OPS_CERT_WARN_DAYS = 14;
export const OPS_CERT_CRITICAL_DAYS = 7;

function newestMtime(dir: string, filter: (name: string) => boolean): number | null {
  try {
    let best: number | null = null;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !filter(e.name)) continue;
      const m = fs.statSync(path.join(dir, e.name)).mtimeMs;
      if (best === null || m > best) best = m;
    }
    return best;
  } catch { return null; }
}
const hoursSince = (ms: number | null, now: Date): number | null =>
  ms === null ? null : round((now.getTime() - ms) / 3_600_000, 1);
const isoOf = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** 读本机 TLS 证书到期（回环握手取 peer cert，不依赖证书文件读权限）。
 *  保持正常证书校验（servername=mive.top，生产证书为公共 CA 签发，Node 内置根可验证）；
 *  校验失败 / 超时一律 available:false，绝不关闭校验。失败返回 available:false。 */
function certExpiry(host: string, port: number, sni: string, timeoutMs = 1500): Promise<{ available: boolean; not_after: string | null; days_left: number | null }> {
  return new Promise((resolve) => {
    const done = (v: { available: boolean; not_after: string | null; days_left: number | null }) => resolve(v);
    try {
      const sock = tls.connect({ host, port, servername: sni }, () => {
        try {
          const c = sock.getPeerCertificate();
          const end = c && c.valid_to ? Date.parse(c.valid_to) : NaN;
          sock.end();
          if (!Number.isFinite(end)) return done({ available: false, not_after: null, days_left: null });
          done({ available: true, not_after: new Date(end).toISOString(), days_left: round((end - Date.now()) / 86_400_000, 1) });
        } catch { sock.end(); done({ available: false, not_after: null, days_left: null }); }
      });
      sock.setTimeout(timeoutMs, () => { sock.destroy(); done({ available: false, not_after: null, days_left: null }); });
      sock.on("error", () => done({ available: false, not_after: null, days_left: null }));
    } catch { done({ available: false, not_after: null, days_left: null }); }
  });
}

async function opsBlock(repoRoot: string, dataRoot: string, now: Date): Promise<OpsFreshness> {
  const fam = (key: string, label: string, dir: string, filter: (n: string) => boolean, stale: number, remote = false): OpsReportFamily => {
    const ms = remote ? null : newestMtime(dir, filter);
    return { key, label, latest_at: isoOf(ms), age_hours: hoursSince(ms, now), stale_after_hours: stale, ...(remote ? { remote: true } : {}) };
  };
  const html = (n: string) => /\.html$/.test(n) && !/\.bak/.test(n);
  const reports: OpsReportFamily[] = [
    fam("global-news", "global-news", path.join(repoRoot, "global-news"), html, OPS_STALE.report),
    fam("radar", "radar", path.join(repoRoot, "radar"), html, OPS_STALE.report),
    fam("close-review", "close-review", path.join(dataRoot, "close-review"), html, OPS_STALE.report),
    fam("astock", "astock", "", html, OPS_STALE.report, true),
  ];
  const xx = newestMtime(path.join(repoRoot, "desktop", "dist", "xuanxue"), (n) => n === "index.html");
  let backupCount = 0; let backupMs: number | null = null;
  try {
    for (const e of fs.readdirSync(path.join(dataRoot, "backups"), { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      backupCount++;
      const m = fs.statSync(path.join(dataRoot, "backups", e.name)).mtimeMs;
      if (backupMs === null || m > backupMs) backupMs = m;
    }
  } catch { /* 无备份目录 */ }
  const cert = await certExpiry("127.0.0.1", 443, "mive.top");
  return {
    available: true,
    reports,
    xuanxue: { latest_at: isoOf(xx), age_hours: hoursSince(xx, now), stale_after_hours: OPS_STALE.xuanxue },
    backups: { latest_at: isoOf(backupMs), age_hours: hoursSince(backupMs, now), count: backupCount, stale_after_hours: OPS_STALE.backup },
    cert,
  };
}

/** 巡检告警（纯函数，便于单测）：过期 / 备份久未更新 / 证书临期。读不到的项不告警（在面板里如实显示缺失）。 */
export function opsObservations(ops: OpsFreshness): AdminObservation[] {
  const out: AdminObservation[] = [];
  for (const r of ops.reports) {
    if (r.remote || r.age_hours === null) continue;
    if (r.age_hours > r.stale_after_hours) {
      out.push({ level: "warn", code: "ops_report_stale", message: `${r.label} 已 ${Math.round(r.age_hours)} 小时没有新产物（阈值 ${r.stale_after_hours} 小时）；检查对应生成器 / 定时任务。` });
    }
  }
  if (ops.xuanxue.age_hours !== null && ops.xuanxue.age_hours > ops.xuanxue.stale_after_hours) {
    out.push({ level: "warn", code: "ops_xuanxue_stale", message: `卜卦因子已 ${Math.round(ops.xuanxue.age_hours)} 小时未刷新（阈值 ${ops.xuanxue.stale_after_hours} 小时，含周末）；检查 xuanxue-factor-refresh.timer。` });
  }
  if (ops.backups.count === 0) {
    out.push({ level: "info", code: "ops_backup_none", message: "还没有任何备份目录；建议在做重大改动前先备份 .local 与配置。" });
  } else if (ops.backups.age_hours !== null && ops.backups.age_hours > ops.backups.stale_after_hours) {
    out.push({ level: "warn", code: "ops_backup_stale", message: `最近一次备份已 ${Math.round(ops.backups.age_hours / 24)} 天前（共 ${ops.backups.count} 份）；重大改动前建议再备一份。` });
  }
  if (ops.cert.available && ops.cert.days_left !== null) {
    if (ops.cert.days_left <= OPS_CERT_CRITICAL_DAYS) {
      out.push({ level: "critical", code: "ops_cert_expiring", message: `TLS 证书只剩 ${ops.cert.days_left} 天到期；立即续期，否则全站 HTTPS 中断。` });
    } else if (ops.cert.days_left <= OPS_CERT_WARN_DAYS) {
      out.push({ level: "warn", code: "ops_cert_expiring", message: `TLS 证书 ${ops.cert.days_left} 天后到期；确认自动续期（certbot timer）正常。` });
    }
  }
  return out;
}

/** 快照缓存有效期：自动刷新 60s 一轮，30s 缓存让多标签 / 多管理员共享同一次聚合。 */
export const DASH_TTL_MS = 30_000;
const dashCache = new Map<number, { at: number; value: AdminDashboard }>();
const dashInflight = new Map<number, Promise<AdminDashboard>>();
export function clearAdminDashboardCache(): void { dashCache.clear(); dashInflight.clear(); }

/** 带快照缓存与并发合并的入口（API 路由用）。测试仍直接调 collectAdminDashboard（不缓存）。 */
export async function collectAdminDashboardCached(ctx: ServiceContext, opts: { days?: number } = {}): Promise<AdminDashboard> {
  const days = Math.min(30, Math.max(1, Math.floor(Number(opts.days) || 7)));
  const now = Date.now();
  const hit = dashCache.get(days);
  if (hit && now - hit.at < DASH_TTL_MS) {
    return { ...hit.value, cache: { cached: true, age_sec: round((now - hit.at) / 1000, 1), ttl_sec: DASH_TTL_MS / 1000 } };
  }
  let p = dashInflight.get(days);
  if (!p) {
    p = collectAdminDashboard(ctx, { days })
      .then((v) => { dashCache.set(days, { at: Date.now(), value: v }); dashInflight.delete(days); return v; })
      .catch((e) => { dashInflight.delete(days); throw e; });
    dashInflight.set(days, p);
  }
  const v = await p;
  return { ...v, cache: { cached: false, age_sec: 0, ttl_sec: DASH_TTL_MS / 1000 } };
}

/** 聚合后台面板全部数据。纯读盘，不写任何文件。 */
export async function collectAdminDashboard(ctx: ServiceContext, opts: AdminDashboardOptions = {}): Promise<AdminDashboard> {
  const now = opts.now ?? new Date();
  const days = Math.min(30, Math.max(1, Math.floor(Number(opts.days) || 7)));
  const dates = dayList(days, now);
  const geo = opts.geoLookup ?? await openGeo(ctx.dataRoot);
  const traffic = trafficBlock(opts.accessLogFiles ?? defaultAccessLogs(days), days, now, geo);
  const ai = aiBlock(ctx.dataRoot, days, now, geo);
  const research = researchBlock(ctx.dataRoot, days, now);
  const content = contentBlock(ctx.dataRoot, now);
  const system = systemBlock(ctx.dataRoot);
  const ops = await opsBlock(ctx.repoRoot, ctx.dataRoot, now);

  const base: Omit<AdminDashboard, "observations"> = {
    generated_at: now.toISOString(),
    days,
    window: {
      start: dates[0]!,
      end: dates.at(-1)!,
      days,
      timezone: "Asia/Shanghai (+08:00)",
      today: dates.at(-1)!,
    },
    quality: {
      access: traffic.quality,
      ai: ai.quality,
      research: research.quality,
      content: content.quality,
      geo: geo.status,
    },
    traffic: traffic.traffic,
    ai: ai.ai,
    research: research.research,
    content: content.content,
    system,
    ops,
    cache: { cached: false, age_sec: 0, ttl_sec: DASH_TTL_MS / 1000 },
  };
  return { ...base, observations: observationsOf(base) };
}
