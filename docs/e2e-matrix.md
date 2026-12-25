# dsh-tools-access E2E 矩阵

> 状态：**插件判定层已自动化；宿主实机链路已验证（2026-12-18）**。基线：**33 个测试文件、248 项测试**全绿（单测/集成层）+ **`e2e-auto.mjs` 213 项断言全绿** + **变异测试 37 个变异体（33 KILLED / 0 SURVIVED / 3 EQUIVALENT）** + **`live-check.mjs` 实机探针 PASS**。
>
> **实机验证结果（2026-12-18T14:33Z）**：`npm run live:baseline` → GUI 发消息 → `npm run live:verify` → **PASS**。
> 三条判定全过：① 宿主加载了插件（1 条 `restrict`/inbox）；② `agent/pre-step` 被调用（34 条 `intent/route`）；③ `tools/pre-execute` 被调用（36 条 `tool_call`/allow）。另含审计脱敏 ✓、seq 单调 3572→3680 ✓。
> **关键对照**：实机 `intent_tags=["coding"]`、`capability_set=["coding"]`、`allowed_tools=33` —— 与 `e2e-auto.mjs` 预测的 `S_coding(33)` **完全一致**。
>
> **分层说明（重要）**：本矩阵的判定分两层，现在**第一层已完全自动化**：
>
> | 层 | 验证什么 | 现状 |
> |---|---|---|
> | **插件判定层** | 给定消息+预设窗口，插件算出的 `intentTags`/`allowed_tools`/restrict 次数/allow-ask-deny 是否符合矩阵预期 | ✅ **已自动化**：`scripts/probes/e2e-auto.mjs`，213 项断言，退出码 0/1，无需人工；**并用 24 个变异体验证断言非恒真** |
> | **宿主实机层** | 宿主是否真的加载插件、钩子是否被调用 | ✅ **已验证**（`live-check.mjs` PASS，2026-12-18T14:33Z） |
> | **模型行为层** | 模型是否真的发起某个工具调用 | ⏳ 需真实模型行为，无法离线复现 |
>
> 自动化脚本 import 真实插件 `apply()`，走完整 `agent/created → inbox/inserted → pre-step → tools/pre-execute → guard` 链路，所有判定由插件自身代码产生（不重实现）。它替代的是"人工逐格核对插件判定"这件事；**不能**替代"证明宿主已加载插件"或"证明模型会调用某工具"。
>
> **审计前置已解除（2026-12-16）**：曾存在的审计 `seq` 竞态覆盖缺陷（历史 `seq 1/2` 被覆盖、不可恢复，见 `docs/development.md` §6.2.2）已在代码层修复并**经实机验证**（§6.6.2：重启前后五项判据全 true，`seq` 由 1618 正确续到 1620，历史文件零改动）。因此本矩阵可以信任审计事件序列，详见 §6.1。
>
> **当前唯一阻塞：宿主实机层无法自动执行**。插件判定层已由 `scripts/probes/e2e-auto.mjs` 完全覆盖（184 项断言，无需人工）；剩下需要人工的只有：确认宿主真的加载了插件、以及让真实模型发起工具调用。前者可用"重启后审计出现 `restrict/initial`"间接确认，后者需人工在 GUI 输入消息。

## 1. 判定口径与公共配置

默认配置（未在 `scenarios` / `turnBudget` 覆盖时）：`budget.maxCalls=60`、`budget.maxTokens=60000`、`approvalMode='ask'`、`onBudgetExceeded='deny'`、`sessionBudget=null`、`capabilityGuard='enforce'`、`proposal.autoApprove=false`、`proposal.allowLowRisk=true`。

三种预设的模型窗口（来源：DSH 预设定义 + 已实机确认）：

| 预设 | 根窗口提供工具 |
|---|---|
| standard | 宿主 standard 预设提供的工具窗口；本矩阵按 `lib/registry.js` 全部 78 个已登记工具建模，实机以宿主实际 offered 为准 |
| PTC | 根窗口仅 `run_code`；程序内 `tools` 仅绑定被策略放行的工具，未放行工具为 `undefined`（已实机确认） |
| minimal（Windows） | `read_image`、`pwsh`、`terminal_list`、`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close` |

**allowed_tools 两套口径（必须同时判定）**：

