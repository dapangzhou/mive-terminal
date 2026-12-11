/**
 * 多租户账号、会话、注册开关、邀请码、每日免费配额与云端对话存储。
 *
 * - 零外源依赖：仅使用 Node 内置 node:sqlite + node:crypto。
 * - 管理员旧账号（环境变量配置）仍直连全局数据目录；普通注册账号物理隔离在 <dataRoot>/users/<userId>/。
 * - 不使用不可擦除语法（兼容 TypeScript erasableSyntaxOnly 与 verbatimModuleSyntax）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type UserRole = "user" | "admin";
export type UserStatus = "active" | "disabled";
export type RegistrationMode = "open" | "invite" | "closed";

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  daily_chat_limit: number;
  daily_deep_limit: number;
  report_quota_mb: number;
  created_at: string;
  last_login_at: string | null;
}

export interface SessionRecord {
  token_hash: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}

export interface InviteRecord {
  code: string;
  max_uses: number;
  used_count: number;
  note: string;
  expires_at: string | null;
  disabled: boolean;
  created_by: string;
  created_at: string;
}

export interface QuotaStatus {
  day: string;
  chat_used: number;
  chat_limit: number;
  deep_used: number;
  deep_limit: number;
  report_quota_mb: number;
}

export interface CloudThreadMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  tools?: unknown[];
  sources?: unknown[];
  pendingResearch?: unknown[];
  at: number;
}

export interface CloudThreadSummary {
  thread_id: string;
  title: string;
  updated_at: number;
  created_at: number;
  message_count: number;
}

export interface CloudThreadRecord extends CloudThreadSummary {
  messages: CloudThreadMessage[];
}

export class AuthError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "AuthError";
    this.code = code;
    this.status = status;
  }
}

export const USER_ID_RE = /^u_[0-9a-f]{16}$/;
export const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
export const INVITE_CODE_RE = /^[A-Za-z0-9_-]{4,32}$/;
export const THREAD_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_MAX_PER_HOUR = 5;
const MAX_THREADS_PER_USER = 50;
const MAX_THREAD_BYTES = 512 * 1024;

const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "visitor",
  "guest",
  "operator",
]);

const dbCache = new Map<string, DatabaseSync>();
const registerRateMap = new Map<string, number[]>();

export function beijingDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

export function isByokLlm(llm: unknown): boolean {
  if (!llm || typeof llm !== "object" || Array.isArray(llm)) return false;
  const o = llm as Record<string, unknown>;
  const provider = String(o.provider ?? "").trim();
  const apiKey = String(o.apiKey ?? "").trim();
  return !provider.startsWith("cli-") && apiKey.length >= 8;
}

export function userDataDir(dataRoot: string, userId: string): string {
  if (!USER_ID_RE.test(userId)) {
    throw new AuthError("bad_user_id", "用户标识无效", 400);
  }
  const base = path.resolve(dataRoot, "users");
  const target = path.resolve(base, userId);
  if (target !== path.join(base, userId)) {
    throw new AuthError("bad_user_id", "用户数据路径无效", 400);
  }
  return target;
}

function dbPathOf(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), "auth.db");
}

function getDb(dataRoot: string): DatabaseSync {
  const resolvedRoot = path.resolve(dataRoot);
  const cached = dbCache.get(resolvedRoot);
  if (cached) return cached;

  fs.mkdirSync(resolvedRoot, { recursive: true });
  const file = dbPathOf(resolvedRoot);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new AuthError("path_symlink", "认证库路径不能是符号链接", 500);
  }
  const created = !fs.existsSync(file);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      daily_chat_limit INTEGER NOT NULL DEFAULT 20,
      daily_deep_limit INTEGER NOT NULL DEFAULT 1,
      report_quota_mb INTEGER NOT NULL DEFAULT 50,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS auth_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      code TEXT PRIMARY KEY,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      expires_at TEXT,
      disabled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_quota_usage (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      chat_count INTEGER NOT NULL DEFAULT 0,
      deep_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    );

    CREATE TABLE IF NOT EXISTS visitor_quota_usage (
      ip TEXT NOT NULL,
      day TEXT NOT NULL,
      chat_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (ip, day)
    );

    CREATE TABLE IF NOT EXISTS user_chat_threads (
      user_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '新对话',
      messages_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, thread_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON user_chat_threads(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}',
      ip TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit_logs(at DESC);
  `);
  db.prepare("INSERT OR IGNORE INTO auth_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
    "registration_mode",
    "open",
    new Date().toISOString(),
  );
  if (created) {
    try { fs.chmodSync(file, 0o600); } catch { /* Windows/容器按文件系统决定 */ }
  }
  dbCache.set(resolvedRoot, db);
  return db;
}

export function closeAuthDb(dataRoot?: string): void {
  if (dataRoot !== undefined) {
    const resolved = path.resolve(dataRoot);
    const db = dbCache.get(resolved);
    if (db) {
      try { db.close(); } catch { /* 忽略已关闭 */ }
      dbCache.delete(resolved);
    }
    for (const k of [...registerRateMap.keys()]) {
      if (k.startsWith(`${resolved}\u0000`)) registerRateMap.delete(k);
    }
    return;
  }
  for (const db of dbCache.values()) {
    try { db.close(); } catch { /* 忽略已关闭 */ }
  }
  dbCache.clear();
  registerRateMap.clear();
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const expected = Buffer.from(hex, "hex");
    const actual = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function toUserRecord(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name ?? "") || String(row.username),
    role: row.role === "admin" ? "admin" : "user",
    status: row.status === "disabled" ? "disabled" : "active",
    daily_chat_limit: Number(row.daily_chat_limit ?? 20),
    daily_deep_limit: Number(row.daily_deep_limit ?? 1),
    report_quota_mb: Number(row.report_quota_mb ?? 50),
    created_at: String(row.created_at),
    last_login_at: typeof row.last_login_at === "string" ? row.last_login_at : null,
  };
}

function checkUsername(raw: unknown, reservedAdminUser?: string): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!USERNAME_RE.test(name)) {
    throw new AuthError("bad_username", "用户名须为 3–24 位字母、数字、下划线或连字符", 400);
  }
  const lower = name.toLowerCase();
  if (RESERVED_USERNAMES.has(lower) || (reservedAdminUser && lower === reservedAdminUser.trim().toLowerCase())) {
    throw new AuthError("reserved_username", "该用户名保留给系统账号，请换一个", 400);
  }
  return name;
}

function checkPassword(raw: unknown): string {
  const pw = typeof raw === "string" ? raw : "";
  if (pw.length < PASSWORD_MIN || pw.length > PASSWORD_MAX) {
    throw new AuthError("bad_password", `密码长度须为 ${PASSWORD_MIN}–${PASSWORD_MAX} 位`, 400);
  }
  return pw;
}

