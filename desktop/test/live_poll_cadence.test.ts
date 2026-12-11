import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

test("跨境行情轮询：交易时段每 10 秒、指数每 30 秒，并把节奏写在界面上", async () => {
  await withRenderer(async (r) => {
    const { LIVE_INTERVAL_MS } = await r.load("/src/verticals/finance/hooks/useLiveQuotes.ts");
    const { STRIP_MS, MarketStrip, LiveNote } = await r.load("/src/verticals/finance/components/HomeDashboard.tsx");
    assert.equal(LIVE_INTERVAL_MS, 10_000, "自选/持仓快照 10 秒一拍：跨境链路上别每 3 秒打一次");
    assert.equal(STRIP_MS, 30_000, "指数条 30 秒一拍");

    const note = textOf(r.html(LiveNote, { polling: true, updatedAt: null, error: null }));
    assert.match(note, /交易时段 · 每 10 秒刷新/);

    const strip = textOf(r.html(MarketStrip, {
      strip: { data: null, err: false, loading: false, live: true, at: null, refresh: () => {} },
    }));
    assert.match(strip, /交易时段 · 每 30 秒刷新/);
  });
});
