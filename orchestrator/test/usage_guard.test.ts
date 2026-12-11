// AI 用量记账与每日护栏:路由识别 / IP 提取 / 限额口径 / 重启后不清零 / 汇总。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createApiServer } from "../src/api.ts";
import type { ServiceContext } from "../src/service.ts";
import { aiGuard, aiLimits, aiUsageSummary, assertDay, clientIp, dayKey, isAiRoute, recordAiCall } from "../src/usage_guard.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-usage-guard-"));

test("AI 路由识别:会调模型的写路由算,确定性取数/工具不算", () => {
  for (const p of ["/chat", "/tasks", "/tasks/resume", "/research", "/debate", "/debate/x/advance",
    "/translate-headlines", "/guided-tool/why-move", "/llm-probe", "/import"]) {
    assert.ok(isAiRoute(p), `${p} 应当算 AI 路由`);
  }
  for (const p of ["/page/review", "/fetch", "/product", "/runs", "/ledger", "/endpoints", "/reports",
    "/tool/kline", "/tool/calc", "/tool/backtest"]) {
    assert.ok(!isAiRoute(p), `${p} 不该算 AI 路由`);
  }
});

test("客户端 IP:只认 X-Real-IP,不合法一律记 -", () => {
  assert.equal(clientIp({ headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
  assert.equal(clientIp({ headers: { "x-real-ip": ["2001:db8::1"] } }), "2001:db8::1");
  assert.equal(clientIp({ headers: { "x-real-ip": "1.2.3.4, 5.6.7.8" } }), "-");   // 不认列表(可伪造)
  assert.equal(clientIp({ headers: { "x-real-ip": "not an ip" } }), "-");
  assert.equal(clientIp({ headers: {} }), "-");
});

test("限额:每 IP 与全局各自生效,0 = 不限;重启后从当天记录重建", () => {
  const root = tmp();
  const env = { VRA_AI_DAILY_LIMIT_PER_IP: "2", VRA_AI_DAILY_LIMIT_TOTAL: "3" } as NodeJS.ProcessEnv;
  try {
    assert.deepEqual(aiLimits(env), { perIp: 2, total: 3 });
    assert.deepEqual(aiLimits({} as NodeJS.ProcessEnv), { perIp: 300, total: 5000 });
    assert.deepEqual(aiLimits({ VRA_AI_DAILY_LIMIT_PER_IP: "0", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv), { perIp: 0, total: 0 });

    // A 用两次 → 第三次起被每 IP 限额拒绝;B 一次 → 全局 3 次用满 → 之后谁都被拒
    assert.equal(aiGuard(root, "a", env).ok, true);
    recordAiCall(root, "a", "/chat", 200, 10);
    assert.equal(aiGuard(root, "a", env).ok, true);
    recordAiCall(root, "a", "/chat", 200, 10);
    const third = aiGuard(root, "a", env);
    assert.equal(third.ok, false);
    assert.equal(third.code, 429);
    assert.equal(third.error, "ai_daily_limit_ip");
    recordAiCall(root, "b", "/research", 200, 10);
    const total = aiGuard(root, "c", env);
    assert.equal(total.ok, false);
    assert.equal(total.error, "ai_daily_limit_total");

    // 限额为 0 = 不限
    assert.equal(aiGuard(root, "a", { VRA_AI_DAILY_LIMIT_PER_IP: "0", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv).ok, true);

    // 汇总按 IP 与路由各出一份
    const sum = aiUsageSummary(root);
    assert.equal(sum.total, 3);
    assert.deepEqual(sum.ips.map((x) => [x.ip, x.calls]), [["a", 2], ["b", 1]]);
    assert.deepEqual(sum.byRoute.map((x) => [x.route, x.calls]), [["/chat", 2], ["/research", 1]]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("额度不清零:换一个进程(清掉内存缓存)后仍按当天记录继续算", () => {
  const root = tmp();
  const env = { VRA_AI_DAILY_LIMIT_PER_IP: "1", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv;
  try {
    recordAiCall(root, "a", "/chat", 200, 5);
    // 直接用一个新数据根模拟"另一个进程"读不到这份记录;这里用同一根但换个日期缓存键做不到 ——
    // 改为直接检查落盘内容能重建:把文件读出来手工核对,再断言 guard 拒绝
    const file = path.join(root, "usage", `ai-usage-${dayKey()}.log`);
    const lines = fs.readFileSync(file, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /"ip":"a"/);
    assert.equal(aiGuard(root, "a", env).ok, false, "同一 IP 第二次应被限额拒绝(计数来自落盘/内存)");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("日期参数逐字校验:它要进文件名", () => {
  assert.equal(assertDay("2026-10-15"), "2026-10-15");
  for (const bad of ["2026-10-15/../x", "..", "20261015", "2026-13-01x", ""]) {
    assert.throws(() => assertDay(bad), /YYYY-MM-DD/);
  }
});

test("日期键按东八区:UTC 16:00 之后就算北京的第二天", () => {
  assert.equal(dayKey(new Date("2026-10-15T15:59:00Z")), "2026-10-15");
  assert.equal(dayKey(new Date("2026-10-15T16:00:00Z")), "2026-10-16");
});

test("🔴 被护栏拒绝的请求不计配额(2026-10-16 全检一遗留项):留痕带 rejected、重建也跳过", () => {
  const root = tmp();
  const env = { VRA_AI_DAILY_LIMIT_PER_IP: "2", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv;
  try {
    recordAiCall(root, "a", "/chat", 200, 10);
    recordAiCall(root, "a", "/chat", 429, 1, { counted: false });   // 被拒的那次:只留痕
    recordAiCall(root, "a", "/chat", 429, 1, { counted: false });
    // 拒绝不顶计数:只有 1 次真调用 < 2 ⇒ 仍然放行
    assert.equal(aiGuard(root, "a", env).ok, true, "被拒的次数不该把额度顶掉");
    // 留痕:三行都在,被拒的两行带 rejected:true
    const day = dayKey();
    const lines = fs.readFileSync(path.join(root, "usage", `ai-usage-${day}.log`), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l) as { rejected?: boolean; status: number });
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.map((l) => l.rejected === true), [false, true, true]);
    // 重建口径一致:把日志搬到另一个数据根(模拟重启后从日志重建),拒绝行同样不计数
    const root2 = tmp();
    fs.mkdirSync(path.join(root2, "usage"), { recursive: true });
    fs.copyFileSync(path.join(root, "usage", `ai-usage-${day}.log`), path.join(root2, "usage", `ai-usage-${day}.log`));
    assert.equal(aiGuard(root2, "a", env).ok, true, "重建后拒绝行也不该计数(1 次真调用 < 2)");
    recordAiCall(root2, "a", "/chat", 200, 5);
    assert.equal(aiGuard(root2, "a", env).ok, false, "第二次真调用后应达到上限");
    fs.rmSync(root2, { recursive: true, force: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("🔴 确定性工具的历史记账不占 AI 额度(2026-10-27 线上回归)", () => {
  const root = tmp();
  const env = { VRA_AI_DAILY_LIMIT_PER_IP: "2", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv;
  try {
    const day = dayKey();
    fs.mkdirSync(path.join(root, "usage"), { recursive: true });
    const at = new Date().toISOString();
    const rows = [
      { at, ip: "a", route: "/tool/kline", status: 200, ms: 1 },
      { at, ip: "a", route: "/tool/kline", status: 200, ms: 1 },
      { at, ip: "a", route: "/tool/kline", status: 200, ms: 1 },
      { at, ip: "a", route: "/chat", status: 200, ms: 1 },
    ];
    fs.writeFileSync(path.join(root, "usage", `ai-usage-${day}.log`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    assert.equal(aiGuard(root, "a", env).ok, true, "3 条旧工具行不占额度;只剩 1 条 chat < 2");
    recordAiCall(root, "a", "/chat", 200, 1);
    assert.equal(aiGuard(root, "a", env).ok, false, "第二条真实 AI 调用才到上限");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("接口层:超限后的重复请求都是 429,且只留痕不计数", async () => {
  const root = tmp();
  const cur = { ...process.env };
  const ctx = { repoRoot: REPO, dataRoot: root, python: "python3", node: process.execPath } as ServiceContext;
  const server = createApiServer(ctx, { token: "u".repeat(32) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const call = () => fetch(`${base}/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${"u".repeat(32)}`, "X-Real-IP": "1.2.3.4" },
    body: JSON.stringify({ files: [] }),
  });
  try {
    process.env.VRA_AI_DAILY_LIMIT_PER_IP = "1";
    process.env.VRA_AI_DAILY_LIMIT_TOTAL = "0";
    const first = await call();     // 放行(路由内失败不算,记账照记)
    assert.notEqual(first.status, 429);
    const second = await call();    // 第二次:被每 IP 限额拒绝
    assert.equal(second.status, 429);
    await new Promise((r) => setTimeout(r, 120));   // 等 res close 的记账落地
    const day = dayKey();
    const lines = fs.readFileSync(path.join(root, "usage", `ai-usage-${day}.log`), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l) as { rejected?: boolean });
    assert.equal(lines.length, 2);
    assert.equal(lines[0]!.rejected === true, false);
    assert.equal(lines[1]!.rejected, true, "429 那次必须带 rejected 标记");
    // 计数只有 1 次:把限额抬到 2 就该放行(若拒绝也计数,现在早超了)
    assert.equal(aiGuard(root, "1.2.3.4", { VRA_AI_DAILY_LIMIT_PER_IP: "2", VRA_AI_DAILY_LIMIT_TOTAL: "0" } as NodeJS.ProcessEnv).ok, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const k of Object.keys(process.env)) if (!(k in cur)) delete process.env[k];
    Object.assign(process.env, cur);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
