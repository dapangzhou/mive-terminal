"""每日复盘新增的 5 个端点:涨跌分布 / 主要指数中长线 / 全市场两融 / 新浪成交额榜 / 新浪板块资金流。全程不联网。

重点测备源路径 —— 东财 push2 / push2his 被风控时整段断连(10-09 实测),复盘页靠这些备源才不空。
"""
from __future__ import annotations

import fetch_trade_calendar
import pandas as pd
import pytest

from test_registry_sources import _ctx
from sources import eastmoney, mappers, mappers_cn, sina
from sources import astock_ported, baostock_src, tencent


def _mctx(ep_id: str, **kw):
    return _ctx(symbol="MARKET", market="CN", ep={"id": ep_id}, **kw)


def _boom(*_a, **_k):
    raise ConnectionError("Remote end closed connection without response")


@pytest.fixture(autouse=True)
def _isolate_realtime_amounts(monkeypatch):
    """本文件的用例一律不碰真实网络:趋势块会从**腾讯全市场快照**补「今日实时」那一根成交额
    (与涨跌分布同源的共享缓存)—— 不隔离的话,用例会跟着"此刻的真实快照"变(本机有网就会多出一行今天)。
    要测它的用例自己再 patch `sources.tencent_rank.cn_market_snapshot` / `eastmoney._snapshot_session`。
    """
    monkeypatch.setattr("sources.tencent_rank.cn_market_snapshot", lambda **k: {"rows": [], "total": 0, "failed_pages": []})
    monkeypatch.setattr(eastmoney, "_snapshot_session", lambda: "")
    yield


# ---------- 涨跌分布 ----------
_FENBU = {"data": {"qdate": 20261009, "fenbu": [{"11": 38, "-11": 6, "10": 12, "3": 400, "-3": 380, "0": 90, "1": 700, "-1": 650, "99": 1, "x": 2}]}}


def test_breadth_labels_and_exchange_counts(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": "000001", "f104": 1200, "f105": 1000, "f106": 80, "f6": 6.4e11},
        {"f12": "399106", "f104": 1500, "f105": 1300, "f106": 90, "f6": 7.3e11},
        {"f12": "899050", "f104": 150, "f105": "-", "f106": 10, "f6": 1.1e10}]}})
    r = eastmoney._breadth_from_eastmoney()
    assert r["date"] == "2026-10-09"
    labels = {b["key"]: b["label"] for b in r["buckets"]}
    assert labels[11] == "涨停" and labels[-11] == "跌停" and labels[10] == "涨超 9%(未涨停)"
    assert labels[3] == "涨 2~3%" and labels[-3] == "跌 2~3%" and labels[1] == "涨 0~1%" and labels[0] == "平盘"
    assert 99 not in labels, "越界档位不收"
    assert [b["key"] for b in r["buckets"]] == sorted(labels, reverse=True), "从涨停排到跌停"
    bj = next(x for x in r["exchanges"] if x["market"] == "BJ")
    assert bj["down"] is None, "上游缺值是 '-',要留空不能当 0"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert "status" not in out and out["missing"] == [], "全拿到时不标部分"
    assert not any(e["field"] == "market_down_count" and e["record_key"] == "exchange|BJ" for e in out["evidence"])
    assert out["extra"]["bucket_total"] == 38 + 6 + 12 + 400 + 380 + 90 + 700 + 650


def test_breadth_falls_back_to_tencent_amount_when_push2_refused(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 1000.0 * (i + 1), "quote_time": "20261009133000"} for i, c in enumerate(codes)})
    r = eastmoney._breadth_from_eastmoney()
    assert [x["source"] for x in r["exchanges"]] == ["tencent"] * 3
    assert r["exchanges"][0]["amount"] == 1000.0 * 1e4, "腾讯给的是万元"
    assert all(x["up"] is None for x in r["exchanges"]), "腾讯没有家数,不能编"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial"
    assert not any(e["field"] == "market_up_count" for e in out["evidence"])
    amt = [e for e in out["evidence"] if e["field"] == "market_turnover_amount"]
    assert len(amt) == 3 and all(e["source"] == "tencent" for e in amt)
    assert any("腾讯" in m["reason"] for m in out["missing"])


def test_breadth_takes_date_from_tencent_when_distribution_also_missing(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 1.0, "quote_time": "20260930150003"} for c in codes})
    r = eastmoney._breadth_from_eastmoney()
    assert r["buckets"] == [] and r["date"] == "2026-09-30", "节假日里腾讯成交时间停在上一个交易日,日期跟着它"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and all(e["period"] == "2026-09-30" for e in out["evidence"])


