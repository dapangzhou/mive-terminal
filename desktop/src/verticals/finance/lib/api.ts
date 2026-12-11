/**
 * 上游 UI 的数据接口 —— **类型原样保留,实现全部改接我们的底座**。
 *
 * 上游打的是开源版 Python 后端(`/api/valuation` 这种语义接口);我们的底座只有一个
 * 通用取数入口 `/fetch`(端点 id + 证据信封)。差异收在这一个文件里,
 * **12 个页面一行不用改**。
 *
 * 🔴 三条纪律:
 *  ① 接不上的一律 `notWired()` **抛错**,不返回空数组 ——
 *     返回空会让页面显示"这里没有数据",而真相是"这条链路还没做"。
 *  ② 取不到的数给 `null` 不给 `0`；接口类型必须如实允许 null。
 *  ③ 鉴权与密钥都不在浏览器:Bearer 由 Vite 代理注入(见 vite.config.ts)。
 */
import { saveBlob } from "./download.ts";
import {
  ApiError, backend, noteKV, num, round2, rows, scalar, str,
  type Envelope, type Evidence,
} from "./backend.ts";
import {
  currencyLabel, currencyOfSymbol, marketOfSymbol, normalizeMarketSymbol, quoteQueryOfSymbol, symbolFromQuoteKey,
  type CurrencyCode, type MarketCode,
} from "./marketSymbol.ts";
import {
  cnyTotal, fxFromEnvelope, tradeRecord,
  type CnyTotal, type CostMethod, type FxRates, type HoldingsView, type LegacyPosition, type MigrationResult, type Trade, type TradeForm, type TradeIssue,
} from "./holdings.ts";

export { ApiError };

export interface MyReport {
  id: string; name: string; size: number; ext: string; ts: number; uploaded_at: string;
  chars: number; pages: number | null; truncated: boolean; symbols: string[];
}

/**
 * 上游用它存"后端访问密钥"到 localStorage。我们**不需要**:
 * 鉴权由 Vite 代理注入,浏览器侧不持有任何凭据。保留空实现只为让上游页面编译通过。
 */
export const loadAccessKey = (): string => "";
export const saveAccessKey = (_key: string): void => undefined;
export const authHeaders = (): Record<string, string> => ({});

export async function downloadReport(id: string, name: string): Promise<void> {
  let res: Response;
  try { res = await fetch(`/api/reports/${encodeURIComponent(id)}/download`); }
  catch (e) { throw new ApiError(`连接不到编排器 API:${e instanceof Error ? e.message : String(e)}`, 0, "network"); }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let code = String(res.status);
    try { const body = await res.json() as { error?: string; message?: string }; message = body.message ?? body.error ?? message; code = body.error ?? code; } catch { /* 下载错误不是 JSON 时保留状态码 */ }
    throw new ApiError(message, res.status, code);
  }
  saveBlob(await res.blob(), name);
}

export interface Quote {
  /** 源证据取数时刻，不是浏览器收到回包的时间，也不是逐笔成交时间。 */
  fetched_at?: string | null;
  /**
   * 🔴 **全部可为 null**。原来这些走 `n0` 兜成 0,于是"端点没给这一项"在界面上
   *    变成「0.00 元 / 0.00 倍 / 0.00%」—— 与真实的 0 分不开,而且看着完全正常。
   *    上方那条规则本来就写着"取不到的数给 null 不给 0",只是当时只在新加的两个字段上执行了。
   *    改成可空之后,类型系统会**逼着每一处调用点表态**(实测 12 处)。
   */
  name: string; price: number | null; last_close: number | null; change_pct: number | null;
  market: MarketCode; currency: CurrencyCode;
  pe_ttm: number | null; pb: number | null; mcap_yi: number | null; turnover_pct: number | null;
  /**
   * 同花顺**官方估值快照**(配了 FUYAO_API_KEY 时;A 股):PE 双口径 + PS / PCF。
   * 腾讯只给 PE(TTM) / PB 单口径,这三项此前站点根本没有 —— 官方没返回时保持 null(界面显示「—」)。
   * 🔴 官方口径:**负值原样**(亏损股 PE 为负,别按「越低越便宜」读)、只有最新快照没有历史分位。
   */
  pe_mrq: number | null; pb_mrq: number | null; ps_ttm: number | null; pcf_ttm: number | null;
  /** 这几项是否来自官方快照(界面据此写明口径;腾讯那条路为 false) */
  valuation_official?: boolean;
  limit_up: number | null; limit_down: number | null;
  /**
   * 🔴 **单位写进字段名**。行情端点给的是「亿元 / 万元」，而页面的 `yi()` 吃的是「元」——
   *    两边都叫 `amount` 的话，少乘一次 1e4 就会把 186 亿显示成 0.02 亿，而且不会报错。
   */
  /**
   * 🔴 **可为 null**，不能用 `n0` 兜成 0。`n0` 把"端点没给这一项"变成数字 0，
   *    页面照样渲染成「0.00 亿」—— 那是**把没取到显示成一个具体的数**，比空着更糟。
   */
  float_mcap_yi: number | null;   // 流通市值，亿元
  amount_yuan: number | null;     // 成交额，元（端点给万元，这里已 ×1e4）
  /**
   * 腾讯给的成交时间，**交易所当地时间、原样**（A 股 20261009110653 / 港股 2026/10/09 10:51:51 /
   * 美股 2026-10-08 16:00:01）。节假日里停在节前最后一个交易日；首页当日盈亏用它判断「当日」是哪天。
   */
  quote_time?: string | null;
}

export interface Valuation {
  name: string; code: string; price: number | null; mcap_yi: number | null;
  pe_ttm: number | null; pb: number | null;
  eps_26e: number | null; eps_27e: number | null; pe_26e: number | null;
  /** 一致预期的**基年**(FY(T))。🔴 界面标签必须由它拼,不许写死 "26E" ——
   *  基年跟着上游走(跨年 / 上游少给一年都会变),写死的标签会出现
   *  「数字是真的、年份是错的」,而这种错没人看得出来。 */
  base_year: number | null;
  /** 行情信封的取数时刻(ISO)。派生数(前向PE / PEG / 消化年数)都以它为准。 */
  quote_at: string | null;
  /**
   * 派生数的**两个输入各自的证据 id**。
   * 🔴 前向PE / PEG / 消化年数都不是取来的、是算出来的 —— 它们自己没有证据 id,
   *    但它们的输入有。不把这两个带出来,界面上就出现"追不回来源的数字"。
   */
  price_evidence_id: string | null;
  eps_evidence_id: string | null;
  cagr_pct: number | null; peg: number | null; digest_years: number | null;
  analyst_count: number | null; forecast_note?: string;
}

export interface Announcement {
  date: string; title: string; type: string; url: string;
}

export interface NewsItem {
  新闻标题?: string; 发布时间?: string; 文章来源?: string; 新闻链接?: string;
}

export interface IndexQuote {
  name: string; price: number | null; change_pct: number | null; change_amt: number | null;
}

export interface RadarItem {
  title: string; url: string; time: string; source: string; summary?: string; zh?: string;
}
export interface Industry {
  key: string; name: string; accent: string; total: number; items: RadarItem[];
  /** 这个赛道这次没取到的原因。有它时 items 为空不代表「没有更新」 */
  error?: string;
  /** 这个赛道有几个来源这次没取到（其余来源取到了）。下面的条目不含它们 */
  failedSources?: number;
}
export interface RadarData {
  generated_at: string | null; recent_days: number; industries: Industry[];
  stats: { industries: number; total_sources: number; failed_sources?: number; failed_industries?: number };
}

// 产业信号 · GPU 租金
export interface GpuSpot {
  gpu: string; median?: number; asof_ts?: number;
  available_gpus?: number | null; total_gpus?: number | null;
  unavailable?: boolean; note?: string; err?: string;
  stale?: boolean; fetch_error?: string; observed_at?: string | null;
}
export interface GpuHistSeries {
  gpu: string; n_points?: number; points?: [number, number][]; latest?: number;
  unavailable?: boolean; note?: string; err?: string;
  stale?: boolean; fetch_error?: string; observed_at?: string | null;
}
export interface ForwardRung { strike: number; p_above: number; open_interest: number | null }
export interface DistBin { label: string; lo: number | null; hi: number | null; p: number }
export interface ImpliedMedian { value: number; bound: "exact" | "above" | "below" }
export interface ForwardMonth {
  month: string; close_date: string; rungs: ForwardRung[];
  lowest_strike: number; p_below_lowest: number;
  implied_median: ImpliedMedian | null;
  distribution: DistBin[]; most_likely: DistBin;
}
export interface SettledMonth { month: string; lo: number | null; hi: number | null }
export interface GpuForward {
  months?: ForwardMonth[]; n_contracts?: number; n_months?: number;
  settled?: SettledMonth[]; settled_error?: string | null;
  unavailable?: boolean; note?: string; err?: string;
  stale?: boolean; fetch_error?: string; observed_at?: string | null;
  /** 取数层现行的读数：最近一个有报价的合约月、最低档（美元/卡时）、P(月均 < 最低档) */
  lowest?: { month: string; strike_usd: number; p_below: number };
}
export interface GpuRentData {
  generated_at: string | null;
  how_to_read: string[];
  spot_source: string; history_source: string; forward_source: string;
  spot: { gpus: GpuSpot[] };
  history: { gpus: GpuHistSeries[]; days: number };
  forward: GpuForward | null;
  errors: string[] | null;
}

// 事件概率（全球宏观预期概率 · 预测市场公开定价）
export interface MacroProbItem {
  topic: string;      // 话题（货币政策 / 通胀 …）
  source: string;     // polymarket / kalshi
  title: string;      // 合约问的是什么
  leg: string;        // 结果腿（Yes / No / 某个区间）
  prob: number | null;
  settle: string;     // 结算日
  volume: number | null;
}
export interface MacroProbability {
  items: MacroProbItem[];
  /** 🔴 取数层给的读法护栏，原样带出来与数字同屏显示 */
  how_to_read: string[];
  updated: string;
  partial: boolean;
}

