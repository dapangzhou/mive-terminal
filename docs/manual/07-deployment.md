# 07 部署拓扑

> 章号 07 ｜ 修订 R8 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 07-10 三机拓扑

> 主机地址在本手册与仓库中一律用占位符 `${SEOUL_HOST}` / `${SHANGHAI_HOST}` / `${SG_RELAY_HOST}`
> （含义见 07-40）；真实地址与密钥只存在于服务器与运维侧 —— 要取真实地址：`dig +short mive.top`
> （首尔主站 A/AAAA）或用云控制台，仓库与文档里一律不写。

| 角色 | 机器 | 作用 | 关键服务 |
|---|---|---|---|
| 主站 | 首尔 `${SEOUL_HOST}`（2 核） | 前端 + API + 研究 + 数据编排 | nginx、`vibe-research-ui`、`vibe-research-api`、清理定时器 |
| 取数中继 | 上海 `${SHANGHAI_HOST}` | 执行 `egress=cn` 端点（境内可达、境外不可达） | `vra-fetch-service`、`shanghai-bridge`、SOCKS |
| 第二跳 | 新加坡 `${SG_RELAY_HOST}` | 两段 ssh 的中转（首尔↔上海不能直连） | `relay-tunnel` |

```
浏览器 ─https─→ 首尔 nginx:443 ─→ vite preview:5930 ─→ API:8765
                                                        │
                                                        │ egress=cn
                                                        ▼
                                 首尔:8766（vra-data-tunnel，ssh -L）
                                   └─→ 新加坡:8766（relay-tunnel，ssh -L）
                                         └─→ 上海:8767（shanghai-bridge，socat）
                                               └─→ 上海:8766（vra-fetch-service）
```

另有 SOCKS 出口链路（`egress: "cn"` 的 RSS/代理类走这里）：首尔 `127.0.0.1:1080`
（`vra-egress-tunnel`）→ 新加坡 → 上海 `shanghai-socks`（microsocks）。

## 07-20 端口与 systemd 单元

| 端口（均绑回环） | 归属 | 说明 |
|---|---|---|
| 80/443 | 首尔 nginx | 对外唯一入口（HSTS、安全头、限速） |
| 5930 | 首尔 `vibe-research-ui` | vite preview；`/api` 反代并注入 Bearer |
| 8765 | 首尔 `vibe-research-api` | 编排器 HTTP API |
| 8766 | 首尔 `vra-data-tunnel` | 本地监听 → 新加坡 |
| 1080 | 首尔 `vra-egress-tunnel` | 本地 SOCKS → 上海 |
| 8766 | 新加坡 `relay-tunnel` | 本地监听 → 上海 8767 |
| 8767 | 上海 `shanghai-bridge` | socat 桥 → 8766 |
| 8766 | 上海 `vra-fetch-service` | 取数执行服务 |
| 1080 | 上海 `shanghai-socks` | 境内 SOCKS |

| 单元（仓库快照） | 机器 | 状态（2026-10-17） | 备注 |
|---|---|---|---|
| `deploy/systemd/vibe-research-api.service` | 首尔 | enabled / active | `KillMode=process`（重启不杀研究 worker） |
| `deploy/systemd/vibe-research-ui.service` | 首尔 | enabled / active | 只读化 + 只绑回环 |
| `deploy/systemd/vra-cleanup.service` + `.timer` | 首尔 | 每日 04:30 | **User=ubuntu**、`NoNewPrivileges`、`ProtectSystem=full`（09-30） |
| `deploy/relay/systemd/seoul/vra-data-tunnel.service` | 首尔 | **enabled / active** | 开机自启 + `Restart=always`（2026-10-17 起；见 12-20） |
| `deploy/relay/systemd/seoul/vra-egress-tunnel.service` | 首尔 | enabled / active | SOCKS 出口 |
| `deploy/relay/systemd/shanghai/vra-fetch-service.service` | 上海 | enabled / active | `EnvironmentFile=/etc/vibe-relay.env` |
| `.../shanghai/shanghai-bridge.service` | 上海 | enabled / active | 8767→8766 |
| `.../shanghai/shanghai-socks.service` | 上海 | active | 境内 SOCKS |
| `.../shanghai/shanghai-socks-tunnel.service` | 上海 | 备用（inactive/disabled） | 逐 host 出口方案 |
| `.../shanghai/shanghai-forward.service` | 上海 | 备用（inactive/disabled） | 反向映射备选 |
| `.../singapore/relay-tunnel.service` | 新加坡 | **enabled / active** | 第二跳；与现役单元逐字一致（10-20）；`Restart=always`（2026-10-17 起） |
| `deploy/systemd/vra-alert.service` + `.timer` | 首尔 | 每 15 分钟 | 最小告警：API / 中继 / 单元 / 5xx / 慢页 / 磁盘（08-40） |

