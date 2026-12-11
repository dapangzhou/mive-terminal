import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { api } from "../src/verticals/finance/lib/api.ts";
import { backend, type FetchResult } from "../src/verticals/finance/lib/backend.ts";
import { mergePolledQuotes, quoteFailure, quoteSnapshotTime } from "../src/verticals/finance/lib/quoteSnapshot.ts";

test("轮询合并：这一轮问了却没返回的股票不留上一轮的旧价；没问的（休市市场）保留（审计 C5）", () => {
  const full = { A: { price: 10 }, B: { price: 20 }, HK1: { price: 300 } };
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 } }, ["A", "B"]), { A: { price: 11 }, HK1: { price: 300 } }, "B 这轮没回来：显示「—」");
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 }, B: { price: 21 } }, ["A", "B"]), { A: { price: 11 }, B: { price: 21 }, HK1: { price: 300 } });
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 } }), { A: { price: 11 } }, "首次 / 手动刷新整体替换");
  const hook = readFileSync(new URL("../src/verticals/finance/hooks/useLiveQuotes.ts", import.meta.url), "utf8");
  assert.ok(hook.includes("setQuotes((prev) => mergePolledQuotes(prev, data, onlyCodes));"));
  assert.ok(!hook.includes("{ ...prev, ...data }"), "不再直接叠在旧快照上");
});

test("自动取数要求 fresh，时间跟随价格证据，不把缓存收到时间冒充源时间", async () => {
  const original = backend.fetch;
  const seen: unknown[] = [];
  const stamp = "2026-09-04T01:30:00Z";
  backend.fetch = async (endpoint, opts) => {
    seen.push({ endpoint, opts });
    return { cached: true, fetched_at: "2026-09-05T01:30:00Z", envelope: {
      fetched_at: "2026-09-05T01:30:00Z", evidence: [
        { record_key: "sh600519", field: "price", value: 100, period: "2026-09-04", fetched_at: stamp },
        { record_key: "sh600519", field: "quote_time", value: "20260904093000", period: "2026-09-04" },
      ],
    } } as FetchResult;
  };
  try {
    const quotes = await api.quote("600519", true);
    assert.equal(quotes["600519"]?.price, 100);
    assert.equal(quotes["600519"]?.fetched_at, stamp);
    assert.equal(quotes["600519"]?.quote_time, "20260904093000", "成交时间原样带下去，首页当日盈亏靠它认节假日");
    assert.equal(quoteSnapshotTime(quotes), Date.parse(stamp));
    assert.deepEqual(seen, [
      { endpoint: "tx_quotes_batch", opts: { args: { codes: ["600519"] }, refresh: true } },
      // 官方估值快照(同花顺):给 A 股补 PE(MRQ)/PS(TTM)/PCF(TTM) —— 腾讯那份估值只有 PE(TTM)/PB。
      // 它取不到不影响行情(上面的断言就是证据:那份假信封里没有估值字段,合并逻辑原样放过)。
      // 🔴 估值是日级数据(服务端缓存 15 分钟),不跟行情一起强制穿透:否则每次 10 秒轮询
      //    都要多打一次上游(~1 秒),白白拖慢行情显示。
      { endpoint: "fuyao_valuation", opts: { args: { codes: ["600519"] } } },
    ]);
    const hook = readFileSync(new URL("../src/verticals/finance/hooks/useLiveQuotes.ts", import.meta.url), "utf8");
    assert.match(hook, /api\.quote\(requested, true\)/);
    assert.doesNotMatch(hook, /setUpdatedAt\(Date\.now\(\)\)/);
  } finally { backend.fetch = original; }
});

