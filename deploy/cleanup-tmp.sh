#!/usr/bin/env bash
# 清理测试 / 探针留在 /tmp 的临时目录(2026-10-16 事故:1.9G 的 tmpfs 被历次测试塞到 82%,
# 编排器测试写临时文件报 errno -122(EDQUOT),成片"假红"甚至整轮中断 —— 排查时一度误读成代码问题)。
#
# 只删**白名单前缀**下、超过 N 分钟没动过的条目,不碰脚本 / 服务文件 / systemd 私有目录。
#
# 用法:
#   sudo bash deploy/cleanup-tmp.sh              # 清 30 分钟前的(默认)
#   sudo bash deploy/cleanup-tmp.sh 10           # 清 10 分钟前的
#   sudo bash deploy/cleanup-tmp.sh --dry-run    # 只看会删什么
set -euo pipefail

MIN=30
DRY=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    ''|*[!0-9]*) ;;
    *) MIN="$a" ;;
  esac
done

PATTERNS=(-name 'vra-*' -o -name 'node-coverage-*' -o -name 'node-compile-cache' -o -name 'rss-*' -o -name 'sig3_*')

if [ "$DRY" = "1" ]; then
  echo "== 将删除的条目(> $MIN 分钟,前 40 条)=="
  find /tmp -maxdepth 1 \( "${PATTERNS[@]}" \) -mmin "+$MIN" -print 2>/dev/null | head -40
  echo "合计: $(find /tmp -maxdepth 1 \( "${PATTERNS[@]}" \) -mmin "+$MIN" -print 2>/dev/null | wc -l) 条"
else
  find /tmp -maxdepth 1 \( "${PATTERNS[@]}" \) -mmin "+$MIN" -exec rm -rf {} + 2>/dev/null || true
  echo "已清理 /tmp 下 > $MIN 分钟的测试临时条目;当前 /tmp 用量:"
  df -h /tmp | tail -1
fi
