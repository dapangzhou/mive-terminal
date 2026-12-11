/**
 * 有色与关键资源产业链快照解析与 AI 提示词构建。
 * 兼容两类数据源结构：
 * 1. cn_futures_chain：优先读取 extra.items；若为空则从 evidence[] 按 record_key 聚合兜底。
 * 2. cn_commodity_futures / futures_realtime：按品种补全涨跌幅与近 7/30 日趋势。
 */
import type { Envelope, Evidence } from "./backend.ts";

export interface CommodityChainRow {
  code: string;
  name: string;
  mainClose: number | null;
  changePct: number | null;
  spotPrice: number | null;
  spotSite: string | null;
  basisRate: number | null;
  receiptAmount: number | null;
  receiptChange: number | null;
  netPosition: number | null;
  tradeDate: string;
  chg7Pct: number | null;
  chg30Pct: number | null;
  unit: string;
  note: string;
}

export interface CommoditySnapshot {
  items: CommodityChainRow[];
  tradeDate: string;
  fetchedAt: string | null;
}

const SYMBOL_NAMES: Record<string, string> = {
  CU: "沪铜",
  AL: "沪铝",
  LC: "碳酸锂",
  AU: "沪金",
  AG: "沪银",
  NI: "沪镍",
  SN: "沪锡",
  ZN: "沪锌",
  SI: "工业硅",
  PS: "多晶硅",
};

const DISPLAY_ORDER = ["CU", "AL", "LC", "AU", "AG", "NI", "SN", "ZN", "SI", "PS"];

function normCode(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/\.[A-Z]+$/, "");
  const m = s.match(/^([A-Z]{1,3})\d*$/);
  return m?.[1] ?? s;
}

function asNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function upsertRow(map: Map<string, CommodityChainRow>, code: string): CommodityChainRow {
  const k = normCode(code);
  const existing = map.get(k);
  if (existing) return existing;
  const created: CommodityChainRow = {
    code: k,
    name: SYMBOL_NAMES[k] ?? k,
    mainClose: null,
    changePct: null,
    spotPrice: null,
    spotSite: null,
    basisRate: null,
    receiptAmount: null,
    receiptChange: null,
    netPosition: null,
    tradeDate: "",
    chg7Pct: null,
    chg30Pct: null,
    unit: "元/吨",
    note: "",
  };
  map.set(k, created);
  return created;
}

function ingestEvidence(map: Map<string, CommodityChainRow>, evs: Evidence[] | undefined) {
  if (!Array.isArray(evs)) return;
  for (const ev of evs) {
    const key = asStr(ev.record_key || ev.symbol);
    if (!key) continue;
    const row = upsertRow(map, key);
    const val = asNum(ev.value);
    if (ev.period && (!row.tradeDate || ev.period > row.tradeDate)) row.tradeDate = ev.period;
    if (ev.unit && row.unit === "元/吨") row.unit = ev.unit;
    if (ev.note && !row.note) row.note = ev.note;

    switch (ev.field) {
      case "cn_futures_main_close":
        if (row.mainClose === null) row.mainClose = val;
        break;
      case "cn_futures_basis_rate":
        if (row.basisRate === null) row.basisRate = val;
        break;
      case "cn_futures_warehouse_receipt":
        if (row.receiptAmount === null) row.receiptAmount = val;
        break;
      case "cn_futures_net_position":
        if (row.netPosition === null) row.netPosition = val;
        break;
      case "commodity_futures_close":
      case "futures_last_price":
      case "last_price":
        if (row.mainClose === null) row.mainClose = val;
        break;
      case "commodity_futures_chg1_pct":
      case "futures_change_pct":
      case "change_pct":
        if (row.changePct === null) row.changePct = val;
        break;
      case "commodity_futures_chg7_pct":
        if (row.chg7Pct === null) row.chg7Pct = val;
        break;
      case "commodity_futures_chg30_pct":
        if (row.chg30Pct === null) row.chg30Pct = val;
        break;
      default:
        break;
    }
  }
}

