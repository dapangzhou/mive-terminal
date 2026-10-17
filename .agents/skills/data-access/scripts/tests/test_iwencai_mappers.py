"""问财(iwencai)源的离线测试:错误语义(401 = Key 无效 **或当日额度用尽**)+ 网页卡片要用的 extra 形状。全程不联网。"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
from sources import iwencai, mappers_cn  # noqa: E402


def _ctx(args: dict) -> dict:
    return {"script": "iwencai_query", "symbol": "", "market": "CN", "source": "iwencai", "endpoint": "iwencai query2data",
            "raw_ref": None, "raws": [], "as_of": None, "args": args, "ep": {}}


class _Resp:
    def __init__(self, status_code: int, body: dict | None = None, text: str = ""):
        self.status_code, self._body, self.text = status_code, body or {}, text

    def json(self) -> dict:
        return self._body


def test_status_401_says_key_or_quota(monkeypatch):
    """401 = Key 无效 **或当日额度用尽**,不能笼统当「Key 错」;也不能说成「没数据」。"""
    monkeypatch.setenv("IWENCAI_API_KEY", "sk-dummy")
    monkeypatch.setattr(iwencai, "http_post", lambda *a, **k: _Resp(401, text='{"error":"invalid_token"}'))
    with pytest.raises(RuntimeError) as e:
        iwencai.iwencai_query("创业板指最新市盈率")
    msg = str(e.value)
    assert "401" in msg and "额度" in msg and "100" in msg
    # 别把额度用尽误报成「你问得不对」/「没有数据」
    assert "无数据" not in msg and "问法" not in msg


def test_missing_key_hint(monkeypatch):
    """没配 Key 时给的是「未配置」而不是 401(两种状态页面文案必须不同)。"""
    monkeypatch.delenv("IWENCAI_API_KEY", raising=False)
    with pytest.raises(RuntimeError) as e:
        iwencai.iwencai_query("q")
    assert "IWENCAI_API_KEY" in str(e.value) and "未配置" in str(e.value)


def test_query_map_rows_into_extra():
    rows = [{"市盈率(PE,TTM)": 34.56, "指数简称": "创业板指", "是否停牌": False},
            {"市盈率(PE,TTM)": None, "指数简称": "创业板指", "指数简介": "x" * 500, "嵌套": {"a": 1}}]
    res = mappers_cn.iwencai_query_map(rows, _ctx({"query": "创业板指最新市盈率", "limit": 30}))
    ex = res["extra"]
    assert ex["count"] == 2 and ex["shown"] == 2
    assert ex["rows"][0]["市盈率(PE,TTM)"] == 34.56 and ex["rows"][0]["是否停牌"] is False
    assert ex["rows"][1]["市盈率(PE,TTM)"] == ""          # None → 空串(界面显示「—」是页面的事)
    assert len(ex["rows"][1]["指数简介"]) == 120           # 长文本截断,不让一行撑爆快照
    assert isinstance(ex["rows"][1]["嵌套"], str)
    assert ex["guard"] and "100 次/日" in ex["guard"]      # 读法护栏与额度事实随信封下发
    # 证据里仍保留一行一条(截断的 JSON 只作档案,不是结构化数据源)
    assert [e["field"] for e in res["evidence"]].count("iwencai_query_row") == 2


def test_query_map_empty_is_failed():
    res = mappers_cn.iwencai_query_map([], _ctx({"query": "q", "limit": 30}))
    assert res["status"] == "failed" and "无数据" in res["reason"]


def test_search_map_items_with_org_and_url():
    arts = [{"uid": "u1", "title": "存储芯片涨价", "publish_date": "2026-10-15 08:00:00", "score": 0.87,
             "extra": '{"organization": "财联社", "url": "https://example.com/a"}'},
            {"uid": "u2", "title": "第二条", "publish_date": "2026-10-14", "score": "0.5", "extra": "not-json"}]
    res = mappers_cn.iwencai_search_map(arts, _ctx({"query": "存储涨价", "channel": "news", "size": 20}))
    items = res["extra"]["items"]
    assert res["extra"]["channel"] == "news" and len(items) == 2
    assert items[0]["title"] == "存储芯片涨价" and items[0]["date"] == "2026-10-15"
    assert items[0]["org"] == "财联社" and items[0]["url"] == "https://example.com/a"
    assert items[1]["org"] == "" and items[1]["url"] == ""   # 坏 JSON / 缺字段都不崩
    assert res["extra"]["guard"] == mappers_cn.IWENCAI_GUARD


def test_registry_declares_cache_window():
    import json
    reg = json.loads((SCRIPTS.parents[3] / "datasources" / "registry.json").read_text(encoding="utf-8"))
    eps = {e["id"]: e for e in reg["endpoints"]}
    for eid in ("iwencai_search", "iwencai_query"):
        assert eps[eid].get("cache_max_age_sec") == 3600, eid
        assert eps[eid].get("egress") == "cn", eid
