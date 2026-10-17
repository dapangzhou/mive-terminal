# 数据层中继（上海 ⇄ 首尔，经新加坡）

**背景**：2026-10-15 实测确认——首尔与上海**双向全端口不通**（首尔→上海、上海→首尔全部超时），
而两地都能连新加坡（`${SG_RELAY_HOST}`）。上海能取到首尔取不到的境内源（东财 push2/push2ex、同花顺、
新浪股票子域、交易所官方），因此在上海部署取数层、经新加坡中继把结果回给首尔。

```
首尔:8766 ──ssh(-L, ProxyJump)──> 新加坡:8766 ──ssh(-L)──> 上海:8767 ──socat──> 上海:8766
                                                                              （取数服务）
```

- 三段都是**出站**连接，不需要任何一侧开放入站（上海安全组未动）。
- 端口口径：隧道远端落在上海的 8767（不是 8766——8766 是取数服务自己监听的端口，
  用 ssh -R 直接映射 8766 会撞端口；用 socat 桥 8767→8766 规避）。
- 用 `-L` 而不是 `-R`：监听端确实落在本机，避免"监听端其实绑在被连方"的口径混淆。

## 组件

| 文件 | 部署位置 | 作用 |
|---|---|---|
| `fetch_service.py` | 上海 `/opt/vibe-research/deploy/relay/` | 取数执行服务：`POST /fetch {"script","symbol","args"}` → 跑 registry 取数器并回信封；`GET /health`；Bearer token 鉴权；只绑 127.0.0.1 |
| `vra-fetch-service.service` | 上海 systemd | 常驻取数服务（单线程 fork 模型，每次请求独立进程） |
| `shanghai-bridge.service` | 上海 systemd | `socat` 把 127.0.0.1:8767 桥到取数服务 8766 |
| `relay-tunnel.service` | 新加坡 systemd | `ssh -L 127.0.0.1:8766:127.0.0.1:8767 shanghai-relay`（出站到上海） |
| `vra-data-tunnel.service` | 首尔 systemd | `ssh -L 127.0.0.1:8766:127.0.0.1:8766 sg-relay`（出站到新加坡） |
| `ssh/config-sg` | 新加坡 `/root/.ssh/config` | 新加坡侧 ssh 别名（`shanghai-relay` / `seoul-via-relay`） |
| `ssh/config-seoul` | 首尔 `~/.ssh/config` | 首尔侧 ssh 别名（`sg-relay` / `shanghai-via-sg`） |
| `verify-relay.sh` | 首尔 `/tmp` 或仓库 | 批量验证：把缺口端点经中继跑一遍 |

三台机器共用一对密钥（首尔侧 `~/.ssh/relay-key`、新加坡 `/root/.ssh/shanghai-key`、
上海 `~/.ssh/seoul-key` 为同一私钥），公钥分别落在对方的 `authorized_keys`。

## 验证结果（2026-10-15 实测）

首尔 `127.0.0.1:8766/fetch`：

| 端点 | 首尔直连 | 经中继到上海 |
|---|---|---|
| `em_zb_pool` 炸板池（完整交易日） | ConnectTimeout，0 证据 | **partial，97 条证据，主源 eastmoney** |
| `em_zt_pool` 涨停池（当日） | 快退腾讯快照 | **partial，65 条，主源升级为同花顺 ths_zx** |
| `em_yzt_pool` 昨日涨停（当日） | 同上 | **partial，79 条，ths_zx+tencent** |
| `em_dt_pool` 跌停池（当日） | 同上 | partial，27 条，tencent_rank |
| `em_hot_concept` / `em_top10_holders` / `em_dragon_tiger_history` | 部分可用 | ok（6 / 61 / 11 条） |
| `cninfo_announcements` | cninfo 不可达 | **ok，30 条，主源 cninfo** |
| `st_stock_list` | 22 秒失败 | partial，31 条 |
| `em_fund_flow_120d` / `em_fund_flow_minute` / `em_global_fund_flow` / `em_market_list` / `em_stock_info` | 不可达 | 仍失败：`RemoteDisconnected`（`push2*` 系对数据中心 IP 直接断连，属源侧策略；2026-10-15 晚中继侧复核同样被拒） |
| `sse_e_interaction` | 超时 | 仍超时（`sns.sseinfo.com` 从上海也慢/不通，属源侧问题） |
| `exchange_announcements` / `exchange_dragon_tiger` / `margin_backup` | 不可达 | 仍失败：`RemoteDisconnected`（交易所对数据中心 IP 直接断连；2026-10-15 晚中继侧复核同样被拒） |
| 历史日期池子（如 `--args {"date":"20261014"}`） | 不可达 | 仍失败，但原因是**口径**：腾讯快照只有当日，历史快照取不到 → 属已知限制，不是中继问题 |

