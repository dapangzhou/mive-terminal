"""东财涨停 / 炸板 / 跌停池取数(`_em_zt_api`)和旧端点映射的失败语义。全程不联网。

和 Vibe AStock 同一套修正(2026-10-11 审计):上游回落到别的交易日、开盘前、业务错误都不能读成空池,
涨停池为空不写成「0 只」。
"""
from __future__ import annotations

from datetime import datetime

import pytest

from test_registry_sources import _ctx
from sources import eastmoney as em
from sources import mappers as MP

TZ_SH = em.TZ_SH


def test_upstream_fallback_to_an_earlier_session_is_not_a_pool(monkeypatch):
    """周末 / 开盘前请求今天,上游回最近一个交易日的池子;qdate 早于请求日期 = 这一天还没数据 ⇒ 抛错(空池会被读成 0 家)。历史日期照常放行。"""
    resp = {"rc": 0, "data": {"qdate": 20261009, "tc": 1, "pool": [{"c": "600000", "n": "甲"}]}}
    seen = []
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: seen.append(params["date"]) or resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 11, 12, 0, tzinfo=TZ_SH))
    for day in ("20261010", "2026-10-12"):
        with pytest.raises(RuntimeError, match="还没有"):
            em._em_zt_api("getTopicZTPool", "fbt:asc", day)
    assert len(em._em_zt_api("getTopicZTPool", "fbt:asc", "20261009")) == 1
    assert len(em._em_zt_api("getYesterdayZTPool", "zs:desc", "20260930")) == 1, "历史日期的 qdate 也是最新行情日,不能拦"
    resp["data"].pop("qdate")
    assert len(em._em_zt_api("getTopicZTPool", "fbt:asc", "20261010")) == 1, "没有 qdate 时不猜"


@pytest.mark.parametrize("hm, blocked", [((9, 0), True), ((9, 24), True), ((9, 25), False), ((15, 0), False)])
def test_today_before_call_auction_match_is_refused_without_asking(monkeypatch, hm, blocked):
    """开盘前上游什么时候把 qdate 切到今天没实测:要是先切日期、池子还没清,qdate 核对拦不住昨天的池子
    ⇒ 09:25 前请求今天一律不发请求、直接报还没开盘。"""
    resp = {"rc": 0, "data": {"qdate": 20261012, "pool": [{"c": "600000", "n": "昨天的票"}]}}
    seen: list = []
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: seen.append(params["date"]) or resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 12, *hm, tzinfo=TZ_SH))
    if blocked:
        with pytest.raises(RuntimeError, match="09:25"):
            em._em_zt_api("getTopicZTPool", "fbt:asc", "2026-10-12")
        assert seen == []
    else:
        assert len(em._em_zt_api("getTopicZTPool", "fbt:asc", "20261012")) == 1
    assert len(em._em_zt_api("getTopicZTPool", "fbt:asc", "20261009")) == 1, "别的日子不受影响"


