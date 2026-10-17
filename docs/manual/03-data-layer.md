# 03 数据层

> 章号 03 ｜ 修订 R2 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 03-10 注册表与端点目录

数据源以 `datasources/registry.json` 为唯一声明（version 1.0.0）。当前（R1）：

| 统计 | 值 |
|---|---|
| 端点总数 | 183（全部启用） |
| 层（layer，用于阶段计划） | 36 |
| `egress: "cn"`（必须走上海中继） | 46 |
| 市场分布 | CN 129；US 21；US+HK 21；HK 6；CN+US+HK 3；SH/SZ/BJ 3 |
| 模块 Top | eastmoney 47、astock_ported 20、astock_defaults 11、sina 9、yahoo 9、legacy 8、sec 7、ths 4、tencent 4、baostock_src 4、cboe 4、macro_us 4 |
| exposure | ui 182；agent 1（界面不展示、只给 AI 调用） |

端点声明字段（`orchestrator/src/registry.ts` 的 `EndpointDef`）：`id`、`module`/`function`、`symbol_kind`、
`args`（默认参数）、`stages`（研究阶段必需/可选）、`cache_max_age_sec`（快照时效上限，`0` = 从不缓存）、
`egress`（`cn` = 走中继）、`exposure`、`auth_env`（子进程放行的密钥变量）、`mapper*`、`history_fields` 等。

🔴 端点目录 `datasources/CATALOG.md` 由注册表生成（`python3 datasources/gen_catalog.py` 重生成；
⚠️ 该脚本**没有** `--check` 参数 —— 早期文档写过这个写法，实际会被静默忽略并重写文件，已在 R2 更正）。
一致性有两道：`deploy/preflight.sh` 第 2 步重生成后比 md5；`tests/test_catalog_sync.py` **只读**核对
（id 集合 / 首行计数 / 层数），CI 与本机测试都会跑。改注册表必须同批更新目录。

## 03-20 取数执行

**统一入口**：`orchestrator/src/service.ts` 的 `fetchEndpoint(ctx, req)`。

1. **参数校验**：`assertArgs` 只接受声明过的参数键 + 全局键；类型/长度设限。
2. **有效参数**：`effectiveArgsFor(ep, 显式参数)` = 注册表默认值（非 null）在前、显式覆盖。
   🔴 快照键、热读登记、`--args`、远程请求体**都用这一份**。历史上只算显式参数，导致
   `{}` 与"手抄一份默认值"算出两把键、对上游却同一次请求（"同参重复请求"），已修并加测试。
3. **快照判定**：`snapshotKey(endpoint, symbol, 有效参数)` → `readSnapshot` →
   `snapshotUsable(hit, 一致性, 端点上限)`。一致性四种：`prefer_cache`（默认）、`fresh`（真取）、
   `archive`（读存档不问年代，界面"先给存档再刷"用）、`cache_only`（禁止联网）。
   🔴 端点声明 `cache_max_age_sec: 0` 的（日历 / 时段等"按此刻算"）**任何模式都不用快照**。
4. **失败记忆（负缓存）**：命中即快速失败，窗口普通 5 分钟、`fresh` 30 秒；只有"慢失败"
   （≥5 秒）才记；**取消不记**（见 03-40）。
5. **single-flight**：同一 `dataRoot+snapKey` 的并发请求共享一个 Promise；订阅者全退才 abort 子进程。
6. **真取**：
   - `egress=cn` 且中继配置可用 → 远程（`remoteFetchEndpoint`）；中继失败自动回退本地，并熔断 60 秒；
     ℹ️ 中继配置 = `VRA_FETCH_SERVICE_URL` + token；token 取环境变量或同机 token 文件
     （`VRA_FETCH_SERVICE_TOKEN_FILE` / `.local/fetch_service.token`）—— **看板与研究两条线共用
     同一份解析**（`resolveRelayConfig`）。研究线此前只认环境变量，在"token 放文件"的部署上
     永远回退本地，8 个 `egress=cn` 阶段端点大面积失败（2026-10-17 修，见 10-20）；
   - 否则本地 `python fetch_endpoint.py --endpoint … --symbol … --args <有效参数>`；
   - 8 个 legacy 端点直接跑各自脚本；legacy 不接受 `args`。
7. **收尾**：`finalizeFetch` —— 只有"取到了"（信封 `ok` 或 `partial` 且证据 ≥1 条）才写快照；
   失败且慢才记失败记忆；成功清失败记忆；按取数额度记一行（见 03-40）。

