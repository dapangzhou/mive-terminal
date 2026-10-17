"""东财取数层的单测。全程不联网(`_push2_json` 一律 monkeypatch)。"""
from __future__ import annotations

import os
import json
from pathlib import Path
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sources import eastmoney  # noqa: E402


def test_global_symbol_resolution_falls_back_when_search_returns_no_quotes(monkeypatch):
    """Issue #26 回归：搜索接口返回空结构时，美股代码仍须逐市场直查，不能整块失效。"""
    eastmoney._GLOBAL_SECID.clear()
    monkeypatch.setattr(eastmoney, "stock_search", lambda *_a, **_k: [])
    calls = []

    def fake(_path, params=None, headers=None, timeout=None):
        secid = (params or {}).get("secid")
        calls.append(secid)
        return {"data": {"f57": "AAPL", "f58": "Apple"}} if secid == "106.AAPL" else {"data": None}

    monkeypatch.setattr(eastmoney, "_push2_json", fake)
    assert eastmoney.resolve_global_secid("aapl", "US") == (106, "AAPL")
    assert calls == ["105.AAPL", "106.AAPL"]


def test_hk_short_symbol_resolution_does_not_depend_on_search(monkeypatch):
    """Issue #26 回归：港股短码直接补足五位，不依赖全球搜索接口。"""
    eastmoney._GLOBAL_SECID.clear()
    monkeypatch.setattr(eastmoney, "stock_search", lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("不应调用搜索")))
    assert eastmoney.resolve_global_secid("700", "HK") == (116, "00700")


def test_cross_process_eastmoney_lock_serializes_on_this_platform(tmp_path):
    """两个真实 Python 进程同时起跑，临界区不得重叠（Windows 走 msvcrt，Unix 走 flock）。"""
    script = '''
import json
from pathlib import Path
import sys
import time
import common

lock_file, ready_file, go_file, result_file = sys.argv[1:]
common.EM_LOCK_PATH = lock_file
common.EM_MIN_INTERVAL = 0
Path(ready_file).write_text("ready", encoding="utf-8")
while not Path(go_file).exists():
    time.sleep(0.005)

def critical():
    started = time.monotonic()
    time.sleep(0.3)
    return {"started": started, "finished": time.monotonic()}

Path(result_file).write_text(json.dumps(common._em_serial(critical)), encoding="utf-8")
'''
    lock_file = tmp_path / "eastmoney.lock"
    go_file = tmp_path / "go"
    ready = [tmp_path / f"ready-{i}" for i in range(2)]
    results = [tmp_path / f"result-{i}.json" for i in range(2)]
    env = {**os.environ, "PYTHONPATH": os.path.dirname(os.path.dirname(os.path.abspath(__file__)))}
    procs = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(lock_file), str(ready[i]), str(go_file), str(results[i])],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
        )
        for i in range(2)
    ]
    deadline = time.monotonic() + 10
    while not all(p.exists() for p in ready) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert all(p.exists() for p in ready), "两个子进程必须先同时抵达起跑线"
    go_file.write_text("go", encoding="utf-8")
    for proc in procs:
        stdout, stderr = proc.communicate(timeout=10)
        assert proc.returncode == 0, f"stdout={stdout}\nstderr={stderr}"
    spans = sorted((json.loads(p.read_text(encoding="utf-8")) for p in results), key=lambda x: x["started"])
    assert spans[1]["started"] >= spans[0]["finished"], spans



def test_windows_eastmoney_lock_never_writes_before_locking(tmp_path, monkeypatch):
    """Windows 字节锁是强制的:上锁前往文件写东西,碰上别的进程正锁着就 PermissionError。空文件也要先锁、不补写。"""
    import common

    lock_file = tmp_path / "eastmoney.lock"
    lock_file.write_text("", encoding="utf-8")
    calls = []

    class FakeMsvcrt:
        LK_LOCK, LK_UNLCK = 1, 0

        @staticmethod
        def locking(fd, mode, nbytes):
            calls.append((mode, os.lseek(fd, 0, os.SEEK_CUR), nbytes, lock_file.read_bytes()))

    monkeypatch.setattr(common.sys, "platform", "win32")
    monkeypatch.setattr(common, "msvcrt", FakeMsvcrt, raising=False)
    with open(lock_file, "a+") as lf:
        common._lock_em_file(lf)
        common._unlock_em_file(lf)
    assert calls == [(FakeMsvcrt.LK_LOCK, 0, 1, b""), (FakeMsvcrt.LK_UNLCK, 0, 1, b"")], calls


