#!/usr/bin/env python3
"""手册一致性检查（ATA 100 文档体系的本仓规则，2026-10-17）。

检查项：
  1. 章节文件齐全且编号连续（01–12 + 附录 A/B/C + 00 + README）；
  2. 每章标题编号与文件名一致；章首有控制块（章号/修订/适用版本），修订号在 00-20 有登记；
  3. 节号 `XX-MM` 属于本章、按 10 递增、不重复，且以 `XX-90 参考` 收尾；
  4. 00 的有效章节清单（LEP）列出全部章与附录；README 索引链接到全部文件；
  5. 交叉引用（`见 NN-MM` / `见附录 X`）指向存在的章/附录；
  6. 不出现西里尔字母（中文文档里常见的手误来源，如 а/a）。

用法：python3 docs/manual/check_manual.py     # 失败时 exit 1
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

MANUAL = Path(__file__).resolve().parent
CHAPTERS = list(range(1, 13))
APPENDICES = ["A", "B", "C"]


def fail(errors: list[str], msg: str) -> None:
    errors.append(msg)


def load(name: str) -> str:
    return (MANUAL / name).read_text(encoding="utf8")


def chapter_file(num: int) -> Path:
    hits = sorted(MANUAL.glob(f"{num:02d}-*.md"))
    if len(hits) != 1:
        raise FileNotFoundError(f"第 {num:02d} 章应有且只有一个 NN-*.md，实际 {[h.name for h in hits]}")
    return hits[0]


def appendix_file(letter: str) -> Path:
    hits = sorted(MANUAL.glob(f"appendix-{letter.lower()}-*.md"))
    if len(hits) != 1:
        raise FileNotFoundError(f"附录 {letter} 应有且只有一个 appendix-*.md，实际 {[h.name for h in hits]}")
    return hits[0]


def check_sections(errors: list[str], name: str, text: str, prefix: str) -> None:
    """节号：属于本章前缀、10 递增、不重复、以 90 参考收尾。"""
    rows = re.findall(r"^## ([0-9]{2}|[A-C])-([0-9]{2}) (.+)$", text, flags=re.M)
    if not rows:
        fail(errors, f"{name}: 找不到任何 `## {prefix}-MM` 节")
        return
    seen: list[int] = []
    for head, sec, title in rows:
        if head != prefix:
            fail(errors, f"{name}: 节 {head}-{sec} 不属于本章（应为 {prefix}）")
        n = int(sec)
        if n % 10 != 0:
            fail(errors, f"{name}: 节 {head}-{sec} 不是 10 的整数倍（ATA 节号按 10 步进）")
        if n in seen:
            fail(errors, f"{name}: 节 {head}-{sec} 重复")
        seen.append(n)
    if seen != sorted(seen):
        fail(errors, f"{name}: 节号未按递增排列：{seen}")
    if seen[-1] != 90:
        fail(errors, f"{name}: 最后一节应是 {prefix}-90 参考，实际 {prefix}-{seen[-1]:02d}")
    last_title = rows[-1][2]
    if "参考" not in last_title:
        fail(errors, f"{name}: {prefix}-90 的标题应包含「参考」")


def missionrevision_set(front: str) -> set[int]:
    nums = {int(m.group(1)) for m in re.finditer(r"^\|\s*R(\d+)\s*\|", front, flags=re.M)}
    return nums


def main() -> int:
    errors: list[str] = []
    readme = load("README.md")
    front = load("00-front-matter.md")
    revisions = missionrevision_set(front)
    if not revisions:
        fail(errors, "00: 00-20 修订记录里没有任何 `| R<n> |` 行")

    # 00 前置件
    if not re.match(r"^# 00 ", front):
        fail(errors, "00: 标题应为 `# 00 ...`")
    if "## 00-20 修订记录" not in front:
        fail(errors, "00: 缺 `## 00-20 修订记录`")
    if "## 00-30 有效章节清单" not in front:
        fail(errors, "00: 缺 `## 00-30 有效章节清单`")
    check_sections(errors, "00-front-matter.md", front, "00")
    if "章号 00" not in front or "适用版本" not in front:
        fail(errors, "00: 章首控制块缺「章号 00 / 适用版本」")

    files = [Path("00-front-matter.md")]
    for n in CHAPTERS:
        p = chapter_file(n)
        files.append(p)
    for a in APPENDICES:
        files.append(appendix_file(a))

    # 每章
    for n in CHAPTERS:
        p = chapter_file(n)
        text = load(p.name)
        if not re.match(rf"^# {n:02d} ", text):
            fail(errors, f"{p.name}: 标题应为 `# {n:02d} ...`")
        head = text.splitlines()[0:5]
        block = "\n".join(head)
        if f"章号 {n:02d}" not in block:
            fail(errors, f"{p.name}: 章首控制块缺 `章号 {n:02d}`")
        m = re.search(r"修订 R(\d+)", block)
        if not m:
            fail(errors, f"{p.name}: 章首控制块缺 `修订 R<n>`")
        elif int(m.group(1)) not in revisions:
            fail(errors, f"{p.name}: 修订 R{m.group(1)} 未在 00-20 登记")
        if "适用版本" not in block:
            fail(errors, f"{p.name}: 章首控制块缺 `适用版本`")
        check_sections(errors, p.name, text, f"{n:02d}")

    # 附录
    for a in APPENDICES:
        p = appendix_file(a)
        text = load(p.name)
        if not re.match(rf"^# 附录 {a} ", text):
            fail(errors, f"{p.name}: 标题应为 `# 附录 {a} ...`")
        if "适用版本" not in "\n".join(text.splitlines()[0:5]):
            fail(errors, f"{p.name}: 章首控制块缺 `适用版本`")
        check_sections(errors, p.name, text, a)

    # 有效章节清单 + README 索引（00 本身就是前置件清单的载体，不要求自我登记）
    for p in files:
        if p.name != "00-front-matter.md" and p.name not in front:
            fail(errors, f"00-30 有效章节清单缺 {p.name}")
        if p.name not in readme:
            fail(errors, f"README 章节索引缺 {p.name}")

    # 交叉引用
    for p in files + [Path("README.md")]:
        text = load(p.name)
        for ch, sec in re.findall(r"见\s*(\d{2})-(\d{2})", text):
            n = int(ch)
            if n != 0 and n not in CHAPTERS:
                fail(errors, f"{p.name}: 交叉引用 {ch}-{sec} 指向不存在的章")
            if n == 0 and ch != "00":
                fail(errors, f"{p.name}: 非法章号 {ch}")
        for letter in re.findall(r"见附录\s*([A-Z])", text):
            if letter not in APPENDICES:
                fail(errors, f"{p.name}: 交叉引用 附录 {letter} 不存在")

    # 字符体检：西里尔字母（与拉丁字母同形，最容易混进来）
    for p in files + [Path("README.md")]:
        text = load(p.name)
        bad = sorted({ch for ch in text if "\u0400" <= ch <= "\u04FF"})
        if bad:
            fail(errors, f"{p.name}: 出现西里尔字母 {bad}（常见手误）")

    if errors:
        print("✖ 手册检查失败：")
        for e in errors:
            print("  -", e)
        return 1
    print(f"✅ 手册检查通过：{len(files)} 个受控文件，修订 R{max(revisions)}，编号/引用/修订记录一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
