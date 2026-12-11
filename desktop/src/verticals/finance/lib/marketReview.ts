/**
 * 每日复盘这一屏的解析:Core 页面查询 `/page/review` 一次取回的各块信封 → 页面和复盘提示词要的数。
 *
 * 🔴 只做取数与固定公式的换算(合计、比例、均值、中位数、交集、差值),**不下判断**:
 *    不说强弱、不说该不该。两个派生标签(涨跌面、题材热度)按写死的阈值算,阈值就写在这里,可复算、可争论。
 * 🔴 取不到就是 null,不拿 0 冒充;块没取到(failed / missing)时它的信封一条都不用。
 * 🔴 各块的「数据日」各自算、各自显示:涨跌分布 / 板块资金 / 成交额榜三个源只给当天,
 *    盘中看上一个交易日时它们是今天此刻的快照 —— 和业务日不是同一天,页面要标出来;
 *    人气飙升榜更彻底(官方没有日期入参、没有历史),永远只有「取数那一刻」的值。
 */
import { num, rows, scalar, str, type Envelope, type PageBlock, type PageResult, type Row } from "./backend.ts";
// 百分比格式化全垂类一份(2026-10-16 全检十一):名字里带单位,别再把"百分数"和"0..1 小数"传混
import { pctPlain, pctShare, pctValue } from "./pct.ts";

export type ReviewBlockId =
  | "sentiment" | "zt_pool" | "yzt" | "ladder" | "auction" | "anomaly" | "reason" | "dragon"
  | "breadth" | "board_flow" | "stock_flow" | "turnover" | "hot_surge"
  | "trend" | "margin" | "valuation" | "bond";

/** 只给当天、不认日期的块 */
export const REALTIME_BLOCKS: readonly ReviewBlockId[] = ["breadth", "board_flow", "turnover", "hot_surge"];

const DAY = /^\d{4}-\d{2}-\d{2}/;

export function blockOf(page: PageResult | null, id: ReviewBlockId): PageBlock | undefined {
  return page?.blocks.find((b) => b.id === id);
}

/** 块的信封;块没取到(failed / missing)或信封不成形时给 undefined —— 失败信封里的证据不拿来用 */
export function blockEnv(page: PageResult | null, id: ReviewBlockId): Envelope | undefined {
  const b = blockOf(page, id);
  if (!b || b.status === "failed" || b.status === "missing") return undefined;
  const env = b.envelope as unknown as Envelope;
  return Array.isArray(env?.evidence) ? env : undefined;
}

/** 这块数据是哪一天的:信封 extra.date 优先,否则取证据里最新的日期 */
export function dataDay(env: Envelope | undefined): string | null {
  if (!env) return null;
  const d = env.extra?.date;
  if (typeof d === "string" && DAY.test(d)) return d.slice(0, 10);
  let best: string | null = null;
  for (const e of env.evidence) {
    const p = String(e.period ?? "").slice(0, 10);
    if (DAY.test(p) && (!best || p > best)) best = p;
  }
  return best;
}

/** 信封里写明缺了什么(missing 的 reason),给页面和提示词照抄 */
export function missingReasons(env: Envelope | undefined): string[] {
  return (env?.missing ?? [])
    .map((m) => (m && typeof m === "object" ? String((m as { reason?: unknown }).reason ?? "") : String(m ?? "")))
    .filter(Boolean);
}

const sum = (xs: (number | null)[]): number | null => (xs.length && xs.every((x) => x !== null) ? (xs as number[]).reduce((a, b) => a + b, 0) : null);
const r2 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const ratio = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const code6 = (s: string) => (/^\d{6}$/.test(s) ? s : "");

/* ---------- 涨跌面 ---------- */

/**
 * 涨跌面标签:上涨家数 ÷(上涨 + 下跌)。<30% 冰点 · <45% 偏弱 · <55% 中性 · <70% 偏强 · 其余 普涨。
 * 是我们按公开家数算的派生标签,不是取数层给的;换阈值就是换定义,不要在别处另写一套。
 */
export const BREADTH_RULE = "上涨家数 ÷(上涨 + 下跌):低于 30% 冰点 · 30–45% 偏弱 · 45–55% 中性 · 55–70% 偏强 · 70% 以上普涨";
export function breadthLabel(up: number | null, down: number | null): string {
  if (up === null || down === null || up + down === 0) return "";
  const r = up / (up + down);
  return r < 0.3 ? "冰点" : r < 0.45 ? "偏弱" : r < 0.55 ? "中性" : r < 0.7 ? "偏强" : "普涨";
}

export interface BreadthBucket { key: number; label: string; count: number }
export interface ExchangeBreadth { market: "SH" | "SZ" | "BJ"; name: string; up: number | null; down: number | null; flat: number | null; amount: number | null }
export interface Breadth {
  date: string | null;
  /** 涨停 → 跌停,23 档 */
  buckets: BreadthBucket[];
  up: number | null; down: number | null; flat: number | null;
  limitUp: number | null; limitDown: number | null;
  /** 涨 5% 以上(含涨停)/ 跌 5% 以上(含跌停)的家数 */
  up5: number | null; down5: number | null;
  /** 上涨 ÷(上涨 + 下跌),0–1 */
  upShare: number | null;
  label: string;
  exchanges: ExchangeBreadth[];
  /** 沪深京三所成交额合计(元);任一所没取到就不合计 */
  amount: number | null;
}
const EX_NAME = { SH: "沪市", SZ: "深市", BJ: "北交所" } as const;

export function parseBreadth(env: Envelope | undefined): Breadth | null {
  if (!env) return null;
  const all = rows(env);
  const buckets: BreadthBucket[] = all
    .filter((r) => r.key.startsWith("dist|"))
    .map((r) => ({ key: Number(r.key.slice(5)), label: r.note || r.key.slice(5), count: num(r.fields.market_dist_count) }))
    .filter((b): b is BreadthBucket => Number.isInteger(b.key) && b.count !== null)
    .sort((a, b) => b.key - a.key);
  const pick = (f: (k: number) => boolean) => (buckets.length ? buckets.filter((b) => f(b.key)).reduce((n, b) => n + b.count, 0) : null);
  const up = pick((k) => k >= 1);
  const down = pick((k) => k <= -1);
  const exchanges: ExchangeBreadth[] = (["SH", "SZ", "BJ"] as const).map((m) => {
    const r = all.find((x) => x.key === `exchange|${m}`);
    return {
      market: m, name: EX_NAME[m],
      up: num(r?.fields.market_up_count), down: num(r?.fields.market_down_count),
      flat: num(r?.fields.market_flat_count), amount: num(r?.fields.market_turnover_amount),
    };
  });
  const upShare = ratio(up, up === null || down === null ? null : up + down);
  return {
    date: dataDay(env),
    buckets,
    up, down,
    flat: pick((k) => k === 0),
    limitUp: buckets.find((b) => b.key === 11)?.count ?? null,
    limitDown: buckets.find((b) => b.key === -11)?.count ?? null,
    up5: pick((k) => k >= 6),
    down5: pick((k) => k <= -6),
    upShare,
    label: breadthLabel(up, down),
    exchanges,
    amount: sum(exchanges.map((x) => x.amount)),
  };
}

/* ---------- 短线情绪 ---------- */

/**
 * 题材热度标签:按涨停家数与最高连板。<20 冰点;20–39 普通(最高连板 ≥5 算活跃);40–69 活跃;≥70 亢奋。
 * 同样是派生标签、阈值写死。
 */
