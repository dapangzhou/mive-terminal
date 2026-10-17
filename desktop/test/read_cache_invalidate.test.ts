/**
 * 只读缓存(60 秒)的**写入失效**:写完立刻重读必须看到刚写的东西。
 *
 * 🔴 原来没有任何失效 —— 应用启动时 hydrateWatch() 把 /ledger 写进缓存,此后 60 秒内
 *    "新增自选 → 立刻重读"拿到的是旧快照:缓存里没有刚加的代码,紧接着在自选页保存整表
 *    就会按差集把它删掉;删「清仓记录」后重读仍显示那条,看起来像删除失败。
 *    (2026-10-16 全站全检发现;当时的单测用假 ledger 绕过了 `call()`,所以一直没被逮到。)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { backend } from "../src/verticals/finance/lib/backend.ts";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 极简假服务:GET /ledger 回当前版本,POST /ledger/... 让版本 +1;可以挂住某一次 GET */
function fakeLedger() {
  let version = 1;
  const calls: string[] = [];
  let gate: ((resume: () => void) => void) | null = null;
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.replace(/^https?:\/\/[^/]+/, "")}`);
    if (method === "GET" && /\/ledger$/.test(url)) {
      const body = { kinds: {}, labels: { fields: {}, enums: {} }, records: { watch: [{ id: `w${version}` }] }, issues: {} };
      if (gate) { const g = gate; gate = null; return new Promise<Response>((res) => g(() => res(json(body)))); }
      return json(body);
    }
    if (method === "POST") { version += 1; return json({ id: `w${version}` }); }
    return json({});
  }) as typeof fetch;
  return {
    fetchStub, calls,
    gets: () => calls.filter((c) => c.startsWith("GET /api/ledger")).length,
    posts: () => calls.filter((c) => c.startsWith("POST /api/ledger")).length,
    versionNow: () => `w${version}`,
    get versionBeforeWrite() { return this._before; },
    _before: "",
    /** 挂住**下一次** GET /ledger;返回"放行"函数 */
    holdNextGet: () => new Promise<() => void>((resolveGate) => { gate = (resume) => resolveGate(resume); }),
  };
}

test("写完立刻重读:必须真取(不吃 60 秒缓存);没有写的时候仍然走缓存", async () => {
  const prev = globalThis.fetch;
  const s = fakeLedger();
  globalThis.fetch = s.fetchStub;
  try {
    type Led = { records: { watch: { id: string }[] } };
    const idOf = (r: unknown) => (r as Led).records.watch[0]!.id;
    await backend.ledgerSave("watch", { symbol: "600519" });     // 先写一次:清缓存(测试间共享模块状态)
    const v1 = idOf(await backend.ledger());
    assert.equal(s.gets(), 1);
    // 没有写操作:第二次读走缓存(60 秒窗口内不重复请求)
    await backend.ledger();
    assert.equal(s.gets(), 1, "没有写的时候应当命中缓存");

    // 写一笔:立刻重读必须看到**新版本**(而不是缓存里的 v1)
    await backend.ledgerSave("watch", { symbol: "600519" });
    const v2 = idOf(await backend.ledger());
    assert.notEqual(v2, v1, "写完立刻重读必须是新快照");
    assert.equal(s.gets(), 2, "写完之后要真取一次(缓存已失效)");
    // 删除同样要失效
    await backend.ledgerDelete("watch", v2);
    const v3 = idOf(await backend.ledger());
    assert.notEqual(v3, v2, "删除后立刻重读也必须是新快照");
    assert.equal(s.gets(), 3, "删除后也要真取");
  } finally { globalThis.fetch = prev; }
});

test("在途的旧读回来时不许把旧快照写回缓存(代次守卫)", async () => {
  const prev = globalThis.fetch;
  const s = fakeLedger();
  globalThis.fetch = s.fetchStub;
  try {
    await backend.ledgerSave("watch", { symbol: "600519" });     // 清缓存
    s._before = s.versionNow();                                  // 记下"写之前"的版本
    const resume = s.holdNextGet();                              // 挂住下一次 GET
    const pending = backend.ledger();                            // 这一次拿到的是"写之前"的快照
    await tick(); await tick();
    await backend.ledgerSave("watch", { symbol: "600519" });      // 写 → 缓存失效、代次 +1
    const getsWhileHeld = s.gets();
    (await resume)();                                            // 旧读这时才回来
    type Led = { records: { watch: { id: string }[] } };
    const idOf = (r: unknown) => (r as Led).records.watch[0]!.id;
    const stale = idOf(await pending);
    assert.equal(stale, s.versionBeforeWrite, "这一次的调用方拿到的是它发起时的快照(不假装是新数据)");
    const fresh = idOf(await backend.ledger());
    assert.notEqual(fresh, stale, "旧读不能把旧快照写回缓存");
    assert.equal(fresh, s.versionNow(), "而且必须是写之后的版本");
    assert.equal(s.gets(), getsWhileHeld + 1, "于是下一次读要真取");
  } finally { globalThis.fetch = prev; }
});

test("每个写方法都要显式失效对应的只读缓存(源码棘轮)", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/verticals/finance/lib/backend.ts"), "utf8");
  const pairs = [["ledgerSave", "/ledger"], ["ledgerDelete", "/ledger"], ["holdingsAct", "/ledger"],
    ["holdingsImport", "/ledger"], ["notifyAction", "/notify"], ["updateAct", "/update"], ["setSecContact", "/product"]] as const;
  for (const [fn, target] of pairs) {
    const at = src.indexOf(`${fn}:`);
    assert.ok(at > 0, `找不到 ${fn}`);
    const block = src.slice(at, at + 700);
    assert.ok(block.includes(`invalidateReadCache("${target}")`), `${fn} 写成功要失效 ${target}`);
  }
  assert.match(src, /epochAtStart === readEpoch/, "在途请求的代次守卫要在");
});
