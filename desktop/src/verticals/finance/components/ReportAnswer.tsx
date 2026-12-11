import { memo, useEffect, useMemo, useState } from "react";
import { MarkdownView, type MarkdownViewProps } from "../../../core/ai/MarkdownView";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { Link } from "react-router-dom";
import { cleanAutoLinks } from "../../../core/ai/cleanAutoLinks";
import { backend } from "../lib/backend";
import { libraryCitations, LIBRARY_CITATION, type CitationDocument } from "../lib/libraryCitations";

type Components = MarkdownViewProps["components"];

const components: Components = {
  ...noRemoteImages,
  a: ({ href, children, ...props }) =>
    href?.startsWith("/my-reports?report=")
      ? <Link to={href} title={props.title}>{children}</Link>
      : <a href={href} title={props.title}>{children}</a>,
};

export const ReportAnswer = memo(function ReportAnswer({ content }: { content: string }) {
  const ids = [...content.matchAll(LIBRARY_CITATION)].map(m => m[1]).sort().join(",");
  const [documents, setDocuments] = useState<CitationDocument[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setDocuments([]); setError(false);
    if (ids) void backend.reports().then(rows => { if (active) setDocuments(rows); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [ids]);
  const plugins = useMemo(() => [cleanAutoLinks, libraryCitations(documents)], [documents]);
  return <>
    <MarkdownView plugins={plugins} components={components}>{content}</MarkdownView>
    {error && <p role="status" className="text-xs text-muted-foreground">资料名称暂时读取失败，原始引用编号已保留。可到“我的研报”核对。</p>}
  </>;
});
