"""RSS 新闻雷达(移植自 simonlin1212/investment-news):datasources/rss_sources.json 的 106 个 tier-1 策展源 × 12 行业;stdlib xml.etree 解析(不依赖 feedparser),按源超时 + 并发 + **整块硬截止**,近 N 天过滤,红线关键词标记。
每个源的响应原文经 _http.http_get 落盘。"""
from __future__ import annotations

import os
import re
import sys
import contextvars
import threading
import time
import xml.etree.ElementTree as ET
from html import unescape
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import UA  # noqa: E402
from sources._http import http_get  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCES_PATH = os.path.abspath(os.path.join(HERE, "..", "..", "..", "..", "..", "datasources", "rss_sources.json"))
_NS = {"atom": "http://www.w3.org/2005/Atom", "dc": "http://purl.org/dc/elements/1.1/", "media": "http://search.yahoo.com/mrss/"}

#: 单源超时**拆成两段**:(连接, 读取)。🔴 连接只给 3 秒是实测结论 —— requests 的超时是
#: **每个地址**各算一次,不是整次请求的上限:量子位(`www.qbitai.com`)解析出 6 个地址、全被黑洞时
#: 6 × 12 秒 = 72 秒,整块页面就等它一个;TechCrunch 两个死角地址同样吃掉 24 秒(实测 2026-10-15)。
#: 拆开之后:量子位 ~18 秒、TechCrunch ~7 秒,而成功源的读取仍给足 10 秒。
RSS_CONNECT_TIMEOUT = 3
RSS_READ_TIMEOUT = 10

#: 整块**硬截止**(秒):从起并发算起,到点只收已经回来的源,没回来的如实记「未在截止时间内返回」。
#: 定标依据(2026-10-15 服务器实测两轮):健康源最慢 2.1 秒 / 中位 0.4 秒(差的一轮里最慢的健康源 ~7 秒);
#: 而黑洞源会一路吃满预算 —— 6 个地址的主机在"连接成功但 TLS/读取停住"时按读取超时各算一次(实测 60 秒)。
#: 等它们没有任何收益:10 秒给健康源留 1.4~4.8 倍余量,又不把等待转嫁给页面。
RSS_DEADLINE = 10

#: 整块硬截止的**环境覆盖**(部署侧 / 编排器按取数类型下发):页面同步取数保持 10 秒不等待;
#: **后台预取(warm)由编排器下发 90 秒** —— 「智东西」这类源只有后台那条路能进来(2026-10-16 实测:
#: 经境内 SOCKS 出口 ≈9KB/s,289KB 的 feed 要 30~40 秒;wechat2rss / werss / bestblogs 三个镜像站都没有它)。
RSS_DEADLINE_ENV = "VRA_RSS_DEADLINE"


def deadline_default() -> float:
    """整块硬截止的默认值:环境变量给了 ≥1 的数就用它,否则用 RSS_DEADLINE(10 秒)。"""
    try:
        v = float(os.environ.get(RSS_DEADLINE_ENV) or "")
    except ValueError:
        return RSS_DEADLINE
    return v if v >= 1 else RSS_DEADLINE

#: 境内出口(部署侧配置):清单里标了 `egress: "cn"` 的源改从这台 SOCKS 出口取。
#: 🔴 没设这个变量 = 行为与从前完全一致(全直连、失败如实记)—— 上游用户/本机开发都不受影响。
#: 实测依据:量子位从首尔直连是黑洞(6 个地址全埋,72 秒),经出口 3.2 秒拿到 200 的 feed。
CN_EGRESS_ENV = "VRA_CN_EGRESS_PROXY"
try:  # requests[socks] —— 只有配了出口的部署才需要它
    import socks  # noqa: F401
    _SOCKS_OK = True
except ImportError:
    _SOCKS_OK = False


