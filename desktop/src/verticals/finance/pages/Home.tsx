import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { FinanceHomeAgent } from "@/components/ui/FinanceAiDock";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { HomeDashboard } from "@/components/HomeDashboard";
import { LiveSitesPanel } from "@/components/LiveSitesPanel";
import { HOME_FEATURE_GROUPS } from "@/lib/homeFeatures";

export function Home() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-widest text-primary">Mive Terminal · AI-Native Workspace</p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight">Mive Terminal 研究工作台</h1>
        </div>
        <p className="text-xs text-muted-foreground">
          行情与持仓仅在本地与私有服务之间同步 · 右侧对话条随时发起深挖
        </p>
      </header>
      <FinanceHomeAgent />
      <div className="mt-4"><HomeDashboard /></div>
      <LiveSitesPanel />
      <section id="home-features" className="mt-6" aria-labelledby="feature-heading">
        <div className="mb-3 flex items-end justify-between gap-4">
          <div><p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-primary">Workbench</p><h2 id="feature-heading" className="mt-1 text-lg font-bold">研究工具，一站直达</h2></div>
          <span className="text-xs text-muted-foreground">{HOME_FEATURE_GROUPS.reduce((n, g) => n + g.features.length, 0)} 个入口</span>
        </div>
        <div data-feature-grid className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {HOME_FEATURE_GROUPS.map((group, gi) => (
            <div key={group.title} className="glass rounded-xl border border-border/70 p-3">
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                <span className="flex items-center gap-2 text-xs font-semibold">
                  <span className="font-mono text-[11px] text-primary tabular-nums">{String(gi + 1).padStart(2, "0")}</span>
                  <span>{group.title}</span>
                </span>
                <span className="text-[10px] tabular-nums text-muted-foreground">{group.features.length} 项</span>
              </div>
              <div className="space-y-1.5">
                {group.features.map(({ to, title, detail }) => (
                  <Link
                    key={to}
                    to={to}
                    title={detail}
                    data-feature-category={group.title}
                    className="group flex min-w-0 items-center justify-between gap-2 rounded-lg border border-primary/15 px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-primary/40 hover:bg-primary/[0.06]"
                  >
                    <span className="truncate group-hover:text-primary">{title}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
      <Disclaimer />
    </div>
  );
}
