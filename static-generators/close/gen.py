#!/usr/bin/env python3
"""收盘复盘报告生成器。

数据来源：本机 Mive Terminal 编排器 `POST /page/review`（走它已有的中继与缓存），
不直接访问东财 / 同花顺 —— 首尔这台机器连不上那些源。

产物：/opt/vibe-research/.local/close-review/{业务日}.html 与 index.html（最新一份）。
输出是纯规则计算的静态页，不调用任何模型。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from collections import Counter
from datetime import datetime
from html import escape
from pathlib import Path

API = "http://127.0.0.1:8765/page/review"
TOKEN_FILE = Path("/opt/vibe-research/.local/api.token")
OUT_DIR = Path("/opt/vibe-research/.local/close-review")

INDEX_NAMES = {
    "000001": "上证指数", "399001": "深证成指", "399006": "创业板指",
    "000300": "沪深300", "000905": "中证500", "000852": "中证1000",
    "000688": "科创50", "899050": "北证50",
}


# ---------------------------------------------------------------- 取数
def fetch(timeout: int = 180) -> dict:
    token = TOKEN_FILE.read_text(encoding="utf-8").strip()
    body = json.dumps({"mode": "live"}).encode()
    req = urllib.request.Request(
        API, data=body, method="POST",
        headers={"Content-Type": "application/json",
                 "Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


# ---------------------------------------------------------------- 解析
class Payload:
    def __init__(self, raw: dict):
        self.raw = raw
        self.ctx = raw.get("context") or {}
        self.blocks = {b["id"]: b for b in (raw.get("blocks") or [])}

    def block(self, bid: str) -> dict | None:
        b = self.blocks.get(bid)
        if not b or b.get("status") in ("failed", "missing"):
            return None
        return b

    def evidence(self, bid: str) -> list[dict]:
        b = self.block(bid)
        if not b:
            return []
        return (b.get("envelope") or {}).get("evidence") or []

    def one(self, bid: str, field: str):
        for x in self.evidence(bid):
            if x.get("field") == field:
                return x.get("value")
        return None

    def num(self, bid: str, field: str):
        v = self.one(bid, field)
        return v if isinstance(v, (int, float)) else None

    def data_period(self, bid: str):
        """该块证据里出现最多的业务日；用于识别"取到了，但不是这一天"的块。"""
        periods = [x.get("period") for x in self.evidence(bid)
                   if isinstance(x.get("period"), str) and re.match(r"^\d{4}-\d{2}-\d{2}$", x["period"])]
        if not periods:
            return None
        top, n = Counter(periods).most_common(1)[0]
        return top if n >= max(3, len(periods) * 0.5) else None

    # ---- 宽度
    def breadth(self) -> dict:
        e = self.evidence("breadth")
        up = sum(x["value"] for x in e if x.get("field") == "market_up_count"
                 and isinstance(x.get("value"), (int, float)))
        dn = sum(x["value"] for x in e if x.get("field") == "market_down_count"
                 and isinstance(x.get("value"), (int, float)))
        fl = sum(x["value"] for x in e if x.get("field") == "market_flat_count"
                 and isinstance(x.get("value"), (int, float)))
        amt = sum(x["value"] for x in e if x.get("field") == "market_turnover_amount"
                  and isinstance(x.get("value"), (int, float)))
        dist = [x for x in e if x.get("field") == "market_dist_count"]
        return {"up": up, "down": dn, "flat": fl, "total": up + dn + fl,
                "ratio": round(up / (up + dn) * 100, 1) if (up + dn) else None,
                "amount": amt, "dist": dist}

    # ---- 指数位置
    def indices(self) -> list[dict]:
        g: dict[str, dict] = {}
        for x in self.evidence("trend"):
            rk = x.get("record_key") or ""
            if not rk.startswith("index|"):
                continue
            code = rk.split("|", 1)[1]
            g.setdefault(code, {})[x["field"]] = x.get("value")
        out = []
        for code, f in g.items():
            close = f.get("index_close")
            if not isinstance(close, (int, float)):
                continue
            ma20, ma60, ma250 = f.get("index_ma20"), f.get("index_ma60"), f.get("index_ma250")
            out.append({
                "code": code, "name": INDEX_NAMES.get(code, code),
                "close": close, "chg": f.get("index_change_pct"),
                "r20": f.get("index_return_20d"), "r60": f.get("index_return_60d"),
                "ytd": f.get("index_return_ytd"),
                "offhigh": f.get("index_off_high_250d_pct"),
                "ma20": ma20, "ma60": ma60, "ma250": ma250,
                "above20": (close >= ma20) if isinstance(ma20, (int, float)) else None,
                "above60": (close >= ma60) if isinstance(ma60, (int, float)) else None,
                "above250": (close >= ma250) if isinstance(ma250, (int, float)) else None,
            })
        return out

    def amounts(self) -> dict:
        today = None
        ma20 = ma60 = None
        date = self.ctx.get("review_date")
        for x in self.evidence("trend"):
            rk = x.get("record_key") or ""
            f = x.get("field")
            if f == "market_amount_total" and rk == f"amount|{date}":
                today = x.get("value")
            elif f == "market_amount_ma20":
                ma20 = x.get("value")
            elif f == "market_amount_ma60":
                ma60 = x.get("value")
        return {"today": today, "ma20": ma20, "ma60": ma60}

    def margin(self) -> dict:
        e = self.evidence("margin")
        latest = next((x for x in e if x.get("record_key") == "latest"
                       and x.get("field") == "market_financing_balance"), None)
        bal = None
        for x in reversed(e):
            if x.get("field") == "market_margin_balance":
                bal = x
                break
        nb = {}
        for x in e:
            if x.get("field") == "market_financing_net_buy" and x.get("period"):
                nb[x["period"]] = x.get("value")
        dates = sorted(nb)
        last5 = sum(nb[d] for d in dates[-5:]) if len(dates) >= 5 else None
        return {"date": bal.get("period") if bal else None,
                "balance": bal.get("value") if bal else None,
                "fin_balance": latest.get("value") if latest else None,
                "float_pct": next((x.get("value") for x in e
                                   if x.get("field") == "market_financing_float_pct"), None),
                "net5": last5, "net_last": nb[dates[-1]] if dates else None,
                "net_last_date": dates[-1] if dates else None}

    def valuation(self) -> dict:
        return {k: self.num("valuation", f) for k, f in [
            ("pe", "index_pe_ttm"), ("pe_pct", "index_pe_percentile"),
            ("pb", "index_pb"), ("pb_pct", "index_pb_percentile"),
            ("dy", "index_dividend_yield"), ("roe", "index_roe")]}

    def bond10y(self):
        return self.num("bond", "yield_10y")

    def sectors(self) -> list[dict]:
        rows: dict[str, dict] = {}
        for x in self.evidence("board_flow"):
            note = x.get("note") or ""
            name = note.split(" 排名 ")[0] if " 排名 " in note else None
            if not name:
                continue
            rows.setdefault(name, {})[x["field"]] = x.get("value")
        out = [{"name": k, "net": v.get("board_main_net_today"),
                "chg": v.get("board_change_pct_today")} for k, v in rows.items()]
        out = [r for r in out if isinstance(r["net"], (int, float))]
        out.sort(key=lambda r: r["net"], reverse=True)
        return out

    def stocks(self) -> list[dict]:
        rows = []
        for x in self.evidence("stock_flow"):
            if x.get("field") != "stock_main_net":
                continue
            note = x.get("note") or ""
            head = note.split(" 涨跌幅")[0].strip()
            parts = head.split(" ")
            name = parts[1] if len(parts) > 1 else head
            rows.append({"name": name, "net": x.get("value"),
                         "chg": _grab(note, "涨跌幅", "%")})
        return rows

    def dragon(self) -> list[dict]:
        g: dict[str, dict] = {}
        for x in self.evidence("dragon"):
            rk = x.get("record_key")
            if not rk:
                continue
            g.setdefault(rk, {})[x["field"]] = x.get("value")
            g[rk]["_note"] = x.get("note")
        rows = []
        for v in g.values():
            note = v.get("_note") or ""
            name = note.split(":")[0]
            name = " ".join(name.split(" ")[1:]) if name[:6].isdigit() else name
            rows.append({"name": name or note[:12], "net": v.get("dragon_tiger_market_net_buy"),
                         "chg": v.get("dragon_tiger_market_change_pct")})
        rows = [r for r in rows if isinstance(r["net"], (int, float))]
        rows.sort(key=lambda r: r["net"], reverse=True)
        return rows

    def zt_stocks(self) -> list[dict]:
        import re
        rows: dict[str, dict] = {}
        for x in self.evidence("zt_pool"):
            note = x.get("note") or ""
            m = re.match(r"^(\d{6})\s+(\S+)\s+(\S+)\s+(\d+)板", note)
            if not m:
                continue
            rows.setdefault(m.group(1), {
                "code": m.group(1), "name": m.group(2), "ind": m.group(3),
                "boards": int(m.group(4))})
            rows[m.group(1)][x["field"]] = x.get("value")
        out = list(rows.values())
        out.sort(key=lambda r: (-(r.get("pool_limit_days") or 0), r["code"]))
        return out

    # ---- 详情页与列表页共用同一套规则，避免两处口径分叉
    def seal_rate(self):
        zt = self.num("sentiment", "limit_up_count")
        zb = self.num("sentiment", "break_board_count")
        if isinstance(zt, (int, float)) and isinstance(zb, (int, float)) and (zt + zb) > 0:
            return zt / (zt + zb) * 100
        return None

    def vol_ratio(self):
        amt = self.amounts()
        if amt.get("today") and amt.get("ma20"):
            return amt["today"] / amt["ma20"]
        return None

    def style_spread(self):
        idx = self.indices()
        hs = next((i for i in idx if i["code"] == "000300"), None)
        zz = next((i for i in idx if i["code"] == "000852"), None)
        if hs and zz and hs["chg"] is not None and zz["chg"] is not None:
            return hs["chg"] - zz["chg"]
        return None

    def signals(self) -> list[tuple]:
        b = self.breadth()
        idx = self.indices()
        zt = self.num("sentiment", "limit_up_count")
        dt = self.num("sentiment", "limit_down_count")
        seal = self.seal_rate()
        style = self.style_spread()
        vol20 = self.vol_ratio()
        a20 = sum(1 for i in idx if i.get("above20") is True)
        n20 = sum(1 for i in idx if i.get("above20") is not None)
        out = []
        if b["ratio"] is not None and b["ratio"] >= 65:
            out.append(("warn", "上涨占比", f'{b["ratio"]}%', "≥ 65%，普涨/过热区"))
        if b["ratio"] is not None and b["ratio"] <= 35:
            out.append(("bad", "上涨占比", f'{b["ratio"]}%', "≤ 35%，冰点区"))
        if isinstance(zt, (int, float)) and zt >= 80:
            out.append(("warn", "涨停家数", f"{zt:.0f} 家", "≥ 80 家，情绪过热"))
        if isinstance(dt, (int, float)) and dt >= 30:
            out.append(("bad", "跌停家数", f"{dt:.0f} 家", "≥ 30 家"))
        if seal is not None and seal < 65:
            out.append(("bad", "封板率", f"{seal:.1f}%", "< 65%，炸板严重"))
        if style is not None and abs(style) >= 1.5:
            out.append(("warn", "大小盘分化", f"{style:+.2f}pct", "|差| ≥ 1.5pct"))
        if n20 and a20 == 0:
            out.append(("bad", "指数位置", f"0/{n20} 站上 MA20", "全线在 20 日线下方"))
        if vol20 is not None and vol20 < 0.8:
            out.append(("warn", "量能", f"{vol20:.2f}×20日均", "< 0.8 缩量"))
        return out

    def summary_line(self) -> str:
        b = self.breadth()
        idx = self.indices()
        zt = self.num("sentiment", "limit_up_count")
        stocks = self.zt_stocks()
        max_boards = max([s["boards"] for s in stocks], default=None)
        a20 = sum(1 for i in idx if i.get("above20") is True)
        n20 = sum(1 for i in idx if i.get("above20") is not None)
        vol20 = self.vol_ratio()
        sh = next((i for i in idx if i["code"] == "000001"), None)
        parts = []
        if sh and sh["chg"] is not None:
            parts.append(f'上证 {sh["chg"]:+.2f}%')
        if b["ratio"] is not None:
            parts.append(f'上涨占比 {b["ratio"]}%（{breadth_label(b["ratio"])}）')
        if zt is not None:
            parts.append(f'涨停 {zt:.0f} 家（{heat_label(zt, max_boards)}）')
        if n20:
            parts.append(f"{a20}/{n20} 个指数站上 20 日线")
        if vol20 is not None:
            parts.append(f"量能 {vol20:.2f} 倍 20 日均")
        return "；".join(parts) + "。"

    def metrics(self) -> dict:
        """列表页要用的当日快照。只放确定性字段，取不到就留 null（不补零）。"""
        b = self.breadth()
        amt = self.amounts()
        zt = self.num("sentiment", "limit_up_count")
        dt = self.num("sentiment", "limit_down_count")
        zb = self.num("sentiment", "break_board_count")
        stocks = self.zt_stocks()
        val = self.valuation()
        mg = self.margin()
        seal, vol20 = self.seal_rate(), self.vol_ratio()
        mv = mg.get("net5")
        ok_n = sum(1 for x in self.blocks.values()
                   if x.get("status") not in ("failed", "missing"))
        degraded = [{"id": k, "status": str(v.get("status") or "?")}
                    for k, v in self.blocks.items()
                    if v.get("status") in ("failed", "missing")]
        return {
            "up": b["up"], "down": b["down"], "flat": b["flat"], "total": b["total"],
            "ratio": b["ratio"], "breadth": breadth_label(b["ratio"]),
            "amount": amt.get("today"),
            "vol20": round(vol20, 3) if vol20 is not None else None,
            "zt": zt, "dt": dt, "zb": zb,
            "seal": round(seal, 1) if seal is not None else None,
            "max_boards": max([s["boards"] for s in stocks], default=None),
            "n2plus": sum(1 for s in stocks if s["boards"] >= 2),
            "pe": val.get("pe"), "pe_pct": val.get("pe_pct"),
            "margin": mg.get("balance"), "margin_net5": mv,
            "indices": [{"code": i["code"], "name": i["name"], "chg": i["chg"]}
                        for i in self.indices()],
            "signals": [{"tone": t, "label": l, "value": v, "note": n}
                        for (t, l, v, n) in self.signals()],
            "summary": self.summary_line(),
            "blocks_total": len(self.blocks), "blocks_ok": ok_n,
            "degraded": degraded,
        }


    # ---- 短线情绪与榜单：这些块 /page/review 一直有数据，之前没画出来
    def auction(self) -> list[dict]:
        g: dict[str, dict] = {}
        for x in self.evidence("auction"):
            rk = x.get("record_key") or ""
            if not rk:
                continue
            g.setdefault(rk, {})[x["field"]] = x.get("value")
            g[rk]["_note"] = x.get("note") or ""
        rows = []
        for code, f in g.items():
            note = f.get("_note") or ""
            head = note.split(";")[0].strip()
            parts = head.split(" ")
            name = parts[1] if len(parts) > 1 else head
            tags = note.split("标签:", 1)[1].strip() if "标签:" in note else ""
            rows.append({"code": code, "name": name, "tags": tags,
                         "pct": f.get("auction_pct"),
                         "unmatched": f.get("auction_unmatched"),
                         "vr": f.get("auction_volume_ratio")})
        rows = [r for r in rows if isinstance(r["pct"], (int, float))]
        rows.sort(key=lambda r: r["pct"], reverse=True)
        return rows

    def ladder(self) -> dict:
        date = self.ctx.get("review_date")
        levels, nxt = [], {}
        for x in self.evidence("ladder"):
            rk = x.get("record_key") or ""
            note = x.get("note") or ""
            if rk.startswith(f"ladder|{date}|") and "板:" in note:
                level = note.split("板:", 1)[0].strip()
                members = note.split("成员:", 1)[1].split("、") if "成员:" in note else []
                levels.append({"level": level, "count": x.get("value"),
                               "members": [m.strip() for m in members if m.strip()]})
            elif rk.startswith("ladder_next|") and "板:" in note:
                level = note.split("板:", 1)[0].strip()
                tail = note.split("次日又涨停", 1)[1].strip() if "次日又涨停" in note else ""
                nxt[level] = tail.split("(", 1)[0].strip()
        levels.sort(key=lambda r: -(int(r["level"]) if r["level"].isdigit() else 0))
        return {"levels": levels, "next": nxt}

    def yesterday_zt(self) -> dict:
        total, g = None, {}
        for x in self.evidence("yzt"):
            if x.get("field") == "yesterday_limit_up_pool_count":
                total = x.get("value")
                continue
            rk = x.get("record_key")
            if not rk:
                continue
            g.setdefault(rk, {})[x["field"]] = x.get("value")
            g[rk]["_note"] = x.get("note") or ""
        rows = []
        for code, f in g.items():
            note = f.get("_note") or ""
            head = note.split(" 首封", 1)[0].strip()
            parts = head.split(" ")
            rows.append({"code": code,
                         "name": parts[1] if len(parts) > 1 else head,
                         "chg": f.get("pool_change_pct"),
                         "yboards": f.get("pool_y_limit_days"),
                         "turnover": f.get("pool_turnover")})
        chgs = [r["chg"] for r in rows if isinstance(r["chg"], (int, float))]
        rows.sort(key=lambda r: (r["chg"] is None, -(r["chg"] or 0)))
        return {"total": total, "rows": rows, "n": len(rows),
                "red": sum(1 for c in chgs if c > 0),
                "avg": round(sum(chgs) / len(chgs), 2) if chgs else None}

    def anomaly(self) -> dict:
        total, kws, samples = None, Counter(), []
        for x in self.evidence("anomaly"):
            if x.get("field") == "anomaly_count":
                total = x.get("value")
                continue
            note = x.get("note") or ""
            head = note.split(";", 1)[0].strip()
            if head:
                samples.append(head)
            if "关键词:" in note:
                for k in note.split("关键词:", 1)[1].split("、"):
                    k = k.strip()
                    if k:
                        kws[k] += 1
        return {"total": total, "kws": kws.most_common(10), "samples": samples[:6]}

    def turnover_top(self, n: int = 10) -> list[dict]:
        g: dict[str, dict] = {}
        for x in self.evidence("turnover"):
            rk = x.get("record_key") or ""
            if not rk:
                continue
            g.setdefault(rk, {})[x["field"]] = x.get("value")
            g[rk]["_note"] = x.get("note") or ""
        rows = []
        for rk, f in g.items():
            note = f.get("_note") or ""
            name = note.split(";")[0].split("(")[0].strip() or rk
            rows.append({"name": name, "amount": f.get("turnover_amount"),
                         "rank": f.get("turnover_rank"),
                         "chg": f.get("change_pct")})
        rows = [r for r in rows if isinstance(r["rank"], (int, float))]
        rows.sort(key=lambda r: r["rank"])
        return rows[:n]

    def hot_surge(self, n: int = 10) -> dict:
        total, rows = None, []
        for x in self.evidence("hot_surge"):
            if x.get("field") == "hot_surge_count":
                total = x.get("value")
                continue
            note = x.get("note") or ""
            seg = [s.strip() for s in note.split(";")]
            head = seg[0].split(" ")
            rank = change = trend = None
            for s in seg[1:]:
                if s.startswith("排名变化"):
                    change = s.replace("排名变化", "").replace("名", "").strip()
                elif s.startswith("排名"):
                    rank = s.replace("排名", "").strip()
                elif s.startswith("趋势"):
                    trend = s.replace("趋势", "").strip()
            rows.append({"name": head[1] if len(head) > 1 else seg[0],
                         "heat": x.get("value"), "rank": rank,
                         "change": change, "trend": trend})
        rows = [r for r in rows if isinstance(r["heat"], (int, float))]
        rows.sort(key=lambda r: -(r["heat"] or 0))
        return {"total": total, "rows": rows[:n]}


def _grab(text: str, key: str, suffix: str):
    try:
        seg = text.split(key, 1)[1]
        val = seg.split(suffix, 1)[0].strip()
        return float(val)
    except Exception:
        return None


# ---------------------------------------------------------------- 规则
def breadth_label(ratio):
    if ratio is None:
        return "缺失"
    if ratio < 30:
        return "冰点"
    if ratio < 45:
        return "偏弱"
    if ratio <= 55:
        return "中性"
    if ratio <= 70:
        return "偏强"
    return "普涨"


def heat_label(zt, max_boards):
    if zt is None:
        return "缺失"
    if zt < 20:
        return "冰点"
    if zt < 40:
        return "活跃" if (max_boards or 0) >= 5 else "普通"
    if zt < 70:
        return "活跃"
    return "亢奋"


# ---------------------------------------------------------------- 渲染
CSS = """
:root{--bg:#0e0f11;--panel:#15161a;--panel2:#1b1e22;--line:#2a2d33;
--text:#e4e6ea;--muted:#a6abb5;--faint:#949aa4;--up:#f2494b;--down:#1fb86e;--flat:#a6abb5;
--accent:#ff5a1f;--warn:#e3a008;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);
font:14px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;
-webkit-font-smoothing:antialiased}
.wrap{max-width:1120px;margin:0 auto;padding:26px 20px 70px}
.eyebrow{font-size:11px;letter-spacing:.16em;color:var(--accent);font-weight:700;text-transform:uppercase;margin-bottom:4px}
header h1{font-size:21px;margin:0 0 6px;letter-spacing:.3px}
.meta{color:var(--muted);font-size:12px}
.meta b{color:var(--text);font-weight:500}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px 18px 18px;margin-top:14px}
h2{font-size:13.5px;margin:0 0 12px;font-weight:600;letter-spacing:.4px;display:flex;align-items:center;gap:8px}
h2::before{content:"";width:3px;height:13px;background:var(--accent);border-radius:2px}
.headline{margin-top:16px;padding:15px 17px;border-radius:10px;background:var(--panel);
border:1px solid var(--line);border-left:3px solid var(--accent);font-size:15px;line-height:1.75}
.headline.warn{border-left-color:var(--warn)}
.headline.bad{border-left-color:var(--up)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px;margin-bottom:4px}
.kpi{background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.kl{font-size:11.5px;color:var(--muted);margin-bottom:4px}
.kv{font-size:19px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.ks{font-size:11.5px;color:var(--faint);margin-top:3px;line-height:1.5}
table{width:100%;border-collapse:collapse;font-size:12.8px}
th{text-align:left;color:var(--muted);font-weight:500;font-size:11.5px;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:6px 8px;border-bottom:1px solid rgba(42,47,54,.55);font-variant-numeric:tabular-nums}
tr:last-child td{border-bottom:none}
.num{text-align:right}
.up{color:var(--up)}.down{color:var(--down)}.flat{color:var(--flat)}
.tag{display:inline-block;font-size:10.5px;padding:1px 6px;border-radius:4px;border:1px solid var(--line);color:var(--muted)}
.tag.b{color:var(--up);border-color:rgba(242,84,91,.35);background:rgba(242,84,91,.08)}
.tag.g{color:var(--down);border-color:rgba(63,185,80,.35);background:rgba(63,185,80,.08)}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.grid2>div{min-width:0}
.grid2 table{table-layout:fixed}
@media(max-width:860px){.grid2{grid-template-columns:1fr}}
.banner{margin-top:10px;padding:9px 13px;border-radius:8px;font-size:12.3px;line-height:1.6;
background:rgba(91,140,255,.07);border:1px solid rgba(91,140,255,.28);color:#b9c7e6}
.banner.warn{background:rgba(210,153,34,.08);border-color:rgba(210,153,34,.35);color:#e0c07a}
.note{font-size:11.5px;color:var(--faint);line-height:1.6;margin:8px 0 0}
ul.plain{margin:0;padding:0;list-style:none;font-size:12.5px}
ul.plain li{padding:5px 0;border-bottom:1px dashed rgba(42,47,54,.7);display:flex;gap:8px;align-items:baseline}
ul.plain li:last-child{border-bottom:none}
ul.plain .n{color:var(--faint);width:18px;flex:0 0 auto;font-variant-numeric:tabular-nums}
ul.plain .nm{flex:1}
.q{font-size:12px;color:var(--muted)}
.q .ok{color:var(--down)}.q .bad{color:var(--up)}
footer{margin-top:20px;padding-top:14px;border-top:1px solid var(--line);color:var(--faint);font-size:11.5px;line-height:1.7}
/* ---- 列表页（/close-review/）：一屏先给最新一份的实数，再给归档表 ---- */
.hrow{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 14px}
.crumb{font-size:12.5px;margin-bottom:8px}
.lhero{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 14px}
.lhero .dt{font-size:20px;font-weight:650;letter-spacing:.3px;font-variant-numeric:tabular-nums}
.lhero .dt a{color:var(--text)}
.lhero .dt a:hover{color:var(--accent);text-decoration:none}
.wd{display:inline-block;font-size:11px;color:var(--muted);border:1px solid var(--line);
border-radius:4px;padding:0 6px;margin-left:8px;vertical-align:2px}
.open{font-size:13px;white-space:nowrap}
.tone{font-size:13px;line-height:1.7;color:#cdd6e1;background:var(--panel2);
border-left:3px solid var(--accent);border-radius:0 8px 8px 0;padding:9px 13px;margin:10px 0 12px}
.tone.bad{border-left-color:var(--up)}.tone.warn{border-left-color:var(--warn)}
.idxstrip{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:1px;
background:var(--line);border:1px solid var(--line);border-radius:8px;overflow:hidden;margin-top:12px}
.idxcell{background:var(--panel2);padding:7px 9px;min-width:0}
.idxcell .nm2{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.idxcell .vv{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
@media(max-width:860px){.idxstrip{grid-template-columns:repeat(4,minmax(0,1fr))}}
.cols{display:grid;grid-template-columns:1.4fr 1fr;gap:14px;margin-top:14px}
@media(max-width:860px){.cols{grid-template-columns:1fr}}
.subh{font-size:11.5px;color:var(--muted);margin:0 0 6px;letter-spacing:.3px}
.sig{margin:0;padding:0;list-style:none;font-size:12.4px;line-height:1.6}
.sig li{display:flex;gap:8px;align-items:flex-start;padding:4px 0;border-bottom:1px dashed rgba(42,47,54,.7)}
.sig li:last-child{border-bottom:none}
.sig .dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;margin-top:7px;background:var(--accent)}
.sig .dot.bad{background:var(--up)}.sig .dot.warn{background:var(--warn)}
.sig .sb{flex:1;min-width:0}
.sig .sl{color:var(--muted);margin-right:8px}
.sig .sv{font-weight:600;font-variant-numeric:tabular-nums}
.sig .sn{display:block;color:var(--faint);font-size:11.5px;line-height:1.5}
.sig .none{color:var(--muted)}
.qlist{margin-top:6px}
.qrow{display:flex;align-items:baseline;justify-content:space-between;gap:10px;
font-size:12px;color:var(--muted);padding:3px 0;border-bottom:1px dashed rgba(42,47,54,.7)}
.qrow:last-child{border-bottom:none}
.arc{overflow-x:auto;margin:0 -4px}
.arc table{min-width:760px}
.arc-hint{display:none;font-size:11px;color:var(--faint);margin:6px 0 0}
@media(max-width:860px){.arc-hint{display:block}}
@media(max-width:520px){
.kpis{grid-template-columns:1fr 1fr;gap:8px}
.kpi{padding:9px 10px}
.kv{font-size:16px}
.ks{font-size:11px}
.idxstrip{grid-template-columns:repeat(4,minmax(0,1fr))}
}
.arc th{padding:6px 8px}
.arc td{padding:5px 8px}
.arc a{color:var(--text)}
.arc tbody tr:hover td{background:rgba(91,140,255,.07)}
.arc .now{color:var(--accent);font-size:10.5px;border:1px solid rgba(91,140,255,.4);
border-radius:4px;padding:0 5px;margin-left:6px}
.qual{font-size:12.3px;color:var(--muted);line-height:1.7}
.qual .ok{color:var(--down)}.qual .bad{color:var(--up)}
a{color:var(--accent);text-decoration:none}
"""


def fmt(v, digits=2, suffix=""):
    if v is None or isinstance(v, bool):
        return "—"
    if isinstance(v, (int, float)):
        return f"{v:,.{digits}f}{suffix}"
    return f"{v}{suffix}"


def pct(v, digits=2):
    if v is None:
        return "—"
    cls = "up" if v > 0 else ("down" if v < 0 else "flat")
    return f'<span class="{cls}">{v:+.{digits}f}%</span>'


def cls_of(v):
    if v is None:
        return "flat"
    return "up" if v > 0 else ("down" if v < 0 else "flat")


def _chip(text: str) -> str:
    return f'<span class="tag">{escape(text)}</span>'


def render_sentiment(p: Payload) -> str:
    """短线情绪：竞价风向标、连板天梯、昨日涨停今日表现、当日异动关键词。"""
    au = p.auction()
    lad = p.ladder()
    yzt = p.yesterday_zt()
    an = p.anomaly()
    if not (au or lad["levels"] or yzt["rows"] or an["total"]):
        return ""

    au_rows = "".join(
        f'<tr><td title="{escape(r["tags"])}">{escape(r["name"])}</td>'
        f'<td class="num">{pct(r["pct"])}</td>'
        f'<td class="num {("up" if (r["unmatched"] or 0) > 0 else "down")}">'
        f'{_num_text(r["unmatched"], 0)}</td>'
        f'<td class="num">{_num_text(r["vr"], 2)}</td></tr>'
        for r in au[:6]) or '<tr><td colspan="4">竞价数据缺失</td></tr>'

    lad_rows = "".join(
        f'<tr><td>{escape(l["level"])} 板</td><td class="num">{_num_text(l["count"], 0)}</td>'
        f'<td class="muted-cell" title="{escape("、".join(l["members"]))}">'
        f'{escape("、".join(l["members"][:5]))}{"…" if len(l["members"]) > 5 else ""}</td></tr>'
        for l in lad["levels"]) or '<tr><td colspan="3">连板天梯缺失</td></tr>'
    next_items = sorted(lad["next"].items(),
                        key=lambda kv: -(int(kv[0]) if kv[0].isdigit() else 0))
    # 大数字给 2 板晋级率（样本最厚），其余档位放在副标题里
    def _rate(txt: str) -> str:
        try:
            a, b = txt.split("/")
            return f"{float(a) / float(b) * 100:.0f}%"
        except (ValueError, ZeroDivisionError):
            return "—"
    lvl2 = lad["next"].get("2")
    next_main = _rate(lvl2) if lvl2 else "—"
    next_sub = " · ".join(f"{k} 板 {v}" for k, v in next_items) or "次日晋级率未发布"

    yzt_rows = "".join(
        f'<tr><td>{escape(r["name"])}</td>'
        f'<td class="num">{_num_text(r["yboards"], 0)}</td>'
        f'<td class="num">{pct(r["chg"])}</td>'
        f'<td class="num">{_num_text(r["turnover"], 1, "%")}</td></tr>'
        for r in yzt["rows"][:10]) or '<tr><td colspan="4">昨日涨停池缺失</td></tr>'

    kw_html = " ".join(f'<span class="tag">{escape(f"{k} {v}")}</span>'
                       for k, v in an["kws"]) or '<span>关键词缺失</span>'

    return f'''<section class="card"><h2>短线情绪</h2>
<div class="kpis">
  <div class="kpi"><div class="kl">昨日涨停今日表现</div>
    <div class="kv">{_num_text(yzt["n"], 0)} 只</div>
    <div class="ks">红盘 {_num_text(yzt["red"], 0)} 只 · 平均 {pct(yzt["avg"])}</div></div>
  <div class="kpi"><div class="kl">当日异动</div>
    <div class="kv">{_num_text(an["total"], 0)} 只</div>
    <div class="ks">同花顺官方口径，只覆盖当日</div></div>
  <div class="kpi"><div class="kl">2 板晋级率（次日又涨停）</div>
    <div class="kv">{escape(next_main)}</div>
    <div class="ks">{escape(next_sub)}</div></div>
</div>
<div class="grid2" style="margin-top:14px">
  <div><div class="kl" style="margin-bottom:6px">竞价风向标（未匹配正数=买方占优）</div>
    <div class="tw"><table><thead><tr><th>名称</th><th class="num" style="width:78px">竞价涨幅</th>
    <th class="num" style="width:96px">未匹配(手)</th><th class="num" style="width:56px">量比</th></tr></thead>
    <tbody>{au_rows}</tbody></table></div></div>
  <div><div class="kl" style="margin-bottom:6px">连板天梯（家数与成员）</div>
    <div class="tw"><table><thead><tr><th style="width:64px">板数</th>
    <th class="num" style="width:56px">家数</th><th>成员</th></tr></thead>
    <tbody>{lad_rows}</tbody></table></div></div>
</div>
<div class="grid2" style="margin-top:14px">
  <div><div class="kl" style="margin-bottom:6px">昨日涨停今日涨幅前 10</div>
    <div class="tw"><table><thead><tr><th>名称</th><th class="num">昨日板数</th>
    <th class="num">今日涨幅</th><th class="num">换手率</th></tr></thead>
    <tbody>{yzt_rows}</tbody></table></div></div>
  <div><div class="kl" style="margin-bottom:6px">当日异动关键词（前 10）</div>
    <div class="tags">{kw_html}</div>
    <p class="note">按个股异动原因里的关键词计数，同一只股票多个关键词会各计一次；
    共 {_num_text(an["total"], 0)} 只异动。</p></div>
</div></section>
'''


def render_rankings(p: Payload) -> str:
    """资金与榜单：成交额榜、人气飙升榜（龙虎榜在「板块与资金」里）。"""
    to = p.turnover_top(10)
    hs = p.hot_surge(10)
    if not (to or hs["rows"]):
        return ""

    to_rows = "".join(
        f'<tr><td class="num">{_num_text(r["rank"], 0)}</td><td>{escape(r["name"])}</td>'
        f'<td class="num">{_yi_text(r["amount"], 1)}</td>'
        f'<td class="num">{pct(r["chg"])}</td></tr>' for r in to) \
        or '<tr><td colspan="4">成交额榜缺失</td></tr>'

    hs_rows = "".join(
        f'<tr><td class="num">{escape(str(r["rank"] or ""))}</td><td>{escape(r["name"])}</td>'
        f'<td class="num">{_num_text(r["heat"], 0)}</td>'
        f'<td class="num">{escape(str(r["change"] or ""))}</td></tr>'
        for r in hs["rows"]) or '<tr><td colspan="4">人气榜缺失</td></tr>'

    return f'''<section class="card"><h2>资金与榜单</h2>
<div class="grid2">
  <div><div class="kl" style="margin-bottom:6px">成交额榜前 10（全市场）</div>
    <div class="tw"><table><thead><tr><th class="num">#</th><th>名称</th>
    <th class="num">成交额</th><th class="num">涨跌</th></tr></thead>
    <tbody>{to_rows}</tbody></table></div></div>
  <div><div class="kl" style="margin-bottom:6px">人气飙升榜前 10（24 小时口径）</div>
    <div class="tw"><table><thead><tr><th class="num">#</th><th>名称</th>
    <th class="num">热度</th><th class="num">排名变化</th></tr></thead>
    <tbody>{hs_rows}</tbody></table></div>
    <p class="note">热度是当前绝对值，不是某个交易日的榜单；排名变化 + 表示往上冲。</p></div>
</div></section>
'''


def render(p: Payload) -> str:
    ctx = p.ctx
    date = ctx.get("review_date") or "-"
    phase = ctx.get("session_phase")
    reason = ctx.get("review_reason") or ""
    b = p.breadth()
    idx = p.indices()
    amt = p.amounts()
    mg = p.margin()
    val = p.valuation()
    y10 = p.bond10y()

    zt = p.num("sentiment", "limit_up_count")
    dt = p.num("sentiment", "limit_down_count")
    zb = p.num("sentiment", "break_board_count")
    touched = p.num("sentiment", "limit_up_touched_count")
    first_board = p.num("sentiment", "board_stock_count")
    seal = None
    if isinstance(zt, (int, float)) and isinstance(zb, (int, float)) and (zt + zb) > 0:
        seal = zt / (zt + zb) * 100

    zt_stocks = p.zt_stocks()
    max_boards = max([s["boards"] for s in zt_stocks], default=None)
    n2plus = sum(1 for s in zt_stocks if s["boards"] >= 2)

    def count_above(key):
        vals = [i[key] for i in idx if i.get(key) is not None]
        return sum(1 for v in vals if v), len(vals)

    a20, n20 = count_above("above20")
    a60, n60 = count_above("above60")
    a250, n250 = count_above("above250")

    vol20 = (amt["today"] / amt["ma20"]) if (amt["today"] and amt["ma20"]) else None
    vol60 = (amt["today"] / amt["ma60"]) if (amt["today"] and amt["ma60"]) else None

    sh = next((i for i in idx if i["code"] == "000001"), None)
    hs300 = next((i for i in idx if i["code"] == "000300"), None)
    zz1000 = next((i for i in idx if i["code"] == "000852"), None)
    style = (hs300["chg"] - zz1000["chg"]) if (hs300 and zz1000
                                              and hs300["chg"] is not None
                                              and zz1000["chg"] is not None) else None

    # 规则触发的风险/状态信号（与列表页共用 Payload.signals，同一套阈值）
    signals = p.signals()

    # 结论（与列表页共用 Payload.summary_line）
    tone = p.summary_line()

    trend_txt = ""
    if n20 and a20 == 0 and n60 and a60 == 0:
        trend_txt = "指数全线位于 20/60 日线下方，属下跌趋势中的反弹，不是趋势上行。"
    elif n20 and a20 == n20:
        trend_txt = "指数全线站上 20 日线，短期趋势偏多。"
    headline_cls = "bad" if (n20 and a20 == 0) else ("warn" if len(signals) >= 3 else "")

    risk_n = len(signals)

    # ---- 指数表
    idx_rows = []
    for i in idx:
        pos = []
        for key, lab in (("above20", "20"), ("above60", "60"), ("above250", "250")):
            if i[key] is None:
                pos.append(f'<span class="tag">{lab} 缺</span>')
            elif i[key]:
                pos.append(f'<span class="tag g">20 上</span>' if lab == "20" else f'<span class="tag g">{lab} 上</span>')
            else:
                pos.append(f'<span class="tag b">20 下</span>' if lab == "20" else f'<span class="tag b">{lab} 下</span>')
        idx_rows.append(
            f'<tr><td class="name">{escape(i["name"])}</td>'
            f'<td class="num">{fmt(i["close"])}</td>'
            f'<td class="num">{pct(i["chg"])}</td>'
            f'<td class="num">{pct(i["r20"])}</td>'
            f'<td class="num">{pct(i["r60"])}</td>'
            f'<td class="num">{pct(i["ytd"])}</td>'
            f'<td class="num">{pct(i["offhigh"])}</td>'
            f'<td class="num">{fmt(i["ma20"])}</td>'
            f'<td>{"".join(pos)}</td></tr>')

    # ---- 板块
    sec = p.sectors()
    sec_top = sec[:5]
    sec_bot = sec[-5:][::-1] if len(sec) >= 5 else sec[::-1]
    sec_rows_top = "".join(
        f'<tr><td>{escape(s["name"])}</td><td class="num {cls_of(s["net"])}">{s["net"]/1e8:+.2f} 亿</td>'
        f'<td class="num">{pct(s["chg"])}</td></tr>' for s in sec_top)
    sec_rows_bot = "".join(
        f'<tr><td>{escape(s["name"])}</td><td class="num {cls_of(s["net"])}">{s["net"]/1e8:+.2f} 亿</td>'
        f'<td class="num">{pct(s["chg"])}</td></tr>' for s in sec_bot)

    # ---- 个股主力
    stk = p.stocks()
    stk_rows = "".join(
        f'<li><span class="n">{k+1}</span><span class="nm">{escape(s["name"])}</span>'
        f'<span class="{cls_of(s["net"])}">{s["net"]/1e8:+.2f} 亿</span></li>'
        for k, s in enumerate(stk[:10]))

    # ---- 龙虎榜
    dr = p.dragon()
    dr_total = sum(r["net"] for r in dr) / 1e4 if dr else None
    dr_rows = "".join(
        f'<li><span class="n">{k+1}</span><span class="nm">{escape(r["name"])}</span>'
        f'<span class="up">{r["net"]/1e4:+.2f} 亿</span></li>'
        for k, r in enumerate(dr[:5]))

    # ---- 涨停梯队
    zt_rows = "".join(
        f'<li><span class="n">{s["boards"]}</span><span class="nm">{escape(s["name"])}'
        f'<span class="tag" style="margin-left:6px">{escape(s.get("ind") or "")}</span></span>'
        f'<span class="up">{fmt(s.get("pool_change_pct"))}%</span></li>'
        for s in zt_stocks[:8])

    # ---- 数据质量
    q_rows = []
    for bid, blk in p.blocks.items():
        st = blk.get("status")
        mark = "ok" if st == "ok" else ("bad" if st in ("failed", "missing") else "warn")
        label = {"ok": "正常", "partial": "部分", "failed": "失败", "missing": "缺失"}.get(st, st)
        q_rows.append(f'<li><span class="n {mark}">●</span><span class="nm">{escape(blk.get("title") or bid)}</span>'
                      f'<span class="q">{label}</span></li>')
    q_html = "".join(q_rows)
    ok_n = sum(1 for b_ in p.blocks.values() if b_.get("status") == "ok")

    # 逐块核对"实际数据日"，不只看块级 fetched_at：龙虎榜这类源在盘中仍返回上一交易日
    MULTI_DAY = {"ladder", "trend", "margin", "valuation", "bond", "yzt"}
    stale = {}
    for bid, blk in p.blocks.items():
        if bid in MULTI_DAY or blk.get("status") != "ok":
            continue
        dp = p.data_period(bid)
        if dp and dp != date:
            stale[bid] = (blk.get("title") or bid, dp)
    stale_html = ""
    if stale:
        items = "、".join(f'{escape(t)}（{escape(d)}）' for t, d in stale.values())
        stale_html = (f'<div class="banner warn">以下数据块的业务日不是 {escape(date)}，'
                      f'已在对应小节标注，不要与当日数据混读：{items}</div>')
    intraday_html = ""
    if ctx.get("intraday"):
        intraday_html = (f'<div class="banner">盘中快照：本页生成于交易时段，'
                         f'涨跌、成交额、涨停池等数字收盘前还会变化。</div>')
    dragon_day = stale.get("dragon", (None, None))[1]
    dragon_title = "龙虎榜净买前 5" + (f"（数据日 {dragon_day}）" if dragon_day else "")

    # ---- 估值
    spreads = ""
    if val["dy"] is not None and y10 is not None:
        spreads += f'股息率 − 10Y 国债 = {val["dy"] - y10:+.2f}pct；'
    if val["pe"]:
        ey = 100 / val["pe"]
        if y10 is not None:
            spreads += f'盈利收益率 {ey:.2f}% − 10Y = {ey - y10:+.2f}pct。'

    amt_html = ""
    if amt["today"]:
        amt_html = f'{amt["today"]/1e8:,.0f}'
    vol_txt = []
    if vol20 is not None:
        vol_txt.append(f'20 日均 {vol20:.2f} 倍')
    if vol60 is not None:
        vol_txt.append(f'60 日均 {vol60:.2f} 倍')

    mg_net5 = mg["net5"] / 1e8 if isinstance(mg["net5"], (int, float)) else None
    mg_last = mg["net_last"] / 1e8 if isinstance(mg["net_last"], (int, float)) else None

    sentiment_html = render_sentiment(p)
    ranking_html = render_rankings(p)

    body = f"""<!doctype html>
<html lang="zh-CN" data-report="close"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="每交易日收盘后自动生成的 A 股收盘复盘：市场状态、指数位置、涨跌宽度、短线情绪、板块资金与估值。">
<meta name="robots" content="noindex">
<title>{escape(date)} 收盘复盘 · mive.top</title>
<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">
<link rel="stylesheet" href="https://mive.top/report-theme.css?v=20261124">
<script src="https://mive.top/report-theme.js?v=20261124"></script>
<style>{CSS}
/* 2026-10-27 全站全审：移动端字号下限（此前静态站手机上还有 8.5–10.5px 文本）+ 宽表横向滚动容器 */
.tw{{overflow-x:auto;-webkit-overflow-scrolling:touch}}
@media (max-width:640px){{
  body,div,span,p,li,td,th,a,small,sub,sup,button,time,.tag,.chip,.pill,.note,.code,.ks{{font-size:max(11px,1em) !important}}
}}
</style></head><body><div class="wrap">
<header>
  <div class="report-nav"><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a></div>
  <div class="eyebrow">MIVE TERMINAL · A-SHARE CLOSE REVIEW</div>
  <h1>{escape(date)} 收盘复盘</h1>
  <div class="meta">业务日 <b>{escape(date)}</b> · 阶段 <b>{escape(str(phase))}</b> · {escape(reason)} · 全站统一红涨绿跌<br>
  生成于 {datetime.now().strftime('%Y-%m-%d %H:%M')} · 每日 15:35 / 18:45 定时收盘定稿快照（盘中与收后实时聚合见工作台「每日复盘」）</div>
</header>

<div class="headline {headline_cls}">{escape(tone)} {escape(trend_txt)}
{'共 ' + str(risk_n) + ' 项信号被触发。' if risk_n else '无风险信号触发。'}</div>
{intraday_html}
{stale_html}

<section class="card"><h2>市场状态</h2>
<div class="kpis">
  <div class="kpi"><div class="kl">上涨 / 下跌 / 平</div>
    <div class="kv" style="font-size:17px;white-space:nowrap"><span class="up">{b['up']}</span> / <span class="down">{b['down']}</span> / <span class="flat">{b['flat']}</span></div>
    <div class="ks">上涨占比 {fmt(b['ratio'],1)}% · 共 {b['total']} 只</div></div>
  <div class="kpi"><div class="kl">两市成交额</div>
    <div class="kv">{amt_html}<span style="font-size:12px;color:var(--muted)"> 亿</span></div>
    <div class="ks">{escape(" · ".join(vol_txt)) if vol_txt else '均线基准缺失'}</div></div>
  <div class="kpi"><div class="kl">涨停 / 跌停</div>
    <div class="kv"><span class="up">{fmt(zt,0)}</span> / <span class="down">{fmt(dt,0)}</span></div>
    <div class="ks">炸板 {fmt(zb,0)} · 封板率 {fmt(seal,1)}%</div></div>
  <div class="kpi"><div class="kl">连板高度</div>
    <div class="kv">{fmt(max_boards,0)}<span style="font-size:12px;color:var(--muted)"> 板</span></div>
    <div class="ks">2 板及以上 {n2plus} 只 · 首板 {fmt(first_board,0)} 只</div></div>
  <div class="kpi"><div class="kl">两融余额{(' · ' + mg['date'][5:]) if mg['date'] else ''}</div>
    <div class="kv">{fmt((mg['balance'] or 0)/1e8 if mg['balance'] else None,0)}<span style="font-size:12px;color:var(--muted)"> 亿</span></div>
    <div class="ks">5 日融资净买入 {fmt(mg_net5)} 亿 · 单日 {fmt(mg_last)} 亿</div></div>
  <div class="kpi"><div class="kl">沪深300 估值</div>
    <div class="kv">{fmt(val['pe'],2)}<span style="font-size:12px;color:var(--muted)"> 倍</span></div>
    <div class="ks">10 年分位 {fmt((val['pe_pct'] or 0)*100 if val['pe_pct'] is not None else None,1)}% · 股息率 {fmt(val['dy'],2)}%</div></div>
</div></section>

<section class="card"><h2>指数与位置</h2>
<div class="tw"><table><thead><tr><th>指数</th><th class="num">收盘</th><th class="num">当日</th>
<th class="num">20 日</th><th class="num">60 日</th><th class="num">年初至今</th>
<th class="num">距一年高点</th><th class="num">MA20</th><th>均线位置</th></tr></thead>
<tbody>{''.join(idx_rows)}</tbody></table></div>
<p class="note">均线为收盘价均线（MA20 / MA60 / MA250）；「距一年高点」= 最新收盘 ÷ 250 日最高收盘 − 1。
{escape(f'站上 20 日线 {a20}/{n20} · 60 日线 {a60}/{n60} · 250 日线 {a250}/{n250}。')}</p></section>

<section class="card"><h2>市场宽度</h2>
<div class="kpis">
  <div class="kpi"><div class="kl">涨跌面定性</div><div class="kv">{breadth_label(b['ratio'])}</div>
    <div class="ks">规则：&lt;30 冰点 / 30–45 偏弱 / 45–55 中性 / 55–70 偏强 / &gt;70 普涨</div></div>
  <div class="kpi"><div class="kl">涨停热度</div><div class="kv">{heat_label(zt, max_boards)}</div>
    <div class="ks">规则：&lt;20 冰点 / 20–39 普通 / 40–69 活跃 / ≥70 亢奋</div></div>
  <div class="kpi"><div class="kl">封板率</div><div class="kv">{fmt(seal,1)}%</div>
    <div class="ks">涨停 ÷（涨停 + 炸板）· 触及涨停 {fmt(touched,0)} 家</div></div>
</div>
<div class="grid2" style="margin-top:14px">
  <div><div class="kl" style="margin-bottom:6px">涨停梯队（按连板数）</div>
    <ul class="plain">{zt_rows or '<li class="nm">无数据</li>'}</ul></div>
  <div><div class="kl" style="margin-bottom:6px">触发信号</div>
    <ul class="plain">{''.join(f'<li><span class="n">·</span><span class="nm">{escape(n)}</span><span class="{("up" if lv=="bad" else "flat")}">{escape(v)}</span></li>' for lv,n,v,c in signals) or '<li class="nm">无</li>'}</ul></div>
</div></section>

{sentiment_html}

<section class="card"><h2>板块与资金</h2>
<div class="grid2">
  <div><div class="kl" style="margin-bottom:6px">行业主力净流入前 5</div>
    <div class="tw"><table><thead><tr><th>板块</th><th class="num">主力净额</th><th class="num">涨跌幅</th></tr></thead>
    <tbody>{sec_rows_top or '<tr><td>无数据</td><td></td><td></td></tr>'}</tbody></table></div></div>
  <div><div class="kl" style="margin-bottom:6px">行业主力净流出前 5</div>
    <div class="tw"><table><thead><tr><th>板块</th><th class="num">主力净额</th><th class="num">涨跌幅</th></tr></thead>
    <tbody>{sec_rows_bot or '<tr><td>无数据</td><td></td><td></td></tr>'}</tbody></table></div></div>
</div>
<div class="grid2" style="margin-top:16px">
  <div><div class="kl" style="margin-bottom:6px">个股主力净流入前 10</div>
    <ul class="plain">{stk_rows or '<li class="nm">无数据</li>'}</ul></div>
  <div><div class="kl" style="margin-bottom:6px">{escape(dragon_title)}（共 {len(dr)} 条，合计 {fmt(dr_total)} 亿）</div>
    <ul class="plain">{dr_rows or '<li class="nm">当日榜单未发布或无数据</li>'}</ul></div>
</div>
<p class="note">行业主力净额与个股主力净流入不是同一套算法，不能相加；龙虎榜同一只股票因多条上榜理由会重复出现，净额不合计。</p></section>

{ranking_html}

<section class="card"><h2>估值与股债</h2>
<div class="kpis">
  <div class="kpi"><div class="kl">市盈率 TTM</div><div class="kv">{fmt(val['pe'],2)}</div>
    <div class="ks">近十年分位 {fmt((val['pe_pct'] or 0)*100 if val['pe_pct'] is not None else None,1)}%</div></div>
  <div class="kpi"><div class="kl">市净率</div><div class="kv">{fmt(val['pb'],2)}</div>
    <div class="ks">近十年分位 {fmt((val['pb_pct'] or 0)*100 if val['pb_pct'] is not None else None,1)}%</div></div>
  <div class="kpi"><div class="kl">股息率</div><div class="kv">{fmt(val['dy'],2)}%</div>
    <div class="ks">ROE {fmt(val['roe'],2)}%</div></div>
  <div class="kpi"><div class="kl">10 年国债</div><div class="kv">{fmt(y10,2)}%</div>
    <div class="ks">中债国债收益率曲线</div></div>
</div>
<p class="note">{escape(spreads)}只是两组收益率的差，不是估值高低的判断。口径：沪深300 用蛋卷基金，国债用中债。</p></section>

<section class="card"><h2>数据质量</h2>
<div class="q">本次共 {len(p.blocks)} 个数据块，{ok_n} 个正常。生成于 {datetime.now().strftime('%H:%M')}，
业务日 {escape(date)}，会话阶段 {escape(str(phase))}。</div>
<ul class="plain" style="margin-top:8px">{q_html}</ul>
<p class="note">缺失或部分取到的块不参与结论推导；本页所有数字来自当次取数，未做补零。</p></section>

<footer>
本页由服务器定时任务生成，纯规则计算，不构成投资建议。<br>
数据来源：Mive Terminal 编排器 /page/review（腾讯、东方财富、同花顺、新浪、蛋卷基金、中债等公开接口）。
按收盘口径统计；涨跌分布含沪深京 A 股，成交额为沪深两市合计。
</footer>
</div></body></html>"""
    return body


WEEKDAY_CN = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


def _weekday(d: str) -> str:
    try:
        return WEEKDAY_CN[datetime.strptime(d, "%Y-%m-%d").weekday()]
    except Exception:
        return ""


def _amt_text(v) -> str:
    """成交额口径：入参是元（与 /page/review 一致），大于 1 万亿才进位。"""
    if not isinstance(v, (int, float)) or isinstance(v, bool) or v <= 0:
        return "—"
    if v >= 1e12:
        return f"{v / 1e12:,.2f} 万亿"
    if v >= 1e8:
        return f"{v / 1e8:,.0f} 亿"
    return f"{v:,.0f}"


def _yi_text(v, digits=0, suffix=" 亿") -> str:
    """元 → 亿元。"""
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return "—"
    return f"{v / 1e8:,.{digits}f}{suffix}"


def _num_text(v, digits=0, suffix="") -> str:
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return "—"
    return f"{v:,.{digits}f}{suffix}"


def _int_text(v) -> str:
    """家数这类计数不加千分位，窄卡片里放得下。"""
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return "—"
    return f"{v:.0f}"


def _chg_html(v, digits=2) -> str:
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return '<span class="flat">—</span>'
    return f'<span class="{cls_of(v)}">{v:+.{digits}f}%</span>'


def _idx_chg(m: dict, code: str):
    for i in m.get("indices") or []:
        if i.get("code") == code:
            return i.get("chg")
    return None


def drop_stale_compressed(path: Path) -> None:
    # nginx 的 gzip_static/brotli_static 会优先发 .gz/.br；写出新文件后
    # 必须删除旧预压缩件，否则页面已更新、访客仍拿到旧内容。
    for suffix in (".gz", ".br"):
        stale = Path(str(path) + suffix)
        try:
            if stale.is_file():
                stale.unlink()
        except OSError:
            pass


def write_index(out_dir: Path, date: str) -> None:
    """最新一份 + 归档表。

    指标来自各自的 {业务日}.json（生成时写入 metrics）。旧文件没有 metrics 时
    对应单元格显示 — 而不是补零，避免把「没记」显示成「是 0」。
    """
    days = sorted([f.stem for f in out_dir.glob("*.json")
                   if re.match(r"^\d{4}-\d{2}-\d{2}$", f.stem)], reverse=True)
    snap: dict[str, dict] = {}
    for d in days:
        try:
            raw = json.loads((out_dir / f"{d}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(raw.get("metrics"), dict):
            snap[d] = raw["metrics"]
    pages = {f.stem for f in out_dir.glob("*.html")
             if f.name not in ("index.html", "latest.html")
             and re.match(r"^\d{4}-\d{2}-\d{2}$", f.stem)}
    all_days = sorted(set(days) | pages, reverse=True)
    latest = all_days[0] if all_days else None
    m = snap.get(latest or "", {})
    n_days = len(all_days)

    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    parts = [
        "<!doctype html>", '<html lang="zh-CN" data-report="close"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<meta name="description" content="每交易日收盘后自动生成的 A 股收盘复盘：市场状态、指数位置、涨跌宽度、短线情绪、板块资金与估值。">',
        '<meta name="robots" content="noindex">',
        "<title>收盘复盘 · mive.top</title>",
        '<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">',
        '<link rel="stylesheet" href="https://mive.top/report-theme.css?v=20261124">',
        '<script src="https://mive.top/report-theme.js?v=20261124"></script>',
        f"<style>{CSS}</style></head><body><div class=\"wrap\">",
        '<header><div class="report-nav"><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a></div>',
        '<div class="eyebrow">MIVE TERMINAL · A-SHARE CLOSE REVIEW</div>',
        '<div class="hrow"><h1>收盘复盘</h1>',
        f'<div class="meta">收录 <b>{n_days}</b> 个交易日 · 最近生成 <b>{escape(now)}</b></div></div>',
        '<div class="meta">每日 15:35 / 18:45 定时收盘定稿快照 · 全站统一红涨绿跌（盘中与收后实时聚合见工作台「每日复盘」）· 纯规则计算，不调用模型</div></header>',
    ]

    if not latest:
        parts.append('<section class="card"><p class="note" style="margin:0">'
                     "还没有报告。首个交易日的收盘复盘生成后会出现在这里。</p></section>")
    else:
        tone_cls = "bad" if any(s.get("tone") == "bad" for s in (m.get("signals") or [])) else (
            "warn" if len(m.get("signals") or []) >= 3 else "")
        kpi = [
            f'<div class="kpi"><div class="kl">涨跌家数 · {_int_text(m.get("total"))} 只</div>'
            f'<div class="kv" style="font-size:16px;white-space:nowrap">'
            f'<span class="up">{_int_text(m.get("up"))}</span> / '
            f'<span class="down">{_int_text(m.get("down"))}</span> / '
            f'<span class="flat">{_int_text(m.get("flat"))}</span></div>'
            f'<div class="ks">上涨占比 {_num_text(m.get("ratio"), 1, "%")}'
            f' · {escape(str(m.get("breadth") or "缺失"))}</div></div>',
            f'<div class="kpi"><div class="kl">两市成交额</div>'
            f'<div class="kv">{_amt_text(m.get("amount"))}</div>'
            f'<div class="ks">量能 {_num_text(m.get("vol20"), 2, "×20 日均")}</div></div>',
            f'<div class="kpi"><div class="kl">涨停 / 跌停</div>'
            f'<div class="kv"><span class="up">{_num_text(m.get("zt"))}</span> / '
            f'<span class="down">{_num_text(m.get("dt"))}</span></div>'
            f'<div class="ks">炸板 {_num_text(m.get("zb"))} · 封板率 {_num_text(m.get("seal"), 1, "%")}</div></div>',
            f'<div class="kpi"><div class="kl">连板高度</div>'
            f'<div class="kv">{_num_text(m.get("max_boards"))}'
            f'<span style="font-size:12px;color:var(--muted)"> 板</span></div>'
            f'<div class="ks">2 板及以上 {_num_text(m.get("n2plus"))} 只</div></div>',
            f'<div class="kpi"><div class="kl">沪深300 估值</div>'
            f'<div class="kv">{_num_text(m.get("pe"), 2)}'
            f'<span style="font-size:12px;color:var(--muted)"> 倍</span></div>'
            f'<div class="ks">PE 近十年分位 '
            f'{_num_text((m.get("pe_pct") or 0) * 100 if m.get("pe_pct") is not None else None, 1, "%")}</div></div>',
            f'<div class="kpi"><div class="kl">两融余额</div>'
            f'<div class="kv">{_num_text((m.get("margin") or 0) / 1e8 if m.get("margin") else None)}'
            f'<span style="font-size:12px;color:var(--muted)"> 亿</span></div>'
            f'<div class="ks">5 日净买入 {_yi_text(m.get("margin_net5"))}</div></div>',
        ]
        idx_cells = "".join(
            f'<div class="idxcell"><div class="nm2" title="{escape(i.get("name") or "")}">'
            f'{escape(i.get("name") or "")}</div>'
            f'<div class="vv">{_chg_html(i.get("chg"))}</div></div>'
            for i in (m.get("indices") or [])
        )
        sigs = m.get("signals") or []
        sig_html = "".join(
            f'<li><span class="dot {escape(s.get("tone") or "")}"></span>'
            f'<span class="sb"><span class="sl">{escape(s.get("label") or "")}</span>'
            f'<span class="sv">{escape(s.get("value") or "")}</span>'
            f'<span class="sn">{escape(s.get("note") or "")}</span></span></li>'
            for s in sigs
        ) or '<li><span class="sb none">今天没有触发风险信号。</span></li>'
        degraded = m.get("degraded") or []
        if degraded:
            deg_html = "".join(
                f'<div class="qrow"><span>{escape(x.get("id") or "")}</span>'
                f'<span class="tag b">{escape(x.get("status") or "")}</span></div>'
                for x in degraded[:5]
            )
            deg_sum = f"，{len(degraded)} 个缺失或降级"
        else:
            deg_html = '<div class="qrow"><span>所有数据块都取到了，没有降级项。</span></div>'
            deg_sum = ""

        parts.append(
            f'<section class="card"><div class="lhero">'
            f'<div><div class="kl">最新一份</div>'
            f'<div class="dt"><a href="/close-review/{escape(latest)}.html">{escape(latest)}</a>'
            f'<span class="wd">{escape(_weekday(latest))}</span></div></div>'
            f'<a class="open" href="/close-review/{escape(latest)}.html">打开完整复盘 →</a></div>'
            f'<div class="tone {tone_cls}">{escape(str(m.get("summary") or "这份报告没有留下摘要指标（旧版生成）。"))}</div>'
            f'<div class="kpis">{"".join(kpi)}</div>'
        )
        if idx_cells:
            parts.append(f'<div class="idxstrip">{idx_cells}</div>')
        parts.append(
            f'<div class="cols"><div><p class="subh">触发信号（{len(sigs)}）</p>'
            f'<ul class="sig">{sig_html}</ul></div>'
            f'<div><p class="subh">数据质量</p>'
            f'<div class="qual"><span class="{"ok" if m.get("blocks_ok") == m.get("blocks_total") else "bad"}">'
            f'{_num_text(m.get("blocks_ok"))}/{_num_text(m.get("blocks_total"))}</span> 个数据块正常'
            f'{deg_sum}</div>'
            f'<div class="qlist">{deg_html}</div></div></div></section>'
        )

    if all_days:
        rows = []
        for d in all_days[:60]:
            md = snap.get(d, {})
            badge = '<span class="now">最新</span>' if d == latest else ""
            date_cell = (f'<td><a href="/close-review/{escape(d)}.html">{escape(d)}</a>'
                         f'<span style="color:var(--faint);font-size:11px"> {escape(_weekday(d))}</span>'
                         f'{badge}</td>')
            if not md:
                rows.append(date_cell + '<td class="flat">—</td>' + '<td class="num flat">—</td>' * 7
                            + "</tr>")
                continue
            rows.append(
                '<tr>' + date_cell +
                f'<td>{_num_text(md.get("ratio"), 1, "%")} '
                f'<span class="tag">{escape(str(md.get("breadth") or "—"))}</span></td>'
                f'<td class="num">{_amt_text(md.get("amount"))}</td>'
                f'<td class="num"><span class="up">{_num_text(md.get("zt"))}</span> / '
                f'<span class="down">{_num_text(md.get("dt"))}</span></td>'
                f'<td class="num">{_num_text(md.get("max_boards"), 0, " 板")}</td>'
                f'<td class="num">{_num_text(md.get("seal"), 1, "%")}</td>'
                f'<td class="num">{_chg_html(_idx_chg(md, "000001"))}</td>'
                f'<td class="num">{_chg_html(_idx_chg(md, "000300"))}</td>'
                f'<td class="num">{_num_text(md.get("blocks_ok"))}/{_num_text(md.get("blocks_total"))}</td></tr>'
            )
        parts.append(
            '<section class="card"><h2>归档</h2><div class="arc" tabindex="0" role="region" aria-label="收盘复盘历史归档表"><div class="tw"><table><thead><tr>'
            '<th>日期</th><th>涨跌面</th><th class="num">成交额</th><th class="num">涨停 / 跌停</th>'
            '<th class="num">连板</th><th class="num">封板率</th><th class="num">上证</th>'
            '<th class="num">沪深300</th><th class="num">数据块</th></tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div></div>'
            '<p class="arc-hint">左右滑动看全部列 →</p>'
            '<p class="note">涨跌面 = 上涨家数 ÷（上涨 + 下跌），括号内是按固定阈值给出的定性；'
            '成交额为沪深两市合计；封板率 = 涨停 ÷（涨停 + 炸板）；上证 / 沪深300 为当日涨跌幅。'
            '「数据块」是当日取到并参与计算的数据块数，缺的块不参与结论。</p></section>'
        )

    parts.append(
        f'<footer>本页不构成投资建议。数字来自当次采集，缺失标注为缺失而非 0。<br>'
        f'由服务器规则引擎自动生成 · 最近更新 {escape(now)}</footer>'
        "</div></body></html>"
    )

    index_path = out_dir / "index.html"
    index_path.write_text("\n".join(parts), encoding="utf-8")
    drop_stale_compressed(index_path)
    if latest:
        latest_path = out_dir / "latest.html"
        latest_path.write_bytes((out_dir / f"{latest}.html").read_bytes())
        drop_stale_compressed(latest_path)
        meta_path = out_dir / "latest.meta.json"
        meta_payload = {
            "date": latest,
            "file": f"{latest}.html",
            "generated_at": datetime.now().isoformat(),
            "total_days": n_days,
            "up": m.get("up"),
            "down": m.get("down"),
            "flat": m.get("flat"),
            "ratio": m.get("ratio"),
            "breadth": m.get("breadth"),
            "amount": m.get("amount"),
            "zt": m.get("zt"),
            "dt": m.get("dt"),
            "seal": m.get("seal"),
            "max_boards": m.get("max_boards"),
            "indices": m.get("indices"),
            "summary": m.get("summary"),
            "signals_count": len(m.get("signals") or []),
            "blocks_ok": m.get("blocks_ok"),
            "blocks_total": m.get("blocks_total"),
        }
        meta_path.write_text(json.dumps(meta_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        drop_stale_compressed(meta_path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="盘中/非交易日也生成")
    ap.add_argument("--out", default=str(OUT_DIR))
    args = ap.parse_args()

    try:
        raw = fetch()
    except Exception as e:
        print(f"[close-review] 取数失败: {type(e).__name__}: {e}", file=sys.stderr)
        return 1

    p = Payload(raw)
    ctx = p.ctx
    date = ctx.get("review_date")
    phase = ctx.get("session_phase")
    if not date:
        print("[close-review] 没有业务日，退出", file=sys.stderr)
        return 1
    if phase == "trading" and not args.force:
        print(f"[close-review] {date} 仍在盘中，跳过（收盘后再跑）")
        return 0

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    html = render(p)
    date_html = out_dir / f"{date}.html"
    date_html.write_text(html, encoding="utf-8")
    drop_stale_compressed(date_html)
    date_json = out_dir / f"{date}.json"
    date_json.write_text(
        json.dumps({"context": ctx, "generated_at": datetime.now().isoformat(),
                    "metrics": p.metrics()},
                   ensure_ascii=False), encoding="utf-8")
    drop_stale_compressed(date_json)
    write_index(out_dir, date)
    print(f"[close-review] {date} 已生成 -> {out_dir / (date + '.html')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
