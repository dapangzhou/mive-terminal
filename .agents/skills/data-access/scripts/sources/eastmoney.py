"""东财(eastmoney)源:研报 / 板块归属 / 资金流 / 龙虎榜 / 解禁 / 行业排名 / 板块资金 / 两融 / 大宗 / 股东户数 / 分红 / 个股基本面 / 新闻 / 打板 / 人气。
移植自 simonlin1212/a-stock-data SKILL.md(V3.7.x)对应代码块;全部请求走 _http.em(跨进程串行锁 + 代理回退 + raw 落盘),403 不重试。
函数只返回结构化结果;信封 / 证据由 mappers 统一完成。单位按源字段口径原样返回(不换算),字段含义见各函数注释。
"""
from __future__ import annotations

import json
import math
import os
import pathlib
import re
import sys
import time
from datetime import datetime, timedelta
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import EM_PUSH2_HOSTS, EM_PUSH2HIS_HOSTS, TZ_SH, UA, em_secid, norm_ticker  # noqa: E402
from sources import prices  # noqa: E402
from sources._http import DataNotAvailable, em, em_json, http_get, http_json, http_post_json, last_raw_ref  # noqa: E402


def _multi_json(hosts: tuple, path: str, **kw):
    """按 hosts 顺序请求同一 path(push2 在部分网络被重置,push2delay 可达;与 legacy 脚本的 em_multi_host 同策略),全失败抛最后一个异常。"""
    import requests
    last: Optional[Exception] = None
    for h in hosts:
        try:
            r = em(f"https://{h}{path}", **kw)
            if r.status_code == 200:
                return r.json()
            last = RuntimeError(f"{h} HTTP {r.status_code}")
        except (requests.exceptions.RequestException, ValueError) as e:
            last = e
    raise last if last else RuntimeError("无可用东财主机")


def _push2_json(path: str, **kw):
    return _multi_json(EM_PUSH2_HOSTS, path, **kw)


def _push2his_json(path: str, **kw):
    return _multi_json(EM_PUSH2HIS_HOSTS, path, **kw)

DATACENTER_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"
REPORT_API = "https://reportapi.eastmoney.com/report/list"
PDF_TPL = "https://pdf.dfcfw.com/pdf/H3_{info_code}_1.pdf"
_REF = {"User-Agent": UA, "Referer": "https://quote.eastmoney.com/"}


def _secid(code: str) -> str:
    d, m = norm_ticker(code, stock_only=False)
    return em_secid(d, m)


def _today() -> str:
    return datetime.now(TZ_SH).strftime("%Y-%m-%d")


# ---------- 数据中心统一查询 ----------
def eastmoney_datacenter(report_name: str, columns: str = "ALL", filter_str: str = "", page_size: int = 50,
                         sort_columns: str = "", sort_types: str = "-1", page: int = 1, timeout: int = 15) -> list[dict]:
    """一次数据中心查询。`timeout` 可放宽:这条接口**按返回行数变慢**(实测 1212 行 2.5 秒 / 3636 行 5~24 秒),
    批量类查询用默认 15 秒会整批 ReadTimeout —— 调用方按自己的行数量级给值,别一律调大(慢查询仍要能被砍)。"""
    params = {"reportName": report_name, "columns": columns, "filter": filter_str, "pageNumber": str(page), "pageSize": str(page_size),
              "sortColumns": sort_columns, "sortTypes": sort_types, "source": "WEB", "client": "WEB"}
    d = em_json(DATACENTER_URL, params=params, timeout=timeout)
    # 🔴 HTTP 200 不等于取到了:东财用 code 区分。实测(2026-10-09)查无记录 = code 9201「返回数据为空」,
    #    报表名 / 参数错、被拒 = 9501 等其它码。以前一律返回 [],映射器再写成「0 笔大宗交易 / 0 次分红」,
    #    来源失败被当成「确实没有」(审计 B5)。⇒ 只有 9201 和 data 为空列表算没有数据,其余抛 RuntimeError。
    #    🔴 先看业务状态、再看结构:`{"success":false,"code":9501,"result":{}}` 这种 result 是字典的失败
    #       以前跳过了状态检查;成功码却缺 data 的畸形响应也不能当「没有」(审计第二轮 B5)。
    #       实测(2026-10-10)正常返回 = success:true、code:0、result.data 是列表。
    if not isinstance(d, dict):
        raise RuntimeError(f"东财数据中心 {report_name} 返回的不是 JSON 对象")
    if d.get("code") == 9201:
        return []
    if d.get("success") is False or d.get("code") not in (None, 0):
        raise RuntimeError(f"东财数据中心 {report_name} 返回失败:code={d.get('code')} {str(d.get('message') or '')[:80]}")
    res = d.get("result")
    data = res.get("data") if isinstance(res, dict) else None
    if isinstance(data, list) and all(isinstance(r, dict) for r in data):
        return data
    raise RuntimeError(f"东财数据中心 {report_name} 返回结构不对:result.data 不是记录列表")


# ---------- 2.1 研报 ----------
def eastmoney_reports(code: str, max_pages: int = 3) -> list[dict]:
    """个股研报列表(标题 / 机构 / 评级 / 三年 EPS 预测 / infoCode);reportapi 只认纯 6 位。"""
    digits, _ = norm_ticker(code, stock_only=True)
    out: list[dict] = []
    for page in range(1, max_pages + 1):
        params = {"industryCode": "*", "pageSize": "100", "industry": "*", "rating": "*", "ratingChange": "*",
                  "beginTime": "2000-01-01", "endTime": "2030-01-01", "pageNo": str(page), "fields": "", "qType": "0",
                  "orgCode": "", "code": digits, "rcode": "", "p": str(page), "pageNum": str(page), "pageNumber": str(page)}
        d = em_json(REPORT_API, params=params, headers={"Referer": "https://data.eastmoney.com/"}, timeout=30)
        rows = d.get("data") or []
        if not rows:
            break
        ref = last_raw_ref()
        out.extend({**r, "_raw": ref} for r in rows)
        if page >= (d.get("TotalPage", 1) or 1):
            break
        if page == max_pages:
            # 页数上限到了、源还有下一页:在最后一条上做个记号,映射器据此不把取到的样本当全年篇数(第四轮审计 B5)
            out[-1]["_more_pages"] = True
    if not out and digits[:2] in ("43", "83", "87"):
        raise ValueError(f"{digits} 属北交所老号段,东财研报库已不再按老码索引;请按名称反查现行 920 代码")
    return out


def eastmoney_industry_reports(industry_code: str = "*", max_pages: int = 2, begin: str = "") -> list[dict]:
    """行业研报列表(qType=1);industry_code="*" 全行业;begin 留空 = 近两年。"""
    if not begin:
        begin = (datetime.now(TZ_SH) - timedelta(days=730)).strftime("%Y-%m-%d")
    out: list[dict] = []
    for page in range(1, max_pages + 1):
        params = {"industryCode": industry_code, "pageSize": "100", "industry": "*", "rating": "*", "ratingChange": "*",
                  "beginTime": begin, "endTime": "2030-01-01", "pageNo": str(page), "fields": "", "qType": "1"}
        d = em_json(REPORT_API, params=params, headers={"Referer": "https://data.eastmoney.com/"}, timeout=30)
        rows = d.get("data") or []
        if not rows:
            break
        ref = last_raw_ref()
        out.extend({**r, "_raw": ref} for r in rows)
        if page >= (d.get("TotalPage", 1) or 1):
            break
    return out


def report_pdf_url(info_code: str) -> str:
    return PDF_TPL.format(info_code=info_code)


# ---------- 3.3 板块归属 / 3.4 分钟资金流 / 4.5 120 日资金流 ----------
def eastmoney_concept_blocks(code: str) -> dict:
    """个股所属板块 / 概念(slist 一次拿全):{total, boards:[{name, code, change_pct, lead_stock}], concept_tags}"""
    params = {"fltt": "2", "invt": "2", "secid": _secid(code), "spt": "3", "pi": "0", "pz": "200", "po": "1", "fields": "f12,f14,f3,f128"}
    d = _push2_json("/api/qt/slist/get", params=params, headers=_REF, timeout=15)
    diff = (d.get("data") or {}).get("diff") or {}
    items = diff.values() if isinstance(diff, dict) else diff
    boards = [{"name": it.get("f14", ""), "code": it.get("f12", ""), "change_pct": it.get("f3", ""), "lead_stock": it.get("f128", "")} for it in items]
    return {"total": len(boards), "boards": boards, "concept_tags": [b["name"] for b in boards]}


def eastmoney_fund_flow_minute(code: str) -> list[dict]:
    """个股资金流(分钟级,当日盘中);单位 元。ETF 不覆盖。"""
    params = {"secid": _secid(code), "klt": 1, "fields1": "f1,f2,f3,f7", "fields2": "f51,f52,f53,f54,f55,f56,f57"}
    d = _push2_json("/api/qt/stock/fflow/kline/get", params=params, headers={**_REF, "Origin": "https://quote.eastmoney.com"}, timeout=10)
    rows = []
    for line in (d.get("data") or {}).get("klines") or []:
        p = line.split(",")
        if len(p) >= 6:
            rows.append({"time": p[0], "main_net": float(p[1]), "small_net": float(p[2]), "mid_net": float(p[3]), "large_net": float(p[4]), "super_net": float(p[5])})
    return rows


def stock_fund_flow_120d(code: str) -> list[dict]:
    """个股资金流(日级,最近 120 个交易日);单位 元。push2his 在部分网络不通(本机如此),由取数器记失败。"""
    params = {"secid": _secid(code), "fields1": "f1,f2,f3,f7", "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65", "lmt": "120"}
    d = _push2his_json("/api/qt/stock/fflow/daykline/get", params=params, headers={**_REF, "Origin": "https://quote.eastmoney.com"}, timeout=15)
    rows = []
    for line in (d.get("data") or {}).get("klines") or []:
        p = line.split(",")
        if len(p) >= 7:
            # 源用 "-" / 空串表示这一天没数:留 None,不写成 0(审计第三轮 B3)
            f = _num_or_none
            rows.append({"date": p[0], "main_net": f(p[1]), "small_net": f(p[2]), "mid_net": f(p[3]), "large_net": f(p[4]), "super_net": f(p[5])})
    return rows


# ---------- 3.5 龙虎榜 / 3.6 解禁 ----------
def dragon_tiger_board(code: str, trade_date: Optional[str] = None, look_back: int = 30) -> dict:
    """个股龙虎榜:{records:[{date, reason, net_buy(万元), turnover(%)}], seats:{buy:[..], sell:[..]}(万元), institution:{buy_amt, sell_amt, net_amt}(万元)}

    源没给的金额 / 换手率留 None,不写 0(审计第三轮 B3);机构席位里有一笔金额缺失,机构合计整体留 None。
    """
    digits, _ = norm_ticker(code, stock_only=True)
    trade_date = trade_date or _today()
    start = (datetime.strptime(trade_date, "%Y-%m-%d") - timedelta(days=look_back)).strftime("%Y-%m-%d")
    data = eastmoney_datacenter("RPT_DAILYBILLBOARD_DETAILSNEW", filter_str=f"(TRADE_DATE>='{start}')(TRADE_DATE<='{trade_date}')(SECURITY_CODE=\"{digits}\")",
                                page_size=50, sort_columns="TRADE_DATE", sort_types="-1")
    raw_records = last_raw_ref()
    records = [{"date": str(r.get("TRADE_DATE", ""))[:10], "reason": r.get("EXPLANATION", ""), "net_buy": _wan(r.get("BILLBOARD_NET_AMT")),
                "turnover": _round_or_none(r.get("TURNOVERRATE"), 2), "_raw": raw_records} for r in data]
    buy_data: list = []
    sell_data: list = []
    seats: dict = {"buy": [], "sell": []}
    if records:
        latest = records[0]["date"]
        buy_data = eastmoney_datacenter("RPT_BILLBOARD_DAILYDETAILSBUY", filter_str=f"(TRADE_DATE='{latest}')(SECURITY_CODE=\"{digits}\")", page_size=10, sort_columns="BUY", sort_types="-1")
        sell_data = eastmoney_datacenter("RPT_BILLBOARD_DAILYDETAILSSELL", filter_str=f"(TRADE_DATE='{latest}')(SECURITY_CODE=\"{digits}\")", page_size=10, sort_columns="SELL", sort_types="-1")
        for rows_, side in ((buy_data, "buy"), (sell_data, "sell")):
            for r in rows_[:5]:
                seats[side].append({"name": r.get("OPERATEDEPT_NAME", ""), "buy_amt": _wan(r.get("BUY")), "sell_amt": _wan(r.get("SELL")), "net": _wan(r.get("NET"))})
    sums = {"buy": 0.0, "sell": 0.0}
    inst_missing = False
    for rows_, side in ((buy_data, "buy"), (sell_data, "sell")):
        for r in rows_:
            if str(r.get("OPERATEDEPT_CODE", "")) == "0":
                v = _num_or_none(r.get("BUY") if side == "buy" else r.get("SELL"))
                if v is None:
                    inst_missing = True
                else:
                    sums[side] += v
    if inst_missing:
        inst: dict = {"buy_amt": None, "sell_amt": None, "net_amt": None}
    else:
        inst = {"buy_amt": round(sums["buy"] / 10000, 1), "sell_amt": round(sums["sell"] / 10000, 1)}
        inst["net_amt"] = round(inst["buy_amt"] - inst["sell_amt"], 1)
    return {"records": records, "seats": seats, "institution": inst, "window": [start, trade_date]}


def lockup_expiry(code: str, trade_date: Optional[str] = None, forward_days: int = 90) -> dict:
    """限售解禁:{history:[{date, type, able_shares(万股), ratio(小数)}], upcoming:[...]}

    able_shares 是实际可上市流通的股数,ratio 是它**占总股本**的比例(TOTAL_RATIO)。源没给就留 None,不写 0。
    🔴 以前 ratio 取的是 FREE_RATIO(占流通股比例),却按「占总股本」输出,中芯国际一批 6.39% 写成了 27.35%(审计第三轮 B2)。
       FREE_SHARES / FREE_RATIO 两列历史批次和未来批次的分母对不上(见 em_events.lockup_history),都不取。
    """
    digits, _ = norm_ticker(code, stock_only=True)
    trade_date = trade_date or _today()
    conv = lambda r: {"date": str(r.get("FREE_DATE", ""))[:10], "type": r.get("FREE_SHARES_TYPE", ""),  # noqa: E731
                      "able_shares": _num_or_none(r.get("ABLE_FREE_SHARES")), "ratio": _num_or_none(r.get("TOTAL_RATIO"))}
    history = [conv(r) for r in eastmoney_datacenter("RPT_LIFT_STAGE", filter_str=f"(SECURITY_CODE=\"{digits}\")", page_size=15, sort_columns="FREE_DATE", sort_types="-1")]
    ref_h = last_raw_ref()
    history = [{**r, "_raw": ref_h} for r in history]
    end = (datetime.strptime(trade_date, "%Y-%m-%d") + timedelta(days=forward_days)).strftime("%Y-%m-%d")
    upcoming = [conv(r) for r in eastmoney_datacenter("RPT_LIFT_STAGE", filter_str=f"(SECURITY_CODE=\"{digits}\")(FREE_DATE>='{trade_date}')(FREE_DATE<='{end}')",
                                                        page_size=20, sort_columns="FREE_DATE", sort_types="1")]
    ref_u = last_raw_ref()
    upcoming = [{**r, "_raw": ref_u} for r in upcoming]
    return {"history": history, "upcoming": upcoming, "window": [trade_date, end]}


# ---------- 3.7 行业排名 / 3.8 板块资金流 / 3.9 全市场龙虎榜 ----------
# 行业排名与板块资金流:东财 push2 clist 在本部署(腾讯云首尔出口)成片不可达(2026-09 起,见 deploy/README.md),
# 换成腾讯板块榜(getRank board_type=all,实测 991 个板块)—— 一级行业 BK-HY-1(31)+ 二级行业 BK-HY-2(124)
# = 155 个行业 / 概念 805 / 地域 31。主力净额 = zljlr(换成元);主力净占比 = 主力净额 ÷ 板块成交额(与东财 f184 同义)。
# 🔴 两套分类不同(东财行业板块约 500 个,含更细的拆分),不能当成一套数互换 —— 界面沿用本源的 note。
_TX_BOARD_KIND = {"industry": "industry", "concept": "concept", "region": "region"}
_TX_BOARD_PERIOD = {"today": "main_net", "5d": "main_net_5d", "20d": "main_net_20d"}   # 腾讯只有当日 / 5 日 / 20 日三档


def industry_comparison(top_n: int = 20) -> dict:
    """行业涨跌排名(腾讯板块榜口径:一二级行业 155 个,按板块涨跌幅降序)。

    ⚠️ 下跌家数 = 成分总数 − 上涨家数(腾讯 zgb 只给"上涨/成分总数",平盘被算进下跌一侧,可能多算几只)。
    """
    from sources.tencent_rank import cn_board_rank
    d = cn_board_rank("industry")
    rows = []
    for i, b in enumerate(sorted(d["rows"], key=lambda r: (r["pct"] is None, -(r["pct"] or 0.0)))):
        up, mem = b.get("up_count"), b.get("member_count")
        rows.append({"rank": i + 1, "name": b["name"], "change_pct": b["pct"], "code": b["code"],
                     "up_count": up, "down_count": (mem - up) if (isinstance(up, int) and isinstance(mem, int)) else None,
                     "member_count": mem, "leader": b.get("leader", ""), "leader_change": b.get("leader_pct"), "amount": b.get("amount")})
    if not rows:
        raise RuntimeError("腾讯板块榜里没有行业板块")
    return {"top": rows[:top_n], "bottom": rows[-top_n:] if rows else [], "total": len(rows), "rows": rows}


