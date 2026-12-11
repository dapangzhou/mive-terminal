import { useMemo, useState, type RefObject } from "react";
import type { AppendixData, CitationLabel, EvidenceRow } from "../lib/reportAppendix";
import {
  appendixFieldLabel, calcLabel, citationText, conflictText, detailText, endpointLabel, formatValue,
  operationLabel, parseGap, reasonLabel, refLabels, sourceLabel, stageLabel, statusLabel, summaryText,
} from "../lib/reportAppendix";

export type AppendixTab = "evidence" | "calc" | "quality" | "run";

interface Props {
  data: AppendixData;
  labels: Map<string, CitationLabel>;
  prefix: string;
  panelRef: RefObject<HTMLDetailsElement | null>;
  tab: AppendixTab;
  onTab: (tab: AppendixTab) => void;
}

const TAB_LABEL: Record<AppendixTab, string> = {
  evidence: "证据",
  calc: "计算",
  quality: "缺口与冲突",
  run: "运行记录",
};

const badge = (value: string, tone: "ok" | "warn" | "bad" = "ok") => (
  <span className={
    tone === "ok" ? "rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success"
      : tone === "warn" ? "rounded bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning"
        : "rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive"
  }>{value}</span>
);

const statusTone = (status: string): "ok" | "warn" | "bad" =>
  status === "ok" || status === "complete" ? "ok"
    : status === "not_meaningful" || status === "partial" || status === "incomplete" ? "warn" : "bad";

function linkCell(markdown: string) {
  const match = /\[([^\]]*)\]\(<([^>]+)>\)/.exec(markdown);
  const url = match?.[2] ?? "";
  if (!/^https?:\/\//i.test(url)) return "—";
  return <a href={url} target="_blank" rel="noreferrer noopener" className="text-primary hover:underline">{match?.[1] || "原文"}</a>;
}

function EvidenceTable({ rows, labels, prefix, query, hasLinks }: {
  rows: EvidenceRow[];
  labels: Map<string, CitationLabel>;
  prefix: string;
  query: string;
  hasLinks: boolean;
}) {
  // 按正文编号排,读者从「证据 1」往下看就是正文的引用顺序;编号缺失的排最后。
  const ordered = useMemo(() => [...rows].sort((a, b) =>
    (labels.get(a.id)?.n ?? Number.MAX_SAFE_INTEGER) - (labels.get(b.id)?.n ?? Number.MAX_SAFE_INTEGER)), [rows, labels]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter((row) => [row.id, row.endpoint, row.field, row.value, row.unit, row.period, row.source]
      .join(" ").toLowerCase().includes(q));
  }, [ordered, query]);
  return <>
    <p className="mb-2 text-[11px] text-muted-foreground">显示 {filtered.length} / {rows.length} 条。字段名、端点名保留原始写法在悬停提示里。</p>
    <div className="max-h-[58vh] overflow-auto rounded border border-border/60">
      <table className="w-full min-w-[640px] border-collapse text-xs">
        <thead className="sticky top-0 z-10 bg-card">
          <tr className="border-b border-border text-left text-muted-foreground">
            <th scope="col" className="px-2 py-2 font-medium">编号</th>
            <th scope="col" className="px-2 py-2 font-medium">指标</th>
            <th scope="col" className="px-2 py-2 font-medium">值</th>
            <th scope="col" className="px-2 py-2 font-medium">期间</th>
            <th scope="col" className="px-2 py-2 font-medium">来源</th>
            {hasLinks && <th scope="col" className="px-2 py-2 font-medium">原文</th>}
          </tr>
        </thead>
        <tbody>
          {filtered.map((row) => {
            const label = labels.get(row.id);
            return <tr key={row.id} id={`${prefix}${row.id}`} tabIndex={-1}
              className="border-b border-border/50 align-top last:border-0">
              <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[11px] text-primary" title={`${row.id} · ${row.endpoint}`}>
                {label ? citationText(label) : row.id}
              </td>
              <td className="px-2 py-1.5" title={row.field}>{appendixFieldLabel(row.field)}</td>
              <td className="px-2 py-1.5 font-medium">{formatValue(row.value, row.unit)}</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{row.period || "—"}</td>
              <td className="px-2 py-1.5 text-muted-foreground" title={row.endpoint}>{sourceLabel(row.source) || "—"}</td>
              {hasLinks && <td className="px-2 py-1.5">{linkCell(row.link)}</td>}
            </tr>;
          })}
        </tbody>
      </table>
      {!filtered.length && <p className="p-4 text-xs text-muted-foreground">没有匹配的证据。</p>}
    </div>
  </>;
}

