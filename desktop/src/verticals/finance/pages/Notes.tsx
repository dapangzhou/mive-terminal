import { useRef, useState } from "react";
import { Trash2, ChevronDown, ChevronRight, NotebookPen, ScanSearch, Save } from "lucide-react";
import { MarkdownView } from "../../../core/ai/MarkdownView";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { EmptyState } from "@/components/ui/EmptyState";
import { useUrlParam } from "@/hooks/useUrlState";
import { loadNotes, deleteNote, clearNotes, addNote, type Note } from "@/lib/notes";
import { reflectStream } from "@/lib/agents";
import { ApiError } from "@/lib/api";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { AuditCard } from "@/components/AuditCard";
import { cnMonthDayClock } from "@/lib/time";
import { OwnerDataNotice } from "@/components/ui/OwnerDataNotice";

const KIND_COLOR: Record<string, string> = {
  复盘: "bg-primary/15 text-primary",
  今日要点: "bg-warning/15 text-warning",
  问AI: "bg-success/15 text-success",
  "问 Agent": "bg-success/15 text-success",
  多空辩论: "bg-sky-500/15 text-sky-400",
  反思审计: "bg-violet-500/15 text-violet-400",
};

export function Notes() {
  // 隐私模式：存下来的对话里自己的金额和股数同样显示成 ••••（记录本身不改）
  const { on: hide } = usePrivacyMode();
  const shown = (text: string) => (hide ? maskPrivateText(text) : text);
  const [notes, setNotes] = useState<Note[]>(loadNotes);
  // 展开哪一条写进地址（?note=id），刷新、后退都还在
  const [openId, setOpenId] = useUrlParam("note", { replace: false });
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Note | null>(null);
  const [clearing, setClearing] = useState(false);
  // 反思：对某条记录做推理审计。只保留「当前这条」的结果，避免一堆长文同时挂在页面上。
  const [reflectId, setReflectId] = useState<string | null>(null);
  const [reflectText, setReflectText] = useState("");
  const [reflectErr, setReflectErr] = useState("");
  const [opErr, setOpErr] = useState("");   // 删除 / 清空失败的原因(不再静默吞掉)
  const [reflecting, setReflecting] = useState(false);
  const [reflectSaved, setReflectSaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  async function runReflect(n: Note) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setReflectId(n.id); setReflectText(""); setReflectErr(""); setReflectSaved(false); setReflecting(true);
    try {
      await reflectStream(n.content, n.title, {
        onDelta: (t) => setReflectText((s) => s + t),
        onError: setReflectErr,
      }, ctrl.signal);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setReflectErr(e instanceof ApiError ? e.message : String(e));
      }
    } finally {
      setReflecting(false);
    }
  }

  // 存成功了才置"已保存" —— 写失败还显示成功等于骗自己
  async function saveReflection(n: Note) {
    try {
      setNotes(await addNote("反思审计", `反思 · ${n.title}`, reflectText));
      setReflectSaved(true);
    } catch (e) {
      setReflectErr(e instanceof ApiError ? e.message : String(e));
    }
  }

  const fmt = (ts: number) => cnMonthDayClock(ts);

  const doClear = async () => {
    setClearing(true);
    setOpErr("");
    try { await clearNotes(); } catch (e) { setOpErr(e instanceof Error ? e.message : String(e)); } finally {
      setNotes(loadNotes());
      setClearing(false);
      setConfirmClear(false);
    }
  };

  const doDelete = async () => {
    const n = confirmDelete;
    if (!n) return;
    setOpErr("");
    if (openId === n.id) setOpenId(null);
    try { setNotes(await deleteNote(n.id)); } catch (e) {
      setNotes(loadNotes());
      setOpErr(e instanceof Error ? e.message : String(e));
    } finally {
      setConfirmDelete(null);
    }
  };

  useAiPage({
    key: "notes",
    title: "研究记录",
    context: notes.length
      ? `研究记录（本地，共 ${notes.length} 条）：\n` +
        notes.slice(0, 40).map((n) => `- [${n.kind}] ${n.title}`).join("\n")
      : "研究记录：还没有攒下任何一条。",
    suggestions: ["帮我把这些记录归个类", "我最近在关注什么", "哪些结论该复查了"],
  });

  return (
    <div>
      <PageHeader
        title="研究记录"
        subtitle="把 Agent 复盘 / 要点 / 问答沉淀下来，随时回看。"
        actions={notes.length > 0 && (
          <button onClick={() => setConfirmClear(true)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:text-destructive">
            <Trash2 className="h-4 w-4" /> 清空
          </button>
        )}
      />

      {/* 公开部署没有登录:自选/持仓/研报/记录/提醒都是部署者的台账,如实标注(2026-10-16 负责人决策:维持公开) */}
      <OwnerDataNotice what="研究记录" />

      {notes.length === 0 ? (
        <GlassCard>
          <EmptyState icon={NotebookPen}>
            还没有记录。在「每日复盘」「资讯雷达」或「问 Agent」里点 <b className="text-foreground">「存入沉淀」</b> 保存分析结果。
          </EmptyState>
        </GlassCard>
      ) : (
        <>
        {opErr && <ErrorBanner>操作失败：{opErr}</ErrorBanner>}

        <div className="space-y-2">
          {notes.map((n) => {
            const open = openId === n.id;
            return (
              <GlassCard key={n.id} className="!p-0 overflow-hidden">
                <div className="flex items-center gap-2 px-4 py-3">
                  <button onClick={() => setOpenId(open ? null : n.id)} className="flex flex-1 items-center gap-2 text-left">
                    {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${KIND_COLOR[n.kind] || "bg-muted/50 text-muted-foreground"}`}>{n.kind}</span>
                    <span className="flex-1 truncate text-sm font-medium">{shown(n.title)}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{fmt(n.ts)}</span>
                  </button>
                  <button onClick={() => setConfirmDelete(n)} className="shrink-0 text-muted-foreground hover:text-destructive" title="删除">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                {open && (
                  <div className="border-t border-border/40 px-4 py-3">
                    <div className="prose prose-sm dark:prose-invert max-w-none text-foreground">
                      <MarkdownView components={noRemoteImages}>{shown(n.content)}</MarkdownView>
                    </div>

                    <div className="mt-3 flex items-center gap-2 border-t border-border/40 pt-3">
                      <button onClick={() => runReflect(n)} disabled={reflecting}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
                        <ScanSearch className="h-3.5 w-3.5" />
                        {reflecting && reflectId === n.id ? "审计中…" : "反思审计"}
                      </button>
                      <span className="text-[11px] text-muted-foreground">
                        让 Agent 回头审这段推理：哪些有数据撑着、哪些是脑补、最脆弱的一环在哪
                      </span>
                    </div>

                    {reflectId === n.id && (reflectText || reflectErr) && (
                      <div className="mt-3 rounded-lg border border-violet-500/30 bg-violet-500/[0.05] p-3">
                        {reflectErr ? (
                          <p className="text-xs text-destructive">{reflectErr}</p>
                        ) : (
                          <>
                            <div className="prose prose-sm dark:prose-invert max-w-none text-foreground">
                              <MarkdownView components={noRemoteImages}>{shown(reflectText)}</MarkdownView>
                            </div>
                            {!reflecting && (
                              <button onClick={() => saveReflection(n)} disabled={reflectSaved}
                                className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50">
                                <Save className="h-3 w-3" /> {reflectSaved ? "已存为新记录" : "把审计结果存为新记录"}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </GlassCard>
            );
          })}
        </div>
        </>
      )}

      <ConfirmDialog
        open={confirmClear}
        title="清空所有研究记录？"
        description={`共 ${notes.length} 条，删除后不可恢复。`}
        confirmLabel="清空"
        busy={clearing}
        onCancel={() => { if (!clearing) setConfirmClear(false); }}
        onConfirm={() => void doClear()}
      />
      <ConfirmDialog
        open={!!confirmDelete}
        title="删除这条研究记录？"
        description={confirmDelete ? `「${confirmDelete.title}」删除后不可恢复。` : null}
        confirmLabel="删除"
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => void doDelete()}
      />

      <AuditCard />

      <Disclaimer />
    </div>
  );
}
