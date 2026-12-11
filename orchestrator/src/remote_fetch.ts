/**
 * 远程取数执行器(2026-10-15):把研究运行的取数委托给境内取数服务(默认上海),
 * 产物(信封 + raw 目录)原样落回本地 run 目录,账本仍由 fetchrun.ts 的同一套逻辑维护。
 *
 * 背景:本机对部分境内源不可达(见 deploy/relay/README.md 的可达性记录),
 * 而上海的取数层全量可用。链路见 deploy/relay/README.md。
 *
 * 契约(与 runFetchScripts 对齐):
 *  - 同样的 argv 形状进账本(argv 里记的是"本地若执行会用的 argv",便于审计对齐);
 *  - exit_code 由信封 status 反推(ok→0 / partial→2 / 其它→3),与取数器的退出码约定一致;
 *  - raw/ 下的文件必须原样落回本地(runResearch 的 validator 要按 sha256 复算),
 *    所以服务端把整个 run 目录打包回传,这里解包到本地 run 目录。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { fetchArgv, type EndpointDef } from "./registry.ts";
import { nowIso, sha256File, writeJson } from "./fsutil.ts";
import { newRawFiles, rawSnapshot, runFetchScripts, saveLedger, type FetchExecutor, type Ledger, type LedgerEntry } from "./fetchrun.ts";
import { currentPlugin } from "./plugin.ts";
import type { RunConfig } from "./config.ts";

/** 服务端 /fetch 的响应 */
type RemoteFetchOk = { ok: true; exit: number; seconds: number; run_dir: string; envelope: Record<string, unknown> };
type RemoteFetchErr = { ok: false; error: string; exit?: number; stderr_tail?: string; stdout_head?: string; script?: string };

/**
 * 这个端点该不该走**境内出口** —— 只看注册表里的 `egress: "cn"`(缺省走本机)。
 *
 * 🔴 为什么不是"全部走境内":实测有一批端点**境内反而失败/超时、本机正常**
 *    (预测市场 / DRAM 现货 / 策展 RSS / 雅虎系 / FINRA / CFTC / ETF 份额 / 港指 ……),
 *    一刀切全量 remote 会把它们从"有数据"变成"取不到"。路由按端点定,不按整体开关定。
 * 🔴 名单依据:两台机器各跑一次全量健康扫描后**逐端点对照**(见 deploy/relay/README.md);
 *    换源 / 迁机后要重新对照。判定逻辑不内联端点名 —— 它在注册表里,与其它端点元数据同处。
 */
export function usesRemoteEgress(def: { egress?: string } | undefined | null): boolean {
  return def?.egress === "cn";
}
export interface RemoteFetchOptions {
  url: string;
  token: string;
  timeoutMs?: number;
  log?: (event: string, payload: Record<string, unknown>) => void;
}

/** 远程服务地址:只接受 http(s)://host[:port] 的形态,避免拼出意外的 URL 结构。 */
export function normalizeServiceUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[A-Za-z0-9._-]+(:\d{1,5})?$/.test(trimmed)) return null;
  return trimmed;
}

/** 服务端 run 目录名的白名单形态(时间戳-随机串),不接受任何路径分隔符。 */
export function isSafeRunId(id: string): boolean {
  return /^[0-9]{6,}-[0-9a-f]{4,16}$/.test(id);
}

/**
 * 境内取数服务的连接信息(URL + token) —— **看板取数(service.ts)与研究取数(这里)共用同一套解析**。
 * token 优先取环境变量,其次读同机 token 文件(`fetch_service.token`,与 API 的 `api.token` 是两枚)。
 * 🔴 2026-10-17:此前这里只认环境变量,而服务器把 token 放在 `.local/fetch_service.token` ——
 *    于是研究运行**永远**回退本地取数(日志一句 `回退本地取数`),8 个 `egress:"cn"` 阶段端点
 *    (含 required 的 `fetch_profile`)大面积失败,运行以 incomplete 收尾(线上实见)。
 */
export function resolveRelayConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const url = (env.VRA_FETCH_SERVICE_URL ?? "").replace(/\/+$/, "");
  if (!normalizeServiceUrl(url)) return null;
  let token = env.VRA_FETCH_SERVICE_TOKEN ?? "";
  if (!token) {
    const tokenFile = env.VRA_FETCH_SERVICE_TOKEN_FILE ?? "/opt/vibe-research/.local/fetch_service.token";
    try { token = fs.readFileSync(tokenFile, "utf8").trim(); } catch { token = ""; }
  }
  return token ? { url, token } : null;
}