function checkDisplayName(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "string") throw new AuthError("bad_display_name", "昵称格式无效", 400);
  const s = raw.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!s) return fallback;
  if (s.length > 32) throw new AuthError("bad_display_name", "昵称不能超过 32 个字符", 400);
  return s;
}

function enforceRegisterIpLimit(dataRoot: string, ip: string, nowMs: number): void {
  const limitRaw = String(process.env.VRA_REGISTER_IP_HOURLY_LIMIT ?? "").trim();
  const limit = limitRaw ? Math.max(0, Math.floor(Number(limitRaw) || 0)) : REGISTER_MAX_PER_HOUR;
  if (limit === 0) return;
  const key = `${path.resolve(dataRoot)}\u0000${ip || "local"}`;
  const list = (registerRateMap.get(key) ?? []).filter((t) => nowMs - t < REGISTER_WINDOW_MS);
  if (list.length >= limit) {
    registerRateMap.set(key, list);
    throw new AuthError("register_rate_limited", "同一网络一小时内注册次数过多，请稍后再试", 429);
  }
  list.push(nowMs);
  registerRateMap.set(key, list);
}

export type AnnouncementLevel = "info" | "warn" | "success";

export interface SiteAnnouncement {
  enabled: boolean;
  level: AnnouncementLevel;
  title: string;
  message: string;
  updated_at: string;
}

export interface SiteSettings {
  registration_mode: RegistrationMode;
  default_daily_chat_limit: number;
  default_daily_deep_limit: number;
  default_report_quota_mb: number;
  visitor_daily_chat_limit: number;
  visitor_limit_overridden: boolean;
  announcement: SiteAnnouncement;
}

export interface AdminAuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: Record<string, unknown>;
  ip: string;
}

const DEFAULT_ANNOUNCEMENT: SiteAnnouncement = {
  enabled: false,
  level: "info",
  title: "",
  message: "",
  updated_at: "",
};

function readSettingValue(dataRoot: string, key: string): string | null {
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT value FROM auth_settings WHERE key = ?").get(key) as Record<string, unknown> | undefined;
  return typeof row?.value === "string" ? row.value : null;
}

function writeSettingValue(dataRoot: string, key: string, value: string, nowIso = new Date().toISOString()): void {
  const db = getDb(dataRoot);
  db.prepare(`
    INSERT INTO auth_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value, nowIso);
}

function parseIntSetting(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function readAnnouncementFromDb(dataRoot: string): SiteAnnouncement {
  const raw = readSettingValue(dataRoot, "site_announcement");
  if (!raw) return { ...DEFAULT_ANNOUNCEMENT };
  try {
    const parsed = JSON.parse(raw) as Partial<SiteAnnouncement>;
    const level: AnnouncementLevel = parsed.level === "warn" || parsed.level === "success" ? parsed.level : "info";
    return {
      enabled: Boolean(parsed.enabled),
      level,
      title: typeof parsed.title === "string" ? parsed.title.slice(0, 80) : "",
      message: typeof parsed.message === "string" ? parsed.message.slice(0, 400) : "",
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : "",
    };
  } catch {
    return { ...DEFAULT_ANNOUNCEMENT };
  }
}

export function getPublicAnnouncement(dataRoot: string): SiteAnnouncement | null {
  const a = readAnnouncementFromDb(dataRoot);
  if (!a.enabled || (!a.title.trim() && !a.message.trim())) return null;
  return a;
}

export function getRegistrationMode(dataRoot: string): RegistrationMode {
  const val = readSettingValue(dataRoot, "registration_mode") ?? "open";
  return val === "invite" || val === "closed" ? val : "open";
}

export function setRegistrationMode(dataRoot: string, mode: unknown): RegistrationMode {
  if (mode !== "open" && mode !== "invite" && mode !== "closed") {
    throw new AuthError("bad_registration_mode", "注册开关只支持 open / invite / closed", 400);
  }
  writeSettingValue(dataRoot, "registration_mode", mode);
  return mode;
}

export function getSiteSettings(dataRoot: string, env: NodeJS.ProcessEnv = process.env): SiteSettings {
  const visitorOverrideRaw = readSettingValue(dataRoot, "visitor_daily_chat_limit");
  const envVisitorLimit = visitorDailyLimit(env);
  const visitorOverridden = visitorOverrideRaw !== null && visitorOverrideRaw !== "";
  const visitorLimit = visitorOverridden
    ? parseIntSetting(visitorOverrideRaw, envVisitorLimit, 0, 500)
    : envVisitorLimit;
  return {
    registration_mode: getRegistrationMode(dataRoot),
    default_daily_chat_limit: parseIntSetting(readSettingValue(dataRoot, "default_daily_chat_limit"), 20, 0, 10000),
    default_daily_deep_limit: parseIntSetting(readSettingValue(dataRoot, "default_daily_deep_limit"), 1, 0, 500),
    default_report_quota_mb: parseIntSetting(readSettingValue(dataRoot, "default_report_quota_mb"), 50, 10, 2048),
    visitor_daily_chat_limit: visitorLimit,
    visitor_limit_overridden: visitorOverridden,
    announcement: readAnnouncementFromDb(dataRoot),
  };
}

export function updateSiteSettings(
  dataRoot: string,
  patch: {
    registration_mode?: unknown;
    default_daily_chat_limit?: unknown;
    default_daily_deep_limit?: unknown;
    default_report_quota_mb?: unknown;
    visitor_daily_chat_limit?: unknown;
    announcement?: unknown;
  },
  env: NodeJS.ProcessEnv = process.env,
): SiteSettings {
  const db = getDb(dataRoot);
  const nowIso = new Date().toISOString();
  const checkInt = (raw: unknown, min: number, max: number, label: string): number => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new AuthError("bad_setting", `${label} 须为 ${min}–${max} 的整数`, 400);
    }
    return n;
  };
  if (patch.registration_mode !== undefined) {
    setRegistrationMode(dataRoot, patch.registration_mode);
  }
  if (patch.default_daily_chat_limit !== undefined) {
    const n = checkInt(patch.default_daily_chat_limit, 0, 10000, "默认每日对话限额");
    writeSettingValue(dataRoot, "default_daily_chat_limit", String(n), nowIso);
  }
  if (patch.default_daily_deep_limit !== undefined) {
    const n = checkInt(patch.default_daily_deep_limit, 0, 500, "默认每日深度任务限额");
    writeSettingValue(dataRoot, "default_daily_deep_limit", String(n), nowIso);
  }
  if (patch.default_report_quota_mb !== undefined) {
    const n = checkInt(patch.default_report_quota_mb, 10, 2048, "默认资料库上限(MB)");
    writeSettingValue(dataRoot, "default_report_quota_mb", String(n), nowIso);
  }
  if (patch.visitor_daily_chat_limit !== undefined) {
    if (patch.visitor_daily_chat_limit === null || patch.visitor_daily_chat_limit === "") {
      db.prepare("DELETE FROM auth_settings WHERE key = ?").run("visitor_daily_chat_limit");
    } else {
      const n = checkInt(patch.visitor_daily_chat_limit, 0, 500, "访客每日试用次数");
      writeSettingValue(dataRoot, "visitor_daily_chat_limit", String(n), nowIso);
    }
  }
  if (patch.announcement !== undefined) {
    if (!patch.announcement || typeof patch.announcement !== "object" || Array.isArray(patch.announcement)) {
      throw new AuthError("bad_announcement", "公告参数无效", 400);
    }
    const raw = patch.announcement as Record<string, unknown>;
    const level: AnnouncementLevel = raw.level === "warn" || raw.level === "success" ? raw.level : "info";
    const title = typeof raw.title === "string" ? raw.title.trim().replace(/[\u0000-]/g, "").slice(0, 80) : "";
    const message = typeof raw.message === "string" ? raw.message.trim().replace(/[\u0000--]/g, "").slice(0, 400) : "";
    const enabled = Boolean(raw.enabled) && Boolean(title || message);
    const saved: SiteAnnouncement = { enabled, level, title, message, updated_at: nowIso };
    writeSettingValue(dataRoot, "site_announcement", JSON.stringify(saved), nowIso);
  }
  return getSiteSettings(dataRoot, env);
}

export function recordAdminAudit(
  dataRoot: string,
  input: { actor: string; action: string; target?: string; detail?: Record<string, unknown>; ip?: string },
): void {
  const db = getDb(dataRoot);
  const nowIso = new Date().toISOString();
  const detailJson = JSON.stringify(input.detail ?? {}).slice(0, 2000);
  db.prepare(`
    INSERT INTO admin_audit_logs (at, actor, action, target, detail_json, ip)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    nowIso,
    String(input.actor || "admin").slice(0, 64),
    String(input.action || "unknown").slice(0, 64),
    String(input.target ?? "").slice(0, 128),
    detailJson,
    String(input.ip ?? "").slice(0, 64),
  );
  db.prepare(`
    DELETE FROM admin_audit_logs
    WHERE id NOT IN (SELECT id FROM admin_audit_logs ORDER BY id DESC LIMIT 1000)
  `).run();
}

