import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { liveQuoteCodes } from "../src/verticals/finance/lib/homeDashboard.ts";

const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");

test("首页行情名单：持仓读出来之前不先问一遍，读出来后自选+持仓一次问齐", () => {
  assert.deepEqual(liveQuoteCodes(["600519", "000001"], ["000001", "00700.HK"], false), [], "持仓还没回来：先别发只有自选的那一轮");
  assert.deepEqual(liveQuoteCodes(["600519", "000001"], ["000001", "00700.HK"], true), ["600519", "000001", "00700.HK"]);
  assert.deepEqual(liveQuoteCodes([], [], true), []);
  assert.deepEqual(liveQuoteCodes(["AAPL"], [], true), ["AAPL"], "持仓读取失败也要能看自选行情");
});

test("首页不再先发一遍只有自选的行情、持仓回来后再发一遍", () => {
  const dash = read("components/HomeDashboard.tsx");
  assert.match(dash, /const holdingsReady = view !== null \|\| holdErr !== null;/, "持仓成功或失败都算读完了，别一直等");
  assert.match(dash, /liveQuoteCodes\(watch, heldCodes, holdingsReady\)/);
});
