#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
同花顺交叉校验（macOS 客户端）

同花顺是沙盒 App，无本地 API、无 AppleScript 字典；
但 AX（辅助功能）可读：
  - 当前选中标的：名称 / 代码 / 现价 / 涨跌
  - 关联指数（道指等）
  - 左侧 A 股指数条（沪指/深指/创指）

用途：作为**第二数据源**校验 mive/腾讯报价是否偏离，
不承担批量取数（自绘表格无法逐行读取）。

依赖：系统已授予 Qoder「辅助功能」权限。
"""

from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass, asdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN_DIR = os.path.join(ROOT, "scripts", "bin")
BIN_PATH = os.path.join(BIN_DIR, "ths_ax")
SRC_PATH = os.path.join(BIN_DIR, "ths_ax.swift")


SWIFT_SRC = r'''
import Cocoa
import ApplicationServices

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success { return v }
    return nil
}
func children(_ el: AXUIElement) -> [AXUIElement] {
    (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}
var texts: [String] = []
func walk(_ el: AXUIElement, _ depth: Int) {
    if depth > 9 { return }
    if let r = attr(el, kAXRoleAttribute) as? String, r == "AXStaticText" {
        if let v = attr(el, kAXValueAttribute) {
            let s = "\(v)".trimmingCharacters(in: .whitespacesAndNewlines)
            if !s.isEmpty && s != "missing value" { texts.append(s) }
        }
    }
    for c in children(el) { walk(c, depth + 1) }
}
let apps = NSWorkspace.shared.runningApplications.filter { ($0.bundleIdentifier ?? "") == "cn.com.10jqka.macstockPro" }
guard let app = apps.first else { print("__NOT_RUNNING__"); exit(2) }
let axApp = AXUIElementCreateApplication(app.processIdentifier)
var winsRef: CFTypeRef?
AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &winsRef)
if let wins = winsRef as? [AXUIElement] {
    for w in wins { walk(w, 0) }
}
for t in texts { print(t) }
'''


@dataclass
class THSReading:
    name: str | None = None
    code: str | None = None
    price: float | None = None
    change: float | None = None
    change_pct: float | None = None
    related_index: str | None = None
    raw: list[str] | None = None


_PRICE_LINE = re.compile(
    r"^(?P<price>[\d,]+\.?\d*)\s*(?P<arrow>[↑↓▲▼])\s*(?P<change>[+-][\d,]+\.?\d*)\s*(?P<pct>[+-][\d.]+)%"
)


def _ensure_binary() -> str:
    """预编译 Swift 读取器，避免每次 8 秒编译耗时"""
    if os.path.exists(BIN_PATH):
        return BIN_PATH
    os.makedirs(BIN_DIR, exist_ok=True)
    with open(SRC_PATH, "w", encoding="utf-8") as fh:
        fh.write(SWIFT_SRC)
    proc = subprocess.run(
        ["swiftc", "-O", SRC_PATH, "-o", BIN_PATH],
        capture_output=True, text=True, timeout=300,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"编译 AX 读取器失败: {(proc.stderr or '')[-300:]}")
    return BIN_PATH


def read() -> THSReading:
    """调用预编译的 AX 读取器获取同花顺当前界面文本"""
    binary = _ensure_binary()
    proc = subprocess.run([binary], capture_output=True, text=True, timeout=45)
    if proc.returncode == 2 or "__NOT_RUNNING__" in proc.stdout:
        raise RuntimeError("同花顺未运行")
    if proc.returncode != 0:
        err = (proc.stderr or "").strip().splitlines()
        raise RuntimeError(f"AX 读取失败: {err[-1] if err else 'unknown'}")

    texts = [x.strip() for x in proc.stdout.splitlines() if x.strip()]
    return parse(texts)


def parse(texts: list[str]) -> THSReading:
    reading = THSReading(raw=texts)

    # 代码：2~6 位大写字母（美股）或 6 位数字
    code_idx = None
    for i, t in enumerate(texts):
        if re.fullmatch(r"[A-Z]{1,6}(\.[A-Z])?", t) and i > 0:
            reading.code = t
            reading.name = texts[i - 1]
            code_idx = i
            break
        if re.fullmatch(r"\d{6}", t):
            reading.code = t
            reading.name = texts[i - 1] if i > 0 else None
            code_idx = i
            break

    # 价格行：紧跟代码之后
    if code_idx is not None:
        for t in texts[code_idx + 1: code_idx + 4]:
            m = _PRICE_LINE.match(t)
            if m:
                reading.price = float(m.group("price").replace(",", ""))
                reading.change = float(m.group("change").replace(",", ""))
                reading.change_pct = float(m.group("pct"))
                break

    # 关联指数
    for t in texts:
        if t.startswith("关联指数"):
            reading.related_index = t
            break

    return reading


def cross_check(mive_quote: dict) -> dict:
    """把同花顺读数与 mive 报价对比，返回偏差与结论"""
    ths = read()
    out = {
        "ths": asdict(ths),
        "mive": {
            "symbol": mive_quote.get("symbol"),
            "price": mive_quote.get("price"),
            "change_pct": mive_quote.get("change_pct"),
        },
        "checks": [],
    }
    checks = out["checks"]

    if ths.code and mive_quote.get("symbol"):
        same = ths.code.upper() == str(mive_quote["symbol"]).upper()
        checks.append({"item": "标的一致性", "ok": same, "detail": f"同花顺={ths.code} mive={mive_quote['symbol']}"})
    else:
        checks.append({"item": "标的一致性", "ok": False, "detail": "同花顺未读到代码（可能未选中标的）"})

    if isinstance(ths.price, (int, float)) and isinstance(mive_quote.get("price"), (int, float)):
        diff = ths.price / mive_quote["price"] - 1
        checks.append({
            "item": "价格偏差",
            "ok": abs(diff) < 0.003,
            "detail": f"同花顺={ths.price} mive={mive_quote['price']} 差={diff*100:+.3f}%",
        })

    out["passed"] = all(c["ok"] for c in checks) if checks else False
    return out


if __name__ == "__main__":
    import json
    import sys
    try:
        r = read()
        print(json.dumps(asdict(r), ensure_ascii=False, indent=1))
    except Exception as exc:
        print(f"[同花顺] {exc}", file=sys.stderr)
        raise SystemExit(1)