def test_business_error_is_a_failure_not_an_empty_pool(monkeypatch):
    """HTTP 200 + rc 非 0 + data null(10-11 实测 rc=102 / 205)= 失败;只有 rc=0 的空列表才是空池。"""
    resp: dict = {"rc": 205, "data": None}
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 11, 12, 0, tzinfo=TZ_SH))
    with pytest.raises(RuntimeError, match="rc=205"):
        em._em_zt_api("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data="坏")
    with pytest.raises(RuntimeError, match="格式不对"):
        em._em_zt_api("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data={"qdate": 20261009, "pool": "坏"})
    with pytest.raises(RuntimeError, match="格式不对"):
        em._em_zt_api("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data={"qdate": 20261009, "pool": []})
    assert em._em_zt_api("getTopicDTPool", "fund:asc", "20261009") == []


def test_legacy_pool_endpoints_never_write_zero_limit_ups():
    """em_zt_pool / em_limit_up_sentiment:涨停池空(超出保留期 / 非交易日)不出「0 只」证据;跌停池空照旧记 0 并标 partial。"""
    for ep in ("em_zt_pool", "em_yzt_pool"):
        r = MP.em_zt_pools([], _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": ep}, args={"date": "20260801"}))
        assert r["status"] == "failed" and not r["evidence"], ep
    r = MP.em_zt_pools([], _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_dt_pool"}, args={"date": "20261009"}))
    assert r["status"] == "partial" and r["evidence"][0]["value"] == 0
    r = MP.em_limit_up_sentiment({"date": "20260801", "zt_count": 0, "zb_count": 3, "dt_count": 0},
                                 _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_limit_up_sentiment"}))
    assert r["status"] == "failed" and not r["evidence"]


# ---------- 涨停池的取数链(2026-10-16 起):同花顺官方涨停池 → dataapi 涨停池 → 题材接口 → 腾讯快照 ----------
# 🔴 这里的响应形状必须按**实测原文**写:2026-10-15 线上"连板股表价格 / 成交额整列空白"就是因为测试夹具
#    给 zx.10jqka 的 getharden 假造了 close / zhangfu / chengjiaoe / huanshou 四个字段,而它实际只回
#    id / name / code / reason / date / market —— 夹具比真源"多给"了字段,漏检一整格。
@pytest.fixture(autouse=True)
def _isolate_network_and_cache(monkeypatch):
    """本文件的用例一律不碰真实网络 / 落在盘上的缓存。

    🔴 起因(实测):不隔离时 em_zt_pool 会去读 /opt/vibe-research/.local/relay_cache/fuyao_industry_map.json ——
       服务器上那份缓存是热的,于是"降级链没有行业"的用例拿到真的行业、断言反了;本机跑又因为没缓存而通过。
    """
    from sources import fuyao

    def _nc(*_a, **_k):
        raise fuyao.FuyaoNotConfigured("测试:隔离")
    for name in ("limit_up_pool", "limit_down_pool", "hot_stock_list", "dragon_tiger_list", "limit_up_ladder", "auction_benchmark"):
        monkeypatch.setattr(f"sources.fuyao_pool.{name}", _nc)
    # 官方主源会补拉一次 dataapi 涨停池拿逐股开板次数(2026-10-16 起)⇒ 也要隔离,
    # 否则用例会真打 data.10jqka(本机 0.3 秒就通,测试会变成网络依赖)。
    monkeypatch.setattr("sources.ths.ths_limit_up_pool",
                        lambda *a, **k: (_ for _ in ()).throw(ConnectionError("测试:隔离 dataapi")))
    monkeypatch.setattr("sources.fuyao_industry.industry_map", lambda force=False: ({}, None, []))
    yield


def _harden_rows():
    """zx.10jqka 强势股题材接口的**真实**返回形状(实测:只有这五个字段)。"""
    return [{"id": 1, "name": "新经典", "code": "603096", "reason": "图书出版+AI应用", "date": "2026-10-14", "market": 17},
            {"id": 2, "name": "荣丰控股", "code": "000668", "reason": "控制权变更", "date": "2026-10-14", "market": 33}]


def _rich_rows():
    """sources.ths.ths_limit_up_pool 归一化后的行(data.10jqka/dataapi/limit_up/limit_up_pool)。"""
    return [{"code": "603096", "name": "新经典", "price": 20.97, "pct": 10.02, "reason": "图书出版+AI应用",
             "board_type": "换手板", "seal_rate": 0.66, "break_times": 3, "seal_amount": 9.83e6, "high_days": "5天5板",
             "first_time": "09:30:15", "is_again": 1},
            {"code": "000668", "name": "荣丰控股", "price": 22.62, "pct": 10.01, "reason": "控制权变更",
             "board_type": "T字板", "seal_rate": 0.5, "break_times": 0, "seal_amount": 4.7e6, "high_days": "14天10板",
             "first_time": "14:49:38", "is_again": 0}]


def _official_rows():
    """sources.fuyao_pool.limit_up_pool 归一化后的行(同花顺**官方**口径;实测 36 只与线上逐只对上)。"""
    return [{"code": "002343", "name": "慈文传媒", "price": 8.91, "pct": 10.0, "first_seal": "09:30",
             "reason": "微短剧+影视IP+江西国资", "limit_days": 5, "boards_text": "5连板",
             "seal_fund": 140313170.0, "max_seal_fund": 319220984.61, "is_st": False, "is_new": False},
            {"code": "601811", "name": "新华文轩", "price": 25.58, "pct": 10.02, "first_seal": "14:49",
             "reason": "出版传媒+数字教育+民族出版收购", "limit_days": 2, "boards_text": "2连板",
             "seal_fund": 17059302.0, "max_seal_fund": 21868342.0, "is_st": False, "is_new": False}]


_SNAP_FOR_OFFICIAL = {
    "002343": {"name": "慈文传媒", "price": 8.91, "pct": 10.0, "amount": 681670000.0, "turnover_rate": 16.17, "float_cap": 4.22e9, "limit_pct": 10.0},
    "601811": {"name": "新华文轩", "price": 25.58, "pct": 10.02, "amount": 1.56697e9, "turnover_rate": 8.09, "float_cap": 2.0257e10, "limit_pct": 10.0}}


def _no_official(monkeypatch):
    """把官方涨停池打成不可用(降级链测试都要它,否则会走官方路径)。"""
    from sources import fuyao
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: (_ for _ in ()).throw(fuyao.FuyaoNotConfigured("测试:未配 FUYAO_API_KEY")))


def _no_industry(monkeypatch):
    """行业映射返回空(降级链测试里不关心行业;要测行业的用例自己 patch)。"""
    monkeypatch.setattr("sources.fuyao_industry.industry_map", lambda force=False: ({}, None, []))


def _session(monkeypatch, day="2026-10-14"):
    """把"当前快照数据日"固定住(池子端点都按 _snapshot_session 判当天 / 历史日)。"""
    monkeypatch.setattr(em, "_snapshot_session", lambda: day)


def _patch_snap(monkeypatch, snap=None):
    monkeypatch.setattr(em, "_tx_snapshot_by_code", lambda pre=None: pre or snap or {
        "603096": {"name": "新经典", "price": 20.97, "pct": 10.02, "amount": 6.4e7, "turnover_rate": 2.79, "float_cap": 1.19e10, "limit_pct": 10.0},
        "000668": {"name": "荣丰控股", "price": 22.62, "pct": 10.01, "amount": 3.1e7, "turnover_rate": 1.41, "float_cap": 5e9, "limit_pct": 10.0}})


def test_boards_from_high_days_only_when_consecutive_is_provable():
    """同花顺「N天Y板」只在 N == Y(含「首板」)时才是连板数;N > Y 是区间涨停次数,得逐只算。
    (官方池直接给连续连板数,这条只在降级链上用。)"""
    assert em._boards_from_high_days("首板") == 1
    assert em._boards_from_high_days("5天5板") == 5
    assert em._boards_from_high_days("1天1板") == 1
    # 线上实测:新华文轩 14天10板,连续连板数是 2 —— 拿 10 当连板数就是错的
    assert em._boards_from_high_days("14天10板") is None
    assert em._boards_from_high_days("3天2板") is None
    assert em._boards_from_high_days("") is None
    assert em._boards_from_high_days("换手板") is None


def test_zt_pool_from_official_gets_price_seal_boards_industry(monkeypatch):
    """主源=官方涨停池:价格 / 首封 / 连板(官方就是连续口径) / 封单额一次拿到;行业由官方行业映射补;
    成交额 / 换手 / 流通市值由当天快照补;**连板走官方 ⇒ 不再逐只取日线**。"""
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: _official_rows())
    monkeypatch.setattr("sources.fuyao_industry.industry_map",
                        lambda force=False: ({"002343": "影视院线", "601811": "文化传媒"}, "2026-10-15", ["行业映射:同花顺一级行业 90/90 个指数、5575 只股票"]))
    _patch_snap(monkeypatch, _SNAP_FOR_OFFICIAL)
    kline_calls: list = []
    monkeypatch.setattr(em, "_limit_days_map", lambda *a, **k: kline_calls.append(1) or {})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/fuyao_pool.json")
    rows = em.em_zt_pool("20261015")
    assert [r["code"] for r in rows] == ["002343", "601811"], "按连板降序"
    first = rows[0]
    assert first["price"] == 8.91 and first["first_seal"] == "09:30" and first["limit_days"] == 5
    assert first["seal_fund"] == 140313170.0 and first["industry"] == "影视院线" and first["industry_as_of"] == "2026-10-15"
    assert first["amount"] == 681670000.0 and first["float_cap"] == 4.22e9, "成交额 / 流通市值由当天快照补"
    assert not kline_calls, "官方给了连板数,不该再取日线"
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="fuyao+tencent", ep={"id": "em_zt_pool"}, args={"date": "20261015"}))
    # 官方池本身不含逐股开板次数 ⇒ 主源为官方时补拉 dataapi;本用例的 dataapi 被隔离(必失败)——
    # 🔴 补不到就照旧如实记缺口(status=partial),**行是齐的**:前端晋级判据看 rows_total/rows_returned,不看 status。
    assert out["status"] == "partial"
    assert [m["field"] for m in out["missing"]] == ["pool_break_times"], out["missing"]
    assert "dataapi" in out["missing"][0]["reason"], out["missing"][0]
    assert out["extra"]["rows_total"] == 2 and out["extra"]["rows_returned"] == 2, "行齐不齐要写进 extra,晋级判据靠它"
    one = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "002343"}
    assert "pool_seal_fund" in one and "pool_first_seal" in one and "pool_limit_days" in one, "这些列官方都有,不该报缺口"
    assert one["pool_industry"]["value"] == "影视院线" and one["pool_industry"]["unit"] == "text"
    # 题材也逐行给(官方口径):「强势股原因」块(zx.10jqka)是间歇可达的,那一列不能跟着它一起消失
    assert one["pool_reason"]["value"] == "微短剧+影视IP+江西国资" and one["pool_reason"]["unit"] == "text"
    # 行业映射建在哪天是**整体**证据(没有 record_key),不在逐行里
    as_of_ev = next(e for e in out["evidence"] if e["field"] == "pool_industry_as_of")
    assert as_of_ev["value"] == "2026-10-15" and "2/2 只有行业" in as_of_ev["note"], as_of_ev
    assert one["pool_seal_fund"]["value"] == 140313170.0 and one["pool_price"]["value"] == 8.91
    # note 顺序:代码 名称 行业 N板 首封
    assert one["pool_limit_days"]["note"].startswith("002343 慈文传媒 影视院线 5板 首封 09:30"), one["pool_limit_days"]["note"]


def test_zt_pool_official_supplements_break_times_from_dataapi(monkeypatch):
    """官方池不含逐股开板次数 ⇒ 主源为官方时补拉一次 dataapi 把这列填上(补到就不再有缺口)。

    🔴 夹具按 dataapi 经 ths_limit_up_pool 归一化后的**真源形状**写(code / break_times;
    open_num=0 封到收盘没开过,是**真值**,不能当"没补到"再留空 —— 见 mappers 的列缺口判据)。"""
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: _official_rows())
    monkeypatch.setattr("sources.fuyao_industry.industry_map",
                        lambda force=False: ({"002343": "影视院线", "601811": "文化传媒"}, "2026-10-15", []))
    monkeypatch.setattr("sources.ths.ths_limit_up_pool", lambda d: [
        {"code": "002343", "name": "慈文传媒", "break_times": 2},
        {"code": "601811", "name": "新华文轩", "break_times": 0}])
    _patch_snap(monkeypatch, _SNAP_FOR_OFFICIAL)
    monkeypatch.setattr(em, "_limit_days_map", lambda *a, **k: {})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/fuyao_pool.json")
    rows = em.em_zt_pool("20261015")
    assert rows[0]["break_times"] == 2 and rows[1]["break_times"] == 0, "0 要保留成真值"
    assert "开板次数(dataapi 口径)补到 2/2 只" in rows[0]["_source_notes"], rows[0]["_source_notes"]
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="fuyao+tencent", ep={"id": "em_zt_pool"}, args={"date": "20261015"}))
    assert "status" not in out and not out["missing"], out   # 列齐 ⇒ 不写 status(ok 是默认),也没有缺口
    one = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "002343"}
    assert one["pool_break_times"]["value"] == 2 and one["pool_break_times"]["unit"] == "次"