def board_fund_flow(board_type: str = "industry", period: str = "today", top_n: int = 20) -> dict:
    """板块主力净额排名(腾讯板块榜,按所选档位的主力净额降序);main_net 元,main_pct % = 主力净额 ÷ 板块成交额。"""
    if board_type not in _TX_BOARD_KIND:
        raise ValueError(f"board_type 须为 {list(_TX_BOARD_KIND)}")
    if period not in _TX_BOARD_PERIOD:
        raise ValueError(f"period 须为 {list(_TX_BOARD_PERIOD)}(腾讯源只有当日 / 5 日 / 20 日三档)")
    from sources.tencent_rank import cn_board_rank
    d = cn_board_rank(_TX_BOARD_KIND[board_type])
    key = _TX_BOARD_PERIOD[period]
    ordered = sorted(d["rows"], key=lambda r: (r.get(key) is None, -(r.get(key) or 0.0)))
    rows = []
    for i, b in enumerate(ordered):
        net, amt = b.get(key), b.get("amount")
        rows.append({"rank": i + 1, "name": b["name"], "code": b["code"], "change_pct": b["pct"],
                     "main_net": net, "main_pct": (round(net / amt * 100, 2) if (net is not None and amt) else None),
                     "leader": b.get("leader", ""), "amount": amt, "up_count": b.get("up_count"), "member_count": b.get("member_count")})
    total = len(rows)
    return {"board_type": board_type, "period": period, "total": total, "expected": min(top_n, total), "rows": rows[:top_n]}


DRAGON_PAGE_SIZE = 500
DRAGON_MAX_PAGES = 6


def _wan(v, digits: int = 1) -> Optional[float]:
    """元 → 万元；源没给就是 None（不当 0）"""
    x = _num_or_none(v)
    return None if x is None else round(x / 10000, digits)


def _round_or_none(v, digits: int) -> Optional[float]:
    x = _num_or_none(v)
    return None if x is None else round(x, digits)


def _num_or_none(v) -> Optional[float]:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x else None


def daily_dragon_tiger(trade_date: Optional[str] = None, min_net_buy: Optional[float] = None) -> dict:
    """全市场龙虎榜日榜:主源 = **同花顺官方龙虎榜**(个股榜,一条上榜理由一行),官方没回退东财 datacenter。

    金额单位统一 **万元**(官方给的是元,这里换算,与东财口径一致 —— 前端按万元 ×1e4 显示);
    源没给的数留 None,不写 0。官方口径额外带 **游资净买额**(`hot_money_net_wan`)/人气排名/概念,
    这三个进逐行 note(页面与 AI 复盘都能读)。

    🔴 **今天的榜单盘后才发布**:盘中请求"今天"只会空手 ⇒ 自动退到最近一个有数据的交易日(跳过周末,最多 5 天),
    回落写进 note 与 `fallback_from`(前端按「数据日 ≠ 业务日」标出来,与竞价卡的 fallback_date 同一套做法)——
    不拿别的日子冒充今天,也不把"还没发布"当成"这天没有"。
    """
    day = _pool_day(trade_date) or _today()

    def _fetch_once(d: str) -> dict:
        """取某一天的榜单(官方 → 东财 datacenter);行为与原实现逐行一致,只把日期参数化。"""
        ordered: list[dict] = []
        try:
            from sources.fuyao_pool import dragon_tiger_list as fuyao_dragon_tiger
            off = fuyao_dragon_tiger(d)
            stocks = off.get("stocks") or []
            if stocks:
                wan = lambda v: None if v is None else round(float(v) / 1e4, 2)  # noqa: E731  元 → 万元
                for r in stocks:
                    chg = r.get("change")
                    ordered.append({"code": str(r.get("ticker") or ""), "name": str(r.get("name") or ""),
                                    "reason": str(r.get("limit_reason") or ""), "close": None,
                                    "change_pct": None if chg is None else round(float(chg) * 100, 2),
                                    "net_buy_wan": wan(r.get("net_value")), "buy_wan": wan(r.get("buy_value")), "sell_wan": wan(r.get("sell_value")),
                                    "hot_money_net_wan": wan(r.get("hot_money_net_value")), "hot_rank": r.get("hot_rank"),
                                    "concepts": [str(c.get("name")) for c in (r.get("concept_list") or []) if isinstance(c, dict)],
                                    "turnover_pct": None})
                if min_net_buy is not None:
                    ordered = [s for s in ordered if s.get("net_buy_wan") is not None and s["net_buy_wan"] >= min_net_buy]
                ordered.sort(key=lambda s: -(s.get("net_buy_wan") or 0.0))
                ref = last_raw_ref()
                return {"date": str(off.get("trade_date") or d)[:10], "total_records": len(ordered),
                        "stocks": [{**s, "_raw": ref} for s in ordered],
                        "stocks_total": off.get("stock_count"), "note": "同花顺官方龙虎榜(个股榜;带游资净买额与上榜原因)"}
        except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:回落东财
            ordered = []
            _dt_note = f"同花顺官方龙虎榜没回({type(e).__name__}: {str(e)[:70]}),回落东财 datacenter"
        else:
            _dt_note = "同花顺官方龙虎榜是空的,回落东财 datacenter"
        trade_date = d
        data: list = []
        truncated = False
        for page in range(1, DRAGON_MAX_PAGES + 1):
            rows = eastmoney_datacenter("RPT_DAILYBILLBOARD_DETAILSNEW", filter_str=f"(TRADE_DATE>='{trade_date}')(TRADE_DATE<='{trade_date}')",
                                        page_size=DRAGON_PAGE_SIZE, sort_columns="BILLBOARD_NET_AMT,TRADE_ID", sort_types="-1,1", page=page)
            data += rows
            if len(rows) < DRAGON_PAGE_SIZE:
                break
        else:
            truncated = True
        if not data:
            return {"date": trade_date, "total_records": 0, "stocks": [], "note": f"无数据(非交易日或盘后未更新);{_dt_note}"}
        actual = str(data[0].get("TRADE_DATE", ""))[:10]
        stocks = []
        for r in data:
            net_buy = _wan(r.get("BILLBOARD_NET_AMT"))
            if min_net_buy is not None and (net_buy is None or net_buy < min_net_buy):
                continue
            chg, tr = _num_or_none(r.get("CHANGE_RATE")), _num_or_none(r.get("TURNOVERRATE"))
            stocks.append({"code": r.get("SECURITY_CODE", ""), "name": r.get("SECURITY_NAME_ABBR", ""), "reason": r.get("EXPLANATION", ""),
                           "close": _num_or_none(r.get("CLOSE_PRICE")), "change_pct": None if chg is None else round(chg, 2),
                           "net_buy_wan": net_buy, "buy_wan": _wan(r.get("BILLBOARD_BUY_AMT")), "sell_wan": _wan(r.get("BILLBOARD_SELL_AMT")),
                           "turnover_pct": None if tr is None else round(tr, 2)})
        return {"date": actual, "total_records": len(stocks), "stocks": stocks, "truncated": truncated, "note": _dt_note}

    got = _fetch_once(day)
    if got.get("stocks") or day != _today():
        return got
    for back in range(1, 6):
        cand = datetime.strptime(day, "%Y-%m-%d") - timedelta(days=back)
        if cand.weekday() >= 5:   # 周末没有榜单,不白跑一次取数
            continue
        prev = cand.strftime("%Y-%m-%d")
        alt = _fetch_once(prev)
        if alt.get("stocks"):
            alt["fallback_from"] = day
            alt["note"] = (f"今天的龙虎榜盘后才发布,这里给的是最近的交易日 {alt.get('date') or prev} 的榜单"
                           + (f";{alt['note']}" if alt.get("note") else ""))
            return alt
    return got


# ---------- 4.x 资金面 / 筹码(数据中心) ----------
def margin_trading(code: str, page_size: int = 30) -> list[dict]:
    """融资融券明细(日级):rzye 融资余额 / rzmre 融资买入额 / rzche 融资偿还额 / rqye 融券余额(元);rqmcl 融券卖出量 / rqchl 偿还量(股);rzrqye 合计(元)"""
    digits, _ = norm_ticker(code, stock_only=True)
    data = eastmoney_datacenter("RPTA_WEB_RZRQ_GGMX", filter_str=f'(SCODE="{digits}")', page_size=page_size, sort_columns="DATE", sort_types="-1")
    # 源没给的字段留 None(不当 0):省略 RZYE 原来会写出「融资余额 0 元」
    return [{"date": str(r.get("DATE", ""))[:10], "rzye": r.get("RZYE"), "rzmre": r.get("RZMRE"), "rzche": r.get("RZCHE"), "rqye": r.get("RQYE"),
             "rqmcl": r.get("RQMCL"), "rqchl": r.get("RQCHL"), "rzrqye": r.get("RZRQYE")} for r in data]


def block_trade(code: str, page_size: int = 20) -> list[dict]:
    """大宗交易:price 成交价(元) / close 收盘价(元) / premium_pct(%) / vol(万股,源口径) / amount(万元,源口径) / buyer / seller"""
    digits, _ = norm_ticker(code, stock_only=True)
    data = eastmoney_datacenter("RPT_DATA_BLOCKTRADE", filter_str=f'(SECURITY_CODE="{digits}")', page_size=page_size, sort_columns="TRADE_DATE", sort_types="-1")
    rows = []
    for r in data:
        # 缺哪个价就留 None:收盘价缺失时溢价率以前写成 0%,成交价缺失写成 -100%(审计 B4)
        close, price = _num_or_none(r.get("CLOSE_PRICE")), _num_or_none(r.get("DEAL_PRICE"))
        premium = round((price / close - 1) * 100, 2) if price is not None and price > 0 and close is not None and close > 0 else None
        rows.append({"date": str(r.get("TRADE_DATE", ""))[:10], "price": price, "close": close, "premium_pct": premium,
                     "vol": _num_or_none(r.get("DEAL_VOLUME")), "amount": _num_or_none(r.get("DEAL_AMT")), "buyer": r.get("BUYER_NAME", ""), "seller": r.get("SELLER_NAME", "")})
    return rows


def holder_num_change(code: str, page_size: int = 10) -> list[dict]:
    """股东户数(季度):holder_num(户) / change_num(户) / change_ratio(环比 %) / avg_shares(户均持股,股)"""
    digits, _ = norm_ticker(code, stock_only=True)
    data = eastmoney_datacenter("RPT_HOLDERNUMLATEST", filter_str=f'(SECURITY_CODE="{digits}")', page_size=page_size, sort_columns="END_DATE", sort_types="-1")
    return [{"date": str(r.get("END_DATE", ""))[:10], "holder_num": r.get("HOLDER_NUM"), "change_num": r.get("HOLDER_NUM_CHANGE"),
             "change_ratio": r.get("HOLDER_NUM_RATIO"), "avg_shares": r.get("AVG_FREE_SHARES")} for r in data]


def dividend_history(code: str, page_size: int = 20) -> list[dict]:
    """分红送转:bonus_rmb 每 10 股派息税前(元,源 PRETAX_BONUS_RMB 口径,茅台 2025 年报 = 280.2423)/ transfer_ratio 每 10 股转增 / bonus_ratio 每 10 股送股 / plan 进度;date = 除权除息日"""
    digits, _ = norm_ticker(code, stock_only=True)
    data = eastmoney_datacenter("RPT_SHAREBONUS_DET", filter_str=f'(SECURITY_CODE="{digits}")', page_size=page_size, sort_columns="EX_DIVIDEND_DATE", sort_types="-1")
    return [{"date": str(r.get("EX_DIVIDEND_DATE", ""))[:10], "bonus_rmb": r.get("PRETAX_BONUS_RMB"), "transfer_ratio": r.get("TRANSFER_RATIO"),
             "bonus_ratio": r.get("BONUS_RATIO"), "plan": r.get("ASSIGN_PROGRESS", ""), "report_date": str(r.get("REPORT_DATE", ""))[:10]} for r in data]


# ---------- 5.1 个股新闻 / 5.3 全球资讯 ----------
def eastmoney_stock_news(code: str, page_size: int = 20) -> list[dict]:
    """JSONP 主请求，失败或显式空列表时用浏览器请求形态重试一次。

    参考 PR #43 / AkShare stock_news_em 的 callback、缓存参数及文章链接构造。
    两路都是同一东财源，不是独立信源；不调用无 timeout 的 SDK，不携带 Cookie。
    保留原始响应与行级引用，任一路失败且未取得新闻时显式报错。
    """
    from requests import RequestException

    digits, _ = norm_ticker(code, stock_only=True)
    if type(page_size) is not int or not 1 <= page_size <= 100:
        raise ValueError("page_size 必须为 1..100 的整数")
    outcomes = []
    failed = False
    for browser_profile in (False, True):
        try:
            rows = _stock_news_request(digits, page_size, browser_profile=browser_profile)
        except (RequestException, ValueError) as exc:
            # 不把第三方异常正文（可能含代理凭据）送入报告。
            outcomes.append(f"请求失败（{type(exc).__name__}）")
            failed = True
            continue
        if rows:
            if browser_profile:
                for row in rows:
                    row["_fallback"] = outcomes[0]
            return rows
        outcomes.append("返回空列表")
    if failed:
        raise RuntimeError(f"东财个股新闻获取未完成：主请求{outcomes[0]}；备用请求{outcomes[1]}；不能判定为没有新闻")
    return []


