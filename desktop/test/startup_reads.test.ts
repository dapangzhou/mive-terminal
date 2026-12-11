import assert from "node:assert/strict";
import test from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { afterFirstPaint } from "../src/core/data/afterFirstPaint.ts";

const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });

test("选择台账：首屏只取自选，写成功后所有选择查询缓存失效", async () => {
  const original = globalThis.fetch;
  let version = 0;
  const calls: string[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(url));
    if (init?.method === "POST") { version++; return json({ id: "w" }); }
    return json({ records: { watch: [{ id: String(version) }] }, kinds: {}, labels: { fields: {}, enums: {} }, issues: {} });
  }) as typeof fetch;
  try {
    await backend.ledgerSave("watch", { symbol: "002466" });
    const opts = { kinds: ["watch"], metadata: false };
    const first = await backend.ledger(opts);
    await backend.ledger(opts);
    assert.equal(calls.filter(x => x.includes("?")).length, 1);
    assert.equal(calls.at(-1), "/api/ledger?kinds=watch&meta=0");
    await backend.ledgerSave("watch", { symbol: "002466" });
    const fresh = await backend.ledger(opts);
    assert.notEqual(first.records.watch?.[0]?.id, fresh.records.watch?.[0]?.id);
    assert.equal(calls.filter(x => x.includes("?")).length, 2);
    await backend.ledger({ ...opts, fresh: true });
    assert.equal(calls.filter(x => x.includes("?")).length, 3, "差集写入前必须强制最新读取");
  } finally { globalThis.fetch = original; }
});

test("持仓读取：同时请求只发一次，各调用者取得独立副本，完成后不缓存金额", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  globalThis.fetch = (async () => { calls++; await gate; return json({ holdings: [{ code: "002466" }], trades: [] }); }) as typeof fetch;
  try {
    const a = backend.holdings("average"), b = backend.holdings("average");
    release();
    const [one, two] = await Promise.all([a,b]);
    assert.equal(calls, 1);
    assert.notEqual(one, two);
    assert.notEqual(one.holdings, two.holdings);
    await backend.holdings("average");
    assert.equal(calls, 2);
  } finally { globalThis.fetch = original; }
});

test("非关键首屏任务：卸载取消不发请求，正常任务只执行一次", async () => {
  let calls = 0;
  const cancel = afterFirstPaint(() => { calls++; }, 1);
  cancel();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(calls, 0);
  afterFirstPaint(() => { calls++; }, 1);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(calls, 1);
});
