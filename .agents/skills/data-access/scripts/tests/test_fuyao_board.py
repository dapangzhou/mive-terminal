"""连板天梯 / 竞价风向标 / 当日异动原因(sources/fuyao_board.py)离线测试。不联网。"""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import fuyao, fuyao_board as FB  # noqa: E402
from test_registry_sources import _ctx  # noqa: E402


class _Resp:
    status_code = 200

    def __init__(self, payload):
        self._payload = payload

    def json(self):
        return self._payload

    def raise_for_status(self):
        return None


def _patch(payloads: dict):
    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        path = url.replace(fuyao.BASE, "")
        if path not in payloads:
            raise AssertionError(f"未预期的请求:{path}")
        return _Resp(payloads[path])
    fuyao.http_get = fake_get


LADDER = {"code": 0, "data": {
    "timestamp": 1, "window": {"length": 30, "date_list": ["2026-10-15", "2026-10-14", "2026-10-13"],
                               "board_caps": {"two_board": 4, "three_board": 4}},
    "item": [
        {"date": "2026-10-15", "boards": {"two_board": [
            {"thscode": "605189.SH", "ticker": "605189", "name": "富春染织", "board_num": 2, "seal_nextday": None, "sign_level": 0},
            {"thscode": "601811.SH", "ticker": "601811", "name": "新华文轩", "board_num": 2, "seal_nextday": None, "sign_level": 0}],
            "three_board": [{"thscode": "000530.SZ", "ticker": "000530", "name": "冰山冷热", "board_num": 3, "seal_nextday": None}]}},
        {"date": "2026-10-14", "boards": {"two_board": [
            {"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒", "board_num": 2, "seal_nextday": True},
            {"thscode": "002696.SZ", "ticker": "002696", "name": "百洋股份", "board_num": 2, "seal_nextday": False}]}},
    ]}}


