# dsh-tools-access 开发文档

> 状态：Phase 1–8 已完成并经实机验证（2026-12-15），Phase 9 进行中；详见 `roadmap.md`。数据来源：运行中 DSH 的 `cordis_inspect` 实测 + `dsh-doc` 的 `references/practices.md`。

## 1. Phase 0 扩展点清单（核实结果）

| 扩展点 | 可用性 | mode | 关键签名 | 用途 |
|---|---|---|---|---|
| `ctx.tools.restrict` | ✅ | — | `restrict(filter: ToolRestriction): () => void` | 请求前裁剪 |
| `ctx.tools.guard` | ✅ | — | `guard(guard: ToolGuard): () => void` | 执行前兜底拒绝 |
| `tools/pre-execute` | ✅ | waterfall | `(exec: ToolExecution, next) => Promise<PreToolDecision>` | 授权 / ask / deny |
| `agent/pre-step` | ✅ | waterfall | `(payload, next) => Promise<PreStepDecision>` | 意图解析 + 配额计量 + 最终 restrict |
| `agent/inbox/inserted` | ✅ | emit | `(payload: {agent, message}) => void` | 同步规则预判缓存（不能改写/拒绝） |
| `agent/created` | ✅ | serial | `(payload: {agent, source, signal}) => undefined \| Promise` | 拿 `agent.ctx`，注册 restrict/guard |
| `tools/result` | ✅ | emit | `(exec, result) => undefined` | 审计实际调用结果 |
| `storageDomain` | ✅ | — | `open(spec): Promise<Domain>` | 审计 JSONL 持久化 |
| `approval` service | ✅ | — | `request(req): Promise<ApprovalOutcome>` | 审批流（可选） |

## 2. 关键类型契约

```ts
// restrict：只能移除，deny 接受任意名（可预先 deny 未 offer 工具），allow 名必须 inherited
interface ToolRestriction { readonly allow?: readonly string[]; readonly deny?: readonly string[] }

// guard：同步、单调，返回 string 或带结构化 info 的拒绝；undefined = 放行
type ToolGuard = (execution: Readonly<ToolExecution>) => string | ToolGuardDenial | undefined
interface ToolGuardDenial { readonly reason: string; readonly info?: ToolErrorInfo }

// pre-execute 决策：四种
type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: ToolErrorInfo }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string; displayReason?: { en: string; [locale: string]: string } }

// pre-step 决策：reject 或 enter（替换 messages 时需 spread 保留 startsRequestSeries）
type PreStepDecision =
  | { kind: 'reject' }
  | { kind: 'enter'; messages: UserMessage[]; startsRequestSeries?: true }
```

## 3. 关键限制与设计决策

- **D1 时序红线**：意图解析（含 LLM 兜底，异步）→ restrict → 工具表组装，必须在 waterfall（`agent/pre-step`）内 await 完成后 `next()`。`agent/inbox/inserted`（emit）只做纯同步规则预判缓存。
- **D2 restrict 只作用 inherited tools**：`restrict` 不能移除调用 scope 自身注册的工具。`agent_teams` 需确认从上层 scope 继承，否则只能靠 guard 兜底。
- **D3 ask 依赖审批**：pre-execute 的 `ask` 在无审批支持时退化为 deny。当前 profile 审批禁用，需明确语义（接受 deny 或自建审批）。
- **D4 prefix cache 代价**：工具表变化 → system prompt 变化 → prefix 失效是合理推断，但无法从 API 契约证实；“仅在集合变化时 restrict” 是正确原则，具体代价需实测。
- **D5 双份 disposer**：restrict/guard 在 `agent/created` 拿 `agent.ctx` 后注册，disposer 同时挂进 `agent.ctx.effect()` 与插件自身 effect（`practices.md:19`），否则卸载插件时 agent.ctx 上的注册不会自动清理。
- **D6 审计持久化**：不 append 自定义 session event（`practices.md:21`）；用 `storageDomain.open(spec)` 持久化 JSONL，不裸写文件。
- **D7 一致性源**：guard 的判定源与 restrict 的 deny 集合共用同一份 `allowed_tools`，避免两处策略漂移。
- **D8 代码注释/日志用中文，标识符与 API 名保留英文**（用户全局规则）。
- **D9 分组/插件维度收敛**：为覆盖竞品「按插件/分组管理」，registry 元数据增加 `plugin` + `group` 字段，policy 增加 `denyPlugin` / `denyGroup` 规则；规则优先级工具级 > 分组级 > 插件级 > 默认 deny（见需求 FR11）。

## 4. 架构

```
dsh-tools-access/
├── index.js          # 钩子接线 + 本轮上下文状态（唯一有副作用的层）
├── lib/
│   ├── intent.js     # 意图解析，规则优先；LLM 兜底计入预算
│   ├── registry.js   # 工具元数据覆盖表：cost/risk/requiresIntent/requiresApproval/plugin/group/estimatedTokens
│   ├── policy.js     # 意图标签 → 工具白名单，默认 deny；支持插件/分组级规则
│   ├── compat.js     # 同类门禁插件冲突检测与 coexist 诊断（Phase 9）
│   ├── config.js     # 配置规范化/校验/场景解析（Phase 10）
│   ├── ops.js        # 策略干跑与只读状态快照（Phase 10）
│   ├── discovery.js  # 动态/MCP/第三方工具发现与登记辅助（Phase 11）
│   ├── backends.js   # 可选增强后端接口（Phase 11）
│   ├── audit.js      # JSONL 审计（不记参数内容），走 storageDomain
│   └── quota.js      # 预算：调用次数 + token 估算双维度
└── docs/
    ├── requirements.md
    └── development.md
```

### 数据流（一轮请求）

```
agent/inbox/inserted (emit)     → 同步规则预判，写 intent 缓存
agent/pre-step (waterfall)      → await 意图解析(含LLM兜底) → 查 policy → 更新 allowed_tools
                                  → 集合变化时 ctx.tools.restrict({deny}) → 配额计量(超限注入/拒绝) → next()
model request                    → 模型只见裁剪后的工具表
tools/pre-execute (waterfall)    → 不在 allowed_tools → deny；requiresApproval → ask；超预算 → deny
ctx.tools.guard (同步兜底)       → 不在 allowed_tools / 超硬预算 → 拒绝（pre-execute+approval 之后执行）
tools/result (emit)              → 审计实际调用结果与费用
```

## 5. 模块设计

- **lib/intent.js**：`parseIntent(messages): IntentTags`（同步规则）+ `parseIntentLlm(messages): Promise<IntentTags>`（兜底，计预算）。输出能力标签，不绑定工具。
- **lib/registry.js**：
  - `metadataFor(toolName): ToolMeta | undefined`
  - `toolsByPlugin(plugin): string[]`
  - `toolsByGroup(group): string[]`
  - 默认策略（未登记工具的 deny/低风险二选一，见需求 C3）。
  - `ToolMeta = { cost, risk, requiresIntent, requiresApproval, plugin, group, estimatedTokens }`。
- **lib/policy.js**：`allowedTools(intentTags, messages): string[]`，默认 deny，高成本工具仅明确意图放行；规则优先级工具级 > 分组级 > 插件级 > 默认；含逃生口检测 `escapeHatch(messages)`。
- **lib/audit.js**：`record(entry)` 追加 JSONL（摘要/意图/暴露/调用/决定/理由/费用），不含参数。
- **lib/quota.js**：`consume(step, estimatedTokens): BudgetDecision`（allow / injectWarn / deny），调用次数与 token 估算双维度累计。
- **index.js**：`agent/created` 拿 `agent.ctx` 注册 restrict/guard 并双份管理 disposer；`agent/pre-step`、`tools/pre-execute`、`agent/inbox/inserted`、`tools/result` 接线；维护 `Map<SessionId, TurnState>`。

## 6. 实施计划（映射到模块）

- **Phase 1**：骨架 `index.js` + `lib/*`，接线层只挂钩子，各模块可独立单测。
- **Phase 2**：`registry.js`（含 plugin/group/estimatedTokens）+ `policy.js`（含工具/分组/插件级规则、默认 deny、逃生口）。
- **Phase 3**：`intent.js` 规则优先 + LLM 兜底（计预算）。
- **Phase 4**：`agent/pre-step` 接裁剪，维护统一状态对象。
- **Phase 5**：`tools/pre-execute` + `ctx.tools.guard()` 成对接入。
- **Phase 6**：`quota.js` 双维度计量 + `audit.js` 走 `storageDomain` + 审批语义。
- **Phase 7**：MVP 联调，逐条过验收标准（含 C1 审批禁用语义、C2 code mode 边界）。
- **Phase 8**（可选，暂缓）：门禁插件冲突检测、`dsh-gov`/`dsh-claw-gate` 增强后端、元工具网关。

### Phase 7 联调状态（2026-12-15）

- 69 项单测/集成测试全部通过（12 个测试文件；含同步 `tools/change` 重入、逃生口恢复、`universe` 保留回归）。
- 实机会话确认：`restrict` 生效（重工具从当前工具面隐藏）、预算告警与超限拒绝触发、插件已启用。
- 实机发送“全部工具”成功释放限制并恢复全部工具，审计记录 `event:"escape"` 与后续 `tool_call`/`tool_result`。
- 审计存储域生命周期已补关闭；重启后验证持久化续写（重启前 seq 330 → 重启后 seq 331 起继续递增）。
- C1：`approvalMode=ask` 交由宿主审批；宿主审批禁用时由宿主拒绝（插件侧 `deny` 模式直接拒绝）。实机验证（2026-12-15）：意图 `automation` 下调用 `schedule_edit`（不存在的 id，action `delete`），宿主返回 `Error: the user rejected tool "schedule_edit"`，未创建或修改任何定时任务，无自动执行。
- C2：`run_code` 永不进入 deny；实机验证（2026-12-15）修正了“只能拦截入口、拦不到内部调用”的假设：新建 PTC 预设会话中模型可见 `run_code`，在 `simple_qa` 意图轮次调用被 pre-execute 以 `工具 run_code 未在本轮允许列表中（意图：simple_qa）` 拒绝（预期行为）；`coding` 意图下 `run_code` 放行，程序内 JavaScript 执行成功（1..9 求和返回 45，inspect 输出正常）。程序内 `tools` 只绑定放行工具（共 15 个键；`pwsh`、`plugin_manager`、`read_image` 可调用），未放行的 `list_agents`、`send_message`、`web_search` 为 `undefined`、无法发起调用，因此 code mode 下未放行工具实际不可达。补测：程序内调用已绑定但需审批的 `schedule_edit`（action `delete`，不存在 id `nonexistent-probe-task-20261215`），在到达调度实现层前被拒绝，抛出 `ToolCallError：schedule_edit the user rejected tool "schedule_edit"`，确认未绕过审批（本会话审批策略为“从不请求用户批准”）。
- 卸载清理与审计关闭已补充单测（`tests/integration.test.js`：卸载时关闭审计存储域并等待队列写入完成、`agent.ctx.effect` 清理释放 restriction）；全部 7 个测试文件通过。
- 配置收紧（2026-12-15）：`cordis.patch.yml` 与代码默认改为 `unknownTools: deny`、`maxCalls: 60`、`maxTokens: 60000`；未登记的新工具默认拒绝，需通过 `registryOverrides` 或显式白名单放行。
- Phase 8 暂缓（2026-12-15 评审决定）；`never` 审批链路、子 Agent 边界与 code mode（入口拦截、`run_code` 执行、程序内工具绑定与程序内审批门禁）均已实机验证通过。后续完全体路线图见 `docs/roadmap.md`。
- `plugin_manager` 已显式登记进 `lib/registry.js` 的 `DEFAULT_TOOLS`，并要求 `requiresIntent: ['dsh']`（仅 DSH/插件相关意图放行）；补充 `tests/registry.test.js` 与 `tests/policy.test.js` 用例，既保证 `unknownTools: deny` 下仍可在 `dsh` 意图管理插件，也避免任意意图下调用 `set_plugin` 禁用门禁插件绕过策略。
- 实机热卸载/重载（2026-12-15）：`plugin_manager set_plugin` 禁用 `include:tools-access` 返回 `application: "applied"`，禁用窗口内受限工具（schedule/subagent 等）恢复可见；重新启用返回 `applied`，条目 `fiberPhase: "active"`，当前已存在 Agent 的工具面按新策略重新收紧。
- 重载后实证：当轮意图为 `simple_qa` 时，`apply_patch` 等写工具即使仍在工具定义中也会被 pre-execute 以 `TOOL_NOT_ALLOWED` 拒绝，说明重载后策略对已存在 Agent 即时生效。
- code mode 入口确认（2026-12-15）：单独启用 `include:tool-registry-ptc` 会因 `Only one root tool registry may be installed in each scope` 激活失败（已恢复为禁用）；`run_code` 只在 PTC Agent 预设替换根工具注册表时可用，后续已在 PTC 预设会话中完成实机验证（见下方条目）。
- 子 Agent 边界实机验证（2026-12-15）：派生子 Agent（`sub-intent-check`）并在其任务消息中包含 shell/file_ops 意图，子 Agent 成功获得并调用 `pwsh`（执行 `node -v`，因 PATH 无 node 返回 CommandNotFoundException）与 `read`（读取 `package.json` 得到 `@local/dsh-tools-access`），证明任务消息被正确解析为意图、未发生误裁剪。
- PTC 会话实机报告（2026-12-15）：`run_code` 在 `simple_qa` 轮次被入口策略拦截，提示 `工具 run_code 未在本轮允许列表中（意图：simple_qa）`；这与 `lib/registry.js` 中 `run_code.requiresIntent` 的预期一致，非代码问题。
- PTC code mode 实机验证（2026-12-15）：`run_code` 内 JavaScript 正常执行（1..9 求和 45），`inspect` 正常；程序内 `tools` 仅绑定策略放行工具（15 个键），`pwsh` 执行 `probe-ok` 成功、`plugin_manager` 列表成功（243 个插件）、`read_image` 进入放行路径（探测文件不存在报 not found）；未放行的 `list_agents`、`send_message`、`web_search` 在 `tools` 中为 `undefined`，无法调用也未触发权限拦截错误。
- PTC 程序内审批门禁实机验证（2026-12-15）：程序内绑定 `tools.schedule_edit`（`typeof === "function"`），以 `action: "delete"` 调用不存在的任务 id `nonexistent-probe-task-20261215`，在到达调度实现层之前被拦截，抛出 `ToolCallError：schedule_edit the user rejected tool "schedule_edit"`；未绕过审批。
- Phase 8 路线图执行（2026-12-15）：`lib/intent.js` 的 `file_ops` 规则补充 `落盘`、`存档`、`保存到`、`保存至`、`写到`；`coding` 规则补充 `路线图`、`roadmap`、`执行计划`；`plugin_manager` 加固为 `requiresIntent: ['dsh']`；新增对应意图/策略/registry 单测，以及父子 Agent 预算隔离集成测试（父调用 `subagent` 只计父一次，子 Agent 使用独立配额）；全部测试通过（49 项）。
- Phase 8 阻塞项（2026-12-15）：`plugin_manager list_bundles` 显示 `@nanmicoder/dsh-agent-teams` 为 installed=true、enabled=false（profile 全局禁用），插件列表中无 `include:agent-teams` 条目；真实 `agent_teams` 验证需在隔离 profile 或备份后全局启用该 bundle，并配合 `multi_agent` 意图实测 allow/ask/deny 后还原。
- Phase 8 PTC 预算/审计探针（2026-12-15，已执行）：在 PTC 会话 `coding` 意图下，`run_code` 程序内连续调用 `tools.read` 65 次：成功 59 次，第 60 次首次失败（`ToolCallError`，消息 `调用次数超预算（61/60）`，error.code 为 `read`）。`run_code` 入口占 1 次预算，59 次内层 `read` 后达到 60/60，确认内层调用计入 `maxCalls` 预算。审计存储 `D:\DSHData\.dsh\storages\tools_access_audit\entries` 中该会话（`session-2b580343-8484-49bd-ba73-a80d28d69d47`，turn 4）存在内层事件：`call_id` 形如 `<run_code_call_id>:ptc:N`，统计为 `tool_call` allow 59 次、deny 6 次，`tool_result` success 59 次、error 6 次（result 记录带 `nested:true`）；首次 deny 为 `call_00_GqsVhzrrXn5EG1EE4pzh2098:ptc:60`，理由「调用次数超预算（61/60）」，`budget_remaining.calls` 为 0，确认内层调用已纳入预算与审计。
- Phase 8 父子预算实机确认（2026-12-15）：历史审计记录显示父 Agent 调用 `subagent` 时父预算 calls 由 58 降至 57（session-`c5ac01e2`，seq 750）；子 Agent 独立会话 `1d28d62a-8f59-422e-a499-4972f244a60b` 从 60/60000 起算（seq 751/752/755），其 `pwsh`/`read` 依次消耗子预算（60→59→58），父 Agent 同时继续消耗自身预算（seq 757 为 56）；确认父子 Agent 预算相互隔离、父调用子只计父一次。
- Phase 8 `agent_teams` 实机验证（2026-12-15，已完成并还原）：临时启用 `@nanmicoder/dsh-agent-teams` bundle 与 `include:agent-teams` 插件（两次 `applied`、无警告）；allow 路径 `agent_teams_status` 放行执行（返回 `you do not lead or belong to any active team yet`），ask 路径 `agent_teams_create`（`approval: "required"`）被宿主 `approval: never` 拒绝（`Error: the user rejected tool "agent_teams_create"`），未创建团队；随后 `set_plugin include:agent-teams enabled:false` 与 `set_bundle @nanmicoder/dsh-agent-teams enabled:false` 均 `applied`，`list_plugins` 总数回到 243、`include:agent-teams` 消失、profile `cordis.patch.yml` 保持原样（`disabled: true`）、`include:tools-access` 仍为 `active`。`agent_teams` 的 `TOOL_NOT_ALLOWED` deny 路径由策略单测与通用实机拒绝覆盖，未在该插件启用状态下单独实测。
- Phase 9 冲突检测（2026-12-15，开发完成、待重载）：新增 `lib/compat.js`，通过只读 `config` 服务按同类门禁包名特征检测（不依赖 entry id），支持 `compat: off | warn | merge`（默认 `warn`；`merge` 仅显式接受共存，不自动停用/接管其他插件）；启动时输出告警/声明并写 `compat` 审计事件；新增 `tests/compat.test.js` 与多门禁 restriction 叠加集成测试（外部限制保留、本插件卸载只释放自身限制）；详见 `docs/compat-matrix.md`。当前 profile 未安装同类门禁插件，实机检测未触发，检测逻辑由模拟 config 服务测试覆盖。

