#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻 · 服务器自动写稿

调用本机 Mive Terminal 的 /chat（executionMode=direct，走站点已配置的 AI），
按板块把候选事件写成中文标题、摘要、要点与标签，并选出要闻。

设计约束：
- /chat 单条消息上限 4000 字符，所以按板块分批，每批最多 10 条候选；
- 只依据 candidates.md 的标题与导语，不补充事实；长度、重复、中文均由本地校验兜底；
- 任何板块失败都不会中断整场：保留已有稿件，页面用兜底标签，日志里如实记录。

用法:
    python3 auto_edit.py --edition morning
    python3 auto_edit.py --edition evening --dry-run --only world
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
TZ = ZoneInfo("Asia/Shanghai")

API_URL = os.environ.get("NEWS_AI_API", "http://127.0.0.1:8765/chat")
TOKEN_FILE = os.environ.get("NEWS_AI_TOKEN_FILE", "/opt/vibe-research/.local/api.token")
MAX_MSG = 3800
SECTION_ORDER = ["world", "business", "tech", "energy", "society", "science", "culture"]
SECTION_TITLE = {"world": "国际时政", "business": "财经与市场", "tech": "科技与 AI",
                 "energy": "能源与出行", "society": "社会与民生",
                 "science": "科学与健康", "culture": "体育与文化"}
TOPICS = ["地缘冲突", "国际关系", "宏观政策", "金融市场", "公司动态", "科技AI", "半导体",
          "能源", "生物医药", "航天", "网络安全", "气候环境", "社会民生", "体育", "文化",
          "科学研究", "司法法治"]
KINDS = ["突发", "政策", "数据", "科研", "公司", "人物", "追踪"]


def log(msg):
    print(f"[{datetime.now(TZ).strftime('%H:%M:%S')}] {msg}", flush=True)


def has_chinese(text):
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def clean(text):
    return re.sub(r"\s+", " ", (text or "")).strip()


def parse_candidates(path):
    """解析 candidates.md → {section: [ {key,title,lead,sources,evidence} ]}"""
    sections, cur = {}, None
    lines = open(path, encoding="utf-8").read().splitlines()
    for line in lines:
        m = re.match(r"^## (.+?)（(\w+)）", line)
        if m:
            cur = m.group(2)
            sections[cur] = []
            continue
        if cur is None:
            continue
        m = re.match(r"^- key: `([^`]+)`｜信源 (\d+)｜(\[.*?\])｜", line)
        if m:
            sections[cur].append({"key": m.group(1), "sources": int(m.group(2)),
                                  "tiers": m.group(3), "title": "", "lead": ""})
            continue
        m = re.match(r"^\s+- 标题：(.+)$", line)
        if m and sections[cur]:
            sections[cur][-1]["title"] = clean(m.group(1))
            continue
        m = re.match(r"^\s+- 导语：(.+)$", line)
        if m and sections[cur]:
            sections[cur][-1]["lead"] = clean(m.group(1))
    return sections


def brief(ev, lead_len=150):
    lead = ev.get("lead") or ev.get("title", "")
    if len(lead) > lead_len:
        lead = lead[:lead_len].rstrip() + "…"
    return f'key={ev["key"]}｜{ev["title"]}｜信源{ev["sources"]}｜导语：{lead}'


def section_prompt(section, events):
    head = f"""你是资深中文新闻编辑，为《全球新闻》的「{SECTION_TITLE[section]}」板块写稿。
只依据下面给出的标题与导语，不补充事实；数字、人名、机构、地点必须与导语一致，没有数字就不要写数字。
输出一个 JSON 对象（不要解释、不要代码块）：
{{"entries":[{{"key":"候选 key","cn_title":"12-24字中文标题，陈述事实","summary":"40-90字，交代主体、动作与结果，不复述标题","note":"可选，一句为什么值得关注","tags":["主题","具体","具体"],"kind":"突发/政策/数据/科研/公司/人物/追踪"}}],
 "highlights":["最多3个最重要的 key"],
 "section_line":"本板块一句话，25-45字，概括本时段主线"}}
要求：
1) cn_title 必须是中文，能独立读懂，不做标题党；summary 用中文，40-90字。
2) tags 两到三个（2-6字），第一个必须是主题，取自：{"、".join(TOPICS)}；后两个写具体主体/地区/行业。
3) highlights 从给定 key 中选，只选真正重要的，最多 3 个。
4) 不为栏目页、播客、日报汇总、促销稿写条目。
候选事件：
"""
    body = "\n".join(brief(e) for e in events)
    return (head + body)[:MAX_MSG]


