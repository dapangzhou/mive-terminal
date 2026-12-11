#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 候选清单

把归一化事件压缩成一份供写作层阅读的候选清单：每板块按评分取前若干条，
带事件 key、原始标题、导语、信源，供改写为中文摘要并指定要闻。

用法:
    python3 candidates.py                       # 输出到 data/candidates.md
    python3 candidates.py --per-section 12
"""

import argparse
import json
import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
TZ = ZoneInfo("Asia/Shanghai")
SECTION_ORDER = ["world", "business", "tech", "energy", "society", "science", "culture"]


def one_line(text, limit=180):
    text = re.sub(r"\s+", " ", text or "").strip()
    return text[:limit].rstrip() + "…" if len(text) > limit else text


def build(payload, per_section, include_single):
    lines = []
    add = lines.append
    now = datetime.fromisoformat(payload["generated_utc"]).astimezone(TZ)
    add(f"# 候选清单 {now.strftime('%Y-%m-%d %H:%M')}（北京时间）")
    add("")
    add(f"窗口：近 {payload['window_hours']:g} 小时；{payload['unique_item_count']} 条报道 → "
        f"{payload['event_count']} 个事件")
    add("")
    add("写作约定：为下列事件写中文摘要（每条 40–90 字，交代主体、动作、结果或影响，"
        "不复述标题、不加评论）；为每板块挑选最多 3 个 key 作为要闻并各写 1 句“为什么重要”；"
        "另写 1 句全天主线与 5 条速览。")
    add("")

    for key in SECTION_ORDER:
        sec = payload["sections"].get(key)
        if not sec or not sec["events"]:
            continue
        events = sec["events"]
        pool = events if include_single else [e for e in events if e["source_count"] >= 2]
        if len(pool) < 4:
            pool = events
        add(f"## {sec['title']}（{key}）｜共 {sec['count']} 个事件")
        add("")
        for ev in pool[:per_section]:
            add(f"- key: `{ev['key']}`｜信源 {ev['source_count']}｜{ev['tiers']}｜{ev['published_utc']}")
            add(f"  - 标题：{ev['title']}")
            detail = one_line(ev.get("summary"))
            if detail:
                add(f"  - 导语：{detail}")
            names = "、".join(dict.fromkeys(s["name"] for s in ev["sources"]))[:120]
            add(f"  - 来源：{names}")
        add("")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--out", default=os.path.join(ROOT_DIR, "data", "candidates.md"))
    ap.add_argument("--per-section", type=int, default=10)
    ap.add_argument("--include-single", action="store_true", help="包含单一信源的事件")
    ap.add_argument("--skeleton", default=os.path.join(ROOT_DIR, "data", "summaries.json"),
                    help="待填稿件骨架（默认直接并入 summaries.json，避免复制出错）")
    ap.add_argument("--keep", default=os.path.join(ROOT_DIR, "data", "summaries.json"),
                    help="已完成的稿件，原样并入骨架")
    ap.add_argument("--per-section-skeleton", type=int, default=12)
    args = ap.parse_args()

    with open(args.input, encoding="utf-8") as f:
        payload = json.load(f)

    md = build(payload, args.per_section, args.include_single)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(md)

    # ---- 待填骨架：把「构造 JSON」变成「填空」，减少格式错误与漏写 ----
    existing, meta = [], {}
    if os.path.exists(args.keep):
        try:
            with open(args.keep, encoding="utf-8") as f:
                book = json.load(f)
            existing = book.get("entries") or []
            meta = {"headline": book.get("headline", ""), "overview": book.get("overview", [])}
        except Exception:
            existing, meta = [], {}

    have = {e.get("key") for e in existing}
    titles = {e.get("title") for e in existing}
    skeleton, added = [], 0
    for key in SECTION_ORDER:
        sec = payload["sections"].get(key)
        if not sec:
            continue
        for ev in sec["events"][:args.per_section_skeleton]:
            if ev["key"] in have or ev["title"] in titles:
                continue
            skeleton.append({
                "key": ev["key"],
                "title": ev["title"],
                "cn_title": "",
                "summary": "",
                "note": "",
                "highlight": False,
                "_hint": {
                    "source_count": ev["source_count"],
                    "evidence": ev.get("evidence"),
                    "lead": one_line(ev.get("summary"), 160),
                },
            })
            added += 1

    draft = {
        "headline": meta.get("headline", ""),
        "overview": meta.get("overview", []),
        "entries": existing + skeleton,
    }
    with open(args.skeleton, "w", encoding="utf-8") as f:
        json.dump(draft, f, ensure_ascii=False, indent=2)

    print(json.dumps({
        "out": args.out, "bytes": len(md.encode()),
        "skeleton": args.skeleton, "todo": added, "existing": len(existing),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
