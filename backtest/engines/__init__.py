"""Backtest engines —— 本仓**实际**有哪些(2026-10-17 如实标注)。

Present(移植进来的):
  - BaseEngine: ABC for bar-by-bar execution with market rules
  - ChinaAEngine: A-share (T+1, no short, price limits)
  - GlobalEquityEngine: US / HK / Canada equities(HK 按 100 股简化,见 gate.py)

Upstream(HKUDS/Vibe-Trading,基线 2026-08-26)**未移植**,不在本仓:
  - CryptoEngine / 期货(FuturesBaseEngine / ChinaFuturesEngine / GlobalFuturesEngine) /
    ForexEngine / CompositeEngine / options_portfolio / 印度 IndiaEquityEngine
  - 以及 loaders/ 与 optimizers/ 的其余部分 —— 逐项见 NOTICE.md 的未搬清单。

🔴 此前这篇 docstring 把 Wave 1/2/3 全部写成"已有",会让人(和 AI)**误判能力边界**:
   能力以 engines/ 目录与 run.py 的 ENGINES 映射为准,不以下面的历史分组为准。

Inheritance(当前实际):
  BaseEngine
  ├── ChinaAEngine
  └── GlobalEquityEngine
"""
