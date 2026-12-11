#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 网页版

与 render.py 共用同一套事件选择逻辑（要闻、其他动态、排序、多样性），
输出单文件 HTML：样式与脚本全部内联，可离线打开，手机与桌面自适应。

用法:
    python3 render_html.py --edition morning
    python3 render_html.py --edition evening --out reports/2026-10-24-evening.html
"""

import argparse
import html
import json
import os
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
sys.path.insert(0, BASE_DIR)

import render as R  # noqa: E402
from publish_mive import end_sentence, page_metadata  # noqa: E402

TZ = ZoneInfo("Asia/Shanghai")

SEC_NUM = {"world": "一", "business": "二", "tech": "三", "energy": "四", "society": "五", "science": "六", "culture": "七"}

NOTES = [
    ("信源分级", "A 级为通讯社、公共广播、权威大报与机构一手发布（BBC、NPR、DW、France 24、Al Jazeera、FT、WSJ、NYT、The Guardian、The Economist、Nikkei Asia、UN、WHO、Nature、Science 等）；B 级为行业垂直媒体（TechCrunch、36氪、量子位、IT之家、Medical Xpress、Phys.org 等），用于补充产业与科研细节，原则上需与 A 级互证；C 级为经聚合器发现、但原始媒体未登记在册的条目，只作背景，不进要闻。"),
    ("去重与合并", "先按「规范化 URL + 标题」剔除真正重复的条目（只按 URL 会误删不同文章共用一个链接的情况）；再按标题聚类：同语种标题相似度 ≥ 0.52，或共享 3 个以上显著词且相似度 ≥ 0.34，判定为同一事件。跨语种（中英）标题因词面不可比，改用「强实体 + 主题词」双条件判定，且仅用于突发与硬新闻类主题，避免把同一公司的不同新闻误并。合并后：标题取簇内与其他成员平均相似度最高者（medoid），发布时间取簇内最早，保留全部信源链接与备选标题；「交叉印证 N 家」为合并后的独立媒体数，同一媒体的多个频道只计一次。"),
    ("板块归属", "同一事件被多个频道同时收录时，按不同媒体的票数决定归属，A 级信源的编排优先；平票时按硬新闻优先（时政 > 财经 > 科技 > 科学 > 社会）。科技垂媒转载的政策、消费类稿件会被改回社会或财经板块。"),
    ("要闻门槛", "优先选两家以上独立信源报道的事件。单一信源的事件也可能入选——若它来自权威媒体、且属当日该板块最重大议题——但条目下会明确标注「信源核实：单一来源」，不假装已获多方印证，读者可据此判断可信度。每板块最多三条，按跨源覆盖、信源等级、语言多样性、时间新近度排序，再由编辑复核调整。"),
    ("降噪", "单信源的产品参数稿、促销信息、栏目页与播客条目会被剔除；多信源报道的同类内容保留，因为已构成公共议题。"),
    ("阅读提醒", "时间均为北京时间；摘要基于信源导语压缩，事实细节以原文为准；部分站点可能存在付费墙或地区限制。"),
]


def esc(text):
    return html.escape(text or "", quote=True)


def badge(ev):
    evd = ev.get("evidence", "multi" if ev["source_count"] > 1 else "single")
    if evd == "multi":
        return f'<span class="badge multi">交叉印证 {ev["source_count"]} 家</span>'
    if evd == "primary":
        return '<span class="badge primary">一手发布</span>'
    tier = (ev.get("tiers") or ["?"])[0]
    return f'<span class="badge single">单一媒体 · {esc(tier)} 级</span>'


def chips(ev, limit=3):
    names, out = [], []
    for s in ev["sources"]:
        if s["name"] not in names:
            names.append(s["name"])
    for n in names[:limit]:
        out.append(f'<span class="chip">{esc(n)}</span>')
    if len(names) > limit:
        out.append(f'<span class="chip more">+{len(names) - limit}</span>')
    return '<span class="chips">' + "".join(out) + "</span>"


# 兜底标签：写作层没给 AI 标签时，用关键词给一个主题，保证每条都能扫读。
FALLBACK_RULES = [
    ("地缘冲突", ("war", "strike", "attack", "military", "houthi", "israel", "gaza", "iran",
                  "袭击", "空袭", "导弹", "以军", "伊朗", "胡塞", "加沙", "停火", "军方")),
    ("国际关系", ("summit", "diplomat", "sanction", "treaty", "election", "president",
                  "访问", "会谈", "制裁", "大选", "总统", "外交", "联合国")),
    ("宏观政策", ("tariff", "inflation", "fed", "rate", "budget", "policy", "regulation",
                  "关税", "通胀", "美联储", "政策", "监管", "预算", "央行")),
    ("金融市场", ("stock", "market", "shares", "bond", "oil price", "airline", "investor",
                  "股市", "债市", "油价", "股价", "投资者", "航空", "汇率")),
    ("公司动态", ("earnings", "company", "merger", "acquisition", "ipo", "ceo",
                  "公司", "财报", "合并", "收购", "上市", "裁员", "重组")),
    ("半导体", ("chip", "semiconductor", "tsmc", "nvidia", "芯片", "半导体", "台积电", "英伟达")),
    ("科技AI", ("ai", "model", "robot", "apple", "google", "microsoft", "ai ",
                "模型", "人工智能", "机器人", "苹果", "谷歌", "微软", "手机", "笔记本")),
    ("网络安全", ("hack", "cyber", "vulnerability", "breach", "malware", "漏洞", "黑客", "网络攻击", "数据泄露")),
    ("能源", ("oil", "gas", "energy", "opec", "solar", "power", "油田", "能源", "石油", "天然气", "电力", "光伏")),
    ("生物医药", ("vaccine", "cancer", "drug", "trial", "patient", "vaccine",
                  "疫苗", "癌症", "药物", "临床", "患者", "医疗")),
    ("航天", ("nasa", "space", "rocket", "satellite", "asteroid", "航天", "卫星", "火箭", "小行星", "太空")),
    ("气候环境", ("climate", "emission", "species", "wildfire", "biodiversity",
                  "气候", "排放", "物种", "生态", "生物多样性", "火灾")),
    ("科学研究", ("study", "research", "scientists", "physics", "biology", "研究", "科学家", "论文", "实验")),
    ("体育", ("league", "olympiad", "match", "cup", "冠军", "比赛", "奥运", "亚残运", "围棋")),
    ("文化", ("film", "movie", "music", "art", "book", "电影", "导演", "音乐", "书法", "文化")),
]


def fallback_tags(ev, book, index):
    hay = (R.title_of(ev, book, index) + " " + R.summary_of(ev, book, index)).lower()
    tags = []
    for topic, words in FALLBACK_RULES:
        if any(w in hay for w in words):
            tags.append(topic)
            break
    return tags or [{"world": "国际关系", "business": "金融市场", "tech": "科技AI",
                     "society": "社会民生", "science": "科学研究"}.get(ev.get("section"), "新闻")]


def tags_of(ev, book, index, tags_map):
    rec = tags_map.get(ev["key"]) or {}
    tags = rec.get("tags") or []
    if not tags:
        tags = fallback_tags(ev, book, index)
    return [t.strip() for t in tags if str(t).strip()][:3]


def tag_chips(tags):
    return '<span class="tags">' + "".join(
        f'<span class="tag">{esc(t)}</span>' for t in tags) + "</span>"


def link(ev, text="阅读原文"):
    url = ev["sources"][0]["url"] if ev["sources"] else ""
    return (f'<a class="src" href="{esc(url)}" target="_blank" rel="noopener">'
            f'{esc(text)} ↗</a>')


def lead_card(ev, rank, index, book, tags_map=None):
    tags_map = tags_map or {}
    title = R.title_of(ev, book, index)
    orig = ev["title"]
    note = R.note_of(ev, book, index)
    parts = [
        '<article class="lead">',
        f'<div class="lead-top"><span class="num">{rank:02d}</span>{badge(ev)}'
        f'{tag_chips(tags_of(ev, book, index, tags_map))}</div>',
        f'<h3>{esc(title)}</h3>',
    ]
    if title != orig:
        parts.append(f'<p class="orig">原文：{esc(orig)}</p>')
    parts.append(f'<p class="summary">{esc(R.summary_of(ev, book, index))}</p>')
    if note:
        parts.append(f'<p class="note">{esc(note)}</p>')
    parts.append(
        '<div class="meta">' + chips(ev) +
        f'<span class="dot">·</span><time>{esc(R.fmt_time(ev["published_utc"]))}</time>' +
        link(ev) + '</div>')
    parts.append('</article>')
    return "".join(parts)


def brief_item(ev, index, book, tags_map=None):
    tags_map = tags_map or {}
    title = R.title_of(ev, book, index)
    return (
        '<li class="brief-item">'
        + tag_chips(tags_of(ev, book, index, tags_map)) +
        f'<h4>{esc(title)}</h4>'
        f'<p>{esc(R.summary_of(ev, book, index))}</p>'
        '<div class="meta">' + chips(ev, 2) + badge(ev) +
        f'<time>{esc(R.fmt_time(ev["published_utc"]))}</time>' +
        link(ev, "原文") + '</div>'
        '</li>')


def overview_cards(lines):
    cards = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        if "｜" in line:
            name, text = line.split("｜", 1)
        else:
            name, text = "速览", line
        name = name.replace("**", "").strip()
        cards.append(f'<div class="ov"><b>{esc(name)}</b><p>{esc(text.strip())}</p></div>')
    return "".join(cards)


def build(payload, book, edition, max_per_section=8, tags_map=None, must_show=None):
    tags_map = tags_map or {}
    must_show = set(must_show or ())
    now = datetime.fromisoformat(payload["generated_utc"]).astimezone(TZ)
    start = datetime.fromisoformat(payload["window_start_utc"]).astimezone(TZ)
    ed_name = "早报" if edition == "morning" else "晚报"
    ed_en = "Morning" if edition == "morning" else "Evening"
    ed_note = "隔夜到上午" if edition == "morning" else "白天到夜间"
    index = R.build_index(book)

    sections_html, nav = [], []
    hl_total = 0
    for key in R.SECTION_ORDER:
        sec = payload["sections"].get(key)
        if not sec or not sec["events"]:
            continue
        highlights = R.resolve_highlights(key, sec, book, index)
        hl_total += len(highlights)
        hl_keys = {h["key"] for h in highlights}
        pool = [e for e in sec["events"] if e["key"] not in hl_keys]
        ordered = sorted(pool, key=lambda e: (
            e["source_count"] >= 2,
            e["has_primary_wire"],
            bool((e.get("summary") or "").strip()),
            e["score"],
        ), reverse=True)
        translated = [ev for ev in ordered if R.title_of(ev, book, index) != ev["title"]]
        rest = R.diversity_pick(translated, max_per_section)
        # 历史重分类：被搬到新栏目的事件必须出现，不能因为「其他动态」只收中文稿而被静默丢掉。
        forced = [ev for ev in ordered if ev["key"] in must_show and ev not in rest]
        if forced:
            rest = forced + rest

        nav.append(f'<a href="#{key}">{esc(sec["title"])}</a>')
        block = [
            f'<section id="{key}" class="sec">',
            '<header class="sec-head">',
            f'<span class="sec-num">{SEC_NUM.get(key, "")}</span>',
            f'<div><h2>{esc(sec["title"])}</h2>'
            f'<p class="sec-sub">本时段 {sec["count"]} 个事件 · 按影响力与信源覆盖排序</p></div>',
            '</header>',
        ]
        if highlights:
            block.append('<div class="leads">')
            block.extend(lead_card(ev, i, index, book, tags_map) for i, ev in enumerate(highlights, 1))
            block.append('</div>')
        if rest:
            block.append('<h3 class="sub-h">其他动态</h3>')
            block.append('<ul class="brief-list">')
            block.extend(brief_item(ev, index, book, tags_map) for ev in rest)
            block.append('</ul>')
        block.append('</section>')
        sections_html.append("".join(block))

    ev_all = [e for sec in payload["sections"].values() for e in sec["events"]]
    evd = {"multi": 0, "primary": 0, "single": 0}
    for e in ev_all:
        tag = e.get("evidence", "multi" if e["source_count"] > 1 else "single")
        evd[tag] = evd.get(tag, 0) + 1

    fail_count = len(payload["failures"])
    fail_note = f"（{fail_count} 个信源未成功）" if fail_count else ""
    quality = (f"本时段可用信源 {payload['sources_ok']} 家{fail_note}；"
               f"{payload['unique_item_count']} 条报道合并为 {payload['event_count']} 个事件，"
               f"报告收录 {len(ev_all)} 个，其中多源交叉 {evd.get('multi', 0)} 个、"
               f"一手发布 {evd.get('primary', 0)} 个、单一媒体 {evd.get('single', 0)} 个。")
    notes_html = "".join(f"<p><strong>{k}。</strong>{esc(v)}</p>" for k, v in NOTES)
    notes_html += f"<p><strong>数据质量。</strong>{esc(quality)}</p>"
    if payload["failures"]:
        names = []
        for f in payload["failures"]:
            if f["name"] not in names:
                names.append(f["name"])
        notes_html += (f'<p class="fail"><strong>本次未成功采集：</strong>'
                       f'{esc("、".join(names))}。相关议题如有其他信源覆盖，不影响结论。</p>')

    headline = book.get("headline", "").strip()
    stats = [
        (f'{payload["sources_ok"]} 家', "可用信源"),
        (f'{payload["unique_item_count"]} 条', "报道"),
        (f'{payload["event_count"]} 个', "事件"),
        (f'{hl_total} 条', "要闻"),
    ]
    stat_html = "".join(f'<div class="stat"><b>{esc(a)}</b><span>{esc(b)}</span></div>'
                        for a, b in stats)

    title = f"全球新闻{ed_name} · {now.year}年{now.month}月{now.day}日"
    description = title + "。" + end_sentence(
        headline or "全球新闻分板块汇总，附信源链接与数据质量说明。")
    metadata = page_metadata(title, description, f"{now:%Y-%m-%d}-{edition}.html", "article")
    weekday = R.WEEKDAYS[now.weekday()]

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f7f6f3">
<link rel="icon" href="https://mive.top/favicon.ico" sizes="16x16 32x32 48x48">
<title>{esc(title)}</title>
{metadata}
<style>
:root {{
  --paper:#0e0f11; --card:#15161a; --ink:#e4e6ea; --body:#cfd3da;
  --muted:#a6abb5; --faint:#949aa4; --accent:#ff5a1f; --rule:#2a2d33;
  --serif:"Songti SC","Noto Serif SC","Source Han Serif SC","Georgia",serif;
  --sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
}}
* {{ box-sizing:border-box; }}
html {{ scroll-behavior:smooth; scroll-padding-top:76px; }}
body {{ margin:0; background:var(--paper); color:var(--body); font-family:var(--sans);
  font-size:16px; line-height:1.8; -webkit-font-smoothing:antialiased;
  background-image:radial-gradient(rgba(0,0,0,.018) 1px, transparent 1px);
  background-size:4px 4px; }}
.progress {{ position:fixed; top:0; left:0; height:3px; width:0; background:var(--accent); z-index:50; }}
.wrap {{ max-width:960px; margin:0 auto; padding:0 22px; }}

.site-nav {{ display:flex; flex-wrap:wrap; gap:8px 20px; padding:12px 0; border-bottom:1px solid var(--rule); }}
.site-nav a {{ display:inline-flex; align-items:center; min-height:44px; padding:6px 8px;
  font-size:14px; line-height:1.5; color:var(--ink); text-decoration:underline; text-underline-offset:4px; }}
.site-nav a:hover {{ color:var(--accent); }}
.site-nav a:focus-visible {{ outline:3px solid var(--accent); outline-offset:3px; }}
.masthead {{ padding:56px 0 34px; border-bottom:4px double var(--rule); }}
.kicker {{ display:flex; align-items:center; gap:10px; font-size:11.5px; letter-spacing:.22em;
  text-transform:uppercase; color:var(--accent); font-weight:600; }}
.kicker::after {{ content:""; flex:1; height:1px; background:var(--rule); }}
.masthead h1 {{ font-family:var(--serif); font-weight:700; font-size:clamp(2.1rem,6vw,3.3rem);
  line-height:1.15; margin:18px 0 6px; letter-spacing:.01em; color:var(--ink); }}
.masthead h1 span {{ font-size:.55em; color:var(--muted); font-weight:400; }}
.edition {{ font-size:13px; color:var(--muted); letter-spacing:.08em; }}
.headline {{ font-family:var(--serif); font-weight:600; font-size:clamp(1.28rem,3.2vw,1.72rem);
  line-height:1.55; margin:26px 0 0; color:var(--ink); text-wrap:pretty; }}
.headline::before {{ content:"主线"; display:inline-block; font-family:var(--sans); font-size:11px;
  letter-spacing:.14em; color:#120a06; background:var(--accent); padding:2px 7px;
  margin-right:10px; vertical-align:3px; border-radius:2px; }}
.meta-line {{ margin-top:16px; font-size:12.5px; color:var(--muted); display:flex; flex-wrap:wrap; gap:6px 18px; }}

.stats {{ display:grid; grid-template-columns:repeat(4,1fr); gap:1px; background:var(--rule);
  margin:26px 0 0; border:1px solid var(--rule); }}
.stat {{ background:var(--card); padding:13px 10px; text-align:center; }}
.stat b {{ display:block; font-family:var(--serif); font-size:clamp(1.1rem,3vw,1.5rem); color:var(--ink); line-height:1.3; }}
.stat span {{ font-size:11px; letter-spacing:.12em; color:var(--muted); }}

.tabs {{ position:sticky; top:0; z-index:40; background:rgba(14,15,17,.93);
  backdrop-filter:blur(10px); border-bottom:1px solid var(--rule); margin-top:30px; }}
.tabs .wrap {{ display:flex; gap:24px; overflow-x:auto; scrollbar-width:none; padding-top:13px; padding-bottom:13px; }}
.tabs .wrap::-webkit-scrollbar {{ display:none; }}
.tabs a {{ color:var(--muted); text-decoration:none; font-size:13.5px; white-space:nowrap;
  padding-bottom:4px; border-bottom:2px solid transparent; transition:color .2s, border-color .2s; }}
.tabs a:hover {{ color:var(--ink); }}
.tabs a.active {{ color:var(--accent); border-color:var(--accent); font-weight:600; }}

.overview {{ padding:44px 0 10px; }}
.ov-grid {{ display:grid; gap:12px; margin-top:18px; }}
@media(min-width:760px) {{ .ov-grid {{ grid-template-columns:1fr 1fr; }} }}
.ov {{ background:var(--card); border:1px solid var(--rule); padding:16px 18px; border-left:3px solid var(--accent); }}
.ov b {{ display:block; font-size:12px; letter-spacing:.1em; color:var(--accent); margin-bottom:4px; }}
.ov p {{ margin:0; font-size:14.5px; line-height:1.8; color:#cfd3da; }}

.sec {{ padding:52px 0 6px; }}
.sec-head {{ display:flex; gap:16px; align-items:flex-start; border-bottom:2px solid var(--ink);
  padding-bottom:12px; margin-bottom:8px; }}
.sec-num {{ font-family:var(--serif); font-size:clamp(2rem,5vw,2.6rem); line-height:1;
  color:#d3c9b7; font-weight:700; }}
.sec-head h2 {{ margin:0; font-family:var(--serif); font-size:clamp(1.3rem,3.4vw,1.7rem);
  color:var(--ink); letter-spacing:.02em; line-height:1.3; }}
.sec-sub {{ margin:3px 0 0; font-size:11.5px; color:var(--faint); letter-spacing:.04em; }}
.sub-h {{ font-size:12px; letter-spacing:.18em; color:var(--muted); font-weight:600;
  margin:34px 0 0; padding-bottom:8px; border-bottom:1px solid var(--rule); }}

.lead {{ padding:26px 0 24px; border-bottom:1px solid var(--rule); }}
.lead-top {{ display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; }}
.num {{ font-family:var(--serif); color:var(--accent); font-size:.92rem; letter-spacing:.12em; font-weight:700; }}
.lead h3 {{ font-family:var(--serif); font-size:clamp(1.18rem,2.8vw,1.48rem); line-height:1.45;
  margin:10px 0 4px; color:var(--ink); text-wrap:pretty; }}
.orig {{ margin:0 0 8px; font-size:12px; color:var(--faint); font-style:italic; line-height:1.6; }}
.summary {{ margin:8px 0 10px; font-size:16px; line-height:1.9; color:var(--body); }}
.note {{ margin:12px 0; padding:8px 0 8px 14px; border-left:3px solid var(--accent);
  font-size:14px; color:#a6abb5; background:linear-gradient(90deg, rgba(255,90,31,.05), transparent 70%); }}
.meta {{ display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; font-size:12.5px; color:var(--muted); margin-top:10px; }}
.meta .dot {{ color:var(--faint); }}
.meta time {{ white-space:nowrap; }}
.chips {{ display:inline-flex; flex-wrap:wrap; gap:5px; }}
.chip {{ background:#1b1e22; color:#a6abb5; padding:2px 8px; border-radius:2px; font-size:11.5px; }}
.chip.more {{ background:transparent; border:1px dashed var(--rule); }}
.badge {{ display:inline-block; font-size:11px; padding:2px 8px; border-radius:2px; letter-spacing:.03em; }}
.badge.multi {{ background:rgba(31,184,110,.14); color:#7fd6a6; }}
.badge.primary {{ background:rgba(74,168,255,.14); color:#9cc8f5; }}
.badge.single {{ background:rgba(242,73,75,.14); color:#f2a0a1; }}
.tags {{ display:inline-flex; flex-wrap:wrap; gap:4px; }}
.tag {{ font-size:10.5px; line-height:1.7; padding:0 8px; border-radius:99px;
  border:1px solid rgba(255,90,31,.35); color:#ff9d76; background:rgba(255,90,31,.10);
  letter-spacing:.02em; white-space:nowrap; }}
.tag:first-child {{ background:var(--accent); border-color:var(--accent); color:#120a06; }}
a.src {{ color:var(--accent); text-decoration:none; border-bottom:1px solid rgba(255,90,31,.35); margin-left:auto; }}
a.src:hover {{ border-color:var(--accent); }}

.brief-list {{ list-style:none; margin:0; padding:0; display:grid; gap:0 40px; }}
@media(min-width:780px) {{ .brief-list {{ grid-template-columns:1fr 1fr; }} }}
.brief-item {{ padding:18px 0 16px; border-bottom:1px solid var(--rule); break-inside:avoid; }}
.brief-item h4 {{ margin:0 0 5px; font-size:15.2px; line-height:1.55; color:var(--ink); font-weight:600; }}
.brief-item p {{ margin:0 0 6px; font-size:13.8px; line-height:1.75; color:#cfd3da; }}
.brief-item .tags {{ margin-bottom:5px; }}
.brief-item .meta {{ margin-top:4px; gap:6px 8px; font-size:11.8px; }}

.notes {{ margin:54px 0 0; border-top:4px double var(--rule); padding:26px 0 40px; }}
.notes summary {{ cursor:pointer; font-family:var(--serif); font-size:1.15rem; color:var(--ink);
  font-weight:600; list-style:none; display:flex; justify-content:space-between; align-items:center; }}
.notes summary::-webkit-details-marker {{ display:none; }}
.notes summary::after {{ content:"＋"; color:var(--accent); font-size:1.2rem; }}
.notes[open] summary::after {{ content:"－"; }}
.notes-body {{ margin-top:18px; }}
.notes-body p {{ font-size:13.2px; line-height:1.85; color:#a6abb5; margin:0 0 12px; }}
.notes-body .fail {{ color:#f2a0a1; }}

footer {{ border-top:1px solid var(--rule); padding:22px 0 46px; font-size:11.5px; color:var(--faint);
  display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; }}
footer a {{ color:var(--accent); text-decoration:underline; text-underline-offset:3px; }}
footer a:hover {{ text-decoration:underline; }}

#top {{ position:fixed; right:20px; bottom:22px; width:40px; height:40px; border-radius:50%;
  border:1px solid var(--rule); background:var(--card); color:var(--ink); font-size:16px;
  cursor:pointer; opacity:0; pointer-events:none; transition:opacity .25s; z-index:45;
  box-shadow:0 4px 14px rgba(0,0,0,.06); }}
#top.show {{ opacity:1; pointer-events:auto; }}

@media(max-width:640px) {{
  body,div,span,p,li,td,th,a,small,sub,sup,button,time,.new,.kicker,.sub {{ font-size:max(11px,1em) !important; }}
}}

@media(max-width:560px) {{
  .masthead {{ padding:38px 0 26px; }}
  .stats {{ grid-template-columns:repeat(2,1fr); }}
  .lead {{ padding:22px 0; }}
  a.src {{ margin-left:0; white-space:nowrap; }}
  .meta .dot {{ display:none; }}
  .summary {{ font-size:15.4px; }}
}}
@media print {{
  .tabs,#top,.progress {{ display:none; }}
  body {{ background:#fff; font-size:11pt; }}
  .sec {{ break-inside:auto; }} .lead {{ break-inside:avoid; }}
}}

/* 2026-10-27 全站全审：移动端字号下限（此前静态站手机上还有 8.5–10.5px 文本）+ 宽表横向滚动容器 */
.tw{{overflow-x:auto;-webkit-overflow-scrolling:touch}}
@media (max-width:640px){{
  body,div,span,p,li,td,th,a,small,sub,sup,button,time,.tag,.chip,.pill,.note,.code,.ks{{font-size:max(11px,1em) !important}}
}}

/* ===== 2026-10-27 明暗双主题 =====
   明色 = 改版前的纸感配色（默认）；暗色 = 现行配色。
   只在 html[data-theme="light"] 下覆盖，暗色路径不受影响。 */
.theme-btn{{display:inline-flex;align-items:center;gap:5px;margin-top:10px;font-family:var(--sans);font-size:12px;line-height:1;padding:7px 13px;border-radius:999px;cursor:pointer;border:1px solid var(--rule);background:var(--card);color:var(--muted);letter-spacing:.04em}}
.theme-btn::before{{content:"◑";font-size:12px;color:var(--accent)}}
.theme-btn:hover{{color:var(--ink);border-color:var(--faint)}}
.theme-btn:focus-visible{{outline:2px solid var(--accent);outline-offset:2px}}
html[data-theme="light"]{{color-scheme:light;--paper:#f7f4ee;--card:#fffdf8;--ink:#1a1815;--body:#2f2b25;--muted:#6b655a;--faint:#6f685c;--accent:#a8342a;--rule:#ded6c8}}
html[data-theme="light"] body{{background:var(--paper);color:var(--body)}}
html[data-theme="light"] .tabs{{background:rgba(247,244,238,.93)}}
html[data-theme="light"] .chip{{background:#efeae0;color:#5d574c}}
html[data-theme="light"] .badge.multi{{background:#e6efe6;color:#2f5b39}}
html[data-theme="light"] .badge.primary{{background:#e4edf6;color:#2a4f76}}
html[data-theme="light"] .badge.single{{background:#f7e9e5;color:#8c3a2b}}
html[data-theme="light"] .tag{{border-color:rgba(168,52,42,.28);color:#8c3a2b;background:rgba(168,52,42,.06)}}
html[data-theme="light"] .tag:first-child{{background:var(--accent);border-color:var(--accent);color:#fff}}
html[data-theme="light"] .headline::before{{background:var(--accent);color:#fff}}
html[data-theme="light"] .hl{{color:#3b362f}}
html[data-theme="light"] .ov p{{color:#3b362f}}
html[data-theme="light"] .brief-item p{{color:#4a453d}}
html[data-theme="light"] .new{{background:var(--accent);color:#fff}}
html[data-theme="light"] a.src{{border-bottom-color:rgba(168,52,42,.35)}}
html[data-theme="light"] .theme-btn{{background:#fffdf8;border-color:#ded6c8;color:#726c61}}
html[data-theme="light"] .note{{color:#6b655a;background:linear-gradient(90deg,rgba(168,52,42,.05),transparent)}}
html[data-theme="light"] .notes-body p{{color:#6b655a}}
html[data-theme="light"] .notes-body .fail{{color:#8c3a2b}}
</style>
<link rel="stylesheet" href="https://mive.top/report-nav.css?v=20261124">
<script src="https://mive.top/report-theme.js?v=20261124"></script>
</head>
<body>
<div class="progress" id="bar"></div>
<div class="wrap">
  <div class="report-nav"><span><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a><span aria-hidden="true"> · </span><a href="index.html">往期简报</a></span></div>
  <header class="masthead">
    <div class="kicker">Global {ed_en} Brief · 全球新闻</div>
    <h1>{now.year}年{now.month}月{now.day}日 <span>{weekday}</span></h1>
    <div class="edition">{ed_name} · 北京时间 {now.strftime('%H:%M')} 场次</div>
    <p class="headline">{esc(headline)}</p>
    <div class="meta-line">
      <span>时间窗口 {start.strftime('%m-%d %H:%M')} – {now.strftime('%m-%d %H:%M')}</span>
      <span>{ed_note} · 近 {payload['window_hours']:g} 小时</span>
      <span>共 {len(sections_html)} 个板块</span>
    </div>
    <div class="stats">{stat_html}</div>
  </header>
</div>

<nav class="tabs" aria-label="板块导航"><div class="wrap">
  <a href="#overview">速览</a>{''.join(nav)}
</div></nav>

<main class="wrap">
  <section id="overview" class="overview">
    <div class="sec-head" style="border-bottom-color:var(--rule)">
      <span class="sec-num">速</span>
      <div><h2>五分钟速览</h2><p class="sec-sub">每个板块一条主线，先看结论</p></div>
    </div>
    <div class="ov-grid">{overview_cards(book.get('overview', []))}</div>
  </section>
  {''.join(sections_html)}
  <details class="notes">
    <summary>编制说明与数据质量</summary>
    <div class="notes-body">{notes_html}</div>
  </details>
  <footer>
    <span>全球新闻{ed_name} · {now.year}-{now.month:02d}-{now.day:02d} · 自动采集与编排</span>
    <span><a href="index.html">往期 ↗</a> · <a href="https://mive.top/">Mive Terminal ↗</a> · AI 辅助编写，摘要基于信源导语压缩，细节以原文为准</span>
  </footer>
</main>
<button id="top" aria-label="回到顶部">↑</button>
<script src="news-ui.js" defer></script>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"))
    ap.add_argument("--edition", choices=["morning", "evening"], default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--max-per-section", type=int, default=8)
    args = ap.parse_args()

    with open(args.input, encoding="utf-8") as f:
        payload = json.load(f)
    book = {}
    if os.path.exists(args.summaries):
        with open(args.summaries, encoding="utf-8") as f:
            book = json.load(f)

    now = datetime.fromisoformat(payload["generated_utc"]).astimezone(TZ)
    edition = args.edition or ("morning" if now.hour < 15 else "evening")
    out = args.out or os.path.join(ROOT_DIR, "reports", f"{now.strftime('%Y-%m-%d')}-{edition}.html")

    tags_map = {}
    tags_path = os.path.join(ROOT_DIR, "data", "ai_tags.json")
    if os.path.exists(tags_path):
        try:
            with open(tags_path, encoding="utf-8") as f:
                tags_map = (json.load(f).get("items") or {})
        except Exception:
            tags_map = {}
    doc = build(payload, book, edition, args.max_per_section, tags_map)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write(doc)

    print(json.dumps({"html": out, "edition": edition,
                      "bytes": len(doc.encode("utf-8"))}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
