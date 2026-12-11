/**
 * 启动预取自选台账：把跨境 API 往返藏进 JS 下载时间。
 *
 * 🔴 起因（2026-10-31 线上追踪）：LCP 元素是挂载后才渲染的「公开数据提示」，
 *    而挂载要等 hydrateWatch() 的 `/api/ledger` 回来。这个请求在 JS 解析完（~1290ms）
 *    才发出，又花掉一整个跨境往返（~180ms 起，国内链路更久），直接推高 LCP。
 *    台账请求本身在 HTML 到达时就可以发：结果先存在 window 上，hydrateWatch 复用同一份响应。
 * 🔴 只是提前发同一个请求，不改变「读不到台账就不挂载」的语义；预取失败照常重新取。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { backend } from "../src/verticals/finance/lib/backend.ts";

const BOOT_URL = "/api/ledger?kinds=watch&meta=0";
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const ledgerBody = (id: string) => ({ kinds: {}, labels: { fields: {}, enums: {} }, records: { watch: [{ id }] }, issues: {} });
type BootWindow = { __vraBootLedger?: { url: string; response: Promise<Response> } };

test("启动预取的台账响应被 hydrateWatch 直接复用，不再发第二个请求", async () => {
  const prevFetch = globalThis.fetch;
  const prevBoot = (globalThis as BootWindow).__vraBootLedger;
  let fetches = 0;
  globalThis.fetch = (async () => { fetches += 1; return json(ledgerBody("network")); }) as typeof fetch;
  (globalThis as BootWindow).__vraBootLedger = { url: BOOT_URL, response: Promise.resolve(json(ledgerBody("preloaded"))) };
  try {
    const led = await backend.ledger({ kinds: ["watch"], metadata: false, fresh: true });
    assert.equal(led.records.watch?.[0]?.id, "preloaded");
    assert.equal(fetches, 0, "预取已经拿到同一份台账，不能再打一次网络");
    assert.equal((globalThis as BootWindow).__vraBootLedger, undefined, "预取只能消费一次");
    // 用完之后必须回到正常取数路径
    await backend.ledger({ kinds: ["watch"], metadata: false, fresh: true });
    assert.equal(fetches, 1, "预取消费完后要正常请求");
  } finally {
    globalThis.fetch = prevFetch;
    (globalThis as BootWindow).__vraBootLedger = prevBoot;
  }
});

test("预取失败时忽略它、正常取数：不能把整页卡在启动预取上", async () => {
  const prevFetch = globalThis.fetch;
  const prevBoot = (globalThis as BootWindow).__vraBootLedger;
  let fetches = 0;
  globalThis.fetch = (async () => { fetches += 1; return json(ledgerBody("fallback")); }) as typeof fetch;
  (globalThis as BootWindow).__vraBootLedger = {
    url: BOOT_URL,
    response: Promise.resolve().then(() => { throw new Error("预取被网络掐断"); }),
  };
  try {
    const led = await backend.ledger({ kinds: ["watch"], metadata: false, fresh: true });
    assert.equal(led.records.watch?.[0]?.id, "fallback");
    assert.equal(fetches, 1, "预取失败后要自己再取一次");
  } finally {
    globalThis.fetch = prevFetch;
    (globalThis as BootWindow).__vraBootLedger = prevBoot;
  }
});

test("启动预取与页面接入的契约（源码棘轮）", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const bootPath = path.join(root, "public/boot-ledger.js");
  assert.ok(fs.existsSync(bootPath), "public/boot-ledger.js 必须存在");
  const boot = fs.readFileSync(bootPath, "utf8");
  assert.ok(boot.includes(BOOT_URL), "预取地址必须与 hydrateWatch 的台账请求完全一致");
  assert.ok(boot.includes("__vraBootLedger"), "预取结果要挂在约定的全局名上");
  assert.ok(boot.includes("/api/auth/me") && boot.includes('role !== "admin"'), "访客不预取台账，避免公开页出现必然的 403");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const bootAt = html.indexOf("/boot-ledger.js");
  const mainAt = html.indexOf("/src/main.tsx");
  assert.ok(bootAt > 0, "index.html 要加载启动预取脚本");
  assert.ok(bootAt < mainAt, "预取脚本必须排在主模块之前，才能把往返藏进 JS 下载");
  const backend = fs.readFileSync(path.join(root, "src/verticals/finance/lib/backend.ts"), "utf8");
  assert.ok(backend.includes("__vraBootLedger"), "backend 要消费启动预取结果");
});
