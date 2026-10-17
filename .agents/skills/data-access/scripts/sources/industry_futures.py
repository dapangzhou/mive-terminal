"""产业链期货(同花顺官方数据 API):现货基准 · 基差 · 注册仓单 · 多空持仓 —— A 股产业链上游的**实物面**。

为什么单列一层:现有 `cn_commodity_futures`(上期所官方逐日文件)只有**价格**、只覆盖 4 个上期所品种;
而广期所(碳酸锂 / 工业硅 / 多晶硅)此前**本部署拿不到**(官方每日行情只回汇总行、新浪只有实时快照)。
同花顺官方数据 API 一次给齐:现货基准价与基差、**交易所注册仓单**(可交割库存)、多空持仓与资金流 ——
价格只是"上游松还是紧"的一面,库存与持仓是另外两面。

数据来源与鉴权:`fuyao.aicubes.cn`,需 `FUYAO_API_KEY` + `VRA_CN_EGRESS_PROXY`(见 sources/fuyao.py 模块说明)。
🔴 两者缺一就整段跳过(`FuyaoNotConfigured`)—— **保持原行为,不当成取数失败**。

🔴 读法护栏(原样进证据 note,页面 / 报告里必须与数字同段):
  - 现货价是同花顺**现货基准**(按地区:上海 / 华东 / 昆明 / 江西…),不是全国统一价;多基准时取第一条并写明站点;
  - 基差 = 现货 − 期货主力收盘;正 = 现货升水(期货贴水);基差率按现货价算;
  - 仓单 = **交易所注册仓单**(可交割库存),**不是**社会库存 / 厂库总量;单位 = 合约交易单位(本层品种都是吨);
  - 多空持仓两侧**不相等** ⇒ 不是对称的全市场持仓量:**别当持仓总量读**(口径以同花顺为准);
  - 期货是全市场定价,不是某家公司的采购价;传导到毛利有季度级滞后,并被长约与套保平滑。

纪律:逐品种隔离失败(一个品种缺读数不影响别的),全失败才抛;调用失败(限流 / 出口抖动)按品种如实记 errors。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from sources.fuyao import FuyaoNotConfigured, _api_get

SH = ZoneInfo("Asia/Shanghai")

CHAIN_GUARD = ("读法:现货价是同花顺现货基准(按地区,不是全国统一价);基差=现货−期货主力收盘,正=现货升水;"
               "仓单=**交易所注册仓单**(可交割库存),不是社会库存 / 厂库总量;"
               "多空持仓两侧不等 ⇒ **不是全市场持仓总量**(口径以同花顺为准);"
               "期货是全市场定价不是某家公司采购价,传导到毛利有季度滞后并被长约与套保平滑")

#: 品种与它在产业链上的位置。**只放已实测有数据的品种**(品种代码由同花顺主连列表校验,查不到就记 errors)。
CHAINS: tuple[tuple[str, tuple[tuple[str, str, str], ...]], ...] = (
    ("光伏硅链", (
        ("SI", "工业硅", "多晶硅 / 有机硅原料;半导体硅源"),
        ("PS", "多晶硅", "光伏组件原料;半导体级多晶硅"),
    )),
    ("光伏玻璃 / 建材链", (
        ("FG", "玻璃", "光伏玻璃 / 建筑玻璃(与纯碱同为窑炉两端)"),
        ("SA", "纯碱", "玻璃原料(重质纯碱)"),
    )),
    ("锂电链", (
        ("LC", "碳酸锂", "磷酸铁锂 / 三元正极原料"),
    )),
    ("电子 / 电力金属链", (
        ("CU", "沪铜", "PCB 铜箔 / 铜缆 / 液冷管路 / 电力电缆"),
        ("AL", "沪铝", "液冷散热器 / 机箱 / 结构件"),
        ("AO", "氧化铝", "电解铝原料(铝链更上游一环)"),
        ("NI", "沪镍", "MLCC 电极浆料 / 合金"),
        ("SN", "沪锡", "焊料凸点与 BGA 焊球(封装焊接)"),
    )),
)
ALL_VARIETIES: tuple[tuple[str, str, str], ...] = tuple(v for _chain, vs in CHAINS for v in vs)
RECEIPT_DAYS = 30          # 仓单回看自然日(算区间变化)
BASIS_HISTORY_DAYS = 180   # 基差率走势的回看自然日(约 120 个数据点,够看"走阔 / 收敛")


class ChainFuturesError(RuntimeError):
    pass


def _sh_today(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(SH)).strftime("%Y-%m-%d")


def _num(v: object) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) else None


def _main_continuous_map() -> dict[str, str]:
    """主连代码表:ticker(小写品种+9999)→ thscode。**主连代码可直接查仓单与日线**(实测)。"""
    out = _api_get("/api/futures/contracts/main-continuous-list")
    items = (out or {}).get("item") or []
    if not items:
        raise ChainFuturesError("同花顺主连列表为空(接口结构变了?)")
    return {str(it.get("ticker") or "").lower(): str(it.get("thscode") or "") for it in items if it.get("ticker")}


def _positions_with_fallback(today: str) -> tuple[str, dict[str, dict], list[str]]:
    """品种日持仓:**从今天往回试**,把用了哪一天说出来。

    🔴 两种"当天没有"都要接住:① 返回空列表(周末 / 长假);② **抛 5003**(实测:当天还没收盘时,
    上游直接返回 failure status 而不是空)—— 只判空的话,这个端点在每个交易日的盘前都会整条失败。
    """
    notes: list[str] = []
    tried: list[str] = []
    last_err: Optional[str] = None
    for back in range(0, 5):
        d = (date.fromisoformat(today) - timedelta(days=back)).isoformat()
        tried.append(d)
        try:
            out = _api_get("/api/futures/positions/variety-daily", {"date": d})
        except Exception as e:  # noqa: BLE001 — 当天未收盘 / 限流 / 出口抖动都按"这一天拿不到"处理,回退再看
            last_err = f"{type(e).__name__}: {str(e)[:120]}"
            continue
        items = (out or {}).get("item") or []
        if items:
            if d != today:
                notes.append(f"今天({today})的持仓还没出来(未收盘 / 非交易日),已用最近交易日 {d}"
                             f"(试过:{' → '.join(tried)})")
            return d, {str(it.get("variety_code") or ""): it for it in items}, notes
    raise ChainFuturesError(f"近 5 天都没有持仓数据(试过:{' → '.join(tried)};最后一次错误:{last_err or '空列表'})")


def cn_futures_chain(varieties: str = "", now: Optional[datetime] = None) -> dict:
    """产业链期货:现货 / 基差 / 注册仓单 / 多空持仓。`varieties` 可指定子集(逗号分隔),默认全部 7 个。

    🔴 没配 Key / 出口 → 抛带说明的错误(**不是**静默返回空):页面要能显示"这条栏目需要官方 Key",
       而不是"今天没有数据" —— 这两件事的处置完全不同。
    """
    from sources.fuyao import configured
    if not configured():
        raise ChainFuturesError(chain_missing_hint())
    today = _sh_today(now)
    want = [v.strip().upper() for v in str(varieties).split(",") if v.strip()] or [v[0] for v in ALL_VARIETIES]
    meta = {v[0]: v for v in ALL_VARIETIES}

    cont = _main_continuous_map()
    trade_date, pos_by_code, notes = _positions_with_fallback(today)

    basis_by_ticker: dict[str, list[dict]] = {}
    basis_err: Optional[str] = None
    try:
        b = _api_get("/api/futures/basis/main-continuous-latest")
        for it in (b or {}).get("item") or []:
            basis_by_ticker.setdefault(str(it.get("ticker") or "").lower(), []).append(it)
    except Exception as e:  # noqa: BLE001 — 基差整段失败不影响价格 / 仓单 / 持仓
        basis_err = f"{type(e).__name__}: {str(e)[:140]}"

    start = (date.fromisoformat(trade_date) - timedelta(days=RECEIPT_DAYS)).isoformat()
    items, errors = [], []
    for code in want:
        if code not in meta:
            errors.append(f"{code}: 不在本端点的品种清单里(可选:{','.join(v[0] for v in ALL_VARIETIES)})")
            continue
        _c, name, use = meta[code]
        ths = cont.get(f"{code.lower()}9999")
        if not ths:
            errors.append(f"{code} {name}: 主连代码表里没有这个品种(改名 / 下市?)")
            continue
        row: dict = {"code": code, "name": name, "use": use, "thscode": ths,
                     "trade_date": trade_date, "basis_sites": []}

        p = pos_by_code.get(code)
        if p:
            # 🔴 main_change_ratio 是**小数**(实测 -0.02018 = −2.02%):统一乘 100 折成百分比再给下游,
            #    否则页面上会出现「−0.02%」这种把跌 2% 说成几乎没动的读数 —— 而且看着完全正常。
            ratio = _num(p.get("main_change_ratio"))
            row.update({
                "main_close": _num(p.get("main_close_price")),
                "change_pct": round(ratio * 100, 2) if ratio is not None else None,
                "volume": _num(p.get("volume")),
                "volume_change": _num(p.get("volume_change")),
                "long_position": _num(p.get("long_position")),
                "short_position": _num(p.get("short_position")),
                "net_position": _num(p.get("net_position")),
                "net_position_change": _num(p.get("net_position_change")),
                "capital_flow": _num(p.get("capital_flow")),
                "twenty_day_avg_price": _num(p.get("twenty_day_avg_price")),
            })
        else:
            errors.append(f"{code} {name}: {trade_date} 的品种持仓里没有它,价格 / 持仓留空")

        bl = basis_by_ticker.get(f"{code.lower()}9999") or []
        if bl:
            first = bl[0]
            row["spot_price"] = _num(first.get("spot_price"))
            row["spot_site"] = str(first.get("reference_site") or "")
            row["spot_date"] = str(first.get("spot_publish_date") or "")
            row["basis"] = _num(first.get("close_basis"))
            row["basis_rate"] = _num(first.get("close_basis_rate"))
            row["basis_sites"] = [{"site": str(x.get("reference_site") or ""), "spot": _num(x.get("spot_price")),
                                   "basis": _num(x.get("close_basis")), "basis_rate": _num(x.get("close_basis_rate"))}
                                  for x in bl]
        elif basis_err:
            row["basis_error"] = basis_err

        try:
            wr = _api_get("/api/futures/warehouse-receipts/historical",
                          {"thscode": ths, "start_date": start, "end_date": trade_date}, timeout=25)
            pts = [x for x in ((wr or {}).get("item") or []) if _num(x.get("amount")) is not None]
            if pts:
                last, first_pt = pts[-1], pts[0]
                row["receipt_amount"] = _num(last.get("amount"))
                row["receipt_date"] = str(last.get("date") or "")
                row["receipt_change"] = _num(last.get("amount_change"))
                row["receipt_change_span"] = _num(last.get("amount")) - _num(first_pt.get("amount")) \
                    if _num(first_pt.get("amount")) is not None else None
                row["receipt_span_days"] = RECEIPT_DAYS
                row["receipt_points"] = len(pts)
            else:
                errors.append(f"{code} {name}: 近 {RECEIPT_DAYS} 天没有仓单数据")
        except Exception as e:  # noqa: BLE001 — 逐品种隔离
            errors.append(f"{code} {name}: 仓单取数失败 {type(e).__name__}: {str(e)[:120]}")

        # 基差率走势(近 180 天):单点基差看不出"走阔还是收敛";早期行缺收盘价的要**丢掉**,
        # 丢掉多少如实记 —— 不丢的话图上会出现一串 0,看着像"基差归零"。
        bstart = (date.fromisoformat(trade_date) - timedelta(days=BASIS_HISTORY_DAYS)).isoformat()
        try:
            bh = _api_get("/api/futures/basis/historical",
                          {"thscode": ths, "start_date": bstart, "end_date": trade_date}, timeout=25)
            # 🔴 实测(2026-10-16):这个接口**忽略 start_date/end_date、返回全量历史**(碳酸锂 800+ 点、
            #    沪锡 1200+ 点 ⇒ 画出来是五年的线团)。所以窗口必须**自己裁**:只留 bstart 之后的点。
            #    ISO 日期字符串可以直接比大小,不需要解析成日期对象。
            pts, dropped = [], 0
            for x in (bh or {}).get("item") or []:
                rate = _num(x.get("close_basis_rate"))
                d = str(x.get("date") or "")
                if rate is None or not d:
                    dropped += 1
                    continue
                if d < bstart:
                    continue          # 窗口外:丢弃但**不计入 dropped**(dropped 记的是"数据本身不合格")
                pts.append([d, round(rate, 2)])
            if pts:
                row["basis_history"] = pts
                row["basis_history_days"] = BASIS_HISTORY_DAYS
                row["basis_history_dropped"] = dropped
                # 🔴 走势图用的是**单一现货基准序列**,而表内基差率取的是"多地区基准的第一条":
                #    两者在有的品种上不是同一个地区(实测纯碱:表 18.96%@华北 / 走势末点 1.38%)。
                #    差值带出来,由映射层如实标注 —— 不标的话,读者会以为图坏了,或者更糟:把两个数当同一个读数。
                last_rate = pts[-1][1]
                if row.get("basis_rate") is not None:
                    row["basis_rate_vs_history"] = round(row["basis_rate"] - last_rate, 2)
            elif (bh or {}).get("item"):
                errors.append(f"{code} {name}: 基差历史 {len((bh or {}).get('item') or [])} 行里没有一个有基差率")
        except Exception as e:  # noqa: BLE001 — 逐品种隔离
            errors.append(f"{code} {name}: 基差历史取数失败 {type(e).__name__}: {str(e)[:120]}")

        items.append(row)

    # 席位持仓(期货公司会员口径):每 5 个品种一次调用(接口上限 5 个/次)。
    # 🔴 这是**会员席位**的多空,不是全市场持仓;只看"谁在做多/做空"的结构,不做净多净空的绝对值比较。
    for i in range(0, len(want), 5):
        chunk = [c for c in want[i:i + 5] if c in meta]
        if not chunk:
            continue
        try:
            sp = _api_get("/api/futures/positions/company-variety-daily",
                          {"date": trade_date, "varieties": ",".join(chunk)}, timeout=25)
            by_var: dict[str, list[dict]] = {}
            for r in (sp or {}).get("item") or []:
                by_var.setdefault(str(r.get("variety_code") or ""), []).append(r)
            for row in items:
                rows_c = by_var.get(str(row["code"]))
                if not rows_c:
                    continue
                ranked = [x for x in rows_c if isinstance(x.get("net_position"), (int, float))]
                top_long = sorted(ranked, key=lambda x: -float(x["net_position"]))[:3]
                top_short = sorted(ranked, key=lambda x: float(x["net_position"]))[:3]
                row["seat_top_long"] = [{"company": str(x.get("company_name") or ""), "net": int(x["net_position"])} for x in top_long]
                row["seat_top_short"] = [{"company": str(x.get("company_name") or ""), "net": int(x["net_position"])} for x in top_short]
                row["seat_count"] = len(rows_c)
        except Exception as e:  # noqa: BLE001 — 逐批隔离:席位拿不到不影响价格 / 仓单 / 基差
            errors.append(f"席位持仓({','.join(chunk)}): {type(e).__name__}: {str(e)[:120]}")

    if not items:
        raise ChainFuturesError("产业链期货:一个品种都没取到:" + "; ".join(errors)[:200])
    return {"today": today, "trade_date": trade_date, "items": items, "errors": errors, "notes": notes,
            "chains": [{"chain": c, "codes": [v[0] for v in vs]} for c, vs in CHAINS],
            "source": "同花顺官方数据 API(fuyao.aicubes.cn):主连目录 + 品种日持仓 + 主连基差 + 历史仓单",
            "guard": CHAIN_GUARD}


def chain_missing_hint() -> str:
    """没配 Key / 出口时给调用方的说明(不抛异常,便于页面显示"未接入"而不是"取数失败")。"""
    return ("同花顺官方数据 API 未接入(FUYAO_API_KEY / VRA_CN_EGRESS_PROXY 未配置):"
            "这条小栏目需要官方 Key,配置方式见 sources/fuyao.py 模块说明")


__all__ = ["cn_futures_chain", "CHAINS", "ALL_VARIETIES", "ChainFuturesError", "FuyaoNotConfigured",
           "chain_missing_hint", "CHAIN_GUARD"]
