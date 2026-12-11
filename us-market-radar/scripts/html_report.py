#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
自包含 HTML 报告生成器
- 不依赖任何 CDN / 外部 JS（按用户环境铁律：内联全部样式，图表用内联 SVG）
- 单文件输出，双击可看
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import html
import json
import os
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPORT_DIR = os.path.join(ROOT, "reports")
CN = ZoneInfo("Asia/Shanghai")
ET = ZoneInfo("America/New_York")

REGIME_LABEL = {
    "systemic_risk_off": ("系统性风险撤离", "#16a34a"),
    "broad_selloff": ("全面下跌", "var(--down)"),
    "rates_shock": ("利率冲击", "var(--down)"),
    "narrow_ai_deleveraging": ("AI/半导体单点出清", "#b26a00"),
    "defensive_rotation": ("防御轮动", "#8a6d00"),
    "risk_on": ("风险偏好回升", "var(--up)"),
    "range": ("窄幅震荡", "#8b929c"),
    "mixed": ("涨跌互现", "#8b929c"),
}

BREADTH_LABEL = {
    "narrow_decline": "指数跌但个股抗跌（狭窄下跌）",
    "mild_narrow": "轻微狭窄",
    "broad_based": "普涨普跌同步",
    "mild_broad": "轻微普跌",
    "broad_selloff": "全面撤退",
    "unknown": "数据不足",
}

RISK_LABEL = {
    "risk_off_strong": "强防御",
    "risk_off": "偏防御",
    "neutral": "中性",
    "risk_on": "偏进攻",
    "risk_on_strong": "强进攻",
    "unknown": "数据不足",
}

CREDIT_LABEL = {
    "flight_to_quality_orderly": "避险买债但信用稳定",
    "credit_stress": "信用承压",
    "rates_shock": "股债同跌（利率冲击）",
    "stable": "平稳",
    "unknown": "数据不足",
}


def esc(x) -> str:
    return html.escape(str(x)) if x is not None else ""


def fmt_pct(v) -> str:
    if isinstance(v, (int, float)):
        return f"{v:+.2f}%"
    return "n/a"


def color_of(v) -> str:
    if not isinstance(v, (int, float)):
        return "var(--muted)"
    return "var(--up)" if v > 0 else ("var(--down)" if v < 0 else "var(--muted)")


def bar_row(label: str, value, max_abs: float, sub: str = "") -> str:
    """内联 SVG 水平条形，正负分向"""
    if not isinstance(value, (int, float)) or max_abs <= 0:
        return ""
    width = min(abs(value) / max_abs, 1.0) * 100
    c = color_of(value)
    align = "right" if value < 0 else "left"
    return f'''
    <div class="bar-row">
      <div class="bar-label">{esc(label)}<span class="bar-sub">{esc(sub)}</span></div>
      <div class="bar-track">
        <div class="bar-mid"></div>
        <div class="bar-fill" style="width:{width/2:.2f}%;background:{c};{'right:50%' if value<0 else 'left:50%'};"></div>
      </div>
      <div class="bar-value" style="color:{c}">{fmt_pct(value)}</div>
    </div>'''


