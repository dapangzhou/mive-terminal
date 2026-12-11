import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BellRing, Loader2, Play, Plus, Trash2 } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { isSignedInRole, useAuth } from "@/lib/auth";
import {
  ApiError,
  backend,
  type TripwireEvalHit,
  type TripwireKind,
  type TripwireOperator,
  type TripwireRule,
} from "@/lib/backend";
import { cnDateTime } from "@/lib/time";
import { cn } from "@/lib/utils";

interface Props {
  defaultSymbol?: string;
  defaultName?: string;
  className?: string;
}

const OP_OPTIONS: { value: TripwireOperator; label: string }[] = [
  { value: "gte", label: "现价 ≥" },
  { value: "lte", label: "现价 ≤" },
  { value: "chg_gte", label: "涨跌幅 ≥ (%)" },
  { value: "chg_lte", label: "涨跌幅 ≤ (%)" },
];

const OP_SHORT: Record<TripwireOperator, string> = {
  gte: "现价 ≥",
  lte: "现价 ≤",
  chg_gte: "涨跌幅 ≥",
  chg_lte: "涨跌幅 ≤",
};

const INPUT_CLS = "rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-xs outline-none focus:border-primary/60";

export function TripwirePanel({ defaultSymbol, defaultName, className }: Props) {
  const auth = useAuth();
  const isAdmin = auth.ready && isSignedInRole(auth.role);
  const [rules, setRules] = useState<TripwireRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [evalMsg, setEvalMsg] = useState("");
  const [hits, setHits] = useState<TripwireEvalHit[]>([]);

  const [kind, setKind] = useState<TripwireKind>("stock");
  const [symbol, setSymbol] = useState(defaultSymbol ?? "");
  const [name, setName] = useState(defaultName ?? "");
  const [op, setOp] = useState<TripwireOperator>("lte");
  const [threshold, setThreshold] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (defaultSymbol && kind === "stock") {
      setSymbol(defaultSymbol);
      if (defaultName) setName(defaultName);
    }
  }, [defaultSymbol, defaultName, kind]);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setErr("");
    try {
      const r = await backend.tripwires();
      setRules(r.rules);
    } catch (e) {
      setErr(e instanceof ApiError || e instanceof Error ? e.message : "条件绊线加载失败");
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!auth.ready || !isAdmin) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const num = Number(threshold);
    if (!symbol.trim() || !Number.isFinite(num)) {
      setErr("请填写有效代码与数字阈值");
      return;
    }
    setBusy("save");
    setErr("");
    try {
      const r = await backend.tripwiresAct({
        action: "upsert",
        kind,
        symbol: symbol.trim(),
        name: name.trim(),
        op,
        threshold: num,
        note: note.trim(),
      });
      setRules(r.rules);
      setThreshold("");
      setNote("");
    } catch (e) {
      setErr(e instanceof ApiError || e instanceof Error ? e.message : "保存绊线失败");
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (rule: TripwireRule) => {
    setBusy(`toggle:${rule.id}`);
    setErr("");
    try {
      const r = await backend.tripwiresAct({ action: "toggle", id: rule.id, enabled: !rule.enabled });
      setRules(r.rules);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "切换状态失败");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    setBusy(`del:${id}`);
    setErr("");
    try {
      const r = await backend.tripwiresAct({ action: "delete", id });
      setRules(r.rules);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy(null);
    }
  };

  const evaluateNow = async () => {
    setBusy("eval");
    setErr("");
    setEvalMsg("");
    try {
      const r = await backend.tripwiresAct({ action: "evaluate", ignoreCooldown: true });
      setRules(r.rules);
      const list = r.triggered ?? [];
      setHits(list);
      const warn = r.warnings?.length ? `（${r.warnings[0]}）` : "";
      setEvalMsg(`已实时核对 ${r.checked ?? 0} 条启用规则，触发 ${list.length} 条${warn}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "立即检测失败");
    } finally {
      setBusy(null);
    }
  };

  return (
    <GlassCard className={cn("mt-4", className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <BellRing className="h-4 w-4 text-primary" /> 价格与涨跌幅条件绊线（Tripwire）
            <span className="text-xs font-normal text-muted-foreground">（{rules.length}）</span>
          </h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            交易日 14:55 自动巡检；触发后写入收件箱并推送已配置的飞书 / 企微 / 钉钉群机器人（4 小时内同规则不重复推）。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void evaluateNow()}
          disabled={busy !== null || rules.filter((r) => r.enabled).length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
        >
          {busy === "eval" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          立即检测
        </button>
      </div>

      <form onSubmit={(e) => void submit(e)} className="mb-3 grid grid-cols-1 gap-2 rounded-xl border border-border/60 bg-muted/20 p-3 sm:grid-cols-12">
        <select
          aria-label="标的类型"
          value={kind}
          onChange={(e) => setKind(e.target.value as TripwireKind)}
          className={cn(INPUT_CLS, "sm:col-span-2")}
        >
          <option value="stock">股票 (A/HK/US)</option>
          <option value="futures">期货主连 (如 CU0)</option>
        </select>
        <input
          aria-label="标的代码"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          placeholder={kind === "futures" ? "CU0 / LC0 / AU0" : "600519 / AAPL"}
          className={cn(INPUT_CLS, "font-mono sm:col-span-2")}
        />
        <input
          aria-label="名称备注"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="名称(可选)"
          maxLength={40}
          className={cn(INPUT_CLS, "sm:col-span-2")}
        />
        <select
          aria-label="触发条件"
          value={op}
          onChange={(e) => setOp(e.target.value as TripwireOperator)}
          className={cn(INPUT_CLS, "sm:col-span-2")}
        >
          {OP_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <input
          aria-label="触发阈值"
          type="number"
          step="any"
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          placeholder={op.startsWith("chg_") ? "幅度%如 5 或 -3" : "目标价"}
          className={cn(INPUT_CLS, "font-mono sm:col-span-2")}
        />
        <button
          type="submit"
          disabled={busy !== null}
          className="inline-flex items-center justify-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 sm:col-span-2"
        >
          {busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          添加绊线
        </button>
        <input
          aria-label="决策预案备注"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="触发后的应对预案（例：跌破成本线核查基本面并减仓一半，最多 200 字）"
          maxLength={200}
          className={cn(INPUT_CLS, "sm:col-span-12")}
        />
      </form>

      {err && <p role="alert" className="mb-2 text-xs text-destructive">{err}</p>}
      {evalMsg && (
        <div role="status" className="mb-2 rounded-lg border border-primary/30 bg-primary/[0.06] px-3 py-2 text-xs">
          <p className="font-medium text-primary">{evalMsg}</p>
          {hits.map((h) => (
            <p key={h.id} className="mt-1 text-foreground">
              · {h.name || h.symbol}（{h.symbol}）：{h.detail}{h.note ? `｜预案：${h.note}` : ""}
            </p>
          ))}
        </div>
      )}

      {loading && rules.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">正在加载条件绊线规则…</p>
      ) : rules.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">暂未设置条件绊线；在上方填入股票或期货代码及触发阈值即可保存。</p>
      ) : (
        <div className="space-y-2">
          {rules.map((r) => {
            const unit = r.op.startsWith("chg_") ? "%" : "";
            return (
              <div
                key={r.id}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
                  r.enabled ? "border-border/70 bg-card/60" : "border-border/40 bg-muted/20 opacity-65",
                )}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-border/70 px-1 py-0.5 text-[10px] text-muted-foreground">
                      {r.kind === "futures" ? "期货" : "股票"}
                    </span>
                    <span className="font-semibold">{r.name || r.symbol}</span>
                    <span className="font-mono text-muted-foreground">{r.symbol}</span>
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono font-medium text-primary">
                      {OP_SHORT[r.op]} {r.threshold}{unit}
                    </span>
                    {r.last_value != null && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        最新观测 {r.last_value.toFixed(2)}{unit}
                      </span>
                    )}
                    {r.last_triggered_at && (
                      <span className="text-[11px] text-warning">
                        上次触发 {cnDateTime(r.last_triggered_at)}
                      </span>
                    )}
                  </div>
                  {r.note && <p className="text-[11px] text-muted-foreground">应对预案：{r.note}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void toggle(r)}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11px]",
                      r.enabled ? "border-primary/40 text-primary hover:bg-primary/10" : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {r.enabled ? "已启用" : "已暂停"}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void remove(r.id)}
                    aria-label={`删除绊线 ${r.symbol}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}