def test_zt_pool_official_serves_history_without_snapshot(monkeypatch):
    """官方支持历史日期:看上一个交易日时池子照给(价格 / 连板 / 首封都是那一天的口径),
    成交额 / 换手 / 流通市值**留空** —— 当天快照不能冒充那一天。"""
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: _official_rows())
    _no_industry(monkeypatch)
    monkeypatch.setattr(em, "_tx_snapshot_by_code", lambda *a, **k: (_ for _ in ()).throw(AssertionError("历史日期不该拉当天快照")))
    monkeypatch.setattr(em, "last_raw_ref", lambda: None)
    rows = em.em_zt_pool("20261014")
    assert [r["code"] for r in rows] == ["002343", "601811"]
    assert rows[0]["price"] == 8.91 and rows[0]["limit_days"] == 5 and rows[0]["first_seal"] == "09:30"
    assert rows[0]["amount"] is None and rows[0]["turnover"] is None and rows[0]["float_cap"] is None


def test_zt_pool_official_empty_on_non_trading_day_is_not_zero(monkeypatch):
    """官方对非交易日 / 未来日期回 0 条(不是报错):当"这一天没有数据",不拿别的日子冒充,也不写成 0 家。"""
    from sources import fuyao
    from sources._http import DataNotAvailable
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: [])
    with pytest.raises(DataNotAvailable):
        em.em_zt_pool("20261010")   # 周六
    out = MP.em_zt_pools([], _ctx(symbol="MARKET", market="CN", source="fuyao+tencent", ep={"id": "em_zt_pool"}, args={"date": "20261010"}))
    assert out["status"] == "failed" and "不当成 0 只" in out["reason"]


