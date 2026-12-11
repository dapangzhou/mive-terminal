/**
 * 「深度思考」用户偏好(2026-11-14)。
 *
 * 🔴 默认**开**:思考型模型的推理是来源甄别/多源对证的能力来源,实测关掉后
 *    模型会采信与日历常识矛盾的垃圾帖;提速是用户的知情选择,不是部署替用户做的决定。
 * 🔴 全站共用一个键:首页主对话 / 底部控制台 / 按页抽屉 / 报告页 AI 面板 / 卜卦页
 *    读同一份偏好,避免"这里关了那里还开着"的不一致。
 * 存储不可用(隐私模式 / SSR)时一律按"开"处理 —— 失败方向偏向质量而非速度。
 */
const KEY = "vr-ai-thinking";

export type ThinkingPref = "on" | "off";

export function readThinkingPref(): ThinkingPref {
  try {
    return localStorage.getItem(KEY) === "off" ? "off" : "on";
  } catch {
    return "on";
  }
}

export function writeThinkingPref(value: ThinkingPref): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    /* 存不下就只在本页生效:不报错打断对话 */
  }
}