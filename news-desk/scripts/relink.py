#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 摘要重挂

事件 key 由标题哈希得到，重新采集后聚类可能微调，导致 key 变化。
本脚本把已有写作稿按标题相似度重新挂到新的事件 key 上，避免重跑采集后
摘要错位，也避免为同一事件重复写作。

匹配顺序：key 精确 → 原文标题精确 → 词面向量/序列相似度（阈值 0.5，一对一）。

用法:
    python3 relink.py                           # 只报告
    python3 relink.py --write                   # 写回 summaries.json
    python3 relink.py --write --drop            # 同时移除匹配不上的旧条目
"""

import argparse
import json
import os
import re
import sys

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
sys.path.insert(0, BASE_DIR)

from collect import similarity  # noqa: E402


def norm(s):
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (s or "").lower())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"))
    ap.add_argument("--threshold", type=float, default=0.5)
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--drop", action="store_true", help="丢弃匹配不上的条目")
    args = ap.parse_args()

    with open(args.input, encoding="utf-8") as f:
        payload = json.load(f)
    if not os.path.exists(args.summaries):
        # 首次运行或稿件被清空：没有可重挂的旧稿，正常退出
        print(json.dumps({"entries": 0, "kept": 0, "relinked": 0,
                          "unmatched": [], "note": "无历史稿件，跳过重挂"},
                         ensure_ascii=False, indent=2))
        return 0
    with open(args.summaries, encoding="utf-8") as f:
        book = json.load(f)

    events, by_key, by_title = [], {}, {}
    for sec in payload["sections"].values():
        for ev in sec["events"]:
            events.append(ev)
            by_key[ev["key"]] = ev
            for t in [ev["title"]] + ev.get("all_titles", []):
                by_title.setdefault(norm(t), ev)

    entries = book.get("entries") or []
    used, kept, dropped, moved = set(), [], [], []

    # 第一轮：按 key / 精确标题挂接
    pending = []
    for item in entries:
        ev = by_key.get(item.get("key")) or by_title.get(norm(item.get("title")))
        if ev is not None and id(ev) not in used:
            used.add(id(ev))
            if ev["key"] != item.get("key"):
                moved.append({"title": item.get("cn_title"), "new_key": ev["key"]})
            item.update({"key": ev["key"], "title": ev["title"]})
            kept.append(item)
        else:
            pending.append(item)

    # 第二轮：相似度一对一匹配
    for item in pending:
        best, best_sim = None, 0.0
        for ev in events:
            if id(ev) in used:
                continue
            sim = max([similarity(item.get("title", ""), t)
                       for t in [ev["title"]] + ev.get("all_titles", [])])
            if sim > best_sim:
                best, best_sim = ev, sim
        if best is not None and best_sim >= args.threshold:
            used.add(id(best))
            moved.append({"title": item.get("cn_title"), "new_key": best["key"], "sim": round(best_sim, 2)})
            item.update({"key": best["key"], "title": best["title"]})
            kept.append(item)
        else:
            dropped.append({
                "title": item.get("cn_title") or item.get("title"),
                "best_sim": round(best_sim, 2),
            })
            if not args.drop:
                kept.append(item)

    print(json.dumps({
        "entries": len(entries),
        "kept": len(kept),
        "relinked": len(moved),
        "relinked_detail": moved,
        "unmatched": dropped,
    }, ensure_ascii=False, indent=2))

    if args.write:
        book["entries"] = kept
        with open(args.summaries, "w", encoding="utf-8") as f:
            json.dump(book, f, ensure_ascii=False, indent=2)
        print(f"written: {args.summaries}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
