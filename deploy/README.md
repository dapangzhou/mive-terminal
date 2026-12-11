# 部署说明（mive.top / ${SEOUL_HOST}）

公开部署：任何人打开 `https://mive.top` 即可使用，AI 由**服务端默认来源**提供（访问者无需配置）。
密钥只存在于服务器的环境文件 `/etc/vibe-research.env`（root 600），不进仓库、不进浏览器、不进日志。

📄 **接手运维/开发先读 [`deploy/HANDOVER.md`](HANDOVER.md)**：基础信息与凭据位置、日常命令、数据源现状与
替换记录、已知限制、未完成事项、红线、变更大事记 —— 一页顶全。

## 跨境访问优化（2026-10-14，"国内访问很卡"）

诊断出的四个问题与修复（都在服务器侧，无需改业务代码）：

| 问题 | 修复 | 效果（实测） |
|---|---|---|
| 连接是 HTTP/1.1，首屏 7 个 /api 请求要排队/多次建连 | 443 开 `http2 on` | `nextHopProtocol=h2`，TTFB 111ms → 74ms |
| 带哈希的 JS/CSS 响应 `Cache-Control: no-cache`，每次访问都回源校验 | `location /assets/` 覆盖为 `public, max-age=31536000, immutable` | 二次访问 JS/CSS `transferSize=0`（纯浏览器缓存，1-3ms），DOMContentLoaded 229ms → 119ms |
| 静态资源经 Node(vite preview) 进程转发 | nginx 直接服务 `desktop/dist`（`sendfile` + `open_file_cache`），仅 `/api/*` 反代 | 少一个进程跳转；2 核机器并发更稳 |
| 拥塞控制 cubic，跨境丢包时吞吐掉得快 | BBR + fq + `tcp_mtu_probing`（`deploy/sysctl/`） | 弱网/丢包链路吞吐与稳定性改善 |

另外：静态资源在构建后预压缩（`deploy/build-frontend.sh` → `deploy/precompress.mjs`，gzip 9 + brotli 11），
nginx `gzip_static` / `brotli_static` 直接发 `.gz` / `.br`，压缩 CPU 开销为零；入口 JS 504KB → 140KB(br)，
CSS 73KB → 11KB(br)。2026-10-31 进一步打通 0-RTT、内联 theme-init，见下节。

### 首屏包体：Markdown 渲染改为按需加载（2026-10-14 第二轮）

入口 chunk 里曾一次性打进 react-markdown + remark-gfm 整条链（micromark / mdast / unified，
sourcemap 分析约占入口四分之一）。这些只在渲染回答 / 报告时才用得到，首屏（行情、导航）用不上：

- 新增 `desktop/src/core/ai/MarkdownView.tsx`（按需壳：模块级缓存 + 加载完自更新，未就绪先按纯文本显示）
  与 `MarkdownImpl.tsx`（真正的 react-markdown 实现，独立 chunk，`noRemoteImages` 默认生效）；
- 11 处 `<ReactMarkdown>` 全部改为 `<MarkdownView>`，remark-gfm 不再由调用方 import；
- `main.tsx` 在首屏空闲时预热该 chunk，正常使用看不到"纯文本→富文本"的切换。

| 指标 | 优化前 | 优化后 |
|---|---|---|
| 入口 chunk（原始 / gzip） | 666KB / 213KB | **509KB / 161KB** |
| 首屏必需字节（入口 + CSS） | 225KB | **173KB（-23%）** |
| Markdown chunk | 在入口里 | 157KB / 47KB，按需（空闲预取） |

回归：`desktop` 全量 351 项测试通过（`markdown_images` 守卫测试改为同时扫描 `<MarkdownView>`，
渲染类测试统一在 helpers 里预热 Markdown 实现，保证"图片不发外站请求"这条安全性质继续被守住）。
服务器上 `orchestrator` 全量 1265 项 + `desktop` 351 项一起复跑：0 失败。

⚠️ 跑编排器测试要带 `VRA_PYTHON`（否则 `page_query` / `task_adapters` / `task_service` 里 7 项
会因为测试自己拼的 `仓库/../.venv` 路径不存在而报 `calc_unavailable`，与代码无关）：

```bash
cd /opt/vibe-research/orchestrator && VRA_PYTHON=/opt/vibe-research/.venv/bin/python node --test test/*.test.ts
cd /opt/vibe-research/desktop && node --test test/*.test.ts
```

剩余成本与可选下一步：
- 冷缓存首访仍需下载入口 161KB(gz)；再降要把 react-dom / react-router 之外的大块迁走（如懒加载 EChart 页面），
  收益递减、风险上升，暂不做；
- 首屏 7 个 /api 请求每个 200-400ms，是跨境 RTT + 服务端取数的物理下限；再快需要 CDN（国内节点要 ICP 备案）或把机房换到国内/香港。

### 2026-10-31 第四轮：0-RTT 真正生效、预压缩与首屏阻塞请求

这一轮先定位了一个"配置写了但不生效"的问题：站点块里已有 `ssl_session_tickets on` / `ssl_early_data on`，
实测回访仍是完整握手（`New`、`Max Early Data: 0`）。

**根因**（在 9444/9543 端口用同结构 vhost 复现）：nginx 用同一 `地址:端口` 上**首个/默认 server 块**
的 TLS 参数建立整个监听器的会话票据与 0-RTT 能力。443 的默认块是 `lhai.work`（certbot
`options-ssl-nginx.conf`：`ssl_session_tickets off`、无 `ssl_early_data`），所以本站块里的设置失效。
**修复**：给 mive.top 的 443 TCP 监听加 `default_server`（`listen 443 ssl default_server;` 与
`listen [::]:443 ssl default_server;`）。这不会改变按 SNI 的站点路由，只把"无 SNI 请求"和监听器
TLS 能力归到主站；`lhai.work` 仍按 SNI 正常服务。

