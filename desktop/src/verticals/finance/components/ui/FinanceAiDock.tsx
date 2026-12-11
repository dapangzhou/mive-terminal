/**
 * 把 Core 的 AI 入口接到这个垂类上 —— **只提供"行业知道、Core 不知道"的那部分**：
 * 怎么连后端、免责声明怎么说、回答下面挂什么按钮、没配模型时往哪儿引导。
 *
 * 🔴 Core 那边一个行业词都不许有（前端边界棘轮会红），所以文案在这儿而不是那儿。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Download, History, Maximize2, MessageSquarePlus, Minimize2, Settings, Sparkles, Trash2, X } from "lucide-react";

import { AiConsole } from "../../../../core/ai/AiConsole";
import { AiDock } from "../../../../core/ai/AiDock";
import { AiComposer, AiMessages, type AiModelOption } from "../../../../core/ai/AiMessages";
import { directoryReadable, listThreads, newThreadId, removeThread, replaceThreads, touchThread, whenLabel, type AiThread } from "../../../../core/ai/threads";
import { abortLiveTurn, hydrateChatStorage, type AiMsg, type AiSend, type AiSendResult, useAiChat } from "../../../../core/ai/useAiChat";
import { fetchCloudThreads, removeCloudThread, scheduleCloudThreadSave } from "@/lib/chatCloud";
import { backend, type ChatTurnReply } from "@/lib/backend";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { useAiReady } from "@/hooks/useAiReady";
import { useServerAi } from "@/hooks/useServerAi";
import { getAuthSnapshot, isSignedInRole, refreshAuth, useAuth } from "@/lib/auth";
import type { AiRuntimeRead } from "@/lib/llmStore";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { QuickAiConnect } from "@/components/ui/QuickAiConnect";
import { ReportAnswer } from "../ReportAnswer";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { sourcesMarkdown } from "@/lib/chatSources";
import { readThinkingPref } from "../../../../core/ai/thinkingPref";
import { downloadMarkdown } from "@/lib/exportDoc";
import {
  AI_ANALYSIS_MODES,
  applyAnalysisMode,
  buildFollowupSuggestions,
  formatConversationMarkdown,
  readAiModePref,
  readServerModelPref,
  writeAiModePref,
  writeServerModelPref,
  type AnalysisModePreset,
} from "@/lib/aiPresets";

const renderReply = (reply: string) => <ReportAnswer content={reply} />;

/**
 * 面板头上那句「这次用谁的 AI」。
 *
 * 🔴 判据只有一处（`useAiReady`）：ready 为假就是"现在发不出去"，这时**不能**写"用服务器提供的 AI" ——
 *    本机配置读不懂 / 浏览器不让读存储时，后端 `requestRuntime` 同样直接报错、不回落到服务端默认。
 */
function runtimeLabel(runtime: AiRuntimeRead, ready: boolean): string {
  if (runtime.status === "ok") return "用你接入的 AI";
  const auth = getAuthSnapshot();
  if (ready && auth.role === "user" && auth.quota) {
    const left = Math.max(0, auth.quota.chat_limit - auth.quota.chat_used);
    return `用服务器提供的 AI（今日免费剩 ${left}/${auth.quota.chat_limit} 次）`;
  }
  if (ready && auth.role === "visitor" && auth.quota) {
    const left = Math.max(0, auth.quota.chat_limit - auth.quota.chat_used);
    return `用服务器提供的 AI（试用剩 ${left}/${auth.quota.chat_limit} 次 · 登录解锁 20 次）`;
  }
  return ready ? "用服务器提供的 AI" : "还没有可用的 AI，请先接入";
}

/** 隐私模式开着时，对话里自己的金额和股数显示成 ••••（发给 AI 的仍是原文） */
function usePrivateDisplay() {
  const { on } = usePrivacyMode();
  return on ? maskPrivateText : undefined;
}

/** 工具名 → 过程状态里的人话(流式进度用;最终来源清单仍由 sourcesMarkdown 给全量) */
const TOOL_LABELS: Record<string, string> = {
  search_web: "联网搜索",
  read_web_page: "读取网页",
  list_endpoints: "检索数据源",
  fetch_endpoint: "取数",
  list_runs: "查研究记录",
  research_status: "查研究进度",
  get_report: "读研究报告",
  get_evidence: "核对研究证据",
  run_tool: "运行计算工具",
  list_tools: "查工具目录",
  knowledge_recall: "查知识档案",
  read_ledger: "读取个人台账",
  start_research: "准备研究任务",
};