def _stock_news_request(digits: str, page_size: int, *, browser_profile: bool) -> list[dict]:
    """两种请求形态共用捕获、超时与严格解析，避免 SDK 全局 monkeypatch。"""
    import json as _json
    import re as _re
    import time
    from datetime import date
    from html import unescape

    inner = _json.dumps({"uid": "", "keyword": digits, "type": ["cmsArticleWebOld"], "client": "web", "clientType": "web", "clientVersion": "curr",
                         "param": {"cmsArticleWebOld": {"searchScope": "default", "sort": "default", "pageIndex": 1, "pageSize": page_size, "preTag": "", "postTag": ""}}}, separators=(",", ":"))
    params = {"cb": "jQuery_news", "param": inner}
    headers = {"User-Agent": UA, "Referer": "https://so.eastmoney.com/"}
    if browser_profile:
        stamp = str(time.time_ns() // 1_000_000)
        params.update({"cb": f"jQuery35101792940631092459_{stamp}", "_": stamp})
        headers.update({"Accept": "*/*", "Accept-Language": "zh-CN,zh;q=0.9",
                        "Referer": f"https://so.eastmoney.com/news/s?keyword={digits}"})
    r = em("https://search-api-web.eastmoney.com/search/jsonp", params=params, headers=headers, timeout=15, ext="js")
    r.raise_for_status()
    match = _re.fullmatch(_re.escape(params["cb"]) + r"\s*\((.*)\)\s*;?", r.text.strip(), _re.S)
    if not match:
        raise ValueError("东财新闻返回非预期 JSONP")
    d = _json.loads(match.group(1))
    result = d.get("result") if isinstance(d, dict) else None
    arts = result.get("cmsArticleWebOld") if isinstance(result, dict) else None
    if not isinstance(arts, list):
        raise ValueError("东财新闻缺少文章列表")
    rows = []
    for a in arts[:page_size]:
        if not isinstance(a, dict):
            raise ValueError("东财新闻条目格式错误")
        fields = {key: a.get(key) or "" for key in ("title", "content", "date", "mediaName", "url")}
        if not all(isinstance(value, str) for value in fields.values()):
            raise ValueError("东财新闻字段格式错误")
        title = unescape(_re.sub(r"<[^>]+>", "", fields["title"])).strip()
        if not title:
            raise ValueError("东财新闻缺少标题")
        date.fromisoformat(fields["date"][:10])  # 缺日期不能变成今天的新闻。
        article_code = str(a.get("code", ""))
        url = fields["url"]
        if not url and _re.fullmatch(r"[0-9]{8,40}", article_code):
            url = f"https://finance.eastmoney.com/a/{article_code}.html"
        rows.append({"title": title, "content": unescape(_re.sub(r"<[^>]+>", "", fields["content"]))[:200],
                     "time": fields["date"], "source": fields["mediaName"], "url": url,
                     "_raw": getattr(r, "_vra_raw_ref", None)})
    return rows


def eastmoney_global_news(page_size: int = 50) -> list[dict]:
    """东财全球财经资讯(7x24 滚动):[{title, summary, time}]"""
    import uuid
    params = {"client": "web", "biz": "web_724", "fastColumn": "102", "sortEnd": "", "pageSize": str(page_size), "req_trace": str(uuid.uuid4())}
    d = em_json("https://np-weblist.eastmoney.com/comm/web/getFastNewsList", params=params, headers={"User-Agent": UA, "Referer": "https://kuaixun.eastmoney.com/"}, timeout=10)
    return [{"title": it.get("title", ""), "summary": (it.get("summary", "") or "")[:200], "time": it.get("showTime", "")} for it in (d.get("data") or {}).get("fastNewsList") or []]


# ---------- 6.3 个股基本面 ----------
def eastmoney_stock_info(code: str) -> dict:
    """东财个股基本面:{code, name, industry, total_shares(股), float_shares(股), mcap(元), float_mcap(元), list_date(YYYYMMDD), price}"""
    d = (_push2_json("/api/qt/stock/get", params={"fltt": "2", "invt": "2", "fields": "f57,f58,f84,f85,f127,f116,f117,f189,f43", "secid": _secid(code)},
                 headers={"User-Agent": UA}, timeout=10).get("data") or {})
    return {"code": d.get("f57", ""), "name": d.get("f58", ""), "industry": d.get("f127", ""), "total_shares": d.get("f84", 0), "float_shares": d.get("f85", 0),
            "mcap": d.get("f116", 0), "float_mcap": d.get("f117", 0), "list_date": str(d.get("f189", "")), "price": d.get("f43", 0)}


# ---------- 8.x 打板层 ----------
ZTB_UT = "7eea3edcaed734bea9cbfc24409ed989"


def _fmt_zt_time(t) -> str:
    s = str(t).zfill(6)
    return f"{s[0:2]}:{s[2:4]}:{s[4:6]}"


_POOL_FIRST_MATCH = "09:25"   # 集合竞价 09:25 撮合:这之前当天的池子不可能有票


def _now_sh() -> datetime:
    return datetime.now(TZ_SH)


def _em_zt_api(endpoint: str, sort: str, date: str) -> list[dict]:
    # 🔴 开盘前上游什么时候把 qdate 切到今天没实测过:要是先切日期、池子还没清,下面的 qdate 核对拦不住昨天的池子。
    #    09:25 之前当天的池子必然是空的,直接报还没开盘(请求也不发)。
    now = _now_sh()
    if str(date).replace("-", "") == now.strftime("%Y%m%d") and now.strftime("%H:%M") < _POOL_FIRST_MATCH:
        raise RuntimeError(f"东财{endpoint}:还没到 {_POOL_FIRST_MATCH} 集合竞价撮合,今天的池子还不可能有票")
    d = em_json(f"https://push2ex.eastmoney.com/{endpoint}", params={"ut": ZTB_UT, "dpt": "wz.ztzt", "Pageindex": 0, "pagesize": 10000, "sort": sort, "date": date}, headers=_REF, timeout=10)
    # 🔴 业务失败(参数错 / 令牌失效)是 HTTP 200 + rc 非 0 + data null(10-11 实测 rc=102 / 205):不能读成空池,否则炸板、跌停被写成 0 家
    rc = d.get("rc")
    if isinstance(rc, int) and rc != 0:
        raise RuntimeError(f"东财{endpoint}返回业务错误 rc={rc}")
    data = d.get("data") or {}
    if not isinstance(data, dict):
        raise RuntimeError(f"东财{endpoint}返回格式不对(data 不是对象)")
    # 🔴 上游对还没有数据的日子(周末 / 节假日 / 开盘前的今天)不报错,而是回最近一个交易日的池子(10-10 周六实测回 10-09 的 69 只)。
    #    qdate 是上游当前的行情日:请求日期晚于它 = 这一天上游还没数据。抛错而不是回空池:空池会被读成「0 家」。
    #    ⚠️ 历史日期的 qdate 照样是最新行情日(请求 0930 回的是 0930 的池子、qdate 却是 1009),不能拿它核对历史场次。
    q, want = str(data.get("qdate") or ""), str(date).replace("-", "")
    if len(q) == 8 and q.isdigit() and len(want) == 8 and want > q:
        raise RuntimeError(f"东财还没有 {want} 的{endpoint}数据(上游最新行情日 {q}):非交易日、还没开盘或数据还没出")
    pool = data.get("pool")
    if pool is not None and not isinstance(pool, list):
        raise RuntimeError(f"东财{endpoint}返回格式不对(pool 不是列表)")
    return pool or []


def _zt_stat(p: dict) -> str:
    z = p.get("zttj") or {}
    return f"{z.get('days', '?')}天{z.get('ct', '?')}板"


# ---------- 打板三池:源换成实测可达的渠道 ----------
# 东财 push2ex(涨停池 / 昨日涨停池 / 炸板池 / 跌停池)在本部署(腾讯云首尔出口)成片不可达(见 deploy/README.md)。
# 替换与保留:
#   - 涨停池 → **同花顺官方数据 API**(`/api/a-share/special-data/limit-up-pool`,配 FUYAO_API_KEY):
#     一次拿到 价格 / 涨停时间(首封) / 题材归因 / 连续连板数 / 封单额(当前 + 峰值),且**支持历史日期**;
#     行业由「官方行业指数 → 成分股」映射补(sources/fuyao_industry.py,落盘缓存)。
#     ⚠️ 官方池不给成交额 / 换手 / 流通市值 ⇒ 这三列由**当天**腾讯快照补(历史日期没有快照,留空)。
#     官方没配 Key / 没回时逐级降级(仅当前数据日):同花顺 dataapi 涨停池 → zx.10jqka 题材接口 → 腾讯快照。
#   - 跌停池 → 腾讯全市场快照(最新价 = 跌停价,逐分比对;含 ST,另有腾讯日线现算的连跌天数)。
#     ⚠️ 官方也有跌停池(带首次/最后跌停时间),但它**不含 ST** 也没有连跌天数,目前这两项我们更全 ⇒ 不换。
#   - 昨日涨停池 → 同花顺涨停揭秘(上一交易日)的名单 + 腾讯快照补**今日**涨跌与换手(这一块本来就是"昨日涨停今日表现");
#   - 炸板池(em_zb_pool)没有可达替代源,保留东财原路径,取不到就如实失败;
#     市场级炸板数 / 炸板池明细走同花顺官方数据 API(见 limit_up_sentiment)。
#   - 连板 / 连跌天数:官方涨停池直接给**连续**连板数;降级链里「N天Y板」N == Y(含"首板")直接采,其余
#     由腾讯日线(不复权)按"涨跌停价逐分比对"现算(低价股按涨跌幅看有 ±0.2% 取整误差)。⚠️ "14天10板" 这种
#     X > Y 的**不是**连板数(区间里夹着没涨停的日子),只能算 —— 线上实测:新华文轩 14天10板 的连续连板数是 2。
#   - 🔴 降级链缺哪些列由映射层写进 missing,绝不编造。
_THS_HARDEN = "http://zx.10jqka.com.cn/event/api/getharden/date/{date}/orderby/date/orderway/desc/charset/GBK/"
_THS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36"
POOL_KLINE_ENRICH_CAP = 160   # 连板数逐只取日线的上限;超出只补成交额居前的这些,其余留空(映射层说明)


def _tx_code(code: str) -> str:
    """6 位代码 → 腾讯带市场前缀的代码(sh / sz / bj)。"""
    c = str(code).strip()
    if c[:2] in ("sh", "sz", "bj"):
        return c
    if c.startswith(("60", "68", "9")):
        return "sh" + c
    if c.startswith(("43", "83", "87", "92")):
        return "bj" + c
    return "sz" + c


def _ths_harden_rows(date_yyyymmdd: str) -> list[dict]:
    """同花顺涨停揭秘:返回里 date ≠ 请求日即视为该日无数据(上游对非交易日回最近一个交易日)。"""
    want = f"{date_yyyymmdd[:4]}-{date_yyyymmdd[4:6]}-{date_yyyymmdd[6:8]}"
    d, last = None, None
    for _ in range(2):  # 单次 12 秒 × 2:实测慢的时候 10 秒以上才回,但页面块等不起 25 秒 × 2(超了会被当成失败记住)
        try:
            d = http_json(_THS_HARDEN.format(date=want), headers={"User-Agent": _THS_UA}, timeout=12)
            break
        except Exception as e:  # noqa: BLE001
            last = e
    if d is None:
        raise RuntimeError(f"同花顺涨停揭秘没取到({type(last).__name__}: {str(last)[:100]})")
    if d.get("errocode", 0) != 0:
        raise RuntimeError(f"同花顺涨停揭秘错误:{d.get('errormsg', '')}")
    rows = [r for r in (d.get("data") or []) if str(r.get("date", "")) == want]
    if not rows:
        raise DataNotAvailable(f"同花顺涨停揭秘没有 {want} 的池子(非交易日,或超出上游保留期)")
    return rows


def _prev_session(session: str) -> str:
    """上一个交易日 = 上证指数日线的倒数第二根日期(腾讯)。

    🔴 不用深交所月历:该站会整站关连接(实测),指数日线里本来就有交易日序列,而且与"上一交易日"的业务口径一致。
    """
    from sources.astock_ported import tencent_kline
    frame = tencent_kline("sh000001", period="day", adjust="", count=10)
    dates = [str(r["date"])[:10] for r in frame.to_dict("records")]
    dates = [d for d in dates if d <= session]
    if len(dates) < 2:
        raise RuntimeError("上证指数日线不足两根,推不出上一个交易日")
    return dates[-2]


def _snapshot_session() -> str:
    """当前快照对应的交易日(YYYY-MM-DD)= 上证指数日线的最后一根日期(腾讯,稳定可达)。

    🔴 不用深交所月历推:深交所在连通请求下会整站关连接(实测),而"快照是哪一天的"完全能从指数日线读出来 ——
      盘中最后一根是今天(未收完),盘前 / 周末 / 长假停在上一个交易日,与快照的口径天然一致。
    """
    from sources.astock_ported import tencent_kline
    frame = tencent_kline("sh000001", period="day", adjust="", count=3)
    recs = frame.to_dict("records")
    if not recs:
        raise DataNotAvailable("上证指数日线为空,推不出当前快照交易日")
    return str(recs[-1]["date"])[:10]


def _pool_default_date() -> str:
    """池子端点的默认日期 = **当前数据日**(不是本机今天):凌晨 / 周末 / 长假里,快照停在上一个交易日,
    按"今天"去要只会被如实拒绝,页面明明有数据却整块空白(实测 02:43 请求就撞上这个)。"""
    return _snapshot_session().replace("-", "")


def _consecutive_limits(closes: list[float], limit_pct: float, direction: int = 1) -> int:
    """到最后一根为止的连续涨(跌)停根数(涨跌停价逐分比对,与快照判定同一口径)。

    🔴 档位价必须走 `prices.limit_prices`(Decimal + ROUND_HALF_UP):Python 的 `round()` 是银行家舍入,
       10% 档 100 元以下有 131 个价位与交易所差 1 分 —— 会让连板串在真封板的那天断掉。
    """
    n = 0
    for i in range(len(closes) - 1, 0, -1):
        prev = closes[i - 1]
        if not prev:
            break
        up, down = prices.limit_prices(prev, limit_pct)
        lim = up if direction > 0 else down
        if prices.at_price(closes[i], lim):
            n += 1
        else:
            break
    return n


def _limit_days_map(members: list[dict], direction: int, session: str) -> dict:
    """逐只取腾讯日线算连板 / 连跌天数:{code(6 位): 天数};单只失败留空(不进结果)。"""
    from concurrent.futures import ThreadPoolExecutor
    from sources.astock_ported import tencent_kline
    out: dict = {}
    if not members:
        return out

    def one(row: dict):
        code = str(row.get("code") or "")
        try:
            frame = tencent_kline(_tx_code(code), period="day", adjust="", count=30)
            recs = frame.to_dict("records")
            closes = [float(r["close"]) for r in recs]
            if not recs or str(recs[-1]["date"])[:10] != session:
                return code, None   # 最新一根不是这个数据日:不拿旧日线硬算
            n = _consecutive_limits(closes, float(row.get("limit_pct") or 10.0), direction)
            return code, (n or None)
        except Exception:  # noqa: BLE001
            return code, None

    with ThreadPoolExecutor(max_workers=8) as ex:
        for code, n in ex.map(one, members):
            if n is not None:
                out[code] = n
    return out


def _boards_from_high_days(high_days: str) -> Optional[int]:
    """同花顺 "N天Y板" → 连板数,**只白拿能确定的**:

    - "首板" / "1天1板":窗口里就一天涨停 ⇒ 连板数 = 1;
    - N == Y:这 N 天每天都是涨停 ⇒ 连续 N 个涨停,连板数就是 Y;
    - N > Y(如 "14天10板"):区间里夹着没涨停的日子,**连续**连板数得逐只算 —— 这里返回 None,
      交给腾讯日线现算(线上实测:新华文轩 14天10板 的连续连板是 2 板)。
    """
    t = str(high_days or "").strip()
    if t == "首板":
        return 1
    m = re.fullmatch(r"(\d+)天(\d+)板", t)
    if not m:
        return None
    x, y = int(m.group(1)), int(m.group(2))
    return y if x == y and y >= 1 else None


def _tx_snapshot_by_code(pre: Optional[dict] = None) -> dict:
    """腾讯全市场快照按 6 位代码索引(补数用);取不到返回空表,不抛。

    `pre` = 已经拉过的快照(兜底路径先拉过一次):别再拉第二遍 —— 一份快照 27 页,
    降级路径本来就发生在源不稳的时候,省这一下能让整块不被拖垮。
    """
    if pre is not None:
        return {str(r["code"])[2:]: r for r in pre.get("rows") or []}
    try:
        from sources.tencent_rank import cn_market_snapshot
        return {str(r["code"])[2:]: r for r in cn_market_snapshot()["rows"]}
    except Exception:  # noqa: BLE001  补数失败不影响池子本体
        return {}


def _pool_day(date: Optional[str]) -> str:
    """池子端点收到的日期 → YYYY-MM-DD(调用方可能给 YYYYMMDD)。"""
    d = str(date or "").strip()
    return f"{d[:4]}-{d[4:6]}-{d[6:]}" if len(d) == 8 and d.isdigit() else d


def em_zt_pool(date: Optional[str] = None) -> list[dict]:
    """涨停池(date=YYYYMMDD):code/name/price/pct/amount/turnover/float_cap/limit_days/zt_stat/reason/first_seal/seal_fund/industry。

    源(逐级降级,缺什么由映射层写进 missing,不编造):
      ① **同花顺官方数据 API 涨停池**(`/api/a-share/special-data/limit-up-pool`,配 FUYAO_API_KEY):
         一次拿到 价格 / 涨停时间(首封) / 题材归因 / **连续连板数** / 封单额(当前 + 峰值);**支持历史日期**;
      ② 官方不可用时退现状链(仅**当前数据日**):同花顺 dataapi 涨停池 → zx.10jqka 题材接口 → 腾讯全市场快照;
      ③ 行业归属:官方行业指数 → 成分股映射(与池子来源无关,见 sources/fuyao_industry.py,落盘缓存);
      ④ 成交额 / 换手 / 流通市值:官方池与历史日期都**不给这三列** ⇒ 由**当天**腾讯快照补(历史日期留空)。

    🔴 连板数:官方 `continue_day_cnt` 就是**连续**连板数(实测与腾讯日线现算逐只一致,含「14天10板→2连板」),
       所以走官方时**不再**逐只取日线;降级链才用「N天Y板 N==Y 直采 + 其余日线现算」。
    🔴 官方池对非交易日 / 超出保留期 / 未来日期返回 **0 条**(不是报错)⇒ 这里当"这一天没有数据"处理,
       不当成「0 家涨停」(空池语义在映射层),也不会拿别的日子的池子冒充。
    """
    want = _pool_day(date or _pool_default_date())
    session = _snapshot_session()
    is_current = want == session
    # 🔴 比当前数据日**还晚**的日子(今天还没开盘 / 未来日期):官方涨停池会把**最近一个交易日**的池子回给你,
    #    而响应里没有"数据日"可核(实测 2026-10-16 凌晨请求 10-16 拿到的是 10-15 的 36 只,timestamp 只是请求时刻)
    #    ⇒ 只能按我们自己的数据日把关,如实说"这一天还没有数据",绝不拿昨天的池子冒充今天。
    if want > session:
        raise DataNotAvailable(f"涨停池 {want} 还没有数据(当前数据日 {session}):这一天还没开盘或不是交易日")
    #: 池子**来源降级**才进 `_fallback_from`(映射层用它解释"这一份是哪来的");行业映射的说明另走 info,
    #: 不能混进去 —— 混进去会让"没有炸板次数(来源:行业映射…命中 2/2 只)"这种话出现在缺口里。
    fallback: list[str] = []
    info: list[str] = []
    rows: list[dict] = []
    ref: Optional[str] = None
    snap_rows: Optional[dict] = None

    # ① 官方涨停池(历史 + 当日都支持)
    official: list[dict] = []
    try:
        from sources.fuyao_pool import limit_up_pool as fuyao_limit_up_pool
        official = fuyao_limit_up_pool(want)
    except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:如实记,退现状链
        fallback.append(f"同花顺官方涨停池没回({type(e).__name__}: {str(e)[:90]})")
    if official:
        ref = last_raw_ref()
        rows = [{"code": p["code"], "name": p["name"], "price": p.get("price"), "pct": p.get("pct"),
                 "amount": None, "turnover": None, "float_cap": None, "reason": p.get("reason", ""),
                 "first_seal": str(p.get("first_seal") or ""), "seal_fund": p.get("seal_fund"),
                 "max_seal_fund": p.get("max_seal_fund"), "break_times": None, "board_type": "",
                 "limit_days": p.get("limit_days"), "industry": ""} for p in official if p.get("code")]
        # 逐股开板次数:官方池**不含这一列**(2026-10-16 复核),只有同花顺 dataapi 涨停池的 `open_num` 有 ⇒
        # 官方主源时补拉一次 dataapi(与官方同一个境内出口,实测 0.1~0.3 秒;历史日期也给)。
        # 🔴 补数失败只留空,不当成取数失败、不编 0 —— 「这一列没有」的缺口由映射层照写(口径见 registry notes)。
        try:
            from sources.ths import ths_limit_up_pool
            aux = ths_limit_up_pool(want.replace("-", ""))
        except Exception as e:  # noqa: BLE001  源抖动 / 限流 / 中继没通:如实记一句,不拖垮整块
            aux = []
            info.append(f"开板次数补数没取到(同花顺 dataapi 涨停池:{type(e).__name__}: {str(e)[:60]})")
        if aux:
            by_code = {str(p.get("code") or ""): p.get("break_times") for p in aux if p.get("code")}
            hit = 0
            for r in rows:
                v = by_code.get(str(r.get("code") or ""))
                if v is not None:
                    r["break_times"] = v
                    hit += 1
            info.append(f"开板次数(dataapi 口径)补到 {hit}/{len(rows)} 只")
        elif not info:
            info.append("开板次数这次没补到(同花顺 dataapi 涨停池没回)")
    elif not is_current:
        # 官方没给这一天(非交易日 / 超出保留期 / 未来日期 / 官方源不可用),而其余源只服务当前数据日
        raise DataNotAvailable(
            f"涨停池 {want} 没有数据(官方口径 {'最近' if is_current else '非当日'}返回 0 条:非交易日 / 超出保留期 / 未来日期),"
            f"腾讯快照口径只有当前数据日({session})")
    else:
        try:
            from sources.ths import ths_limit_up_pool
            raw = ths_limit_up_pool(want.replace("-", ""))
        except Exception as e:  # noqa: BLE001  同花顺 dataapi 不可达(中继没通 / 源抖动)⇒ 降级,不拖垮整块
            fallback.append(f"同花顺 dataapi 涨停池没回({type(e).__name__}: {str(e)[:80]})")
            raw = []
        if raw:
            ref = last_raw_ref()
            rows = [{"code": str(p.get("code") or ""), "name": str(p.get("name") or ""), "price": p.get("price"), "pct": p.get("pct"),
                     "amount": p.get("amount"), "turnover": p.get("turnover"), "float_cap": p.get("float_cap"),
                     "reason": str(p.get("reason") or ""), "first_seal": str(p.get("first_time") or ""),
                     "seal_fund": p.get("seal_amount"), "break_times": p.get("break_times"), "board_type": str(p.get("board_type") or ""),
                     "high_days": str(p.get("high_days") or ""), "industry": ""} for p in raw if p.get("code")]
        else:
            try:
                harden = _ths_harden_rows(want.replace("-", ""))
            except Exception as e:  # noqa: BLE001  题材接口也没回 ⇒ 退腾讯快照
                fallback.append(f"同花顺涨停揭秘也没回({type(e).__name__}: {str(e)[:100]})")
                harden = []
            if harden:
                ref = last_raw_ref()
                rows = [{"code": str(p.get("code") or ""), "name": str(p.get("name") or ""), "price": None, "pct": None, "amount": None,
                         "turnover": None, "float_cap": None, "reason": str(p.get("reason") or ""), "first_seal": str(p.get("first_seal") or ""),
                         "seal_fund": None, "break_times": None, "board_type": "", "high_days": "", "industry": ""} for p in harden if p.get("code")]
            else:
                # 🔴 最后一档:腾讯快照按涨跌停价逐分判定。题材 / 首封 / 封单额都留空(上面的 notes 会说明为什么)
                from sources.tencent_rank import cn_market_snapshot
                full = cn_market_snapshot()
                snap_rows = full
                ref = last_raw_ref()
                rows = [{"code": str(r["code"])[2:], "name": str(r.get("name") or ""), "price": r.get("price"), "pct": r.get("pct"),
                         "amount": r.get("amount"), "turnover": r.get("turnover_rate"), "float_cap": r.get("float_cap"),
                         "reason": "", "first_seal": "", "seal_fund": None, "break_times": None, "board_type": "", "high_days": "",
                         "industry": "", "limit_pct": r.get("limit_pct") or 10.0}
                        for r in full["rows"] if r.get("is_limit_up")]
                # 🔴 快照要翻 27 页,失败的页会让家数**偏小** —— 不说出来,页面就把"缺页的近似值"当全市场家数读
                #    (与主力净额榜 / 涨跌分布同一套措辞,见 mappers.py)
                pages = full.get("failed_pages") or []
                if pages:
                    info.append(f"腾讯快照有 {len(pages)} 页没取到,涨停家数是**近似值**(偏小)")

    # ③ 行业归属:同花顺一级行业指数成分股映射(与池子来源**无关**,官方池挂了也要有 —— 带落盘缓存的日更映射)。
    #    取不到就留空:连板股表的行业列整列不出、涨停分档如实说做不了,不猜。
    try:
        from sources.fuyao_industry import industry_map
        imap, built_at, inotes = industry_map()
        info.extend(inotes)
        if imap and rows:
            hit = 0
            for r in rows:
                name = imap.get(r.get("code") or "") or ""
                if name:
                    r["industry"], r["industry_as_of"], hit = name, built_at, hit + 1
            info.append(f"行业:同花顺一级行业(映射建于 {built_at or '?'}),命中 {hit}/{len(rows)} 只")
    except Exception as e:  # noqa: BLE001  行业没了不影响池子本体
        info.append(f"行业映射没取到({type(e).__name__}: {str(e)[:80]})")

    # ④ 成交额 / 换手 / 流通市值:只有当天快照有(历史日期没有快照 ⇒ 这三列留空,不拿今天的数字冒充那一天)
    if is_current:
        snap = _tx_snapshot_by_code(snap_rows)
        for r in rows:
            s = snap.get(r["code"]) or {}
            for key, snap_key in (("amount", "amount"), ("turnover", "turnover_rate"), ("float_cap", "float_cap")):
                if s.get(snap_key) is not None:
                    r[key] = s[snap_key]
            if r.get("price") is None and s.get("price") is not None:
                r["price"] = s["price"]
            if r.get("pct") is None and s.get("pct") is not None:
                r["pct"] = s["pct"]
            r["limit_pct"] = r.get("limit_pct") or s.get("limit_pct") or 10.0
            if not r.get("name"):
                r["name"] = str(s.get("name") or "")
    # 连板数:官方给了就用官方的;降级链里能白拿的直采,拿不准的逐只取腾讯日线算
    # (上限 POOL_KLINE_ENRICH_CAP 是"别把腾讯打爆"的护栏,不是因为数据只有这些)
    need: list[dict] = []
    for r in rows:
        if r.get("limit_days") is None:
            n = _boards_from_high_days(r.pop("high_days", ""))
            r["limit_days"] = n
            if n is None:
                need.append(r)
    need.sort(key=lambda r: -(r.get("amount") or 0.0))
    days = _limit_days_map(need[:POOL_KLINE_ENRICH_CAP], 1, session) if need else {}
    for r in need:
        if r["limit_days"] is None:
            r["limit_days"] = days.get(r["code"])
    for r in rows:
        n = r.get("limit_days")
        r["zt_stat"] = f"{n}板" if n else ""
        if fallback:
            r["_fallback_from"] = "; ".join(fallback)
        if info:   # 说明性信息(行业映射建于哪天 / 命中多少只 / 开板次数补到几只)挂在行上,由映射层附到对应证据的 note
            r["_source_notes"] = "; ".join(info[:4])
    rows.sort(key=lambda r: (-(r.get("limit_days") or 0), -(r.get("amount") or 0.0)))
    return [{**r, "_raw": ref} for r in rows]


def em_zb_pool(date: Optional[str] = None) -> list[dict]:
    # 🔴 默认日期取**当前数据日**(不是本机今天):盘前 / 周末 / 长假里按"今天"去要必被拒
    #    (同页另外三个池都走 _pool_default_date;炸板池漏了,盘前打开复盘页整块报"还没到 09:25")
    date = date or _pool_default_date()
    rows = [{"code": p["c"], "name": p["n"], "price": p["p"] / 1000, "limit_price": p["ztp"] / 1000, "pct": round(p["zdp"], 2), "turnover": round(p["hs"], 2),
             "first_seal": _fmt_zt_time(p["fbt"]), "break_times": p["zbc"], "amplitude": round(p["zf"], 2), "speed": round(p["zs"], 2), "industry": p.get("hybk", ""), "zt_stat": _zt_stat(p)}
            for p in _em_zt_api("getTopicZBPool", "fbt:asc", date)]
    ref = last_raw_ref()
    return [{**r, "_raw": ref} for r in rows]


def em_dt_pool(date: Optional[str] = None) -> list[dict]:
    """跌停池:**同花顺官方跌停池**(带首次/最后跌停时间)为主源,官方没回退腾讯快照。

    🔴 两边**口径不同,必须写在 note 里**(家数会差几只,不交代就成了"数字自己变了"):
      - 官方:封住跌停且**不含 ST**;也没有"连跌天数"(那一列留空,不硬凑日线);
      - 腾讯快照(回落路径):最新价 = 跌停价逐分比对,**含 ST**;连跌天数由日线现算。
    """
    want = _pool_day(date or _pool_default_date())
    session = _snapshot_session()
    if want > session:   # 还没开盘 / 未来日期:官方会把最近一个交易日的池子回给你,不能拿它冒充
        raise DataNotAvailable(f"跌停池 {want} 还没有数据(当前数据日 {session})")
    notes: list[str] = []
    rows: list[dict] = []
    try:
        from sources.fuyao_pool import limit_down_pool as fuyao_limit_down_pool
        off = fuyao_limit_down_pool(want)
    except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:退快照口径
        notes.append(f"同花顺官方跌停池没回({type(e).__name__}: {str(e)[:80]})")
        off = []
    if off:
        rows = [{"code": p["code"], "name": p["name"], "price": p.get("price"), "pct": p.get("pct"),
                 "turnover": p.get("turnover"), "amount": None, "float_cap": None,
                 "first_limit_time": p.get("first_limit_time", ""), "last_limit_time": p.get("last_limit_time", ""),
                 "dt_days": None, "industry": ""} for p in off]
        notes.append(f"跌停池:同花顺官方口径({len(rows)} 只,不含 ST),带首次 / 最后跌停时间")
    else:
        if not off and not notes:
            notes.append("同花顺官方跌停池是空的(非交易日 / 超出保留期?)")
        from sources.tencent_rank import cn_market_snapshot
        snap = cn_market_snapshot()
        members = [r for r in snap["rows"] if r.get("is_limit_down")]
        members.sort(key=lambda r: -(r.get("amount") or 0.0))
        enrich = members[:POOL_KLINE_ENRICH_CAP]
        days = _limit_days_map([{"code": str(r["code"])[2:], "limit_pct": r.get("limit_pct")} for r in enrich], -1, session)
        rows = [{"code": str(r["code"])[2:], "name": r["name"], "price": r["price"], "pct": r["pct"], "turnover": r.get("turnover_rate"),
                 "amount": r.get("amount"), "float_cap": r.get("float_cap"),
                 "first_limit_time": "", "last_limit_time": "",
                 "dt_days": days.get(str(r["code"])[2:]), "industry": ""} for r in members]
        notes.append(f"跌停池:腾讯快照口径({len(rows)} 只,最新价 = 跌停价,含 ST;不含首末跌停时间)")
        # 快照缺页 ⇒ 家数偏小:如实标注(别让读者把它当全市场跌停家数)
        pages = snap.get("failed_pages") or []
        if pages:
            notes.append(f"腾讯快照有 {len(pages)} 页没取到,跌停家数是**近似值**(偏小)")
        rows.sort(key=lambda r: -(r.get("amount") or 0.0))
    ref = last_raw_ref()
    return [{**r, "_raw": ref, "_source_notes": "; ".join(notes)} for r in rows]


def _yzt_prev_pool(prev_session: str) -> tuple[list[dict], list[str]]:
    """昨日的涨停名单与板数:取自**同花顺官方上一交易日池子**。

    🔴 为什么换源:原来的名单来自 `zx.10jqka` 强势股接口(实测 0.7 秒成功 / 12 秒超时交替),它一抖,
       「昨日涨停今日表现」整块就跟着空;官方池支持历史,而且**顺带给了昨日首封时间 / 题材 / 连板数**
       (连板数是复盘页晋级分层要用的那一列,以前固定留空 ⇒ 四个格子全空)。
    取不到就返回空列表 + note,调用方回落 `zx.10jqka`(原来的路径)。
    """
    try:
        from sources.fuyao_pool import limit_up_pool as fuyao_limit_up_pool
        rows = fuyao_limit_up_pool(prev_session)
        return rows, ([f"昨日名单:同花顺官方上一交易日({prev_session})池子 {len(rows)} 只(含昨日首封 / 题材 / 连板数)"] if rows else
                      [f"昨日名单:官方上一交易日({prev_session})池子是空的,回落同花顺涨停揭秘"])
    except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:如实记,回落原路径
        return [], [f"昨日名单/连板数没走官方(上一交易日池子:{type(e).__name__}: {str(e)[:70]}),回落同花顺涨停揭秘"]


def _tdx_day_quotes(want: str) -> dict:
    """**历史某一天**全市场的收盘价与涨跌幅:{6 位代码: {"name","price","pct"}}(通达信盘后包,一次下载)。

    只给"复盘看已经收完盘的那一天"用 —— 腾讯快照口径只有**当前数据日**,盘中看上一个交易日时
    那天的涨跌它给不了。涨跌幅 = close ÷ prev_close − 1,`prev_close` 是**除权调整后**的昨收,
    与交易所 / 行情软件显示的涨跌幅同口径(不是拿两个原始收盘价硬减)。

    盘后包没发布(非交易日 / 太早)、下载失败都**抛错**由调用方如实记 —— 不返回半张表冒充全市场。
    """
    from sources.astock_ported import tdx_daily_package
    frame = tdx_daily_package(want)
    out: dict = {}
    for r in frame.to_dict("records"):
        code = str(r.get("code") or "")
        try:
            prev, close = float(r.get("prev_close")), float(r.get("close"))
        except (TypeError, ValueError):
            continue
        if not code or prev <= 0 or close <= 0:
            continue
        out[code] = {"name": str(r.get("name") or ""), "price": close, "pct": round((close / prev - 1) * 100, 2)}
    return out


def em_yzt_pool(date: Optional[str] = None) -> list[dict]:
    """昨日涨停今日表现:上一交易日的涨停名单 + **date 这一天**的涨跌 / 价格。

    名单与 y_limit_days(昨日为止的连板数)/ y_first_seal(昨日首封)/ reason(昨日题材)都优先取
    **同花顺官方上一交易日池子**;官方不可用时回落 `zx.10jqka` 强势股接口(那时连板数留空 + note)。

    🔴 price / pct 是 **date 这一天**的(这块问的就是"昨天涨停的那批在这一天怎么样"),按两条路取:
      - date == 当前数据日(盘前 / 盘后 / 实时看今天):腾讯全市场快照,顺带给换手 / 振幅;
      - date < 当前数据日(**盘中在复盘上一个交易日**):快照里已经没有那天的价 ⇒
        用**通达信盘后包**现算那天的收盘与涨跌(见 `_tdx_day_quotes`);换手 / 振幅这一路没有,留空。
    """
    want = _pool_day(date or _pool_default_date())
    session = _snapshot_session()
    if want > session:
        raise DataNotAvailable(f"昨日涨停 {want} 还没有数据(当前数据日 {session}):这一天还没开盘或不是交易日")
    prev = _prev_session(want)
    official, notes = _yzt_prev_pool(prev)
    if official:
        ref = last_raw_ref()
        src = official
    else:
        raw = _ths_harden_rows(prev.replace("-", ""))
        ref = last_raw_ref()
        src = [{"code": p.get("code"), "name": p.get("name"), "reason": p.get("reason", ""),
                "first_seal": "", "limit_days": None} for p in raw]
    if want == session:
        snap = _tx_snapshot_by_code()
        quotes = {c: {"name": s.get("name", ""), "price": s.get("price"), "pct": s.get("pct"),
                      "turnover": s.get("turnover_rate"), "amplitude": s.get("amplitude")} for c, s in snap.items()}
    else:
        try:
            quotes = _tdx_day_quotes(want)
            notes.append(f"涨跌 / 价格:{want} 的收盘与涨跌按**通达信盘后包**现算(腾讯快照口径只有当前数据日 {session},没有那天的价;换手 / 振幅这一路没有)")
        except Exception as e:  # noqa: BLE001  盘后包没发布 / 下载失败:名单照给,涨跌留空(不编)
            quotes = {}
            notes.append(f"涨跌 / 价格没取到(通达信盘后包 {want}:{type(e).__name__}: {str(e)[:80]});名单仍照给")
    rows = []
    for p in src:
        code = str(p.get("code") or "")
        if not code:
            continue
        q = quotes.get(code) or {}
        rows.append({"code": code, "name": p.get("name") or q.get("name", ""), "price": q.get("price"), "pct": q.get("pct"),
                     "turnover": q.get("turnover"), "amplitude": q.get("amplitude"), "reason": str(p.get("reason") or ""),
                     "y_first_seal": str(p.get("first_seal") or ""), "y_limit_days": p.get("limit_days"),
                     "industry": "", "zt_stat": "", "y_date": prev, "_source_notes": "; ".join(notes)})
    rows.sort(key=lambda r: -(r.get("pct") if r.get("pct") is not None else -999))
    return [{**r, "_raw": ref} for r in rows]


def limit_up_sentiment(date: Optional[str] = None) -> dict:
    """打板情绪计数:涨停(同花顺官方池)/ 跌停(腾讯快照)/ **炸板 + 封板率 + 触及涨停 + 档位晋级率(同花顺官方)**。

    🔴 炸板(曾涨停后打开)长期没有可达口径(东财 push2ex 本机不可达,同花顺 / 腾讯快照都没有这个字段);
    2026-10-15 起走同花顺官方接口(见 sources/fuyao.py):官方 `open_stock_count` 与炸板池**同口径**
    (实测都是 7 家)。**Key 没配或取不到时维持原样**:zb_count 返回 None 并带 note(映射层记进 missing),
    不写 0 冒充"今天没有炸板"。
    官方 `limit-up-statistics` 另外给 封板率 / 触及涨停家数 / 连板档位家数与**档位晋级率** / 精确连板家数:
    这些进证据供复盘与页面读(我们自己从两个池算的晋级还在,作为交叉口径)。
    """
    date = date or _pool_default_date()
    zt = em_zt_pool(date)
    notes: list = []
    dt: list = []
    try:
        dt = em_dt_pool(date)
    except Exception as e:  # noqa: BLE001  跌停池没了不拖垮涨停侧
        notes.append(f"跌停池没取到({type(e).__name__}: {str(e)[:100]})")
    zb: list = []
    zb_count: Optional[int] = None
    try:
        from sources.fuyao import break_stats
        zb_count, zb, fy_notes = break_stats(date)
        notes.extend(fy_notes)
        if zb_count is None:
            notes.append("炸板数这次没取到(官方统计与炸板池都没回;不写 0)")
    except Exception as e:  # noqa: BLE001  含"未配置 Key":保持原行为(缺口如实记)
        notes.append(f"炸板数没有可达替代源(同花顺官方接口未用上:{type(e).__name__}: {str(e)[:70]})")
    # 官方打板统计:封板率 / 触及涨停 / 档位晋级率 / 精确连板家数(拿不到不影响计数)
    stats: dict = {}
    try:
        from sources.fuyao import limit_up_statistics
        stats = limit_up_statistics(date)
    except Exception as e:  # noqa: BLE001
        notes.append(f"官方打板统计没取到({type(e).__name__}: {str(e)[:70]})")
    return {"date": date, "zt_count": len(zt), "zb_count": zb_count, "dt_count": len(dt), "zt": zt, "zb": zb, "dt": dt, "notes": notes,
            "seal_rate": stats.get("seal_rate"), "touched_count": stats.get("touched_limit_up_stock_count"),
            "board_stats": stats.get("page_boards") or [], "exact_boards": stats.get("exact_boards") or []}


_MONITOR_MARKET = {"1": "SH", "0": "SZ", "B": "BJ"}


def em_stock_monitor(only_active: bool = True) -> list[dict]:
    """东财重点监控池(风险警示名单 + 生效窗口):[{code, name, market, start, end, link}]"""
    rows = em_json("https://mobappconfig.securities.eastmoney.com/emcfg/stock_monitor.json", headers={"Referer": "https://vipmoney.eastmoney.com/"}, timeout=20) or []
    today = _today()
    out = []
    for x in rows:
        start, end = x.get("VALIDATESTARTDATE", ""), x.get("VALIDATEENDDATE", "")
        if only_active and not (start <= today <= end):
            continue
        mk = str(x.get("MARKET", "")).upper()
        out.append({"code": x.get("STKCODE", ""), "name": x.get("STKNAME", ""), "market": _MONITOR_MARKET.get(mk, f"?{mk}"), "start": start, "end": end, "link": x.get("LINK_URL", "")})
    return out


ANOMALY_BASE = "https://dycalchis.eastmoney.com/price-anomaly"
HQ_PARAMS = {"team": "h5", "product": "EastMoney", "client": "WAP", "version": "9001", "name": "WAP", "user": "123"}
ANOMALY_RULES = {1: "主板连续10个交易日内4次出现同向异常波动", 2: "创业板连续10个交易日内3次出现同向异常波动", 3: "科创板连续10个交易日内3次出现同向异常波动",
                 4: "连续十个交易日内日收盘价涨跌幅偏离值累计达到+100%", 5: "连续十个交易日内日收盘价涨跌幅偏离值累计达到-50%", 6: "连续三十个交易日内日收盘价涨跌幅偏离值累计达到+200%",
                 7: "连续三十个交易日内日收盘价涨跌幅偏离值累计达到-70%", 8: "北交所连续10个交易日内3次出现同向异常波动", 40: "连续十个交易日内日收盘价涨跌幅偏离值累计达到+150%",
                 50: "连续十个交易日内日收盘价涨跌幅偏离值累计达到-60%", 60: "连续30个交易日内日收盘价涨跌幅偏离值累计达到+300%", 70: "连续30个交易日内日收盘价涨跌幅偏离值累计达到-75%"}


def _anomaly_market(code, m, board=None) -> str:
    c = str(code or "")
    if c.startswith("920") or c[:2] in ("43", "83", "87") or board == 8:
        return "BJ"
    return "SH" if m == 1 else "SZ"


def _anomaly_get(path: str, page_size: int, page_no: int, **extra) -> dict:
    d = em_json(f"{ANOMALY_BASE}/{path}", params={**HQ_PARAMS, "pageSize": str(page_size), "pageNo": str(page_no), **extra}, headers={"Referer": "https://vipmoney.eastmoney.com/"}, timeout=20)
    if d.get("result") != 0:
        raise RuntimeError(f"东财异动接口拒绝: result={d.get('result')} msg={d.get('msg')!r}")
    return d


def em_price_anomaly(page_size: int = 200, page_no: int = 1) -> dict:
    d = _anomaly_get("list", page_size, page_no)
    items = []
    for x in d.get("data") or []:
        e = x.get("e")
        key = e * 10 if (x.get("s") == 6 and e in (4, 5, 6, 7)) else e
        items.append({"code": x.get("c"), "name": x.get("n"), "market": _anomaly_market(x.get("c"), x.get("m"), x.get("s")), "change_pct": x.get("a"), "deviation": x.get("x"),
                      "days": x.get("d"), "board": x.get("s"), "rule_code": key, "rule": ANOMALY_RULES.get(key, f"未知规则码 {key}"), "is_today": x.get("o") != 2})
    return {"date": str(d.get("date", "")), "pages": d.get("pages", 0), "items": items}


def em_price_anomaly_count(page_size: int = 50, page_no: int = 1, sort_key: str = "", sort_dir: str = "") -> dict:
    d = _anomaly_get("count", page_size, page_no, sortKey=sort_key, sortDir=sort_dir)
    items = [{"code": x.get("c"), "name": x.get("n"), "market": _anomaly_market(x.get("c"), x.get("m"), x.get("s")), "price": x.get("p"), "change_pct": x.get("a"), "times": x.get("t"),
              "deviation": x.get("x"), "days": x.get("d"), "board": x.get("s")} for x in d.get("data") or []]
    return {"date": str(d.get("date", "")), "pages": d.get("pages", 0), "items": items}


# ---------- 10.2 人气榜 / 概念命中(emappdata,POST) ----------
EM_HOT_BODY = {"appId": "appId01", "globalId": "786e4c21-70dc-435a-93bb-38"}


def em_hot_rank(top: int = 50) -> list[dict]:
    """人气榜:rank/code/name/price/pct/rank_chg/heat(名称 / 价格 / 涨跌幅用腾讯快照批量补)。

    主源 = **同花顺官方热股榜**(24 小时榜;排序与热度值都是官方口径,还带排名变化与趋势词);
    官方没回退东财 emappdata(原来的路径)。**价格 / 涨跌幅两边都不带** ⇒ 由腾讯 qt 快照批量补
    (GBK 文本,一批一次请求;补数失败只是没有名称 / 价格,不编造)。
    """
    notes: list[str] = []
    out: list[dict] = []
    try:
        from sources.fuyao_pool import hot_stock_list
        off = hot_stock_list("day", min(int(top), 100))
        if off:
            from sources.tencent_rank import quote_snapshot
            ref = last_raw_ref()
            try:
                quotes = quote_snapshot([_tx_code(str(r["code"])) for r in off], timeout=12)
            except Exception:  # noqa: BLE001  补数失败不拖垮榜单
                quotes = {}
            for r in off:
                q = quotes.get(_tx_code(str(r["code"]))) or {}
                out.append({"rank": r.get("rank"), "code": r["code"], "name": r.get("name") or q.get("name", ""),
                            "price": q.get("price"), "pct": q.get("pct"), "rank_chg": r.get("rank_chg"),
                            "heat": r.get("heat"), "trend": r.get("rank_trend"), "_raw": ref})
            notes.append(f"人气榜:同花顺官方热股榜(24 小时,{len(out)} 只,带热度值 / 排名变化);价格由腾讯快照补")
            # 🔴 note 必须挂到行上(`_source_notes`):两个分支各自 `return out`,写在列表里的说明会被丢掉 ——
            #    页面/agent 就分不清看到的是"官方热股榜"还是"东财人气榜"(换源后数字变化无法解释)
            sn = "; ".join(notes)
            return [{**r, "_source_notes": sn} for r in out]
        notes.append("同花顺官方热股榜是空的,回落东财人气榜")
    except Exception as e:  # noqa: BLE001  没配 Key / 限流 / 断网:回落东财
        notes.append(f"同花顺官方热股榜没回({type(e).__name__}: {str(e)[:70]}),回落东财人气榜")
    import requests
    from sources._http import record_raw
    resp = requests.post("https://emappdata.eastmoney.com/stockrank/getAllCurrentList", json={**EM_HOT_BODY, "marketType": "", "pageNo": 1, "pageSize": top}, headers={"User-Agent": UA}, timeout=15)
    resp.raise_for_status()
    raw_rank = record_raw(resp.content, "json", resp.url)
    data = resp.json().get("data") or []
    if not data:
        return []
    from sources.tencent_rank import quote_snapshot
    codes = [("sh" if str(it["sc"]).startswith("SH") else "sz") + str(it["sc"])[2:] for it in data]
    try:
        quotes = quote_snapshot(codes, timeout=12)
    except Exception:  # noqa: BLE001  补数失败不拖垮榜单
        quotes = {}
    out = []
    for it in data:
        code = str(it["sc"])[2:]
        q = quotes.get(("sh" if str(it["sc"]).startswith("SH") else "sz") + code) or {}
        out.append({"rank": it["rk"], "code": code, "name": q.get("name", ""), "price": q.get("price"), "pct": q.get("pct"), "rank_chg": it.get("hisRc"), "_raw": raw_rank})
    sn = "; ".join(notes) or "人气榜:东财 emappdata 口径(排名按东财自己的热度)"
    return [{**r, "_source_notes": sn} for r in out]


def em_hot_concept(code: str) -> list[dict]:
    """个股热门概念命中:[{concept, bk, hit}](按热度降序)"""
    import requests
    from sources._http import record_raw
    digits, market = norm_ticker(code, stock_only=True)
    resp = requests.post("https://emappdata.eastmoney.com/stockrank/getHotStockRankList", json={**EM_HOT_BODY, "srcSecurityCode": market + digits}, headers={"User-Agent": UA}, timeout=10)
    resp.raise_for_status()
    record_raw(resp.content, "json", resp.url)
    return [{"concept": x.get("conceptName"), "bk": x.get("conceptId"), "hit": x.get("hitCount")} for x in resp.json().get("data") or []]


# ---------- 全球(美股 / 港股):global-stock-data §1.3 / §4.1 / §4.2 / §5.1 / §8.1 / §8.4 ----------
_GLOBAL_SECID: dict = {}
_MKT_SUFFIX = {105: "O", 106: "N", 107: "A"}


def suggest_rows(keyword: str, count: int = 10) -> list[dict]:
    """东财搜索框同款联想接口(支持代码 / 中文名 / 拼音首字母),原样返回各行:
    Code / Name / MktNum / SecurityTypeName / Classify / PinYin。不做市场过滤,由调用方按需筛。"""
    d = em_json("https://searchapi.eastmoney.com/api/suggest/get", params={"input": keyword, "type": 14, "token": "D43BF722C8E33BDC906FB84D85E326E8", "count": count}, timeout=10)
    return [it for it in (d.get("QuotationCodeTable") or {}).get("Data") or [] if isinstance(it, dict)]


def stock_search(keyword: str, count: int = 10) -> list[dict]:
    """东财全球搜索:[{code, name, mkt_num(105 NASDAQ / 106 NYSE / 107 美股 ETF / 116 港股), market_name, security_type}]"""
    out = []
    mm = {"105": "NASDAQ", "106": "NYSE", "107": "US_OTHER", "116": "HK"}
    for it in suggest_rows(keyword, count):
        mkt = str(it.get("MktNum", ""))
        if mkt in mm:
            out.append({"code": it.get("Code"), "name": it.get("Name"), "mkt_num": int(mkt), "market_name": mm[mkt], "security_type": it.get("SecurityTypeName")})
    return out


def resolve_global_secid(symbol: str, market: str = "US") -> tuple[int, str]:
    """→ (mkt_num, code):港股固定 116;美股先查搜索接口(精确匹配 Code),再按 105/106/107 逐个试 push2。进程内缓存。"""
    from sources._http import norm_hk, us_ticker_for
    key = (market, symbol.upper())
    if key in _GLOBAL_SECID:
        return _GLOBAL_SECID[key]
    res: Optional[tuple[int, str]]
    if market == "HK":
        res = (116, norm_hk(symbol))
    else:
        t = us_ticker_for("eastmoney", symbol)   # BRK.B → BRK_B（东财的写法）
        res = None
        try:
            hits = [h for h in stock_search(t, 10) if str(h.get("code", "")).upper() == t and h["mkt_num"] in (105, 106, 107)]
            if hits:
                res = (hits[0]["mkt_num"], t)
        except Exception:  # noqa: BLE001 — 搜索失败则逐个试
            pass
        if res is None:
            for p_ in (105, 106, 107):
                d = _push2_json("/api/qt/stock/get", params={"secid": f"{p_}.{t}", "fields": "f57,f58"}, timeout=10)
                if d.get("data"):
                    res = (p_, t)
                    break
        if res is None:
            raise ValueError(f"东财未收录美股 {t}(105/106/107 均无数据)")
    _GLOBAL_SECID[key] = res
    return res


def _secucode(symbol: str, market: str) -> str:
    mkt, code = resolve_global_secid(symbol, market)
    return f"{code}.HK" if market == "HK" else f"{code}.{_MKT_SUFFIX.get(mkt, 'O')}"


def financial_statements_global(symbol: str, market: str = "US", statement: str = "income", page_size: int = 200) -> list[dict]:
    """东财 datacenter 财报三表(美股 / 港股),按科目行展开:[{ITEM_NAME, AMOUNT, YOY_RATIO, REPORT, REPORT_DATE, CURRENCY, ACCOUNT_STANDARD, ...}]"""
    rm = {"balance": {"us": "RPT_USF10_FN_BALANCE", "hk": "RPT_HKF10_FN_BALANCE"}, "income": {"us": "RPT_USF10_FN_INCOME", "hk": "RPT_HKF10_FN_INCOME"},
          "cashflow": {"us": "RPT_USSK_FN_CASHFLOW", "hk": "RPT_HKSK_FN_CASHFLOW"}}
    if statement not in rm:
        raise ValueError("statement 只能是 balance / income / cashflow")
    return eastmoney_datacenter(rm[statement]["hk" if market == "HK" else "us"], filter_str=f'(SECUCODE="{_secucode(symbol, market)}")', page_size=page_size, sort_columns="REPORT_DATE", sort_types="-1")


def key_indicators_global(symbol: str, market: str = "US", page_size: int = 4) -> list[dict]:
    """东财 GMAININDICATOR 关键财务指标(中文字段名,美股 49 / 港股 75 列):[{REPORT_DATE, OPERATE_INCOME, BASIC_EPS, ROE_AVG, ...}]"""
    return eastmoney_datacenter(f"RPT_{'HK' if market == 'HK' else 'US'}F10_FN_GMAININDICATOR", filter_str=f'(SECUCODE="{_secucode(symbol, market)}")', page_size=page_size, sort_columns="REPORT_DATE", sort_types="-1")


def fund_flow_daily_global(symbol: str, market: str = "US", limit: int = 100) -> list[dict]:
    """东财 push2his 日级资金流(美股 / 港股):[{date, main_net, small_net, mid_net, big_net, super_big_net, main_pct}]"""
    mkt, code = resolve_global_secid(symbol, market)
    d = _push2his_json("/api/qt/stock/fflow/daykline/get", params={"secid": f"{mkt}.{code}", "klt": 101, "fields1": "f1,f2,f3,f7", "fields2": "f51,f52,f53,f54,f55,f56,f57", "lmt": limit}, timeout=15)
    rows = []
    for line in ((d.get("data") or {}).get("klines") or []):
        p_ = line.split(",")
        # 「-」/ 空 / 缺列 = 源没给,留 None(原来写成 0.0:净流入 0、占比 0% 看着像真数)
        f_ = lambda x: float(x) if x not in ("-", "") else None  # noqa: E731
        rows.append({"date": p_[0], "main_net": f_(p_[1]), "small_net": f_(p_[2]), "mid_net": f_(p_[3]), "big_net": f_(p_[4]), "super_big_net": f_(p_[5]), "main_pct": f_(p_[6]) if len(p_) > 6 else None})
    return rows


def market_stock_list(market: str = "us_nasdaq", sort_field: str = "f3", sort_desc: bool = True, page: int = 1, page_size: int = 20) -> dict:
    """东财 push2 全市场列表(涨跌幅 / 成交量 / 成交额排名):{total, stocks:[{code, name, price(原始值), change_pct, volume, amount, amplitude, ...}]}。market: us_nasdaq / us_nyse / us_etf / hk 或 fs 原串"""
    fs = {"us_nasdaq": "m:105", "us_nyse": "m:106", "us_etf": "m:107", "hk": "m:116"}.get(market, market)
    d = _push2_json("/api/qt/clist/get", params={"fs": fs, "fields": "f2,f3,f4,f5,f6,f7,f12,f14,f15,f16,f17,f18", "pn": page, "pz": page_size, "fid": sort_field, "po": 1 if sort_desc else 0}, timeout=15)
    data = d.get("data") or {}
    diff = data.get("diff") or []
    if isinstance(diff, dict):
        diff = list(diff.values())
    stocks = [{"code": it.get("f12"), "name": it.get("f14"), "price": it.get("f2"), "change_pct": round(it["f3"] / 100, 2) if it.get("f3") not in (None, "-") else None, "change_amount": it.get("f4"),
               "volume": it.get("f5"), "amount": it.get("f6"), "amplitude": round(it["f7"] / 100, 2) if it.get("f7") not in (None, "-") else None, "high": it.get("f15"), "low": it.get("f16"), "open": it.get("f17"),
               "prev_close": it.get("f18")} for it in diff]
    return {"total": data.get("total", 0), "stocks": stocks, "market": market}


# 沪深京 A 股(主板 / 创业板 / 科创板 / 北交所);与东财行情中心「沪深京 A 股」同一口径
_A_SHARE_FS = "m:0 t:6,m:0 t:80,m:1 t:2,m:1 t:23,m:0 t:81 s:2048"


def market_turnover_rank(top_n: int = 20) -> dict:
    """全市场成交额榜(沪深京 A 股按成交额降序 TopN;腾讯全市场快照口径)。

    ⚠️ 这是**客观公开榜单**,只做客观展示 —— 非推荐、非预测、不评分。
    🔴 原来走东财 push2 clist(fid=f6)—— 本部署成片不可达;换成腾讯全市场快照(getBoardRankList
       board_code=aStock,分页 200/页,约 5400 只),成交额由万元换成元后本地排序。
    🔴 腾讯榜单不带行业字段:industry 留空(界面 note 里说明),不拿别的来源硬凑。
    """
    from sources.tencent_rank import cn_market_snapshot
    snap = cn_market_snapshot()
    total = snap["total"]
    ordered = sorted(snap["rows"], key=lambda r: (r["amount"] is None, -(r["amount"] or 0.0)))
    rows = [{"rank": i + 1, "code": r["code"], "name": r["name"], "price": r["price"], "pct": r["pct"], "amount": r["amount"],
             "mcap": r["total_cap"], "float_cap": r["float_cap"], "industry": ""} for i, r in enumerate(ordered[:top_n])]
    # 少了页数 = 半份(映射层标 partial),不能把"翻页断了"当成"榜就这么长"
    return {"total": total, "returned": len(rows), "expected": min(top_n, total), "rows": rows, "failed_pages": snap.get("failed_pages") or []}


# ---------- 复盘:全市场涨跌分布 / 三所家数与成交额 / 主要指数中长线 / 全市场两融 ----------
def _zdfb_label(k: int) -> str:
    """东财涨跌分布的档位 → 中文。

    11 / -11 = 涨停 / 跌停:10-09 盘中实测 11 档 38 只 = 涨停池 38 只;-11 与跌停池差 1~2 只(取数时刻不同)。
    10 / -10 = 涨跌超过 9% 但没封住(创业板 / 科创板 / 北交所的大涨大跌多数落在这里)。
    其余 k 档 = 涨跌幅绝对值在 k-1 到 k 之间(与新浪全市场涨幅榜逐档核对,边界那一只归哪档以东财为准)。
    """
    if k == 11:
        return "涨停"
    if k == -11:
        return "跌停"
    if k == 10:
        return "涨超 9%(未涨停)"
    if k == -10:
        return "跌超 9%(未跌停)"
    if k == 0:
        return "平盘"
    return f"涨 {k - 1}~{k}%" if k > 0 else f"跌 {-k - 1}~{-k}%"


# 三所全市场家数 / 成交额:东财指数行情里带的是**整个交易所**的涨跌家数与成交额(10-09 实测深证成指与深证综指的这三项完全相同,
# 北证50 给的是三百多家而不是 50 家)。用综指口径的代码,免得让人以为只算成分股。
_BREADTH_SECIDS = (("1.000001", "SH", "沪市"), ("0.399106", "SZ", "深市"), ("0.899050", "BJ", "北交所"))


def _breadth_bucket_of(row: dict) -> int:
    """腾讯快照一行 → 东财涨跌分布同义的档位(11 涨停 / 10 涨超 9% 未涨停 / 0 平盘 / 负档对称)。

    涨停用"涨跌停价逐分比对"(见 sources/tencent_rank.normalize_stock),不是拿涨跌幅近似。
    """
    p = row.get("pct")
    if p is None:
        return 0
    if row.get("is_limit_up"):
        return 11
    if row.get("is_limit_down"):
        return -11
    if p > 9:
        return 10
    if p < -9:
        return -10
    if p == 0:
        return 0
    return math.ceil(p) if p > 0 else -math.ceil(-p)


def _breadth_from_tencent() -> dict:
    """腾讯全市场快照口径:分布 + 三所家数与成交额都由**同一份逐只快照**算(口径自洽)。

    与东财的差别照实说:三所家数只算 A 股个股(东财指数行情口径含 B 股 / 基金 / 债券),
    所以两边家数会有出入;分布档位与东财同义(11 涨停 / 10 涨超 9% 未涨停 / 0 平盘)。
    """
    from sources.tencent_rank import cn_market_snapshot
    snap = cn_market_snapshot()
    rows = snap["rows"]
    counts: dict[int, int] = {}
    for r in rows:
        if r.get("pct") is None:
            continue
        k = _breadth_bucket_of(r)
        counts[k] = counts.get(k, 0) + 1
    buckets = [{"key": k, "label": _zdfb_label(k), "count": counts[k]} for k in sorted(counts, reverse=True)]
    by_mkt = {"sh": ("SH", "沪市"), "sz": ("SZ", "深市"), "bj": ("BJ", "北交所")}
    agg = {m: {"up": 0, "down": 0, "flat": 0, "amount": 0.0} for m in by_mkt}
    for r in rows:
        m = str(r.get("code", ""))[:2]
        if m not in agg:
            continue
        a = agg[m]
        p = r.get("pct")
        if p is None:
            continue
        a["up" if p > 0 else ("down" if p < 0 else "flat")] += 1
        if r.get("amount") is not None:
            a["amount"] += float(r["amount"])
    exchanges = [{"market": mkt, "label": label, "up": agg[m]["up"], "down": agg[m]["down"], "flat": agg[m]["flat"],
                  "amount": round(agg[m]["amount"], 2) or None, "source": "tencent_snapshot"} for m, (mkt, label) in by_mkt.items()]
    # notes 只放**真缺口**(翻页失败 / 日历取不到);口径说明写在每条 exchange 证据的 note 里(映射层拼),
    # 免得把"说明"当成 missing 把整块标成部分。
    notes: list = []
    failed = snap.get("failed_pages") or []
    if failed:
        notes.append(f"腾讯快照有 {len(failed)} 页没取到(第 {'、'.join(str(p + 1) for p in failed)} 页),家数与分布是这一份不全的快照算的")
    try:
        day = _snapshot_session()
    except Exception as e:  # noqa: BLE001  推不出数据日不编日期
        day = ""
        notes.append(f"当前快照交易日推不出({type(e).__name__}),数据日空着不硬标本机今天")
    return {"date": day, "buckets": buckets, "exchanges": exchanges, "notes": notes, "failed_pages": failed}


def _breadth_from_eastmoney() -> dict:
    """东财口径(涨跌分布 push2ex + 三所家数 push2 / 腾讯行情兜底):本部署 push2 系列不通,留作备源。"""
    exchanges, notes = [], []
    try:
        d = em_json("https://push2ex.eastmoney.com/getTopicZDFenBu", params={"ut": ZTB_UT, "dpt": "wz.ztzt"}, headers=_REF, timeout=15)
        ref_fb = last_raw_ref()
        data = d.get("data") or {}
    except Exception as e:  # noqa: BLE001  分布没了,三所成交额照取
        notes.append(f"东财涨跌分布没取到({type(e).__name__})")
        data, ref_fb = {}, None
    q = str(data.get("qdate") or "")
    day = f"{q[:4]}-{q[4:6]}-{q[6:8]}" if len(q) == 8 and q.isdigit() else ""
    buckets: list[dict] = []
    for item in data.get("fenbu") or []:
        for k, v in (item or {}).items():
            try:
                key, n = int(k), int(v)
            except (TypeError, ValueError):
                continue
            if -11 <= key <= 11:
                buckets.append({"key": key, "label": _zdfb_label(key), "count": n, "_raw": ref_fb})
    buckets.sort(key=lambda b: -b["key"])
    num = lambda x: x if isinstance(x, (int, float)) and not isinstance(x, bool) else None  # noqa: E731  fltt=2 时缺值是 "-"
    try:
        u = _push2_json("/api/qt/ulist.np/get", params={"fltt": "2", "secids": ",".join(s for s, _, _ in _BREADTH_SECIDS), "fields": "f12,f104,f105,f106,f6"},
                        headers={"User-Agent": UA}, timeout=15)
        ref_u = last_raw_ref()
        by_code = {str(it.get("f12")): it for it in ((u.get("data") or {}).get("diff") or []) if isinstance(it, dict)}
        blank = []
        for secid, mkt, label in _BREADTH_SECIDS:
            it = by_code.get(secid.split(".")[1])
            if it:
                row = {"market": mkt, "label": label, "up": num(it.get("f104")), "down": num(it.get("f105")), "flat": num(it.get("f106")),
                       "amount": num(it.get("f6")), "source": "eastmoney", "_raw": ref_u}
                # 盘前 / 接口异常时各字段都是 "-":这一行等于没取到,不能当成取到了(否则下游既没数、也不报缺口)
                if all(row[k] is None for k in ("up", "down", "flat", "amount")):
                    blank.append(label)
                else:
                    exchanges.append(row)
        if blank:
            notes.append(f"东财三所家数与成交额这次是空值({'、'.join(blank)};可能还没开盘)")
    except Exception as e:  # noqa: BLE001  东财 push2 被风控时常断连;家数没了,成交额改用腾讯行情
        notes.append(f"东财三所家数没取到({type(e).__name__}),成交额改用腾讯行情")
        from sources.tencent import tencent_quotes
        try:
            tq = tencent_quotes(["sh000001", "sz399106", "bj899050"])
            ref_t = last_raw_ref()
            for (_, mkt, label), code in zip(_BREADTH_SECIDS, ("sh000001", "sz399106", "bj899050")):
                qt = str((tq.get(code) or {}).get("quote_time") or "")
                if not day and len(qt) >= 8 and qt[:8].isdigit():
                    day = f"{qt[:4]}-{qt[4:6]}-{qt[6:8]}"  # 分布那份也没取到时,日期取腾讯的成交时间(节假日停在上一个交易日)
                amt = num((tq.get(code) or {}).get("amount_wan"))
                # 腾讯行情缺字段时是 None;一个交易所整天成交额也不可能是 0 ⇒ 两种都当没取到,不写「0 亿」
                if amt:
                    exchanges.append({"market": mkt, "label": label, "up": None, "down": None, "flat": None, "amount": amt * 1e4, "source": "tencent", "_raw": ref_t})
        except Exception as e2:  # noqa: BLE001
            notes.append(f"腾讯行情也没取到({type(e2).__name__})")
    if not buckets and not exchanges:
        raise RuntimeError("涨跌分布与三所成交额都没取到:" + ";".join(notes))
    if not day:
        # 分布那份和腾讯都没给日期:按交易所日历取「今天是交易日且已过 9 点就是今天,否则上一个交易日」,不拿本机的今天硬标
        try:
            from sources.astock_defaults import latest_trading_day
            day = latest_trading_day(9)
            notes.append(f"上游没给数据日,按交易所日历标为 {day}")
        except Exception as e:  # noqa: BLE001
            notes.append(f"上游没给数据日,交易所日历也没取到({type(e).__name__})")
    return {"date": day, "buckets": buckets, "exchanges": exchanges, "notes": notes}


def market_breadth() -> dict:
    """全市场涨跌分布 + 沪 / 深 / 京三所的上涨、下跌、平盘家数与成交额。

    **只有当日**:盘中是实时快照,收盘后是当天收盘(上游都不认日期参数)。
    {date: YYYY-MM-DD, buckets: [{key, label, count}], exchanges: [{market, label, up, down, flat, amount(元), source}], notes}

    首选腾讯全市场快照(逐只加总,分布与三所同源、口径自洽);腾讯整个拿不到时退东财口径
    (push2ex 分布 + push2 / 腾讯行情三所)—— 东财 push2 系列在本部署成片不可达,所以是备源。
    """
    try:
        return _breadth_from_tencent()
    except Exception as e:  # noqa: BLE001  腾讯整条链失败 → 退东财口径
        try:
            out = _breadth_from_eastmoney()
        except Exception:  # noqa: BLE001  东财也没有:如实抛,带上腾讯的失败原因
            raise RuntimeError(f"涨跌家数两份源都没取到:腾讯 {type(e).__name__}: {str(e)[:120]}") from e
        out.setdefault("notes", []).insert(0, f"腾讯全市场快照没取到({type(e).__name__}: {str(e)[:100]}),退回东财口径")
        return out


# 中长线看的几条主要指数(腾讯带市场前缀的代码 → 名称);北证50 同花顺 / 新浪都认 bj899050
_TREND_INDICES = (("sh000001", "上证指数"), ("sz399001", "深证成指"), ("sz399006", "创业板指"), ("sh000300", "沪深300"),
                  ("sh000905", "中证500"), ("sh000852", "中证1000"), ("sh000688", "科创50"), ("bj899050", "北证50"))

_SINA_INDEX_KLINE = "https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_vra=/CN_MarketDataService.getKLineData"
_SSE_MRGK = "http://query.sse.com.cn/commonQuery.do"
_SZSE_OVERVIEW = "https://www.szse.cn/api/report/ShowReport/data"
AMOUNT_WINDOW_MAX = 70   # 两市成交额逐日窗口上限:20 / 60 日均值要 60 根,多取几根防节假日错位


def _sina_index_daily(symbol: str, days: int) -> list[dict]:
    """新浪指数日线(北证50 也认):[{date, close}],旧 → 新。"""
    r = http_get(_SINA_INDEX_KLINE, params={"symbol": symbol, "scale": "240", "ma": "no", "datalen": str(days)},
                 headers={"User-Agent": UA, "Referer": "https://finance.sina.com.cn/"}, timeout=20, ext="js")
    r.raise_for_status()
    m = re.search(r"\((\[.*\])\)", r.text, re.S)
    if not m:
        raise RuntimeError("新浪指数日线返回里没有 JSON 数组")
    rows = []
    for it in json.loads(m.group(1)):
        day, close = str(it.get("day", ""))[:10], it.get("close")
        if day and close not in (None, ""):
            rows.append({"date": day, "close": float(close)})
    if not rows:
        raise RuntimeError("新浪指数日线为空")
    return rows


#: 中继地址白名单形态:只接受 http(s)://主机[:端口],防把任意串拼进 URL
_RELAY_URL_RE = re.compile(r"^https?://[A-Za-z0-9._-]+(:\d{1,5})?$")

#: 缓存文件名(固定字面量)与读取上限
_AMOUNTS_CACHE_NAME = "exchange_amounts.json"
_AMOUNTS_CACHE_MAX_BYTES = 8 * 1024 * 1024


def _amounts_cache_root() -> str:
    """成交额缓存根目录:固定落在运行数据区内,环境变量只能在允许的根内指定子目录。

    realpath 归一化后做边界校验,拒绝 `..` / 越界绝对路径 / 符号链接逃逸 ——
    环境变量来自运维界面,不能当可信输入直接拼接。
    """
    allowed = [os.path.realpath(x) for x in (os.environ.get("VRA_DATA_ROOT") or "", "/opt/vibe-research/.local") if x]
    env_dir = os.environ.get("VRA_AMOUNTS_CACHE_DIR") or ""
    if env_dir:
        cand = os.path.realpath(env_dir)
        if any(cand == r or cand.startswith(r + os.sep) for r in allowed):
            try:
                os.makedirs(cand, mode=0o700, exist_ok=True)
                return cand
            except OSError:
                pass
    for root in allowed:
        cand = os.path.join(root, "relay_cache")
        try:
            os.makedirs(cand, mode=0o700, exist_ok=True)
            return cand
        except OSError:
            continue
    return ""


def _read_relay_token() -> str:
    """中继 token:优先环境变量,其次固定路径的 token 文件(限长 4KB)。"""
    tok = (os.environ.get("VRA_AMOUNTS_RELAY_TOKEN") or "").strip()
    if tok:
        return tok
    for cand in (os.environ.get("VRA_AMOUNTS_RELAY_TOKEN_FILE") or "", "/opt/vibe-research/.local/fetch_service.token"):
        if not cand:
            continue
        try:
            fp = pathlib.Path(cand)
            if not fp.is_file() or fp.stat().st_size > 4096:
                continue
            val = fp.read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if val:
            return val
    return ""


def _relay_szse_amounts(sessions: list[str]) -> tuple[dict, list[str]]:
    """深市逐日成交额:经境内通道(中继→境内取数服务)取,并落盘缓存;取不到就如实留空。

    本机(首尔)对深交所整站不可达(RemoteDisconnected),而两市合计成交额只能从交易所
    官方逐日接口拿。境内那台可达,于是深市这一段走"经中继取 + 本地缓存":
      - 缓存命中(12 小时)直接返回,冷启动不再白等 ~40 秒的失败预检;
      - 取失败进入 10 分钟熔断(用老缓存/留空),不反复撞中继。
    开关:VRA_AMOUNTS_RELAY_URL + token(见 _read_relay_token)。未配置 = 行为与从前一致。
    返回 ({交易日: 深市成交额元}, notes)。
    """
    url = (os.environ.get("VRA_AMOUNTS_RELAY_URL") or "").rstrip("/")
    if not url or not _RELAY_URL_RE.match(url):
        return {}, []
    root = _amounts_cache_root()
    if not root:
        return {}, ["深市成交额:境内通道已配置但没有可写的缓存目录,跳过"]
    fp = pathlib.Path(root) / _AMOUNTS_CACHE_NAME
    cached: dict = {}
    try:
        if fp.is_file() and fp.stat().st_size <= _AMOUNTS_CACHE_MAX_BYTES:
            loaded = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cached = loaded
    except (OSError, ValueError):
        cached = {}
    days: dict = dict(cached.get("days") or {})
    wanted = set(sessions)
    fresh = bool(days) and time.time() - float(cached.get("fetched_at_ts") or 0) <= 12 * 3600
    # 🔴 **缺口优先于"缓存还新鲜"**:12 小时窗口里新出现的交易日(收盘当晚那一天)缓存里没有,
    #    直接返回缓存会让"今天"的深市**整天缺席** —— 沪市官方发得早、深市当晚才发,于是两市合计
    #    退回去显示昨天(2026-10-16 傍晚用户看到卡片仍是 10-15,根因就在这里)。缺口只补缺口(1~2 天,几秒)。
    missing = sorted(d for d in wanted if d not in days)
    if fresh and not missing:
        return {k: v for k, v in days.items() if k in wanted}, []
    to_fetch = missing or sorted(wanted)
    if not to_fetch:
        return {k: v for k, v in days.items() if k in wanted}, []
    # 熔断窗口:有缺口时压到 10 分钟 —— 官方数当晚才到,别让一小时的熔断把"今天"拖到明天
    retry_sec = min(int(cached.get("failed_retry_sec") or 600), 600) if missing else int(cached.get("failed_retry_sec") or 600)
    if time.time() - float(cached.get("failed_at_ts") or 0) <= retry_sec:
        mins = max(1, round(retry_sec / 60))
        return {k: v for k, v in days.items() if k in wanted}, \
            [f"深市成交额:上次经境内通道取失败,{mins} 分钟内不再重试(先用缓存)"]
    token = _read_relay_token()
    if not token:
        return {k: v for k, v in days.items() if k in wanted}, ["深市成交额:境内通道已配置但拿不到 token,跳过"]

    def _write(failed: bool, retry_after_sec: int = 600) -> None:
        payload = {"days": days, "fetched_at_ts": 0.0 if failed else time.time(),
                   "failed_at_ts": time.time() if failed else 0.0,
                   "failed_retry_sec": retry_after_sec if failed else 0,
                   "note": "深市逐日成交额(交易所官方口径,经境内通道取);交易日为键"}
        try:
            tmp = fp.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, fp)
        except OSError:
            pass  # 落盘失败不影响本次返回

    try:
        payload = http_post_json(url + "/amounts", json_body={"sessions": to_fetch},
                                 # 🔴 超时压到 60 秒:这块的总预算就是 180 秒(页取数子进程),
                                 #    中继在境内对深交所空转时能把预算吃光,连指数日线一起被砍 —— 失败按缺口记,熔断已有
                                 headers={"Authorization": "Bearer " + token}, timeout=60)
    except Exception as e:  # noqa: BLE001  中继不可用:如实降级
        _write(failed=True)
        return {k: v for k, v in days.items() if k in wanted}, \
            [f"深市成交额:经境内通道取失败({str(e)[:80]});按缺口如实留空"]
    got: dict = {}
    for row in (payload or {}).get("rows") or []:
        if isinstance(row, dict) and row.get("date") and row.get("sz") is not None:
            got[str(row["date"])] = float(row["sz"])
    if not got:
        # 中继自己也没取到深市(实测:深交所对数据中心 IP 整站关连接,上海同样被拒)。
        # 这是**下游被封**、不是链路抖动 —— 熔断给 1 小时,别每 10 分钟白等一次 ~25 秒的中继往返。
        _write(failed=True, retry_after_sec=3600)
        return {k: v for k, v in days.items() if k in wanted}, \
            ["深市成交额:中继在境内也没取到(深交所对数据中心 IP 整站关连接);1 小时内不再重试,按缺口如实留空"]
    days.update(got)
    _write(failed=False)
    what = "补取缺口" if missing and len(to_fetch) == len(missing) else "刷新"
    return {k: v for k, v in days.items() if k in wanted}, \
        [f"深市成交额:经境内通道{what}({len(got)} 个交易日,交易所官方口径;本机直连深交所不可达)"]


