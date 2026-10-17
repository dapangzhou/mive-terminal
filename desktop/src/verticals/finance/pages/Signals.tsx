import { Fragment, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Thermometer, RefreshCw, Loader2, AlertCircle, Info, Gauge, CalendarClock, History, LineChart,
  Factory, MemoryStick, Boxes, Ship, Users, ClipboardList, Scale, TrendingUp, Landmark, Search, Sparkles, ExternalLink,
} from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { useArchiveThenRefresh } from "../../../core/data/useArchiveThenRefresh";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { EChart } from "@/components/ui/EChart";
import {
  api, iwencaiColumns, type GpuRentData, type GpuSpot, type ForwardMonth,
  type TwRevenueData, type DramData, type CommodityData, type FreightData, type HiringData,
  type PreannounceData, type BoardValuationData, type ChainFuturesData,
  type MacroData, type SurveyData, type IwencaiQueryData, type IwencaiSearchData, type SignalEnvelopeMeta,
} from "@/lib/api";
import { ApiError } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { cnDateTime, cnMonthDayClock } from "@/lib/time";
// 百分比格式化全垂类一份(2026-10-16 全检十一):占比/概率=0..1 小数(pctShare)、宏观读数=百分数(pctPlain)、涨跌幅=百分数带号(pctValue)
import { pctPlain, pctShare, pctValue } from "@/lib/pct";

// 产业信号:每期从公开零鉴权数据源移植一个「一句话信号」小栏目,逐期在此添加。
// 2026-10-15:1 → 6 个(台系月营收 / 存储现货 / 上游大宗 / 集装箱运价 / 招聘信号);
// 同日再补两个 **A 股本体的**栏目(业绩预告 / 板块估值)—— 前面那些多是境外代理信号,这一层是 A 股自己的读数。
// 栏目多了以后按两组排(2026-10-16):「价格与实物面」= 产业链的价格 / 库存 / 需求读数;
// 「公司 · 资金 · 宏观」= 公司公告、板块估值、宏观与注意力。**分组只影响入口排版,不影响各栏目口径。**
// 2026-10-16 新增第 11 个:问财(自然语言查询,同花顺官方 API)—— **按需查询**,打开栏目不自动跑(官方额度约 100 次/日)。
const TABS = [
  { key: "gpu-rent", group: "价格与实物面", label: "GPU租金", icon: Thermometer, desc: "近一年走势 + 现货中位价 + 远期资金预期" },
  { key: "tw-revenue", group: "价格与实物面", label: "台系月营收", icon: Factory, desc: "链上 12 家锚点的法定月营收(环比 / 同比 / 累计同比;滞后约 10 天)" },
  { key: "dram", group: "价格与实物面", label: "存储现货", icon: MemoryStick, desc: "DRAM 颗粒 + NAND 晶圆现货价(官方页读数;走势线为社区转录)" },
  { key: "commodity", group: "价格与实物面", label: "上游大宗", icon: Boxes, desc: "上期所主力合约:沪铜 / 沪锡 / 沪铝 / 沪镍(看 30 日方向)" },
  { key: "freight", group: "价格与实物面", label: "集装箱运价", icon: Ship, desc: "SCFI / CCFI 综合 + SCFIS 欧洲 / 美西(出口景气,周频)" },
  { key: "chain-futures", group: "价格与实物面", label: "产业链期货", icon: TrendingUp, desc: "同花顺官方:碳酸锂/硅料/玻璃/铜铝镍锡 的现货基差 + 注册仓单 + 多空持仓 + 席位" },
  { key: "preannounce", group: "公司 · 资金 · 宏观", label: "A股业绩预告", icon: ClipboardList, desc: "最新报告期:披露进度 / 类型分布 / 预喜率 / 同比中位 + 两端榜单" },
  { key: "valuation", group: "公司 · 资金 · 宏观", label: "A股板块估值", icon: Scale, desc: "东财行业板块 PE/PB 三点对比(当前/一月前/一年前)+ 亏损家数占比(盈利面)" },
  { key: "macro", group: "公司 · 资金 · 宏观", label: "中国宏观", icon: Landmark, desc: "统计局口径月报:PMI(制造/非制造)· PPI · CPI · GDP 与近 24 期走势" },
  { key: "survey", group: "公司 · 资金 · 宏观", label: "机构调研", icon: Search, desc: "近一天 A 股机构调研:记录数 / 涉及公司 / 被调研最多的公司" },
  { key: "hiring", group: "公司 · 资金 · 宏观", label: "招聘信号", icon: Users, desc: "产业锚点公司公开在招岗位(招聘意图,不是产能)" },
  { key: "iwencai", group: "公司 · 资金 · 宏观", label: "问财查询", icon: Sparkles, desc: "自然语言问 A 股数据 / 研报公告新闻(同花顺官方 API;按需查询,约 100 次/日额度)" },
];
const TAB_GROUPS = ["价格与实物面", "公司 · 资金 · 宏观"];

// 各型号折线颜色（主题橙留给旗舰 B200；中性灰文字两种主题下都可读）
const GPU_COLORS: Record<string, string> = {
  "B200": "#f97316", "H100 SXM": "#0ea5e9", "A100 SXM4": "#a78bfa",
};
const AXIS_COLOR = "#78716c";
const SPLIT_COLOR = "rgba(120,113,108,.18)";
const TOOLTIP_STYLE = {
  backgroundColor: "rgba(28,25,23,.92)", borderColor: "rgba(120,113,108,.3)",
  textStyle: { color: "#e7e5e4", fontSize: 12 },
};

// 数据是旧值回填（本轮抓取失败）时的提示徽标
function StaleBadge({ observedAt, fetchError }: { observedAt?: string | null; fetchError?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] text-warning"
      title={fetchError ? `本轮抓取失败：${fetchError}` : undefined}
    >
      <History className="h-3 w-3" /> 本轮抓取失败 · 显示 {observedAt || "上次"} 的数据
    </span>
  );
}

function SpotCard({ g }: { g: GpuSpot }) {
  if (g.err) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <div className="font-mono text-sm font-semibold">{g.gpu}</div>
        <p className="mt-2 flex items-start gap-1.5 text-xs text-destructive">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> 抓取失败：{g.err}
        </p>
      </div>
    );
  }
  if (g.unavailable) {
    return (
      <div className="rounded-xl border border-border/60 bg-muted/20 p-4">
        <div className="flex items-center justify-between">
          <span className="font-mono text-sm font-semibold">{g.gpu}</span>
          {g.stale && <StaleBadge observedAt={g.observed_at} fetchError={g.fetch_error} />}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{g.note || "当前无在租报价"}</p>
        <p className="mt-1 text-[11px] text-muted-foreground/60">这是市场状态，不是数据故障。</p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-primary/25 bg-primary/5 p-4">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-mono text-sm font-semibold">
          <span className="h-2 w-2 rounded-full" style={{ background: GPU_COLORS[g.gpu] || "#f97316" }} />
          {g.gpu}
        </span>
        {g.stale && <StaleBadge observedAt={g.observed_at} fetchError={g.fetch_error} />}
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-3xl font-extrabold tracking-tight text-primary">${g.median?.toFixed(2)}</span>
        <span className="text-xs text-muted-foreground">/卡·时（中位）</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span>
          = 上方曲线最新点
          {g.asof_ts != null && `（${cnMonthDayClock(g.asof_ts * 1000)} 观测）`}
        </span>
        {g.available_gpus != null && g.total_gpus != null && g.total_gpus > 0 && (
          <span>
            可租 {g.available_gpus} / 共 {g.total_gpus} 张（{pctShare(1 - g.available_gpus / g.total_gpus, 0)} 在租）
          </span>
        )}
      </div>
    </div>
  );
}

// 远期单月：一句话总结 + 概率分布柱图
function ForwardMonthPanel({ m }: { m: ForwardMonth }) {
  const im = m.implied_median;
  const impliedText = !im ? null
    : im.bound === "exact" ? `$${im.value.toFixed(2)}`
    : im.bound === "above" ? `高于 $${im.value}（最高档之上）`
    : `低于 $${im.value}（最低档之下）`;
  const mlIndex = m.distribution.findIndex((b) => b.label === m.most_likely.label);

  const option = useMemo(() => ({
    grid: { left: 44, right: 16, top: 24, bottom: 44 },
    tooltip: {
      trigger: "axis" as const, ...TOOLTIP_STYLE,
      valueFormatter: (v: unknown) => `${v}%`,
    },
    xAxis: {
      type: "category" as const,
      data: m.distribution.map((b) => b.label),
      axisLabel: { color: AXIS_COLOR, fontSize: 10, rotate: 32 },
      axisLine: { lineStyle: { color: SPLIT_COLOR } },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value" as const,
      axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "{value}%" },
      splitLine: { lineStyle: { color: SPLIT_COLOR } },
    },
    series: [{
      name: "概率", type: "bar" as const, barMaxWidth: 34,
      data: m.distribution.map((b, i) => ({
        value: +(b.p * 100).toFixed(1),
        itemStyle: { color: i === mlIndex ? "#f97316" : "rgba(249,115,22,.32)", borderRadius: [4, 4, 0, 0] },
      })),
    }],
  }), [m, mlIndex]);

  return (
    <div>
      {/* 一句话总结：预期多少钱 + 概率多少 */}
      <div className="mb-3 rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-sm leading-relaxed">
        市场当前对 <b className="font-mono">{m.month}</b> 月均租金（B200）的预期：
        {impliedText && <>中位约 <b className="text-primary">{impliedText}</b>/卡·时，</>}
        最可能落在 <b className="text-primary">{m.most_likely.label}</b>
        （概率 <b className="text-primary">{pctShare(m.most_likely.p, 0)}</b>）。
        <span className="text-xs text-muted-foreground">
          按 Ornn 跨平台指数的整月平均结算——是「整月均价」，与上方「此刻」的现货挂单价口径不同，数值不能直接对比。
        </span>
      </div>
      <EChart option={option} height={230} />
      <p className="mt-1 text-center text-[11px] text-muted-foreground/60">
        {m.month} 月均租金落在各价位区间的预期概率 · {m.close_date} 结算
      </p>
    </div>
  );
}

