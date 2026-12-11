# mive.top 全站全面审查 · 第二轮（2026-10-27）

审查人：Qoder（应用户要求"对网页进行全面审核，包括但不仅限于 美观、性能、缺陷、内容等多方面"）
授权：站点所有者忠伟本人（自有站点）
账本：`audit-round2/out/findings.jsonl`（site-audit 48 项，round 1，`ledger verify` 退出码 2 = 有未跑项，见 §8）
证据目录：`audit-round2/perf/*.json`（浏览器五轮实测）、`audit-round2/shots/`（86 张截图）、`audit-round2/out/report-1.md`（工具原始报告）
快照：审查对象为 2026-10-27 00:33 从 vra 打包的线上副本（sha256 `3c198c13…ffb17b5`），与 nginx 实际伺服的 dist 同源。

---

## 0. 一句话结论

站点骨架（安全头、鉴权、限流、缓存策略、服务端耗时）是健康的：**服务端 TTFB 13ms、20 个 SPA 路由 0 控制台错误 0 CSP 违规、无第三方请求、删除类接口对匿名访客全部 403**。问题集中在三处：① 我昨天交付的两个"已生效"功能其实被 CSP 拦掉从未运行（雷达自动刷新、新闻页进度条/目录高亮）；② 昨天静态站亮→暗转换漏了一批颜色，暗底上残留亮色主题的深字（最低 1.5:1，147 处）；③ 移动端与传输层还有一批可量化的短板（静态站 8.5px 字、首屏 JS 未用 brotli 预压、/global-news/ 目录 404）。①②及 nginx 三项已在本轮修复并复验，其余列为建议。

---

## 1. 缺陷（按严重度）

### P1 — 已修并复验

**D1 内联脚本被 CSP 拦下，两个功能从未生效。**
站点 CSP 为 `script-src 'self'`（无 unsafe-inline、无哈希），而 `/radar/latest.html` 的 60 秒自动刷新脚本与 `/global-news/*.html`（6 个页面）的进度条/回到顶部/目录高亮脚本都是内联 `<script>`。真实浏览器实测每页 1 条 `script-src-elem | blocked=inline`。即：昨天汇报"雷达会自动刷新"与新闻页交互，对访客而言从未工作。
修复：改为同源外链（`/radar/auto-refresh.js`、`/global-news/news-ui.js`），生成器（`html_report.py`、`render_html.py`）与发布器（`server/publish.py`、`publish_mive.py`）同步改，已发布的 24 个 HTML 就地替换；新闻脚本同时改为自动识别真实滚动容器（旧实现读 `documentElement.scrollTop`，而本页正文在内部容器滚动，即使不被 CSP 拦也永远为 0）。
复验：CSP 违规 0；滚轮手势滚动 1200px 后进度条 10.64%、回到顶部按钮出现；`scrollTo 4000` → 35.48%；目录高亮 active=1。

**D2（安全侧 P1 观察，未改）`POST /api/update` 对匿名访客可写。**
代码注释声明这是 2026-10-16 的有意设计（"动作无破坏性"），但 `disable / skip` 会持久改写 `update.json`，等于陌生人可以关掉你的版本提示。实测：无 cookie `POST {"action":"check"}` → 200 并回显部署细节（版本、install=source、env 标志）；无 cookie `POST {"action":"enable"}`（当前值等价写回，不改变状态）→ 200，证明写路径开放。
建议：`check` 保持公开，`disable/enable/skip` 加 `opDeny()` 门（与 `/api/notify/clear` 一致，后者实测匿名 403）。

### P2 — 已修并复验

**D3 `/global-news/` 目录 URL 返回 404。**
`location /` 的 `try_files $uri =404` 不服务目录索引，磁盘上 `dist/global-news/index.html` 存在但 `/global-news/` 404（同时这些页面落在通用 location，没有 Cache-Control，浏览器按启发式缓存会看到旧闻）。
修复：新增 `location ^~ /global-news/ { index index.html; try_files $uri $uri/ =404; Cache-Control no-cache; }`。复验：200 + `no-cache`。

