import assert from "node:assert/strict";
import test from "node:test";
import { buildCompareAiPrompt, compareExtremes, toggleCompareSymbol, type CompareStockRow } from "../src/verticals/finance/lib/stockCompare.ts";

const row = (over: Partial<CompareStockRow>): CompareStockRow => ({
  symbol: "600519",
  name: "贵州茅台",
  currency: "CNY",
  price: 1500,
  change_pct: 1.2,
  pe_ttm: 22,
  pb: 6.5,
  pe_mrq: 21,
  ps_ttm: 9.2,
  pcf_ttm: 18,
  turnover_pct: 0.4,
  mcap_yi: 18800,
  ...over,
});

test("对比标的勾选上限 4 只且支持再次点击移除", () => {
  let list: string[] = [];
  for (const s of ["A", "B", "C", "D", "E"]) list = toggleCompareSymbol(list, s);
  assert.deepEqual(list, ["A", "B", "C", "D"]);
  list = toggleCompareSymbol(list, "B");
  assert.deepEqual(list, ["A", "C", "D"]);
});

test("极值计算排除亏损负估值，仅对正估值标最低", () => {
  const rows = [
    row({ symbol: "LOSS", name: "亏损股", pe_ttm: -15, pb: 1.8, change_pct: -2.0, turnover_pct: 5.1 }),
    row({ symbol: "VAL", name: "低估股", pe_ttm: 8.5, pb: 0.9, change_pct: 3.4, turnover_pct: 1.2 }),
    row({ symbol: "HIGH", name: "高估股", pe_ttm: 45, pb: 4.2, change_pct: 0.5, turnover_pct: 2.3 }),
  ];
  const ex = compareExtremes(rows);
  assert.equal(ex.bestChangeSymbol, "VAL");
  assert.equal(ex.lowestPeSymbol, "VAL");
  assert.equal(ex.lowestPbSymbol, "VAL");
  assert.equal(ex.highestTurnoverSymbol, "LOSS");

  const prompt = buildCompareAiPrompt(rows);
  assert.match(prompt, /亏损股（LOSS）/);
  assert.match(prompt, /估值与安全边际对比/);
});
