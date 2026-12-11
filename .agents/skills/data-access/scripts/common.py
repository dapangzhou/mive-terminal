"""data-access 公共模块:代码归一化 / 市场判定 / 东财限流(跨进程文件锁)/ evidence 构造 / 原子落盘 / 统一输出。

所有取数脚本共享本模块。设计原则(对应 研究宪法 §1 §4 §5):
- 失败出声:任何端点失败都记录到 errors,不伪造值;主源失败走备源并标注;关键字段缺失 = partial,不是 ok。
- 每条证据带齐契约字段:id/symbol/market/field/value/unit/currency/period/as_of/source/endpoint/fetched_at/adjustment/raw_ref。
- 原始响应原样落盘(raw/),文件名唯一(微秒 + pid + 随机)且排他创建(O_EXCL),绝不覆盖;SDK 拼装的中间产物以 extracted_ 前缀标明,不冒充原始响应。
- 原子写入:临时文件 → fsync → 替换。
- 东财请求跨进程串行(文件锁覆盖整个请求生命周期 + 持久化上次请求时间,任一时刻最多一个在途),403 不重试。
退出码:0 = ok(主源成功且关键字段齐)/ 2 = partial(走了备源 / 关键字段缺失 / 僵尸报价)/ 3 = failed(关键数据全部失败或输入非法)。
"""
from __future__ import annotations

import argparse
import errno
import hashlib
import json
import os
import random
import re
import secrets
import socket
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone, timedelta
from typing import Any, Optional

from core.stdio_utf8 import force_utf8_stdio

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
TZ_SH = timezone(timedelta(hours=8))
EM_MIN_INTERVAL = 1.0  # 东财两次请求最小间隔(秒),跨进程生效
EM_LOCK_PATH = os.path.join(tempfile.gettempdir(), "vibe-research-agent-eastmoney.lock")

_TICKER_RE = re.compile(r"^(?:(sh|sz|bj)(\d{6})|(\d{6})(?:\.(sh|sz|bj))?)$", re.IGNORECASE)

# ---------------- 双栈主机的 IPv4 钉住(IPv6 入口坏掉时不让整段取数跟着废掉) ----------------
# 背景(2026-10-16):`www.szse.cn` 有 AAAA 记录,但它的 IPv6 入口在 TLS 之后直接关连接 —— 一个字节都不回,
# 走 IPv4 正常 200。urllib / urllib3 只在**连接失败**时才换下一个地址试,"连上了、但没有响应"不会退回 IPv4
# ⇒ 深市逐日成交额(交易所官方口径,本部署唯一的历史成交额来源)从 2026-09-18 起整段取不到,
# 页面「两市成交额」卡在 09-17。对策:把地址族钉到 IPv4,装在 socket 层,requests / urllib 一起覆盖。
#
# 🔴 钉之前**必须探测**这台机器到该主机 IPv4 是否真的连得上 —— 地址族的可用性因机器而异,方向还相反:
#    上海:IPv4 0.15 秒可用、IPv6 空响应(所以要钉);
#    首尔:IPv4 是**黑洞**(连上要 8 秒超时)、IPv6 反而是**快速失败**(RemoteDisconnected)。
#    首尔无条件钉 IPv4 的实测后果:深交所官方月历 2.2 秒 → 17.5 秒,越过复盘页上下文探针的 15 秒上限,
#    整页「拿不到交易日历」、吃上下文的块全灭 —— 比原来的问题更糟。所以"表里有"只是**候选**,
#    真要钉还得本机探通(结论按进程记忆;取数器每次取数是新进程,天然会重新探)。
_IPV4_PREFER_HOSTS: set[str] = {"szse.cn"}
_IPV4_PROBE_TIMEOUT = 1.5      # 秒:探测一次 TCP 连接的上限(黑洞才会用满,正常的 0.2 秒内就回)
_IPV4_PROBE_PORT = 443
_ipv4_probe_memo: dict[str, bool] = {}
_ipv4_probe_lock = threading.Lock()
_getaddrinfo_orig = socket.getaddrinfo


