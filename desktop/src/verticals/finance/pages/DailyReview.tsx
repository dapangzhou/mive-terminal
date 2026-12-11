import { useState, useEffect, useRef, useMemo, type ReactNode } from "react";
import { backend, type PageBlock, type PageResult } from "@/lib/backend";
import { Link } from "react-router-dom";
import { Sparkles, Loader2, AlertCircle, Gauge, TrendingUp, TrendingDown, Flame, BarChart3, Globe, Activity, Landmark, Coins, Download, Copy, Check, Square } from "lucide-react";
import { downloadMarkdown } from "@/lib/exportDoc";
import { MarkdownView } from "../../../core/ai/MarkdownView";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { EChart } from "@/components/ui/EChart";
import { useUrlState } from "@/hooks/useUrlState";
import { usePalette } from "@/components/ui/chartPalette";
import { api, ApiError, type GlobalIndex } from "@/lib/api";
import { chatStream } from "@/lib/llm";
import { useAiReady } from "@/hooks/useAiReady";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { ReviewTiersCard } from "@/components/ReviewTiersCard";
import { TIER_PROMPT_RULES, tiersSummary, type ReviewTiersResult } from "@/lib/reviewTiers";
import { BREADTH_RULE, SPECULATION_RULE, aboveMa, blockEnv, blockOf, parseAnomaly, parseAuction, parseHotSurge, parseLadder, parseReview, parseStockFlow, reviewLines, staleNote, yiText, type ReviewBlockId } from "@/lib/marketReview";
// 连板天梯 / 竞价风向标:同花顺官方口径(近 5 日梯队与次日晋级率 / 该日 09:25 竞价基准)
import { cn } from "@/lib/utils";
import { cnDateTime } from "@/lib/time";
// 百分比格式化全垂类一份(2026-10-16 全检十一):pctValue=百分数输入,pctShare=0..1 小数输入
import { pctPlain, pctShare, pctValue } from "@/lib/pct";

const AUCTION_PCT = pctValue;   // 竞价涨幅(已经是百分数)

// A股红涨绿跌。全球市场（美股/港股指数）**也沿用红涨**——与整个看板及东财等中国平台一致，
// 全站统一红涨绿跌口径（非国际绿涨惯例，是有意选择，勿改）。
// 容 null:行情缺项时显示灰色的「—」,不套涨跌色
const pctColor = (p: number | null | undefined) =>
  p == null ? "text-muted-foreground" : p > 0 ? "text-danger" : p < 0 ? "text-success" : "text-muted-foreground";
const fmt = (v: number | null, digits = 2) => v == null ? "—" : v.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pctText = pctValue;     // 涨跌幅(已经是百分数)
const shareText = pctShare;   // 占比(0..1 的小数)
const signedYi = (v: number | null) => v == null ? "—" : `${v > 0 ? "+" : ""}${yiText(v)}`;
/** 涨跌分布横轴用短标签(23 档放得下、不用斜着排);全称在悬停提示里 */
const bucketShort = (key: number, label: string) =>
  key === 11 ? "涨停" : key === -11 ? "跌停" : key === 0 ? "平" : key === 10 ? ">9%" : key === -10 ? "<-9%"
    : label.replace(/^涨\s*/, "+").replace(/^跌\s*/, "-");

type ViewMode = "live" | "close";
type DragonView = "all" | "buy" | "sell";

/** 块没取到的原因:主源抛错 / 信封写的原因 / 备源也失败 */
function blockWhy(b: PageBlock | undefined): string {
  if (!b) return "这一块没有返回";
  const env = b.envelope as { reason?: unknown; missing?: { reason?: unknown }[] } | undefined;
  const why = b.error ?? (typeof env?.reason === "string" ? env.reason : "") ?? "";
  const miss = Array.isArray(env?.missing) ? String(env!.missing[0]?.reason ?? "") : "";
  return [why || miss || "上游没回数据", b.fallback_error ? `备用来源也没取到:${b.fallback_error}` : ""].filter(Boolean).join(";").slice(0, 200);
}

function Section({ icon: Icon, title, hint, children }: { icon: typeof Gauge; title: string; hint?: string; children: ReactNode }) {
  return <section className="mb-8">
    <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/60 pb-2">
      <h2 className="flex items-center gap-1.5 text-base font-semibold"><Icon className="h-4 w-4 text-primary" /> {title}</h2>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
    {children}
  </section>;
}

/** 一块数据的小标题行:标题 + 读法 + 数据日 / 此刻快照 / 备用来源 */
function BlockHead({ title, page, id, date, extra }: { title: string; page: PageResult | null; id: ReviewBlockId; date: string | null; extra?: ReactNode }) {
  const b = blockOf(page, id);
  const stale = staleNote(page, id, date);
  return <div className="mb-2">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <h3 className="text-sm font-semibold">{title}</h3>
      {date && !stale && <span className="text-[11px] text-muted-foreground">{date}</span>}
      {stale && <span className="rounded border border-warning/40 px-1.5 text-[11px] text-warning">{stale}</span>}
      {extra}
    </div>
    {b?.via_fallback && <p className="mt-0.5 text-[11px] text-warning">{b.via_fallback.note}</p>}
  </div>;
}

/** 块没取到 / 还在取 */
function Pending({ page, id, done }: { page: PageResult | null; id: ReviewBlockId; done: boolean }) {
  // 占位高度对齐「图表卡」的高度:否则这一块从一行字长成 200+px,下面的内容会被整体推下去(CLS)
  if (!done) return <div role="status" aria-label="加载中" className="flex min-h-[13rem] items-center justify-center text-sm text-muted-foreground">加载中…</div>;
  return <p role="status" className="py-4 text-center text-sm text-muted-foreground">这次没取到:{blockWhy(blockOf(page, id))}。不代表没有,可点右上角刷新重试。</p>;
}

function Stat({ k, v, sub, tone, title }: { k: string; v: ReactNode; sub?: ReactNode; tone?: string; title?: string }) {
  return <div className="min-w-0 overflow-hidden rounded-lg border border-border/60 bg-muted/20 p-3" title={title}>
    <p className="truncate text-[11px] text-muted-foreground">{k}</p>
    <p className={cn("mt-0.5 whitespace-nowrap font-mono text-[clamp(0.95rem,1.4vw,1.125rem)] font-bold leading-snug tabular-nums", tone)}>{v}</p>
    {sub && <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{sub}</p>}
  </div>;
}