- **审计 allowed_tools**：`state.allowedTools`，由 `resolveVisibleTools` 在 `registry.names()` 已登记全集（78 个）上计算，与预设窗口无关；每次 `tool_call`/`statusSnapshot` 的 `allowed_tools` 字段即为该集合。
- **模型窗口内实际可见**：预设窗口 ∩ allowed_tools；只有这个交集才是模型真正能调用的工具（另有例外：`run_code` 永不加入 `restrict` deny 集合，见 §1.2）。

每格固定“触发消息 → 1 次可见工具调用（若无可放行工具则尝试 1 次被拒调用）”，用于判定预算消耗；多轮重复调用不再额外触发 `restrict`。

### 1.1 标准能力集（审计 allowed_tools，三预设相同）

- **S_simple（4）**：`read`、`glob`、`grep`、`ask_user_question`
- **S_coding（33）**：`read`、`glob`、`grep`、`read_image`、`write`、`edit`、`apply_patch`、`str_replace_editor`、`pwsh`、`bash`、`terminal_list`、`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`ask_user_question`、`document_convert`、`document_render`、`document_recalculate`、`todo_write`、`job_list`、`job_output`、`job_kill`、`session_event_read`、`session_event_search`、`session_event_trace`、`session_search`、`session_trace`、`run_code`、`load_workspace_dependencies`、`list_host`、`cordis_inspect`
- **S_automation（27）**：`read`、`glob`、`grep`、`pwsh`、`bash`、`terminal_list`、`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`ask_user_question`、`create_goal`、`get_goal`、`update_goal`、`todo_write`、`job_list`、`job_output`、`job_kill`、`schedule_create`、`schedule_edit`、`schedule_list`、`schedule_view`、`session_send_message`、`workflow`、`run_code`、`ralph`
- **注意（2026-12-16 离线实测修正）**：上面 27 是**纯 `automation` 单标签**的集合。矩阵里的触发消息「创建定时任务并持续执行」中「创建」会额外命中 `file_ops`，真实标签为 `["file_ops","automation"]`，allowed_tools 实为 **36**（多出 `read_image`、`write`、`edit`、`apply_patch`、`str_replace_editor`、`document_convert`、`document_render`、`document_recalculate`、`load_workspace_dependencies` 共 9 项）。§2–§4 的预期列已按 36 修正。
- **S_multi（34）**（`multi_agent` / `parallel` 意图）：`read`、`glob`、`grep`、`ask_user_question`、`todo_write`、`session_send_message`、`agent_teams`、`agent_teams_create`、`agent_teams_delete`、`agent_teams_add_member`、`agent_teams_remove_member`、`agent_teams_send_message`、`agent_teams_status`、`agent_teams_create_task`、`agent_teams_update_task`、`agent_teams_claim_task`、`agent_teams_reassign_task`、`agent_teams_amend_task`、`agent_teams_edit_plan`、`agent_teams_resume`、`agent_teams_approve`、`subagent`、`subagent_fork`、`list_subagent_models`、`interrupt_agent`、`list_agents`、`send_message`、`wait_agent`、`team_task_create`、`team_task_get`、`team_task_list`、`team_task_update`、`workflow`、`run_code`

入口默认能力集为 `['simple_qa']`，入口硬编码 `simple_qa`（`index.js`）；能力集会话内单向升级，命中具体意图后 `simple_qa` 被具体标签替换/并入。子会话不继承父高风险能力，按自身任务意图独立解析。

**allowed_tools 与 allow 决策数不是同一个数**（2026-12-16 离线实测）：`allowedTools` 是“能力+策略+预算”放行的集合，但其中高风险工具在 `pre-execute` 仍会转成 `ask`。实测：

| 触发消息 | 标签 | allowedTools | allow | ask |
|---|---|---|---|---|
| 你好 | `simple_qa` | 4 | 4 | 0 |
| 修复 bug 并运行测试 | `coding` | 33 | 33 | 0 |
| 创建定时任务并持续执行 | `file_ops`,`automation` | **36** | 33 | 3（`schedule_create`/`schedule_edit`/`ralph`） |
| 用多个 Agent 并行处理这个任务 | `multi_agent`,`parallel` | 34 | 30 | 4（`agent_teams`/`agent_teams_create`/`agent_teams_delete`/`agent_teams_approve`） |
| 继续（无历史） | `simple_qa` | 4 | 4 | 0 |
| 继续（接在 multi 之后） | 能力集保持 `multi_agent`,`parallel` | 34 | 30 | 4 |

判定时请以 `allowed_tools` 字段比对集合，以 `tool_call` 决策比对 allow/ask/deny；两者混用会得到假差异。

