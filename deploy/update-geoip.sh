#!/usr/bin/env bash
# 下载 / 更新访客 IP 归属地库（DB-IP Lite City + ASN，MMDB）。
#
# 为什么用 DB-IP Lite：
#   - 免费、每月更新、MMDB 格式（maxmind 读取器直接可用）、支持 IPv4/IPv6；
#   - 数据留在本机，不把访客 IP 发给在线 API；
#   - 许可为 CC BY 4.0，页面展示结果时必须保留 https://db-ip.com 链接（见 Admin.tsx 页脚）。
#
# 用法：
#   bash deploy/update-geoip.sh                 # 当前月，失败自动回退上个月
#   bash deploy/update-geoip.sh 2026-10         # 指定月份
#   VRA_DATA_ROOT=/tmp/geo-test bash deploy/update-geoip.sh 2026-10
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_ROOT="${VRA_DATA_ROOT:-$ROOT/.local}"
DEST="$DATA_ROOT/geo"
MONTH="${1:-$(date +%Y-%m)}"

if ! [[ "$MONTH" =~ ^[0-9]{4}-[0-9]{2}$ ]]; then
  echo "月份要写成 YYYY-MM，收到：$MONTH" >&2
  exit 2
fi

mkdir -p "$DEST"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/vra-geoip.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

download() {
  local url="$1" out="$2"
  curl -fsSL --retry 2 --retry-delay 2 --max-time 300 -o "$out" "$url"
}

fetch_pair() {
  local month="$1"
  local city="https://download.db-ip.com/free/dbip-city-lite-${month}.mmdb.gz"
  local asn="https://download.db-ip.com/free/dbip-asn-lite-${month}.mmdb.gz"
  echo "[geoip] 尝试 $month"
  download "$city" "$tmp/city.mmdb.gz"
  download "$asn" "$tmp/asn.mmdb.gz"
  gzip -t "$tmp/city.mmdb.gz"
  gzip -t "$tmp/asn.mmdb.gz"
  gunzip -c "$tmp/city.mmdb.gz" > "$tmp/dbip-city-lite.mmdb"
  gunzip -c "$tmp/asn.mmdb.gz" > "$tmp/dbip-asn-lite.mmdb"
  local city_size asn_size
  city_size=$(stat -c %s "$tmp/dbip-city-lite.mmdb" 2>/dev/null || stat -f %z "$tmp/dbip-city-lite.mmdb")
  asn_size=$(stat -c %s "$tmp/dbip-asn-lite.mmdb" 2>/dev/null || stat -f %z "$tmp/dbip-asn-lite.mmdb")
  # 防止半截下载 / 错误页被当成数据库：正常 City > 20MB，ASN > 1MB。
  if [ "$city_size" -lt 20000000 ] || [ "$asn_size" -lt 1000000 ]; then
    echo "[geoip] 文件大小异常：city=$city_size asn=$asn_size" >&2
    return 1
  fi
}

if ! fetch_pair "$MONTH"; then
  prev="$(date -d "$MONTH-01 -1 month" +%Y-%m 2>/dev/null || date -j -v-1m -f %Y-%m-%d "$MONTH-01" +%Y-%m 2>/dev/null || true)"
  if [ -z "$prev" ] || [ "$prev" = "$MONTH" ]; then
    echo "[geoip] 当前月份下载失败，且无法推算上个月" >&2
    exit 1
  fi
  echo "[geoip] $MONTH 不可用，回退 $prev" >&2
  fetch_pair "$prev"
  MONTH="$prev"
fi

# 原子替换：保留上一版，读取器 watchForUpdates 会在文件换 inode 后重载。
for name in dbip-city-lite.mmdb dbip-asn-lite.mmdb; do
  if [ -f "$DEST/$name" ]; then cp -a "$DEST/$name" "$DEST/$name.prev"; fi
  mv "$tmp/$name" "$DEST/$name"
  chmod 644 "$DEST/$name"
done

echo "[geoip] 已更新到 $DEST（$MONTH）"
ls -lh "$DEST"/dbip-*.mmdb
echo "[geoip] 数据来源：DB-IP Lite，CC BY 4.0（页面需保留 https://db-ip.com 链接）"
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet vibe-research-api 2>/dev/null; then
  echo "[geoip] API 正在运行：读取器 watchForUpdates 会自动重载；若页面仍显示旧库，重启 vibe-research-api。"
fi