export function listAdminAuditLogs(dataRoot: string, limit = 100): AdminAuditEntry[] {
  const db = getDb(dataRoot);
  const capped = Math.min(300, Math.max(1, Math.floor(Number(limit) || 100)));
  const rows = db.prepare("SELECT id, at, actor, action, target, detail_json, ip FROM admin_audit_logs ORDER BY id DESC LIMIT ?").all(capped) as Record<string, unknown>[];
  return rows.map((r) => {
    let detail: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(r.detail_json ?? "{}")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) detail = parsed as Record<string, unknown>;
    } catch { detail = {}; }
    return {
      id: Number(r.id ?? 0),
      at: String(r.at ?? ""),
      actor: String(r.actor ?? ""),
      action: String(r.action ?? ""),
      target: String(r.target ?? ""),
      detail,
      ip: String(r.ip ?? ""),
    };
  });
}

export function createInviteCode(
  dataRoot: string,
  opts: { code?: unknown; maxUses?: unknown; note?: unknown; expiresAt?: unknown; expiresInDays?: unknown; createdBy?: string } = {},
): InviteRecord {
  const db = getDb(dataRoot);
  const rawCode = typeof opts.code === "string" && opts.code.trim()
    ? opts.code.trim().toUpperCase()
    : `MIVE-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  if (!INVITE_CODE_RE.test(rawCode)) {
    throw new AuthError("bad_invite_code", "邀请码须为 4–32 位字母、数字、连字符或下划线", 400);
  }
  const maxUses = opts.maxUses === undefined ? 10 : Number(opts.maxUses);
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10000) {
    throw new AuthError("bad_max_uses", "可用次数须为 1–10000 的整数", 400);
  }
  const note = typeof opts.note === "string" ? opts.note.trim().slice(0, 80) : "";
  let expiresAt: string | null = null;
  if (opts.expiresAt !== undefined && opts.expiresAt !== null && opts.expiresAt !== "") {
    if (typeof opts.expiresAt !== "string" || !Number.isFinite(Date.parse(opts.expiresAt))) {
      throw new AuthError("bad_expires_at", "过期时间格式无效", 400);
    }
    expiresAt = new Date(opts.expiresAt).toISOString();
  } else if (opts.expiresInDays !== undefined && opts.expiresInDays !== null && opts.expiresInDays !== "") {
    const days = Number(opts.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new AuthError("bad_expires_days", "有效天数须为 1–365 的整数", 400);
    }
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }
  const now = new Date().toISOString();
  const createdBy = String(opts.createdBy ?? "admin").slice(0, 32) || "admin";
  try {
    db.prepare(`
      INSERT INTO invite_codes (code, max_uses, used_count, note, expires_at, disabled, created_by, created_at)
      VALUES (?, ?, 0, ?, ?, 0, ?, ?)
    `).run(rawCode, maxUses, note, expiresAt, createdBy, now);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/UNIQUE/i.test(msg)) throw new AuthError("invite_exists", "该邀请码已存在", 409);
    throw e;
  }
  return { code: rawCode, max_uses: maxUses, used_count: 0, note, expires_at: expiresAt, disabled: false, created_by: createdBy, created_at: now };
}

export function listInviteCodes(dataRoot: string): InviteRecord[] {
  const db = getDb(dataRoot);
  const rows = db.prepare("SELECT * FROM invite_codes ORDER BY created_at DESC LIMIT 200").all() as Record<string, unknown>[];
  return rows.map((r) => ({
    code: String(r.code),
    max_uses: Number(r.max_uses ?? 1),
    used_count: Number(r.used_count ?? 0),
    note: String(r.note ?? ""),
    expires_at: typeof r.expires_at === "string" ? r.expires_at : null,
    disabled: Number(r.disabled ?? 0) !== 0,
    created_by: String(r.created_by ?? "admin"),
    created_at: String(r.created_at),
  }));
}

export function disableInviteCode(dataRoot: string, code: unknown, disabled = true): InviteRecord {
  const raw = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (!INVITE_CODE_RE.test(raw)) throw new AuthError("bad_invite_code", "邀请码无效", 400);
  const db = getDb(dataRoot);
  const r = db.prepare("UPDATE invite_codes SET disabled = ? WHERE code = ?").run(disabled ? 1 : 0, raw);
  if (!r.changes) throw new AuthError("not_found", "未找到该邀请码", 404);
  const row = db.prepare("SELECT * FROM invite_codes WHERE code = ?").get(raw) as Record<string, unknown>;
  return {
    code: String(row.code),
    max_uses: Number(row.max_uses ?? 1),
    used_count: Number(row.used_count ?? 0),
    note: String(row.note ?? ""),
    expires_at: typeof row.expires_at === "string" ? row.expires_at : null,
    disabled: Number(row.disabled ?? 0) !== 0,
    created_by: String(row.created_by ?? "admin"),
    created_at: String(row.created_at),
  };
}

export function createInviteBatch(
  dataRoot: string,
  opts: { count?: unknown; code?: unknown; maxUses?: unknown; note?: unknown; expiresAt?: unknown; expiresInDays?: unknown; createdBy?: string } = {},
): InviteRecord[] {
  const count = opts.count === undefined || opts.count === null || opts.count === "" ? 1 : Number(opts.count);
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new AuthError("bad_invite_count", "单次批量生成数量须为 1–20", 400);
  }
  const out: InviteRecord[] = [];
  for (let i = 0; i < count; i++) {
    out.push(createInviteCode(dataRoot, {
      code: count === 1 ? opts.code : undefined,
      maxUses: opts.maxUses,
      note: opts.note,
      expiresAt: opts.expiresAt,
      expiresInDays: opts.expiresInDays,
      createdBy: opts.createdBy,
    }));
  }
  return out;
}

export function deleteInviteCode(dataRoot: string, code: unknown): { deleted: boolean; code: string } {
  const raw = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (!INVITE_CODE_RE.test(raw)) throw new AuthError("bad_invite_code", "邀请码无效", 400);
  const db = getDb(dataRoot);
  const r = db.prepare("DELETE FROM invite_codes WHERE code = ?").run(raw);
  if (!r.changes) throw new AuthError("not_found", "未找到该邀请码", 404);
  return { deleted: true, code: raw };
}

export function registerUser(
  dataRoot: string,
  input: {
    username: unknown;
    password: unknown;
    display_name?: unknown;
    invite_code?: unknown;
    ip?: string;
    userAgent?: string;
    reservedAdminUser?: string;
  },
): { user: UserRecord; sessionToken: string; expiresAt: string } {
  const db = getDb(dataRoot);
  const now = new Date();
  const mode = getRegistrationMode(dataRoot);
  if (mode === "closed") {
    throw new AuthError("registration_closed", "当前站点已暂停新用户注册，请联系管理员", 403);
  }
  const username = checkUsername(input.username, input.reservedAdminUser);
  const password = checkPassword(input.password);
  const displayName = checkDisplayName(input.display_name, username);
  const inviteRaw = typeof input.invite_code === "string" ? input.invite_code.trim().toUpperCase() : "";
  if (mode === "invite" && !inviteRaw) {
    throw new AuthError("invite_required", "当前仅支持邀请码注册，请填写有效邀请码", 403);
  }
  if (inviteRaw && !INVITE_CODE_RE.test(inviteRaw)) {
    throw new AuthError("bad_invite_code", "邀请码格式无效", 400);
  }

  enforceRegisterIpLimit(dataRoot, input.ip ?? "local", now.getTime());

  const userId = `u_${crypto.randomBytes(8).toString("hex")}`;
  const nowIso = now.toISOString();
  const pwHash = hashPassword(password);
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username) as Record<string, unknown> | undefined;
    if (existing) {
      throw new AuthError("username_taken", "该用户名已被使用，请换一个", 409);
    }
    if (inviteRaw) {
      const inv = db.prepare("SELECT * FROM invite_codes WHERE code = ?").get(inviteRaw) as Record<string, unknown> | undefined;
      if (!inv || Number(inv.disabled ?? 0) !== 0) {
        throw new AuthError("bad_invite_code", "邀请码不存在或已停用", 403);
      }
      if (typeof inv.expires_at === "string" && Date.parse(inv.expires_at) < now.getTime()) {
        throw new AuthError("invite_expired", "该邀请码已过期", 403);
      }
      if (Number(inv.used_count ?? 0) >= Number(inv.max_uses ?? 0)) {
        throw new AuthError("invite_exhausted", "该邀请码使用次数已用完", 403);
      }
      db.prepare("UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ?").run(inviteRaw);
    }

    const site = getSiteSettings(dataRoot);
    db.prepare(`
      INSERT INTO users (id, username, display_name, password_hash, role, status, daily_chat_limit, daily_deep_limit, report_quota_mb, created_at, last_login_at)
      VALUES (?, ?, ?, ?, 'user', 'active', ?, ?, ?, ?, ?)
    `).run(userId, username, displayName, pwHash, site.default_daily_chat_limit, site.default_daily_deep_limit, site.default_report_quota_mb, nowIso, nowIso);

    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at, ip, user_agent)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tokenHash, userId, expiresAt, nowIso, String(input.ip ?? "").slice(0, 64), String(input.userAgent ?? "").slice(0, 200));

    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }

  fs.mkdirSync(userDataDir(dataRoot, userId), { recursive: true });
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown>;
  return { user: toUserRecord(row), sessionToken: token, expiresAt };
}

export function loginUser(
  dataRoot: string,
  input: { username: unknown; password: unknown; ip?: string; userAgent?: string },
): { user: UserRecord; sessionToken: string; expiresAt: string } | null {
  const username = typeof input.username === "string" ? input.username.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!username || !password) return null;
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (!verifyPassword(password, String(row.password_hash ?? ""))) return null;
  if (row.status === "disabled") {
    throw new AuthError("account_disabled", "该账号已被停用，请联系管理员", 403);
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const userId = String(row.id);

  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso);
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(hashToken(token), userId, expiresAt, nowIso, String(input.ip ?? "").slice(0, 64), String(input.userAgent ?? "").slice(0, 200));
  db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(nowIso, userId);

  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown>;
  return { user: toUserRecord(updated), sessionToken: token, expiresAt };
}

export function validateSession(dataRoot: string, token: string | null): UserRecord | null {
  if (!token || token.length < 32) return null;
  const db = getDb(dataRoot);
  const nowIso = new Date().toISOString();
  const row = db.prepare(`
    SELECT u.*, s.expires_at AS session_expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(hashToken(token)) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (String(row.session_expires_at ?? "") <= nowIso) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    return null;
  }
  if (row.status === "disabled") return null;
  return toUserRecord(row);
}