首次全量健康扫描（上海本机）：**124 ok / 29 failed / 16 partial / 1 timeout**（合计 170）。
29 个 failed 里 9 个是"缺配置"（7 个 SEC 端点缺 `VRA_SEC_CONTACT`、2 个问财缺 `IWENCAI_API_KEY`）、
8 个是雅虎限流（429，稍后重试可恢复）、其余是外部源本身问题。

> ⚠️ **扫描口径**：`datasources/health.py` 直接 spawn 取数器，是本机**直连**的口径 —— 它不认识 `egress` 路由，
> 所以标了 `egress: "cn"` 的端点在这里的失败**不代表线上失败**（生产上由中继在境内取数）。
> 判断某端点线上是否可用，要打本机 API（`deploy/diagnostics/endpoint-timings.py`）或按端点直连中继探针。

## 运维

```bash
# 首尔侧查链路
systemctl status vra-data-tunnel          # 首尔 → 新加坡
ssh shanghai-via-sg systemctl status relay-tunnel   # 新加坡 → 上海(经 ProxyJump)
ssh shanghai-via-sg ssh shanghai-relay systemctl status vra-fetch-service shanghai-bridge

# 取数服务 token(上海,root 600)
ssh shanghai-via-sg cat /opt/vibe-research/.local/fetch_service.token

# 冒烟测试(首尔)
TOKEN=$(ssh shanghai-via-sg cat /opt/vibe-research/.local/fetch_service.token)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8766/health
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"script":"em_zb_pool","args":{"date":"20261014"}}' http://127.0.0.1:8766/fetch

# 批量验证
bash deploy/relay/relay_verify.sh
```

## 接入编排器（2026-10-15 完成，默认未启用）

首尔编排器已内置**远程取数执行器** `orchestrator/src/remote_fetch.ts`，由 `run.ts` 经
`makeFetchExecutor()` 选择；默认仍是本地取数，**不改环境变量时行为完全不变**。

| 环境变量 | 取值 | 含义 |
|---|---|---|
| `VRA_DATA_LAYER` | `local`(默认) / `remote` / `shadow` | 取数在哪跑 |
| `VRA_FETCH_SERVICE_URL` | 如 `http://127.0.0.1:8766` | 境内取数服务地址(经中继) |
| `VRA_FETCH_SERVICE_TOKEN` | 上海 `.local/fetch_service.token` 内容 | 服务鉴权 |

- `remote`：研究运行的取数全部委托上海；信封、`raw/` 原样落回本地 run 目录，
  账本条目形状与 `runFetchScripts` 完全一致（exit_code 由 status 反推：ok→0 / partial→2 / 其它→3）。
- `shadow`：本地照常跑（主账不变），再经上海跑一遍进 `.shadow-remote/`，
  逐端点记录差异事件 `fetch.shadow_compare`。
- 缺配置 / URL 非法时自动回退本地并打日志，不会让运行挂掉。

