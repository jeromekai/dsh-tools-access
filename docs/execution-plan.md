# dsh-tools-access Phase 10/11/12 执行计划（Agent 执行版）

> 保存于 2026-12-15，与 `roadmap.md` 配套。

## 基线

- 69 项测试 / 12 个测试文件全部通过。
- Phase 8 完成并实机验证。
- Phase 9 `compat`、Phase 10 `config`/`ops` 开发完成待重载。
- Phase 11 动态发现与增强后端完成；元工具网关暂缓。
- Phase 12 待做。

## 原则

1. 只增量补缺口，不改已完成实机验证语义。
2. 默认 deny。
3. 能力集会话级、单向升级。
4. proposal 不替代 guard。
5. 审计不记参数原文。
6. 不强依赖其他门禁插件。
7. 不改 DSH 内核。

---

## 0. 前置确认（P0）

1. 跑基线测试，确认 69 项全绿。
2. 重载后确认 Phase 9 `compat` 启动无告警/无误报；Phase 10 `dryRun` 与真实 `pre-execute` 一致。
3. 确认 `agent/inbox/inserted`、`tools/pre-execute`、`ctx.tools.guard()`、`ctx.tools.restrict()` 当前签名与行为。
4. 记录当前 `scenarios` 配置形态，作为兼容迁移输入。
5. 若环境不允许重载，记录阻塞，不跳过验收。

**验收**：基线测试记录 + 重载确认记录写入 `development.md`。

---

## 1. 任务清单

| ID | 阶段 | 任务 | 主要改动 | 验收 |
|---|---|---|---|---|
| A1 | Phase 10A | **会话能力集 + 统一本轮上下文** | 新增 `lib/capability.js`、`lib/context.js`；定义 capability 标签、入口/模式默认能力集、授予/升级接口；`scenarios` 兼容映射为 capability profile；`index.js` 在 `agent/inbox/inserted` 计算一次上下文：`capabilitySet / allowedTools / budget / intentTags / proposal`；能力**单向升级**，不每轮重选 | 简单问答能力集不含 `agent_teams`；明确 multi_agent 才可请求升级；会话内不抖动；旧 `scenarios` 配置仍可加载 |
| A2 | Phase 10B | **可见工具交集统一计算** | 在 `lib/policy.js` 提供 `resolveVisibleTools(context)`：`能力集 ∩ 预算允许 ∩ 已登记`；`restrict`、`pre-execute`、guard、`dryRun` 共用同一函数；`restrict` 仅在集合变化时调用；`discovery` 只给建议，不自动登记 | 三处判断一致；未登记工具仍 deny 且带登记指引；集合未变不触发 `restrict`；`dryRun` 与真实结果一致 |
| A3 | Phase 10C | **fail-closed 与预算闸增强** | 意图解析失败/超时/非法 → 保留当前能力集 ∩ 预算，不扩能力；预算支持 `sessionBudget` 与 `turnBudget`；`onBudgetExceeded: deny \| ask`，默认 `deny`；超限可转 proposal/审批；子 Agent 默认不自动继承父高风险能力 | 解析失败不放开重工具；超限按配置 deny/ask；父子能力传播有测试；审计记录原因 |
| A4 | Phase 10D | **guard 能力校验 + proposal 审批层** | guard 同时校验 `allowed_tools` 与 `capabilitySet`；新增 `lib/proposal.js`：高风险工具生成 proposal（tool、reason、estimatedCost、requestedCapability），按预算+规则自动批/ask/deny；`pre-execute` 接入 proposal；proposal 不能绕过 guard | 未授予能力被 guard 拒绝；预算内低风险 proposal 可自动批；高风险走 ask；proposal 事件写审计 |
| A5 | Phase 10E | **审计字段与运维视图补齐** | 审计增加 `capability_grant`、`proposal`、`visible_reason`、`deny_reason`；明确**不记录工具参数原文**；`statusSnapshot` 输出能力集/预算余量/最近 proposal/最近拒绝；`docs/operations.md` 更新 | 审计可回溯“输入→能力集→暴露→proposal→决定→费用”；无参数原文；状态查询可用 |
| A6 | Phase 11A | **规则健康度与长尾治理** | 意图规则 schema 增加 priority、正/反例、owner；配置校验要求规则带单测样例；审计统计规则命中/兜底/用户覆盖；高频误命中或长期未命中告警；保留 LLM 兜底为可选且 fail-closed | 新规则不推翻旧场景；规则冲突取更严格档；配置校验可操作；统计可查 |
| A7 | Phase 12A | **重载确认、测量与升级清单** | 重载后确认 Phase 9/10 实机行为；测量 `restrict` 调用次数与 prefix cache 影响；E2E 矩阵补“能力集/proposal/guard 能力校验”场景；升级检查清单增加能力集、proposal、审计字段、compat 特征 | 矩阵通过；`restrict` 频率有数据；检查清单更新；发布说明/迁移指南更新 |
| A8 | Phase 12B | **元工具网关暂缓文档化** | 保留暂缓决策；在已知限制和升级检查清单写明“待上游原生 meta-tool 或公开 ToolBatch 契约”；不实现绕过 restrict 的转发 | 文档明确；不被误认为遗漏 |