实测（上海 IPv6 → 首尔，RTT 148ms，0% 丢包）：

- 首次握手 `Max Early Data: 16384`；回访 `Reused, TLSv1.3` + `Early data was accepted`；
- 回访首个 GET 的 TTFB：0-RTT **408–409ms** vs 握手后发请求 **508–708ms**（6 组交错测量；
  两端都含 `openssl s_client` 进程启动开销，差值即省下的一个跨境往返量级，≥100ms）；
- 防重放守卫有效：early data 里的 POST 返回 **425**，浏览器在握手完成后自动重试；GET/HEAD 放行。

首屏字节与阻塞往返：

- **构建期预压缩**：`deploy/precompress.mjs` 生成 `.br`（质量 11）与 `.gz`（9），nginx
  `brotli_static` / `gzip_static` 直接发；线上入口 JS 原始 **504,116B → br 139,882B**
  （`.gz` 165,140B，br 再省 **15.3%**），CSS 原始 **72,966B → br 11,196B**
  （`.gz` 13,428B，再省 **16.6%**），同时省掉 2 核机器每次请求的动态压缩 CPU。
- **入口 HTML 内联 `theme-init.js`**（383B）：它原本是 `<head>` 里的同步脚本，跨境多一个阻塞往返。
  `deploy/inline-theme-init.mjs` 在构建期内联；CSP 通过 `script-src 'sha256-…'` 精确放行
  （哈希绑定 `desktop/public/theme-init.js`，测试守护一致性）。真实浏览器复核：没有
  `theme-init.js` 请求、主题正确应用、控制台无 CSP 报错。
- **构建顺序**：内联（HTML 定稿）→ 预压缩 → reload nginx。顺序反了会让 `open_file_cache`
  继续发旧入口，或让 nginx 先看到没有 `.br` 的 HTML。

**上海中转评估**（用户提出"用上海服务器转接"）：上海到首尔 **IPv4 全端口不通**，IPv6 可用
（RTT 147–150ms、0% 丢包，已用于本轮测量）；但上海公网 **80/443 从外部不可达**，且 `mive.top`
**没有 ICP 备案**。ICP 是中国大陆公网 80/443 提供 Web 服务的前置条件，用非标准端口绕过备案不是
可采用的方案。因此上海不能作为国内用户入口；现有 AAAA 记录已让 IPv6 用户直接走该链路
（上海实测 148ms、0% 丢包）。若要把入口真正放到国内，需要先完成 ICP 备案并解除安全组入站限制，
再在上海做反向代理。

**QUIC**：首尔本机 loopback 能完成 HTTP/3 握手（QUICv1，证书 CN=mive.top），但上海、新加坡到
UDP 443 均超时（安全组/链路阻断）。当前保留监听配置、**不加 `Alt-Svc`**，浏览器不会尝试 QUIC；
待 UDP 443 可达后再宣告。

回归：`orchestrator` **1394 项（1386 通过 / 8 跳过 / 0 失败）**，`desktop` **441 项（0 失败）**；
新增的 `test/deploy_nginx_perf.test.ts` 钉住默认 server、0-RTT 守卫、预压缩、内联顺序与 CSP 哈希。

## IPv6（已完成，2026-10-14）

- 记录:`mive.top` **AAAA → `240d:c000:f05f:8b00:a032:c76c:a42c:0`**（DNSPod 控制台创建，TTL 600、线路"默认"，与既有的 A 记录并存）。
  权威 NS（scale/poppy.dnspod.net）与 Google / AliDNS / DNSPod 公共 DNS 均能解析到。
- 服务器:全局 IPv6 已在网卡上;nginx 监听 `[::]:80` / `[::]:443`;nginx 访问日志已出现 IPv6 客户端。
- 端到端验证:从**真外网 IPv6** 直连 `https://mive.top/api/health` → `200`、HTTP/2、0.22s（说明腾讯云安全组也已放行 IPv6 80/443）。
- 访问者是 IPv6 时浏览器按 Happy Eyeballs 自动优先走 IPv6;IPv4 路径不受影响（A 记录保持原样）。
- 可选后续:`www.mive.top` 目前只有 A 记录，需要的话再加一条同值 AAAA。

### 页面加载：缓存 + 快速失败（2026-10-14 第三轮，"很多数据刷新很慢"）

诊断（真实测量）：每日复盘这类页面走 `/page/<名字>` 聚合查询，一屏十几个块并发取数。
**但失败结果不进缓存**，而本机（腾讯云首尔）访问不到的数据源（东财 `push2*.eastmoney.com`、
同花顺 `d.10jqka.com.cn`、baostock 交易日历）每次访问都会重新撞一遍，各自挂满 180 秒取数超时
——页面看起来"永远加载不出来"（实测 `/page/review` 冷请求 300 秒无响应）。另外同一页里
`/notify` 会被不同组件打 3 次、`/ledger` 2 次，每次都是一个跨境往返。

三处修复：

| 改动 | 说明 |
|---|---|
| **失败记忆（负缓存）** `orchestrator/src/service.ts` | **慢失败**（≥5 秒，含挂死到超时）会被记住：自动取数 30 分钟内、手动「刷新」5 分钟内不再重复等待；成功即清除。秒回的失败信封不记（不拖时间，记了会挡住恢复后的重试） |
| **块级取数超时** 同文件 `PAGE_BLOCK_TIMEOUT_MS=15s` | 一屏单块最长 15 秒（原来沿用单端点默认的 180 秒）；上下文探测失败也不再让整页 500，改为**如实标注"拿不到交易日历"** |
| **基础读接口去重 + 60 秒缓存** `desktop/.../lib/backend.ts` | 白名单（`/ledger` `/notify` `/product` `/update`，仅无 body 的 GET）：并发相同请求合并成一次、60 秒内直接回缓存 |

实测效果：

