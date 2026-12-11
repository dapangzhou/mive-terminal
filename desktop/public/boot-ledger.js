/*
 * 启动预取：把自选台账的跨境往返藏进主 JS 的下载时间里。
 *
 * hydrateWatch() 必须等这份台账才能挂载；它原来是主模块执行后才发请求，
 * 于是 HTML 到达后还要多等一个完整往返（国内链路 100-500ms）。这里在页面解析阶段
 * 就发同一个请求，结果挂在 window.__vraBootLedger 上，由 backend.ledger() 原样消费。
 *
 * 只提前发、不改变语义：预取失败时 backend 会照常重新取；没被消费时也不会报未处理拒绝。
 * 地址必须与 hydrateWatch() 的请求完全一致，否则 backend 不会复用。
 */
(function () {
  try {
    // 台账只给管理员：先问一次身份，访客连台账请求都不发，避免公开页出现必然的 403。
    var auth = fetch("/api/auth/me", {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store"
    }).then(function (r) { return r.json(); }).catch(function () { return null; });
    auth.then(function (me) {
      if (!me || (me.role !== "admin" && me.role !== "user")) return;
      var boot = fetch("/api/ledger?kinds=watch&meta=0", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        priority: "high"
      });
      // 页面若在消费前就崩了，不要让这条预取变成未处理的 Promise 拒绝。
      boot.catch(function () {});
      window.__vraBootLedger = { url: "/api/ledger?kinds=watch&meta=0", response: boot };
    });
  } catch (e) {
    // fetch 都不可用的环境（极旧浏览器）直接跳过，启动路径会自己取数。
  }
})();
