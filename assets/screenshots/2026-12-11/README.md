# 界面截图 / UI screenshots

拍摄日期 / Captured: 2026-12-11（周五，盘中 / Friday, market open）。

取自公开部署站点 `https://mive.top/`，**访客身份**：未登录、未接入 AI。视口 1440 × 1020，主题深色（首页另拍浅色）。拍摄前打开了产品自带的「隐私模式」（金额和股数显示成 `••••`；本批截图没有涉及持仓金额的页面）。没有注入假回复、修改页面文字或合成界面；图片不带任何元数据。

- **数据**：行情、资讯、榜单、事件、财报前瞻都是拍摄时站点自己取到的公开数据快照。
- **个股深挖**：选了贵州茅台（600519）作演示，展示 K 线（前复权 / 日线）、财报前瞻与复盘、事件回看。
- **候选池**：按沪深300 + 市盈率（TTM）0–15 倍 + 市净率 0–1.5 倍跑了一次核对，页面显示当次结果。条件只为演示核对过程，不是选股建议。
- **多空辩论**：只选了 600519、没有点「开始辩论」——开跑要 3 次模型调用、约 100 秒并消耗访客 AI 额度，截图只展示入口形态。
- **回测**：Agent 对话入口的默认形态，未发起任何回测。
- **不含私人数据**：当前版本是登录制，自选、持仓、研报与研究运行记录都在登录后的个人专属空间里，访客看不到；截图里没有任何账号、持仓或研究记录。

Captured from the public deployment at `https://mive.top/` as a **visitor**: not signed in, no AI connected. Viewport 1440 × 1020, dark theme (the home page is also captured in light). The product's own "privacy mode" was switched on before capture (amounts and share counts render as `••••`; none of these screenshots shows a position amount). No fabricated replies, DOM text replacements, or composited UI; the images carry no metadata.

- **Data**: quotes, news, rankings, events, and earnings previews are public-data snapshots the pages fetched at capture time.
- **Stock deep dive**: Kweichow Moutai (600519) is used as the demo symbol, showing the K-line (front-adjusted / daily), earnings preview and look-back, and event look-back.
- **Candidate screen**: one check was run with CSI 300 + P/E (TTM) 0–15 + P/B 0–1.5; the page shows that run's result. The conditions only demonstrate the checking process; they are not a stock pick.
- **Long/short debate**: 600519 was selected but "Start debate" was not pressed — running it takes 3 model calls, about 100 seconds, and consumes the visitor AI quota; the screenshot only shows the entry form.
- **Backtest**: the default state of the Agent chat entry; no backtest was started.
- **No private data**: the current version is login-gated. Watchlist, holdings, reports, and research runs live in a per-user space behind sign-in and are invisible to visitors; none of the screenshots contains an account, a position, or a research record.

| 文件 / File | 场景 / View |
|---|---|
| [home-dark.png](home-dark.png) | 深色首页 / Dark home |
| [home-light.png](home-light.png) | 浅色首页 / Light home |
| [daily-review.png](daily-review.png) | 每日复盘 / Daily review |
| [close-review.png](close-review.png) | 收盘复盘 / Close review |
| [stock-overview.png](stock-overview.png) | 个股深挖 · 概览 / Stock deep dive, overview |
| [sectors.png](sectors.png) | 产业研究 / Industry research |
| [intel.png](intel.png) | 资讯雷达 / Intelligence radar |
| [candidates.png](candidates.png) | 候选池 / Candidate screen |
| [debate.png](debate.png) | 多空辩论 / Long-short debate |
| [backtest.png](backtest.png) | 回测 / Backtest |
| [global-news.png](global-news.png) | 全球新闻 / Global news |
| [us-radar.png](us-radar.png) | 美股雷达 / US market radar |
| [astock-intraday.png](astock-intraday.png) | A股盘中 / A-share intraday |
| [xuanxue.png](xuanxue.png) | 卜卦选股 / Divination screen |

界面是当前的 Mive Terminal 样式。独立实时站点（全球新闻 / 美股雷达 / A股盘中 / 收盘复盘 / 卜卦选股）由静态站生成器产出，版式与主工作台不同；工作台页面（首页 / 每日复盘 / 资讯雷达 / 产业研究 / 个股深挖 / 多空辩论 / 回测 / 候选池）是同一套 SPA。英文 README 沿用同一套中文产品界面截图，不暗示已提供英文 UI。

The look is the current Mive Terminal style. The standalone live sites (global news / US radar / A-share intraday / close review / divination) are produced by the static-site generators and use a different layout from the main workbench; the workbench pages (home / daily review / intelligence radar / industry research / stock deep dive / debate / backtest / candidate screen) are one SPA. The English README uses the same Chinese product UI screenshots and does not imply an English UI is available.