def headline_prompt(section_lines):
    body = "\n".join(f'{SECTION_TITLE[k]}｜{v}' for k, v in section_lines.items())
    return f"""下面是一份中文全球新闻简报的五个板块主线，请写一句 30-60 字的总主线，串起最重要的两三件事，陈述事实，不评价。只输出这一句话，不要引号，不要解释。
{body}"""[:MAX_MSG]


def call_ai(message, session, timeout=180):
    token = open(TOKEN_FILE, encoding="utf-8").read().strip()
    body = json.dumps({"message": message, "executionMode": "direct", "session": session},
                      ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(API_URL, data=body, headers={
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json; charset=utf-8",
    })
    last = None
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
            reply = (data.get("reply") or "").strip()
            if reply:
                return reply
            last = "empty reply"
        except urllib.error.HTTPError as exc:
            last = f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:200]}"
        except Exception as exc:
            last = f"{type(exc).__name__}: {exc}"
        time.sleep(3 + attempt * 4)
    raise RuntimeError(f"AI 调用失败：{last}")


def extract_json(reply):
    """从回复里取出第一个完整 JSON 对象（容忍代码块与前后解释）。"""
    text = reply.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    if start < 0:
        raise ValueError("回复里没有 JSON")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:i + 1])
    raise ValueError("JSON 不完整")


