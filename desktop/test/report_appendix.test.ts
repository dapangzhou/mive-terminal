import assert from "node:assert/strict";
import test from "node:test";
import {
  appendixFieldLabel, calcLabel, citationLabels, citationText, citationTitle, conflictText, detailText, endpointLabel,
  formatValue, operationLabel, parseAppendix, parseGap, reasonLabel, refLabels, sourceLabel, statusLabel, summaryText,
} from "../src/verticals/finance/lib/reportAppendix.ts";
import { citationPlugin, humanizeTerms } from "../src/verticals/finance/lib/reportCitations.ts";

const APPENDIX = `# 报告附录 · 300124(CN)· 运行 r1 · 状态 complete

> 本附录由编排器从已校验产物自动生成。

- 证据 2 条 · 计算 2 条 · 取数端点 1 个 · 数据源冲突 1 条 · 端点范围 core(注册表 1.0.0)

## A. 取数账本

| 端点 | 状态 | 退出码 | 耗时 ms | raw 文件 | 注入 |
|---|---|---|---|---|---|
| fetch_financials | ok | 0 | 2793 | 2 |  |

## B. 阶段产物

| 阶段 | 状态 | 引用证据 | 引用计算 | 缺口 | 摘要 |
|---|---|---|---|---|---|
| financials | complete | 2 | 1 | 0 | 营收与利润已取到 |

## C. 计算 DAG(calc id → 函数 → 输出 → 输入引用)

| calc id | 函数 | 输出 | 单位 | 状态 | 输入引用 |
|---|---|---|---|---|---|
| calc-aaaaaa | ttm_sum | 1151369423.37 | 元 | ok | ev-bbbbbb ev-cccccc |
| calc-dddddd | growth_rate | 0.1234 | 小数 | ok | calc-aaaaaa |

## D. 数据源冲突(权威冲突集)

- pe_ttm @ sina: 12.3 / em: 12.8 (ev-bbbbbb)

## E. 数据缺口

- [estimates] em_reports:optional_skipped — 没有覆盖该股的研报

## G. 证据索引(按端点 / 字段排序)

| id | 端点脚本 | 字段 | 值 | 单位 | 币种 | 期间 | 来源 | 链接 | raw |
|---|---|---|---|---|---|---|---|---|---|
| ev-bbbbbb | akshare.stock_financial_abstract | revenue_cum | 1151369423.37 | 元 | CNY | 2026-06-30 | sina | [原文](<https://example.com/a>) | raw/a |
| ev-cccccc | akshare.stock_financial_abstract | net_profit_parent_cum | 123456789.5 | 元 | CNY | 2026-06-30 | sina |  | raw/b |
`;

test("附录 A–G 结构解析成可读数据，数字与期间保持后端原值", () => {
  const data = parseAppendix(APPENDIX);
  assert.ok(data);
  assert.deepEqual(data.counts, { evidence: 2, calculations: 2, endpoints: 1, conflicts: 1 });
  assert.equal(data.ledger[0]?.script, "fetch_financials");
  assert.equal(data.ledger[0]?.durationMs, "2793");
  assert.equal(data.stages[0]?.stage, "financials");
  assert.equal(data.calcs.length, 2);
  assert.equal(data.calcs[1]?.fn, "growth_rate");
  assert.equal(data.evidence.length, 2);
  assert.equal(data.evidence[0]?.id, "ev-bbbbbb");
  assert.equal(data.evidence[0]?.link, "[原文](<https://example.com/a>)");
  assert.equal(data.evidence[1]?.raw, "raw/b");
  assert.equal(data.gaps.length, 1);
  assert.equal(data.conflicts.length, 1);
  assert.deepEqual(data.finalErrors, []);
  assert.equal(parseAppendix("## 引用明细\n\n| 证据 | 资料期 |\n| --- | --- |\n| ev-x | 2026-06 |"), null);
  assert.equal(parseAppendix(""), null);
});

test("正文先出现先编号，证据与计算各自从 1 开始", () => {
  const data = parseAppendix(APPENDIX);
  assert.ok(data);
  const labels = citationLabels("先看 [calc-dddddd]，再核对 [ev-cccccc] 与 [ev-bbbbbb]。", data);
  assert.equal(citationText(labels.get("calc-dddddd")!), "计算 1");
  assert.equal(citationText(labels.get("ev-cccccc")!), "证据 1");
  assert.equal(citationText(labels.get("ev-bbbbbb")!), "证据 2");
  assert.equal(refLabels("ev-bbbbbb ev-cccccc calc-aaaaaa calc-dddddd", labels), "证据 2、证据 1、计算 2、计算 1");
  assert.equal(refLabels("", labels), "—");
});