**实测（2026-10-15）**：
- 端到端：经中继执行 `em_zb_pool`(21 条证据) + `fetch_quote`(10 条)，信封与 raw 全部落盘，
  raw 的 sha256 与账本一致（证据链复算要求）。
- 影子对比：`em_zb_pool` / `em_zt_pool` 本地 failed → 上海 partial（+21 / +63 条证据，
  主源 eastmoney / ths_zx+tencent）；`fetch_quote` 零差异（两地都能取，回归安全）。
- 编排器全量测试：1271 项 0 失败；Core 纯净度（行业词 0）通过。

**启用方式**（首尔，改完要重启 API）：

```bash
sudo systemctl edit vibe-research-api   # 或写进 /etc/vibe-research.env
# [Service]
# Environment=VRA_DATA_LAYER=shadow
# Environment=VRA_FETCH_SERVICE_URL=http://127.0.0.1:8766
# Environment=VRA_FETCH_SERVICE_TOKEN=<token>
sudo systemctl daemon-reload && sudo systemctl restart vibe-research-api
journalctl -u vibe-research-api -f | grep shadow_compare   # 影子差异事件
```

**回退**：把 `VRA_DATA_LAYER` 改回 `local`（或删掉三行）重启即可，无数据迁移。

## 后续（原待办）

当前编排器（`orchestrator/src/fetchrun.ts`）是**本地 spawn Python** 取数；接入上海数据层需要
一个"远程执行器"实现（`FetchExecutor` 接口已存在）：把 `fetchArgv` 的 argv 换成对
`http://127.0.0.1:8766/fetch` 的 POST，并把返回的信封按原格式写进 run 目录与账本。
建议先在影子模式（只对比不落账）跑一轮，确认信封字段与账本不变量一致后再切换。

## 看板取数接入境内服务（2026-10-15）

服务侧取数（`service.ts` 的 `fetchEndpoint`，看板/页面用）也已支持经境内服务:

| 环境变量 | 取值 | 作用 |
|---|---|---|
| `VRA_DATA_LAYER` | `local`(默认) / `remote` | 看板取数在哪跑 |
| `VRA_FETCH_SERVICE_URL` | `http://127.0.0.1:8766` | 境内取数服务(经中继) |
| `VRA_FETCH_SERVICE_TOKEN_FILE` | 默认 `/opt/vibe-research/.local/fetch_service.token` | 服务鉴权 token |

- 成功后与本地路径**共用同一收尾**（`finalizeFetch`:失败记忆 + 成功快照,判据同 `fetchedOk`）;
- **60 秒熔断**：中继不可用时自动回退本地 spawn,链路抖动不会变成整站不可用;
- 统一发**端点 id**（legacy 端点由境内服务映射到脚本文件;发文件名会被当成未注册脚本）。

> ⚠️ **这两个变量必须在取数子进程的环境白名单里**（`orchestrator/src/config.ts` 的 `FETCH_ENV_KEYS`）：
> 取数进程是"最小环境"启动的,不在白名单里的变量子进程看不到,通道会被**静默跳过**。
> 2026-10-15 晚修复:白名单曾漏了 `VRA_AMOUNTS_*` —— 线上"深市成交额整段为空"就是这么来的
> （手工 source 环境跑同一条命令却正常,极易误判成数据源问题）。

### 两市成交额(沪 / 深)的通道与缓存（2026-10-15 晚）

- **深市**:经中继 `/amounts` 取 + 落盘缓存（`.local/relay_cache/exchange_amounts.json`，12 小时；
  中继答了但深市为空 = 下游被封，熔断 1 小时，不再每 10 分钟白等一次往返）。
- **沪市**:上交所逐日接口本机可达，但 70 天 = 70 个请求（实测 ~35 秒）；历史值一旦发布不再变，
  于是**落盘缓存 + 只补缺口**（`.local/relay_cache/exchange_amounts_sh.json`，最新一天每次重取、不进缓存）。
  实测 `em_market_trend`：冷取 44.5 秒 → 热取 2.9 秒（70 行全在）。