def test_zt_pool_falls_back_to_ths_rich_when_official_is_down(monkeypatch):
    """官方没回 ⇒ 退同花顺 dataapi 富源(仅当前数据日):首封 / 封单额 / 开板次数都在,
    连板数「N天Y板」N==Y 直采、拿不准的逐只取日线。"""
    _session(monkeypatch, "2026-10-14")
    _no_official(monkeypatch)
    monkeypatch.setattr("sources.ths.ths_limit_up_pool", lambda d: _rich_rows())
    _patch_snap(monkeypatch)
    monkeypatch.setattr(em, "_limit_days_map", lambda members, direction, session: {r["code"]: 2 for r in members})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/ths_pool.json")
    rows = em.em_zt_pool("20261014")
    assert [r["code"] for r in rows] == ["603096", "000668"], "5 板在前;14天10板 走日线现算得 2 板"
    first = rows[0]
    assert first["first_seal"] == "09:30:15" and first["seal_fund"] == 9.83e6 and first["break_times"] == 3
    assert first["price"] == 20.97 and first["amount"] == 6.4e7 and first["float_cap"] == 1.19e10
    assert first["limit_days"] == 5 and first["zt_stat"] == "5板", "5天5板 是白拿的,不该再花一次日线"
    assert rows[1]["limit_days"] == 2 and rows[1]["zt_stat"] == "2板"
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="ths_data_api+tencent", ep={"id": "em_zt_pool"}, args={"date": "20261014"}))
    # 这一份没有行业(降级链 + 行业映射给的是空)⇒ 如实记缺口,不编
    assert any(m["field"] == "pool_industry" for m in out["missing"]), out["missing"]
    # 降级要看得见:信封上留一条 pool_source_note,别让人只从 09:30:15 / 09:30 的差别去猜
    src_note = next(e for e in out["evidence"] if e["field"] == "pool_source_note")
    assert "同花顺官方涨停池没回" in src_note["value"], src_note
    one = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "603096"}
    assert one["pool_first_seal"]["value"] == "09:30:15" and one["pool_price"]["value"] == 20.97 and one["pool_amount"]["value"] == 6.4e7
    assert one["pool_limit_days"]["note"].startswith("603096 新经典 5板 首封 09:30:15"), "note 头两个 token 是代码 / 名称"
    # 🔴 行业缺失时 note 里**不占位**:占位会被下游读成行业(线上把「5板」显示进了行业列)
    assert "pool_industry" not in one and "603096 新经典 5板" in one["pool_limit_days"]["note"]


def test_zt_pool_falls_back_to_harden_and_reports_missing_columns(monkeypatch):
    """官方与 dataapi 都没回 ⇒ 退题材接口:题材还在,首封 / 封单额 / 开板次数如实记缺口,价格成交额仍由快照补齐。"""
    _session(monkeypatch, "2026-10-14")
    _no_official(monkeypatch)
    _no_industry(monkeypatch)
    monkeypatch.setattr("sources.ths.ths_limit_up_pool", lambda d: (_ for _ in ()).throw(ConnectionError("data.10jqka timeout")))
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: _harden_rows())
    _patch_snap(monkeypatch)
    monkeypatch.setattr(em, "_limit_days_map", lambda members, direction, session: {"603096": 2})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/ths_harden.json")
    rows = em.em_zt_pool("20261014")
    assert [r["code"] for r in rows] == ["603096", "000668"]
    first = rows[0]
    assert first["price"] == 20.97 and first["amount"] == 6.4e7, "🔴 线上回归:价格 / 成交额必须由快照补上,不能整列空白"
    assert first["first_seal"] == "" and first["seal_fund"] is None
    assert "data.10jqka" in first["_fallback_from"]
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="ths_zx+tencent", ep={"id": "em_zt_pool"}, args={"date": "20261014"}))
    assert out["status"] == "partial"
    for field in ("pool_seal_fund", "pool_first_seal", "pool_break_times", "pool_industry"):
        assert any(m["field"] == field for m in out["missing"]), field
    assert any(e["field"] == "limit_up_reason_covered" and e["value"] == 2 for e in out["evidence"])
    assert "图书出版" in next(e for e in out["evidence"] if e.get("record_key") == "603096")["note"]


def test_zt_pool_refuses_when_ths_date_mismatches(monkeypatch):
    """上游对非交易日回最近一个交易日的池子 ⇒ 逐行核对日期,对不上就当这一天没有,而不是拿别的日子冒充。"""
    from sources._http import DataNotAvailable
    monkeypatch.setattr(em, "http_json", lambda url, **k: {"errocode": 0, "data": _harden_rows()})   # date 是 10-14
    with pytest.raises(DataNotAvailable):
        em._ths_harden_rows("20261010")


def test_dt_pool_from_snapshot_uses_limit_down_price(monkeypatch):
    """跌停池:快照里 is_limit_down(最新价 = 跌停价)的那批;连跌天数由日线现算,没有封单也不编。"""
    from sources import tencent_rank
    snap = {"rows": [{"code": "sh600001", "name": "甲", "price": 9.0, "pct": -10.0, "is_limit_down": True, "amount": 2e8, "turnover_rate": 1.2, "float_cap": 5e9, "limit_pct": 10.0},
                     {"code": "sz000001", "name": "乙", "price": 3.0, "pct": -10.0, "is_limit_down": True, "amount": 9e8, "turnover_rate": 2.0, "float_cap": 1e9, "limit_pct": 10.0},
                     {"code": "sh600002", "name": "丙", "price": 9.5, "pct": -5.0, "is_limit_down": False, "amount": 1e8, "turnover_rate": 0.5, "float_cap": 1e9, "limit_pct": 10.0}],
            "total": 3, "failed_pages": []}
    monkeypatch.setattr(tencent_rank, "cn_market_snapshot", lambda **_k: snap)
    _session(monkeypatch, "2026-10-14")
    monkeypatch.setattr(em, "_limit_days_map", lambda members, direction, session: {"000001": 1})
    rows = em.em_dt_pool("20261014")
    assert [r["code"] for r in rows] == ["000001", "600001"], "按成交额降序"
    assert rows[0]["dt_days"] == 1 and rows[1]["dt_days"] is None
    assert "腾讯快照口径" in rows[0]["_source_notes"] and "含 ST" in rows[0]["_source_notes"]
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="tencent_rank", ep={"id": "em_dt_pool"}, args={"date": "20261014"}))
    assert out["status"] == "partial" and "池里 2 只" not in str(out["missing"])


