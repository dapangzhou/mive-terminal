# 06 研究引擎与计算

> 章号 06 ｜ 修订 R2 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## 06-10 研究流水线（六阶段）

阶段名由垂类插件提供（Core 只按序执行）：`profile → financials → estimates → valuation → risk → report`。

| 阶段 | 必需取数（legacy 口径） | 产出 |
|---|---|---|
| profile | `fetch_profile`、`fetch_quote`、`fetch_trade_calendar` | 标的画像与行情底座 |
| financials | `fetch_financials` | 三大表与关键财务指标 |
| estimates | `fetch_estimates` | 一致预期与分歧 |
| valuation | 可选 `fetch_pe_history` | 估值与历史分位 |
| risk | 可选 `fetch_announcements`、`fetch_kline` | 风险事件、公告、走势 |
| report | —（汇总） | `report.md` + 证据与计算清单 |

- 每阶段有 validator（产物存在、账本记录、证据数）；阶段状态 `complete|incomplete|skipped|failed`。
- 研究运行是**独立进程**：重启 API 不连坐（`KillMode=process`）；失联由收尸器接管（04-40）。
- 产物：`runs/<id>/` 下 `control.json`、事件流、`fetch/*.json`、`raw/`、阶段总结、`report.md`。
- 取消：进程组终止 + 回写确认；查询取消状态走 control 记录。

## 06-20 数字核对与报告

研究结论中的每个数字都要能被证据支持。三层：

1. **证据层**：取数信封的证据（字段、值、单位、期间、`raw_ref`）。
2. **计算层**：`calc` 的输出带口径与单位；工具调用结果原样进报告。
3. **数字闸门**（`number_gate.ts` / `number_fidelity.ts`）：报告里出现、但证据与计算都支持不了的数字
   会被标注为"未核实"或触发返工；单位/量级（万/亿/百万/billion/百分点）、区间（31.2%–35.8%）、
   算式（≈）按写出来的位数与单位核对。v2.2.1 修了下标单位、区间共用单位、≈ 放宽过度等 4 类问题
   （见 11-20）。

报告与证据查看器：`/runs/<id>/report`、`/runs/<id>/viewer`（Cookie 白名单内的只读 GET）。

## 06-30 计算库与回测

| 组件 | 说明 | 契约 |
|---|---|---|
| `calc/` | 估值、指标、财务比率等纯计算（python）。**两个入口**：`calc/cli.py`（研究线程的「确定性计算」工具与 validator 复算；SPEC 的 24 个函数全量可达）与 `calc/tool.py`（界面工具线；白名单 13 个函数，不含序列/指标等） | `calc/SPEC.md`（覆盖 cli 的契约；tool 白名单见其 `ALLOWED` 表） |
| `backtest/` | 回测引擎（含 A 股涨跌停/交易约束口径），输出指标与净值 | `backtest/` 与其测试 |
| 数字格式 | 金额/百分比/倍数统一在计算层定口径，界面只做展示 | 05-30 |

🔴 交易约束（涨跌停价）用 Decimal + ROUND_HALF_UP，与交易所口径一致；**不得**用 Python 内置
`round()`（银行家舍入，实测 100 元以下 10% 档有 131 个价位差 1 分）。

## 06-40 技能包（.agents/skills）

| 技能 | 用途 |
|---|---|
| `data-access` | 取数执行器、注册表脚本、测试（Python 733 条） |
| `company-research` | 个股研究流程与检查表 |
| `earnings-analysis` | 财报与业绩预告分析 |
| `valuation` | 估值方法与口径 |
| `industry-chain` | 产业链与上下游 |
| `catalyst-risk` | 催化剂与风险事件 |

技能是给 AI 与研究者共用的"方法论约束"；`methodology/constitution.md` 是研究阶段的硬约束
（doctor 会校验其 sha256）。

## 06-50 提醒、辩论与批量

- **提醒**（`alerts.ts` + 调度器）：自选公告变化、论点复核日、待办到期；结果进收件箱并可按需 webhook
  （webhook 属运维操作，受运维门保护）。
- **多空辩论**（`debate.ts`）：开一场 → 逐阶段推进；每轮有长度上限与超时。
- **批量**（`batch.ts`）：多标的串行/并发执行，用于批量研究或回测前置。

## 06-90 参考

- 运行生命周期与失败码：04-40；取数与快照：03
- 计算契约：`calc/SPEC.md`；报告格式：`format_guide` 相关实现与 `docs/`
- 方法论：`methodology/constitution.md`
