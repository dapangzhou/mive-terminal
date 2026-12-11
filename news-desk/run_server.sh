#!/bin/bash
# 全球新闻 · 服务器自动跑批（08:00 / 22:00，Asia/Shanghai）
# 采集 → 服务器 AI 写稿与标注 → 校验渲染 → 本机发布到 mive.top/global-news
set -euo pipefail

cd /opt/vibe-research/news-desk
mkdir -p logs
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8
export NEWS_DEPLOY_LOCAL=1

H=$(date +%H)
if [ "$H" -ge 15 ]; then ED=evening; else ED=morning; fi

echo "=== $(date '+%F %T %Z') start edition=$ED ==="
python3 scripts/pipeline.py prepare --hours 12
python3 scripts/auto_edit.py --edition "$ED"
python3 scripts/pipeline.py finish --edition "$ED"
echo "=== $(date '+%F %T %Z') done edition=$ED ==="