### 实测（2026-10-15，启用 remote 后）

| 页面 | 之前 | 现在 |
|---|---|---|
| `/page/review` | 8-11/12 块有数（涨停池/情绪/题材归因间歇空） | **12/12 有数**（情绪 2 / 涨停梯队 71 / 昨日涨停 79 / 强势股原因 37 / 龙虎榜 / 涨跌分布 / 板块 465 / 成交额榜 80 / 主指中长线 166 / 两融 124 / 沪深300 估值 6 / 国债 9） |
| `/page/today` | 5/5 | 5/5（指数 112 条） |
| `/page/radar` | 策展信源间歇取不到 | 3/3 有数（策展 82 / 头条 61 / 快讯 50） |

- 全页耗时：`review` 冷取 ~57 秒（多一跳中继的代价;热缓存秒回）；
- 编排器全量测试：**1271 项 0 失败**；Core 纯净度 8/8。

## 逐 host 出口（实验，未启用）

另建了一条**与整层远程互斥**的备用通道：上海 `microsocks`(127.0.0.1:1080) + 首尔经 ProxyJump 的
`-L 1080` 隧道（`vra-egress-tunnel.service`）。取数进程带 `HTTPS_PROXY=socks5h://127.0.0.1:1080`
即可只让"本机不可达的 host"走境内出口。**实测结论：整层 remote 更稳**（逐 host 白名单在 requests
里的匹配语义偏严,且代理链延迟对本来可用的源是负收益:健康扫描 ok 数 104→107,但几个原可用源被拖死）。
需要时再启用；两个服务都设了 `Restart=always`,不影响现网。

**2026-10-15 晚起:这条隧道被用起来了 —— 但只用在 RSS 源上**(不是端点层)。资讯雷达的策展块里,
个别境内源(如 `量子位`)从首尔直连是黑洞,而它们是重要一手信源;于是给源清单加 `egress: "cn"` 标记、
部署侧配 `VRA_CN_EGRESS_PROXY=socks5h://127.0.0.1:1080`,只有被标记的源走这条出口。
实测:量子位 3.2 秒 200(直连 72 秒黑洞)、整块 72 秒 → 6.1 秒。上面的**端点层结论不变**
(整层 remote 仍比逐 host 白名单稳);这里成立的原因是"源级"粒度只有一两个 host,
不存在"本来可用的源被代理链拖死"的面。

## 仍未解决（需要人工决策/外部条件）

| 缺口 | 原因 | 出路 |
|---|---|---|
| 2 个问财端点 | 缺 `IWENCAI_API_KEY` | 提供第三方 key |
| `em_fund_flow_120d` / `em_fund_flow_minute` / `em_global_fund_flow` / `em_market_list` / `em_stock_info` | `push2*` 系对数据中心 IP 直接断连(境内/境外同样;2026-10-15 晚中继侧复核仍被拒) | 暂无替代源;如实记缺口 |
| `exchange_announcements` / `exchange_dragon_tiger` / `margin_backup` | 交易所(深交所 / 上交所)对数据中心 IP 直接断连(上海同样被拒) | 暂无替代源;如实记缺口 |
| Exa 两个端点 | 免费 MCP 限流(命中 rate limit) | 等待配额恢复或换 key |
| 深市近端成交额 | 深交所间歇性拒绝数据中心 IP(上海同样遇到) | 已建自动回填缓存(能取到时即落盘 12 小时),等恢复自动补 |

