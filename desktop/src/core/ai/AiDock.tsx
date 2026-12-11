/**
 * 固定在右上角的 AI 入口 —— **每一页都有**，点开就聊这一页。
 *
 * 🔴 这是 Core：它不认识任何行业。文案、免责声明、回答下面挂什么按钮、怎么连后端，
 *    全部由垂类通过 props 注入。换个行业只换注入的那一份。
 */
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Maximize2, Minimize2, Sparkles, Trash2, X } from "lucide-react";

import { cn } from "../lib/cn";
import { AiComposer, AiMessages, type AiModelOption, type AiModeOption } from "./AiMessages";
import { draftFor, useAiDraftInbox, useAiWired, useCurrentAiPage } from "./pageContext";
import { type AiMsg, type AiSend, useAiChat } from "./useAiChat";

export interface AiDockCopy {
  trigger: string;
  panel: string;
  placeholder: string;
  notice: string;
  runtime?: string;
  suggestions?: string[];
}

export interface AiDockProps {
  send: AiSend;
  configured: boolean;
  copy: AiDockCopy;
  renderReplyActions?: (reply: string, question: string) => ReactNode;
  renderReply?: (reply: string) => ReactNode;
  renderPendingCard?: (meta: unknown, msgIndex: number, patchMeta: (updater: (prev: unknown) => unknown) => void) => ReactNode;
  renderSetup?: () => ReactNode;
  displayText?: (text: string) => string;
  modes?: AiModeOption[];
  modeId?: string;
  onModeChange?: (id: string) => void;
  models?: AiModelOption[];
  modelId?: string;
  onModelChange?: (id: string) => void;
  followupsFor?: (msgs: AiMsg[], pageTitle?: string) => string[];
  onExport?: (msgs: AiMsg[], title: string) => void;
}

const TRIGGER_GAP = 12;

