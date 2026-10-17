"""产业链期货(第 23 层 A股产业)映射:每个品种四条证据 —— 主力收盘 / 基差率 / 注册仓单 / 净持仓。

口径:
  - 期货是全市场定价 → 一律 symbol="MARKET" / market="CN",品种放 record_key(与大宗温度计同一规矩)。
  - 单位写死在字段语义里:价格=元/吨(端点给的就是合约交易单位)、仓单=吨、持仓=手、基差率=%。
  - 现货基准地、仓单日变化与 30 日变化、多空两侧,全部写进 note —— 缺一个读者就会自己脑补口径。
  - 分位 / 同比这类端点没有的东西**不发**;缺的读数进 missing 并把信封降 partial。
"""
from __future__ import annotations

from sources.mappers import ev, out


def _yi(v: float | None) -> str:
    return "—" if v is None else f"{v / 1e8:.2f}亿元"


def cn_futures_chain_map(result: dict, ctx: dict) -> dict:
    result = result or {}
    today = str(result.get("today") or "")
    guard = str(result.get("guard") or "")
    trade_date = str(result.get("trade_date") or today)
    evs, missing = [], []
    for it in result.get("items") or []:
        mctx = {**ctx, "symbol": "MARKET", "market": "CN"}
        code, name, use = it.get("code"), it.get("name") or it.get("code"), it.get("use") or ""
        base = f"{name}({code},{it.get('thscode')});产业链位置:{use}"
        per = str(it.get("receipt_date") or trade_date)

        if it.get("main_close") is not None:
            evs.append(ev(mctx, "cn_futures_main_close", it["main_close"], "元/吨", trade_date, currency="CNY",
                          as_of=today, record_key=code, raw_ref=it.get("raw_ref"),
                          note=f"{base};主力合约收盘(当日 {it.get('change_pct')}%),20 日均价 {it.get('twenty_day_avg_price')};"
                               f"成交量 {it.get('volume')}(变化 {it.get('volume_change')});{guard}"))
        else:
            missing.append(f"{name}:主力收盘缺失")

        if it.get("basis_rate") is not None:
            diff = it.get("basis_rate_vs_history")
            diff_txt = (f"⚠️ 走势图(单一现货基准序列)末点与表内基差率差 {diff} 个百分点 —— 两者现货基准地区不同源,"
                        f"分别看、别当一个读数; " if isinstance(diff, (int, float)) and abs(diff) > 0.5 else "")
            evs.append(ev(mctx, "cn_futures_basis_rate", it["basis_rate"], "%", trade_date, currency="n/a",
                          as_of=today, record_key=code,
                          note=f"{base};基差率 {it['basis_rate']}%(基差 {it.get('basis')} 元/吨 = 现货 {it.get('spot_price')}"
                               f" − 主力收盘);现货基准:{it.get('spot_site')}({it.get('spot_date')});"
                               f"正=现货升水(期货贴水);现货是多地区基准,其它地区见 extra.basis_sites;{diff_txt}{guard}"))
        else:
            hint = it.get("basis_error") or "该品种没有现货基准(或本次未取到)"
            missing.append(f"{name}:基差不可用({hint})")

        if it.get("receipt_amount") is not None:
            evs.append(ev(mctx, "cn_futures_warehouse_receipt", it["receipt_amount"], "吨", per, currency="n/a",
                          as_of=today, record_key=code, raw_ref=it.get("raw_ref"),
                          note=f"{base};交易所**注册仓单** {it['receipt_amount']} 吨(日变化 {it.get('receipt_change')},"
                               f"近 {it.get('receipt_span_days')} 天变化 {it.get('receipt_change_span')},共 {it.get('receipt_points')} 个数据点);"
                               f"🔴 这是可交割库存,不是社会库存 / 厂库总量;{guard}"))
        else:
            missing.append(f"{name}:注册仓单缺失")

        if it.get("net_position") is not None:
            tl = it.get("seat_top_long") or []
            ts = it.get("seat_top_short") or []
            seat = (";席位净多前 3:" + " / ".join(f"{x['company']} {x['net']:+d}" for x in tl)
                    + ";席位净空前 3:" + " / ".join(f"{x['company']} {x['net']:+d}" for x in ts)) if (tl or ts) else ""
            evs.append(ev(mctx, "cn_futures_net_position", it["net_position"], "手", trade_date, currency="n/a",
                          as_of=today, record_key=code,
                          note=f"{base};净持仓(多 {it.get('long_position')} − 空 {it.get('short_position')})"
                               f"变化 {it.get('net_position_change')};当日资金流 {_yi(it.get('capital_flow'))}{seat};"
                               f"🔴 多空两侧不等 ⇒ **不是全市场持仓总量**;席位是**期货公司会员口径**,只看结构不看绝对值比较;{guard}"))
        else:
            missing.append(f"{name}:持仓缺失")

    errors = list(result.get("errors") or [])
    notes = list(result.get("notes") or [])
    deg = []
    if errors:
        deg.append("部分品种失败:" + "; ".join(str(e) for e in errors)[:200])
    if missing:
        deg.append("缺项:" + "; ".join(missing)[:200])
    # 🔴 说明(如「今天持仓还没出来,已用最近交易日」)**不进 deg**:它是口径披露,不是降级 ——
    #    盘前看这个端点必然落在午夜前的交易日,算成 partial 会让状态区常年挂着「部分失败」的假象。
    #    这类说明留在 extra.notes 里(页面在表格下方原样显示)。
    status = "ok" if evs and not deg else ("partial" if evs else "failed")
    return out(evs, extra={"source": result.get("source"), "trade_date": trade_date,
                           "items": result.get("items"), "chains": result.get("chains") or [],
                           "errors": errors, "notes": notes, "missing": missing, "guard": guard},
               missing=missing, status=status, degraded=";".join(deg) if deg else None)
