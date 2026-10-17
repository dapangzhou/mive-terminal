"""行业映射(同花顺一级行业指数 → 成分股)离线测试:缓存命中 / 过期退旧 / 重建失败不编造。不访问网络。"""
from __future__ import annotations

import json
import os
import pathlib
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import fuyao, fuyao_industry as FI  # noqa: E402


def _env(tmp_path: pathlib.Path, ttl_days: str | None = None) -> None:
    os.environ["VRA_DATA_ROOT"] = str(tmp_path)
    os.environ[FI.CACHE_DIR_ENV] = str(tmp_path / "relay_cache")
    if ttl_days is None:
        os.environ.pop(FI.TTL_ENV, None)
    else:
        os.environ[FI.TTL_ENV] = ttl_days
    os.environ[fuyao.KEY_ENV] = "sk-test"


def _cleanup() -> None:
    for k in ("VRA_DATA_ROOT", FI.CACHE_DIR_ENV, FI.TTL_ENV, fuyao.KEY_ENV):
        os.environ.pop(k, None)


def _fake_api(inds, members, on_constituents=None):
    """假官方 API:行业清单 + 成分股。on_constituents 可注入异常。"""
    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        calls.append(url)
        if url.endswith("/catalog/ths-index-list"):
            return _Resp({"code": 0, "data": {"item": inds}})
        if "/constituents/" in url:
            tc = (params or {}).get("thscode")
            if on_constituents:
                on_constituents(tc)
            return _Resp({"code": 0, "data": {"item": members.get(tc, [])}})
        raise AssertionError(f"未预期的请求:{url}")
    calls: list = []
    return fake_get, calls


class _Resp:
    status_code = 200

    def __init__(self, payload):
        self._payload = payload

    def json(self):
        return self._payload

    def raise_for_status(self):
        return None


INDS = [{"thscode": "881274.TI", "name": "影视院线"}, {"thscode": "884001.TI", "name": "种子生产"}]
MEMBERS = {"881274.TI": [{"ticker": "002343", "name": "慈文传媒"}, {"ticker": "601811", "name": "新华文轩"}],
           "884001.TI": [{"ticker": "000998", "name": "隆平高科"}]}


def test_没用过缓存时重建并落盘_只用一级行业(tmp_path):
    original, calls = _fake_api(INDS, MEMBERS)
    fuyao.http_get = original
    _env(tmp_path)
    try:
        mapping, built, notes = FI.industry_map()
        assert mapping == {"002343": "影视院线", "601811": "影视院线"}, mapping
        assert "000998" not in mapping, "884* 是更细的分级,不用"
        assert built == time.strftime("%Y-%m-%d")
        assert any("1/1 个指数" in n and "2 只股票" in n for n in notes), notes
        cache = pathlib.Path(tmp_path / "relay_cache" / FI.CACHE_NAME)
        assert cache.is_file(), "要落盘"
        assert "影视院线" in cache.read_text(encoding="utf-8")
    finally:
        _cleanup()


def test_缓存新鲜时不再请求网络(tmp_path):
    fp = pathlib.Path(tmp_path / "relay_cache")
    fp.mkdir(parents=True)
    (fp / FI.CACHE_NAME).write_text(json.dumps({"map": {"002343": "影视院线"}, "built_at_ts": time.time(),
                                                "built_at": time.strftime("%Y-%m-%d %H:%M")}, ensure_ascii=False), encoding="utf-8")

    def boom(*_a, **_k):
        raise AssertionError("新鲜缓存不该再打网络")
    fuyao.http_get = boom
    _env(tmp_path)
    try:
        mapping, built, notes = FI.industry_map()
        assert mapping == {"002343": "影视院线"} and notes == []
        assert built == time.strftime("%Y-%m-%d")
    finally:
        _cleanup()


def test_缓存过期但重建失败_退回旧映射并说明它旧(tmp_path):
    fp = pathlib.Path(tmp_path / "relay_cache")
    fp.mkdir(parents=True)
    (fp / FI.CACHE_NAME).write_text(json.dumps({"map": {"002343": "旧行业"}, "built_at_ts": time.time() - 40 * 86400,
                                                "built_at": "2026-09-05 09:00"}, ensure_ascii=False), encoding="utf-8")
    fuyao.http_get = lambda *a, **k: (_ for _ in ()).throw(ConnectionError("blackhole"))
    _env(tmp_path)
    try:
        mapping, built, notes = FI.industry_map()
        assert mapping == {"002343": "旧行业"}, "有旧的就用旧的"
        assert built == "2026-09-05", "旧映射的日期必须带出来"
        assert any("2026-09-05" in n and "重建失败" in n for n in notes), notes
    finally:
        _cleanup()


def test_没有缓存又取不到_空映射加说明_不编造(tmp_path):
    fuyao.http_get = lambda *a, **k: (_ for _ in ()).throw(ConnectionError("blackhole"))
    _env(tmp_path)
    try:
        mapping, built, notes = FI.industry_map()
        assert mapping == {} and built is None
        assert notes and "行业映射没取到" in notes[0], notes
    finally:
        _cleanup()


def test_未配_key_抛未配置_调用方保持原行为(tmp_path):
    _env(tmp_path)
    os.environ.pop(fuyao.KEY_ENV, None)
    try:
        FI.industry_map()
        raise AssertionError("应当抛 FuyaoNotConfigured")
    except fuyao.FuyaoNotConfigured:
        pass
    finally:
        _cleanup()


def test_部分行业失败_其余照常_缺口写进说明(tmp_path):
    def failing(tc):
        if tc == "881274.TI":
            raise RuntimeError("rate limited")
    fake, _calls = _fake_api(INDS, MEMBERS, on_constituents=failing)
    fuyao.http_get = fake
    _env(tmp_path)
    try:
        mapping, _built, notes = FI.industry_map()
        assert mapping == {}, "失败的那个行业贡献不了成分股"
        assert any("没取到" in n and "影视院线" in n for n in notes), notes
    finally:
        _cleanup()
