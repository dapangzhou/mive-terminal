/**
 * **AI 用量记账与每日护栏**（公开部署的运维能力）。
 *
 * 🔴 为什么放在 API 层：页面没有登录，唯一能识别"谁在用"的是客户端 IP。本部署里页面进程与
 *    nginx 都在本机，API 只绑回环 —— 只有本机反代能到达它，因此 `X-Real-IP`（nginx 在边缘写入）
 *    在本部署里可信；直接连 API 的请求没有这个头，按 `-`（未知）计。
 * 🔴 为什么不做成页面功能：这是**部署者的运维信息**。页面没有登录，把它暴露成接口等于把
 *    "谁在用、用了多少"给所有人看；所以只落盘，汇总走命令行（见 deploy/README.md 的运维一节）。
 *
 * 记账：每天一个 JSONL（`<数据根>/usage/ai-usage-YYYY-MM-DD.log`），一行一次调用：
 *       `{"at":"ISO","ip":"1.2.3.4","route":"/chat","status":200,"ms":1234}`
 * 护栏：每 IP 每日上限、全局每日上限（环境变量可调；0 = 不限）。计数在内存里，进程启动或跨天时
 *       从**当天的 JSONL 重建** —— 重启不会把已经用掉的额度清零。
 * 口径：按"调用次数"计，不是按 token 或金额；**失败的**调用也计数（它确实消耗了一次入口）；
 *      但**被护栏拒绝(429)的不计数、只留痕** —— 拒绝若也计数，谁被拒谁继续把全站计数往上顶，
 *      一个刷接口的 IP 就能把全站额度耗光，真正要用的人也进不来（2026-10-16 全检一发现）。
 *
 * 路径边界：本文件不自己拼路径 —— 定位一律走 `service.safePath()`（边界 / 符号链接 / realpath
 * 三重校验都在那里）；日期串另按 `YYYY-MM-DD` 逐字校验（它要进文件名）。
 */
import fs from "node:fs";
import path from "node:path";

import { safePath } from "./service.ts";

/** 会消耗模型额度的写路由（与 nginx 限速的那一组保持一致；`/page/*` 与 `/tool/*` 是确定性取数/计算，不算）。
 *  🔴 `/tool/*` 由 Python 工具进程执行，环境里没有 provider key，不会调用模型。2026-10-27 线上回归：
 *     一个 K 线脚本把 `/tool/kline` 记成了 100 次 AI 调用，耗尽了当日额度，真正要聊天的人被 429。
 */
const AI_ROUTES: readonly RegExp[] = [
  /^\/chat$/, /^\/chat\/stream$/, /^\/tasks$/, /^\/tasks\/resume$/, /^\/research$/, /^\/debate$/, /^\/debate\/[^/]+\/advance$/,
  /^\/translate-headlines$/, /^\/guided-tool\/[^/]+$/, /^\/llm-probe$/, /^\/import$/,
];

export function isAiRoute(pathname: string): boolean {
  return AI_ROUTES.some((re) => re.test(pathname));
}

/** 客户端 IP：nginx 在边缘写 X-Real-IP；缺失或不合法时记 "-"（不认 XFF 列表，避免伪造）。 */
export function clientIp(req: { headers: Record<string, string | string[] | undefined> }): string {
  const raw = req.headers["x-real-ip"];
  const value = (Array.isArray(raw) ? raw[0] : raw ?? "").trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(value) ? value.toLowerCase() : "-";
}

export interface AiLimits { perIp: number; total: number }

/** 限额：环境变量 `VRA_AI_DAILY_LIMIT_PER_IP` / `VRA_AI_DAILY_LIMIT_TOTAL`（0 = 不限）。 */
export function aiLimits(env: NodeJS.ProcessEnv = process.env): AiLimits {
  return { perIp: limitOf(env.VRA_AI_DAILY_LIMIT_PER_IP, 300), total: limitOf(env.VRA_AI_DAILY_LIMIT_TOTAL, 5000) };
}

