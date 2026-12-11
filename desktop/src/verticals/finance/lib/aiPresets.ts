/**
 * 投研对话预设模式、偏好持久化、智能追问建议与对话 Markdown 导出格式。
 * 属于 finance 垂类层（Core 保持零行业词）。
 */
import type { AiMsg } from "../../../core/ai/useAiChat.ts";
import { cnDateTime } from "./time.ts";

export interface AnalysisModePreset {
  id: "default" | "quick" | "financials" | "bear" | "metals";
  label: string;
  hint: string;
  instruction: string;
}

export const AI_ANALYSIS_MODES: AnalysisModePreset[] = [
  {
    id: "default",
    label: "默认",
    hint: "完整证据链与客观分析框架",
    instruction: "",
  },
  {
    id: "quick",
    label: "快速速览",
    hint: "先给一句话结论 + 3条核心依据 + 主要风险",
    instruction: "【输出模式：快速速览】先给一句话核心结论，再用 3 条要点列明数据依据，随后给出主要风险点与下一步待核实事项，精炼直白不展开。",
  },
  {
    id: "financials",
    label: "财报核查",
    hint: "拆解营收/净利/现金流/应收与应计质量",
    instruction: "【输出模式：财报质量核查】优先取最新财报与一手披露，对比扣非净利与经营性现金流匹配度、应收账款与存货周转、资本开支与分红可持续性，标注口径与报告期。",
  },
  {
    id: "bear",
    label: "反方审视",
    hint: "主动寻找 5 类反证、计入预期与失效触发器",
    instruction: "【输出模式：反方审视】请主动扮演严格反方，逐项排查：① 市场可能已充分计入的利好；② 最脆弱的关键假设；③ 可推翻核心逻辑的具体量化触发器；④ 历史相似情景反例；⑤ 行业/同业交叉反证。",
  },
  {
    id: "metals",
    label: "有色产业链",
    hint: "跟踪铜/铝/碳酸锂库存、基差、加工费与产能周期",
    instruction: "【输出模式：有色与关键资源产业链】重点围绕上游矿端资本开支与供给约束、中游冶炼加工费（TC/RC 或锂盐加工费）、显性库存与仓单变化、现货基差与下游需求排产展开分析，标明单位与数据日期。",
  },
];

const MODE_KEY = "vr-ai-mode";
const MODEL_KEY = "vr-ai-server-model";

export function readAiModePref(): AnalysisModePreset["id"] {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    if (AI_ANALYSIS_MODES.some((m) => m.id === raw)) return raw as AnalysisModePreset["id"];
  } catch {
    /* ignore storage unavailable */
  }
  return "default";
}

export function writeAiModePref(id: AnalysisModePreset["id"]): void {
  try {
    localStorage.setItem(MODE_KEY, id);
  } catch {
    /* ignore */
  }
}

export function readServerModelPref(): string {
  try {
    return localStorage.getItem(MODEL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeServerModelPref(modelId: string): void {
  try {
    if (!modelId) localStorage.removeItem(MODEL_KEY);
    else localStorage.setItem(MODEL_KEY, modelId);
  } catch {
    /* ignore */
  }
}

export function applyAnalysisMode(message: string, modeId: string): string {
  const mode = AI_ANALYSIS_MODES.find((m) => m.id === modeId);
  if (!mode || !mode.instruction) return message;
  return `${mode.instruction}\n\n${message}`;
}

/** 零额外 LLM 调用：结合回复结构与页面标题生成 2-3 个高信息密度追问 */
export function buildFollowupSuggestions(msgs: AiMsg[], pageTitle?: string): string[] {
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant" && !m.partial);
  if (!lastAssistant || !lastAssistant.content.trim()) return [];
  const txt = lastAssistant.content;
  const page = pageTitle ?? "";
  const out: string[] = [];

  if (!/失效|反证|证伪|反方/.test(txt)) {
    out.push("如果这个逻辑看错了，最先出现哪 2 个失效触发信号？");
  } else {
    out.push("请把上述关键分歧与触发阈值整理成一页决策检查清单（表格）。");
  }

  if (/铜|铝|锂|仓单|基差|金属|矿|resources|资源/i.test(txt + page)) {
    out.push("对比当前库存仓单与现货基差结构，上游利润还在哪一环累积？");
  } else if (/估值|PE|PB|市盈率|营收|净利|财报/i.test(txt + page)) {
    out.push("按同业可比估值与现金流质量看，市场目前计入了多少预期？");
  } else if (/涨停|连板|情绪|资金|复盘/i.test(txt + page)) {
    out.push("结合昨日连板晋级与成交额变化，下一交易日盯盘应重点看哪 3 个指标？");
  } else {
    out.push("这里有哪些数字依赖二手整理或缺一手披露，需要再核对公告？");
  }

  if (msgs.length >= 2 && out.length < 3) {
    out.push("用 3 条最重要结论加对应数据来源再压缩总结一遍。");
  }
  return out.slice(0, 3);
}

export function formatConversationMarkdown(title: string, msgs: AiMsg[], now = Date.now()): string {
  const lines: string[] = [
    `# ${title || "Mive Terminal AI 对话记录"}`,
    "",
    `> 导出时间：${cnDateTime(now)}（北京时间） · 共 ${msgs.filter((m) => !m.partial).length} 条消息`,
    "",
  ];
  let round = 0;
  for (const m of msgs) {
    if (m.partial) continue;
    if (m.role === "user") {
      round += 1;
      lines.push(`## 第 ${round} 轮 · 提问`, "", m.content.trim(), "");
    } else {
      lines.push("### 回答", "");
      if (m.steps?.length) {
        lines.push(
          `**工具调用轨迹**：${m.steps.map((s) => `${s.label}${s.target ? `(${s.target})` : ""} ${s.state === "error" ? "失败" : "✓"}${s.durationMs ? ` ${(s.durationMs / 1000).toFixed(1)}s` : ""}`).join(" → ")}`,
          "",
        );
      }
      if (m.thinking) {
        lines.push("<details>", "<summary>展开思考过程（Thinking）</summary>", "", "```text", m.thinking.trim(), "```", "", "</details>", "");
      }
      lines.push(m.content.trim(), "", "---", "");
    }
  }
  return lines.join("\n");
}
