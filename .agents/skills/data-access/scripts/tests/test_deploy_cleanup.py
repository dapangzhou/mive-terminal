"""deploy/ 侧运维脚本的保留期 / 清理不变量(2026-10-16 全检十)。

两处原来都**没有清理**:
  · `deploy/relay/fetch_service.py` 的 run 目录 —— 中继实测 2391 个目录 / 688M 无人清;
  · `deploy/cleanup-cache.py` 只管 raw 缓存,`usage/` 的用量日志每天一个、只增不减。

两个脚本都不是包,按路径加载后直接压不变量。测试全部只碰 tmp_path。
"""
from __future__ import annotations

import importlib.util
import os
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[5]


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, REPO / rel)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


relay = _load("relay_fetch_service_for_test", "deploy/relay/fetch_service.py")
cleanup = _load("deploy_cleanup_cache_for_test", "deploy/cleanup-cache.py")


def _mkrun(root: Path, name: str, age_sec: float) -> Path:
    """造一个"上一次取数"留下的 run 目录(直接子目录 + raw 文件),mtime 拨到 age_sec 之前。"""
    d = root / name
    (d / "raw").mkdir(parents=True)
    (d / "raw" / "x.json").write_text("{}", encoding="utf-8")
    t = time.time() - age_sec
    os.utime(d, (t, t))
    return d


def test_relay_prune_runs_removes_stale_keeps_fresh(tmp_path: Path) -> None:
    root = tmp_path / "fetch-service"
    old = _mkrun(root, "1700000000000-aaaaaa", 7 * 3600)
    fresh = _mkrun(root, "1700000999999-bbbbbb", 60)
    assert relay.prune_runs(root=root, keep_sec=6 * 3600) == 1
    assert not old.exists(), "超过保留期的 run 目录要删掉"
    assert fresh.exists() and (fresh / "raw" / "x.json").exists(), "保留期内的不许动"


def test_relay_prune_never_follows_symlinks(tmp_path: Path) -> None:
    root = tmp_path / "fetch-service"
    keep = tmp_path / "important"
    keep.mkdir()
    (keep / "keep.txt").write_text("k", encoding="utf-8")
    link = root / "1700000000000-cccccc"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(keep)
    assert relay.prune_runs(root=root, keep_sec=1, now=time.time() + 10 * 3600) == 0
    assert link.is_symlink(), "符号链接条目本身不许被删"
    assert (keep / "keep.txt").exists(), "更不许跟着链接删到目标里去"


def test_relay_prune_disabled_when_keep_zero(tmp_path: Path) -> None:
    root = tmp_path / "fetch-service"
    old = _mkrun(root, "1700000000000-dddddd", 99 * 3600)
    assert relay.prune_runs(root=root, keep_sec=0) == 0, "0 = 不清理(可关)"
    assert old.exists()


def test_cleanup_usage_logs_prunes_old_keeps_recent_and_others(tmp_path: Path) -> None:
    usage = tmp_path / "usage"
    usage.mkdir()
    old_ai = usage / "ai-usage-2026-01-01.log"
    old_metered = usage / "fetch-metered-2026-01-01.log"
    for f in (old_ai, old_metered):
        f.write_text("{}\n", encoding="utf-8")
    fresh = usage / "ai-usage-2099-01-01.log"
    fresh.write_text("{}\n", encoding="utf-8")
    other = usage / "notes.log"
    other.write_text("x", encoding="utf-8")
    weird = usage / "ai-usage-latest.log"
    weird.write_text("x", encoding="utf-8")
    t = time.time() - 400 * 86400
    for f in (old_ai, old_metered):
        os.utime(f, (t, t))
    removed = cleanup.clean_usage_logs(tmp_path, days=90, dry_run=False)
    assert removed == 2
    assert not old_ai.exists() and not old_metered.exists()
    assert fresh.exists(), "保留期内的用量日志不许动"
    assert other.exists() and weird.exists(), "只认 ai-usage-<日期>.log / fetch-metered-<日期>.log 两种形态,别误删"


def test_cleanup_usage_logs_dry_run_never_deletes(tmp_path: Path) -> None:
    usage = tmp_path / "usage"
    usage.mkdir()
    old = usage / "ai-usage-2026-01-01.log"
    old.write_text("{}", encoding="utf-8")
    t = time.time() - 400 * 86400
    os.utime(old, (t, t))
    assert cleanup.clean_usage_logs(tmp_path, days=90, dry_run=True) == 1
    assert old.exists(), "dry-run 只统计,不删文件"
    assert cleanup.clean_usage_logs(tmp_path / "nope", days=90, dry_run=False) == 0, "没有 usage/ 目录也不许炸"
