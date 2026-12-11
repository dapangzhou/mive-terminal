import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AI_ANALYSIS_MODES,
  applyAnalysisMode,
  buildFollowupSuggestions,
  formatConversationMarkdown,
  readAiModePref,
  readServerModelPref,
  writeAiModePref,
  writeServerModelPref,
} from "../src/verticals/finance/lib/aiPresets.ts";
import { compactClientHistory, parseChat, saveChat } from "../src/core/ai/useAiChat.ts";
import { closeIncompleteMarkdown, smoothStepChars, splitStreamingMarkdown } from "../src/core/ai/streamMarkdown.ts";

function memStore() {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  return {
    store,
    restore: () => {
      if (prev) Object.defineProperty(globalThis, "localStorage", prev);
      else Reflect.deleteProperty(globalThis, "localStorage");
    },
  };
}

test("aiPresets: 分析模式拼接、偏好读写、追问建议与对话 Markdown 导出", () => {
  const s = memStore();
  try {
    assert.equal(readAiModePref(), "default");
    writeAiModePref("bear");
    assert.equal(readAiModePref(), "bear");
    assert.match(applyAnalysisMode("分析某公司", "bear"), /反方审视[\s\S]*分析某公司/);
    assert.equal(applyAnalysisMode("原问题", "default"), "原问题");

    assert.equal(readServerModelPref(), "");
    writeServerModelPref("glm-5.2");
    assert.equal(readServerModelPref(), "glm-5.2");
    writeServerModelPref("");
    assert.equal(readServerModelPref(), "");

    const followups = buildFollowupSuggestions([
      { role: "user", content: "铜价怎么看" },
      { role: "assistant", content: "铜目前处于去库周期，仓单较低，供需偏紧。" },
    ], "有色与关键资源");
    assert.ok(followups.length >= 2 && followups.length <= 3);
    assert.ok(followups.some((f) => /触发|失效/.test(f)));

    const md = formatConversationMarkdown("铜产业链复盘", [
      { role: "user", content: "沪铜基差如何？" },
      {
        role: "assistant",
        content: "现货升水扩大。",
        thinking: "先对比现货与期货主连报价",
        steps: [{ id: "1", name: "fetch_endpoint", label: "取数", state: "done", target: "CU", durationMs: 420 }],
      },
    ]);
    assert.match(md, /^# 铜产业链复盘/);
    assert.match(md, /展开思考过程/);
    assert.match(md, /取数\(CU\)/);
    assert.match(md, /现货升水扩大/);
  } finally {
    s.restore();
  }
});

test("useAiChat 存储净化: thinking 落盘限长、pendingMeta 不落盘、compactClientHistory 剔除截断回答", () => {
  const s = memStore();
  try {
    const longThink = "思".repeat(5000);
    assert.equal(
      saveChat("enh-k", [
        { role: "user", content: "Q1" },
        { role: "assistant", content: "A1", thinking: longThink, pendingMeta: { secret: 1 } },
        { role: "user", content: "Q2" },
        { role: "assistant", content: "半截未完", truncated: true },
      ]),
      true,
    );
    const loaded = parseChat(s.store.get("vr-ai-chat:enh-k") ?? null);
    assert.equal(loaded.length, 4);
    assert.equal(loaded[1]!.thinking?.length, 4000, "落盘应截断过长 thinking");
    assert.equal(loaded[1]!.pendingMeta, undefined, "临时确认元数据不应持久化");
    assert.equal(loaded[3]!.truncated, true);

    const compacted = compactClientHistory(loaded);
    assert.deepEqual(compacted, [{ role: "user", content: "Q1" }, { role: "assistant", content: "A1" }]);
  } finally {
    s.restore();
  }
});

test("AiMessages / AiComposer SSR 渲染: 思考手风琴、工具耗时、截断续写、追问胶囊、模式与模型选择器", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), server: { middlewareMode: true }, appType: "custom" });
  try {
    const md = await server.ssrLoadModule("/src/core/ai/MarkdownView.tsx") as { preloadMarkdown: () => Promise<void> };
    await md.preloadMarkdown();
    const { AiComposer, AiMessages } = await server.ssrLoadModule("/src/core/ai/AiMessages.tsx");
    const msgs = [
      { role: "user" as const, content: "请查数据" },
      {
        role: "assistant" as const,
        content: "已完成分析。",
        thinking: "内部推理步骤一二三",
        steps: [{ id: "s1", name: "fetch_endpoint", label: "取数", state: "done" as const, target: "600519", durationMs: 850 }],
        truncated: true,
      },
    ];
    const html = renderToStaticMarkup(createElement(AiMessages, {
      loading: false,
      err: null,
      onRegenerate: () => {},
      onContinue: () => {},
      onEditResend: () => {},
      followups: ["再看一条反证？"],
      msgs,
    }));
    assert.match(html, /思考与执行过程/);
    assert.match(html, /850ms/);
    assert.match(html, /继续生成/);
    assert.match(html, /复制/);
    assert.match(html, /重新生成/);
    assert.match(html, /再看一条反证/);

    const errHtml = renderToStaticMarkup(createElement(AiMessages, {
      loading: false,
      err: "测试失败",
      onRetry: () => {},
      msgs,
    }));
    assert.match(errHtml, /测试失败/);
    assert.match(errHtml, /重试/);

    const compHtml = renderToStaticMarkup(createElement(AiComposer, {
      placeholder: "输入问题",
      disabled: false,
      onSend: () => {},
      modes: AI_ANALYSIS_MODES,
      modeId: "quick",
      onModeChange: () => {},
      models: [
        { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", tier: "fast" },
        { id: "qwen3.8-max", label: "Qwen 3.8 Max", tier: "deep", locked: true },
      ],
      modelId: "deepseek-v4.1-flash",
      onModelChange: () => {},
    }));
    assert.match(compHtml, /快速速览/);
    assert.match(compHtml, /选择模型/);
    assert.match(compHtml, /\[需登录\]/);

    const singleModelHtml = renderToStaticMarkup(createElement(AiComposer, {
      placeholder: "输入问题",
      disabled: false,
      onSend: () => {},
      modes: AI_ANALYSIS_MODES,
      modeId: "default",
      onModeChange: () => {},
      models: [
        { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash 1017", tier: "fast" },
      ],
      modelId: "deepseek-v4.1-flash",
      onModelChange: () => {},
    }));
    assert.doesNotMatch(singleModelHtml, /DeepSeek V4\.1 Flash 1017/);
    assert.doesNotMatch(singleModelHtml, /aria-label="选择模型"/);
  } finally {
    await server.close();
  }
});

