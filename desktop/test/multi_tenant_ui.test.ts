/**
 * 三角色（visitor / user / admin）前端组件与权限边界单测。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { buildPaletteItems } from "../src/verticals/finance/lib/commandPalette.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const USER_OBJ = {
  id: "u_abcdef0123456789",
  username: "alice",
  display_name: "Alice研究员",
  role: "user" as const,
  status: "active" as const,
  daily_chat_limit: 20,
  daily_deep_limit: 1,
  report_quota_mb: 50,
  created_at: "2026-11-24T00:00:00.000Z",
  last_login_at: null,
};

const VISITOR_AUTH = {
  role: "visitor" as const,
  admin_user: "",
  user: null,
  quota: { day: "2026-11-24", chat_used: 1, chat_limit: 5, deep_used: 0, deep_limit: 0, report_quota_mb: 0 },
  registration_mode: "open" as const,
  ready: true,
};

const USER_AUTH = {
  role: "user" as const,
  admin_user: "",
  user: USER_OBJ,
  quota: { day: "2026-11-24", chat_used: 4, chat_limit: 20, deep_used: 1, deep_limit: 1, report_quota_mb: 50 },
  registration_mode: "open" as const,
  ready: true,
};

const ADMIN_AUTH = {
  role: "admin" as const,
  admin_user: "zzw",
  user: null,
  quota: null,
  registration_mode: "open" as const,
  ready: true,
};

test("Login 页面渲染：访客双 Tab、邀请码模式、关闭注册、普通用户账号中心与管理员状态", async () => {
  const originalFetch = globalThis.fetch;
  try {
    await withRenderer(async (r) => {
      const { Login } = await r.load("/src/verticals/finance/pages/Login.tsx");
      const { fetchAuth } = await r.load("/src/verticals/finance/lib/auth.ts");
      const { MemoryRouter } = await r.load("react-router-dom");

      // 1. 访客默认登录态 + 注册 tab（open）
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, ...VISITOR_AUTH, registration_mode: "open" }));
      await fetchAuth(true);
      const loginHtml = r.html(MemoryRouter, { children: createElement(Login) });
      const loginText = textOf(loginHtml);
      assert.match(loginText, /账号登录/);
      assert.match(loginText, /注册新账号/);
      assert.match(loginText, /匿名访客权益/);
      assert.match(loginText, /5 次/);

      const openRegText = textOf(r.html(MemoryRouter, { children: createElement(Login, { defaultTab: "register" }) }));
      assert.match(openRegText, /用户名（3–24 位字母\/数字\/_\/-）/);
      assert.doesNotMatch(openRegText, /当前为邀请码注册模式/);

      // 2. invite 模式
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, ...VISITOR_AUTH, registration_mode: "invite" }));
      await fetchAuth(true);
      const inviteRegText = textOf(r.html(MemoryRouter, { children: createElement(Login, { defaultTab: "register" }) }));
      assert.match(inviteRegText, /当前为邀请码注册模式/);
      assert.match(inviteRegText, /邀请码/);

      // 3. closed 模式
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, ...VISITOR_AUTH, registration_mode: "closed" }));
      await fetchAuth(true);
      const closedRegText = textOf(r.html(MemoryRouter, { children: createElement(Login, { defaultTab: "register" }) }));
      assert.match(closedRegText, /暂未开放新用户注册/);

      // 4. user 账号中心
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, ...USER_AUTH }));
      await fetchAuth(true);
      const userCenterText = textOf(r.html(MemoryRouter, { children: createElement(Login) }));
      assert.match(userCenterText, /Alice研究员/);
      assert.match(userCenterText, /4 \/ 20 次/);
      assert.match(userCenterText, /1 \/ 1 次/);
      assert.match(userCenterText, /修改显示昵称|显示昵称/);
      assert.match(userCenterText, /修改登录密码/);
      assert.match(userCenterText, /退出登录/);

      // 5. admin 状态
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, ...ADMIN_AUTH }));
      await fetchAuth(true);
      const adminText = textOf(r.html(MemoryRouter, { children: createElement(Login) }));
      assert.match(adminText, /管理员（\s*zzw\s*）/);
      assert.match(adminText, /进入后台面板与用户管理/);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AdminPageView 与 SettingsGate：普通用户不可进后台，且个人设置不泄露服务端部署卡片", async () => {
  await withRenderer(async (r) => {
    const { AdminPageView } = await r.load("/src/verticals/finance/pages/Admin.tsx");
    const { SettingsGate } = await r.load("/src/verticals/finance/pages/Settings.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");

    const adminDeniedForUser = textOf(r.html(MemoryRouter, {
      children: createElement(AdminPageView, { auth: USER_AUTH, data: null }),
    }));
    assert.match(adminDeniedForUser, /后台数据只对管理员开放/);
    assert.doesNotMatch(adminDeniedForUser, /用户与注册管理|生成邀请码/);

    const adminAllowed = textOf(r.html(MemoryRouter, {
      children: createElement(AdminPageView, { auth: ADMIN_AUTH, data: null }),
    }));
    assert.match(adminAllowed, /用户与注册管理/);
    assert.match(adminAllowed, /开放注册/);
    assert.match(adminAllowed, /邀请码注册/);
    assert.match(adminAllowed, /关闭注册/);

    const userSettingsText = textOf(r.html(MemoryRouter, {
      children: createElement(SettingsGate, { auth: USER_AUTH }),
    }));
    assert.match(userSettingsText, /当前账号今日额度/);
    assert.match(userSettingsText, /4 \/ 20/);
    assert.doesNotMatch(userSettingsText, /WorkBuddy|数据与路径|SEC/);
  });
});

test("buildPaletteItems 严格按 visitor / user / admin 过滤工作台条目", () => {
  const sectors = [{ key: "ai-compute", name: "AI 算力", count: 12, description: "算力" }];
  const vItems = buildPaletteItems({ isAdmin: false, isSignedIn: false, sectors });
  const uItems = buildPaletteItems({ isAdmin: false, isSignedIn: true, sectors });
  const aItems = buildPaletteItems({ isAdmin: true, isSignedIn: true, sectors });

  assert.ok(!vItems.some((i) => i.to === "/my-stocks"), "访客不应有自选路由");
  assert.ok(!vItems.some((i) => i.to === "/admin"), "访客不应有后台路由");
  assert.ok(uItems.some((i) => i.to === "/my-stocks"), "注册用户应有个人自选路由");
  assert.ok(uItems.some((i) => i.to === "/settings"), "注册用户应有接入 AI 路由");
  assert.ok(!uItems.some((i) => i.to === "/admin"), "普通用户不应有管理员后台路由");
  assert.ok(aItems.some((i) => i.to === "/admin"), "管理员应有后台路由");
});
