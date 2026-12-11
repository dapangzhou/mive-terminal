#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美股盘面雷达 · 终端数据流（tape）

不做网页。每 N 分钟（默认 15）采集一次，向终端追加一条时间戳记录，
同时落到 tape/YYYY-MM-DD.tape（人读）与 tape/ticks.jsonl（机读）。

用法:
  python3 scripts/tape.py --once            # 只打一条
  python3 scripts/tape.py --watch           # 每 15 分钟追加一条，前台常驻
  python3 scripts/tape.py --watch --interval 5
  python3 scripts/tape.py --tail 8          # 回看今日最近 8 条
  python3 scripts/tape.py --raw --once      # 纯 key=value 行，便于管道
  python3 scripts/tape.py --stop            # 停止后台 watcher
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import signal
import sys
import time
import unicodedata
from zoneinfo import ZoneInfo

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS)
TAPE_DIR = os.path.join(ROOT, "tape")
LOG_DIR = os.path.join(ROOT, "logs")
DATA_DIR = os.path.join(ROOT, "data")
PID_PATH = os.path.join(LOG_DIR, "tape.pid")
OUT_PATH = os.path.join(LOG_DIR, "tape.out")

sys.path.insert(0, SCRIPTS)

CN = ZoneInfo("Asia/Shanghai")
ET = ZoneInfo("America/New_York")

RESET = "\033[0m"
DIM = "\033[2m"
BOLD = "\033[1m"
UP = "\033[38;5;35m"      # 绿 = 涨（美股口径）
DOWN = "\033[38;5;167m"   # 红 = 跌
WARN = "\033[38;5;214m"
COOL = "\033[38;5;110m"

SESSION_CN = {
    "regular": "常规盘",
    "premarket": "盘前",
    "afterhours": "盘后",
    "closed": "休市",
    "weekend": "周末",
}


class TickIncomplete(RuntimeError):
    """核心数据缺失，本轮不可写盘"""


# ---------- 文本宽度（中文占 2 列） ----------

def w(s: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in str(s))


def pad(s: str, width: int, align: str = "left") -> str:
    s = str(s)
    gap = max(0, width - w(s))
    if align == "right":
        return " " * gap + s
    if align == "center":
        left = gap // 2
        return " " * left + s + " " * (gap - left)
    return s + " " * gap


def color(v, text: str = None) -> str:
    text = text if text is not None else f"{v:+.2f}%"
    if not isinstance(v, (int, float)):
        return DIM + "n/a" + RESET
    c = UP if v > 0 else DOWN if v < 0 else DIM
    return f"{c}{text}{RESET}"


def pct(v, width: int = 7) -> str:
    if not isinstance(v, (int, float)):
        return DIM + pad("n/a", width, "right") + RESET
    return color(v, pad(f"{v:+.2f}%", width, "right"))


def num(v, width: int = 9) -> str:
    if not isinstance(v, (int, float)):
        return DIM + pad("n/a", width, "right") + RESET
    return pad(f"{v:,.2f}", width, "right")


# ---------- 采集 + 分析 ----------

def market_session(now_et: dt.datetime) -> str:
    """粗盘口状态（不含节假日日历）"""
    if now_et.weekday() >= 5:
        return "weekend"
    m = now_et.hour * 60 + now_et.minute
    if m < 4 * 60:
        return "closed"
    if m < 9 * 60 + 30:
        return "premarket"
    if m < 16 * 60:
        return "regular"
    if m < 20 * 60:
        return "afterhours"
    return "closed"


def load_technicals() -> dict:
    """均线 / RSI 用日线（T-1 收盘），只需每轮取一次，失败不影响主流程"""
    import mive_client as mc
    out = {}
    for sym in ("SPY", "SMH"):
        try:
            out[sym] = mc.indicators_us(sym)
        except Exception:
            out[sym] = {}
    return out


def load_macro() -> dict:
    """国债曲线 + VIX 期限结构（都是 T-1 口径）"""
    import mive_client as mc
    out = {"yield": {}, "vixterm": {}}
    try:
        out["yield"] = mc.yield_curve()
    except Exception:
        pass
    try:
        out["vixterm"] = mc.vix_term()
    except Exception:
        pass
    return out