| 指标 | 修复前 | 修复后 |
|---|---|---|
| `/page/review` 冷请求 | 300 秒超时（没返回） | 45 秒（等死源超时后如实标注） |
| `/page/review` 再次访问 | 同上（每次都重撞） | **0.013 秒** |
| `/page/today` `/radar` `/signals` | 15-180 秒 | 首次 15 秒，之后 0.3-1.5 秒 |
| `/research` 页 API 请求数 | 10 个（notify×3, ledger×2） | **5 个（各一次）** |
| `/my-stocks` 页 | 7 个 | **5 个** |

⚠️ **数据源不可达**：2026-10-15 已逐个实测并**替换掉 12 个端点**(换腾讯 / 新浪 / 同花顺揭秘 / 蛋卷 / 交易所官方;
详见「数据通路」一节的替换表)——缓存负责"快",替换负责"有"。仍未解决的只剩炸板池、北向资金分时这类**没有替代源**的少数派。

### 页面存档真的读得出来 + 服务端后台预取（2026-10-15 深夜，"打开网页显示没有"）

症状：资讯雷达页显示「还没有抓取资讯，点上方「刷新」拉取（约 20-40 秒）」——**而服务端盘上明明存着上一次的结果**。

根因（两件事叠在一起）：

| 环节 | 事实 |
|---|---|
| 页面那条"先给存档、后台再刷" | 前端 `useArchiveThenRefresh` 先读存档（`refresh: false`）、再真取一次；存档就是服务端 `snapshots/` 里上次的结果（带 `fetched_at`） |
| 存不住用 | 读存档走的是 `prefer_cache`，**端点声明的 `cache_max_age_sec` 会把它卡住**：`rss_news` 上限 900 秒 ⇒ 15 分钟前的存档"不算数"，页面只好等真取 —— 106 个公开源抓一轮在首尔实测 **72 秒**（见「深夜·四」提速前） |

修复（两处，一"保证有"一"保证新"）：

1. **`archive`（读存档）一致性模式**：`/fetch` 带 `archive: true` 时，上次存下的快照**不问年代**都能拿到 ——
   端点声明 `cache_max_age_sec: 0`（从不缓存，快照本身按"此刻"算）的除外。调用方负责把它多旧说出来（`fetched_at`）
   并立刻后台真取一次。用的是**资讯雷达 / 产业信号 / 事件概率 / 关注列表的新闻与公告**这四处；
   **行情类不给**（那些页面没有"更新于"的落点，拿旧价当现价是真错），前端棘轮测试把这条钉住。
2. **后台预取（保热）`orchestrator/src/warm.ts`**：把**页面真的读过的**快照按端点时效 ×0.8（45 秒 - 30 分钟）
   反复刷一遍，于是"打开网页就有存档"。只保热读过的（读什么热什么，不声明端点清单）；预取自己的取数不算"读"；
   没人读满 72 小时自动退出；已经比节奏新就不重复取。

实测（mive.top，同一份 3 小时前的 `rss_news` 存档）：

| 读法 | 结果 | 耗时 |
|---|---|---|
| 读存档（`archive: true`） | `cached: true`，原样带出存档时间戳（22:12:44） | **0.004 秒** |
| 严格读（不带 `archive`） | `cached: false`，真取一次 | 72.3 秒 |

真实浏览器打开 `https://mive.top/intel`：**立即**显示「80 个公开源 · 近 3 天 · 更新于 …」+
「刷新中（下面是上次的存档）」，不再是「还没有抓取资讯」。

运维：

```bash
sudo bash deploy/apply-warm.sh                 # 打开/改节奏(写 /etc/vibe-research.env 的 VRA_WARM=<秒>);默认 600
sudo bash deploy/apply-warm.sh --verify-only   # 只看现状
sudo bash deploy/apply-warm.sh --verify-only --seed   # 顺便按页面读一遍(把存档先填上)
sudo bash deploy/apply-warm.sh 0               # 关掉预取
curl -s http://127.0.0.1:8765/warm -H "Authorization: Bearer $(cat /opt/vibe-research/.local/api.token)"   # 热条目现状
```

- `VRA_WARM` **不设 = 关**：桌面 / 本机用户不该被后台偷偷持续取数，只有公开部署显式打开。
- **热条目表在内存里**：重启 API 后从零开始（下一次有人读页面，或 `apply-warm.sh --seed`，就回来了）；
  盘上的存档不受影响 —— 重启后页面照样"打开就有存档"，只是那几份暂时没人替它保鲜。
- `/warm` 只给**本机直连**（公网 403）：表里的"最近读过什么"就是访问者的关注列表，与 `usage_guard` 同一条口径（运维信息只落盘 / 只本机看）。
- 排障看 `journalctl -u vibe-research-api | grep '\[warm\]'`（每次预取一行：取到 / 没取到 + 耗时）。

## 数据源仓库与上游版本（2026-10-14 核对）

`a-stock-data` / `global-stock-data` **不需要单独部署**：它们是"数据源工具包"代码库（SKILL.md + 代码 + 测试），
本仓库已经把代码**移植（vendored）**进来，运行方式是由编排器按端点 spawn python 脚本，没有独立服务/端口：

- `.agents/skills/data-access/scripts/sources/`：`eastmoney.py` 等移植自 a-stock-data v3.7.0；
  `astock_ported.py` 由 `datasources/port_astock.py` 从 a-stock-data **v3.10.1** 原样生成（勿手改）
- 美股 / 全球源移植自 global-stock-data **v2.0.3**
- `datasources/UPSTREAM.md` 是上游对账单（移植自哪个 tag、上次核到哪）

核对上游（**2026-10-14 已同步**）：

- **a-stock-data v3.10.1 → v3.10.2**：重跑 `datasources/port_astock.py` 生成，**移植块零改动**（v3.10.2 只修 SKILL.md 流程示例里的 `full_valuation()`，
  不在移植范围），只更新版本标记 `UPSTREAM_VERSION/COMMIT = 3.10.2 (29b07d2)`；`--check` 逐字节一致，`pytest tests` 580 条全绿。