function exitCodeOf(envelope: Record<string, unknown>): number {
  const status = String(envelope.status ?? "");
  return status === "ok" ? 0 : status === "partial" ? 2 : 3;
}

function failedEnvelope(cfg: RunConfig, script: string, reason: string): Record<string, unknown> {
  return { script, symbol: cfg.symbol, market: cfg.market || "", status: "failed", fetched_at: nowIso(),
    primary_source: null, used_sources: [], evidence: [], extra: { degraded: reason },
    errors: [{ source: "orchestrator.remote", endpoint: script, error: reason, at: nowIso() }], missing: [] };
}

/** 解析 PAX 扩展头里的 path。Python tarfile 在路径超过 ustar name 字段时会先写 x 头。 */
function paxPathOf(buf: Buffer): string | null {
  let off = 0;
  let found: string | null = null;
  while (off < buf.length) {
    const space = buf.indexOf(0x20, off);
    if (space < 0) break;
    const lenText = buf.subarray(off, space).toString("ascii");
    const len = Number.parseInt(lenText, 10);
    if (!Number.isFinite(len) || len <= 0 || off + len > buf.length) break;
    const line = buf.subarray(space + 1, off + len - 1).toString("utf8");
    const eq = line.indexOf("=");
    if (eq > 0 && line.slice(0, eq) === "path") found = line.slice(eq + 1);
    off += len;
  }
  return found;
}

/** 最小 tar 读取器：兼容 ustar、PAX(x/g) 和 GNU longname(L)，跳过非普通文件。 */
export function extractTarEntries(buf: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let off = 0;
  let paxNext: string | null = null;
  let paxGlobal: string | null = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = sizeStr ? parseInt(sizeStr, 8) : NaN;
    if (!rawName || Number.isNaN(size)) break;
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const dataStart = off + 512;
    const padded = Math.ceil(size / 512) * 512;
    const data = buf.subarray(dataStart, dataStart + size);
    if (typeFlag === "x") {
      paxNext = paxPathOf(data) ?? paxNext;
    } else if (typeFlag === "g") {
      paxGlobal = paxPathOf(data) ?? paxGlobal;
    } else if (typeFlag === "L") {
      paxNext = data.toString("utf8").replace(/\0.*$/, "");
    } else {
      if (typeFlag === "0" || typeFlag === "\0") {
        const name = paxNext ?? paxGlobal ?? (prefix ? `${prefix}/${rawName}` : rawName);
        out.push({ name, data });
      }
      paxNext = null;
    }
    off = dataStart + padded;
  }
  return out;
}

/**
 * 解包服务端回传的 run 目录:只收 raw/ 下的文件,落进本地 runDir。
 * 边界:resolve 后必须仍在 runDir 内(拒绝 `..` / 绝对路径 / 任何越界条目)。
 */
export function restoreRemoteArtifacts(runDir: string, tgz: Buffer): string[] {
  const root = path.resolve(runDir);
  const tar = zlib.gunzipSync(tgz);
  const written: string[] = [];
  for (const entry of extractTarEntries(tar)) {
    const rel = entry.name.replace(/^\.\//, "");
    if (!rel.startsWith("raw/") || path.isAbsolute(rel)) continue;
    const segs = rel.split("/");
    if (segs.some((seg) => seg === ".." || seg === "" || seg === ".")) continue;
    const dest = path.resolve(root, rel);
    if (dest !== root && !dest.startsWith(root + path.sep)) continue; // 越界即丢弃
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data);
    written.push(rel);
  }
  return written;
}

/*
 * raw 归属快照与差集直接用 fetchrun 的实现 —— **键是 basename、排除点文件、跳过符号链接**。
 * 🔴 这里曾有第二份实现（键带 `raw/` 前缀）：账本契约与 validator 按 basename 复核，
 *    于是走中继的运行终检把 raw 判成"未经编排器取数记录"、整个运行被降级成 failed。
 *    一条规则只能有一个实现（2026-10-17；回归测试 test/remote_raw_attribution.test.ts）。
 */

/**
 * 远程取数执行器。契约与 runFetchScripts 对齐:账本条目形状、退出码口径、raw_files 归属
 * (before/after 快照差集)全部一致,差别只在"脚本在哪跑"。
 *
 * 🔴 **按端点路由**(注册表 `egress: "cn"`):标了的走境内服务,其余直接交回
 *    `runFetchScripts`(与"没切 remote 之前"逐字节一致)。不做全量 remote —— 有一批端点
 *    境内反而失败,一刀切会把它们从"有数据"变成"取不到"。
 */