test("streamMarkdown: 自适应节拍曲线、围栏感知分块、未闭合语法补全", () => {
  assert.equal(smoothStepChars(0), 0);
  assert.equal(smoothStepChars(1), 1);
  assert.equal(smoothStepChars(6), 2);
  assert.equal(smoothStepChars(25), 5);
  assert.equal(smoothStepChars(100), 25);
  assert.equal(smoothStepChars(300), 100);

  const fenced = "前导说明\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n尾段进行中";
  const split = splitStreamingMarkdown(fenced);
  assert.deepEqual(split.stableBlocks, ["前导说明", "```ts\nconst a = 1;\n\nconst b = 2;\n```"]);
  assert.equal(split.activeBlock, "尾段进行中");

  const openFenceSplit = splitStreamingMarkdown("```py\nx = 1\n\ny = 2");
  assert.deepEqual(openFenceSplit.stableBlocks, []);
  assert.equal(openFenceSplit.activeBlock, "```py\nx = 1\n\ny = 2");

  assert.equal(closeIncompleteMarkdown("```ts\nconst x = 1"), "```ts\nconst x = 1\n```");
  assert.equal(closeIncompleteMarkdown("核心看 **供需"), "核心看 **供需**");
  assert.equal(closeIncompleteMarkdown("核心看 **供需*"), "核心看 **供需**");
  assert.equal(closeIncompleteMarkdown("请看 `symbol"), "请看 `symbol`");
  assert.equal(closeIncompleteMarkdown("完整 **粗体** 正文"), "完整 **粗体** 正文");
});