def build_tick(do_crosscheck: bool = True, keep_snapshot: bool = False) -> dict:
    """一次 tick：雅虎实时价为主源，国债/均线为 T-1 辅助

    核心标的缺失时抛 TickIncomplete，由调用方丢弃本轮 —— 绝不写半空的记录。
    """
    import live_quote as lq

    live = lq.fetch_all()

    # 完整性闸门：SPX / NDX / 板块至少 8 个 / 宏观 ETF 至少 3 个
    idx_chk = {x["symbol"]: x for x in live["indices"]}
    miss_idx = [s for s in ("INX", "NDX") if not isinstance((idx_chk.get(s) or {}).get("price"), (int, float))]
    sec_ok = sum(1 for x in live["sectors"] if isinstance(x.get("change_pct"), (int, float)))
    mac_ok = sum(1 for x in live["macro"] if isinstance(x.get("change_pct"), (int, float)))
    h = live.get("health") or {}
    if miss_idx or sec_ok < 8 or mac_ok < 3:
        raise TickIncomplete(
            f"核心数据缺失（指数缺 {miss_idx or '无'}，板块 {sec_ok}/12，宏观 {mac_ok}/7，"
            f"总量 {h.get('ok')}/{h.get('total')}）"
        )

    macro = load_macro()
    tech = load_technicals()

    xchk = None
    if do_crosscheck:
        try:
            import ths_crosscheck as tc
            import mive_client as mc
            reading = tc.read()
            if reading.code:
                xchk = tc.cross_check(mc.quote(reading.code))
        except Exception:
            xchk = None

    idx = {x["symbol"]: x for x in live["indices"]}
    sec = {x["symbol"]: x for x in live["sectors"]}
    mac = {x["symbol"]: x for x in live["macro"]}
    wat = {x["symbol"]: x for x in live["watch"]}

    # --- 宽度：RSP（等权）− SPY（市值加权） ---
    rsp_c = (wat.get("RSP") or {}).get("change_pct")
    spy_c = (wat.get("SPY") or {}).get("change_pct")
    breadth = rsp_c - spy_c if isinstance(rsp_c, (int, float)) and isinstance(spy_c, (int, float)) else None
    if breadth is None:
        breadth_state = None
    elif breadth > 1.0:
        breadth_state = "narrow_decline"
    elif breadth > 0.2:
        breadth_state = "mild_narrow"
    elif breadth > -0.2:
        breadth_state = "broad_based"
    elif breadth > -1.0:
        breadth_state = "mild_broad"
    else:
        breadth_state = "broad_selloff"

    # --- 防御 / 进攻 ---
    def avg(syms):
        vals = [sec.get(s, {}).get("change_pct") for s in syms]
        vals = [v for v in vals if isinstance(v, (int, float))]
        return sum(vals) / len(vals) if vals else None

    def_avg = avg(["XLP", "XLV", "XLU"])
    off_avg = avg(["XLK", "XLY", "XLI"])
    rotation = def_avg - off_avg if isinstance(def_avg, (int, float)) and isinstance(off_avg, (int, float)) else None
    if rotation is None:
        rotation_state = None
    elif rotation > 3:
        rotation_state = "risk_off_strong"
    elif rotation > 1:
        rotation_state = "risk_off"
    elif rotation > -1:
        rotation_state = "neutral"
    elif rotation > -3:
        rotation_state = "risk_on"
    else:
        rotation_state = "risk_on_strong"

    # --- 信用 / 利率 ---
    y10 = (macro.get("yield") or {}).get("y10")
    y2 = (macro.get("yield") or {}).get("y2")
    spread = (macro.get("yield") or {}).get("spread_2s10s")
    tlt = (mac.get("TLT") or {}).get("change_pct")
    hyg = (mac.get("HYG") or {}).get("change_pct")
    if isinstance(tlt, (int, float)) and isinstance(hyg, (int, float)):
        if hyg < -0.5:
            credit_state = "credit_stress"
        elif isinstance(spread, (int, float)) and spread < 0 and tlt < 0:
            credit_state = "rates_shock"
        elif tlt > 0.3 and hyg > -0.2:
            credit_state = "flight_to_quality_orderly"
        elif tlt < -0.3 and hyg < 0:
            credit_state = "risk_off_broad"
        else:
            credit_state = "neutral"
    else:
        credit_state = None

    # --- VIX：雅虎盘中（有延迟），期限结构为 T-1 ---
    vix_live = live.get("vix") or {}
    vix_term = (macro.get("vixterm") or {})
    vix_spot = vix_live.get("spot")
    if not isinstance(vix_spot, (int, float)):
        vix_spot = vix_term.get("vix_spot")
    vix_shape = vix_term.get("shape")

    # --- 技术面 / 触发器 ---
    spy_t = tech.get("SPY") or {}
    smh_t = tech.get("SMH") or {}
    spy_ma20, spy_ma60 = spy_t.get("ma20"), spy_t.get("ma60")
    spy_px = (wat.get("SPY") or {}).get("price")
    sox_px = (idx.get("SOX") or {}).get("price")
    sox_is_proxy = (idx.get("SOX") or {}).get("kind") == "proxy"
    smh_px = (sec.get("SMH") or {}).get("price")
    smh_ma20 = smh_t.get("ma20")

    triggers = []
    if isinstance(spy_px, (int, float)) and isinstance(spy_ma20, (int, float)):
        triggers.append({"item": "SPY 失守 20 日线", "level": f"{spy_ma20:,.2f}",
                         "hit": spy_px < spy_ma20, "meaning": "短期趋势转弱"})
    if isinstance(spy_px, (int, float)) and isinstance(spy_ma60, (int, float)):
        triggers.append({"item": "SPY 失守 60 日线", "level": f"{spy_ma60:,.2f}",
                         "hit": spy_px < spy_ma60, "meaning": "中期趋势破坏"})
    # 半导体：价格与均线必须同标的同量纲（SMH vs SMH MA20），
    # 不可拿 SOX 点位去比 SMH 均线 —— 两者相差近 20 倍
    if isinstance(smh_px, (int, float)) and isinstance(smh_ma20, (int, float)):
        triggers.append({"item": "半导体(SMH)失守 20 日线", "level": f"{smh_ma20:,.2f}",
                         "hit": smh_px < smh_ma20, "meaning": "AI 交易趋势性下跌"})
    if isinstance(y10, (int, float)):
        triggers.append({"item": "10Y 升破 5.15%", "level": "5.15%",
                         "hit": y10 > 5.15, "meaning": "估值压力二次来袭"})
    if isinstance(hyg, (int, float)):
        triggers.append({"item": "HYG 单日跌超 0.5%", "level": "-0.5%",
                         "hit": hyg < -0.5, "meaning": "信用开始定价"})
    if isinstance(vix_spot, (int, float)):
        triggers.append({"item": "VIX 升破 25", "level": "25",
                         "hit": vix_spot > 25, "meaning": "波动率进入压力区"})

    # --- 盘面性质 ---
    spx_c = (idx.get("INX") or {}).get("change_pct")
    ndx_c = (idx.get("NDX") or {}).get("change_pct")
    semi_c = (idx.get("SOX") or {}).get("change_pct")
    if not isinstance(semi_c, (int, float)):
        semi_c = (sec.get("SMH") or {}).get("change_pct")

    def reg():
        if credit_state == "credit_stress" or (isinstance(vix_spot, (int, float)) and vix_spot > 30):
            return "systemic_risk_off", "系统性风险：信用与波动率同步恶化"
        if breadth_state == "broad_selloff" and isinstance(spx_c, (int, float)) and spx_c < -1:
            return "broad_selloff", "全面下跌：宽度负溢价，撤退而非轮动"
        if credit_state == "rates_shock":
            return "rates_shock", "利率冲击：股债同跌，贴现率主导"
        if (breadth_state in ("narrow_decline", "mild_narrow", "broad_based", "mild_broad")
                and isinstance(semi_c, (int, float)) and isinstance(spx_c, (int, float))
                and isinstance(ndx_c, (int, float))
                and semi_c < spx_c - 2 and ndx_c < spx_c):
            return "narrow_ai_deleveraging", "AI/半导体单点出清，宽度为正，属持仓再平衡"
        if rotation_state in ("risk_off", "risk_off_strong") and isinstance(spx_c, (int, float)) and spx_c < 0:
            return "defensive_rotation", "防御轮动：资金切向必需消费/医疗/公用"
        if rotation_state in ("risk_on", "risk_on_strong") and isinstance(spx_c, (int, float)) and spx_c > 0:
            return "risk_on", "风险偏好回升：进攻板块领涨"
        if isinstance(spx_c, (int, float)) and abs(spx_c) < 0.5:
            return "range", "窄幅震荡，方向未定"
        return "mixed", "涨跌互现，缺少统一驱动"

    regime, headline = reg()

    tick = {
        "ts_cn": dt.datetime.now(CN).isoformat(timespec="seconds"),
        "ts_et": dt.datetime.now(ET).isoformat(timespec="seconds"),
        "session": market_session(dt.datetime.now(ET)),
        "regime": regime,
        "headline": headline,
        "spx": (idx.get("INX") or {}).get("price"),
        "spx_pct": spx_c,
        "ndx": (idx.get("NDX") or {}).get("price"),
        "ndx_pct": ndx_c,
        "dji": (idx.get("DJI") or {}).get("price"),
        "dji_pct": (idx.get("DJI") or {}).get("change_pct"),
        "sox": sox_px,
        "sox_pct": (idx.get("SOX") or {}).get("change_pct"),
        "smh": smh_px,
        "smh_pct": (sec.get("SMH") or {}).get("change_pct"),
        "semis_proxy": sox_is_proxy,
        "rut": (idx.get("RUT") or {}).get("price"),
        "rut_pct": (idx.get("RUT") or {}).get("change_pct"),
        "y10": y10, "y2": y2, "spread": spread,
        "curve_date": (macro.get("yield") or {}).get("date"),
        "vix": vix_spot,
        "vix_prev": vix_live.get("prev_close"),
        "vix_pct": vix_live.get("change_pct"),
        "vix_time": vix_live.get("quote_time"),
        "vix_lag": vix_live.get("lag_seconds"),
        "vix_shape": vix_shape,
        "tlt": tlt, "hyg": hyg,
        "gld": (mac.get("GLD") or {}).get("change_pct"),
        "uso": (mac.get("USO") or {}).get("change_pct"),
        "uup": (mac.get("UUP") or {}).get("change_pct"),
        "breadth": breadth,
        "breadth_state": breadth_state,
        "rotation": rotation,
        "rotation_state": rotation_state,
        "credit_state": credit_state,
        "spy_price": spy_px,
        "spy_ma20": spy_ma20,
        "spy_ma60": spy_ma60,
        "rsi_spy": spy_t.get("rsi6"),
        "rsi_smh": smh_t.get("rsi6"),
        "triggers": triggers,
        "sectors": [{"s": x["symbol"], "l": x["label"], "p": x["change_pct"]} for x in live["sectors"]],
        "metals": [{"s": x["symbol"], "l": x["label"], "p": x["change_pct"], "px": x["price"]}
                   for x in live["watch"] if x["symbol"] in
                   ("SCCO", "CENX", "COPX", "AA", "FCX", "XME", "LIT", "MP", "SQM", "ALB")],
        "energy": [{"s": x["symbol"], "l": x["label"], "p": x["change_pct"]}
                   for x in live["watch"] if x["symbol"] in ("XOM", "CVX", "SLB", "HAL", "OIH", "VLO")],
        "xchk": None if not xchk else {
            "passed": xchk.get("passed"),
            "detail": next((c["detail"] for c in xchk.get("checks", []) if c["item"] == "价格偏差"), ""),
        },
        "health": live.get("health") or {},
        "lags": {
            "INX": (idx.get("INX") or {}).get("lag_seconds"),
            "SOX": (idx.get("SOX") or {}).get("lag_seconds"),
            "RUT": (idx.get("RUT") or {}).get("lag_seconds"),
        },
    }
    return tick


