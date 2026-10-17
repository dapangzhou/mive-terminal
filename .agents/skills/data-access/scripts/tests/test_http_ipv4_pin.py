"""双栈主机的 IPv6 入口坏掉(连上了、一个字节都不回)时的降级:IPv4 钉住 + 空响应重试一次。全程不联网。

背景(2026-10-16 实测):`www.szse.cn` 有 AAAA 记录,走 IPv6 在 TLS 之后直接关连接;同日走 IPv4 正常 200。
urllib3 只在**连接失败**时才换下一个地址试,"连上了但没有响应"不会退回 IPv4 ⇒ 深市逐日成交额
(交易所官方口径,本部署唯一的历史成交额来源)从 2026-09-18 起整段取不到,页面「两市成交额」卡在 09-17。

🔴 更要紧的一条:钉 IPv4 **必须先确认本机连得上** —— 地址族可用性因机器而异,而且方向相反
(上海:IPv4 通、IPv6 空响应;首尔:IPv4 是黑洞、IPv6 快速失败)。首尔无条件钉 IPv4 的实测后果是
深交所官方月历 2.2 秒 → 17.5 秒,越过复盘页上下文探针的 15 秒上限 ⇒ 整页「拿不到交易日历」。
所以这里的测试分成两半:① 探通了才钉、② 空响应只在真钉住时才重试。
"""
from __future__ import annotations

import socket
import sys
from http.client import RemoteDisconnected
from pathlib import Path
from types import SimpleNamespace

import pytest
import requests
from urllib3.exceptions import ProtocolError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import common  # noqa: E402
from sources import _http  # noqa: E402


@pytest.fixture
def pin_state():
    """用完还原钉住状态 —— 候选表与探测结论都是进程级状态,不还原会污染别的测试。"""
    with common._ipv4_probe_lock:  # noqa: SLF001 - 测试直接读私有状态
        before = (set(common._IPV4_PREFER_HOSTS), dict(common._ipv4_probe_memo))
    yield
    with common._ipv4_probe_lock:  # noqa: SLF001
        common._IPV4_PREFER_HOSTS.clear()
        common._IPV4_PREFER_HOSTS.update(before[0])
        common._ipv4_probe_memo.clear()
        common._ipv4_probe_memo.update(before[1])


def _install_probe(monkeypatch, ok: bool):
    """假装本机到该主机的 IPv4 通(ok=True)或不通(ok=False),并记下探测过哪些主机。"""
    probed: list[str] = []

    def fake(host: str) -> bool:
        probed.append(host)
        return ok

    monkeypatch.setattr(common, "_probe_ipv4", fake)
    with common._ipv4_probe_lock:  # noqa: SLF001
        common._ipv4_probe_memo.clear()
    return probed


