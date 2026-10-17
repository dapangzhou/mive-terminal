"""A 股产业背景(注册表第 23 层):**中国宏观月报** + **机构调研热度** —— 产业温度的两层背景。

两个端点(2026-10-16 新增;来源 = 东财数据中心,零鉴权、首尔实测可达;失败语义沿用 eastmoney 那层):

  - `cn_macro_dashboard`:统计局口径的月度宏观 —— **PMI(制造业 / 非制造业)· PPI · CPI · GDP**,各取近 24 个月。
    为什么放在产业信号里:制造业 PMI 是产业景气的**总量温度计**,PPI 是工业品价格(上游景气的价格面);
    看单条产业链的读数(GPU 租金 / 存储现货 / 台系营收 / 期货)时,需要这两根"背景线"判断是行业自身还是总量。
    🔴 口径:全部是**国家统计局**口径(经东财转发),月度、且**有修订与滞后**;
    PMI 以 50 为荣枯线(高于 50 是扩张);PPI/CPI 同比、GDP 为累计同比,单位都是 %。

  - `cn_institution_survey`:机构调研热度 —— 近 N 个交易日的调研记录聚合:记录数 / 涉及公司数 / 机构去重数 / 被调研最多的公司。
    为什么算信号:调研是机构注意力的**前置行为**(先去看,再定价);A 股披露口径独特(调研纪要公告),零鉴权可取。
    🔴 口径与陷阱:记录 = 一家机构 × 一家公司 × 一次(同一天多家机构去同一家 = 多条);
    公告披露有滞后(按 RECEIVE_START_DATE 归日,公告日可能晚几天);**调研 ≠ 买入**,也不是任何形式的推荐;
    机构类型字段是**数字码**(东财未给字典)⇒ 本层不做"基金 / 券商 / 私募"的拆解,只给机构名去重数。
    ⚠️ 实测:这张报表**大页会被限流**(pageSize≥100 易回 9701 服务器繁忙),所以固定 pageSize=50 分页;
    页数上限 8 页(400 条),取不满就在 notes 里说明 —— 宁可少几家公司,不要拿半天前的缓存冒充全量。

纪律:逐项隔离失败(一张宏观表失败不影响其它),全失败才抛;字段解析不出 = 结构变了必须抛(不当"没有数据")。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from sources.eastmoney import eastmoney_datacenter

SH = ZoneInfo("Asia/Shanghai")

MACRO_GUARD = ("读法:这四条都是**国家统计局口径**(经东财转发),月度、有滞后与修订;PMI 以 50 为荣枯线"
               "(>50 扩张 / <50 收缩);PPI 是工业品出厂价格(上游景气的价格面)、CPI 是居民消费价格,"
               "两者同比口径、单位 %;GDP 为累计同比;宏观是**背景**,不能替一条产业链自身的读数下结论")
SURVEY_GUARD = ("读法:一条记录 = 一家机构 × 一家公司 × 一次调研(同日多家机构去同一家 = 多条),"
                "**不是「多少家机构看好」**;公告披露有滞后(按接待日归日);调研是注意力前置行为,"
                "**不是买入信号、不构成任何建议**;机构类型码未映射,本层不拆基金 / 券商 / 私募")

MACRO_MONTHS = 24
SURVEY_DAYS = 1          # 回看自然日:默认**只看最近一天** —— 实测这张报表每页要 ~9 秒,
                         # 覆盖一周要 8 页以上(还会触到页数上限、Top 榜被截断成"最近几天的样本"),
                         # 一天 ≈ 3 页、当天记录**完整**,读数是"最近一天的机构调研",口径干净
SURVEY_PAGE_SIZE = 50    # 🔴 别加大:≥100 实测开始被限流(9701 服务器繁忙)
SURVEY_MAX_PAGES = 5


class CnContextError(RuntimeError):
    pass


def _sh_today(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(SH)).strftime("%Y-%m-%d")


def _num(v: object) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) else None


def _series(report: str, fields: dict[str, str], months: int = MACRO_MONTHS) -> tuple[list[dict], list[str]]:
    """取一张宏观表最近 N 期 → [{period, 各字段}] 按时间升序。逐表隔离(失败返回空 + 原因)。"""
    try:
        rows = eastmoney_datacenter(report, page_size=max(2, int(months)), sort_columns="REPORT_DATE", sort_types="-1")
        out = []
        for r in reversed(rows):                       # 接口给的是倒序 ⇒ 反转成升序(图上左旧右新)
            period = str(r.get("TIME") or "").strip()
            pt = {"period": period}
            for key, label in fields.items():
                pt[label] = _num(r.get(key))
            if period and any(v is not None for k, v in pt.items() if k != "period"):
                out.append(pt)
        if not out:
            return [], [f"{report}: 近 {months} 期里没有可用数值(字段名可能变了)"]
        return out, []
    except Exception as e:  # noqa: BLE001
        return [], [f"{report}: {type(e).__name__}: {str(e)[:140]}"]


def cn_macro_dashboard(months: int = MACRO_MONTHS, now: Optional[datetime] = None) -> dict:
    """中国宏观月报:PMI(制造 / 非制造)· PPI · CPI · GDP 的最新值与近 N 期走势。逐表隔离,全失败才抛。"""
    today = _sh_today(now)
    specs = (
        ("PMI", "RPT_ECONOMY_PMI", {"MAKE_INDEX": "manufacturing", "NMAKE_INDEX": "non_manufacturing",
                                    "MAKE_SAME": "manufacturing_yoy_pct"}),
        # PPI 的 BASE_ACCUMULATE 是"上年同期=100"的**指数**(实测 102.3),不是百分比 ⇒ 不收,免得被当同比读数
        ("PPI", "RPT_ECONOMY_PPI", {"BASE_SAME": "yoy_pct"}),
        ("CPI", "RPT_ECONOMY_CPI", {"NATIONAL_SAME": "yoy_pct", "NATIONAL_SEQUENTIAL": "mom_pct"}),
        ("GDP", "RPT_ECONOMY_GDP", {"SUM_SAME": "yoy_pct", "SECOND_SAME": "industry_yoy_pct",
                                    "THIRD_SAME": "service_yoy_pct"}),
    )
    items, errors = [], []
    for name, report, fields in specs:
        series, errs = _series(report, fields, months)
        errors.extend(errs)
        if series:
            latest = series[-1]
            items.append({"name": name, "period": latest["period"], "latest": {k: v for k, v in latest.items() if k != "period"},
                          "series": series, "n_points": len(series)})
    if not items:
        raise CnContextError("中国宏观:四张表一个都没取到:" + "; ".join(errors)[:200])
    return {"today": today, "months": int(months), "items": items, "errors": errors,
            "source": "东财数据中心(国家统计局口径转发):RPT_ECONOMY_PMI / PPI / CPI / GDP",
            "guard": MACRO_GUARD}


def cn_institution_survey(days: int = SURVEY_DAYS, now: Optional[datetime] = None) -> dict:
    """机构调研热度:近 N 个自然日的调研记录聚合。**小页分页**(大页会被限流),页数用尽要说明。"""
    today = _sh_today(now)
    start = (date.fromisoformat(today) - timedelta(days=int(days))).isoformat()
    rows: list[dict] = []
    errors: list[str] = []
    truncated = False
    for page in range(1, SURVEY_MAX_PAGES + 1):
        try:
            got = eastmoney_datacenter("RPT_ORG_SURVEY", page_size=SURVEY_PAGE_SIZE, page=page,
                                       sort_columns="RECEIVE_START_DATE", sort_types="-1",
                                       filter_str=f"(RECEIVE_START_DATE>='{start}')(RECEIVE_START_DATE<='{today}')")
        except Exception as e:  # noqa: BLE001 — 某页失败:已拿到的照常用,并把原因说出来
            errors.append(f"第 {page} 页: {type(e).__name__}: {str(e)[:120]}")
            break
        if not got:
            break
        rows.extend(got)
        if len(got) < SURVEY_PAGE_SIZE:
            break
        if page == SURVEY_MAX_PAGES:
            truncated = True

    if not rows:
        raise CnContextError("机构调研:近 %d 天一条记录都没有(试过 %d 页)%s"
                            % (int(days), SURVEY_MAX_PAGES, (";" + "; ".join(errors)[:160]) if errors else ""))
    if truncated:
        errors.append(f"记录超过 {SURVEY_MAX_PAGES * SURVEY_PAGE_SIZE} 条(页数上限),下面的合计与榜单**只覆盖已取到的部分**")

    by_company: dict[str, dict] = {}
    orgs: set[str] = set()
    for r in rows:
        code = str(r.get("SECURITY_CODE") or "").strip()
        if not code:
            continue
        c = by_company.setdefault(code, {"code": code, "name": str(r.get("SECURITY_NAME_ABBR") or code),
                                         "records": 0, "orgs": set(), "first": "", "last": ""})
        c["records"] += 1
        org = str(r.get("RECEIVE_OBJECT") or "").strip()
        if org:
            c["orgs"].add(org)
            orgs.add(org)
        d = str(r.get("RECEIVE_START_DATE") or "")[:10]
        if d:
            c["first"] = min(c["first"] or d, d)
            c["last"] = max(c["last"] or d, d)
    top = sorted(
        ({"code": c["code"], "name": c["name"], "records": c["records"], "orgs": len(c["orgs"]),
          "first": c["first"], "last": c["last"]} for c in by_company.values()),
        key=lambda x: (-x["records"], -x["orgs"]))[:15]

    return {"today": today, "window_days": int(days), "window_start": start,
            "records": len(rows), "companies": len(by_company), "orgs": len(orgs),
            "pages": (len(rows) + SURVEY_PAGE_SIZE - 1) // SURVEY_PAGE_SIZE, "truncated": truncated,
            "top": top, "errors": errors,
            "source": "东财数据中心 RPT_ORG_SURVEY(零鉴权;机构调研公告)",
            "guard": SURVEY_GUARD}
