/**
 * 与**我们自己的底座**(Node 编排器)通话的一层。
 *
 * 前端界面与后端通用取数接口之间的协议适配层（原语义接口与通用 `/fetch`
 * 这种一问一答的语义接口)。我们的底座只有一个通用取数入口 `/fetch`(端点 id + 证据信封),
 * 外加台账 / 对话 / 辩论 / 运行。**差异全部收在这一层与 `api.ts` 的映射里**,
 * 上游的页面代码一行不用改。
 *
 * 🔴 **后端鉴权不在这里**:访问底座用的 Bearer token 由 Vite 代理注入,浏览器侧不持有
 *    (见 vite.config.ts)。⚠️ 别把它跟**模型 key** 混为一谈 —— 那是两件事:
 *    底座 token 浏览器永远拿不到;模型 key 是**用户自己的**,存在他自己的 localStorage 里,
 *    随请求发给本机后端、用完即弃(见 llmStore.ts 与「接入 AI」页)。
 */
import { readAiRuntime, type ExecutionMode, type LlmConfig } from "./llmStore.ts";
import type { ImportResult } from "./importPositions.ts";
import type { AdminDashboard } from "./admin.ts";
import type { NotifyOverview } from "./notify.ts";
import type { CalendarResult } from "./calendar.ts";
import type { CandidateResult } from "./candidates.ts";
import type { AbnormalResult } from "./abnormal.ts";
import type { ReviewTiersResult } from "./reviewTiers.ts";
import type { EarningsBriefResult } from "./earningsBrief.ts";
import type { ShareCardResult } from "./shareCard.ts";
import type { VerdictResult } from "./verdicts.ts";
import type { AuditReport, HeadCheck } from "./auditView.ts";
import type { RunCompareResult } from "./runCompareView.ts";
import type { CostMethod, HoldingsView, ImportPreviewRow, MigrationResult, TradeIssue } from "./holdings.ts";
import type { ReportSource, ToolReceipt } from "./chatSources.ts";
import type { UpdateActionName, UpdateInfo } from "./update.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(
    message: string,
    status: number,
    code = "",
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** 一轮对话的最终结果(/chat 的响应体 = /chat/stream 的 done 事件) */
export interface ChatTurnReply {
  session: string;
  reply: string;
  redacted: number;
  duration_ms: number;
  model?: string;
  truncated?: boolean;
  tool_activity?: ToolReceipt[];
  report_sources?: ReportSource[];
  pending_research?: { id: string; symbol: string; company_name?: string; endpoints: string }[];
}

export interface ChatSendExtra {
  history?: { role: "user" | "assistant"; content: string }[];
  model?: string;
  allowTruncated?: boolean;
}

export interface ChatToolMeta {
  target?: string;
  ok?: boolean;
  duration_ms?: number;
}

/** 流式对话的增量回调(2026-11-14)。onDelta 逐段给正文;onThinking/onTool 给过程状态。 */
export interface ChatStreamHandlers {
  onDelta?: (text: string) => void;
  onThinking?: (text: string) => void;
  onTool?: (name: string, state: "start" | "done", meta?: ChatToolMeta) => void;
}

const AGENT_AUTH_ERROR = /401|unauthorized|missing bearer|authentication|not[_ -]?authenticated|token[_ -]?revoked|(?:proxy-)?authorization\s*:|bearer\s+[A-Za-z0-9._~+/=-]{4,}/i;
const AGENT_TRANSPORT_DETAIL = /reconnecting|unexpected status|https?:\/\/|wss?:\/\/|cf-ray|x-(?:request|trace)-id|<\s*!?doctype|<\s*html\b/i;
/** 只有这些由产品自己定义、文案受控的错误码可以把 message 原样展示。其余 Agent 错误默认收口。 */
const SAFE_AGENT_MESSAGE_CODES = new Set([
  "llm_broken", "llm_unavailable",
  "bad_provider", "unknown_provider", "provider_renamed", "missing_base_url", "missing_key", "missing_model", "needs_base_url", "bad_base_url",
  "unsupported_cli", "bad_session", "empty_message", "message_too_long", "bad_message",
  "bad_translation_items", "bad_translation_output", "report_citation_invalid",
  // 探针「有响应但没回填令牌」是可行动的产品文案(换个守结构化输出的模型),不能吞成「连接失败」(Codex r1 P2)
  "probe_bad_output", "bad_probe_request",
  "chat_engine_unsupported", "chat_engine_missing", "chat_capacity", "chat_busy", "chat_cancelled", "timeout",
  "agent_quota", "agent_not_installed", "agent_busy", "agent_timeout", "agent_output_too_large",
  "agent_bad_output", "agent_failed", "agent_empty_output", "agent_cancelled", "agent_start_failed",
  "tool_context_too_large", "bad_agent_output", "guided_output_blocked", "bad_tool_args", "bad_tool",
  "bad_agent_state", "not_found", "tool_failed", "debate_source_changed", "debate_exists", "debate_busy",
  "invalid_task_request", "invalid_task", "invalid_material_resolution", "material_resolution_failed",
  "operation_not_available", "quick_not_eligible", "quick_provider_unsupported", "route_changed", "cancelled",
  "ai_not_configured", "agent_required", "agent_runtime_unsupported", "direct_provider_unsupported", "bad_execution_mode",
  "network_error", "http_error", "redirect", "bad_json", "upstream_error", "empty_choice",
  // 模型 API 拒绝 key / 限流 / 拒绝请求 / 地址跳转:文案是后端 publicApiFailure 写死的,不含上游原文
  "api_key_rejected", "api_rate_limited", "api_request_rejected", "api_redirect",
  // 每日 AI 额度(usage_guard):后端写死,原样显示 —— 别让用户去查一个没坏的连接
  "ai_daily_limit_ip", "ai_daily_limit_total",
  "confirmation_expired", "source_changed",
  // 远程访问模式的页面服务器(desktop/remote-access.ts)给的:链接失效 / 请求来源不对,文案是产品自己写的
  "access_required", "forbidden_origin",
  // 远程访问模式下后台拒绝的两类页面操作(改 WorkBuddy 位置 / 填 IP、localhost 当模型地址),文案是产品自己写的
  "remote_forbidden", "remote_base_url_forbidden",
  "bad_model", "operator_only", "login_required", "user_quota_exceeded", "visitor_quota_exceeded", "admin_env_account",
]);

/**
 * 服务端 / 页面代理**短暂不可用**（重启窗口、上游拒连）时给用户看的话。
 *
 * 🔴 不能说成"AI 没连接成功，去「接入 AI」检查" —— 线上实测（2026-10-15 22:25:57）：一次 API 重启让
 *    面板显示"当前 AI 暂时没有连接成功…"，用户于是去查 AI 接入，而 AI 一直是好的（同一时刻直接打
 *    `/chat` 是 200）。**用户会照着我们说的话去修一个没坏的东西。**
 * 🔴 也别写"本机服务"：公开部署（mive.top）上服务不在用户这台机器上（页面代理的同名文案已按模式分开）。
 */
export const SERVICE_UNAVAILABLE_MESSAGE = "服务端刚才短暂不可用（重启窗口内最常见），等几秒重试即可 —— 与你的 AI 接入无关。";

/**
 * Agent 错误给用户看的唯一出口。引擎原文仍由后端负责诊断，界面只显示可行动提示。
 * 这层也保护旧后端或代理缓存：即使服务端暂时还返回原始 SDK 文本，也不会把地址 / cf-ray 暴露到页面。
 */
export function friendlyAgentError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const code = error instanceof ApiError ? error.code : "";
  const status = error instanceof ApiError ? error.status : 0;
  if (code === "agent_probe_failed") {
    return "当前 AI 状态检测未完成，请重试；若持续失败，请到「接入 AI」检查运行环境。现有登录不会被清除。";
  }
  if (code === "agent_not_ready" || code === "agent_not_authenticated" || AGENT_AUTH_ERROR.test(raw)) {
    return "当前 AI 登录已失效或尚未完成。请先到「接入 AI」重新连接。";
  }
  // 🔴 服务端/代理侧的 5xx（重启窗口、上游拒连）如实说，别把用户赶去「接入 AI」：
  //    2026-10-15 22:25:57 线上实测，一次 API 重启让储能页的面板报"AI 没有连接成功"，而 AI 一直是好的。
  //    `api_unreachable` 是页面代理（vite）在 API 拒连时给的码；nginx 的 502 是 HTML（下面那条
  //    「传输细节」分支认 `<\s*html\b`）—— 两条都要在这里拦下，否则 HTML 502 又会退回"去设置检查"。
  if (code === "api_unreachable" || status >= 500) return SERVICE_UNAVAILABLE_MESSAGE;
  // 429 = 限流 / 今日额度，不是 AI 连接故障。后端 JSON 的文案（api_rate_limited / ai_daily_limit_*）
  // 原样显示；nginx 的 HTML 429（含默认页）给一句可行动的限流提示。
  if (code === "ai_daily_limit_ip" || code === "ai_daily_limit_total" || code === "api_rate_limited" || code === "user_quota_exceeded" || code === "visitor_quota_exceeded" || code === "login_required") return raw;
  if (status === 429) return "AI 接口请求过于频繁或今日额度已用完，请稍后重试 —— 与你的 AI 接入无关。";
  if (AGENT_TRANSPORT_DETAIL.test(raw)) {
    return "当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试。";
  }
  // 网络层被中断(连接被掐断 / 断网):文案是客户端自己写的(不含任何上游原文),原样放行。
  // 🔴 别把它归到上面那句"去设置检查"—— 长回合被中间设备掐断时,用户的 AI 配置完全没问题。
  if (code === "network_interrupted") return raw;
  if (SAFE_AGENT_MESSAGE_CODES.has(code)) return raw;
  if (code === "bad_llm" || code === "bad_template") {
    return "当前 AI 配置无法使用。请到「接入 AI」检查模型与连接配置后重试。";
  }
  return "当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试。";
}

const isAgentPath = (path: string): boolean =>
  path === "/chat" || path.startsWith("/chat/") || path.startsWith("/tasks") || path === "/research" || path.startsWith("/debate") ||
  path === "/import" || path === "/llm-probe" || path === "/translate-headlines" || path.startsWith("/guided-tool/");

export type TaskMode = "auto" | "quick" | "deep";
export type TaskRouteTarget = "deterministic" | "quick" | "deep";

export interface ResearchTaskRequest {
  schemaVersion: 1;
  id: string;
  kind: "locate_passages" | "deep_research";
  requestedMode: TaskMode;
  objective: string;
  evidenceScope: "existing" | "open_discovery";
  workflow: "single_step" | "multi_step";
  inputRefs: { kind: "report" | "entity"; id: string }[];
  outputFormat: "text" | "document";
  operation: null;
}

