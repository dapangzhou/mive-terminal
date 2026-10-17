# 02 系统架构

> 章号 02 ｜ 修订 R2 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 02-10 进程与组件拓扑

线上一台首尔主机（2 核）承载主站；取数链路经新加坡第二跳落到上海取数服务（见 07-30）。

| 组件 | 形态 | 职责 | 关键约束 |
|---|---|---|---|
| nginx | 系统服务 | TLS 终结、静态/反代、限速、安全头 | 只反代到回环；给每个 `/api/*` 请求写 `X-Real-IP` |
| `vibe-research-ui` | node（vite preview，`127.0.0.1:5930`） | 提供 dist；把 `/api/*` 反代给 8765 并**注入 Bearer** | 只绑回环；`VRA_LAN=1` 只做 Origin 归一化 |
| `vibe-research-api` | node（`127.0.0.1:8765`） | 服务层 + HTTP API + 调度器 + 预取器 | `KillMode=process`（重启不连坐研究 worker） |
| 研究 worker | 独立 node 进程（detached） | 六阶段研究流水线 | 只写自己的 run 目录；由收尸器接管失联（04-40） |
| 取数子进程 | python（按需拉起） | `fetch_endpoint.py` 或 legacy 脚本 | 最小环境白名单；异步 spawn，不阻塞事件循环 |
| 中继取数服务 | python（上海，`127.0.0.1:8766`） | 执行 `egress=cn` 端点并回信封 + raw 包 | 单线程 fork；Bearer；只绑回环 |
| 隧道 | ssh / socat / microsocks | 首尔→新加坡→上海的数据与 SOCKS 出口 | 见 07-30 |

ℹ️ API 进程内还跑着两个"后台部件"：**调度器**（定时提醒，`VRA_SCHEDULER=off` 可关）与
**预取器**（保热，`VRA_WARM` 为基准秒数，未设=关；公开部署已启用）。

## 02-20 请求路径

```
GET /api/page/review
  nginx(443)                             加 X-Real-IP、HSTS、限速
  → vite preview(5930)                   Host 归一化 127.0.0.1:5930，/api 代理并注入 Authorization
  → API(8765)                            crossSiteReject → Bearer/Cookie 鉴权 → 路由
  → service.pageQuery                    publicCtx(公开来源带 publicIp) → 逐块 fetchEndpoint
  → 快照命中 / single-flight / 真取
      ├─ 本地 python 子进程               fetch_endpoint.py --endpoint … --args …（有效参数）
      └─ 远程（egress=cn）                首尔:8766 → 新加坡:8766 → 上海:8767 → 取数服务:8766
  → 写快照（真取成功才写）→ 返回 blocks（含 ms/cached/fetched_at）
```

三条"入口"只有一处取数额度检查（`service.fetchEndpoint`）：`POST /fetch`、`/page/*`、`/view/*`
（见 03-40、04-30）。`/tasks`、`/research` 等 AI 路由另受 AI 日限额（见 04-50）。

## 02-30 存储布局（数据根）

数据根默认 `/opt/vibe-research/.local`（由配置链决定；测试用临时目录）。主要成员：

| 路径 | 内容 | 备注 |
|---|---|---|
| `snapshots/` | 端点结果快照（`<endpoint>-<hash>.json`） | 键 = 端点 + symbol + **有效参数**；含 `fetched_at`、`raw_ref` |
| `mcp/<session>/fetch/` | 每次取数的信封文件 | 研究 / CLI / 页面共用 |
| `mcp/<session>/raw/` | 原始响应（证据可回查） | 引用感知清理（7 天、未被引用才删，见 08-30） |
| `runs/<run_id>/` | 研究运行目录（控制记录、事件、阶段产物、报告） | 删除研究 = 删除该目录 |
| `reports/` | 研报库（上传 / 生成） | — |
| `chat-web/` | AI 对话与工具回执 | — |
| `usage/` | `ai-usage-<日>.log`、`fetch-metered-<日>.log` | 东八区分日；保留 90 天 |
| `knowledge/` | 知识档案、温度计历史序列 | — |
| `doctor/` | 体检报告 | — |
| `api.token` / `fetch_service.token` | 本机 API / 中继 token | 0600；不得进仓库 |
| `update.json` | 新版提示状态（开关 / 跳过版本 / 最近检查） | 无破坏性（见 04-60） |

