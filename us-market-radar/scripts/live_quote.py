#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美股盘面雷达 · 实时行情源（Yahoo chart 1d）

为什么单独做一个源：
  mive/腾讯的 tx_quotes_batch 实测约 300 秒才刷新一次（时间戳连续 5 分钟不动），
  对 15 分钟一条的流式数据来说等于「每次只前进一档」，无法反映期间真实波动。
  Yahoo chart 1d 端点实测延迟 1~7 秒（中位 5 秒），61 个标的并发约 2 秒。

口径约定：
  - 涨跌幅一律用 regularMarketPrice / chartPreviousClose 现算，不用上游给的百分比，
    避免不同源对「昨收」定义不一致。
  - VIX 在 Yahoo 上有约 15 分钟延迟，取 regularMarketTime 原值，报告里标注延迟。
  - 任何单标的失败不影响整体，缺失字段留 None 由渲染层显示 n/a。
"""

from __future__ import annotations

import concurrent.futures as cf
import datetime as dt
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"


class LiveError(RuntimeError):
    pass


def _get(url: str, retries: int = 3, timeout: int = 12) -> dict:
    last: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise LiveError(f"404 {url}") from exc
            # 429/5xx 是限流或临时故障，退避后重试
            last = exc
        except Exception as exc:
            last = exc
        if attempt < retries - 1:
            time.sleep(0.8 * (2 ** attempt) + 0.2 * attempt)
    raise LiveError(f"request failed: {last}")


def snapshot_quote(symbol: str) -> dict:
    """单标的：现价 + 昨收 + 现算涨跌幅 + 数据时间"""
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        f"{urllib.parse.quote(symbol)}?interval=1d&range=1d&includePrePost=false"
    )
    data = _get(url)
    results = (data.get("chart") or {}).get("result") or []
    if not results:
        err = (data.get("chart") or {}).get("error") or {}
        raise LiveError(f"empty {symbol}: {err.get('description')}")
    meta = results[0].get("meta") or {}

    price = meta.get("regularMarketPrice")
    prev = meta.get("chartPreviousClose")
    chg = None
    if isinstance(price, (int, float)) and isinstance(prev, (int, float)) and prev:
        chg = (price / prev - 1.0) * 100.0

    rt = meta.get("regularMarketTime")
    qtime = dt.datetime.fromtimestamp(rt, ET) if rt else None
    lag = None
    if rt:
        lag = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromtimestamp(rt, dt.timezone.utc)).total_seconds()

    return {
        "symbol": symbol,
        "price": price if isinstance(price, (int, float)) else None,
        "prev_close": prev if isinstance(prev, (int, float)) else None,
        "change_pct": chg,
        "day_high": meta.get("regularMarketDayHigh"),
        "day_low": meta.get("regularMarketDayLow"),
        "week52_high": meta.get("fiftyTwoWeekHigh"),
        "week52_low": meta.get("fiftyTwoWeekLow"),
        "quote_time": qtime.strftime("%Y-%m-%d %H:%M:%S") if qtime else None,
        "lag_seconds": round(lag) if lag is not None else None,
        "ok": isinstance(price, (int, float)),
    }


def batch(symbols: list[str], workers: int = 8) -> dict[str, dict]:
    """并发抓取；失败的标的返回 ok=False 但保留在结果里

    并发数取 8 而非 12：63 个请求在 12 并发下容易被 Yahoo 限流整批 429，
    8 并发耗时仍在 3 秒量级，稳定性显著更好。
    """
    out: dict[str, dict] = {}
    with cf.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(snapshot_quote, s): s for s in symbols}
        for fut in cf.as_completed(futures):
            sym = futures[fut]
            try:
                out[sym] = fut.result()
            except Exception as exc:
                out[sym] = {
                    "symbol": sym, "price": None, "prev_close": None, "change_pct": None,
                    "ok": False, "error": str(exc)[:120],
                }
    return out


def retry_failed(result: dict, quotes: dict) -> int:
    """对失败标的串行补采一次（低压力），返回补回数量"""
    failed = [s for s, q in quotes.items() if not q.get("ok")]
    fixed = 0
    for sym in failed[:20]:
        try:
            quotes[sym] = snapshot_quote(sym)
            if quotes[sym].get("ok"):
                fixed += 1
        except Exception:
            pass
        time.sleep(0.15)
    return fixed


# 分组定义（顺序即渲染顺序）
INDEX_MAP = [
    ("INX", "^GSPC", "标普500"),
    ("IXIC", "^IXIC", "纳斯达克综指"),
    ("NDX", "^NDX", "纳斯达克100"),
    ("DJI", "^DJI", "道琼斯"),
    ("SOX", "^SOX", "费城半导体"),
    ("RUT", "^RUT", "罗素2000"),
]

SECTOR_MAP = [
    ("XLP", "必需消费"), ("XLV", "医疗"), ("XLU", "公用事业"), ("XLF", "金融"),
    ("XLRE", "房地产"), ("XLB", "材料"), ("XLY", "可选消费"), ("XLC", "通信"),
    ("XLE", "能源"), ("XLI", "工业"), ("XLK", "科技"), ("SMH", "半导体"),
]

MACRO_MAP = [
    ("TLT", "20年+国债"), ("HYG", "高收益债"), ("GLD", "黄金"),
    ("UUP", "美元指数ETF"), ("EEM", "新兴市场"), ("FXI", "中国大盘"), ("USO", "原油"),
]

WATCH_MAP = [
    ("RSP", "标普等权"), ("SPY", "标普500ETF"), ("IWM", "罗素2000ETF"),
    # 有色 / 锂
    ("SCCO", "南方铜业"), ("CENX", "世纪铝业"), ("COPX", "铜矿ETF"),
    ("AA", "美国铝业"), ("FCX", "麦克莫兰铜金"), ("XME", "金属采矿ETF"),
    ("LIT", "锂电ETF"), ("MP", "MP Materials"), ("SQM", "智利矿业化工"), ("ALB", "雅保"),
    # 能源
    ("XOM", "埃克森美孚"), ("CVX", "雪佛龙"), ("SLB", "斯伦贝谢"),
    ("HAL", "哈里伯顿"), ("OIH", "油服ETF"), ("VLO", "瓦莱罗"),
    # 权重 / 其他
    ("NVDA", "英伟达"), ("AAPL", "苹果"), ("MSFT", "微软"), ("GOOGL", "谷歌"),
    ("AMZN", "亚马逊"), ("META", "Meta"), ("TSLA", "特斯拉"), ("AVGO", "博通"),
    ("AMD", "超威半导体"), ("MU", "美光"), ("LMT", "洛克希德"), ("LLY", "礼来"),
    ("UNH", "联合健康"), ("WMT", "沃尔玛"), ("COST", "好市多"), ("JPM", "摩根大通"),
    ("COIN", "Coinbase"), ("IBIT", "比特币ETF"),
]


def fetch_all() -> dict:
    """一次拿全：指数 + 板块 + 宏观 + 自选 + VIX"""
    syms = [s for _, s, _ in INDEX_MAP]
    syms += [s for s, _ in SECTOR_MAP]
    syms += [s for s, _ in MACRO_MAP]
    syms += [s for s, _ in WATCH_MAP]
    syms += ["^VIX", "IWM", "SMH"]
    syms = list(dict.fromkeys(syms))

    quotes = batch(syms)

    # 整批失败（多为限流）时，串行补采一次
    ok_n = sum(1 for q in quotes.values() if q.get("ok"))
    if ok_n < len(syms) * 0.6:
        retry_failed({}, quotes)

    indices = []
    for key, ysym, label in INDEX_MAP:
        q = quotes.get(ysym) or {}
        row = {
            "symbol": key, "yahoo": ysym, "label": label,
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "prev_close": q.get("prev_close"),
            "quote_time": q.get("quote_time"), "lag_seconds": q.get("lag_seconds"),
            "kind": "native", "source": "yahoo", "ok": q.get("ok", False),
            "stale": False,
        }
        # RUT / SOX 在 Yahoo 上偶有 15 分钟以上延迟，用 ETF 代理顶替并显式标注
        if key in ("RUT", "SOX"):
            lag = q.get("lag_seconds")
            proxy_sym = "IWM" if key == "RUT" else "SMH"
            if (not q.get("ok")) or (isinstance(lag, int) and lag > 120):
                p = quotes.get(proxy_sym) or {}
                if p.get("ok"):
                    row.update({
                        "price": p.get("price"), "change_pct": p.get("change_pct"),
                        "prev_close": p.get("prev_close"),
                        "quote_time": p.get("quote_time"), "lag_seconds": p.get("lag_seconds"),
                        "kind": "proxy", "source": "yahoo", "proxy": proxy_sym,
                        "stale": True,
                        "stale_reason": f"{ysym} 延迟 {lag}s，改用 {proxy_sym} 代理",
                    })
        indices.append(row)

    sectors = []
    for sym, label in SECTOR_MAP:
        q = quotes.get(sym) or {}
        sectors.append({
            "symbol": sym, "label": label,
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "lag_seconds": q.get("lag_seconds"), "ok": q.get("ok", False),
        })
    sectors.sort(key=lambda x: (x["change_pct"] is None, -(x["change_pct"] or 0)))

    macro = []
    for sym, label in MACRO_MAP:
        q = quotes.get(sym) or {}
        macro.append({
            "symbol": sym, "label": label,
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "lag_seconds": q.get("lag_seconds"), "ok": q.get("ok", False),
        })

    watch = []
    for sym, label in WATCH_MAP:
        q = quotes.get(sym) or {}
        watch.append({
            "symbol": sym, "label": label,
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "lag_seconds": q.get("lag_seconds"), "ok": q.get("ok", False),
        })

    vix = quotes.get("^VIX") or {}
    # 只统计「实际采用」的标的：剔除 VIX（CBOE 指数在 Yahoo 上固有延迟 10~15 分钟），
    # 也剔除已被代理顶替的原生指数（如 ^RUT 延迟 900s 但渲染用的是 IWM）
    used_lags = [r.get("lag_seconds") for r in (indices + sectors + macro + watch)
                 if isinstance(r.get("lag_seconds"), int)]
    used_lags.sort()
    return {
        "indices": indices,
        "sectors": sectors,
        "macro": macro,
        "watch": watch,
        "vix": {
            "spot": vix.get("price"),
            "prev_close": vix.get("prev_close"),
            "change_pct": vix.get("change_pct"),
            "quote_time": vix.get("quote_time"),
            "lag_seconds": vix.get("lag_seconds"),
            "ok": vix.get("ok", False),
        },
        "health": {
            "total": len(quotes),
            "ok": sum(1 for q in quotes.values() if q.get("ok")),
            "failed": [s for s, q in quotes.items() if not q.get("ok")],
            "lag_p50": used_lags[len(used_lags) // 2] if used_lags else None,
            "lag_max": used_lags[-1] if used_lags else None,
            "vix_lag": vix.get("lag_seconds"),
        },
    }


if __name__ == "__main__":
    t0 = time.time()
    d = fetch_all()
    print(f"elapsed {time.time()-t0:.1f}s health={json.dumps(d['health'], ensure_ascii=False)}")
    for i in d["indices"]:
        print(f"  {i['label']:10s} {str(i['price']):>10s} {i['change_pct'] if i['change_pct'] is None else round(i['change_pct'],2):>8} lag={i['lag_seconds']}")
    print("VIX", d["vix"])