#: 沪市缓存文件名(与深市分开:两边口径与刷新节奏不同,共用一份会互相顶掉新鲜度)
_SSE_CACHE_NAME = "exchange_amounts_sh.json"


def _read_amounts_cache(name: str) -> dict:
    """读成交额缓存文件 → {交易日: 值};缺失 / 坏文件 / 超限一律当空缓存,不拖垮取数。"""
    root = _amounts_cache_root()
    if not root:
        return {}
    fp = pathlib.Path(root) / name
    try:
        if fp.is_file() and fp.stat().st_size <= _AMOUNTS_CACHE_MAX_BYTES:
            loaded = json.loads(fp.read_text(encoding="utf-8"))
            days = loaded.get("days") if isinstance(loaded, dict) else None
            if isinstance(days, dict):
                return {str(k): float(v) for k, v in days.items() if isinstance(v, (int, float))}
    except (OSError, ValueError):
        pass
    return {}


def _write_amounts_cache(name: str, days: dict, note: str) -> None:
    """原子写缓存(同目录 tmp + rename);写不进去不影响本次返回。"""
    root = _amounts_cache_root()
    if not root:
        return
    fp = pathlib.Path(root) / name
    try:
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps({"days": days, "fetched_at_ts": time.time(), "note": note},
                                  ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, fp)
    except OSError:
        pass