test("数值按单位缩到亿 / 万，小数单位显示成百分比", () => {
  assert.equal(formatValue("1151369423.37", "元"), "11.51 亿元");
  assert.equal(formatValue("123456789.5", "元"), "1.23 亿元");
  assert.equal(formatValue("123456", "股"), "12.35 万股");
  assert.equal(formatValue("0.1234", "小数"), "12.34%");
  assert.equal(formatValue("12.345", "%"), "12.35%");
  assert.equal(formatValue("11", "期"), "11 期");
  assert.equal(formatValue("2026-06-30", "date"), "2026-06-30");
  assert.equal(formatValue("", "元"), "—");
  assert.equal(formatValue("null", "元"), "—");
  assert.equal(formatValue("1", "bool"), "是");
  assert.equal(formatValue("0", "bool"), "否");
  assert.equal(formatValue("post_close", "text"), "盘后");
  assert.equal(formatValue("true", "text"), "是");
  assert.equal(formatValue("687000000", "源单位"), "687000000");
  // 计算结果是长浮点数时只留两位,别把 1.2334494773519162 直接铺到表里。
  assert.equal(formatValue("1.2334494773519162", "倍"), "1.23 倍");
  assert.equal(formatValue("31.381543809148763", "倍"), "31.38 倍");
  assert.equal(formatValue("21.28520088721022", "百分点"), "21.29 百分点");
  assert.equal(formatValue("0.2318", "年"), "0.23 年");
  assert.equal(formatValue("0.004321", "倍"), "0.0043 倍");
});

test("函数、状态、端点、原因都有中文名，未知的照原样", () => {
  assert.equal(calcLabel("ttm_sum"), "近四季合计");
  assert.equal(calcLabel("custom_calc"), "custom_calc");
  assert.equal(statusLabel("not_meaningful"), "无意义");
  assert.equal(endpointLabel("fetch_financials"), "财务报表");
  assert.equal(reasonLabel("optional_skipped"), "可选数据未接入");
  assert.equal(operationLabel("quarterize:revenue_cum"), "累计值拆单季 · 营业收入(累计)");
  assert.equal(operationLabel("em_reports"), "逐篇研报");
  assert.equal(appendixFieldLabel("revenue_cum"), "营业收入(累计)");
  assert.equal(appendixFieldLabel("pe_ttm"), "市盈率(TTM)");
  assert.equal(appendixFieldLabel("unmapped_field"), "unmapped_field");
  assert.equal(appendixFieldLabel("eps_basic_cum"), "基本每股收益(累计)");
  assert.equal(sourceLabel("szse"), "深交所");
  assert.equal(sourceLabel("sina_abstract"), "新浪财经");
  assert.equal(sourceLabel("未知来源"), "未知来源");
});

test("缺口行与冲突行翻成人话，编号换成可读编号", () => {
  assert.deepEqual(parseGap("[estimates] em_reports:optional_skipped — 没有覆盖该股的研报"), {
    stage: "estimates", operation: "em_reports", reason: "optional_skipped", detail: "没有覆盖该股的研报",
  });
  assert.deepEqual(parseGap("没有结构的说明"), { stage: "", operation: "", reason: "", detail: "没有结构的说明" });
  const data = parseAppendix(APPENDIX);
  assert.ok(data);
  const labels = citationLabels("", data);
  assert.equal(conflictText("pe_ttm @ sina: 12.3 / em: 12.8 (ev-bbbbbb)", labels), "市盈率(TTM) @ sina: 12.3 / em: 12.8 (证据 1)");
  assert.equal(
    detailText("本次运行 _plan.json scope=core,未接入 fetch_pe_history / next_disclosure,exit_code=0"),
    "本次运行 运行配置 端点范围=核心,未接入 估值历史 / 预约披露日,退出码=0",
  );
  assert.equal(detailText("未提供分红历史(em_dividend_history)扩展端点"), "未提供分红历史扩展端点");
  assert.equal(detailText("未提供 逐篇研报 em_reports 扩展端点"), "未提供 逐篇研报 扩展端点");
  assert.equal(detailText("只依赖机构数与 min/max 区间"), "只依赖机构数与 下限/上限 区间");
  assert.equal(detailText("没有实现名的说明:2026-10-28 至 2026-10-27"), "没有实现名的说明:2026-10-28 至 2026-10-27");
  assert.equal(
    summaryText("行情取数日 2026-10-27、时间 16:14:30(盘后),quote_date 与交易日历 reference_quote_day 一致且 is_stale=false;累计值经 quarterize 拆出 11 期单季"),
    "行情取数日 2026-10-27、时间 16:14:30(盘后),报价日期 与交易日历 参考报价日 一致且 报价未过期;累计值经 拆单季 拆出 11 期单季",
  );
  assert.equal(
    summaryText("T = FY2026,as_of 2026-10-27,来源同花顺 worth.html;估值标准列全部由 calc 产出(calc-aaaaaa;profile 阶段 盘后非 stale)", labels),
    "T = FY2026,截至 2026-10-27,来源同花顺 一致预期页;估值标准列全部由 计算 产出(计算 1;公司画像 阶段 盘后报价未过期)",
  );
  assert.equal(
    summaryText("扣非年化 PE(calc-dddddd;[calc-aaaaaa / ev-bbbbbb])", labels),
    "扣非年化 PE(计算 2;[计算 1 / 证据 1])",
  );
  // 附录里没有的编号保持原样,不硬编一个号出来。
  assert.equal(summaryText("未知(calc-zzzzzz)", labels), "未知(calc-zzzzzz)");
  assert.match(citationTitle(labels.get("ev-bbbbbb")!, data), /^证据 1 · 营业收入\(累计\) · 11\.51 亿元 · 新浪财经 · 2026-06-30（原始编号 ev-bbbbbb）$/);
  assert.match(citationTitle(labels.get("calc-dddddd")!, data), /^计算 2 · 增长率 · 12\.34%（原始编号 calc-dddddd）$/);
});

