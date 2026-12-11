/**
 * 对话气泡区 —— 抽屉、首页工作台与控制台共用这一份渲染。
 *
 * 🔴 回答按 markdown 渲染、提问按纯文本：模型答的是带 **加粗**、列表、表格的正文，
 *    当纯文本贴出来就是一屏星号（看着像模型答坏了，其实是没渲染）；
 *    而用户打的字里出现 markdown 记号是巧合，不该被解释成格式。
 */
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { AlertCircle, Check, ChevronDown, ChevronRight, Copy, Pencil, RotateCcw, Sparkles, X } from "lucide-react";
import { MarkdownView, preloadMarkdown } from "./MarkdownView";
import { noRemoteImages } from "./noRemoteImages";
import { cleanAutoLinks } from "./cleanAutoLinks";
import { closeIncompleteMarkdown, splitStreamingMarkdown } from "./streamMarkdown";

import { cn } from "../lib/cn";
import type { AiMsg, AiToolStep } from "./useAiChat";
import { readThinkingPref, writeThinkingPref, type ThinkingPref } from "./thinkingPref.ts";

export interface AiModeOption {
  id: string;
  label: string;
  hint?: string;
}

export interface AiModelOption {
  id: string;
  label: string;
  tier?: "fast" | "deep";
  locked?: boolean;
}

export interface AiMessagesProps {
  msgs: AiMsg[];
  loading: boolean;
  err: string | null;
  info?: string | null;
  renderReply?: (reply: string) => ReactNode;
  /** 空对话时那条说明（免责声明一类，垂类注入） */
  notice?: string;
  /** 空对话时可点的问题 */
  suggestions?: string[];
  /** 回复完成后的追问建议胶囊 */
  followups?: string[];
  /** 长任务用两列任务卡；短问题继续用紧凑胶囊。 */
  suggestionStyle?: "pills" | "tasks";
  onPick?: (s: string) => void;
  /** 每条回答下面挂什么（例如保存动作）。Core 不认识这些，垂类给 */
  renderReplyActions?: (reply: string, question: string) => ReactNode;
  /** 气泡内附加交互区（如待确认任务卡），Core 只按消息索引回调 */
  renderPendingCard?: (meta: unknown, msgIndex: number) => ReactNode;
  onRegenerate?: () => void;
  onEditResend?: (msgIndex: number, newText: string) => void;
  onContinue?: () => void;
  onRetry?: () => void;
  /**
   * 显示前把文字换一下（例如隐私模式下打码）。**只改屏幕上的样子**：
   * 发送、保存、复制用的都是原文。垂类给规则，Core 不认识里面的词。
   */
  displayText?: (text: string) => string;
  className?: string;
}

function fmtStepDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

const DEFAULT_MD_PLUGINS = [cleanAutoLinks];

const ReplyBlock = memo(function ReplyBlock({
  text,
  renderReply,
}: {
  text: string;
  renderReply?: (reply: string) => ReactNode;
}) {
  if (!text) return null;
  return renderReply
    ? <>{renderReply(text)}</>
    : <MarkdownView plugins={DEFAULT_MD_PLUGINS} components={noRemoteImages}>{text}</MarkdownView>;
});

const StreamingReply = memo(function StreamingReply({
  text,
  renderReply,
}: {
  text: string;
  renderReply?: (reply: string) => ReactNode;
}) {
  const { stableBlocks, activeBlock } = splitStreamingMarkdown(text);
  const closedActive = activeBlock ? closeIncompleteMarkdown(activeBlock) : "";
  return (
    <>
      {stableBlocks.map((block, idx) => (
        <ReplyBlock key={idx} text={block} renderReply={renderReply} />
      ))}
      {closedActive && <ReplyBlock text={closedActive} renderReply={renderReply} />}
    </>
  );
});

