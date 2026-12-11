#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美股盘面分析引擎
输入: data/YYYY-MM-DD_HHMM.json
输出: 结构化判断 + Markdown 摘要

规则全部显式，便于回测和审计：
- 宽度：用 RSP（等权）对 SPY（市值加权）的日差 = 宽度溢价
- 风险偏好：用板块排序 + 防御/进攻相对强弱
- 情景：用指数位置（MA/前低/前高）+ VIX 分档
- 触发器：预先写死的阈值，收盘后复核
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
REPORT_DIR = os.path.join(ROOT, "reports")
ET = ZoneInfo("America/New_York")
CN = ZoneInfo("Asia/Shanghai")


def load_latest() -> tuple[str, dict]:
    """取最新快照，排除 analysis_/crosscheck_ 等衍生文件"""
    files = [
        f for f in glob.glob(os.path.join(DATA_DIR, "*.json"))
        if os.path.basename(f)[:1].isdigit()  # 快照文件以日期开头
    ]
    if not files:
        raise SystemExit("没有采集快照，先运行 collect.py")
    path = max(files, key=os.path.getmtime)
    with open(path, encoding="utf-8") as fh:
        return path, json.load(fh)


def by_symbol(items: list[dict]) -> dict[str, dict]:
    return {x["symbol"]: x for x in items if x.get("symbol")}


def pct(v) -> str:
    return f"{v:+.2f}%" if isinstance(v, (int, float)) else "n/a"


