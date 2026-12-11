#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 回归测试

覆盖过去几轮实际踩到的故障点，避免修复被后续改动悄悄破坏：

  1. XML 解析：CDATA、裸 & 重试、含 DTD 的文档必须拒绝
  2. 去重：同一 URL 的两篇不同文章都要保留（FT 案例）
  3. 合并：一句话标题 vs 带前缀的完整标题要合并
  4. 合并：同一实体但主题不同的两条不能合并
  5. 证据分级：多源 / 一手发布 / 单一媒体
  6. 摘要截断：不能把「7.0」切成「7」
  7. 渲染：中文报告里不出现未翻译标题

运行：python3 -m unittest discover -s tests -v
"""

import importlib
import json
import os
import re
import sys
import unittest
from datetime import datetime, timezone
from html.parser import HTMLParser
from unittest.mock import patch

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE, "scripts"))

import collect as C  # noqa: E402
import render as R  # noqa: E402
import render_html as H  # noqa: E402
import publish_mive as P  # noqa: E402


RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>t</title>
<item><title>Big quake hits Tibet</title><link>https://x.test/a</link>
<description><![CDATA[At least 16 dead in a 7.0 magnitude quake.]]></description>
<pubDate>Thu, 22 Oct 2026 20:00:00 +0000</pubDate></item>
</channel></rss>"""

