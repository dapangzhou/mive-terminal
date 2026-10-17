#!/usr/bin/env python3
"""
给 mive.top 添加 AAAA 记录（IPv6）。

凭据只从**环境变量**读，不写进文件、不打印、不落日志（与仓库其余部分同一口径）：
  方式 A（推荐，DNSPod 控制台 30 秒生成）：
    export DNSPOD_TOKEN='<ID>,<Token>'      # https://console.dnspod.cn/account/token
  方式 B（腾讯云 API 密钥，需有 DNSPod 权限）：
    export TENCENTCLOUD_SECRET_ID='...' TENCENTCLOUD_SECRET_KEY='...'

用法：
  python3 deploy/dns/add-aaaa-record.py --check          # 只验证凭据与域名可见性（只读）
  python3 deploy/dns/add-aaaa-record.py                  # 添加 @ 的 AAAA 记录
  python3 deploy/dns/add-aaaa-record.py --sub www        # 添加 www 的 AAAA 记录
  python3 deploy/dns/add-aaaa-record.py --list           # 列出现有记录（只读）
"""
import argparse
import hashlib
import hmac
import ipaddress
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

DOMAIN = "mive.top"
IPV6 = "240d:c000:f05f:8b00:a032:c76c:a42c:0"
TTL = 600
LINE = "默认"
UA = "vibe-research-deploy/1.0.0 (dns-setup)"

# 只允许请求这两个官方接口;地址写死在这里,调用方不能传任意 URL(SSRF 边界)
ALLOWED_HOSTS = frozenset({"dnsapi.cn", "dnspod.tencentcloudapi.com"})

#: 不是公网的网段。🔴 **显式列出**,不用 `is_private` 一类属性:那些属性的覆盖面随 Python 版本变,
#: 各版本漏的地方不一样(写法与判据对齐 .agents/skills/data-access/scripts/core/cdp.py)。
_V4_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
    "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"))
#: 6to4(2002::/16)与 IETF 协议段(含 Teredo)整段拒:它们能把任意 IPv4 包进来
_V6_BLOCKED = tuple(ipaddress.ip_network(n) for n in (
    "::/128", "::1/128", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32", "2002::/16",
    "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8"))
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_V4_COMPAT = ipaddress.ip_network("::/96")