def analyze(snap: dict) -> dict:
    idx = by_symbol(snap["indices"])
    sec = by_symbol(snap["sectors"])
    stocks = by_symbol(snap["stocks"])
    macro = by_symbol(snap["macro_etfs"])
    yc = snap.get("yield_curve") or {}
    vix_payload = snap.get("vix") or {}
    vix = vix_payload.get("term") or {}
    vix_hist = vix_payload.get("history") or {}
    tech = snap.get("technicals") or {}

    # 原生指数（腾讯）与代理
    spx = idx.get("INX", {})
    ixic = idx.get("IXIC", {})
    ndx = idx.get("NDX", {})
    dji = idx.get("DJI", {})
    sox = idx.get("SOX", {})
    rut = idx.get("RUT", {})
    spy = idx.get("SPY", {})
    qqq = idx.get("QQQ", {})
    rsp = stocks.get("RSP", {}) or macro.get("RSP", {})

    spy_chg = spx.get("change_pct") if spx.get("change_pct") is not None else spy.get("change_pct")
    qqq_chg = ndx.get("change_pct") if ndx.get("change_pct") is not None else qqq.get("change_pct")
    smh_chg = sox.get("change_pct") if sox.get("change_pct") is not None else None
    iwm_chg = rut.get("change_pct")
    rsp_chg = rsp.get("change_pct")

    # ---------- 1. 宽度溢价 ----------
    breadth_premium = None
    if isinstance(rsp_chg, (int, float)) and isinstance(spy_chg, (int, float)):
        breadth_premium = rsp_chg - spy_chg

    breadth_state = "unknown"
    if breadth_premium is not None:
        if breadth_premium > 1.0:
            breadth_state = "narrow_decline"   # 指数跌但个股抗跌：AI/权重拖累
        elif breadth_premium > 0.2:
            breadth_state = "mild_narrow"
        elif breadth_premium > -0.2:
            breadth_state = "broad_based"
        elif breadth_premium > -1.0:
            breadth_state = "mild_broad"
        else:
            breadth_state = "broad_selloff"    # 普跌

    # ---------- 2. 风险偏好 ----------
    defensive = [sec.get(s, {}).get("change_pct") for s in ("XLP", "XLV", "XLU")]
    offensive = [sec.get(s, {}).get("change_pct") for s in ("XLK", "XLY", "XLI")]
    def_avg = _avg([x for x in defensive if isinstance(x, (int, float))])
    off_avg = _avg([x for x in offensive if isinstance(x, (int, float))])
    risk_appetite = "unknown"
    rotation = None
    if def_avg is not None and off_avg is not None:
        rotation = def_avg - off_avg
        if rotation > 3:
            risk_appetite = "risk_off_strong"
        elif rotation > 1:
            risk_appetite = "risk_off"
        elif rotation > -1:
            risk_appetite = "neutral"
        elif rotation > -3:
            risk_appetite = "risk_on"
        else:
            risk_appetite = "risk_on_strong"

    # ---------- 3. 利率与信用 ----------
    y10 = yc.get("y10")
    y2 = yc.get("y2")
    spread = yc.get("spread_2s10s")
    tlt = macro.get("TLT", {}).get("change_pct")
    hyg = macro.get("HYG", {}).get("change_pct")
    credit_state = "unknown"
    if isinstance(tlt, (int, float)) and isinstance(hyg, (int, float)):
        if tlt > 0.5 and hyg >= -0.2:
            credit_state = "flight_to_quality_orderly"   # 买国债但信用不慌
        elif tlt > 0.5 and hyg < -0.5:
            credit_state = "credit_stress"
        elif tlt < -0.5 and hyg < -0.5:
            credit_state = "rates_shock"
        else:
            credit_state = "stable"

    # ---------- 4. 波动率 ----------
    # VIX 口径：CBOE 日线 T-1 收盘（腾讯 usVIX 为僵尸报价，不可用）
    vix_hist_latest = vix_hist.get("latest") or {}
    vix_spot = vix_hist_latest.get("close")
    vix_date = vix_hist_latest.get("date")
    vix_shape = vix.get("shape")
    vol_regime = "unknown"
    if isinstance(vix_spot, (int, float)):
        if vix_spot < 15:
            vol_regime = "calm"
        elif vix_spot < 20:
            vol_regime = "normal"
        elif vix_spot < 25:
            vol_regime = "elevated"
        elif vix_spot < 30:
            vol_regime = "stressed"
        else:
            vol_regime = "panic"

    # ---------- 5. 技术位 ----------
    spy_tech = tech.get("SPY", {})
    spy_ma20 = spy_tech.get("ma20")
    spy_ma60 = spy_tech.get("ma60")
    # SOX 均线直接用原生指数日线计算（yahoo_index 已回填缺失交易日）
    sox_ma20 = sox.get("ma20")
    sox_ma50 = sox.get("ma50")
    sox_ma200 = sox.get("ma200")
    tech_position = "unknown"
    spy_px = spy.get("price")
    if all(isinstance(x, (int, float)) for x in (spy_px, spy_ma20, spy_ma60)):
        px = spy_px
        if px > spy_ma20 and px > spy_ma60:
            tech_position = "above_both"
        elif px > spy_ma60:
            tech_position = "between_ma20_ma60"
        elif px > spy_ma20:
            tech_position = "below_ma60_above_ma20"
        else:
            tech_position = "below_both"

    # ---------- 6. 一句话定性 ----------
    regime, headline = classify(spy_chg, qqq_chg, smh_chg, breadth_state, risk_appetite, credit_state, vol_regime)

    # ---------- 7. 情景概率 ----------
    scenarios = build_scenarios(spy, sox, vix_spot, credit_state, breadth_state, spy_ma20, spy_ma60, dt.date.today().weekday() >= 5)

    # ---------- 8. 触发器 ----------
    triggers = build_triggers(spy, sox, rut, y10, hyg, vix_spot, spy_ma20, spy_ma60, sox_ma20)

    # ---------- 9. 关注清单（有色/锂）----------
    metals = []
    for sym in ("FCX", "SCCO", "AA", "CENX", "ALB", "SQM", "MP", "LIT", "COPX", "XME"):
        s = stocks.get(sym)
        if s and isinstance(s.get("change_pct"), (int, float)):
            metals.append({"symbol": sym, "name": s.get("name"), "change_pct": s["change_pct"], "price": s.get("price")})
    metals.sort(key=lambda x: x["change_pct"])

    # ---------- 10. 异动 ----------
    movers = [s for s in snap["stocks"] if isinstance(s.get("change_pct"), (int, float))]
    movers.sort(key=lambda x: x["change_pct"], reverse=True)
    gainers = movers[:5]
    losers = movers[-5:][::-1]

    # ---------- 11. 防御检查 ----------
    data_quality = quality_check(snap)

    return {
        "as_of": snap["meta"]["collected_at_et"],
        "as_of_cn": snap["meta"]["collected_at_cn"],
        "session": snap["meta"]["market_session"],
        "index_note": snap["meta"].get("index_note"),
        "regime": regime,
        "headline": headline,
        "breadth": {"premium": breadth_premium, "state": breadth_state, "spy": spy_chg, "rsp": rsp_chg},
        "risk": {"rotation": rotation, "state": risk_appetite, "defensive_avg": def_avg, "offensive_avg": off_avg},
        "credit": {"state": credit_state, "tlt": tlt, "hyg": hyg, "y10": y10, "y2": y2, "spread_2s10s": spread, "curve_date": yc.get("date")},
        "vol": {"vix": vix_spot, "vix_date": vix_date, "shape": vix_shape, "regime": vol_regime,
                "realtime_available": bool(vix_payload.get("realtime_available")),
                "note": vix_payload.get("note")},
        "technical": {
            "state": tech_position,
            "spy_ma20": spy_ma20, "spy_ma60": spy_ma60, "spy_price": spy.get("price"),
            "sox": {"price": sox.get("price"), "ma20": sox_ma20, "ma50": sox_ma50, "ma200": sox_ma200,
                     "week52_high": sox.get("week52_high"), "week52_low": sox.get("week52_low")},
            "rut": {"price": rut.get("price"), "ma20": rut.get("ma20"), "ma50": rut.get("ma50"), "ma200": rut.get("ma200"),
                     "week52_high": rut.get("week52_high"), "week52_low": rut.get("week52_low")},
        },
        "indices": snap["indices"],
        "sectors": snap["sectors"],
        "metals": metals,
        "gainers": gainers,
        "losers": losers,
        "scenarios": scenarios,
        "triggers": triggers,
        "data_quality": data_quality,
    }


