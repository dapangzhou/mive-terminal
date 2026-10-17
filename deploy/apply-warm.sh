#!/usr/bin/env bash
# 打开**后台预取(保热)**:把 `VRA_WARM=<秒>` 写进 /etc/vibe-research.env,重启 API,并实测。
#
# 它解决什么:页面的取数是"先给存档、后台再刷"(desktop 的 useArchiveThenRefresh),
#   但存档要**先在**,而且越新越好 —— 否则每位访问者都要自己等一轮真取数
#   (资讯雷达 12 个赛道各抓一轮公开源 20-40 秒;复盘页十几个块冷路径几十秒)。
#   预取只保热"页面真的读过的"快照(读什么热什么,不声明端点清单),按端点时效 ×0.8 刷新
#   (45 秒 - 30 分钟),没人读满 72 小时就自动停 —— 见 orchestrator/src/warm.ts。
#
# 为什么默认不在代码里开:预取是**公开部署**的运维能力。桌面 / 本机用户不该被后台偷偷持续取数,
#   要开就显式设这个环境变量(不设 = 关;0 = 关)。
#
# 用法(在服务器上,root):
#   sudo bash deploy/apply-warm.sh                 # 写环境变量 + 重启 + 校验(默认 600 秒)
#   sudo bash deploy/apply-warm.sh 300             # 换个基准节奏(秒;只影响"端点没声明时效上限"的那些,
#                                                  #   有上限的端点一律按 0.8×上限,与这个值无关)
#   sudo bash deploy/apply-warm.sh 0 --verify-only # 只看现状,不动文件
#   sudo bash deploy/apply-warm.sh --seed          # 额外:按页面读一遍(把存档先填上,不必等第一位访问者)
set -euo pipefail

ENVF="${VRA_ENV_FILE:-/etc/vibe-research.env}"
REPO="${VRA_REPO:-/opt/vibe-research}"
API="${VRA_API:-http://127.0.0.1:8765}"

WARM_SEC=""
VERIFY_ONLY=0
SEED=0
for arg in "$@"; do
  case "$arg" in
    --verify-only) VERIFY_ONLY=1 ;;
    --seed) SEED=1 ;;
    ''|*[!0-9]*) echo "未知参数:$arg(可用:秒数 / --verify-only / --seed)" >&2; exit 2 ;;
    *) WARM_SEC="$arg" ;;
  esac
done

fail() { echo "❌ $1" >&2; exit 1; }
command -v jq >/dev/null 2>&1 || fail "需要 jq 来解析 JSON"

if [ "$VERIFY_ONLY" = 0 ]; then
  [ "$(id -u)" -eq 0 ] || fail "请用 sudo 运行(要写 /etc 并重启服务)"
  [ -f "$ENVF" ] || fail "找不到环境文件 $ENVF"
  WARM_SEC="${WARM_SEC:-600}"
  if [ "$WARM_SEC" != "0" ] && { [ "$WARM_SEC" -lt 30 ] || [ "$WARM_SEC" -gt 86400 ]; }; then
    fail "基准节奏 $WARM_SEC 秒不在合理范围(30-86400;0 = 关)"
  fi
  # 幂等写入(与 apply-sec-contact.sh / apply-iwencai-key.sh 同一套口径):删旧键 → 追加 → 原子替换
  BAK="$ENVF.bak.$(date +%Y%m%d-%H%M%S)-$$"
  cp -a "$ENVF" "$BAK"
  umask 077
  grep -v '^[[:space:]]*VRA_WARM=' "$ENVF" > "$ENVF.tmp"
  printf 'VRA_WARM=%s\n' "$WARM_SEC" >> "$ENVF.tmp"
  chown --reference="$ENVF" "$ENVF.tmp"
  chmod 600 "$ENVF.tmp"
  mv "$ENVF.tmp" "$ENVF"
  if [ "$WARM_SEC" = "0" ]; then
    echo "已关掉预取(VRA_WARM=0 写入 $ENVF;旧文件备份在 $BAK)"
  else
    echo "已启用预取(VRA_WARM=$WARM_SEC 写入 $ENVF;旧文件备份在 $BAK)"
  fi
  # systemd 只在进程启动时读 EnvironmentFile
  systemctl restart vibe-research-api
  for _ in $(seq 1 15); do systemctl is-active --quiet vibe-research-api && break; sleep 1; done
  systemctl is-active --quiet vibe-research-api || fail "API 没起来,看 journalctl -u vibe-research-api -n 80"
  echo "vibe-research-api 已重启并处于 active"
