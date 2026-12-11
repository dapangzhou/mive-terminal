import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildDirectSymbolActions, buildPaletteItems, filterCommandItems } from "../src/verticals/finance/lib/commandPalette.ts";

const sectors = JSON.parse(
  readFileSync(new URL("../src/verticals/finance/data/sectors.json", import.meta.url), "utf8"),
).sectors as { key: string; label: string; tagline?: string; nodes?: string[] }[];

test("命令面板支持访客权限过滤与板块节点搜索", () => {
  const guestItems = buildPaletteItems({ isAdmin: false, sectors });
  const adminItems = buildPaletteItems({ isAdmin: true, sectors });

  assert.equal(guestItems.some((x) => x.to === "/my-stocks"), false, "访客不展示自选敏感路由");
  assert.equal(adminItems.some((x) => x.to === "/my-stocks"), true, "管理员展示自选路由");
  assert.equal(guestItems.some((x) => x.href === "/radar/latest.html" && x.external), true, "包含独立子站入口");

  const byKey = filterCommandItems(guestItems, "pcb");
  assert.equal(byKey[0]?.to, "/sectors/pcb");

  const themeHits = filterCommandItems(guestItems, "浅色");
  assert.equal(themeHits.some((x) => x.actionKind === "theme" && x.themePref === "light"), true);
});

test("输入股票代码可直接生成研究与辩论快捷项", () => {
  const cn = buildDirectSymbolActions("600519");
  assert.equal(cn.length, 2);
  assert.equal(cn[0]?.to, "/research?symbol=600519");
  assert.equal(cn[1]?.to, "/debate?symbol=600519");

  const us = buildDirectSymbolActions("AAPL");
  assert.equal(us.length, 1);
  assert.equal(us[0]?.to, "/research?symbol=AAPL");

  assert.deepEqual(buildDirectSymbolActions("随便查查"), []);
});
