import { useState } from "react";
import { Loader2, Star } from "lucide-react";
import { addWatch, removeWatch } from "@/lib/watchlist";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { cn } from "@/lib/utils";
import { useWatchCodes } from "@/hooks/useWatchCodes";
import { isSignedInRole, useAuth } from "@/lib/auth";

/**
 * 统一的「加自选 / 已自选」开关：个股深挖、多空辩论等任何展示单只股票的地方都用它。
 * 点一下加，再点一下移除；写台账失败就在按钮下方说明，不静默改变本地状态。
 */
export function WatchStar({
  symbol,
  showLabel = true,
  className,
}: {
  symbol: string;
  showLabel?: boolean;
  className?: string;
}) {
  const auth = useAuth();
  const codes = useWatchCodes();
  const code = normalizeMarketSymbol(symbol) ?? "";
  const inWatch = !!code && codes.includes(code);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const toggle = async () => {
    if (!code || busy) return;
    setBusy(true);
    setErr("");
    try {
      if (inWatch) await removeWatch(code);
      else await addWatch(code);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // 自选是部署者台账：访客不显示一个点了必然 403 的按钮
  if (!code || (auth.ready && !isSignedInRole(auth.role))) return null;
  return (
    <span className={cn("inline-flex flex-col items-start", className)}>
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={inWatch}
        title={inWatch ? `从自选移除 ${code}` : `把 ${code} 加进自选`}
        className={cn(
          "inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-xs transition-colors disabled:opacity-60",
          inWatch ? "border-primary/50 bg-primary/10 text-primary" : "text-muted-foreground hover:text-primary",
        )}
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Star className={cn("h-3 w-3", inWatch && "fill-current")} />}
        {showLabel && (busy ? "保存中…" : inWatch ? "已自选" : "加自选")}
      </button>
      {err && <span role="alert" className="mt-1 text-[10px] leading-4 text-destructive">没保存上：{err}</span>}
    </span>
  );
}