def _avg(vals: list[float]) -> float | None:
    return sum(vals) / len(vals) if vals else None


def classify(spy_chg, qqq_chg, smh_chg, breadth, risk, credit, vol) -> tuple[str, str]:
    """用固定优先级判定盘面性质"""
    spy = spy_chg if isinstance(spy_chg, (int, float)) else 0.0
    qqq = qqq_chg if isinstance(qqq_chg, (int, float)) else 0.0
    smh = smh_chg if isinstance(smh_chg, (int, float)) else 0.0

    # 1) 系统性风险撤离
    if credit == "credit_stress" or vol in ("stressed", "panic"):
        return "systemic_risk_off", "系统性问题：信用与波动率同步恶化，先降风险再看结构"

    # 2) 普跌
    if breadth == "broad_selloff" and spy < -1:
        return "broad_selloff", "全面下跌：宽度负溢价，属于撤退而非轮动"

    # 3) 利率冲击
    if credit == "rates_shock":
        return "rates_shock", "利率冲击：股债同跌，贴现率主导"

    # 4) 狭窄 AI 出清
    if breadth_ok(breadth) and smh < spy - 2 and qqq < spy:
        return "narrow_ai_deleveraging", "AI/半导体单点出清，宽度为正，属于持仓再平衡而非系统性抛售"

    # 5) 防御轮动
    if risk in ("risk_off", "risk_off_strong") and spy < 0 and breadth_ok(breadth):
        return "defensive_rotation", "防御轮动：资金从成长切向必需消费/医疗/公用，指数跌但结构未坏"

    # 6) 风险偏好回升
    if risk in ("risk_on", "risk_on_strong") and spy > 0:
        return "risk_on", "风险偏好回升：进攻板块领涨"

    # 7) 震荡
    if abs(spy) < 0.5:
        return "range", "窄幅震荡，方向未定"
    return "mixed", "涨跌互现，缺少统一驱动"


def breadth_ok(state: str) -> bool:
    return state in ("narrow_decline", "mild_narrow", "broad_based", "mild_broad")


def build_scenarios(spy: dict, sox: dict, vix_spot, credit: str, breadth: str, ma20, ma60, off_hours: bool = False) -> list[dict]:
    base_prob, bear_prob, bull_prob = 55, 30, 15
    if credit == "credit_stress":
        bear_prob += 20; base_prob -= 15; bull_prob -= 5
    if breadth == "broad_selloff":
        bear_prob += 10; base_prob -= 10
    if breadth == "narrow_decline":
        base_prob += 5; bear_prob -= 5
    if isinstance(vix_spot, (int, float)):
        if vix_spot < 15:
            bull_prob += 5; base_prob -= 5
        elif vix_spot > 25:
            bear_prob += 10; base_prob -= 10

    total = base_prob + bear_prob + bull_prob
    base_prob = round(base_prob / total * 100)
    bear_prob = round(bear_prob / total * 100)
    bull_prob = 100 - base_prob - bear_prob

    ma20_txt = f"{ma20:.2f}" if isinstance(ma20, (int, float)) else "20 日线"
    ma60_txt = f"{ma60:.2f}" if isinstance(ma60, (int, float)) else "60 日线"
    return [
        {
            "name": "基准",
            "prob": base_prob,
            "path": f"指数在 {ma20_txt} 附近反复，半导体止跌后轮动承接，宽度维持正值",
            "invalid": "宽度转负 + 信用利差走阔",
        },
        {
            "name": "悲观",
            "prob": bear_prob,
            "path": f"油价与利率双压，指数失守 {ma60_txt}，半导体跌破前低",
            "invalid": "油价回落至近期区间下沿，VIX 回落至 17 下方",
        },
        {
            "name": "乐观",
            "prob": bull_prob,
            "path": f"油价回落 + 收益率续降，成长股修复，指数收复 {ma20_txt}",
            "invalid": "收益率重回近期高点，且宽度不跟随",
        },
    ]