def test_ladder_map_家数_成员_次日晋级率():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/special-data/limit-up-ladder": LADDER})
        rows = FB.fuyao_ladder()
        assert rows["dates"][:2] == ["2026-10-15", "2026-10-14"]
        out = FB.fuyao_ladder_map(rows, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_ladder"}))
        evs = {(e["field"], e.get("record_key")): e for e in out["evidence"]}
        c = evs[("board_ladder_count", "ladder|2026-10-15|two_board")]
        assert c["value"] == 2 and "富春染织" in c["note"], c
        r = evs[("board_ladder_nextday_rate", "ladder_next|2026-10-14|two_board")]
        assert r["value"] == 0.5 and "1/2" in r["note"], r
        # 最新一天没有 seal_nextday ⇒ 不给晋级率(不知道,不写 0)
        assert ("board_ladder_nextday_rate", "ladder_next|2026-10-15|two_board") not in evs
        assert out["extra"]["dates"][0] == "2026-10-15"
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_ladder_map_空数据如实报错():
    out = FB.fuyao_ladder_map({}, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_ladder"}))
    assert out["status"] == "failed" and "连板天梯为空" in out["reason"]


def test_auction_基准_标签进note():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/auction/short-term-benchmark": {"code": 0, "data": {
            "date": "2026-10-15", "date_ms": 1, "item": [
                {"thscode": "601811.SH", "ticker": "601811", "name": "新华文轩", "auction_pct": -2.2366, "tags": ["出版", "知识产权保护"]}]}}})
        got = FB.fuyao_auction("2026-10-15")
        assert got["date"] == "2026-10-15" and got["fallback_date"] is None and len(got["items"]) == 1
        out = FB.fuyao_auction_map(got, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_auction"}))
        one = next(e for e in out["evidence"] if e["field"] == "auction_pct")
        assert one["value"] == -2.2366 and "新华文轩" in one["note"] and "知识产权保护" in one["note"]
        count = next(e for e in out["evidence"] if e["field"] == "auction_benchmark_count")
        assert count["value"] == 1 and "竞价基准日 2026-10-15" in count["note"]
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_auction_当天还没出时退上一交易日并标明():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        # 问 10-16(竞价还没出),日期表里比它小的最大是 10-15 ⇒ 退到 10-15
        _patch({"/api/a-share/auction/short-term-benchmark": {"code": 0, "data": {"date": "", "item": []}},
                "/api/a-share/special-data/auction-opportunity-dates": {"code": 0, "data": {"dates": ["2026-10-15"]}}})
        got = FB.fuyao_auction("2026-10-16")
        assert got["asked_date"] == "2026-10-16" and got["fallback_date"] == "2026-10-15" and got["items"] == []
        out = FB.fuyao_auction_map(got, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_auction"}))
        # 退到的这一天也没数据 ⇒ 如实说"还没有",不写 0
        assert out["status"] == "partial" and "还没有竞价基准" in out["reason"], out
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_异动原因_逐条证据_空则说明():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/special-data/anomaly-analysis-list": {"code": 0, "data": {
            "timestamp": 1, "item": [{"stock_code": "601811", "stock_name": "新华文轩",
                                      "analysis_content": "出版传媒+数字教育", "keyword_list": ["出版", "传媒"]}]}}})
        rows = FB.fuyao_anomaly()
        assert rows[0]["code"] == "601811" and rows[0]["keywords"] == ["出版", "传媒"]
        out = FB.fuyao_anomaly_map(rows, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_anomaly"}))
        one = next(e for e in out["evidence"] if e["field"] == "anomaly_reason")
        assert one["record_key"] == "601811" and "出版" in one["note"]
        empty = FB.fuyao_anomaly_map([], _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_anomaly"}))
        assert empty["status"] == "partial" and "只给当日" in empty["reason"]
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)

def test_竞价基准补未匹配与量比_未就绪时如实说明():
    """基准那几只再补一次**竞价快照**(未匹配量 / 量比 / 竞价额);not_ready 时说明,不当 0。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/auction/short-term-benchmark": {"code": 0, "data": {
                    "date": "2026-10-15", "item": [{"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒",
                                                    "auction_pct": 10.0, "tags": ["影视院线"]}]}},
                "/api/a-share/auction/snapshot": {"code": 0, "data": {
                    "auction_phase": "closed", "data_status": "ready", "total": 1, "item": [
                        {"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒", "auction_price": 8.91, "auction_pct": 10.0,
                         "auction_amount": 4.5e7, "auction_unmatched": 1426.0, "auction_volume_ratio": 1.0634}]}}})
        got = FB.fuyao_auction("2026-10-15")
        assert got["items"][0]["unmatched"] == 1426.0 and got["items"][0]["volume_ratio"] == 1.0634
        out = FB.fuyao_auction_map(got, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_auction"}))
        evs = {e["field"]: e for e in out["evidence"] if e.get("record_key") == "002343"}
        assert evs["auction_unmatched"]["value"] == 1426.0 and evs["auction_unmatched"]["unit"] == "手"
        assert evs["auction_volume_ratio"]["value"] == 1.0634 and evs["auction_volume_ratio"]["unit"] == "倍"
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_竞价快照没就绪时不写0_补数失败也不拖垮基准():
    original_merge_items = [{"code": "002343", "name": "慈文传媒", "auction_pct": 10.0, "tags": []}]
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        # not_ready:快照字段缺失 ⇒ 不补,并在说明里讲清
        _patch({"/api/a-share/auction/short-term-benchmark": {"code": 0, "data": {
                    "date": "2026-10-15", "item": [{"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒", "auction_pct": 10.0, "tags": []}]}},
                "/api/a-share/auction/snapshot": {"code": 0, "data": {"auction_phase": "pre_open", "data_status": "not_ready", "total": 1, "item": [
                    {"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒"}]}}})
        got = FB.fuyao_auction("2026-10-15")
        assert got["items"][0]["unmatched"] is None and "not_ready" in got["snapshot_note"], got
        # 快照接口整个挂掉:基准本体不受影响,只留一句说明
        _patch({"/api/a-share/auction/short-term-benchmark": {"code": 0, "data": {
                    "date": "2026-10-15", "item": [{"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒", "auction_pct": 10.0, "tags": []}]}}})
        got2 = FB.fuyao_auction("2026-10-15")
        assert got2["items"][0]["auction_pct"] == 10.0 and "竞价快照没取到" in got2["snapshot_note"], got2
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_人气飙升榜_取数与映射_rank_change为null时不编造():
    """飙升榜(官方 skyrocket-list):heat 是字符串、rank_change 可为 null —— 逐只进证据,只数进整体,口径写在 note 里。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/special-data/skyrocket-list": {"code": 0, "data": {
            "timestamp": 1748102400000, "item": [
                {"thscode": "002460.SZ", "ticker": "002460", "name": "赣锋锂业", "rank": 1,
                 "heat": "29639.3", "rank_change": 7, "rank_trend": "up"},
                {"thscode": "000001.SZ", "ticker": "000001", "name": "平安银行", "rank": 2,
                 "heat": "8123", "rank_change": None, "rank_trend": "flat"}]}}})
        rows = FB.fuyao_hot_surge(30)
        assert [r["code"] for r in rows] == ["002460", "000001"]
        assert rows[0]["heat"] == 29639.3 and rows[1]["rank_chg"] is None
        out = FB.fuyao_hot_surge_map(rows, _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_hot_surge"}))
        one = next(e for e in out["evidence"] if e["field"] == "hot_surge_heat" and e["record_key"] == "002460")
        assert "排名 1" in one["note"] and "排名变化 +7 名" in one["note"] and "趋势 up" in one["note"]
        two = next(e for e in out["evidence"] if e["field"] == "hot_surge_heat" and e["record_key"] == "000001")
        assert "排名变化" not in two["note"], "上游没给排名变化时不能编一个 0"
        # ⚠️ 只有当前值,这一点必须写进说明(页面与提示词都按此刻快照读)
        cnt = next(e for e in out["evidence"] if e["field"] == "hot_surge_count")
        assert "只有当前值" in cnt["note"]
        empty = FB.fuyao_hot_surge_map([], _ctx(symbol="MARKET", market="CN", source="fuyao", ep={"id": "fuyao_hot_surge"}))
        assert empty["status"] == "partial" and "空的" in empty["reason"], empty
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)
