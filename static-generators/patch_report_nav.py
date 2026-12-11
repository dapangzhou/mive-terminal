#!/usr/bin/env python3
"""给已经生成的静态报告补上统一的「返回工作台」入口和浅色/深色主题。

幂等：已经有的跳过。只改 .html，不动 .bak / 预压缩件；改完由各自的发布脚本重新推送。
用法：python3 patch_report_nav.py radar|astock|close <目录>
"""
from __future__ import annotations

import pathlib
import re
import sys

LINK = '<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">'
NAV = '<div class="report-nav"><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a></div>'
THEME_CSS = '<link rel="stylesheet" href="https://mive.top/report-theme.css?v=20261124">'
THEME_JS = '<script src="https://mive.top/report-theme.js?v=20261124"></script>'
OLD_CLOSE = (
    '<div style="margin-bottom:10px"><a href="/daily-review">← 返回每日复盘</a></div>',
    '<div class="crumb"><a href="/daily-review">← 返回每日复盘</a></div>',
)


def patch_file(p: pathlib.Path, mode: str) -> bool:
    s = p.read_text(encoding="utf-8")
    changed = False

    if 'data-report="' not in s:
        s2 = re.sub(r"<html([^>]*)>", rf'<html\1 data-report="{mode}">', s, count=1)
        if s2 != s:
            s = s2
            changed = True

    if "report-nav" not in s:
        if mode == "close":
            for old in OLD_CLOSE:
                if old in s:
                    s = s.replace(old, NAV, 1)
                    changed = True
                    break
        if "report-nav" not in s:
            if '<div class="wrap">' in s:
                s = s.replace('<div class="wrap">', '<div class="wrap">\n' + NAV, 1)
                changed = True
            elif "<body>" in s:
                s = s.replace("<body>", "<body>\n" + NAV, 1)
                changed = True

    if THEME_CSS not in s and "</head>" in s:
        s = s.replace("</head>", THEME_CSS + "\n</head>", 1)
        changed = True
    if THEME_JS not in s and "</head>" in s:
        s = s.replace("</head>", THEME_JS + "\n</head>", 1)
        changed = True
    if "report-nav" in s and LINK not in s and "</head>" in s:
        s = s.replace("</head>", LINK + "\n</head>", 1)
        changed = True

    if changed:
        p.write_text(s, encoding="utf-8")
    return changed


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[1] not in {"radar", "astock", "close"}:
        print("用法: patch_report_nav.py radar|astock|close <目录>", file=sys.stderr)
        return 2
    mode, root = sys.argv[1], pathlib.Path(sys.argv[2])
    if not root.is_dir():
        print(f"目录不存在: {root}", file=sys.stderr)
        return 1
    n = 0
    for p in sorted(root.rglob("*.html")):
        if ".bak" in p.name or p.name.startswith("._") or not p.is_file():
            continue
        try:
            if patch_file(p, mode):
                n += 1
        except Exception as e:  # 单页坏了不阻塞其余页面
            print(f"跳过 {p}: {e}", file=sys.stderr)
    print(f"{mode}: 已补 {n} 个页面 ({root})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