def build_triggers(spy: dict, sox: dict, rut: dict, y10, hyg, vix_spot, spy_ma20, spy_ma60, sox_ma20) -> list[dict]:
    """触发器全部锚定可计算的真实价位，不使用价格乘以系数的伪精度"""
    out = []
    px = spy.get("price")

    def add(item: str, level, meaning: str, hit: bool | None):
        out.append({"item": item, "level": level, "meaning": meaning, "hit": hit})

    if isinstance(px, (int, float)) and isinstance(spy_ma20, (int, float)):
        add("标普(SPY)失守 20 日线", f"{spy_ma20:.2f}", "短期趋势转弱，调整级别扩大", px < spy_ma20)
    if isinstance(px, (int, float)) and isinstance(spy_ma60, (int, float)):
        add("标普(SPY)失守 60 日线", f"{spy_ma60:.2f}", "中期趋势破坏，需降低风险敞口", px < spy_ma60)
    sox_px = sox.get("price")
    sox_ma200 = sox.get("ma200")
    if isinstance(sox_px, (int, float)) and isinstance(sox_ma20, (int, float)):
        add("费城半导体(SOX)失守 20 日线", f"{sox_ma20:,.0f}", "AI 交易进入趋势性下跌", sox_px < sox_ma20)
    if isinstance(sox_px, (int, float)) and isinstance(sox_ma200, (int, float)):
        add("费城半导体(SOX)失守 200 日线", f"{sox_ma200:,.0f}", "半导体中期趋势破坏", sox_px < sox_ma200)
    rut_px = rut.get("price")
    rut_ma200 = rut.get("ma200")
    if isinstance(rut_px, (int, float)) and isinstance(rut_ma200, (int, float)):
        add("罗素2000(RUT)失守 200 日线", f"{rut_ma200:,.0f}", "小盘股走弱，风险偏好收缩", rut_px < rut_ma200)
    if isinstance(y10, (int, float)):
        add("10 年期收益率升破 5.15%", "5.15%", "估值压力二次来袭", y10 >= 5.15)
    if isinstance(hyg, (int, float)):
        add("高收益债(HYG)单日跌超 0.5%", "-0.5%", "信用开始定价，性质由轮动转撤退", hyg <= -0.5)
    if isinstance(vix_spot, (int, float)):
        add("VIX 升破 25", "25", "波动率进入压力区间", vix_spot >= 25)
    return out


def quality_check(snap: dict) -> dict:
    checks = {}

    idx_ok = sum(1 for i in snap["indices"] if isinstance(i.get("price"), (int, float)))
    checks["indices_ok"] = f"{idx_ok}/{len(snap['indices'])}"

    sec_ok = sum(1 for s in snap["sectors"] if isinstance(s.get("change_pct"), (int, float)))
    checks["sectors_ok"] = f"{sec_ok}/{len(snap['sectors'])}"

    st_ok = sum(1 for s in snap["stocks"] if isinstance(s.get("change_pct"), (int, float)))
    checks["stocks_ok"] = f"{st_ok}/{len(snap['stocks'])}"

    yc = snap.get("yield_curve") or {}
    checks["yield_curve"] = "ok" if yc.get("y10") else "missing"

    vix = snap.get("vix") or {}
    latest = (vix.get("history") or {}).get("latest") or {}
    checks["vix_close"] = f"{latest.get('close')} @ {latest.get('date')}" if latest.get("close") else "missing"
    checks["vix_realtime"] = "不可用（腾讯僵尸报价 / CBOE 仅日线）"

    ec = snap.get("earnings_today") or {}
    checks["earnings_rows"] = len(ec.get("rows") or [])

    news_counts = {k: len(v or []) for k, v in (snap.get("news") or {}).items()}
    checks["news_counts"] = news_counts

    tech_ok = sum(1 for k, v in (snap.get("technicals") or {}).items() if isinstance(v.get("close"), (int, float)))
    checks["technicals_ok"] = f"{tech_ok}/{len(snap.get('technicals') or {})}"

    return checks