def test_breadth_blank_exchanges_and_zero_amount_are_missing_not_values(monkeypatch):
    """东财三所全是「-」(盘前)不算取到、要报缺口;腾讯缺字段读成 0 的成交额不写「0 亿」;都没给日期时按交易所日历标。"""
    from sources import astock_defaults
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": c, "f104": "-", "f105": "-", "f106": "-", "f6": "-"} for c in ("000001", "399106", "899050")]}})
    with pytest.raises(RuntimeError, match="都没取到"):
        eastmoney._breadth_from_eastmoney()
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": "000001", "f104": 1200, "f105": 1000, "f106": 80, "f6": 6.4e11},
        {"f12": "399106", "f104": "-", "f105": "-", "f106": "-", "f6": "-"}]}})
    monkeypatch.setattr(astock_defaults, "latest_trading_day", lambda after_hour: "2026-09-30")
    r = eastmoney._breadth_from_eastmoney()
    assert [x["market"] for x in r["exchanges"]] == ["SH"] and r["date"] == "2026-09-30", "没有数据日时按交易所日历,不标本机今天"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and any("空值" in m["reason"] for m in out["missing"])
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 0.0 if c == "sz399106" else 500.0, "quote_time": "20261009100000"} for c in codes})
    r = eastmoney._breadth_from_eastmoney()
    assert {x["market"] for x in r["exchanges"]} == {"SH", "BJ"}, "成交额读成 0 的那家当没取到"