def test_yzt_pool_uses_prev_session_list_and_today_quotes(monkeypatch):
    """昨日涨停池:名单来自上一交易日(同花顺),价格 / 涨跌是**当天**的(腾讯快照),按当天涨跌幅排。"""
    monkeypatch.setattr(em, "_snapshot_session", lambda: "2026-10-14")
    monkeypatch.setattr(em, "_prev_session", lambda s: "2026-10-13")
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: ([{**r, "date": "2026-10-13"} for r in _harden_rows()]) if d == "20261013" else [])
    monkeypatch.setattr(em, "_tx_snapshot_by_code", lambda: {"603096": {"price": 21.5, "pct": 2.5, "turnover_rate": 3.1, "amplitude": 4.0},
                                                             "000668": {"price": 22.0, "pct": -1.2, "turnover_rate": 1.0, "amplitude": 2.0}})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/ths.json")
    rows = em.em_yzt_pool("20261014")
    assert [r["code"] for r in rows] == ["603096", "000668"], "按当天涨跌幅降序"
    assert rows[0]["price"] == 21.5 and rows[0]["pct"] == 2.5 and rows[0]["y_date"] == "2026-10-13"
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="ths_zx+tencent", ep={"id": "em_yzt_pool"}, args={"date": "20261014"}))
    # 昨日涨停池的规格里**本来就没有**封板资金这一列 ⇒ 不该报这个缺口(报出来是噪音,还会把整块标成 partial)
    assert "status" not in out, out.get("missing")
    assert not out["missing"]


def test_yzt_pool_historical_day_prices_from_tdx_not_snapshot(monkeypatch):
    """🔴 盘中复盘上一个交易日(2026-10-16 盘中看 10-15,线上实测):腾讯快照口径只有当前数据日,
    那天的涨跌快照给不了 —— 必须走**通达信盘后包**现算,而且**一次都不该拉快照**(27 页的活白干)。"""
    monkeypatch.setattr(em, "_snapshot_session", lambda: "2026-10-16")
    monkeypatch.setattr(em, "_prev_session", lambda s: "2026-10-14")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: [{"code": "603096", "name": "新经典", "limit_days": 3, "first_seal": "09:31", "reason": "图书出版"},
                                                                          {"code": "000668", "name": "荣丰控股", "limit_days": 1, "first_seal": "10:02", "reason": ""}])
    monkeypatch.setattr(em, "_tx_snapshot_by_code", lambda pre=None: (_ for _ in ()).throw(AssertionError("历史日不该拉腾讯快照")))
    monkeypatch.setattr(em, "_tdx_day_quotes", lambda d: {"603096": {"name": "新经典", "price": 20.97, "pct": 9.99},
                                                          "000668": {"name": "荣丰控股", "price": 22.0, "pct": -3.5}})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/fuyao.json")
    rows = em.em_yzt_pool("20261015")
    assert [r["code"] for r in rows] == ["603096", "000668"], "按那天的涨跌幅降序"
    assert rows[0]["pct"] == 9.99 and rows[0]["price"] == 20.97 and rows[0]["y_limit_days"] == 3
    assert rows[0]["y_date"] == "2026-10-14" and rows[0]["turnover"] is None, "换手这一路没有,不编"
    assert "通达信盘后包" in rows[0]["_source_notes"]


def test_yzt_pool_historical_day_tdx_down_keeps_list(monkeypatch):
    """盘后包没发布 / 下载失败:名单与连板数照给,涨跌留空并写清原因(不编、也不整块丢)。"""
    monkeypatch.setattr(em, "_snapshot_session", lambda: "2026-10-16")
    monkeypatch.setattr(em, "_prev_session", lambda s: "2026-10-14")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: [{"code": "603096", "name": "新经典", "limit_days": 2, "first_seal": "09:31", "reason": ""}])
    monkeypatch.setattr(em, "_tx_snapshot_by_code", lambda pre=None: (_ for _ in ()).throw(AssertionError("历史日不该拉腾讯快照")))
    monkeypatch.setattr(em, "_tdx_day_quotes", lambda d: (_ for _ in ()).throw(ValueError("2026-10-15 没有通达信盘后包")))
    monkeypatch.setattr(em, "last_raw_ref", lambda: None)
    rows = em.em_yzt_pool("20261015")
    assert rows[0]["code"] == "603096" and rows[0]["y_limit_days"] == 2
    assert rows[0]["pct"] is None and rows[0]["price"] is None
    assert "没取到" in rows[0]["_source_notes"] and "盘后包" in rows[0]["_source_notes"]


def test_zt_pool_falls_back_to_snapshot_when_ths_is_down(monkeypatch):
    """官方 + 同花顺两个接口都不可达:池子退腾讯快照(涨跌停价判定),题材归因留空并写进 missing。
    ⚠️ 这份池子的价格 / 成交额是快照自己的,不另拉第二遍(27 页的活不干两次)。"""
    from sources import tencent_rank
    snap = {"rows": [{"code": "sh600001", "name": "甲", "price": 11.0, "pct": 10.0, "is_limit_up": True, "amount": 5e8, "turnover_rate": 3.0, "float_cap": 6e9, "limit_pct": 10.0},
                     {"code": "sz000002", "name": "乙", "price": 5.0, "pct": 3.0, "is_limit_up": False, "amount": 1e8, "turnover_rate": 1.0, "float_cap": 1e9, "limit_pct": 10.0}],
            "total": 2, "failed_pages": []}
    calls = []
    monkeypatch.setattr(tencent_rank, "cn_market_snapshot", lambda **_k: calls.append(1) or snap)
    _session(monkeypatch, "2026-10-14")
    _no_official(monkeypatch)
    _no_industry(monkeypatch)
    monkeypatch.setattr("sources.ths.ths_limit_up_pool", lambda d: (_ for _ in ()).throw(ConnectionError("data.10jqka timeout")))
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: (_ for _ in ()).throw(ConnectionError("zx.10jqka timeout")))
    monkeypatch.setattr(em, "_limit_days_map", lambda members, direction, session: {"600001": 1})
    monkeypatch.setattr(em, "last_raw_ref", lambda: None)
    rows = em.em_zt_pool("20261014")
    assert [r["code"] for r in rows] == ["600001"], "只有封板的进池子"
    assert rows[0]["reason"] == "" and rows[0]["limit_days"] == 1 and "zx.10jqka" in rows[0].get("_fallback_from", "")
    assert rows[0]["price"] == 11.0 and rows[0]["amount"] == 5e8, "价格 / 成交额用这一份快照,不再拉第二遍"
    assert len(calls) == 1, f"降级路径只拉一次全市场快照,实测拉了 {len(calls)} 次"
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="tencent_rank", ep={"id": "em_zt_pool"}, args={"date": "20261014"}))
    assert any(m["field"] == "limit_up_reason" and "腾讯快照兜底" in m["reason"] for m in out["missing"])