**D4 暗底残留亮色文字（昨天转换的回归）。**
实测最低对比：新闻页 `.ov p`/`.brief` 正文 `#3b362f` 对暗底 **1.51:1 ×147 处**、`.tag` `#8c3a2b` 2.44:1 ×106、首页 `.hl` 1.6:1；雷达涨/跌/平 `#1e7d3c/#c0392b/#5f6368` 3.49/3.32/2.99:1 ×48；四站 `--faint #7d838e` 对 panel2 4.39:1。
修复：按色值清扫（新闻→`#cfd3da/#ff9d76/#f2a0a1…`，雷达→统一色板 `#1fb86e/#f2494b/#8b929c`、`.muted-cell`/footer `#6b7385→#9aa2ae`，`--faint→#949aa4`，新闻首页 `.new` 徽标改深字），生成器与线上文件同改。复验（真实浏览器逐元素算对比度）：雷达/新闻首页/新闻正文/收盘复盘/A股盘中 **低对比元素全部 0**。

**D5 陈旧预压缩件 = 访客看到旧页面（本轮我自己踩了一次）。**
给 dist 加了 brotli 预压后，就地改 HTML 只重压了 `.gz` 没重压 `.br`，Chrome 优先取 br → 拿到改动前的旧 CSS（curl 只测 gzip 时完全看不出来）。这是既有"stale gzip"陷阱的 brotli 版本。
修复：全量重压；`publish_mive.py` 发布后自动调用 `deploy/precompress.mjs` 重压；把"改 HTML 必须重压 .gz+.br 并 reload"写进发布链路而不是靠人记。

**D6 移动端整页横向平移。**
`/close-review/2026-10-26.html` 文档宽 656px（视口 390，指数表未包滚动容器）、`/radar/latest.html` 420px。修复：表格统一包 `.tw{overflow-x:auto}`。复验：两页 docSW=390。
（A股盘中页我试过加移动端字号下限，结果表格变宽反而整页横移 47px，已回滚，见 O1。）

### P2 — 未修，建议

**D7 首屏传输仍可按 15% 再省，且动态 brotli 在烧 CPU。**
实测 `Accept-Encoding: br` 现在直出 `.br`：入口 JS 139,743B（gzip 165,263B，identity 503,468B）。但 EChart 懒加载块 626KB（br 约 177KB）仍在首屏路由被部分页面拉取；建议对 `/daily-review` 等重图表页做路由级预取降级或拆分。

**D8 匿名可触发烧额度的写接口与 25MB 上传。**
`POST /api/research`、`/api/reports` 对访客开放（产品本意），已有 nginx 60r/m + 每 IP 每日 300 次 + 全局 5000 次/日 + 资料库总容量上限兜底。建议把全局日上限按你的额度实际值收紧，并给 `/api/reports` 加每 IP 累计配额。

### P3 — 记录在案

