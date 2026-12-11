import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Boxes, RefreshCw, Sparkles } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, ApiError } from "@/lib/backend";
import { cnDateTime } from "@/lib/time";
import { useAiDraft } from "../../../core/ai/pageContext";
import { commodityAiPrompt, parseCommoditySnapshot, type CommoditySnapshot } from "@/lib/commodityChain";
import { cn } from "@/lib/utils";

const tone = (v: number | null) =>
  v == null || v === 0 ? "text-muted-foreground" : v > 0 ? "text-danger" : "text-success";

const fmtSignedPct = (v: number | null) =>
  v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;

const fmtNum = (v: number | null) =>
  v == null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

export function CommodityChainCard({ onContextSummary }: { onContextSummary?: (summary: string) => void } = {}) {
  const putDraft = useAiDraft();
  const [snap, setSnap] = useState<CommoditySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (forceRefresh: boolean) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const [chainRes, commRes] = await Promise.allSettled([
        backend.fetch("cn_futures_chain", { refresh: forceRefresh, archive: !forceRefresh }),
        backend.fetch("cn_commodity_futures", { refresh: forceRefresh, archive: !forceRefresh }),
      ]);
      const chainEnv = chainRes.status === "fulfilled" ? chainRes.value.envelope : null;
      const commEnv = commRes.status === "fulfilled" ? commRes.value.envelope : null;
      const parsed = parseCommoditySnapshot(chainEnv, commEnv);
      setSnap(parsed);
      if (parsed.items.length > 0 && onContextSummary) {
        const lines = parsed.items.slice(0, 6).map((r) =>
          `${r.name}(${r.code}):主力${r.mainClose ?? "—"}${r.changePct != null ? `(${r.changePct > 0 ? "+" : ""}${r.changePct.toFixed(2)}%)` : ""}`
          + (r.basisRate != null ? `,基差率${r.basisRate > 0 ? "+" : ""}${r.basisRate.toFixed(2)}%` : "")
          + (r.receiptAmount != null ? `,仓单${r.receiptAmount}吨` : ""),
        );
        onContextSummary(`上游有色期货与仓单快照(${parsed.tradeDate || "最新"}):\n` + lines.join("\n"));
      }
      if (!chainEnv && !commEnv) {
        const firstErr =
          chainRes.status === "rejected"
            ? chainRes.reason
            : commRes.status === "rejected"
              ? commRes.reason
              : null;
        setError(firstErr instanceof ApiError || firstErr instanceof Error ? firstErr.message : "商品期货数据暂时不可达");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onContextSummary]);

  useEffect(() => {
    void load(false);
  }, [load]);

  const items = snap?.items ?? [];

  return (
    <GlassCard className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Boxes className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">上游有色期货 · 基差与注册仓单</h3>
          {snap?.tradeDate && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {snap.tradeDate}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {putDraft && items.length > 0 && (
            <button
              type="button"
              onClick={() => putDraft(commodityAiPrompt(items, snap?.tradeDate ?? ""))}
              className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20"
            >
              <Sparkles className="h-3.5 w-3.5" /> AI 解读供需与基差
            </button>
          )}
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", (loading || refreshing) && "animate-spin")} />
            {refreshing ? "刷新中…" : "刷新数据"}
          </button>
          <Link
            to="/signals/chain-futures"
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            完整产业链期货 <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {error && items.length === 0 ? (
        <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-4 text-xs text-muted-foreground">
          {error}（可点击右上角「刷新数据」重取，或前往「产业信号 → 产业链期货」查看）
        </p>
      ) : loading && !snap ? (
        <p className="py-6 text-center text-xs text-muted-foreground">正在加载有色与关键资源主力合约、基差与仓单快照…</p>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">暂无有色商品快照，点击右上角「刷新数据」拉取最新收盘。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[660px] text-xs">
            <thead>
              <tr className="border-b border-border/60 text-left text-muted-foreground">
                <th className="py-1.5 pr-2 font-medium">品种</th>
                <th className="py-1.5 pr-2 text-right font-medium">主力收盘</th>
                <th className="py-1.5 pr-2 text-right font-medium">日涨跌</th>
                <th className="py-1.5 pr-2 text-right font-medium">约30日</th>
                <th className="py-1.5 pr-2 text-right font-medium">现货基准</th>
                <th className="py-1.5 pr-2 text-right font-medium">基差率</th>
                <th className="py-1.5 pr-2 text-right font-medium">注册仓单(吨)</th>
                <th className="py-1.5 text-right font-medium">净持仓(手)</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.code} className="border-b border-border/30 last:border-0">
                  <td className="py-2 pr-2 font-medium">
                    <span>{r.name}</span>
                    <span className="ml-1 font-mono text-[11px] text-muted-foreground">{r.code}</span>
                  </td>
                  <td className="py-2 pr-2 text-right font-mono tabular-nums">{fmtNum(r.mainClose)}</td>
                  <td className={cn("py-2 pr-2 text-right font-mono tabular-nums", tone(r.changePct))}>
                    {fmtSignedPct(r.changePct)}
                  </td>
                  <td className={cn("py-2 pr-2 text-right font-mono tabular-nums", tone(r.chg30Pct))}>
                    {fmtSignedPct(r.chg30Pct)}
                  </td>
                  <td className="py-2 pr-2 text-right font-mono tabular-nums">
                    {fmtNum(r.spotPrice)}
                    {r.spotSite && <span className="ml-1 text-[10px] text-muted-foreground">{r.spotSite}</span>}
                  </td>
                  <td className={cn("py-2 pr-2 text-right font-mono tabular-nums", tone(r.basisRate))}>
                    {fmtSignedPct(r.basisRate)}
                  </td>
                  <td className="py-2 pr-2 text-right font-mono tabular-nums">{fmtNum(r.receiptAmount)}</td>
                  <td className={cn("py-2 text-right font-mono tabular-nums", tone(r.netPosition))}>
                    {fmtNum(r.netPosition)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-2 text-[11px] text-muted-foreground">
        基差 = 现货基准价 − 主力收盘（正数代表现货升水 / 期货贴水）；仓单为交易所可交割注册仓单，非全社会总库存。
        {snap?.fetchedAt ? ` 最近快照：${cnDateTime(snap.fetchedAt)}` : ""}
      </p>
    </GlassCard>
  );
}