export interface TaskRouteDecision {
  target: TaskRouteTarget;
  requestedMode: TaskMode;
  executionMode: ExecutionMode;
  runtimeFingerprint: string;
  reasonCode: string;
  reason: string;
  routeFingerprint: string;
  materialState: "not_needed" | "ready" | "partial" | "missing";
}

export interface UnifiedTaskEvent {
  runId: string;
  taskId: string;
  sequence: number;
  type: "started" | "progress" | "artifact" | "completed" | "failed";
  payload?: Record<string, unknown>;
}

export interface UnifiedTaskResult {
  status: "routed" | "running" | "completed" | "failed";
  executionAvailable: boolean;
  route: TaskRouteDecision;
  events: UnifiedTaskEvent[];
}

/** 一条证据。所有端点的 evidence 元素都是这个形状,所以一套读法能服务全部端点。 */
export interface Evidence {
  id: string;
  symbol: string;
  market: string;
  field: string;
  value: number | string | null;
  unit: string;
  currency: string;
  period: string;
  as_of: string;
  source: string;
  endpoint: string;
  fetched_at: string;
  adjustment: string;
  raw_ref: string | null;
  note?: string;
  record_key?: string;
}

export type TripwireOperator = "gte" | "lte" | "chg_gte" | "chg_lte";
export type TripwireKind = "stock" | "futures";
export interface TripwireRule {
  id: string;
  symbol: string;
  name: string;
  kind: TripwireKind;
  op: TripwireOperator;
  threshold: number;
  note: string;
  enabled: boolean;
  created_at: string;
  last_triggered_at?: string | null;
  last_value?: number | null;
}
export interface TripwiresViewResult {
  rules: TripwireRule[];
  cooldown_hours: number;
  max_rules: number;
}
export interface TripwireEvalHit {
  id: string;
  symbol: string;
  name: string;
  detail: string;
  note: string;
}

export interface Envelope {
  script: string;
  symbol: string;
  market: string;
  /** ok / partial / failed —— **partial 不是失败**,是"拿到一部分",要照实用而不是当空 */
  status: string;
  fetched_at: string;
  primary_source: string | null;
  used_sources: string[];
  evidence: Evidence[];
  extra?: Record<string, unknown>;
  errors: unknown[];
  missing: unknown[];
}

export interface FetchResult {
  envelope: Envelope;
  duration_ms: number;
  cached: boolean;
  fetched_at: string;
}

export type GuidedToolReply =
  | { status: "needs_input"; message: string }
  | {
      status: "complete"; message: string; title: string; question: string;
      hypothesis: string; logic: string[]; report: string; tool_result: unknown;
    };

/** 页面发出的 AI 请求一律让 AI 可以联网、取数、计算（agent）；没有「只凭模型自己回答」的模式 */
function requestRuntime(llm?: unknown): { llm: unknown; executionMode: ExecutionMode } {
  const r = readAiRuntime();
  if (llm !== undefined) return { llm, executionMode: "agent" };
  if (r.status === "broken") {
    throw new ApiError("本机存的模型配置读不懂了 —— 请到「接入 AI」重新选一次", 400, "llm_broken");
  }
  if (r.status === "unavailable") {
    throw new ApiError("浏览器不让读本地存储（隐私模式？）—— 「接入 AI」的配置这一轮用不了", 400, "llm_unavailable");
  }
  if (r.status === "none" || !r.config) {
    // 公开部署:本浏览器没存自己的配置 = 用**服务端的后台默认来源**(部署者在服务器上配好,密钥不进浏览器)。
    // 不带 llm 字段发给后端,后端就会走默认;服务端没配时由后端返回可行动的错误,不在这里拦。
    return { llm: undefined, executionMode: "agent" };
  }
  return { llm: r.config.source, executionMode: "agent" };
}

/**
 * 基础读接口的**短缓存 + 并发去重**。
 *
 * 🔴 起因(实测):侧栏徽标、通知钩子、版本横幅、服务端 AI 状态各自在挂载时拉一次,
 *    同一页里 `/notify` 能打三次、`/ledger` 打两次 —— 每次都是一个跨境往返(~90-200ms)。
 *    同一份数据在一屏里重复拉纯属浪费,来回切页面又要再拉一遍,页面自然显得慢。
 * 🔴 只缓存**只读、且晚 60 秒看到也无所谓**的少数路径(白名单),而且只有不带 body 的请求才走缓存:
 *    运行状态/研究进度/对话/取数这些都不在这里,它们要的是"此刻"。
 * 🟢 60 秒内直接回缓存;并发的相同请求共用同一次网络调用;命中时返回深拷贝,调用方改不动缓存。
 * ⚠️ 去重的请求不再绑定调用方的 AbortSignal(共用一次网络调用),这几个都是几十毫秒的小请求,
 *    组件卸载时放弃等待即可 —— 取消语义留给真正需要取消的那些路径。
 */
const READ_CACHE_TTL_MS = 60_000;
const READ_CACHE_PATHS = ["/ledger", "/notify", "/product", "/update", "/view/holdings"];
const readCache = new Map<string, { at: number; body: unknown }>();
const readFlights = new Map<string, Promise<unknown>>();

// 持仓仅合并同时在途的读取，不缓存金额；通知短缓存 15 秒，其余保持 60 秒。
function readTtl(path: string): number {
  const base = path.split("?")[0];
  return base === "/view/holdings" ? 0 : base === "/notify" ? 15_000 : READ_CACHE_TTL_MS;
}

/**
 * 只读缓存的**代次**:写操作失败不了它,写完要立刻看得见。
 *
 * 🔴 为什么要这个(2026-10-16 全站全检):这层 60 秒缓存原来**没有任何失效** —— 应用启动时
 *    `hydrateWatch()` 会把 `/ledger` 写进缓存,此后 60 秒内"新增自选 → 立刻重读"拿到的还是旧快照:
 *    缓存里没有刚加的代码,紧接着在自选页保存整表就会按差集**把它删掉**(或重复写一条);
 *    删「清仓记录」后重读仍显示那条,看起来像删除失败。单测用假 ledger 绕过 `call()`,所以一直没被逮到。
 * 🟢 语义:写成功后 `invalidateReadCache(...)` 把相关路径踢出缓存,并把代次 +1。
 *    **在途**的请求回来时若代次变了,就不许它把旧快照写回缓存(否则刚失效完又被盖回去)。
 */
let readEpoch = 0;
function invalidateReadCache(...paths: string[]): void {
  readEpoch += 1;
  for (const p of paths) {
    for (const key of readCache.keys()) if (key === p || key.startsWith(`${p}?`)) readCache.delete(key);
    for (const key of readFlights.keys()) if (key === p || key.startsWith(`${p}?`)) readFlights.delete(key);
  }
}

export function resetBackendUserCache(): void {
  invalidateReadCache("/ledger", "/notify", "/view/holdings", "/product");
}

/**
 * 页面查询(`/page/*`)的缓存。与上面的短缓存是**两套不同判据**,不要混:
 *
 * 🔴 后端每次请求都会重算一屏(十几个块,冷路径 15-60 秒)。同一屏在几分钟内重复打开
 *    (切走再切回、多个组件各自要一次)时,期望的是**立刻看到同一屏**,而不是再等一遍取数。
 * 🔴 但它**不能按"请求时刻"计时**:这一屏里的块各自有业务日,服务端只把每块的 `fetched_at`
 *    与最旧的 `oldest_fetched_at` 带回来。判据必须落在**数据本身多旧**上 ——
 *    否则"昨天 23:59 缓存的那一屏"在 00:01 依然被当成新的,跨交易日会看到错的一屏。
 * 🟢 复用窗口内直接回缓存;刷新按钮(refresh: true)一律穿透(它要的是"现在重新取")。
 * 🟢 超过硬上限的一律重新取:即使数据自报很新,也不让一屏在浏览器里活过 10 分钟。
 */
const PAGE_CACHE_REUSE_MS = 300_000; // 数据最旧不超过 5 分钟才复用
const PAGE_CACHE_HARD_MS = 600_000; // 无论自报多新,10 分钟后重新取(交易日/时段会翻页)
const pageCache = new Map<string, { at: number; body: unknown }>();
const pageFlights = new Map<string, Promise<unknown>>();

function pageCacheKey(path: string, init?: RequestInit): string | null {
  if (!path.startsWith("/page/")) return null;
  if ((init?.method ?? "GET").toUpperCase() !== "POST") return null;
  const body = typeof init?.body === "string" ? init.body : "";
  // 用户点了刷新:穿透缓存(不读也不写),让"刷新"就是真的重新取
  if (body.includes("\"refresh\":true")) return null;
  return `${path}|${body}`;
}

/**
 * 只缓存**没有缺失块**的页面。有 failed / missing 块的一屏是"当时取不到"的快照,
 * 缓存它会让用户在上游恢复后仍然看到那几个空块(实测踩过:维护后 4 个块被旧缓存+服务端
 * 失败记忆双重锁住)。缺块的页面照常显示,只是不进缓存 —— 下次打开重新取。
 */
export function pageCacheable(body: unknown): boolean {
  const blocks = (body as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks) || blocks.length === 0) return false;
  return blocks.every((b) => {
    const st = (b as { status?: unknown } | null)?.status;
    return st !== "failed" && st !== "missing";
  });
}

/** 缓存里那一屏还够不够新:以数据自报的最旧时间戳为准(见上面的理由)。导出仅为测试。 */
export function pageCacheFresh(entry: { at: number; body: unknown } | undefined, now: number): boolean {
  if (!entry) return false;
  if (now - entry.at > PAGE_CACHE_HARD_MS) return false;
  const oldest = (entry.body as { oldest_fetched_at?: unknown } | null)?.oldest_fetched_at;
  if (typeof oldest !== "string" || !oldest) return false; // 没有时间戳就不敢复用
  const t = Date.parse(oldest);
  if (Number.isNaN(t)) return false;
  return now - t <= PAGE_CACHE_REUSE_MS;
}

function cacheableRead(path: string, init?: RequestInit): boolean {
  if (init?.body !== undefined) return false;
  if (init?.method !== undefined && init.method.toUpperCase() !== "GET") return false;
  // 强制最新的差集写入与可取消的调用不共享缓存/AbortSignal。
  if (init?.cache === "no-store" || init?.signal || init?.headers) return false;
  return READ_CACHE_PATHS.some((p) => path === p || path.startsWith(`${p}?`));
}

/**
 * 部署窗口的短暂重试。
 *
 * 🔴 起因(实测):重启 API 的几秒里代理会如实回 502(ECONNREFUSED),而一屏要打十几个端点 ——
 *    撞上窗口就成片"取不到数据",用户只需要多等一两秒。2026-10-15 线上有真实用户撞过
 *    (nginx 日志 15:56:55 一次性 17 个 502,全部落在 API 重启的那一秒)。
 * 🔴 只对**只读**请求重试:GET 一律安全;POST 只认读路径(/fetch 取数 / /page 一屏 / /view 视图)。
 *    /tasks /chat /research /debate /import **绝不重试** —— 重发会重复消耗模型额度、重复排队。
 * 🔴 只对"看起来是重启"的失败重试:502/503/504 与网络层错误;400/401/403/429 是真实答复,重试没意义。
 * 测试可以改这个对象(注入立即返回的 sleep,避免测试真的等秒级)。
 */
