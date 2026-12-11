#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 渲染层

读取 collect.py 产出的归一化事件数据 + 写作层产出的 summaries.json，
按固定版式生成 Markdown 报告，保证每天两次的排版一致。

summaries.json 结构（写作层生成，字段可缺省）::

    {
      "headline": "一句话概括这一时段的全球主线",
      "overview": ["速览条目1", "速览条目2"],
      "sections": {
        "world": {
          "highlights": ["事件key1", "事件key2"],
          "notes": {"事件key1": "为什么值得关注"}
        }
      },
      "summaries": {"事件key": "一到两句中文摘要"}
    }

缺少任何字段时回退到信源摘要与评分排序，流水线不会中断。

用法:
    python3 render.py                       # 自动判断早报/晚报
    python3 render.py --edition evening
    python3 render.py --input data/latest.json --out reports/2026-10-23-morning.md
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
SECTION_NUM = {"world": "一", "business": "二", "tech": "三", "energy": "四", "society": "五", "science": "六", "culture": "七"}

WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


def HHMM():
    return datetime.now(TZ).strftime("%H%M")


def fmt_time(iso):
    if not iso:
        return "时间未标注"
    return datetime.fromisoformat(iso).astimezone(TZ).strftime("%m-%d %H:%M")


def load_json(path):
    if not path or not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def sentence_trim(text, limit=120):
    """按句界截断，避免摘要被硬切在词中间。"""
    text = re.sub(r"\s+", " ", (text or "")).strip()
    if not text:
        return ""
    # 中文句号可直接断句；英文句点要求后接空白或结尾，避免把「7.0」「U.S.」切断
    parts = re.split(r"(?<=[。！？])|(?<=[.!?])(?=\s)|(?<=[.!?])$", text)
    out = ""
    for p in parts:
        if len(out) + len(p) > limit:
            break
        out += p
    if not out:
        out = text[:limit].rstrip() + "…"
    return out.strip()


def norm(s):
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (s or "").lower())


def build_index(book):
    """把写作层产出索引化。

    事件 key 由标题哈希得到，重新聚类后会变化，因此同时按标题建索引：
    先精确匹配原文标题，再退化为规范化标题。这样重跑采集不会让摘要错位。
    """
    by_key, by_title = {}, {}
    entries = book.get("entries") or []
    for e in entries:
        if e.get("key"):
            by_key[e["key"]] = e
        if e.get("title"):
            by_title[norm(e["title"])] = e

    # 兼容早期的 summaries/titles/notes 三张表格式
    legacy_titles = book.get("titles", {})
    legacy_sum = book.get("summaries", {})
    for k, text in legacy_sum.items():
        item = {"key": k, "summary": text, "cn_title": legacy_titles.get(k, "")}
        by_key.setdefault(k, item)
    for sec_key, sec in (book.get("sections") or {}).items():
        for k, note in (sec.get("notes") or {}).items():
            by_key.setdefault(k, {}).setdefault("note", note)
        for k in sec.get("highlights", []):
            by_key.setdefault(k, {}).setdefault("highlight", True)

    return by_key, by_title


def lookup(ev, index):
    by_key, by_title = index
    item = by_key.get(ev["key"])
    if item and (item.get("summary") or item.get("cn_title")):
        return item
    item = by_title.get(norm(ev["title"]))
    if item:
        return item
    for alt in ev.get("alt_titles", []):
        item = by_title.get(norm(alt))
        if item:
            return item
    return {}


def summary_of(ev, book, index=None):
    index = index or build_index(book)
    item = lookup(ev, index)
    text = (item.get("summary") or "").strip()
    if text:
        return text
    fallback = sentence_trim(ev.get("summary"))
    return fallback or "（信源未提供导语，细节见原文链接）"


def title_of(ev, book, index=None):
    """优先用写作层给出的中文标题，缺失时保留原文标题。"""
    index = index or build_index(book)
    item = lookup(ev, index)
    return (item.get("cn_title") or "").strip() or ev["title"]


def note_of(ev, book, index=None):
    index = index or build_index(book)
    return (lookup(ev, index).get("note") or "").strip()


def source_label(ev, max_names=3):
    names = []
    for s in ev["sources"]:
        if s["name"] not in names:
            names.append(s["name"])
    if len(names) <= max_names:
        return " / ".join(names)
    return " / ".join(names[:max_names]) + f" 等 {len(names)} 家"