export const SPECULATION_RULE = "涨停家数:少于 20 冰点 · 20–39 普通(最高连板 ≥ 5 时算活跃)· 40–69 活跃 · 70 及以上亢奋";
export function speculationLabel(zt: number | null, maxBoards: number | null, boardsComplete = true): string {
  if (zt === null) return "";
  if (zt < 20) return "冰点";
  if (zt < 40) {
    if (maxBoards !== null && maxBoards >= 5) return "活跃";
    // 最高连板没取到、或涨停池只有一部分有连板数:分不出「普通」还是「活跃」,不给标签(第四轮审计 C6)
    return maxBoards === null || !boardsComplete ? "" : "普通";
  }
  return zt < 70 ? "活跃" : "亢奋";
}

export interface PoolStock {
  code: string; name: string; industry: string;
  boards: number | null; pct: number | null; price: number | null;
  amount: number | null; floatCap: number | null; turnover: number | null;
  sealFund: number | null; maxSealFund: number | null; breakTimes: number | null;
  firstSeal: string | null;
  /** 同花顺题材归因原文(市场叙事,不是核验过的因果);没有是空串 */
  reason: string;
}
export interface PromotionTier { from: number; label: string; base: number; promoted: number; rate: number | null }
export interface ShortTerm {
  date: string | null;
  /** 三份取数各自的数据日：卡片标题按各自的标，一份过时了不被另一份的日期盖住 */
  dates: { sentiment: string | null; zt: string | null; yzt: string | null };
  zt: number | null; zb: number | null; dt: number | null;
  /** 封板率 = 涨停 ÷(涨停 + 炸板),0–1 */
  sealRate: number | null;
  maxBoards: number | null;
  lianban: number | null;
  /** 今天的涨停按连板数分层:首板 / 2 板 / 3 板 / 4 板及以上 */
  ladder: { boards: number; count: number; plus: boolean }[];
  /** 今天涨停池全部个股,连板数 → 首封早的在前 */
  stocks: PoolStock[];
  label: string;
  /** 昨天涨停的那批今天的表现(赚钱效应);池没取到是 null */
  yesterday: {
    count: number | null; n: number;
    avg: number | null; median: number | null;
    up: number; down: number; upShare: number | null;
    /** 今天跌 5% 以上 / 跌 9% 以上的只数 */
    loss5: number; loss9: number;
  } | null;
  /** 晋级:昨天 k 板的,今天又涨停的比例。两个池有一个没取全就不算(交集会少算) */
  promotion: PromotionTier[] | null;
  /**
   * 同花顺**官方页面档位口径**的晋级率(首板 / 2 / 3 / 4 / 5 板及以上)。
   * 🔴 与上面 `promotion`(逐只连板数算的)不是同一套基数,别混着读:两个都摆在提示词里,
   *    对不上时按「口径不同」写,而不是挑一个当"真值"。
   */
  officialPromotion: { label: string; rate: number; count: number | null }[];
  promotionAll: { base: number; promoted: number; rate: number | null } | null;
  promotionGap: string;
}

const POOL_NOTE = /^(\d{6})\s+(\S+)\s+(\S+)/;
const SEAL = /首封\s+(\d{2}:\d{2})(?::\d{2})?/;
/**
 * 「池子齐不齐」—— 晋级是两个池求**交集**,缺的是"行",不是"某一列"。
 * 🔴 不能拿信封 status 当判据:源不含某一列(比如官方涨停池不含逐股开板次数)时 status 会是 partial,
 *    而那一列跟晋级毫无关系 —— 用它判会把本来算得出来的晋级停掉,还显示"池子只取到一部分"。
 * 判据:取数层写在 `extra` 里的 rows_total / rows_returned(池里共几只、放出来几只);没写就退回 status。
 */
export function poolComplete(b: PageBlock | undefined): boolean {
  if (!b || b.status === "failed" || b.status === "missing") return false;
  const extra = (b.envelope as { extra?: { rows_total?: unknown; rows_returned?: unknown } } | undefined)?.extra;
  const total = typeof extra?.rows_total === "number" ? extra.rows_total : null;
  const returned = typeof extra?.rows_returned === "number" ? extra.rows_returned : null;
  if (total !== null && returned !== null) return returned >= total;
  return b.status === "ok";
}
/** 首封时间:优先取字段 `pool_first_seal`(同花顺 dataapi 涨停池口径,HH:MM:SS),没有才回落到 note 里的「首封 HH:MM」 */
const firstSealOf = (r: Row): string | null => {
  const f = str(r.fields.pool_first_seal).trim();
  return (f ? f.slice(0, 5) : null) ?? r.note.match(SEAL)?.[1] ?? null;
};
/**
 * 行业:**只认字段** `pool_industry`(东财 push2ex 才有,本部署取不到 ⇒ 空)。
 * 🔴 不能再从 note 的第三个 token 取:同花顺那条 note 的第三个 token 是「5板」,取出来行业列会显示「5板」
 *    (2026-10-15 线上就是这样)。缺就整列不出,由页面按"没有一行有行业"隐藏。
 */
const industryOf = (r: Row): string => str(r.fields.pool_industry).trim();

export function parseReasons(env: Envelope | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rows(env)) {
    const t = str(r.fields.strong_stock_reason).trim();
    if (code6(r.key) && t && !m.has(r.key)) m.set(r.key, t);
  }
  return m;
}

