"""产业链期货(第 23 层)离线测试:主连映射 / 持仓日期回退(空列表与异常两种)/ 逐品种隔离 / 未配 Key 的报错 / mapper 证据形状。不访问网络。"""
from __future__ import annotations

import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import industry_futures as ifu  # noqa: E402
from sources import mappers_industry_futures as mif  # noqa: E402

CTX = {"script": "cn_futures_chain", "symbol": "MARKET", "market": "CN", "source": "fuyao",
       "endpoint": "cn_futures_chain", "as_of": None, "raw_ref": "raw/fuyao.json", "args": {}}


@pytest.fixture(autouse=True)
def _key_present(monkeypatch):
    """本机没有 FUYAO_API_KEY:除"缺 Key"那条用例外,其余用例按"已配置"跑。"""
    monkeypatch.setattr("sources.fuyao.configured", lambda: True)


def _mocks(*, pos_dates=None, receipts_ok=True, basis_ok=True, cont_ok=True):
    """按路径分派的假 _api_get。pos_dates: {日期: 条数};不列出的日期抛 5003(模拟"当天未收盘")。"""
    # 🔴 用 None 判断默认值:写成 `pos_dates or {...}` 会让"空字典"(= 全都拿不到)被替换成有数据
    pos_dates = {"2026-10-15": 7} if pos_dates is None else pos_dates

    def fake(path, params=None, timeout=15):
        if path.endswith("contracts/main-continuous-list"):
            if not cont_ok:
                raise RuntimeError("主连列表失败")
            # 用**真实形态**的 thscode(品种码 + ZL + 交易所后缀),别用占位串:测试要能发现"拿错代码"
            ths = {"SI": "SIZL.GFE", "PS": "PSZL.GFE", "FG": "FGZL.CZC", "SA": "SAZL.CZC", "LC": "LCZL.GFE",
                   "CU": "CUZL.SHF", "AL": "ALZL.SHF", "AO": "AOZL.SHF", "NI": "NIZL.SHF", "SN": "SNZL.SHF"}
            return {"item": [{"ticker": f"{c}9999" if c in ("FG", "SA") else f"{c.lower()}9999", "thscode": t}
                             for c, t in ths.items()]}
        if path.endswith("positions/variety-daily"):
            d = (params or {}).get("date")
            if d not in pos_dates:
                raise RuntimeError(f"同花顺官方 API 返回 code=5003:Futures finance upstream returned failure status")
            out = []
            for i in range(pos_dates[d]):
                out.append({"variety_code": "LC" if i == 0 else ("PS" if i == 1 else "CU"),
                            "variety_name": "碳酸锂", "volume": 564150, "volume_change": -1000,
                            "main_close_price": 98820, "main_change_ratio": -0.02061,
                            "long_position": 509679, "short_position": 538720, "net_position": -29041,
                            "net_position_change": -322, "capital_flow": 31784762.65,
                            "twenty_day_avg_price": 101000})
            return {"item": out}
        if path.endswith("basis/main-continuous-latest"):
            if not basis_ok:
                raise RuntimeError("基差失败")
            return {"item": [{"ticker": "lc9999", "spot_price": 107000, "reference_site": "江西",
                              "spot_publish_date": "2026-10-15", "close_basis": 8180, "close_basis_rate": 7.65},
                             {"ticker": "lc9999", "spot_price": 104400, "reference_site": "国内",
                              "spot_publish_date": "2026-10-15", "close_basis": 5580, "close_basis_rate": 5.35}]}
        if path.endswith("positions/company-variety-daily"):
            vars_ = str((params or {}).get("varieties") or "").split(",")
            return {"item": [{"variety_code": v, "company_name": f"席位{i}", "net_position": (10 - i) * (1 if i % 2 == 0 else -1)}
                             for v in vars_ for i in range(4)]}
        if path.endswith("basis/historical"):
            ths = (params or {}).get("thscode")
            if str(ths).startswith("PS"):
                raise RuntimeError("基差历史失败")      # 逐品种隔离
            return {"item": [{"date": "2023-01-05", "close_basis_rate": 3.0},          # 窗口外(接口返回全量历史)→ 裁掉
                             {"date": "2026-04-20", "close_basis_rate": None},        # 窗口内但缺收盘价 → 丢掉
                             {"date": "2026-09-15", "close_basis_rate": 6.1},
                             {"date": "2026-10-15", "close_basis_rate": 7.65}]}
        if path.endswith("warehouse-receipts/historical"):
            if not receipts_ok:
                raise RuntimeError("仓单失败")
            ths = (params or {}).get("thscode")
            if str(ths).startswith("PS"):    # 多晶硅没有仓单数据 → 逐品种隔离
                return {"item": []}
            return {"item": [{"date": "2026-09-16", "amount": 47164.0, "amount_change": 100.0},
                             {"date": "2026-10-14", "amount": 28461.0, "amount_change": -1731.0},
                             {"date": "2026-10-15", "amount": 26730.0, "amount_change": -1731.0}]}
        raise AssertionError(f"未预期的路径:{path}")

    return fake