- **global-stock-data v2.0.3 → v2.2.0 的 Yahoo K 线修复**：`sources/yahoo.py` 的 `yahoo_kline()` 按上游 §2.1 重写，修三处：
  ① `range_=max` 改走起止时间（Yahoo 对 max 会无视 interval 退成季线）；② 日期按交易所时区折算（原来按 UTC，港股会串日）；
  ③ 周/月/季线由日线按交易所当地日历合并；并新增 `start/end` 参数（向后兼容）。
  实测 `AAPL range_=max` 日线 **11,552 根**（1980 起），旧实现约 169 根季线。
- **v2.2.0 新增的 11 个入口 / 2 层（台股、能源）/ 3 家来源尚未移植**（属能力扩充，需新端点 + 注册表 + 映射 + 测试，单独立项）。
- 详细记录见 `datasources/UPSTREAM.md` 的 ⑥ ⑦ 两节。
- ⚠️ 同步数据层**不能解决**下面的数据通路问题（东财 push2 / 同花顺 / baostock 在本机不可达）。

## 数据通路（当前最大瓶颈）

本机（腾讯云**首尔 / 韩国**，`ipinfo` 实测 `KR`/Asia/Seoul）访问不到部分境内数据源，实测：

> ⚠️ 这些不通是**跨境策略与对方 WAF** 所致，**与地理距离无关** —— 把机房换到东京等更近的地方不会解决；
> 要么给取数配**境内出口**（代理，配置级），要么把服务器搬到香港这类通常能连通的地方。

| 数据源 | 本机可达性 | 影响的页面/端点 |
|---|---|---|
| **东财 `datacenter-web` / `datacenter`（IPv6）** | ✓ **稳定可用** | 龙虎榜、两融等数据中心报表（实测 exit=0，已工作） |
| **东财编号主机 `1.push2` / `82.push2`（IPv6）** | ⚠️ 可用但被 WAF 限流 | `clist` 列表类（成交额榜/板块资金流/涨跌分布）；实测拿到过真实数据，密集请求会被连接重置 |
| 东财 `push2.eastmoney.com` / `push2delay`（IPv4） | ✗ TCP 全不通 | 旧主机——已从 `common.py` 的主机清单里移除（留着只会每次白等 15 秒超时） |
| 东财 `push2ex.eastmoney.com` | ✗ 无 IPv6、IPv4 不通 | 涨停池 / 跌停池 / 涨跌分布 / 强势股原因 |
| `d.10jqka.com.cn`（同花顺） | ✗ 无 IPv6、IPv4 不通 | 人气榜、强势股原因 |
| `baostock`（交易日历） | ✗ 登录失败要 2 分 14 秒 | 业务日期上下文 |
| 腾讯 `qt.gtimg.cn` / `1.push2his`（K线） / 财联社 `cls.cn` | ✓ 正常 | 报价、K 线、快讯 |

**腾讯数据源能否替代**：**能,而且 2026-10-15 已经换完**（下表）。原判断"腾讯只覆盖报价/K线"是被
`proxy.finance.qq.com` 排行榜接口"返回空"误导的 —— 实测空的是**参数**(`board_code` 得用 `aStock`,
`sort_type` 只认 `turnover`/`price`/`volume`),换成正确参数后:
`getBoardRankList board_code=aStock`(单页 200、共约 5400 只,带 涨跌幅/成交额/换手/量比/市值/主力净额/多周期涨跌幅)
与 `getRank board_type=all`(991 个板块:一级行业 31 / 二级行业 124 / 概念 805 / 地域 31,带板块涨跌幅、成交额、
`zgb="上涨家数/成分总数"`、领涨股、主力净流入)两条接口都稳定可达 —— 一次替换了 7 个端点。

⚠️ 东财对列表类接口有 WAF 限流：密集请求会被连接重置，恢复要等冷却。仓库的 `_em_serial`（跨进程串行 + 1 秒最小间隔）
必须保留；排障时别用并发脚本猛打。

### 数据源替换（2026-10-15,12 个端点;逐个 `fetch_endpoint` 实测）

| 端点 | 原源(本机不可达) | 新源 | 实测 |
|---|---|---|---|
| 涨跌分布 + 三所家数/成交额 `em_market_breadth` | 东财 push2ex + push2 | **腾讯全市场逐只快照**(分布与三所同源加总,涨停按涨跌停价逐分判定) | ok,35 条证据 |
| 成交额榜 `em_turnover_rank` | push2 clist | 腾讯全市场快照(成交额降序) | ok,80 条 |
| 行业涨跌排名 `em_industry_comparison` | push2 clist | 腾讯板块榜(一二级行业 155 个) | ok,466 条 |
| 板块资金流 `em_board_fund_flow` | push2 clist | 腾讯板块榜(`zljlr` 主力净额,本地排序) | ok,150 条 |
| 人气榜 `em_hot_rank` | emappdata + push2 补数 | emappdata + **腾讯 qt 快照**补名称/价格 | ok,100 条 |
| 涨停池 `em_zt_pool` | push2ex | **同花顺涨停揭秘**(题材归因)+ 腾讯快照补市值 + 腾讯日线现算连板数;同花顺没回时**退腾讯快照**(涨跌停价判定) | partial,230 条 |
| 跌停池 `em_dt_pool` | push2ex | 腾讯全市场快照(最新价=跌停价)+ 日线现算连跌天数 | partial,27 条 |
| 昨日涨停池 `em_yzt_pool` | push2ex | 同花顺揭秘(上一交易日)+ 腾讯快照补今日表现 | partial,141 条 |
| 打板计数 `em_limit_up_sentiment` | push2ex 四池 | 涨停/跌停来自上面两池;**炸板数无替代源,记缺口不写 0** | partial,2 条 |
| 沪深300 估值 `index_valuation` | 中证官网指标文件 | **蛋卷基金估值**(PE/PB/近十年分位/股息率/ROE) | ok,6 条 |
| 商品期货 `cn_commodity_futures` | 新浪期货(akshare) | **上期所官方逐日行情**(主力合约:沪铜/沪锡/沪铝/沪镍);工业硅(广期所)拿不到,如实记 errors | partial,16 条 |
| 指数中长线 `em_market_trend` | 腾讯 + 东财 + baostock(>140 秒) | 腾讯指数日线(北证50 走**新浪**)+ **上交所/深交所官方逐日成交额**;交易日窗口取自指数日线(不再查深交所月历) | partial,166 条(沪市单侧) |

