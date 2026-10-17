"""A 股产业信号(第 23 层)映射:全市场统计 / 板块读数 → 证据。

口径:
  - 全市场统计(预喜率 / 披露进度 / 同比中位)与板块读数 = **全市场证据**:symbol="MARKET" / market="CN",
    对象放 record_key(预公告是"A股",板块是 BOARD_CODE)—— 板块不是个股,不给它编股票代码。
  - 榜单里的公司 = **单标的证据**:market 按代码判(SH/SZ/BJ)、symbol=6 位代码(与个股类端点同一套约定)。
  - 🔴 预喜率必须与**披露进度**(公司数 + 首末公告日)同段出现:预告是进行时,单独一个百分比会被当成结论。
  - 护栏句原样进 note;分位不可用的板块在 note 里写清原因,并把整个信封降为 partial。
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import norm_ticker  # noqa: E402
from sources.mappers import ev, out  # noqa: E402


def _market_of(code: str) -> tuple[str, str]:
    """6 位代码 → (代码, SH/SZ/BJ)。解析不出就抛(不猜市场)。"""
    return norm_ticker(code, stock_only=True)


def _yi(v: float | None) -> str:
    return "—" if v is None else f"{v / 1e8:.2f}亿元"


def cn_preannounce_stats_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    period = str(result.get("period") or today)
    st = result.get("stats") or {}
    notes = list(result.get("notes") or [])
    evs, missing = [], []

    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    progress = (f"已披露 {st.get('companies')} 家(库内 {st.get('rows_raw')} 条记录,按公司去重丢弃 {st.get('dedup_dropped')} 条),"
                f"公告日 {st.get('notice_first')}~{st.get('notice_last')}")
    if st.get("companies"):
        evs.append(ev(mctx, "cn_preannounce_companies", st["companies"], "家", period, currency="n/a", as_of=today,
                      record_key="A股", note=f"报告期 {period} 的业绩预告披露进度:{progress};{guard}"))
    else:
        missing.append("披露家数为 0(该报告期还没有预告记录?)")

    if st.get("prehappy_pct") is not None:
        dist = "、".join(f"{k} {v} 家" for k, v in (st.get("by_type") or {}).items())
        evs.append(ev(mctx, "cn_preannounce_prehappy_pct", st["prehappy_pct"], "%", period, currency="n/a", as_of=today,
                      record_key="A股",
                      note=f"预喜率 = (预增+略增+续盈+扭亏)/已披露 {st['companies']} 家;类型分布:{dist};"
                           f"减亏(仍亏损)另计 {st.get('turnaround_loss')} 家,不确定 {st.get('neutral')} 家;{progress};{guard}"))
    else:
        missing.append("预喜率算不出(披露家数为 0)")

    if st.get("amp_median") is not None:
        evs.append(ev(mctx, "cn_preannounce_amp_median_pct", st["amp_median"], "%", period, currency="n/a", as_of=today,
                      record_key="A股",
                      note=f"净利润同比变动**下限**的中位数(区间下限口径,不是实际值);样本 {st.get('amp_n')} 家,"
                           f"四分位 {st.get('amp_p25')}% / {st.get('amp_p75')}%;{guard}"))
    else:
        missing.append("同比变动中位数算不出(有效样本不足)")

    for band, rows in (("增幅居前", result.get("top") or []), ("降幅居前", result.get("bottom") or [])):
        for r in rows:
            try:
                code, market = _market_of(str(r.get("code") or ""))
            except ValueError:
                missing.append(f"{r.get('code')}: {r.get('name')} 代码解析不出,榜单该项未发证据")
                continue
            cctx = {**ctx, "symbol": code, "market": market}
            evs.append(ev(cctx, "cn_preannounce_amp_pct", r.get("amp_lower"), "%", period, currency="n/a", as_of=today,
                          record_key=code,
                          note=f"{r.get('name')}({code})业绩预告 {r.get('type')}({band});口径={r.get('finance')};"
                               f"净利润区间 {_yi(r.get('amt_lower'))}~{_yi(r.get('amt_upper'))},"
                               f"同比 {r.get('amp_lower')}%~{r.get('amp_upper')}%;公告日 {r.get('notice')};{guard}"))

    errors = list(result.get("errors") or [])
    deg = []
    if errors:
        deg.append("部分失败:" + "; ".join(str(e) for e in errors)[:200])
    if notes:
        deg.append(";".join(notes)[:200])
    if missing:
        deg.append("缺项:" + "; ".join(missing)[:200])
    status = "ok" if evs and not deg else ("partial" if evs else "failed")
    return out(evs, extra={"source": result.get("source"), "period": period, "periods_asked": result.get("periods_asked"),
                           "stats": st, "top": result.get("top") or [], "bottom": result.get("bottom") or [],
                           "notes": notes, "errors": errors, "missing": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)


def cn_industry_valuation_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    snap = str(result.get("snapshot_date") or today)
    evs, missing = [], []
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    for it in result.get("items") or []:
        name = it.get("name") or it.get("code")
        base = (f"东财板块「{name}」({it.get('code')})整体法估值;成分 {it.get('companies')} 家,"
                f"其中亏损 {it.get('loss_count')} 家({it.get('loss_pct')}%)")
        if it.get("pe_ttm") is not None:
            evs.append(ev(mctx, "cn_board_pe_ttm", it["pe_ttm"], "倍", snap, currency="n/a", as_of=today,
                          record_key=it["code"],
                          note=f"{base};PE(TTM,整体法){it['pe_ttm']} 倍(一个月前 {it.get('pe_1m')} / 一年前 {it.get('pe_1y')});"
                               f"PB(MRQ) {it.get('pb_mrq')};🔴 亏损家数多时 PE 会被抬高,必须与亏损家数同看;"
                               f"三个时点是**对比不是分位**;{guard}"))
        else:
            missing.append(f"{name}:当期 PE 缺失")
        if it.get("pe_chg_1y_pct") is not None:
            evs.append(ev(mctx, "cn_board_pe_chg_1y_pct", it["pe_chg_1y_pct"], "%", snap, currency="n/a", as_of=today,
                          record_key=it["code"],
                          note=f"{name}:PE(TTM) 一年变化 {it['pe_chg_1y_pct']}%"
                               f"(一年前 {it.get('pe_1y')} 倍 @ {it.get('pe_1y_date')} → 现在 {it.get('pe_ttm')} 倍);"
                               f"🔴 这是**价格与盈利共同作用**的结果,既不是股价涨幅也不是业绩增速;{guard}"))
        else:
            missing.append(f"{name}:一年前 PE 缺失,不算一年变化")
        if it.get("loss_pct") is not None:
            evs.append(ev(mctx, "cn_board_loss_pct", it["loss_pct"], "%", snap, currency="n/a", as_of=today,
                          record_key=it["code"],
                          note=f"{name} 板块盈利面:亏损家数占成分 {it['loss_pct']}%({it.get('loss_count')}/{it.get('companies')});"
                               f"整体法 PE 会因亏损而失真,这张读数给的是「盈利面宽不宽」;{guard}"))
    errors = list(result.get("errors") or [])
    notes = list(result.get("notes") or [])
    deg = []
    if errors:
        deg.append("部分板块失败:" + "; ".join(str(e) for e in errors)[:200])
    if missing:
        deg.append("缺项:" + "; ".join(missing)[:200])
    if notes:
        deg.append("说明:" + "; ".join(notes)[:200])
    status = "ok" if evs and not deg else ("partial" if evs else "failed")
    return out(evs, extra={"source": result.get("source"), "snapshot_date": snap,
                           "boards_total": result.get("boards_total"), "items": result.get("items"),
                           "errors": errors, "notes": notes, "missing": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)
