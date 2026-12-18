# dsh-tools-access 完全体路线图

> 状态：已定稿（2026-12-18，执行中）。基线：Phase 1–8 已完成并实机验证；当前 **248 项测试（33 个测试文件）** + **E2E 自动化断言 213 项** + **变异测试 37 个变异体（33 KILLED / 0 SURVIVED / 3 EQUIVALENT）** + **实机链路 `live-check.mjs` PASS** 全绿；Phase 9 开发完成并已通过**路径级**正向命中验证（`seq=2202` `warn` + `conflicts` 非空，`seq=2205` 还原 `ok`；真实第三方门禁共存未实测），Phase 10 开发完成但一致性验收仍 open，Phase 10A–12 增量完成、Phase 11 元工具网关暂缓；R1 审计 seq 已实机验证，**E2E 矩阵插件判定层已自动化、宿主链路已实机验证**，`restrict` 频率 measured-thin-sample；原 Phase 8 暂缓项在本文件重启并扩展为 Phase 8–12。

## 1. 目标定义

在 DSH 工具治理范围内做到：

- 功能全覆盖：裁剪、pre-execute/guard、审批语义、双维度预算、审计、逃生口、按插件/分组规则、意图自动路由。
- 边界可信：标准/PTC 预设、子 Agent、定时任务、MCP、第三方动态工具行为一致且可验证。
- 可运维：配置校验、策略干跑、状态与审计查询、同类门禁冲突检测。
- 可回归：DSH 升级检查清单与 E2E 矩阵。

非目标：不重写工具插件；不做纯观测；不强制依赖其他门禁插件；不做重型 UI；不侵入 DSH 内核，仅用公开扩展点。

## 2. 当前缺口（基线）

1. `run_code` 程序内调用的预算计数与审计覆盖深度未单独验证；`agent_teams` 因 profile 禁用未实机调用。
2. 与同类门禁插件（dsh-tool-gate、dsh-toolgate、dsh-tool-visibility、dsh-claw-gate、dsh-gov）同时启用时的冲突/叠加未处理。
3. 缺少按场景预算、配置校验、策略干跑/状态视图等运维能力。
4. 动态/第三方工具缺少自动发现与登记辅助（当前依赖 `registryOverrides` 或显式白名单）。
5. 原 Phase 8（冲突检测、增强后端、元工具网关）暂缓未做；DSH 升级兼容矩阵未建立。
6. 意图规则缺口（本轮发现）：“将计划落盘”未命中 `file_ops`，写工具被策略拒绝；需补“落盘/存档/保存到/写到”等关键词与单测。

## 3. 已定决策（2026-12-15）

- 检测时临时启用 `agent-teams`：**允许**，但必须在隔离 profile 或验证前备份、验证后还原禁用状态的前提下进行，并记录还原结果。
- 多门禁并存：**默认 `warn` + 显式接管**（不静默接管）；提供 `compat: off | warn | merge`，`merge` 需用户显式开启。
- 运维形态：**接受轻量输出而非 UI**——策略干跑、只读状态、日志/命令式查询即可，不做重型面板。
- `run_code` 内层预算/审计：**纳入正式验收**；以可观测结果为准（内层调用是否计入次数/token、是否写审计），若 DSH 不暴露内层事件，则文档明示边界并列为已知限制。
- 推荐优先级：Phase 8 → Phase 9 → Phase 12 的升级清单先行 → Phase 10 → Phase 11。

## 4. 阶段计划

### Phase 8（重启）— 边界补验与置信度补齐（P0，S/M）

- 实测 `run_code` 内层调用是否逐次计入预算与审计，并与审计事件比对。
- 在隔离 profile 临时启用 `agent-teams`，实机验证真实 `agent_teams` 的 allow/ask/deny 路径后还原禁用。
- 验证父 Agent 预算向子 Agent 的传播/隔离行为（子 Agent 任务消息仍按自身意图解析）。
- 补“落盘/存档/保存到/写到”等 `file_ops` 意图关键词与单测，修复本轮暴露的误分类。
- 加固 `plugin_manager`：要求 `dsh` 意图并补策略/回归测试，避免任意意图下通过插件管理禁用门禁插件绕过策略。
- 验收：新增测试 + 实机记录写入 `development.md`。

### Phase 9 — 冲突检测与多门禁共存（P0/P1，M）

- 基于插件/服务特征检测同类门禁（而非硬编码 id），输出启动告警与诊断。
- 定义合并优先级与 `compat: off | warn | merge`（默认 `warn` + 显式接管）。
- 明确与 DSH 原生权限预设（沙箱/审批）的分工与共存说明。
- 测试 profile 中仿真多门禁叠加，确认 restrict 不互相覆盖、合法放行不被误杀。
- 验收：冲突矩阵文档 + 集成测试 + 可回滚。

### Phase 10 — 策略配置与可运维性（P1，M）

- 支持按场景配置预算（maxCalls/maxTokens）、审批模式、`unknownTools`、白名单/黑名单、按插件/分组限制。
- 配置 schema 校验与可操作报错；默认值与迁移说明。
- 策略干跑：输入消息 → 预测意图标签/放行与拒绝工具/原因（与 pre-execute 共用同一策略函数）。
- 只读状态输出（当前轮工具集、预算余量、最近拒绝原因），命令式/日志式即可。
- 验收：干跑结果与真实 pre-execute 一致；配置校验单测；错误信息可操作。

### Phase 11 — 覆盖扩展与生态适配（P1/P2，L）

- MCP/第三方动态工具元数据发现与登记辅助；未登记工具保持保守 deny 并给出登记指引。
- 元工具网关：减少工具表膨胀，保持权限语义等价。
- 可选增强后端接口（委托 dsh-gov/dsh-claw-gate 等，不强制依赖）。
- 依据 Phase 8 结论补齐程序内工具的预算/审计深度（若 DSH 扩展点支持）。
- 验收：未登记工具被拒绝且提示明确；元工具启用后工具表 token 下降且功能等价；增强后端灰度开关可回滚。

### Phase 12 — 兼容、回归与发布（P0，M）

- DSH 升级检查清单：扩展点签名、PTC 预设、`plugin_manager` API、session 投影。
- E2E 矩阵：standard/PTC/minimal 预设 × 简单问答/编码/自动化/多 Agent/子会话。
- restrict 触发频率与 prefix cache 影响测量。
- 发布说明、迁移指南与变更日志。
- 验收：矩阵全部通过；检查清单通过；文档完整。

## 5. 验收与交付物

- 每个阶段均需单测/集成测试与真实环境记录（development.md）配套。
- 不放宽默认安全：`unknownTools: deny`、高风险工具审批语义保持不变。
- 所有临时启用的插件/配置修改必须在验证后还原并记录。

## 5.1 执行进度

