/**
 * /admin 管理员后台数据面板（2026-10-31；当晚按可观测性口径重构）。
 *
 * 展示：自动检查、访问趋势、时段分布、延迟分位、页面 / API / 慢端点、全量访客 IP 与归属地、
 * 来源、AI 用量与额度、研究完成率与阶段失败率、内容台账、服务器健康、数据质量与口径。
 * 交互：吸顶区块导航、告警一键定位、刷新倒计时、IP / 运行 ID 复制、访客筛选排序分页。
 * 🔴 真正的权限在服务端：页面进程给所有 /api/* 注入同一枚 Bearer，所以只藏菜单没用；
 *    `GET /admin/dashboard` 另有一道管理员 cookie 闸门（匿名 403，见 orchestrator/src/api.ts）。
 *   这里按身份决定"要不要请求"，只是不把敏感接口浪费在访客身上。
 * 🔴 不把"没有数据"显示成 0：后端有 available / quality 字段，这里如实展示。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Download, FileJson, Info, Pause, Play, RefreshCw, ShieldCheck,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { cn } from "@/lib/utils";
import { useAuth, type AuthState } from "@/lib/auth";
import { backend } from "@/lib/backend";
import { AdminOperationsHub } from "@/components/AdminOperationsHub";
import {
  ADMIN_SECTIONS, filterVisitors, fmtAgeHours, fmtDelta, fmtDuration, fmtHour, fmtInt, fmtMb, fmtMs, fmtMsMaybe, fmtPct,
  fmtPctValue, fmtWhen, geoLabel, observationLabel, pctWidth, sectionAlerts, sectionForObservation, sortVisitors, visitorsCsv,
  type AdminDashboard, type AdminSectionKey, type ObservationLevel, type VisitorIp, type VisitorScope, type VisitorSort,
} from "@/lib/admin";

const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted/50 disabled:opacity-50";

const RANGES: readonly { days: number; label: string }[] = [
  { days: 1, label: "今天" },
  { days: 7, label: "7 天" },
  { days: 14, label: "14 天" },
  { days: 30, label: "30 天" },
];

export interface AdminPageProps {
  auth: AuthState;
  data: AdminDashboard | null;
  loading?: boolean;
  error?: string;
  days?: number;
  auto?: boolean;
  /** 本页最近一次成功拉取数据的时间（浏览器时间，ISO） */
  lastUpdatedAt?: string | null;
  /** 距离下一次自动刷新的秒数；暂停时为 null */
  secondsToRefresh?: number | null;
  onDays?: (days: number) => void;
  onAuto?: (on: boolean) => void;
  onRetry?: () => void;
}

