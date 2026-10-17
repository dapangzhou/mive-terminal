import assert from "node:assert/strict";
import test from "node:test";

import { ApiError, backend, fetchRetryPolicy, SERVICE_UNAVAILABLE_MESSAGE, talkRetryPolicy } from "../src/verticals/finance/lib/backend.ts";

/** 一个预设响应:数字=该状态码(JSON 错误体);字符串=200 的 JSON;**`{status,body}`=要状态码也要指定正文**(如 500 的内部错误、HTML 502) */
type StubStep = string | number | Error | { status: number; body: string; type?: string };

/** 把 fetch 换成一串预设响应(按顺序),并记录每次调用的 path/method;sleep 换成不等待。 */
function withStubFetch<T>(script: StubStep[], fn: (calls: { path: string; method: string }[]) => Promise<T>): Promise<T> {
  const prevFetch = globalThis.fetch;
  const prevSleep = fetchRetryPolicy.sleep;
  const calls: { path: string; method: string }[] = [];
  let i = 0;
  fetchRetryPolicy.sleep = () => Promise.resolve();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ path: String(input), method: (init?.method ?? "GET").toUpperCase() });
    const step = script[Math.min(i++, script.length - 1)];
    if (step instanceof Error) throw step;
    if (typeof step === "number") {
      return new Response(JSON.stringify({ error: "proxy", message: "upstream down" }), {
        status: step, headers: { "content-type": "application/json" },
      });
    }
    if (typeof step === "string") return new Response(step, { status: 200, headers: { "content-type": "application/json" } });
    return new Response(step.body, { status: step.status, headers: { "content-type": step.type ?? "application/json" } });
  }) as typeof fetch;
  return fn(calls).finally(() => {
    globalThis.fetch = prevFetch;
    fetchRetryPolicy.sleep = prevSleep;
  });
}

/** 对话会先读 AI 来源:置成"本机没配"(公开部署的常态 → 交给服务端默认来源),别让 Node 里没有 localStorage 干扰 */
function withAnonymousStorage(): () => void {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  return () => {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev);
    else Reflect.deleteProperty(globalThis, "localStorage");
  };
}

test("部署窗口:只读 POST 撞上 502 会重试到成功,不是一把就报错", async () => {
  await withStubFetch([502, 502, '{"envelope":{"status":"ok"}}'], async (calls) => {
    const r = await backend.fetch("em_market_breadth");
    assert.equal((r as { envelope: { status: string } }).envelope.status, "ok");
    assert.equal(calls.length, 3, "应重试到第三次");
    assert.deepEqual(calls.map((c) => c.method), ["POST", "POST", "POST"]);
    assert.deepEqual(calls.map((c) => c.path), ["/api/fetch", "/api/fetch", "/api/fetch"]);
  });
});

test("部署窗口:GET 网络层失败同样重试", async () => {
  await withStubFetch([new TypeError("Failed to fetch"), '{"ok":true,"version":"1"}'], async (calls) => {
    const r = await backend.health();
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
  });
});

test("会烧额度/有副作用的 POST 绝不重试(502 一次就报错)", async () => {
  await withStubFetch([502], async (calls) => {
    await assert.rejects(
      backend.setSecContact("Zhang San zhangsan@example.com"),
      (e: unknown) => e instanceof ApiError && e.status === 502,
    );
    assert.equal(calls.length, 1, "只发一次:重发会重复扣额度");
  });
});

test("真实答复不重试:400 直接抛出,请求只发一次", async () => {
  await withStubFetch([400], async (calls) => {
    await assert.rejects(backend.health(), (e: unknown) => e instanceof ApiError && e.status === 400);
    assert.equal(calls.length, 1);
  });
});

test("重试用尽后如实抛出(不静默成空数据)", async () => {
  await withStubFetch([503], async (calls) => {
    await assert.rejects(backend.fetch("em_market_breadth"), (e: unknown) => e instanceof ApiError && e.status === 503);
    assert.equal(calls.length, fetchRetryPolicy.attempts);
  });
});

test("重试不是无限等:attempts 用满就停", async () => {
  await withStubFetch([502, 502, 502, 502, 502, 502, 502], async (calls) => {
    await assert.rejects(backend.health(), (e: unknown) => e instanceof ApiError);
    assert.equal(calls.length, fetchRetryPolicy.attempts);
  });
});

test("🔴 对话撞上重启窗口(502/503)会重发 —— 请求根本没到 API,重发不烧额度", async () => {
  // 2026-10-15 深夜实测:这台机器 4 小时被部署重启 18 次,用户点一次对话就失败一次,
  // 而窗口只有一两秒(只读路径早就会重试,对话路径当时是"绝不重试")。
  const restore = withAnonymousStorage();
  try {
    await withStubFetch([502, '{"session":"s","reply":"答","redacted":0,"duration_ms":1}'], async (calls) => {
      const r = await backend.chat("这一页怎么看");
      assert.equal(r.reply, "答");
      assert.deepEqual(calls.map((c) => c.path), ["/api/chat", "/api/chat"]);
    });
    await withStubFetch([503, 503, '{"session":"s","reply":"答","redacted":0,"duration_ms":1}'], async (calls) => {
      const r = await backend.chat("这一页怎么看");
      assert.equal(r.reply, "答");
      assert.equal(calls.length, 3);
      assert.ok(calls.length <= talkRetryPolicy.attempts);
    });
  } finally { restore(); }
});

test("🔴 对话重发的边界:504 / 内部 500 / 网络中断一律只发一次（那几种可能已经跑过一轮）", async () => {
  // 504 可能是 API 正在跑长回合、由 nginx 超时后回的;500 {error:"internal"} 是 API 自己崩在请求中间;
  // fetch 直接抛是长回合被中间设备掐断 —— 三者都可能"那头已经跑过",重发就是同一轮跑两遍。
  const restore = withAnonymousStorage();
  try {
    await withStubFetch([504], async (calls) => {
      await assert.rejects(backend.chat("这一页怎么看"), (e: unknown) => e instanceof ApiError && e.status === 504);
      assert.equal(calls.length, 1);
    });
    await withStubFetch([{ status: 500, body: '{"error":"internal"}' }], async (calls) => {
      await assert.rejects(backend.chat("这一页怎么看"), (e: unknown) => e instanceof ApiError && e.status === 500);
      assert.equal(calls.length, 1, "API 自己崩在请求中间:不能重发(那头可能已经跑过)");
    });
    await withStubFetch([new TypeError("Load failed")], async (calls) => {
      await assert.rejects(backend.chat("这一页怎么看"), (e: unknown) => e instanceof ApiError && e.code === "network_interrupted");
      assert.equal(calls.length, 1);
    });
  } finally { restore(); }
});

test("对话重发用尽后如实报错（不是静默成空回答）", async () => {
  const restore = withAnonymousStorage();
  try {
    await withStubFetch([502, 502, 502, 502, 502], async (calls) => {
      await assert.rejects(
        backend.chat("这一页怎么看"),
        (e: unknown) => e instanceof ApiError && e.status === 502 && e.message === SERVICE_UNAVAILABLE_MESSAGE,
      );
      assert.equal(calls.length, talkRetryPolicy.attempts, "预算用满就停，别无限重发");
    });
  } finally { restore(); }
});
