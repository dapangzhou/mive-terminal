#!/usr/bin/env python3
"""端点取数耗时诊断（在服务器上跑）。

⚠️ 本脚本**只访问本机回环上的编排器 API**（http://127.0.0.1:8765），这是它的既定目标，
   不接受任何外部输入或用户提供的地址：地址由下面的常量拼出，且路径必须是以 "/" 开头的固定路径。
   不做任何重定向跟随。token 从数据根的 api.token 读，不出现在命令行。

用法: python3 deploy/diagnostics/endpoint-timings.py [endpoint ...]
不带参数时用每日复盘页默认的那批端点。
"""
import concurrent.futures
import json
import sys
import time
import urllib.error
import urllib.request

# 本机 API 的固定地址（协议 / 主机 / 端口都是常量；不回环以外的地方发请求）
API_SCHEME, API_HOST, API_PORT = "http", "127.0.0.1", 8765
TOKEN_FILE = "/opt/vibe-research/.local/api.token"
FETCH_PATH = "/fetch"
DEFAULT = [
    "em_limit_up_sentiment", "em_zt_pool", "em_yzt_pool", "ths_hot_reason", "em_daily_dragon_tiger",
    "em_market_breadth", "em_board_fund_flow", "em_turnover_rank", "em_market_trend", "em_market_margin",
    "index_valuation", "chinabond_yield_curve", "gpu_rent_thermometer", "tw_monthly_revenue",
    "dram_spot_thermo", "cn_commodity_futures", "hiring_anchor_signal", "techmeme_headlines",
    "rss_news", "cls_telegraph", "em_industry_comparison",
]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """跳转一律不跟随。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def api_url(path: str) -> str:
    """按固定常量拼本机 API 地址；path 只允许写死的绝对路径形式。"""
    if not path.startswith("/") or ".." in path or "://" in path:
        raise SystemExit(f"非法路径:{path!r}")
    return f"{API_SCHEME}://{API_HOST}:{API_PORT}{path}"


def fetch_one(endpoint: str, token: str, timeout: int = 60) -> dict:
    body = json.dumps({"endpoint": endpoint, "symbol": "600519"}).encode()
    req = urllib.request.Request(api_url(FETCH_PATH), data=body, method="POST", headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
    })
    opener = urllib.request.build_opener(_NoRedirect)
    t0 = time.time()
    try:
        with opener.open(req, timeout=timeout) as resp:
            doc = json.loads(resp.read().decode())
        return {"id": endpoint, "s": round(time.time() - t0, 2), "code": resp.status,
                "cached": doc.get("cached"), "exit": doc.get("exit_code"),
                "err": (doc.get("error") or "")[:40]}
    except urllib.error.HTTPError as e:
        try:
            doc = json.loads(e.read().decode())
        except Exception:
            doc = {}
        return {"id": endpoint, "s": round(time.time() - t0, 2), "code": e.code, "err": (doc.get("error") or "")[:40]}
    except Exception as e:  # 超时 / 连接失败
        return {"id": endpoint, "s": round(time.time() - t0, 2), "code": None, "err": type(e).__name__}


def main() -> int:
    ids = sys.argv[1:] or DEFAULT
    token = open(TOKEN_FILE, encoding="utf-8").read().strip()
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        rows = list(pool.map(lambda i: fetch_one(i, token), ids))
    for r in sorted(rows, key=lambda r: -(r["s"] or 0)):
        print(f"{r['s']:7.2f}s  code={str(r['code']):4s} cached={str(r.get('cached')):5s} "
              f"exit={str(r.get('exit')):5s} {r['id']:28s} {r['err']}")
    slow = [r for r in rows if (r["s"] or 0) > 10]
    print(f"\n合计 {len(rows)} 个端点, >10s 的 {len(slow)} 个")
    return 0


if __name__ == "__main__":
    sys.exit(main())
