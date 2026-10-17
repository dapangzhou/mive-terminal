"""把 `datasources/registry_entries_fuyao.json` 的条目 **幂等合并**进 `datasources/registry.json`。

🔴 **为什么要有它**:`registry.json` 是多人 / 多路部署并行改的**单点**文件 —— 2026-10-16 它被
覆盖过多次,整条端点连着字段说明一起消失(页面上直接变成 missing 块)。所以这批端点的权威副本放在
`registry_entries_fuyao.json` 片段里,部署时用本脚本合并:只 upsert 片段里列出的 id,不碰别人的条目。

片段里有两块:
- `endpoints`:**完整条目**,整条 upsert;
- `updates`:**字段级补丁**(只写要改的字段,如 `{"id": ..., "notes": ...}`)——
  ⚠️ 整条替换会把片段里没写的字段(layer / title / function / mapper …)全部抹掉,
  2026-10-16 就这么丢过 3 条端点的字段,所以这里必须**按字段合并**。

用法(仓库根目录或任意位置均可):
    python3 datasources/merge_entries.py [--root <仓库根>] [--check]
    --check 只报告差异与字段完整性,不写文件(部署前的安全检查)。
合并后请重生成目录:`python3 datasources/gen_catalog.py`
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

FRAGMENT = "datasources/registry_entries_fuyao.json"
REGISTRY = "datasources/registry.json"


def merge(root: pathlib.Path, *, check: bool) -> int:
    frag_p, reg_p = root / FRAGMENT, root / REGISTRY
    if not frag_p.is_file() or not reg_p.is_file():
        print(f"找不到 {FRAGMENT} 或 {REGISTRY}(root={root})", file=sys.stderr)
        return 2
    frag = json.loads(frag_p.read_text(encoding="utf-8"))
    reg = json.loads(reg_p.read_text(encoding="utf-8"))

    by_id = {e.get("id"): i for i, e in enumerate(reg["endpoints"])}
    added: list[str] = []
    updated: list[str] = []
    for entry in frag.get("endpoints", []):
        i = by_id.get(entry["id"])
        if i is None:
            reg["endpoints"].append(entry)
            added.append(entry["id"])
        elif reg["endpoints"][i] != entry:
            reg["endpoints"][i] = entry
            updated.append(entry["id"])
    for patch in frag.get("updates", []):
        i = by_id.get(patch["id"])
        if i is None:
            print(f"⚠️ updates 里的 {patch['id']} 在 registry 里不存在,跳过")
            continue
        before = dict(reg["endpoints"][i])
        reg["endpoints"][i].update(patch)      # 字段级合并:只覆盖补丁里写了的键
        if reg["endpoints"][i] != before:
            updated.append(patch["id"])

    total = len(reg["endpoints"])
    layers = len({str(e.get("layer")) for e in reg["endpoints"]})
    print(f"新增 {len(added)}: {added}")
    print(f"更新 {len(updated)}: {updated}")
    bad = [e["id"] for e in reg["endpoints"] if not e.get("layer") or not e.get("function")]
    if bad:
        print(f"🔴 缺 layer / function 的条目:{bad}(别写回,先查片段)")
        return 1
    print("字段完整性: ok")
    print(f"注册表: {total} 个端点 / {layers} 层")
    if check:
        print("--check:未写文件")
        return 0
    reg_p.write_text(json.dumps(reg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="合并 registry_entries_fuyao.json → registry.json(幂等)")
    ap.add_argument("--root", default=str(pathlib.Path(__file__).resolve().parent.parent), help="仓库根目录")
    ap.add_argument("--check", action="store_true", help="只检查不写文件")
    args = ap.parse_args()
    return merge(pathlib.Path(args.root), check=args.check)


if __name__ == "__main__":
    sys.exit(main())