def test_breadth_raises_when_everything_missing(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", _boom)
    with pytest.raises(RuntimeError, match="都没取到"):
        eastmoney._breadth_from_eastmoney()


# ---------- 涨跌分布:首选腾讯全市场快照(逐只加总),腾讯整条链失败才退东财 ----------
def _snap_row(code, pct, amount=None, limit_up=False, limit_down=False, name="股"):
    return {"code": code, "name": name, "pct": pct, "amount": amount, "is_limit_up": limit_up, "is_limit_down": limit_down}


def test_breadth_prefers_tencent_snapshot_and_buckets_by_limit_price(monkeypatch):
    """分布与三所家数 / 成交额都从**同一份逐只快照**算;涨停用涨跌停价判定(不是涨跌幅近似)。"""
    from sources import astock_defaults, tencent_rank
    rows = [
        _snap_row("sh600001", 10.0, 1.0e9, limit_up=True),
        _snap_row("sh600002", 9.5, 2.0e9),
        _snap_row("sh600003", 0.5, 3.0e9),
        _snap_row("sh600004", 0.0, 4.0e9),
        _snap_row("sz000001", -3.4, 5.0e9),
        _snap_row("sz000002", -10.0, 6.0e9, limit_down=True),
        _snap_row("bj430001", 30.0, 7.0e8, limit_up=True),
    ]
    monkeypatch.setattr(tencent_rank, "cn_market_snapshot", lambda **_k: {"rows": rows, "total": 7, "failed_pages": []})
    monkeypatch.setattr(eastmoney, "_snapshot_session", lambda: "2026-10-14")
    r = eastmoney.market_breadth()
    assert r["date"] == "2026-10-14" and r["notes"] == []
    got = {b["key"]: b["count"] for b in r["buckets"]}
    assert got == {11: 2, 10: 1, 1: 1, 0: 1, -4: 1, -11: 1}, got
    by = {x["market"]: x for x in r["exchanges"]}
    assert (by["SH"]["up"], by["SH"]["flat"], by["SH"]["down"]) == (3, 1, 0)
    assert by["SH"]["amount"] == 1.0e10 and by["BJ"]["amount"] == 7.0e8 and by["SZ"]["down"] == 2
    assert {x["source"] for x in r["exchanges"]} == {"tencent_snapshot"}
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert "status" not in out and out["missing"] == []
    amt = next(e for e in out["evidence"] if e["field"] == "market_turnover_amount" and e["record_key"] == "exchange|SH")
    assert amt["source"] == "tencent_snapshot" and "逐只快照加总" in amt["note"]


def test_breadth_falls_back_to_eastmoney_when_tencent_snapshot_fails(monkeypatch):
    from sources import tencent_rank
    monkeypatch.setattr(tencent_rank, "cn_market_snapshot", _boom)
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": "000001", "f104": 1200, "f105": 1000, "f106": 80, "f6": 6.4e11}]}})
    r = eastmoney.market_breadth()
    assert r["date"] == "2026-10-09" and r["exchanges"][0]["source"] == "eastmoney"
    assert any("退回东财口径" in n for n in r["notes"]), "换源要说出来"


# ---------- 人气榜:emappdata 榜单 + 腾讯快照补名称 / 价格 ----------
def test_hot_rank_joins_tencent_quotes_and_mapper_keeps_rank_chg(monkeypatch):
    import requests
    from sources import tencent_rank

    class _Resp:
        content = b'{"data":[{"sc":"SH600693","rk":1,"hisRc":0},{"sc":"SZ002343","rk":2,"hisRc":-3}]}'
        url = "https://emappdata.eastmoney.com/stockrank/getAllCurrentList"

        def raise_for_status(self):
            pass

        def json(self):
            return {"data": [{"sc": "SH600693", "rk": 1, "hisRc": 0}, {"sc": "SZ002343", "rk": 2, "hisRc": -3}]}

    monkeypatch.setattr(requests, "post", lambda *a, **k: _Resp())
    monkeypatch.setattr("sources._http.record_raw", lambda *a, **k: "raw/hot.json")
    seen = []
    monkeypatch.setattr(tencent_rank, "quote_snapshot", lambda codes, **k: seen.extend(codes) or {"sh600693": {"name": "东百集团", "price": 12.3, "pct": 9.98}})
    rows = eastmoney.em_hot_rank(20)
    assert seen == ["sh600693", "sz002343"], "SH / SZ 前缀按腾讯口径"
    assert rows[0]["name"] == "东百集团" and rows[0]["price"] == 12.3 and rows[0]["pct"] == 9.98
    assert rows[1]["name"] == "" and rows[1]["price"] is None, "补数缺的不编,留空"
    out = mappers.em_hot_rank(rows, _mctx("em_hot_rank"))
    got = {(e["field"], e["record_key"]): e for e in out["evidence"]}
    assert got[("hot_rank_chg", "002343")]["value"] == -3, "排名变化是独立证据"
    assert got[("change_pct", "600693")]["value"] == 9.98, "pct 是涨跌幅不是排名变化"


def test_hot_rank_survives_quote_join_failure(monkeypatch):
    import requests
    from sources import tencent_rank

    class _Resp:
        content = b"{}"
        url = "https://emappdata.eastmoney.com/stockrank/getAllCurrentList"

        def raise_for_status(self):
            pass

        def json(self):
            return {"data": [{"sc": "SH600693", "rk": 1, "hisRc": 0}]}

    monkeypatch.setattr(requests, "post", lambda *a, **k: _Resp())
    monkeypatch.setattr("sources._http.record_raw", lambda *a, **k: "raw/hot.json")

    def boom(codes, **k):
        raise ConnectionError("qt down")

    monkeypatch.setattr(tencent_rank, "quote_snapshot", boom)
    rows = eastmoney.em_hot_rank(20)
    assert len(rows) == 1 and rows[0]["code"] == "600693" and rows[0]["price"] is None, "补数失败不影响榜单本体"


# ---------- 主要指数中长线 ----------
def _days(n: int, start="2025-07-01"):
    return [d.strftime("%Y-%m-%d") for d in pd.bdate_range(start, periods=n)]


def _tx_frame(n: int, base=3000.0):
    ds = _days(n)
    return pd.DataFrame({"date": ds, "close": [base + i for i in range(n)]})


def test_trend_prefers_tencent_and_uses_sina_for_bse(monkeypatch):
    seen = []
    def tx(code, **_k):
        if code == "bj899050":
            raise ConnectionError("腾讯没有北证50历史")
        seen.append(code)
        return _tx_frame(300)
    monkeypatch.setattr(astock_ported, "tencent_kline", tx)
    ds = _days(300)

    def fake_sina(symbol, days):
        assert symbol == "bj899050", "北证50 腾讯没有历史,走新浪"
        return [{"date": d, "close": 1000.0 + i} for i, d in enumerate(ds[-days:])]

    monkeypatch.setattr(eastmoney, "_sina_index_daily", fake_sina)
    sessions = _days(70)
    monkeypatch.setattr(eastmoney, "_exchange_amounts", lambda ss: ([{"date": d, "sh": 8e11, "sz": 9e11, "total": 1.7e12, "source": "exchange"} for d in ss], []))
    monkeypatch.setattr(fetch_trade_calendar, "szse_calendar", lambda start, end: ([{"calendar_date": d, "is_trading_day": "1"} for d in sessions], b""))
    r = eastmoney.market_index_trend(300)
    assert len(seen) == 7, "除北证50 外的 7 条走腾讯"
    src = {it["code"]: it["source"] for it in r["indices"]}
    assert src["899050"] == "sina" and src["000001"] == "tencent" and len(src) == 8
    assert len(r["amount_rows"]) == 70 and r["amount_rows"][-1]["source"] == "exchange"
    assert r["amount_rows"][-1]["total"] == r["amount_rows"][-1]["sh"] + r["amount_rows"][-1]["sz"]
    assert r["failed"] == [] and r["notes"] == []


def test_trend_amount_from_exchanges_and_single_index_failure_is_partial(monkeypatch):
    def tx(code, **_k):
        if code in ("sz399006", "bj899050"):   # 创业板指腾讯断连;北证50 腾讯本来就没有历史
            raise ConnectionError("tx down")
        return _tx_frame(300)

    monkeypatch.setattr(astock_ported, "tencent_kline", tx)
    monkeypatch.setattr(eastmoney, "_sina_index_daily", _boom)
    seen_sessions = []

    def fake_amts(sessions):
        seen_sessions.extend(sessions)
        return [{"date": d, "sh": 8e11, "sz": 9e11, "total": 1.7e12, "source": "exchange"} for d in sessions], []

    monkeypatch.setattr(eastmoney, "_exchange_amounts", fake_amts)
    cal = _days(200)
    monkeypatch.setattr(fetch_trade_calendar, "szse_calendar", lambda start, end: ([{"calendar_date": d, "is_trading_day": "1"} for d in cal], b""))
    r = eastmoney.market_index_trend(300)
    names = {f["name"] for f in r["failed"]}
    assert names == {"创业板指", "北证50"}, names
    assert len(seen_sessions) == 70 and seen_sessions[-1] == _days(300)[-1], "成交额窗口 = 指数日线里的最后 70 个交易日"
    assert len(r["amount_rows"]) == 70 and {x["source"] for x in r["amount_rows"]} == {"exchange"}
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    assert out["status"] == "partial"
    assert sum(1 for e in out["evidence"] if e["field"] == "market_amount_total") == 60, "只放近 60 天"
    ma20 = next(e for e in out["evidence"] if e["field"] == "market_amount_ma20")
    assert ma20["value"] == round(1.7e12) and ma20["source"] == "exchange"
    assert {m["field"] for m in out["missing"]} == {"index_close"}


def test_trend_amount_prior_averages_exclude_todays_partial_bar(monkeypatch):
    ds = _days(70)
    rows = [{"date": d, "sh": 1e12, "sz": 1e12, "total": 2e12, "source": "eastmoney"} for d in ds[:-1]]
    rows.append({"date": ds[-1], "sh": 4e11, "sz": 4e11, "total": 8e11, "source": "eastmoney"})  # 今天盘中,只有半天的量
    r = {"indices": [], "amount_rows": rows, "failed": []}
    monkeypatch.setattr(mappers, "today_str", lambda: ds[-1])
    from datetime import datetime
    from common import TZ_SH
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 10, 30, tzinfo=TZ_SH))
    ev = {e["field"]: e for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"] if e["field"].startswith("market_amount_ma")}
    assert ev["market_amount_ma20"]["value"] == round((19 * 2e12 + 8e11) / 20), "原来那组仍含今天"
    assert ev["market_amount_ma20_prior"]["value"] == round(2e12) and ev["market_amount_ma60_prior"]["value"] == round(2e12)
    assert ev["market_amount_ma20_prior"]["period"] == ds[-2] and "不含今天" in ev["market_amount_ma20_prior"]["note"]
    # 今天已经收盘(15:05 以后):最后一根收完了,不给 prior、也不写「还没收完」
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 15, 30, tzinfo=TZ_SH))
    after = {e["field"]: e for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"] if e["field"].startswith("market_amount_ma")}
    assert "market_amount_ma20_prior" not in after and "还没收完" not in after["market_amount_ma20"]["note"]
    # 最后一根不是今天:不给 prior(那组均值本来就全是收完的日子)
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 10, 30, tzinfo=TZ_SH))
    monkeypatch.setattr(mappers, "today_str", lambda: "2099-01-01")
    fields = {e["field"] for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"]}
    assert "market_amount_ma20_prior" not in fields and "market_amount_ma20" in fields


def test_trend_realtime_amount_sums_by_exchange_prefix(monkeypatch):
    """今日实时两市成交额 = 腾讯全市场快照**逐只按代码前缀**加总(sh/sz 进两市;北交所单列、不计入)。"""
    monkeypatch.setattr("sources.tencent_rank.cn_market_snapshot",
                        lambda **k: {"rows": [{"code": "sh600000", "amount": 1e10}, {"code": "sh688825", "amount": 5e9},
                                              {"code": "sz000001", "amount": 2e10}, {"code": "bj430047", "amount": 3e9}],
                                     "total": 4, "failed_pages": []})
    monkeypatch.setattr(eastmoney, "_snapshot_session", lambda: "2026-10-16")
    rt = eastmoney._realtime_amounts()
    assert rt["sh"] == 1.5e10 and rt["sz"] == 2e10 and rt["bj"] == 3e9 and rt["total"] == 3.5e10
    assert rt["day"] == "2026-10-16" and rt["at"], "要带取数时刻(卡片按它标「实时 HH:MM」)"


def test_trend_realtime_row_appended_only_when_official_lacks_today(monkeypatch):
    """实时那一根:**官方逐日里还没有今天**才补;官方已有今天就以官方为准(不重复给,免得两个口径并排)。"""
    ds = _days(70)
    official = [{"date": d, "sh": 1e12, "sz": 1e12, "total": 2e12, "source": "exchange"} for d in ds]
    rows = list(official)
    assert eastmoney._append_realtime_amount(rows, {"day": ds[-1], "at": "10:30", "sh": 5e11, "sz": 6e11, "bj": 1e10, "total": 1.1e12}) is None
    assert len(rows) == len(official), "官方已有这一天,不加实时行"
    rows2 = [r for r in official if r["date"] != ds[-1]]
    note = eastmoney._append_realtime_amount(rows2, {"day": ds[-1], "at": "10:30", "sh": 5e11, "sz": 6e11, "bj": 1e10,
                                                     "total": 1.1e12, "failed_pages": [3]})
    assert note and "实时" in note and "10:30" in note and "1 页" in note, note
    assert rows2[-1]["realtime"] is True and rows2[-1]["total"] == 1.1e12 and rows2[-1]["date"] == ds[-1]
    assert rows2[-1]["source"] == "tencent_snapshot"
    # 🔴 复盘看上一个交易日(end 早于今天):今天的实时那一根**不能进去**
    rows3 = [r for r in official if r["date"] != ds[-1]]
    assert eastmoney._append_realtime_amount(rows3, {"day": ds[-1], "at": "10:30", "sh": 5e11, "sz": 6e11, "total": 1.1e12}, cap=ds[-2]) is None
    assert len(rows3) == len(official) - 1, "end 早于今天时不补实时行"
    # end 就是今天:照补
    assert eastmoney._append_realtime_amount(rows3, {"day": ds[-1], "at": "10:30", "sh": 5e11, "sz": 6e11, "total": 1.1e12}, cap=ds[-1]) is not None


def test_trend_realtime_row_replaces_one_sided_official_day(monkeypatch):
    """官方这一天**只发了单侧**(沪市先发、深市当晚才发)时,不完整的官方那根要被**实时这根顶掉**。

    否则「今天」在序列里就等于"官方已给",实时那根不再补,映射层的「沪深两侧都有才给合计」又把
    这天滤掉 ⇒ 卡片只能退回去显示昨天(2026-10-16 傍晚用户看到"怎么还是昨天的",线上根因)。
    官方两侧都发全时仍然以官方为准(不加、不替换)。
    """
    ds = _days(70)
    official = [{"date": d, "sh": 1e12, "sz": 1e12, "total": 2e12, "source": "exchange"} for d in ds[:-1]]
    rows = official + [{"date": ds[-1], "sh": 7e11, "sz": None, "total": None, "source": "exchange"}]
    note = eastmoney._append_realtime_amount(rows, {"day": ds[-1], "at": "18:40", "sh": 7.3e11, "sz": 8.2e11, "bj": 1e10, "total": 1.55e12})
    assert note and "单侧" in note and "18:40" in note, note
    same_day = [r for r in rows if r["date"] == ds[-1]]
    assert len(same_day) == 1, "同一天只留一根(不完整的官方那根被顶掉)"
    assert same_day[0]["realtime"] is True and same_day[0]["total"] == 1.55e12 and same_day[0]["source"] == "tencent_snapshot"
    # 官方这天两侧齐全 ⇒ 以官方为准:不加实时、也不动官方那根
    full_rows = official + [{"date": ds[-1], "sh": 7e11, "sz": 8e11, "total": 1.5e12, "source": "exchange"}]
    assert eastmoney._append_realtime_amount(full_rows, {"day": ds[-1], "at": "18:40", "sh": 1.0, "sz": 2.0, "total": 3.0}) is None
    assert len(full_rows) == len(ds) and all(not r.get("realtime") for r in full_rows)


def test_relay_szse_amounts_fills_gap_instead_of_returning_stale_cache(tmp_path, monkeypatch):
    """🔴 缓存"还新鲜"不等于"够用":窗口里新出现的交易日(收盘当晚那天)必须去补。

    以前只要缓存是 12 小时内的就原样返回 ⇒ 今天新加的交易日**整天缺席**,两市合计退回去显示昨天
    (2026-10-16 傍晚线上根因)。现在的口径:没有缺口才走缓存;有缺口只补缺口;整体过期才重取整个窗口。
    """
    import json
    import time
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    monkeypatch.setenv("VRA_AMOUNTS_CACHE_DIR", str(tmp_path / "relay_cache"))
    monkeypatch.setenv("VRA_AMOUNTS_RELAY_URL", "http://relay.example:9999")
    monkeypatch.setenv("VRA_AMOUNTS_RELAY_TOKEN", "tok")
    ds = _days(70)
    cache = tmp_path / "relay_cache" / "exchange_amounts.json"

    def write_cache(days: dict, age_sec: float) -> None:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps({"days": days, "fetched_at_ts": time.time() - age_sec,
                                     "failed_at_ts": 0, "failed_retry_sec": 0}), encoding="utf-8")

    seen: list = []

    def fake_post(url, json_body=None, headers=None, timeout=None):
        seen.append(list((json_body or {}).get("sessions") or []))
        return {"rows": [{"date": ds[-1], "sz": 8e11}]}

    monkeypatch.setattr(eastmoney, "http_post_json", fake_post)
    write_cache({d: 9e11 for d in ds[:-1]}, age_sec=60)
    got, notes = eastmoney._relay_szse_amounts(ds)
    assert seen == [[ds[-1]]], "缓存新鲜但有缺口:只补缺口那一天,不重取 70 天"
    assert got[ds[-1]] == 8e11 and "补取缺口" in notes[0]
    # 缺口补上后:缓存直出,不再打中继
    seen.clear()
    got2, notes2 = eastmoney._relay_szse_amounts(ds)
    assert seen == [] and len(got2) == len(ds) and notes2 == []
    # 缓存整体过期(>12 小时)且没有缺口:重取整个窗口(原口径)
    write_cache({d: 9e11 for d in ds}, age_sec=13 * 3600)
    seen.clear()
    eastmoney._relay_szse_amounts(ds)
    assert len(seen[-1]) == len(ds)
    # 过期 + 有缺口:仍然只补缺口(官方逐日不会被修订,没必要把 70 天全重取一遍)
    write_cache({d: 9e11 for d in ds[:-1]}, age_sec=13 * 3600)
    seen.clear()
    eastmoney._relay_szse_amounts(ds)
    assert seen == [[ds[-1]]]
    # 缺口 + 熔断:窗口压到 10 分钟(官方数当晚到,别让一小时熔断拖到明天)
    # 失败发生在 5 分钟前:按压缩后的 10 分钟窗口仍在熔断中(按旧的 1 小时口径也会,这里锁住"10 分钟"这句话)
    cache.write_text(json.dumps({"days": {d: 9e11 for d in ds[:-1]}, "fetched_at_ts": time.time() - 3600,
                                 "failed_at_ts": time.time() - 300, "failed_retry_sec": 3600}), encoding="utf-8")
    seen.clear()
    _, notes3 = eastmoney._relay_szse_amounts(ds)
    assert seen == [] and notes3 and "10 分钟内不再重试" in notes3[0], notes3