def test_snapshot_fallback_reports_failed_pages(monkeypatch):
    """🔴 快照要翻 27 页:有页没取到时,池子家数是**近似值(偏小)** —— note 必须说出来。

    以前这条信息在降级路径上**被丢掉**(`_tx_snapshot_by_code` 只回 rows),页面就把缺页的家数
    当成全市场家数读(2026-10-16 全站全检;主力净额榜 / 涨跌分布早就会写这句,池子没跟上)。
    """
    from sources import tencent_rank
    snap = {"rows": [{"code": "sh600001", "name": "甲", "price": 11.0, "pct": 10.0, "is_limit_up": True, "amount": 5e8,
                      "turnover_rate": 3.0, "float_cap": 6e9, "limit_pct": 10.0}],
            "total": 1, "failed_pages": [3, 7, 19]}
    monkeypatch.setattr(tencent_rank, "cn_market_snapshot", lambda **_k: snap)
    _session(monkeypatch, "2026-10-14")
    _no_official(monkeypatch)
    _no_industry(monkeypatch)
    monkeypatch.setattr("sources.ths.ths_limit_up_pool", lambda d: (_ for _ in ()).throw(ConnectionError("timeout")))
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: (_ for _ in ()).throw(ConnectionError("timeout")))
    monkeypatch.setattr(em, "_limit_days_map", lambda members, direction, session: {})
    monkeypatch.setattr(em, "last_raw_ref", lambda: None)
    rows = em.em_zt_pool("20261014")
    assert rows and "3 页没取到" in rows[0]["_source_notes"] and "近似值" in rows[0]["_source_notes"]


def test_zb_pool_default_date_is_the_data_day(monkeypatch):
    """炸板池的默认日期必须是**当前数据日**(`_pool_default_date`),不是本机今天。

    盘前 / 周末 / 长假里按"今天"去要会被上游如实拒绝,整块报"还没到 09:25" —— 同页另外三个池
    都走 `_pool_default_date`,只有炸板池漏了(2026-10-16 全站全检)。
    """
    seen = {}
    monkeypatch.setattr(em, "_pool_default_date", lambda: "20261014")
    monkeypatch.setattr(em, "_em_zt_api", lambda api, sort, date: seen.update(api=api, date=date) or [])
    em.em_zb_pool()
    assert seen["date"] == "20261014", "默认日期要取数据日"
    # 显式给了日期就用给的(不要覆盖调用方)
    em.em_zb_pool("20261010")
    assert seen["date"] == "20261010"


def test_zt_pool_never_serves_yesterday_for_an_unopened_today(monkeypatch):
    """🔴 官方池对"今天还没开盘"的请求会回**最近一个交易日**的池子,而响应里没有数据日可核
    (实测 2026-10-16 00:14 请求 10-16,拿到的 36 只是 10-15 的;`timestamp` 只是请求时刻)。
    ⇒ 必须按我们自己的数据日把关:比当前数据日更晚的日期一律拒答,绝不拿昨天的池子冒充今天。"""
    from sources import fuyao
    from sources._http import DataNotAvailable
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool", lambda d, **k: _official_rows())   # 官方"有数据"(其实是昨天的)
    _no_industry(monkeypatch)
    _patch_snap(monkeypatch, _SNAP_FOR_OFFICIAL)
    monkeypatch.setattr(em, "_snapshot_session", lambda: "2026-10-15")
    monkeypatch.setattr(em, "last_raw_ref", lambda: None)
    assert em.em_zt_pool("20261015"), "当前数据日本身照常"
    with pytest.raises(DataNotAvailable):
        em.em_zt_pool("20261016")            # 盘前/未来:这一天还没有数据
    with pytest.raises(DataNotAvailable):
        em.em_zt_pool("20261130")


def test_yzt_pool_fills_y_limit_days_from_official_prev_pool(monkeypatch):
    """昨日涨停池的**名单 + y_limit_days**都取官方上一交易日池子 —— 复盘页「晋级」卡的四个分层格子按它算;
    以前连板数固定留空(四个格子全空),名单还依赖会抖动的 `zx.10jqka`(2026-10-16 复核)。"""
    _session(monkeypatch, "2026-10-14")
    monkeypatch.setattr(em, "_prev_session", lambda s: "2026-10-13")
    monkeypatch.setattr("sources.fuyao_pool.limit_up_pool",
                        lambda d, **k: [{"code": "603096", "name": "新经典", "limit_days": 3, "first_seal": "09:31", "reason": "图书出版"},
                                        {"code": "000668", "name": "荣丰控股", "limit_days": 1, "first_seal": "10:02", "reason": "控制权变更"}])
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: _harden_rows())
    _patch_snap(monkeypatch)
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/ths.json")
    rows = em.em_yzt_pool("20261014")
    by = {r["code"]: r for r in rows}
    assert by["603096"]["y_limit_days"] == 3 and by["000668"]["y_limit_days"] == 1
    assert "官方上一交易日(2026-10-13)池子 2 只" in rows[0]["_source_notes"]
    assert by["603096"]["y_first_seal"] == "09:31" and by["603096"]["reason"] == "图书出版", "昨日首封 / 题材也一并拿到"
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="ths_zx+tencent", ep={"id": "em_yzt_pool"}, args={"date": "20261014"}))
    assert any(e["field"] == "pool_y_limit_days" and e["value"] == 3 for e in out["evidence"])


