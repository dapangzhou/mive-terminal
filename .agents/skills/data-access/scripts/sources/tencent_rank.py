"""腾讯自选股行情网关(proxy.finance.qq.com 的 rank 榜单接口):全市场个股快照 + 板块榜。零鉴权。

为什么用它:原来看板依赖的东财 push2 / push2ex 在本部署(腾讯云首尔出口)对境内被风控成片不可达
(见 deploy/README.md 的数据通路表),而腾讯这两条 rank 接口实测稳定:
  - getBoardRankList board_code=aStock —— 沪深京 A 股全市场快照,单页最多 200 条(实测 count=300 报
    "参数错误:count too large"),按 offset 翻页,total 约 5400 只;
  - getRank board_type=all —— 全部板块,实测 991 个:一级行业 BK-HY-1(31)/二级行业 BK-HY-2(124)/
    概念 BK-GN 与 BK-GN-FG(805,有交叉)/地域 BK-DY(31)。

字段口径(2026-10-15 实测,单位经与茅台/中际旭创逐只核对):
  - turnover 成交额(万元);zsz / ltsz 总市值 / 流通市值(**亿元**);
  - zljlr 主力净流入(万元)、zllr / zllc 主力流入 / 流出(万元)、zljlr_d5 / zljlr_d20 5 日 / 20 日主力净额;
  - zdf 涨跌幅(%)、zd 涨跌额、zxj 最新价、hsl 换手率、lb 量比、zf 振幅、pe_ttm 市盈率 TTM;
  - zdf_d5 / zdf_d10 / zdf_d20 / zdf_d60 多周期涨跌幅(%);
  - stock_type:个股 GP-A / GP-A-CYB / GP-A-KCB / GP-A-BJ,板块 BK-HY-1 / BK-HY-2 / BK-GN / BK-GN-FG / BK-DY;
  - 板块 zgb = "上涨家数/成分总数";lzg = 领涨股 {code, name, zxj, zdf}。

涨停 / 跌停判定不用涨跌幅近似,而是**按昨收算出的涨跌停价与最新价逐分比对**(A 股涨跌停价 = 昨收 ×
(1±幅度) 四舍五入到分;低价股按涨跌幅看会有 ±0.2% 的取整误差,比如 2.03 元涨停价 2.23 元只涨 9.85%)。
昨收 = 最新价 − 涨跌额,是快照自带的口径,不另取。

🔴 只做客观榜单与统计的原料(家数、成交额、主力净额),不含任何评分 / 推荐 / 预测。
🔴 拿不到就是拿不到:缺字段按 None 返回,调用方按 None 处理,不用 0 冒充。
"""
from __future__ import annotations

import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import UA  # noqa: E402
from sources import prices  # noqa: E402
from sources._http import http_get, http_json  # noqa: E402

MARKET_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
BOARD_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank"
PAGE_SIZE = 200          # 实测上限:300 起报 "参数错误:count too large"
MAX_PAGES = 40           # 兜底:全市场 5400 只 = 27 页;40 页足够,防止上游 total 异常导致死循环
_HEADERS = {"User-Agent": UA, "Referer": "https://stockapp.finance.qq.com/mstats/"}

# 板块类型前缀 → 归类。BK-GN-FG 实测与 BK-GN 有同一 code 的交叉条目,按 code 去重后归概念。
BOARD_KINDS = {"industry": ("BK-HY-1", "BK-HY-2"), "concept": ("BK-GN", "BK-FG"), "region": ("BK-DY",)}

BOARD_NAMES = {"GP-A": "主板", "GP-A-CYB": "创业板", "GP-A-KCB": "科创板", "GP-A-BJ": "北交所"}


class TencentRankError(RuntimeError):
    """腾讯 rank 接口报错 / 结构异常。"""


