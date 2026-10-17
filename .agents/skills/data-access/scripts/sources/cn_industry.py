"""A 股产业信号(注册表第 23 层):从 **A 股自己的公开数据**里读产业温度 —— 不是境外代理信号。

两个端点(2026-10-15 新增;来源 = 东财数据中心,零鉴权,首尔实测稳定可达;请求走 eastmoney 的统一封装,
失败语义(9201=确实没有 / 其余码=失败)也沿用那层,不再自己解析 status):

  - `cn_preannounce_stats`:A 股**业绩预告**(最新报告期)的披露进度 / 类型分布 / 预喜率 / 净利润同比变动中位 + 两端榜单。
    为什么算产业信号:业绩预告是 A 股独有的**前瞻**硬数据(比正式财报早 1~2 个月),产业链景气的第一手落点;
    🔴 但它同时是**公司自述的区间、未经审计**,且分布随披露进度变化 —— 必须与"已披露 N 家"一起读。
    ⚠️ 同一家公司在库里有多条口径(归母净利润 / 扣非净利润 / 营业收入 / 每股收益):**按公司去重**,
    取首选口径(归母 > 净利润 > 扣非)那一条;不去重会把一家公司数成四家(实测 433 行 = 168 家)。
    该接口**没有行业字段** ⇒ 只做全市场读数,不做行业切分(不猜、不拿外部映射拼)。

  - `cn_industry_valuation`:东财板块的 PE(TTM) / PB + **焦点板块三点对比**(当前 / 一个月前 / 一年前)+ 板块盈利面(亏损家数占比)。
    为什么算产业信号:"这条链条现在贵不贵、盈利面宽不宽"是产业位置的读数;亏损家数占比本身也是景气指标。
    🔴 板块 PE 是**整体法**(板块内所有公司加总再算):亏损多时分母被吃掉、PE 会被抬高甚至失去意义
    ⇒ 同屏必须给 亏损家数 / 成分家数,单看 PE 会读错。
    🔴 **三点对比不是分位**:原设计要"近五年日频 PE 分位",但东财这条接口按返回行数变慢、方差极大
    (1.94 万行实测 30~180 秒、随机丢组),页面等不起 ⇒ 改成三个时点;实测记录见 VAL_LOOKBACK_DAYS 上方。

🔴 读法护栏(原样进证据 note,页面 / 报告里必须与数字同段):
  - 预告是公司自述区间、未经审计;披露期内每天都在新增 ⇒ 早看晚看分布不同,"预喜率"是**进行时**不是结论;
  - 预喜 = 预增 / 略增 / 续盈 / 扭亏(东财类型口径);减亏另计(仍亏损、但亏得少了);不确定不计入任何一侧;
  - 板块 PE 为整体法、含亏损公司;三个时点(当前 / 一个月前 / 一年前)**不是分位**,分位要另找口径;
  - 这些是**公告与市场数据的聚合**,不是产业链上下游的价格 / 需求数据 —— 与 GPU 租金 / 存储现货那些温度计口径不同。

纪律:逐部分隔离失败(一个板块取不到不影响别的),全失败才抛;必填字段解析不出 = 结构变了必须抛(不当"没有数据")。
"""
from __future__ import annotations

import statistics
from datetime import date, datetime, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

from sources.eastmoney import eastmoney_datacenter

SH = ZoneInfo("Asia/Shanghai")

PRE_GUARD = ("读法:业绩预告是**公司自述的区间、未经审计**,且披露期内每天新增 ⇒ 预喜率是进行时不是结论,"
             "必须与「已披露 N 家」一起读;预喜 = 预增/略增/续盈/扭亏(东财类型口径),减亏另计(仍亏损),不确定不计入;"
             "同一公司按口径去重后取归母净利润那一条,不是「一家公司四条记录」")
