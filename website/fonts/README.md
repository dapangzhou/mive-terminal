# 自托管字体（仅 latin 子集）

| 文件 | 字体 | 字重 | 许可 |
|---|---|---|---|
| `dm-sans-latin.woff2` | DM Sans（可变） | 400–700 | SIL OFL 1.1 — 全文见 `OFL-DM-Sans.txt` |
| `jetbrains-mono-latin.woff2` | JetBrains Mono（可变） | 400–600 | SIL OFL 1.1 — 全文见 `OFL-JetBrains-Mono.txt` |

- 只含 **latin 子集**（`unicode-range` 与 Google Fonts 的 latin 块一致）；中文不下载字体，走系统字体栈
  （PingFang SC / 微软雅黑 / Noto Sans SC）。这样境内访问不再依赖 `fonts.googleapis.com`。
- 两份文件都按**页面实际用到的字符**做过 `pyftsubset`（DM Sans 37→24KB、JetBrains 31→24KB）；
  `font-display: optional` —— 首次访问若字体未在 ~100ms 内就绪就用系统字体（避免"晚换字体"重绘拖 LCP），
  重复访问走缓存。重新子集化：
  ```bash
  python -m pip install fonttools brotli
  pyftsubset fonts/dm-sans-latin.woff2 --text-file=<页面字符集> --flavor=woff2 --output-file=fonts/dm-sans-latin.woff2
  ```
- 来源：`fonts.gstatic.com`（Google Fonts CSS2 接口，2026-10-17 取；与 `index.html` 的 `@font-face`
  和 `preload` 一一对应）。
- 换字体时三处一起改：`index.html` 的 `@font-face`、`<link rel="preload">`、本文件的表格。
