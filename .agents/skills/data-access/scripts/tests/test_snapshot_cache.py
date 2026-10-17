"""全市场快照的跨进程共享缓存 + 单飞锁(离线测试,全程不联网)。"""
from __future__ import annotations

import json
import os
import pathlib
import sys
import time

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import disk_cache, tencent_rank as TR  # noqa: E402


def _env(tmp_path, ttl: str | None = "60"):
    os.environ["VRA_DATA_ROOT"] = str(tmp_path)
    if ttl is None:
        os.environ.pop(TR.SNAPSHOT_TTL_ENV, None)
    else:
        os.environ[TR.SNAPSHOT_TTL_ENV] = ttl


def _cleanup():
    os.environ.pop("VRA_DATA_ROOT", None)
    os.environ.pop(TR.SNAPSHOT_TTL_ENV, None)


def _fake_paged(calls: list):
    def fake(url, base, max_pages=0, workers=0):
        calls.append(1)
        return [{"code": "sh600001", "name": "甲", "zxj": "10", "zd": "1", "zdf": "10", "turnover": "100", "hsl": "1", "ltsz": "10"}], 1, []
    return fake


def test_同一台机器上的重复取数只拉一遍(tmp_path, monkeypatch):
    """一次冷页面六个端点各拉一遍 27 页快照 —— 有了共享缓存,第二、三次都吃缓存(带年龄回来)。"""
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path)
    try:
        a = TR.cn_market_snapshot()
        b = TR.cn_market_snapshot()
        c = TR.cn_market_snapshot()
        assert len(calls) == 1, f"三次调用只该拉一遍,实际 {len(calls)}"
        assert a["shared_cache_age_sec"] == 0.0 and b["shared_cache_age_sec"] >= 0
        assert b["rows"] and c["total"] == 1
    finally:
        _cleanup()


def test_缓存过期后重新拉(tmp_path, monkeypatch):
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path, ttl="60")
    try:
        TR.cn_market_snapshot()
        fp = pathlib.Path(disk_cache.cache_root()) / TR.SNAPSHOT_CACHE_NAME
        doc = json.loads(fp.read_text(encoding="utf-8"))
        doc["fetched_at_ts"] = time.time() - 300        # 假装是 5 分钟前取的
        fp.write_text(json.dumps(doc), encoding="utf-8")
        TR.cn_market_snapshot()
        assert len(calls) == 2, "过期必须重拉,不能把旧快照当此刻"
    finally:
        _cleanup()


def test_ttl_设0等于关掉缓存(tmp_path, monkeypatch):
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path, ttl="0")
    try:
        TR.cn_market_snapshot()
        TR.cn_market_snapshot()
        assert len(calls) == 2 and "shared_cache_age_sec" not in TR.cn_market_snapshot()
    finally:
        _cleanup()


def test_非默认参数不共享缓存(tmp_path, monkeypatch):
    """换了 max_pages / workers 的调用方直接自己拉:缓存键不带这两个参数,串味比省一次请求糟得多。"""
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path)
    try:
        TR.cn_market_snapshot(max_pages=3)
        TR.cn_market_snapshot(max_pages=3)
        assert len(calls) == 2
    finally:
        _cleanup()


def test_缓存文件坏了当没缓存(tmp_path, monkeypatch):
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path)
    try:
        fp = pathlib.Path(disk_cache.cache_root()) / TR.SNAPSHOT_CACHE_NAME
        fp.write_text("{不是 json", encoding="utf-8")
        assert TR.cn_market_snapshot()["rows"], "坏缓存不该让整块取不到"
        assert len(calls) == 1
    finally:
        _cleanup()


def test_锁被别人拿着时等缓存_等不到自己拉(tmp_path, monkeypatch):
    """单飞:锁在别人手里 → 轮询等他把缓存写出来;始终等不到就自己拉(绝不空手)。"""
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path)
    try:
        monkeypatch.setattr(TR, "SNAPSHOT_LOCK_WAIT_SEC", 0.5)
        fp = pathlib.Path(disk_cache.cache_root()) / f"{TR.SNAPSHOT_CACHE_NAME}.lock"
        fp.write_text(str(time.time()), encoding="utf-8")     # 假装别人正拿着锁
        snap = TR.cn_market_snapshot()
        assert snap["rows"] and len(calls) == 1, "等不到就得自己拉"
        # 别人写好缓存(仍在 TTL 内)时:等一下就吃到缓存,不用自己拉
        calls.clear()
        fp.write_text(str(time.time()), encoding="utf-8")
        disk_cache.write(TR.SNAPSHOT_CACHE_NAME, {"fetched_at_ts": time.time(), "snap": {"rows": [{"code": "sh600001"}], "total": 1, "failed_pages": []}})
        snap2 = TR.cn_market_snapshot()
        assert len(calls) == 0 and snap2["shared_cache_age_sec"] >= 0, "应吃到别人写的缓存"
    finally:
        _cleanup()


