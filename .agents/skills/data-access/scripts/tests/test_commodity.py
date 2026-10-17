"""大宗温度计(第 13 层原材料维度)离线测试:序列统计 / 陈旧 / 双日期格式 / 契约错误 / 逐项隔离 / mapper 口径。不访问网络。"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import commodity, mappers_commodity  # noqa: E402

NOW = datetime(2026, 8, 24, tzinfo=timezone.utc)
CTX = {"script": "cn_commodity_futures", "symbol": "300308", "market": "SZ", "source": "s", "endpoint": "x", "as_of": None, "raw_ref": None, "args": {}}


def test_series_stats_windows_and_span_honesty():
    """稀疏序列不许把 27 天跨度标成"约 7 日"(Codex commodity-r1):超过窗口 2 倍容差 → 不生成该指标,并记进 skipped_windows。"""
    series = [("2026-07-01", 100.0), ("2026-07-25", 110.0), ("2026-08-20", 120.0), ("2026-08-21", 126.0)]
    st = commodity._stats(series, "2026-08-24", 10)
    assert st["date"] == "2026-08-21" and st["price"] == 126.0 and st["age_days"] == 3 and st["stale"] is False
    assert st["chg1_pct"] == 5.0 and st["chg1_basis"] == "2026-08-20" and st["chg1_gap_days"] == 1
    assert "chg7_pct" not in st, "07-25 距 08-21 有 27 天,不配叫约 7 日"
    assert st["skipped_windows"] == [{"window_days": 7, "basis_date": "2026-07-25", "actual_gap_days": 27}]
    # 30 日窗口在 [25,35] 里选距目标最近的点 → 07-25(27 天),而不是更早的 07-01(51 天)
    assert st["chg30_pct"] == pytest.approx(14.55, 0.01) and st["chg30_basis"] == "2026-07-25" and st["chg30_gap_days"] == 27
    # 周更序列:目标日之后的点也要看(Codex commodity-r3)——08-15 距今 6 天,在 7±3 内,应被选中而不是退到 13 天前
    weekly = commodity._stats([("2026-08-08", 90.0), ("2026-08-15", 100.0), ("2026-08-21", 110.0)], "2026-08-24", 14)
    assert weekly["chg7_pct"] == 10.0 and weekly["chg7_basis"] == "2026-08-15" and weekly["chg7_gap_days"] == 6
    assert weekly["skipped_windows"] == []
    # 加法容差(Codex commodity-r2:2 倍容差下 60 天变化仍会被叫"约 30 日"):30 日窗口最多认到 35 天
    edge = commodity._stats([("2026-06-25", 100.0), ("2026-08-24", 120.0)], "2026-08-24", 10)
    assert "chg30_pct" not in edge and edge["skipped_windows"][-1]["actual_gap_days"] == 60
    ok35 = commodity._stats([("2026-07-20", 100.0), ("2026-08-24", 120.0)], "2026-08-24", 10)
    assert ok35["chg30_pct"] == 20.0 and ok35["chg30_gap_days"] == 35, "恰好 30+5 仍算"
    over36 = commodity._stats([("2026-07-19", 100.0), ("2026-08-24", 120.0)], "2026-08-24", 10)
    assert "chg30_pct" not in over36, "36 天超容差"
    # 日频序列:两个窗口都在容差内,基点与跨度都记下来
    daily = [(f"2026-07-{d:02d}", 100.0 + d) for d in range(1, 32)] + [(f"2026-08-{d:02d}", 140.0 + d) for d in range(1, 22)]
    d2 = commodity._stats(daily, "2026-08-22", 10)
    assert d2["chg7_gap_days"] == 7 and d2["chg30_gap_days"] == 30 and d2["skipped_windows"] == []
    # 陈旧边界:age > 阈值才算 —— 恰好 10 天不算,11 天才算
    assert commodity._stats(series, "2026-08-31", 10)["age_days"] == 10 and commodity._stats(series, "2026-08-31", 10)["stale"] is False
    assert commodity._stats(series, "2026-09-01", 10)["stale"] is True
    # 只有一个点 → 没有任何涨跌指标(不外推)
    one = commodity._stats([("2026-08-21", 5.0)], "2026-08-24", 10)
    assert "chg1_pct" not in one and "chg7_pct" not in one


def test_row_validation_rejects_bad_points():
    """行级校验(Codex commodity-r1):未来日期 / 非有限数 / 非正数 / 无法解析都丢行,不让整品种失败也不进证据。"""
    ok = commodity._valid_point("2026-08-21", 126.0, "2026-08-24")
    assert ok == ("2026-08-21", 126.0)
    assert commodity._valid_point("2026-08-25", 1.0, "2026-08-24") is None   # 未来日期
    assert commodity._valid_point("2026-08-21", None, "2026-08-24") is None  # None
    assert commodity._valid_point("2026-08-21", float("inf"), "2026-08-24") is None
    assert commodity._valid_point("2026-08-21", float("nan"), "2026-08-24") is None
    assert commodity._valid_point("2026-08-21", -1.0, "2026-08-24") is None  # 负价
    assert commodity._valid_point("2026-08-21", 0.0, "2026-08-24") is None   # 0 价
    assert commodity._valid_point("垃圾", 1.0, "2026-08-24") is None


def test_date_and_price_normalization():
    assert commodity._norm_date("2026-08-24") == "2026-08-24"
    assert commodity._norm_date("8/21/2026") == "2026-08-21"
    assert commodity._norm_date("2026-02-30") is None      # 假日历日
    assert commodity._norm_date("13/40/2026") is None
    assert commodity._norm_date("Aug 21, 2026") is None    # 不猜
    assert commodity._norm_price("$54.100") == 54.1
    assert commodity._norm_price(91.073) == 91.073
    assert commodity._norm_price("N/A") is None and commodity._norm_price("") is None


class _FakeResp:
    def __init__(self, doc):
        self._doc = doc

    def raise_for_status(self):
        pass

    def json(self):
        return self._doc


def _shfe_doc(cu_close=None, sn_close=None):
    """上期所逐日行情文档(含"小计"汇总行:DELIVERYMONTH 非数字,必须被排除)。"""
    rows = [
        {"PRODUCTID": "cu", "PRODUCTNAME": "铜", "DELIVERYMONTH": "小计", "CLOSEPRICE": "", "OPENINTEREST": 999999},
        {"PRODUCTID": "cu_f", "PRODUCTNAME": "铜", "DELIVERYMONTH": "2607", "CLOSEPRICE": (cu_close or 0) - 1, "OPENINTEREST": 10},
        {"PRODUCTID": "cu_f", "PRODUCTNAME": "铜", "DELIVERYMONTH": "2611", "CLOSEPRICE": cu_close, "OPENINTEREST": 99},
    ]
    if sn_close is not None:
        rows.append({"PRODUCTID": "sn_f", "PRODUCTNAME": "锡", "DELIVERYMONTH": "2611", "CLOSEPRICE": sn_close, "OPENINTEREST": 50})
    return {"o_curinstrument": [r for r in rows if r["CLOSEPRICE"] != ""]}


def _kline_frame(dates):
    """交易日窗口来自上证指数日线(腾讯):测试里给一份假的日线。"""
    import pandas as pd
    return pd.DataFrame({"date": list(dates), "close": [3000.0] * len(dates)})


def test_futures_isolation_and_mapper(monkeypatch):
    """上期所官方逐日行情:品种级隔离(文档里没有的品种如实报错,不拖垮其余)+ 主力合约按持仓量选 + 汇总行排除。"""
    from sources import astock_ported
    closes = {"2026-07-01": 100.0, "2026-07-22": 110.0, "2026-08-20": 120.0, "2026-08-21": 126.0}
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **k: _kline_frame(closes))

    def fake_get(url, params=None, headers=None, timeout=0, ext=None):
        day = url.rsplit("kx", 1)[1].split(".")[0]
        day = f"{day[:4]}-{day[4:6]}-{day[6:8]}"
        # SN 不在文档里 → 该品种如实失败;CU 主力(持仓 99)收盘 = 当天值
        return _FakeResp(_shfe_doc(cu_close=closes[day]))

    monkeypatch.setattr("sources._http.http_get", fake_get)
    monkeypatch.setattr(commodity, "record_raw", lambda *a, **k: "raw/fut.json")
    r = commodity.cn_commodity_futures("CU0,SN0", now=NOW)
    assert [i["symbol"] for i in r["items"]] == ["CU0"] and len(r["errors"]) == 1 and "SN0" in r["errors"][0]
    item = r["items"][0]
    assert item["price"] == 126.0 and "不是连续合约" in item["contract_note"], "主力合约口径要写在 note 里"
    m = mappers_commodity.cn_commodity_futures_map(r, CTX)
    by = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    close = by[("commodity_futures_close", "CU0")]
    assert close["value"] == 126.0 and close["unit"] == "元/吨" and close["currency"] == "CNY"
    assert close["symbol"] == "MARKET" and close["market"] == "CN"       # 全市场证据契约
    assert "不是本公司采购价" in close["note"] and "PCB 铜箔" in close["note"]
    # 08-21 往前 30 天 = 07-22(110.0)→ +14.55%,基点恰好 30 天;涨跌证据必须写明基点日期与实际跨度
    chg30 = by[("commodity_futures_chg30_pct", "CU0")]
    assert chg30["value"] == pytest.approx(14.55, 0.01)
    assert "对比基点 2026-07-22" in chg30["note"] and "实际间隔 30 自然日" in chg30["note"]


def test_valid_point_drops_bad_rows():
    """行级校验:未来日期 / 负价 / 解析不出的日期逐行丢,不让整品种失败,也不让 inf / 负值 / 未来日进证据。"""
    assert commodity._valid_point("2026-08-21", 100.0, "2026-08-24") == ("2026-08-21", 100.0)
    assert commodity._valid_point("2026-08-25", 100.0, "2026-08-24") is None, "未来日期"
    assert commodity._valid_point("2026-08-21", -1.0, "2026-08-24") is None, "负价"
    assert commodity._valid_point("bogus", 100.0, "2026-08-24") is None, "解析不出的日期"
    assert commodity._valid_point("2026-08-21", float("inf"), "2026-08-24") is None, "非有限值"


def test_futures_partial_when_one_symbol_missing(monkeypatch):
    """一个品种没数据 = 部分:映射层要标 partial 并把失败原因给出来,不能当全拿到。"""
    from sources import astock_ported
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **k: _kline_frame(["2026-08-21"]))
    monkeypatch.setattr("sources._http.http_get", lambda url, **k: _FakeResp(_shfe_doc(cu_close=126.0)))
    monkeypatch.setattr(commodity, "record_raw", lambda *a, **k: "raw/f.json")
    r = commodity.cn_commodity_futures("CU0,SN0", now=NOW)
    m = mappers_commodity.cn_commodity_futures_map(r, CTX)
    assert m["status"] == "partial" and "SN0" in m["degraded"]


def test_futures_empty_docs_is_contract_error(monkeypatch):
    from sources import astock_ported
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **k: _kline_frame(["2026-08-21"]))
    monkeypatch.setattr("sources._http.http_get", lambda url, **k: _FakeResp({"o_curinstrument": []}))
    monkeypatch.setattr(commodity, "record_raw", lambda *a, **k: "raw/f.json")
    with pytest.raises(commodity.CommodityError):  # 一个品种都没有 = 结构变了 / 源坏了,全失败才抛
        commodity.cn_commodity_futures("CU0", now=NOW)


def _dram_payload():
    """社区转录仓(兜底 / 走势线路径):只剩 DDR5 与 NAND_TLC 两条序列。"""
    return {
        "ddr5": [{"date": "7/21/2026", "session_avg": "$50.000"}, {"date": "8/21/2026", "session_avg": "$54.100"}],
        "tlc": [{"date": "8/10/2026", "session_avg": "$21.125"}],
    }


def _tf_html(page_date: str, rows: list[tuple[str, ...]]) -> str:
    """拼一段与官方页同构的表格 HTML(含 JSON-LD 的 dateModified)。"""
    body = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows)
    return (f'<html><head><script type="application/ld+json">{{"dateModified": "{page_date}T18:10:00+08:00"}}</script>'
            f"</head><body><table>{body}</table></body></html>")


def _tf_pages_html(dram_date="2026-08-21", flash_date="2026-08-21"):
    """两页共三小表:列序**故意不同** —— 只有跟着表头走的解析才能读对 Session Average。"""
    dram = _tf_html(dram_date, [
        ["Item", "Daily High", "Daily Low", "Session High", "Session Low", "Session Average", "Session Change", "History"],
        ["DDR5 16Gb (2Gx8) 4800/5600", "60.00", "50.00", "60.00", "50.00", "$55.500", "&#9650; 0.55 %", ""],
        ["DDR4 16Gb (2Gx8) 3200", "90.00", "80.00", "90.00", "80.00", "$85.250", "&#9660; -0.09 %", ""],
        ["DDR4 8Gb (1Gx8) 3200", "50.00", "40.00", "50.00", "40.00", "$45.971", "&mdash; 0.00 %", ""],
        ["Item", "Session High", "Session Low", "Session Average", "Average Change", "Low Change", "History"],
        ["DDR5 8GB SO-DIMM", "141.00", "118.00", "$133.00", "&#9650; 2.31 %", "&#9650; 1.72 %", ""],
    ])
    flash = _tf_html(flash_date, [
        ["Item", "Weekly High", "Weekly Low", "Session High", "Session Low", "Session Average", "Session Change", "History"],
        ["512Gb TLC", "21.00", "16.80", "21.00", "16.80", "$18.833", "&#9660; -2.90 %", ""],
        ["256Gb TLC", "20.00", "16.80", "20.00", "16.80", "$18.365", "&#9650; 2.68 %", ""],
    ])
    return dram, flash


class _Resp:
    """假 http_get 响应:status_code / text / json() / _vra_raw_ref(与真响应同用法)。"""

    def __init__(self, body, code=200, raw="raw/fake.json"):
        self.status_code, self._vra_raw_ref = code, raw
        if isinstance(body, (bytes, bytearray)):
            self.content, self.text = bytes(body), body.decode("utf-8", "replace")
        else:
            self.text = body
            self.content = body.encode("utf-8")

    def json(self):
        return json.loads(self.text)


def _patch_sources(monkeypatch, *, dram=None, flash=None, community=None, tf_boom=False, community_boom=False):
    """把两条取数通道都换成假响应:官方页(TrendForce 域名)与社区转录仓(raw.githubusercontent.com)。

    🔴 **两条路径现在走同一个 http_get** ⇒ 必须按地址分派:只 patch 一个 lambda 会把另一条也指到错的响应上,
       而这条端点的"官方 / 兜底"两种口径正是要靠域名区分的。
    """
    def fake_get(url, **k):
        if "trendforce.com" in url:
            if tf_boom:
                raise RuntimeError("官方页不可达")
            return _Resp(dram if "dram_spot" in url else flash, raw="raw/tf.html")
        if "raw.githubusercontent.com" in url:
            if community_boom:
                raise RuntimeError("社区仓不可达")
            return _Resp(json.dumps(community if community is not None else _dram_payload()), raw="raw/dram.json")
        raise RuntimeError(f"未预期的地址(测试里不该请求这里):{url}")

    monkeypatch.setattr("sources._http.http_get", fake_get)


def test_dram_repo_url_whitelist():
    """社区仓地址白名单:只放行 https + 固定主机 + 无凭据 / 端口;越界抛错(不静默换地址)。"""
    ok = "https://raw.githubusercontent.com/nlee756525/dram-prices/main/history.json"
    assert commodity._assert_repo_url(ok) == ok
    for bad in ("http://raw.githubusercontent.com/a/b",                      # 非 https
                "https://evil.example.com/a/b",                              # 换主机
                "https://user:pw@raw.githubusercontent.com/a/b",             # 带凭据
                "https://raw.githubusercontent.com:8443/a/b",                # 非默认端口
                "https://127.0.0.1/a/b",                                     # 内网字面量
                "https://raw.githubusercontent.com.evil.com/a/b",            # 后缀伪装
                "file:///etc/passwd"):
        with pytest.raises(commodity.CommodityError):
            commodity._assert_repo_url(bad)


def test_dram_official_page_is_primary(monkeypatch):
    """官方页可用时:items 走官方(逐品类 Session Average + Session Change),列号跟着小表表头走。"""
    dram, flash = _tf_pages_html()
    _patch_sources(monkeypatch, dram=dram, flash=flash)
    r = commodity.dram_spot_thermo(now=NOW)
    it = {i["key"]: i for i in r["items"]}
    assert set(it) == {"DDR5_16Gb", "DDR4_16Gb", "DDR4_8Gb", "NAND_512Gb_TLC", "NAND_256Gb_TLC"} and not r["errors"]
    assert all(i["source_kind"] == "official" for i in r["items"])
    # 第二小表列序不同(没有 Daily 两列)→ 均价必须仍取 Session Average 列,而不是按固定列号读成别的
    assert it["DDR5_16Gb"]["price"] == 55.5 and it["DDR5_16Gb"]["date"] == "2026-08-21"
    assert it["DDR4_16Gb"]["price"] == 85.25 and it["DDR4_16Gb"]["session_chg_pct"] == -0.09
    assert it["DDR4_8Gb"]["session_chg_pct"] == 0.0, "&mdash; 0.00 % 是官方明确的 0,不是缺失"
    assert it["NAND_512Gb_TLC"]["price"] == 18.833 and it["NAND_512Gb_TLC"]["session_chg_pct"] == -2.9
    # 走势线来自社区仓,单独成段(trend)供图表用
    assert r["trend"]["series"][0]["key"] == "DDR5" and r["trend"]["series"][0]["points"][-1] == ("2026-08-21", 54.1)
    m = mappers_commodity.dram_spot_thermo_map(r, CTX)
    by = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    avg = by[("dram_spot_avg", "DDR5_16Gb")]
    assert avg["market"] == "US" and avg["symbol"] == "MARKET" and avg["currency"] == "USD"
    assert "官方现货均价值" in avg["note"] and "影子指标" in avg["note"] and "不是 HBM 价格" in avg["note"]
    assert "社区转录" not in avg["note"], "官方口径的 note 不得混入转录措辞"
    chg = by[("dram_session_chg_pct", "DDR5_16Gb")]
    assert chg["value"] == 0.55 and "上一交易时段" in chg["note"], "Session Change 要写明相对上一时段,不是 7/30 日"
    assert m["status"] == "ok"


def test_dram_official_missing_row_reported_not_guessed(monkeypatch):
    """官方页少一行(或改名)→ 该品类记 errors,**不外推、不拿别的行顶替**。"""
    dram, flash = _tf_pages_html()
    dram = dram.replace("DDR4 8Gb (1Gx8) 3200", "DDR4 8Gb (1Gx8) 3200 新名字")
    _patch_sources(monkeypatch, dram=dram, flash=flash)
    r = commodity.dram_spot_thermo(now=NOW)
    assert "DDR4_8Gb" not in {i["key"] for i in r["items"]}
    assert any("DDR4_8Gb" in e and "逐字" in e for e in r["errors"])
    assert mappers_commodity.dram_spot_thermo_map(r, CTX)["status"] == "partial"


def test_dram_stale_official_page_marks_partial(monkeypatch):
    """官方页日期超阈值 → 标 stale 并在 note 明说,降 partial(绝不把旧值当当前)。"""
    dram, flash = _tf_pages_html(dram_date="2026-08-01", flash_date="2026-08-01")
    _patch_sources(monkeypatch, dram=dram, flash=flash)
    r = commodity.dram_spot_thermo(now=NOW)
    assert all(i["stale"] for i in r["items"])
    m = mappers_commodity.dram_spot_thermo_map(r, CTX)
    assert m["status"] == "partial" and "DDR5_16Gb" in m["degraded"]
    assert "资料已陈旧" in [e for e in m["evidence"] if e["record_key"] == "DDR5_16Gb"][0]["note"]


def test_dram_falls_back_to_community_with_caliber_downgrade(monkeypatch):
    """官方页整页失败 → 退回社区转录(DDR5 / NAND_TLC),**降级出声**;此时才用社区涨跌窗口。"""
    _patch_sources(monkeypatch, tf_boom=True)
    r = commodity.dram_spot_thermo(now=NOW)
    assert {i["key"] for i in r["items"]} == {"DDR5", "NAND_TLC"}
    assert any("口径降级" in e for e in r["errors"])
    m = mappers_commodity.dram_spot_thermo_map(r, CTX)
    avg = [e for e in m["evidence"] if e["field"] == "dram_spot_avg" and e["record_key"] == "DDR5"][0]
    assert "社区转录" in avg["note"] and "不是官方一手" in avg["note"]


def test_dram_all_fail_raises(monkeypatch):
    """官方页与社区仓都拿不到 → 抛(全失败),不拿旧值顶替。"""
    _patch_sources(monkeypatch, tf_boom=True, community_boom=True)
    with pytest.raises(commodity.CommodityError):
        commodity.dram_spot_thermo(now=NOW)


def test_dram_official_structure_change_raises(monkeypatch):
    """官方页结构变了(Session Average 一行都解析不出)→ 该页失败,不静默当"没有数据"。"""
    # 官方页是坏结构、社区仓也不是 JSON 对象 → 两边都失败才抛
    _patch_sources(monkeypatch, dram="<html><table><tr><td>Item</td><td>X</td></tr></table></html>",
                   flash="<html><table><tr><td>Item</td><td>X</td></tr></table></html>", community=[1, 2])
    with pytest.raises(commodity.CommodityError):
        commodity.dram_spot_thermo(now=NOW)


def test_dram_community_non_dict_is_error_not_empty(monkeypatch):
    """社区仓返回的不是对象 → 记 errors 并逐条隔离(官方页那份读数照常出来)。"""
    dram, flash = _tf_pages_html()
    _patch_sources(monkeypatch, dram=dram, flash=flash, community=[1, 2])
    r = commodity.dram_spot_thermo(now=NOW)
    assert {i["key"] for i in r["items"]} == {"DDR5_16Gb", "DDR4_16Gb", "DDR4_8Gb", "NAND_512Gb_TLC", "NAND_256Gb_TLC"}
    assert r["trend"]["errors"] and any("不是 JSON 对象" in e for e in r["trend"]["errors"])

def test_工业硅走官方主连_口径写清楚(monkeypatch):
    """上期所文件里没有的品种(工业硅):退**同花顺官方主连**;`contract_note` 要说明"连续合约、换月不跳空",
    与上期所那四个的"当日持仓量最大的主力合约"不是一个口径。"""
    from sources import astock_ported
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **k: _kline_frame(["2026-08-20", "2026-08-21"]))
    monkeypatch.setattr("sources._http.http_get", lambda url, **k: _FakeResp(_shfe_doc(cu_close=126.0)))
    monkeypatch.setattr(commodity, "record_raw", lambda *a, **k: "raw/f.json")
    monkeypatch.setattr(commodity, "_official_futures_series",
                        lambda prod: {"rows": [("2026-08-20", 9000.0), ("2026-08-21", 9100.0)], "thscode": "SIZL.GFE", "name": "工业硅主连"} if prod == "SI" else None)
    r = commodity.cn_commodity_futures("CU0,SI0", now=NOW)
    by = {x["symbol"]: x for x in r["items"]}
    assert "SI0" in by, r["errors"]
    assert "连续" in by["SI0"]["contract_note"] and "同花顺官方主连" in by["SI0"]["source"]
    assert "主力合约(当日持仓量最大)" in by["CU0"]["contract_note"]
    assert not any(e.startswith("SI0") for e in r["errors"]), r["errors"]


def test_官方主连也取不到时_工业硅记缺口不编数(monkeypatch):
    """官方主连也没有 ⇒ 工业硅进 errors(不编数),其余品种照常。"""
    from sources import astock_ported
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **k: _kline_frame(["2026-08-20", "2026-08-21"]))
    monkeypatch.setattr("sources._http.http_get", lambda url, **k: _FakeResp(_shfe_doc(cu_close=126.0)))
    monkeypatch.setattr(commodity, "record_raw", lambda *a, **k: "raw/f.json")
    monkeypatch.setattr(commodity, "_official_futures_series", lambda prod: None)
    r = commodity.cn_commodity_futures("CU0,SI0", now=NOW)
    assert [x["symbol"] for x in r["items"]] == ["CU0"]
    assert any(e.startswith("SI0") and "广期所" in e for e in r["errors"]), r["errors"]