---

## 2. 执行顺序与依赖

```text
0 前置确认
 → A1 能力集/统一上下文
 → A2 可见工具交集
 → A3 fail-closed/预算闸
 → A4 guard 能力校验 + proposal
 → A5 审计/运维
 → A6 规则健康度（可与 A2–A5 并行，但依赖 A1 上下文）
 → A7 Phase 12 增补
 → A8 文档收尾
```

**硬依赖**：A2/A3/A4 必须共用 A1 的同一上下文对象；A4 的 guard 校验依赖 A2 的 `resolveVisibleTools`；A5 依赖 A4 的 proposal 事件；A7 依赖 A1–A6 完成。

---

## 3. 总验收（DoD）

- 简单问答：能力集不含 `agent_teams`，模型看不到；幻觉调用被 guard 拒绝。
- 明确多 Agent：意图触发能力升级，`agent_teams` 进入可见集，按策略 allow/ask。
- 高风险工具：proposal 生成，预算+规则自动批或 ask，不自动绕过 guard。
- 超预算：按 `onBudgetExceeded` deny/ask，审计记录拒绝原因。
- 子 Agent：默认不自动继承父高风险能力；预算仍按 Agent 隔离。
- 意图解析失败：fail-closed 到当前能力集 ∩ 预算，不扩权。
- 审计：含 `capability_grant` / `proposal` / 决定 / 费用，不含参数原文。
- 运维：`dryRun` 与真实 `pre-execute` 一致；`statusSnapshot` 可查。
- 回归：69 项 + 新增测试全绿；Phase 9/10 重载确认；`restrict` 频率有测量记录。
- 文档：`operations.md`、`compat-matrix.md`、升级检查清单、已知限制更新。

---

## 4. 风险与回滚

- 能力集引入影响旧 `scenarios`：用兼容映射 + 配置迁移说明，保留旧行为开关。
- proposal 自动批误放行：`autoApprove` 默认关闭，仅低风险+预算内可开；失败回退 ask/deny。
- guard 增加能力校验可能误杀：先 warn 模式统计，再切 enforce；保留回滚开关。
- 重载后 compat 误报：默认 `warn`，不静默接管；`merge` 仅显式开启。
- 临时启用插件验证：必须备份并还原，记录结果。

---

## 5. Agent 禁止事项

1. 不绕过 `restrict`，不实现“隐藏但可转发”的元工具。
2. 不把 proposal 当作 allow 绕过 guard。
3. 不自动登记动态/MCP 工具；未登记保持 deny。
4. 不记录工具参数原文。
5. 不修改 DSH 内核；只用公开扩展点。
6. 不强依赖 `dsh-gov` / `dsh-claw-gate` 等外部插件。
7. 不推翻 Phase 8–11 已验证行为；只做增量兼容。

**一句话**：按 A1→A8 增量推进，核心是把 `scenarios` 升级为“会话能力集 + 统一上下文”，用 `resolveVisibleTools` 统一交集，补 fail-closed、guard 能力校验、proposal 审批和审计字段；元工具网关继续暂缓并文档化。
