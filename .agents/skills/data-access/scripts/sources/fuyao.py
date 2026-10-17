"""同花顺官方金融数据 API(fuyao.aicubes.cn)客户端:给"本机不可达 / 没有官方口径"的缺口提供结构化数据。

鉴权与出口**都是部署侧配置,缺任何一个就整段跳过**(不改变原有取数路径):
  - `FUYAO_API_KEY`:在 https://fuyao.aicubes.cn/admin 用同花顺账号签发,只进 `/etc/vibe-research.env`(不进仓库)。
  - `VRA_CN_EGRESS_PROXY`:socks5h:// 出口(与 RSS 境内源共用同一个变量/隧道)。
    首尔本机直连该域名是**黑洞**(实测 12 秒超时),经出口 2.5 秒通;
    上海那台(生产里执行 `egress=cn` 端点的地方)直连 0.16 秒,不需要代理。

契约:GET /api/…,请求头 `X-api-key`;响应信封 `{code,message,data}` —— **code==0 才是成功**;
限流是 HTTP 429 或 code=4001(官方口径:别立即连续重试)。
日期口味不统一:池子收 `YYYYMMDD`,统计收 `YYYY-MM-DD` —— 由本模块归一。
"""
from __future__ import annotations

import os
from typing import Optional

from sources._http import http_get

BASE = "https://fuyao.aicubes.cn"
KEY_ENV = "FUYAO_API_KEY"
PROXY_ENV = "VRA_CN_EGRESS_PROXY"


class FuyaoNotConfigured(RuntimeError):
    """没配 Key(或没配出口又直连不通)。调用方应当**保持原有行为**,别当成取数失败。"""


def configured() -> bool:
    return bool((os.environ.get(KEY_ENV) or "").strip())


def _proxy() -> Optional[dict]:
    url = (os.environ.get(PROXY_ENV) or "").strip()
    if not url:
        return None
    if not url.startswith("socks5h://"):
        raise RuntimeError(f"{PROXY_ENV} 只接受 socks5h:// 地址;收到:{url[:40]!r}")
    return {"http": url, "https": url}


def _fmt(date: str, style: str) -> str:
    """交易日归一:接受 YYYYMMDD / YYYY-MM-DD,按各接口口味输出。"""
    d = str(date or "").strip()
    if len(d) == 8 and d.isdigit():
        iso = f"{d[:4]}-{d[4:6]}-{d[6:]}"
    else:
        iso = d
    return iso if style == "iso" else iso.replace("-", "")


def _api_get(path: str, params: Optional[dict] = None, timeout: int = 15) -> object:
    key = (os.environ.get(KEY_ENV) or "").strip()
    if not key:
        raise FuyaoNotConfigured(f"未配置 {KEY_ENV}(同花顺官方数据 API 的 Key)")
    r = http_get(f"{BASE}{path}", params=params, headers={"X-api-key": key, "Accept": "application/json"},
                 timeout=timeout, ext="json", proxies=_proxy())
    if r.status_code == 429:
        raise RuntimeError("同花顺官方 API 限流(HTTP 429):稍后再试,不要立即重试")
    r.raise_for_status()
    doc = r.json()
    if not isinstance(doc, dict) or doc.get("code") != 0:
        raise RuntimeError(f"同花顺官方 API 返回 code={doc.get('code') if isinstance(doc, dict) else '?'}:{str(doc.get('message') if isinstance(doc, dict) else '')[:80]}")
    return doc.get("data")


def _items(data: object) -> list:
    """信封里的列表:池子类接口放在 data.item,分页信息在同级 pagination。"""
    if isinstance(data, dict):
        items = data.get("item")
        return items if isinstance(items, list) else []
    return data if isinstance(data, list) else []


def limit_up_statistics(date: str) -> dict:
    """涨停市场统计:封板率 / 涨停打开家数(=炸板数,与炸板池同口径,实测都是 7) / 涨停家数 /
    触及涨停家数 / 连板档位分布与晋级率(page_boards) / 精确连板家数(exact_boards)。
    🔴 别把它当"交易日的完整事实":封板率等是**盘中实时**值,收盘后才定。"""
    data = _api_get("/api/a-share/special-data/limit-up-statistics", {"date": _fmt(date, "iso")})
    return data if isinstance(data, dict) else {}


def limit_break_pool(date: str) -> list[dict]:
    """炸板池(曾涨停后打开):每只带 open_times(炸板次数) / 换手 / 成交额。"""
    return _items(_api_get("/api/a-share/special-data/limit-break-pool", {"date": _fmt(date, "compact")}))


