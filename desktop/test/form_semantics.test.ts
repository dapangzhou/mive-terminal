import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer } from "./helpers/render.ts";

test("个股搜索框有 name 与 id，表单语义完整", async () => {
  await withRenderer(async (r) => {
    const { SymbolSearch } = await r.load("/src/verticals/finance/components/SymbolSearch.tsx");
    const html = r.html(SymbolSearch, {
      value: "",
      onChange: () => undefined,
      placeholder: "600519 / 腾讯 / AAPL",
      ariaLabel: "股票代码",
    });
    assert.match(html, /<input[^>]*\bname="symbol"/);
    assert.match(html, /<input[^>]*\bid="[^"]+"/);
  });
});
