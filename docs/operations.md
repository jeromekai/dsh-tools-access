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

### 个人规则（1.0.0-rc.1）

在看板中对两轮不同的泛化任务选择相同正确标签和摘要短语。比如两轮「星桥脉络」都被识别成简单问答，纠正为调研分析后，可预演并检查哪些工具会新增或撤销访问。仅提交一次、同轮重复调用、已识别具体意图、短语不符或冲突均不足以生成建议。建议只是基于摘要的模拟；另请用「调用预演」验证完整输入和常见否定表达。

下面是插件 `config` 下的可选字段（不是完整覆盖块）：

```yaml
personalRules:
  - phrase: 星桥脉络
    tag: research
```

默认空数组。最多 32 条，短语 2–24 字，仅接受包含文字的字母、数字、空格、下划线和短横线组合，不区分大小写，禁止重复。标签限 `coding`、`research`、`document`、`image`、`plan`、`present`。仅在没有内置命中时补充标签；否定、未满足条件、不同标签冲突均不采纳。策略、审批、参数检查和预算照常执行。

备份原覆盖块后再粘贴完整配置并重载 DSH。撤回已生效的规则需删除对应项或恢复备份并重载，不能只撤销浏览器反馈。

### 诊断指标

- 健康度从 100 分起，扣除四舍五入后的执行失败率 × 45、拦截率 × 30、相邻同名工具连续未成功每次 5 分（最多 20）、本轮额度达到 80% 扣 10 分或耗尽扣 20 分，最低 0 分。每次调用只计一个终态。无有效样本不评分。
- 预测按本会话单次工具估算成本的均值与较高值（均值和 P90 取大者），分别用剩余 Token 除以成本向下取整，并取各层次数和 Token 上限中最小值。计入直接放行和已结算审批，排除未结算和已退还的审批。不假设未来续期、外部消耗或模型实报；估算不代表承诺可调用次数。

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
## 13. 周期预算、纠偏建议与审计检索（2026-12-24）

