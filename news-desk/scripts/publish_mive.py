#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全球新闻 · 发布到 mive.top

把 reports/ 下的网页版同步到服务器，并生成 /global-news/ 首页：
- 最新一期同时写入 latest.html（固定地址，便于收藏）
- 历史各期按日期倒序列出
- 服务器上保留一份持久副本，dist 被前端重新构建后可按需恢复

用法:
    python3 publish_mive.py                 # 生成首页并发布
    python3 publish_mive.py --index-only    # 只重建首页，不上传
    NEWS_NO_PUBLISH=1 python3 pipeline.py finish --edition morning   # 跳过发布

环境变量:
    NEWS_DEPLOY_HOST   默认 vra（~/.ssh/config 里的主机别名）
    NEWS_DEPLOY_DIR    默认 /opt/vibe-research/desktop/dist/global-news
    NEWS_DEPLOY_BACKUP 默认 /opt/vibe-research/global-news
    NEWS_PUBLIC_URL    默认 https://mive.top/global-news/
"""

import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
REPORTS_DIR = os.path.join(ROOT_DIR, "reports")
TZ = ZoneInfo("Asia/Shanghai")

HOST = os.environ.get("NEWS_DEPLOY_HOST", "vra")
REMOTE_DIR = os.environ.get("NEWS_DEPLOY_DIR", "/opt/vibe-research/desktop/dist/global-news")
REMOTE_BACKUP = os.environ.get("NEWS_DEPLOY_BACKUP", "/opt/vibe-research/global-news")
PUBLIC_DIR = os.environ.get("NEWS_PUBLIC_URL", "https://mive.top/global-news/").rstrip("/") + "/"
PUBLIC_URL = PUBLIC_DIR + "latest.html"

WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
NAME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-(morning|evening)\.html$")


def esc(text):
    return html.escape(text or "", quote=True)


def end_sentence(text):
    """收口成一句：已有句末标点就不再叠加。"""
    text = (text or "").strip()
    return text if not text or text[-1] in "。！？.!?" else text + "。"


def page_metadata(title, description, filename, og_type):
    """两类页面共用元信息；PUBLIC_DIR 沿用 NEWS_PUBLIC_URL 的目录语义。"""
    error = "NEWS_PUBLIC_URL must be an absolute HTTP(S) directory URL"
    try:
        base = urllib.parse.urlsplit(PUBLIC_DIR)
        base.port  # Accessing port also validates its syntax and range.
    except ValueError as exc:
        raise ValueError(error) from exc
    if (base.scheme not in ("http", "https") or not base.hostname
            or base.query or base.fragment or "\\" in PUBLIC_DIR
            or any(c.isspace() or ord(c) < 32 for c in PUBLIC_DIR)):
        raise ValueError(error)
    canonical = esc(PUBLIC_DIR + filename)
    title, description = esc(title), esc(description)
    image = "https://mive.top/og-cover.png"
    return f'''<meta name="description" content="{description}">
<link rel="canonical" href="{canonical}">
<meta property="og:type" content="{esc(og_type)}">
<meta property="og:site_name" content="Mive Terminal">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{description}">
<meta property="og:url" content="{canonical}">
<meta property="og:image" content="{image}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{description}">
<meta name="twitter:url" content="{canonical}">
<meta name="twitter:image" content="{image}">'''


def read_report(path):
    """从已生成的网页里取标题与主线，供索引展示。"""
    with open(path, encoding="utf-8") as f:
        doc = f.read()
    title = re.search(r"<title>(.*?)</title>", doc, re.S)
    headline = re.search(r'<p class="headline">(.*?)</p>', doc, re.S)
    generated = re.search(r'<div class="edition">.*?</div>', doc, re.S)
    return {
        "file": os.path.basename(path),
        "title": html.unescape(title.group(1)).strip() if title else os.path.basename(path),
        "headline": html.unescape(re.sub(r"<[^>]+>", "", headline.group(1))).strip() if headline else "",
        "generated": html.unescape(re.sub(r"<[^>]+>", "", generated.group(0))).strip() if generated else "",
    }


def load_reports():
    items = []
    for name in os.listdir(REPORTS_DIR):
        m = NAME_RE.match(name)
        if not m:
            continue
        path = os.path.join(REPORTS_DIR, name)
        rec = read_report(path)
        rec["date"] = m.group(1)
        rec["edition"] = m.group(2)
        rec["mtime"] = os.path.getmtime(path)
        items.append(rec)
    items.sort(key=lambda r: (r["date"], r["edition"] == "evening", r["mtime"]), reverse=True)
    return items


def render_index(reports):
    latest = reports[0] if reports else None
    title = "全球新闻 · 每日简报"
    description = "全球新闻早晚报归档，按日期浏览每日简报与往期报道。"
    if latest:
        description += "最新一期：" + end_sentence(latest["headline"] or latest["title"])
    metadata = page_metadata(title, description, "", "website")
    rows = []
    for i, r in enumerate(reports):
        d = datetime.strptime(r["date"], "%Y-%m-%d")
        ed = "早报" if r["edition"] == "morning" else "晚报"
        badge = '<span class="new">最新</span>' if i == 0 else ""
        rows.append(
            '<li>'
            f'<a href="{esc(r["file"])}">'
            f'<span class="date">{d.month}月{d.day}日</span>'
            f'<span class="ed">{ed}</span>'
            f'<span class="hl">{esc(r["headline"] or r["title"])}{badge}</span>'
            '</a></li>'
        )
    latest_card = ""
    if latest:
        d = datetime.strptime(latest["date"], "%Y-%m-%d")
        ed = "早报" if latest["edition"] == "morning" else "晚报"
        latest_card = (
            '<section class="latest">'
            f'<div class="kicker">最新一期 · {d.month}月{d.day}日 {WEEKDAYS[d.weekday()]} · {ed}</div>'
            f'<a class="card" href="latest.html">'
            f'<h2>{esc(latest["headline"] or latest["title"])}</h2>'
            '<span class="more">阅读全文 ↗</span>'
            '</a></section>'
        )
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
body {{ margin:0; background:var(--paper); color:var(--body); font-family:var(--sans);
  font-size:16px; line-height:1.75; -webkit-font-smoothing:antialiased;
  background-image:radial-gradient(rgba(0,0,0,.018) 1px, transparent 1px);
  background-size:4px 4px; }}
.wrap {{ max-width:860px; margin:0 auto; padding:0 22px; }}
.site-nav {{ display:flex; flex-wrap:wrap; gap:8px 20px; padding:12px 0; border-bottom:1px solid var(--rule); }}
.site-nav a {{ display:inline-flex; align-items:center; min-height:44px; padding:6px 8px;
  font-size:14px; line-height:1.5; color:var(--ink); text-decoration:underline; text-underline-offset:4px; }}
.site-nav a:hover {{ color:var(--accent); }}
.site-nav a:focus-visible {{ outline:3px solid var(--accent); outline-offset:3px; }}
header {{ padding:54px 0 26px; border-bottom:4px double var(--rule); }}
.kicker {{ font-size:11.5px; letter-spacing:.2em; text-transform:uppercase; color:var(--accent); font-weight:600; }}
h1 {{ font-family:var(--serif); font-size:clamp(2rem,6vw,3rem); line-height:1.15; margin:14px 0 8px;
  color:var(--ink); letter-spacing:.01em; }}
.sub {{ color:var(--muted); font-size:13px; }}
.latest {{ padding:38px 0 30px; border-bottom:1px solid var(--rule); }}
.latest .card {{ display:block; background:var(--card); border:1px solid var(--rule);
  border-left:4px solid var(--accent); padding:22px 24px; text-decoration:none; color:var(--ink);
  margin-top:14px; transition:box-shadow .2s, transform .2s; }}
.latest .card:hover {{ box-shadow:0 8px 26px rgba(0,0,0,.06); transform:translateY(-1px); }}
.latest h2 {{ font-family:var(--serif); font-size:clamp(1.2rem,3.2vw,1.55rem);
  line-height:1.55; margin:0 0 10px; font-weight:600; }}
.more {{ font-size:12.5px; color:var(--accent); }}
.list {{ padding:12px 0 40px; }}
.list h3 {{ font-size:12px; letter-spacing:.18em; color:var(--muted); margin:24px 0 8px; font-weight:600; }}
ul {{ list-style:none; margin:0; padding:0; }}
li {{ border-bottom:1px solid var(--rule); }}
li a {{ display:grid; grid-template-columns:86px 52px 1fr; gap:10px; align-items:baseline;
  padding:15px 2px; text-decoration:none; color:var(--body); }}
li a:hover {{ background:rgba(255,90,31,.04); }}
.date {{ font-family:var(--serif); color:var(--ink); font-size:14px; }}
.ed {{ font-size:11.5px; color:var(--muted); letter-spacing:.06em; }}
.hl {{ font-size:14.5px; line-height:1.7; color:#cfd3da; }}
.new {{ display:inline-block; font-size:10px; color:#120a06; background:var(--accent); border-radius:2px;
  padding:0 6px; margin-left:8px; vertical-align:1px; line-height:1.7; }}
footer {{ border-top:1px solid var(--rule); padding:20px 0 44px; font-size:11.5px; color:var(--faint);
  display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; }}
footer a {{ color:var(--accent); text-decoration:underline; text-underline-offset:3px; }}
@media(max-width:640px) {{
  body,div,span,p,li,td,th,a,small,sub,sup,button,time,.new,.kicker,.sub {{ font-size:max(11px,1em) !important; }}
}}

@media(max-width:560px) {{
  header {{ padding:38px 0 22px; }}
  li a {{ grid-template-columns:74px 44px 1fr; }}
  .hl {{ font-size:13.8px; }}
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
<div class="wrap">
  <div class="report-nav"><span><a href="https://mive.top/">← 返回 Mive Terminal 工作台</a><span aria-hidden="true"> · </span><a href="index.html">往期简报</a></span></div>
  <header>
    <div class="kicker">Global News · 每日简报</div>
    <h1>全球新闻</h1>
    <div class="sub">每日 08:00 早报 / 22:00 晚报 · 北京时间 · 自动采集与 AI 编排</div>
  </header>
  {latest_card}
  <div class="list">
    <h3>往期</h3>
    <ul>{''.join(rows)}</ul>
  </div>
  <footer>
    <span>更新于 {datetime.now(TZ).strftime('%Y-%m-%d %H:%M')} 北京时间</span>
    <span><a href="https://mive.top/">Mive Terminal ↗</a> · AI 辅助编排，摘要以原文为准</span>
  </footer>
</div>
</body>
</html>
"""