export function parseShortTerm(page: PageResult | null, reasons = parseReasons(blockEnv(page, "reason"))): ShortTerm | null {
  const sent = blockEnv(page, "sentiment");
  const zt = blockEnv(page, "zt_pool");
  const yzt = blockEnv(page, "yzt");
  if (!sent && !zt && !yzt) return null;

  const stocks: PoolStock[] = rows(zt)
    .filter((r) => code6(r.key))
    .map((r) => {
      const m = POOL_NOTE.exec(r.note.trim());
      return {
        code: r.key, name: m?.[2] ?? "", industry: industryOf(r),
        boards: num(r.fields.pool_limit_days), pct: num(r.fields.pool_change_pct), price: num(r.fields.pool_price),
        amount: num(r.fields.pool_amount), floatCap: num(r.fields.pool_float_cap), turnover: num(r.fields.pool_turnover),
        sealFund: num(r.fields.pool_seal_fund), maxSealFund: num(r.fields.pool_seal_fund_max), breakTimes: num(r.fields.pool_break_times),
        firstSeal: firstSealOf(r),
        // 题材:优先用「强势股原因」块的;它没回时(那个源间歇可达)退池子自带的 pool_reason(官方口径),
        // 都没有才留空 —— 别让一列题材因为另一个源抖动而整列消失
        reason: reasons.get(r.key) || str(r.fields.pool_reason).trim(),
      };
    })
    .sort((a, b) => (b.boards ?? 0) - (a.boards ?? 0) || (a.firstSeal ?? "99").localeCompare(b.firstSeal ?? "99") || a.code.localeCompare(b.code));

  const ztN = num(scalar(sent, "limit_up_count")) ?? num(scalar(zt, "limit_up_pool_count"));
  const zbN = num(scalar(sent, "break_board_count"));
  const dtN = num(scalar(sent, "limit_down_count"));
  const known = stocks.filter((s) => s.boards !== null);
  const maxBoards = zt ? (known.length ? Math.max(...known.map((s) => s.boards!)) : null) : null;

  const tier = new Map<number, number>();
  for (const s of known) tier.set(Math.min(s.boards!, 4), (tier.get(Math.min(s.boards!, 4)) ?? 0) + 1);
  const ladder = [...tier.entries()].sort((a, b) => b[0] - a[0]).map(([boards, count]) => ({ boards, count, plus: boards === 4 }));

  let yesterday: ShortTerm["yesterday"] = null;
  const yRows = rows(yzt).filter((r) => code6(r.key));
  const pcts = yRows.map((r) => num(r.fields.pool_change_pct)).filter((x): x is number => x !== null);
  // 池子取到了但一只今天的涨跌都没有（空表 / 只取到一部分）：是不知道，不是「0 涨 0 跌」
  if (yzt && pcts.length) {
    const up = pcts.filter((x) => x > 0).length;
    const down = pcts.filter((x) => x < 0).length;
    yesterday = {
      count: num(scalar(yzt, "yesterday_limit_up_pool_count")),
      n: pcts.length,
      avg: pcts.length ? r2(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
      median: r2(median(pcts)),
      up, down,
      upShare: pcts.length ? up / pcts.length : null,
      loss5: pcts.filter((x) => x <= -5).length,
      loss9: pcts.filter((x) => x <= -9).length,
    };
  }

  // 官方页面档位晋级率(同花顺):record_key = board|one/two/three/four/five_plus
  const OFFICIAL_LEVEL: Record<string, string> = { one: "首板", two: "2 板", three: "3 板", four: "4 板", five_plus: "5 板及以上" };
  const officialPromotion: ShortTerm["officialPromotion"] = [];
  if (sent) {
    for (const r of rows(sent)) {
      const lv = r.key.startsWith("board|") ? r.key.slice(6) : "";
      const rate = num(r.fields.board_promotion_rate);
      if (!lv || rate === null) continue;
      officialPromotion.push({ label: OFFICIAL_LEVEL[lv] ?? lv, rate, count: num(r.fields.board_stock_count) });
    }
  }

  // 晋级:昨天的连板数 pool_y_limit_days 分层,和今天涨停池的代码求交集
  let promotion: PromotionTier[] | null = null;
  let promotionAll: ShortTerm["promotionAll"] = null;
  let promotionGap = "";
  const ztBlock = blockOf(page, "zt_pool");
  const yBlock = blockOf(page, "yzt");
  if (!zt || !yzt) promotionGap = `${!zt ? "今天的涨停池" : "昨天的涨停池"}没取到,算不了晋级`;
  else if (!poolComplete(ztBlock) || !poolComplete(yBlock)) promotionGap = "涨停池只取到一部分,交集会少算,这次不算晋级";
  else {
    const today = new Set(stocks.map((s) => s.code));
    const by = new Map<number, { base: number; promoted: number }>();
    let base = 0, promoted = 0;
    for (const r of yRows) {
      const hit = today.has(r.key);
      base++;
      if (hit) promoted++;
      const k = num(r.fields.pool_y_limit_days);
      if (k === null || k < 1) continue;
      const t = Math.min(Math.round(k), 4);
      const cur = by.get(t) ?? { base: 0, promoted: 0 };
      by.set(t, { base: cur.base + 1, promoted: cur.promoted + (hit ? 1 : 0) });
    }
    const LABEL: Record<number, string> = { 1: "首板 → 2 板", 2: "2 板 → 3 板", 3: "3 板 → 4 板", 4: "4 板及以上 → 再涨停" };
    promotion = [1, 2, 3, 4].filter((k) => by.has(k)).map((k) => {
      const t = by.get(k)!;
      return { from: k, label: LABEL[k]!, base: t.base, promoted: t.promoted, rate: ratio(t.promoted, t.base) };
    });
    promotionAll = { base, promoted, rate: ratio(promoted, base) };
  }

  return {
    date: dataDay(sent) ?? dataDay(zt) ?? dataDay(yzt),
    dates: { sentiment: dataDay(sent), zt: dataDay(zt), yzt: dataDay(yzt) },
    zt: ztN, zb: zbN, dt: dtN,
    sealRate: ratio(ztN, ztN === null || zbN === null ? null : ztN + zbN),
    maxBoards,
    lianban: zt ? known.filter((s) => s.boards! >= 2).length : null,
    ladder,
    stocks,
    label: speculationLabel(ztN, maxBoards, blockOf(page, "zt_pool")?.status === "ok" && known.length === stocks.length),
    yesterday,
    promotion,
    promotionAll,
    promotionGap,
    officialPromotion,
  };
}

/* ---------- 中长线:指数趋势 / 量能 ---------- */

export interface IndexTrend {
  code: string; name: string; date: string | null;
  close: number | null; chg: number | null;
  r5: number | null; r20: number | null; r60: number | null; r250: number | null; ytd: number | null;
  ma20: number | null; ma60: number | null; ma250: number | null;
  high250: number | null; high250Date: string | null; low250: number | null; low250Date: string | null;
  offHigh: number | null;
}
export interface Trend {
  date: string | null;
  indices: IndexTrend[];
  /** 沪深两市成交额,旧 → 新(元) */
  amounts: { date: string; total: number }[];
  amountDate: string | null;
  lastAmount: number | null;
  ma20: number | null; ma60: number | null;
  /** 最新一天成交额比 20 / 60 日均值高(+)低(−)多少 %;最新一根是盘中没收完的时为 null(半天的量不和整天比) */
  vsMa20: number | null; vsMa60: number | null;
  /** 最新一根是今天盘中、还没收完 —— 这时 ma20 / ma60 是截至上一个交易日、不含它的 */
  partial: boolean;
  /** 盘中这一根的取数时刻(HH:MM,北京时间);取数层给才显示「实时 HH:MM」 */
  partialAt: string | null;
  /**
   * 最新一根是**腾讯快照实时口径**(不是交易所官方逐日)。盘中它是"还没收完的今天";
   * 收盘后官方只发了单侧(沪市先发、深市当晚才发)时,它也是当天**最新**的那份 ——
   * 卡片要标出来(「快照 HH:MM」),别让人把快照口径当成官方数。
   */
  realtimeAt: string | null;
  /** 盘中时的上一个交易日成交额(收完的那天) */
  prevAmount: number | null; prevAmountDate: string | null;
  missing: string[];
}
const IDX_NOTE = /^(.+?)\((\d{6})\)/;
const AT_DATE = /日期=(\d{4}-\d{2}-\d{2})/;

/** `partialDay`:盘中看今天时传今天的日期 —— 最新一根是那天就当没收完 */
export function parseTrend(env: Envelope | undefined, partialDay: string | null = null): Trend | null {
  if (!env) return null;
  const all = rows(env);
  const indices: IndexTrend[] = all.filter((r) => r.key.startsWith("index|")).map((r) => {
    const f = r.fields;
    const m = IDX_NOTE.exec(r.note);
    return {
      code: r.key.slice(6), name: m?.[1] ?? r.key.slice(6), date: f.index_close?.period?.slice(0, 10) ?? null,
      close: num(f.index_close), chg: num(f.index_change_pct),
      r5: num(f.index_return_5d), r20: num(f.index_return_20d), r60: num(f.index_return_60d), r250: num(f.index_return_250d), ytd: num(f.index_return_ytd),
      ma20: num(f.index_ma20), ma60: num(f.index_ma60), ma250: num(f.index_ma250),
      high250: num(f.index_high_250d), high250Date: AT_DATE.exec(f.index_high_250d?.note ?? "")?.[1] ?? null,
      low250: num(f.index_low_250d), low250Date: AT_DATE.exec(f.index_low_250d?.note ?? "")?.[1] ?? null,
      offHigh: num(f.index_off_high_250d_pct),
    };
  });
  const amounts = all
    .filter((r) => DAY.test(r.key.slice(7)) && r.key.startsWith("amount|"))
    .map((r) => ({ date: r.key.slice(7, 17), total: num(r.fields.market_amount_total) }))
    .filter((x): x is { date: string; total: number } => x.total !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
  const avg = all.find((r) => r.key === "amount|avg");
  const last = amounts.at(-1) ?? null;
  const partial = !!partialDay && last?.date === partialDay;
  // 盘中:均值用不含今天的那组(取数层给的 _prior;没给就用已收完的日子自己算,不够天数就是 null)
  const prior = (n: 20 | 60) => num(avg?.fields[`market_amount_ma${n}_prior`])
    ?? (amounts.length - 1 >= n ? amounts.slice(-n - 1, -1).reduce((s, x) => s + x.total, 0) / n : null);
  const ma20 = partial ? prior(20) : num(avg?.fields.market_amount_ma20);
  const ma60 = partial ? prior(60) : num(avg?.fields.market_amount_ma60);
  const pctVs = (ma: number | null) => (!partial && last && ma ? r2((last.total / ma - 1) * 100) : null);
  const prev = partial ? amounts.at(-2) ?? null : null;
  // 今日实时那一根的取数时刻(取数层给;用于把卡片标成「实时 HH:MM」/「快照 HH:MM」)
  // 🔴 只认**与最新一根同一天**的那条:官方数发全后实时那根会被替换掉,别拿旧日子的时刻冒充
  const atEv = last ? all.find((r) => r.key === `amount|${last.date}` && r.fields.market_amount_today_at !== undefined) : undefined;
  const realtimeAt = atEv ? str(atEv.fields.market_amount_today_at) || null : null;
  return {
    date: indices.map((x) => x.date).filter(Boolean).sort().at(-1) ?? null,
    indices, amounts,
    amountDate: last?.date ?? null, lastAmount: last?.total ?? null,
    ma20, ma60, vsMa20: pctVs(ma20), vsMa60: pctVs(ma60),
    partial, partialAt: partial ? realtimeAt : null,
    realtimeAt,
    prevAmount: prev?.total ?? null, prevAmountDate: prev?.date ?? null,
    missing: missingReasons(env),
  };
}

/** 收盘在均线上方 / 下方;缺数据是 null。只是位置关系,不是判断 */
export const aboveMa = (close: number | null, ma: number | null): boolean | null => (close === null || ma === null ? null : close >= ma);

/* ---------- 两融 ---------- */

export interface Margin {
  date: string | null;
  balance: number | null; financing: number | null; short: number | null;
  floatPct: number | null; netBuy: number | null; financingBuy: number | null;
  /** 旧 → 新 */
  series: { date: string; balance: number | null; netBuy: number | null }[];
  /** 两融余额比 5 / 20 个交易日前多(+)少(−)多少元;那一天没有就 null */
  chg5: number | null; chg20: number | null;
  /** 最近 5 个交易日融资净买入合计;有一天没取到就不合计 */
  netBuy5: number | null;
}
export function parseMargin(env: Envelope | undefined): Margin | null {
  if (!env) return null;
  const all = rows(env);
  const series = all
    .filter((r) => DAY.test(r.key.slice(7)) && r.key.startsWith("margin|"))
    .map((r) => ({ date: r.key.slice(7, 17), balance: num(r.fields.market_margin_balance), netBuy: num(r.fields.market_financing_net_buy) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const lt = all.find((r) => r.key === "margin|latest")?.fields ?? {};
  const last = series.at(-1);
  const back = (n: number) => {
    const a = series.at(-1)?.balance ?? null;
    const b = series.length > n ? series[series.length - 1 - n]!.balance : null;
    return a === null || b === null ? null : a - b;
  };
  return {
    date: last?.date ?? lt.market_financing_balance?.period?.slice(0, 10) ?? null,
    balance: last?.balance ?? null,
    financing: num(lt.market_financing_balance), short: num(lt.market_short_balance),
    floatPct: num(lt.market_financing_float_pct), financingBuy: num(lt.market_financing_buy),
    netBuy: last?.netBuy ?? null,
    series,
    chg5: back(5), chg20: back(20),
    netBuy5: series.length >= 5 ? sum(series.slice(-5).map((x) => x.netBuy)) : null,
  };
}

/* ---------- 估值与国债 ---------- */

export interface Valuation {
  date: string | null;
  /** 沪深300 市盈率(TTM)/ 市净率 / 股息率 —— 蛋卷基金口径,单一口径 */
  pe: number | null; pb: number | null; dy: number | null;
  /** PE / PB 的近十年分位(小数:0.5532 = 55.32%) */
  pePercentile: number | null; pbPercentile: number | null;
  y10: number | null; y10Date: string | null;
  /** 盈利收益率 = 1 ÷ 市盈率(%) */
  ey: number | null;
  /** 股息率 − 10 年国债(百分点) */
  dySpread: number | null;
  /** 盈利收益率 − 10 年国债(百分点) */
  eySpread: number | null;
}
export function parseValuation(val: Envelope | undefined, bond: Envelope | undefined): Valuation | null {
  if (!val && !bond) return null;
  // 🔴 源换成蛋卷基金后是**当日快照**:一行(record_key = 指数代码:日期,如 SH000300:2026-10-15),多个字段同一行。
  //    字段名与中证指标文件**不共用** —— 中证的 index_pe_total / index_dividend_yield_total(总股本 / 计算用股本两种口径)
  //    不再出现,这里只认蛋卷的 index_pe_ttm / index_pb / index_dividend_yield。换源时前端没跟着改,
  //    PE / 股息率就永远是「—」(数据在信封里,只是字段名对不上)。
  const vr = rows(val).filter((r) => DAY.test(r.key.split(":")[1] ?? "")).sort((a, b) => a.key.localeCompare(b.key)).at(-1);
  const br = rows(bond).find((r) => r.fields.yield_10y);
  const pe = num(vr?.fields.index_pe_ttm);
  const dy = num(vr?.fields.index_dividend_yield);
  const y10 = num(br?.fields.yield_10y);
  const ey = pe && pe > 0 ? r2(100 / pe) : null;
  return {
    date: vr?.key.split(":")[1]?.slice(0, 10) ?? null,
    pe, pb: num(vr?.fields.index_pb), dy,
    pePercentile: num(vr?.fields.index_pe_percentile), pbPercentile: num(vr?.fields.index_pb_percentile),
    y10, y10Date: br?.fields.yield_10y?.period?.slice(0, 10) ?? null,
    ey,
    dySpread: dy === null || y10 === null ? null : r2(dy - y10),
    eySpread: ey === null || y10 === null ? null : r2(ey - y10),
  };
}

/* ---------- 资金:板块资金 / 成交额榜 / 龙虎榜 ---------- */

export interface BoardFlowRow { name: string; pct: number | null; net: number | null; leader: string }
export interface BoardFlow { source: "东财" | "新浪"; date: string | null; rows: BoardFlowRow[] }
const SINA_LEADER = /领涨\s+(\S+)\s+(-?[\d.]+)%/;

/** 东财主力净额 / 新浪「流入 − 流出」两种口径都认;按净额从大到小 */
export function parseBoardFlow(env: Envelope | undefined): BoardFlow | null {
  if (!env) return null;
  const all = rows(env);
  const sina = all.some((r) => r.fields.board_net_sina);
  const out = all.map((r) => {
    const name = r.note.split(/\s+排名/)[0]!.trim() || r.key;
    if (sina) {
      const m = SINA_LEADER.exec(r.note);
      return { name, pct: num(r.fields.board_change_pct_sina), net: num(r.fields.board_net_sina), leader: m ? `${m[1]} ${r2(Number(m[2]))}%` : "" };
    }
    return { name, pct: num(r.fields.board_change_pct_today), net: num(r.fields.board_main_net_today), leader: "" };
  }).filter((x) => x.net !== null || x.pct !== null);
  out.sort((a, b) => (b.net ?? -Infinity) - (a.net ?? -Infinity));
  return { source: sina ? "新浪" : "东财", date: dataDay(env), rows: out };
}

/* ---------- 连板天梯 / 竞价风向标(同花顺官方) ---------- */

/** 天梯档位(与取数层 LADDER_BOARDS 对齐;7 板以上合并) */
export const LADDER_BOARDS: readonly { key: string; label: string }[] = [
  { key: "two_board", label: "2 板" }, { key: "three_board", label: "3 板" }, { key: "four_board", label: "4 板" },
  { key: "five_board", label: "5 板" }, { key: "six_board", label: "6 板" }, { key: "seven_over", label: "7 板及以上" },
];
export interface LadderRow { key: string; label: string; cells: { count: number; names: string[] }[]; nextRate: number | null; nextDate: string | null }
export interface Ladder { dates: string[]; rows: LadderRow[] }
/**
 * 连板天梯:逐日逐档的家数 + 成员名(`board_ladder_count` 的 note 里有成员)+ 该档**次日晋级率**。
 * 🔴 上游文档写「每档最多 4 只」,但**实测不成立**(2026-10-14 的 2 板档给了 11 只)⇒ 家数就是实际返回的家数,不标「≥」。
 */
export function parseLadder(env: Envelope | undefined): Ladder | null {
  if (!env) return null;
  const dates = Array.isArray((env.extra as { dates?: unknown } | undefined)?.dates) ? (env.extra as { dates: string[] }).dates : [];
  const days = dates.slice(0, 5);                       // 页面只画最近 5 天(更早的在证据/raw 里)
  const counts = new Map<string, { count: number; names: string[] }>();
  const rates = new Map<string, { rate: number; date: string }>();
  for (const e of env.evidence) {
    const key = String(e.record_key ?? "");
    const date = String(e.period ?? "").slice(0, 10);
    if (e.field === "board_ladder_count" && key.startsWith("ladder|")) {
      const board = key.split("|")[2] ?? "";
      const names = /成员:(.*)$/.exec(String(e.note ?? ""))?.[1]?.split("、") ?? [];
      counts.set(`${date}|${board}`, { count: num(e) ?? 0, names });
    } else if (e.field === "board_ladder_nextday_rate" && key.startsWith("ladder_next|")) {
      const board = key.split("|")[2] ?? "";
      const r = num(e);
      if (r !== null) rates.set(board, { rate: r, date });
    }
  }
  if (!counts.size || days.length === 0) return null;
  const rows: LadderRow[] = LADDER_BOARDS.map(({ key, label }) => {
    const next = rates.get(key);
    return { key, label, nextRate: next?.rate ?? null, nextDate: next?.date ?? null,
             cells: days.map((d) => counts.get(`${d}|${key}`) ?? { count: 0, names: [] }) };
  }).filter((r) => r.cells.some((c) => c.count > 0));
  return rows.length ? { dates: days, rows } : null;
}

export interface AuctionRow { code: string; name: string; pct: number | null; tags: string[]; unmatched: number | null; volumeRatio: number | null }
export interface Auction { date: string | null; fallbackFrom: string | null; rows: AuctionRow[] }
/** 竞价风向标:竞价涨幅 + 标签;`fallbackFrom` 非空 = 该日竞价还没出,显示的是上一个交易日的 */
export function parseAuction(env: Envelope | undefined): Auction | null {
  if (!env) return null;
  const extra = (env.extra ?? {}) as { date?: unknown; fallback_date?: unknown };
  const out: AuctionRow[] = [];
  for (const r of rows(env)) {   // 注意:局部变量不能叫 rows,会遮住同名的透视助手
    const pct = num(r.fields.auction_pct);
    if (pct === null) continue;
    // 名称取到分号 / 空白为止:竞价 note 是「代码 名称;竞价基准日 …;标签:…」,`\\S+` 会把分号后的说明也吞进去
    const m = /^(\d{6})\s+([^;\s]+)/.exec(r.note.trim());
    const tags = /标签:(.*)$/.exec(r.note)?.[1]?.split("、").filter(Boolean) ?? [];
    out.push({ code: m?.[1] ?? r.key, name: m?.[2] ?? "", pct, tags,
               unmatched: num(r.fields.auction_unmatched), volumeRatio: num(r.fields.auction_volume_ratio) });
  }
  if (!out.length) return null;
  return { date: (typeof extra.date === "string" ? extra.date : null), fallbackFrom: (typeof extra.fallback_date === "string" ? extra.fallback_date : null), rows: out };
}

export interface StockFlowRow { code: string; name: string; net: number | null; pct: number | null }
export interface StockFlow { date: string | null; inflow: StockFlowRow[]; outflow: StockFlowRow[] }
/**
 * 个股主力净额榜(腾讯快照口径:主力净流入)。按**净额正负**分流入 / 流出,不按榜单顺序。
 * 🔴 口径与东财「主力净额(超大单 + 大单)」不是同一套,别和行业资金那块的数接起来读。
 */
export function parseStockFlow(env: Envelope | undefined): StockFlow | null {
  if (!env) return null;
  const all = rows(env).map((r) => {
    // 🔴 兼容带 sh/sz/bj 前缀的写法(快照口径的旧信封 / 旧缓存):只认 6 位会让名称位退化成代码
    //    (`sh688825 sh688825`,2026-10-16 线上实测)。取数层现在也统一成 6 位 —— 两道都要,
    //    与成交额榜 TURN_NOTE 兼容前缀是同一个先例(2026-10-15「成交额榜只剩代码」的教训)。
    const m = /^(?:sh|sz|bj)?(\d{6})\s+(\S+)/.exec(r.note.trim());
    const pctM = /涨跌幅\s+(-?[\d.]+)%/.exec(r.note);
    return { code: m?.[1] ?? r.key, name: m?.[2] ?? "", net: num(r.fields.stock_main_net),
             pct: pctM ? Number(pctM[1]) : null };
  }).filter((x) => x.net !== null) as StockFlowRow[];
  if (!all.length) return null;
  const known = [...all].sort((a, b) => b.net! - a.net!);
  return { date: dataDay(env),
           inflow: known.filter((x) => x.net! > 0).slice(0, 10),
           outflow: known.filter((x) => x.net! < 0).slice(-10).reverse() };
}

export interface AnomalyRow { code: string; name: string; content: string; keywords: string[] }
export interface Anomaly { date: string | null; rows: AnomalyRow[] }
/**
 * 当日个股异动原因(同花顺官方,**只有当日**):盘前 / 非交易时段为空 —— 那时返回 null(页面不出这张卡),
 * 不写成"今天没有异动"。
 */
export function parseAnomaly(env: Envelope | undefined): Anomaly | null {
  if (!env) return null;
  const out: AnomalyRow[] = [];
  for (const r of rows(env)) {
    if (r.fields.anomaly_reason === undefined) continue;
    const m = /^(\d{6})\s+(\S+?)(?:;|$)/.exec(r.note.trim());
    const kw = /关键词:(.*)$/.exec(r.note)?.[1]?.split("、").filter(Boolean) ?? [];
    out.push({ code: m?.[1] ?? r.key, name: m?.[2] ?? "", content: str(r.fields.anomaly_reason), keywords: kw });
  }
  return out.length ? { date: dataDay(env), rows: out } : null;
}

export interface HotSurgeRow { code: string; name: string; rank: number | null; heat: number | null; rankChg: number | null; trend: string }
export interface HotSurge { rows: HotSurgeRow[] }
/**
 * 人气飙升榜(同花顺官方):按**热度的变化**排,不是绝对热度。
 * 🔴 官方没有日期入参、没有历史 ⇒ 永远只有"取数那一刻"的值:它不是业务日那天的榜,
 *    页面与提示词都要按「此刻快照」标(同 REALTIME_BLOCKS 里的三个源)。
 */
export function parseHotSurge(env: Envelope | undefined): HotSurge | null {
  if (!env) return null;
  const out: HotSurgeRow[] = [];
  for (const r of rows(env)) {
    const heat = num(r.fields.hot_surge_heat);
    if (heat === null) continue;
    // note:`300308 中际旭创;排名 3;排名变化 +5 名;趋势 上升`
    const head = r.note.trim().match(/^(\d{6})\s+([^;]*)/);
    const chg = r.note.match(/排名变化\s+([+-]?\d+)\s*名/)?.[1];
    const rank = r.note.match(/排名\s+(\d+)/)?.[1];
    out.push({ code: head?.[1] ?? r.key, name: (head?.[2] ?? "").trim(),
               heat, rank: rank ? Number(rank) : null, rankChg: chg ? Number(chg) : null,
               trend: r.note.match(/趋势\s+([^;]+)/)?.[1]?.trim() ?? "" });
  }
  return out.length ? { rows: out } : null;
}

export interface TurnoverRow { code: string; name: string; industry: string; price: number | null; pct: number | null; amount: number | null; mcap: number | null }
/**
 * 东财:`中际旭创(300308)·通信设备;…`;新浪没有行业:`中际旭创(300308);…`。
 * 🔴 代码允许带市场前缀(`sz300308`):腾讯快照口径给的就是带前缀的代码 —— 只认 6 位时整列只剩代码。
 */
const TURN_NOTE = /^(.+?)\((?:sh|sz|bj)?(\d{6})\)(?:·([^;]*))?/;
export function parseTurnover(env: Envelope | undefined): { date: string | null; rows: TurnoverRow[] } | null {
  if (!env) return null;
  const out = rows(env)
    .map((r) => {
      const m = TURN_NOTE.exec(r.note);
      return {
        rank: num(r.fields.turnover_rank) ?? 9999,
        code: m?.[2] ?? r.key.replace(/^stock\|/, ""), name: m?.[1] ?? "", industry: m?.[3] ?? "",
        price: num(r.fields.last_price), pct: num(r.fields.change_pct), amount: num(r.fields.turnover_amount),
        mcap: num(r.fields.market_cap),
      };
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ rank: _r, ...x }) => x);
  return { date: dataDay(env), rows: out };
}

export interface DragonRow { code: string; name: string; reason: string; net: number | null; pct: number | null; hotMoney: number | null }
export interface Dragon {
  date: string | null;
  stocks: number;
  /** 取数层报告的原始记录数；同代码同原因重复上报时可能大于 rows.length */
  entries: number;
  /** 当日全部去重记录；同一只股票的不同上榜理由各保留一行，净额不合计 */
  rows: DragonRow[];
  /** 提示词里仍保留净买 / 净卖两头摘要 */
  buy: DragonRow[];
  sell: DragonRow[];
}
const DRAGON_NOTE = /^(\d{6})\s+([^:]+):(.*)$/;
/**
 * 龙虎榜日榜:同一只可能因几条上榜理由各出现一次(每条的统计区间不同,净额不能相加)⇒ 不合计。
 * `rows` 保留**当天全部去重记录**供页面完整展示；`buy` / `sell` 只用于提示词里的两头摘要。
 * 净买额上游是万元,这里换成元。
 */
export function parseDragon(env: Envelope | undefined, top = 8): Dragon | null {
  if (!env) return null;
  const all: DragonRow[] = rows(env).map((r: Row) => {
    const m = DRAGON_NOTE.exec(r.note);
    const net = num(r.fields.dragon_tiger_market_net_buy);
    // 游资净买额(官方口径,万元→元):我们自己的净买额是整张榜单的,游资那列是"席位里游资的口径"
    const hm = num(r.fields.dragon_tiger_market_hot_money_net);
    return { code: m?.[1] ?? r.key.split("|")[0]!, name: m?.[2]?.trim() ?? "", reason: m?.[3]?.trim() ?? r.key.split("|")[1] ?? "", net: net === null ? null : net * 1e4, pct: num(r.fields.dragon_tiger_market_change_pct), hotMoney: hm === null ? null : hm * 1e4 };
  });
  // rows() 已按 record_key 透视；这里再按「代码 + 上榜原因」兜底合并同一条重复上报。
  const seen = new Set<string>();
  const complete = all.filter((x) => {
    const key = `${x.code}\u0000${x.reason}`;
    return seen.has(key) ? false : (seen.add(key), true);
  }).sort((a, b) => (b.net ?? Number.NEGATIVE_INFINITY) - (a.net ?? Number.NEGATIVE_INFINITY));
  const firstPer = (xs: DragonRow[]) => {
    const seenCode = new Set<string>();
    return xs.filter((x) => (seenCode.has(x.code) ? false : (seenCode.add(x.code), true)));
  };
  const known = complete.filter((x) => x.net !== null);
  return {
    date: dataDay(env),
    stocks: num(scalar(env, "dragon_tiger_market_stocks")) ?? new Set(complete.map((x) => x.code)).size,
    entries: num(scalar(env, "dragon_tiger_market_count")) ?? complete.length,
    rows: complete,
    buy: firstPer(known).filter((x) => x.net! > 0).slice(0, top),
    sell: firstPer([...known].sort((a, b) => a.net! - b.net!)).filter((x) => x.net! < 0).slice(0, top),
  };
}

/* ---------- 整屏 ---------- */

export interface MarketReview {
  breadth: Breadth | null;
  short: ShortTerm | null;
  trend: Trend | null;
  margin: Margin | null;
  valuation: Valuation | null;
  flow: BoardFlow | null;
  stockFlow: StockFlow | null;
  turnover: { date: string | null; rows: TurnoverRow[] } | null;
  hotSurge: HotSurge | null;
  dragon: Dragon | null;
  ladder: Ladder | null;
  auction: Auction | null;
  anomaly: Anomaly | null;
}
export function parseReview(page: PageResult | null): MarketReview {
  const reasons = parseReasons(blockEnv(page, "reason"));
  return {
    breadth: parseBreadth(blockEnv(page, "breadth")),
    short: parseShortTerm(page, reasons),
    trend: parseTrend(blockEnv(page, "trend"), page?.context.live ? page.context.review_date ?? null : null),
    margin: parseMargin(blockEnv(page, "margin")),
    valuation: parseValuation(blockEnv(page, "valuation"), blockEnv(page, "bond")),
    flow: parseBoardFlow(blockEnv(page, "board_flow")),
    stockFlow: parseStockFlow(blockEnv(page, "stock_flow")),
    turnover: parseTurnover(blockEnv(page, "turnover")),
    hotSurge: parseHotSurge(blockEnv(page, "hot_surge")),
    dragon: parseDragon(blockEnv(page, "dragon")),
    ladder: parseLadder(blockEnv(page, "ladder")),
    auction: parseAuction(blockEnv(page, "auction")),
    anomaly: parseAnomaly(blockEnv(page, "anomaly")),
  };
}

/**
 * 这块数据和业务日是不是同一天。只给当天的那三块,盘中看上一个交易日时是今天此刻的快照 ——
 * 返回要写在块标题旁的那句话;同一天(或判断不了)返回空串。
 */
export function staleNote(page: PageResult | null, id: ReviewBlockId, date: string | null): string {
  const biz = page?.context.review_date ?? null;
  if (!biz) return "";
  // 人气飙升榜比另外几个"只给当天"的源更彻底:官方没有日期入参、没有历史,只有"取数那一刻"的值
  if (id === "hot_surge" && page?.context.realtime_matches_review_day === false) {
    return `此刻快照:这个源只有“取数那一刻”的值(没有日期 / 没有历史),不是业务日 ${biz} 那天的榜`;
  }
  if (REALTIME_BLOCKS.includes(id) && page?.context.realtime_matches_review_day === false) {
    return `此刻快照${date ? `(${date})` : ""}:这个源只给当天,和业务日 ${biz} 不是同一天`;
  }
  if (date && date !== biz) return `数据日 ${date}(业务日 ${biz})`;
  return "";
}

/* ---------- 喂给复盘提示词的几行 ---------- */

const pct = pctValue;    // 涨跌幅(已经是百分数)
const share = pctShare;  // 占比(0..1 的小数)
export const yiText = (v: number | null) => (v === null ? "—" : `${(v / 1e8).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 亿`);

/**
 * 每块一行或几行,带数据日;块没取到写【缺口】—— 空着会被模型读成「今天没有」。
 * 派生标签写上规则,让模型引用时带着口径。
 */
export function reviewLines(page: PageResult | null, r: MarketReview): string[] {
  const L: string[] = [];
  const gap = (id: ReviewBlockId, what: string) => { if (page && !blockEnv(page, id)) L.push(`【缺口】${what}这次没取到,不要就它下结论`); };
  const tag = (id: ReviewBlockId, date: string | null) => {
    const s = staleNote(page, id, date);
    return s ? `·${s}` : date ? `·${date}` : "";
  };

  const b = r.breadth;
  if (b) {
    L.push(`【涨跌面${tag("breadth", b.date)}】上涨 ${b.up ?? "—"} / 下跌 ${b.down ?? "—"} / 平盘 ${b.flat ?? "—"} 家;涨停 ${b.limitUp ?? "—"} / 跌停 ${b.limitDown ?? "—"};涨 5% 以上 ${b.up5 ?? "—"} / 跌 5% 以上 ${b.down5 ?? "—"};`
      + `上涨占比 ${share(b.upShare)}${b.label ? `(派生标签「${b.label}」,规则:${BREADTH_RULE})` : ""};沪深京成交额 ${yiText(b.amount)}`);
  } else gap("breadth", "涨跌分布");

  const s = r.short;
  if (s) {
    L.push(`【短线情绪${s.date ? `·${s.date}` : ""}】涨停 ${s.zt ?? "—"} / 炸板 ${s.zb ?? "—"} / 跌停 ${s.dt ?? "—"};封板率 ${share(s.sealRate)}(涨停 ÷(涨停 + 炸板));`
      + `最高连板 ${s.maxBoards ?? "—"};2 板及以上 ${s.lianban ?? "—"} 只;分层 ${s.ladder.map((x) => `${x.boards === 1 ? "首板" : `${x.boards} 板${x.plus ? "及以上" : ""}`} ${x.count}`).join(" · ") || "—"}`
      + (s.label ? `;派生标签「${s.label}」(规则:${SPECULATION_RULE})` : ""));
    const y = s.yesterday;
    if (y) L.push(`【昨日涨停今日表现】${y.n} 只有涨跌幅(昨日涨停 ${y.count ?? "—"} 只):平均 ${pct(y.avg)} · 中位数 ${pct(y.median)} · 上涨 ${y.up} / 下跌 ${y.down}(上涨占比 ${share(y.upShare)});跌 5% 以上 ${y.loss5} 只、跌 9% 以上 ${y.loss9} 只`);
    else L.push("【缺口】昨日涨停今日表现没取到,不要就它下结论");
    if (s.promotion && s.promotionAll) {
      L.push(`【晋级】昨日涨停今天又涨停 ${s.promotionAll.promoted}/${s.promotionAll.base}(${share(s.promotionAll.rate)});`
        + s.promotion.map((t) => `${t.label} ${t.promoted}/${t.base}`).join(" · "));
    } else if (s.promotionGap) L.push(`【缺口·晋级】${s.promotionGap}`);
    // 官方页面档位晋级率:与我们自己按逐只连板数算的【晋级】并列 —— 两套基数不同,别合成一个数
    if (s.officialPromotion.length) {
      L.push(`【晋级·官方页面档位口径】${s.officialPromotion.map((x) => `${x.label} ${share(x.rate)}${x.count !== null ? `(该档今天 ${x.count} 只)` : ""}`).join(" · ")}`
        + `;上面【晋级】是按逐只连板数算的,两者基数不同(对不上时按口径差异写,不要合成一个数)`);
    }
    const top = s.stocks.filter((x) => (x.boards ?? 0) >= 2).slice(0, 12);
    if (top.length) L.push(`【连板股】${top.map((x) => `${x.name || x.code} ${x.boards} 板${x.firstSeal ? ` ${x.firstSeal} 首封` : ""}${x.sealFund !== null ? ` 封单 ${yiText(x.sealFund)}${x.maxSealFund !== null ? `(盘中峰值 ${yiText(x.maxSealFund)})` : ""}` : ""}${x.reason ? `(同花顺题材:${x.reason})` : ""}`).join(";")}`);
  } else gap("sentiment", "短线情绪");

  const an = r.anomaly;
  // ⚠️ 这个源**只有当日**:复盘看历史日、或盘前取数时它本来就为空 —— 那不是缺口,不写【缺口】,有数据才写一行
  if (an && an.rows.length) {
    L.push(`【当日异动原因·${an.date ?? "今天"}】${an.rows.slice(0, 10).map((x) => `${x.name || x.code}(${x.content.slice(0, 40)}${x.keywords.length ? `;关键词:${x.keywords.slice(0, 3).join("+")}` : ""})`).join(";")}`);
  }

  const lad = r.ladder;
  if (lad) {
    L.push(`【连板天梯·近 ${lad.dates.length} 个交易日(同花顺官方)】` + lad.rows.map((row) => {
      const cells = row.cells.map((c, i) => `${lad.dates[i]?.slice(5)} ${c.count}`).join(" / ");
      return `${row.label}:${cells}${row.nextRate !== null ? `;次日晋级 ${share(row.nextRate)}${row.nextDate ? `(${row.nextDate} 那档)` : ""}` : ""}`;
    }).join(" || "));
  } else gap("ladder", "连板天梯");

  const au = r.auction;
  if (au) {
    L.push(`【竞价风向标·${au.date ?? "日期未知"} 09:25】${au.rows.map((x) => `${x.name || x.code} ${pct(x.pct)}${x.volumeRatio !== null ? ` 量比 ${x.volumeRatio}` : ""}${x.unmatched !== null ? ` 未匹配 ${Math.round(x.unmatched)} 手` : ""}${x.tags.length ? `(${x.tags.slice(0, 2).join("+")})` : ""}`).join(" · ")}`
      + (au.fallbackFrom ? `(⚠️ 业务日 ${au.fallbackFrom} 的竞价还没出,这是上一个交易日 ${au.date} 的竞价基准)` : "")
      + `;竞价涨幅是开盘集合竞价的撮合价相对昨收,说的是开盘前市场在看什么,不是当天走势的预测`);
  } else gap("auction", "竞价风向标");

  const t = r.trend;
  if (t) {
    for (const i of t.indices) {
      const pos = [["20", i.ma20], ["60", i.ma60], ["250", i.ma250]].map(([n, ma]) => {
        const a = aboveMa(i.close, ma as number | null);
        return a === null ? null : `${a ? "在" : "低于"} ${n} 日线`;
      }).filter(Boolean).join("、");
      L.push(`【指数·${i.name}·截至 ${i.date ?? "—"}】${i.close ?? "—"} 点,当日 ${pct(i.chg)};5 日 ${pct(i.r5)} · 20 日 ${pct(i.r20)} · 60 日 ${pct(i.r60)} · 250 日 ${pct(i.r250)} · 年初至今 ${pct(i.ytd)};`
        + `离一年最高收盘 ${pct(i.offHigh)}${i.high250Date ? `(高点 ${i.high250Date})` : ""}${pos ? `;${pos}` : ""}`);
    }
    if (t.lastAmount !== null && t.partial) L.push(`【两市成交额·${t.amountDate}·盘中累计,还没收完】${yiText(t.lastAmount)}${t.partialAt ? `(取数于 ${t.partialAt})` : ""};半天的量不和整天的均值比。`
      + `上一个交易日(${t.prevAmountDate ?? "—"})${yiText(t.prevAmount)};截至上一个交易日的 20 日均值 ${yiText(t.ma20)} · 60 日均值 ${yiText(t.ma60)}`);
    else if (t.lastAmount !== null) L.push(`【两市成交额·${t.amountDate}】${yiText(t.lastAmount)}${t.realtimeAt ? `(**快照口径**:腾讯全市场快照逐只加总,A 股个股;取数于 ${t.realtimeAt};交易所官方逐日两侧都发布后会自动换成官方数)` : ""};20 日均值 ${yiText(t.ma20)}(${pct(t.vsMa20, 1)})· 60 日均值 ${yiText(t.ma60)}(${pct(t.vsMa60, 1)})`);
    for (const m of t.missing) L.push(`【缺口·中长线】${m}`);
  } else gap("trend", "主要指数中长线");

  const m = r.margin;
  if (m) L.push(`【两融·${m.date ?? "—"}(T 日数据 T+1 发布)】两融余额 ${yiText(m.balance)};比 5 个交易日前 ${m.chg5 === null ? "—" : `${m.chg5 > 0 ? "+" : ""}${yiText(m.chg5)}`}、比 20 个交易日前 ${m.chg20 === null ? "—" : `${m.chg20 > 0 ? "+" : ""}${yiText(m.chg20)}`};`
    + `最近一天融资净买入 ${yiText(m.netBuy)},近 5 日合计 ${yiText(m.netBuy5)};融资余额占流通市值 ${pctPlain(m.floatPct, 2)}`);
  else gap("margin", "两融余额");

  const v = r.valuation;
  if (v) L.push(`【沪深300 估值与国债·${v.date ?? "—"}】市盈率(TTM) ${v.pe ?? "—"} 倍(近十年分位 ${share(v.pePercentile)};盈利收益率 1÷市盈率 = ${v.ey === null ? "—" : `${v.ey}%`})· 市净率 ${v.pb ?? "—"} 倍(${share(v.pbPercentile)} 分位)· 股息率 ${v.dy === null ? "—" : `${v.dy}%`}(蛋卷基金口径,单一口径,与中证两种股本口径不是同一套数);`
    + `10 年国债 ${v.y10 === null ? "—" : `${v.y10}%`}(${v.y10Date ?? "—"});股息率 − 国债 ${v.dySpread === null ? "—" : `${v.dySpread} 个百分点`}、盈利收益率 − 国债 ${v.eySpread === null ? "—" : `${v.eySpread} 个百分点`}。只是两组收益率的差,不是估值判断`);
  else gap("valuation", "沪深300 估值");

  const f = r.flow;
  if (f && f.rows.length) {
    const inn = f.rows.filter((x) => (x.net ?? 0) > 0).slice(0, 6);
    const out = f.rows.filter((x) => (x.net ?? 0) < 0).sort((a, b) => a.net! - b.net!).slice(0, 6);
    L.push(`【行业资金${tag("board_flow", f.date)}·${f.source}口径】净流入居前:${inn.map((x) => `${x.name} ${yiText(x.net)}`).join("、") || "无"};净流出居前:${out.map((x) => `${x.name} ${yiText(x.net)}`).join("、") || "无"}`);
  } else gap("board_flow", "行业资金");

  const sf = r.stockFlow;
  if (sf && (sf.inflow.length || sf.outflow.length)) {
    L.push(`【个股主力净额·${sf.date ?? "日期未知"}(腾讯快照口径:主力净流入)】净流入居前:${sf.inflow.slice(0, 5).map((x) => `${x.name || x.code} ${yiText(x.net)}`).join("、") || "无"}`
      + `;净流出居前:${sf.outflow.slice(0, 5).map((x) => `${x.name || x.code} ${yiText(x.net)}`).join("、") || "无"}`
      + `;⚠️ 这套口径与东财「主力净额(超大单 + 大单)」不是同一套算法,别和行业资金那组数接起来读`);
  } else gap("stock_flow", "个股主力净额榜");

  const tv = r.turnover;
  if (tv && tv.rows.length) L.push(`【成交额居前${tag("turnover", tv.date)}】${tv.rows.slice(0, 10).map((x) => `${x.name || x.code} ${yiText(x.amount)}(${pct(x.pct)})`).join("、")}`);
  else gap("turnover", "成交额榜");

  const hsg = r.hotSurge;
  // ⚠️ 人气飙升榜**只有当前值**(官方没有日期入参、没有历史)⇒ 它永远不是业务日那天的榜,别让模型当成那天的排名读
  if (hsg && hsg.rows.length) {
    const biz = page?.context.review_date ?? null;
    L.push(`【人气飙升榜·此刻快照(同花顺官方)】${hsg.rows.slice(0, 10).map((x) => `${x.name || x.code}(第 ${x.rank ?? "—"} 名${x.rankChg !== null ? `,比上次 ${x.rankChg > 0 ? "+" : ""}${x.rankChg}` : ""})`).join("、")}`
      + `;⚠️ 它排的是**热度的变化**,不是绝对热度;而且官方只给"取数那一刻"的值(没有日期 / 没有历史)⇒ ${biz ? `这不是业务日 ${biz} 那天的榜` : "这不是业务日那天的榜"},不能当成那天的排名读`);
  } else gap("hot_surge", "人气飙升榜");

  const d = r.dragon;
  if (d && d.rows.length) {
    // 页面要给出当天完整清单；给模型的上下文也保留全部记录，避免追问“其余上榜股票”时只能看到两头 8 条。
    const complete = d.rows.map((x) => `${x.name || x.code}(${x.code}) ${pct(x.pct)} 净买${yiText(x.net)}${x.hotMoney !== null ? ` 游资净买 ${yiText(x.hotMoney)}` : ""}${x.reason ? ` 原因:${x.reason}` : ""}`).join("；");
    L.push(`【龙虎榜${d.date ? `·${d.date}` : ""}】${d.stocks} 只上榜，取数层 ${d.entries} 条，去重后 ${d.rows.length} 条；全部清单（按净买额降序）:${complete}`);
  } else gap("dragon", "龙虎榜");
  return L;
}

