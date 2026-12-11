#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""题材纠偏回归：调用真实 merge_events，不依赖信源配置或联网。"""

import copy
import hashlib
import os
import sys
import unittest

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE, "scripts"))

import collect as C  # noqa: E402


WHEN = "2026-10-28T08:00:00+00:00"
KANE_TITLE = "How Kane defied doubters to become world's best"
APPLE_TITLE = "Apple refreshes the iMac, entry-level MacBook Pro with the M6 chip"
FLEETWOOD_TITLE = "Fourth-tier Fleetwood stun Arsenal in League Cup shootout"


def item(title, link, source, tier, section, lang, published_utc):
    return {"title": title, "link": link, "summary": "",
            "source_id": source.lower(), "source_name": source,
            "tier": tier, "section": section, "lang": lang,
            "published_utc": published_utc}


def kane_items():
    return [item(title=KANE_TITLE,
                 link="https://www.bbc.co.uk/sport/football/articles/cqvg01jyy84xo",
                 source=source, tier="A", section=section, lang="en", published_utc=WHEN)
            for source, section in [("BBC News", "world"), ("BBC Sport", "culture")]]


def apple_items():
    return [item(title=APPLE_TITLE, link=link, source=source, tier=tier,
                 section=section, lang="en", published_utc=WHEN)
            for source, tier, section, link in [
                ("CNA", "A", "business", "https://www.channelnewsasia.com/business/apple-imac-m6"),
                ("Straits Times", "A", "world", "https://www.straitstimes.com/world/apple-imac-m6"),
                ("The Verge", "B", "tech", "https://www.theverge.com/tech/apple-imac-m6"),
                ("TechCrunch", "B", "tech", "https://techcrunch.com/2026/10/28/apple-imac-m6/"),
                ("Ars Technica", "B", "tech", "https://arstechnica.com/gadgets/2026/10/apple-imac-m6/"),
            ]]


def fleetwood_items():
    return [item(title=FLEETWOOD_TITLE, link=link, source=source, tier="A",
                 section=section, lang="en", published_utc=WHEN)
            for source, section, link in [
                ("The Guardian", "world", "https://www.theguardian.com/football/2026/oct/28/fleetwood-arsenal"),
                ("CNA", "world", "https://www.channelnewsasia.com/sport/fleetwood-arsenal"),
                ("ABC News", "world", "https://www.abc.net.au/news/2026-10-28/fleetwood-arsenal/123"),
                ("BBC Sport", "culture", "https://www.bbc.co.uk/sport/football/articles/fleetwood-arsenal"),
            ]]


