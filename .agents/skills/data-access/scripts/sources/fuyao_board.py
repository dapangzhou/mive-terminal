"""打板/竞价的三个官方口径端点(取数 + 映射):连板天梯 / 集合竞价风向标 / 当日异动原因。

为什么单独一个模块:**并行改动的隔离** —— 取数在 `sources/fuyao_pool.py`(客户端)、映射在这里、
注册表用 `mapper_module` 指过来,不必去动大家共用的 `sources/mappers.py`。

口径要点(2026-10-16 实测):
  - 连板天梯:`item` 30 天 × {two_board…seven_over},`seal_nextday` = 次日是否又涨停(最新一天为 null)。
    ⚠️ 官方文档说"每个板位最多 4 只",但**实测不是**:2026-10-14 的 2 板档返回了 11 只,
    且与我们自己按池子算的分层逐档吻合(2 板 11 / 3 板 1 / 4 板 3)⇒ 家数按实际返回用,`window.board_caps` 不要当上限读;
  - 竞价基准:`?date=YYYY-MM-DD` 支持历史;该日竞价还没出时 item 为空(不是报错);
  - 异动原因:**只有当日**(没有日期入参),盘前/非交易时段为空 ⇒ 复盘页的题材走涨停池的 limit_up_reason。
"""
from __future__ import annotations

from typing import Optional

from sources import fuyao, fuyao_pool
from sources.mappers import ev, out

#: 天梯档位 → 中文(与涨停池的档位口径对齐:2 板起,7 板以上合并)
LADDER_BOARDS = (("two_board", "2 板"), ("three_board", "3 板"), ("four_board", "4 板"),
                 ("five_board", "5 板"), ("six_board", "6 板"), ("seven_over", "7 板及以上"))
#: 天梯只放最近这几天的明细(30 天全放会让证据爆掉;要更早的原始文件里有)
LADDER_DAYS = 10


def fuyao_ladder() -> dict:
    """连板天梯(近 30 个交易日):原样返回官方结构(见模块说明)。"""
    return fuyao_pool.limit_up_ladder()


def fuyao_ladder_map(result: dict, ctx: dict) -> dict:
    """天梯 → 逐日逐档证据:家数(记上限,不谎称全量)+ 成员 + 次日晋级率。

    - `board_ladder_count`(只,record_key=`ladder|{date}|{board}`):该档当天几只;note 写"最多 4 只,可能被截断"与成员名;
    - `board_ladder_nextday_rate`(小数,record_key=`ladder_next|{date}|{board}`):该档**次日又涨停**的比例
      (只在有 seal_nextday 的日期上给;最新一天没有次日 ⇒ 不给)。
    """
    dates = [d for d in (result.get("dates") or [])][:LADDER_DAYS]
    by_date = result.get("by_date") or {}
    if not dates or not by_date:
        return out([], status="failed", reason="连板天梯为空(官方没回或结构变了)")
    evs: list = []
    got_any = False
    for date in dates:
        boards = by_date.get(date) or {}
        for key, label in LADDER_BOARDS:
            members = boards.get(key) or []
            if not members:
                continue
            got_any = True
            names = [f"{m.get('name') or m.get('ticker')}" for m in members]
            notes = [f"{label}:{len(names)} 只"]
            notes.append("成员:" + "、".join(names[:8]))
            evs.append(ev(ctx, "board_ladder_count", len(members), "只", date, currency="n/a",
                          record_key=f"ladder|{date}|{key}", note=";".join(notes)))
            flags = [m.get("seal_nextday") for m in members if m.get("seal_nextday") is not None]
            if flags:
                rate = round(sum(1 for f in flags if f) / len(flags), 4)
                evs.append(ev(ctx, "board_ladder_nextday_rate", rate, "小数", date, currency="n/a",
                              record_key=f"ladder_next|{date}|{key}",
                              note=f"{label}:次日又涨停 {sum(1 for f in flags if f)}/{len(flags)}(名单里有次日标记的那几只)"))
    if not got_any:
        return out([], status="failed", reason="连板天梯里没有任何档位数据")
    return out(evs, extra={"dates": dates, "source": "同花顺官方 limit-up-ladder"})


