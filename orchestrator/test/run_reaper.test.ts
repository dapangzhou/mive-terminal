/**
 * 运行收尸(reconcileInterruptedRuns):worker 已经不在了,就别让它永远"进行中"。
 *
 * 🔴 事故(2026-10-16 用户报告"个股深挖跑不完 / 删不掉"):
 *    API 重启会把 detached 的研究 worker 一起杀掉(systemd KillMode=mixed 会对 cgroup 内剩余进程 SIGKILL),
 *    worker 死了没人收尾 ⇒ 清单里没有 finished_at ⇒ 界面永远"进行中"、前端"非终态不给删"、
 *    后端 deleteRun 也以 run_in_progress 拒 ⇒ 用户连清理都做不到。
 *    配套:单元已改 KillMode=process(重启不再连坐);这一层是兜底(OOM / 崩溃 / 手动 kill)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import { deleteRun, listRuns, reconcileInterruptedRuns, type ServiceContext } from "../src/service.ts";
import { readResearchControl, reserveResearch } from "../src/research_control.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUN_ID = "20261016120419.-002466-ee3880df";
const OLD = new Date("2026-10-16T20:28:42+08:00");   // 事件流停在那一刻(worker 被杀)

function tmpCtx(): { ctx: ServiceContext; cleanup: () => void } {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-reaper-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: "node" }, cleanup: () => fs.rmSync(dataRoot, { recursive: true, force: true }) };
}

/** 数据根内的路径(边界校验:本测试所有读写的唯一入口;越界直接抛) */
function under(root: string, ...segs: string[]): string {
  const base = path.resolve(root);
  const target = path.resolve(base, ...segs);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error(`越界路径(只允许数据根内):${segs.join("/")}`);
  return target;
}
const readJsonOf = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;

/** 造一条"worker 已经不在"的运行:control=running、清单无 finished_at、事件停在 OLD */
function mkStuckRun(ctx: ServiceContext, opts: { decision?: "cancel" | "finalize"; idleMs?: number } = {}): void {
  if (!fs.existsSync(under(ctx.dataRoot, "research-control", RUN_ID, "owner.json"))) reserveResearch(ctx.dataRoot, RUN_ID);
  const control = readResearchControl(ctx.dataRoot, RUN_ID)!;
  const controlFile = under(ctx.dataRoot, "research-control", RUN_ID, "owner.json");
  fs.writeFileSync(controlFile, JSON.stringify({ ...control, state: "running", finished_at: null }));
  if (opts.decision) fs.writeFileSync(under(ctx.dataRoot, "research-control", RUN_ID, "decision"), opts.decision);
  const runDir = under(ctx.dataRoot, "runs", RUN_ID);
  fs.mkdirSync(under(runDir, "stages"), { recursive: true });
  const manifestFile = under(runDir, "manifest.json");
  const eventsFile = under(runDir, "events.jsonl");
  fs.writeFileSync(manifestFile, JSON.stringify({
    run_id: RUN_ID, symbol: "002466", name: "天齐锂业", status: "running", started_at: "2026-10-16T20:04:20+08:00",
    finished_at: null, stages: [{ stage: "profile", status: "ok", attempts: 1 }], exit_code: null,
  }));
  fs.writeFileSync(eventsFile, JSON.stringify({ ts: OLD.toISOString(), run_id: RUN_ID, seq: 288, stage: "risk", type: "direct.tool_ok" }) + "\n");
  const t = (Date.now() - (opts.idleMs ?? 30 * 60_000)) / 1000;
  for (const p of [runDir, eventsFile, manifestFile, controlFile]) fs.utimesSync(p, t, t);
}

test("静默超过阈值 + 没人跑 ⇒ 收成 failed(控制记录 / 清单 / 事件流三处都留痕)", () => {
  const t = tmpCtx();
  try {
    mkStuckRun(t.ctx);
    const reaped = reconcileInterruptedRuns(t.ctx);
    assert.deepEqual(reaped.map((r) => [r.run_id, r.state]), [[RUN_ID, "failed"]]);
    const control = readResearchControl(t.ctx.dataRoot, RUN_ID)!;
    assert.equal(control.state, "failed");
    assert.ok(control.finished_at, "控制记录要有结束时间");
    const m = readJsonOf(under(t.ctx.dataRoot, "runs", RUN_ID, "manifest.json"));
    assert.equal(m.status, "failed");
    assert.equal(m.failure_code, "worker_lost");
    assert.ok(typeof m.finished_at === "string" && Number.isFinite(Date.parse(String(m.finished_at))));
    assert.match(String(m.interrupted_reason), /运行进程已不在/);
    const events = fs.readFileSync(under(t.ctx.dataRoot, "runs", RUN_ID, "events.jsonl"), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l) as { type: string; seq: number; reason?: string });
    const last = events[events.length - 1]!;
    assert.equal(last.type, "run.interrupted");
    assert.equal(last.seq, 289, "序号接在最后一条后面");
    assert.match(String(last.reason), /运行进程已不在/);
    assert.deepEqual(reconcileInterruptedRuns(t.ctx), [], "幂等:再收一次不动它");
  } finally { t.cleanup(); }
});

