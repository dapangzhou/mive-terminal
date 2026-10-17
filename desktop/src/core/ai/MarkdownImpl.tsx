/**
 * Markdown 渲染的**实际实现**,只由 `core/ai/MarkdownView.tsx` 动态加载。
 *
 * 🔴 单独成文件的唯一原因:**让 react-markdown + remark-gfm 整条链进独立 chunk**。
 *    打包分析里 micromark / mdast / unified 这些模块合计约占入口 chunk 四分之一;
 *    首屏(首页数据面板、导航)用不到 Markdown —— 渲染第一条回答 / 报告时才下载它。
 *    ⚠️ 不要在别处 import 本文件:一旦被静态引入,这些字节又回到入口 chunk。
 */
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

import { noRemoteImages } from "./noRemoteImages";

export interface MarkdownViewProps {
  children: string;
  /** 调用方自己的 remark 插件(应用内的小插件);remark-gfm 由本组件统一加上,调用方不要再 import */
  plugins?: NonNullable<Options["remarkPlugins"]>;
  components?: Components;
}

export default function MarkdownImpl({ children, plugins, components }: MarkdownViewProps) {
  return (
    // noRemoteImages 放最前:即使某个渲染点忘了传,图片也默认不发请求(调用方可以继续覆盖其它标签)
    <ReactMarkdown remarkPlugins={[remarkGfm, ...(plugins ?? [])]} components={{ ...noRemoteImages, ...components }}>
      {children}
    </ReactMarkdown>
  );
}
