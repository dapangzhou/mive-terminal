import type { Root, RootContent, Text, Link } from "mdast";
import { citationText, humanizeTerms, type CitationLabel } from "./reportAppendix.ts";

// 正文术语翻译放在附录模块里(阶段摘要也要用同一套),这里转出旧入口。
export { humanizeTerms };

const ID = /^(?:ev|calc)-[a-zA-Z0-9-]+$/;
const CITE_GROUP = /\[((?:(?:ev|calc)-[a-zA-Z0-9-]+)(?:\s*(?:\/|、|,|，)\s*(?:ev|calc)-[a-zA-Z0-9-]+)*)\]|(?<![a-zA-Z0-9_-])(?:ev|calc)-[a-zA-Z0-9-]+(?![a-zA-Z0-9_-])/g;

/** 报告表格里给机器看的列名,显示时换成中文。只动表头,不动数据。 */
const HEADER_CN: Record<string, string> = {
  "ev id": "证据",
  "calc id": "计算",
  "calculation id": "计算",
  "calculation id / 说明": "计算 / 说明",
  id: "编号",
  端点脚本: "取数接口",
  字段: "指标",
  raw: "原始文件",
  "raw 文件": "原始文件",
  "耗时 ms": "耗时(毫秒)",
  输入引用: "用到的数据",
};

/** Only the first column of backend-generated appendix rows is an identity.
 * Mentions in prose, input references, and fenced examples are not targets. */
export function appendixIds(markdown: string): Set<string> {
  const ids = new Set<string>();
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker?.[1]) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const id = line.match(/^\|\s*((?:ev|calc)-[a-zA-Z0-9-]+)\s*\|/)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

export interface CitationDisplay {
  labels: Map<string, CitationLabel>;
  /** 悬停提示:中文摘要 + 原始编号。没有时退回「定位证据 ev-…」。 */
  titleFor?: (id: string) => string;
}

function splitGroup(body: string): string[] {
  return body.split(/\s*(?:\/|、|,|，)\s*/).filter(Boolean);
}

/** 把「证据 12、13」这类编号做成链接;同类型共用前缀,不同类型各自带前缀。 */
function groupNodes(ids: string[], display: CitationDisplay | undefined, makeLink: (id: string, text: string) => Link): RootContent[] {
  const labels = display?.labels;
  // 旧调用只给了 id 集合(没有编号表):保持原行为,括号里每个编号都是链接。
  if (!labels || labels.size === 0) {
    const out: RootContent[] = [{ type: "text", value: "[" } as Text];
    ids.forEach((id, index) => {
      if (index > 0) out.push({ type: "text", value: " / " } as Text);
      out.push(makeLink(id, id));
    });
    out.push({ type: "text", value: "]" } as Text);
    return out;
  }
  const known = ids.map((id) => labels.get(id));
  const allLabelled = known.every((label) => label !== undefined);
  if (allLabelled) {
    const equalKind = known.every((label) => label!.kind === known[0]!.kind);
    if (equalKind) {
      // 「证据 12、13」:类型词只写一次,编号本身才是链接,别把编号重复一遍。
      const kindWord = known[0]!.kind === "ev" ? "证据" : "计算";
      const out: RootContent[] = [{ type: "text", value: `[${kindWord} ` } as Text];
      ids.forEach((id, index) => {
        if (index > 0) out.push({ type: "text", value: "、" } as Text);
        out.push(makeLink(id, String(known[index]!.n)));
      });
      out.push({ type: "text", value: "]" } as Text);
      return out;
    }
    const out: RootContent[] = [{ type: "text", value: "[" } as Text];
    ids.forEach((id, index) => {
      if (index > 0) out.push({ type: "text", value: " / " } as Text);
      out.push(makeLink(id, citationText(known[index]!)));
    });
    out.push({ type: "text", value: "]" } as Text);
    return out;
  }
  // 有的编号在附录里找不到:保留括号,只把能定位的做成链接,未知编号原样留着。
  const out: RootContent[] = [{ type: "text", value: "[" } as Text];
  ids.forEach((id, index) => {
    if (index > 0) out.push({ type: "text", value: " / " } as Text);
    const label = labels.get(id);
    out.push(label ? makeLink(id, citationText(label)) : { type: "text", value: id } as Text);
  });
  out.push({ type: "text", value: "]" } as Text);
  return out;
}

/** Transform text nodes only, never HTML, code, existing links or images. */
export function citationPlugin(ids: Set<string>, prefix: string, appendix = false, display?: CitationDisplay) {
  return () => (tree: Root) => {
    const anchored = new Set<string>();
    function makeLink(id: string, text: string): Link {
      const label = display?.labels.get(id);
      const title = display?.titleFor?.(id) ?? (label ? `${citationText(label)} · 定位证据 ${id}` : `定位证据 ${id}`);
      return { type: "link", url: `#${prefix}${id}`, title, children: [{ type: "text", value: text }] };
    }
    function visit(parent: Root | RootContent) {
      if (!("children" in parent) || ["link", "linkReference", "image", "imageReference"].includes(parent.type)) return;
      // 表头中文名:只改显示,不动数据单元格。
      if (parent.type === "table") {
        const head = parent.children[0];
        if (head?.type === "tableRow") {
          for (const cell of head.children) {
            if (cell.type !== "tableCell" || cell.children.length !== 1) continue;
            const only = cell.children[0];
            if (only?.type !== "text") continue;
            const translated = HEADER_CN[only.value.trim()];
            if (translated) only.value = translated;
          }
        }
      }
      if (appendix && parent.type === "tableRow") {
        const cell = parent.children[0];
        const first = cell?.children.length === 1 ? cell.children[0] : null;
        const id = first?.type === "text" ? first.value.trim() : "";
        if (ID.test(id) && ids.has(id) && !anchored.has(id)) {
          parent.data = { ...parent.data, hProperties: { id: `${prefix}${id}`, tabIndex: -1 } };
          anchored.add(id);
        }
      }
      const children: RootContent[] = [];
      for (const child of parent.children) {
        if (child.type !== "text") { visit(child); children.push(child); continue; }
        // 原始附录里的 raw 文件名 / 端点脚本是审计线索,不翻译;正文才做术语转换。
        const value = appendix ? child.value : humanizeTerms(child.value);
        const matches = [...value.matchAll(CITE_GROUP)];
        let at = 0;
        for (const match of matches) {
          const start = match.index!;
          const raw = match[0]!;
          const group = match[1];
          if (group) {
            const groupIds = splitGroup(group);
            const known = groupIds.filter((id) => ids.has(id));
            if (known.length === 0) continue;
            children.push({ type: "text", value: value.slice(at, start) } as Text);
            children.push(...groupNodes(groupIds, display, makeLink));
            at = start + raw.length;
            continue;
          }
          const id = raw;
          if (!ids.has(id)) continue;
          children.push({ type: "text", value: value.slice(at, start) } as Text);
          const label = display?.labels.get(id);
          children.push(makeLink(id, label ? `[${citationText(label)}]` : id));
          at = start + raw.length;
        }
        children.push({ type: "text", value: value.slice(at) } as Text);
      }
      // Text replacement preserves each parent's phrasing/content category.
      parent.children = children as typeof parent.children;
    }
    visit(tree);
  };
}