class TestSectionClassification(unittest.TestCase):
    def merge_one(self, items):
        before = copy.deepcopy(items)
        events = C.merge_events(items)
        self.assertEqual(items, before, "merge_events must not mutate input objects")
        self.assertEqual(len(events), 1)
        return events[0]

    def single(self, title, link="https://news.test/news/story", section="world", lang="en",
               source="BBC News"):
        return self.merge_one([item(title=title, link=link, source=source, tier="A",
                                    section=section, lang=lang, published_utc=WHEN)])

    def test_kane_sport_url_overrides_world_vote(self):
        ev = self.merge_one(kane_items())
        self.assertEqual(ev["title"], KANE_TITLE)
        self.assertEqual(ev["source_count"], 2)  # BBC 跨频道计数不在本次修复范围。
        self.assertEqual(ev["sources"][0]["url"], ev["sources"][1]["url"])
        self.assertEqual(ev["section"], "culture")

    def test_apple_device_refresh_overrides_trusted_world_vote(self):
        ev = self.merge_one(apple_items())
        self.assertEqual(ev["source_count"], 5)
        self.assertEqual(ev["section"], "tech")

    def test_fleetwood_match_overrides_world_vote(self):
        ev = self.merge_one(fleetwood_items())
        self.assertEqual(ev["source_count"], 4)
        self.assertEqual(ev["section"], "culture")

    def test_sports_channel_uses_complete_path_segments(self):
        for segment in ("sport", "sports", "football", "cricket", "tennis", "rugby"):
            with self.subTest(segment=segment):
                ev = self.single("Players celebrate tournament victory",
                                 link=f"https://news.test/en/{segment}/story", source="Some Paper")
                self.assertEqual(ev["section"], "culture")

    def test_sports_path_can_come_from_non_primary_report(self):
        items = [item(title=FLEETWOOD_TITLE, link=link, source=source, tier="A",
                      section="world", lang="en", published_utc=WHEN)
                 for source, link in [("ABC News", "https://www.abc.net.au/news/story"),
                                      ("Some Paper", "https://news.test/football/story")]]
        self.assertEqual(self.merge_one(items)["section"], "culture")

    def test_sports_policy_titles_stay_world(self):
        for title in (
            "Football sanctions imposed over war", "Tennis diplomacy talks resume",
            "Government regulation of football clubs", "Rugby ban sparks boycott",
            "Football teams banned over invasion", "Cricket faces new sanctions",
            "战争冲击足球赛事", "足球制裁措施公布", "体育外交会谈召开",
            "足球监管规则公布", "网球禁令继续实施", "球迷抵制赛事",
        ):
            with self.subTest(title=title):
                ev = self.single(title, link="https://news.test/sport/story")
                self.assertEqual(ev["section"], "world")

    def test_policy_in_alternate_title_blocks_sports_correction(self):
        items = kane_items()
        items[1]["title"] = KANE_TITLE + " amid sanctions debate"
        self.assertEqual(self.merge_one(items)["section"], "world")

    def test_host_query_fragment_and_substrings_are_not_sports_channels(self):
        for link in (
            "https://sportsmanship.test/news/story", "https://sport.test/news/story",
            "https://news.test/sportsmanship/story", "https://news.test/football-news/story",
            "https://news.test/news/story?channel=/sport/",
            "https://news.test/news/story#/football/", "https://www.bbc.co.uk/news/story",
        ):
            with self.subTest(link=link):
                self.assertEqual(self.single(KANE_TITLE, link=link)["section"], "world")
        ev = self.single(KANE_TITLE, source="BBC Sport")
        self.assertEqual(ev["section"], "world")

    def test_device_launch_actions_correct_world(self):
        for title, lang in (
            ("Apple launches iPhone 18", "en"), ("Apple unveils iPad Pro", "en"),
            ("Apple updates MacBook Air", "en"), ("Apple releases new iMac", "en"),
            ("苹果发布iPhone 18", "zh"), ("苹果推出新款MacBook Pro", "zh"),
            ("苹果更新iPad产品线", "zh"),
        ):
            with self.subTest(title=title):
                self.assertEqual(self.single(title, lang=lang)["section"], "tech")

    def test_unknown_or_ambiguous_device_titles_stay_world(self):
        for title in ("Apple updates strategy", "Apple prepares for the future",
                      "MacBook Pro rumours gather pace", "Apple releases quarterly report",
                      "New gadget unveiled today", "Apple refreshes iPhoneography course"):
            with self.subTest(title=title):
                self.assertEqual(self.single(title)["section"], "world")

    def test_device_policy_and_financial_titles_stay_world(self):
        for title in (
            "Apple updates iPhone after regulatory ban", "Apple unveils iPad amid sanctions",
            "Apple refreshes MacBook as earnings rise", "Apple updates iPhone sales forecast",
            "Apple launches iMac as stock price falls", "Apple unveils iPad as shares rise",
            "Apple refreshes iMac as market demand slows", "Apple releases iPhone revenue results",
            "苹果发布iPhone后股价上涨", "苹果更新iPad后财报出炉",
            "苹果推出MacBook应对市场需求下滑", "苹果发布iPhone应对监管政策",
        ):
            with self.subTest(title=title):
                self.assertEqual(self.single(title)["section"], "world")

    def test_apple_earnings_stay_business(self):
        ev = self.single("Apple earnings rise after iPhone launch", section="business")
        self.assertEqual(ev["section"], "business")

    def test_non_world_sections_are_not_overridden(self):
        for section in ("business", "tech", "science", "society", "culture"):
            for title, link in ((KANE_TITLE, "https://news.test/sport/story"),
                                (APPLE_TITLE, "https://news.test/news/story")):
                with self.subTest(section=section, title=title):
                    self.assertEqual(self.single(title, link=link, section=section)["section"], section)

    def test_event_structure_keys_and_source_deduplication_are_preserved(self):
        expected_fields = {"title", "section", "summary", "published_utc", "latest_utc",
                           "source_count", "sources", "tiers", "langs", "has_primary_wire",
                           "alt_titles", "all_titles", "evidence", "key"}
        for fixture in (kane_items, apple_items, fleetwood_items):
            with self.subTest(fixture=fixture.__name__):
                items = fixture()
                ev = self.merge_one(items)
                self.assertEqual(set(ev), expected_fields)
                raw_key = items[0]["title"].strip().lower() + "|2026-10-28"
                self.assertEqual(ev["key"], hashlib.sha1(raw_key.encode("utf-8")).hexdigest()[:10])
                self.assertEqual(ev["published_utc"], WHEN)
                self.assertEqual(ev["latest_utc"], WHEN)
                self.assertEqual(ev["sources"], [{"name": i["source_name"], "url": i["link"],
                                                  "tier": i["tier"]} for i in items])
                self.assertEqual(ev["source_count"], len(items))
                self.assertEqual(ev["evidence"], "multi")
                self.assertEqual(self.merge_one(items + [copy.deepcopy(items[0])])["sources"],
                                 ev["sources"])
                registry = C.KeyRegistry(None)
                registry.remember([items[0]["title"]], "existing-key")
                self.assertEqual(C.merge_events(items, registry=registry)[0]["key"], "existing-key")


if __name__ == "__main__":
    unittest.main(verbosity=2)
