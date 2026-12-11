import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** 最小 localStorage shim(与 chat_storage 同一思路) */
function memStore() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: shim, configurable: true });
  return { store, restore: () => { if (prev) Object.defineProperty(globalThis, "localStorage", prev); else Reflect.deleteProperty(globalThis, "localStorage"); } };
}

test("深度思考偏好默认开;off 才关;坏值按开处理(失败方向偏质量)", async () => {
  const s = memStore();
  try {
    const { readThinkingPref, writeThinkingPref } = await import("../src/core/ai/thinkingPref.ts");
    assert.equal(readThinkingPref(), "on", "没存过 = 开(默认不替用户关思考)");
    writeThinkingPref("off");
    assert.equal(readThinkingPref(), "off");
    writeThinkingPref("on");
    assert.equal(readThinkingPref(), "on");
    s.store.set("vr-ai-thinking", "garbage");
    assert.equal(readThinkingPref(), "on", "坏值按开处理");
  } finally { s.restore(); }
});

test("存储不可用时偏好按开处理,写入不抛错(SSR/隐私模式)", async () => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { get: () => { throw new Error("denied"); }, configurable: true });
  try {
    const { readThinkingPref, writeThinkingPref } = await import("../src/core/ai/thinkingPref.ts");
    assert.equal(readThinkingPref(), "on");
    writeThinkingPref("off"); // 不抛错
  } finally {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev); else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("输入条渲染深度思考开关:默认开、role=switch、带说明文案", async () => {
  const s = memStore();
  const server = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), server: { middlewareMode: true }, appType: "custom" });
  try {
    const { AiComposer } = await server.ssrLoadModule("/src/core/ai/AiMessages.tsx");
    const on = renderToStaticMarkup(createElement(AiComposer, { placeholder: "问问题", disabled: false, onSend: () => {} }));
    assert.match(on, /role="switch"/);
    assert.match(on, /aria-checked="true"/);
    assert.match(on, /深度思考 开/);
    assert.match(on, /推理更审慎，耗时更长/);
    s.store.set("vr-ai-thinking", "off");
    const off = renderToStaticMarkup(createElement(AiComposer, { placeholder: "问问题", disabled: false, onSend: () => {} }));
    assert.match(off, /aria-checked="false"/);
    assert.match(off, /深度思考 关/);
    assert.match(off, /首字更快，来源甄别减弱/);
  } finally { await server.close(); s.restore(); }
});