interface PendingProposalItem {
  id: string;
  symbol: string;
  company_name?: string;
  endpoints: string;
}

interface PendingResearchState {
  proposals: PendingProposalItem[];
  statuses: Record<string, { state: "idle" | "starting" | "started" | "cancelled" | "error"; note?: string; runId?: string }>;
}

function isPendingResearchState(v: unknown): v is PendingResearchState {
  return !!v && typeof v === "object" && Array.isArray((v as PendingResearchState).proposals);
}

function PendingResearchCards({
  meta,
  patchMeta,
}: {
  meta: unknown;
  patchMeta: (updater: (prev: unknown) => unknown) => void;
}) {
  if (!isPendingResearchState(meta) || meta.proposals.length === 0) return null;

  const updateOne = (id: string, next: PendingResearchState["statuses"][string]) => {
    patchMeta((prev) => {
      if (!isPendingResearchState(prev)) return prev;
      return { ...prev, statuses: { ...prev.statuses, [id]: next } };
    });
  };

  const handleConfirm = async (task: PendingProposalItem) => {
    updateOne(task.id, { state: "starting" });
    try {
      const started = await backend.confirmChatResearch(task.id);
      updateOne(task.id, {
        state: "started",
        runId: started.run_id,
        note: `已启动深度研究任务 ${started.run_id}`,
      });
    } catch (e) {
      updateOne(task.id, {
        state: "error",
        note: e instanceof Error ? e.message : "未能确认研究启动结果，请先在研究页核对任务列表。",
      });
    }
  };

  return (
    <div className="mt-2 space-y-2">
      {meta.proposals.map((task) => {
        const st = meta.statuses[task.id] ?? { state: "idle" as const };
        const busy = st.state === "starting" || st.state === "started" || st.state === "cancelled";
        return (
          <div key={task.id} className="rounded-xl border border-primary/35 bg-primary/[0.06] p-2.5 text-xs">
            <div className="font-medium text-foreground">
              确认启动 {task.company_name || task.symbol}（{task.symbol}）的{task.endpoints === "full" ? "完整" : "核心"}研究？
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">这会使用当前所选 AI 的额度，在后台运行六阶段取数与校验。</p>
            {st.state === "idle" || st.state === "starting" || st.state === "error" ? (
              <>
                {st.state === "error" && st.note && <p className="mt-1 text-[11px] text-destructive">{st.note}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirm(task)}
                    className="rounded-lg bg-primary/20 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/30 disabled:opacity-50"
                  >
                    {st.state === "starting" ? "启动中…" : "确认启动"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => updateOne(task.id, { state: "cancelled", note: "已取消，未启动研究。" })}
                    className="rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              </>
            ) : st.state === "started" ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-success">
                <span>✓ {st.note}</span>
                <Link to={`/research?symbol=${encodeURIComponent(task.symbol)}`} className="text-primary underline underline-offset-2">
                  前往研究页查看
                </Link>
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-muted-foreground">{st.note}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function makeSendTurn(modeId: string, modelId: string): AiSend {
  return async ({ message: rawMessage, session, signal, history, onDelta, onStatus, onThinking, onToolStep }): Promise<AiSendResult> => {
    const message = applyAnalysisMode(rawMessage, modeId);
    let r: ChatTurnReply;
    try {
      r = await backend.chatStream(
      message,
      session,
      signal,
      undefined,
      {
        onDelta: (t) => {
          onStatus?.("");
          onDelta?.(t);
        },
        onThinking: (t) => {
          onStatus?.("深度思考中…");
          onThinking?.(t);
        },
        onTool: (name, state, meta) => {
          const label = TOOL_LABELS[name] ?? name;
          onStatus?.(state === "start" ? `正在${label}…` : `${label} 已完成`);
          onToolStep?.({
            name,
            label,
            state,
            target: meta?.target,
            ok: meta?.ok,
            durationMs: meta?.duration_ms,
          });
        },
      },
      readThinkingPref(),
      {
        ...(history?.length ? { history } : {}),
        ...(modelId ? { model: modelId } : {}),
        allowTruncated: true,
      },
    );
    } finally {
      void refreshAuth().catch(() => {});
    }

    const activity = sourcesMarkdown(r);
    const reply = r.redacted
      ? `${r.reply}\n\n⚠️ 有 ${r.redacted} 行触发产出红线被移除（不给操作建议）。${activity}`
      : r.reply + activity;

    if (r.pending_research?.length) {
      const pendingMeta: PendingResearchState = {
        proposals: r.pending_research,
        statuses: Object.fromEntries(r.pending_research.map((p) => [p.id, { state: "idle" as const }])),
      };
      return { reply, truncated: r.truncated, pendingMeta };
    }
    return r.truncated ? { reply, truncated: true } : reply;
  };
}

/** 给未自定义模型、走服务端托管来源的用户暴露安全白名单模型切换；非管理员锁定旗舰模型 */
function useServerModels(runtime: AiRuntimeRead): {
  options: AiModelOption[];
  selectedModel: string;
  setSelectedModel: (id: string) => void;
} {
  const serverAi = useServerAi();
  const auth = useAuth();
  const [stored, setStored] = useState<string>(() => readServerModelPref());
  const isAdmin = auth.ready && auth.role === "admin";

  const options = useMemo<AiModelOption[]>(() => {
    if (runtime.status !== "none" || !serverAi.available || serverAi.selectableModels.length <= 1) return [];
    return serverAi.selectableModels.map((m) => ({
      id: m.id,
      label: m.label,
      tier: m.tier,
      locked: auth.ready && !isAdmin && m.tier === "deep",
    }));
  }, [runtime.status, serverAi.available, serverAi.selectableModels, auth.ready, isAdmin]);

  const fallback = useMemo(() => {
    if (!options.length) return "";
    const defOpt = options.find((o) => o.id === serverAi.defaultModel && !o.locked);
    if (defOpt) return defOpt.id;
    return options.find((o) => !o.locked)?.id ?? options[0]!.id;
  }, [options, serverAi.defaultModel]);

  const selectedModel = useMemo(() => {
    if (!options.length) return "";
    const hit = options.find((o) => o.id === stored);
    if (hit && !hit.locked) return hit.id;
    return fallback;
  }, [options, stored, fallback]);

  const setSelectedModel = (id: string) => {
    setStored(id);
    writeServerModelPref(id);
  };

  return { options, selectedModel, setSelectedModel };
}

const setupLink = () => (
  <Link
    to="/settings"
    className="flex items-center justify-center gap-2 rounded-lg bg-primary/15 px-3 py-2 text-sm font-medium text-primary hover:bg-primary/25"
  >
    <Settings className="h-4 w-4" /> 为 Agent 选择模型
  </Link>
);

const replyActions = (reply: string, question: string) => (
  <SaveNoteButton kind="问 Agent" title={`问 Agent · ${question.slice(0, 24) || "对话"}`} content={reply} />
);

const HOME_SUGGESTIONS = [
  "今天市场有哪些值得关注的变化？请查最新数据并注明时间。",
  "帮我研究一家公司的基本面、估值和主要风险。",
  "AI 算力产业链最近有哪些新变化？请附来源。",
  "分析一份研报时，哪些结论最需要核对证据？",
];

/** 首页里的主对话区：支持多会话记录、全屏沉浸、分析模式与模型快切、过程可视化与流式控制 */
export function FinanceHomeAgent() {
  const runtime = useAiRuntime();
  const aiReady = useAiReady();
  const auth = useAuth();
  const signedIn = isSignedInRole(auth.role);
  const configured = aiReady.ready;
  const [modeId, setModeId] = useState<AnalysisModePreset["id"]>(() => readAiModePref());
  const { options: modelOptions, selectedModel, setSelectedModel } = useServerModels(runtime);
  const sendTurn = useMemo(() => makeSendTurn(modeId, selectedModel), [modeId, selectedModel]);

  const [threads, setThreads] = useState<AiThread[]>(listThreads);
  const [threadId, setThreadId] = useState(() => listThreads()[0]?.id ?? "home-agent");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const chat = useAiChat(threadId, sendTurn);
  const displayText = usePrivateDisplay();
  const [draft, setDraft] = useState("");
  const [setupOpen, setSetupOpen] = useState(aiReady.blocked);
  useEffect(() => { if (aiReady.blocked) setSetupOpen(true); }, [aiReady.blocked]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFullscreen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const inSync = chat.key === threadId;
  const firstAsk = chat.msgs.find((m) => m.role === "user")?.content ?? "";
  const turnsCount = chat.msgs.length;
  const actorKey = auth.ready
    ? (auth.role === "user" && auth.user ? auth.user.id : auth.role === "admin" ? `admin:${auth.admin_user || "admin"}` : "visitor")
    : "";
  const syncedActorRef = useRef("");
  const lastCloudSigRef = useRef("");

  useEffect(() => {
    if (!auth.ready || !actorKey || syncedActorRef.current === actorKey) return;
    syncedActorRef.current = actorKey;
    if (!signedIn) {
      const local = listThreads();
      setThreads(local);
      setThreadId(local[0]?.id ?? newThreadId());
      return;
    }
    let cancelled = false;
    void fetchCloudThreads()
      .then((cloud) => {
        if (cancelled) return;
        for (const ct of cloud) {
          const msgs: AiMsg[] = (ct.messages ?? []).map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.thinking ? { thinking: m.thinking } : {}),
            ...(Array.isArray(m.tools) && m.tools.length ? { steps: m.tools as AiMsg["steps"] } : {}),
          }));
          if (msgs.length) hydrateChatStorage(ct.thread_id, msgs);
        }
        const merged = replaceThreads(
          cloud.map((ct) => ({ id: ct.thread_id, title: ct.title, updatedAt: ct.updated_at })),
        );
        setThreads(merged);
        if (merged[0] && chat.msgs.length === 0) {
          setThreadId(merged[0].id);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [auth.ready, actorKey, signedIn, chat.msgs.length]);

  useEffect(() => {
    if (!firstAsk || chat.key !== threadId) return;
    const updated = touchThread(threadId, firstAsk);
    setThreads(updated);
    if (!signedIn || chat.loading) return;
    const completed = chat.msgs.filter((m) => !m.partial);
    if (!completed.length) return;
    const last = completed[completed.length - 1];
    const sig = `${threadId}|${completed.length}|${last?.content.length ?? 0}`;
    if (sig === lastCloudSigRef.current) return;
    lastCloudSigRef.current = sig;
    const title = (updated.find((t) => t.id === threadId)?.title || firstAsk).slice(0, 60) || "研究对话";
    scheduleCloudThreadSave({
      thread_id: threadId,
      title,
      messages: completed.map((m, i) => ({
        id: `m_${i}_${m.role}`,
        role: m.role,
        content: m.content,
        ...(m.thinking ? { thinking: m.thinking } : {}),
        ...(m.steps?.length ? { tools: m.steps } : {}),
        at: Date.now(),
      })),
      created_at: updated.find((t) => t.id === threadId)?.updatedAt ?? Date.now(),
      updated_at: Date.now(),
    });
  }, [threadId, chat.key, firstAsk, turnsCount, chat.loading, signedIn, chat.msgs]);

  const startNewThread = () => {
    setThreadId(newThreadId());
    setHistoryOpen(false);
  };

  const dropOneThread = (id: string) => {
    abortLiveTurn(id);
    const left = removeThread(id);
    setThreads(left);
    if (signedIn) void removeCloudThread(id).catch(() => {});
    if (id === threadId) setThreadId(left[0]?.id ?? newThreadId());
  };

  const activeThreadTitle = threads.find((t) => t.id === threadId)?.title || "研究对话";
  const followups = useMemo(
    () => (inSync ? buildFollowupSuggestions(chat.msgs, activeThreadTitle) : []),
    [inSync, chat.msgs, activeThreadTitle],
  );

  const exportCurrent = () => {
    if (!chat.msgs.length) return;
    downloadMarkdown(`mive-ai-${activeThreadTitle.slice(0, 18)}`, formatConversationMarkdown(activeThreadTitle, chat.msgs));
  };

  const handleModeChange = (id: string) => {
    const next = (AI_ANALYSIS_MODES.some((m) => m.id === id) ? id : "default") as AnalysisModePreset["id"];
    setModeId(next);
    writeAiModePref(next);
  };

  const surface = (
    <section
      id="home-agent"
      data-home-agent
      aria-labelledby="home-agent-title"
      className={
        fullscreen
          ? "ai-surface fixed inset-3 z-50 flex flex-col overflow-hidden rounded-2xl border border-primary/40 shadow-2xl sm:inset-6"
          : "ai-surface relative flex min-h-[340px] flex-col sm:h-[460px] sm:max-h-[calc(100dvh-6rem)] sm:overflow-hidden"
      }
    >
      <div className="ai-surface-header flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="rounded-lg bg-primary/10 p-2 text-primary">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 id="home-agent-title" className="font-bold">今天，想研究什么？</h2>
            <p className="text-[11px] leading-5 text-muted-foreground">
              查数据、找证据、梳理思路
              {runtime.status === "ok" ? (
                <span className="ml-2 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success">已配个人 Key</span>
              ) : auth.role === "user" && auth.quota ? (
                <span className="ml-2 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary tabular-nums">
                  今日免费 {Math.max(0, auth.quota.chat_limit - auth.quota.chat_used)}/{auth.quota.chat_limit}
                </span>
              ) : auth.role === "visitor" && auth.quota ? (
                <Link to="/login" className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-primary">
                  试用 {Math.max(0, auth.quota.chat_limit - auth.quota.chat_used)}/{auth.quota.chat_limit} · 登录解锁 20 次
                </Link>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title="历史对话"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <History className="h-3.5 w-3.5" />
            <span>历史{threads.length > 0 ? `(${threads.length})` : ""}</span>
          </button>
          <button
            type="button"
            onClick={startNewThread}
            title="开新对话"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">新对话</span>
          </button>
          {inSync && chat.msgs.length > 0 && (
            <button
              type="button"
              onClick={exportCurrent}
              title="导出本段对话为 Markdown"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            title={fullscreen ? "退出全屏（Esc）" : "全屏展开对话区"}
            aria-label={fullscreen ? "退出全屏" : "全屏展开"}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          {inSync && chat.msgs.length > 0 && (
            <button
              onClick={chat.clear}
              title="清空"
              aria-label="新对话"
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Trash2 className="h-3.5 w-3.5" /> 清空
            </button>
          )}
        </div>
      </div>

      {historyOpen && (
        <div className="shrink-0 border-b border-border/60 bg-muted/25 px-4 py-2.5 sm:px-5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>历史会话列表</span>
            <button type="button" onClick={() => setHistoryOpen(false)} className="hover:text-foreground">收起</button>
          </div>
          {threads.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {directoryReadable()
                ? "还没有多会话历史记录，发送提问后将自动留存。"
                : "聊天记录目录暂时无法读取，已有记录未删除。"}
            </p>
          ) : (
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-auto">
              {threads.map((t) => (
                <div
                  key={t.id}
                  className={
                    t.id === threadId
                      ? "inline-flex items-center gap-1.5 rounded-lg border border-primary/50 bg-primary/15 px-2.5 py-1 text-xs text-primary"
                      : "inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                  }
                >
                  <button
                    type="button"
                    onClick={() => { setThreadId(t.id); setHistoryOpen(false); }}
                    className="max-w-[200px] truncate text-left"
                  >
                    {t.title ? (displayText ? displayText(t.title) : t.title) : "（空对话）"} · {whenLabel(t.updatedAt)}
                  </button>
                  <button
                    type="button"
                    onClick={() => dropOneThread(t.id)}
                    aria-label="删除会话"
                    className="rounded p-0.5 hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <p className="shrink-0 px-5 pt-3 text-xs leading-5 text-muted-foreground">直接说要研究什么。AI 会按需要联网搜索、取数、计算，并跟进研究任务。</p>
      {aiReady.blocked && <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-3 text-xs text-muted-foreground"><span>接入一次，以后打开就能聊。</span><button onClick={() => setSetupOpen(true)} className="rounded-lg border border-primary/30 px-3 py-2 text-primary hover:bg-primary/10">请接入AI</button></div>}
      <AiMessages
        msgs={inSync ? chat.msgs : []}
        loading={chat.loading || !inSync}
        err={chat.err}
        info={chat.info}
        renderReply={renderReply}
        suggestions={HOME_SUGGESTIONS}
        followups={followups}
        suggestionStyle="tasks"
        onPick={(text) => { setDraft(text); document.querySelector<HTMLTextAreaElement>("#home-agent textarea")?.focus(); }}
        renderReplyActions={replyActions}
        renderPendingCard={(meta, idx) => (
          <PendingResearchCards meta={meta} patchMeta={(up) => chat.patchPendingMeta(idx, up)} />
        )}
        onRegenerate={() => void chat.regenerate()}
        onEditResend={(idx, next) => void chat.editAndResend(idx, next)}
        onContinue={() => void chat.continueLast()}
        onRetry={chat.retryLast ?? undefined}
        displayText={displayText}
        className="px-5 py-3"
      />
      <AiComposer
        placeholder="说说要查什么、研究什么…（Shift+Enter 换行）"
        disabled={chat.loading || !configured}
        onStop={chat.loading && inSync ? chat.abort : undefined}
        onSend={(text) => void chat.submit(text)}
        value={draft}
        onValueChange={setDraft}
        highlighted
        modes={AI_ANALYSIS_MODES}
        modeId={modeId}
        onModeChange={handleModeChange}
        models={modelOptions}
        modelId={selectedModel}
        onModelChange={setSelectedModel}
      />
      {aiReady.blocked && setupOpen && <QuickAiConnect storageStatus={runtime.status} onDismiss={() => setSetupOpen(false)} />}
    </section>
  );

  if (fullscreen) {
    return (
      <>
        <div className="fixed inset-0 z-40 bg-black/55" onClick={() => setFullscreen(false)} aria-hidden="true" />
        {surface}
      </>
    );
  }
  return surface;
}

/** 底部控制台：一条长期对话，跟着你翻页一起走 */
export function FinanceAiConsole({ open, onClose }: { open: boolean; onClose: () => void }) {
  const runtime = useAiRuntime();
  const aiReady = useAiReady();
  useAuth();
  const displayText = usePrivateDisplay();
  const sendTurn = useMemo(() => makeSendTurn("default", ""), []);
  return (
    <AiConsole
      open={open}
      onClose={onClose}
      configured={aiReady.ready}
      copy={{
        title: "研究助手",
        runtime: runtimeLabel(runtime, aiReady.ready),
        placeholder: "问点什么…（Shift+Enter 换行）",
        notice: "直接交代任务：AI 可联网搜索、读取网页、取数、计算并查询研究记录。回答附实际工具记录，不构成投资建议。",
        suggestions: ["帮我理一下最近在关注什么", "我该补哪些功课", "解释一下这个产品能干什么"],
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderSetup={setupLink}
      displayText={displayText}
    />
  );
}

export function FinanceAiDock() {
  const runtime = useAiRuntime();
  const aiReady = useAiReady();
  useAuth();
  const displayText = usePrivateDisplay();
  const [modeId, setModeId] = useState<AnalysisModePreset["id"]>(() => readAiModePref());
  const { options: modelOptions, selectedModel, setSelectedModel } = useServerModels(runtime);
  const sendTurn = useMemo(() => makeSendTurn(modeId, selectedModel), [modeId, selectedModel]);

  const handleModeChange = useCallback((id: string) => {
    const next = (AI_ANALYSIS_MODES.some((m) => m.id === id) ? id : "default") as AnalysisModePreset["id"];
    setModeId(next);
    writeAiModePref(next);
  }, []);

  const handleExport = useCallback((msgs: AiMsg[], title: string) => {
    downloadMarkdown(`mive-page-ai-${title.slice(0, 18)}`, formatConversationMarkdown(title, msgs));
  }, []);

  const handleFollowups = useCallback((msgs: AiMsg[], title?: string) => buildFollowupSuggestions(msgs, title), []);

  return (
    <AiDock
      configured={aiReady.ready}
      copy={{
        trigger: "问 Agent",
        panel: "研究助手",
        runtime: runtimeLabel(runtime, aiReady.ready),
        placeholder: "就这一页的内容问点什么…",
        notice: "AI 可结合当前页面联网搜索、读取网页、获取数据和运行分析工具；会显示实际调用记录。不构成投资建议。",
        suggestions: [
          "提炼这一页最值得警惕的数据背离与风险信号",
          "把当前页面的核心指标按重要程度总结成 3 条要点",
        ],
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderPendingCard={(meta, _idx, patchMeta) => <PendingResearchCards meta={meta} patchMeta={patchMeta} />}
      renderSetup={setupLink}
      displayText={displayText}
      modes={AI_ANALYSIS_MODES}
      modeId={modeId}
      onModeChange={handleModeChange}
      models={modelOptions}
      modelId={selectedModel}
      onModelChange={setSelectedModel}
      followupsFor={handleFollowups}
      onExport={handleExport}
    />
  );
}
