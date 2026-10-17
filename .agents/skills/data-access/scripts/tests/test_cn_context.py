"""中国宏观 + 机构调研(第 23 层)离线测试:逐表隔离 / 资料期与取数日分开 / 调研分页与截断口径 / mapper 证据形状。不访问网络。"""
from __future__ import annotations

import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import cn_context as cc  # noqa: E402
from sources import mappers_cn_context as mcc  # noqa: E402

CTX = {"script": "cn_macro_dashboard", "symbol": "MARKET", "market": "CN", "source": "eastmoney-datacenter",
       "endpoint": "cn_macro_dashboard", "as_of": None, "raw_ref": "raw/em.json", "args": {}}


def test_macro_series_and_mapper(monkeypatch):
    """四张表各取近 N 期并反成升序(左旧右新);资料期用统计局那期,不是取数日。"""
    rows = {
        "RPT_ECONOMY_PMI": [{"TIME": f"2026年{i:02d}月份", "MAKE_INDEX": 49.0 + i / 10, "NMAKE_INDEX": 50.5, "MAKE_SAME": 0.6}
                            for i in (9, 8, 7)],
        "RPT_ECONOMY_PPI": [{"TIME": f"2026年{i:02d}月份", "BASE_SAME": 5.0, "BASE_ACCUMULATE": 102.3} for i in (9, 8)],
        "RPT_ECONOMY_CPI": [{"TIME": f"2026年{i:02d}月份", "NATIONAL_SAME": 0.9, "NATIONAL_SEQUENTIAL": 0.2} for i in (9, 8)],
        "RPT_ECONOMY_GDP": [{"TIME": "2026年第1-2季度", "SUM_SAME": 4.7, "SECOND_SAME": 3.9, "THIRD_SAME": 5.2}],
    }
    monkeypatch.setattr(cc, "eastmoney_datacenter", lambda report, **k: rows[report])
    r = cc.cn_macro_dashboard(months=3, now=None)
    by = {i["name"]: i for i in r["items"]}
    assert set(by) == {"PMI", "PPI", "CPI", "GDP"} and not r["errors"]
    assert [p["period"] for p in by["PMI"]["series"]] == ["2026年07月份", "2026年08月份", "2026年09月份"], "序列要升序"
    assert by["PMI"]["latest"]["manufacturing"] == pytest.approx(49.9)
    assert "cum_yoy" not in by["PPI"]["latest"], "PPI 的 BASE_ACCUMULATE 是指数口径,不能当同比收进来"

    m = mcc.cn_macro_dashboard_map(r, CTX)
    evs = {e["field"]: e for e in m["evidence"]}
    assert evs["cn_pmi_manufacturing"]["record_key"] == "PMI_MFG" and evs["cn_pmi_manufacturing"]["unit"] == "点"
    assert "荣枯线" in evs["cn_pmi_manufacturing"]["note"] and "国家统计局" in evs["cn_pmi_manufacturing"]["note"]
    assert evs["cn_ppi_yoy_pct"]["value"] == 5.0 and evs["cn_cpi_yoy_pct"]["value"] == 0.9
    assert evs["cn_gdp_yoy_pct"]["value"] == 4.7 and "累计" in evs["cn_gdp_yoy_pct"]["note"]
    assert m["status"] == "ok"


def test_macro_one_table_fails_others_survive(monkeypatch):
    """一张表失败 → 只缺那一项,其余照常;信封 partial 并写明是哪张表。"""
    def fake(report, **k):
        if report == "RPT_ECONOMY_PPI":
            raise RuntimeError("东财数据中心 RPT_ECONOMY_PPI 返回失败:code=9501")
        return [{"TIME": "2026年09月份", "MAKE_INDEX": 50.1, "NMAKE_INDEX": 50.2, "NATIONAL_SAME": 0.9,
                 "SUM_SAME": 4.7}]
    monkeypatch.setattr(cc, "eastmoney_datacenter", fake)
    r = cc.cn_macro_dashboard(months=2, now=None)
    assert "PPI" not in {i["name"] for i in r["items"]} and any("PPI" in e for e in r["errors"])
    m = mcc.cn_macro_dashboard_map(r, CTX)
    assert "cn_ppi_yoy_pct" not in {e["field"] for e in m["evidence"]} and m["status"] == "partial"