# ---------- 历史 / 差分 ----------

def tape_path() -> str:
    return os.path.join(TAPE_DIR, f"{dt.datetime.now(CN):%Y-%m-%d}.tape")


def jsonl_path() -> str:
    return os.path.join(TAPE_DIR, f"{dt.datetime.now(CN):%Y-%m-%d}.jsonl")


def load_recent(n: int = 48) -> list[dict]:
    path = jsonl_path()
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out[-n:]


def delta(prev: dict | None, cur: dict, key: str):
    if not prev:
        return None
    a, b = prev.get(key), cur.get(key)
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        d = b - a
        return d if abs(d) >= 0.01 else None
    return None


# ---------- 渲染 ----------

def spark(vals: list, width: int = 12) -> str:
    vals = [v for v in vals if isinstance(v, (int, float))]
    if len(vals) < 2:
        return ""
    vals = vals[-width:]
    lo, hi = min(vals), max(vals)
    if hi == lo:
        return "▁" * len(vals)
    blocks = "▁▂▃▄▅▆▇█"
    return "".join(blocks[int((v - lo) / (hi - lo) * (len(blocks) - 1))] for v in vals)


def semi_cell(t: dict) -> str:
    """半导体：SOX 原生；若已回退到 SMH 则标 *"""
    if t.get("sox") is not None and not t.get("semis_proxy"):
        return f"{DIM}SOX{RESET} {num(t.get('sox'))} {pct(t.get('sox_pct'))}"
    return f"{DIM}SMH*{RESET} {num(t.get('smh'))} {pct(t.get('smh_pct'))}"