export const fetchRetryPolicy = {
  attempts: 5,
  delayMs: 700,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};
const RETRY_STATUS = new Set([502, 503, 504]);
const RETRY_POST_PATHS = [/^\/fetch$/, /^\/page\//, /^\/view\//];

/**
 * **对话类**路径（用户在等一个回答）。
 *
 * 🔴 它们**可以**重发的唯一情形是"请求根本没到 API"：后端的业务错误一律 400、内部崩溃是 500
 *    `{error:"internal"}`（见 `api.ts` 的说明），所以 **502/503 只可能来自页面进程或 nginx** ——
 *    这一轮回合没开始过，重发不会重复消耗模型额度、不会重复排队。
 * 🔴 **504 不算**：它可能是 API 正在跑一个长回合、由 nginx 超时后回给页面（900 秒），那时那头可能已经跑过了。
 * 🔴 网络层异常（fetch 直接抛）同样不重发：长回合被中间设备掐断就是那个形状（实测过 499），
 *    一重发就可能变成"同一轮跑两遍"。
 * 🔴 起因（2026-10-15 深夜实测）：这台机器 4 小时内被部署重启 18 次，用户几乎每次都撞上 1-3 秒的
 *    502 窗口，看到的是"服务端短暂不可用"（文案已改对）；只读路径早就重试，对话路径当时是"绝不重试"，
 *    于是用户点一次就失败一次。窗口只有一两秒，等一等再发就好。
 */
const TALK_PATHS = [/^\/chat$/, /^\/chat\/stream$/, /^\/translate-headlines$/, /^\/guided-tool\//, /^\/llm-probe$/];
const TALK_RETRY_STATUS = new Set([502, 503]);
/** 对话类的重发预算比只读小得多（用户在等）：3 次 × 1.2 秒 ≈ 2.4 秒，正好盖住 systemd 重启窗口（实测 1-3 秒） */
export const talkRetryPolicy = { attempts: 3, delayMs: 1200 };
const isTalkPath = (path: string): boolean => TALK_PATHS.some((re) => re.test(path));

/** 这次请求失败后能不能安全重发:只读路径才认(见 fetchRetryPolicy 的说明) */
function retryableRequest(path: string, init?: RequestInit): boolean {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "GET") return true;
  if (method !== "POST") return false;
  return RETRY_POST_PATHS.some((re) => re.test(path));
}

/**
 * 启动脚本(public/boot-ledger.js)**已经替我们发出的**那次自选台账请求。
 *
 * 🔴 为什么要有它(2026-10-31 线上追踪):挂载必须等 `/api/ledger`,而请求要等主 JS 解析完
 *    才发;LCP 元素就在挂载之后。把同一个请求提前到页面解析阶段发,能省掉一整个跨境往返,
 *    又不改变「读不到台账不挂载」的语义。
 * 🟢 只认**完全一致**的 GET 地址,并且只消费一次;预取失败时返回 null,调用方照常取数。
 */
function takeBootLedger(path: string, init?: RequestInit): Promise<Response> | null {
  if ((init?.method ?? "GET").toUpperCase() !== "GET") return null;
  const w = globalThis as typeof globalThis & {
    __vraBootLedger?: { url?: unknown; response?: unknown };
  };
  const pre = w.__vraBootLedger;
  if (!pre || pre.url !== `/api${path}`) return null;
  const p = pre.response as Promise<Response> | undefined;
  if (!p || typeof (p as { then?: unknown }).then !== "function") return null;
  delete w.__vraBootLedger;
  return p;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const pageKey = pageCacheKey(path, init);
  if (pageKey) {
    const hit = pageCache.get(pageKey);
    if (pageCacheFresh(hit, Date.now())) return structuredClone(hit!.body) as T;
    const flying = pageFlights.get(pageKey);
    if (flying) return flying as Promise<T>;
  }
  const cacheable = cacheableRead(path, init);
  const epochAtStart = readEpoch;   // 这次请求开始时的代次:回来时代次变了就不许写缓存(见 invalidateReadCache)
  if (cacheable) {
    const hit = readCache.get(path);
    if (hit && Date.now() - hit.at < readTtl(path)) return structuredClone(hit.body) as T;
    const flying = readFlights.get(path);
    if (flying) return structuredClone(await flying) as T;
  }
  // 启动预取只可能命中自选台账这一条；拿到响应就省掉这一次网络。失败则忽略，下面照常取。
  const boot = takeBootLedger(path, init);
  let preloaded: Response | null = null;
  if (boot) {
    try { preloaded = await boot; } catch { preloaded = null; }
  }
  const task = (async (): Promise<T> => {
  const agentPath = isAgentPath(path);
  const canRetry = retryableRequest(path, init);
  const talkPath = !canRetry && isTalkPath(path);
  let res: Response;
  for (let attempt = 1; ; attempt++) {
  try {
    if (preloaded) {
      res = preloaded;   // 只用于第一次尝试；若它是 5xx，重试时再走真实 fetch
      preloaded = null;
    } else {
      res = await fetch(`/api${path}`, {
        ...init,
        headers: {
          Accept: "application/json",
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...init?.headers,
        },
      });
    }
  } catch (e) {
    // 用户取消/切换模式不是连接故障，保留 AbortError 给界面识别。
    init?.signal?.throwIfAborted();
    // 部署重启的那几秒里连接会失败(实测重启窗口 1-3 秒):只读请求等一下重发,别让用户看到成片"取不到"
    if (canRetry && attempt < fetchRetryPolicy.attempts) {
      await fetchRetryPolicy.sleep(fetchRetryPolicy.delayMs);
      continue;
    }
    // fetch 只在网络层失败时抛。这里不能静默成空数据,否则页面把"连不上"渲染成"没有数据"
    if (agentPath) {
      // 🔴 网络层中断 ≠ "AI 没配好"。长回合(复杂问题会跑几十秒到一两分钟)最容易被中间设备
      //    掐断(VPN / 代理 / 移动网络切换);线上实测出现过 499 中断,而界面把用户赶去
      //    「接入 AI」设置页白折腾 —— 那句话只在配置真有问题时才对。这里如实说是被中断。
      throw new ApiError("请求被中断了（网络波动或切换页面时常见）。本轮没有完成，请重试。", 0, "network_interrupted");
    }
    throw new ApiError(`连接不到编排器 API:${e instanceof Error ? e.message : String(e)}`, 0, "network");
  }
  // 502/503/504 = 页面进程如实转达"API 连不上"(重启窗口最常见):重试到底再交给下面如实报错
  // 对话类只认 502/503（"没到 API"的证据），预算也小得多 —— 见 TALK_PATHS 的说明
  const retryStatus = canRetry
    ? RETRY_STATUS.has(res.status)
    : talkPath && TALK_RETRY_STATUS.has(res.status);
  const retryBudget = canRetry ? fetchRetryPolicy.attempts : talkRetryPolicy.attempts;
  if (attempt < retryBudget && retryStatus) {
    await fetchRetryPolicy.sleep(canRetry ? fetchRetryPolicy.delayMs : talkRetryPolicy.delayMs);
    continue;
  }
  break;
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // 代理错误页是 HTML,直接 res.json() 会炸在 "Unexpected token <",把真正原因埋掉
    if (agentPath) {
      // 5xx 是"服务端/代理挂了"的答复,不是 AI 配置的问题 —— 别把用户赶去设置页
      if (res.status >= 500) throw new ApiError(SERVICE_UNAVAILABLE_MESSAGE, res.status, "api_unreachable");
      throw new ApiError("当前 AI 暂时没有连接成功。请到「接入 AI」检查当前连接后重试。", res.status, "bad_response");
    }
    throw new ApiError(`返回不是 JSON:${text.slice(0, 120)}`, res.status, "bad_response");
  }
  // 后端长任务在心跳模式下已经先发过 200；真正的业务错误用这个专用标记回传，
  // 不能把 `{error}` 当作成功对象继续往下走。
  if (body && typeof body === "object" && (body as { __vra_transport_error?: unknown }).__vra_transport_error === true) {
    const b = body as { error?: string; message?: string };
    throw new ApiError(b.message ?? b.error ?? "长任务执行失败", 200, b.error ?? "upstream_error");
  }
  if (!res.ok) {
    const b = body as { error?: string; message?: string } | null;
    const code = b?.error ?? String(res.status);
    const raw = b?.message ?? b?.error ?? `HTTP ${res.status}`;
    const message = agentPath ? friendlyAgentError(new ApiError(raw, res.status, code)) : raw;
    throw new ApiError(message, res.status, code === "turn_failed" && AGENT_AUTH_ERROR.test(raw) ? "agent_not_ready" : code);
  }
  if (cacheable && readTtl(path) > 0 && epochAtStart === readEpoch) readCache.set(path, { at: Date.now(), body });
  // 页面查询:只在"这一屏真有数据"时入缓存 —— failed 的一屏不缓存,否则用户点刷新前
  // 会一直看到那份"取不到"的空屏(oldest_fetched_at 为 null 的也被 pageCacheFresh 挡住)。
  if (pageKey && pageCacheable(body)) pageCache.set(pageKey, { at: Date.now(), body });
  return body as T;
  })();
  if (cacheable) {
    readFlights.set(path, task);
    const clearFlight = () => { if (readFlights.get(path) === task) readFlights.delete(path); };
    void task.then(clearFlight, clearFlight);
  }
  if (pageKey) {
    pageFlights.set(pageKey, task);
    void task.then(() => pageFlights.delete(pageKey), () => pageFlights.delete(pageKey));
  }
  return cacheable ? structuredClone(await task) : task;
}

async function ensureSelectedLocalAgentReady(llm: unknown, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!llm || typeof llm !== "object" || Array.isArray(llm)) return;
  const provider = String((llm as { provider?: unknown }).provider ?? "");
  // 只预检**已经有真实适配器**的三种订阅。未知 cli-* 必须交给后端返回 unsupported_cli，
  // 不能在这里误报成“没登录”，否则坏配置会被掩盖。
  if (provider !== "cli-codex" && provider !== "cli-claude" && provider !== "cli-codebuddy") return;
  const status = (await call<LocalAgentStatus[]>(`/local-agents?provider=${encodeURIComponent(provider)}`, { signal })).find((x) => x.provider === provider);
  if (status?.available) return;
  const name = status?.name ?? (provider === "cli-codex" ? "Codex" : "本地 Agent");
  const message = status?.status === "not_installed"
    ? `当前选择的 ${name} 尚未安装。请先到「接入 AI」完成连接。`
    : !status || status.status === 'probe_failed'
      ? '当前 AI 状态检测未完成，请重试；若持续失败，请到「接入 AI」检查运行环境。现有登录不会被清除。'
      : "当前 AI 登录已失效或尚未完成。请先到「接入 AI」重新连接。";
  const code = status?.status === "not_installed" ? "agent_not_installed"
    : !status || status.status === "probe_failed" ? "agent_probe_failed" : "agent_not_ready";
  throw new ApiError(message, 409, code);
}

