# 本文件是 交接包归档 relay-install.sh（原用法：scp 到上海 /tmp 后 bash 执行；服务器上无现役副本）的**快照**（2026-10-16 入库）。主机地址已用 ${SEOUL_HOST}/${SHANGHAI_HOST}/${SG_RELAY_HOST} 占位。
# 改完请同步回服务器（见 deploy/relay/README.md 的「同步纪律」）。

#!/usr/bin/env bash
# 上海 relay 组件安装/更新:从归档解包安装 fetch 服务。
# 用法(本地): tar czf /tmp/relay-bundle.tgz -C <dir> fetch_service.py vra-fetch-service.service
#            scp relay-bundle.tgz sh:/tmp/ && ssh sh 'bash /tmp/relay-install.sh install'
# 服务器上: bash relay-install.sh install|status
set -u

DEST=/opt/vibe-research/deploy/relay
BUNDLE=/tmp/relay-bundle.tgz
UNIT=/etc/systemd/system/vra-fetch-service.service
WORK=/tmp/relay-unpack

case "${1:-install}" in
  install)
    [ -f "$BUNDLE" ] || { echo "缺少 $BUNDLE"; exit 1; }
    rm -rf "$WORK" && mkdir -p "$WORK"
    tar xzf "$BUNDLE" -C "$WORK"
    SVC=$(find "$WORK" -maxdepth 1 -name "fetch_[s]ervice.py" | head -1)
    UNITTMP=$(find "$WORK" -maxdepth 1 -name "vra-fetch-[s]ervice.service" | head -1)
    [ -n "$SVC" ] && [ -n "$UNITTMP" ] || { echo "归档里缺文件"; ls "$WORK"; exit 1; }
    sudo -n mkdir -p "$DEST"
    sudo -n install -m 755 -o ubuntu -g ubuntu "$SVC" "$DEST/fetch_service.py"
    sudo -n install -m 644 "$UNITTMP" "$UNIT"
    sudo -n systemctl daemon-reload
    sudo -n systemctl enable --now vra-fetch-service >/dev/null 2>&1
    sudo -n systemctl restart vra-fetch-service
    sleep 2
    echo "installed; active=$(systemctl is-active vra-fetch-service)"
    ;;
  status)
    systemctl is-active vra-fetch-service
    sudo -n journalctl -u vra-fetch-service -n 5 --no-pager -o cat
    ;;
  *) echo "usage: $0 install|status"; exit 2 ;;
esac