def vix_cell(t: dict) -> str:
    """VIX 盘中读数（雅虎，带延迟）；缺失时显式 n/a"""
    v = t.get("vix")
    if not isinstance(v, (int, float)):
        return f"{DIM}VIX{RESET} n/a"
    lag = t.get("vix_lag")
    tail = f"{DIM}·{lag // 60}min{RESET}" if isinstance(lag, int) and lag >= 60 else ""
    pv = t.get("vix_pct")
    chg = ""
    if isinstance(pv, (int, float)) and abs(pv) > 0.05:
        mark = "▲" if pv > 0 else "▼"
        col = DOWN if pv > 0 else UP
        chg = f"{col}{mark}{abs(pv):.1f}%{RESET}"
    tone = WARN if v > 22 else ""
    return f"{DIM}VIX{RESET} {tone}{v:.2f}{RESET} {chg}{tail}".replace("  ", " ")


def render_header(t: dict, prev: dict | None, history: list[dict]) -> list[str]:
    session = SESSION_CN.get(t.get("session") or "", t.get("session") or "?")
    ts = dt.datetime.fromisoformat(t["ts_cn"]).strftime("%H:%M")
    et = dt.datetime.fromisoformat(t["ts_et"]).strftime("%H:%M")
    line1 = (
        f"{BOLD}{ts}{RESET} {DIM}北京 / {et} 美东{RESET}  "
        f"{COOL}{session}{RESET}  "
        f"{DIM}regime{RESET} {t.get('regime') or '?'}"
    )
    out = [line1]

    spx_spark = spark([h.get("spx") for h in history] + [t.get("spx")])
    d_spx = delta(prev, t, "spx")
    d_txt = f" {DIM}({d_spx:+.2f}){RESET}" if d_spx is not None else ""
    out.append(
        f"  SPX {num(t.get('spx'))} {pct(t.get('spx_pct'))}{d_txt}  {DIM}{spx_spark}{RESET}"
    )
    out.append(
        "  " + "  ".join([
            f"{DIM}NDX{RESET} {num(t.get('ndx'))} {pct(t.get('ndx_pct'))}",
            f"{DIM}DJI{RESET} {num(t.get('dji'))} {pct(t.get('dji_pct'))}",
            semi_cell(t),
        ])
    )
    spread_txt = f"{t['spread']:+.0f}bp" if isinstance(t.get("spread"), (int, float)) else "n/a"
    out.append(
        "  " + "  ".join([
            f"{DIM}10Y{RESET} {pad(t.get('y10') if t.get('y10') is not None else 'n/a', 5)}",
            f"{DIM}2s10s{RESET} {spread_txt}",
            vix_cell(t),
            f"{DIM}TLT{RESET} {pct(t.get('tlt'), 7)}",
            f"{DIM}HYG{RESET} {pct(t.get('hyg'), 7)}",
        ])
    )
    return out