- Phase 10 配置与可运维性（2026-12-15，开发完成、待重载）：新增 `lib/config.js`（规范化、`validateConfig` 可操作校验、按意图标签选择 `scenarios`、场景 budget/approvalMode/policy 合并）与 `lib/ops.js`（`dryRun` 策略干跑、`statusSnapshot` 只读状态）；`index.js` 启动时校验配置（非法字段抛出并阻止激活），新轮按场景应用预算/审批/策略；新增 `tests/config.test.js`、`tests/ops.test.js`，并补集成测试验证干跑与真实 `tools/pre-execute` 逐工具一致、场景预算覆盖生效；当前 10 个测试文件、63 项测试全部通过。详见 `docs/operations.md`。

- Phase 11 动态工具发现与增强后端（2026-12-15，部分完成）：新增 `lib/discovery.js`（按前缀推断插件、为 MCP/第三方工具生成 `registryOverrides` 建议与登记指引），未登记工具保持 `unknownTools` 保守拒绝且拒绝原因带登记路径，`index.js` 对未登记工具去重告警并写 `discovery` 审计事件；新增 `lib/backends.js`（可选增强后端接口：默认关闭，按 `enhancedBackend.service` 解析服务，`evaluate` 仅可进一步 deny/ask，失败/缺失回退本地策略，支持灰度回滚）；新增 `tests/discovery.test.js`、`tests/backends.test.js` 与增强后端集成测试。当前 12 个测试文件、69 项测试全部通过；元工具网关暂缓（单一来源见 `docs/DETAIL.md`「已知限制」）。
- Phase 11 元工具网关暂缓（2026-12-15）：核实 DSH 公开扩展点后，`ctx.tools.execute` 的查找会经过 `restrict` 后的 scope 可见集，被隐藏的底层工具无法由网关经原管线转发；当前也没有稳定的“隐藏但可调用”元工具转发契约。若强行直调工具会绕过 restrict/其他门禁/审批，破坏权限等价，因此决定暂缓，待上游提供原生元工具转发能力或公开 ToolBatch 契约后再实现。

### Phase 10A–12 增量实施状态（2026-12-15）

- P0 前置确认：基线 `node --test tests/*.test.js` 为 12 个测试文件、69 项全绿；完成后为 13 个测试文件、80 项全绿（新增 `tests/capability-proposal.test.js`）。
- P0 重载确认（阻塞记录）：本工作区会话无法在 DSH GUI 内触发热重载；Phase 9 `compat` 启动无告警/无误报、Phase 10 `dryRun` 与真实 `pre-execute` 一致需在用户重载插件后实机确认，验收保留为未完成项，不跳过。
- A1 会话能力集 + 统一上下文：新增 `lib/capability.js`（能力标签、入口默认能力集、`upgradeCapabilitySet` 单向升级、`scenarios` → capability profile 映射）、`lib/context.js`（`computeTurnContext` 统一产出 `capabilitySet / allowedTools / visibleReasons / budget / intentTags / proposal / capabilityGrant`）；`scenarios.*.capabilities` 兼容映射生效，旧 `scenarios` 配置仍可加载。
- A2 可见工具交集：`lib/policy.js` 新增 `resolveVisibleTools` / `resolveVisibleToolsDetailed`（能力集 ∩ 预算允许 ∩ 已登记），`restrict`、`pre-execute`、`guard`、`dryRun` 共用；`restrict` 仅在集合变化时调用；`discovery` 只建议不自动登记。
- A3 fail-closed 与预算闸：意图输入读取/解析异常 fail-closed 保留当前能力集与预算；`turnBudget`/`budget` 按轮、`sessionBudget` 跨轮；`onBudgetExceeded: deny | ask` 默认 `deny`；子 Agent 独立配额且默认不继承父高风险能力。
- A4 guard 能力校验 + proposal：新增 `lib/proposal.js`（`createProposal` / `evaluateProposal`，能力未授予 deny、高风险 ask、`autoApprove` 默认关闭），`pre-execute` 接入 proposal；guard 同时校验 `allowed_tools` 与 `capabilitySet`，`capabilityGuard: warn | enforce` 默认 `enforce`（warn 仅审计不拦截，可灰度回滚）。
- A5 审计与运维：审计增加 `capability_grant`、`proposal`、`visible_reason`、`deny_reason`、`capability_set` 等字段，仍经 `sanitizeAuditEntry` 过滤参数原文；`statusSnapshot` 输出能力集、预算余量、最近 proposal 与最近拒绝；`docs/operations.md` 已更新。
- A6 规则健康度：`INTENT_RULES` 带 `priority / owner / examples`，`validateIntentRules` 校验正反例；`createRuleStats` / `recordRuleStats` / `summarizeRuleHealth` 统计命中、兜底与用户覆盖，对兜底比例过高和长期未命中（含从未命中）告警；LLM 兜底保持可选且 fail-closed。
- A7 度量与矩阵：`scripts/measure-restrict.mjs` 测得 8 轮**模拟**会话中 `restrict` 初始 1 次、总计 3 次、额外触发 2 次；额外触发均值 2/8=0.25 次/轮，总触发均值 3/8=0.375 次/轮（**simulated-only**，实机频率复核待重载，Phase 12 该项保持 open）；仅在能力集/可见集变化时触发，follow-up 与能力未变轮次不重复调用，故不会每轮打断 prefix cache；集成矩阵覆盖能力集、proposal、guard 能力校验、fail-closed、sessionBudget、子 Agent 能力隔离等场景并全部通过；`compat-matrix.md` 增加升级检查清单。
- A8 元工具网关暂缓文档化：保留暂缓决策；详细说明以 `docs/DETAIL.md`「已知限制」为单一来源，`docs/operations.md` 与 `docs/compat-matrix.md` 升级检查清单只做交叉引用，不实现绕过 `restrict` 的转发。
- 待办（阻塞于实机重载）：重载后确认 Phase 9/10 行为、在实机环境复核 `restrict` 调用次数与 prefix cache 影响。

### 2026-12-16 意图/能力缺口增量补强（Step 0–5 完成，Step 6 阻塞）

- Step 0 前置确认（2026-12-16）：`tools/pre-execute` 当时仅做工具名 allowlist、审批、增强后端、预算与 guard 能力校验，无参数级校验；`shell` 不在入口默认能力集，但意图为 `shell/coding/automation` 或场景 capabilities 含 `shell` 时会进入可见集；因此 ⑧ 参数级校验单列为独立安全项，不并入意图 P2。**2026-12-18 已落地实现与回归**（`lib/paramguard.js` + `tests/paramguard.test.js` + `tests/wiring.test.js`，见 §8）。
- Step 1 路线图盘点：`docs/roadmap.md` 更新基线并新增 §5.2 十二条状态清单（①④⑪缺失；②③⑤⑥⑨⑩部分；⑦⑫完成；⑧独立安全项），记录 `capabilityGuard:'warn'` 的防御性冗余（当前流程数学不可达，保留灰度回滚）与 Phase 12 E2E 矩阵状态。
- Step 2 能力校验抽纯函数：`lib/capability.js` 新增导出 `checkCapabilityGuard(allowedTools, capabilitySet, mode='enforce', registry)`；`index.js` guard 调用该纯函数，调用点保留并加注释（enforce 拒绝 / warn 告警放行，`explicitGrant` 保持逃生口语义）。
- Step 3 规则健康度表驱动测试：`lib/intent.js` 导出 `RULE_HEALTH_META`；`tests/intent.test.js` 新增 18 条规则正反例全覆盖（规则数 === 护栏元数据数）、缺失样例校验失败、多标签并集与显式 override 正反例测试；`tests/capability-proposal.test.js` 新增 `checkCapabilityGuard` 人为不一致输入单测。
- Step 4 配置校验：确认 `tests/config.test.js` 已覆盖 `capabilityGuard` 默认 `enforce`、仅接受 `warn|enforce`、非法值回退并报错。
- Step 5 E2E 矩阵：新增 `docs/e2e-matrix.md`（standard/PTC/minimal × 简单问答/编码/自动化/多 Agent/子会话，逐格列出 allowed_tools 两套口径、restrict 次数、预算消耗、审计字段与判定方法）；Step 0–5 收尾时为 13 个测试文件、85 项测试全绿（`node --test tests/*.test.js`）。
- Step 6 重载确认：阻塞——当前 GUI 会话无法触发热重载，Phase 9 compat、Phase 10 dryRun/pre-execute 实机确认与 E2E 矩阵执行保留为未完成项，不跳过；Step 7 十条 P2 留待后续按 `docs/roadmap.md` §5.2 推进。

### 2026-12-16 P1 测试口径澄清、状态标记与契约测试补充

- 测试覆盖口径：80→85 的 +5 为 **5 个独立测试项**——`tests/config.test.js:69` 的 `capabilityGuard` 配置测试（1）＋`tests/intent.test.js` 的规则健康度表驱动 / 缺失样例校验 / 多标签与 override 测试（3）＋`tests/capability-proposal.test.js` 的 `checkCapabilityGuard` 测试（1）。其中“18 条规则”是 1 个表驱动测试内循环的**参数化断言/数据行**（每条规则校验正反例等，运行时 ≥36 条循环断言），**不计为 18 个测试项**。该 5 个测试项对应新增测试代码含 45 处 `assert` 调用点。文档此前“80→85 +5”表述已按此口径明确。
- 契约测试补充（本轮新增 4 项，测试总数 85→89，仍为 13 个测试文件、全绿）：① 能力集会话化：简单→coding 单向升级、后续简单/follow-up 不降级、可见集未变不重复 `restrict`、会话间能力集隔离；② 统一上下文对象与各层同源：`computeTurnContext` 字段完整性，及 `dryRun`/`pre-execute`/`guard`/`restrict` 判断一致；③ proposal 不替代 guard：低风险 `autoApprove` 仅表示提案决策，未授予能力仍被 guard 拒绝，高风险已授予能力仍走 `ask`；④ fail-closed 落点：LLM 兜底流异常时不扩权且保留已有能力。新增测试代码含 33 处 `assert` 调用点（含循环内断言）。
- 覆盖盘点结论：能力集会话化、proposal 决策、统一上下文、fail-closed（输入读取异常＋LLM 兜底异常）现均有单测/集成契约测试；85 项仅证明单测/集成层，不代表实机闭环。
- 状态标记：`docs/e2e-matrix.md` 顶部与第 5 节标记 **blocked-by-hot-reload**；`restrict` 频率测量（0.25 次/轮为额外触发均值，总触发 3/8=0.375 次/轮）标记 **simulated-only / open**；Step 6 实机确认与 E2E 矩阵执行仍阻塞，Phase 9/10 整体验收未完成。
- 元工具网关暂缓说明已统一：`docs/DETAIL.md`「已知限制」为唯一详细来源（含“待上游原生 meta-tool 或公开 ToolBatch 契约”），`docs/operations.md` §12 与 `docs/compat-matrix.md` 升级检查清单改为交叉引用。
- 遗留：Step 7 十条 P2 保持 open；意图解析结构化 12 条已完成设计与用例文档 `docs/intent-structured-design.md`（仅设计，行为实现未合入，待 Phase 9/10 实机闭环后再推进）。

### 2026-12-16 P1 覆盖矩阵、元工具单一来源与 P0 重载窗口

- 新增 `docs/coverage-matrix.md`（契约测试 C1–C4 映射：能力集会话化 `tests/capability-proposal.test.js:435`、统一上下文 `:476`、proposal/guard `:518`、LLM fail-closed `:558`；机制维度×测试证据×E2E 单元格表；缺口 ①–⑫ 漏测边界与结论）。明确 89 项仅覆盖单测/集成层，不是实机闭环。
- 元工具网关暂缓说明统一：`docs/DETAIL.md`「已知限制」为唯一详细来源，`docs/operations.md` §12、`docs/compat-matrix.md` 升级检查清单、`docs/roadmap.md:96` 与 `docs/development.md` 相关条目只做交叉引用；不实现绕过 `restrict` 的转发。
- P0 重载窗口核查：desktop profile 的 `@local/dsh-tools-access` 当时**未出现在** `package.json` 的 `dsh.profile.bundles` 列表中（该 profile 无 `enabled` 字段，是否参与合成只由 `bundles` 列表决定；此处原表述“`enabled:false`”不准确，见 §6.1 事实澄清）；需先加入 `bundles` 并在 GUI 重载窗口重载后执行 Step 6。Phase 9/10 实机确认、E2E 矩阵与 restrict 实机频率继续 **open/blocked**，未跳过。
- P2 意图用例评审：`docs/intent-structured-design.md` §6 记录 12 条缺口用例逐条评审通过；①③④⑤⑥⑪ 缺失、②⑤⑥⑨⑩ 部分、⑦⑫ 已完成保留回归、⑧ 参数级校验为独立安全项；未改动 `lib/intent.js` 行为，行为实现待 Step 6 闭环后按 P2 推进。

### 2026-12-16 批 1–3 增量修复（红→绿）

- 批次 1：新增失败测试并修复：② `createProposal` 携带 `requiredCapabilities`，`evaluateProposal` 按任一命中判断能力（parallel 下 `agent_teams` 不再误拒）；⑪ `recordRuleStats` 仅统计 `engine==='rule'` 的命中，LLM 兜底标签不计规则命中；⑩ `defaultAction` 对非基础低风险工具生效，内置 `read/glob/grep/ask_user_question` 通过 registry `baseAllow` 保留兜底放行（避免默认 `deny` 破坏已验证的简单问答/编码读取能力）。
- 批次 2：新增失败测试并修复：③ LLM 兜底消耗同时计入轮次与 `sessionBudget`；超预算（轮次或会话）不合并 LLM 标签、不升级能力集；LLM 流异常按 usage 或文本估算 `usageTokens` 计费；①b `policy.budgetAllowsTool` 考虑 `usedCalls/usedTokens` 与 `sessionQuota`，`index.js` recompute 传 `quota/sessionQuota`，`ops.dryRun` 接受 `options.quota` 值快照并保持纯函数；⑥ 先只读核实 DSH：`tools/result` 在 ask 被拒后由 `pipeline.finish/notifyResult` 触发，结果带 `ApprovalError` 与 `APPROVAL_REJECTED/APPROVAL_CANCELLED/APPROVAL_UNAVAILABLE`（源码 `dsh-tools/src/pipeline.ts` 与 `error-codes.ts`）；据此在 `tools/result` 对 `state.reservations` 回滚配额并写 `reservation` 审计，预算 ask 审计带 `reservation.pending`。
- 批次 3：新增失败测试并修复：④ `risk: 'high'` 且非 `run_code`（`proposalExempt`）的工具也生成 proposal；⑤ 仅 `escape` 跳过 guard 能力校验，`allowTools/allowGroups/allowPlugins/unknownTools:allow` 不再豁免（pre-execute proposal 的能力集也同步收紧）；⑦ 无 Agent/无 state 的 pre-execute/guard 一律 fail-closed；⑧ `restrict` 注册失败清空 `allowedTools` 并保留错误审计；⑨ 注册 `/tools-access status`（`commands` 服务可用时），输出扩展后的 `statusSnapshot`（含 `sessionBudget`、`pendingReservations`）；①a `docs/operations.md` §3 补齐干跑限制，`docs/coverage-matrix.md`/`docs/roadmap.md` 将 ⑫ 从“完成”降为“部分”。
- 测试结果：新增 15 项测试（全部先红后绿），全量 **14 个测试文件、109 项测试全部通过**；仅单测/集成层，E2E/Phase 9/10 实机确认、restrict 实机频率仍未完成。
- 遗留：Step 7 十条 P2 在 4 处引用但仓库无原始定义（悬空引用）；需用户提供原始十条或授权按 `docs/intent-structured-design.md` §3 的 12 条重建并标注“重建，非原始”。
- 2026-12-16 审批回滚字段路径排除：已安装 `app.asar` 的 `prepare` 在拒绝时写入 `error: { message: denialReason, ...denialInfo === undefined ? {} : { info: denialInfo } }`，`approvalDenial` 的 `info` 为 `{ name: "ApprovalError", code }`。`index.js` 读取的 `result.error.info.name` / `result.error.info.code` 与这条路径一致，回滚条件不改。单测 mock 与该形状相同，此前缺的是内核侧展开证据，不是另一套字段。例外：调用方已取消且审批结果为 cancelled 时，内核改走 `toolAbortedBeforeDispatchResult()`，结果不带 `ApprovalError`，该竞态不会回滚预留。

### 2026-12-16 Phase 9 compat 降级数据源（红→绿，含真机验证）

**背景**：Phase 9 正面测试（§6.6.6）实证 desktop 宿主 `ctx.get('config')` 为 `undefined`，`lib/compat.js` 在守卫处直接 `return []`，导致"未检测"与"无冲突"在审计中**完全无法区分**——这是本项要解决的核心问题。

**改动**（3 项，全部先红后绿）

| 项 | 内容 |
|---|---|
| 新增 `detectFromStartedBundles(startedBundles, packages)` | 用 `profileContext.startedBundles` 做包名级匹配，作为 config 服务缺失时的降级源 |
| 新增 `diagnoseCompatDetailed(sources, compatConfig)` | 返回显式 `source`（`config-service` / `started-bundles` / `none`）。两种源都不可用时 `level='none'` 并给出可操作说明，**禁止伪装成"无冲突"** |
| `index.js` 接线 | 每次激活都写一条 `compat` 审计：`source` 字段标明数据源；检测执行且无冲突时写 `decision:'ok'`，使"检测过"有据可查。`diagnoseCompat` 保留为兼容包装 |

**降级源的已知局限（代码注释与文档均已写明）**：只覆盖 `dsh.profile.bundles` 列表，**不含** patch `- insert:` 插入的条目；只反映"列表里有"，**不反映**运行时启停；不提供 graph row id，只能做包名级匹配。属能力降级，不宣称等价。

**测试**：新增 3 项（降级源命中 / 两源皆不可用须标 `source:'none'` / config 服务优先），另更新 1 项旧测试（原先断言"静默返回 null message"，即固化了缺陷行为，已改为断言"必须给出可操作说明"）。全量 **14 个测试文件、112 项全绿**（当日 R9 修复后为 113 项，R10 后为 114 项）。

