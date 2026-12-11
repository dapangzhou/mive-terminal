#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美股盘面雷达 · 总调度
一次跑完: 采集 → 同花顺校验 → 分析 → HTML 报告

用法:
  python3 scripts/run.py                 # 全流程
  python3 scripts/run.py --no-crosscheck # 跳过同花顺（未运行时自动跳过）
  python3 scripts/run.py --open          # 完成后打开 HTML
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import subprocess
import sys
from zoneinfo import ZoneInfo

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS)
LOG_DIR = os.path.join(ROOT, "logs")
CN = ZoneInfo("Asia/Shanghai")
ET = ZoneInfo("America/New_York")

sys.path.insert(0, SCRIPTS)


def log(msg: str) -> None:
    os.makedirs(LOG_DIR, exist_ok=True)
    line = f"[{dt.datetime.now(CN):%Y-%m-%d %H:%M:%S}] {msg}"
    print(line, flush=True)
    with open(os.path.join(LOG_DIR, "run.log"), "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def is_us_trading_day(now_et: dt.datetime) -> bool:
    """工作日判断（不含美股节假日日历；节假日会取到前一日收盘，报告仍可生成）"""
    return now_et.weekday() < 5


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-crosscheck", action="store_true")
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--force", action="store_true", help="非交易日也运行")
    args = ap.parse_args()

    now_et = dt.datetime.now(ET)
    if not args.force and not is_us_trading_day(now_et):
        log(f"美东 {now_et:%Y-%m-%d} 为周末，跳过（--force 可强制运行）")
        return 0

    stamp = dt.datetime.now(CN).strftime("%Y-%m-%d_%H%M")
    analysis_json = os.path.join(ROOT, "data", f"analysis_{stamp}.json")
    cross_json = os.path.join(ROOT, "data", f"crosscheck_{stamp}.json")

    # 1) 采集
    log("步骤 1/4 采集盘面")
    rc = subprocess.run([sys.executable, os.path.join(SCRIPTS, "collect.py")]).returncode
    if rc != 0:
        log(f"采集失败 rc={rc}")
        return rc

    # 2) 同花顺交叉校验（可选，失败不阻断）
    cross_result = None
    if not args.no_crosscheck:
        log("步骤 2/4 同花顺交叉校验")
        try:
            import ths_crosscheck as tc
            import mive_client as mc
            reading = tc.read()
            if reading.code:
                quote = mc.quote(reading.code)
                cross_result = tc.cross_check(quote)
                with open(cross_json, "w", encoding="utf-8") as fh:
                    json.dump(cross_result, fh, ensure_ascii=False, indent=1)
                log(f"校验 {'通过' if cross_result['passed'] else '存在偏差'}：{reading.code} 同花顺={reading.price} mive={quote.get('price')}")
            else:
                log("同花顺未读到选中标的，跳过校验")
        except Exception as exc:
            log(f"交叉校验跳过：{exc}")
    else:
        log("步骤 2/4 已按参数跳过")

    # 3) 分析
    log("步骤 3/4 规则分析")
    rc = subprocess.run([
        sys.executable, os.path.join(SCRIPTS, "analyze.py"), "--json-out", analysis_json
    ], capture_output=True, text=True)
    if rc.returncode != 0:
        log(f"分析失败: {rc.stderr[-400:]}")
        return rc.returncode

    # 4) HTML
    log("步骤 4/4 生成 HTML")
    cmd = [sys.executable, os.path.join(SCRIPTS, "html_report.py"), "--analysis", analysis_json]
    if cross_result:
        cmd += ["--crosscheck", cross_json]
    rc = subprocess.run(cmd, capture_output=True, text=True)
    if rc.returncode != 0:
        log(f"HTML 生成失败: {rc.stderr[-400:]}")
        return rc.returncode
    html_path = rc.stdout.strip().splitlines()[-1]

    log(f"完成：{html_path}")
    if args.open:
        subprocess.run(["open", html_path])
    print(html_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