def test_trend_realtime_row_mapper_writes_caliber_and_time(monkeypatch):
    """实时那一根进映射:note 写明是腾讯快照 A 股个股口径(与官方不同)+ 取数时刻,并给「实时 HH:MM」字段。"""
    ds = _days(70)
    rows = [{"date": d, "sh": 1e12, "sz": 1e12, "total": 2e12, "source": "exchange"} for d in ds[:-1]]
    rows.append({"date": ds[-1], "sh": 5e11, "sz": 6e11, "total": 1.1e12, "source": "tencent_snapshot",
                 "realtime": True, "at": "10:30", "bj": 1e10})
    r = {"indices": [], "amount_rows": rows, "failed": []}
    monkeypatch.setattr(mappers, "today_str", lambda: ds[-1])
    from datetime import datetime
    from common import TZ_SH
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 10, 30, tzinfo=TZ_SH))
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    ev = {e["field"]: e for e in out["evidence"] if e.get("record_key") == f"amount|{ds[-1]}"}
    assert ev["market_amount_total"]["value"] == 1.1e12 and ev["market_amount_total"]["source"] == "tencent_snapshot"
    assert "腾讯全市场快照逐只加总" in ev["market_amount_total"]["note"] and "10:30" in ev["market_amount_total"]["note"]
    assert "官方" in ev["market_amount_total"]["note"], "口径差异要写明(别让人当成交易所官方数)"
    assert ev["market_amount_today_at"]["value"] == "10:30" and ev["market_amount_today_at"]["unit"] == "text"
    # 实时那一根就是"没收完的今天":均值另给不含它的那组(既有判据,别改回去)
    ma = {e["field"]: e for e in out["evidence"] if e["field"].startswith("market_amount_ma")}
    assert ma["market_amount_ma20_prior"]["value"] == round(2e12), ma.keys()