export function logoutSession(dataRoot: string, token: string | null): void {
  if (!token) return;
  const db = getDb(dataRoot);
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

export function changeUserPassword(
  dataRoot: string,
  userId: string,
  input: { current_password: unknown; new_password: unknown },
  currentToken?: string | null,
): void {
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const curPw = typeof input.current_password === "string" ? input.current_password : "";
  const nextPw = checkPassword(input.new_password);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "用户不存在", 404);
  if (!verifyPassword(curPw, String(row.password_hash ?? ""))) {
    throw new AuthError("bad_credentials", "原密码不正确", 401);
  }
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(nextPw), userId);
  if (currentToken) {
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, hashToken(currentToken));
  }
}

export function updateUserProfile(
  dataRoot: string,
  userId: string,
  input: { display_name?: unknown },
): UserRecord {
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "用户不存在", 404);
  const cur = toUserRecord(row);
  const nextDisplay = checkDisplayName(input.display_name, cur.username);
  db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(nextDisplay, userId);
  return { ...cur, display_name: nextDisplay };
}

export function getUserQuotaStatus(dataRoot: string, user: UserRecord, now = new Date()): QuotaStatus {
  const db = getDb(dataRoot);
  const day = beijingDay(now);
  const row = db.prepare("SELECT chat_count, deep_count FROM user_quota_usage WHERE user_id = ? AND day = ?").get(user.id, day) as Record<string, unknown> | undefined;
  return {
    day,
    chat_used: Number(row?.chat_count ?? 0),
    chat_limit: user.daily_chat_limit,
    deep_used: Number(row?.deep_count ?? 0),
    deep_limit: user.daily_deep_limit,
    report_quota_mb: user.report_quota_mb,
  };
}

