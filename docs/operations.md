# 运维与只读诊断（Phase 10）

> 状态：2026-12-15。坚持“轻量输出而非 UI”：提供配置校验、按场景策略、策略干跑（dry-run）与只读状态快照。

## 1. 配置校验

- `apply` 启动时先执行 `validateConfig(rawConfig)`；存在错误会抛出 `[tools-access] 配置校验失败：` 并列出全部字段问题，插件激活失败并在插件管理器中显示诊断。
- 未知配置项只输出 `[tools-access] 配置警告：` 日志，不阻止启动。
- 校验覆盖：`budget` 数量/比例、`approvalMode`、`compat`、`policy` 列表与枚举、`registryOverrides`、`scenarios` 内层字段；错误信息包含字段路径与当前值。

示例错误（会被拒绝启动）：

```text
[tools-access] 配置校验失败：
- budget.maxCalls 必须是 >=0 的整数（当前 "abc"）
- approvalMode 必须是 "ask" 或 "deny"
- scenarios.coding.budget.maxCalls 必须是 >=0 的整数（当前 1.5）
```

## 2. 按场景配置

```yaml
budget:
  maxCalls: 60
  maxTokens: 60000
  warnRatio: 0.8
scenarios:
  simple_qa:
    budget: { maxCalls: 10, maxTokens: 10000 }
  coding:
    budget: { maxCalls: 80, maxTokens: 80000, warnRatio: 0.8 }
    approvalMode: deny
    policy:
      denyTools: [x_search]
  multi_agent:
    budget: { maxCalls: 120, maxTokens: 120000 }
  default:
    budget: { maxCalls: 40, maxTokens: 40000 }
```

- 场景选择：按规范化后的意图标签顺序，取第一个命中的同名场景；否则使用 `default`；都没有则用全局配置。
- 场景 `budget` 只覆盖写出的字段，其余继承全局 `budget`；在新轮开始时应用到该轮配额（保留已用用量）。
- 场景 `approvalMode` 覆盖全局审批模式。
- 场景 `policy` 只覆盖写出的字段（支持 `denyTools`/`denyTool` 等单复数键），其余继承全局 `policy`。
- 场景与标签均区分大小写；`scenarios.coding` 对应 `coding` 标签。

## 3. 策略干跑（dry-run）

```js
import { dryRun } from './lib/ops.js';

const result = dryRun(
  { llmFallback: false, scenarios: { coding: { approvalMode: 'ask' } } },
  '修复这个 bug 并补充单元测试',
  { available: ['read', 'write', 'agent_teams', 'schedule_edit'] },
);
// result.intentTags / result.capabilitySet / result.scenario / result.approvalMode / result.budget / result.decisions
// decisions[i] = { tool, action: 'allow'|'ask'|'deny', reason, rule, requiresApproval }
```

- 与真实 pre-execute 共用 `resolveVisibleTools`、同一 registry、同一场景解析、能力集单向升级与 `approvalMode` 语义（`ask` 返回 `ask`，`deny` 返回 `deny`）；集成测试逐工具对比干跑与实际 `tools/pre-execute` 结果。
- 干跑不修改运行状态，也不模拟预算消耗与宿主最终审批结果（宿主 `approval: never` 会把 `ask` 拒绝）。
- 干跑不模拟已消耗额度、不走 LLM 兜底、不继承跨轮能力集；三者需由调用方通过入参显式提供值快照：`options.quota`（以及可选 `options.sessionQuota`）、`options.intentTags`、`options.capabilitySet`。`dryRun` 仍是纯函数，不读取任何全局运行状态。
- **跟进轮（2026-12-16 补，R10）**：真实路径在 `isFollowUp(text)` 且已有上一轮意图时直接沿用上一轮标签，不再重新解析。`dryRun` 需要调用方通过 `options.previousIntentTags` 传入上一轮意图，否则「继续」这类消息会被自解析成 `simple_qa`，导致两个后果：① 不传 `capabilitySet` 时放行面塌回 4 个工具（实测 78 个工具里 30 个判错）；② **即使传了 `capabilitySet`**，`scenarios` 里为 `multi_agent` 等意图配置的 `budget` / `approvalMode` 也不会生效（预测会用默认 60/60000 与全局审批模式）。返回值新增 `intentEngine` 字段（`rule` / `explicit` / `follow_up`），便于确认走了哪条路径。
  - 正确调用方式（跟进轮）：`dryRun(config, '继续', { available, capabilitySet: <上一轮能力集>, previousIntentTags: <上一轮意图> })`
  - 未传 `previousIntentTags` 时保持原有行为（只自解析），不做猜测；这是"信息不足"的诚实退化，不是等价预测。

## 4. 只读状态输出