def render_gauges(t: dict, prev: dict | None) -> list[str]:
    b = t.get("breadth")
    r = t.get("rotation")
    b_s = f"{b:+.2f}%" if isinstance(b, (int, float)) else "n/a"
    r_s = f"{r:+.2f}pp" if isinstance(r, (int, float)) else "n/a"

    def shift(key):
        d = delta(prev, t, key)
        if d is None or abs(d) < 0.01:
            return ""
        return f" {DIM}({d:+.2f}){RESET}"

    trig = t.get("triggers") or []
    hit = sum(1 for x in trig if x["hit"])
    bar = "".join("▮" if x["hit"] else "▯" for x in trig)

    return [
        "  " + "  ".join([
            f"{DIM}宽度{RESET} {pad(b_s, 7, 'right')}{shift('breadth')} {DIM}{t.get('breadth_state')}{RESET}",
            f"{DIM}防御-进攻{RESET} {pad(r_s, 8, 'right')}{shift('rotation')} {DIM}{t.get('rotation_state')}{RESET}",
            f"{DIM}触发{RESET} {hit}/{len(trig)} {bar}",
        ])
    ]


def render_sectors(t: dict) -> list[str]:
    secs = [x for x in (t.get("sectors") or []) if isinstance(x.get("p"), (int, float))]
    if not secs:
        return []
    lead = secs[:5]
    lag = secs[-4:]
    cells = [f"{x['l']}{pct(x['p'], 7)}" for x in lead]
    cells.append(f"{DIM}…{RESET}")
    cells += [f"{x['l']}{pct(x['p'], 7)}" for x in lag]
    return ["  " + "  ".join(cells)]


def render_metals(t: dict) -> list[str]:
    ms = t.get("metals") or []
    if not ms:
        return []
    cu = next((m for m in ms if m["s"] == "COPX"), None)
    al = next((m for m in ms if m["s"] == "AA"), None)
    li = next((m for m in ms if m["s"] == "LIT"), None)
    cells = []
    for tag, m in (("铜", cu), ("铝", al), ("锂", li)):
        if m:
            cells.append(f"{DIM}{tag}{RESET} {m['s']} {pct(m.get('p'), 7)}")
    return ["  " + "  ".join(cells) + f"  {DIM}(权益代理，非现货){RESET}"]


def render_xchk(t: dict) -> list[str]:
    x = t.get("xchk")
    if not x:
        return [f"  {DIM}交叉校验 跳过（同花顺未运行）{RESET}"]
    ok = x.get("passed")
    tag = f"{UP}通过{RESET}" if ok else f"{WARN}偏差{RESET}"
    return [f"  {DIM}交叉校验{RESET} {tag} {DIM}{x.get('detail', '')}{RESET}"]


