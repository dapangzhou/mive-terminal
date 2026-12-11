import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("研究报告区区分未校验、缺失与资料不完整，不渲染未放行正文", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom" });
  try {
    // Markdown 实现是按需 chunk(见 src/core/ai/MarkdownView.tsx):SSR 里先预热,断言才能看到渲染后的正文
    const md = await server.ssrLoadModule("/src/core/ai/MarkdownView.tsx") as { preloadMarkdown: () => Promise<void> };
    await md.preloadMarkdown();
    const { ResearchReport } = await server.ssrLoadModule("/src/verticals/finance/components/ResearchReport.tsx");
    const render = (availability: string | undefined, report: string | null, run_status = "running") => renderToStaticMarkup(createElement(ResearchReport, {
      result: { run_id: "test", report, appendix: null, availability, run_status },
    }));
    for (const state of ["unvalidated", undefined]) {
      const html = render(state, "DRAFT_CANARY");
      assert.match(html, /尚未通过最终校验/); assert.doesNotMatch(html, /DRAFT_CANARY/);
    }
    assert.match(render("missing", null), /尚无报告文件/);
    assert.match(render("ready", "<script>正文</script>", "complete"), /&lt;script&gt;正文/);
    const partial = render("ready", "VALIDATED_REPORT", "incomplete");
    assert.match(partial, /VALIDATED_REPORT/); assert.match(partial, /资料不完整/);
    const withAppendix = (availability: string) => renderToStaticMarkup(createElement(ResearchReport, {
      result: { run_id: "test", availability, run_status: "complete",
        report: "## 研究结论\n\n**证据优先** [ev-test]\n\n![remote](https://example.com/tracker.png)\n\n[unsafe](javascript:alert(1))",
        appendix: "## 引用明细\n\n| 证据 | 资料期 |\n| --- | --- |\n| ev-test | 2026-06 |\n\nAPPENDIX_CANARY" },
    }));
    const ready = withAppendix("ready");
    assert.match(ready, /<h2>研究结论<\/h2>/);
    assert.match(ready, /<strong>证据优先<\/strong>/);
    assert.match(ready, /<table>/); assert.match(ready, /APPENDIX_CANARY/);
    assert.match(ready, /证据附录/);
    assert.doesNotMatch(ready, /<img|tracker\.png|href="javascript:/);
    assert.doesNotMatch(withAppendix("unvalidated"), /APPENDIX_CANARY|研究结论/);
    assert.match(ready, /href="#reference-[^"]+ev-test"/);
    assert.match(ready, /<tr id="reference-[^"]+ev-test" tabindex="-1">/);
    const citations = renderToStaticMarkup(createElement(ResearchReport, { result: {
      run_id: "second-run", availability: "ready", run_status: "complete",
      report: "同段 [ev-a / ev-b]，计算 (calc-a)。未收录 [ev-missing]。\n\n`ev-a`\n\n[原始链接](https://example.com/ev-a)",
      appendix: "| id | 来源 |\n| --- | --- |\n| ev-a | A |\n| ev-b | B |\n| calc-a | ev-a |",
    } }));
    for (const id of ["ev-a", "ev-b", "calc-a"]) {
      assert.match(citations, new RegExp(`href="#reference-[^"]+second-run-${id}"`));
      assert.equal((citations.match(new RegExp(` id="reference-[^"]+second-run-${id}"`, "g")) ?? []).length, 1);
    }
    assert.doesNotMatch(citations, /href="#[^"]+ev-missing"/);
    assert.match(citations, /<code>ev-a<\/code>/);
    assert.match(citations, /href="https:\/\/example.com\/ev-a"/);
    const footnote = render("ready", "正文[^1]\n\n[^1]: 来源说明", "complete");
    assert.match(footnote, /id="user-content-fnref-1"/);
    assert.match(footnote, /aria-describedby="footnote-label"/);
    assert.match(footnote, /aria-label="Back to reference 1"/);
    const invalid = renderToStaticMarkup(createElement(ResearchReport, { result: {
      run_id: "boundary", availability: "ready", run_status: "complete",
      report: "other-ev-a ev-a- _ev-a ev-a_more",
      appendix: "| id | 来源 |\n| --- | --- |\n| ev-a | A |",
    } }));
    assert.doesNotMatch(invalid.split("</article>")[0], /<a /);
    const structured = renderToStaticMarkup(createElement(ResearchReport, { result: {
      run_id: "structured-run", availability: "ready", run_status: "complete",
      report: "营收 [ev-bbbbbb]，利润 [ev-cccccc]，增速 [calc-dddddd]，未知 [ev-zzzzzz]。",
      appendix: `# 报告附录 · 300124(CN)· 运行 structured-run · 状态 complete

- 证据 2 条 · 计算 1 条 · 取数端点 1 个 · 数据源冲突 0 条

## A. 取数账本

| 端点 | 状态 | 退出码 | 耗时 ms | raw 文件 | 注入 |
|---|---|---|---|---|---|
| fetch_financials | ok | 0 | 2793 | 2 |  |

## C. 计算 DAG(calc id → 函数 → 输出 → 输入引用)

| calc id | 函数 | 输出 | 单位 | 状态 | 输入引用 |
|---|---|---|---|---|---|
| calc-dddddd | growth_rate | 0.1234 | 小数 | ok | ev-bbbbbb ev-cccccc |

## E. 数据缺口

- [estimates] em_reports:optional_skipped — 没有覆盖该股的研报

## G. 证据索引(按端点 / 字段排序)

| id | 端点脚本 | 字段 | 值 | 单位 | 币种 | 期间 | 来源 | 链接 | raw |
|---|---|---|---|---|---|---|---|---|---|
| ev-bbbbbb | akshare.stock_financial_abstract | revenue_cum | 1151369423.37 | 元 | CNY | 2026-06-30 | sina |  | raw/a |
| ev-cccccc | akshare.stock_financial_abstract | net_profit_parent_cum | 123456789.5 | 元 | CNY | 2026-06-30 | sina |  | raw/b |`,
    } }));
    const article = structured.split("</article>")[0]!;
    const articleText = article.replace(/<[^>]*>/g, "");
    assert.match(articleText, /证据 1/); assert.match(articleText, /证据 2/); assert.match(articleText, /计算 1/);
    assert.match(articleText, /ev-zzzzzz/);
    assert.doesNotMatch(articleText, /ev-bbbbbb|ev-cccccc|calc-dddddd/);
    assert.match(structured, /证据与计算附录/);
    assert.match(structured, /2 条证据 · 1 项计算 · 1 处缺口/);
    assert.match(structured, /role="tablist"/);
    assert.match(structured, /<details[^>]*class="research-evidence/);
    assert.doesNotMatch(structured, /<details[^>]*\sopen/);
    assert.match(structured, /<tr id="reference-[^"]+structured-run-ev-bbbbbb" tabindex="-1"/);
    const appendixText = (structured.split(/<details[^>]*class="research-evidence[^"]*"[^>]*>/)[1] ?? "").replace(/<[^>]*>/g, "");
    assert.doesNotMatch(appendixText, /ev-[a-z]{6}|calc-[a-z]{6}/);
    assert.match(appendixText, /营业收入\(累计\)/);
    assert.match(appendixText, /11\.51 亿元/);
    const page = fs.readFileSync(`${root}/src/verticals/finance/pages/Research.tsx`, "utf8");
    assert.match(page, /<ResearchReport result=\{report\} \/>/);
    assert.match(page, /report\.run_id === active\.run_id/);
  } finally { await server.close(); }
});
