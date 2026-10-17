import { useAiRuntime } from "./useAiRuntime.ts";
import { useServerAi } from "./useServerAi.ts";
import { aiAvailability, type AiAvailability } from "@/lib/aiConnection";

/**
 * 页面上「现在能不能用 AI」：本机选的模型 + 服务端后台默认来源，判据见 `aiAvailability`。
 *
 * 页面要拦 AI 入口（显"先选择模型"）之前一律用它 —— 只看本机 localStorage 会在公开部署上
 * 恒判"没配"，把能用的 AI 挡在外面。
 */
export function useAiReady(): AiAvailability {
  const runtime = useAiRuntime();
  const serverAi = useServerAi();
  return aiAvailability(runtime, serverAi);
}
