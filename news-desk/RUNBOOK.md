# 全球新闻汇总 · 运行手册

本目录是一套可复跑的全球新闻汇总流水线，每天 08:00 与 22:00（北京时间）各跑一次。
工作目录固定为本文件所在目录。

## 目录结构

```
global-news-daily/
├── RUNBOOK.md              # 本文件：每次执行的操作规程
├── config/sources.json     # 信源清单（分级、语种、所属板块）
├── scripts/
│   ├── collect.py          # 采集 + 规范化 + 去重 + 事件聚类
│   ├── candidates.py       # 生成供写作层阅读的候选清单
│   ├── relink.py           # 重跑后把旧摘要按标题重新挂到新事件
│   ├── validate.py         # 校验写作稿（覆盖率、长度、错位）
│   ├── render.py           # 按固定版式渲染 Markdown 报告
│   ├── render_html.py      # 渲染单文件网页版（同选题逻辑，手机可读）
│   ├── publish_mive.py     # 生成归档首页并同步到 mive.top
│   └── pipeline.py         # 串起上述步骤
├── data/                   # 运行时数据（latest.json / candidates.md / summaries.json
│                           #   / ai_tags.json AI 标签 / store.json 稿件缓存 / keys.json）
├── tests/test_pipeline.py  # 回归测试（17 例，覆盖已修复的故障）
├── reports/                # 报告输出，文件名 YYYY-MM-DD-morning.md / -evening.md
│                           #   同名 .html 为网页版；index.html/latest.html 为发布入口
└── archive/                # 每次运行的原始数据与写作稿快照
```

## 时间窗口

| 场次 | 触发时间（北京） | 采集窗口 | 报告标题 |
|---|---|---|---|
| 早报 | 08:00 | 前一日 20:00 至当日 08:00（近 12 小时） | 全球新闻早报 |
| 晚报 | 22:00 | 当日 10:00 至当日 22:00（近 12 小时） | 全球新闻晚报 |

首日运行或希望覆盖更长时段时，可把 `--hours` 调到 24。

## 执行步骤

工作目录：本目录（`global-news-daily/`）。全部命令使用 Python 3 标准库，无需安装依赖。

### 步骤 1：采集并生成候选清单

```bash
python3 scripts/pipeline.py prepare --hours 12
```

产出三样东西：

- `data/latest.json`：归一化事件（含 `evidence` 证据等级）
- `data/candidates.md`：人读的候选清单
- `data/summaries.json`：**已预填的事件骨架**。已有稿件原样保留，本场新增事件以空
  `summary` 的条目追加，附 `_hint`（信源数、证据等级、原文导语）。写作因此是「填空」，
  不是「从零构造 JSON」。

`prepare` 会先调用 `relink.py` 复用上一场已有摘要，减少重复写作。

若 `sources_failed` 超过 20%，说明网络或站点异常，先重跑一次；
连续两次仍失败，在报告末尾照实说明未能采集的信源，不要虚构内容。

### 步骤 2：在骨架里补写中文摘要

打开 `data/summaries.json`。`summary` 为空的条目就是待写项（`prepare` 输出里的
`todo_entries` 即数量）。逐条补 `cn_title` / `summary` / `note`，把要选的条目
`highlight` 设为 `true`（每板块最多 3 条），并填写 `headline` 与 `overview`。
结构如下：

```json
{
  "headline": "这一时段全球主线的一句话（30–60 字）",
  "overview": [
    "**国际时政**｜……",
    "**财经与市场**｜……（A股/港股/美股/日经/韩综等内容混排）",
    "**科技与AI**｜……",
    "**能源与出行**｜……",
    "**社会与民生**｜……",
    "**科学与健康**｜……",
    "**体育与文化**｜……"
  ],
  "entries": [
    {
      "key": "事件key（来自候选清单）",
      "title": "该事件的原文标题（原样复制，用于重跑后重新对齐）",
      "cn_title": "中文标题，12–24 字，陈述事实，不做标题党",
      "summary": "40–90 字，交代主体、动作、结果或影响，不复述标题",
      "note": "为什么值得关注（可选，1 句，用于要闻下方点评）",
      "highlight": true
    }
  ]
}
```

写作要求：

1. **只写候选清单里的事实。** 数字、人名、机构、地点必须与信源一致；不确定的量词用「约」「据报」。
2. **摘要不复述标题。** 标题给结论，摘要补背景、机制或影响。
3. **要闻每板块最多 3 条**，`highlight` 设为 `true`；`entries` 里的顺序即呈现顺序，把最重要的放前面。
4. **中文标题要能独立读懂。** 首次出现的机构用中文通用译名，必要时在摘要里补英文原名。
5. **不做评价性判断。** 「好」「糟」「失败」这类词只用于转述原文结论，不写自己的评论。
6. 每个板块尽量覆盖 3 条要闻 + 5 条其他动态；客观不足时如实留白，同一事件的多个信源只写一条。
7. 上一场已有的事件（`relink.py` 已自动保留）不必重写；只补本场新增与需要更新的事件。