def _proxy_for(src: dict) -> Optional[dict]:
    """这个源要不要走境内出口:清单标了 `egress: "cn"` 且部署配了出口地址。否则 None(直连)。"""
    if src.get("egress") != "cn":
        return None
    url = (os.environ.get(CN_EGRESS_ENV) or "").strip()
    if not url:
        return None
    # 域名解析也要在出口侧做,所以只收 socks5h://(socks5:// 会在本机解析,黑洞依旧)
    if not url.startswith("socks5h://"):
        raise ValueError(f"{CN_EGRESS_ENV} 只接受 socks5h:// 地址(解析要在出口侧做);收到:{url[:40]!r}")
    if not _SOCKS_OK:
        raise RuntimeError(f"{CN_EGRESS_ENV} 已配置但缺 SOCKS 支持:pip install 'requests[socks]'")
    return {"http": url, "https": url}


def load_sources(path: str = SOURCES_PATH) -> dict:
    import json
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _text(el, *paths) -> str:
    for p in paths:
        x = el.find(p, _NS)
        if x is not None:
            t = (x.text or "").strip()
            if not t and x.get("href"):
                return x.get("href")
            if t:
                return t
    return ""


def _parse_date(s: str) -> Optional[datetime]:
    if not s:
        return None
    try:
        dt = parsedate_to_datetime(s)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def parse_feed(content: bytes, limit: int = 20) -> list[dict]:
    """RSS 2.0 / Atom → [{title, link, published(ISO UTC), summary}]"""
    root = ET.fromstring(content)
    items = []
    for it in root.iter():
        tag = it.tag.split("}")[-1]
        if tag not in ("item", "entry"):
            continue
        # 标题和摘要常是 HTML 文本(Atom 的 type="html"、RSS 的 description):XML 解析只解一层,
        # 里面的 &#8217; / &amp; 还得再解一次,不然界面原样显示实体(The Verge 的标题就是这样)
        title = unescape(_text(it, "title", "atom:title"))
        link = _text(it, "link", "atom:link[@rel='alternate']", "atom:link", "guid")
        pub = _parse_date(_text(it, "pubDate", "atom:published", "atom:updated", "dc:date"))
        summary = unescape(re.sub(r"<[^>]+>", "", _text(it, "description", "atom:summary", "atom:content")))[:300]
        if title:
            items.append({"title": title.strip(), "link": link, "published": pub.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M") if pub else "", "summary": summary})
        if len(items) >= limit:
            break
    return items


def _assert_public_http_url(url: str) -> None:
    """取数前校验目标:只允许 http/https,且解析出的地址必须是公网(拒内网 / 回环 / 保留段)。

    源清单是仓库里的配置文件、不是用户输入;这道校验防的是配置被改坏或塞进内网地址,
    让取数进程去碰本机 / 内网服务(SSRF)。判据**复用 `core.cdp.assert_fetchable_url`** ——
    它的网段表是**显式列出**的,这正是规则测试要求的写法:别用 `is_private` 一类属性,
    那些属性的覆盖面随 Python 版本变(3.11 上连 100.64.0.0/10 都不算内网)。
    """
    from core.cdp import assert_fetchable_url
    assert_fetchable_url(url, what="RSS 源")


def _fetch_one(src: dict, per_source: int, timeout: int) -> dict:
    try:
        _assert_public_http_url(src["url"])
        # timeout 拆两段:连接用 RSS_CONNECT_TIMEOUT(每个解析出的地址各算一次),读取给 timeout
        r = http_get(src["url"], headers={"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5"},
                     timeout=(RSS_CONNECT_TIMEOUT, timeout), ext="xml", proxies=_proxy_for(src))
        r.raise_for_status()
        ref = getattr(r, "_vra_raw_ref", None)
        return {"source": src["name"], "industry": src.get("hint"), "ok": True, "items": [{**it, "_raw": ref} for it in parse_feed(r.content, per_source)]}
    except Exception as e:  # noqa: BLE001 — 单源失败不拖垮整体,记入结果
        return {"source": src["name"], "industry": src.get("hint"), "ok": False, "error": f"{type(e).__name__}: {str(e)[:120]}", "items": []}


def _fetch_all(pool: list[dict], per_source: int, timeout: int, workers: int, deadline: float) -> tuple[list[dict], list[str]]:
    """并发取所有源,**到点就收工**:返回 (已回来的结果, 没回来的源名)。

    🔴 为什么不用 ThreadPoolExecutor:它退出时会 join 所有工作线程(atexit),被放弃的慢源会把
       取数进程一起拖住 —— 信封明明已经攒好,进程却要等黑洞连接超时。这里用 **daemon 线程**,
       到点直接返回,落后线程随进程退出一起结束,不 join、不阻塞。
    🔴 并发上限仍然守着 workers(信号量):一次最多 workers 个源在取 —— 这条是"别猛打源"的红线。
    contextvars 逐个拷贝:让线程里的 http_get 仍记进同一个 capture(raw 落盘不丢)。
    """
    results: list[dict] = []
    returned: set[str] = set()
    lock = threading.Lock()
    sem = threading.Semaphore(max(1, int(workers)))

    def worker(src: dict) -> None:
        with sem:
            r = _fetch_one(src, per_source, timeout)
        with lock:
            results.append(r)
            returned.add(src["name"])

    t0 = time.monotonic()
    threads = []
    for src in pool:
        ctx = contextvars.copy_context()
        threads.append(threading.Thread(target=ctx.run, args=(worker, src), daemon=True, name=f"rss:{src['name']}"))
    for t in threads:
        t.start()
    for t in threads:
        left = deadline - (time.monotonic() - t0)
        if left <= 0:
            break
        t.join(left)
    return results, [s["name"] for s in pool if s["name"] not in returned]


def rss_news(industry: Optional[str] = None, sources: Optional[list] = None, per_source: int = 10, recent_days: int = 3,
             timeout: int = RSS_READ_TIMEOUT, workers: int = 16, max_sources: int = 40, deadline: Optional[float] = None) -> dict:
    """industry: 行业 key(ai / semiconductor / ...,见 rss_sources.json industries);sources: 指定源名列表;近 recent_days 天内条目;每源 per_source 条。
    timeout = 单源**读取**超时(连接超时固定 RSS_CONNECT_TIMEOUT);deadline = 整块硬截止(秒),不传则读 `VRA_RSS_DEADLINE`(缺省 10;后台预取由编排器下发 90)。
    返回 {industry, sources_tried, sources_ok, items:[{source, industry, title, link, published, summary, redline}], failures:[...]}"""
    deadline = deadline_default() if deadline is None else float(deadline)
    cfg = load_sources()
    pool = cfg["sources"]
    if sources:
        pool = [s for s in pool if s["name"] in set(sources)]
    elif industry:
        pool = [s for s in pool if s.get("hint") == industry]
    pool = [s for s in pool if s.get("type", "rss") == "rss"][:max_sources]
    if not pool:
        raise ValueError(f"无匹配 RSS 源(industry={industry!r}, sources={sources!r});可选行业: {[i['key'] for i in cfg.get('industries', [])]}")
    red = [k for k in cfg.get("redline_keywords", []) if k]
    cutoff = datetime.now(timezone.utc) - timedelta(days=recent_days)
    results, missing = _fetch_all(pool, per_source, timeout, workers, float(deadline))
    items, failures = [], []
    for r in results:
        if not r["ok"]:
            failures.append({"source": r["source"], "error": r.get("error")})
            continue
        for it in r["items"]:
            if it["published"] and datetime.strptime(it["published"], "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc) < cutoff:
                continue
            hit = [k for k in red if k in (it["title"] + it.get("summary", ""))]
            items.append({"source": r["source"], "industry": r["industry"], **it, "redline": hit})
    # 到点没回来的源如实记一笔(不算"取到 0 条",也不冒充成功):下一次取数会再试
    for name in missing:
        failures.append({"source": name, "error": f"该源在整块截止时间({deadline:g} 秒)内没返回,本次不等它(多为连不上/黑洞的源)"})
    items.sort(key=lambda x: x["published"], reverse=True)
    # industries 一起返回:界面要给用户切换行业,而**能切哪几个只有这份配置知道**。
    # 让界面自己抄一份行业表 = 配置改了界面不知道,选项与真实源静默对不上。
    return {"industry": industry, "sources_tried": len(pool), "sources_ok": len(pool) - len(failures),
            "items": items, "failures": failures, "recent_days": recent_days,
            "industries": [{"key": i.get("key"), "name": i.get("name")} for i in cfg.get("industries", []) if i.get("key")]}