export function consumeUserQuota(
  dataRoot: string,
  user: UserRecord,
  kind: "chat" | "deep",
  now = new Date(),
): { ok: true; quota: QuotaStatus } | { ok: false; quota: QuotaStatus; message: string } {
  const db = getDb(dataRoot);
  const day = beijingDay(now);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR IGNORE INTO user_quota_usage (user_id, day, chat_count, deep_count) VALUES (?, ?, 0, 0)").run(user.id, day);
    const row = db.prepare("SELECT chat_count, deep_count FROM user_quota_usage WHERE user_id = ? AND day = ?").get(user.id, day) as Record<string, unknown>;
    const chatUsed = Number(row?.chat_count ?? 0);
    const deepUsed = Number(row?.deep_count ?? 0);
    if (kind === "chat") {
      if (user.daily_chat_limit >= 0 && chatUsed >= user.daily_chat_limit) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          quota: { day, chat_used: chatUsed, chat_limit: user.daily_chat_limit, deep_used: deepUsed, deep_limit: user.daily_deep_limit, report_quota_mb: user.report_quota_mb },
          message: `今日免费对话额度（${user.daily_chat_limit} 次）已用完，请明日再试或前往「接入 AI」配置个人 API Key 继续使用`,
        };
      }
      db.prepare("UPDATE user_quota_usage SET chat_count = chat_count + 1 WHERE user_id = ? AND day = ?").run(user.id, day);
      db.exec("COMMIT");
      return {
        ok: true,
        quota: { day, chat_used: chatUsed + 1, chat_limit: user.daily_chat_limit, deep_used: deepUsed, deep_limit: user.daily_deep_limit, report_quota_mb: user.report_quota_mb },
      };
    }
    if (user.daily_deep_limit >= 0 && deepUsed >= user.daily_deep_limit) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        quota: { day, chat_used: chatUsed, chat_limit: user.daily_chat_limit, deep_used: deepUsed, deep_limit: user.daily_deep_limit, report_quota_mb: user.report_quota_mb },
        message: `今日免费深度任务额度（${user.daily_deep_limit} 次）已用完，请明日再试或配置个人 API Key 后继续`,
      };
    }
    db.prepare("UPDATE user_quota_usage SET deep_count = deep_count + 1 WHERE user_id = ? AND day = ?").run(user.id, day);
    db.exec("COMMIT");
    return {
      ok: true,
      quota: { day, chat_used: chatUsed, chat_limit: user.daily_chat_limit, deep_used: deepUsed + 1, deep_limit: user.daily_deep_limit, report_quota_mb: user.report_quota_mb },
    };
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }
}

export function visitorDailyLimit(env: NodeJS.ProcessEnv = process.env, dataRoot?: string): number {
  if (dataRoot) {
    const dbRaw = readSettingValue(dataRoot, "visitor_daily_chat_limit");
    if (dbRaw !== null && dbRaw !== "") {
      const n = Number(dbRaw);
      if (Number.isInteger(n) && n >= 0 && n <= 500) return n;
    }
  }
  const raw = String(env.VRA_VISITOR_AI_DAILY_LIMIT ?? "").trim();
  if (!raw) return 5;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 5;
}

export function getVisitorQuotaStatus(dataRoot: string, ip: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): { day: string; chat_used: number; chat_limit: number } {
  const db = getDb(dataRoot);
  const day = beijingDay(now);
  const limit = visitorDailyLimit(env, dataRoot);
  const row = db.prepare("SELECT chat_count FROM visitor_quota_usage WHERE ip = ? AND day = ?").get(ip || "-", day) as Record<string, unknown> | undefined;
  return { day, chat_used: Number(row?.chat_count ?? 0), chat_limit: limit };
}

export function consumeVisitorQuota(
  dataRoot: string,
  ip: string,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): { ok: true; chat_used: number; chat_limit: number } | { ok: false; chat_used: number; chat_limit: number; message: string } {
  const db = getDb(dataRoot);
  const day = beijingDay(now);
  const limit = visitorDailyLimit(env, dataRoot);
  const key = ip || "-";
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR IGNORE INTO visitor_quota_usage (ip, day, chat_count) VALUES (?, ?, 0)").run(key, day);
    const row = db.prepare("SELECT chat_count FROM visitor_quota_usage WHERE ip = ? AND day = ?").get(key, day) as Record<string, unknown>;
    const used = Number(row?.chat_count ?? 0);
    if (limit > 0 && used >= limit) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        chat_used: used,
        chat_limit: limit,
        message: `匿名访客每日可免费体验 ${limit} 次 AI 问答；登录或注册账号即可解锁每日 20 次免费问答、私人自选与云端同步`,
      };
    }
    db.prepare("UPDATE visitor_quota_usage SET chat_count = chat_count + 1 WHERE ip = ? AND day = ?").run(key, day);
    db.exec("COMMIT");
    return { ok: true, chat_used: used + 1, chat_limit: limit };
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }
}

// ---------------- 管理后台用户管理 ----------------