function AiProcessAccordion({
  thinking,
  steps,
  streaming,
  hasContent,
}: {
  thinking?: string;
  steps?: AiToolStep[];
  streaming: boolean;
  hasContent: boolean;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const preFollowRef = useRef(true);
  const defaultOpen = streaming && !hasContent;
  const open = userExpanded !== null ? userExpanded : defaultOpen;
  const stepCount = steps?.length ?? 0;
  const runningCount = steps?.filter((s) => s.state === "running").length ?? 0;
  const totalMs = (steps ?? []).reduce((sum, s) => sum + (s.durationMs ?? 0), 0);

  useEffect(() => {
    if (!open || !streaming || hasContent) return;
    const el = preRef.current;
    if (el && preFollowRef.current) el.scrollTop = el.scrollHeight;
  }, [thinking, open, streaming, hasContent]);

  const summaryParts: string[] = [];
  if (streaming && runningCount > 0) summaryParts.push("工具执行中…");
  else if (streaming && !hasContent) summaryParts.push("深度思考中…");
  else summaryParts.push("思考与执行过程");
  if (stepCount > 0) {
    summaryParts.push(`${stepCount} 步${totalMs > 0 ? ` · ${fmtStepDuration(totalMs)}` : ""}`);
  }
  if (thinking) {
    summaryParts.push(`${thinking.length} 字`);
  }

  return (
    <div className="mb-2 rounded-lg border border-border/60 bg-background/45 text-xs">
      <button
        type="button"
        onClick={() => setUserExpanded((prev) => !(prev !== null ? prev : defaultOpen))}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
          {(streaming && (!hasContent || runningCount > 0)) && (
            <span className="ai-anim-dot inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
          )}
          <span className="truncate font-medium">{summaryParts.join(" · ")}</span>
        </span>
        <span className="shrink-0 text-[10px] opacity-80">{open ? "收起" : "展开"}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-border/50 px-2.5 py-2">
          {steps && steps.length > 0 && (
            <ul className="space-y-1">
              {steps.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {s.state === "running" ? (
                      <span className="ai-anim-dot inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                    ) : s.state === "error" ? (
                      <span className="font-mono text-destructive">✕</span>
                    ) : (
                      <span className="font-mono text-success">✓</span>
                    )}
                    <span className="font-medium text-foreground">{s.label}</span>
                    {s.target && <span className="truncate text-muted-foreground">({s.target})</span>}
                  </span>
                  {s.durationMs !== undefined && (
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{fmtStepDuration(s.durationMs)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {thinking && (
            <pre
              ref={preRef}
              onScroll={() => {
                const el = preRef.current;
                if (!el) return;
                preFollowRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
              }}
              className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/35 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground"
            >
              {thinking}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function CopyReplyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(t);
  }, [copied]);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* ignore clipboard deny */
    }
  };
  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title="复制本段回答 Markdown"
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
      {copied ? "已复制" : "复制"}
    </button>
  );
}

export function AiMessages({
  msgs,
  loading,
  err,
  info,
  renderReply,
  notice,
  suggestions = [],
  followups = [],
  suggestionStyle = "pills",
  onPick,
  renderReplyActions,
  renderPendingCard,
  onRegenerate,
  onEditResend,
  onContinue,
  onRetry,
  displayText,
  className,
}: AiMessagesProps) {
  const show = displayText ?? ((t: string) => t);
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const programmaticScrollRef = useRef(false);
  const prevLenRef = useRef(msgs.length);
  const NEAR_BOTTOM_PX = 56;
  const [atBottom, setAtBottom] = useState(true);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");

  useEffect(() => {
    if (loading) void preloadMarkdown().catch(() => {});
  }, [loading]);

  useEffect(() => {
    if (msgs.length > prevLenRef.current && msgs[msgs.length - 1]?.role === "user") {
      follow.current = true;
      setAtBottom(true);
    }
    prevLenRef.current = msgs.length;
    const el = ref.current;
    if (!el || !follow.current) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => { programmaticScrollRef.current = false; });
    } else {
      programmaticScrollRef.current = false;
    }
  }, [msgs, loading]);

  useEffect(() => {
    setEditingIdx(null);
  }, [msgs.length]);

  const lastUserIdx = (() => {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.role === "user" && !msgs[i + 1]?.partial) return i;
    }
    return -1;
  })();
  const lastAssistantIdx = (() => {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.role === "assistant" && !msgs[i]?.partial) return i;
    }
    return -1;
  })();

  const showFollowups =
    followups.length > 0 &&
    !loading &&
    !err &&
    msgs.length > 0 &&
    msgs[msgs.length - 1]?.role === "assistant" &&
    !msgs[msgs.length - 1]?.partial;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        onScroll={() => {
          const el = ref.current;
          if (!el || programmaticScrollRef.current) return;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
          setAtBottom((prev) => (prev === follow.current ? prev : follow.current));
        }}
        className={cn("min-h-0 flex-1 space-y-3 overflow-auto p-4 text-sm", className)}
      >
      {msgs.length === 0 && notice && (
        <div data-ai-notice className="ai-anim-fade rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-muted-foreground">
          {notice}
        </div>
      )}
      {msgs.map((m, i) => {
        const isStreamingThis = Boolean(m.partial && loading && i === msgs.length - 1);
        const showProcess = m.role === "assistant" && Boolean(m.thinking || m.steps?.length);
        const doneReply = m.role === "assistant" && Boolean(m.content) && !isStreamingThis;
        const canEditThisUser = m.role === "user" && i === lastUserIdx && !loading && Boolean(onEditResend);
        return (
          <div key={i} className={cn("flex ai-anim-msg", m.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "group max-w-[88%] rounded-2xl px-3 py-2 leading-relaxed",
                m.role === "user" ? "ai-message-user bg-primary/20 text-foreground" : "ai-message-assistant bg-muted/40 text-foreground",
              )}
            >
              {showProcess && (
                <AiProcessAccordion
                  thinking={m.thinking ? show(m.thinking) : undefined}
                  steps={m.steps}
                  streaming={isStreamingThis}
                  hasContent={Boolean(m.content)}
                />
              )}

              {m.role === "assistant" ? (
                <div className="prose prose-sm dark:prose-invert max-w-none break-words text-foreground">
                  {m.content && (
                    isStreamingThis
                      ? <StreamingReply text={show(m.content)} renderReply={renderReply} />
                      : (renderReply ? renderReply(show(m.content)) : <MarkdownView plugins={DEFAULT_MD_PLUGINS} components={noRemoteImages}>{show(m.content)}</MarkdownView>)
                  )}
                  {isStreamingThis && m.content && <span className="ai-stream-cursor" aria-hidden="true" />}
                </div>
              ) : editingIdx === i ? (
                <div className="space-y-2 min-w-[220px]">
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.currentTarget.value)}
                    rows={3}
                    className="w-full resize-y rounded-lg border border-border bg-background/80 px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-primary/60"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingIdx(null)}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    >
                      <X className="h-3 w-3" /> 取消
                    </button>
                    <button
                      type="button"
                      disabled={!editDraft.trim()}
                      onClick={() => {
                        const txt = editDraft.trim();
                        setEditingIdx(null);
                        if (txt) onEditResend?.(i, txt);
                      }}
                      className="rounded bg-primary/20 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/30 disabled:opacity-40"
                    >
                      重发
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <p className="whitespace-pre-wrap break-words">{show(m.content)}</p>
                  {canEditThisUser && (
                    <button
                      type="button"
                      onClick={() => { setEditingIdx(i); setEditDraft(m.content); }}
                      title="编辑并重发这一问"
                      aria-label="编辑并重发"
                      className="mt-0.5 shrink-0 rounded p-0.5 text-muted-foreground opacity-60 transition-opacity hover:text-foreground group-hover:opacity-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              {m.role === "assistant" && m.partial && m.status && (
                <p role="status" className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="ai-anim-dot inline-block h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                  {m.status}
                </p>
              )}

              {m.role === "assistant" && m.truncated && !isStreamingThis && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
                  <span>输出触及单次长度上限，以上正文已保留。</span>
                  {onContinue && (
                    <button
                      type="button"
                      onClick={onContinue}
                      className="rounded border border-warning/40 bg-background/60 px-2 py-0.5 font-medium text-foreground hover:bg-warning/20"
                    >
                      继续生成
                    </button>
                  )}
                </div>
              )}

              {m.role === "assistant" && m.pendingMeta !== undefined && renderPendingCard && renderPendingCard(m.pendingMeta, i)}

              {doneReply && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-border/35 pt-1.5">
                  <CopyReplyButton text={m.content} />
                  {i === lastAssistantIdx && onRegenerate && (
                    <button
                      type="button"
                      onClick={onRegenerate}
                      title="按当前上下文重新生成这一条回答"
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <RotateCcw className="h-3 w-3" /> 重新生成
                    </button>
                  )}
                  {renderReplyActions?.(m.content, msgs[i - 1]?.content ?? "")}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {loading && !(msgs.length > 0 && msgs[msgs.length - 1]!.role === "assistant" && msgs[msgs.length - 1]!.content) && <AiWaiting />}
      {info && <p role="status" className="ai-anim-fade rounded-lg border border-border bg-muted/20 p-2 text-xs text-muted-foreground">{info}</p>}
      {err && (
        <div role="alert" className="ai-anim-fade flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {err}
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded border border-destructive/40 px-2 py-0.5 text-[11px] font-medium hover:bg-destructive/15"
            >
              <RotateCcw className="h-3 w-3" /> 重试
            </button>
          )}
        </div>
      )}
      {msgs.length === 0 && suggestions.length > 0 && (
        <div
          className={cn(
            "ai-anim-fade pt-1",
            suggestionStyle === "tasks" ? "grid gap-2 sm:grid-cols-2" : "flex flex-wrap gap-1.5",
          )}
        >
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onPick?.(s)}
              className={cn(
                "border border-border bg-muted/35 text-xs transition-colors hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary",
                suggestionStyle === "tasks" ? "rounded-xl px-3 py-2.5 text-left leading-5" : "rounded-full px-2.5 py-1",
              )}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {showFollowups && (
        <div className="ai-anim-fade flex flex-wrap items-center gap-1.5 pt-1">
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Sparkles className="h-3 w-3 text-primary" /> 继续追问：
          </span>
          {followups.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onPick?.(s)}
              className="rounded-full border border-border bg-muted/30 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      </div>
      {!atBottom && msgs.length > 0 && (
        <button
          type="button"
          aria-label="回到底部"
          onClick={() => {
            const el = ref.current;
            follow.current = true;
            setAtBottom(true);
            el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
          }}
          className="absolute bottom-3 right-4 z-10 inline-flex items-center gap-1 rounded-full border border-border/80 bg-background/90 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-md backdrop-blur-sm transition-colors hover:border-primary/50 hover:text-primary"
        >
          <ChevronDown className="h-3.5 w-3.5" />
          回到底部
        </button>
      )}
    </div>
  );
}

/** Wall-clock waiting only: do not infer model activity or invent completion percentages. */
export function AiWaiting() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="ai-anim-fade text-xs text-muted-foreground">
      <p className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1 py-1" aria-hidden="true">
          <span className="ai-anim-dot h-1.5 w-1.5 rounded-full bg-current" />
          <span className="ai-anim-dot h-1.5 w-1.5 rounded-full bg-current" />
          <span className="ai-anim-dot h-1.5 w-1.5 rounded-full bg-current" />
        </span>
        等待回答<span aria-live="off"> · 已等待 {seconds} 秒</span>
      </p>
      {seconds >= 20 && <p role="status" className="mt-1">尚未收到回答。耗时取决于模型与工具调用，可停止等待后缩小问题范围。</p>}
    </div>
  );
}