test("行情与估值并发：估值慢不再把行情显示再拖一个往返", async () => {
  const original = backend.fetch;
  const stamp = "2026-09-04T01:30:00Z";
  let release!: (r: FetchResult) => void;
  let valuationStarted = false;
  backend.fetch = ((endpoint: string) => {
    if (endpoint === "tx_quotes_batch") return new Promise<FetchResult>((res) => { release = res; });
    valuationStarted = true;
    return Promise.resolve({ cached: true, fetched_at: "2026-09-05T01:30:00Z", envelope: { fetched_at: "2026-09-05T01:30:00Z", evidence: [] } } as FetchResult);
  }) as typeof backend.fetch;
  try {
    const pending = api.quote("600519", true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(valuationStarted, true, "行情还没回来，估值请求就应该已经发出（两个跨境往返并行，而不是相加）");
    release({ cached: true, fetched_at: "2026-09-05T01:30:00Z", envelope: {
      fetched_at: "2026-09-05T01:30:00Z",
      evidence: [{ record_key: "sh600519", field: "price", value: 100, period: "2026-09-04", fetched_at: stamp }],
    } } as FetchResult);
    const quotes = await pending;
    assert.equal(quotes["600519"]?.price, 100);
  } finally { backend.fetch = original; }
});

test("混合市场显示最早快照；空值与缺时间不伪造新时间", () => {
  const old = { price: 10, fetched_at: "2026-09-03T12:00:00Z" };
  const fresh = { price: 20, fetched_at: "2026-09-04T12:00:00Z" };
  assert.equal(quoteSnapshotTime({ old, fresh }), Date.parse(old.fetched_at));
  assert.equal(quoteSnapshotTime({}), null);
  assert.equal(quoteSnapshotTime({ empty: { price: null, fetched_at: fresh.fetched_at } }), null);
  assert.equal(quoteSnapshotTime({ old, unknown: { price: 30 } }), null);
  assert.equal(quoteSnapshotTime({ bad: { price: 30, fetched_at: "bad" } }), null);
});

test("取数失败不把旧价留着当现价：手动刷新失败马上撤价并提示，轮询连续失败才撤（第四轮审计 C1）", () => {
  const prev = { A: { price: 10 }, B: { price: 20 }, HK1: { price: 300 } };
  const manual = quoteFailure(1);
  assert.ok(manual, "手动 / 首次取数第一次失败就要处理（自动取数关着时没有下一拍来纠正）");
  assert.deepEqual(manual.drop(prev), {});
  assert.match(manual.error, /行情获取失败/);
  assert.equal(quoteFailure(1, ["A", "B"]), null, "轮询第一次失败先不打扰");
  const polled = quoteFailure(2, ["A", "B"]);
  assert.ok(polled);
  assert.deepEqual(polled.drop(prev), { HK1: { price: 300 } }, "只撤这一轮问了的，休市市场的快照保留");
  const hook = readFileSync(new URL("../src/verticals/finance/hooks/useLiveQuotes.ts", import.meta.url), "utf8");
  assert.match(hook, /const failed = quoteFailure\(failuresRef\.current, onlyCodes, e instanceof Error \? e\.message : String\(e\)\);\s*if \(failed\) \{ setQuotes\(failed\.drop\); setError\(failed\.error\); \}/);
});

test("🔴 失败原因要带出来:服务端 5xx / 代码不存在 / 网络断,用户看到的是三句不同的话", () => {
  const manual = quoteFailure(1, undefined, "服务端刚才短暂不可用，等几秒重试")!;
  assert.match(manual.error, /行情获取失败，可以点刷新再试（服务端刚才短暂不可用，等几秒重试）/);
  const polled = quoteFailure(2, ["A"], "连接不到编排器 API:Failed to fetch")!;
  assert.match(polled.error, /正在重试…（连接不到编排器 API/);
  // 没给原因时保持原样(不拼出一个空括号)
  assert.equal(quoteFailure(1)!.error, "行情获取失败，可以点刷新再试");
  assert.equal(quoteFailure(2, ["A"])!.error, "行情获取失败，正在重试…");
  // 原因要压平空白并截断,别把整段 HTML 502 页面塞进提示
  const long = quoteFailure(1, undefined, `很长的原因\n换行\n${"x".repeat(200)}`)!;
  assert.ok(!long.error.includes("\n") && long.error.length < 140, long.error);
});