- `watchlist`/`my-stocks` 的「移除」列表头左对齐、单元格右对齐（桌面 1 处、移动同）。
- 顶栏按钮 24×24 / 28×28、访客 chip 22×26，低于 32px 建议值；我上轮的 32px 修补只覆盖了 `main` 内，顶栏在作用域外。
- 登录后固定跳 `/`，不回原页面（访客在 /inbox 点登录，回来要再点一次）。
- SPA 默认亮色、四个静态站恒暗：从侧边栏点"全球新闻/A股盘中/美股雷达"会亮→暗跳变。同源 localStorage 可共享主题偏好，建议静态页读取 SPA 的 theme 键、缺省暗。
- 无打印样式（A11Y-2）；CSP `style-src 'unsafe-inline'` 属必要豁免但没在文档写明原因（HDR-4）。
- sitemap 只列 SPA 路由：四个静态站与 global-news 7 个页面不在内；也无 RSS（BLD-6）。global-news 归档页既无 canonical 也未 noindex（BLD-2/SEO-1，21 处）。
- 语料排版漂移：日期形态 45/8 混用、引号 24/144 混用、永久归档里 4 处相对日期（CTX-4）；global-news 外链带 5 个 utm 类追踪参数（LNK-1）。
- CI：2 个工作流 5 处加固缺口（3 个第三方 action 钉在可变标签 `@v4`）（CI-1）；15 个文件 20+ 处非空断言（CI-2）。
- **更正（10-27 提交代码时发现）**：仓库一直有 `.gitignore`（10-24 建，含 `.local/`、`dist/`、`*.bak-*`、`backups/`）。本轮审查快照是我按路径清单打的 tar，**漏了点文件**，所以「无 .gitignore」是我自己造成的误报。本轮只追加了生成物规则：`/radar/`、`/global-news/` 与 `news-desk|us-market-radar` 下的 data/reports/archive、`._*`。
- 14 个被跟踪文件含发布机绝对路径（PIPE-5）；3 个改写仓库的脚本没有 `--dry-run`（PIPE-3）。
- PIPE-2（递归强删）经人工复核**已缓解**：`runDirOf → assertRunId(RUN_ID_RE=^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$) → safePath`，`../` 进不来；ingest 的目标是 `dataRoot/import/<日期>-<随机hex>`。工具的红线在此为机械误报，证据见 `service.ts:864,115`、`config.ts:30`。
- PIPE-6（HEAD ≠ origin）为**预期**：origin 是上游公开仓库，线上跑的是 `deploy/mive-top-baseline` 分支；审查快照即 nginx 伺服的 dist，不存在"审了过期副本"。

---

## 2. 安全实测（本轮亲手打的请求）

| 项 | 结果 |
| --- | --- |
| 安全头（HSTS/nosniff/XFO/COOP/COEP/Referrer/Permissions/CSP） | 5 类端点齐备一致（HDR-1/2/3 pass） |
| 匿名 `DELETE /api/runs/x` | 403 operator_only |
| 匿名 `POST /api/notify/clear` | 403 operator_only |
| 匿名 `POST /api/update {"action":"enable"}` | **200（见 D2）** |
| 登录爆破 | 5×401 后第 6 次 429，锁定期内正确密码也拒（fail-closed）；IP 取自 nginx 写的 `X-Real-IP`，不可由客户端伪造 |
| q-admin 控制台 | 无 token 401、假 token 401、未知子路径 401；HTML 壳不内嵌令牌 |
| Server 头 | 主 443 块原本就 off；**80/www 重定向曾回显 `nginx/1.28.3 (Ubuntu)`**（http 级 `server_tokens build`）→ 已改 http 级 off，复验 `Server: nginx` |
| 第三方请求 | 0（LIVE-1 pass） |
| TLS 可用性 | 20 次连续请求 0 失败；本轮共观察到 2 次跨境链路 SSL_ERROR_SYSCALL 单次抖动，重试即恢复（本地代理路径已知毛刺，非服务端） |

---

## 3. 性能实测

服务端（vra 回环，无跨境）：所有路由 TTFB **13ms**。用户视角（本机经跨境链路）：HTML 0.66–1.78s，方差来自链路。

| 场景 | 传输 | 最慢请求 |
| --- | --- | --- |
| 首页冷缓存 | 229KB / 15 请求，load 1495ms | `/api/fetch` 1245ms |
| 每日复盘冷缓存 | 590KB / 26 请求，load 976ms | `/api/product`、`/api/ledger` 各 942ms |
| 首页热缓存 | 11KB，load 413ms | `/api/fetch` 979ms |
| 入口 JS（br 直出，修复后） | 139,743B | — |
| 入口 JS（gzip） | 165,263B | — |
| 入口 JS（identity） | 503,468B | — |

结论：瓶颈是**跨境链路 + 首屏数据接口**（/api/fetch、/api/product 0.9–1.2s），不是服务器。CDN/边缘缓存仍是最大单项收益（需你的 CDN 凭据，上轮已列）。brotli 预压已上线（`deploy/precompress.mjs`，构建脚本自动调用）：全 dist 64 文件 gz 0.74MB / br 0.62MB。

---

## 4. 美观与一致性

