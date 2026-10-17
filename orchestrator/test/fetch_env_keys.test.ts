import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FETCH_ENV_KEYS, fetchEnv } from "../src/config.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("取数子进程的环境白名单要收得住部署级配置(漏一个就是一处静默不生效)", () => {
  /**
   * 🔴 守的是历史上真踩过的坑:FETCH_ENV_KEYS 漏了 VRA_AMOUNTS_* ⇒ 深市成交额整段为空、界面上看不出异常
   *    (2026-10-15);漏了 VRA_CN_EGRESS_PROXY ⇒ 境内源又变直连黑洞;漏了 VRA_RSS_DEADLINE ⇒
   *    后台预取的放宽静默失效(2026-10-16)。新增同类变量时,**同步补进白名单 + 补到这里**。
   */
  const extra = {
    VRA_CN_EGRESS_PROXY: "socks5h://127.0.0.1:1080",
    VRA_RSS_DEADLINE: "90",
    VRA_AMOUNTS_RELAY_URL: "http://127.0.0.1:8766",
  };
  const env = fetchEnv(extra, { PATH: process.env.PATH } as NodeJS.ProcessEnv);
  for (const [k, v] of Object.entries(extra)) {
    assert.equal(env[k], v, `${k} 不在 FETCH_ENV_KEYS 里:取数子进程会静默看不到它`);
  }
  assert.ok(FETCH_ENV_KEYS.includes("VRA_RSS_DEADLINE"));
});

test("只有后台预取才放宽 RSS 截止:页面同步取数保持默认(不把等待转嫁给用户)", () => {
  const src = fs.readFileSync(path.join(REPO, "orchestrator", "src", "service.ts"), "utf8");
  assert.match(src, /const WARM_RSS_DEADLINE_SECS = "90";/, "预取的放宽值要在一处写明");
  assert.match(src, /if \(req\.warm\) extra\.VRA_RSS_DEADLINE = WARM_RSS_DEADLINE_SECS;/, "只给 warm 下发,别让页面取数也等 90 秒");
});

test("公开请求不许带 warm:经反代的 /fetch 要把它剥掉(预取走进程内调用)", () => {
  const src = fs.readFileSync(path.join(REPO, "orchestrator", "src", "api.ts"), "utf8");
  assert.match(src, /const \{ warm: warmFlag, \.\.\.rest \} = b as/, "先剥出 warm");
  assert.match(src, /req\.headers\["x-real-ip"\] \? rest :/, "反代来的请求只留 rest(不含 warm)");
});