export function AdminPageView({
  auth, data, loading, error, days = 7, auto = true, lastUpdatedAt, secondsToRefresh, onDays, onAuto, onRetry,
}: AdminPageProps) {
  const admin = auth.role === "admin";
  const [hubView, setHubView] = useState<"all" | "ops" | "dashboard">("all");
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="后台数据"
        subtitle="管理员只读：自动检查、访问与访客、API 延迟、AI 用量与额度、研究运行、内容台账、服务器健康。完整 IP 仅管理员可见，口径见页面底部。"
        actions={admin && (
          <>
            <div className="flex items-center gap-1 rounded-lg border border-border p-0.5" aria-label="后台视图切换">
              {([
                { id: "all", label: "全部" },
                { id: "ops", label: "运营管理" },
                { id: "dashboard", label: "观测大盘" },
              ] as const).map((v) => (
                <button key={v.id} type="button" onClick={() => setHubView(v.id)} aria-pressed={hubView === v.id}
                  className={cn("rounded px-2 py-1 text-[11px]", hubView === v.id ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/50")}>
                  {v.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 rounded-lg border border-border p-0.5">
              {RANGES.map((r) => (
                <button key={r.days} type="button" onClick={() => onDays?.(r.days)} aria-pressed={days === r.days}
                  className={cn("rounded px-2 py-1 text-[11px]", days === r.days ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/50")}>
                  {r.label}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => onAuto?.(!auto)} aria-pressed={auto} className={BTN}>
              {auto ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {auto ? "自动刷新 60s" : "已暂停自动刷新"}
            </button>
            <button type="button" onClick={onRetry} disabled={loading} className={BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              {loading ? "汇总中…" : "刷新"}
            </button>
            <button type="button" disabled={!data} className={BTN}
              onClick={() => data && downloadText(`mive-terminal-dashboard-${data.window.days}d.json`, JSON.stringify(data, null, 2), "application/json")}>
              <FileJson className="h-3.5 w-3.5" />导出 JSON
            </button>
          </>
        )}
      />

      {admin && data && (
        <p className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <span>服务端快照 {fmtWhen(data.generated_at)}</span>
          <span>上次成功 {lastUpdatedAt ? fmtWhen(lastUpdatedAt) : "—"}</span>
          <span>{auto ? (secondsToRefresh === null || secondsToRefresh === undefined ? "自动刷新已开启" : `${secondsToRefresh} 秒后自动刷新`) : "自动刷新已暂停"}</span>
          <span>{data.cache.cached ? `服务端缓存命中（快照 ${data.cache.age_sec}s 前，有效期 ${data.cache.ttl_sec}s）` : "服务端新聚合"}</span>
        </p>
      )}
      {!auth.ready ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">正在确认身份…</p>
      ) : !admin ? (
        <GlassCard className="mx-auto mt-4 max-w-xl p-6 text-center">
          <ShieldCheck className="mx-auto h-8 w-8 text-primary" />
          <h2 className="mt-2 text-base font-semibold">后台数据只对管理员开放</h2>
          <p className="mt-1 text-xs leading-6 text-muted-foreground">
            普通用户与访客只能访问公开页面与各自的隔离工作区。登录管理员后才能查看后台指标并管理用户与邀请码。
          </p>
          <Link to="/login" className={cn(BTN, "mt-4 bg-primary/15 text-primary hover:bg-primary/25")}>
            去登录 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </GlassCard>
      ) : error && !data ? (
        <GlassCard className="mx-auto mt-4 max-w-xl p-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4" />
            <h2 className="text-sm font-semibold">后台数据没取到</h2>
          </div>
          <p role="alert" className="mt-2 break-words text-xs leading-6 text-muted-foreground">{error}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            常见原因：登录已过期（重新登录）、API 正在重启、或服务端读不到 nginx 日志。这里不会把失败显示成"没有数据"。
          </p>
          <button type="button" onClick={onRetry} className={cn(BTN, "mt-3")}>重试</button>
        </GlassCard>
      ) : !data ? (
        <div className="space-y-4">
          {hubView !== "dashboard" && <AdminOperationsHub onDashboardCacheCleared={onRetry} />}
          {hubView !== "ops" && <p role="status" className="p-4 text-sm text-muted-foreground">正在汇总后台数据…</p>}
        </div>
      ) : (
        <div className="space-y-4">
          {hubView !== "dashboard" && <AdminOperationsHub onDashboardCacheCleared={onRetry} />}
          {hubView !== "ops" && <Dashboard data={data} loading={loading} error={error} />}
        </div>
      )}
    </div>
  );
}

const LEVEL_RANK: Record<ObservationLevel, number> = { critical: 0, warn: 1, info: 2, ok: 3 };
const LEVEL_STYLE: Record<ObservationLevel, { box: string; chip: string }> = {
  critical: { box: "border-red-500/40 bg-red-500/10", chip: "bg-red-500/15 text-red-700 dark:text-red-300" },
  warn: { box: "border-amber-500/40 bg-amber-500/10", chip: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  info: { box: "border-sky-500/30 bg-sky-500/10", chip: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  ok: { box: "border-emerald-500/30 bg-emerald-500/10", chip: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
};

const DEVICE_LABEL: Record<string, string> = { desktop: "桌面", mobile: "手机", tablet: "平板", other: "其他" };
const BROWSER_LABEL: Record<string, string> = { Other: "其他" };
const OS_LABEL: Record<string, string> = { Other: "其他" };
const RUN_STATUS_LABEL: Record<string, string> = {
  complete: "完成", failed: "失败", running: "运行中", unknown: "未知", incomplete: "未完成", stale: "过期",
};

function Dashboard({ data, loading, error }: { data: AdminDashboard; loading?: boolean; error?: string }) {
  const t = data.traffic;
  const alerts = sectionAlerts(data.observations);
  const [flash, setFlash] = useState<AdminSectionKey | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const jump = useCallback((key: AdminSectionKey) => {
    const el = document.getElementById(`admin-${key}`);
    if (!el) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    el.focus({ preventScroll: true });
    setFlash(key);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1400);
  }, []);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const ai = data.ai;
  const runs = data.research.runs;
  const sys = data.system;
  const windowPageViews = t.daily.reduce((sum, d) => sum + d.page_views, 0);
  const observations = [...data.observations].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
  const delta = fmtDelta(t.today.page_views, t.yesterday_same_time.page_views);
  // since 为空 = 窗口内还没有任何带耗时字段的请求；此时分位显示 "—"，不拿 0 ms 充数。
  const latencyKnown = t.latency.since !== "";
  const latencyValue = (ms: number) => latencyKnown ? fmtMs(ms) : "—";

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          这次刷新失败，下面仍是上一次成功的数据：{error}
        </p>
      )}
      {loading && <p role="status" className="text-[11px] text-muted-foreground">正在刷新…</p>}

      <nav aria-label="后台区块" className="sticky top-0 z-20 -mx-1 overflow-x-auto border-y border-border bg-background/95 px-1 py-1.5 backdrop-blur">
        <div className="flex min-w-max gap-1">
          {ADMIN_SECTIONS.map((section) => {
            const alert = alerts[section.key];
            return (
              <button key={section.key} type="button" onClick={() => jump(section.key)} aria-controls={`admin-${section.key}`}
                className="inline-flex items-center gap-1 rounded-md border border-transparent px-2 py-1 text-[11px] text-muted-foreground hover:border-border hover:bg-muted/50 hover:text-foreground">
                {section.label}
                {alert.count > 0 && (
                  <span className={cn("rounded px-1 text-[9px] font-medium tabular-nums", LEVEL_STYLE[alert.level].chip)}>{alert.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      <Anchor id="checks" flash={flash}>
      <GlassCard>
        <SectionTitle
          title="自动检查"
          hint={`按确定性规则从本次快照生成，严重 → 警告 → 提示排序；生成于 ${fmtWhen(data.generated_at)}。`}
        />
        {observations.length === 0 ? (
          <p className="mt-2 text-[11px] text-muted-foreground">这次快照没有产生自动检查结果。</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {observations.map((o, i) => {
              const style = LEVEL_STYLE[o.level];
              const target = sectionForObservation(o.code);
              const targetLabel = ADMIN_SECTIONS.find((s) => s.key === target)?.label ?? "对应区块";
              return (
                <li key={`${o.code}-${i}`}>
                  <button type="button" onClick={() => jump(target)}
                    className={cn("flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors hover:bg-background/40", style.box)}
                    aria-label={`跳到${targetLabel}区块：${o.message}`}>
                    <LevelIcon level={o.level} />
                    <div className="min-w-0">
                      <span className={cn("mr-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium", style.chip)}>
                        {observationLabel(o.level)}
                      </span>
                      <span className="text-[11.5px] leading-5 text-foreground/90">{o.message}</span>
                    </div>
                    <span className="ml-auto shrink-0 text-[10px] text-primary">去查看 →</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </GlassCard>
      </Anchor>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
        <Stat
          label="今日页面浏览"
          value={fmtInt(t.today.page_views)}
          hint={`${fmtInt(t.today.page_requests)} 次页面请求 · ${fmtInt(t.today.uv)} 位访客${delta ? ` · 较昨日同期 ${delta}` : ""}`}
        />
        <Stat label="窗口页面浏览" value={fmtInt(windowPageViews)} hint={`独立访客 ${fmtInt(t.unique_ips)} · 活跃 IP ${fmtInt(t.active_ips)}`} />
        <Stat label="今日 API 请求" value={fmtInt(t.today.api_requests)} hint={`成功 API p95 ${latencyValue(t.latency.p95_ms)} · 耗时覆盖 ${fmtPct(t.latency.coverage)}`} />
        <Stat label="今日 AI 调用" value={fmtInt(ai.today.calls)} hint={`${fmtInt(ai.today.users)} 位使用者 · 错误 ${fmtInt(ai.today.errors)} · 被拒 ${fmtInt(ai.today.rejected)}`} />
        <Stat label="研究运行" value={fmtInt(runs.total)} hint={`完成率 ${fmtPct(data.research.completion_rate)} · 近 7 天 ${fmtInt(runs.last_7d)} · 失败 ${fmtInt(runs.failed)}`} />
        <Stat label="磁盘" value={`${sys.disk_used_pct}%`} hint={`剩余 ${sys.disk_free_gb} GB / ${sys.disk_total_gb} GB · 保留 ${sys.disk_reserved_gb} GB`} />
      </div>

      <Anchor id="traffic" flash={flash}>
      <GlassCard>
        <SectionTitle title={`访问趋势（最近 ${data.window.days} 天，含今天）`} hint={t.note} />
        <StackedBars
          rows={t.daily.map((d) => ({
            label: d.date.slice(5),
            hint: `${d.date}：页面浏览 ${d.page_views}，页面请求 ${d.page_requests}，API ${d.api_requests}，机器人 ${d.bot_requests}，4xx ${d.errors_4xx}，5xx ${d.errors_5xx}`,
            parts: [
              { name: "页面浏览", value: d.page_views, className: "bg-primary/70" },
              { name: "API 请求", value: d.api_requests, className: "bg-sky-500/60" },
              { name: "机器人", value: d.bot_requests, className: "bg-zinc-400/50" },
            ],
          }))}
        />
        {!t.available && (
          <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-700 dark:text-amber-300">{t.note}</p>
        )}
        <div className="mt-2 grid gap-2 md:grid-cols-3">
          <CompareBox
            title={`昨日同期（${t.yesterday_same_time.date} 至 ${t.yesterday_same_time.until_hour}）`}
            available={t.yesterday_same_time.available}
            rows={[
              ["页面浏览", fmtInt(t.yesterday_same_time.page_views)],
              ["API 请求", fmtInt(t.yesterday_same_time.api_requests)],
              ["访客", fmtInt(t.yesterday_same_time.uv)],
            ]}
          />
          <CompareBox
            title={`上一窗口（${t.previous.start.slice(5)} ~ ${t.previous.end.slice(5)}）`}
            available={t.previous.available}
            rows={[
              ["页面浏览", fmtInt(t.previous.page_views)],
              ["API 请求", fmtInt(t.previous.api_requests)],
              ["全部请求", fmtInt(t.previous.requests)],
              ["访客", fmtInt(t.previous.uv)],
            ]}
          />
          <div className="rounded-lg border border-border p-2">
            <p className="text-[10px] font-medium text-muted-foreground">窗口状态码（人类请求 / API）</p>
            <div className="mt-1 grid grid-cols-2 gap-2">
              <MiniList title="人类" rows={t.status.map((s) => ({ k: s.code, v: fmtInt(s.count) }))} empty="暂无" />
              <MiniList title="API" rows={t.status_api.map((s) => ({ k: s.code, v: fmtInt(s.count) }))} empty="暂无" />
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">机器人请求占 {fmtPct(t.bot_share)}（按 UA 识别，是下限）。</p>
          </div>
        </div>
      </GlassCard>
      </Anchor>

      <div className="grid gap-3 lg:grid-cols-3">
        <GlassCard className="lg:col-span-2">
          <SectionTitle title={`今日时段分布（${data.window.today}）`} hint="按东八区小时聚合；机器人单独一条，不与人类流量混算。" />
          <StackedBars
            compact
            height={56}
            labelEvery={3}
            rows={t.hourly.map((h) => ({
              label: h.hour,
              hint: `${fmtHour(h.hour)}：页面浏览 ${h.page_views}，API ${h.api_requests}，机器人 ${h.bot_requests}`,
              parts: [
                { name: "页面浏览", value: h.page_views, className: "bg-primary/70" },
                { name: "API 请求", value: h.api_requests, className: "bg-sky-500/60" },
                { name: "机器人", value: h.bot_requests, className: "bg-zinc-400/50" },
              ],
            }))}
          />
        </GlassCard>
        <Anchor id="api" flash={flash}>
        <GlassCard>
          <SectionTitle
            title="API 延迟（成功请求）"
            hint={`只取 2xx 的 nginx $request_time；覆盖 ${fmtPct(t.latency.coverage)}${t.latency.since ? `，最早 ${fmtWhen(t.latency.since)}` : "，还没有带耗时的请求"}。`}
          />
          <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
            <Metric label="p50" value={latencyValue(t.latency.p50_ms)} />
            <Metric label="p95" value={latencyValue(t.latency.p95_ms)} />
            <Metric label="最慢" value={latencyValue(t.latency.max_ms)} />
            <Metric label="上游 p95" value={latencyValue(t.latency.upstream_p95_ms)} hint="nginx $upstream_response_time" />
          </div>
          {t.latency.coverage < 0.5 && (
            <p className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-4 text-amber-700 dark:text-amber-300">
              耗时字段覆盖不足一半：确认 vra_combined 日志格式已生效，否则分位只代表新格式那一段日志。
            </p>
          )}
        </GlassCard>
        </Anchor>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <GlassCard>
          <SectionTitle title="热门页面" hint="只统计页面请求（不含 API 与静态资源）；浏览 = 2xx，3xx 跳转只算请求。" />
          <Table
            head={["路径", "浏览", "请求"]}
            rows={t.top_pages.map((r) => [
              <span className="break-all font-mono text-[10.5px]">{r.path}</span>,
              fmtInt(r.views),
              fmtInt(r.requests),
            ])}
            empty="窗口内还没有页面访问"
          />
        </GlassCard>
        <GlassCard>
          <SectionTitle title="API 端点" hint="动态 ID 已归一化为 :id；错误含 4xx/5xx；p95 只算成功调用。" />
          <Table
            head={["端点", "调用", "错误", "p95"]}
            rows={t.top_api.map((r) => [
              <span className="break-all font-mono text-[10.5px]">{r.path}</span>,
              fmtInt(r.calls),
              <span className={r.errors > 0 ? "text-amber-600 dark:text-amber-300" : ""}>{fmtInt(r.errors)}</span>,
              fmtMsMaybe(r.p95_ms),
            ])}
            empty="窗口内还没有 API 调用"
          />
        </GlassCard>
        <GlassCard>
          <SectionTitle title="慢端点" hint="按成功调用的 p95 排序；最慢列是窗口内单次最大耗时。" />
          <Table
            head={["端点", "调用", "p95", "最慢"]}
            rows={t.slow_api.map((r) => [
              <span className="break-all font-mono text-[10.5px]">{r.path}</span>,
              fmtInt(r.calls),
              fmtMs(r.p95_ms),
              fmtMs(r.max_ms),
            ])}
            empty="还没有可用于分位的成功调用"
          />
        </GlassCard>
        <Anchor id="visitors" flash={flash} className="lg:col-span-2">
        <GlassCard>
          <SectionTitle title={`访客 IP（${fmtInt(t.ips.total)} 个）`} hint="只给管理员；机器人与本机调用不计入人类请求。归属地为离线库粗定位，VPN / 代理会失真。" />
          <GeoSummary geo={t.geo} error={data.quality.geo.error} asOf={data.quality.geo.city_build_at} />
          <VisitorTable rows={t.ips.items} total={t.ips.total} truncated={t.ips.truncated} geoAvailable={t.geo.available} />
        </GlassCard>
        </Anchor>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <GlassCard>
          <SectionTitle title="来源" hint="只按页面请求的 Referer；站内跳转与直接访问分开。" />
          <MiniList title="外链来源" rows={t.referrers.external.map((r) => ({ k: r.host, v: fmtInt(r.count) }))} empty="没有外部来源" />
          <MiniList title="站内跳转" rows={t.referrers.internal.map((r) => ({ k: r.host, v: fmtInt(r.count) }))} empty="没有站内跳转" className="mt-2" />
          <p className="mt-2 text-[11px] text-muted-foreground">直接访问 <b className="text-foreground">{fmtInt(t.referrers.direct)}</b></p>
        </GlassCard>
        <GlassCard>
          <SectionTitle title="机器人" hint="按 UA 识别；UA 可伪装，所以这是下限，不是全量。" />
          <MiniList
            title="抓取来源"
            rows={t.bots.map((b) => ({ k: b.name, v: `${fmtInt(b.count)} · ${fmtPct(b.share)}` }))}
            empty="没有识别到机器人"
          />
          <p className="mt-2 text-[11px] text-muted-foreground">窗口机器人占比 <b className="text-foreground">{fmtPct(t.bot_share)}</b>（含 UA 缺失）。</p>
        </GlassCard>
        <GlassCard>
          <SectionTitle title="设备与系统" hint="按页面请求的 UA 粗分，只用于观察占比。" />
          <div className="grid grid-cols-3 gap-2">
            <MiniList title="设备" rows={t.devices.map((d) => ({ k: DEVICE_LABEL[d.name] ?? d.name, v: fmtInt(d.count) }))} empty="暂无" />
            <MiniList title="浏览器" rows={t.browsers.map((b) => ({ k: BROWSER_LABEL[b.name] ?? b.name, v: fmtInt(b.count) }))} empty="暂无" />
            <MiniList title="系统" rows={t.os.map((o) => ({ k: OS_LABEL[o.name] ?? o.name, v: fmtInt(o.count) }))} empty="暂无" />
          </div>
        </GlassCard>
      </div>

      <Anchor id="ai" flash={flash}>
      <GlassCard>
        <SectionTitle
          title="AI 用量"
          hint="被护栏拒绝只留痕、不计调用；平均与分位只用成功调用，错误率按真实调用算。"
        />
        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4 lg:grid-cols-8">
          <Metric label="窗口调用" value={fmtInt(ai.totals.calls)} hint={`${fmtInt(ai.totals.users)} 个 IP`} />
          <Metric label="平均" value={fmtMs(ai.avg_ms)} />
          <Metric label="p50" value={fmtMs(ai.p50_ms)} />
          <Metric label="p95" value={fmtMs(ai.p95_ms)} />
          <Metric label="最慢" value={fmtMs(ai.max_ms)} />
          <Metric label="错误率" value={fmtPct(ai.error_rate)} hint={`${fmtInt(ai.totals.errors)} 次错误`} />
          <Metric label="被拒率" value={fmtPct(ai.rejected_rate)} hint={`${fmtInt(ai.totals.rejected)} 次 429`} />
          <Metric label="最近调用" value={ai.latest_at ? fmtWhen(ai.latest_at) : "—"} />
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-border p-2.5">
            <p className="text-[10px] font-medium text-muted-foreground">AI 额度（今日，东八区切日）</p>
            <div className="mt-2 space-y-2.5">
              <QuotaBar
                label="每 IP 最高用量"
                used={ai.quota.today.max_ip_calls}
                total={ai.quota.limits.per_ip}
                pct={ai.quota.today.per_ip_used_pct}
                hint={`已用 ${fmtPctValue(ai.quota.today.per_ip_used_pct)}${ai.quota.today.max_ip ? ` · 最高用量 IP ${ai.quota.today.max_ip}` : " · 今天还没有调用"}`}
              />
              <QuotaBar
                label="全站今日用量"
                used={ai.quota.today.calls}
                total={ai.quota.limits.total}
                pct={ai.quota.today.total_used_pct}
                hint={`已用 ${fmtPctValue(ai.quota.today.total_used_pct)} · 用满后所有人都会被 429；被拒绝的请求不计数。`}
              />
            </div>
          </div>
          <div>
            <p className="text-[10px] font-medium text-muted-foreground">每日调用（成功 / 错误 / 被拒）</p>
            <StackedBars
              compact
              height={56}
              rows={ai.daily.map((d) => ({
                label: d.date.slice(5),
                hint: `${d.date}：调用 ${d.calls}，使用者 ${d.users}，错误 ${d.errors}，被拒 ${d.rejected}`,
                parts: [
                  { name: "成功调用", value: Math.max(0, d.calls - d.errors), className: "bg-violet-500/60" },
                  { name: "错误", value: d.errors, className: "bg-red-500/70" },
                  { name: "被拒", value: d.rejected, className: "bg-amber-500/70" },
                ],
              }))}
            />
          </div>
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div>
            <p className="mb-1 text-[10px] font-medium text-muted-foreground">按路由</p>
            <Table
              head={["路由", "调用", "错误", "被拒", "平均", "p95"]}
              rows={ai.by_route.map((r) => [
                <span className="break-all font-mono text-[10.5px]">{r.route}</span>,
                fmtInt(r.calls),
                <span className={r.errors > 0 ? "text-amber-600 dark:text-amber-300" : ""}>{fmtInt(r.errors)}</span>,
                fmtInt(r.rejected),
                fmtMs(r.avg_ms),
                fmtMs(r.p95_ms),
              ])}
              empty="还没有 AI 调用"
            />
          </div>
          <div>
            <p className="mb-1 text-[10px] font-medium text-muted-foreground">用量 IP Top 10（含被拒）</p>
            <Table
              head={["IP", "归属地", "调用", "被拒"]}
              rows={ai.top_ips.map((r) => [
                <span className="inline-flex items-center gap-1">
                  <span className="break-all font-mono text-[10.5px]">{r.ip}</span>
                  <CopyButton value={r.ip} label="IP" />
                </span>,
                <span title={[r.geo?.asn, r.geo?.org].filter(Boolean).join(" ")}>
                  {geoLabel(r.geo)}
                  {r.geo?.org && <span className="block text-[9.5px] text-muted-foreground">{r.geo.org}</span>}
                </span>,
                fmtInt(r.calls),
                <span className={r.rejected > 0 ? "text-amber-600 dark:text-amber-300" : ""}>{fmtInt(r.rejected)}</span>,
              ])}
              empty="还没有 AI 调用"
            />
          </div>
        </div>
      </GlassCard>
      </Anchor>

      <div className="grid gap-3 lg:grid-cols-2">
        <Anchor id="research" flash={flash}>
        <GlassCard>
          <SectionTitle
            title="研究运行"
            hint={`窗口内启动 ${fmtInt(data.research.daily.reduce((s, d) => s + d.started, 0))} 次；完成率 = 完成 / 全部运行（含未完成与失败）。`}
          />
          <div className="mt-2 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-4">
            <Metric label="总运行" value={fmtInt(runs.total)} />
            <Metric label="完成" value={fmtInt(runs.complete)} />
            <Metric label="失败" value={fmtInt(runs.failed)} />
            <Metric label="未完成" value={fmtInt(runs.incomplete)} />
            <Metric label="完成率" value={fmtPct(data.research.completion_rate)} />
            <Metric label="时长 p50" value={fmtDuration(data.research.durations.p50_sec)} />
            <Metric label="时长 p95" value={fmtDuration(data.research.durations.p95_sec)} />
            <Metric label="最长" value={fmtDuration(data.research.durations.max_sec)} />
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <p className="text-[10px] font-medium text-muted-foreground">每日启动 / 完成 / 失败（按启动日归属）</p>
              <StackedBars
                compact
                height={48}
                rows={data.research.daily.map((d) => ({
                  label: d.date.slice(5),
                  hint: `${d.date}：启动 ${d.started}，完成 ${d.complete}，失败 ${d.failed}`,
                  parts: [
                    { name: "启动", value: d.started, className: "bg-sky-500/60" },
                    { name: "完成", value: d.complete, className: "bg-emerald-500/60" },
                    { name: "失败", value: d.failed, className: "bg-red-500/60" },
                  ],
                }))}
              />
            </div>
            <MiniList title="使用引擎" rows={data.research.engines.map((e) => ({ k: e.engine, v: fmtInt(e.count) }))} mono empty="暂无" />
          </div>
          <div className="mt-3">
            <p className="mb-1 text-[10px] font-medium text-muted-foreground">阶段失败率</p>
            <Table
              head={["阶段", "完成", "未完成", "失败", "失败率"]}
              rows={data.research.stages.map((s) => [
                s.stage,
                fmtInt(s.complete),
                fmtInt(s.incomplete),
                <span className={s.failed > 0 ? "text-amber-600 dark:text-amber-300" : ""}>{fmtInt(s.failed)}</span>,
                fmtPct(s.failure_rate),
              ])}
              empty="还没有阶段数据"
            />
          </div>
        </GlassCard>
        </Anchor>
        <GlassCard>
          <RecentRuns runs={data.research.recent} />
          <p className="mt-2 break-all text-[10px] text-muted-foreground">最近运行清单来自 <code>.local/runs/*/manifest.json</code>；坏清单会在数据质量里单列。</p>
        </GlassCard>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Anchor id="content" flash={flash}>
        <GlassCard>
          <SectionTitle title="内容与台账" hint="数字来自 .local；内容扫描有 5 分钟缓存，状态在数据质量里。" />
          <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Metric label="报告" value={fmtInt(data.content.reports)} />
            <Metric label="知识库公司" value={fmtInt(data.content.knowledge_companies)} />
            <Metric label="网页对话留档" value={fmtInt(data.content.chat_web)} />
            <Metric label="提醒" value={fmtInt(data.content.notify.total)} hint={`24 小时 ${fmtInt(data.content.notify.last_24h)}`} />
            <Metric label="MCP 文件" value={fmtInt(data.content.mcp_files)} hint={fmtMb(data.content.mcp_mb)} />
            <Metric label="快照" value={`${data.content.snapshots_mb} MB`} />
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {data.content.ledger.length === 0 ? <span className="text-[11px] text-muted-foreground">台账还没有记录</span> : data.content.ledger.map((l) => (
              <span key={l.kind} className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{l.kind} <b className="text-foreground">{fmtInt(l.count)}</b></span>
            ))}
          </div>
        </GlassCard>
        </Anchor>
        <Anchor id="system" flash={flash}>
        <GlassCard>
          <SectionTitle title="服务器" hint="本机直读，不经过外部监控服务；可用内存按 MemAvailable 口径。" />
          <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground sm:grid-cols-3">
            <Metric label="主机" value={sys.hostname} />
            <Metric label="平台" value={sys.platform} />
            <Metric label="Node" value={sys.node} />
            <Metric label="CPU" value={`${sys.cpu_count} 核`} />
            <Metric label="系统运行" value={fmtDuration(sys.uptime_sec)} />
            <Metric label="API 运行" value={fmtDuration(sys.api_uptime_sec)} />
            <Metric label="负载（1/5/15 分）" value={sys.load.join(" / ")} />
            <Metric label="每核负载" value={(sys.load_per_core[0] ?? 0).toFixed(2)} hint={sys.load_per_core.map((v) => v.toFixed(2)).join(" / ")} />
            <Metric label="内存已用" value={`${sys.mem_used_pct}%`} hint={`总量 ${fmtMb(sys.mem_total_mb)}`} />
            <Metric label="可用内存" value={fmtMb(sys.mem_available_mb)} hint="MemAvailable" />
            <Metric label="磁盘已用" value={`${sys.disk_used_pct}%`} hint={`剩余 ${sys.disk_free_gb} / ${sys.disk_total_gb} GB`} />
            <Metric label="磁盘保留" value={`${sys.disk_reserved_gb} GB`} hint="root 保留块，普通用户不可写" />
            <Metric label="inode" value={`${sys.inode_used_pct}%`} hint={`剩余 ${fmtInt(sys.inode_free)} / 总 ${fmtInt(sys.inode_total)}`} />
            <Metric label="进程内存（RSS）" value={fmtMb(sys.api_rss_mb)} hint={`堆 ${fmtMb(sys.api_heap_used_mb)} / ${fmtMb(sys.api_heap_total_mb)}`} />
          </div>
        </GlassCard>
        </Anchor>
      </div>

      <Anchor id="ops" flash={flash}>
        <OpsPanel ops={data.ops} />
      </Anchor>

      <Anchor id="quality" flash={flash}>
      <GlassCard>
        <SectionTitle title="数据质量" hint="先看这里，再看数字：读不到、坏行、字段缺失都在这里说清楚。" />
        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <QualityBox
            title="访问日志"
            ok={data.quality.access.available}
            rows={[
              ["文件", `${fmtInt(data.quality.access.files.length)} 个`],
              ["起始", data.quality.access.since ? fmtWhen(data.quality.access.since) : "—"],
              ["最新", data.quality.access.latest_at ? fmtWhen(data.quality.access.latest_at) : "—"],
              ["坏行", fmtInt(data.quality.access.bad_lines)],
              ["延迟覆盖", fmtPct(data.quality.access.latency_coverage)],
            ]}
          />
          <QualityBox
            title="AI 账本"
            ok={data.quality.ai.available}
            rows={[
              ["最新", data.quality.ai.latest_at ? fmtWhen(data.quality.ai.latest_at) : "—"],
              ["坏行", fmtInt(data.quality.ai.bad_lines)],
            ]}
          />
          <QualityBox
            title="研究清单"
            ok={data.quality.research.available}
            rows={[
              ["最新", data.quality.research.latest_at ? fmtWhen(data.quality.research.latest_at) : "—"],
              ["坏清单", fmtInt(data.quality.research.bad_manifests)],
            ]}
          />
          <QualityBox
            title="内容缓存"
            ok={data.quality.content.available}
            rows={[
              ["截至", fmtWhen(data.quality.content.as_of)],
              ["状态", data.quality.content.cached ? "缓存命中（5 分钟内复用）" : "本次扫描"],
              ["扫描耗时", `${fmtInt(data.quality.content.scan_ms)} ms`],
            ]}
          />
          <QualityBox
            title="归属地库"
            ok={data.quality.geo.available}
            rows={[
              ["城市库", data.quality.geo.city_db || "—"],
              ["构建", data.quality.geo.city_build_at ? data.quality.geo.city_build_at.slice(0, 10) : "—"],
              ["ASN 库", data.quality.geo.asn_db || "—"],
              ["说明", data.quality.geo.error ? "见自动检查" : "离线查询，不发第三方"],
            ]}
          />
        </div>
      </GlassCard>
      </Anchor>

      <GlassCard className="text-[11px] leading-5 text-muted-foreground">
        <p>
          <b className="text-foreground">口径</b>：页面浏览只算 2xx 页面请求（3xx 跳转只算页面请求，避免把 HTTP→HTTPS 重复算成访问），API / 静态资源 / 机器人各自单列；
          页面请求包含 4xx/5xx，用来发现"页面打不开"。UV 按看过页面的 IP 去重（NAT 会低估、动态 IP 会高估）。
          延迟只取成功 API 的 nginx <code>$request_time</code>，上游耗时来自 <code>$upstream_response_time</code>；没有耗时样本时显示 "—"。
          访问日志按站点独立落盘（<code>mive.top.access.log</code>），同机其他站点的流量不会混进来。
          AI 使用者按账本里的 IP 近似，被护栏拒绝的请求只留痕、不计数。日期按东八区（UTC+08:00）切分。
          IP 归属地为本地离线库的城市级粗定位，仅管理员可见，不发给第三方；VPN / 代理会失真，不能当作精确位置或用户画像。
          数据来源 <a href="https://db-ip.com" target="_blank" rel="noreferrer noopener" className="text-primary hover:underline">IP Geolocation by DB-IP</a>（CC BY 4.0）。
        </p>
        <p className="mt-1">
          窗口 {data.window.start} ~ {data.window.end} · 今日 {data.window.today} · 时区 {data.window.timezone} ·
          汇总于 {fmtWhen(data.generated_at)} · 页面不保存任何数据，也不写 localStorage。
        </p>
      </GlassCard>
    </div>
  );
}

function LevelIcon({ level }: { level: ObservationLevel }) {
  if (level === "critical") return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" aria-hidden />;
  if (level === "warn") return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />;
  if (level === "info") return <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-500" aria-hidden />;
  return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-hidden />;
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <GlassCard className="p-3">
      <p className="text-[10px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 truncate text-[10px] text-muted-foreground" title={hint}>{hint}</p>}
    </GlassCard>
  );
}

function Metric({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] text-muted-foreground">{label}</p>
      <p className="truncate text-[12px] font-semibold tabular-nums text-foreground" title={typeof value === "string" ? value : undefined}>{value}</p>
      {hint && <p className="truncate text-[10px] text-muted-foreground" title={hint}>{hint}</p>}
    </div>
  );
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className="text-sm font-semibold">{title}</h2>
      {hint && <p className="text-[10px] leading-4 text-muted-foreground">{hint}</p>}
    </div>
  );
}

function CompareBox({ title, available, rows }: { title: string; available: boolean; rows: [string, string][] }) {
  return (
    <div className="rounded-lg border border-border p-2">
      <p className="text-[10px] font-medium text-muted-foreground">{title}</p>
      {!available ? (
        <p className="mt-1 text-[11px] text-muted-foreground">这段时间没有可对比的日志</p>
      ) : (
        <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-semibold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function QuotaBar({ label, used, total, pct, hint }: { label: string; used: number; total: number; pct: number; hint?: string }) {
  const unlimited = total <= 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-semibold tabular-nums">{unlimited ? "不限" : `${fmtInt(used)} / ${fmtInt(total)}`}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted" role="presentation">
        <div
          className={cn("h-1.5 rounded", unlimited ? "bg-muted-foreground/30" : pct >= 80 ? "bg-red-500" : pct >= 60 ? "bg-amber-500" : "bg-primary/70")}
          style={{ width: `${unlimited ? 0 : pctWidth(pct)}%` }}
        />
      </div>
      {hint && <p className="mt-1 text-[10px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function QualityBox({ title, ok, rows }: { title: string; ok: boolean; rows: [string, string][] }) {
  return (
    <div className={cn("rounded-lg border p-2", ok ? "border-border" : "border-amber-500/40 bg-amber-500/10")}>
      <p className="flex items-center gap-1 text-[10px] font-medium">
        {ok ? <CheckCircle2 className="h-3 w-3 text-emerald-500" aria-hidden /> : <AlertTriangle className="h-3 w-3 text-amber-500" aria-hidden />}
        {title} <span className="text-muted-foreground">{ok ? "可用" : "读不到"}</span>
      </p>
      <dl className="mt-1 space-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-2 text-[11px]">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="text-right font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface BarRow {
  label: string;
  hint: string;
  parts: { name: string; value: number; className: string }[];
}

function StackedBars({
  rows, height = 72, compact = false, labelEvery = 1,
}: { rows: BarRow[]; height?: number; compact?: boolean; labelEvery?: number }) {
  const totals = rows.map((r) => r.parts.reduce((sum, p) => sum + p.value, 0));
  const max = Math.max(1, ...totals);
  const legend = rows[0]?.parts ?? [];
  return (
    <div>
      <div className={cn("mt-2 flex items-end gap-1", compact ? "gap-0.5" : "gap-1.5")} aria-label="趋势图">
        {rows.map((row, i) => {
          const total = totals[i] ?? 0;
          const showLabel = i % labelEvery === 0;
          return (
            <div key={`${row.label}-${i}`} title={row.hint} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
              {!compact && <span className="text-[10px] tabular-nums">{fmtInt(total)}</span>}
              <div
                className="flex w-full flex-col-reverse overflow-hidden rounded-t bg-muted/30"
                style={{ height: `${Math.max(2, Math.round((total / max) * height))}px` }}
              >
                {row.parts.map((p) => (
                  <div
                    key={p.name}
                    className={p.className}
                    style={{ height: `${total > 0 ? (p.value / total) * 100 : 0}%` }}
                  />
                ))}
              </div>
              <span className={cn("h-3 w-full truncate text-center text-[9px] text-muted-foreground", !showLabel && "invisible")}>
                {row.label}
              </span>
            </div>
          );
        })}
      </div>
      {legend.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          {legend.map((p) => (
            <span key={p.name} className="inline-flex items-center gap-1">
              <span className={cn("h-2 w-2 rounded-sm", p.className)} aria-hidden /> {p.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function MiniList({ title, rows, empty, mono, className }: {
  title: string; rows: { k: string; v: ReactNode }[]; empty: string; mono?: boolean; className?: string;
}) {
  return (
    <div className={className}>
      <p className="mb-1 text-[10px] font-medium text-muted-foreground">{title}</p>
      {rows.length === 0 ? <p className="text-[11px] text-muted-foreground">{empty}</p> : (
        <ul className="space-y-0.5">
          {rows.map((r, i) => (
            <li key={`${r.k}-${i}`} className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className={cn("min-w-0 truncate", mono && "font-mono text-[10px]")} title={r.k}>{r.k}</span>
              <b className="shrink-0 tabular-nums">{r.v}</b>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty: string }) {
  if (rows.length === 0) return <p className="mt-2 text-[11px] text-muted-foreground">{empty}</p>;
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-left text-[11px]">
        <thead>
          <tr className="text-[10px] text-muted-foreground">
            {head.map((h) => <th key={h} scope="col" className="border-b border-border pb-1 pr-3 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border/50 last:border-0">
              {row.map((cell, j) => <td key={j} className="py-1 pr-3 align-top">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Anchor({ id, flash, className, children }: {
  id: AdminSectionKey; flash: AdminSectionKey | null; className?: string; children: ReactNode;
}) {
  return (
    <section id={`admin-${id}`} tabIndex={-1} aria-label={`${ADMIN_SECTIONS.find((s) => s.key === id)?.label ?? id}区块`}
      className={cn("scroll-mt-20 rounded-lg outline-none", flash === id && "ring-2 ring-primary/60 ring-offset-2 ring-offset-background", className)}>
      {children}
    </section>
  );
}

async function writeClipboard(value: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  if (typeof document === "undefined") throw new Error("当前环境不支持复制");
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(area);
  if (!ok) throw new Error("浏览器拒绝了复制");
}

/** 浏览器端下载（不经过服务端）：导出只把已取到的数据落盘，不新增任何接口。 */
function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"idle" | "ok" | "bad">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await writeClipboard(value);
      setState("ok");
    } catch {
      setState("bad");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1600);
  };
  return (
    <button type="button" onClick={() => void copy()}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={state === "ok" ? `${label}已复制` : `复制${label} ${value}`}
      title={state === "ok" ? "已复制" : state === "bad" ? "复制失败，请手动选择" : `复制${label}`}>
      {state === "ok" ? <Check className="h-3 w-3 text-emerald-500" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
    </button>
  );
}

function GeoSummary({ geo, error, asOf }: {
  geo: AdminDashboard["traffic"]["geo"]; error: string; asOf: string;
}) {
  if (!geo.available) {
    return (
      <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-5 text-amber-700 dark:text-amber-300">
        归属地库不可用：{error || "未安装离线库"}。IP 与访问统计照常显示。
      </p>
    );
  }
  const list = (title: string, rows: { name: string; ips: number; page_views: number }[]) => {
    const max = Math.max(1, ...rows.map((r) => r.ips));
    return (
      <div>
        <p className="mb-1 text-[10px] font-medium text-muted-foreground">{title}</p>
        {rows.length === 0 ? <p className="text-[11px] text-muted-foreground">窗口内还没有可定位的访客</p> : (
          <ul className="space-y-1">
            {rows.map((r) => (
              <li key={r.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
                <div className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="truncate" title={r.name}>{r.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{fmtInt(r.ips)} IP · {fmtInt(r.page_views)} 浏览</span>
                  </div>
                  <div className="mt-0.5 h-1 overflow-hidden rounded bg-muted">
                    <div className="h-1 rounded bg-primary/60" style={{ width: `${Math.round(r.ips / max * 100)}%` }} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };
  return (
    <div className="mb-3 rounded-lg border border-border/60 bg-muted/20 p-2.5">
      <p className="mb-2 text-[10px] text-muted-foreground">
        归属地按独立 IP 统计（离线库粗定位，城市级；VPN / 代理会失真）{asOf ? ` · 库构建于 ${asOf.slice(0, 10)}` : ""}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {list("国家 / 地区", geo.countries.map((c) => ({ name: c.name, ips: c.ips, page_views: c.page_views })))}
        {list("省 / 州", geo.regions.map((r) => ({ name: r.name, ips: r.ips, page_views: r.page_views })))}
      </div>
    </div>
  );
}

function VisitorTable({ rows, total, truncated, geoAvailable }: {
  rows: VisitorIp[]; total: number; truncated: boolean; geoAvailable: boolean;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<VisitorScope>("all");
  const [sort, setSort] = useState<VisitorSort>("requests");
  const [page, setPage] = useState(0);
  const pageSize = 15;
  const filtered = useMemo(() => sortVisitors(filterVisitors(rows, query, scope), sort), [rows, query, scope, sort]);
  useEffect(() => { setPage(0); }, [query, scope, sort]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * pageSize, current * pageSize + pageSize);
  const from = filtered.length === 0 ? 0 : current * pageSize + 1;
  const to = Math.min(filtered.length, (current + 1) * pageSize);
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[15rem] flex-1 items-center gap-2 text-[11px] text-muted-foreground">
          筛选
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="IP / 城市 / 运营商 / 来源 / 设备"
            aria-label="筛选访客"
            className="w-full rounded border border-border/70 bg-background px-2 py-1 text-xs text-foreground" />
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          范围
          <select value={scope} onChange={(event) => setScope(event.target.value as VisitorScope)} aria-label="访客范围"
            className="rounded border border-border/70 bg-background px-2 py-1 text-xs text-foreground">
            <option value="all">全部</option>
            <option value="page">有页面浏览</option>
            <option value="api">仅 API</option>
            <option value="unknown-geo">归属地未知</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          排序
          <select value={sort} onChange={(event) => setSort(event.target.value as VisitorSort)} aria-label="访客排序"
            className="rounded border border-border/70 bg-background px-2 py-1 text-xs text-foreground">
            <option value="requests">请求最多</option>
            <option value="recent">最近访问</option>
            <option value="pages">页面最多</option>
          </select>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <p className="text-[10px] text-muted-foreground">
          显示 {fmtInt(from)}–{fmtInt(to)} / {fmtInt(filtered.length)} 个访客
          {truncated ? `（窗口内共 ${fmtInt(total)} 个，表格只返回前 500 个）` : ""}
          {!geoAvailable ? " · 归属地库未安装" : ""}
        </p>
        <button type="button" className={BTN} disabled={filtered.length === 0}
          onClick={() => downloadText(`visitors-${new Date().toISOString().slice(0, 10)}.csv`, visitorsCsv(filtered), "text/csv;charset=utf-8")}>
          <Download className="h-3.5 w-3.5" />导出当前筛选 CSV
        </button>
      </div>
      <div className="mt-1 max-h-[62vh] overflow-auto rounded border border-border/60">
        <table className="w-full min-w-[1080px] border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-card">
            <tr className="border-b border-border text-left text-muted-foreground">
              <th scope="col" className="px-2 py-2 font-medium">IP</th>
              <th scope="col" className="px-2 py-2 font-medium">归属地 / 网络</th>
              <th scope="col" className="px-2 py-2 font-medium">来源</th>
              <th scope="col" className="px-2 py-2 font-medium">设备</th>
              <th scope="col" className="px-2 py-2 font-medium">请求</th>
              <th scope="col" className="px-2 py-2 font-medium">页面</th>
              <th scope="col" className="px-2 py-2 font-medium">API</th>
              <th scope="col" className="px-2 py-2 font-medium">首次</th>
              <th scope="col" className="px-2 py-2 font-medium">最近</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.ip} className="border-b border-border/50 align-top last:border-0">
                <td className="whitespace-nowrap px-2 py-1.5">
                  <span className="inline-flex items-center gap-1">
                    <span className="font-mono text-[11px]">{row.ip}</span>
                    <CopyButton value={row.ip} label="IP" />
                  </span>
                </td>
                <td className="px-2 py-1.5">
                  <div>{geoLabel(row.geo)}</div>
                  {(row.geo?.org || row.geo?.asn) && <div className="text-[9.5px] text-muted-foreground">{[row.geo?.asn, row.geo?.org].filter(Boolean).join(" · ")}</div>}
                </td>
                <td className="px-2 py-1.5 text-muted-foreground" title={row.source}>{row.source}</td>
                <td className="px-2 py-1.5 text-muted-foreground">
                  {DEVICE_LABEL[row.device] ?? row.device}
                  <span className="block text-[9.5px]">{row.browser} · {row.os}</span>
                </td>
                <td className="px-2 py-1.5 tabular-nums">{fmtInt(row.requests)}</td>
                <td className="px-2 py-1.5 tabular-nums">{fmtInt(row.page_views)}</td>
                <td className="px-2 py-1.5 tabular-nums">{fmtInt(row.api_requests)}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{fmtWhen(row.first_at)}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{fmtWhen(row.last_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="p-4 text-xs text-muted-foreground">没有匹配的访客。</p>}
      </div>
      <div className="mt-2 flex items-center justify-end gap-2 text-[11px] text-muted-foreground">
        <button type="button" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0}
          className={BTN} aria-label="上一页访客"><ChevronLeft className="h-3.5 w-3.5" />上一页</button>
        <span>第 {current + 1} / {pages} 页</span>
        <button type="button" onClick={() => setPage(Math.min(pages - 1, current + 1))} disabled={current >= pages - 1}
          className={BTN} aria-label="下一页访客">下一页<ChevronRight className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}

const RUN_FILTERS: readonly { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "complete", label: "完成" },
  { key: "incomplete", label: "未完成" },
  { key: "failed", label: "失败" },
  { key: "stale", label: "过期" },
];

/** 最近运行：状态筛选 + 直达证据查看器（/runs/:id/viewer 走管理员 cookie 只读白名单）。 */
function RecentRuns({ runs }: { runs: AdminDashboard["research"]["recent"] }) {
  const [filter, setFilter] = useState("all");
  const shown = filter === "all" ? runs : runs.filter((r) => r.status === filter);
  return (
    <div>
      <SectionTitle title="最近运行" hint="耗时只对已完成运行计算；运行中的显示 —。点「查看器」打开该运行的证据与报告。" />
      <div className="mt-1 flex flex-wrap gap-1">
        {RUN_FILTERS.map((f) => (
          <button key={f.key} type="button" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
            className={cn("rounded px-2 py-0.5 text-[10px]", filter === f.key ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/50")}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="mt-2">
        <Table
          head={["运行", "标的", "状态", "阶段", "耗时", "开始", "报告"]}
          rows={shown.map((r) => [
            <span className="flex items-center gap-1">
              <span className="block max-w-[13rem] truncate font-mono text-[10px]" title={r.run_id}>{r.run_id}</span>
              <CopyButton value={r.run_id} label="运行 ID" />
            </span>,
            r.symbol || "—",
            RUN_STATUS_LABEL[r.status] ?? r.status,
            `${r.stages_done}/${r.stages_total}`,
            r.duration_sec === null ? "—" : fmtDuration(r.duration_sec),
            fmtWhen(r.started_at),
            <a href={`/runs/${r.run_id}/viewer`} target="_blank" rel="noreferrer" className="text-primary underline-offset-2 hover:underline">查看器</a>,
          ])}
          empty={filter === "all" ? "还没有研究运行" : "该状态下没有运行"}
        />
      </div>
    </div>
  );
}

/** 报告家族的展示名（垂类文案）；Core 只回中性的 key，行业词不进 Core。 */
const OPS_REPORT_LABEL: Record<string, string> = {
  "global-news": "全球新闻", "radar": "美股雷达", "close-review": "收盘复盘", "astock": "A股盘中",
};

/** 运维巡检：静态报告 / 卜卦刷新 / 备份 / 证书新鲜度。读不到显示 —，不冒充 0。 */
function OpsPanel({ ops }: { ops: AdminDashboard["ops"] }) {
  const stale = (age: number | null, limit: number) => age !== null && age > limit;
  return (
    <GlassCard>
      <SectionTitle title="运维巡检" hint="各产出链最近一次成功的时间；超过阈值会在自动检查里告警。A股盘中在上海机生成，本机不统计。" />
      <div className="mt-2 max-h-[40vh] overflow-auto rounded border border-border/60">
        <table className="w-full min-w-[560px] border-collapse text-xs">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border text-left text-muted-foreground">
              <th scope="col" className="px-2 py-2 font-medium">产出</th>
              <th scope="col" className="px-2 py-2 font-medium">最近生成</th>
              <th scope="col" className="px-2 py-2 font-medium">距今</th>
              <th scope="col" className="px-2 py-2 font-medium">阈值</th>
            </tr>
          </thead>
          <tbody>
            {ops.reports.map((r) => (
              <tr key={r.key} className="border-b border-border/50 last:border-0">
                <td className="px-2 py-1.5">{OPS_REPORT_LABEL[r.key] ?? r.label}{r.remote ? <span className="ml-1 text-[9px] text-muted-foreground">（远端）</span> : null}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{r.latest_at ? fmtWhen(r.latest_at) : "—"}</td>
                <td className={cn("px-2 py-1.5 tabular-nums", stale(r.age_hours, r.stale_after_hours) ? "text-destructive" : "")}>{r.remote ? "—" : fmtAgeHours(r.age_hours)}</td>
                <td className="px-2 py-1.5 text-muted-foreground">{r.stale_after_hours}h</td>
              </tr>
            ))}
            <tr className="border-b border-border/50">
              <td className="px-2 py-1.5">卜卦因子刷新</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{ops.xuanxue.latest_at ? fmtWhen(ops.xuanxue.latest_at) : "—"}</td>
              <td className={cn("px-2 py-1.5 tabular-nums", stale(ops.xuanxue.age_hours, ops.xuanxue.stale_after_hours) ? "text-destructive" : "")}>{fmtAgeHours(ops.xuanxue.age_hours)}</td>
              <td className="px-2 py-1.5 text-muted-foreground">{ops.xuanxue.stale_after_hours}h</td>
            </tr>
            <tr className="border-b border-border/50">
              <td className="px-2 py-1.5">最近备份（{fmtInt(ops.backups.count)} 份）</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{ops.backups.latest_at ? fmtWhen(ops.backups.latest_at) : "—"}</td>
              <td className={cn("px-2 py-1.5 tabular-nums", stale(ops.backups.age_hours, ops.backups.stale_after_hours) ? "text-destructive" : "")}>{fmtAgeHours(ops.backups.age_hours)}</td>
              <td className="px-2 py-1.5 text-muted-foreground">{Math.round(ops.backups.stale_after_hours / 24)}d</td>
            </tr>
            <tr>
              <td className="px-2 py-1.5">TLS 证书到期</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{ops.cert.not_after ? fmtWhen(ops.cert.not_after) : "—"}</td>
              <td className={cn("px-2 py-1.5 tabular-nums", ops.cert.days_left !== null && ops.cert.days_left <= 14 ? "text-destructive" : "")}>{ops.cert.days_left === null ? "—" : `${ops.cert.days_left} 天`}</td>
              <td className="px-2 py-1.5 text-muted-foreground">14d</td>
            </tr>
          </tbody>
        </table>
      </div>
    </GlassCard>
  );
}

export function Admin() {
  const auth = useAuth();
  const [days, setDays] = useState<number>(7);
  const [auto, setAuto] = useState(true);
  const [data, setData] = useState<AdminDashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [nextRefreshAt, setNextRefreshAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  // 快速切换范围时，旧请求可能后到；只认最后一次发出的那一轮，避免用 30 天的数据盖住 7 天的。
  const seq = useRef(0);

  const load = useCallback(async (silent = false) => {
    if (auth.role !== "admin") return;
    const mine = ++seq.current;
    if (!silent) setLoading(true);
    setError("");
    try {
      const next = await backend.adminDashboard(days);
      if (mine === seq.current) {
        setData(next);
        setLastUpdatedAt(new Date().toISOString());
      }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === seq.current) {
        setNextRefreshAt(Date.now() + 60_000);
        if (!silent) setLoading(false);
      }
    }
  }, [auth.role, days]);

  useEffect(() => { void load(); }, [load]);

  // 暂停/恢复时重置下一次时刻；倒计时每秒更新，刷新状态与数据分开，不触发请求。
  useEffect(() => {
    setNextRefreshAt(auto && auth.role === "admin" ? Date.now() + 60_000 : null);
    setClock(Date.now());
  }, [auto, auth.role]);
  useEffect(() => {
    if (!auto || auth.role !== "admin") return;
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [auto, auth.role]);

  // 自动刷新：60 秒一轮，静默请求（不闪"汇总中"）；切到别的范围时由 load 重新拉一次。
  useEffect(() => {
    if (!auto || auth.role !== "admin") return;
    const timer = window.setInterval(() => { void load(true); }, 60_000);
    return () => window.clearInterval(timer);
  }, [auto, auth.role, load]);

  return (
    <AdminPageView
      auth={auth}
      data={data}
      loading={loading}
      error={error}
      days={days}
      auto={auto}
      lastUpdatedAt={lastUpdatedAt}
      secondsToRefresh={auto && nextRefreshAt ? Math.max(0, Math.ceil((nextRefreshAt - clock) / 1000)) : null}
      onDays={setDays}
      onAuto={setAuto}
      onRetry={() => void load()}
    />
  );
}