test("取消请求还挂着 ⇒ 收成 cancelled(按用户意愿为准)", () => {
  const t = tmpCtx();
  try {
    mkStuckRun(t.ctx, { decision: "cancel" });
    const reaped = reconcileInterruptedRuns(t.ctx);
    assert.deepEqual(reaped.map((r) => r.state), ["cancelled"]);
    const m = readJsonOf(under(t.ctx.dataRoot, "runs", RUN_ID, "manifest.json"));
    assert.equal(m.status, "cancelled");
    assert.equal(m.cancelled, true);
    assert.equal(m.failure_code, undefined, "取消不是失败,不写失败码");
  } finally { t.cleanup(); }
});

test("🔴 还有活动就不许动它(真在跑的运行一根汗毛都不能碰);阈值可关", () => {
  const t = tmpCtx();
  const saved = process.env.VRA_RUN_STALE_MINUTES;
  try {
    mkStuckRun(t.ctx, { idleMs: 60_000 });   // 1 分钟前还在写事件
    assert.deepEqual(reconcileInterruptedRuns(t.ctx), []);
    assert.equal(readResearchControl(t.ctx.dataRoot, RUN_ID)!.state, "running");
    mkStuckRun(t.ctx, { idleMs: 300 * 60_000 });
    process.env.VRA_RUN_STALE_MINUTES = "0";
    assert.deepEqual(reconcileInterruptedRuns(t.ctx), [], "0 = 关掉收尸");
  } finally {
    if (saved === undefined) delete process.env.VRA_RUN_STALE_MINUTES; else process.env.VRA_RUN_STALE_MINUTES = saved;
    t.cleanup();
  }
});

test("收尸之后:列表显示终态、运行也能删掉了(用户报的「删不掉」就这两步)", () => {
  const t = tmpCtx();
  const saved = process.env.VRA_RUN_STALE_MINUTES;
  process.env.VRA_RUN_STALE_MINUTES = "15";
  try {
    mkStuckRun(t.ctx, { idleMs: 60_000 });   // 还在活动(像真在跑的样子)
    // 真在跑的:拒删(清单没有结束时间 + 控制说 running;收尸也不会动它)
    assert.throws(() => deleteRun(t.ctx, RUN_ID), (e: unknown) => /进行中|run_in_progress/.test(String(e)));
    assert.equal(reconcileInterruptedRuns(t.ctx).length, 0);
    // 现在把它改成"静默 30 分钟"(worker 已不在):收尸 → 列表终态 → 能删
    mkStuckRun(t.ctx, { idleMs: 30 * 60_000 });
    assert.equal(reconcileInterruptedRuns(t.ctx).length, 1);
    const listed = listRuns(t.ctx).find((r) => r.run_id === RUN_ID)!;
    assert.equal(listed.status, "failed", "列表要显示终态(前端据此放开删除按钮)");
    assert.ok(listed.finished_at);
    const r = deleteRun(t.ctx, RUN_ID);
    assert.equal(r.deleted, true);
    assert.equal(fs.existsSync(under(t.ctx.dataRoot, "runs", RUN_ID)), false);
  } finally {
    if (saved === undefined) delete process.env.VRA_RUN_STALE_MINUTES; else process.env.VRA_RUN_STALE_MINUTES = saved;
    t.cleanup();
  }
});

test("deleteRun 自己会先收尸:卡住的运行不必等列表刷新就能删", () => {
  const t = tmpCtx();
  const saved = process.env.VRA_RUN_STALE_MINUTES;
  process.env.VRA_RUN_STALE_MINUTES = "15";
  try {
    mkStuckRun(t.ctx);
    assert.equal(deleteRun(t.ctx, RUN_ID).deleted, true);
  } finally {
    if (saved === undefined) delete process.env.VRA_RUN_STALE_MINUTES; else process.env.VRA_RUN_STALE_MINUTES = saved;
    t.cleanup();
  }
});
