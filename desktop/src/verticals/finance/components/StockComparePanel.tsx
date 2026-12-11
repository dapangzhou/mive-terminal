import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, GitCompareArrows, Loader2, Sparkles, X } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { api, type Quote } from "@/lib/api";
import { pctValue } from "@/lib/pct";
import { useAiDraft } from "../../../core/ai/pageContext";
import {
  COMPARE_MAX,
  buildCompareAiPrompt,
  compareExtremes,
  type CompareStockRow,
} from "@/lib/stockCompare";
import { cn } from "@/lib/utils";

interface Props {
  symbols: string[];
  seedQuotes?: Record<string, Partial<CompareStockRow> & Partial<Quote>>;
  onRemove: (symbol: string) => void;
  onClear: () => void;
  onContextSummary?: (summary: string) => void;
  className?: string;
}

const pctTone = (v: number | null) =>
  v == null || v === 0 ? "text-muted-foreground" : v > 0 ? "text-danger" : "text-success";

const fmtNum = (v: number | null, digits = 2) =>
  v == null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: digits });

export function StockComparePanel({ symbols, seedQuotes, onRemove, onClear, onContextSummary, className }: Props) {
  const putDraft = useAiDraft();
  const [fetched, setFetched] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [expanded, setExpanded] = useState(true);

  const missing = useMemo(() => {
    return symbols.filter((s) => {
      const seed = seedQuotes?.[s];
      const f = fetched[s];
      const hasPrice = seed?.price !== undefined || f?.price !== undefined;
      const hasPe = seed?.pe_ttm !== undefined || f?.pe_ttm !== undefined;
      return !hasPrice && !hasPe;
    });
  }, [symbols, seedQuotes, fetched]);

  useEffect(() => {
    if (missing.length === 0) return;
    let cancelled = false;
    setLoading(true);
    setErr("");
    api
      .quote(missing.join(","), false)
      .then((res) => {
        if (!cancelled) setFetched((prev) => ({ ...prev, ...res }));
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : "对比行情拉取失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [missing]);

  const rows = useMemo<CompareStockRow[]>(() => {
    return symbols.map((sym) => {
      const s = seedQuotes?.[sym];
      const f = fetched[sym];
      return {
        symbol: sym,
        name: s?.name || f?.name || sym,
        currency: s?.currency ?? f?.currency ?? "",
        price: s?.price ?? f?.price ?? null,
        change_pct: s?.change_pct ?? f?.change_pct ?? null,
        pe_ttm: s?.pe_ttm ?? f?.pe_ttm ?? null,
        pb: s?.pb ?? f?.pb ?? null,
        pe_mrq: s?.pe_mrq ?? f?.pe_mrq ?? null,
        ps_ttm: s?.ps_ttm ?? f?.ps_ttm ?? null,
        pcf_ttm: s?.pcf_ttm ?? f?.pcf_ttm ?? null,
        turnover_pct: s?.turnover_pct ?? f?.turnover_pct ?? null,
        mcap_yi: s?.mcap_yi ?? f?.mcap_yi ?? null,
      };
    });
  }, [symbols, seedQuotes, fetched]);

  const extremes = useMemo(() => compareExtremes(rows), [rows]);

  useEffect(() => {
    if (!onContextSummary) return;
    if (rows.length < 2) {
      onContextSummary("");
      return;
    }
    const summary = rows
      .map((r) => `${r.name || r.symbol}(${r.symbol}):现价${r.price ?? "—"} PE(TTM)${r.pe_ttm ?? "—"} PB${r.pb ?? "—"} 市值${r.mcap_yi ?? "—"}亿`)
      .join("；");
    onContextSummary(`当前横向对比池(${rows.length}只)：${summary}`);
  }, [rows, onContextSummary]);

  if (symbols.length === 0) return null;

  const metrics: {
    key: string;
    label: string;
    highlightSym?: string | null;
    render: (r: CompareStockRow) => string;
    toneFn?: (r: CompareStockRow) => string;
  }[] = [
    { key: "price", label: "现价", render: (r) => `${fmtNum(r.price)}${r.currency ? ` ${r.currency}` : ""}` },
    {
      key: "chg",
      label: "涨跌幅",
      highlightSym: extremes.bestChangeSymbol,
      render: (r) => (r.change_pct == null ? "—" : pctValue(r.change_pct)),
      toneFn: (r) => pctTone(r.change_pct),
    },
    { key: "mcap", label: "总市值(亿)", render: (r) => fmtNum(r.mcap_yi, 1) },
    { key: "pe_ttm", label: "PE(TTM)", highlightSym: extremes.lowestPeSymbol, render: (r) => fmtNum(r.pe_ttm) },
    { key: "pe_mrq", label: "PE(MRQ)", render: (r) => fmtNum(r.pe_mrq) },
    { key: "pb", label: "PB", highlightSym: extremes.lowestPbSymbol, render: (r) => fmtNum(r.pb) },
    { key: "ps_ttm", label: "PS(TTM)", highlightSym: extremes.lowestPsSymbol, render: (r) => fmtNum(r.ps_ttm) },
    { key: "pcf_ttm", label: "PCF(TTM)", render: (r) => fmtNum(r.pcf_ttm) },
    {
      key: "turnover",
      label: "换手率%",
      highlightSym: extremes.highestTurnoverSymbol,
      render: (r) => (r.turnover_pct == null ? "—" : `${r.turnover_pct.toFixed(2)}%`),
    },
  ];

  return (
    <GlassCard className={cn("mb-4 border-primary/35", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
            <GitCompareArrows className="h-4 w-4" /> 多股横向 PK（{symbols.length}/{COMPARE_MAX}）
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {rows.map((r) => (
              <span
                key={r.symbol}
                className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs"
              >
                <span className="font-medium">{r.name}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{r.symbol}</span>
                <button
                  type="button"
                  onClick={() => onRemove(r.symbol)}
                  aria-label={`移出对比 ${r.symbol}`}
                  className="ml-0.5 rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {putDraft && rows.length >= 2 && (
            <button
              type="button"
              onClick={() => putDraft(buildCompareAiPrompt(rows))}
              className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20"
            >
              <Sparkles className="h-3.5 w-3.5" /> AI 横向 PK
            </button>
          )}
          {rows.length >= 2 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {expanded ? "收起矩阵" : "展开对比表"}
            </button>
          )}
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            清空
          </button>
        </div>
      </div>

      {err && <p className="mt-2 text-xs text-warning">{err}</p>}
      {rows.length === 1 && (
        <p className="mt-2 text-xs text-muted-foreground">再勾选 1–3 只股票，即可并排对比估值倍数与交投数据（最多 {COMPARE_MAX} 只）。</p>
      )}

      {rows.length >= 2 && expanded && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] text-xs">
            <thead>
              <tr className="border-b border-border/60 text-left text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">核心指标</th>
                {rows.map((r) => (
                  <th key={r.symbol} className="px-2 py-1.5 text-right font-medium">
                    <Link to={`/research?symbol=${encodeURIComponent(r.symbol)}`} className="inline-flex items-center gap-0.5 text-foreground hover:text-primary">
                      <span>{r.name}</span>
                      <ArrowUpRight className="h-3 w-3 text-muted-foreground" />
                    </Link>
                    <span className="block font-mono text-[10px] text-muted-foreground">{r.symbol}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metrics.map((m) => (
                <tr key={m.key} className="border-b border-border/30 last:border-0">
                  <td className="py-1.5 pr-3 text-muted-foreground">{m.label}</td>
                  {rows.map((r) => {
                    const hit = m.highlightSym === r.symbol;
                    const cls = m.toneFn ? m.toneFn(r) : "text-foreground";
                    return (
                      <td
                        key={r.symbol}
                        className={cn(
                          "px-2 py-1.5 text-right font-mono tabular-nums",
                          cls,
                          hit && "font-semibold underline decoration-primary/60 underline-offset-4",
                        )}
                      >
                        {m.render(r)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1.5 text-[10px] text-muted-foreground">
            下划线标出同组涨幅领先及正值 PE / PB / PS 最低项；亏损股负估值不参与“最低”标记。
          </p>
        </div>
      )}
    </GlassCard>
  );
}