🔴 `snapshots/` 的 `raw_ref` 指向 `mcp/*/raw/`：**任何按龄直删 raw 的脚本都会破坏"回查原文"**。
唯一允许的清理是 `deploy/cleanup-cache.py` 的引用感知删除（08-30）。

## 02-40 配置链与环境变量

优先级（后者覆盖前者）：

1. 内置默认（`providers/` 模板、常量）；
2. `vibe-research.config.json`（仓库根）；
3. `.local/config.json`（数据根内，机器私有）；
4. 环境变量 `VRA_*`（部署用 `/etc/vibe-research.env`，root 600）。

取数子进程**不透传**父进程环境：只给 `config.ts` 的 `FETCH_ENV_KEYS` 白名单（含
`FUYAO_API_KEY` / `VRA_AMOUNTS_RELAY_TOKEN` 等），并与 `datasources/health.py` 的白名单由测试
逐项比对（见 10-20）。中继侧另有 `deploy/relay/fetch_service.py` 的 `CHILD_ENV`（见 07-40）。

常用变量：`VRA_WARM`（预取基准秒）、`VRA_RUN_STALE_MINUTES`（收尸阈值，默认 15）、
`VRA_OPERATOR_OPEN` / `VRA_OPERATOR_DELETES`（运维门，见 09-40）、`VRA_METERED_FETCH_*`（取数额度）、
`VRA_AI_DAILY_LIMIT_*`（AI 限额）、`VRA_ALLOW_PRIVATE_LLM`（放行本机模型端点，默认关）。

## 02-50 关键不变量（跨组件）

| 不变量 | 落点 | 测试/棘轮 |
|---|---|---|
| 同一查询并发只真取一次 | `service.inFlight` + `subscribeFlight` | `research_cancel` / 集成用例 |
| 取数缓存键（在飞去重 / 失败记忆）按**数据根**隔离 | `service.rootScopedKey` | `fetch_memo.test.ts`（按根隔离 + 上界） |
| 账本 `raw_files` 键 = raw/ 目录里的 **basename**（本地/中继共用一份实现） | `fetchrun.rawSnapshot` / `newRawFiles` | `remote_raw_attribution.test.ts`（终检闭环） |
| 取数额度在**在飞去重之前**过检（跟跑者同样算） | `service.fetchEndpoint` | `metered_fetch.test.ts`（跟跑者 + 对照） |
| 中继配置（URL/token）看板与研究**共用一份解析**（env → token 文件） | `remote_fetch.resolveRelayConfig` | `relay_config.test.ts` |
| 调用方的超时对本地与远程**同一份口径**（先钳后分发） | `service.fetchEndpoint` 的 `timeout` | `remote_timeout.test.ts`（timeout_sec 到中继） |
| 快照键在参数校验后按**有效参数**计算 | `service.effectiveArgsFor` | `effective_args.test.ts` |
| 失败才不写快照；成功才清失败记忆 | `finalizeFetch` | `snapshot` / `fetch_memo` |
| 取消不算失败，不写失败记忆 | `controller.signal.aborted` 守卫 | `fetch_memo.test.ts` |
| 缓存有界（内存层 / 失败记忆各 512） | `snapshot.ts` / `service.ts` | 上界测试 |
| 公开请求不下发部署者绝对路径 | `stripPaths` / `publicSafe` / `/product` 脱敏 | `operator_boundary.test.ts` |
| 时间显示一律北京时间 | `core/time.ts` + 财经营 `lib/time.ts` | `time_beijing.test.ts` |

## 02-90 参考

- 数据层实现：03；API 与鉴权：04；前端：05；部署：07
- 存储清理：08-30；安全边界：09