function dirStats(root: string, maxNodes = 6000): { bytes: number; files: number; truncated: boolean } {
  if (!fs.existsSync(root)) return { bytes: 0, files: 0, truncated: false };
  let bytes = 0;
  let files = 0;
  let visited = 0;
  let truncated = false;
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); }
    catch { continue; }
    for (const ent of entries) {
      visited += 1;
      if (visited > maxNodes) { truncated = true; return { bytes, files, truncated }; }
      const full = path.join(cur, ent.name);
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) stack.push(full);
        else if (st.isFile()) { bytes += st.size; files += 1; }
      } catch { /* 忽略并发删除项 */ }
    }
  }
  return { bytes, files, truncated };
}

function userContentCounts(userDir: string): { doc_count: number; record_count: number } {
  let docCount = 0;
  let recordCount = 0;
  try {
    const manifestFile = path.join(userDir, "knowledge", "reports", "manifest.json");
    const idxFile = fs.existsSync(manifestFile) ? manifestFile : path.join(userDir, "knowledge", "reports", "index.json");
    if (fs.existsSync(idxFile)) {
      const parsed = JSON.parse(fs.readFileSync(idxFile, "utf8")) as { reports?: unknown };
      if (Array.isArray(parsed.reports)) docCount = parsed.reports.length;
    }
  } catch { docCount = 0; }
  try {
    const ledgerDir = path.join(userDir, "ledger");
    if (fs.existsSync(ledgerDir)) {
      for (const f of fs.readdirSync(ledgerDir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(ledgerDir, f), "utf8")) as { records?: unknown };
          if (Array.isArray(parsed.records)) recordCount += parsed.records.length;
        } catch { /* 忽略损坏单文件 */ }
      }
    }
  } catch { recordCount = 0; }
  return { doc_count: docCount, record_count: recordCount };
}

export interface AdminUserListItem extends UserRecord {
  today_chat_used: number;
  today_deep_used: number;
  thread_count: number;
  active_sessions: number;
  workspace_bytes: number;
  doc_count: number;
  record_count: number;
}

export interface AdminUsersSummary {
  total_users: number;
  active_users: number;
  disabled_users: number;
  active_sessions: number;
  total_threads: number;
  today_active_users: number;
  today_user_chats: number;
  today_user_deeps: number;
  today_visitor_ips: number;
  today_visitor_chats: number;
  total_workspace_bytes: number;
  active_invites: number;
}

export function listUsersForAdmin(dataRoot: string, now = new Date()): {
  registration_mode: RegistrationMode;
  settings: SiteSettings;
  summary: AdminUsersSummary;
  users: AdminUserListItem[];
  invites: InviteRecord[];
} {
  const db = getDb(dataRoot);
  const day = beijingDay(now);
  const nowIso = now.toISOString();
  const rows = db.prepare(`
    SELECT u.*,
      COALESCE(q.chat_count, 0) AS today_chat_used,
      COALESCE(q.deep_count, 0) AS today_deep_used,
      (SELECT COUNT(*) FROM user_chat_threads t WHERE t.user_id = u.id) AS thread_count,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
    FROM users u
    LEFT JOIN user_quota_usage q ON q.user_id = u.id AND q.day = ?
    ORDER BY u.created_at DESC
    LIMIT 500
  `).all(nowIso, day) as Record<string, unknown>[];

  const users: AdminUserListItem[] = rows.map((r) => {
    const u = toUserRecord(r);
    const uDir = userDataDir(dataRoot, u.id);
    const ws = dirStats(uDir, 2000);
    const counts = userContentCounts(uDir);
    return {
      ...u,
      today_chat_used: Number(r.today_chat_used ?? 0),
      today_deep_used: Number(r.today_deep_used ?? 0),
      thread_count: Number(r.thread_count ?? 0),
      active_sessions: Number(r.active_sessions ?? 0),
      workspace_bytes: ws.bytes,
      doc_count: counts.doc_count,
      record_count: counts.record_count,
    };
  });

  const vRow = db.prepare(`
    SELECT COUNT(*) AS ips, COALESCE(SUM(chat_count), 0) AS chats
    FROM visitor_quota_usage
    WHERE day = ? AND chat_count > 0
  `).get(day) as Record<string, unknown> | undefined;

  const invites = listInviteCodes(dataRoot);
  const nowMs = now.getTime();
  const activeInvites = invites.filter((inv) =>
    !inv.disabled
    && inv.used_count < inv.max_uses
    && (!inv.expires_at || Date.parse(inv.expires_at) >= nowMs),
  ).length;

  const summary: AdminUsersSummary = {
    total_users: users.length,
    active_users: users.filter((u) => u.status === "active").length,
    disabled_users: users.filter((u) => u.status === "disabled").length,
    active_sessions: users.reduce((s, u) => s + u.active_sessions, 0),
    total_threads: users.reduce((s, u) => s + u.thread_count, 0),
    today_active_users: users.filter((u) => u.today_chat_used > 0 || u.today_deep_used > 0).length,
    today_user_chats: users.reduce((s, u) => s + u.today_chat_used, 0),
    today_user_deeps: users.reduce((s, u) => s + u.today_deep_used, 0),
    today_visitor_ips: Number(vRow?.ips ?? 0),
    today_visitor_chats: Number(vRow?.chats ?? 0),
    total_workspace_bytes: users.reduce((s, u) => s + u.workspace_bytes, 0),
    active_invites: activeInvites,
  };

  const settings = getSiteSettings(dataRoot);
  return {
    registration_mode: settings.registration_mode,
    settings,
    summary,
    users,
    invites,
  };
}

function generateTempPassword(len = 12): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export function adminResetUserPassword(
  dataRoot: string,
  userIdRaw: unknown,
  newPasswordRaw?: unknown,
): { user: UserRecord; temporary_password: string; revoked_sessions: number } {
  const userId = String(userIdRaw ?? "");
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "未找到该用户", 404);
  const nextPw = typeof newPasswordRaw === "string" && newPasswordRaw.length > 0
    ? checkPassword(newPasswordRaw)
    : generateTempPassword(12);
  const nextHash = hashPassword(nextPw);
  db.exec("BEGIN IMMEDIATE");
  let revoked = 0;
  try {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(nextHash, userId);
    const r = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    revoked = Number(r.changes ?? 0);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }
  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown>;
  return { user: toUserRecord(updated), temporary_password: nextPw, revoked_sessions: revoked };
}

export function adminRevokeUserSessions(dataRoot: string, userIdRaw: unknown): { user_id: string; revoked_sessions: number } {
  const userId = String(userIdRaw ?? "");
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT id FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "未找到该用户", 404);
  const r = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  return { user_id: userId, revoked_sessions: Number(r.changes ?? 0) };
}

export function adminResetUserTodayQuota(
  dataRoot: string,
  userIdRaw: unknown,
  now = new Date(),
): { user_id: string; day: string; cleared: boolean } {
  const userId = String(userIdRaw ?? "");
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT id FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "未找到该用户", 404);
  const day = beijingDay(now);
  const r = db.prepare("DELETE FROM user_quota_usage WHERE user_id = ? AND day = ?").run(userId, day);
  return { user_id: userId, day, cleared: Number(r.changes ?? 0) > 0 };
}

