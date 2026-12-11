/**
 * 条件告警绊线（Tripwires）：
 * 用户预先写定标的（股票或期货主力连续）、触发条件与阈值，以及对应决策预案；
 * 由调度器周期检查，触发后写入收件箱并经既有群机器人/系统通知链路推送。
 * 同一规则触发后进入 4 小时冷却期，防止高频重复刷屏。
 */
import crypto from "node:crypto";
import path from "node:path";

import { readJsonIfExists, writeJson } from "../fsutil.ts";
import type { JobContext, JobResult, NotifyMessage } from "../notify.ts";
import { ServiceError, fetchEndpoint, type ServiceContext } from "../service.ts";
import { pool, quoteCodeOf, rowsOf, symbolOfQuoteKey } from "./schedule.ts";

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

export interface TripwireQuoteSnapshot {
  price: number | null;
  changePct: number | null;
}

export interface TripwireMatchOutcome {
  matched: boolean;
  cooledDown: boolean;
  observed: number | null;
  detail: string;
}

export const TRIPWIRE_COOLDOWN_MS = 4 * 3600 * 1000;
export const TRIPWIRE_MAX_RULES = 100;

const VALID_OPS = new Set<TripwireOperator>(["gte", "lte", "chg_gte", "chg_lte"]);
const VALID_KINDS = new Set<TripwireKind>(["stock", "futures"]);

const OP_LABELS: Record<TripwireOperator, string> = {
  gte: "现价 ≥",
  lte: "现价 ≤",
  chg_gte: "涨跌幅 ≥",
  chg_lte: "涨跌幅 ≤",
};

function storePath(dataRoot: string): string {
  return path.join(dataRoot, "tripwires.json");
}

export function loadTripwires(dataRoot: string): TripwireRule[] {
  const raw = readJsonIfExists<unknown>(storePath(dataRoot));
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (x): x is TripwireRule =>
      !!x && typeof x === "object" && typeof (x as TripwireRule).id === "string" && typeof (x as TripwireRule).symbol === "string",
  );
}

export function saveTripwires(dataRoot: string, rules: TripwireRule[]): void {
  writeJson(storePath(dataRoot), rules);
}

function normSymbol(raw: string, kind: TripwireKind): string {
  const s = raw.trim().toUpperCase();
  if (kind === "futures") return s.replace(/\.[A-Z]+$/, "");
  return s;
}

export function checkRuleMatch(
  rule: TripwireRule,
  quote: TripwireQuoteSnapshot,
  nowMs = Date.now(),
  respectCooldown = true,
): TripwireMatchOutcome {
  if (!rule.enabled) {
    return { matched: false, cooledDown: false, observed: null, detail: "未启用" };
  }
  const lastMs = rule.last_triggered_at ? Date.parse(rule.last_triggered_at) : NaN;
  const inCooldown = respectCooldown && Number.isFinite(lastMs) && nowMs - lastMs < TRIPWIRE_COOLDOWN_MS;

  const isChg = rule.op === "chg_gte" || rule.op === "chg_lte";
  const observed = isChg ? quote.changePct : quote.price;
  if (observed === null || !Number.isFinite(observed)) {
    return { matched: false, cooledDown: false, observed: null, detail: "缺少可用行情" };
  }

  let condMet = false;
  if (rule.op === "gte") condMet = observed >= rule.threshold;
  else if (rule.op === "lte") condMet = observed <= rule.threshold;
  else if (rule.op === "chg_gte") condMet = observed >= rule.threshold;
  else if (rule.op === "chg_lte") condMet = observed <= rule.threshold;

  if (!condMet) {
    return { matched: false, cooledDown: false, observed, detail: "未触及阈值" };
  }
  if (inCooldown) {
    return { matched: false, cooledDown: true, observed, detail: "处于 4 小时冷却期内" };
  }

  const unit = isChg ? "%" : "";
  const opTxt = OP_LABELS[rule.op];
  return {
    matched: true,
    cooledDown: false,
    observed,
    detail: `${opTxt} ${rule.threshold}${unit}（实测 ${observed.toFixed(2)}${unit}）`,
  };
}

