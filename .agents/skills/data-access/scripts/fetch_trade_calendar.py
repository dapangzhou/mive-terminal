#!/usr/bin/env python3
"""A 股交易日历(全市场维度):最近一个交易日、今天是否交易日、近 N 天日历。

源(按可达性排序,**主源 / 备源**都按同一契约产出):
  ① 深交所官方月历 API `szse.cn/api/report/exchange/onepersistenthour/monthList`(S 级,交易所官方);
  ② baostock `query_trade_dates`(零鉴权 TCP,原先的唯一来源)。
🔴 2026-10-15 改主源:本部署(海外机器)连不上 baostock(登录失败要 2 分 14 秒),
  而交易日历一挂,整页「吃业务日上下文」的块会连带全灭 —— 换成官方 API 后国内/海外都通。

用途:判定 fetch_quote 的报价日期差异是"全市场休市 / 盘前"还是"个股停牌 / 陈旧"(company-research §2 依赖矩阵)。
输出(均为 evidence,symbol=MARKET,market=CN):
  last_trading_day       最近一个交易日(≤ 今天)
  previous_trading_day   上一个交易日(< last_trading_day)
  is_today_trading_day   今天是否交易日
  session_phase          pre_open(交易日 09:30 前)/ trading(09:30–15:00)/ post_close(15:00 后)/ non_trading_day
  reference_quote_day    此刻一条"新鲜"报价应携带的日期:pre_open → previous_trading_day;其余 → last_trading_day
判定规则(SOP 引用):quote_date == reference_quote_day → 正常;quote_date < reference_quote_day → 该股停牌或数据陈旧 → stale;
  pre_open 时 fetch_quote 的 is_stale=true(成交额 0 且现价 == 昨收)是盘前正常现象,不算僵尸。
与个股无关,--symbol 仅用于落盘归档(仍校验格式)。
用法:python fetch_trade_calendar.py --symbol 300308 --days 30 [--out-dir ...]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from datetime import time as dtime
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (TZ_SH, UA, base_parser, bs_paging_error, evidence, finish, lib_versions, now_iso, parse_symbol_or_exit, quiet_stdout,
                    record_error, result_skeleton, save_raw, today_str)

SCRIPT = "fetch_trade_calendar"
EP = "query_trade_dates"
SZSE_URL = "https://www.szse.cn/api/report/exchange/onepersistenthour/monthList"
SZSE_EP = "onepersistenthour/monthList"
# 出网边界:只许请求这一个官方主机(地址由常量拼出,变量只有月份;见 _szse_get)
_SZSE_HOSTS = frozenset({"www.szse.cn"})


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """跳转一律不跟随:带 Referer 的请求不能被 302 带到别处。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _szse_get(month: str) -> bytes:
    """取深交所某月官方月历原文。发请求前校验协议与主机白名单;不跟随跳转。

    🔴 深交所在连续请求下会直接关连接(RemoteDisconnected,实测):重试 2 次、退避 1.5 秒 ——
       但**单次超时压到 8 秒**(页面上下文等不起):主机整体不通时快速让给新浪兜底,不是在这里耗 45 秒。
    """
    url = f"{SZSE_URL}?month={urllib.parse.quote(month)}"
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in _SZSE_HOSTS:
        raise RuntimeError(f"拒绝请求白名单外的地址:{parts.scheme}://{parts.hostname}")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://www.szse.cn/"})
    opener = urllib.request.build_opener(_NoRedirect)
    last: Optional[Exception] = None
    for attempt in range(2):
        if attempt:
            time.sleep(1.5 * attempt)
        try:
            with opener.open(req, timeout=8) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            if e.code < 500 and e.code != 429:
                raise RuntimeError(f"深交所月历接口 HTTP {e.code}") from e
            last = e
        except Exception as e:  # noqa: BLE001  连接被关 / 超时:退避重试
            last = e
    raise RuntimeError(f"深交所月历接口连续 {2} 次失败({type(last).__name__}: {str(last)[:80]})") from last


