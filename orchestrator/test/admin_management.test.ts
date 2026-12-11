/**
 * 后台高级运营管理、动态策略热更新、用户全生命周期管控、安全维护与审计日志测试。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { upsertRecord } from "../src/ledger.ts";
import type { ServiceContext } from "../src/service.ts";
import { closeAuthDb, userDataDir } from "../src/users.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "a".repeat(32);
const ADMIN_USER = (process.env.VRA_ADMIN_USER ?? "zzw").trim() || "zzw";
const ADMIN_PASSWORD = process.env.VRA_ADMIN_PASSWORD ?? "123456";

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-admmgmt-"));
  return {
    ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" },
    cleanup: () => {
      closeAuthDb(dataRoot);
      fs.rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

function cookiePair(res: Response, name: string): string {
  const list = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie") ?? ""];
  for (const item of list) {
    const m = new RegExp(`(?:^|[;,\\s])${name}=([^;]+)`).exec(item);
    if (m?.[1] && !/Max-Age=0/i.test(item)) return `${name}=${m[1]}`;
  }
  return "";
}

async function withServer(
  ctx: ServiceContext,
  fn: (reqJson: (p: string, opts?: { method?: string; body?: unknown; ip?: string; cookie?: string }) => Promise<Response>) => Promise<void>,
): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reqJson = (p: string, opts: { method?: string; body?: unknown; ip?: string; cookie?: string } = {}) => {
    const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${TOKEN}`,
      "X-Real-IP": opts.ip ?? "198.51.100.60",
    };
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`${base}${p}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  };
  try {
    await fn(reqJson);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function loginAdmin(
  reqJson: (p: string, opts?: { method?: string; body?: unknown; ip?: string; cookie?: string }) => Promise<Response>,
): Promise<string> {
  const res = await reqJson("/auth/login", { body: { username: ADMIN_USER, password: ADMIN_PASSWORD }, ip: "198.51.100.251" });
  assert.equal(res.status, 200);
  return cookiePair(res, "vra_token");
}

test("站点策略热更新：新用户默认配额、访客试用限额动态生效与全站公告发布撤回", async () => {
  const t = tmpCtx();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "30";
  try {
    await withServer(t.ctx, async (reqJson) => {
      const adm = await loginAdmin(reqJson);
      const upd = await reqJson("/admin/settings", {
        cookie: adm,
        body: {
          default_daily_chat_limit: 15,
          default_daily_deep_limit: 2,
          default_report_quota_mb: 80,
          visitor_daily_chat_limit: 2,
          announcement: { enabled: true, level: "warn", title: "维护通知", message: "凌晨升级不停服" },
        },
      });
      assert.equal(upd.status, 200);
      const updBody = await upd.json() as { settings: { default_daily_chat_limit: number; visitor_daily_chat_limit: number; visitor_limit_overridden: boolean } };
      assert.equal(updBody.settings.default_daily_chat_limit, 15);
      assert.equal(updBody.settings.visitor_daily_chat_limit, 2);
      assert.equal(updBody.settings.visitor_limit_overridden, true);

      // 访客 /auth/me 实时拿到公告和覆盖后的 2 次试用额度
      const vIp = "198.51.100.81";
      const meV = await (await reqJson("/auth/me", { ip: vIp })).json() as { quota: { chat_limit: number }; announcement: { title: string; level: string } | null };
      assert.equal(meV.quota.chat_limit, 2);
      assert.equal(meV.announcement?.title, "维护通知");
      assert.equal(meV.announcement?.level, "warn");

      // 新用户注册自动继承 15 / 2 / 80MB
      const reg = await reqJson("/auth/register", { body: { username: "policy_u", password: "Password123!" }, ip: "198.51.100.82" });
      assert.equal(reg.status, 200);
      const regBody = await reg.json() as { quota: { chat_limit: number; deep_limit: number; report_quota_mb: number } };
      assert.equal(regBody.quota.chat_limit, 15);
      assert.equal(regBody.quota.deep_limit, 2);
      assert.equal(regBody.quota.report_quota_mb, 80);

      // 访客连续调用超过 2 次立即 429 visitor_quota_exceeded
      assert.notEqual((await reqJson("/chat", { body: { message: "v1", session: "s", executionMode: "direct" }, ip: vIp })).status, 429);
      assert.notEqual((await reqJson("/chat", { body: { message: "v2", session: "s", executionMode: "direct" }, ip: vIp })).status, 429);
      const v3 = await reqJson("/chat", { body: { message: "v3", session: "s", executionMode: "direct" }, ip: vIp });
      assert.equal(v3.status, 429);
      assert.equal((await v3.json() as { error: string }).error, "visitor_quota_exceeded");

      // 关闭公告后 /auth/me 返回 null
      assert.equal((await reqJson("/admin/settings", { cookie: adm, body: { announcement: { enabled: false, level: "info", title: "", message: "" } } })).status, 200);
      const meAfter = await (await reqJson("/auth/me", { ip: vIp })).json() as { announcement: unknown };
      assert.equal(meAfter.announcement, null);
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});

test("用户全生命周期管控：统计汇总、清额度、踢下线、重置密码及彻底删除", async () => {
  const t = tmpCtx();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "30";
  try {
    await withServer(t.ctx, async (reqJson) => {
      const adm = await loginAdmin(reqJson);
      const reg = await reqJson("/auth/register", { body: { username: "life_u", password: "InitPassword#1", display_name: "生命周期" }, ip: "198.51.100.83" });
      assert.equal(reg.status, 200);
      const userId = (await reg.json() as { user: { id: string } }).user.id;
      const s1 = cookiePair(reg, "vra_session");

      // 写入隔离数据与消耗 1 次今日对话额度
      assert.equal((await reqJson("/ledger/watch", { cookie: s1, body: { symbol: "600519", name: "贵州茅台" } })).status, 200);
      assert.equal((await reqJson("/reports", { cookie: s1, body: { name: "doc1.md", content: Buffer.from("# 用户文档", "utf8").toString("base64") } })).status, 200);
      assert.equal((await reqJson("/chats", { cookie: s1, body: { thread_id: "thr_life_1", title: "测试会话", messages: [{ id: "m1", role: "user", content: "hi", at: 100 }], created_at: 100, updated_at: 100 } })).status, 200);
      await reqJson("/chat", { cookie: s1, body: { message: "消耗一次额度", session: "slife", executionMode: "direct" } });

      // 管理员拉取总览核对统计字段
      const list1 = await (await reqJson("/admin/users", { cookie: adm })).json() as {
        summary: { total_users: number; active_sessions: number; total_threads: number; today_user_chats: number; total_workspace_bytes: number };
        users: Array<{ id: string; doc_count: number; record_count: number; active_sessions: number; workspace_bytes: number; today_chat_used: number }>;
      };
      assert.equal(list1.summary.total_users, 1);
      assert.equal(list1.summary.total_threads, 1);
      assert.equal(list1.summary.today_user_chats, 1);
      assert.ok(list1.summary.total_workspace_bytes > 0);
      const uRow = list1.users[0]!;
      assert.equal(uRow.id, userId);
      assert.equal(uRow.doc_count, 1);
      assert.equal(uRow.record_count, 1);
      assert.equal(uRow.active_sessions, 1);
      assert.equal(uRow.today_chat_used, 1);
      assert.ok(uRow.workspace_bytes > 0);

      // 1. 清零今日额度
      assert.equal((await reqJson("/admin/users/reset-quota", { cookie: adm, body: { user_id: userId } })).status, 200);
      const meResetQ = await (await reqJson("/auth/me", { cookie: s1 })).json() as { quota: { chat_used: number } };
      assert.equal(meResetQ.quota.chat_used, 0);

      // 2. 踢下线
      const rev = await reqJson("/admin/users/revoke-sessions", { cookie: adm, body: { user_id: userId } });
      assert.equal(rev.status, 200);
      assert.equal((await rev.json() as { revoked_sessions: number }).revoked_sessions, 1);
      assert.equal((await (await reqJson("/auth/me", { cookie: s1 })).json() as { role: string }).role, "visitor");

      // 重登拿到 s2
      const l2 = await reqJson("/auth/login", { body: { username: "life_u", password: "InitPassword#1" }, ip: "198.51.100.84" });
      assert.equal(l2.status, 200);
      const s2 = cookiePair(l2, "vra_session");

      // 3. 重置密码：生成随机临时密码，吊销 s2，旧密码失效，新临时密码可登录
      const rst = await reqJson("/admin/users/reset-password", { cookie: adm, body: { user_id: userId } });
      assert.equal(rst.status, 200);
      const rstBody = await rst.json() as { temporary_password: string; revoked_sessions: number };
      assert.ok(rstBody.temporary_password.length >= 12);
      assert.equal(rstBody.revoked_sessions, 1);
      assert.equal((await (await reqJson("/auth/me", { cookie: s2 })).json() as { role: string }).role, "visitor");
      assert.equal((await reqJson("/auth/login", { body: { username: "life_u", password: "InitPassword#1" }, ip: "198.51.100.205" })).status, 401);
      assert.equal((await reqJson("/auth/login", { body: { username: "life_u", password: rstBody.temporary_password }, ip: "198.51.100.85" })).status, 200);

      // 4. 彻底删除账号及目录
      const uDir = userDataDir(t.ctx.dataRoot, userId);
      assert.ok(fs.existsSync(uDir));
      const del = await reqJson("/admin/users/delete", { cookie: adm, body: { user_id: userId } });
      assert.equal(del.status, 200);
      assert.equal((await del.json() as { deleted: boolean }).deleted, true);
      assert.equal(fs.existsSync(uDir), false, "删除账号后物理隔离目录必须清理");
      const list2 = await (await reqJson("/admin/users", { cookie: adm })).json() as { users: unknown[] };
      assert.equal(list2.users.length, 0);
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});

test("批量邀请码删除、存储占用统计、安全维护操作、审计脱敏与越权拦截", async () => {
  const t = tmpCtx();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "30";
  try {
    // 预置受保护数据与可清理缓存
    upsertRecord(t.ctx.dataRoot, "watch", { symbol: "000001", name: "平安银行" });
    fs.mkdirSync(path.join(t.ctx.dataRoot, "relay_cache"), { recursive: true });
    fs.writeFileSync(path.join(t.ctx.dataRoot, "relay_cache", "temp.json"), '{"cached":true}');

    await withServer(t.ctx, async (reqJson) => {
      const adm = await loginAdmin(reqJson);
      const reg = await reqJson("/auth/register", { body: { username: "norm_u", password: "Password123!" }, ip: "198.51.100.86" });
      const normCookie = cookiePair(reg, "vra_session");
      const normId = (await reg.json() as { user: { id: string } }).user.id;

      // 1. 普通用户与匿名访客调全部新增运维接口均返回 403 operator_only
      for (const [p, body] of [
        ["/admin/audit", undefined],
        ["/admin/storage", undefined],
        ["/admin/maintenance", { action: "purge_expired_sessions" }],
        ["/admin/users/reset-password", { user_id: normId }],
        ["/admin/users/revoke-sessions", { user_id: normId }],
        ["/admin/users/reset-quota", { user_id: normId }],
        ["/admin/users/delete", { user_id: normId }],
        ["/admin/invites/delete", { code: "NOPE" }],
      ] as [string, unknown][]) {
        const rUser = await reqJson(p, { cookie: normCookie, body, ip: "198.51.100.86" });
        assert.equal(rUser.status, 403, `普通用户调用 ${p} 必须 403`);
        assert.equal((await rUser.json() as { error: string }).error, "operator_only");
        const rVis = await reqJson(p, { body, ip: "198.51.100.87" });
        assert.equal(rVis.status, 403, `访客调用 ${p} 必须 403`);
      }

      // 2. 批量创建 3 个 7 天过期邀请码，并彻底删除第 1 个
      const batch = await reqJson("/admin/invites/create", { cookie: adm, body: { count: 3, max_uses: 2, expires_in_days: 7, note: "批量" } });
      assert.equal(batch.status, 200);
      const batchBody = await batch.json() as { invites: Array<{ code: string; expires_at: string | null }> };
      assert.equal(batchBody.invites.length, 3);
      assert.ok(batchBody.invites.every((x) => typeof x.expires_at === "string" && Date.parse(x.expires_at) > Date.now()));
      assert.equal((await reqJson("/admin/invites/delete", { cookie: adm, body: { code: batchBody.invites[0]!.code } })).status, 200);
      const afterDelInv = await (await reqJson("/admin/users", { cookie: adm })).json() as { invites: Array<{ code: string }> };
      assert.equal(afterDelInv.invites.length, 2);

      // 3. 存储分析
      const st = await (await reqJson("/admin/storage", { cookie: adm })).json() as { total_bytes: number; items: Array<{ key: string; bytes: number }> };
      assert.ok(st.total_bytes > 0);
      assert.ok(st.items.some((x) => x.key === "relay_cache" && x.bytes > 0));
      assert.ok(st.items.some((x) => x.key === "ledger" && x.bytes > 0));

      // 4. 执行 5 项维护动作，验证只清理 relay_cache 不碰 ledger
      for (const action of ["purge_expired_sessions", "purge_old_quota", "vacuum_auth_db", "clear_relay_cache", "refresh_dashboard_cache"]) {
        const mr = await reqJson("/admin/maintenance", { cookie: adm, body: { action } });
        assert.equal(mr.status, 200, `${action} 应成功`);
      }
      assert.equal(fs.existsSync(path.join(t.ctx.dataRoot, "relay_cache", "temp.json")), false, "relay_cache 应被清空");
      assert.ok(fs.existsSync(path.join(t.ctx.dataRoot, "ledger", "watch.json")), "ledger 绝不可被误清");

      // 5. 重置密码后审计日志不应记录明文密码
      const rst = await (await reqJson("/admin/users/reset-password", { cookie: adm, body: { user_id: normId, new_password: "SecretTempValue#99" } })).json() as { temporary_password: string };
      assert.equal(rst.temporary_password, "SecretTempValue#99");
      const au = await (await reqJson("/admin/audit", { cookie: adm })).json() as { entries: Array<{ action: string; detail: Record<string, unknown> }> };
      assert.ok(au.entries.length >= 7);
      const resetEntry = au.entries.find((e) => e.action === "reset_password");
      assert.ok(resetEntry);
      assert.equal(JSON.stringify(resetEntry).includes("SecretTempValue#99"), false, "审计日志严禁泄露明文密码");
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});
