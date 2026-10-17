# 08 运维程序

> 章号 08 ｜ 修订 R3 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 08-10 部署流程（标准步骤）

```bash
# 0) 工作区（本机）
cd Vibe-Research

# 1) 本地全量门禁（必须绿）
VRA_PYTHON=/tmp/vr-venv/bin/python bash deploy/preflight.sh

# 2) 同步改动到首尔（按文件清单 rsync；避免整仓覆盖服务器上的环境差异）
rsync -azR -e "ssh -o ConnectTimeout=15" ./orchestrator/src/... ubuntu@${SEOUL_HOST}:/opt/vibe-research/

# 3) 服务器门禁（必须 EXIT=0）
ssh ${SEOUL_HOST} 'cd /opt/vibe-research && VRA_PYTHON=/opt/vibe-research/.venv/bin/python bash deploy/preflight.sh'

# 4) 按改动类型生效
ssh ${SEOUL_HOST} 'sudo systemctl restart vibe-research-api'          # 后端改动
ssh ${SEOUL_HOST} 'cd /opt/vibe-research && bash deploy/build-frontend.sh'  # 前端改动（构建 + nginx reload）

# 5) 线上复核（健康 + 公开路径 + 关键页面）
curl -s https://mive.top/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://mive.top/daily-review
```

纪律：

- 🔴 **攒批部署**：重启 API 有 1–3 秒 502 窗口；不要在短时间内连续重启。
- 🔴 前端构建后必须 reload nginx（脚本已内置）；否则会发旧 `index.html`（见 12-20）。
- ℹ️ 中继改动：rsync 到上海后 `sudo systemctl restart vra-fetch-service`，并复核 `/health`
  （endpoints 数与预期一致）。

## 08-20 质量门禁（preflight 六步）

`deploy/preflight.sh` 依次执行：

| 步骤 | 内容 | 失败含义 |
|---|---|---|
| 1/6 | 注册表片段合并检查（幂等，`--check` 不写文件） | 片段与注册表双真相 |
| 2/6 | CATALOG 与注册表同步（重生成后比 md5；只读核对 `tests/test_catalog_sync.py` 在 CI 同跑） | CATALOG 与注册表不同步 |
| 3/6 | Python：数据层 pytest（733）+ calc/backtest（894） | 数据/计算回归 |
| 4/6 | 编排器 `node --test`（1322，1318 通过 / 4 skip） | 后端回归 |
| 5/6 | 前端 `npm test`（418） | 前端回归 |
| 6/6 | 手册一致性 `docs/manual/check_manual.py` | 编号/修订记录/引用失配 |

🔴 门禁失败不得用"放宽断言/提高基线"绕过；先判断是实现错还是断言旧（10-20）。

## 08-30 清理与保留期

| 对象 | 策略 | 执行者 |
|---|---|---|
| 取数 raw（`mcp/*/raw`） | > 7 天 **且** 未被 snapshots/runs/reports/chat-web 引用才删 | `deploy/cleanup-cache.py`（每日 04:30） |
| 用量日志（`usage/*.log`） | 保留 90 天；只认 `ai-usage-<日期>.log` / `fetch-metered-<日期>.log` | 同上（`--usage-days`） |
| 中继 run 目录（`/tmp/fetch-service`） | 保留 6 小时（`VRA_FETCH_RUN_KEEP_SEC`，0=关）；启动清一轮 + 每小时节流 | `fetch_service.py` |
| `/tmp` 测试临时目录 | > 30 分钟；白名单前缀 | `deploy/cleanup-tmp.sh` |
| 快照读内存层 / 失败记忆 | 各 512 条上限（进程内） | `snapshot.ts` / `service.ts` |

预演命令：`sudo -u ubuntu .venv/bin/python deploy/cleanup-cache.py --data-root /opt/vibe-research/.local --days 7 --dry-run`
与 `sudo -u ubuntu bash deploy/cleanup-tmp.sh --dry-run`。

ℹ️ 2026-10-17 实测：中继清理一次释放 **1830 个旧 run 目录 / 540MB**（690M→150M）。

## 08-40 巡检与诊断

