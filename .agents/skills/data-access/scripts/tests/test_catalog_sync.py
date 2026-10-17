"""离线测试:CATALOG.md 里的端点清单与注册表一致(2026-10-17 补)。

背景:`datasources/README.md` 一直写着"完整目录由测试核对端点清单",但此前**没有任何测试
读 CATALOG.md** —— 全字节同步只在部署门禁(`deploy/preflight.sh` 第 2 步,重生成后比 md5)
里守,"改了注册表忘了重生成"要等部署时才炸。本测试把同一条不变量提前到 CI 与本机:

- 端点 id 集合两边一致(不重不漏);
- 首行"共 N 个"、顶层各层的标题数与注册表一致。

做法:只读 datasources/registry.json 与 datasources/CATALOG.md,**不执行子进程、不写任何文件**;
一次会真写的用法(重生成后比 md5)留给 preflight 第 2 步。
"""
from __future__ import annotations

import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
REPO = os.path.abspath(os.path.join(SCRIPTS, "..", "..", "..", ".."))
DATASOURCES = os.path.join(REPO, "datasources")


def _registry() -> dict:
    with open(os.path.join(DATASOURCES, "registry.json"), encoding="utf-8") as f:
        return json.load(f)


def _catalog_text() -> str:
    with open(os.path.join(DATASOURCES, "CATALOG.md"), encoding="utf-8") as f:
        return f.read()


def test_catalog_lists_every_endpoint_once():
    reg_ids = [e["id"] for e in _registry()["endpoints"]]
    listed = re.findall(r"^\| `([a-zA-Z0-9_-]+)` \|", _catalog_text(), flags=re.M)
    missing = sorted(set(reg_ids) - set(listed))
    extra = sorted(set(listed) - set(reg_ids))
    dup = sorted({i for i in listed if listed.count(i) > 1})
    assert not missing, f"CATALOG.md 少了注册表里的端点(忘了重生成):{missing} —— 跑 `python3 datasources/gen_catalog.py`"
    assert not extra, f"CATALOG.md 多了注册表里没有的端点(注册表删了没重生成?):{extra}"
    assert not dup, f"CATALOG.md 里端点重复出现:{dup}"
    assert len(listed) == len(reg_ids)


def test_catalog_header_counts_match_registry():
    reg = _registry()
    text = _catalog_text()
    n_eps = len(reg["endpoints"])
    assert re.search(rf"^# 数据源端点目录\(registry v[^)]*,共 {n_eps} 个\)", text, flags=re.M), \
        f"CATALOG.md 首行的端点计数不是 {n_eps}(忘了重生成?)"
    n_layers = len({e.get("layer", "其他") for e in reg["endpoints"]})
    assert len(re.findall(r"^## ", text, flags=re.M)) == n_layers, \
        f"CATALOG.md 的层标题数与注册表({n_layers} 层)不一致(忘了重生成?)"