def is_forbidden_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip.version == 6:
        assert isinstance(ip, ipaddress.IPv6Address)
        if ip.ipv4_mapped is not None:            # ::ffff:a.b.c.d 按里面那个 IPv4 判
            return is_forbidden_ip(ip.ipv4_mapped)
        if ip in _NAT64:
            return is_forbidden_ip(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
        if ip in _V4_COMPAT:                      # 已废弃的 ::a.b.c.d,整段拒
            return True
        return any(ip in n for n in _V6_BLOCKED)
    return any(ip in n for n in _V4_BLOCKED)


def assert_safe_target(url: str) -> None:
    """发请求前的边界校验:https、主机白名单、解析结果必须是公网地址、不跟随跳转。"""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https":
        raise SystemExit(f"只允许 https 请求,收到:{parts.scheme or '(空)'}")
    host = parts.hostname or ""
    if host not in ALLOWED_HOSTS:
        raise SystemExit(f"主机不在白名单:{host or '(空)'}")
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as e:
        raise SystemExit(f"无法解析 {host}:{e}")
    for *_rest, sockaddr in infos:
        ip = ipaddress.ip_address(sockaddr[0])
        if is_forbidden_ip(ip):
            raise SystemExit(f"拒绝连接非公网地址:{host} → {ip}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """跳转一律不跟随:带上签名 / token 的请求不能被 302 带到别的地址。"""
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def http_post(url: str, body: bytes, headers: dict[str, str]) -> dict:
    assert_safe_target(url)
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:  # 4xx/5xx 也带 JSON 错误体
        raw = e.read().decode("utf-8", "replace")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            raise SystemExit(f"HTTP {e.code}: {raw[:300]}")


# ---------- 方式 A：DNSPod 经典 API（login_token） ----------

def dnspod_call(action: str, token: str, extra: dict[str, str]) -> dict:
    form = {"login_token": token, "format": "json", "lang": "cn", **extra}
    body = urllib.parse.urlencode(form, encoding="utf-8").encode("utf-8")
    doc = http_post(f"https://dnsapi.cn/{action}", body,
                    {"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded"})
    code = str(doc.get("status", {}).get("code", ""))
    if code != "1":
        raise SystemExit(f"DNSPod API 失败 [{action}] code={code}: {doc.get('status', {}).get('message')}")
    return doc


# ---------- 方式 B：腾讯云 API v3（TC3-HMAC-SHA256），dnspod 服务 ----------

def tc3_call(action: str, secret_id: str, secret_key: str, payload: dict) -> dict:
    service, host, version = "dnspod", "dnspod.tencentcloudapi.com", "2021-03-23"
    ts = int(time.time())
    date = time.strftime("%Y-%m-%d", time.gmtime(ts))
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    canonical = "\n".join(["POST", "/", "", "content-type:application/json; charset=utf-8", f"host:{host}", "", "content-type;host",
                           hashlib.sha256(body).hexdigest()])
    scope = f"{date}/{service}/tc3_request"
    to_sign = "\n".join(["TC3-HMAC-SHA256", str(ts), scope, hashlib.sha256(canonical.encode()).hexdigest()])

    def sign(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode(), hashlib.sha256).digest()

    k = sign(sign(sign(f"TC3{secret_key}".encode(), date), service), "tc3_request")
    sig = hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()
    auth = (f"TC3-HMAC-SHA256 Credential={secret_id}/{scope}, "
            f"SignedHeaders=content-type;host, Signature={sig}")
    doc = http_post(f"https://{host}/", body, {
        "Authorization": auth, "Content-Type": "application/json; charset=utf-8",
        "Host": host, "X-TC-Action": action, "X-TC-Version": version, "X-TC-Timestamp": str(ts),
    })
    if "Response" in doc and "Error" in doc["Response"]:
        err = doc["Response"]["Error"]
        raise SystemExit(f"腾讯云 API 失败 [{action}] {err.get('Code')}: {err.get('Message')}")
    return doc.get("Response", {})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只验证凭据与域名（只读）")
    ap.add_argument("--list", action="store_true", help="列出现有记录（只读）")
    ap.add_argument("--sub", default="@", help="主机记录，默认 @（mive.top 本身）")
    ap.add_argument("--value", default=IPV6, help=f"记录值，默认 {IPV6}")
    args = ap.parse_args()

    token = os.environ.get("DNSPOD_TOKEN", "").strip()
    sid = os.environ.get("TENCENTCLOUD_SECRET_ID", "").strip()
    skey = os.environ.get("TENCENTCLOUD_SECRET_KEY", "").strip()
    if not token and not (sid and skey):
        raise SystemExit("缺少凭据：请设置 DNSPOD_TOKEN（ID,Token）或 TENCENTCLOUD_SECRET_ID/SECRET_KEY")

    if token:
        if args.check:
            d = dnspod_call("Domain.List", token, {})
            names = [x.get("name") for x in d.get("domains", [])]
            print(f"凭据可用；账号下域名 {len(names)} 个，包含 mive.top: {'mive.top' in names}")
            return 0
        if args.list:
            d = dnspod_call("Record.List", token, {"domain": DOMAIN})
            for r in d.get("records", []):
                print(f"{r.get('name')}\t{r.get('type')}\t{r.get('value')}\t{r.get('line')}")
            return 0
        d = dnspod_call("Record.Create", token, {
            "domain": DOMAIN, "sub_domain": args.sub, "record_type": "AAAA",
            "record_line": LINE, "value": args.value, "ttl": str(TTL),
        })
        rec = d.get("record", {})
        print(f"已创建: {rec.get('name')}.{DOMAIN} AAAA {rec.get('value')} (id={rec.get('id')}, ttl={rec.get('ttl')})")
        return 0

    if args.check:
        r = tc3_call("DescribeDomainList", sid, skey, {})
        names = [x.get("Name") for x in r.get("DomainList", [])]
        print(f"凭据可用；账号下域名 {len(names)} 个，包含 mive.top: {'mive.top' in names}")
        return 0
    if args.list:
        r = tc3_call("DescribeRecordList", sid, skey, {"Domain": DOMAIN})
        for rec in r.get("RecordList", []):
            print(f"{rec.get('Name')}\t{rec.get('Type')}\t{rec.get('Value')}\t{rec.get('Line')}")
        return 0
    r = tc3_call("CreateRecord", sid, skey, {
        "Domain": DOMAIN, "SubDomain": args.sub, "RecordType": "AAAA",
        "RecordLine": LINE, "Value": args.value, "TTL": TTL,
    })
    print(f"已创建: {args.sub}.{DOMAIN} AAAA {args.value} (id={r.get('RecordId')}, ttl={TTL})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
