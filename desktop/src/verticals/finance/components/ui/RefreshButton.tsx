import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 全站统一的刷新按钮：同一个图标、同一套“刷新 / 刷新中…”文案、同样的禁用与旋转。
 * 页面级放页头，卡片级放卡片标题行；只改数据和状态，不另起一套样式。
 */
export function RefreshButton({
  onClick,
  loading = false,
  label = "刷新",
  busyLabel = "刷新中…",
  title,
  disabled = false,
  compact = false,
  variant = "outline",
  className,
}: {
  onClick: () => void;
  loading?: boolean;
  label?: string;
  busyLabel?: string;
  title?: string;
  disabled?: boolean;
  compact?: boolean;
  variant?: "outline" | "ghost" | "primary";
  className?: string;
}) {
  const text = loading ? busyLabel : label;
  const base = "inline-flex items-center gap-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  const look = variant === "primary"
    ? "rounded-lg bg-primary/15 px-3 py-1.5 font-medium text-primary shadow-glow hover:bg-primary/25"
    : variant === "ghost"
      ? "text-muted-foreground hover:text-primary"
      : "rounded-lg border border-border/60 px-2.5 py-1 text-muted-foreground hover:text-foreground";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      title={title ?? (loading ? busyLabel : label)}
      aria-label={compact ? text : undefined}
      className={cn(base, look, compact && "justify-center p-1", className)}
    >
      <RefreshCw className={cn("h-3.5 w-3.5 shrink-0", loading && "animate-spin")} aria-hidden />
      {compact ? <span className="sr-only">{text}</span> : text}
    </button>
  );
}
