/**
 * 批次七 · a11y + 百分比格式化统一(2026-10-16 全检十一)。
 *
 * 三件事:
 *   ① 百分比格式化**全垂类一份**(`lib/pct.ts`):原来七处各写各的,还有**同名不同单位**
 *      (`perfView.pctSigned` 收 0..1 的比例,别处的 `pct` / `AUCTION_PCT` 收已是百分数的值)——
 *      传错单位不报错,只会静静显示成 100 倍 / 百分之一的数。现在按"输入单位 × 要不要符号"分成
 *      pctValue / pctSigned / pctShare / pctPlain,名字里带单位。
 *   ② AiDock 浮层的读屏语义:role=dialog + aria-modal + aria-label,打开时焦点进面板;触发按钮带
 *      aria-haspopup / aria-expanded。
 *   ③ EChart 默认开 aria,并**注册 AriaComponent** —— 不注册的话 `aria.enabled` 是静默无效的,
 *      代码看着"开了读屏",实际什么都没发生。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { pctPlain, pctShare, pctSigned, pctValue } from "../src/verticals/finance/lib/pct.ts";

const SRC = path.resolve(import.meta.dirname, "../src");

/** 读 src 下的文件;**只接受 src 内的相对路径**(边界校验:这条测试是唯一读文件的地方) */
function read(rel: string): string {
  const target = path.resolve(SRC, rel);
  if (!target.startsWith(SRC + path.sep)) throw new Error(`越界路径(只允许 src 内):${rel}`);
  return fs.readFileSync(target, "utf8");
}

test("百分比格式化:三种输入单位各自算对;缺值一律「—」(不是 0%)", () => {
  // 百分数输入(涨跌幅口径)
  assert.equal(pctValue(3.21), "+3.21%");
  assert.equal(pctValue(-1.5), "-1.50%");
  assert.equal(pctValue(0), "0.00%");
  assert.equal(pctValue(3.2, 0), "+3%");
  // 0..1 比例输入、带号(收益率口径)
  assert.equal(pctSigned(0.0321), "+3.21%");
  assert.equal(pctSigned(-0.005), "-0.50%");
  // 0..1 比例输入、不带号(占比/概率口径)
  assert.equal(pctShare(0.623), "62.3%");
  assert.equal(pctShare(0.623, 0), "62%");
  assert.equal(pctShare(1), "100.0%");
  // 百分数输入、不带号(宏观读数口径)
  assert.equal(pctPlain(4.7), "4.7%");
  // 缺值 / 非法值:一律「—」——「没有」与「是 0」必须分得开
  for (const f of [pctValue, pctSigned, pctShare, pctPlain]) {
    assert.equal(f(null), "—");
    assert.equal(f(undefined), "—");
    assert.equal(f(Number.NaN), "—");
  }
});

/** 已收编进 lib/pct.ts 的文件（棘轮范围；新迁移一处就往这里加一处） */
const UNIFIED = [
  "verticals/finance/components/EventStudyCard.tsx",
  "verticals/finance/components/HomeDashboard.tsx",
  "verticals/finance/components/ScenarioReplay.tsx",
  "verticals/finance/pages/DailyReview.tsx",
  "verticals/finance/pages/Intel.tsx",
  "verticals/finance/pages/Portfolio.tsx",
  "verticals/finance/pages/Research.tsx",
  "verticals/finance/pages/Signals.tsx",
  "verticals/finance/pages/Watchlist.tsx",
  "verticals/finance/lib/backtestView.ts",
  "verticals/finance/lib/eventStudyView.ts",
  "verticals/finance/lib/klineView.ts",
  "verticals/finance/lib/marketReview.ts",
  "verticals/finance/lib/replayView.ts",
  "verticals/finance/lib/xrayView.ts",
];