def _sse_amounts_cached(sessions: list[str], sse_one) -> tuple[dict, list[str]]:
    """沪市逐日成交额:**历史日不重取**(落盘缓存),只补缺的与最新一天。

    上交所官方口径的历史值一旦发布就不再变,而逐日接口一次只回一天(70 天 = 70 个请求,实测 ~35 秒)——
    冷启动的大头就在这一段。缓存把它压成"首次一次、之后只补缺口";
    最新一天每次重取(盘中当日值还没发布 / 收盘后才定),不缓存它。
    预检沿用原判据:最新一天失败就再试一天前,两次都没回 = 整站不通,不再逐个日期撞墙。
    """
    from concurrent.futures import ThreadPoolExecutor
    cached = _read_amounts_cache(_SSE_CACHE_NAME)
    wanted = list(dict.fromkeys(sessions))
    if not wanted:
        return {}, []
    newest = wanted[-1]
    todo = [d for d in wanted if d not in cached or d == newest]
    backfill = [d for d in todo if d != newest]
    got: dict = {}
    notes: list[str] = []
    if backfill:
        # 有历史缺口才预检(最新一天缺值不代表整站不通,拿一天前的再试一次);
        # 全程只缺"最新一天"时连预检都省了 —— 一个请求,失败就如实留空。
        probed: list[str] = []
        ok = False
        for probe in [newest] + wanted[:-1][-1:]:
            probed.append(probe)
            day, v = sse_one(probe)
            if v is not None:
                got[day] = v
                ok = True
                break
        if not ok:
            notes.append("上交所逐日成交额预检两次都没回:本次只用缓存,不逐个日期重试")
        else:
            rest = [d for d in todo if d not in got and d not in probed]
            if rest:
                with ThreadPoolExecutor(max_workers=8) as ex:   # 上交所单请求约 2 秒:并发 8 把 70 天压到 ~20 秒
                    for day, v in ex.map(sse_one, rest):
                        if v is not None:
                            got[day] = v
    else:
        day, v = sse_one(newest)
        if v is not None:
            got[day] = v
    if got:
        merged = {**cached, **got}
        _write_amounts_cache(_SSE_CACHE_NAME, merged, "沪市逐日成交额(上交所官方口径);交易日为键")
        cached = merged
        notes.append(f"沪市成交额:缓存命中 {len(wanted) - len(todo)} 天、本次补取 {len(got)} 天")
    return {d: cached[d] for d in wanted if d in cached}, notes