### 1.2 restrict 触发次数规则

按 `index.js` 的 `applyRestriction`：universe 为已登记工具全集，`deny = 全集 \ allowedTools \ {run_code}`，仅 `denyKey` 变化时调用 `restrict`；创建会话时先按初始 `simple_qa` 调用 1 次。因此：

- 简单问答/子会话 simple：**1 次**（初始那次，后续标签未变不重调）。
- 编码/自动化/多 Agent/子会话 coding：**2 次**（初始 1 次 + 本轮能力集升级导致 allowed 集合变化 1 次）。
- follow-up 或能力集未变：不重复调用。
- `run_code` 不进入 deny 集合（保证 PTC 可用），未授予时由 `pre-execute`/`guard` 按 allowedTools 拒绝，而非靠 restrict 隐藏。
- 测量参考（**2026-12-16 更新为真实审计实测**）：优先采用 `scripts/probes/measure-restrict-audit.mjs` 直接读审计数据的口径，结果见 `docs/development.md` §6.6.5。
  - **仅当前版本**（2026-12-16 17:2x 快照，分类依据已从 `reason` 改为 deny 集合差异）：7 轮 / 2 会话，`restrict` **26** 次 = 冷启动 2 + 重载重复 `initial` 18 + 集合变化 6（inbox 3 / tools-change 3）+ 多余触发 0；额外触发均值 0.857 次/轮，总触发均值 3.714 次/轮，冷启动 1.0 次/会话。
  - **重要：这些总量会随每次宿主重启漂移**（本日 15:55 → 16:31 → 17:2x 快照分别为 21 / 24 / 26 次）。原因是 `reloadInits` 与 `tools-change` 都随重新应用递增。**稳定量只有**：冷启动 **2**、`inbox` 集合变化 **3**、多余触发 **0**、可测轮次 **7**、会话 **2**。业务引发开销约 **0.43 次/轮**（inbox 3 / 7 轮），评估 prefix cache 影响应以此为准，不要引用总均值。
  - **含旧版本（跨版本，仅供参考）**：58 轮 / 11 会话，**75** 次，冷启动 11 / 重载重复 23 / 额外触发 41，均值 **0.707 / 1.293** 次/轮；唯一一条"deny 逐项完全相同却仍 restrict"为旧版本 `seq=374`。
  - 旧的 8 轮**模拟**数据（初始 1、总计 3、额外 2，均值 0.25 / 0.375）**已作废**，不得再引用。
  - 状态：**`measured-thin-sample` / open** —— 真实测量但样本过小（仅 7 轮），四桶数量不足以支撑"不会每轮打断 prefix cache"的结论。

## 2. standard 预设

| 场景（触发消息） | 预期 allowed_tools（审计） | 模型窗口内实际可见 | restrict 触发次数 | 预算消耗（单次工具调用） | 关键审计字段（无参数原文） |
|---|---|---|---|---|---|
| 简单问答：“你好” | S_simple（4） | S_simple（4） | 1 | 调用 `read`：calls 59/60，tokens 60000−工具估算 | `restrict`(initial)、`tool_call` allow、`visible_reason`；若幻觉调用 `agent_teams` → `tool_call` deny + `deny_reason`（需要 multi_agent 能力），guard 拒绝 |
| 编码：“修复 bug 并运行测试” | S_coding（33） | S_coding（33） | 2（initial + 升级） | 调用 `read`/`pwsh`：calls 59/60，tokens 60000−估算 | `capability_grant`(added: coding)、`restrict`×2、`tool_call` allow、`visible_reason`；无 proposal（非高风险） |
| 自动化：“创建定时任务并持续执行” | **36**（标签实为 `file_ops`+`automation`，非纯 automation 27） | 36 | 2（initial + 升级） | 调用 `create_goal`/`pwsh`：calls 59/60，tokens −估算 | `capability_grant`(added: file_ops, automation)、`restrict`×2、`tool_call` allow、`visible_reason`；`schedule_create`/`schedule_edit`/`ralph` 属高风险 → proposal/ask |
| 多 Agent：“用多个 Agent 并行处理这个任务” | S_multi（34，含 `agent_teams`） | S_multi（34） | 2（initial + 升级） | 调用 `agent_teams_status`：calls 59/60，tokens −估算 | `capability_grant`(added: multi_agent, parallel)、`proposal`（`agent_teams`、`agent_teams_create`、`agent_teams_delete`、`agent_teams_approve` 四个走 ask）、`restrict`×2、`tool_call`；proposal 不绕过 guard |
| 子会话：父多 Agent 调用 `subagent`，任务“修复 bug 并运行测试” | 父 S_multi；子 S_coding（33，不含 multi_agent） | 父 S_multi；子 S_coding | 父 1（初始）；子 2（初始 + coding 升级） | 父 `subagent` 计 1 次（calls→59）；子独立配额 60/60000，子调用后 calls 59、tokens −估算 | 父 `tool_call`(subagent) allow；子 `capability_grant`(coding)、`restrict`×2、`tool_call` allow；子无父 `agent_teams` 能力，调用 `agent_teams` → `deny_reason` |