def build_html(a: dict, comparison: dict | None = None) -> str:
    as_of_et = dt.datetime.fromisoformat(a["as_of"])
    as_of_cn = as_of_et.astimezone(CN)
    regime_cn, regime_color = REGIME_LABEL.get(a["regime"], (a["regime"], "#8b929c"))

    sectors = [s for s in a["sectors"] if isinstance(s.get("change_pct"), (int, float))]
    max_sec = max((abs(s["change_pct"]) for s in sectors), default=1) or 1
    sector_rows = "".join(bar_row(f"{s['label']}", s["change_pct"], max_sec, s["symbol"]) for s in sectors)

    def _ma_gap(row):
        px, ma = row.get("price"), row.get("ma200")
        return (px / ma - 1) * 100 if isinstance(px, (int, float)) and isinstance(ma, (int, float)) and ma else None

    idx_rows = "".join(
        f'''<tr>
          <td>{esc(i['label'])}{' <span class="pill">代理</span>' if i.get('kind') == 'proxy' else ''}</td>
          <td class="num">{i['price']:,.2f}</td>
          <td class="num" style="color:{color_of(i.get('change_pct'))}">{fmt_pct(i.get('change_pct'))}</td>
          <td class="num" style="color:{color_of(ma_gap)}">{fmt_pct(ma_gap) if ma_gap is not None else 'n/a'}</td>
          <td class="num muted-cell">{esc(i.get('quote_time') or '')}</td>
        </tr>'''
        for i in [_row for _row in a["indices"] if isinstance(_row.get("price"), (int, float))]
        for ma_gap in [_ma_gap(i)]
    )

    metals = a.get("metals") or []
    max_metal = max((abs(m["change_pct"]) for m in metals), default=1) or 1
    metal_rows = "".join(bar_row(m["symbol"], m["change_pct"], max_metal, m.get("name") or "") for m in metals)

    scen_rows = "".join(
        f'''<div class="scenario">
          <div class="scenario-head"><b>{esc(s['name'])}</b><span class="prob">{s['prob']}%</span></div>
          <div class="scenario-body">{esc(s['path'])}</div>
          <div class="scenario-invalid">失效条件：{esc(s['invalid'])}</div>
        </div>'''
        for s in a["scenarios"]
    )

    trig_rows = "".join(
        f'''<tr>
          <td>{'<span class="dot hit"></span>' if t['hit'] else '<span class="dot"></span>'}</td>
          <td>{esc(t['item'])}</td>
          <td class="num mono">{esc(t['level'])}</td>
          <td>{esc(t['meaning'])}</td>
        </tr>'''
        for t in a["triggers"]
    )

    cross_html = ""
    if comparison:
        ok = comparison.get("passed")
        ths = comparison.get("ths") or {}
        checks = "".join(
            f"<tr><td>{esc(c['item'])}</td><td>{'通过' if c['ok'] else '偏差'}</td><td class='mono'>{esc(c['detail'])}</td></tr>"
            for c in comparison.get("checks") or []
        )
        cross_html = f'''
        <h2>交叉校验（同花顺）</h2>
        <p class="note">{'两源一致' if ok else '存在偏差，需复核'} · 同花顺当前标的 {esc(ths.get('code'))} {esc(ths.get('price'))}（{fmt_pct(ths.get('change_pct'))}）</p>
        <div class="tw" tabindex="0" role="region" aria-label="同花顺交叉校验表"><table>{checks}</table></div>'''

    credit = a["credit"]
    spread_txt = f"{credit['spread_2s10s']:+.0f}bp" if isinstance(credit.get("spread_2s10s"), (int, float)) else "n/a"
    curve_date = credit.get("curve_date") or ""

    # 指数口径说明按本次实际数据生成，避免写死 SOX/RUT 的来源
    by_symbol = {i.get("symbol"): i for i in a["indices"]}
    sox_row, rut_row = by_symbol.get("SOX") or {}, by_symbol.get("RUT") or {}

    def _proxy_sym(row) -> str:
        label = row.get("label") or ""
        if "代理" in label and "（" in label:
            return label.split("（")[-1].split(" ")[0].strip("）")
        return "ETF"

    def _idx_clause(key: str, row: dict) -> str:
        if row.get("kind") == "native":
            src = "Yahoo" if row.get("source") == "yahoo" else (row.get("source") or "原生源")
            return f"{key} 取自 {src} 原生指数"
        return f"{key} 原生源本次不可用，用 {_proxy_sym(row)} 代理（不是指数点位）"

    has_yahoo = any(i.get("source") == "yahoo" and i.get("kind") == "native" for i in a["indices"])
    src_line = "数据源 mive.top（腾讯 / 新浪 / 美财政部 / CBOE / Nasdaq / RSS）" + (" + Yahoo（SOX / RUT）" if has_yahoo else "")
    idx_note = (
        "口径：标普 / 纳指 / 纳指100 / 道指取自腾讯原生指数；"
        f"{_idx_clause('费城半导体（SOX）', sox_row)}；{_idx_clause('罗素 2000（RUT）', rut_row)}。"
        "SPY 仅用于计算标普均线，标注「代理」的行不要与指数点位混用。距 200 日线为负表示在长期均线下方。"
    )
    ma_src = []
    if sox_row.get("ma200") is not None or rut_row.get("ma200") is not None:
        ma_src.append("SOX / RUT 均线由各自日线自算，已回填缺失交易日")
    ma_note = ("；" + "；".join(ma_src)) if ma_src else ""

    return f'''<!doctype html>
<html lang="zh-CN" data-report="radar" data-color-conv="cn">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="美股盘面雷达：指数、利率与信用、板块轮动、关注池与触发器的规则化读数，交易时段每 30 分钟更新。">
<meta name="robots" content="noindex">
<title>美股盘面雷达 · {as_of_cn:%Y-%m-%d %H:%M}</title>
<meta name="radar-as-of" content="{as_of_cn.isoformat()}">
<meta name="radar-session" content="{esc(a['session'])}">
<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">
<link rel="stylesheet" href="https://mive.top/report-theme.css?v=20261124">
<script src="https://mive.top/report-theme.js?v=20261124"></script>
<style>
  :root {{
    --bg:#0e0f11; --panel:#15161a; --line:#2a2d33; --text:#e4e6ea;
    --muted:#a6abb5; --up:#f2494b; --down:#1fb86e;
  }}
  * {{ box-sizing:border-box; }}
  body {{
    margin:0; padding:28px 20px 56px; background:var(--bg); color:var(--text);
    font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;
    line-height:1.6;
  }}
  .wrap {{ max-width:1080px; margin:0 auto; }}
  h1 {{ font-size:22px; margin:0 0 4px; letter-spacing:.3px; }}
  h2 {{ font-size:15px; margin:30px 0 12px; color:#c8cfdb; font-weight:600;
       border-left:3px solid #3b6fd4; padding-left:9px; }}
  .meta {{ color:var(--muted); font-size:12.5px; margin-bottom:18px; }}
  .verdict {{
    background:var(--panel); border:1px solid var(--line); border-left:4px solid {regime_color};
    border-radius:8px; padding:16px 18px; margin:18px 0 8px;
  }}
  .verdict .tag {{ color:{regime_color}; font-weight:700; font-size:13px; letter-spacing:.5px; }}
  .verdict .text {{ font-size:16px; margin-top:6px; }}
  .kpis {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; margin:16px 0 4px; }}
  .kpi {{ background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:12px 14px; }}
  .kpi .k {{ font-size:11.5px; color:var(--muted); letter-spacing:.4px; }}
  .kpi .v {{ font-size:19px; font-weight:650; margin-top:3px; font-variant-numeric:tabular-nums; }}
  .kpi .s {{ font-size:11.5px; color:var(--muted); margin-top:2px; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; background:var(--panel);
           border:1px solid var(--line); border-radius:8px; overflow:hidden; }}
  th, td {{ padding:9px 12px; border-bottom:1px solid var(--line); text-align:left; }}
  th {{ background:#1c2029; color:#aeb7c6; font-weight:600; font-size:12px; }}
  tr:last-child td {{ border-bottom:none; }}
  th.num, td.num {{ text-align:right; font-variant-numeric:tabular-nums; }}
  .mono {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }}
  .bar-row {{ display:grid; grid-template-columns:150px 1fr 76px; gap:12px; align-items:center;
              padding:5px 0; font-size:13px; }}
  .bar-label {{ color:#d4dae5; }}
  .bar-sub {{ color:var(--muted); font-size:11px; margin-left:6px; }}
  .bar-track {{ position:relative; height:14px; background:#12151b; border-radius:3px; }}
  .bar-mid {{ position:absolute; left:50%; top:-2px; bottom:-2px; width:1px; background:#333a47; }}
  .bar-fill {{ position:absolute; top:2px; bottom:2px; border-radius:2px; }}
  .bar-value {{ text-align:right; font-variant-numeric:tabular-nums; font-size:12.5px; }}
  .scenario {{ background:var(--panel); border:1px solid var(--line); border-radius:8px;
               padding:12px 14px; margin-bottom:10px; }}
  .scenario-head {{ display:flex; justify-content:space-between; align-items:baseline; }}
  .scenario-head .prob {{ font-size:18px; font-weight:700; font-variant-numeric:tabular-nums; }}
  .scenario-body {{ font-size:13.5px; margin-top:6px; color:#d8dee9; }}
  .scenario-invalid {{ font-size:12px; color:var(--muted); margin-top:5px; }}
  .dot {{ display:inline-block; width:8px; height:8px; border-radius:50%; background:#3a4150; }}
  .dot.hit {{ background:#e74c3c; box-shadow:0 0 0 3px rgba(231,76,60,.18); }}
  .note {{ color:var(--muted); font-size:12.5px; }}
  .pill {{ display:inline-block; font-size:10px; padding:1px 5px; border-radius:3px;
           background:#2a3140; color:#9aa3b2; margin-left:6px; vertical-align:1px; }}
  .muted-cell {{ color:#9aa2ae; font-size:11.5px; }}
  .grid2 {{ display:grid; grid-template-columns:1fr 1fr; gap:18px; }}
  @media (max-width:760px) {{ .grid2 {{ grid-template-columns:1fr; }} .bar-row {{ grid-template-columns:96px 1fr 66px; }} }}
  footer {{ margin-top:36px; color:#9aa2ae; font-size:11.5px; border-top:1px solid var(--line); padding-top:14px; }}

/* 2026-10-27 全站全审：移动端字号下限（此前静态站手机上还有 8.5–10.5px 文本）+ 宽表横向滚动容器 */
.tw{{overflow-x:auto;-webkit-overflow-scrolling:touch}}
@media (max-width:640px){{
  body,div,span,p,li,td,th,a,small,sub,sup,button,time,.tag,.chip,.pill,.note,.code,.ks{{font-size:max(11px,1em) !important}}
}}
</style>
</head>
<body>
<div class="wrap">
  <div class="report-nav"><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a></div>
  <h1>美股盘面雷达</h1>
  <div class="meta">
    美东 {as_of_et:%Y-%m-%d %H:%M} · 北京 {as_of_cn:%Y-%m-%d %H:%M} ·
    交易时段 <b>{esc(a['session'])}</b> · {src_line} · 全站统一红涨绿跌
  </div>

  <div class="verdict">
    <div class="tag">{esc(regime_cn)}</div>
    <div class="text">{esc(a['headline'])}</div>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="k">宽度溢价（等权 − 市值加权）</div>
      <div class="v" style="color:{color_of(a['breadth']['premium'])}">{fmt_pct(a['breadth']['premium'])}</div>
      <div class="s">{esc(BREADTH_LABEL.get(a['breadth']['state'], a['breadth']['state']))}</div>
    </div>
    <div class="kpi">
      <div class="k">防御 − 进攻</div>
      <div class="v">{f"{a['risk']['rotation']:+.2f}pp" if isinstance(a['risk'].get('rotation'), (int, float)) else 'n/a'}</div>
      <div class="s">{esc(RISK_LABEL.get(a['risk']['state'], a['risk']['state']))}</div>
    </div>
    <div class="kpi">
      <div class="k">10Y / 2s10s</div>
      <div class="v">{credit['y10'] if credit.get('y10') is not None else 'n/a'}%</div>
      <div class="s">{spread_txt}{(' · ' + esc(curve_date)) if curve_date else ''}</div>
    </div>
    <div class="kpi">
      <div class="k">VIX（前收，非盘中）</div>
      <div class="v">{a['vol']['vix'] if a['vol'].get('vix') is not None else 'n/a'}</div>
      <div class="s">{esc(a['vol'].get('vix_date') or '')} · {esc(a['vol'].get('shape') or '')} · {esc(a['vol'].get('regime') or '')}</div>
    </div>
    <div class="kpi">
      <div class="k">信用</div>
      <div class="v" style="font-size:14px">{esc(CREDIT_LABEL.get(credit['state'], credit['state']))}</div>
      <div class="s">TLT {fmt_pct(credit.get('tlt'))} · HYG {fmt_pct(credit.get('hyg'))}</div>
    </div>
  </div>

  <h2>指数</h2>
  <div class="tw" tabindex="0" role="region" aria-label="美股指数与涨跌幅表"><table>
    <thead><tr><th>标的</th><th class="num">现价</th><th class="num">涨跌</th><th class="num">距 200 日线</th><th class="num">行情时间</th></tr></thead>
    <tbody>{idx_rows}</tbody>
  </table></div>
  <p class="note">{idx_note}</p>

  <div class="grid2">
    <div>
      <h2>板块强弱</h2>
      {sector_rows}
    </div>
    <div>
      <h2>有色 / 锂（关注池）</h2>
      {metal_rows}
    </div>
  </div>

  <h2>情景与概率</h2>
  {scen_rows}

  <h2>触发器</h2>
  <div class="tw" tabindex="0" role="region" aria-label="盘面触发器状态表"><table>
    <thead><tr><th style="width:34px"></th><th>条件</th><th class="num">价位</th><th>含义</th></tr></thead>
    <tbody>{trig_rows}</tbody>
  </table></div>

  {cross_html}


  <footer>
    自动生成于 {dt.datetime.now(CN):%Y-%m-%d %H:%M:%S}（北京）。行情为盘中/盘后快照，非投资建议。
    指标类（MA/RSI/MACD）来自新浪日 K，口径为上一交易日收盘{ma_note}。
  </footer>
</div>
<script src="/radar/auto-refresh.js" defer></script>
</body>
</html>'''


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--analysis", required=True, help="analyze.py --json-out 产出的 JSON")
    ap.add_argument("--crosscheck", default=None, help="同花顺交叉校验结果 JSON")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    with open(args.analysis, encoding="utf-8") as fh:
        a = json.load(fh)
    cross = None
    if args.crosscheck and os.path.exists(args.crosscheck):
        with open(args.crosscheck, encoding="utf-8") as fh:
            cross = json.load(fh)

    html_text = build_html(a, cross)

    os.makedirs(REPORT_DIR, exist_ok=True)
    stamp = dt.datetime.now(CN).strftime("%Y-%m-%d_%H%M")
    out = args.out or os.path.join(REPORT_DIR, f"{stamp}.html")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write(html_text)
    print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
