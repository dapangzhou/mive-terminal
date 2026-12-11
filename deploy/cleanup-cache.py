#!/usr/bin/env python3
"""引用感知的取数缓存清理:删「老于 N 天 **且没有任何持久产物引用**」的 raw 文件;
2026-10-24 加 --max-gb 总量兜底:超限时按 mtime 从最老的**未引用**文件继续删到上限内。

为什么需要(2026-10-16 盘点):`.local/mcp/*/raw` 已 **11899 个文件 / 2.1G**(页面 / CLI 取数的原始响应,约 1G/天)。
🔴 **不能按龄直删** —— `.local/snapshots/*.json` 的 `raw_ref` 指进这些目录(「打开网页就有存档」要能回查原文),
   `runs/` `reports/` `chat-web/` 里的证据同样会引用。所以必须先收集引用,再删未被引用的。

为什么还要总量兜底(2026-10-24 全检):实测取数增速到 **~5.8 GB/天**(高频行情/RSS 每次都落一份带微秒时间戳的
   raw,永不复用),「保留 7 天 × 5.8GB/天 = 40GB」在 59G 的盘上必然写满。只调小天数治标(增速再涨还会满),
   治本是给 raw 一个**体积预算**:超了就从最老的未引用文件删起,被引用的照旧一个不动。
   默认 --max-gb 0 = 不启用(保持旧行为),服务器 unit 传 --max-gb 12。

做法:
  1. 扫描持久产物(snapshots / runs / reports / chat-web)里的 `raw/<文件名>` 引用,收集被引用的 basename;
  2. 遍历 `mcp/*/raw/*`:老于 N 天 且 basename 不在引用集 → 删(先用 `--dry-run` 看)。
  3. 总量兜底:统计删完后 `mcp/*/raw` 总量,仍超 --max-gb 就按 mtime 升序继续删**未引用**文件到上限。
  4. **顺带**(2026-10-16 全检十):`usage/` 下的用量日志(ai-usage-*.log / fetch-metered-*.log)
     按 `--usage-days`(默认 90 天)保留 —— 它们每天一个文件只增不减,是取证记录,不是永久的。

用法(建议挂进 vra-cleanup.timer,见 deploy/systemd/):
  .venv/bin/python deploy/cleanup-cache.py --data-root /opt/vibe-research/.local --days 3 --max-gb 12 [--dry-run]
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


def _iter_raw_files(mcp: pathlib.Path):
    """产出 (path, size, mtime);目录结构异常(软链/非文件)一律跳过。"""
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
            yield f, st.st_size, st.st_mtime


def clean(data_root: pathlib.Path, days: int, max_gb: float, dry_run: bool) -> int:
    root = data_root.resolve()
    mcp = (root / "mcp").resolve()
    if not str(mcp).startswith(str(root)) or not mcp.is_dir():
        print(f"数据根下没有 mcp 目录:{mcp}", file=sys.stderr)
        return 2
    keep = referenced_names(root)
    cutoff = time.time() - days * 86400
    candidates = freed = 0
    for f, size, mtime in _iter_raw_files(mcp):
        if mtime >= cutoff or f.name in keep:
            continue
        candidates += 1
        freed += size
        if not dry_run:
            try:
                f.unlink()
            except OSError:
                candidates -= 1
                freed -= size
    verb = "将删除" if dry_run else "已删除"
    print(f"引用集: {len(keep)} 个文件名 | {verb} {candidates} 个、释放 {freed / 1048576:.1f} MB"
          f"(老于 {days} 天且未被引用;{'(dry-run,未动文件)' if dry_run else ''})")
    if max_gb > 0:
        enforce_cap(mcp, keep, max_gb, dry_run)
    return 0


def enforce_cap(mcp: pathlib.Path, keep: set[str], max_gb: float, dry_run: bool) -> None:
    """体积兜底:raw 总量超 max_gb 时,按 mtime 从最老的**未引用**文件删到上限内。

    与按龄清理同一原则:被 snapshots/runs/reports/chat-web 引用的文件永远不删;
    未引用的文件不问年龄,老了先走。引用集撑爆预算时只报数不硬删(那是产品要重新设计保留策略的信号)。
    """
    cap_bytes = int(max_gb * 1024**3)
    files = [(f, size, mtime) for f, size, mtime in _iter_raw_files(mcp)]
    total = sum(size for _, size, _ in files)
    if total <= cap_bytes:
        print(f"总量兜底: 当前 {total / 1048576:.1f} MB ≤ 上限 {max_gb} GB,无需追加清理")
        return
    unreferenced = sorted(
        ((mtime, size, f) for f, size, mtime in files if f.name not in keep),
        key=lambda t: t[0],
    )
    excess = total - cap_bytes
    removed = freed = 0
    for _, size, f in unreferenced:
        if freed >= excess:
            break
        if dry_run:
            freed += size
            removed += 1
            continue
        try:
            f.unlink()
        except OSError:
            continue
        freed += size
        removed += 1
    verb = "将追加删除" if dry_run else "已追加删除"
    after = (total - freed) / 1048576
    print(f"总量兜底: 原始 {total / 1048576:.1f} MB 超上限 {max_gb} GB | {verb} {removed} 个未引用文件、"
          f"释放 {freed / 1048576:.1f} MB,删后约 {after:.1f} MB"
          f"{'(dry-run,未动文件)' if dry_run else ''}")
    if freed < excess:
        print(f"总量兜底: ⚠️ 未引用文件已删尽仍超预算(引用集占用过大),剩余 {after:.1f} MB "
              f"—— 需要人工评估引用产物的保留策略", file=sys.stderr)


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
    ap = argparse.ArgumentParser(description="引用感知的取数缓存清理(只删未被快照/运行/报告/对话引用的老 raw 文件;"
                                             "超 --max-gb 时按龄兜底删未引用文件)+ 用量日志保留期")
    ap.add_argument("--data-root", default=".local", help="数据根(默认 .local;服务器上 /opt/vibe-research/.local)")
    ap.add_argument("--days", type=int, default=30, help="raw 缓存保留天数(默认 30)")
    ap.add_argument("--max-gb", type=float, default=0, help="raw 总量上限 GB(默认 0 = 不启用;超限按 mtime 从最老的未引用文件删到上限内)")
    ap.add_argument("--usage-days", type=int, default=90, help="用量日志保留天数(默认 90;0 = 不清理)")
    ap.add_argument("--dry-run", action="store_true", help="只统计不删")
    args = ap.parse_args()
    rc = clean(pathlib.Path(args.data_root), max(1, args.days), args.max_gb, args.dry_run)
    if args.usage_days > 0:
        clean_usage_logs(pathlib.Path(args.data_root), args.usage_days, args.dry_run)
    return rc


if __name__ == "__main__":
    sys.exit(main())
