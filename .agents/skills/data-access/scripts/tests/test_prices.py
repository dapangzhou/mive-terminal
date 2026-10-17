"""涨跌停价口径(交易所:昨收 ×(1 ± 涨跌幅),四舍五入到分)+ 相关端点用它的地方。

🔴 这组用例守的是 2026-10-16 全站全检发现的**高危**问题:数据层两处用 Python 内置 `round()`
   算涨跌停价 —— 它是银行家舍入,而且二进制浮点会补刀(1.15 × 1.1 = 1.2649999…)。交易所是四舍五入:
   100 元以下、10% 档有 131 个价位两种算法差 1 分(昨收 2.05 → 交易所 2.26 / round 给 2.25),
   ⇒ 真封涨停的票被算成"没涨停",连板串提前断、涨停家数少计。回测引擎(backtest/engines/china_a.py)
   一直是对的,数据层这次抽平到 sources/prices.py。
"""
from __future__ import annotations

import os
import sys
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
from sources import eastmoney, prices, tencent_rank  # noqa: E402


def _ref(prev: float, pct: float, sign: int) -> float:
    """参考实现(与 backtest/engines/china_a.py 的 _cent 同一套:Decimal + ROUND_HALF_UP)"""
    return float((Decimal(str(prev)) * (1 + sign * Decimal(str(pct)) / 100)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def test_cent_rounds_half_up():
    assert prices.cent(2.05) == 2.05
    assert prices.cent(1.005) == 1.01, "银行家舍入会给 1.00"
    assert prices.cent(2.675) == 2.68, "Python round(2.675, 2) 会给 2.67(浮点尾巴)"
    assert prices.cent(None) is None, "没有值就是 None,不变成 0"


def test_limit_prices_match_reference_and_differ_from_round():
    diff_up = diff_down = 0
    for cents in range(100, 10000):            # 1.00 ~ 99.99,逐分扫
        prev = cents / 100
        up, down = prices.limit_prices(prev, 10.0)
        assert up == _ref(prev, 10, +1) and down == _ref(prev, 10, -1), prev
        # 内置 round 的口径差(银行家舍入 + 浮点尾巴)—— 差异必须存在,否则这条棘轮就失去意义
        if round(prev * 1.1, 2) != up:
            diff_up += 1
        if round(prev * 0.9, 2) != down:
            diff_down += 1
    assert diff_up > 100 and diff_down > 100, f"10% 档应各有上百个价位与 round 不同,实测 涨 {diff_up} / 跌 {diff_down}"


def test_limit_prices_edges_and_missing():
    assert prices.limit_prices(2.05, 10.0) == (2.26, 1.85), "2.05×1.1 = 2.255 → 交易所 2.26(round 会给 2.25)"
    assert prices.limit_prices(1.15, 10.0) == (1.27, 1.04), "1.15×1.1 = 1.265 → 1.27(float 里是 1.2649999…)"
    assert prices.limit_prices(10.0, 5.0) == (10.5, 9.5), "ST 5% 档"
    assert prices.limit_prices(10.0, 30.0) == (13.0, 7.0), "北交所 30% 档"
    assert prices.limit_prices(None, 10.0) == (None, None)
    assert prices.limit_prices(0, 10.0) == (None, None), "昨收 0 不是合法价,不给档位"
    assert prices.cent_diff(10.0, 0.91) == 9.09, "倒推昨收:十进制算,不留 9.090000000000001"
    assert prices.cent_diff(None, 1) is None


def test_at_price_cent_compare():
    assert prices.at_price(2.26, 2.26) is True
    assert prices.at_price(2.26, 2.25) is False
    assert prices.at_price(2.2600001, 2.26) is True, "浮点末位差不算差一分"
    assert prices.at_price(None, 2.26) is False


def test_snapshot_limit_up_detection():
    """昨收 2.05 涨停价应是 2.26:旧实现(round)给 2.25,这只票会被算成没涨停。"""
    it = {"code": "sz000001", "name": "甲", "stock_type": "深A", "zxj": 2.26, "zd": 0.21, "zdf": 10.24}
    row = tencent_rank.normalize_stock(it)
    assert row["prev_close"] == 2.05
    assert row["limit_price"] == 2.26, "旧实现(round)给 2.25 —— 这只票会被算成没涨停"
    assert row["is_limit_up"] is True
    # 跌停侧同样:2.05 × 0.9 = 1.845 → 1.85(round 会给 1.84)
    it2 = {**it, "zxj": 1.85, "zd": -0.20, "zdf": -9.76}
    assert tencent_rank.normalize_stock(it2)["limit_down_price"] == 1.85
    assert tencent_rank.normalize_stock(it2)["is_limit_down"] is True


def test_consecutive_limits_use_same_band():
    """连板计数用同一套档位价:旧实现在真封板那天会断串。"""
    # 1.86 → 2.05 → 2.26 → 2.49 连续三根涨停(1.86×1.1=2.046→2.05、2.05×1.1=2.255→2.26、2.26×1.1=2.486→2.49)
    closes = [1.86, 2.05, 2.26, 2.49]
    assert eastmoney._consecutive_limits(closes, 10.0, +1) == 3
    # round 口径的旧算法在这条序列上只数到 1:2.05×1.1 = 2.255 被银行家舍入成 2.25 ⇒ 断在第二天
    old_style = 0
    for i in range(len(closes) - 1, 0, -1):
        if abs(closes[i] - round(closes[i - 1] * 1.1, 2)) < 0.005:
            old_style += 1
        else:
            break
    assert old_style == 1, "这条序列必须能区分新旧口径(新 3 / 旧 1),否则用例失去意义"
    # 跌停侧:2.50 → 2.25 → 2.03(2.5×0.9=2.25、2.25×0.9=2.025→交易所 2.03;round 会给 2.02 ⇒ 断)
    assert eastmoney._consecutive_limits([2.50, 2.25, 2.03], 10.0, -1) == 2
    assert round(2.25 * 0.9, 2) == 2.02, "这条序列在旧口径下必须断掉(差异可复现)"


def test_consecutive_limits_other_bands():
    assert eastmoney._consecutive_limits([10.0, 9.5, 9.03], 5.0, -1) == 2      # 10→9.5→9.03(9.5×0.95=9.025→9.03)
    assert eastmoney._consecutive_limits([10.0, 13.0, 16.9], 30.0, +1) == 2     # 30% 档