def test_macro_all_fail_raises(monkeypatch):
    monkeypatch.setattr(cc, "eastmoney_datacenter", lambda report, **k: (_ for _ in ()).throw(RuntimeError("9501")))
    with pytest.raises(cc.CnContextError):
        cc.cn_macro_dashboard(now=None)


def _survey_rows(n, start_code=1):
    return [{"SECURITY_CODE": f"{600000 + (i % 3):06d}", "SECURITY_NAME_ABBR": f"公司{i % 3}",
             "RECEIVE_OBJECT": f"机构{i}", "RECEIVE_START_DATE": "2026-10-15 00:00:00",
             "RECEIVE_OBJECT_TYPE": "001"} for i in range(start_code, start_code + n)]


def test_survey_pagination_and_truncation(monkeypatch):
    """分页取满 = 截断:**要把"只覆盖一部分"说出来**(否则合计看着像全量)。"""
    def fake(report, page=1, page_size=50, **k):
        return _survey_rows(page_size, start_code=page * 100)   # 每页都取满 → 触上限
    monkeypatch.setattr(cc, "eastmoney_datacenter", fake)
    r = cc.cn_institution_survey(days=1, now=None)
    assert r["records"] == 50 * cc.SURVEY_MAX_PAGES and r["truncated"] is True
    assert any("只覆盖已取到的部分" in e for e in r["errors"])
    m = mcc.cn_institution_survey_map(r, CTX)
    assert m["status"] == "partial" and "只覆盖已取到的部分" in m["degraded"]


def test_survey_aggregates_and_mapper(monkeypatch):
    """按公司聚合:记录数 / 去重机构数;榜单公司是单标的证据,机构条数≠看好程度要写进 note。"""
    rows = [{"SECURITY_CODE": "002292", "SECURITY_NAME_ABBR": "奥飞娱乐", "RECEIVE_OBJECT": "某基金",
             "RECEIVE_START_DATE": "2026-10-15 00:00:00", "RECEIVE_OBJECT_TYPE": "001"},
            {"SECURITY_CODE": "002292", "SECURITY_NAME_ABBR": "奥飞娱乐", "RECEIVE_OBJECT": "某券商",
             "RECEIVE_START_DATE": "2026-10-15 00:00:00", "RECEIVE_OBJECT_TYPE": "002"},
            {"SECURITY_CODE": "920125", "SECURITY_NAME_ABBR": "鸿仕达", "RECEIVE_OBJECT": "某私募",
             "RECEIVE_START_DATE": "2026-10-14 00:00:00", "RECEIVE_OBJECT_TYPE": "003"}]
    monkeypatch.setattr(cc, "eastmoney_datacenter", lambda report, **k: rows)
    r = cc.cn_institution_survey(days=2, now=None)
    assert r["records"] == 3 and r["companies"] == 2 and r["orgs"] == 3 and r["truncated"] is False
    # 奥飞娱乐那两条都在 10-15(10-14 那条是鸿仕达)⇒ first=last=2026-10-15
    assert r["top"][0] == {"code": "002292", "name": "奥飞娱乐", "records": 2, "orgs": 2,
                           "first": "2026-10-15", "last": "2026-10-15"}
    assert r["top"][1]["code"] == "920125" and r["top"][1]["first"] == "2026-10-14"
    m = mcc.cn_institution_survey_map(r, CTX)
    evs = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    total = evs[("cn_survey_records", "A股")]
    assert total["value"] == 3 and total["symbol"] == "MARKET" and "一家机构 × 一家公司 × 一次" in total["note"]
    comp = evs[("cn_survey_records_by_company", "002292")]
    assert comp["market"] == "SZ" and comp["value"] == 2 and "不是看好程度" in comp["note"]
    bj = evs[("cn_survey_records_by_company", "920125")]
    assert bj["market"] == "BJ", "北交所代码要归 BJ"
    assert m["status"] == "ok"


def test_survey_empty_raises(monkeypatch):
    monkeypatch.setattr(cc, "eastmoney_datacenter", lambda report, **k: [])
    with pytest.raises(cc.CnContextError):
        cc.cn_institution_survey(now=None)