def _thscode(code: str) -> str:
    """6 位代码 → 官方 thscode(`600519.SH` / `000001.SZ` / `830799.BJ`)。

    交易所归属**用仓库既有的 `norm_ticker` 判定**,不在这里按号段猜 —— 猜错会静默拿到另一只标的的数据。
    """
    from common import norm_ticker
    digits, market = norm_ticker(code)
    suffix = {"SH": "SH", "SZ": "SZ", "BJ": "BJ"}.get(str(market).upper())
    if not suffix:
        raise ValueError(f"不认识的交易所 {market!r}(代码 {code})")
    return f"{digits}.{suffix}"


def valuation_snapshot(codes: Optional[list] = None) -> dict:
    """个股估值快照(同花顺官方口径):PE_TTM / PE_MRQ / PB_MRQ / PS_TTM / PCF_TTM。

    入参接受 6 位代码或带后缀的 thscode,返回按 **6 位代码**索引的 {ticker: 指标行}。
    🔴 只给**最新快照**(没有历史与分位 —— 要历史分位走 baostock 的估值序列);
    官方**不补零**:上游空值是 null,**负值原样返回**(亏损股的 PE 为负,别按"越低越便宜"读)。
    接口上限 100 只(超出报 code=1003);目标不在 A 股代码表报 code=3001。
    """
    wanted = [c for c in list(codes or []) if str(c).strip()]
    if not wanted:
        raise ValueError('codes 必填:--args \'{"codes": ["600519", "000001"]}\'(6 位代码或 600519.SH 都收)')
    ths = [str(c) if "." in str(c) else _thscode(str(c)) for c in wanted[:100]]
    data = _api_get("/api/a-share/valuations/snapshot", {"thscodes": ",".join(ths)})
    out: dict = {}
    for it in _items(data):
        if isinstance(it, dict) and it.get("ticker"):
            out[str(it["ticker"])] = it
    return out


def limit_up_ladder() -> list[dict]:
    """连板天梯:**近 30 个交易日**的梯队矩阵(逐日一档) —— dataapi 那条路没有这个。

    每项 `{date, boards: {two_board: {  [ {thscode, ticker, name, board_num, seal_nextday, sign_level} ], … }}}`,
    档位固定 six 档:two_board / three_board / four_board / five_board / six_board / seven_over。
    🔴 `seal_nextday`(次日是否封住)**只有对已经过去的交易日才有值** —— 最新一天的通常是 null,
    别把它当"次日没封"。矩阵是"过去 30 天"的口径,当天的连板家数看 `limit_up_statistics().exact_boards`。
    """
    return _items(_api_get("/api/a-share/special-data/limit-up-ladder"))


def sentiment_extras(date: str) -> dict:
    """打板情绪的三个官方派生量(给情绪块用):封板率 / 涨停打开家数 / 连板家数与晋级率。

    - `seal_rate`:封板率(0~1,**盘中是实时值**,收盘后才定);
    - `open_stock_count`:涨停打开家数(= 炸板数,与炸板池同口径);
    - `page_boards[]`:连板档位(stock_count + promotion_rate 晋级率,one/two/…/five_plus);
    - `exact_boards[]`:精确连板家数(board_num + stock_count)。
    """
    return limit_up_statistics(date)


def break_stats(date: str) -> tuple[Optional[int], list[dict], list[str]]:
    """炸板数(官方口径)+ 炸板明细 + notes —— 补的就是文档里那句"炸板数没有可达替代源"。

    🔴 拿不到时返回 **None**(不写 0):「今天没炸板」与「这次没取到」必须分得开。
    Key 没配 = 抛 `FuyaoNotConfigured`,调用方保持原样(缺口如实记,不冒充有源)。
    """
    notes: list[str] = []
    rows: list[dict] = []
    count: Optional[int] = None
    try:
        rows = limit_break_pool(date)
        notes.append(f"炸板池:同花顺官方接口(近 {len(rows)} 只,含炸板次数 open_times)")
    except FuyaoNotConfigured:
        raise
    except Exception as e:  # noqa: BLE001  单段失败不拖垮另一段
        notes.append(f"炸板池明细没取到({type(e).__name__}: {str(e)[:80]})")
    try:
        st = limit_up_statistics(date)
        v = st.get("open_stock_count")
        if v is not None:
            count = int(v)
            notes.append("炸板数:同花顺官方统计 open_stock_count(与炸板池同口径)")
    except FuyaoNotConfigured:
        raise
    except Exception as e:  # noqa: BLE001
        notes.append(f"炸板数统计没取到({type(e).__name__}: {str(e)[:80]})")
    if count is None and rows:
        count = len(rows)
        notes.append("炸板数:官方统计没回,按炸板池明细计数")
    return count, rows, notes