- 四个静态站主题令牌一致（bg `#0e0f11`、accent `#ff5a1f`、涨 `#f2494b`/跌 `#1fb86e`），雷达保留美股语义；本轮把残留亮色清完后，暗底对比全部 ≥4.5（雷达剩 7 处时间戳灰，见 O2）。
- SPA 与静态站的**主题跳变**（亮→暗）是现存最明显的体验割裂，建议方案见 D-P3 列表。
- 密度：首页/复盘/资讯/提醒/日历均无死白（滚动容器 deadWhite=0）；`research/backtest/candidates` 空态页可见文本仅 543–658 字、整屏淡色空面板，是"零死白"标准下最弱的三页（上轮已列，未改）。
- 重复路由：`/stock-data`≡`/research`、`/portfolio`≡`/my-stocks`（h1 与字数完全相同），均 200 可索引且无 canonical → 建议 301 或加 canonical。
- global-news 编辑感最强（衬线大标题、分栏），但移动端 10.5px 标签 ×160 与目录条无滚动提示。

## 5. 移动端（390×844 实测）

- 横向：SPA 宽表都在 `.overflow-x-auto.scroll-hint` 内并带"左右滑动"提示；静态站宽表本轮已可滚但**没有提示文案**（同类组件不同管线，建议补齐）。
- 字号：SPA 已 ≥11px；静态站仍有 8.5–10.5px（A股盘中 9px×22、8.5px×4；新闻 10.5px×160）。直接加全局下限会把表格撑出横向平移（实测 +47px 后回滚），正确做法是先给表格滚动容器再提字号 → 见 O1。
- 点击目标：顶栏 24–28px（全站各页 4–8 个）；新闻页 64 个 <32px 交互元素。
- 登录页、日历、提醒在移动端布局正常，无溢出。

## 6. 内容与数据质量

- 数据新鲜度标注诚实：雷达 VIX 明示"前收，非盘中 · 2026-10-23"、美债 10Y 带日期；收盘复盘 `session_phase: pre_open` 时显示上一交易日并注明原因。**未发现把旧数据当实时展示的情况。**
- A股盘中：10-26 缺 14:30 一档（14:00 档实际 14:01 产出）；与当天 14:40 crontab 被重写的时间点吻合，现行 crontab 已含 `30 14 * * 1-5`，判为一次性历史缺口。早间日志已不在（保留 5 天 + 当日入口曾不同），无法进一步定位 → 待观察。
- A股盘中每份盘中报告常态"数据完整性 5/8 · 2 项降级"，原因固定为"东财板块全部镜像失败 RemoteDisconnected，降级新浪"——降级有标注（好），但已常态化（建议给东财镜像加轮换/重试或换源）。
- 盘前简报：crontab 有 `15 9 * * 1-5 premarket`、status.json 与首页文案都宣传"盘前/盘中/午盘/收盘四个时段"，但**历史上 0 份盘前产物**（该 cron 条目是 10-26 14:40 才装入，首跑为明日 09:15）→ 待观察；若明日仍无产物即为"文案承诺 > 实际能力"的内容缺陷。
- 权限文案与行为一致：访客见"访客只读 · 管理员登录后可清空"，无清空按钮；登录后 chip 变"管理员"、出现"清空"（真实 UI 全流程实测）。

## 7. 运维与可诊断性

- 上海机日志仅保留 5 天且当日早间文件缺失，导致 14:30 缺口无法回溯；建议日志保留 14 天 + 每档一行结构化结果（slot/day/rc/完整性）。
- `server-run.sh` 的 flock 跳过会写日志但无告警；建议跳过/失败接 vra-alert。
- 磁盘/内存/负载健康（38% / 2.5G 可用 / load 0.2）；swap 用 427MB，可观察。

## 8. 账本未跑项（19 项，不等于通过）

