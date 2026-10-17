// 页面查询缓存:判据必须落在"数据多旧"上,而不是"请求隔了多久"。
// 起因(实测):一屏十几个块,冷路径 15-60 秒;切走再切回时应该立刻看到同一屏,
// 但不能因为"刚缓过"就把昨天 23:59 那一屏在 00:01 当成新的 —— 跨交易日会看到错的一屏。
import assert from "node:assert/strict";
import test from "node:test";

import { pageCacheable, pageCacheFresh } from "../src/verticals/finance/lib/backend.ts";

const now = Date.parse("2026-10-15T14:00:00+08:00");
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

test("数据自报在复用窗口内 → 复用", () => {
  assert.equal(pageCacheFresh({ at: now, body: { oldest_fetched_at: iso(60_000) } }, now), true);
  assert.equal(pageCacheFresh({ at: now, body: { oldest_fetched_at: iso(299_000) } }, now), true);
});

test("数据比复用窗口旧 → 重新取(哪怕刚缓存过)", () => {
  // 关键场景:请求只隔了 1 分钟,但那份数据是 6 分钟前的 → 必须重新取
  assert.equal(pageCacheFresh({ at: now - 60_000, body: { oldest_fetched_at: iso(360_000) } }, now), false);
});

test("时间戳形状不对 → 不敢复用(宁可直接取一次)", () => {
  for (const bad of [undefined, null, "", "not-a-date", 123, {}]) {
    assert.equal(pageCacheFresh({ at: now, body: { oldest_fetched_at: bad } }, now), false, String(bad));
  }
  assert.equal(pageCacheFresh({ at: now, body: null }, now), false);
  assert.equal(pageCacheFresh({ at: now, body: {} }, now), false);
});

test("硬上限:无论数据自报多新,超过 10 分钟不再复用", () => {
  const fresh = { oldest_fetched_at: iso(0) };
  assert.equal(pageCacheFresh({ at: now - 599_000, body: fresh }, now), true);
  assert.equal(pageCacheFresh({ at: now - 601_000, body: fresh }, now), false);
});

test("没有缓存条目 → 不复用", () => {
  assert.equal(pageCacheFresh(undefined, now), false);
});

test("带缺失块的页面不进缓存(恢复后不该继续看到空块)", () => {
  const blocks = (...st: string[]) => ({ blocks: st.map((s) => ({ status: s })) });
  assert.equal(pageCacheable(blocks("ok", "partial")), true);
  assert.equal(pageCacheable(blocks("ok", "missing")), false);
  assert.equal(pageCacheable(blocks("ok", "failed")), false);
  assert.equal(pageCacheable({ blocks: [] }), false);
  assert.equal(pageCacheable({}), false);
  assert.equal(pageCacheable(null), false);
});
