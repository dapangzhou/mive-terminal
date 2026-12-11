/**
 * 开放式注册、邀请码准入、三角色边界、物理多租户隔离、配额与 BYOK 绕过综合测试。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { upsertRecord } from "../src/ledger.ts";
import { addReport } from "../src/report_library.ts";
import type { ServiceContext } from "../src/service.ts";
import { closeAuthDb, setRegistrationMode, userDataDir } from "../src/users.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "m".repeat(32);
const ADMIN_USER = (process.env.VRA_ADMIN_USER ?? "zzw").trim() || "zzw";
const ADMIN_PASSWORD = process.env.VRA_ADMIN_PASSWORD ?? "123456";

function tmpRoot(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-mt-"));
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
      "X-Real-IP": opts.ip ?? "198.51.100.10",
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

async function loginAdminCookie(
  reqJson: (p: string, opts?: { method?: string; body?: unknown; ip?: string; cookie?: string }) => Promise<Response>,
  ip = "198.51.100.250",
): Promise<string> {
  const res = await reqJson("/auth/login", { body: { username: ADMIN_USER, password: ADMIN_PASSWORD }, ip });
  assert.equal(res.status, 200, "管理员应可正常登录");
  const c = cookiePair(res, "vra_token");
  assert.ok(c.startsWith("vra_token="), "管理员登录应签发 vra_token HttpOnly cookie");
  return c;
}

async function withMockLlmServer(fn: (baseURL: string, seenModels: string[]) => Promise<void>): Promise<void> {
  const seen: string[] = [];
  const srv = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    let probeToken = "";
    try {
      const parsed = JSON.parse(raw || "{}") as { model?: string; messages?: Array<{ content?: unknown }> };
      seen.push(String(parsed.model ?? ""));
      const allText = (parsed.messages ?? []).map((m) => String(m.content ?? "")).join("\n");
      const m = /连接检测令牌:(probe-[0-9a-f]+)/.exec(allText);
      if (m?.[1]) probeToken = m[1];
    } catch {
      seen.push("");
    }
    const content = probeToken ? probeToken : "Mock reply ok";
    const payload = JSON.stringify({
      id: "chatcmpl-mock",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
    });
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
    res.end(payload);
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`;
  try {
    await fn(baseURL, seen);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

test("注册开关、邀请码准入、用户名/密码校验与同 IP 频控", async () => {
  const t = tmpRoot();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "3";
  try {
    await withServer(t.ctx, async (reqJson) => {
      // 1. 匿名访客初始状态：open 模式，无 admin_user
      const me0 = await reqJson("/auth/me", { ip: "198.51.100.11" });
      assert.equal(me0.status, 200);
      const j0 = await me0.json() as { role: string; registration_mode: string; admin_user?: string };
      assert.equal(j0.role, "visitor");
      assert.equal(j0.registration_mode, "open");
      assert.equal(j0.admin_user, undefined);

      // 2. 合法用户开放注册：自动种下 vra_session cookie 并创建物理目录
      const reg1 = await reqJson("/auth/register", {
        body: { username: "alice_01", password: "Password123!", display_name: "Alice" },
        ip: "198.51.100.11",
      });
      assert.equal(reg1.status, 200);
      const setCookieRaw = (reg1.headers.getSetCookie?.() ?? [reg1.headers.get("set-cookie") ?? ""]).join("; ");
      assert.match(setCookieRaw, /vra_session=/);
      assert.match(setCookieRaw, /HttpOnly/i);
      const sAlice = cookiePair(reg1, "vra_session");
      assert.ok(sAlice.startsWith("vra_session="));
      const regBody1 = await reg1.json() as { role: string; user: { id: string; username: string }; quota: { chat_limit: number; deep_limit: number } };
      assert.equal(regBody1.role, "user");
      assert.equal(regBody1.user.username, "alice_01");
      assert.equal(regBody1.quota.chat_limit, 20);
      assert.equal(regBody1.quota.deep_limit, 1);
      assert.ok(fs.existsSync(userDataDir(t.ctx.dataRoot, regBody1.user.id)), "应创建用户物理隔离目录");

      // 3. 保留名、重名、非法名、短密码拒绝
      for (const bad of [
        { username: ADMIN_USER, password: "Password123!", code: 400 },
        { username: "admin", password: "Password123!", code: 400 },
        { username: "alice_01", password: "Password123!", code: 409 },
        { username: "ab", password: "Password123!", code: 400 },
        { username: "bob_ok", password: "short", code: 400 },
      ]) {
        const r = await reqJson("/auth/register", { body: { username: bad.username, password: bad.password }, ip: "198.51.100.12" });
        assert.equal(r.status, bad.code, `用户名=${bad.username} 应返回 ${bad.code}`);
      }

      // 4. 管理员切换为 invite 模式：无码/错码拒绝，单次邀请码用完即止，停用码不可用
      const adminCookie = await loginAdminCookie(reqJson);
      const setInv = await reqJson("/admin/settings", { cookie: adminCookie, body: { registration_mode: "invite" } });
      assert.equal(setInv.status, 200);
      assert.equal((await setInv.json() as { registration_mode: string }).registration_mode, "invite");

      const noCode = await reqJson("/auth/register", { body: { username: "bob_02", password: "Password123!" }, ip: "198.51.100.13" });
      assert.equal(noCode.status, 403);
      assert.equal((await noCode.json() as { error: string }).error, "invite_required");

      const badCode = await reqJson("/auth/register", { body: { username: "bob_02", password: "Password123!", invite_code: "NO_SUCH_CODE" }, ip: "198.51.100.13" });
      assert.equal(badCode.status, 403);

      const mk1 = await reqJson("/admin/invites/create", { cookie: adminCookie, body: { code: "BETA1", max_uses: 1, note: "一次性" } });
      assert.equal(mk1.status, 200);
      const mk2 = await reqJson("/admin/invites/create", { cookie: adminCookie, body: { code: "BETA_OFF", max_uses: 5 } });
      assert.equal(mk2.status, 200);
      assert.equal((await reqJson("/admin/invites/disable", { cookie: adminCookie, body: { code: "BETA_OFF", disabled: true } })).status, 200);

      const useDisabled = await reqJson("/auth/register", { body: { username: "bob_02", password: "Password123!", invite_code: "BETA_OFF" }, ip: "198.51.100.14" });
      assert.equal(useDisabled.status, 403);

      const okInv = await reqJson("/auth/register", { body: { username: "bob_02", password: "Password123!", invite_code: "beta1" }, ip: "198.51.100.15" });
      assert.equal(okInv.status, 200, "大小写不敏感的有效邀请码应成功注册");

      const reuseInv = await reqJson("/auth/register", { body: { username: "carol_03", password: "Password123!", invite_code: "BETA1" }, ip: "198.51.100.16" });
      assert.equal(reuseInv.status, 403);
      assert.equal((await reuseInv.json() as { error: string }).error, "invite_exhausted");

      // 5. 管理员切换 closed 模式：禁止新用户注册
      assert.equal((await reqJson("/admin/settings", { cookie: adminCookie, body: { registration_mode: "closed" } })).status, 200);
      const closedRes = await reqJson("/auth/register", { body: { username: "dave_04", password: "Password123!", invite_code: "BETA1" }, ip: "198.51.100.17" });
      assert.equal(closedRes.status, 403);
      assert.equal((await closedRes.json() as { error: string }).error, "registration_closed");

      // 6. 恢复 open，验证同 IP 小时注册限流（第 4 次返回 429）
      setRegistrationMode(t.ctx.dataRoot, "open");
      const floodIp = "198.51.100.99";
      for (let i = 1; i <= 3; i++) {
        const r = await reqJson("/auth/register", { body: { username: `flood_${i}`, password: "Password123!" }, ip: floodIp });
        assert.equal(r.status, 200, `同 IP 第 ${i} 次注册应允许`);
      }
      const r4 = await reqJson("/auth/register", { body: { username: "flood_4", password: "Password123!" }, ip: floodIp });
      assert.equal(r4.status, 429, "超过同 IP 每小时上限应返回 429");
      assert.equal((await r4.json() as { error: string }).error, "register_rate_limited");
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});

test("登录登出、改密吊销他端会话、修改昵称与停用封禁", async () => {
  const t = tmpRoot();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "20";
  try {
    await withServer(t.ctx, async (reqJson) => {
      const reg = await reqJson("/auth/register", { body: { username: "sec_user", password: "OldPassword#1" }, ip: "198.51.100.21" });
      assert.equal(reg.status, 200);
      const regData = await reg.json() as { user: { id: string } };
      const s1 = cookiePair(reg, "vra_session");

      // 第二个设备登录拿到 s2
      const login2 = await reqJson("/auth/login", { body: { username: "sec_user", password: "OldPassword#1" }, ip: "198.51.100.22" });
      assert.equal(login2.status, 200);
      const s2 = cookiePair(login2, "vra_session");
      assert.notEqual(s1, s2);

      // 错误密码 401
      const bad = await reqJson("/auth/login", { body: { username: "sec_user", password: "WrongPassword#1" }, ip: "198.51.100.201" });
      assert.equal(bad.status, 401);

      // 更新昵称
      const prof = await reqJson("/auth/profile", { cookie: s1, body: { display_name: "研究猿" } });
      assert.equal(prof.status, 200);
      assert.equal((await prof.json() as { user: { display_name: string } }).user.display_name, "研究猿");

      // s1 改密后：当前 s1 保留，s2 被吊销退回 visitor；旧密码被拒，新密码可登录
      const chg = await reqJson("/auth/password", { cookie: s1, body: { current_password: "OldPassword#1", new_password: "NewPassword#2" } });
      assert.equal(chg.status, 200);
      assert.equal((await (await reqJson("/auth/me", { cookie: s1 })).json() as { role: string }).role, "user");
      assert.equal((await (await reqJson("/auth/me", { cookie: s2 })).json() as { role: string }).role, "visitor");
      assert.equal((await reqJson("/auth/login", { body: { username: "sec_user", password: "OldPassword#1" }, ip: "198.51.100.202" })).status, 401);
      const loginNew = await reqJson("/auth/login", { body: { username: "sec_user", password: "NewPassword#2" }, ip: "198.51.100.23" });
      assert.equal(loginNew.status, 200);
      const s3 = cookiePair(loginNew, "vra_session");

      // 管理员停用账号：旧会话失效，重新登录被拒绝
      const adminCookie = await loginAdminCookie(reqJson);
      const dis = await reqJson("/admin/users/update", { cookie: adminCookie, body: { user_id: regData.user.id, status: "disabled" } });
      assert.equal(dis.status, 200);
      assert.equal((await (await reqJson("/auth/me", { cookie: s1 })).json() as { role: string }).role, "visitor");
      assert.equal((await (await reqJson("/auth/me", { cookie: s3 })).json() as { role: string }).role, "visitor");
      const disabledLogin = await reqJson("/auth/login", { body: { username: "sec_user", password: "NewPassword#2" }, ip: "198.51.100.24" });
      assert.equal(disabledLogin.status, 403);

      // 恢复并验证显式登出
      assert.equal((await reqJson("/admin/users/update", { cookie: adminCookie, body: { user_id: regData.user.id, status: "active" } })).status, 200);
      const loginAgain = await reqJson("/auth/login", { body: { username: "sec_user", password: "NewPassword#2" }, ip: "198.51.100.25" });
      assert.equal(loginAgain.status, 200);
      const s4 = cookiePair(loginAgain, "vra_session");
      assert.equal((await reqJson("/auth/logout", { cookie: s4, body: {} })).status, 200);
      assert.equal((await (await reqJson("/auth/me", { cookie: s4 })).json() as { role: string }).role, "visitor");
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});

test("物理多租户严格隔离：User A / User B / 管理员 legacy 数据互不可见，用户报告上限生效", async () => {
  const t = tmpRoot();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "20";
  try {
    // 预置管理员 legacy 数据（.local/ledger/watch.json + 管理员资料）
    upsertRecord(t.ctx.dataRoot, "watch", { symbol: "000001", name: "平安银行" });
    await addReport(t.ctx.dataRoot, {
      name: "admin-legacy.md",
      content: Buffer.from("# 管理员既有研报\n核心观点内容", "utf8").toString("base64"),
    });

    await withServer(t.ctx, async (reqJson) => {
      const regA = await reqJson("/auth/register", { body: { username: "user_a", password: "Password123!" }, ip: "198.51.100.31" });
      const regB = await reqJson("/auth/register", { body: { username: "user_b", password: "Password123!" }, ip: "198.51.100.32" });
      const sA = cookiePair(regA, "vra_session");
      const sB = cookiePair(regB, "vra_session");
      const adminCookie = await loginAdminCookie(reqJson);

      // User A 写入自选、云端对话、资料
      assert.equal((await reqJson("/ledger/watch", { cookie: sA, body: { symbol: "600519", name: "贵州茅台" } })).status, 200);
      assert.equal((await reqJson("/chats", {
        cookie: sA,
        body: { thread_id: "thr_alice_1", title: "茅台讨论", messages: [{ id: "m1", role: "user", content: "分析茅台", at: 1000 }], created_at: 1000, updated_at: 1000 },
      })).status, 200);
      assert.equal((await reqJson("/reports", {
        cookie: sA,
        body: { name: "alice-note.md", content: Buffer.from("# Alice 笔记", "utf8").toString("base64") },
      })).status, 200);

      // User A 看得到自己的，但完全看不到管理员 legacy 与 User B 数据
      const aWatch = await (await reqJson("/ledger/watch", { cookie: sA })).json() as { watch: Array<{ symbol?: string }> };
      assert.deepEqual(aWatch.watch.map((x) => x.symbol), ["600519"]);
      const aReports = await (await reqJson("/reports", { cookie: sA })).json() as Array<{ name: string }>;
      assert.deepEqual(aReports.map((x) => x.name), ["alice-note.md"]);
      const aChats = await (await reqJson("/chats", { cookie: sA })).json() as { threads: Array<{ thread_id: string }> };
      assert.deepEqual(aChats.threads.map((x) => x.thread_id), ["thr_alice_1"]);

      // User B 空空如也，看不到 User A 与管理员任何数据
      const bWatch = await (await reqJson("/ledger/watch", { cookie: sB })).json() as { watch: unknown[] };
      assert.deepEqual(bWatch.watch, []);
      const bReports = await (await reqJson("/reports", { cookie: sB })).json() as unknown[];
      assert.deepEqual(bReports, []);
      const bChats = await (await reqJson("/chats", { cookie: sB })).json() as { threads: unknown[] };
      assert.deepEqual(bChats.threads, []);

      // 管理员完整保留 legacy 数据，不混入 User A 数据
      const admWatch = await (await reqJson("/ledger/watch", { cookie: adminCookie })).json() as { watch: Array<{ symbol?: string }> };
      assert.deepEqual(admWatch.watch.map((x) => x.symbol), ["000001"]);
      const admReports = await (await reqJson("/reports", { cookie: adminCookie })).json() as Array<{ name: string }>;
      assert.deepEqual(admReports.map((x) => x.name), ["admin-legacy.md"]);

      // 验证普通用户资料库 30 文件配额上限
      for (let i = 2; i <= 30; i++) {
        const up = await reqJson("/reports", {
          cookie: sA,
          body: { name: `doc-${i}.md`, content: Buffer.from(`# 文档 ${i}\n内容标识 ${i}`, "utf8").toString("base64") },
        });
        assert.equal(up.status, 200, `第 ${i} 份资料应上传成功`);
      }
      const up31 = await reqJson("/reports", {
        cookie: sA,
        body: { name: "doc-31.md", content: Buffer.from("# 第31份超限", "utf8").toString("base64") },
      });
      assert.equal(up31.status, 400);
      assert.equal((await up31.json() as { error: string }).error, "report_storage_files_full");
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});

test("权限边界与 AI 配额限制 / BYOK 绕过验证", async () => {
  const t = tmpRoot();
  const prevEnv = { ...process.env };
  process.env.VRA_REGISTER_IP_HOURLY_LIMIT = "20";
  process.env.VRA_VISITOR_AI_DAILY_LIMIT = "2";
  process.env.VRA_ALLOW_PRIVATE_LLM = "1";
  try {
    await withMockLlmServer(async (mockBase, seenModels) => {
      await withServer(t.ctx, async (reqJson) => {
        const reg = await reqJson("/auth/register", { body: { username: "quota_u", password: "Password123!" }, ip: "198.51.100.41" });
        const userId = (await reg.json() as { user: { id: string } }).user.id;
        const userCookie = cookiePair(reg, "vra_session");
        const adminCookie = await loginAdminCookie(reqJson);

        // 1. 普通用户不能碰管理员接口与服务端运维接口
        for (const [p, body] of [
          ["/admin/users", undefined],
          ["/admin/dashboard", undefined],
          ["/admin/settings", { registration_mode: "closed" }],
          ["/admin/users/update", { user_id: userId, status: "disabled" }],
          ["/admin/invites/create", { code: "X1" }],
          ["/notify/webhooks/add", { url: "https://example.com" }],
          ["/notify/jobs/run", {}],
          ["/settings/sec-contact", { contact: "a@b.com" }],
        ] as [string, unknown][]) {
          const r = await reqJson(p, { cookie: userCookie, body, ip: "198.51.100.41" });
          assert.equal(r.status, 403, `普通用户调用 ${p} 必须返回 403`);
        }

        // 2. 访客不能访问私人与重算接口
        for (const [p, body] of [
          ["/chats", undefined],
          ["/runs", undefined],
          ["/ledger", undefined],
          ["/reports", undefined],
          ["/research", { symbol: "600519" }],
          ["/debate", { symbol: "600519" }],
          ["/import", { files: [] }],
        ] as [string, unknown][]) {
          const r = await reqJson(p, { body, ip: "198.51.100.42" });
          assert.equal(r.status, 403, `匿名访客调用 ${p} 必须返回 403`);
        }

        // 3. 把注册用户日配额调为 chat=1, deep=0：先用掉第 1 次，第 2 次拦截 429 user_quota_exceeded；带 BYOK 放行 200
        assert.equal((await reqJson("/admin/users/update", {
          cookie: adminCookie,
          body: { user_id: userId, daily_chat_limit: 1, daily_deep_limit: 0 },
        })).status, 200);

        const c1 = await reqJson("/chat", { cookie: userCookie, body: { message: "第一问", session: "s1", executionMode: "direct" }, ip: "198.51.100.41" });
        assert.notEqual(c1.status, 429, "首日第 1 次平台对话不应触发配额拦截");

        const c2 = await reqJson("/chat", { cookie: userCookie, body: { message: "第二问", session: "s1", executionMode: "direct" }, ip: "198.51.100.41" });
        assert.equal(c2.status, 429, "超日对话配额必须返回 429");
        assert.equal((await c2.json() as { error: string }).error, "user_quota_exceeded");

        const d1 = await reqJson("/research", { cookie: userCookie, body: { symbol: "600519" }, ip: "198.51.100.41" });
        assert.equal(d1.status, 429, "超日深度研究配额必须返回 429");
        assert.equal((await d1.json() as { error: string }).error, "user_quota_exceeded");

        // 带个人 BYOK 调用 /chat 与 /llm-probe 绕过平台配额并成功直达 mock 模型服务
        const byok = { provider: "custom", baseURL: mockBase, apiKey: "sk-user-byok-valid-998877", model: "mock-user-model" };
        const byokProbe = await reqJson("/llm-probe", { cookie: userCookie, body: { llm: byok }, ip: "198.51.100.41" });
        assert.equal(byokProbe.status, 200, "有效 BYOK 调用 /llm-probe 不受平台配额限制且应直达 mock 模型");
        const byokChat = await reqJson("/chat", { cookie: userCookie, body: { message: "用我自己的 Key 问", session: "s-byok", llm: byok }, ip: "198.51.100.41" });
        assert.equal(byokChat.status, 200, "有效 BYOK 调用 /chat 不受平台配额限制");
        assert.ok(seenModels.includes("mock-user-model"));

        // 4. 匿名访客试用限额（VRA_VISITOR_AI_DAILY_LIMIT=2）：第 3 次返回 429 visitor_quota_exceeded
        const vIp = "198.51.100.77";
        assert.notEqual((await reqJson("/chat", { body: { message: "v1", session: "vs", executionMode: "direct" }, ip: vIp })).status, 429);
        assert.notEqual((await reqJson("/chat", { body: { message: "v2", session: "vs", executionMode: "direct" }, ip: vIp })).status, 429);
        const v3 = await reqJson("/chat", { body: { message: "v3", session: "vs", executionMode: "direct" }, ip: vIp });
        assert.equal(v3.status, 429);
        assert.equal((await v3.json() as { error: string }).error, "visitor_quota_exceeded");
      });
    });
  } finally {
    process.env = prevEnv;
    t.cleanup();
  }
});