def szse_calendar(start, end) -> tuple[list[dict], bytes]:
    """深交所官方月历:逐月取,返回 ([{calendar_date, is_trading_day}], 原始响应拼接)。

    🔴 未发布 / 字段异常一律抛错,不推断:交易所月历缺哪个月都不能拿"没有这一页"当"这个月都休市"。
    """
    months = []
    cur = start.replace(day=1)
    while cur <= end:
        months.append(cur.strftime("%Y-%m"))
        cur = (cur.replace(day=28) + timedelta(days=7)).replace(day=1)
    rows: list[dict] = []
    raws: list[bytes] = []
    for m in months:
        payload = _szse_get(m)
        doc = json.loads(payload.decode("utf-8"))
        data = doc.get("data")
        if not isinstance(data, list) or not data:
            raise RuntimeError(f"深交所尚未返回 {m} 的月历,不能推断该月休市")
        for rec in data:
            if str(rec.get("jybz")) not in ("0", "1") or not rec.get("jyrq"):
                raise RuntimeError("深交所日历字段异常")
            day = str(rec["jyrq"])
            if start.isoformat() <= day <= end.isoformat():
                rows.append({"calendar_date": day, "is_trading_day": "1" if str(rec["jybz"]) == "1" else "0"})
        raws.append(payload)
    rows.sort(key=lambda r: r["calendar_date"])
    if not rows:
        raise RuntimeError("深交所日历窗口内没有数据")
    return rows, b"\n".join(raws)


def baostock_calendar(start, end) -> list[dict]:
    """备源:baostock `query_trade_dates`(原先的唯一来源,按同一形状返回)。"""
    import baostock as bs
    with quiet_stdout():
        lg = bs.login()
        if lg.error_code != "0":
            raise RuntimeError(f"baostock 登录失败 {lg.error_code} {lg.error_msg}")
        try:
            rs = bs.query_trade_dates(start_date=start.isoformat(), end_date=end.isoformat())
            if rs.error_code != "0":
                raise RuntimeError(f"baostock 查询失败 {rs.error_code} {rs.error_msg}")
            rows = []
            while rs.next():
                rows.append(dict(zip(rs.fields, rs.get_row_data())))
            why = bs_paging_error(rs)
            if why:   # 翻页失败不抛异常(见 common.bs_paging_error),不查就拿着前 2000 行当完整日历
                raise RuntimeError(f"baostock 翻页失败 {why}(只取到 {len(rows)} 行)")
        finally:
            bs.logout()
    if not rows:
        raise ValueError("交易日历为空")
    return rows


def sina_calendar(start, end) -> list[dict]:
    """兜底:新浪全年交易日历(klc_td_sh.txt,经 akshare 的 JS 解码器解出)。

    🔴 第三方转录、不是交易所一手,而且**覆盖整年(含未来交易日)** —— 它唯一的价值就是在深交所整站
      关连接时仍能回答"今天是不是交易日"(baostock 也不行的时候)。原始日期表按 extracted 落盘。
    """
    import akshare as ak
    frame = ak.tool_trade_date_hist_sina()
    days = {str(d) for d in frame["trade_date"].tolist()}
    if not days:
        raise RuntimeError("新浪交易日历为空")
    rows, cur = [], start
    while cur <= end:
        rows.append({"calendar_date": cur.isoformat(), "is_trading_day": "1" if cur.isoformat() in days else "0"})
        cur += timedelta(days=1)
    if not any(r["is_trading_day"] == "1" for r in rows):
        raise RuntimeError("新浪日历在窗口内没有任何交易日 —— 不推断")
    return rows


