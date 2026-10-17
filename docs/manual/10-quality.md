# 10 测试与质量门禁

> 章号 10 ｜ 修订 R4 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 10-10 四套测试

| 套件 | 命令（在对应目录） | 数量（R2） | 覆盖 |
|---|---|---|---|
| 数据层 Python | `.agents/skills/data-access/scripts` → `pytest tests/ -q` | **735** | 端点、映射、快照、中继脚本、数据格式、CATALOG 同步（只读） |
| 计算库 Python | 仓库根 → `pytest calc/tests backtest/tests -q` | **894** | 计算契约、回测引擎、交易约束 |
| 编排器 node | `orchestrator` → `node --test test/` | **1333**（1329 通过 / 4 skip） | API、服务层、研究生命周期、配额、安全边界、远程取数超时/raw 归属/中继配置、进程组与选项注入 |
| 前端 node | `desktop` → `npm test` | **422** | 解析器、缓存、时间/百分比、a11y、源码棘轮 |

统一入口：`deploy/preflight.sh`（08-20）。门禁必须全绿才允许部署。

## 10-20 棘轮清单（用测试锁住"已经踩过的坑"）

| 棘轮 | 文件 | 守住什么 |
|---|---|---|
| 北京时间 | `desktop/test/time_beijing.test.ts` | 带时间选项的 `toLocale*` 必须显式 `timeZone`；北京日切 |
| Core 纯净度 | `orchestrator/test/core_purity.test.ts` | Core 不含行业词（行业逻辑只在垂类） |
| 部署者数据标注 | `desktop/test/owner_data_notice.test.ts` | 8 处 `OwnerDataNotice`；禁止"只存本地/不上传" |
| 环境白名单同步 | `tests/test_fetch_env_keys.py` | `config.ts` 的 `FETCH_ENV_KEYS` ≡ `health.py` 白名单 |
| 公开请求脱敏 | `orchestrator/test/operator_boundary.test.ts` | 四个回包分支都过 `publicSafe`；运维门/删除门口径 |
| 有效参数 | `orchestrator/test/effective_args.test.ts` | `{}` 与手抄默认值同键；异参不合并；脚本收到默认值 |
| 缓存上界 | `snapshot.test.ts` / `fetch_memo.test.ts` | 内存层与失败记忆 ≤512；取消不写失败记忆 |
| 慢页插桩 | `page_fallback.test.ts` | 块 `ms`、整屏 `took_ms`、命中记 0 |
| 百分比/a11y | `desktop/test/pct_and_a11y.test.ts` | `lib/pct.ts` 单一实现（R2 起棘轮范围 **15 个文件**）；AiDock 语义；ECharts aria 注册；**缺值不许渲染成「—%」/原始浮点**（R2 扩展三条正则）；手写 tab 的 `aria-pressed`（R4） |
| 远程取数超时 | `orchestrator/test/remote_timeout.test.ts` | 调用方 `timeout_ms` 原样进中继 `timeout_sec`（块超时不被 180 秒缺省吞掉） |
| 中继 raw 归属 | `orchestrator/test/remote_raw_attribution.test.ts` | 账本 `raw_files` 键 = **basename**（本地/中继共用 `fetchrun` 的同一份快照实现）；终检不误判"未经编排器取数记录" |
| 中继配置解析 | `orchestrator/test/relay_config.test.ts` | env → token 文件（看板/研究共用）；研究线不再静默回退本地（线上 incomplete 真因） |
| 取数额度 | `orchestrator/test/metered_fetch.test.ts` | 三入口一处过检；快照命中不拒；**跟跑者在飞去重之前也要过检**（R2）；被拒只留痕不计数（AI 侧） |
| 持仓行情失败 | `desktop/test/portfolio_trades.test.ts` | 整批行情失败要把原因带进 `quotes_error`（不再 catch 成空表只剩"没取到"） |
| 进程组终止 | `orchestrator/test/fetch_process_group.test.ts` | 取消取数后**孙进程不残留**（POSIX 整组终止；僵尸按已退出算） |
| 选项注入 | `orchestrator/test/symbol_guard.test.ts` | symbol 不许以 `-` 开头（全 kind，raw/关键词也挡） |
| 打开时读存档 | `desktop/test/archive_read.test.ts` | 失败要说原因（不与"还没有存档"同形） |
| 失败记忆按根 | `orchestrator/test/fetch_memo.test.ts` | 缓存键按数据根（与 single-flight 同一口径）+ 上界 512 |
| 端点目录同步 | `tests/test_catalog_sync.py` | CATALOG ↔ 注册表（id 集合 / 首行计数 / 层数；只读，CI 同跑） |
| 手册一致性 | `docs/manual/check_manual.py` | 编号连续、有效清单齐全、修订记录、交叉引用 |
| 快照安全 | `snapshot.test.ts` | 键不穿越；符号链接不读不写；结构版本作废 |
| 研究收尸 | `orchestrator/test/run_reaper.test.ts` + `delete_run.test.ts` | 失联运行收口、取消决定、删除前收尸；**清单缺失时按进程记录判删**（已收尾放行 / 未收尾仍拒，R2） |
| 注册表/CATALOG | `page_query.test.ts` + preflight | 页面只引用存在的端点；目录与注册表同步 |

ℹ️ 棘轮的写法优先级：**行为断言 > 源码棘轮**。源码棘轮只用于"跨文件一致"这类无法从行为观察的约束。

## 10-30 已知偶发与处理（必须区分"慢"与"错"）

| 现象 | 根因 | 已做的处理 |
|---|---|---|
| 真实起进程的集成用例偶发"等待超时" | 整套并发时子进程启动/回收被拖慢 | 默认等待 8s→30s；用例级 `timeout: 60_000` |
| 等"进程死亡"偶发失败 | `kill(pid,0)` 把**僵尸**算"活着"，而实现把僵尸按已退出处理 | 测试改用与实现同口径（`ps stat`，`Z`=已退出） |
| 槽位用例偶发 `agent_busy` | 模块级槽位计数被前一个用例的高负载退场拖慢 | 起跑前等计数归零（`activeLocalAgentCount()`） |
| 门禁整体随机红 | 以上两类叠加 | 2026-10-17 修复后整套连跑三轮 0 红 |

处置原则：先复现（单跑 + 整套），再判断是"断言旧了"还是"实现错了"；🔴 不允许为过门禁提高基线或放宽断言。

## 10-40 变更验证流程

1. **写测试**：修复/特性必须有能变红的测试；修复类建议做"把修复改回去必须红"的反向检查。
2. **本地门禁**：`preflight.sh` 全绿。
3. **服务器门禁**：同步后同一脚本 EXIT=0。
4. **线上复核**：按改动面选择检查（页面 200 / 块状态 / 日志行 / 配额 429 / 前端 index 与磁盘一致）。
5. **留痕**：提交信息写清"根因—修法—验证"；HANDOVER 大事记追加批次；打 tag；同步交接包。

## 10-50 审计与"不要宣称安全"

- Mimosa（静态扫描）作为参考门禁：运行结果如实记录（`completeness` / `runStatus` / 发现数）。
- 🔴 覆盖不完整（`partial` / `inconclusive`）时**不得**据此断言"项目安全"或"无风险"。
- 真实问题按批次修复并写入 11；未闭环项写入 12-30。

## 10-90 参考

- 门禁脚本：`deploy/preflight.sh`；命令：附录 A
- 安全边界测试：09；历史批次：11
