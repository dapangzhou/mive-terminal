"""同花顺官方数据 API 客户端(fuyao.py)离线测试:信封校验 / 日期归一 / 未配置时的行为 / 炸板数不写 0。不访问网络。"""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import fuyao  # noqa: E402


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
    """按 path 分发假响应;calls 记下 (path, params) 供断言日期口味。"""
    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        path = url.replace(fuyao.BASE, "")
        calls.append((path, dict(params or {}), dict(headers or {})))
        return _Resp(payloads[path])
    fuyao.http_get = fake_get


def test_未配置_key_抛未配置():
    """部署侧没配 Key = 保持原行为,不能当成"取数失败",也不能编数据。"""
    os.environ.pop(fuyao.KEY_ENV, None)
    try:
        fuyao.break_stats("20261015")
        raise AssertionError("应当抛 FuyaoNotConfigured")
    except fuyao.FuyaoNotConfigured as e:
        assert fuyao.KEY_ENV in str(e)
    assert fuyao.configured() is False
    os.environ[fuyao.KEY_ENV] = "sk-test"
    try:
        assert fuyao.configured() is True
    finally:
        os.environ.pop(fuyao.KEY_ENV, None)


def test_信封_code_非0_与限流都如实报错():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    try:
        _patch({"/api/x": {"code": 2001, "message": "Invalid X-api-key"}}, [])
        try:
            fuyao._api_get("/api/x")
            raise AssertionError("code!=0 应当报错")
        except RuntimeError as e:
            assert "2001" in str(e) and "Invalid" in str(e)

        _patch({"/api/x": {"code": 0, "data": {}}}, [])
        fuyao.http_get = lambda *a, **kw: _Resp({"code": 0}, status=429)
        try:
            fuyao._api_get("/api/x")
            raise AssertionError("429 应当报错")
        except RuntimeError as e:
            assert "429" in str(e)
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_炸板数_官方统计优先_日期口味各按各的():
    """统计用 YYYY-MM-DD、池子用 YYYYMMDD(实测官方两种口味),归一在本模块内做。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    calls: list = []
    rows = [{"thscode": f"00000{i}.SZ", "open_times": i} for i in range(1, 8)]
    try:
        _patch({
            "/api/a-share/special-data/limit-break-pool": {"code": 0, "data": {"item": rows}},
            "/api/a-share/special-data/limit-up-statistics": {"code": 0, "data": {"open_stock_count": 7, "seal_rate": 0.83}},
        }, calls)
        count, got, notes = fuyao.break_stats("20261015")
        assert count == 7 and len(got) == 7, (count, len(got))
        assert any("open_stock_count" in n for n in notes), notes
        by_path = {p: q for p, q, _ in calls}
        assert by_path["/api/a-share/special-data/limit-break-pool"] == {"date": "20261015"}
        assert by_path["/api/a-share/special-data/limit-up-statistics"] == {"date": "2026-10-15"}
        assert all(h.get("X-api-key") == "sk-test" for _, _, h in calls), calls
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_统计没回时按明细计数_两边都没回不写0():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    rows = [{"thscode": "000001.SZ", "open_times": 1}, {"thscode": "000002.SZ", "open_times": 2}]
    try:
        _patch({
            "/api/a-share/special-data/limit-break-pool": {"code": 0, "data": {"item": rows}},
            "/api/a-share/special-data/limit-up-statistics": {"code": 4001, "message": "rate limited"},
        }, [])
        count, got, notes = fuyao.break_stats("2026-10-15")
        assert count == 2 and len(got) == 2, (count, notes)
        assert any("按炸板池明细计数" in n for n in notes), notes

        _patch({
            "/api/a-share/special-data/limit-break-pool": {"code": 4001, "message": "rate limited"},
            "/api/a-share/special-data/limit-up-statistics": {"code": 4001, "message": "rate limited"},
        }, [])
        count, got, notes = fuyao.break_stats("20261015")
        assert count is None and got == [], (count, notes)
        assert len(notes) == 2, notes
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_估值快照_代码归一_按6位索引_空值不补零():
    """入参两种写法都收(6 位 / thscode),返回按 6 位索引;官方空值原样 null。"""
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    calls: list = []
    rows = [
        {"thscode": "600519.SH", "ticker": "600519", "name": "贵州茅台", "pe_ttm": 20.16, "pe_mrq": 18.43, "pb_mrq": 6.53, "ps_ttm": 9.47, "pcf_ttm": 13.78},
        {"thscode": "830799.BJ", "ticker": "830799", "name": None, "pe_ttm": None, "pe_mrq": None, "pb_mrq": None, "ps_ttm": None, "pcf_ttm": None},
    ]
    try:
        _patch({"/api/a-share/valuations/snapshot": {"code": 0, "data": {"item": rows, "total": 2}}}, calls)
        out = fuyao.valuation_snapshot(["600519", "830799.BJ"])
        assert set(out) == {"600519", "830799"}, out
        assert out["600519"]["pe_ttm"] == 20.16 and out["600519"]["pcf_ttm"] == 13.78
        assert out["830799"]["pb_mrq"] is None, "官方空值原样 null,不补零"
        assert dict(calls[0][1])["thscodes"] == "600519.SH,830799.BJ", calls
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_估值快照_最多100只_多余的在本地截断():
    os.environ[fuyao.KEY_ENV] = "sk-test"
    original = fuyao.http_get
    calls: list = []
    try:
        _patch({"/api/a-share/valuations/snapshot": {"code": 0, "data": {"item": []}}}, calls)
        codes = [f"{600000 + i}.SH" for i in range(120)]
        fuyao.valuation_snapshot(codes)
        sent = dict(calls[0][1])["thscodes"].split(",")
        assert len(sent) == 100, f"官方上限 100 只,本地要先截断:{len(sent)}"
    finally:
        fuyao.http_get = original
        os.environ.pop(fuyao.KEY_ENV, None)


def test_出口变量只收_socks5h():
    os.environ[fuyao.PROXY_ENV] = "http://127.0.0.1:1080"
    try:
        fuyao._proxy()
        raise AssertionError("非 socks5h 应当报错(否则域名在本机解析,黑洞照旧)")
    except RuntimeError as e:
        assert "socks5h" in str(e)
    finally:
        os.environ.pop(fuyao.PROXY_ENV, None)