function GpuRentPanel() {
  const [activeMonth, setActiveMonth] = useState(0);

  // 打开先给存档、后台再刷（见 core/data/useArchiveThenRefresh）：
  // 这一页要拉一年曲线 + 三张卡的挂单数 + 十几个远期合约，干等好几十秒没有必要。
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<GpuRentData>((r) => (r ? api.gpuRentRefresh() : api.gpuRent()), []);

  const hasData = !!data?.generated_at;
  const fw = data?.forward;
  const months = fw?.months || [];
  const month = months[Math.min(activeMonth, Math.max(months.length - 1, 0))];
  const histGpus = data?.history?.gpus || [];
  const histStale = histGpus.filter((g) => g.stale);

  // 主图：近一年三条日线。刻意不把 Kalshi 远期画进来——它按 Ornn 指数「整月平均」
  // 结算，与 Vast 日中位是两个市场两种口径，拼在一条线上会误导（实测就被看出"冲突"）。
  const trendOption = useMemo(() => {
    const series: Record<string, unknown>[] = histGpus
      .filter((g) => g.points && g.points.length > 0)
      .map((g) => ({
        name: g.gpu, type: "line", showSymbol: false,
        data: g.points!.map(([t, v]) => [t * 1000, v]),
        lineStyle: { width: 1.8 }, itemStyle: { color: GPU_COLORS[g.gpu] || "#f97316" },
        emphasis: { focus: "series" },
      }));
    return {
      grid: { left: 44, right: 20, top: 40, bottom: 28 },
      legend: { top: 4, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 16 },
      tooltip: {
        trigger: "axis" as const, ...TOOLTIP_STYLE,
        valueFormatter: (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : `${v}`),
      },
      xAxis: {
        type: "time" as const,
        axisLabel: { color: AXIS_COLOR, fontSize: 10 },
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "${value}" },
        splitLine: { lineStyle: { color: SPLIT_COLOR } },
      },
      series,
    };
  }, [histGpus]);

  const settledText = (fw?.settled || [])
    .map((s) => `${s.month} 实际落在 ${s.lo != null && s.hi != null ? `$${s.lo}~${s.hi}` : s.lo != null ? `≥$${s.lo}` : `<$${s.hi}`} 档`)
    .join(" · ");

  // 预期曲线（term structure）：已结算月的实际落点 + 各在市结算月的隐含预期中位。
  // 两段都是 Ornn 指数「月均」口径——同一把尺子，连成一条时间线是合法的
  // （与 Vast 日中位历史曲线不同口径，所以这张图独立放在远期区、不与上方主图混）。
  const curveOption = useMemo(() => {
    // 只画有完整区间的结算月：单边结果（全 yes / 全 no）只是「高于/低于某档」的
    // 开放区间，画成精确点就是把边界当实际值——那些月留在下方文字行里表述
    const actual = (fw?.settled || [])
      .filter((s) => s.lo != null && s.hi != null)
      .map((s) => ({ month: s.month, mid: (s.lo! + s.hi!) / 2 }));
    const expected = months
      .filter((m) => m.implied_median?.bound === "exact")
      .map((m) => ({ month: m.month, mid: m.implied_median!.value }));
    const cats = [...new Set([...actual.map((a) => a.month), ...expected.map((e) => e.month)])].sort();
    const lastActualIdx = actual.length ? cats.indexOf(actual[actual.length - 1]!.month) : -1;
    const actualData = cats.map((c) => actual.find((a) => a.month === c)?.mid ?? null);
    // 预期线从最后一个实际点起笔，视觉上连续
    const expectedData = cats.map((c, i) => {
      const e = expected.find((x) => x.month === c);
      if (e) return e.mid;
      return i === lastActualIdx ? actual[actual.length - 1]!.mid : null;
    });
    return {
      grid: { left: 44, right: 20, top: 34, bottom: 28 },
      legend: { top: 2, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 16 },
      tooltip: {
        trigger: "axis" as const, ...TOOLTIP_STYLE,
        valueFormatter: (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : "—"),
      },
      xAxis: {
        type: "category" as const, data: cats,
        axisLabel: { color: AXIS_COLOR, fontSize: 10, rotate: 28 },
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
      },
      yAxis: {
        type: "value" as const, scale: true,
        axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "${value}" },
        splitLine: { lineStyle: { color: SPLIT_COLOR } },
      },
      series: [
        {
          name: "已结算月实际（区间中点）", type: "line" as const, data: actualData,
          symbol: "circle", symbolSize: 7, lineStyle: { width: 2 },
          itemStyle: { color: "#8095b5" }, connectNulls: false,
        },
        {
          name: "市场预期中位", type: "line" as const, data: expectedData,
          symbol: "circle", symbolSize: 5, lineStyle: { width: 2, type: "dashed" as const },
          itemStyle: { color: "#f97316" }, connectNulls: false,
        },
      ],
    };
  }, [fw, months]);
  const hasCurve = months.some((m) => m.implied_median?.bound === "exact");

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{hasData ? `更新于 ${cnDateTime(data!.generated_at)}` : "历史 / 现货 / 远期三条腿，都来自零鉴权公开接口"}</span>
          {/* 🔴 先给存档、后台刷 ⇒ 用户必须看得出他现在看的是哪一份 */}
          {refreshing && hasData && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
              <Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）
            </span>
          )}
          {loading && <span className="text-[11px]">正在取…（这一页还没有存档）</span>}
          {staleNote && <span className="text-[11px] text-warning">{staleNote}</span>}
        </span>
        <button onClick={refresh} disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {refreshing ? "抓取中…（远期 123 张合约逐档拉取，约 1 分钟）" : "刷新"}
        </button>
      </div>

      {err && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" /> {err}
        </div>
      )}
      {data?.errors && data.errors.length > 0 && (
        <div className="mb-3 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
          <p className="mb-1 font-medium">本轮有数据源抓取失败（对应区块显示上一次的数据）：</p>
          {data.errors.map((e, i) => <p key={i}>· {e}</p>)}
        </div>
      )}

      {!hasData && !err ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">
          还没有抓取数据，点上方<b className="text-foreground">「刷新」</b>拉取（约 30 秒）。
        </div>
      ) : hasData && (
        <>
          {/* ① 近一年走势 */}
          <div className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
            <LineChart className="h-4 w-4 text-primary" /> 近一年租金走势 · 每日中位价
            {histStale.length > 0 && <StaleBadge observedAt={histStale[0]!.observed_at} fetchError={histStale[0]!.fetch_error} />}
          </div>
          <p className="mb-2 text-[11px] text-muted-foreground/70">
            {data!.history_source}
          </p>
          {histGpus.some((g) => g.points?.length) ? (
            <EChart option={trendOption} height={320} />
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground/60">
              历史序列暂不可用{histGpus.find((g) => g.err) ? `：${histGpus.find((g) => g.err)!.err}` : ""}
            </p>
          )}

          {/* ② 现货 */}
          <div className="mb-1.5 mt-6 flex items-center gap-1.5 text-sm font-semibold">
            <Gauge className="h-4 w-4 text-primary" /> 现货租金 · 最新观测值
          </div>
          <p className="mb-3 text-[11px] text-muted-foreground/70">{data!.spot_source}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {data!.spot.gpus.map((g) => <SpotCard key={g.gpu} g={g} />)}
          </div>

          {/* ③ 远期 */}
          <div className="mb-1.5 mt-6 flex items-center gap-1.5 text-sm font-semibold">
            <CalendarClock className="h-4 w-4 text-primary" /> 远期 · 全球资金的预期概率（仅 B200）
            {fw?.stale && <StaleBadge observedAt={fw.observed_at} fetchError={fw.fetch_error} />}
          </div>
          <p className="mb-3 text-[11px] text-muted-foreground/70">
            {data!.forward_source}
            {fw?.n_contracts != null && ` · 在市合约 ${fw.n_contracts} 张 · 有报价结算月 ${months.length} 个${
              fw.n_months != null && fw.n_months > months.length ? `（另 ${fw.n_months - months.length} 个月暂无报价）` : ""}`}
          </p>
          {fw?.err ? (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> 抓取失败：{fw.err}
            </p>
          ) : fw?.unavailable ? (
            <p className="text-sm text-muted-foreground">{fw.note}（市场状态，非故障）</p>
          ) : months.length > 0 ? (
            <>
              {/* 预期曲线：远期是涨是跌一眼看清（实线=已结算实际，虚线=各月预期中位，同为月均口径） */}
              {hasCurve && (
                <div className="mb-4">
                  <EChart option={curveOption} height={240} />
                  <p className="mt-1 text-center text-[11px] text-muted-foreground/60">
                    同一把尺子（Ornn 指数月均）：实线 = 已结算月的实际落点（取区间中点），虚线 = 各结算月的市场预期中位
                  </p>
                </div>
              )}
              <div className="mb-3 flex flex-wrap gap-2">
                {months.map((m, i) => (
                  <button key={m.month} onClick={() => setActiveMonth(i)}
                    className={cn(
                      "rounded-full border px-3 py-1 font-mono text-xs transition-colors",
                      i === Math.min(activeMonth, months.length - 1)
                        ? "border-primary bg-primary/15 font-medium text-primary shadow-glow"
                        : "border-primary/25 text-muted-foreground hover:border-primary/60 hover:text-foreground",
                    )}>
                    {m.month}
                  </button>
                ))}
              </div>
              {month && <ForwardMonthPanel m={month} />}
              {settledText && (
                <p className="mt-3 text-[11px] text-muted-foreground/70">
                  已结算月份（月均实际落点，可与上方历史曲线互证）：{settledText}
                </p>
              )}
            </>
          ) : fw?.lowest ? (
            <p className="text-sm leading-6 text-muted-foreground">
              <span className="font-mono text-foreground">{fw.lowest.month}</span> 合约月：公开预期市场给出的「月均租价低于最低档{" "}
              <span className="font-mono text-foreground">${fw.lowest.strike_usd}</span>/卡时」的概率约{" "}
              <span className="font-mono text-foreground">{pctShare(fw.lowest.p_below)}</span>。
              <span className="block text-[11px] text-muted-foreground/70">只有这一个读数：这次没取到逐档阶梯，不画分布、不算中位数。</span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">这次的取数结果里没有远期这一项。</p>
          )}

          {/* ④ 怎么读 */}
          <div className="mt-6 rounded-xl border border-border/60 bg-muted/20 p-4">
            <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
              <Info className="h-4 w-4 text-primary" /> 怎么读这组数（三条口径边界）
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">
              {data!.how_to_read.map((h, i) => <li key={i}>{h}</li>)}
            </ol>
          </div>
        </>
      )}
    </div>
  );
}