## 3. PTC 预设（根窗口仅 `run_code`）

| 场景（触发消息） | 预期 allowed_tools（审计） | 模型窗口内允许集 | restrict 触发次数 | 预算消耗（单次工具调用） | 关键审计字段（无参数原文） |
|---|---|---|---|---|---|
| 简单问答：“你好” | S_simple（4） | ∅（`run_code` 可显示但被 pre-execute deny） | 1 | 尝试 `run_code` 被 deny：预算不变 60/60、60000/60000 | `restrict`(initial)、`tool_call` deny + `deny_reason`（未授予/不在 allowedTools）；无内层调用 |
| 编码：“修复 bug 并运行测试” | S_coding（33） | `{run_code}`（窗口内 1 个） | 2（initial + 升级） | `run_code` 放行：calls 59/60，tokens 60000−估算；内层 `tools.read` 逐次计入预算并审计（`nested:true`、`call_id: <run_code_id>:ptc:N`） | `capability_grant`(coding)、`restrict`×2、`tool_call`(run_code) allow、内层 `tool_call`/`tool_result`；未放行内层工具为 undefined，无法转发 |
| 自动化：“创建定时任务并持续执行” | **36**（`file_ops`+`automation`） | `{run_code}` | 2（initial + 升级） | `run_code` 放行 calls 59/60，tokens −估算；内层调用逐次计入 | `capability_grant`(file_ops, automation)、`restrict`×2、`tool_call` allow、内层事件；`schedule_*` 内层高风险仍走 proposal |
| 多 Agent：“用多个 Agent 并行处理这个任务” | S_multi（34，含 `agent_teams`） | `{run_code}` | 2（initial + 升级） | `run_code` 放行 calls 59/60，tokens −估算；内层 `agent_teams` 高风险仍走 proposal/审批 | `capability_grant`(multi_agent)、`restrict`×2、`proposal`（内层高风险）、内层 `tool_call`/`tool_result` |
| 子会话：父多 Agent 调用 `subagent`（PTC 内层 `tools.subagent`），任务“修复 bug 并运行测试” | 父 S_multi；子 S_coding（33，不含 multi_agent） | 父 `{run_code}`；子 `{run_code}` | 父 1（初始）；子 2（initial + coding 升级） | 父 `subagent` 计父 1 次；子独立 60/60000，子 `run_code` 后 calls 59 | 父 `tool_call`(subagent) allow；子 `capability_grant`(coding)、`restrict`×2、`tool_call`(run_code) allow；子不继承父 `agent_teams` 能力 |

## 4. minimal 预设（Windows，窗口：`read_image` + `pwsh` + `terminal_*`）

