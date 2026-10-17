// 取数出口路由:哪些端点走境内出口、哪些必须留在本机。
//
// 路由判据在**注册表**(端点元数据 `egress: "cn"`),不在这层代码里 —— 所以这个测试
// 查的是注册表的标注对不对。依据:两台机器各跑一次全量健康扫描后的逐端点对照
// (实测有一批端点境内反而失败/超时,一刀切全量走境内会把它们从"有数据"变成"取不到")。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { usesRemoteEgress } from "../src/remote_fetch.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const registry = JSON.parse(fs.readFileSync(path.join(HERE, "..", "..", "datasources", "registry.json"), "utf8")) as {
  endpoints: { id: string; egress?: string }[];
};
const egressOf = (id: string) => registry.endpoints.find((e) => e.id === id)?.egress;

test("判据只认 egress=cn(缺省一律走本机=默认安全)", () => {
  assert.equal(usesRemoteEgress({ egress: "cn" }), true);
  assert.equal(usesRemoteEgress({}), false);
  assert.equal(usesRemoteEgress({ egress: "other" }), false);
  assert.equal(usesRemoteEgress(undefined), false);
  assert.equal(usesRemoteEgress(null), false);
});

test("本机不可达、境内可达的端点:注册表标了 egress=cn", () => {
  for (const ep of [
    "em_zt_pool", "em_yzt_pool", "em_zb_pool", "em_dt_pool", // 四池
    "ths_hot_reason", "ths_limit_up_pool",                   // 同花顺系
    "sina_turnover_rank", "sina_option_chain",               // 新浪股票子域
    "tdx_finance", "bs_kline_qfq", "fetch_pe_history",       // 通达信 / baostock
    "cninfo_irm", "index_constituents", "fetch_profile",
    // 2026-10-15 晚补标:中继实测 ok、首尔直连超时(ths_hot_list 399 条证据 / bs_valuation_history 14 条)
    "ths_hot_list", "bs_valuation_history",
    // 2026-10-16 补标:openapi.iwencai.com 的 DNS 变成纯 IPv4(CNAME → 60.204.3.68),首尔是黑洞、中继侧可达(401 实测)
    "iwencai_search", "iwencai_query",
  ]) {
    assert.equal(egressOf(ep), "cn", `${ep} 应当标 egress=cn`);
    assert.equal(usesRemoteEgress({ egress: egressOf(ep) }), true);
  }
});

test("境内反而失败/超时、本机正常的端点:不许标 egress", () => {
  // 实测"首尔有数据、上海失败"的那批;标了就是把它们弄坏
  for (const ep of [
    "macro_probability",   // 预测市场:境内被拒 / 超时
    "dram_spot_thermo",    // DRAM 现货:境内超时
    "rss_news",            // 策展信源:境内超时(本机 30-70 秒可取)
    "yahoo_kline", "yahoo_financials", "yahoo_consensus", // 雅虎系:境内 429 / 失败
    "finra_short_volume", "cftc_cot", "etf_shares", "indicators_hk",
    "sse_e_interaction", "policy_access",
  ]) {
    assert.notEqual(egressOf(ep), "cn", `${ep} 不许标 egress=cn`);
  }
});

test("标注规模异常要能看出来(太多/太少都说明对照没做或做错了)", () => {
  const cn = registry.endpoints.filter((e) => e.egress === "cn");
  assert.ok(cn.length >= 20 && cn.length <= 60, `egress=cn 的端点 ${cn.length} 个,超出合理范围(20-60)`);
  for (const e of registry.endpoints) {
    if (e.egress !== undefined) assert.equal(e.egress, "cn", `${e.id} 的 egress 取值非法`);
  }
});
