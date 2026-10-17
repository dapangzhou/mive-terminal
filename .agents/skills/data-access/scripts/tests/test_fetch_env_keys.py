"""取数子进程的环境白名单:诊断扫描(datasources/health.py)与生产路径(orchestrator/src/config.ts)必须**逐项一致**。

🔴 为什么要有这条棘轮:2026-10-16 全站全检发现两边漂移过 —— health.py 少了 `FUYAO_API_KEY` /
`VRA_AMOUNTS_*` / `VRA_CN_EGRESS_PROXY` / `VRA_RSS_DEADLINE` / `PYTHON*`,后果是**扫描结论失真**:
fuyao 主源端点会掉到降级链甚至记失败(报告里的"失败"是假失败),共享缓存也落不到数据根。
两处都是"手抄一份清单",所以用一条测试把它们钉在一起 —— 改一边就必须改另一边。

顺带守住另一条:白名单是**取数脚本(联网进程)**的最小环境,**不许放进模型 Key**
(那等于把模型凭据交给每个取数子进程;模型 Key 走 orchestrator 的请求级配置)。
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

TESTS = Path(__file__).resolve().parent
SCRIPTS = TESTS.parents[0]
REPO = SCRIPTS.parents[3]
HEALTH = REPO / "datasources" / "health.py"
CONFIG_TS = REPO / "orchestrator" / "src" / "config.ts"

#: 允许出现在取数白名单里的"带 Key / Token"变量 —— 都是**取数链自己要用的部署级凭据**:
#:   · FUYAO_API_KEY:同花顺官方数据 API(炸板数 / 涨停池等结构化来源)
#:   · VRA_AMOUNTS_RELAY_TOKEN:成交额境内通道(中继)的鉴权 token
#: 模型 / Agent 凭据一律不许进来(它们走 orchestrator 的请求级配置)。
ALLOWED_KEYS = {"FUYAO_API_KEY", "VRA_AMOUNTS_RELAY_TOKEN"}


def _strip_line_comments(text: str) -> str:
    """去掉 `//` 行注释(要认字符串字面量 —— 注释里出现 `"..."` 会把引号配平搞乱)。"""
    out, i, quote = [], 0, None
    while i < len(text):
        ch = text[i]
        if quote:
            out.append(ch)
            if ch == "\\":
                if i + 1 < len(text):
                    out.append(text[i + 1]); i += 2; continue
            elif ch == quote:
                quote = None
            i += 1; continue
        if ch in "\"'":
            quote = ch; out.append(ch); i += 1; continue
        if ch == "/" and i + 1 < len(text) and text[i + 1] == "/":
            while i < len(text) and text[i] != "\n":
                i += 1
            continue
        out.append(ch); i += 1
    return "".join(out)


def _string_array(text: str, name: str) -> list[str]:
    """抓 `const X = [...]`(跨行)里的字符串字面量;**不展开** spread(调用方自己并)。"""
    m = re.search(rf"(?:export\s+)?const\s+{name}[^=]*=\s*\[(.*?)\];", _strip_line_comments(text), re.S)
    assert m, f"在 config.ts 里找不到 {name}"
    return re.findall(r'"([^"]+)"', m.group(1))


def ts_fetch_env_keys() -> set[str]:
    text = CONFIG_TS.read_text(encoding="utf-8")
    base = set(_string_array(text, "BASE_ENV_KEYS"))
    fetch = set(_string_array(text, "FETCH_ENV_KEYS"))
    # FETCH_ENV_KEYS = [...BASE_ENV_KEYS, "HTTP_PROXY", ...]
    m = re.search(r"export const FETCH_ENV_KEYS\s*=\s*\[(.*?)\];", text, re.S)
    assert m and "...BASE_ENV_KEYS" in m.group(1), "FETCH_ENV_KEYS 的写法变了(不再展开 BASE_ENV_KEYS),这条棘轮要跟着改"
    return base | fetch


def py_fetch_env_keys() -> set[str]:
    tree = ast.parse(HEALTH.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "FETCH_ENV_KEYS" for t in node.targets):
            return {el.value for el in node.value.elts if isinstance(el, ast.Constant) and isinstance(el.value, str)}
    raise AssertionError("health.py 里找不到 FETCH_ENV_KEYS")


def test_两边白名单逐项一致() -> None:
    ts, py = ts_fetch_env_keys(), py_fetch_env_keys()
    assert ts == py, ("取数环境白名单漂移了 —— 诊断扫描与生产路径必须同一份口径。"
                      f"\n只在 config.ts:{sorted(ts - py)}\n只在 health.py:{sorted(py - ts)}")


def test_白名单里不许出现模型_Agent_凭据() -> None:
    keys = ts_fetch_env_keys() | py_fetch_env_keys()
    suspicious = {k for k in keys if k.endswith(("_API_KEY", "_TOKEN", "_SECRET", "_KEY")) and k not in ALLOWED_KEYS}
    assert not suspicious, f"这些变量看着是模型/Agent 凭据,不该交给取数子进程:{sorted(suspicious)}"
    # 反面样例:请求级模型 Key 的变量真的存在,而且它**不在**白名单里
    # (防止上面那条因为"键名形态变了"而假绿)
    runtime_ts = (REPO / "orchestrator" / "src" / "runtime_provider.ts").read_text(encoding="utf-8")
    assert 'RUNTIME_KEY_VAR = "VRA_RUNTIME_API_KEY"' in runtime_ts, "请求级模型 Key 的变量名变了,这条棘轮要跟着改"
    assert "VRA_RUNTIME_API_KEY" not in keys