NEWS_UI_JS = "(function () {\n  // 阅读进度条 + 回到顶部 + 目录高亮。\n  // 2026-10-27 全审修复：① 从内联改成外链（站点 CSP 是 script-src 'self'，内联脚本会被拦下）；\n  // ② 自动识别真实滚动容器——本页正文在内部容器里滚，documentElement.scrollTop 恒为 0，\n  //    旧实现读 documentElement，所以进度条与回到顶部从未生效。\n  function pickScroller() {\n    var best = document.scrollingElement || document.documentElement;\n    var max = best.scrollHeight - best.clientHeight;\n    var els = document.querySelectorAll('body *');\n    for (var i = 0; i < els.length; i++) {\n      var cs = getComputedStyle(els[i]);\n      if (/(auto|scroll)/.test(cs.overflowY)) {\n        var d = els[i].scrollHeight - els[i].clientHeight;\n        if (d > max) { max = d; best = els[i]; }\n      }\n    }\n    return best;\n  }\n  var sc = pickScroller();\n  var bar = document.getElementById('bar');\n  var topBtn = document.getElementById('top');\n  var links = Array.prototype.slice.call(document.querySelectorAll('.tabs a'));\n  var secs = links.map(function (a) { return document.querySelector(a.getAttribute('href')); }).filter(Boolean);\n  function pos() { return sc.scrollTop || window.scrollY || document.documentElement.scrollTop || 0; }\n  function maxPos() { return Math.max(1, sc.scrollHeight - sc.clientHeight); }\n  function onScroll() {\n    var p = pos();\n    if (bar) bar.style.width = (p / maxPos() * 100) + '%';\n    if (topBtn) topBtn.classList.toggle('show', p > 600);\n    var cur = secs[0];\n    for (var i = 0; i < secs.length; i++) { if (secs[i].getBoundingClientRect().top <= 120) cur = secs[i]; }\n    links.forEach(function (a) { a.classList.toggle('active', !!cur && a.getAttribute('href') === '#' + cur.id); });\n  }\n  window.addEventListener('scroll', onScroll, { passive: true });\n  if (sc !== document.documentElement) sc.addEventListener('scroll', onScroll, { passive: true });\n  document.addEventListener('scroll', onScroll, { passive: true });\n  onScroll();\n  if (topBtn) topBtn.addEventListener('click', function () {\n    try { sc.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { sc.scrollTop = 0; }\n    window.scrollTo({ top: 0, behavior: 'smooth' });\n  });\n})();\n"