def render_events(prev: dict | None, t: dict, history: list[dict]) -> list[str]:
    """状态变化 → 事件行（流的核心）"""
    out = []
    if not prev:
        return out

    # 触发器翻转
    pmap = {x["item"]: x["hit"] for x in prev.get("triggers") or []}
    for x in t.get("triggers") or []:
        was = pmap.get(x["item"])
        if was is None or was == x["hit"]:
            continue
        if x["hit"]:
            out.append(f"  {DOWN}▲ 新触发{RESET} {x['item']} @ {x.get('level')}")
        else:
            out.append(f"  {UP}▼ 解除{RESET} {x['item']} @ {x.get('level')}")

    # regime / 宽度 / 轮动状态切换
    for key, label in (("regime", "盘面性质"), ("breadth_state", "宽度状态"),
                       ("rotation_state", "轮动状态"), ("credit_state", "信用状态")):
        if prev.get(key) != t.get(key):
            out.append(f"  {WARN}◆ {label}{RESET} {DIM}{prev.get(key)}{RESET} → {BOLD}{t.get(key)}{RESET}")

    # 板块领涨切换
    def top(snap):
        s = [x for x in (snap.get("sectors") or []) if isinstance(x.get("p"), (int, float))]
        return s[0]["l"] if s else None

    if top(prev) != top(t):
        out.append(f"  {COOL}◆ 领涨板块{RESET} {DIM}{top(prev)}{RESET} → {BOLD}{top(t)}{RESET}")

    # 区间新高/新低（当日）
    s_val, _, s_tag = semi_val(t)
    for key, label, cur in (("spx", "SPX", t.get("spx")), (s_tag.lower(), s_tag, s_val)):
        vals = [h.get(key) for h in history if isinstance(h.get(key), (int, float))]
        if isinstance(cur, (int, float)) and len(vals) >= 3:
            if cur > max(vals):
                out.append(f"  {UP}↑ {label} 当日区间新高{RESET} {num(cur)}")
            elif cur < min(vals):
                out.append(f"  {DOWN}↓ {label} 当日区间新低{RESET} {num(cur)}")
    return out


def semi_val(t: dict):
    if t.get("sox") is not None and not t.get("semis_proxy"):
        return t.get("sox"), t.get("sox_pct"), "SOX"
    return t.get("smh"), t.get("smh_pct"), "SMH"


def render_plain(t: dict, prev: dict | None, history: list[dict]) -> str:
    session = SESSION_CN.get(t.get("session") or "", "?")
    ts = dt.datetime.fromisoformat(t["ts_cn"]).strftime("%Y-%m-%d %H:%M")
    trig = t.get("triggers") or []
    hit = sum(1 for x in trig if x["hit"])
    s_px, s_pct, s_tag = semi_val(t)
    parts = [
        f"[{ts}] {session} {t.get('regime')}",
        f"SPX {t.get('spx')} {fmt(t.get('spx_pct'))}",
        f"NDX {t.get('ndx')} {fmt(t.get('ndx_pct'))}",
        f"DJI {t.get('dji')} {fmt(t.get('dji_pct'))}",
        f"{s_tag} {s_px} {fmt(s_pct)}",
        f"10Y {t.get('y10')}",
        f"2s10s {fmt_bp(t.get('spread'))}",
        f"VIX {t.get('vix')} {fmt(t.get('vix_pct'))}",
        f"breadth {fmt(t.get('breadth'))} {t.get('breadth_state')}",
        f"def-off {fmt_pp(t.get('rotation'))} {t.get('rotation_state')}",
        f"trig {hit}/{len(trig)}",
    ]
    if prev:
        d = delta(prev, t, "spx")
        if d is not None:
            parts.append(f"dSPX {d:+.2f}")
        pk = "sox" if s_tag == "SOX" else "smh"
        if isinstance(s_px, (int, float)) and isinstance(prev.get(pk), (int, float)):
            parts.append(f"d{s_tag} {s_px - prev[pk]:+.2f}")
    x = t.get("xchk")
    parts.append(f"xchk {'ok' if x and x.get('passed') else 'skip' if not x else 'dev'}")
    h = t.get("health") or {}
    if h:
        parts.append(f"feed {h.get('ok')}/{h.get('total')} lag{h.get('lag_p50')}s")
    return " | ".join(str(p) for p in parts)


def fmt(v):
    return f"{v:+.2f}%" if isinstance(v, (int, float)) else "n/a"


def fmt_bp(v):
    return f"{v:+.0f}bp" if isinstance(v, (int, float)) else "n/a"


def fmt_pp(v):
    return f"{v:+.2f}pp" if isinstance(v, (int, float)) else "n/a"


def render_data_line(t: dict) -> list[str]:
    """数据源健康度 + 口径声明（每轮固定提示，避免把 T-1 当盘中）"""
    h = t.get("health") or {}
    ok, total = h.get("ok"), h.get("total")
    lag50, lagmax = h.get("lag_p50"), h.get("lag_max")
    failed = h.get("failed") or []
    feed = f"行情源 {ok}/{total}" if total else "行情源 n/a"
    if isinstance(lag50, int):
        feed += f" · 中位延迟 {lag50}s"
    if isinstance(lagmax, int) and lagmax > 120:
        feed += f" · 最大 {lagmax}s"
    if failed:
        feed += f" · 失败 {'/'.join(failed[:4])}"
    out = [f"  {DIM}{feed}{RESET}"]
    out.append(f"  {DIM}VIX 盘中读数有延迟；10Y/2s10s 与均线为 T-1 收盘口径｜非投资建议{RESET}")
    return out