def test_trend_amount_missing_when_exchanges_have_nothing_is_reported_once(monkeypatch):
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda *_a, **_k: _tx_frame(300))
    monkeypatch.setattr(eastmoney, "_sina_index_daily", _boom)
    monkeypatch.setattr(eastmoney, "_exchange_amounts", lambda ss: ([], ["交易所官方逐日成交额:沪市缺 70 个交易日、深市缺 70 个交易日(未发布 / 请求失败,逐日留空)"]))
    r = eastmoney.market_index_trend(300)
    assert r["amount_rows"] == [] and any("沪市缺" in n for n in r["notes"])
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    amount_missing = [m for m in out["missing"] if m["field"] == "market_amount_total"]
    assert len(amount_missing) == 1 and "沪市缺" in amount_missing[0]["reason"]
    assert not any(e["field"].startswith("market_amount") for e in out["evidence"])


def test_trend_amount_single_side_falls_back_to_one_market_series(monkeypatch):
    """只拿到沪市一侧(深交所关连接是常态):给**单市**逐日序列 + 均值,并写清"这不是两市合计";绝不把缺的一侧当 0。"""
    cal = _days(40)
    r = {"indices": [{"code": "000001", "name": "上证指数", "source": "tencent", "rows": [{"date": d, "close": 3000.0} for d in cal]}],
         "amount_rows": [{"date": d, "sh": 6e11, "sz": None, "total": None, "source": "exchange"} for d in cal],
         "failed": [], "notes": []}
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    sh_ev = [e for e in out["evidence"] if e["field"] == "market_amount_sh"]
    assert len(sh_ev) == 40 and sh_ev[0]["value"] == 6e11
    assert not any(e["field"] == "market_amount_total" for e in out["evidence"]), "缺一侧就不写两市合计"
    ma = next(e for e in out["evidence"] if e["field"] == "market_amount_sh_ma20")
    assert ma["value"] == round(6e11) and "不是两市合计" in ma["note"]
    assert out["status"] == "partial" and any("两市合计" in m["reason"] for m in out["missing"])