def test_board_fund_flow_sorts_by_main_net_and_keeps_outflow_side(monkeypatch):
    """板块资金流换成腾讯板块榜:拉全量后在**本地**按主力净额排序 —— 流出侧必须看得到。

    上游只认 turnover / price / volume 三种排序(sort_type=zljlr 报"参数错误"),所以排序必须在本地做;
    原来东财 push2 分页断在第 2 页时"净流出最多"那一栏里全是净流入的板块 —— 标题在撒谎。
    """
    from sources import tencent_rank
    rows = [{"code": f"pt{i:04d}", "name": f"板块{i}", "pct": 1.0 - i * 0.1, "amount": 1e10,
             "main_net": (30 - i) * 1e8, "main_net_5d": (i - 30) * 1e8, "main_net_20d": (i - 30) * 1e8,
             "leader": "领涨股", "up_count": 10, "member_count": 40} for i in range(60)]
    monkeypatch.setattr(tencent_rank, "cn_board_rank", lambda kind, **_k: {"rows": rows, "total": len(rows), "failed_pages": []})
    r = eastmoney.board_fund_flow("industry", "today", 500)
    assert len(r["rows"]) == 60 and r["total"] == 60 and r["expected"] == 60, "取全:top_n 大于板块数时不该截"
    assert r["rows"][0]["main_net"] == 30e8 and r["rows"][-1]["main_net"] == -29e8, "按主力净额降序,两头都要在"
    assert r["rows"][0]["main_pct"] == round(30e8 / 1e10 * 100, 2), "主力净占比 = 主力净额 ÷ 板块成交额"
    assert r["rows"][0]["rank"] == 1 and r["rows"][-1]["rank"] == 60
    # top_n 截断只留流入侧 —— 这正是"默认 50"的语义
    cut = eastmoney.board_fund_flow("industry", "today", 10)
    assert len(cut["rows"]) == 10 and cut["expected"] == 10


def test_board_fund_flow_period_mapping_and_validation(monkeypatch):
    """腾讯只有当日 / 5 日 / 20 日三档主力净额:10 日要如实拒绝,不能拿 20 日冒充。"""
    from sources import tencent_rank
    rows = [{"code": "pt1", "name": "x", "pct": 1.0, "amount": 1e10, "main_net": 1e8, "main_net_5d": 5e8, "main_net_20d": 20e8,
             "leader": "", "up_count": 1, "member_count": 2}]
    monkeypatch.setattr(tencent_rank, "cn_board_rank", lambda kind, **_k: {"rows": rows, "total": 1, "failed_pages": []})
    r5 = eastmoney.board_fund_flow("industry", "5d", 10)
    assert r5["rows"][0]["main_net"] == 5e8 and r5["period"] == "5d"
    r20 = eastmoney.board_fund_flow("concept", "20d", 10)
    assert r20["rows"][0]["main_net"] == 20e8
    with pytest.raises(ValueError, match="三档"):
        eastmoney.board_fund_flow("industry", "10d", 10)
    with pytest.raises(ValueError):
        eastmoney.board_fund_flow("nope", "today", 10)


def test_industry_comparison_from_tencent_boards(monkeypatch):
    """行业对比:腾讯一二级行业 155 个;下跌家数 = 成分总数 − 上涨家数(含平盘),note 里写明。"""
    from sources import tencent_rank
    rows = [{"code": "pt1", "name": "电子", "kind": "industry", "pct": -2.86, "up_count": 60, "member_count": 496, "leader": "某股", "leader_pct": 3.0, "amount": 1e11},
            {"code": "pt2", "name": "银行", "kind": "industry", "pct": 0.5, "up_count": 30, "member_count": 42, "leader": "", "leader_pct": None, "amount": 5e10}]
    monkeypatch.setattr(tencent_rank, "cn_board_rank", lambda kind, **_k: {"rows": rows, "total": 2, "failed_pages": []})
    r = eastmoney.industry_comparison(10)
    assert [x["name"] for x in r["rows"]] == ["银行", "电子"], "按涨跌幅降序"
    assert r["rows"][1]["down_count"] == 436 and r["rows"][0]["down_count"] == 12
    assert r["total"] == 2 and r["top"][0]["rank"] == 1
