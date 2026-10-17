"""同花顺官方涨停池 / 行业指数客户端(sources/fuyao_pool.py)离线测试:归一 / 翻页 / 空池 / 行业成分股。不联网。"""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import fuyao, fuyao_pool  # noqa: E402


class _Resp:
    def __init__(self, payload, status=200):
        self._payload = payload
        self.status_code = status

    def json(self):
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


def _patch(payloads: dict, calls: list):
    """按 path 分发假响应;calls 记下 (path, params, headers) —— 没准备的 path 直接抛,防止漏测的调用。"""
    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        path = url.replace(fuyao.BASE, "")
        calls.append((path, dict(params or {}), dict(headers or {})))
        return _Resp(payloads[path])
    fuyao.http_get = fake_get


def _row(code, name, cnt, text):
    return {"thscode": f"{code}.SZ", "ticker": code, "name": name, "is_st": False, "is_new": False,
            "last_price": 8.91, "price_change_ratio_pct": 10.0008, "limit_up_time": "09:30",
            "limit_up_reason": "微短剧+影视IP", "continue_day_text": text, "continue_day_cnt": cnt,
            "seal_money": 140313170.0, "max_seal_money": 319220984.61}


def test_官方涨停池_归一_翻页_连板取连续口径():
    """归一化:6 位代码 / HH:MM 涨停时间 / 连板数(**官方就是连续口径**)/ 封单额(当前 + 峰值)/
    日期按上海零点毫秒戳;按 pagination.pages 翻页;结果按连板数降序。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    calls: list = []
    try:
        _patch({"/api/a-share/special-data/limit-up-pool": {"code": 0, "data": {
            "item": [_row("002343", "慈文传媒", 5, "5连板")],
            "pagination": {"total": 2, "pages": 2, "size": 200, "page": 1}}}}, calls)
        got = fuyao_pool.limit_up_pool("2026-10-15")
        assert [c[1]["page"] for c in calls] == [1, 2], f"pages=2 要翻到第二页:{calls}"
        assert dict(calls[0][1])["date_ms"] == fuyao_pool._date_ms("20261015") == fuyao_pool._date_ms("2026-10-15")
        assert dict(calls[0][1])["sort_field"] == "continue_day_cnt"
        assert len(got) == 2, "两页各一行"
        one = got[0]
        assert one["code"] == "002343" and one["name"] == "慈文传媒"
        assert one["first_seal"] == "09:30" and one["limit_days"] == 5 and one["boards_text"] == "5连板"
        assert one["seal_fund"] == 140313170.0 and one["max_seal_fund"] == 319220984.61
        assert one["price"] == 8.91 and one["reason"] == "微短剧+影视IP"
        assert got == sorted(got, key=lambda r: (-(r["limit_days"] or 0), r["code"]))
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_官方涨停池_非交易日是0条_不是报错():
    """官方对非交易日 / 未来日期返回 0 条(不是报错)⇒ 调用方按"这一天没有数据"处理。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/a-share/special-data/limit-up-pool": {"code": 0, "data": {
            "item": [], "pagination": {"total": 0, "pages": 0, "size": 200, "page": 1}}}}, [])
        assert fuyao_pool.limit_up_pool("2026-10-10") == []
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_行业指数清单_可按前缀过滤_成分股归一():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    calls: list = []
    try:
        _patch({"/api/a-share-index/catalog/ths-index-list": {"code": 0, "data": {"item": [
                    {"thscode": "881274.TI", "name": "影视院线"}, {"thscode": "884001.TI", "name": "种子生产"}]}},
                "/api/a-share-index/constituents/ths-stock-list": {"code": 0, "data": {"item": [
                    {"thscode": "002343.SZ", "ticker": "002343", "name": "慈文传媒"}]}}}, calls)
        ind = fuyao_pool.industry_index_list()
        assert [x["thscode"] for x in ind] == ["881274.TI", "884001.TI"]
        assert dict(calls[0][1])["tag"] == "industry"
        only_first = fuyao_pool.industry_index_list("881")
        assert [x["name"] for x in only_first] == ["影视院线"], "前缀过滤:行业归属只用一级"
        mem = fuyao_pool.index_constituents("881274.ti")
        assert mem[0]["ticker"] == "002343"
        assert dict(calls[2][1])["thscode"] == "881274.TI", "thscode 要归一成大写"
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_日期毫秒戳按上海零点():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    ms = fuyao_pool._date_ms("20261015")
    assert ms == fuyao_pool._date_ms("2026-10-15")
    assert datetime.fromtimestamp(ms / 1000, tz=ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M") == "2026-10-15 00:00"
