#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SOX / RUT 原生指数补充源（Yahoo chart）

背景：mive.top 的 tx_quotes_batch 不提供费城半导体(SOX)与罗素2000(RUT)，
      腾讯 usSOX / usRUT 返回 none_match，新浪 int_sox / int_rut 返回空串。
      实测 CNBC 与 Yahoo chart 均有原生点位且互相一致，故选 Yahoo 作为补充源。

两个必须处理的数据缺陷（实测发现，不处理会算出错误的均线）：
  1. Yahoo 日线序列缺 2026-10-21 一个交易日 —— 用 1d 端点的 chartPreviousClose
     （即今日昨收，等价于 10-21 收盘）回填。
  2. 1y 端点的 chartPreviousClose 是久远旧值（如 SOX 6677.57），不可用作昨收；
     昨收必须取自 1d 端点。

失败时调用方回退到 SMH / IWM ETF 代理，并显式标注。
"""

from __future__ import annotations

import datetime as dt
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"

# 内部符号 -> (Yahoo 代码, 中文名, 回退 ETF)
TARGETS = {
    "SOX": ("^SOX", "费城半导体指数", "SMH"),
    "RUT": ("^RUT", "罗素2000指数", "IWM"),
}


class YahooError(RuntimeError):
    pass


def _get(url: str, retries: int = 3, timeout: int = 25) -> dict:
    last: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            # 404 表示代码不存在，重试无意义
            if exc.code == 404:
                raise YahooError(f"HTTP 404: {url}") from exc
            last = exc
        except Exception as exc:
            last = exc
        if attempt < retries - 1:
            time.sleep(1.0 * (attempt + 1))
    raise YahooError(f"request failed: {last}")


def _chart(symbol: str, interval: str, rng: str) -> dict:
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        f"{urllib.parse.quote(symbol)}?interval={interval}&range={rng}&includePrePost=false"
    )
    data = _get(url)
    results = (data.get("chart") or {}).get("result") or []
    if not results:
        err = (data.get("chart") or {}).get("error") or {}
        raise YahooError(f"empty chart for {symbol}: {err.get('description')}")
    return results[0]


def _daily_closes(symbol: str, years: int = 1) -> tuple[list[tuple[dt.date, float]], float]:
    """返回 [(date, close)]（升序，已补缺口）与昨收"""
    # 1d 端点拿权威昨收 + 实时价
    intraday = _chart(symbol, "1d", "1d")
    meta = intraday.get("meta") or {}
    prev_close = meta.get("chartPreviousClose")
    live_price = meta.get("regularMarketPrice")

    history = _chart(symbol, "1d", f"{years}y")
    quote = ((history.get("indicators") or {}).get("quote") or [{}])[0]
    stamps = history.get("timestamp") or []
    closes = quote.get("close") or []

    rows: list[tuple[dt.date, float]] = []
    for ts, close in zip(stamps, closes):
        if close is None:
            continue
        rows.append((dt.datetime.fromtimestamp(ts, ET).date(), float(close)))

    # 回填缺的上一交易日：Yahoo 稳定缺少「最近一个已完成交易日」，
    # 而 1d 端点的 chartPreviousClose 正是该日收盘，用它补一根。
    today = dt.datetime.now(ET).date()
    have = {d for d, _ in rows}
    if rows and prev_close and rows[-1][0] == today:
        probe = today - dt.timedelta(days=1)
        while probe.weekday() >= 5:          # 跳过周末
            probe -= dt.timedelta(days=1)
        if probe not in have:                # 只在确实缺失时补，已有则不动
            rows.append((probe, float(prev_close)))

    rows.sort(key=lambda x: x[0])

    # 用实时价替换今日收盘（盘中口径一致）
    if rows and live_price is not None:
        if rows[-1][0] == today:
            rows[-1] = (today, float(live_price))
        elif dt.datetime.now(ET).hour >= 9:
            rows.append((today, float(live_price)))

    return rows, float(prev_close) if prev_close else None


def fetch_index(key: str) -> dict:
    """抓取单个指数。key ∈ {SOX, RUT}"""
    if key not in TARGETS:
        raise ValueError(f"unsupported index {key}")
    symbol, label, fallback = TARGETS[key]

    intraday = _chart(symbol, "1d", "1d")
    meta = intraday.get("meta") or {}
    rows, prev_close = _daily_closes(symbol)

    price = meta.get("regularMarketPrice")
    change_pct = meta.get("regularMarketChangePercent")
    if change_pct is None and isinstance(price, (int, float)) and prev_close:
        change_pct = (price / prev_close - 1.0) * 100.0

    closes = [c for _, c in rows]
    ma20 = sum(closes[-20:]) / 20 if len(closes) >= 20 else None
    ma50 = sum(closes[-50:]) / 50 if len(closes) >= 50 else None
    ma200 = sum(closes[-200:]) / 200 if len(closes) >= 200 else None

    return {
        "symbol": key,
        "label": label,
        "price": price,
        "change_pct": change_pct,
        "prev_close": prev_close,
        "day_high": meta.get("regularMarketDayHigh"),
        "day_low": meta.get("regularMarketDayLow"),
        "week52_high": meta.get("fiftyTwoWeekHigh"),
        "week52_low": meta.get("fiftyTwoWeekLow"),
        "quote_time": (
            dt.datetime.fromtimestamp(meta["regularMarketTime"], ET).strftime("%Y-%m-%d %H:%M:%S")
            if meta.get("regularMarketTime")
            else None
        ),
        "kind": "native",
        "source": "yahoo",
        "ma20": ma20,
        "ma50": ma50,
        "ma200": ma200,
        "closes_count": len(closes),
        "fallback_proxy": fallback,
        "ok": isinstance(price, (int, float)),
    }


def fetch_all() -> dict[str, dict]:
    """并发抓取 SOX 与 RUT，单个失败不影响另一个"""
    import concurrent.futures as cf

    out: dict[str, dict] = {}
    with cf.ThreadPoolExecutor(max_workers=2) as pool:
        futures = {pool.submit(fetch_index, k): k for k in TARGETS}
        for fut in cf.as_completed(futures):
            key = futures[fut]
            try:
                out[key] = fut.result()
            except Exception as exc:
                out[key] = {
                    "symbol": key,
                    "label": TARGETS[key][1],
                    "ok": False,
                    "error": str(exc),
                    "kind": "native",
                    "source": "yahoo",
                    "fallback_proxy": TARGETS[key][2],
                }
    return out


def fetch_ma(symbol: str) -> dict:
    """只取均线（给腾讯原生指数补齐 MA20/50/200，不覆盖腾讯的实时价）"""
    rows, prev_close = _daily_closes(symbol)
    closes = [c for _, c in rows]
    return {
        "symbol": symbol,
        "ok": len(closes) >= 20,
        "ma20": sum(closes[-20:]) / 20 if len(closes) >= 20 else None,
        "ma50": sum(closes[-50:]) / 50 if len(closes) >= 50 else None,
        "ma200": sum(closes[-200:]) / 200 if len(closes) >= 200 else None,
        "closes_count": len(closes),
    }


def fetch_ma_batch(symbols: dict[str, str]) -> dict[str, dict]:
    """symbols: {内部名: Yahoo代码}，并发计算均线"""
    import concurrent.futures as cf

    out: dict[str, dict] = {}
    with cf.ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(fetch_ma, y): k for k, y in symbols.items()}
        for fut in cf.as_completed(futures):
            key = futures[fut]
            try:
                out[key] = fut.result()
            except Exception as exc:
                out[key] = {"symbol": key, "ok": False, "error": str(exc)}
    return out


if __name__ == "__main__":
    import json as _json

    print(_json.dumps(fetch_all(), ensure_ascii=False, indent=1))
