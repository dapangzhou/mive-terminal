"""集装箱运价指数(第 13 层产业温度计的出口维度)映射:每个指数一条当期读数 + 一条对上一期的涨跌。

口径:
  - 运价指数是**全市场证据**(不是某家公司的运费收入)→ symbol="MARKET" / market="CN" / record_key=指数代码。
  - 单位是「点」不是钱 → currency=n/a;period = 官方给的发布日(mdate),不是取数日。
  - 涨跌必须写明**基点日期与真实自然日间隔**:周频(且长假会跳期)下"上期"可能隔 7~10 天,
    只写"环比"会被读成"昨天 vs 今天"。基点缺一天(`lastIndex` 没有该字段)→ 不发涨跌,不补 0。
"""
from __future__ import annotations

from datetime import date

from sources.mappers import ev, out


def _gap_days(a: str, b: str) -> int | None:
    try:
        return (date.fromisoformat(b) - date.fromisoformat(a)).days
    except (TypeError, ValueError):
        return None


def container_freight_index_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    src = str(result.get("source") or "")
    evs, missing = [], []
    for it in result.get("items") or []:
        ictx = {**ctx, "symbol": "MARKET", "market": "CN"}
        per = str(it.get("date") or today)
        gap = _gap_days(str(it.get("prev_date") or ""), per) if it.get("prev_date") else None
        note = (f"{it['label']};{it['cadence']}发布;当期数值来自 {it['index']} 官方接口({src});"
                f"完整口径:{it['key']}=官方指数,不是运价本身,也不是某家公司的收入;{guard}")
        evs.append(ev(ictx, "container_freight_index", it["value"], "点", per, currency="n/a", as_of=today,
                      record_key=it["key"], raw_ref=it.get("raw_ref"), note=note))
        if it.get("chg_pct") is not None:
            if gap is None:
                missing.append(f"{it['key']}:有上期值但基点日期缺失,涨跌只报数值、间隔未知")
            evs.append(ev(ictx, "container_freight_chg_pct", it["chg_pct"], "%", per, currency="n/a", as_of=today,
                          record_key=it["key"], raw_ref=it.get("raw_ref"),
                          note=f"{it['key']} 对上一期({it.get('prev_date') or '基点日期缺失'}"
                               + (f",实际间隔 {gap} 自然日" if gap is not None else "") +
                               f")的涨跌;{it['cadence']}发布,别按日频读;{guard}"))
        else:
            missing.append(f"{it['key']}:上期(基点)值缺失,本次不发涨跌")
    errors = result.get("errors") or []
    deg = []
    if errors:
        deg.append("部分指数失败:" + "; ".join(errors)[:200])
    if missing:
        deg.append("缺基数:" + "; ".join(missing)[:200])
    status = "ok" if evs and not errors and not missing else "partial" if evs else "failed"
    return out(evs, extra={"source": src, "errors": errors, "missing_basis": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)
