# dsh-tools-access 需求文档

> 工具门禁 / 按需暴露管理器。状态：需求规格（含运行中 DSH 扩展点核实 + 现有同类插件竞品对比后的修正）。
> 定位：**一体化收敛现有零散同类插件的能力 + 独有的「意图→能力标签→策略表」自动路由**。

## 1. 背景与问题

- 已安装插件默认启用，模型在简单问题上会自主调用高成本工具（如 `agent_teams` 拉起多个子 Agent），导致费用失控。
- 现有观测类插件只能事后监测，无法在调用前阻止；本插件定位为**调用前强制干预**。
- 门禁能力散落在多个插件里（dsh-tool-gate / dsh-toolgate / dsh-tool-visibility / dsh-claw-gate / dsh-gov），各自只做一部分，本插件把它们收敛为一体，并补上它们都缺的意图自动路由。

## 2. 竞品对比与选型定位

| 能力 | 现有零散同类插件 | dsh-tools-access 取舍 |
|---|---|---|
| 模型看不到重工具（请求前裁剪） | dsh-tool-gate、dsh-toolgate、dsh-tool-visibility 都做了 | 纳入（FR4） |
| 模型幻觉调用时兜底拒绝 | dsh-toolgate 的 `tools.guard()`、dsh-claw-gate 的 pre-execute | 纳入（FR5，guard + pre-execute 成对） |
| 按插件 / 分组管理 | @suntion/dsh-tool-gate 按插件、dsh-toolgate 按分组 | 纳入（FR11） |
| 审计日志 | dsh-claw-gate、dsh-gov | 纳入（FR8） |
| 预算 / token 配额 | dsh-gov、dsh-toolgate 有估算 | 纳入（FR7，次数 + token 估算双维度） |
| 规则优先的意图分类自动放行 | dsh-tool-gate 只有关键词规则 | **独有增强**（意图→能力标签→策略表自动路由，FR2+FR3） |
| 高风险工具强制用户审批 | dsh-claw-gate 走官方一次性审批 | 纳入（FR6） |

选型结论：不「适配现有插件做后端」，而是**在单一插件内收敛上述全部能力**，并在意图自动路由上做强（这是竞品都缺、需要自己补的部分）。

## 3. 目标

1. 根据用户实际需求解析意图。
2. 结合工具注册表元数据（成本、风险、适用场景、是否需审批、来源插件、分组），通过策略白名单动态裁剪本轮暴露给模型的工具列表。
3. 默认 deny：高成本工具不默认暴露。
4. 执行前兜底拦截：未授权、超预算、高风险调用 → 拒绝或要求确认。
5. 记录完整审计链路。

## 4. 非目标

- 不做花哨 UI 面板。
- 不做纯观测插件。
- 不重写各子插件功能。
- 不强制依赖、不捆绑安装其他门禁插件（本插件自身收敛，不依赖 dsh-gov / dsh-claw-gate）。

## 5. 术语

| 术语 | 含义 |
|---|---|
| 工具裁剪（restrict） | 通过 `ctx.tools.restrict({ deny })` 让模型本轮看不到指定工具 |
| guard | `ctx.tools.guard()` 注册的单调兜底拒绝，同步、不可绕过 |
| 意图标签 | 意图解析输出的能力标签（如 `simple_qa`、`multi_agent`），不直接绑定具体工具 |
| 策略白名单 | 意图标签 → 允许工具集合的映射，默认 deny |
| 插件维度 | 按工具来源插件批量管理暴露（如默认 deny 某插件全部工具） |
| 分组维度 | 按自定义分组批量管理暴露（如 `agent_teams`、`mcp_*` 归入 `heavy` 组） |
| 逃生口 | 用户显式指令（如“强制启用某工具”）覆盖自动路由 |

## 6. 功能需求

### FR1 工具注册表
- 为已安装工具登记元数据：`cost`、`risk`、`requiresIntent`、`requiresApproval`、`plugin`（来源插件）、`group`（自定义分组）、`estimatedTokens`（单次调用 token 估算，供配额计量）。
- 至少覆盖 `agent_teams` 等高成本工具：`cost: high`、`risk: high`、`requiresApproval: true`、`requiresIntent: [multi_agent, parallel]`、`group: multi-agent`。
- 实现为「元数据覆盖表」（`tool name → 元数据`），因 `ToolDefinition` 本身无 cost/risk 字段。
- 未登记工具的默认策略必须明确（见 C3）。
- 提供查询：`metadataFor(name)`、`toolsByPlugin(plugin)`、`toolsByGroup(group)`。

### FR2 意图解析
- 规则优先：关键词、任务长度、是否多步骤、是否明确要求并行/团队/多 Agent。
- LLM 分类仅作兜底，且计入预算（避免解析本身烧钱）。
- 输出能力标签，不直接绑定具体工具。

### FR3 策略引擎
- 定义「意图标签 → 允许工具白名单」，默认 deny。
- 高成本工具仅在明确意图下放行。
- 场景选择按**规则优先级**（`TAG_PRIORITY`）降序，不是词表顺序；多场景命中时可配 `scenarioConflict: 'strictest'` 逐维度取更严格档（预算 min、审批 deny>ask、策略并集）。
- 支持逃生口：显式指令覆盖自动路由，且逃生口本身进审计。引用块、围栏代码块、`<quote>/<blockquote>/<pasted_*>` 等数据区内的指令不触发逃生口。

