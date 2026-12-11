import assert from "node:assert/strict";
import test from "node:test";
import { hydrateWatch, subscribeWatch, watchSnapshot } from "../src/verticals/finance/lib/watchlist.ts";

const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });

test("自选水合完成后发布快照，订阅者能更新界面", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => json({
    records: { watch: [{ id: "w1", symbol: "002466" }] },
    kinds: {}, labels: { fields: {}, enums: {} }, issues: {},
  })) as typeof fetch;
  let notified = 0;
  const off = subscribeWatch(() => { notified++; });
  try {
    await hydrateWatch(true);
    const snap = watchSnapshot();
    assert.equal(snap.hydrated, true);
    assert.deepEqual(snap.codes, ["002466"]);
    assert.equal(snap.error, null);
    assert.ok(notified > 0);
  } finally {
    off();
    globalThis.fetch = original;
  }
});

test("自选水合失败时发布错误，但不会把页面永久卡在等待态", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("backend down"); }) as typeof fetch;
  try {
    await assert.rejects(hydrateWatch(true), /backend down/);
    const snap = watchSnapshot();
    assert.equal(snap.hydrated, true);
    assert.match(snap.error ?? "", /backend down/);
  } finally {
    globalThis.fetch = original;
  }
});
