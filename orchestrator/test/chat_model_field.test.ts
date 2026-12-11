import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts"; // 测试文件也是入口:插件要先注册
import { chatSend, resetChatSessions } from "../src/chat.ts";
import type { ChatReply, ChatRequest } from "../src/engines/direct_transport.ts";
import type { LlmOverride } from "../src/runtime_provider.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-chat-model-"));

const API: LlmOverride = { provider: "custom", baseURL: "https://api.example.invalid/v1", apiKey: "sk-test-api-key-0123456789", model: "test-model" };
const textReply = (content: string): ChatReply => ({ message: { role: "assistant", content }, finishReason: "stop", usage: null, durationMs: 1 });
const fakeApi = (content: string) => async (_req: ChatRequest): Promise<ChatReply> => textReply(content);

test("chat 响应回显本轮实际模型（API 来源）", async () => {
  resetChatSessions();
  const root = tmp();
  try {
    const out = await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, apiComplete: fakeApi("好") }, { message: "你好", llm: API });
    assert.equal((out as { model?: string }).model, "test-model");
  } finally { resetChatSessions(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("chat 响应回显本机 Agent 名（订阅来源）", async () => {
  resetChatSessions();
  const root = tmp();
  try {
    const out = await chatSend({ repoRoot: REPO, dataRoot: root, persistent: false, localAgentRunner: async () => "好" }, { message: "你好", llm: { provider: "cli-claude" } });
    assert.equal((out as { model?: string }).model, "claude");
  } finally { resetChatSessions(); fs.rmSync(root, { recursive: true, force: true }); }
});