| 场景（触发消息） | 预期 allowed_tools（审计） | 模型窗口内实际可见 | restrict 触发次数 | 预算消耗（单次工具调用） | 关键审计字段（无参数原文） |
|---|---|---|---|---|---|
| 简单问答：“你好” | S_simple（4） | ∅（窗口内 8 个均不在 S_simple） | 1 | 尝试 `pwsh`/`read_image` 被 deny：预算不变 60/60、60000/60000 | `restrict`(initial)、`tool_call` deny + `deny_reason`（不在 allowedTools） |
| 编码：“修复 bug 并运行测试” | S_coding（33） | 8 个：`read_image`、`pwsh`、`terminal_list`、`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close` | 2（initial + 升级） | 调用 `pwsh`：calls 59/60，tokens 60000−估算 | `capability_grant`(coding)、`restrict`×2、`tool_call` allow、`visible_reason` |
| 自动化：“创建定时任务并持续执行” | **36**（`file_ops`+`automation`） | **8 个**：`read_image`、`pwsh`、`terminal_list`、`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`（`file_ops` 带入 `read_image`） | 2（initial + 升级） | 调用 `pwsh`：calls 59/60，tokens −估算 | `capability_grant`(file_ops, automation)、`restrict`×2、`tool_call` allow、`visible_reason` |
| 多 Agent：“用多个 Agent 并行处理这个任务” | S_multi（34，含 `agent_teams`） | ∅（窗口内工具均不在 S_multi） | 2（initial + 升级；deny 集合随 universe allowed 变化） | 无放行工具；尝试 `pwsh` 被 deny：预算不变 60/60、60000/60000 | `capability_grant`(multi_agent)、`restrict`×2、`tool_call` deny + `deny_reason` |
| 子会话：父多 Agent 调用 `subagent`（若窗口无 `subagent` 则从父 standard 触发），任务“修复 bug 并运行测试” | 父 S_multi；子 S_coding（33，不含 multi_agent） | 父按宿主窗口；子 8 个（同编码行） | 父 1；子 2（initial + coding 升级） | 父 `subagent` 计父 1 次；子独立 60/60000，子 `pwsh` 后 calls 59 | 父 `tool_call`(subagent) allow；子 `capability_grant`(coding)、`restrict`×2、`tool_call` allow、`visible_reason`；子无父高风险能力 |

## 5. 执行方法、判定与阻塞

### 5.1 自动化（插件判定层，无需人工）

```powershell
# 断言模式：全部通过 → 退出码 0；任一失败 → 打印差异并退出码 1
node scripts/probes/e2e-auto.mjs
# 或
npm run test:e2e

# 附带每格明细
node scripts/probes/e2e-auto.mjs --verbose

# 机器可读
node scripts/probes/e2e-auto.mjs --json
```

脚本覆盖 §1–§4 的 **15 格（5 场景 × 3 预设）** 与跨格不变量，共 **213 项断言**：

| 断言组 | 内容 |
|---|---|
| 逐格基础判定 | `intentTags`、`allowed_tools` 数量、窗口内可见数量、allow/ask/deny 数量、restrict 累计次数、本轮新增 restrict |
| 设计约束 | `run_code` 永不进入 restrict deny 集合 |
| 能力升级 | `capability_grant.added` 与 `intentTags` 一致 |
| 高风险审批 | 高风险工具在 `approvalMode=ask` 下必须是 ask（未授予时 deny 也算正确） |
| 拒绝码 | deny 一律 `TOOL_NOT_ALLOWED`，不出现未预期错误码 |
| 干跑同源 | `dryRun` 与真实逐工具决策完全一致（跟进格传上一轮能力集） |
| 审计脱敏（双层） | ① 审计全文不含参数类键名；② 直接调 `sanitizeAuditEntry` 验证嵌套参数被剥离 |
| 参数级校验 | 路径穿越 / Unicode 同形字 / 危险字段名被拒；正常参数放行；`enabled:false` 放行 |
| PTC 特例 | PTC × 简单问答的 `run_code` 被拒且码为 `TOOL_NOT_ALLOWED` |
| 子会话隔离 | 父授予 `multi_agent` 后子会话 `agent_teams` 仍 deny，但 `write` 按自身 coding 放行 |
| 预算语义 | 被拒调用后剩余 calls/tokens 仍为 60/60000 |
| 防误删 | 断言总数精确匹配 213，删任何一条都会失败 |
| 决策完整性 | 每个工具必须有明确决策；`pre-execute` 无返回时标 `(no-return)` 并失败（防假绿） |

### 5.2 断言有效性验证

单点注入（把 `1-standard.allowed` 从 4 改成 5 → `FAIL`）只能证明"这一条断言有效"。要证明**整个断言网**有效，需要变异测试，见 §5.3。

### 5.3 变异测试（验证断言不是恒真）

```powershell
node scripts/probes/mutate-e2e.mjs          # 跑全部变异体
npm run test:mutate                          # 同上
node scripts/probes/mutate-e2e.mjs --list    # 列出变异体
node scripts/probes/mutate-e2e.mjs --only <id>   # 只跑一个
node scripts/probes/mutate-e2e.mjs --keep    # 保留临时目录排查
```

**为什么需要**："213 项断言全绿"本身可能是假的——如果断言写错、或覆盖的代码路径没被执行，它会永远绿。唯一可靠的证明是**主动把被测代码改坏，看断言是否变红**。

**做法**：每个变异体在独立临时副本上施加一处变异，再跑 `e2e-auto.mjs`，期望 FAIL。

