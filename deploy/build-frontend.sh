#!/usr/bin/env bash
# 构建前端并预压缩静态资源(gzip -9)。
# nginx 的 gzip_static on 会直接发 .gz 文件:字节最少、且不占用服务器压缩 CPU(2 核机器上很关键)。
# 改完代码后用这个脚本重建:deploy/build-frontend.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/usr/local/bin:$PATH"
cd "$ROOT/desktop"
npm run build
find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' \) -exec gzip -9 -k -f {} \;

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

echo "[build] 构建完成,预压缩文件数:$(find dist -name '*.gz' | wc -l),dist 大小:$(du -sh dist | cut -f1)"