def diversity_pick(pool, limit, per_source=3):
    """按信源多样性挑选：同一媒体最多 per_source 条。

    宁可少放几条，也不用同一家媒体的稿子把版面填满——一个板块里 8 条有 6 条
    来自同一家垂媒，读者会误以为是全行业动态。不足 limit 时如实留白。
    """
    picked, counts = [], {}
    for ev in pool:
        if len(picked) >= limit:
            break
        name = ev["sources"][0]["name"] if ev["sources"] else "-"
        if counts.get(name, 0) >= per_source:
            continue
        counts[name] = counts.get(name, 0) + 1
        picked.append(ev)
    return picked


def rank(ev):
    return (ev["source_count"] >= 2, ev["has_primary_wire"], ev["score"], ev["latest_utc"] or "")


def default_highlights(events, limit=3):
    """兜底要闻：跨源覆盖优先，孤证只有在无其他候选时才入选。"""
    ranked = sorted(events, key=rank, reverse=True)
    picked = [e for e in ranked if e["source_count"] >= 2][:limit]
    for e in ranked:
        if len(picked) >= limit:
            break
        if e not in picked:
            picked.append(e)
    return picked[:limit]


def resolve_highlights(section_key, section, book, index):
    """优先采用写作层指定的要闻（可按 key 或原文标题指定），其次走评分兜底。"""
    by_key = {}
    for e in section["events"]:
        # 同一 key 偶尔会对应两条事件；取信源最多的一条，
        # 否则要闻会选中孤证，并把多源事件挤出版面
        cur = by_key.get(e["key"])
        if cur is None or e["source_count"] > cur["source_count"]:
            by_key[e["key"]] = e
    by_title = {norm(e["title"]): e for e in section["events"]}
    spec = book.get("sections", {}).get(section_key, {})
    refs = list(spec.get("highlights", [])) or [
        e["key"] for e in (book.get("entries") or [])
        if e.get("highlight") and e.get("title")
        and norm(e["title"]) in by_title
    ]
    chosen = []
    for ref in refs:
        ev = by_key.get(ref) or by_title.get(norm(ref))
        if ev and ev not in chosen:
            chosen.append(ev)
    if not chosen:
        chosen = default_highlights(section["events"], limit=3)
    return chosen[:3]


