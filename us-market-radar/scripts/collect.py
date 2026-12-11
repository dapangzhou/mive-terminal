#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美股盘面采集器
- 主数据源: mive.top /api/fetch
- 指数缺口用 ETF 代理（SPY/QQQ/IWM/DIA）+ 官方 K 线补齐
- 输出 data/YYYY-MM-DD_HHMM.json（结构化快照）
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import sys
import time
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mive_client as mc  # noqa: E402
import yahoo_index  # noqa: E402

ET = ZoneInfo("America/New_York")
CN = ZoneInfo("Asia/Shanghai")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
LOG_DIR = os.path.join(ROOT, "logs")

# 原生指数（腾讯批量行情 tx_quotes_batch 支持；global_quote_ref 不支持）
NATIVE_INDICES = [
    ("usINX", "标普500", "^GSPC"),
    ("usIXIC", "纳斯达克综指", "^IXIC"),
    ("usNDX", "纳斯达克100", "^NDX"),
    ("usDJI", "道琼斯", "^DJI"),
]
# 腾讯不提供 SOX / RUT，改由 yahoo_index 直连补充；下面仅保留均线口径用的 SPY
INDEX_PROXIES = [
    ("SPY", "标普500(SPY，均线口径)"),
]

SECTORS = [
    ("XLK", "科技"), ("SMH", "半导体"), ("XLF", "金融"), ("XLE", "能源"),
    ("XLV", "医疗"), ("XLY", "可选消费"), ("XLP", "必需消费"), ("XLI", "工业"),
    ("XLB", "材料"), ("XLU", "公用事业"), ("XLRE", "房地产"), ("XLC", "通信"),
]

BREADTH_PROXIES = ["RSP", "IWM"]  # 等权 / 小盘，用于宽度参照

MEGA_CAPS = ["NVDA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSLA", "AVGO", "AMD", "MU"]

WATCHLIST = [
    # 有色 / 锂（用户长期关注）
    "FCX", "SCCO", "AA", "CENX", "ALB", "SQM", "MP", "LIT", "COPX", "XME",
    # 能源 / 油服
    "XOM", "CVX", "SLB", "HAL", "OIH", "VLO",
    # 防御 / 其他
    "LMT", "LLY", "UNH", "WMT", "COST", "JPM",
    # 加密代理
    "COIN", "IBIT",
]

MACRO_ETFS = ["TLT", "HYG", "GLD", "UUP", "EEM", "FXI"]


def log(msg: str) -> None:
    os.makedirs(LOG_DIR, exist_ok=True)
    stamp = dt.datetime.now(CN).strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] {msg}"
    print(line, flush=True)
    with open(os.path.join(LOG_DIR, "collector.log"), "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def safe(fn, label: str, default=None):
    try:
        return fn()
    except Exception as exc:
        log(f"WARN {label} 失败: {exc}")
        return default if default is not None else {"error": str(exc)}


def parallel_quotes(symbols: list[str], workers: int = 8) -> dict[str, dict]:
    out: dict[str, dict] = {}
    with cf.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(safe, (lambda s=s: mc.quote(s)), f"quote {s}"): s for s in symbols}
        for fut in cf.as_completed(futures):
            sym = futures[fut]
            out[sym] = fut.result()
    return out


def _index_note(indices: list[dict]) -> str:
    """按本次实际取到的 kind/source 生成口径说明，不写死。"""
    parts = ["标普/纳指/道指用腾讯原生指数"]
    by_symbol = {i.get("symbol"): i for i in indices}
    for key in ("SOX", "RUT"):
        row = by_symbol.get(key) or {}
        src = (row.get("source") or "").strip()
        if row.get("kind") == "native":
            parts.append(f"{key} 用 {'Yahoo 原生指数' if src == 'yahoo' else (src or '原生指数')}")
        else:
            label = (row.get("label") or "")
            proxy = label.split("（")[-1].split(" 代理")[0] if "代理" in label else "ETF 代理"
            parts.append(f"{key} 原生源失败，用 {proxy} 代理，不是指数点位")
    return "；".join(parts)