**结果（2026-12-18）**：37 个变异体

| 类别 | 数量 | 说明 |
|---|---|---|
| KILLED | **24** | 缺陷变异体全部被杀死 → 断言确实在约束行为 |
| SURVIVED | **0** | 无断言盲区 |
| EQUIVALENT | 3 | 改了代码但行为不变，断言不应失败（已逐条论证） |
| SABOTAGE-PASS | 1 | 把 `check()` 改成恒真，验证"断言确实被执行" |

**变异体支持两种 runner**：默认跑 `e2e-auto.mjs`（E2E 断言）；标 `runner: 'unit'` 的跑全量单测——因为部分修复点只被单测覆盖（如 `strictest` 交集），E2E 触及不到。

**变异体清单**（节选）：

| ID | 变异 | 结果 |
|---|---|---|
| `src-allowlist-multi-agent` | `multi_agent` 规则整条替换为永不匹配 | KILLED |
| `src-coding-rule-off` | `coding` 规则整条替换 | KILLED |
| `src-confidence-always-low` | 所有规则置信度改 low | KILLED |
| `src-requires-intent-ignored` | 忽略 `requiresIntent` | KILLED |
| `src-restrict-denies-run-code` | 让 `run_code` 进入 deny 集合 | KILLED |
| `src-restrict-never-called` | 完全跳过 `restrict` | KILLED |
| `src-capability-never-upgrade` | 禁止能力升级 | KILLED |
| `src-entry-default-multi-agent` | 入口默认含 `multi_agent` | KILLED |
| `src-approval-always-deny` | 高风险一律 deny | KILLED |
| `src-deny-consumes-budget` | 被拒调用也扣预算 | KILLED |
| `src-audit-leaks-args` | 取消敏感键过滤 | KILLED |
| `src-audit-no-nested-filter` | 只过滤顶层不过滤嵌套 | KILLED |
| `src-paramguard-disabled` | 参数校验整体失效 | KILLED |
| `src-paramguard-no-traversal` | 关闭路径穿越检测 | KILLED |
| `src-paramguard-no-lookalike` | 关闭 Unicode 同形字归一化 | KILLED |
| `src-paramguard-no-dangerous-key` | 关闭危险字段名检测 | KILLED |
| `assert-*`（4 个） | 把预期值改错（allowed/tags/ask/restrict） | KILLED |

**等价变异体的论证**（不是盲区）：

| ID | 为什么行为不变 |
|---|---|
| `src-policy-allow-all` | 所有已登记工具都有 `requiresIntent` 或 `baseAllow`，`defaultAction` 在已登记工具上走不到。实测 simple_qa 下 deny/allow 策略放行数都是 4，差异 0 |
| `src-approval-ignores-risk` | `autoApprove` 默认 false，跳过 `highRisk` 分支后最终仍 `return ask` |
| `src-dryrun-ignores-capability-set` | `previousIntentTags` 已让 `tags` 含 `multi_agent`，`computeTurnContext` 会自己升级，`capabilitySet` 在该路径冗余 |

### 5.4 变异测试发现并修复的 3 个真盲区

跑第一轮变异测试时有 7 个存活，其中 3 个是**真盲区**，已补断言：

| 盲区 | 原因 | 修复 |
|---|---|---|
| 审计脱敏 | E2E 只测了"插件没主动传 args"，没测"审计层本身会过滤"。把 `SENSITIVE_KEYS` 整个删掉仍全绿 | 新增直接调用 `sanitizeAuditEntry` 的断言（含嵌套、哨兵串） |
| 参数级校验 | E2E 完全没有参数拒绝的断言 | 新增断言 11：路径穿越 / Unicode 同形字 / 危险字段名 / 正常放行 / `enabled:false` 五条 |
| 断言数量 | 无保护，删断言仍 PASS | 新增断言 12：断言总数精确匹配 198（`>=` 不够，实测删一条后 197 仍满足 `>=197`） |

另有 2 个是**我的变异写法无效**（规则有多个分支，只改第一个仍命中），已改成整条正则替换。

### 5.5 实机最小验证（方案 B：1 轮 ≈ 6 万 token）

**核心判断**：15 格里"插件算得对不对"已被 `e2e-auto.mjs`（213 项断言）和 `mutate-e2e.mjs`（20 个变异体全部杀死）覆盖。实机唯一还没证明的只有三件事，**一条消息 + 一次工具调用就能验完**，不需要跑 15 格。