/** 限额口径的单点实现（AI 护栏与取数额度护栏共用）。
 *  🔴 没设 = 用默认,不是 0:把空值当 0 会让"忘了配"变成"不限量"(限额静默失效)。 */
function limitOf(v: string | undefined, fallback: number): number {
  const raw = String(v ?? "").trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** 当日日期键:按**东八区**算 —— 用 UTC 会让额度在北京时间早 8 点重置,对国内使用者是"半夜换天"。
 *  (与产品里其它按 Asia/Shanghai 切日期的口径一致;导出是为了测试与文件名核对同一份口径。) */
export function dayKey(d = new Date()): string {
  return new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

/** 日期串会进文件名 ⇒ 逐字校验。 */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function assertDay(d: string): string {
  if (!DAY_RE.test(d)) throw new Error(`日期要写成 YYYY-MM-DD，收到 ${JSON.stringify(d)}`);
  return d;
}

/** 当天用量文件（定位交给 service.safePath）。 */
function fileOf(dataRoot: string, d: string): string {
  return safePath({ dataRoot }, "usage", `ai-usage-${assertDay(d)}.log`);
}

/** 取数额度日志（与 AI 用量**分开一份**：混在一份里会让重建出的 AI 计数把取数也算进去）。 */
function meteredFileOf(dataRoot: string, d: string): string {
  return safePath({ dataRoot }, "usage", `fetch-metered-${assertDay(d)}.log`);
}

interface DayCounters { key: string; byIp: Map<string, number>; total: number }
let counters: DayCounters | null = null;

/** 从当天的 JSONL 重建计数（进程重启不清零额度）。读不到就当 0，不阻断服务。
 * 🔴 缓存键是「数据根 + 日期」:只按日期会让两个数据根(如同一进程里的测试)共用一份计数。 */
function countersFor(dataRoot: string, d: string): DayCounters {
  const key = `${path.resolve(dataRoot)}\u0000${d}`;
  if (counters && counters.key === key) return counters;
  const fresh: DayCounters = { key, byIp: new Map(), total: 0 };
  try {
    const text = fs.readFileSync(fileOf(dataRoot, d), "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { ip?: unknown; route?: unknown; rejected?: unknown };
        // 🔴 被拒绝的那次只留痕、不计数:重建与内存计数必须同一口径,否则"重启不清零"会把拒绝又算回来
        if (row.rejected === true) continue;
        // 🔴 只按**当前** AI 路由口径重建:旧版本曾把 /tool/* 记进 AI 账本,那些行不能继续占额度
        //    (2026-10-27 线上回归:K 线脚本耗尽 100 次/日额度)。
        const route = typeof row.route === "string" ? row.route : "";
        if (!isAiRoute(route)) continue;
        const ip = typeof row.ip === "string" && row.ip ? row.ip : "-";
        fresh.byIp.set(ip, (fresh.byIp.get(ip) ?? 0) + 1);
        fresh.total += 1;
      } catch { /* 单行坏掉不拖垮重建 */ }
    }
  } catch { /* 当天还没有文件：全新的一天 */ }
  counters = fresh;
  return fresh;
}

export interface GuardVerdict { ok: boolean; code?: number; error?: string; message?: string }

/** 放行前检查：超限返回 429 的可读原因（不含任何别人的用量信息）。 */
export function aiGuard(dataRoot: string, ip: string, env: NodeJS.ProcessEnv = process.env): GuardVerdict {
  const limits = aiLimits(env);
  const c = countersFor(dataRoot, dayKey());
  if (limits.total > 0 && c.total >= limits.total) {
    return { ok: false, code: 429, error: "ai_daily_limit_total", message: `本服务今日 AI 调用总量已达上限（${limits.total} 次），请明天再来。` };
  }
  if (limits.perIp > 0 && (c.byIp.get(ip) ?? 0) >= limits.perIp) {
    // 不提示"用你自己的 key":护栏在读取请求体之前执行,自备 key 也过不去;这句承诺与实现对不上(2026-10-27 复核)。
    return { ok: false, code: 429, error: "ai_daily_limit_ip", message: `本 IP 今日 AI 调用已达上限（${limits.perIp} 次），请明天再来。` };
  }
  return { ok: true };
}

/**
 * 记一次调用（计数 + 落盘）。落盘失败只影响统计，不影响请求本身。
 * `counted: false`(被护栏拒绝的那次):**只留痕、不计数** —— 行里带 `rejected: true`,
 * 重建时跳过(见 countersFor),内存与落盘两套口径不许分叉。
 */
export function recordAiCall(dataRoot: string, ip: string, route: string, status: number, ms: number, opts: { counted?: boolean } = {}): void {
  const d = dayKey();
  const counted = opts.counted !== false;
  try {
    const c = countersFor(dataRoot, d);
    if (counted) {
      c.byIp.set(ip, (c.byIp.get(ip) ?? 0) + 1);
      c.total += 1;
    }
    const file = fileOf(dataRoot, d);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ip, route, status, ms, ...(counted ? {} : { rejected: true }) }) + "\n");
  } catch { /* 统计失败不影响请求（也不写日志噪音） */ }
}