def test_yzt_pool_notes_when_official_prev_pool_unavailable(monkeypatch):
    """官方上一交易日池子取不到时:回落 `zx.10jqka` 名单,y_limit_days 留空 + note,不编板数。"""
    _session(monkeypatch, "2026-10-14")
    monkeypatch.setattr(em, "_prev_session", lambda s: "2026-10-13")
    monkeypatch.setattr(em, "_ths_harden_rows", lambda d: _harden_rows())
    _patch_snap(monkeypatch)
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/ths.json")
    rows = em.em_yzt_pool("20261014")
    assert all(r["y_limit_days"] is None for r in rows)
    assert "回落同花顺涨停揭秘" in rows[0]["_source_notes"]


def test_sentiment_adds_official_board_stats(monkeypatch):
    """打板情绪里带上官方统计:封板率 / 触及涨停 / 档位家数与档位晋级率 / 精确连板家数。"""
    from sources import fuyao
    monkeypatch.setattr(em, "em_zt_pool", lambda d: [{"code": "600001", "name": "甲", "pct": 10.0}])
    monkeypatch.setattr(em, "em_dt_pool", lambda d: [])
    monkeypatch.setattr(fuyao, "break_stats", lambda d: (7, [{"thscode": "000001.SZ"}], ["炸板池:同花顺官方接口(近 1 只,含炸板次数 open_times)"]))
    monkeypatch.setattr(fuyao, "limit_up_statistics", lambda d: {
        "seal_rate": 0.8372093023255814, "open_stock_count": 7, "limit_up_stock_count": 36, "touched_limit_up_stock_count": 43,
        "page_boards": [{"board_level": "one", "stock_count": 30, "promotion_rate": None},
                        {"board_level": "five_plus", "stock_count": 2, "promotion_rate": 0.67}],
        "exact_boards": [{"board_num": 5, "stock_count": 2}]})
    r = em.limit_up_sentiment("20261015")
    assert r["seal_rate"] == 0.8372093023255814 and r["touched_count"] == 43 and len(r["board_stats"]) == 2
    out = MP.em_limit_up_sentiment(r, _ctx(symbol="MARKET", market="CN", source="fuyao+tencent", ep={"id": "em_limit_up_sentiment"}))
    fields = {e["field"]: e for e in out["evidence"]}
    assert fields["limit_up_seal_rate"]["value"] == 0.8372 and "同花顺官方口径" in fields["limit_up_seal_rate"]["note"]
    assert fields["limit_up_touched_count"]["value"] == 43
    assert fields["board_stock_count"]["value"] == 2 and fields["board_stock_count"]["record_key"] == "board|five_plus"
    rate = [e for e in out["evidence"] if e["field"] == "board_promotion_rate"]
    assert [e["record_key"] for e in rate] == ["board|five_plus"], "首板那档 promotion_rate 为 null,不写"
    assert fields["board_exact_count"]["value"] == 2 and fields["board_exact_count"]["record_key"] == "board_num|5"


def test_dt_pool_from_official_has_first_last_limit_time(monkeypatch):
    """跌停池主源=官方:带**首次 / 最后跌停时间**;口径差异(不含 ST)写进 note。"""
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.limit_down_pool",
                        lambda d, **k: [{"code": "603344", "name": "星德胜", "price": 19.85, "pct": -9.9773, "turnover": 9.96,
                                         "first_limit_time": "13:22", "last_limit_time": "14:54"}])
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/dt.json")
    rows = em.em_dt_pool("20261015")
    assert rows[0]["first_limit_time"] == "13:22" and rows[0]["last_limit_time"] == "14:54"
    assert "官方口径" in rows[0]["_source_notes"] and "不含 ST" in rows[0]["_source_notes"]
    out = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="fuyao+tencent_rank", ep={"id": "em_dt_pool"}, args={"date": "20261015"}))
    one = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "603344"}
    assert one["pool_dt_first_time"]["value"] == "13:22" and one["pool_dt_last_time"]["value"] == "14:54"
    assert one["pool_change_pct"]["note"].startswith("603344 星德胜 首次跌停 13:22 最后跌停 14:54"), one["pool_change_pct"]["note"]
    # 官方没有连跌天数 ⇒ 不报这个缺口(那一列页面上也没有)
    assert not any(m["field"] == "pool_limit_down_days" for m in out["missing"])


def test_dt_pool_refuses_dates_after_session(monkeypatch):
    """跌停池同样按自己的数据日把关:比当前数据日更晚的日期拒答(官方会把昨天的回给你)。"""
    from sources._http import DataNotAvailable
    _session(monkeypatch, "2026-10-15")
    with pytest.raises(DataNotAvailable):
        em.em_dt_pool("20261016")


def test_hot_rank_from_official_with_heat(monkeypatch):
    """人气榜主源=官方热股榜:排名 / 热度值 / 排名变化进证据,价格由腾讯快照补。"""
    from sources import tencent_rank
    monkeypatch.setattr("sources.fuyao_pool.hot_stock_list",
                        lambda period="day", limit=100: [{"code": "601811", "name": "新华文轩", "rank": 1, "heat": 4034297.0,
                                                          "rank_chg": 0, "rank_trend": "flat"},
                                                         {"code": "002343", "name": "慈文传媒", "rank": 2, "heat": 100.0, "rank_chg": 3, "rank_trend": "up"}])
    monkeypatch.setattr(tencent_rank, "quote_snapshot",
                        lambda codes, timeout=12: {"sh601811": {"name": "新华文轩", "price": 25.58, "pct": 10.02},
                                                   "sz002343": {"name": "慈文传媒", "price": 8.91, "pct": 10.0}})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/hot.json")
    rows = em.em_hot_rank(20)
    assert [r["code"] for r in rows] == ["601811", "002343"] and rows[0]["price"] == 25.58
    out = MP.em_hot_rank(rows, _ctx(symbol="MARKET", market="CN", source="fuyao+emappdata+tencent", ep={"id": "em_hot_rank"}, args={"top": 20}))
    one = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "601811"}
    assert one["hot_rank"]["value"] == 1 and one["hot_heat"]["value"] == 4034297.0 and one["price"]["value"] == 25.58