export interface Holding {
  /** cost = 每股成本(按所选成本法);cost_total = 持有部分的总成本 */
  code: string; name: string; shares: number; cost: number; cost_total: number;
  market: MarketCode; currency: CurrencyCode;
  opened_at: string; realized_pnl: number; dividends: number;
  /** 🔴 行情派生的四项**可为 null**:拉不到行情时显示「—」,不是 0。
   *  写死成 number 的话,一只取不到行情的持仓会整行显示「现价 0.00 / 市值 0.00 / 浮盈 0.00」,
   *  排版完全正常,看不出是没取到。 */
  price: number | null; market_value: number | null;
  pnl: number | null; pnl_pct: number | null;
}
export interface ClosedPosition {
  id: string; currency: CurrencyCode;
  note: string;
  code: string; name: string; date: string; price: number; shares: number; cost: number;
  pnl: number; pnl_pct: number | null;
}
/** 卖光了、但有过已实现盈亏或分红的代码(由流水算出) */
export interface ClosedHolding {
  code: string; name: string; currency: CurrencyCode; realized_pnl: number; dividends: number; fees: number; last_date: string;
}
export interface PortfolioData {
  method: CostMethod; method_label: string; methods: { id: CostMethod; label: string }[];
  holdings: Holding[];
  /** 三币种分开汇总：不做汇率换算就绝不可以直接相加。市值 / 成本只算拿到行情的;已实现 / 分红算全部流水 */
  totals: {
    market: MarketCode; currency: CurrencyCode; label: string;
    market_value: number; cost: number; pnl: number; pnl_pct: number | null;
  }[];
  /** 已实现盈亏 / 现金分红按币种(含已卖光的) */
  realized_totals: { currency: CurrencyCode; pnl: number; dividends: number }[];
  /** 人民币合计:每个币种都有汇率才有;缺汇率时 missing 写缺哪个 */
  cny: (CnyTotal & { fx: FxRates }) | { missing: CurrencyCode[] } | null;
  trades: Trade[];
  issues: TradeIssue[];
  closed: ClosedHolding[];
  /** 还没迁移的旧持有记录(冲突 / 没法迁的,要用户处理) */
  legacy: LegacyPosition[];
  /** 这次打开时自动迁移的结果(没迁就是 null) */
  migration: MigrationResult | null;
  /** 自动迁移没成的原因(原文件没动,下次打开再试);null = 没出错 */
  migration_error: string | null;
  /** 各币种持有中、但没取到行情的只数:它们不在市值 / 成本合计里 */
  unquoted: { currency: CurrencyCode; count: number }[];
  /** 整批行情取数失败的原因(具体哪些没取到见 unquoted);null = 没出错 —— 别让页面只剩一句"没取到" */
  quotes_error: string | null;
  /** 旧版「清仓记录」(流水之前手记的),只读 + 可删 */
  legacy_closed: ClosedPosition[];
  legacy_closed_invalid: number;
  legacy_realized_totals: { currency: CurrencyCode; pnl: number }[];
  updated: string; last_refresh: string | null;
}

export interface Board { name: string; code: string; change_pct: number | string; lead_stock: string }
// 全球市场：指数复用已注册的腾讯批量快照，不把抓取时间冒充成交时间。
export interface GlobalIndex {
  key: string; name: string; region: string;
  price: number | null; change_pct: number | null;
  fetched_at?: string | null; evidence_id?: string | null; note?: string;
}
/* ==================== 映射:上游语义接口 → 我们的取数端点 ==================== */

/**
 * 一次端点读取。`archive: true` 只跟 `refresh: false` 一起用 —— 那是"先给存档、后台再刷"里的
 * **读存档**那一次(见 core/data/useArchiveThenRefresh):盘上存着的那一份就该给我,
 * 而不是因为超过端点时效上限被判成"没有",让访问者对着几十秒的取数干等。
 * 只给**会标出数据多旧、并立刻在后台真取一次**的几处用(雷达 / 产业信号 / 事件概率 / 关注列表),
 * 行情这类"此刻"数据不给 —— 那些页面没有"更新于"的落点,拿旧价当现价是真错。
 */
const env = async (endpoint: string, opts: { symbol?: string; args?: Record<string, unknown>; refresh?: boolean; archive?: boolean } = {}): Promise<Envelope> =>
  (await backend.fetch(endpoint, opts)).envelope;

/** 换算单位。**null 进 null 出** —— 直接写 `x * k` 会把"没有"变成 0，页面就显示成「0.00 亿」 */
const mul = (v: number | null, k: number): number | null => (v === null ? null : v * k);
const subtract = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);
/* ---------- 行情 / 估值 ---------- */

async function quoteMap(codes: string[], refresh = false): Promise<Record<string, Quote>> {
  const canonical = [...new Set(codes.map(normalizeMarketSymbol).filter((c): c is string => c !== null))];
  const queries = canonical.map(quoteQueryOfSymbol).filter((c): c is string => c !== null);
  if (!queries.length) return {};
  // 估值端点只认 A 股 6 位代码。先在本地算出来，才能和行情请求并行发出。
  const cnCodes = [...new Set(canonical.filter((s) => marketOfSymbol(s) === "CN"))];
  const quoteReq = env("tx_quotes_batch", { args: { codes: queries }, refresh });
  // 🔴 估值是日级数据（端点缓存 15 分钟），不跟行情一起强制穿透：10 秒轮询每拍都真取一次上游
  //    要多花约 1 秒，还会和行情抢带宽。两个请求并行发出，谁先回来都不影响对方结果。
  const valuationReq = cnCodes.length
    ? env("fuyao_valuation", { args: { codes: cnCodes.slice(0, 100) } }).catch(() => null)
    : Promise.resolve(null);
  const e = await quoteReq;
  const out: Record<string, Quote> = {};
  for (const r of rows(e)) {
    const symbol = symbolFromQuoteKey(r.key);
    const market = symbol ? marketOfSymbol(symbol) : null;
    const currency = symbol ? currencyOfSymbol(symbol) : null;
    if (!symbol || !market || !currency) continue;
    out[symbol] = {
      fetched_at: r.fields.price?.fetched_at ?? null,
      name: str(r.fields.security_name),
      market,
      currency,
      price: num(r.fields.price),
      last_close: num(r.fields.last_close),
      change_pct: num(r.fields.change_pct),
      pe_ttm: num(r.fields.pe_ttm),
      pb: num(r.fields.pb),
      mcap_yi: num(r.fields.market_cap),
      turnover_pct: num(r.fields.turnover_rate),
      limit_up: num(r.fields.limit_up_price),
      limit_down: num(r.fields.limit_down_price),
      float_mcap_yi: num(r.fields.float_market_cap),                        // 端点单位：亿元
      // 这个旧字段只有 A 股页面在用。美 / 港成交额是各自币种，不冒充人民币。
      amount_yuan: market === "CN" ? mul(num(r.fields.turnover_amount), 1e4) : null,
      quote_time: str(r.fields.quote_time) || null,
      pe_mrq: null, pb_mrq: null, ps_ttm: null, pcf_ttm: null,
    };
  }
  // 官方估值快照(同花顺;A 股才有):补 PE(MRQ) / PS(TTM) / PCF(TTM),并优先用官方 PE(TTM) / PB。
  // 🔴 取不到就**原样留着腾讯那份**(不覆盖成 null):没配 Key / 上游没回,不该把已有的数抹掉;
  //    也不让这一跳到整页失败(估值只是补充,行情才是主体)。
  if (cnCodes.length) {
    try {
      const ev = await valuationReq;
      if (ev) {
        const official: Record<string, Record<string, number | null>> = {};
        for (const it of ev.evidence ?? []) {
          const field = String(it.field);
          const tk = String(it.record_key ?? "");
          if (!tk || !["pe_ttm", "pe_mrq", "pb_mrq", "ps_ttm", "pcf_ttm"].includes(field)) continue;
          const v = it.value;
          (official[tk] ??= {})[field] = typeof v === "number" ? v : null;
        }
        for (const [symbol, q] of Object.entries(out)) {
          if (q.market !== "CN") continue;
          const row = official[symbol.replace(/^(sh|sz|bj)/, "")];
          if (!row) continue;
          q.pe_ttm = row.pe_ttm ?? q.pe_ttm;
          q.pe_mrq = row.pe_mrq ?? null;
          q.pb_mrq = row.pb_mrq ?? null;
          q.ps_ttm = row.ps_ttm ?? null;
          q.pcf_ttm = row.pcf_ttm ?? null;
          q.valuation_official = true;
        }
      }
    } catch {
      // valuationReq 已自行吞掉失败；这里只兜底合并逻辑，估值永远不影响行情。
    }
  }
  return out;
}

/* ---------- 财务 / 公告 / 研报 / 新闻 ---------- */

async function announcementsOf(code: string, refresh = false): Promise<Announcement[]> {
  // 读存档:关注列表这一栏是"先给上次的、后台再刷"的（公告更新慢,旧存档比空屏有用）
  const e = await env("cninfo_announcements", { symbol: code, refresh, archive: !refresh });
  return rows(e).map((r) => {
    const kv = noteKV(r.note);
    return {
      date: r.fields.announcement_title?.period ?? "",
      title: str(r.fields.announcement_title),
      type: kv.type ?? "",
      url: kv.url ?? kv.link ?? "",
    };
  });
}