def _prefers_ipv4(host: str) -> bool:
    """主机是否在 IPv4 候选表里(后缀匹配:`www.szse.cn` 命中 `szse.cn`)。只是候选,见 ipv4_pinned。"""
    h = str(host or "").lower().rstrip(".")
    if not h:
        return False
    with _ipv4_probe_lock:
        cands = tuple(_IPV4_PREFER_HOSTS)
    return any(h == p or h.endswith("." + p) for p in cands)


def _probe_ipv4(host: str) -> bool:
    """本机到该主机的 IPv4 是否真的连得上:取 A 记录、真连一次(1.5 秒上限)。结论按主机记忆。

    解析用未包装的 `_getaddrinfo_orig`、连 socket 也直接走 `socket.socket`(不经 create_connection):
    探测是在持有钉住锁时做的,这里再回一次包装过的 getaddrinfo 就会自己锁死自己。
    """
    try:
        infos = _getaddrinfo_orig(host, _IPV4_PROBE_PORT, socket.AF_INET, socket.SOCK_STREAM)
    except OSError:
        return False
    for info in infos[:2]:                      # 多 A 记录:最多试两条,别把探测拖长
        sock = socket.socket(info[0], socket.SOCK_STREAM)
        sock.settimeout(_IPV4_PROBE_TIMEOUT)
        try:
            sock.connect(info[4])
            return True
        except OSError:
            continue
        finally:
            sock.close()
    return False


def ipv4_pinned(host: str) -> bool:
    """该主机此刻是否按 IPv4 解析:在候选表里 **且本机探测连得上**。探测结论按进程缓存一次。"""
    h = str(host or "").lower().rstrip(".")
    if not h or not _prefers_ipv4(h):
        return False
    with _ipv4_probe_lock:                      # 并发取数会一起进来:锁内二次确认,只探一次
        memo = _ipv4_probe_memo.get(h)
        if memo is None:
            memo = _probe_ipv4(h)
            _ipv4_probe_memo[h] = memo
        return memo


def pin_ipv4_host(host: str) -> bool:
    """把主机加进候选表并要求重探(供 `_http` 在「空响应」后调用)。返回**此刻**是否真的钉住了。

    没探通(本机 IPv4 不通)返回 False —— 那时重试也没有意义,调用方应原样抛出。
    """
    h = str(host or "").lower().rstrip(".")
    if not h:
        return False
    with _ipv4_probe_lock:
        if h in _IPV4_PREFER_HOSTS and _ipv4_probe_memo.get(h):
            return False                        # 已经在钉了:这次失败不是地址族的锅
        _IPV4_PREFER_HOSTS.add(h)
        _ipv4_probe_memo.pop(h, None)
    return ipv4_pinned(h)


def _getaddrinfo_pinned(host, port, family=0, type=0, proto=0, flags=0):
    """socket.getaddrinfo 包装:钉住的主机在**未指定地址族**时按 IPv4 解析;显式 AF_INET6 照旧尊重。"""
    if family in (0, socket.AF_UNSPEC) and isinstance(host, str) and ipv4_pinned(host):
        family = socket.AF_INET
    return _getaddrinfo_orig(host, port, family, type, proto, flags)


def install_ipv4_pin() -> None:
    """装上包装(幂等)。导入本模块即自动安装 —— 装配点必须早于任何请求,否则第一次请求仍会走坏掉的 IPv6。"""
    if socket.getaddrinfo is not _getaddrinfo_pinned:
        socket.getaddrinfo = _getaddrinfo_pinned


install_ipv4_pin()


def now_iso() -> str:
    return datetime.now(TZ_SH).isoformat(timespec="seconds")


def today_str() -> str:
    return datetime.now(TZ_SH).strftime("%Y-%m-%d")


