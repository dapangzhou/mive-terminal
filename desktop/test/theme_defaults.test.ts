import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

/**
 * 三态主题（跟随系统 / 浅色 / 深色）：
 * - 报告页和工作台未选过时默认「跟随系统」，不向 `vr-theme` 写入默认态；
 * - 只有用户主动切换为显式浅色/深色才写 `vr-theme`，切回跟随系统时清除；
 * - 监听系统 `prefers-color-scheme: dark` 变化（且不清除用户的显式覆盖）。
 */
test("报告页与工作台默认跟随系统，不把默认值写进共享键", () => {
  const report = fs.readFileSync(new URL("../public/report-theme.js", import.meta.url), "utf8");
  assert.match(report, /return "system";/, "报告页默认跟随系统");
  assert.match(report, /localStorage\.setItem\(KEY, next\)/, "用户显式切换后才写共享键");
  assert.match(report, /localStorage\.removeItem\(KEY\)/, "切回跟随系统时清除共享键");
  assert.match(report, /prefers-color-scheme: dark/, "报告页监听系统配色变化");

  const init = fs.readFileSync(new URL("../public/theme-init.js", import.meta.url), "utf8");
  assert.match(init, /pref === "system" && sysDark/, "首帧默认跟随系统配色");

  const spa = fs.readFileSync(new URL("../src/verticals/finance/hooks/useDarkMode.ts", import.meta.url), "utf8");
  assert.match(spa, /return "system";/, "工作台默认跟随系统");
  assert.match(spa, /matchMedia\(MQ\)/, "工作台监听系统配色变化");
  const mountEffects = spa.slice(0, spa.indexOf("const setPref"));
  assert.doesNotMatch(mountEffects, /storageSet\("vr-theme"/, "挂载与监听 effect 不能写共享键");
  assert.match(spa, /const setPref = useCallback[\s\S]*storageSet\("vr-theme"/, "只有主动切换才写共享键");
  assert.match(spa, /storageRemove\("vr-theme"\)/, "切回跟随系统时移除共享键");
});