export const backend = {
  importPositions: (files: { name: string; content_base64: string }[], signal?: AbortSignal) => {
    const runtime = requestRuntime();
    return call<ImportResult>("/import", { method: "POST", signal,
      body: JSON.stringify({ kind: "position", files, llm: runtime.llm, executionMode: runtime.executionMode }) });
  },
  health: () => call<{ ok: boolean; version: string }>("/health"),
  /** 管理员后台数据面板：服务端另有一道管理员 cookie 闸门，匿名访问会拿到 403。 */
  adminDashboard: (days = 7) => call<AdminDashboard>(`/admin/dashboard?days=${Math.max(1, Math.min(30, Math.floor(days)))}`),
  product: () => call<ProductInfo>("/product"),
  /** 新版提示:到点了后端才去 GitHub 查(每天一次,没查成隔一小时再试);关掉后不联网 */
  update: () => call<UpdateInfo>("/update"),
  updateAct: async (action: UpdateActionName, version?: string) => {
    const r = await call<UpdateInfo>("/update", {
      method: "POST", body: JSON.stringify(version === undefined ? { action } : { action, version }),
    });
    invalidateReadCache("/update");        // 「新版提示」是缓存过的:改完开关立刻要看到新状态
    return r;
  },
  localAgents: () => call<LocalAgentStatus[]>("/local-agents"),
  /** WorkBuddy 装在自动检测找不到的位置时手动指定(#50);null = 恢复自动检测。返回重新检测后的状态 */
  setCodeBuddyPath: (path: string | null) => call<LocalAgentStatus>("/local-agents/codebuddy/path", {
    method: "POST", body: JSON.stringify({ path }),
  }),
  /** SEC 联系方式(选填):只回来源和打码后的样子 */
  secContact: () => call<SecContactStatus>("/settings/sec-contact"),
  /** 保存「英文姓名 邮箱」;null = 清除(美股业绩日期回到东财) */
  setSecContact: async (contact: string | null) => {
    const r = await call<SecContactStatus>("/settings/sec-contact", {
      method: "POST", body: JSON.stringify({ contact }),
    });
    invalidateReadCache("/product");       // /product 里带"key 在不在 / 配置有没有错",保存后要重读
    return r;
  },
  reports: () => call<{
    id: string; name: string; size: number; ext: string; ts: number; uploaded_at: string;
    chars: number; pages: number | null; truncated: boolean; symbols: string[];
  }[]>("/reports"),
  reportUpload: (name: string, content: string) => call<{
    id: string; name: string; size: number; ext: string; ts: number; uploaded_at: string;
    chars: number; pages: number | null; truncated: boolean; symbols: string[];
  }>("/reports", { method: "POST", body: JSON.stringify({ name, content }) }),
  reportDelete: (id: string) => call<{ removed: boolean }>(`/reports/${encodeURIComponent(id)}/delete`, {
    method: "POST", body: JSON.stringify({ id }),
  }),
  reportPreview: (id: string) => call<{ report: { id: string; name: string }; text: string; truncated: boolean }>(`/reports/${encodeURIComponent(id)}/preview`),

  /** 只做内部路由；后端把 AI 来源做成不可逆指纹，执行时换源必须重新路由。 */
  routeTask: (task: ResearchTaskRequest, signal?: AbortSignal) => {
    const runtime = requestRuntime();
    return call<UnifiedTaskResult>("/tasks", {
      method: "POST", body: JSON.stringify({ task, execute: false, executionMode: runtime.executionMode, llm: runtime.llm }), signal,
    });
  },

  /** 执行已由同一高层任务描述过的任务。 */
  runTask: (task: ResearchTaskRequest, expectedRouteFingerprint: string, signal?: AbortSignal, llm?: unknown) => {
    const runtime = requestRuntime(llm);
    return call<UnifiedTaskResult>("/tasks", {
      method: "POST",
      body: JSON.stringify({ task, execute: true, expectedRouteFingerprint, executionMode: runtime.executionMode, llm: runtime.llm }),
      signal,
    });
  },

  resumeTask: (runId: string, routeFingerprint: string, signal?: AbortSignal) =>
    call<{ status: "running" | "completed" | "failed"; events: UnifiedTaskEvent[] }>("/tasks/resume", {
      method: "POST", body: JSON.stringify({ runId, routeFingerprint }), signal,
    }),

  /**
   * 取一个端点。**默认读上次的快照**(见 service.fetchEndpoint):
   * 打开页面不重跑上游,真取数只发生在用户点刷新时。
   *
   * `archive: true` = **读存档**(`useArchiveThenRefresh` 的第一次读):盘上存着的那一份就给我,
   * 哪怕已经超出端点的时效上限 —— 调用方负责标出它多旧、并立刻在后台真取一次换掉。
   * 不给这个标记时仍按时效上限判(超了就等于没有,去真取)。
   */
  fetch: (endpoint: string, opts: { symbol?: string; args?: Record<string, unknown>; refresh?: boolean; archive?: boolean } = {}) =>
    call<FetchResult>("/fetch", {
      method: "POST",
      body: JSON.stringify({
        endpoint,
        ...(opts.symbol ? { symbol: opts.symbol } : {}),
        ...(opts.args ? { args: opts.args } : {}),
        ...(opts.refresh ? { refresh: true } : {}),
        ...(opts.archive ? { archive: true } : {}),
      }),
    }),

  ledger: (opts: { kinds?: string[]; metadata?: boolean; fresh?: boolean } = {}) =>
    call<{
      kinds: Record<string, { label: string; properties: Record<string, unknown>; required: string[] }>;
      labels: { fields: Record<string, string>; enums: Record<string, string> };
      records: Record<string, LedgerRecord[]>;
      issues: Record<string, { id: string; why: string }[]>;
    }>(`/ledger${opts.kinds || opts.metadata === false ? `?${new URLSearchParams({
      ...(opts.kinds ? { kinds: [...new Set(opts.kinds)].sort().join(",") } : {}),
      ...(opts.metadata === false ? { meta: "0" } : {}),
    })}` : ""}`, opts.fresh ? { cache: "no-store" } : undefined),
  ledgerSave: async (kind: string, record: Record<string, unknown>) => {
    const r = await call<LedgerRecord>(`/ledger/${encodeURIComponent(kind)}`, { method: "POST", body: JSON.stringify(record) });
    invalidateReadCache("/ledger");
    invalidateReadCache("/view/holdings");
    return r;
  },
  ledgerDelete: async (kind: string, id: string) => {
    const r = await call<{ removed: boolean }>(`/ledger/${encodeURIComponent(kind)}/delete`, { method: "POST", body: JSON.stringify({ id }) });
    invalidateReadCache("/ledger");
    invalidateReadCache("/view/holdings");
    return r;
  },

  /** 研究对比:同一家公司几次研究的过程指标并排(只读,最多 8 次) */
  runCompare: (runId: string) => call<RunCompareResult>(`/runs/${encodeURIComponent(runId)}/compare`),

  /** 防篡改登记簿:核对只读;补登(changed / missing 要用户明确确认才带);拿以前保存的链头来比 */
  auditVerify: () => call<AuditReport>("/audit"),
  auditRegister: (opts: { changed?: boolean; missing?: boolean } = {}) =>
    call<{ added: number; report: AuditReport }>("/audit/register", { method: "POST", body: JSON.stringify(opts) }),
  auditCheckHead: (head: string) =>
    call<HeadCheck>("/audit/check-head", { method: "POST", body: JSON.stringify({ head }) }),

  /** 定时提醒:设置、任务、收件箱一次取全(机器人地址已打码) */
  notify: () => call<NotifyOverview>("/notify"),
  /** 写操作:settings / webhooks/add|update|remove / jobs/run / inbox/read|clear,都回新的全貌 */
  notifyAction: async (action: string, body: Record<string, unknown>) => {
    const r = await call<NotifyOverview>(`/notify/${action}`, { method: "POST", body: JSON.stringify(body) });
    invalidateReadCache("/notify");
    return r;
  },
  /** 发送测试:返回这个渠道发没发出去,失败原因已去掉地址和密钥 */
  notifyTest: (channel: string) =>
    call<{ channel: string; ok: boolean; error?: string }>("/notify/test", { method: "POST", body: JSON.stringify({ channel }) }),

  /** 事件日历:自选和持仓的公司事件 + 台账日子 + 宏观;refresh=true 不用缓存 */
  calendar: (opts: { days?: number; refresh?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (opts.days) q.set("days", String(opts.days));
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return call<CalendarResult>(`/view/calendar${qs ? `?${qs}` : ""}`);
  },
  /** 候选池:查询串由 candidateQuery 拼好(范围、各指标区间、排除项、是否重新取) */
  candidates: (query: string) => call<CandidateResult>(`/view/candidates?${query}`),
  /** 判据回看:到期没判的(带写下以来的公告)、校准表、最近判过的 */
  verdicts: (opts: { refresh?: boolean } = {}) => call<VerdictResult>(`/view/verdicts${opts.refresh ? "?refresh=1" : ""}`),
  /** 异动接近度:后端读台账里的自选,按交易所规则推算;refresh=true 不用缓存 */
  abnormal: (opts: { refresh?: boolean } = {}) => call<AbnormalResult>(`/view/abnormal${opts.refresh ? "?refresh=1" : ""}`),
  /** 涨停分档:复盘那天(业务日)的涨停股按行业分档;refresh=true 当天的池不用缓存 */
  reviewTiers: (opts: { date: string; refresh?: boolean }) =>
    call<ReviewTiersResult>(`/view/review_tiers?date=${encodeURIComponent(opts.date)}${opts.refresh ? "&refresh=1" : ""}`),
  /** 财报前瞻与复盘:A 股 6 位代码 / 港股 / 美股代码;refresh=true 全部重取 */
  earningsBrief: (opts: { symbol: string; refresh?: boolean }) =>
    call<EarningsBriefResult>(`/view/earnings_brief?symbol=${encodeURIComponent(opts.symbol)}${opts.refresh ? "&refresh=1" : ""}`),
  /** 研究分享卡:报告通过最终校验后才有;只含事实原值、数量、缺口 */
  shareCard: (runId: string) => call<ShareCardResult>(`/view/share_card?run_id=${encodeURIComponent(runId)}`),
  /** 持仓:交易流水按成本法重放的结果 + 还没迁移的旧持有记录(行情由 api.ts 另取) */
  holdings: (method: CostMethod) => call<HoldingsView>(`/view/holdings?method=${encodeURIComponent(method)}`),
  /** 持仓写动作:migrate = 旧持有记录转成期初流水;adopt / discard = 用户处理冲突的那条。都先备份 */
  holdingsAct: async (body: { action: "migrate" | "adopt" | "discard"; id?: string; method: CostMethod }) => {
    const r = await call<{ result: MigrationResult; view: HoldingsView }>("/view/holdings", { method: "POST", body: JSON.stringify(body) });
    invalidateReadCache("/ledger");
    invalidateReadCache("/view/holdings");
    return r;
  },
  /** 从表格导入前预览(不写):每行数据对不对、是否和已记的一样、按勾选写进去后会不会算不了 */
  holdingsImportPreview: (rows: Record<string, unknown>[], selected?: boolean[], signal?: AbortSignal) =>
    call<{ preview: ImportPreviewRow[]; existing_issues?: TradeIssue[] }>("/view/holdings", { method: "POST", body: JSON.stringify({ action: "import_preview", rows, selected }), signal }),
  /** 把这些行一次写进台账:要么全写、要么全不写;先备份 */
  holdingsImport: async (rows: Record<string, unknown>[], method: CostMethod) => {
    const r = await call<{ imported: { backup: string; imported: number; ids: string[] }; view: HoldingsView }>("/view/holdings", { method: "POST", body: JSON.stringify({ action: "import", rows, method }) });
    invalidateReadCache("/ledger");
    invalidateReadCache("/view/holdings");
    return r;
  },
  /** 收益率:服务端读台账流水、取历史日线逐日估值(慢,持仓多时十几秒);结果交给 perfView.parsePerf */
  holdingsPerf: (signal?: AbortSignal) => call<unknown>("/view/holdings_perf", { signal }),
  tripwires: () => call<TripwiresViewResult>("/view/tripwires"),
  tripwiresAct: (body: Record<string, unknown>) =>
    call<TripwiresViewResult & { checked?: number; triggered?: TripwireEvalHit[]; warnings?: string[]; evaluated_at?: string }>(
      "/view/tripwires",
      { method: "POST", body: JSON.stringify(body) },
    ),

  /**
   * 一轮对话。
   * ⚠️ `session` **必须按页面分开传**：后端按 session 维护线程，而前端只发最后一句 ——
   *    全站共用 "default" 的话，后端那条线程会把所有页面的对话串成一段，
   *    而界面上每页各自干净，这种不一致从界面上完全看不出来。
   */
  /**
   * 一轮对话。`llm` = 用户自己在「接入 AI」里配的那一份；不给则读取全局 AI 来源。
   * 🔴 key 随请求发给**本机**后端，用完即弃：不写配置文件、不进日志、不入账本。
   */
  chat: async (
    message: string,
    session = "default",
    signal?: AbortSignal,
    llm?: unknown,
    thinking?: "on" | "off",
    extra?: ChatSendExtra,
  ) => {
    const runtime = requestRuntime(llm);
    await ensureSelectedLocalAgentReady(runtime.llm, signal);
    signal?.throwIfAborted();
    return await call<ChatTurnReply>("/chat", {
      method: "POST",
      body: JSON.stringify({
        session, message, executionMode: runtime.executionMode, llm: runtime.llm,
        ...(thinking ? { thinking } : {}),
        ...(extra?.history?.length ? { history: extra.history } : {}),
        ...(extra?.model && runtime.llm === undefined ? { model: extra.model } : {}),
        ...(extra?.allowTruncated ? { allowTruncated: true } : {}),
      }),
      signal,
    });
  },

  /**
   * 一轮**流式**对话(2026-11-14):走 /chat/stream 的 SSE,正文增量经 handlers.onDelta 逐段给出,
   * 思考与工具进度经 onThinking / onTool 给出;返回值与 chat() 完全同形(done 事件里的最终结果,
   * 已过服务端 gate —— 界面在 done 时用它整体替换流式缓冲,保证最终显示的是核对后的那份)。
   *
   * 🔴 重试口径与 TALK_PATHS 一致:只在"请求根本没到 API"(502/503)时重发;
   *    流已经开始后断掉不重发 —— 那头可能已经跑过一半,重发会重复消耗额度。
   * 🔴 旧后端没有 /chat/stream(404/405)时退回 chat():部署窗口里新旧前端/后端交错也不至于不可用。
   */
  chatStream: async (
    message: string,
    session = "default",
    signal?: AbortSignal,
    llm?: unknown,
    handlers: ChatStreamHandlers = {},
    thinking?: "on" | "off",
    extra?: { history?: { role: "user" | "assistant"; content: string }[]; model?: string; allowTruncated?: boolean },
  ): Promise<ChatTurnReply> => {
    const runtime = requestRuntime(llm);
    await ensureSelectedLocalAgentReady(runtime.llm, signal);
    signal?.throwIfAborted();
    const allowTruncated = extra?.allowTruncated ?? true;
    const body = JSON.stringify({
      session,
      message,
      executionMode: runtime.executionMode,
      llm: runtime.llm,
      ...(thinking ? { thinking } : {}),
      ...(extra?.history?.length ? { history: extra.history } : {}),
      ...(extra?.model && runtime.llm === undefined ? { model: extra.model } : {}),
      ...(allowTruncated ? { allowTruncated: true } : {}),
    });
    let res: Response;
    for (let attempt = 1; ; attempt++) {
      try {
        res = await fetch("/api/chat/stream", {
          method: "POST",
          headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
          body,
          signal,
        });
      } catch (e) {
        signal?.throwIfAborted();
        if (attempt < talkRetryPolicy.attempts) {
          await fetchRetryPolicy.sleep(talkRetryPolicy.delayMs);
          continue;
        }
        throw new ApiError("请求被中断了（网络波动或切换页面时常见）。本轮没有完成，请重试。", 0, "network_interrupted");
      }
      // 只在还没开始流(整包错误响应)时才可能重发;502/503 = 重启窗口,与 TALK_PATHS 同一判据
      if ((res.status === 502 || res.status === 503) && attempt < talkRetryPolicy.attempts) {
        await fetchRetryPolicy.sleep(talkRetryPolicy.delayMs);
        continue;
      }
      break;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/event-stream")) {
      if (res.status === 404 || res.status === 405) return backend.chat(message, session, signal, llm, thinking, { ...extra, allowTruncated });
      const text = await res.text();
      let b: { error?: string; message?: string } | null = null;
      try { b = text ? JSON.parse(text) : null; } catch { /* 代理错误页是 HTML,下面按状态码收口 */ }
      if (res.status >= 500) throw new ApiError(SERVICE_UNAVAILABLE_MESSAGE, res.status, "api_unreachable");
      const code = b?.error ?? String(res.status);
      const raw = b?.message ?? b?.error ?? `HTTP ${res.status}`;
      throw new ApiError(friendlyAgentError(new ApiError(raw, res.status, code)), res.status, code);
    }
    let result: ChatTurnReply | null = null;
    let failure: ApiError | null = null;
    let eventName = "";
    let dataLines: string[] = [];
    const dispatch = () => {
      const name = eventName || "message";
      const payload = dataLines.join("\n");
      eventName = "";
      dataLines = [];
      if (!payload) return;
      let data: Record<string, unknown>;
      try { data = JSON.parse(payload) as Record<string, unknown>; } catch { return; }
      if (name === "delta") { if (typeof data.text === "string") handlers.onDelta?.(data.text); }
      else if (name === "thinking") { if (typeof data.text === "string") handlers.onThinking?.(data.text); }
      else if (name === "tool") {
        if (typeof data.name === "string") {
          const meta: ChatToolMeta = {
            ...(typeof data.target === "string" && data.target ? { target: data.target } : {}),
            ...(typeof data.ok === "boolean" ? { ok: data.ok } : {}),
            ...(typeof data.duration_ms === "number" ? { duration_ms: data.duration_ms } : {}),
          };
          handlers.onTool?.(data.name, data.state === "done" ? "done" : "start", meta);
        }
      }
      else if (name === "done") result = data as unknown as ChatTurnReply;
      else if (name === "error") {
        const code = String(data.error ?? "upstream_error");
        const raw = String(data.message ?? data.error ?? "对话失败");
        failure = new ApiError(friendlyAgentError(new ApiError(raw, 200, code)), 200, code);
      }
    };
    try {
      const reader = res.body?.getReader();
      if (!reader) throw new ApiError("当前浏览器不支持读取流式回复", 0, "bad_response");
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line === "") dispatch();
          else if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
          // 其余(SSE 注释心跳等)忽略
          nl = buf.indexOf("\n");
        }
        if (failure) { await reader.cancel().catch(() => { /* 已出错 */ }); break; }
      }
      buf += decoder.decode();
      if (buf.trim()) { dataLines.push(buf.replace(/^data: ?/, "")); dispatch(); }
    } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof ApiError) throw e;
      // 流中途被掐断:不重发(见上),如实说本轮没完成
      throw new ApiError("回答进行到一半时连接被中断了（网络波动常见）。已显示的部分不代表完整回答，请重试。", 0, "network_interrupted");
    }
    if (failure) throw failure;
    if (!result) throw new ApiError("连接提前结束，本轮没有完成，请重试。", 0, "network_interrupted");
    return result;
  },

  confirmChatResearch: (id: string, signal?: AbortSignal) => call<{ run_id: string }>("/chat/confirm-research", {
    method: "POST", body: JSON.stringify({ id, ...requestRuntime() }), signal,
  }),

  /**
   * 连接探针：后端固定一次性令牌，不召回资料库、不进聊天会话。设置页「测试并保存」专用。
   * 🔴 别再用 chat() 做连接检测 —— 那会把资料库片段发给正在测试的 provider（#40）。
   */
  llmProbe: async (llm: unknown, signal?: AbortSignal) => {
    const runtime = requestRuntime(llm);
    await ensureSelectedLocalAgentReady(runtime.llm, signal);
    return await call<{ ok: true; duration_ms: number }>("/llm-probe", {
      method: "POST",
      body: JSON.stringify({ llm: runtime.llm }),
      signal,
    });
  },

  /** RSS 标题走专用受限转换入口，不借用会记上下文的自由对话。 */
  translateHeadlines: async (items: { id: string; title: string }[], signal?: AbortSignal, llm?: unknown) => {
    const runtime = requestRuntime(llm);
    await ensureSelectedLocalAgentReady(runtime.llm, signal);
    return await call<{ items: { id: string; zh: string }[]; redacted: number; duration_ms: number }>("/translate-headlines", {
      method: "POST",
      body: JSON.stringify({ items, executionMode: runtime.executionMode, llm: runtime.llm }),
      signal,
    });
  },

  /** 垂类工具:清单由后端下发,前端**不写死一份**(写死的那份迟早与真实实现对不上) */
  tools: () => call<{ tools: { name: string; label: string }[] }>("/tools"),
  /**
   * 跑一个垂类工具。
   * ⚠️ 这类工具要先取数再算,**几十秒**很正常 —— 调用方要自己给足耐心与进度反馈。
   * 🔴 返回的 JSON 由工具自己定形状(比如"被拦住"与"出错了"分开),这里原样透传。
   */
  runTool: async <T>(name: string, body: unknown, signal?: AbortSignal) => {
    // 没选好 AI（本机配置读不懂、浏览器不让读存储）时按不调用 AI 的方式发：K 线、计算、体检这类确定性工具照常跑，
    // 要不要 AI 由服务端工具契约校验（Codex 审计 2026-10-09 C9：原来配置坏了连 K 线都打不开）。
    // none = 本浏览器没配置：与 requestRuntime 同口径,交给服务端默认来源(公开部署)。
    const ai = readAiRuntime().status;
    const direct = ai === "broken" || ai === "unavailable";
    const runtime = direct ? { executionMode: "direct" as const, llm: undefined } : requestRuntime();
    try {
      return await call<T>(`/tool/${encodeURIComponent(name)}`, {
        method: "POST",
        body: JSON.stringify({ input: body, executionMode: runtime.executionMode, llm: runtime.llm }),
        signal,
      });
    } catch (e) {
      // 这个工具确实要 AI：报本机配置的具体原因（读不懂 / 读不了），而不是笼统的「请先接入」
      if (direct && e instanceof ApiError && e.code === "agent_required") requestRuntime();
      throw e;
    }
  },
  /** Agent 先补问，条件齐备后由后端调用同一个真实工具，并返回可归档报告。 */
  guidedTool: async (name: string, session: string, message: string, signal?: AbortSignal, llm?: unknown) => {
    const runtime = requestRuntime(llm);
    await ensureSelectedLocalAgentReady(runtime.llm, signal);
    return await call<GuidedToolReply>(`/guided-tool/${encodeURIComponent(name)}`, {
      method: "POST",
      body: JSON.stringify({ session, message, executionMode: runtime.executionMode, llm: runtime.llm }),
      signal,
    });
  },
  debateStart: (symbol: string, depth?: string, signal?: AbortSignal) => {
    const runtime = requestRuntime();
    return call<DebateState>("/debate", { method: "POST", body: JSON.stringify({ symbol, ...(depth ? { depth } : {}), executionMode: runtime.executionMode, llm: runtime.llm }), signal });
  },
  debateAdvance: (id: string, signal?: AbortSignal) => {
    const runtime = requestRuntime();
    return call<DebateState>(`/debate/${encodeURIComponent(id)}/advance`, { method: "POST", body: JSON.stringify({ executionMode: runtime.executionMode, llm: runtime.llm }), signal });
  },

  /** 端点观测序列(跨运行累积)。⚠️ 只在**完整研究运行**时追加,手动点看板不写 —— 稀疏是正常的 */
  series: (endpoint: string) =>
    call<{ endpoint: string; observations: ThermoObservation[]; exists: boolean; unreadable: boolean; dropped: number }>(
      `/series/${encodeURIComponent(endpoint)}`,
    ),

  /**
   * 一屏数据（BFF 查询）。页面**只说要哪个屏**，不认识物理端点。
   *
   * 🔴 为什么必须走它：页面各自拼旧端点时，每块的业务日**互相独立** ——
   *    实测出现过「标题与市场情绪是 08-27，短线情绪却是 08-26」这种跨日混合，
   *    以及「流出 Top 六项全是正净流入」（旧路径只取了前 N 个板块，
   *    而 Core 的页面查询取的是全市场约 500 个）。这两样**页面上都看不出异常**。
   *    ⇒ 业务日、每块状态、跨日标记由 Core 一次算好随信封下发。
   */
  /**
   * `mode`:这一屏的看法(页面声明过的才收,见后端 pageContext.modes)。每日复盘的 `live` = 盘中看今天(进行中);
   * 不给 = 后端默认(盘中看上一个交易日)。盘前 / 休市 / 收盘后给 live 也不起作用 —— 是否生效看回来的 `context.live`。
   */
  page: (query: string, opts: { symbol?: string; refresh?: boolean; mode?: "live"; blockArgs?: Record<string, Record<string, unknown>> } = {}) =>
    call<PageResult>(`/page/${encodeURIComponent(query)}`, {
      method: "POST",
      body: JSON.stringify({
        ...(opts.symbol ? { symbol: opts.symbol } : {}),
        ...(opts.refresh ? { refresh: true } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(opts.blockArgs ? { blockArgs: opts.blockArgs } : {}),
      }),
    }),

  /**
   * 发起一次**六阶段个股研究**（公司画像 → 财务 → 一致预期 → 估值 → 风险 → 成稿）。
   *
   * 🔴 这条链路后端一直都有，界面却**没有任何入口** —— 用户完全不知道产品能生成
   *    带证据链、确定性计算、数据缺口与裁决点的正式研究；「我的研报」只是上传外部文件的归档柜。
   * ⚠️ 它会真的花模型额度、跑十几分钟，所以必须由用户显式点，不能页面一打开就跑。
   * `llm` 给了就只这一次用它（研究对比里「请另一家 Agent 也研究这只」），不改「接入 AI」里存的设置。
   */
  startResearch: (body: { symbol: string; company_name?: string; market?: string; endpoints?: "core" | "full"; knowledge?: "on" | "off"; stages?: string[] }, llm?: LlmConfig) => {
    const runtime = requestRuntime(llm);
    return call<{ run_id: string; log: string; pid?: number }>("/research", {
      method: "POST", body: JSON.stringify({ ...body, executionMode: runtime.executionMode, llm: runtime.llm }),
    });
  },

  researchStatus: (id: string) => call<ResearchStatus>(`/runs/${encodeURIComponent(id)}/status`),
  cancelResearch: (id: string) => call<ResearchStatus>("/research/cancel", { method: "POST", body: JSON.stringify({ run_id: id }) }),

  /**
   * 「昨天以来变了什么」：对齐同一标的最近两次研究。
   * ⚠️ 只有一次研究时后端报 **need_two_runs** —— 调用方要把它显示成"还没有可比较的第二次"，
   *    **不能显示成"没有变化"**。这两件事完全不同。
   */
  alerts: (symbol: string, market?: string, base?: string, next?: string) =>
    call<{ symbol: string; base: string; next: string; diffs: AlertDiff[] }>(
      `/alerts?symbol=${encodeURIComponent(symbol)}${market ? `&market=${encodeURIComponent(market)}` : ""}`
      + `${base ? `&base=${encodeURIComponent(base)}` : ""}${next ? `&next=${encodeURIComponent(next)}` : ""}`,
    ),

  runs: (limit = 50) => call<RunListItem[]>(`/runs?limit=${limit}`),
  /** 删除一次研究运行(归档清理)。后端对进行中 / 无从确认终态的 run 抛 run_in_progress 等错误码;
   *  404 + not_found = 这条记录本来就不在了(别人删过、或列表是旧的),对调用方来说结果与删掉一样,
   *  统一回 deleted:false,不要让界面弹一句「删除失败:HTTP 404」。 */
  deleteRun: async (id: string) => {
    try {
      return await call<{ run_id: string; deleted: boolean }>(`/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch (e) {
      // 只认后端自己发的 not_found 码。光看 404 会把"代理/路由返回的 404"(HTML 错误页 → bad_response,
      // 或路径形状不对 → 通用 not found)也吞成删除成功,界面刷新后一个字的异常都看不见。
      if (e instanceof ApiError && e.status === 404 && e.code === "not_found") return { run_id: id, deleted: false };
      throw e;
    }
  },
  report: (id: string) =>
    call<{ run_id: string; report: string | null; appendix: string | null; availability: "ready" | "unvalidated" | "missing"; run_status: string | null }>(`/runs/${encodeURIComponent(id)}/report`),

  // 云端 AI 会话历史
  chatsList: () => call<{ threads: CloudChatThread[] }>("/chats"),
  chatsSave: (thread: CloudChatThread) =>
    call<{ ok: boolean; thread: CloudChatThread }>("/chats", { method: "POST", body: JSON.stringify(thread) }),
  chatsDelete: (threadId: string) =>
    call<{ deleted: boolean }>(`/chats/${encodeURIComponent(threadId)}/delete`, { method: "POST", body: "{}" }),

  // 管理后台用户、策略、审计与存储维护
  adminUsers: () => call<AdminUsersOverview>("/admin/users"),
  adminSetRegistrationMode: (mode: "open" | "invite" | "closed") =>
    call<{ ok: boolean; registration_mode: "open" | "invite" | "closed"; settings?: AdminSiteSettings }>("/admin/settings", {
      method: "POST",
      body: JSON.stringify({ registration_mode: mode }),
    }),
  adminUpdateSettings: (patchBody: {
    registration_mode?: "open" | "invite" | "closed";
    default_daily_chat_limit?: number;
    default_daily_deep_limit?: number;
    default_report_quota_mb?: number;
    visitor_daily_chat_limit?: number | null;
    announcement?: { enabled: boolean; level: "info" | "warn" | "success"; title: string; message: string };
  }) =>
    call<{ ok: boolean; registration_mode: "open" | "invite" | "closed"; settings: AdminSiteSettings }>("/admin/settings", {
      method: "POST",
      body: JSON.stringify(patchBody),
    }),
  adminUpdateUser: (patchBody: { user_id: string; status?: "active" | "disabled"; daily_chat_limit?: number; daily_deep_limit?: number; report_quota_mb?: number }) =>
    call<{ ok: boolean; user: Record<string, unknown> }>("/admin/users/update", {
      method: "POST",
      body: JSON.stringify(patchBody),
    }),
  adminResetUserPassword: (user_id: string, new_password?: string) =>
    call<{ ok: boolean; user: AdminManagedUser; temporary_password: string; revoked_sessions: number }>("/admin/users/reset-password", {
      method: "POST",
      body: JSON.stringify(new_password ? { user_id, new_password } : { user_id }),
    }),
  adminRevokeUserSessions: (user_id: string) =>
    call<{ ok: boolean; user_id: string; revoked_sessions: number }>("/admin/users/revoke-sessions", {
      method: "POST",
      body: JSON.stringify({ user_id }),
    }),
  adminResetUserQuota: (user_id: string) =>
    call<{ ok: boolean; user_id: string; day: string; cleared: boolean }>("/admin/users/reset-quota", {
      method: "POST",
      body: JSON.stringify({ user_id }),
    }),
  adminDeleteUser: (user_id: string) =>
    call<{ ok: boolean; deleted: boolean; user_id: string; username: string; freed_bytes: number }>("/admin/users/delete", {
      method: "POST",
      body: JSON.stringify({ user_id }),
    }),
  adminCreateInvite: (input: { count?: number; code?: string; max_uses?: number; note?: string; expires_at?: string; expires_in_days?: number }) =>
    call<{ ok: boolean; invite: AdminInviteCode; invites?: AdminInviteCode[] }>("/admin/invites/create", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  adminDisableInvite: (code: string, disabled = true) =>
    call<{ ok: boolean; invite: AdminInviteCode }>("/admin/invites/disable", {
      method: "POST",
      body: JSON.stringify({ code, disabled }),
    }),
  adminDeleteInvite: (code: string) =>
    call<{ ok: boolean; deleted: boolean; code: string }>("/admin/invites/delete", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  adminAuditLogs: (limit = 100) => call<{ entries: AdminAuditEntry[] }>(`/admin/audit?limit=${encodeURIComponent(String(limit))}`),
  adminStorage: () => call<AdminStorageBreakdown>("/admin/storage"),
  adminMaintenance: (action: AdminMaintenanceAction) =>
    call<AdminMaintenanceResult>("/admin/maintenance", {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
};

export interface CloudChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  tools?: unknown[];
  sources?: unknown[];
  pendingResearch?: unknown[];
  at: number;
}

export interface CloudChatThread {
  thread_id: string;
  title: string;
  messages: CloudChatMessage[];
  updated_at: number;
  created_at: number;
  message_count?: number;
}

export interface AdminManagedUser {
  id: string;
  username: string;
  display_name: string;
  role: "user" | "admin";
  status: "active" | "disabled";
  daily_chat_limit: number;
  daily_deep_limit: number;
  report_quota_mb: number;
  created_at: string;
  last_login_at: string | null;
  today_chat_used: number;
  today_deep_used: number;
  thread_count: number;
  active_sessions: number;
  workspace_bytes: number;
  doc_count: number;
  record_count: number;
}

export interface AdminSiteSettings {
  registration_mode: "open" | "invite" | "closed";
  default_daily_chat_limit: number;
  default_daily_deep_limit: number;
  default_report_quota_mb: number;
  visitor_daily_chat_limit: number;
  visitor_limit_overridden: boolean;
  announcement: {
    enabled: boolean;
    level: "info" | "warn" | "success";
    title: string;
    message: string;
    updated_at: string;
  };
}

export interface AdminUsersSummary {
  total_users: number;
  active_users: number;
  disabled_users: number;
  active_sessions: number;
  total_threads: number;
  today_active_users: number;
  today_user_chats: number;
  today_user_deeps: number;
  today_visitor_ips: number;
  today_visitor_chats: number;
  total_workspace_bytes: number;
  active_invites: number;
}

export interface AdminInviteCode {
  code: string;
  max_uses: number;
  used_count: number;
  note: string;
  expires_at: string | null;
  disabled: boolean;
  created_by: string;
  created_at: string;
}

export interface AdminUsersOverview {
  registration_mode: "open" | "invite" | "closed";
  settings?: AdminSiteSettings;
  summary?: AdminUsersSummary;
  users: AdminManagedUser[];
  invites: AdminInviteCode[];
}

export interface AdminAuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: Record<string, unknown>;
  ip: string;
}

export interface AdminStorageItem {
  key: string;
  label: string;
  bytes: number;
  files: number;
  truncated: boolean;
}

export interface AdminStorageBreakdown {
  generated_at: string;
  total_bytes: number;
  items: AdminStorageItem[];
  auth_db: {
    bytes: number;
    active_sessions: number;
    expired_sessions: number;
    old_quota_rows: number;
    audit_log_rows: number;
    cloud_threads: number;
  };
}

export type AdminMaintenanceAction =
  | "purge_expired_sessions"
  | "purge_old_quota"
  | "vacuum_auth_db"
  | "clear_relay_cache"
  | "refresh_dashboard_cache";

export interface AdminMaintenanceResult {
  ok: true;
  action: AdminMaintenanceAction;
  summary: string;
  detail: Record<string, number>;
}

export interface LedgerRecord {
  id: string;
  kind: string;
  created_at: string;
  updated_at: string;
  [field: string]: unknown;
}

/** 模板自己声明的实测状态:verified = 实测可用 / unsupported = 实测不可用 / untested = 没测过 */
export type ApiVerification = "verified" | "unsupported" | "untested";

/** `/product` 的脱敏投影。🔴 只有环境变量**名**与一个布尔,**没有密钥值** */
export interface ProductInfo {
  version: string;
  /**
   * **后台默认** AI 来源(页面没选来源时用它;命令行跑研究也用它)。
   * profile 为 null = 没配后台默认 ⇒ 页面必须自己选,不会替用户挑一个。
   */
  provider: {
    profile: string | null;
    kind: "local_agent" | "api" | null;
    label: string | null;
    base_url: string | null;
    env_key: string | null;
    key_present: boolean | null;
    verification: ApiVerification | null;
    default_model?: string | null;
    selectable_models?: { id: string; label: string; tier?: "fast" | "deep" }[];
  };
  defaults: Record<string, unknown>;
  paths: { data_root: string; python: string };
  sources: string[];
  /** 读到了、但 v2 不再使用的旧配置键 / 旧环境变量 */
  ignored_legacy: string[];
  config_error: string | null;
  /**
   * provider 模板 id → 模板自己声明的实测状态(ApiVerification;模板读不了 = unknown)。
   * 前端只用它给某一家打「已实测」标 —— **不写死一份**，
   * 写死的那份迟早与 providers/ 目录对不上，而对不上的表现是
   * 「明明实测过却没标」或更糟的「没测过却标了已实测」。
   */
  provider_templates?: Record<string, string>;
}

export interface SecContactStatus {
  /** env = 环境变量 VRA_SEC_CONTACT 指定(页面不能改);saved = 设置页保存的;none = 没填 */
  source: "env" | "saved" | "none";
  /** 打码后的样子,如「Z*** S*** z***@example.com」;没填为 null */
  masked: string | null;
  /** 格式对不对(环境变量是部署者自己写的,可能不对) */
  valid: boolean;
}

export interface LocalAgentStatus {
  provider: "cli-codex" | "cli-claude" | "cli-codebuddy";
  name: "Codex" | "Claude Code" | "WorkBuddy / CodeBuddy";
  installed: boolean;
  authenticated: boolean;
  available: boolean;
  version: string | null;
  status: "ready" | "not_installed" | "not_authenticated" | "probe_failed";
  detail: string;
  /** 正在用设置页里手动指定的位置(只有 WorkBuddy / CodeBuddy 有) */
  custom_path?: boolean;
  /** 存着一个手动指定的位置(哪怕已经找不到了):据此给出「恢复自动检测」 */
  saved_path?: boolean;
}

/** 一段产出里数字的着落。三档分开报 —— 混成一个数等于什么都没说 */
export interface DebateNumberAudit {
  total: number;
  /** 对得上资料包里的值 */
  bound: number;
  /** 没有对应的值,但写了算式且重算通过 */
  derived: number;
  /** 两样都不是。不等于错,但这一档没人在看 */
  loose: number;
  /** 🔴 算式是它自己写的、结果对不上 —— 唯一能断言「这里错了」的一类 */
  badMath: { raw: string; stated: number; recomputed: number; percent: boolean }[];
}
export interface DebateStage {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  text: string;
  error?: string;
  audit?: DebateNumberAudit;
}
export interface DebateState {
  id: string;
  symbol: string;
  evidence_count: number;
  gaps: string[];
  stages: DebateStage[];
  /** 跑完了。**不代表跑成了** —— 看 outcome */
  done: boolean;
  outcome: "running" | "completed" | "completed_with_errors" | "failed" | "cancelled";
}
export interface ThermoObservation {
  run_id: string; run_date: string; as_of: string; fetched_at: string;
  record_key: string; field: string; value: number | string | null;
  unit: string; period: string; raw_ref: string | null; source: string;
}
/** 一屏里的一块。**status 与 note 要跟数字一起渲染** —— 只给数字不给读法等于替上游打包票 */
export interface PageBlock {
  id: string;
  title: string;
  /** 取数层写的读法护栏（"此源只给当日""是市场叙事不是核验过的因果"…），照抄不改写 */
  note: string | null;
  /**
   * 🔴 **精确联合,不许再混进 `| string`** —— 混了以后整个联合塌成 `string`,
   *    编译器一点检查都做不了:曾因此写出 `b.status === "failed"` 这种
   *    **永远不匹配**的缺口保护(那时后端只产出 "ok" | "missing"),
   *    看着在保护用户,其实一条都没拦住,而 tsc 全绿。
   */
  status: "ok" | "partial" | "failed" | "missing";
  fetched_at: string | null;
  cached?: boolean;
  envelope: { status?: string; evidence?: unknown[]; extra?: Record<string, unknown>; degraded?: string } & Record<string, unknown>;
  /** 主源取数直接抛错(missing)时的原因 */
  error?: string;
  /**
   * 主源没取到、换了**备用来源**:note 是备源的口径说明(和主源不是一个口径,要跟数字一起显示);
   * 主源的状态与原因一并给出。块数据是备源的。
   */
  via_fallback?: { note: string; primary_status: "failed" | "missing"; primary_error?: string };
  /** 备源也没取到时的原因(此时块仍是主源的失败状态) */
  fallback_error?: string;
}

/**
 * 这一屏该看哪一天，以及为什么。
 * 🔴 由 Core 统一算：盘中看进行时、收盘后看今天、非交易日回退到上一个交易日。
 *    页面各自判断的话，同一屏里不同块会落在不同日期上（实测发生过）。
 */
export interface PageContext {
  last_trading_day: string;
  previous_trading_day: string;
  is_today_trading_day: boolean;
  session_phase: string;
  review_date?: string;
  review_reason?: string;
  intraday?: boolean;
  /** 这一屏是不是在看今天的进行时(盘中且要了 mode=live) */
  live?: boolean;
  /** 现在能不能切到「今天·盘中」(只有盘中为真) */
  live_available?: boolean;
  /**
   * 只给当天的源(涨跌分布 / 板块资金 / 成交额榜)和本页业务日是不是同一天。
   * 为假时(盘中看上一个交易日)那几块是**今天此刻**的快照,要在界面上标出来。
   */
  realtime_matches_review_day?: boolean;
}

export interface PageResult {
  query: string;
  title: string;
  intent: string;
  context: PageContext;
  blocks: PageBlock[];
  oldest_fetched_at: string | null;
  /** 这一屏里的数据来自不同业务日 —— 要在界面上说出来，不能让用户以为是同一天的 */
  mixed_ages: boolean;
}

/** 一次研究运行的状态。**阶段是逐个推进的**，界面据此显示进度而不是一个转圈 */
export interface ResearchStatus {
  run_id: string;
  exists: boolean;
  status: string;
  exit_code: number | null;
  stages: { stage: string; status: string; attempts?: number }[];
  evidence_count: number | null;
  calculation_count: number | null;
  finished_at: string | null;
  last_events?: unknown[];
  failure?: { code: string; message: string; action: string; retryable: boolean } | null;
  report?: boolean;
  viewer?: boolean;
}

/** 两次研究之间的一条差异。`kind` 分变了 / 新增 / 消失 —— 三者要分开显示，别糊成"有变化" */
export interface AlertDiff {
  key: string; field: string; period: string; unit: string;
  kind: "changed" | "added" | "removed";
  /** 🔴 `id` 是证据 id —— **必须带出来**:界面上的每个数字都要能点回它出自哪条证据。
   *  后端一直在给,是界面此前把它丢了。 */
  base?: { id?: string; value: unknown; period: string; source: string; as_of?: string };
  next?: { id?: string; value: unknown; period: string; source: string; as_of?: string };
}

export interface RunListItem {
  run_id: string;
  status: string | null;
  symbol: string | null;
  /** 名称来自这次研究已落盘的证据，不在前端猜；归档另展示状态与开始时间。 */
  name: string | null;
  /** 同代码不同市场不算时间序列 —— 比较两次运行要带上它 */
  market: string | null;
  started_at: string | null;
  finished_at: string | null;
  stages_done: number | null;
  stages_total: number | null;
  test_scenario: boolean;
}

/* ---------- 信封读法 ---------- */

/**
 * 资料期的可比形式:把每一段数字**补齐到 8 位**再比。
 *
 * 🔴 直接用字符串比 period 是错的:`"2026-10-31" < "2026-9-30"` 为**真**(字符 `1` < `9`),
 *    月份没补零时"取最新"会取到旧的那条 —— 而两个值都是真数,看不出取错了。
 *    补齐之后 `2026-00000010-...` > `2026-00000009-...`,顺序才对。
 *    也顺带让 `FY2026 / FY2027`、纯日期这些形状都能比。
 */
export function periodKey(period: string | undefined): string {
  return (period ?? "").replace(/\d+/g, (d) => d.padStart(8, "0"));
}

export interface Row {
  key: string;
  note: string;
  fields: Record<string, Evidence | undefined>;
}

/**
 * 取数层是**长表**:同一个信封里 N 个 record_key × M 个 field 平铺成一串证据。
 * 页面要的是"一行一个对象",所以统一透视一次 —— 每处各写一遍分组逻辑,迟早写出不一样的口径。
 */
export function rows(env: Envelope | undefined): Row[] {
  const byKey = new Map<string, Row>();
  for (const e of env?.evidence ?? []) {
    if (!e.record_key) continue; // 没有 record_key 的是整体指标,单独取
    let r = byKey.get(e.record_key);
    if (!r) {
      r = { key: e.record_key, note: e.note ?? "", fields: {} };
      byKey.set(e.record_key, r);
    }
    /**
     * 同一个 key+field 出现多条(多个报告期 / 修订版)时:**取资料期最新的那条**。
     * 🔴 原来是"保留第一条",等于把口径押在后端的返回顺序上 ——
     *    上游哪天改了排序,页面就会从最新一期悄悄切到旧一期,数字全变但不报错。
     *    "最新" 是个确定性规则,不依赖顺序。
     */
    const prev = r.fields[e.field];
    if (!prev || periodKey(e.period) > periodKey(prev.period)) r.fields[e.field] = e;
    if (!r.note && e.note) r.note = e.note;
  }
  return [...byKey.values()];
}

/**
 * 整体指标。优先取"没有 record_key 的那一条";
 *
 * 🔴 **单标的端点会把代码写进 record_key**(`tx_quote` 的每条都是 `record_key: "300308"`),
 *    只认"没有 record_key"会一条都找不到 —— 而 `num()` 把找不到读成 null、页面再兜底成 0,
 *    表现是**现价 / PE / 市值全是 0**,不报错、不空白,看着像"这只股票就是 0"。
 *    ⇒ 整份信封只有一个 record_key 时(即它本来就只讲一个标的),取那一条。
 *    多个 record_key 时**不猜**,返回 undefined —— 那种信封本来就该用 rows() 读。
 */
export function scalar(env: Envelope | undefined, field: string): Evidence | undefined {
  const hit = env?.evidence.find((e) => e.field === field && !e.record_key);
  if (hit) return hit;
  const keys = new Set((env?.evidence ?? []).map((e) => e.record_key).filter(Boolean));
  if (keys.size !== 1) return undefined;
  return env?.evidence.find((e) => e.field === field);
}

/**
 * 取数值。**取不到给 null 不给 0** —— 0 会被读成"确实是零",而真相是"没有"。
 *
 * 🔴 空字符串必须先挡掉:`Number("")` 与 `Number("   ")` 都等于 **0**,
 *    且 `Number.isFinite(0)` 为真 ⇒ 上游用 "" 表达"这个字段没有"时,
 *    这里会一路放行成 0,现价 / 市值 / PE 全变成 0,**而这个函数的注释还写着给 null**。
 *    (这正是本层反复出现的那一类:不报错、不空白、值是错的。)
 */
export function num(e: Evidence | undefined): number | null {
  if (!e || e.value === null) return null;
  if (typeof e.value === "string" && e.value.trim() === "") return null;
  const n = typeof e.value === "number" ? e.value : Number(e.value);
  return Number.isFinite(n) ? n : null;
}

export function str(e: Evidence | undefined): string {
  return e && e.value !== null ? String(e.value) : "";
}

/** 保留两位,给不出就 null */
export function round2(v: number | null): number | null {
  return v === null ? null : Math.round(v * 100) / 100;
}

/**
 * note 里的 `键=值;键=值` 片段(新闻 / 研报类端点一致采用)。
 * 🔴 只按白名单精确取,不做通用 split —— 正文里本身就含分号,通用切分会切出一堆垃圾键且不报错。
 */
const KV_KEYS = [
  "source", "url", "link", "published", "domain", "topic", "name", "kind", "author",
  "orgSName", "emRatingName", "indvInduName", "pdfUrl", "reason", "type", "进度", "报告期",
  // ⚠️ 白名单漏一个键,前一个键的值就会把它连同后面的内容一起吞掉
  //    (漏 industry 时 source 取出来是 "MIT Tech Review AI;industry=ai")
  "industry", "n_offers", "gpu", "depreciation_line_usd",
  // 🔴 新加的键**必须登记在这儿**：白名单外的键会被安静地丢掉，界面上表现为
  //    "那一行就是不显示"，而代码里明明取了 —— 这次现货卡的"可租 X / 共 Y 张"
  //    与观测时间就是这么消失的。
  "asof_ts", "available_gpus", "total_gpus",
  // 🔴 **同一个坑的第三次**(前两次:研报的 industry、GPU 现货卡的可租张数)。
  //    个股研究页的板块名 / 龙头 / 涨跌、大宗交易的买卖方全在 note 里,
  //    没登记 → noteKV 取到 undefined → 上层回退成"把整条 note 当文本显示",
  //    界面上出现 `板块代码=BK0438;当日涨跌=-0.38%;龙头=五芳斋` 这种内部字符串。
  "买方", "卖方", "当日涨跌", "龙头", "板块代码", "概念",
  // 个股龙虎榜的上榜原因(审计第三轮 B3 顺带:没登记时整条 note「上榜原因=…」原样显示)
  "上榜原因",
] as const;
/**
 * 🔴 **取哪些键靠白名单,但"值到哪结束"不能靠白名单。**
 *    终止符只认白名单时,只要 note 里出现一个没登记的键(`predictThisYearEps=` / `industry=`),
 *    上一个键的值就会把它连同后面的内容一起吞掉 —— 界面上表现为
 *    「评级 = 买入; predictThisYearEps=32.41; ...」这种一眼假但不报错的值。
 *    ⇒ 终止符改成**任何"标识符="形状**(ASCII 标识符,或白名单里那几个中文键),
 *      再加一个键就不用回来改这里。
 */
// ASCII 标识符 **或** 2-8 字的中文键(`资料期=` 这种)。前者覆盖 predictThisYearEps 一类,
// 后者覆盖取数层里的中文字段名 —— 只写白名单里那几个中文键,等于对没登记的中文键继续失效。
// ⚠️ 中文键要从**一个字**起算(`年=2026`)。写 {2,8} 的话单字键仍会被上一个字段吞掉,
//    而注释宣称的是"任何标识符形状" —— 又是一次代码没做到注释承诺的事。
const KV_TERM = "(?:[A-Za-z_][A-Za-z0-9_]*|[\\u4e00-\\u9fa5]{1,8})=";
// ⚠️ 第三个终止符 `;<末尾一段不含等号的文字>$`:note 常以一句**没有键的尾注**收尾
//    (`;单位按东财数据中心口径`、护栏句)。不挡的话最后一个键的值会把它一起吞掉 ——
//    界面上就是「卖方 = 广发证券…营业部;单位按东财数据中心口径」这种一眼假但不报错的值。
//    只在**字符串末尾**且**那一段不含 `=`** 时匹配,所以不会误伤正常的 `k=v;k=v`。
const KV = new RegExp(
  `(?:^|;)\\s*(${KV_KEYS.join("|")})=([\\s\\S]*?)(?=;\\s*${KV_TERM}|;\\s*读法:|;\\s*[^;=]+$|$)`,
  "g",
);

export function noteKV(note: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of (note ?? "").matchAll(KV)) {
    const k = m[1];
    const v = m[2];
    if (k && v !== undefined && !(k in out)) out[k] = v.trim();
  }
  return out;
}

const notWiredError = (what: string) =>
  new ApiError(`「${what}」还没接到底座上(不是没有数据,是这条链路还没做)`, 501, "not_wired");

/**
 * 这一块底座还没接 —— **返回一个被拒绝的 Promise**。
 *
 * 🔴 不返回空数组:返回空会让页面显示"这里没有数据",而真相是"这条链路还没做",
 *    两件事的处置完全不同。
 * 🔴🔴 **必须是异步拒绝,不能同步 throw**。签名写着 `(): Promise<T>` 的函数如果
 *    同步抛,调用方的 `.catch()` **根本挂不上** —— 异常在 Promise 存在之前就冲出去了,
 *    直接掀掉整个页面(实测:落地页因此白屏,错误是"全球指数还没接")。
 *    ⇒ 页面里那些 `api.xxx().catch(() => {})` 的降级,只有异步拒绝才接得住。
 */
export function notWired<T = never>(what: string): Promise<T> {
  return Promise.reject(notWiredError(what));
}

/** 同步语境用的版本(函数体本身是 async 时,里面 throw 会自动变成拒绝) */
export function throwNotWired(what: string): never {
  throw notWiredError(what);
}
