import { useEffect, useState } from "react";
import { ArrowUpRight, BarChart3, BrainCircuit, Newspaper, Radar, Timer } from "lucide-react";

interface NewsMeta {
  date?: string;
  edition_label?: string;
  headline?: string;
  title?: string;
  editions?: number;
}

interface RadarMeta {
  stem?: string;
  as_of_cn?: string;
  session?: string;
  regime?: string;
  headline?: string;
  sp500?: number;
  sp500_chg?: number;
}

interface AStockMeta {
  generated_at?: string;
  latest?: {
    day?: string;
    hhmm?: string;
    headline?: string;
    quality?: string;
  };
}

interface CloseMeta {
  date?: string;
  ratio?: number;
  breadth?: string;
  amount?: number;
  zt?: number;
  dt?: number;
  summary?: string;
}

interface LiveMetaState {
  news: NewsMeta | null;
  radar: RadarMeta | null;
  astock: AStockMeta | null;
  close: CloseMeta | null;
}

const REGIME_LABELS: Record<string, string> = {
  risk_on: "Risk-On 进攻",
  neutral: "结构轮动",
  risk_off: "Risk-Off 防御",
  systemic_risk_off: "系统性防御",
};

function formatAmountYi(raw: number | undefined): string | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  const yi = raw / 1e8;
  return yi >= 10000 ? `${(yi / 10000).toFixed(2)}万亿` : `${Math.round(yi)}亿`;
}

function formatClock(isoOrStamp: string | undefined): string | null {
  if (!isoOrStamp) return null;
  const m = isoOrStamp.match(/(\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}` : isoOrStamp.slice(0, 16);
}

async function fetchJsonSafe<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-cache", signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function LiveSitesPanel() {
  const [meta, setMeta] = useState<LiveMetaState>({
    news: null,
    radar: null,
    astock: null,
    close: null,
  });

  useEffect(() => {
    const ac = new AbortController();
    void Promise.all([
      fetchJsonSafe<NewsMeta>("/global-news/latest.meta.json", ac.signal),
      fetchJsonSafe<RadarMeta>("/radar/latest.meta.json", ac.signal),
      fetchJsonSafe<AStockMeta>("/astock/status.json", ac.signal),
      fetchJsonSafe<CloseMeta>("/close-review/latest.meta.json", ac.signal),
    ]).then(([news, radar, astock, close]) => {
      if (!ac.signal.aborted) {
        setMeta({ news, radar, astock, close });
      }
    });
    return () => ac.abort();
  }, []);

  const radarChg = meta.radar?.sp500_chg;
  const radarTone =
    typeof radarChg === "number"
      ? radarChg > 0
        ? "text-danger"
        : radarChg < 0
          ? "text-success"
          : "text-muted-foreground"
      : "text-muted-foreground";

  const amtText = formatAmountYi(meta.close?.amount);
  const astockTime =
    meta.astock?.latest?.day && meta.astock?.latest?.hhmm
      ? `${meta.astock.latest.day.slice(5)} ${meta.astock.latest.hhmm.slice(0, 2)}:${meta.astock.latest.hhmm.slice(2, 4)}`
      : formatClock(meta.astock?.generated_at);

  const cards = [
    {
      href: "/global-news/latest.html",
      title: "全球新闻",
      Icon: Newspaper,
      badge: meta.news?.date
        ? `${meta.news.date.slice(5)} ${meta.news.edition_label ?? "最新"}`
        : "每日简报",
      badgeTone: "text-primary",
      summary: meta.news?.headline || "24h 分层情报 · 每日早晚报自动编排",
    },
    {
      href: "/radar/latest.html",
      title: "美股雷达",
      Icon: Radar,
      badge:
        typeof meta.radar?.sp500 === "number"
          ? `SPX ${meta.radar.sp500.toFixed(0)}${typeof radarChg === "number" ? ` ${radarChg > 0 ? "+" : ""}${radarChg.toFixed(2)}%` : ""}`
          : "美股盘面",
      badgeTone: radarTone,
      summary:
        meta.radar?.headline ||
        (meta.radar?.regime ? REGIME_LABELS[meta.radar.regime] ?? meta.radar.regime : "盘面主线 · 红涨绿跌口径"),
    },
    {
      href: "/astock/",
      title: "A股盘中",
      Icon: Timer,
      badge: astockTime || "盘中直通",
      badgeTone: "text-primary",
      summary: meta.astock?.latest?.headline || "全A实时广度 · 板块资金动向",
    },
    {
      href: "/close-review/latest.html",
      title: "收盘复盘",
      Icon: BarChart3,
      badge:
        meta.close?.date && typeof meta.close?.ratio === "number"
          ? `${meta.close.date.slice(5)} ${meta.close.breadth ?? ""} ${meta.close.ratio.toFixed(1)}%`
          : "收盘定稿",
      badgeTone:
        typeof meta.close?.ratio === "number"
          ? meta.close.ratio >= 55
            ? "text-danger"
            : meta.close.ratio <= 45
              ? "text-success"
              : "text-muted-foreground"
          : "text-primary",
      summary:
        meta.close?.summary ||
        (typeof meta.close?.zt === "number" && typeof meta.close?.dt === "number"
          ? `涨停 ${meta.close.zt} / 跌停 ${meta.close.dt}${amtText ? ` · 成交 ${amtText}` : ""}`
          : "15:35/18:45 定稿快照 · 全景历史归档"),
    },
    {
      href: "/xuanxue/",
      title: "卜卦选股",
      Icon: BrainCircuit,
      badge: "交互起卦",
      badgeTone: "text-muted-foreground",
      summary: "易经八卦起卦 · 量化因子共振推演",
    },
  ] as const;

  return (
    <section id="home-live-sites" className="mt-5" aria-labelledby="live-sites-heading">
      <div className="mb-2.5 flex items-end justify-between gap-4">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-primary">Live Dashboards</p>
          <h2 id="live-sites-heading" className="mt-0.5 text-base font-bold">独立实时站点</h2>
        </div>
        <span className="text-xs text-muted-foreground">新标签打开 · 静态直出零卡顿</span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-5">
        {cards.map(({ href, title, Icon, badge, badgeTone, summary }) => (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="group glass flex min-w-0 flex-col justify-between gap-1.5 rounded-xl border border-border/70 px-3 py-2.5 transition-colors hover:border-primary/45 hover:bg-primary/[0.05]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 rounded-lg bg-primary/10 p-1.5 text-primary">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="truncate text-xs font-semibold group-hover:text-primary">{title}</span>
              </span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
            </div>
            <div className={`truncate font-mono text-[11px] font-medium tabular-nums ${badgeTone}`}>{badge}</div>
            <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground" title={summary}>
              {summary}
            </p>
          </a>
        ))}
      </div>
    </section>
  );
}
