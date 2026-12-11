#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 校验层

在生成报告前检查写作层产出是否可用，避免把残缺或错位的稿件渲染出去。

写作层产出 data/summaries.json，推荐结构：

    {
      "headline": "当日主线一句话",
      "overview": ["速览1", "速览2", "速览3"],
      "entries": [
        {
          "key": "事件key",
          "title": "原文标题（用于重跑后重新对齐）",
          "cn_title": "中文标题",
          "summary": "40–90 字中文摘要",
          "note": "为什么值得关注（可选）",
          "highlight": true
        }
      ]
    }

用法:
    python3 validate.py              # 校验
    python3 validate.py --strict     # 警告也视为失败
"""

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)

SECTION_ORDER = ["world", "business", "tech", "energy", "society", "science", "culture"]
MIN_LEN, MAX_LEN = 25, 160


def norm(s):
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (s or "").lower())


def load_entries(book):
    """统一新结构（entries）与旧结构（summaries/titles/sections）。"""
    if book.get("entries"):
        return [
            {**e, "summary": e.get("summary", ""), "cn_title": e.get("cn_title", "")}
            for e in book["entries"]
        ]
    titles = book.get("titles", {})
    notes, marks = {}, {}
    for sec in (book.get("sections") or {}).values():
        notes.update(sec.get("notes") or {})
        for k in sec.get("highlights", []):
            marks[k] = True
    return [
        {"key": k, "summary": v, "cn_title": titles.get(k, ""),
         "note": notes.get(k, ""), "highlight": bool(marks.get(k))}
        for k, v in (book.get("summaries") or {}).items()
    ]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"))
    ap.add_argument("--strict", action="store_true")
    ap.add_argument("--min-coverage", type=float, default=0.8,
                    help="要闻摘要覆盖率下限")
    args = ap.parse_args()

    problems, warnings = [], []

    with open(args.input, encoding="utf-8") as f:
        payload = json.load(f)
    if not os.path.exists(args.summaries):
        print(json.dumps({"ok": False, "errors": [f"缺少 {args.summaries}"]}, ensure_ascii=False))
        return 2
    with open(args.summaries, encoding="utf-8") as f:
        book = json.load(f)

    all_events, by_title = {}, {}
    for key, sec in payload["sections"].items():
        for ev in sec["events"]:
            all_events[ev["key"]] = (key, ev)
            by_title[norm(ev["title"])] = (key, ev)
            for alt in ev.get("alt_titles", []):
                by_title.setdefault(norm(alt), (key, ev))

    entries = load_entries(book)

    def locate(item):
        if item.get("key") in all_events:
            return all_events[item["key"]]
        if item.get("title") and norm(item["title"]) in by_title:
            return by_title[norm(item["title"])]
        return None

    seen_titles, orphans, matched = set(), [], 0
    for item in entries:
        found = locate(item)
        if not found:
            orphans.append(item.get("cn_title") or item.get("title") or item.get("key"))
            continue
        matched += 1
        sec_key, ev = found
        t = (item.get("summary") or "").strip()
        label = (item.get("cn_title") or ev["title"])[:38]
        if not t:
            # 骨架里尚未填写的条目：不算错误，但不进报告
            item["_todo"] = True
            continue
        if len(t) < MIN_LEN:
            problems.append(f"摘要过短（{len(t)} 字）：{label}")
        if len(t) > MAX_LEN:
            warnings.append(f"摘要偏长（{len(t)} 字）：{label}")
        if t and not t.endswith(("。", "！", "？", ".", "!", "?")):
            warnings.append(f"摘要缺句末标点：{label}")
        if item.get("cn_title"):
            if re.search(r"[,;:]\s*$", item["cn_title"]):
                warnings.append(f"中文标题以半角标点结尾：{item['cn_title'][:30]}")
            if norm(item["cn_title"]) in seen_titles:
                warnings.append(f"中文标题重复：{item['cn_title'][:30]}")
            seen_titles.add(norm(item["cn_title"]))
        if sec_key not in SECTION_ORDER:
            warnings.append(f"事件板块异常（{sec_key}）：{label}")
        item["_section"] = sec_key
        item["_evidence"] = ev.get("evidence", "multi" if ev["source_count"] > 1 else "single")

    if orphans:
        warnings.append("以下条目找不到对应事件，已忽略：" + "、".join(str(x) for x in orphans[:8]))

    highlights = [i for i in entries if i.get("highlight") and "_section" in i]
    per_section = {}
    for h in highlights:
        per_section.setdefault(h["_section"], []).append(h)
    for sec in SECTION_ORDER:
        n = len(per_section.get(sec, []))
        if n == 0:
            warnings.append(f"{sec} 未指定要闻，将按评分自动选取")
        elif n > 3:
            warnings.append(f"{sec} 指定了 {n} 条要闻，渲染时只取前 3 条")
    for sec, items in per_section.items():
        if sec not in SECTION_ORDER:
            warnings.append(f"要闻指定的板块不存在：{sec}")

    todo_hl = [i for i in highlights if not (i.get("summary") or "").strip()]
    if todo_hl:
        problems.append("以下要闻尚未填写摘要：" + "、".join(
            (i.get("cn_title") or i.get("title") or "")[:24] for i in todo_hl[:6]))

    covered = [i for i in highlights if (i.get("summary") or "").strip()]
    coverage = len(covered) / len(highlights) if highlights else 1.0
    if coverage < args.min_coverage:
        problems.append(f"要闻摘要覆盖率 {coverage:.0%}，低于 {args.min_coverage:.0%}")

    # ---- 内容质量闸门（把人工抽查发现的问题变成自动检查）----
    seen_summary = {}
    AGGREGATORS = ["搜狐", "财联社", "网易", "新浪", "东方财富", "凤凰网",
                   "华尔街见闻", "金融界", "同花顺", "腾讯网"]
    for item in entries:
        label = (item.get("cn_title") or item.get("title") or "")[:34]
        summ = (item.get("summary") or "").strip()
        if not summ:
            continue  # 骨架里待填的条目，不计入质量闸门

        # 1) 中文标题缺失 = 报告里会出现英文原文
        if not (item.get("cn_title") or "").strip():
            problems.append(f"缺少中文标题：{label}")
        elif not re.search(r"[\u4e00-\u9fff]", item["cn_title"]):
            problems.append(f"中文标题里没有中文字符：{label}")

        # 2) 摘要重复（常见于两条不同事件复制了同一段话）
        if summ:
            key = norm(summ)
            if key in seen_summary:
                problems.append(f"摘要与「{seen_summary[key]}」完全相同：{label}")
            else:
                seen_summary[key] = label

        # 3) 摘要里堆媒体名（聚合器导语未改写）
        if sum(summ.count(m) for m in AGGREGATORS) >= 2:
            warnings.append(f"摘要疑似聚合器堆叠，建议改写：{label}")

        # 4) 摘要里的关键数字要能在原文里找到（只查 3 位以上，
        #    避免把日期、百分数等改写性表述当作错误）
        found = locate(item)
        if found and summ:
            hay = " ".join([found[1].get("summary") or "", found[1]["title"]]
                           + found[1].get("all_titles", [])
                           + [item.get("cn_title") or ""])
            for num in set(re.findall(r"\d[\d,\.]{2,}", summ)):
                plain = num.replace(",", "").rstrip(".")
                if len(plain.replace(".", "")) < 3:
                    continue
                if plain not in hay.replace(",", ""):
                    warnings.append(f"摘要数字 {num} 未见于原文：{label}")

    single_hl = [i for i in highlights
                 if i.get("_evidence", "single") == "single"]
    if highlights and len(single_hl) / len(highlights) > 0.4:
        warnings.append(
            f"要闻中单源占比 {len(single_hl)}/{len(highlights)} 偏高，"
            "建议优先替换为多源或一手发布事件")

    if not (book.get("headline") or "").strip():
        warnings.append("缺少 headline（当日主线一句话）")
    if len(book.get("overview", [])) < 3:
        warnings.append("速览条目少于 3 条")

    gen = datetime.fromisoformat(payload["generated_utc"])
    age_h = (datetime.now(timezone.utc) - gen).total_seconds() / 3600
    if age_h > 3:
        warnings.append(f"事件数据已生成 {age_h:.1f} 小时，建议重新采集")

    ok = not problems
    print(json.dumps({
        "ok": ok,
        "errors": problems,
        "warnings": warnings,
        "coverage": f"{coverage:.0%}",
        "entries": len(entries),
        "todo": sum(1 for i in entries if i.get("_todo")),
        "matched_events": matched,
        "highlights": len(highlights),
        "data_age_hours": round(age_h, 1),
    }, ensure_ascii=False, indent=2))

    if problems:
        return 1
    if args.strict and warnings:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
