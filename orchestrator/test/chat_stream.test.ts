import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import "../src/finance/register.ts"; // 测试文件也是入口:插件要先注册
import { createApiServer } from "../src/api.ts";
import { chatSend, createGatedLineEmitter, resetChatSessions, type ChatStreamEvent } from "../src/chat.ts";
import { chatCompletionStream, DirectTransportError, type ChatReply, type ChatRequest, type ChatStreamDelta } from "../src/engines/direct_transport.ts";
import { gateNumbers, numberGateDisabled, numberGateRuleText } from "../src/number_gate.ts";
import { chatSend as serviceChatSend, ServiceError, type ServiceContext } from "../src/service.ts";
import type { LlmOverride } from "../src/runtime_provider.ts";

/**
 * 流式对话(2026-11-14)的三层验证:
 * 1. 传输层 chatCompletionStream:SSE 分帧、tool_calls 跨 delta 拼接、[DONE] 可选、整包 JSON 回退、故障口径;
 * 2. chatSend:红线关闭才透传增量(红线开启的部署不能把未过 gate 的原文逐字放出去);
 * 3. API 层 /chat/stream:SSE 事件形状(done/error)、鉴权与 /chat 同一套。
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// 与 service_api_mcp.test.ts 同一口径:测试用假端点/假 fetch,显式放行本机地址
process.env.VRA_ALLOW_PRIVATE_LLM = "1";
const FAKE_KEY = "sk-test-stream-1234567890abcdef";
const API: LlmOverride = { provider: "custom", baseURL: "https://api.example.invalid/v1", apiKey: FAKE_KEY, model: "test-model" };

async function fakeEndpoint(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<{ baseURL: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  return {
    baseURL: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const baseReq = { apiKey: FAKE_KEY, model: "m", messages: [{ role: "user" as const, content: "hi" }], timeoutMs: 5_000 };

/** 按 SSE 写法逐帧输出;frames 之间留 5ms,验证调用方真的是"逐段"拿到而不是整包 */
function sseHandler(frames: string[], opts: { done?: boolean; contentType?: string } = {}) {
  return (_req: http.IncomingMessage, res: http.ServerResponse) => {
    res.writeHead(200, { "content-type": opts.contentType ?? "text/event-stream; charset=utf-8", "cache-control": "no-store" });
    res.flushHeaders();
    let i = 0;
    const tick = () => {
      if (i < frames.length) { res.write(frames[i]!); i += 1; setTimeout(tick, 5); return; }
      if (opts.done !== false) res.write("data: [DONE]\n\n");
      res.end();
    };
    tick();
  };
}

const deltaFrame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

