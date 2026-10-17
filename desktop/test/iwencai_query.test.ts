/**
 * 问财(自然语言查询)的解析与请求口径。全程假数据。
 * 🔴 这里盯三件事:
 *   ① 「查询」不带 refresh(先吃 1 小时快照,不重复消耗官方额度),「强制重查」才带 refresh;
 *   ② 失败信封(401 = Key 未激活或当日额度用尽)原样透出,不当成"没有符合条件的结果";
 *   ③ 列是跟着问法走的:前端只做行/列并集,不预设 schema。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { api, errLine, iwencaiColumns } from "../src/verticals/finance/lib/api.ts";
import { backend, type FetchResult } from "../src/verticals/finance/lib/backend.ts";

const okResult = (envelopeExtra: Record<string, unknown>, over: Partial<FetchResult> = {}): FetchResult => ({
  envelope: {
    script: "iwencai_query", symbol: "", market: "CN", status: "ok", fetched_at: "2026-10-16T14:03:00+08:00",
    primary_source: "iwencai", used_sources: ["iwencai"], evidence: [], errors: [], missing: [],
    extra: envelopeExtra,
  },
  duration_ms: 900, cached: false, fetched_at: "2026-10-16T14:03:00+08:00", ...over,
} as FetchResult);

test("问财查询:「查询」不带 refresh(先吃快照),行/列按本次返回原样解析,guard 随信封下发", async () => {
  const original = backend.fetch;
  const calls: unknown[] = [];
  backend.fetch = async (endpoint, opts) => {
    calls.push({ endpoint, opts });
    return okResult({
      query: "创业板指最新市盈率", count: 1, shown: 1,
      rows: [{ "市盈率(PE,TTM)": 34.56, "指数简称": "创业板指", "是否停牌": false }],
      guard: "问财是自然语言问答",
    });
  };
  try {
    const d = await api.iwencaiQuery("创业板指最新市盈率", 30);
    assert.deepEqual(calls, [{ endpoint: "iwencai_query", opts: { args: { query: "创业板指最新市盈率", limit: 30 }, refresh: false } }]);
    assert.equal(d.status, "ok");
    assert.equal(d.cached, false);
    assert.equal(d.count, 1);
    assert.deepEqual(iwencaiColumns(d.rows), ["市盈率(PE,TTM)", "指数简称", "是否停牌"]);
    assert.equal(d.rows[0]!["市盈率(PE,TTM)"], 34.56);
    assert.equal(d.rows[0]!["是否停牌"], false);
    assert.equal(d.guard, "问财是自然语言问答");
  } finally { backend.fetch = original; }
});

test("问财查询:「强制重查」带 refresh=true(再消耗一次官方额度)", async () => {
  const original = backend.fetch;
  const calls: unknown[] = [];
  backend.fetch = async (endpoint, opts) => {
    calls.push({ endpoint, opts });
    return okResult({ query: "q", count: 0, shown: 0, rows: [] });
  };
  try {
    await api.iwencaiQueryFresh("q", 10);
    assert.deepEqual(calls, [{ endpoint: "iwencai_query", opts: { args: { query: "q", limit: 10 }, refresh: true } }]);
  } finally { backend.fetch = original; }
});

test("问财查询:命中快照时 cached=true(界面要如实说「未消耗额度」),不拿它冒充新取", async () => {
  const original = backend.fetch;
  backend.fetch = async () => okResult({ query: "q", count: 2, shown: 2, rows: [{ 名称: "A" }, { 名称: "B" }] }, { cached: true });
  try {
    const d = await api.iwencaiQuery("q");
    assert.equal(d.cached, true);
    assert.equal(d.rows.length, 2);
  } finally { backend.fetch = original; }
});

test("问财查询:401(Key 未激活 / 额度用尽)按失败信封透出,理由原样带出、行数为 0", async () => {
  const original = backend.fetch;
  backend.fetch = async () => ({
    envelope: {
      script: "iwencai_query", symbol: "", market: "CN", status: "failed", fetched_at: "2026-10-16T14:03:00+08:00",
      primary_source: "iwencai", used_sources: ["iwencai"], evidence: [], missing: [], extra: {},
      errors: ["问财 401:Key 无效,或当日额度已用尽(官方约 100 次/日,超限同样返回 401;额度按日重置,明天自动恢复)"],
    },
    duration_ms: 700, cached: false, fetched_at: "2026-10-16T14:03:00+08:00",
  } as FetchResult);
  try {
    const d = await api.iwencaiQuery("q");
    assert.equal(d.status, "failed");
    assert.equal(d.rows.length, 0);
    assert.match(d.errors.join(" "), /额度已用尽/);
  } finally { backend.fetch = original; }
});

test("问财查询:行里混进非字典(上游怪形状)不崩、不冒充成行", async () => {
  const original = backend.fetch;
  backend.fetch = async () => okResult({ query: "q", count: 3, shown: 3, rows: [{ a: 1 }, null, "oops"] });
  try {
    const d = await api.iwencaiQuery("q");
    assert.equal(d.rows.length, 1);
    assert.deepEqual(d.rows[0], { a: 1 });
  } finally { backend.fetch = original; }
});

test("🔴 失败原因是**对象**时(带 auth_env 的端点未配置 Key 的线上真实形状)要给出人话,不是「[object Object]」", async () => {
  const original = backend.fetch;
  backend.fetch = async () => ({
    envelope: {
      script: "iwencai_query", symbol: "", market: "CN", status: "failed", fetched_at: "2026-10-16T17:02:25+08:00",
      primary_source: "iwencai", used_sources: ["iwencai"], evidence: [], missing: [], extra: {},
      errors: [{ source: "iwencai", endpoint: "iwencai_query", error: "RuntimeError: 端点需要环境变量 IWENCAI_API_KEY(未设置)", at: "2026-10-16T17:02:25+08:00" }],
    },
    duration_ms: 393, cached: false, fetched_at: "2026-10-16T17:02:25+08:00",
  } as FetchResult);
  try {
    const d = await api.iwencaiQuery("q");
    assert.equal(d.status, "failed");
    assert.doesNotMatch(d.errors.join(" "), /object Object/);
    assert.match(d.errors.join(" "), /IWENCAI_API_KEY/);
  } finally { backend.fetch = original; }
});

test("errLine:字符串原样;对象取 error/message/reason/detail;都不认才退回 JSON(截断)", () => {
  assert.equal(errLine("直接一句话"), "直接一句话");
  assert.equal(errLine({ source: "s", error: "这行是原因", at: "t" }), "这行是原因");
  assert.equal(errLine({ message: "  " , reason: "次选" }), "次选");
  assert.equal(errLine({ detail: "细节" }), "细节");
  assert.equal(errLine(null), "null");
  assert.equal(errLine(7), "7");
  const long = errLine({ weird: "x".repeat(500) });
  assert.ok(long.length <= 301 && long.endsWith("…"));
});

test("问财搜索:channel 原样传给端点,标题/日期/机构/相关度/链接逐条解析", async () => {
  const original = backend.fetch;
  const calls: unknown[] = [];
  backend.fetch = async (endpoint, opts) => {
    calls.push({ endpoint, opts });
    return okResult({
      query: "存储涨价", channel: "news", count: 2, items: [
        { title: "存储芯片涨价", date: "2026-10-15", org: "财联社", score: "0.87", url: "https://example.com/a", summary: "DRAM 报价上行" },
        { title: "另一条", date: "", org: "", score: null, url: "", summary: "" },
      ],
    });
  };
  try {
    const d = await api.iwencaiSearch("存储涨价", "news", 20);
    assert.deepEqual(calls, [{ endpoint: "iwencai_search", opts: { args: { query: "存储涨价", channel: "news", size: 20 }, refresh: false } }]);
    assert.equal(d.channel, "news");
    assert.equal(d.count, 2);
    assert.equal(d.items[0]!.title, "存储芯片涨价");
    assert.equal(d.items[0]!.org, "财联社");
    assert.equal(d.items[0]!.score, "0.87");
    assert.equal(d.items[0]!.url, "https://example.com/a");
    assert.equal(d.items[1]!.score, null);
    assert.equal(d.items[1]!.date, "");
  } finally { backend.fetch = original; }
});

test("列并集:先出现的列在前;行缺列不影响(表格里显示「—」是页面的事)", () => {
  assert.deepEqual(iwencaiColumns([{ b: 1 }, { a: 2, b: 3 }, { a: 4, c: 5 }]), ["b", "a", "c"]);
  assert.deepEqual(iwencaiColumns([]), []);
});
