import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

test("所有对话入口共用主题适配表面，普通数据卡不染色", () => {
  for (const file of ["core/ai/AiDock.tsx", "core/ai/AiConsole.tsx",
    "verticals/finance/components/ui/FinanceAiDock.tsx", "verticals/finance/pages/Backtest.tsx",
    "verticals/finance/pages/MyReports.tsx"]) assert.match(read(file), /ai-surface/, file);
  assert.match(read("core/ai/AiMessages.tsx"), /ai-composer/);
  assert.match(read("core/ai/AiMessages.tsx"), /ai-message-assistant/);
  assert.match(read("core/ai/AiDock.tsx"), /ai-chat-trigger/);
  assert.doesNotMatch(read("verticals/finance/components/ui/GlassCard.tsx"), /ai-surface/);
  const css = read("index.css");
  assert.match(css, /\.ai-surface\s*\{/);
  assert.match(css, /\.ai-surface \.prose/);
  assert.match(css, /color-scheme: light/);
  assert.match(css, /\.dark \.ai-surface\s*\{/);
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /\.dark \.ai-surface \.ai-composer/);
  assert.match(css, /\.dark \.ai-chat-trigger/);
  assert.match(css, /\.ai-surface\s*\{[^}]*background-color: #fff7f0;/);
  assert.match(css, /\.dark \.ai-surface\s*\{[^}]*background-color: #191a1e;/);
  assert.match(css, /\.dark \.ai-surface \.prose\s*\{[^}]*--tw-prose-body: #e4e4e7;/);
  assert.match(css, /\.ai-surface\s*\{[^}]*--primary: 20 80% 36%;/);
  assert.match(css, /\.dark \.ai-surface\s*\{[^}]*--primary: 15 100% 60%;/);
  assert.match(css, /\.dark \.ai-surface \.ai-message-user\s*\{[^}]*background: #2c2d32;/);
  assert.match(css, /\.dark \.ai-surface \.ai-send\s*\{[^}]*background: #ff6429;/);
  for (const hook of ["ai-message-assistant", "ai-message-user", "ai-input", "ai-send"]) {
    assert.ok(css.includes(`.dark .ai-surface .${hook}`), hook);
    assert.ok(read("verticals/finance/pages/Backtest.tsx").includes(hook), hook);
  }
  assert.match(css, /\.dark \.ai-surface \.ai-input:focus-within/);
});

test("🔴 AI 入口拦人之前要看服务端默认来源 —— 公开部署上只看本机 localStorage 会恒判『没配』", () => {
  // 实测(mive.top):资讯雷达「今日要点/标题翻译」与每日复盘只判了本机那份,服务端明明有后台默认来源,
  // 页面却一直显"先选择模型";后端 /chat 不带 llm 字段照样答得出来。
  for (const file of ["verticals/finance/pages/Intel.tsx", "verticals/finance/pages/DailyReview.tsx"]) {
    const src = read(file);
    assert.match(src, /useAiReady\(\)/, `${file} 要按「本机配置 + 服务端默认来源」判,与侧栏/对话入口同一口径`);
    assert.doesNotMatch(src, /hasLlm\(\)/, `${file} 还在只看本机 localStorage`);
    assert.match(src, /aiReady\.blocked/, `${file} 拦 AI 入口的判据要用 aiReady.blocked`);
  }
  // 对话入口（首页主对话 / 底部控制台 / 浮动面板）同一判据,且不再各自手抄一份 `runtime.status === "ok" || serverAi.available`:
  // 那三份手抄会把「本机配置读不懂 / 浏览器不让读存储」当成"能用",而这两类后端 requestRuntime 直接报错、不回落
  const dock = read("verticals/finance/components/ui/FinanceAiDock.tsx");
  assert.match(dock, /const configured = aiReady\.ready/);
  assert.equal((dock.match(/configured=\{aiReady\.ready\}/g) ?? []).length, 2, "控制台与浮动面板都要用同一判据");
  assert.match(dock, /runtimeLabel\(runtime, aiReady\.ready\)/, "头上那句『用谁的 AI』要与判据同源");
  assert.doesNotMatch(dock, /runtime\.status === "ok" \|\|/, "手抄的可用性判据要落回 useAiReady");
  // 引导(接入面板)只在**确定**没有模型时弹:否则公开部署上打开首页会闪一下「请接入 AI」
  assert.match(dock, /useState\(aiReady\.blocked\)/);
  assert.doesNotMatch(dock, /\{!configured && setupOpen/);
  // 判据只有一处实现:hook 与纯函数都走 aiConnection.aiAvailability,页面不再各写一份
  const hook = read("verticals/finance/hooks/useAiReady.ts");
  assert.match(hook, /aiAvailability\(runtime, serverAi\)/);
  // 自动翻译那一轮要等服务端答复落地再动手(否则会在公开部署上闪一句错话),手动点击不受此限
  assert.match(read("verticals/finance/pages/Intel.tsx"), /refreshing \|\| aiReady\.pending\) return;/);
});

test("侧栏只显示已接入的 AI，不再有 Agent 开关", () => {
  const layout = read("verticals/finance/components/layout/Layout.tsx");
  assert.match(layout, /data-ai-identity className="mt-1\.5 space-y-0\.5"/);
  // 公开部署:本机没配 AI 时显示服务端默认来源,标签函数要拿到 useServerAi 的结果
  assert.match(layout, /aiConnectionLabel\(aiRuntime, serverAi\)/);
  assert.doesNotMatch(layout, /AgentToggle/);
  assert.equal(fs.existsSync(new URL("../src/verticals/finance/components/ui/AgentToggle.tsx", import.meta.url)), false);
});
