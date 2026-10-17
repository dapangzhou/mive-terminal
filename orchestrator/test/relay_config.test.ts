/**
 * 境内取数服务的连接解析（2026-10-17）。
 *
 * 🔴 线上根因:研究线只认 `VRA_FETCH_SERVICE_TOKEN` 环境变量,而服务器把 token 放在
 *    `.local/fetch_service.token` 文件里(看板线的 `remoteFetchConfig` 有文件回退、研究线没有)——
 *    于是研究运行**永远**回退本地取数(线上日志有据),8 个 `egress:"cn"` 阶段端点(含 required 的
 *    `fetch_profile`)大面积失败,运行以 incomplete 收尾。
 * 现在两条线共用 `resolveRelayConfig`:环境变量 → token 文件(默认路径或 VRA_FETCH_SERVICE_TOKEN_FILE)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runFetchScripts } from "../src/fetchrun.ts";
import { makeFetchExecutor, resolveRelayConfig } from "../src/remote_fetch.ts";

const ENV_KEYS = ["VRA_DATA_LAYER", "VRA_FETCH_SERVICE_URL", "VRA_FETCH_SERVICE_TOKEN", "VRA_FETCH_SERVICE_TOKEN_FILE"] as const;

/** 临时改环境并返回恢复函数(这些键在别的测试里也可能被设置,必须逐键还原) */
function withEnv(patch: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>): () => void {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) {
    if (patch[k] === undefined) delete process.env[k];
    else process.env[k] = patch[k] as string;
  }
  return () => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k] as string;
    }
  };
}

test("token 先进环境变量,再回落 token 文件(研究线与看板线共用同一解析)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vr-relay-"));
  const tokenFile = path.join(dir, "fetch_service.token");
  fs.writeFileSync(tokenFile, "file-token\n");
  try {
    let restore = withEnv({ VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766", VRA_FETCH_SERVICE_TOKEN: "env-token", VRA_FETCH_SERVICE_TOKEN_FILE: tokenFile });
    try { assert.deepEqual(resolveRelayConfig(), { url: "http://127.0.0.1:8766", token: "env-token" }); } finally { restore(); }

    restore = withEnv({ VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766/", VRA_FETCH_SERVICE_TOKEN_FILE: tokenFile });
    try {
      assert.deepEqual(resolveRelayConfig(), { url: "http://127.0.0.1:8766", token: "file-token" }, "没有 token 环境变量时读 token 文件(并去掉末尾换行)");
    } finally { restore(); }

    restore = withEnv({ VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766", VRA_FETCH_SERVICE_TOKEN_FILE: path.join(dir, "missing") });
    try { assert.equal(resolveRelayConfig(), null, "两处都没有 token = 没配置"); } finally { restore(); }

    restore = withEnv({ VRA_FETCH_SERVICE_URL: "ftp://relay", VRA_FETCH_SERVICE_TOKEN: "t" });
    try { assert.equal(resolveRelayConfig(), null, "URL 形态不合法 = 没配置"); } finally { restore(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("研究执行器:remote + token 文件 ⇒ 真的用中继;没有 token ⇒ 如实回退本地", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vr-relay-x-"));
  const tokenFile = path.join(dir, "fetch_service.token");
  fs.writeFileSync(tokenFile, "file-token\n");
  try {
    let restore = withEnv({ VRA_DATA_LAYER: "remote", VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766", VRA_FETCH_SERVICE_TOKEN_FILE: tokenFile });
    try { assert.notEqual(makeFetchExecutor(), runFetchScripts, "配置齐了就该走中继执行器(线上就是 token 在文件里的形态)"); } finally { restore(); }

    restore = withEnv({ VRA_DATA_LAYER: "remote", VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766", VRA_FETCH_SERVICE_TOKEN_FILE: path.join(dir, "missing") });
    try { assert.equal(makeFetchExecutor(), runFetchScripts, "没有 token 就回退本地(并留一行日志说明原因)"); } finally { restore(); }

    restore = withEnv({ VRA_DATA_LAYER: "local", VRA_FETCH_SERVICE_URL: "http://127.0.0.1:8766", VRA_FETCH_SERVICE_TOKEN_FILE: tokenFile });
    try { assert.equal(makeFetchExecutor(), runFetchScripts, "local 模式不看中继配置"); } finally { restore(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
