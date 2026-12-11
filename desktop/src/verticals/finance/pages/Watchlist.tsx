import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Loader2, Plus, Sparkles, X, Star } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useUrlParam } from "@/hooks/useUrlState";
import { useWatchState } from "@/hooks/useWatchState";
import { hydrateWatch, loadWatch, saveWatch } from "@/lib/watchlist";
import { currencyOfSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { backend } from "@/lib/backend";
import { StockComparePanel } from "@/components/StockComparePanel";
import { TripwirePanel } from "@/components/TripwirePanel";
import { COMPARE_MAX, toggleCompareSymbol } from "@/lib/stockCompare";
import {
  BATCH_SEARCH_MAX, codeFallback, collectPicks, matchTag, offlineItems, parseBatch, planBatch, type BatchItem,
} from "@/lib/symbolSearch";
import { useLiveQuotes, isTradingHours } from "@/hooks/useLiveQuotes";
import { AbnormalCard } from "@/components/AbnormalCard";
import { KlineCard } from "@/components/KlineCard";
import { SortTh } from "@/components/ui/SortTh";
import { useTableSort } from "@/hooks/useTableSort";
import { currencyRank, sortRows, type SortDir, type SortValue } from "@/lib/tableSort";
import { abnormalContext, type AbnormalResult } from "@/lib/abnormal";
// 百分比格式化全垂类一份(2026-10-16 全检十一):涨跌幅=已经是百分数 ⇒ pctValue
import { pctValue } from "@/lib/pct";
import { cn } from "@/lib/utils";
import { cnDateTime } from "@/lib/time";
import { OwnerDataNotice } from "@/components/ui/OwnerDataNotice";

// A 股红涨绿跌（与整个看板一致）。
const color = (v: number | null | undefined) =>
  v == null ? "text-muted-foreground" : v > 0 ? "text-danger" : v < 0 ? "text-success" : "text-muted-foreground";
const pct = pctValue;   // 涨跌幅(已经是百分数,两位小数;缺值给「—」)

const LIVE_KEY = "vr-watchlist-live";

type WatchQuote = ReturnType<typeof useLiveQuotes>["quotes"][string] | undefined;
/** 自选总览的列：现价不同币种分开排（100 港元和 100 元不比大小），其余直接比 */
const WATCH_COLS: { key: string; label: string; firstDir?: SortDir; right?: boolean; byCurrency?: boolean; value: (c: string, q: WatchQuote) => SortValue }[] = [
  { key: "name", label: "名称", firstDir: "asc", value: (c, q) => q?.name || c },
  { key: "code", label: "代码", firstDir: "asc", value: (c) => c },
  { key: "price", label: "现价", right: true, byCurrency: true, value: (_c, q) => q?.price },
  { key: "change_pct", label: "涨跌%", right: true, value: (_c, q) => q?.change_pct },
  { key: "pe", label: "PE(TTM)", right: true, value: (_c, q) => q?.pe_ttm },
  { key: "pb", label: "PB", right: true, value: (_c, q) => q?.pb },
  // 官方估值快照(同花顺;配了 Key 才有值):PE(MRQ) / PS(TTM) / PCF(TTM) —— 腾讯只给 PE(TTM) 与 PB。
  // 🔴 官方口径:负值原样(亏损股 PE 为负,别按「越低越便宜」读)、只有最新快照没有历史分位。
  { key: "pe_mrq", label: "PE(MRQ)", right: true, value: (_c, q) => q?.pe_mrq },
  { key: "ps_ttm", label: "PS(TTM)", right: true, value: (_c, q) => q?.ps_ttm },
  { key: "pcf_ttm", label: "PCF(TTM)", right: true, value: (_c, q) => q?.pcf_ttm },
  { key: "turnover", label: "换手%", right: true, value: (_c, q) => q?.turnover_pct },
];
const WATCH_KEYS = WATCH_COLS.map((c) => c.key);
const NUM = "whitespace-nowrap px-2 py-2.5 text-right font-mono tabular-nums";

// localStorage 在隐私模式 / 嵌入式浏览器里可能直接抛异常。读写都要兜底，
// 否则初始化时一抛整个自选股页就白屏（与 lib/watchlist.ts 的处理保持一致）。
const loadLive = (): boolean => {
  try {
    return localStorage.getItem(LIVE_KEY) === "on";
  } catch {
    return false;
  }
};
const saveLive = (on: boolean) => {
  try {
    localStorage.setItem(LIVE_KEY, on ? "on" : "off");
  } catch {
    /* 存储不可用：开关本次会话内仍生效，只是不被记住 */
  }
};

/** `tabs`：放在页头下面的「自选 / 持仓」切换（这一页挂在「自选与持仓」里）。 */
export function Watchlist({ tabs }: { tabs?: ReactNode } = {}) {
  // 首屏先渲染外壳、自选在后台水合：先读快照，水合完成再补上；别把“还在读”显示成“没有自选”
  const watchState = useWatchState();
  const putDraft = useAiDraft();
  const [compareSymbols, setCompareSymbols] = useState<string[]>([]);
  const [compareContext, setCompareContext] = useState("");
  const [codes, setCodes] = useState<string[]>(() => watchState.codes.length ? watchState.codes : loadWatch());
  // 自选里哪些也在持仓里：只是个标记，取不到不影响自选本身
  const [held, setHeld] = useState<ReadonlySet<string> | null>(null);
  const [heldErr, setHeldErr] = useState(false);
  useEffect(() => {
    let off = false;
    backend.holdings("average").then(
      (v) => { if (!off) setHeld(new Set(v.holdings.filter((h) => h.shares > 0).map((h) => normalizeMarketSymbol(h.symbol) ?? h.symbol))); },
      () => { if (!off) setHeldErr(true); },
    );
    return () => { off = true; };
  }, []);
  const [input, setInput] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  /** 刚移除的那只：给 10 秒撤销窗口，低风险操作不用弹确认框 */
  const [removed, setRemoved] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [pending, setPending] = useState<BatchItem[]>([]);
  const [busy, setBusy] = useState(0);   // 正在按名称搜的个数
  const ctl = useRef<AbortController | null>(null);
  // 搜索要等好几秒，回来时按「那一刻」的列表合并，不用发起时的旧列表
  const codesRef = useRef(codes);
  // 后台水合完成：本地还是空的才补，不覆盖用户刚做的增删
  useEffect(() => {
    if (!watchState.ready || codesRef.current.length || !watchState.codes.length) return;
    codesRef.current = watchState.codes;
    setCodes(watchState.codes);
  }, [watchState.ready, watchState.codes]);
  useEffect(() => () => ctl.current?.abort(), []);
  // 实时行情默认**关闭**——开着会持续请求，让用户自己决定要不要开。
  const [live, setLive] = useState(loadLive);
  const [abnormal, setAbnormal] = useState<AbnormalResult | null>(null);

  const { quotes, loading, updatedAt, polling, error, settled, refresh } = useLiveQuotes(codes, live);

  // 点表头排序（只改显示的先后，不动自选本身）
  const { sort, onSort } = useTableSort("vr-sort-watchlist", WATCH_KEYS);
  const shown = useMemo(() => {
    const col = (k: string) => WATCH_COLS.find((x) => x.key === k);
    return sortRows(codes, sort, (c, k) => col(k)?.value(c, quotes[c]),
      (c, k) => (col(k)?.byCurrency ? currencyRank(quotes[c]?.currency ?? currencyOfSymbol(c)) : null));
  }, [codes, sort, quotes]);
  // 点哪行，下面的 K 线就画哪只；选中的那只写进地址（?symbol=），刷新、后退都还在。
  // 没点过默认第一行；行情完整取过一次（成功失败都算）以后定住，免得按涨跌排着时每次刷新都换图。
  const [symbolParam, setSymbolParam] = useUrlParam("symbol", { replace: false });
  const [picked, setPicked] = useState<string | null>(() => normalizeMarketSymbol(symbolParam));
  const quotesSettled = settled !== null;
  /** 地址里的股票：它是唯一事实源；行情还没回来、picked 还没跟上时也先按它画 */
  const urlPick = normalizeMarketSymbol(symbolParam);
  const current = picked && codes.includes(picked)
    ? picked
    : urlPick && codes.includes(urlPick)
      ? urlPick
      : quotesSettled || !sort ? shown[0] ?? null : null;
  const pick = (c: string) => { setPicked(c); setSymbolParam(c); };
  useEffect(() => {
    if (urlPick && urlPick !== picked) setPicked(urlPick);
  }, [urlPick, picked]);
  // 默认第一行只记在页面状态里，不自动写地址；地址里出现 symbol 时以地址为准，别被默认第一行覆盖
  useEffect(() => {
    if (urlPick) return;
    if (quotesSettled && current && current !== picked) setPicked(current);
  }, [urlPick, quotesSettled, current, picked]);

  const toggleLive = () => {
    setLive((on) => {
      const next = !on;
      saveLive(next);
      return next;
    });
  };

  const put = (next: string[]) => { codesRef.current = next; setCodes(next); };

  /** 并入自选并保存，返回实际新增几只。写失败就把列表退回台账里的真实状态，别让界面停在"看着加上了" */
  const commit = (incoming: string[]): number => {
    const cur = codesRef.current;
    const fresh = incoming.filter((c, i) => !cur.includes(c) && incoming.indexOf(c) === i);
    if (!fresh.length) return 0;
    const next = [...cur, ...fresh];
    put(next);
    void saveWatch(next).catch((e) => { put(loadWatch()); setHint(`没保存上：${e instanceof Error ? e.message : String(e)}`); });
    return fresh.length;
  };

  const add = async () => {
    if (busy) return;
    const plan = planBatch(input);
    setInput(plan.rest.join(" "));
    if (!plan.direct.length && !plan.search.length) {
      setNotes([]);
      setHint(plan.skipped.length ? `跳过 ${plan.skipped.length} 段太长的文字（不像代码也不像名称）` : null);
      return;
    }
    let items: BatchItem[] = [];
    let offline = "";
    if (plan.search.length) {
      const c = new AbortController();
      ctl.current = c;
      setBusy(plan.search.length);
      try {
        const r = parseBatch(await backend.runTool<unknown>("search", { queries: plan.search }, c.signal));
        if (c.signal.aborted) return;
        if (r.ok) items = r.items;
        else { offline = r.error; items = offlineItems(plan.search, "名称搜索不通"); }
      } catch (e) {
        if (c.signal.aborted) return;
        offline = `名称搜索暂时不通（${e instanceof Error ? e.message : String(e)}）`;
        items = offlineItems(plan.search, "名称搜索不通");
      } finally {
        if (!c.signal.aborted) setBusy(0);
      }
    }
    const { picks, notes: seen, pending: unsure } = collectPicks(plan.direct, items);
    const added = commit(picks);
    // 同一个词再粘一次：用新结果替换旧的待确认条目
    setPending((old) => [...unsure, ...old.filter((o) => !unsure.some((u) => u.query === o.query) && !items.some((i) => i.pick && i.query === o.query))]);
    setNotes(seen);
    const parts: string[] = [];
    if (added) parts.push(`已添加 ${added} 只`);
    if (picks.length > added) parts.push(`${picks.length - added} 只已在自选里`);
    if (unsure.length) parts.push(`${unsure.length} 个需要你点选（见下方）`);
    if (plan.rest.length) parts.push(`一次最多按名称查 ${BATCH_SEARCH_MAX} 个，剩下 ${plan.rest.length} 个留在输入框里，再点一次添加`);
    if (plan.skipped.length) parts.push(`跳过 ${plan.skipped.length} 段太长的文字`);
    if (offline) parts.push(`${offline}；能直接认出的代码已加上`);
    setHint(parts.length ? parts.join("；") : "没识别到新的标的");
  };

  const choose = (it: BatchItem, symbol: string) => {
    const added = commit([symbol]);
    setPending((old) => old.filter((o) => o.query !== it.query));
    setHint(added ? `已添加 ${symbol}` : `${symbol} 已在自选里`);
  };
  const dismiss = (query: string) => setPending((old) => old.filter((o) => o.query !== query));

  const remove = (c: string) => {
    const next = codesRef.current.filter((x) => x !== c);
    put(next);
    setRemoved(c);
    if (picked === c) { setPicked(null); setSymbolParam(null, { replace: true }); }
    void saveWatch(next).catch(() => { put(loadWatch()); setRemoved(null); setHint("移除没保存上，已恢复"); });
  };

  const undoRemove = () => {
    if (!removed) return;
    const c = removed;
    setRemoved(null);
    const added = commit([c]);
    setHint(added ? `已恢复 ${c}` : `${c} 已在自选里`);
  };

  useEffect(() => {
    if (!removed) return;
    const t = window.setTimeout(() => setRemoved(null), 10_000);
    return () => window.clearTimeout(t);
  }, [removed]);

  const aiContext = useMemo(
    () =>
      codes.length
        ? "我的自选股（本地）：\n" +
          codes
            .map((c) => {
              const q = quotes[c];
              return q
                ? `${q.name}(${c},${q.currency}) 现价${q.price ?? "未取到"} ${pct(q.change_pct)} PE(TTM)${q.pe_ttm ?? "—"} 换手${q.turnover_pct != null ? `${q.turnover_pct}%` : "—"}`
                : `${c}（行情未取到）`;
            })
            .join("\n") +
          (abnormalContext(abnormal) ? `\n\n${abnormalContext(abnormal)}` : "")
        : "还没有自选股。",
    [codes, quotes, abnormal],
  );

  useAiPage({
    key: "watchlist",
    title: "自选股",
    context: compareContext ? `${aiContext}\n\n${compareContext}` : aiContext,
    suggestions: compareContext
      ? ["横向对比池里的几只谁预期差更大", "这几只里哪些估值偏高", "各自最大的风险点是什么"]
      : ["这几只里哪些估值偏高", "帮我按赛道分组看看", "各自最大的风险点是什么"],
  });

  return (
    <div>
      <PageHeader
        title="自选股"
        subtitle="批量添加、一屏总览你关注的标的。"
        actions={
          <div className="flex items-center gap-2">
            <button
              onClick={toggleLive}
              title={live ? "关闭自动取数" : "开启自动取数（交易时段每次请求结束后等 10 秒；上游可能延迟）"}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors",
                live
                  ? "border-primary/50 bg-primary/10 text-primary"
                  : "border-border/60 text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="relative flex h-2 w-2">
                {polling && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/70" />
                )}
                <span
                  className={cn(
                    "relative inline-flex h-2 w-2 rounded-full",
                    live ? "bg-primary" : "bg-muted-foreground/40",
                  )}
                />
              </span>
              自动取数
            </button>
          </div>
        }
      />

      {/* 公开部署没有登录:自选/持仓/研报/记录/提醒都是部署者的台账,如实标注(2026-10-16 负责人决策:维持公开) */}
      <OwnerDataNotice what="自选股" />
      {watchState.error && (
        <p role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning">
          <span>自选台账没读出来：{watchState.error}</span>
          <button type="button" onClick={() => void hydrateWatch().catch(() => {})} className="shrink-0 underline underline-offset-2">
            重新读取
          </button>
        </p>
      )}
      {tabs}

      <GlassCard className="mb-4">
        <label className="mb-1.5 block text-xs text-muted-foreground">
          批量添加 —— 代码、中文名、拼音首字母都行，支持 A 股、港股、美股（逗号 / 空格 / 换行分隔）
        </label>
        <div className="flex gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void add();
            }}
            rows={2}
            placeholder={"如：600519 茅台 AAPL 腾讯\n000858, gzmt, 09988.HK"}
            className="flex-1 resize-y rounded-lg border border-border bg-black/20 px-3 py-2 text-sm outline-none focus:border-primary/50"
          />
          <button
            onClick={() => void add()}
            disabled={busy > 0}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 self-start rounded-lg bg-primary/15 px-4 text-sm font-medium text-primary shadow-glow hover:bg-primary/25 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} 添加
          </button>
        </div>
        {busy > 0 && <p className="mt-2 text-xs text-muted-foreground">正在按名称查 {busy} 个（东财限流，每个约 1 秒）…</p>}
        {!busy && hint && <p className="mt-2 text-xs text-muted-foreground">{hint}</p>}
        {!busy && notes.length > 0 && (
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">识别为：{notes.join(" · ")}</p>
        )}
        {pending.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <p className="text-xs text-muted-foreground">下面这些没法唯一确定，点一下要加的那个：</p>
            {pending.map((it) => {
              const code = codeFallback(it);
              return (
                <div key={it.query} className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/50 bg-black/10 px-2.5 py-1.5 text-xs">
                  <span className="font-medium">{it.query}</span>
                  <span className="text-muted-foreground">{it.reason}</span>
                  {it.matches.map((m) => (
                    <button key={m.symbol} onClick={() => choose(it, m.symbol)}
                      className="rounded-md border border-border px-2 py-0.5 hover:border-primary/50 hover:text-primary">
                      {m.name} <span className="font-mono text-muted-foreground">{m.symbol}</span>{" "}
                      <span className="text-[10px] text-muted-foreground">{matchTag(m)}</span>
                    </button>
                  ))}
                  {code && (
                    <button onClick={() => choose(it, code)} title="搜索里没有这个代码，请自己核对"
                      className="rounded-md border border-dashed border-border px-2 py-0.5 hover:border-primary/50 hover:text-primary">
                      按{/^[A-Z]/.test(code) ? "美股" : ""}代码 <span className="font-mono">{code}</span> 加
                    </button>
                  )}
                  <button onClick={() => dismiss(it.query)} title="不加了" aria-label={`不加 ${it.query}`}
                    className="ml-auto text-muted-foreground hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>

      <GlassCard glow className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 font-semibold">
            <Star className="h-4 w-4 text-primary" /> 自选总览
            <span className="text-xs font-normal text-muted-foreground">（{watchState.ready || codes.length ? codes.length : "…"}）</span>
          </h2>
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            {error ? (
              <span className="text-warning">{error}</span>
            ) : (
              <>
                {/* 把「开着却没在刷」的原因说清楚，否则用户会以为坏了 */}
                {live && !polling && codes.length > 0 && (
                  <span>{isTradingHours(codes) ? "已暂停（页面未激活）" : "当前关注市场均为非交易时段"}</span>
                )}
                {polling && <span className="text-primary/80">自动取数 · 间隔 10 秒</span>}
                {updatedAt && (
                  <span className="font-mono" title="所显示价格中最早的源取数时刻；不是成交时间，上游可能延迟">
                    最早快照取数 {cnDateTime(updatedAt)}
                  </span>
                )}
              </>
            )}
            <RefreshButton onClick={refresh} loading={loading} compact variant="ghost" title="立即刷新" className="p-0" />
          </div>
        </div>
        {!watchState.ready && codes.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">正在读取自选…</p>
        ) : watchState.error && codes.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">暂时读不到自选，见上方原因；可以点「重新读取」再试。</p>
        ) : codes.length === 0 ? (
          <EmptyState icon={Star} title="还没有自选股">用上面的框粘贴一串代码批量添加。</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                  <th scope="col" className="w-8 px-2 py-2 font-normal"><span className="sr-only">对比</span></th>
                  {WATCH_COLS.map((x) => (
                    <SortTh key={x.key} label={x.label} k={x.key} firstDir={x.firstDir} right={x.right} sort={sort} onSort={onSort}
                      title={x.byCurrency ? `按${x.label}排序，不同币种分开排` : undefined} className="px-2 py-2 font-medium" />
                  ))}
                  <th className="px-2 py-2"><span className="sr-only">移除</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => {
                  const q = quotes[c];
                  const sel = c === current;
                  // 整行可点：点哪行，下面的 K 线换成哪只。名称是个真按钮，键盘和读屏都能用（读屏会念出「已按下」）
                  return (
                    <tr key={c} aria-current={sel ? "true" : undefined} title="点一下，在下面看这只的 K 线"
                      onClick={() => pick(c)}
                      className={cn("cursor-pointer border-b border-border/30 transition-colors hover:bg-muted/40",
                        sel && "bg-primary/10 shadow-[inset_2px_0_0_hsl(var(--primary))] hover:bg-primary/15")}>
                      <td className="w-8 px-2 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={compareSymbols.includes(c)}
                          disabled={!compareSymbols.includes(c) && compareSymbols.length >= COMPARE_MAX}
                          aria-label={`勾选对比 ${q?.name || c}`}
                          onChange={() => setCompareSymbols((cur) => toggleCompareSymbol(cur, c))}
                          className="h-3.5 w-3.5 cursor-pointer rounded border-border accent-primary disabled:opacity-40"
                        />
                      </td>
                      <td className="px-2 py-2.5 font-medium">
                        <button type="button" aria-pressed={sel} onClick={(e) => { e.stopPropagation(); pick(c); }}
                          title={`在下面看 ${q?.name || c} 的 K 线`}
                          className={cn("rounded text-left outline-none focus-visible:ring-1 focus-visible:ring-primary/60", sel && "text-primary")}>{q?.name || c}</button>
                        {held?.has(c) && <span className="ml-1.5 rounded bg-primary/15 px-1 py-0.5 text-[10px] font-normal text-primary">持有</span>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono text-xs text-muted-foreground">
                        {c}
                        {q && <>{" "}<span className="rounded border border-border px-1 py-0.5 text-[10px]">{q.currency}</span></>}
                      </td>
                      <td className={cn(NUM, color(q?.change_pct))}>{q?.price ?? "—"}</td>
                      <td className={cn(NUM, color(q?.change_pct))}>{q ? pct(q.change_pct) : "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")}>{q?.pe_ttm ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")}>{q?.pb ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")} title="同花顺官方估值快照;亏损股 PE 为负">{q?.pe_mrq ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")} title="同花顺官方估值快照(市销率 TTM)">{q?.ps_ttm ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")} title="同花顺官方估值快照(市现率 TTM)">{q?.pcf_ttm ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground")}>{q?.turnover_pct ?? "—"}</td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right">
                        {putDraft && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              putDraft(
                                `请速览自选股 ${q?.name || c}（${c}）：当前价 ${q?.price ?? "—"}，涨跌幅 ${q ? pct(q.change_pct) : "—"}，PE(TTM) ${q?.pe_ttm ?? "—"}，PB ${q?.pb ?? "—"}，换手率 ${q?.turnover_pct != null ? `${q.turnover_pct}%` : "—"}。请核查近况公告、核心预期差与主要风险触发条件。`,
                              );
                            }}
                            className="mr-1 inline-flex h-7 w-7 items-center justify-center rounded text-primary hover:bg-primary/10"
                            title="填入 AI 对话框做个股速览"
                            aria-label={`AI 速览 ${q?.name || c}`}
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          onClick={(e) => { e.stopPropagation(); remove(c); }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          title="移除"
                          aria-label={`从自选移除 ${q?.name || c}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {removed && (
          <p role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            已从自选移除 {removed}。
            <button type="button" onClick={undoRemove} className="text-primary hover:underline">撤销</button>
          </p>
        )}
        {codes.length > 0 && !removed && <p className="mt-2 text-[11px] text-muted-foreground">点一行，在下面看它的 K 线；点表头排序（再点反过来，第三下恢复）。</p>}
        {heldErr && codes.length > 0 && <p className="mt-2 text-[11px] text-muted-foreground">没取到持仓，「持有」标记暂缺。</p>}
      </GlassCard>

      <StockComparePanel
        symbols={compareSymbols}
        seedQuotes={quotes}
        onRemove={(sym) => setCompareSymbols((cur) => cur.filter((x) => x !== sym))}
        onClear={() => setCompareSymbols([])}
        onContextSummary={setCompareContext}
      />

      {current && (
        <KlineCard symbol={normalizeMarketSymbol(current) ?? current} title={quotes[current]?.name}
          action={<Link to={`/research?symbol=${encodeURIComponent(current)}`} title="在个股页看财报、事件回看和研究"
            className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-primary hover:underline">个股页<ArrowRight className="h-3.5 w-3.5" /></Link>} />
      )}

      <AbnormalCard codes={codes} onData={setAbnormal} />

      <TripwirePanel defaultSymbol={current ?? undefined} defaultName={current ? quotes[current]?.name : undefined} />

      <Disclaimer />
    </div>
  );
}