def test_chain_builds_items_and_normalizes_ratio(monkeypatch):
    """主力收盘 / 现货基差 / 注册仓单 / 净持仓四条读数都组出来;涨跌幅由小数折成百分比。"""
    monkeypatch.setattr(ifu, "_api_get", _mocks())
    r = ifu.cn_futures_chain(varieties="LC", now=None)
    assert r["trade_date"] == "2026-10-15" and len(r["items"]) == 1 and not r["errors"]
    it = r["items"][0]
    assert it["name"] == "碳酸锂" and it["thscode"] == "LCZL.GFE"
    assert it["main_close"] == 98820 and it["change_pct"] == -2.06, "接口给的是小数 -0.02061 ⇒ 要折成 -2.06%"
    assert it["spot_price"] == 107000 and it["spot_site"] == "江西" and it["basis"] == 8180 and it["basis_rate"] == 7.65
    assert len(it["basis_sites"]) == 2, "多地区现货基准要全部带出来(页面用第一个,其余在 extra)"
    assert it["receipt_amount"] == 26730 and it["receipt_change"] == -1731
    assert it["receipt_change_span"] == 26730 - 47164 and it["receipt_span_days"] == 30
    assert it["net_position"] == -29041 and it["capital_flow"] == pytest.approx(31784762.65)
    # 席位持仓:净多前 3 降序、净空前 3 升序,机构名带出来
    # mock 的净持仓依次是 +10 / -9 / +8 / -7 ⇒ 净多前 3 首位 +10、净空前 3 首位 -9
    assert it["seat_top_long"][0]["net"] == 10 and it["seat_top_short"][0]["net"] == -9
    assert it["seat_count"] == 4
    # 基差率走势:缺 close_basis_rate 的早期行要丢掉,并如实记丢了几条
    assert it["basis_history"] == [["2026-09-15", 6.1], ["2026-10-15", 7.65]], "窗口外的点(2023-01-05)必须裁掉"
    assert it["basis_history_dropped"] == 1 and it["basis_history_days"] == 180, "只把'数据不合格'计入 dropped"


def test_default_covers_ten_varieties_in_four_chains(monkeypatch):
    """默认品种集 = 四条链共 10 个;基差历史失败只影响那一个品种的走势(其余照常)。"""
    assert len(ifu.ALL_VARIETIES) == 10 and len(ifu.CHAINS) == 4
    monkeypatch.setattr(ifu, "_api_get", _mocks(pos_dates={"2026-10-15": 10}))
    r = ifu.cn_futures_chain(now=None)
    codes = {i["code"] for i in r["items"]}
    assert {"SI", "PS", "FG", "SA", "LC", "CU", "AL", "AO", "NI", "SN"} == codes
    ps = next(i for i in r["items"] if i["code"] == "PS")
    assert "basis_history" not in ps and "receipt_amount" not in ps, "多晶硅这两项都没取到(逐品种隔离)"
    assert any("基差历史取数失败" in e for e in r["errors"])
    lc = next(i for i in r["items"] if i["code"] == "LC")
    assert lc["basis_history"] and len(lc["basis_history"]) == 2


