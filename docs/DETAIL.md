# 工具权限按需开放

本插件在每一轮对话开始时根据用户意图计算工具白名单，并在工具真正执行前做一次兜底检查。默认拒绝高风险工具；工具调用次数与 token 估算超预算时拒绝执行。

## 功能

- 意图识别：内置中英文关键词规则；无法明确归类时，可选调用当前模型做一次标签分类（失败或超时静默回退）。
- 按需开放：
  - 通过 `agent.ctx.tools.restrict({ deny })` 从工具面中隐去未放行的工具（`run_code` 永不进入 deny，由执行前守卫拦截）。
  - 通过 `tools/pre-execute` 拦截未放行的工具调用，并为需要审批的工具返回 `ask` 或 `deny`。
  - 通过 `tools.guard` 对实际执行的顶层调用做同步兜底；code mode 下 `run_code` 入口由 pre-execute 把关。实机（2026-12-15）验证：PTC 程序内 `tools` 仅绑定策略放行的工具，未放行工具不可见；已绑定但需审批的工具在程序内调用仍被审批门禁拒绝，不会绕过。
- 逃生口：用户消息中显式写“强制启用 read”“force allow bash”“全部工具”等，可覆盖自动路由并记录审计。
- 预算：每轮默认最多 60 次工具调用、60000 token 估算；超过 80% 时一次性提示，超硬限拒绝执行。开启 `budgetRenewal: { enabled: true, maxRenewals: N }` 后，本轮额度耗尽时自动再续一份“当前场景生效的轮预算”（每次续期写 `budget_renewal` 审计），避免长任务中途停下；`sessionBudget` / `dailyBudget` / `monthlyBudget` 仍是硬上限。默认关闭，仓库 `cordis.patch.yml` 默认开启 `maxRenewals: 5`。
- 配置校验与运维（Phase 10）：启动时校验配置，非法字段抛出可操作错误；支持 `scenarios` 按意图标签覆盖预算/审批模式/策略；`lib/ops.js` 提供只读 `dryRun`（策略干跑）与 `statusSnapshot`（状态快照），运行时不增加 UI。详见 `docs/operations.md`。
- 动态工具发现与增强后端（Phase 11，部分完成）：`lib/discovery.js` 按名称前缀生成 `registryOverrides` 建议与登记指引；未登记工具保持保守拒绝，失败原因包含具体工具名与 `registryOverrides`/`policy.allowTools` 路径；启动/工具变化时对未登记工具去重告警并写 `discovery` 审计事件。`lib/backends.js` 提供默认关闭的可选增强后端接口：`evaluate` 只能在本地放行后进一步 `deny`/`ask`，缺失或异常时回退本地策略。元工具网关暂缓（单一来源见「已知限制」）。
- 审计：通过 `storageDomain` 持久化事件（意图、解析、放行/拒绝、逃生口、预算与错误），内存中保留最近记录并支持导出 JSONL。审计不记录工具参数原文。
- 纠偏建议 → 配置 diff（`lib/apply-plan.js`）：对一条被拒记录复用 `buildRemediation` 生成建议，再输出结构化 `changes`、unified `diff` 与可直接粘贴的完整 `cordis.patch.yml` 覆盖块（`applyYaml`）。因为 DSH 覆盖块的 `config` 是整体替换而非深合并，覆盖块基于宿主传入的原始配置合并补丁，保留用户未涉及的字段并通过 `validateConfig` 校验；纯函数、只读，不写配置、不写审计。看板经 `POST /api/tools-access/apply-plan` 按审计序号按需获取。
- 策略版本历史（`lib/policy-history.js`）：插件每次启动/重载（`apply`）时把宿主传入的原始配置登记为策略版本。稳定序列化后取 SHA-256 去重（同一配置仅刷新 `lastSeenAt`，不产生新版本）；配置变化才追加版本并记录相对上一版本的 `changes`；最多保留 30 个版本（超出裁剪最旧）。数据写在 `DSH_HOME/storages/tools_access_history/versions.json`（`DSH_TOOLS_ACCESS_HISTORY` 可覆盖路径，`:memory:` 仅内存；测试环境默认内存）。看板「策略版本」页签可查看版本时间线、对历史版本生成「当前 → 目标」diff 与完整回滚覆盖块（`POST /api/tools-access/policy-versions/rollback-plan`）；全程只读，回滚由用户粘贴覆盖块并重载 DSH 完成。

## 只读运维 API