### 步骤 2b：AI 标签（每场刷新）

给本场会出现在页面上的条目（要闻 + 其他动态）各写 2–3 个短标签，写入
`data/ai_tags.json`（覆盖写入，只保留本场条目）：

```json
{
  "generated_at": "2026-10-25T17:10:00+08:00",
  "model": "deepseek-flash",
  "items": {
    "事件key": {"tags": ["地缘冲突", "胡塞武装", "沙特"], "kind": "突发"}
  }
}
```

- 第一个标签是主题，取自：地缘冲突、国际关系、宏观政策、金融市场、公司动态、
  科技AI、半导体、能源、生物医药、航天、网络安全、气候环境、社会民生、体育、
  文化、科学研究、司法法治；后两个写具体主体/地区/行业（2–6 字）。
- `kind` 取：突发、政策、数据、科研、公司、人物、追踪。
- 用可用的 LLM 工具批量生成（本机配置了 DeepSeek MCP，JSON 模式一次可标注几十条），
  只依据中文标题与摘要，不补充事实。生成后核对 key 是否覆盖全部展示条目。
- 没有 AI 标签时，网页会用关键词兜底给一个主题标签，不会空着。

### 步骤 3：校验与渲染

```bash
python3 scripts/pipeline.py finish --edition morning   # 或 evening
```

依次执行：重挂旧稿 → 校验 → 渲染 Markdown → 渲染同名网页版 → 发布到 mive.top → 归档快照。
网页版由 `render_html.py` 生成，与 Markdown 共用同一套要闻/排序/多样性逻辑，
样式与脚本内联，可离线打开，手机与桌面自适应；`finish` 失败时会跳过网页版并打印原因，
不影响 Markdown 报告。发布失败同样只告警（见下节），本地文件始终可用。

- 校验报错（`ok: false`）时必须修正 `summaries.json` 再重跑；常见原因是摘要过短、
  要闻 key 找不到对应事件、中文标题重复。
- 校验出现 warning 可放行，但要在总结里说明。
- 若时间紧张，可直接跑 `finish`：缺失摘要会回退为信源导语的中文截断，可读性下降但不会中断。

一步跑完（`prepare` + `finish`，不含写作）：

```bash
python3 scripts/pipeline.py run --hours 12
```

## 服务器自主运行（当前生产模式）

服务器 `vra`（Ubuntu，Asia/Shanghai）上有一份完整副本，**不依赖本机**：

- 目录：`/opt/vibe-research/news-desk`
- 调度：ubuntu crontab `0 8,22 * * *`，执行 `./run_server.sh`
- 流程：`prepare --hours 12` → `auto_edit.py`（调本机 `127.0.0.1:8765/chat`，
  用站点已配置的 AI 写稿与标签）→ `finish`（校验/渲染/归档）→ `publish_mive.py --local`
  （直接写入 `dist/global-news` 与备份目录，并校验线上 200）
- 日志：`/opt/vibe-research/news-desk/logs/server.log`
- 调试：`python3 scripts/auto_edit.py --edition morning --only world --dry-run`；
  发布前可加 `NEWS_NO_PUBLISH=1` 只渲染不上线。
- 该目录的 `data/` 是独立数据（store/keys/summaries/ai_tags），与本机互不覆盖。
- 服务器网络对部分中文站点不可达（约 13/117），报告会如实标注；ScienceDaily
  等少数源可能拿到较旧缓存，科学板块条目会偏少。

## 发布到 mive.top

`finish` 会自动调用 `scripts/publish_mive.py`，把 `reports/*.html` 同步到服务器并重建归档首页：

| 地址 | 内容 |
|---|---|
| https://mive.top/global-news/latest.html | 最新一期（固定地址，适合收藏） |
| https://mive.top/global-news/index.html | 往期列表 + 最新主线 |
| https://mive.top/global-news/YYYY-MM-DD-morning.html | 单期归档 |

- 服务器目录：`/opt/vibe-research/desktop/dist/global-news/`（nginx 静态直出），
  另存一份 `/opt/vibe-research/global-news/` 作持久备份。
- SSH 主机别名默认 `vra`，可改环境变量 `NEWS_DEPLOY_HOST`；目录可用
  `NEWS_DEPLOY_DIR` / `NEWS_DEPLOY_BACKUP` 覆盖。
- 前端 `dist` 重新构建后可能清空该目录，重跑 `python3 scripts/publish_mive.py`
  即可恢复（备份目录里仍有完整历史）。
- 不想发布时：`NEWS_NO_PUBLISH=1 python3 scripts/pipeline.py finish --edition morning`。
- 只重建首页不上传：`python3 scripts/publish_mive.py --index-only`。

## 报告版式（由 render.py 固定）

