"""大宗温度计(注册表第 13 层产业温度计的原材料维度):研究标的上游的原料价格,按产业标签挂载。

两个端点(看板信息源移植第 3 项,2026-08-24;2026-10-15 换可达源):
  - cn_commodity_futures(tag ai_compute):上期所官方逐日行情(沪铜 / 沪锡 / 沪铝 / 沪镍,主力合约口径),
    每个品种给最新收盘 + 1 日 / 约 1 周 / 约 1 月涨跌。原走新浪连续合约(stock2.finance.sina.com.cn,本部署不可达)。
    这些是 PCB 铜箔、焊料、散热结构件、MLCC 电极的成本输入;工业硅(广期所)本部署拿不到,如实记 errors。
  - dram_spot_thermo(tag storage_memory):DDR5 / DDR4 / NAND 现货价。2026-10-15 起**主源换官方页**
    (TrendForce 公开现货页,零鉴权;旧路径是社区仓转录,其中 DDR4 一条已 404);社区转录仓退居兜底与走势线。

🔴 读法护栏(原样进证据 note,报告里必须与数字同段):
  - 期货价 = **全市场定价,不是本公司采购价**;传导到毛利有季度级滞后 + 长约与套保平滑;单日波动是噪音,看 30 日方向。
  - 工业硅需求由光伏主导,对半导体是**弱信号**,别当半导体景气读。
  - DRAM 现货来自官方公开页,是**市场调研机构的现货指标**(不是交易所逐笔成交、不是目录价 / 长约价);
    DRAM 现货是 HBM 的**影子指标**(产能排挤联动),**不是 HBM 价格**——HBM 走年度长约,无公开现货价。

纪律:
  - 逐品种 / 逐数据源隔离失败,全失败才抛;解析不出任何一行 = 结构变了必须抛(不当"没数据")。
  - 资料陈旧(最新日期距今超过阈值)如实标进 note 并降级 partial,绝不外推、绝不用旧值冒充当前。
"""
from __future__ import annotations

import json
import re
import urllib.parse
from datetime import datetime, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

from sources._http import dump_json_bytes, record_raw

# 品种:(中文名, 单位, 用途 = 为什么它对这条产业链重要)
FUTURES = {
    "CU0": ("沪铜", "元/吨", "PCB 铜箔 / 铜缆 / 液冷管路 / 电力电缆"),
    "SN0": ("沪锡", "元/吨", "焊料凸点与 BGA 焊球(所有封装焊接)"),
    "AL0": ("沪铝", "元/吨", "液冷散热器 / 机箱 / 结构件"),
    "NI0": ("沪镍", "元/吨", "MLCC 电极浆料 / 合金"),
    "SI0": ("工业硅", "元/吨", "硅基半导体源头;⚠️ 需求由光伏主导,对半导体是弱信号"),
}
FUT_GUARD = ("读法:期货价是全市场定价不是本公司采购价;传导到毛利有季度级滞后并被长约与套保平滑;"
             "单日波动是噪音,看 30 日方向;工业硅需求由光伏主导,对半导体是弱信号")
DRAM_GUARD = ("读法:现货来自 TrendForce(DRAMeXchange 运营方)公开发布的现货页,是**市场调研机构的现货指标**、"
              "不是交易所逐笔成交价,也不是目录价与长约价;DRAM 现货是 HBM 的影子指标(产能排挤联动),"
              "不是 HBM 价格——HBM 走年度长约无公开现货价")
# 社区转录仓(仅剩 DDR5 / NAND TLC 两条有效序列;DDR4 那个仓 2026-10 已删库,该品类已由官方页覆盖)。
# 用途:① 官方页整页失败时兜底;② 给页面画走势线(官方页只给最新一段读数,不给历史序列)。
DRAM_SOURCES: list[dict[str, Any]] = [
    {"key": "DDR5", "url": "https://raw.githubusercontent.com/nlee756525/dram-prices/main/history.json",
     "path": "ddr5", "avg": "session_avg", "product": None},
    {"key": "NAND_TLC", "url": "https://raw.githubusercontent.com/nlee756525/dram-prices/main/history.json",
     "path": "tlc", "avg": "session_avg", "product": None},
]
DRAM_COMMUNITY_GUARD = ("读法:这段序列来自社区仓对 DRAMeXchange 的每日转录,**不是官方一手**(可能有转录误差与停更);"
                        "与官方页同源但不同经手方,只在同口径时可比,官方页可用时以官方为准")