```js
import { dryRun, predictLlmFallback, statusSnapshot } from '@kaijerome/dsh-tools-access';

// 干跑：预测一轮的工具决策（纯函数，无副作用、不计费）
const run = dryRun(config, text, {
  available,                     // 候选工具全集
  capabilitySet,                 // 跨轮能力集快照
  previousIntentTags,            // 跟进轮：上一轮意图
  quota, sessionQuota,           // 已消耗额度快照
  llmTags: ['web_search'],       // LLM 会返回什么（干跑不自动调 LLM）
  simulateCalls: 4,              // 连续调用 4 次的额度消耗序列
});
// → { intentTags, capabilitySet, scenario, approvalMode, budget, decisions, simulation, llmModeled, ... }

// 判定"真实路径此刻会不会走 LLM 兜底"，决定要不要传 llmTags
const pred = predictLlmFallback(config, text);
// → { wouldCall, reason, genericTags, textLength, minLength }
```

`simulateCalls` 支持数字（重复调用首个可见工具 N 次）或工具名数组（按序调用），用配额**副本**计算，不污染入参。

## 配置（cordis.patch.yml）

```yaml
- insert:
    - id: tools-access
      name: '@kaijerome/dsh-tools-access'
      config:
        defaultAction: deny
        unknownTools: deny
        llmFallback: true
        approvalMode: ask
        compat: warn
        budget:
          maxCalls: 60
          maxTokens: 60000
          warnRatio: 0.8
        budgetRenewal:
          enabled: true
          maxRenewals: 5
        # 按意图标签覆盖预算/审批/策略（可选）：
        # scenarios:
        #   coding:
        #     budget: { maxCalls: 80, maxTokens: 80000, warnRatio: 0.8 }
        #     approvalMode: deny
        #     policy: { denyTools: [x_search] }
```

- `unknownTools`：未登记元数据的工具默认 `deny`（拒绝未知工具）；如需放行新安装但未登记的工具，改为 `allow` 或显式登记 `registryOverrides`/白名单。`plugin_manager` 已显式登记并要求 `requiresIntent: ['dsh']`（仅 DSH/插件相关意图可放行），避免任意意图下通过插件管理禁用门禁插件。
- `llmFallback`：默认开启，仅在文本较长且规则只得到宽泛标签时调用一次；不改变默认安全策略。
- `approvalMode`：`ask` 交给宿主审批流程（当前会话审批被禁用时宿主会拒绝）；`deny` 在插件侧直接拒绝需审批工具。未显式配置时按 `entry` 入口档取值：`cli`/`web` 默认 `ask`，`api`/`cron` 默认 `deny`（无交互用户可点批准）。
- `entry`：入口档，`cli`（默认）/`web`/`api`/`cron`。四档默认能力集均为 `simple_qa`（不含 `shell`/`agent_teams`），差异体现在默认审批模式；显式 `approvalMode` 优先于入口默认。
- `upgradeSignals`：`{ threshold: 2, tags: ['multi_agent','shell','automation'] }`；高风险能力需连续 N 轮信号或显式请求才升级，未达阈值只记 `pending_signals` 审计。计数**按设计不跨进程持久化**（清零只会让升级更难，持久化会引入预置 streak 的 fail-open 面）。
- `scenarioConflict`：`priority`（默认，按规则优先级取最高优先级场景）或 `strictest`（多个场景命中时逐维度取更严格档：预算取 min、审批 `deny > ask`、策略 deny 列表取并集）。默认 `priority` 保持向后兼容。
- `parameterGuard`：`{ enabled: true, pathTraversal: true, dangerousCommands: true }`；参数级校验在审批与预算**之前**执行，命中危险字段名/不可校验结构/越权路径（含百分号编码与 Unicode 同形字）/危险命令时直接拒绝，拒绝理由与审计只记规则 id 与字段名，不回显参数原文；逃生口不能绕过。
- `intentVersion`：意图词表版本，默认 `intent-v2`；支持 `intent-v1` 别名迁移（`team→multi_agent`、`terminal→shell`、`files→file_ops`、`qa→simple_qa`、`general→general_task`），未知版本在解析层 fail-closed、配置层回退并报校验错误。
- `compat`：同类门禁插件共存模式，默认 `warn`；`off` 关闭检测，`warn` 输出启动告警并写 `compat` 审计事件，`merge` 显式接受共存（仅记录声明，不会停用或接管其他插件；deny 仍取并集）；可用 `packages` 自定义检测包名。详见 `docs/compat-matrix.md`。
- `scenarios`：`{ [意图标签|default]: { budget?, approvalMode?, policy?, capabilities? } }`；按**规则优先级**（不是词表顺序）取最高优先级的命中场景，否则 `default`；字段覆盖全局配置；预算在新轮开始时应用。多个场景同时命中时，`scenarioConflict: 'strictest'` 会逐维度取更严格档。
- `enhancedBackend`：`{ enabled: false, service: 'toolsAccessBackend' }`；显式开启后从 DSH 服务读取 `evaluate(context)`，仅接受 `deny`/`ask` 收紧，不能放宽本地拒绝；失败静默回退，便于灰度与回滚。
- `registryOverrides`：覆盖单个工具的成本/风险/意图要求/审批标记，例如 `{ "web_search": { "cost": "high", "requiresIntent": ["web_search"] } }`。
- `auditDomainName`：审计存储域名称，默认 `tools_access_audit`。