```
# 全球新闻早报 · 2026年10月23日 周五
**当日主线一句话**
> 时间窗口 / 数据规模

## 速览 · 每个板块一条      ← 供 30 秒扫读
---
## 一、国际时政
### 要闻                    ← 3 条，含中文标题、摘要、来源、时间、交叉印证数、点评、原文链接
### 其他动态                ← 8 条，单行式：标题 + 摘要 + 来源/时间/链接
---
## 二、财经与市场 … 七、体育与文化（同构）
---
## 编制说明                  ← 信源分级、去重合并规则、要闻门槛、降噪、阅读提醒
```

每条新闻的字段固定为：**中文标题**（附原文标题）、**摘要**、**来源**（媒体名 + 原文链接）、
**发布时间**（北京时间，`MM-DD HH:MM`）、**交叉印证数**（仅多信源时显示）。

网页版沿用同一套字段与排序，版式另加：顶部数据条、板块吸顶导航、速览卡片、
要闻卡片（含「交叉印证 N 家 / 一手发布 / 单一媒体」徽标）、双栏其他动态，
以及可折叠的编制说明。

### 网页版

每次 `finish` 会同时生成同名 `.html`（单文件，样式与脚本内联，可离线打开）。
手机窄屏自动单列，桌面双列。手工重生成：

```bash
python3 scripts/render_html.py --edition morning
```

## 交付方式

1. 报告写入 `reports/`，文件名带场次，同日两场不会互相覆盖；`.md` 与 `.html` 同名成对。
2. **交付以线上网页为主**：首行给出 https://mive.top/global-news/latest.html （固定地址），
   再附本地 `.html` 与 `.md` 作为备份，不粘贴整篇正文。
3. 回一段「速览 + 各板块要闻标题」的纯文本摘要，便于手机端快速扫读；
   同时说明信源失败数、单源要闻数量、校验告警与发布结果。
4. 不修改 `archive/` 下的历史快照。

## 测试

改动脚本后先跑回归测试：

```bash
python3 -m unittest discover -s tests -v
```

覆盖 17 个用例，均为过去实际踩到的故障：CDATA 解析、裸 `&` 修复、DTD 拒绝、
同 URL 不同文章不可互吞、一句话标题与完整标题的合并、同实体不同主题不可合并、
证据分级、小数不被截断、未翻译标题不进报告、单源标注、同 key 多事件要闻取信源最多者。

## 稳定性机制（改动过的关键逻辑）

以下三处是为了让「一天跑两次、每次重跑」不丢稿、不串稿而加的，改动代码时不要删：

1. **`data/store.json` 事件库**：高频站点（IT之家、中新网）的 RSS 只保留最近几十条，
   早 9 点的稿件到中午就滚出 feed。采集时会把每次抓到的条目累积进库（默认保留 30 小时），
   下次运行时补回已滚出的稿件，保证早报内容在晚报重跑时不丢失。
2. **`data/keys.json` 标题注册表**：事件 key 若只由「当前主标题」哈希得到，聚类每次微调
   都会让 key 变化，上一场的写作稿就挂不上。注册表记录每条标题对应的 key，
   同一事件只要还有任一标题出现，key 保持不变。
3. **去重键 = URL + 标题**：FT 等站点存在两篇不同文章共用同一链接的情况，
   只按 URL 去重会把已写稿的新闻吞掉。补库（`store.json`）时同样用这个键。
4. **保护已有稿件**：采集阶段会把 `summaries.json` 里已有的事件「钉住」，不参与截断；
   `relink.py` 只重挂 key，不删除匹配不上的条目；校验失败时报告写入
   `*-degraded-*.md`，不覆盖同场次更完整的版本。

## 维护

- **增删信源**：编辑 `config/sources.json`。`tier` 取 A/B/C，`section` 取
  `world`/`business`/`tech`/`energy`/`society`/`science`/`culture`。RSS 源新增后先单独验证连通性：
  `curl -sI -m 10 <url>`，返回 200 且为 XML 才可加入。
- **astock JSON 源**：`type: "astock"` + `api`/`func`/`params`/`link`，适配
  `https://yyyyyyyy.cloud/astock/api/call`（财联社电报、东财全球资讯、华尔街见闻 7×24）。
  接口只给标题/时间时，链接补 `#<hash>` 保证多条不互相吞掉；`max_items` 控制单源条数。
- **语料池**：`vibe-research-agent/datasources/rss_sources.json` 的 106 个策展源是
  扩源首选池（investment-news 同源），加之前先去重。
- **调整合并灵敏度**：`collect.py` 中的 `MERGE_THRESHOLD`（同语种）与
  `CROSSLANG_TOPICS`（跨语种启用范围）。调低会多合并，容易串稿；调高会漏合并，
  同一事件出现多行。
- **调整版面**：`render.py` 的模板函数；改完用
  `python3 scripts/render.py --edition morning --out /tmp/check.md` 验证。
- **过期数据处理**：`archive/` 可按月清理；`reports/` 建议长期保留便于回溯。
