"""集装箱运价指数(第 13 层出口维度)离线测试:接口解析 / 逐指数隔离 / 零值当缺值 / 涨跌基点与间隔 / mapper 口径。不访问网络。"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timezone

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import mappers_shipping, shipping  # noqa: E402

NOW = datetime(2026, 10, 15, tzinfo=timezone.utc)
CTX = {"script": "container_freight_index", "symbol": "MARKET", "market": "CN", "source": "sse", "endpoint": "container_freight_index", "as_of": None, "raw_ref": None, "args": {}}


class _Resp:
    """假 http_get 响应:status_code / json() / _vra_raw_ref。"""

    def __init__(self, doc, code=200):
        self.status_code, self._doc, self._vra_raw_ref = code, doc, "raw/sse.json"

    def json(self):
        return self._doc


def _docs():
    return {
        "scfi": {"curDate": "2026-10-09", "lastDate": "2026-09-30",
                 "curIndex": {"mdate": "2026-10-09", "t": 3664.109}, "lastIndex": {"mdate": "2026-09-30", "t": 3662.2964}},
        "ccfi": {"curDate": "2026-10-09",
                 "curIndex": {"mdate": "2026-10-09", "t": 1920.0}, "lastIndex": {"mdate": "2026-09-30", "t": 1923.93}},
        "scfis": {"curDate": "2026-10-12",
                  "curIndex": {"mdate": "2026-10-12", "eu": 2264.8191, "uswc": 4700.2335},
                  "lastIndex": {"mdate": "2026-10-05", "eu": 2412.1805, "uswc": 4219.5946}},
    }


def _patch(monkeypatch, docs=None):
    d = docs if docs is not None else _docs()

    def fake_get(url, params=None, **k):
        idx = (params or {}).get("indexType")
        if idx not in d:
            raise RuntimeError(f"没有 {idx} 的假响应")
        return _Resp(d[idx])

    monkeypatch.setattr(shipping, "http_get", fake_get)


def test_freight_parse_and_mapper(monkeypatch):
    """四个读数都取到:SCFI/CCFI 综合 + SCFIS 欧洲/美西;涨跌带基点日期与真实自然日间隔。"""
    _patch(monkeypatch)
    r = shipping.container_freight_index(now=NOW)
    it = {i["key"]: i for i in r["items"]}
    assert set(it) == {"SCFI", "CCFI", "SCFIS_EU", "SCFIS_USWC"} and not r["errors"]
    assert it["SCFI"]["value"] == 3664.109 and it["SCFI"]["prev"] == 3662.2964
    assert it["SCFI"]["chg_pct"] == pytest.approx(0.05, 0.01)
    assert it["SCFIS_EU"]["value"] == 2264.8191 and it["SCFIS_EU"]["chg_pct"] == pytest.approx(-6.11, 0.05)
    assert it["SCFIS_EU"]["date"] == "2026-10-12" and it["SCFIS_EU"]["prev_date"] == "2026-10-05"
    m = mappers_shipping.container_freight_index_map(r, CTX)
    by = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    cur = by[("container_freight_index", "SCFI")]
    assert cur["value"] == 3664.109 and cur["unit"] == "点" and cur["currency"] == "n/a"
    assert cur["symbol"] == "MARKET" and cur["market"] == "CN" and cur["period"] == "2026-10-09"
    assert "每周五发布" in cur["note"] and "不是某家公司的收入" in cur["note"]
    chg = by[("container_freight_chg_pct", "SCFI")]
    # 上期 09-30 与本期 10-09 隔着国庆长假(9 天)—— 间隔必须如实写出来,不然会被读成"昨天"
    assert "实际间隔 9 自然日" in chg["note"] and "2026-09-30" in chg["note"]
    assert m["status"] == "ok"


def test_freight_per_index_isolation_and_zero_is_missing(monkeypatch):
    """逐指数隔离:一个失败不影响别的;当期是 0.0(停更假日)按"没有读数"处理,不当 0 进证据。"""
    docs = _docs()
    docs["ccfi"]["curIndex"]["t"] = 0.0
    del docs["scfis"]
    _patch(monkeypatch, docs)
    r = shipping.container_freight_index(now=NOW)
    assert {i["key"] for i in r["items"]} == {"SCFI"}
    # SCFIS 两条航线共用一份响应 → 一起失败(失败也只打一次网,但两条都要如实出声)
    assert len(r["errors"]) == 3 and any("CCFI" in e for e in r["errors"]) and sum("SCFIS" in e for e in r["errors"]) == 2
    m = mappers_shipping.container_freight_index_map(r, CTX)
    assert m["status"] == "partial" and "CCFI" in m["degraded"]


def test_freight_missing_basis_skips_change_not_zero(monkeypatch):
    """上期值缺失 → 不发涨跌证据(不补 0),如实记进 missing。"""
    docs = _docs()
    docs["scfi"]["lastIndex"] = {"mdate": "2026-09-30"}
    _patch(monkeypatch, docs)
    r = shipping.container_freight_index(now=NOW)
    m = mappers_shipping.container_freight_index_map(r, CTX)
    assert not [e for e in m["evidence"] if e["field"] == "container_freight_chg_pct" and e["record_key"] == "SCFI"]
    assert any("SCFI" in x and "基点" in x for x in m["missing"])
    assert m["status"] == "partial"


def test_freight_all_fail_raises(monkeypatch):
    """全失败才抛(结构变了 / 源不可达),不静默给空。"""

    def boom(url, **k):
        raise RuntimeError("不可达")

    monkeypatch.setattr(shipping, "http_get", boom)
    with pytest.raises(shipping.ShippingError):
        shipping.container_freight_index(now=NOW)


def test_freight_structure_change_raises(monkeypatch):
    """响应里没有 curIndex(缺字段 / 换了结构)→ 该指数失败,不当"没有数据"。"""
    _patch(monkeypatch, {"scfi": {"curDate": "2026-10-09"}, "ccfi": {"curDate": "x"}, "scfis": {"curDate": "x"}})
    with pytest.raises(shipping.ShippingError):
        shipping.container_freight_index(now=NOW)