VAL_GUARD = ("读法:板块 PE 是**整体法**(板块内公司加总后再算),亏损家数多时分母被吃掉、PE 会被抬高甚至失去意义 ⇒ "
             "看 PE 必须同屏看 亏损家数/成分家数;这里是**三个时点对比**(当前 / 一个月前 / 一年前),"
             "**不是历史分位** —— 想要分位得另找口径,别把三点当分位读;PE 一年变化是**价格与盈利共同作用**的结果,"
             "既不是涨幅也不是业绩增速;估值是市场给的价,不是产业景气本身")

#: 只取用得到的列:**别用 columns=ALL** —— 那条记录里 `PREDICT_CONTENT` / `CHANGE_REASON_EXPLAIN` 是长文本
#: (一条几百字),433 行的载荷会大到让这条接口变慢一个量级(实测 ALL 63 秒 / 指定列后 ~2 秒)。
PRE_COLUMNS = ("SECURITY_CODE,SECURITY_NAME_ABBR,NOTICE_DATE,REPORT_DATE,PREDICT_FINANCE,PREDICT_TYPE,"
               "PREDICT_AMT_LOWER,PREDICT_AMT_UPPER,ADD_AMP_LOWER,ADD_AMP_UPPER,IS_LATEST")

#: 预告口径优先级:一家公司只保留一条。归母净利润是市场默认口径,其次是"净利润",再次才是扣非。
PRE_FINANCE_PREFER = ("归属于上市公司股东的净利润", "净利润", "扣除非经常性损益后的净利润")
GOOD_TYPES = ("预增", "略增", "续盈", "扭亏")      # 预喜
BAD_TYPES = ("预减", "略减", "首亏", "续亏")        # 预减 / 转差
TURNAROUND_LOSS = ("减亏",)                          # 仍亏损但亏得少:单独一档,不混进预喜
NEUTRAL_TYPES = ("不确定",)

#: 焦点板块(东财行业板块代码)。为什么是这些:前 11 个覆盖 AI 算力 / 电子链,后 5 个给了新能源 / 消费 / 医药 / 家电的对照。
#: 🔴 代码来自东财接口本身(BOARD_CODE),板块名**从接口读**(不写死中文名,避免改名后对错板)。
FOCUS_BOARDS: tuple[str, ...] = (
    "016077",  # 半导体
    "016022",  # 元件
    "016079",  # 光学光电子
    "016015",  # 通信设备
    "016055",  # 计算机设备
    "016078",  # 消费电子
    "016057",  # 软件开发
    "016125",  # 自动化设备
    "016074",  # 电池
    "016072",  # 光伏设备
    "016020",  # 电网设备
    "016035",  # 汽车零部件
    "016043",  # 通用设备
    "016061",  # 专用设备
    "016127",  # 白色家电
    "016024",  # 化学制药
)


class CnIndustryError(RuntimeError):
    pass


def _sh_today(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(SH)).strftime("%Y-%m-%d")


def _quarter_ends_before(today: str, n: int = 3) -> list[str]:
    """今天(含)之前的 n 个报告期(季末),从近到远 —— 报告期由日期推,不写死 0331/0630/0930/1231。"""
    d = date.fromisoformat(today)
    ends: list[str] = []
    for y in (d.year, d.year - 1):
        for m, day in ((12, 31), (9, 30), (6, 30), (3, 31)):
            s = f"{y}-{m:02d}-{day:02d}"
            if s <= today:
                ends.append(s)
    ends.sort(reverse=True)
    return ends[:n]


def _num(v: object) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) else None


def _dedupe_by_company(rows: list[dict]) -> tuple[list[dict], int]:
    """按公司去重:同一家有多条口径(归母 / 扣非 / 营收 / 每股收益)⇒ 只留优先级最高的那条。"""
    best: dict[str, tuple[int, dict]] = {}
    dropped = 0
    for r in rows:
        code = str(r.get("SECURITY_CODE") or "").strip()
        if not code:
            dropped += 1
            continue
        fin = str(r.get("PREDICT_FINANCE") or "")
        rank = PRE_FINANCE_PREFER.index(fin) if fin in PRE_FINANCE_PREFER else len(PRE_FINANCE_PREFER)
        cur = best.get(code)
        if cur is None:
            best[code] = (rank, r)
        elif rank < cur[0]:
            best[code] = (rank, r)
            dropped += 1
        else:
            dropped += 1
    return [r for _rank, r in best.values()], dropped


