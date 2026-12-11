/**
 * **界面查询声明**(金融垂类):每一屏要哪些数据、在回答什么问题。
 *
 * 🔴 这是"页面不再认识物理端点名"的那一层。前端只说 `page("today")`,
 *    端点 id、参数、分页上限全在这里 —— 端点改名或换源,前端一行不用改,
 *    界面上也就不会再印出 `em_limit_up_sentiment` 这种东西。
 *
 * 🔴 **今日总览与每日复盘的分工是产品定义,不是排版偏好**:
 *    · 今日总览 = **盘中**。今天在发生什么:指数、情绪、涨停、人气、资金、成交额榜。
 *    · 每日复盘 = **过去**。看的是**已经收完盘的那一天** —— 盘中打开显示上一个交易日,
 *      盘后打开显示今天。半天的盘中数据不是复盘,而且"不完整"这件事从数字上看不出来。
 *    判定不在前端做(用户机器的时区与时钟都不可信),由 `session.ts` 解析后注入。
 */
import type { PageContextDef, PageQueryDef } from "../plugin.ts";
import { calendarFromEnvelope, liveSession, realtimeMatchesReviewDay, resolveSession } from "./session.ts";

/** 主要指数 + 宽基 ETF(端点自带默认代码表,这里不重复写死) */
const INDEX_BLOCK = { id: "indices", title: "大盘", note: "A股四大指数 + 美股道指纳指 + 港股恒生与恒生科技;红涨绿跌", endpoint: "tx_quotes_batch", required: true } as const;

/** 板块资金流:**取全**(腾讯板块榜行业口径 155 个板块)。默认 50 只够看流入侧,"净流出最多"那一栏会全是净流入的板块 */
const BOARD_FLOW_ARGS = { board_type: "industry", period: "today", top_n: 500 } as const;

/**
 * 东财列表接口(clist)2026-09-22 起成片取不到,板块资金流与成交额榜整块空白 —— 复盘页最下面那几块就是这么坏的。
 * 备源换新浪,**口径不同要说出来**(界面照抄 note)。
 */
const BOARD_FLOW_FALLBACK = {
  endpoint: "sina_board_flow", args: { board_type: "industry" },
  note: "东财这次没取到,改用新浪板块资金流:新浪自己的行业分类(约 48 个),净额 = 流入 − 流出,和东财「主力净额」不是一个口径,两边的数不要互相比",
} as const;
const TURNOVER_FALLBACK = {
  endpoint: "sina_turnover_rank", args: { top_n: 20 },
  note: "东财这次没取到,改用新浪「沪深京 A 股」成交额榜(新浪不给行业)",
} as const;