def fuyao_auction(date: Optional[str] = None) -> dict:
    """短线风向标竞价基准(某交易日的竞价快照 + 竞价涨幅):{date, items, asked_date, fallback_date}。

    该日竞价还没出时 **自动退到上一个交易日**并标明(`fallback_date`),页面照实写出来 ——
    盘前看到的"竞价基准"是上一个交易日的,不能当成今天。
    """
    asked = fuyao._fmt(date, "iso") if date else None
    if not asked:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        asked = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d")
    first = fuyao_pool.auction_benchmark(asked)
    if first.get("items"):
        return _merge_auction_snapshot({"asked_date": asked, "date": first.get("date") or asked, "items": first["items"], "fallback_date": None})
    # 竞价还没出:退上一个交易日(从基准自己的日期列表里取,别自己猜日历)
    prev = None
    try:
        dates = fuyao._api_get("/api/a-share/special-data/auction-opportunity-dates", {}, timeout=20)
        cands = [str(d)[:10] for d in ((dates or {}).get("dates") or []) if str(d)[:10] < asked]
        prev = max(cands) if cands else None
    except Exception:  # noqa: BLE001  日期表拿不到就退回一天(仍是"上一个交易日或更早",由页面如实标)
        prev = None
    if not prev:
        return {"asked_date": asked, "date": None, "items": [], "fallback_date": None}
    second = fuyao_pool.auction_benchmark(prev)
    return _merge_auction_snapshot({"asked_date": asked, "date": second.get("date") or prev, "items": second.get("items") or [], "fallback_date": prev})


def _merge_auction_snapshot(result: dict) -> dict:
    """给基准里那几只补**竞价快照**(未匹配量 / 量比 / 竞价额)。拿不到就原样返回 + 说明,不编。"""
    items = result.get("items") or []
    if not items:
        return result
    try:
        snap = fuyao_pool.auction_snapshot([str(it["code"]) for it in items])
    except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:补数失败不影响基准本身
        return {**result, "snapshot_note": f"竞价快照没取到({type(e).__name__}: {str(e)[:60]})"}
    by = {str(x["code"]): x for x in (snap.get("items") or [])}
    merged = []
    for it in items:
        extra = by.get(str(it["code"])) or {}
        merged.append({**it, "unmatched": extra.get("auction_unmatched"), "volume_ratio": extra.get("auction_volume_ratio"),
                       "amount": extra.get("auction_amount"), "status": snap.get("data_status") or ""})
    note = ""
    if snap.get("data_status") == "not_ready":
        note = "竞价快照这次是 not_ready(非竞价时段常见):未匹配 / 量比可能缺,不当 0"
    return {**result, "items": merged, "snapshot_note": note, "phase": snap.get("phase") or ""}


def fuyao_auction_map(result: dict, ctx: dict) -> dict:
    """竞价基准 → 逐只证据(竞价涨幅 + 标签)+ 整体说明(哪一天、是不是退了上一个交易日)。"""
    items = result.get("items") or []
    date = str(result.get("date") or "")
    asked = str(result.get("asked_date") or "")
    fb = result.get("fallback_date")
    if not items:
        # 🔴 空 ≠ 竞价是 0:说清"这一天还没有竞价基准",映射层出缺口而不是写 0
        return out([], status="partial", degraded="无竞价基准",
                    reason=f"{asked or '今天'} 还没有竞价基准数据(盘前 / 非交易日;官方该日暂无)")
    evs: list = []
    note_common = f"竞价基准日 {date}" + (f"(问的是 {asked},那一天还没有数据,退到上一个交易日)" if fb else "")
    for it in items:
        code = str(it.get("code") or "")
        if not code:
            continue
        tags = "、".join(it.get("tags") or [])
        evs.append(ev(ctx, "auction_pct", it.get("auction_pct"), "%", date, currency="n/a", record_key=code,
                      note=f"{code} {it.get('name') or ''};{note_common}" + (f";标签:{tags}" if tags else "")))
        if it.get("unmatched") is not None:
            evs.append(ev(ctx, "auction_unmatched", it["unmatched"], "手", date, currency="n/a", record_key=code,
                          note=f"{code} {it.get('name') or ''} 竞价未匹配量(手):**正数=买方未匹配**(买盘占优),**负数=卖方未匹配**(卖盘占优)"))
        if it.get("volume_ratio") is not None:
            evs.append(ev(ctx, "auction_volume_ratio", it["volume_ratio"], "倍", date, currency="n/a", record_key=code,
                          note=f"{code} {it.get('name') or ''} 竞价量比(竞价量与近期均量之比)"))
    evs.append(ev(ctx, "auction_benchmark_count", len(items), "只", date, currency="n/a",
                  note=f"短线风向标竞价基准(同花顺官方口径);{note_common}"
                       + (f";{result['snapshot_note']}" if result.get("snapshot_note") else "")))
    return out(evs, extra={"date": date, "asked_date": asked, "fallback_date": fb, "source": "同花顺官方 auction/short-term-benchmark"})