> 7 个 SEC 端点已于 2026-10-15 晚解决：`VRA_SEC_CONTACT`（SEC 政策要求的**真实姓名+邮箱**，
> 值只在服务器 `/etc/vibe-research.env`，不入仓库）写入并重启 API 后，7 个端点复核全部 `ok`。
>
> **baostock / 通达信(mootdx) 也已由中继解决**（2026-10-15 晚复核）：中继是在境内**原生执行**取数，
> 裸 TCP 不受 SOCKS 限制 —— `bs_*` / `tdx_*` 已标 `egress: "cn"`，中继侧实测全部 `ok`
> （bs_kline_qfq / fetch_pe_history / indicators_cn / tdx_finance / tdx_f10 / tdx_daily_package / ths_hsgt_realtime / futures_kline）。
> 本表原先"两地都不可用"的记法针对的是 SOCKS 代理方案，已作废。

## 按端点路由（2026-10-15 晚，重要）

**不是全量走境内出口** —— 实测有一批端点**境内反而失败/超时、本机正常**，
一刀切全量 remote 会把它们从"有数据"变成"取不到"：

| 类别 | 例子 | 该走哪 |
|---|---|---|
| 本机不可达、境内可达 | 四池(涨停/跌停/炸板)、同花顺系、新浪股票子域、通达信/baostock、巨潮、指数成分 | **境内出口** |
| 境内失败、本机正常(实测 19 个) | 预测市场 `macro_probability`、DRAM 现货、策展 RSS、雅虎系 ×7、FINRA ×2、CFTC、ETF 份额、港指、互动问答、policy_access | **本机** |

名单是注册表 `datasources/registry.json` 里的端点 `egress: "cn"` 标注（`remote_fetch.ts` 的
`usesRemoteEgress` 只看这一项，代码里不内联端点名），配棘轮测试 `test/fetch_routing.test.ts`；
服务端看板与编排器取数**共用同一份名单**。
依据是两台机器各跑一次全量健康扫描后的**逐端点对照**；换源 / 迁机后要重新对照，
别凭印象往名单里加。

2026-10-15 晚复核补标 **`ths_hot_list` / `bs_valuation_history`**（中继侧实测 `ok`——前者 399 条证据、
后者 14 条；首尔直连都是超时/登录失败）。补标依据与其它端点同一口径：**中继侧实测通过**，
两个端点一并进了棘轮测试的必标清单。

## 数据不更新的两处锁（同批修复）

1. **partial 被当成失败**（upstream 老问题）：`fetchedOk` 曾要求退出码 `=== 0`，
   而 partial 的退出码是 2 —— 导致 partial 端点 ① 永不写快照（每次开页面真取）
   ② 慢失败进失败记忆（页面显示"取不到数据，X 分钟内不再重复等待"）。
   已改为只看**信封自己**（status ∈ {ok, partial} 且有证据）。
2. **失败记忆窗口 30 分钟 → 5 分钟**（只在下次真取到时才清除，窗口必须短）。
   前端配套：带 failed/missing 块的页面**不进浏览器缓存**（否则恢复后仍显示空块）。
3. 补 TTL：会写快照但没声明上限的端点（页面用的全部补齐），防止"快照永久有效 → 盘中数据冻结"。

## 组件清单（2026-10-16 入库快照）

仓库副本与服务器现役版本逐字节一致（入库时按 md5 / 逐行 diff 核对）；「现状」列为 2026-10-16 实测。
仓库里主机地址一律用占位符（`${SEOUL_HOST}` / `${SHANGHAI_HOST}` / `${SG_RELAY_HOST}`，含义见「同步纪律」）。