def emit(t: dict, prev: dict | None, history: list[dict], raw: bool = False, quiet: bool = False) -> str:
    """渲染一条记录，落盘并打印"""
    os.makedirs(TAPE_DIR, exist_ok=True)
    plain = render_plain(t, prev, history)

    with open(tape_path(), "a", encoding="utf-8") as fh:
        fh.write(plain + "\n")
    with open(jsonl_path(), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(t, ensure_ascii=False) + "\n")

    if raw:
        block = plain
    else:
        lines = []
        lines += render_header(t, prev, history)
        lines += render_gauges(t, prev)
        lines += render_events(prev, t, history)
        lines += render_sectors(t)
        lines += render_metals(t)
        lines += render_xchk(t)
        lines += render_data_line(t)
        block = "\n".join(lines)

    if not quiet:
        print(block, flush=True)
        print("", flush=True)
    return plain


# ---------- 调度 ----------

def seconds_to_next_quarter(interval_min: int) -> float:
    now = time.time()
    step = interval_min * 60
    return step - (now % step)


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def watch(interval_min: int, raw: bool, align: bool, crosscheck: bool, keep_snapshot: bool,
          only_market_hours: bool = True) -> int:
    os.makedirs(LOG_DIR, exist_ok=True)
    with open(PID_PATH, "w", encoding="utf-8") as fh:
        fh.write(str(os.getpid()))

    stop = {"flag": False}

    def handler(signum, frame):
        stop["flag"] = True

    signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGTERM, handler)

    print(f"{DIM}tape 已启动 · 每 {interval_min} 分钟一条 · Ctrl-C 退出 · pid={os.getpid()}{RESET}", flush=True)
    first = True
    idle_note_at = None
    while not stop["flag"]:
        if not first:
            wait_s = seconds_to_next_quarter(interval_min) if align else interval_min * 60
            end = time.time() + wait_s
            while time.time() < end and not stop["flag"]:
                time.sleep(min(5, max(0.2, end - time.time())))
            if stop["flag"]:
                break
        first = False

        # 非交易时段不采集（避免 6000+ 次/日 的无效请求），只每小时留一行心跳
        session = market_session(dt.datetime.now(ET))
        if only_market_hours and session in ("closed", "weekend"):
            hour_key = dt.datetime.now(CN).strftime("%Y-%m-%d %H")
            if idle_note_at != hour_key:
                idle_note_at = hour_key
                print(f"  {DIM}{dt.datetime.now(CN):%H:%M} 北京 · 美股{session}，暂停采集"
                      f"（--24h 可强制连续）{RESET}", flush=True)
            continue

        try:
            history = load_recent(48)
            prev = history[-1] if history else None
            tick = build_tick(do_crosscheck=crosscheck, keep_snapshot=keep_snapshot)
            emit(tick, prev, history, raw=raw)
        except TickIncomplete as exc:
            # 数据缺失：退避后补一次，仍失败则丢弃本轮并留痕（不写半空记录）
            print(f"  {WARN}本轮数据不足，30s 后重试{RESET} {DIM}{exc}{RESET}", flush=True)
            time.sleep(30)
            if stop["flag"]:
                break
            try:
                history = load_recent(48)
                prev = history[-1] if history else None
                tick = build_tick(do_crosscheck=crosscheck, keep_snapshot=keep_snapshot)
                emit(tick, prev, history, raw=raw)
            except Exception as exc2:
                print(f"  {DOWN}本轮丢弃{RESET} {DIM}{exc2}{RESET}", flush=True)
        except Exception as exc:
            print(f"  {WARN}本轮失败{RESET} {exc}", flush=True)
            time.sleep(5)

    try:
        os.remove(PID_PATH)
    except OSError:
        pass
    print(f"{DIM}tape 已停止{RESET}", flush=True)
    return 0


def stop_daemon() -> int:
    if not os.path.exists(PID_PATH):
        print("没有运行中的 tape 进程")
        return 0
    pid = int(open(PID_PATH).read().strip())
    if not pid_alive(pid):
        os.remove(PID_PATH)
        print("pid 文件残留，已清理")
        return 0
    os.kill(pid, signal.SIGTERM)
    print(f"已发送停止信号 pid={pid}")
    return 0


def status() -> int:
    if os.path.exists(PID_PATH):
        pid = int(open(PID_PATH).read().strip())
        if pid_alive(pid):
            print(f"{UP}运行中{RESET} pid={pid}")
        else:
            print(f"{WARN}进程已退出{RESET}（pid 文件残留）")
    else:
        print("未运行")
    ticks = load_recent(1)
    if ticks:
        t = ticks[-1]
        ts = dt.datetime.fromisoformat(t["ts_cn"]).strftime("%Y-%m-%d %H:%M")
        age = (dt.datetime.now(CN) - dt.datetime.fromisoformat(t["ts_cn"])).total_seconds() / 60
        print(f"最近一条 {ts}（{age:.0f} 分钟前）· SPX {t.get('spx')} {fmt(t.get('spx_pct'))}")
    n = len(load_recent(10000))
    print(f"今日累计 {n} 条")
    return 0