映射层：通用 `sources/mappers.py`；境内专用 `sources/mappers_cn.py`（问财等）。🔴 `egress=cn` 端点
的**映射在中继上执行** —— 改映射器必须同步中继并重启取数服务，否则"取数 ok、页面空表"
（2026-10-16 实测踩过）。

## 03-30 快照、缓存与一致性

| 事项 | 规则 |
|---|---|
| 快照内容 | 信封 + `fetched_at` + 证据（含 `raw_ref` 指回原始响应） |
| 磁盘快照 | 无过期概念（"多旧"由端点时效 + 调用方策略判定，界面必须显示 `fetched_at`） |
| 读内存层 | TTL 60 秒、**上限 512 条**（超限先清过期再丢最早），`snapshotMemSize()` 可观测 |
| 写入时机 | 仅真取成功；写盘为原子替换；目录/文件不得是符号链接 |
| 存档（archive） | 只给 `cache_max_age_sec > 0` 的端点；页面必须标"更新于"并随后真取一次 |
| 预取（保热） | `VRA_WARM` 开启；只保热**页面真读过**的快照，节奏 0.8×端点时效（45–1800 秒）；预取自身不计热读；上限 400 条 |
| 清理 | 引用感知：>7 天且未被 snapshots/runs/reports/chat-web 引用的 raw 才删（08-30） |

## 03-40 失败记忆与取数额度

**失败记忆**（负缓存，进程内）：

- 普通窗口 `FETCH_FAILURE_MEMO_MS = 300_000`（5 分钟）；`fresh` 窗口 `FETCH_FAILURE_MEMO_FRESH_MS = 30_000`。
- 只记"慢失败"；上游秒回失败不记（避免恢复后第一次重试被白白挡掉）。
- 🔴 **取消不写**：订阅者全退导致子进程被杀时，`controller.signal.aborted` 为真 → 不记。
- 上限 512 条，`failureMemoSize()` 可观测。

**取数额度**（保护"按外部账号计额度"的端点，默认 `iwencai_query,iwencai_search`）：

- 执行点在 `service.fetchEndpoint`：`POST /fetch`、`/page/*`、`/view/*` 三个公开入口同一处过检，
  且位于**在飞去重之前** —— 掐着点搭别人的在飞请求同样要过检（记账仍只在发起者那一次）。
- 只挡**经反代的公开请求**（`ctx.publicIp` 由 api.ts 的 `publicCtx` 填入）；本机直连 / 脚本 / 后台预取不受限。
- 默认每 IP 30 次/日、全站 80 次/日（`VRA_METERED_FETCH_PER_IP_DAILY` / `_TOTAL_DAILY`，0=不限）。
- 记账口径：**快照命中不记、也不拒**；`failed` 不记；超限回 429 `fetch_quota_ip|total`。

## 03-50 数据源健康与可达性

- 全量健康扫描：`datasources/health.py --timeout 150`（逐端点 status / 证据数 / 缺口 / 降级）。
- 境内不可达的来源族（东财 push2/push2ex、交易所官方站点等）经**上海中继**恢复；最终仍不可达的是
  源侧对数据中心 IP 的断连（境内机房同样被拒），逐条见 `deploy/relay/README.md`。
- 出口路由判据是**逐端点对照**（两台机器全量扫描），换源/迁机后必须重新对照再改 `egress`。
- 深交所曾遇 IPv6 入口"连上但不回包"：`common.install_ipv4_pin()` 按探测结果把地址族钉到 IPv4
  （探测不通则保持双栈），`_http` 另有"空响应 → 钉住该主机 → 重试一次"。
- 端点耗时基线（复盘页实测，2026-10-17）：全刷新整屏 17.1 秒，最慢 `zt_pool` 12.6 秒、
  `sentiment` 12.2 秒（均经中继）；常规读 5.3 秒（主要是必须 fresh、不许缓存的交易日历探针）。

## 03-90 参考

- 注册表字段：`orchestrator/src/registry.ts`；目录：`datasources/CATALOG.md`
- 取数实现：`orchestrator/src/service.ts`、`.agents/skills/data-access/scripts/fetch_endpoint.py`
- 中继组件：`deploy/relay/README.md`；部署：07-30；清理与保留：08-30
- 上游移植账：`datasources/UPSTREAM.md`、12-10