def test_positions_fallback_handles_error_and_empty(monkeypatch):
    """今天未收盘(抛 5003)、昨天为空 → 都继续回退;用了哪一天、试过哪些,要写进 notes。"""
    monkeypatch.setattr(ifu, "_api_get", _mocks(pos_dates={"2026-10-13": 7, "2026-10-14": 0}))
    r = ifu.cn_futures_chain(varieties="LC", now=None)
    assert r["trade_date"] == "2026-10-13" and len(r["items"]) == 1
    assert r["notes"] and "2026-10-13" in r["notes"][0] and "2026-10-16" in r["notes"][0]


def test_positions_all_fail_raises(monkeypatch):
    monkeypatch.setattr(ifu, "_api_get", _mocks(pos_dates={}))
    with pytest.raises(ifu.ChainFuturesError) as e:
        ifu.cn_futures_chain(varieties="LC", now=None)
    assert "近 5 天" in str(e.value) and "5003" in str(e.value)


def test_missing_key_is_explicit_error(monkeypatch):
    """没配 FUYAO_API_KEY → 抛带配置说明的错误(不是"今天没有数据")。"""
    monkeypatch.setattr("sources.fuyao.configured", lambda: False)
    with pytest.raises(ifu.ChainFuturesError) as e:
        ifu.cn_futures_chain(now=None)
    assert "FUYAO_API_KEY" in str(e.value)


def test_per_variety_isolation_and_mapper(monkeypatch):
    """多晶硅没有仓单数据 / 沪铜仓单抛错 → 只少那几项,其余照常;信封降 partial 并写明。"""
    monkeypatch.setattr(ifu, "_api_get", _mocks())
    r = ifu.cn_futures_chain(varieties="LC,PS", now=None)
    by = {i["code"]: i for i in r["items"]}
    assert by["LC"]["receipt_amount"] == 26730
    assert "receipt_amount" not in by["PS"] and any("多晶硅" in e for e in r["errors"])

    m = mif.cn_futures_chain_map(r, CTX)
    evs = {(e["field"], e["record_key"]): e for e in m["evidence"]}
    close = evs[("cn_futures_main_close", "LC")]
    assert close["symbol"] == "MARKET" and close["market"] == "CN" and close["unit"] == "元/吨" and close["currency"] == "CNY"
    assert "-2.06%" in close["note"]
    basis = evs[("cn_futures_basis_rate", "LC")]
    assert basis["value"] == 7.65 and "现货升水" in basis["note"] and "江西" in basis["note"]
    rec = evs[("cn_futures_warehouse_receipt", "LC")]
    assert rec["unit"] == "吨" and "注册仓单" in rec["note"] and "不是社会库存" in rec["note"]
    pos = evs[("cn_futures_net_position", "LC")]
    assert pos["unit"] == "手" and "不是全市场持仓总量" in pos["note"]
    assert "席位净多前 3" in pos["note"] and "会员口径" in pos["note"]
    assert m["status"] == "partial" and "多晶硅" in m["degraded"]


def test_basis_failure_does_not_kill_others(monkeypatch):
    """基差整段失败 → 基差率缺失并进 missing,价格 / 仓单 / 持仓照常。"""
    monkeypatch.setattr(ifu, "_api_get", _mocks(basis_ok=False))
    r = ifu.cn_futures_chain(varieties="LC", now=None)
    assert r["items"][0]["main_close"] == 98820 and "basis_rate" not in r["items"][0]
    m = mif.cn_futures_chain_map(r, CTX)
    fields = {e["field"] for e in m["evidence"]}
    assert "cn_futures_basis_rate" not in fields and "cn_futures_main_close" in fields
    assert m["status"] == "partial"
