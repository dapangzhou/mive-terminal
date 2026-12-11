/**
 * 后台运营管理中心 AdminOperationsHub、全站公告横幅及邀请码直达单测。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import {
  auditLogsCsv,
  filterAdminUsers,
  fmtBytes,
  inviteStatusOf,
  sortAdminUsers,
  usersCsv,
} from "../src/verticals/finance/lib/admin.ts";
import type { AdminInviteCode, AdminManagedUser } from "../src/verticals/finance/lib/backend.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const SAMPLE_USERS: AdminManagedUser[] = [
  {
    id: "u_1111111111111111",
    username: "alice",
    display_name: "爱丽丝",
    role: "user",
    status: "active",
    daily_chat_limit: 20,
    daily_deep_limit: 1,
    report_quota_mb: 50,
    created_at: "2026-11-24T01:00:00.000Z",
    last_login_at: "2026-11-24T10:00:00.000Z",
    today_chat_used: 12,
    today_deep_used: 1,
    thread_count: 4,
    active_sessions: 2,
    workspace_bytes: 4096,
    doc_count: 1,
    record_count: 5,
  },
  {
    id: "u_2222222222222222",
    username: "bob",
    display_name: "鲍勃",
    role: "user",
    status: "disabled",
    daily_chat_limit: 10,
    daily_deep_limit: 0,
    report_quota_mb: 50,
    created_at: "2026-11-24T05:00:00.000Z",
    last_login_at: "2026-11-24T06:00:00.000Z",
    today_chat_used: 2,
    today_deep_used: 0,
    thread_count: 1,
    active_sessions: 0,
    workspace_bytes: 1048576,
    doc_count: 3,
    record_count: 2,
  },
];

test("运营管理纯函数：字节格式化、邀请码状态、用户过滤排序与 BOM CSV 导出", () => {
  assert.equal(fmtBytes(null), "—");
  assert.equal(fmtBytes(512), "512 B");
  assert.equal(fmtBytes(2048), "2.0 KB");
  assert.equal(fmtBytes(2 * 1024 * 1024), "2.0 MB");

  const baseInv: AdminInviteCode = {
    code: "VIP1", max_uses: 5, used_count: 1, note: "", expires_at: null, disabled: false, created_by: "zzw", created_at: "2026-11-24T00:00:00.000Z",
  };
  assert.equal(inviteStatusOf(baseInv), "active");
  assert.equal(inviteStatusOf({ ...baseInv, disabled: true }), "disabled");
  assert.equal(inviteStatusOf({ ...baseInv, used_count: 5 }), "exhausted");
  assert.equal(inviteStatusOf({ ...baseInv, expires_at: "2026-11-01T00:00:00.000Z" }, Date.parse("2026-11-10T00:00:00.000Z")), "expired");

  assert.equal(filterAdminUsers(SAMPLE_USERS, "爱丽丝", "all").length, 1);
  assert.equal(filterAdminUsers(SAMPLE_USERS, "", "disabled").map((u) => u.username).join(","), "bob");
  assert.equal(sortAdminUsers(SAMPLE_USERS, "chat_used")[0]?.username, "alice");
  assert.equal(sortAdminUsers(SAMPLE_USERS, "storage")[0]?.username, "bob");
  assert.equal(sortAdminUsers(SAMPLE_USERS, "newest")[0]?.username, "bob");

  const uCsv = usersCsv(SAMPLE_USERS);
  assert.ok(uCsv.startsWith("\uFEFF"), "用户导出 CSV 须带 BOM 头");
  assert.match(uCsv, /用户ID,用户名,昵称,状态/);
  assert.match(uCsv, /alice,爱丽丝,正常/);

  const aCsv = auditLogsCsv([{ id: 1, at: "2026-11-24T00:00:00Z", actor: "zzw", action: "update_settings", target: "site", detail: { mode: "invite" }, ip: "1.2.3.4" }]);
  assert.ok(aCsv.startsWith("\uFEFF"), "审计导出 CSV 须带 BOM 头");
  assert.match(aCsv, /update_settings/);
});

test("AdminOperationsHub 五大子页签与 SiteAnnouncementBanner / Login ?invite= 渲染正常", async () => {
  await withRenderer(async (r) => {
    const { AdminOperationsHub } = await r.load("/src/verticals/finance/components/AdminOperationsHub.tsx");
    const { SiteAnnouncementBannerView } = await r.load("/src/verticals/finance/components/layout/SiteAnnouncementBanner.tsx");
    const { Login } = await r.load("/src/verticals/finance/pages/Login.tsx");
    const { MemoryRouter, Route, Routes } = await r.load("react-router-dom");

    // 1. 运营中枢 5 个 Tab
    for (const [tab, expected] of [
      ["users", /全部状态/],
      ["policy", /新用户默认配额与访客试用策略/],
      ["announcement", /全站顶部公告管理/],
      ["storage", /一键安全维护工具箱/],
      ["audit", /导出审计 CSV/],
    ] as const) {
      const html = r.html(MemoryRouter, { children: createElement(AdminOperationsHub, { defaultTab: tab }) });
      const text = textOf(html);
      assert.match(text, /用户与注册管理/);
      assert.match(text, expected);
      if (tab === "users") assert.match(html, /搜索用户名、昵称或 userId/);
    }

    // 2. 全站公告横幅（启用与禁用）
    const hidden = r.html(SiteAnnouncementBannerView, { announcement: null });
    assert.equal(hidden, "");
    const annHtml = r.html(SiteAnnouncementBannerView, {
      announcement: { enabled: true, level: "warn", title: "维护提醒", message: "服务将短时刷新", updated_at: "2026-11-24T00:00:00Z" },
      onDismiss: () => {},
    });
    assert.match(textOf(annHtml), /维护提醒/);
    assert.match(textOf(annHtml), /服务将短时刷新/);
    assert.match(annHtml, /aria-label="关闭公告"/);

    // 3. /login?invite=VIP2026 自动进入注册 Tab 并预填邀请码
    const inviteHtml = r.html(MemoryRouter, {
      initialEntries: ["/login?invite=vip2026"],
      children: createElement(Routes, {
        children: createElement(Route, { path: "/login", element: createElement(Login) }),
      }),
    });
    assert.match(inviteHtml, /value="VIP2026"/);
    assert.match(textOf(inviteHtml), /邀请码（链接已预填，选填）/);
  });
});