**过程中实测出的本机特性(已写进代码注释)**:
- **深交所在连通请求下会整站关连接**(`RemoteDisconnected`,连月历一起拒):成交额逐日并发压到 3 + 重试一次;
  交易日窗口与"当前快照交易日"一律改从**腾讯指数日线**推(稳定,且与业务口径天然一致)。
- **同花顺 `zx.10jqka.com.cn` 间歇可达**(实测 0.7 秒成功 / 12 秒超时交替):池子有腾讯快照兜底,题材归因缺就写 missing。
- 面板可换的还剩:龙虎榜(东财 datacenter 已稳定,**无需换**)、筹码/大宗(同上)。**仍无替代源**:炸板池、北向资金分时。
- 仍不可达(本轮逐 host 实测):雪球(阿里 WAF JS 挑战)、网易财经、集思录、巨潮 webapi、申万研究、生意社、
  中证指数官网、新浪 `vip.stock`/`money`/`stock2`/`stock.finance` 子域、同花顺 `data.`/`d.`/`news.` 子域、baostock。

三条**仍然**可选的路径(现在只剩"补齐少数派源"的意义):

1. **给取数配一个国内出口**:一次性解决炸板池 / 北向分时 / 中证估值原文 / baostock;
2. **把服务器迁到香港**:通常两边都能连;
3. **继续换源**:上面 12 个已换;剩余无替代源的靠国内出口。

## 全面体检与新增功能（2026-10-15）

**体检**（三套测试全绿 + 产品 doctor 20 项（当次 ok 13）+ 168 端点全量健康扫描）：

| 结果 | 数量 | 说明 |
|---|---|---|
| ok | 95 | 正常取数 |
| timeout | 42 | 全部落在已知不可达的来源族：东财 push2/push2ex 13、新浪股票 API 6、baostock 5、同花顺 3、通达信 2、其余混合源；**换出口即可恢复**（见上一节） |
| failed | 24 | 其中 **9 个是"缺配置"**（见下）、4 个是"盘前还没到 09:25"的时段性失败（开盘后自愈）、5 个 ConnectTimeout（同不可达族） |
| partial | 7 | 源如实标注只取到部分 |
| 超时但可用 | 2 | `us_earnings_8k_dates`（42 秒，SEC 全文检索）、`cboe` 偶发（上游限流后重试） |

**9 个"缺配置"的端点（配置一下就能用，不需要改代码；SEC 一组已于 2026-10-15 晚配置）**：

- **7 个 SEC 端点**需要 `VRA_SEC_CONTACT="真实姓名 邮箱"`（SEC 要求声明真实联系方式，只能用真实信息）。
  加到 `/etc/vibe-research.env` 后重启 API 即可：`SEC 公告 / XBRL / 全文检索 / 财报日` 等整族激活。
  **2026-10-15 晚已配置**（值只在服务器 `/etc/vibe-research.env`，不入仓库）：7 个端点复核全部 ok。
