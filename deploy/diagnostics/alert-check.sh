#!/usr/bin/env bash
# Vibe-Research 最小告警巡检(2026-10-17)。
#
# 只做**只读**检查,不修任何东西(修复由 systemd 的 Restart=always 与人工负责):
#   ① API /health;② 中继链路 /health(隧道-SG-上海整链);③ 隧道/UI/清理定时器单元状态;
#   ④ 最近一小时网关 5xx 与慢页([page] 日志);⑤ 磁盘占用。
# 有告警时退出码 1(systemd 把这次运行标成 failed,journal 一眼能看到);
# 配了 VRA_ALERT_WEBHOOK_URL 就推一条(默认 JSON {"text":...};VRA_ALERT_WEBHOOK_FORMAT=feishu 时用飞书 schema)。
#
# 阈值(刻意保守,避免为部署重启窗口的零星 502 叫醒人):
#   - 最近一小时 5xx ≥ 10 条 → 告警;
#   - 最近一小时慢页 ≥ 5 条 → 告警(每条都是整屏 ≥10 秒);
#   - 根分区使用率 ≥ 85% → 告警。
# 日志:`.local/logs/alert-<北京日>.log`(每 15 分钟一行,告警行以 ALARM 开头)。
set -uo pipefail
cd /opt/vibe-research 2>/dev/null || true

API="${VRA_ALERT_API:-http://127.0.0.1:8765/health}"
RELAY="${VRA_ALERT_RELAY:-http://127.0.0.1:8766/health}"
API_TOKEN_FILE="${VRA_ALERT_API_TOKEN_FILE:-.local/api.token}"
TOKEN_FILE="${VRA_ALERT_TOKEN_FILE:-.local/fetch_service.token}"
LOG_DIR="${VRA_ALERT_LOG_DIR:-.local/logs}"
LOG="$LOG_DIR/alert-$(TZ=Asia/Shanghai date +%F).log"
FIVEXX_MAX=10
SLOW_MAX=5
DISK_MAX=85

ALARMS=()
PARTS=()
alarm() { ALARMS+=("$1"); PARTS+=("ALARM:$1"); }
ok()    { PARTS+=("$1"); }

mkdir -p "$LOG_DIR" 2>/dev/null || true

# ① API(本机直连也要 Bearer —— 公网 /api/health 是页面进程注入 token 的;这里读同一枚)
if [ -r "$API_TOKEN_FILE" ]; then
  api=$(curl -sf -m 6 -H "Authorization: Bearer $(cat "$API_TOKEN_FILE")" "$API" 2>/dev/null || true)
  if printf '%s' "$api" | grep -q '"ok":true'; then ok "api=ok"; else alarm "API /health 不可用"; fi
else
  alarm "API token 文件缺失: $API_TOKEN_FILE"
fi

# ② 中继整链(首尔 8766 → 新加坡 → 上海取数服务)
if [ -r "$TOKEN_FILE" ]; then
  relay=$(curl -sf -m 8 -H "Authorization: Bearer $(cat "$TOKEN_FILE")" "$RELAY" 2>/dev/null || true)
  # 中继是 Python json.dumps 默认格式:"ok": true(冒号后有空格)
  if printf '%s' "$relay" | grep -Eq '"ok": ?true'; then
    n=$(printf '%s' "$relay" | sed -n 's/.*"endpoints": *\([0-9]*\).*/\1/p')
    ok "relay=ok(端点数 ${n:-?})"
  else
    alarm "中继 /health 不可用(隧道链路断?)"
  fi
else
  alarm "中继 token 文件缺失: $TOKEN_FILE"
fi

# ③ 单元状态
for u in vibe-research-api vibe-research-ui vra-data-tunnel vra-egress-tunnel; do
  st=$(systemctl is-active "$u" 2>/dev/null || true)
  if [ "$st" = active ]; then ok "$u=active"; else alarm "$u 不是 active(当前:${st:-unknown})"; fi
done
if [ "$(systemctl is-active vra-cleanup.timer 2>/dev/null || true)" != active ]; then
  alarm "vra-cleanup.timer 不是 active"
fi
if [ "$(systemctl is-failed vra-cleanup.service 2>/dev/null || true)" = failed ]; then
  alarm "vra-cleanup.service 上次运行失败"
fi

# ④ 最近一小时:网关 5xx 与慢页(nginx 的 $time_local 是服务器本地时间,用同一格式切当前小时)
hour=$(date +%d/%b/%Y:%H)
fivexx=$(grep -F "[$hour:" /var/log/nginx/access.log 2>/dev/null | grep -cE '" 5[0-9]{2} ' || true)
fivexx=${fivexx:-0}
if [ "$fivexx" -ge "$FIVEXX_MAX" ]; then alarm "最近一小时 5xx=${fivexx}(阈值 ${FIVEXX_MAX})"; else ok "5xx=${fivexx}"; fi
slow=$(journalctl -u vibe-research-api --since "1 hour ago" --no-pager 2>/dev/null | grep -c '\[page\]' || true)
slow=${slow:-0}
if [ "$slow" -ge "$SLOW_MAX" ]; then alarm "最近一小时慢页=${slow}(阈值 ${SLOW_MAX})"; else ok "slow=${slow}"; fi

# ⑤ 磁盘
disk=$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')
disk=${disk:-0}
if [ "$disk" -ge "$DISK_MAX" ]; then alarm "根分区使用率 ${disk}%(阈值 ${DISK_MAX}%)"; else ok "disk=${disk}%"; fi

stamp=$(TZ=Asia/Shanghai date '+%Y-%m-%dT%H:%M:%S%:z')
line="$stamp ${PARTS[*]}"
printf '%s\n' "$line" >> "$LOG"
if [ "${#ALARMS[@]}" -gt 0 ]; then
  # 告警摘要单独写一行,便于 grep ALARM;同时推 webhook(如果配了)
  msg="[Vibe-Research] $(IFS=';'; echo "${ALARMS[*]}") | $line"
  printf '%s\n' "$msg" >> "$LOG"
  if [ -n "${VRA_ALERT_WEBHOOK_URL:-}" ]; then
    if [ "${VRA_ALERT_WEBHOOK_FORMAT:-}" = feishu ]; then
      body=$(printf '{"msg_type":"text","content":{"text":"%s"}}' "$(printf '%s' "$msg" | sed 's/\\/\\\\/g; s/"/\\"/g')")
    else
      body=$(printf '{"text":"%s"}' "$(printf '%s' "$msg" | sed 's/\\/\\\\/g; s/"/\\"/g')")
    fi
    curl -sf -m 8 -X POST -H 'Content-Type: application/json' -d "$body" "$VRA_ALERT_WEBHOOK_URL" >/dev/null 2>&1 \
      || printf '%s webhook POST 失败\n' "$stamp" >> "$LOG"
  fi
  exit 1
fi
exit 0