#: 🔴 东财 filter 语法的坑(实测 2026-10-15):**日期字面量用单引号、字符串字面量用双引号**。
#:    写成 (IS_LATEST='T') 会 9501「参数预处理错误: InputMismatchException」—— 报错只在 message 里,
#:    不看 message 会以为"这个报告期没有数据"。改成一个字符都会静默变成另一种语义,别动。
def _filter_str(period: str) -> str:
    return f"(REPORT_DATE='{period}')(IS_LATEST=\"T\")"


def cn_preannounce_stats(period: str = "", now: Optional[datetime] = None) -> dict:
    """A 股业绩预告(最新报告期)统计。报告期没给就按日期推:最近一个季末没有记录时回退上一季(最多两跳)。

    🔴 回退也要**说出来**:查了哪些报告期、最后用了哪个,都进 notes —— 否则"回退到上一季"会静默改变页面上的口径。
    """
    today = _sh_today(now)
    asked: list[str] = []
    notes: list[str] = []
    rows: list[dict] = []
    used = ""
    if period:
        asked = [period]
        rows = eastmoney_datacenter("RPT_PUBLIC_OP_NEWPREDICT", columns=PRE_COLUMNS,
                                   filter_str=_filter_str(period),
                                   sort_columns="NOTICE_DATE", sort_types="-1", page_size=500)
        if not rows:
            raise CnIndustryError(f"东财业绩预告:{period} 报告期一条记录都没有(报告期写错 / 该期未开始披露?)")
        used = period
    else:
        for cand in _quarter_ends_before(today):
            asked.append(cand)
            got = eastmoney_datacenter("RPT_PUBLIC_OP_NEWPREDICT", columns=PRE_COLUMNS,
                                       filter_str=_filter_str(cand),
                                       sort_columns="NOTICE_DATE", sort_types="-1", page_size=500)
            if got:
                rows, used = got, cand
                break
        if not rows:
            raise CnIndustryError(f"东财业绩预告:{'/'.join(asked)} 三个报告期都没有记录(接口结构或参数变了?)")
        if used != asked[0]:
            notes.append(f"最近报告期 {asked[0]} 尚无记录,已回退到 {used}(查过:{' → '.join(asked)})")

    # 防御性后过滤:服务端已按 IS_LATEST 过滤,这里再挡一道(字段语义若变,不让历史版本混进统计)。
    not_latest = sum(1 for r in rows if str(r.get("IS_LATEST") or "T") != "T")
    if not_latest:
        rows = [r for r in rows if str(r.get("IS_LATEST") or "T") == "T"]
        notes.append(f"已剔除 {not_latest} 条非最新版本(IS_LATEST≠T)的记录")

    picked, dropped = _dedupe_by_company(rows)
    by_type: dict[str, int] = {}
    for r in picked:
        t = str(r.get("PREDICT_TYPE") or "未标注")
        by_type[t] = by_type.get(t, 0) + 1
    total = len(picked)
    good = sum(by_type.get(t, 0) for t in GOOD_TYPES)
    amp = [v for v in (_num(r.get("ADD_AMP_LOWER")) for r in picked) if v is not None]
    amp_sorted = sorted(amp)

    def _rank(key: Optional[float]) -> Optional[float]:
        return round(key, 2) if key is not None else None

    stats = {
        "companies": total,
        "rows_raw": len(rows),
        "dedup_dropped": dropped,
        "by_type": dict(sorted(by_type.items(), key=lambda kv: -kv[1])),
        "prehappy_pct": round(good / total * 100, 1) if total else None,
        "turnaround_loss": sum(by_type.get(t, 0) for t in TURNAROUND_LOSS),
        "neutral": sum(by_type.get(t, 0) for t in NEUTRAL_TYPES),
        "amp_n": len(amp),
        "amp_median": _rank(statistics.median(amp_sorted)) if amp_sorted else None,
        "amp_p25": _rank(statistics.quantiles(amp_sorted, n=4)[0]) if len(amp_sorted) >= 4 else None,
        "amp_p75": _rank(statistics.quantiles(amp_sorted, n=4)[2]) if len(amp_sorted) >= 4 else None,
        "notice_first": min((str(r.get("NOTICE_DATE") or "")[:10] for r in picked), default=""),
        "notice_last": max((str(r.get("NOTICE_DATE") or "")[:10] for r in picked), default=""),
    }

    def _row(r: dict) -> dict:
        return {
            "code": str(r.get("SECURITY_CODE") or ""), "name": str(r.get("SECURITY_NAME_ABBR") or ""),
            "type": str(r.get("PREDICT_TYPE") or ""), "finance": str(r.get("PREDICT_FINANCE") or ""),
            "amt_lower": _num(r.get("PREDICT_AMT_LOWER")), "amt_upper": _num(r.get("PREDICT_AMT_UPPER")),
            "amp_lower": _num(r.get("ADD_AMP_LOWER")), "amp_upper": _num(r.get("ADD_AMP_UPPER")),
            "notice": str(r.get("NOTICE_DATE") or "")[:10],
        }

    ranked = [r for r in picked if _num(r.get("ADD_AMP_LOWER")) is not None]
    top = [_row(r) for r in sorted(ranked, key=lambda r: _num(r.get("ADD_AMP_LOWER")) or 0.0, reverse=True)[:10]]
    bottom = [_row(r) for r in sorted(ranked, key=lambda r: _num(r.get("ADD_AMP_LOWER")) or 0.0)[:10]]

    return {"today": today, "period": used, "periods_asked": asked, "notes": notes,
            "stats": stats, "top": top, "bottom": bottom,
            "source": "东财数据中心 RPT_PUBLIC_OP_NEWPREDICT(零鉴权;业绩预告)",
            "guard": PRE_GUARD, "errors": []}


