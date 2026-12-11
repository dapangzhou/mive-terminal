import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileText,
  KeyRound,
  Link2,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Ticket,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Wrench,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  auditLogsCsv,
  filterAdminUsers,
  fmtBytes,
  fmtInt,
  fmtWhen,
  inviteStatusOf,
  sortAdminUsers,
  usersCsv,
  type AdminUserSort,
  type AdminUserStatusFilter,
} from "@/lib/admin";
import { refreshAuth } from "@/lib/auth";
import {
  backend,
  type AdminAuditEntry,
  type AdminMaintenanceAction,
  type AdminManagedUser,
  type AdminSiteSettings,
  type AdminStorageBreakdown,
  type AdminUsersOverview,
} from "@/lib/backend";
import { cn } from "@/lib/utils";
import { SiteAnnouncementBannerView } from "./layout/SiteAnnouncementBanner";

export type HubTab = "users" | "policy" | "announcement" | "storage" | "audit";

const BTN = "inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted/50 disabled:opacity-50";
const INPUT = "rounded border border-border bg-background/60 px-2 py-1 text-xs";

const DEFAULT_SETTINGS: AdminSiteSettings = {
  registration_mode: "open",
  default_daily_chat_limit: 20,
  default_daily_deep_limit: 1,
  default_report_quota_mb: 50,
  visitor_daily_chat_limit: 5,
  visitor_limit_overridden: false,
  announcement: { enabled: false, level: "info", title: "", message: "", updated_at: "" },
};

function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyMini({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 无剪贴板权限忽略 */ }
  };
  return (
    <button type="button" onClick={() => void copy()} className={BTN} title={label}>
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? "已复制" : label}</span>
    </button>
  );
}

const ACTION_LABELS: Record<string, string> = {
  update_settings: "更新站点策略",
  update_user: "修改用户配额/状态",
  reset_password: "重置用户密码",
  revoke_sessions: "强制下线会话",
  reset_quota: "清零今日配额",
  delete_user: "彻底删除账号",
  create_invite: "生成邀请码",
  toggle_invite: "启停邀请码",
  delete_invite: "删除邀请码",
  "maintenance:purge_expired_sessions": "清理过期会话",
  "maintenance:purge_old_quota": "清理历史配额计数",
  "maintenance:vacuum_auth_db": "压缩认证数据库",
  "maintenance:clear_relay_cache": "清空上游中转缓存",
  "maintenance:refresh_dashboard_cache": "刷新观测大盘缓存",
};

const MAINTENANCE_CARDS: { action: AdminMaintenanceAction; title: string; desc: string; danger?: boolean }[] = [
  { action: "purge_expired_sessions", title: "清理过期登录会话", desc: "删除 sessions 表中已过期令牌，不影响当前在线用户。" },
  { action: "purge_old_quota", title: "清理 30 天前配额记录", desc: "清理超过 30 天的日配额统计行，释放 SQLite 行空间。" },
  { action: "vacuum_auth_db", title: "收缩与整理 auth.db", desc: "执行 WAL 检查点合并与 SQLite VACUUM，回收空闲页。" },
  { action: "clear_relay_cache", title: "清空中转缓存 (relay_cache)", desc: "仅清空上游数据临时缓存文件，绝不触碰任何台账、资料或备份。" },
  { action: "refresh_dashboard_cache", title: "刷新后台监控快照缓存", desc: "立即清除 30 秒服务端聚合缓存，并重新汇总后台观测指标。" },
];