def test_陈旧锁可以被抢占(tmp_path):
    """持有者进程被杀留下的死锁:超过 stale_sec 允许抢占,不然整条链路就卡死在这把锁上。"""
    _env(tmp_path)
    try:
        fp = pathlib.Path(disk_cache.cache_root()) / "x.json.lock"
        fp.write_text("old", encoding="utf-8")
        os.utime(fp, (time.time() - 600, time.time() - 600))
        with disk_cache.single_flight("x.json", stale_sec=30) as mine:
            assert mine is True, "陈旧锁必须能被抢"
        assert not fp.exists(), "退出时要释放"
    finally:
        _cleanup()


def test_缓存目录越界拒绝(tmp_path):
    os.environ["VRA_DATA_ROOT"] = str(tmp_path)
    try:
        assert disk_cache.read("../evil.json") is None and disk_cache.write("a/b.json", {}) is False
    finally:
        _cleanup()


def test_缓存写坏不影响返回(tmp_path, monkeypatch):
    calls: list = []
    monkeypatch.setattr(TR, "_paged", _fake_paged(calls))
    _env(tmp_path)
    try:
        monkeypatch.setattr(disk_cache, "write", lambda *a, **k: False)
        assert TR.cn_market_snapshot()["rows"], "落盘失败不影响本次返回"
    finally:
        _cleanup()

def test_主力净额榜_按正负分_缺页标partial(monkeypatch):
    """个股主力净额榜:按净额正负分流入 / 流出;口径写明是**腾讯快照的主力净流入**;快照缺页 ⇒ partial。"""
    from test_registry_sources import _ctx
    from sources import mappers as MP
    monkeypatch.setattr(TR, "cn_market_snapshot", lambda **k: {
        "rows": [{"code": "sz002343", "name": "慈文传媒", "main_net": 5.2e8, "pct": 10.0, "board": "主板"},
                 {"code": "sh601811", "name": "新华文轩", "main_net": -3.1e8, "pct": -2.3, "board": "主板"}],
        "total": 5400, "failed_pages": [], "shared_cache_age_sec": 3.0})
    r = TR.main_net_rank(20)
    assert [x["name"] for x in r["inflow"]] == ["慈文传媒"] and [x["name"] for x in r["outflow"]] == ["新华文轩"]
    assert r["snapshot_age_sec"] == 3.0
    ctx = _ctx(symbol="MARKET", market="CN", source="tencent_rank", ep={"id": "tx_main_net_rank"})
    got = MP.tx_main_net_rank(r, ctx)
    # 🔴 快照给的是带前缀的 sz002343,证据里统一 6 位:**前端按「6 位代码 + 名称」解析这一行**,
    #    带前缀会让名称位退化成代码(2026-10-16 线上实测 sh688825 sh688825);夹具用真源形状,别"帮它规范"。
    one = next(e for e in got["evidence"] if e.get("record_key") == "002343")
    assert one["value"] == 5.2e8 and one["unit"] == "元" and "腾讯快照口径" in one["note"]
    assert one["note"].startswith("002343 慈文传媒 "), one["note"]
    assert not any(e.get("record_key") == "sz002343" for e in got["evidence"]), "证据里不该再有带前缀的代码"
    bad = MP.tx_main_net_rank({**r, "failed_pages": ["p3"]}, ctx)
    assert bad["status"] == "partial" and "近似" in bad["missing"][0]["reason"]


def test_主力净额榜_快照年龄够大就写进说明(monkeypatch):
    from test_registry_sources import _ctx
    from sources import mappers as MP
    r = {"inflow": [{"code": "sz002343", "name": "慈文传媒", "main_net": 1e8, "pct": 1.0}], "outflow": [], "total": 10,
         "failed_pages": [], "snapshot_age_sec": 42.0}
    got = MP.tx_main_net_rank(r, _ctx(symbol="MARKET", market="CN", source="tencent_rank", ep={"id": "tx_main_net_rank"}))
    total = next(e for e in got["evidence"] if e["field"] == "stock_main_net_total")
    assert "共享缓存" in total["note"] and "42" in total["note"], total