def _num(v: object) -> Optional[float]:
    """'1.23' / 1.23 → 1.23;'' / '-' / None / 非数 → None(不用 0 冒充)。"""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v or "").strip().replace(",", "")
    if not s or s in ("-", "--"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _yuan(v: object, scale: float) -> Optional[float]:
    """上游金额字段(给定倍数换算成元);缺值回 None。"""
    x = _num(v)
    return None if x is None else round(x * scale, 2)


def _rank(url: str, params: dict, *, timeout: int = 15) -> dict:
    d = http_json(url, params=params, headers=_HEADERS, timeout=timeout)
    if not isinstance(d, dict) or d.get("code") != 0:
        msg = (d or {}).get("msg") if isinstance(d, dict) else ""
        raise TencentRankError(f"腾讯 rank 接口返回异常:{str(msg or d)[:160]}")
    return d.get("data") or {}


def _board_kind(stock_type: str) -> str:
    for kind, prefixes in BOARD_KINDS.items():
        if str(stock_type).startswith(prefixes):
            return kind
    return "other"


def _limit_pct(board: str, name: str) -> float:
    """该股的涨跌停幅度阈值(%):北交所 30 / 创业板与科创板 20 / 主板 ST 5 / 其余 10。"""
    if board == "北交所":
        return 30.0
    if board in ("创业板", "科创板"):
        return 20.0
    return 5.0 if "ST" in str(name).upper() else 10.0


def normalize_stock(it: dict) -> dict:
    """一条个股快照 → 统一形状(金额元 / 市值元;涨跌停按涨跌停价逐分判定)。"""
    board = BOARD_NAMES.get(str(it.get("stock_type", "")), "")
    name = str(it.get("name", ""))
    price, change = _num(it.get("zxj")), _num(it.get("zd"))
    limit_pct = _limit_pct(board, name)
    # 昨收只能从"现价 − 涨跌额"倒推;涨跌停价按**交易所口径**(四舍五入到分,不是 Python round 的
    # 银行家舍入 —— 见 sources/prices.py 开头:10% 档 100 元以下有 131 个价位会差 1 分,封板的票会被算成没封)
    prev_close = prices.cent_diff(price, change)
    limit_price, down_price = prices.limit_prices(prev_close, limit_pct)
    return {
        "code": str(it.get("code", "")), "name": name, "board": board,
        "price": price, "pct": _num(it.get("zdf")), "change": change, "prev_close": prev_close,
        "limit_price": limit_price, "limit_down_price": down_price,
        "is_limit_up": prices.at_price(price, limit_price),
        "is_limit_down": prices.at_price(price, down_price),
        # 委托买一价 = 跌停价 ⇒ 封跌停(卖不出去);用买一价能区分"封死"与"只是跌到过"
        "amount": _yuan(it.get("turnover"), 1e4),
        "volume": _num(it.get("volume")), "turnover_rate": _num(it.get("hsl")), "volume_ratio": _num(it.get("lb")),
        "amplitude": _num(it.get("zf")), "pe_ttm": _num(it.get("pe_ttm")),
        "total_cap": _yuan(it.get("zsz"), 1e8), "float_cap": _yuan(it.get("ltsz"), 1e8),
        "main_net": _yuan(it.get("zljlr"), 1e4), "main_in": _yuan(it.get("zllr"), 1e4), "main_out": _yuan(it.get("zllc"), 1e4),
        "pct_d5": _num(it.get("zdf_d5")), "pct_d10": _num(it.get("zdf_d10")), "pct_d20": _num(it.get("zdf_d20")), "pct_d60": _num(it.get("zdf_d60")),
    }


def normalize_board(it: dict) -> dict:
    """一个板块 → 统一形状(金额:元;主力净额:元)。zgb "上涨/成分总数"。"""
    up = total = None
    raw_gb = str(it.get("zgb", "") or "")
    if "/" in raw_gb:
        a, _, b = raw_gb.partition("/")
        up_f, total_f = _num(a), _num(b)
        up = int(up_f) if up_f is not None else None
        total = int(total_f) if total_f is not None else None
    lzg = it.get("lzg") if isinstance(it.get("lzg"), dict) else {}
    return {
        "code": str(it.get("code", "")), "name": str(it.get("name", "")),
        "kind": _board_kind(str(it.get("stock_type", ""))), "stock_type": str(it.get("stock_type", "")),
        "pct": _num(it.get("zdf")), "change": _num(it.get("zd")),
        "amount": _yuan(it.get("turnover"), 1e4),
        "main_net": _yuan(it.get("zljlr"), 1e4),
        "main_net_5d": _yuan(it.get("zljlr_d5"), 1e4),
        "main_net_20d": _yuan(it.get("zljlr_d20"), 1e4),
        "main_in": _yuan(it.get("zllr"), 1e4), "main_out": _yuan(it.get("zllc"), 1e4),
        "pct_d5": _num(it.get("zdf_d5")), "pct_d20": _num(it.get("zdf_d20")), "pct_d60": _num(it.get("zdf_d60")),
        "turnover_rate": _num(it.get("hsl")), "volume_ratio": _num(it.get("lb")),
        "total_cap": _yuan(it.get("zsz"), 1e8), "float_cap": _yuan(it.get("ltsz"), 1e8),
        "up_count": up, "member_count": total,
        "leader": str(lzg.get("name", "") or ""), "leader_pct": _num(lzg.get("zdf")),
    }


def _paged(url: str, base: dict, *, max_pages: int, workers: int) -> tuple[list[dict], int, list[int]]:
    """按第一页实际回了多少推进翻页;单页失败不拖垮整体,失败页号原样返回。"""
    first = _rank(url, base)
    items = list(first.get("rank_list") or [])
    total = int(_num(first.get("total")) or len(items))
    page_size = len(items) or PAGE_SIZE
    pages = min(max_pages, max(1, -(-total // page_size)))
    failed: list[int] = []
    if pages > 1:
        def fetch(p: int) -> list[dict]:
            d = _rank(url, {**base, "offset": str(p * page_size)})
            return list(d.get("rank_list") or [])

        outs: dict[int, list[dict]] = {}
        with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
            futs = {ex.submit(fetch, p): p for p in range(1, pages)}
            for fut, p in futs.items():
                try:
                    outs[p] = fut.result()
                except Exception:  # noqa: BLE001  单页失败记下,其余页照常
                    failed.append(p)
        for p in sorted(outs):
            items += outs[p]
    out, seen = [], set()
    for it in items:
        code = str(it.get("code", ""))
        if not code or code in seen:
            continue
        seen.add(code)
        out.append(it)
    return out, total, sorted(failed)


#: 全市场快照的**跨进程共享缓存**(秒):一次冷页面有 6 个端点各拉一遍 27 页快照 —— 实测同一屏重复 6 倍。
#: 60 秒对"此刻快照"这一口径够用(与页面上的「此刻快照」标注同义),把对腾讯的重复请求压到 1/6。
#: 设 0 = 关掉(回到逐次直取;本机开发 / 测试用)。
SNAPSHOT_TTL_ENV = "VRA_SNAPSHOT_TTL_SEC"
SNAPSHOT_CACHE_NAME = "tencent_market_snapshot.json"
SNAPSHOT_LOCK_WAIT_SEC = 12.0


def _snapshot_ttl() -> float:
    raw = (os.environ.get(SNAPSHOT_TTL_ENV) or "").strip()
    if raw:
        try:
            return max(0.0, float(raw))
        except ValueError:
            pass
    return 60.0


def _fetch_snapshot(base: dict, max_pages: int, workers: int) -> dict:
    raw, total, failed = _paged(MARKET_RANK_URL, base, max_pages=max_pages, workers=workers)
    rows = [normalize_stock(it) for it in raw]
    if not rows:
        raise TencentRankError("腾讯全市场快照一页都没拿到")
    return {"rows": rows, "total": max(total, len(rows)), "failed_pages": failed}


def cn_market_snapshot(max_pages: int = MAX_PAGES, workers: int = 6) -> dict:
    """沪深京 A 股全市场快照:{rows:[…], total, pages, failed_pages}。

    有失败页时 total 是上游报的全市场数、rows 少于它 —— 少了页数就要由调用方标 partial,不能当全市场。

    🔴 **跨进程共享缓存**(默认 60 秒,`VRA_SNAPSHOT_TTL_SEC` 可调、0 = 关):同一台机器上先拿到锁的取数进程
       去拉一次,其余进程等缓存 —— 老实现是一次冷页面把 27 页快照拉 6 遍(六个端点各一遍)。
       带 `shared_cache_age_sec` 回来(这份快照是几秒前取的),要写进说明的地方就写。
    ⚠️ 只在**默认参数**下共享:换了 max_pages / workers 的调用方直接自己拉(缓存键不带这两个,免得串味)。
    """
    base = {"_appver": "11.17.0", "board_code": "aStock", "sort_type": "price", "direct": "down", "offset": "0", "count": str(PAGE_SIZE)}
    ttl = _snapshot_ttl()
    if ttl <= 0 or (max_pages, workers) != (MAX_PAGES, 6):
        return _fetch_snapshot(base, max_pages, workers)

    from sources import disk_cache

    entry = disk_cache.read(SNAPSHOT_CACHE_NAME)
    age = time.time() - float((entry or {}).get("fetched_at_ts") or 0)
    if entry and age <= ttl:
        return {**(entry.get("snap") or {}), "shared_cache_age_sec": round(age, 1)}

    with disk_cache.single_flight(SNAPSHOT_CACHE_NAME, stale_sec=max(30.0, SNAPSHOT_LOCK_WAIT_SEC * 3)) as mine:
        if mine:
            snap = _fetch_snapshot(base, max_pages, workers)
            disk_cache.write(SNAPSHOT_CACHE_NAME, {"fetched_at_ts": time.time(), "snap": snap})
            return {**snap, "shared_cache_age_sec": 0.0}
        # 别人正在拉:等他把缓存写出来(等到就省一遍 27 页;等不到自己拉,绝不空手)
        deadline = time.time() + SNAPSHOT_LOCK_WAIT_SEC
        while time.time() < deadline:
            time.sleep(0.4)
            entry = disk_cache.read(SNAPSHOT_CACHE_NAME)
            age = time.time() - float((entry or {}).get("fetched_at_ts") or 0)
            if entry and age <= ttl:
                return {**(entry.get("snap") or {}), "shared_cache_age_sec": round(age, 1)}
        return _fetch_snapshot(base, max_pages, workers)


def main_net_rank(top_n: int = 20) -> dict:
    """个股**主力净额**榜(全市场快照口径):{inflow:[…], outflow:[…], total}。

    🔴 口径=腾讯快照的 `zljlr`(主力净流入,元):**不是**东财「主力净额(超大单 + 大单)」,两者不能互相接;
       页面与提示词里都按"腾讯口径"写。零额外请求:数据来自**已经取过的全市场快照**(共享缓存)。
    少了页数(failed_pages)由调用方标 partial —— 那时榜是"近似的前 N",不能当全市场结论。
    """
    snap = cn_market_snapshot()
    rows = [r for r in snap["rows"] if r.get("main_net") is not None]
    known = sorted(rows, key=lambda r: r["main_net"], reverse=True)
    n = max(1, int(top_n))
    # 🔴 按**净额正负**切,不按榜单头尾:条数少于 top_n 时 `known[:n]` 会把净流出也塞进「流入居前」
    #    (第一版就这么错的,被测试逮住)。正好为 0 的既不算流入也不算流出。
    inflow = [r for r in known if r["main_net"] > 0][:n]
    outflow = [r for r in known if r["main_net"] < 0][-n:][::-1]
    return {"inflow": inflow, "outflow": outflow, "total": snap["total"],
            "failed_pages": snap.get("failed_pages") or [], "snapshot_age_sec": snap.get("shared_cache_age_sec")}


def cn_board_rank(kind: str = "all", workers: int = 5, max_pages: int = 10) -> dict:
    """板块榜:{rows:[…], total, failed_pages}(按 turnover 降序拉全量后本地归类 / 排序)。

    kind: all / industry / concept / region。上游只认 turnover / price / volume 三种排序
    (sort_type=zljlr 实测报 "参数错误"),所以资金流排序在本地做。
    """
    if kind != "all" and kind not in BOARD_KINDS:
        raise ValueError(f"kind 只能是 all / {' / '.join(BOARD_KINDS)}")
    base = {"board_type": "all", "sort_type": "turnover", "direct": "down", "offset": "0", "count": str(PAGE_SIZE)}
    raw, _total, failed = _paged(BOARD_RANK_URL, base, max_pages=max_pages, workers=workers)
    rows = [normalize_board(it) for it in raw]
    if kind != "all":
        rows = [r for r in rows if r["kind"] == kind]
    if not rows:
        raise TencentRankError(f"腾讯板块榜没拿到(kind={kind})")
    return {"rows": rows, "total": len(rows), "failed_pages": failed}


def quote_snapshot(codes: list[str], timeout: int = 10) -> dict[str, dict]:
    """腾讯行情快照(GBK 文本接口,批量):{code: {name, price, prev_close, pct}}。

    字段序号是腾讯文本协议的老约定:1 名称 / 3 最新价 / 4 昨收 / 32 涨跌幅。解析不出的代码不进结果,
    调用方按缺处理(不编造)。
    """
    if not codes:
        return {}
    body = http_get("https://qt.gtimg.cn/q=" + ",".join(codes), headers={"User-Agent": UA, "Referer": "https://gu.qq.com/"}, timeout=timeout)
    text = body.decode("gbk", "replace") if isinstance(body, bytes) else str(body)
    out: dict[str, dict] = {}
    for line in text.split(";"):
        line = line.strip()
        if not line.startswith("v_") or "=" not in line:
            continue
        key, _, payload = line.partition("=")
        parts = payload.strip().strip('"').split("~")
        if len(parts) < 33:
            continue
        out[key[2:]] = {"name": parts[1], "price": _num(parts[3]), "prev_close": _num(parts[4]), "pct": _num(parts[32])}
    return out