replay 类（BLD-1/3、SEC-6/7、CI-2 部分）：快照无 node_modules、根目录无 package.json → 解锁需在副本里 `npm ci`（约 3–5 分钟 + 网络）。
INJ-1/2/3：工具找不到"渲染器"入口 → 解锁：`--renderer` 指向 `news-desk/scripts/render_html.py` 等 Python 生成器（工具当前只认 JS 渲染器，Python 生成器需适配或人工等价审查；本轮已人工审查转义：生成器对正文走 `escape()`，实测 0 内联事件、0 `javascript:` 链接）。
SEC-1/4/5：仓库没有凭据扫描器/门禁脚本 → 解锁：加一个 `scripts/scan-secrets.sh` 并挂进 CI。
SEC-3 — **误报**：快照漏打包 `.gitignore`，仓库实际有（见 §1 P3 更正）。
CI-3/4：无测试目录；分支保护未查（需你的 gh 登录态访问 origin，未替你出网）。
SEO-2/LNK-2/DOC-2/LIVE-3：无 JSON-LD；外链存活探测未授权开启；DOC-2 缺能力；LIVE-3 需上一轮基准（本轮已存，下轮可比对边缘改写）。

## 9. 本轮已改清单（均可回滚）

vra：`us-market-radar/scripts/html_report.py`、`us-market-radar/server/publish.py`、`news-desk/scripts/{render_html.py,publish_mive.py}`、`/opt/close-review/gen.py`、`deploy/{precompress.mjs(新),build-frontend.sh}`、`/etc/nginx/sites-available/mive.top`、`/etc/nginx/nginx.conf`；线上 HTML：radar 1+17、global-news 7×2 目录、close-review 3、astock 21；新增 `radar/auto-refresh.js`、`global-news/news-ui.js`（dist+备份目录）。
sh：`ashare-monitor/scripts/html_report.py`（字号下限，随后按回滚口径保留非 important 版本）。
每处改动均有 `*.bak-csp-011125 / *.bak-vis-011816 / *.bak-v3-* / *.bak-v4-* / *.bak-v5-* / *.bak-v6-* / *.bak-gn-* / *.bak-tokens-* / *.bak-br-*` 备份；回滚 = 用备份覆盖 + `gzip -9 -k -f` + `systemctl reload nginx`。
副作用说明：为做权限全流程实测，你的 Chrome 当前处于**管理员已登录**态（原本为访客）。

## 10. 待观察 / 建议优先级

- ~~O1~~ 已修（见 §12）：宽表进滚动容器后字号下限提到 11px，移动端整页不再横移。
- ~~O2~~ 已修并复验（见 D4）。
- O3（P2）明日 09:15 验证盘前简报首跑；09:45 后核对 14:30 型缺口是否再现。
- O4（P2）`/api/update` 写动作加运维门（D2）。
- O5（P3）CI action 钉 SHA；静态站宽表加滑动提示；重复路由 301/canonical；sitemap 补静态站；登录回跳原页；顶栏点击目标 ≥32px；SPA/静态主题联动。
- O6（P2）CDN/边缘缓存（需凭据）仍是首屏最大单项收益。

## 11. 追加需求：/global-news/ 明暗双主题（同日落地）

按你的要求：**明色 = 改版前的纸感配色（默认）**，**暗色 = 现行配色**，页面内可切换。

- 实现：`html[data-theme="light"]` 覆盖块（只覆盖明色路径，暗色样式保持字节级不变）+ 头部一枚「◑ 明色/暗色」按钮 + 同源外链 `news-theme.js`（放 `<head>` 同步执行，避免首屏闪一下；CSP `script-src 'self'` 下合规）。
- 行为实测：首次访问明色（`rgb(247,244,238)`，accent `#a8342a`）→ 点一次切暗色（`rgb(14,15,17)`，accent `#ff5a1f`）→ 按钮文案/aria 同步 → 刷新后保持暗色（`localStorage['news-theme']`）→ 移动端同样正常；另支持 `?theme=dark|light` 直链。
- 覆盖率：文章页 7 × 2 目录 + 生成器 2 个（`render_html.py`、`publish_mive.py`），后续新刊自动带；每次发布后自动重压 `.gz/.br`。
- 对比度：明/暗两主题逐元素扫描均 **0 处 <4.5:1**。**一处有意偏离原配色**：原版次要文字 `--faint #8b8274` / `--muted #726c61` 在纸底上只有 3.45:1，明色下压到 `#6f685c` / `#6b655a`（5.0:1 以上），观感几乎无差。
- 备份：`*.bak-theme2-* / *.bak-theme3-* / *.bak-theme4-*`；回滚 = 备份覆盖 + `gzip -9 -k -f` + `systemctl reload nginx`。

