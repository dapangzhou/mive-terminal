#!/usr/bin/env python3
"""引用感知的取数缓存清理:删「老于 N 天 **且没有任何持久产物引用**」的 raw 文件。

为什么需要(2026-10-16 盘点):`.local/mcp/*/raw` 已 **11899 个文件 / 2.1G**(页面 / CLI 取数的原始响应,约 1G/天)。
🔴 **不能按龄直删** —— `.local/snapshots/*.json` 的 `raw_ref` 指进这些目录(「打开网页就有存档」要能回查原文),
   `runs/` `reports/` `chat-web/` 里的证据同样会引用。所以必须先收集引用,再删未被引用的。

做法:
  1. 扫描持久产物(snapshots / runs / reports / chat-web)里的 `raw/<文件名>` 引用,收集被引用的 basename;
  2. 遍历 `mcp/*/raw/*`:老于 N 天 且 basename 不在引用集 → 删(先用 `--dry-run` 看)。
  3. **顺带**(2026-10-16 全检十):`usage/` 下的用量日志(ai-usage-*.log / fetch-metered-*.log)
     按 `--usage-days`(默认 90 天)保留 —— 它们每天一个文件只增不减,是取证记录,不是永久的。

用法(建议挂进 vra-cleanup.timer,见 deploy/systemd/):
  .venv/bin/python deploy/cleanup-cache.py --data-root /opt/vibe-research/.local --days 30 [--dry-run]
"""
from __future__ import annotations

import argparse
import pathlib
import re
import sys
import time

#: 持久产物里引用 raw 的写法:`raw/<文件名>`(snapshot / 证据里的 raw_ref)
REF_PATTERN = re.compile(r"raw/([^\"'\s\\/]{6,200})")
#: 扫描引用时只看这些后缀(证据 / 快照 / 报告都是文本);单个文件超过这个大小就跳过(异常文件不拖慢清理)
TEXT_SUFFIXES = {".json", ".md", ".txt", ".jsonl", ".csv", ".html"}
MAX_SCAN_BYTES = 32 * 1024 * 1024
REF_DIRS = ("snapshots", "runs", "reports", "chat-web")


def referenced_names(data_root: pathlib.Path) -> set[str]:
    """被持久产物引用过的 raw 文件名集合。"""
    names: set[str] = set()
    for d in REF_DIRS:
        root = data_root / d
        if not root.is_dir():
            continue
        for path in root.rglob("*"):
            try:
                if not path.is_file() or path.suffix.lower() not in TEXT_SUFFIXES:
                    continue
                if path.stat().st_size > MAX_SCAN_BYTES:
                    continue
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for m in REF_PATTERN.finditer(text):
                names.add(pathlib.PurePosixPath(m.group(1)).name)
    return names


def clean(data_root: pathlib.Path, days: int, dry_run: bool) -> int:
    root = data_root.resolve()
    mcp = (root / "mcp").resolve()
    if not str(mcp).startswith(str(root)) or not mcp.is_dir():
        print(f"数据根下没有 mcp 目录:{mcp}", file=sys.stderr)
        return 2
    keep = referenced_names(root)
    cutoff = time.time() - days * 86400
    candidates = freed = 0
    for raw_dir in sorted(mcp.glob("*/raw")):
        if not raw_dir.is_dir() or raw_dir.is_symlink():
            continue
        for f in raw_dir.iterdir():
            try:
                if not f.is_file() or f.is_symlink():
                    continue
                st = f.stat()
            except OSError:
                continue
            if st.st_mtime >= cutoff or f.name in keep:
                continue
            candidates += 1
            freed += st.st_size
            if not dry_run:
                try:
                    f.unlink()
                except OSError:
                    candidates -= 1
                    freed -= st.st_size
    verb = "将删除" if dry_run else "已删除"
    print(f"引用集: {len(keep)} 个文件名 | {verb} {candidates} 个、释放 {freed / 1048576:.1f} MB"
          f"(老于 {days} 天且未被引用;{'(dry-run,未动文件)' if dry_run else ''})")
    return 0


#: 用量日志文件名(只认这两种;别用宽 glob —— 以后往 usage/ 里放别的日志就误删了)
USAGE_LOG_RE = re.compile(r"^(ai-usage|fetch-metered)-\d{4}-\d{2}-\d{2}\.log$")


def clean_usage_logs(data_root: pathlib.Path, days: int, dry_run: bool) -> int:
    """删超过保留期的**用量日志**(ai-usage-*.log / fetch-metered-*.log)—— 2026-10-16 全检十。

    背景:这两份日志**每天一个文件、只增不减**(AI 护栏与取数额度的取证记录),没人清就是无限攒。
    保留默认 90 天(一个季度的额度争议都还查得到);取证价值随时间衰减,更老的直接删。
    🔴 只删普通文件、只匹配上面那个精确形态;符号链接一律不碰。
    """
    usage = data_root / "usage"
    if not usage.is_dir():
        print("用量日志: usage/ 不存在,跳过")
        return 0
    cutoff = time.time() - days * 86400
    removed = 0
    for f in sorted(usage.iterdir()):
        try:
            if not USAGE_LOG_RE.match(f.name) or f.is_symlink() or not f.is_file():
                continue
            if f.stat().st_mtime >= cutoff:
                continue
            if not dry_run:
                f.unlink()
            removed += 1
        except OSError:
            continue
    verb = "将删除" if dry_run else "已删除"
    print(f"用量日志: {verb} {removed} 个(老于 {days} 天;{'(dry-run,未动文件)' if dry_run else ''})")
    return removed


def main() -> int:
    ap = argparse.ArgumentParser(description="引用感知的取数缓存清理(只删未被快照/运行/报告/对话引用的老 raw 文件)+ 用量日志保留期")
    ap.add_argument("--data-root", default=".local", help="数据根(默认 .local;服务器上 /opt/vibe-research/.local)")
    ap.add_argument("--days", type=int, default=30, help="raw 缓存保留天数(默认 30)")
    ap.add_argument("--usage-days", type=int, default=90, help="用量日志保留天数(默认 90;0 = 不清理)")
    ap.add_argument("--dry-run", action="store_true", help="只统计不删")
    args = ap.parse_args()
    rc = clean(pathlib.Path(args.data_root), max(1, args.days), args.dry_run)
    if args.usage_days > 0:
        clean_usage_logs(pathlib.Path(args.data_root), args.usage_days, args.dry_run)
    return rc


if __name__ == "__main__":
    sys.exit(main())
