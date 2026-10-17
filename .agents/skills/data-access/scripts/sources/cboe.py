"""CBOE 官方延时期权链(C 级:仅个人研究,仅美股):全链 + 希腊字母 + 0DTE / 异动 / 链级聚合。移植自 global-stock-data §6.1;经 _http.official_get 限流。"""
from __future__ import annotations

import csv
import io
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources._http import DataNotAvailable, assert_us_ticker, official_get  # noqa: E402

# 🔴 2026-10-14 产品侧修复(上游 v2.2.0 仍写 cdn.cboe.com):CBOE 已把 CDN 迁到 cdn-api.cboe.com,
#    旧域名现在一律 307 跳转,而 official_get 按策略不跟随跳转 ⇒ 期权链与报价整类端点失败。
#    改用跳转目标域名(实测期权链 1.6MB / 报价 / VIX 历史 CSV 都可用)。重跑上游移植时别把它改回去。
CBOE_BASE = "https://cdn-api.cboe.com/api/global/delayed_quotes"
_OSI = re.compile(r"^(?P<root>[A-Z][A-Z0-9]*)(?P<y>\d{2})(?P<m>\d{2})(?P<d>\d{2})(?P<cp>[CP])(?P<strike>\d{8})$")


def parse_osi(symbol: str) -> dict:
    m = _OSI.match(symbol or "")
    if not m:
        return {}
    g = m.groupdict()
    return {"expiry": f"20{g['y']}-{g['m']}-{g['d']}", "type": "call" if g["cp"] == "C" else "put", "strike": int(g["strike"]) / 1000.0}


def options_chain_cboe(ticker: str) -> dict:
    t = assert_us_ticker(ticker)
    raw = official_get(f"{CBOE_BASE}/options/{t}.json", as_json=True)
    data = raw.get("data") or {}
    cs = []
    for o in data.get("options") or []:
        meta = parse_osi(o.get("option", ""))
        if not meta:
            continue
        cs.append({"symbol": o["option"], **meta, "bid": o.get("bid"), "ask": o.get("ask"), "volume": o.get("volume") or 0, "open_interest": o.get("open_interest") or 0, "iv": o.get("iv"), "delta": o.get("delta"),
                   "gamma": o.get("gamma"), "vega": o.get("vega"), "theta": o.get("theta"), "rho": o.get("rho"), "last_trade_price": o.get("last_trade_price")})
    if not cs:
        raise DataNotAvailable(f"{t} 未返回任何期权合约(该标的可能无期权或不在 CBOE 覆盖范围)")
    return {"ticker": t, "timestamp": raw.get("timestamp"), "spot": data.get("current_price"), "contracts": cs}


