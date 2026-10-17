/**
 * **有效参数 = 注册表默认值(非 null)+ 显式覆盖** —— 2026-10-16 全检一遗留项「fuyao 同参重复请求」。
 *
 * 原来快照键只算**显式**参数:`{}` 与 `{tag_codes: <和默认值一模一样的串>}` 会算出两把键 ——
 * 对上游是**同一次请求**,却各真取一次、各存一份快照,连 single-flight 都合并不了(键不同)。
 * 修法:默认值参与快照键 / 热读登记 / --args(与 fetch_endpoint.py 的合并口径一致),只剩"有效参数"一种写法。
 *
 * 测试用假解释器(真脚本路径只是 argv[1]),不联网;第二次故意用**不存在的解释器** ——
 * 只要它真去起进程就会失败,以此证明"命中了快照、没有第二次取数"。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ServiceError, fetchEndpoint, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEAD_PY = "/nonexistent-python-for-effective-args-test";
const OK = { status: "ok", evidence: [{ id: "e1", field: "v", value: 1, source: "stub" }] };

/** 动态片段拼路径先验边界:拼出的绝对路径必须**直接**落在给定目录里,否则拒(只收单段文件名) */
function under(dir: string, name: string): string {
  const abs = path.resolve(dir, name);
  if (path.dirname(abs) !== path.resolve(dir)) throw new Error(`非法文件名:${JSON.stringify(name)}`);
  return abs;
}

/** 假解释器:把收到的 argv 记到一个固定文件,再打一份合法信封(取数器协议:stdout 就是信封 JSON) */
function stub(dir: string, name: string, argvLog: string): string {
  const p = under(dir, name);
  const log = under(dir, argvLog);
  fs.writeFileSync(p, [
    "#!/usr/bin/env python3",
    "import json, sys",
    `open(${JSON.stringify(log)}, "w").write(json.dumps(sys.argv[1:]))`,
    `print(json.dumps(${JSON.stringify(OK)}))`,
    "",
  ].join("\n"), { mode: 0o755 });
  return p;
}

const tmpCtx = (): { ctx: ServiceContext; dir: string } => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-args-"));
  return { ctx: { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath }, dir: dataRoot };
};

test("同参的两种写法是**同一把快照键**:先 `{}` 真取,再手抄一份默认值 —— 第二写法必须接上快照,不再取一次", async () => {
  const t = tmpCtx();
  try {
    // em_hot_rank 的注册表默认参数是 {top: 50}(见 datasources/registry.json)
    const okPy = stub(t.dir, "ok.py", "argv1.json");
    const first = await fetchEndpoint({ ...t.ctx, python: okPy }, { endpoint: "em_hot_rank" });
    assert.equal(first.cached, false, "第一次是真取(写快照)");
    // 默认值确实传给了脚本:--args 里应含 {top: 50}(行为与改前等价:脚本原本也会自己合并默认值)
    const argv = JSON.parse(fs.readFileSync(path.join(t.dir, "argv1.json"), "utf8")) as string[];
    const i = argv.indexOf("--args");
    assert.ok(i >= 0, `argv 里应有 --args:${JSON.stringify(argv)}`);
    assert.deepEqual(JSON.parse(argv[i + 1]!), { top: 50 }, "有效参数要含注册表默认值");
    // 第二种写法(手抄默认值):命中同一把键 ⇒ 不该起进程(解释器故意不存在)
    const second = await fetchEndpoint({ ...t.ctx, python: DEAD_PY }, { endpoint: "em_hot_rank", args: { top: 50 } });
    assert.equal(second.cached, true, "{} 与 {top:50} 是同一个查询;没命中 ⇒ 同参重复请求又回来了");
  } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
});

test("不同的有效参数仍是不同的查询(别把该分开的合并了)", async () => {
  const t = tmpCtx();
  try {
    const okPy = stub(t.dir, "ok.py", "argv2.json");
    await fetchEndpoint({ ...t.ctx, python: okPy }, { endpoint: "em_hot_rank" });   // 写 top=50 的快照
    await assert.rejects(
      () => fetchEndpoint({ ...t.ctx, python: DEAD_PY }, { endpoint: "em_hot_rank", args: { top: 12 } }),
      (e: unknown) => e instanceof ServiceError && e.code === "spawn_failed",
      "top=12 与 top=50 不是同一个查询:该真取(解释器不存在 ⇒ 走到起进程才失败)",
    );
  } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
});