export function adminDeleteUser(
  dataRoot: string,
  userIdRaw: unknown,
): { deleted: true; user_id: string; username: string; freed_bytes: number } {
  const userId = String(userIdRaw ?? "");
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const row = db.prepare("SELECT id, username FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new AuthError("not_found", "未找到该用户", 404);
  const username = String(row.username ?? "");
  const uDir = userDataDir(dataRoot, userId);
  const stats = dirStats(uDir, 10000);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM user_quota_usage WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM user_chat_threads WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }

  try {
    fs.rmSync(uDir, { recursive: true, force: true });
  } catch { /* 目录若已被外部移除不影响账号清理 */ }

  return { deleted: true, user_id: userId, username, freed_bytes: stats.bytes };
}

export interface StorageItem {
  key: string;
  label: string;
  bytes: number;
  files: number;
  truncated: boolean;
}

export interface StorageBreakdown {
  generated_at: string;
  total_bytes: number;
  items: StorageItem[];
  auth_db: {
    bytes: number;
    active_sessions: number;
    expired_sessions: number;
    old_quota_rows: number;
    audit_log_rows: number;
    cloud_threads: number;
  };
}

function authDbFilesBytes(dataRoot: string): number {
  let total = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = path.join(dataRoot, `auth.db${suffix}`);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) total += st.size;
    } catch { /* 忽略不存在的 sidecar */ }
  }
  return total;
}

