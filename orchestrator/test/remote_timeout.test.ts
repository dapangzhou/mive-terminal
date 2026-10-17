/**
 * 服务层远程取数的超时口径（2026-10-17 全检十二遗留项）:
 *   调用方给的 `timeout_ms`（页面块 15 秒上限、单块显式覆盖如 90 秒）必须**原样**交给中继 ——
 *   中继按 `timeout_sec` 决定等上游多久。
 *   🔴 曾经的写法:先 `let timeout = 180_000`,把请求交给 remoteFetchEndpoint,**之后**才把 timeout
 *      钳到 `req.timeout_ms` —— 于是 VRA_DATA_LAYER=remote（线上用中继必然如此）时
 *      `egress: "cn"` 的块超时**全线失效**,中继链路一抖,整屏就按 180 秒挂住。
 *   这里用真 HTTP 桩（本机 127.0.0.1 的假中继）记下请求体,直接断言发出去的 timeout_sec。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fetchEndpoint, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("远程取数把调用方的 timeout_ms 原样交给中继:块超时不许被 180 秒缺省值吞掉", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-remote-to-"));
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => { raw += c.toString("utf8"); });
    req.on("end", () => {
      bodies.push(JSON.parse(raw || "{}") as Record<string, unknown>);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        ok: true, exit: 0, seconds: 0.01,
        envelope: { status: "ok", evidence: [{ id: "e1", field: "v", value: 1, source: "stub-relay" }] },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const saved = {
    layer: process.env.VRA_DATA_LAYER,
    url: process.env.VRA_FETCH_SERVICE_URL,
    token: process.env.VRA_FETCH_SERVICE_TOKEN,
  };
  process.env.VRA_DATA_LAYER = "remote";
  process.env.VRA_FETCH_SERVICE_URL = `http://127.0.0.1:${port}`;
  process.env.VRA_FETCH_SERVICE_TOKEN = "stub-token";
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot, python: "python3", node: process.execPath };
  try {
    // em_zt_pool:egress="cn"、symbol_kind=none、无参数 —— 取数一定走中继桩,不会落本地 spawn
    const r = await fetchEndpoint(ctx, { endpoint: "em_zt_pool", refresh: true, timeout_ms: 7_000 });
    assert.equal(String((r.envelope as { status?: unknown }).status), "ok", "桩中继的信封照常返回");
    assert.equal(bodies.length, 1, "应当走中继(egress=cn)而不是本地 spawn");
    assert.equal(bodies[0]?.timeout_sec, 7, "调用方的 7 秒必须原样到中继(修前是缺省的 180)");
    // 不给 timeout_ms 时保持默认 180 秒 —— 修复不能把缺省值一起改掉
    await fetchEndpoint(ctx, { endpoint: "em_zt_pool", refresh: true });
    assert.equal(bodies[1]?.timeout_sec, 180, "没给 timeout_ms 时保持默认 180 秒");
  } finally {
    if (saved.layer === undefined) delete process.env.VRA_DATA_LAYER; else process.env.VRA_DATA_LAYER = saved.layer;
    if (saved.url === undefined) delete process.env.VRA_FETCH_SERVICE_URL; else process.env.VRA_FETCH_SERVICE_URL = saved.url;
    if (saved.token === undefined) delete process.env.VRA_FETCH_SERVICE_TOKEN; else process.env.VRA_FETCH_SERVICE_TOKEN = saved.token;
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