def valid_entry(ent, keys, lang_len=(8, 32)):
    if not isinstance(ent, dict) or ent.get("key") not in keys:
        return None
    title = clean(ent.get("cn_title"))
    summary = clean(ent.get("summary"))
    if not (lang_len[0] <= len(title) <= lang_len[1]) or not has_chinese(title):
        return None
    if not (30 <= len(summary) <= 140) or not has_chinese(summary):
        return None
    tags = [clean(t) for t in (ent.get("tags") or []) if clean(t)]
    tags = [t for t in tags if 1 < len(t) <= 12][:3]
    if not tags:
        tags = []
    kind = clean(ent.get("kind"))
    if kind not in KINDS:
        kind = "追踪"
    return {"key": ent["key"], "cn_title": title, "summary": summary,
            "note": clean(ent.get("note"))[:80], "tags": tags, "kind": kind}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--edition", choices=["morning", "evening"], default="morning")
    ap.add_argument("--candidates", default=os.path.join(ROOT_DIR, "data", "candidates.md"))
    ap.add_argument("--summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"))
    ap.add_argument("--latest", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--tags", default=os.path.join(ROOT_DIR, "data", "ai_tags.json"))
    ap.add_argument("--only", default=None, help="只跑某个板块（调试用）")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    sections = parse_candidates(args.candidates)
    book = json.load(open(args.summaries, encoding="utf-8"))
    latest = json.load(open(args.latest, encoding="utf-8"))
    entries = book.setdefault("entries", [])
    by_key = {e["key"]: e for e in entries}

    current_keys = {}
    for sec, data in latest["sections"].items():
        current_keys[sec] = {e["key"] for e in data["events"]}

    run_id = datetime.now(TZ).strftime("%Y%m%d%H%M")
    stats = {"sections": {}, "errors": []}
    section_lines, tags_out = {}, {}
    chosen, applied = {}, 0

    for sec in SECTION_ORDER:
        if args.only and sec != args.only:
            continue
        events = [e for e in sections.get(sec, []) if e.get("title")][:10]
        if not events:
            continue
        keys = {e["key"] for e in events}
        result = None
        for attempt in range(2):
            try:
                reply = call_ai(section_prompt(sec, events),
                                f"news-{run_id}-{sec}-{attempt}")
                data = extract_json(reply)
                got = [x for x in (valid_entry(e, keys) for e in data.get("entries", [])) if x]
                if got:
                    result = (data, got)
                    break
                stats["errors"].append(f"{sec}: 第{attempt+1}次输出无有效条目")
            except Exception as exc:
                stats["errors"].append(f"{sec}: 第{attempt+1}次 {str(exc)[:160]}")
                log(f"{sec} 第{attempt+1}次失败：{str(exc)[:120]}")
        if not result:
            log(f"{sec} 跳过（保留已有稿件）")
            continue

        data, got = result
        # 应用稿件：已有摘要不改写，只填空
        for ent in got:
            old = by_key.get(ent["key"])
            if old is None:
                ev = next((e for e in events if e["key"] == ent["key"]), None)
                if not ev:
                    continue
                old = {"key": ent["key"], "title": ev["title"], "cn_title": "",
                       "summary": "", "note": "", "highlight": False}
                entries.append(old)
                by_key[ent["key"]] = old
            if not (old.get("summary") or "").strip():
                old["cn_title"] = ent["cn_title"]
                old["summary"] = ent["summary"]
                old["note"] = ent.get("note") or ""
                applied += 1
            if ent.get("tags"):
                tags_out[ent["key"]] = {"tags": ent["tags"], "kind": ent["kind"]}
        # 要闻：只在本板块当前事件范围内重设
        hls = [k for k in (data.get("highlights") or []) if k in keys][:3]
        if len(hls) < 3:
            ranked = sorted(events, key=lambda e: e["sources"], reverse=True)
            for e in ranked:
                if len(hls) >= 3:
                    break
                if e["key"] not in hls and (by_key.get(e["key"], {}).get("summary") or "").strip():
                    hls.append(e["key"])
        for k in current_keys.get(sec, set()):
            if k in by_key:
                by_key[k]["highlight"] = k in hls
        chosen[sec] = hls
        line = clean(data.get("section_line")) or (by_key.get(hls[0], {}).get("cn_title", "") if hls else "本时段无更新")
        section_lines[sec] = line[:60]
        stats["sections"][sec] = {"entries": len(got), "highlights": len(hls)}
        log(f"{sec}: 写入 {len(got)} 条，要闻 {len(hls)} 条")

    if not stats["sections"]:
        log("所有板块都失败，保留上一版，不写稿")
        sys.exit(1)

    # 总主线
    if section_lines:
        try:
            headline = clean(call_ai(headline_prompt(section_lines), f"news-{run_id}-headline"))
        except Exception as exc:
            stats["errors"].append(f"headline: {str(exc)[:120]}")
            headline = ""
        if not headline or len(headline) > 90:
            headline = "；".join(list(section_lines.values())[:2])[:80]
        book["headline"] = headline
        book["overview"] = [f"**{SECTION_TITLE[k]}**｜{v}" for k, v in section_lines.items()]

    if args.dry_run:
        print(json.dumps({"dry_run": True, "applied": applied, "highlights": chosen,
                          "headline": book.get("headline"), "errors": stats["errors"]},
                         ensure_ascii=False, indent=2))
        return

    # 摘要重复检查：完全相同的摘要只保留一条，其余回退为空（不渲染）
    seen = {}
    for e in entries:
        s = (e.get("summary") or "").strip()
        if not s:
            continue
        key = re.sub(r"\s+", "", s)
        if key in seen and seen[key] != e["key"]:
            e["summary"], e["cn_title"] = "", ""
            stats["errors"].append(f"摘要重复已回退：{e['key']}")
        else:
            seen[key] = e["key"]

    json.dump(book, open(args.summaries, "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    old_tags = {}
    if os.path.exists(args.tags):
        try:
            old_tags = json.load(open(args.tags, encoding="utf-8")).get("items") or {}
        except Exception:
            old_tags = {}
    old_tags.update(tags_out)
    json.dump({
        "generated_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "model": "vibe-research/local-api",
        "items": old_tags,
    }, open(args.tags, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    print(json.dumps({"edition": args.edition, "applied": applied,
                      "highlights": chosen, "errors": stats["errors"]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
