"""RSS / Atom 解析离线测试:标题与摘要里的 HTML 实体要解开。不访问网络。"""
from __future__ import annotations

import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sources import headlines, rss  # noqa: E402

# The Verge 的原样写法:Atom 标题标 type="html",CDATA 里还是实体
ATOM = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
        '<title type="html"><![CDATA[&#8216;Pure insanity&#8217;: OpenAI&#8217;s latest drop]]></title>'
        '<link rel="alternate" href="https://v.com/1"/><published>2026-10-09T12:00:00Z</published>'
        '<summary type="html"><![CDATA[<p>R&amp;D &#8212; 3 &lt; 5</p>]]></summary></entry></feed>')
# RSS 2.0 里多转义一层的写法:XML 解析后剩下 &#8217;
RSS = ('<rss><channel><item><title>Nvidia&amp;#8217;s racks ship to AT&amp;T</title>'
       '<link>https://r.com/1</link><pubDate>Fri, 09 Oct 2026 12:00:00 GMT</pubDate></item></channel></rss>')


def test_atom_html_title_and_summary_are_unescaped():
    [it] = rss.parse_feed(ATOM.encode())
    assert it["title"] == "‘Pure insanity’: OpenAI’s latest drop"
    # 先去标签再解实体:原文里转义过的 "<" 是正文,不能当标签删掉
    assert it["summary"] == "R&D — 3 < 5"


def test_double_escaped_rss_title_is_unescaped():
    [it] = rss.parse_feed(RSS.encode())
    assert it["title"] == "Nvidia’s racks ship to AT&T"


def test_techmeme_rss_fallback_matches_river_text():
    [it] = headlines._parse_rss(RSS)
    assert it["title"] == "Nvidia’s racks ship to AT&T"


def test_内网地址在发请求前被拒():
    """源清单来自配置文件,校验仍不能省:环回 / 私网 / 非 http(s) 在发请求前就挡掉(SSRF 防线)。

    判据复用 core.cdp 的显式网段表(不用 is_private 一类属性 —— 规则测试盯着这条)。
    """
    cases = [
        ("http://127.0.0.1:8080/feed", "拒绝访问内网"),
        ("https://10.0.0.5/feed", "拒绝访问内网"),
        ("http://169.254.169.254/latest/meta-data", "拒绝访问内网"),
        ("ftp://example.com/feed", "只允许 http/https"),
        ("file:///etc/passwd", "只允许 http/https"),
        ("https:///feed", "没有主机名"),
    ]
    for url, expect in cases:
        out = rss._fetch_one({"name": "bad", "url": url}, 3, 2)
        assert out["ok"] is False, (url, out)
        assert expect in out["error"], f"{url}: {out['error']}"


def test_境内出口_只对标记源生效_没配则全直连():
    """egress=cn 的源在部署配了 VRA_CN_EGRESS_PROXY 时才走出口;没配 = 行为与从前一致(全直连)。"""
    seen: dict = {}

    class FakeResp:
        content = b"<rss><channel></channel></rss>"
        _vra_raw_ref = None

        def raise_for_status(self) -> None:
            return None

    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        seen["proxies"] = kw.get("proxies")
        return FakeResp()

    original_get, original_socks = rss.http_get, rss._SOCKS_OK
    original_assert = rss._assert_public_http_url
    rss.http_get, rss._SOCKS_OK = fake_get, True
    rss._assert_public_http_url = lambda url: None   # 目标校验有自己的测试;这里只测出口路由
    marked = {"name": "量子位", "url": "https://example.invalid/feed", "egress": "cn"}
    plain = {"name": "OpenAI", "url": "https://example.invalid/feed2"}
    try:
        # ① 没配出口:连标记源也直连(上游用户/本机开发不受影响)
        os.environ.pop(rss.CN_EGRESS_ENV, None)
        rss._fetch_one(marked, 3, 2)
        assert seen["proxies"] is None, seen

        # ② 配了出口:只有标记源带 proxies,其它源照旧
        os.environ[rss.CN_EGRESS_ENV] = "socks5h://127.0.0.1:1080"
        expect = {"http": "socks5h://127.0.0.1:1080", "https": "socks5h://127.0.0.1:1080"}
        rss._fetch_one(marked, 3, 2)
        assert seen["proxies"] == expect, seen
        rss._fetch_one(plain, 3, 2)
        assert seen["proxies"] is None, seen

        # ③ 配置写错 / 缺 SOCKS 支持:如实失败,不当成取到
        os.environ[rss.CN_EGRESS_ENV] = "http://127.0.0.1:1080"
        out = rss._fetch_one(marked, 3, 2)
        assert out["ok"] is False and "socks5h" in out["error"], out

        os.environ[rss.CN_EGRESS_ENV] = "socks5h://127.0.0.1:1080"
        rss._SOCKS_OK = False
        out = rss._fetch_one(marked, 3, 2)
        assert out["ok"] is False and "requests[socks]" in out["error"], out
    finally:
        rss.http_get, rss._SOCKS_OK = original_get, original_socks
        rss._assert_public_http_url = original_assert
        os.environ.pop(rss.CN_EGRESS_ENV, None)


