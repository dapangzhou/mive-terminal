/**
 * 问财面板的界面纪律(源码级棘轮;渲染断言在副标题里不成立 —— SSR 首屏不跑 useEffect,
 * 而「打开不自动取数」恰恰是**没有**副作用,只能从源码上守):
 *   ① 打开栏目不发请求:面板里不许出现取数钩子 / useEffect,只有点击才调 run();
 *   ② 两个按钮分工:「查询」吃快照、「强制重查」真取(额度透明);
 *   ③ 401 / 未配置的理由要照实显示,不能说成「没有符合条件的标的」。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync(new URL("../src/verticals/finance/pages/Signals.tsx", import.meta.url), "utf8");
const panel = src.slice(src.indexOf("function IwencaiPanel()"), src.indexOf("export function Signals()"));
const tabsBlock = src.slice(src.indexOf("const TABS = ["), src.indexOf("const TAB_GROUPS"));

test("问财是「公司 · 资金 · 宏观」组里的一个入口,页面里真的挂上了面板", () => {
  assert.match(tabsBlock, /\{ key: "iwencai", group: "公司 · 资金 · 宏观", label: "问财查询", icon: Sparkles, desc: "[^"]*按需查询[^"]*"/);
  assert.match(src, /\{cur\.key === "iwencai" && <IwencaiPanel \/>\}/);
});

test("打开栏目不自动取数:面板里没有取数钩子 / useEffect,只有用户点击才调 run()", () => {
  assert.ok(panel.length > 500, "面板块要能切出来");
  assert.doesNotMatch(panel, /useArchiveThenRefresh|useEffect/);
  // 输入框只在回车时跑;两个按钮分别对应「吃快照」与「真取」
  assert.match(panel, /onKeyDown=\{\(e\) => \{ if \(e\.key === "Enter"\) void run\(false\); \}\}/);
  assert.match(panel, /onClick=\{\(\) => void run\(false\)\}/);
  assert.match(panel, /onClick=\{\(\) => void run\(true\)\}/);
  assert.match(panel, /disabled=\{busy \|\| !text\.trim\(\)\}/);
  assert.match(panel, /打开这个栏目不会自动取数/);
});

test("额度透明:命中缓存说「未消耗额度」、真取说消耗一次;示例词只填输入框不直接跑", () => {
  assert.match(panel, /本次命中 1 小时内缓存\(未消耗额度\)/);
  assert.match(panel, /本次为真取\(消耗约 1 次官方额度\)/);
  // 示例词:点击只 setMode + setText,不在点击里 run
  const chips = panel.slice(panel.indexOf("IWENCAI_EXAMPLES.map"), panel.indexOf("</div>", panel.indexOf("IWENCAI_EXAMPLES.map")));
  assert.match(chips, /setMode\(ex\.mode\); setText\(ex\.text\);/);
  assert.doesNotMatch(chips, /run\(/);
});

test("失败理由照实显示:401 不当成「没有符合条件的结果」;未配 Key 先给人话再列原话", () => {
  assert.match(panel, /d\.errors\.map\(\(x, i\) => <p key=\{i\}>· \{x\}<\/p>\)/);
  assert.match(panel, /上游返回空\(不是"没有符合条件的标的"\)/);
  assert.match(panel, /额度已用尽/);
  // 「未配 Key」是线上最常见的失败:除了取数层原话,还要有一句用户看得懂的话(且说清没消耗额度)
  assert.match(panel, /d\.errors\.some\(\(x\) => x\.includes\("IWENCAI_API_KEY"\)\)/);
  assert.match(panel, /不消耗额度/);
  // 服务端的取数额度护栏(429)是产品自己给的话:单独一块按"额度"显示,不能糊成"没连上"
  assert.match(panel, /e instanceof ApiError && \(e\.status === 429 \|\| String\(e\.code\)\.startsWith\("fetch_quota"\)\)/);
  assert.match(panel, /取数额度保护\(服务端拦下,没有消耗官方额度\)/);
  assert.match(panel, /else setNetErr\(e instanceof Error \? e\.message : String\(e\)\);/, "429 走额度文案,其余才落到「没连上」");
});

test("表格:空单元格显示「—」;数字右对齐等宽;长表横向滚动", () => {
  assert.match(panel, /v === "" \|\| v === undefined \? "—" : String\(v\)/);
  assert.match(panel, /typeof v === "number" && "text-right font-mono tabular-nums"/);
  assert.match(panel, /<div className="overflow-x-auto">/);
});

test("首屏真的渲染:四个模式 / 查询与强制重查 / 空态说明 / 读法护栏都在,渲染期间零请求", async () => {
  const { withRenderer, textOf } = await import("./helpers/render.ts");
  const { backend } = await import("../src/verticals/finance/lib/backend.ts");
  const original = backend.fetch;
  const calls: unknown[] = [];
  backend.fetch = async (endpoint, opts) => {
    calls.push({ endpoint, opts });
    throw new Error("首屏不该发请求");
  };
  try {
    const { IwencaiPanel } = await withRenderer((r) => r.load("/src/verticals/finance/pages/Signals.tsx"));
    const html = await withRenderer(async (r) => (r.html as (c: unknown, p: unknown) => string)(IwencaiPanel, {}));
    const text = textOf(html);
    assert.deepEqual(calls, [], "打开面板就发请求 = 白烧官方额度");
    for (const s of ["结构化数据", "研报", "公告", "新闻", "查询", "强制重查", "试试:", "打开这个栏目不会自动取数", "怎么读这组数"]) {
      assert.ok(text.includes(s), s);
    }
    assert.match(html, /placeholder="一句话问数据,如:创业板指最新市盈率"/);
    assert.match(text, /额度/);   // 护栏与额度事实与输入框同屏
  } finally { backend.fetch = original; }
});