def test_trend_raises_when_no_index_at_all(monkeypatch):
    monkeypatch.setattr(astock_ported, "tencent_kline", _boom)
    monkeypatch.setattr(eastmoney, "_sina_index_daily", _boom)
    with pytest.raises(RuntimeError, match="一条都没取到"):
        eastmoney.market_index_trend(300)
    with pytest.raises(ValueError):
        eastmoney.market_index_trend(10)


def test_trend_map_formulas():
    ds = _days(300, start="2025-08-01")
    closes = [3000.0 + i for i in range(300)]
    closes[100] = 5000.0  # 250 日窗口里的最高点
    rows = [{"date": d, "close": c, "_raw": None} for d, c in zip(ds, closes)]
    out = mappers.em_market_trend_map({"indices": [{"code": "000001", "name": "上证指数", "rows": rows, "source": "tencent"}], "amount_rows": [], "failed": []},
                                      _mctx("em_market_trend"))
    got = {e["field"]: e for e in out["evidence"]}
    last = closes[-1]
    assert got["index_close"]["value"] == last
    assert got["index_return_5d"]["value"] == round((last / closes[-6] - 1) * 100, 2)
    assert got["index_return_250d"]["value"] == round((last / closes[-251] - 1) * 100, 2)
    assert got["index_ma20"]["value"] == round(sum(closes[-20:]) / 20, 2)
    assert got["index_high_250d"]["value"] == 5000.0 and ds[100] in got["index_high_250d"]["note"]
    assert got["index_off_high_250d_pct"]["value"] == round((last / 5000.0 - 1) * 100, 2)
    prev = [(d, c) for d, c in zip(ds, closes) if d[:4] < ds[-1][:4]][-1]
    assert got["index_return_ytd"]["value"] == round((last / prev[1] - 1) * 100, 2) and prev[0] in got["index_return_ytd"]["note"]
    assert got["index_close"]["source"] == "tencent"
    assert out["status"] == "partial", "成交额没有就是部分"