export function createRemoteFetchExecutor(opts: RemoteFetchOptions): FetchExecutor {
  const base = normalizeServiceUrl(opts.url);
  if (!base) throw new Error(`VRA_FETCH_SERVICE_URL 形态不合法:${opts.url}`);
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const call = async (endpoint: string, body: Record<string, unknown>, signal: AbortSignal) => {
    const resp = await fetch(`${base}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.token}` },
      body: JSON.stringify(body),
      signal,
    });
    return resp;
  };
  return async (cfg, stage, scripts, log, ledger, signal) => {
    // 注册表标了 `egress: "cn"` 的端点才走境内出口;其余交给本地执行器(同一函数、同一账本口径)。
    // 路由判据在注册表里(端点元数据),不在这里 —— 换源后核对注册表即可,不用改代码。
    const isCn = (s: string) => usesRemoteEgress(cfg.endpoints?.[s]);
    const local = scripts.filter((s) => !isCn(s));
    const remote = scripts.filter(isCn);
    if (local.length) await runFetchScripts(cfg, stage, local, log, ledger, signal);
    for (const script of remote) {
      signal?.throwIfAborted();
      if (ledger[script]) continue;
      const file = path.join(cfg.runDir, "fetch", `${script}.json`);
      const def: EndpointDef | undefined = cfg.endpoints?.[script];
      const argv = fetchArgv(def, script, { scriptsDir: path.join(cfg.repoRoot, cfg.scriptsRel), symbol: cfg.symbol, runDir: cfg.runDir });
      const started = nowIso();
      const t0 = Date.now();
      const before = rawSnapshot(cfg.runDir);
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      let entry: LedgerEntry;
      try {
        // 与 fetchArgv 同口径:symbol_kind=none 的端点不传代码(全市场口径),
        // 否则取数器会因为多给一个 --symbol 而报参数错误。
        const sendSymbol = def ? def.symbol_kind !== "none" && cfg.symbol !== "" : Boolean(cfg.symbol);
        const body: Record<string, unknown> = { script, timeout_sec: Math.ceil(timeoutMs / 1000) };
        if (sendSymbol) body.symbol = cfg.symbol;
        const resp = await call("/fetch", body, controller.signal);
        const payload = (await resp.json()) as RemoteFetchOk | RemoteFetchErr;
        const dur = Date.now() - t0;
        if (!resp.ok || !("ok" in payload) || !payload.ok) {
          const reason = "error" in payload ? payload.error : `HTTP ${resp.status}`;
          writeJson(file, failedEnvelope(cfg, script, `远程取数失败:${reason}`));
          entry = { script, argv, exit_code: null, duration_ms: dur, status: "error", file: `fetch/${script}.json`,
            sha256: sha256File(file), raw_files: {}, started_at: started, finished_at: nowIso(), stage };
        } else {
          writeJson(file, payload.envelope);
          const runId = path.basename(payload.run_dir);
          if (isSafeRunId(runId)) {
            try {
              const bundleResp = await call("/bundle", { run_id: runId }, controller.signal);
              if (bundleResp.ok) {
                restoreRemoteArtifacts(cfg.runDir, Buffer.from(await bundleResp.arrayBuffer()));
              } else {
                opts.log?.("fetch.remote_bundle_failed", { script, status: bundleResp.status });
              }
            } catch (e) {
              opts.log?.("fetch.remote_bundle_failed", { script, error: e instanceof Error ? e.message : String(e) });
            }
          } else {
            opts.log?.("fetch.remote_bundle_skipped", { script, run_id: runId });
          }
          entry = { script, argv, exit_code: exitCodeOf(payload.envelope), duration_ms: dur,
            status: String(payload.envelope.status ?? "failed") as LedgerEntry["status"], file: `fetch/${script}.json`,
            sha256: sha256File(file), raw_files: {}, started_at: started, finished_at: nowIso(), stage };
        }
      } catch (e) {
        if (signal?.aborted) {
          writeJson(file, failedEnvelope(cfg, script, "研究已中止，取数未完成"));
          ledger[script] = { script, argv, exit_code: null, duration_ms: Date.now() - t0, status: "error",
            file: `fetch/${script}.json`, sha256: sha256File(file), raw_files: {}, started_at: started, finished_at: nowIso(), stage };
          throw e;
        }
        const reason = e instanceof Error ? e.message : String(e);
        writeJson(file, failedEnvelope(cfg, script, `远程取数异常:${reason}`));
        entry = { script, argv, exit_code: null, duration_ms: Date.now() - t0, status: "error", file: `fetch/${script}.json`,
          sha256: sha256File(file), raw_files: {}, started_at: started, finished_at: nowIso(), stage };
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      entry.raw_files = newRawFiles(before, rawSnapshot(cfg.runDir)); // 与本地版同口径:快照差集归属
      ledger[script] = entry;
      log("fetch.executed", { script, status: entry.status, exit_code: entry.exit_code, duration_ms: entry.duration_ms,
        sha256: entry.sha256, raw_files: Object.keys(entry.raw_files).length, transport: "remote" });
      saveLedger(cfg.runDir, ledger);
    }
    signal?.throwIfAborted();
    currentPlugin().transformFetch?.(cfg, stage, ledger, log);
    return ledger;
  };
}

