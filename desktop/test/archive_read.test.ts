// 「读存档」这条链路的两个断点:后端真的收到了 archive 标记,以及**只有该读存档的几处**在传它。
//
// 线上症状(2026-10-15 晚,资讯雷达):服务端盘上存着上一次抓到的 106 个源的资讯,
// 页面却说「还没有抓取资讯,点上方刷新拉取(约 20-40 秒)」—— 因为读存档那一次没带标记,
// 服务端按端点时效上限(900 秒)把它判成了"没有"。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const bodies: string[] = [];

globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  bodies.push(String(init?.body ?? ""));
  const payload = { envelope: { status: "ok", evidence: [], errors: [], missing: [] }, duration_ms: 1, cached: false, fetched_at: new Date().toISOString() };
  return { ok: true, status: 200, text: async () => JSON.stringify(payload), json: async () => payload };
}) as unknown as typeof fetch;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage;

const { backend } = await import("../src/verticals/finance/lib/backend.ts");

test("backend.fetch 会把 archive 标记发给后端(且刷新时不带它)", async () => {
  bodies.length = 0;
  await backend.fetch("rss_news", { args: { industry: "ai", per_source: 6 }, archive: true });
  await backend.fetch("rss_news", { args: { industry: "ai", per_source: 6 }, refresh: true });
  assert.match(bodies[0]!, /"archive":true/, "读存档必须让后端知道");
  assert.doesNotMatch(bodies[1]!, /"archive"/, "刷新就是真取,不带存档标记");
  assert.match(bodies[1]!, /"refresh":true/);
});

test("🔴 传 archive 的只有「会标出数据多旧并立刻后台刷新」的那几处", () => {
  const api = read("verticals/finance/lib/api.ts");
  const lines = api.split("\n");
  const withArchive = (endpoint: string) => lines.filter((l) => l.includes(`"${endpoint}"`) && l.includes("archive"));
  // 资讯雷达(12 个赛道各一轮公开源:20-40 秒)、产业信号(GPU 租金:一年曲线 + 十几个合约)、
  // 事件概率、关注列表的新闻 / 公告 —— 这四处页面上都写着"更新于 X"并会立刻真取一次
  for (const endpoint of ["rss_news", "gpu_rent_thermometer", "macro_probability", "em_stock_news", "cninfo_announcements"]) {
    const hit = withArchive(endpoint);
    assert.ok(hit.length > 0, `${endpoint} 的存档读没有带 archive`);
    for (const l of hit) assert.match(l, /archive: !refresh/, `${endpoint}: 只该在"非刷新"的那次读存档`);
  }
  // 行情不给存档:那些页面没有"更新于"的落点,拿旧价当现价是真错(首页指数条、自选、持仓)
  for (const line of lines.filter((l) => l.includes('"tx_quotes_batch"'))) {
    assert.doesNotMatch(line, /archive/, `行情读不该带存档标记:${line.trim()}`);
  }
});

test("存档读的那一次是 refresh=false(调用方不会两个标记一起传)", () => {
  const api = read("verticals/finance/lib/api.ts");
  const radar = read("verticals/finance/pages/Intel.tsx");
  const signals = read("verticals/finance/pages/Signals.tsx");
  // 页面用自己的 archive 钩子:load(false) 走 api.xxx(),load(true) 走 api.xxxRefresh()
  assert.match(radar, /useArchiveThenRefresh<RadarData>\(\(r\) => \(r \? api\.radarRefresh\(\) : api\.radar\(\)\)/);
  assert.match(signals, /useArchiveThenRefresh<GpuRentData>\(\(r\) => \(r \? api\.gpuRentRefresh\(\) : api\.gpuRent\(\)\)/);
  assert.match(api, /radar: \(\) => radarOf\(false\)/);
  assert.match(api, /gpuRent: \(\) => gpuRentOf\(false\)/);
});

test("打开时读存档失败要说原因(旧实现空 catch:「存档读坏 / 500」与「还没有存档」在界面上同形)", async () => {
  const { openFailureNote } = await import("../src/core/data/useArchiveThenRefresh.ts");
  const note = openFailureNote(new Error("HTTP 500"));
  assert.match(note, /没读到存档/);
  assert.match(note, /HTTP 500/, "原因要原样带出来,不能只说「没读到」");
  assert.match(note, /正在重新取一次/, "也要说清楚接下来会自动再取一次");
});