def collect_market() -> dict:
    now_et = dt.datetime.now(ET)
    now_cn = dt.datetime.now(CN)
    log(f"开始采集 美东 {now_et:%Y-%m-%d %H:%M:%S} / 北京 {now_cn:%H:%M}")

    # 1. 原生指数：腾讯（标普/纳指/纳指100/道指）+ Yahoo（SOX/RUT）+ ETF 代理
    native = safe(lambda: mc.index_batch([c for c, _, _ in NATIVE_INDICES]), "index_batch", {})
    sox_rut = safe(yahoo_index.fetch_all, "yahoo_index SOX/RUT", {}) or {}
    # 给腾讯的四个指数补齐均线（用 Yahoo 日线算，不覆盖腾讯实时价）
    native_ma = safe(lambda: yahoo_index.fetch_ma_batch({
        "INX": "^GSPC", "IXIC": "^IXIC", "NDX": "^NDX", "DJI": "^DJI",
    }), "yahoo MA batch", {}) or {}
    proxy_quotes = parallel_quotes([s for s, _ in INDEX_PROXIES])

    indices = []
    for code, label, _yahoo in NATIVE_INDICES:
        row = native.get(code) or {}
        price = row.get("price")
        chg = row.get("change_pct")
        short = code.replace("us", "")
        ma = native_ma.get(short) or {}
        indices.append({
            "symbol": short,
            "label": label,
            "price": price,
            "change_pct": chg if isinstance(chg, (int, float)) else None,
            "prev_close": row.get("last_close"),
            "day_high": row.get("high"),
            "day_low": row.get("low"),
            "quote_time": row.get("quote_time"),
            "kind": "native",
            "source": "tencent",
            "ma20": ma.get("ma20"), "ma50": ma.get("ma50"), "ma200": ma.get("ma200"),
            "stale": bool(row.get("stale")),
        })

    # SOX / RUT：原生点位；Yahoo 失败时回退到 ETF 代理并标注
    for key in ("SOX", "RUT"):
        row = sox_rut.get(key) or {}
        if row.get("ok"):
            indices.append({
                "symbol": key,
                "label": row.get("label"),
                "price": row.get("price"),
                "change_pct": row.get("change_pct"),
                "prev_close": row.get("prev_close"),
                "day_high": row.get("day_high"),
                "day_low": row.get("day_low"),
                "week52_high": row.get("week52_high"),
                "week52_low": row.get("week52_low"),
                "quote_time": row.get("quote_time"),
                "kind": "native",
                "source": row.get("source"),
                "ma20": row.get("ma20"),
                "ma50": row.get("ma50"),
                "ma200": row.get("ma200"),
                "stale": False,
            })
        else:
            proxy = (row.get("fallback_proxy") or "").strip()
            q = proxy_quotes.get(proxy, {})
            indices.append({
                "symbol": key,
                "label": f"{row.get('label') or key}（{proxy} 代理回退）",
                "price": q.get("price"),
                "change_pct": q.get("change_pct"),
                "prev_close": q.get("prev_close"),
                "kind": "proxy",
                "source": "mive",
                "stale": False,
                "fallback_reason": row.get("error"),
            })

    for sym, label in INDEX_PROXIES:
        q = proxy_quotes.get(sym, {})
        indices.append({
            "symbol": sym,
            "label": label,
            "price": q.get("price"),
            "change_pct": q.get("change_pct"),
            "prev_close": q.get("prev_close"),
            "kind": "proxy",
            "source": "mive",
            "stale": False,
        })

    # 2. 板块
    sec_quotes = parallel_quotes([s for s, _ in SECTORS])
    sectors = []
    for sym, label in SECTORS:
        q = sec_quotes.get(sym, {})
        sectors.append({
            "symbol": sym, "label": label,
            "price": q.get("price"), "change_pct": q.get("change_pct"),
        })
    sectors.sort(key=lambda x: (x["change_pct"] is None, -(x["change_pct"] or 0)))

    # 3. 宏观类 ETF
    macro_quotes = parallel_quotes(MACRO_ETFS)
    macro_etfs = [{"symbol": s, **{k: macro_quotes.get(s, {}).get(k) for k in ("price", "change_pct")}} for s in MACRO_ETFS]

    # 4. 自选 + 权重股
    watch_symbols = sorted(set(WATCHLIST + MEGA_CAPS + BREADTH_PROXIES))
    watch_quotes = parallel_quotes(watch_symbols)
    stocks = []
    for sym in watch_symbols:
        q = watch_quotes.get(sym, {})
        stocks.append({
            "symbol": sym, "name": q.get("name"),
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "pe": q.get("pe"), "market_cap_100m": q.get("market_cap_100m"),
            "status": q.get("status"),
        })
    stocks.sort(key=lambda x: (x["change_pct"] is None, x["change_pct"] or 0), reverse=True)

    # 5. 宏观：国债曲线 / VIX 期限 / VIX 日线
    curve = safe(mc.yield_curve, "yield_curve", {})
    vix_term = safe(mc.vix_term, "vix_term", {})
    vix_hist = safe(lambda: mc.vix_history("VIX"), "vix_history", {})
    # 腾讯的 usVIX 是僵尸报价（停在 2026-09-14），不可用；VIX 实时价需另源
    vix_payload = {
        "term": vix_term,
        "history": vix_hist,
        "realtime_available": False,
        "note": "腾讯 usVIX 为僵尸报价（时间戳 2026-09-14，成交量 0）；CBOE 日线为 T-1 收盘。本报告的 VIX 一律标注为「前收」，不用作盘中读数。",
    }

    # 6. 财报日历
    earnings = safe(lambda: mc.earnings_calendar(now_et.strftime("%Y-%m-%d")), "earnings_calendar", {})

    # 7. 新闻（AI / 半导体 / 能源）
    news_all: dict[str, list] = {}
    for ind in ("ai", "semi", "energy"):
        news_all[ind] = safe(lambda i=ind: mc.news(industry=i, per_source=3, max_sources=8, recent_days=1), f"news {ind}", [])

    # 8. 技术指标（SPY / QQQ / SMH + 权重前 5）
    tech_symbols = ["SPY", "QQQ", "SMH"] + MEGA_CAPS[:5]
    tech = {}
    with cf.ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(safe, (lambda s=s: mc.indicators_us(s)), f"indicators {s}"): s for s in tech_symbols}
        for fut in cf.as_completed(futs):
            tech[futs[fut]] = fut.result()

    snapshot = {
        "meta": {
            "collected_at_et": now_et.isoformat(),
            "collected_at_cn": now_cn.isoformat(),
            "market_session": market_session(now_et),
            "source": "mive.top /api/fetch (tencent + sina + treasury + cboe + nasdaq + rss)",
            "index_note": _index_note(indices),
        },
        "indices": indices,
        "sectors": sectors,
        "macro_etfs": macro_etfs,
        "stocks": stocks,
        "yield_curve": curve,
        "vix": vix_payload,
        "earnings_today": earnings,
        "news": news_all,
        "technicals": tech,
    }
    return snapshot