async function newsOf(code: string, refresh = false): Promise<NewsItem[]> {
  // 读存档:同上(关注列表的新闻栏)
  const e = await env("em_stock_news", { symbol: code, refresh, archive: !refresh });
  return rows(e).map((r) => {
    const kv = noteKV(r.note);
    const ev = r.fields.news_title;
    return {
      新闻标题: str(ev),
      发布时间: ev?.period ?? "",
      文章来源: kv.source ?? "",
      新闻链接: kv.url ?? kv.link ?? "",
    };
  });
}

/* ---------- 资讯雷达 / 产业信号 ---------- */

const RADAR_ACCENTS = ["#f97316", "#38bdf8", "#a78bfa", "#34d399", "#f472b6", "#facc15", "#60a5fa", "#fb7185"];

/**
 * 资讯雷达。取数层是**按行业一次一个**,页面要的是全部行业 ⇒ 并发取。
 *
 * 🔴 行业清单**由取数层随信封下发**(`extra.industries`),前端不写死一份 ——
 *    写死的那份迟早跟真实源对不上,而对不上的表现是"选了没反应",看不出是配置漂移。
 * ⚠️ 默认读快照(打开页面不重跑上游);点刷新才真去抓。
 */
async function radarOf(refresh = false): Promise<RadarData> {
  // 读存档:资讯雷达这一屏 12 个赛道各抓一轮公开源要 20-40 秒,盘上那份存档就该先拿出来
  // (页面上写着"更新于",随后后台真取一次换掉)。这里正是"打开页面显示没有存档"的那一处。
  const first = (await backend.fetch("rss_news", { args: { industry: "ai", per_source: 6 }, refresh, archive: !refresh })).envelope;
  const list = ((first.extra?.industries as { key: string; name: string }[] | undefined) ?? [
    { key: "ai", name: "AI / 大模型" },
  ]);

  const build = (e: Envelope, key: string, name: string, i: number): Industry => {
    const items: RadarItem[] = rows(e).map((r) => {
      const kv = noteKV(r.note);
      const t = r.fields.news_title;
      return {
        title: str(t),
        url: kv.link ?? kv.url ?? r.key,
        time: t?.period ?? t?.as_of ?? "",
        source: kv.source ?? "",
        ...(str(r.fields.news_summary) ? { summary: str(r.fields.news_summary) } : {}),
      };
    });
    // 🔴 来源超时 / 报错时取数层**照样返回信封**(HTTP 200),故障在 extra.failures 里;只认请求异常的话,
    //    全部来源都挂了也显示成「暂无更新」(审计第二轮 C8)
    const failures = Array.isArray(e.extra?.failures) ? (e.extra!.failures as { error?: unknown }[]) : [];
    const ok = num(scalar(e, "rss_sources_ok"));
    const why = failures[0]?.error;
    const status = !failures.length ? {}
      : !items.length && !ok ? { error: `${failures.length} 个来源都没取到（${typeof why === "string" && why ? why.slice(0, 120) : "没给原因"}）` }
      : { failedSources: failures.length };
    return { key, name, accent: RADAR_ACCENTS[i % RADAR_ACCENTS.length]!, total: items.length, items, ...status };
  };

  const rest = await Promise.all(
    list.slice(1).map((ind) =>
      backend
        .fetch("rss_news", { args: { industry: ind.key, per_source: 6 }, refresh, archive: !refresh })
        .then((r) => r.envelope)
        // 🔴 单个行业挂掉不废整页,但**它的条数会是 0** —— 页面上要看得出是"这个源没抓到"(带上原因,见 Industry.error)
        .catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
    ),
  );

  const industries: Industry[] = [
    build(first, list[0]!.key, list[0]!.name, 0),
    ...rest.map((e, i) => {
      const ind = list[i + 1]!;
      return "error" in e
        ? { key: ind.key, name: ind.name, accent: RADAR_ACCENTS[(i + 1) % RADAR_ACCENTS.length]!, total: 0, items: [], error: e.error }
        : build(e, ind.key, ind.name, i + 1);
    }),
  ];

  // 🔴 "源数"是源数,不是条数 —— 各行业的 rss_sources_ok 相加。
  //    (拿条数填这一格,界面会写出"462 个公开源"这种一眼假的数。)
  const envs = [first, ...rest.filter((e): e is Envelope => !("error" in e))];
  const sources = envs.reduce((a, e) => a + (num(scalar(e, "rss_sources_ok")) ?? 0), 0);
  const failed = envs.reduce((a, e) => a + ((e.extra?.failures as unknown[] | undefined)?.length ?? 0), 0);
  return {
    generated_at: first.fetched_at,
    recent_days: 3,
    industries,
    stats: { industries: industries.length, total_sources: sources, failed_sources: failed, failed_industries: rest.length - (envs.length - 1) },
  };
}

/**
 * 远期：取数层现在只给**最近一个有报价的合约月**的最低档和 P(月均 < 最低档)（`gpu_forward_*`），
 * 没有逐档阶梯和分布。以前这里固定返回 null，取到了也不显示（审计第三轮 C8）。
 * 没报价（`gpu_forward_status`）、取失败（errors 里的 `forward:`）分别说明；只按取到的原值显示，不补中位数和分布。
 */
export function gpuForwardOf(e: { evidence: Evidence[]; errors: unknown[] }): GpuForward | null {
  const p = e.evidence.find((x) => x.field === "gpu_forward_p_below_lowest_strike");
  const k = e.evidence.find((x) => x.field === "gpu_forward_lowest_strike_usd" && x.record_key === p?.record_key);
  const pv = typeof p?.value === "number" ? p.value : Number(p?.value);
  const kv = typeof k?.value === "number" ? k.value : Number(k?.value);
  const month = /^KXB200MS:(\d{4}-\d{2})$/.exec(String(p?.record_key ?? ""))?.[1];
  if (p && k && month && Number.isFinite(pv) && pv >= 0 && pv <= 1 && Number.isFinite(kv) && kv > 0) {
    return { lowest: { month, strike_usd: kv, p_below: pv } };
  }
  if (e.evidence.some((x) => x.field === "gpu_forward_status" && x.value === "unavailable")) {
    return { unavailable: true, note: "Kalshi 阶梯市场这次没有有效报价（未开盘或无成交）" };
  }
  const err = e.errors.map(String).find((x) => x.startsWith("forward:"));
  if (err) return { err: err.slice("forward:".length).trim() || "取数失败" };
  if (p || k) return { err: "远期数据不完整（最低档或概率缺一项，或数值不对），不显示" };
  return null;
}

async function gpuRentOf(refresh = false): Promise<GpuRentData> {
  // 读存档:这一页要拉一年曲线 + 十几个远期合约,干等好几十秒没必要(页面上标着"更新于",随后真取换掉)
  const e = (await backend.fetch("gpu_rent_thermometer", { refresh, archive: !refresh })).envelope;
  /**
   * 现货卡 = 曲线的最后一个点（取数层派生，见 industry._spot_from_history）⇒
   * 卡片上的数字与曲线末端**严格一致**。
   * 🔴 **不能只留有中位价的那些行**：某张卡暂时没有序列时它只有 `gpu_available_count`，
   *    过滤掉的话那张卡的卡片会整个消失 —— 用户看到的是"少了一张卡"，而不是"这张卡暂时没数据"。
   */
  const numOrNull = (v: string | undefined) => {
    const n = Number(v);
    return v === undefined || v === "" || v === "None" || !Number.isFinite(n) ? null : n;
  };
  const spot = rows(e)
    // 🔴 三种情况都要出卡片：有中位价 / 只有挂单卡数 / **未覆盖**（status 型证据）。
    //    漏掉最后一种的话，取不到序列的那张卡会**整张消失** —— 用户看到的是"只有两张卡"，
    //    而不是"第三张没覆盖到"，与"把没取到渲染成正常结果"是同一个坑的另一面。
    .filter((r) => r.fields.gpu_spot_median_usd_per_gpu_hr || r.fields.gpu_available_count
                || r.fields.gpu_spot_status)
    .map((r) => {
      const kv = noteKV(r.note);
      const median = num(r.fields.gpu_spot_median_usd_per_gpu_hr);
      return {
        gpu: r.key,
        ...(median === null ? { unavailable: true } : { median }),
        available_gpus: numOrNull(kv.available_gpus),
        total_gpus: numOrNull(kv.total_gpus),
        asof_ts: numOrNull(kv.asof_ts) ?? undefined,
        note: r.note,
      } as GpuSpot;
    });
  /**
   * 近一年逐日曲线 —— **取数层直接给**（500.farm 对 Vast 可租挂单的逐日中位统计，
   * 与开源版同一个源、同一条查询）。
   *
   * 🔴 以前这里画的是**本机温度计历史序列**：那条序列只在完整研究运行时才追加，
   *    新装的机器上就是几个点、跨度不到一天 —— 顶着"近一年走势"的标题画出来，
   *    是让标题替数据打包票。现在曲线有自己的真实来源，序列继续留着做跨运行对账，
   *    但不再拿它冒充一年。
   * ⚠️ 三张卡各自成败：某一张拿不到就只少一条线，并把它自己的原因带出来。
   */
  const rawHist = (e.extra?.history ?? {}) as {
    gpus?: GpuHistSeries[]; days?: number; source?: string; errors?: string[];
  };
  const histGpus = Array.isArray(rawHist.gpus) ? rawHist.gpus : [];
  const usable = histGpus.filter((g) => (g.points?.length ?? 0) > 0);
  const history = usable.length
    ? { gpus: histGpus, days: rawHist.days ?? 0 }
    : {
        // 一条线都没有：**说清楚为什么**，不给一条空曲线冒充"没有波动"
        gpus: [{
          gpu: "B200",
          unavailable: true,
          note: rawHist.errors?.length ? rawHist.errors.join("；") : "统计站这次没有返回可用序列",
        } as GpuHistSeries],
        days: 0,
      };
  const spanDays = Math.max(
    0,
    ...usable.map((g) => {
      const pts = g.points ?? [];
      return pts.length > 1 ? Math.round((pts[pts.length - 1]![0] - pts[0]![0]) / 86400) : 0;
    }),
  );
  const spanNote = usable.length ? `${usable.length} 张卡 · 覆盖 ${spanDays} 天` : "";

  return {
    generated_at: e.fetched_at,
    // 🔴 读法直接照抄取数层的护栏句 —— 不改写、不省略
    how_to_read: [...new Set(e.evidence.map((x) => (x.note ?? "").split("读法:")[1]).filter(Boolean) as string[])],
    spot_source: (e.extra?.spot_source as string | undefined) ?? "现货 = 走势曲线的最新采样点",
    history_source: `${rawHist.source ?? "统计站逐日中位"}${spanNote ? ` · ${spanNote}` : ""}`,
    forward_source: "Kalshi 远期合约",
    spot: { gpus: spot },
    history,
    forward: gpuForwardOf(e),
    errors: e.errors.length ? e.errors.map((x) => String(x)) : null,
  };
}

