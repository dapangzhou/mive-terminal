# 附录 A 命令速查

> 章号 A ｜ 修订 R2 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## A-10 门禁与检查

```bash
# 本地全量门禁（开发机；VRA_PYTHON 指向数据层 venv）
VRA_PYTHON=/tmp/vr-venv/bin/python bash deploy/preflight.sh

# 服务器全量门禁
ssh ${SEOUL_HOST} 'cd /opt/vibe-research && VRA_PYTHON=/opt/vibe-research/.venv/bin/python bash deploy/preflight.sh'

# 单套测试
(cd .agents/skills/data-access/scripts && python -m pytest tests/ -q)
python -m pytest calc/tests backtest/tests -q
(cd orchestrator && node --test test/)
(cd desktop && npm test)

# 手册一致性（编号 / 有效清单 / 修订记录 / 交叉引用）
python3 docs/manual/check_manual.py

# 注册表 ↔ CATALOG 同步（脚本没有 --check：重生成后由 git 判差异；只读核对同 CI 的 tests/test_catalog_sync.py）
python3 datasources/gen_catalog.py && git diff --exit-code -- datasources/CATALOG.md
```

## A-20 部署与生效

```bash
# 同步（示例：单文件；按改动清单 rsync）
rsync -azR -e "ssh -o ConnectTimeout=15" ./orchestrator/src/service.ts ubuntu@${SEOUL_HOST}:/opt/vibe-research/

# 后端生效（注意 1–3 秒 502 窗口；攒批部署）
ssh ${SEOUL_HOST} 'sudo systemctl restart vibe-research-api'

# 前端构建（构建完自动 nginx -t && reload）
ssh ${SEOUL_HOST} 'cd /opt/vibe-research && bash deploy/build-frontend.sh'

# 中继生效
rsync -azR ./deploy/relay/fetch_service.py sh:/opt/vibe-research/
ssh sh 'sudo systemctl restart vra-fetch-service'

# 单元文件更新后
ssh ${SEOUL_HOST} 'sudo rsync -a /opt/vibe-research/deploy/systemd/<unit> /etc/systemd/system/ && sudo systemctl daemon-reload'
```

## A-30 巡检

```bash
# 产品体检（20 项；--net 会真实访问一个端点）
node orchestrator/src/doctor.ts [--net]

# 数据源全量健康
.venv/bin/python datasources/health.py --timeout 150

# 服务 / 端口 / 加固项
systemctl status vibe-research-api vibe-research-ui vra-cleanup.timer
ss -ltnp | grep -E '8765|8766|8767|5930|1080'
systemctl show vibe-research-api -p KillMode -p User -p NoNewPrivileges

# 慢页插桩（整屏 ≥10 秒才落行）
journalctl -u vibe-research-api --since "1h ago" --no-pager | grep '\[page\]'

# 用量与额度
cat .local/usage/ai-usage-$(TZ=Asia/Shanghai date +%F).log
cat .local/usage/fetch-metered-$(TZ=Asia/Shanghai date +%F).log
```

## A-40 清理（先 --dry-run）

```bash
sudo -u ubuntu .venv/bin/python deploy/cleanup-cache.py \
  --data-root /opt/vibe-research/.local --days 7 [--usage-days 90] --dry-run

sudo -u ubuntu bash deploy/cleanup-tmp.sh --dry-run
sudo systemctl start vra-cleanup          # 立即跑一轮（timer 每日 04:30）
```

## A-50 中继与隧道

```bash
# 健康
curl -s -H "Authorization: Bearer $(sudo cat /opt/vibe-research/.local/fetch_service.token)" \
  http://127.0.0.1:8766/health

# 首尔本地取数隧道 / 新加坡第二跳（2026-10-17 起已 enable + Restart=always；下面仍可手动拉起/重启）
ssh ${SEOUL_HOST} 'sudo systemctl start vra-data-tunnel && ss -ltn | grep 8766'
ssh ${SG_RELAY_HOST} 'sudo systemctl start relay-tunnel && ss -ltn | grep 8766'

# 中继 run 目录现状 / 清理结果（启动日志）
ssh sh 'sudo du -sh /tmp/fetch-service; sudo journalctl -u vra-fetch-service --since "10 min ago" | grep pruned'
```

## A-60 版本与更新

```bash
# 新版提示（无破坏性，不设运维门）
curl -s https://mive.top/api/update
curl -s -X POST https://mive.top/api/update -H 'Content-Type: application/json' -d '{"action":"check"}'

# 标签
git tag --list 'deploy-*' | sort -V | tail
```

## A-90 参考

- 完整流程：08-10；故障矩阵：08-60；部署拓扑：07
