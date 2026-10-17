# 04 编排器与 HTTP API

> 章号 04 ｜ 修订 R8 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 04-10 服务与路由总表

API 只绑回环（默认 `127.0.0.1:8765`）。以下为**类别级**总表，逐条定义以 `orchestrator/src/api.ts` 为准。

| 类别 | 路由（代表） | 方法 | 说明 |
|---|---|---|---|
| 健康/元信息 | `/health`、`/product`、`/endpoints` | GET | `/product` 对公开请求隐藏绝对路径（09-30） |
| 取数 | `/fetch` | POST | 按端点取数；公开来源受取数额度约束（03-40） |
| 界面查询 | `/page/<名>`（today / review …） | GET/POST | 按"页名"取一屏；块级 `ms`/`took_ms`；慢页日志（04-30） |
| 垂类视图 | `/view/<名>`（calendar / verdicts / candidates / abnormal / review_tiers / earnings_brief / share_card / holdings / holdings_perf） | GET/POST | 只读整理；`POST` 是该视图的写动作（如台账格式转换） |
| 统一任务 | `/tasks`、`/tasks/resume` | POST | deterministic / quick / deep 路由 |
| 研究 | `/research`、`/research/cancel`、`/runs`、`/runs/<id>/status|viewer|report` | GET/POST/DELETE | 生命周期见 04-40 |
| 研报 | `/reports`、`/reports/<id>/…`（下载/预览/删除） | GET/POST | 上传与生成物 |
| 台账 | `/ledger`、`/ledger/<kind>`、`/ledger/watch/delete` 等 | GET/POST | 自选/持仓/交易/关注/笔记 |
| 对话与工具 | `/chat`、`/chat/confirm-research`、`/debate…`、`/tools`、`/guided-tool/<id>`、`/translate-headlines`、`/llm-probe` | POST | AI 路由，计入 AI 限额（04-50） |
| 资料导入 | `/import` | POST | 上传资料建索引 |
| 提醒与审计 | `/notify…`、`/audit…` | GET/POST | 运维门保护（09-40） |
| 运维 | `/update`、`/warm`、`/local-agents`、`/settings/…` | GET/POST | `/update` 不设运维门（04-60）；`/warm` 只给本机直连 |
| 登录与页面 | `/login`、`/ui`、`/ui/runs/<id>` | GET | 部署者 Cookie / 运行列表页 |

## 04-20 鉴权与身份

- **Bearer**：所有路由都需要 `Authorization: Bearer <token>`。页面进程（vite preview）给 `/api/*`
  统一注入同一枚 token ⇒ ℹ️ 公开部署下"谁打开站点谁就是 API 客户端"。
- **Cookie**：`/login?token=…` 换取 HttpOnly `SameSite=Strict` cookie；**只对只读 GET 白名单**
  （`/ui`、`/ui/runs/:id`、`/runs`、`/runs/:id/viewer|report|status`）有效 —— 其余 GET/POST 只认 Bearer（防 CSRF）。
- **CSRF 防线**：跨站 POST 必须 `application/json`（触发预检），并校验 Origin；写操作一律用 POST（不用 DELETE 绕过）。
- **运维门**（配置/通知/审计/凭据）：见 09-40；**删除门**默认开放、`VRA_OPERATOR_DELETES=1` 收回。

## 04-30 界面查询与视图

- `/page/<名>` 一次返回整屏：`blocks[]`（每块 `status: ok|partial|failed|missing`、`error`、`fetched_at`、
  `cached`、`ms`、可选 `via_fallback`）+ `context`（业务日等）+ `took_ms`。
- 块的失败**不拖垮整屏**：每块如实标 missing/failed 并在界面上说原因；备源（fallback）只在主源
  failed/missing 时启用，且备源不吃上下文与用户参数。
- 公开来源的 IP 经 `publicCtx()` 注入 `ctx.publicIp` → 取数额度在服务层统一过检（03-40）。
- 慢页插桩：`took_ms ≥ 10 秒` 时在服务端日志留一行 `[page] <名> 整屏 Xs | 块=…`（慢→快），
  用于区分"某块上游慢"与"各块互相挤"（08-40）。

## 04-40 研究运行生命周期

1. **启动**：`/research`（或 `/tasks` 的 deep 路由）→ `startResearch` 写 control 记录、创建
   `runs/<id>/`、拉起 detached worker（`run.ts`），立即返回 run_id。
2. **执行**：六阶段见 06-10；阶段产物、证据、事件流写 run 目录；取消请求通过 control 记录传递。
3. **取消**：`POST /research/cancel` 写取消请求 → worker 的 watcher 中止子进程树并回写状态。
   🔴 进程树终止用进程组 SIGKILL + `settleOwnedProcessGroup` 确认（僵尸视为已退出）。
4. **收尸（worker_lost）**：control 说 in-flight 且 run 目录一切活动静默超过
   `VRA_RUN_STALE_MINUTES`（默认 15，0=关）→ 收口为 failed（有取消请求则 cancelled），
   补 `failure_code=worker_lost` 与 `run.interrupted` 事件；挂列表/状态读路径（节流 60 秒）与删除前。
5. **删除**：`DELETE /runs/<id>`。`KillMode=process` 保证重启不再连坐 worker；删除前先收尸，
   避免"卡住的运行删不掉"。

失败码（`research_failure.ts`）包含参数、上游、模型、取消、`worker_lost` 等；界面显示可读原因。

## 04-50 用量记账与护栏

- **AI 路由**（`/chat`、`/tasks`、`/research`、`/debate`、`/translate-headlines`、`/guided-tool/*`、
  `/llm-probe`、`/import`、`/tool/*`）：先过 `aiGuard`，响应结束记一行。
  - 默认每 IP 300 次/日、全站 5000 次/日（`VRA_AI_DAILY_LIMIT_*`，0=不限）。
  - 🔴 **被拒（429）只留痕、不计数**（行带 `rejected: true`，重启重建也跳过）——否则刷接口的 IP
    能把全站额度顶光。
- **取数额度**：见 03-40；日志在 `usage/fetch-metered-<日>.log`（与 AI 分开，避免重建互相污染）。
- 计数按**东八区**切日；进程重启从当天日志重建（不清零）。

## 04-60 新版提示（/update）

- `GET /update`：到点（默认 24 小时）才去 GitHub 查最新 release（5 秒超时；失败 1 小时后重试），
  状态写 `update.json`。
- `POST /update`：`{action: disable|enable|skip|check, version?}`。**不设运维门**——它只查一次
  GitHub / 改本机提示开关，不改服务器行为；真正升级（拉代码/重启）是手工步骤。
- 上游开源项目最新 release = v2.2.1（2026-10-11），其后 main 无提交；本站同版。

## 04-90 参考

- 取数实现：03；前端调用与缓存：05-20；研究流水线：06
- 安全边界：09；运维命令：附录 A；原始实现：`orchestrator/src/api.ts` / `service.ts`