const numVal = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function fetchQuotesForRules(
  ctx: ServiceContext,
  rules: TripwireRule[],
  signal: AbortSignal,
): Promise<{ quotes: Map<string, TripwireQuoteSnapshot>; warnings: string[] }> {
  const quotes = new Map<string, TripwireQuoteSnapshot>();
  const warnings: string[] = [];

  const stockSyms = [...new Set(rules.filter((r) => r.enabled && r.kind === "stock").map((r) => r.symbol))];
  const futuresSyms = [...new Set(rules.filter((r) => r.enabled && r.kind === "futures").map((r) => r.symbol))];

  if (stockSyms.length > 0) {
    const batches: string[][] = [];
    for (let i = 0; i < stockSyms.length; i += 50) batches.push(stockSyms.slice(i, i + 50));
    await pool(batches, 2, async (batch) => {
      try {
        const res = await fetchEndpoint(ctx, {
          endpoint: "tx_quotes_batch",
          args: { codes: batch.map((s) => quoteCodeOf(s)) },
          consistency: { mode: "fresh" },
          signal,
        });
        for (const r of rowsOf(res.envelope)) {
          const sym = symbolOfQuoteKey(r.key).toUpperCase();
          quotes.set(`stock:${sym}`, {
            price: numVal(r.f.price?.value),
            changePct: numVal(r.f.change_pct?.value),
          });
        }
      } catch (e) {
        if (signal.aborted) throw e;
        warnings.push(`股票行情取数失败（${batch.slice(0, 3).join(",")}）：${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }

  if (futuresSyms.length > 0) {
    await pool(futuresSyms, 2, async (sym) => {
      try {
        const res = await fetchEndpoint(ctx, {
          endpoint: "futures_realtime",
          symbol: sym,
          consistency: { mode: "fresh" },
          signal,
        });
        for (const r of rowsOf(res.envelope)) {
          const last = numVal(r.f.futures_last?.value);
          const pre = numVal(r.f.futures_pre_settle?.value);
          const chg = last !== null && pre !== null && pre > 0 ? ((last - pre) / pre) * 100 : null;
          quotes.set(`futures:${sym}`, { price: last, changePct: chg });
        }
      } catch (e) {
        if (signal.aborted) throw e;
        warnings.push(`期货 ${sym} 取数失败：${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }

  return { quotes, warnings };
}

export interface EvaluatedHit {
  rule: TripwireRule;
  outcome: TripwireMatchOutcome;
}

export async function evaluateEnabledTripwires(
  ctx: ServiceContext,
  signal: AbortSignal,
  opts: { nowMs?: number; respectCooldown?: boolean } = {},
): Promise<{ rules: TripwireRule[]; hits: EvaluatedHit[]; checked: number; warnings: string[] }> {
  const nowMs = opts.nowMs ?? Date.now();
  const respectCooldown = opts.respectCooldown ?? true;
  const tripRoot = ctx.userDataRoot ?? ctx.dataRoot;
  const rules = loadTripwires(tripRoot);
  const enabled = rules.filter((r) => r.enabled);
  if (enabled.length === 0) {
    return { rules, hits: [], checked: 0, warnings: [] };
  }

  const { quotes, warnings } = await fetchQuotesForRules(ctx, enabled, signal);
  const hits: EvaluatedHit[] = [];
  const nowIso = new Date(nowMs).toISOString();
  let dirty = false;

  const nextRules = rules.map((r) => {
    if (!r.enabled) return r;
    const q = quotes.get(`${r.kind}:${r.symbol}`);
    if (!q) return r;
    const outcome = checkRuleMatch(r, q, nowMs, respectCooldown);
    if (outcome.observed !== null && outcome.observed !== r.last_value) {
      dirty = true;
    }
    if (outcome.matched) {
      const updated: TripwireRule = {
        ...r,
        last_triggered_at: nowIso,
        last_value: outcome.observed,
      };
      hits.push({ rule: updated, outcome });
      dirty = true;
      return updated;
    }
    return outcome.observed !== null ? { ...r, last_value: outcome.observed } : r;
  });

  if (dirty) {
    saveTripwires(tripRoot, nextRules);
  }
  return { rules: nextRules, hits, checked: enabled.length, warnings };
}

export async function tripwiresView(
  ctx: ServiceContext,
  _query: Record<string, string>,
  _signal: AbortSignal,
): Promise<{ rules: TripwireRule[]; cooldown_hours: number; max_rules: number }> {
  return {
    rules: loadTripwires(ctx.userDataRoot ?? ctx.dataRoot),
    cooldown_hours: Math.round(TRIPWIRE_COOLDOWN_MS / 3600000),
    max_rules: TRIPWIRE_MAX_RULES,
  };
}

export async function tripwiresAct(
  ctx: ServiceContext,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const action = typeof body.action === "string" ? body.action.trim() : "";
  const tripRoot = ctx.userDataRoot ?? ctx.dataRoot;
  const rules = loadTripwires(tripRoot);

  if (action === "upsert") {
    const kindRaw = typeof body.kind === "string" ? body.kind.trim() : "stock";
    if (!VALID_KINDS.has(kindRaw as TripwireKind)) {
      throw new ServiceError("bad_request", "类型必须是 stock 或 futures");
    }
    const kind = kindRaw as TripwireKind;

    const rawSym = typeof body.symbol === "string" ? body.symbol : "";
    const symbol = normSymbol(rawSym, kind);
    if (!symbol || symbol.length > 24 || /\s/.test(symbol)) {
      throw new ServiceError("bad_request", "标的代号不能为空、不能含空格且不超过 24 个字符");
    }

    const opRaw = typeof body.op === "string" ? body.op.trim() : "";
    if (!VALID_OPS.has(opRaw as TripwireOperator)) {
      throw new ServiceError("bad_request", "条件运算符必须是 gte / lte / chg_gte / chg_lte");
    }
    const op = opRaw as TripwireOperator;

    const threshold = typeof body.threshold === "number" ? body.threshold : Number(body.threshold);
    if (!Number.isFinite(threshold)) {
      throw new ServiceError("bad_request", "阈值必须是有效数字");
    }
    if ((op === "gte" || op === "lte") && threshold < 0) {
      throw new ServiceError("bad_request", "价格阈值不能为负数");
    }

    const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : "";
    const enabled = typeof body.enabled === "boolean" ? body.enabled : true;
    const editId = typeof body.id === "string" ? body.id.trim() : "";

    let next: TripwireRule[];
    let saved: TripwireRule;
    if (editId && rules.some((r) => r.id === editId)) {
      next = rules.map((r) =>
        r.id !== editId ? r : { ...r, symbol, name: name || r.name, kind, op, threshold, note, enabled },
      );
      saved = next.find((r) => r.id === editId)!;
    } else {
      if (rules.length >= TRIPWIRE_MAX_RULES) {
        throw new ServiceError("bad_request", `最多保存 ${TRIPWIRE_MAX_RULES} 条绊线规则`);
      }
      saved = {
        id: crypto.randomUUID(),
        symbol,
        name: name || symbol,
        kind,
        op,
        threshold,
        note,
        enabled,
        created_at: new Date().toISOString(),
        last_triggered_at: null,
        last_value: null,
      };
      next = [saved, ...rules];
    }
    saveTripwires(tripRoot, next);
    return { rules: next, saved };
  }

  if (action === "toggle") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const target = rules.find((r) => r.id === id);
    if (!target) throw new ServiceError("not_found", "没有这条绊线规则");
    const nextEnabled = typeof body.enabled === "boolean" ? body.enabled : !target.enabled;
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: nextEnabled } : r));
    saveTripwires(tripRoot, next);
    return { rules: next };
  }

  if (action === "delete") {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const next = rules.filter((r) => r.id !== id);
    if (next.length === rules.length) throw new ServiceError("not_found", "没有这条绊线规则");
    saveTripwires(tripRoot, next);
    return { rules: next };
  }

  if (action === "evaluate") {
    const ignoreCooldown = body.ignoreCooldown === true;
    const res = await evaluateEnabledTripwires(ctx, signal, { respectCooldown: !ignoreCooldown });
    return {
      rules: res.rules,
      checked: res.checked,
      triggered: res.hits.map((h) => ({
        id: h.rule.id,
        symbol: h.rule.symbol,
        name: h.rule.name,
        detail: h.outcome.detail,
        note: h.rule.note,
      })),
      warnings: res.warnings,
      evaluated_at: new Date().toISOString(),
    };
  }

  throw new ServiceError("bad_request", "未知操作：请传 upsert / toggle / delete / evaluate");
}

export async function tripwireCheckJob(j: JobContext): Promise<JobResult> {
  const res = await evaluateEnabledTripwires(j.ctx, j.signal, {
    nowMs: j.now.getTime(),
    respectCooldown: !j.manual,
  });
  if (res.checked === 0) {
    return { messages: [], note: "没有已启用的条件绊线" };
  }
  if (res.hits.length === 0) {
    const warnSuffix = res.warnings.length ? `（${res.warnings.length} 项取数告警）` : "";
    return { messages: [], note: `已检查 ${res.checked} 条启用绊线，暂无触发${warnSuffix}` };
  }

  const lines = res.hits.map(({ rule, outcome }) => {
    const head = `${rule.name && rule.name !== rule.symbol ? `${rule.name} ` : ""}${rule.symbol}`;
    const plan = rule.note ? `｜预设应对：${rule.note}` : "";
    return `- ${head}：${outcome.detail}${plan}`;
  });
  if (res.warnings.length > 0) {
    lines.push(`部分行情取数受限：${res.warnings[0]}`);
  }

  const hitIds = res.hits.map((h) => h.rule.id).sort().join(",");
  const msg: NotifyMessage = {
    title: `条件绊线触发 ${j.day}（${res.hits.length} 条）`,
    lines,
    link: "/inbox",
    dedupeKey: `tripwire:${j.day}:${hitIds}`,
  };
  return {
    messages: [msg],
    note: `触发 ${res.hits.length}/${res.checked} 条绊线`,
  };
}