def test_trend_map_short_history_skips_long_windows():
    rows = [{"date": d, "close": 100.0 + i, "_raw": None} for i, d in enumerate(_days(30))]
    out = mappers.em_market_trend_map({"indices": [{"code": "899050", "name": "北证50", "rows": rows, "source": "eastmoney"}],
                                       "amount_rows": [], "failed": []}, _mctx("em_market_trend"))
    fields = {e["field"] for e in out["evidence"]}
    assert "index_return_20d" in fields and "index_ma20" in fields
    assert not fields & {"index_return_60d", "index_ma60", "index_ma250", "index_high_250d", "index_return_250d"}, "历史不够就不算,不拿短窗口冒充"


# ---------- 全市场两融 ----------
def test_margin_history_and_map(monkeypatch):
    rows = [{"DIM_DATE": f"2026-10-0{d} 00:00:00", "RZRQYE": 2.5e12 + d, "RZYE": 2.48e12, "RQYE": 2e10, "RZMRE": 1.5e11, "RZJME": -3e9 + d, "RZYEZB": 2.4}
            for d in (8, 7, 6)]
    seen = {}
    monkeypatch.setattr(eastmoney, "_dc_strict", lambda name, flt, **k: seen.update(name=name, **k) or rows)
    r = eastmoney.market_margin_history(5)
    assert seen["name"] == "RPTA_RZRQ_LSHJ" and seen["page_size"] == 5
    assert r[0]["date"] == "2026-10-08"
    out = mappers.em_market_margin_map(r, _mctx("em_market_margin"))
    bal = [e for e in out["evidence"] if e["field"] == "market_margin_balance"]
    assert [e["period"] for e in bal] == ["2026-10-06", "2026-10-07", "2026-10-08"]
    latest = {e["field"]: e for e in out["evidence"] if e["record_key"] == "margin|latest"}
    assert set(latest) == {"market_financing_balance", "market_short_balance", "market_financing_buy", "market_financing_float_pct"}
    assert all(e["period"] == "2026-10-08" for e in latest.values())
    with pytest.raises(ValueError):
        eastmoney.market_margin_history(1)
    assert mappers.em_market_margin_map([], _mctx("em_market_margin"))["status"] == "failed"


# ---------- 新浪备源 ----------
class _Resp:
    def __init__(self, text):
        self.text = text


def test_sina_turnover_rank_units_and_total(monkeypatch):
    payload = '[{"code":"300750","name":"宁德时代","trade":"400.1","changepercent":"2.5","amount":"12000000000","mktcap":"180000000","nmc":"150000000","turnoverratio":"0.8"},' \
              '{"code":"bad","name":"x"},{"code":"600519","name":"贵州茅台","trade":"","changepercent":"-1","amount":"9000000000","mktcap":"","nmc":null,"turnoverratio":"0.3"}]'

    def fake(url, **_k):
        return _Resp('"5432"' if url.endswith("getHQNodeStockCount") else payload)

    monkeypatch.setattr(sina, "http_get", fake)
    r = sina.sina_turnover_rank(3)
    assert r["total"] == 5432 and r["returned"] == 2
    top = r["rows"][0]
    assert top["amount"] == 1.2e10 and top["mcap"] == 1.8e8 * 1e4, "新浪市值是万元,要换成元"
    assert r["rows"][1]["price"] is None and r["rows"][1]["mcap"] is None, "空值留空,不当 0"
    out = mappers_cn.sina_turnover_rank_map(r, _mctx("sina_turnover_rank"))
    rank = [e for e in out["evidence"] if e["field"] == "turnover_rank"]
    assert [e["value"] for e in rank] == [1, 3] and "新浪沪深京 A 股,共 5432 只" in rank[0]["note"]
    assert not any(e["field"] == "last_price" and e["record_key"] == "stock|600519" for e in out["evidence"])
    with pytest.raises(ValueError):
        sina.sina_turnover_rank(0)


def test_sina_turnover_rank_rejects_non_list(monkeypatch):
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp("null"))
    with pytest.raises(RuntimeError):
        sina.sina_turnover_rank(5)


def test_sina_board_flow_converts_fractions(monkeypatch):
    payload = '[{"category":"new_dzxx","name":"电子信息","avg_changeratio":"0.0123","netamount":"1500000000","inamount":"9e9","outamount":"7.5e9","ratioamount":"0.05",' \
              '"ts_name":"某股","ts_changeratio":"0.1"},{"category":"x"}]'
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp(payload))
    r = sina.sina_board_flow("industry")
    assert len(r["rows"]) == 1
    row = r["rows"][0]
    assert row["change_pct"] == 1.23 and row["net_ratio"] == 5.0 and row["leader_pct"] == 10.0, "新浪给小数,要乘 100"
    out = mappers_cn.sina_board_flow_map(r, _mctx("sina_board_flow"))
    fields = {e["field"] for e in out["evidence"]}
    assert fields == {"board_net_sina", "board_inflow_sina", "board_outflow_sina", "board_change_pct_sina", "board_net_ratio_sina"}
    assert all("不是东财主力净额" in e["note"] for e in out["evidence"])
    with pytest.raises(ValueError):
        sina.sina_board_flow("area")