def run(cmd, check=True):
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if check and proc.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:3])}... 失败: {proc.stderr.strip()[:300]}")
    return proc


def sync(uploads):
    remote = f"{HOST}:{REMOTE_DIR}"
    backup = f"{HOST}:{REMOTE_BACKUP}"
    run(["ssh", "-o", "BatchMode=yes", HOST,
         f"mkdir -p {REMOTE_DIR} {REMOTE_BACKUP}"])
    for dest in (remote, backup):
        run(["rsync", "-az", "-e", "ssh -o BatchMode=yes", *uploads, dest + "/"])


def refresh_sitemap(local):
    """新闻期次变化后重建站点地图；dist 根目录的预压缩件必须一起更新。"""
    root = os.path.dirname(ROOT_DIR)
    script = os.path.join(root, "deploy", "build_sitemap.py")
    if not os.path.exists(script):
        return None
    run([sys.executable, "-B", script, "--root", root])
    dist_root = os.path.dirname(REMOTE_DIR)
    precompress = os.path.join(root, "deploy", "precompress.mjs")
    if local:
        if os.path.exists(precompress):
            run(["node", precompress, dist_root], check=False)
    else:
        sitemap = os.path.join(root, "desktop", "dist", "sitemap.xml")
        if os.path.exists(sitemap):
            run(["rsync", "-az", "-e", "ssh -o BatchMode=yes", sitemap, f"{HOST}:{dist_root}/"])
        if os.path.exists(precompress):
            run(["ssh", "-o", "BatchMode=yes", HOST,
                 f"node {precompress} {dist_root}"], check=False)
    return dist_root.rstrip("/") + "/sitemap.xml"


