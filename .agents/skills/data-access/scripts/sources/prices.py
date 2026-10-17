"""交易所价格档位口径:涨跌停价按**四舍五入到分**(ROUND_HALF_UP)算。

🔴 为什么不能用 Python 内置的 `round()`:
   ① 它是**银行家舍入**(round-half-even,0.5 往偶数靠),交易所是"四舍五入";
   ② 二进制浮点还会补刀:1.15 × 1.1 在 float 里是 1.2649999…,round 给 1.26,交易所是 **1.27**。
   实测(2026-10-16 全站全检):100 元以下、10% 档有 **131 个价位**两种算法差 1 分(如昨收 2.05 →
   交易所 2.26 / 银行家舍入 2.25),5% 档 130 个、30%(北交所)304 个 ⇒ **真封涨停的票会被算成
   "没涨停"**,连板 / 连跌串提前断掉,涨跌分布与涨停家数跟着少计。
   参考实现:`backtest/engines/china_a.py` 的 `_cent` / `_exchange_band`(回测那边一直是对的,
   数据层这两处没跟上 —— 同一个口径在仓库里有两套实现,这次抽平)。

口径细节:
- 涨停价 = 昨收 × (1 + 涨跌幅),跌停价 = 昨收 × (1 − 涨跌幅),**各自**量化到分;
- 判定"封在涨跌停"用逐分比对(容差 0.005):现价与档位价相等即为封板;
- 昨收优先用行情给的昨收;只能"现价 − 涨跌额"倒推时,倒推这一步也按同一套十进制算。
"""
from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from typing import Optional

_CENT = Decimal("0.01")
_TOL = 0.005


def cent(v: Optional[float]) -> Optional[float]:
    """四舍五入到分(交易所口径)。None 原样返回 —— 不把"没有"变成 0。"""
    if v is None:
        return None
    return float(Decimal(str(v)).quantize(_CENT, rounding=ROUND_HALF_UP))


def cent_diff(a: Optional[float], b: Optional[float]) -> Optional[float]:
    """a − b 后量化到分(倒推昨收用;十进制算,避免 10.00 − 0.91 = 9.090000000000001 这类尾巴)。"""
    if a is None or b is None:
        return None
    return float((Decimal(str(a)) - Decimal(str(b))).quantize(_CENT, rounding=ROUND_HALF_UP))


def limit_prices(prev_close: Optional[float], limit_pct: Optional[float]) -> tuple[Optional[float], Optional[float]]:
    """(涨停价, 跌停价)。昨收或涨跌幅缺失 → (None, None)。"""
    if prev_close is None or limit_pct is None or prev_close <= 0:
        return (None, None)
    pre = Decimal(str(prev_close))
    step = Decimal(str(limit_pct)) / Decimal(100)
    up = (pre * (1 + step)).quantize(_CENT, rounding=ROUND_HALF_UP)
    down = (pre * (1 - step)).quantize(_CENT, rounding=ROUND_HALF_UP)
    return (float(up), float(down))


def at_price(price: Optional[float], target: Optional[float], tol: float = _TOL) -> bool:
    """现价是否落在目标价上(逐分比对;任一侧缺失就是 False,不当成"没封板"之外的结论)。"""
    return price is not None and target is not None and abs(price - target) < tol
