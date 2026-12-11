/**
 * **按需加载的 Markdown 渲染器**,所有 Markdown 渲染点统一用它。
 *
 * 🔴 为什么不让各页面直接 `import ReactMarkdown`:它连 remark-gfm 一整套
 *    (micromark / mdast / unified,打包分析里约占入口 chunk 四分之一)。
 *    首屏(首页数据面板、导航)用不到 Markdown —— 没有回答或报告要渲染;
 *    拆成独立 chunk 后,第一次真正要渲染时才下载,首屏少下载也少解析这些字节。
 *
 * 🔴 为什么不用 React.lazy / Suspense:首帧闪一下纯文本比"晚几十毫秒显示富文本"更难看,
 *    而且 SSR 渲染(界面测试走 renderToStaticMarkup)里 Suspense 只会渲染兜底、内容永远出不来。
 *    这里用模块级缓存 + 加载完成后自更新:块已就绪就**同步**渲染 Markdown;
 *    未就绪先按纯文本显示(可读、不丢内容),就绪后原地换成 Markdown。
 *    `main.tsx` 在首屏空闲时预热一次,正常使用看不到这次切换。
 */
import { memo, useEffect, useState, type ComponentType } from "react";
import type { Components, Options } from "react-markdown";

export interface MarkdownViewProps {
  children: string;
  /** 调用方自己的 remark 插件(应用内的小插件);remark-gfm 由实现统一加上,调用方不要再 import */
  plugins?: NonNullable<Options["remarkPlugins"]>;
  components?: Components;
}

let Impl: ComponentType<MarkdownViewProps> | null = null;
let inflight: Promise<void> | null = null;

/** 预热 Markdown 实现块。首屏空闲时调一次;测试里先 await 它,渲染就是同步的。 */
export function preloadMarkdown(): Promise<void> {
  inflight ??= import("./MarkdownImpl").then((m) => {
    Impl = (m as { default: ComponentType<MarkdownViewProps> }).default;
  });
  return inflight;
}

/** 仅供测试断言"确实用了 Markdown 实现"用 */
export function markdownReady(): boolean {
  return Impl !== null;
}

export const MarkdownView = memo(function MarkdownView({ children, plugins, components }: MarkdownViewProps) {
  const [ready, setReady] = useState(() => Impl !== null);
  useEffect(() => {
    if (ready) return;
    let alive = true;
    void preloadMarkdown().then(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [ready]);

  if (!ready || !Impl) return <span className="whitespace-pre-wrap break-words">{children}</span>;
  return <Impl plugins={plugins} components={components}>{children}</Impl>;
});