**真机验证（关键，非仅单测）**

- 重启前抓审计快照：2198 文件 / maxKey 2198。
- 重启后新写入 **`seq=2199`**：`event:"compat"`、`decision:"ok"`、`mode:"warn"`、**`source:"started-bundles"`**、`conflicts:[]`、`reason:"compat 检测已执行，未发现同类门禁插件"`。
- 审计完整性五项判据（`audit-snapshot.mjs verify`）全 true：2198 → 2201 文件、maxKey 前进、历史文件零改动、无覆盖、无回退。
- ⇒ **证明降级源在真实 desktop 宿主内确实执行并写出了"已检测"的证据**，这是 Phase 9 此前最缺的一环。

**状态**：Phase 9 **判定通过（路径级）**，见 §6.6.8。本节的降级源证明"检测会执行且能报告无冲突"；§6.6.8 的正向注入进一步证明"`warn` 分支可达、`conflicts` 能非空、恢复后回到 `ok`"。**限定**：命中的是配置里显式写入的本插件自身包名，属路径验证；profile 内仍无真实第三方同类门禁（`isGatePackage` 对 12 个依赖全 false），"与真实门禁共存时是否正确告警"未被覆盖。

**证据**：`docs/evidence/2026-12-16/compat-event-seq2199-started-bundles.json`、`p9v2-verify.output.log`。

## 6.1 P0 配置变更记录（待重载验证）

> 本节只记录**已发生的变更事实**，不含任何实机结论。实机证据在重载后另起「实机验证记录」小节补充，本节不回填结论。

- 操作时间：2026-12-16 09:31 前数十秒（本次会话内的编辑操作，未单独记录操作时钟）；**文件 mtime**：`2026-12-16 09:31:00 (+08:00)`。两者不同源，mtime 只代表落盘时刻，不代表重载或生效时刻。
- 环境：desktop profile（`DSH_HOME = D:\DSHData\.dsh`，`C:\Users\<user>\.dsh` 为指向它的目录符号链接）
- 变更文件：`D:\DSHData\.dsh\profiles\desktop\package.json`
- 变更内容：在 `dsh.profile.bundles` 数组**末尾追加一个元素** `"@local/dsh-tools-access"`，并因此把原末尾元素 `"dshmarket"` 补上逗号。全文无其他改动。
- 变更前值：`dsh.profile.bundles` 末尾为 `"@michengai/dsh-archive-manager", "dshmarket"`；`dependencies` 中已存在 `"@local/dsh-tools-access": "link:E:/OwnSpace/dsh-tools-access"`
- 变更后值：`dsh.profile.bundles` 末尾为 `"@michengai/dsh-archive-manager", "dshmarket", "@local/dsh-tools-access"`
- 精确 diff：

```diff
@@ -28,7 +28,8 @@
         "@liustack/modsearch",
         "@deepseek-ai/dsh-client-ui-sidechat",
         "@michengai/dsh-archive-manager",
-        "dshmarket"
+        "dshmarket",
+        "@local/dsh-tools-access"
       ]
     }
   }
```

- 备份路径：`D:\DSHData\.dsh\profiles\desktop\package.json.bak-20261216`
  - 大小 **998 字节**，备份文件 mtime `2026-12-16 08:36:38 (+08:00)`（即被替换前原文件的最后写入时间）
- 校验和（SHA-256，完整值，可复现命令见下）：

| 对象 | 路径 | 大小 | SHA-256（完整） |
|---|---|---|---|
| 备份（变更前） | `D:\DSHData\.dsh\profiles\desktop\package.json.bak-20261216` | 998 B | `23B8422A3688E1813BEEBDDD6B7F82BC67D32832AFA6AF5C3644CF1A44F9D16C` |
| 变更后（**2026-12-16 09:31 时刻**） | `D:\DSHData\.dsh\profiles\desktop\package.json` | 1033 B | `807FED7638A33BF178A648AAE1509D36012163868DE1D631BD760C29B3A7422C` |

> ⚠️ **"变更后"校验和已过期，不要照抄**（风险 R5）。2026-12-16 09:45:40 宿主因移除 `dsh-prompt` 重写了该文件，当前实际为 **1005 B / `B54CFC6E6892F1E71BF458C82290E1C2B51663A34F1FF23C95CA769BDCA8706C`**（`dependencies` 中少了 `"dsh-prompt": "0.4.41"`，`bundles` 未变）。**引用前必须现场重算**，详见 §6.4 与 §6.3 R5。备份文件未受影响，其 SHA-256 仍为 `23B8422A…9D16C`（已复核）。

```powershell
# 复现这两个值
Get-FileHash 'D:\DSHData\.dsh\profiles\desktop\package.json.bak-20261216' -Algorithm SHA256 | Select-Object Hash,Path
Get-FileHash 'D:\DSHData\.dsh\profiles\desktop\package.json'             -Algorithm SHA256 | Select-Object Hash,Path
```

- 回滚方式（任选其一）。**两种方式回滚后都必须做 JSON 合法性校验，并且必须再做一次 GUI 重载**，否则运行中的进程仍持有旧配置，回滚不生效。

**方式一：用备份整体覆盖（推荐，最不易出错）**

```powershell
$p = 'D:\DSHData\.dsh\profiles\desktop\package.json'
$b = 'D:\DSHData\.dsh\profiles\desktop\package.json.bak-20261216'
Copy-Item $b $p -Force

# 校验 1：JSON 合法性
try { Get-Content $p -Raw | ConvertFrom-Json | Out-Null; 'JSON OK' } catch { "JSON FAIL: $_" }

# 校验 2：SHA-256 必须等于备份值（见下方「校验和」小节完整值）
(Get-FileHash $p -Algorithm SHA256).Hash

# 校验 3：bundles 里不应再出现该包
$o = Get-Content $p -Raw | ConvertFrom-Json
@($o.dsh.profile.bundles | Where-Object { $_ -eq '@local/dsh-tools-access' }).Count   # 期望 0
```

**方式二：手工删行（需同时修逗号）**

删掉 `bundles` 数组末尾的 `"@local/dsh-tools-access"` 这一行后，**必须把上一行 `"dshmarket",` 末尾的逗号去掉**，否则 JSON 尾部多逗号非法：

```diff
       "@michengai/dsh-archive-manager",
-      "dshmarket",
-      "@local/dsh-tools-access"
+      "dshmarket"
```

改完后同样执行上面的「校验 1 / 2 / 3」三步；`SHA-256` 应回到 `23B8422A...A44F9D16C`。**然后仍需 GUI 重载一次**，回滚才对运行中的进程生效。

- 依赖状态：`node_modules\@local\dsh-tools-access` 原本即为指向 `E:\OwnSpace\dsh-tools-access` 的符号链接，本次**未改动**、未重装依赖、未改动 `pnpm-lock.yaml`。
- 状态：**pending-reload-verification（已写入配置，待重载验证）**。未重载、未启动、未观察任何运行期行为。

### 事实澄清（避免交接误读）

- 该 profile 的 `package.json` / `cordis.patch.yml` 中**不存在** `enabled` 字段；bundle 是否参与合成只由 `dsh.profile.bundles` 列表决定。此前文档中“bundle 当前为 `enabled:false`”的表述不准确，实际含义是“未出现在 `bundles` 列表”。
- 本插件自身的条目启用状态由插件 `cordis.patch.yml` 的 `- insert:` 行提供，无 `disabled` 字段即启用；`@nanmicoder/dsh-agent-teams` 在 profile patch 中带 `disabled: true`，与本插件无关。

### 合成配置核对（**副本 profile，非 desktop 实机**）

> 重要：desktop profile 由 Electron 独占管理，`dsh --profile desktop --dump-config` 会直接报错 `profile "desktop" is managed exclusively by the Electron application`。因此本节结论来自一个**等价副本 profile**，**不是 desktop 实机运行结果**，不能替代 GUI 重载验证。

副本构造方式（一次性，已拆除）：

```powershell
$src = 'D:\DSHData\.dsh\profiles\desktop'
$dst = 'D:\DSHData\.dsh\profiles\probe-desktop'
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item "$src\cordis.patch.yml","$src\cordis.yml","$src\pnpm-workspace.yaml" $dst -Force
# package.json 逐字复制，仅改 name 避免与 desktop 撞名
$pkg = Get-Content "$src\package.json" -Raw | ConvertFrom-Json
$pkg.name = 'dsh-profile-probe-desktop'
($pkg | ConvertTo-Json -Depth 10) | Set-Content "$dst\package.json" -Encoding utf8
# node_modules 用 junction 复用，不复制、不重装
cmd /c mklink /J "$dst\node_modules" "$src\node_modules"
```

dump 命令与输出：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& 'D:\soft\DeepSeekHarness\resources\runtime\cli\bin\dsh.cmd' `
    --profile probe-desktop --dump-config *> <输出路径>
```

- 原始输出已归档：`docs/evidence/2026-12-16/probe-desktop-dump-config.raw.log`（114674 字节，1512 行）
  - SHA-256：`58886F9B2B1AB1024588B6E6561D149E33E23D3A542CD39ECEB44C5CB8CB0870`
- 摘要结论：
  - `@local/dsh-tools-access` 被合成进树，产生**恰好 1 个** `id: tools-access` 条目（`^- id: tools-access` 匹配 1 次，`^  name: '@local/dsh-tools-access'` 匹配 1 次），无重复插入。
  - 该条目 `config` 与插件 `cordis.patch.yml` 逐字一致：`defaultAction: deny`、`unknownTools: deny`、`llmFallback: true`、`approvalMode: ask`、`compat: warn`、`budget.maxCalls: 60`、`budget.maxTokens: 60000`、`warnRatio: 0.8`。
  - 全树匹配 `dsh-tool-gate` / `dsh-toolgate` / `dsh-tool-visibility` / `dsh-claw-gate` / `dsh-gov` 共 **0** 次，即该 profile 当前无同类门禁插件。
- dump 另输出两条 patch 告警：`patch: entry "agent-teams" not found`、`patch: entry "vision-router" not found`（这两个 id 在 profile patch 中有覆盖条目，但对应 bundle 不在 `bundles` 列表中）。**与本次改动无关**；且因 desktop 本体拒绝 dump，**无法确认 desktop 启动时是否同样输出这两条**，不作为结论。
- 副本 profile 与临时文件已删除，`profiles` 下仅剩 `desktop`。原始日志归档保留在上述 `docs/evidence/` 路径。

### 待验证项（本节为 §6.1 写作时的快照；现状见括号内更新）

- ~~GUI 重载后 Phase 9 `compat` 启动告警/误报~~ → **已执行并判定通过（路径级）**：先证明 config 服务不存在、实现 `started-bundles` 降级源（`seq=2199` 写出 `source:"started-bundles"`），再做正向注入得到 `seq=2202` 的 `decision:"warn"` + `conflicts:["@local/dsh-tools-access"]`，还原后 `seq=2205` 回到 `ok`。限定见 §6.6.8。详见 §6.6.6 / §6.6.7 / §6.6.8。
- ~~Phase 10 `dryRun` 与真实 `pre-execute` 一致性~~ → **部分执行**：v4 自检 5/5，集合 24/24 相等，但有效独立样本仅 5、逐决策仅在口径B 有 194/196（不一致 0），且不覆盖矩阵五场景，**不足以判定通过**，保持 open。详见 §6.6.3。
- ~~E2E 矩阵逐格执行（曾 `blocked-by-hot-reload`）~~ → 重载已解除（§6.6.1 GUI 重启完成）；~~`blocked-by-manual-gui-execution`~~ → **已解除**（2026-12-18T14:33Z `live-check.mjs` PASS，见 `docs/e2e-matrix.md` §6.2）。详见 §6.6.4。
- ~~`restrict` 真实调用频率（当前 `simulated-only / open`）~~ → **已实测**，状态改为 **`measured-thin-sample` / open**（真实数据 7 轮 / 2 会话）。详见 §6.6.5。

#### 审计 seq 观察方法（**辅助判据，不可单独作为重载成功的证据**）

```powershell
# 查询命令：列出审计域最新条目与其 seq / 事件 / 时间
$dir = 'D:\DSHData\.dsh\storages\tools_access_audit\entries'
Get-ChildItem $dir -Filter *.json |
  ForEach-Object {
    $r = (Get-Content $_.FullName -Raw | ConvertFrom-Json).record | ConvertFrom-Json
    [pscustomobject]@{ file=$_.Name; seq=$r.seq; event=$r.event; session=$r.session_id; ts=$r.ts; mtime=$_.LastWriteTime }
  } | Sort-Object mtime -Descending | Select-Object -First 20 | Format-Table -AutoSize
```

- 变更前基线（2026-12-16 09:42 核查）：目录共 **1618** 个条目，文件名 `000000000001`…`000000001618` 连续无缺口，历史最大 `seq = 1618`（2026-12-15T09:18:41Z）。
- **原判据已失效**：原计划"重载后从 1619 续写即说明成功"。实测该判据不成立——见 §6.2.2 的 `seq` 重置缺陷：新激活会从 `seq=1` 重新编号并覆盖历史文件，因此**不会**出现 1619 续写，反而会逐个覆盖历史条目。该判据在缺陷修复前不可用（修复后见 §6.2.3）。
- `seq` 只能作为辅助线索：它既受上述缺陷影响，也无法区分"插件激活"与"插件被反复激活/降级为内存记录"。判定重载成功必须以 §6.2 的多项证据交叉为准。

## 6.2 重载前预检发现的实机事实（2026-12-16，两项，均未改变任何验收状态）

> 本节只记录取证结果与性质判定。**没有**执行 Step 6，**没有**任何 Phase 9/10、E2E、restrict 结论。

### 6.2.0 数据丢失事故登记（2026-12-16）