- 2026-12-15：Phase 8 部分完成——`file_ops` 意图关键词补充（落盘/存档/保存到/保存至/写到）及单测；`plugin_manager` 加固为 `requiresIntent: ['dsh']` 及 registry/policy 单测；全部 47 项测试通过。待办：`run_code` 内层预算/审计实测、隔离 profile 临时启用 `agent-teams` 实测、父预算向子 Agent 传播验证。
- 2026-12-15（续）：`coding` 意图规则补充 `路线图`、`roadmap`、`执行计划` 并加单测，避免“按 roadmap 计划执行”被误判为纯 `plan`；新增父子 Agent 预算隔离集成测试；全部 49 项测试通过。待办仍为：`run_code` 内层预算/审计实测（PTC 会话）、隔离 profile 临时启用 `agent-teams` 实测并还原、父子预算真实环境确认。热重载待在 `dsh`/插件意图消息中执行。
- 2026-12-15（阻塞项）：`@nanmicoder/dsh-agent-teams` bundle 当前 installed=true、enabled=false（profile 全局禁用），需在隔离 profile 或备份后启用并配合 `multi_agent` 意图实测后还原；`run_code` 内层预算/审计需在 PTC 会话执行探针；当前标准预设会话已锁定，无法切换。
- 2026-12-15（续）：PTC 会话预算/审计探针通过——`run_code` 内层 `tools.read` 65 次仅成功 59 次，第 60 次被 `调用次数超预算（61/60）` 拒绝，确认内层调用计入预算；审计存储中该会话内层调用为 `tool_call` allow 59/deny 6、`tool_result` success 59/error 6（首次 deny 为 `:ptc:60`，`budget_remaining.calls=0`，result 带 `nested:true`），确认内层调用已审计。剩余待办：`agent-teams` bundle 禁用下的实机验证、父子预算实机确认。
- 2026-12-15（续）：父子预算实机确认通过——审计记录显示父调用 `subagent` 仅计父预算 1 次（58→57），子 Agent 独立会话从 60/60000 起算并独立消耗（60→59→58），父 Agent 并行消耗自身预算；预算按 Agent 隔离。剩余待办：`agent-teams` 实机验证（bundle 禁用，需受控启用与还原）。

- 2026-12-15（Phase 8 完成）：`agent_teams` 实机验证通过并还原——临时启用 bundle 与 `include:agent-teams`，`agent_teams_status` 放行执行，`agent_teams_create(approval=required)` 被宿主拒绝、未创建团队；禁用插件与 bundle 后条目总数回到 243、profile 配置保持原样、`include:tools-access` 仍为 active。进入 Phase 9（冲突检测与多门禁共存）。
- 2026-12-15（Phase 9 开发完成，待重载）：新增 `lib/compat.js`（基于包名特征与只读 config 服务的同类门禁检测）、`compat: off|warn|merge` 配置（默认 warn，merge 仅显式接受共存）、启动告警/审计事件；`docs/compat-matrix.md` 记录冲突矩阵与共存规则；`tests/compat.test.js` 与多门禁 restriction 叠加集成测试通过，当前 54 项测试全部通过。待重载后在真实环境确认启动无告警/无误报。

- 2026-12-15（Phase 10 开发完成，待重载）：新增 `lib/config.js`（配置规范化、可操作校验、按意图标签选择 `scenarios`、场景预算/审批/策略合并）与 `lib/ops.js`（`dryRun` 干跑、`statusSnapshot` 只读状态）；`index.js` 启动校验配置并在新轮应用场景覆盖；新增 `tests/config.test.js`、`tests/ops.test.js` 与干跑/真实 pre-execute 一致性、场景预算集成测试；文档见 `docs/operations.md`；当前 10 个测试文件、63 项测试全部通过。

- 2026-12-15（Phase 11 进行中）：完成动态/MCP/第三方工具发现与登记辅助（`lib/discovery.js`、未登记工具拒绝提示、`discovery` 审计）与可选增强后端接口（`lib/backends.js`，默认关闭、仅能收紧 deny/ask、失败回退、可灰度回滚）；新增 `tests/discovery.test.js`、`tests/backends.test.js` 与增强后端集成测试，当前 12 个测试文件、69 项测试全部通过。待办：元工具网关（需真实工具注册与 token 对比）。
- 2026-12-15（Phase 11 网关暂缓）：经核实，`ctx.tools.execute` 的门具查找受 `restrict` 后的 scope 可见集约束，被隐藏的底层工具无法经原管线转发，且当前无公开稳定的元工具转发/隐藏但可调用契约；强行实现会绕过 restrict/其他门禁/审批，违背“权限语义等价”。决定暂缓元工具网关，待上游原生 meta-tool 能力或公开 ToolBatch 契约后再评估（详细说明单一来源见 `docs/DETAIL.md`「已知限制」）。
- 2026-12-15（Phase 10A–12 增量实施）：完成会话能力集与统一上下文、`resolveVisibleTools` 统一交集、fail-closed 与双边预算闸、guard 能力校验与 proposal 审批层、审计字段与规则健康度；新增 `tests/capability-proposal.test.js`，当前 13 个测试文件、80 项测试全绿；`scripts/measure-restrict.mjs` 测得 8 轮会话 restrict 初始 1 次/额外 2 次；升级检查清单与元工具网关暂缓文档已更新。待用户在 GUI 重载后完成 Phase 9/10 实机确认。
- 2026-12-16：增量补强：`checkCapabilityGuard` 抽为 `lib/capability.js` 纯函数（enforce 拒绝 / warn 告警放行，`index.js` guard 调用点保留并注明当前流程数学不可达的防御性冗余）；`RULE_HEALTH_META` 导出并新增 18 条规则表驱动正反例测试（18 条为 1 个表驱动测试内的参数化断言/数据行，非 18 个测试项；80→85 为 5 个独立测试项，含 45 处 assert 调用点）；新增意图多标签合并与显式 override 正反例测试；新增 `docs/e2e-matrix.md`（standard/PTC/minimal × 简单问答/编码/自动化/多 Agent/子会话），当时 13 个测试文件、85 项测试全绿。
- 2026-12-16 P1：`docs/e2e-matrix.md` 标记 **blocked-by-hot-reload** 与 `restrict` 频率 **simulated-only / open**（0.25 次/轮为额外触发均值，总触发 3/8=0.375 次/轮）；`docs/development.md` 记录 80→85 测试口径与新增断言数；新增 4 项契约测试（能力集会话化、统一上下文同源、proposal 不绕过 guard、LLM 兜底异常 fail-closed），当前 13 个测试文件、89 项测试全绿（单测/集成层）。元工具网关暂缓已确认写入已知限制与升级检查清单。
- 2026-12-16 P2 设计先行：新增 `docs/intent-structured-design.md`（意图解析结构化 12 条缺口设计、正反例用例、fail-closed 不变量与实施顺序），仅设计与用例，行为实现待 Phase 9/10 实机闭环后合入；Step 7 十条 P2 保持 open，但当前仓库缺少其原始定义（4 处引用为悬空引用；待提供原始清单或授权按 §3 重建并标注“重建，非原始”）。

## 5.2 意图与能力缺口盘点（2026-12-16，12 条状态与代码一一对应）

> 状态标记：`完成` = 已实现且有回归测试；`部分` = 已有基础路径但未覆盖完整语义；`缺失` = 无实现；`独立安全项` = 不并入意图 P2，优先单列。2026-12-18 第三轮更新：**①②③④⑤⑥⑧⑨⑩⑪ 均为 `完成`**，**⑫ 也升为 `完成`**（干跑现有 `options.llmTags` 快照、`options.simulateCalls` 额度序列模拟、`predictLlmFallback` 兜底判定，与真实路径的剩余差异仅"不自动调 LLM"这一**刻意设计**）。⑦ `完成`。证据见 `tests/scenario-priority.test.js`、`tests/injection-isolation.test.js`、`tests/paramguard-lookalike.test.js`、`tests/ops-llm-snapshot.test.js`、`tests/ops-llm-predict.test.js`、`tests/ops-budget-simulation.test.js`、`tests/referential-inherit.test.js`、`tests/signal-persistence.test.js` 及第一轮 4 个文件。历史进度见 §5.1，不被本表推翻。