#: 异动标签(官方口径的合法值):涨停 / 跌停 / 大涨 / 大跌 / 快速拉升 / 快速下挫
ANOMALY_TAGS = "LIMIT_UP,LIMIT_DOWN,SHARP_RISE,SHARP_FALL"


def fuyao_hot_surge(limit: int = 30) -> list[dict]:
    """人气飙升榜(官方,只有当前值):[{code, name, rank, heat, rank_chg, rank_trend}]。"""
    return fuyao_pool.skyrocket_list("day", limit)


def fuyao_hot_surge_map(result: list, ctx: dict) -> dict:
    """飙升榜 → 逐只证据(热度 + 排名变化)+ 只数。⚠️ 只有当前值:note 里写明"此刻快照,不是业务日那天的榜"。"""
    if not result:
        return out([], status="partial", degraded="无飙升榜", reason="人气飙升榜这次是空的(官方没回或结构变了)")
    day = ctx.get("as_of") or ""
    evs = [ev(ctx, "hot_surge_count", len(result), "只", day, currency="n/a",
              note="人气飙升榜(同花顺官方,24 小时):热度的**变化**排前面的股票;⚠️ 只有当前值,不是某一交易日的榜")]
    for r in result:
        code = str(r.get("code") or "")
        if not code:
            continue
        chg = r.get("rank_chg")
        evs.append(ev(ctx, "hot_surge_heat", r.get("heat"), "热度", day, currency="n/a", record_key=code,
                      note=f"{code} {r.get('name') or ''};排名 {r.get('rank')}"
                           + (f";排名变化 {chg:+d} 名" if isinstance(chg, int) else "")
                           + (f";趋势 {r.get('rank_trend')}" if r.get("rank_trend") else "")))
    return out(evs)


def fuyao_anomaly(tag_codes: str = ANOMALY_TAGS) -> list[dict]:
    """当日个股异动原因(官方,**只有当日**):[{code, name, content, keywords}]。

    `tag_codes` 是逗号分隔的异动标签(注册表里给了默认值;整包注入 / 单传都收)。
    """
    return fuyao_pool.anomaly_reasons(tag_codes)


def fuyao_anomaly_map(result: list, ctx: dict) -> dict:
    """异动原因 → 逐只证据(原因文本 + 关键词)。没有数据时如实说"当日还没有异动记录"。"""
    if not result:
        return out([], status="partial", degraded="无当日异动",
                    reason="当日还没有异动原因记录(盘前 / 非交易日;官方该接口只给当日)")
    evs = [ev(ctx, "anomaly_count", len(result), "只", ctx.get("as_of") or "", currency="n/a",
              note="当日个股异动原因(同花顺官方口径;只给当日,不含历史)")]
    for r in result:
        code = str(r.get("code") or "")
        if not code:
            continue
        kw = "、".join(r.get("keywords") or [])
        evs.append(ev(ctx, "anomaly_reason", str(r.get("content") or "")[:300], "text", ctx.get("as_of") or "",
                      currency="n/a", record_key=code,
                      note=f"{code} {r.get('name') or ''}" + (f";关键词:{kw}" if kw else "")))
    return out(evs)
