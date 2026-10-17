# 本文件是 首尔 /tmp/sg-tunnel.sh 的**快照**（2026-10-16 入库）。主机地址已用 ${SEOUL_HOST}/${SHANGHAI_HOST}/${SG_RELAY_HOST} 占位。
# 改完请同步回服务器（见 deploy/relay/README.md 的「同步纪律」）。

#!/usr/bin/env bash
# 新加坡 SOCKS 出口隧道管理(仅用于评估:让首尔机器经新加坡访问境内数据源)
# 只绑 127.0.0.1:1081,不对外暴露;start|stop|status
set -u
PORT=1081
KEY=/home/ubuntu/.ssh/sg-tunnel.pem
SG=root@${SG_RELAY_HOST}
PIDFILE=/tmp/sg-socks-tunnel.pid

alive() {
  [ -f "$PIDFILE" ] || return 1
  pid=$(cat "$PIDFILE" 2>/dev/null)
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

case "${1:-status}" in
  start)
    if alive; then echo "already running pid=$(cat $PIDFILE)"; exit 0; fi
    nohup ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
      -o ServerAliveCountMax=3 -o StrictHostKeyChecking=accept-new \
      -i "$KEY" -N -D 127.0.0.1:$PORT "$SG" >/tmp/sg-tunnel.log 2>&1 &
    echo $! > "$PIDFILE"
    sleep 3
    if alive && ss -tln | grep -q "127.0.0.1:$PORT"; then
      echo "started pid=$(cat $PIDFILE) port=$PORT"
    else
      echo "FAILED to start; log:"; cat /tmp/sg-tunnel.log; exit 1
    fi
    ;;
  stop)
    if alive; then kill "$(cat $PIDFILE)" && echo "stopped pid=$(cat $PIDFILE)"; rm -f "$PIDFILE"; else echo "not running"; fi
    ;;
  status)
    if alive; then echo "running pid=$(cat $PIDFILE)"; ss -tln | grep "127.0.0.1:$PORT"; else echo "not running"; fi
    ;;
  *) echo "usage: $0 start|stop|status"; exit 2 ;;
esac