ATOM = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>a</title>
<entry><title>Atom item</title><link rel="alternate" href="https://x.test/b"/>
<summary>Atom summary text here</summary><updated>2026-10-22T20:00:00Z</updated></entry>
</feed>"""


def item(title, link, source="T", tier="A", section="world", summary="", when="2026-10-22T20:00:00+00:00",
         lang="en"):
    return {"title": title, "link": link, "summary": summary,
            "published_utc": when, "source_id": source.lower(), "source_name": source,
            "tier": tier, "lang": lang, "section": section}


class TestParsing(unittest.TestCase):
    def test_rss_cdata(self):
        entries = C.parse_feed(RSS, {"id": "x"})
        self.assertEqual(len(entries), 1)
        self.assertIn("Big quake", entries[0]["title"])
        self.assertIn("7.0", entries[0]["summary"])

    def test_atom(self):
        entries = C.parse_feed(ATOM, {"id": "x"})
        self.assertEqual(entries[0]["link"], "https://x.test/b")
        self.assertEqual(entries[0]["title"], "Atom item")

    def test_bare_ampersand_repaired(self):
        raw = b"""<?xml version="1.0"?><rss><channel><item>
        <title>A & B</title><link>https://x.test/c</link>
        <description>ok</description><pubDate>Thu, 22 Oct 2026 20:00:00 +0000</pubDate>
        </item></channel></rss>"""
        entries = C.parse_feed(raw, {"id": "x"})
        self.assertEqual(len(entries), 1)

    def test_dtd_rejected(self):
        raw = b"""<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY x "y">]><rss/>"""
        with self.assertRaises(ValueError):
            C.safe_xml_root(raw)


class TestMerging(unittest.TestCase):
    def test_containment_merges_prefixed_headline(self):
        a = C._prepare(item("Meta rekindles AI spending fears", "https://x.test/1",
                            source="Financial Times"))
        b = C._prepare(item("Nasdaq tumbles while Treasuries soar as Meta rekindles AI spending fears",
                            "https://x.test/2", source="Financial Times"))
        self.assertGreaterEqual(C._containment(a["tok"], b["tok"]), 0.8)

    def test_different_topic_same_entity_not_merged(self):
        ev = C.merge_events([
            item("Elon Musk says Tesla will sell 5 million cars", "https://x.test/a"),
            item("Elon Musk unveils new AI startup funding", "https://x.test/b"),
        ])
        self.assertEqual(len(ev), 2)

    def test_same_event_two_outlets_merged(self):
        ev = C.merge_events([
            item("Judge orders Trump to sit for deposition in BBC lawsuit", "https://x.test/a",
                 source="BBC News"),
            item("Judge orders Trump to sit for deposition in BBC lawsuit", "https://x.test/b",
                 source="The Guardian"),
        ])
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["source_count"], 2)

    def test_same_url_different_title_kept_apart(self):
        """FT 曾出现两篇不同文章共用同一链接；按标题区分后不能互相吞掉。"""
        items = [item("OpenAI trims valuation target to $1.25tn", "https://ft.test/same?id=1"),
                 item("Meta rekindles AI spending fears", "https://ft.test/same?id=1")]
        keys = {C._prepare(i)["item"]["title"] for i in items}
        self.assertEqual(len(keys), 2)
        # 合并阶段也不应把两篇不同主题的文章并成一条
        self.assertEqual(len(C.merge_events(items)), 2)


class TestEvidence(unittest.TestCase):
    def test_multi(self):
        ev = C.merge_events([item("Same headline about quake", "https://a/1", source="BBC News"),
                             item("Same headline about quake", "https://b/1", source="CBC News")])
        self.assertEqual(ev[0]["evidence"], "multi")

    def test_primary_official_release(self):
        ev = C.merge_events([item("商务部：前三季度消费数据发布", "https://a/2", source="中国新闻网",
                                  lang="zh", summary="据商务部消息，前三季度数据向好。")])
        self.assertEqual(ev[0]["evidence"], "primary")

    def test_primary_institution(self):
        ev = C.merge_events([item("WHO updates guidance", "https://a/3", source="WHO")])
        self.assertEqual(ev[0]["evidence"], "primary")

    def test_single_media(self):
        ev = C.merge_events([item("A local council meeting happened", "https://a/4",
                                  source="Some Paper", tier="B", summary="Council met on Tuesday.")])
        self.assertEqual(ev[0]["evidence"], "single")


class TestTextHandling(unittest.TestCase):
    def test_sentence_trim_keeps_decimal(self):
        text = "At least 16 died in a 7.0 magnitude quake. More details follow here."
        out = R.sentence_trim(text, 60)
        self.assertIn("7.0", out)

    def test_norm_title(self):
        self.assertEqual(C.norm_title("Meta rekindles AI spending fears"),
                         "metarekindlesaispendingfears")


class TestRender(unittest.TestCase):
    def _payload(self):
        return {
            "generated_utc": datetime.now(timezone.utc).isoformat(),
            "window_start_utc": datetime.now(timezone.utc).isoformat(),
            "window_hours": 12, "unique_item_count": 2, "event_count": 2,
            "sources_ok": 2, "sources_failed": 0, "failures": [],
            "sections": {
                "world": {"title": "国际时政", "count": 2, "pinned_count": 1, "lead": [], "events": [
                    {"key": "k1", "title": "English headline one", "section": "world",
                     "summary": "src", "published_utc": "2026-10-22T20:00:00+00:00",
                     "latest_utc": "2026-10-22T20:00:00+00:00", "source_count": 2,
                     "sources": [{"name": "BBC News", "url": "https://x/1", "tier": "A"}],
                     "tiers": ["A"], "langs": ["en"], "has_primary_wire": True,
                     "alt_titles": [], "all_titles": ["English headline one"],
                     "evidence": "multi", "score": 7},
                    {"key": "k2", "title": "Untranslated headline two", "section": "world",
                     "summary": "src", "published_utc": "2026-10-22T21:00:00+00:00",
                     "latest_utc": "2026-10-22T21:00:00+00:00", "source_count": 1,
                     "sources": [{"name": "Some Paper", "url": "https://x/2", "tier": "B"}],
                     "tiers": ["B"], "langs": ["en"], "has_primary_wire": False,
                     "alt_titles": [], "all_titles": ["Untranslated headline two"],
                     "evidence": "single", "score": 2},
                ]},
            },
        }

    def test_must_show_puts_a_backfilled_item_into_its_new_section(self):
        payload = self._payload()
        moved = payload["sections"]["world"]["events"][1]
        top = []
        entries = []
        for i in range(3):
            top.append({"key": f"t{i}", "title": f"Top story {i}", "section": "tech",
                        "summary": f"Top summary {i}", "published_utc": "2026-10-22T20:00:00+00:00",
                        "latest_utc": "2026-10-22T20:00:00+00:00", "source_count": 3,
                        "sources": [{"name": f"Wire {i}", "url": f"https://x/t{i}", "tier": "A"}],
                        "tiers": ["A"], "langs": ["en"], "has_primary_wire": True,
                        "alt_titles": [], "all_titles": [f"Top story {i}"],
                        "evidence": "multi", "score": 10})
            entries.append({"key": f"t{i}", "title": f"Top story {i}", "cn_title": f"焦点新闻 {i}",
                            "summary": f"焦点摘要 {i}", "highlight": i == 0})
        payload["sections"] = {
            "tech": {"title": "科技与 AI", "count": 4, "lead": [], "events": top + [moved]},
        }
        book = {"headline": "主线", "entries": entries}
        without = H.build(payload, book, "morning")
        with_force = H.build(payload, book, "morning", must_show={"k2"})
        self.assertNotIn("Untranslated headline two", without)
        self.assertIn("Untranslated headline two", with_force)
        self.assertIn("科技与 AI", with_force)

    def test_untranslated_never_rendered(self):
        book = {"headline": "主线", "overview": ["一", "二", "三"],
                "entries": [{"key": "k1", "title": "English headline one",
                             "cn_title": "中文标题一", "summary": "这是一条长度足够的测试摘要，用于验证渲染逻辑是否正常工作。",
                             "note": "", "highlight": True}]}
        md = R.render(self._payload(), book, "morning")
        self.assertIn("中文标题一", md)
        self.assertNotIn("Untranslated headline two", md)

    def test_single_source_labeled(self):
        payload = self._payload()
        ev = payload["sections"]["world"]["events"][0]
        ev["source_count"], ev["evidence"] = 1, "single"
        book = {"headline": "主线", "overview": ["一", "二", "三"],
                "entries": [{"key": "k1", "title": "English headline one",
                             "cn_title": "中文标题一", "summary": "这是一条长度足够的测试摘要，用于验证单源标注是否正确显示。",
                             "note": "", "highlight": True}]}
        md = R.render(payload, book, "morning")
        self.assertIn("单一媒体报道", md)

    def test_duplicate_key_highlight_picks_widest_coverage(self):
        """同一 key 对应两条事件时，要闻必须选信源更多的那条，不能选中孤证。"""
        payload = self._payload()
        events = payload["sections"]["world"]["events"]
        dup = json.loads(json.dumps(events[0]))
        dup["title"] = "English headline one (duplicate cluster)"
        dup["source_count"] = 11
        dup["sources"] = [{"name": f"Outlet {i}", "url": f"https://x/{i}", "tier": "A"}
                          for i in range(11)]
        events.insert(0, dup)
        book = {"headline": "主线", "overview": ["一", "二", "三"],
                "entries": [{"key": "k1", "title": "English headline one",
                             "cn_title": "中文标题一", "summary": "这是一条长度足够的测试摘要，用于验证重复 key 时要闻的信源数标注。",
                             "note": "", "highlight": True}]}
        md = R.render(payload, book, "morning")
        self.assertIn("交叉印证：11 家", md)
        self.assertNotIn("单一媒体报道", md)


class RenderedHTML(HTMLParser):
    """Inspect actual rendered elements, decoded text, attributes and document order."""

    def __init__(self, doc):
        super().__init__(convert_charrefs=True)
        self.nodes = []
        self.stack = []
        self.feed(doc)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = {"tag": tag, "attrs": dict(attrs), "text": "",
                "parents": tuple(n["tag"] for n in self.stack),
                "raw": self.get_starttag_text()}
        self.nodes.append(node)
        if tag not in {"meta", "link", "br", "hr", "img", "input"}:
            self.stack.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        for node in self.stack:
            node["text"] += data

    def find(self, tag, **attrs):
        return [n for n in self.nodes if n["tag"] == tag and all(
            n["attrs"].get(k) == v for k, v in attrs.items())]


class TestNewsMetadata(unittest.TestCase):
    def setUp(self):
        # NEWS_PUBLIC_URL is intentionally read at publisher import time.
        env = patch.dict(os.environ, {"NEWS_PUBLIC_URL": "https://mive.top/global-news/"})
        self.addCleanup(lambda: importlib.reload(P))
        env.start()
        self.addCleanup(env.stop)
        importlib.reload(P)
        self.payload = TestRender()._payload()
        # UTC date differs from Beijing date; edition must not be inferred from the hour.
        self.payload["generated_utc"] = "2026-10-27T23:30:00+00:00"
        self.payload["window_start_utc"] = "2026-10-27T11:30:00+00:00"
        self.book = {"headline": "全球市场与政策动态", "entries": [
            {"key": "k1", "cn_title": "中文标题一", "summary": "用于本地渲染测试的新闻摘要。",
             "highlight": True}]}
        self.reports = [{"file": "2026-10-28-morning.html", "date": "2026-10-28",
                         "edition": "morning", "title": "全球新闻早报 · 2026年10月28日",
                         "headline": "全球市场与政策动态"}]

    def only(self, page, tag, **attrs):
        nodes = page.find(tag, **attrs)
        self.assertEqual(len(nodes), 1, (tag, attrs, len(nodes)))
        return nodes[0]

    def assert_metadata(self, page, title, canonical, kind):
        self.assertEqual(self.only(page, "title")["text"], title)
        description = self.only(page, "meta", name="description")["attrs"]["content"]
        self.assertTrue(description.strip())
        self.assertEqual(self.only(page, "link", rel="canonical")["attrs"]["href"], canonical)
        expected = {"og:type": kind, "og:title": title, "og:description": description,
                    "og:url": canonical, "og:image": "https://mive.top/og-cover.png"}
        for key, value in expected.items():
            node = self.only(page, "meta", property=key)
            self.assertIn("head", node["parents"])
            self.assertEqual(node["attrs"]["content"], value)
            self.assertEqual(set(node["attrs"]), {"property", "content"})
        expected = {"twitter:card": "summary_large_image", "twitter:title": title,
                    "twitter:description": description, "twitter:url": canonical,
                    "twitter:image": "https://mive.top/og-cover.png"}
        for key, value in expected.items():
            node = self.only(page, "meta", name=key)
            self.assertIn("head", node["parents"])
            self.assertEqual(node["attrs"]["content"], value)
            self.assertEqual(set(node["attrs"]), {"name", "content"})
        return description

    def assert_top_navigation(self, page, archive=False):
        nav = self.only(page, "nav", **{"class": "site-nav"})
        self.assertTrue(nav["attrs"].get("aria-label"))
        header = page.find("header")[0]
        self.assertLess(page.nodes.index(nav), page.nodes.index(header))
        first = page.find("a")[0]
        self.assertEqual(first["attrs"]["href"], "https://mive.top/")
        self.assertIn("返回 Mive Terminal 工作台", first["text"])
        self.assertIn("nav", first["parents"])
        self.assertNotEqual(first["attrs"].get("tabindex"), "-1")
        if not archive:
            second = page.find("a")[1]
            self.assertEqual(second["attrs"]["href"], "index.html")
            self.assertIn("往期", second["text"])
            self.assertIn("nav", second["parents"])
        # Check styles emitted with the HTML, not Python source text.
        css = "\n".join(n["text"] for n in page.find("style"))
        link_rule = re.search(r"\.site-nav a\s*\{([^}]+)\}", css)
        self.assertIsNotNone(link_rule)
        self.assertRegex(link_rule.group(1), r"min-height\s*:\s*44px")
        self.assertRegex(link_rule.group(1), r"display\s*:\s*inline-flex")
        focus_rule = re.search(r"\.site-nav a:focus-visible\s*\{([^}]+)\}", css)
        self.assertIsNotNone(focus_rule)
        self.assertRegex(focus_rule.group(1), r"outline\s*:\s*[2-9]px solid")
        self.assertRegex(focus_rule.group(1), r"outline-offset\s*:\s*[2-9]px")

    def test_article_metadata_uses_beijing_date_and_explicit_edition(self):
        for edition, title, canonical in [
            ("morning", "全球新闻早报 · 2026年10月28日",
             "https://mive.top/global-news/2026-10-28-morning.html"),
            ("evening", "全球新闻晚报 · 2026年10月28日",
             "https://mive.top/global-news/2026-10-28-evening.html"),
        ]:
            with self.subTest(edition=edition):
                page = RenderedHTML(H.build(self.payload, self.book, edition))
                description = self.assert_metadata(page, title, canonical, "article")
                self.assertIn(title, description)
                self.assertIn(self.book["headline"], description)

    def test_article_headline_and_story_title_are_escaped(self):
        text = '新闻 "双引号" \'单引号\' <script>not_code</script> < > &'
        self.book["headline"] = text
        self.book["entries"][0]["cn_title"] = text
        doc = H.build(self.payload, self.book, "morning")
        page = RenderedHTML(doc)
        description = self.assert_metadata(
            page, "全球新闻早报 · 2026年10月28日",
            "https://mive.top/global-news/2026-10-28-morning.html", "article")
        self.assertIn(text, description)
        self.assertIn(text, [n["text"] for n in page.find("h3")])
        self.assertEqual(self.only(page, "p", **{"class": "headline"})["text"], text)
        raw = self.only(page, "meta", name="description")["raw"]
        for entity in ("&quot;", "&#x27;", "&lt;", "&gt;", "&amp;"):
            self.assertIn(entity, raw)
        self.assertNotIn("<script>not_code</script>", doc)

    def test_article_blank_headline_has_a_truthful_fallback(self):
        for book in ({}, {"headline": ""}, {"headline": " \t "}):
            with self.subTest(book=book):
                page = RenderedHTML(H.build(self.payload, book, "morning"))
                description = self.assert_metadata(
                    page, "全球新闻早报 · 2026年10月28日",
                    "https://mive.top/global-news/2026-10-28-morning.html", "article")
                self.assertIn("全球新闻早报 · 2026年10月28日", description)
                self.assertIn("信源", description)
                self.assertIn("汇总", description)

    def test_article_has_accessible_top_workbench_and_archive_links(self):
        page = RenderedHTML(H.build(self.payload, self.book, "morning"))
        self.assert_top_navigation(page)

    def test_archive_metadata_describes_reports_not_latest_alias(self):
        page = RenderedHTML(P.render_index(self.reports))
        description = self.assert_metadata(page, "全球新闻 · 每日简报",
                                           "https://mive.top/global-news/index.html", "website")
        self.assertIn("归档", description)
        self.assertIn(self.reports[0]["headline"], description)
        self.assertTrue(page.find("a", href="2026-10-28-morning.html"))

    def test_empty_archive_still_has_metadata_and_top_link(self):
        page = RenderedHTML(P.render_index([]))
        description = self.assert_metadata(page, "全球新闻 · 每日简报",
                                           "https://mive.top/global-news/index.html", "website")
        self.assertIn("归档", description)
        self.assertNotIn("最新一期", description)
        self.assertFalse(page.find("a", href="latest.html"))
        self.assertFalse(page.find("li"))
        self.assert_top_navigation(page, archive=True)

    def test_description_does_not_double_terminal_punctuation(self):
        self.book["headline"] = "全球市场与政策动态。"
        article = RenderedHTML(H.build(self.payload, self.book, "morning"))
        description = self.assert_metadata(
            article, "全球新闻早报 · 2026年10月28日",
            "https://mive.top/global-news/2026-10-28-morning.html", "article")
        self.assertIn("全球市场与政策动态。", description)
        self.assertNotIn("。。", description)
        self.reports[0]["headline"] = "全球市场与政策动态。"
        archive = RenderedHTML(P.render_index(self.reports))
        description = self.assert_metadata(
            archive, "全球新闻 · 每日简报",
            "https://mive.top/global-news/index.html", "website")
        self.assertIn("全球市场与政策动态。", description)
        self.assertNotIn("。。", description)

    def test_archive_escapes_latest_title_when_headline_is_empty(self):
        text = '标题 "引号" \'单引号\' <script>not_code</script> < > &'
        self.reports[0].update(title=text, headline="")
        doc = P.render_index(self.reports)
        page = RenderedHTML(doc)
        description = self.assert_metadata(page, "全球新闻 · 每日简报",
                                           "https://mive.top/global-news/index.html", "website")
        self.assertIn(text, description)
        self.assertEqual(self.only(page, "h2")["text"], text)
        raw = self.only(page, "meta", name="description")["raw"]
        for entity in ("&quot;", "&#x27;", "&lt;", "&gt;", "&amp;"):
            self.assertIn(entity, raw)
        self.assertNotIn("<script>not_code</script>", doc)

    def test_archive_has_accessible_top_workbench_link(self):
        self.assert_top_navigation(RenderedHTML(P.render_index(self.reports)), archive=True)

    def test_public_url_retains_configured_directory_for_both_pages(self):
        for base, directory in [
            ("https://news.example.test/briefs", "https://news.example.test/briefs/"),
            ("http://news.example.test:8080/a&b///", "http://news.example.test:8080/a&b/"),
        ]:
            with self.subTest(base=base):
                os.environ["NEWS_PUBLIC_URL"] = base
                importlib.reload(P)
                article = RenderedHTML(H.build(self.payload, self.book, "evening"))
                archive = RenderedHTML(P.render_index([]))
                self.assert_metadata(article, "全球新闻晚报 · 2026年10月28日",
                                     directory + "2026-10-28-evening.html", "article")
                self.assert_metadata(archive, "全球新闻 · 每日简报",
                                     directory + "index.html", "website")

    def test_public_url_rejects_unsafe_or_malformed_directory(self):
        for base in ("javascript:alert(1)", "data:text/html,test", "ftp://news.test/",
                     "//news.test/", "/global-news/", "", "https://",
                     "https://news.test:bad/", "https://news.test/?next=1",
                     "https://news.test/#latest", "https://news.test/\\bad",
                     "https://news.test/\nbad"):
            os.environ["NEWS_PUBLIC_URL"] = base
            importlib.reload(P)
            for name, render in (
                ("article", lambda: H.build(self.payload, self.book, "morning")),
                ("archive", lambda: P.render_index([])),
            ):
                with self.subTest(base=base, page=name):
                    with self.assertRaisesRegex(ValueError, "NEWS_PUBLIC_URL"):
                        render()

    def test_existing_theme_and_ui_scripts_remain_external(self):
        for name, doc, expected in (
            ("article", H.build(self.payload, self.book, "morning"),
             ["news-theme.js", "news-ui.js"]),
            ("archive", P.render_index([]), ["news-theme.js"]),
        ):
            with self.subTest(page=name):
                page = RenderedHTML(doc)
                scripts = page.find("script")
                self.assertEqual([n["attrs"].get("src") for n in scripts], expected)
                self.assertTrue(all(not n["text"].strip() for n in scripts))
                self.assertIn("head", scripts[0]["parents"])
                if name == "article":
                    self.assertIn("defer", scripts[1]["attrs"])
                self.assertFalse(any(k.startswith("on") for n in page.nodes for k in n["attrs"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