export function ResearchAppendix({ data, labels, prefix, panelRef, tab, onTab }: Props) {
  const [query, setQuery] = useState("");
  const gapRows = useMemo(() => data.gaps.map(parseGap), [data.gaps]);
  const hasLinks = useMemo(() => data.evidence.some((row) => /^https?:\/\//i.test(/\[[^\]]*\]\(<([^>]+)>\)/.exec(row.link)?.[2] ?? "")), [data.evidence]);
  const tabs: AppendixTab[] = ["evidence", "calc", "quality", "run"];
  const counts: Record<AppendixTab, number> = {
    evidence: data.evidence.length,
    calc: data.calcs.length,
    quality: data.gaps.length + data.conflicts.length,
    run: data.ledger.length,
  };

  return <details ref={panelRef} className="research-evidence rounded border border-border">
    <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
      证据与计算附录
      <span className="text-[11px] font-normal text-muted-foreground">
        {data.evidence.length} 条证据 · {data.calcs.length} 项计算 · {data.gaps.length} 处缺口
        {data.conflicts.length ? ` · ${data.conflicts.length} 处来源冲突` : ""}
      </span>
    </summary>
    <div className="mt-3 space-y-3">
      <p className="text-xs leading-6 text-muted-foreground">
        正文里的 <span className="text-primary">[证据 12]</span> / <span className="text-primary">[计算 3]</span> 就是下面的编号。
        数字、期间、来源照抄后端产物；把鼠标停在编号上，能看到对应的原始 id。
      </p>
      <div role="tablist" aria-label="证据与计算附录" className="flex flex-wrap gap-1.5">
        {tabs.map((key) => <button key={key} type="button" role="tab" aria-selected={tab === key}
          onClick={() => onTab(key)}
          className={`rounded-full border px-2.5 py-1 text-xs ${tab === key
            ? "border-primary/40 bg-primary/10 text-primary"
            : "border-border/60 text-muted-foreground hover:text-foreground"}`}>
          {TAB_LABEL[key]} {counts[key] ? counts[key] : ""}
        </button>)}
      </div>

      {tab === "evidence" && <div>
        <label className="mb-2 flex items-center gap-2 text-[11px] text-muted-foreground">
          筛选
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="指标 / 来源 / 期间 / 值"
            className="w-full max-w-sm rounded border border-border/70 bg-background px-2 py-1 text-xs text-foreground" />
          {query && <button type="button" onClick={() => setQuery("")} className="shrink-0 text-primary hover:underline">清空</button>}
        </label>
        <EvidenceTable rows={data.evidence} labels={labels} prefix={prefix} query={query} hasLinks={hasLinks} />
      </div>}

      {tab === "calc" && <div className="max-h-[58vh] overflow-auto rounded border border-border/60">
        <table className="w-full min-w-[680px] border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-card">
            <tr className="border-b border-border text-left text-muted-foreground">
              <th scope="col" className="px-2 py-2 font-medium">编号</th>
              <th scope="col" className="px-2 py-2 font-medium">方法</th>
              <th scope="col" className="px-2 py-2 font-medium">结果</th>
              <th scope="col" className="px-2 py-2 font-medium">状态</th>
              <th scope="col" className="px-2 py-2 font-medium">用到的数据</th>
            </tr>
          </thead>
          <tbody>
            {data.calcs.map((row) => {
              const label = labels.get(row.id);
              return <tr key={row.id} id={`${prefix}${row.id}`} tabIndex={-1}
                className="border-b border-border/50 align-top last:border-0">
                <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[11px] text-primary" title={row.id}>
                  {label ? citationText(label) : row.id}
                </td>
                <td className="px-2 py-1.5" title={row.fn}>{calcLabel(row.fn)}</td>
                <td className="px-2 py-1.5 font-medium">{row.output ? formatValue(row.output, row.unit) : "见报告明细"}</td>
                <td className="whitespace-nowrap px-2 py-1.5">{badge(statusLabel(row.status), statusTone(row.status))}</td>
                <td className="px-2 py-1.5 text-[11px] text-muted-foreground" title={row.refs}>
                  {refLabels(row.refs, labels)}
                </td>
              </tr>;
            })}
          </tbody>
        </table>
        {!data.calcs.length && <p className="p-4 text-xs text-muted-foreground">这次运行没有登记计算记录。</p>}
      </div>}

      {tab === "quality" && <div className="space-y-3">
        <section>
          <h4 className="mb-2 text-xs font-semibold">数据缺口</h4>
          {gapRows.length ? <div className="space-y-2">
            {gapRows.map((row, index) => <div key={`${row.stage}-${index}`} className="rounded border border-border/60 bg-background/40 p-2.5">
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs">
                {row.stage && <span className="font-medium">{stageLabel(row.stage)}</span>}
                {row.operation && <span className="text-muted-foreground" title={row.operation}>{operationLabel(row.operation)}</span>}
                {row.reason && badge(reasonLabel(row.reason), row.reason === "not_applicable" ? "ok" : "warn")}
              </div>
              <p className="text-xs leading-5 text-foreground/80">{detailText(row.detail) || "未记录详情。"}</p>
            </div>)}
          </div> : <p className="text-xs text-muted-foreground">这次没有记录数据缺口。</p>}
        </section>
        <section>
          <h4 className="mb-2 text-xs font-semibold">数据源冲突</h4>
          {data.conflicts.length ? <ul className="list-disc space-y-1 pl-5 text-xs leading-5 text-foreground/80">
            {data.conflicts.map((line, index) => <li key={index}>{conflictText(line, labels)}</li>)}
          </ul> : <p className="text-xs text-muted-foreground">这次没有登记来源冲突。</p>}
        </section>
      </div>}

      {tab === "run" && <div className="space-y-4">
        <p className="rounded border border-border/60 bg-background/40 p-2.5 text-[11px] leading-5 text-muted-foreground">
          这一页是排查用的：取数接口、阶段状态和最终校验。正常读报告不需要看这里。
        </p>
        <section>
          <h4 className="mb-2 text-xs font-semibold">取数接口</h4>
          <div className="overflow-auto rounded border border-border/60">
            <table className="w-full min-w-[560px] border-collapse text-xs">
              <thead className="bg-card"><tr className="border-b border-border text-left text-muted-foreground">
                <th scope="col" className="px-2 py-2 font-medium">接口</th>
                <th scope="col" className="px-2 py-2 font-medium">状态</th>
                <th scope="col" className="px-2 py-2 font-medium">退出码</th>
                <th scope="col" className="px-2 py-2 font-medium">耗时</th>
                <th scope="col" className="px-2 py-2 font-medium">原始文件</th>
                <th scope="col" className="px-2 py-2 font-medium">注入</th>
              </tr></thead>
              <tbody>
                {data.ledger.map((row) => <tr key={row.script} className="border-b border-border/50 last:border-0">
                  <td className="px-2 py-1.5" title={row.script}>{endpointLabel(row.script)}</td>
                  <td className="px-2 py-1.5">{badge(statusLabel(row.status), statusTone(row.status))}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">{row.exitCode || "—"}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">{row.durationMs ? `${row.durationMs} ms` : "—"}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">{row.rawFiles || "—"}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">{row.injected || "—"}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <h4 className="mb-2 text-xs font-semibold">各阶段</h4>
          <div className="space-y-1.5">
            {data.stages.map((row) => <div key={row.stage} className="rounded border border-border/60 bg-background/40 p-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-medium">{stageLabel(row.stage)}</span>
                {badge(statusLabel(row.status), statusTone(row.status))}
                <span className="text-[11px] text-muted-foreground">引用证据 {row.evidenceIds || "0"} · 计算 {row.calculationIds || "0"} · 缺口 {row.gaps || "0"}</span>
              </div>
              {row.summary && <p className="mt-1 text-[11px] leading-5 text-foreground/75">{summaryText(row.summary, labels)}</p>}
            </div>)}
          </div>
        </section>
        {data.finalErrors.length > 0 && <section>
          <h4 className="mb-2 text-xs font-semibold">最终校验问题</h4>
          <ul className="list-disc space-y-1 pl-5 text-xs leading-5 text-destructive">
            {data.finalErrors.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </section>}
      </div>}
    </div>
  </details>;
}
