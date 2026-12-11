import assert from "node:assert/strict";
import test from "node:test";
import { fetchAuth } from "../src/verticals/finance/lib/auth.ts";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

test("登录态：页头、侧栏、提示组件同时问「我是谁」只发一次 /api/auth/me", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    assert.equal(String(url), "/api/auth/me");
    calls += 1;
    await gate;
    return json({ role: "admin", admin_user: "owner" });
  }) as typeof fetch;
  try {
    // useAuth() 的三处挂载都调 fetchAuth()（不带 force）：并发时共用同一轮
    const all = Promise.all([fetchAuth(), fetchAuth(), fetchAuth()]);
    release();
    const got = await all;
    assert.equal(calls, 1, "并发的三处调用共用同一次请求");
    assert.deepEqual(got.map((x) => [x.role, x.admin_user, x.ready]), [
      ["admin", "owner", true],
      ["admin", "owner", true],
      ["admin", "owner", true],
    ]);
    await fetchAuth();
    assert.equal(calls, 1, "已有结果时不再问");
  } finally {
    globalThis.fetch = original;
  }
});

test("登录态：登录后的强制刷新不被在途的旧一轮盖回", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const releases: Array<() => void> = [];
  globalThis.fetch = (async () => {
    const mine = calls++;
    await new Promise<void>((r) => { releases[mine] = r; });
    return json(mine === 0 ? { role: "visitor" } : { role: "admin", admin_user: "owner" });
  }) as typeof fetch;
  try {
    const stale = fetchAuth(true);
    const fresh = fetchAuth(true); // 登录成功后的强制刷新：必须重新问，不能复用旧一轮
    assert.equal(calls, 2);
    releases[1]!();
    assert.equal((await fresh).role, "admin");
    releases[0]!(); // 旧的访客答复晚到：不许把已登录状态盖回去
    assert.equal((await stale).role, "visitor");
    assert.equal((await fetchAuth()).role, "admin", "缓存以更晚一轮为准");
  } finally {
    globalThis.fetch = original;
  }
});