```js
import { statusSnapshot } from './lib/ops.js';

const status = statusSnapshot({
  scenario: 'coding',
  intentTags: ['coding'],
  capabilitySet: ['coding', 'shell'],
  allowedTools: ['read', 'write'],
  exposedTools: ['read'],
  quota: { maxCalls: 60, maxTokens: 60000, usedCalls: 2, usedTokens: 1200 },
  lastDeny: { tool: 'agent_teams', reason: '需要意图 [multi_agent, parallel]' },
  lastProposal: { tool: 'agent_teams', reason: '高风险工具请求执行' },
});
```

- 返回场景、意图标签、能力集、放行/暴露工具、预算余量、最近 proposal 与最近拒绝原因。
- 运行时审计事件已持久化 `capability_set`、`allowed_tools`、`exposed_tools`、`budget_remaining`、`session_budget_remaining`、`visible_reason`、`deny_reason`、`decision`、`reason` 等字段，可直接作为只读状态来源；不新增重型 UI。
- 运行时入口：插件在 `commands` 服务可用时注册 `/tools-access status`，读取当前 Agent 内存 state 并输出 `statusSnapshot` JSON（含能力集、放行/暴露工具、轮次/会话预算余量、最近 proposal/拒绝、待定预留）；无命令服务时仍可直接调用 `statusSnapshot` 纯函数。

## 5. 默认值与迁移

- 默认值保持不变：`maxCalls: 60`、`maxTokens: 60000`、`warnRatio: 0.8`、`unknownTools: deny`、`approvalMode: ask`、`compat: warn`。
- `scenarios` 为可选新增项；旧配置无需迁移。
- 行为变化：以前会被静默回退的非法配置值（如 `approvalMode: "foo"`、负数预算）现在会在启动时抛出可操作错误，需要按提示修正。

## 6. 未登记工具发现与登记辅助（Phase 11）

- 未登记工具仍由 `unknownTools: deny` 保守拒绝；拒绝原因会带上工具名并提示 `registryOverrides` 与 `policy.allowTools` 两条登记路径。
- `lib/discovery.js` 会按名称前缀推断来源插件（`mcp_*` 归 `mcp/heavy`，其它按下划线前片段归 `dynamic` 组），生成 `registryOverrides` 建议元数据。
- 运行时发现未登记工具时，每个工具名只告警一次并写入 `discovery` 审计事件（含 `unknown_tools` 与 `suggested` 建议）。
- 示例：

```js
import { discoverUnknownTools } from './lib/discovery.js';
import { createRegistry } from './lib/registry.js';

const registry = createRegistry();
discoverUnknownTools(['custom_tool_x', 'mcp_fetch_page'], registry);
// custom_tool_x -> { inferredPlugin: 'custom', suggestedOverride: {...}, guidance: '...' }
```

## 7. 可选增强后端接口（Phase 11）

```yaml
enhancedBackend:
  enabled: false
  service: toolsAccessBackend
```

- 默认关闭；开启后按 `service` 名从 DSH 解析服务，调用其 `evaluate({ agent, tool, intentTags, allowed, meta })`。
- 只接受 `{ action: 'deny' | 'ask', reason? }`：后端只能把本地已放行的调用进一步收紧，不能放宽本地拒绝；`allow`/非法返回/抛错/服务缺失均静默回退本地策略。
- `ask` 在场景/全局 `approvalMode=deny` 下转为 `APPROVAL_DISABLED` 拒绝；否则交给宿主审批。
- 回滚：将 `enhancedBackend.enabled` 设为 `false` 即可完全恢复本地策略，无需重启或修改其他插件。

## 8. 会话能力集与统一上下文（Phase 10A/10B）

- 能力标签与意图标签同一套词表；入口默认能力集：`simple_qa → [simple_qa]`、`general_task → [general_task]`、`multi_agent → [multi_agent]`。
- 能力**会话级、单向升级**：只把新命中能力并入当前能力集，不删除已授予能力，也不每轮重选；`multi_agent` 等高风险能力只由显式 `multi_agent`/`parallel` 意图请求触发升级。
- `scenarios` 兼容旧配置，并可显式声明 `capabilities` 作为能力配置映射（未声明时按场景名映射为同名能力标签，`default` 不授予能力）。
- `lib/context.js` 的 `computeTurnContext` 统一产出 `capabilitySet / allowedTools / visibleReasons / budget / intentTags / proposal / capabilityGrant`；`restrict`、`pre-execute`、`guard`、`dryRun` 共用 `policy.resolveVisibleTools` 计算“能力集 ∩ 预算允许 ∩ 已登记”的交集。
- `restrict` 只在可见集合变化时调用，避免重复裁剪；`discovery` 只给登记建议，不自动登记工具。
- 意图解析失败/输入读取异常时 fail-closed：保留当前能力集与预算，不扩权，并审计 `intent`（`decision: "fail-closed"`）。

