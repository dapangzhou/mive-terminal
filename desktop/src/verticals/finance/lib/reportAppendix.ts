/**
 * 报告正文写的是 ev-… / calc-… 原始编号,后端附录也是给机器看的表格。
 * 这一层只做**显示翻译**:把编号变成「证据 12 / 计算 3」,把字段 / 函数 / 状态
 * 换成中文,把金额按单位缩到亿 / 万,并保留原始编号给悬停提示与审计。
 *
 * 🔴 不改后端产物、不推断缺失数据:解析不了的附录原样交回调用方,由它退回
 *    旧的 Markdown 渲染;正文里没有出现在附录中的编号也保留原样。
 */
import { fieldLabel, showValue } from "./reportDiff.ts";

export type CitationKind = "ev" | "calc";

export interface CitationLabel {
  id: string;
  kind: CitationKind;
  n: number;
}

export interface LedgerRow {
  script: string;
  status: string;
  exitCode: string;
  durationMs: string;
  rawFiles: string;
  injected: string;
}

export interface StageRow {
  stage: string;
  status: string;
  evidenceIds: string;
  calculationIds: string;
  gaps: string;
  summary: string;
}

export interface CalcRow {
  id: string;
  fn: string;
  output: string;
  unit: string;
  status: string;
  refs: string;
}

export interface EvidenceRow {
  id: string;
  endpoint: string;
  field: string;
  value: string;
  unit: string;
  currency: string;
  period: string;
  source: string;
  link: string;
  raw: string;
}

export interface GapRow {
  stage: string;
  operation: string;
  reason: string;
  detail: string;
}

export interface AppendixData {
  ledger: LedgerRow[];
  stages: StageRow[];
  calcs: CalcRow[];
  conflicts: string[];
  gaps: string[];
  finalErrors: string[];
  evidence: EvidenceRow[];
  counts: { evidence: number; calculations: number; endpoints: number; conflicts: number };
}

interface Section {
  key: string;
  title: string;
  lines: string[];
}

const SECTION_HEAD = /^##\s+([A-Z])\.\s*(.*)$/;
const RULE_ROW = /^:?-{3,}:?$/;

function sectionize(markdown: string): { prelude: string[]; sections: Section[] } {
  const prelude: string[] = [];
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const match = SECTION_HEAD.exec(line);
    if (match) {
      current = { key: match[1] ?? "", title: match[2] ?? "", lines: [] };
      sections.push(current);
      continue;
    }
    (current ? current.lines : prelude).push(line);
  }
  return { prelude, sections };
}

