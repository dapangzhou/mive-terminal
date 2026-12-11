// 把 <head> 里同步加载的 /theme-init.js 内联进 index.html（2026-10-31）。
//
// 为什么：theme-init 只有几百字节，却是一个**渲染阻塞**的外部脚本。首尔源站到国内的
// RTT 约 148ms，多一个请求就多一个完整往返，且它必须等下载完才继续解析，首屏被硬生生拖慢。
// 内联后 HTML 仍然 no-cache，改版立即生效；省掉的是每次首访/回访的 1 个跨境 RTT。
//
// 幂等：只有存在外部 <script src="/theme-init.js"></script> 时才替换；重复执行不会重复内联。
import fs from "node:fs";
import path from "node:path";

const dist = process.argv[2] || "dist";
const htmlPath = path.join(dist, "index.html");
const themePath = path.join(dist, "theme-init.js");
const TAG = '<script src="/theme-init.js"></script>';

if (!fs.existsSync(htmlPath)) {
  console.error(`inline-theme-init: 找不到 ${htmlPath}`);
  process.exit(1);
}
const html = fs.readFileSync(htmlPath, "utf8");
if (!html.includes(TAG)) {
  console.log("inline-theme-init: 已是内联/未引用，跳过");
  process.exit(0);
}
if (!fs.existsSync(themePath)) {
  console.error(`inline-theme-init: index.html 引用了 /theme-init.js，但 ${themePath} 不存在`);
  process.exit(1);
}
// </script> 若出现在脚本内容里会提前闭合标签；当前文件没有，仍做一次防御。
const code = fs.readFileSync(themePath, "utf8").replaceAll("</script", "<\\/script");
fs.writeFileSync(htmlPath, html.replace(TAG, `<script>${code}</script>`));
console.log(`inline-theme-init: 已内联 ${Buffer.byteLength(code)} 字节，少一个阻塞请求`);
