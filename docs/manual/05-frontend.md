# 05 前端应用

> 章号 05 ｜ 修订 R2 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 05-10 页面地图（路由表）

实现：`desktop/src/verticals/finance/router.tsx`（React Router，懒加载除首页/设置外全部页面）。

| 路径 | 页面 | 要点 |
|---|---|---|
| `/` | 首页 | 指数条（交易时段 30 秒刷新）、自选、持仓、AI 首屏 |
| `/daily-review` | 每日复盘 | 一屏 16 块；业务日由 Core 判定（盘中/盘后/休市） |
| `/intel`、`/intel/:tab` | 资讯与产业研究 | 多栏目 |
| `/signals`、`/signals/:tab` | 产业信号 | 12 个栏目 = 11 个数据栏目 + 「问财查询」按需模式（`Signals.tsx` 的 TABS；按需查询不自动取数） |
| `/sectors`、`/sectors/:key` | 板块 | 行业/概念与详情 |
| `/candidates` | 候选池 | — |
| `/my-stocks` | 自选与持仓 | `?tab=watch|hold`；台账写入 |
| `/calendar` | 事件日历 | 自选/持仓驱动 |
| `/backtest` | 回测 | 计算库结果与图表 |
| `/research` | 个股深挖 | 六阶段研究、报告、证据查看器入口 |
| `/debate` | 多空辩论 | 逐阶段推进 |
| `/my-reports` | 我的研报 | 上传 / 生成物 |
| `/notes` | 研究记录 | 沉淀的 AI 分析 |
| `/inbox` | 提醒与收件箱 | — |
| `/settings` | 设置 | AI 来源、凭据、本机 Agent、提醒 |
| 兼容跳转 | `/stock-data`→`/research`；`/watchlist`→`/my-stocks?tab=watch`；`/portfolio`→`?tab=hold` | 旧书签与旧提醒链接 |

🔴 全部懒加载路由共用同一个构建产物：**构建后必须 reload nginx**（`build-frontend.sh` 已自动做），
否则 `open_file_cache` 会继续发旧 `index.html`，懒加载 chunk 404 → 整站错误边界（2026-10-16 实测事故）。

## 05-20 数据读取与缓存

前端只有一个后端入口：`lib/backend.ts` 的 `call()`（`/api` + Bearer 由页面进程注入）。

| 机制 | 规则 |
|---|---|
| 读缓存（短） | 默认 60 秒；**任一写操作后失效**（`invalidateReadCache` + 代次守卫），避免"写完读旧快照" |
| 页面缓存 | `/page/*` 独立判据（`pageCacheFresh`），与短缓存**两套，不要混** |
| 先给存档、后台再刷 | `useArchiveThenRefresh`：`load(false)` 读 archive，`load(true)` 真取；有存档时刷新失败只提示、不空屏 |
| 行情轮询 | 交易时段且页面在前台才轮询（首页指数 30 秒；自选/持仓取完隔 10 秒）；休市/后台不刷 |
| 请求重试 | 只对"看起来是重启"的失败（502/503/504/网络）重试；400/401/403/429 是真实答复，不重试 |
| 隐私模式 | 金额打码，百分比照常显示 |

## 05-30 时间与百分比口径

**时间（2026-10-16 统一）**：

- `desktop/src/core/time.ts`：`formatInZone` / `dayKeyInZone` / `CN_TZ`；
  `desktop/src/verticals/finance/lib/time.ts`：`cnClock` / `cnDay` / `cnDateTime` / `cnMonthDayClock` /
  `cnMonthDay` / `cnDayKey` / `cnTodayKey`。
- 🔴 所有 `toLocale*` 带时间选项时必须显式写 `timeZone`（源码棘轮：`desktop/test/time_beijing.test.ts`）；
  "今天/昨天"按**北京日**切。美股/港股开市时间等**市场当地时区**逻辑保留（那是市场事实）。

**百分比（2026-10-17 统一）**：`desktop/src/verticals/finance/lib/pct.ts`

| 函数 | 输入 | 输出示例 |
|---|---|---|
| `pctValue(v, digits=2)` | **百分数**（3.21） | `+3.21%` |
| `pctSigned(v, digits=2)` | 0..1 比例、带号 | `+3.21%` |
| `pctShare(v, digits=1)` | 0..1 比例、不带号 | `62.3%` |
| `pctPlain(v, digits=1)` | 百分数、不带号 | `4.7%` |

🔴 缺值一律 `—`（不是 `0%`、不是 `—%`）。位数差异（宏观 1 位、涨跌幅 2 位）用 `digits` 显式写出；
迁移棘轮见 `desktop/test/pct_and_a11y.test.ts`。

## 05-40 AI 入口

- `AiDock`（右上角浮层，每页可用）与 `AiConsole`（底部控制台）共用 `useAiChat` 的会话/流式/竞态逻辑。
- 页面通过 `pageContext` 登记"这一页在讲什么"；发送时把页面上下文拼进问题。
  🔴 上下文为空时要**明说**（"这一页的数据还没取到"），不能让模型凭一般知识作答而用户以为是本页数据。
- AI 气泡区只在贴底（≤48px）时跟随滚动，往上翻读不被拽回。
- 未配置模型时显示引导与"将随提问发送的本页内容"预览。

## 05-50 可访问性与如实标注

- **AiDock 浮层**：`role="dialog"` + `aria-modal` + `aria-label`（面板名 + 页名）；打开时焦点进面板；
  触发器 `aria-haspopup="dialog"` / `aria-expanded`；遮罩 `aria-hidden`。
- **ECharts**：`EChart` 默认 `aria.enabled`（ECharts 按数据生成读屏描述），可传 `ariaLabel` 覆盖；
  🔴 必须注册 `AriaComponent`，否则 `aria.enabled` **静默无效**。
- **如实标注**：自选/持仓/研报/研究记录/提醒等部署者数据，8 处挂 `OwnerDataNotice`
  （"部署者的数据 / 公开站任何访客可见 / 删除只对部署者开放"）；`desktop/test/owner_data_notice.test.ts` 棘轮。
- 错误不静默：删除/刷新失败在列表上方显示原因；行情失败给出三类不同原因（5xx / 无此代码 / 网络）。

## 05-90 参考

- 页面按名要数据：04-30；快照与一致性：03-30
- 构建与缓存事故：08-10、12-20；a11y 测试：`desktop/test/pct_and_a11y.test.ts`
- 历史前端问题与修复：`deploy/HANDOVER.md`（全检四、全检十一）
