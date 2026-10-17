"""A 股产业信号(第 23 层)离线测试:预告去重与口径 / 报告期回退 / 板块分位与盈利面 / 逐项隔离 / mapper 证据形状。不访问网络。"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timezone

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import cn_industry, mappers_cn_industry  # noqa: E402

NOW = datetime(2026, 10, 15, tzinfo=timezone.utc)
CTX = {"script": "cn_preannounce_stats", "symbol": "MARKET", "market": "CN", "source": "eastmoney",
       "endpoint": "cn_preannounce_stats", "as_of": None, "raw_ref": "raw/em.json", "args": {}}


def _pre_row(code, name, fin, ptype, amp, amt_lo=1e8, amt_hi=2e8, notice="2026-10-14", report="2026-09-30"):
    return {"SECURITY_CODE": code, "SECURITY_NAME_ABBR": name, "PREDICT_FINANCE": fin, "PREDICT_TYPE": ptype,
            "ADD_AMP_LOWER": amp, "ADD_AMP_UPPER": (amp + 5) if amp is not None else None,
            "PREDICT_AMT_LOWER": amt_lo, "PREDICT_AMT_UPPER": amt_hi,
            "NOTICE_DATE": f"{notice} 00:00:00", "REPORT_DATE": f"{report} 00:00:00", "IS_LATEST": "T"}


def test_quarter_ends_are_derived_from_today():
    """报告期由日期推:10 月看 0930,1 月看上年 1231;前三近到远。"""
    assert cn_industry._quarter_ends_before("2026-10-15") == ["2026-09-30", "2026-06-30", "2026-03-31"]
    assert cn_industry._quarter_ends_before("2026-01-05")[:2] == ["2025-12-31", "2025-09-30"]
    assert cn_industry._quarter_ends_before("2026-04-01")[0] == "2026-03-31"


def test_preannounce_filter_quote_style_is_pinned():
    """🔴 东财 filter 的引号是**有语义的**:日期单引号、字符串双引号。

    实测写成 (IS_LATEST='T') 会 9501「参数预处理错误」(报错只在 message 里,不看就以为"这期没数据")。
    这条用例把两种引号钉死 —— 改回去就红。
    """
    assert cn_industry._filter_str("2026-09-30") == "(REPORT_DATE='2026-09-30')(IS_LATEST=\"T\")"


def test_preannounce_dedupe_and_stats(monkeypatch):
    """同一家公司多条口径(归母 / 扣非 / 营收)→ **按公司去重**取归母;统计与榜单都基于去重后的公司数。"""
    rows = [
        _pre_row("603893", "瑞芯微", "净利润", "预增", 68.04),
        _pre_row("603893", "瑞芯微", "归属于上市公司股东的净利润", "预增", 68.04),
        _pre_row("603893", "瑞芯微", "扣除非经常性损益后的净利润", "预增", 69.32),
        _pre_row("603893", "瑞芯微", "营业收入", "略增", 41.56),
        _pre_row("300750", "宁德时代", "归属于上市公司股东的净利润", "预增", 30.0),
        _pre_row("002044", "美年健康", "归属于上市公司股东的净利润", "首亏", -180.0),
        _pre_row("600001", "某公司", "归属于上市公司股东的净利润", "减亏", -20.0),
        _pre_row("600002", "某公司二", "归属于上市公司股东的净利润", "不确定", None),
    ]
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", lambda *a, **k: rows)
    r = cn_industry.cn_preannounce_stats(now=NOW)
    st = r["stats"]
    assert r["period"] == "2026-09-30"
    assert st["companies"] == 5 and st["rows_raw"] == 8 and st["dedup_dropped"] == 3
    # 预喜 = 预增 + 略增 + 续盈 + 扭亏 → 5 家里 2 家(瑞芯微 / 宁德时代)= 40%;减亏与不确定不计入任何一侧
    assert st["prehappy_pct"] == 40.0 and st["turnaround_loss"] == 1 and st["neutral"] == 1
    # 中位数只取有效数字(不确定那家没有 amp):4 个样本 [-180, -20, 30, 68.04] → 中位 5.0
    assert st["amp_n"] == 4 and st["amp_median"] == 5.0
    assert [x["code"] for x in r["top"]][:2] == ["603893", "300750"] and r["bottom"][0]["code"] == "002044"
    # 归母那条被选中(不是扣非 69.32)
    assert [x for x in r["top"] if x["code"] == "603893"][0]["amp_lower"] == 68.04


def test_preannounce_period_fallback_is_reported(monkeypatch):
    """最近报告期没有记录 → 回退上一季,并把"查过哪些、用了哪个"如实带出来(不静默换口径)。"""
    calls: list[str] = []

    def fake(*a, **k):
        calls.append(k.get("filter_str", ""))
        return [] if "2026-09-30" in k.get("filter_str", "") else [_pre_row("600519", "贵州茅台", "归属于上市公司股东的净利润", "略增", 12.0)]

    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", fake)
    r = cn_industry.cn_preannounce_stats(now=NOW)
    assert r["period"] == "2026-06-30" and len(calls) == 2
    assert r["periods_asked"] == ["2026-09-30", "2026-06-30"] and r["notes"] and "回退" in r["notes"][0]


def test_preannounce_all_periods_empty_raises(monkeypatch):
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", lambda *a, **k: [])
    with pytest.raises(cn_industry.CnIndustryError):
        cn_industry.cn_preannounce_stats(now=NOW)


def test_preannounce_mapper_shape(monkeypatch):
    rows = [_pre_row("603893", "瑞芯微", "归属于上市公司股东的净利润", "预增", 68.04),
            _pre_row("002044", "美年健康", "归属于上市公司股东的净利润", "首亏", -180.0)]
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", lambda *a, **k: rows)
    r = cn_industry.cn_preannounce_stats(now=NOW)
    m = mappers_cn_industry.cn_preannounce_stats_map(r, CTX)
    by = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    total = by[("cn_preannounce_companies", "A股")]
    assert total["symbol"] == "MARKET" and total["market"] == "CN" and total["unit"] == "家"
    assert "披露" in total["note"] and "去重" in total["note"]
    pre = by[("cn_preannounce_prehappy_pct", "A股")]
    assert "已披露 2 家" in pre["note"] and "进行时" in pre["note"], "预喜率必须与披露进度同段"
    # 榜单公司是单标的证据:market 按代码判
    top = by[("cn_preannounce_amp_pct", "603893")]
    assert top["market"] == "SH" and top["symbol"] == "603893" and top["value"] == 68.04
    bot = by[("cn_preannounce_amp_pct", "002044")]
    assert bot["market"] == "SZ"
    assert m["status"] == "ok" and m["extra"]["period"] == "2026-09-30"


def _val_snap(boards: list[tuple[str, str, float, float, int, int]], date_str="2026-10-15"):
    return [{"BOARD_CODE": c, "BOARD_NAME": n, "TRADE_DATE": f"{date_str} 00:00:00", "PE_TTM": pe, "PB_MRQ": pb,
             "TOTAL_MARKET_CAP": 1e12, "NUM": num, "LOSS_COUNT": loss} for c, n, pe, pb, num, loss in boards]


def _all_boards():
    """最新快照:焦点板块 16 个 + 凑数到 60 个(端点要求 >=50 才算结构正常)。"""
    focus = [(c, f"板块{c}", 40.0, 4.0, 100, 20) for c in cn_industry.FOCUS_BOARDS]
    extra = [(f"999{i:03d}", f"凑数{i}", 10.0, 1.0, 10, 0) for i in range(60)]
    return _val_snap(focus + extra)


def _fake_valuation(snap=None, pe_1m: float | None = 32.0, pe_1y: float | None = 25.0, boom: str | None = None):
    """三点对比的假响应:带 `TRADE_DATE<=` 的是历史时点,不带的是最新快照。

    boom ∈ {None, "1m", "1y"} 用来让某个时点失败 —— 一个时点失败不该拖垮其它读数。
    """
    snap = _all_boards() if snap is None else snap

    def fake(report, **k):
        if report != "RPT_VALUEINDUSTRY_DET":
            raise AssertionError(report)
        f = k.get("filter_str", "")
        if not f:
            return snap
        if "TRADE_DATE<=" not in f:
            raise AssertionError(f"快照查询的 filter 形状变了:{f[:60]}")
        target = f.split("TRADE_DATE<='", 1)[1].split("'", 1)[0]
        rows = [dict(r) for r in snap]
        if target >= "2026-10-01":          # 最新快照:PE 用 _all_boards 里的 40.0
            for r in rows:
                r["TRADE_DATE"] = f"{target} 00:00:00"
            return rows
        # 2026-09-15 前后 = 一个月前;2025-10-15 前后 = 一年前(测试只关心这两档)
        is_1m = target > "2026-06-01"
        if boom == "1m" and is_1m:
            raise RuntimeError("一个月前的快照取不到")
        if boom == "1y" and not is_1m:
            raise RuntimeError("一年前的快照取不到")
        pe = pe_1m if is_1m else pe_1y
        for r in rows:
            r["PE_TTM"] = pe
            r["TRADE_DATE"] = f"{target} 00:00:00"
        return rows
    return fake


def test_valuation_three_points_and_mapper(monkeypatch):
    """三点对比:当前 40 / 一个月前 32 / 一年前 25 ⇒ PE 一年变化 +60%;不是分位,note 里要写明。"""
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", _fake_valuation())
    r = cn_industry.cn_industry_valuation(now=NOW)
    it = {i["code"]: i for i in r["items"]}
    assert len(r["items"]) == 16 and r["boards_total"] >= 60 and r["snapshot_date"] == "2026-10-15" and not r["errors"]
    semi = it["016077"]
    assert semi["pe_ttm"] == 40.0 and semi["pe_1m"] == 32.0 and semi["pe_1y"] == 25.0
    assert semi["pe_chg_1y_pct"] == 60.0 and semi["loss_pct"] == 20.0 and semi["companies"] == 100
    m = mappers_cn_industry.cn_industry_valuation_map(r, CTX)
    by = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    pe = by[("cn_board_pe_ttm", "016077")]
    assert pe["symbol"] == "MARKET" and pe["market"] == "CN" and pe["unit"] == "倍" and pe["period"] == "2026-10-15"
    assert "整体法" in pe["note"] and "亏损家数" in pe["note"] and "对比不是分位" in pe["note"]
    chg = by[("cn_board_pe_chg_1y_pct", "016077")]
    assert chg["value"] == 60.0 and "价格与盈利共同作用" in chg["note"]
    loss = by[("cn_board_loss_pct", "016077")]
    assert loss["value"] == 20.0 and "盈利面" in loss["note"]
    assert m["status"] == "ok" and "不是历史分位" in m["extra"]["guard"]


def test_valuation_one_point_failure_keeps_others(monkeypatch):
    """某个时点取不到 → 只少那一个读数(一年变化随之缺失),其余照常;信封降 partial。"""
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", _fake_valuation(boom="1y"))
    r = cn_industry.cn_industry_valuation(now=NOW)
    it = {i["code"]: i for i in r["items"]}
    assert len(r["items"]) == 16
    assert it["016077"]["pe_ttm"] == 40.0 and it["016077"]["pe_1m"] == 32.0
    assert it["016077"]["pe_1y"] is None and it["016077"]["pe_chg_1y_pct"] is None
    assert any("一年前" in e for e in r["errors"])
    m = mappers_cn_industry.cn_industry_valuation_map(r, CTX)
    assert m["status"] == "partial"
    assert not [e for e in m["evidence"] if e["field"] == "cn_board_pe_chg_1y_pct"], "一年变化算不出就不发这条证据"


def test_valuation_missing_board_and_bad_snapshot(monkeypatch):
    """快照里缺焦点板块 → 记 errors;快照本身太薄(结构异常)→ 抛,不拿半份当全部。"""
    snap = [b for b in _all_boards() if b["BOARD_CODE"] != "016077"]
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", _fake_valuation(snap=snap))
    r = cn_industry.cn_industry_valuation(now=NOW)
    assert "016077" not in {i["code"] for i in r["items"]} and any("016077" in e for e in r["errors"])
    assert len(r["items"]) == 15

    # 快照太薄 → 抛(不拿半份当全部)
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter",
                        lambda report, **k: _val_snap([("016077", "半导体", 95.0, 15.0, 188, 54)]))
    with pytest.raises(cn_industry.CnIndustryError):
        cn_industry.cn_industry_valuation(now=NOW)


def test_valuation_all_fail_raises(monkeypatch):
    monkeypatch.setattr(cn_industry, "eastmoney_datacenter", lambda report, **k: [])
    with pytest.raises(cn_industry.CnIndustryError):
        cn_industry.cn_industry_valuation(now=NOW)