/* ---------- 事件概率 ---------- */

/**
 * 全球宏观预期概率 —— 预测市场（Polymarket / Kalshi）的公开定价。
 *
 * 🔴 这是**市场当前定价**，不是预测、更不是我们的判断。取数层的「读法」护栏原样带出，
 *    界面必须与数字同屏显示 —— 只给一个百分比而不给读法，等于替上游打包票。
 */
async function macroProbabilityOf(refresh = false): Promise<MacroProbability> {
  // 读存档:事件概率这一屏也是"先给上次的定价、后台再刷"(页面标着"更新于")
  const e = await env("macro_probability", { refresh, archive: !refresh });
  // note: `[话题] 来源 合约「标题」(腿)的市场定价概率(口径:…);结算日 YYYY-MM-DD(…);24h 成交量 N;读法:…`
  const NOTE = /^\[([^\]]+)\]\s*(\S+)\s*合约「([^」]*)」\(([^)]*)\)/;
  const VOL = /24h\s*成交量\s*([\d.]+)/;
  const items: MacroProbItem[] = rows(e).map((r) => {
    const m = NOTE.exec(r.note);
    const ev = r.fields.macro_probability;
    const [topic = "", source = ""] = r.key.split(":");
    return {
      topic: m?.[1] ?? topic,
      source: m?.[2] ?? source,
      title: m?.[3] ?? "",
      leg: m?.[4] ?? "",
      prob: num(ev),
      settle: ev?.period ?? "",
      volume: VOL.exec(r.note) ? Number(VOL.exec(r.note)![1]) : null,
    };
  });
  return {
    items: items.sort((a, b) => (b.prob ?? -1) - (a.prob ?? -1)),
    how_to_read: [...new Set(e.evidence.map((x) => (x.note ?? "").split("读法:")[1]).filter(Boolean) as string[])],
    updated: e.fetched_at,
    // partial = 有的源没取到。🔴 要说出来 —— 否则用户会以为"就这么几条"
    partial: e.status !== "ok",
  };
}

/* ---------- 持仓:走**用户自有台账**,不另起一套存储 ---------- */

/**
 * 持仓 = 台账里的**交易流水**按成本法重放(后端 `/view/holdings`)+ 现拉行情算市值盈亏。
 * 持有多少、成本多少都是重放算出来的,不另存;旧的「一只一条」持有记录打开时自动迁成期初流水(后端先备份)。
 *
 * 旧版清仓记录(closed_position)只读 + 可删,单独汇总,不和流水的已实现盈亏相加(两边可能记的是同一笔卖出)。
 */
async function portfolioOf(method: CostMethod = "average", refresh = false): Promise<PortfolioData> {
  let view = await backend.holdings(method);
  let migration: MigrationResult | null = null;
  let migrationError: string | null = null;
  if (view.migration_pending > 0) {
    // 迁移没成不让整页空白:照常显示已有的流水,并说明旧记录这次没转成
    try {
      const r = await backend.holdingsAct({ action: "migrate", method });
      view = r.view; migration = r.result;
    } catch (e) {
      migrationError = e instanceof Error && e.message ? e.message : "自动迁移失败";
    }
  }
  return assemble(view, migration, refresh, migrationError);
}

async function assemble(view: HoldingsView, migration: MigrationResult | null, refresh: boolean, migrationError: string | null = null): Promise<PortfolioData> {
  const codes = view.holdings.map((h) => h.symbol);
  // 🔴 整批行情失败**不许静默降级**:以前 catch 成空表,页面只剩"另有 N 只没取到行情"，
  //    看不出是网络断、服务 5xx 还是上游没给 —— 同一产品的轮询路径(quoteSnapshot)却刻意带原因。
  const [quotesR, fxRes, led] = await Promise.all([
    codes.length
      ? quoteMap(codes, refresh).then(
        (quotes) => ({ quotes, error: null as string | null }),
        (e: unknown) => ({ quotes: {} as Record<string, Quote>, error: e instanceof Error && e.message ? e.message : "行情批量取数失败" }),
      )
      : Promise.resolve({ quotes: {} as Record<string, Quote>, error: null as string | null }),
    view.holdings.some((h) => currencyOfSymbol(h.symbol) !== "CNY") ? backend.fetch("fx_rates", { refresh }).catch(() => null) : Promise.resolve(null),
    backend.ledger(),
  ]);
  const quotes = quotesR.quotes;

  const holdings: Holding[] = view.holdings.flatMap((h) => {
    const code = normalizeMarketSymbol(h.symbol);
    const market = code ? marketOfSymbol(code) : null;
    const currency = code ? currencyOfSymbol(code) : null;
    if (!code || !market || !currency) return [];
    const q = quotes[code];
    // 🔴 拉不到行情(整只票缺席,或缺了 price 这一项)时一律 null —— 不拿成本冒充现价,
    //    也不填 0:那会把浮盈显示成"正好不赚不亏",而它其实是没取到。
    const price = q?.price != null && Number.isFinite(q.price) && q.price > 0 ? q.price : null;
    const mv = price === null ? null : price * h.shares;
    const pnl = mv === null ? null : mv - h.cost_total;
    return [{
      code, name: h.name || q?.name || "", market, currency, price,
      shares: h.shares, cost: Math.round(h.unit_cost * 1e4) / 1e4, cost_total: h.cost_total,
      opened_at: h.opened_at, realized_pnl: h.realized_pnl, dividends: h.dividends,
      market_value: round2(mv), pnl: round2(pnl),
      pnl_pct: pnl !== null && h.cost_total > 0 ? round2((pnl / h.cost_total) * 100) : null,
    }];
  });

  // 合计只累加**拿到行情的那些**，并且必须按币种分组。
  // 人民币 10 万 + 美元 2 万 + 港元 3 万没有一个不经换算就成立的「总数」。
  const totalMap = new Map<CurrencyCode, Holding[]>();
  for (const h of holdings) {
    if (h.market_value === null) continue;
    totalMap.set(h.currency, [...(totalMap.get(h.currency) ?? []), h]);
  }
  const unquoted = new Map<CurrencyCode, number>();
  for (const h of holdings) if (h.market_value === null) unquoted.set(h.currency, (unquoted.get(h.currency) ?? 0) + 1);
  const totals = [...totalMap.entries()].map(([currency, items]) => {
    const mv = items.reduce((a, h) => a + (h.market_value ?? 0), 0);
    const costSum = items.reduce((a, h) => a + h.cost_total, 0);
    return {
      market: items[0]!.market, currency, label: currencyLabel(currency),
      market_value: round2(mv)!, cost: round2(costSum)!, pnl: round2(mv - costSum)!,
      pnl_pct: costSum > 0 ? round2(((mv - costSum) / costSum) * 100)! : null,
    };
  });
  const fx = fxRes ? fxFromEnvelope(fxRes.envelope, fxRes.fetched_at) : { USD: null, HKD: null, date: null, fetched_at: null };
  const cnyRaw = totals.length > 1 || totals.some((t) => t.currency !== "CNY") ? cnyTotal(totals, fx) : null;
  const cny = cnyRaw === null ? null : "missing" in cnyRaw ? cnyRaw
    : { market_value: round2(cnyRaw.market_value)!, cost: round2(cnyRaw.cost)!, pnl: round2(cnyRaw.pnl)!, pnl_pct: round2(cnyRaw.pnl_pct), fx };

  const closed: ClosedHolding[] = view.closed.flatMap((c) => {
    const code = normalizeMarketSymbol(c.symbol);
    const currency = code ? currencyOfSymbol(code) : null;
    return code && currency ? [{ code, name: c.name || code, currency, realized_pnl: round2(c.realized_pnl)!, dividends: round2(c.dividends)!, fees: round2(c.fees)!, last_date: c.last_date }] : [];
  });
  const realized = new Map<CurrencyCode, { pnl: number; dividends: number }>();
  for (const r of [...holdings.map((h) => ({ currency: h.currency, pnl: h.realized_pnl, dividends: h.dividends })), ...closed.map((c) => ({ currency: c.currency, pnl: c.realized_pnl, dividends: c.dividends }))]) {
    const cur = realized.get(r.currency) ?? { pnl: 0, dividends: 0 };
    realized.set(r.currency, { pnl: cur.pnl + r.pnl, dividends: cur.dividends + r.dividends });
  }

  const closedRecords = led.records.closed_position ?? [];
  const legacyClosed: ClosedPosition[] = closedRecords.flatMap(r => {
    const code = normalizeMarketSymbol(r.symbol);
    const price = Number(r.price), shares = Number(r.shares), cost = Number(r.cost);
    const day = typeof r.closed_at === "string" ? Date.parse(r.closed_at) : NaN;
    if (!code || ![r.price, r.shares, r.cost].every(v => typeof v === "number" && Number.isFinite(v))
        || price <= 0 || shares <= 0 || !Number.isFinite((price - cost) * shares)
        || typeof r.closed_at !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.closed_at)
        || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== r.closed_at) return [];
    return [{ id: r.id, code, name: String(r.name || code), note: typeof r.note === "string" ? r.note : "", currency: currencyOfSymbol(code)!,
      date: String(r.closed_at), price, shares, cost, pnl: round2((price - cost) * shares)!,
      pnl_pct: cost > 0 ? round2((price - cost) / cost * 100) : null }];
  });
  const legacyRealized = new Map<CurrencyCode, number>();
  for (const r of legacyClosed) legacyRealized.set(r.currency, (legacyRealized.get(r.currency) ?? 0) + r.pnl);

  return {
    method: view.method, method_label: view.method_label, methods: view.methods,
    holdings,
    totals,
    realized_totals: [...realized].map(([currency, v]) => ({ currency, pnl: round2(v.pnl)!, dividends: round2(v.dividends)! })),
    cny,
    trades: view.trades,
    issues: view.issues,
    closed,
    legacy: view.legacy,
    migration,
    migration_error: migrationError,
    unquoted: [...unquoted].map(([currency, count]) => ({ currency, count })),
    quotes_error: quotesR.error,
    legacy_closed: legacyClosed,
    legacy_closed_invalid: closedRecords.length - legacyClosed.length,
    legacy_realized_totals: [...legacyRealized].map(([currency, pnl]) => ({ currency, pnl: round2(pnl)! })),
    updated: new Date().toISOString(),
    last_refresh: refresh ? new Date().toISOString() : null,
  };
}