## 12. 追加需求：A股盘中移动端字号（同日落地）

按你的要求「给表格加滚动容器再提下限」执行，顺序与你指定的完全一致。

1. **先加容器**：生成器里 7 张 `<table>` 全部包进 `.tw{overflow-x:auto;min-width:0}`；`.table-wrap` 与 `.grid-2/.grid-3` 子项补 `min-width:0`，让宽表在栅格里滚动而不是把栅格撑宽。
2. **再提下限**：`@media(max-width:640px)` 内 `font-size:max(11px,1em) !important`；桌面把仅剩的两处小字（`.chip` 10px、公告代码 10.5px）也提到 11px。
3. **涨跌分布图**：SVG 的 `font-size` 是「用户单位」，会随 viewBox 缩放——手机 328/560≈0.59 时 9 单位只渲染 5.4px。改为按断点给用户单位：桌面 12（渲染 ≈15.5px）、手机 19（渲染 ≈11.2px），并把左侧/底部留白从 42 加到 56/44，避免纵轴刻度与 -38° 类目标签被裁。图现在整幅放进 390px 宽度，不需要横向滚动。
4. **长串换行**：数据质量里的「来源 push2delay.eastmoney.com…」带 `white-space:nowrap`，实测把整页撑到 437px；窄屏允许换行 + `overflow-wrap:anywhere`，页面回到 390。
5. **顺手修的数据格式**：隔夜外盘表里国内期货的时间原本是裸 `150000`（外盘是 `15:09:58`），渲染层统一成 `HH:MM:SS`，同一列不再混两种形态。

**复验（真实 Chrome）**：390×844 下 `documentElement.scrollWidth` = 390（修复前 437），HTML 文本 <11px 的元素 **0 个**，图内标签渲染 **11.2px**，7 张表全部在滚动容器内；1440 桌面宽度未变（1458），图表标签 ≈15.5px，无 <11px 文本；`/astock/` 首页与盘中页同样 390 / 0 小字。

**一处必须交代的事故**：我 01:19 给生成器加字号下限时把 `!important` 写进了 f-string 的 `{}` 里，Python 直接语法错误——**上海机的 A股生成器从那时起就无法 import**，今早 09:30 的定时任务会失败（当天尚未跑过，所以线上没有出现断档）。本轮已修正花括号并 `import run,publish,html_report` 全链验证通过；`html_report.py.bak-mobile-20261027-081904` 可回滚。

**表格滚动实测（390×844，真实触摸手势）**

| 表 | 内容宽 / 容器宽 | 可滚 | 说明 |
| --- | --- | --- | --- |
| 指数与量能（8 列） | 684 / 328 | 356px | 主要滚动场景：收盘/涨跌幅/开盘/高低/成交额/MA20 偏离/位置 |
| 板块·概念 领涨/领跌（4 张） | 316–356 / 302 | 14–54px | 只为最后「领涨」列多出一点 |
| 未来一周解禁（5 列） | 477 / 328 | 149px | 类型列文案长 |
| 隔夜外盘（4 列） | 328 / 328 | 0 | 本来就放得下 |

整页 `documentElement.scrollWidth` 全程 390（滚动只发生在表格容器内）；`Input.synthesizeScrollGesture` 触摸左滑 260px 后表格 `scrollLeft` = 261/356，页面 `scrollLeft` = 0。

**查看效果时发现并修掉的一处回退**：上一轮把字号提到 11px 后，8 列表把数字折成三行（`3,6` / `97,` / `52`），因为单元格允许换行而表宽只到 472。已改「单元格一律 nowrap」，让表按内容展开（684）交给容器横滚；表格因此变宽但读数完整。这是「加容器 + 提字号」必须配套的第三步，漏了就等于没修好。

---
按机密材料保管：账本与本报告含部署路径、接口形态与令牌文件名，勿外发。
