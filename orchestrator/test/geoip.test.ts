import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { geoText, openGeo } from "../src/geoip.ts";

test("归属地库缺失：如实标不可用，不编造位置", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-geo-missing-"));
  try {
    const geo = await openGeo(root);
    assert.equal(geo.status.available, false);
    assert.match(geo.status.error, /未安装城市归属地库/);
    assert.equal(geo.lookup("8.8.8.8"), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("归属地展示：市 · 省 · 国家；内网明确标出", () => {
  assert.equal(geoText({ country: "中国", country_code: "CN", region: "Zhejiang", city: "Hangzhou", asn: "AS56041", org: "China Mobile", private: false }), "Hangzhou · Zhejiang · 中国");
  assert.equal(geoText({ country: "内网", country_code: "", region: "", city: "", asn: "", org: "", private: true }), "内网");
  assert.equal(geoText(null), "未知");
});
