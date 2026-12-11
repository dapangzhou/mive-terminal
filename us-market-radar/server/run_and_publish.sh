#!/usr/bin/env bash
# 美股盘面雷达 · 服务器自动跑批
# crontab 每 30 分钟触发一次；脚本自己按美东时间决定要不要真跑，
# 这样夏令时切换不需要改 crontab（北京与美东只差整数小时，分钟对齐）。
#
#   美东 09:00 起跑盘前，盘中每 30 分钟一次，盘后到 20:30；
#   21:00 再补一次收盘收尾快照。
#
# 手动强制跑一次：/opt/vibe-research/us-market-radar/server/run_and_publish.sh --force
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

mkdir -p data reports logs
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

# 取数走本机回环的 vite preview 代理（它注入 Bearer token），
# 不绕公网、不受 /api/ 300r/m 限流影响。
export RADAR_MIVE_BASE="${RADAR_MIVE_BASE:-http://127.0.0.1:5930}"

FORCE=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
  esac
done

# 防止上一轮未结束时叠加执行
exec 9>/tmp/us-market-radar.lock
if ! flock -n 9; then
  echo "[$(date '+%F %T %Z')] another run is active, skip"
  exit 0
fi

LOG="$ROOT/logs/cron.log"

# 日志滚动：必须在 exec 重定向之前做（重定向后再 mv，fd 会跟着改名，
# 之后所有输出都写进 cron.log.1，看着像“日志不再增长”）。
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG")" -gt 2097152 ]; then
  mv -f "$LOG" "$LOG.1"
fi
exec >> "$LOG" 2>&1

# 时段判断放在脚本里：crontab 只有北京时间，夏令时下整体偏一小时，
# 按 America/New_York 判断才不会错。
ET_HM=$(TZ=America/New_York date '+%H:%M')
ET_DOW=$(TZ=America/New_York date '+%u')   # 1=周一 … 7=周日

if [ "$FORCE" -eq 0 ]; then
  if [ "$ET_DOW" -ge 6 ]; then
    exit 0
  fi
  ET_MIN=$(( 10#${ET_HM%%:*} * 60 + 10#${ET_HM##*:} ))
  # 09:00–20:30 之间，或 21:00–21:05 的收盘收尾
  if [ "$ET_MIN" -ge 540 ] && [ "$ET_MIN" -le 1230 ]; then
    :
  elif [ "$ET_MIN" -ge 1260 ] && [ "$ET_MIN" -le 1265 ]; then
    :
  else
    exit 0
  fi
fi

# 开盘首笔防抖：09:30:00 ET 腾讯返回的是开盘参考价，四家指数涨跌幅正好 0.00%，
# 这一版发出去看起来像"页面没更新"。09:30-09:32 触发的这一轮，等到 09:33 再采。
if [ "$FORCE" -eq 0 ] && [ "$ET_MIN" -ge 570 ] && [ "$ET_MIN" -le 572 ]; then
  echo "[$(date '+%F %T %Z')] 开盘首笔（美东 $ET_HM），等 180s 到 09:33 再采"
  sleep 180
fi

echo "=== $(date '+%F %T %Z') start (美东 $ET_HM, force=$FORCE, mive=$RADAR_MIVE_BASE) ==="

RUN_ARGS=(--no-crosscheck)
if [ "$FORCE" -eq 1 ]; then
  RUN_ARGS+=(--force)
fi

# 同花顺只在 macOS 本机可用；服务器上跳过交叉校验，失败重试一次。
python3 scripts/run.py "${RUN_ARGS[@]}"
RC=$?
if [ "$RC" -ne 0 ]; then
  echo "run.py failed rc=$RC, retry once in 60s"
  sleep 60
  python3 scripts/run.py "${RUN_ARGS[@]}"
  RC=$?
fi

if [ "$RC" -ne 0 ]; then
  echo "=== $(date '+%F %T %Z') ABORT rc=$RC（线上保留上一期内容）==="
  exit "$RC"
fi

python3 server/publish.py --prune-days 45 --keep-reports 10

# 源目录清理：publish.py 只管 radar/archive，data/ 与 reports/ 是原始产物，
# 盘中每 30 分钟一轮、每天约 23 期，不清理一年会堆到几万个文件。
# 保留窗口比发布窗口（45 天）宽一点，方便回溯最近的抓取原文。
find data reports -maxdepth 1 -type f -mtime +60 -delete 2>/dev/null

echo "=== $(date '+%F %T %Z') done ==="