/**
 * 写台账成功、之后重读持仓失败时抛的错误码。调用方要按「已经写了」处理：清表单、不让原样重试，
 * 只提示刷新。否则记一笔买入后刷新失败，用户再点一次就记成两笔（Codex 审计 2026-10-09 C4）。
 */
export const SAVED_REFRESH_FAILED = "saved_refresh_failed";

async function reloadAfterWrite(method: CostMethod, done: string): Promise<PortfolioData> {
  try {
    return await portfolioOf(method);
  } catch (e) {
    throw new ApiError(`${done}，但重新读取持仓失败（${e instanceof Error ? e.message : String(e)}）。点「刷新」再读一次就行，不用重做`,
      e instanceof ApiError ? e.status : 0, SAVED_REFRESH_FAILED);
  }
}

/** 记一笔流水。表单检查与后端重放同口径;写进去以后持仓由重放重新算 */
async function addTradeTo(form: TradeForm, method: CostMethod): Promise<PortfolioData> {
  const r = tradeRecord(form);
  if ("error" in r) throw new ApiError(r.error, 400, "bad_input");
  await backend.ledgerSave("trade", r.record);
  return reloadAfterWrite(method, "这笔已经记下");
}

async function removeTradeFrom(id: string, method: CostMethod): Promise<PortfolioData> {
  await backend.ledgerDelete("trade", id);
  return reloadAfterWrite(method, "这笔流水已经删掉");
}

/** 冲突的旧持有记录:adopt = 按它补一笔期初持仓,discard = 删掉(后端都先备份) */
async function resolveLegacyPosition(action: "adopt" | "discard", id: string, method: CostMethod): Promise<PortfolioData> {
  const r = await backend.holdingsAct({ action, id, method });
  return assemble(r.view, r.result, false);
}

/** 从表格导入:后端一次写进去(要么全写、要么全不写,先备份),回新的持仓数据和这次导入了几笔、备份在哪 */
async function importTradesTo(rows: Record<string, unknown>[], method: CostMethod): Promise<{ data: PortfolioData; imported: { backup: string; imported: number } }> {
  const r = await backend.holdingsImport(rows, method);
  const imported = { backup: r.imported.backup, imported: r.imported.imported };
  try {
    return { data: await assemble(r.view, null, false), imported };
  } catch (e) {
    // 已经写进台账：和「记一笔」一样报 SAVED_REFRESH_FAILED，调用方清掉这份表格，别让人再导一次记成两笔（审计第三轮 C1）
    throw new ApiError(`已经导入 ${imported.imported} 笔（导入前的备份在数据目录的 ${imported.backup}），但重新读取持仓失败（${e instanceof Error ? e.message : String(e)}）。点「刷新」再读一次就行，不要再导入一次`,
      e instanceof ApiError ? e.status : 0, SAVED_REFRESH_FAILED);
  }
}

/* ---------- 指数（每日复盘、首页顶上那一条共用） ---------- */
const CN_INDEX_SPECS = [["sh000001", "上证指数"], ["sh000300", "沪深300"], ["sz399001", "深证成指"], ["sz399006", "创业板指"]] as const;
const CN_INDEX_CODES: string[] = CN_INDEX_SPECS.map(([code]) => code);
const GLOBAL_INDEX_SPECS = [
  ["usDJI", "道琼斯", "美股"], ["usIXIC", "纳斯达克综合", "美股"],
  ["hkHSI", "恒生指数", "港股"], ["hkHSTECH", "恒生科技", "港股"],
] as const;

/** 首页那一条用：四个 A 股指数固定占位，哪个没取到就显示「—」并写明，不悄悄少一格 */
function cnIndexTiles(e: Envelope): (IndexQuote & { note?: string })[] {
  const byKey = new Map(rows(e).map((r) => [r.key, r]));
  return CN_INDEX_SPECS.map(([code, fallback]) => {
    const row = byKey.get(code);
    const value = num(row?.fields.price);
    const price = value !== null && value > 0 ? value : null;
    return {
      name: str(row?.fields.security_name) || fallback,
      price,
      change_pct: price === null ? null : num(row?.fields.change_pct),
      change_amt: price === null ? null : subtract(price, num(row?.fields.last_close)),
      ...(price === null ? { note: "本次未取得该指数报价" } : {}),
    };
  });
}

function globalIndexRows(e: Envelope): GlobalIndex[] {
  const byKey = new Map(rows(e).map((r) => [r.key, r]));
  return GLOBAL_INDEX_SPECS.map(([key, name, region]): GlobalIndex => {
    const row = byKey.get(key);
    const value = num(row?.fields.price);
    const price = value !== null && value > 0 ? value : null;
    return {
      key, name, region, price,
      change_pct: price === null ? null : num(row?.fields.change_pct),
      fetched_at: price === null ? null : row?.fields.price?.fetched_at ?? null,
      evidence_id: price === null ? null : row?.fields.price?.id ?? null,
      note: price === null ? "本次未取得该指数报价" :
        [typeof e.extra?.degraded === "string" ? e.extra.degraded : "", row?.note.includes("僵尸报价") ? "非交易时段或报价陈旧" : ""].filter(Boolean).join("；"),
    };
  });
}

/**
 * 产业信号 · 新增小栏目(2026-10-15):台系月营收 / 存储现货 / 上游大宗 / 集装箱运价 / 招聘信号。
 *
 * 五个栏目共用同一套读法:**从证据信封里读,页面不自己算派生数**。
 * 三条纪律与整页一致:
 *   ① 取不到给 null,不兜 0(0 是"确实是零",null 是"没取到"——两者的界面文案必须不同);
 *   ② 护栏句(读法)原样带进页面,与数字同屏 —— 这些数各有各的口径陷阱;
 *   ③ 失败(整块 / 部分)如实显示:信封的 status 与 errors 一路透到卡片上。
 */
export interface SignalEnvelopeMeta {
  generated_at: string | null;
  /** ok / partial / failed —— partial 是"拿到一部分",页面要照实用,不能当空 */
  status: string;
  errors: string[];
  /** 取数层给的读法护栏,必须与数字同屏 */
  guard: string;
  /** 降级原因(partial 时多半有) */
  degraded: string | null;
}

/**
 * 信封 errors 里的一条 → 人话。🔴 取数层给的不一定是字符串:带 `auth_env` 的端点未配置 Key 时,
 * 编排器透出的是 `{source, endpoint, error, at}` **对象**(2026-10-16 线上实测)。
 * 原来直接 `String(x)` 会渲染成「[object Object]」—— 页面就永远看不到失败原因了(等于把"取不到"
 * 藏起来)。这里按字段取 error/message/reason/detail,取不到才退回 JSON 文本(截断)。
 */
export function errLine(x: unknown): string {
  if (typeof x === "string") return x;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    for (const k of ["error", "message", "reason", "detail", "msg"]) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return v;
    }
    try {
      const s = JSON.stringify(x);
      return s.length > 300 ? `${s.slice(0, 300)}…` : s;
    } catch { return String(x); }
  }
  return String(x);
}

const signalMeta = (e: Envelope): SignalEnvelopeMeta => ({
  generated_at: e.fetched_at ?? null,
  status: String(e.status ?? ""),
  errors: (e.errors ?? []).map(errLine),
  guard: typeof e.extra?.guard === "string" ? e.extra.guard : "",
  degraded: typeof e.extra?.degraded === "string" ? e.extra.degraded : null,
});

/** 证据 note 里第一个括号内容(公司名 / 品种名 / 角色) */
const parenHead = (note: string): string => {
  const open = note.indexOf("(");
  const close = note.indexOf(")", open + 1);
  return open >= 0 && close > open ? note.slice(open + 1, close) : "";
};

/** note 里抓第一个捕获组;抓不到给 fallback(界面不回退成"整条 note 当文本") */
const noteField = (re: RegExp, note: string, fallback: string): string => {
  const m = note.match(re);
  return m && m[1] ? m[1] : fallback;
};

/* ---------- 台系月营收(12 家锚点) ---------- */