#: 三点对比的回看天数(自然日)。**为什么不做"近五年分位"**(2026-10-15 实测,三次改写后的结论):
#:   东财这条接口的时间**按返回行数**涨,而且方差极大 —— 同一个查询可能 4 秒、也可能 44 秒;
#:   16 板块 × 5 年日频 = 1.94 万行,实测整块 30~180 秒(还会撞上 /fetch 的 180 秒上限、随机丢组)。
#:   分位这条路要"一个板块一份完整历史",与这条接口的代价结构天然不合。
#:   ⇒ 换成**三个时点**(当前 / 一个月前 / 一年前),每次只要一行 × 127 个板块 ≈ 5~15 秒且稳定。
#: ⚠️ 面板上必须写清这是"三点对比",不是分位 —— 换算法不换标签是最容易骗到人的那种错。
VAL_LOOKBACK_DAYS: tuple[int, ...] = (30, 365)
VAL_SNAP_WINDOW = 20          # 找"最近一个交易日"的窗口(长假最多 9 天,20 天足够)
VAL_COLUMNS = "BOARD_CODE,BOARD_NAME,TRADE_DATE,PE_TTM,PB_MRQ,TOTAL_MARKET_CAP,NUM,LOSS_COUNT"


def _snapshot_near(target: str, window_days: int = VAL_SNAP_WINDOW) -> tuple[Optional[str], dict[str, dict]]:
    """取 <= target 的**最近一个交易日**的全部板块行:范围过滤 + 倒序,拿第一行那天当快照日。

    🔴 不写死日期:月末 / 季末经常撞周末与长假,写死 `TRADE_DATE='2026-09-30'` 会静默返回空。
    """
    lo = (date.fromisoformat(target) - timedelta(days=window_days)).isoformat()
    rows = eastmoney_datacenter(
        "RPT_VALUEINDUSTRY_DET", columns=VAL_COLUMNS,
        filter_str=f"(TRADE_DATE<='{target}')(TRADE_DATE>='{lo}')",
        sort_columns="TRADE_DATE", sort_types="-1", page_size=200, timeout=20)
    if not rows:
        return None, {}
    d = str(rows[0].get("TRADE_DATE") or "")[:10]
    return d, {str(r.get("BOARD_CODE")): r for r in rows if str(r.get("TRADE_DATE") or "")[:10] == d}