- 配置 `dailyBudget` / `monthlyBudget`（`{ maxCalls, maxTokens, warnRatio }`）启用周期预算，按本地自然日 / 自然月滚动；未配置时返回 null，不影响既有判定。首次使用前从保留审计重建直接放行、审批后结算和意图分类的用量。审批按会话和调用 ID 配对，以预留时间归属周期；跨日取消不退新一天，跨月取消也不退新月份。审计关闭、已轮转或缺少结算记录时，内存统计可能不完整，SQLite 账本仍独立检查硬限。
- 诊断优先读取拒绝调用的 `budget_limit`；日、月、会话树、租约到期只展示对应的处理建议。调整单轮额度仅涉及确认超限的维度，结论不包含续期与实时账本。生成纠偏和回滚方案时，`impact` 以相同历史意图比较两份策略，最多取最近 100 条可见调用，不可重现的条目单独统计。
- 策略历史写入失败时，版本列表返回 `storage: 'memory', writeFailed: true`。检查历史文件所在目录的写入权限与剩余空间；再次成功写入后恢复文件模式。
- `GET /api/tools-access/overview` 的 `data` 新增：`usage`（全量 `total / byTool / bySession / byDay` 聚合，仅统计 `tool_call` 且排除归档会话）、`periodBudget`（当前日 / 月周期的限额与已用量）、`remediation`（最近拒绝调用的纠偏建议）。
- 新增只读接口：`GET /api/tools-access/audit`（`page` / `pageSize` / `event` / `decision` / `tool` / `sessionId` / `q` / `order`，分页返回，并附带当页 `remediation`）与 `GET /api/tools-access/audit/export`（同筛选条件，JSONL 附件）。均要求已认证、无副作用。
- **纠偏建议 → 配置 diff（2026-12-29）**：新增只读接口 `POST /api/tools-access/apply-plan`，body `{ "seq": <审计序号> }`。按序号定位审计记录、复用 `buildRemediation` 与 `dryRun` 验证，输出：`changes`（改了哪些字段）、`diff`（带 3 行上下文的 unified diff）、`applyYaml`（可直接追加到 profile `cordis.patch.yml` 末尾的完整覆盖块 `- id: tools-access` + 完整 `config`）、`warnings`、`verification`；`available=false` 时带 `reason`；未知序号 404、非法序号 400。DSH 覆盖块 `config` 整体替换不深合并，因此覆盖块基于宿主传入的**原始配置** + 建议补丁生成，保留未涉及字段；接口仍只读（不写配置、不写审计、不调工具），应用由用户自行粘贴并重载 DSH。看板调用记录详情新增「生成配置 diff」「复制覆盖块」按钮。
- 看板版本号改为从 `package.json` 读取，不再保留 `index.js` 里的硬编码。
- **策略版本与回滚（2026-12-30）**：插件每次 `apply`（启动/重载）时调用 `createPolicyHistory().record(rawConfig)` 登记版本。稳定序列化（对象键排序）后取 SHA-256：哈希相同只刷新 `lastSeenAt`，不同则追加 `v{N}` 并记录相对上一版本的 `changes`；最多保留 30 个版本（超出裁剪最旧，版本号不复用）。存储于 `DSH_HOME/storages/tools_access_history/versions.json`，可用 `DSH_TOOLS_ACCESS_HISTORY` 覆盖路径（`:memory:` 仅内存；`NODE_TEST_CONTEXT` 测试环境默认内存）。写历史失败只记录警告，不影响插件启动。只读接口：`GET /api/tools-access/policy-versions`（版本列表，新 → 旧，不含完整配置）与 `POST /api/tools-access/policy-versions/rollback-plan`（body `{ "id": "v2" }`，返回当前 → 目标的 `changes / diff / applyYaml / warnings`；未知版本 404 `VERSION_NOT_FOUND`、非法 id 400 `INVALID_VERSION_ID`）。看板新增「策略版本」页签；回滚只生成覆盖块，需用户粘贴到 profile `cordis.patch.yml` 并重载 DSH 才生效，重载后插件把该配置登记为新版本。

### 13.1 运行监控和异常提醒

- 「运行监控」观察当前进程的调用判定、审批、最终校验和结果。即使 `audit: false`，也会在内存中记录近期状态，不保存原始参数、消息或工具输出。会话释放或插件重载后不保留。没有调用 ID 的放行或审批无法可靠关联，不列入在途任务。
- 每个会话最多跟踪 128 个在途调用和最近 48 个结束事件。5 分钟内同一会话同一工具连续 3 次失败或连续 3 次被拦截会提醒；新的成功结果会清除对应连续记录。用户拒绝或取消审批不算工具失败。
- 等待审批或执行超过 2 分钟仍没收到结果，以及本轮续期已达 3 次且 5 分钟内有续期事件，也会提醒。等待时长仅代表宿主还没回报完成，不能据此断定任务卡死。告警不触发重试、增加预算或中断执行。

### 13.2 场景预算模板

在「策略版本 → 策略模板」选择 `simple_qa`（12 次 / 12000 Token）、`coding`（80 次 / 80000 Token）、`research`（100 次 / 120000 Token）或 `multi_agent`（40 次 / 60000 Token），预览指定场景的初始额度。`economy` 仅关闭自动续期，不重置用量，不修改现有硬限。

模板不会直接改写工具权限或审批字段，但新增场景可能影响多意图优先级和默认场景的选择。应用前请检查回放与配置差异。运行时的续期、校准和会话树、日月硬限仍独立生效。

## 14. 轮预算续期（2026-12-24，解决长任务工具调用次数不够）

