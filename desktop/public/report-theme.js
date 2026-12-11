/*
 * 静态报告页的三态主题（跟随系统 / 浅色 / 深色）与跨站统一导航：
 * - 与工作台、全球新闻、卜卦页共用 `vr-theme`；兼容旧键 `news-theme`。
 * - 默认「跟随系统」（未写入本地存储）；仅显式选择浅色/深色时落盘。
 * - 在 <head> 中同步执行以消除首帧闪烁（FOUC），并同步更新 <meta name="color-scheme">。
 */
(function () {
  var KEY = "vr-theme";
  var LEGACY = "news-theme";
  var MQ = "(prefers-color-scheme: dark)";
  var root = document.documentElement;
  var mql = typeof window.matchMedia === "function" ? window.matchMedia(MQ) : null;

  var SITES = [
    { prefix: "/global-news", label: "全球新闻", href: "/global-news/latest.html" },
    { prefix: "/radar", label: "美股雷达", href: "/radar/latest.html" },
    { prefix: "/astock", label: "A股盘中", href: "/astock/" },
    { prefix: "/close-review", label: "收盘复盘", href: "/close-review/" },
    { prefix: "/xuanxue", label: "卜卦选股", href: "/xuanxue/" }
  ];

  function readPref() {
    try {
      var q = new URLSearchParams(location.search).get("theme");
      if (q === "light" || q === "dark" || q === "system") return q;
      var s = localStorage.getItem(KEY) || localStorage.getItem(LEGACY);
      if (s === "light" || s === "dark") return s;
    } catch (e) {}
    return "system";
  }

  function resolveDark(pref) {
    if (pref === "dark") return true;
    if (pref === "light") return false;
    return !!(mql && mql.matches);
  }

  function apply(pref) {
    var dark = resolveDark(pref);
    var resolved = dark ? "dark" : "light";
    root.setAttribute("data-theme", resolved);
    root.setAttribute("data-theme-pref", pref);
    root.style.colorScheme = resolved;
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (!cs) {
      cs = document.createElement("meta");
      cs.setAttribute("name", "color-scheme");
      document.head.appendChild(cs);
    }
    cs.setAttribute("content", pref === "system" ? "light dark" : pref);
    var tc = document.querySelector('meta[name="theme-color"]');
    if (!tc) {
      tc = document.createElement("meta");
      tc.setAttribute("name", "theme-color");
      document.head.appendChild(tc);
    }
    tc.setAttribute("content", dark ? "#0e0f11" : "#f7f6f3");
  }

  function currentPref() {
    var p = root.getAttribute("data-theme-pref");
    return p === "light" || p === "dark" ? p : "system";
  }

  function labelFor(pref) {
    if (pref === "light") return "浅色";
    if (pref === "dark") return "深色";
    return "跟随系统";
  }

  function nextPref(pref) {
    if (pref === "system") return "light";
    if (pref === "light") return "dark";
    return "system";
  }

  function syncButton() {
    var b = document.querySelector(".report-theme-btn");
    if (!b) return;
    var pref = currentPref();
    var resolvedDark = root.getAttribute("data-theme") === "dark";
    var next = nextPref(pref);
    b.textContent = "主题：" + labelFor(pref);
    b.setAttribute("aria-label", "当前主题：" + labelFor(pref) + "（显示为" + (resolvedDark ? "深色" : "浅色") + "），点击切换为" + labelFor(next));
    b.setAttribute("title", "三态切换：跟随系统 / 浅色 / 深色（全站同步）");
  }

  function ensureNavShell(nav) {
    if (!nav || nav.getAttribute("data-nav-enhanced") === "1") return;
    nav.setAttribute("data-nav-enhanced", "1");

    // 保留本页自带的次级链接（例如「往期简报」），其余统一重构为左/中/右三区
    var extras = [];
    var existing = nav.querySelectorAll("a");
    for (var i = 0; i < existing.length; i++) {
      var a = existing[i];
      var href = a.getAttribute("href") || "";
      var text = (a.textContent || "").trim();
      var isHome = href === "/" || href === "https://mive.top/" || text.indexOf("工作台") >= 0;
      var isSubsite = false;
      for (var k = 0; k < SITES.length; k++) {
        if (href.indexOf(SITES[k].prefix) >= 0) { isSubsite = true; break; }
      }
      if (!isHome && !isSubsite && href && text) {
        extras.push({ href: href, text: text });
      }
    }

    nav.textContent = "";

    var left = document.createElement("div");
    left.className = "report-nav-left";
    var homeLink = document.createElement("a");
    homeLink.className = "report-home";
    homeLink.href = "https://mive.top/";
    homeLink.textContent = "← 工作台";
    left.appendChild(homeLink);

    for (var j = 0; j < extras.length; j++) {
      var sep = document.createElement("span");
      sep.className = "report-nav-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      left.appendChild(sep);
      var ex = document.createElement("a");
      ex.href = extras[j].href;
      ex.textContent = extras[j].text;
      left.appendChild(ex);
    }

    var sitesNav = document.createElement("nav");
    sitesNav.className = "report-nav-sites";
    sitesNav.setAttribute("aria-label", "全站栏目切换");
    var path = location.pathname || "/";
    var activeEl = null;
    for (var s = 0; s < SITES.length; s++) {
      var item = SITES[s];
      var link = document.createElement("a");
      link.className = "report-site-link";
      link.href = item.href;
      link.textContent = item.label;
      if (path === item.prefix || path.indexOf(item.prefix + "/") === 0) {
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
        activeEl = link;
      }
      sitesNav.appendChild(link);
    }

    var right = document.createElement("div");
    right.className = "report-nav-right";

    nav.appendChild(left);
    nav.appendChild(sitesNav);
    nav.appendChild(right);

    if (activeEl && sitesNav.scrollWidth > sitesNav.clientWidth) {
      try {
        sitesNav.scrollLeft = Math.max(0, activeEl.offsetLeft - sitesNav.clientWidth / 2 + activeEl.offsetWidth / 2);
      } catch (e) {}
    }
  }

  function enhanceScrollWrappers() {
    var wraps = document.querySelectorAll(".table-wrapper, .tw, .table-wrap, .arc");
    for (var i = 0; i < wraps.length; i++) {
      var w = wraps[i];
      if (!w.hasAttribute("tabindex")) w.setAttribute("tabindex", "0");
      if (!w.hasAttribute("role")) w.setAttribute("role", "region");
      if (!w.hasAttribute("aria-label")) w.setAttribute("aria-label", "数据表格，可左右滚动查看");
    }
  }

  function mount() {
    enhanceScrollWrappers();
    var nav = document.querySelector(".report-nav");
    if (!nav) return;
    ensureNavShell(nav);
    var host = nav.querySelector(".report-nav-right") || nav;
    if (host.querySelector(".report-theme-btn")) { syncButton(); return; }
    var b = document.createElement("button");
    b.type = "button";
    b.className = "report-theme-btn";
    b.addEventListener("click", function () {
      var next = nextPref(currentPref());
      try {
        if (next === "system") {
          localStorage.removeItem(KEY);
          localStorage.removeItem(LEGACY);
        } else {
          localStorage.setItem(KEY, next);
          localStorage.setItem(LEGACY, next);
        }
      } catch (e) {}
      apply(next);
      syncButton();
    });
    host.appendChild(b);
    syncButton();
  }

  apply(readPref());

  if (mql && typeof mql.addEventListener === "function") {
    mql.addEventListener("change", function () {
      if (currentPref() === "system") {
        apply("system");
        syncButton();
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();

  window.addEventListener("storage", function (e) {
    if (e.key !== null && e.key !== KEY && e.key !== LEGACY) return;
    apply(readPref());
    syncButton();
  });
})();
/* ==========================================================================
 * 报告页 AI 解读（2026-11-14 新增；2026-11-24 停靠至顶栏 & IME Enter 修复）
 * ========================================================================== */
(function () {
  if (location.hostname !== "mive.top" && !location.hostname.endsWith(".mive.top")) return;

  var CSS = ""
    + ".vai-launch{position:fixed;right:16px;bottom:16px;z-index:9998;display:inline-flex;align-items:center;gap:5px;"
    + "border:1px solid var(--line,#ded8cf);background:var(--panel,#fff);color:var(--accent,#b23a0b);"
    + "border-radius:999px;padding:10px 16px;font-size:13px;font-weight:600;cursor:pointer;"
    + "box-shadow:0 4px 18px rgba(0,0,0,.14);font-family:inherit;white-space:nowrap}"
    + ".vai-launch.vai-launch--nav{position:static;padding:2px 10px;font-size:12px;line-height:1.5;box-shadow:none}"
    + ".vai-launch:hover{border-color:var(--accent,#b23a0b)}"
    + ".vai-launch:focus-visible{outline:2px solid var(--accent,#b23a0b);outline-offset:2px}"
    + ".vai-panel{position:fixed;right:16px;bottom:72px;z-index:9999;display:none;flex-direction:column;"
    + "width:min(420px,calc(100vw - 32px));max-height:min(600px,calc(100dvh - 110px));"
    + "background:var(--panel,#fff);border:1px solid var(--line,#ded8cf);border-radius:14px;"
    + "box-shadow:0 10px 40px rgba(0,0,0,.22);overflow:hidden;color:var(--text,#1f2328);font-size:13px}"
    + ".vai-panel.vai-panel--nav{top:52px;bottom:auto;max-height:min(600px,calc(100dvh - 72px))}"
    + ".vai-panel.open{display:flex}"
    + ".vai-head{display:flex;align-items:center;justify-content:space-between;gap:8px;"
    + "padding:10px 14px;border-bottom:1px solid var(--line,#ded8cf);background:var(--panel2,#f1eee8)}"
    + ".vai-head b{font-size:13px}"
    + ".vai-head .vai-sub{font-size:11px;color:var(--muted,#5c6470);font-weight:400;margin-left:6px}"
    + ".vai-x{border:none;background:none;color:var(--muted,#5c6470);font-size:16px;cursor:pointer;padding:4px 8px;line-height:1}"
    + ".vai-x:hover{color:var(--text,#1f2328)}"
    + ".vai-think{border:1px solid var(--line,#ded8cf);background:var(--panel,#fff);color:var(--muted,#5c6470);"
    + "border-radius:999px;padding:3px 10px;font-size:11px;cursor:pointer;font-family:inherit;white-space:nowrap}"
    + ".vai-think[aria-checked=true]{border-color:var(--accent,#b23a0b);color:var(--accent,#b23a0b);background:rgba(178,58,11,.08)}"
    + "html:not([data-theme=light]) .vai-think{background:#1b1d22;border-color:#33373d;color:#c9c4ba}"
    + "html:not([data-theme=light]) .vai-think[aria-checked=true]{border-color:#e07a4a;color:#e07a4a;background:rgba(224,122,74,.12)}"
    + ".vai-chips{display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px 0}"
    + ".vai-chip{border:1px solid var(--line,#ded8cf);background:var(--panel,#fff);color:var(--muted,#5c6470);"
    + "border-radius:999px;padding:5px 12px;font-size:11.5px;cursor:pointer;font-family:inherit}"
    + ".vai-chip:hover{border-color:var(--accent,#b23a0b);color:var(--accent,#b23a0b)}"
    + ".vai-log{flex:1;min-height:120px;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}"
    + ".vai-msg{max-width:92%;border-radius:12px;padding:8px 12px;line-height:1.75;font-size:12.5px;word-break:break-word}"
    + ".vai-msg.user{align-self:flex-end;background:rgba(178,58,11,.10);color:var(--text,#1f2328)}"
    + ".vai-msg.bot{align-self:flex-start;background:var(--panel2,#f1eee8);color:var(--text,#1f2328)}"
    + ".vai-msg.bot .vai-h{font-weight:700;margin:6px 0 2px;color:var(--text,#1f2328)}"
    + ".vai-msg.bot .vai-li{margin:2px 0}"
    + ".vai-msg.bot pre{background:rgba(0,0,0,.05);border-radius:8px;padding:8px;overflow-x:auto;font-size:11.5px}"
    + ".vai-msg.bot a{color:var(--accent,#b23a0b)}"
    + ".vai-msg.err{align-self:flex-start;background:rgba(185,28,28,.08);color:#b91c1c;border:1px solid rgba(185,28,28,.25)}"
    + ".vai-empty{color:var(--muted,#5c6470);font-size:12px;line-height:1.8;padding:4px 2px}"
    + ".vai-cursor{display:inline-block;width:2px;height:1em;margin-left:2px;vertical-align:-.15em;"
    + "background:var(--accent,#b23a0b);animation:vai-blink .9s steps(1) infinite}"
    + "@keyframes vai-blink{0%,45%{opacity:1}50%,100%{opacity:0}}"
    + ".vai-wait{display:inline-flex;gap:4px;align-items:center;color:var(--muted,#5c6470);font-size:12px}"
    + ".vai-wait i{width:5px;height:5px;border-radius:50%;background:currentColor;animation:vai-pulse 1.1s ease-in-out infinite}"
    + ".vai-wait i:nth-child(2){animation-delay:.15s}.vai-wait i:nth-child(3){animation-delay:.3s}"
    + "@keyframes vai-pulse{0%,80%,100%{opacity:.25}40%{opacity:1}}"
    + ".vai-form{display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--line,#ded8cf)}"
    + ".vai-input{flex:1;min-width:0;border:1px solid var(--line,#ded8cf);border-radius:10px;background:var(--panel,#fff);"
    + "color:var(--text,#1f2328);padding:8px 12px;font-size:12.5px;font-family:inherit;resize:none;outline:none;line-height:1.5}"
    + ".vai-input:focus{border-color:var(--accent,#b23a0b)}"
    + ".vai-send{border:1px solid var(--accent,#b23a0b);background:rgba(178,58,11,.10);color:var(--accent,#b23a0b);"
    + "border-radius:10px;padding:8px 14px;font-size:12.5px;font-weight:600;cursor:pointer;font-family:inherit;white-space:nowrap}"
    + ".vai-send:disabled{opacity:.45;cursor:default}"
    + ".vai-note{padding:0 14px 8px;font-size:11px;color:var(--muted,#5c6470)}"
    + "html:not([data-theme=light]) .vai-launch,html:not([data-theme=light]) .vai-panel{background:#1b1d22;border-color:#33373d;color:#e6e2da}"
    + "html:not([data-theme=light]) .vai-launch.vai-launch--nav{background:transparent}"
    + "html:not([data-theme=light]) .vai-head{background:#22252b;border-color:#33373d}"
    + "html:not([data-theme=light]) .vai-msg.bot{background:#22252b;color:#e6e2da}"
    + "html:not([data-theme=light]) .vai-msg.user{background:rgba(224,122,74,.16);color:#e6e2da}"
    + "html:not([data-theme=light]) .vai-chip,html:not([data-theme=light]) .vai-input{background:#1b1d22;border-color:#33373d;color:#c9c4ba}"
    + "html:not([data-theme=light]) .vai-launch,html:not([data-theme=light]) .vai-send{color:#e07a4a;border-color:#e07a4a}"
    + "html:not([data-theme=light]) .vai-send{background:rgba(224,122,74,.12)}"
    + "html:not([data-theme=light]) .vai-msg.bot pre{background:rgba(255,255,255,.06)}"
    + "html:not([data-theme=light]) .vai-msg.bot a{color:#e07a4a}"
    + "@media (max-width:640px){.vai-panel{right:12px;bottom:68px;width:calc(100vw - 24px);max-height:calc(100dvh - 96px)}"
    + ".vai-panel.vai-panel--nav{top:84px;bottom:auto;max-height:calc(100dvh - 104px)}"
    + ".vai-launch:not(.vai-launch--nav){right:12px;bottom:12px}.vai-msg{font-size:12px}.vai-chip{font-size:11px}}";

  var style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  /* ---------- 页面上下文：标题 + 正文（表格按行/列保留分隔，去掉脚本与导航） ---------- */
  function pageContext() {
    var root = document.querySelector("main") || document.querySelector(".wrap") || document.querySelector("article") || document.body;
    var clone = root.cloneNode(true);
    var drop = clone.querySelectorAll("script,style,nav,.report-nav,.vai-launch,.vai-panel,button,svg,noscript");
    for (var i = 0; i < drop.length; i++) drop[i].parentNode.removeChild(drop[i]);
    var cells = clone.querySelectorAll("td,th");
    for (var j = 0; j < cells.length; j++) cells[j].appendChild(document.createTextNode(" | "));
    var blocks = clone.querySelectorAll("p,div,tr,li,h1,h2,h3,h4");
    for (var k = 0; k < blocks.length; k++) blocks[k].appendChild(document.createTextNode("\n"));
    var body = (clone.textContent || "").replace(/[ \t]+/g, " ").replace(/\n[ \t]*\n+/g, "\n").trim();
    var MAX = 14000;
    if (body.length > MAX) body = body.slice(0, MAX) + "\n…（以下过长已截断）";
    return "标题：" + (document.title || location.pathname) + "\n地址：" + location.href + "\n\n" + body;
  }

  /* ---------- 轻量 Markdown 渲染（防 XSS；按行解析） ---------- */
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function inlineMd(line) {
    var h = esc(line);
    h = h.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    h = h.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return h;
  }
  function mdLite(src) {
    var lines = String(src || "").replace(/\r/g, "").split("\n");
    var out = [], inPre = false, preBuf = [];
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (l.indexOf("```") === 0) {
        if (inPre) { out.push("<pre>" + esc(preBuf.join("\n")) + "</pre>"); preBuf = []; inPre = false; }
        else inPre = true;
        continue;
      }
      if (inPre) { preBuf.push(l); continue; }
      if (/^#{1,4}\s+/.test(l)) out.push('<div class="vai-h">' + inlineMd(l.replace(/^#{1,4}\s+/, "")) + "</div>");
      else if (/^\s*[-*]\s+/.test(l)) out.push('<div class="vai-li">• ' + inlineMd(l.replace(/^\s*[-*]\s+/, "")) + "</div>");
      else if (/^\s*\d+\.\s+/.test(l)) out.push('<div class="vai-li">' + inlineMd(l.trim()) + "</div>");
      else if (l.trim() === "") out.push('<div style="height:4px"></div>');
      else out.push("<div>" + inlineMd(l) + "</div>");
    }
    if (inPre && preBuf.length) out.push("<pre>" + esc(preBuf.join("\n")) + "</pre>");
    return out.join("");
  }

  /* ---------- 剥掉尾部参考资料表与元信息块（与 SPA cleanAutoLinks 同规则） ---------- */
  function cleanReply(s) {
    return String(s || "").replace(/\n{1,2}参考资料：\n(?:\[\d+\][^\n]*\n?)+$/, "").trim();
  }

  var THINK_KEY = "vr-ai-think";
  function readThink() {
    try { return localStorage.getItem(THINK_KEY) === "off" ? "off" : "on"; }
    catch (e) { return "on"; }
  }
  function writeThink(v) {
    try { localStorage.setItem(THINK_KEY, v === "off" ? "off" : "on"); } catch (e) {}
  }

  /* ---------- 调同源 /api/chat/stream；若遇旧后端 404 则自动退回 /api/chat ---------- */
  function askStream(message, session, signal, onDelta, onThinking, thinking) {
    var payload = JSON.stringify({ message: message, session_id: session, thinking: thinking || "on" });
    return fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: payload,
      signal: signal
    }).then(function (r) {
      if (r.status === 404 || r.status === 405) {
        return fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal: signal
        }).then(function (r2) {
          return r2.text().then(function (txt) {
            var d = {};
            try { d = JSON.parse(txt); } catch (e) {}
            if (!r2.ok) throw new Error(d.error || d.detail || d.message || ("HTTP " + r2.status));
            var text = cleanReply(d.reply || "");
            if (!text) throw new Error("AI 没有返回内容");
            return { reply: text, redacted: Number(d.redacted || 0) };
          });
        });
      }
      if (!r.ok || !r.body) {
        return r.text().then(function (txt) {
          var d = {};
          try { d = JSON.parse(txt); } catch (e) {}
          throw new Error(d.error || d.detail || d.message || ("HTTP " + r.status));
        });
      }
      var reader = r.body.getReader();
      var dec = new TextDecoder();
      var buf = "", evName = "message", dataLines = [];
      var acc = "", result = null, failure = null;
      function dispatch() {
        if (!dataLines.length) { evName = "message"; return; }
        var raw = dataLines.join("\n");
        dataLines = [];
        var data;
        try { data = JSON.parse(raw); } catch (e) { evName = "message"; return; }
        if (evName === "delta" && typeof data.text === "string") {
          acc += data.text;
          onDelta(cleanReply(acc));
        } else if (evName === "thinking") {
          if (onThinking) onThinking();
        } else if (evName === "done") {
          result = data;
        } else if (evName === "error") {
          failure = (data && data.error) || "请求失败";
        }
        evName = "message";
      }
      function pump() {
        return reader.read().then(function (step) {
          if (step.done) {
            buf += dec.decode();
            if (!failure && buf.trim()) { dataLines.push(buf.replace(/^data: ?/, "")); dispatch(); }
            if (failure) throw new Error(failure);
            if (!result) throw new Error("连接提前结束，本轮没有完成，请重试");
            var text = cleanReply(result.reply || acc);
            if (!text) throw new Error("AI 没有返回内容");
            return { reply: text, redacted: Number(result.redacted || 0) };
          }
          buf += dec.decode(step.value, { stream: true });
          var nl = buf.indexOf("\n");
          while (nl >= 0) {
            var line = buf.slice(0, nl).replace(/\r$/, "");
            buf = buf.slice(nl + 1);
            if (line === "") dispatch();
            else if (line.indexOf("event:") === 0) evName = line.slice(6).trim();
            else if (line.indexOf("data:") === 0) dataLines.push(line.slice(5).replace(/^ /, ""));
            nl = buf.indexOf("\n");
          }
          if (failure) { reader.cancel().catch(function () {}); throw new Error(failure); }
          return pump();
        });
      }
      return pump().catch(function (e) {
        if (signal.aborted) throw e;
        if (e && e.name === "AbortError") throw e;
        throw new Error(e && e.message ? e.message : "网络中断，请重试");
      });
    });
  }

  /* ---------- 界面与会话 ---------- */
  function mountDock() {
    if (document.querySelector(".vai-launch")) return;
    var navRight = document.querySelector(".report-nav-right");
    var inNav = !!navRight;

    var launch = document.createElement("button");
    launch.type = "button";
    launch.className = inNav ? "vai-launch vai-launch--nav" : "vai-launch";
    launch.setAttribute("aria-label", "AI 解读本报告");
    launch.setAttribute("aria-expanded", "false");
    launch.innerHTML = '<span aria-hidden="true">✦</span> AI 解读';

    var panel = document.createElement("div");
    panel.className = inNav ? "vai-panel vai-panel--nav" : "vai-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "AI 解读本报告");
    panel.innerHTML = ""
      + '<div class="vai-head"><span><b>AI 解读本报告</b><span class="vai-sub">就着本页内容问</span></span>'
      + '<span style="display:flex;align-items:center;gap:6px">'
      + '<button type="button" class="vai-think" role="switch" aria-checked="true" title="深度思考：回答更审慎但更慢；关闭后首字更快，来源甄别能力减弱">深度思考 开</button>'
      + '<button type="button" class="vai-x" aria-label="收起">✕</button></span></div>'
      + '<div class="vai-chips">'
      + '<button type="button" class="vai-chip" data-q="解读这份报告的要点，给出明确结论">要点解读</button>'
      + '<button type="button" class="vai-chip" data-q="这份报告里最大的风险或异常是什么？依据是哪几条数据？">最大风险</button>'
      + '<button type="button" class="vai-chip" data-q="接下来最值得关注的信号是什么？为什么？">后续关注</button>'
      + "</div>"
      + '<div class="vai-log"><div class="vai-empty">我会先读这一页的标题与正文，再回答你的问题。<br>回答流式逐字给出；可以追问，我会带上刚才的问答。<br>内容仅供研究参考，不构成投资建议。</div></div>'
      + '<form class="vai-form"><textarea class="vai-input" rows="1" placeholder="就这份报告问点什么…" aria-label="就这份报告提问"></textarea>'
      + '<button type="submit" class="vai-send">发送</button></form>'
      + '<div class="vai-note">AI 基于本页公开数据推理，数字以报告原文为准。</div>';

    if (inNav) {
      var themeBtn = navRight.querySelector(".report-theme-btn");
      if (themeBtn) navRight.insertBefore(launch, themeBtn);
      else navRight.appendChild(launch);
    } else {
      document.body.appendChild(launch);
      if (!document.body.style.paddingBottom) document.body.style.paddingBottom = "72px";
    }
    document.body.appendChild(panel);

    var log = panel.querySelector(".vai-log");
    var input = panel.querySelector(".vai-input");
    var sendBtn = panel.querySelector(".vai-send");
    var form = panel.querySelector(".vai-form");
    var turns = [];
    var busy = false;
    var ctrl = null;
    var session = "report-" + (function (s) {
      var h = 0x811c9dc5;
      for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      return h.toString(36);
    })(location.pathname);

    function scrollLog() { log.scrollTop = log.scrollHeight; }
    function addMsg(cls, html) {
      var empty = log.querySelector(".vai-empty");
      if (empty) empty.parentNode.removeChild(empty);
      var d = document.createElement("div");
      d.className = "vai-msg " + cls;
      d.innerHTML = html;
      log.appendChild(d);
      scrollLog();
      return d;
    }
    function setBusy(v) {
      busy = v;
      sendBtn.textContent = v ? "停止" : "发送";
      var chips = panel.querySelectorAll(".vai-chip");
      for (var i = 0; i < chips.length; i++) chips[i].disabled = v;
    }
    function closePanel(restoreFocus) {
      panel.classList.remove("open");
      launch.setAttribute("aria-expanded", "false");
      if (restoreFocus) launch.focus();
    }

    function buildMessage(q) {
      var parts = ["【当前页面的数据】", pageContext()];
      if (turns.length) {
        var recent = turns.slice(-2);
        var hist = recent.map(function (t) {
          return "问：" + t.q.slice(0, 600) + "\n答：" + t.a.slice(0, 1500);
        }).join("\n\n");
        parts.push("", "【此前问答（节选，供追问参考）】", hist);
      }
      parts.push("", "【问题】", q);
      return parts.join("\n");
    }

    function ask(q) {
      if (busy || !q.trim()) return;
      q = q.trim();
      addMsg("user", esc(q).replace(/\n/g, "<br>"));
      var bot = addMsg("bot", '<span class="vai-wait"><i></i><i></i><i></i> 正在读这份报告…</span>');
      setBusy(true);
      ctrl = new AbortController();
      var started = false;
      askStream(buildMessage(q), session, ctrl.signal, function (text) {
        if (!text) return;
        started = true;
        bot.innerHTML = mdLite(text) + '<span class="vai-cursor" aria-hidden="true"></span>';
        scrollLog();
      }, function () {
        if (!started) bot.innerHTML = '<span class="vai-wait"><i></i><i></i><i></i> 深度思考中…</span>';
      }, readThink()).then(function (res) {
        bot.innerHTML = mdLite(res.reply)
          + (res.redacted ? '<div class="vai-h" style="color:#b91c1c">有 ' + res.redacted + " 行触发产出红线被移除。</div>" : "");
        turns.push({ q: q, a: res.reply });
        scrollLog();
      }).catch(function (e) {
        if (ctrl && ctrl.signal.aborted) {
          if (started) bot.innerHTML += '<div class="vai-h">（已停止，以上为已收到的部分）</div>';
          else bot.parentNode.removeChild(bot);
        } else {
          bot.className = "vai-msg err";
          bot.innerHTML = "AI 调用失败：" + esc(e && e.message ? e.message : "未知错误");
        }
      }).then(function () {
        setBusy(false);
        ctrl = null;
        if (panel.classList.contains("open")) input.focus();
      });
    }

    launch.addEventListener("click", function () {
      var open = panel.classList.toggle("open");
      launch.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) input.focus();
    });
    panel.querySelector(".vai-x").addEventListener("click", function () {
      closePanel(true);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && panel.classList.contains("open")) {
        e.preventDefault();
        closePanel(true);
      }
    });
    var thinkBtn = panel.querySelector(".vai-think");
    function syncThink() {
      var on = readThink() === "on";
      thinkBtn.setAttribute("aria-checked", on ? "true" : "false");
      thinkBtn.textContent = "深度思考 " + (on ? "开" : "关");
    }
    thinkBtn.addEventListener("click", function () {
      writeThink(readThink() === "on" ? "off" : "on");
      syncThink();
    });
    syncThink();
    var chips = panel.querySelectorAll(".vai-chip");
    for (var ci = 0; ci < chips.length; ci++) {
      chips[ci].addEventListener("click", function () { ask(this.getAttribute("data-q")); });
    }
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (busy) { if (ctrl) ctrl.abort(); return; }
      var q = input.value;
      input.value = "";
      ask(q);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!busy) { var q = input.value; input.value = ""; ask(q); }
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountDock);
  else mountDock();
})();
