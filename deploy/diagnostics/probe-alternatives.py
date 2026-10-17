#!/usr/bin/env python3
"""替代数据源探测（在服务器上跑）。

用途:push2 / push2ex / baostock 被墙或限流后,找**可达**的等价接口。
只读探测:发 GET、打印状态码与响应前若干字节;不写任何仓库文件。

出网边界(与仓库口径一致):只允许 http/https;主机必须在下面的白名单里;解析结果必须落在公网网段
(显式网段表,不用 is_private 一类属性 —— 覆盖范围随 Python 版本变);不跟随跳转。

用法: python3 deploy/diagnostics/probe-alternatives.py [ths|em|other ...]
不带参数时跑内置的全部候选。
"""
from __future__ import annotations

import ipaddress
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36"
D = "20261014"

#: 只许探测这几家(候选清单里出现的主机;新增候选要同时加到这里)
ALLOWED_HOSTS = frozenset({
    "data.10jqka.com.cn", "www.10jqka.com.cn",
    "datacenter-web.eastmoney.com", "datacenter.eastmoney.com",
    "proxy.finance.qq.com", "vip.stock.finance.sina.com.cn",
})

_V4_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
    "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"))
_V6_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "::/128", "::1/128", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32", "2002::/16",
    "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8"))
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_V4_COMPAT = ipaddress.ip_network("::/96")

THS = [
    ("同花顺 涨停池", f"https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=3&field=199112,10,9001,330329&filter=HS,GEM2STAR&order_field=330324&order_type=0&date={D}"),
    ("同花顺 跌停池", f"https://data.10jqka.com.cn/dataapi/limit_up/limit_down_pool?page=1&limit=3&filter=HS,GEM2STAR&order_field=199112&order_type=1&date={D}"),
    ("同花顺 连板梯队", f"https://data.10jqka.com.cn/dataapi/limit_up/continuous_limit_up?filter=HS,GEM2STAR&date={D}"),
    ("同花顺 板块涨停", f"https://data.10jqka.com.cn/dataapi/limit_up/block_top?date={D}"),
    ("同花顺 涨跌家数", "https://data.10jqka.com.cn/dataapi/market/updown"),
]
EM = [
    ("dc 涨停统计", "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_LIMIT_UP_STAT&columns=ALL&pageSize=2"),
    ("dc 板块资金流", "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_BOARD_FUND_FLOW&columns=ALL&pageSize=2"),
    ("dc 市场资金流", "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_MARKET_FUND_FLOW&columns=ALL&pageSize=2"),
    ("dc 涨停板", "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_ZT_POOL&columns=ALL&pageSize=2"),
]
OTHER = [
    ("腾讯排行 price", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=hs&sort_type=price&direct=down&offset=0&count=3&market=sh"),
    ("腾讯排行 direct=1", "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=hs&sort_type=price&direct=1&offset=0&count=3"),
    ("新浪涨停池", "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=1&num=3&sort=changepercent&asc=0&node=hs_a"),
]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """跳转一律不跟随:探测请求不能被 302 带到别处。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def _forbidden_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip.version == 6:
        assert isinstance(ip, ipaddress.IPv6Address)
        if ip.ipv4_mapped is not None:
            return _forbidden_ip(ip.ipv4_mapped)
        if ip in _NAT64:
            return _forbidden_ip(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
        if ip in _V4_COMPAT:
            return True
        return any(ip in n for n in _V6_BLOCKED)
    return any(ip in n for n in _V4_BLOCKED)


def guard(url: str) -> None:
    """发请求前的边界:协议 + 主机白名单 + 解析结果必须是公网地址。"""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise ValueError(f"只允许 http/https:{parts.scheme or '(空)'}")
    host = parts.hostname or ""
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"主机不在白名单:{host or '(空)'}")
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as e:
        raise ValueError(f"无法解析 {host}:{e}") from e
    for *_rest, sockaddr in infos:
        ip = ipaddress.ip_address(sockaddr[0])
        if _forbidden_ip(ip):
            raise ValueError(f"拒绝连接非公网地址:{host} → {ip}")


def fetch(label: str, url: str, cookie: str | None = None) -> None:
    try:
        guard(url)
    except ValueError as e:
        print(f"{label:18s} 拒绝: {e}")
        return
    parts = urllib.parse.urlsplit(url)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": f"{parts.scheme}://{parts.netloc}/",
                                               **({"Cookie": cookie} if cookie else {})})
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=10) as resp:
            body = resp.read()
        head = body[:140].decode("utf-8", "replace").replace("\n", " ")
        print(f"{label:18s} code={resp.status} size={len(body):6d} | {head}")
    except urllib.error.HTTPError as e:
        body = e.read()[:140].decode("utf-8", "replace").replace("\n", " ")
        print(f"{label:18s} HTTP {e.code} | {body}")
    except Exception as e:  # noqa: BLE001
        print(f"{label:18s} 失败: {type(e).__name__} {str(e)[:60]}")


def main() -> int:
    keys = sys.argv[1:]
    groups = {"ths": THS, "em": EM, "other": OTHER}
    selected = {k: v for k, v in groups.items() if not keys or k in keys}
    cookie = None
    try:
        home = "https://www.10jqka.com.cn/"
        guard(home)
        req = urllib.request.Request(home, headers={"User-Agent": UA})
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=10) as resp:
            raw = resp.headers.get_all("Set-Cookie") or []
        cookie = "; ".join(c.split(";")[0] for c in raw) or None
        print(f"[cookie] {'拿到 ' + str(len(raw)) + ' 个' if cookie else '没有'}")
    except Exception as e:  # noqa: BLE001
        print(f"[cookie] 取不到({type(e).__name__}),按无 cookie 探")
    for name, items in selected.items():
        print(f"\n=== {name} ===")
        for label, url in items:
            fetch(label, url, cookie)
    return 0


if __name__ == "__main__":
    sys.exit(main())