export function AiDock({
  send,
  configured,
  copy,
  renderReplyActions,
  renderReply,
  renderPendingCard,
  renderSetup,
  displayText,
  modes,
  modeId,
  onModeChange,
  models,
  modelId,
  onModelChange,
  followupsFor,
  onExport,
}: AiDockProps) {
  const wired = useAiWired();
  const page = useCurrentAiPage();
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const root = document.documentElement;
    const apply = () => root.style.setProperty("--ai-trigger-space", `${Math.ceil(el.getBoundingClientRect().width) + TRIGGER_GAP}px`);
    apply();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(el);
    return () => { ro?.disconnect(); root.style.removeProperty("--ai-trigger-space"); };
  }, []);

  const chat = useAiChat(page?.key ?? "", send);
  const pageKey = page?.key ?? "";
  const [input, setInput] = useState({ key: "", text: "" });
  const text = input.key === pageKey ? input.text : "";
  const setText = useCallback((t: string) => setInput({ key: pageKey, text: t }), [pageKey]);

  const [draft, takeDraft] = useAiDraftInbox();
  useEffect(() => {
    if (!draft) return;
    takeDraft(draft.seq);
    const t = draftFor(draft, pageKey);
    if (t === null) return;
    setInput({ key: pageKey, text: t });
    setOpen(true);
  }, [draft, pageKey, takeDraft]);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  // 全局快捷键 Cmd+J / Ctrl+J 及命令面板自定义事件切换当前页助手抽屉
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        if (!page) return;
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const onCustomToggle = () => {
      if (page) setOpen((v) => !v);
    };
    window.addEventListener("keydown", onShortcut);
    window.addEventListener("vr-ai-dock-toggle", onCustomToggle);
    return () => {
      window.removeEventListener("keydown", onShortcut);
      window.removeEventListener("vr-ai-dock-toggle", onCustomToggle);
    };
  }, [page]);

  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  const decorate = (q: string) => {
    if (!page) return q;
    const body = page.context
      ? page.context
      : "（这一页的数据还没取到 / 是空的。请如实说明看不到本页数据，不要凭一般知识作答。）";
    return `【当前页面：${page.title}】\n${body}\n\n【问题】\n${q}`;
  };

  const followups = followupsFor ? followupsFor(chat.msgs, page?.title) : [];

  return (
    <>
      <button
        ref={triggerRef}
        onClick={() => setOpen(true)}
        disabled={!page}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          !wired ? "AI 入口没接上（AiPageProvider 未挂载）"
            : page ? `${copy.trigger} · ${page.title}${page.context ? "" : "（本页数据还没取到）"}（⌘J / Ctrl+J）`
            : "这一页还没有可聊的内容"
        }
        className={cn(
          "ai-chat-trigger fixed right-4 top-2 z-40 inline-flex h-7 items-center gap-1.5 rounded-md px-3",
          "text-[12.5px] font-medium transition-colors",
          !page && "cursor-not-allowed",
        )}
      >
        <Sparkles className="h-3.5 w-3.5" />
        {copy.trigger}
      </button>

      {open && page && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="ai-anim-fade absolute inset-0 bg-black/50" onClick={close} aria-hidden="true" />
          <aside
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${copy.panel} · ${page.title}`}
            tabIndex={-1}
            className={cn(
              "ai-anim-panel-right ai-surface relative m-3 flex w-full flex-col rounded-2xl overflow-hidden transition-[max-width]",
              wide ? "max-w-2xl" : "max-w-md",
            )}
          >
            <div className="ai-surface-header flex items-center justify-between gap-2 border-b border-border/60 p-4">
              <div className="min-w-0">
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                  <Sparkles className="h-4 w-4 shrink-0 text-primary" />
                  <span className="truncate">{copy.panel} · {page.title}</span>
                </span>
                {copy.runtime && (
                  <span data-agent-runtime className="mt-1 flex items-center gap-1.5 pl-6 text-[10px] font-medium tracking-wide text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-success shadow-[0_0_7px_hsl(var(--success)/0.65)]" />
                    {copy.runtime}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {chat.msgs.length > 0 && onExport && (
                  <button
                    type="button"
                    onClick={() => onExport(chat.msgs, page.title)}
                    title="导出本页对话为 Markdown"
                    aria-label="导出本页对话"
                    className="rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setWide((v) => !v)}
                  title={wide ? "收窄侧栏" : "宽屏查看"}
                  aria-label={wide ? "收窄侧栏" : "宽屏查看"}
                  className="hidden rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground sm:inline-flex"
                >
                  {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
                {chat.msgs.length > 0 && (
                  <button
                    onClick={chat.clear}
                    title="清空本页对话"
                    aria-label="清空本页对话"
                    className="rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button onClick={close} aria-label="关闭" className="rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {!configured ? (
              <div className="flex-1 space-y-4 overflow-auto p-4 text-sm">
                <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-muted-foreground">
                  {copy.notice}
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">将随提问发给 AI 的本页内容：</p>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {displayText ? displayText(page.context) : page.context}
                  </pre>
                </div>
                {renderSetup?.()}
              </div>
            ) : (
              <>
                <AiMessages
                  msgs={chat.msgs}
                  loading={chat.loading}
                  err={chat.err}
                  info={chat.info}
                  renderReply={renderReply}
                  notice={copy.notice}
                  suggestions={page.suggestions?.length ? page.suggestions : copy.suggestions}
                  followups={followups}
                  suggestionStyle="tasks"
                  onPick={(x) => void chat.submit(x, decorate)}
                  renderReplyActions={renderReplyActions}
                  renderPendingCard={
                    renderPendingCard
                      ? (meta, idx) => renderPendingCard(meta, idx, (up) => chat.patchPendingMeta(idx, up))
                      : undefined
                  }
                  onRegenerate={() => void chat.regenerate(decorate)}
                  onEditResend={(idx, next) => void chat.editAndResend(idx, next, decorate)}
                  onContinue={() => void chat.continueLast(decorate)}
                  onRetry={chat.retryLast ?? undefined}
                  displayText={displayText}
                />
                <AiComposer
                  placeholder={copy.placeholder}
                  value={text}
                  onValueChange={setText}
                  disabled={chat.loading}
                  onStop={chat.loading ? chat.abort : undefined}
                  onSend={(t) => void chat.submit(t, decorate)}
                  modes={modes}
                  modeId={modeId}
                  onModeChange={onModeChange}
                  models={models}
                  modelId={modelId}
                  onModelChange={onModelChange}
                />
              </>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
