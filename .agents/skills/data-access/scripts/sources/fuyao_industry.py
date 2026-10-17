"""同花顺**一级行业归属**(官方数据 API:行业指数 → 成分股),带落盘缓存。

为什么要单独一层:官方涨停池**不带行业**(文档明说不含行业字段),而我们两处要用行业 ——
  ① 复盘页「连板股」表的行业列;
  ② 「涨停分档」的分组键(按行业归类、和前两天比)。
按个股反查所属指数的接口官方还写着"敬请期待",所以只能用**指数 → 成分股**这一条路:
  90 个一级行业(`881xxx.TI`)各拉一次成分股,拼出 {6 位代码: 行业名}。

实测(2026-10-15):
  - 90 个行业 **0 失败**,覆盖 5575 只;**当日 36 只涨停 36/36 覆盖、零歧义**(每只只落在一个一级行业里);
  - 上海直连整轮 **≈8 秒**(首尔经 SOCKS 出口 ≈47 秒)—— 所以落盘缓存、默认 20 天(TTL 可调)。

🔴 缓存过期时**不返回空**:用旧映射 + note 写明"建于哪天、已经过多久",把"旧"说出来而不是静默当新数据。
🔴 取不到(没 Key / 限流 / 断网)时返回空映射 + notes,调用方按"没有行业"处理(列不出、分档说做不了),不猜。
"""
from __future__ import annotations

import json
import os
import pathlib
import time
from typing import Optional

from sources import fuyao, fuyao_pool

CACHE_NAME = "fuyao_industry_map.json"
CACHE_DIR_ENV = "VRA_FUYAO_INDUSTRY_CACHE_DIR"
TTL_ENV = "VRA_FUYAO_INDUSTRY_TTL_DAYS"
DEFAULT_TTL_DAYS = 20
MAX_BYTES = 4 * 1024 * 1024
#: 一级行业指数的代码前缀(90 个);`884xxx` 是更细的分级,不用(粒度对不上"行业"这一列)
LEVEL_PREFIX = "881"


def _cache_root() -> str:
    """缓存目录:与成交额缓存同一套边界规则(realpath 归一 + 只允许运行数据根下的子目录)。

    环境变量来自部署侧,不能当可信输入直接拼接 —— 越界 / 符号链接逃逸一律退回默认目录。
    """
    allowed = [os.path.realpath(x) for x in (os.environ.get("VRA_DATA_ROOT") or "", "/opt/vibe-research/.local") if x]
    env_dir = os.environ.get(CACHE_DIR_ENV) or ""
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


def _ttl_sec() -> float:
    raw = (os.environ.get(TTL_ENV) or "").strip()
    if raw:
        try:
            return max(0.0, float(raw)) * 86400.0
        except ValueError:
            pass
    return DEFAULT_TTL_DAYS * 86400.0


def _read_cache(fp: pathlib.Path) -> Optional[dict]:
    try:
        if fp.is_file() and fp.stat().st_size <= MAX_BYTES:
            doc = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(doc, dict) and isinstance(doc.get("map"), dict):
                return doc
    except (OSError, ValueError):
        pass
    return None


def _write_cache(fp: pathlib.Path, mapping: dict, built_at_ts: float, notes: list) -> None:
    payload = {"map": mapping, "built_at_ts": built_at_ts, "built_at": time.strftime("%Y-%m-%d %H:%M", time.localtime(built_at_ts)),
               "note": "同花顺一级行业指数(881xxx.TI)成分股 → {6 位代码: 行业名};来源=同花顺官方数据 API",
               "build_notes": notes[-3:]}
    try:
        tmp = fp.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, fp)
    except OSError:
        pass  # 落盘失败不影响本次返回


def _build() -> tuple[dict, list]:
    """拉 90 个一级行业的成分股,拼 {代码: 行业};返回 (映射, notes)。"""
    notes: list = []
    inds = fuyao_pool.industry_index_list(LEVEL_PREFIX)
    if not inds:
        raise RuntimeError("官方行业指数清单是空的(非交易时段 / 上游改版?)")
    mapping: dict = {}
    conflicts: list = []
    failed: list = []
    for it in inds:
        tc, name = str(it["thscode"]), str(it.get("name") or "")
        try:
            for m in fuyao_pool.index_constituents(tc):
                code = str(m["ticker"])
                prev = mapping.get(code)
                if prev is None:
                    mapping[code] = name
                elif prev != name:
                    conflicts.append(f"{code}:{prev}/{name}")
        except Exception as e:  # noqa: BLE001  单个行业失败不影响其它(缺的股票就按"没有行业"处理)
            failed.append(f"{name or tc}({type(e).__name__})")
    notes.append(f"行业映射:同花顺一级行业 {len(inds) - len(failed)}/{len(inds)} 个指数、{len(mapping)} 只股票")
    if failed:
        notes.append(f"行业映射:这些行业这次没取到 → {'、'.join(failed[:5])}{'…' if len(failed) > 5 else ''}")
    if conflicts:
        notes.append(f"行业映射:有 {len(conflicts)} 只落在多个一级行业(取先出现的那个)→ {'、'.join(conflicts[:3])}")
    if not mapping:
        detail = f";失败的行业:{'、'.join(failed[:3])}" if failed else ""
        raise RuntimeError(f"行业映射是空的:成分股一个都没取到{detail}")
    return mapping, notes


def _from_cache(cached: dict) -> tuple[dict, Optional[str]]:
    return {str(k): str(v) for k, v in cached["map"].items()}, (str(cached.get("built_at") or "")[:10] or None)


def industry_map(force: bool = False) -> tuple[dict, Optional[str], list]:
    """→ ({6 位代码: 一级行业名}, 映射建立日期 YYYY-MM-DD 或 None, notes)。

    新鲜(≤ TTL)直接用;过期则重建;重建失败时**退回过期映射**并在 notes 里写明它有多旧。
    """
    root = _cache_root()
    fp = pathlib.Path(root) / CACHE_NAME if root else None
    cached = _read_cache(fp) if fp else None
    now = time.time()
    if cached and not force:
        age = now - float(cached.get("built_at_ts") or 0)
        if age <= _ttl_sec():
            return (*_from_cache(cached), [])
        built = str(cached.get("built_at") or "未知")[:10]
        stale = f"行业映射:缓存已过期(建于 {built},{int(age // 86400)} 天前),尝试重建"
    else:
        stale = ""
    try:
        mapping, notes = _build()
        ts = time.time()
        if fp:
            _write_cache(fp, mapping, ts, notes)
        return mapping, time.strftime("%Y-%m-%d", time.localtime(ts)), notes
    except fuyao.FuyaoNotConfigured:
        raise
    except Exception as e:  # noqa: BLE001  重建失败:有旧的就先用旧的(并说明它旧),没有就如实空
        detail = f"{type(e).__name__}: {str(e)[:80]}"
        if cached:
            mapping, built = _from_cache(cached)
            return mapping, built, [f"{stale or '行业映射:这次重建没成'} —— 重建失败({detail}),先用建于 {built or '?'} 的旧映射"]
        return {}, None, [f"行业映射没取到({detail})"]

