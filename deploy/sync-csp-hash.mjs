// 让 CSP 的 script-src 哈希跟 dist/index.html 的内联脚本保持一致（2026-11-02）。
//
// 背景：deploy/inline-theme-init.mjs 会把 theme-init.js 内联进 index.html，少一个阻塞的跨境往返；
// CSP 用 sha256 精确放行。但只要内联脚本改一个字，旧哈希就失效，浏览器会拦掉主题首帧脚本，
// 控制台每次加载都报 CSP 违规，深色用户还会先闪一下浅色。
//
// 本脚本在构建末尾运行：从 dist/index.html 重新算哈希，写回 nginx 的 security-headers.conf。
// 没有 sudo / 没有 /etc/nginx 的开发机自动跳过；线上 nginx 配置不可写时直接失败，避免静默放过。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST_HTML = path.join(ROOT, "desktop", "dist", "index.html");
const REPO_CONF = path.join(ROOT, "deploy", "nginx", "snippets", "security-headers.conf");
const LIVE_CONF = "/etc/nginx/snippets/security-headers.conf";

function fail(message) {
  console.error(`sync-csp-hash: ${message}`);
  process.exit(1);
}

if (!existsSync(DIST_HTML)) fail(`找不到 ${DIST_HTML}，请先构建前端`);

const html = readFileSync(DIST_HTML, "utf8");
const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
const hashes = [...new Set(inline.map((code) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`))];
const scriptSrc = ["'self'", ...hashes].join(" ");

function rewrite(conf, label) {
  const lineRe = /(add_header Content-Security-Policy ")([^"]*)(" always;)/;
  const m = conf.match(lineRe);
  if (!m) fail(`${label} 里找不到 Content-Security-Policy`);
  const next = m[2].replace(/script-src [^;]*;/, `script-src ${scriptSrc};`);
  if (next === m[2]) {
    console.log(`sync-csp-hash: ${label} 已是当前哈希，跳过`);
    return { changed: false, content: conf };
  }
  console.log(`sync-csp-hash: ${label} 更新 script-src -> ${scriptSrc}`);
  return { changed: true, content: conf.replace(lineRe, `$1${next}$3`) };
}

const liveExists = existsSync(LIVE_CONF);
if (liveExists) {
  const live = readFileSync(LIVE_CONF, "utf8");
  const out = rewrite(live, LIVE_CONF);
  if (out.changed) {
    const r = spawnSync("sudo", ["-n", "tee", LIVE_CONF], { input: out.content, encoding: "utf8" });
    if (r.status !== 0) fail(`写 ${LIVE_CONF} 失败（需要 sudo -n tee）: ${r.stderr?.trim() || r.status}`);
    console.log(`sync-csp-hash: 已写入 ${LIVE_CONF}`);
  }
} else {
  console.log(`sync-csp-hash: 未找到 ${LIVE_CONF}（开发机），只同步仓库副本`);
}

// 仓库副本保持可审查；如果仓库副本还没有哈希，也补上。
if (existsSync(REPO_CONF)) {
  const repo = readFileSync(REPO_CONF, "utf8");
  const out = rewrite(repo, REPO_CONF);
  if (out.changed) writeFileSync(REPO_CONF, out.content);
}
