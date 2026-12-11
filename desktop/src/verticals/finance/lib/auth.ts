/**
 * 登录态与账号中心：支持匿名访客试用、注册用户个人工作台与管理员运维模式。
 *
 * 身份由**服务端**判定（/api/auth/login 或 /api/auth/register 下发 HttpOnly cookie），
 * 这里负责单飞查询「我是谁」、管理账号切换后的缓存隔离并广播变化。
 */
import { useEffect, useState } from "react";
import { setLlmScope } from "./llmStore.ts";

export type Role = "visitor" | "user" | "admin";
export type RegistrationMode = "open" | "invite" | "closed";

export interface AccountUser {
  id: string;
  username: string;
  display_name: string;
  role: "user" | "admin";
  status: "active" | "disabled";
  daily_chat_limit: number;
  daily_deep_limit: number;
  report_quota_mb: number;
  created_at: string;
  last_login_at: string | null;
}

export interface QuotaInfo {
  day: string;
  chat_used: number;
  chat_limit: number;
  deep_used?: number;
  deep_limit?: number;
  report_quota_mb?: number;
}

export interface SiteAnnouncement {
  enabled?: boolean;
  level: "info" | "warn" | "success";
  title: string;
  message: string;
  updated_at: string;
}

export interface AuthState {
  role: Role;
  admin_user: string;
  user: AccountUser | null;
  quota: QuotaInfo | null;
  registration_mode: RegistrationMode;
  announcement?: SiteAnnouncement | null;
  /** false = 还没问过服务端，页面不要据此隐藏东西 */
  ready: boolean;
}

export function isSignedInRole(role: Role): boolean {
  return role === "admin" || role === "user";
}

const AUTH_CHANGED = "vr:auth-changed";
const VISITOR: AuthState = {
  role: "visitor",
  admin_user: "",
  user: null,
  quota: null,
  registration_mode: "open",
  announcement: null,
  ready: true,
};
let cache: AuthState | null = null;
let inflight: Promise<AuthState> | null = null;
let epoch = 0;

export function getAuthSnapshot(): AuthState {
  return cache ?? { ...VISITOR, ready: false };
}

function parseRegMode(v: unknown): RegistrationMode {
  return v === "invite" || v === "closed" ? v : "open";
}

function parseAnnouncement(v: unknown): SiteAnnouncement | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title.trim() : "";
  const message = typeof o.message === "string" ? o.message.trim() : "";
  if (!title && !message) return null;
  const level = o.level === "warn" || o.level === "success" ? o.level : "info";
  return {
    enabled: o.enabled === undefined ? true : Boolean(o.enabled),
    level,
    title,
    message,
    updated_at: typeof o.updated_at === "string" ? o.updated_at : "",
  };
}

function parseAuthPayload(d: Record<string, unknown>): AuthState {
  const role: Role = d.role === "admin" ? "admin" : d.role === "user" ? "user" : "visitor";
  const rawUser = d.user && typeof d.user === "object" && !Array.isArray(d.user) ? (d.user as AccountUser) : null;
  const rawQuota = d.quota && typeof d.quota === "object" && !Array.isArray(d.quota) ? (d.quota as QuotaInfo) : null;
  return {
    role,
    admin_user: String(d.admin_user ?? (rawUser?.role === "admin" ? rawUser.username : "") ?? ""),
    user: rawUser,
    quota: rawQuota,
    registration_mode: parseRegMode(d.registration_mode),
    announcement: parseAnnouncement(d.announcement),
    ready: true,
  };
}

function syncLlmScope(state: AuthState): void {
  setLlmScope(state.role === "user" && state.user ? state.user.id : null);
}

async function resetTenantState(): Promise<void> {
  try {
    const [{ resetWatchCache }, { resetNotesCache }, { resetBackendUserCache }, { clearAllThreads }] = await Promise.all([
      import("./watchlist.ts"),
      import("./notes.ts"),
      import("./backend.ts"),
      import("../../../core/ai/threads.ts"),
    ]);
    clearAllThreads();
    resetBackendUserCache();
    resetWatchCache();
    resetNotesCache();
  } catch {
    /* 测试环境局部导入时不阻塞 */
  }
}

async function hydrateSignedInData(): Promise<void> {
  try {
    const { hydrateWatchIfAdmin } = await import("./watchlist.ts");
    await hydrateWatchIfAdmin();
  } catch {
    /* 后台刷新失败不阻断登录态返回 */
  }
}

export async function fetchAuth(force = false): Promise<AuthState> {
  if (cache && !force) return cache;
  if (inflight && !force) return inflight;
  const mine = ++epoch;
  const p = (async (): Promise<AuthState> => {
    let next: AuthState;
    try {
      const r = await fetch("/api/auth/me", { headers: { Accept: "application/json" } });
      const d = (await r.json()) as Record<string, unknown>;
      next = parseAuthPayload(d);
    } catch {
      next = VISITOR;
    }
    if (mine === epoch) {
      cache = next;
      syncLlmScope(next);
    }
    return next;
  })().finally(() => {
    if (mine === epoch) inflight = null;
  });
  inflight = p;
  return p;
}

export async function refreshAuth(): Promise<AuthState> {
  const next = await fetchAuth(true);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(AUTH_CHANGED));
  return next;
}

export async function loginAccount(username: string, password: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const d = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) return { ok: false, message: String(d.message || d.error || `HTTP ${r.status}`) };
    await resetTenantState();
    await fetchAuth(true);
    void hydrateSignedInData();
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(AUTH_CHANGED));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "网络错误" };
  }
}

export async function registerAccount(input: {
  username: string;
  password: string;
  display_name?: string;
  invite_code?: string;
}): Promise<{ ok: boolean; message?: string }> {
  try {
    const r = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const d = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) return { ok: false, message: String(d.message || d.error || `HTTP ${r.status}`) };
    await resetTenantState();
    await fetchAuth(true);
    void hydrateSignedInData();
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(AUTH_CHANGED));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "网络错误" };
  }
}

export async function logoutAccount(): Promise<void> {
  try {
    const { flushCloudThreadSaves } = await import("./chatCloud.ts");
    await flushCloudThreadSaves();
  } catch { /* ignore */ }
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    /* 退出失败也要把本地状态刷一遍，避免界面停在"已登录" */
  }
  await resetTenantState();
  await fetchAuth(true);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(AUTH_CHANGED));
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const r = await fetch("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    const d = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) return { ok: false, message: String(d.message || d.error || `HTTP ${r.status}`) };
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "网络错误" };
  }
}

export async function updateProfile(displayName: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const r = await fetch("/api/auth/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: displayName }),
    });
    const d = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!r.ok) return { ok: false, message: String(d.message || d.error || `HTTP ${r.status}`) };
    await refreshAuth();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "网络错误" };
  }
}

export const loginAdmin = loginAccount;
export const logoutAdmin = logoutAccount;

export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>(
    cache ?? { role: "visitor", admin_user: "", user: null, quota: null, registration_mode: "open", ready: false },
  );
  useEffect(() => {
    let alive = true;
    const sync = () => {
      void fetchAuth().then((v) => {
        if (alive) setState(v);
      });
    };
    sync();
    window.addEventListener(AUTH_CHANGED, sync);
    return () => {
      alive = false;
      window.removeEventListener(AUTH_CHANGED, sync);
    };
  }, []);
  return state;
}