## 9. 预算闸与 fail-closed（Phase 10C）

- `budget`（等同 `turnBudget`）按轮生效；`sessionBudget` 跨轮累计，新轮不重置，消耗在 `pre-execute` 同时计入会话与轮次配额。
- 可见工具交集现在考虑已用额度：`usedCalls >= maxCalls` 或 `usedTokens + estimatedTokens > maxTokens` 时该工具不可见（轮次与会话预算任一超限即不可见）；`dryRun` 通过调用方传入的 `options.quota` 快照获得同样判断。
- LLM 意图兜底的 token 用量同时计入轮次与 `sessionBudget`；若兜底消耗导致预算超限，本轮不合并 LLM 标签、不升级能力集，并在检查点拒绝继续；LLM 流异常时也按 usage 或文本估算计费。
- `onBudgetExceeded: deny | ask`，默认 `deny`。`ask` 在 `approvalMode: deny` 下仍拒绝；预算超限转 `ask` 时生成 proposal 并写审计。
- 预算 `ask` 的预留量在 `tools/result` 收到 `ApprovalError`（`APPROVAL_REJECTED`/`APPROVAL_CANCELLED`/`APPROVAL_UNAVAILABLE`）时回滚并写 `reservation` 审计；正常结果保留消耗。
- 子 Agent 使用独立配额与会话状态，不自动继承父 Agent 的高风险能力；父调用 `subagent` 只计父预算一次。
- 审计记录拒绝原因 `deny_reason`、预算剩余 `budget_remaining` / `session_budget_remaining`。

## 10. proposal 审批层与 guard 能力校验（Phase 10D）

- 高风险工具（`requiresApproval` 或 `risk: high`，PTC 程序入口 `run_code` 通过 `proposalExempt` 豁免）在 `pre-execute` 生成 proposal：`{ tool, reason, estimatedCost, requestedCapability, requiredCapabilities, risk, cost, requiresApproval, callId, createdAt }`，按能力、预算与规则评估为 `allow | ask | deny`；`requiredCapabilities` 任一命中即视为能力已授予。
- `proposal.autoApprove` 默认 `false`，仅低风险且预算内可显式开启自动批准；高风险始终走 `ask`（或 `approvalMode: deny` 下拒绝）；能力未授予时 `deny`，proposal 不能绕过 guard。
- guard 同时校验 `allowed_tools` 与 `capabilitySet`；`capabilityGuard: enforce | warn`，默认 `enforce`。灰度期可设 `warn` 仅审计记录能力校验告警，再切回 `enforce`。逃生口（`escape`）跳过能力校验；`policy.allowTools`/`allowGroups`/`allowPlugins` 等配置放行仍受 `capabilitySet` 约束；`unknownTools: 'allow'` 不视为绕过能力集。
- 无 Agent/无 state 的 `pre-execute`/`guard` fallback 一律 fail-closed 拒绝；`restrict` 注册失败时清空 `allowedTools` 并写错误审计，执行层不再放行。

## 11. 审计字段与规则健康度（Phase 10E/11A）

- 审计事件新增 `capability_grant`（升级能力与原因）、`proposal`（评估规则与决定）、`visible_reason`、`deny_reason`、`guard` 等字段；所有审计记录经 `sanitizeAuditEntry` 过滤 `args`/`arguments`/`params`/`input`/`content` 等参数与正文类字段，**不记录工具参数原文**。
- 意图规则 schema 含 `priority / owner / examples.positive / examples.negative`，`validateIntentRules` 校验正反例可执行；规则按 priority 从高到低匹配。
- 规则统计（`createRuleStats` / `recordRuleStats`）统计命中、兜底与用户逃生口覆盖；仅 `engine === 'rule'` 的命中计入 `hits`（LLM 兜底标签不计入规则命中）；`summarizeRuleHealth` 在兜底比例过高或规则长期未命中（含从未命中）时告警，并由 `rule_health` 审计事件与 `logger.warn` 输出。
- `policy.defaultAction` 对已登记、无意图要求的非基础低风险工具生效；内置基础工具 `read/glob/grep/ask_user_question` 保留兜底放行（`baseAllow`），避免默认 `deny` 破坏简单问答与既有实机行为。
- 低优先级场景与新规则不推翻旧场景；规则冲突取更严格档；LLM 兜底仍为可选且失败保留当前能力集。

## 12. 元工具网关暂缓（Phase 12B，已知限制）

- 维持暂缓，不实现绕过 `restrict` 的转发；唯一详细来源见 `docs/DETAIL.md` 的「已知限制」元工具网关条目，本文仅作交叉引用，不重复决策依据。
