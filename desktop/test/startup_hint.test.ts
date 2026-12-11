import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { isLocalHost, startupHint } from "../src/core/startupHint.ts";

test("启动失败页的提示:本机才让人跑 scripts/start,远端如实说「请联系部署方」", () => {
  // 2026-10-16 实测踩过:公开站点(mive.top)的重启窗口里,页面上写着"macOS / Linux 请运行 scripts/start",
  // 而访问者根本没有那份脚本 —— 照着做只会白折腾。
  for (const host of ["localhost", "127.0.0.1", "::1", "[::1]"]) {
    assert.equal(isLocalHost(host), true, host);
    assert.match(startupHint(host), /scripts\/start/, host);
    assert.match(startupHint(host), /scripts\\start\.cmd/, "Windows 的那条也要在");
  }
  for (const host of ["mive.top", "www.mive.top", "192.168.1.20", "10.0.0.5", "example.internal", ""]) {
    assert.equal(isLocalHost(host), false, host);
    assert.doesNotMatch(startupHint(host), /scripts[\\/]start/, `${host} 上不该让人去跑本机脚本`);
    assert.match(startupHint(host), /远端服务|联系部署方/, host);
  }
});

test("入口先渲染外壳，不再把首帧卡在自选水合上", () => {
  const main = fs.readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /void hydrateWatchIfAdmin\(\)\.catch/);
  assert.match(main, /createRoot\(root\)\.render/);
  assert.ok(main.indexOf("createRoot(root).render") < main.indexOf("hydrateWatchIfAdmin()"), "先挂载外壳，再后台水合");
  assert.doesNotMatch(main, /hydrateWatch(?:IfAdmin)?\(\)\s*\.then/, "自选水合不能挡在 createRoot 前面");
  assert.doesNotMatch(main, /fatal\("连不上后端/, "水合失败不能再替换整站");
});