/** 影子对比:同一脚本本地 / 远程各跑一次,报差异(不落主账、不覆盖 fetch/)。 */
export function diffEnvelopes(a: Record<string, unknown> | null, b: Record<string, unknown> | null): string[] {
  const diffs: string[] = [];
  const g = (x: Record<string, unknown> | null, k: string) => (x ? x[k] : undefined);
  const va = g(a, "status"), vb = g(b, "status");
  if (va !== vb) diffs.push(`status: ${String(va)} → ${String(vb)}`);
  const ea = Array.isArray(g(a, "evidence")) ? (g(a, "evidence") as unknown[]).length : -1;
  const eb = Array.isArray(g(b, "evidence")) ? (g(b, "evidence") as unknown[]).length : -1;
  if (ea !== eb) diffs.push(`evidence: ${ea} → ${eb}`);
  const pa = g(a, "primary_source"), pb = g(b, "primary_source");
  if (pa !== pb) diffs.push(`primary: ${String(pa)} → ${String(pb)}`);
  return diffs;
}

/** 影子模式包装:主执行器照常跑(账本照旧),再把同一脚本经远程跑进影子目录并记录差异。 */
export function withShadowCompare(primary: FetchExecutor, remote: FetchExecutor, log: (e: string, p: Record<string, unknown>) => void): FetchExecutor {
  return async (cfg, stage, scripts, l, ledger, signal) => {
    const res = await primary(cfg, stage, scripts, l, ledger, signal);
    const shadowDir = path.join(cfg.runDir, ".shadow-remote");
    fs.mkdirSync(path.join(shadowDir, "fetch"), { recursive: true });
    fs.mkdirSync(path.join(shadowDir, "raw"), { recursive: true });
    for (const script of scripts) {
      try {
        const shadowCfg: RunConfig = { ...cfg, runDir: shadowDir };
        const shadowLedger: Ledger = {};
        await remote(shadowCfg, stage, [script], () => {}, shadowLedger, signal);
        const localFile = path.join(cfg.runDir, "fetch", `${script}.json`);
        const remoteFile = path.join(shadowDir, "fetch", `${script}.json`);
        const localEnv = fs.existsSync(localFile) ? JSON.parse(fs.readFileSync(localFile, "utf8")) as Record<string, unknown> : null;
        const remoteEnv = fs.existsSync(remoteFile) ? JSON.parse(fs.readFileSync(remoteFile, "utf8")) as Record<string, unknown> : null;
        log("fetch.shadow_compare", { script, diffs: diffEnvelopes(localEnv, remoteEnv) });
      } catch (e) {
        log("fetch.shadow_compare_failed", { script, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return res;
  };
}

/** 从环境变量组装执行器:VRA_DATA_LAYER=local(默认)| remote | shadow。 */
export function makeFetchExecutor(): FetchExecutor {
  const mode = (process.env.VRA_DATA_LAYER ?? "local").toLowerCase();
  if (mode !== "remote" && mode !== "shadow") return runFetchScripts;
  const cfg = resolveRelayConfig();
  if (!cfg) {
    console.error(`[orchestrator] VRA_DATA_LAYER=${mode} 但境内取数服务未配置(VRA_FETCH_SERVICE_URL 缺失/非法,或 token 环境变量与 token 文件都没有),回退本地取数`);
    return runFetchScripts;
  }
  const remote = createRemoteFetchExecutor(cfg);
  if (mode === "shadow") {
    return withShadowCompare(runFetchScripts, remote, (e, p) => console.error(`[shadow] ${e} ${JSON.stringify(p)}`));
  }
  return remote;
}