/* ==================== 新增五栏目(2026-10-15)的共用件 ==================== */

// A 股红涨绿跌(与整个看板一致);没有数是灰色,不兜 0
const upDown = (v: number | null | undefined) =>
  v == null ? "text-muted-foreground/60" : v > 0 ? "text-danger" : v < 0 ? "text-success" : "text-muted-foreground";
// 涨跌幅(已经是百分数):实现统一在 lib/pct.ts;这里保留默认 1 位的本页习惯
const pctText = (v: number | null | undefined, digits = 1) => pctValue(v, digits);

/** 各栏目头顶那一行:更新于 / 刷新中 / 存档提示 / 失败横幅;错误与护栏一并透出 */
function PanelShell({ meta, refreshing, staleNote, err, onRefresh, hint, children }: {
  meta: SignalEnvelopeMeta | null;
  refreshing: boolean; staleNote: string | null; err: string | null;
  onRefresh: () => void; hint?: string; children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{meta?.generated_at ? `更新于 ${cnDateTime(meta.generated_at)}` : (hint || "全部读数来自零鉴权公开接口")}</span>
          {refreshing && meta && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
              <Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）
            </span>
          )}
          {staleNote && <span className="text-[11px] text-warning">{staleNote}</span>}
        </span>
        <button onClick={onRefresh} disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {refreshing ? "抓取中…" : "刷新"}
        </button>
      </div>
      {err && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" /> {err}
        </div>
      )}
      {meta && meta.errors.length > 0 && (
        <div className="mb-3 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
          <p className="mb-1 font-medium">本轮有部分取数失败（对应位置显示失败原因或上一次的数据）：</p>
          {meta.errors.map((e, i) => <p key={i}>· {e}</p>)}
        </div>
      )}
      {meta && meta.degraded && (
        <p className="mb-3 text-[11px] text-warning">降级说明：{meta.degraded}</p>
      )}
      {children}
    </div>
  );
}

/** 读法护栏:取数层原样下发,必须与数字同屏(各栏目口径陷阱不同) */
function GuardBox({ guard, extra }: { guard: string; extra?: string }) {
  if (!guard) return null;
  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-muted/20 p-3.5">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
        <Info className="h-3.5 w-3.5 text-primary" /> 怎么读这组数
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{guard}</p>
      {extra && <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground/70">{extra}</p>}
    </div>
  );
}

/* ---------- ① 台系月营收(12 家锚点) ---------- */

function TwRevenuePanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<TwRevenueData>((r) => (r ? api.twRevenueRefresh() : api.twRevenue()), []);

  // 同比横条:链上不同环节并排看 —— 单看一家会归错因(护栏里写着)
  const option = useMemo(() => {
    const cs = data?.companies ?? [];
    return {
      grid: { left: 96, right: 46, top: 8, bottom: 24 },
      tooltip: { trigger: "axis" as const, ...TOOLTIP_STYLE, valueFormatter: (v: unknown) => (typeof v === "number" ? `${v}%` : "—") },
      xAxis: {
        type: "value" as const, axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "{value}%" },
        splitLine: { lineStyle: { color: SPLIT_COLOR } },
      },
      yAxis: {
        type: "category" as const, data: cs.map((c) => c.ticker),
        axisLabel: { color: AXIS_COLOR, fontSize: 10 }, axisLine: { lineStyle: { color: SPLIT_COLOR } }, axisTick: { show: false },
      },
      series: [{
        name: "同比", type: "bar" as const, barMaxWidth: 14,
        data: cs.map((c) => ({
          value: c.yoy_pct,
          itemStyle: { color: c.yoy_pct == null ? "rgba(120,113,108,.3)" : c.yoy_pct >= 0 ? "#ef4444" : "#22c55e", borderRadius: [0, 3, 3, 0] },
        })),
        label: { show: true, position: "right" as const, color: AXIS_COLOR, fontSize: 10, formatter: (p: { value: number | null }) => p.value == null ? "—" : `${p.value}%` },
      }],
    };
  }, [data]);

  const cs = data?.companies ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="12 家台系锚点公司的法定月营收（FinMind 零鉴权公开接口）">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">
          正在取数…（12 家锚点逐家取，第一次打开约 10 秒）
        </div>
      ) : cs.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到任何公司的月营收。</p>
      ) : (
        <>
          {data?.differential && (
            <div className="mb-3 rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs leading-relaxed">
              <b>链条差分读法：</b>{data.differential}
            </div>
          )}
          <EChart option={option} height={Math.max(220, cs.length * 26)} />
          <p className="mt-1 text-center text-[11px] text-muted-foreground/60">各锚点当月营收同比（%）；按链上环节排列，单看一家不能归因整条链</p>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">公司（代码）</th>
                  <th className="py-1.5 pr-2 font-medium">链上位置</th>
                  <th className="py-1.5 pr-2 text-right font-medium">月营收</th>
                  <th className="py-1.5 pr-2 text-right font-medium">环比</th>
                  <th className="py-1.5 pr-2 text-right font-medium">同比</th>
                  <th className="py-1.5 pr-2 text-right font-medium">累计同比</th>
                  <th className="py-1.5 text-right font-medium">资料期</th>
                </tr>
              </thead>
              <tbody>
                {cs.map((c) => {
                  const role = c.name.match(/\(([^;)]*)/)?.[1] ?? "";
                  const short = c.name.split("·")[0] ?? c.name;
                  return (
                    <tr key={c.ticker} className="border-b border-border/30 last:border-0">
                      <td className="py-1.5 pr-2 font-mono">{short}<span className="ml-1 text-muted-foreground/60">{c.ticker}</span></td>
                      <td className="py-1.5 pr-2 text-muted-foreground">{role}</td>
                      <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{c.revenue_yi == null ? "—" : c.revenue_yi.toLocaleString("zh-CN")} 亿</td>
                      <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(c.mom_pct))}>{pctText(c.mom_pct)}</td>
                      <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(c.yoy_pct))}>{pctText(c.yoy_pct)}</td>
                      <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(c.cum_yoy_pct))}>{pctText(c.cum_yoy_pct)}</td>
                      <td className="py-1.5 text-right font-mono text-muted-foreground">{c.period || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground/60">
            月营收单位：亿新台币（TWD）。每月 10 日前披露，滞后约 10 天；「累计同比」= 年初至今累计对去年同期的变化。
          </p>
          <GuardBox guard={data?.guard ?? ""} extra="台光×金像电的差分读法在表上方；四个材料 / 器件锚点（台光 / 金像电 / 台燿 / 联亚）体量小，看方向不看绝对值。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ② 存储现货(DRAM / NAND) ---------- */

function DramPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<DramData>((r) => (r ? api.dramRefresh() : api.dram()), []);

  const trendOption = useMemo(() => {
    const lines = data?.trend ?? [];
    const lineColors = ["#0ea5e9", "#a78bfa", "#34d399", "#f97316"];
    return {
      grid: { left: 48, right: 18, top: 28, bottom: 26 },
      legend: { top: 0, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 16 },
      tooltip: {
        trigger: "axis" as const, ...TOOLTIP_STYLE,
        valueFormatter: (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : "—"),
      },
      xAxis: { type: "time" as const, axisLabel: { color: AXIS_COLOR, fontSize: 10 }, axisLine: { lineStyle: { color: SPLIT_COLOR } } },
      yAxis: { type: "value" as const, scale: true, axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "${value}" }, splitLine: { lineStyle: { color: SPLIT_COLOR } } },
      series: lines.map((l, i) => ({
        name: l.key, type: "line" as const, showSymbol: false, data: l.points,
        lineStyle: { width: 1.8 }, itemStyle: { color: lineColors[i % lineColors.length] },
        emphasis: { focus: "series" as const },
      })),
    };
  }, [data]);

  const items = data?.items ?? [];
  const official = items.some((i) => i.source_kind === "official");
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="TrendForce 公开现货页（官方）；走势线来自社区转录仓">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…</div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到任何现货读数。</p>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span className={cn("rounded-full px-2 py-0.5", official ? "bg-primary/10 text-primary" : "bg-warning/15 text-warning")}>
              {official ? "官方现货页读数（主口径）" : "官方页本次未取到：退回社区转录（口径降级）"}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">品类</th>
                  <th className="py-1.5 pr-2 font-medium">规格 / 用途</th>
                  <th className="py-1.5 pr-2 text-right font-medium">现货均价</th>
                  <th className="py-1.5 pr-2 text-right font-medium">较上一时段</th>
                  <th className="py-1.5 pr-2 text-right font-medium">约 7 日</th>
                  <th className="py-1.5 pr-2 text-right font-medium">约 30 日</th>
                  <th className="py-1.5 text-right font-medium">资料期</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.key} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-2 font-mono">{it.key}</td>
                    <td className="py-1.5 pr-2 text-muted-foreground">{it.product}{it.stale && <span className="ml-1 text-warning">（资料已陈旧）</span>}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{it.price == null ? "—" : `$${it.price}`}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.session_chg_pct))}>{pctText(it.session_chg_pct, 2)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.chg7_pct))}>{pctText(it.chg7_pct, 2)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.chg30_pct))}>{pctText(it.chg30_pct, 2)}</td>
                    <td className="py-1.5 text-right font-mono text-muted-foreground">{it.date || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground/60">
            单位：美元/颗（DRAM 颗粒 / NAND 晶圆）。「较上一时段」= 官方页 Session Change 列（相对上一交易时段，基点日期官方不给）；约 7 / 30 日只有退回社区转录序列时才有。
          </p>
          {(data?.trend?.length ?? 0) > 0 && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold">走势线（社区转录的 DRAMeXchange 日序列）</p>
              <EChart option={trendOption} height={230} />
              <p className="mt-1 text-[11px] text-muted-foreground/60">
                这条线来自社区仓转录，不是上面官方表的同一经手方 —— 两边只在同口径时可比，官方表可用时以官方为准。
              </p>
            </div>
          )}
          <GuardBox guard={data?.guard ?? ""} extra={data?.trendGuard ?? ""} />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ③ 上游大宗(上期所主力合约) ---------- */

function CommodityPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<CommodityData>((r) => (r ? api.commodityRefresh() : api.commodity()), []);
  const items = data?.items ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="上期所官方逐日行情（主力合约收盘；零鉴权）">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…</div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到任何品种。</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">品种</th>
                  <th className="py-1.5 pr-2 font-medium">为什么看它</th>
                  <th className="py-1.5 pr-2 text-right font-medium">主力收盘</th>
                  <th className="py-1.5 pr-2 text-right font-medium">较上一交易日</th>
                  <th className="py-1.5 pr-2 text-right font-medium">约 7 日</th>
                  <th className="py-1.5 pr-2 text-right font-medium">约 30 日</th>
                  <th className="py-1.5 text-right font-medium">交易日</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.symbol} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-2 font-mono">{it.name}<span className="ml-1 text-muted-foreground/60">{it.symbol}</span></td>
                    <td className="py-1.5 pr-2 text-muted-foreground">{it.use}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{it.price == null ? "—" : it.price.toLocaleString("zh-CN")}<span className="ml-1 text-muted-foreground/60">{it.unit}</span></td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.chg1_pct))}>{pctText(it.chg1_pct, 2)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.chg7_pct))}>{pctText(it.chg7_pct, 2)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.chg30_pct))}>{pctText(it.chg30_pct, 2)}</td>
                    <td className="py-1.5 text-right font-mono text-muted-foreground">{it.date || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground/60">
            主力合约 = 当日持仓量最大的合约（不是连续合约，换月那天序列会跳一次）。工业硅（广期所）本部署拿不到，缺这一项会显示在上方失败清单里。
          </p>
          <GuardBox guard={data?.guard ?? ""} />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ④ 集装箱运价(SCFI / CCFI / SCFIS) ---------- */

function FreightPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<FreightData>((r) => (r ? api.freightRefresh() : api.freight()), []);
  const items = data?.items ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="上海航运交易所公开接口（境内源，经数据层中继取数）">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…（经中继到境内取，约 5 秒）</div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到任何运价指数。</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {items.map((it) => (
              <div key={it.key} className="rounded-xl border border-border/60 bg-muted/10 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">{it.label || it.key}</span>
                  {it.cadence && <span className="rounded-full bg-muted/40 px-2 py-0.5 text-[10px] text-muted-foreground">{it.cadence}发布</span>}
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-2xl font-extrabold tracking-tight text-foreground">{it.value == null ? "—" : it.value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
                  <span className="text-xs text-muted-foreground">点</span>
                  <span className={cn("ml-auto font-mono text-sm tabular-nums", upDown(it.chg_pct))}>{pctText(it.chg_pct, 2)}</span>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {it.date && <>本期 {it.date}</>}
                  {it.prevDate && <> · 对比上一期 {it.prevDate}</>}
                </p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground/60">
            SCFI / CCFI 是综合指数（周频，每周五发布）；SCFIS 是结算运价指数（每周一发布，欧洲 / 美西两条是集运指数期货的结算标的）。“上一期”可能隔着一周甚至一个长假，涨跌按实际间隔读。
          </p>
          <GuardBox guard={data?.guard ?? ""} />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑤ 招聘信号(锚点公司在招岗位) ---------- */

const HIRING_BUCKET_LABELS: Record<string, string> = {
  mfg: "制造 / 运营", optical: "光 / 互连", hw: "封装 / 硬件", infra: "算力 / 基础设施",
};

function HiringPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<HiringData>((r) => (r ? api.hiringRefresh() : api.hiring()), []);
  const items = data?.items ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="锚点公司官方 ATS 公开 job board（Greenhouse / Ashby，零鉴权）">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…</div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">
          这一期没有可用锚点（未接入 ≠ 零岗位）{data?.warnings?.length ? `：${data.warnings[0]}` : ""}
        </p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-primary">
              锚点覆盖 {data?.anchorsOk ?? "—"}/{data?.anchorsExpected ?? "—"} 家
            </span>
            {data?.anchorsFailed?.length ? <span className="text-warning">未接入：{data.anchorsFailed.join("、")}（未接入 ≠ 零岗位）</span> : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {items.map((it) => (
              <div key={it.key} className="rounded-xl border border-border/60 bg-muted/10 p-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-semibold">{it.name}</span>
                  <span className="text-[10px] text-muted-foreground">{it.ats}:{it.slug}</span>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{it.role}</p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-2xl font-extrabold tracking-tight text-foreground">{it.open_roles ?? "—"}</span>
                  <span className="text-xs text-muted-foreground">个在招岗位</span>
                  {it.zero_unverified && <span className="text-[10px] text-warning">未经核实的零值，不得读成招聘冻结</span>}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {Object.entries(it.buckets).map(([code, n]) => (
                    <span key={code} className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground">
                      {HIRING_BUCKET_LABELS[code] ?? code} {n}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {data?.warnings?.length ? (
            <ul className="mt-3 space-y-0.5 text-[11px] text-muted-foreground/70">
              {data.warnings.map((w, i) => <li key={i}>· {w}</li>)}
            </ul>
          ) : null}
          <GuardBox guard={data?.guard ?? ""} extra={data?.bucketGuard ?? ""} />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑥ A股业绩预告(最新报告期) ---------- */

const TYPE_TONE: Record<string, string> = {
  预增: "#ef4444", 略增: "#f87171", 续盈: "#fca5a5", 扭亏: "#fb923c",
  减亏: "#a3a3a3", 不确定: "#78716c",
  略减: "#4ade80", 预减: "#22c55e", 首亏: "#16a34a", 续亏: "#15803d",
};

function fmtAmt(v: number | null): string {
  if (v == null) return "—";
  const yi = v / 1e8;
  return `${yi >= 0 ? "" : "-"}${Math.abs(yi).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 亿`;
}

function PreannouncePanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<PreannounceData>((r) => (r ? api.preannounceRefresh() : api.preannounce()), []);

  const distOption = useMemo(() => {
    const rows = data?.byType ?? [];
    return {
      grid: { left: 64, right: 40, top: 8, bottom: 22 },
      tooltip: { trigger: "axis" as const, ...TOOLTIP_STYLE, valueFormatter: (v: unknown) => `${v} 家` },
      xAxis: { type: "value" as const, axisLabel: { color: AXIS_COLOR, fontSize: 10 }, splitLine: { lineStyle: { color: SPLIT_COLOR } } },
      yAxis: {
        type: "category" as const, data: rows.map((r) => r.type), inverse: true,
        axisLabel: { color: AXIS_COLOR, fontSize: 10 }, axisLine: { lineStyle: { color: SPLIT_COLOR } }, axisTick: { show: false },
      },
      series: [{
        type: "bar" as const, barMaxWidth: 14,
        data: rows.map((r) => ({ value: r.count, itemStyle: { color: TYPE_TONE[r.type] ?? "#a8a29e", borderRadius: [0, 3, 3, 0] } })),
        label: { show: true, position: "right" as const, color: AXIS_COLOR, fontSize: 10, formatter: "{c} 家" },
      }],
    };
  }, [data]);

  const rows = data?.byType?.length ?? 0;
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="东财数据中心:公司业绩预告公告的聚合(零鉴权)">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…</div>
      ) : !data || data.companies == null ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到业绩预告统计。</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-primary/25 bg-primary/5 p-4">
              <div className="text-xs text-muted-foreground">预喜率（{data.period} 报告期）</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-3xl font-extrabold tracking-tight text-primary">{data.prehappyPct == null ? "—" : `${data.prehappyPct}%`}</span>
                <span className="text-xs text-muted-foreground">预增+略增+续盈+扭亏</span>
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                已披露 {data.companies} 家{data.rowsRaw != null ? `（库内 ${data.rowsRaw} 条记录，按公司去重丢弃 ${data.dedupDropped ?? 0} 条）` : ""}
                {data.noticeFirst && <> · 公告日 {data.noticeFirst}~{data.noticeLast}</>}
              </p>
            </div>
            <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
              <div className="text-xs text-muted-foreground">净利润同比变动中位（区间下限）</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className={cn("text-3xl font-extrabold tracking-tight", upDown(data.ampMedian))}>{pctText(data.ampMedian, 1)}</span>
                <span className="text-xs text-muted-foreground">样本 {data.ampN ?? 0} 家</span>
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                四分位 {pctText(data.ampP25)} / {pctText(data.ampP75)}；减亏 {data.turnaroundLoss ?? 0} 家（仍亏损）、不确定 {data.neutral ?? 0} 家
              </p>
            </div>
            <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
              <div className="text-xs text-muted-foreground">读这一栏的前提</div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                预告是<b>公司自述区间、未经审计</b>，且披露期内每天新增 —— 上面这些是<b>进行时</b>读数，早看晚看不一样。
              </p>
            </div>
          </div>

          {rows > 0 && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold">预告类型分布（家数；红=偏正、绿=偏负、灰=减亏 / 不确定）</p>
              <EChart option={distOption} height={Math.max(180, rows * 30)} />
            </div>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {([["增幅居前", data.top], ["降幅居前", data.bottom]] as const).map(([title, list]) => (
              <div key={title}>
                <p className="mb-1 text-xs font-semibold">{title}（净利润同比变动下限）</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border/60 text-left text-muted-foreground">
                        <th className="py-1.5 pr-2 font-medium">公司</th>
                        <th className="py-1.5 pr-2 text-right font-medium">同比</th>
                        <th className="py-1.5 pr-2 text-right font-medium">净利润区间</th>
                        <th className="py-1.5 text-right font-medium">类型 / 公告日</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((r) => (
                        <tr key={`${title}-${r.code}`} className="border-b border-border/30 last:border-0">
                          <td className="py-1.5 pr-2">{r.name}<span className="ml-1 font-mono text-muted-foreground/60">{r.code}</span></td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(r.amp_lower))}>{pctText(r.amp_lower, 1)}</td>
                          <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-muted-foreground">{fmtAmt(r.amt_lower)}~{fmtAmt(r.amt_upper)}</td>
                          <td className="py-1.5 text-right text-muted-foreground">{r.type} · <span className="font-mono">{r.notice}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>

          {data.notes.length > 0 && (
            <ul className="mt-3 space-y-0.5 text-[11px] text-muted-foreground/70">
              {data.notes.map((w, i) => <li key={i}>· {w}</li>)}
            </ul>
          )}
          <GuardBox guard={data.guard} extra="榜单只按「净利润同比变动下限」排序（口径取归母净利润那条），不是投资建议；同一家的扣非口径可能不同，别混着看。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑦ A股板块估值(东财行业板块,三点对比) ---------- */

function ValuationPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<BoardValuationData>((r) => (r ? api.boardValuationRefresh() : api.boardValuation()), []);
  const items = data?.items ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="东财数据中心:127 个行业板块的整体法估值(零鉴权)">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">
          正在取数…（当前 / 一个月前 / 一年前三个时点，约 10 秒）
        </div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到板块估值。</p>
      ) : (
        <>
          <p className="mb-2 text-[11px] text-muted-foreground">
            快照 {data?.snapshotDate} · 全市场板块 {data?.boardsTotal ?? "—"} 个 · 下列 {items.length} 个焦点板块 · 三个时点对比（<b>不是历史分位</b>）
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">板块</th>
                  <th className="py-1.5 pr-2 text-right font-medium">PE(TTM)</th>
                  <th className="py-1.5 pr-2 text-right font-medium">一个月前</th>
                  <th className="py-1.5 pr-2 text-right font-medium">一年前</th>
                  <th className="py-1.5 pr-2 text-right font-medium">PE 一年变化</th>
                  <th className="py-1.5 pr-2 text-right font-medium">PB</th>
                  <th className="py-1.5 pr-2 text-right font-medium">亏损家数</th>
                  <th className="py-1.5 text-right font-medium">成分家数</th>
                </tr>
              </thead>
              <tbody>
                {items.map((b) => (
                  <tr key={b.code} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-2">{b.name}<span className="ml-1 font-mono text-muted-foreground/60">{b.code}</span></td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{b.pe_ttm == null ? "—" : b.pe_ttm.toFixed(1)}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-muted-foreground">{b.pe_1m == null ? "—" : b.pe_1m.toFixed(1)}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-muted-foreground">
                      {b.pe_1y == null ? "—" : b.pe_1y.toFixed(1)}
                      {b.pe_1y_date && <span className="ml-1 text-[10px] text-muted-foreground/60">{b.pe_1y_date}</span>}
                    </td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(b.pe_chg_1y_pct))}>{pctText(b.pe_chg_1y_pct, 1)}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{b.pb_mrq == null ? "—" : b.pb_mrq.toFixed(2)}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">
                      {b.loss_count == null ? "—" : b.loss_count}
                      {b.loss_pct != null && <span className="ml-1 text-muted-foreground/70">({b.loss_pct}%)</span>}
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums text-muted-foreground">{b.companies ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data?.notes?.length ? (
            <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground/70">
              {data.notes.map((w, i) => <li key={i}>· {w}</li>)}
            </ul>
          ) : null}
          <GuardBox guard={data?.guard ?? ""} extra="板块 PE 是整体法（板块内公司加总后再算），亏损家数多时分母被吃掉、PE 会被抬高 —— 所以每行都给亏损家数 / 成分家数；三个时点是「对比不是分位」；「PE 一年变化」由价格与盈利共同决定，不是涨幅也不是业绩增速。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑧ 产业链期货(同花顺官方:现货 / 基差 / 仓单 / 持仓) ---------- */

function fmtQty(v: number | null, digits = 0): string {
  if (v == null) return "—";
  return v.toLocaleString("zh-CN", { maximumFractionDigits: digits });
}

function fmtYi(v: number | null): string {
  if (v == null) return "—";
  return `${(v / 1e8).toFixed(2)} 亿`;
}

function ChainFuturesPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<ChainFuturesData>((r) => (r ? api.chainFuturesRefresh() : api.chainFutures()), []);

  // 基差率走势:单点基差看不出"走阔还是收敛",近 180 天的线才看得出 —— 多条线共用一根 % 轴(基差率已归一)
  const basisOption = useMemo(() => {
    const lines = (data?.items ?? []).filter((i) => i.basis_history.length > 1);
    const palette = ["#f97316", "#38bdf8", "#a78bfa", "#34d399", "#f472b6", "#facc15", "#60a5fa", "#fb7185", "#4ade80", "#c084fc"];
    return {
      grid: { left: 48, right: 18, top: 30, bottom: 26 },
      legend: { top: 0, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 14 },
      tooltip: {
        trigger: "axis" as const, ...TOOLTIP_STYLE,
        valueFormatter: (v: unknown) => (typeof v === "number" ? `${v}%` : "—"),
      },
      xAxis: { type: "time" as const, axisLabel: { color: AXIS_COLOR, fontSize: 10 }, axisLine: { lineStyle: { color: SPLIT_COLOR } } },
      yAxis: {
        type: "value" as const, scale: true, name: "基差率%", nameTextStyle: { color: AXIS_COLOR, fontSize: 10 },
        axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "{value}%" }, splitLine: { lineStyle: { color: SPLIT_COLOR } },
      },
      series: lines.map((l, i) => ({
        name: l.name, type: "line" as const, showSymbol: false,
        data: l.basis_history.map(([d, v]) => [d, v]),
        lineStyle: { width: 1.6 }, itemStyle: { color: palette[i % palette.length] },
        emphasis: { focus: "series" as const },
      })),
    };
  }, [data]);

  const items = data?.items ?? [];
  const chains = data?.chains?.length ? data.chains : [{ chain: "全部", codes: items.map((i) => i.code) }];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="同花顺官方数据 API:主连目录 + 品种日持仓 + 现货基准基差(含近 180 天走势)+ 历史仓单(经境内中继取数)">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">
          正在取数…（10 个品种 × 仓单 + 基差走势，约 30 秒）
        </div>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">
          这一期没有取到品种读数{data?.errors?.length ? `：${data.errors[0]}` : ""}
        </p>
      ) : (
        <>
          <p className="mb-2 text-[11px] text-muted-foreground">
            交易日 {data?.tradeDate} · 品种 {items.length} 个（现货为同花顺按地区的现货基准；仓单为交易所注册仓单）
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">品种</th>
                  <th className="py-1.5 pr-2 text-right font-medium">主力收盘</th>
                  <th className="py-1.5 pr-2 text-right font-medium">日涨跌</th>
                  <th className="py-1.5 pr-2 text-right font-medium">现货(基准地)</th>
                  <th className="py-1.5 pr-2 text-right font-medium">基差率</th>
                  <th className="py-1.5 pr-2 text-right font-medium">注册仓单(吨)</th>
                  <th className="py-1.5 pr-2 text-right font-medium">仓单日变化</th>
                  <th className="py-1.5 pr-2 text-right font-medium">近 30 天</th>
                  <th className="py-1.5 pr-2 text-right font-medium">净持仓(手)</th>
                  <th className="py-1.5 text-right font-medium" title="同花顺官方口径的**当日资金流**(元,表内折算成亿元);这是**单品种**的钱,不是全市场资金流,不可跨品种比大小">资金流</th>
                </tr>
              </thead>
              <tbody>
                {chains.map(({ chain, codes }) => (
                  <Fragment key={chain}>
                    <tr>
                      <td colSpan={10} className="pt-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">{chain}</td>
                    </tr>
                    {codes.map((code) => {
                      const it = items.find((x) => x.code === code);
                      if (!it) return null;
                      return (
                        <tr key={code} className="border-b border-border/30 last:border-0">
                          <td className="py-1.5 pr-2 font-mono">{it.name}<span className="ml-1 text-muted-foreground/60">{it.code}</span></td>
                          <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{fmtQty(it.main_close)}</td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.change_pct))}>{pctText(it.change_pct, 2)}</td>
                          <td className="py-1.5 pr-2 text-right font-mono tabular-nums">
                            {fmtQty(it.spot_price)}
                            {it.spot_site && <span className="ml-1 text-[10px] text-muted-foreground/70">{it.spot_site}</span>}
                          </td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.basis_rate))}>
                            {pctText(it.basis_rate, 2)}
                            {it.basis_rate_vs_history != null && Math.abs(it.basis_rate_vs_history) > 0.5 && (
                              <span className="ml-1 text-[10px] text-muted-foreground/70" title={`走势图(另一现货基准序列)末点为 ${(it.basis_rate! - it.basis_rate_vs_history).toFixed(2)}%`}>※</span>
                            )}
                          </td>
                          <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{fmtQty(it.receipt_amount)}</td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.receipt_change))}>{fmtQty(it.receipt_change)}</td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.receipt_change_span))}>{fmtQty(it.receipt_change_span)}</td>
                          <td className={cn("py-1.5 pr-2 text-right font-mono tabular-nums", upDown(it.net_position))}>{fmtQty(it.net_position)}</td>
                          <td className={cn("py-1.5 text-right font-mono tabular-nums", upDown(it.capital_flow))}>{fmtYi(it.capital_flow)}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground/60">
            价格与基差单位：元/吨；仓单单位：吨（交易所注册仓单，可交割库存）；净持仓单位：手（多 − 空，两侧不等 ⇒ 不是全市场持仓总量）；
            资金流单位：元（表内折算成亿元，同花顺官方**当日资金流**口径）—— 它是**单品种**的钱，不是全市场资金流，别跨品种比大小。
          </p>
          {(data?.items ?? []).some((i) => i.basis_history.length > 1) && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold">
                基差率走势（近 {data?.items?.find((i) => i.basis_history_days)?.basis_history_days ?? 180} 天；正 = 现货升水，走阔 = 现货比期货更强。⚠️ 走势图为单一现货基准序列，与表内「现货(基准地)」可能不同源，看方向不看绝对值）
              </p>
              <EChart option={basisOption} height={260} />
            </div>
          )}
          {items.some((i) => i.seat_top_long.length || i.seat_top_short.length) && (
            <div className="mt-4 overflow-x-auto">
              <p className="mb-1 text-xs font-semibold">期货公司席位净多 / 净空前三（会员口径的多空结构）</p>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-muted-foreground">
                    <th className="py-1.5 pr-2 font-medium">品种</th>
                    <th className="py-1.5 pr-2 font-medium">净多前 3</th>
                    <th className="py-1.5 font-medium">净空前 3</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => (
                    <tr key={`seat-${it.code}`} className="border-b border-border/30 last:border-0">
                      <td className="py-1.5 pr-2 font-mono">{it.name}</td>
                      <td className="py-1.5 pr-2 font-mono tabular-nums">
                        {it.seat_top_long.length === 0 ? "—" : it.seat_top_long.map((x) => `${x.company} ${x.net > 0 ? "+" : ""}${x.net}`).join(" · ")}
                      </td>
                      <td className="py-1.5 font-mono tabular-nums">
                        {it.seat_top_short.length === 0 ? "—" : it.seat_top_short.map((x) => `${x.company} ${x.net}`).join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[11px] text-muted-foreground/60">
                席位 = 期货公司会员（同花顺口径）；每行是净持仓最多 / 最少的三家，**只看多空结构与变化，不做跨品种数值比较**。
              </p>
            </div>
          )}
          {data?.notes?.length ? (
            <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground/70">
              {data.notes.map((w, i) => <li key={i}>· {w}</li>)}
            </ul>
          ) : null}
          <GuardBox guard={data?.guard ?? ""} extra="现货基准按地区给（上海 / 华东 / 江西 / 国内…），多地区时表里取第一条，全部地区在数据里可查；仓单是「可交割库存」不是社会库存，看方向与累计变化，别把单日增减当供需结论；席位是会员口径，别把净多净空的绝对数跨品种比。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑨ 中国宏观(统计局口径月报) ---------- */

function MacroPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<MacroData>((r) => (r ? api.macroRefresh() : api.macro()), []);
  const by = Object.fromEntries((data?.items ?? []).map((t) => [t.name, t]));

  const pmiOption = useMemo(() => {
    const t = by["PMI"];
    if (!t) return null;
    return {
      grid: { left: 44, right: 18, top: 28, bottom: 26 },
      legend: { top: 0, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 16 },
      tooltip: { trigger: "axis" as const, ...TOOLTIP_STYLE, valueFormatter: (v: unknown) => (typeof v === "number" ? v.toFixed(1) : "—") },
      xAxis: { type: "category" as const, data: t.series.map((p) => String(p.period ?? "")), axisLabel: { color: AXIS_COLOR, fontSize: 10, rotate: 32 }, axisLine: { lineStyle: { color: SPLIT_COLOR } }, axisTick: { show: false } },
      yAxis: { type: "value" as const, scale: true, axisLabel: { color: AXIS_COLOR, fontSize: 10 }, splitLine: { lineStyle: { color: SPLIT_COLOR } } },
      series: [
        { name: "制造业", type: "line" as const, showSymbol: false, data: t.series.map((p) => p.manufacturing ?? null), lineStyle: { width: 2 }, itemStyle: { color: "#f97316" },
          markLine: { silent: true, symbol: "none", label: { formatter: "荣枯线 50", color: AXIS_COLOR, fontSize: 10 }, lineStyle: { color: "rgba(120,113,108,.5)", type: "dashed" as const }, data: [{ yAxis: 50 }] } },
        { name: "非制造业", type: "line" as const, showSymbol: false, data: t.series.map((p) => p.non_manufacturing ?? null), lineStyle: { width: 1.6 }, itemStyle: { color: "#38bdf8" } },
      ],
    };
  }, [data]);

  const priceOption = useMemo(() => {
    const ppi = by["PPI"], cpi = by["CPI"];
    if (!ppi && !cpi) return null;
    const cats = (ppi ?? cpi)!.series.map((p) => String(p.period ?? ""));
    return {
      grid: { left: 48, right: 18, top: 28, bottom: 26 },
      legend: { top: 0, textStyle: { color: AXIS_COLOR, fontSize: 11 }, itemWidth: 16 },
      tooltip: { trigger: "axis" as const, ...TOOLTIP_STYLE, valueFormatter: (v: unknown) => (typeof v === "number" ? `${v}%` : "—") },
      xAxis: { type: "category" as const, data: cats, axisLabel: { color: AXIS_COLOR, fontSize: 10, rotate: 32 }, axisLine: { lineStyle: { color: SPLIT_COLOR } }, axisTick: { show: false } },
      yAxis: { type: "value" as const, scale: true, axisLabel: { color: AXIS_COLOR, fontSize: 10, formatter: "{value}%" }, splitLine: { lineStyle: { color: SPLIT_COLOR } } },
      series: [
        ...(ppi ? [{ name: "PPI 同比(工业品)", type: "line" as const, showSymbol: false, data: ppi.series.map((p) => p.yoy_pct ?? null), lineStyle: { width: 2 }, itemStyle: { color: "#f472b6" } }] : []),
        ...(cpi ? [{ name: "CPI 同比(居民消费)", type: "line" as const, showSymbol: false, data: cpi.series.map((p) => p.yoy_pct ?? null), lineStyle: { width: 2 }, itemStyle: { color: "#34d399" } }] : []),
      ],
    };
  }, [data]);

  const pmi = by["PMI"], ppi = by["PPI"], cpi = by["CPI"], gdp = by["GDP"];
  /**
   * 宏观卡片上的百分比:缺值给「—」**不带 %**(「—%」看着像一个 0.0% 的读数 —— "缺数据"与"确实是零"必须长得不一样),
   * 有值固定一位小数(与 PMI 同口径;上游给长尾浮点时也不会突然多出七八位)。
   */
  const pctCard = (v: number | null | undefined) => pctPlain(v, 1);   // 宏观读数:百分数、固定一位
  const cards = [
    pmi && { label: `制造业 PMI（${pmi.period}）`, value: pmi.latest.manufacturing?.toFixed(1) ?? "—", sub: `非制造业 ${pmi.latest.non_manufacturing?.toFixed(1) ?? "—"} · 50 为荣枯线` },
    ppi && { label: `PPI 同比（${ppi.period}）`, value: pctCard(ppi.latest.yoy_pct), sub: "工业品出厂价格(上游景气的价格面)" },
    cpi && { label: `CPI 同比（${cpi.period}）`, value: pctCard(cpi.latest.yoy_pct), sub: `环比 ${pctCard(cpi.latest.mom_pct)}` },
    gdp && { label: `GDP 累计同比（${gdp.period}）`, value: pctCard(gdp.latest.yoy_pct), sub: `二产 ${pctCard(gdp.latest.industry_yoy_pct)} / 三产 ${pctCard(gdp.latest.service_yoy_pct)}` },
  ].filter(Boolean) as { label: string; value: string; sub: string }[];

  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="东财数据中心转发国家统计局口径:PMI / PPI / CPI / GDP(近 24 期)">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…（4 张表，约 8 秒）</div>
      ) : cards.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">这一期没有取到宏观读数。</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((c) => (
              <div key={c.label} className="rounded-xl border border-border/60 bg-muted/10 p-4">
                <div className="text-xs text-muted-foreground">{c.label}</div>
                <div className="mt-1 text-2xl font-extrabold tracking-tight text-foreground">{c.value}</div>
                <p className="mt-1 text-[11px] text-muted-foreground">{c.sub}</p>
              </div>
            ))}
          </div>
          {pmiOption && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold">PMI 走势（近 {pmi?.n_points ?? 24} 期；50 = 荣枯线）</p>
              <EChart option={pmiOption} height={240} />
            </div>
          )}
          {priceOption && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold">PPI / CPI 同比（近 {ppi?.n_points ?? cpi?.n_points ?? 24} 期）</p>
              <EChart option={priceOption} height={240} />
            </div>
          )}
          <GuardBox guard={data?.guard ?? ""} extra="资料期是统计局那一期（如 2026年09月份），不是取数日；月度数据有滞后与修订，看方向与拐点，不要拿单月值外推。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑩ 机构调研(近一天) ---------- */

function SurveyPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<SurveyData>((r) => (r ? api.surveyRefresh() : api.survey()), []);
  const top = data?.top ?? [];
  return (
    <PanelShell meta={data} refreshing={refreshing} staleNote={staleNote} err={err} onRefresh={refresh}
      hint="东财数据中心:机构调研纪要公告(近一天,小页分页)">
      {loading && !data ? (
        <div className="rounded-lg border border-dashed border-border/70 p-8 text-center text-sm text-muted-foreground/70">正在取数…（约 10 秒）</div>
      ) : data?.records == null || data.records === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground/60">窗口内没有调研记录（不是故障：当天还没披露）。</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-primary/25 bg-primary/5 p-4">
              <div className="text-xs text-muted-foreground">调研记录（{data.windowStart} 起 {data.windowDays} 天）</div>
              <div className="mt-1 text-3xl font-extrabold tracking-tight text-primary">{data.records}</div>
              <p className="mt-1 text-[11px] text-muted-foreground">一条 = 一家机构 × 一家公司 × 一次</p>
            </div>
            <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
              <div className="text-xs text-muted-foreground">涉及公司</div>
              <div className="mt-1 text-3xl font-extrabold tracking-tight text-foreground">{data.companies ?? "—"}</div>
              <p className="mt-1 text-[11px] text-muted-foreground">窗口内被调研的公司数</p>
            </div>
            <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
              <div className="text-xs text-muted-foreground">去重机构</div>
              <div className="mt-1 text-3xl font-extrabold tracking-tight text-foreground">{data.orgs ?? "—"}</div>
              <p className="mt-1 text-[11px] text-muted-foreground">按机构名去重（类型码未映射，不拆基金/券商/私募）</p>
            </div>
          </div>
          {data.truncated && (
            <p className="mt-2 text-[11px] text-warning">记录超过页数上限：下面的榜单与合计**只覆盖已取到的部分**。</p>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">公司</th>
                  <th className="py-1.5 pr-2 text-right font-medium">调研记录</th>
                  <th className="py-1.5 pr-2 text-right font-medium">涉及机构</th>
                  <th className="py-1.5 text-right font-medium">接待日</th>
                </tr>
              </thead>
              <tbody>
                {top.map((t) => (
                  <tr key={t.code} className="border-b border-border/30 last:border-0">
                    <td className="py-1.5 pr-2">{t.name}<span className="ml-1 font-mono text-muted-foreground/60">{t.code}</span></td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{t.records ?? "—"}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums">{t.orgs ?? "—"}</td>
                    <td className="py-1.5 text-right font-mono text-muted-foreground">{t.first}{t.last && t.last !== t.first ? `~${t.last}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <GuardBox guard={data.guard} extra="调研是注意力前置行为（先去看，再定价），但公告披露有滞后；记录条数受「同一天来了几家机构」影响，别把条数当看好程度。" />
        </>
      )}
    </PanelShell>
  );
}

/* ---------- ⑪ 问财(自然语言查询;官方 API 额度约 100 次/日 ⇒ 按需查询,不自动跑) ---------- */

type IwencaiMode = "query" | "report" | "announcement" | "news";
const IWENCAI_MODES: { key: IwencaiMode; label: string }[] = [
  { key: "query", label: "结构化数据" },
  { key: "report", label: "研报" },
  { key: "announcement", label: "公告" },
  { key: "news", label: "新闻" },
];
const IWENCAI_EXAMPLES: { mode: IwencaiMode; text: string }[] = [
  { mode: "query", text: "创业板指最新市盈率" },
  { mode: "query", text: "近一年ROE大于15%的半导体公司" },
  { mode: "report", text: "存储涨价" },
  { mode: "news", text: "固态电池" },
];

/** 导出给界面测试用(首屏渲染 + 「打开不自动取数」的断言都落在它身上) */
export function IwencaiPanel() {
  const [mode, setMode] = useState<IwencaiMode>("query");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [netErr, setNetErr] = useState<string | null>(null);
  /** 取数额度保护(服务端 429):要按"额度"的说法显示,不能糊成"没连上" */
  const [quotaMsg, setQuotaMsg] = useState<string | null>(null);
  const [qd, setQd] = useState<IwencaiQueryData | null>(null);
  const [sd, setSd] = useState<IwencaiSearchData | null>(null);
  const d: IwencaiQueryData | IwencaiSearchData | null = mode === "query" ? qd : sd;

  /** force=false:「查询」先吃 1 小时内快照(不重复消耗额度);force=true:「强制重查」真取 */
  const run = async (force: boolean) => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setNetErr(null);
    setQuotaMsg(null);
    try {
      if (mode === "query") setQd(force ? await api.iwencaiQueryFresh(q, 30) : await api.iwencaiQuery(q, 30));
      else setSd(force ? await api.iwencaiSearchFresh(q, mode, 20) : await api.iwencaiSearch(q, mode, 20));
    } catch (e) {
      // 服务端的取数额度护栏(429)是**产品自己给的话**:原样显示,不当成"没连上"
      if (e instanceof ApiError && (e.status === 429 || String(e.code).startsWith("fetch_quota"))) setQuotaMsg(e.message);
      else setNetErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cols = qd ? iwencaiColumns(qd.rows) : [];
  const quotaLine = d
    ? `${d.generated_at ? `取数于 ${cnDateTime(d.generated_at)} · ` : ""}${d.cached ? "本次命中 1 小时内缓存(未消耗额度)" : "本次为真取(消耗约 1 次官方额度)"}`
    : "";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {IWENCAI_MODES.map((m) => (
          <button key={m.key} onClick={() => setMode(m.key)} disabled={busy}
            className={cn("rounded-lg border px-2.5 py-1 text-xs",
              mode === m.key ? "border-primary/50 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
            {m.label}
          </button>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void run(false); }}
          placeholder={mode === "query" ? "一句话问数据,如:创业板指最新市盈率" : "一句话搜内容,如:存储涨价"}
          className="min-w-[15rem] flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm outline-none placeholder:text-muted-foreground/50 focus:border-primary/50" />
        <button onClick={() => void run(false)} disabled={busy || !text.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          查询
        </button>
        <button onClick={() => void run(true)} disabled={busy || !text.trim()}
          title="重新问一次:即使 1 小时内有缓存也真取,多消耗约 1 次官方额度"
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">
          <RefreshCw className="h-4 w-4" /> 强制重查
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <span>试试:</span>
        {IWENCAI_EXAMPLES.map((ex) => (
          <button key={ex.text} onClick={() => { setMode(ex.mode); setText(ex.text); }} disabled={busy}
            className="rounded-full border border-border/70 px-2 py-0.5 hover:text-foreground">
            {ex.text}
          </button>
        ))}
      </div>

      {quotaMsg && (
        <div className="mt-3 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
          <p className="mb-1 font-medium">取数额度保护(服务端拦下,没有消耗官方额度):</p>
          <p>· {quotaMsg}</p>
        </div>
      )}

      {netErr && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>请求没发出去 / 没有回音:{netErr}(不是"查不到",是这次没连上)</span>
        </div>
      )}

      {!d && !netErr && (
        <p className="mt-4 rounded-lg border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground/70">
          输入一句话后点「查询」—— 打开这个栏目不会自动取数(官方额度约 100 次/日,按需查询;同一查询 1 小时内不重复消耗)。
        </p>
      )}

      {d && d.status === "failed" && (
        <div className="mt-3 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
          <p className="mb-1 font-medium">本次没有返回结果(原因照实列出):</p>
          {d.errors.length > 0 ? (
            <>
              {/* 未配 Key 是最常见的一种失败(线上实测的形状):先给人话,再把取数层的原话列出来 */}
              {d.errors.some((x) => x.includes("IWENCAI_API_KEY")) && (
                <p className="mb-1">问财还没有接上数据源:服务端未配置 IWENCAI_API_KEY(激活后即可查询;这次没有打到官方接口,不消耗额度)。</p>
              )}
              {d.errors.map((x, i) => <p key={i}>· {x}</p>)}
            </>
          ) : <p>· 上游返回空(不是"没有符合条件的标的")</p>}
        </div>
      )}

      {d && d.status !== "failed" && (
        <div className="mt-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{quotaLine}</span>
            <span className="text-[11px]">问的是「{d.query}」</span>
          </div>

          {mode === "query" && qd && (qd.rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground/60">这次问句没有返回行 —— 换个问法或问得更具体(问财只回答你问的那句话)。</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      {cols.map((c) => <th key={c} className="whitespace-nowrap py-1.5 pr-3 font-medium">{c}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {qd.rows.map((r, i) => (
                      <tr key={i} className="border-b border-border/30 last:border-0">
                        {cols.map((c) => {
                          const v = r[c];
                          return (
                            <td key={c} className={cn("whitespace-nowrap py-1.5 pr-3", typeof v === "number" && "text-right font-mono tabular-nums")}>
                              {v === "" || v === undefined ? "—" : String(v)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground/60">上游共 {qd.count} 行;这里展示前 {qd.rows.length} 行。列随问法变,以本次返回的列为准。</p>
            </>
          ))}

          {mode !== "query" && sd && (sd.items.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground/60">这个问句没有搜到内容 —— 换个说法或更具体的词。</p>
          ) : (
            <ul>
              {sd.items.map((h, i) => (
                <li key={`${h.title}-${i}`} className="border-b border-border/30 py-2 last:border-0">
                  <div className="flex items-start gap-3">
                    <span className="w-[4.5rem] shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground/70">{h.date || "—"}</span>
                    <div className="min-w-0 flex-1">
                      {h.url ? (
                        <a href={h.url} target="_blank" rel="noreferrer" className="group inline-flex items-start gap-1 text-sm hover:text-primary">
                          {h.title}
                          <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-muted-foreground/0 group-hover:text-primary/60" />
                        </a>
                      ) : (
                        <span className="text-sm">{h.title}</span>
                      )}
                      {h.summary && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground/80">{h.summary}</p>}
                    </div>
                    <div className="w-32 shrink-0 text-right text-[11px] text-muted-foreground/70">
                      {h.org && <div className="truncate" title={h.org}>{h.org}</div>}
                      {h.score !== null && <div className="tabular-nums">相关度 {typeof h.score === "number" ? h.score.toFixed(2) : h.score}</div>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ))}
          {mode !== "query" && sd && sd.items.length > 0 && (
            <p className="mt-1 text-[11px] text-muted-foreground/60">上游共 {sd.count} 条;展示前 {sd.items.length} 条(相关度是上游给的排序分,不是投资含义)。</p>
          )}
        </div>
      )}

      <GuardBox guard={d?.guard ?? "问财走同花顺官方 API,是**自然语言问答**:换一种问法,返回的列与口径就可能变 —— 请按本次返回的列名理解数值,不要跨问法对比;它只回答你问的那句话,不是全市场扫描。"}
        extra="出现 401 = Key 未激活或**当日额度已用尽**(官方约 100 次/日,超限同样返回 401、按自然日重置;不是「你问得不对」)。同一查询 1 小时内点「查询」走缓存;要新数才用「强制重查」。" />
    </div>
  );
}

export function Signals() {
  // 当前小栏目由路由驱动（/signals/:tab），可以直接收藏、分享；侧栏只到产业信号这一级。不认识的参数回落到第一个
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam! : TABS[0]!.key;
  const cur = TABS.find((t) => t.key === tab)!;

  useAiPage({
    key: `signals:${tab}`,
    title: `产业信号 · ${cur.label}`,
    context: `产业信号 · 当前小栏目「${cur.label}」：${cur.desc}。可选小栏目：${TABS.map((t) => t.label).join("、")}。`,
    suggestions: ["这个信号怎么读", "它领先还是滞后", "什么情况下算转向"],
  });

  return (
    <div>
      <PageHeader title="产业信号" subtitle="一句话产业信号：零鉴权公开数据直连，逐期添加小栏目" />

      <div className="mb-4 space-y-2">
        {TAB_GROUPS.map((group) => (
          <div key={group} className="flex flex-wrap items-center gap-2">
            <span className="w-[7.5rem] shrink-0 text-[11px] text-muted-foreground/70">{group}</span>
            {TABS.filter((t) => t.group === group).map(({ key, label, icon: Icon }) => (
              <button key={key} onClick={() => navigate(`/signals/${key}`)} aria-pressed={tab === key}
                className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors",
                  tab === key ? "bg-primary/15 font-medium text-primary shadow-glow" : "text-muted-foreground hover:bg-muted/50")}>
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>
        ))}
      </div>

      <GlassCard glow>
        <div className="mb-3 flex items-center gap-2">
          <cur.icon className="h-5 w-5 text-primary" />
          <h3 className="font-semibold">{cur.label}</h3>
          <span className="text-xs text-muted-foreground">{cur.desc}</span>
        </div>
        {cur.key === "gpu-rent" && <GpuRentPanel />}
        {cur.key === "tw-revenue" && <TwRevenuePanel />}
        {cur.key === "dram" && <DramPanel />}
        {cur.key === "commodity" && <CommodityPanel />}
        {cur.key === "freight" && <FreightPanel />}
        {cur.key === "hiring" && <HiringPanel />}
        {cur.key === "preannounce" && <PreannouncePanel />}
        {cur.key === "valuation" && <ValuationPanel />}
        {cur.key === "chain-futures" && <ChainFuturesPanel />}
        {cur.key === "macro" && <MacroPanel />}
        {cur.key === "survey" && <SurveyPanel />}
        {cur.key === "iwencai" && <IwencaiPanel />}
      </GlassCard>

      <p className="mt-3 text-[11px] text-muted-foreground/60">
        只呈现公开接口的事实读数、不产出「过剩 / 短缺」的判断、不构成任何建议 —— 每个小栏目对应一个零鉴权端点，
        口径与读法护栏随数字同屏；怎么解读，交给你自己接入的 AI。
      </p>
      <Disclaimer />
    </div>
  );
}