export const FINANCE_PAGE_CONTEXT: PageContextDef = {
  endpoint: "fetch_trade_calendar",
  // 日历端点要一个主体,但只用来定位市场;给一个稳定的大盘股即可
  symbol: "300308",
  unavailable: "拿不到交易日历,无法确定该看哪一天 —— 下面的数据可能不是你以为的那一天",
  // live = 盘中看今天(进行中、收盘前还会变);不选 = 看已经收完盘的那一天
  modes: ["live"],
  resolve: (envelope, mode) => {
    const facts = calendarFromEnvelope(envelope as never);
    if (!facts) return null;
    const base = resolveSession(facts);
    const s = mode === "live" ? liveSession(base) : { ...base, live: false };
    /**
     * 同一个"看哪一天",**产出两种写法**,由各块用 `injectAs` 显式挑:
     *   `date`         → `YYYY-MM-DD`(全市场龙虎榜要这个)
     *   `date_compact` → `YYYYMMDD` (涨停情绪 / 涨停梯队要这个)
     *
     * 🔴 写法挑错**不会报错**:上游返回空集,端点如实报「四池皆空」「池为空」
     *    「无龙虎榜数据(非交易日或盘后未更新)」—— 三句都读起来像真实行情,
     *    不像格式不对。实测涨停 77 家因此被显示成 **0 家**,而页面上看不出异常。
     * ⚠️ 哪个端点要哪种,只能真跑一次比证据条数;签名核不出取值写法。
     * ⚠️ 声明了 `injectAs` 就**只注入列出的键** —— 否则多出来的那个会被参数白名单拒掉。
     */
    const compact = s.review_date ? s.review_date.replace(/-/g, "") : s.review_date;
    return {
      values: {
        ...s,
        // 此刻能不能切到"看今天"(只有交易时段能)
        live_available: base.intraday,
        realtime_matches_review_day: realtimeMatchesReviewDay(s),
      },
      inject: {
        date: s.review_date,
        date_compact: compact,
        // 🔴 涨停 / 跌停 / 接力这几个池子**只能看当天**:它们的主源(同花顺涨停揭秘 / 腾讯当日快照)
        //    都只含当前数据日,给历史日会如实报「该日无数据」—— 复盘页盘中默认看上一个交易日,
        //    直接拿 `date_compact` 会让三块在盘中成片空(实测:2026-10-15 盘中三块全 failed)。
        //    交易日 = 今天;非交易日 = 最近一个交易日(那些源停在的那天)。盘后两者相同。
        last_trading_day_compact: s.last_trading_day ? s.last_trading_day.replace(/-/g, "") : s.last_trading_day,
        /**
         * **业务日**(这一屏正在看的那天)的紧凑写法 —— 涨停池三块(情绪 / 涨停梯队 / 昨日涨停)应该用这个。
         * 🔴 为什么不能用 last_trading_day:`last_trading_day` 盘中/盘后是今天,但**盘前**是"今天(交易日)"而
         *    这一屏显示的是**上一个交易日**(review_reason:"今天还没收盘,显示上一个交易日")。盘前拿今天去问池子,
         *    官方口径会把昨天的池子回给你(= 拿昨天冒充今天),腾讯快照则会如实报"只有当前数据日" —— 两个都不能用。
         *    用业务日就没有这个错位:盘前问的是上一个交易日,官方池支持历史 ⇒ 三块照常有数据(2026-10-16 盘前实测)。
         */
        review_date_compact: compact,
      },
    };
  },
};