| 仓库文件 | 跑在哪台（服务器路径） | 作用 | 服务名 / 端口 | 现状 |
|---|---|---|---|---|
| `fetch_service.py` | 上海 `/opt/vibe-research/deploy/relay/` | 取数执行服务：`POST /fetch`（registry/legacy 取数器）、`POST /amounts`（两市成交额原始行）、`POST /bundle`（run 目录打包）、`GET /health`；Bearer 鉴权，只绑回环；**run 目录保留 6 小时**（`VRA_FETCH_RUN_KEEP_SEC` 可调，0=关；启动与每小时自动清理 —— 2026-10-16 全检十补，此前 2391 个目录 / 688M 无人清） | `vra-fetch-service`；`127.0.0.1:8766` | 运行中（enabled） |
| `systemd/shanghai/vra-fetch-service.service` | 上海 `/etc/systemd/system/` | 常驻取数服务（单线程 fork，每请求独立进程） | `vra-fetch-service` | 运行中 |
| `systemd/shanghai/vra-fetch-service.service.d/fuyao.conf` | 上海 `/etc/systemd/system/vra-fetch-service.service.d/` | drop-in：`EnvironmentFile=/etc/vibe-relay.env`（`FUYAO_API_KEY` / `IWENCAI_API_KEY` 由此进子进程环境白名单） | 同上 | 生效 |
| `systemd/shanghai/shanghai-bridge.service` | 上海 `/etc/systemd/system/` | `socat` 把隧道落点 `8767` 桥到取数服务 `8766`（规避 `-R` 撞自身监听口） | `shanghai-bridge`；`127.0.0.1:8767 → 8766` | 运行中（enabled） |
| `systemd/shanghai/shanghai-socks.service` | 上海 | `microsocks` 境内 SOCKS5 出口，只绑回环（隧道外不可达） | `shanghai-socks`；`127.0.0.1:1080` | 运行中（enabled） |
| `systemd/shanghai/shanghai-socks-tunnel.service` | 上海 | 反向 SOCKS 隧道：上海 `1080` → 首尔 `127.0.0.1:1080`（逐 host 出口方案） | `shanghai-socks-tunnel` | 备用（inactive/disabled） |
| `systemd/shanghai/shanghai-forward.service` | 上海 | 出站反向映射：上海 `8766` → 新加坡 `127.0.0.1:8877`（备选方案） | `shanghai-forward` | 备用（inactive/disabled） |
| `systemd/seoul/vra-data-tunnel.service` | 首尔 `/etc/systemd/system/` | `ssh -L 127.0.0.1:8766…` 经新加坡 ProxyJump 接上海取数服务 | `vra-data-tunnel`；首尔 `127.0.0.1:8766` | 运行中（**enabled**，`Restart=always`；2026-10-17 起开机自启） |
| `systemd/singapore/relay-tunnel.service` | 新加坡 `/etc/systemd/system/` | 第二跳：`ssh -L 127.0.0.1:8766:127.0.0.1:8767 shanghai-relay`（出站到上海 socat 桥） | `relay-tunnel`；新加坡 `127.0.0.1:8766` | 运行中（**enabled**，`Restart=always`；2026-10-17 起开机自启；2026-10-16 全检十入库快照） |
| `systemd/seoul/vra-egress-tunnel.service` | 首尔 | `ssh -L 127.0.0.1:1080…` 经新加坡取上海 SOCKS5（`egress: "cn"` 的源/端点走它） | `vra-egress-tunnel`；首尔 `127.0.0.1:1080` | 运行中（enabled） |
| `ssh/config-seoul` | 首尔 `~/.ssh/config` | 首尔侧别名 `sg-relay` / `shanghai-via-sg` | — | 生效 |
| `ssh/config-sg` | 新加坡 `/root/.ssh/config` | 新加坡侧别名 `shanghai-relay` / `seoul-via-relay` | — | 生效 |
| `install-relay.sh` | 上海（`scp` 到 `/tmp` 后 `bash /tmp/relay-install.sh install`） | 从归档安装/更新 fetch 服务与单元（daemon-reload + restart） | 操作 `vra-fetch-service` | 一次性脚本 |
| `verify-relay.sh` | 首尔 | 经首尔 `127.0.0.1:8766` 批量跑缺口端点，打印 status / 主源 / 证据数 | 打 `127.0.0.1:8766` | 一次性脚本 |
| `sg-tunnel.sh` | 首尔 `/tmp/sg-tunnel.sh` | 临时 SOCKS 出口隧道（经新加坡，`1081`），评估用 | `127.0.0.1:1081` | 评估用 |
| `exit-tunnel.sh` | 首尔（交接包归档，服务器副本已清） | 临时出口隧道管理（`sg`/`sh` 两个出口，`1081`/`1082`） | `127.0.0.1:1081/1082` | 评估用 |