def cn_industry_valuation(now: Optional[datetime] = None) -> dict:
    """东财板块估值(焦点板块):PE(TTM)/PB 现值 + **一个月前 / 一年前**三点对比 + 亏损家数占比(盈利面)。

    为什么对 A 股算产业信号:"这条链现在贵不贵、盈利面宽不宽"是产业位置的读数 ——
    PE 一年内的变化能看出市场在给这条链溢价还是折价,亏损家数占比则是景气本身。
    """
    today = _sh_today(now)
    snap_date, boards = _snapshot_near(today)
    if not boards:
        raise CnIndustryError("东财板块估值:最新快照一条都没有(接口结构或参数变了?)")
    if len(boards) < 50:
        raise CnIndustryError(f"东财板块估值:{snap_date} 只返回 {len(boards)} 个板块(应有上百个,结构可能变了)")

    errors: list[str] = []
    notes: list[str] = []
    points: dict[int, tuple[Optional[str], dict[str, dict]]] = {}
    for back in VAL_LOOKBACK_DAYS:
        target = (date.fromisoformat(snap_date) - timedelta(days=back)).isoformat()
        try:
            d, rows = _snapshot_near(target)
        except Exception as e:  # noqa: BLE001 — 一个时点失败不影响其它读数
            errors.append(f"{back} 天前({target})的板块快照取数失败:{type(e).__name__}: {str(e)[:140]}")
            d, rows = None, {}
        if not rows:
            notes.append(f"{back} 天前({target})没有可用快照(窗口内无交易日 / 该日无数据),该时点留空")
        points[back] = (d, rows)

    def _pe_of(rows: dict[str, dict], code: str) -> Optional[float]:
        return _num((rows.get(code) or {}).get("PE_TTM"))

    items: list[dict] = []
    for code in FOCUS_BOARDS:
        base = boards.get(code)
        if not base:
            errors.append(f"{code}:最新快照里没有这个板块(改名 / 退市?),未纳入")
            continue
        pe = _num(base.get("PE_TTM"))
        num = _num(base.get("NUM"))
        loss = _num(base.get("LOSS_COUNT"))
        pe_1m = _pe_of(points.get(30, (None, {}))[1], code)
        pe_1y = _pe_of(points.get(365, (None, {}))[1], code)
        pb = _num(base.get("PB_MRQ"))
        items.append({
            "code": code, "name": str(base.get("BOARD_NAME") or code), "date": snap_date,
            "pe_ttm": round(pe, 1) if pe is not None else None,
            "pe_1m": round(pe_1m, 1) if pe_1m is not None else None,
            "pe_1m_date": points.get(30, (None, {}))[0],
            "pe_1y": round(pe_1y, 1) if pe_1y is not None else None,
            "pe_1y_date": points.get(365, (None, {}))[0],
            # PE 一年变化:价格与盈利一起变,不是涨幅,也不是业绩增速(两个读数都要各自标明)
            "pe_chg_1y_pct": (round((pe / pe_1y - 1) * 100, 1) if (pe is not None and pe_1y and pe_1y > 0) else None),
            "pb_mrq": round(pb, 2) if pb is not None else None,
            "companies": int(num) if num else None,
            "loss_count": int(loss) if loss is not None else None,
            "loss_pct": round(loss / num * 100, 1) if (loss is not None and num) else None,
            "market_cap": _num(base.get("TOTAL_MARKET_CAP")),
        })
    if not items:
        raise CnIndustryError("东财板块估值:焦点板块一个都没取到:" + "; ".join(errors)[:200])
    return {"today": today, "snapshot_date": snap_date, "boards_total": len(boards),
            "items": items, "errors": errors, "notes": notes,
            "source": "东财数据中心 RPT_VALUEINDUSTRY_DET(零鉴权;板块整体法估值;三点对比)",
            "guard": VAL_GUARD}