export interface TwCompanySignal {
  ticker: string; name: string;
  /** 资料期(YYYY-MM,由证据的 period 区间取头) */
  period: string;
  revenue_yi: number | null;
  mom_pct: number | null; yoy_pct: number | null; cum_yoy_pct: number | null;
}
export interface TwRevenueData extends SignalEnvelopeMeta {
  companies: TwCompanySignal[];
  /** 台光×金像电差分读法(取数层给的文本归因;没有就是这一期不比) */
  differential: string | null;
}
export interface CommoditySignal {
  symbol: string; name: string; use: string; unit: string;
  price: number | null; date: string;
  chg1_pct: number | null; chg7_pct: number | null; chg30_pct: number | null;
  stale: boolean;
}
export interface CommodityData extends SignalEnvelopeMeta { items: CommoditySignal[] }

export interface DramSignal {
  key: string; product: string; unit: string;
  price: number | null; session_chg_pct: number | null; date: string;
  /** official = TrendForce 公开现货页(主口径);community = 社区转录(兜底,口径降级) */
  source_kind: "official" | "community";
  stale: boolean;
  chg7_pct: number | null; chg30_pct: number | null;
}
export interface DramTrendLine { key: string; unit: string; points: [number, number][] }
export interface DramData extends SignalEnvelopeMeta {
  items: DramSignal[];
  /** 走势线来自社区转录仓(官方页不给历史)——单独标注,与官方读数不混算 */
  trend: DramTrendLine[];
  trendGuard: string;
}

export interface FreightSignal {
  key: string; label: string; cadence: string;
  value: number | null; chg_pct: number | null;
  date: string; prevDate: string;
}
export interface FreightData extends SignalEnvelopeMeta { items: FreightSignal[] }

export interface HiringSignal {
  key: string; name: string; ats: string; slug: string; role: string;
  open_roles: number | null;
  /** 标题关键词桶(桶名只说命中了什么词,不说公司在干什么) */
  buckets: Record<string, number>;
  /** 200 但零岗位:未经核实,不得读成招聘冻结 */
  zero_unverified: boolean;
  tags: string[];
}
export interface HiringData extends SignalEnvelopeMeta {
  items: HiringSignal[];
  bucketGuard: string;
  anchorsOk: number | null; anchorsExpected: number | null; anchorsFailed: string[];
  warnings: string[];
}

/** 证据 period(2026-09-01..2026-09-30)→ 资料期标签(2026-09) */
const periodMonth = (p: string | undefined): string => {
  const m = (p ?? "").match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : (p ?? "");
};

async function twRevenueOf(refresh = false): Promise<TwRevenueData> {
  const e = (await backend.fetch("tw_monthly_revenue", { refresh, archive: !refresh })).envelope;
  const companies = rows(e)
    .filter((r) => r.fields.tw_monthly_revenue || r.fields.tw_monthly_revenue_mom_pct)
    .map((r) => ({
      ticker: r.key,
      // name 在证据 note 里(name=…;period=…),从白名单键取;取不到退回代码,不编名字
      name: noteKV(r.note).name || r.key,
      period: periodMonth(r.fields.tw_monthly_revenue?.period),
      revenue_yi: num(r.fields.tw_monthly_revenue),
      mom_pct: num(r.fields.tw_monthly_revenue_mom_pct),
      yoy_pct: num(r.fields.tw_monthly_revenue_yoy_pct),
      cum_yoy_pct: num(r.fields.tw_monthly_revenue_cum_yoy_pct),
    }));
  // 差分读法:取数层给的文本证据(record_key=2383x2368)——原样显示,不做二次归因
  const diff = e.evidence.find((x) => x.field === "tw_chain_differential");
  return { ...signalMeta(e), companies, differential: diff ? str(diff) : null };
}

async function commodityOf(refresh = false): Promise<CommodityData> {
  const e = (await backend.fetch("cn_commodity_futures", { refresh, archive: !refresh })).envelope;
  const items = rows(e)
    .filter((r) => r.fields.commodity_futures_close)
    .map((r): CommoditySignal => ({
      symbol: r.key,
      name: parenHead(r.note).split("(")[0] || r.key,
      use: noteField(/用途:([^;]+)/, r.note, ""),
      unit: r.fields.commodity_futures_close?.unit ?? "",
      price: num(r.fields.commodity_futures_close),
      date: r.fields.commodity_futures_close?.period ?? "",
      chg1_pct: num(r.fields.commodity_futures_chg1_pct),
      chg7_pct: num(r.fields.commodity_futures_chg7_pct),
      chg30_pct: num(r.fields.commodity_futures_chg30_pct),
      stale: r.note.includes("资料已陈旧"),
    }));
  return { ...signalMeta(e), items };
}