def _exchange_amounts(sessions: list[str]) -> tuple[list[dict], list[str]]:
    """沪 / 深两市**逐日股票成交额**(官方口径:上交所"每日概况" PRODUCT_CODE=17 股票合计 / 深交所"市场总貌" 股票行),
    亿元 → 元。返回 ([{date, sh, sz, total}], notes)。

    逐日各一次请求、并发 3、单日失败重试一次;仍失败就留空该日并记进 notes —— 交易所官方是本部署唯一可达的
    历史成交额来源(东财 push2his 与 baostock 都不可达 / 极慢,见 deploy/README.md)。并发压到 3 是实测结论:
    深交所在十几路并发下会整站关连接(RemoteDisconnected,连月历都一起拒),并发越低越稳。
    """
    from concurrent.futures import ThreadPoolExecutor
    import time as _time
    sse: dict = {}
    szse: dict = {}
    notes0: list[str] = []

    # 深市优先走"经境内通道取得 + 本地缓存"(见 _relay_szse_amounts):
    # 有缓存时直接采用并**跳过深交所预检**,冷启动不再白等 ~40 秒的失败重试;
    # 未配置或没取到时落到下面的本地直连逻辑,行为与从前一致。
    relay_szse, relay_notes = _relay_szse_amounts(sessions)
    if relay_szse:
        szse.update(relay_szse)
        notes0.extend(relay_notes)
        _szse_via_relay = True
    else:
        _szse_via_relay = False
        notes0.extend(relay_notes)

    def _retry(call, day: str):
        """单日取一次;失败(含连接被关)退避重试一次;两次都没数就当这天没取到。"""
        for attempt in range(2):
            if attempt:
                _time.sleep(1.2)
            try:
                got = call()
                if got[1] is not None:
                    return got
            except Exception:  # noqa: BLE001  单日失败留空
                pass
        return day, None

    def sse_one(day: str):
        def call():
            r = http_get(_SSE_MRGK, params={"sqlId": "COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C", "PRODUCT_CODE": "01,02,03,11,17", "type": "inParams", "SEARCH_DATE": day},
                         headers={"User-Agent": UA, "Referer": "https://www.sse.com.cn/"}, timeout=20, ext="json")
            r.raise_for_status()
            for row in (r.json() or {}).get("result") or []:
                if str(row.get("PRODUCT_CODE")) == "17" and row.get("TRADE_AMT") not in (None, ""):
                    return day, float(row["TRADE_AMT"]) * 1e8
            return day, None
        return _retry(call, day)

    def szse_one(day: str):
        def call():
            r = http_get(_SZSE_OVERVIEW, params={"SHOWTYPE": "JSON", "CATALOGID": "1803_sczm", "TABKEY": "tab1", "PAGENO": "1", "txtQueryDate": day, "random": "0.5"},
                         headers={"User-Agent": UA, "Referer": "https://www.szse.cn/market/overview/index.html"}, timeout=20, ext="json")
            r.raise_for_status()
            for row in ((r.json() or [{}])[0] or {}).get("data") or []:
                if str(row.get("lbmc", "")).strip() == "股票" and row.get("cjje"):
                    return day, float(str(row["cjje"]).replace(",", "")) * 1e8
            return day, None
        return _retry(call, day)

    # 沪市:历史日落盘缓存、只补缺口(见 _sse_amounts_cached)—— 这一段是冷启动的主要耗时,已不再是瓶颈
    sse_cached, sse_notes = _sse_amounts_cached(sessions, sse_one)
    sse.update(sse_cached)
    notes0.extend(sse_notes)

    # 🔴 深市预检一次(拿窗口最后一天):整站不通(实测深交所会整站关连接)就直接跳过这个主机,
    #    别拿 70 个日期 × 2 次重试去撞墙 —— 那是冷启动 69 秒里最大的 58 秒。
    sessions_recent = sessions[-1] if sessions else None
    szse_ok = bool(sessions)
    if sessions_recent:
        if _szse_via_relay:
            szse_ok = False  # 深市已由境内通道覆盖,不再直连深交所(本机也连不上,别白撞)
        else:
            d0, v0 = szse_one(sessions_recent)
            if v0 is not None:
                szse[sessions_recent] = v0
            elif szse_one(sessions[:-1][-1] if len(sessions) > 1 else sessions_recent)[1] is None:
                szse_ok = False
                notes0.append("深交所整站连不上(预检两次都没回),深市成交额这次整段没有")

    rest = sessions[:-1] if sessions_recent else []
    if szse_ok and rest:
        with ThreadPoolExecutor(max_workers=3) as ex:   # 深交所对并发敏感:最多 3 路
            for day, v in ex.map(szse_one, rest):
                if v is not None:
                    szse[day] = v
    rows = []
    for day in sessions:
        if day in sse or day in szse:
            sh, sz = sse.get(day), szse.get(day)
            # 🔴 总额只在**两侧都拿到**时给:把缺的一侧当 0 会把"缺数据"写成"成交量腰斩"(比缺数据更糟)
            rows.append({"date": day, "sh": sh, "sz": sz, "total": (sh + sz) if (sh is not None and sz is not None) else None, "source": "exchange"})
    notes = list(notes0)
    miss_sh, miss_sz = len(sessions) - len(sse), len(sessions) - len(szse)
    if miss_sh or miss_sz:
        notes.append(f"交易所官方逐日成交额:沪市缺 {miss_sh} 个交易日、深市缺 {miss_sz} 个交易日(未发布 / 请求失败,逐日留空)")
    return rows, notes


