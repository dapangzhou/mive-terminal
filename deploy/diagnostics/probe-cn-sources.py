#!/usr/bin/env python3
"""国内免费数据源普查（在服务器上跑）:为被墙的来源（东财 push2/push2ex、同花顺 d.10jqka、新浪 vip.stock）找替代。

只读探测:GET/取 cookie、打印状态码与响应前若干字节。出网边界与仓库口径一致:
只允许 http/https;主机在下面白名单内;解析结果必须是公网地址(显式网段表);不跟随跳转。

用法: python3 deploy/diagnostics/probe-cn-sources.py [分组名 ...]
分组: xueqiu | baidu | cls | tencent | ths | futures | emdc
"""
from __future__ import annotations

import ipaddress
import json
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"

ALLOWED_HOSTS = frozenset({
    "xueqiu.com", "stock.xueqiu.com",                       # 雪球(需 cookie 引导)
    "finance.pae.baidu.com", "gushitong.baidu.com",          # 百度股市通
    "x-quote.cls.cn", "www.cls.cn",                          # 财联社行情
    "proxy.finance.qq.com", "qt.gtimg.cn", "web.ifzq.gtimg.cn",   # 腾讯
    "q.10jqka.com.cn", "data.10jqka.com.cn", "zx.10jqka.com.cn", "dq.10jqka.com.cn", "basic.10jqka.com.cn", "data.hexin.cn",  # 同花顺/同花顺数据家族
    "www.shfe.com.cn", "www.dce.com.cn", "www.czce.com.cn", "www.cffex.com.cn",  # 四家期货交易所官方
    "data.eastmoney.com", "quote.eastmoney.com", "datacenter-web.eastmoney.com", "emweb.securities.eastmoney.com", "np-listapi.eastmoney.com", "fund.eastmoney.com",
    "hq.sinajs.cn", "finance.sina.com.cn", "stock.finance.sina.com.cn", "market.finance.sina.com.cn", "money.finance.sina.com.cn",  # 新浪财经各子域
    "www.csindex.com.cn", "www.cninfo.com.cn",              # 中证指数官网 / 巨潮资讯
    "emappdata.eastmoney.com", "quotes.sina.cn", "stock2.finance.sina.com.cn",
    "tsite.shfe.com.cn", "www.gfex.com.cn", "query.sse.com.cn", "www.szse.cn",
    "danjuanfunds.com", "www.jisilu.cn", "flash-api.jin10.com", "webapi.cninfo.com.cn",
    "www.100ppi.com", "www.swsresearch.com",
    "quotes.money.163.com", "m.10jqka.com.cn", "news.10jqka.com.cn", "www.jiuyangongshe.com",
})

_V4_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
    "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"))
_V6_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "::/128", "::1/128", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32", "2002::/16",
    "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8"))
_NAT64 = ipaddress.ip_network("64:ff9b::/96")


