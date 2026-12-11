#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 一键管线

按顺序执行采集 → 候选清单 → 校验 → 渲染，并归档原始数据。
写作环节（生成中文摘要）由运行该管线的智能体在步骤之间完成：

    1) pipeline.py prepare   采集数据、产出候选清单，等待写作层填 data/summaries.json
    2) （写作层写 summaries.json）
    3) pipeline.py finish    重挂旧稿、校验、渲染报告

只跑 prepare+finish（不写摘要）也能出报告，此时摘要回退为信源导语的中文截断，
但可读性会明显下降，因此正常流程必须包含写作环节。

用法:
    python3 pipeline.py prepare --hours 12
    python3 pipeline.py finish --edition morning
    python3 pipeline.py prepare --hours 12 && python3 pipeline.py run --edition morning
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
TZ = ZoneInfo("Asia/Shanghai")


def run(script, *args, check=True):
    cmd = [sys.executable, os.path.join(BASE_DIR, script), *args]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if check and proc.returncode != 0:
        raise SystemExit(f"{script} failed:\n{proc.stdout}\n{proc.stderr}")
    return proc


def archive(tag, edition=None):
    """把本次的原始数据、写作稿、标签和渲染 HTML 留档，便于回溯。"""
    src = os.path.join(ROOT_DIR, "data")
    dst = os.path.join(ROOT_DIR, "archive", tag)
    os.makedirs(dst, exist_ok=True)
    for name in ("latest.json", "summaries.json", "candidates.md", "store.json", "ai_tags.json"):
        path = os.path.join(src, name)
        if os.path.exists(path):
            shutil.copy2(path, os.path.join(dst, name))
    try:
        with open(os.path.join(src, "latest.json"), encoding="utf-8") as f:
            generated = datetime.fromisoformat(json.load(f)["generated_utc"]).astimezone(TZ)
        chosen = edition or ("morning" if generated.hour < 15 else "evening")
        page = os.path.join(ROOT_DIR, "reports", f"{generated:%Y-%m-%d}-{chosen}.html")
        if os.path.exists(page):
            shutil.copy2(page, os.path.join(dst, os.path.basename(page)))
    except (OSError, ValueError, KeyError, TypeError):
        # 归档不能因为报告缺失或旧数据格式挡住发布；数据文件已尽量保留。
        pass
    return dst


def prepare(hours):
    out = run("collect.py", "--hours", str(hours), "--out",
              os.path.join(ROOT_DIR, "data", "latest.json"))
    print(out.stdout.strip())
    run("candidates.py", "--per-section", "10", "--per-section-skeleton", "10")
    payload = json.load(open(os.path.join(ROOT_DIR, "data", "latest.json"), encoding="utf-8"))
    run("relink.py", "--write")  # 新数据到位后先尝试复用旧稿
    book = json.load(open(os.path.join(ROOT_DIR, "data", "summaries.json"), encoding="utf-8"))
    todo = [e for e in book.get("entries", []) if not (e.get("summary") or "").strip()]
    print(json.dumps({
        "events": payload["event_count"],
        "candidates": os.path.join(ROOT_DIR, "data", "candidates.md"),
        "draft": os.path.join(ROOT_DIR, "data", "summaries.json"),
        "todo_entries": len(todo),
        "next": "在 data/summaries.json 里补齐 cn_title/summary（空 summary 的条目即待写），"
                "并按板块设置 highlight，然后运行 finish",
    }, ensure_ascii=False, indent=2))


def finish(edition=None):
    # 只重挂 key，不丢弃匹配不上的条目：数据源偶发缺稿时，
    # 旧稿应保留，等下一场重新挂接。
    run("relink.py", "--write", check=False)
    check = run("validate.py", check=False)
    print(check.stdout.strip())
    if check.returncode != 0:
        print("校验未通过，仍生成报告（摘要将回退为信源导语）。", file=sys.stderr)
    render_args = []
    if edition:
        render_args += ["--edition", edition]
    out = run("render.py", *render_args)
    print(out.stdout.strip())
    # 网页版：与 Markdown 共用同一套选题逻辑，供手机/浏览器阅读
    page = run("render_html.py", *render_args, check=False)
    print(page.stdout.strip() or page.stderr.strip())
    # 发布到 mive.top（NEWS_NO_PUBLISH=1 可跳过；失败不影响本地报告）
    # 网页渲染失败时不发布：否则 publish_mive 会把上一期 HTML 复制成 latest，
    # 站点看起来“早报没做”却没有任何报错。
    if page.returncode != 0:
        print("网页版渲染失败，跳过发布（避免把上一期冒充最新一期）。", file=sys.stderr)
    elif not os.environ.get("NEWS_NO_PUBLISH"):
        pub = run("publish_mive.py", check=False)
        print(pub.stdout.strip() or pub.stderr.strip())
    tag = datetime.now(TZ).strftime("%Y-%m-%d-%H%M")
    dst = archive(tag, edition)
    print(json.dumps({"archived": dst}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["prepare", "finish", "run", "archive"])
    ap.add_argument("--hours", type=float, default=12)
    ap.add_argument("--edition", choices=["morning", "evening"], default=None)
    args = ap.parse_args()

    if args.action == "prepare":
        prepare(args.hours)
    elif args.action == "finish":
        finish(args.edition)
    elif args.action == "run":
        prepare(args.hours)
        finish(args.edition)
    else:
        tag = datetime.now(TZ).strftime("%Y-%m-%d-%H%M")
        print(json.dumps({"archived": archive(tag)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