> **已入库（2026-10-16 全检十补）**：新加坡侧 `relay-tunnel.service`（`ssh -L 127.0.0.1:8766:127.0.0.1:8767 shanghai-relay`，
> 现役链路的第二跳）—— 快照见 `systemd/singapore/relay-tunnel.service`（与 SG 现役单元逐字一致）。
> 现役数据路径：首尔:8766 →（经 sg-relay）新加坡:8766 →（经 shanghai-relay）上海:8767 --socat 桥--> 上海 8766 取数服务。
> ⚠️ **2026-10-17 起两段隧道均为 `enabled` + `Restart=always`**（单元自带 `After=network-online.target`，
> ssh 未就绪时每 5 秒重试）—— 机器重启后自动恢复，不再需要人工拉起；实测杀掉主进程约 **6 秒**自愈。
> 手动 `systemctl start|restart` 仍保留用于排障；断链会由首尔的 `vra-alert.timer` 每 15 分钟巡检并记 ALARM。

## 同步纪律

- **仓库副本是快照，服务器是现役**：在服务器上改了任何中继组件（`fetch_service.py` / unit / ssh config /
  运维脚本），**必须回写仓库**；改完仓库里的副本后，要重新安装/重启对应服务才会在服务器上生效。
- **服务器路径**：组件在 `/opt/vibe-research/deploy/relay/…`；systemd 单元在 `/etc/systemd/system/…`
  （上海：`vra-fetch-service.service` + `.d/fuyao.conf`、`shanghai-bridge/socks/forward/socks-tunnel.service`；
  首尔：`vra-data-tunnel.service`、`vra-egress-tunnel.service`）；ssh 配置在首尔 `~/.ssh/config`、
  新加坡 `/root/.ssh/config`。
- **占位符含义**（仓库里不写真实主机地址；端口号、路径、`~/.ssh/<keyname>` 键名、用户名保持原样）：
  - `${SEOUL_HOST}` = 首尔主机地址
  - `${SHANGHAI_HOST}` = 上海主机地址
  - `${SG_RELAY_HOST}` = 新加坡跳板主机地址
- **首次安装要做的替换/准备工作**：
  1. 把仓库副本里的三个占位符替换回真实地址（更稳的做法：unit 继续用 ssh 别名，只在各机
     `~/.ssh/config` 里填一次地址，避免地址散落在多处）；
  2. 建 `/etc/vibe-relay.env`（**不入库**，`chmod 600`）：至少 `FUYAO_API_KEY`、`IWENCAI_API_KEY`；
  3. 建 token 文件 `/opt/vibe-research/.local/fetch_service.token`（**不入库**）：
     `head -c 32 /dev/urandom | base64 > …; chmod 600`；
  4. 复用/重建 relay 密钥对（三台共用同一对私钥：首尔 `~/.ssh/relay-key`、上海 `~/.ssh/seoul-key`、
     新加坡 `/root/.ssh/seoul-key`；公钥各落对方 `authorized_keys`）；
  5. 上海执行 `install-relay.sh install`；其余 unit 按路径落位后 `daemon-reload && restart`。
- **不要入库**：token、`/etc/vibe-relay.env` 的内容、任何私钥、真实主机地址。

## 历史：`amounts_cache_service.py` 已并入 `fetch_service.py` 的 `/amounts`

交接包（`vibe-research-handover/`）里的 `amounts_cache_service.py` 是**已被取代**的旧组件：
两市成交额现在由 `fetch_service.py` 的 `POST /amounts` 直接提供（口径与 trend 端点同源，
缓存与合并由调用方决定），旧独立服务不再部署、**不再维护**。看到该旧文件请勿使用。