def _realtime_amounts() -> dict:
    """今日实时两市成交额(A 股个股口径):腾讯全市场快照**逐只加总**(与涨跌分布同源,走同一份共享缓存)。

    返回 {day, at, sh, sz, bj, total, failed_pages, snapshot_age_sec, _raw};快照取不到就抛,由调用方如实记 note。
    🔴 快照只有"此刻"(没有日期参数):交易所官方逐日文件**当天收盘后才更新**,所以盘中这一根只能从这里补;
       官方文件发布后**以官方为准**(`_append_realtime_amount` 按日期去重,不重复给)。
    """
    from sources.tencent_rank import cn_market_snapshot
    snap = cn_market_snapshot()
    sh = sz = bj = 0.0
    for r in snap["rows"]:
        amt = r.get("amount")
        if amt is None:
            continue
        m = str(r.get("code", ""))[:2]
        if m == "sh":
            sh += float(amt)
        elif m == "sz":
            sz += float(amt)
        elif m == "bj":
            bj += float(amt)
    return {"day": _snapshot_session(), "at": datetime.now(TZ_SH).strftime("%H:%M"),
            "sh": round(sh, 2), "sz": round(sz, 2), "bj": round(bj, 2), "total": round(sh + sz, 2),
            "failed_pages": snap.get("failed_pages") or [], "snapshot_age_sec": snap.get("shared_cache_age_sec"),
            "_raw": last_raw_ref()}


def _append_realtime_amount(amount_rows: list, rt: dict, cap: str = "") -> Optional[str]:
    """把"今日实时"那一根拼进逐日成交额序列;返回要写进 notes 的说明(没拼就返回 None)。

    拼上之后,映射层会把它当**"这一天没收完"**处理(`_before_cn_close`):不给"和整天均值比"的百分比,
    另给一组不含今天的均值 —— 盘中拿半天的量对整天的均值会误导(既有口径,别改回去)。

    🔴 `cap` = 调用方指定的截止日(end):**复盘看上一个交易日**时 end 早于今天,今天的实时那一根
       **不能进去** —— 进去会让卡片把"半天的今天"当成那一屏的最新一天,还拿去和整天的均值比。

    🔴 去重的判据是**官方那一天是否"完整"**(沪深两侧都有),不是"这一天在不在序列里":
       官方逐日沪市发得早、深市当晚才发,收盘后会出现"今天只有沪市一侧"的半天窗口 ——
       若按"在不在"去重,今天这根就被判成"官方已给",实时这根不再补,卡片只能退回去显示昨天
       (2026-10-16 傍晚用户看到"怎么还是昨天的",根因就是这条判据太宽)。
    """
    day = str(rt.get("day") or "")
    if not day or not rt.get("total"):
        return None
    if cap and day > cap:
        return None   # 调用方只看截止某日(如复盘看上一个交易日):今天的实时不算
    same = [r for r in amount_rows if str(r.get("date"))[:10] == day]
    if any(r.get("sh") is not None and r.get("sz") is not None for r in same):
        return None   # 官方这一天两侧都有(完整):以官方为准,不重复给
    replaced = bool(same)
    if replaced:
        # 官方这天只发了单侧:把这根不完整的撤掉,用实时这根顶上(否则今天整根消失 → 退回昨天)
        for r in same:
            amount_rows.remove(r)
    amount_rows.append({"date": day, "sh": rt["sh"], "sz": rt["sz"], "total": rt["total"], "bj": rt.get("bj"),
                        "source": "tencent_snapshot", "realtime": True, "at": rt.get("at"),
                        "failed_pages": rt.get("failed_pages") or [], "_raw": rt.get("_raw")})
    note = (f"今日({day})两市成交额是**实时**口径:腾讯全市场快照逐只加总(A 股个股),取数于 {rt.get('at')};"
            "交易所官方逐日文件收盘后更新,发布后以官方为准")
    if replaced:
        note += "(官方逐日这天只发布了单侧,另一侧当晚才发 ⇒ 合计量先用实时口径顶上,两侧都发布后自动换成官方数)"
    pages = rt.get("failed_pages") or []
    if pages:
        note += f";快照有 {len(pages)} 页没取到,今日合计量偏小"
    return note


def market_index_trend(days: int = 300, end: str = "") -> dict:
    """主要指数日线 + 沪深两市成交额,给中长线看「趋势在哪、量能怎样」。

    end(YYYY-MM-DD 或 YYYYMMDD,可空):只用这一天及以前的日线。复盘页盘中看上一个交易日时传它 ——
    不传的话最新一根是今天没收完的那根,「当日涨跌」和页面的业务日就不是同一天。

    {indices: [{code, name, source, rows: [{date, close}]}], amount_rows: [{date, sh, sz, total}](元), failed: [...], notes: [...]}
    指数收盘:腾讯日线(稳定)→ 新浪指数日线(北证50 等腾讯不给历史的走这里)。
    两市成交额:上交所 / 深交所**官方逐日**口径(本部署唯一可达的历史成交额来源;逐日请求,并发 12)。
    🔴 盘中最后一根是**截至取数时刻**的未完成日线,收盘前还会变;交易所官方成交额当天通常收盘后才更新。
    ⚠️ 一条指数取不到不拖垮其余:记进 failed;全部取不到才抛错(那是源坏了,不是"没有数据")。
    """
    days = int(days)
    if not 60 <= days <= 600:
        raise ValueError("days 须在 60~600 之间")
    end = str(end or "").strip()
    if end:
        if len(end) == 8 and end.isdigit():
            end = f"{end[:4]}-{end[4:6]}-{end[6:]}"
        try:
            datetime.strptime(end, "%Y-%m-%d")
        except ValueError:
            raise ValueError("end 须是 YYYY-MM-DD 或 YYYYMMDD") from None
    # 只截掉 end 之后的那几根;多取几根补上,250 日窗口才不会因为截掉今天而凑不满
    keep = (lambda rows: [r for r in rows if str(r["date"])[:10] <= end]) if end else (lambda rows: rows)
    fetch_n = days + 10 if end else days
    from sources.astock_ported import tencent_kline
    indices, failed, notes = [], [], []
    for tx, name in _TREND_INDICES:
        code = tx[2:]
        rows: list[dict] = []
        src, errs = "", list[str]()
        try:
            frame = tencent_kline(tx, period="day", adjust="", count=fetch_n)
            ref = last_raw_ref()
            rows = keep([{"date": str(r["date"]), "close": float(r["close"]), "_raw": ref} for r in frame.to_dict("records")])
            src = "tencent"
        except Exception as e:  # noqa: BLE001  换新浪再试
            errs.append(f"腾讯 {type(e).__name__}")
        if not rows:
            try:
                rows = keep(_sina_index_daily(tx, fetch_n))
                src = "sina"
            except Exception as e:  # noqa: BLE001  单条失败如实记下,其余照常
                errs.append(f"新浪 {type(e).__name__}: {str(e)[:100]}")
        if rows:
            indices.append({"code": code, "name": name, "rows": rows, "source": src})
        else:
            failed.append({"code": code, "name": name, "error": ";".join(errs) or "上游没回日线"})
    if not indices:
        raise RuntimeError("主要指数日线一条都没取到:" + ";".join(f"{f['name']} {f['error']}" for f in failed)[:300])
    # 两市成交额:交易所官方逐日。**交易日窗口直接取自上证指数日线**(已取到的那份)——
    #   不再另查深交所月历:月历接口在连通请求下会关连接(RemoteDisconnected),而且这样成交额与前后的
    #   指数序列天然同一天,不会出现"指数有 10-14、成交额到 10-13"的错位。
    amount_rows: list[dict] = []
    try:
        anchor = next((it for it in indices if it["code"] == "000001"), indices[0])
        sessions = [str(r["date"])[:10] for r in anchor["rows"] if not end or str(r["date"])[:10] <= end]
        sessions = sessions[-(min(days, AMOUNT_WINDOW_MAX)):]
        if not sessions:
            raise RuntimeError("指数日线里没有可用于成交额窗口的交易日")
        amount_rows, amt_notes = _exchange_amounts(sessions)
        notes += amt_notes
    except Exception as e:  # noqa: BLE001  成交额整段失败不影响指数
        notes.append(f"两市成交额没取到({type(e).__name__}: {str(e)[:100]})")
        failed.append({"code": "000001+399106", "name": "沪深两市成交额", "error": f"{type(e).__name__}: {str(e)[:120]}"})
    # 今日实时那一根:官方逐日当天收盘后才更新 ⇒ 盘中只能从腾讯快照补(补上后按"没收完的今天"处理)。
    # ⚠️ 实时那条**不是**交易所口径(A 股个股逐只加总),口径差异写进 note;官方文件发布后以官方为准(按日期去重);
    #    end 早于今天时(复盘看上一个交易日)**不补**。
    try:
        rt_note = _append_realtime_amount(amount_rows, _realtime_amounts(), cap=end)
        if rt_note:
            notes.append(rt_note)
    except Exception as e:  # noqa: BLE001  实时这条取不到不影响历史序列
        notes.append(f"今日实时成交额没取到(腾讯全市场快照:{type(e).__name__}: {str(e)[:80]})")
    return {"indices": indices, "amount_rows": amount_rows, "failed": failed, "notes": notes}