def natural_market(digits: str) -> str:
    """6 位码自然归属(小写 sh/sz/bj)。000xxx 按深市个股(沪市 000 段只有指数,个股接口不服务)。"""
    if digits.startswith("92") or digits[:2] in ("43", "83", "87"):
        return "bj"
    if digits[0] in ("5", "6", "9"):
        return "sh"
    return "sz"


def norm_ticker(code: str, stock_only: bool = True) -> tuple[str, str]:
    """任意写法 → (纯 6 位, 市场 SH|SZ|BJ)。解析失败抛 ValueError,绝不猜。
    stock_only=True(本 skill 全部脚本默认):拒绝显式指数写法(SH000xxx)与矛盾写法(BJ000xxx、SZ600xxx)。"""
    raw = str(code).strip()
    m = _TICKER_RE.match(raw)
    if not m:
        raise ValueError(f"无法解析股票代码 {code!r};支持 600519 / SH600519 / 600519.SH(前后缀二选一)")
    digits = m.group(2) or m.group(3)
    explicit = (m.group(1) or m.group(4) or "").lower()
    nat = natural_market(digits)
    if explicit:
        if digits.startswith("000"):
            if explicit == "bj":
                raise ValueError(f"{code!r} 市场标识与号段矛盾:000xxx 不属北交所")
            if explicit == "sh" and stock_only:
                raise ValueError(f"{code!r} 指向沪市指数而非个股(沪市无 000xxx 个股),本接口只服务个股;深市个股请传 sz{digits}")
        elif explicit != nat:
            raise ValueError(f"{code!r} 市场标识与号段矛盾:{digits} 属 {nat} 市")
    market = explicit or nat
    return digits, market.upper()


def tencent_code(digits: str, market: str) -> str:
    return market.lower() + digits


def em_secid(digits: str, market: str) -> str:
    return ("1." if market == "SH" else "0.") + digits


def bs_code(digits: str, market: str) -> str:
    if market == "BJ":
        raise ValueError("baostock 不支持北交所代码")
    return market.lower() + "." + digits


def bs_paging_error(rs) -> Optional[str]:
    """baostock 读完 `while rs.next()` 之后调:没读完整就返回原因,读完整返回 None。

    SDK 每页 2000 行(BAOSTOCK_PER_PAGE_COUNT),翻页失败有两种都不抛异常、next() 只返回 False:
    ① 服务端回错(如别的会话把登录挤掉「用户未登录」):只改 error_code;
    ② 取下一页时网络异常:SDK 的 send_msg 打印后返回 None,error_code 还是 "0",rs.data 停在上一页的满页。
       正常读完时最后一页不满,或者下一页回空、rs.data 变成 [] —— 读完还是满页 ⇒ 下一页没取到。
    """
    if rs.error_code != "0":
        return f"{rs.error_code} {rs.error_msg}"
    try:
        from baostock.common.contants import BAOSTOCK_PER_PAGE_COUNT as page
    except ImportError:
        page = 2000
    data = getattr(rs, "data", None)
    if isinstance(data, list) and data and len(data) == page:
        return "下一页没有回应(网络异常,SDK 没有报错)"
    return None


# ---------------- 东财限流(跨进程) ----------------
_em_sessions: dict = {}
# 🔴 主机取舍按**实测网络可达性**定(2026-10-14 海外服务器):
#    `push2.eastmoney.com` / `push2delay.eastmoney.com` 解析到的 IPv4(华为云/阿里云)整段 TCP 不通,
#    留在链里只会在每次失败时白等一个 15 秒连接超时(×两轮 trust_env),故只保留下面的编号主机。
#    编号主机是东财自己网页在用的 GSLB 入口,有 AAAA(移动/电信 IPv6),海外可达(Mac/大陆同样可用);
#    requests 的解析顺序把 IPv6 排在前面,直连即可。⚠️ 东财对列表类接口有 WAF 限流:密集请求会被
#    连接重置,恢复需要等待 —— 这也是 `_em_serial` 串行 + `EM_MIN_INTERVAL` 必须保留的原因。
EM_PUSH2_HOSTS = ("1.push2.eastmoney.com", "82.push2.eastmoney.com")
EM_PUSH2HIS_HOSTS = ("1.push2his.eastmoney.com", "82.push2his.eastmoney.com")