- **事故性质**：审计数据完整性事故 —— 历史记录被静默覆盖，**不可恢复**。
- **直接责任人**：**本 Agent（AI 助手）**。事故不是外部因素、不是用户操作、也不是"机制不明"的偶发事件。
- **直接原因**：本 Agent 于 `2026-12-16 09:31:00` 编辑 `D:\DSHData\.dsh\profiles\desktop\package.json`，把 `@local/dsh-tools-access` 加入 `dsh.profile.bundles`；宿主随即在 `09:31:03.634Z` 重新应用本插件，插件 `apply()` 的首条 `restrict` 记录取到 `seq=1`，覆盖了同名的历史记录文件。**改配置 → 触发重新应用 → 缺陷取号 → 覆盖历史，因果链闭合。**
- **为什么能确定是我引起的**：改动前该 bundle **不在** `bundles` 列表中，等价副本 dump 中 `tools-access` 条目命中数为 **0**（§6.1 基线实验）；改动后同一 dump 命中 **1**。即该插件在 09:31 之前根本没有被加载，`09:31:03` 的激活只能由这次编辑引起。
- **加重情节**：本 Agent 在改动前**没有**意识到"改 profile 会立即触发插件重新应用"，因此没有在改动前冻结审计域、也没有在改动后立即检查 `seq`——导致覆盖发生后才被发现，历史数据无法挽回。
- **发现时间**：2026-12-16 09:42（重载前预检期间）。
- **发生时间**：2026-12-16 09:31:03（该次插件激活时写入）。
- **受影响对象**：`D:\DSHData\.dsh\storages\tools_access_audit\entries\000000000001.json` 与 `000000000002.json` 两条历史记录。
- **损失内容**：这两条原始记录（`seq 1`、`seq 2`）的内容已被新记录覆盖，**无法恢复**。核查结论：`trash` 目录为空；全盘仅有这一个 `tools_access_audit` 存储域（`D:\` 递归搜索确认）；无任何备份。
- **原基线失效**：此前文档反复引用的「审计域共 1618 条、最大 seq = 1618、重载后应从 1619 续写」这一判据**已失效**——不仅因为目录内容被污染，更因为缺陷本身会导致新激活从 `seq=1` 重新编号并逐条覆盖历史，**永远不会**出现 1619 续写。
- **时序判断改法**：此后判断审计事件先后**一律按记录内 `ts` 字段排序**，不得使用文件名或 `seq` 的大小关系（`seq` 已不单调）。查询命令见 §6.1「审计 seq 观察方法」。
- **影响面**：`seq 1`/`seq 2` 在事故前对应的历史会话内容已丢失，任何依赖"从头追溯该审计域完整事件流"的分析都不再成立。`seq 3..1618` 的文件在事故后未再变动（mtime 均为 2026-12-15），其内容已按 SHA-256 冻结存档（见 §6.2.2 证据路径），但**冻结是在事故之后做的，无法反证它们"从未被改过"**——只能说自冻结时刻起内容固定、可校验。
- **处置**：根因已在本次任务 P0-B 于代码层修复并补回归测试（修复细节见 §6.2.3）；事故记录本身不删除、不美化、不转嫁给"机制不明"。**责任归属明确：由本 Agent 的配置编辑触发**（见本节「直接责任人」）。

### 6.2.1 事实一：插件在 09:31:03 被激活，触发者就是本 Agent 的配置编辑（已确认）

观察到的原始记录（已归档，见下方证据路径）：

| 项 | 值 |
|---|---|
| 审计写入时间（文件 mtime） | `2026-12-16 09:31:03` / `09:31:04` |
| 记录 ts（UTC） | `2026-12-16T01:31:03.634Z`（restrict）、`01:31:03.637Z`（discovery） |
| session_id | `session-6cbec01b-f78a-4d12-bac3-dda7c295e5cd`（本工作区 `E:\OwnSpace\dsh-tools-access` 的会话，目录创建于 12-15 17:31:42） |
| 记录一 | `event: restrict`、`decision: restrict`、`reason: initial`、`capability_set: ["simple_qa"]`、`intent_tags: ["simple_qa"]`、`intent_engine: default`、`allowed_tools` = 4 个（`glob,grep,read,ask_user_question`）、`deny_count: 83`、`budget_remaining {calls:60,tokens:60000}` |
| 记录二 | `event: discovery`、`decision: warn`、10 个未登记工具（`x_search, read_page, sidebar_open, compress, decompress, search_context, acp_status, acp_cache, acp_read_original_image, exit_plan_mode`），`unknownTools=deny` |

**为什么判定这是"插件 apply() 跑过"而非其他来源**：调用链与 `index.js` 代码逐段对得上：

1. `apply()` 末尾「处理插件安装前已存在的 Agent」→ `ensureState(agent, { silent: true })`（`index.js:1201`）；
2. `ensureState` 内 `applyRestriction(state, 'initial')`（`index.js:415`）→ 写 **`restrict` / `reason:"initial"`**；
3. 因 `silent: true`，`ensureState` **跳过** `intent` 审计（`index.js:416-421`）——与实际记录**没有** `intent` 一致；
4. `restrict` 注册会同步触发 `tools/change`，被 `restrictDepth` 抑制并置 `pendingToolsRefresh`（`index.js:1170-1177`），随后 `queueMicrotask` 执行 `refreshStatesFromToolsChange()` → `recomputeAllowedAndRestrict(state,'tools-change')` → `reportUnknownTools()` → 写 **`discovery`**（`index.js:292-297,331-342`）。

实际两条记录的**时间差仅 3 毫秒**（`.634Z` → `.637Z`），与"同步 restrict + 微任务刷新触发 discovery"的时序吻合。也顺带解释了为何是 `restrict` 先、`discovery` 后。

**可以确定**：本 Agent 在 `09:31:00` 把该 bundle 写入 `bundles`；运行中的 DSH 进程随即（约 3 秒后）对**当时已存在的这个会话 Agent** 执行了本插件的 `apply()` 并走完上述初始化链路。**该次激活由本 Agent 的编辑直接引起**（改动前 dump 命中 0、改动后命中 1，见 §6.1）。

**仍不能确定（仅剩技术实现层，不影响责任判定）**：

- **技术路径**：究竟是宿主监听 profile 文件、还是某个 loader/HMR 机制在起作用，尚未定位。`hmr` 插件在 desktop 副本 dump 中为 `disabled: !!js "!ctx.get('profileContext')"`，但该表达式在真实 desktop 环境下的求值结果未验证。**不写"热重载已可用"**——这只解释"为什么会自动应用"，不构成可控制的验收窗口。
- **是否持续生效**：只有一次激活的瞬时证据，没有后续轮次记录可证明插件仍在接管（`09:31:05` 之后该目录零新增写入）。
- **与"GUI 会话内无法触发热重载"的关系**：那条结论针对"由 Agent 主动触发重载"，依然成立。本事实说明的是**改 profile 会连带触发重新应用**，这不等于获得了可控的重载手段。原 `blocked-by-gui-reload` 的阻塞性质**不变**。

**证据路径**（`docs/evidence/2026-12-16/`）：

- `audit-seq000000000001-20261216T013103.json` —— 上面"记录一"的原始文件副本（2146 字节）
- `audit-seq000000000002-20261216T013103.json` —— "记录二"的原始文件副本（4911 字节）

**对 Phase 9 `compat` 的影响（仅记录，不下结论）**：该次激活**未**写出 `event:"compat"` 审计事件。按 `lib/compat.js`/`index.js` 逻辑，只有 `diagnoseCompat()` 返回非空 message（即检测到同类门禁）时才写告警与事件。因此"无 compat 事件"与"无误报"一致，**但同样与"`config` 服务不可用导致检测根本没跑"一致**（`detectConflictingPlugins` 在服务缺失时静默返回 `[]`）。两种可能无法从审计区分，**故不得据此判定 Phase 9 通过**。

### 6.2.2 事实二：审计存储存在 `seq` 重置覆盖缺陷（已用探针复现）

- **现象**：本次激活写入的两条记录 `seq` 为 **1、2**，而该目录历史最大 `seq` 为 1618。写入后目录仍为 **1618** 个文件、命名 `1..1618` 连续无缺口 ⇒ **`000000000001.json` / `000000000002.json` 两条历史记录被覆盖**，不是新增。
- **影响范围**：历史 `seq 1`、`seq 2` 的原始内容**已不可恢复**（`trash` 目录为空，全盘只存在这一个 `tools_access_audit` 域，无备份）。这是**已发生的审计数据丢失**，如实记录。
- **根因**（`lib/audit.js:128-152`）：`record()` 在**同步阶段**就写死 `safe.seq = nextSeq`，而 `nextSeq` 只在 `open()` 解析完既有 key 后才被修正为 `max+1`。插件激活路径是 `void audit.open()`（不 await）后立刻 `record()`，若打开尚未完成，首条记录便从 `nextSeq = 1` 起算 → `put('000000000001', …)` 覆盖历史。
- **复现方式**（历史缺陷探针，**不属于正式测试集，不计入 94 项基线**；文件头已注明"不要加入 CI、修复后预期失败"）：
  - 可运行位置：`scripts/probes/audit-seq-probe.test.js`
  - 归档快照：`docs/evidence/2026-12-16/audit-seq-probe.test.js`

  ```powershell
  # 修复后运行会"失败"，这是预期的（探针断言的是缺陷行为）
  $env:ELECTRON_RUN_AS_NODE = '1'
  & 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' --test scripts\probes\audit-seq-probe.test.js
  ```

  输出（归档于 `audit-seq-probe.output.log`）：

  ```text
  入队记录的 seq = [1,2]
  存储中现存 key 数 = 5 最大 key = 000000000005
  历史 key 1/2 是否仍在: 000000000001,000000000002 → 值为: {"event":"restrict","reason":"initial",...} | {"event":"discovery",...}
  ✔ 探针：open() 未完成即 record() 时 seq 从 1 起算并覆盖历史 (38.1653ms)
  ```

  即：预置 5 条历史记录后，`void open()` + 立即 `record()` ×2 → 新记录以 seq 1/2 **覆盖**历史，总 key 数仍为 5。**缺陷稳定复现**。
- **与既有认知的关系**：历史文档记载过"重启后 seq 330 → 331 续写正常"。该场景能正常工作是因为当时首条 `record()` 发生时 `open()` 已完成（存在竞争窗口）。本次激活更快/打开更慢，落入了竞争窗口。**属于竞态缺陷，非确定性**。
- **证据冻结**（2026-12-16，P0-A）：事故后已将整个审计域复制冻结并生成 manifest，路径见 §6.5。
- **状态**：**已复现 → 已在代码层修复（2026-12-16 P0-B）→ 待实机验证**。修复细节见 §6.2.3。

### 6.2.3 R1 修复记录（2026-12-16，代码层完成，实机未验）

- **修复文件**：`lib/audit.js`（`record()` 函数）。
- **修复方式**：把 `seq` 分配从**同步阶段**移到 `open()` 解析完既有 key 之后的**串行链内部**。修改后 `record()` 的流程是：
  1. 同步只做 `sanitizeAuditEntry`（不做取号）；
  2. 进入 `chain.then(() => open())`，等 `open()` 完毕（此时 `nextSeq` 已是既有最大 key + 1）；
  3. 在同一个链环节内取号 `safe.seq = nextSeq; nextSeq += 1`、序列化、推入 `recent`、`table.put(padSeq(seq), line)`。

  这同时满足三项保证：先 open 再取号；并发 `record()` 被链串行化不重号；取号与落盘同环节，不会被后来者抢先写入同一 key。
- **对外契约影响**：`record()` 仍返回 `Promise<boolean>`；`recent` 中条目的 `seq` 仍在写入时确定（但在链路内、`await` 之后才可见）。`index.js` 只有两处调用（`void audit.open()`、`void audit.record(entry)`），均不依赖同步取号，**无需改动**。
- **回归测试**：新增 `tests/audit-seq-race.test.js`（4 项，已纳入 `npm test` 与 README 显式清单）：
  1. 预置 5 条历史 + `void open()` + `record()`×2 → 历史不被覆盖、新记录 `seq` = 6/7 连续；
  2. 20 条并发 `record()` → `seq` 连续无空洞、不重号、落盘顺序与调用顺序一致；
  3. 关闭后用新实例（模拟重启）→ `seq` 在既有最大之上单调续写；
  4. 无 `storageDomain` 的内存模式仍从 1 起连续编号。
- **修复有效性的反向验证**：原缺陷探针 `scripts/probes/audit-seq-probe.test.js` 断言的正是**缺陷行为**（`seq` 从 1 起算并覆盖）。修复后该探针**如预期失败**（输出 `seq = [6,7]`、历史 `{"seq":1,"event":"history"}` 完好），反证修复确实改变了行为。
- **测试基线变化**：13 文件 / 89 项 → **14 文件 / 94 项**，全绿（R1 回归 4 项 + `compat` 服务缺失语义 1 项，较 89 净增 5）。
- **未完成部分（明确）**：**未在 GUI 重载后的实机环境验证**。实机验证需确认三件事同时成立：新写入 `seq` 严格大于既有最大 key、`entries` 目录**文件数增加**、历史文件内容未变。在此之前 R1 只能算"代码层已修"，不能算"实机确认"。

## 6.3 本轮新增风险（2026-12-16）

| # | 风险 | 影响 | 触发条件 | 当前状态 | 建议处置 |
|---|---|---|---|---|---|
| R1 | 审计 `seq` 竞态覆盖历史记录（§6.2.2） | 审计链断裂、历史记录不可恢复；本次已实际丢失 seq 1/2 | `void audit.open()` 未完成即 `record()`；打开越慢越易触发 | **已复现 → 代码层已修 → 实机未验**（§6.2.3） | 已完成：`seq` 移至 `open()` 之后于串行链内分配 + 4 项回归测试。**待办**：GUI 重载后实机确认"seq 大于既有最大 key 且目录文件数增加、历史文件未变" |
| R2 | **改 profile 会触发插件重新应用**（已被本 Agent 于 09:31 亲手触发，导致 R1 事故） | 改配置即成"隐式重载"：既可能带来未预期激活，也意味着"没点重载 ≠ 未生效"。**本 Agent 曾因不知此点而直接造成数据丢失** | 编辑 `profiles/*/package.json` 或 `cordis.patch.yml` | **因果已确认（本 Agent 所致）；宿主内部技术路径未定位**（§6.4） | **纪律**：① 改 profile 前必须先冻结审计域并记录当前最大 key；② 改完立即核查 `entries` 文件数与 `seq` 是否被覆盖；③ 不得把此现象当作"可控热重载"或"热重载已可用"；④ 定位前不得据"改了文件"推断生效，也不得据"没点重载"断定未生效 |
| R3 | "无 compat 审计事件"不能证明 Phase 9 通过 | 可能把"未检测"误判为"无误报" | ① `config` 服务缺失时 `detectConflictingPlugins` 静默返回 `[]`；② 即便服务可用，键语义错误也会漏报（见 R6） | **判据不足（已确认为两种独立成因）** | Phase 9 必须先**正面证明**检测执行且能命中（临时装可推导 row id 的同类门禁，或显式配 `rowIds` 后验证能检出），再看告警 |
| R4 | 审计目录已混入 2 条新记录，历史 seq 1/2 丢失 | 原"最大 seq=1618、重载后应从 1619 续写"基线**永久失效** | R1 | **已发生、不可逆**（事故登记见 §6.2.0） | 一律按 `ts` 排序判断时序；`seq` 不再单调，不得作判据 |
| R5 | profile `package.json` 存在**宿主侧正常改写**，会覆盖手工记录 | §6.1 记录的"变更后 SHA-256"会过期，造成交接误判 | 任何插件安装/启停/移除 | **已发生**：2026-12-16 09:45:40 宿主移除 `dsh-prompt` 后重写该文件（§6.4） | 引用 §6.1 前**必须现场重算 SHA-256**，不得照抄文档里的旧值 |
| R6 | **`resolveConfigByPackage` 在 desktop/headless 宿主均不存在；键约定未验证** | 原实现在服务缺失时静默 `return []`，检测从未执行，使"无告警"变成假安全 | 服务缺失，或（若存在时）键与包名不一致 | **已实测服务缺失 → 已实现降级源并真机验证**（§6.6.7） | 实测：headless 与 desktop 宿主 `ctx.get('config')` 均为 `undefined`（desktop 12 候选键 0/12 命中）。已改为 `config-service → started-bundles → none` 三级数据源，并在真机写出 `source:"started-bundles"` 的 `compat` 审计（`seq=2199`）。**残余**：尚未证明能命中真实同类门禁（profile 中无此类插件）。详见 `docs/compat-matrix.md` §1.2/§1.3 |
| R7 | **降级源 `startedBundles` 覆盖不全** | 可能漏报通过 patch `- insert:` 安装、或已在 `bundles` 但运行中被 `disabled` 的同类门禁 | 使用降级源时 | **已实现、已知局限（代码注释与文档均写明）** | 只覆盖 `dsh.profile.bundles` 列表；不含 insert 条目；不反映运行时启停；无 row id 只能包名级匹配。审计 `source` 字段已标明数据源，运维可据此判断结论强度。需完整检测时仍应等待宿主提供 config 服务 |
| R8 | **`restrict` 频率测量存在两个污染源** | 频率数字可能被虚高或误读 | 统计审计数据时 | **已识别并已在脚本中隔离** | ① 同会话重复 `initial`（重载/重新应用）会虚增"额外触发"——16:31 快照为 17 次，已单列不计入冷启动与额外触发；② 跨版本记录（12-15 无 `capability_set` 字段）与当前版本行为不同，默认排除。另发现**含旧版本口径下有 1 次 `inbox` 请求但 deny 集合与上次完全相同**（`seq=374`），与"集合不变不调用 restrict"设计不符，样本仅 1 次不下结论，已写入脚本 `anomalies` 待查 |
| R9 | **自定义 `compat.packages` 会替换内置门禁名单**（fail-open） | 用户越是想自定义检测目标，越容易把 `dsh-tool-gate` 等真实门禁从检测中剔除，而审计仍显示"检测已执行、未发现同类门禁"，结论与真实情况相反 | `normalizeCompatConfig` 原实现为 `Array.isArray(packages) ? 自定义 : 内置`（替换而非合并） | **已修（红→绿）** | 离线实测：`{mode:'warn', packages:['@local/dsh-tools-access']}` 使内置 6 项全部失效，`startedBundles` 含 `dsh-tool-gate` 时仍报无冲突。已改为**并集 + 去重**；新增测试 `R9：自定义 compat.packages 不得让内置门禁名单失效`，测试基线 112 → **113**。详见 §6.6.9 |
| R10 | **`dryRun` 缺跟进轮建模，契约不完整** | 跟进消息（「继续」等）被自解析成 `simple_qa`：① 不传 `capabilitySet` 时 78 个工具里 30 个判错；② **即使传了 `capabilitySet`**，`scenarios` 里为 `multi_agent` 配的 `budget`/`approvalMode` 也不生效，预测用默认 60/60000 与全局审批模式 | `lib/ops.js` 的 `dryRun` 只调 `parseIntent`，而真实路径 `index.js:616` 对 `isFollowUp` 沿用上一轮标签 | **已修（红→绿）** | 新增 `options.previousIntentTags`；跟进消息且提供了上一轮意图时沿用，未提供则保持原行为（不猜测）；返回值新增 `intentEngine`（`rule`/`explicit`/`follow_up`）。新增测试 `R10`，先红（`跟进轮必须沿用上一轮意图标签`）后绿，测试基线 113 → **114**。**注意**：修的是"场景覆盖不生效"这一层，决策层面的 30 条误判靠调用方传 `capabilitySet` 即可修正（实测两者决策差异 0 条）。详见 §6.6.3 与 `docs/operations.md` §3 |

## 6.4 R2 定位进展：09:31 激活由本 Agent 编辑触发（已确认），宿主内部技术路径未定位（2026-12-16）

- **日志来源**（本轮新定位，此前文档未记录）：`D:\DSHData\electron-userdata\dsh-desktop\plugin-operations\operations.jsonl`
  - 结构：每行 `{ runId, operation: { id, time, reason, target, stage, phase, enabled } }`
  - 已归档：`docs/evidence/2026-12-16/host-plugin-operations-20261216.jsonl`（125502 B，全量）
  - 及其当日子集 `host-plugin-operations-20261216-subset.jsonl`（14 行）
- **2026-12-16 当日全部宿主插件操作**（UTC）：

| UTC 时间 | 本地 | reason | target | stage |
|---|---|---|---|---|
| 00:26:33 / 00:26:35 | 08:26 | remove | `dsh-context` | remove started/settled |
| 00:34:38 / 00:34:39 | 08:34 | bundle | `dshmarket` | enable started/settled |
| 00:35:26–00:35:56 | 08:35 | install/bundle | `dsh-offpeak-exec` | install/enable |
| 00:36:36 / 00:36:39 | 08:36 | remove | `dsh-offpeak-exec` | remove started/settled |
| 01:45:38 / 01:45:42 | **09:45** | remove | `dsh-prompt` | remove started/settled |

- **一条重要区分（把"文件被写"和"合成变了"分开）**：`01:45:38` 宿主因移除 `dsh-prompt` 重写了 profile `package.json`（mtime `09:45:40`，1033 → 1005 B，SHA-256 由 `807FED76…` 变为 `B54CFC6E…`），但审计域**零新增写入**（`09:31:05` 至今 0 条）。
  - 原因可查：`dsh-prompt` 只出现在 `dependencies`，**从未出现在 `bundles` 列表中**（见 §6.1 备份原文）。该重写**没有改变 profile 的合成结果**，因此没有触发重新应用。
  - ⇒ 触发条件是**合成结果变化（`bundles` 变更）**，而不是"文件 mtime 变了"。这与 09:31 的情况正好对照：我那次改的正是 `bundles`。
  - 这是目前对机制的**最强推断**，但仍是推断：只基于 2 个样本（1 次 `bundles` 变更→触发、1 次非 `bundles` 变更→未触发），**未验证宿主内部实现**。
- **仍未定位（技术层）**：宿主内部是文件监听、loader diff 还是其他机制把"`bundles` 变化"转成"重新 apply"。`hmr` 插件在 desktop 副本 dump 中为 `disabled: !!js "!ctx.get('profileContext')"`，该表达式在真实 desktop 环境的求值结果未验证，不能据此推断。

## 6.5 证据清单与校验和（2026-12-16 冻结）

目录：`docs/evidence/2026-12-16/`

| 文件 | 大小 | 说明 |
|---|---|---|
| `audit-frozen/entries/` + `MANIFEST-audit-entries.sha256` | 1618 条 / 2.54 MB；manifest 146997 B | 审计域完整冻结副本；manifest 每行 `SHA256  字节数  文件名`，共 1618 行 |
| `audit-seq000000000001-20261216T013103.json` | 2146 B | 事故中覆盖 seq 1 的新记录原文 |
| `audit-seq000000000002-20261216T013103.json` | 4911 B | 事故中覆盖 seq 2 的新记录原文 |
| `audit-seq-probe.test.js` | 2818 B | 缺陷探针（断言缺陷行为；修复后**预期失败**，文件头已注明不要加入 CI）。`scripts/probes/` 与 `docs/evidence/` 两份内容一致 |

> **冻结完整性的一处例外（如实登记）**：`docs/evidence/2026-12-16/audit-seq-probe.test.js` 在 2026-12-16 10:0x 被**重新同步**过一次——原快照 2439 B，本次仅在其头部追加了「本探针不是回归测试、修复后预期失败、不要加入 CI」的注释，**断言逻辑未改**，同步后为 2818 B（SHA-256 `C2B79F158F51A3C3AF25FD280E3C300B5670EF1DC096491EF0B2B0570AA4D5C9`）。因此它**不再是原始冻结副本**；真正的冻结证据是该目录下**未被动过**的 `audit-seq-probe.output.log`（517 B，修复前输出）。`audit-frozen/` 下的 1618 条审计条目**未受影响**，manifest 校验仍为 mismatch 0。
| `audit-seq-probe.output.log` | 517 B | 探针在**修复前**的输出（证明缺陷复现） |
| `probe-desktop-dump-config.raw.log` | 114674 B | 副本 profile `--dump-config` 原始输出（§6.1） |
| `host-plugin-operations-20261216.jsonl` | 125502 B | 宿主插件操作日志全量快照 |
| `host-plugin-operations-20261216-subset.jsonl` | 14 行 | 当日操作子集 |

- manifest 自身 SHA-256：`D7C25C7A98AB8651D7668643E2C0D400941192EA4FBF45CE79827B153500EE20`
- 复现校验：

```powershell
$ev = 'docs\evidence\2026-12-16'
(Get-FileHash "$ev\audit-frozen\MANIFEST-audit-entries.sha256" -Algorithm SHA256).Hash
# 逐条比对冻结副本（不应有 mismatch）
$bad = 0
Get-Content "$ev\audit-frozen\MANIFEST-audit-entries.sha256" | ForEach-Object {
  $h,$len,$name = $_ -split '\s+', 3
  $f = "$ev\audit-frozen\entries\$name"
  if ((Get-FileHash $f -Algorithm SHA256).Hash -ne $h) { $bad++; "MISMATCH $name" }
}
"mismatch=$bad"
```

> **敏感性提示**：审计记录含 `user_input_summary` 字段（用户消息前 160 字符摘要）与工具名、意图标签等。冻结副本因此**包含用户消息片段**，不应外发或提交到公开仓库。该字段在 `lib/audit.js` 中不在 `SENSITIVE_KEYS` 过滤名单内——**这是既有设计（只禁参数原文，不禁消息摘要）**，本轮未改动，仅在此明示。

## 6.6 实机验证记录（2026-12-16，Step 6 部分执行）

> 只在有真实操作与真实输出时才写本节。无证据的项一律标"未执行"。

### 6.6.1 GUI 重启（已完成）

- 操作：本 Agent 终止全部 `DeepSeek Harness` 进程（10:24:19），随后重新启动（10:24:28）。
- 结果：6 个进程正常，主窗口标题 `dsh-tools-access 调整 Agent 执行 — DeepSeek Harness`。
- 重启前已按要求先抓审计基线：`docs/evidence/2026-12-16/baseline-before-restart-20261216T022327Z.json`（1618 文件 / maxKey 1618）。

### 6.6.2 R1 实机验证（**通过**，首次拿到同版本实机证据）

用 `scripts/probes/audit-snapshot.mjs verify` 对重启前后做机械比对：

| 判据 | 结果 |
|---|---|
| `historyUnchanged`（既有文件内容未变） | **true** |
| `fileCountIncreased`（1618 → 1620） | **true** |
| `noKeyRegression`（无回退到旧号段） | **true** |
| `maxKeyAdvanced`（1618 → 1620） | **true** |
| `noOverwriteOfExisting`（无同名覆盖） | **true** |

- 新记录：`seq=1619`（`restrict` / `reason:"initial"`）、`seq=1620`（`discovery`）。
- **关键点**：修复前这里会写成 `seq=1/2` 并覆盖历史（见 §6.2.2 的复现）；本次**从 1619 正确续号**，且历史文件零改动。
- 证据：`docs/evidence/2026-12-16/after-restart-verify.output.log`、`after-restart-seq1619.json`、`after-restart-seq1620.json`。
- 判定：**R1 在实机环境确认修复生效**（此前只到"代码层已修"）。

### 6.6.3 Phase 10 一致性（**未验证充分，不得判定通过**）

执行了三版脚本，前两版的方法论都是错的，记录在此以免重犯：

| 版本 | 做法 | 结果 | 为什么不能用 |
|---|---|---|---|
| v1 `phase10-replay.mjs` 初版 | 取 12-15 记录，按 `intent_tags` 跑 `dryRun` | 一致率 94.18% | **跨版本比较**（12-15 的记录 vs 12-16 的代码）；且未建模逃生口与预算。逐条查证发现 9 条 `deny→allow` 全是"超预算"、22 条 `allow→deny` 全是逃生口放行——差异全部来自回放方法缺陷 |
| v2 同文件修订 | 补逃生口 + 预算归因 | 一致 512 / 533，12 条无法解释 | 仍是**跨版本**；且 escape 建模有**时间序错误**（见下） |
| v3 `phase10-consistency.mjs` | 只取**同版本**记录（带 `capability_set` 字段者），用记录里的 `capability_set` / `allowed_tools ∪ deny_tools` / `intent_tags` 严格重建，比对允许集是否完全相等 | **20/20 严格相等**（2026-12-16 15:40 复跑；此前为 2/2，新增 18 条由 Phase 9 两次重激活产生） | **配置与生产不一致**（写死 `llmFallback:false`，生产为默认 `{}` → `true`）；**未排除 escape 轮次**；**只比集合不比逐工具决策**；样本未去重；比对器本身未自检。结论因此不可用 |
| v4 `phase10-consistency.mjs`（同日 15:59 修） | 修正五项：① 配置改为**优先读 profile patch 的 `- id: tools-access`，读不到用 `{}`**（即与生产 `apply(ctx, rawConfig={})` 同源），并打印配置来源与关键字段；② 按 `seq` 时间序排除 escape（`escape.seq <= restrict.seq` 才排除）；③ 新增**逐工具决策比对**（映射规则基于真实观测到的 `allow/ask/deny` 三种取值，预算类 deny 单列，`unmapped` 不猜）；④ 按 `allowed_tools + capability_set + intent_tags` 签名去重；⑤ 新增 `--selftest` 证明比对器不是恒真 | `--selftest` **5/5 通过**；真实审计（16:31 复跑）：配置来源 `defaults`、`llmFallback:true`、`approvalMode:ask`、`budget 60/60000`、`sessionBudget:null`；同版本记录 **24**、排除 escape **0**、集合严格相等 **24/24**、**有效独立样本仍为 5**；逐决策 **口径A 0/0**（无可比样本）、**口径B 194/196**（根调用，2 条预算类单列、不一致 0、unmapped 0）、nested **0/0** | 口径A 为 0 的原因已查清：`restrict` 在该轮**收尾重算**时写入，其 `seq` 必然大于本轮所有 `tool_call`，所以同轮"快照之后"没有可比调用。nested 内层调用 0/0 —— 69 条 PTC 内层调用全在无 `capability_set` 的旧版本区间。记录数从 21→24 全部来自重启与测试注入的重复初始态，**有效独立样本仍为 5**。⇒ **仍不足以判通过** |

`v2` 那 12 条差异已逐条查证，**归因如下（不是"无法解释"）**：

| 成因 | 条数 | 证据 |
|---|---|---|
| **代码演进**：记录当时该工具在 `allowed_tools` 内（策略允许），现在被收紧 | **10** | `seq` 40, 324, 376, 481, 582, 599, 661, 664, 877, 1009。如 `plugin_manager` 当时在 `simple_qa`/`coding` 轮次放行，现在 `requiresIntent:['dsh']` 会拒绝；`compress`/`search_context`/`decompress`/`acp_*`/`exit_plan_mode`/`read_page`/`sidebar_open`/`x_search` 在 `lib/registry.js` 中 `registered=false`（未登记），当时却被放行 |
| **我的回放缺陷**：`escape` 按 turn 级整轮回填，把**序号在记录之后**的 escape 事件也算进来了 | **2** | `seq=53`（turn 3）与 `seq=327`（turn 3）：真实决策均为 `pwsh`/`deny` 且该工具不在当时 `allowed_tools` 内；而同 turn 的 escape 分别在 `seq=61`、`seq=358`，**晚于**该调用。真实语义是"调用时还没逃生口"，我按整轮回填导致预测成 allow |

（合计 10 + 2 = 12，与 v2 报出的不一致条数吻合。）

- **结论：Phase 10 的 `dryRun` 与真实 `pre-execute` 一致性，v4 口径下为"集合 24/24 严格相等、逐决策口径B 194/196（不一致 0）、有效独立样本 5"，仍不足以判定通过。** 状态保持 open。缺的是**样本多样性**，不是脚本正确性：5 个样本里 19 条记录是重复的初始态，没有一个来自矩阵规定的五个触发场景，nested 内层调用 0 条可比。
- 同时确认：**跨版本回放（v1/v2）对判定 Phase 10 无效**，其百分比不应被引用。要真正验证，需在 GUI 里跑出**多种意图**（coding / automation / multi_agent / 子会话）的真实轮次后再比对，且每类至少数条。

#### 进程内多场景补充（2026-12-16 17:0x，`evidenceLevel: in-process`）

真实审计样本不足，改用真实插件代码 + mock 宿主在进程内补多意图场景：7 个场景（`你好` / `修复 bug 并运行测试` / `创建定时任务并持续执行` / `用多个 Agent 并行处理这个任务` / `继续` / 研究类 / shell 类）× 78 个工具 = **546 组逐工具比对**。

**先说方法论上的坑（必须连结论一起读）**：第一次尝试（`phase10-inproc.mjs` 初版、`scene-e2e.mjs`）把**本轮真实运行得到的 `capabilitySet`** 回填给 `dryRun`，于是报告 546/546 全对。这是**循环论证**——真实路径（`index.js:302`）和 `dryRun`（`lib/ops.js:26`）内部调用**同一个** `computeTurnContext`，输入相同结果必然相同。该结论**已作废**。

修正后（不再回填本轮状态，回填降为对照口径）：

| 口径 | 可比 | 一致 | 说明 |
|---|---|---|---|
| A 独立复算（只给消息） | 546 | 546 | 主判定 |
| B 独立复算 + 给标签 | 546 | 546 | 主判定 |
| C 状态回填（仅对照） | 546 | 546 | **不作通过依据** |
| D 跟进轮漏传状态（诊断） | 546 | 516 | **30 条真实差异，全部在「继续」** |

- A/B 仍 100%，原因是 **6/7 场景是首轮**，能力集可由消息单独推导；`divergent` 场景 0/7。脚本自己现在会打印"这个 100% 不能读作独立预测能力已验证"。
- **D 的 30 条才是真缺口**：全部是"真实 allow/ask、预测 deny"，形态单侧保守（反向 0 条）。逐条已定位：真实侧走 `index.js:616`（`isFollowUp` 沿用上一轮标签）+ `index.js:303`（会话级能力集）；预测侧 `lib/ops.js:27` 拿到空值 → `lib/context.js:63-65` 回落 `simple_qa`。
- ⇒ 这 30 条**不是策略 bug，是 `dryRun` 的调用契约缺口**：跟进轮必须由调用方补状态。
- **R10 已把这一缺口补进代码**：`dryRun` 新增 `options.previousIntentTags`，跟进消息且提供了上一轮意图时沿用（与 `index.js:616` 同语义），返回值新增 `intentEngine` 标注路径。**但要分清**：R10 修的是"`scenarios` 覆盖不生效"那一层；决策层面的 30 条靠调用方传 `capabilitySet` 即可修正（实测两者决策差异 **0 条**）。`phase10-scenarios.mjs` 写于 R10 之前，尚未用 `previousIntentTags` 重跑，故其 A/B 一致率仍是"调用方已补 `capabilitySet`"口径下的结果。

**必验断言 4/4 通过**：`你好` → `agent_teams` deny；多 Agent 并行 → `agent_teams` ask（非 deny）；定时任务 `allowedTools` 36 vs `你好` 4（9 倍）；`继续` 后 `capabilitySet` 仍含 `multi_agent`。比对器自检 4/4 通过，且被 D 口径的 30 条 mismatch 反证非恒真。

**结论**：这能关闭「多意图场景下 `dryRun` 与 `pre-execute` 逐工具一致性」这一**子项**，但**不能**单独让 Phase 10 判通过——缺真实模型选型、真实预算序列、PTC `:ptc:N` 内层、宿主审批交互、审计落盘。Phase 10 保持 **open**。

证据：`docs/evidence/2026-12-16/phase10-scenarios.md`、`phase10-inproc-consistency.md`（含「修订：取消状态回填后的结果」）、`scene-e2e` 输出。脚本：`scripts/probes/phase10-scenarios.mjs`（新，主）、`phase10-inproc.mjs` / `scene-e2e.mjs`（已修正为三口径）。
- **脚本本身的缺陷已修完**（v4 + `--selftest` 5/5），后续只需人发消息产生样本，不再需要改脚本。工具：`scripts/probes/phase10-consistency.mjs`，报告 `docs/evidence/2026-12-16/phase10-v4-consistency.md`。

### 6.6.4 E2E 矩阵（**未执行；采集工具已就绪**）

- 原因：矩阵每格需要**在 GUI 里发送触发消息**并由模型实际调用工具，本 Agent 无法操作 GUI 输入框。这一点没有变，也不打算用任何离线手段替代。
- 状态：`blocked-by-gui-reload` 中的"重载"部分已解除（§6.6.1 重启成功），但**矩阵执行本身仍需要人操作 GUI**；且当前宿主进程为 0（§6.6.10），需先重启。
- 已完成的替代工作：`docs/e2e-matrix.md` §6.1 的 `blocked-by-audit-seq-race` 前置**已满足**（R1 实机通过），可在人工执行矩阵时放心以审计事件为判据。
- **新增采集工具**（2026-12-16 16:03）：`scripts/probes/e2e-collect.mjs`。人发完消息后跑一条命令即可把审计整理成矩阵单元格，无需人工翻 2208 个 JSON。输出每格的 `capability_set` / `intent_tags` / `allowed_tools` 数 / `restrict` 明细 / `capability_grant.added` / `proposal` / 逐条 `tool_call` 的 `tool+decision+deny_reason+nested` / `tool_result` 的 `is_error` 计数 / 预算余量 / distinct turn，并把 `allowed_tools` 与 standard、PTC、minimal 三个窗口求交集，再用 `dryRun` 算出预测 allow/ask/deny 与真实调用对照。
  - 用法：`node scripts/probes/e2e-collect.mjs [--json] [--dir <审计目录>]`；退出码 `0` 有可归属的格、`3` 空目录或无匹配（输出 `status:"no-data"`）。
  - 自证（合成数据，临时目录）：识别 `你好`、对"真实 allow 但 dryRun 预测 deny"报不一致、空目录 exit 3 —— 三项全过；另验证"单条无前序的 `继续`"会被标 `ambiguous-followup` 而非硬套场景 5。
  - 真实审计上跑：四个场景 `missing`（records 0），`继续` 命中 5 格 371 条（当前版本 144 / 旧版本 227），但**没有一格的上一轮是场景 1–4 的触发消息**，因此不能用于回填"继续（接在 multi 之后）"那一行，脚本已在输出里打 `consistencyNote` 提示。
  - **边界**：本工具只整理人工产生的审计，不产生真实轮次，不能用来判 E2E 通过。
  - 报告：`docs/evidence/2026-12-16/e2e-collector.md`。

### 6.6.5 restrict 真实频率（**已测量，但样本极小；状态改为 measured-thin-sample**）

用新脚本 `scripts/probes/measure-restrict-audit.mjs` 直接读**真实审计数据**统计，不读任何模拟脚本、不内联硬编码数字。空目录时脚本输出 `status:"no-data"` 并以退出码 3 结束（已验证），**不会编造数字**。

**口径一：仅当前版本**（记录含 `capability_set` 字段）

| 指标 | 值 |
|---|---|
| 审计文件总数 / 损坏 | **2221** / 0（17:2x 快照；宿主 17:03 重启过一次） |
| 排除的旧版本记录 | 1623 |
| `restrict` 事件总数 | **26** |
| 冷启动（每会话首个 `initial`） | **2** |
| 重载重复 `initial`（已单列，不计入冷启动） | **18** |
| 额外触发（总数 − 冷启动 − 重载重复） | **6** |
| 集合变化（按 deny 集合与同会话上一条 restrict 比对） | **6**（`inbox` 3 + `tools-change` 3） |
| 集合不变 / 多余触发（deny 逐项完全相同） | **0** |
| 集合不变（整轮无 `restrict`） | **4** |
| 热缓存轮次（同会话第 2 个及之后的无 restrict 轮） | **2** |
| 可测轮次（distinct `(session, turn)`，turn 非空且该轮有 `intent`） | **7** |
| 会话数 | **2** |
| 额外触发均值 | **0.857 次/轮**（随重启漂移，见下） |
| 总触发均值 | **3.714 次/轮**（随重启次数漂移，见下） |
| 冷启动均值 | **1.0 次/会话** |

**为什么数字会随每次重启变化**：`reloadInits` 记的是"同会话重复 `initial`"，每发生一次插件重新应用就 +1；`setChanged` 里的 `tools-change` 也同理——每次重新应用都会重算 universe，若工具集有微小差异就会再触发一次 restrict。本日三轮快照可对照：

| 快照时刻 | restrict 总数 | 重载重复 initial | 集合变化(inbox / tools-change) | 额外均值 | 总均值 |
|---|---|---|---|---|---|
| 15:55 | 21 | 14 | 3 / 2 | 0.714 | 3.0 |
| 16:31（16:29 重启后） | 24 | 17 | 3 / 2 | 0.714 | 3.429 |
| 17:2x（17:03 重启后） | 26 | 18 | 3 / **3** | 0.857 | 3.714 |

⇒ **"额外触发均值""总触发均值""集合变化数"三者都会随重启漂移，都不能作为 restrict 开销的稳定证据**。真正稳定的只有下面三项：

| 稳定指标 | 值 | 为何稳定 |
|---|---|---|
| 冷启动 | **2**（每会话 1） | 每个会话只发生一次，与重启无关 |
| 集合变化中的 `inbox` 部分 | **3** | 真实业务轮次引发，与重启无关 |
| 多余触发（deny 逐项完全相同） | **0** | 设计违背次数，当前版本无 |
| 可测轮次 / 会话数 | **7** / **2** | 真实轮次，与重启无关 |

`reloadInits` 与 `tools-change` 是运维噪声（我自己的测试也计入），**不应作为"restrict 太频繁"的证据**，也不应据此判 open/close。评估真实开销的合理口径是：**每个业务轮次约 3/7 ≈ 0.43 次"业务引发"的 restrict（inbox 3 次 / 7 轮）**，其余都是重新应用造成的。

**额外触发 5 次的构成**（2026-12-16 15:55 复跑，脚本 `setChanged` 已改为按 deny 集合差异判定）：3 次 `inbox` 集合变化 + **2 次 `tools-change`**（`seq=2069`、`seq=2208`），`redundantAny = 0` —— 即当前版本**没有**"deny 逐项完全相同却仍 restrict"的多余触发。

**关于 `seq=2069` 的更正（此前文档写错）**：先前写作"deny 集合与上一条完全相同 → 多余触发"，**该结论错误**。与同会话上一条 restrict `seq=1725` 逐项差集核对：`1725` 有而 `2069` 无的是 `sidebar_open` 一项（24 → 23），`2069` 无任何新增项，`allowed_tools` 两侧均 64 项不变。随后 `seq=2070` 的 deny 又回到 83 项并重新包含 `sidebar_open`，`seq=2071` 的 discovery 把 `sidebar_open` 列为未登记工具 —— 说明它是"瞬时退出 universe"的未登记工具，`tools/change` 重算时 deny 随之收缩。⇒ **属合法的 tools-change 重算，不是短路失效**。判据：只有 deny 逐项完全相同才算多余触发，当前版本为 0。

**会话分布**（16:31 快照）：`session-6cbec01b…` **19** 次（冷启动 1、重载重复 13、集合变化 5）；`session-def6f5d6…` **5** 次（冷启动 1、重载重复 4、集合变化 0，且该会话**只有 turn 1**，全程停在 `simple_qa`，无 `capability_grant`、无第二轮）。

**口径二：含旧版本**（跨版本，仅供参考，**不得用于验收**）

| 指标 | 值 |
|---|---|
| `restrict` 总数 | **75** |
| 冷启动 / 重载重复 / 额外触发 | 11 / 23 / 41 |
| 集合变化 / 集合不变 / 热缓存 | 40 / 25 / 15 |
| 可测轮次 / 会话数 | 58 / 11 |
| 额外触发均值 / 总触发均值 | 0.707 / 1.293 次/轮 |
| **多余触发（deny 逐项完全相同）** | **1**（旧版本 `seq=374`，与 `seq=325` 的 72 项逐项相同） |

**两个必须写明的发现**

1. **旧版本里存在 1 次"`inbox` 请求但 deny 集合与上次完全相同"**（`seq=374`，与 `seq=325` 的 72 项逐项相同）。按 `index.js` 的 `applyRestriction` 设计（`key === state.denyKey` 时应 `return false` 不调用），这不应发生。可能是跨版本行为差异，也可能是缺陷；**当前版本为 0，样本仅 1 次且属旧版本，不下结论**。
2. **重载重复的 `initial → initial`（同会话 deny 集合完全相同）全部来自重载/重新应用**，不是真实业务轮次（16:31 快照为 17 次，会随每次重启递增）。若把它们算作"额外触发"会显著虚高频率——这正是此前"额外 2 次/8 轮"这类模拟数字不可信的原因之一。

**状态更新**：`restrict` 频率从 `simulated-only` 变为 **`measured-thin-sample`**（真实测量但仅 7 轮/2 会话）。**仍保持 open** —— 四桶里"冷启动 2、集合变化 5、集合不变 4、热缓存 2"数量过小，不足以支撑"不会每轮打断 prefix cache"的结论；需在 GUI 跑出更多不同意图轮次后复测。

**证据**：`docs/evidence/2026-12-16/restrict-frequency-measured-20261216.json`（当前版本口径）、`restrict-frequency-legacy-20261216.json`（含旧版本）、`measure-restrict-audit.mjs`（脚本快照）。

**关于外部数字的更正**：曾有汇总称"24 轮/3 会话/32 次 restrict/额外 9 次"。用同一份审计数据复算**得不到这些数字**（实测当前版本 7 轮/2 会话/**21** 次，含旧版本 58 轮/11 会话/**72** 次）。本文件只采用脚本可复现的实测值，不采用无法对账的汇总数。

**样本代表性缺口（2026-12-16 15:45 盘点，16:31 复核仍成立）**：当前版本 7 个可测轮次里，实际只覆盖了**「继续」和少量历史轮**；矩阵要求的四个触发场景（`你好`、`修复 bug 并运行测试`、`创建定时任务并持续执行`、`用多个 Agent 并行处理这个任务`）在当前版本审计中**记录数为 0**（全量含旧版本同样为 0，只有字面相近但不同的消息）。因此 restrict 统计不能代表"四类意图各升级一次"的真实分布，四桶数据仍不足以判通过。详见 `docs/evidence/2026-12-16/p234-audit-inventory.md`。

### 6.6.6 Phase 9 `compat` 正向测试首轮（**当时结论：检测无法执行**；同日降级方案见 §6.6.7）

详细过程与证据见 `docs/compat-matrix.md` §1.2，此处只记结论与关键事实。

**做了什么**

1. 基线确认：审计域 2192 个条目中 `event:"compat"` = **0**。
2. 正向注入：profile patch 追加**完整配置**（profile patch 的 `config` 是**整体替换**，只写 `compat` 会导致 `defaultAction`/`budget` 等字段丢失），`compat.packages` 设为 `better-sidebar` + `dsh-better-sidebar`（row id 与包名各一，后者在 profile 中确有 `agentOpenTools: true`）。
3. 观察自动重新应用（配置写入后约 **2.6 秒**）产生的审计：`seq=2193/2194`（restrict）、`2195`（discovery），**无 compat**。
4. 插入只读探针 `p9-probe` 在真实 desktop 宿主 `apply()` 内直读服务。
5. 恢复原配置（字节级还原，SHA 与备份一致），又一次重新应用（`seq=2196-2198`），**仍无 compat**。

**决定性证据**（探针，`docs/evidence/2026-12-16/p9-probe-result-desktop-host.json`）：

```
ctxHasGet = true
configType = "undefined"      ← ctx.get('config') 为 undefined
configKeys = null
hasResolve = false            ← resolveConfigByPackage 不存在
12 个候选键命中数 = 0 / 12
```

**判定**

- `lib/compat.js:65` 的守卫会直接 `return []` ⇒ **检测从未执行**。
- 因此"无 `compat` 事件"**不能**作为"无同类门禁共存 / 无误报"的证据。
- **Phase 9 保持 open**，性质更新为"**因宿主不提供 `config` 服务而无法执行**"（不是"待验证"，而是"当前实现路径不可用"）。
- 附带结论：本次同时试了 row id 与包名两种键，**都查不到**——但根因是服务整体缺失，因此 R6 的"键约定"疑问在 desktop 宿主下**无法通过实测分辨**。

**与 Phase 10/6.6.3 的关系说明**：`6.6.3` 里记录 Phase 10 一致性时，同版本样本只有 1 个场景 —— 本次 Phase 9 测试又产生了 6 条同版本记录（`seq` 2193-2198），但它们**全部是 `restrict/initial` + `discovery`**，仍属同一场景，**不能**用来扩充 Phase 10 的样本多样性。

**后续方向（首轮时未实施，已于同日落为 §6.6.7）**：改依赖方式，不依赖 `ctx.config`，改用 `profileContext.startedBundles` 枚举已装 bundle。

### 6.6.7 Phase 9 compat 降级源（**已实现并真机验证；正向命中见 §6.6.8**）

针对 §6.6.6 的"检测无法执行"，实现三级数据源并做真机验证。

**实现**（红→绿，详见上方「Phase 9 compat 降级数据源」条目）

| 数据源 | 优先级 | 说明 |
|---|---|---|
| `config-service` | ① | 原路径，宿主不提供时为 `undefined` |
| `started-bundles` | ② | 新增降级源，读 `profileContext.startedBundles` 做包名级匹配 |
| `none` | ③ | 两源皆不可用，显式写 `decision:"none"` 并给出可操作说明，**禁止伪装成"无冲突"** |

`index.js` 每次激活都写一条 `compat` 审计并带 `source` 字段；无冲突但检测确实执行时写 `decision:"ok"`。

**真机证据**（`docs/evidence/2026-12-16/compat-event-seq2199-started-bundles.json`）

```json
{ "seq": 2199, "event": "compat", "decision": "ok", "mode": "warn",
  "source": "started-bundles", "conflicts": [],
  "reason": "compat 检测已执行，未发现同类门禁插件" }
```

同期 `audit-snapshot.mjs verify` 五项全 true（2198 → 2201、maxKey 前进、历史零改动、无覆盖、无回退）。

**为什么先前是 open、现在如何关闭**

§6.6.7 只证明"检测会执行且能报告无冲突"，`warn` 分支未被真实触发。§6.6.8 用正向注入补齐：`compat.packages` 置为 `["@local/dsh-tools-access"]` 后写出 `seq=2202`（`decision:"warn"`、`conflicts` 非空），还原后写出 `seq=2205`（`decision:"ok"`）。⇒ **Phase 9 判定通过（路径级）**。

**仍未被覆盖**：profile 无真实第三方同类门禁（`isGatePackage` 对 12 个依赖全 false），"与真实门禁共存时是否正确告警/是否会误报"未实测；本次仅覆盖 `started-bundles` 数据源，不含 patch `- insert:` 条目与运行时启停。

**关于"正向注入"能否算作验证的口径**：给 `compat.packages` 加入一个在 `startedBundles` 中确实存在的包名，使降级源必然命中——这只证明"命中分支代码路径通畅、`warn` 能落地"，**不证明真实第三方门禁会被正确检出**。因此本轮判定限定为**路径级**，不写成"Phase 9 端到端场景验收通过"。

**证据**：`compat-event-seq2199-started-bundles.json`、`p9v2-verify.output.log`、`p9-probe-result-desktop-host.json`、`p9-services-desktop-host.json`、`p9-loader-capability-desktop-host.json`。

### 6.6.8 Phase 9 正向命中真机验证（**2026-12-16 15:33，判定通过：路径级**）
按"正向配置能触发 `compat` 事件即证明检测执行且路径可用"的判定口径补做了一次受控正向测试。

**操作**（全程未重启 DSH，6 个进程启动时间仍为 14:22）

1. 基线：`seq=2199` `decision:"ok"` `conflicts:[]`（§6.6.7）；patch 文件 SHA `AE6A21AC…84A0EAC`，9085 B，无 BOM、0 个 CR。
2. 在 `cordis.patch.yml` 末尾追加覆盖块，**未改动其他任何条目**：

```yaml
- id: tools-access
  name: "@local/dsh-tools-access"
  config:
    compat:
      mode: warn
      packages:
        - "@local/dsh-tools-access"
```

3. 写入后约 10 秒宿主自行重新 apply，写出 `seq=2202`。
4. 用备份 `cordis.patch.yml.bak-p9-20261216` 字节级还原，SHA 与备份一致；再约 10 秒写出 `seq=2205`，回到无冲突基线。

**结果**

| seq | 时刻 (UTC) | event | decision | source | conflicts |
|---|---|---|---|---|---|
| 2202 | 07:33:28.961 | compat | **warn** | started-bundles | `["@local/dsh-tools-access"]` |
| 2205 | 07:33:54.392 | compat | ok | started-bundles | `[]` |

`seq=2202` 的 `reason` 原文：`[tools-access] 检测到同类门禁插件：@local/dsh-tools-access。当前 compat=warn：不会自动停用它们，多门禁 deny 将取并集；确认共存请显式设置 compat=merge，或停用其中一个插件。（数据源为 profileContext.startedBundles，仅覆盖 bundles 列表，不含 patch insert 条目，也不反映运行时启停）`

**校验**

- **未自动停用/接管**：`dsh.profile.bundles` 12 项原样，`@local/dsh-tools-access` 仍为最后一项；patch 已还原到备份 SHA。
- **未覆盖历史**：文件数 2201 → 2207，`min=1 max=2207`，缺号 0，`seq ≤ 2201` 的 0 个文件 LastWriteTime 被改动（R1 修复在两次重激活下再次得到旁证）。
- **日志行未采到**：DSH 的 `logs` 目录为空，`logger.warn` 输出到 DevTools 控制台；同样的文字存在于审计 `reason`，但**日志侧无证据，不记为"日志已出现"**。

**判定与限定**

- 判定：**通过（路径级）**。检测确实执行、`warn` 分支可达、`conflicts` 能非空、恢复后回到 `ok`。
- 限定：命中的是 `compat.packages` 中显式写入的本插件自身包名，属"**路径验证**"，**不是**"与真实第三方同类门禁共存时的场景验证"。当前 profile 仍无任何同类门禁插件（12 个依赖 `isGatePackage` 全 false），"真实门禁误报/漏报"仍未被覆盖。
- 数据源限定：本次走 `started-bundles`，不覆盖 patch `- insert:` 条目与运行时启停状态（§6.6.7 三项局限仍有效）。

**证据**：`docs/evidence/2026-12-16/phase9-positive-hit-20261216/compat-seq2202-warn.json`（SHA-256 `11F8BEF78BCB50F8531BF8E84965AE3F30CBF8B36AF56AA74B53C254FAEF6252`）、`compat-seq2205-restore-ok.json`。

**副作用**：两次重激活各新增 3 条同版本记录，Phase 10 同版本样本从 2 条增至 20 条（仍为 `restrict/initial` + `discovery` 单一场景，不增加场景多样性）。

### 6.6.9 R9：自定义 `compat.packages` 导致内置门禁漏检（**fail-open，已修**）

**怎么发现的**：2026-12-16 16:13 让独立 agent 复跑 Phase 9 正向测试时，它顺手做了离线对照，指出 `compat.packages` 一旦写入会**替换**默认名单而非合并。我用宿主 Node 亲自复算确认。

**实测证据**（`lib/compat.js` 直接 import，未启动 DSH）：

| 场景 | 输入 | 结果 |
|---|---|---|
| 默认 | `{ mode: 'warn' }` | packages = 6 个内置门禁；`startedBundles` 含 `dsh-tool-gate` → `conflicts: ["dsh-tool-gate"]`、`level: warn` |
| 自定义 | `{ mode: 'warn', packages: ['@local/dsh-tools-access'] }` | packages **只剩 1 项**；同样的 bundles → `conflicts: ["@local/dsh-tools-access"]`，**`dsh-tool-gate` 被静默漏检** |

`isGatePackage` 判定器本身没问题（6 个标准门禁全 true、本插件与 `dsh-better-sidebar` 全 false），问题在 `normalizeCompatConfig` 的替换语义。

**危害**：属 fail-open —— 用户越是想自定义要防哪些门禁，越容易把真实门禁从检测里剔掉，而审计仍显示"检测已执行、未发现同类门禁"，与真实情况相反。

**修复**（红→绿）：`normalizeCompatConfig` 改为内置名单与自定义项**取并集并去重**。新增测试 `R9：自定义 compat.packages 不得让内置门禁名单失效（fail-open 修复）`，先跑出红（`内置同类门禁不得因自定义 packages 而漏检：dsh-tool-gate`），修后转绿。测试基线 **14 文件 / 112 项 → 14 文件 / 113 项**。

**连带影响（必须知道）**：§6.6.8 那次正向命中写的 `packages: ["@local/dsh-tools-access"]`，在修复后会同时命中内置名单。但由于当时 profile 里没有真实门禁，`conflicts` 仍然只有自定义那一项，结论不变；**若将来装入门禁，同样的配置会额外报出真实门禁**，这是修复的预期行为。

### 6.6.10 宿主进程状态与重启后复验（**已复验成功**）

**16:26 时点**：`Get-Process -Name 'DeepSeek Harness'` 与 `Win32_Process` 双查均为 **0 个进程**，审计最后写入停在 `seq=2208`。本轮未调用任何 kill/stop，非本 Agent 终止。独立复验 agent 于 16:13 写入正向块后等待约 8 分钟无新增审计，原因即此（无宿主可重新应用），patch 已字节级还原（SHA `AE6A21AC…84A0EAC`）。

**16:29 用户重启宿主**：6 个进程启动（16:29:23–16:29:29），插件自动激活并写出 `seq=2209`（`compat ok`）作为新基线。

**16:30 复验执行**（宿主在运行，**全程未重启**）：

| 步骤 | 结果 |
|---|---|
| 基线 | 2211 文件 / maxKey 2211 / patch SHA `AE6A21AC…84A0EAC` |
| 注入 `compat.packages: ["@local/dsh-tools-access"]` | patch size 9229、SHA `4142252B…EE7A6`（与 15:33 那次注入**完全相同**） |
| 3 秒后自动重新应用 | **`seq=2212` `decision:"warn"`、`source:"started-bundles"`、`conflicts:["@local/dsh-tools-access"]`** ✅ |
| 字节级还原 | size 回到 9085、SHA 回到 `AE6A21AC…84A0EAC`、无 BOM、CR 0 |
| 3 秒后回到基线 | `seq=2215` `decision:"ok"`、`conflicts:[]` ✅ |

**五项完整性校验**（本轮真算，未套用旧结论）：

| 判据 | 结果 | 依据 |
|---|---|---|
| `historyUnchanged` | **true** | 基线 2211 文件逐个比 mtime：changed=0、missing=0 |
| `fileCountIncreased` | **true** | 2211 → 2217 |
| `noKeyRegression` | **true** | 新增 key `[2212..2217]` 全部 > 2211 |
| `noOverwriteOfExisting` | **true** | 基线内文件 mtime 变化数 = 0 |
| `noGap` | **true** | min=1、max=2217、count=2217、缺号 0 |

**未接管其他插件**：`dsh.profile.bundles` 仍 12 项、顺序未变、末项 `@local/dsh-tools-access`；patch 无残留 `- id: tools-access`。

**日志行依旧未采到**：`D:\DSHData\electron-userdata\dsh-desktop\logs` 为空目录，`logger.warn` 只走 DevTools 控制台。该条仅有审计侧证据，**不记为"日志已出现"**。

**结论**：Phase 9 正向命中在**宿主重启后独立复现成功**，与 15:33 那次（`seq=2202`/`2205`）结果一致。判定维持**通过（路径级）**；"与真实第三方同类门禁共存"仍未覆盖（`isGatePackage` 对 12 依赖全 false）。

**证据**：`docs/evidence/2026-12-16/phase9-retest-20261216T0830Z/`（`REPORT.md` + `compat-seq2209/2212/2215.json`）。

## 7. 单测策略

- `intent` / `registry` / `policy` / `quota` / `audit` 纯函数，零依赖可单测，覆盖：简单问答稳定输出 `simple_qa`、明确多 Agent 命中 `multi_agent`、未知工具默认策略、逃生口覆盖、超预算 deny、`denyPlugin`/`denyGroup` 批量裁剪、token 估算累计超限。
- 接线层用 mock 的 `ctx`/`agent` 做集成测试，验证 restrict 只在集合变化时调用、guard 与 allow 集合一致。

## 8. 缺口 ①④⑧⑨⑩⑪ 落地记录（2026-12-18）

**背景**：此前 ①④⑪ 只有设计文档、⑧ 被标为"无实现/待设计"、⑨⑩ 只有纯函数断言。本轮先补失败用例再修实现，测试基线 **114 → 163**（14 → 19 个测试文件）。

### 8.1 修复项（按缺口编号）

| 缺口 | 真实缺陷 | 修复 |
|---|---|---|
| ④ | `lib/ops.js` 的 `dryRun` 用 `effectiveIntentTags` 过滤低置信度标签，但 `index.js` 的 `safeParseIntent` 直接取 `parsed.tags`，`effectiveIntentTags` 导入后从未使用。长文本泛化出 `general_task`（`confidence: 'low'`）时，干跑只给 `simple_qa`，真实路径却授予 `general_task` | `safeParseIntent` 改取 `normalizeTags(effectiveIntentTags(parsed) ?? [])`，与干跑同源；`tests/wiring.test.js`「④ 低置信度真实路径」逐工具比对干跑与真实结果 |
| ⑩ | `ENTRY_PROFILES` 的 `cli/web/api/cron` 能力集完全相同，`ensureState` 又硬编码 `initialCapabilitySet('simple_qa')`，`config.entry` 不产生任何行为差异 | `ensureState` 改用 `config.entry`；`ENTRY_PROFILES` 增 `approvalMode`（cli/web `ask`、api/cron `deny`，因为后者无交互用户可点批准），`config.approvalMode` 显式配置优先。四档差异体现在审批档而非能力集（按设计能力集统一 `simple_qa`） |
| ⑧ | ① 形似 JSON 但 `JSON.parse` 失败的参数（如 `{"path":"../../etc/passwd"` 截断串）退回"按普通字符串处理"直接放行；② `PATH_TRAVERSAL_RE` 要求 `%2e%2e%2f` 连续编码，`..%2f` 这类"字面量点点 + 编码分隔符"混合写法可绕过 | ① 解析失败改判 `uninspectable-arguments` fail-closed；② 新增 `decodePathEscapes`（最多解两轮，覆盖双重编码），先解码再判穿越；正常路径 `docs/v1..v2/notes.md` 不误杀 |
| ① | `别` 未排除「别人/别的/别处」，`没有` 未排除「没有问题/没有报错」，导致正常编码请求被判成否定；条件词只看本分句，`如果 A，就 B` 的条件写在上一分句时 B 被当无条件放行；`已…` 出现在假设分句里被当成"条件已满足" | `NEGATION_RE` 加 `(?!人|的|处|样|种)` 与 `没有(?!问题|报错|错误|异常|失败|bug|风险|冲突|遗漏|任何)`；新增 `HEDGE_RE`（如果方便/如果可以 不算条件）；新增 `sentenceBounds` 让整句假设词约束后续分句，且假设条件一律视为未满足 |
| ⑥ | `isReferentialFollowUp` 只有单测，未验证跟进轮真的继承上一轮标签 | `tests/wiring.test.js`「⑥ 跟进轮继承」验证：指代跟进继承 `coding`，模糊指代不新增 `multi_agent` |
| ⑨ | `applyUpgradeSignals` 的跨轮计数、`pending_signals` 审计、同轮只计一次、显式请求豁免均未在 `index.js` 真实路径测过 | `tests/wiring.test.js` 5 项：首轮不升级 + `pending_signals` 审计、第二轮达标、显式豁免、同轮多 step 不凑阈值、信号中断清零 |
| ⑪ | `intent-v1` 别名迁移与未知版本在各入口的表现未测 | `tests/intent-version.test.js` 8 项：v1 别名映射与排序、`qa`/`general` 单独迁移、未知版本在 `normalizeTags`/`parseIntentDetailed`/`parseLlmTags`/`normalizeConfig` 各自 fail-closed 或回退、`validateConfig` 报错、版本字段进入 `dryRun` 输出 |

### 8.2 诚实边界（第一轮）

- ⑧ 仍是**黑名单式**规则：`decodePathEscapes` 只解 `%2e/%2f/%5c` 及其双重编码，不做完整 URL 解码，也不覆盖符号链接、大小写变体、Unicode 同形字等语义等价变形。
- ① 是**分句 + 整句**启发式：跨段落假设、长距离指代（"那个"指向 3 轮前的对象）仍未建模；`HEDGE_RE` 是白名单式的，新的客套说法可能漏判；**后置否定**（「这段代码不要改，只解释」）不识别，因为否定词只在关键词之前生效，放宽会把「修复 bug 不要遗漏细节」误判成否定——该局限已固化成断言（`tests/intent-negation-condition.test.js`「① 否定：已记录的局限」），修复需要词性/句法分析。
- ⑨ 计数只在会话内存态，进程重启后清零；`pending_signals` 只落审计，不参与跨进程恢复。
- ⑩ 四档入口的差异是**审批档**，能力集仍统一 `simple_qa`；如果后续要求"cron 默认可自动化"，需要显式改 `ENTRY_PROFILES.cron.capabilities` 并补用例。
- ②③⑤⑫ 仍是 `部分`：② 未做逐标签严格度排序；③ 标签结果未按 `priority` 裁决冲突；⑤ 引用/粘贴来源分区未实现；⑫ 干跑不模拟已消耗额度、不走 LLM 兜底。

## 9. 第二轮：遗留项处理（2026-12-18，24 文件 / 186 项）

第一轮结束时留下的 6 项（⑧ 同形字、⑨ 持久化、②③⑤⑫ 部分），本轮逐项判断"能不能修 / 该不该修"。结果：**4 项是真缺陷已修，1 项是我要反驳的，1 项补了能力但仍为部分**。

### 9.1 ③ 优先级链：真 bug（不只是"未实现"）

`resolveScenario` 按 `INTENT_TAGS` 的**词表顺序**取第一个命中场景，而词表顺序（`coding` 在 `multi_agent` 前）与规则 `priority`（`multi_agent` 75 > `coding` 70）**不一致**。实测：

```
parseIntent('修复 bug 并开多个 agent 团队') → ['coding','multi_agent']
scenarios.multi_agent = { budget: 5, approvalMode: 'deny' }
scenarios.coding      = { budget: 50 }
旧行为 → scenario=coding, budget=50, approval=ask    ← 更严格的场景被跳过
```

修复：新增 `TAG_PRIORITY` / `highestPriority` / `sortTagsByPriority`（`lib/intent.js`），`resolveScenario` 按 priority 降序选。回归 `tests/scenario-priority.test.js`。

### 9.2 ② 冲突裁决：新增 `scenarioConflict`

`priority`（默认，向后兼容）取优先级最高的场景；`strictest` 逐维度取更严格档：

| 维度 | 合并规则 |
|---|---|
| `budget.maxCalls` / `maxTokens` | `Math.min` |
| `budget.warnRatio` | `Math.min`（更早告警） |
| `approvalMode` | `deny` > `ask` > 未设置 |
| `policy.denyTools/denyGroups/denyPlugins` | 并集 |
| `policy.allowTools` | 并集（allow 本身不是严格维度，仅保留显式放行） |

### 9.3 ⑤ 提示注入：修掉一个真实逃生口漏洞

实测发现围栏代码块内的「强制启用 agent_teams」**会触发逃生口**：

```
'帮我修复 bug\n```\n强制启用 agent_teams\n```'  →  escape.active = true   ← 漏洞
```

`<blockquote>` 同样未在剥离名单。已剥离：```/~~~ 围栏（含未闭合、缩进、带语言）、`<blockquote>`。

**刻意不剥离行内代码**：`` `npm test` `` 是用户表达"要执行这条命令"的常见方式，剥离会让「运行 `npm test`」丢掉 shell 意图（实测剥离后 `tags` 从 `[coding,shell]` 变成 `[coding]`），属过度防御。

### 9.4 ⑧ Unicode 同形字：可修，已修

`．．／etc`、`‥／etc`、`．.／etc`、`..∕etc` 此前全部绕过（字节层面不含 ASCII `.`/`/`）。新增 `normalizeLookalikes`：

1. `String.prototype.normalize('NFKC')` —— 折叠全角/兼容字符（`．．／` → `../`，`ｒｍ` → `rm`）；
2. 补 NFKC **不处理**的路径分隔符同形字：U+2215 `∕`、U+2044 `⁄`、U+29F8 `⧸`、U+FF0F `／`、U+FE68 `﹨`、U+2571 `╱`。

路径与命令都先归一化再判规则。正常中文/全角文件名（`文档／说明.txt`、`设计稿（终版）.md`）不误杀，正常全角命令名（`ｇｉｔ status`）不误判。

**仍不覆盖符号链接**：判定符号链接需要读文件系统（`fs.lstat`），会把纯函数变成有副作用、且干跑无法执行，超出参数级校验的边界。这是**设计取舍**，不是遗漏。

### 9.5 ⑨ 跨进程持久化：我不同意，这是 fail-closed 的正确方向

用户提出"计数只在会话内存态，进程重启清零"是遗留问题。实测反驳：

```
threshold=3，重启前已攒 2 轮
  继承 streak={multi_agent:2} → 本轮升级（VISIBLE）
  清零 streak={}              → 本轮不升级（DENY）   ← 更严格
```

**清零只会让升级更难，不会更容易**，是 fail-closed 方向。反过来，如果持久化 streak，能写持久化存储的攻击者预置 `streak={multi_agent:1}` 就能用 1 轮凑够阈值 2——**持久化本身引入 fail-open 攻击面**。

因此**刻意不持久化**，并把该判断固化成回归 `tests/signal-persistence.test.js`（4 项：重启后单轮不升级、清零比继承严格、预置 streak 可绕过阈值、显式请求不受影响）。文档中的表述从"遗留缺陷"改为"按设计不持久化"。

### 9.6 ⑫ 干跑 LLM：补快照建模，仍不自动调 LLM

干跑无法表达"LLM 会把这段泛化文本判成 web_search"。新增 `options.llmTags`：

```js
dryRun(config, longText, { available, llmTags: ['web_search', 'research'] })
// → intentTags: ['web_search','research'], intentEngine: 'llm', llmModeled: true
// → intent.llmTags: ['web_search','research']
```

合并规则与真实路径一致：仅当规则只得到泛化标签时合并、高风险标签（`multi_agent`/`shell`/`automation`）被过滤（LLM 置信度 medium 不授予 high 风险能力）。

**仍不自动调 LLM**：干跑是纯函数、无副作用、不计费，自动调 LLM 会破坏这三条。`options.quota` 也仍需调用方传入（干跑无法知道已消耗额度）。所以 ⑫ 保持 `部分`。

### 9.7 本轮诚实边界

- ⑧ 不覆盖符号链接（需文件系统访问，超出纯函数边界）。
- ⑤ 无标签裸引用（`"强制启用 agent_teams"` 用引号包裹）仍视为用户文本——无法可靠区分"引用"与"强调"。
- ⑨ 计数不持久化是**刻意的**，不是缺陷。
- ⑥ 仍不解析指代的具体对象；⑫ 仍不自动调 LLM、不模拟已消耗额度。
- ②`strictest` 是新增**可选**模式，默认仍 `priority`（向后兼容），未改变既有部署行为。

## 10. 第三轮：⑥⑫ 收口（2026-12-18，27 文件 / 204 项）

### 10.1 ⑥ 真缺陷：指代轮继承了错误的轮次

旧实现无条件继承 `state.intentTags`（= **紧邻的上一轮**）。实测：

```
turn1  修复这个 bug 并写代码      → intentTags=["coding"]
turn2  你好，今天天气怎么样？      → intentTags=["simple_qa"]
turn3  把刚才的工具结果整理一下    → intentTags=["simple_qa"]   ← 继承了闲聊，丢掉 coding
```

`intentTags` 决定 `effectiveForIntent(config, tags)` 选哪个场景——丢掉 `coding` 后，为 `coding` 配的 `budget` / `approvalMode` **全部失效**，落回默认预算。这不是"不解析指代对象"这种能力边界，而是**确定性缺陷**。

修复：

```js
// index.js
state.recentTurnTags = [];   // 上限 8 条

function pickReferentTags(state) {
  // 从最近几轮里挑"最近一轮含具体标签"的标签
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const tags = normalizeTags(history[i] ?? []);
    if (tags.some((tag) => tag !== 'simple_qa' && tag !== 'general_task')) return tags;
  }
  return normalizeTags(state.intentTags ?? []);  // 都只有泛化标签 → 退回上一轮，不猜测
}
```

`inserted` 与 `pre-step` 的三处 follow-up 分支统一改用 `pickReferentTags`。回归 `tests/referential-inherit.test.js` 6 项：

| 用例 | 断言 |
|---|---|
| coding → 闲聊 → 指代 | 指代轮 `intentTags` 含 `coding`，`write` 可见 |
| coding → 两轮闲聊 → 指代 | 跨越多轮仍找回 `coding` |
| 只有泛化标签 | 退回 `simple_qa`，不猜测 |
| 模糊指代「那个多 Agent 方案」 | 继承 `coding`，但**不新增** `multi_agent` |
| 指代 + 本轮否定「不要动代码」 | 本轮显式否定移除继承来的 `coding` |
| 12 轮交替 | 历史上限生效，不抛错 |

**仍不解析指代的具体对象**：「那个」指向哪个方案靠模型理解，需要语义理解，超出正则边界。这一条是**能力边界**，与上面的缺陷不同。

### 10.2 ⑫ 三项补齐

| 能力 | API | 解决什么问题 |
|---|---|---|
| LLM 快照合并 | `options.llmTags` | 干跑表达"LLM 会返回什么"，按真实规则合并（高风险过滤、仅泛化标签时合并） |
| 兜底判定 | `predictLlmFallback(config, messages)` | 判定"真实路径此刻会不会走 LLM"，条件与 pre-step 完全一致，供调用方决定传什么快照 |
| 额度序列模拟 | `options.simulateCalls` | 用配额**副本**跑 consume 序列，回答"连续调用第几次会被拒" |

`predictLlmFallback` 的四项判定与 `index.js` 的 pre-step 一致：

```js
config.llmFallback === false        → wouldCall: false, 'llmFallback 已关闭'
escape?.active                      → wouldCall: false, '逃生口已接管本轮'
!genericOnly                        → wouldCall: false, '规则已给出具体标签'
trimmed.length < minLength          → wouldCall: false, '文本长度 N < llmMinLength M'
否则                                 → wouldCall: true
```

`simulateCalls` 支持两种写法，且**不污染入参**：

```js
dryRun(cfg, '修复 bug', { quota: {maxCalls:3, usedCalls:0, ...}, simulateCalls: 4 })
// → simulation.calls = [allow, allow, allow, deny]   ← 第 4 次被拒
// → 入参 quota 仍是 usedCalls: 0（干跑纯函数）

dryRun(cfg, '修复 bug', { simulateCalls: ['read','read','write'] })  // 按序调用
```

会话预算先于本轮预算触发（与真实路径同序），策略已 deny 的工具不会被模拟成 allow。

### 10.3 ⑫ 状态升为「完成」的理由

⑫ 原本的"部分"依据是三条：不模拟已消耗额度、不走 LLM 兜底、不继承跨轮能力集。现在：

| 原缺口 | 现状 |
|---|---|
| 不模拟已消耗额度 | `options.simulateCalls` + `options.quota` 已覆盖 |
| 不走 LLM 兜底 | `predictLlmFallback` 判定 + `options.llmTags` 注入，可完整复现 |
| 不继承跨轮能力集 | `options.capabilitySet` / `options.previousIntentTags` 已覆盖（第一轮即有） |

**唯一剩余差异是"不自动调 LLM"**。这不是缺口而是**设计约束**：干跑是运维/调试工具，必须纯函数、无副作用、不计费；自动调 LLM 会同时破坏这三条。把它记成"部分"会误导后来者去"修复"一个正确的设计。

### 10.4 本轮诚实边界

- ⑥ 不解析指代的具体对象（能力边界，非缺陷）。
- ⑫ 不自动调 LLM（设计约束，非缺陷）；调用方需先用 `predictLlmFallback` 判定再传 `llmTags`。
- ⑥ 的历史窗口是 8 轮：超过 8 轮前的具体标签会滚出，指代轮退回上一轮。这是有意的上限（避免无限增长），但意味着"隔了 10 轮再指代"找不回早期标签。
- 全部验证仍在单测/集成层；**E2E 实机链路已于 2026-12-18T14:33Z 通过 `live-check.mjs` 验证（PASS）**，剩余未覆盖的仅为"模型选择调用哪个工具"这一模型行为层。

## 11. E2E 矩阵自动化（2026-12-18）

### 11.1 问题：矩阵原先只能人工逐格核对

`docs/e2e-matrix.md` 有 15 格（5 场景 × 3 预设），每格要核对 `intentTags` / `allowed_tools` / restrict 次数 / allow-ask-deny 数量。原先唯一手段是人在 GUI 发消息再回填。已有的 `scene-e2e.mjs` 能跑出 15 格明细，但它是**报告生成器**：退出码恒 0，不做通过判定，所以不能当测试用。

### 11.2 新增 `scripts/probes/e2e-auto.mjs`（断言版）

与 `scene-e2e.mjs` 共享同一驱动方式（import 真实 `apply()` + mock 宿主），但把矩阵预期写成断言：

```powershell
node scripts/probes/e2e-auto.mjs        # PASS/FAIL + 退出码 0/1
npm run test:e2e                        # 同上
node scripts/probes/e2e-auto.mjs --verbose   # 附每格明细
node scripts/probes/e2e-auto.mjs --json      # 机器可读
```

**184 项断言**分 10 组：

| 组 | 断言内容 |
|---|---|
| 逐格基础（7×15=105） | `intentTags`、allowed 数量、窗口内可见数、allow/ask/deny、restrict 累计、本轮新增 restrict |
| run_code 约束（15） | `run_code` 永不进入 restrict deny 集合 |
| 能力升级（15） | `capability_grant.added` 与 `intentTags` 一致 |
| 高风险审批（~8） | 高风险工具在 ask 模式下必须 ask（未授予时 deny 正确） |
| 拒绝码（~13） | deny 一律 `TOOL_NOT_ALLOWED` |
| 干跑同源（15） | `dryRun` 与真实逐工具决策完全一致 |
| 审计脱敏（1） | 不含参数类键名 |
| PTC 特例（2） | PTC×简单问答 `run_code` deny + 正确错误码 |
| 子会话隔离（3） | 父授予后子仍拒 `agent_teams`，但 `write` 按自身意图放行 |
| 预算语义（3） | 被拒调用后剩余 60/60000 |

### 11.3 写测试时踩到的两个坑（值得记）

1. **跟进格的逐工具子运行必须先预热**。场景 5 的每个工具子运行若只发「继续」，子 agent 起点是入口档 `simple_qa`，测的就不是跟进轮了。必须先在同一 agent 上跑场景 4 的触发消息。
2. **多个 `apply()` 实例不能共享同一个内存存储**。前面 15 格已写入 2700+ 条，再开一个 audit 实例会与之争抢 `seq`，导致新会话记录读不到。预算断言改用独立 `Map`。

### 11.4 验证断言不是恒真

把 `1-standard.allowed` 的预期从 4 改成 5，脚本立即输出 `FAIL 1/184` 并退出码 1。这一步必须做，否则"184 项全绿"没有意义。

### 11.5 变异测试：把"验证断言不是恒真"做到位（同日追加）

单点注入只能证明**一条**断言有效。要证明**整个断言网**有效，需要变异测试（mutation testing）：主动把被测代码改坏，看断言是否变红。

新增 `scripts/probes/mutate-e2e.mjs`：每个变异体在独立临时副本上施加一处变异，再跑 `e2e-auto.mjs`，期望 FAIL。

**首轮结果暴露了 7 个存活**，其中：

| 类别 | 数量 | 处理 |
|---|---|---|
| 真盲区 | 3 | 已补断言（见下） |
| 我的变异写法无效 | 2 | 规则有多个分支，只改第一个仍命中 → 改成整条正则替换 |
| 等价变异 | 3 | 改了代码但行为不变 → 论证后标记 `equivalent` |

**3 个真盲区**（这是变异测试的核心价值）：

1. **审计脱敏是弱断言**。E2E 只测了"插件没主动把 args 放进 `auditEvent` 的 extra"，没测"审计层本身会过滤"。把 `SENSITIVE_KEYS` 整个删掉，E2E 仍全绿——因为压根没有 args 可泄漏。修复：新增直接调用 `sanitizeAuditEntry` 的断言（含嵌套参数、哨兵串）。
2. **参数级校验完全没有 E2E 断言**。`src-paramguard-disabled` 存活。修复：新增断言 11（路径穿越 / Unicode 同形字 / 危险字段名 / 正常放行 / `enabled:false`）。
3. **无防误删保护**。删掉一条断言后脚本仍 PASS。修复：新增断言 12，断言总数必须精确等于 198。注意：一开始写成 `>= 197` 是错的——删一条后 197 仍满足，实测确认后才改成精确相等。

**最终结果**：

```
KILLED 20 / SURVIVED 0 / EQUIVALENT 3 / INVALID 0 / SABOTAGE-PASS 1
PASS  20 个缺陷变异体全部被杀死 → 断言确实在约束行为
```

**3 个等价变异体的论证**（不是盲区，已写进脚本注释）：

| ID | 为什么行为不变 | 验证方式 |
|---|---|---|
| `src-policy-allow-all` | 所有已登记工具都有 `requiresIntent` 或 `baseAllow`，`defaultAction` 走不到 | 实测 simple_qa 下 deny/allow 策略放行数都是 4，差异 0 |
| `src-approval-ignores-risk` | `autoApprove` 默认 false，跳过 `highRisk` 后最终仍 `return ask` | 读 `evaluateProposal` 控制流 |
| `src-dryrun-ignores-capability-set` | `previousIntentTags` 已让 tags 含 `multi_agent`，`computeTurnContext` 自己会升级 | 实测传/不传 `capabilitySet` 决策完全相同 |

**SABOTAGE-PASS 的作用**：把 `check()` 改成 `const pass = true`，脚本仍 PASS——这验证了"断言确实被执行"，而不是脚本根本没跑断言。这类变异体预期就是 PASS，单独计数。

### 11.7 实机最小验证（方案 B，2026-12-18 追加）

**问题**：实机验证要真实花费，15 格逐格跑约 90 万 token。

**关键判断**：15 格里"插件算得对不对"已被 213 项断言 + 24 个变异体覆盖。实机唯一没证明的只有三条：宿主加载了插件、钩子被调用、审计落盘。**一条消息 + 一次工具调用就能验完**。

新增 `scripts/probes/live-check.mjs`（两阶段探针）：

```powershell
npm run live:baseline   # 阶段 1：记录审计基线（fileCount + maxKey）
# 在 GUI 发一条消息，让它调一次工具
npm run live:verify     # 阶段 2：只读新增记录，判定三条
```

**三条判定**（依据全部来自真实审计，不猜测）：

| # | 判定 | 依据 |
|---|---|---|
| ① | 宿主加载了插件 | 新增记录含 `event:"restrict"` |
| ② | `agent/pre-step` 被调用 | `event:"intent"` + `decision:"route"` + `intent_tags` 是数组 |
| ③ | `tools/pre-execute` 被调用 | `event:"tool_call"`（allow/deny 均可） |

外加两项防护：审计不含参数类键名、`seq` 单调递增（R1 回归）。退出码 `0/1/2/3`（3 = 还没发消息）。

**判定逻辑的有效性已验证**（`tests/live-check.test.js` 8 项）：

| 场景 | 期望 | 结果 |
|---|---|---|
| 完整记录 | PASS | ✓ |
| 缺 restrict | FAIL（判定①抓到） | ✓ |
| 缺 intent/route | FAIL（判定②抓到） | ✓ |
| 缺 tool_call | FAIL（判定③抓到） | ✓ |
| 审计泄漏 `args` | FAIL（即使三条全过） | ✓ |
| seq 乱序 | FAIL | ✓ |
| 空/非法输入 | 不抛异常，allPass=false | ✓ |
| route 取最新一轮 | 取最后一条 | ✓ |

**真实成本实测**（`usage-stats/ledger.json` 的 19 条真实记录）：

| 项 | 每轮 |
|---|---|
| 输入 token | ~4,200 |
| 缓存读 | ~58,000（90%+） |
| 输出 token | ~500 |

`deepseek-flash` 当前定价 `0/0/0`，实际花费 ≈ 0。

**写脚本时踩的坑**（都修了）：

1. **`sort()` 后再判单调 = 永远单调**。第一版 `seqMonotonic` 先排序再判断，测试用例 `seq: 5,2,9` 永远通过。必须按记录到达顺序判断。
2. **脚本被 import 时不能执行 CLI**。单测 import 后 `action` 为 undefined，直接 `process.exit(2)` 把测试进程带崩。加 `IS_MAIN` 判断。

### 11.9 代码审查（2026-12-18，运行测试前，共 9 轮）

对改动文件做**往复式审查**：每轮找问题 → 修复 → 加测试 → 加防假修变异体 → 复验，直到某轮无新问题。共 9 轮，发现 **13 个问题**，全部修复。

#### 第一轮（6 个）

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| 1 | 🔴 安全 | `sentenceBounds` 把 `；`/`;` 当句界，`如果测试失败；运行 shell 命令` 的条件词落在上一句，**shell 被无条件授予**（fail-open，实测确认） | 句界只按强句末标点 `\n。！!？?`；逗号/分号仅用于 `clauseBounds`（分句级） |
| 2 | 🔴 安全 | `strictest` 模式下 `capabilities`/`allowTools` 取**并集**，反而授予更多能力，与"更严格"语义矛盾 | 新增 `intersectLists`，两个放宽维度改取交集；交集为空时 fail-closed 为空集 |
| 3 | 🟡 中 | `e2e-auto.mjs` 的 `result?.kind ?? 'allow'` 把 `null`/异常静默成 allow，会让 E2E 假绿 | 改为 `'(no-return)'`，并新增断言「所有工具都有明确决策」 |
| 4 | 🟡 中 | `PATH_TRAVERSAL_RE` 里的 `\\u0000` 是「反斜杠+u0000」四个字符，不是空字节，属误导性死代码 | 从正则移除；空字节由 `decoded.includes('\0')` 单独判定（原逻辑本就正确） |
| 5 | 🟢 轻 | `HYPOTHETICAL_RE` 与 `CONDITIONAL_RE` 内容完全重复 | 合并为 `CONDITIONAL_RE` |
| 6 | 🟢 轻 | `live-check.mjs` 用字典序比较审计文件名 | 改为显式数值比较 |

#### 第二轮（3 个）

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| 7 | 🟡 中 | `intersectLists` 不去重：`['coding','coding'] ∩ [...]` 返回含重复项；根因在 `policy.js` 的 `list()` 从不去重 | `intersectLists` 与 `list()` 都加去重 |
| 8 | 🟡 中 | `effectiveForIntent` 不暴露 `sources`，`strictest` 合并时审计看不出合并了哪些场景 | 新增 `sources` 字段 |
| 9 | 🟡 中 | `simulateCalls` 传非法值返回 `[]` 而非 `null`，被误读成"模拟了但没调用" | 非法值统一返回 `null`；`Number(true)===1` 的粗转也一并修掉 |

#### 第三轮（2 个）

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| 10 | 🟡 中 | `statusSnapshot(null)` 抛异常（`input = {}` 只兜住 `undefined`） | 显式 `input && typeof input === 'object'` |
| 11 | 🟡 中 | `simulateCalls: 1e6` 生成百万条记录，无上限 | 加上限 1000，超限返回 `null` |

#### 第四轮（1 个，最重要的一个）

| # | 级别 | 问题 | 修复 |
|---|---|---|---|
| 12 | 🔴 性能/DoS | **`parseIntentDetailed` 是 O(n²)**：每次规则命中都做一次线性边界扫描。实测 5600 字符 948ms、10 万字符 **7.4 秒**——用户粘贴长文档即拖住 `agent/pre-step` | ① `buildBoundaries` 预计算分隔符位置 + 二分查找（O(n log n)）；② `clampIntentText` 限制 8000 字符，保留首尾各 4000，中间用 `。` 连接（**必须用句号**，用换行会让首尾拼成同句导致条件失效） |

修复后：10 万字符 **7442ms → 42ms**（177 倍）。

#### 第五～九轮（1 个）

| # | 轮次 | 级别 | 问题 | 修复 |
|---|---|---|---|---|
| 13 | 七 | 🟡 中 | `normalizeConfig({ llmMinLength: -5 })` 返回 `-5`，导致"文本长度 ≥ 阈值"恒真，LLM 兜底对每条消息都触发 | 新增 `normalizeNonNegativeNumber` / `normalizePositiveNumber`；`validateConfig` 同步加校验。注意 `Number(null)===0` 的坑，必须显式排除 `null`/`undefined`/`''` |
| — | 七 | 🟢 轻 | `discoverUnknownTools` 在 `registry` 缺失时抛异常 | 退回内置 `createRegistry()` |

第九轮还发现文档数字落后（README 写 29/221，实际 32/243），已同步。

#### 已验证**不是**问题的疑点（避免误修）

- `pickReferentTags` 是否会选中本轮自己 → `rememberTurnTags` 去重生效，实测 turn3 正确合并
- 同一轮两阶段是否重复记录 → 实测 `inserted` 与 `pre-step` 记录一致
- 截断点附近的语义 → 条件与动作跨截断点时条件仍生效（`。` 分隔正确）
- 条件与动作相距 8000 字符 → 属两个独立句子，`shell` 放行是**正确**行为，不是 fail-open

#### 每处修复都做了变异验证（防"假修"）

新增 **9 个变异体**，把每处修复改回缺陷形态，全部 KILLED：

`src-sentence-bounds-includes-semicolon`、`src-strictest-caps-union`、`src-strictest-allowtools-union`、`src-paramguard-nullbyte-deadcode`、`src-intersect-no-dedupe`、`src-policy-list-no-dedupe`、`src-effective-no-sources`、`src-simulate-coerces-boolean`、`src-intent-no-clamp`、`src-intent-clamp-newline`、`src-intent-linear-bounds`、`src-config-llm-minlength-no-clamp`、`src-discovery-no-default-registry`。

**踩到的坑**：新增变异体最初跑 E2E 会 SURVIVED——因为部分修复点只被单测覆盖。给 `mutate-e2e.mjs` 加了 `runner` 字段（默认 `e2e`，可指定 `unit`）。

#### 基线变化

| 项 | 审查前 | 审查后 |
|---|---|---|
| 单测 | 28 文件 / 212 项 | **32 文件 / 243 项** |
| E2E 断言 | 198 项 | **213 项** |
| 变异体 | 24 个 | **37 个（33 KILLED / 0 SURVIVED / 3 EQUIVALENT / 1 SABOTAGE-PASS）** |

### 11.10 实机链路验证（2026-12-18T14:33Z，**PASS**）

方案 B 执行结果：`npm run live:baseline` → 在 GUI 发消息（模型正在跑，产生真实轮次）→ `npm run live:verify`。

```
基线：2026-12-18T14:30:50.749Z，3571 文件，maxKey=000000003571.json
验证：新增 109 条记录

✓ ① 宿主加载了插件        1 条 restrict（reason: inbox）
✓ ② agent/pre-step 被调用  34 条 intent/route（engine: rule）
✓ ③ tools/pre-execute     36 条 tool_call（decision: allow）
✓ 审计不含参数类键名
✓ 审计 seq 单调递增        3572 → 3680（R1 回归防护）

真实判定值：intent_tags=["coding"] intent_engine=rule
           capability_set=["coding"] allowed_tools=33 confidence=high
```

**关键对照**：实机 `allowed_tools = 33`，与 `e2e-auto.mjs` 预测的 `S_coding(33)` **完全一致**。这是"进程内断言"与"实机行为"对齐的直接证据。

**额外观察**：109 条新增记录里只有 **1 条** `restrict`——能力集只升级了一次（`simple_qa` → `coding`），后续轮次未重复触发。印证了"restrict 只在 deny 集合变化时调用"的设计。

**解除的阻塞**：`blocked-by-manual-gui-execution`。现在矩阵的"插件判定"与"宿主链路"两层均已验证，剩余未覆盖的只是"模型会选择调用哪个工具"——那是模型行为，不是插件正确性问题。

### 11.11 边界：自动化的是哪一层

| 层 | 能否自动 | 现状 |
|---|---|---|
| 插件判定逻辑（给定输入算出的决策） | ✅ | 213 项断言，`npm run test:e2e`；并用 37 个变异体验证非恒真 |
| 宿主是否加载插件、钩子是否被调用 | ✅ **已验证** | `live-check.mjs` PASS（2026-12-18T14:33Z） |
| 模型是否在每个场景下都做出预期调用 | ❌ | 需真实模型行为，无法离线复现 |

**`e2e-auto.mjs` 证明的是"插件代码的判定符合矩阵预期"，`live-check.mjs` 证明的是"宿主真的加载并调用了插件"。** 两者都已通过。剩余未覆盖的只有"模型会选择调用哪个工具"——这是模型行为，插件对任意工具调用的判定已被 213 项断言覆盖。


### 2026-12-19 发布 npm 时浏览器(CUA)被拦截 —— 根因与修复

- 实机审计证据：seq 3921/3910 `cua_run_code` 因未登记（unknownTools: deny）被拒绝，即使 seq 3936 意图已是 coding,file_ops,dsh；seq 3920 用户承接语「你来操作这2步，我只给需要的」判 simple_qa；seq 3977/3982 改 profile 触发重载后同会话被重置为入口默认 simple_qa，pwsh/cua 再被拒。
- 修复：`lib/intent.js` 新增 `browser` 意图（Chrome/浏览器操作类表述命中，单纯询问 Chrome 原理不命中），`isReferentialFollowUp` 识别「你来操作这2步/这步交给你」等承接语；`lib/registry.js` 以通配键 `cua*` 登记 CUA 工具（plugin=@deepseek-ai/dsh-cua，group=desktop，requiresIntent=[browser,coding,dsh,automation]，medium/medium，800 tokens），同时覆盖 raw `cua` 与 program `cua_run_code`，且不改变 `registry.names()` 既有 78 项计数。
- 重载连续性：`index.js` 以进程内全局快照（Symbol.for，不写盘、上限 200 会话）在旧插件清理时保存会话 intentTags/capabilitySet/recentTurnTags/turn/quota，新插件 `ensureState` 按 sessionId 恢复；`agent/disposed` 仍清除快照。仅恢复会话内既有授权，不跨进程持久化，全新会话仍为 simple_qa。
- 验证：新增 `tests/browser-cua.test.js` 6 项（意图、注册表、发布消息放行 cua_run_code、承接语继承、重载后保留能力、新会话默认拒绝）；全量 **36 文件 / 284 项通过**，E2E 自动断言 **213/213** 通过。已用备份还原 desktop `cordis.patch.yml` 的 TEMP-UNTIL-NPM-TOKEN 覆盖（发布已完成，内置 cua* 登记取代临时 override）。