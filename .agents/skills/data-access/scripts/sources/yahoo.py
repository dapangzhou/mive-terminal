"""Yahoo Finance 源(B 级:非官方接口,个人研究用):chart K 线与分红拆股事件(美股 / 港股,零 crumb)/ quoteSummary(关键指标 / 分析师预期 / 机构持仓)/ fundamentals-timeseries 财报 / 期权链(美股)/ 新闻搜索。移植自 global-stock-data §2 / §4.3-4.6 / §6.2 / §8.2。
crumb 会话与 raw 落盘见 _http.yahoo_*。"""
from __future__ import annotations

import os
import re
import sys
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import UA  # noqa: E402
from sources._http import http_get, http_json, norm_hk, record_raw, us_ticker_for, yahoo_get, yahoo_quote_summary, yahoo_session  # noqa: E402


def yahoo_symbol(symbol: str, market: str = "US") -> str:
    if market == "HK":
        return f"{int(norm_hk(symbol)):04d}.HK"
    return us_ticker_for("yahoo", symbol)   # BRK.B → BRK-B


def _raw(d: dict, key: str):
    v = (d or {}).get(key, {})
    return v.get("raw") if isinstance(v, dict) else v


# ===== K 线与周期换算移植自 global-stock-data v2.2.0 §2.1(2026-10-14 升级;原 v2.0.3 版用 range= 直取、按 UTC 折算日期) =====
_YAHOO_INTRADAY = {"1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h", "4h"}


def _yahoo_exchange_tz(meta: dict, intraday: bool):
    """K 线日期按交易所当地时间算,与使用者电脑的时区无关。"""
    try:
        from zoneinfo import ZoneInfo          # Python 3.9+;Windows 需另装 tzdata
        return ZoneInfo(meta["exchangeTimezoneName"]), 0
    except Exception:
        # 退回固定偏移:gmtoffset 是「当前」偏移,跨夏令时会差 1 小时。
        # 日/周/月线的时间戳落在当地 00:00–16:00 之间,再加 3 小时可吸收这 1 小时误差。
        tz = timezone(timedelta(seconds=meta.get("gmtoffset") or 0))
        return tz, (0 if intraday else 3 * 3600)


def _yahoo_range_start(range_: str):
    """range_ → 起始日(UTC 日期),供周/月/季线换算成起止日期用。"""
    import calendar
    today = datetime.now(timezone.utc).date()
    if range_ == "ytd":
        return today.replace(month=1, day=1)
    m = re.fullmatch(r"(\d+)(d|mo|y)", str(range_))
    if not m:
        raise ValueError(f"range_ 取 1d/5d/1mo/3mo/6mo/1y/2y/5y/10y/ytd/max,收到 {range_!r}")
    n, unit = int(m.group(1)), m.group(2)
    if unit == "d":
        return today - timedelta(days=n)
    k = today.year * 12 + today.month - 1 - n * (12 if unit == "y" else 1)
    y, mth = k // 12, k % 12 + 1
    return today.replace(year=y, month=mth, day=min(today.day, calendar.monthrange(y, mth)[1]))


