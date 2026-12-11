#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把最新一期美股盘面雷达发布到 mive.top/radar/。

产物:
  public/index.html    归档首页（最新快照 + 历史列表）
  public/latest.html   最新完整报告
  public/latest.json   最新分析 JSON
  public/latest.md     最新 Markdown
  public/latest.meta.json
  archive/<stem>.html|.json|.md|.meta.json

设计要点:
- 只读取本项目 data/ 与 reports/ 下的产物，不重新采集。
- public/ 与 archive/ 在项目目录之外，前端重新构建不会覆盖。
- 索引使用每期落盘的 meta.json 生成，不依赖解析历史 HTML。
- 写入采用临时文件 + os.replace，避免 nginx 读到半截文件。
"""

from __future__ import annotations

import argparse
import glob
import html
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
REPORT_DIR = ROOT / "reports"

PUBLIC = Path(os.environ.get("RADAR_PUBLIC_DIR", "/opt/vibe-research/radar"))
ARCHIVE = Path(os.environ.get("RADAR_ARCHIVE_DIR", "/opt/vibe-research/radar/archive"))
PUBLIC_URL = os.environ.get("RADAR_PUBLIC_URL", "https://mive.top/radar/").rstrip("/") + "/"
SITE_URL = os.environ.get("RADAR_SITE_URL", "https://mive.top/")
CROSSCHECK_NOTE = os.environ.get("RADAR_CROSSCHECK_NOTE", "未执行（服务器无同花顺）")
TZ = ZoneInfo("Asia/Shanghai")

SESSION_LABEL = {
    "premarket": "盘前",
    "regular": "盘中",
    "afterhours": "盘后",
    "closed": "休市",
    "weekend": "周末",
}
REGIME_LABEL = {
    "mixed": "涨跌互现",
    "range": "窄幅震荡",
    "narrow_ai_deleveraging": "AI/半导体出清",
    "defensive_rotation": "防御轮动",
    "risk_on": "风险偏好回升",
    "broad_selloff": "全面下跌",
    "systemic_risk_off": "系统性避险",
    "rates_shock": "利率冲击",
}

CSS = """
:root{--bg:#0f1115;--panel:#171a21;--panel2:#1c2029;--line:#262b36;--text:#e6e8ee;
--muted:#9aa3b2;--up:#f2494b;--down:#1fb86e;--accent:#3b6fd4}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);line-height:1.6;
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif}
a{color:inherit}
.wrap{max-width:1080px;margin:0 auto;padding:36px 20px 56px}
.eyebrow{font-size:11px;letter-spacing:.18em;color:var(--accent);font-weight:700}
h1{font-size:28px;margin:8px 0 4px;letter-spacing:.02em}
.sub{color:var(--muted);font-size:13px;margin:0}
.status{display:inline-flex;align-items:center;gap:7px;margin-top:16px;font-size:12px;
color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:5px 10px;background:var(--panel)}
.dot{width:6px;height:6px;border-radius:50%;background:#1fb86e;box-shadow:0 0 0 3px rgba(31,184,110,.16)}
.latest{margin-top:28px;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--accent);
border-radius:10px;padding:22px 24px}
.kicker{font-size:11.5px;color:var(--muted);letter-spacing:.04em}
.latest h2{font-size:22px;line-height:1.45;margin:8px 0 18px;font-weight:650}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px}
.kpi{background:#12151b;border:1px solid var(--line);border-radius:8px;padding:10px 12px;min-width:0}
.kpi span{display:block;font-size:10.5px;color:var(--muted);letter-spacing:.04em}
.kpi b{display:inline-block;font-size:18px;margin-top:3px;font-variant-numeric:tabular-nums}
.kpi em{font-style:normal;font-size:11px;margin-left:6px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.up{color:var(--up)}.down{color:var(--down)}.flat{color:var(--muted)}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;align-items:center}
.btn{display:inline-block;padding:9px 14px;border-radius:7px;text-decoration:none;font-size:13px;
border:1px solid var(--line);color:var(--text);background:var(--panel2)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.btn:hover{filter:brightness(1.08)}
.history{margin-top:34px}
.section-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:10px}
.section-head h3{font-size:14px;margin:0;color:#c8cfdb;border-left:3px solid var(--accent);padding-left:9px}
.section-head span{font-size:11.5px;color:var(--muted)}
.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:9px;background:var(--panel)}
table{width:100%;border-collapse:collapse;font-size:12.5px;min-width:700px}
th,td{padding:10px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:var(--panel2);color:#aeb7c6;font-weight:600;font-size:11px;letter-spacing:.03em}
tr:last-child td{border-bottom:none}
td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;white-space:nowrap}
.hl{color:#d8dee9;max-width:440px}
.tag{display:inline-block;font-size:10px;padding:1px 6px;border-radius:4px;background:#2a3140;
color:#aab4c5;margin-left:6px;vertical-align:1px;white-space:nowrap}
.empty{padding:22px;color:var(--muted);font-size:13px}
footer{margin-top:34px;padding-top:16px;border-top:1px solid var(--line);color:#6b7385;font-size:11.5px}
footer p{margin:4px 0}
.dup-group td{padding:6px 12px;background:var(--panel2);font-size:12px;color:var(--muted)}
.dup-details summary{cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;color:var(--muted);padding:2px 0;user-select:none}
.dup-details summary:hover{color:var(--accent)}
.dup-details summary::-webkit-details-marker{display:none}
.dup-details summary::before{content:"▸";display:inline-block;transition:transform .15s}
.dup-details[open] summary::before{transform:rotate(90deg)}
.dup-sub{width:100%;border-collapse:collapse;margin-top:6px;border:1px solid var(--line);border-radius:6px;overflow:hidden}
.dup-sub td{padding:6px 10px;background:var(--panel)}
@media(max-width:640px){
.wrap{padding:24px 14px 40px}h1{font-size:24px}.latest{padding:18px}
.latest h2{font-size:19px}.kpi b{font-size:16px}.actions .btn{flex:1 1 auto;text-align:center}
}
"""


AUTO_REFRESH_JS = '(function () {\n  // 只在 /radar/latest.html 且交易时段生效：每 60 秒问一次 latest.meta.json，\n  // 发现有新一期（as_of_cn 变了）就整页刷新。归档页与收盘后保持静止。\n  // 2026-10-27：从内联改成外链——站点 CSP 是 script-src \'self\'，内联脚本会被直接拦掉。\n  if (location.pathname.slice(-12) !== \'/latest.html\') return;\n  var sm = document.querySelector(\'meta[name="radar-session"]\');\n  var session = sm ? sm.content : \'\';\n  if (session !== \'regular\' && session !== \'premarket\') return;\n  var am = document.querySelector(\'meta[name="radar-as-of"]\');\n  if (!am) return;\n  var mine = am.content.slice(0, 16);\n  setInterval(function () {\n    fetch(\'latest.meta.json?t=\' + Date.now(), { cache: \'no-store\' })\n      .then(function (r) { return r.ok ? r.json() : null; })\n      .then(function (j) { if (j && j.as_of_cn && j.as_of_cn.slice(0, 16) !== mine) location.reload(); })\n      .catch(function () {});\n  }, 60000);\n})();\n'


def esc(value) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def is_num(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def num(value, digits: int = 2) -> str:
    return f"{value:,.{digits}f}" if is_num(value) else "—"


def pct(value, digits: int = 2) -> str:
    return f"{value:+.{digits}f}%" if is_num(value) else "—"


def pp(value, digits: int = 2) -> str:
    return f"{value:+.{digits}f}pp" if is_num(value) else "—"


def bp(value, digits: int = 0) -> str:
    return f"{value:+.{digits}f}bp" if is_num(value) else "—"


def change_cls(value) -> str:
    if not is_num(value) or value == 0:
        return "flat"
    return "up" if value > 0 else "down"


def short_time(meta: dict) -> str:
    raw = meta.get("as_of_cn")
    if raw:
        try:
            return datetime.fromisoformat(str(raw)).astimezone(TZ).strftime("%m-%d %H:%M")
        except Exception:
            pass
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})", str(meta.get("file") or ""))
    if m:
        return f"{m.group(2)}-{m.group(3)} {m.group(4)}:{m.group(5)}"
    return "—"


def full_time(meta: dict) -> str:
    raw = meta.get("as_of_cn")
    if raw:
        try:
            return datetime.fromisoformat(str(raw)).astimezone(TZ).strftime("%Y-%m-%d %H:%M")
        except Exception:
            pass
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})", str(meta.get("file") or ""))
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)} {m.group(4)}:{m.group(5)}"
    return "—"


_TS_NAME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}_\d{4})")


def _sort_key(path: Path) -> tuple[str, float]:
    m = _TS_NAME_RE.search(path.name)
    return (m.group(1) if m else "", path.stat().st_mtime)


def newest(pattern: str) -> Path | None:
    files = [Path(p) for p in glob.glob(pattern) if os.path.isfile(p)]
    return max(files, key=_sort_key) if files else None


def read_json(path: Path | None) -> dict:
    if not path:
        return {}
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        print(f"WARN 读取 {path} 失败: {exc}", file=sys.stderr)
        return {}


def drop_stale_compressed(path: Path) -> None:
    # nginx 的 gzip_static/brotli_static 会优先发 .gz/.br；发布后必须让陈旧
    # 预压缩件失效，否则 HTML 已更新、访客仍拿到旧内容。
    for suffix in (".gz", ".br"):
        stale = Path(str(path) + suffix)
        try:
            if stale.is_file():
                stale.unlink()
        except OSError:
            pass


def copy_atomic(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".tmp")
    shutil.copyfile(src, tmp)
    os.chmod(tmp, 0o644)
    os.replace(tmp, dst)
    drop_stale_compressed(dst)


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    drop_stale_compressed(path)


def build_meta(report: Path, analysis: Path | None) -> dict:
    a = read_json(analysis)
    indices = {
        item.get("symbol"): item
        for item in (a.get("indices") or [])
        if isinstance(item, dict) and item.get("symbol")
    }
    breadth = a.get("breadth") or {}
    risk = a.get("risk") or {}
    credit = a.get("credit") or {}
    vol = a.get("vol") or {}
    triggers = [t for t in (a.get("triggers") or []) if isinstance(t, dict)]
    dq = a.get("data_quality") or {}

    spx = indices.get("INX") or {}
    sox = indices.get("SOX") or {}
    rut = indices.get("RUT") or {}

    return {
        "file": report.name,
        "stem": report.stem,
        "generated_mtime": report.stat().st_mtime,
        "as_of_cn": a.get("as_of_cn"),
        "as_of_et": a.get("as_of"),
        "session": a.get("session"),
        "regime": a.get("regime"),
        "headline": a.get("headline") or "盘面快照",
        "sp500": spx.get("price"),
        "sp500_chg": spx.get("change_pct"),
        "breadth_premium": breadth.get("premium"),
        "rotation": risk.get("rotation"),
        "y10": credit.get("y10"),
        "y2": credit.get("y2"),
        "spread_2s10s": credit.get("spread_2s10s"),
        "vix": vol.get("vix"),
        "vix_date": vol.get("vix_date"),
        "vix_shape": vol.get("shape"),
        "triggers_hit": sum(1 for t in triggers if t.get("hit")),
        "triggers_total": len(triggers),
        "sox_kind": sox.get("kind"),
        "rut_kind": rut.get("kind"),
        "sox_source": sox.get("source"),
        "rut_source": rut.get("source"),
        "coverage": {
            "indices": dq.get("indices_ok"),
            "sectors": dq.get("sectors_ok"),
            "stocks": dq.get("stocks_ok"),
        },
        "crosscheck": CROSSCHECK_NOTE,
        "analysis_file": analysis.name if analysis else None,
    }


def load_metas() -> list[dict]:
    metas: list[dict] = []
    for path in ARCHIVE.glob("*.meta.json"):
        try:
            with open(path, encoding="utf-8") as fh:
                meta = json.load(fh)
            if isinstance(meta, dict) and meta.get("file"):
                metas.append(meta)
        except Exception:
            continue
    metas.sort(key=lambda m: str(m.get("file") or ""), reverse=True)
    return metas


def sox_note(meta: dict) -> str:
    """口径按本期实际数据生成：原生就走原生说明，代理就明确说不是指数点位。"""
    parts = []
    for key, field in (("SOX", "sox"), ("RUT", "rut")):
        kind = meta.get(f"{field}_kind")
        if kind == "native":
            src = meta.get(f"{field}_source") or ""
            label = "Yahoo 原生指数" if src == "yahoo" else f"原生指数（{src or '未知源'}）"
            parts.append(f"{key} 为 {label}")
        elif kind == "proxy":
            proxy = "SMH" if key == "SOX" else "IWM"
            parts.append(f"{key} 本次为 {proxy} 代理，不是指数点位，详见报告")
    return "；".join(parts) if parts else "SOX / RUT 口径见报告"


def source_note(metas: list[dict]) -> str:
    """页脚数据源说明：只有本期真的用了 Yahoo 才写 Yahoo。"""
    used_yahoo = any(
        m.get(k) == "yahoo" and m.get(f"{f}_kind") == "native"
        for m in metas[:1]
        for k, f in (("sox_source", "sox"), ("rut_source", "rut"))
    )
    base = "mive.top（腾讯 / 新浪 / 美财政部 / CBOE / Nasdaq / RSS）"
    return base + "；补充源 Yahoo（SOX / RUT）" if used_yahoo else base


def render_index(metas: list[dict], prune_days: int) -> str:
    latest = metas[0] if metas else None
    if latest:
        st = full_time(latest)
        session = SESSION_LABEL.get(str(latest.get("session")), latest.get("session") or "—")
        regime = REGIME_LABEL.get(str(latest.get("regime")), latest.get("regime") or "—")
        headline = esc(latest.get("headline"))
        sp500 = num(latest.get("sp500"))
        sp500_chg = latest.get("sp500_chg")
        breadth = latest.get("breadth_premium")
        rotation = latest.get("rotation")
        y10 = latest.get("y10")
        spread = latest.get("spread_2s10s")
        vix = latest.get("vix")
        vix_date = esc(latest.get("vix_date") or "—")
        hit = latest.get("triggers_hit")
        total = latest.get("triggers_total")
        trigger_txt = f"{hit}/{total}" if is_num(hit) and is_num(total) and total else "—"
        cov = latest.get("coverage") or {}
        coverage = (
            f"指数 {esc(cov.get('indices') or '—')} · "
            f"板块 {esc(cov.get('sectors') or '—')} · "
            f"个股 {esc(cov.get('stocks') or '—')}"
        )
        crosscheck = esc(latest.get("crosscheck") or "—")
        latest_card = f"""
  <section class="latest">
    <div class="kicker">最新快照 · {esc(st)} 北京 · {esc(session)} · {esc(regime)}</div>
    <h2>{headline}</h2>
    <div class="kpis">
      <div class="kpi"><span>标普500</span><b>{sp500}</b><em class="{change_cls(sp500_chg)}">{pct(sp500_chg)}</em></div>
      <div class="kpi"><span>宽度溢价</span><b class="{change_cls(breadth)}">{pp(breadth)}</b><em>等权−加权</em></div>
      <div class="kpi"><span>防御 − 进攻</span><b class="{change_cls(rotation)}">{pp(rotation)}</b><em>负值=防御弱</em></div>
      <div class="kpi"><span>10Y / 2s10s</span><b>{num(y10)}%</b><em>{bp(spread)}</em></div>
      <div class="kpi"><span>VIX（前收）</span><b>{num(vix)}</b><em>{vix_date}</em></div>
      <div class="kpi"><span>触发器</span><b>{trigger_txt}</b><em>已触发 / 全部</em></div>
    </div>
    <div class="actions">
      <a class="btn primary" href="latest.html">阅读完整报告 →</a>
      <a class="btn" href="latest.json">分析 JSON</a>
      <a class="btn" href="latest.md">Markdown</a>
      <a class="btn" href="{esc(SITE_URL)}">返回投研工作台</a>
    </div>
  </section>"""
    else:
        latest_card = '<section class="latest"><div class="empty">暂无报告，等待首次自动任务。</div></section>'
        coverage = "—"
        crosscheck = esc(CROSSCHECK_NOTE)

    def _row_html(meta: dict) -> str:
        st = short_time(meta)
        headline = esc(meta.get("headline"))
        session = SESSION_LABEL.get(str(meta.get("session")), "")
        tag = f'<span class="tag">{esc(session)}</span>' if session else ""
        sp500 = num(meta.get("sp500"))
        chg = meta.get("sp500_chg")
        hit = meta.get("triggers_hit")
        total = meta.get("triggers_total")
        trigger_txt = f"{hit}/{total}" if is_num(hit) and is_num(total) and total else "—"
        fname = esc(Path(str(meta.get("file"))).name)
        return (
            "<tr>"
            f'<td class="mono">{esc(st)}</td>'
            f'<td class="hl">{headline}{tag}</td>'
            f'<td class="num">{sp500}</td>'
            f'<td class="num {change_cls(chg)}">{pct(chg)}</td>'
            f'<td class="num">{trigger_txt}</td>'
            f'<td class="num"><a href="archive/{fname}">查看 →</a></td>'
            "</tr>"
        )

    def _collapse_key(meta: dict):
        sess = str(meta.get("session") or "")
        if sess not in {"afterhours", "closed", "weekend"}:
            return None
        return (sess, num(meta.get("sp500")), pct(meta.get("sp500_chg")), str(meta.get("headline") or ""))

    rows: list[str] = []
    recent = metas[:60]
    i = 0
    while i < len(recent):
        m0 = recent[i]
        rows.append(_row_html(m0))
        ck = _collapse_key(m0)
        j = i + 1
        if ck is not None:
            while j < len(recent) and _collapse_key(recent[j]) == ck:
                j += 1
        dups = recent[i + 1 : j]
        if dups:
            sess_lbl = SESSION_LABEL.get(str(m0.get("session")), "非交易时段")
            inner = "".join(_row_html(d) for d in dups)
            rows.append(
                f'<tr class="dup-group"><td colspan="6"><details class="dup-details">'
                f"<summary>已折叠 {len(dups)} 条{esc(sess_lbl)}相同读数快照（{esc(short_time(dups[-1]))} ~ {esc(short_time(dups[0]))}）</summary>"
                f'<table class="dup-sub"><tbody>{inner}</tbody></table>'
                "</details></td></tr>"
            )
        i = j
    if not rows:
        rows.append('<tr><td colspan="6" class="empty">暂无历史快照。</td></tr>')

    return f"""<!doctype html>
<html lang="zh-CN" data-report="radar" data-color-conv="cn">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f1115">
<meta name="description" content="美股盘面雷达：指数、利率、板块轮动、有色/锂关注池与触发器，服务器自动更新。">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="canonical" href="{esc(PUBLIC_URL)}">
<title>美股盘面雷达 · Mive Terminal</title>
<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">
<style>{CSS}</style>
<link rel="stylesheet" href="https://mive.top/report-theme.css?v=20261124">
<script src="https://mive.top/report-theme.js?v=20261124"></script>
</head>
<body>
<div class="report-nav"><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a></div>
<div class="wrap">
  <header>
    <div class="eyebrow">MIVE TERMINAL · US MARKET RADAR</div>
    <h1>美股盘面雷达</h1>
    <p class="sub">指数 · 利率 · 板块轮动 · 有色/锂 · 触发器</p>
    <div class="status"><span class="dot"></span>服务器自动更新 · 美股时段每 30 分钟 · 全站统一红涨绿跌</div>
  </header>
{latest_card}
  <section class="history">
    <div class="section-head"><h3>历史快照</h3><span>最近 {len(metas[:60])} 期 · 保留约 {prune_days} 天</span></div>
    <div class="table-wrap" tabindex="0" role="region" aria-label="美股雷达历史快照表">
      <table>
        <thead><tr><th>时间（北京）</th><th>盘面性质</th><th class="num">标普500</th><th class="num">涨跌</th><th class="num">触发器</th><th class="num">报告</th></tr></thead>
        <tbody>{''.join(rows)}</tbody>
      </table>
    </div>
  </section>
  <footer>
    <p>数据源：{esc(source_note(metas))}。</p>
    <p>口径：VIX 为 CBOE 日线 T-1 收盘，不是盘中读数；SPY 仅用于标普均线与触发器，不是指数点位；{esc(sox_note(latest or {}))}。</p>
    <p>数据覆盖：{coverage}；同花顺交叉校验：{crosscheck}。</p>
    <p>自动任务在服务器运行，历史报告保留约 {prune_days} 天（至少最近 10 期）。不构成投资建议。</p>
  </footer>
</div>
</body>
</html>
"""


def render_404() -> str:
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f1115">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="any">
<title>页面不存在 · 美股盘面雷达</title>
<style>{CSS}
.notfound{{max-width:560px;margin:14vh auto 0;padding:0 20px}}
.notfound h1{{font-size:26px;margin:0 0 8px}}
.notfound p{{color:var(--muted);font-size:13.5px}}
</style>
</head>
<body>
<div class="notfound">
  <div class="eyebrow">MIVE TERMINAL · US MARKET RADAR</div>
  <h1>这份快照不存在</h1>
  <p>链接可能已过期，或该期报告已被清理。请回到雷达首页查看最新与历史快照。</p>
  <div class="actions"><a class="btn primary" href="/radar/">返回雷达首页 →</a></div>
</div>
</body>
</html>
"""


def prune_archive(days: int, keep_reports: int = 10) -> None:
    cutoff = time.time() - days * 86400
    stems = sorted({p.stem for p in ARCHIVE.glob("*.html")}, reverse=True)
    for stem in stems[keep_reports:]:
        for path in ARCHIVE.glob(stem + ".*"):
            try:
                if path.is_file() and path.stat().st_mtime < cutoff:
                    path.unlink()
            except OSError:
                pass


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prune-days", type=int, default=45)
    parser.add_argument("--keep-reports", type=int, default=10)
    args = parser.parse_args()

    PUBLIC.mkdir(parents=True, exist_ok=True)
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    os.chmod(PUBLIC, 0o755)
    os.chmod(ARCHIVE, 0o755)

    report = newest(str(REPORT_DIR / "*.html"))
    if not report:
        print("没有找到 reports/*.html，跳过发布")
        return 0

    analyses = [Path(p) for p in glob.glob(str(DATA_DIR / "analysis_*.json"))]
    analysis = None
    if analyses:
        stem_ts = _TS_NAME_RE.search(report.stem)
        exact = DATA_DIR / f"analysis_{stem_ts.group(1)}.json" if stem_ts else None
        if exact and exact.is_file():
            analysis = exact
            gap = 0.0
        else:
            analysis = max(analyses, key=_sort_key)
            gap = abs(analysis.stat().st_mtime - report.stat().st_mtime)
        if gap > 900:
            print(f"WARN 最新报告与分析的修改时间相差 {gap:.0f}s，请检查是否同一批次")
    meta = build_meta(report, analysis)

    stem = report.stem
    copy_atomic(report, ARCHIVE / f"{stem}.html")
    md = report.with_suffix(".md")
    if md.is_file():
        copy_atomic(md, ARCHIVE / f"{stem}.md")
    if analysis and analysis.is_file():
        copy_atomic(analysis, ARCHIVE / f"{stem}.json")
    write_atomic(ARCHIVE / f"{stem}.meta.json", json.dumps(meta, ensure_ascii=False, indent=1))

    copy_atomic(report, PUBLIC / "latest.html")
    write_atomic(PUBLIC / "auto-refresh.js", AUTO_REFRESH_JS)
    if md.is_file():
        copy_atomic(md, PUBLIC / "latest.md")
    if analysis and analysis.is_file():
        copy_atomic(analysis, PUBLIC / "latest.json")
    write_atomic(PUBLIC / "latest.meta.json", json.dumps(meta, ensure_ascii=False, indent=1))

    metas = load_metas()
    write_atomic(PUBLIC / "index.html", render_index(metas, args.prune_days))
    write_atomic(PUBLIC / "404.html", render_404())
    prune_archive(args.prune_days, args.keep_reports)

    print(
        f"published {report.name} -> {PUBLIC} "
        f"(metas={len(metas)}, as_of={meta.get('as_of_cn')}, session={meta.get('session')})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