def market_margin_history(days: int = 60) -> list[dict]:
    """全市场两融余额(东财两融历史汇总,日级;T 日数据 T+1 才发布,所以最新一条通常是上一个交易日)。

    [{date, rzrqye 两融余额, rzye 融资余额, rqye 融券余额, rzmre 融资买入额, rzjme 融资净买入(元), rzye_float_pct 融资余额占流通市值(%)}],新 → 旧
    """
    days = int(days)
    if not 5 <= days <= 250:
        raise ValueError("days 须在 5~250 之间")
    data = _dc_strict("RPTA_RZRQ_LSHJ", "", page_size=days, sort_columns="DIM_DATE", sort_types="-1")
    ref = last_raw_ref()
    return [{"date": _d10(r.get("DIM_DATE")), "rzrqye": r.get("RZRQYE"), "rzye": r.get("RZYE"), "rqye": r.get("RQYE"), "rzmre": r.get("RZMRE"),
             "rzjme": r.get("RZJME"), "rzye_float_pct": r.get("RZYEZB"), "_raw": ref} for r in data if r.get("DIM_DATE")]


# ---------- v2.3 补洞:南向资金 / 十大股东 / 主营构成 / 停复牌 / 港美股公司资料 / 港股分红 / A-H 对照 ----------
def _dc_strict(report_name: str, filter_str: str, page_size: int = 50, sort_columns: str = "", sort_types: str = "-1") -> list[dict]:
    """数据中心查询,**区分「确实没有」和「请求被拒 / 结构坏了」**:直接用 ``eastmoney_datacenter`` 的同一套检查。
    🔴 以前自己只看 success=false:成功码却 ``result={}`` / ``data=null`` 被当成零条,停复牌写成「0 只」(第四轮审计 B3)。"""
    return eastmoney_datacenter(report_name, "ALL", filter_str, page_size, sort_columns, sort_types)


def _d10(v) -> str:
    return str(v or "")[:10].replace("/", "-")


_SOUTHBOUND = {"all": "006", "sh": "002", "sz": "004"}


def southbound_daily(channel: str = "all", page_size: int = 20) -> list[dict]:
    """南向资金每日成交(港股通):channel = all 南向合计 / sh 港股通(沪) / sz 港股通(深)。
    金额单位**百万港元**:与港交所官方日统计逐项核对一致(2026-10-08 港股通(沪)买入 27,150.21 / 卖出 23,313.78,港交所页面标注 HKD mil)。
    [{date, net_buy, buy, sell, turnover, trades, accum_net_buy, hsi_close, hsi_change_pct}]"""
    if channel not in _SOUTHBOUND:
        raise ValueError("channel 只能是 all / sh / sz")
    rows = _dc_strict("RPT_MUTUAL_DEAL_HISTORY", f'(MUTUAL_TYPE="{_SOUTHBOUND[channel]}")', page_size=page_size, sort_columns="TRADE_DATE")
    return [{"date": _d10(r.get("TRADE_DATE")), "net_buy": r.get("NET_DEAL_AMT"), "buy": r.get("BUY_AMT"), "sell": r.get("SELL_AMT"), "turnover": r.get("DEAL_AMT"),
             "trades": r.get("DEAL_NUM"), "accum_net_buy": r.get("ACCUM_DEAL_AMT"), "hsi_close": r.get("INDEX_CLOSE_PRICE"), "hsi_change_pct": r.get("INDEX_CHANGE_RATE"),
             "channel": channel} for r in rows if r.get("TRADE_DATE")]


def southbound_holding(code: str, page_size: int = 20) -> list[dict]:
    """个股南向持股(港股通合计;源里沪 / 深两个口径回的是同一份合计,只取一份):
    [{date, hold_shares(股), hold_value(港元), hold_ratio(占已发行港股 %), shares_change(股), close(港元)}]。
    hold_ratio 已核对:腾讯 2026-09-30 持股 1,079,451,366 股 ÷ 港股股本 9,092,605,595 = 11.87%,源给 11.86。"""
    from sources._http import norm_hk
    hk = norm_hk(code)
    rows = _dc_strict("RPT_MUTUAL_STOCK_HOLDRANKS", f'(SECUCODE="{hk}.HK")(MUTUAL_TYPE="002")', page_size=page_size, sort_columns="TRADE_DATE")
    out, seen = [], set()
    for r in rows:
        day = _d10(r.get("TRADE_DATE") or r.get("HOLD_DATE"))
        if not day or day in seen:
            continue
        seen.add(day)
        out.append({"date": day, "name": r.get("SECURITY_NAME"), "hold_shares": r.get("HOLD_SHARES"), "hold_value": r.get("HOLD_MARKET_CAP"), "hold_ratio": r.get("HOLD_SHARES_RATIO"),
                    "shares_change": r.get("HOLD_SHARES_CHANGE"), "close": r.get("CLOSE_PRICE")})
    return out


def top10_holders(code: str, free: bool = False, periods: int = 2) -> list[dict]:
    """十大股东(free=False)/ 十大流通股东(free=True),最近 periods 个报告期:
    [{period, rank, name, shares(股), ratio(%), change(源原文:不变 / 新进 / 增减股数), holder_type, updated}]。ratio:十大股东 = 占总股本;十大流通股东 = 占流通股本。"""
    digits, market = norm_ticker(code, stock_only=True)
    rep = "RPT_F10_EH_FREEHOLDERS" if free else "RPT_F10_EH_HOLDERS"
    rows = _dc_strict(rep, f'(SECUCODE="{digits}.{market}")', page_size=max(1, int(periods)) * 10, sort_columns="END_DATE,HOLDER_RANK", sort_types="-1,1")
    ends = sorted({_d10(r.get("END_DATE")) for r in rows if r.get("END_DATE")}, reverse=True)[:max(1, int(periods))]
    return [{"period": _d10(r.get("END_DATE")), "rank": r.get("HOLDER_RANK"), "name": r.get("HOLDER_NAME"), "shares": r.get("HOLD_NUM"),
             "ratio": r.get("FREE_HOLDNUM_RATIO") if free else r.get("HOLD_NUM_RATIO"), "change": r.get("HOLD_NUM_CHANGE"),
             "holder_type": r.get("HOLDER_NEWTYPE") or r.get("HOLDER_TYPE"), "updated": _d10(r.get("UPDATE_DATE")), "share_type": r.get("SHARES_TYPE")}
            for r in rows if _d10(r.get("END_DATE")) in ends]


_MAINOP_TYPE = {"1": "按行业", "2": "按产品", "3": "按地区"}


def main_business(code: str, periods: int = 1) -> list[dict]:
    """主营构成(最近 periods 个报告期):[{period, report_name, split(按行业 / 按产品 / 按地区), item, revenue(元), revenue_ratio(小数), cost(元), profit(元), gross_margin(小数), rank}]"""
    digits, market = norm_ticker(code, stock_only=True)
    rows = _dc_strict("RPT_F10_FN_MAINOP", f'(SECUCODE="{digits}.{market}")', page_size=200, sort_columns="REPORT_DATE,MAINOP_TYPE,RANK", sort_types="-1,1,1")
    ends = sorted({_d10(r.get("REPORT_DATE")) for r in rows if r.get("REPORT_DATE")}, reverse=True)[:max(1, int(periods))]
    return [{"period": _d10(r.get("REPORT_DATE")), "report_name": r.get("REPORT_NAME"), "split": _MAINOP_TYPE.get(str(r.get("MAINOP_TYPE")), f"分类{r.get('MAINOP_TYPE')}"),
             "item": r.get("ITEM_NAME"), "revenue": r.get("MAIN_BUSINESS_INCOME"), "revenue_ratio": r.get("MBI_RATIO"), "cost": r.get("MAIN_BUSINESS_COST"),
             "profit": r.get("MAIN_BUSINESS_RPOFIT"), "gross_margin": r.get("GROSS_RPOFIT_RATIO"), "rank": r.get("RANK")}
            for r in rows if _d10(r.get("REPORT_DATE")) in ends]


def suspensions(date: Optional[str] = None) -> dict:
    """沪深京当日停复牌名单(源要求按日期查):{date, rows:[{code, name, market, start, end, expire, reason, resume_date}]};rows 为空 = 源当日名单里没有股票。"""
    day = date or _today()
    rows = _dc_strict("RPT_CUSTOM_SUSPEND_DATA_INTERFACE", f"(MARKET=\"全部\")(DATETIME='{day}')", page_size=500, sort_columns="SUSPEND_START_DATE")
    return {"date": day, "rows": [{"code": r.get("SECURITY_CODE"), "name": r.get("SECURITY_NAME_ABBR"), "market": r.get("TRADE_MARKET"), "start": str(r.get("SUSPEND_START_TIME") or "")[:16],
                                   "end": str(r.get("SUSPEND_END_TIME") or "")[:16], "expire": r.get("SUSPEND_EXPIRE"), "reason": r.get("SUSPEND_REASON"),
                                   "resume_date": _d10(r.get("PREDICT_RESUME_DATE"))} for r in rows]}


def company_profile_global(symbol: str, market: str = "US") -> dict:
    """港股 / 美股公司画像(东财 F10 公司资料 + 证券资料合并):名称、行业、上市日、成立日、员工、注册地、董事长、财年结束日、港股股本 / 港股通标的(港股)、公司简介与主营(文本)。"""
    pre = "HK" if market == "HK" else "US"
    sc = _secucode(symbol, market)
    org = (_dc_strict(f"RPT_{pre}F10_INFO_ORGPROFILE", f'(SECUCODE="{sc}")', page_size=1) or [{}])[0]
    sec = (_dc_strict(f"RPT_{pre}F10_INFO_SECURITYINFO", f'(SECUCODE="{sc}")', page_size=1) or [{}])[0]
    if not org and not sec:
        return {}
    g = lambda k: org.get(k) if org.get(k) not in (None, "") else sec.get(k)  # noqa: E731
    return {"secucode": sc, "name": g("SECURITY_NAME_ABBR"), "org_name": org.get("ORG_NAME"), "name_en": org.get("ORG_EN_ABBR"), "industry": org.get("BELONG_INDUSTRY"),
            "market_board": org.get("BELONG_MARKET") or sec.get("TRADE_MARKET"), "security_type": sec.get("SECURITY_TYPE"), "listing_date": _d10(g("LISTING_DATE")),
            "found_date": _d10(org.get("FOUND_DATE")), "employees": org.get("EMP_NUM"), "reg_place": org.get("REG_PLACE"), "country": org.get("COUNTRY"), "chairman": org.get("CHAIRMAN"),
            "fiscal_year_end": g("YEAR_SETTLE_DAY"), "hk_shares": org.get("HK_SHARES"), "trade_unit": sec.get("TRADE_UNIT"), "isin": g("ISIN_CODE"),
            "southbound_sh": sec.get("GANGGUTONGBIAODIHU"), "southbound_sz": sec.get("GANGGUTONGBIAODISHEN"), "website": org.get("ORG_WEB"),
            "profile": str(org.get("ORG_PROFILE") or "").strip(), "main_business": str(org.get("MAIN_BUSINESS") or "").strip()}


def global_industry(symbol: str, market: str = "US") -> dict:
    """港美股行业(东财 F10 公司资料,只取行业两列):{secucode, industry(东财的细分行业名), gics_path(港股才有:GICS 四级「一级-二级-三级-四级」)}。
    东财没有这只的公司资料(ETF / 基金多是这样)→ {};美股代码东财没收录 → ValueError(resolve_global_secid)。"""
    pre = "HK" if market == "HK" else "US"
    sc = _secucode(symbol, market)
    org = (_dc_strict(f"RPT_{pre}F10_INFO_ORGPROFILE", f'(SECUCODE="{sc}")', page_size=1) or [{}])[0]
    if not org:
        return {}
    if org.get("SECUCODE") not in (None, sc):
        raise RuntimeError(f"东财公司资料请求 {sc},却返回了 {org.get('SECUCODE')}")
    return {"secucode": sc, "industry": (org.get("BELONG_INDUSTRY") or None), "gics_path": (org.get("INDUSTRY_TYPE") or None)}


def hk_dividends(code: str, page_size: int = 20) -> list[dict]:
    """港股分红派息(东财 F10):[{notice_date, year, kind, plan(源原文,如「每股派港币5.3元」), ex_date, pay_date, book_close}];方案文字原样给,不拆金额。"""
    from sources._http import norm_hk
    rows = _dc_strict("RPT_HKF10_MAIN_DIVBASIC", f'(SECURITY_CODE="{norm_hk(code)}")(IS_BFP="0")', page_size=page_size, sort_columns="NOTICE_DATE,EX_DIVIDEND_DATE", sort_types="-1,-1")
    return [{"notice_date": _d10(r.get("NOTICE_DATE")), "year": r.get("YEAR"), "kind": r.get("REPORT_TYPE"), "plan": r.get("PLAN_EXPLAIN"), "ex_date": _d10(r.get("EX_DIVIDEND_DATE")),
             "pay_date": _d10(r.get("DIVIDEND_DATE")), "book_close": r.get("TRANSFER_END_DATE")} for r in rows]


def ah_pair(code: str, side: str = "A") -> Optional[dict]:
    """A 股 ↔ H 股对照(东财 F10 基本资料 STR_CODEH):side=A 传 A 股代码,side=H 传港股代码;没有对应的另一边 → None。"""
    if side == "A":
        digits, market = norm_ticker(code, stock_only=True)
        flt = f'(SECUCODE="{digits}.{market}")'
    elif side == "H":
        from sources._http import norm_hk
        flt = f'(STR_CODEH="{norm_hk(code)}.HK")'
    else:
        raise ValueError("side 只能是 A / H")
    rows = _dc_strict("RPT_F10_BASIC_ORGINFO", flt, page_size=2, sort_columns="", sort_types="")
    r = rows[0] if rows else {}
    a, h = str(r.get("SECUCODE") or ""), str(r.get("STR_CODEH") or "")
    if not a or not h.upper().endswith(".HK"):
        return None
    return {"a_code": a.split(".")[0], "a_market": a.split(".")[-1], "a_name": r.get("STR_NAMEA") or r.get("SECURITY_NAME_ABBR"), "h_code": h.split(".")[0], "h_name": r.get("STR_NAMEH")}


#: 东财公告栏目「8-K 2.02」(SEC 8-K 的 Item 2.02 经营业绩与财务状况,美国公司发业绩时提交)
US_8K_202 = "012131006"


def us_earnings_8k(symbol: str, max_pages: int = 30) -> dict:
    """美股业绩 8-K 的提交日(东财公告转载 SEC 申报,按栏目「8-K 2.02」筛):
    {symbol, rows: [{date(美东提交日), title, art_code}], pages, total, truncated}。

    东财这个接口按栏目筛不了,只能从新到旧每页 100 份翻,翻完或到 max_pages 为止。苹果这类公司 13 页翻完(2026-10-09 实测
    2013 年以来 56 份);大银行每年上千份债券申报,翻不完的 truncated=True,更早的业绩申报没取到;
    中途某页不满 100 份、而 total_hits 说后面还有,也记 truncated=True(不能当翻完)。
    外国公司(ADR)用 6-K 报业绩、没有 8-K 2.02,这里取不到。"""
    from sources._http import us_ticker_for
    sym = us_ticker_for("eastmoney", symbol)   # BRK.B 在这个接口里静默回 0 条，要写 BRK_B
    rows: list[dict] = []
    total = None
    page = 0
    for page in range(1, max(1, int(max_pages)) + 1):
        d = em_json("https://np-anotice-stock.eastmoney.com/api/security/ann",
                    params={"sr": "-1", "page_size": "100", "page_index": str(page), "ann_type": "U", "client_source": "web", "stock_list": sym}, timeout=20)
        data = d.get("data") if isinstance(d, dict) else None
        if not isinstance(data, dict):
            raise RuntimeError("东财美股公告的返回结构变了(没有 data)")
        items = data.get("list") or []
        total = data.get("total_hits", total)
        for x in items:
            if any(str(c.get("column_code")) == US_8K_202 for c in x.get("columns") or [] if isinstance(c, dict)):
                rows.append({"date": _d10(x.get("notice_date")) or None, "title": x.get("title"), "art_code": x.get("art_code")})
        if isinstance(total, int) and page * 100 >= total:
            return {"symbol": sym, "rows": rows, "pages": page, "total": total, "truncated": False}
        if len(items) < 100:
            return {"symbol": sym, "rows": rows, "pages": page, "total": total, "truncated": isinstance(total, int)}
    return {"symbol": sym, "rows": rows, "pages": page, "total": total, "truncated": True}
