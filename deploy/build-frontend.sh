#!/usr/bin/env bash
# 构建前端并预压缩静态资源(gzip -9)。
# nginx 的 gzip_static on 会直接发 .gz 文件:字节最少、且不占用服务器压缩 CPU(2 核机器上很关键)。
# 改完代码后用这个脚本重建:deploy/build-frontend.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/usr/local/bin:$PATH"
cd "$ROOT/desktop"
npm run build
# --- 手工发布的静态目录：dist 每次构建会被清空，必须重建后补回来 ---
# /global-news/ 不在 desktop 仓库里，源目录在 $ROOT/global-news，
# 缺失会让 https://mive.top/global-news/latest.html 直接 404（2026-10-26 踩过）。
if [ -d "$ROOT/global-news" ]; then
  mkdir -p dist/global-news
  cp -a "$ROOT/global-news/." dist/global-news/
  echo "[build] 已恢复 dist/global-news($(find dist/global-news -maxdepth 1 -name '*.html' | wc -l) 个页面)"
else
  echo "[build] 警告：$ROOT/global-news 不存在，跳过恢复" >&2
fi

# 站点地图由稳定公开路由 + news-desk/reports 生成，避免新栏目/新闻页漏收录。
python3 "$ROOT/deploy/build_sitemap.py" --root "$ROOT"

# 入口 HTML 定稿：把 head 里同步加载的 theme-init.js 内联，首屏少一个阻塞的跨境往返。
node "$ROOT/deploy/inline-theme-init.mjs" dist

# CSP 的 sha256 必须跟内联脚本同步；不同步会让主题首帧脚本被浏览器拦截。
node "$ROOT/deploy/sync-csp-hash.mjs"

# 预压缩：.br(等级 11) + .gz(等级 9)。必须在 HTML 定稿之后、reload 之前，
# 否则 nginx 可能先看到没有 .br 的 index.html（open_file_cache 会握旧句柄）。
node "$ROOT/deploy/precompress.mjs" dist

# 🔴 构建完必须让 nginx 重新读一遍文件(2026-10-16 线上事故):
#   sites-available 里开了 `open_file_cache`(省 stat 系统调用),而 Vite 构建是**换新 inode**写文件 ——
#   nginx 的 worker 还握着**上一个构建**的 index.html 句柄,于是它继续把旧 index.html 发给浏览器,
#   里面引用的 chunk 哈希在新构建里已经不存在 ⇒ 懒加载路由全部 404 ⇒ **整站进错误边界**
#   (实测:重建后 index.html 引用 index-DAgU214f.js,nginx 却还在发 index-Cc9l6h16.js,那个文件 404)。
#   reload 会换一批 worker(各自全新的 open_file_cache),零停机。
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then
  sudo -n nginx -t >/dev/null 2>&1 && sudo -n systemctl reload nginx && echo "[build] nginx 已 reload(拿掉 open_file_cache 里的旧 index.html)"
else
  echo "[build] 跳过 nginx reload(本机开发环境或非 systemd;部署机请手动 systemctl reload nginx)"
fi

echo "[build] 构建完成,.br=$(find dist -name '*.br' | wc -l) 个,.gz=$(find dist -name '*.gz' | wc -l) 个,dist 大小:$(du -sh dist | cut -f1)"
