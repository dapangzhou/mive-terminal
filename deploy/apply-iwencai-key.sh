#!/usr/bin/env bash
# 激活 2 个问财端点(iwencai_search / iwencai_query):把问财 API Key 写入 /etc/vibe-research.env,
# 重启 API,并实测这两个端点。
#
# Key 从哪来(免费,但只能用你自己的同花顺账号取 —— 问财侧的取 key 接口要登录态,脚本不代登):
#   1. 浏览器打开 https://www.iwencai.com/skillhub
#   2. 注册 / 登录同花顺账号
#   3. 点任意一个技能卡(例如「行情数据」)
#   4. 详情窗口里找「安装方式 → Agent 用户」,复制 IWENCAI_API_KEY= 后面那串(实测形如 sk-xxxxxxxx)
#   一个账号给一把账号级 Key;问财侧按它计额度,所以只写进本机环境文件(600),不进仓库、不进日志。
#
# 为什么写在首尔这台:注册表里这两个端点没有 egress:cn,取数在首尔本机跑
#   (实测首尔 → openapi.iwencai.com 0.8 秒可达,只是缺 Key),不需要境内中继。
#   注:境内取数服务那条链路不传端点 args,而这两个端点都要 --query,所以也不该改路由。
#
# 用法(在服务器上;Key 走 stdin,不进 shell 历史、不出现在 ps 里):
#   sudo bash apply-iwencai-key.sh                          # 交互式粘贴
#   printf '%s\n' 'sk-xxxxxxxx' | sudo bash apply-iwencai-key.sh
# 演练 / 分步(三个开关可单独用,也可 --dry-run 先校验再正式跑):
#   --dry-run      只校验 Key 形态并打码回显,不写文件、不重启
#   --write-only   写入环境文件但不重启(配 VRA_ENV_FILE 可写沙盒文件,用来演练)
#   --verify-only  不动环境文件,只按当前服务状态实测两个端点(事后复核 / 分步排查)
#   --relay        **在上海中继上跑**:0-10-16 起这两个端点标了 egress=cn(首尔 → openapi.iwencai.com
#                  已是 IPv4 黑洞、中继侧可达),Key 要写进中继的 /etc/vibe-relay.env 并重启 vra-fetch-service。
#                  本模式自动切环境文件与服务名,且跳过本机 API 探测(复核要在首尔侧打 API)。
set -euo pipefail

ENVF="${VRA_ENV_FILE:-/etc/vibe-research.env}"
REPO="${VRA_REPO:-/opt/vibe-research}"
API="${VRA_API:-http://127.0.0.1:8765}"
SERVICE="vibe-research-api"
DRY=0
WRITE_ONLY=0
VERIFY_ONLY=0
RELAY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --write-only) WRITE_ONLY=1 ;;
    --verify-only) VERIFY_ONLY=1 ;;
    --relay) RELAY=1 ;;
    *) echo "未知参数:$arg(可用:--dry-run / --write-only / --verify-only / --relay)" >&2; exit 2 ;;
  esac
done
if [ "$RELAY" = 1 ]; then
  ENVF="${VRA_RELAY_ENV_FILE:-/etc/vibe-relay.env}"
  SERVICE="vra-fetch-service"
fi

fail() { echo "❌ $1" >&2; exit 1; }

