# 本文件是 交接包归档 relay_verify.sh（原用法：在首尔执行；服务器上无现役副本）的**快照**（2026-10-16 入库）。主机地址已用 ${SEOUL_HOST}/${SHANGHAI_HOST}/${SG_RELAY_HOST} 占位。
# 改完请同步回服务器（见 deploy/relay/README.md 的「同步纪律」）。

#!/usr/bin/env bash
# 中继取数批量验证:经 首尔:8766(→新加坡→上海) 调用上海取数服务,逐个跑缺口端点。
# 用法: bash relay_verify.sh            (在首尔执行)
set -u
BASE=http://127.0.0.1:8766
TOKEN=$(timeout 15 ssh -o BatchMode=yes shanghai-via-sg cat /opt/vibe-research/.local/fetch_service.token 2>/dev/null)
[ -n "$TOKEN" ] || { echo "取不到 token"; exit 1; }
OUT=/tmp/relay-verify
mkdir -p "$OUT"

fetch_one() {
  local ep="$1"; shift
  local body="$1"; shift || true
  local t0 t1
  t0=$(date +%s)
  curl -s --max-time 120 -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "$body" "$BASE/fetch" -o "$OUT/$ep.json"
  t1=$(date +%s)
  /opt/vibe-research/.venv/bin/python - "$OUT/$ep.json" "$ep" "$((t1 - t0))" <<'PYEOF'
import json
import sys

path, ep, secs = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    with open(path, encoding="utf-8") as fh:
        d = json.load(fh)
except Exception as exc:  # noqa: BLE001
    print("%-22s PARSE_FAIL %s %s" % (ep, secs, exc))
    sys.exit(0)
if not d.get("ok"):
    print("%-22s RELAY_ERR  %ss  %s" % (ep, secs, str(d.get("error"))[:60]))
    sys.exit(0)
e = d.get("envelope") or {}
errs = (e.get("extra") or {}).get("errors")
line = "%-22s %-8s %-20s ev=%-4d %ss" % (ep, e.get("status"), e.get("primary_source"), len(e.get("evidence") or []), secs)
print(line)
if errs and e.get("status") != "ok":
    print("      errors: %s" % json.dumps(errs, ensure_ascii=False)[:180])
PYEOF
}

fetch_one em_zb_pool        '{"script":"em_zb_pool","args":{"date":"20261014"},"timeout_sec":90}'
fetch_one em_zt_pool        '{"script":"em_zt_pool","args":{"date":"20261014"},"timeout_sec":90}'
fetch_one em_dt_pool        '{"script":"em_dt_pool","args":{"date":"20261014"},"timeout_sec":90}'
fetch_one em_yzt_pool       '{"script":"em_yzt_pool","args":{"date":"20261014"},"timeout_sec":90}'
fetch_one em_fund_flow_120d '{"script":"em_fund_flow_120d","symbol":"600519","timeout_sec":90}'
fetch_one em_fund_flow_minute '{"script":"em_fund_flow_minute","symbol":"600519","timeout_sec":60}'
fetch_one em_hot_concept    '{"script":"em_hot_concept","symbol":"600519","timeout_sec":60}'
fetch_one cninfo_announcements '{"script":"cninfo_announcements","symbol":"600519","timeout_sec":60}'
fetch_one em_top10_holders  '{"script":"em_top10_holders","symbol":"600519","timeout_sec":60}'
fetch_one em_dragon_tiger_history '{"script":"em_dragon_tiger_history","symbol":"600519","timeout_sec":60}'
fetch_one st_stock_list     '{"script":"st_stock_list","timeout_sec":90}'
fetch_one sse_e_interaction '{"script":"sse_e_interaction","symbol":"600519","timeout_sec":60}'
echo "done; artifacts in $OUT"
