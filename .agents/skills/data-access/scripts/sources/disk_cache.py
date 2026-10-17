"""进程间共享的落盘缓存 + 单飞锁。

为什么需要:取数是**一个端点一个子进程**,同一个数据源在一次页面加载里会被重复打好几遍
(实测:全市场快照 27 页/遍,一屏有 6 个端点各拉一遍)。进程内缓存救不了,只能落盘共享。

边界与成交额缓存 / 行业映射同一套:`VRA_DATA_ROOT`(或 /opt/vibe-research/.local)下的 relay_cache 子目录,
realpath 归一 + 越界拒绝 —— 环境变量来自部署侧,不能当可信输入直接拼路径。
"""
from __future__ import annotations

import json
import os
import pathlib
import time
from contextlib import contextmanager
from typing import Optional

MAX_BYTES = 8 * 1024 * 1024


def cache_root() -> str:
    """可写的缓存目录;没有可写根时返回 ""(调用方按"不缓存"处理,行为与从前一致)。"""
    allowed = [os.path.realpath(x) for x in (os.environ.get("VRA_DATA_ROOT") or "", "/opt/vibe-research/.local") if x]
    for root in allowed:
        cand = os.path.join(root, "relay_cache")
        try:
            os.makedirs(cand, mode=0o700, exist_ok=True)
            return cand
        except OSError:
            continue
    return ""


def _path(name: str) -> Optional[pathlib.Path]:
    root = cache_root()
    if not root or "/" in name or ".." in name:
        return None
    return pathlib.Path(root) / name


def read(name: str) -> Optional[dict]:
    """读缓存;文件不存在 / 坏了 / 太大都返回 None(调用方当没缓存)。"""
    fp = _path(name)
    if not fp:
        return None
    try:
        if fp.is_file() and fp.stat().st_size <= MAX_BYTES:
            doc = json.loads(fp.read_text(encoding="utf-8"))
            return doc if isinstance(doc, dict) else None
    except (OSError, ValueError):
        return None
    return None


def write(name: str, payload: dict) -> bool:
    """原子写(tmp + os.replace):并发的读者要么看到旧的、要么看到完整的新的,不会读到半个文件。"""
    fp = _path(name)
    if not fp:
        return False
    try:
        tmp = fp.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, fp)
        return True
    except OSError:
        return False


@contextmanager
def single_flight(name: str, stale_sec: float = 60.0):
    """跨进程单飞:拿到锁的进程去取数,拿不到的立刻返回 False(自己在外面等缓存)。

    - 锁用 `O_CREAT|O_EXCL` 建文件;`stale_sec` 之后视为**陈旧锁**(持有者进程可能被杀),允许抢占。
    - 释放失败不影响本次返回(锁是尽力而为,不是正确性依赖)。
    """
    fp = _path(f"{name}.lock")
    got = False
    if fp:
        try:
            fd = os.open(str(fp), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, str(time.time()).encode("utf-8"))
            os.close(fd)
            got = True
        except FileExistsError:
            try:
                if time.time() - fp.stat().st_mtime > stale_sec:
                    fp.touch()          # 陈旧锁:续一秒再抢一次,避免多进程同时把同一个死锁当自己的
                    os.unlink(str(fp))
                    fd = os.open(str(fp), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                    os.close(fd)
                    got = True
            except OSError:
                got = False
        except OSError:
            got = False
    try:
        yield got
    finally:
        if got and fp:
            try:
                fp.unlink()
            except OSError:
                pass
