/**
 * 取数子进程的进程组隔离（2026-10-17）。
 *
 * 🔴 背景：取数 / 工具子进程原先没建自己的进程组，超时或取消只杀**直接子进程**；
 *    脚本再拉起的孙进程会残留（与 research_process / local-agent 两条线的做法不一致）。
 * 现在 POSIX 上 detached 建组、stop() 用负 pid 整组终止。这条用例用一个"拉起 sleep 60
 * 再自己挂住"的桩脚本复现：取消后父与孙都必须退出（僵尸按已退出算，与实现同口径）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { ServiceError, fetchEndpoint, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");

function tmpCtx(): ServiceContext {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-fetch-group-"));
  return { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath };
}

/** 桩:拉起一个 sleep 60 的孙进程并写出它的 pid,然后打印信封并挂住 */
function groupPy(dir: string, pidFile: string): string {
  const p = path.join(dir, "spawn_child.py");
  fs.writeFileSync(p, `#!/usr/bin/env python3
import json, subprocess, time
child = subprocess.Popen(["/bin/sleep", "60"])
open(${JSON.stringify(pidFile)}, "w").write(str(child.pid))
print(json.dumps({"status": "ok", "evidence": [{"id": "e1", "field": "v", "value": 1, "source": "stub"}]}))
time.sleep(60)
`, { mode: 0o755 });
  return p;
}

/** 僵尸按已退出算（与 run_reaper 的探活口径一致） */
async function waitGone(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const r = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
    const stat = (r.stdout || "").trim();
    if (!stat || stat.startsWith("Z")) return true;
    await new Promise((res) => setTimeout(res, 100));
  }
  return false;
}

test("取消取数时整组终止:脚本拉起的孙进程不残留", { skip: process.platform === "win32" }, async () => {
  const ctx = tmpCtx();
  try {
    const pidFile = path.join(ctx.dataRoot, "grandchild.pid");
    const stub = groupPy(ctx.dataRoot, pidFile);
    const ac = new AbortController();
    const pending = fetchEndpoint({ ...ctx, python: stub }, { endpoint: "cls_telegraph", signal: ac.signal });
    const deadline = Date.now() + 8_000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(pidFile), "桩脚本应当已拉起孙进程");
    const gpid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.ok(Number.isInteger(gpid) && gpid > 0, `孙进程 pid 异常:${gpid}`);
    ac.abort();
    await assert.rejects(pending, (e: unknown) => e instanceof ServiceError && e.code === "cancelled");
    assert.ok(await waitGone(gpid, 6_000), `孙进程 ${gpid} 仍活着 —— 整组终止没生效`);
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});