def yahoo_kline(symbol: str, market: str = "US", interval: str = "1d", range_: str = "6mo",
                start: Optional[str] = None, end: Optional[str] = None) -> list[dict]:
    """chart v8(零 crumb):[{date, open, high, low, close, volume, adj_close?}],区间内没有交易返回 []。

    start / end: "YYYY-MM-DD"(按**交易所当地日期**),给了任一个就按起止日期取(忽略 range_);
    只给 end = 从最早一根取到 end。日线、分钟线含 start、end 当天。
    周/月/季线由日线按交易所当地日历合并(日期标签是周期第一天),每根都是完整周期。

    🔴 v2.2.0 相对旧实现修的三处(上游逐条实测):
    ① Yahoo 的 `range=max` 会无视 interval 退成月线/季线(AAPL 只回 169 根季线),所以 max 改用起止时间请求;
    ② 日期原来按 UTC 折算,港股日 K 时间戳在 01:30 UTC,换纽约时区看会显示成前一天 ⇒ 改按交易所时区;
    ③ 周/月/季线不直接用 Yahoo 原生(Yahoo 在节假日开头那周会拿上周收盘当开盘、末尾多一根只含最新一天的 bar),
       改由日线按交易所当地日历合并。
    """
    import time
    sym = yahoo_symbol(symbol, market)
    intraday = interval in _YAHOO_INTRADAY

    def _day(s, name):
        try:
            return datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            raise ValueError(f"{name} 要写成 YYYY-MM-DD,收到 {s!r}") from None

    d0 = _day(start, "start") if start else None
    d1 = _day(end, "end") if end else None
    if d0 and d1 and d0 > d1:
        raise ValueError(f"start {start} 晚于 end {end}")
    # 当地日期最多比 UTC 日期早一天(新西兰开盘时 UTC 还是前一天),超过一天才算未来
    if d0 and d0.timestamp() - 86400 > time.time():
        raise ValueError(f"start {start} 在未来")

    if interval in ("1wk", "1mo", "3mo"):
        def _first(d):          # d 所在周期的第一天
            if interval == "1wk":
                return d - timedelta(days=d.weekday())
            return d.replace(month=(d.month - 1) // (3 if interval == "3mo" else 1)
                             * (3 if interval == "3mo" else 1) + 1, day=1)

        def _next(d):           # 下一个周期的第一天
            if interval == "1wk":
                return d + timedelta(days=7)
            k = d.year * 12 + d.month - 1 + (3 if interval == "3mo" else 1)
            return d.replace(year=k // 12, month=k % 12 + 1, day=1)

        if not (d0 or d1) and range_ != "max":
            d0 = datetime.combine(_yahoo_range_start(range_), datetime.min.time(), timezone.utc)
        s0 = _first(d0.date()).isoformat() if d0 else None
        s1 = (_next(_first(d1.date())) - timedelta(days=1)).isoformat() if d1 else None
        daily = yahoo_kline(symbol, market, "1d", range_="max", start=s0, end=s1)
        bars: dict[str, dict] = {}
        for x in daily:
            k = _first(datetime.strptime(x["date"], "%Y-%m-%d").date()).isoformat()
            b = bars.get(k)
            if b is None:
                bars[k] = dict(x, date=k)
                continue
            b["high"] = max(v for v in (b["high"], x["high"]) if v is not None) \
                if (b["high"] is not None or x["high"] is not None) else None
            b["low"] = min(v for v in (b["low"], x["low"]) if v is not None) \
                if (b["low"] is not None or x["low"] is not None) else None
            b["close"] = x["close"]
            b["volume"] += x["volume"]
            if "adj_close" in x:
                b["adj_close"] = x["adj_close"]
        return list(bars.values())

    lo = d0.strftime("%Y-%m-%d") if d0 else None
    hi = d1.strftime("%Y-%m-%d") if d1 else None
    params: dict[str, Any] = {"interval": interval, "events": "div,split"}
    if d0 or d1:
        # 起点往前放宽:亚太的时间戳落在 UTC 前一天(东京 00:00Z、悉尼 23:00Z、新西兰最早 21:00Z),
        # 分钟线只放宽 14 小时,免得把 60 天窗口的第一天挤出去。终点:日线放宽 2 天;分钟线放宽 30 小时
        # ——期货(CL=F 等)按纽约时间交易到当地午夜,即 UTC 次日 04:00–05:00。精确范围由下面按交易所当地日期再筛
        pad = timedelta(hours=14) if intraday else timedelta(days=1)
        params["period1"] = int((d0 - pad).timestamp()) if d0 else -2208988800  # 1900-01-01
        if intraday:            # 放宽的部分不能超出 Yahoo 的分钟线窗口,否则整个请求被拒
            days = {"1m": 30, "60m": 730, "1h": 730, "4h": 730}.get(interval, 60)
            edge = int(time.time()) - days * 86400 + 600
            for d, name, v in ((d0, "start", start), (d1, "end", end)):
                if d and d.timestamp() + 86400 <= edge:
                    raise ValueError(f"{interval} 线 Yahoo 只给最近 {days} 天,{name} {v} 超出范围")
            params["period1"] = max(params["period1"], edge)
        tail = timedelta(hours=30) if intraday else timedelta(days=2)
        params["period2"] = min(int((d1 + tail).timestamp()) if d1 else 2**31, int(time.time()))
        if params["period1"] >= params["period2"]:
            return []           # start 是今天或明天(按 UTC),还没有成交
        if interval == "1m" and params["period2"] - params["period1"] > 8 * 86400:
            raise ValueError("1m 线 Yahoo 一次最多取约 7 天,请同时给 start 和 end,跨度不超过 7 天")
    elif range_ == "max":
        if intraday:
            raise ValueError("分钟/小时线没有全部历史(Yahoo 分钟线只给最近 60 天,1m 30 天,1h / 4h 730 天),请用 range_ 或 start/end")
        params["period1"], params["period2"] = -2208988800, int(time.time())
    else:
        params["range"] = range_

    r = http_get(f"https://query2.finance.yahoo.com/v8/finance/chart/{sym}", params=params,
                 headers={"User-Agent": UA}, timeout=20)
    if r.status_code == 404:
        raise ValueError(f"Yahoo 找不到 {sym!r}(代码不对或已退市)")
    if r.status_code in (400, 422):        # 参数不被接受(如分钟线超出 60 天窗口)
        try:
            desc = ((r.json().get("chart") or {}).get("error") or {}).get("description")
        except ValueError:
            desc = None
        if desc and desc.startswith("Data doesn't exist"):
            return []           # 区间早于上市或晚于最新交易日,和节假日一样视为「没有交易」
        raise ValueError(f"Yahoo 拒绝该请求:{desc or r.text[:200]}")
    r.raise_for_status()

    chart = ((r.json().get("chart") or {}).get("result") or [None])[0] or {}
    meta = chart.get("meta") or {}
    timestamps = chart.get("timestamp") or []
    indicators = chart.get("indicators") or {}
    quote = (indicators.get("quote") or [{}])[0]
    adj = ((indicators.get("adjclose") or [{}])[0]).get("adjclose")
    tz, nudge = _yahoo_exchange_tz(meta, intraday)
    live_ts = meta.get("regularMarketTime")
    fmt = "%Y-%m-%d %H:%M" if intraday else "%Y-%m-%d"

    def _local(ts):
        # 最新一根的时间戳是真实成交时间,用当前偏移换算本来就准,不加修正量
        return datetime.fromtimestamp(ts + (0 if ts == live_ts else nudge), tz)

    def _v(key, i):
        x = (quote.get(key) or [None] * len(timestamps))[i]
        # Yahoo 内部按单精度存价格(7786.36 会变成 7786.3599…),保留 7 位有效数字去掉噪声;
        # 不能一律只留 2 位小数——港股仙股、汇率有 3 位以上小数
        return float(f"{x:.7g}") if x is not None else None

    out: list[dict] = []
    for i, ts in enumerate(timestamps):
        close = _v("close", i)
        if close is None:          # 停牌/缺失的 bar 直接跳过,不用 0 冒充价格
            continue
        row: dict[str, Any] = {
            "date": _local(ts).strftime(fmt),
            "open": _v("open", i), "high": _v("high", i), "low": _v("low", i),
            "close": close,
            "volume": int((quote.get("volume") or [0] * len(timestamps))[i] or 0),
        }
        if adj and adj[i] is not None:
            row["adj_close"] = float(f"{adj[i]:.7g}")    # 含分红再投资的复权收盘
        if (hi and row["date"][:10] > hi) or (lo and row["date"][:10] < lo):
            continue
        if out and out[-1]["date"] == row["date"]:
            out[-1] = row       # 盘中最后一根偶尔与上一根同日,保留较新的
        else:
            out.append(row)
    return out


def key_statistics(symbol: str, market: str = "US") -> dict:
    data = yahoo_quote_summary(yahoo_symbol(symbol, market), ["financialData", "defaultKeyStatistics", "summaryDetail"])
    fd, ks, sd = data.get("financialData", {}), data.get("defaultKeyStatistics", {}), data.get("summaryDetail", {})
    # 🔴 产品口径：不输出分析师目标价 / 评级（targetHigh/Low/MeanPrice、recommendationKey、numberOfAnalystOpinions）。
    #    financialData 模块里本来就带着它们，raw 落盘是原样存证，但映射后的结果与证据里一律不出现。
    return {"current_price": _raw(fd, "currentPrice"), "trailing_pe": _raw(sd, "trailingPE"), "forward_pe": _raw(ks, "forwardPE"),
            "peg_ratio": _raw(ks, "pegRatio"), "price_to_book": _raw(ks, "priceToBook"), "enterprise_value": _raw(ks, "enterpriseValue"), "ev_to_ebitda": _raw(ks, "enterpriseToEbitda"),
            "ev_to_revenue": _raw(ks, "enterpriseToRevenue"), "profit_margin": _raw(ks, "profitMargins"), "operating_margin": _raw(fd, "operatingMargins"), "gross_margin": _raw(fd, "grossMargins"),
            "return_on_equity": _raw(fd, "returnOnEquity"), "return_on_assets": _raw(fd, "returnOnAssets"), "earnings_growth": _raw(fd, "earningsGrowth"), "revenue_growth": _raw(fd, "revenueGrowth"),
            "beta": _raw(ks, "beta"), "short_ratio": _raw(ks, "shortRatio"), "dividend_yield": _raw(sd, "dividendYield"), "payout_ratio": _raw(ks, "payoutRatio"), "market_cap": _raw(sd, "marketCap"),
            "total_revenue": _raw(fd, "totalRevenue"), "total_cash": _raw(fd, "totalCash"), "total_debt": _raw(fd, "totalDebt"), "financial_currency": fd.get("financialCurrency"), "symbol": yahoo_symbol(symbol, market)}


def analyst_estimates(symbol: str, market: str = "US") -> dict:
    # 🔴 不请求 upgradeDowngradeHistory：逐家机构「上调至买入」属于个股评级赋予，产品红线不提供。
    #    recommendationTrend 是机构评级的聚合篇数，与 em_reports 的评级分布同口径，属于合法证据，保留。
    data = yahoo_quote_summary(yahoo_symbol(symbol, market), ["earningsTrend", "recommendationTrend", "earnings", "earningsHistory"])
    eps_trend = [{"period": t.get("period"), "end_date": t.get("endDate"), "eps_estimate": _raw(t.get("earningsEstimate") or {}, "avg"), "eps_high": _raw(t.get("earningsEstimate") or {}, "high"),
                  "eps_low": _raw(t.get("earningsEstimate") or {}, "low"), "revenue_estimate": _raw(t.get("revenueEstimate") or {}, "avg"), "num_analysts": _raw(t.get("earningsEstimate") or {}, "numberOfAnalysts"),
                  "growth": _raw(t, "growth")} for t in (data.get("earningsTrend") or {}).get("trend") or []]
    rating_trend = [{"period": r.get("period"), "strong_buy": r.get("strongBuy"), "buy": r.get("buy"), "hold": r.get("hold"), "sell": r.get("sell"), "strong_sell": r.get("strongSell")}
                    for r in (data.get("recommendationTrend") or {}).get("trend") or []]
    eh = [{"quarter": _raw(h, "quarter") and datetime.fromtimestamp(_raw(h, "quarter"), timezone.utc).strftime("%Y-%m-%d"), "eps_actual": _raw(h, "epsActual"), "eps_estimate": _raw(h, "epsEstimate"), "surprise_pct": _raw(h, "surprisePercent")}
          for h in (data.get("earningsHistory") or {}).get("history") or []]
    # 报告币种:港股 / 中概常以人民币列报(0700.HK 的 EPS 预期是人民币,不是港元)。earnings.financialCurrency 优先,退到 earningsHistory 行内 currency
    hist_ccy = next((h.get("currency") for h in (data.get("earningsHistory") or {}).get("history") or [] if isinstance(h, dict) and h.get("currency")), None)
    fin_ccy = (data.get("earnings") or {}).get("financialCurrency") or hist_ccy
    return {"eps_trend": eps_trend, "rating_trend": rating_trend, "earnings_history": eh, "financial_currency": fin_ccy}


def institutional_holders(symbol: str, market: str = "US") -> dict:
    data = yahoo_quote_summary(yahoo_symbol(symbol, market), ["institutionOwnership", "majorHoldersBreakdown"])
    mhb = data.get("majorHoldersBreakdown", {})
    overview = {"insiders_pct": _raw(mhb, "insidersPercentHeld"), "institutions_pct": _raw(mhb, "institutionsPercentHeld"), "institutions_float_pct": _raw(mhb, "institutionsFloatPercentHeld"),
                "institutions_count": _raw(mhb, "institutionsCount")}
    top = [{"name": h.get("organization"), "shares": _raw(h, "position"), "value": _raw(h, "value"), "pct_held": _raw(h, "pctHeld"), "report_date": (h.get("reportDate") or {}).get("fmt") if isinstance(h.get("reportDate"), dict) else None}
           for h in ((data.get("institutionOwnership") or {}).get("ownershipList") or [])[:10]]
    return {"overview": overview, "top_holders": top}


# fundamentals-timeseries 的科目键(不带 annual / quarterly / trailing 前缀);资产负债表是时点数,没有 trailing(近四季)口径。
TS_FLOW_KEYS = ("TotalRevenue", "GrossProfit", "OperatingIncome", "NetIncome", "DilutedEPS", "EBITDA", "OperatingCashFlow", "CapitalExpenditure", "FreeCashFlow")
TS_STOCK_KEYS = ("TotalAssets", "TotalLiabilitiesNetMinorityInterest", "StockholdersEquity", "CashAndCashEquivalents", "TotalDebt")
TS_PERIODS = {"annual": "全年", "quarterly": "单季", "trailing": "近四季"}


def financial_timeseries_yahoo(symbol: str, market: str = "US", period: str = "annual") -> dict:
    """Yahoo fundamentals-timeseries(替换已下线的 quoteSummary 三表模块):period = annual 全年 / quarterly 单季 / trailing 近四季合计。
    Yahoo 只回最近约 4 个年度、5 个季度;每个值自带报告期末(as_of)、口径(12M / 3M / TTM)和列报币种(港股公司常以人民币列报)。
    {period, symbol, items: {科目: [{as_of, period_type, currency, value}]}}。没有的科目不出现在 items 里(不补 0)。"""
    if period not in TS_PERIODS:
        raise ValueError("period 只能是 annual / quarterly / trailing")
    sym = yahoo_symbol(symbol, market)
    keys = TS_FLOW_KEYS + (() if period == "trailing" else TS_STOCK_KEYS)
    end = int(datetime.now(timezone.utc).timestamp()) + 86400
    d = yahoo_get(f"https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{sym}",
                  {"symbol": sym, "type": ",".join(period + k for k in keys), "period1": "1483142400", "period2": str(end)})
    items: dict = {}
    for x in ((d.get("timeseries") or {}).get("result") or []):
        for k, v in x.items():
            if k in ("meta", "timestamp") or not isinstance(v, list):
                continue
            pts = [{"as_of": str(p.get("asOfDate") or "")[:10], "period_type": p.get("periodType"), "currency": p.get("currencyCode"),
                    "value": ((p.get("reportedValue") or {}).get("raw"))} for p in v if isinstance(p, dict)]
            pts = [p for p in pts if p["as_of"] and p["value"] is not None]
            if pts:
                items[k[len(period):] if k.startswith(period) else k] = sorted(pts, key=lambda p: p["as_of"])
    return {"period": period, "symbol": sym, "items": items}


def corporate_events_yahoo(symbol: str, market: str = "US", range_: str = "10y") -> dict:
    """chart v8 带 events=div,splits,capitalGains(零 crumb):除息 / 拆合股 / 资本利得分配。日期按交易所当地时区折算成除权除息日。
    {symbol, currency, dividends:[{date, amount}], splits:[{date, numerator, denominator, ratio}], capital_gains:[{date, amount}]}"""
    sym = yahoo_symbol(symbol, market)
    d = http_json(f"https://query2.finance.yahoo.com/v8/finance/chart/{sym}", params={"interval": "1d", "range": range_, "events": "div,splits,capitalGains"}, headers={"User-Agent": UA}, timeout=15)
    res = ((d.get("chart") or {}).get("result") or [{}])[0] or {}
    meta = res.get("meta") or {}
    off = int(meta.get("gmtoffset") or 0)
    ev = res.get("events") or {}

    def _day(t) -> str:
        return datetime.fromtimestamp(int(t) + off, timezone.utc).strftime("%Y-%m-%d")

    def _rows(kind: str, fn):
        return sorted((fn(x) for x in (ev.get(kind) or {}).values() if isinstance(x, dict) and x.get("date") is not None), key=lambda r: r["date"])

    return {"symbol": sym, "currency": meta.get("currency"), "range": range_,
            "dividends": _rows("dividends", lambda x: {"date": _day(x["date"]), "amount": x.get("amount")}),
            "splits": _rows("splits", lambda x: {"date": _day(x["date"]), "numerator": x.get("numerator"), "denominator": x.get("denominator"), "ratio": x.get("splitRatio")}),
            "capital_gains": _rows("capitalGains", lambda x: {"date": _day(x["date"]), "amount": x.get("amount")})}


def _exp_date(v) -> str:
    if isinstance(v, dict):
        v = v.get("raw") or v.get("fmt")
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v, timezone.utc).strftime("%Y-%m-%d")
    return str(v or "")


