"""A 股产业背景(第 23 层)映射:中国宏观月报 + 机构调研热度。

口径:
  - 宏观 = **全市场 / 全经济**证据:symbol="MARKET" / market="CN",指标放 record_key(PMI 制造业 / PPI 同比…)。
    period 用**资料期**(统计局那期,如「2026年09月份」),as_of 才是取数日 —— 两者混用会把 9 月的数当 10 月的。
  - 调研:市场级合计(记录 / 公司 / 机构)用 record_key="A股";被调研最多的公司用**单标的证据**
    (market 按代码判 SH/SZ/BJ),记录数是"机构×次数"口径,不是"看好的机构数"。
  - 走势序列放 extra(序列不是证据);缺项进 missing 并把信封降 partial。
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import norm_ticker  # noqa: E402
from sources.mappers import ev, out  # noqa: E402


def cn_macro_dashboard_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    items = {str(i.get("name")): i for i in (result.get("items") or [])}
    evs, missing = [], []
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}

    def period_of(name: str) -> str:
        return str((items.get(name) or {}).get("period") or "")

    pmi = items.get("PMI")
    if pmi and pmi["latest"].get("manufacturing") is not None:
        evs.append(ev(mctx, "cn_pmi_manufacturing", pmi["latest"]["manufacturing"], "点", period_of("PMI"),
                      currency="n/a", as_of=today, record_key="PMI_MFG",
                      note=f"制造业 PMI({period_of('PMI')}),50 = 荣枯线(>50 扩张 / <50 收缩);"
                           f"非制造业 {pmi['latest'].get('non_manufacturing')};国家统计局口径(经东财转发);{guard}"))
        if pmi["latest"].get("non_manufacturing") is not None:
            evs.append(ev(mctx, "cn_pmi_non_manufacturing", pmi["latest"]["non_manufacturing"], "点", period_of("PMI"),
                          currency="n/a", as_of=today, record_key="PMI_NMFG",
                          note=f"非制造业 PMI({period_of('PMI')}),50 = 荣枯线;国家统计局口径;{guard}"))
    else:
        missing.append("PMI 缺失")

    for name, field, label in (("PPI", "yoy_pct", "cn_ppi_yoy_pct"), ("CPI", "yoy_pct", "cn_cpi_yoy_pct")):
        it = items.get(name)
        v = (it or {}).get("latest", {}).get(field)
        if v is not None:
            extra = ""
            if name == "CPI":
                extra = f"环比 {(it['latest'].get('mom_pct'))}%;"
            evs.append(ev(mctx, label, v, "%", period_of(name), currency="n/a", as_of=today, record_key=name,
                          note=f"{name} 同比({period_of(name)});{extra}国家统计局口径(经东财转发);{guard}"))
        else:
            missing.append(f"{name} 缺失")

    gdp = items.get("GDP")
    v = (gdp or {}).get("latest", {}).get("yoy_pct")
    if v is not None:
        evs.append(ev(mctx, "cn_gdp_yoy_pct", v, "%", period_of("GDP"), currency="n/a", as_of=today, record_key="GDP",
                      note=f"GDP **累计**同比({period_of('GDP')});二产 {gdp['latest'].get('industry_yoy_pct')}% / "
                           f"三产 {gdp['latest'].get('service_yoy_pct')}%;国家统计局口径;{guard}"))
    else:
        missing.append("GDP 缺失")

    errors = list(result.get("errors") or [])
    deg = []
    if errors:
        deg.append("部分表失败:" + "; ".join(str(e) for e in errors)[:200])
    if missing:
        deg.append("缺项:" + "; ".join(missing)[:160])
    status = "ok" if evs and not deg else ("partial" if evs else "failed")
    return out(evs, extra={"source": result.get("source"), "items": result.get("items"),
                           "errors": errors, "missing": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)


def cn_institution_survey_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    start = str(result.get("window_start") or "")
    cov = (f"窗口 {start}~{today}（近 {result.get('window_days')} 天）;已取 {result.get('pages')} 页 / "
           f"{result.get('records')} 条记录" + (";⚠️ 记录超页数上限,**合计与榜单只覆盖已取到的部分**" if result.get("truncated") else ""))
    evs, missing = [], []
    mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
    records = result.get("records")
    if records:
        evs.append(ev(mctx, "cn_survey_records", records, "条", today, currency="n/a", as_of=today, record_key="A股",
                      note=f"机构调研记录数(一条 = 一家机构 × 一家公司 × 一次);{cov};{guard}"))
        evs.append(ev(mctx, "cn_survey_companies", result.get("companies"), "家", today, currency="n/a", as_of=today,
                      record_key="A股", note=f"被调研公司数(窗口内);{cov};{guard}"))
        evs.append(ev(mctx, "cn_survey_orgs", result.get("orgs"), "家", today, currency="n/a", as_of=today,
                      record_key="A股", note=f"去重机构数(按机构名去重);{cov};{guard}"))
    else:
        missing.append("窗口内没有调研记录")

    for t in result.get("top") or []:
        code = str(t.get("code") or "")
        try:
            sym, market = norm_ticker(code, stock_only=True)
        except ValueError:
            missing.append(f"{code}({t.get('name')}): 代码解析不出,榜单该项未发证据")
            continue
        cctx = {**ctx, "symbol": sym, "market": market}
        evs.append(ev(cctx, "cn_survey_records_by_company", t.get("records"), "条", today, currency="n/a",
                      as_of=today, record_key=sym,
                      note=f"{t.get('name')}({code})在窗口内被调研 {t.get('records')} 条、涉及 {t.get('orgs')} 家机构"
                           f"({t.get('first')}~{t.get('last')});**机构条数不是看好程度**;{cov};{guard}"))

    errors = list(result.get("errors") or [])
    deg = []
    if errors:
        deg.append(";".join(str(e) for e in errors)[:200])
    if missing:
        deg.append("缺项:" + "; ".join(missing)[:160])
    status = "ok" if evs and not deg else ("partial" if evs else "failed")
    return out(evs, extra={"source": result.get("source"), "window_start": start, "window_days": result.get("window_days"),
                           "records": records, "companies": result.get("companies"), "orgs": result.get("orgs"),
                           "truncated": result.get("truncated"), "top": result.get("top") or [],
                           "errors": errors, "missing": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)
