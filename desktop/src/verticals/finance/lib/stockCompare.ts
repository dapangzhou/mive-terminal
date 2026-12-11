/**
 * 多股横向 PK 对比纯逻辑（最多 4 只）。
 * 遵循全站口径：负值 PE / PB 原样保留，不参与“最低估值”高亮，避免亏损股误导排序。
 */

export interface CompareStockRow {
  symbol: string;
  name: string;
  currency?: string;
  price: number | null;
  change_pct: number | null;
  pe_ttm: number | null;
  pb: number | null;
  pe_mrq: number | null;
  ps_ttm: number | null;
  pcf_ttm: number | null;
  turnover_pct: number | null;
  mcap_yi: number | null;
}

export interface CompareExtremes {
  bestChangeSymbol: string | null;
  lowestPeSymbol: string | null;
  lowestPbSymbol: string | null;
  lowestPsSymbol: string | null;
  highestTurnoverSymbol: string | null;
}

export const COMPARE_MAX = 4;

export function toggleCompareSymbol(list: string[], symbol: string, max = COMPARE_MAX): string[] {
  if (list.includes(symbol)) return list.filter((s) => s !== symbol);
  if (list.length >= max) return list;
  return [...list, symbol];
}

function minPositiveBy(rows: CompareStockRow[], pick: (r: CompareStockRow) => number | null): string | null {
  const valid = rows
    .map((r) => ({ sym: r.symbol, val: pick(r) }))
    .filter((x): x is { sym: string; val: number } => x.val !== null && Number.isFinite(x.val) && x.val > 0);
  if (valid.length < 2) return null;
  valid.sort((a, b) => a.val - b.val);
  return valid[0]!.sym;
}

function maxBy(rows: CompareStockRow[], pick: (r: CompareStockRow) => number | null): string | null {
  const valid = rows
    .map((r) => ({ sym: r.symbol, val: pick(r) }))
    .filter((x): x is { sym: string; val: number } => x.val !== null && Number.isFinite(x.val));
  if (valid.length < 2) return null;
  valid.sort((a, b) => b.val - a.val);
  return valid[0]!.sym;
}

export function compareExtremes(rows: CompareStockRow[]): CompareExtremes {
  return {
    bestChangeSymbol: maxBy(rows, (r) => r.change_pct),
    lowestPeSymbol: minPositiveBy(rows, (r) => r.pe_ttm),
    lowestPbSymbol: minPositiveBy(rows, (r) => r.pb),
    lowestPsSymbol: minPositiveBy(rows, (r) => r.ps_ttm),
    highestTurnoverSymbol: maxBy(rows, (r) => r.turnover_pct),
  };
}

export function buildCompareAiPrompt(rows: CompareStockRow[]): string {
  const lines = rows.map((r) => {
    const chg = r.change_pct == null ? "—" : `${r.change_pct > 0 ? "+" : ""}${r.change_pct.toFixed(2)}%`;
    return `- ${r.name || r.symbol}（${r.symbol}）：现价 ${r.price ?? "—"} ${r.currency ?? ""}｜涨跌 ${chg}｜市值 ${r.mcap_yi ?? "—"}亿｜PE(TTM) ${r.pe_ttm ?? "—"}｜PB ${r.pb ?? "—"}｜PS ${r.ps_ttm ?? "—"}｜换手 ${r.turnover_pct ?? "—"}%`;
  });
  return (
    `请对以下 ${rows.length} 只标的做横向 PK 对比分析（严禁凭空编造数据，缺项写未披露）：\n` +
    `${lines.join("\n")}\n` +
    `请按四维拆解：① 估值与安全边际对比（PE/PB/PS 差异背后是否对应增速或资产质量差距）；② 盈利质量与现金流特征；③ 当前市场定价计入的预期差；④ 各自最脆弱的关键假设与证伪风险信号。`
  );
}