/** 输入条：外壳共用（Enter 发送、Shift+Enter 换行） */
export function AiComposer({
  placeholder,
  disabled,
  onSend,
  onStop,
  highlighted = false,
  value,
  onValueChange,
  modes,
  modeId,
  onModeChange,
  models,
  modelId,
  onModelChange,
}: {
  placeholder: string;
  disabled: boolean;
  onSend: (text: string) => void;
  onStop?: () => void;
  highlighted?: boolean;
  /** 传 value 时变成受控输入；首页用它把任务模板先填进来，而不是点击即发送。 */
  value?: string;
  onValueChange?: (text: string) => void;
  modes?: AiModeOption[];
  modeId?: string;
  onModeChange?: (id: string) => void;
  models?: AiModelOption[];
  modelId?: string;
  onModelChange?: (id: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 「深度思考」开关(2026-11-14):默认开;全站共用一份偏好,发送链路在发请求时读取。
  const [thinking, setThinking] = useState<ThinkingPref>(() => readThinkingPref());
  const toggleThinking = () => {
    const next: ThinkingPref = thinking === "on" ? "off" : "on";
    setThinking(next);
    writeThinkingPref(next);
  };
  const fire = () => {
    const v = value ?? ref.current?.value ?? "";
    if (!v.trim() || disabled) return;
    onSend(v);
    if (value !== undefined) onValueChange?.("");
    else if (ref.current) ref.current.value = "";
  };
  return (
    <div
      className={cn(
        "ai-composer border-t p-3",
        highlighted ? "border-warning/30 bg-warning/[0.035]" : "border-border/60",
      )}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={thinking === "on"}
            onClick={toggleThinking}
            title="深度思考：回答更审慎但更慢；关闭后首字更快，来源甄别能力减弱"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
              thinking === "on"
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border bg-muted/35 text-muted-foreground hover:text-foreground",
            )}
          >
            <span aria-hidden="true" className={cn("inline-block h-1.5 w-1.5 rounded-full", thinking === "on" ? "bg-primary" : "bg-muted-foreground/50")} />
            深度思考 {thinking === "on" ? "开" : "关"}
          </button>
          {models && models.length > 1 && onModelChange && (
            <select
              aria-label="选择模型"
              value={modelId ?? ""}
              onChange={(e) => onModelChange(e.currentTarget.value)}
              className="rounded-full border border-border bg-muted/35 px-2.5 py-1 text-[11px] text-foreground outline-none hover:border-primary/40 focus:border-primary/50"
            >
              {models.map((m) => (
                <option key={m.id} value={m.id} disabled={m.locked}>
                  {m.label}{m.tier === "deep" ? "（深度）" : ""}{m.locked ? " [需登录]" : ""}
                </option>
              ))}
            </select>
          )}
        </div>
        <span className="truncate text-[11px] text-muted-foreground">
          {thinking === "on" ? "推理更审慎，耗时更长" : "首字更快，来源甄别减弱"}
        </span>
      </div>
      {modes && modes.length > 0 && onModeChange && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onModeChange(m.id)}
              title={m.hint}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                modeId === m.id
                  ? "border-primary/50 bg-primary/15 font-medium text-primary"
                  : "border-border/80 bg-muted/25 text-muted-foreground hover:text-foreground",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={ref}
          name="message"
          aria-label={placeholder}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              fire();
            }
          }}
          rows={value ? Math.min(8, value.split("\n").length) : highlighted ? 2 : 1}
          value={value}
          onChange={(e) => onValueChange?.(e.currentTarget.value)}
          placeholder={placeholder}
          className={cn(
            "ai-input min-w-0 flex-1 resize-none rounded-lg border px-3 py-2 text-sm outline-none transition-colors",
            highlighted
              ? "border-warning/45 bg-warning/[0.075] placeholder:text-muted-foreground focus:border-warning/70 focus:bg-warning/[0.11]"
              : "border-border bg-background/55 focus:border-primary/50 focus:bg-background/75",
          )}
        />
        {onStop ? (
          <button
            type="button"
            onClick={onStop}
            className="ai-send shrink-0 rounded-lg border border-primary/40 px-3 py-2 text-primary hover:bg-primary/15"
          >
            停止
          </button>
        ) : (
          <button
            type="button"
            onClick={fire}
            disabled={disabled}
            className="ai-send shrink-0 rounded-lg bg-primary/15 px-3 py-2 text-primary hover:bg-primary/25 disabled:opacity-40"
          >
            发送
          </button>
        )}
      </div>
      {onStop && <p className="mt-2 text-[11px] text-muted-foreground">可先写下一问，当前回答结束后手动发送；草稿不会自动提交。</p>}
    </div>
  );
}