def render_markdown(a: dict) -> str:
    lines = []
    cn_time = dt.datetime.fromisoformat(a["as_of"]).astimezone(CN).strftime("%Y-%m-%d %H:%M")
    lines.append(f"# 美股盘面雷达 {cn_time}（北京）")
    lines.append("")
    lines.append(f"**盘面性质**：{a['headline']}")
    lines.append("")
    lines.append("## 核心读数")
    b = a["breadth"]
    lines.append(f"- 宽度溢价（等权减市值加权）：{pct(b['premium'])} → {b['state']}")
    r = a["risk"]
    lines.append(f"- 防御/进攻差：{r['rotation']:+.2f}pp → {r['state']}" if r["rotation"] is not None else "- 防御/进攻差：n/a")
    c = a["credit"]
    lines.append(f"- 10Y {c['y10']}% / 2Y {c['y2']}% / 2s10s {c['spread_2s10s']:+.0f}bp" if c["spread_2s10s"] is not None else f"- 10Y {c['y10']}%")
    lines.append(f"- TLT {pct(c['tlt'])} / HYG {pct(c['hyg'])} → {c['state']}")
    v = a["vol"]
    lines.append(f"- VIX {v['vix']}（{v['vix_date']} 收盘，{v['regime']}），期限结构 {v['shape']}")
    lines.append("")
    lines.append("## 指数")
    lines.append("| 标的 | 价格 | 涨跌 | 距200日线 |")
    lines.append("|---|---:|---:|---:|")
    ma200_map = {i.get("symbol"): i.get("ma200") for i in a.get("indices") or []}
    for i in a["indices"]:
        if not isinstance(i.get("price"), (int, float)):
            continue
        ma200 = ma200_map.get(i["symbol"])
        gap = f"{(i['price'] / ma200 - 1) * 100:+.2f}%" if isinstance(ma200, (int, float)) and ma200 else "n/a"
        suffix = "（代理）" if i.get("kind") == "proxy" else ""
        lines.append(f"| {i['label']}{suffix} | {i['price']:,.2f} | {i['change_pct']:+.2f}% | {gap} |")
    lines.append("")
    lines.append("## 板块（强→弱）")
    for s in a["sectors"]:
        if isinstance(s.get("change_pct"), (int, float)):
            lines.append(f"- {s['label']}（{s['symbol']}）：{s['change_pct']:+.2f}%")
    lines.append("")
    if a["metals"]:
        lines.append("## 有色/锂")
        for m in a["metals"]:
            lines.append(f"- {m['symbol']} {m['name']}：{m['change_pct']:+.2f}%")
    lines.append("")
    lines.append("## 情景")
    for s in a["scenarios"]:
        lines.append(f"- **{s['name']} {s['prob']}%**：{s['path']}（失效：{s['invalid']}）")
    lines.append("")
    lines.append("## 触发器")
    for t in a["triggers"]:
        mark = "已触发" if t["hit"] else "未触发"
        lines.append(f"- [{mark}] {t['item']} @ {t['level']} → {t['meaning']}")
    lines.append("")
    lines.append("## 数据质量")
    for k, val in a["data_quality"].items():
        lines.append(f"- {k}: {val}")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--snapshot", default=None)
    ap.add_argument("--json-out", default=None)
    args = ap.parse_args()

    if args.snapshot:
        path = args.snapshot
        with open(path, encoding="utf-8") as fh:
            snap = json.load(fh)
    else:
        path, snap = load_latest()

    result = analyze(snap)
    md = render_markdown(result)

    os.makedirs(REPORT_DIR, exist_ok=True)
    stamp = dt.datetime.now(CN).strftime("%Y-%m-%d_%H%M")
    md_path = os.path.join(REPORT_DIR, f"{stamp}.md")
    with open(md_path, "w", encoding="utf-8") as fh:
        fh.write(md)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=1)

    print(md)
    print(f"\n[报告] {md_path}")
    print(f"[源快照] {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
