/**
 * 中继取数的 raw 归属必须与本地**同一口径**（2026-10-17）。
 *
 * 🔴 事实链：远程执行器（createRemoteFetchExecutor）给账本的 raw_files 键加了 `raw/` 前缀，
 *    而账本契约与 validator 用的是 **basename**（raw/ 逐文件按 basename 查账本、复核 sha）。
 *    后果：生产上 VRA_DATA_LAYER=remote，8 个研究阶段端点 `egress:"cn"`（其中 fetch_profile
 *    是 required）⇒ 每个走中继的运行都会在终检拿到一串「raw/<名> 未经编排器取数记录」，
 *    finalErrors 非空 ⇒ 运行被**降级成 failed**。
 * 这条用例用真执行器 + 桩中继（回 tar 包）+ 真终检把整条链路走一遍：修前是红的。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";   // 测试文件也是入口:插件要先注册
import type { RunConfig } from "../src/config.ts";
import { loadLedgerFromDisk } from "../src/fetchrun.ts";
import { createRemoteFetchExecutor, extractTarEntries } from "../src/remote_fetch.ts";
import type { EndpointDef } from "../src/registry.ts";
import { loadRun, validateFetchIntegrity } from "../src/validator.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUN_ID = "260101-abcdef12";
const SCRIPT = "fetch_profile";

/** 最小 ustar 打包（与 src/remote_fetch.ts 的 extractTarEntries 对齐）：够回一个 raw/ 文件。 */
function tarGz(entries: { name: string; body: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const header = Buffer.alloc(512);
    header.write(e.name, 0, "utf8");
    header.write(`${e.body.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
    header[156] = "0".charCodeAt(0);   // 普通文件
    blocks.push(header, Buffer.from(e.body, "utf8"));
    const pad = (512 - (Buffer.byteLength(e.body) % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));   // 结束块
  return zlib.gzipSync(Buffer.concat(blocks));
}

function paxRecord(key: string, value: string): Buffer {
  const payload = `${key}=${value}\n`;
  let len = Buffer.byteLength(payload) + 2;
  while (Buffer.byteLength(`${len} ${payload}`) !== len) len = Buffer.byteLength(`${len} ${payload}`);
  return Buffer.from(`${len} ${payload}`, "utf8");
}

function tarHeader(name: string, size: number, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 100), 0, "utf8");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header[156] = type.charCodeAt(0);
  return header;
}

function tarGzPaxLongName(name: string, body: string): Buffer {
  const pax = paxRecord("path", name);
  const data = Buffer.from(body, "utf8");
  const paxPad = (512 - (pax.length % 512)) % 512;
  const dataPad = (512 - (data.length % 512)) % 512;
  return zlib.gzipSync(Buffer.concat([
    tarHeader("././@PaxHeader", pax.length, "x"), pax, Buffer.alloc(paxPad),
    tarHeader(name, data.length, "0"), data, Buffer.alloc(dataPad),
    Buffer.alloc(1024),
  ]));
}

const TS = "2026-10-01T10:00:00+08:00";
const ENVELOPE = {
  script: SCRIPT, symbol: "300308", market: "SZ", status: "ok", fetched_at: TS,
  primary_source: "tencent", used_sources: ["tencent"],
  evidence: [{ id: "ev-abcdef1", symbol: "300308", market: "SZ", field: "security_name", value: "合成样本",
    unit: "元", currency: "CNY", period: "2026-10-01", as_of: "2026-10-01", source: "tencent",
    endpoint: "qt", fetched_at: TS, adjustment: "none", raw_ref: "raw/x.json" }],
  extra: { raw_files: ["x.json"] }, errors: [], missing: [],
};

test("超过 ustar 100 字节的 raw 文件名按 PAX path 还原(研究首阶段回归)", () => {
  const name = "raw/extracted_baostock_query_stock_basic_query_stock_industry_20261019T184111502257_1530469_1f74.json";
  const entries = extractTarEntries(zlib.gunzipSync(tarGzPaxLongName(name, "{}")));
  assert.deepEqual(entries.map((e) => e.name), [name]);
  assert.equal(entries[0]!.data.toString("utf8"), "{}");
});

test("中继取数的账本 raw_files 用 basename,终检不把落回的 raw 判成未登记(修前红)", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vr-remote-raw-"));
  const runDir = path.join(dataRoot, "runs", RUN_ID);
  for (const s of ["raw", "fetch", "calcs", "stages"]) fs.mkdirSync(path.join(runDir, s), { recursive: true });
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => { raw += c.toString("utf8"); });
    req.on("end", () => {
      if (req.url?.endsWith("/bundle")) {
        res.setHeader("Content-Type", "application/gzip");
        res.end(tarGz([{ name: "raw/x.json", body: JSON.stringify({ ok: 1 }) }]));
        return;
      }
      assert.match(raw, /fetch_profile/, "桩中继只该收到这一条脚本");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, exit: 0, seconds: 0.01, run_dir: RUN_ID, envelope: ENVELOPE }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const def = { id: SCRIPT, module: "eastmoney", function: "x", symbol_kind: "cn6", egress: "cn", args: {} } as unknown as EndpointDef;
  const cfg = {
    symbol: "300308", market: "SZ", runId: RUN_ID, repoRoot: REPO, dataRoot, runDir,
    python: "python3", scriptsRel: ".agents/skills/data-access/scripts", calcCliRel: "calc/cli.py",
    constitutionPath: path.join(REPO, "methodology", "constitution.md"),
    endpoints: { [SCRIPT]: def },
  } as unknown as RunConfig;
  try {
    const executor = createRemoteFetchExecutor({ url: `http://127.0.0.1:${port}`, token: "stub-token" });
    const ledger = loadLedgerFromDisk(runDir);
    await executor(cfg, "profile", [SCRIPT], () => undefined, ledger, undefined);
    // ① 账本契约:raw_files 的键是 **basename**(validator 与全部既有夹具都是这么用的)
    assert.deepEqual(Object.keys(ledger[SCRIPT]!.raw_files), ["x.json"], "账本 raw_files 的键不许带 raw/ 前缀");
    assert.ok(fs.existsSync(path.join(runDir, "raw", "x.json")), "中继回传的 raw 应当落回本地");
    // ② 端到端:终检不该把这批 raw 判成"未经编排器取数记录"
    const errs = validateFetchIntegrity(loadRun(runDir)).errors;
    assert.deepEqual(errs.filter((e) => e.includes("未经编排器取数记录")), [],
      `中继取数的 raw 被终检判成未登记(运行会被降级成 failed):${JSON.stringify(errs)}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
