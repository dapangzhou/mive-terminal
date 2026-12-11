/**
 * 运维面边界 + 公开请求不回吐路径(2026-10-16 全站全检后加,配 api.ts 的 opDeny / publicSafe)。
 *
 * 🔴 为什么要有这组:页面进程给**所有** /api/* 注入同一枚 Bearer —— 等于"谁打开站点谁就是 API 客户端"。
 *    删除运行 / 删报告 / 改通知 webhook / 写凭据配置这些**不可逆或能改服务器行为**的操作,
 *    公开部署上不该放给匿名流量;而且错误文案里会带部署绝对路径(spawn ENOENT 那种)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import { createApiServer } from "../src/api.ts";
import { stripPaths } from "../src/progress.ts";
import { redact } from "../src/service_redact.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKEN = "o".repeat(32);

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-opgate-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

type Call = (p: string, body?: unknown, extra?: Record<string, string>) => Promise<Response>;

async function withApi(ctx: ServiceContext, fn: (call: Call) => Promise<void>): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const call: Call = (p, body, extra) => fetch(`${base}${p}`, body === undefined
    ? { headers: { Authorization: `Bearer ${TOKEN}`, ...(extra ?? {}) } }
    : { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, ...(extra ?? {}) }, body: JSON.stringify(body) });
  try { await fn(call); } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

/** 公开请求(nginx 会写 X-Real-IP)/ 本机直连(没有这个头) */
const PUBLIC = { "X-Real-IP": "203.0.113.9" };

