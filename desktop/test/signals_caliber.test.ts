/**
 * 产业信号页的两条"口径与诚实"棘轮(2026-10-16 全站全检发现):
 *
 * ① 宏观卡片:缺值不能显示成「—%」—— 那看着像一个 0.0% 的读数("缺数据"与"确实是零"必须长得不一样);
 *    有值固定一位小数,与同一排的 PMI 同口径(上游给长尾浮点也不会突然多出七八位)。
 * ② 产业链期货的「资金流」列:必须与**单位 + 口径**同屏(元 / 折算亿元、同花顺当日口径、
 *    单品种的钱不可跨品种比大小)—— 这是本页自己的纪律:数字与口径不许分家。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const PAGE = fs.readFileSync(path.resolve(import.meta.dirname, "../src/verticals/finance/pages/Signals.tsx"), "utf8");
const AI_MESSAGES = fs.readFileSync(path.resolve(import.meta.dirname, "../src/core/ai/AiMessages.tsx"), "utf8");

test("宏观卡片:缺值给「—」(不带 %),有值固定一位小数", () => {
  // 实现已收进 lib/pct.ts 的 pctPlain(2026-10-16 全检十一:百分比格式化全垂类一份)——这里只守接线
  assert.match(PAGE, /const pctCard = \(v: number \| null \| undefined\) => pctPlain\(v, 1\)/);
  for (const field of ["ppi.latest.yoy_pct", "cpi.latest.yoy_pct", "cpi.latest.mom_pct", "gdp.latest.yoy_pct", "gdp.latest.industry_yoy_pct", "gdp.latest.service_yoy_pct"]) {
    assert.ok(PAGE.includes(`pctCard(${field})`), `${field} 要走 pctCard`);
  }
  // 旧写法(会渲染出「—%」)不许再出现
  assert.doesNotMatch(PAGE, /\?\? "—"\}%/, "缺值不能拼成「—%」");
  assert.doesNotMatch(PAGE, /latest\.(yoy_pct|mom_pct|industry_yoy_pct|service_yoy_pct) \?\? "—"/, "这些字段都改走 pctCard");
});

test("产业链期货:资金流的单位与口径与数字同屏(表头 title + 脚注)", () => {
  assert.match(PAGE, /title="同花顺官方口径的\*\*当日资金流\*\*\(元,表内折算成亿元\);这是\*\*单品种\*\*的钱/);
  assert.match(PAGE, /资金流单位：元（表内折算成亿元，同花顺官方\*\*当日资金流\*\*口径）/);
  assert.match(PAGE, /不是全市场资金流，别跨品种比大小/);
});

test("AI 气泡区:只在贴底时跟随滚到底——用户往上翻读不该被拽回来(源码棘轮)", () => {
  assert.match(AI_MESSAGES, /const follow = useRef\(true\)/, "要记住「是否跟随」");
  assert.match(AI_MESSAGES, /if \(!el \|\| !follow\.current\) return;/, "不跟随时不滚");
  assert.match(AI_MESSAGES, /follow\.current = el\.scrollHeight - el\.scrollTop - el\.clientHeight <= NEAR_BOTTOM_PX/, "贴底判定");
  assert.match(AI_MESSAGES, /onScroll=\{/, "要监听滚动更新跟随状态");
});
