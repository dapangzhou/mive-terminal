"""航运运价(注册表第 13 层产业温度计的出口维度):上海航运交易所公开的集装箱运价指数。

为什么算产业信号:集装箱运价是**出口景气的价格侧读数** —— 舱位供需直接定价,比出口金额更早、
更贴近边际变化(出口金额还要过一遍价格与结构)。对出海链(家电 / 跨境电商 / 光伏组件 / 汽车出口 /
集运公司本身)是上游温度;对 AI 算力链只在"整机与设备出海"这一层相关,别当算力需求的代理。

数据源:上海航运交易所(www.sse.net.cn)站内 JSON 接口,零鉴权:
  GET /index/getIndexData?indexType={scfi|ccfi|scfis}
返回 {curDate, lastIndex{…}, curIndex{…}} —— **当期与上一期两套值**,官方页面表格的「上期 / 本期 / 涨跌」
就是由这两套值渲染的(2026-10-15 实测:接口直接给结构化数值,页面 HTML 里反而没有数字)。

三个指数(都是官方发布口径):
  · SCFI  上海出口集装箱运价指数(每周五发布;综合指数 + 分航线)。⚠️ 分航线字段是匿名键 l1..l31,
          官方接口不给标签映射 —— **不猜**,只取综合。
  · CCFI  中国出口集装箱运价指数(每周五发布;综合 + 分航线 s01..s14 同为匿名键 → 只取综合)。
  · SCFIS 上海出口集装箱结算运价指数(每周一发布;具名字段 eu=欧洲、uswc=美西 ——
          这两条是**集运指数(欧线)期货的结算标的**,单独取)。

可达性(2026-10-15 实测):`www.sse.net.cn` **首尔直连 15 秒超时、境内(上海)0.1 秒可达**
→ 本端点标 `egress: "cn"` 走境内中继取数(见 deploy/relay/README.md);别改回本机直连。

🔴 读法护栏(原样进证据 note,报告里必须与数字同段):
  · 这是**运价指数**不是某家公司的运费收入;综合指数按固定权重合成,单条航线的变化会被别的航线摊薄;
  · 周频发布(SCFI/CCFI 每周五、SCFIS 每周一),与日频行情不是同一节奏,「上期」可能隔着一周甚至一个长假;
  · 现货运价受季节性(旺季附加费 / 停航挺价)影响大,单周涨跌不等于趋势;
  · 分航线匿名键不经猜测——只用官方给出标签的读数(综合 + SCFIS 具名航线)。

纪律:逐指数隔离失败,全失败才抛;解析不出数值 = 结构变了必须抛(不当"没数据");涨跌一律带基点日期。
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from sources._http import http_get

SSE_INDEX = "https://www.sse.net.cn/index/getIndexData"
SH = ZoneInfo("Asia/Shanghai")
# (key, indexType, 字段名, 展示名, 发布节奏)
SERIES: list[tuple[str, str, str, str, str]] = [
    ("SCFI", "scfi", "t", "上海出口集装箱运价指数(SCFI)·综合", "每周五"),
    ("CCFI", "ccfi", "t", "中国出口集装箱运价指数(CCFI)·综合", "每周五"),
    ("SCFIS_EU", "scfis", "eu", "上海出口集装箱结算运价指数(SCFIS)·欧洲航线", "每周一"),
    ("SCFIS_USWC", "scfis", "uswc", "上海出口集装箱结算运价指数(SCFIS)·美西航线", "每周一"),
]
INDEX_LABEL = {"scfi": "SCFI", "ccfi": "CCFI", "scfis": "SCFIS"}
FREIGHT_GUARD = ("读法:这是**运价指数**不是某家公司的运费收入(综合指数按固定权重合成,单航线变化会被摊薄);"
                 "周频发布(SCFI/CCFI 每周五、SCFIS 每周一),上期可能隔一周甚至一个长假,别按日频读;"
                 "现货运价季节性(旺季附加费 / 停航挺价)很强,单周涨跌不等于趋势;"
                 "分航线匿名键不经猜测,只用官方给出标签的读数")


class ShippingError(RuntimeError):
    pass


def _sh_today(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(SH)).strftime("%Y-%m-%d")


def _num(v: object) -> Optional[float]:
    """指数值:必须是有限正数(0 / null 都按"没有"处理 —— 官方在停更假日会给 0.0,那是缺值不是归零)。"""
    if not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f > 0 else None


def container_freight_index(now: Optional[datetime] = None) -> dict:
    """SCFI / CCFI 综合 + SCFIS 欧洲 / 美西(上海航交所站内接口)。逐指数隔离,全失败才抛。"""
    today = _sh_today(now)
    cache: dict[str, dict] = {}
    failed: dict[str, str] = {}   # 同一 indexType 的取数失败只犯一次:两条 SCFIS 航线共用一份响应
    raw_by_idx: dict[str, Optional[str]] = {}
    items, errors = [], []
    for key, idx, field, label, cadence in SERIES:
        try:
            if idx in failed:
                raise ShippingError(failed[idx])
            if idx not in cache:
                r = http_get(SSE_INDEX, params={"indexType": idx},
                             headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
                             timeout=25, ext="json")
                if r.status_code >= 400:
                    raise ShippingError(f"HTTP {r.status_code}")
                doc = r.json()
                if not isinstance(doc, dict) or not isinstance(doc.get("curIndex"), dict):
                    raise ShippingError("响应里没有 curIndex(结构变了)")
                cache[idx] = doc
                raw_by_idx[idx] = getattr(r, "_vra_raw_ref", None)
            doc = cache[idx]
            cur = doc.get("curIndex") or {}
            last = doc.get("lastIndex") or {}
            v = _num(cur.get(field))
            if v is None:
                raise ShippingError(f"当期 {field} 不是正数(结构变了或该期没有读数)")
            v0 = _num(last.get(field))
            cur_date = str(cur.get("mdate") or doc.get("curDate") or "").strip() or None
            prev_date = str(last.get("mdate") or doc.get("lastDate") or "").strip() or None
            chg_pct = round((v / v0 - 1) * 100, 2) if (v0 and v0 > 0) else None
            items.append({
                "key": key, "index": INDEX_LABEL.get(idx, idx.upper()), "label": label, "cadence": cadence,
                "value": round(v, 4), "prev": round(v0, 4) if v0 else None, "chg_pct": chg_pct,
                "date": cur_date, "prev_date": prev_date,
                "unit": "点", "raw_ref": raw_by_idx.get(idx), "source_url": SSE_INDEX + f"?indexType={idx}",
            })
        except Exception as e:  # noqa: BLE001 — 逐指数隔离
            msg = f"{type(e).__name__}: {str(e)[:140]}"
            if idx not in cache:
                failed.setdefault(idx, msg)   # 同一份响应的失败记忆(SCFIS 两条航线不再各打一次网)
            errors.append(f"{key}: {msg}")
    if not items:
        raise ShippingError("运价指数全部失败:" + "; ".join(errors))
    return {"today": today, "items": items, "errors": errors,
            "source": "上海航运交易所(sse.net.cn)站内公开接口(零鉴权;境内可达,经 egress=cn 中继取数)",
            "guard": FREIGHT_GUARD}