export const FINANCE_PAGE_QUERIES: Record<string, PageQueryDef> = {
  today: {
    title: "今日总览",
    intent: "今天在发生什么 —— 盘中的市场温度",
    blocks: [
      INDEX_BLOCK,
      { id: "sentiment", title: "今日情绪", note: "涨停 / 跌停两个计数(炸板数没有可达替代源,记为缺口而不是 0)", endpoint: "em_limit_up_sentiment" },
      { id: "turnover", title: "成交额榜", note: "全市场成交最活跃的标的;客观榜单,不含推荐", endpoint: "em_turnover_rank", args: { top_n: 20 }, fallback: TURNOVER_FALLBACK },
      { id: "hot", title: "人气榜", note: "同花顺官方热股榜(24 小时;没回退东财)= 关注度,不是资金也不是基本面", endpoint: "em_hot_rank", args: { top: 20 } },
      { id: "auction", title: "竞价风向标", note: "短线风向标竞价基准(今日 09:25 的竞价涨幅 + 标签);⚠️ 竞价还没出时自动退到上一个交易日并标明", endpoint: "fuyao_auction" },
      { id: "anomaly", title: "今日异动原因", note: "当日涨停 / 跌停 / 大涨 / 大跌的原因文本(同花顺官方);⚠️ 只有当日,盘前为空", endpoint: "fuyao_anomaly" },
      { id: "board_flow", title: "资金去了哪", note: "主力净额;全市场口径,不等于某一只标的的买卖", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
      { id: "stock_flow", title: "个股主力净额", note: "主力净流入 / 净流出居前(腾讯快照口径:主力净流入)", endpoint: "tx_main_net_rank", args: { top_n: 20 } },
    ],
  },

  review: {
    title: "每日复盘",
    intent: "市场处在什么状态:涨跌面与短线情绪、中长线趋势与量能、资金去了哪",
    // 🔴 默认:盘中打开 → 上一个交易日(完整的一天);盘后 → 今天。由后端解析,不让前端按本地时间猜。
    //    用户可在盘中切到 mode=live 看今天(进行中,收盘前还会变)。
    needsContext: true,
    blocks: [
      // ── 短线:当天的涨停 / 跌停 / 接力 ──
      { id: "sentiment", title: "情绪", note: "涨停 / 跌停两个计数(炸板数没有可达替代源,记为缺口而不是 0)", endpoint: "em_limit_up_sentiment", injectContext: true, injectAs: { review_date_compact: "date" },
        // 同花顺涨停揭秘这台上是间歇可达的(成功 0.7 秒 / 超时 12 秒交替):重试两次最坏 ~24 秒,
        // 加上"没回就退腾讯快照"的兜底 —— 按默认 15 秒会把这块整个跳掉。
        // ⚠️ 满页并发时该链路还要再慢一截(实测单跑 4 秒 / 并发 >45 秒被砍),给到 90 秒。
        timeoutSec: 90 },
      { id: "zt_pool", title: "涨停梯队", note: "按连板数排(同花顺官方口径,连板=连续连板数);价格 / 首封时间 / 题材 / 封单额来自同花顺官方涨停池(经境内中继),行业是同花顺一级行业指数成分股归属;成交额与流通市值由当天腾讯快照补", endpoint: "em_zt_pool", injectContext: true, injectAs: { review_date_compact: "date" }, timeoutSec: 90 },
      // 昨天涨停的那批今天怎么走 = 打板接力赚不赚钱;晋级(连板)也从这里和今天的涨停池对出来
      { id: "yzt", title: "昨日涨停今日表现", note: "上一个交易日涨停的股票在这一天的涨跌;平均值、红盘比例是按这份名单逐只算的", endpoint: "em_yzt_pool", injectContext: true, injectAs: { review_date_compact: "date" }, timeoutSec: 90 },
      // ⚠️ 原先这里还有一块「强势股原因」(`ths_hot_reason`,zx.10jqka 间歇可达):题材现在由**官方涨停池逐行给**
      //    (`pool_reason`,历史日期也有)⇒ 整块去掉,少一个会抖的源、少一次取数(2026-10-16)。
      { id: "ladder", title: "连板天梯", note: "近 30 个交易日各档梯队与**次日晋级率**(同花顺官方);⚠️ 官方文档写「每档最多 4 只」但实测不成立(2026-10-14 的 2 板档给了 11 只)⇒ 家数按实际返回读", endpoint: "fuyao_ladder", timeoutSec: 60 },
      { id: "auction", title: "竞价风向标", note: "短线风向标竞价基准(该交易日 09:25 竞价涨幅 + 量比 / 未匹配 + 题材标签,同花顺官方):开盘前市场在看什么;⚠️ 该日竞价还没出时会标明退到了上一个交易日", endpoint: "fuyao_auction", injectContext: true, injectAs: { date: "date" }, timeoutSec: 45 },
      // ⚠️ 异动原因**只有当日**(官方没有日期入参):复盘看历史日、或盘前取数时它本来就是空的 —— 页面不出这张卡,
      //    也不当缺口(这一点写在块说明里,免得后来人以为是取数坏了)。
      { id: "anomaly", title: "当日异动原因", note: "当日涨停 / 跌停 / 大涨 / 大跌的原因文本与关键词(同花顺官方);⚠️ 只有当日:复盘看历史日或盘前为空,不算缺口", endpoint: "fuyao_anomaly" },
      // ⚠️ 要的是**市场级日榜** `em_daily_dragon_tiger`(symbol_kind=none);
      //    `em_dragon_tiger` 是**单只主体**的上榜记录,需要 symbol,放在这一页会永远缺 symbol 报错。
      //    (我先前正是拿错了那个,把它当成"这一页不该有龙虎榜"给删了 —— 删错了。)
      // ⚠️ 这个端点的参数叫 `trade_date`,不是 `date` —— 整包注入过去会 TypeError,
      //    信封 failed、证据 0 条。(它就这么静默失败过一段时间。)
      { id: "dragon", title: "龙虎榜", note: "当天全部记录，按净买额排；同一只标的可能因多条上榜理由出现，净额不合计", endpoint: "em_daily_dragon_tiger", injectContext: true, injectAs: { date: "trade_date" } },
      // ── 当天快照:下面三个源**只给当天**(不认日期)——
      //    盘中看上一个交易日时,它们是今天的此刻,与本页业务日不是同一天。页面按 realtime_matches_review_day 标出来。
      { id: "breadth", title: "涨跌分布", note: "全市场按涨跌幅分档的家数 + 沪深京三所的涨跌家数与成交额。⚠️ 只给当天:盘中是此刻的快照", endpoint: "em_market_breadth" },
      { id: "board_flow", title: "板块资金流(行业)", note: "主力净额从大到小;全市场口径。⚠️ 此源只给当日:盘中看到的是今天的进行时", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
      // 个股层面的资金流向(与我们已有的板块资金流互补):口径是**腾讯快照的主力净流入**,与东财「主力净额」不是一套
      { id: "stock_flow", title: "个股主力净额", note: "主力净流入 / 净流出居前 20 只(腾讯快照口径:主力净流入,元);⚠️ 与东财「主力净额(超大单+大单)」不是同一套算法,别互相接", endpoint: "tx_main_net_rank", args: { top_n: 20 } },
      { id: "turnover", title: "成交额榜", note: "全市场成交最活跃的 20 只;客观榜单,不含推荐。⚠️ 只给当天", endpoint: "em_turnover_rank", args: { top_n: 20 }, fallback: TURNOVER_FALLBACK },
      { id: "hot_surge", title: "人气飙升榜", note: "热度的**变化**排前面的股票(同花顺官方);⚠️ 只有当前值:盘中是此刻的快照,不是业务日那天的榜", endpoint: "fuyao_hot_surge", args: { limit: 30 } },
      // ── 中长线:趋势、量能、杠杆、估值(都是按固定公式算的事实,不下判断) ──
      { id: "trend", title: "主要指数中长线", note: "8 条主要指数的 5 / 20 / 60 / 250 日涨跌、年初至今、均线、离一年高点多远 + 沪深两市成交额(交易所官方逐日口径;当天官方还没两侧发全时,最后一根用腾讯快照实时口径顶并标「快照 HH:MM」);按收盘价的固定算法,不是趋势判断", endpoint: "em_market_trend", args: { days: 300 },
        // 截到本页业务日:盘中看上一个交易日时,不把今天没收完的那根算进「当日 / 5 日涨跌」
        injectContext: true, injectAs: { date: "end" },
        // 放宽到 60 秒:两市成交额换成交易所官方**逐日**口径(逐日 2 个请求 × 最多 70 个交易日,并发 12),
        // 冷启动实测十几秒;按默认 15 秒会把"能拿到的成交额序列"整段砍掉。缓存命中后是秒回。
        timeoutSec: 60 },
      { id: "margin", title: "两融余额", note: "全市场融资融券余额与融资净买入;T 日数据 T+1 才发布", endpoint: "em_market_margin", args: { days: 60 },
        // 放宽到 40 秒:本地(海外机器)实测这个端点要 16 秒(数据中心逐日拉 60 天 + 上游限流),
        // 按默认 15 秒会把"能拿到的两融数据"砍掉;失败记忆仍会挡住真正取不到的情况。
        timeoutSec: 40 },
      { id: "valuation", title: "沪深300 估值", note: "蛋卷基金口径:PE / PB 与近十年分位、股息率、ROE(与中证官网两种股本口径不是同一套数)", endpoint: "index_valuation", symbol: "000300" },
      { id: "bond", title: "国债收益率", note: "中债国债收益率曲线(%);和指数股息率放在一起看股债的相对回报", endpoint: "chinabond_yield_curve", args: { curve: "treasury" } },
    ],
  },

  signals: {
    title: "产业信号",
    intent: "上下游温度计:产业链本身冷还是热 —— 这些不是本公司的业绩,是它所在的链条",
    blocks: [
      { id: "gpu_rent", title: "GPU 租金", note: "现货撮合中位 + 远期合约;需求侧温度。⚠️ 参考线是折旧口径,不是保本线" , endpoint: "gpu_rent_thermometer" },
      { id: "tw_revenue", title: "台系月营收", note: "法定月披露,滞后约 10 天 —— 追排产最快的硬数据。⚠️ 必须做差分归因,单看一家会归错因", endpoint: "tw_monthly_revenue" },
      { id: "dram", title: "DRAM 现货", note: "社区转录的影子指标,**不是官方一手价**,也不是 HBM 价格", endpoint: "dram_spot_thermo" },
      { id: "commodity", title: "大宗原材料", note: "全市场定价,**不是本公司的采购价**", endpoint: "cn_commodity_futures", collapsed: true },
      { id: "hiring", title: "招聘信号", note: "锚点公司的公开在招岗位 = 招聘意图,**不是产能**;看变化不看绝对值。未接入 ≠ 零岗位", endpoint: "hiring_anchor_signal", collapsed: true },
    ],
  },

  radar: {
    title: "资讯雷达",
    intent: "一手信源与市场声音 —— 只当线索,不当事实",
    blocks: [
      // 🔴 头条放最前:它是**需求侧一手线索**,而不是又一条新闻瀑布
      { id: "headlines", title: "海外头条", note: "Techmeme river 时间流,48 小时窗口;按产业标签标注相关性", endpoint: "techmeme_headlines" },
      // 🔴 这就是"以前筛好的那份":106 个 tier-1 策展源 × 12 行业,不是随便拉的 RSS
      { id: "curated", title: "策展信源", note: "106 个 tier-1 源 × 12 行业的近 3 天条目(不是泛 RSS);红线关键词已标注",
        endpoint: "rss_news", args: { industry: "ai", per_source: 10 },
        // 行业可由用户切换。**只开这一个键** —— per_source / recent_days 之类改了会悄悄换掉这一块的口径
        userArgs: ["industry"],
        // 🔴 块内已有**硬截止**(`rss.py` 的 `RSS_DEADLINE`,默认 12 秒):取数到点就收工,慢源不再拖整块。
        //    实测过最坏的一种:黑洞主机解析出 6 个地址,而 requests 的连接超时按**每个地址**各算一次 ——
        //    量子位一个源就吃掉 72 秒(整页卡在它身上)。连接超时拆到 3 秒 + 整块硬截止之后,
        //    整块 ~7 秒(健康源)~12 秒(有黑洞源)返回。
        //    这里的 timeoutSec 只是保险丝:45 秒,给"截止之后收尾 + 解析"留余量,
        //    也避免有人把块内截止调大时页面无限等下去。
        timeoutSec: 45 },
      { id: "telegraph", title: "全市场快讯", note: "财联社电报;悬停标题看正文摘要", endpoint: "cls_telegraph" },
      // 🔴 市场声音**不在这一屏里**:它按主体检索,没有主体就取不到(实测这一块永远是
      //    "端点 exa_market_voice 需要 symbol",一个空壳挂在页面上)。
      //    它在页面下半段"个股线索"里按需取 —— 那里用户已经输了代码。
      //    ⇒ 一块数据属不属于"打开就该有的一屏",判据是**它需不需要用户先给输入**。
    ],
  },

  sectors: {
    title: "产业研究",
    intent: "板块之间此刻的强弱与资金流向",
    blocks: [
      { id: "comparison", title: "行业涨跌排名", endpoint: "em_industry_comparison" },
      { id: "board_flow", title: "行业资金流", note: "主力净额(腾讯板块榜口径:一二级行业 155 个),流出侧才看得到", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
    ],
  },
};