fi

TOKEN_FILE="$REPO/.local/api.token"
[ -r "$TOKEN_FILE" ] || fail "读不到 $TOKEN_FILE"
TOKEN="$(cat "$TOKEN_FILE")"
call() { curl -s -X POST "$API$1" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "$2"; }

echo
echo "=== 预取状态(GET /warm)==="
WARM_JSON="$(curl -s "$API/warm" -H "Authorization: Bearer $TOKEN")"
echo "$WARM_JSON" | jq -c '{enabled, reason, base_sec, idle_sec, "热条目数": (.entries | length)}'
ENABLED="$(echo "$WARM_JSON" | jq -r '.enabled')"

if [ "$SEED" = 1 ]; then
  echo
  echo "=== 按页面读一遍(把存档先填上;等于第一位访问者的那几次读)==="
  for p in today review sectors signals radar; do
    n="$(call "/page/$p" '{}' | jq -r '(.blocks // []) | length' 2>/dev/null || echo 0)"
    echo "  /page/$p → $n 个块"
  done
  # 资讯雷达:行业清单由取数层随信封下发(不写死一份),每个行业读一次(与前端同参数)
  IND="$(call /fetch '{"endpoint":"rss_news","args":{"industry":"ai","per_source":6}}' | jq -r '(.envelope.extra.industries // [])[].key' 2>/dev/null || true)"
  i=0
  for k in $IND; do
    call /fetch "{\"endpoint\":\"rss_news\",\"args\":{\"industry\":\"$k\",\"per_source\":6}}" >/dev/null || true
    i=$((i + 1))
  done
  [ "$i" -gt 0 ] && echo "  rss_news × $i 个赛道(与前端 radarOf 同参数)"
  echo "  注:这次读的是**存档优先**的那一类读法,取数结果同时成为热条目 → 之后由预取保鲜"
fi

echo
echo "=== 实测:存档读(archive=true)现在读得到吗 ==="
PROBE="$(call /fetch '{"endpoint":"rss_news","args":{"industry":"ai","per_source":6},"archive":true}')"
echo "$PROBE" | jq -c '{cached, fetched_at, "证据条数": ((.envelope.evidence // []) | length)}' 2>/dev/null \
  || echo "$PROBE" | head -c 300

echo
echo "=== 热条目(重启后从零开始:有人读过页面才会有)==="
curl -s "$API/warm" -H "Authorization: Bearer $TOKEN" | jq -r '.entries[]? | "  \(.endpoint) 间隔 \(.interval_sec)s 已刷 \(.warmed) 次 失败 \(.failed) 次\(if .last_error then " 最后错误: \(.last_error)" else "" end)"' | head -20
curl -s "$API/warm" -H "Authorization: Bearer $TOKEN" | jq -r '"  共 \(.entries | length) 条(表里不带主体/参数:那是访问者的关注列表)"'

echo
if [ "$ENABLED" = "true" ]; then
  cat <<EOF
✅ 预取在跑。接下来的行为(排障时按这三条对):
  - 预取只碰**被读过**的快照;没人读满 72 小时的条目自动退出(不再打上游)。
  - 刷新节奏 = 端点时效 ×0.8(45 秒 - 1800 秒);节奏内已经更新过(访问者刚刷过)就不重复取。
  - 失败会照实记(条目上的"失败次数 / 最后错误")并在 journalctl 里留一行 [warm]。
看日志:journalctl -u vibe-research-api -n 80 | grep '\[warm\]'
EOF
else
  echo "⚠️ 预取没启用(enabled=false)。要开:sudo bash deploy/apply-warm.sh 600"
  [ "$VERIFY_ONLY" = 1 ] && exit 0
fi