export function AdminOperationsHub({
  defaultTab = "users",
  onDashboardCacheCleared,
}: {
  defaultTab?: HubTab;
  onDashboardCacheCleared?: () => void;
}) {
  const [tab, setTab] = useState<HubTab>(defaultTab);
  const [overview, setOverview] = useState<AdminUsersOverview | null>(null);
  const [storage, setStorage] = useState<AdminStorageBreakdown | null>(null);
  const [auditEntries, setAuditEntries] = useState<AdminAuditEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");

  // 用户过滤与行内编辑
  const [userQuery, setUserQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<AdminUserStatusFilter>("all");
  const [userSort, setUserSort] = useState<AdminUserSort>("newest");
  const [editLimits, setEditLimits] = useState<Record<string, { chat: number; deep: number; reportMb: number }>>({});
  const [tempPasswordInfo, setTempPasswordInfo] = useState<{ username: string; password: string } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; username: string; typed: string } | null>(null);

  // 策略表单
  const [defChat, setDefChat] = useState(20);
  const [defDeep, setDefDeep] = useState(1);
  const [defReportMb, setDefReportMb] = useState(50);
  const [visLimit, setVisLimit] = useState(5);

  // 邀请码生成
  const [invCode, setInvCode] = useState("");
  const [invCount, setInvCount] = useState(1);
  const [invMaxUses, setInvMaxUses] = useState(10);
  const [invDays, setInvDays] = useState("");
  const [invNote, setInvNote] = useState("");

  // 公告表单
  const [annEnabled, setAnnEnabled] = useState(false);
  const [annLevel, setAnnLevel] = useState<"info" | "warn" | "success">("info");
  const [annTitle, setAnnTitle] = useState("");
  const [annMessage, setAnnMessage] = useState("");

  // 审计搜索
  const [auditQuery, setAuditQuery] = useState("");

  const syncFormFromSettings = useCallback((s: AdminSiteSettings) => {
    setDefChat(s.default_daily_chat_limit);
    setDefDeep(s.default_daily_deep_limit);
    setDefReportMb(s.default_report_quota_mb);
    setVisLimit(s.visitor_daily_chat_limit);
    setAnnEnabled(s.announcement.enabled);
    setAnnLevel(s.announcement.level);
    setAnnTitle(s.announcement.title);
    setAnnMessage(s.announcement.message);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const [usersRes, stRes, auRes] = await Promise.allSettled([
        backend.adminUsers(),
        backend.adminStorage(),
        backend.adminAuditLogs(100),
      ]);
      if (usersRes.status === "fulfilled") {
        const res = usersRes.value;
        setOverview(res);
        setEditLimits(
          Object.fromEntries(
            res.users.map((u) => [u.id, { chat: u.daily_chat_limit, deep: u.daily_deep_limit, reportMb: u.report_quota_mb }]),
          ),
        );
        if (res.settings) syncFormFromSettings(res.settings);
      } else {
        setErr(usersRes.reason instanceof Error ? usersRes.reason.message : String(usersRes.reason));
      }
      if (stRes.status === "fulfilled") setStorage(stRes.value);
      if (auRes.status === "fulfilled") setAuditEntries(auRes.value.entries);
    } finally {
      setLoading(false);
    }
  }, [syncFormFromSettings]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const act = async (work: () => Promise<void>, okMessage?: string) => {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      await work();
      if (okMessage) setNotice(okMessage);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setRegMode = (mode: "open" | "invite" | "closed") =>
    act(async () => {
      await backend.adminSetRegistrationMode(mode);
      void refreshAuth().catch(() => {});
    }, `已切换注册模式为「${mode === "open" ? "开放注册" : mode === "invite" ? "邀请码注册" : "关闭注册"}」`);

  const savePolicy = () =>
    act(async () => {
      await backend.adminUpdateSettings({
        default_daily_chat_limit: Number(defChat),
        default_daily_deep_limit: Number(defDeep),
        default_report_quota_mb: Number(defReportMb),
        visitor_daily_chat_limit: Number(visLimit),
      });
      void refreshAuth().catch(() => {});
    }, "新用户默认配额与访客试用额度已保存，立即生效。");

  const saveAnnouncement = () =>
    act(async () => {
      await backend.adminUpdateSettings({
        announcement: {
          enabled: annEnabled,
          level: annLevel,
          title: annTitle.trim(),
          message: annMessage.trim(),
        },
      });
      void refreshAuth().catch(() => {});
    }, annEnabled ? "全站公告已发布（全站在线用户即时可见）。" : "全站公告已关闭。");

  const updateUser = (u: AdminManagedUser, patchBody: { status?: "active" | "disabled"; daily_chat_limit?: number; daily_deep_limit?: number; report_quota_mb?: number }) =>
    act(async () => {
      await backend.adminUpdateUser({ user_id: u.id, ...patchBody });
    }, `已更新账号 @${u.username}`);

  const resetPw = (u: AdminManagedUser) =>
    act(async () => {
      const r = await backend.adminResetUserPassword(u.id);
      setTempPasswordInfo({ username: u.username, password: r.temporary_password });
    }, `已为 @${u.username} 重置密码并强制下线全部旧会话。`);

  const revokeSessions = (u: AdminManagedUser) =>
    act(async () => {
      const r = await backend.adminRevokeUserSessions(u.id);
      setNotice(`已吊销 @${u.username} 的 ${r.revoked_sessions} 个会话。`);
    });

  const resetQuota = (u: AdminManagedUser) =>
    act(async () => {
      await backend.adminResetUserQuota(u.id);
    }, `已清零 @${u.username} 今日免费额度计数。`);

  const confirmDeleteUser = () => {
    if (!deleteConfirm || deleteConfirm.typed !== deleteConfirm.username) return;
    const target = deleteConfirm;
    void act(async () => {
      const r = await backend.adminDeleteUser(target.id);
      setDeleteConfirm(null);
      setNotice(`已永久删除账号 @${r.username}，释放 ${fmtBytes(r.freed_bytes)}。`);
    });
  };

  const createInvites = () =>
    act(async () => {
      const daysNum = invDays.trim() ? Number(invDays.trim()) : undefined;
      await backend.adminCreateInvite({
        count: Math.max(1, Math.min(20, Number(invCount) || 1)),
        ...(Number(invCount) === 1 && invCode.trim() ? { code: invCode.trim() } : {}),
        max_uses: Number(invMaxUses) || 10,
        ...(daysNum ? { expires_in_days: daysNum } : {}),
        note: invNote.trim(),
      });
      setInvCode("");
      setInvNote("");
    }, "邀请码已生成。");

  const toggleInvite = (code: string, disabled: boolean) =>
    act(async () => {
      await backend.adminDisableInvite(code, disabled);
    }, `${disabled ? "已停用" : "已启用"}邀请码 ${code}`);

  const dropInvite = (code: string) =>
    act(async () => {
      await backend.adminDeleteInvite(code);
    }, `已删除邀请码 ${code}`);

  const runMaintenance = (action: AdminMaintenanceAction) =>
    act(async () => {
      const res = await backend.adminMaintenance(action);
      if (action === "refresh_dashboard_cache") onDashboardCacheCleared?.();
      setNotice(res.summary);
    });

  const visibleUsers = useMemo(
    () => sortAdminUsers(filterAdminUsers(overview?.users ?? [], userQuery, statusFilter), userSort),
    [overview?.users, userQuery, statusFilter, userSort],
  );

  const visibleAudit = useMemo(() => {
    const list = auditEntries ?? [];
    const q = auditQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) =>
      [e.actor, e.action, ACTION_LABELS[e.action] ?? "", e.target, JSON.stringify(e.detail), e.ip].join(" ").toLowerCase().includes(q),
    );
  }, [auditEntries, auditQuery]);

  const settings = overview?.settings ?? DEFAULT_SETTINGS;
  const regMode = overview?.registration_mode ?? settings.registration_mode;
  const sum = overview?.summary;
  const originUrl = typeof window !== "undefined" ? window.location.origin : "https://mive.top";

  return (
    <GlassCard className="space-y-4">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">用户与注册管理</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            多租户全生命周期运营、动态配额策略、邀请直达链接、全站公告发布、磁盘清理与安全审计（管理员 `.local` 与普通用户完全隔离）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-border p-0.5">
            {([
              { id: "open", label: "开放注册" },
              { id: "invite", label: "邀请码注册" },
              { id: "closed", label: "关闭注册" },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={busy}
                onClick={() => void setRegMode(m.id)}
                aria-pressed={regMode === m.id}
                className={cn(
                  "rounded px-2.5 py-1 text-[11px] transition-colors",
                  regMode === m.id ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted/50",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button type="button" disabled={loading || busy} onClick={() => void loadAll()} className={BTN}>
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            disabled={!overview?.users.length}
            onClick={() => overview && downloadCsv("mive-users.csv", usersCsv(overview.users))}
            className={BTN}
          >
            <Download className="h-3 w-3" />
            <span>导出用户 CSV</span>
          </button>
        </div>
      </div>

      {/* 6 张运营指标卡 */}
      {sum && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><Users className="h-3 w-3" />注册账号</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtInt(sum.total_users)}</div>
            <div className="text-[10px] text-muted-foreground">正常 {sum.active_users} · 停用 {sum.disabled_users}</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><UserCheck className="h-3 w-3" />在线/活跃</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtInt(sum.active_sessions)}</div>
            <div className="text-[10px] text-muted-foreground">今日活跃账号 {sum.today_active_users}</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><Sparkles className="h-3 w-3" />今日注册AI</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtInt(sum.today_user_chats)}</div>
            <div className="text-[10px] text-muted-foreground">深度任务 {sum.today_user_deeps} 次</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><Activity className="h-3 w-3" />今日访客试用</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtInt(sum.today_visitor_chats)}</div>
            <div className="text-[10px] text-muted-foreground">独立 IP {sum.today_visitor_ips} 个</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><Database className="h-3 w-3" />租户隔离空间</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtBytes(sum.total_workspace_bytes)}</div>
            <div className="text-[10px] text-muted-foreground">云端会话 {fmtInt(sum.total_threads)} 组</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground"><Ticket className="h-3 w-3" />有效邀请码</div>
            <div className="mt-1 text-base font-bold tabular-nums">{fmtInt(sum.active_invites)}</div>
            <div className="text-[10px] text-muted-foreground">共记录 {overview?.invites.length ?? 0} 个</div>
          </div>
        </div>
      )}

      {/* 反馈条与临时密码揭示栏 */}
      {err && (
        <p role="alert" className="flex items-center gap-1.5 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{err}</span>
        </p>
      )}
      {notice && (
        <p role="status" className="flex items-center gap-1.5 rounded border border-success/40 bg-success/10 px-3 py-2 text-xs text-success">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </p>
      )}
      {tempPasswordInfo && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <div>
            <span className="font-semibold">@{tempPasswordInfo.username}</span> 一次性重置密码：
            <code className="mx-1.5 rounded bg-background/80 px-2 py-0.5 font-mono font-bold text-foreground">{tempPasswordInfo.password}</code>
            <span className="text-muted-foreground">（该账号所有旧会话已失效，请尽快转交并提醒改密）</span>
          </div>
          <div className="flex items-center gap-1.5">
            <CopyMini text={tempPasswordInfo.password} label="复制临时密码" />
            <button type="button" onClick={() => setTempPasswordInfo(null)} className={BTN}>收起</button>
          </div>
        </div>
      )}

      {/* 5 个工作子页签 */}
      <div role="tablist" aria-label="后台运营管理模块" className="flex flex-wrap gap-1 border-b border-border/60 pb-2">
        {([
          { id: "users", label: "用户管理", icon: Users, count: overview?.users.length },
          { id: "policy", label: "策略与邀请码", icon: Ticket, count: overview?.invites.length },
          { id: "announcement", label: "全站公告", icon: Megaphone, badge: settings.announcement.enabled ? "发布中" : undefined },
          { id: "storage", label: "存储与维护", icon: Wrench },
          { id: "audit", label: "审计日志", icon: FileText, count: auditEntries?.length },
        ] as const).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
              {"count" in t && t.count !== undefined && (
                <span className="rounded bg-background/70 px-1.5 py-0.2 text-[10px] tabular-nums">{t.count}</span>
              )}
              {"badge" in t && t.badge && (
                <span className="rounded bg-success/20 px-1.5 text-[10px] text-success">{t.badge}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab 1: 用户全生命周期管理 */}
      {tab === "users" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[180px]">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder="搜索用户名、昵称或 userId…"
                className={cn(INPUT, "w-full pl-7")}
              />
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as AdminUserStatusFilter)}
              aria-label="按账号状态筛选"
              className={INPUT}
            >
              <option value="all">全部状态</option>
              <option value="active">仅正常</option>
              <option value="disabled">仅停用</option>
            </select>
            <select
              value={userSort}
              onChange={(e) => setUserSort(e.target.value as AdminUserSort)}
              aria-label="用户排序方式"
              className={INPUT}
            >
              <option value="newest">最新注册</option>
              <option value="last_login">最近活跃登录</option>
              <option value="chat_used">今日对话最多</option>
              <option value="storage">空间占用最大</option>
            </select>
          </div>

          <div className="max-h-[460px] space-y-2 overflow-auto pr-0.5 text-xs">
            {visibleUsers.length === 0 ? (
              <p className="py-6 text-center text-muted-foreground">
                {overview?.users.length ? "没有匹配的注册用户。" : "暂无普通注册账号。"}
              </p>
            ) : visibleUsers.map((u) => {
              const ed = editLimits[u.id] ?? { chat: u.daily_chat_limit, deep: u.daily_deep_limit, reportMb: u.report_quota_mb };
              const confirmingDelete = deleteConfirm?.id === u.id;
              return (
                <div key={u.id} className="space-y-2 rounded-lg border border-border/60 bg-background/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-foreground">{u.display_name}</span>
                      <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">@{u.username}</span>
                      <span className="ml-2 font-mono text-[10px] text-muted-foreground/80">{u.id}</span>
                      <span className={cn("ml-2 rounded px-1.5 py-0.5 text-[10px]", u.status === "active" ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive")}>
                        {u.status === "active" ? "正常" : "已停用"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button type="button" disabled={busy} onClick={() => void resetQuota(u)} className={BTN} title="清零今日免费额度">
                        <RotateCcw className="h-3 w-3" /><span>清今日额度</span>
                      </button>
                      <button type="button" disabled={busy || u.active_sessions === 0} onClick={() => void revokeSessions(u)} className={BTN} title="吊销全部已登录会话">
                        <UserX className="h-3 w-3" /><span>踢下线</span>
                      </button>
                      <button type="button" disabled={busy} onClick={() => void resetPw(u)} className={BTN} title="生成临时密码并踢出所有旧会话">
                        <KeyRound className="h-3 w-3" /><span>重置密码</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void updateUser(u, { status: u.status === "active" ? "disabled" : "active" })}
                        className={BTN}
                      >
                        <span>{u.status === "active" ? "停用账号" : "恢复启用"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDeleteConfirm(confirmingDelete ? null : { id: u.id, username: u.username, typed: "" })}
                        className={cn(BTN, "border-destructive/30 text-destructive hover:bg-destructive/10")}
                      >
                        <Trash2 className="h-3 w-3" /><span>删除</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                    <span>今日对话 {u.today_chat_used}/{u.daily_chat_limit}</span>
                    <span>今日深度 {u.today_deep_used}/{u.daily_deep_limit}</span>
                    <span>在线会话 {u.active_sessions}</span>
                    <span>云端会话 {u.thread_count}</span>
                    <span>资料 {u.doc_count} 份</span>
                    <span>台账 {u.record_count} 条</span>
                    <span>占用 {fmtBytes(u.workspace_bytes)}</span>
                    <span>最近登录 {u.last_login_at ? fmtWhen(u.last_login_at) : "从未"}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    <label className="inline-flex items-center gap-1">
                      <span>日对话</span>
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        value={ed.chat}
                        onChange={(e) => setEditLimits((p) => ({ ...p, [u.id]: { ...ed, chat: Number(e.target.value) || 0 } }))}
                        className="w-16 rounded border border-border bg-background/60 px-1.5 py-0.5 tabular-nums text-foreground"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1">
                      <span>日深度</span>
                      <input
                        type="number"
                        min={0}
                        max={500}
                        value={ed.deep}
                        onChange={(e) => setEditLimits((p) => ({ ...p, [u.id]: { ...ed, deep: Number(e.target.value) || 0 } }))}
                        className="w-14 rounded border border-border bg-background/60 px-1.5 py-0.5 tabular-nums text-foreground"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1">
                      <span>资料上限(MB)</span>
                      <input
                        type="number"
                        min={10}
                        max={2048}
                        value={ed.reportMb}
                        onChange={(e) => setEditLimits((p) => ({ ...p, [u.id]: { ...ed, reportMb: Number(e.target.value) || 10 } }))}
                        className="w-16 rounded border border-border bg-background/60 px-1.5 py-0.5 tabular-nums text-foreground"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void updateUser(u, { daily_chat_limit: ed.chat, daily_deep_limit: ed.deep, report_quota_mb: ed.reportMb })}
                      className="rounded bg-primary/15 px-2.5 py-0.5 font-medium text-primary hover:bg-primary/25"
                    >
                      保存配额
                    </button>
                  </div>

                  {confirmingDelete && (
                    <div className="flex flex-wrap items-center gap-2 rounded border border-destructive/40 bg-destructive/10 p-2 text-[11px]">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-destructive" />
                      <span>危险操作：将清空该用户的自选/持仓/资料/对话与隔离目录。请输入用户名 <code className="font-mono font-bold">{u.username}</code> 确认：</span>
                      <input
                        value={deleteConfirm.typed}
                        onChange={(e) => setDeleteConfirm({ ...deleteConfirm, typed: e.target.value })}
                        placeholder={u.username}
                        className={cn(INPUT, "w-36 font-mono")}
                      />
                      <button
                        type="button"
                        disabled={busy || deleteConfirm.typed !== u.username}
                        onClick={confirmDeleteUser}
                        className="rounded bg-destructive px-2.5 py-1 font-medium text-destructive-foreground disabled:opacity-40"
                      >
                        确认彻底删除
                      </button>
                      <button type="button" onClick={() => setDeleteConfirm(null)} className={BTN}>取消</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab 2: 注册配额策略 & 邀请码治理 */}
      {tab === "policy" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-lg border border-border/60 p-3 text-xs">
            <div>
              <h3 className="font-semibold">新用户默认配额与访客试用策略</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">修改后即时写入 auth.db 热生效，无需重启服务。</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="block text-[11px] text-muted-foreground">新用户默认日对话次数</span>
                <input type="number" min={0} max={10000} value={defChat} onChange={(e) => setDefChat(Number(e.target.value) || 0)} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-muted-foreground">新用户默认日深度次数</span>
                <input type="number" min={0} max={500} value={defDeep} onChange={(e) => setDefDeep(Number(e.target.value) || 0)} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-muted-foreground">新用户资料库容量 (MB)</span>
                <input type="number" min={10} max={2048} value={defReportMb} onChange={(e) => setDefReportMb(Number(e.target.value) || 10)} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-muted-foreground">匿名访客每日试用次数</span>
                <input type="number" min={0} max={500} value={visLimit} onChange={(e) => setVisLimit(Number(e.target.value) || 0)} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void savePolicy()}
              className="rounded bg-primary/15 px-3 py-1.5 font-medium text-primary hover:bg-primary/25 disabled:opacity-50"
            >
              保存默认策略
            </button>
          </div>

          <div className="space-y-2.5 rounded-lg border border-border/60 p-3 text-xs">
            <h3 className="font-semibold">邀请码批量生成与生命周期管理（{overview?.invites.length ?? 0}）</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <label className="space-y-1">
                <span className="block text-[10px] text-muted-foreground">数量 (1–20)</span>
                <input type="number" min={1} max={20} value={invCount} onChange={(e) => setInvCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[10px] text-muted-foreground">可用次数</span>
                <input type="number" min={1} max={10000} value={invMaxUses} onChange={(e) => setInvMaxUses(Number(e.target.value) || 1)} className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[10px] text-muted-foreground">有效天数 (空=永久)</span>
                <input type="number" min={1} max={365} value={invDays} onChange={(e) => setInvDays(e.target.value)} placeholder="如 7" className={cn(INPUT, "w-full tabular-nums")} />
              </label>
              <label className="space-y-1">
                <span className="block text-[10px] text-muted-foreground">备注</span>
                <input value={invNote} onChange={(e) => setInvNote(e.target.value)} placeholder="如 路演/朋友" className={cn(INPUT, "w-full")} />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {invCount === 1 && (
                <input
                  value={invCode}
                  onChange={(e) => setInvCode(e.target.value)}
                  placeholder="指定自定义邀请码（留空自动随机）"
                  className={cn(INPUT, "min-w-0 flex-1 font-mono uppercase")}
                />
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void createInvites()}
                className="rounded bg-primary/15 px-3 py-1.5 font-medium text-primary hover:bg-primary/25 disabled:opacity-50"
              >
                {invCount > 1 ? `批量生成 ${invCount} 个邀请码` : "生成邀请码"}
              </button>
            </div>

            <div className="max-h-60 space-y-1.5 overflow-auto">
              {!(overview?.invites.length) ? (
                <p className="py-3 text-center text-muted-foreground">暂未生成邀请码。</p>
              ) : overview.invites.map((inv) => {
                const st = inviteStatusOf(inv);
                const badgeClass =
                  st === "active" ? "bg-success/15 text-success"
                    : st === "disabled" ? "bg-muted text-muted-foreground"
                      : "bg-warning/15 text-warning";
                const badgeText =
                  st === "active" ? "有效"
                    : st === "disabled" ? "已停用"
                      : st === "expired" ? "已过期"
                        : "已用尽";
                return (
                  <div key={inv.code} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/50 px-2.5 py-1.5">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-foreground">{inv.code}</span>
                      <span className={cn("ml-1.5 rounded px-1.5 py-0.2 text-[10px]", badgeClass)}>{badgeText}</span>
                      <span className="ml-2 tabular-nums text-[11px] text-muted-foreground">{inv.used_count}/{inv.max_uses} 次</span>
                      {inv.expires_at && <span className="ml-2 text-[10px] text-muted-foreground">止 {fmtWhen(inv.expires_at)}</span>}
                      {inv.note && <span className="ml-2 text-muted-foreground">{inv.note}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <CopyMini text={`${originUrl}/login?invite=${encodeURIComponent(inv.code)}`} label="复制直达链接" />
                      <button type="button" disabled={busy} onClick={() => void toggleInvite(inv.code, !inv.disabled)} className={BTN}>
                        {inv.disabled ? "启用" : "停用"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void dropInvite(inv.code)} className={cn(BTN, "text-destructive hover:bg-destructive/10")} title="删除邀请码">
                        <Link2 className="hidden" /><Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: 全站公告发布 */}
      {tab === "announcement" && (
        <div className="space-y-3 rounded-lg border border-border/60 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold">全站顶部公告管理</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">启用后将展示给所有访客、普通用户与管理员（支持单次会话关闭）。</p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" checked={annEnabled} onChange={(e) => setAnnEnabled(e.target.checked)} className="h-4 w-4 accent-primary" />
              <span>{annEnabled ? "已启用发布" : "未发布"}</span>
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="block text-[11px] text-muted-foreground">公告级别</span>
              <select value={annLevel} onChange={(e) => setAnnLevel(e.target.value as "info" | "warn" | "success")} className={cn(INPUT, "w-full")}>
                <option value="info">通知蓝 (info)</option>
                <option value="warn">维护警示 (warn)</option>
                <option value="success">利好/完成 (success)</option>
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] text-muted-foreground">公告标题（最多 80 字）</span>
              <input value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} maxLength={80} placeholder="如：系统升级公告" className={cn(INPUT, "w-full")} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">公告正文（最多 400 字）</span>
            <textarea
              rows={3}
              value={annMessage}
              onChange={(e) => setAnnMessage(e.target.value)}
              maxLength={400}
              placeholder="输入面向全站访客与注册用户的通知正文…"
              className={cn(INPUT, "w-full leading-5")}
            />
          </label>
          {(annTitle.trim() || annMessage.trim()) && (
            <div className="overflow-hidden rounded-lg border border-border">
              <p className="border-b border-border/50 bg-muted/40 px-3 py-1 text-[10px] text-muted-foreground">实时横幅效果预览</p>
              <SiteAnnouncementBannerView
                announcement={{ enabled: true, level: annLevel, title: annTitle.trim(), message: annMessage.trim(), updated_at: "preview" }}
              />
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveAnnouncement()}
              className="rounded bg-primary/15 px-3 py-1.5 font-medium text-primary hover:bg-primary/25 disabled:opacity-50"
            >
              保存公告设置
            </button>
          </div>
        </div>
      )}

      {/* Tab 4: 存储分析与安全维护 */}
      {tab === "storage" && (
        <div className="grid gap-4 lg:grid-cols-2 text-xs">
          <div className="space-y-3 rounded-lg border border-border/60 p-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">服务端 `.local` 目录存储分布</h3>
              <span className="tabular-nums font-medium text-muted-foreground">
                合计 {storage ? fmtBytes(storage.total_bytes) : "—"}
              </span>
            </div>
            {storage ? (
              <div className="space-y-2">
                {storage.items.map((item) => {
                  const pct = storage.total_bytes > 0 ? Math.min(100, Math.round((item.bytes / storage.total_bytes) * 100)) : 0;
                  return (
                    <div key={item.key} className="space-y-0.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span>{item.label} <span className="font-mono text-muted-foreground">({item.key})</span></span>
                        <span className="tabular-nums text-muted-foreground">
                          {fmtBytes(item.bytes)} · {item.files}{item.truncated ? "+" : ""} 文件
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
                        <div className="h-full bg-primary/70" style={{ width: `${Math.max(pct, item.bytes > 0 ? 2 : 0)}%` }} />
                      </div>
                    </div>
                  );
                })}
                <div className="mt-2 grid grid-cols-2 gap-2 rounded border border-border/50 bg-muted/20 p-2 text-[11px] tabular-nums">
                  <span>活跃会话：{storage.auth_db.active_sessions}</span>
                  <span>可清理过期会话：{storage.auth_db.expired_sessions}</span>
                  <span>30 天前配额旧行：{storage.auth_db.old_quota_rows}</span>
                  <span>审计日志条目：{storage.auth_db.audit_log_rows}</span>
                </div>
              </div>
            ) : (
              <p className="py-4 text-muted-foreground">正在统计存储占用…</p>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-border/60 p-3">
            <h3 className="font-semibold">一键安全维护工具箱</h3>
            <p className="text-[11px] text-muted-foreground">所有清理操作仅针对过期会话、旧计数或临时中转缓存，不触碰台账、资料库与备份。</p>
            <div className="space-y-2">
              {MAINTENANCE_CARDS.map((m) => (
                <div key={m.action} className="flex items-center justify-between gap-2 rounded border border-border/50 px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{m.title}</div>
                    <div className="text-[11px] text-muted-foreground">{m.desc}</div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runMaintenance(m.action)}
                    className="shrink-0 rounded bg-primary/15 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/25 disabled:opacity-50"
                  >
                    执行
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 5: 操作审计日志 */}
      {tab === "audit" && (
        <div className="space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="过滤操作人、动作、目标对象或 IP…"
              className={cn(INPUT, "min-w-[220px] flex-1")}
            />
            <button
              type="button"
              disabled={!visibleAudit.length}
              onClick={() => downloadCsv("mive-admin-audit.csv", auditLogsCsv(visibleAudit))}
              className={BTN}
            >
              <Download className="h-3 w-3" />
              <span>导出审计 CSV</span>
            </button>
          </div>
          <div className="max-h-96 overflow-auto rounded-lg border border-border/60">
            <table className="data-table w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-card/95 text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-2">时间</th>
                  <th className="px-2.5 py-2">操作人</th>
                  <th className="px-2.5 py-2">动作</th>
                  <th className="px-2.5 py-2">目标</th>
                  <th className="px-2.5 py-2">详情</th>
                  <th className="px-2.5 py-2">IP</th>
                </tr>
              </thead>
              <tbody>
                {visibleAudit.length === 0 ? (
                  <tr><td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">暂无审计记录。</td></tr>
                ) : visibleAudit.map((row) => (
                  <tr key={row.id} className="border-t border-border/40">
                    <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-muted-foreground">{fmtWhen(row.at)}</td>
                    <td className="px-2.5 py-1.5 font-mono">{row.actor}</td>
                    <td className="px-2.5 py-1.5 font-medium">{ACTION_LABELS[row.action] ?? row.action}</td>
                    <td className="px-2.5 py-1.5 font-mono">{row.target || "—"}</td>
                    <td className="max-w-xs truncate px-2.5 py-1.5 font-mono text-muted-foreground" title={JSON.stringify(row.detail)}>
                      {Object.keys(row.detail).length ? JSON.stringify(row.detail) : "—"}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono text-muted-foreground">{row.ip || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </GlassCard>
  );
}
