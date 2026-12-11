#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""历史新闻重分类回溯（默认只读，--write 才落盘）。

只做一件事：按 collect._correct_world_topic 的确定性规则，把归档里错放在
world 的事件移回正确栏目，并用当期归档的 summaries 与原页面标签重渲染。

安全约束：
- 每期先备份原 HTML；
- 只接受能从原页面重新映射到事件 key 的标签，映射不完整就整期跳过；
- 迁移后事件必须在目标栏目实际出现；
- 除 world 与迁移目标栏目外，其余栏目正文文本必须不变；
- 原始 latest.json 不覆盖，纠正版另存 latest-corrected.json。

用法：
    python3 scripts/backfill_history.py                 # dry-run，打印计划
    python3 scripts/backfill_history.py --write         # 落盘（含备份）
    python3 scripts/backfill_history.py --only 2026-10-27-morning --write
"""

import argparse
import html
import json
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
sys.path.insert(0, str(BASE_DIR))

import collect as C  # noqa: E402
import render as R  # noqa: E402
import render_html as H  # noqa: E402

TZ = ZoneInfo("Asia/Shanghai")
REPORT_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-(morning|evening)\.html$")
BLOCK_RE = re.compile(r'<article class="lead">.*?</article>|<li class="brief-item">.*?</li>', re.S)
SECTION_RE = re.compile(r'<section id="(\w+)".*?</section>', re.S)

SECTION_TITLES = {
    "world": "国际时政", "business": "财经与市场", "tech": "科技与 AI",
    "energy": "能源与出行", "society": "社会与民生",
    "science": "科学与健康", "culture": "体育与文化",
}


def plain(value):
    return html.unescape(re.sub(r"<[^>]+>", "", value or "")).strip()


def blocks_of(doc):
    """按当前生成器的固定结构取出每节的要闻/简讯块。"""
    out = []
    for match in SECTION_RE.finditer(doc):
        sec = match.group(1)
        for raw in BLOCK_RE.findall(match.group(0)):
            title = re.search(r"<h[34]>(.*?)</h[34]>", raw, re.S)
            orig = re.search(r'<p class="orig">原文：(.*?)</p>', raw, re.S)
            src = re.search(r'<a class="src" href="([^"]+)"', raw)
            out.append({
                "section": sec,
                "title": plain(title.group(1)) if title else "",
                "orig": plain(orig.group(1)) if orig else "",
                "tags": [plain(x) for x in re.findall(r'<span class="tag">(.*?)</span>', raw, re.S)],
                "chips": [plain(x) for x in re.findall(r'<span class="chip">(.*?)</span>', raw, re.S)
                          if "more" not in x],
                "url": html.unescape(src.group(1)) if src else "",
            })
    return out


def _section_html(doc, key):
    match = re.search(r'<section id="%s".*?</section>' % re.escape(key), doc, re.S)
    return match.group(0) if match else ""


def tags_by_key(payload, book, doc):
    """把旧页面上的标签映射回事件 key；任何歧义都记入 errors。"""
    index = R.build_index(book)
    events = [e for sec in payload["sections"].values() for e in sec.get("events", [])]
    tags, errors = {}, []
    for block in blocks_of(doc):
        candidates = [e for e in events if R.title_of(e, book, index) == block["title"]]
        if len(candidates) > 1 and block["orig"]:
            candidates = [e for e in candidates if R.norm(e["title"]) == R.norm(block["orig"])]
        if len(candidates) > 1 and block["chips"]:
            scored = [len(set(block["chips"]) & {s["name"] for s in e.get("sources", [])})
                      for e in candidates]
            best = max(scored)
            if best > 0 and scored.count(best) == 1:
                candidates = [candidates[scored.index(best)]]
        if len(candidates) != 1:
            if block["tags"]:
                errors.append({"title": block["title"], "section": block["section"],
                               "candidates": len(candidates)})
            continue
        if block["tags"]:
            tags[candidates[0]["key"]] = {"tags": block["tags"]}
    return tags, errors


def corrected_payload(payload):
    """返回 (纠正后的深拷贝, moves)。幂等；只动 world 的明确错分。"""
    data = json.loads(json.dumps(payload, ensure_ascii=False))
    moves = []
    for sec, block in list(data["sections"].items()):
        for event in list(block.get("events", [])):
            members = [{"title": event.get("title", ""), "link": s.get("url", "")}
                       for s in event.get("sources", [])]
            target = C._correct_world_topic(sec, event, members or [{"title": event.get("title", ""), "link": ""}])
            if target == sec:
                continue
            if target not in data["sections"]:
                moves.append({"from": sec, "to": target, "key": event["key"],
                              "title": event["title"], "error": "target section missing"})
                continue
            block["events"].remove(event)
            data["sections"][target]["events"].append(event)
            block["count"] = max(0, int(block.get("count", 0)) - 1)
            data["sections"][target]["count"] = int(data["sections"][target].get("count", 0)) + 1
            moves.append({"from": sec, "to": target, "key": event["key"], "title": event["title"]})
    return data, moves


def html_moves(doc):
    """无归档兜底：只读扫描旧页面里 world 的明确错分。"""
    moved = []
    for block in blocks_of(doc):
        if block["section"] != "world":
            continue
        target = C._correct_world_topic("world", {"title": block["orig"] or block["title"]},
                                        [{"title": block["orig"] or block["title"], "link": block["url"]}])
        if target != "world":
            moved.append({"title": block["orig"] or block["title"], "to": target})
    return moved


def archive_edition(data):
    generated = datetime.fromisoformat(data["generated_utc"]).astimezone(TZ)
    return generated.date().isoformat(), ("morning" if generated.hour < 15 else "evening")


def pick_archive(root, date, edition, report_mtime):
    candidates = []
    for folder in sorted((root / "archive").iterdir()):
        latest = folder / "latest.json"
        summaries = folder / "summaries.json"
        if not (latest.is_file() and summaries.is_file()):
            continue
        try:
            data = json.loads(latest.read_text())
            generated = datetime.fromisoformat(data["generated_utc"])
        except Exception:
            continue
        adate, aedition = archive_edition(data)
        if (adate, aedition) == (date, edition) and generated.timestamp() <= report_mtime + 3600:
            candidates.append((generated.timestamp(), folder))
    return max(candidates, key=lambda x: x[0])[1] if candidates else None


def text_of_section(doc, key):
    chunk = _section_html(doc, key)
    chunk = re.sub(r"<style.*?</style>|<script.*?</script>", "", chunk, flags=re.S)
    return re.sub(r"\s+", " ", plain(chunk)).strip()


def render_for(report, archive, tags_map, moves):
    payload = json.loads((archive / "latest.json").read_text())
    book = json.loads((archive / "summaries.json").read_text())
    data, applied = corrected_payload(payload)
    if applied != moves:
        raise RuntimeError("moves changed between planning and rendering")
    edition = REPORT_RE.match(report.name).group(2)
    must = {m["key"] for m in moves if "error" not in m}
    doc = H.build(data, book, edition, tags_map=tags_map, must_show=must)
    return data, doc


def plan_one(root, report):
    date, edition = REPORT_RE.match(report.name).groups()
    doc = report.read_text()
    archive = pick_archive(root, date, edition, report.stat().st_mtime)
    if not archive:
        moved = html_moves(doc)
        return {"report": report.name, "archive": None, "moves": moved,
                "status": "needs-manual" if moved else "no-source-no-moves"}
    payload = json.loads((archive / "latest.json").read_text())
    book = json.loads((archive / "summaries.json").read_text())
    tags, errors = tags_by_key(payload, book, doc)
    data, moves = corrected_payload(payload)
    return {"report": report.name, "archive": archive.name, "moves": moves,
            "tag_errors": errors, "tags": tags, "data": data, "book": book,
            "status": "ready" if moves else "no-moves"}


def verify_one(report, doc, data, moves, tags, book):
    problems = []
    index = R.build_index(book)
    old_doc = report.read_text()
    old_sections = set(SECTION_RE.findall(old_doc))
    new_sections = set(SECTION_RE.findall(doc))
    if old_sections != new_sections:
        problems.append(f"sections changed: {sorted(old_sections ^ new_sections)}")
    targets = {"world"} | {m["to"] for m in moves}
    for sec in old_sections - targets:
        if text_of_section(old_doc, sec) != text_of_section(doc, sec):
            problems.append(f"unchanged section content changed: {sec}")
    for m in moves:
        event = next((e for sec in data["sections"].values() for e in sec["events"]
                      if e["key"] == m["key"]), None)
        display = R.title_of(event, book, index) if event else m["title"]
        block = next((b for b in blocks_of(doc) if b["section"] == m["to"]
                      and b["title"] == display), None)
        if block is None:
            problems.append(f"moved event not visible: {display} -> {m['to']}")
    for sec, block in data["sections"].items():
        shown = re.search(r'<section id="%s".*?<p class="sec-sub">本时段 (\d+) 个事件' % re.escape(sec), doc, re.S)
        if shown and int(shown.group(1)) != block["count"]:
            problems.append(f"count mismatch: {sec} {shown.group(1)} != {block['count']}")
    old_tags = {b["title"]: b["tags"] for b in blocks_of(old_doc) if b["tags"]}
    new_tags = {b["title"]: b["tags"] for b in blocks_of(doc) if b["tags"]}
    for title, before in old_tags.items():
        if title in new_tags and new_tags[title] != before:
            problems.append(f"tags changed: {title}")
    return problems


def main():
    global ROOT_DIR
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--only", help="只处理一期，如 2026-10-27-morning")
    ap.add_argument("--root", default=str(ROOT_DIR), help="news-desk 根目录")
    ap.add_argument("--out", default=None, help="计划/结果 JSON 路径")
    args = ap.parse_args()
    ROOT_DIR = Path(args.root).resolve()
    reports_dir = ROOT_DIR / "reports"
    reports = sorted(p for p in reports_dir.iterdir() if REPORT_RE.match(p.name))
    if args.only:
        reports = [p for p in reports if p.stem == args.only]
    results = []
    backup_dir = ROOT_DIR / "backups" / ("history-" + datetime.now(TZ).strftime("%Y%m%d-%H%M"))
    if args.write:
        backup_dir.mkdir(parents=True, exist_ok=True)

    for report in reports:
        plan = plan_one(ROOT_DIR, report)
        entry = {"report": report.name, "archive": plan["archive"], "status": plan["status"],
                 "moves": plan["moves"], "tag_errors": plan.get("tag_errors", [])}
        if plan["status"] == "ready":
            archive = ROOT_DIR / "archive" / plan["archive"]
            try:
                data, doc = render_for(report, archive, plan["tags"], plan["moves"])
                problems = verify_one(report, doc, data, plan["moves"], plan["tags"], plan["book"])
            except Exception as exc:
                entry.update(status="failed", error=str(exc))
                results.append(entry)
                continue
            entry.update(problems=problems, counts={k: v["count"] for k, v in data["sections"].items()})
            if not problems:
                entry["status"] = "ok"
                if args.write:
                    backup = backup_dir / report.name
                    shutil.copy2(report, backup)
                    report.write_text(doc)
                    (archive / "latest-corrected.json").write_text(
                        json.dumps(data, ensure_ascii=False))
                    entry["written"] = True
            else:
                entry["status"] = "verify-failed"
        results.append(entry)

    summary = {"generated": datetime.now(timezone.utc).isoformat(), "write": args.write,
               "backup": str(backup_dir) if args.write else None, "editions": results}
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text)
    if args.out:
        Path(args.out).write_text(text)
    bad = [r for r in results if r["status"] in ("failed", "verify-failed", "needs-manual")]
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
