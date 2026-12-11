/**
 * 管理员后台数据面板的类型与格式化。
 *
 * 类型与 orchestrator/src/admin_dashboard.ts 的返回结构一一对应（只读快照）。
 * 🔴 这里的所有字段都只给管理员看；页面本身不保存任何数据，也不写 localStorage。
 * 🔴 后端改了字段必须同步这里 —— 类型对不上时 tsc 会报，别用 any 糊过去。
 */

export type ObservationLevel = "ok" | "info" | "warn" | "critical";

export interface GeoInfo {
  country: string;
  country_code: string;
  region: string;
  city: string;
  asn: string;
  org: string;
  private: boolean;
}

export interface GeoStatus {
  available: boolean;
  city_db: string;
  asn_db: string;
  city_build_at: string;
  asn_build_at: string;
  error: string;
}

export interface VisitorIp {
  ip: string;
  requests: number;
  page_views: number;
  api_requests: number;
  first_at: string;
  last_at: string;
  source: string;
  device: string;
  browser: string;
  os: string;
  geo: GeoInfo | null;
}

export interface AdminObservation {
  level: ObservationLevel;
  code: string;
  message: string;
}

export interface TrafficDay {
  date: string;
  page_views: number;
  page_requests: number;
  api_requests: number;
  requests: number;
  bot_requests: number;
  errors_4xx: number;
  errors_5xx: number;
  uv: number;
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
  quality: {
    access: {
      available: boolean;
      files: string[];
      since: string;
      latest_at: string;
      bad_lines: number;
      latency_coverage: number;
    };
    ai: { available: boolean; latest_at: string; bad_lines: number };
    research: { available: boolean; latest_at: string; bad_manifests: number };
    content: { available: boolean; as_of: string; cached: boolean; scan_ms: number };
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
    ips: { total: number; truncated: boolean; items: VisitorIp[] };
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
  cache: { cached: boolean; age_sec: number; ttl_sec: number };
  ops: OpsFreshness;
}

export interface OpsReportFamily {
  key: string;
  label: string;
  latest_at: string | null;
  age_hours: number | null;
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

/** 运行时长：93784 秒 → "1 天 2 小时"；不足一天按小时/分钟/秒给。 */
export function fmtDuration(sec: number): string {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const days = Math.floor(n / 86_400);
  const hours = Math.floor((n % 86_400) / 3_600);
  const mins = Math.floor((n % 3_600) / 60);
  if (days > 0) return `${days} 天${hours > 0 ? ` ${hours} 小时` : ""}`;
  if (hours > 0) return `${hours} 小时${mins > 0 ? ` ${mins} 分` : ""}`;
  if (mins > 0) return `${mins} 分`;
  return `${n} 秒`;
}

/** 容量：512 → "512 MB"，1730 → "1.7 GB"。 */
export function fmtMb(mb: number): string {
  const n = Number(mb) || 0;
  if (n < 1024) return `${Math.round(n)} MB`;
  return `${(n / 1024).toFixed(1)} GB`;
}

/** 延迟：不足 1 秒用毫秒，超过用秒 —— 2400 → "2.4 s"（监控面板里秒更好读）。 */
export function fmtMs(ms: number): string {
  const n = Math.max(0, Number(ms) || 0);
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)} s`;
}

/** 可空延迟：没有样本时显示 "—"，不要把 null 写成 0 ms（0 ms 是"很快"，不是"没测到"）。 */
export function fmtMsMaybe(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? "—" : fmtMs(ms);
}

/** 比例（0..1）→ 百分比；默认 1 位小数，整数不带 ".0"。 */
export function fmtPct(rate: number, digits = 1): string {
  const n = Number(rate);
  if (!Number.isFinite(n)) return "—";
  const text = (n * 100).toFixed(digits).replace(/\.0+$/, "");
  return `${text}%`;
}

/** 已经是百分数的值（如 9.3 表示 9.3%）。 */
export function fmtPctValue(pct: number, digits = 1): string {
  const n = Number(pct);
  if (!Number.isFinite(n)) return "—";
  return `${n.toFixed(digits).replace(/\.0+$/, "")}%`;
}

/**
 * 环比：没有基线（上一期 0）时返回 null —— 不编造"增长 100%"。
 * 结果带符号，正数 `+26.7%`，负数 `-12.3%`。
 */
export function fmtDelta(current: number, previous: number): string | null {
  const cur = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (prev <= 0) return null;
  const pct = (cur - prev) / prev * 100;
  const text = Math.abs(pct).toFixed(1).replace(/\.0+$/, "");
  if (pct > 0) return `+${text}%`;
  if (pct < 0) return `-${text}%`;
  return "0%";
}

/** 千分位：99467 → "99,467"（固定 en-US 分组，SSR 与浏览器一致）。 */
export function fmtInt(n: number): string {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 时间戳按东八区显示成 MM-DD HH:mm；解析不了就原样返回。 */
export function fmtWhen(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t + 8 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** 小时键 "09" → "09:00"，用于时段分布的表头/提示。 */
export function fmtHour(hour: string): string {
  return /^\d{2}$/.test(hour) ? `${hour}:00` : hour;
}

/** 观察级别给用户看的词（页面与运维命令共用一套说法）。 */
export function observationLabel(level: ObservationLevel): string {
  return level === "critical" ? "严重" : level === "warn" ? "警告" : level === "info" ? "提示" : "正常";
}

/** 进度条宽度：限制在 0..100，避免异常值把条撑破。 */
export function pctWidth(pct: number): number {
  const n = Number(pct);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}

/* ------------------------------------------------------------------ */
/* 后台区块导航：把 17 张卡片收成 9 个可跳转的区块                     */
/* ------------------------------------------------------------------ */

export type AdminSectionKey = "checks" | "traffic" | "api" | "visitors" | "ai" | "research" | "content" | "system" | "ops" | "quality";

export const ADMIN_SECTIONS: readonly { key: AdminSectionKey; label: string }[] = [
  { key: "checks", label: "自动检查" },
  { key: "traffic", label: "访问" },
  { key: "api", label: "API" },
  { key: "visitors", label: "访客" },
  { key: "ai", label: "AI" },
  { key: "research", label: "研究" },
  { key: "content", label: "内容" },
  { key: "system", label: "服务器" },
  { key: "ops", label: "巡检" },
  { key: "quality", label: "数据质量" },
];

/** 告警代码 → 区块。纯函数：后端新增代码时默认回到「自动检查」，不会把告警藏起来。 */
export function sectionForObservation(code: string): AdminSectionKey {
  if (code.startsWith("ai_")) return "ai";
  if (code.startsWith("research_")) return "research";
  if (code.startsWith("geo_")) return "visitors";
  if (code.startsWith("http_") || code.startsWith("latency_")) return "api";
  if (code === "bot_share") return "traffic";
  if (code.startsWith("access_")) return "quality";
  if (code.startsWith("disk_") || code.startsWith("inode_") || code.startsWith("mem_") || code.startsWith("load_") || code === "api_restarted") return "system";
  if (code.startsWith("ops_")) return "ops";
  if (code === "all_clear") return "checks";
  return "checks";
}

export interface SectionAlert {
  count: number;
  level: ObservationLevel;
}

const LEVEL_RANK: Record<ObservationLevel, number> = { ok: 0, info: 1, warn: 2, critical: 3 };

/** 每个区块的非正常告警数量与最严重级别；导航上的小徽标用它。 */
export function sectionAlerts(observations: AdminObservation[]): Record<AdminSectionKey, SectionAlert> {
  const out = Object.fromEntries(ADMIN_SECTIONS.map((s) => [s.key, { count: 0, level: "ok" as ObservationLevel }])) as Record<AdminSectionKey, SectionAlert>;
  for (const o of observations) {
    if (o.level === "ok") continue;
    const section = sectionForObservation(o.code);
    const row = out[section];
    row.count += 1;
    if (LEVEL_RANK[o.level] > LEVEL_RANK[row.level]) row.level = o.level;
  }
  return out;
}

/** 归属地一行：市 · 省 · 国家；内网 / 未知分开说。 */
export function geoLabel(geo: GeoInfo | null | undefined): string {
  if (!geo) return "未知";
  if (geo.private) return "内网";
  return [geo.city, geo.region, geo.country].filter(Boolean).join(" · ") || "未知";
}

export type VisitorScope = "all" | "page" | "api" | "unknown-geo";
export type VisitorSort = "requests" | "recent" | "pages";

/** 访客表筛选：按 IP / 归属地 / 运营商 / 来源 / 设备搜索，并支持四类范围。 */
export function filterVisitors(rows: VisitorIp[], query: string, scope: VisitorScope): VisitorIp[] {
  const q = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (scope === "page" && row.page_views === 0) return false;
    if (scope === "api" && row.api_requests === 0) return false;
    if (scope === "unknown-geo" && row.geo && !row.geo.private) return false;
    if (!q) return true;
    return [row.ip, geoLabel(row.geo), row.geo?.org, row.geo?.asn, row.source, row.device, row.browser, row.os]
      .join(" ").toLowerCase().includes(q);
  });
}

/** 访客表排序：默认请求最多，也可以按最近访问/页面浏览；同分按 IP 稳定排序。 */
export function sortVisitors(rows: VisitorIp[], sort: VisitorSort): VisitorIp[] {
  return [...rows].sort((a, b) => {
    if (sort === "recent") return Date.parse(b.last_at) - Date.parse(a.last_at) || b.requests - a.requests || (a.ip < b.ip ? -1 : 1);
    if (sort === "pages") return b.page_views - a.page_views || b.requests - a.requests || (a.ip < b.ip ? -1 : 1);
    return b.requests - a.requests || b.page_views - a.page_views || (a.ip < b.ip ? -1 : 1);
  });
}

/** 小时年龄 → 人话；null（读不到）显示 "—"，不冒充 0。 */
export function fmtAgeHours(h: number | null | undefined): string {
  if (h === null || h === undefined || !Number.isFinite(h)) return "—";
  if (h < 1) return `${Math.round(h * 60)} 分钟`;
  if (h < 48) return `${h.toFixed(1)} 小时`;
  return `${(h / 24).toFixed(1)} 天`;
}

/** CSV 单元格转义：含逗号 / 引号 / 换行时加引号并把内部引号翻倍。 */
export function csvCell(v: string | number | null | undefined): string {
  const t = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/** 访客表导出 CSV（带 BOM 防 Excel 中文乱码）；列与界面表格一致，归属地拍平为一列。 */
export function visitorsCsv(rows: VisitorIp[]): string {
  const head = ["IP", "归属地", "ASN/运营商", "来源", "设备", "浏览器", "系统", "请求", "页面", "API", "首次", "最近"];
  const lines = [head.join(",")];
  for (const r of rows) {
    lines.push([
      csvCell(r.ip), csvCell(geoLabel(r.geo)), csvCell([r.geo?.asn, r.geo?.org].filter(Boolean).join(" ")),
      csvCell(r.source), csvCell(r.device), csvCell(r.browser), csvCell(r.os),
      csvCell(r.requests), csvCell(r.page_views), csvCell(r.api_requests),
      csvCell(r.first_at), csvCell(r.last_at),
    ].join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

import type { AdminAuditEntry, AdminInviteCode, AdminManagedUser } from "./backend.ts";

/** 字节数 → 易读容量文案；非法值返回 "—"。 */
export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type InviteLifecycleStatus = "active" | "disabled" | "expired" | "exhausted";

export function inviteStatusOf(inv: AdminInviteCode, nowMs = Date.now()): InviteLifecycleStatus {
  if (inv.disabled) return "disabled";
  if (inv.expires_at && Date.parse(inv.expires_at) < nowMs) return "expired";
  if (inv.used_count >= inv.max_uses) return "exhausted";
  return "active";
}

export type AdminUserStatusFilter = "all" | "active" | "disabled";
export type AdminUserSort = "newest" | "last_login" | "chat_used" | "storage";

export function filterAdminUsers(
  users: AdminManagedUser[],
  query: string,
  status: AdminUserStatusFilter,
): AdminManagedUser[] {
  const q = query.trim().toLowerCase();
  return users.filter((u) => {
    if (status !== "all" && u.status !== status) return false;
    if (!q) return true;
    return [u.username, u.display_name, u.id].join(" ").toLowerCase().includes(q);
  });
}

export function sortAdminUsers(users: AdminManagedUser[], sort: AdminUserSort): AdminManagedUser[] {
  return [...users].sort((a, b) => {
    if (sort === "last_login") {
      const ta = a.last_login_at ? Date.parse(a.last_login_at) : 0;
      const tb = b.last_login_at ? Date.parse(b.last_login_at) : 0;
      return tb - ta || (a.username < b.username ? -1 : 1);
    }
    if (sort === "chat_used") {
      return b.today_chat_used - a.today_chat_used || b.thread_count - a.thread_count || (a.username < b.username ? -1 : 1);
    }
    if (sort === "storage") {
      return b.workspace_bytes - a.workspace_bytes || b.doc_count - a.doc_count || (a.username < b.username ? -1 : 1);
    }
    return Date.parse(b.created_at) - Date.parse(a.created_at) || (a.username < b.username ? -1 : 1);
  });
}

/** 管理员用户台账 CSV 导出（带 UTF-8 BOM）。 */
export function usersCsv(rows: AdminManagedUser[]): string {
  const head = ["用户ID", "用户名", "昵称", "状态", "今日对话", "日对话上限", "今日深度", "日深度上限", "资料上限(MB)", "在线会话", "云端会话", "资料数", "台账数", "磁盘占用(字节)", "注册时间", "最近登录"];
  const lines = [head.join(",")];
  for (const u of rows) {
    lines.push([
      csvCell(u.id), csvCell(u.username), csvCell(u.display_name), csvCell(u.status === "active" ? "正常" : "已停用"),
      csvCell(u.today_chat_used), csvCell(u.daily_chat_limit), csvCell(u.today_deep_used), csvCell(u.daily_deep_limit),
      csvCell(u.report_quota_mb), csvCell(u.active_sessions), csvCell(u.thread_count),
      csvCell(u.doc_count), csvCell(u.record_count), csvCell(u.workspace_bytes),
      csvCell(u.created_at), csvCell(u.last_login_at ?? ""),
    ].join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** 管理员审计日志 CSV 导出（带 UTF-8 BOM）。 */
export function auditLogsCsv(rows: AdminAuditEntry[]): string {
  const head = ["ID", "时间", "操作人", "动作", "目标", "详情", "来源IP"];
  const lines = [head.join(",")];
  for (const r of rows) {
    lines.push([
      csvCell(r.id), csvCell(r.at), csvCell(r.actor), csvCell(r.action),
      csvCell(r.target), csvCell(JSON.stringify(r.detail ?? {})), csvCell(r.ip),
    ].join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