def follow(n: int = 10) -> int:
    """跟随查看：先回放最近 n 条，再持续追加"""
    path = tape_path()
    pos = 0
    shown = 0
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            lines = [x.rstrip("\n") for x in fh if x.strip()]
        for line in lines[-n:]:
            print(line, flush=True)
        pos = os.path.getsize(path)
    print(f"{DIM}--- 跟随中（Ctrl-C 退出）---{RESET}", flush=True)
    try:
        while True:
            if os.path.exists(path):
                size = os.path.getsize(path)
                if size > pos:
                    with open(path, encoding="utf-8") as fh:
                        fh.seek(pos)
                        for line in fh:
                            line = line.rstrip("\n")
                            if line.strip():
                                print(line, flush=True)
                    pos = size
                elif size < pos:
                    pos = 0
            time.sleep(3)
    except KeyboardInterrupt:
        print(f"\n{DIM}已退出跟随{RESET}")
    return 0


def tail(n: int) -> int:
    path = tape_path()
    if not os.path.exists(path):
        print("今天还没有 tape 记录")
        return 0
    with open(path, encoding="utf-8") as fh:
        lines = [x.rstrip("\n") for x in fh if x.strip()]
    for line in lines[-n:]:
        print(line)
    return 0


def start_daemon(interval_min: int, raw: bool, align: bool, crosscheck: bool,
                 only_market_hours: bool = True) -> int:
    import subprocess
    if os.path.exists(PID_PATH):
        try:
            pid = int(open(PID_PATH).read().strip())
            if pid_alive(pid):
                print(f"已在运行 pid={pid}，先 --stop 再启动")
                return 1
        except ValueError:
            pass
    cmd = [sys.executable, os.path.abspath(__file__), "--watch", "--interval", str(interval_min)]
    if raw:
        cmd.append("--raw")
    if not align:
        cmd.append("--no-align")
    if not crosscheck:
        cmd.append("--no-crosscheck")
    if not only_market_hours:
        cmd.append("--24h")
    os.makedirs(LOG_DIR, exist_ok=True)
    log = open(OUT_PATH, "a", encoding="utf-8")
    log.write(f"\n===== 启动 {dt.datetime.now(CN):%Y-%m-%d %H:%M:%S} =====\n")
    log.flush()
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT,
                            start_new_session=True, cwd=ROOT)
    print(f"{UP}tape 已在后台启动{RESET} pid={proc.pid} · 每 {interval_min} 分钟 · 输出 {OUT_PATH}")
    print("查看：python3 scripts/tape.py --follow    停止：python3 scripts/tape.py --stop")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true", help="只采集并输出一条")
    ap.add_argument("--watch", action="store_true", help="常驻前台，每 N 分钟一条")
    ap.add_argument("--start", action="store_true", help="后台常驻")
    ap.add_argument("--interval", type=int, default=15, help="分钟，默认 15")
    ap.add_argument("--raw", action="store_true", help="单行 key=value 输出")
    ap.add_argument("--no-align", action="store_true", help="不等待整刻钟")
    ap.add_argument("--no-crosscheck", action="store_true")
    ap.add_argument("--keep-snapshot", action="store_true", help="同时保存完整快照 JSON")
    ap.add_argument("--tail", type=int, default=0, metavar="N")
    ap.add_argument("--follow", action="store_true", help="跟随查看实时追加")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--stop", action="store_true")
    ap.add_argument("--24h", dest="all_day", action="store_true", help="休市也连续采集")
    ap.add_argument("--quiet", action="store_true", help="只落盘不打印")
    args = ap.parse_args()

    if args.stop:
        return stop_daemon()
    if args.status:
        return status()
    if args.follow:
        return follow(args.tail or 10)
    if args.tail:
        return tail(args.tail)
    if args.start:
        return start_daemon(args.interval, args.raw, not args.no_align,
                            not args.no_crosscheck, not args.all_day)

    if args.watch:
        return watch(args.interval, args.raw, not args.no_align,
                     not args.no_crosscheck, args.keep_snapshot, not args.all_day)

    history = load_recent(48)
    prev = history[-1] if history else None
    try:
        tick = build_tick(do_crosscheck=not args.no_crosscheck, keep_snapshot=args.keep_snapshot)
    except TickIncomplete as exc:
        print(f"数据不足，未写入 {exc}", file=sys.stderr)
        return 2
    emit(tick, prev, history, raw=args.raw, quiet=args.quiet)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