### FR4 请求前裁剪
- 跑意图解析 → 查策略 → 更新本轮 `allowed_tools`。
- 仅在 `allowed_tools` 集合真的变化时调用 `ctx.tools.restrict({ deny })`。
- 维护本轮统一上下文对象：`allowed_tools`、`intent_tags`、`budget_remaining`。

### FR5 执行前拦截与 guard
- `tools/pre-execute`：校验调用是否在 `allowed_tools`；参数级校验（危险字段名/不可校验结构/越权路径含编码与 Unicode 同形字/危险命令）先于审批与预算拒绝；`requiresApproval` 返回 `ask`；超预算返回 `deny`。
- `ctx.tools.guard()`：调用不在 `allowed_tools` 或超硬预算时返回拒绝。
- 分工：可协商策略走 pre-execute，不可绕过拒绝走 guard；裁剪与 guard 必须成对出现，且判定源为同一份 `allowed_tools` 集合。
- 参数级校验为独立安全项，逃生口不得绕过；拒绝理由与审计只记规则 id 与字段名，不回显参数原文。

### FR6 审批
- 高风险工具强制确认，不自动执行。
- `requiresApproval` 在 pre-execute 返回 `ask`。
- 审批默认档随入口变化：`cli`/`web` 默认 `ask`，`api`/`cron` 默认 `deny`（无交互用户）；显式 `approvalMode` 优先。
- 审批禁用时的语义见 C1。

### FR7 预算 / 配额
- `agent/pre-step` 做配额计量，超限注入警告或拒绝。
- 双维度计量：调用次数 + token 估算（由 `estimatedTokens` 累计），任一超限即触发。

### FR8 审计
- 追加 JSONL：用户输入摘要、意图标签、暴露工具集、实际调用、决定、理由、费用。
- 不记录参数内容，只记元数据与决定。
- 持久化走 `storageDomain`（见 C5）。

### FR9 统一状态对象
- 每轮上下文：`allowed_tools`、`intent_tags`、`budget_remaining`，供各钩子共享。

### FR10 逃生口
- 显式指令（如“强制启用 agent_teams”）覆盖自动路由，放行并审计。

### FR11 按插件 / 分组管理
- 支持按来源插件批量管理：`policy` 可声明 `denyPlugin: [某插件]`，一次性裁剪该插件全部工具。
- 支持按自定义分组批量管理：`policy` 可声明 `denyGroup: [heavy]`，一次性裁剪该分组全部工具。
- 规则优先级：工具级 > 分组级 > 插件级 > 默认（deny）。

## 7. 非功能需求

- NFR1 零外部依赖：MVP 只依赖 Harness 原生能力（`ctx.tools.restrict`、`ctx.tools.guard`、`tools/pre-execute`、`agent/pre-step` 等），不强制依赖其他门禁插件。
- NFR2 模块可单测：`intent` / `registry` / `policy` / `audit` / `quota` 各自独立单测，接线层只挂钩子。
- NFR3 卸载干净：核心状态在自身目录，不污染其他插件。
- NFR4 审计不记参数内容，只记元数据与决定。
- NFR5 规则优先、LLM 兜底：意图解析不能成为新的费用源。
- NFR6 只在工具集变化时 restrict：避免频繁触发 prefix cache 重建（代价需实测，见开发文档 D4）。

## 8. 关键约束（核实后新增）

- **C1 审批禁用语义**：pre-execute 的 `ask` 在无审批支持时静默退化为 deny。当前 profile 审批策略为“从不请求批准”，故 `requiresApproval → ask` 会直接变 deny。需明确：接受 deny，或改用 `approval.request()` / `userQuestions` 自建审批流。
- **C2 code mode 边界**：PTC（code）root 下 Agent 只见 `run_code` 单一入口。实机修正（2026-12-15）：PTC 程序内 `tools` 仅绑定策略放行的工具（未放行工具为 `undefined`），且程序内调用需审批工具时仍被审批门禁拒绝（未绕过）；当前实现下门禁并非退化为“整段程序放行/拒绝”。详见 `development.md`。
- **C3 restrict 只作用 inherited tools**：本 scope 自身注册的工具不被 restrict 移除。`agent_teams` 必须确认是从上层 scope 继承；若为 agent scope 自身注册，restrict 拦不住，只能靠 guard。未登记工具默认策略需明确（默认 deny 或默认低风险）。
- **C4 inserted 是 emit 不能改写**：`agent/inbox/inserted` 只能观察，意图解析若需 await（含 LLM 兜底）必须放 `agent/pre-step`（waterfall）。
- **C5 审计持久化走 `storageDomain`**：不 append 自定义 session event（会让 session 无法重开）；JSONL 用 `storageDomain.open(spec)` 持久化，避免裸写文件。

## 9. 验收标准

1. 简单问答：`allowed_tools` 不含 `agent_teams`，模型看不到；幻觉调用被 guard 拒绝。
2. 明确多 Agent 请求：命中 `multi_agent`，`agent_teams` 进入白名单，按策略允许或 ask。
3. 高成本工具：`requiresApproval` 生效，不自动执行（审批禁用时按 C1 语义）。
4. 超预算：pre-execute 或 guard 返回 deny，审计记录拒绝。
5. 按插件/分组：`denyGroup: [heavy]` 后，该组全部工具对本轮不可见。
6. 审计链路：输入 → 意图 → 暴露 → 调用 → 决定 → 费用可追溯。
7. 卸载干净：核心状态在自身目录，不污染其他插件。
