# 本文件是 上海 /opt/vibe-research/deploy/relay/fetch_service.py 的**快照**（2026-10-16 入库）。主机地址已用 ${SEOUL_HOST}/${SHANGHAI_HOST}/${SG_RELAY_HOST} 占位。
# 改完请同步回服务器（见 deploy/relay/README.md 的「同步纪律」）。

#!/usr/bin/env python3
"""取数执行服务(上海):把 registry 驱动的取数器包成一个受控 HTTP 接口。

用途:首尔编排器在上海侧需要一个"取数执行器",本服务就是它的服务端:
  POST /fetch  {"script": "<endpoint id 或 legacy 脚本名>", "symbol": "600519", "args": {...}}
  → 同步跑 fetch_endpoint.py,返回原始 JSON 信封;失败时返回 {ok:false, error} + HTTP 502。
  GET  /health → {"ok": true, ...}

安全边界:
  - 只绑 127.0.0.1(经 SSH 隧道 / 中继暴露,不直接对外);
  - 需要 Bearer token(文件读,不写日志);token 缺失或过短则拒绝启动;
  - script 只接受注册表内 endpoint id 或仓库内真实存在的脚本名;
  - 子进程用 argv 列表直启(os.execve,不经 shell),只透传最小环境;
  - HTTP 侧用单线程 fork 模型(ForkingHTTPServer),每次请求独立进程,避免多线程 fork 风险。
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import signal
import socketserver
import sys
import tarfile
import tempfile
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

REPO = "/opt/vibe-research"
VENV_PY = "/opt/vibe-research/.venv/bin/python"
SCRIPTS_DIR = os.path.join(REPO, ".agents/skills/data-access/scripts")
FETCHER = os.path.join(SCRIPTS_DIR, "fetch_endpoint.py")
REGISTRY = Path("/opt/vibe-research/datasources/registry.json")
TOKEN_FILE = Path("/opt/vibe-research/.local/fetch_service.token")
RUN_ROOT = Path("/tmp/fetch-service")
LISTEN = ("127.0.0.1", 8766)
MAX_TIMEOUT = 300
#: run 目录保留期(秒)。**取数当次**首尔就会经 /bundle 把 raw 产物拉走(见 remote_fetch.ts 同一次调用内),
#: 之后只有排障才会翻现场 —— 保留 6 小时足够;`VRA_FETCH_RUN_KEEP_SEC=0` = 不清理。
#: 🔴 背景(2026-10-16 全检十):这里**从来没有清理过** —— 实测 2391 个目录 / 688M(2026-10-17 首查)。
RUN_KEEP_SEC = int(os.environ.get("VRA_FETCH_RUN_KEEP_SEC") or 6 * 3600)
#: 清理节流:最多每小时扫一次(每个请求都遍历几千个目录是白花钱);启动时先无条件清一轮
PRUNE_INTERVAL_SEC = 3600
#: run 目录名的白名单形态(时间戳-随机串),用于 /bundle 的路径校验
_SAFE_RUN_ID_RE = re.compile(r"^[0-9]{6,}-[0-9a-f]{4,16}$")
CHILD_ENV = {
    "PATH": "/usr/bin:/bin",
    "HOME": "/home/ubuntu",
    "LANG": "C.UTF-8",
    "VRA_PYTHON": VENV_PY,
    "PYTHONUNBUFFERED": "1",
    # 🔴 取数子进程的**最小环境**:部署级 Key 必须显式放行 —— 漏一个就是一处"静默不生效"
    #    (2026-10-15 实测:CHILD_ENV 漏了 FUYAO_API_KEY,中继侧的官方池静默退到无 Key 路径)。
    #    值来自 /etc/vibe-relay.env(drop-in `fuyao.conf` 里 EnvironmentFile= 指向它)。
    "FUYAO_API_KEY": __import__("os").environ.get("FUYAO_API_KEY", ""),
    # 问财(2026-10-16):端点改标 egress=cn 走这台(首尔 → openapi.iwencai.com 已是 IPv4 黑洞),
    # Key 配在 /etc/vibe-relay.env 的 IWENCAI_API_KEY;没配时取数器会如实报"需要环境变量 IWENCAI_API_KEY"。
    "IWENCAI_API_KEY": __import__("os").environ.get("IWENCAI_API_KEY", ""),
}


def _load_endpoint_ids() -> dict[str, str]:
    """端点 id → 调用形态:registry 端点返回 "registry";legacy 端点返回其脚本文件名。"""
    data = json.loads(REGISTRY.read_text(encoding="utf-8"))
    eps = data["endpoints"]
    items = eps.items() if isinstance(eps, dict) else ((e["id"], e) for e in eps)
    out: dict[str, str] = {}
    for ep_id, ep in items:
        if ep.get("module") == "legacy":
            out[ep_id] = str(ep.get("function") or (ep_id + ".py"))
        else:
            out[ep_id] = "registry"
    return out


def _load_legacy_scripts() -> set[str]:
    return {p.name for p in Path(FETCHER).parent.glob("*.py")}


def _load_token() -> str:
    if not TOKEN_FILE.exists():
        sys.exit("缺少 token 文件:%s(创建: head -c 32 /dev/urandom | base64 > %s; chmod 600)" % (TOKEN_FILE, TOKEN_FILE))
    tok = TOKEN_FILE.read_text(encoding="utf-8").strip()
    if len(tok) < 16:
        sys.exit("token 过短:%s" % TOKEN_FILE)
    return tok


def prune_runs(root: Path = RUN_ROOT, keep_sec: int | None = None, now: float | None = None) -> int:
    """删掉超过保留期的 run 目录,返回删除个数(2026-10-16 全检十)。

    🔴 只删 `root` 的**直接子目录**:跳过符号链接(目录名形如"时间戳-随机串",但别人能往这里写东西),
    删不掉(权限 / 占用)就跳过 —— 清理自己绝不能把服务拖垮。
    """
    keep = RUN_KEEP_SEC if keep_sec is None else keep_sec
    if keep <= 0:
        return 0
    t = time.time() if now is None else now
    try:
        entries = list(root.iterdir())
    except OSError:
        return 0
    removed = 0
    for p in entries:
        try:
            if p.is_symlink() or not p.is_dir():
                continue
            if t - p.stat().st_mtime < keep:
                continue
            shutil.rmtree(p, ignore_errors=True)
            removed += 1
        except OSError:
            continue
    return removed


_last_prune = 0.0


def prune_runs_throttled() -> None:
    """请求路径上的清理入口:最多每小时一次(启动时在 main() 里直调一次,不走节流)。"""
    global _last_prune
    now = time.time()
    if now - _last_prune < PRUNE_INTERVAL_SEC:
        return
    _last_prune = now
    removed = prune_runs()
    if removed:
        print("[fetch-service] pruned %d stale run dirs (>%ds)" % (removed, RUN_KEEP_SEC), flush=True)


def _run_child(argv: list[str], timeout: int) -> tuple[int, str, str]:
    """argv 列表直启子进程(不经 shell),输出经临时文件接管;超时 SIGKILL。"""
    out_f = tempfile.TemporaryFile()
    err_f = tempfile.TemporaryFile()
    pid = os.fork()
    if pid == 0:  # 子进程:重定向后立即 execve(不返回)
        try:
            os.dup2(out_f.fileno(), 1)
            os.dup2(err_f.fileno(), 2)
            null = os.open(os.devnull, os.O_RDONLY)
            os.dup2(null, 0)
            os.execve(argv[0], argv, CHILD_ENV)
        except BaseException:  # noqa: BLE001 - 子进程兜底,必须硬退
            os._exit(127)
    deadline = time.time() + timeout
    status: int | None = None
    while time.time() < deadline:
        got, st = os.waitpid(pid, os.WNOHANG)
        if got == pid:
            status = st
            break
        time.sleep(0.02)
    if status is None:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        _, status = os.waitpid(pid, 0)
        code = -9
    else:
        code = os.waitstatus_to_exitcode(status)
    out_f.seek(0)
    err_f.seek(0)
    out = out_f.read().decode("utf-8", "replace")
    err = err_f.read().decode("utf-8", "replace")
    out_f.close()
    err_f.close()
    return code, out, err


class ForkingHTTPServer(socketserver.ForkingMixIn, HTTPServer):
    """每次请求 fork 一个进程(Python 3.14 已移除 http.server.ForkingHTTPServer,这里自建)。"""

    daemon_threads = True


class Handler(BaseHTTPRequestHandler):
    server_version = "vra-fetch-service/1.0"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S"), fmt % args))

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return False
        return secrets.compare_digest(auth[7:].strip(), self.server.token)  # type: ignore[attr-defined]

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/health":
            self._json(404, {"ok": False, "error": "not found"})
            return
        self._json(200, {"ok": True, "python": VENV_PY, "registry": str(REGISTRY),
                         "endpoints": len(self.server.endpoint_ids), "ts": time.time()})  # type: ignore[attr-defined]

    def do_POST(self) -> None:  # noqa: N802
        if self.path == "/bundle":
            self._handle_bundle()
            return
        if self.path == "/amounts":
            self._handle_amounts()
            return
        if self.path != "/fetch":
            self._json(404, {"ok": False, "error": "not found"})
            return
        if not self._authorized():
            self._json(401, {"ok": False, "error": "unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
        except (ValueError, UnicodeDecodeError) as exc:
            self._json(400, {"ok": False, "error": "bad body: %s" % exc})
            return

        script = str(req.get("script", "")).strip()
        symbol = str(req.get("symbol", "") or "").strip()
        args = req.get("args") or None
        try:
            timeout = max(5, min(MAX_TIMEOUT, int(req.get("timeout_sec") or 120)))
        except (TypeError, ValueError):
            timeout = 120

        ids: dict[str, str] = self.server.endpoint_ids      # type: ignore[attr-defined]
        legacy: set[str] = self.server.legacy_scripts       # type: ignore[attr-defined]
        if not script or (script not in ids and script not in legacy):
            self._json(400, {"ok": False, "error": "unknown script: %r" % script})
            return

        run_dir = RUN_ROOT / ("%d-%s" % (int(time.time() * 1000), secrets.token_hex(3)))
        run_dir.mkdir(parents=True, exist_ok=True)
        prune_runs_throttled()   # 顺手清过期的旧 run 目录(节流:每小时至多一次)

        # registry 端点走通用取数器;legacy 端点直接跑它自己的脚本(参数形态见 registry.fetchArgv)
        legacy_file = ids.get(script)
        if legacy_file and legacy_file != "registry":
            argv = [VENV_PY, os.path.join(SCRIPTS_DIR, legacy_file), "--symbol", symbol or "MARKET", "--out-dir", str(run_dir)]
        else:
            argv = [VENV_PY, FETCHER, "--endpoint", script, "--out-dir", str(run_dir), "--timeout", "120"]
            if symbol:
                argv += ["--symbol", symbol]
            if args is not None:
                argv += ["--args", json.dumps(args, ensure_ascii=False)]

        t0 = time.time()
        code, out, err = _run_child(argv, timeout)
        out = out.strip()
        if code != 0 and not out:
            self._json(502, {"ok": False, "error": "fetcher failed", "exit": code,
                             "stderr_tail": err.strip()[-400:], "script": script})
            return
        try:
            envelope = json.loads(out)
        except json.JSONDecodeError:
            self._json(502, {"ok": False, "error": "non-JSON stdout", "exit": code,
                             "stdout_head": out[:300], "stderr_tail": err.strip()[-200:]})
            return
        self._json(200, {"ok": True, "exit": code, "seconds": round(time.time() - t0, 2),
                         "run_dir": str(run_dir), "envelope": envelope})

    def _handle_amounts(self) -> None:
        """沪深两市逐日官方成交额(原始 amount_rows)。

        给境外实例用:深交所在那边整站不可达,而两市合计成交额没有别的官方来源。
        直接调数据层的 _exchange_amounts(与 trend 端点同源同口径),把原始行回传,
        由调用方决定怎么合并与缓存。只读公开交易所数据。
        """
        if not self._authorized():
            self._json(401, {"ok": False, "error": "unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
        except (ValueError, UnicodeDecodeError) as exc:
            self._json(400, {"ok": False, "error": "bad body: %s" % exc})
            return
        sessions = [str(s) for s in (req.get("sessions") or [])][:140]
        if not sessions:
            self._json(400, {"ok": False, "error": "sessions required"})
            return
        if any(len(s) != 10 or "/" in s for s in sessions):
            self._json(400, {"ok": False, "error": "bad session format (expect YYYY-MM-DD)"})
            return
        try:
            sys.path.insert(0, SCRIPTS_DIR)
            from sources import eastmoney as em_src  # noqa: PLC0415

            rows, notes = em_src._exchange_amounts(sessions)  # noqa: SLF001 - 同仓内部函数,口径必须一致
        except Exception as exc:  # noqa: BLE001  失败如实回,调用方降级
            self._json(502, {"ok": False, "error": "amounts failed: %s" % str(exc)[:200]})
            return
        self._json(200, {"ok": True, "rows": rows, "notes": notes,
                         "sh": sum(1 for r in rows if r.get("sh") is not None),
                         "sz": sum(1 for r in rows if r.get("sz") is not None)})

    def _handle_bundle(self) -> None:
        """把某次取数的整个 run 目录打包回传(tar.gz):调用方要按 sha256 复算 raw/ 产物。"""
        if not self._authorized():
            self._json(401, {"ok": False, "error": "unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
        except (ValueError, UnicodeDecodeError) as exc:
            self._json(400, {"ok": False, "error": "bad body: %s" % exc})
            return
        run_id = str(req.get("run_id", "")).strip()
        if not _SAFE_RUN_ID_RE.match(run_id):
            self._json(400, {"ok": False, "error": "unsafe run_id"})
            return
        run_dir = (RUN_ROOT / run_id).resolve()
        if not str(run_dir).startswith(str(RUN_ROOT.resolve()) + os.sep) or not run_dir.is_dir():
            self._json(404, {"ok": False, "error": "run not found"})
            return
        tmp = tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False)
        tmp.close()
        try:
            with tarfile.open(tmp.name, "w:gz") as tar:
                for root, _dirs, files in os.walk(run_dir):
                    for name in files:
                        full = os.path.join(root, name)
                        arc = os.path.relpath(full, run_dir)
                        tar.add(full, arcname=arc, recursive=False)
            with open(tmp.name, "rb") as fh:
                body = fh.read()
        finally:
            os.unlink(tmp.name)
        self.send_response(200)
        self.send_header("Content-Type", "application/gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main() -> None:
    token = _load_token()
    endpoint_ids = _load_endpoint_ids()
    legacy = _load_legacy_scripts()
    RUN_ROOT.mkdir(parents=True, exist_ok=True)
    pruned = prune_runs()   # 启动先清一轮(服务重启不频繁,不走节流)
    if pruned:
        print("[fetch-service] startup pruned %d stale run dirs (>%ds)" % (pruned, RUN_KEEP_SEC), flush=True)
    httpd = ForkingHTTPServer(LISTEN, Handler)
    httpd.token = token                             # type: ignore[attr-defined]
    httpd.endpoint_ids = endpoint_ids               # type: ignore[attr-defined]
    httpd.legacy_scripts = legacy                   # type: ignore[attr-defined]
    print("[fetch-service] listening http://%s:%d endpoints=%d legacy=%d" % (
        LISTEN[0], LISTEN[1], len(endpoint_ids), len(legacy)), flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
