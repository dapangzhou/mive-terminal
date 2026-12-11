import assert from "node:assert/strict";
import test from "node:test";
import { commodityAiPrompt, parseCommoditySnapshot } from "../src/verticals/finance/lib/commodityChain.ts";

test("有色与关键资源快照解析：兼容 extra.items 与 evidence 兜底并按优先级排序", () => {
  const fromItems = parseCommoditySnapshot(
    {
      fetched_at: "2026-11-24T06:00:00Z",
      extra: {
        trade_date: "2026-11-24",
        items: [
          { code: "LC", name: "碳酸锂", main_close: 78500, change_pct: 1.82, basis_rate: 1.15, receipt_amount: 41200, trade_date: "2026-11-24" },
          { code: "CU", name: "沪铜", main_close: 75200, change_pct: -0.45, basis_rate: -0.3, receipt_amount: 65800, trade_date: "2026-11-24" },
        ],
      },
    },
    {
      evidence: [
        { script: "cn_commodity_futures", symbol: "MARKET", market: "CN", field: "commodity_futures_chg30_pct", record_key: "CU0", value: 4.2, unit: "%", period: "2026-11-24", as_of: "2026-11-24", source: "shfe", endpoint: "cn_commodity_futures", fetched_at: "2026-11-24T06:00:00Z", adjustment: "raw", raw_ref: null },
      ],
    },
  );
  assert.equal(fromItems.tradeDate, "2026-11-24");
  assert.deepEqual(fromItems.items.map((x) => x.code), ["CU", "LC"]);
  assert.equal(fromItems.items[0]?.chg30Pct, 4.2);

  // extra.items 为空时，从 evidence 兜底
  const fromEv = parseCommoditySnapshot({
    evidence: [
      { script: "cn_futures_chain", symbol: "MARKET", market: "CN", field: "cn_futures_main_close", record_key: "AL", value: 20450, unit: "元/吨", period: "2026-11-24", as_of: "2026-11-24", source: "fuyao", endpoint: "cn_futures_chain", fetched_at: "2026-11-24T06:00:00Z", adjustment: "raw", raw_ref: null },
      { script: "cn_futures_chain", symbol: "MARKET", market: "CN", field: "cn_futures_basis_rate", record_key: "AL", value: 0.65, unit: "%", period: "2026-11-24", as_of: "2026-11-24", source: "fuyao", endpoint: "cn_futures_chain", fetched_at: "2026-11-24T06:00:00Z", adjustment: "raw", raw_ref: null },
    ],
  });
  assert.equal(fromEv.items.length, 1);
  assert.equal(fromEv.items[0]?.name, "沪铝");
  assert.equal(fromEv.items[0]?.mainClose, 20450);
  assert.equal(fromEv.items[0]?.basisRate, 0.65);

  const prompt = commodityAiPrompt(fromItems.items, "2026-11-24");
  assert.match(prompt, /沪铜\(CU\).*主力 75200/);
  assert.match(prompt, /碳酸锂\(LC\)/);
});