| 目的 | 命令/位置 |
|---|---|
| 产品体检（20 项检查） | `node orchestrator/src/doctor.ts [--net]`；报告落 `.local/doctor/` |
| 数据源全量健康 | `.venv/bin/python datasources/health.py --timeout 150` |
| 预取现状（只给本机） | `curl -s http://127.0.0.1:8765/warm`（带 Bearer 或本机直连） |
| 慢页插桩 | `journalctl -u vibe-research-api --since "1h ago" --no-pager \| grep '\[page\]'` |
| AI 用量 / 取数额度 | `.local/usage/ai-usage-$(TZ=Asia/Shanghai date +%F).log` 等 |
| 服务状态 | `systemctl status vibe-research-api vibe-research-ui vra-cleanup.timer` |
| 最小告警（每 15 分钟） | `systemctl status vra-alert`；日志 `.local/logs/alert-<北京日>.log`（`ALARM` 行）；配 `VRA_ALERT_WEBHOOK_URL` 会推送（`VRA_ALERT_WEBHOOK_FORMAT=feishu` 用飞书 schema） |
| 端口/隧道 | `ss -ltnp \| grep -E '8765|8766|8767|5930\|1080'` |
| 单元加固项 | `systemctl show <unit> -p User -p NoNewPrivileges -p ProtectSystem -p KillMode` |

## 08-50 备份与升级

- **备份**：外层仓库私有 GitHub 远端（`dapangzhou/vibe-research-ops`）；部署 tag `deploy-20261016.NN`
  标记每次线上批次。数据根不随仓库备份（含部署者数据与凭据文件）。
- **升级检查**：`GET /update` 每日查 GitHub release；卡片上的「现在检查」走 `POST /update`
  （无破坏性，不设运维门）。当前上游无新版（11-10）。
- **升级步骤（手工）**：拉取/rsync 代码 → 本地门禁 → 服务器门禁 → 重启/构建 → 线上复核 →
  打 tag → 同步交接包（HANDOVER 两份逐字节一致）。
- 🔴 升级动作（拉代码/重启）**不在** `/update` 接口里；接口只负责"告诉你有新版"。

## 08-60 故障处置矩阵

| 症状 | 最可能原因 | 处置 |
|---|---|---|
| 刷新后整站进入错误边界、懒加载 404 | nginx 发了旧 `index.html`（`open_file_cache`） | `bash deploy/build-frontend.sh`（自动 reload）；确认线上 index 与磁盘一致 |
| 部署后 1–3 秒 502 | API 重启窗口 | 等 3 秒重试；避免连续部署 |
| 研究运行一直"进行中"、删不掉 | worker 已死（重启/被杀），无人收口 | 等待/触发收尸（静默 ≥15 分钟自动收口），或重启 API 后读列表；删除前会自动收尸 |
| 研究被"连坐"杀掉 | 单元回退成 `KillMode=mixed` | 改回 `KillMode=process` 并 daemon-reload |
| 某端点"数据源暂时不可用" | 失败记忆命中（5 分钟） | 等窗口；点「刷新」（30 秒窗口）；看失败是否慢失败 |
| 问财 429 | 取数额度（每 IP 30/全站 80） | 等次日；本机直连不受限；快照命中不再被拒 |
| AI 429 | AI 日限额（每 IP 300/全站 5000） | 次日恢复或使用自己的 Key；确认拒绝请求未计数 |
| 中继取数全失败 | 隧道断 / ssh 会话失效 | 单元已 `enable` + `Restart=always`（通常 5–10 秒自愈）；仍失败时依次 `systemctl restart relay-tunnel`（新加坡）与 `vra-data-tunnel`（首尔），复核 8766 监听与中继 `/health` |
| 某境内源超时 | 源侧对数据中心 IP 断连 / IPv6 黑洞 | 查 `deploy/relay/README.md` 可达性表；必要时按探测结果钉 IPv4 |
| 复盘页很慢（>10 秒） | 上游某块慢 | 看 `[page]` 日志逐块耗时；常规读慢多是日历探针（必须 fresh） |
| 磁盘涨得快 | 未引用的 raw / 中继 run 目录堆积 | 跑清理（08-30）；确认 timer 正常 |
| doctor 报密钥扫描失败 | 仓库里出现凭据字面量（含工具缓存） | 移入环境变量并轮换；勿放宽扫描 |

## 08-90 参考

- 部署拓扑：07；安全边界：09；测试与棘轮：10
- 历史故障与修复记录：`deploy/HANDOVER.md`（全检四～十一）
- 命令速查：附录 A