def _forbidden(ip) -> bool:
    if ip.version == 6:
        if ip.ipv4_mapped is not None:
            return _forbidden(ip.ipv4_mapped)
        if ip in _NAT64:
            return _forbidden(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
        return any(ip in n for n in _V6_BLOCKED)
    return any(ip in n for n in _V4_BLOCKED)


def guard(url: str) -> None:
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise ValueError(f"只允许 http/https:{parts.scheme!r}")
    host = parts.hostname or ""
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"主机不在白名单:{host!r}")
    try:
        addrs = socket.getaddrinfo(host, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as e:
        raise ValueError(f"DNS 解析失败:{host} ({e})") from None
    for *_r, sa in addrs:
        if _forbidden(ipaddress.ip_address(sa[0])):
            raise ValueError(f"拒绝非公网地址:{host} → {sa[0]}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


_COOKIES: dict[str, str] = {}


def _cookie_for(host: str) -> str:
    """按 host 逐级向上找(雪球 cookie 种在 xueqiu.com,请求发往 stock.xueqiu.com)。"""
    labels = host.split(".")
    for i in range(len(labels) - 1):
        jar = _COOKIES.get(".".join(labels[i:]))
        if jar:
            return jar
    return ""


def get(label: str, url: str, *, origin: str | None = None, extra_headers: dict | None = None, chars: int = 150) -> bytes | None:
    """发一次 GET;打印 状态/大小/响应头摘录/正文前若干字节。失败返回 None。"""
    try:
        guard(url)
    except ValueError as e:
        print(f"  {label:34s} 拒绝: {e}")
        return None
    parts = urllib.parse.urlsplit(url)
    headers = {"User-Agent": UA, "Referer": f"{parts.scheme}://{parts.netloc}/", **(extra_headers or {})}
    jar = _cookie_for(parts.hostname or "")
    if jar:
        headers["Cookie"] = jar
    if origin:
        headers["Origin"] = origin
    t0 = time.time()
    try:
        with urllib.request.build_opener(_NoRedirect).open(urllib.request.Request(url, headers=headers), timeout=12) as resp:
            body = resp.read()
            setc = resp.headers.get_all("Set-Cookie") or []
            if setc:
                _COOKIES[parts.hostname or ""] = "; ".join(c.split(";")[0] for c in setc)
            head = body[:chars].decode("utf-8", "replace").replace("\n", " ")
            print(f"  {label:34s} code={resp.status} {len(body):7d}B {time.time()-t0:4.1f}s | {head}")
            return body
    except urllib.error.HTTPError as e:
        body = e.read()[:150].decode("utf-8", "replace").replace("\n", " ")
        print(f"  {label:34s} HTTP {e.code} {time.time()-t0:4.1f}s | {body}")
    except Exception as e:  # noqa: BLE001
        print(f"  {label:34s} 失败 {type(e).__name__} {time.time()-t0:4.1f}s {str(e)[:50]}")
    return None


def xueqiu() -> None:
    print("=== 雪球（需先取 cookie）===")
    get("xueqiu 首页(cookie)", "https://xueqiu.com/")
    get("雪球 指数行情", "https://stock.xueqiu.com/v5/stock/quote.json?symbol=SH000001&extend=detail")
    get("雪球 沪深排行", "https://stock.xueqiu.com/v5/stock/screener/quote/list.json?page=1&size=5&order=desc&order_by=percent&market=CN&type=sh_sz")
    get("雪球 资金流", "https://stock.xueqiu.com/v5/stock/capital/flow.json?symbol=SH600519")
    get("雪球 行业板块", "https://stock.xueqiu.com/v5/stock/screener/board.json?market=CN&type=industry&size=5")


def baidu() -> None:
    print("=== 百度股市通 ===")
    get("百度 个股行情", "https://finance.pae.baidu.com/vapi/v1/getquotation?srcid=5353&all=1&code=000001&market_type=ab&group=quotation_minute_ab&query=1")
    get("百度 资金流", "https://finance.pae.baidu.com/vapi/v1/fundflow?code=000001&market_type=ab&finClientType=pc")
    get("百度 涨跌分布", "https://finance.pae.baidu.com/vapi/v1/marketupdown?group=quotation_minute_ab&finClientType=pc")


def cls() -> None:
    print("=== 财联社 x-quote ===")
    get("财联社 个股行情", "https://x-quote.cls.cn/quote/stock/real?secu_code=sh000001")
    get("财联社 涨跌家数", "https://x-quote.cls.cn/quote/index/updown")
    get("财联社 板块行情", "https://x-quote.cls.cn/quote/bk/list?limit=5")


def tencent() -> None:
    print("=== 腾讯（app 接口更多路径）===")
    get("腾讯 板块榜(已知可用)", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=all&sort_type=turnover&direct=down&offset=0&count=3")
    get("腾讯 涨跌家数(猜)", "https://proxy.finance.qq.com/cgi/cgi-bin/market/mktHs/getMarketStat")
    get("腾讯 个股资金流(猜)", "https://proxy.finance.qq.com/cgi/cgi-bin/stock/flow/getStockFlow?code=sh600519")
    get("腾讯 大盘统计(猜)", "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/mktHs/getMarketStat")


def ths() -> None:
    print("=== 同花顺（q 站行情中心 + data 站）===")
    get("同花顺 涨停板页", "https://q.10jqka.com.cn/ztbj/")
    get("同花顺 指数快照 api", "https://q.10jqka.com.cn/api.php?t=indexflash")
    get("同花顺 data 涨停池", "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=3&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=20261014")


def futures() -> None:
    print("=== 期货交易所官方（替代新浪期货做商品信号）===")
    get("上期所 日行情 dat", "https://www.shfe.com.cn/data/dailydata/kx/kx20261014.dat")
    get("大商所 日行情页", "http://www.dce.com.cn/publicweb/quotesdata/dayQuotesCh.html")
    get("郑商所 日行情 txt", "http://www.czce.com.cn/cn/DFSStaticFiles/Future/2026/20261014/FutureDataDaily.txt")
    get("中金所 日行情 csv", "http://www.cffex.com.cn/fzjy/mrhq/202610/14/IF.csv")


def emdc() -> None:
    print("=== 东财：数据中心报表名发现 + 页面行情 ===")
    body = get("dfcf 数据页 HTML(找报表名)", "https://data.eastmoney.com/bkzj/hy.html")
    if body:
        import re
        names = sorted(set(re.findall(r"reportName[=:\s\"']+([A-Z_0-9]{6,40})", body.decode("utf-8", "replace"))))
        print("       报表名候选:", names[:10] or "(HTML 里没有,可能在 JS 里)")
    get("东财 指数快照页(HTML)", "https://quote.eastmoney.com/zs000001.html")


def xueqiu2() -> None:
    print("=== 雪球：多路径 cookie 引导 + 调试 ===")
    for path in ("/hq", "/S/SH000001", "/about"):
        get(f"引导 {path}", f"https://xueqiu.com{path}")
    for h, jar in _COOKIES.items():
        print(f"       已收集 cookie [{h}]: {jar[:120]}")
    get("雪球 指数行情(带 cookie)", "https://stock.xueqiu.com/v5/stock/quote.json?symbol=SH000001&extend=detail",
        extra_headers={"Referer": "https://xueqiu.com/S/SH000001", "Origin": "https://xueqiu.com"})
    get("雪球 沪深排行(带 cookie)", "https://stock.xueqiu.com/v5/stock/screener/quote/list.json?page=1&size=3&order=desc&order_by=percent&market=CN&type=sh_sz",
        extra_headers={"Referer": "https://xueqiu.com/hq", "Origin": "https://xueqiu.com"})


def ths2() -> None:
    print("=== 同花顺家族：按生产路径逐个试 ===")
    get("zx 强势股题材(getharden)", "http://zx.10jqka.com.cn/event/api/getharden/date/2026-10-13/orderby/date/orderway/desc/charset/GBK/",
        extra_headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36"})
    get("data.hexin 北向分时", "https://data.hexin.cn/market/hsgtApi/method/dayChart/",
        extra_headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36", "Referer": "https://data.hexin.cn/"})
    get("dq 热榜", "https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=day&list_type=normal",
        extra_headers={"User-Agent": UA})
    get("data 涨停池(带 UA+Referer)", "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=3&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=20261013",
        extra_headers={"User-Agent": UA, "Referer": "https://data.10jqka.com.cn/market/limitup/"})
    get("data 跌停池", "https://data.10jqka.com.cn/dataapi/limit_up/limit_down_pool?page=1&limit=3&filter=HS,GEM2STAR&order_field=199112&order_type=0&date=20261013",
        extra_headers={"User-Agent": UA, "Referer": "https://data.10jqka.com.cn/market/limitdown/"})
    get("basic 公司资料(zbgg)", "https://basic.10jqka.com.cn/api/stock/export.php?type=zbgg&code=600519", extra_headers={"User-Agent": UA})
    get("q 涨停板页(ztbj)", "https://q.10jqka.com.cn/ztbj/", extra_headers={"User-Agent": UA})


def sina2() -> None:
    print("=== 新浪财经各子域 ===")
    get("hq 批量快照(已知可用)", "https://hq.sinajs.cn/list=sh000001,sz399001", extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("stock.finance 资金流", "https://stock.finance.sina.com.cn/stock/api/openapi.php/MoneyFlow.ssl_bkzj_getAllBankuai?num=3&sort=netamount&asc=0&bankuai=&shangzhangbang=0&page=1&type=1",
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("market.finance 排行榜", "https://market.finance.sina.com.cn/downxls.php?date=2026-10-13&symbol=sh600519", extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("money.finance 涨跌家数", "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=1&num=3&sort=symbol&asc=1&node=hs_a",
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("finance 指数K线 js", "https://finance.sina.com.cn/realstock/company/sh000001/hisdata/klc_kl.js", extra_headers={"Referer": "https://finance.sina.com.cn/"})


def baidu2() -> None:
    print("=== 百度股市通：opendata 网关 + 其它路径 ===")
    get("百度 opendata(已知可用资源)", "https://gushitong.baidu.com/opendata?openapi=1&dspName=iphone&tn=tangram&client=app&query=%E5%B8%82%E7%9B%88%E7%8E%87(TTM)&code=600519&resource_id=51171&market=ab&tag=%E5%B8%82%E7%9B%88%E7%8E%87(TTM)&chart_select=%E8%BF%91%E4%B8%80%E5%B9%B4&finClientType=pc",
        extra_headers={"Referer": "https://gushitong.baidu.com/"})
    get("百度 大盘涨跌家数(试)", "https://finance.pae.baidu.com/vapi/v1/marketupdown?group=quotation_minute_ab&finClientType=pc&market=ab")
    get("百度 板块资金(试)", "https://finance.pae.baidu.com/vapi/v1/stockranking?group=quotation_minute_ab&finClientType=pc&type=1")
    get("百度 涨停池(试)", "https://finance.pae.baidu.com/vapi/v1/limitup?finClientType=pc")


def post_json(label: str, url: str, payload: dict) -> bytes | None:
    try:
        guard(url)
    except ValueError as e:
        print(f"  {label:34s} 拒绝: {e}")
        return None
    parts = urllib.parse.urlsplit(url)
    body = json.dumps(payload).encode()
    headers = {"User-Agent": UA, "Referer": f"{parts.scheme}://{parts.netloc}/", "Content-Type": "application/json",
               "Cookie": _cookie_for(parts.hostname or "")}
    t0 = time.time()
    try:
        with urllib.request.build_opener(_NoRedirect).open(urllib.request.Request(url, data=body, headers=headers, method="POST"), timeout=12) as resp:
            b = resp.read()
            print(f"  {label:34s} code={resp.status} {len(b):7d}B {time.time()-t0:4.1f}s | {b[:150].decode('utf-8','replace')}")
            return b
    except Exception as e:  # noqa: BLE001
        print(f"  {label:34s} 失败 {type(e).__name__} {time.time()-t0:4.1f}s {str(e)[:50]}")
    return None


def em2() -> None:
    print("=== 东财：app 数据 / 其它域 / 报表名发现 ===")
    post_json("东财 人气榜(appdata)", "https://emappdata.eastmoney.com/stockrank/getAllCurrentList",
              {"appId": "appId01", "globalId": "786e4c21-70dc-435a-93bb-38", "marketType": "", "pageNo": 1, "pageSize": 3})
    get("东财 资金流(datacenter 试)", "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_BOARD_FUNDFLOW&columns=ALL&pageSize=3&source=WEB&client=WEB")
    get("东财 涨停页 HTML", "https://quote.eastmoney.com/ztb/detail")
    body = get("东财 bkzj 页(抽 JS 名)", "https://data.eastmoney.com/bkzj/hy.html")
    if body:
        import re
        js = re.findall(r'src="([^"]+\.js[^"]*)"', body.decode("utf-8", "replace"))
        print("       JS 文件:", js[:8])
        for src in js[:6]:
            u = src if src.startswith("http") else ("https:" + src if src.startswith("//") else "https://data.eastmoney.com" + src)
            b = get(f"       JS {src.split('/')[-1][:22]}", u)
            if b:
                names = sorted(set(re.findall(rb"reportName[\"'=:\s]{1,6}([A-Za-z_0-9]{6,40})", b)))
                if names:
                    print("       报表名:", [n.decode() for n in names[:8]])


def sina3() -> None:
    print("=== 新浪移动端 / 期货 / 其它 ===")
    get("新浪 quotes 指数K线", "https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=5",
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("新浪 quotes 期货日线", "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_AU0=/InnerFuturesNewService.getDailyKLine?symbol=AU0",
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("新浪 涨跌家数(市场总貌)", "https://hq.sinajs.cn/list=sh000001,sz399001,sh000300", extra_headers={"Referer": "https://finance.sina.com.cn/"})


def official() -> None:
    print("=== 交易所官方：正确主机名 ===")
    get("上期所 tsite 日行情", "https://tsite.shfe.com.cn/data/dailydata/kx/kx20261014.dat", extra_headers={"Referer": "https://www.shfe.com.cn/"})
    get("郑商所 日行情 txt", "https://www.czce.com.cn/cn/DFSStaticFiles/Future/2026/20261014/FutureDataDaily.txt", extra_headers={"Referer": "https://www.czce.com.cn/"})
    get("大商所 日行情(带 Referer)", "http://www.dce.com.cn/publicweb/quotesdata/dayQuotesCh.html", extra_headers={"Referer": "http://www.dce.com.cn/"})
    get("广期所 日行情", "http://www.gfex.com.cn/u/interfacesWebTiDayQuotes/loadList", extra_headers={"Referer": "http://www.gfex.com.cn/"})
    get("上交所 每日概况", "https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C&PRODUCT_CODE=01%2C02%2C03%2C11%2C17&type=inParams",
        extra_headers={"Referer": "https://www.sse.com.cn/"})
    get("深交所 市场总貌", "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&TABKEY=tab1&PAGENO=1",
        extra_headers={"Referer": "https://www.szse.cn/market/overview/index.html"})


def misc() -> None:
    print("=== 估值 / 门户 / 商品 ===")
    get("蛋卷 指数估值", "https://danjuanfunds.com/djapi/index_eva/dj", extra_headers={"Referer": "https://danjuanfunds.com/"})
    get("集思录 指数估值", "https://www.jisilu.cn/data/idx/", extra_headers={"Referer": "https://www.jisilu.cn/"})
    get("巨潮 webapi 指数", "https://webapi.cninfo.com.cn/api/stock/p_stock2110?scode=000300", extra_headers={"Referer": "https://webapi.cninfo.com.cn/"})
    get("金十 快讯", "https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1", extra_headers={"x-app-id": "bVBF4FyRTn5NJF5n", "x-version": "1.0.0"})
    get("生意社 商品价格", "http://www.100ppi.com/mprice/detail-1-1.html", extra_headers={"Referer": "http://www.100ppi.com/"})
    get("申万研究 指数", "https://www.swsresearch.com/institute-sw/api/index_publish/current/?page=1&page_size=5", extra_headers={"Referer": "https://www.swsresearch.com/"})


def tencent2() -> None:
    print("=== 腾讯 rank：更多 board_type / sort_type ===")
    for bt in ("hs", "sh", "sz"):
        get(f"腾讯 rank {bt}/turnover", f"https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type={bt}&sort_type=turnover&direct=down&offset=0&count=3")
    for st in ("price", "zdf", "hsl", "zjl", "volume", "ltsz", "lb"):
        get(f"腾讯 rank all/{st}", f"https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=all&sort_type={st}&direct=down&offset=0&count=2")
    get("腾讯 rank 个股榜", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRank?board_type=hs&sort_type=turnover&direct=down&offset=0&count=3")


def tencent3() -> None:
    print("=== 腾讯 full-market / 板块榜 字段实测 ===")
    base = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
    get("全市场 aStock/price", f"{base}?_appver=11.17.0&board_code=aStock&sort_type=price&direct=down&offset=0&count=2", chars=900)
    get("全市场 aStock/zdf", f"{base}?_appver=11.17.0&board_code=aStock&sort_type=zdf&direct=down&offset=0&count=2", chars=600)
    get("全市场 aStock/turnover", f"{base}?_appver=11.17.0&board_code=aStock&sort_type=turnover&direct=down&offset=0&count=2", chars=600)
    get("全市场 aStock/hsl", f"{base}?_appver=11.17.0&board_code=aStock&sort_type=hsl&direct=down&offset=0&count=2", chars=600)
    get("沪深300成分 hs300", f"{base}?_appver=11.17.0&board_code=hs300&sort_type=turnover&direct=down&offset=0&count=2", chars=600)
    get("板块榜 pt all 全字段", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=all&sort_type=turnover&direct=down&offset=0&count=1", chars=900)
    get("同花顺 dq 板块热榜", "https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/plate?type=day&list_type=normal", chars=400)
    get("同花顺 dq 概念热榜", "https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/concept?type=day&list_type=normal", chars=400)


def futures2() -> None:
    print("=== 期货:kline / 官方日行情(正确路径)===")
    get("上期所 kx 日行情(正确路径)", "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx20261014.dat", chars=400, extra_headers={"Referer": "https://www.shfe.com.cn/"})
    get("腾讯 期货日K", "https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=nf_CU0,day,,,120", chars=400)
    get("腾讯 期货分钟K", "https://web.ifzq.gtimg.cn/appstock/app/kline/mkline?param=nf_CU0,m30,,200", chars=400)
    get("新浪 期货快照", "https://hq.sinajs.cn/list=nf_CU0,nf_SI0,nf_AL0", chars=300, extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("广期所 日行情(试)", "http://www.gfex.com.cn/u/interfacesWebTiDayQuotes/loadList", chars=300, extra_headers={"Referer": "http://www.gfex.com.cn/"})


def futures3() -> None:
    print("=== 期货:新浪另一主机 / 广期所 POST ===")
    get("新浪 finance 期货日线 jsonp", "https://finance.sina.com.cn/futures/api/jsonp.php/var%20_CU0=/InnerFuturesNewService.getDailyKLine?symbol=CU0", chars=350,
        extra_headers={"Referer": "https://finance.sina.com.cn/futures/quotes/CU0.shtml"})
    get("新浪 finance 工业硅日线", "https://finance.sina.com.cn/futures/api/jsonp.php/var%20_SI0=/InnerFuturesNewService.getDailyKLine?symbol=SI0", chars=350,
        extra_headers={"Referer": "https://finance.sina.com.cn/futures/quotes/SI0.shtml"})
    post_json("广期所 日行情 POST", "http://www.gfex.com.cn/u/interfacesWebTiDayQuotes/loadList",
              {"trade_date": "20261014", "trade_type": "0"})


def tencent4() -> None:
    print("=== 腾讯:涨停 / 行业板块 / 大批量 ===")
    base = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
    for bc in ("ztgc", "dtgc", "zt", "dt", "qsgc", "cxg", "hs_jj"):
        get(f"board_code={bc}", f"{base}?_appver=11.17.0&board_code={bc}&sort_type=price&direct=down&offset=0&count=2", chars=260)
    get("全市场一次拉 6000", f"{base}?_appver=11.17.0&board_code=aStock&sort_type=price&direct=down&offset=0&count=6000", chars=260)
    body = get("板块榜 全量 stock_type 分布", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=all&sort_type=turnover&direct=down&offset=0&count=1000", chars=120)
    if body:
        import collections
        try:
            items = (json.loads(body.decode("utf-8", "replace")).get("data") or {}).get("rank_list") or []
            types = collections.Counter(str(it.get("stock_type", "")) for it in items)
            print("       stock_type 分布:", dict(types))
            hy = [it for it in items if str(it.get("stock_type", "")).startswith("BK-HY")]
            if hy:
                s = hy[0]
                print(f"       行业样本: {s.get('name')} zdf={s.get('zdf')} zgb={s.get('zgb')} zljlr={s.get('zljlr')} turnover={s.get('turnover')}")
                up, _, tot = str(s.get("zgb", "")).partition("/")
                print(f"       zgb 拆解 → 左={up} 右={tot} (对比 zdf 符号判断哪边是上涨家数)")
        except Exception as e:  # noqa: BLE001
            print("       解析失败:", e)


def emreports() -> None:
    print("=== 东财 datacenter 报表名穷举 ===")
    for name in ("RPT_LIMIT_UP_POOL", "RPT_ZT_POOL", "RPT_MARKET_LIMITUP", "RPT_MARKET_BREADTH", "RPT_MARKET_UP_DOWN",
                 "RPT_BOARD_MONEYFLOW", "RPT_INDUSTRY_ZJLX", "RPT_BOARD_FUNDFLOW", "RPT_INDEX_VALUATION", "RPT_VALUE_INDEX",
                 "RPT_ZT_REASON", "RPT_LIMITUP_REASON"):
        body = get(f"报表 {name}", f"https://datacenter-web.eastmoney.com/api/data/v1/get?reportName={name}&columns=ALL&pageSize=1&source=WEB&client=WEB", chars=110)
        if body and b"11" not in body[:40] and b"\xe4\xb8\x8d\xe5\xad\x98\xe5\x9c\xa8" not in body:
            pass  # 结果已在上面打印


def wy() -> None:
    print("=== 网易财经(日线 CHD 带成交额 / 排行) ===")
    get("网易 上证指数日线 CSV", "https://quotes.money.163.com/service/chddata.html?code=0000001&start=20260901&end=20261015&fields=TCLOSE;TOPEN;HIGH;LOW;VOTURNOVER;VATURNOVER;TURNOVER",
        chars=400, extra_headers={"Referer": "https://quotes.money.163.com/"})
    get("网易 深证成指日线 CSV", "https://quotes.money.163.com/service/chddata.html?code=1399001&start=20260901&end=20261015&fields=TCLOSE;VATURNOVER",
        chars=300, extra_headers={"Referer": "https://quotes.money.163.com/"})
    get("网易 全市场排行", "https://quotes.money.163.com/hs/service/diyrank.php?page=0&query=STYPE:EQA&fields=NO,SYMBOL,NAME,PRICE,PERCENT,UPDOWN,TURNOVER,VOLUME,TCAP,MCAP&sort=PERCENT&order=desc&count=3",
        chars=500, extra_headers={"Referer": "https://quotes.money.163.com/"})
    get("网易 个股日线", "https://quotes.money.163.com/service/chddata.html?code=0600519&start=20261001&end=20261015&fields=TCLOSE;VATURNOVER", chars=300,
        extra_headers={"Referer": "https://quotes.money.163.com/"})


def ths3() -> None:
    print("=== 同花顺更多子域 / 韭研 ===")
    for host, path in (("m.10jqka.com.cn", "/"), ("news.10jqka.com.cn", "/"), ("basic.10jqka.com.cn", "/"),
                       ("dq.10jqka.com.cn", "/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal")):
        get(f"{host}{path}", f"https://{host}{path}", chars=200)
    get("韭研公社 首页", "https://www.jiuyangongshe.com/", chars=200)


def sina4() -> None:
    print("=== 新浪K线字段全貌 / 北证50 / 蛋卷历史 ===")
    get("新浪 K线 全字段", "https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=2", chars=700,
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("新浪 K线 北证50", "https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=bj899050&scale=240&ma=no&datalen=2", chars=400,
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("新浪 K线 深证成指", "https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=sz399001&scale=240&ma=no&datalen=2", chars=400,
        extra_headers={"Referer": "https://finance.sina.com.cn/"})
    get("蛋卷 指数详情历史", "https://danjuanfunds.com/djapi/index_eva/detail/SH000300", chars=600, extra_headers={"Referer": "https://danjuanfunds.com/"})
    get("蛋卷 指数估值全量(沪深300)", "https://danjuanfunds.com/djapi/index_eva/dj", chars=100)


def histamt() -> None:
    print("=== 交易所官方:按日期取历史成交额(两市)===")
    get("上交所 每日概况 http(带日期)", "http://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C&PRODUCT_CODE=01%2C02%2C03%2C11%2C17&type=inParams&SEARCH_DATE=2026-10-14",
        chars=500, extra_headers={"Referer": "https://www.sse.com.cn/"})
    get("深交所 总貌 带日期", "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&TABKEY=tab1&PAGENO=1&txtQueryDate=2026-10-14&random=0.1", chars=500,
        extra_headers={"Referer": "https://www.szse.cn/market/overview/index.html"})
    get("深交所 日成交概况", "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_cjtj&TABKEY=tab1&PAGENO=1", chars=400,
        extra_headers={"Referer": "https://www.szse.cn/market/overview/index.html"})


def tencent5() -> None:
    print("=== 腾讯板块榜:类型编码 / zgb 语义 / count 上限 ===")
    base = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank"
    items: list[dict] = []
    for off in (0, 200, 400, 600, 800):
        b = get(f"pt 分页 offset={off}", f"{base}?board_type=all&sort_type=turnover&direct=down&offset={off}&count=200", chars=90)
        if b:
            try:
                items += (json.loads(b.decode()).get("data") or {}).get("rank_list") or []
            except Exception:  # noqa: BLE001
                pass
    print(f"       共拿到 {len(items)} 个板块")
    if items:
        import collections
        types = collections.Counter(str(it.get("stock_type", "")) for it in items)
        print("       stock_type 分布:", dict(types))
        for t in ("BK-HY-1", "BK-HY-2", "BK-GN", "BK-GN-FG", "BK-DQ"):
            same = [it for it in items if str(it.get("stock_type", "")).startswith(t)]
            if same:
                s = same[0]
                up, _, right = str(s.get("zgb", "")).partition("/")
                print(f"       [{t}] n={len(same)} 样本 {s.get('name')} zdf={s.get('zdf')} zgb={s.get('zgb')}")
        # zgb 语义判定:看正面涨的板块里 right 是"下跌家数"还是"总家数"
        pos = [it for it in items if isinstance(it.get("zdf"), (int, float)) and it["zdf"] > 1]
        for s in pos[:4]:
            up, _, right = str(s.get("zgb", "")).partition("/")
            print(f"       涨幅板块 {s.get('name')} zdf={s.get('zdf')} zgb={s.get('zgb')} → 左={up} 右={right}")
    for cnt in (300, 500):
        get(f"pt count={cnt}", f"{base}?board_type=all&sort_type=turnover&direct=down&offset=0&count={cnt}", chars=80)
    get("pt sort_type=zljlr", f"{base}?board_type=all&sort_type=zljlr&direct=down&offset=0&count=3", chars=200)
    get("pt sort_type=zdf", f"{base}?board_type=all&sort_type=zdf&direct=down&offset=0&count=3", chars=200)


def sina5() -> None:
    print("=== 新浪节点行情(涨停池 ztgc / 全市场 hs_a)三子域 ===")
    for host in ("market.finance.sina.com.cn", "vip.stock.finance.sina.com.cn", "money.finance.sina.com.cn"):
        for node in ("ztgc", "hs_a"):
            u = (f"https://{host}/quotes_service/api/json_v2.php/Market_Center.getHQNodeData"
                 f"?page=1&num=3&sort=changepercent&asc=0&node={node}&symbol=&_s_r_a=page")
            get(f"{host.split('.')[0]} {node}", u, chars=330, extra_headers={"Referer": "https://finance.sina.com.cn/"})


def zxths() -> None:
    print("=== 同花顺 zx 涨停揭秘(强势股+题材),历史日期 + 全字段 ===")
    for d in ("2026-10-14", "2026-10-13", "2026-10-10"):
        t0 = time.time()
        b = get(f"getharden {d}", f"http://zx.10jqka.com.cn/event/api/getharden/date/{d}/orderby/date/orderway/desc/charset/GBK/", chars=600,
                extra_headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/117.0.0.0 Safari/537.36"})
        print(f"       用时 {time.time()-t0:.1f}s")
        if b:
            try:
                d0 = json.loads(b.decode("utf-8", "replace"))
                rows = d0.get("data") or []
                print(f"       {d}: {len(rows)} 只;首行字段 = {list(rows[0].keys()) if rows else '(空)'}")
            except Exception as e:  # noqa: BLE001
                print("       解析失败:", e)


def fields2() -> None:
    print("=== 交易所成交额字段全貌(写解析前核对) ===")
    b = get("上交所 每日概况 全字段", "http://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C&PRODUCT_CODE=01%2C02%2C03%2C11%2C17&type=inParams&SEARCH_DATE=2026-10-14",
            chars=1200, extra_headers={"Referer": "https://www.sse.com.cn/"})
    if b:
        try:
            d = json.loads(b.decode("utf-8", "replace"))
            res = d.get("result") or []
            print(f"       SSE 行数 {len(res)};首行键 = {list(res[0].keys()) if res else '(空)'}")
            for row in res:
                print(f"       SSE code={row.get('PRODUCT_CODE')} 家数={row.get('LIST_NUM')} 成交额={row.get('TRADE_AMT')} 总市值={row.get('TOTAL_VALUE')}")
        except Exception as e:  # noqa: BLE001
            print("       SSE 解析失败:", e)
    b2 = get("深交所 总貌 全字段", "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&TABKEY=tab1&PAGENO=1&txtQueryDate=2026-10-14&random=0.3",
             chars=1500, extra_headers={"Referer": "https://www.szse.cn/market/overview/index.html"})
    if b2:
        try:
            d2 = json.loads(b2.decode("utf-8", "replace"))
            data = (d2[0] or {}).get("data") or []
            print(f"       SZSE 行数 {len(data)}")
            for row in data[:4]:
                print("       ", json.dumps(row, ensure_ascii=False)[:260])
        except Exception as e:  # noqa: BLE001
            print("       SZSE 解析失败:", e)


def futures4() -> None:
    print("=== 广期所表单 POST / 上期所 kx 结构 ===")
    import urllib.parse as _up
    url = "http://www.gfex.com.cn/u/interfacesWebTiDayQuotes/loadList"
    payload = _up.urlencode({"trade_date": "2026-10-14", "trade_type": "0"}).encode()
    try:
        guard(url)
        req = urllib.request.Request(url, data=payload, headers={"User-Agent": UA, "Referer": "http://www.gfex.com.cn/gfex/rihq/hqsj_tjsj.shtml",
                                                                 "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "Origin": "http://www.gfex.com.cn"})
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=20) as resp:
            body = resp.read()
            print(f"  广期所 POST 表单  code={resp.status} {len(body)}B | {body[:400].decode('utf-8', 'replace')}")
    except Exception as e:  # noqa: BLE001
        print(f"  广期所 POST 表单  失败 {type(e).__name__} {str(e)[:80]}")
    b = get("上期所 kx 结构", "https://www.shfe.com.cn/data/tradedata/future/dailydata/kx20261014.dat", chars=100, extra_headers={"Referer": "https://www.shfe.com.cn/"})
    if b:
        try:
            d = json.loads(b.decode("utf-8", "replace"))
            items = d.get("o_curinstrument") or []
            print(f"       合约数 {len(items)};首条键 = {list(items[0].keys()) if items else '(空)'}")
            real = [it for it in items if str(it.get("DELIVERYMONTH", "")).strip().isdigit()]
            cu = sorted([it for it in real if str(it.get("PRODUCTID", "")).startswith("cu")], key=lambda x: -(x.get("OPENINTEREST") or 0))
            if cu:
                x = cu[0]
                print(f"       沪铜主力合约 {x.get('DELIVERYMONTH')} 收={x.get('CLOSEPRICE')} 结={x.get('SETTLEMENTPRICE')} 持仓={x.get('OPENINTEREST')} 量={x.get('VOLUME')}")
        except Exception as e:  # noqa: BLE001
            print("       解析失败:", e)
    for gfex_day in ("2026-10-13", "2026-10-09"):
        payload2 = _up.urlencode({"trade_date": gfex_day, "trade_type": "0"}).encode()
        try:
            guard(url)
            req = urllib.request.Request(url, data=payload2, headers={"User-Agent": UA, "Referer": "http://www.gfex.com.cn/gfex/rihq/hqsj_tjsj.shtml",
                                                                     "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "Origin": "http://www.gfex.com.cn"})
            with urllib.request.build_opener(_NoRedirect).open(req, timeout=20) as resp:
                j = json.loads(resp.read().decode("utf-8", "replace"))
            rows = j.get("data") or []
            print(f"  广期所 {gfex_day}: {len(rows)} 行;品种 = {sorted({str(r.get('variety')) for r in rows})[:8]}")
            si = [r for r in rows if str(r.get("variety")) == "工业硅"]
            if si:
                print(f"       工业硅行 = {json.dumps(si[0], ensure_ascii=False)[:260]}")
        except Exception as e:  # noqa: BLE001
            print(f"  广期所 {gfex_day} 失败 {type(e).__name__} {str(e)[:60]}")


GROUPS = {"xueqiu": xueqiu, "xueqiu2": xueqiu2, "baidu": baidu, "baidu2": baidu2, "cls": cls, "tencent": tencent, "tencent2": tencent2, "tencent3": tencent3, "tencent4": tencent4, "tencent5": tencent5,
          "ths": ths, "ths2": ths2, "ths3": ths3, "zxths": zxths, "sina2": sina2, "sina3": sina3, "sina4": sina4, "sina5": sina5, "futures": futures, "futures2": futures2, "futures3": futures3, "futures4": futures4, "wy": wy, "histamt": histamt, "fields2": fields2,
          "emdc": emdc, "em2": em2, "emreports": emreports, "official": official, "misc": misc}


def main() -> int:
    keys = sys.argv[1:] or list(GROUPS)
    for k in keys:
        fn = GROUPS.get(k)
        if not fn:
            print(f"未知分组 {k};可选 {list(GROUPS)}")
            continue
        fn()
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