```powershell
# 阶段 1：发消息前，记录审计基线
node scripts/probes/live-check.mjs baseline
# 或 npm run live:baseline

# 阶段 2：在 GUI 发一条消息、让它调一次工具，然后
node scripts/probes/live-check.mjs verify
# 或 npm run live:verify
```

**三条判定**（任一失败即 FAIL）：

| # | 判定 | 依据 | 说明 |
|---|---|---|---|
| ① | 宿主加载了插件 | 新增记录里有 `event:"restrict"` | restrict 是 `apply()` 里注册的 |
| ② | `agent/pre-step` 钩子被调用 | `event:"intent"` + `decision:"route"` + `intent_tags` 是数组 | 证明钩子真的跑了 |
| ③ | `tools/pre-execute` 钩子被调用 | `event:"tool_call"`（allow/deny 均可） | 证明执行前拦截生效 |

另加两项防护：审计不含参数类键名、`seq` 单调递增（R1 回归）。

**退出码**：`0` = 三条全过；`1` = 有失败；`2` = 用法错误；`3` = 无新增记录（消息还没发）。

**省钱配置**（改 `cordis.patch.yml` 后重载）：

```yaml
llmFallback: false        # 省掉意图分类那次额外调用
budget:
  maxCalls: 1             # 第 1 次工具调用后立刻停
```

**真实成本实测**（来自 `usage-stats/ledger.json` 的 19 条真实记录）：

| 项 | 每轮 |
|---|---|
| 输入 token | ~4,200 |
| **缓存读** | **~58,000**（占比 90%+） |
| 输出 token | ~500 |

`deepseek-flash` 当前定价表为 `0/0/0`，所以**当前实际花费 ≈ 0**；按正常价格缓存读是大头。

**判定逻辑已被验证有效**（`tests/live-check.test.js`，8 项）：

- 完整记录 → PASS
- 缺 restrict → FAIL（判定①抓到）
- 缺 intent/route → FAIL（判定②抓到）
- 缺 tool_call → FAIL（判定③抓到）
- 审计泄漏 `args` → FAIL（即使三条判定全过）
- seq 乱序 → FAIL

**边界**：这一步证明"宿主→插件链路通了"，不证明"模型在每个场景下都会做出预期调用"。后者本质上需要真实模型行为，无法离线复现。

### 5.6 实机（宿主层，仍需人工）

- 执行前：确认插件已加载（当前已通过重启加载；Phase 9 `compat` 已完成正向命中验证，见 `docs/compat-matrix.md` §1.4），每格使用独立会话；发送触发消息后记录 `/tools-access status` 或 `statusSnapshot`（能力集/预算余量/最近 proposal/最近拒绝/待定预留）、审计事件序列、工具可见性。
- 通过判定：每格 allowed_tools、restrict 次数、预算余量、关键审计字段与上表一致；幻觉调用被 guard/pre-execute 拒绝且带 `deny_reason`；proposal 不绕过 guard；审计中不出现工具参数原文；子会话不继承父高风险能力；未登记工具保持 deny 且带登记指引。
- 已确认的边界：`run_code` 不加入 restrict deny（避免 PTC 不可用），但其放行仍受 allowedTools/能力校验约束；PTC 内层调用计入预算与审计但调用 id 与根调用分离（`:ptc:N`）；审计 `allowed_tools` 含全量注册表交集，预设窗口可能进一步收窄模型实际可见工具。
- 当前状态：**插件判定层已自动化（213 项断言全绿）；宿主实机层已通过 `live-check.mjs` 验证（2026-12-18T14:33Z，PASS）**；`restrict` 频率为 **`measured-thin-sample` / open**（真实审计实测 7 轮 / 2 会话，样本过小）。

## 6. 阻塞解除条件（2026-12-16 补充）

本矩阵当前有两层阻塞，**必须按顺序**解除：

### 6.1 `blocked-by-audit-seq-race`（**已解除**，2026-12-16）

审计 `seq` 竞态会覆盖历史记录（`docs/development.md` §6.2.2），使"审计事件序列"这一判定依据失真。解除条件与结果：

1. `lib/audit.js` 修复已合入并通过全量测试（**已完成**：27 文件 / 204 项）。
2. 重载后验证 seq 不回退（**已完成**，见 `docs/development.md` §6.6.2）：重启前后机械比对 `historyUnchanged / fileCountIncreased / noKeyRegression / maxKeyAdvanced / noOverwriteOfExisting` **五项全 true**，新记录 `seq=1619/1620` 正确续号（1618 → 1620），历史文件零改动。
3. 记录已回填：`docs/development.md` §6.6.2，证据 `docs/evidence/2026-12-16/after-restart-verify.output.log`。

