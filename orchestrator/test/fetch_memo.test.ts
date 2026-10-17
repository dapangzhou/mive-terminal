/**
 * 失败记忆(负缓存)的两条口径 —— 2026-10-16 全检一遗留项:
 *   ① **取消不算失败**:订阅者全退(关页面 / 取消研究)时取数器被 abort、进程被杀,
 *      不该把端点记进"数据源暂时不可用";否则一次取消就把端点锁满整个窗口(实测踩过)。
 *   ② **fresh 窗口必须明显短**:注释写着"更短"、两个常量却同为 300_000 是声称与实现不符。
 *
 * 慢失败(stub 睡 5.2 秒)按 slowFailure 的阈值(≥5 秒)算,所以这两条用真实进程 + 真实取消来测;
 * 对照组保留"慢失败照记"的路径,证明这套测法真能测到记忆(不是空跑)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FETCH_FAILURE_MEMO_MAX, ServiceError, failureMemoSize, fetchEndpoint, rememberFailure, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function tmpCtx(): { ctx: ServiceContext; dir: string } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-memo-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath }, dir: dataRoot };
}

/** 动态片段拼路径先验边界:拼出的绝对路径必须**直接**落在给定目录里,否则拒(只收单段文件名) */
function under(dir: string, name: string): string {
  const abs = path.resolve(dir, name);
  if (path.dirname(abs) !== path.resolve(dir)) throw new Error(`非法文件名:${JSON.stringify(name)}`);
  return abs;
}

/** 假解释器:忽略参数(真脚本路径只是 argv[1]),按脚本内容当取数器用 */
function stubInterpreter(dir: string, name: string, seconds: number, envelope: unknown): string {
  const p = under(dir, name);
  fs.writeFileSync(p, `#!/usr/bin/env python3\nimport json, time\ntime.sleep(${seconds})\nprint(json.dumps(${JSON.stringify(envelope)}, ensure_ascii=False))\n`, { mode: 0o755 });
  return p;
}

const OK = { status: "ok", evidence: [{ id: "e1", field: "v", value: 1, source: "stub" }] };

test("取消(用户离开页面)不写失败记忆:下一次立刻重试不该被「数据源暂时不可用」锁住", async () => {
  const t = tmpCtx();
  try {
    const slow = stubInterpreter(t.dir, "slow_ok.py", 6, OK);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5_200);   // 已超过 slowFailure 的 5 秒阈值再取消
    const first = fetchEndpoint({ ...t.ctx, python: slow }, { endpoint: "cls_telegraph", signal: ac.signal });
    await assert.rejects(first, (e: unknown) => e instanceof ServiceError && e.code === "cancelled");
    clearTimeout(timer);
    // 紧接着(还在旧实现会写入的 5 分钟窗口内)换一个秒回的取数器重试:必须能真取
    const quick = stubInterpreter(t.dir, "quick_ok.py", 0, OK);
    const r = await fetchEndpoint({ ...t.ctx, python: quick }, { endpoint: "cls_telegraph" });
    assert.equal(String((r.envelope as { status?: unknown }).status), "ok", "取消后马上重试该真取,而不是 recent_failure");
  } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
});

test("对照组:慢失败(没有取消)照记失败记忆 —— 证明上面的测法真能测到记忆", async () => {
  const t = tmpCtx();
  try {
    const slowFail = stubInterpreter(t.dir, "slow_fail.py", 5.2, { status: "failed", evidence: [] });
    const r = await fetchEndpoint({ ...t.ctx, python: slowFail }, { endpoint: "em_market_trend" });
    assert.equal(String((r.envelope as { status?: unknown }).status), "failed", "信封照常返回(failed)");
    const quick = stubInterpreter(t.dir, "quick_ok2.py", 0, OK);
    await assert.rejects(
      () => fetchEndpoint({ ...t.ctx, python: quick }, { endpoint: "em_market_trend" }),
      (e: unknown) => e instanceof ServiceError && e.code === "recent_failure" && /不再重复等待/.test((e as Error).message),
    );
  } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
});

test("fresh 失败记忆窗口确实更短(源码棘轮:防「注释说更短、常量却相等」再犯)", () => {
  const src = fs.readFileSync(path.join(REPO, "orchestrator", "src", "service.ts"), "utf8");
  const num = (name: string): number => {
    const m = src.match(new RegExp(`${name}\\s*=\\s*([0-9_]+)\\s*;`));
    assert.ok(m, `service.ts 里找不到常量 ${name}`);
    return Number(m![1]!.replaceAll("_", ""));
  };
  const memo = num("FETCH_FAILURE_MEMO_MS");
  const fresh = num("FETCH_FAILURE_MEMO_FRESH_MS");
  assert.equal(memo, 300_000, "普通窗口是 5 分钟(另有一条注释解释为什么必须短)");
  assert.ok(fresh < memo, `fresh 窗口(${fresh}ms)必须短于普通窗口(${memo}ms)`);
  assert.ok(fresh <= 60_000, `fresh 窗口要"只挡紧接着的重复等待"的量级,不该是 ${fresh}ms`);
});

test("🔴 失败记忆有上界:条目再多也不超过 FETCH_FAILURE_MEMO_MAX(长跑进程的缓存无界,2026-10-16 全检一)", () => {
  // 直接压 rememberFailure,不真等 5 秒的慢失败(那条路在"对照组"里已经验过)
  for (let i = 0; i < FETCH_FAILURE_MEMO_MAX + 40; i++) rememberFailure(`bounds|test|${i}`, "测试:压上界");
  assert.ok(failureMemoSize() <= FETCH_FAILURE_MEMO_MAX, `失败记忆 ${failureMemoSize()} 超过上限 ${FETCH_FAILURE_MEMO_MAX}`);
});

test("🔴 失败记忆按数据根隔离:一个根里的失败不许锁住另一个根(同进程多根,键要带根;2026-10-17)", async () => {
  const a = tmpCtx();
  const b = tmpCtx();
  try {
    // A 根:一次慢失败(≥5 秒)写进 A 的失败记忆
    const slowFailA = stubInterpreter(a.dir, "slow_fail.py", 5.2, { status: "failed", evidence: [] });
    await fetchEndpoint({ ...a.ctx, python: slowFailA }, { endpoint: "em_market_trend" });
    // B 根:同端点、同快照键,但属于另一个数据根 —— 必须能真取,不许被 A 的记忆挡下
    const quickB = stubInterpreter(b.dir, "quick_ok.py", 0, OK);
    const r = await fetchEndpoint({ ...b.ctx, python: quickB }, { endpoint: "em_market_trend" });
    assert.equal(String((r.envelope as { status?: unknown }).status), "ok", "另一个数据根不该被 A 的失败记忆锁住");
    // 对照组:A 根上确实记着(同根再取必须被记忆挡下)—— 证明上一条不是因为"压根没记"
    await assert.rejects(
      () => fetchEndpoint({ ...a.ctx, python: quickB }, { endpoint: "em_market_trend" }),
      (e: unknown) => e instanceof ServiceError && e.code === "recent_failure",
    );
  } finally {
    fs.rmSync(a.dir, { recursive: true, force: true });
    fs.rmSync(b.dir, { recursive: true, force: true });
  }
});