def options_chain_yahoo(symbol: str, expiration: Optional[int] = None) -> dict:
    """美股期权链(后备,无希腊字母):{expiration_dates, calls, puts, underlying_price}"""
    t = us_ticker_for("yahoo", symbol)
    params = {"date": expiration} if expiration else {}
    d = yahoo_get(f"https://query2.finance.yahoo.com/v7/finance/options/{t}", params=params)
    oc = ((d.get("optionChain") or {}).get("result") or [{}])[0]
    opts = (oc.get("options") or [{}])[0] if oc.get("options") else {}

    def _parse(lst):
        return [{"strike": _raw(o, "strike"), "last_price": _raw(o, "lastPrice"), "bid": _raw(o, "bid"), "ask": _raw(o, "ask"), "volume": _raw(o, "volume"), "open_interest": _raw(o, "openInterest"),
                 "implied_volatility": _raw(o, "impliedVolatility"), "in_the_money": o.get("inTheMoney"), "expiration": _exp_date(o.get("expiration")),
                 "contract_symbol": o.get("contractSymbol")} for o in lst or []]

    return {"expiration_dates": [_exp_date(x) for x in oc.get("expirationDates") or []], "calls": _parse(opts.get("calls")), "puts": _parse(opts.get("puts")), "underlying_price": _raw(oc.get("quote") or {}, "regularMarketPrice") or (oc.get("quote") or {}).get("regularMarketPrice")}


def yahoo_news(keyword: str, count: int = 10) -> list[dict]:
    """新闻搜索:[{title, publisher, link, publish_time(ISO UTC)}]"""
    s, _ = yahoo_session()
    r = s.get("https://query2.finance.yahoo.com/v1/finance/search", params={"q": keyword, "quotesCount": 0, "newsCount": count}, timeout=10)
    r.raise_for_status()
    record_raw(r.content, "json", r.url)
    out = []
    for n in r.json().get("news") or []:
        ts = n.get("providerPublishTime")
        out.append({"title": n.get("title"), "publisher": n.get("publisher"), "link": n.get("link"), "publish_time": datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d %H:%M") if ts else ""})
    return out