#: 社区转录仓的**主机白名单**(显式)。URL 是模块里的常量,但常量也会被改 —— 这条"官方页失败时的兜底路径"
#: 若被改成指向任意地址,取数器就成了打内网的跳板 ⇒ 发请求前收一道边界:只允许 https + 白名单主机,
#: 且不许带凭据与端口。**不做 DNS 预解析**:那是给"不可信输入 URL"用的纵深防御(见 core/cdp.py),
#: 在这里既没有信息量(地址不是用户给的),又会把离线测试变成联网测试。
_DRAM_REPO_HOSTS = frozenset({"raw.githubusercontent.com"})


def _assert_repo_url(url: str) -> str:
    """社区仓地址过白名单(https + 固定主机 + 无凭据 / 端口);越界抛错,不静默换地址。"""
    p = urllib.parse.urlsplit(url)
    if p.scheme != "https" or p.hostname not in _DRAM_REPO_HOSTS or p.username or p.password or p.port:
        raise CommodityError(
            f"社区转录仓地址越出白名单(只允许 https://{'/'.join(sorted(_DRAM_REPO_HOSTS))},不带凭据与端口):{url[:120]}")
    return url
STALE_DAYS_FUT = 10     # 期货:超过 10 个自然日没有新交易日数据 = 异常(长假最多 9 天)
STALE_DAYS_DRAM = 14    # DRAM:官方页按交易日更新、NAND 页可能周更;超过 14 天视为陈旧

# ——— TrendForce 官方现货页(2026-10-15 接入)———
# 官方现货指标页(公开、零鉴权):DRAM 颗粒 / NAND 晶圆的最新 Session Average 与 Session Change。
# 🔴 为什么换官方:旧路径是社区仓转录(其中 DDR4 一条 2026-10 已 404),口径上"转录"也比"官方页"远一手。
#    官方页只给**最新一段**的读数、不给历史 —— 走势线继续由社区转录仓提供(两边分别标注,不混算)。
# 🔴 表结构:页面里有多个小表(颗粒 / 模组 / 晶圆……),每个小表前面有一行表头(首格 = "Item")。
#    解析必须**跟着表头走**:同一页里 "Session Average" 的列号在不同小表里不一样,
#    写死列号会把高/低读成均价 —— 而数字看着完全正常,没有任何报错。
TF_DRAM_SPOT = "https://www.trendforce.com/price/dram/dram_spot"
TF_FLASH_SPOT = "https://www.trendforce.com/price/flash/flash_spot"
# (key, 页面, 表内 Item 原文, 单位, 说明)——Item 原文与页面逐字一致;匹配不上如实记 errors,不猜近似的
TF_ITEMS: list[tuple[str, str, str, str, str]] = [
    ("DDR5_16Gb", TF_DRAM_SPOT, "DDR5 16Gb (2Gx8) 4800/5600", "美元/颗", "DDR5 主流颗粒(2Gx8;与 HBM 争产能的一侧)"),
    ("DDR4_16Gb", TF_DRAM_SPOT, "DDR4 16Gb (2Gx8) 3200", "美元/颗", "DDR4 主流颗粒(2Gx8;被 HBM / DDR5 排挤的一侧)"),
    ("DDR4_8Gb", TF_DRAM_SPOT, "DDR4 8Gb (1Gx8) 3200", "美元/颗", "DDR4 小容量颗粒(1Gx8)"),
    ("NAND_512Gb_TLC", TF_FLASH_SPOT, "512Gb TLC", "美元/颗", "NAND 晶圆现货(512Gb TLC;SSD 与企业级存储的上游)"),
    ("NAND_256Gb_TLC", TF_FLASH_SPOT, "256Gb TLC", "美元/颗", "NAND 晶圆现货(256Gb TLC)"),
]
WINDOW_POINTS = 120     # 期货:统计与 raw 共用的窗口(覆盖 30 日回看绰绰有余),保证每个证据数字都能从 raw_ref 复核
# 上期所官方逐日行情文件(全部品种一天一个文件;实测可达,见 deploy/README.md 的数据通路表)
SHFE_DAILY = "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx{date}.dat"
FUT_SESSIONS = 40       # 逐日取多少个交易日:30±5 日窗口要 ~24 个交易日,40 个留足长假余量