def _et_today() -> str:
    now = datetime.now(timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        return now.astimezone(ZoneInfo("America/New_York")).strftime("%Y-%m-%d")
    except Exception:  # noqa: BLE001
        y = now.year
        mar8 = datetime(y, 3, 8, tzinfo=timezone.utc)
        dst_start = (mar8 + timedelta(days=(6 - mar8.weekday()) % 7)).replace(hour=7)
        nov1 = datetime(y, 11, 1, tzinfo=timezone.utc)
        dst_end = (nov1 + timedelta(days=(6 - nov1.weekday()) % 7)).replace(hour=6)
        return (now - timedelta(hours=4 if dst_start <= now < dst_end else 5)).strftime("%Y-%m-%d")


def filter_expiry(chain: dict, expiry: Optional[str] = None, dte_max: Optional[int] = None) -> list[dict]:
    cs = chain["contracts"]
    if expiry == "0DTE":
        return [c for c in cs if c["expiry"] == _et_today()]
    if expiry:
        return [c for c in cs if c["expiry"] == expiry]
    if dte_max is not None:
        today = datetime.strptime(_et_today(), "%Y-%m-%d")
        return [c for c in cs if 0 <= (datetime.strptime(c["expiry"], "%Y-%m-%d") - today).days <= dte_max]
    return cs


def unusual_activity(contracts: list[dict], min_volume: int = 500, vol_oi_min: float = 1.0) -> list[dict]:
    out = []
    for c in contracts:
        vol, oi = c["volume"], c["open_interest"]
        if vol < min_volume:
            continue
        ratio = vol / oi if oi > 0 else float("inf")
        if ratio >= vol_oi_min:
            out.append({**c, "vol_oi_ratio": round(ratio, 2) if oi > 0 else None})
    return sorted(out, key=lambda x: -x["volume"])


def chain_summary(contracts: list[dict]) -> dict:
    calls = [c for c in contracts if c["type"] == "call"]
    puts = [c for c in contracts if c["type"] == "put"]
    cv, pv = sum(c["volume"] for c in calls), sum(c["volume"] for c in puts)
    coi, poi = sum(c["open_interest"] for c in calls), sum(c["open_interest"] for c in puts)
    traded = [c for c in contracts if c["volume"] > 0 and c.get("iv")]
    tv = sum(c["volume"] for c in traded)
    vwiv = sum(c["iv"] * c["volume"] for c in traded) / tv if tv else None
    net_delta = sum((c.get("delta") or 0) * c["volume"] * 100 for c in contracts)
    return {"call_volume": cv, "put_volume": pv, "put_call_volume_ratio": round(pv / cv, 3) if cv else None, "call_oi": coi, "put_oi": poi, "put_call_oi_ratio": round(poi / coi, 3) if coi else None,
            "volume_weighted_iv": round(vwiv, 4) if vwiv else None, "net_delta_exposure_shares": round(net_delta), "contracts_total": len(contracts), "contracts_traded": len([c for c in contracts if c["volume"] > 0])}


def cboe_quote(ticker: str) -> dict:
    return official_get(f"{CBOE_BASE}/quotes/{assert_us_ticker(ticker)}.json", as_json=True)["data"]


def cboe_options_summary(ticker: str, expiry: Optional[str] = None, dte_max: Optional[int] = None, top_unusual: int = 20) -> dict:
    """端点函数:全链 → (可选按到期筛选)→ 按成交量排序前 N 张合约 + 到期日清单。链级聚合(量比 / 加权 IV / 净 delta)与异动比值属派生量,留给 calc(全链在 raw)。"""
    chain = options_chain_cboe(ticker)
    sel = filter_expiry(chain, expiry=expiry, dte_max=dte_max)
    return {"ticker": chain["ticker"], "timestamp": chain["timestamp"], "spot": chain["spot"], "filter": {"expiry": expiry, "dte_max": dte_max}, "selected": len(sel), "all_contracts": len(chain["contracts"]),
            "expiries": sorted({c["expiry"] for c in chain["contracts"]}), "top_by_volume": sorted(sel, key=lambda c: -(c["volume"] or 0))[:top_unusual]}


# ===== 波动率指数历史 / VIX 期限结构（移植自 global-stock-data v2.2.0 §6.3，2026-10-15） =====
# 指数 CSV 与期权/报价不在同一子路径；主机同样用迁移后的 cdn-api（见文件头 CBOE_BASE 的说明）。
CBOE_INDEX_CSV = "https://cdn-api.cboe.com/api/global/us_indices/daily_prices/{idx}_History.csv"
#: 期限类指数 → 名义天数（期限结构的横轴；只有这几个能做期限结构）
VOL_DAYS = {"VIX1D": 1, "VIX9D": 9, "VIX": 30, "VIX3M": 93, "VIX6M": 186, "VIX1Y": 365}
_INDEX_CODE = re.compile(r"^[A-Z0-9]{2,8}$")


def _ymd(s: Optional[str], label: str) -> Optional[str]:
    if s is None or s == "":
        return None
    try:
        return datetime.strptime(str(s), "%Y-%m-%d").date().isoformat()
    except ValueError:
        raise ValueError(f"{label} 要写成 YYYY-MM-DD，收到 {s!r}") from None


def vol_index_history(index: str = "VIX", start: Optional[str] = None, end: Optional[str] = None) -> list[dict]:
    """CBOE 波动率指数日线历史（VIX / VIX1D / VIX9D / VIX3M / VIX6M / VIX1Y / VVIX / SKEW / OVX / GVZ / VXN / RVX …）。

    返回 [{date, open, high, low, close}]，旧的在前；VVIX / SKEW / OVX / GVZ 的官方文件只有收盘价，
    open / high / low 为 None。区间内没有数据抛 DataNotAvailable（与仓库其余端点一致，不返回空信封冒充成功）。
    """
    idx = index.strip().upper() if isinstance(index, str) else ""
    if not _INDEX_CODE.match(idx):
        raise ValueError(f"无效的指数代码:{index!r}")
    lo, hi = _ymd(start, "start"), _ymd(end, "end")
    if lo and hi and lo > hi:
        raise ValueError(f"start {start} 晚于 end {end}")
    text = official_get(CBOE_INDEX_CSV.format(idx=idx))
    reader = csv.reader(io.StringIO(text))
    head = [h.strip().upper() for h in next(reader, [])]
    if not head or head[0] != "DATE":
        raise RuntimeError(f"CBOE {idx} 历史文件格式变了:{head[:5]}")
    ci = head.index("CLOSE") if "CLOSE" in head else (head.index(idx) if idx in head else len(head) - 1)
    oi = head.index("OPEN") if "OPEN" in head else None
    hi_i = head.index("HIGH") if "HIGH" in head else None
    li = head.index("LOW") if "LOW" in head else None

    def f(p: list[str], i: Optional[int]) -> Optional[float]:
        if i is None or i >= len(p) or p[i].strip() == "":
            return None
        try:
            return float(p[i])
        except ValueError:
            return None

    out: list[dict] = []
    for p in reader:
        if not p or not p[0].strip():
            continue
        try:
            d = datetime.strptime(p[0].strip(), "%m/%d/%Y").strftime("%Y-%m-%d")
        except ValueError:
            continue
        if (lo and d < lo) or (hi and d > hi):
            continue
        c = f(p, ci)
        if c is None:
            continue
        out.append({"date": d, "open": f(p, oi), "high": f(p, hi_i), "low": f(p, li), "close": c})
    if not out:
        raise DataNotAvailable(f"CBOE {idx} 在所选区间没有数据")
    return out


def vix_term_structure(indices=("VIX9D", "VIX", "VIX3M", "VIX6M", "VIX1Y")) -> dict:
    """VIX 期限结构（各期限指数的最新收盘）。

    shape: contango = 期限越长越高（常态）；backwardation = 短端高于长端（恐慌时）；mixed = 其他。
    dates_aligned=False 表示各指数最新日期不一致（CBOE 各文件更新时间不同），比较时留意 —— 如实带出来。
    """
    if isinstance(indices, str):
        indices = [indices]
    names: list[str] = []
    for ix in indices:
        ix = str(ix).strip().upper()
        if ix not in VOL_DAYS:
            raise ValueError(f"{ix} 不是期限类指数,可选 {list(VOL_DAYS)}")
        names.append(ix)
    points: list[dict] = []
    for ix in names:
        try:
            hist = vol_index_history(ix)
        except DataNotAvailable:
            continue      # 单个期限缺文件不拖垮整条期限结构;缺了会在 points 里少一个
        last = hist[-1]
        points.append({"index": ix, "days": VOL_DAYS[ix], "date": last["date"], "close": last["close"]})
    if len(points) < 2:
        raise DataNotAvailable("期限类指数取到的少于 2 个,无法构成期限结构")
    points.sort(key=lambda p: p["days"])
    dates = {p["date"] for p in points}
    closes = [p["close"] for p in points]
    shape = "contango" if all(b >= a for a, b in zip(closes, closes[1:])) else ("backwardation" if closes[0] > closes[-1] else "mixed")
    return {"date": max(dates), "dates_aligned": len(dates) == 1, "points": points, "shape": shape,
            "front_back_spread": round(closes[-1] - closes[0], 2)}