export function DailyReview() {
  const fetchingRef = useRef(false);
  // 🔴 能不能用 AI 的口径与侧栏/对话入口一致：本机选的模型，或公开部署的服务端默认来源。
  //    只判本机那份（hasLlm）在公开部署上恒假的 —— 访问者没在本机配过，服务端却有默认来源，
  //    于是「Agent 复盘」一直卡在"先为 Agent 选择模型"（mive.top 实测）。
  const aiReady = useAiReady();
  // 「今天·盘中 / 上一个交易日」写进地址：刷新、后退、发给别人都还是同一屏
  const [mode, setMode] = useUrlState<ViewMode>("view", "live", ["live", "close"]);
  const [dragonView, setDragonView] = useState<DragonView>("all");
  const [review, setReview] = useState("");
  /** 这份复盘是按哪个业务日的数据写的：刷新后业务日可能变，保存和显示都按写的那天（审计第三轮 C4） */
  const [reviewDay, setReviewDay] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [reviewThinking, setReviewThinking] = useState("");
  const [reviewStatus, setReviewStatus] = useState("");
  const [reviewCopied, setReviewCopied] = useState(false);
  const reviewAbortRef = useRef<AbortController | null>(null);
  const [needConfig, setNeedConfig] = useState(false);
  const [globalIdx, setGlobalIdx] = useState<GlobalIndex[]>([]);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [globalDone, setGlobalDone] = useState(false);

  /**
   * 🔴 业务日与各块状态**由 Core 一次算好**（`/page/review`），不再让每块自己判。
   *    页面各自拼旧端点时实测出现过：标题与"市场情绪"是 08-27，"短线情绪"却是 08-26 ——
   *    同一屏跨了两天，而**页面上看不出任何异常**。
   * 🔴 这一屏要的全部数据(指数中长线、涨跌分布、短线、资金、两融、估值)都在这一次请求里;
   *    页面不再另拉实时行情补价格 —— 看上一个交易日时那是今天的价,和那一天对不上。
   */
  const [pageMeta, setPageMeta] = useState<PageResult | null>(null);
  const [pageErr, setPageErr] = useState<string | null>(null);
  const [ovDone, setOvDone] = useState(false);

  const loadPage = async (refresh = false, view: ViewMode = mode) => {
    if (fetchingRef.current || reviewLoading) return;
    fetchingRef.current = true;
    setOvDone(false); setPageMeta(null); setPageErr(null);
    setGlobalDone(false); setGlobalErr(null); setGlobalIdx([]);
    const globalTask = api.globalIndices(refresh).then(setGlobalIdx)
      .catch((e) => setGlobalErr(e instanceof Error ? e.message : "全球指数获取失败"))
      .finally(() => setGlobalDone(true));
    // 默认要「今天·盘中」:盘中打开就是此刻的市场;盘前 / 收盘后 / 休市日后端不理会 live,照常给完整的一天
    const pageTask = backend.page("review", { ...(refresh ? { refresh: true } : {}), ...(view === "live" ? { mode: "live" as const } : {}) })
      .then(setPageMeta)
      // 🔴 不吞:取不到这一屏 = 业务日与缺口保护都没了,必须让用户看见
      .catch((e) => { setPageMeta(null); setPageErr(e instanceof Error ? e.message : String(e)); })
      .finally(() => setOvDone(true));
    await Promise.allSettled([globalTask, pageTask]);
    fetchingRef.current = false;
  };

  useEffect(() => { void loadPage(false, mode); }, [mode]);

  const switchMode = (m: ViewMode) => {
    if (m === mode || fetchingRef.current || reviewLoading) return;
    setReview("");
    setMode(m);
  };

  /** 这一屏在看哪一天 —— **只认 Core 给的业务日**（拿不到就是 null，不拿本地日期顶上） */
  const bizDay = pageMeta ? pageMeta.context.review_date ?? pageMeta.context.last_trading_day : null;
  const ctx = pageMeta?.context;
  const R = useMemo(() => parseReview(pageMeta), [pageMeta]);
  const palette = usePalette();
  const putDraft = useAiDraft();

  /**
   * 涨停分档:要等业务日,按业务日取。`tiersFor` 记「哪一天的已经取完(成功或失败)」——
   * 复盘按钮只在业务日那天的分档取完后才可用,不会拿上一轮、别的日子的分档去复盘。
   */
  const [tiers, setTiers] = useState<ReviewTiersResult | null>(null);
  const [tiersErr, setTiersErr] = useState("");
  const [tiersLoading, setTiersLoading] = useState(false);
  const [tiersFor, setTiersFor] = useState<string | null>(null);
  const tiersSeq = useRef(0);
  const loadTiers = async (day: string, refresh: boolean) => {
    const my = ++tiersSeq.current;
    setTiersLoading(true);
    setTiersErr("");
    setTiersFor(null);
    try {
      const r = await backend.reviewTiers({ date: day, refresh });
      if (my === tiersSeq.current) setTiers(r);
    } catch (e) {
      if (my === tiersSeq.current) { setTiers(null); setTiersErr(e instanceof Error ? e.message : String(e)); }
    } finally {
      if (my === tiersSeq.current) { setTiersLoading(false); setTiersFor(day); }
    }
  };
  useEffect(() => {
    if (bizDay) void loadTiers(bizDay, false);
    else { tiersSeq.current++; setTiersLoading(false); }
  }, [bizDay]);
  // 业务日没拿到(这一屏失败)就没有分档可等;页面那块结束即可
  const tiersReady = bizDay ? tiersFor === bizDay : ovDone;
  const dataReady = globalDone && ovDone && tiersReady;

  const runReview = async () => {
    // Ref also covers a refresh click before React commits the pending flags.
    if (!dataReady || fetchingRef.current || reviewLoading) return;
    setReviewErr(null);
    setNeedConfig(false);
    // 确定没有可用模型才显引导（pending 不判：那是 /product 还没答复，不是"没配"）
    if (aiReady.blocked) { setNeedConfig(true); return; }
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    if (typeof reviewAbortRef !== "undefined" && ac) {
      reviewAbortRef.current?.abort();
      reviewAbortRef.current = ac;
    }
    setReviewLoading(true);
    setReview("");
    if (typeof setReviewThinking === "function") setReviewThinking("");
    if (typeof setReviewStatus === "function") setReviewStatus("准备复盘数据…");
    setReviewDay(bizDay);
    const prompt =
      "请根据这一屏的客观数据（含业务日与各块读法护栏）做一次市场复盘。\n" +
      "按这个顺序写：① 市场处在什么状态（涨跌面、成交量与均值比、指数在中长期均线的什么位置）；② 短线情绪（涨停 / 跌停 / 炸板、昨日涨停今日表现、晋级）；" +
      "③ 中长线（各指数 20 / 60 / 250 日涨跌、离一年高点、两融变化、估值和国债收益率的差）；④ 资金去了哪（行业资金、成交额居前、龙虎榜）。\n" +
      "🔴 硬要求：① 标了【缺口】的块**不要就它下任何结论**，如实说这块没取到；" +
      "② 引用数字时带上它的读法护栏（【读法·xx】那几行），不要把口径丢掉；标了「此刻快照」的块和业务日不是同一天，要说明；" +
      "③ 在多视角分析的基础上给出明确的状态判断与倾向性结论（哪些方向值得重点关注、哪些风险最需要防），说明数据依据、关键假设与风险；不编造数据；" +
      TIER_PROMPT_RULES;
    try {
      await chatStream([{ role: "user", content: prompt }], `大盘数据：${dataSummary}`, {
        onDelta: (t) => {
          if (typeof setReviewStatus === "function") setReviewStatus("");
          setReview((r) => r + t);
        },
        onThinking: (t) => {
          if (typeof setReviewStatus === "function") setReviewStatus("深度思考中…");
          if (typeof setReviewThinking === "function") setReviewThinking((prev) => prev + t);
        },
        onStatus: (s) => {
          if (s && typeof setReviewStatus === "function") setReviewStatus(s);
        },
      }, ac?.signal);
    } catch (e) {
      const isAbort =
        (typeof DOMException === "function" && e instanceof DOMException && e.name === "AbortError") ||
        (e instanceof Error && e.name === "AbortError") ||
        Boolean(ac?.signal.aborted);
      if (!isAbort) {
        setReviewErr(e instanceof ApiError ? e.message : "复盘失败");
      }
    } finally {
      if (typeof reviewAbortRef !== "undefined" && reviewAbortRef.current === ac) {
        reviewAbortRef.current = null;
      }
      setReviewLoading(false);
      if (typeof setReviewStatus === "function") setReviewStatus("");
    }
  };

  /**
   * 喂给 AI 的那份数据:整屏结构化事实 + 每块的读法护栏与状态 + 数据日。
   * 🔴 只给数字不给读法，等于让模型替上游打包票;块没取到写【缺口】,空着会被读成"今天没有"。
   */
  const dataSummary = (() => {
    const lines: string[] = [];
    if (!dataReady) lines.push("【加载中】本轮数据尚未全部返回。不要据此作整屏复盘，等待加载结束。");
    if (ovDone && (pageErr || !pageMeta)) lines.push(`【缺口】这一屏没取到${pageErr ? `（${pageErr}）` : ""}，业务日和各块数据都不可用，不要下结论。`);
    if (ctx?.review_date) lines.push(`【业务日】${ctx.review_date}（${ctx.review_reason ?? ctx.session_phase}）`);
    if (pageMeta?.mixed_ages) {
      // 🔴 只说"跨了业务日"是**不可操作**的 —— 把各块的取数时刻一并给出，模型才能限定"这条是几点的"。
      const stamps = pageMeta.blocks
        .filter((b) => b.fetched_at)
        .map((b) => `${b.title} ${b.fetched_at!.slice(0, 16).replace("T", " ")}`)
        .join("；");
      lines.push(`⚠️ 这一屏的数据来自不同业务日，跨日比较要当心。各块取数时刻：${stamps || "未记录"}`);
    }
    if (pageMeta) lines.push(...reviewLines(pageMeta, R));
    // 拿不到价的那条**不写进去** —— 让模型看到 null 比不给还糟
    const gi = globalIdx.filter((i) => i.price !== null && i.change_pct !== null);
    lines.push(gi.length
      ? `【海外指数·腾讯快照，非逐笔实时】${gi.map((i) => `${i.name} ${i.price}（${pctText(i.change_pct!)}）；取数时间 ${i.fetched_at ?? "未知"}；价格证据 ${i.evidence_id ?? "未提供"}${i.note ? `；读法 ${i.note}` : ""}`).join("；")}`
      : `【海外指数】${globalErr ?? (globalDone ? "未取得可用数据" : "仍在加载")}；没有可引用的数据，不就此下结论。`);
    const missingGlobal = globalIdx.filter((i) => i.price === null || i.change_pct === null);
    if (missingGlobal.length) lines.push(`【海外指数缺口】${missingGlobal.map((i) => i.name).join("、")}报价不完整，不据此下结论。`);
    // 分档只认业务日那天的;没取到写缺口,别让模型以为「今天没有集中的行业」
    if (bizDay && tiersErr) lines.push(`【缺口·涨停分档】没取到(${tiersErr}),不分档、不据此下结论`);
    lines.push(...tiersSummary(bizDay && tiers?.date === bizDay ? tiers : null));
    // 取数层写的读法护栏 + 哪些块没取到 / 换了备源 —— 都要让模型知道
    for (const b of pageMeta?.blocks ?? []) {
      if (b.note) lines.push(`【读法·${b.title}】${b.note}`);
      if (b.via_fallback) lines.push(`【备用来源·${b.title}】${b.via_fallback.note}`);
      if (b.status === "failed" || b.status === "missing") lines.push(`【缺口】${b.title} 这次没取到，不要就它下结论`);
      else if (b.status === "partial") lines.push(`【不完整】${b.title} 只取到一部分`);
    }
    return lines.join("\n");
  })();

  // 右上角那个 AI 按钮聊的就是这一页（登记处见 core/ai/pageContext）
  useAiPage({
    key: "daily-review",
    title: "每日复盘",
    context: `大盘数据：${dataSummary}`,
    suggestions: ["市场现在处在什么状态", "短线情绪怎么样", "各指数离均线和一年高点多远"],
  });

  const { breadth: B, short: S, trend: T, margin: M, valuation: V, flow: F, turnover: TV, dragon: D } = R;
  const idx = T?.indices ?? [];
  const dragonBuyCount = D?.rows.filter((x) => x.net !== null && x.net > 0).length ?? 0;
  const dragonSellCount = D?.rows.filter((x) => x.net !== null && x.net < 0).length ?? 0;
  const dragonRows = !D ? [] : [...D.rows]
    .filter((x) => dragonView === "all" || (dragonView === "buy" ? (x.net ?? 0) > 0 : (x.net ?? 0) < 0))
    .sort((a, b) => dragonView === "sell"
      ? (a.net ?? Number.POSITIVE_INFINITY) - (b.net ?? Number.POSITIVE_INFINITY)
      : (b.net ?? Number.NEGATIVE_INFINITY) - (a.net ?? Number.NEGATIVE_INFINITY));

  const downloadDragonCsv = () => {
    if (!D || D.rows.length === 0) return;
    const cell = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    const header = ["序号", "代码", "名称", "涨跌幅(%)", "榜单净买额(万元)", "游资净买额(万元)", "上榜原因"];
    const lines = [header.map(cell).join(","), ...D.rows.map((x, i) => [
      i + 1, x.code, x.name, x.pct ?? "", x.net === null ? "" : (x.net / 1e4).toFixed(2),
      x.hotMoney === null ? "" : (x.hotMoney / 1e4).toFixed(2), x.reason,
    ].map(cell).join(","))];
    const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `龙虎榜-${D.date ?? "当天"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const aboveCount = (key: "ma20" | "ma60" | "ma250") => {
    const known = idx.map((i) => aboveMa(i.close, i[key])).filter((x): x is boolean => x !== null);
    return known.length ? `${known.filter(Boolean).length}/${known.length}` : "—";
  };

  const distOption = useMemo(() => B && B.buckets.length ? {
    grid: { left: 36, right: 8, top: 18, bottom: 24 },
    tooltip: { trigger: "axis", backgroundColor: palette.tooltipBg, textStyle: { color: palette.tooltipText },
      formatter: (ps: { dataIndex: number; value: number }[]) => `${B.buckets[ps[0]!.dataIndex]!.label}:${ps[0]!.value} 只` },
    xAxis: { type: "category", data: B.buckets.map((b) => bucketShort(b.key, b.label)), axisLabel: { color: palette.text, fontSize: 10, interval: 0, hideOverlap: false }, axisLine: { lineStyle: { color: palette.axis } } },
    yAxis: { type: "value", axisLabel: { color: palette.text, fontSize: 10 }, splitLine: { lineStyle: { color: palette.grid } } },
    series: [{ type: "bar", data: B.buckets.map((b) => ({ value: b.count, itemStyle: { color: b.key > 0 ? palette.rise : b.key < 0 ? palette.fall : palette.benchmark } })), label: { show: true, position: "top", fontSize: 9, color: palette.text } }],
  } : null, [B, palette]);

  const amountOption = useMemo(() => T && T.amounts.length ? {
    grid: { left: 52, right: 64, top: 16, bottom: 28 },
    tooltip: { trigger: "axis", backgroundColor: palette.tooltipBg, textStyle: { color: palette.tooltipText }, valueFormatter: (v: unknown) => `${fmt(Number(v), 0)} 亿` },
    xAxis: { type: "category", data: T.amounts.map((a) => a.date.slice(5)), axisLabel: { color: palette.text, fontSize: 10 }, axisLine: { lineStyle: { color: palette.axis } } },
    yAxis: { type: "value", axisLabel: { color: palette.text, fontSize: 10, formatter: (v: number) => `${fmt(v, 0)}` }, splitLine: { lineStyle: { color: palette.grid } } },
    series: [{
      // 盘中没收完的那根、以及收盘后官方还没发全时用快照顶上的那根,都用灰色,和官方收完的日子区分开
      type: "bar", name: "两市成交额", itemStyle: { color: palette.primary },
      data: T.amounts.map((a, i) => ((T.partial || T.realtimeAt) && i === T.amounts.length - 1 ? { value: Math.round(a.total / 1e8), itemStyle: { color: palette.benchmark } } : Math.round(a.total / 1e8))),
      markLine: {
        symbol: "none", lineStyle: { type: "dashed" },
        data: [
          ...(T.ma20 ? [{ yAxis: Math.round(T.ma20 / 1e8), name: "20 日均", lineStyle: { color: palette.strong }, label: { formatter: "20 日均", color: palette.text, fontSize: 10 } }] : []),
          ...(T.ma60 ? [{ yAxis: Math.round(T.ma60 / 1e8), name: "60 日均", lineStyle: { color: palette.benchmark }, label: { formatter: "60 日均", color: palette.text, fontSize: 10 } }] : []),
        ],
      },
    }],
  } : null, [T, palette]);

  const marginOption = useMemo(() => M && M.series.length ? {
    grid: { left: 56, right: 12, top: 16, bottom: 28 },
    tooltip: { trigger: "axis", backgroundColor: palette.tooltipBg, textStyle: { color: palette.tooltipText }, valueFormatter: (v: unknown) => `${fmt(Number(v), 0)} 亿` },
    xAxis: { type: "category", data: M.series.map((x) => x.date.slice(5)), axisLabel: { color: palette.text, fontSize: 10 }, axisLine: { lineStyle: { color: palette.axis } } },
    yAxis: { type: "value", scale: true, axisLabel: { color: palette.text, fontSize: 10, formatter: (v: number) => `${fmt(v, 0)}` }, splitLine: { lineStyle: { color: palette.grid } } },
    series: [{ type: "line", name: "两融余额", showSymbol: false, data: M.series.map((x) => (x.balance === null ? null : Math.round(x.balance / 1e8))), lineStyle: { color: palette.primary, width: 2 }, itemStyle: { color: palette.primary } }],
  } : null, [M, palette]);

  const flowIn = F ? F.rows.filter((x) => x.net !== null && x.net > 0).slice(0, 8) : [];
  // 🔴 判据是**净额的正负**，不是"在列表的哪一头"(旧写法把末尾当流出,实测流出榜第一名是 +8.04 亿)
  const flowOut = F ? F.rows.filter((x) => x.net !== null && x.net < 0).sort((a, b) => a.net! - b.net!).slice(0, 8) : [];
  const lianban = S ? S.stocks.filter((x) => (x.boards ?? 0) >= 2) : [];
  const hasIndustry = !!TV?.rows.some((r) => r.industry);
  const hasMcap = !!TV?.rows.some((r) => r.mcap !== null);
  // 连板股表的「行业」列:东财 push2ex 才有,本部署取不到 ⇒ 没有一行有行业时整列不出(不显示空的表头)
  const lbIndustry = lianban.some((x) => x.industry);
  const LB = useMemo(() => parseLadder(blockEnv(pageMeta, "ladder")), [pageMeta]);
  const AU = useMemo(() => parseAuction(blockEnv(pageMeta, "auction")), [pageMeta]);
  const SF = useMemo(() => parseStockFlow(blockEnv(pageMeta, "stock_flow")), [pageMeta]);
  const AN = useMemo(() => parseAnomaly(blockEnv(pageMeta, "anomaly")), [pageMeta]);
  const HS = useMemo(() => parseHotSurge(blockEnv(pageMeta, "hot_surge")), [pageMeta]);

  return (
    <div>
      {/* 🔴 标题里的日期用 **Core 算出的业务日**,不用浏览器本地"今天"。业务日还没拿到就先不写日期,别先写一个再改。 */}
      <PageHeader
        title="每日复盘"
        subtitle={`${bizDay ? `${bizDay}${ctx?.live ? "（盘中）" : ""} · ` : ""}市场处在什么状态：涨跌面与短线情绪、中长线趋势与量能、资金去了哪`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {ctx?.live_available && (
          <SegmentedToggle<ViewMode> label="看哪一天" value={ctx.live ? "live" : "close"} disabled={!dataReady || reviewLoading}
            onChange={switchMode} options={[{ key: "live", label: "今天 · 盘中" }, { key: "close", label: "上一个交易日 · 完整" }]} />
        )}
        <RefreshButton onClick={() => loadPage(true)} loading={reviewLoading || !dataReady}
          busyLabel={!dataReady ? "取数中…" : "刷新中…"} title="不用缓存,重新取这一屏" />
        {!dataReady && <span role="status" className="text-xs text-muted-foreground">数据分批返回中…</span>}
      </div>

      {pageErr && (
        <ErrorBanner onRetry={() => loadPage(true)}>
          这一屏没取到：{pageErr}
          <span className="ml-1 text-destructive/80">—— 业务日与缺口提示都不可用。</span>
        </ErrorBanner>
      )}

      {/*
        🔴 **这一屏在看哪一天，要写在屏上**;缺了哪块也要说：没取到就说没取到，别让空白被读成"今天没有"。
           换了备用来源的块写出口径 —— 新浪的板块分类和净额算法都和东财不一样。
      */}
      {pageMeta && (
        <div className="mb-5 space-y-1 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-muted-foreground">
              业务日 <span className="font-medium text-foreground">{bizDay}</span>
              {ctx?.review_reason && <span className="ml-1 text-muted-foreground">（{ctx.review_reason}）</span>}
            </span>
            {pageMeta.mixed_ages && <span className="text-warning">⚠️ 这一屏的数据来自不同业务日，跨日比较要当心</span>}
            {ctx?.realtime_matches_review_day === false && <span className="text-warning">涨跌分布、板块资金、成交额榜、人气飙升榜这几个源只给当天 / 当前值：现在显示的是今天此刻的快照，和业务日不是同一天</span>}
          </div>
          <p className="text-[11px] text-muted-foreground">
            口径说明：本页默认展示最新盘中/收后实时聚合数据；每日收盘定稿历史归档与估值快照见{" "}
            <a href="/close-review/" target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline">收盘复盘 ↗</a>
            （二者采样时刻与统计时段不同，读数差异属正常口径差）。
          </p>
          {pageMeta.blocks.some((b) => b.status !== "ok" || b.via_fallback) && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              {pageMeta.blocks.filter((b) => b.status === "failed" || b.status === "missing").map((b) => (
                <span key={b.id}><span className="text-warning">缺</span> {b.title}（{blockWhy(b).slice(0, 40)}）</span>
              ))}
              {pageMeta.blocks.filter((b) => b.status === "partial").map((b) => <span key={b.id}>{b.title} 只取到一部分</span>)}
              {pageMeta.blocks.filter((b) => b.via_fallback).map((b) => <span key={b.id}>{b.title} 换了备用来源</span>)}
            </div>
          )}
        </div>
      )}

      {/* 0. 市场状态一眼看:全是事实与按固定规则算的数,不下判断 */}
      <Section icon={Gauge} title="市场状态" hint="一眼看全:涨跌面 · 量能 · 短线 · 中长线位置 · 杠杆 · 股债收益率">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Stat k="涨跌面" title={BREADTH_RULE} v={B ? <span className="whitespace-nowrap"><span className="text-danger">{B.up ?? "—"}</span> / <span className="text-success">{B.down ?? "—"}</span></span> : "—"}
            sub={B ? <>上涨占比 {shareText(B.upShare)}{B.label && <> · <span className="text-primary">{B.label}</span></>}{staleNote(pageMeta, "breadth", B.date) && " · 此刻快照"}</> : ovDone ? "没取到" : "加载中"} />
          <Stat k={`两市成交额${T?.amountDate ? ` · ${T.amountDate.slice(5)}` : ""}${T?.partial ? (T.partialAt ? ` · 实时 ${T.partialAt}` : " · 盘中累计") : T?.realtimeAt ? ` · 快照 ${T.realtimeAt}` : ""}`} v={T?.lastAmount != null ? yiText(T.lastAmount) : "—"}
            title={T?.partial ? `今天还没收盘:这是截至 ${T.partialAt ?? "取数时刻"} 的实时累计(腾讯快照逐只加总,A 股个股口径;交易所官方逐日收盘后才更新),不和整天的均值比`
              : T?.realtimeAt ? `交易所官方逐日还没两侧发全(沪市先发、深市当晚才发):这一天是腾讯全市场快照逐只加总的累计(A 股个股口径,取数于 ${T.realtimeAt});两侧都发布后自动换成官方数`
              : undefined}
            sub={T?.lastAmount == null ? (ovDone ? "没取到" : "加载中")
              : T.partial ? <>还没收完 · 上一个交易日 {yiText(T.prevAmount)} · 20 日均 {yiText(T.ma20)}</>
              : <>比 20 日均 <span className={pctColor(T.vsMa20)}>{pctText(T.vsMa20, 1)}</span> · 60 日均 <span className={pctColor(T.vsMa60)}>{pctText(T.vsMa60, 1)}</span></>} />
          <Stat k="涨停 / 跌停" v={S ? <span className="whitespace-nowrap"><span className="text-danger">{S.zt ?? "—"}</span> / <span className="text-success">{S.dt ?? "—"}</span></span> : "—"}
            sub={S ? <>炸板 {S.zb ?? "—"} · 封板率 {shareText(S.sealRate)}</> : ovDone ? "没取到" : "加载中"} />
          <Stat k="连板高度" title={SPECULATION_RULE} v={S?.maxBoards != null ? `${S.maxBoards} 板` : "—"}
            sub={S ? <>2 板及以上 {S.lianban ?? "—"} 只{S.label && <> · 题材热度 <span className="text-primary">{S.label}</span></>}</> : ovDone ? "没取到" : "加载中"} />
          <Stat k="昨日涨停今日" v={<span className={pctColor(S?.yesterday?.avg)}>{pctText(S?.yesterday?.avg)}</span>}
            sub={S?.yesterday ? <>平均涨跌 · 上涨占比 {shareText(S.yesterday.upShare)} · 晋级 {shareText(S.promotionAll?.rate)}</> : ovDone ? "没取到" : "加载中"} />
          <Stat k="站上 20 日线的指数" title="收盘价 ≥ 均线的指数个数 / 取到的指数个数;只是位置关系" v={aboveCount("ma20")}
            sub={<>站上 60 日线 {aboveCount("ma60")} · 250 日线 {aboveCount("ma250")}</>} />
          <Stat k={`两融余额${M?.date ? ` · ${M.date.slice(5)}` : ""}`} v={M?.balance != null ? yiText(M.balance) : "—"}
            sub={M ? <>比 5 个交易日前 <span className={pctColor(M.chg5)}>{signedYi(M.chg5)}</span></> : ovDone ? "没取到" : "加载中"} />
          <Stat k={`沪深300${V?.date ? ` · ${V.date.slice(5)}` : ""}`} title="市盈率(TTM)、市净率、股息率来自蛋卷基金(单一口径);10 年国债来自中债。只是收益率的差,不是估值判断"
            v={V?.pe != null ? `${fmt(V.pe)} 倍` : "—"}
            sub={V ? <>股息率 {V.dy != null ? `${fmt(V.dy)}%` : "—"} · 10 年国债 {V.y10 != null ? `${fmt(V.y10)}%` : "—"}</> : ovDone ? "没取到" : "加载中"} />
        </div>
      </Section>

      {/* 1. 指数 */}
      <Section icon={TrendingUp} title="主要指数" hint={T?.date ? `截至 ${T.date}${ctx?.live ? "(盘中,收盘前还会变)" : ""} · 按收盘价` : undefined}>
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {idx.length === 0
            ? [1, 2, 3, 4].map((i) => (
                <GlassCard key={i} className="p-3">
                  <p className="text-xs text-muted-foreground">{ovDone ? "指数没取到" : "加载中…"}</p>
                  <p className="mt-1 font-mono text-lg font-bold text-muted-foreground">—</p>
                </GlassCard>
              ))
            : idx.map((i) => (
                <GlassCard key={i.code} className="p-3">
                  <p className="truncate text-xs text-muted-foreground">{i.name}</p>
                  <p className={cn("mt-1 font-mono text-lg font-bold", pctColor(i.chg))}>{fmt(i.close)}</p>
                  <p className={cn("text-xs", pctColor(i.chg))}>{pctText(i.chg)}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">20 日 <span className={pctColor(i.r20)}>{pctText(i.r20, 1)}</span> · 60 日 <span className={pctColor(i.r60)}>{pctText(i.r60, 1)}</span></p>
                </GlassCard>
              ))}
        </div>
        <div className="mb-2 flex items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Globe className="h-4 w-4 text-muted-foreground" /> 全球市场</h3>
          <span className="text-[11px] text-muted-foreground">腾讯行情快照 · 非逐笔实时行情</span>
        </div>
        {globalIdx.length === 0 && <p role="status" className="mb-2 text-sm text-muted-foreground">
          {globalErr ?? (globalDone ? "全球指数未取得可用数据，不代表市场没有变化。" : "全球指数加载中…")}
        </p>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {globalIdx.map((g) => (
            <GlassCard key={g.key} className="p-3">
              <p className="truncate text-xs text-muted-foreground">{g.name} <span className="text-muted-foreground">{g.region}</span></p>
              <p title={`取数时间：${g.fetched_at ?? "未知"}；价格证据：${g.evidence_id ?? "未取得"}`} className={cn("mt-1 font-mono text-lg font-bold", g.change_pct == null ? "text-foreground" : pctColor(g.change_pct))}>{g.price ?? "—"}</p>
              <p className={cn("text-xs", g.change_pct == null ? "text-muted-foreground" : pctColor(g.change_pct))}>
                {pctText(g.change_pct)}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">{g.fetched_at ? `取数：${cnDateTime(g.fetched_at)}` : "取数时间未知"}</p>
              {g.note && <p role="status" className="mt-1 text-[11px] text-muted-foreground">{g.note}</p>}
            </GlassCard>
          ))}
        </div>
      </Section>

      {/* 2. Agent 复盘 */}
      <GlassCard glow className="mb-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold"><Sparkles className="h-4 w-4 text-primary" /> Agent 复盘</h3>
          <div className="flex items-center gap-2">
            {reviewLoading && (
              <button
                type="button"
                onClick={() => reviewAbortRef.current?.abort()}
                className="inline-flex items-center gap-1 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10"
              >
                <Square className="h-3 w-3" /> 停止
              </button>
            )}
            <button onClick={runReview} disabled={reviewLoading || !dataReady}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-4 py-2 text-sm font-medium text-primary hover:bg-primary/25 disabled:opacity-50">
              {reviewLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {!dataReady ? "等待本轮数据…" : review ? "重新复盘" : `让 Agent 复盘${bizDay ? ` ${bizDay}` : ""}`}
            </button>
          </div>
        </div>
        {reviewLoading && reviewStatus && !review && (
          <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> {reviewStatus}
          </p>
        )}
        {reviewThinking && (
          <details open={reviewLoading && !review} className="mt-3 rounded-lg border border-border/60 bg-muted/25 p-2.5 text-xs">
            <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
              思考过程（{reviewThinking.length} 字）
            </summary>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted-foreground">
              {reviewThinking}
            </pre>
          </details>
        )}
        {needConfig && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm text-muted-foreground">
            <AlertCircle className="h-4 w-4 shrink-0 text-warning" />
            Agent 还没有可用模型。<Link to="/settings" className="text-primary">先为 Agent 选择模型</Link>，之后一键出复盘。
          </div>
        )}
        {reviewErr && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" /> {reviewErr}
          </div>
        )}
        {review ? (
          <>
            <div className="prose prose-sm dark:prose-invert mt-4 max-w-none text-foreground"><MarkdownView components={noRemoteImages}>{review}</MarkdownView></div>
            {!reviewLoading && reviewDay !== bizDay && (
              <p className="mt-3 text-xs text-warning">这份复盘是按 {reviewDay ?? "业务日未知"} 的数据写的，这一屏已经换成 {bizDay ?? "业务日未知"}；要按现在的数据请点「重新复盘」。</p>
            )}
            {!reviewLoading && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(review).then(() => {
                      setReviewCopied(true);
                      window.setTimeout(() => setReviewCopied(false), 1800);
                    }).catch(() => {});
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  {reviewCopied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  {reviewCopied ? "已复制" : "复制 Markdown"}
                </button>
                <button
                  type="button"
                  onClick={() => downloadMarkdown(`daily-review-${reviewDay || "latest"}`, review)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Download className="h-3.5 w-3.5" /> 导出 .md
                </button>
                <SaveNoteButton kind="复盘" title={`每日复盘 ${reviewDay ?? "（业务日未知）"}`} content={review} />
              </div>
            )}
          </>
        ) : !needConfig && !reviewErr && !reviewLoading ? (
          <p className="mt-3 text-sm text-muted-foreground">
            快速复盘会把这一屏已经取到的客观数据、缺口与读法护栏交给所选模型整理；它不会启动完整研究工具链。
            需要完整的多阶段流程，请进入<Link to="/research" className="text-primary underline underline-offset-2">个股研究</Link>。
          </p>
        ) : null}
      </GlassCard>

      {/* 3. 短线 */}
      <Section icon={Flame} title="短线情绪" hint="涨跌分布 · 赚钱效应 / 亏钱效应 · 晋级 · 连板股 · 涨停分档;客观公开榜单,非推荐">
        {/* 竞价风向标:该交易日 09:25 的竞价基准(官方口径)。竞价还没出时会标明退到了上一个交易日 */}
        {AU && (
          <GlassCard className="mb-4">
            <BlockHead title="竞价风向标" page={pageMeta} id="auction" date={AU.date}
              extra={<span className="text-[11px] text-muted-foreground">09:25 竞价基准 · 同花顺官方口径{AU.fallbackFrom ? `（${AU.fallbackFrom} 那天还没有竞价，显示的是 ${AU.date} 的）` : ""}</span>} />
            <div className="flex flex-wrap gap-2">
              {AU.rows.map((r) => (
                <span key={r.code} className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs"
                  title={`${r.tags.join("、")}${r.volumeRatio !== null ? ` · 量比 ${r.volumeRatio}` : ""}${r.unmatched !== null ? ` · 未匹配 ${Math.round(r.unmatched)} 手` : ""}`}>
                  <span className="font-medium">{r.name || r.code}</span>{" "}
                  <span className={cn("font-mono", pctColor(r.pct))}>{AUCTION_PCT(r.pct)}</span>
                  {r.volumeRatio !== null && <span className="ml-1.5 font-mono text-muted-foreground/80">量比 {r.volumeRatio}</span>}
                  {r.tags.length > 0 && <span className="ml-1.5 text-muted-foreground">{r.tags.slice(0, 2).join("·")}</span>}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">短线风向标的开盘竞价读数(竞价涨幅 = 09:25 集合竞价撮合价相对昨收)。它说的是"开盘前市场在看什么",不是当天的走势预测。</p>
          </GlassCard>
        )}

        {/* 当日异动原因(同花顺官方,**只有当日**):有数据才出这张卡 —— 复盘看历史日或盘前为空是预期的,不占位 */}
        {AN && AN.rows.length > 0 && (
          <GlassCard className="mb-4">
            <BlockHead title="当日异动原因" page={pageMeta} id="anomaly" date={AN.date}
              extra={<span className="text-[11px] text-muted-foreground">同花顺官方 · 只有当日 · {AN.rows.length} 条</span>} />
            <ul className="space-y-1.5">
              {AN.rows.slice(0, 12).map((x) => (
                <li key={x.code} className="border-b border-border/30 pb-1.5 text-sm last:border-0">
                  <span className="font-medium">{x.name || x.code}</span> <span className="text-xs text-muted-foreground">{x.code}</span>
                  <span className="ml-2 text-muted-foreground">{x.content}</span>
                  {x.keywords.length > 0 && <span className="ml-1.5 text-[11px] text-muted-foreground">[{x.keywords.slice(0, 4).join(" · ")}]</span>}
                </li>
              ))}
            </ul>
          </GlassCard>
        )}

        {/* 人气飙升榜(同花顺官方):排的是**热度的变化**,且**只有当前值**(官方没有日期 / 历史)⇒ 永远按「此刻快照」读 */}
        <GlassCard className="mb-4">
          <BlockHead title="人气飙升榜" page={pageMeta} id="hot_surge" date={null}
            extra={<span className="text-[11px] text-muted-foreground">同花顺官方 · 热度变化排前面 · 只有当前值(没有日期 / 历史)</span>} />
          {!HS || HS.rows.length === 0 ? <Pending page={pageMeta} id="hot_surge" done={ovDone} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                    {["#", "名称", "热度", "排名变化", "趋势"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {HS.rows.slice(0, 15).map((x) => (
                    <tr key={x.code} className="border-b border-border/30">
                      <td className="px-2 py-2 font-mono text-xs text-muted-foreground">{x.rank ?? "—"}</td>
                      <td className="whitespace-nowrap px-2 py-2"><span className="font-medium">{x.name || x.code}</span> <span className="text-xs text-muted-foreground">{x.code}</span></td>
                      <td className="whitespace-nowrap px-2 py-2 font-mono">{fmt(x.heat, 1)}</td>
                      <td className={cn("whitespace-nowrap px-2 py-2 font-mono text-xs", x.rankChg == null ? "text-muted-foreground" : x.rankChg > 0 ? "text-danger" : x.rankChg < 0 ? "text-success" : "text-muted-foreground")}>
                        {x.rankChg == null ? "—" : `${x.rankChg > 0 ? "+" : ""}${x.rankChg}`}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-xs text-muted-foreground">{x.trend === "up" ? "上升" : x.trend === "down" ? "下降" : x.trend === "flat" ? "持平" : x.trend || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-muted-foreground">排的是**热度的变化**(不是绝对热度):涨得最猛的先上;热度是官方自己的口径,只当「关注度在往哪些票集中」读,不是资金、也不是基本面。⚠️ 官方没有日期入参、没有历史 ⇒ 它说的是**取数那一刻**的热度变化,不是业务日那天的榜。</p>
            </div>
          )}
        </GlassCard>

        <GlassCard className="mb-4">
          <BlockHead title="涨跌分布" page={pageMeta} id="breadth" date={B?.date ?? null}
            extra={B && <span className="text-[11px] text-muted-foreground">上涨 {B.up ?? "—"} · 平盘 {B.flat ?? "—"} · 下跌 {B.down ?? "—"} · 涨 5% 以上 {B.up5 ?? "—"} · 跌 5% 以上 {B.down5 ?? "—"}</span>} />
          {!distOption ? <Pending page={pageMeta} id="breadth" done={ovDone} /> : <>
            <EChart option={distOption} height={220} />
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-border/50 text-left text-muted-foreground">{["交易所", "上涨", "下跌", "平盘", "成交额"].map((h, i) => <th key={h} className="px-2 py-1.5 font-medium">{i === 0 ? <span className="sr-only">{h}</span> : h}</th>)}</tr></thead>
                <tbody>
                  {B!.exchanges.map((x) => (
                    <tr key={x.market} className="border-b border-border/30">
                      <td className="px-2 py-1.5">{x.name}</td>
                      <td className="px-2 py-1.5 font-mono text-danger">{x.up ?? "—"}</td>
                      <td className="px-2 py-1.5 font-mono text-success">{x.down ?? "—"}</td>
                      <td className="px-2 py-1.5 font-mono">{x.flat ?? "—"}</td>
                      <td className="px-2 py-1.5 font-mono">{yiText(x.amount)}</td>
                    </tr>
                  ))}
                  <tr><td className="px-2 py-1.5 text-muted-foreground">合计</td><td colSpan={3} className="px-2 py-1.5 text-[11px] text-muted-foreground">三所家数口径与上面的分布不同,不互相凑</td><td className="px-2 py-1.5 font-mono">{yiText(B!.amount)}</td></tr>
                </tbody>
              </table>
            </div>
          </>}
        </GlassCard>

        {!S ? <GlassCard className="mb-4"><Pending page={pageMeta} id="sentiment" done={ovDone} /></GlassCard> : <>
          <div className="mb-4 grid gap-3 md:grid-cols-2">
            <GlassCard className="min-w-0">
              <BlockHead title="赚钱效应" page={pageMeta} id="yzt" date={S.dates.yzt} />
              <div className="grid grid-cols-3 gap-2">
                <Stat k="昨日涨停今日平均" v={<span className={pctColor(S.yesterday?.avg)}>{pctText(S.yesterday?.avg)}</span>} sub={`中位数 ${pctText(S.yesterday?.median)}`} />
                <Stat k="其中上涨的" v={shareText(S.yesterday?.upShare)} sub={S.yesterday ? `${S.yesterday.up} 涨 / ${S.yesterday.down} 跌` : "没取到"} />
                <Stat k="晋级(又涨停)" v={shareText(S.promotionAll?.rate)} sub={S.promotionAll ? `${S.promotionAll.promoted} / ${S.promotionAll.base} 只` : S.promotionGap || "—"} />
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">昨天涨停的那批今天逐只算:接力买入的人今天平均赚没赚钱。封板率 {shareText(S.sealRate)}(涨停 ÷(涨停 + 炸板))。</p>
            </GlassCard>
            <GlassCard className="min-w-0">
              <BlockHead title="亏钱效应" page={pageMeta} id="sentiment" date={S.dates.sentiment} />
              <div className="grid grid-cols-3 gap-2">
                <Stat k="跌停" v={<span className="text-success">{S.dt ?? "—"}</span>} />
                <Stat k="炸板" v={S.zb ?? "—"} sub={`炸板率 ${shareText(S.sealRate === null ? null : 1 - S.sealRate)}`} />
                <Stat k="昨日涨停今大跌" v={S.yesterday ? `${S.yesterday.loss5} 只` : "—"} sub={S.yesterday ? `跌 5% 以上;其中跌 9% 以上 ${S.yesterday.loss9}` : "没取到"} />
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">炸板 = 盘中摸到涨停又打开;昨日涨停今天大跌 = 接力被套。</p>
            </GlassCard>
          </div>

          <GlassCard className="mb-4">
            <BlockHead title="晋级与连板" page={pageMeta} id="zt_pool" date={S.dates.zt}
              extra={<span className="text-[11px] text-muted-foreground">今天分层:{S.ladder.map((x) => `${x.boards === 1 ? "首板" : `${x.boards} 板${x.plus ? "及以上" : ""}`} ${x.count}`).join(" · ") || "—"}</span>} />
            {S.promotion ? (
              <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
                {S.promotion.map((t) => (
                  <Stat key={t.from} k={t.label} v={shareText(t.rate)} sub={`昨天 ${t.base} 只,今天又涨停 ${t.promoted}`} />
                ))}
              </div>
            ) : <p className="mb-3 text-xs text-muted-foreground">{S.promotionGap}</p>}
            <p className="mb-1.5 text-[11px] text-muted-foreground">连板股(2 板以上连续涨停)· 价格与成交额是业务日那天的 · 题材是同花顺的市场叙事,不是核验过的因果 · 非推荐 / 非预测{lbIndustry ? "" : " · 行业字段本部署取不到(东财 push2 系不可达),该列不出"}</p>
            {lianban.length === 0 ? <p className="text-xs text-muted-foreground">{S.stocks.length ? "这一天没有 2 板以上的个股" : "涨停池没取到"}</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                      {["名称", "连板", "首封", "价格", "成交额", "封单额", "流通市值", ...(lbIndustry ? ["行业"] : []), "同花顺题材", ...(putDraft ? ["AI"] : [])].map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {lianban.slice(0, 40).map((s) => (
                      <tr key={s.code} className="border-b border-border/30">
                        <td className="whitespace-nowrap px-2 py-2"><span className="font-medium">{s.name || s.code}</span> <span className="text-xs text-muted-foreground">{s.code}</span></td>
                        <td className="whitespace-nowrap px-2 py-2 font-mono font-bold text-primary">{s.boards} 板</td>
                        <td className="px-2 py-2 font-mono text-xs">{s.firstSeal ?? "—"}</td>
                        <td className="px-2 py-2 font-mono">{fmt(s.price)}</td>
                        <td className="whitespace-nowrap px-2 py-2 font-mono text-muted-foreground">{yiText(s.amount)}</td>
                        {/* 封单额:打板最看的一列(同花顺官方口径);悬停给盘中的峰值封单额 */}
                        <td className="whitespace-nowrap px-2 py-2 font-mono text-muted-foreground"
                          title={s.maxSealFund != null ? `盘中峰值封单额 ${yiText(s.maxSealFund)}` : undefined}>{s.sealFund == null ? "—" : yiText(s.sealFund)}</td>
                        <td className="whitespace-nowrap px-2 py-2 font-mono text-muted-foreground">{yiText(s.floatCap)}</td>
                        {lbIndustry && <td className="whitespace-nowrap px-2 py-2 text-xs text-muted-foreground">{s.industry}</td>}
                        <td className="min-w-[10rem] px-2 py-2 text-xs text-muted-foreground">{s.reason || "—"}</td>
                        {putDraft && (
                          <td className="whitespace-nowrap px-2 py-2">
                            <button
                              type="button"
                              onClick={() =>
                                putDraft(
                                  `请速览连板股 ${s.name || s.code}（${s.code}，${s.boards}板，首封 ${s.firstSeal ?? "未知"}，成交 ${yiText(s.amount)}，题材：${s.reason || "未标注"}）：拆解核心催化、接力筹码风险及需核验的公告与基本面。`,
                                )
                              }
                              title="将该股填入 AI 对话框速览"
                              className="inline-flex items-center gap-1 rounded border border-primary/30 px-1.5 py-0.5 text-[11px] text-primary hover:bg-primary/10"
                            >
                              ✦ AI
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlassCard>
        </>}

        {/* 连板天梯:近 5 个交易日各档梯队 + 该档次日晋级率(同花顺官方;家数按实际返回,官方文档的「每档最多 4 只」实测不成立) */}
        <GlassCard className="mb-4">
          <BlockHead title="连板天梯(近 5 个交易日)" page={pageMeta} id="ladder" date={null}
            extra={<span className="text-[11px] text-muted-foreground">同花顺官方口径 · 悬停看成员</span>} />
          {!LB ? <Pending page={pageMeta} id="ladder" done={ovDone} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                    {["档位", ...LB.dates.map((d) => d.slice(5)), "次日晋级率"].map((h, i) => <th key={`${h}-${i}`} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {LB.rows.map((row) => (
                    <tr key={row.key} className="border-b border-border/30">
                      <td className="whitespace-nowrap px-2 py-2 font-medium">{row.label}</td>
                      {row.cells.map((c, i) => (
                        <td key={i} className="whitespace-nowrap px-2 py-2 font-mono" title={c.names.length ? `成员:${c.names.join("、")}` : "这一天这一档没有"}>
                          {c.count === 0 ? "—" : c.count}
                        </td>
                      ))}
                      <td className="whitespace-nowrap px-2 py-2 font-mono" title={row.nextDate ? `${row.nextDate} 那一档里,次日又涨停的比例(只按上游给的名单算)` : undefined}>
                        {shareText(row.nextRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-muted-foreground">家数是每一档当天的只数(与连板股表按池子算的分层互为交叉口径;官方文档说每档最多 4 只,实测 2026-10-14 的 2 板档给了 11 只 ⇒ 以实际返回为准);「次日晋级率」= 那一档里**第二天又涨停**的比例。</p>
            </div>
          )}
        </GlassCard>

        {/* 涨停分档(按行业、和前两个交易日比;每组的最高板与梯队) */}
        <ReviewTiersCard data={bizDay && tiers?.date === bizDay ? tiers : null} loading={tiersLoading || (!bizDay && !ovDone)} error={tiersErr}
          bizDay={bizDay} onRefresh={() => { if (bizDay) void loadTiers(bizDay, true); }} />
      </Section>

      {/* 4. 中长线 */}
      <Section icon={Activity} title="中长线" hint="趋势 · 量能 · 杠杆 · 股债收益率;都是按固定公式算的事实,不是趋势判断">
        <GlassCard className="mb-4">
          <BlockHead title="主要指数的中长期位置" page={pageMeta} id="trend" date={T?.date ?? null} />
          {!T || idx.length === 0 ? <Pending page={pageMeta} id="trend" done={ovDone} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                    {["指数", "收盘", "当日", "5 日", "20 日", "60 日", "250 日", "年初至今", "离一年高点", "20 / 60 / 250 日线"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {idx.map((i) => (
                    <tr key={i.code} className="border-b border-border/30">
                      <td className="whitespace-nowrap px-2 py-2 font-medium">{i.name}</td>
                      <td className="px-2 py-2 font-mono">{fmt(i.close)}</td>
                      {[i.chg, i.r5, i.r20, i.r60, i.r250, i.ytd].map((v, k) => <td key={k} className={cn("whitespace-nowrap px-2 py-2 font-mono", pctColor(v))}>{pctText(v)}</td>)}
                      <td className={cn("whitespace-nowrap px-2 py-2 font-mono", pctColor(i.offHigh))} title={i.high250Date ? `一年最高收盘 ${fmt(i.high250)}(${i.high250Date})` : undefined}>{pctText(i.offHigh)}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-xs">
                        {([["20", i.ma20], ["60", i.ma60], ["250", i.ma250]] as const).map(([n, ma]) => {
                          const a = aboveMa(i.close, ma);
                          return <span key={n} title={ma == null ? `${n} 日均线没算出来(日线不够)` : `${n} 日均线 ${fmt(ma)}`} className={cn("mr-1.5", a === null ? "text-muted-foreground" : a ? "text-danger" : "text-success")}>{a === null ? "—" : a ? "上" : "下"}</span>;
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-muted-foreground">N 日涨跌 = 最新收盘 ÷ N 个交易日前收盘 − 1;离一年高点 = 最新收盘 ÷ 250 日最高收盘 − 1;「上 / 下」= 收盘在均线上方 / 下方。{T.missing.length > 0 && <span className="text-warning"> 缺:{T.missing.join(";")}</span>}</p>
            </div>
          )}
        </GlassCard>

        <div className="mb-4 grid gap-3 lg:grid-cols-2">
          <GlassCard className="min-w-0">
            <BlockHead title="两市成交额(亿元)" page={pageMeta} id="trend" date={T?.amountDate ?? null}
              extra={T?.lastAmount != null && <span className="text-[11px] text-muted-foreground">{T.partial ? `今天盘中累计 ${yiText(T.lastAmount)}(灰色那根,还没收完)` : `最新 ${yiText(T.lastAmount)}${T.realtimeAt ? `(快照口径,取数于 ${T.realtimeAt})` : ""}`} · 20 日均 {yiText(T.ma20)} · 60 日均 {yiText(T.ma60)}</span>} />
            {!amountOption ? <Pending page={pageMeta} id="trend" done={ovDone} /> : <EChart option={amountOption} height={220} />}
            <p className="mt-1 text-[11px] text-muted-foreground">沪深两市成交额 = 上证指数成交额 + 深证综指成交额;虚线是{T?.partial ? "截至上一个交易日(不含今天没收完的)" : "截至最新一天"}的 20 / 60 日均值。{T?.realtimeAt && !T?.partial && "最后一根是腾讯快照口径(A 股个股逐只加总,官方逐日两侧都发布后自动替换)。"}</p>
          </GlassCard>
          <GlassCard className="min-w-0">
            <BlockHead title="两融余额(亿元)" page={pageMeta} id="margin" date={M?.date ?? null}
              extra={<span className="text-[11px] text-muted-foreground">T 日数据 T+1 发布</span>} />
            {!marginOption || !M ? <Pending page={pageMeta} id="margin" done={ovDone} /> : <>
              <EChart option={marginOption} height={160} />
              <div className="mt-2 grid grid-cols-3 gap-2">
                <Stat k="比 5 个交易日前" v={<span className={pctColor(M.chg5)}>{signedYi(M.chg5)}</span>} />
                <Stat k="比 20 个交易日前" v={<span className={pctColor(M.chg20)}>{signedYi(M.chg20)}</span>} />
                <Stat k="近 5 日融资净买入" v={<span className={pctColor(M.netBuy5)}>{signedYi(M.netBuy5)}</span>} sub={`融资余额占流通市值 ${pctPlain(M.floatPct, 2)}`} />
              </div>
            </>}
          </GlassCard>
        </div>

        <GlassCard>
          <BlockHead title="沪深300 估值与国债收益率" page={pageMeta} id="valuation" date={V?.date ?? null} />
          {!V ? <Pending page={pageMeta} id="valuation" done={ovDone} /> : <>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat k="市盈率(TTM)" v={V.pe != null ? `${fmt(V.pe)} 倍` : "—"} sub={`近十年分位 ${shareText(V.pePercentile)}`} />
              <Stat k="股息率" v={V.dy != null ? `${fmt(V.dy)}%` : "—"} sub={`市净率 ${fmt(V.pb)} 倍(近十年分位 ${shareText(V.pbPercentile)})`} />
              <Stat k="10 年国债收益率" v={V.y10 != null ? `${V.y10}%` : "—"} sub={V.y10Date ?? undefined} />
              <Stat k="差值(百分点)" v={V.dySpread != null ? `${V.dySpread > 0 ? "+" : ""}${V.dySpread}` : "—"} sub={`股息率 − 国债;盈利收益率 − 国债 ${V.eySpread == null ? "—" : `${V.eySpread > 0 ? "+" : ""}${V.eySpread}`}`} />
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">盈利收益率 = 1 ÷ 市盈率 = {V.ey != null ? `${V.ey}%` : "—"}。市盈率(TTM)、市净率、股息率是蛋卷基金口径(单一口径;分位 = 近十年),国债是中债国债收益率曲线。只是两组收益率的差,不是估值高低的判断。</p>
          </>}
        </GlassCard>
      </Section>

      {/* 5. 资金 */}
      <Section icon={Coins} title="资金去了哪" hint="行业资金 · 成交额居前 · 龙虎榜;客观公开榜单,非推荐 / 非预测">
        <GlassCard className="mb-4">
          <BlockHead title={`行业资金${F ? `(${F.source}口径)` : ""}`} page={pageMeta} id="board_flow" date={F?.date ?? null} />
          {!F || F.rows.length === 0 ? <Pending page={pageMeta} id="board_flow" done={ovDone} /> : (
            <div className="grid gap-4 md:grid-cols-2">
              {[
                { title: "净流入居前", icon: TrendingUp, color: "text-danger", rows: flowIn },
                { title: "净流出居前", icon: TrendingDown, color: "text-success", rows: flowOut },
              ].map((col) => (
                <div key={col.title}>
                  <h4 className={cn("mb-2 flex items-center gap-1.5 text-xs font-semibold", col.color)}><col.icon className="h-3.5 w-3.5" /> {col.title}</h4>
                  {col.rows.length === 0 ? <p className="text-xs text-muted-foreground">没有{col.title.slice(0, 3)}的行业</p> : (
                    <div className="space-y-1.5">
                      {col.rows.map((s, i) => (
                        <div key={s.name} className="flex items-center gap-3 border-b border-border/30 pb-1.5 text-sm last:border-0">
                          <span className="w-5 text-xs text-muted-foreground">{i + 1}</span>
                          <span className="flex-1 truncate" title={s.leader ? `领涨 ${s.leader}` : undefined}>{s.name}</span>
                          <span className={cn("font-mono text-xs", pctColor(s.pct))}>{pctText(s.pct)}</span>
                          <span className={cn("w-24 text-right font-mono text-xs", pctColor(s.net))}>{signedYi(s.net)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {F && <p className="mt-2 text-[11px] text-muted-foreground">{F.source === "新浪" ? "新浪口径:净额 = 流入 − 流出,行业是新浪自己的分类,和东财「主力净额」不是一个算法。" : "东财口径:主力净额(超大单 + 大单),全市场行业板块。"}按净额正负分流入 / 流出。</p>}
        </GlassCard>

        {/* 个股层面的资金流(与上一张的行业口径互补;口径写清是腾讯快照的主力净流入) */}
        <GlassCard className="mb-4">
          <BlockHead title="个股主力净额" page={pageMeta} id="stock_flow" date={SF?.date ?? null}
            extra={<span className="text-[11px] text-muted-foreground">腾讯快照口径(主力净流入)· 与东财「主力净额(超大单+大单)」不是同一套算法</span>} />
          {!SF ? <Pending page={pageMeta} id="stock_flow" done={ovDone} /> : (
            <div className="grid gap-4 md:grid-cols-2">
              {[
                { title: "净流入居前", icon: TrendingUp, color: "text-danger", rows: SF.inflow },
                { title: "净流出居前", icon: TrendingDown, color: "text-success", rows: SF.outflow },
              ].map((col) => (
                <div key={col.title}>
                  <h4 className={cn("mb-2 flex items-center gap-1.5 text-xs font-semibold", col.color)}><col.icon className="h-3.5 w-3.5" /> {col.title}</h4>
                  {col.rows.length === 0 ? <p className="text-xs text-muted-foreground">没有{col.title.slice(0, 3)}的个股</p> : (
                    <div className="space-y-1.5">
                      {col.rows.map((x, i) => (
                        <div key={x.code} className="flex items-center gap-3 border-b border-border/30 pb-1.5 text-sm last:border-0">
                          <span className="w-5 text-xs text-muted-foreground">{i + 1}</span>
                          <span className="flex-1 truncate">{x.name || x.code} <span className="text-xs text-muted-foreground">{x.code}</span></span>
                          <span className={cn("w-16 text-right font-mono text-xs", pctColor(x.pct))}>{pctText(x.pct)}</span>
                          <span className={cn("w-24 text-right font-mono text-xs", pctColor(x.net))}>{signedYi(x.net)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">主力净流入 = 腾讯快照按单笔金额分档算的「主力」口径(元),不是龙虎榜 / 席位口径,也不等于机构持仓变化;榜单只覆盖拿到页数的那些股票(缺页时按近似读)。</p>
        </GlassCard>

        <GlassCard className="mb-4">
          <BlockHead title="全市场成交额居前 20" page={pageMeta} id="turnover" date={TV?.date ?? null} />
          {!TV || TV.rows.length === 0 ? <Pending page={pageMeta} id="turnover" done={ovDone} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
                    {["#", "名称", "价格", "涨跌", "成交额", ...(hasMcap ? ["总市值"] : []), ...(hasIndustry ? ["行业"] : [])].map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {TV.rows.map((s, i) => (
                    <tr key={s.code} className="border-b border-border/30">
                      <td className="px-2 py-2 font-mono text-xs text-muted-foreground">{i + 1}</td>
                      <td className="whitespace-nowrap px-2 py-2"><span className="font-medium">{s.name || s.code}</span> <span className="text-xs text-muted-foreground">{s.code}</span></td>
                      <td className="px-2 py-2 font-mono">{fmt(s.price)}</td>
                      <td className={cn("px-2 py-2 font-mono", pctColor(s.pct))}>{pctText(s.pct)}</td>
                      <td className="whitespace-nowrap px-2 py-2 font-mono">{yiText(s.amount)}</td>
                      {hasMcap && <td className="whitespace-nowrap px-2 py-2 font-mono text-muted-foreground">{yiText(s.mcap)}</td>}
                      {hasIndustry && <td className="whitespace-nowrap px-2 py-2 text-xs text-muted-foreground">{s.industry}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard>
          <BlockHead title="龙虎榜·当天全部" page={pageMeta} id="dragon" date={D?.date ?? null}
            extra={D && <span className="text-[11px] text-muted-foreground">{D.stocks} 只上榜 · 清单 {D.rows.length} 条</span>} />
          {!D ? <Pending page={pageMeta} id="dragon" done={ovDone} /> : D.rows.length === 0 ? <p className="py-3 text-sm text-muted-foreground">这一天的榜单还没出(龙虎榜收盘后才发布)或为空。</p> : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <SegmentedToggle<DragonView> label="龙虎榜筛选" value={dragonView} onChange={setDragonView}
                  options={[
                    { key: "all", label: `全部 ${D.rows.length}` },
                    { key: "buy", label: `净买入 ${dragonBuyCount}` },
                    { key: "sell", label: `净卖出 ${dragonSellCount}` },
                  ]} />
                <button type="button" onClick={downloadDragonCsv}
                  className="inline-flex min-h-6 items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                  title="导出当天全部龙虎榜记录为 CSV">
                  <Download className="h-3.5 w-3.5" /> 导出全部 CSV
                </button>
              </div>
              <div tabIndex={0} role="region" aria-label="龙虎榜明细，可用方向键滚动" className="max-h-[34rem] overflow-auto rounded-lg border border-border/50">
                <table className="w-full min-w-[900px] text-sm">
                  <caption className="sr-only">当天全部龙虎榜记录；同一只股票的不同上榜原因分别列出，净额不相加</caption>
                  <thead className="sticky top-0 z-10 bg-background/95 text-xs text-muted-foreground backdrop-blur">
                    <tr className="border-b border-border/50 text-left">
                      {([["#", ""], ["股票", ""], ["涨跌", ""], ["榜单净买", "text-right"], ["游资净买", "text-right"], ["上榜原因", ""]] as const).map(([h, cls]) => <th key={h} scope="col" className={cn("whitespace-nowrap px-2 py-2 font-medium", cls)}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {dragonRows.map((x, i) => (
                      <tr key={`${x.code}|${x.reason}`} className="border-b border-border/30 last:border-0">
                        <td className="px-2 py-2 font-mono text-xs text-muted-foreground">{i + 1}</td>
                        <td className="whitespace-nowrap px-2 py-2"><span className="font-medium">{x.name || x.code}</span> <span className="text-xs text-muted-foreground">{x.code}</span></td>
                        <td className={cn("whitespace-nowrap px-2 py-2 font-mono text-xs", pctColor(x.pct))}>{pctText(x.pct)}</td>
                        <td className={cn("whitespace-nowrap px-2 py-2 text-right font-mono text-xs", pctColor(x.net))}>{signedYi(x.net)}</td>
                        <td className={cn("whitespace-nowrap px-2 py-2 text-right font-mono text-xs", pctColor(x.hotMoney))}>{signedYi(x.hotMoney)}</td>
                        <td className="min-w-[24rem] px-2 py-2 text-xs leading-5 text-muted-foreground">{x.reason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                展示当天全部榜单；同一只股票的不同上榜原因分别保留，净额不相加。
                {D.entries > D.rows.length && ` 取数层共 ${D.entries} 条，同代码同原因重复上报已合并为 ${D.rows.length} 条。`}
              </p>
            </>
          )}
        </GlassCard>
      </Section>

      <p className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground"><Landmark className="h-3.5 w-3.5" /> <BarChart3 className="h-3.5 w-3.5" /> 数据来自东财、腾讯、新浪、同花顺、蛋卷基金、中债等公开来源,各块标了自己的数据日与口径。</p>
      <Disclaimer />
    </div>
  );
}