| # | 缺口 | 状态 | 现状与代码依据 | 依赖 / 备注 |
|---|---|---|---|---|
| ① | 否定/条件 | 完成 | `lib/intent.js` 的 `NEGATION_RE`（`别人/别的` 前瞻排除、`没有` 仅保留「没有必要/没有需要」）、`HEDGE_RE`（礼貌性假设不构成条件）、`sentenceBounds` + `matchModifiers`（跨分句假设条件生效且假设内「已…」不算满足）；回归 `tests/intent-negation-condition.test.js`、`tests/intent-structured.test.js:19/26/33` | 仍为启发式；**不识别后置否定**（「这段代码不要改」），该局限已固化成断言 |
| ② | 并集语义补全 | 完成 | 场景冲突裁决落 `lib/config.js`：`resolveScenario` 按规则 `priority` 降序（`sortTagsByPriority`），并支持 `scenarioConflict: 'strictest'` 逐维度取更严格档（预算取 min、审批 deny>ask、策略并集）；回归 `tests/scenario-priority.test.js` | 依赖 ①③；默认 `priority` 模式保持向后兼容 |
| ③ | 优先级链形式化 | 完成 | 新增 `TAG_PRIORITY` / `highestPriority` / `sortTagsByPriority`；**修复真实缺陷**：旧 `resolveScenario` 按 `INTENT_TAGS` 词表顺序取首个命中，导致 `multi_agent`(75) 被 `coding`(70) 压过、更严格场景被跳过；回归 `tests/scenario-priority.test.js` | 依赖 ②；与能力升级、proposal 风险档位联动 |
| ④ | 置信度分级 | 完成 | `parseIntentDetailed` 输出 `confidence`；`effectiveIntentTags` 排除低置信度/被否定/条件未满足；`index.js` 的 `safeParseIntent` 与 `dryRun` 同源取用，低置信度 `general_task` 不再进入真实路径（回归 `tests/wiring.test.js`「④ 低置信度真实路径」） | 修复了干跑与真实路径的能力集分歧 |
| ⑤ | 提示注入隔离 | 完成 | `stripSystemReminders` 现剥离 `system-reminder`、围栏代码块（```/~~~，含未闭合与缩进）、`<quote>/<blockquote>/<pasted_*>/<attachment>/<data>/<tool_result>` 与 `>` 引用行；**实测修复了真实漏洞**：围栏内「强制启用 agent_teams」此前会触发逃生口（`escape=true`）。刻意**不剥离行内代码**（`` `npm test` `` 是用户表达真实命令的常见方式）；回归 `tests/injection-isolation.test.js` | 依赖 ①；无标签裸引用（纯引号包裹）仍视为用户文本 |
| ⑥ | 跨轮指代识别 | 完成 | `isFollowUp` 支持“继续/同上”等短跟随，`isReferentialFollowUp` 识别“那个/刚才/上面/之前”。**修复真实缺陷**：旧实现无条件继承紧邻上一轮，实测「coding → 闲聊 → 把刚才的结果整理一下」会让指代轮继承 `simple_qa`、丢掉 `coding`，导致为 `coding` 配置的场景预算/审批失效；现新增 `state.recentTurnTags` 历史（上限 8 条）+ `pickReferentTags`，指代轮挑选"最近一轮含具体标签"的标签继承，历史里只有泛化标签时退回上一轮（不猜测）。回归 `tests/referential-inherit.test.js`、`tests/wiring.test.js` | 仍**不解析指代的具体对象**（"那个"指向哪个方案靠模型理解）——这需要语义理解，超出正则边界；继承只升不降 |
| ⑦ | 子 Agent 意图隔离 | 完成 | 子会话独立解析自身任务意图；根会话能力不自动继承给子 Agent（`tests/capability-proposal.test.js:329` 断言子 Agent 默认不放行 `agent_teams`）；父子预算隔离（`tests/integration.test.js:456`） | 2026-12-16 验证；不继承父高风险能力 |
| ⑧ | 参数级校验 | 完成（独立安全项） | `lib/paramguard.js` 已接线到 `tools/pre-execute` 且先于审批与预算：危险字段名、不可校验结构（函数/symbol/深度>12）、路径穿越（原文/百分号/双重编码/空字节/**Unicode 同形字**）、shell 工具命令黑名单（含全角命令名）；`enabled:false` 可整体关闭；拒绝理由与审计只记规则 id 与字段名。回归 `tests/paramguard.test.js`、`tests/paramguard-lookalike.test.js`、`tests/wiring.test.js` | 黑名单式规则；**不覆盖符号链接**（需读文件系统，超出参数校验边界）；escape 不可绕过 |
| ⑨ | 连续信号累积升级 | 完成 | `applyUpgradeSignals` 跨轮计数 + 阈值（默认 2）+ 显式请求豁免 + 同轮只计一次 + 信号中断清零；`pending_signals` 落 `intent` 审计（回归 `tests/wiring.test.js`）。**跨进程清零是刻意的 fail-closed 设计**：清零只会让升级更难，持久化反而允许预置 streak 绕过阈值（回归 `tests/signal-persistence.test.js`） | 计数为会话内存态，**按设计不持久化** |
| ⑩ | 入口四档默认能力集 | 完成 | `ENTRY_PROFILES` 含 cli/web/api/cron；能力集四档统一 `simple_qa`（按设计不得默认含 `shell`/`agent_teams`），**行为差异落在 `approvalMode`**：cli/web 为 `ask`，api/cron 无交互用户默认 `deny`；`index.js` 的 `ensureState` 改用 `config.entry`，`config.approvalMode` 显式配置优先（回归 `tests/wiring.test.js`） | 依赖 ⑨；入口档不得默认含 `shell`/`agent_teams` |
| ⑪ | 标签版本化 | 完成 | `INTENT_VERSION='intent-v2'`、`INTENT_VERSION_MAP` 提供 `intent-v1` 别名迁移；未知版本在 `normalizeTags`/`parseIntentDetailed`/`parseLlmTags`/`normalizeConfig` 各自 fail-closed 或回退，`validateConfig` 报错；版本字段进入 `dryRun` 与审计（回归 `tests/intent-version.test.js`） | 仅一档迁移；新增版本需补映射与用例 |
| ⑫ | 干跑与真实解析同源 | 完成 | `dryRun` 与真实 `pre-execute` 共用 `parseIntentDetailed` / `effectiveIntentTags` / `computeTurnContext` / `resolveVisibleTools`；低置信度路径逐工具比对一致（`tests/wiring.test.js`）。三项补齐：① **`options.llmTags` 快照建模**——传入"LLM 会返回什么"，干跑按真实规则合并（高风险标签过滤、仅泛化标签时合并），输出 `llmModeled` / `intent.llmTags`（`tests/ops-llm-snapshot.test.js`）；② **`predictLlmFallback`**——判定"真实路径此刻会不会走 LLM 兜底"（泛化标签 + 文本长度 + 逃生口 + 开关四项，与 pre-step 条件一致），供调用方决定传什么快照（`tests/ops-llm-predict.test.js`）；③ **`options.simulateCalls` 额度序列模拟**——用配额副本跑 consume 序列，回答"连续调用第几次会被拒"，不污染入参（`tests/ops-budget-simulation.test.js`）。**唯一剩余差异是"不自动调 LLM"**，这是刻意的：干跑必须保持纯函数、无副作用、不计费 | 差异为设计取舍而非缺口；如需真实 LLM 结果，先用 `predictLlmFallback` 判定再用 `llmTags` 注入 |

- 已知防御性冗余（保留）：`capabilityGuard: 'warn'` 分支在当前流程中数学不可达——`allowedTools` 与 `capabilitySet` 同源计算（`resolveVisibleTools` 取交集），`normalizeTags` 只删不增，`explicitGrant` 同时满足 allow 与能力校验；保留 `warn` 仅作 DSH 上游变更防御与灰度回滚开关，已由 `checkCapabilityGuard` 纯函数单测（`tests/capability-proposal.test.js:405`）覆盖 enforce/warn 行为。
- 2026-12-18 运行前代码审查（22 个改动文件，发现 6 个问题全部修复 + 4 个防假修变异体）：**① 安全（fail-open）**`sentenceBounds` 把 `；`/`;` 当句界，实测 `如果测试失败；运行 shell 命令` 的条件词落在上一句、shell 被无条件授予 → 句界改为只按 `\n。！!？?`，逗号/分号仅用于分句级 `clauseBounds`。**② 安全**`strictest` 模式下 `capabilities`/`allowTools` 取并集反而放宽（与"更严格"矛盾）→ 新增 `intersectLists` 改取交集，交集为空时 fail-closed 为空集。**③**`e2e-auto.mjs` 的 `result?.kind ?? 'allow'` 会把 null/异常静默成 allow（E2E 假绿）→ 改 `'(no-return)'` + 新增「决策完整性」断言。**④**`PATH_TRAVERSAL_RE` 的 `\\u0000` 是四个字符不是空字节（误导性死代码）→ 移除，空字节仍由 `includes('\0')` 判。**⑤**`HYPOTHETICAL_RE`/`CONDITIONAL_RE` 完全重复 → 合并。**⑥**`live-check.mjs` 字典序比较文件名 → 改数值比较。**已排除的误报**：`pickReferentTags` 自引用（去重生效，实测正确）、同轮重复记录（实测无污染）。**防假修**：新增 4 个变异体把每处修复改回缺陷形态，全部 KILLED；为此给 `mutate-e2e.mjs` 加 `runner` 字段（默认 E2E，可指定 unit）——否则只被单测覆盖的修复点等于没验证。基线：单测 212→221（新增 `tests/review-regressions.test.js` 10 项）、E2E 断言 198→213、变异体 24→28（33 KILLED / 0 SURVIVED / 3 EQUIVALENT / 1 SABOTAGE-PASS）。
- 2026-12-18 往复式代码审查（9 轮，发现 13 个问题全部修复 + 13 个防假修变异体）：每轮"找问题 → 修复 → 加测试 → 加变异体 → 复验"直到无新问题。**安全级 3 个**：① `sentenceBounds` 把 `；`/`;` 当句界导致条件失效（`如果测试失败；运行 shell` → shell 被无条件授予，fail-open）→ 只按强句末标点切句；② `strictest` 模式下 `capabilities`/`allowTools` 取并集反而放宽 → 取交集且空集时 fail-closed；③ **`parseIntentDetailed` 是 O(n²)**（每次命中都线性扫描边界），10 万字符需 7.4 秒，粘贴长文档即可拖住 `pre-step` → 预计算边界表 + 二分查找 + 8000 字符截断（保留首尾、中间用 `。` 连接，用换行会让首尾拼成同句导致条件失效），**7442ms → 42ms**。**中等级 7 个**：`intersectLists`/`list()` 不去重、`effectiveForIntent` 不暴露 `sources`、`simulateCalls` 非法值返回 `[]` 而非 `null`（含 `Number(true)===1` 粗转）、`simulateCalls` 无上限、`statusSnapshot(null)` 抛异常、`normalizeConfig` 不夹紧负数 `llmMinLength`（会让 LLM 兜底恒触发，且 `Number(null)===0` 的坑）、`discoverUnknownTools` 漏传 registry 抛异常。**轻微 3 个**：`?? 'allow'` 掩盖异常、`\\u0000` 死代码、重复常量。**已排除的误报**：`pickReferentTags` 自引用、同轮重复记录、条件与动作相距 8000 字符（属两个独立句，放行正确）。**防假修**：13 个变异体把修复改回缺陷形态，全部 KILLED；给 `mutate-e2e.mjs` 加 `runner` 字段（默认 E2E，可指定 unit）。基线：单测 212→**243**（32 文件）、E2E 断言 198→**213**、变异体 24→**37**。
- 2026-12-18 实机验证降本（方案 B）：新增 `scripts/probes/live-check.mjs` 两阶段探针，把实机验证从"15 格逐格人工核对（约 90 万 token）"缩小为"**1 轮 + 自动判定**（约 6 万 token）"。依据：15 格的插件判定逻辑已被 `e2e-auto.mjs`（213 项断言）+ `mutate-e2e.mjs`（20 个变异体全部杀死）覆盖，实机唯一未证明的只有三条——宿主加载了插件（`restrict` 事件）、`agent/pre-step` 被调用（`intent/route` + `intent_tags`）、`tools/pre-execute` 被调用（`tool_call`）。用法：`npm run live:baseline` → GUI 发 1 条消息 → `npm run live:verify`，退出码 `0/1/2/3`（3 = 还没发消息）。另含两项防护：审计不含参数类键名、`seq` 单调递增（R1）。**判定逻辑有效性已验证**（`tests/live-check.test.js` 8 项：完整→PASS、缺 restrict/intent/tool_call 各自 FAIL、泄漏 args→FAIL、seq 乱序→FAIL、空输入不崩、route 取最新）。**真实成本实测**（`usage-stats/ledger.json` 19 条真实记录）：每轮输入 ~4,200 / 缓存读 ~58,000（90%+）/ 输出 ~500；`deepseek-flash` 当前定价 `0/0/0`，实际花费 ≈ 0。**写脚本踩的坑**：① `sort()` 后再判 seq 单调 = 永远单调，必须按到达顺序判；② 脚本被 import 时不能执行 CLI（否则 `process.exit(2)` 带崩测试进程），加 `IS_MAIN` 判断。**边界**：这一步证明"宿主→插件链路通了"，不证明"模型在每个场景下都会做出预期调用"——后者本质需要真实模型行为。
- 2026-12-18 E2E 矩阵自动化 + 变异测试（插件判定层，无需人工）：新增 `scripts/probes/e2e-auto.mjs`——**断言版**驱动器，import 真实 `apply()` + mock 宿主，走 `agent/created → inbox/inserted → pre-step → tools/pre-execute → guard` 全链路，把 `docs/e2e-matrix.md` §1–§4 的 15 格（5 场景 × 3 预设）预期写成 **213 项断言**，PASS 退出码 0 / FAIL 退出码 1。**新增 `scripts/probes/mutate-e2e.mjs` 变异测试**：24 个变异体（20 缺陷 + 3 等价 + 1 sabotage），每个在独立临时副本上改坏代码再跑断言，结果 **KILLED 20 / SURVIVED 0 / EQUIVALENT 3 / SABOTAGE-PASS 1**，证明断言网确实在约束行为。**变异测试发现并修复 3 个真盲区**：① 审计脱敏是弱断言（插件本就不传 args，删掉 `SENSITIVE_KEYS` 过滤仍全绿）→ 补直接调 `sanitizeAuditEntry` 的嵌套断言；② 参数级校验完全没有 E2E 断言 → 补断言 11（路径穿越/同形字/危险键/正常放行/`enabled:false`）；③ 无防误删保护 → 补断言 12（总数精确等于 198；先写 `>=197` 是错的，实测删一条后 197 仍满足）。另有 2 个存活是变异写法无效（规则多分支只改第一个），已改成整条正则替换；3 个是等价变异（`defaultAction` 走不到 / `autoApprove` 默认 false / `previousIntentTags` 已覆盖），逐条论证后标记 `equivalent`。接入 `package.json`：`test:e2e` / `test:mutate` / `test:all`。**边界**：自动化的是"插件判定逻辑"，不是"宿主已加载插件"或"模型会真的调某工具"——后者仍需 GUI 重载 + 真实模型，`docs/e2e-matrix.md` §6.2 已把阻塞范围从"整个矩阵"缩小为"仅模型调用一项"。
- 2026-12-18 Phase 12 E2E 矩阵：已编写 `docs/e2e-matrix.md`（standard/PTC/minimal × 简单问答/编码/自动化/多 Agent/子会话）。**实机链路已解除阻塞**（2026-12-18T14:33Z `live-check.mjs` PASS：restrict 1 条 / intent-route 34 条 / tool_call 36 条，真实 `allowed_tools=33` 与 `e2e-auto.mjs` 的 `S_coding=33` 完全一致）；`restrict` 频率仍为 **measured-thin-sample / open**（样本 7 轮 / 2 会话）。剩余未覆盖仅"模型选择调用哪个工具"这一模型行为层。
- 2026-12-18 第三轮：⑥⑫ 收口（27 文件/204 项全绿）：
  - **⑥ 真缺陷修复**：旧实现无条件继承**紧邻上一轮**。实测「coding → 闲聊 → 把刚才的结果整理一下」会让指代轮继承 `simple_qa`、丢掉 `coding`，而 `intentTags` 决定场景预算与审批模式——丢掉后为 `coding` 配的 budget/approvalMode 全部失效。新增 `state.recentTurnTags`（上限 8 条）+ `pickReferentTags`：指代轮从历史里挑"最近一轮含具体标签"的标签继承，历史里只有泛化标签时退回上一轮（不猜测）。`inserted` 与 `pre-step` 三处 follow-up 分支统一改用该函数。回归 `tests/referential-inherit.test.js`（6 项）。
  - **⑫ 三项补齐**：① `options.llmTags` 快照建模（上轮已加）；② **新增 `predictLlmFallback`**——判定"真实路径此刻会不会走 LLM 兜底"，条件与 pre-step 完全一致（泛化标签 / 文本长度 ≥ llmMinLength / 未触发逃生口 / llmFallback 开启），返回 `wouldCall` + `reason`，供调用方决定传什么快照，并从 `index.js` 导出；③ **新增 `options.simulateCalls`**——用配额**副本**跑 consume 序列，回答"连续调用第几次会被拒"，支持数字（重复同一工具）与工具名数组（按序调用），不污染入参、不修改真实配额。
  - **⑫ 剩余差异只有"不自动调 LLM"**，这是刻意的设计取舍：干跑必须保持纯函数/无副作用/不计费。因此状态从 `部分` 升为 `完成`，并在文档中明确写清该差异是设计而非缺口。
  - **⑥ 剩余限制**：仍不解析指代的具体对象（"那个"指向哪个方案靠模型理解），需要语义理解，超出正则边界。
- 2026-12-18 第二轮：②③⑤⑧⑨⑫ 遗留项处理（24 文件/186 项全绿）：
  - **③ 真 bug 修复**：`resolveScenario` 按 `INTENT_TAGS` 词表顺序取首个命中场景，导致「修复 bug 并开多个 agent 团队」选中 `coding`（priority 70 / budget 50 / ask）而非 `multi_agent`（priority 75 / budget 5 / deny），**更严格的场景被跳过**。新增 `TAG_PRIORITY`/`highestPriority`/`sortTagsByPriority`，场景按 priority 降序选择。回归 `tests/scenario-priority.test.js`。
  - **② 冲突裁决**：新增 `scenarioConflict: 'priority' | 'strictest'`（默认 `priority` 保持向后兼容）；`strictest` 逐维度取更严格档——预算取 min、审批 `deny > ask`、策略 deny 列表取并集。回归同上。
  - **⑤ 真实注入面修复**：实测围栏代码块内的「强制启用 agent_teams」**会触发逃生口**（`escape=true`），`<blockquote>` 也未在剥离名单。已剥离 ```/~~~ 围栏（含未闭合与缩进）、`<blockquote>`；**刻意不剥离行内代码**（`` `npm test` `` 是用户表达真实命令的常见方式，剥离会让「运行 `npm test`」丢失 shell 意图）。回归 `tests/injection-isolation.test.js`。
  - **⑧ Unicode 同形字**：`．．／etc`（全角）、`‥／etc`（两点引导符）、`．.／etc`（混写）、`..∕etc`（U+2215）此前全部绕过。新增 `normalizeLookalikes`（NFKC + NFKC 不处理的分隔符补充），路径与命令都先归一化再判；正常中文/全角文件名不误杀。回归 `tests/paramguard-lookalike.test.js`。
  - **⑨ 反驳"应持久化"**：探测证明跨进程清零是 **fail-closed 的正确方向**——清零只会让升级更难（阈值 3 时攒 2 轮，重启后不升级；继承则升级）。反过来若持久化 streak，能写存储者预置 `streak=1` 即可用 1 轮凑够阈值 2，属 fail-open 攻击面。故**刻意不持久化**，并把该判断固化成回归 `tests/signal-persistence.test.js`。
  - **⑫ 干跑 LLM 快照**：新增 `options.llmTags`——调用方传入"LLM 会返回什么"，干跑按真实规则合并（仅泛化标签时合并、高风险标签过滤），输出 `llmModeled` 与 `intent.llmTags`；干跑本身仍不调 LLM（保持纯函数/无副作用/不计费）。回归 `tests/ops-llm-snapshot.test.js`。
  - **仍为部分**：⑥ 不解析指代的具体对象；⑫ 不自动调 LLM、不模拟已消耗额度（需传 `options.quota`）。