def test_单源超时拆成连接与读取两段():
    """黑洞主机解析出多个地址时,连接超时是**每个地址**各算一次 ——
    所以必须把连接压到 3 秒(实测 6 个地址 × 12 秒 = 72 秒拖垮整块)。"""
    seen: dict = {}

    class FakeResp:
        content = b"<rss><channel></channel></rss>"
        _vra_raw_ref = None

        def raise_for_status(self) -> None:
            return None

    def fake_get(url, params=None, headers=None, timeout=None, **kw):
        seen["timeout"] = timeout
        return FakeResp()

    original = rss.http_get
    original_assert = rss._assert_public_http_url
    rss.http_get = fake_get
    rss._assert_public_http_url = lambda url: None   # 目标校验有自己的测试;这里只测超时拆分
    try:
        rss._fetch_one({"name": "x", "url": "https://example.invalid/feed"}, 5, 10)
    finally:
        rss.http_get = original
        rss._assert_public_http_url = original_assert
    assert seen["timeout"] == (rss.RSS_CONNECT_TIMEOUT, 10), seen["timeout"]
    assert rss.RSS_CONNECT_TIMEOUT <= 3, "连接超时必须压短:它是按解析出的每个地址各算一次的"


def test_整块硬截止_慢源不再拖垮整块():
    """一个黑洞源(实测量子位 72 秒)不该让整块页面等它:到点收工,慢源如实记未返回。"""
    item = {"title": "t", "link": "https://e.invalid/1", "published": "2026-10-15 00:00", "summary": ""}

    def fake_fetch(src, per_source, timeout):
        if src["name"] == "量子位":
            time.sleep(5)          # 模拟黑洞:远超截止
        return {"source": src["name"], "industry": src.get("hint"), "ok": True, "items": [item]}

    original = rss._fetch_one
    rss._fetch_one = fake_fetch
    try:
        t0 = time.monotonic()
        out = rss.rss_news(sources=["OpenAI", "DeepMind", "量子位"], deadline=0.6)
        dur = time.monotonic() - t0
    finally:
        rss._fetch_one = original
    assert dur < 3, f"整块被慢源拖住:{dur:.1f}s"
    assert out["sources_tried"] == 3
    assert out["sources_ok"] == 2, out["failures"]
    assert any(f["source"] == "量子位" and "截止时间" in f["error"] for f in out["failures"]), out["failures"]
    assert out["items"], "健康源的条目应该照常返回"


def test_deadline_env_override(monkeypatch):
    """整块硬截止的默认值:`VRA_RSS_DEADLINE` 给正数就用它(后台预取由编排器下发 90),缺省 / 非法回 10 秒。

    🔴 页面同步取数**不设**这个变量 —— 10 秒是"不把等待转嫁给用户"的底线;放宽只发生在无人等待的后台预取。
       智东西经境内出口实测要 30~40 秒(≈9KB/s × 289KB),镜像站(xlab / werss / bestblogs)都没有它
       ⇒ 只有后台那条路能把它收进缓存(2026-10-16 实测)。
    """
    monkeypatch.delenv(rss.RSS_DEADLINE_ENV, raising=False)
    assert rss.RSS_DEADLINE == 10 and rss.deadline_default() == 10
    monkeypatch.setenv(rss.RSS_DEADLINE_ENV, "90")
    assert rss.deadline_default() == 90
    for bad in ("0", "-5", "abc", " "):
        monkeypatch.setenv(rss.RSS_DEADLINE_ENV, bad)
        assert rss.deadline_default() == rss.RSS_DEADLINE, bad
    # 不传 deadline 时走环境(预取路径);显式传参仍然优先(测试与调用方覆盖)
    item = {"title": "t", "link": "https://e.invalid/1", "published": "2026-10-15 00:00", "summary": ""}
    seen = {}

    def fake_fetch(src, per_source, timeout):
        return {"source": src["name"], "industry": src.get("hint"), "ok": True, "items": [item]}

    original = rss._fetch_one
    rss._fetch_one = fake_fetch
    try:
        monkeypatch.setenv(rss.RSS_DEADLINE_ENV, "90")
        out = rss.rss_news(sources=["OpenAI"])
    finally:
        rss._fetch_one = original
    assert out["sources_ok"] == 1, out["failures"]