/* ---------------------------------------------------------------------
 * 取数额度护栏：**按外部账号计额度**的取数端点（问财官方 API 约 100 次/日,账号级）。
 *
 * 为什么要单独一条:这些端点的额度不是"我们的模型额度",烧光了第二天才恢复,而公开页面
 * 谁都能点 —— 不挡的话,一位访问者连点几十次就把当天的额度吃光(页面本身是"按需查询 + 1 小时
 * 缓存",正常用远到不了 30 次/日)。默认压到**每 IP 30 / 全站 80**,给账号额度(~100)留余量:
 * 本机直连(运维、脚本)与后台预取**不受此限**(它们不计入,也不被拦)。
 * 🔴 只挡**经反代的公开请求**(X-Real-IP 非空,见 api.ts 的 publicCtx);执行点在 service.fetchEndpoint
 *    —— /fetch、/page/*、/view/* 三个公开入口在**同一处**过检(拦在路由层会被另外两个入口绕过,
 *    2026-10-16 全检一遗留项)。取证看 usage/fetch-metered-*.log。
 * ------------------------------------------------------------------- */

/** 默认要挡的端点;`VRA_METERED_FETCH_ENDPOINTS` 覆盖(csv;设成空串 = 一个都不挡)。 */
const METERED_DEFAULT = "iwencai_query,iwencai_search";
export function meteredEndpoints(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = String(env.VRA_METERED_FETCH_ENDPOINTS ?? "").trim();
  return new Set((raw || METERED_DEFAULT).split(",").map((x) => x.trim()).filter(Boolean));
}

/** 取数额度上限:`VRA_METERED_FETCH_PER_IP_DAILY`(默认 30)/ `VRA_METERED_FETCH_TOTAL_DAILY`(默认 80);0 = 不限。 */
export function meteredLimits(env: NodeJS.ProcessEnv = process.env): AiLimits {
  return { perIp: limitOf(env.VRA_METERED_FETCH_PER_IP_DAILY, 30), total: limitOf(env.VRA_METERED_FETCH_TOTAL_DAILY, 80) };
}

let meteredCounters: DayCounters | null = null;