export function parseCommoditySnapshot(
  chainEnv?: Partial<Envelope> | null,
  commodityOrRtEnv?: Partial<Envelope> | null,
): CommoditySnapshot {
  const map = new Map<string, CommodityChainRow>();
  const extra = (chainEnv?.extra ?? {}) as Record<string, unknown>;
  const extraItems = Array.isArray(extra.items) ? extra.items : [];

  for (const raw of extraItems) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const code = normCode(asStr(r.code));
    if (!code) continue;
    const row = upsertRow(map, code);
    row.name = asStr(r.name) || row.name;
    row.mainClose = asNum(r.main_close) ?? row.mainClose;
    row.changePct = asNum(r.change_pct) ?? row.changePct;
    row.spotPrice = asNum(r.spot_price) ?? row.spotPrice;
    row.spotSite = asStr(r.spot_site) || row.spotSite;
    row.basisRate = asNum(r.basis_rate) ?? row.basisRate;
    row.receiptAmount = asNum(r.receipt_amount) ?? row.receiptAmount;
    row.receiptChange = asNum(r.receipt_change) ?? row.receiptChange;
    row.netPosition = asNum(r.net_position) ?? row.netPosition;
    row.tradeDate = asStr(r.trade_date) || row.tradeDate;
    row.note = asStr(r.use) || row.note;
  }

  // 若 extra.items 不存在或不完整，用 chainEnv.evidence 兜底；再用 commodity/realtime 补齐短中期涨跌
  ingestEvidence(map, chainEnv?.evidence);
  ingestEvidence(map, commodityOrRtEnv?.evidence);

  const items = [...map.values()]
    .filter((r) => r.mainClose !== null || r.basisRate !== null || r.receiptAmount !== null)
    .sort((a, b) => {
      const ia = DISPLAY_ORDER.indexOf(a.code);
      const ib = DISPLAY_ORDER.indexOf(b.code);
      const pa = ia === -1 ? 999 : ia;
      const pb = ib === -1 ? 999 : ib;
      return pa !== pb ? pa - pb : a.code.localeCompare(b.code);
    });

  const tradeDate =
    asStr(extra.trade_date) ||
    items.map((x) => x.tradeDate).filter(Boolean).sort().at(-1) ||
    "";

  return {
    items,
    tradeDate,
    fetchedAt: chainEnv?.fetched_at ?? commodityOrRtEnv?.fetched_at ?? null,
  };
}

export function commodityAiPrompt(items: CommodityChainRow[], tradeDate: string): string {
  const lines = items.slice(0, 8).map((x) => {
    const parts = [
      `${x.name}(${x.code})`,
      `主力 ${x.mainClose ?? "—"}${x.unit}`,
      x.changePct != null ? `日 ${x.changePct > 0 ? "+" : ""}${x.changePct.toFixed(2)}%` : null,
      x.basisRate != null ? `基差率 ${x.basisRate > 0 ? "+" : ""}${x.basisRate.toFixed(2)}%` : null,
      x.receiptAmount != null ? `仓单 ${x.receiptAmount.toLocaleString("zh-CN")}吨` : null,
      x.chg30Pct != null ? `30日 ${x.chg30Pct > 0 ? "+" : ""}${x.chg30Pct.toFixed(2)}%` : null,
    ].filter(Boolean);
    return `- ${parts.join("｜")}`;
  });
  return (
    `请基于以下有色与关键资源期货及基差仓单快照（业务日 ${tradeDate || "最新"}），拆解当前板块供需强弱：` +
    `\n${lines.join("\n")}\n` +
    `请分析：① 哪些品种处于现货升水/去库紧平衡；② 价格走势与仓单变化的背离；③ 后续最需要跟踪的 3 个供需验证信号。`
  );
}