def test_dragon_tiger_from_official_converts_yuan_to_wan(monkeypatch):
    """龙虎榜主源=官方:净买额从**元**换成万元(与东财口径一致),游资净买 / 人气排名进 note。"""
    _session(monkeypatch, "2026-10-15")
    monkeypatch.setattr("sources.fuyao_pool.dragon_tiger_list",
                        lambda d, board_type="all": {"trade_date": "2026-10-15", "stock_count": 60, "count": 62, "hot_money": [],
                                                     "stocks": [{"ticker": "601811", "name": "新华文轩", "limit_reason": "出版传媒+数字教育",
                                                                 "change": 0.100215, "net_value": 13010396.86, "buy_value": 141653520.77,
                                                                 "sell_value": 128643123.91, "hot_money_net_value": -17512059.24, "hot_rank": 1.0,
                                                                 "concept_list": [{"name": "文化传媒概念"}]}]})
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/dt2.json")
    r = em.daily_dragon_tiger("2026-10-15")
    s0 = r["stocks"][0]
    assert s0["net_buy_wan"] == round(13010396.86 / 1e4, 2) and s0["change_pct"] == 10.02
    assert s0["hot_money_net_wan"] == round(-17512059.24 / 1e4, 2) and s0["hot_rank"] == 1.0
    out = MP.em_daily_dragon_tiger(r, _ctx(symbol="MARKET", market="CN", source="fuyao+eastmoney", ep={"id": "em_daily_dragon_tiger"}, args={"trade_date": "2026-10-15"}))
    ev = [e for e in out["evidence"] if e["field"] == "dragon_tiger_market_net_buy"][0]
    assert ev["value"] == round(13010396.86 / 1e4, 2) and "游资净买" in ev["note"] and "人气第 1 名" in ev["note"]
    assert any(e["field"] == "dragon_tiger_market_hot_money_net" for e in out["evidence"])


def test_dragon_tiger_falls_back_to_previous_session_when_today_not_published(monkeypatch):
    """今天的龙虎榜盘后才发布:盘中请求"今天"空手 ⇒ 退最近一个有数据的交易日并标明(不冒充今天)。

    🔴 前端按「数据日 ≠ 业务日」把回落标出来(卡头),映射层要把回落说明摆进 count 证据的 note;
    发布日期落到 `date`(证据 period 用它),`fallback_from` 记录请求日。"""
    monkeypatch.setattr(em, "_today", lambda: "2026-10-16")          # 周五盘中,请求"今天"
    monkeypatch.setattr(em, "eastmoney_datacenter", lambda *a, **k: [])   # 今天东财也还没有
    calls: list = []

    def _fake_off(d, board_type="all"):
        calls.append(d)
        if d == "2026-10-16":
            return {"trade_date": d, "stocks": [], "stock_count": 0, "hot_money": []}
        return {"trade_date": d, "stock_count": 1, "hot_money": [],
                "stocks": [{"ticker": "601811", "name": "新华文轩", "limit_reason": "出版传媒", "change": 0.1, "net_value": 1.3e7}]}
    monkeypatch.setattr("sources.fuyao_pool.dragon_tiger_list", _fake_off)
    monkeypatch.setattr(em, "last_raw_ref", lambda: "raw/dt.json")
    r = em.daily_dragon_tiger("2026-10-16")
    assert calls == ["2026-10-16", "2026-10-15"], calls     # 周五的前一天(周四)直接有数据
    assert r["date"] == "2026-10-15" and r["fallback_from"] == "2026-10-16"
    assert "今天的龙虎榜盘后才发布" in r["note"] and "2026-10-15" in r["note"]
    out = MP.em_daily_dragon_tiger(r, _ctx(symbol="MARKET", market="CN", source="fuyao+eastmoney", ep={"id": "em_daily_dragon_tiger"}, args={"trade_date": "2026-10-16"}))
    one = {e["field"]: e for e in out["evidence"] if not e.get("record_key")}
    assert one["dragon_tiger_market_count"]["value"] == 1 and one["dragon_tiger_market_count"]["period"] == "2026-10-15", one
    assert "盘后才发布" in one["dragon_tiger_market_count"]["note"], one
    assert out.get("status") != "partial", out


def test_dragon_tiger_no_fallback_for_historical_empty_day(monkeypatch):
    """历史日空手就是那一天没有榜单(非交易日 / 超出保留期)⇒ **不回落**,别拿别的日子冒充。"""
    monkeypatch.setattr(em, "_today", lambda: "2026-10-16")
    monkeypatch.setattr("sources.fuyao_pool.dragon_tiger_list", lambda d, board_type="all": {"trade_date": d, "stocks": [], "stock_count": 0})
    monkeypatch.setattr(em, "eastmoney_datacenter", lambda *a, **k: [])
    r = em.daily_dragon_tiger("2026-10-12")
    assert r["total_records"] == 0 and "fallback_from" not in r
    assert "无数据" in r["note"]


def test_sentiment_keeps_break_board_as_missing_not_zero(monkeypatch):
    """炸板数没有可达替代源:zb_count 为 None + missing,绝不写 0(写 0 = "今天没有炸板",是错的)。"""
    monkeypatch.setattr(em, "em_zt_pool", lambda d: [{"code": "603096", "name": "甲", "pct": 10.0}])
    monkeypatch.setattr(em, "em_dt_pool", lambda d: [{"code": "600001", "name": "乙", "pct": -10.0}])
    r = em.limit_up_sentiment("20261014")
    assert r["zt_count"] == 1 and r["dt_count"] == 1 and r["zb_count"] is None
    out = MP.em_limit_up_sentiment(r, _ctx(symbol="MARKET", market="CN", source="ths_zx+tencent", ep={"id": "em_limit_up_sentiment"}))
    assert out["status"] == "partial"
    assert not any(e["field"] == "break_board_count" for e in out["evidence"])
    assert any(m["field"] == "break_board_count" and "炸板" in m["reason"] for m in out["missing"])
    # 跌停池取不到时:涨停侧照常,跌停记 0?—— 不,记进 note 由映射层交代
    monkeypatch.setattr(em, "em_dt_pool", lambda d: (_ for _ in ()).throw(ConnectionError("x")))
    r2 = em.limit_up_sentiment("20261014")
    assert r2["zt_count"] == 1 and r2["dt_count"] == 0 and any("跌停池没取到" in n for n in r2["notes"])
