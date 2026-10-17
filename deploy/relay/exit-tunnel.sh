# 本文件是 交接包归档 exit-tunnel.sh（原用法：在首尔执行；服务器上无现役副本）的**快照**（2026-10-16 入库）。主机地址已用 ${SEOUL_HOST}/${SHANGHAI_HOST}/${SG_RELAY_HOST} 占位。
# 改完请同步回服务器（见 deploy/relay/README.md 的「同步纪律」）。

#!/usr/bin/env bash
# 出口隧道管理(首尔 → 指定出口机),用于数据源可达性实测。
# 用法: bash exit-tunnel.sh start|stop|status <sg|sh>
# 只绑 127.0.0.1,不对外暴露。
set -u

CASE="${1:-status}"
WHICH="${2:-sg}"

case "$WHICH" in
  sg)
    PORT=1081
    KEY=/home/ubuntu/.ssh/sg-tunnel.pem
    TARGET=root@${SG_RELAY_HOST}
    LABEL="新加坡"
    ;;
  sh)
    PORT=1082
    KEY=/home/ubuntu/.ssh/sh-tunnel.pem
    TARGET=ubuntu@${SHANGHAI_HOST}
    LABEL="上海"
    ;;
  *)
    echo "usage: $0 start|stop|status <sg|sh>"; exit 2
    ;;
esac

PIDFILE="/tmp/exit-tunnel-$WHICH.pid"
LOG="/tmp/exit-tunnel-$WHICH.log"

alive() {
  [ -f "$PIDFILE" ] || return 1
  pid=$(cat "$PIDFILE" 2>/dev/null)
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

case "$CASE" in
  start)
    if alive; then echo "$LABEL 隧道已在运行 pid=$(cat $PIDFILE)"; exit 0; fi
    nohup ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
      -o ServerAliveCountMax=3 -o StrictHostKeyChecking=accept-new \
      -i "$KEY" -N -D 127.0.0.1:$PORT "$TARGET" >"$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    sleep 3
    if alive && ss -tln | grep -q "127.0.0.1:$PORT"; then
      echo "$LABEL 隧道启动 pid=$(cat $PIDFILE) port=$PORT"
      echo -n "出口 IP: "; curl -s --max-time 15 --socks5-hostname 127.0.0.1:$PORT https://ipinfo.io/ip; echo
    else
      echo "启动失败; 日志:"; cat "$LOG"; exit 1
    fi
    ;;
  stop)
    if alive; then kill "$(cat $PIDFILE)" && echo "$LABEL 隧道已停 pid=$(cat $PIDFILE)"; rm -f "$PIDFILE"; else echo "未运行"; fi
    ;;
  status)
    if alive; then echo "$LABEL 运行中 pid=$(cat $PIDFILE)"; ss -tln | grep "127.0.0.1:$PORT"; else echo "未运行"; fi
    ;;
  *) echo "usage: $0 start|stop|status <sg|sh>"; exit 2 ;;
esac
