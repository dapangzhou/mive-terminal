"""同花顺 iwencai(问财)源:NL 语义搜索研报 / 公告 / 新闻 + NL 数据查询。需要环境变量 IWENCAI_API_KEY(可选 IWENCAI_BASE_URL)。移植自 a-stock-data SKILL.md §2.3。

🔴 路由(2026-10-16):这两个端点标 `egress: "cn"`,**正常由上海中继执行取数**(该域名 DNS 已变为纯 IPv4、
   首尔直连是黑洞);下面注释里"从首尔走 IPv6 / IPv4 黑洞"是**改路由之前**的现场记录,保留作历史,
   排障别按它走(见 deploy/README.md 的问财一节)。
"""
from __future__ import annotations

import os
import secrets
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources._http import http_post  # noqa: E402


def _base() -> str:
    return os.environ.get("IWENCAI_BASE_URL", "https://openapi.iwencai.com")


def _headers() -> dict:
    key = os.environ.get("IWENCAI_API_KEY", "")
    if not key:
        raise RuntimeError("问财未配置 Key(IWENCAI_API_KEY 未设置):激活后本端点即可用;页面按需查询,不自动占用额度")
    return {"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Claw-Call-Type": "normal", "X-Claw-Skill-Id": "report-search", "X-Claw-Skill-Version": "2.0.0",
            "X-Claw-Plugin-Id": "none", "X-Claw-Plugin-Version": "none", "X-Claw-Trace-Id": secrets.token_hex(32)}


def _post(path: str, payload: dict, key: str) -> list:
    # 超时用 (连接, 读取) 二元组,连接只给 6 秒:这个域名从首尔走 IPv6(实测 0.7 秒),
    # 但它的 **IPv4 是黑洞**(连接一直挂到超时,不 RST)。urllib3 会 IPv6 → IPv4 逐个地址试,
    # IPv6 偶尔整体抽风时,后面两组 IPv4 会把一次调用拖到三分半(实测 12 次里 1 次、耗时 210 秒)。
    # 压成 6 秒连接:正常路径无感,最坏情况从 ~210 秒降到 ~54 秒,失败也更快回到调用方。
    r = http_post(f"{_base()}{path}", json_body=payload, headers=_headers(), timeout=(6, 30))
    if r.status_code == 401:
        # 🔴 401 两种含义(社区实测):Key 无效,**或当日额度用尽** —— 超限也返回 401(invalid_token),
        #    不是 429。别把"今天查太多"读成"Key 配错了";额度按自然日重置。
        raise RuntimeError("问财 401:Key 无效,或当日额度已用尽(官方约 100 次/日,超限同样返回 401;额度按日重置,明天自动恢复)")
    if r.status_code != 200:
        raise RuntimeError(f"iwencai HTTP {r.status_code}: {r.text[:200]}")
    data = r.json()
    if data.get("status_code", 0) != 0:
        raise RuntimeError(f"iwencai error: {data.get('status_msg', '')}")
    return data.get(key) or []


def iwencai_search(query: str, channel: str = "report", size: int = 50) -> list[dict]:
    """channel: report / announcement / news;同一 uid 仅保留 score 最高段落,按 publish_date 倒序。"""
    arts = _post("/v1/comprehensive/search", {"channels": [channel], "app_id": "AIME_SKILL", "query": query, "size": size}, "data")
    best: dict = {}
    for a in arts:
        uid = a.get("uid", "") or f"{a.get('title', '')}|{a.get('publish_date', '')}"
        if uid not in best or float(a.get("score", 0)) > float(best[uid].get("score", 0)):
            best[uid] = a
    return sorted(best.values(), key=lambda x: x.get("publish_date", ""), reverse=True)


def iwencai_query(query: str, page: int = 1, limit: int = 50) -> list[dict]:
    """NL 数据查询(结构化行)"""
    return _post("/v1/query2data", {"query": query, "page": str(page), "limit": str(limit), "is_cache": "1", "expand_index": "true"}, "datas")