# ---- 取值(stdin) ----
if [ "$VERIFY_ONLY" = 0 ]; then
  if [ -t 0 ]; then
    printf '请粘贴问财 API Key(形如 sk-xxxxxxxx): ' >&2
    IFS= read -r RAW || RAW=""
  else
    RAW="$(cat)"
  fi
  VALUE="$(printf '%s' "$RAW" | tr -d '[:space:]')"   # Key 是单个词:顺手去掉粘贴带进来的换行 / 制表符
  # 站点上那行是 IWENCAI_API_KEY=sk-xxx(也可能带 export / 引号):整行复制过来时替它剥掉外壳
  VALUE="${VALUE#export}"
  VALUE="${VALUE#IWENCAI_API_KEY=}"
  VALUE="${VALUE#\"}"; VALUE="${VALUE%\"}"
  VALUE="${VALUE#\'}"; VALUE="${VALUE%\'}"
  [ -n "$VALUE" ] || fail "没有输入内容"
  if printf '%s' "$VALUE" | LC_ALL=C grep -q '[^A-Za-z0-9._~+/=@:-]'; then
    fail "Key 里出现了预期外的字符(只许字母数字与 . _ ~ + / = @ : - 这些)。问财 Key 实测形如 sk-xxxxxxxx;若你的 Key 确实带别的字符,先别写环境文件,找维护者确认"
  fi
  [ "${#VALUE}" -ge 8 ] || fail "太短了(至少 8 个字符)"
  [ "${#VALUE}" -le 200 ] || fail "太长了(最多 200 个字符)"
  case "$VALUE" in
    sk-*) ;;
    *) echo "⚠️  这个 Key 不是 sk- 开头 —— 问财的 Key 实测形如 sk-xxxxxxxx,先确认没复制错(复制到别的字段就会是别的东西)。" >&2 ;;
  esac

  # 打码只留头 4 尾 4,中间与总长都不泄露
  MASKED="$(printf '%s' "$VALUE" | awk '{ n = length($0); if (n <= 8) print substr($0,1,2) "••••"; else print substr($0,1,4) "••••" substr($0,n-3) }')"
  echo "Key(打码):$MASKED  →  写入 $ENVF 的 IWENCAI_API_KEY"

  if [ "$DRY" = 1 ]; then
    echo "[dry-run] 校验通过;跳过写入 / 重启 / 实测"
    exit 0
  fi
fi

if [ "$VERIFY_ONLY" = 0 ]; then
  [ "$(id -u)" -eq 0 ] || fail "请用 sudo 运行(要写 /etc 并重启服务)"
  [ -f "$ENVF" ] || fail "找不到环境文件 $ENVF"

  # ---- 幂等写入(与 apply-sec-contact.sh 同一套口径):删旧键 → 追加 → 原子替换;保持属主与 600 ----
  BAK="$ENVF.bak.$(date +%Y%m%d-%H%M%S)-$$"
  cp -a "$ENVF" "$BAK"
  umask 077
  grep -v '^[[:space:]]*IWENCAI_API_KEY=' "$ENVF" > "$ENVF.tmp"
  printf 'IWENCAI_API_KEY="%s"\n' "$VALUE" >> "$ENVF.tmp"
  chown --reference="$ENVF" "$ENVF.tmp"
  chmod 600 "$ENVF.tmp"
  mv "$ENVF.tmp" "$ENVF"
  echo "已写入 $ENVF(旧文件备份在 $BAK)"

  if [ "$WRITE_ONLY" = 1 ]; then
    echo "[write-only] 跳过重启与实测;systemd 下次重启 API 时生效(想先看当前状态可单跑 --verify-only)"
    exit 0
  fi

  # ---- 重启服务:systemd 只在进程启动时读 EnvironmentFile ----
  systemctl restart "$SERVICE"
  for _ in $(seq 1 15); do systemctl is-active --quiet "$SERVICE" && break; sleep 1; done
  systemctl is-active --quiet "$SERVICE" || fail "$SERVICE 没起来,看 journalctl -u $SERVICE -n 80"
  echo "$SERVICE 已重启并处于 active"
  if [ "$RELAY" = 1 ]; then
    cat <<EOF

中继侧已写好。接下来在**首尔**侧复核这两个端点(它们已标 egress=cn,取数在中继执行):
  cd /opt/vibe-research && curl -s -X POST http://127.0.0.1:8765/fetch -H "Authorization: Bearer \$(cat .local/api.token)" \\
    -H 'Content-Type: application/json' -d '{"endpoint":"iwencai_search","args":{"query":"半导体 设备"},"refresh":true}' | jq -c '{status:.envelope.status, n:(.envelope.evidence|length)}'
