"""同花顺官方数据 API:涨停池 / 行业指数(在 `sources/fuyao.py` 的传输层之上)。

为什么单独一个模块:**打板这块的接口与"炸板 / 估值 / 竞价"那几块由不同的人并行改**,
共用一个 fuyao.py 时,一边部署就会把另一边的函数覆盖掉(2026-10-16 00:13 实测发生过一次:
`fuyao.py` 被覆盖成没有 `limit_up_pool` 的版本,涨停池静默降级回 dataapi)。
这里只依赖 fuyao.py 的**传输与鉴权**(`_api_get` / `_items` / `configured`),两边不再互踩。

口径要点(2026-10-16 实测):
  - `continue_day_cnt` 就是**连续**连板数(新华文轩「14天10板」官方给 2,与腾讯日线现算逐只一致)
    ⇒ 用官方池时不必再逐只取日线;
  - 官方池**不含**成交额 / 换手 / 流通市值 / 行业(那几列由腾讯快照与 fuyao_industry 补);
  - 🔴 **未开盘的日期**:官方会把**最近一个交易日**的池子回给你,且响应里没有"数据日"可核
    (`timestamp` 只是请求时刻)⇒ 调用方必须自己按数据日把关,别拿昨天的冒充今天。
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from sources import fuyao


def _items(data: object) -> list:
    """信封里的列表:池子类接口放在 data.item(与 fuyao.py 同一套;这里自己留一份,少依赖它的私有函数)。"""
    if isinstance(data, dict):
        items = data.get("item")
        return items if isinstance(items, list) else []
    return data if isinstance(data, list) else []


def _date_ms(date: str) -> int:
    """交易日 → 上海时区零点的**毫秒**时间戳(池子类接口的口味:date_ms)。"""
    d = fuyao._fmt(date, "iso")
    y, m, dd = (int(x) for x in d.split("-"))
    return int(datetime(y, m, dd, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000)


def limit_up_pool(date: str, max_pages: int = 5) -> list[dict]:
    """涨停池(同花顺官方口径):逐只给 价格 / 涨停时间(首封) / 题材 / 连续连板数 / 封单额(当前 + 峰值)。

    归一化形状(与仓库 `ths_limit_up_pool` 的字段名一套):
      code / name / price / pct / first_seal(HH:MM) / reason / limit_days / boards_text
      / seal_fund(当前封单额,元) / max_seal_fund(峰值,元) / is_st / is_new

    ⚠️ 非交易日 / 超出保留期:官方返回 **0 条**(不是报错)⇒ 调用方按"这一天没有数据"处理,
       不能读成"0 家涨停"(空池语义在映射层)。
    """
    rows: list[dict] = []
    page = 1
    while page <= max_pages:
        data = fuyao._api_get("/api/a-share/special-data/limit-up-pool",
                              {"date_ms": _date_ms(date), "page": page, "size": 200,
                               "sort_field": "continue_day_cnt", "sort_dir": "desc"})
        items = _items(data)
        for it in items:
            if not isinstance(it, dict) or not it.get("ticker"):
                continue
            cnt = it.get("continue_day_cnt")
            rows.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""),
                         "price": it.get("last_price"), "pct": it.get("price_change_ratio_pct"),
                         "first_seal": str(it.get("limit_up_time") or ""), "reason": str(it.get("limit_up_reason") or ""),
                         "limit_days": int(cnt) if isinstance(cnt, (int, float)) and cnt >= 1 else None,
                         "boards_text": str(it.get("continue_day_text") or ""),
                         "seal_fund": it.get("seal_money"), "max_seal_fund": it.get("max_seal_money"),
                         "is_st": bool(it.get("is_st")), "is_new": bool(it.get("is_new"))})
        pages = (data.get("pagination") or {}).get("pages") if isinstance(data, dict) else 0
        if not items or not isinstance(pages, int) or page >= pages:
            break
        page += 1
    rows.sort(key=lambda r: (-(r.get("limit_days") or 0), r["code"]))
    return rows


def industry_index_list(prefix: Optional[str] = None) -> list[dict]:
    """同花顺行业指数清单(tag=industry,一次全量、无分页)。

    实测 320 个:**90 个一级行业**(`881xxx.TI`,如 影视院线 / 化学制药 / 元件)、230 个更细的分级(`884xxx.TI`)。
    `prefix` 给定则只留该前缀(行业归属只用一级,粒度对得上"行业"这一列)。
    """
    data = fuyao._api_get("/api/a-share-index/catalog/ths-index-list", {"tag": "industry"}, timeout=30)
    rows = [r for r in _items(data) if isinstance(r, dict) and r.get("thscode")]
    return [r for r in rows if not prefix or str(r["thscode"]).startswith(prefix)]


def index_constituents(thscode: str) -> list[dict]:
    """单个指数的成分股清单([{thscode, ticker, name}]);单次只收一个指数,不接受逗号。"""
    data = fuyao._api_get("/api/a-share-index/constituents/ths-stock-list",
                          {"thscode": str(thscode).strip().upper()}, timeout=30)
    return [r for r in _items(data) if isinstance(r, dict) and r.get("ticker")]


def limit_down_pool(date: str, max_pages: int = 5) -> list[dict]:
    """跌停池(官方口径):first_limit_time / last_limit_time(首次与最后跌停时间,HH:MM)+ 价格 / 涨跌幅 / 换手。

    ⚠️ 官方跌停池**不含 ST**、也没有"连跌天数"(那两样我们另算)—— 口径差异写进 note,别当成同一份名单。
    """
    rows: list[dict] = []
    page = 1
    while page <= max_pages:
        data = fuyao._api_get("/api/a-share/special-data/limit-down-pool",
                              {"date_ms": _date_ms(date), "page": page, "size": 200,
                               "sort_field": "last_limit_time", "sort_dir": "desc"})
        items = _items(data)
        for it in items:
            if not isinstance(it, dict) or not it.get("ticker"):
                continue
            rows.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""),
                         "price": it.get("last_price"), "pct": it.get("price_change_ratio_pct"),
                         "turnover": it.get("turnover_ratio_pct"),
                         "first_limit_time": str(it.get("first_limit_time") or ""),
                         "last_limit_time": str(it.get("last_limit_time") or "")})
        pages = (data.get("pagination") or {}).get("pages") if isinstance(data, dict) else 0
        if not items or not isinstance(pages, int) or page >= pages:
            break
        page += 1
    rows.sort(key=lambda r: str(r.get("last_limit_time") or ""), reverse=True)
    return rows


def hot_stock_list(period: str = "day", limit: int = 100) -> list[dict]:
    """热股榜(官方):{code, name, rank, heat(热度值;上游是字符串), rank_chg, rank_trend}。

    period: `day`(24 小时榜)/ `hour`(小时榜);上限 100 条。
    ⚠️ 官方榜**不带行情**(价格 / 涨跌幅)—— 要那两列由调用方补(见 eastmoney.em_hot_rank 的腾讯补数)。
    """
    data = fuyao._api_get("/api/a-share/special-data/hot-stock-list",
                          {"type": "day" if str(period).lower() in ("day", "24h") else "hour",
                           "limit": max(1, min(int(limit), 100))}, timeout=30)
    out = []
    for it in _items(data):
        if not isinstance(it, dict) or not it.get("ticker"):
            continue
        heat = str(it.get("heat") or "").strip()
        out.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""),
                    "rank": it.get("rank"), "heat": float(heat) if heat.replace(".", "", 1).isdigit() else None,
                    "rank_chg": it.get("rank_change"), "rank_trend": str(it.get("rank_trend") or "")})
    return out


def _f(v) -> Optional[float]:
    """官方龙虎榜/竞价类字段**是字符串**(实测 '0.100215' / '13010396.86')⇒ 统一成 float,不成就 None。"""
    s = str(v).strip() if v is not None else ""
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def skyrocket_list(period: str = "day", limit: int = 30) -> list[dict]:
    """人气**飙升**榜(官方):{code, name, rank, heat, rank_chg, rank_trend}。

    ⚠️ 与热股榜一样**只有当前值**(没有日期入参、没有历史)⇒ 页面必须按「此刻快照」标,不能当成业务日那天的榜。
    """
    data = fuyao._api_get("/api/a-share/special-data/skyrocket-list",
                          {"type": "day" if str(period).lower() in ("day", "24h") else "hour",
                           "limit": max(1, min(int(limit), 100))}, timeout=30)
    out = []
    for it in _items(data):
        if not isinstance(it, dict) or not it.get("ticker"):
            continue
        heat = str(it.get("heat") or "").strip()
        out.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""), "rank": it.get("rank"),
                    "heat": float(heat) if heat.replace(".", "", 1).isdigit() else None,
                    "rank_chg": it.get("rank_change"), "rank_trend": str(it.get("rank_trend") or "")})
    return out


def dragon_tiger_list(date: str, board_type: str = "all") -> dict:
    """龙虎榜(官方):个股榜 + 游资榜。返回 {trade_date, stock_count, count, stocks, hot_money}。

    个股行(数值已转 float):`net_value`(净买额,元)/`buy_value`/`sell_value`/**`hot_money_net_value`(游资净买额,元)**/
    `change`(涨跌幅,小数)/`net_rate`/`hot_rank`(人气排名)/`limit_reason`(上榜原因)/`concept_list`([{name}])/`range_days`。
    ⚠️ 上游这些字段是**字符串**(实测),不转就会在映射层被当成 None 静默丢掉。
    """
    data = fuyao._api_get("/api/a-share/special-data/dragon-tiger-list",
                          {"date": fuyao._fmt(date, "iso"), "board_type": board_type, "page": 1, "size": 200}, timeout=30)
    if not isinstance(data, dict):
        return {}

    def norm(r: dict) -> dict:
        out = dict(r)
        for k in ("net_value", "buy_value", "sell_value", "hot_money_net_value", "net_rate", "change", "hot_rank", "range_days"):
            if k in out:
                out[k] = _f(out[k])
        return out

    return {"trade_date": data.get("trade_date"), "stock_count": data.get("stock_count"), "count": data.get("count"),
            "stocks": [norm(r) for r in (data.get("stock_items") or []) if isinstance(r, dict)],
            "hot_money": [norm(r) for r in (data.get("hot_money_items") or []) if isinstance(r, dict)]}


def limit_up_ladder() -> dict:
    """连板天梯(官方,近 30 个交易日):{dates, by_date:{date: {board: [{code,name,board_num,seal_nextday}]}}, board_caps}。

    `seal_nextday` = **次日是否又涨停**(最新一天是 None,还没到次日)。
    ⚠️ 上游文档写「每档最多 4 只」——**实测不成立**(2026-10-14 的 2 板档返回 11 只,且与我们按池子自算的分层逐档吻合)
    ⇒ 档位**家数按实际返回**读,`board_caps` 别当上限(实测记录见 sources/fuyao_board.py 模块说明)。
    """
    data = fuyao._api_get("/api/a-share/special-data/limit-up-ladder", {}, timeout=30)
    if not isinstance(data, dict):
        return {}
    win = data.get("window") or {}
    by_date: dict = {}
    for it in _items(data):
        if not isinstance(it, dict) or not it.get("date"):
            continue
        by_date[str(it["date"])[:10]] = {str(k): [r for r in (v or []) if isinstance(r, dict)]
                                         for k, v in (it.get("boards") or {}).items()}
    return {"dates": [str(d)[:10] for d in (win.get("date_list") or [])], "by_date": by_date,
            "board_caps": {str(k): v for k, v in (win.get("board_caps") or {}).items()}}


def auction_benchmark(date: str) -> dict:
    """短线风向标竞价基准(某交易日):{date, items:[{code, name, auction_pct(竞价涨幅 %), tags[]}]}。

    该日竞价还没出时 `items` 为空(**不是报错**)⇒ 调用方按"这一天还没有竞价基准"处理。
    """
    data = fuyao._api_get("/api/a-share/auction/short-term-benchmark", {"date": fuyao._fmt(date, "iso")}, timeout=30)
    if not isinstance(data, dict):
        return {}
    items = []
    for it in _items(data):
        if not isinstance(it, dict) or not it.get("ticker"):
            continue
        items.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""),
                      "auction_pct": it.get("auction_pct"), "tags": [str(t) for t in (it.get("tags") or [])]})
    return {"date": (str(data.get("date") or "")[:10] or None), "items": items}


def auction_snapshot(codes: list, stage: str = "final") -> dict:
    """集合竞价快照(按代码批量,单次最多 100 只):{phase, data_status, items:[...]}。

    ⚠️ `data_status` 是 `not_ready` 时字段可能还没算好(非竞价时段常见):调用方如实标注,别当"竞价是 0"。
    """
    wanted = [str(c).strip() for c in (codes or []) if str(c).strip()][:100]
    if not wanted:
        return {}
    ths = ",".join(c if "." in c else fuyao._thscode(c) for c in wanted)
    data = fuyao._api_get("/api/a-share/auction/snapshot", {"thscodes": ths, "stage": stage}, timeout=30)
    if not isinstance(data, dict):
        return {}
    items = []
    for it in _items(data):
        if not isinstance(it, dict) or not it.get("ticker"):
            continue
        items.append({"code": str(it["ticker"]), "name": str(it.get("name") or ""),
                      "auction_price": it.get("auction_price"), "auction_pct": it.get("auction_pct"),
                      "auction_amount": it.get("auction_amount"), "auction_volume": it.get("auction_volume"),
                      "auction_unmatched": it.get("auction_unmatched"), "auction_volume_ratio": it.get("auction_volume_ratio"),
                      "auction_yesterday_ratio_pct": it.get("auction_yesterday_ratio_pct")})
    return {"phase": str(data.get("auction_phase") or ""), "data_status": str(data.get("data_status") or ""), "items": items}


def anomaly_reasons(tag_codes: str = "LIMIT_UP,LIMIT_DOWN,SHARP_RISE,SHARP_FALL") -> list[dict]:
    """当日个股异动原因(官方,**只有当日**:没有日期入参):[{code, name, content, keywords[]}]。

    ⚠️ 盘前 / 非交易时段返回空列表;要看"某个交易日的涨停原因"用涨停池的 `limit_up_reason`(见 limit_up_pool)。
    """
    data = fuyao._api_get("/api/a-share/special-data/anomaly-analysis-list", {"tag_codes": tag_codes}, timeout=30)
    out = []
    for it in (_items(data) if isinstance(data, dict) else []):
        if not isinstance(it, dict):
            continue
        code = str(it.get("stock_code") or it.get("thscode") or it.get("ticker") or "").split(".")[0]
        if not code:
            continue
        out.append({"code": code, "name": str(it.get("stock_name") or it.get("name") or ""),
                    "content": str(it.get("analysis_content") or "")[:400],
                    "keywords": [str(k) for k in (it.get("keyword_list") or [])]})
    return out


#: 上期所逐日行情文件里没有、但官方主连有的品种:代码 → 主连名(用来在 88 条主连清单里找 thscode)
FUTURES_MAIN_NAMES = {"SI": "工业硅主连", "PS": "多晶硅主连", "SF": "硅铁主连", "SM": "锰硅主连"}


def futures_main_series(variety: str, limit: int = 100) -> dict:
    """期货**主力连续合约**日线(官方):{thscode, name, rows:[{date, close}]},找不到返回 {}。

    用途:广期所那两个品种(工业硅 SI / 多晶硅 PS)在上期所逐日行情文件里没有,而官方主连有
    (`SIZL.GFE` / `PSZL.GFE`,一次给最近 100 根)。
    🔴 口径与"当日持仓量最大的主力合约"**不同**:主连是连续合约,换月不跳空(两边都写进各自的 note)。
    """
    want = FUTURES_MAIN_NAMES.get(str(variety).upper())
    if not want:
        return {}
    lst = fuyao._api_get("/api/futures/contracts/main-continuous-list", {}, timeout=30)
    hit = next((x for x in _items(lst) if isinstance(x, dict) and str(x.get("name") or "") == want), None)
    if not hit or not hit.get("thscode"):
        return {}
    bars = fuyao._api_get("/api/futures/prices/daily", {"thscode": str(hit["thscode"])}, timeout=30)
    rows = []
    for it in (_items(bars) if isinstance(bars, dict) else []):
        if not isinstance(it, dict):
            continue
        ts, close = it.get("timestamp"), _f(it.get("close_price"))
        if not isinstance(ts, (int, float)) or close is None:
            continue
        from datetime import datetime
        from zoneinfo import ZoneInfo
        rows.append({"date": datetime.fromtimestamp(ts / 1000, tz=ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d"), "close": close})
    if not rows:
        return {}
    rows.sort(key=lambda r: r["date"])
    return {"thscode": str(hit["thscode"]), "name": str(hit.get("name") or ""), "rows": rows[-int(limit):]}