class CommodityError(RuntimeError):
    pass


def _sh_today(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(ZoneInfo("Asia/Shanghai"))).strftime("%Y-%m-%d")


_MONEY_RE = re.compile(r"^\$?([0-9]+(?:\.[0-9]+)?)$")


def _norm_date(s: object) -> Optional[str]:
    """'2026-08-24' 或 '8/21/2026' → ISO;都不是就 None(不猜)。"""
    s = str(s or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        try:
            datetime.fromisoformat(s)
            return s
        except ValueError:
            return None
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if not m:
        return None
    mo, dd, yy = (int(x) for x in m.groups())
    try:
        return datetime(yy, mo, dd).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _norm_price(v: object) -> Optional[float]:
    if isinstance(v, (int, float)):
        return float(v)
    m = _MONEY_RE.match(str(v or "").strip().replace(",", ""))
    return float(m.group(1)) if m else None


def _pct(new: float, old: float) -> Optional[float]:
    return round((new / old - 1) * 100, 2) if old else None


def _days_between(a: str, b: str) -> int:
    return (datetime.fromisoformat(b) - datetime.fromisoformat(a)).days


def _valid_point(d: object, v: object, today: str) -> Optional[tuple[str, float]]:
    """行级校验(Codex commodity-r1):日期必须真实且不晚于今天;价格必须是有限正数。任一不合格 → 丢这一行(不让整品种失败,也不让 inf / 负值 / 未来日进证据)。"""
    ds = _norm_date(d)
    if not ds or ds > today:
        return None
    try:
        fv = float(v)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    import math
    if not math.isfinite(fv) or fv <= 0:
        return None
    return (ds, fv)


def _back(series: list[tuple[str, float]], days: int, slack: int) -> Optional[tuple[str, float, int]]:
    """回看基点:在 [days-slack, days+slack] 里取**距目标最近**的历史点,返回 (基点日, 值, 实际跨度)。
    只往更早方向找会漏掉合格基点(Codex commodity-r3:周更序列 08-15 距今 6 天在 7±3 内,却因"必须 ≤ 目标日"被排除,
    退到 08-08 的 13 天又超容差 → 该指标凭空消失)。窗口内一个点都没有 → 返回最近的更早点供调用方记 skipped_windows。"""
    if len(series) < 2:
        return None
    latest_d = series[-1][0]
    inwin = [(d, v, _days_between(d, latest_d)) for d, v in series[:-1] if abs(_days_between(d, latest_d) - days) <= slack]
    if inwin:
        return min(inwin, key=lambda x: (abs(x[2] - days), -x[2]))  # 距目标最近;并列取更早的那个(跨度更足)
    older = [(d, v, _days_between(d, latest_d)) for d, v in series[:-1] if _days_between(d, latest_d) > days + slack]
    return older[-1] if older else None


# 窗口容差用**加法**不用倍数(Codex commodity-r2:2 倍容差下 60 天变化仍会被标成"约 30 日",note 写了实际跨度也消不掉字段名与展示标签的误导)
SPAN_SLACK = {7: 3, 30: 5}  # 7 日窗口最多认到 10 天,30 日窗口最多认到 35 天;超出 → 不生成该指标,记进 skipped_windows


def _stats(series: list[tuple[str, float]], today: str, stale_days: int) -> dict:
    latest_d, latest_v = series[-1]
    prev = series[-2] if len(series) >= 2 else None
    age = _days_between(latest_d, today)
    st: dict = {
        "date": latest_d, "price": latest_v, "n_points": len(series), "age_days": age, "stale": age > stale_days,
        "span": f"{series[0][0]}..{latest_d}", "skipped_windows": [],
    }
    if prev is not None:
        st["chg1_pct"] = _pct(latest_v, prev[1])
        st["chg1_basis"] = prev[0]
        st["chg1_gap_days"] = _days_between(prev[0], latest_d)  # 周更序列上"上一点"可能是 7 天前,如实标
    for days, key in ((7, "chg7"), (30, "chg30")):
        b = _back(series, days, SPAN_SLACK[days])
        if not b:
            continue
        bd, bv, gap = b
        if abs(gap - days) > SPAN_SLACK[days]:
            st["skipped_windows"].append({"window_days": days, "basis_date": bd, "actual_gap_days": gap})
            continue
        st[f"{key}_pct"] = _pct(latest_v, bv)
        st[f"{key}_basis"] = bd
        st[f"{key}_gap_days"] = gap
    return st


#: 上期所文件里没有的品种 → 官方主连日线(进程内缓存:同一次取数别重复问两遍)
_OFFICIAL_FUT_CACHE: dict = {}


def _official_futures_series(prod: str):
    """上期所逐日行情文件里没有的品种(广期所工业硅 / 多晶硅等):走同花顺官方**主连**日线。

    返回 [(date, close)] 或 None(取不到不抛:由调用方按缺口记 errors)。
    🔴 口径不同:主连是**连续合约**(换月不跳空),上期所那四个是"当日持仓量最大的主力合约" —— 两边各自的 note 写清楚。
    """
    if prod in _OFFICIAL_FUT_CACHE:
        return _OFFICIAL_FUT_CACHE[prod]
    got = None
    try:
        from sources.fuyao_pool import futures_main_series
        ser = futures_main_series(prod, limit=FUT_SESSIONS)
        if ser and ser.get("rows"):
            got = {"rows": [(r["date"], r["close"]) for r in ser["rows"]], "thscode": ser["thscode"], "name": ser["name"]}
    except Exception:  # noqa: BLE001  没配 Key / 限流 / 断网:当"拿不到",调用方记缺口
        got = None
    _OFFICIAL_FUT_CACHE[prod] = got
    return got


def cn_commodity_futures(symbols: str = "CU0,SN0,AL0,NI0,SI0", now: Optional[datetime] = None) -> dict:
    """主要工业品期货**主力合约**日线(交易所官方逐日行情):沪铜 / 沪锡 / 沪铝 / 沪镍(上期所)。

    🔴 源已换:原走 akshare 新浪连续合约日线(stock2.finance.sina.com.cn,本部署成片不可达;见 deploy/README.md
    的数据通路表)。现取**上期所官方逐日行情文件** kx{YYYYMMDD}.dat,逐日 40 个交易日、并发 12 —— 官方一手、
    零鉴权。口径从"新浪连续合约"变成"当日持仓量最大的主力合约收盘价":主力换月那天序列会跳一次(见 note)。
    🔴 工业硅 / 多晶硅(广期所)上期所文件里没有 ⇒ 退**同花顺官方主连**(`SIZL.GFE` / `PSZL.GFE`,最近 100 根日线);
    口径与那四个品种不同(主连=连续合约,换月不跳空),两边各自写在 `contract_note` 里。官方主连也没有时 SI 不编数,记进 errors。
    """
    from sources._http import http_get
    import re as _re

    today = _sh_today(now)
    want = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    # 逐日官方行情:40 个交易日(30±5 日窗口要 ~24 个交易日,留足长假余量)。
    # 交易日窗口**取自上证指数日线**(腾讯,已稳定可达)——不查深交所月历:月历接口在连通请求下会关连接。
    sessions: list[str] = []
    try:
        from sources.astock_ported import tencent_kline
        frame = tencent_kline("sh000001", period="day", adjust="", count=FUT_SESSIONS + 5)
        sessions = [str(r["date"])[:10] for r in frame.to_dict("records")][-FUT_SESSIONS:]
        if not sessions:
            raise CommodityError("上证指数日线为空,逐日行情窗口取不到")
    except CommodityError:
        raise
    except Exception as e:  # noqa: BLE001
        raise CommodityError(f"交易日窗口没取到(上证指数日线失败:{type(e).__name__}: {str(e)[:100]})") from e
    shfe_days: dict[str, dict] = {}
    from concurrent.futures import ThreadPoolExecutor

    def shfe_one(day: str):
        try:
            r = http_get(SHFE_DAILY.format(date=day.replace("-", "")), headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.shfe.com.cn/"}, timeout=25, ext="json")
            r.raise_for_status()
            return day, (r.json() or {})
        except Exception:  # noqa: BLE001  单日失败留空
            return day, None

    with ThreadPoolExecutor(max_workers=12) as ex:
        for day, d in ex.map(shfe_one, sessions):
            if d:
                shfe_days[day] = d
    if not shfe_days:
        raise CommodityError("上期所逐日行情一个交易日都没取到")

    def main_contract(doc: dict, prod: str) -> Optional[tuple[str, float]]:
        """当日该品种持仓量最大的**真实合约**(排除"小计/总计"汇总行,它们 DELIVERYMONTH 非数字)。"""
        best, best_oi = None, -1.0
        for it in doc.get("o_curinstrument") or []:
            if not str(it.get("DELIVERYMONTH", "")).strip().isdigit():
                continue
            if not str(it.get("PRODUCTID", "")).strip().lower().startswith(prod):
                continue
            oi = it.get("OPENINTEREST")
            if not isinstance(oi, (int, float)):
                continue
            if oi > best_oi:
                price = it.get("CLOSEPRICE") or it.get("SETTLEMENTPRICE")
                if isinstance(price, (int, float)) and price > 0:
                    best, best_oi = (str(it.get("DELIVERYMONTH")), float(price)), float(oi)
        return best

    series: dict[str, list] = {}
    for day in sorted(shfe_days):
        for sym in want:
            prod = _re.sub(r"[^A-Z]", "", sym).lower()
            if prod not in ("cu", "sn", "al", "ni"):
                continue
            got = main_contract(shfe_days[day], prod)
            if got:
                series.setdefault(prod.upper(), []).append((day, got[1]))
    out, errors = [], []
    for sym in want:
        name, unit, use = FUTURES.get(sym, (sym, "元/吨", "未标注用途"))
        prod = _re.sub(r"[^A-Z]", "", sym)
        rows_raw = series.get(prod) or []
        src_label = "上期所官方逐日行情(主力合约=当日持仓量最大)"
        contract_note = "主力合约(当日持仓量最大)收盘价,不是连续合约:主力换月那天序列会跳一次"
        if not rows_raw:   # 上期所文件里没有(广期所品种)→ 退同花顺官方主连
            official = _official_futures_series(prod)
            if official:
                rows_raw = official["rows"]
                src_label = f"同花顺官方主连 {official['thscode']}({official['name']})"
                contract_note = ("主力**连续**合约收盘价(同花顺官方主连):与上期所那几个品种的「当日持仓量最大的主力合约」"
                                 "不是同一口径 —— 主连续接、换月不跳空")
        try:
            if not rows_raw:
                if prod in ("SI", "PS"):
                    raise CommodityError(f"{sym}:广期所品种,上期所文件里没有;同花顺官方主连这次也没取到")
                raise CommodityError(f"{sym}:上期所逐日行情里没有这个品种")
            rows, dropped = [], 0
            for d, c in rows_raw:
                p = _valid_point(d, c, today)
                if p:
                    rows.append(p)
                else:
                    dropped += 1
            if not rows:
                raise CommodityError(f"{sym}:{len(rows_raw)} 天里没有一行是合法(日期 + 有限正数收盘)")
            rows.sort(key=lambda x: x[0])
            rows = rows[-WINDOW_POINTS:]
            raw_ref = record_raw(dump_json_bytes({"symbol": sym, "source": src_label, "window_points": len(rows),
                                                  "dropped_rows": dropped, "days_fetched": len(shfe_days), "rows": rows}),
                                 "json", f"futures://daily/{prod}", kind="extracted")
            st = _stats(rows, today, STALE_DAYS_FUT)
            st["contract_note"] = contract_note
            st["source"] = src_label
            out.append({"symbol": sym, "name": name, "unit": unit, "use": use, "raw_ref": raw_ref, "dropped_rows": dropped, **st})
        except Exception as e:  # noqa: BLE001 — 逐品种隔离
            errors.append(f"{sym}: {type(e).__name__}: {str(e)[:140]}")
    if not out:
        raise CommodityError("期货温度计全部失败:" + "; ".join(errors))
    return {"today": today, "items": out, "errors": errors, "guard": FUT_GUARD}


_TF_CELL_RE = re.compile(r"<t[dh][^>]*>(.*?)</t[dh]>", re.S)
_TF_ROW_RE = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S)
_TF_DATE_RE = re.compile(r'"dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})')
_TF_NUM_RE = re.compile(r"(-?\d+(?:\.\d+)?)")


def _tf_clean(cell: str) -> str:
    """单元格 → 纯文本(去标签、解实体、压空白)。价格列里 &#9650;/&#9660;/&mdash; 是涨跌箭头/占位符。"""
    t = re.sub(r"<[^>]+>", "", cell)
    for a, b in (("&nbsp;", " "), ("&#9650;", "▲"), ("&#9660;", "▼"), ("&mdash;", "—"), ("&amp;", "&")):
        t = t.replace(a, b)
    return re.sub(r"\s+", " ", t).strip()


def _tf_parse_table(html: str) -> tuple[dict[str, dict], Optional[str], Optional[str]]:
    """官方现货页 → ({Item 原文: {price, chg_pct, section}}, 页面日期, 错误)。

    🔴 **列号跟着每一小表的表头走**(见 TF_ITEMS 上的注释):不同小表列数不同,写死列号会读错列。
    页面日期取 JSON-LD 的 dateModified(页面自己声明的最后更新)——拿不到就 None,由调用方回退。
    """
    date_m = _TF_DATE_RE.search(html)
    page_date = date_m.group(1) if date_m else None
    items: dict[str, dict] = {}
    header: Optional[list[str]] = None
    for row in _TF_ROW_RE.findall(html):
        cells = [_tf_clean(c) for c in _TF_CELL_RE.findall(row)]
        if not cells or not any(cells):
            continue
        if cells[0] == "Item":
            header = cells
            continue
        if header is None or len(cells) < len(header) or not cells[0]:
            continue
        try:
            avg_i = header.index("Session Average")
        except ValueError:
            continue
        raw_avg = cells[avg_i]
        price = _norm_price(raw_avg)
        if price is None:
            continue  # 空行 / 未更新行
        chg = None
        if "Session Change" in header:
            chg_i = header.index("Session Change")
            if chg_i < len(cells):
                m = _TF_NUM_RE.search(cells[chg_i].replace("%", ""))
                if m:
                    chg = round(float(m.group(1)), 2)
        items[cells[0]] = {"price": price, "chg_pct": chg, "section": cells[0]}
    if not items:
        return {}, page_date, "页面里没有解析出任何一行的 Session Average(结构可能变了)"
    return items, page_date, None


def _tf_official(today: str) -> tuple[list[dict], list[str], dict[str, str]]:
    """官方页取数:逐页隔离,返回 (items, errors, raw_by_page)。"""
    from sources._http import http_get

    pages = [p for p in dict.fromkeys([TF_DRAM_SPOT, TF_FLASH_SPOT])]
    parsed: dict[str, dict] = {}
    page_dates: dict[str, Optional[str]] = {}
    raw_by_page: dict[str, str] = {}
    errors: list[str] = []
    for url in pages:
        try:
            r = http_get(url, headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.9"}, timeout=30, ext="html")
            if r.status_code >= 400:
                raise CommodityError(f"HTTP {r.status_code}")
            got, pdate, perr = _tf_parse_table(r.text)
            if perr:
                raise CommodityError(perr)
            parsed[url] = got
            page_dates[url] = pdate
            raw = getattr(r, "_vra_raw_ref", None)
            if raw:
                raw_by_page[url] = raw
        except Exception as e:  # noqa: BLE001 — 逐页隔离
            errors.append(f"{url.split('/')[-1]}: {type(e).__name__}: {str(e)[:120]}")
    out: list[dict] = []
    for key, url, item_name, unit, use in TF_ITEMS:
        table = parsed.get(url) or {}
        row = table.get(item_name)
        if not row:
            errors.append(f"{key}: 官方页里没有「{item_name}」这一行(原文逐字匹配不上就是没覆盖,不外推)")
            continue
        d = page_dates.get(url) or today
        age = _days_between(d, today) if d else 0
        out.append({
            "key": key, "product": item_name, "use": use, "unit": unit, "source_kind": "official",
            "source_url": url, "raw_ref": raw_by_page.get(url),
            "date": d, "price": row["price"], "session_chg_pct": row["chg_pct"],
            "age_days": age, "stale": age > STALE_DAYS_DRAM, "n_points": 1,
            "span": f"{d} 官方页当期读数(官方页不提供历史序列)",
        })
    return out, errors, raw_by_page


def _community_series(today: str) -> tuple[list[dict], list[str]]:
    """社区转录仓(DDR5 / NAND TLC):返回 (items, errors)。**不算失败**——它是兜底与走势线。

    与官方页走同一条通道(`_http.http_get`):统一落盘原文、统一超时与重定向策略;
    地址先过 `_assert_repo_url` 白名单(https + 固定主机 + 无凭据 / 端口)。
    """
    from sources._http import http_get

    cache: dict[str, tuple[dict, Optional[str]]] = {}
    out, errors = [], []
    for src in DRAM_SOURCES:
        try:
            if src["url"] not in cache:
                r = http_get(_assert_repo_url(src["url"]), headers={"User-Agent": "Mozilla/5.0"}, timeout=30, ext="json")
                if r.status_code >= 400:
                    raise CommodityError(f"HTTP {r.status_code}")
                payload = r.json()
                if not isinstance(payload, dict):
                    raise CommodityError("社区仓返回的不是 JSON 对象(结构变了)")
                cache[src["url"]] = (payload, getattr(r, "_vra_raw_ref", None))
            payload, raw_ref = cache[src["url"]]
            rows = payload.get(src["path"])
            if not isinstance(rows, list) or not rows:
                raise CommodityError(f"社区仓缺 {src['path']} 序列或为空(结构变了)")
            series, dropped = [], 0
            for r in rows:
                p = _valid_point(r.get("date"), _norm_price(r.get(src["avg"])), today)
                if p:
                    series.append(p)
                else:
                    dropped += 1
            if not series:
                raise CommodityError(f"{src['key']}:{len(rows)} 行里没有一行是合法(日期不晚于今天 + 有限正数均价)(字段名变了)")
            series.sort(key=lambda x: x[0])
            out.append({"key": src["key"], "product": src["key"], "unit": "美元/颗", "source_kind": "community",
                        "source_url": src["url"], "raw_ref": raw_ref, "dropped_rows": dropped,
                        "series": series, **_stats(series, today, STALE_DAYS_DRAM)})
        except Exception as e:  # noqa: BLE001 — 逐源隔离
            errors.append(f"{src['key']}: {type(e).__name__}: {str(e)[:140]}")
    return out, errors


def dram_spot_thermo(now: Optional[datetime] = None) -> dict:
    """DDR5 / DDR4 / NAND 现货价。主源 = TrendForce 官方公开现货页;社区转录仓兜底 + 走势线。

    三分判定:
      · 官方页有数 → items 走官方(逐品类 Session Average + Session Change),这是**主口径**;
      · 官方页失败 → 用社区仓的 DDR5 / NAND_TLC 兜底(降级出声:口径从官方退回转录);
      · 两边都没有 → 抛(全失败),不拿旧值冒充当前。
    走势线(extra.trend)始终来自社区仓,单独标注经手方 —— 与官方读数**不混算**(官方页不给历史)。
    """
    today = _sh_today(now)
    official, off_errors, _raws = _tf_official(today)
    community, com_errors = _community_series(today)
    errors = list(off_errors)
    if official:
        items = official
        # 官方为主:社区仓只作为走势线;它取不到不算这个端点的错误(在 trend 里标注)
    elif community:
        # 兜底:官方整页取不到 → 用社区转录的 DDR5 / NAND_TLC,口径降级必须在 errors 里出声
        items = [c for c in community if c["key"] in ("DDR5", "NAND_TLC")]
        errors.insert(0, "官方现货页本次整页取不到,已退回社区转录仓(口径降级:转录可能有误差,且 DDR4 在本路径无覆盖);原因:"
                      + "; ".join(off_errors)[:200])
    else:
        raise CommodityError("DRAM 温度计全部失败:" + "; ".join(errors + com_errors)[:300])
    trend = {"source": "github-community(DRAMeXchange 每日转录)",
             "guard": DRAM_COMMUNITY_GUARD,
             "series": [{"key": c["key"], "unit": c["unit"], "date": c["date"], "source_url": c["source_url"],
                         "raw_ref": c.get("raw_ref"), "points": c["series"]} for c in community],
             "errors": com_errors}
    return {"today": today, "items": items, "errors": errors, "guard": DRAM_GUARD,
            "community_guard": DRAM_COMMUNITY_GUARD, "trend": trend}