/** 表格行按未转义的 `|` 切开。后端 `cell()` 会把内容里的 `|` 写成 `\|`。 */
function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? "";
    if (char === "\\" && text[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (char === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function isRuleRow(row: string[]): boolean {
  return row.length > 0 && row.every((cell) => RULE_ROW.test(cell));
}

function tablesIn(lines: string[]): string[][][] {
  const tables: string[][][] = [];
  let current: string[][] = [];
  const flush = () => {
    if (!current.length) return;
    tables.push(current);
    current = [];
  };
  for (const line of lines) {
    if (line.trim().startsWith("|")) {
      const row = splitRow(line);
      if (!isRuleRow(row)) current.push(row);
    } else {
      flush();
    }
  }
  flush();
  return tables;
}

function bullets(lines: string[]): string[] {
  return lines.map((line) => line.trim()).filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim());
}

function column(header: string[], names: string[], fallback: number): number {
  for (const name of names) {
    const index = header.indexOf(name);
    if (index >= 0) return index;
  }
  return fallback;
}

function cell(row: string[], index: number): string {
  return index >= 0 ? (row[index] ?? "") : "";
}

function countFrom(prelude: string[], re: RegExp, fallback: number): number {
  for (const line of prelude) {
    const match = re.exec(line);
    if (match) return Number(match[1]);
  }
  return fallback;
}

/**
 * 解析 `report_appendix.md`。只认编排器现在的 A–G 结构;结构变了或只是
 * 一个不认识的小表格时返回 null,调用方走旧渲染,避免把附录读错。
 */
export function parseAppendix(markdown: string): AppendixData | null {
  if (!markdown.trim()) return null;
  const { prelude, sections } = sectionize(markdown);
  const byKey = new Map(sections.map((section) => [section.key, section]));

  const evidenceTable = tablesIn(byKey.get("G")?.lines ?? [])[0];
  const calcTable = tablesIn(byKey.get("C")?.lines ?? [])[0];
  const evidenceHeader = evidenceTable?.[0] ?? [];
  const calcHeader = calcTable?.[0] ?? [];
  const evidenceOk = evidenceHeader.includes("端点脚本") && evidenceHeader.includes("字段");
  const calcOk = calcHeader[0] === "calc id" && calcHeader.includes("函数");
  if (!evidenceOk && !calcOk) return null;

  const evidence: EvidenceRow[] = [];
  if (evidenceTable && evidenceOk) {
    const iId = column(evidenceHeader, ["id"], 0);
    const iEndpoint = column(evidenceHeader, ["端点脚本"], 1);
    const iField = column(evidenceHeader, ["字段"], 2);
    const iValue = column(evidenceHeader, ["值"], 3);
    const iUnit = column(evidenceHeader, ["单位"], 4);
    const iCurrency = column(evidenceHeader, ["币种"], 5);
    const iPeriod = column(evidenceHeader, ["期间"], 6);
    const iSource = column(evidenceHeader, ["来源"], 7);
    const iLink = column(evidenceHeader, ["链接"], 8);
    const iRaw = column(evidenceHeader, ["raw"], 9);
    for (const row of evidenceTable.slice(1)) {
      const id = cell(row, iId);
      if (!id) continue;
      evidence.push({
        id, endpoint: cell(row, iEndpoint), field: cell(row, iField), value: cell(row, iValue),
        unit: cell(row, iUnit), currency: cell(row, iCurrency), period: cell(row, iPeriod),
        source: cell(row, iSource), link: cell(row, iLink), raw: cell(row, iRaw),
      });
    }
  }

  const calcs: CalcRow[] = [];
  if (calcTable && calcOk) {
    const iId = column(calcHeader, ["calc id"], 0);
    const iFn = column(calcHeader, ["函数"], 1);
    const iOutput = column(calcHeader, ["输出"], 2);
    const iUnit = column(calcHeader, ["单位"], 3);
    const iStatus = column(calcHeader, ["状态"], 4);
    const iRefs = column(calcHeader, ["输入引用"], 5);
    for (const row of calcTable.slice(1)) {
      const id = cell(row, iId);
      if (!id) continue;
      calcs.push({
        id, fn: cell(row, iFn), output: cell(row, iOutput), unit: cell(row, iUnit),
        status: cell(row, iStatus), refs: cell(row, iRefs),
      });
    }
  }

  const ledger: LedgerRow[] = [];
  const ledgerTable = tablesIn(byKey.get("A")?.lines ?? [])[0];
  if (ledgerTable?.[0]?.includes("端点")) {
    const header = ledgerTable[0];
    const iScript = column(header, ["端点"], 0);
    const iStatus = column(header, ["状态"], 1);
    const iExit = column(header, ["退出码"], 2);
    const iDuration = column(header, ["耗时 ms"], 3);
    const iRawFiles = column(header, ["raw 文件"], 4);
    const iInjected = column(header, ["注入"], 5);
    for (const row of ledgerTable.slice(1)) {
      ledger.push({
        script: cell(row, iScript), status: cell(row, iStatus), exitCode: cell(row, iExit),
        durationMs: cell(row, iDuration), rawFiles: cell(row, iRawFiles), injected: cell(row, iInjected),
      });
    }
  }

  const stages: StageRow[] = [];
  const stageTable = tablesIn(byKey.get("B")?.lines ?? [])[0];
  if (stageTable?.[0]?.includes("阶段")) {
    const header = stageTable[0];
    const iStage = column(header, ["阶段"], 0);
    const iStatus = column(header, ["状态"], 1);
    const iEvidence = column(header, ["引用证据"], 2);
    const iCalcs = column(header, ["引用计算"], 3);
    const iGaps = column(header, ["缺口"], 4);
    const iSummary = column(header, ["摘要"], 5);
    for (const row of stageTable.slice(1)) {
      stages.push({
        stage: cell(row, iStage), status: cell(row, iStatus), evidenceIds: cell(row, iEvidence),
        calculationIds: cell(row, iCalcs), gaps: cell(row, iGaps), summary: cell(row, iSummary),
      });
    }
  }

  const conflicts = bullets(byKey.get("D")?.lines ?? []).filter((line) => line !== "(无)");
  const gaps = bullets(byKey.get("E")?.lines ?? []).filter((line) => line !== "(无)");
  const finalErrors = bullets(byKey.get("F")?.lines ?? []).filter((line) => line !== "(无)");

  return {
    ledger, stages, calcs, conflicts, gaps, finalErrors, evidence,
    counts: {
      evidence: countFrom(prelude, /证据\s*(\d+)\s*条/, evidence.length),
      calculations: countFrom(prelude, /计算\s*(\d+)\s*条/, calcs.length),
      endpoints: countFrom(prelude, /取数端点\s*(\d+)\s*个/, ledger.length),
      conflicts: countFrom(prelude, /数据源冲突\s*(\d+)\s*条/, conflicts.length),
    },
  };
}

/**
 * 正文先出现先编号,没在正文出现的按 `ids` 的顺序补齐。证据与计算各自从 1 开始,
 * 这样正文里的「证据 12」和附录第 12 条证据永远对得上。
 */
export function citationLabelsFromIds(report: string, ids: Set<string>): Map<string, CitationLabel> {
  const order: string[] = [];
  const seen = new Set<string>();
  const prose = report.replace(/```[\s\S]*?```/g, "");
  for (const match of prose.matchAll(/(?<![a-zA-Z0-9_-])(ev|calc)-[a-zA-Z0-9-]+(?![a-zA-Z0-9_-])/g)) {
    const id = match[0]!;
    if (!ids.has(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }

  const labels = new Map<string, CitationLabel>();
  let evidenceNumber = 0;
  let calcNumber = 0;
  for (const id of order) {
    const kind: CitationKind = id.startsWith("calc-") ? "calc" : "ev";
    if (kind === "ev") evidenceNumber += 1;
    else calcNumber += 1;
    labels.set(id, { id, kind, n: kind === "ev" ? evidenceNumber : calcNumber });
  }
  return labels;
}

export function citationLabels(report: string, data: AppendixData | null): Map<string, CitationLabel> {
  if (!data) return new Map();
  const ids = new Set<string>();
  for (const row of data.evidence) ids.add(row.id);
  for (const row of data.calcs) ids.add(row.id);
  return citationLabelsFromIds(report, ids);
}

export const citationText = (label: CitationLabel) => `${label.kind === "ev" ? "证据" : "计算"} ${label.n}`;

/** 文本类字段的取值也是代码(交易时段、是否交易日),显示时翻成人话。 */
const VALUE_CN: Record<string, string> = {
  post_close: "盘后",
  pre_open: "盘前",
  trading: "盘中",
  closed: "休市",
  true: "是",
  false: "否",
};

/** 计算 / 证据表里的普通数值:整数原样,小数最多两位;极小的数保留两位有效数字,不抹成 0。 */
function compactNumber(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return n;
  if (Math.abs(n) >= 0.01) return Number(n.toFixed(2));
  return Number(n.toPrecision(2));
}

export function formatValue(value: string, unit: string): string {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "null" || raw === "-") return "—";
  const u = unit.trim();
  const number = Number(raw);
  if (!Number.isFinite(number)) {
    const text = VALUE_CN[raw.toLowerCase()] ?? raw;
    return u && u !== "text" && u !== "date" && u !== "bool" ? `${text} ${u}` : text;
  }
  if (u === "小数") return `${Number((number * 100).toFixed(2))}%`;
  if (u === "%") return `${Number(number.toFixed(2))}%`;
  if (u === "text" || u === "date") return raw;
  if (u === "bool") return number === 0 ? "否" : "是";
  // 「源单位」表示后端不知道量纲、沿用数据源:只显示数字,不编一个单位出来。
  if (u === "源单位") return String(compactNumber(number));
  return showValue(compactNumber(number), u);
}

const CALC_CN: Record<string, string> = {
  quarterize: "累计值拆单季",
  latest_quarter: "取最新单季",
  ttm_sum: "近四季合计",
  ttm_yoy: "近四季同比",
  qoq: "单季环比",
  growth_rate: "增长率",
  ratio: "比率",
  cagr: "年化增速",
  forward_cagr: "前瞻年化增速",
  forward_pe: "前瞻市盈率",
  pe_ttm_from_parts: "TTM 市盈率(自算)",
  pe_deducted_annualized: "扣非年化市盈率",
  percentile_rank: "历史分位",
  consensus_dispersion: "一致预期分歧",
  forward_vs_ttm_judgement: "前瞻与 TTM 判读",
  pe_digestion_years: "PE 消化年数",
  pe_digestion_scenarios: "PE 消化情景",
  peg: "PEG",
  technical_indicators: "技术指标",
  chip_distribution: "筹码分布",
  earnings_reaction: "财报后市场反应",
  earnings_surprise: "业绩超预期幅度",
  ttm_from_ytd: "累计值推近四季",
  ttm_yoy_from_ytd: "累计值同比",
  fx_convert: "汇率换算",
};

export const calcLabel = (fn: string) => CALC_CN[fn] ?? fn;

const STATUS_CN: Record<string, string> = {
  ok: "正常", complete: "完成", incomplete: "资料不完整", failed: "失败", partial: "部分完成",
  running: "进行中", cancelled: "已取消", not_meaningful: "无意义", error: "错误",
  pending: "待跑", unvalidated: "未通过校验",
};

export const statusLabel = (status: string) => STATUS_CN[status] ?? status;

const STAGE_CN: Record<string, string> = {
  profile: "公司画像", financials: "财务", estimates: "一致预期", valuation: "估值",
  risk: "风险与卡口", report: "成稿",
};

export const stageLabel = (stage: string) => STAGE_CN[stage] ?? stage;

const ENDPOINT_CN: Record<string, string> = {
  fetch_quote: "行情快照",
  fetch_trade_calendar: "交易日历",
  fetch_profile: "公司概况",
  fetch_financials: "财务报表",
  fetch_estimates: "一致预期",
  fetch_pe_history: "估值历史",
  fetch_kline: "日K线",
  fetch_announcements: "公告",
  fetch_news: "新闻",
  fetch_market_news: "市场新闻",
  fetch_dividend_history: "分红历史",
  fetch_valuation_history: "估值历史",
};

export const endpointLabel = (script: string) => ENDPOINT_CN[script] ?? script;

const REASON_CN: Record<string, string> = {
  optional_skipped: "可选数据未接入",
  upstream_missing: "上游数据缺失",
  source_partial: "来源不完整",
  not_applicable: "本阶段不适用",
  insufficient_data: "数据不足",
};

export const reasonLabel = (reason: string) => REASON_CN[reason] ?? reason;

const OPERATION_CN: Record<string, string> = {
  sina_income_statement: "利润表",
  sina_balance_sheet: "资产负债表",
  sina_cashflow: "现金流量表",
  em_reports: "逐篇研报",
  em_dividend_history: "分红历史",
  bs_valuation_history: "估值历史",
  fetch_pe_history: "估值历史",
  next_disclosure: "预约披露日",
  cninfo_irm: "互动易问答",
  em_stock_news: "个股新闻",
  bs_kline_qfq: "前复权日K",
};

/** `quarterize:revenue_cum` 这种带角色后缀的 operation 也翻成「拆单季 · 营业收入」 */
export function operationLabel(operation: string): string {
  const [fn = "", role = ""] = operation.split(":");
  const left = CALC_CN[fn] ?? OPERATION_CN[fn] ?? fn;
  return [left, role ? appendixFieldLabel(role) : ""].filter(Boolean).join(" · ");
}

const FIELD_EXTRA: Record<string, string> = {
  prev_close: "昨收", change_pct: "涨跌幅", turnover_pct: "换手率", turnover_rate: "换手率", amount: "成交额",
  float_market_cap: "流通市值", pe_static: "市盈率(静态)", eps_basic_cum: "基本每股收益(累计)",
  eps_consensus_mean: "一致预期每股收益均值", eps_consensus_min: "一致预期下限",
  eps_consensus_max: "一致预期上限", eps_analyst_count: "预测机构数", pe_ttm_latest: "最新市盈率(TTM)",
  pb_mrq: "市净率(MRQ)", industry: "行业", listing_date: "上市日", session_phase: "交易时段",
  reference_quote_day: "参考报价日", kline_count: "日K根数", volume: "成交量",
  security_name: "证券简称", market: "市场", exchange: "交易所", announcement_title: "公告标题",
  total_market_cap: "总市值", pe_ttm: "市盈率(TTM)", pb: "市净率", price: "股价",
  revenue_cum: "营业收入(累计)", net_profit_parent_cum: "归母净利润(累计)",
  net_profit_deducted_cum: "扣非净利润(累计)", shareholder_count: "股东户数",
  margin_financing_balance_latest: "融资余额", lockup_upcoming_count: "待解禁批次",
  dragon_tiger_count: "龙虎榜次数", block_trade_count: "大宗交易笔数",
  research_report_count_1y: "近一年研报数",
  last_close: "昨收", last_trading_day: "最近交易日", previous_trading_day: "前一交易日",
  is_today_trading_day: "今日是否交易日", close_unadjusted: "收盘价(不复权)",
  close_qfq_latest: "最新收盘价(前复权)", pb_mrq_latest: "最新市净率(MRQ)",
  pe_ttm_traded_history_points: "市盈率历史交易日数", ipo_date: "上市日",
  industry_csrc: "证监会行业", kline_points: "日K根数", volume_latest: "最新成交量",
};

export const appendixFieldLabel = (field: string) => FIELD_EXTRA[field] ?? fieldLabel(field);

const SOURCE_CN: Record<string, string> = {
  sina_abstract: "新浪财经",
  sina: "新浪财经",
  szse: "深交所",
  sse: "上交所",
  hkex: "港交所",
  tencent: "腾讯行情",
  baostock: "Baostock",
  ths: "同花顺",
  eastmoney: "东方财富",
  em: "东方财富",
  cninfo: "巨潮资讯",
};

/** 数据来源名保持可追溯,但把代码名换成机构名;不认识的照原样。 */
export const sourceLabel = (source: string) => SOURCE_CN[source] ?? source;

function evidenceSummary(row: EvidenceRow): string {
  return [appendixFieldLabel(row.field), formatValue(row.value, row.unit), sourceLabel(row.source), row.period]
    .filter(Boolean).join(" · ");
}

function calcSummary(row: CalcRow): string {
  const value = row.output ? formatValue(row.output, row.unit) : "见报告明细";
  return [calcLabel(row.fn), value].filter(Boolean).join(" · ");
}

/** 悬停提示:先给中文摘要,最后保留原始编号,需要核对时还能对回后端。 */
export function citationTitle(label: CitationLabel, data: AppendixData | null): string {
  if (!data) return citationText(label);
  const row = label.kind === "ev" ? data.evidence.find((item) => item.id === label.id) : data.calcs.find((item) => item.id === label.id);
  if (!row) return citationText(label);
  return `${citationText(label)} · ${label.kind === "ev" ? evidenceSummary(row as EvidenceRow) : calcSummary(row as CalcRow)}（原始编号 ${label.id}）`;
}

/** 把证据 / 计算引用串翻成「证据 1、2；计算 3」;映射不到的编号原样保留。 */
export function refLabels(refs: string, labels: Map<string, CitationLabel>): string {
  const parts = refs.split(/\s+/).filter(Boolean).map((id) => {
    const label = labels.get(id);
    return label ? citationText(label) : id;
  });
  return parts.length ? parts.join("、") : "—";
}

/** 数据源冲突行里的字段名和编号也翻成人话;值本身照原样。 */
export function conflictText(line: string, labels: Map<string, CitationLabel>): string {
  const at = line.indexOf(" @ ");
  const head = at > 0 ? appendixFieldLabel(line.slice(0, at).trim()) : line;
  const rest = at > 0 ? line.slice(at) : "";
  return (head + rest).replace(/(?<![a-zA-Z0-9_-])((?:ev|calc)-[a-zA-Z0-9-]+)(?![a-zA-Z0-9_-])/g, (id) => {
    const label = labels.get(id);
    return label ? citationText(label) : id;
  });
}

/** 附录 E 的一行:`[阶段] operation:reason — 详情`。 */
export function parseGap(line: string): GapRow {
  const match = /^\[([^\]]+)\]\s*(.*?)\s*[:：]\s*([a-z_]+)\s*[—–-]\s*(.*)$/.exec(line);
  if (!match) return { stage: "", operation: "", reason: "", detail: line };
  return { stage: match[1] ?? "", operation: match[2] ?? "", reason: match[3] ?? "", detail: match[4] ?? "" };
}

/**
 * 缺口详情是编排器写给排查者看的,里面会直接出现端点 / 操作代码名与 _plan.json。
 * 只做显示替换;数字、交易日、影响范围都原样保留。
 */
export function detailText(text: string): string {
  const known = (token: string) => ENDPOINT_CN[token] ?? OPERATION_CN[token];
  let out = String(text ?? "")
    .replace(/_plan\.json/g, "运行配置")
    .replace(/\bscope=core\b/g, "端点范围=核心")
    .replace(/\bexit_code=/g, "退出码=")
    .replace(/\bmin\/max\b/g, "下限/上限")
    // 「分红历史(em_dividend_history)」:中文旁边再挂一遍中文就重复了,整个括号去掉。
    .replace(/([\u4e00-\u9fff])\s*[（(]\s*([a-z][a-z0-9_]*)\s*[)）]/g,
      (whole, before: string, token: string) => (known(token) ? before : whole))
    .replace(/\b[a-z][a-z0-9_]*\b/g, (token) => known(token) ?? token);
  // 原文可能已经写了中文名又跟一个代码名(「未提供 逐篇研报 em_reports 扩展端点」),翻完会连着两遍。
  for (const label of new Set([...Object.values(ENDPOINT_CN), ...Object.values(OPERATION_CN)])) {
    out = out.replace(new RegExp(`${label}\\s+${label}`, "g"), label);
  }
  return out;
}

/** 正文里的引擎术语 / 端点名。只做显示,不改任何数值与结论。 */
const ENDPOINT_TERMS = /\b(fetch_[a-z_]+)\b/g;
const OPERATION_TERMS = /\b(sina_income_statement|sina_balance_sheet|sina_cashflow|em_reports|em_dividend_history|bs_valuation_history|next_disclosure|cninfo_irm|em_stock_news|bs_kline_qfq)\b/g;
const SOURCE_TERMS = /\b(sina_abstract|szse|sse|hkex|tencent|baostock|ths|eastmoney)\b/g;
const CALC_TERMS = /\b(latest_quarter|ttm_sum|ttm_yoy|qoq|growth_rate|technical_indicators|chip_distribution|earnings_reaction|earnings_surprise)\b/g;

export function humanizeTerms(text: string): string {
  return text
    .replace(/\bsession_phase=post_close\b/g, "交易时段=盘后")
    .replace(/\bsession_phase=pre_open\b/g, "交易时段=盘前")
    .replace(/\bsession_phase=trading\b/g, "交易时段=盘中")
    .replace(/\boutput\.display\b/g, "输出明细")
    .replace(/\bconflicts\.json\b/g, "冲突清单")
    .replace(/\bunit=/g, "单位=")
    .replace(/\bmoney=true\b/g, "金额口径=是")
    .replace(/\bConnectionError:\s*RemoteDisconnected\b/g, "连接被远端断开")
    .replace(/\bPhase\s*0\b/g, "阶段 0")
    .replace(/\byears=(\d+)\b/g, "跨 $1 年")
    .replace(/\btolerance\b/g, "容差")
    .replace(/\bdetails\b/g, "明细")
    .replace(/\bpe_static\b/g, "PE(静态)")
    .replace(/\bpe_ttm\b/g, "PE(TTM)")
    .replace(/\bpeTTM\b/g, "PE(TTM)")
    .replace(/\bpb_mrq\b/g, "PB(MRQ)")
    .replace(/\bpbMRQ\b/g, "PB(MRQ)")
    .replace(/\bPE_TTM\b/g, "PE(TTM)")
    .replace(/\bmax\s*÷\s*min\b/g, "最高÷最低")
    .replace(/\bmin\/max\b/g, "最低/最高")
    .replace(/\bmax\b/g, "最高")
    .replace(/\bmin\b/g, "最低")
    .replace(/\btext\b/g, "文本")
    .replace(/\bdate\b/g, "日期")
    .replace(/\bbool\b/g, "是否")
    .replace(/\bdif\b/g, "DIF(差离值)")
    .replace(/\bdea\b/g, "DEA(信号线)")
    .replace(/\bhist\b/g, "柱")
    .replace(/\bpost_close\b/g, "盘后")
    .replace(/\bpre_open\b/g, "盘前")
    .replace(/\bcomplete\b(?=[。\n]|$)/g, "完成")
    .replace(/\bnull\b/g, "空值")
    .replace(/\bratio\b/g, "比率")
    .replace(/\bprofile\b/g, "公司画像")
    .replace(/\brisk\s*阶段/g, "风险阶段")
    .replace(/\bcalc\b(?!-)/g, "计算")
    .replace(/\bvalue\b/g, "数值")
    .replace(/\bunit\b/g, "单位")
    // 「经 quarterize 拆单季」翻成「经拆单季」,避免「经 累计值拆单季 拆单季」。
    .replace(/经\s*quarterize\s*拆单季/g, "经拆单季")
    .replace(CALC_TERMS, (name) => CALC_CN[name] ?? name)
    .replace(SOURCE_TERMS, (name) => SOURCE_CN[name] ?? name)
    .replace(/\breason_code=([a-z_]+)\b/g, (_m, code: string) => `原因=${reasonLabel(code)}`)
    .replace(/\boperation=([a-z_]+(?::[a-z_]+)?)\b/g, (_m, code: string) => `操作=${operationLabel(code)}`)
    .replace(ENDPOINT_TERMS, (name) => endpointLabel(name))
    .replace(OPERATION_TERMS, (name) => operationLabel(name))
    .replace(/\bis_stale=false\b/g, "报价未过期")
    .replace(/\bis_stale=true\b/g, "报价已过期")
    .replace(/\bquote_decision=normal\b/g, "报价判定=正常")
    .replace(/\bforward_above\b/g, "前瞻高于事实口径")
    .replace(/\bforward_below\b/g, "前瞻低于事实口径")
    .replace(/\bforward_approx\b/g, "前瞻与事实接近")
    .replace(/\bmoat\b/g, "护城河");
}

/** 阶段摘要里还会出现字段名和计算函数名,再补一层字段 / 函数的显示名。
 *  这里用短名:摘要多是「累计值经 quarterize 拆出…」,写成「经 累计值拆单季 拆出」会重复。 */
const PROSE_CALC: Record<string, string> = {
  quarterize: "拆单季", latest_quarter: "取最新单季", ttm_sum: "近四季合计",
  ttm_yoy: "近四季同比", qoq: "单季环比", growth_rate: "增长率", ratio: "比率",
};

export function summaryText(text: string, labels?: Map<string, CitationLabel>): string {
  // 先换掉 ev-/calc- 编号:否则后面的 `calc` 词替换会把编号打断。
  let out = String(text ?? "");
  if (labels?.size) {
    out = out.replace(/(?<![a-zA-Z0-9_-])(?:ev|calc)-[a-zA-Z0-9-]+(?![a-zA-Z0-9_-])/g, (id) => {
      const label = labels.get(id);
      return label ? citationText(label) : id;
    });
  }
  return humanizeTerms(out)
    .replace(/\bas_of\b/g, "截至")
    .replace(/\bworth\.html\b/g, "一致预期页")
    .replace(/\bcalc\b(?!-)/g, "计算")
    .replace(/\bprofile\b/g, "公司画像")
    .replace(/非\s*stale\b/g, "报价未过期")
    .replace(/\bstale\b/g, "报价已过期")
    .replace(/\bquote_date\b/g, "报价日期")
    .replace(/\blisted\b/g, "已上市")
    .replace(/\b([a-z][a-z0-9_]*)\b/g,
      (token) => PROSE_CALC[token] ?? FIELD_EXTRA[token] ?? OPERATION_CN[token] ?? token);
}