- 配置 `budgetRenewal: { enabled: true, maxRenewals: 5 }`。开启后：本轮 `state.quota` 的 `maxCalls` / `maxTokens` 耗尽时，自动再加一份当前场景生效的轮预算（`state.effectiveBudget`），每次续期写 `budget_renewal` 审计（含 `renewal / max_renewals / added_calls / added_tokens / budget_before / budget_after / event_detail`）。
- 两处触发：`agent/pre-step` 在 `recomputeAllowedAndRestrict` 之前检查已耗尽（否则预算会把可见工具全部隐藏）；`tools/pre-execute` 在 `consume` 前检查下一次调用会否超限（处理同一步内并行多次工具调用）。
- 约束：只扩“轮预算”，不突破 `sessionBudget` / `dailyBudget` / `monthlyBudget`（这些仍按原逻辑拒绝），也不跳过审批/能力/参数校验；每轮最多 `maxRenewals` 次（`0–50`），默认关闭；仓库 `cordis.patch.yml` 默认 `enabled: true, maxRenewals: 5`（默认预算下最多约 360 次 / 360k token 每轮）。
- 需要真正升高初始额度时仍可调 `budget.maxCalls` / `maxTokens` 或用 `scenarios.<intent>.budget` 覆盖；续期按当前生效的场景预算数额追加。
- 审计事件名：`budget_renewal`，`decision: 'renew'`。

### 14.1 P1 追加（2026-12-24）

- 软限自动续租：`pre-step` 达到 `warnRatio`（默认 80%）即预警并调用续期，不再等 `maxCalls`/`maxTokens` 耗尽。续期还受 `sessionBudget` 树余额与 `dailyBudget`/`monthlyBudget` 全局硬限约束。
- `maxRenewals: null` 表示无限续期，但必须同时设置 `allowUnlimitedRenewals: true` 且 `dailyBudget` 或 `monthlyBudget` 至少一个非 null，否则 `validateConfig` 报错、插件启动失败。仅开启有限续期但无全局硬预算时给启动警告。
- `sessionBudget` 现在是**会话树预算**：子 Agent 的 `header.parentSession` 指向父会话时，共享父树的同一份 `sessionQuota`（子 Agent 自己的轮配额仍独立）。
- 硬限错误：会话树 / 日 / 月预算拒绝返回 `code: 'BUDGET_HARD_LIMIT'`，并带 `scope`、`limit {calls,tokens}`、`current {calls,tokens}`、`resetAt`（日/月为下次重置的 ISO 时间，会话树为 null）、`estimated`、`canRequestIncrease`、`increaseHint`；同时写 `budget_hard_limit` 审计。轮预算自身耗尽（续期次数用尽）也返回 `BUDGET_HARD_LIMIT`（`scope:'task_lease'`, `reason:'renewals_exhausted'`, `canRequestIncrease:true`），不再返回无结构的 `BUDGET_EXCEEDED`。
- 上述缺口随后已实现：SQLite 持久化账本见 §14.2；真实用量、任务租约 TTL、p90 校准与自检见 §14.3。


### 14.2 P2 持久化账本（2026-12-24）

- 新增 `lib/ledger.js`：SQLite（Node 内置 `node:sqlite`）WAL 账本，表 `sessions / buckets / reservations / ledger_events`。默认路径 `$DSH_HOME/storages/tools_access_ledger/ledger.sqlite`，可用环境变量 `DSH_TOOLS_ACCESS_LEDGER` 覆盖（测试用 `:memory:`）。
- 账本与审计独立：`audit:false` 时仍记录。每次放行前在 `tools/pre-execute` 调用 `ledger.reserve`（`BEGIN IMMEDIATE` 事务，跨连接/跨进程锁），成功后在 `tools/result` 调用 `ledger.commit`；审批拒绝则 `ledger.rollback`；未提交预留按 `reservationTtlMs`（默认 10 分钟）TTL 过期回收。
- 账本 bucket：`daily:<YYYY-MM-DD>`、`monthly:<YYYY-MM>`、`tree:<rootSessionId>`。`reserve` 用 `config.dailyBudget`、`config.monthlyBudget`、`config.sessionBudget` 作为硬限；账本里这些限已满时返回 `BUDGET_HARD_LIMIT`（`source:'ledger'`）。`sessions.parent_session_id / root_session_id` 记录子 Agent 归属，子消耗进入父 root 的 tree bucket。
- 估算账：`buckets.used_tokens`（每次 reserve 的 estimated 在 commit 后转入 used）；实际账：`used_tokens_actual` 已改为由宿主的 provider usage 入账（见 §14.3）。`commit(actualTokens)` 仍兼容手工传值；index.js 不再用输出字符数估算冒充实际用量。
- 幂等：同一 callId 重复 commit/rollback 不重复计数；已 commit 不可 rollback。过期预留由下一次 reserve/open 时 `recoverExpired` 回收。
- 显式增额路径：硬限错误返回 `canRequestIncrease` / `increaseHint`；运维可提高配置中的 `dailyBudget` / `monthlyBudget` / `sessionBudget` / `taskLeaseTtlMs` 后重载。`继续` 仅恢复任务租约，绝不重置会话树与日/月硬限；不提供绕过审批的隐式加额指令。