- 2026-12-18 缺口 ①④⑧⑨⑩⑪ 落地（单测/集成层，19 文件/163 项全绿；红→绿逐项补测试）：**④ 真实路径分歧修复**（`index.js` 的 `safeParseIntent` 改用 `effectiveIntentTags`，与 `dryRun` 同源，长文本 `general_task` low 不再进入真实可见集，`write/edit/apply_patch/str_replace_editor` 保持 deny）；**⑩ 入口档真正生效**（`ensureState` 改用 `config.entry`，`ENTRY_PROFILES` 增 `approvalMode`：cli/web `ask`、api/cron `deny`，`config.approvalMode` 显式配置优先）；**⑧ 参数校验两处真实漏洞**（形似 JSON 解析失败改为 `uninspectable-arguments` fail-closed；`..%2f`/`%2e%2e%2f`/双重编码改由 `decodePathEscapes` 先解码再判穿越）；**① 否定/条件误判**（`别人/别的` 前瞻排除、`没有` 只保留「没有必要/没有需要」固定否定搭配、`HEDGE_RE` 礼貌性假设、`sentenceBounds` 让跨分句假设条件生效且假设内「已…」不算满足）；**⑥ 指代识别**（`isReferentialFollowUp` 单测 + 接线继承验证）；**⑨ 信号累积接线验证**（跨轮阈值、显式豁免、同轮只计一次、中断清零、`pending_signals` 审计）；**⑪ 版本迁移边界**（v1 别名、未知版本四入口 fail-closed、版本字段进入审计）。新增 5 个测试文件（`intent-negation-condition`、`paramguard`、`wiring`、`intent-version` 与既有 `intent-structured` 扩充），测试基线 114 → **163**。**诚实边界**：⑧ 仍是黑名单式规则，不覆盖语义等价变形；⑨ 计数只在会话内存态；① 不识别后置否定（「这段代码不要改」），该局限已固化成断言；②③⑤⑥⑫ 仍按部分口径。
- 2026-12-16 批 1–3 增量修复（单测/集成层，14 文件/112 项全绿；红→绿逐项补测试）：② parallel 能力下 proposal 不误拒（`requiredCapabilities` 任一命中）；⑩ `defaultAction` 对非基础工具生效、内置 `read/glob/grep/ask_user_question` 保留 `baseAllow` 兜底；⑪ LLM 标签不计规则命中；③ LLM 超预算不升级且异常 path 计费，LLM token 计入 sessionBudget；⑥ 预算 ask 预留经 DSH `tools/result` 的 `ApprovalError` 回调回滚（已核实 DSH 会触发该事件）；①b 可见工具预算感知（usedCalls/usedTokens + sessionQuota）；④ 高风险（risk=high 且非 `run_code` 豁免）也生成 proposal；⑤ escape 跳过能力校验、配置放行仍受 capabilitySet 约束；⑦ 无 state fallback fail-closed；⑧ restrict 失败清空 allowedTools；⑨ `/tools-access status` 运行时状态入口；①a 干跑限制写入 operations，⑫ 降为部分。Step 7 十条 P2 仍缺原始定义（悬空引用）。
- 2026-12-16 P1 覆盖矩阵：新增 `docs/coverage-matrix.md`，把契约测试（`tests/capability-proposal.test.js:435/476/518/558`）、机制支撑测试与 E2E 单元格逐项映射；契约能力维度 — guard 能力、能力集会话化、proposal、统一上下文与 fail-closed — 单独列证据，确认分层互补非重复；显式 open 为缺口 ①③④⑤⑥⑪ P2 行为、⑧ 参数级独立安全项、⑨⑩ 部分实现，以及实机 E2E/Phase 9/10 重载与 restrict 频率。
- 2026-12-16 P0 重载窗口阻塞：当时 desktop profile 的 `@local/dsh-tools-access` **未出现在** `dsh.profile.bundles` 列表中（该 profile 无 `enabled` 字段，是否参与合成只由 `bundles` 列表决定），需先加入 `bundles` 并 GUI 重载后才能进行 Step 6（Phase 9 `compat` 启动告警/误报、Phase 10 `dryRun`/真实 `pre-execute` 一致性、E2E 矩阵实机项）；Blocked 状态不跳过。2026-12-16 09:31 已把该 bundle 写入 `bundles`（备份与回滚见 `docs/development.md` §6.1），配置侧变更完成，但**未重载、无实机证据**，上述验收项状态不变。
- 2026-12-16 R1 修复与证据冻结（状态标记未动）：① **证据冻结**——审计域全量复制到 `docs/evidence/2026-12-16/audit-frozen/`（1618 条 / 2.54 MB）并生成 SHA-256 manifest（自身 SHA-256 `D7C25C7A…00EE20`，逐条校验 1618/1618，mismatch 0）；宿主插件操作日志首次定位并归档（`D:\DSHData\electron-userdata\dsh-desktop\plugin-operations\operations.jsonl`）。② **R1 代码层修复**——`lib/audit.js` 的 `record()` 把 `seq` 分配从同步阶段移入 `open()` 之后的串行链内，消除"`void open()` 后立即 `record()` 抢跑导致 `seq` 从 1 起算并覆盖历史"的竞态；新增 `tests/audit-seq-race.test.js` 4 项回归（历史不覆盖、并发不重号、重启单调续写、内存模式），测试基线 **13 文件/89 项 → 14 文件/94 项**，全绿；原缺陷探针在修复后如预期失败（`seq=[6,7]`、历史完好）反向佐证修复生效。**实机未验**：仍需 GUI 重载后确认"seq 大于既有最大 key 且目录文件数增加、历史文件未变"。~~实机未验~~ → **已于同日实机验证通过，见下条**。③ **R2 责任与定性**——09:31:03 那次激活**由本 Agent 在 09:31:00 编辑 profile `package.json`（把 `@local/dsh-tools-access` 加入 `dsh.profile.bundles`）直接引起**，因果链闭合（改动前等价副本 dump 命中 0、改动后命中 1）。宿主侧技术路径（文件监听/loader diff/HMR）仍未定位，**不写"热重载已可用"**。另据 09:45:40 样本可推断触发条件是**合成结果变化（`bundles` 变更）**而非单纯文件 mtime 变化（`dsh-prompt` 仅在 `dependencies`，其移除重写文件但未触发重新应用），仅 2 个样本，属推断非结论。④ **新增风险 R5**——09:45:40 宿主移除 `dsh-prompt` 重写了 profile `package.json`（1033→1005 B，SHA 变 `B54CFC6E…`），§6.1 记录的"变更后校验和"已过期，引用前须现场重算。⑤ `docs/e2e-matrix.md` 增加 `blocked-by-audit-seq-race` 前置与解除条件。Phase 9/10、E2E、restrict 频率状态一律保持 open/blocked/simulated-only。
- 2026-12-16 意图用例评审：`docs/intent-structured-design.md` §6 记录 12 条缺口用例评审通过、行为实现待 Step 6 闭环后按 P2 推进；未改动现有意图解析行为。
- 2026-12-16 restrict 频率实测（状态标记未升级）：新增 `scripts/probes/measure-restrict-audit.mjs`，直接读真实审计数据统计（空目录时输出 `status:"no-data"` 并退出码 3，不编造数字）。**仅当前版本**（含 `capability_set` 字段的记录）2026-12-16 17:2x 快照（分类依据已由 `reason` 改为 deny 集合差异）：7 轮 / 2 会话，`restrict` **26** 次 = 冷启动 2 + 重载重复 `initial` 18 + 额外触发 6（`inbox` 3 + `tools-change` 3）+ **多余触发 0**；额外触发均值 **0.857 次/轮**，总触发均值 **3.714 次/轮**，冷启动 1.0 次/会话。**重要：总数、额外均值、`tools-change` 都会随宿主重启漂移**（本日 15:55 / 16:31 / 17:2x 三快照分别为 21 / 24 / 26 次），因此**不能**用总均值判断 restrict 是否过频。**稳定量只有**：冷启动 **2**、`inbox` 集合变化 **3**、多余触发 **0**、可测轮次 **7**、会话 **2**；业务引发开销约 **0.43 次/轮**（inbox 3 / 7 轮）。**关于 `seq=2069` 的更正**：早先写作"deny 集合与上一条完全相同 → 多余触发"，经逐项差集核对**该结论错误**——与 `seq=1725` 相比仅少 `sidebar_open` 一项（24→23），`allowed_tools` 两侧均 64 项不变，随后 `seq=2070` 的 deny 又回到 83 项并重新包含 `sidebar_open`，属未登记工具瞬时退出 universe 引起的合法 `tools-change` 重算。**含旧版本**（跨版本，仅供参考）：58 轮 / 11 会话，**75** 次，冷启动 11 / 重载重复 23 / 额外触发 41，均值 **0.707 / 1.293**；唯一一条"deny 逐项完全相同却仍 restrict"出现在旧版本 `seq=374`。旧的 8 轮模拟数据（0.25 / 0.375）**作废**。状态维持 **`measured-thin-sample` / open**（样本仅 7 轮，四桶不足以支撑"不会每轮打断 prefix cache"）。**样本代表性缺口**：这四个触发场景（`你好`/`修复 bug 并运行测试`/`创建定时任务并持续执行`/`用多个 Agent 并行处理这个任务`）在当前版本审计中记录数均为 0，restrict 统计不代表四类意图各升级一次的真实分布。证据：`docs/evidence/2026-12-16/restrict-frequency-*.json`、`restrict-measure-v2.md`、`p234-audit-inventory.md`。
- 2026-12-16 Step 6 部分执行（GUI 重启完成，详见 `docs/development.md` §6.6）：① **GUI 重启完成**——本 Agent 于 10:24:19 终止全部 DSH 进程并 10:24:28 重新启动，6 进程正常；重启前先抓审计基线（1618 文件 / maxKey 1618）。② **R1 实机验证通过**——用 `scripts/probes/audit-snapshot.mjs verify` 机械比对，`historyUnchanged / fileCountIncreased / noKeyRegression / maxKeyAdvanced / noOverwriteOfExisting` **五项全 true**，新记录 `seq=1619/1620` 正确续号（修复前会写成 `seq=1/2` 并覆盖历史），历史文件零改动。③ **Phase 10 一致性未验证充分**——三个回放脚本中前两版方法论错误（跨版本比较、escape 按整轮回填），已作废并记入文档；第三版只取同版本记录，结果 2/2 严格相等但**去重后仅 1 个场景**（均为同 session 的 `restrict/initial`），**不足以判定通过，保持 open**。④ **E2E 矩阵未执行**——每格需在 GUI 发消息触发模型实际调用，本 Agent 无法操作 GUI 输入框；审计前置已解除，可人工执行。⑤ **restrict 真实频率未测量**——同版本样本仅 1 个冷启动场景，四桶数据无法构成，保持 `simulated-only / open`。Phase 9/10、E2E、restrict 状态一律未升级。
- 2026-12-16 重载前预检发现两项实机事实（详见 `docs/development.md` §6.2、风险见 §6.3），**未改变任何验收状态**：① 审计存储在 `2026-12-16 09:31:03` 出现本插件的 `restrict/initial` 与 `discovery` 两条记录，调用链与"宿主对已存在 Agent 重新执行 `apply()`"一致；**该次激活由本 Agent 当日 09:31:00 编辑 profile `package.json` 的 `bundles` 直接引起（责任已确认，宿主内部技术路径未定位）**；该次激活**未**写出 `event:"compat"`，因 `config` 服务缺失时检测会静默返回空，**不能据此判定 Phase 9 通过**。② 同一目录存在审计 `seq` 竞态覆盖缺陷：新激活从 `seq=1` 重新编号并覆盖历史 `seq 1/2`（目录仍 1618 个文件、命名连续无缺口），已用探针 `scripts/probes/audit-seq-probe.test.js` 稳定复现（预置 5 条历史、`void open()` + 立即 `record()` ×2 → 覆盖为 seq 1/2，总 key 数仍 5）。~~该缺陷未修复~~ → **已于同日 P0-B 在代码层修复（见上一条 ②），实机未验**。原"重载后从 seq 1619 续写"判据永久失效，已改为按 `ts` 排序核查且仅作辅助。
- 2026-12-16 审批回滚字段路径排除（bug 排除项）：已安装内核 `app.asar` 的 `prepare` 在拒绝时写 `error: { message: denialReason, ...denialInfo === undefined ? {} : { info: denialInfo } }`，`approvalDenial` 的 `info` 为 `{ name: "ApprovalError", code }`；`index.js` 读的 `result.error.info.name` / `.code` 与之一致，**回滚条件不改**。例外：调用方已取消且审批为 cancelled 时内核改走 `toolAbortedBeforeDispatchResult()`，结果不带 `ApprovalError`，该竞态不回滚预留。
- 2026-12-16 Phase 9 正向命中真机验证（**判定通过：路径级**）：在 desktop `cordis.patch.yml` 末尾临时追加 `- id: tools-access` 覆盖块，把 `compat.packages` 置为 `["@local/dsh-tools-access"]`；宿主约 10 秒自行重新 apply（**未重启 DSH**），写出 `seq=2202`：`event:"compat"`、`decision:"warn"`、`mode:"warn"`、`source:"started-bundles"`、`conflicts:["@local/dsh-tools-access"]`，`reason` 含 `检测到同类门禁插件：@local/dsh-tools-access`。用备份字节级还原后写出 `seq=2205`：`decision:"ok"`、`conflicts:[]`。校验：`dsh.profile.bundles` 12 项原样、patch SHA 回到 `AE6A21AC…84A0EAC`、审计文件 2201→2207 且 `seq≤2201` 零改动、缺号 0。**未采到日志行**（DSH `logs` 目录为空，`logger.warn` 走 DevTools 控制台）。**限定**：命中项是显式写入的本插件自身包名，属**路径验证**；profile 内无真实第三方同类门禁（12 依赖 `isGatePackage` 全 false），共存场景未实测。详见 `docs/development.md` §6.6.8、`docs/compat-matrix.md` §1.4；证据 `docs/evidence/2026-12-16/phase9-positive-hit-20261216/`。
- 2026-12-16 离线规格核对（`deepseek` 子代理 + 本地复算，**非实机**）：核对 `docs/e2e-matrix.md` 的集合声明与代码实际输出。注册表 78（一致）、S_simple 4（一致）、S_coding 33（一致）、S_multi 34（一致）、**S_automation 27 只在纯 `automation` 单标签下成立**；矩阵触发消息「创建定时任务并持续执行」因「创建」额外命中 `file_ops`，真实标签 `["file_ops","automation"]`，allowed_tools 实为 **36**（多 9 项：`read_image`/`write`/`edit`/`apply_patch`/`str_replace_editor`/`document_convert`/`document_render`/`document_recalculate`/`load_workspace_dependencies`），minimal 窗口可见 7→**8**。已在 `docs/e2e-matrix.md` §1.1/§2/§3/§4 修正并加注。另发现 `allowedTools` 与 allow 决策数不同源（自动化 36 中有 3 个走 ask；多 Agent 34 中有 4 个走 ask），已补对照表。证据 `docs/evidence/2026-12-16/e2e-offline-spec-check.md`。
- 2026-12-16 R9 修复（`compat.packages` fail-open，红→绿）：`normalizeCompatConfig` 原先在传入 `packages` 时**完全替换**内置 `KNOWN_GATE_PACKAGES`，导致只写一个自定义包名时 `dsh-tool-gate`/`dsh-toolgate`/`dsh-tool-visibility`/`dsh-claw-gate`/`dsh-gov` 全部不再被检测，而审计仍写“检测已执行、未发现同类门禁”——结论与真实情况相反。离线实测（`startedBundles` 含 `dsh-tool-gate`）：默认配置报 `conflicts:["dsh-tool-gate"]`，自定义配置报 `conflicts:["@local/dsh-tools-access"]` 且**漏掉真实门禁**。已改为**内置名单与自定义项并集 + 去重**；新增测试 `R9：自定义 compat.packages 不得让内置门禁名单失效（fail-open 修复）`，先红（`内置同类门禁不得因自定义 packages 而漏检：dsh-tool-gate`）后绿。测试基线 **14 文件 / 112 项 → 14 文件 / 113 项**。详见 `docs/development.md` §6.6.9、`docs/compat-matrix.md` §1.5。**未覆盖**：真实第三方门禁共存场景（`isGatePackage` 对当前 12 个依赖全 false，已用宿主 Node 逐包复算）。
- 2026-12-16 宿主进程状态：DSH 已于 16:05 前后退出，`Get-Process` 与 `Win32_Process` 双查均为 **0 个进程**，审计最后写入停在 `seq=2208`。本轮未调用任何 kill/stop，非本 Agent 终止。后果：改 profile 触发自动重新应用这条路当前不可用；独立复验 agent 于 16:13 写入正向块后等待约 8 分钟无新增审计，原因即此，patch 已字节级还原（SHA `AE6A21AC…84A0EAC`）。§6.6.8 的结论基于 15:33 的真实记录（`seq=2202`/`2205`），仍然成立；复验需人工重启宿主后才能进行。详见 `docs/development.md` §6.6.10。
- 2026-12-16 进程内多场景一致性验证（`evidenceLevel: in-process`，**非 DSH 实机**）：新增 `scripts/probes/phase10-scenarios.mjs`，用真实插件代码 + mock 宿主跑 7 场景（`你好` / `修复 bug 并运行测试` / `创建定时任务并持续执行` / `用多个 Agent 并行处理这个任务` / `继续` / 研究类 / shell 类）× 78 工具 = **546 组逐工具比对**。**方法论纠正**：初版 `phase10-inproc.mjs` 与 `scene-e2e.mjs` 把本轮真实 `capabilitySet` 回填给 `dryRun`，得到 546/546 全对——真实路径 `index.js:302` 与 `lib/ops.js:26` 共用同一个 `computeTurnContext`，输入相同结果必然相同，属**循环论证**，该结论已作废；两个脚本已改为三口径（A 独立复算 / B 独立+标签 / C 状态回填仅对照），并在报告顶部标注旧结论不可引用。修正后 A/B 仍 546/546（因 6/7 场景是首轮、能力集可由消息单独推导，`divergent` 场景 0/7），**真实缺口在诊断口径 D：跟进轮漏传状态导致 30/78（38.46%）误判**，全部是"真实 allow/ask、预测 deny"，形态单侧保守（反向 0 条）。必验断言 4/4 通过（`你好`→`agent_teams` deny；多 Agent→ask；定时任务 allowedTools 36 vs 4；`继续` 后 capabilitySet 仍含 `multi_agent`），比对器自检通过且被 D 的 30 条 mismatch 反证非恒真。⇒ 可关闭「多意图场景下逐工具一致性」**子项**，但 Phase 10 **仍 open**（缺真实模型选型、真实预算序列、PTC `:ptc:N` 内层、宿主审批交互）。证据：`docs/evidence/2026-12-16/phase10-scenarios.md`、`phase10-inproc-consistency.md`。
- 2026-12-16 R10 修复（`dryRun` 缺跟进轮建模，红→绿）：真实路径 `index.js:616` 在 `isFollowUp(text) && previousTags.length > 0` 时沿用上一轮意图标签，`dryRun` 原先只调 `parseIntent`。后果分两层：① 不传 `capabilitySet` 时放行面塌回 4 个工具（78 个里 30 个判错）；② **即使传了 `capabilitySet`**，`effectiveForIntent(config, tags)` 仍按 `simple_qa` 选场景，`scenarios` 里为 `multi_agent` 配的 `budget`/`approvalMode` 不生效（实测 scenario=null、budget 60 而非 5、approval=ask 而非 deny）。已新增 `options.previousIntentTags`（未传则保持原行为、不猜测），返回值新增 `intentEngine`（`rule`/`explicit`/`follow_up`）。新增测试 `R10`，先红（`跟进轮必须沿用上一轮意图标签`）后绿，测试基线 **113 → 114**。**诚实边界**：修的是"场景覆盖不生效"这一层；决策层面的 30 条误判靠调用方传 `capabilitySet` 即可修正（实测两者决策差异 **0 条**），不要把这 30 条算在 R10 头上。详见 `docs/development.md` §6.6.3 与 `docs/operations.md` §3。
- 2026-12-16 审计只读盘点（`deepseek` 子代理 + 本地复跑，**非实机新轮次**）：当前版本（带 `capability_set`）588 条记录、**2 个 session / 7 个 (session,turn)**；当时 `restrict` 20 条。**该条中的 restrict 四桶数字已被后续 `restrict-measure-v2` 取代**：分类依据从 `reason` 改为 deny 集合差异后为 21 条 / 冷启动 2 / 重载重复 14 / 集合变化 5 / 多余触发 0（详见上一条与本文件最新记录）。**五个矩阵触发场景中四个（`你好`、`修复 bug 并运行测试`、`创建定时任务并持续执行`、`用多个 Agent 并行处理这个任务`）在当前版本审计中记录数为 0**，全量含旧版本同样为 0，只有 `继续` 有 144 条。⇒ restrict 四桶与 Phase 10 场景覆盖均**不足以判通过**，状态不升级。工具参数泄露字段（`args`/`arguments`/`input`）在 588 条与全量 2207 条中命中均为 **0**。证据 `docs/evidence/2026-12-16/p234-audit-inventory.md`。

## 6. 风险与回滚

- DSH 上游扩展点或内层调用事件变化；先以可观测行为为准，接口变化写入升级检查清单。
- 多门禁叠加可能过度裁剪或互相覆盖；默认 `warn`，`merge` 需显式开启并可回滚。
- 动态工具自动登记可能放宽攻击面；默认保守 deny，登记需显式。
- 配置复杂度上升影响易用性；优先提供校验与干跑而非更多选项。