## 已知限制

> 元工具网关暂缓说明以本节最后一条为**唯一详细来源**，其他文档只做交叉引用。

- 规则识别是关键词启发式，可能漏判或误判；LLM 兜底不保证在所有模型上输出可解析。
- 跨轮指代：指代轮（"那个/刚才/上面"）会从最近 8 轮里挑"最近一轮含具体标签"的标签继承，避免继承了紧邻的闲聊轮而丢掉上一段具体意图；**不解析指代的具体对象**（"那个"指向哪个方案靠模型理解，需语义理解），超过 8 轮前的标签会滚出窗口。
- 否定/条件判定是**分句 + 整句**启发式：跨段落假设与长距离指代（如"那个"指向多轮前的对象）未建模；`别`/`没有` 用前瞻白名单排除误判，新的非否定搭配可能漏判。**已知局限**：后置否定（「这段代码不要改，只解释」）不被识别——否定词只在关键词之前生效，放宽会把「修复 bug 不要遗漏细节」误判成否定；修复需要词性/句法分析。
- 参数级校验是**黑名单式**规则：百分号编码（含双重编码）与 **Unicode 同形字**（全角点斜杠、`∕`/`⁄`/`⧸` 等 NFKC 不处理的分隔符）都会先归一化再判，但**不覆盖符号链接**——判定符号链接需读文件系统，会让纯函数变成有副作用且干跑无法执行，属设计取舍而非遗漏。
- 连续信号计数**按设计不持久化**（进程重启清零）。这不是缺陷：清零只会让升级更难（阈值 3 时攒 2 轮，重启后不升级），而持久化会允许预置 `streak` 用 1 轮凑够阈值，属 fail-open 攻击面。
- 引用/粘贴隔离：围栏代码块、`<quote>/<blockquote>/<pasted_*>/<attachment>/<data>/<tool_result>` 与 `>` 引用行不参与意图解析与逃生口；**行内代码不剥离**（`` `npm test` `` 是用户表达真实命令的方式）；无标签裸引用（纯引号包裹）仍视为用户文本，无法可靠区分"引用"与"强调"。
- 工具面收缩在消息插入时同步完成；在 `agent/pre-step` 中做 LLM 兜底时若白名单发生变化，新的工具面从下一步生效，旧工具面下已发起的调用由执行前守卫拦截。
- 子 Agent 的工具策略按父 Agent 会话状态同步；未识别来源的消息按用户输入处理。
- 同类门禁检测仅按已知包名（或 `compat.packages`）检查同步配置，无法识别名单外插件；检测在启动时执行一次，变更后需重载本插件。
- 元工具网关（Phase 11）暂缓（**单一来源**）：DSH 当前公开扩展点下被 `restrict` 隐藏的工具无法经 `ctx.tools.execute` 原管线转发，缺少稳定的隐藏但可调用元工具契约；强行转发会绕过门禁/审批，故未实现。**待上游原生 meta-tool 或公开 ToolBatch 契约**出现后再评估（Phase 12B 已文档化，非遗漏）。
- 审计写入是异步尽力而为，进程异常退出可能丢失最近事件。
- 策略版本历史只在插件 `apply` 时登记（启动/重载），不会感知对配置文件的尚未生效编辑；同配置重复重载只刷新 `lastSeenAt`，不新增版本。历史最多保留 30 个版本（按从旧到新裁剪），更早版本的回滚方案会返回 `VERSION_NOT_FOUND`。历史文件写入失败时仅记录警告并按内存历史继续，不阻塞插件启动。回滚不会自动应用，需要用户粘贴覆盖块并重载 DSH 后才生效。