EOF
    exit 0
  fi
fi

# ---- 实测:走真实服务链路(本机 API → 取数子进程 → 问财),两个端点各打一次 ----
command -v jq >/dev/null 2>&1 || fail "需要 jq 来解析信封"
TOKEN_FILE="$REPO/.local/api.token"
[ -r "$TOKEN_FILE" ] || fail "读不到 $TOKEN_FILE"
TOKEN="$(cat "$TOKEN_FILE")"
PROBE_OUT="$(mktemp)"
PROBE_OK=1

probe() {  # $1=端点  $2=args JSON  $3=人类可读的探针说明
  local ep="$1" args="$2" what="$3" http=000 status="" evidence=0 err="" i
  for i in $(seq 1 15); do
    http="$(curl -s -o "$PROBE_OUT" -w '%{http_code}' -X POST "$API/fetch" \
      -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
      -d "{\"endpoint\":\"$ep\",\"args\":$args,\"refresh\":true}" || true)"
    if [ -n "$http" ] && [ "$http" != "000" ]; then break; fi
    sleep 2
  done
  status="$(jq -r '.envelope.status // empty' "$PROBE_OUT" 2>/dev/null || true)"
  evidence="$(jq -r '(.envelope.evidence // []) | length' "$PROBE_OUT" 2>/dev/null || echo 0)"
  if [ "$status" = "ok" ]; then
    echo "✅ $ep($what)→ ok,$evidence 条证据"
    return 0
  fi
  err="$(jq -r '(.envelope.errors // [])[0].error // .error // ""' "$PROBE_OUT" 2>/dev/null | head -c 300 || true)"
  echo "❌ $ep($what)→ HTTP $http status=${status:-无} $err" >&2
  PROBE_OK=0
  return 1
}

echo
echo "=== 实测(真实链路;refresh=true 绕过缓存)==="
probe iwencai_search '{"query":"半导体 设备"}' 'NL 语义搜索' || true
probe iwencai_query  '{"query":"贵州茅台最新价"}' 'NL 数据查询' || true
echo "信封与 raw 在 $PROBE_OUT"

if [ "$PROBE_OK" = 1 ]; then
  cat <<EOF

下一步(可选):登记这次变更
  - 两个端点的实测证据留档:$PROBE_OUT
  - 全量复核这两个端点:
      cd $REPO && set -a && . $ENVF && set +a && .venv/bin/python datasources/health.py --timeout 150 --workers 2 --only iwencai_search,iwencai_query
EOF
else
  cat >&2 <<EOF

实测没过,先看这三类原因:
  1. Key 本身不对 / 没额度:拿 Key 直接打一次问财接口,看是不是 401 或额度报错:
       curl -s -X POST https://openapi.iwencai.com/v1/query2data -H 'Content-Type: application/json' \\
         -H "Authorization: Bearer <你的 Key>" -d '{"query":"贵州茅台最新价","page":"1","limit":"3"}'
     401 = Key 无效或复制串了;额度类报错 = 账号侧要续
  2. Key 写对了但服务没读到:确认 $ENVF 里 IWENCAI_API_KEY 在、权限 600,且 systemctl show $SERVICE -p EnvironmentFiles 指向它
  3. 超时类失败(ConnectTimeout / 读取超时):$( [ "$RELAY" = 1 ] && echo "中继(上海)到问财域名是稳定的;连不上多是出口链路抖动,稍后重跑 --verify-only" || echo "首尔 → 问财这个域名偶发整体抽风,实测 12 次里 1 次;现在连接超时已压到 6 秒,最坏 ~54 秒返回失败,直接再跑一次 --verify-only 多半就过。连着多次全超时才是网络问题(2026-10-16 起首尔已完全不可达 —— 端点改走中继)" )
回滚环境文件:${BAK:-本次没写文件(--verify-only),无需回滚} → cp -a <备份> $ENVF && systemctl restart $SERVICE
EOF
  exit 1
fi