def verify(timeout=20):
    last = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(
                PUBLIC_URL + f"?v={int(time.time())}",
                headers={"User-Agent": "Mozilla/5.0 (news-publisher)"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read(2000).decode("utf-8", "replace")
                if resp.status == 200 and "全球新闻" in body:
                    return resp.status
                last = f"HTTP {resp.status}"
        except Exception as exc:
            last = f"{type(exc).__name__}: {exc}"
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"线上校验失败: {last}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--index-only", action="store_true")
    ap.add_argument("--local", action="store_true", help="在服务器本机发布，不走 ssh/rsync")
    args = ap.parse_args()

    reports = load_reports()
    if not reports:
        raise SystemExit("reports/ 下没有网页版报告，先运行 render_html.py")

    index_path = os.path.join(REPORTS_DIR, "index.html")
    with open(index_path, "w", encoding="utf-8") as f:
        f.write(render_index(reports))

    latest_src = os.path.join(REPORTS_DIR, reports[0]["file"])
    latest_path = os.path.join(REPORTS_DIR, "latest.html")
    with open(latest_src, "rb") as src, open(latest_path, "wb") as dst:
        dst.write(src.read())

    latest_rec = reports[0]
    meta_path = os.path.join(REPORTS_DIR, "latest.meta.json")
    meta_payload = {
        "file": latest_rec["file"],
        "date": latest_rec["date"],
        "edition": latest_rec["edition"],
        "edition_label": "早报" if latest_rec["edition"] == "morning" else "晚报",
        "title": latest_rec["title"],
        "headline": latest_rec["headline"],
        "generated": latest_rec["generated"],
        "editions": len(reports),
        "generated_at": datetime.now(TZ).isoformat(),
    }
    with open(meta_path, "w", encoding="utf-8") as mf:
        json.dump(meta_payload, mf, ensure_ascii=False, indent=2)

    result = {
        "index": index_path,
        "latest": latest_path,
        "latest_source": reports[0]["file"],
        "editions": len(reports),
    }
    if args.index_only:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return

    ui_path = os.path.join(REPORTS_DIR, "news-ui.js")
    with open(ui_path, "w", encoding="utf-8") as f:
        f.write(NEWS_UI_JS)

    uploads = [index_path, latest_path, meta_path, ui_path] + [
        os.path.join(REPORTS_DIR, r["file"]) for r in reports
    ]
    local = args.local or os.environ.get("NEWS_DEPLOY_LOCAL") == "1"
    if local:
        for dest in (REMOTE_DIR, REMOTE_BACKUP):
            os.makedirs(dest, exist_ok=True)
            for src in uploads:
                shutil.copy2(src, os.path.join(dest, os.path.basename(src)))
        result["mode"] = "local"
    else:
        sync(uploads)
        result["mode"] = "rsync"
    # 2026-10-27 全审：HTML 是就地改的，.gz/.br 不会自己更新；
    # nginx 的 gzip_static/brotli_static 会优先发预压缩件，留下陈旧件 = 访客看到旧页面。
    try:
        if local:
            run(["node", "/opt/vibe-research/deploy/precompress.mjs", REMOTE_DIR])
        else:
            run(["ssh", "-o", "BatchMode=yes", HOST,
                 f"node /opt/vibe-research/deploy/precompress.mjs {REMOTE_DIR}"])
        result["recompressed"] = True
    except RuntimeError as e:
        result["recompressed"] = f"failed: {e}"
    result["sitemap"] = refresh_sitemap(local)
    result["uploaded"] = len(uploads)
    result["url"] = PUBLIC_URL
    result["index_url"] = PUBLIC_DIR + "index.html"
    result["http"] = verify()
    result["ok"] = True
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