test("传输层:SSE 正文/思考增量逐段回调,最终拼出完整回复", async () => {
  const events: ChatStreamDelta[] = [];
  const ep = await fakeEndpoint(sseHandler([
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先想一下" } }] })}\n\n`,
    deltaFrame("你好"),
    // 一帧里两条 data(粘包)也要认
    deltaFrame("，") + deltaFrame("世界"),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 7 } })}\n\n`,
  ]));
  try {
    const reply = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL }, (ev) => events.push(ev));
    assert.equal(reply.message.content, "你好，世界");
    assert.equal(reply.message.reasoning_content, "先想一下");
    assert.equal(reply.finishReason, "stop");
    assert.deepEqual(reply.usage, { total_tokens: 7 });
    assert.deepEqual(events, [
      { type: "reasoning", text: "先想一下" },
      { type: "delta", text: "你好" },
      { type: "delta", text: "，" },
      { type: "delta", text: "世界" },
    ]);
  } finally { await ep.close(); }
});

test("传输层:tool_calls 跨 delta 拼接(名字与参数分段到)", async () => {
  const ep = await fakeEndpoint(sseHandler([
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", type: "function", function: { name: "look", arguments: "" } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"乙"}' } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
  ]));
  try {
    const reply = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL });
    assert.equal(reply.finishReason, "tool_calls");
    assert.deepEqual(reply.message.tool_calls, [
      { id: "call_9", type: "function", function: { name: "look", arguments: '{"q":"乙"}' } },
    ]);
  } finally { await ep.close(); }
});

test("传输层:没有 [DONE] 直接关流也算成功;空流报 empty_choice", async () => {
  const ep = await fakeEndpoint(sseHandler([deltaFrame("收尾没有 DONE")], { done: false }));
  try {
    const reply = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL });
    assert.equal(reply.message.content, "收尾没有 DONE");
  } finally { await ep.close(); }
  const empty = await fakeEndpoint(sseHandler([]));
  try {
    await assert.rejects(chatCompletionStream({ ...baseReq, baseURL: empty.baseURL }),
      (e: unknown) => e instanceof DirectTransportError && e.code === "empty_choice");
  } finally { await empty.close(); }
});

test("传输层:端点无视 stream 回整包 JSON 时按非流式解析,增量一次性给出", async () => {
  const events: ChatStreamDelta[] = [];
  const ep = await fakeEndpoint((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "整包回复" }, finish_reason: "stop" }] }));
  });
  try {
    const reply = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL }, (ev) => events.push(ev));
    assert.equal(reply.message.content, "整包回复");
    assert.deepEqual(events, [{ type: "delta", text: "整包回复" }]);
  } finally { await ep.close(); }
});

test("传输层:流内 error 体与 HTTP 错误的口径与非流式一致,且不带出密钥", async () => {
  const ep = await fakeEndpoint(sseHandler([
    `data: ${JSON.stringify({ error: { message: `bad key ${FAKE_KEY}` } })}\n\n`,
  ]));
  try {
    await assert.rejects(chatCompletionStream({ ...baseReq, baseURL: ep.baseURL }),
      (e: unknown) => e instanceof DirectTransportError && e.code === "upstream_error" && !e.message.includes(FAKE_KEY));
  } finally { await ep.close(); }
  const http429 = await fakeEndpoint((_req, res) => { res.writeHead(429, { "content-type": "application/json" }); res.end("{}"); });
  try {
    await assert.rejects(chatCompletionStream({ ...baseReq, baseURL: http429.baseURL }),
      (e: unknown) => e instanceof DirectTransportError && e.code === "http_error" && e.status === 429 && e.retryable);
  } finally { await http429.close(); }
});

/** 假的流式 API:按脚本回放,记录调用 */
function fakeStreamApi(replies: string[], seen: ChatRequest[] = []) {
  return async (req: ChatRequest, onEvent?: (ev: ChatStreamDelta) => void): Promise<ChatReply> => {
    seen.push(req);
    const text = replies[Math.min(seen.length - 1, replies.length - 1)]!;
    for (const ch of text) onEvent?.({ type: "delta", text: ch });
    return { message: { role: "assistant", content: text }, finishReason: "stop", usage: null, durationMs: 1 };
  };
}

test("chatSend:红线关闭时增量逐字透传;红线开启时经门控按段下发且拦截违规原词", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chat-stream-"));
  t.after(() => { resetChatSessions(); fs.rmSync(root, { recursive: true, force: true }); });
  const prev = process.env.VRA_AI_REDLINE;
  try {
    process.env.VRA_AI_REDLINE = "off";
    const events: ChatStreamEvent[] = [];
    const out = await chatSend(
      { repoRoot: REPO, dataRoot: root, persistent: false, apiStreamComplete: fakeStreamApi(["流式回答"]), onStream: (ev) => events.push(ev) },
      { session: "stream-on", message: "你好", llm: API },
    );
    assert.equal(out.reply, "流式回答");
    assert.equal(events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join(""), "流式回答");

    delete process.env.VRA_AI_REDLINE;   // 默认红线开启
    const gated: ChatStreamEvent[] = [];
    const out2 = await chatSend(
      { repoRoot: REPO, dataRoot: root, persistent: false,
        apiStreamComplete: fakeStreamApi(["建议满仓买入。\n安全说明"]), onStream: (ev) => gated.push(ev) },
      { session: "stream-off", message: "你好", llm: API },
    );
    const streamed = gated.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
    assert.ok(!streamed.includes("建议满仓买入"), "红线开启的部署不能把未过 gate 的原文逐字放出去");
    assert.ok(streamed.includes("安全说明"), "未触发红线的尾段应经 flush() 安全下发");
    assert.ok(out2.reply.includes("安全说明") && !out2.reply.includes("建议满仓买入"));
  } finally {
    if (prev === undefined) delete process.env.VRA_AI_REDLINE; else process.env.VRA_AI_REDLINE = prev;
  }
});

test("数字闸门开关:VRA_AI_NUMBER_GATE=off 时不略数字、提示词不再自我审查", () => {
  const prev = process.env.VRA_AI_NUMBER_GATE;
  try {
    delete process.env.VRA_AI_NUMBER_GATE;
    assert.equal(numberGateDisabled(), false);
    assert.ok(numberGateRuleText().length > 0);
    const gated = gateNumbers("某个没有出处的数字 987654.321", ["完全无关的资料"]);
    assert.ok(gated.masked > 0, "默认仍然核对");
    process.env.VRA_AI_NUMBER_GATE = "off";
    assert.equal(numberGateDisabled(), true);
    assert.equal(numberGateRuleText(), "");
    const open = gateNumbers("某个没有出处的数字 987654.321", ["完全无关的资料"]);
    assert.equal(open.masked, 0);
    assert.equal(open.reply, "某个没有出处的数字 987654.321");
  } finally {
    if (prev === undefined) delete process.env.VRA_AI_NUMBER_GATE; else process.env.VRA_AI_NUMBER_GATE = prev;
  }
});

test("API 层 /chat/stream:SSE 事件形状、鉴权与错误收尾", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-sse-api-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "python3", node: process.execPath };
  const TOKEN = "test-token-0123456789abcdef";
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const prevRedline = process.env.VRA_AI_REDLINE;
  const oldFetch = globalThis.fetch;
  // 上游假端点:回 SSE 两帧正文
  globalThis.fetch = (async (_input: string | URL | Request, _init?: RequestInit) => new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: "第一段" } }] })}\n\n`
    + `data: ${JSON.stringify({ choices: [{ delta: { content: "第二段" }, finish_reason: "stop" }] })}\n\n`
    + "data: [DONE]\n\n",
    { status: 200, headers: { "content-type": "text/event-stream" } },
  )) as typeof fetch;
  const post = (body: unknown, token = TOKEN) => oldFetch(`${base}/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  const llm = { provider: "custom", baseURL: "https://api.example.invalid/v1", apiKey: FAKE_KEY, model: "test-model" };
  try {
    process.env.VRA_AI_REDLINE = "off";
    assert.equal((await post({ message: "你好", llm, executionMode: "direct" }, "wrong")).status, 401);
    const res = await post({ session: "sse-test", message: "你好", llm, executionMode: "direct" });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.equal(res.headers.get("x-accel-buffering"), "no");
    const text = await res.text();
    assert.ok(text.startsWith(": open\n\n"), "SSE 响应应先输出注释首帧避免代理缓冲");
    const events = [...text.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map((m) => ({ name: m[1]!, data: JSON.parse(m[2]!) as Record<string, unknown> }));
    const deltas = events.filter((e) => e.name === "delta").map((e) => e.data.text).join("");
    assert.equal(deltas, "第一段第二段");
    const done = events.find((e) => e.name === "done");
    assert.ok(done, "必须以 done 事件收尾");
    assert.equal(done!.data.reply, "第一段第二段");
    assert.equal(done!.data.session, "sse-test");
    // 业务错误(空消息)走 error 事件,不是半截流
    const bad = await post({ session: "sse-bad", message: "   ", llm, executionMode: "direct" });
    const badText = await bad.text();
    assert.match(badText, /event: error\n/);
    assert.match(badText, /bad_message/);
    assert.doesNotMatch(badText, /event: done/);
  } finally {
    globalThis.fetch = oldFetch;
    if (prevRedline === undefined) delete process.env.VRA_AI_REDLINE; else process.env.VRA_AI_REDLINE = prevRedline;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("思考开关:disableThinking 时请求带 thinking.disabled;严格端点 400 时去字段重试一次", async () => {
  const bodies: Record<string, unknown>[] = [];
  let n = 0;
  const ep = await fakeEndpoint((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      n += 1;
      // 第一次(带 thinking 字段)扮演严格端点回 400;第二次(去字段)正常回 SSE
      if (n === 1) { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "unknown field thinking" })); return; }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(deltaFrame("关思考后的回答") + "data: [DONE]\n\n");
    });
  });
  try {
    const reply = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL, disableThinking: true });
    assert.equal(reply.message.content, "关思考后的回答");
    assert.equal(bodies.length, 2, "400 后只重试一次");
    assert.deepEqual(bodies[0]!.thinking, { type: "disabled" });
    assert.equal(bodies[1]!.thinking, undefined, "重试不再带思考字段");
    // 不带开关时请求里也没有思考字段(默认行为不变)
    const plain = await chatCompletionStream({ ...baseReq, baseURL: ep.baseURL });
    assert.equal(plain.message.content, "关思考后的回答");
    assert.equal(bodies[2]!.thinking, undefined);
  } finally { await ep.close(); }
});

test("思考开关:VRA_AI_THINKING=off 时无工具问答带 disableThinking;带工具的 Agent 保持思考", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-thinking-"));
  t.after(() => { resetChatSessions(); fs.rmSync(root, { recursive: true, force: true }); });
  const prev = process.env.VRA_AI_THINKING;
  const seen: ChatRequest[] = [];
  const capture = async (req: ChatRequest): Promise<ChatReply> => {
    seen.push(req);
    return { message: { role: "assistant", content: "答" }, finishReason: "stop", usage: null, durationMs: 1 };
  };
  const echoTool = { name: "echo", description: "echo", schema: z.object({ text: z.string() }), run: ({ text }: { text: string }) => ({ text }) };
  try {
    delete process.env.VRA_AI_THINKING;
    await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, apiComplete: capture }, { session: "think-default", message: "你好", llm: API });
    assert.equal(seen[0]!.disableThinking, undefined, "默认保持思考(与上游一致)");
    process.env.VRA_AI_THINKING = "off";
    await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, apiComplete: capture }, { session: "think-off", message: "你好", llm: API });
    assert.equal(seen[1]!.disableThinking, true, "开关关闭后无工具问答带思考关闭字段");
    // 带工具的 Agent 一轮:部署默认关思考时仍保持思考(来源甄别需要推理;实测关思考会采信垃圾帖)
    await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, tools: [echoTool], apiComplete: capture }, { session: "think-agent", message: "你好", llm: API });
    assert.equal(seen[2]!.disableThinking, undefined, "部署默认关思考时 Agent 工具轮不关思考");
    // 请求级显式选择优先:用户显式关 → Agent 也尊重;用户显式开 → 覆盖部署默认
    await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, tools: [echoTool], thinking: false, apiComplete: capture }, { session: "think-user-off", message: "你好", llm: API });
    assert.equal(seen[3]!.disableThinking, true, "用户显式关思考时 Agent 也尊重(知情选择)");
    await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, thinking: true, apiComplete: capture }, { session: "think-user-on", message: "你好", llm: API });
    assert.equal(seen[4]!.disableThinking, undefined, "用户显式开思考覆盖部署默认");
  } finally {
    if (prev === undefined) delete process.env.VRA_AI_THINKING; else process.env.VRA_AI_THINKING = prev;
  }
});

test("思考开关:请求体 thinking 只认 on/off,非法值报 bad_thinking 且不发请求", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-thinking-bad-"));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const ctx = { repoRoot: REPO, dataRoot: root, python: "python3", node: process.execPath };
  let fetched = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async () => { fetched++; return new Response("{}"); }) as typeof fetch;
  try {
    await assert.rejects(
      serviceChatSend(ctx, { session: "bad-think", message: "你好", llm: API, thinking: "maybe" }),
      (e: unknown) => e instanceof ServiceError && e.code === "bad_thinking",
    );
    assert.equal(fetched, 0, "非法开关值在发请求前就被拦下");
  } finally { globalThis.fetch = oldFetch; }
});

// === AI_OPT_TESTS_STREAM ===
test("createGatedLineEmitter:红线开启下按段安全流式下发，触发行实时替换绝不泄漏原词", () => {
  const prev = process.env.VRA_AI_REDLINE;
  try {
    delete process.env.VRA_AI_REDLINE;
    const emitted: ChatStreamEvent[] = [];
    const gate = createGatedLineEmitter((ev) => emitted.push(ev), {});
    gate.push({ type: "thinking", text: "先查数据" });
    gate.push({ type: "tool", name: "fetch_endpoint", state: "start", target: "600519" });
    gate.push({ type: "delta", text: "# 第一部分\n第一行安全正文。\n" });
    // 未遇到换行或段落未闭合的续行应缓冲，含换行标题已立即放出
    const textBefore = emitted.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
    assert.ok(textBefore.includes("# 第一部分"), "标题闭合即实时放出");
    assert.ok(!textBefore.includes("第一行安全正文"), "普通续行需等段落闭合后再整段校验");

    // 段落闭合并带出一行命中红线的内容
    gate.push({ type: "delta", text: "\n建议满仓买入，目标价 200 元。\n\n" });
    // 验证未带换行闭合的尾段通过 flush() 放出，同时命中红线词照样被过滤
    gate.push({ type: "delta", text: "尾段安全内容\n建议逢低加仓" });
    gate.flush();
    const fullEmitted = emitted.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
    assert.ok(fullEmitted.includes("第一行安全正文。"));
    assert.ok(fullEmitted.includes("尾段安全内容"));
    assert.ok(fullEmitted.includes("〔该行触发产出红线,已移除〕"));
    assert.ok(!fullEmitted.includes("建议满仓买入"), "红线命中行绝不能经流式放出原词");
    assert.ok(!fullEmitted.includes("建议逢低加仓"), "flush() 末段同样必须拦截红线词");
    assert.equal(emitted[0]!.type, "thinking");
    assert.equal((emitted[1] as Extract<ChatStreamEvent, { type: "tool" }>).target, "600519");
  } finally {
    if (prev === undefined) delete process.env.VRA_AI_REDLINE; else process.env.VRA_AI_REDLINE = prev;
  }
});
