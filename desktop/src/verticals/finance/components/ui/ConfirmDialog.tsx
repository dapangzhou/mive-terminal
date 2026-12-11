import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 全站统一的二次确认框。危险操作一律走这里，不再混用 window.confirm 和一次性自绘弹层：
 * 同样的标题层级、同样的“取消 / 确认”顺序、同样的 Escape 与遮罩关闭行为。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  busyLabel = "处理中…",
  busy = false,
  tone = "danger",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  busyLabel?: string;
  busy?: boolean;
  tone?: "danger" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
      onMouseDown={(e) => { if (e.target === ref.current && !busy) onCancel(); }}
      className="w-[min(26rem,92vw)] rounded-xl border border-border bg-background p-5 text-foreground backdrop:bg-black/60"
    >
      {open && (
        <>
          <h2 id={titleId} className="text-base font-semibold">{title}</h2>
          {description && <div id={descId} className="mt-2 text-sm leading-6 text-muted-foreground">{description}</div>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={onCancel} disabled={busy}
              className="rounded-lg border border-border/70 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">
              {cancelLabel}
            </button>
            <button type="button" autoFocus onClick={onConfirm} disabled={busy}
              className={cn("rounded-lg px-3 py-1.5 text-sm disabled:opacity-50",
                tone === "danger"
                  ? "bg-destructive/15 text-destructive hover:bg-destructive/25"
                  : "bg-primary/15 text-primary hover:bg-primary/25")}>
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