# ---------- 打板池明细不被截断 ----------
def test_turnover_rank_note_uses_six_digit_code():
    """成交额榜 note 里的代码统一 6 位:腾讯快照给的是 `sz300308`,照抄进 note 会让页面
    那条「名称(6位代码)」的解析对不上 —— 2026-10-15 线上成交额榜整列只剩 `sz300308 sz300308`。"""
    rows = [{"rank": 1, "code": "sz300308", "name": "中际旭创", "price": 656.94, "pct": -5.19, "amount": 2.177834e10, "mcap": None, "float_cap": None, "industry": ""},
            {"rank": 2, "code": "sh688256", "name": "寒武纪", "price": 897.17, "pct": -3.43, "amount": 9.401e9, "mcap": None, "float_cap": None, "industry": ""}]
    out = mappers.em_turnover_rank({"rows": rows, "total": 5432, "expected": 2}, _mctx("em_turnover_rank"))
    note = next(e for e in out["evidence"] if e["field"] == "turnover_rank" and e["record_key"] == "stock|sz300308")["note"]
    assert note.startswith("中际旭创(300308);成交额榜第 1 名(全市场 5432 只)"), note
    assert "sz300308" not in note, "带市场前缀的代码不进 note(页面按 6 位解析)"

def test_zt_pool_keeps_all_rows_by_default_and_flags_truncation():
    rows = [{"code": f"{600000 + i}", "name": f"股{i}", "pct": 10.0, "limit_days": 1, "seal_fund": 1e8, "break_times": 0, "turnover": 5.0,
             "price": 11.39, "amount": 6.4e7, "float_cap": 1.19e10, "first_seal": "09:25:00", "industry": "电池"} for i in range(260)]
    out = mappers.em_zt_pools(rows, _mctx("em_zt_pool", args={"date": "20261009"}))
    assert len({e.get("record_key") for e in out["evidence"] if e.get("record_key")}) == 260, "火热的日子涨停两三百只,默认要放全"
    assert "status" not in out
    # 那一天的价格 / 成交额 / 流通市值跟池子一起给 —— 页面不再另拉实时行情补(看上一个交易日时那是今天的价)
    one = {e["field"]: (e["value"], e["unit"]) for e in out["evidence"] if e.get("record_key") == "600000"}
    assert one["pool_price"] == (11.39, "元") and one["pool_amount"] == (6.4e7, "元") and one["pool_float_cap"] == (1.19e10, "元")
    # 行业 / 首封时间是文本列:有就给(东财 push2ex 口径),别倒进数值字段里
    assert one["pool_industry"] == ("电池", "text") and one["pool_first_seal"] == ("09:25:00", "text")
    cut = mappers.em_zt_pools(rows, _mctx("em_zt_pool", args={"date": "20261009", "limit": 100}))
    assert cut["status"] == "partial" and "只放了前 100 只" in cut["missing"][0]["reason"]


def test_trend_end_cuts_bars_after_review_day(monkeypatch):
    """盘中看上一个交易日:end 之后那根(今天没收完的)不能算进「当日 / 5 日涨跌」,成交额也一样截。"""
    asked = []
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, count=0, **_k: asked.append(count) or _tx_frame(count))
    ds = _days(320)

    def fake_sina(symbol, days):
        return [{"date": d, "close": 1000.0 + i} for i, d in enumerate(ds[:days])]

    monkeypatch.setattr(eastmoney, "_sina_index_daily", fake_sina)
    cal = _days(320)
    monkeypatch.setattr(fetch_trade_calendar, "szse_calendar", lambda start, end: ([{"calendar_date": d, "is_trading_day": "1"} for d in cal], b""))
    monkeypatch.setattr(eastmoney, "_exchange_amounts", lambda ss: ([{"date": d, "sh": 8e11, "sz": 9e11, "total": 1.7e12, "source": "exchange"} for d in ss], []))
    cut = _days(310)[-2]  # 腾讯那份的倒数第二天
    r = eastmoney.market_index_trend(300, end=cut.replace("-", ""))
    assert asked and set(asked) == {310}, "截掉几根要多取几根,250 日窗口才凑得满"
    for it in r["indices"]:
        assert it["rows"][-1]["date"] <= cut, it["code"]
    sh = next(it for it in r["indices"] if it["code"] == "000001")
    assert sh["rows"][-1]["date"] == cut and len(sh["rows"]) == 309
    assert r["amount_rows"] and all(a["date"] <= cut for a in r["amount_rows"])
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    close = next(e for e in out["evidence"] if e["record_key"] == "index|000001" and e["field"] == "index_close")
    assert close["period"] == cut and close["value"] == 3000.0 + 308
    # 不传 end:原样用到最新一根
    asked.clear()
    r2 = eastmoney.market_index_trend(300)
    assert set(asked) == {300}
    assert next(it for it in r2["indices"] if it["code"] == "000001")["rows"][-1]["date"] == _days(300)[-1]
    with pytest.raises(ValueError, match="end"):
        eastmoney.market_index_trend(300, end="2026/10/08")