- **2 个问财端点**（`iwencai_search` / `iwencai_query`）需要 `IWENCAI_API_KEY`：Key 免费，但**只能用自己的同花顺账号取** ——
  登录 [问财 SkillHub](https://www.iwencai.com/skillhub) → 点任一技能卡（如「行情数据」）→ 「安装方式 / Agent 用户」→ 复制 `IWENCAI_API_KEY=sk-…` 里的那串。
  拿到后一条命令激活（写入环境文件 + 重启 + 双端点实测）：`sudo bash deploy/apply-iwencai-key.sh`（Key 走 stdin，不进 shell 历史、不出现在 ps）；
  在**中继**上激活加 `--relay`（写 `/etc/vibe-relay.env` 并重启 `vra-fetch-service`）。`--dry-run` 只校验形态、`--write-only` 只写文件、`--verify-only` 事后复核。
  🔴 **路由（2026-10-16 复核，与本文早先的描述相反）**：这两个端点标 `egress: "cn"`，**由上海中继执行取数** ——
  `openapi.iwencai.com` 的 DNS 已变为纯 IPv4（`hwydslt.iwencai.com` → `60.204.3.68`），首尔直连是黑洞（12 秒连接超时）；
  Key 因此配在**中继**的 `/etc/vibe-relay.env`。中继链路**转发 `args`**（页面 / 工具路径的 `--query` 正常工作；
  "境内链路不传 args"那条只适用于**研究运行的批量执行器**，与中继无关）。激活后首尔复核两端点 status=ok。
  ⚠️ 早先那条"首尔 0.8 秒可达、走 IPv6、IPv4 是黑洞"的记录**已过期**（域名换过解析，别再按它排障）；
  6 秒连接超时是那次排障留下的历史值，保留无害。

**新增功能 A：AI 用量记账 + 每日护栏**（`orchestrator/src/usage_guard.ts`，公开站运维能力）

- 每次消耗模型额度的调用落一行到 `.local/usage/ai-usage-<东八区日期>.log`（时间/IP/路由/状态码/耗时）；
  IP 取 nginx 写的 `X-Real-IP`（API 只绑回环，只有本机反代能到，所以这个头在本部署里可信）。
- 每日限额：每 IP 默认 300 次、全局默认 5000 次（`VRA_AI_DAILY_LIMIT_PER_IP` / `VRA_AI_DAILY_LIMIT_TOTAL`，0=不限）；
  超限返回 429 并给出可读原因。计数落在内存、进程重启或跨天时从当天 JSONL 重建 —— **重启不清零额度**。
  本部署 2026-10-31 起在 `/etc/vibe-research.env` 覆盖为每 IP 2000 次、全站 10000 次（原 100/500，放大 20 倍）。
- 访客归属地：`.local/geo/` 下的 DB-IP Lite City + ASN MMDB，`deploy/update-geoip.sh` 每月更新；
  `vra-geoip.timer` 自动执行。归属地只随管理员面板返回，不发给第三方；页面需保留 DB-IP 署名（CC BY 4.0）。
- 查看用量（在仓库目录执行）：

```bash
node -e "const fs=require('fs');const d=new Date(Date.now()+8*3600e3).toISOString().slice(0,10);const f='.local/usage/ai-usage-'+d+'.log';const m={};let n=0;for(const l of fs.readFileSync(f,'utf8').trim().split('\n')){const r=JSON.parse(l);m[r.ip]=(m[r.ip]||0)+1;n++}console.log('合计',n,'次');console.log(Object.entries(m).sort((a,b)=>b[1]-a[1]).slice(0,20).map(([k,v])=>v+' '+k).join('\n'))"
```

**新增功能 B：CBOE 波动率指数（upstream v2.2.0 §6.3 移植，2/11 完成）**

- `cboe_vol_index`：VIX / VIX1D / VIX9D / VIX3M / VIX6M / VIX1Y / VVIX / SKEW / OVX / GVZ 的官方日线
  （---args '{"index":"SKEW"}'，可带 start/end）；实测 VIX 0.4 秒、SKEW 0.2 秒、VVIX 0.3 秒，各 20 条证据。
  VVIX/SKEW/OVX/GVZ 的官方文件只有收盘价（open/high/low 如实为 None）。
- `cboe_vix_term`：VIX 期限结构（各期限最新收盘 + contango/backwardation + 长短端差）；实测 1.2 秒、6 条证据。
- 两者都挂在 CBOE 新域名 `cdn-api.cboe.com` 上（旧域名 307 跳转，见上一轮修复）。
- **v2.2.0 剩余 9 个入口未移植**（FINRA 做空余额 3 个、SEC Form 4 / 13F 2 个、台股 2 层、能源 EIA、
  波动率另 1 项）—— 属能力扩充，按 UPSTREAM.md 的口径单独立项，可继续做。

## 数据缺失修复（2026-10-15，"各种数据缺失"）

诊断：不是缓存问题，是**多个数据源从本机根本取不到**。逐项定位后做了能做的修复，并给每个仍缺的块留下确凿原因。

**已修复**：

| 修复 | 说明 | 效果 |
|---|---|---|
| **交易日历换官方源** `fetch_trade_calendar.py` | 原用 baostock（本机连不上、失败要 2 分 14 秒），改为**深交所官方月历 API**（`szse.cn`，S 级，实测 0.37 秒），baostock 降为备源、契约不变 | 业务日上下文恢复 → 每日复盘「吃上下文」的 6 个块不再连带失败；页面开始出数 |
| **按块超时** `plugin.ts`/`service.ts`/`page_queries.ts` | 新增块级 `timeoutSec`（默认仍 15 秒）：给"慢但确实会出数"的块放宽 —— 策展信源（RSS 聚合）90 秒、两融 40 秒 | 资讯雷达 3/3 块有数（原来策展块被 15 秒砍掉）；每日复盘多出两融 |
| **RSS 并发 8→16** `sources/rss.py` | 40 个外部源并发取，轮次减半 | 同一块耗时下降 |
| **CBOE 域名迁移** `sources/cboe.py` | `cdn.cboe.com` 已 307 跳转到 `cdn-api.cboe.com`，而取数封装不跟随跳转 ⇒ 期权链/报价整类失败；改直连新域名 | `cboe_quote`/`cboe_options` 恢复（实测 123 条证据） |

**当时缺的(2026-10-15 当天已用可达源替换掉 12 个,详见上一节)**:

| 数据 | 上游 | 现状 |
|---|---|---|
| 涨跌分布 / 涨停池 / 跌停池 / 情绪计数 | `push2ex.eastmoney.com` | ✅ 换成腾讯快照 / 同花顺揭秘 |
| 板块资金流 / 成交额榜 / 行业对比 / 人气榜 | `push2` 系 + 新浪 `vip.stock` | ✅ 换成腾讯板块榜 / 全市场快照 |
| 沪深300 估值 | 中证指数官网 | ✅ 换成蛋卷基金估值(口径不同,界面已注明) |
| 商品期货 | 新浪期货(akshare) | ✅ 换成上期所官方逐日行情(工业硅仍缺) |
| 指数中长线 | 腾讯 + 东财 + baostock 三源混合 | ✅ 腾讯 + 新浪 + 交易所官方(冷启动 ~20 秒,块超时已放宽到 60 秒) |
| 炸板池 / 北向资金分时 | push2ex / 同花顺 `data.` | ❌ 仍无替代源(如实记缺口) |
| RSS 的 4 个源(IEEE Spectrum 等) | Cloudflare 反爬 403 | ❌ 换完整浏览器 UA 仍 403 |

这些**只有换出口能解**（国内代理最省，配置级；或迁香港）。给代理后的效果：push2 主源与其新浪备源都会通，
上表前两行整片恢复。

## 当前实测状态（2026-10-14 全部验证通过）

- `https://mive.top/` 200，`http://` 301 跳 HTTPS；证书 Let's Encrypt，2027-01-12 到期、自动续期（certbot.timer 已启用）。
- 真实浏览器打开首页 → 侧栏显示「已接入AI：OpenCode Go(DeepSeek V4.1 Flash / GLM / Kimi 等)」，
  行情数据加载正常；首页对话框发消息能收到模型回复（DeepSeek V4.1 Flash，约 1-3 秒）。
- provider 兼容矩阵（`provider_matrix.ts`，真实 key）：10 项过 9；唯一不过的是服务端 JSON Schema 约束
  （端点对 `response_format: json_schema` 返回 400）⇒ 模板按 `structured_output: "prompt"` 实测记录，
  产品自动把结构化要求写进提示词，产物照常由产品自己的校验把关。
- 数据缓存：注册表给 49 个端点声明了 TTL（300/900 秒），实测同一端点二次取数命中缓存（0.02s，`cached: true`）。


## 架构

```
浏览器 ── HTTPS/HTTP2 ──> nginx (80/443, TLS, 限速, gzip_static)
                      ├── 静态资源(/ 与 /assets/) → 直读 /opt/vibe-research/desktop/dist
                      └── /api/* → vite preview 127.0.0.1:5930 → 编排器 API 127.0.0.1:8765
                                  （vite 反代注入 Bearer token 并把 Origin 归一化为回环地址）
```

- 编排器 API 永远只绑回环，每个请求都要 token（token 由 API 自动生成在 `.local/api.token`，页面进程每次请求现读）。
- `VRA_LAN=1` 只给页面进程开一件事：把浏览器的 `Origin: https://mive.top` 归一化成回环 Origin（API 的跨站防护只接受回环 Origin）。preview 仍只监听 127.0.0.1。
- 不使用 `VRA_REMOTE`（访问口令模式）——那是"发链接给特定人"的场景，与公开使用互斥。

## 目录

- 代码：`/opt/vibe-research`（用户 `ubuntu`）
- 数据：`/opt/vibe-research/.local`（运行记录、报告、知识库、缓存、`api.token`）
- Python：`/opt/vibe-research/.venv`（3.12，由 uv 安装）
- 密钥：`/etc/vibe-research.env`（root:root 600；`OPENCODE_API_KEY`、`VRA_PROVIDER`）
- 服务：`vibe-research-api.service`、`vibe-research-ui.service`
- nginx：`sites-available/mive.top`、`snippets/vibe-research-proxy.conf`、`conf.d/vibe-research-limits.conf`、
  `conf.d/vibe-research-log-format.conf`（访问日志格式，后台面板的延迟分位依赖它）

## 从零重建

```bash
# 1) 系统依赖：nginx / certbot / Node 24 / uv+Python3.12（脚本见仓库外部署记录）
# 2) 同步代码（排除 node_modules/.venv/.local/.mimosa）
rsync -az --exclude '.git' --exclude 'node_modules' --exclude '.venv' --exclude '.local' \
  --exclude 'desktop/dist' --exclude '.mimosa' ./ ubuntu@<host>:/opt/vibe-research/
# 3) 安装依赖 + 构建页面
ssh ubuntu@<host> 'cd /opt/vibe-research && export PATH="$HOME/.local/bin:/usr/local/bin:$PATH" \
  && uv venv --python 3.12 --seed .venv && scripts/setup --skip-doctor && (cd desktop && npm run build)'
# 4) 配置文件（log-format 必须在站点配置之前就位，否则 nginx -t 会报未知日志格式）
sudo cp deploy/nginx/snippets/vibe-research-proxy.conf /etc/nginx/snippets/
sudo cp deploy/nginx/conf.d/vibe-research-limits.conf   /etc/nginx/conf.d/
sudo cp deploy/nginx/conf.d/vibe-research-log-format.conf /etc/nginx/conf.d/
sudo cp deploy/nginx/sites-available/mive.top           /etc/nginx/sites-available/mive.top
sudo ln -sfn /etc/nginx/sites-available/mive.top /etc/nginx/sites-enabled/mive.top
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo cp deploy/systemd/vibe-research-*.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now vibe-research-api vibe-research-ui
# 5) 证书（DNS 必须已指向本机）
sudo certbot --nginx -d mive.top -d www.mive.top --redirect --register-unsafely-without-email
```

## 密钥与环境文件

`/etc/vibe-research.env`（示例结构，**值只能是真实密钥，不要提交进仓库**）：

```
OPENCODE_API_KEY=<OpenCode Go 的 API key>
VRA_PROVIDER=opencode-go
```

- `VRA_PROVIDER=opencode-go` = 后台默认 AI 来源；`providers/opencode-go.json` 声明端点
  `https://opencode.ai/zen/go/v1` 与默认模型 `deepseek-v4.1-flash`。
- 轮换密钥：改这个文件 → `sudo systemctl restart vibe-research-api vibe-research-ui`。
- 页面访问者仍可在「接入 AI」填自己的 key（存本机浏览器），优先级高于服务端默认。

## 常用运维

```bash
sudo systemctl status vibe-research-api vibe-research-ui
sudo journalctl -u vibe-research-api -f          # API 日志
sudo journalctl -u vibe-research-ui  -f          # 页面日志
sudo systemctl restart vibe-research-api vibe-research-ui   # 重启（改代码/密钥后）
sudo certbot renew --dry-run                     # 证书续期演练（自动续期由 systemd timer 负责）
```

### 管理后台数据面板（/admin）

页面：`https://mive.top/admin`（管理员登录后可见；匿名只显示登录提示）。
接口：`GET /api/admin/dashboard?days=7`，服务端另有一道管理员 cookie 闸门，匿名 403，**且 403 不回吐任何 IP**。

数据源与口径：

| 区块 | 来源 | 口径要点 |
|---|---|---|
| 访问 / 访客 / 延迟 | `/var/log/nginx/mive.top.access.log*` | 页面浏览 = 人类 + 非 API + 非静态资源 + **2xx**（3xx 跳转只算页面请求，避免 HTTP→HTTPS / www→主域名被重复算成访问）；页面请求含 4xx/5xx；UV 按看过页面的 IP 去重；机器人按 UA 识别、单列；延迟只取成功 API 的 `$request_time` 分位，没有成功耗时样本时显示 "—" 而不是 0 ms |
| AI 用量 / 额度 | `.local/usage/ai-usage-YYYY-MM-DD.log` | 被护栏拒绝（429）只留痕、不计调用；分位只用成功调用；使用者是独立 IP 近似 |
| 研究运行 | `.local/runs/*/manifest.json` | 完成率、时长分位只算已结束且非未来的运行；阶段失败率按阶段汇总 |
| 内容 / 台账 | `.local/knowledge`、`reports`、`runs` 等 | 5 分钟缓存（全量 walk 约 10 万文件），面板显示缓存状态与扫描耗时 |
| 服务器 | 本机 `os` / `statfs` / `process.memoryUsage()` | 内存按 `MemAvailable`；磁盘区分保留块；含 inode 与 API 进程 RSS |

- **访问日志格式**：`conf.d/vibe-research-log-format.conf` 定义 `vra_combined`（combined + `$request_time` +
  `$upstream_response_time`），站点配置里 `access_log /var/log/nginx/mive.top.access.log vra_combined;` 显式启用。
  不装这个文件，面板仍能看流量，但延迟分位会是 "—" 且数据质量提示"耗时字段覆盖不足"。
- **必须用独立日志文件**：同一台 nginx 还托管 `lhai.work` 等站点，共享 `access.log` 混着它们的页面与 API。
  旧格式没有 `$host` 字段，事后无法拆分——2026-10-31 线上实测，热门页面第一页出现过 `lhai.work` 的
  `/wp-admin/install.php`（200）。所以本站单独写 `mive.top.access.log`；面板只读这个文件及其轮转件。
  切换当天窗口总量会从小数开始，数据质量的「起始」字段会如实给出日志覆盖起点。
  默认 nginx logrotate 的 `*.log` 规则会一起轮转该文件，无需额外配置。
- **读日志权限**：API 以 `ubuntu` 运行，而 nginx 日志是 `www-data:adm 0640`。把运行用户加入 `adm` 组并重启 API：
  ```bash
  sudo usermod -aG adm ubuntu
  sudo systemctl restart vibe-research-api
  sudo -u ubuntu head -1 /var/log/nginx/mive.top.access.log   # 能读才算配好
  ```
  读不到时面板会把访问区块标成不可用，而不是显示成"今天没人访问"。
- **日期与窗口**：按东八区（UTC+08:00）切日，不是 UTC；`days` 上限 30。昨日同期与上一窗口用于对比。
- **自动刷新**：页面默认 60 秒静默刷新一次；右上角可暂停，或手动点「刷新」。范围可选今天 / 7 / 14 / 30 天。
- **隐私**：完整 IP、来源、AI 用量只对管理员显示；页面不缓存数据到 localStorage。

## 已知边界

- 页面无登录：任何人可用（这是需求），成本风险靠 nginx 对烧额度的写接口限速（**60 次/分/IP + 突发 20**，
  2026-10-14 按部署方反馈从 30r/m + burst 10 翻倍；见 `conf.d/vibe-research-limits.conf` 与站点配置里的 `burst=`）+ 端点侧额度上限控制。
- 数据缓存：注册表按端点声明 TTL（见上），命中时不重复打上游；研究运行、报告、知识库都落盘在 `.local`，重启不丢。
- 本分支对上游的五处改造（`git diff` 可查）：
  1. provider 模板新增 `extra_headers` 支持（opencode 端点要求 `x-opencode-session` 路由头，`{session}` 占位符按会话稳定生成）；
  2. `providers/opencode-go.json` 新增（端点 + 默认模型 + 实测记录）；
  3. UI 在「本浏览器未配置 AI」时回退到**服务端默认来源**并在侧栏如实显示（`useServerAi` + `aiConnection`；
     对应棘轮测试 `llm_wiring.test.ts` 已按新口径更新并注明原因）；
  4. 侧栏页脚去掉三个外链（品牌站 / 作者社交 / GitHub），只保留「收起/展开侧栏」功能按钮（`Layout.tsx`）；
  5. **页面拦 AI 入口的判据统一到 `useAiReady()`**（`hooks/useAiReady.ts` → `lib/aiConnection.ts` 的 `aiAvailability`）：
     本机选的模型**或**服务端默认来源都算"能用"；`broken` / `unavailable` 不算"没配"（后端 `requestRuntime`
     对这两种也直接报错、不回落到默认）；"还没问到 `/product`"既不判没配也不判能用 —— 自动动作等它落地，
     用户手动点击照发，真没配时由后端给可行动的错误。起因（2026-10-15 线上实测）：资讯雷达的
     「今日要点／标题翻译」与每日复盘只判了本机 `localStorage`（`hasLlm()`），公开部署上恒判"没配"，
     三个入口都被自家的判断挡住，而后端 `/chat` 不带 llm 字段照样答得出来。
     ⇒ 新页面/新入口拦 AI 之前一律用 `useAiReady().blocked`，别再写 `hasLlm()`。
     对话入口（首页主对话 / 底部控制台 / 浮动面板）原先各自手抄一份同样的判定，也已收回来；**顺带修掉它们的反向错**：
     手抄那份把 `broken`／`unavailable` 当"能用"，用户打完字才吃到后端报错。判据从此只有一处。
     服务端同一模式也修了（`orchestrator/src/service.ts`、`task_service.ts`）：**direct 模式未带请求级配置时按后台默认来源执行** ——
     原先直接报"普通对话需要已选择的 AI 配置"，而路由指纹本来就把"没传 llm"算成后台默认，自相矛盾；
     默认来源是订阅 Agent 时明确报错并给出路（自带配置或改用 agent），不静默把 direct 换成 agent。

