# 附录 B 文件地图

> 章号 B ｜ 修订 R1 ｜ 2026-10-17 ｜ 适用版本 v2.2.1+

## B-10 仓库顶层

| 路径 | 作用 | 权威文档 |
|---|---|---|
| `orchestrator/` | Core：API、服务层、研究生命周期、台账、护栏 | `orchestrator/README.md`、本手册 04 |
| `desktop/` | 前端（React + Vite） | 本手册 05 |
| `.agents/skills/data-access/` | 数据层：注册表脚本、取数器、测试 | 本手册 03、`datasources/CATALOG.md` |
| `.agents/skills/{company-research,earnings-analysis,valuation,industry-chain,catalyst-risk}/` | 研究技能包 | 各 `SKILL.md`、本手册 06-40 |
| `datasources/` | 注册表、CATALOG、UPSTREAM 移植账 | `CATALOG.md`（自动生成）、`UPSTREAM.md` |
| `calc/` | 计算库 | `calc/SPEC.md` |
| `backtest/` | 回测引擎 | 目录内说明与测试 |
| `deploy/` | 门禁、systemd、nginx、中继、清理脚本 | `deploy/README.md`、`deploy/HANDOVER.md` |
| `deploy/relay/` | 中继组件快照（上海/新加坡/首尔隧道） | `deploy/relay/README.md` |
| `docs/` | 文档（历史里程碑 + 本手册） | `docs/README.md`、`docs/manual/` |
| `docs/manual/` | **本手册（ATA 100 体系）** | 00-30 有效章节清单 |
| `methodology/` | 方法论宪法（研究硬约束） | `methodology/constitution.md` |
| `providers/` | 模型 provider 模板 | `providers/README.md` |
| `knowledge/` | 知识档案与题材库 | — |
| `scripts/` | 辅助脚本 | — |
| `website/` | 官网静态页 | — |
| `assets/` | 品牌与图标 | — |
| `vibe-research.config.json` | 产品配置（链式配置的一层） | 本手册 02-40 |
| `README.md` / `README_en.md` | 产品说明与快速开始 | 本手册 01 |
| `CHANGELOG.md` | 产品版本变更（Keep a Changelog） | 11-30 |

## B-20 权威文档 vs 历史文档

**权威（改动需同步维护）**：

| 文档 | 内容 | 维护时机 |
|---|---|---|
| `docs/manual/00-front-matter.md` | 修订记录、有效章节清单 | 每次手册改动 |
| `deploy/HANDOVER.md` | 交付记录、大事记、红线、数据源现状 | 每个部署批次 |
| `deploy/README.md` | 部署与运维操作（与手册 08 互补） | 部署流程变化 |
| `deploy/relay/README.md` | 中继组件、同步纪律、可达性 | 中继改动 |
| `datasources/CATALOG.md` | 端点目录（自动生成） | 注册表改动（`gen_catalog.py`） |
| `datasources/UPSTREAM.md` | 上游移植账 | 上游对比/移植 |
| `orchestrator/README.md` | 编排器内部细节 | Core 改动 |
| `calc/SPEC.md` | 计算契约 | 计算口径改动 |
| `providers/README.md` | provider 模板与约束 | 接入方式改动 |

**历史（保留原样，不代表现状）**：`docs/` 下带日期的里程碑文档（M12–M40、验收记录、
`issue-pr-triage-*`、`source-delivery.md`、`release-checklist.md`、`完成审计整改_M13` 等）。
查阅时以 `docs/README.md` 的说明为准；与手册冲突时，以手册与代码为准。

## B-30 交接包（`vibe-research-handover/`）

| 文件 | 作用 |
|---|---|
| `00-README-first.md` | 交接包说明与快速上手 |
| `deploy/HANDOVER.md` | 与产品仓 `deploy/HANDOVER.md` **逐字节一致** |
| `deploy/README.md` | 部署运维说明副本（与产品仓一致） |
| `datasources/CATALOG.md` | 端点目录副本 |
| 其余脚本/配置 | 中继安装、探针、隧道等历史工具（按 README 指引使用） |

🔴 同步纪律：两份 `HANDOVER.md` 必须逐字节一致；本手册的权威位置是产品仓 `docs/manual/`，
交接包不复制手册内容（避免第三份副本漂移）。

## B-90 参考

- 章节索引：`docs/manual/README.md`；文档控制：00；版本与批次：11