ℹ️ **隧道类单元自 2026-10-17 起开机自启**（首尔 `vra-data-tunnel` 与新加坡 `relay-tunnel` 均
`enable` + `Restart=always`；单元自带 `After=network-online.target`，ssh 未就绪时每 5 秒重试）。
手动命令仍保留用于排障：`systemctl start|restart`，并复核 `ss -ltn | grep 8766` 有监听、中继
`/health` 正常。实测：杀掉隧道主进程后约 **6 秒**自愈；断链会由 `vra-alert` 留下 ALARM 记录（08-40）。

## 07-30 中继链路（数据路径细节）

1. 首尔 `service.fetchEndpoint` 判定端点 `egress: "cn"` → `remoteFetchEndpoint`：
   发 `POST ${relay}/fetch` `{script(endpoint id), symbol, timeout_sec, args(有效参数)}`。
2. 上海 `fetch_service.py` 按注册表解析端点 → 以 `VENV_PY` 跑 `fetch_endpoint.py`（或 legacy 脚本）
   → 回 `{ok, exit, envelope, run_dir}`。
3. 首尔随后 `POST /bundle {run_id}` 拉取整个 run 目录（raw 产物）并**在同一次调用内**恢复本地；
   因此中继侧 run 目录在取数完成后即可丢弃（保留 6 小时作排障现场，见 08-30）。
4. 中继失败：首尔自动回退本地 spawn（链路抖动不变成整站不可用），并熔断 60 秒。

ℹ️ 中继的 `CHILD_ENV` 是**最小环境**：`FUYAO_API_KEY`、`IWENCAI_API_KEY` 等逐项显式放行；
漏一项的表现是"端点静默降级/未配置"，2026-10-15 踩过。

## 07-40 目录、环境文件与密钥

| 项 | 位置 | 权限/纪律 |
|---|---|---|
| 代码 | `/opt/vibe-research`（三台同路径） | 部署用户 `ubuntu` 可写 |
| Python venv | `/opt/vibe-research/.venv` | 取数器与健康扫描用 |
| 数据根 | `/opt/vibe-research/.local` | 见 02-30 |
| 首尔环境 | `/etc/vibe-research.env` | root 600；所有 `VRA_*`、数据源 Key、SEC 联系方式 |
| 中继环境 | `/etc/vibe-relay.env` | root 600；`FUYAO_API_KEY`、`IWENCAI_API_KEY`（问财在中继执行） |
| API token | `.local/api.token` | 0600；部署者 Cookie 登录凭据 |
| 中继 token | `.local/fetch_service.token` | 0600；首尔↔上海 Bearer |
| SSH 私钥 | 首尔 `~/.ssh/relay-key`、新加坡 `/root/.ssh/shanghai-key`、上海 `~/.ssh/seoul-key` | 三台共用一对（部署选择） |

🔴 密钥纪律：只进环境文件/密钥服务；**不进仓库、不进日志、不进文档、不进 argv**。仓库有密钥扫描
（doctor，见 08-40）；凭据字面量禁止写入源码与测试。

## 07-50 构建与发布产物

- 前端：`desktop/` 用 Vite 构建到 `desktop/dist`（按路由 code-split）。`deploy/build-frontend.sh`
  构建完成后自动 `nginx -t && systemctl reload nginx`（拿掉 `open_file_cache` 里的旧 index）。
- 后端：TypeScript 直接由 node 运行（`.ts` 需 Node ≥ 22.18；服务器用系统 node）；Python 用 venv。
- 研究 worker：由 API 以 detached 方式拉起同一个 `orchestrator/src/run.ts`。
- 官网：`website/` 是**无构建**的静态站点；发布用
  `npx wrangler pages deploy website --project-name vibe-research --branch deploy/mive-top-baseline`
  （该项目的 **production_branch** 是 `deploy/mive-top-baseline`，用 `--branch main` 只会产生 Preview）。
  生产地址即 `https://vibe-research-eqm.pages.dev/`（canonical / `og:url` / `sitemap.xml` 同址）；本项目
  **没有**绑定自定义域名 —— 项目里曾添加的两个域名属上游项目（其 zone 也不在本账号），2026-10-17 已移除；
  日后要用自有域名，在 Pages 项目里绑定一个能加 CNAME 的域名即可 —— 见 12-20。

## 07-90 参考

- 部署与门禁命令：08-10、08-20、附录 A
- 中继组件清单与同步纪律：`deploy/relay/README.md`
- 主机级操作记录与历史：`deploy/HANDOVER.md`
