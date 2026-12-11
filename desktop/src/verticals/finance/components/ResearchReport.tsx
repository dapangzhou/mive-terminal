import type { backend } from "../lib/backend";
import { MarkdownView } from "../../../core/ai/MarkdownView";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Components } from "react-markdown";
import { appendixIds, citationPlugin } from "../lib/reportCitations";
import { citationLabels, citationLabelsFromIds, citationTitle, parseAppendix } from "../lib/reportAppendix";
import { ResearchAppendix, type AppendixTab } from "./ResearchAppendix";


export function ResearchReport({ result }: { result: Awaited<ReturnType<typeof backend.report>> }) {
  const prefix = `reference-${useId()}-${encodeURIComponent(result.run_id)}-`;
  const panel = useRef<HTMLDetailsElement>(null);
  const [appendixTab, setAppendixTab] = useState<AppendixTab>("evidence");
  const [focusId, setFocusId] = useState<string | null>(null);
  const parsed = useMemo(() => parseAppendix(result.appendix ?? ""), [result.appendix]);
  // 没解析出结构化附录时,退回原来的 Markdown 附录;编号仍然只认附录首列。
  const fallbackIds = useMemo(() => appendixIds(result.appendix ?? ""), [result.appendix]);
  const labels = useMemo(() => (parsed
    ? citationLabels(result.report ?? "", parsed)
    : citationLabelsFromIds(result.report ?? "", fallbackIds)),
  [result.report, parsed, fallbackIds]);
  const citationIds = parsed ? new Set(labels.keys()) : fallbackIds;
  const display = useMemo(() => ({
    labels,
    titleFor: (id: string) => {
      const label = labels.get(id);
      return label ? citationTitle(label, parsed) : `定位证据 ${id}`;
    },
  }), [labels, parsed]);
  const components: Components = {
    ...noRemoteImages,
    a: ({ node: _node, href, children, ...props }) => <a {...props} href={href}
      className={href?.startsWith(`#${prefix}`) ? "citation-ref" : undefined}
      onClick={event => {
        if (!href?.startsWith(`#${prefix}`)) return;
        const id = href.slice(prefix.length + 1);
        const label = labels.get(id);
        if (!label) return;
        event.preventDefault();
        setAppendixTab(label.kind === "ev" ? "evidence" : "calc");
        if (panel.current) panel.current.open = true;
        setFocusId(id);
      }}>{children}</a>,
  };
  useEffect(() => {
    if (!focusId || !panel.current) return;
    const target = document.getElementById(`${prefix}${focusId}`);
    if (!target) return;
    panel.current.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    setFocusId(null);
  }, [focusId, appendixTab, prefix]);
  if (result.availability === "missing") return <p className="text-sm text-muted-foreground">这次运行尚无报告文件，请查看上方运行状态。</p>;
  if (result.availability !== "ready" || result.report === null) return <p role="status" className="text-sm text-muted-foreground">报告尚未通过最终校验，正文暂不可用。本地草稿保留供排查；研究结束后可从归档重新打开。</p>;
  return <>
    {result.run_status === "incomplete" && <p role="status" className="mb-2 text-sm text-muted-foreground">这份报告资料不完整，请先查看报告中的数据缺口。</p>}
    <div className="min-w-0 space-y-4">
      <article className="research-paper rounded border border-border" aria-label="已校验研究报告">
        <p className="workspace-kicker mb-6 border-b border-border pb-4">Mive Terminal / Research Note</p>
        <div className="prose prose-sm dark:prose-invert max-w-none">
          <MarkdownView plugins={[citationPlugin(citationIds, prefix, false, display)]} components={components}>{result.report}</MarkdownView>
        </div>
      </article>
      {result.appendix && (parsed
        ? <ResearchAppendix data={parsed} labels={labels} prefix={prefix} panelRef={panel}
          tab={appendixTab} onTab={setAppendixTab} />
        : <details ref={panel} className="research-evidence rounded border border-border">
          <summary className="cursor-pointer text-sm font-semibold">证据附录（原始格式）</summary>
          <p className="mb-4 mt-2 text-xs leading-6 text-muted-foreground">点击正文引用可定位到同一次运行的证据或计算记录；计算的输入引用也可继续追溯。这份附录的结构还没被界面识别，先按原始表格显示。</p>
          <div className="prose prose-sm dark:prose-invert max-h-[70vh] max-w-none overflow-auto break-words">
            <MarkdownView plugins={[citationPlugin(citationIds, prefix, true, display)]} components={components}>{result.appendix}</MarkdownView>
          </div>
        </details>)}
    </div>
  </>;
}
