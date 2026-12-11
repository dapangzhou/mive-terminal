import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_MODELS, PROVIDER_BASE, providerOfModel, modelNameForPreset, apiPresetForSaved,
  type ProviderId,
} from "../src/verticals/finance/lib/ai-models.ts";

const OC = "opencode-go" as ProviderId;

test("opencode-go 预设存在：默认模型 deepseek-v4.1-flash、端点正确", () => {
  const preset = AI_MODELS.find((m) => m.provider === OC);
  assert.ok(preset, "AI_MODELS 应含 opencode-go 预设");
  assert.equal(preset!.id, "deepseek-v4.1-flash");
  assert.equal(PROVIDER_BASE[OC], "https://opencode.ai/zen/go/v1");
});

test("选中 opencode-go 预设：provider/model 解析正确，可回填已存配置", () => {
  assert.equal(providerOfModel("deepseek-v4.1-flash"), OC);
  assert.equal(modelNameForPreset("deepseek-v4.1-flash"), "deepseek-v4.1-flash");
  assert.equal(apiPresetForSaved({ provider: "opencode-go", model: "deepseek-v4.1-flash" }), "deepseek-v4.1-flash");
});