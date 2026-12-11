#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""sitemap 生成器测试：临时目录，不触碰真实站点。"""
import importlib.util
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("build_sitemap", BASE.parent / "deploy" / "build_sitemap.py")
S = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(S)


class TestSitemap(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "desktop" / "public").mkdir(parents=True)
        (self.root / "desktop" / "dist").mkdir(parents=True)
        (self.root / "news-desk" / "reports").mkdir(parents=True)
        (self.root / "desktop" / "public" / "sitemap.xml").write_text(
            '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            '<url><loc>https://mive.top/</loc><lastmod>2026-01-01</lastmod><priority>1.0</priority></url>'
            '<url><loc>https://mive.top/sectors/humanoid</loc><lastmod>2026-01-01</lastmod></url>'
            '<url><loc>https://mive.top/my-stocks</loc></url>'
            '</urlset>', encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def write_reports(self):
        for name in ("2026-10-27-morning.html", "2026-10-28-morning.html", "index.html", "latest.html"):
            (self.root / "news-desk" / "reports" / name).write_text("x")

    def locs(self, text):
        return [node.text for node in ET.fromstring(text).iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]

    def test_build_adds_public_routes_and_news_but_not_private(self):
        self.write_reports()
        code = S.main(["--root", str(self.root), "--today", "2026-10-28"])
        self.assertEqual(code, 0)
        source = (self.root / "desktop" / "public" / "sitemap.xml").read_text()
        dist = (self.root / "desktop" / "dist" / "sitemap.xml").read_text()
        self.assertEqual(source, dist)
        locs = self.locs(source)
        for url in (
            "https://mive.top/",
            "https://mive.top/close-review/",
            "https://mive.top/astock/",
            "https://mive.top/global-news/index.html",
            "https://mive.top/global-news/latest.html",
            "https://mive.top/global-news/2026-10-27-morning.html",
            "https://mive.top/global-news/2026-10-28-morning.html",
            "https://mive.top/sectors/humanoid",
        ):
            self.assertIn(url, locs)
        self.assertNotIn("https://mive.top/my-stocks", locs, "私人路由不能进 sitemap")
        self.assertEqual(locs.count("https://mive.top/global-news/index.html"), 1, "不能重复")

    def test_check_mode_does_not_write_and_detects_stale(self):
        self.write_reports()
        self.assertEqual(S.main(["--root", str(self.root), "--today", "2026-10-28", "--check"]), 1)
        before = (self.root / "desktop" / "public" / "sitemap.xml").read_text()
        self.assertEqual(S.main(["--root", str(self.root), "--today", "2026-10-28"]), 0)
        self.assertEqual(S.main(["--root", str(self.root), "--today", "2026-10-28", "--check"]), 0)
        self.assertNotEqual(before, (self.root / "desktop" / "public" / "sitemap.xml").read_text())


if __name__ == "__main__":
    unittest.main(verbosity=2)
