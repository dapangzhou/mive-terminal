#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""历史回溯的纯函数测试：不联网、不写生产目录。"""
import os
import sys
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / "scripts"))

import backfill_history as B  # noqa: E402
import render_html as H  # noqa: E402


def event(key, title, section, link, sources=None, score=5):
    return {
        "key": key, "title": title, "section": section, "summary": f"摘要 {key}",
        "published_utc": "2026-10-27T00:00:00+00:00", "latest_utc": "2026-10-27T00:00:00+00:00",
        "source_count": len(sources or [1]), "sources": sources or [
            {"name": "Wire", "url": link, "tier": "A"}],
        "tiers": ["A"], "langs": ["en"], "has_primary_wire": True,
        "alt_titles": [], "all_titles": [title], "evidence": "multi", "score": score,
    }


def payload():
    return {
        "generated_utc": "2026-10-27T00:00:00+00:00",
        "window_start_utc": "2026-10-26T12:00:00+00:00",
        "window_hours": 12, "unique_item_count": 5, "event_count": 5,
        "sources_ok": 3, "sources_failed": 0, "failures": [],
        "sections": {
            "world": {"title": "国际时政", "count": 3, "lead": [], "events": [
                event("sport", "Fleetwood stun Arsenal in League Cup", "world",
                      "https://news.test/sport/football/story"),
                event("apple", "Apple refreshes the iMac with M6", "world",
                      "https://news.test/tech/apple-imac"),
                event("politics", "Parliament debates new budget", "world",
                      "https://news.test/world/budget"),
            ]},
            "tech": {"title": "科技与 AI", "count": 1, "lead": [], "events": [
                event("tech-existing", "OpenAI releases new model", "tech",
                      "https://news.test/tech/openai"),
            ]},
            "culture": {"title": "体育与文化", "count": 1, "lead": [], "events": [
                event("culture-existing", "Film festival opens", "culture",
                      "https://news.test/culture/film"),
            ]},
        },
    }


BOOK = {"headline": "主线", "entries": [
    {"key": "sport", "title": "Fleetwood stun Arsenal in League Cup",
     "cn_title": "弗利特伍德淘汰阿森纳", "summary": "足球摘要", "highlight": False},
    {"key": "apple", "title": "Apple refreshes the iMac with M6",
     "cn_title": "苹果更新 iMac", "summary": "苹果摘要", "highlight": False},
    {"key": "politics", "title": "Parliament debates new budget",
     "cn_title": "议会讨论预算", "summary": "预算摘要", "highlight": True},
    {"key": "tech-existing", "title": "OpenAI releases new model",
     "cn_title": "OpenAI 发布新模型", "summary": "科技摘要", "highlight": True},
    {"key": "culture-existing", "title": "Film festival opens",
     "cn_title": "电影节开幕", "summary": "文化摘要", "highlight": True},
]}


class TestBackfill(unittest.TestCase):
    def test_corrected_payload_moves_only_world_and_updates_counts(self):
        before = payload()
        data, moves = B.corrected_payload(before)
        self.assertEqual({m["key"] for m in moves}, {"sport", "apple"})
        self.assertEqual(data["sections"]["world"]["count"], 1)
        self.assertEqual(data["sections"]["tech"]["count"], 2)
        self.assertEqual(data["sections"]["culture"]["count"], 2)
        self.assertIn("sport", [e["key"] for e in data["sections"]["culture"]["events"]])
        self.assertIn("apple", [e["key"] for e in data["sections"]["tech"]["events"]])
        self.assertEqual(data["sections"]["world"]["events"][0]["key"], "politics")
        self.assertEqual(before, payload(), "不得修改输入对象")
        again, moves_again = B.corrected_payload(data)
        self.assertEqual(moves_again, [])
        self.assertEqual(again, data, "规则必须幂等")

    def test_tags_are_mapped_back_to_event_keys(self):
        doc = H.build(payload(), BOOK, "morning", tags_map={
            "sport": {"tags": ["体育", "足球"]},
            "apple": {"tags": ["科技AI", "苹果"]},
            "politics": {"tags": ["国际关系"]},
            "tech-existing": {"tags": ["科技AI"]},
            "culture-existing": {"tags": ["文化"]},
        })
        tags, errors = B.tags_by_key(payload(), BOOK, doc)
        self.assertEqual(errors, [])
        self.assertEqual(tags["sport"]["tags"], ["体育", "足球"])
        self.assertEqual(tags["apple"]["tags"], ["科技AI", "苹果"])

    def test_html_moves_detects_world_misclassification_without_archive(self):
        doc = H.build(payload(), BOOK, "morning")
        moved = B.html_moves(doc)
        self.assertEqual({m["title"] for m in moved},
                         {"弗利特伍德淘汰阿森纳", "苹果更新 iMac"})

    def test_policy_sports_title_is_not_moved(self):
        p = payload()
        p["sections"]["world"]["events"][0]["title"] = "Football sanctions imposed over war"
        doc = H.build(p, BOOK, "morning")
        self.assertNotIn("Football sanctions imposed over war",
                         {m["title"] for m in B.html_moves(doc)})


if __name__ == "__main__":
    unittest.main(verbosity=2)