async function dramOf(refresh = false): Promise<DramData> {
  const e = (await backend.fetch("dram_spot_thermo", { refresh, archive: !refresh })).envelope;
  const items = rows(e)
    .filter((r) => r.fields.dram_spot_avg || r.fields.dram_session_chg_pct)
    .map((r): DramSignal => {
      const avg = r.fields.dram_spot_avg;
      const chg = r.fields.dram_session_chg_pct;
      return {
        key: r.key,
        product: noteField(/\(([^;]+?);/, r.note, ""),
        unit: avg?.unit ?? "美元/颗",
        price: num(avg),
        session_chg_pct: num(chg),
        date: avg?.period ?? chg?.period ?? "",
        source_kind: r.note.includes("官方现货均价值") ? "official" : "community",
        stale: r.note.includes("资料已陈旧"),
        chg7_pct: num(r.fields.dram_spot_chg7_pct),
        chg30_pct: num(r.fields.dram_spot_chg30_pct),
      };
    });
  const rawTrend = (e.extra?.trend ?? {}) as { series?: { key?: unknown; unit?: unknown; points?: unknown }[]; guard?: unknown };
  const trend: DramTrendLine[] = (Array.isArray(rawTrend.series) ? rawTrend.series : [])
    .map((s) => ({
      key: String(s.key ?? ""),
      unit: String(s.unit ?? ""),
      points: (Array.isArray(s.points) ? s.points : [])
        .map((p): [number, number] | null => {
          if (!Array.isArray(p) || p.length < 2) return null;
          const t = Date.parse(String(p[0]));
          const v = Number(p[1]);
          return Number.isFinite(t) && Number.isFinite(v) ? [t, v] : null;
        })
        .filter((p): p is [number, number] => p !== null),
    }))
    .filter((s) => s.points.length > 0);
  return { ...signalMeta(e), items, trend, trendGuard: typeof rawTrend.guard === "string" ? rawTrend.guard : "" };
}

async function freightOf(refresh = false): Promise<FreightData> {
  const e = (await backend.fetch("container_freight_index", { refresh, archive: !refresh })).envelope;
  const items = rows(e)
    .filter((r) => r.fields.container_freight_index)
    .map((r): FreightSignal => {
      const cur = r.fields.container_freight_index;
      const chg = r.fields.container_freight_chg_pct;
      return {
        key: r.key,
        label: noteField(/^([^;]+);/, r.note, r.key),
        cadence: noteField(/;(每周[一二三四五六日]发布)/, r.note, ""),
        value: num(cur),
        chg_pct: num(chg),
        date: cur?.period ?? "",
        prevDate: noteField(/上一期\((\d{4}-\d{2}-\d{2})/, chg?.note ?? "", ""),
      };
    });
  return { ...signalMeta(e), items };
}

async function hiringOf(refresh = false): Promise<HiringData> {
  const e = (await backend.fetch("hiring_anchor_signal", { refresh, archive: !refresh })).envelope;
  const items = rows(e)
    .filter((r) => r.fields.hiring_open_roles)
    .map((r): HiringSignal => {
      const buckets: Record<string, number> = {};
      for (const [k, v] of Object.entries(r.fields)) {
        if (!k.startsWith("hiring_role_bucket:")) continue;
        const n = num(v);
        if (n !== null) buckets[k.slice("hiring_role_bucket:".length)] = n;
      }
      return {
        key: r.key,
        name: parenHead(r.note).split("(")[0] || r.key,
        ats: r.key.split(":")[0] ?? "",
        slug: noteField(/slug=([^;)]+)/, r.note, ""),
        role: noteField(/\(([^;]*?);/, r.note, ""),
        open_roles: num(r.fields.hiring_open_roles),
        buckets,
        zero_unverified: r.note.includes("未经核实的零值"),
        tags: noteField(/产业标签=([^;]*)/, r.note, "").split(",").filter(Boolean),
      };
    });
  const ex = e.extra ?? {};
  return {
    ...signalMeta(e),
    items,
    bucketGuard: typeof ex.bucket_guard === "string" ? ex.bucket_guard : "",
    anchorsOk: typeof ex.anchors_ok === "number" ? ex.anchors_ok : null,
    anchorsExpected: typeof ex.anchors_expected === "number" ? ex.anchors_expected : null,
    anchorsFailed: Array.isArray(ex.anchors_failed) ? ex.anchors_failed.map(String) : [],
    warnings: Array.isArray(ex.warnings) ? ex.warnings.map(String) : [],
  };
}

/* ---------- A股产业(业绩预告 / 板块估值;2026-10-15 新增,直连 A 股自己的公开数据) ---------- */

export interface PreannounceRow {
  code: string; name: string; type: string; finance: string;
  amt_lower: number | null; amt_upper: number | null;
  amp_lower: number | null; amp_upper: number | null; notice: string;
}
export interface PreannounceData extends SignalEnvelopeMeta {
  /** 报告期(YYYY-MM-DD) */
  period: string;
  companies: number | null;
  rowsRaw: number | null;
  dedupDropped: number | null;
  byType: { type: string; count: number }[];
  prehappyPct: number | null;
  turnaroundLoss: number | null;
  neutral: number | null;
  ampN: number | null; ampMedian: number | null; ampP25: number | null; ampP75: number | null;
  noticeFirst: string; noticeLast: string;
  top: PreannounceRow[]; bottom: PreannounceRow[];
  notes: string[];
}
export interface BoardValuation {
  code: string; name: string; date: string;
  pe_ttm: number | null; pb_mrq: number | null;
  /** 三点对比(不是分位):一个月前 / 一年前的 PE(TTM) 与各自快照日 */
  pe_1m: number | null; pe_1m_date: string | null;
  pe_1y: number | null; pe_1y_date: string | null;
  /** PE 一年变化 %:价格与盈利共同作用的结果,既不是涨幅也不是业绩增速 */
  pe_chg_1y_pct: number | null;
  companies: number | null; loss_count: number | null; loss_pct: number | null;
}
export interface BoardValuationData extends SignalEnvelopeMeta {
  snapshotDate: string; boardsTotal: number | null;
  items: BoardValuation[];
  notes: string[];
}

const preannounceRow = (r: Record<string, unknown>): PreannounceRow => ({
  code: String(r.code ?? ""), name: String(r.name ?? ""), type: String(r.type ?? ""), finance: String(r.finance ?? ""),
  amt_lower: typeof r.amt_lower === "number" ? r.amt_lower : null,
  amt_upper: typeof r.amt_upper === "number" ? r.amt_upper : null,
  amp_lower: typeof r.amp_lower === "number" ? r.amp_lower : null,
  amp_upper: typeof r.amp_upper === "number" ? r.amp_upper : null,
  notice: String(r.notice ?? ""),
});

async function preannounceOf(refresh = false): Promise<PreannounceData> {
  const e = (await backend.fetch("cn_preannounce_stats", { refresh, archive: !refresh })).envelope;
  const ex = e.extra ?? {};
  const st = (ex.stats ?? {}) as Record<string, unknown>;
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const byType = Object.entries((st.by_type as Record<string, unknown> | undefined) ?? {})
    .map(([type, count]) => ({ type, count: typeof count === "number" ? count : 0 }))
    .sort((a, b) => b.count - a.count);
  return {
    ...signalMeta(e),
    period: typeof ex.period === "string" ? ex.period : "",
    companies: nz(st.companies), rowsRaw: nz(st.rows_raw), dedupDropped: nz(st.dedup_dropped),
    byType,
    prehappyPct: nz(st.prehappy_pct),
    turnaroundLoss: nz(st.turnaround_loss), neutral: nz(st.neutral),
    ampN: nz(st.amp_n), ampMedian: nz(st.amp_median), ampP25: nz(st.amp_p25), ampP75: nz(st.amp_p75),
    noticeFirst: String(st.notice_first ?? ""), noticeLast: String(st.notice_last ?? ""),
    top: (Array.isArray(ex.top) ? ex.top : []).map((r) => preannounceRow(r as Record<string, unknown>)),
    bottom: (Array.isArray(ex.bottom) ? ex.bottom : []).map((r) => preannounceRow(r as Record<string, unknown>)),
    notes: Array.isArray(ex.notes) ? ex.notes.map(String) : [],
  };
}

async function boardValuationOf(refresh = false): Promise<BoardValuationData> {
  const e = (await backend.fetch("cn_industry_valuation", { refresh, archive: !refresh })).envelope;
  const ex = e.extra ?? {};
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const items = (Array.isArray(ex.items) ? ex.items : []).map((raw): BoardValuation => {
    const r = raw as Record<string, unknown>;
    return {
      code: String(r.code ?? ""), name: String(r.name ?? r.code ?? ""), date: String(r.date ?? ""),
      pe_ttm: nz(r.pe_ttm), pb_mrq: nz(r.pb_mrq),
      pe_1m: nz(r.pe_1m), pe_1m_date: (r.pe_1m_date as string | null) ?? null,
      pe_1y: nz(r.pe_1y), pe_1y_date: (r.pe_1y_date as string | null) ?? null,
      pe_chg_1y_pct: nz(r.pe_chg_1y_pct),
      companies: nz(r.companies), loss_count: nz(r.loss_count), loss_pct: nz(r.loss_pct),
    };
  });
  return {
    ...signalMeta(e),
    snapshotDate: typeof ex.snapshot_date === "string" ? ex.snapshot_date : "",
    boardsTotal: nz(ex.boards_total), items,
    notes: Array.isArray(ex.notes) ? ex.notes.map(String) : [],
  };
}

/* ---------- 产业链期货(同花顺官方:现货 / 基差 / 注册仓单 / 持仓;2026-10-16 新增) ---------- */

export interface ChainFutureItem {
  code: string; name: string; use: string; thscode: string;
  trade_date: string;
  /** 主力合约收盘(元/吨;本层品种都是吨)与当日涨跌%,涨跌已由接口的小数折成百分数 */
  main_close: number | null; change_pct: number | null;
  // 现货基准(按地区)与基差:正 = 现货升水(期货贴水)
  spot_price: number | null; spot_site: string | null; basis: number | null; basis_rate: number | null;
  // 交易所注册仓单(吨):可交割库存,不是社会库存
  receipt_amount: number | null; receipt_change: number | null; receipt_change_span: number | null;
  receipt_span_days: number | null; receipt_date: string | null;
  // 多空持仓(两侧不等 ⇒ 不是全市场持仓总量)
  long_position: number | null; short_position: number | null;
  net_position: number | null; net_position_change: number | null;
  capital_flow: number | null; twenty_day_avg_price: number | null;
  volume: number | null;
  /** 期货公司**席位**净多 / 净空前 3(会员口径,只看结构不看绝对值比较) */
  seat_top_long: { company: string; net: number }[];
  seat_top_short: { company: string; net: number }[];
  seat_count: number | null;
  /** 基差率走势(近 180 天):[[日期, 基差率%], …];缺收盘价的早期行已由取数层丢弃 */
  basis_history: [string, number][];
  basis_history_days: number | null;
  basis_history_dropped: number | null;
  /** 表内基差率 − 走势末点(现货基准不同源时不为 0) */
  basis_rate_vs_history: number | null;
}
export interface ChainFuturesData extends SignalEnvelopeMeta {
  tradeDate: string;
  items: ChainFutureItem[];
  chains: { chain: string; codes: string[] }[];
  notes: string[];
}

async function chainFuturesOf(refresh = false): Promise<ChainFuturesData> {
  const e = (await backend.fetch("cn_futures_chain", { refresh, archive: !refresh })).envelope;
  const ex = e.extra ?? {};
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const items = (Array.isArray(ex.items) ? ex.items : []).map((raw): ChainFutureItem => {
    const r = raw as Record<string, unknown>;
    return {
      code: String(r.code ?? ""), name: String(r.name ?? r.code ?? ""), use: String(r.use ?? ""),
      thscode: String(r.thscode ?? ""), trade_date: String(r.trade_date ?? ""),
      main_close: nz(r.main_close), change_pct: nz(r.change_pct),
      spot_price: nz(r.spot_price), spot_site: (r.spot_site as string | null) ?? null,
      basis: nz(r.basis), basis_rate: nz(r.basis_rate),
      receipt_amount: nz(r.receipt_amount), receipt_change: nz(r.receipt_change),
      receipt_change_span: nz(r.receipt_change_span), receipt_span_days: nz(r.receipt_span_days),
      receipt_date: (r.receipt_date as string | null) ?? null,
      long_position: nz(r.long_position), short_position: nz(r.short_position),
      net_position: nz(r.net_position), net_position_change: nz(r.net_position_change),
      capital_flow: nz(r.capital_flow), twenty_day_avg_price: nz(r.twenty_day_avg_price),
      volume: nz(r.volume),
      seat_top_long: (Array.isArray(r.seat_top_long) ? r.seat_top_long : [])
        .map((x): { company: string; net: number } | null => {
          const o = x as Record<string, unknown>;
          return typeof o?.net === "number" ? { company: String(o.company ?? ""), net: o.net } : null;
        })
        .filter((x): x is { company: string; net: number } => x !== null),
      seat_top_short: (Array.isArray(r.seat_top_short) ? r.seat_top_short : [])
        .map((x): { company: string; net: number } | null => {
          const o = x as Record<string, unknown>;
          return typeof o?.net === "number" ? { company: String(o.company ?? ""), net: o.net } : null;
        })
        .filter((x): x is { company: string; net: number } => x !== null),
      seat_count: nz(r.seat_count),
      basis_history: (Array.isArray(r.basis_history) ? r.basis_history : [])
        .map((pt): [string, number] | null => {
          if (!Array.isArray(pt) || pt.length < 2) return null;
          const d = String(pt[0]);
          const v = Number(pt[1]);
          return Number.isFinite(v) && d ? [d, v] : null;
        })
        .filter((pt): pt is [string, number] => pt !== null),
      basis_history_days: nz(r.basis_history_days),
      basis_history_dropped: nz(r.basis_history_dropped),
      basis_rate_vs_history: nz(r.basis_rate_vs_history),
    };
  });
  const chains = (Array.isArray(ex.chains) ? ex.chains : []).map((c) => {
    const r = c as Record<string, unknown>;
    return { chain: String(r.chain ?? ""), codes: Array.isArray(r.codes) ? r.codes.map(String) : [] };
  });
  return {
    ...signalMeta(e),
    tradeDate: typeof ex.trade_date === "string" ? ex.trade_date : "",
    items, chains,
    notes: Array.isArray(ex.notes) ? ex.notes.map(String) : [],
  };
}

/* ---------- A股产业背景:中国宏观月报 + 机构调研热度(2026-10-16 新增) ---------- */

export interface MacroTable {
  name: string; period: string;
  /** 最新一期的各项读数(键随表不同:manufacturing / yoy_pct / mom_pct …) */
  latest: Record<string, number | null>;
  /** 近 N 期走势(升序,左旧右新) */
  series: Record<string, number | string | null>[];
  n_points: number | null;
}
export interface MacroData extends SignalEnvelopeMeta { months: number | null; items: MacroTable[] }

export interface SurveyTop {
  code: string; name: string;
  records: number | null; orgs: number | null;
  first: string; last: string;
}
export interface SurveyData extends SignalEnvelopeMeta {
  windowStart: string; windowDays: number | null;
  records: number | null; companies: number | null; orgs: number | null;
  truncated: boolean; top: SurveyTop[];
}

async function macroOf(refresh = false): Promise<MacroData> {
  const e = (await backend.fetch("cn_macro_dashboard", { refresh, archive: !refresh })).envelope;
  const ex = e.extra ?? {};
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const items = (Array.isArray(ex.items) ? ex.items : []).map((raw): MacroTable => {
    const r = raw as Record<string, unknown>;
    const latestRaw = (r.latest ?? {}) as Record<string, unknown>;
    const latest: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(latestRaw)) latest[k] = nz(v);
    const series = (Array.isArray(r.series) ? r.series : []).map((pt) => pt as Record<string, number | string | null>);
    return { name: String(r.name ?? ""), period: String(r.period ?? ""), latest, series, n_points: nz(r.n_points) };
  });
  return { ...signalMeta(e), months: nz(ex.months), items };
}

async function surveyOf(refresh = false): Promise<SurveyData> {
  const e = (await backend.fetch("cn_institution_survey", { refresh, archive: !refresh })).envelope;
  const ex = e.extra ?? {};
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const top = (Array.isArray(ex.top) ? ex.top : []).map((raw): SurveyTop => {
    const r = raw as Record<string, unknown>;
    return {
      code: String(r.code ?? ""), name: String(r.name ?? r.code ?? ""),
      records: nz(r.records), orgs: nz(r.orgs),
      first: String(r.first ?? ""), last: String(r.last ?? ""),
    };
  });
  return {
    ...signalMeta(e),
    windowStart: typeof ex.window_start === "string" ? ex.window_start : "",
    windowDays: nz(ex.window_days), records: nz(ex.records), companies: nz(ex.companies), orgs: nz(ex.orgs),
    truncated: ex.truncated === true, top,
  };
}

/* ---------- 问财(自然语言查询;同花顺官方 API,额度约 100 次/日) ----------
 * 🔴 这一对是**按需查询**:页面**不自动跑**(打开栏目不发请求),只有用户点「查询」才发一次。
 * 同一查询 1 小时内命中快照(注册表 cache_max_age_sec=3600)⇒ 不重复消耗官方额度;
 * 「强制重查」才会再花一次。额度用尽时官方返回 401,取数层已把 401 翻译成"Key 无效或额度用尽"。
 */
export type IwencaiCell = string | number | boolean;

/** query2data:列**跟着问法走**,前端按行取列并集,不预设 schema */
export interface IwencaiQueryData extends SignalEnvelopeMeta {
  query: string;
  /** 上游返回的总行数(展示受 limit 限制,可能大于 shown) */
  count: number;
  shown: number;
  /** 本次命中快照(未消耗官方额度) */
  cached: boolean;
  rows: Record<string, IwencaiCell>[];
}
export interface IwencaiHit {
  title: string; date: string; org: string;
  score: string | number | null;
  url: string; summary: string;
}
export interface IwencaiSearchData extends SignalEnvelopeMeta {
  query: string; channel: string; count: number; cached: boolean; items: IwencaiHit[];
}

/** 行并集列序(先出现的列在前);给表格用 */
export function iwencaiColumns(rows: Record<string, IwencaiCell>[]): string[] {
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  return cols;
}

async function iwencaiQueryOf(query: string, limit = 30, refresh = false): Promise<IwencaiQueryData> {
  const r = await backend.fetch("iwencai_query", { args: { query, limit }, refresh });
  const e = r.envelope;
  const ex = e.extra ?? {};
  const nz = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const rows = (Array.isArray(ex.rows) ? ex.rows : [])
    .map((raw) => raw as Record<string, unknown>)
    .filter((row) => row !== null && typeof row === "object")
    .map((row) => {
      const cells: Record<string, IwencaiCell> = {};
      for (const [k, v] of Object.entries(row)) {
        cells[k] = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : String(v ?? "");
      }
      return cells;
    });
  return {
    ...signalMeta(e),
    query: typeof ex.query === "string" ? ex.query : query,
    count: nz(ex.count) ?? rows.length, shown: nz(ex.shown) ?? rows.length,
    cached: r.cached === true, rows,
  };
}

async function iwencaiSearchOf(query: string, channel = "report", size = 20, refresh = false): Promise<IwencaiSearchData> {
  const r = await backend.fetch("iwencai_search", { args: { query, channel, size }, refresh });
  const e = r.envelope;
  const ex = e.extra ?? {};
  const items = (Array.isArray(ex.items) ? ex.items : []).map((raw): IwencaiHit => {
    const it = raw as Record<string, unknown>;
    const score = it.score;
    return {
      title: String(it.title ?? ""), date: String(it.date ?? ""), org: String(it.org ?? ""),
      score: typeof score === "string" || typeof score === "number" ? score : null,
      url: String(it.url ?? ""), summary: String(it.summary ?? ""),
    };
  });
  return {
    ...signalMeta(e),
    query: typeof ex.query === "string" ? ex.query : query,
    channel: typeof ex.channel === "string" ? ex.channel : channel,
    count: typeof ex.count === "number" ? ex.count : items.length,
    cached: r.cached === true, items,
  };
}

export const api = {
  quote: (codes: string, refresh = false) => quoteMap(codes.split(",").map((c) => c.trim()).filter(Boolean), refresh),
  announcements: announcementsOf,
  news: newsOf,

  /** 首页顶上那一条：A 股四大指数 + 全球四个指数，**一次请求**取齐（首页要反复刷新，别拆成两次） */
  marketStrip: async (refresh = false): Promise<{ cn: (IndexQuote & { note?: string })[]; global: GlobalIndex[] }> => {
    const e = await env("tx_quotes_batch", { args: { codes: [...CN_INDEX_CODES, ...GLOBAL_INDEX_SPECS.map(([key]) => key)] }, refresh });
    const cn = cnIndexTiles(e);
    const global = globalIndexRows(e);
    // 八个一个都没取到：报错让页面说「没取到」，而不是八格「—」看着像正常
    if (![...cn, ...global].some((x) => x.price !== null)) throw new Error("指数未取得可用数据，请稍后刷新；不代表市场没有变化。");
    return { cn, global };
  },

  macroProbability: macroProbabilityOf,
  globalIndices: async (refresh = false): Promise<GlobalIndex[]> => {
    const result = globalIndexRows(await env("tx_quotes_batch", { args: { codes: GLOBAL_INDEX_SPECS.map(([key]) => key) }, refresh }));
    if (!result.some((r) => r.price !== null)) throw new Error("全球指数未取得可用数据，请稍后刷新；不代表市场没有变化。");
    return result;
  },
  radar: () => radarOf(false),
  radarRefresh: () => radarOf(true),
  gpuRent: () => gpuRentOf(false),
  gpuRentRefresh: () => gpuRentOf(true),
  /** 产业信号 · 其余五个小栏目(2026-10-15 新增;均"先存档、后台刷") */
  twRevenue: () => twRevenueOf(false),
  twRevenueRefresh: () => twRevenueOf(true),
  commodity: () => commodityOf(false),
  commodityRefresh: () => commodityOf(true),
  dram: () => dramOf(false),
  dramRefresh: () => dramOf(true),
  freight: () => freightOf(false),
  freightRefresh: () => freightOf(true),
  hiring: () => hiringOf(false),
  hiringRefresh: () => hiringOf(true),
  /** A股产业(2026-10-15 新增):业绩预告 / 板块估值 */
  preannounce: () => preannounceOf(false),
  preannounceRefresh: () => preannounceOf(true),
  boardValuation: () => boardValuationOf(false),
  boardValuationRefresh: () => boardValuationOf(true),
  chainFutures: () => chainFuturesOf(false),
  chainFuturesRefresh: () => chainFuturesOf(true),
  macro: () => macroOf(false),
  macroRefresh: () => macroOf(true),
  survey: () => surveyOf(false),
  surveyRefresh: () => surveyOf(true),
  /** 问财(按需查询,打开栏目**不**自动跑):不带 Fresh 的先吃 1 小时内快照,不重复消耗官方额度 */
  iwencaiQuery: (query: string, limit = 30) => iwencaiQueryOf(query, limit, false),
  iwencaiQueryFresh: (query: string, limit = 30) => iwencaiQueryOf(query, limit, true),
  iwencaiSearch: (query: string, channel = "report", size = 20) => iwencaiSearchOf(query, channel, size, false),
  iwencaiSearchFresh: (query: string, channel = "report", size = 20) => iwencaiSearchOf(query, channel, size, true),
  portfolio: (method: CostMethod = "average") => portfolioOf(method),
  refreshPortfolio: (method: CostMethod = "average") => portfolioOf(method, true),
  addTrade: addTradeTo,
  removeTrade: removeTradeFrom,
  resolveLegacy: resolveLegacyPosition,
  importTrades: importTradesTo,
  /** 删旧版清仓记录(流水之前手记的) */
  removeClosed: async (id: string, method: CostMethod = "average"): Promise<PortfolioData> => {
    await backend.ledgerDelete("closed_position", id);
    return reloadAfterWrite(method, "这条清仓记录已经删掉");
  },
  myReports: (): Promise<MyReport[]> => backend.reports(),
  uploadReport: (name: string, content: string): Promise<MyReport> => backend.reportUpload(name, content),
  deleteReport: async (id: string): Promise<{ ok: boolean }> => ({ ok: (await backend.reportDelete(id)).removed }),
};
