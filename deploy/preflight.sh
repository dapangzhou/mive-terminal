#!/usr/bin/env bash
# 部署前门禁(2026-10-16):一条命令跑齐「注册表一致性 + 三套测试」,把部署前的检查从"靠自觉"变成"有出口码"。
#
# 为什么要有它:
#   - 2026-10-16 线上出现"注册表缺 7 条"(部署漏同步)与"片段里的旧副本会把修复回滚"(双真相)两类事故;
#   - 部署纪律要求"攒够一批再部署",这批东西必须在部署前一次性验过。
#
# 用法(仓库根或任意位置):
#   bash deploy/preflight.sh            # 全套(数据层 + 编排器 + 前端)
#   bash deploy/preflight.sh --quick    # 只跑 Python(改动只在数据层时)
#
# Python 解释器:$VRA_PYTHON(优先)→ <repo>/.venv/bin/python → python3。
# 服务器上的标准用法:VRA_PYTHON=/opt/vibe-research/.venv/bin/python bash deploy/preflight.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

QUICK=0
[ "${1:-}" = "--quick" ] && QUICK=1

PY="${VRA_PYTHON:-}"
if [ -z "$PY" ]; then
  if [ -x "$ROOT/.venv/bin/python" ]; then PY="$ROOT/.venv/bin/python"; else PY="python3"; fi
fi

hash_of() { if command -v md5sum >/dev/null 2>&1; then md5sum "$1" | cut -d' ' -f1; else md5 -q "$1"; fi; }

echo "== 1/6 注册表片段合并检查(幂等;片段里的旧副本会覆盖注册表 —— 这是双真相的已知坑) =="
"$PY" datasources/merge_entries.py --check

echo "== 2/6 CATALOG 与注册表同步 =="
before="$(hash_of datasources/CATALOG.md)"
"$PY" datasources/gen_catalog.py >/dev/null
after="$(hash_of datasources/CATALOG.md)"
if [ "$before" != "$after" ]; then
  echo "🔴 CATALOG.md 与注册表不同步(已就地重新生成,请把改动一起提交 / 部署)"
  exit 1
fi
echo "CATALOG: 与注册表一致"

echo "== 3/6 Python(数据层 + calc + backtest) =="
(cd .agents/skills/data-access/scripts && VRA_PYTHON="$PY" "$PY" -m pytest tests/ -q)
"$PY" -m pytest calc/tests backtest/tests -q

if [ "$QUICK" = "0" ]; then
  echo "== 4/6 编排器 =="
  (cd orchestrator && VRA_PYTHON="$PY" npm test)
  echo "== 5/6 前端 =="
  (cd desktop && npm test)
else
  echo "== 4/6 编排器(已跳过 --quick) =="
  echo "== 5/6 前端(已跳过 --quick) =="
fi

echo "== 6/6 手册一致性(ATA 100:编号 / 修订记录 / 交叉引用) =="
if [ -f docs/manual/check_manual.py ]; then
  "$PY" docs/manual/check_manual.py
else
  echo "ℹ️ 未找到 docs/manual/check_manual.py(旧检出),跳过"
fi

echo "✅ 门禁通过:可以部署"
