#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成站点地图：稳定公开路由 + 新闻期次。

只收录匿名可访问的公开页面；私人台账路由永远不进来。源文件写到
desktop/public/sitemap.xml，构建产物存在时同步写 desktop/dist/sitemap.xml。

用法：
    python3 deploy/build_sitemap.py --root /opt/vibe-research
    python3 deploy/build_sitemap.py --root . --today 2026-10-28 --check
"""

import argparse
import html
import re
import sys
from datetime import date
from pathlib import Path

SITE = "https://mive.top"
REPORT_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-(morning|evening)\.html$")
PRIVATE_PREFIXES = ("/api/", "/my-stocks", "/calendar", "/inbox", "/my-reports",
                    "/notes", "/settings", "/login", "/q-admin-")

# 固定公开入口。新闻页由 reports/ 扫描补齐；板块子页沿用现有 sitemap。
BASE_ROUTES = [
    ("/", "daily", "1.0"),
    ("/daily-review", "daily", "0.9"),
    ("/intel", "hourly", "0.9"),
    ("/signals", "daily", "0.9"),
    ("/sectors", "weekly", "0.8"),
    ("/research", "weekly", "0.9"),
    ("/debate", "weekly", "0.7"),
    ("/backtest", "weekly", "0.7"),
    ("/candidates", "weekly", "0.7"),
    ("/radar/", "hourly", "0.8"),
    ("/global-news/", "daily", "0.8"),
    ("/xuanxue/", "weekly", "0.7"),
]


def read_existing(path):
    """保留已有条目与 lastmod；解析失败时从固定路由重建。"""
    rows = {}
    if not path.is_file():
        return rows
    text = path.read_text(encoding="utf-8")
    for block in re.findall(r"<url>.*?</url>", text, re.S):
        loc = re.search(r"<loc>(.*?)</loc>", block, re.S)
        if not loc:
            continue
        url = html.unescape(loc.group(1).strip())
        rows[url] = {
            "lastmod": (re.search(r"<lastmod>(.*?)</lastmod>", block, re.S) or [None, ""])[1],
            "changefreq": (re.search(r"<changefreq>(.*?)</changefreq>", block, re.S) or [None, ""])[1],
            "priority": (re.search(r"<priority>(.*?)</priority>", block, re.S) or [None, ""])[1],
        }
    return rows


def build(root, today):
    root = Path(root)
    source = root / "desktop" / "public" / "sitemap.xml"
    reports = root / "news-desk" / "reports"
    rows = read_existing(source)
    for path, freq, priority in BASE_ROUTES:
        url = SITE + path
        row = rows.setdefault(url, {})
        if path == "/":
            row["lastmod"] = today
        else:
            row.setdefault("lastmod", today)
        row.setdefault("changefreq", freq)
        row.setdefault("priority", priority)
    newest = today
    if reports.is_dir():
        for item in sorted(reports.iterdir()):
            match = REPORT_RE.match(item.name)
            if not match:
                continue
            day, edition = match.groups()
            newest = max(newest, day)
            url = f"{SITE}/global-news/{item.name}"
            rows[url] = {
                "lastmod": day,
                "changefreq": "monthly",
                "priority": "0.7",
            }
        index = rows.get(SITE + "/global-news/")
        if index:
            index["lastmod"] = newest
    # noindex 页面不进 sitemap；/global-news/index.html 与 latest.html 也不是规范地址。
    for url in (SITE + "/astock/", SITE + "/close-review/", SITE + "/global-news/index.html", SITE + "/global-news/latest.html"):
        rows.pop(url, None)
    # 明确剔除私人路由，即使旧 sitemap 里被误加过。
    for url in list(rows):
        if any(url.removeprefix(SITE).startswith(prefix) for prefix in PRIVATE_PREFIXES):
            del rows[url]
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for url in sorted(rows, key=lambda u: (u != SITE + "/", u)):
        row = rows[url]
        lines.append("  <url>")
        lines.append(f"    <loc>{html.escape(url)}</loc>")
        if row.get("lastmod"):
            lines.append(f"    <lastmod>{html.escape(row['lastmod'])}</lastmod>")
        if row.get("changefreq"):
            lines.append(f"    <changefreq>{html.escape(row['changefreq'])}</changefreq>")
        if row.get("priority"):
            lines.append(f"    <priority>{html.escape(row['priority'])}</priority>")
        lines.append("  </url>")
    lines.append("</urlset>")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument("--today", default=date.today().isoformat())
    ap.add_argument("--check", action="store_true", help="只检查输出是否已是最新，不写文件")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    text = build(root, args.today)
    source = root / "desktop" / "public" / "sitemap.xml"
    dist = root / "desktop" / "dist" / "sitemap.xml"
    if args.check:
        current = source.read_text(encoding="utf-8") if source.is_file() else ""
        return 0 if current == text else 1
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(text, encoding="utf-8")
    if (root / "desktop" / "dist").is_dir():
        dist.write_text(text, encoding="utf-8")
    print(f"sitemap: {source} ({len(re.findall('<url>', text))} URLs)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
