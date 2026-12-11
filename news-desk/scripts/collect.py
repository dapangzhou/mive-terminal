#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻汇总 · 采集层

从 config/sources.json 定义的 RSS/Atom 源抓取条目，规范化字段，
按时间窗口过滤，做标题相似度去重与事件合并，输出归一化 JSON 供上层撰写报告。

仅依赖 Python 标准库，便于在任意机器上定时运行。

用法:
    python3 collect.py                     # 默认最近 12 小时
    python3 collect.py --hours 24
    python3 collect.py --out data/latest.json
"""

import argparse
import hashlib
import html
import json
import os
import re
import sys
import threading
import time
import unicodedata
import urllib.parse
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
CONFIG_PATH = os.path.join(ROOT_DIR, "config", "sources.json")

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")
TIMEOUT = 15

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "dc": "http://purl.org/dc/elements/1.1/",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
}

# 已登记媒体的等级表，供聚合器条目的原始署名回查
TIER_MAP = {}

# 一手发布型信源：机构自己发的公告/研究，不需要第二家媒体印证
INSTITUTIONAL = {"UN News", "WHO", "Nature", "Science", "Federal Reserve",
                 "European Central Bank", "IMF", "World Bank"}


# --------------------------------------------------------------------------
# 抓取与解析
# --------------------------------------------------------------------------
def fetch(url):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return resp.read()


def strip_tags(text):
    if not text:
        return ""
    text = re.sub(r"<script.*?</script>", " ", text, flags=re.S | re.I)
    text = re.sub(r"<style.*?</style>", " ", text, flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = text.replace("\u3000", " ")
    return re.sub(r"\s+", " ", text).strip()


def clean_title(title):
    t = strip_tags(title)
    # 直播/滚动标签与表情符号不进入标题
    t = re.sub(r"^[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F\s]+", "", t)
    t = re.sub(r"^(LIVE|Live|直播|滚动)[:：]\s*", "", t)
    # 通讯稿栏目前缀，如「FirstFT:」「Breaking:」「独家：」
    t = re.sub(r"^(FirstFT|Breaking|Exclusive|Analysis|Opinion|独家|快讯|深度)[:：]\s*", "", t, flags=re.I)
    # 去掉常见的聚合器后缀与媒体署名，避免去重时被噪声干扰
    t = re.sub(r"\s*[-–—|｜]\s*(BBC|CNN|Reuters|AP|NPR|The Guardian|纽约时报中文网|中国新闻网|"
               r"Google 新闻|Google News|DW|France 24|Al Jazeera|SCMP|联合早报)\s*$", "", t)
    return t.strip()


# 板块相关性闸门：源自身标注的板块偶尔混入无关内容（如健康源推送的娱乐稿），
# 此处只对噪音最明显的「科学与健康」做关键词过滤，避免误杀其他板块。
SCI_TERMS = (
    "研究", "科学家", "论文", "临床", "疫苗", "病毒", "细菌", "癌", "疾病", "健康", "医疗", "医院",
    "患者", "药物", "疗法", "基因", "气候", "生态", "物种", "天文", "物理", "化学", "地质", "地震",
    "海洋", "太空", "航天", "卫星", "人工智能", "算法", "实验", "发现", "学会", "疾控", "卫生",
    "研究", "science", "scientist", "study", "research", "trial", "vaccine", "virus", "cancer",
    "health", "medical", "hospital", "patient", "drug", "therapy", "gene", "climate", "species",
    "nasa", "space", "physics", "chemistry", "geology", "earthquake", "ocean", "disease", "nhs",
    "who", "outbreak", "infection", "mental", "nutrition", "obesity", "alzheimer", "dementia",
)


# 科学板块的排除项：拨款、议员、监管、预算这类行政/政策稿属于社会或财经，
# 混进科学版会让「要闻」看起来不是科学新闻。
SCI_EXCLUDE = (
    "mps say", "mp ", "minister", "nhs funding", "funding", "budget", "council",
    "regulator", "committee", "inquiry", "parliament", "whitehall", "department of health",
    "拨款", "预算", "议员", "监管", "委员会", "听证", "巡视", "任免", "党组",
)


def science_relevant(item):
    """科学板块排除政策/行政稿。

    健康政策类信源（BBC Health、NPR Health、KFF）已改归社会板块，
    这里只做补充：标题带拨款、议员、监管等行政语义的一律不收。
    不做「标题必须含科学词」的正向限制——那会把肾脏活检、
    火星任务等正常科学报道误杀。
    """
    hay = (item["title"] + " " + item.get("summary", "")).lower()
    if not any(term in hay for term in SCI_TERMS):
        return False
    if any(term in (item.get("title") or "").lower() for term in SCI_EXCLUDE):
        return False
    return True


# 电商促销/参数罗列类标题，单信源时剔除；多信源报道的仍保留（可能已成公共议题）
PROMO_PATTERNS = re.compile(
    "到手|预约|开售|预售|限时|包邮|直降|优惠券|满减|折扣|首发价|售价|元起|"
    "上架|降价|促销|秒杀|现货|新品上市|下载发布|正式版|更新日志|红包|国补新低"
)

# 单一垂媒的产品参数稿：型号、容量、续航、跑分等特征明显。
GADGET_PATTERNS = re.compile(
    r"\d+\s*(GB|TB|mAh|Hz|FPS|W|nm|英寸|寸|元|公里|km)|"
    r"(笔记本|笔电|手机|耳机|平板|显卡|主机|主板|充电|续航|跑分|帧率|价格|售价|上市|开售|预约)"
)

# 报纸的副刊栏目：数独、填字、星座、菜谱等，不属于新闻
PUZZLE_PATTERNS = re.compile(
    r"^(Sudoku|Crossword|Cryptic crossword|Quick crossword|Word search|"
    r"Kakuro|KenKen|Quiz|Horoscopes?|Recipe|"
    r"数独|填字|星座运势|今日菜谱)\b", re.I)

PODCAST_PATTERNS = re.compile(r"^(BBC Inside Science|The Daily|Today in Focus|Science Weekly)$", re.I)


def is_noise(ev):
    """低价值条目：单信源的商品促销稿、纯栏目名、未核实媒体。"""
    # 只有聚合器来源、且原始媒体不在登记名单：无法核实，不进报告
    if ev["tiers"] == ["C"]:
        return True
    if ev["source_count"] > 1:
        return False
    title = ev["title"]
    if PODCAST_PATTERNS.match(title.strip()):
        return True
    if PUZZLE_PATTERNS.match(title.strip()):
        return True
    if ev["section"] in ("tech", "business") and PROMO_PATTERNS.search(title):
        return True
    # 单信源 + 垂媒 + 产品参数稿，视为噪音（多信源报道的仍保留）
    if (ev["section"] == "tech" and ev["tiers"] == ["B"]
            and len(GADGET_PATTERNS.findall(title)) >= 2):
        return True
    return False


def parse_date(raw):
    if not raw:
        return None
    raw = raw.strip()
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        pass
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d %H:%M:%S",
                "%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw.replace("Z", "+0000") if fmt.endswith("%z") else raw, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc)
        except Exception:
            continue
    return None


def first_text(node, paths):
    for p in paths:
        found = node.find(p, NS)
        if found is not None:
            if found.text and found.text.strip():
                return found.text
            # 部分 Atom 源的 <title type="html">
            if len(found):
                joined = "".join(found.itertext()).strip()
                if joined:
                    return joined
    return ""


def load_store(path, keep_hours=30):
    """读取本地事件库中仍在新窗口内的原始条目。

    高频站点（IT之家、中国新闻网等）的 RSS 只保留最近几十条，
    早上 9 点的稿件到中午就可能滚出 feed。定时任务一天跑两次，
    如果不累积，早报里的新闻在晚报重跑时会凭空消失。
    """
    if not os.path.exists(path):
        return []
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return []
    cutoff = datetime.now(timezone.utc) - timedelta(hours=keep_hours)
    out = []
    for it in data.get("items", []):
        dt = parse_date(it.get("published_utc") or "")
        if dt is None or dt < cutoff:
            continue
        out.append(it)
    return out


def save_store(path, items, keep_hours=30):
    """把本次抓到的条目并入事件库，并裁掉过期部分。"""
    merged = {}
    for it in load_store(path, keep_hours) + items:
        key = ((it.get("link") or "").split("?")[0] + "|"
               + re.sub(r"\s+", "", it.get("title") or "").lower())
        if not key.strip("|"):
            continue
        # 保留信息更全的一条（导语更长的优先）
        old = merged.get(key)
        if old is None or len(it.get("summary") or "") > len(old.get("summary") or ""):
            merged[key] = it
    cutoff = datetime.now(timezone.utc) - timedelta(hours=keep_hours)
    keep = []
    for it in merged.values():
        dt = parse_date(it.get("published_utc") or "")
        if dt is not None and dt >= cutoff:
            keep.append(it)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"updated_utc": datetime.now(timezone.utc).isoformat(),
                   "items": keep}, f, ensure_ascii=False)
    return len(keep)


def safe_xml_root(raw):
    """解析不受信任的 RSS/Atom，并拦截 DTD 与实体声明。

    ElementTree 不解析外部实体，但会展开内部实体，存在实体膨胀风险。
    正常新闻源的 feed 不使用 DTD，因此直接拒绝含 DOCTYPE/ENTITY 的文档。
    另外修掉少量媒体源常见的「属性里裸 & 未转义」问题（如带查询串的图片地址），
    这类 feed 严格来说不合规，但内容可用。
    """
    # XML 1.0 不允许的控制字符，部分中文源的 feed 里会带
    raw = re.sub(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", b"", raw)
    head = raw[:4096].lower()
    if b"<!doctype" in head or b"<!entity" in raw.lower():
        raise ValueError("feed contains DTD/ENTITY declaration, refused")
    try:
        return ET.fromstring(raw)
    except ET.ParseError:
        # 修掉少量媒体源「属性里裸 & 未转义」的问题后重试一次；
        # 取文本时还会做一次 html.unescape，不影响正文。
        repaired = re.sub(
            rb"&(?!#\d+;|#x[0-9a-fA-F]+;|[a-zA-Z][a-zA-Z0-9]{1,7};)", b"&amp;", raw)
        return ET.fromstring(repaired)



def parse_feed(raw, source):
    """解析 RSS 2.0 / RSS 1.0(RDF) / Atom，返回条目列表。"""
    items = []
    root = safe_xml_root(raw)
    tag = root.tag.lower()

    if tag.endswith("feed"):  # Atom
        nodes = root.findall("atom:entry", NS) or root.findall("entry")
        for node in nodes:
            link = ""
            for ln in node.findall("atom:link", NS) or node.findall("link"):
                if ln.get("rel") in (None, "alternate"):
                    link = ln.get("href") or ""
                    if link:
                        break
            items.append({
                "title": first_text(node, ["atom:title", "title"]),
                "link": link,
                "summary": first_text(node, ["atom:summary", "atom:content", "summary", "content"]),
                "published": (first_text(node, ["atom:published", "atom:updated", "published", "updated"])),
            })
        return items

    # RSS 2.0 与 RDF 的 item 都在根节点或 channel 下
    nodes = root.findall(".//item")
    for node in nodes:
        items.append({
            "title": first_text(node, ["title"]),
            "link": first_text(node, ["link"]) or (node.find("link").get("href") if node.find("link") is not None and node.find("link").get("href") else ""),
            "summary": first_text(node, ["description", "content:encoded", "dc:description"]),
            "published": first_text(node, ["pubDate", "dc:date", "published", "updated"]),
        })
    return items


def attribute_aggregator_items(items, tier_map):
    """聚合器条目的标题形如「正文 - 原始媒体」。把原始媒体提出来作为署名。

    聚合器本身不算独立信源：条目仍标记为经聚合器发现（tier 至少为 C），
    但若原始媒体在已登记的权威名单内，允许沿用该媒体的等级，
    以免把路透/新华社等的报道误降为低可信。
    """
    for it in items:
        m = re.match(r"^(.*?)\s+[-–—]\s+([^-–—]{2,40})$", it["title"])
        if not (m and len(m.group(1).strip()) >= 6):
            continue
        it["title"] = m.group(1).strip()
        publisher = m.group(2).strip()
        it["publisher"] = publisher
        it["source_name"] = publisher
        it["discovered_via"] = "Google 新闻"
        known_tier = tier_map.get(publisher)
        # 未登记的媒体一律按 C 处理，避免转载内容冒充实名信源
        it["tier"] = known_tier or "C"
        it["tier_from_registry"] = bool(known_tier)
    return items



def fetch_astock(source):
    """astock 新闻接口：POST {api} 带 {func, params}，返回 JSON。

    接口由 astock 站的 /astock/api/call 提供（财联社电报、东财全球资讯、
    华尔街见闻 7×24）。返回结构与 RSS 条目对齐，交给上层统一去重聚类。
    """
    payload = json.dumps({
        "func": source["func"],
        "params": source.get("params") or {},
    }, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        source.get("api") or "https://yyyyyyyy.cloud/astock/api/call",
        data=payload,
        headers={
            "User-Agent": UA,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def parse_astock(payload, source):
    """把 astock 接口响应转成 collect_source 需要的条目形状。"""
    if not isinstance(payload, dict) or not payload.get("ok"):
        raise ValueError(f"astock 接口返回异常: {str(payload)[:120]}")
    data = payload.get("data")
    if isinstance(data, dict):
        rows = data.get("rows") or []
        if rows and isinstance(rows[0], dict) and "columns" in data:
            cols = data["columns"]
            rows = [dict(zip(cols, r)) if isinstance(r, list) else r for r in rows]
    elif isinstance(data, list):
        rows = data
    else:
        rows = []

    tz = ZoneInfo("Asia/Shanghai")
    entries = []
    for row in rows[:int(source.get("max_items") or 40)]:
        if not isinstance(row, dict):
            continue
        title = (row.get("title") or "").strip()
        summary = (row.get("summary") or row.get("content") or row.get("description") or "").strip()
        raw_time = (row.get("time") or row.get("published") or "").strip()
        published = None
        if raw_time:
            for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
                try:
                    published = datetime.strptime(raw_time, fmt).replace(tzinfo=tz).isoformat()
                    break
                except ValueError:
                    continue
            if published is None:
                dt = parse_date(raw_time)
                published = dt.isoformat() if dt else None
        link = (row.get("url") or "").strip()
        if not link:
            # 接口只给标题/时间、不给逐条链接；用稳定碎片保证同源多条不互相吞掉，
            # 点击仍落到该媒体的电报/资讯列表页。
            base = (source.get("link") or source["url"]).split("#")[0]
            frag = hashlib.md5(f"{title}|{raw_time}".encode("utf-8")).hexdigest()[:10]
            link = f"{base}#{frag}"
        entries.append({
            "title": title,
            "link": link,
            "summary": summary,
            "published": published,
        })
    return entries


def collect_source(source, since, stats, retries=3):
    """抓取单个源。瞬时网络错误重试两次，仍失败才记为失败。"""
    last = None
    for attempt in range(retries + 1):
        try:
            if source.get("type") == "astock":
                raw = fetch_astock(source)
                entries = parse_astock(raw, source)
            else:
                raw = fetch(source["url"])
                entries = parse_feed(raw, source)
            break
        except Exception as exc:
            last = exc
            if attempt < retries:
                time.sleep(0.6 * (attempt + 1))
    else:
        stats["failures"].append({
            "id": source["id"], "name": source["name"],
            "error": f"{type(last).__name__}: {last}"[:200],
        })
        return []


    out, seen_links = [], set()
    for e in entries:
        title = clean_title(e.get("title", ""))
        link = (e.get("link") or "").strip()
        if not title or len(title) < 6 or not link:
            continue
        if link in seen_links:
            continue
        dt = parse_date(e.get("published"))
        # 无日期的条目保留但标记 unknown，交由上层判断（多数源都会给日期）
        if dt is not None and dt < since:
            continue
        summary = strip_tags(e.get("summary", ""))
        if len(summary) > 600:
            summary = summary[:600].rstrip() + "…"
        seen_links.add(link)
        out.append({
            "title": title,
            "link": link,
            "summary": summary,
            "published_utc": dt.isoformat() if dt else None,
            "source_id": source["id"],
            "source_name": source["name"],
            "tier": source["tier"],
            "lang": source["lang"],
            "section": source["section"],
            "aggregator": bool(source.get("aggregator", False)),
        })

    if source.get("aggregator"):
        out = attribute_aggregator_items(out, TIER_MAP)

    if source["section"] == "science":
        kept = [it for it in out if science_relevant(it)]
        stats.setdefault("filtered", {})[source["id"]] = len(out) - len(kept)
        out = kept

    stats["ok"].append({"id": source["id"], "name": source["name"], "count": len(out)})
    return out


# --------------------------------------------------------------------------
# 去重与事件合并
# --------------------------------------------------------------------------
STOPWORDS = set("""
a an the and or but of in on at to for from with by as is are was were be been being
this that these those it its he she they them his her their we our you your i
says say said new will would could should may might can has have had do does did
after before over under about into than then so if not no who what when where why how
amid ahead against between during without within near across via
""".split())

CJK_STOP = set("的了和与及在对于从将为是把被等这那有也都很个上中下年月日时")

# 跨语言实体别名：中文报道与英文报道若指向同一主体，靠别名映射到同一 token，
# 才能在中英标题之间做合并。只登记高频且指代明确的机构/人物/产品。
# 强实体：人物、机构、产品。跨语言报道只要命中两个以上，基本可判定为同一事件。
STRONG_ENTITIES = {
    "马斯克": "musk",
    "扎克伯格": "zuckerberg", "黄仁勋": "jensenhuang", "奥特曼": "altman", "盖茨": "gates",
    "英伟达": "nvidia", "微软": "microsoft", "苹果": "apple", "谷歌": "google", "亚马逊": "amazon",
    "特斯拉": "tesla", "太空探索": "spacex", "星舰": "starship", "星链": "starlink",
    "天舞": "skydance", "派拉蒙": "paramount", "华纳兄弟": "warnerbros", "网飞": "netflix",
    "脸书": "meta", "元宇宙": "meta", "字节跳动": "bytedance", "腾讯": "tencent", "阿里": "alibaba",
    "百度": "baidu", "华为": "huawei", "小米": "xiaomi", "比亚迪": "byd", "宁德时代": "catl",
    "三星": "samsung", "台积电": "tsmc", "海力士": "skhynix", "阿斯麦": "asml",
    "欧盟": "eu", "美联储": "fed", "欧洲央行": "ecb", "日本央行": "boj", "中国人民银行": "pboc",
    "国际刑事法院": "icc", "联合国": "un", "世卫组织": "who", "世界卫生组织": "who",
    "萨哈罗夫": "sakharov", "诺贝尔": "nobel", "奥斯卡": "oscars",
    "Anthropic": "anthropic", "OpenAI": "openai", "Canva": "canva", "SpaceX": "spacex",
    "Skydance": "skydance", "Meta": "meta", "Nvidia": "nvidia", "Apple": "apple",
    "Google": "google", "Microsoft": "microsoft", "Amazon": "amazon", "Tesla": "tesla",
    "Musk": "musk", "Trump": "trump", "Zuckerberg": "zuckerberg", "Altman": "altman",
    "Starlink": "starlink", "Starship": "starship", "Paramount": "paramount",
    "Netflix": "netflix", "TikTok": "tiktok", "ByteDance": "bytedance", "Alibaba": "alibaba",
    "Tencent": "tencent", "Huawei": "huawei", "Xiaomi": "xiaomi", "Samsung": "samsung",
    "TSMC": "tsmc", "ASML": "asml", "SK Hynix": "skhynix", "BYD": "byd",
    "Federal Reserve": "fed", "European Central Bank": "ecb", "Bank of Japan": "boj",
    "European Union": "eu", "International Criminal Court": "icc", "Nobel": "nobel",
    "Tibet": "tibet", "Ukraine": "ukraine", "Russia": "russia", "Gaza": "gaza",
    "Israel": "israel", "Serbia": "serbia", "BBC": "bbc", "ChatGPT": "chatgpt",
    "Gemini": "gemini", "Grok": "grok", "Claude": "claude", "DeepSeek": "deepseek",
    "西藏": "tibet", "那曲": "nagqu", "格陵兰": "greenland", "加沙": "gaza", "伊朗": "iran",
    "地震": "earthquake", "Earthquake": "earthquake", "地震带": "earthquake",
    "台风": "typhoon", "日本": "japan", "印度": "india", "法国": "france", "德国": "germany",
    "澳大利亚": "australia", "加拿大": "canada", "塞尔维亚": "serbia", "厄瓜多尔": "ecuador",
    "突尼斯": "tunisia", "新西兰": "newzealand", "巴西": "brazil", "阿根廷": "argentina",
}

ENTITY_ALIASES = {
    "马斯克": "musk", "特朗普": "trump", "拜登": "biden", "普京": "putin", "泽连斯基": "zelensky",
    "扎克伯格": "zuckerberg", "黄仁勋": "jensenhuang", "奥特曼": "altman", "盖茨": "gates",
    "英伟达": "nvidia", "微软": "microsoft", "苹果": "apple", "谷歌": "google", "亚马逊": "amazon",
    "特斯拉": "tesla", "太空探索": "spacex", "星舰": "starship", "星链": "starlink",
    "天舞": "skydance", "派拉蒙": "paramount", "华纳兄弟": "warnerbros", "网飞": "netflix",
    "脸书": "meta", "元宇宙": "meta", "字节跳动": "bytedance", "腾讯": "tencent", "阿里": "alibaba",
    "百度": "baidu", "华为": "huawei", "小米": "xiaomi", "比亚迪": "byd", "宁德时代": "catl",
    "三星": "samsung", "台积电": "tsmc", "海力士": "skhynix", "阿斯麦": "asml",
    "欧盟": "eu", "美联储": "fed", "欧洲央行": "ecb", "日本央行": "boj", "中国人民银行": "pboc",
    "央行": "pboc", "国际刑事法院": "icc", "联合国": "un", "世卫组织": "who", "世界卫生组织": "who",
    "西藏": "tibet", "那曲": "nagqu", "巴青": "baqing", "地震": "earthquake",
    "乌克兰": "ukraine", "俄罗斯": "russia", "以色列": "israel", "加沙": "gaza", "伊朗": "iran",
    "塞尔维亚": "serbia", "法国": "france", "德国": "germany", "英国": "uk", "日本": "japan",
    "印度": "india", "澳大利亚": "australia", "加拿大": "canada", "中国": "china", "美国": "usa",
    "人工智能": "ai", "大模型": "llm", "智能体": "agent", "芯片": "chip", "半导体": "semiconductor",
    "通胀": "inflation", "加息": "ratehike", "降息": "ratecut", "股价": "shares", "上市": "ipo",
    "收益": "earnings", "财报": "earnings", "疫苗": "vaccine", "临床": "trial", "癌症": "cancer",
    "帕金森": "parkinson", "气候变化": "climate", "诺贝尔": "nobel", "奥运会": "olympics",
    "世界杯": "worldcup", "足球": "football", "篮球": "basketball",
}


def tokens(text):
    text = unicodedata.normalize("NFKC", text).lower()
    latin = re.findall(r"[a-z0-9]+", text)
    latin = [w for w in latin if w not in STOPWORDS and len(w) > 1]
    cjk_chars = re.findall(r"[\u4e00-\u9fff]", text)
    cjk_bigrams = ["".join(cjk_chars[i:i + 2]) for i in range(len(cjk_chars) - 1)]
    cjk_bigrams = [b for b in cjk_bigrams if not (b[0] in CJK_STOP and b[1] in CJK_STOP)]
    aliases = {ENTITY_ALIASES[w] for w in ENTITY_ALIASES if w in text}
    return set(latin) | set(cjk_bigrams) | aliases


def strong_entities(text):
    """标题里命中的强实体（人物/机构/产品），用于跨语言判定同一事件。"""
    raw = unicodedata.normalize("NFKC", text)
    low = raw.lower()
    hits = set()
    for alias, canon in STRONG_ENTITIES.items():
        if alias.isascii():
            if re.search(r"\b" + re.escape(alias.lower()) + r"\b", low):
                hits.add(canon)
        elif alias in raw:
            hits.add(canon)
    return hits


def jaccard(a, b):
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def similarity(a, b):
    """标题相似度：词集合 Jaccard 与序列相似度取加权，兼顾中英文。"""
    ta, tb = tokens(a), tokens(b)
    j = jaccard(ta, tb)
    s = SequenceMatcher(None, a.lower(), b.lower()).ratio()
    return max(j, 0.55 * j + 0.45 * s)


MERGE_THRESHOLD = 0.52
MAX_PER_PUBLISHER = 8   # 单家媒体在每个板块最多保留的事件数

# 用于修正「政策/消费类稿件被科技频道带走」的窄规则
POLICY_WORDS = re.compile(
    "国补|补贴|以旧换新|政策|意见|通知|规划|部署|座谈会|招聘|秋招|消费市场|销售额|"
    "促消费|惠民|民生|医保|养老|教育")
STRONG_TECH_WORDS = re.compile(
    "AI|人工智能|大模型|模型|芯片|算力|智能体|开源|机器人|手机|笔电|电脑|"
    "软件|操作系统|显卡|处理器|算法|数据中心")

# 题材纠偏只看明确的频道路径与产品名，不做通用语义猜测。
SPORT_PATH_SEGMENTS = {
    "sport", "sports", "football", "soccer", "cricket", "tennis", "rugby",
    "basketball", "baseball", "hockey", "golf", "athletics", "motorsport",
    "boxing", "mma", "nfl", "nba", "mlb", "nhl", "olympics",
}
POLITICS_WORDS = re.compile(
    r"sanction|war\b|warfare|diplomac|invasion|military|conflict|boycott|"
    r"regulat|legislat|\bban(?:s|ned)?\b|policy|election|"
    r"制裁|战争|军事|冲突|外交|谈判|监管|政策|禁令|抵制|选举")
DEVICE_WORDS = re.compile(
    r"(?<![A-Za-z])(?:iMac|MacBook(?:\s+(?:Pro|Air))?|Mac\s+(?:mini|Studio|Pro)|"
    r"iPhone|iPad|Apple\s+Watch|AirPods|Vision\s+Pro)(?![A-Za-z])",
    re.I)
LAUNCH_WORDS = re.compile(
    r"\b(?:launch(?:es|ed)?|unveil(?:s|ed)?|refresh(?:es|ed)?|"
    r"update(?:s|d)?|release(?:s|d)?)\b|发布|推出|更新|上市",
    re.I)
FINANCE_WORDS = re.compile(
    r"earnings?|revenue|sales?|share\s+price|stock|shares|market|forecast|guidance|"
    r"quarterly|results?\b|财报|营收|销量|股价|业绩|市场|季度",
    re.I)


def _path_segments(link):
    try:
        path = urllib.parse.urlsplit(str(link or "")).path
    except ValueError:
        return set()
    return {part.lower() for part in path.split("/") if part}


def _sports_channel(members):
    return any(SPORT_PATH_SEGMENTS & _path_segments(m.get("link")) for m in members)


def _correct_world_topic(section, primary, members):
    """只回退 world 的明确错分；证据不足时保留原投票结果。"""
    if section != "world":
        return section
    titles = [primary.get("title") or ""] + [m.get("title") or "" for m in members]
    if _sports_channel(members) and not any(POLITICS_WORDS.search(t) for t in titles):
        return "culture"
    title = primary.get("title") or ""
    if (DEVICE_WORDS.search(title) and LAUNCH_WORDS.search(title)
            and not FINANCE_WORDS.search(title)
            and not any(POLITICS_WORDS.search(t) for t in titles)):
        return "tech"
    return section


def event_key(ev):
    raw = ev["title"].strip().lower() + "|" + (ev["published_utc"] or "")[:10]
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]


# 跨语言合并还需要「主题词」重合，仅有相同实体不足以判定同一事件：
# 同一个人物/公司在同一天可能出现在多条不同新闻里。
TOPIC_ALIASES = {
    "earthquake": ["地震", "earthquake", "quake", "aftershock", "余震"],
    "typhoon": ["台风", "typhoon", "storm", "飓风", "hurricane", "cyclone"],
    "flood": ["洪水", "暴雨", "flood", "flooding", "rainstorm"],
    "fire": ["火灾", "起火", "fire", "blaze"],
    "crash": ["坠机", "空难", "crash", "plane crash", "derail", "脱轨"],
    "vaccine": ["疫苗", "vaccine", "jab", "inoculation"],
    "virus": ["病毒", "virus", "infection", "outbreak", "疫情", "感染"],
    "cancer": ["癌", "cancer", "tumor", "tumour", "肿瘤", "白血病", "leukemia"],
    "drug": ["药物", "新药", "drug", "therapy", "疗法", "treatment"],
    "trial": ["临床试验", "clinical trial", "试验", "phase 3", "iii期"],
    "shares": ["股价", "股票", "shares", "stock", "share price", "股价大跌", "股价下挫"],
    "ipo": ["上市", "ipo", "首发", "招股"],
    "earnings": ["财报", "业绩", "earnings", "revenue", "营收", "quarterly results"],
    "merger": ["收购", "合并", "merger", "acquisition", "acquire", "takeover"],
    "layoffs": ["裁员", "layoff", "job cuts", "裁减"],
    "rates": ["加息", "降息", "利率", "interest rate", "rate hike", "rate cut", "央行"],
    "inflation": ["通胀", "inflation", "cpi", "物价"],
    "sanctions": ["制裁", "sanctions", "sanction"],
    "election": ["选举", "大选", "election", "vote", "投票", "poll"],
    "protest": ["抗议", "示威", "protest", "rally", "游行"],
    "war": ["战争", "冲突", "war", "strike", "空袭", "导弹", "missile", "无人机", "drone"],
    "ceasefire": ["停火", "ceasefire", "peace talks", "和谈", "谈判"],
    "court": ["法院", "判决", "诉讼", "court", "lawsuit", "judge", "verdict", "起诉"],
    "ai": ["人工智能", "ai", "大模型", "model", "chatbot", "智能体", "agent"],
    "chip": ["芯片", "chip", "semiconductor", "半导体", "gpu", "存储"],
    "robot": ["机器人", "robot", "robotics", "humanoid", "具身智能"],
    "ev": ["电动车", "电动汽车", "electric vehicle", "ev", "特斯拉", "续航"],
    "satellite": ["卫星", "satellite", "starlink", "星链", "spacecraft", "飞船"],
    "space": ["航天", "太空", "space", "rocket", "火箭", "nasa", "发射"],
    "climate": ["气候", "climate", "warming", "碳排放", "emissions"],
    "energy": ["石油", "原油", "oil", "gas", "天然气", "能源", "energy"],
    "trade": ["贸易", "关税", "trade", "tariff", "export", "进口"],
    "immigration": ["移民", "immigration", "migrant", "边境", "border"],
    "health": ["健康", "医疗", "health", "hospital", "医院", "nhs", "patient", "患者"],
}


def topics(text):
    raw = unicodedata.normalize("NFKC", text or "")
    low = raw.lower()
    hits = set()
    for canon, words in TOPIC_ALIASES.items():
        for w in words:
            if w.isascii():
                if re.search(r"\b" + re.escape(w) + r"\b", low):
                    hits.add(canon)
                    break
            elif w in raw:
                hits.add(canon)
                break
    return hits


def has_cjk(text):
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


# 跨语言合并不适用于商业/科技类话题：同一家公司一天内可能同时出现在
# IPO、融资、慈善、产品发布等多条不同新闻里，按实体合并会造成串稿。
CROSSLANG_TOPICS = {
    "earthquake", "typhoon", "flood", "fire", "crash", "war", "ceasefire",
    "protest", "election", "sanctions", "virus", "court", "trade", "immigration",
}


def _entity_match(a, b, sim):
    """跨语言场景下，靠强实体判定同一事件。

    同语言（同为中文或同为英文）时标题可以直接做词面比较，实体规则会把
    「都提到马斯克」的两条不同新闻误并，因此只在语言不同时启用。
    """
    if has_cjk(a) == has_cjk(b):
        return False
    shared = strong_entities(a) & strong_entities(b)
    # 跨语言时词面相似度天然很低，主要看实体：两个以上直接合并；
    # 单个实体要求双方都只提到它，避免把同一人物的不同新闻并在一起。
    if not shared:
        return False
    shared_topics = topics(a) & topics(b) & CROSSLANG_TOPICS
    if not shared_topics:
        return False
    if len(shared) >= 2 or len(strong_entities(a) | strong_entities(b)) == 1:
        return True
    return False


def norm_title(t):
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (t or "").lower())


class KeyRegistry:
    """标题 → 事件 key 的持久映射。

    key 若只由「当前主标题」哈希得到，聚类每次微调都会让 key 变化，
    上一场的写作稿就挂不上了。这里记录每条出现过的标题对应的 key，
    同一事件只要还有任一标题在，key 就保持不变。
    """

    def __init__(self, path):
        self.path = path
        self.map = {}
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    self.map = json.load(f).get("titles", {})
            except Exception:
                self.map = {}

    def key_for(self, titles):
        for t in titles:
            k = self.map.get(norm_title(t))
            if k:
                return k
        raw = (titles[0] if titles else "") + "|" + datetime.now(timezone.utc).strftime("%Y-%m-%d")
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]

    def remember(self, titles, key):
        for t in titles:
            nt = norm_title(t)
            if nt:
                self.map.setdefault(nt, key)

    def save(self):
        if not self.path:
            return
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump({"updated_utc": datetime.now(timezone.utc).isoformat(),
                       "titles": self.map}, f, ensure_ascii=False)


def choose_primary(members):
    """在事件簇内挑一条最能代表共识的标题（medoid）。

    只按时间取最早会出现「某国机构发布的一条具体进展」代表整个事件的情况。
    这里取与其他成员平均相似度最高者；同分时优先 A 级、再取更早发布。
    """
    if len(members) == 1:
        return members[0]
    best, best_score = None, -1.0
    for m in members:
        others = [x for x in members if x is not m]
        score = sum(similarity(m["title"], o["title"]) for o in others) / len(others)
        score += 0.05 if m["tier"] == "A" else 0
        if score > best_score:
            best, best_score = m, score
    return best


# 官方发布/期刊原文的痕迹：出现这些表述时，单一来源也可视为可核验的一手信息
OFFICIAL_HINTS = re.compile(
    r"据(?:中国)?(?:应急管理部|生态环境部|自然资源部|国家统计局|财政部|教育部|工信部|"
    r"住房城乡建设部|央行|中国人民银行|国家外汇管理局|最高法|最高检|中国地震局|"
    r"国家卫健委|商务部|外交部|国防部|公安部|海关总署|税务总局|民航局|中国气象局)"
    r"|通报|公告|新闻发言人|官网消息|官方消息"
)

JOURNAL_HINTS = re.compile(
    r"\bdoi\b|doi\.org|published (?:in|today in) (?:the journal )?[A-Z]|"
    r"in the journal [A-Z]|《[^》]{2,20}》|期刊|论文|同行评审|preprint|arXiv",
    re.I,
)


def evidence_of(ev, institutional_names):
    """给事件标注证据等级，避免把所有单来源都笼统写成「未被印证」。

    multi     多家独立媒体分别报道
    primary   单一来源，但为一手发布（机构官网）或可回溯到论文原文
    single    单一媒体报道，未有独立印证
    """
    if ev["source_count"] >= 2:
        return "multi"
    names = {s["name"] for s in ev["sources"]}
    if names & institutional_names:
        return "primary"
    hay = ev.get("summary") or ""
    if OFFICIAL_HINTS.search(hay) or JOURNAL_HINTS.search(hay):
        return "primary"
    return "single"


def _pick_summary(primary, members):
    own = (primary.get("summary") or "").strip()
    if len(own) >= 60:
        return own
    # 主条导语太短时，在同标题高度相似（>=0.6）的成员里找最详细的一条
    best, best_len = own, len(own)
    for m in members:
        if m is primary:
            continue
        if similarity(m["title"], primary["title"]) < 0.6:
            continue
        text = (m.get("summary") or "").strip()
        if len(text) > best_len:
            best, best_len = text, len(text)
    return best


def _prepare(item):
    title = item["title"]
    return {
        "item": item,
        "tok": tokens(title),
        "ent": strong_entities(title),
        "top": topics(title),
        "cjk": has_cjk(title),
    }


def _containment(a, b):
    """短标题是否基本被长标题包含。

    同一事件常出现「一句话标题」与「带前缀的完整标题」两种写法，
    例如「Meta rekindles AI spending fears」与
    「Nasdaq tumbles while Treasuries soar as Meta rekindles AI spending fears」。
    词集合包含率能识别这类情况，而 Jaccard 会被长度差拉低。
    """
    small, large = (a, b) if len(a) <= len(b) else (b, a)
    if not small:
        return 0.0
    return len(small & large) / len(small)


def _sim_prepared(a, b):
    """带预计算特征的相似度：先算廉价的词集合相似度，
    仅在中段区间才调用较贵的序列比较。"""
    j = jaccard(a["tok"], b["tok"])
    if j >= MERGE_THRESHOLD:
        return j
    if j == 0:
        return 0.0
    # 中英标题词面不可比，序列比较没有意义
    if a["cjk"] != b["cjk"]:
        return j
    seq = SequenceMatcher(None, a["item"]["title"].lower(), b["item"]["title"].lower()).ratio()
    return max(j, 0.55 * j + 0.45 * seq)


def _entity_match_prepared(a, b):
    if a["cjk"] == b["cjk"]:
        return False
    shared = a["ent"] & b["ent"]
    if not shared:
        return False
    if not (a["top"] & b["top"] & CROSSLANG_TOPICS):
        return False
    return len(shared) >= 2 or len(a["ent"] | b["ent"]) == 1


def merge_events(items, registry=None):
    """把同一事件的多家报道聚成一个事件簇。

    判定依据（满足其一即合并，阈值偏保守，宁可漏并不错并）：
      1) 标题相似度 >= MERGE_THRESHOLD
      2) 共享 >=3 个显著实体词，且相似度 >= 0.34
      3) 跨语种：共享强实体 + 主题词（见 _entity_match_prepared）

    聚类用倒排索引做候选筛选：只有共享至少一个词的簇才可能匹配，
    避免上千条稿件两两比较（实测将 68 秒降到数秒）。候选按簇序号升序尝试，
    与「逐簇顺序匹配」的结果保持一致。
    """
    prepared = [_prepare(it) for it in items]
    prepared.sort(key=lambda p: p["item"].get("published_utc") or "")

    clusters = []          # [{"members": [prepared...]}]
    postings = {}          # token -> [cluster_id]
    MAX_POSTINGS = 40      # 过热的词（如 "特朗普"）不作为候选入口

    for p in prepared:
        cand = set()
        for t in p["tok"]:
            ids = postings.get(t)
            if ids and len(ids) <= MAX_POSTINGS:
                cand.update(ids)
        placed = False
        for cid in sorted(cand):
            for m in clusters[cid]["members"]:
                sim = _sim_prepared(p, m)
                shared_tok = p["tok"] & m["tok"]
                shared = len(shared_tok)
                if (sim >= MERGE_THRESHOLD
                        or (shared >= 3 and sim >= 0.34)
                        or (shared >= 3 and _containment(p["tok"], m["tok"]) >= 0.8)
                        or _entity_match_prepared(p, m)):
                    clusters[cid]["members"].append(p)
                    placed = True
                    break
            if placed:
                break
        if not placed:
            cid = len(clusters)
            clusters.append({"members": [p]})
            for t in p["tok"]:
                postings.setdefault(t, []).append(cid)

    events = []
    for cluster in clusters:
        members = [p["item"] for p in cluster["members"]]
        members.sort(key=lambda x: (x["tier"] != "A", x.get("published_utc") or "9999"))
        primary = choose_primary(members)
        # 同一事件被不同板块的信源同时报道时，按多数决选板块，平票按新闻属性优先，
        # 避免「地震」这类硬新闻因为中文源挂在社会频道而被降格到社会版。
        publishers = {}
        for m in members:
            publishers.setdefault(m["section"], set()).add(m["source_name"])
        trusted = {}
        for m in members:
            if m["tier"] == "A":
                trusted.setdefault(m["section"], set()).add(m["source_name"])
        priority = {"world": 0, "business": 1, "tech": 2, "science": 3, "society": 4}
        ranking = sorted(
            publishers.items(),
            key=lambda kv: (-len(trusted.get(kv[0], ())), -len(kv[1]), priority.get(kv[0], 9)),
        )
        # 若两条板块票数只差 1，仍按硬新闻优先：重大时政不应因为
        # FT/CNBC 等财经频道也转载就被归到「经济与市场」。
        if len(ranking) > 1:
            top, second = ranking[0], ranking[1]
            if (len(trusted.get(top[0], ())) - len(trusted.get(second[0], ())) <= 1
                    and len(top[1]) - len(second[1]) <= 1):
                section = min(top[0], second[0], key=lambda x: priority.get(x, 9))
            else:
                section = top[0]
        else:
            section = ranking[0][0]

        # 频道≠题材：IT之家 等科技垂媒也会转消费与政策稿，按信源频道投票时
        # 会把「家电国补」这类政策新闻误判成科技新闻。这里只做一次窄修正：
        # 标题是政策/消费语义、且不含明确技术词时，从科技改回社会或财经。
        if section == "tech" and POLICY_WORDS.search(primary["title"]) \
                and not STRONG_TECH_WORDS.search(primary["title"]):
            for alt in ("society", "business"):
                if alt in publishers:
                    section = alt
                    break
        section = _correct_world_topic(section, primary, members)

        sources, seen = [], set()
        for m in members:
            if m["source_name"] in seen:
                continue
            seen.add(m["source_name"])
            sources.append({"name": m["source_name"], "url": m["link"], "tier": m["tier"]})
        times = [m["published_utc"] for m in members if m.get("published_utc")]
        ev = {
            "title": primary["title"],
            "section": section,
            "summary": _pick_summary(primary, members),
            "published_utc": min(times) if times else None,
            "latest_utc": max(times) if times else None,
            "source_count": len(sources),
            "sources": sources,
            "tiers": sorted({m["tier"] for m in members}),
            "langs": sorted({m["lang"] for m in members}),
            "has_primary_wire": any(m["tier"] == "A" for m in members),
            "alt_titles": [m["title"] for m in members[1:5]],
            "all_titles": list(dict.fromkeys(m["title"] for m in members)),
        }
        ev["evidence"] = evidence_of(ev, INSTITUTIONAL)
        titles = [ev["title"]] + ev.get("all_titles", [])
        if registry is not None:
            ev["key"] = registry.key_for(titles)
            registry.remember(titles, ev["key"])
        else:
            ev["key"] = event_key(ev)
        events.append(ev)
    return events


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=float, default=12, help="回溯时间窗口（小时）")
    ap.add_argument("--out", default=os.path.join(ROOT_DIR, "data", "latest.json"))
    ap.add_argument("--config", default=CONFIG_PATH)
    ap.add_argument("--store", default=os.path.join(ROOT_DIR, "data", "store.json"))
    ap.add_argument("--no-store", action="store_true", help="不使用本地事件库")
    ap.add_argument("--keys", default=os.path.join(ROOT_DIR, "data", "keys.json"))
    ap.add_argument("--keep-summaries", default=os.path.join(ROOT_DIR, "data", "summaries.json"),
                    help="已有写作稿的事件必须保留在输出里，避免重跑后无法重挂")
    args = ap.parse_args()

    with open(args.config, encoding="utf-8") as f:
        config = json.load(f)

    TIER_MAP.clear()
    for src in config["sources"]:
        if not src.get("aggregator"):
            TIER_MAP[src["name"]] = src["tier"]
    # 聚合器里常见但未单独订阅的权威媒体
    TIER_MAP.update({
        "Reuters": "A", "路透社": "A", "Associated Press": "A", "AP News": "A", "美联社": "A",
        "新华社": "A", "Xinhua": "A", "央视新闻": "A", "人民日报": "A", "澎湃新闻": "A",
        "财新网": "A", "第一财经": "A", "界面新闻": "B", "华尔街见闻": "B",
        "The Washington Post": "A", "华盛顿邮报": "A", "CNN": "A", "CNBC": "A",
        "Bloomberg": "A", "彭博": "A", "Nikkei": "A", "日经": "A", "共同社": "A",
        "Kyodo News": "A", "The Associated Press": "A", "AFP": "A", "法新社": "A",
        "Sky News": "A", "CBS News": "A", "ABC News": "A", "NBC News": "A",
        "Politico": "A", "Axios": "B", "The Information": "B", "The Verge": "B",
        "科技日报": "A", "中国日报": "A", "环球时报": "B", "观察者网": "B",
    })

    now = datetime.now(timezone.utc)
    since = now - timedelta(hours=args.hours)
    stats = {"ok": [], "failures": []}
    raw_items = []

    # 抓取调度：不同站点并行，同一站点串行。
    # 直接把并发开到 10 会被站点限流（实测一次跑出 82 个失败）；
    # 按域名加锁后既不会对单一站点突发请求，又能把总耗时压下来。
    domain_locks = {}
    lock_guard = threading.Lock()

    def lock_for(url):
        host = urllib.parse.urlparse(url).netloc
        with lock_guard:
            if host not in domain_locks:
                domain_locks[host] = threading.Lock()
            return domain_locks[host]

    def fetch_one(src):
        with lock_for(src.get("api") or src["url"]):
            return collect_source(src, since, stats)

    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(fetch_one, src) for src in config["sources"]]
        for fut in as_completed(futures):
            try:
                raw_items.extend(fut.result())
            except Exception as exc:
                stats["failures"].append({"id": "unknown", "name": "unknown",
                                          "error": f"{type(exc).__name__}: {exc}"[:200]})

    # 去重键 = URL + 标题。只按 URL 去重会误删：实测 FT 等站点存在
    # 两篇不同文章共用同一链接（或链接被复用）的情况，按 URL 合并会让
    # 已写稿的新闻凭空消失。同一篇的重复推送仍会被这条规则合并。
    def dedupe_key(it):
        return (it["link"].split("?")[0] + "|"
                + re.sub(r"\s+", "", it.get("title") or "").lower())

    from_store = 0
    if not args.no_store:
        stored = load_store(args.store)
        known = {dedupe_key(it) for it in raw_items}
        extra = [it for it in stored if dedupe_key(it) not in known]
        # 库里补回来的条目只在窗口内参与
        extra = [it for it in extra
                 if (parse_date(it.get("published_utc") or "") or since) >= since]
        from_store = len(extra)
        raw_items = raw_items + extra
        save_store(args.store, raw_items)

    uniq, seen = [], set()
    for it in raw_items:
        key = dedupe_key(it)
        if key in seen:
            continue
        seen.add(key)
        uniq.append(it)

    def norm_t(t):
        return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", (t or "").lower())

    keep_titles, keep_keys = set(), set()
    if args.keep_summaries and os.path.exists(args.keep_summaries):
        try:
            with open(args.keep_summaries, encoding="utf-8") as f:
                book = json.load(f)
            for item in book.get("entries") or []:
                if item.get("key"):
                    keep_keys.add(item["key"])
                # 原文标题必存；中文标题在同一事件里也能对上
                for t in (item.get("title"), item.get("cn_title")):
                    if t:
                        keep_titles.add(norm_t(t))
        except Exception:
            keep_titles, keep_keys = set(), set()

    def is_pinned(ev):
        """已有写作稿的事件必须留在输出里，否则重跑后无法重挂。
        聚类微调会让标题或 key 变化，因此 key、精确标题、模糊标题三路都要试。"""
        if ev["key"] in keep_keys:
            return True
        titles = [ev["title"]] + ev.get("all_titles", [])
        if any(norm_t(t) in keep_titles for t in titles):
            return True
        # 模糊兜底：取前 20 个字做前缀比较，能覆盖标题被裁剪或改写的情况
        for t in titles:
            nt = norm_t(t)
            if len(nt) < 8:
                continue
            head = nt[:20]
            if any(k.startswith(head) or head.startswith(k[:20]) for k in keep_titles if len(k) >= 8):
                return True
        return False

    if os.environ.get("GNEWS_DEBUG_DUMP"):
        with open(os.environ["GNEWS_DEBUG_DUMP"], "w", encoding="utf-8") as f:
            json.dump(uniq, f, ensure_ascii=False)

    registry = KeyRegistry(args.keys)
    events = merge_events(uniq, registry)
    before = len(events)
    events = [e for e in events if not is_noise(e)]
    dropped = before - len(events)

    # 产业板块再分配：财经里的能源/出行产业新闻归入「能源与出行」，
    # 避免新板块只有 RSS 源的少量稿件，也避免财经被单只个股的产业稿占满。
    ENERGY_TERMS = (
        "锂", "电池", "储能", "光伏", "风电", "氢能", "充电桩", "电动车", "新能源汽车",
        "新能源车", "电网", "电力市场", "油气", "原油", "天然气", "煤炭", "能源",
        "车企", "汽车", "智驾", "自动驾驶", "比亚迪", "宁德时代", "特斯拉",
        "battery", "lithium", "solar", "wind power", "energy storage", "electric vehicle",
        "charging network", "oil price", "crude", "natural gas", "power grid", "automaker",
        "automotive", "car sales", "robotaxi", "ev sales", "refinery",
    )
    for ev in events:
        if ev.get("section") != "business":
            continue
        hay = (ev.get("title", "") + " " + (ev.get("summary") or "")).lower()
        if any(t in hay for t in ENERGY_TERMS):
            ev["section"] = "energy"

    # 排序：要闻优先（多信源 + 有权威源），其次时间新
    def score(ev):
        s = ev["source_count"] * 2
        if ev["has_primary_wire"]:
            s += 3
        if len(ev["langs"]) > 1:
            s += 2
        return s

    for ev in events:
        ev["score"] = score(ev)
    events.sort(key=lambda e: (e["score"], e["latest_utc"] or ""), reverse=True)

    sections = {}
    for sec in config["sections"]:
        sec_events = [e for e in events if e["section"] == sec["key"]]
        sec_events.sort(key=lambda e: (e["score"], e["latest_utc"] or ""), reverse=True)
        # 单家媒体的条数上限：中文大站一天能推几十条短讯，
        # 不设限会让候选池和版面都被它占满，读者看不到其他来源。
        # 已有稿件的事件永不截断，否则下一场无法重挂
        pinned = [ev for ev in sec_events if is_pinned(ev)]
        pinned_ids = {id(ev) for ev in pinned}

        capped, per_pub = [], {}
        for ev in sec_events:
            if id(ev) in pinned_ids:
                continue
            # 多家信源印证的事件不受配额限制：配额只用来压掉同一家媒体的
            # 单来源短讯，不能因为主标题来自某家就丢掉已交叉印证的要闻。
            if ev["source_count"] >= 2:
                capped.append(ev)
                continue
            pub = ev["sources"][0]["name"] if ev["sources"] else "-"
            if per_pub.get(pub, 0) >= MAX_PER_PUBLISHER:
                continue
            per_pub[pub] = per_pub.get(pub, 0) + 1
            capped.append(ev)

        sections[sec["key"]] = {
            "title": sec["title"],
            "lead": sec_events[:3],
            "count": len(sec_events),
            "pinned_count": len(pinned),
            "events": pinned + capped[:max(0, 40 - len(pinned))],
        }

    payload = {
        "generated_utc": now.isoformat(),
        "window_hours": args.hours,
        "window_start_utc": since.isoformat(),
        "raw_item_count": len(raw_items),
        "items_from_store": from_store,
        "unique_item_count": len(uniq),
        "event_count": len(events),
        "events_dropped_as_noise": dropped,
        "sources_ok": len(stats["ok"]),
        "sources_failed": len(stats["failures"]),
        "failures": stats["failures"],
        "sections": sections,
    }

    registry.save()

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(json.dumps({
        "out": args.out,
        "window_hours": args.hours,
        "sources_ok": payload["sources_ok"],
        "sources_failed": payload["sources_failed"],
        "raw_items": payload["raw_item_count"],
        "unique_items": payload["unique_item_count"],
        "events": payload["event_count"],
        "failures": [f["name"] for f in payload["failures"]],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.exit(main())