### 14.3 真实用量、p90 校准与任务租约（2026-12-24）

- **真实用量账**：通过 `session/event` 监听 `assistant/message.data.usage`（provider 报告），在 `turn/end` 把本轮实际 token 汇总到 SQLite `usage_samples`，同时累加日/月/会话树 bucket 的 `used_tokens_actual`。`commit()` 的 `used_tokens` 仍是预留估算账；不再用“输出字符数 ÷ 4”冒充实际账（它只保留在审计字段 `output_tokens_estimated` 中）。
- **初始租约校准（p90）**：`budgetCalibration` 默认 `{ enabled: true, minSamples: 5, safetyFactor: 1.2, maxMultiplier: 4 }`。按 `模型 × 思考强度 × 任务类型` 分组，历史实际轮用量达到 `minSamples` 后用 p90 × safetyFactor 放大初始租约，只放大不缩小配置底档，并受 `maxMultiplier` 封顶；冷启动仍使用保守的配置底档。校准写 `budget_calibration` 审计。
- **任务租约 TTL**：`taskLeaseTtlMs` 默认 1800000（30 分钟），0 关闭。新一轮（或发送“继续”）重新起租；`budgetRenewal` 续期时滚动延长 TTL，次数仍只由 `maxRenewals` 控制。TTL 过期时工具调用返回结构化 `BUDGET_HARD_LIMIT`（`scope:'task_lease'`, `canRequestIncrease:true`）；“继续”只换新任务租约，不会清零日/月/会话树硬限。
- **配置/部署自检**：`node scripts/self-check.mjs`（可加 `--json`）检查 profile 副本与源码是否一致（旧副本/漏同步 `lib`）、`cordis.patch.yml`/`cordis.yml` 是否把 tools-access 标成 `disabled: true`、以及 `budgetRenewal.enabled=true` 时 `dailyBudget`/`monthlyBudget` 是否至少有一个正的全局硬限。任一项失败退出码为 1；建议每次同步 profile 后运行。源码目录可用 `DSH_TOOLS_ACCESS_WORKSPACE` 覆盖，profile 用 `DSH_HOME`/`DSH_PROFILE` 定位。


### 14.4 审计热重载序号保护（2026-12-24 实机修复）

- 现象：插件热重载后 `storageDomain` 的 `table.keys()` 可能落后于磁盘 entries 目录（实机历史最大 9112，keys 只看到 8197），`open()` 用 `max+1` 会从 8198 起重写历史审计文件。
- 影响：本次修复前热重载序号回退已把旧审计 `8186–8500` 区段中约 294 条历史记录回写覆盖（无法自动还原）；修复后新记录从目录最大序号之后续写，不再覆盖。
- 修复：`createAudit` 增加 `auditDirectory` 选项；index.js 传入 `$DSH_HOME/storages/<auditDomainName>/entries`（或用 `DSH_TOOLS_ACCESS_AUDIT_DIR` 覆盖）。`open()` 取 `table.keys()` 与目录实际最大数字文件名的较大值再 +1，从而只续写、不覆盖。回归测试见 `tests/audit-seq-race.test.js`。


