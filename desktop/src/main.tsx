import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { router } from "./verticals/finance/router";
import { backend } from "./verticals/finance/lib/backend";
import { hydrateWatchIfAdmin } from "./verticals/finance/lib/watchlist";

/**
 * **组装根**:唯一一处把垂类接进外壳的地方。
 *
 * 🔴 界面结构统一收口于 `src/verticals/finance/`，保持模块边界清晰：
 *    `src/verticals/finance/` —— 版式、导航、页面结构一律以那边为准,不再自己发挥。
 *    换个垂类 = 换这一行 import。
 * 🔴 **只有数据与密钥这一层改写**:上游把用户的 API key 存在浏览器 localStorage、
 *    每个请求带着走;我们的密钥只在后端环境变量里。改写集中在
 *    `verticals/finance/lib/{api,llm,agents,notes,watchlist}.ts` 与「接入 AI」页,其余一律照搬。
 */

document.title = "Mive Terminal";

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");

// 首屏先渲染外壳：自选在后台水合，首页订阅快照，先显示骨架；失败时显示原因，不挡整站。
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// 配置不阻塞渲染；与自选并行，侧栏挂载时直接复用同一请求/短缓存。
void backend.product().catch(() => undefined);
void hydrateWatchIfAdmin().catch((e: unknown) => {
  // 自选读失败不替换整站：HomeDashboard 会用 watchSnapshot.error 把原因显示出来。
  console.warn("自选台账水合失败，页面继续渲染：", e);
});

if (typeof window !== "undefined" && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* 隐私模式或不支持时静默降级 */
    });
  });
}
