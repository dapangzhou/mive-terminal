# Vibe Research website

This directory is the source of the Vibe Research landing page. It is published to Cloudflare Pages
at `https://vibe-research-eqm.pages.dev/`; the product itself is served at `https://mive.top/`.

- Static HTML, CSS and JavaScript; no build step.
- `index.html` is the page entry point.
- `img/` contains public product screenshots only. PNG 原图 + WebP 两档（`-720` / 全宽，`<picture>` 选择）；
  `og-cover.png` 是 1200×630 的社交卡片。
- `fonts/` 是自托管的 **latin 子集**（DM Sans / JetBrains Mono，SIL OFL 1.1，许可全文在同目录）；
  中文走系统字体栈 —— 页面不请求 Google Fonts（境内可达性与首屏考虑）。
- `_headers` 给 Cloudflare Pages 配 HSTS / CSP / Permissions-Policy / X-Frame-Options。
- Cloudflare Pages project: `vibe-research`.

Deploy from the repository root after authenticating Wrangler:

```bash
npx wrangler pages deploy website --project-name vibe-research --branch deploy/mive-top-baseline --commit-dirty=true
```

`deploy/mive-top-baseline` is the project's **production branch** (2026-10-17 核对；`--branch main`
只会产生 Preview，不会更新生产站点)。生产地址即 `https://vibe-research-eqm.pages.dev`（canonical /
`og:url` / `sitemap.xml` 与之一致）。

本项目**没有**绑定自定义域名：项目里曾添加的两个域名属于上游项目、其 zone 也不在本账号，已于
2026-10-17 移除（见 deploy/HANDOVER.md 的官网条目）。日后若要自己的域名，在 Pages 项目里绑定即可
（该域名需能加 CNAME 指向 `vibe-research-eqm.pages.dev`）。

Do not add API keys, private reports, holdings, or local user data to this directory.
