import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

/**
 * 操作逻辑一致化的源码棘轮：
 * - 页面级状态进地址栏（刷新 / 后退不丢）；
 * - 页面级分页统一用 PageTabs；
 * - 刷新按钮统一用 RefreshButton；
 * - 危险操作统一走 ConfirmDialog，页面里不再直接 confirm()；
 * - 个股入口和加自选各只有一份实现。
 */
const root = new URL("../src/verticals/finance/", import.meta.url);
const read = (p: string) => fs.readFileSync(new URL(p, root), "utf8");

test("页面级状态写进地址栏", () => {
  const cases: [string, RegExp][] = [
    ["pages/DailyReview.tsx", /useUrlState<ViewMode>\("view", "live"/],
    ["pages/Calendar.tsx", /useUrlState<Days>\("days"/],
    ["pages/Calendar.tsx", /useUrlCsvState<EventGroup>\("groups"/],
    ["pages/Candidates.tsx", /useUrlState<CheckState>\("view", "met"/],
    ["pages/Portfolio.tsx", /useUrlState<Sub>\("sub", "perf"/],
    ["pages/Research.tsx", /useUrlState<"mine" \| "all">\("archive", "mine"/],
    ["pages/Notes.tsx", /useUrlParam\("note"/],
    ["pages/Watchlist.tsx", /useUrlParam\("symbol"/],
  ];
  for (const [file, re] of cases) assert.match(read(file), re, `${file} 的页面状态要写进地址`);
});

test("页面级分页统一用 PageTabs（不再各画一套按钮）", () => {
  for (const file of ["pages/Intel.tsx", "pages/Signals.tsx", "pages/Candidates.tsx"]) {
    const src = read(file);
    assert.match(src, /import \{ PageTabs \} from "@\/components\/ui\/PageTabs";/, `${file} 要复用 PageTabs`);
    assert.match(src, /<PageTabs/, `${file} 的分页要走 PageTabs`);
    assert.doesNotMatch(src, /aria-pressed=\{tab === key\}/, `${file} 不要再手写一套 tab 选中态`);
  }
});

test("页面级刷新统一用 RefreshButton，文案只有一份", () => {
  for (const file of ["pages/Intel.tsx", "pages/Signals.tsx", "pages/Candidates.tsx", "pages/Calendar.tsx", "pages/DailyReview.tsx", "pages/Portfolio.tsx", "pages/Watchlist.tsx"]) {
    const src = read(file);
    assert.match(src, /import \{ RefreshButton \} from "@\/components\/ui\/RefreshButton";/, `${file} 要用统一的刷新按钮`);
    assert.match(src, /<RefreshButton/, `${file} 要渲染 RefreshButton`);
    assert.doesNotMatch(src, /重新取行情|重新取数/, `${file} 不再各叫各的刷新文案`);
  }
});

test("危险操作统一走 ConfirmDialog，页面里不再直接 confirm()", () => {
  for (const file of ["pages/Notes.tsx", "pages/Inbox.tsx", "pages/Research.tsx", "pages/MyReports.tsx"]) {
    const src = read(file);
    assert.match(src, /import \{ ConfirmDialog \} from "@\/components\/ui\/ConfirmDialog";/, `${file} 要用统一的确认框`);
    assert.doesNotMatch(src, /\bwindow\.confirm\(|(^|[^.\w])confirm\(/m, `${file} 不要再弹浏览器原生 confirm`);
  }
  assert.match(read("components/ui/ConfirmDialog.tsx"), /role="dialog"|showModal\(\)/, "确认框要是真对话框");
});

test("个股入口与加自选各只有一份实现", () => {
  assert.match(read("pages/Candidates.tsx"), /<StockLink symbol=\{r\.symbol\}/, "候选池代码/简称点进个股研究");
  assert.match(read("components/ui/StockLink.tsx"), /`\/research\?symbol=\$\{encodeURIComponent\(symbol\)\}`/, "个股地址只在这里拼");
  for (const file of ["pages/Research.tsx", "pages/Debate.tsx"]) {
    assert.match(read(file), /<WatchStar symbol=/, `${file} 的加自选走 WatchStar`);
    assert.doesNotMatch(read(file), /加入自选|已在自选/, `${file} 不再手写一套加自选按钮`);
  }
  assert.match(read("lib/watchlist.ts"), /export function removeWatch/, "自选移除与添加走同一条队列");
});