def render(payload, book, edition, max_per_section=8):
    now = datetime.fromisoformat(payload["generated_utc"]).astimezone(TZ)
    start = datetime.fromisoformat(payload["window_start_utc"]).astimezone(TZ)
    ed_name = "早报" if edition == "morning" else "晚报"
    ed_note = "隔夜到上午" if edition == "morning" else "白天到夜间"

    index = build_index(book)
    L = []
    add = L.append

    add(f"# 全球新闻{ed_name} · {now.year}年{now.month}月{now.day}日 {WEEKDAYS[now.weekday()]}")
    add("")
    if book.get("headline"):
        add(f"**{book['headline'].strip()}**")
        add("")
    add(f"> 时间窗口：{start.strftime('%m-%d %H:%M')} – {now.strftime('%m-%d %H:%M')}（北京时间，覆盖{ed_note}近 {payload['window_hours']:g} 小时）")
    add(f"> 数据规模：{payload['unique_item_count']} 条报道，合并为 {payload['event_count']} 个事件，可用信源 {payload['sources_ok']} 家")
    add("")

    # ---------- 速览 ----------
    add("## 速览 · 五条主线")
    add("")
    overview = [x for x in book.get("overview", []) if x.strip()]
    if overview:
        for line in overview:
            add(f"- {line.strip()}")
    else:
        for key in SECTION_ORDER:
            sec = payload["sections"].get(key)
            if not sec or not sec["events"]:
                continue
            ev = default_highlights(sec["events"], 1)[0]
            add(f"- **{sec['title']}**｜{title_of(ev, book, index)}：{summary_of(ev, book, index)}")
    add("")
    add("---")
    add("")

    # ---------- 分区 ----------
    for key in SECTION_ORDER:
        sec = payload["sections"].get(key)
        if not sec or not sec["events"]:
            continue
        highlights = resolve_highlights(key, sec, book, index)
        hl_keys = {h["key"] for h in highlights}
        pool = [e for e in sec["events"] if e["key"] not in hl_keys]
        # 「其他动态」优先放有多家信源印证的事件，再补权威信源的单条，
        # 避免版面被同一家垂媒的产品短讯占满
        # 排序：多信源优先 → A 级优先 → 有导语的优先（无导语的无法写摘要）
        ordered = sorted(pool, key=lambda e: (
            e["source_count"] >= 2,
            e["has_primary_wire"],
            bool((e.get("summary") or "").strip()),
            e["score"],
        ), reverse=True)
        # 中文报告里不出现未翻译标题。先过滤再挑多样性，
        # 否则多样性名额会被未翻译条目占掉，可读条目反而变少。
        translated = [ev for ev in ordered if title_of(ev, book, index) != ev["title"]]
        rest = diversity_pick(translated, max_per_section)


        add(f"## {SECTION_NUM.get(key, '')}、{sec['title']}")
        add("")
        add(f"*本时段 {sec['count']} 个事件，按影响力与信源覆盖排序。*")
        add("")

        if highlights:
            add("### 要闻")
            add("")
            for i, ev in enumerate(highlights, 1):
                add(f"#### {i}. {title_of(ev, book, index)}")
                if title_of(ev, book, index) != ev["title"]:
                    add("")
                    add(f"*原文标题：{ev['title']}*")
                add("")
                add(summary_of(ev, book, index))
                add("")
                meta = [f"- 来源：{source_label(ev)}",
                        f"- 发布时间：{fmt_time(ev['published_utc'])}"]
                evd = ev.get("evidence", "multi" if ev["source_count"] > 1 else "single")
                if evd == "multi":
                    meta.append(f"- 交叉印证：{ev['source_count']} 家独立信源")
                elif evd == "primary":
                    meta.append("- 信源核实：一手发布或可回溯原文，单一来源但可核验")
                else:
                    # 单一媒体来源必须明示，否则读者会默认它已被多方印证
                    meta.append(f"- 信源核实：单一媒体报道（{ev['tiers'][0]} 级），未见独立印证")
                add("  \n".join(meta))
                add("")
                note = note_of(ev, book, index)
                if note:
                    add(f"> {note}")
                    add("")
                add(f"[阅读原文]({ev['sources'][0]['url']})")
                add("")

        if rest:
            add("### 其他动态")
            add("")
            for ev in rest:
                add(f"- **{title_of(ev, book, index)}**  ")
                add(f"  {summary_of(ev, book, index)}  ")
                evd = ev.get("evidence", "multi" if ev["source_count"] > 1 else "single")
                mark = {"multi": "", "primary": "｜一手", "single": "｜单源"}.get(evd, "")
                add(f"  来源：{source_label(ev, 2)}{mark}｜{fmt_time(ev['published_utc'])}｜[原文]({ev['sources'][0]['url']})")
            add("")
        add("---")
        add("")

    # ---------- 附注 ----------
    add("## 编制说明")
    add("")
    add("**信源分级。** A 级为通讯社、公共广播、权威大报与机构一手发布（BBC、NPR、DW、France 24、Al Jazeera、FT、WSJ、NYT、The Guardian、The Economist、Nikkei Asia、UN、WHO、Nature、Science 等）；B 级为行业垂直媒体（TechCrunch、36氪、量子位、IT之家、Medical Xpress、Phys.org 等），用于补充产业与科研细节，原则上需与 A 级互证；C 级为经聚合器发现、但原始媒体未登记在册的条目，只作背景，不进要闻。")
    add("")
    add("**去重与合并。** 先按「规范化 URL + 标题」剔除真正重复的条目（只按 URL 会误删不同文章共用一个链接的情况）；再按标题聚类：同语种标题相似度 ≥ 0.52，或共享 3 个以上显著词且相似度 ≥ 0.34，判定为同一事件。跨语种（中英）标题因词面不可比，改用「强实体 + 主题词」双条件判定，且仅用于突发与硬新闻类主题，避免把同一公司的不同新闻误并。合并后：标题取簇内与其他成员平均相似度最高者（medoid），发布时间取簇内最早，保留全部信源链接与备选标题；「交叉印证 N 家」为合并后的独立媒体数，同一媒体的多个频道只计一次。")
    add("")
    add("**板块归属。** 同一事件被多个频道同时收录时，按不同媒体的票数决定归属，A 级信源的编排优先；平票时按硬新闻优先（时政 > 财经 > 科技 > 科学 > 社会）。科技垂媒转载的政策、消费类稿件会被改回社会或财经板块。")
    add("")
    add("**要闻门槛。** 优先选两家以上独立信源报道的事件。单一信源的事件也可能入选——若它来自权威媒体、且属当日该板块最重大议题——但条目下会明确标注「信源核实：单一来源」，不假装已获多方印证，读者可据此判断可信度。每板块最多三条，按跨源覆盖、信源等级、语言多样性、时间新近度排序，再由编辑复核调整。")
    add("")
    add("**降噪。** 单信源的产品参数稿、促销信息、栏目页与播客条目会被剔除；多信源报道的同类内容保留，因为已构成公共议题。")
    add("")
    add("**阅读提醒。** 时间均为北京时间；摘要基于信源导语压缩，事实细节以原文为准；部分站点可能存在付费墙或地区限制。")
    add("")

    # ---------- 数据质量 ----------
    ev_all = [e for sec in payload["sections"].values() for e in sec["events"]]
    evd = {"multi": 0, "primary": 0, "single": 0}
    for e in ev_all:
        evd[e.get("evidence", "multi" if e["source_count"] > 1 else "single")] = \
            evd.get(e.get("evidence", "multi" if e["source_count"] > 1 else "single"), 0) + 1
    add("**数据质量。** 本时段可用信源 %d 家%s；%d 条报道合并为 %d 个事件，"
        "报告收录 %d 个，其中多源交叉 %d 个、一手发布 %d 个、单一媒体 %d 个。"
        % (payload["sources_ok"],
           f"（{len(payload['failures'])} 家未成功）" if payload["failures"] else "",
           payload["unique_item_count"], payload["event_count"], len(ev_all),
           evd.get("multi", 0), evd.get("primary", 0), evd.get("single", 0)))
    add("")

    if payload["failures"]:
        names = "、".join(f["name"] for f in payload["failures"])
        add(f"*本次未成功采集：{names}。相关议题如有其他信源覆盖，不影响结论。*")
        add("")

    return "\n".join(L).rstrip() + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"))
    ap.add_argument("--out", default=None)
    ap.add_argument("--edition", choices=["morning", "evening"], default=None)
    ap.add_argument("--max-per-section", type=int, default=8)
    ap.add_argument("--overwrite", action="store_true", help="允许覆盖同场次已有报告")
    args = ap.parse_args()

    payload = load_json(args.input)
    if not payload:
        raise SystemExit(f"没有可用的事件数据：{args.input}")
    book = load_json(args.summaries)

    now = datetime.fromisoformat(payload["generated_utc"]).astimezone(TZ)
    edition = args.edition or ("morning" if now.hour < 15 else "evening")
    out = args.out or os.path.join(ROOT_DIR, "reports", f"{now.strftime('%Y-%m-%d')}-{edition}.md")

    md = render(payload, book, edition, args.max_per_section)
    os.makedirs(os.path.dirname(out), exist_ok=True)

    # 同一场次已有报告时的处理：
    #   内容相同 → 不重复写，也不产生副本
    #   新稿更完整 → 覆盖，旧版留一份 -prev 备份
    #   新稿更短（降级稿）→ 另存为 -r<时分>，不冲掉完整版本
    if os.path.exists(out) and not args.overwrite:
        with open(out, encoding="utf-8") as f:
            existing = f.read()
        if existing.strip() == md.strip():
            print(json.dumps({"report": out, "note": "内容未变化，未重写"}, ensure_ascii=False))
            return
        if len(md) < len(existing) * 0.98:
            out = out.replace(".md", f"-r{HHMM()}.md")
        else:
            os.replace(out, out.replace(".md", f"-prev{HHMM()}.md"))

    with open(out, "w", encoding="utf-8") as f:
        f.write(md)

    print(json.dumps({
        "report": out,
        "edition": edition,
        "sections": {k: v["count"] for k, v in payload["sections"].items()},
        "bytes": len(md.encode("utf-8")),
        "entries_used": len(book.get("entries") or book.get("summaries") or {}),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