def _em_session(trust_env: bool):
    import requests  # 延迟导入,纯 urllib 脚本不依赖 requests

    if trust_env not in _em_sessions:
        s = requests.Session()
        s.trust_env = trust_env
        s.headers.update({"User-Agent": UA, "Referer": "https://quote.eastmoney.com/"})
        _em_sessions[trust_env] = s
    return _em_sessions[trust_env]


def _lock_em_file(lf) -> None:
    """Block until the one-byte EastMoney lock is held on this platform."""
    # 🔴 拿到锁之前不许往文件里写任何东西。Windows 的字节锁是强制的:别的进程锁着第 0 字节时,
    #    往那里写会直接 PermissionError。原来空文件时先补写一个 "0" 再上锁,两个进程同时起跑
    #    (或别人在锁里刚 truncate、还没写回时间戳)就会撞上,这一路取数报错(CI Windows 偶发)。
    #    Windows 允许锁文件末尾之外的字节,空文件直接锁第 0 字节即可;空内容在读时间戳时按 0 处理。
    lf.seek(0)
    if sys.platform != "win32":
        fcntl.flock(lf, fcntl.LOCK_EX)
    else:
        # msvcrt.locking locks from the current file position. LK_LOCK retries for
        # roughly ten seconds, so repeat only the documented lock-contention errors
        # to preserve the POSIX blocking semantics for requests that take longer.
        while True:
            try:
                msvcrt.locking(lf.fileno(), msvcrt.LK_LOCK, 1)
                return
            except OSError as exc:
                deadlock = getattr(errno, "EDEADLOCK", errno.EDEADLK)
                if exc.errno not in {errno.EACCES, errno.EDEADLK, deadlock}:
                    raise


