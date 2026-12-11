#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mive.top 主数据源客户端
接口: POST https://mive.top/api/fetch  {"endpoint": ..., "symbol": ..., "args": {...}}
返回: {"envelope": {...}, "exit_code": 0}

设计原则:
- 只做取数 + 解析，不做业务判断，方便被 collector / analyzer 复用
- 所有网络失败重试 3 次，指数退避
- 返回 Evidence 扁平化 dict，字段名统一成 snake_case
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from typing import Any

# 默认走公网；服务器上用 RADAR_MIVE_BASE=http://127.0.0.1:5930 走回环，
# 避免依赖公网 /api/ 限流，也避免绕出去再回来。
BASE = (os.environ.get("RADAR_MIVE_BASE") or "https://mive.top").rstrip("/")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 mive-radar/1.0"


class MiveError(RuntimeError):
    pass


def _post(payload: dict, timeout: int = 60, retries: int = 3) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    last_err: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(
            f"{BASE}/api/fetch",
            data=body,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": UA,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            # 4xx 是参数/符号错误，重试无意义
            detail = ""
            try:
                detail = exc.read().decode("utf-8", "replace")[:200]
            except Exception:
                pass
            if 400 <= exc.code < 500:
                raise MiveError(f"HTTP {exc.code} {payload.get('endpoint')} {payload.get('symbol','')} {detail}") from exc
            last_err = exc
        except Exception as exc:  # 网络抖动
            last_err = exc
        if attempt < retries - 1:
            time.sleep(1.2 * (attempt + 1))
    raise MiveError(f"request failed after {retries}: {last_err}")


def fetch(endpoint: str, symbol: str | None = None, args: dict | None = None) -> dict:
    """返回 envelope（含 status/evidence/extra/errors）"""
    payload: dict[str, Any] = {"endpoint": endpoint}
    if symbol:
        payload["symbol"] = symbol
    if args:
        payload["args"] = args
    raw = _post(payload)
    env = raw.get("envelope")
    if not isinstance(env, dict):
        raise MiveError(f"bad envelope for {endpoint}: {str(raw)[:200]}")
    env["_exit_code"] = raw.get("exit_code")
    return env


def evidence_map(env: dict) -> dict[str, Any]:
    """evidence 列表 → {field: value}（同名取最后一个）"""
    out: dict[str, Any] = {}
    for item in env.get("evidence") or []:
        field = item.get("field")
        if field:
            out[field] = item.get("value")
    return out


def index_batch(codes: list[str]) -> dict[str, dict]:
    """腾讯批量行情：原生美股指数（含实时价 / 涨跌幅 / 开高低 / 昨收）。

    evidence 平铺，靠 note 里的「中文名(usXXX);」前缀分组。
    """
    env = fetch("tx_quotes_batch", args={"codes": codes})
    grouped: dict[str, dict] = {}
    for item in env.get("evidence") or []:
        note = item.get("note") or ""
        m = re.search(r"\((\w+)\)", note)
        code = m.group(1) if m else note[:12]
        slot = grouped.setdefault(code, {
            "code": code,
            "stale": "僵尸报价" in note,
            "note": note,
        })
        slot[item.get("field")] = item.get("value")
    return grouped


def vix_history(symbol: str = "VIX") -> dict:
    """CBOE 波动率指数日线（T-1 收盘口径，非实时）"""
    env = fetch("cboe_vol_index", symbol, {"index": "VIX"})
    rows = [
        {"date": item.get("period"), "close": item.get("value")}
        for item in env.get("evidence") or []
        if item.get("field") == "vol_index_close"
    ]
    rows.sort(key=lambda x: x["date"] or "")
    return {
        "status": env.get("status"),
        "rows": rows,
        "latest": rows[-1] if rows else None,
        "errors": env.get("errors") or [],
    }


def quote(symbol: str) -> dict:
    """个股 / ETF / 部分指数报价。返回统一结构。"""
    env = fetch("global_quote_ref", symbol)
    ev = evidence_map(env)
    price = ev.get("price")
    prev = ev.get("last_close")
    chg_pct = None
    if isinstance(price, (int, float)) and isinstance(prev, (int, float)) and prev:
        chg_pct = (price / prev - 1.0) * 100.0
    return {
        "symbol": symbol,
        "name": ev.get("security_name"),
        "price": price,
        "prev_close": prev,
        "change_pct": chg_pct,
        "volume": ev.get("volume"),
        "pe": ev.get("pe_vendor"),
        "market_cap_100m": ev.get("total_market_cap"),
        "status": env.get("status"),
        "as_of": env.get("fetched_at"),
        "source": env.get("primary_source"),
        "evidence": env.get("evidence") or [],
        "errors": env.get("errors") or [],
        "missing": env.get("missing") or [],
    }


def kline(symbol: str, days: int = 260) -> dict:
    """日 K。返回 closes 序列（升序，仅收盘价）+ last5 OHLCV。

    注意：sina_us_kline 的 args.num 只影响窗口声明，实测 evidence 固定给
    kline_close_latest / points / window_high / window_low / volume_latest，
    明细在 extra.last5。需要更长序列时用 indicators_us 的均线交叉验证。
    """
    env = fetch("sina_us_kline", symbol, {"num": days})
    ev = evidence_map(env)
    extra = env.get("extra") or {}
    last5 = extra.get("last5") or []
    return {
        "symbol": symbol,
        "status": env.get("status"),
        "close_latest": ev.get("kline_close_latest"),
        "close_points": ev.get("kline_close_points"),
        "window_high": ev.get("kline_window_high"),
        "window_low": ev.get("kline_window_low"),
        "volume_latest": ev.get("kline_volume_latest"),
        "last5": last5,
        "closes": [row.get("close") for row in last5 if row.get("close") is not None],
        "errors": env.get("errors") or [],
    }


def indicators_us(symbol: str) -> dict:
    """美股技术指标快照（新浪日 K 计算，T-1 收盘口径）。"""
    env = fetch("indicators_us", symbol)
    ev = evidence_map(env)
    return {
        "symbol": symbol,
        "status": env.get("status"),
        "period": (env.get("evidence") or [{}])[0].get("period"),
        "close": ev.get("ind_close"),
        "ma5": ev.get("ind_ma5"),
        "ma10": ev.get("ind_ma10"),
        "ma20": ev.get("ind_ma20"),
        "ma60": ev.get("ind_ma60"),
        "rsi6": ev.get("ind_rsi6"),
        "rsi12": ev.get("ind_rsi12"),
        "rsi24": ev.get("ind_rsi24"),
        "macd_dif": ev.get("ind_macd_dif"),
        "macd_dea": ev.get("ind_macd_dea"),
        "macd_hist": ev.get("ind_macd_hist"),
        "kdj_k": ev.get("ind_kdj_k"),
        "kdj_d": ev.get("ind_kdj_d"),
        "kdj_j": ev.get("ind_kdj_j"),
        "boll_upper": ev.get("ind_boll_upper"),
        "boll_middle": ev.get("ind_boll_middle"),
        "boll_lower": ev.get("ind_boll_lower"),
        "boll_bandwidth": ev.get("ind_boll_bandwidth"),
        "errors": env.get("errors") or [],
    }


def yield_curve() -> dict:
    env = fetch("treasury_yield_curve")
    extra = env.get("extra") or {}
    latest = extra.get("latest") or {}
    parsed: dict[str, float] = {}
    for k, v in latest.items():
        if k == "Date":
            continue
        try:
            parsed[k] = float(v)
        except (TypeError, ValueError):
            continue
    def pick(*keys: str) -> float | None:
        for key in keys:
            if key in parsed:
                return parsed[key]
        return None
    return {
        "status": env.get("status"),
        "date": latest.get("Date"),
        "curve": parsed,
        "m1": pick("1 Mo"),
        "m3": pick("3 Mo"),
        "m6": pick("6 Mo"),
        "y1": pick("1 Yr"),
        "y2": pick("2 Yr"),
        "y5": pick("5 Yr"),
        "y10": pick("10 Yr"),
        "y30": pick("30 Yr"),
        "spread_2s10s": ((pick("10 Yr") - pick("2 Yr")) * 100.0) if pick("10 Yr") is not None and pick("2 Yr") is not None else None,
        "errors": env.get("errors") or [],
    }


def vix_term() -> dict:
    env = fetch("cboe_vix_term")
    extra = env.get("extra") or {}
    points = extra.get("points") or []
    return {
        "status": env.get("status"),
        "shape": extra.get("shape"),
        "dates_aligned": extra.get("dates_aligned"),
        "points": points,
        "vix_spot": next((p.get("close") for p in points if p.get("index") == "VIX"), None),
        "vix9d": next((p.get("close") for p in points if p.get("index") == "VIX9D"), None),
        "vix3m": next((p.get("close") for p in points if p.get("index") == "VIX3M"), None),
        "errors": env.get("errors") or [],
    }


def _parse_kv_note(note: str) -> dict[str, str]:
    """note 形如 'time=time-pre-market EPS 预期=$1.89 市值=$364,564,087,000'
    或 'source=EE Times;industry=semi;link=https://...'
    键名可能含空格（EPS 预期），值可能含空格和分号，统一用正则按已知边界切分。
    """
    text = note or ""
    out: dict[str, str] = {}
    # 分号分隔的键值（RSS note 常见）
    for part in text.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = v.strip()
    # 空格分隔的键值（财报 note：time= / EPS 预期= / 市值=）
    # 用 "$" 或结尾作为值边界
    for key in ("time", "EPS 预期", "市值"):
        marker = f"{key}="
        idx = text.find(marker)
        if idx < 0:
            continue
        start = idx + len(marker)
        remaining = text[start:]
        end = len(remaining)
        for boundary in ("$", " 市值=", " time=", " EPS 预期="):
            pos = remaining.find(boundary, 1)
            if 0 < pos < end:
                end = pos
        value = remaining[:end].strip()
        if value:
            out[key] = value
    return out


def earnings_calendar(date: str | None = None) -> dict:
    """财报日历。行数据在 evidence 的 earnings_calendar_entry + note 里。"""
    env = fetch("nasdaq_earnings_calendar", args={"date": date} if date else None)
    rows: list[dict] = []
    for item in env.get("evidence") or []:
        if item.get("field") != "earnings_calendar_entry":
            continue
        raw = str(item.get("value") or "")
        # 格式: 'PG Procter & Gamble Company (The)'
        parts = raw.split(" ", 1)
        symbol = parts[0] if parts else ""
        name = parts[1] if len(parts) > 1 else ""
        note = _parse_kv_note(item.get("note", ""))
        rows.append({
            "symbol": symbol,
            "name": name,
            "time": note.get("time", "").replace("time-", ""),
            "eps_estimate": note.get("EPS 预期") or note.get("EPS"),
            "market_cap": note.get("市值"),
        })
    return {
        "status": env.get("status"),
        "date": date,
        "count": evidence_map(env).get("earnings_calendar_count"),
        "rows": rows,
        "errors": env.get("errors") or [],
    }


def news(industry: str = "ai", per_source: int = 4, max_sources: int = 10, recent_days: int = 1) -> list[dict]:
    """RSS 新闻。标题在 evidence 的 news_title + note(source/industry/link)。"""
    env = fetch(
        "rss_news",
        args={
            "industry": industry,
            "per_source": per_source,
            "recent_days": recent_days,
            "max_sources": max_sources,
        },
    )
    items: list[dict] = []
    for item in env.get("evidence") or []:
        if item.get("field") != "news_title":
            continue
        meta = _parse_kv_note(item.get("note", ""))
        items.append({
            "title": str(item.get("value") or ""),
            "source": meta.get("source", ""),
            "industry": meta.get("industry", industry),
            "link": meta.get("link", ""),
        })
    return items


def market_list(market: str = "us_nasdaq", sort_field: str = "f3", desc: bool = True, page: int = 1, page_size: int = 20) -> dict:
    env = fetch(
        "em_market_list",
        args={
            "market": market,
            "sort_field": sort_field,
            "sort_desc": desc,
            "page": page,
            "page_size": page_size,
        },
    )
    return {
        "status": env.get("status"),
        "rows": (env.get("extra") or {}).get("rows") or [],
        "errors": env.get("errors") or [],
    }


def macro_probability() -> dict:
    env = fetch("macro_probability")
    return {
        "status": env.get("status"),
        "evidence": env.get("evidence") or [],
        "extra": env.get("extra") or {},
        "errors": env.get("errors") or [],
    }


if __name__ == "__main__":
    # 自检：跑一遍关键链路
    for name, fn in [
        ("quote NVDA", lambda: quote("NVDA")),
        ("indicators NVDA", lambda: indicators_us("NVDA")),
        ("kline SPY", lambda: kline("SPY")),
        ("yield_curve", yield_curve),
        ("vix_term", vix_term),
    ]:
        try:
            result = fn()
            if isinstance(result, dict):
                result.pop("evidence", None)
                result.pop("points", None)
            print(f"[OK] {name}: {json.dumps(result, ensure_ascii=False)[:260]}")
        except Exception as exc:
            print(f"[FAIL] {name}: {exc}")