test("正文引用渲染成「证据 12 / 计算 3」，原始编号只留在链接目标与悬停提示里", () => {
  const data = parseAppendix(APPENDIX);
  assert.ok(data);
  const labels = citationLabels("同段 [ev-bbbbbb、ev-cccccc] 与 [calc-aaaaaa / calc-dddddd]，未知 [ev-zzzzzz]。", data);
  const tree = { type: "root" as const, children: [{ type: "paragraph" as const, children: [
    { type: "text" as const, value: "同段 [ev-bbbbbb、ev-cccccc] 与 [calc-aaaaaa / calc-dddddd]，未知 [ev-zzzzzz]。" },
  ] }] };
  citationPlugin(new Set(labels.keys()), "p-", false, { labels, titleFor: (id: string) => citationTitle(labels.get(id)!, data) })()(tree);
  const texts = JSON.stringify(tree);
  // 类型词只出现一次:「[证据 1、2]」,不能变成「[证据 1 1]」
  assert.match(texts, /"value":"\[证据 "/);
  assert.match(texts, /"value":"\[计算 "/);
  assert.doesNotMatch(texts, /\[证据 1 /);
  assert.doesNotMatch(texts, /\[计算 1 /);
  assert.equal((texts.match(/"value":"、"/g) ?? []).length, 2);
  assert.match(texts, /ev-zzzzzz/);
  assert.doesNotMatch(texts, /"value":"\[ev-bbbbbb/);
  assert.doesNotMatch(texts, /"value":"\[calc-aaaaaa/);
  assert.match(texts, /#p-ev-bbbbbb/);
  assert.match(texts, /#p-calc-dddddd/);
  assert.match(texts, /原始编号 ev-bbbbbb/);
});

test("表头翻成中文，正文里的引擎术语也翻成人话", () => {
  const tree = { type: "root" as const, children: [{
    type: "table" as const, children: [
      { type: "tableRow" as const, children: [
        { type: "tableCell" as const, children: [{ type: "text" as const, value: "ev id" }] },
        { type: "tableCell" as const, children: [{ type: "text" as const, value: "raw" }] },
      ] },
      { type: "tableRow" as const, children: [
        { type: "tableCell" as const, children: [{ type: "text" as const, value: "|not-a-table|" }] },
      ] },
    ],
  }] };
  citationPlugin(new Set(), "p-")()(tree);
  const rendered = JSON.stringify(tree);
  assert.match(rendered, /"value":"证据"/);
  assert.match(rendered, /"value":"原始文件"/);

  assert.equal(humanizeTerms("fetch_financials 失败:reason_code=optional_skipped"), "财务报表 失败:原因=可选数据未接入");
  assert.equal(humanizeTerms("operation=em_reports 未接入"), "操作=逐篇研报 未接入");
  assert.equal(humanizeTerms("session_phase=post_close is_stale=false"), "交易时段=盘后 报价未过期");
  assert.equal(
    humanizeTerms("营收累计值经 quarterize 拆单季,null 未替代;unit=元、money=true;来源 sina_abstract"),
    "营收累计值经拆单季,空值 未替代;单位=元、金额口径=是;来源 新浪财经",
  );
  assert.equal(
    humanizeTerms("照抄 calc 的 output.display;本次 conflicts.json 为空;pe_static 24.64 倍;Phase 0 无端点;tolerance 10 百分点;years=2"),
    "照抄 计算 的 输出明细;本次 冲突清单 为空;PE(静态) 24.64 倍;阶段 0 无端点;容差 10 百分点;跨 2 年",
  );
  assert.equal(
    humanizeTerms("peTTM 27.83 / pbMRQ 3.75;max÷min 1.23;min 2.87 / max 3.54;unit=text、date、bool;MACD dif / dea / hist"),
    "PE(TTM) 27.83 / PB(MRQ) 3.75;最高÷最低 1.23;最低 2.87 / 最高 3.54;单位=文本、日期、是否;MACD DIF(差离值) / DEA(信号线) / 柱",
  );
});