test("迁移棘轮:同类的百分比不再各写各的(已收编的都进 lib/pct.ts;范围见 UNIFIED)", () => {
  const files = UNIFIED;
  for (const f of files) {
    const text = read(f);
    assert.match(text, /from "@\/lib\/pct"|from "\.\/pct\.ts"/, `${f} 应改用 lib/pct.ts 的共享实现`);
    // 旧的本地表达式不许再抄回来(抄回去就破功);只管**百分数**写法,金额的加号不在此列
    assert.doesNotMatch(text, /\$\{v > 0 \? "\+" : ""\}\$\{v\.toFixed/, `${f} 还有本地的涨跌幅内联写法`);
    assert.doesNotMatch(text, /\$\{x > 0 \? "\+" : ""\}\$\{\(x \* 100\)\.toFixed/, `${f} 还有本地的收益率内联写法(kline)`);
    assert.doesNotMatch(text, /\(v \* 100\)\.toFixed\(1\)\}%/, `${f} 还有本地占比格式化`);
  }
  // perfView 的 pctSigned 保留为"转发"(实现只有一份,不为迁就老调用点再留第二份实现)
  const perf = read("verticals/finance/lib/perfView.ts");
  assert.match(perf, /import \{ pctSigned \} from "\.\/pct\.ts"/, "perfView 的 pctSigned 应从 pct.ts 引入");
  assert.match(perf, /export \{ pctSigned \}/, "perfView 要保留导出(五个老调用点不搬家)");
  assert.doesNotMatch(perf, /export const pctSigned = \(/, "perfView 不许再自己实现一份");
});

test("缺值不许拼成「—%」、百分数不许拼原始浮点(2026-10-17 补;这三条是最初的棘轮漏网处)", () => {
  // 起因:DailyReview 把缺值渲染成「—%」(看着像 0.0% 的读数),Watchlist 直接拼原始浮点(位数跟着
  // 上游小数走);上一版棘轮只查 .toFixed 字面量,恰好把这两类漏过去。三条一起钉住。
  for (const f of UNIFIED) {
    const text = read(f);
    assert.doesNotMatch(text, /—"\s*\}%/, `${f}: 缺值被拼成「—%」——「没有」与「是 0」必须分得开`);
    // fmt(x) 对 null 也给「—」,后头直接跟 % 同样渲染成「—%」;要先判空,或改用 pct* 助手
    assert.doesNotMatch(text, /(?<![$`])\{fmt\([^)]*\)\}%/, `${f}: fmt(缺值给「—」)后面直接跟 % 会渲染成「—%」`);
    // 百分数的符号与 % 不许手拼(位数会跟着原始浮点走);金额的加号不在此列(那类不以 % 结尾)
    assert.doesNotMatch(text, /> 0 \? "\+" : ""\}\$\{[^}]*\}%/, `${f}: 百分数不许再内联拼符号与 %`);
  }
});

test("页面分页统一用 PageTabs，选中态语义只维护一份（Signals / Intel）", () => {
  // 以前这两处是自绘 tab，选中态靠 CSS；现在统一走 PageTabs（aria-pressed 在组件里）
  for (const f of ["verticals/finance/pages/Signals.tsx", "verticals/finance/pages/Intel.tsx"]) {
    const text = read(f);
    assert.match(text, /import \{ PageTabs \} from "@\/components\/ui\/PageTabs";/, `${f} 要复用 PageTabs`);
    assert.match(text, /<PageTabs[\s\S]*?value=\{tab\}/, `${f} 的分页要受地址里的 tab 控制`);
  }
  assert.match(read("verticals/finance/components/ui/PageTabs.tsx"), /aria-pressed=\{value === key\}/, "PageTabs 自己带选中态语义");
});

test("AiDock 浮层有对话框语义,触发按钮标了展开态(读屏才不会把它当普通内容)", () => {
  const text = read("core/ai/AiDock.tsx");
  assert.match(text, /role="dialog"/);
  assert.match(text, /aria-modal="true"/);
  assert.ok(text.includes("aria-label={`${copy.panel} · ${page.title}`}"), "对话框要有可读的名字(面板名 + 页名)");
  assert.match(text, /aria-haspopup="dialog"/);
  assert.match(text, /aria-expanded=\{open\}/);
  assert.match(text, /panelRef\.current\?\.focus\(\)/, "打开时要把焦点移进面板");
});

test("EChart 默认开 aria,且 AriaComponent 已注册(不注册 aria.enabled 是静默无效的)", () => {
  const text = read("verticals/finance/components/ui/EChart.tsx");
  assert.match(text, /aria: \{ enabled: true/, "默认开 aria");
  assert.match(text, /echarts\.use\(\[[\s\S]*AriaComponent[\s\S]*\]\)/, "AriaComponent 必须在 echarts.use 里注册");
});