def main() -> None:
    p = base_parser("A 股交易日历(深交所官方月历;备源 baostock,兜底新浪全年日历)")
    p.add_argument("--days", type=int, default=30, help="回看天数(默认 30)")
    args = p.parse_args()
    # 🔴 本端点 symbol_kind=none(注册表如此声明):标的对它没有意义,骨架里也写死 MARKET。
    #    但调用方(看板块 / 编排器 fetchArgv)会按统一契约传 --symbol MARKET ——
    #    若在这里按股票代码格式校验,就会被 `无法解析股票代码 'MARKET'` 当场打死,
    #    连带 page context(交易日历)整族失效。只对真正的代码做格式校验。
    if str(args.symbol).strip().upper() not in ("MARKET", ""):
        parse_symbol_or_exit(args.symbol, SCRIPT, args.out_dir)  # 只校验格式
    res = result_skeleton(SCRIPT, "MARKET", "CN")
    today = datetime.now(TZ_SH).date()
    start = today - timedelta(days=args.days)
    source, raw = "", None
    rows = None
    try:
        rows, payload = szse_calendar(start, today)
        source = "szse"
        raw = save_raw(args.out_dir, source, SZSE_EP, payload, "json", kind="extracted")
    except Exception as e_szse:  # noqa: BLE001  主源不可达 / 未发布 → 备源
        res.setdefault("errors", []).append({"source": "szse", "endpoint": SZSE_EP, "message": str(e_szse)})
    if rows is None:
        try:
            rows = sina_calendar(start, today)
            source = "sina"
            raw = save_raw(args.out_dir, source, "klc_td_sh", json.dumps(rows, ensure_ascii=False).encode("utf-8"), "json", kind="extracted")
        except Exception as e_sina:  # noqa: BLE001  新浪也没有 → 最后才试 baostock(登录失败要 2 分 14 秒,不能放前面挡路)
            res.setdefault("errors", []).append({"source": "sina", "endpoint": "klc_td_sh", "message": str(e_sina)})
    if rows is None:
        rows = baostock_calendar(start, today)
        source = "baostock"
        raw = save_raw(args.out_dir, source, EP, json.dumps(rows, ensure_ascii=False).encode("utf-8"), "json", kind="extracted")

    try:
        trading = [r["calendar_date"] for r in rows if r.get("is_trading_day") == "1"]
        if len(trading) < 2:
            raise ValueError("回看窗口内交易日不足 2 个,无法给出上一交易日")
        last_td, prev_td = trading[-1], trading[-2]
        is_today_td = last_td == today.isoformat()
        now = datetime.now(TZ_SH).time()
        if not is_today_td:
            phase = "non_trading_day"
        elif now < dtime(9, 30):
            phase = "pre_open"
        elif now < dtime(15, 0):
            phase = "trading"
        else:
            phase = "post_close"
        ref_day = prev_td if phase == "pre_open" else last_td
        for f, v, u in (("last_trading_day", last_td, "date"), ("previous_trading_day", prev_td, "date"),
                        ("is_today_trading_day", is_today_td, "bool"), ("session_phase", phase, "text"),
                        ("reference_quote_day", ref_day, "date")):
            res["evidence"].append(evidence(script=SCRIPT, symbol="MARKET", market="CN", field=f, value=v, unit=u,
                                            period=today_str(), source=source,
                                            endpoint=SZSE_EP if source == "szse" else EP, raw_ref=raw["raw_ref"],
                                            currency="n/a", note="extracted:日历行数据拼装(" + source + ");全市场日历,非个股;"
                                                                 "session_phase 按 Asia/Shanghai 当前时刻推算"))
        res["extra"] = {"window": [rows[0]["calendar_date"], rows[-1]["calendar_date"]], "trading_days": len(trading),
                        "last_trading_day": last_td, "previous_trading_day": prev_td, "is_today_trading_day": is_today_td,
                        "session_phase": phase, "reference_quote_day": ref_day, "checked_at": now_iso(),
                        "provenance": lib_versions(source) if source == "baostock" else {"source": source}}
        res["primary_source"] = source
        res["status"] = "ok"
        res["used_sources"].append(source)
    except Exception as e:  # noqa: BLE001
        record_error(res, source or "szse", SZSE_EP if source == "szse" else EP, e)
        res["status"] = "failed"
    finish(res, args.out_dir)


if __name__ == "__main__":
    main()