def _unlock_em_file(lf) -> None:
    lf.seek(0)
    if sys.platform == "win32":
        msvcrt.locking(lf.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        fcntl.flock(lf, fcntl.LOCK_UN)


def _em_serial(fn):
    """跨进程**串行**执行一次东财请求:文件锁覆盖"等间隔 → 发请求 → 收响应 → 写时间戳"全程,
    并行启动的多个脚本在锁上排队,任一时刻最多一个东财请求在途(手册铁律:绝不对东财并发)。"""
    with open(EM_LOCK_PATH, "a+") as lf:
        _lock_em_file(lf)
        try:
            lf.seek(0)
            try:
                last = float(lf.read().strip() or 0)
            except ValueError:
                last = 0.0
            wait = EM_MIN_INTERVAL - (time.time() - last)
            if wait > 0:
                time.sleep(wait + random.uniform(0.1, 0.5))
            try:
                return fn()
            finally:
                lf.seek(0)
                lf.truncate()
                lf.write(str(time.time()))
                lf.flush()
        finally:
            _unlock_em_file(lf)


def em_get(url: str, params: Optional[dict] = None, headers: Optional[dict] = None, timeout: int = 15):
    """东财统一入口:跨进程串行(锁覆盖整个请求)+ 会话复用 + UA/Referer;403 不重试。
    先按系统代理设置请求,遇连接类错误再直连重试一次(东财单域经代理常断连);每次重试同样排队。"""
    import requests

    try:
        return _em_serial(lambda: _em_session(True).get(url, params=params, headers=headers, timeout=timeout))
    except (requests.exceptions.ProxyError, requests.exceptions.ConnectionError):
        return _em_serial(lambda: _em_session(False).get(url, params=params, headers=headers, timeout=timeout))


def em_multi_host(hosts: tuple, path: str, params: Optional[dict] = None, timeout: int = 15):
    """按 hosts 顺序请求同一 path,返回 (response, host);全失败抛最后一个异常。"""
    last: Optional[Exception] = None
    for h in hosts:
        try:
            r = em_get(f"https://{h}{path}", params=params, timeout=timeout)
            if r.status_code == 200:
                return r, h
            last = RuntimeError(f"{h} HTTP {r.status_code}")
        except Exception as e:  # noqa: BLE001 — 轮询下一主机
            last = e
    raise last if last else RuntimeError("无可用东财主机")


# ---------------- 落盘 ----------------
def atomic_write(path: str, data: bytes) -> None:
    d = os.path.dirname(path) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def atomic_write_json(path: str, obj: Any) -> None:
    atomic_write(path, json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8"))


# 内容去重标记文件的名字:.dup-<sha256 十六进制>;内容是它指向的 raw 文件名
_RAW_DUP_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,200}$")


def _raw_dedup_lookup(out_dir: str, sha: str) -> Optional[str]:
    """按内容哈希找一份**已存在的同字节**存档(2026-10-24)。
    标记/文件名不合法/文件已被清理都当未命中,自愈;任何失败都退回"照常落盘"。
    🔴 存储的文件名只做白名单校验 + 目录列举成员判断,从不拼进磁盘路径 —— 索引被谁改了也造不出穿越。"""
    marker = os.path.join(out_dir, "raw", f".dup-{sha}")
    try:
        with open(marker, "r", encoding="utf-8") as f:
            name = f.read().strip()
    except (OSError, ValueError):
        return None
    if not _RAW_DUP_NAME_RE.match(name) or ".." in name or os.path.basename(name) != name:
        return None
    try:
        if name not in os.listdir(os.path.join(out_dir, "raw")):
            return None  # 被清理脚本删了:当未命中,重新落一份
    except OSError:
        return None
    return name


def _raw_dedup_remember(out_dir: str, sha: str, name: str) -> None:
    """记一条"这个内容存在哪份文件";失败静默(去重是优化,不是正确性依赖)。后写覆盖先写无害。"""
    marker = os.path.join(out_dir, "raw", f".dup-{sha}")
    try:
        atomic_write(marker, name.encode("utf-8"))
    except OSError:
        pass


def save_raw(out_dir: Optional[str], source: str, endpoint: str, content: bytes, ext: str = "txt",
             kind: str = "raw") -> dict:
    """落盘到 <out_dir>/raw/<kind>_<source>_<endpoint>_<微秒时间戳>_<pid>_<rand>.<ext>,文件名唯一、绝不覆盖。
    kind="raw" = 传输层原始响应;kind="extracted" = SDK / DataFrame 拼装的中间产物(不冒充原始响应)。
    返回 {raw_ref, sha256, kind}。out_dir 为空则只算 hash。

    内容去重(2026-10-24):同一 out_dir 内**字节完全相同**的响应只落一份,raw_ref 指向已有的那份
    (见 _raw_dedup_lookup)。高频轮询端点在数据没变的间隙会反复拿到一模一样的字节 —— 实测 raw 目录
    ~5.8GB/天里这类重复占大头。证据链不受影响:raw_ref 指向的文件就是本次响应的逐字节原文
    (sha256 相同),证据自身的 fetched_at 仍如实记本次取数时间;标记丢失/文件被清理则照常再落一份。"""
    sha = hashlib.sha256(content).hexdigest()
    if not out_dir:
        return {"raw_ref": None, "sha256": sha, "kind": kind}
    existing = _raw_dedup_lookup(out_dir, sha)
    if existing is not None:
        return {"raw_ref": f"raw/{existing}", "sha256": sha, "kind": kind, "deduplicated": True}
    stamp = datetime.now(TZ_SH).strftime("%Y%m%dT%H%M%S%f")
    safe_ep = re.sub(r"[^A-Za-z0-9_.-]+", "_", endpoint)[:60]
    safe_src = re.sub(r"[^A-Za-z0-9_.-]+", "_", source)[:60]  # 文件名三段全部白名单化,拼不进路径成分
    prefix = "" if kind == "raw" else "extracted_"
    os.makedirs(os.path.join(out_dir, "raw"), exist_ok=True)
    for _ in range(5):
        name = f"{prefix}{safe_src}_{safe_ep}_{stamp}_{os.getpid()}_{secrets.token_hex(2)}.{ext}"
        # 🔴 raw_ref 是交换契约,固定用 `/`(计算库只认 raw/xxx);只有真实磁盘路径才用系统分隔符。
        #    以前用 os.path.join,Windows 上产出 raw\xxx,传给计算库当场被拒(审计 B8)
        rel = f"raw/{name}"
        full = os.path.join(out_dir, "raw", name)
        try:
            fd = os.open(full, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)  # 排他创建:已存在即失败,绝不覆盖
        except FileExistsError:
            continue
        with os.fdopen(fd, "wb") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        _raw_dedup_remember(out_dir, sha, name)
        return {"raw_ref": rel, "sha256": sha, "kind": kind}
    raise RuntimeError("raw 文件名连续冲突,放弃写入")


# ---------------- evidence ----------------
def evidence(*, script: str, symbol: str, market: str, field: str, value: Any, unit: str, period: str,
             source: str, endpoint: str, raw_ref: Optional[str], currency: str = "CNY",
             as_of: Optional[str] = None, fetched_at: Optional[str] = None,
             adjustment: str = "not_applicable", note: Optional[str] = None,
             record_key: Optional[str] = None) -> dict:
    """构造一条契约证据。id 由 script|source|endpoint|symbol|field|period|record_key 确定性生成:
    同一脚本同输入同 id(便于多次运行比对);不同脚本抓同一事实是两条证据(各自的快照);
    同日多条记录(公告 / 多篇研报)必须传 record_key(如 art_code / infoCode)避免撞 id。"""
    key = "|".join([script, source, endpoint, symbol, field, str(period), record_key or ""])
    eid = "ev-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
    rec = {
        "id": eid, "symbol": symbol, "market": market, "field": field, "value": value,
        "unit": unit, "currency": currency, "period": period,
        "as_of": as_of or today_str(), "source": source, "endpoint": endpoint,
        "fetched_at": fetched_at or now_iso(), "adjustment": adjustment, "raw_ref": raw_ref,
    }
    if note:
        rec["note"] = note
    if record_key:
        rec["record_key"] = record_key
    return rec


# ---------------- CLI / 输出 ----------------
def base_parser(desc: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=desc)
    p.add_argument("--symbol", required=True, help="股票代码:300308 / SZ300308 / 300308.SZ")
    p.add_argument("--out-dir", default=None, help="运行目录(.local/runs/<run-id>);给定则原始响应落盘到其 raw/")
    p.add_argument("--timeout", type=int, default=15)
    return p


def result_skeleton(script: str, symbol: str, market: str) -> dict:
    return {"script": script, "symbol": symbol, "market": market, "status": "failed",
            "fetched_at": now_iso(), "primary_source": None, "used_sources": [],
            "evidence": [], "extra": {}, "errors": [], "missing": []}


def lib_versions(*names: str) -> dict:
    """记录运行时依赖版本(provenance)。"""
    out = {"python": sys.version.split()[0]}
    for n in names:
        try:
            mod = __import__(n)
            out[n] = getattr(mod, "__version__", "?")
        except Exception:  # noqa: BLE001
            out[n] = "not_installed"
    return out


def finish(result: dict, out_dir: Optional[str] = None) -> None:
    """按 status 设退出码并输出 JSON;若给 out_dir,同时落盘到 <out_dir>/fetch/<script>.json。"""
    status = result.get("status", "failed")
    if out_dir:
        atomic_write_json(os.path.join(out_dir, "fetch", f"{result['script']}.json"), result)
    force_utf8_stdio()
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    sys.exit({"ok": 0, "partial": 2}.get(status, 3))


_HOME_USER_RE = re.compile(r"(/Users/|/home/)([^/\\\"'\s:]+)")
# 真实 Windows 路径是一根反斜杠；repr/JSON 诊断中也可能出现双反斜杠。
_WINDOWS_HOME_USER_RE = re.compile(r"([A-Za-z]:\\{1,2}(?i:Users)\\{1,2})([^/\\\"'\r\n:]+)")
_PRIVATE_IP_RE = re.compile(r"\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|127(?:\.\d{1,3}){3})\b")
_USERINFO_RE = re.compile(r"\b([a-z][a-z0-9+.-]*://)[^/@\s:]+:[^/@\s]*@", re.I)
_KEY_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def _sec_contact_variants() -> list:
    """环境变量 VRA_SEC_CONTACT 的几种写法(原样、并空白后、repr 转义后),长的先遮;太短的不遮,免得误伤正文。"""
    raw = os.environ.get("VRA_SEC_CONTACT", "").strip()
    if not raw:
        return []
    forms = {raw, " ".join(raw.split()), repr(raw)[1:-1]}
    return sorted((f for f in forms if len(f) >= 6), key=len, reverse=True)


def redact_text(text: str) -> str:
    """
    错误 / 诊断文本的脱敏。

    🔴 全审 r3-P1-5 / P2-6:信封的 errors 与 extra.traceback_tail **原样进产物、并经 MCP / API 回传**。
       实际漏过的东西:`VRA_SEC_CONTACT` 里的**真名与邮箱**(SEC 要求 UA 带联系方式,拒绝时会把它拼进
       错误消息)、第三方 SDK traceback 里的 URL token / 代理地址 / 主目录模块路径。
    ⚠️ 只在**写进信封时**脱敏,不改动实际请求 —— 与 core/retrieval 那次同一条纪律:
       脱敏必须发生在副作用之后、外传之前;拿脱敏后的值去发请求会 403。
    ⚠️ 纵深防御,不是安全边界:自由文本里的敏感信息枚举不干净。
    """
    if not text:
        return text
    out = text
    for v in _sec_contact_variants():
        out = out.replace(v, "[REDACTED_CONTACT]")
    out = _USERINFO_RE.sub(r"\1[REDACTED_USERINFO]@", out)
    out = _KEY_RE.sub("[REDACTED_KEY]", out)
    out = _EMAIL_RE.sub("[REDACTED_EMAIL]", out)
    out = _HOME_USER_RE.sub(r"\1[USER]", out)
    out = _WINDOWS_HOME_USER_RE.sub(r"\1[USER]", out)
    return _PRIVATE_IP_RE.sub("[PRIVATE_IP]", out)


def record_error(result: dict, source: str, endpoint: str, err: Exception) -> None:
    result["errors"].append({"source": source, "endpoint": endpoint,
                             "error": redact_text(f"{type(err).__name__}: {str(err)[:200]}"), "at": now_iso()})


def parse_symbol_or_exit(symbol: str, script: str, out_dir: Optional[str] = None) -> tuple[str, str]:
    """解析代码;失败时按契约输出 failed JSON(给了 out_dir 也落盘)并以退出码 3 结束。"""
    try:
        return norm_ticker(symbol, stock_only=True)
    except ValueError as e:
        res = result_skeleton(script, str(symbol), "")
        record_error(res, "input", "symbol", e)
        finish(res, out_dir)
        raise SystemExit(3)  # finish 已 exit,此行仅作类型安全


def to_float(v: Any) -> Optional[float]:
    try:
        if v is None or v == "" or v == "--" or v == "-":
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


class quiet_stdout:
    """临时把 stdout 重定向到 stderr:baostock 等库会往 stdout 打印 login success,会污染 JSON 输出。"""

    def __enter__(self):
        self._saved = sys.stdout
        sys.stdout = sys.stderr
        return self

    def __exit__(self, *exc):
        sys.stdout = self._saved
        return False