/** 从当天取数日志重建计数(进程重启不清零)。读不到就当 0,不阻断服务。 */
function meteredCountersFor(dataRoot: string, d: string): DayCounters {
  const key = `${path.resolve(dataRoot)}\u0000metered\u0000${d}`;
  if (meteredCounters && meteredCounters.key === key) return meteredCounters;
  const fresh: DayCounters = { key, byIp: new Map(), total: 0 };
  try {
    const text = fs.readFileSync(meteredFileOf(dataRoot, d), "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { ip?: unknown };
        const ip = typeof row.ip === "string" && row.ip ? row.ip : "-";
        fresh.byIp.set(ip, (fresh.byIp.get(ip) ?? 0) + 1);
        fresh.total += 1;
      } catch { /* 单行坏掉不拖垮重建 */ }
    }
  } catch { /* 当天还没有文件：全新的一天 */ }
  meteredCounters = fresh;
  return fresh;
}

/** 放行前检查:**只说自己的额度,不泄露别人的用量**(与 AI 护栏同一口径)。
 *  没列进 `meteredEndpoints()` 的端点直接放行 —— 这条护栏自己是"白名单"的一部分,
 *  不指望调用方记得先筛一遍(漏筛的后果是把普通端点也限住,那种故障很难看出来)。 */
export function meteredGuard(dataRoot: string, ip: string, endpoint: string, env: NodeJS.ProcessEnv = process.env): GuardVerdict {
  if (!meteredEndpoints(env).has(endpoint)) return { ok: true };
  const limits = meteredLimits(env);
  const c = meteredCountersFor(dataRoot, dayKey());
  if (limits.total > 0 && c.total >= limits.total) {
    return { ok: false, code: 429, error: "fetch_quota_total",
      message: `今天「${endpoint}」的取数已达全站上限(${limits.total} 次;该来源按账号计额度、约 100 次/日),明天自动恢复;本机直连取数不受这条限制。` };
  }
  if (limits.perIp > 0 && (c.byIp.get(ip) ?? 0) >= limits.perIp) {
    return { ok: false, code: 429, error: "fetch_quota_ip",
      message: `本 IP 今天「${endpoint}」的取数已达上限(${limits.perIp} 次),明天自动恢复;请尽量把问题合并成一次查询。` };
  }
  return { ok: true };
}

/** 记一次**真取数**(快照命中不记:它没打到上游、不占额度)。落盘失败只影响统计。 */
export function recordMeteredFetch(dataRoot: string, ip: string, endpoint: string, detail: { cached?: boolean; status?: string } = {}): void {
  const d = dayKey();
  try {
    const c = meteredCountersFor(dataRoot, d);
    c.byIp.set(ip, (c.byIp.get(ip) ?? 0) + 1);
    c.total += 1;
    const file = meteredFileOf(dataRoot, d);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ip, endpoint, status: detail.status ?? "" }) + "\n");
  } catch { /* 统计失败不影响请求 */ }
}

export interface UsageSummary { day: string; total: number; ips: { ip: string; calls: number }[]; byRoute: { route: string; calls: number }[] }

/** 汇总某天用量（给以后的运维入口/测试用；不对外暴露成 HTTP 接口）。 */
export function aiUsageSummary(dataRoot: string, d = dayKey()): UsageSummary {
  const byIp = new Map<string, number>();
  const byRoute = new Map<string, number>();
  let total = 0;
  try {
    const text = fs.readFileSync(fileOf(dataRoot, d), "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { ip?: unknown; route?: unknown };
        const ip = typeof row.ip === "string" && row.ip ? row.ip : "-";
        const route = typeof row.route === "string" && row.route ? row.route : "-";
        byIp.set(ip, (byIp.get(ip) ?? 0) + 1);
        byRoute.set(route, (byRoute.get(route) ?? 0) + 1);
        total += 1;
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 没有这一天 */ }
  const top = (m: Map<string, number>) => [...m.entries()].map(([k, v]) => ({ key: k, calls: v })).sort((a, b) => b.calls - a.calls);
  return {
    day: d, total,
    ips: top(byIp).map((x) => ({ ip: x.key, calls: x.calls })),
    byRoute: top(byRoute).map((x) => ({ route: x.key, calls: x.calls })),
  };
}