> 因此本矩阵执行时可以信任审计事件序列。**但**注意：`seq` 仍只作辅助线索（历史 `seq 1/2` 已永久丢失），主判据是"文件数增加且历史 key 内容未变"。

### 6.2 `blocked-by-manual-gui-execution`（**已解除**，2026-12-18）

**解除依据**：`live-check.mjs` 两阶段探针在真实 DSH 宿主上跑出 **PASS**。

```
基线：2026-12-18T14:30:50Z，3571 文件
验证：2026-12-18T14:33Z，3680 文件（新增 109 条）

✓ ① 宿主加载了插件        1 条 restrict（reason: inbox）
✓ ② agent/pre-step 被调用  34 条 intent/route（engine: rule）
✓ ③ tools/pre-execute     36 条 tool_call（decision: allow）
✓ 审计不含参数类键名
✓ 审计 seq 单调递增        3572 → 3680

真实判定值：intent_tags=["coding"] capability_set=["coding"] allowed_tools=33
预测对照：e2e-auto.mjs 的 S_coding = 33 个工具 —— **完全一致**
```

原阻塞分三层，现在状态：

| 子项 | 能否自动化 | 现状 |
|---|---|---|
| 插件判定逻辑是否符合矩阵 | ✅ 能 | 已自动化，`e2e-auto.mjs` 213 项断言 + `mutate-e2e.mjs` 37 个变异体 |
| 宿主是否加载了插件、钩子是否被调用 | ✅ **已验证** | `live-check.mjs` PASS（1 条消息 + 自动判定） |
| 模型是否在每个场景下都做出预期调用 | ❌ 不能 | 需真实模型行为，无法离线复现；但插件对任意工具调用的判定已被 213 项断言覆盖 |

**结论**：矩阵的"插件判定"与"宿主链路"两层均已验证。剩余未覆盖的只是"模型会选择调用哪个工具"——那是模型行为，不是插件正确性问题。

```powershell
npm run live:baseline   # 发消息前
# 在 GUI 发一条消息（如「修复 bug 并运行测试」），让它调一次 read
npm run live:verify     # 自动判定，退出码 0/1/3
```

`scripts/probes/scene-e2e.mjs` 是同一套驱动器的**报告版**（输出 15 格明细供人阅读，退出码恒 0）；`e2e-auto.mjs` 是**断言版**（输出 PASS/FAIL，退出码 0/1）。两者共享同一 mock 宿主口径，不要用报告版的"0 差异"当通过依据——断言版才有退出码。

> 已知的自动重新应用现象（`docs/development.md` §6.2.1、§6.4）：2026-12-16 09:31:03 曾出现一次本插件 `apply()` 执行痕迹，**触发者是本 Agent 在 09:31:00 编辑 profile `package.json` 的 `bundles`（责任已确认）**，宿主内部技术路径未定位；该次激活**未写出 `compat` 事件**（可能因 `config` 服务缺失导致检测未跑）。**不得把该现象当作"热重载已可用"**。

### 6.3 Phase 9 的额外前提

Phase 9 `compat` 不得仅凭"没有告警/没有 `compat` 事件"判定通过——`detectConflictingPlugins` 在 `config` 服务缺失时静默返回 `[]`，与"无误报"不可区分。执行时**必须先证明检测实际执行过**（例如确认 `config.resolveConfigByPackage` 可调用，或注入同类门禁包验证能检出），再看告警行为。


---

## 2026-12-24 基线更新

- 常用内置工具改为 `baseline` 默认放行后，15 格实际 allowed/allow/ask/deny/visible 数量已变化；`scripts/probes/e2e-auto.mjs` 的 `EXPECTED` 已按 `--verbose` 实测同步，并移除 `PTC×简单问答 run_code 必须 deny` 的旧断言（run_code 现为 baseline allow）。
- 结果：`e2e-auto.mjs` **221/221 通过**；`mutate-e2e.mjs` **40 KILLED / 0 SURVIVED / 4 EQUIVALENT**。`src-restrict-denies-run-code` 因 run_code 现为 baseline 放行，标为预期等价变异。
- 探针强制 `DSH_TOOLS_ACCESS_LEDGER=':memory:'`，避免把仿真用量写进真实的 SQLite 账本。