test("破坏性与运维路由:公开请求一律 403 operator_only,本机直连照常走到服务层", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    delete process.env.VRA_OPERATOR_OPEN;
    delete process.env.VRA_OPERATOR_DELETES;
    await withApi(t.ctx, async (call) => {
      // 配置 / 通知 / 更新这类**能改服务器行为**的路由:公开请求一律 403
      const routes: [string, unknown][] = [
        ["/notify/jobs/run", {}],
        ["/audit/register", {}],
        ["/local-agents/codebuddy/path", { path: null }],
        ["/settings/sec-contact", { contact: null }],
      ];
      for (const [p, body] of routes) {
        const pub = await call(p, body, PUBLIC);
        assert.equal(pub.status, 403, `${p} 应该对公开请求 403`);
        const j = await pub.json() as { error: string; message: string };
        assert.equal(j.error, "operator_only", p);
        assert.match(j.message, /部署者/, p);
      }
      // 个人台账 / 提醒 / 研报 / 依赖台账的视图：公开访客不能读，本机直连照常
      for (const p of ["/ledger", "/ledger/watch", "/notify", "/reports", "/reports/x/preview", "/reports/x/download",
        "/view/calendar", "/view/verdicts", "/view/holdings", "/view/holdings_perf", "/view/abnormal", "/view/tripwires",
        "/view/candidates", "/view/candidates?universe=watch", "/view/candidates?universe=position", "/settings/sec-contact", "/audit"]) {
        const pub = await call(p, undefined, PUBLIC);
        assert.equal(pub.status, 403, `${p} 应该对公开请求 403`);
        const j = await pub.json() as { error: string };
        assert.equal(j.error, "operator_only", p);
      }
      for (const [p, body] of [["/ledger/watch", { symbol: "300124" }], ["/reports", { name: "x.md", content: "" }]] as [string, unknown][]) {
        const pub = await call(p, body, PUBLIC);
        assert.equal(pub.status, 403, `${p} 写操作应该对公开请求 403`);
      }
      assert.equal((await call("/ledger")).status, 200, "本机直连仍可读台账");
      // 🔴 「现在检查」也是公开的(2026-10-16 用户报告"版本更新无法进行"):它只是查一次 GitHub +
      //    记状态,没有破坏性;加了门会让卡片把"部署者操作"读成"更新失败"
      const upd = await call("/update", { action: "check" }, PUBLIC);
      assert.notEqual(upd.status, 403, "POST /update 不设运维门");
      // 🔴 删除类路由**默认放开**(2026-10-16 负责人要求:他们自己在公开站上也要能清理):
      //    公开请求不该再被 403 挡住(具体业务结果由服务层决定,如"没这条记录")
      for (const [p, body] of [["/reports/nope/delete", {}], ["/ledger/watch/delete", { id: "x" }]] as [string, unknown][]) {
        const pub = await call(p, body, PUBLIC);
        assert.notEqual(pub.status, 403, `${p} 默认不该被运维门挡住(要收回用 VRA_OPERATOR_DELETES=1)`);
      }
      const port = new URL((await call("/health", undefined, PUBLIC)).url).port;
      const del = await fetch(`http://127.0.0.1:${port}/runs/x`, { method: "DELETE", headers: { Authorization: `Bearer ${TOKEN}`, ...PUBLIC } });
      assert.notEqual(del.status, 403, "DELETE /runs 默认放开");
      // 删不存在的运行:服务层如实说"没这条"(不是 403)
      assert.ok([200, 400, 404].includes(del.status), `意外的状态:${del.status}`);
      // 「接入 AI」页要用的只读探针**不在**运维门里(没有本机 CLI 时它只是快速返回"没装")
      const agents = await call("/local-agents", undefined, PUBLIC);
      assert.notEqual(agents.status, 403, "local-agents 是只读探针,公开流量照常");
      // 本机直连(不带 X-Real-IP):过门 → 走到服务层;不存在的记录给业务错,而不是 403
      const local = await call("/ledger/watch/delete", { id: "no-such-id" });
      assert.notEqual(local.status, 403, "本机直连不该被运维门挡住");
      const localAgents = await call("/local-agents");
      assert.notEqual(localAgents.status, 403, "本机直连可以问本机 Agent");
    });
    // 收回成"只给部署者":VRA_OPERATOR_DELETES=1
    process.env.VRA_OPERATOR_DELETES = "1";
    await withApi(t.ctx, async (call) => {
      const pub = await call("/ledger/watch/delete", { id: "x" }, PUBLIC);
      assert.equal(pub.status, 403, "设了 VRA_OPERATOR_DELETES=1 之后,公开删除要 403");
      const owner = await call("/ledger/watch/delete", { id: "x" }, { ...PUBLIC, Cookie: `vra_token=${TOKEN}` });
      assert.notEqual(owner.status, 403, "部署者身份下仍可用");
    });
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("部署者身份(cookie)/ 显式放开(VRA_OPERATOR_OPEN=1):公开请求也可用", async () => {
  const t = tmpCtx();
  const cur = { ...process.env };
  try {
    await withApi(t.ctx, async (call) => {
      // 带对 token 的 cookie = 部署者(只有知道 api.token 的人拿得到)
      const asOwner = await call("/ledger/watch/delete", { id: "no-such-id" }, { ...PUBLIC, Cookie: `vra_token=${TOKEN}` });
      assert.notEqual(asOwner.status, 403, "部署者 cookie 应当过门");
      // 错的 cookie 不算
      const wrong = await call("/ledger/watch/delete", { id: "no-such-id" }, { ...PUBLIC, Cookie: "vra_token=wrong" });
      assert.equal(wrong.status, 403);
    });
    process.env.VRA_OPERATOR_OPEN = "1";
    await withApi(t.ctx, async (call) => {
      const open = await call("/ledger/watch/delete", { id: "no-such-id" }, PUBLIC);
      assert.notEqual(open.status, 403, "显式放开后公开请求也能用(自担后果)");
    });
  } finally { t.cleanup(); Object.assign(process.env, cur); }
});

test("/product:公开请求不下发部署绝对路径,本机直连给全量", async () => {
  const t = tmpCtx();
  try {
    await withApi(t.ctx, async (call) => {
      const pub = await (await call("/product", undefined, PUBLIC)).json() as { paths: { data_root: string; python: string } };
      assert.equal(pub.paths.data_root, "(部署者本机可见)", "公开请求不该看到数据根");
      assert.doesNotMatch(pub.paths.python, /\//, "公开请求只留解释器文件名");
      const local = await (await call("/product")).json() as { paths: { data_root: string; python: string } };
      assert.equal(local.paths.data_root, t.ctx.dataRoot, "本机直连照旧给真实路径");
    });
  } finally { t.cleanup(); }
});

test("错误文案里的绝对路径:公开请求脱敏成 <路径>,本机直连保留原文(排障用)", () => {
  const raw = "取数进程失败:spawn /opt/vibe-research/.venv/bin/python ENOENT";
  const masked = stripPaths(redact(raw, 200));
  assert.match(masked, /<路径>/, masked);
  assert.doesNotMatch(masked, /vibe-research/, masked);
  // api.ts 的四个回包分支都要过 publicSafe(源码棘轮:别哪天又有人绕过去)
  const src = fs.readFileSync(path.join(REPO, "orchestrator", "src", "api.ts"), "utf8");
  assert.match(src, /const publicSafe = \(req: http\.IncomingMessage, message: string\): string =>/);
  assert.match(src, /req\.headers\["x-real-ip"\] \? stripPaths\(message\) : message/);
  assert.equal((src.match(/publicSafe\(req, redact\(e\.message, 200\)\)/g) ?? []).length, 4, "413 / resume_not_found / fetch_quota 429 / 其余 400 四处都要过");
});


test("/auth/me 与 /product(sources) 对公开请求脱敏,HTTPS 代理下 Set-Cookie 带 Secure", async () => {
  const t = tmpCtx();
  try {
    await withApi(t.ctx, async (call) => {
      const meVisitor = await (await call("/auth/me", undefined, PUBLIC)).json() as Record<string, unknown>;
      assert.equal(meVisitor.role, "visitor");
      assert.equal("admin_user" in meVisitor, false, "访客态不能泄露管理员账号名");

      const meAdmin = await (await call("/auth/me", undefined, { ...PUBLIC, Cookie: `vra_token=${TOKEN}` })).json() as Record<string, unknown>;
      assert.equal(meAdmin.role, "admin");
      assert.ok(typeof meAdmin.admin_user === "string" && meAdmin.admin_user.length > 0);

      const pub = await (await call("/product", undefined, PUBLIC)).json() as { sources: string[] };
      for (const item of pub.sources) {
        assert.doesNotMatch(item, /^\//, `公开请求 sources 不应含绝对路径: ${item}`);
      }

      const httpsLogin = await call("/auth/login", { username: "wrong", password: "wrong" }, { ...PUBLIC, "X-Forwarded-Proto": "https" });
      assert.equal(httpsLogin.status, 401);
      const httpsLogout = await call("/auth/logout", {}, { ...PUBLIC, "X-Forwarded-Proto": "https" });
      const setCookie = httpsLogout.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /; Secure\b/i, "HTTPS 下注销/登录 Cookie 应携带 Secure");
    });
  } finally { t.cleanup(); }
});
