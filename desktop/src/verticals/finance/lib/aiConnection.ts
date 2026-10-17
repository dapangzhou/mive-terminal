import { SUBSCRIPTION_MODELS } from "./ai-models.ts";
import type { AiRuntimeRead, LlmConfig } from "./llmStore.ts";

const SOURCE_LABELS: Record<string, string> = {
  "cli-codex": "Codex订阅版", "cli-claude": "Claude订阅", "cli-codebuddy": "WorkBuddy CLI",
  deepseek: "DeepSeek API", "opencode-go": "OpenCode Go API", mimo: "MiMo API", "openai-api": "OpenAI API", silicon: "硅基流动 API",
  minimax: "MiniMax API", openrouter: "OpenRouter API", groq: "Groq API", together: "Together API",
  glm: "智谱 GLM API", kimi: "Kimi API", qwen: "通义千问 API",
};

/** Saved connection identity, not a claim that the remote subscription never expires. */
export function aiConnectionLabel(runtime: AiRuntimeRead, serverDefault?: { available: boolean; label: string | null } | null): string {
  if (runtime.status === "ok" && runtime.config) {
    return `已接入AI：${SOURCE_LABELS[runtime.config.source.provider] ?? "自定义 API"}`;
  }
  // 公开部署:本浏览器没配置、但服务端有后台默认来源 —— 显示的就是那一个(名字由 /product 下发)
  if (runtime.status === "none" && serverDefault?.available) return `已接入AI：${serverDefault.label ?? "服务器默认"}`;
  return "未接入AI，请设置";
}

/** 服务端后台默认来源的就绪状态：`useServerAi()` 的返回值，或同一份脱敏投影。 */
export interface ServerDefaultAi { available: boolean; label?: string | null; loaded: boolean }

export interface AiAvailability {
  /** 本机选的模型，或服务端后台默认来源 —— 现在就能发请求 */
  ready: boolean;
  /** 服务端默认来源还没答复（`/product` 在途）—— 此刻**两个方向都不判** */
  pending: boolean;
  /** 已经确定没有可用模型：页面可以显"先选择模型"这条可行动引导 */
  blocked: boolean;
}

/**
 * 页面上「现在能不能用 AI」的**唯一判据**（纯函数；hook 见 `hooks/useAiReady.ts`）。
 *
 * 🔴 只看本机那份（`hasLlm()`）在**公开部署上是恒假的** —— 访问者从没在本机选过模型，
 *    而服务端有后台默认来源。侧栏、首页与对话入口早就按 `useServerAi` 判了；
 *    资讯雷达的「今日要点／标题翻译」和每日复盘当时漏了，线上一直卡在"先选择模型"
 *    —— 而后端 `/chat` 不带 llm 字段照样答得出来（mive.top 实测）。
 * 🔴 `broken` / `unavailable` **不是"没配"**：后端 `requestRuntime` 对这两种同样直接报错、
 *    不回落到服务端默认（存着却读不懂的配置必须让用户知道；静默换一家去打更糟）。
 *    所以它们算**确定不可用**，与"没配"共用同一句引导。
 * ⚠️ `pending` 与"确实没有"必须分开：`/product` 和页面数据在赛跑，早判会在公开部署上
 *    打开瞬间闪一句"先选择模型"——本机本来就没配，那句话是错的。
 */
export function aiAvailability(runtime: AiRuntimeRead, serverDefault?: ServerDefaultAi | null): AiAvailability {
  if (runtime.status === "ok") return { ready: true, pending: false, blocked: false };
  if (runtime.status !== "none") return { ready: false, pending: false, blocked: true };
  if (!serverDefault?.loaded) return { ready: false, pending: true, blocked: false };
  return { ready: serverDefault.available, pending: false, blocked: !serverDefault.available };
}

export function subscriptionConfig(provider: string): LlmConfig {
  const model = SUBSCRIPTION_MODELS.find((entry) => entry.provider === provider);
  if (!model) throw new Error("不支持的快捷接入方式");
  return { provider: model.provider, model: model.id, baseURL: "", apiKey: "" };
}

interface ConnectionActions {
  read: () => string | null;
  probe: (config: LlmConfig, signal?: AbortSignal) => Promise<{ ok: true }>;
  save: (config: LlmConfig) => void;
}

/** Settings and home share the same probe-before-save contract. Never overwrite a newer choice. */
export async function testAndSaveAi(config: LlmConfig, actions: ConnectionActions, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const previous = actions.read();
  const probe = await actions.probe(config, signal);
  signal?.throwIfAborted();
  if (probe.ok !== true) throw new Error("连接测试未成功，请重试");
  if (actions.read() !== previous) throw new Error("AI 接入配置已在其他页面更改，请重新确认当前选择");
  actions.save(config);
}