### 14.5 2026-12-24 23:05 预算收尾修复

- **p90 校准保留到同轮后续 step**：上一版只在 `isNewTurn` 时应用校准，但每个 `pre-step` 都把 `state.effectiveBudget` 重置为未校准底档；导致同轮第 2 个 step 续期按底档而不是 p90 校准额度追加。现在每个 step 都按当前场景重算校准后的 `effectiveBudget`，`budget_calibration` 审计仍只在新轮写一次。回归：集成测试「p90 校准在同轮后续 step 不会退回底档」。
- **真实轮用量幂等**：`ledger.recordTurnUsage` 现在按 `(session_id, turn)` 去重；`turn/end` 重放/重复通知不会二次增加 `used_tokens_actual` 或重复插入 `usage_samples`。回归：`ledger` 单测。
- **taskLeaseTtlMs 字符串 0**：`taskLeaseTtlMs: '0'` 现在正确规范为 `0`（关闭 TTL），与数字 `0` 一致；不会回退到默认 30 分钟。
- 单测总数更新为 **327 pass / 0 fail**；最新版已同步 profile 并通过 `self-check`。


### 14.6 2026-12-24 23:20 对齐补齐：审批路径也必须计量

- **高风险/增强后端审批不再绕过预算与账本**：DSH 管线在 `tools/pre-execute` 返回 `ask` 后，用户批准不会重新进入 pre-execute（只跑 guard + 工具）。旧实现提前 return ask，批准后的调用完全没有 reserve/consume；现在审批 ask 延后到预算检查通过后返回，返回 ask 前已完成内存配额 consume 与 SQLite `ledger.reserve`，批准后由 `tools/result` 正常 commit，拒绝则回滚配额/账本/周期用量。
- **`onBudgetExceeded:'ask'` 不能绕过硬限**：仅轮预算不足（可续期租约）允许转审批；会话树 / 日 / 月硬限、任务租约 TTL、账本硬限始终返回 `BUDGET_HARD_LIMIT`，不再被 ask 分支放行。轮预算 ask 批准路径保留 `ledgerReserved` 预留，批准后 commit，拒绝后 rollback。
- **账本 callId 重试**：`reserve` 遇到同一 callId 的 `rolled_back` / `expired` 旧记录时，会释放旧预留后重新 reserve；避免重试时返回非 ok 但调用方继续执行导致漏记账。`committed` / `reserved` 仍幂等返回。
- **轮预算耗尽统一硬限结构**：当额度用完且 `maxRenewals` 无法再续期时，`tools/pre-execute` 返回 `BUDGET_HARD_LIMIT`（`scope:'task_lease'`, `reason:'renewals_exhausted'`, `canRequestIncrease:true`），带可操作的增额/“继续”提示，不再返回 `BUDGET_EXCEEDED`。
- 单测总数 **331 pass / 0 fail**；最新版已同步 profile、通过 self-check，并已热重载验证审计序号不回退。


### 14.7 跨进程崩溃恢复自动化（2026-12-24）

- `tests/ledger.test.js` 新增真实子进程用例：子进程打开 SQLite 账本、`reserve` 一笔调用后直接 `process.exit(0)`（不 `close`），父进程用全新连接确认预留仍为 `reserved`，按 TTL `recoverExpired` 回收为 `expired`，随后同一每日硬限下可继续 `reserve` 并 `commit`。
- 这补上了真实跨进程崩溃/孤儿预留回收验证；并发竞争仍由双连接与多条目测试覆盖，子 Agent 预算汇总由集成测试与 ledger 会话树测试覆盖。
- 自动化验证总数：单测 **332 pass / 0 fail**（40 个测试文件）；e2e **221/221**；mutation **40 killed / 0 survived**；self-check PASS。