def market_session(now_et: dt.datetime) -> str:
    """粗略盘口状态（不含节假日日历）"""
    if now_et.weekday() >= 5:
        return "weekend"
    minutes = now_et.hour * 60 + now_et.minute
    if minutes < 4 * 60:
        return "closed"
    if minutes < 9 * 60 + 30:
        return "premarket"
    if minutes < 16 * 60:
        return "regular"
    if minutes < 20 * 60:
        return "afterhours"
    return "closed"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    os.makedirs(DATA_DIR, exist_ok=True)
    snap = collect_market()

    stamp = dt.datetime.now(CN).strftime("%Y-%m-%d_%H%M")
    path = args.out or os.path.join(DATA_DIR, f"{stamp}.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(snap, fh, ensure_ascii=False, indent=1)
    log(f"快照已写入 {path}")

    # 控制台摘要
    print("\n=== 指数 ===")
    for i in snap["indices"]:
        if i["price"] is not None:
            print(f"  {i['label']:16s} {i['price']:>10.2f}  {i['change_pct']:+.2f}%")
    print("\n=== 板块（强→弱）===")
    for s in snap["sectors"]:
        if s["change_pct"] is not None:
            print(f"  {s['label']:6s} {s['symbol']:5s} {s['change_pct']:+6.2f}%")
    print("\n=== 宏观 ===")
    yc = snap["yield_curve"]
    if yc.get("y10"):
        print(f"  2Y={yc.get('y2')}% 10Y={yc.get('y10')}% 30Y={yc.get('y30')}% 2s10s={yc.get('spread_2s10s'):+.0f}bp")
    vix_show = snap["vix"]
    hist_latest = (vix_show.get("history") or {}).get("latest") or {}
    print(f"  VIX(前收 {hist_latest.get('date','n/a')})={hist_latest.get('close')} 期限结构={vix_show['term'].get('shape')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