def _fake_resolver(monkeypatch, v4=("203.0.113.9",), v6=("2001:db8::9",)):
    """替掉真正的 DNS 调用:按 family 回 v4 / v6 记录,并记下每次 (host, family)。"""
    calls: list[tuple] = []

    def fake(host, port, family=0, type=0, proto=0, flags=0):
        calls.append((host, family))
        if family == socket.AF_INET:
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (v4[0], port or 0))] if v4 else []
        if family == socket.AF_INET6:
            return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", (v6[0], port or 0))] if v6 else []
        # 未指定地址族:按实测的顺序回,IPv6 在前(这正是踩坑的前提)
        out = [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", (v6[0], port or 0))] if v6 else []
        if v4:
            out.append((socket.AF_INET, socket.SOCK_STREAM, 6, "", (v4[0], port or 0)))
        return out

    monkeypatch.setattr(common, "_getaddrinfo_orig", fake)  # noqa: SLF001 - 只在测试里换解析器
    return calls


def _empty_reply_error() -> requests.exceptions.ConnectionError:
    """requests 里"连上了但空响应"的原样形态(cause 链与线上一致)。"""
    return requests.exceptions.ConnectionError(ProtocolError("Connection aborted.", RemoteDisconnected("Remote end closed connection without response")))


def _install_session(monkeypatch, responses):
    calls: list[str] = []

    class FakeSession:
        def get(self, url, **kw):
            calls.append(url)
            item = responses[min(len(calls), len(responses)) - 1]
            if isinstance(item, Exception):
                raise item
            return SimpleNamespace(content=b'{"ok":1}', headers={"Content-Type": "application/json"}, url=url)

    monkeypatch.setattr(_http, "_session", lambda *a: FakeSession())
    return calls


# ---------- 解析层:探通了才按 IPv4 解析 ----------
def test_pinned_suffix_resolves_ipv4_only_when_ipv4_reachable(monkeypatch, pin_state):
    probed = _install_probe(monkeypatch, ok=True)
    calls = _fake_resolver(monkeypatch)
    infos = socket.getaddrinfo("www.szse.cn", 443)
    assert [i[0] for i in infos] == [socket.AF_INET], "探通了就该只回 IPv4 地址"
    assert calls[-1] == ("www.szse.cn", socket.AF_INET), "应该按 AF_INET 去问解析器"
    assert probed.count("www.szse.cn") == 1, "结论按主机记忆:同一次取数里只探一次"
    assert common._prefers_ipv4("fund.szse.cn"), "候选表按后缀命中:同域子域一起算"  # noqa: SLF001


def test_prefer_list_without_reachable_ipv4_stays_dual_stack(monkeypatch, pin_state):
    """首尔那条路:候选表里有、但本机 IPv4 是黑洞 ⇒ 必须保持原样(IPv6 优先),不能把整段拖慢。"""
    _install_probe(monkeypatch, ok=False)
    calls = _fake_resolver(monkeypatch)
    infos = socket.getaddrinfo("www.szse.cn", 443)
    assert [i[0] for i in infos] == [socket.AF_INET6, socket.AF_INET], "没探通就不许改地址族顺序"
    assert calls[-1] == ("www.szse.cn", 0), "地址族原样传给解析器"


def test_unpinned_host_and_explicit_ipv6_untouched(monkeypatch, pin_state):
    _install_probe(monkeypatch, ok=True)
    calls = _fake_resolver(monkeypatch)
    socket.getaddrinfo("www.example.com", 443)
    assert calls[-1] == ("www.example.com", 0), "候选表外的主机完全不碰"
    socket.getaddrinfo("www.szse.cn", 443, socket.AF_INET6)
    assert calls[-1] == ("www.szse.cn", socket.AF_INET6), "调用方显式要 IPv6 时尊重它"


# ---------- 请求层:空响应 → 钉住(要探通)→ 重试一次 ----------
def test_empty_reply_pins_host_and_retries_once(monkeypatch, pin_state):
    _install_probe(monkeypatch, ok=True)
    _fake_resolver(monkeypatch)
    calls = _install_session(monkeypatch, [_empty_reply_error(), SimpleNamespace()])
    r = _http.http_get("https://data.example.com/x")
    assert r.content == b'{"ok":1}', "第二次要真的重试出结果"
    assert len(calls) == 2, "只重试一次"
    assert common.ipv4_pinned("data.example.com"), "重试前必须先把主机钉住,否则重试还是走同一条坏 IPv6"


def test_empty_reply_without_reachable_ipv4_is_not_retried(monkeypatch, pin_state):
    """空响应但本机 IPv4 不通(首尔对深交所):重试只会白等一个超时,该原样抛出去。"""
    _install_probe(monkeypatch, ok=False)
    _fake_resolver(monkeypatch)
    calls = _install_session(monkeypatch, [_empty_reply_error()])
    with pytest.raises(requests.exceptions.ConnectionError):
        _http.http_get("https://data.example.com/x")
    assert len(calls) == 1
    assert not common.ipv4_pinned("data.example.com")


def test_host_without_a_record_is_not_pinned(monkeypatch, pin_state):
    _install_probe(monkeypatch, ok=False)   # 只有 IPv6 的主机:探测必然不通
    _fake_resolver(monkeypatch, v4=())
    calls = _install_session(monkeypatch, [_empty_reply_error()])
    with pytest.raises(requests.exceptions.ConnectionError):
        _http.http_get("https://v6only.example.com/x")
    assert len(calls) == 1
    assert not common.ipv4_pinned("v6only.example.com"), "照原样失败,不能把它整条废掉"


def test_connect_level_failure_is_not_retried(monkeypatch, pin_state):
    _install_probe(monkeypatch, ok=True)
    _fake_resolver(monkeypatch)
    refused = requests.exceptions.ConnectionError(ConnectionRefusedError(61, "Connection refused"))
    calls = _install_session(monkeypatch, [refused])
    with pytest.raises(requests.exceptions.ConnectionError):
        _http.http_get("https://data.example.com/x")
    assert len(calls) == 1, "连接级失败由 urllib3 自己逐个地址试过,不该再拿 IPv4 白试一次"
    assert not common.ipv4_pinned("data.example.com")


def test_already_pinned_host_does_not_retry(monkeypatch, pin_state):
    _install_probe(monkeypatch, ok=True)
    _fake_resolver(monkeypatch)
    assert common.pin_ipv4_host("data.example.com"), "先钉住(探测通过)"
    calls = _install_session(monkeypatch, [_empty_reply_error()])
    with pytest.raises(requests.exceptions.ConnectionError):
        _http.http_get("https://data.example.com/x")
    assert len(calls) == 1, "已在钉住状态还失败 = 不是地址族的问题,别重试"


# ---------- 判据本身 ----------
@pytest.mark.parametrize("exc,expected", [
    (_empty_reply_error(), True),
    (requests.exceptions.ConnectionError(RemoteDisconnected("Remote end closed connection without response")), True),
    (requests.exceptions.ConnectionError(ProtocolError("Connection aborted.", ConnectionResetError(104, "Connection reset by peer"))), True),
    (requests.exceptions.ConnectionError(ConnectionRefusedError(61, "Connection refused")), False),
    (requests.exceptions.ConnectionError("Tunnel connection failed: 502 Bad Gateway"), False),
    (requests.exceptions.Timeout("Read timed out"), False),
])
def test_empty_reply_classification(exc, expected):
    assert _http._empty_reply(exc) is expected  # noqa: SLF001 - 判据就是这个函数
