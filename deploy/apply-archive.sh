#!/usr/bin/env bash
# 安装「读存档 + 后台预取」这一批改动并验证:
#   1) desktop/src/verticals/finance/lib/backend.ts 需要 root 覆盖(上一次改动是 root 装的)
#   2) 编排器类型检查 + 三套测试
#   3) 重建前端(dist + gz)
#   4) 重启 API
#
# 🔴 **用 ubuntu 跑,别用 root**(只有装那一个文件要 sudo):
#    整个脚本以 root 跑过一次,`npm run build` 就把 desktop/dist 里的文件改成 root 所有,
#    下次 ubuntu 构建直接 EACCES(2026-10-15 深夜实际踩到,靠 chown -R ubuntu:ubuntu desktop/dist 恢复)。
# 用法(在服务器上):bash deploy/apply-archive.sh   (需要 sudo 免密,仅用于 install)
set -euo pipefail
[ "$(id -u)" -ne 0 ] || { echo "❌ 请用 ubuntu 用户跑(要 root 的只有那一步 install);以 root 跑会把 dist 属主改坏" >&2; exit 1; }
R="${VRA_REPO:-/opt/vibe-research}"
SRC="${VRA_PAYLOAD:-/tmp/backend-merged.txt}"
DEST="$R/desktop/src/verticals/finance/lib/backend.ts"
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"

[ -f "$SRC" ] || { echo "❌ 找不到待装文件 $SRC(先 scp 上去)" >&2; exit 1; }
sudo -n install -m 644 "$SRC" "$DEST"
echo "已安装 backend.ts:"; md5sum "$DEST"
grep -c "archive" "$DEST" | sed 's/^/  archive 出现次数: /'
grep -c "fetchRetryPolicy" "$DEST" | sed 's/^/  fetchRetryPolicy 出现次数: /'

echo
echo "=== 编排器类型检查 ==="
cd "$R/orchestrator" && npm run typecheck 2>&1 | tail -2

echo
echo "=== 前端类型检查 ==="
cd "$R/desktop" && npx tsc --noEmit -p tsconfig.json 2>&1 | tail -3 && echo "  (无输出 = 通过)"

echo
echo "=== 新增/相关测试(编排器) ==="
cd "$R/orchestrator" && VRA_PYTHON="$R/.venv/bin/python" node --test test/warm.test.ts test/archive_read.test.ts test/page_query.test.ts test/snapshot.test.ts 2>&1 | grep -E "^ℹ (tests|pass|fail)"

echo
echo "=== 新增测试(前端) ==="
cd "$R/desktop" && node --test test/archive_read.test.ts test/fetch_retry.test.ts test/page_cache.test.ts 2>&1 | grep -E "^ℹ (tests|pass|fail)"

echo
echo "=== 重建前端 + 预压缩 ==="
cd "$R/desktop" && npm run build 2>&1 | tail -3
cd "$R" && bash deploy/build-frontend.sh 2>&1 | tail -2

echo
echo "=== 重启 API ==="
sudo -n systemctl restart vibe-research-api && sleep 5 && systemctl is-active vibe-research-api
curl -s -m 10 http://127.0.0.1:8765/health -H "Authorization: Bearer $(cat "$R/.local/api.token")" | head -c 120; echo