export function getStorageBreakdown(dataRoot: string, now = new Date()): StorageBreakdown {
  const db = getDb(dataRoot);
  const resolved = path.resolve(dataRoot);
  const dirs: [string, string][] = [
    ["users", "注册用户隔离空间"],
    ["snapshots", "实时数据快照"],
    ["relay_cache", "上游中转缓存"],
    ["runs", "深度任务归档"],
    ["backups", "系统备份"],
    ["logs", "运行日志"],
    ["knowledge", "管理员资料库"],
    ["ledger", "管理员台账"],
  ];
  const items: StorageItem[] = dirs.map(([key, label]) => {
    const st = dirStats(path.join(resolved, key), 6000);
    return { key, label, bytes: st.bytes, files: st.files, truncated: st.truncated };
  });
  const dbBytes = authDbFilesBytes(resolved);
  items.push({ key: "auth_db", label: "账号与会话库", bytes: dbBytes, files: dbBytes > 0 ? 1 : 0, truncated: false });
  items.sort((a, b) => b.bytes - a.bytes);

  const nowIso = now.toISOString();
  const cutoffDay = beijingDay(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
  const activeSessions = Number((db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?").get(nowIso) as Record<string, unknown>)?.n ?? 0);
  const expiredSessions = Number((db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE expires_at <= ?").get(nowIso) as Record<string, unknown>)?.n ?? 0);
  const oldUserQ = Number((db.prepare("SELECT COUNT(*) AS n FROM user_quota_usage WHERE day < ?").get(cutoffDay) as Record<string, unknown>)?.n ?? 0);
  const oldVisQ = Number((db.prepare("SELECT COUNT(*) AS n FROM visitor_quota_usage WHERE day < ?").get(cutoffDay) as Record<string, unknown>)?.n ?? 0);
  const auditRows = Number((db.prepare("SELECT COUNT(*) AS n FROM admin_audit_logs").get() as Record<string, unknown>)?.n ?? 0);
  const cloudThreads = Number((db.prepare("SELECT COUNT(*) AS n FROM user_chat_threads").get() as Record<string, unknown>)?.n ?? 0);

  return {
    generated_at: nowIso,
    total_bytes: items.reduce((s, x) => s + x.bytes, 0),
    items,
    auth_db: {
      bytes: dbBytes,
      active_sessions: activeSessions,
      expired_sessions: expiredSessions,
      old_quota_rows: oldUserQ + oldVisQ,
      audit_log_rows: auditRows,
      cloud_threads: cloudThreads,
    },
  };
}

export type MaintenanceAction =
  | "purge_expired_sessions"
  | "purge_old_quota"
  | "vacuum_auth_db"
  | "clear_relay_cache"
  | "refresh_dashboard_cache";

export function runAdminMaintenance(
  dataRoot: string,
  actionRaw: unknown,
  hooks?: { clearDashboardCache?: () => void },
  now = new Date(),
): { ok: true; action: MaintenanceAction; summary: string; detail: Record<string, number> } {
  const action = String(actionRaw ?? "") as MaintenanceAction;
  const db = getDb(dataRoot);
  const resolved = path.resolve(dataRoot);
  if (action === "purge_expired_sessions") {
    const r = db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString());
    const removed = Number(r.changes ?? 0);
    return { ok: true, action, summary: `已清理 ${removed} 条过期登录会话`, detail: { removed } };
  }
  if (action === "purge_old_quota") {
    const cutoffDay = beijingDay(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
    const r1 = db.prepare("DELETE FROM user_quota_usage WHERE day < ?").run(cutoffDay);
    const r2 = db.prepare("DELETE FROM visitor_quota_usage WHERE day < ?").run(cutoffDay);
    const removed = Number(r1.changes ?? 0) + Number(r2.changes ?? 0);
    return { ok: true, action, summary: `已清理 30 天前配额计数记录 ${removed} 条`, detail: { removed } };
  }
  if (action === "vacuum_auth_db") {
    const before = authDbFilesBytes(resolved);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
    const after = authDbFilesBytes(resolved);
    const saved = Math.max(0, before - after);
    return { ok: true, action, summary: `账号库已完成压缩整理（释放 ${saved} 字节）`, detail: { before_bytes: before, after_bytes: after, freed_bytes: saved } };
  }
  if (action === "clear_relay_cache") {
    const cacheDir = path.join(resolved, "relay_cache");
    let removedEntries = 0;
    let freedBytes = 0;
    if (fs.existsSync(cacheDir)) {
      const st = dirStats(cacheDir, 10000);
      freedBytes = st.bytes;
      for (const name of fs.readdirSync(cacheDir)) {
        fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true });
        removedEntries += 1;
      }
    }
    return { ok: true, action, summary: `已清空上游中转缓存 ${removedEntries} 项`, detail: { removed_entries: removedEntries, freed_bytes: freedBytes } };
  }
  if (action === "refresh_dashboard_cache") {
    hooks?.clearDashboardCache?.();
    return { ok: true, action, summary: "已清除后台监控 30 秒缓存快照，下次查询将重新聚合", detail: { cleared: 1 } };
  }
  throw new AuthError("bad_action", "不支持的维护操作类型", 400);
}

export function adminUpdateUser(
  dataRoot: string,
  input: {
    user_id: unknown;
    status?: unknown;
    daily_chat_limit?: unknown;
    daily_deep_limit?: unknown;
    report_quota_mb?: unknown;
  },
): UserRecord {
  const userId = String(input.user_id ?? "");
  if (!USER_ID_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
  const db = getDb(dataRoot);
  const curRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!curRow) throw new AuthError("not_found", "未找到该用户", 404);
  const cur = toUserRecord(curRow);

  let status = cur.status;
  if (input.status !== undefined) {
    if (input.status !== "active" && input.status !== "disabled") throw new AuthError("bad_status", "账号状态只支持 active / disabled", 400);
    status = input.status;
  }
  const intField = (val: unknown, fallback: number, min: number, max: number, label: string): number => {
    if (val === undefined) return fallback;
    const n = Number(val);
    if (!Number.isInteger(n) || n < min || n > max) throw new AuthError("bad_quota", `${label} 须为 ${min}–${max} 的整数`, 400);
    return n;
  };
  const dailyChat = intField(input.daily_chat_limit, cur.daily_chat_limit, 0, 10000, "每日对话限额");
  const dailyDeep = intField(input.daily_deep_limit, cur.daily_deep_limit, 0, 500, "每日深度限额");
  const reportMb = intField(input.report_quota_mb, cur.report_quota_mb, 10, 2048, "资料库容量(MB)");

  db.prepare(`
    UPDATE users
    SET status = ?, daily_chat_limit = ?, daily_deep_limit = ?, report_quota_mb = ?
    WHERE id = ?
  `).run(status, dailyChat, dailyDeep, reportMb, userId);
  if (status === "disabled") {
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }
  const nextRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as Record<string, unknown>;
  return toUserRecord(nextRow);
}

// ---------------- 云端 AI 对话历史 ----------------

function parseMessagesJson(raw: unknown): CloudThreadMessage[] {
  if (!Array.isArray(raw)) throw new AuthError("bad_messages", "messages 必须是数组", 400);
  const out: CloudThreadMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object" || Array.isArray(m)) continue;
    const o = m as Record<string, unknown>;
    const role = o.role === "assistant" ? "assistant" : o.role === "user" ? "user" : null;
    if (!role) continue;
    const id = typeof o.id === "string" && o.id ? o.id.slice(0, 64) : crypto.randomUUID();
    const content = typeof o.content === "string" ? o.content : "";
    const thinking = typeof o.thinking === "string" && o.thinking ? o.thinking : undefined;
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : Date.now();
    out.push({
      id,
      role,
      content,
      ...(thinking ? { thinking } : {}),
      ...(Array.isArray(o.tools) ? { tools: o.tools } : {}),
      ...(Array.isArray(o.sources) ? { sources: o.sources } : {}),
      ...(Array.isArray(o.pendingResearch) ? { pendingResearch: o.pendingResearch } : {}),
      at,
    });
  }
  return out;
}

const CHAT_OWNER_RE = /^(u_[0-9a-f]{16}|admin:[A-Za-z0-9_-]{1,32})$/;
function assertChatOwner(userId: string): void {
  if (!CHAT_OWNER_RE.test(userId)) throw new AuthError("bad_user_id", "用户标识无效", 400);
}

export function listCloudThreads(dataRoot: string, userId: string): CloudThreadRecord[] {
  assertChatOwner(userId);
  const db = getDb(dataRoot);
  const rows = db.prepare(`
    SELECT thread_id, title, messages_json, updated_at, created_at
    FROM user_chat_threads
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(userId, MAX_THREADS_PER_USER) as Record<string, unknown>[];
  return rows.map((r) => {
    let messages: CloudThreadMessage[] = [];
    try {
      const parsed = JSON.parse(String(r.messages_json ?? "[]")) as unknown;
      if (Array.isArray(parsed)) messages = parsed as CloudThreadMessage[];
    } catch { messages = []; }
    return {
      thread_id: String(r.thread_id),
      title: String(r.title ?? "新对话"),
      updated_at: Number(r.updated_at ?? 0),
      created_at: Number(r.created_at ?? 0),
      message_count: messages.length,
      messages,
    };
  });
}

export function saveCloudThread(
  dataRoot: string,
  userId: string,
  input: { thread_id: unknown; title?: unknown; messages: unknown; created_at?: unknown; updated_at?: unknown },
): CloudThreadRecord {
  assertChatOwner(userId);
  const threadId = typeof input.thread_id === "string" ? input.thread_id.trim() : "";
  if (!THREAD_ID_RE.test(threadId)) throw new AuthError("bad_thread_id", "会话编号格式无效", 400);
  const messages = parseMessagesJson(input.messages);
  const json = JSON.stringify(messages);
  if (Buffer.byteLength(json, "utf8") > MAX_THREAD_BYTES) {
    throw new AuthError("thread_too_large", "单条会话历史超出体积上限", 413);
  }
  const titleRaw = typeof input.title === "string" ? input.title.trim().replace(/[\u0000-\u001f\u007f]/g, "") : "";
  const title = titleRaw ? titleRaw.slice(0, 60) : "新对话";
  const now = Date.now();
  const createdAt = Number.isFinite(Number(input.created_at)) ? Number(input.created_at) : now;
  const updatedAt = Number.isFinite(Number(input.updated_at)) ? Number(input.updated_at) : now;

  const db = getDb(dataRoot);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      INSERT INTO user_chat_threads (user_id, thread_id, title, messages_json, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, thread_id) DO UPDATE SET
        title = excluded.title,
        messages_json = excluded.messages_json,
        updated_at = excluded.updated_at
    `).run(userId, threadId, title, json, updatedAt, createdAt);

    db.prepare(`
      DELETE FROM user_chat_threads
      WHERE user_id = ? AND thread_id NOT IN (
        SELECT thread_id FROM user_chat_threads WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?
      )
    `).run(userId, userId, MAX_THREADS_PER_USER);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }
  return { thread_id: threadId, title, updated_at: updatedAt, created_at: createdAt, message_count: messages.length, messages };
}

export function deleteCloudThread(dataRoot: string, userId: string, threadIdRaw: unknown): { deleted: boolean } {
  assertChatOwner(userId);
  const threadId = typeof threadIdRaw === "string" ? threadIdRaw.trim() : "";
  if (!THREAD_ID_RE.test(threadId)) throw new AuthError("bad_thread_id", "会话编号格式无效", 400);
  const db = getDb(dataRoot);
  const r = db.prepare("DELETE FROM user_chat_threads WHERE user_id = ? AND thread_id = ?").run(userId, threadId);
  return { deleted: r.changes > 0 };
}
