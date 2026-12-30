# dsh-tools-access

> 按意图自动开放工具，带每轮预算、高风险审批与完整审计。
>
> **一句话**：模型不再"想调什么就调什么"——它只能调用当前意图允许的工具，且每次调用都计入预算、留下审计记录。

DeepSeek Harness 插件。常用内置工具、上下文压缩和上下文记忆默认放行；其他插件按用户意图开放，高风险操作仍需审批或拦截。

兼容性：要求 DSH `^0.4.0-rc.1`（见 `engines.dsh`；覆盖 0.4.0-rc.1 及后续 0.4.x）。

## 1.0.0 正式版

这是 1.0.0 正式版本。现有配置可继续使用，默认不启用个人规则。

- **总览 → 当前会话**：展开任务健康度查看具体扣分；预算预测给出按近期工具成本还能调用多少次，以及最先遇到的额度限制。
- **调用记录 → 工具调用**：按实际审计证据查看意图、可见性、参数检查、审批与结果。允许调用不等于执行成功。
- **调用记录 → 纠正此记录**：选择正确意图，可选填摘要中的非敏感短语。至少两轮一致反馈后才会建议个人规则。先检查工具权限变化，再手动复制配置并重载。浏览器只保存最近 100 条反馈，插件不自动写入策略。

升级前备份原配置。回退时恢复原配置和先前安装的版本再重载；清空浏览器反馈不会撤销已粘贴的规则。详见[操作说明](docs/operations.md)。

## English overview

**dsh-tools-access** is a DeepSeek Harness plugin for intent-based tool access control. It exposes only the tools allowed for the current turn, blocks disallowed calls before execution, requires approval for high-risk tools, enforces per-turn call and token budgets, and records an audit trail without storing raw arguments. Built-in tools, context compaction and context memory tools are allowed by default; tools from other plugins are opened according to user intent and required capabilities.

---

## Ai工具门禁看板

插件内置一个随 DSH Web / Desktop 加载的只读看板，用普通用户能理解的话回答三个问题：**AI 调用了哪个插件的哪个工具、为什么可以或不可以调用、这个会话还剩多少额度。**

![Ai工具门禁看板总览](docs/assets/overview.png)

> 预览图由真实客户端渲染，数值为合成示例数据，不代表真实会话或实际策略结果。

界面先说明最容易误解的两件事：

- **插件启用，不等于模型可以随意调用。** 启用只代表工具完成注册；AI 只能在当前会话开放的范围内选择工具，第三方插件的工具不会因插件启用就自动可用。
- **常用工具默认放行。** DSH 内置工具、Billion Context 上下文压缩工具、Engram 上下文记忆工具不再要求先猜中意图标签；显式拒绝仍然优先，高风险操作、参数校验、预算与会话可见范围继续生效。其他插件仍需命中任务意图与所需能力，未登记工具默认拒绝。

| 视图 | 能做什么 |
|---|---|
| **总览** | 用一句话看懂规则；查看工具总数、常用工具数、活跃会话、额度与最近调用。点选会话，右侧显示它在做什么、能用什么以及剩余额度 |
| **运行监控** | 查看当前调用、等待审批、最近结束的调用和异常提醒。切换近七天的工具估算、模型实报与调用尝试趋势 |
| **工具清单** | 按“谁提供、用来做什么、什么情况下能用”解释每个工具；可搜索名称/插件/用途，也可按使用情况（可直接用、需批准、未放行）与来源（DSH 内置、上下文压缩、上下文记忆、第三方插件、尚未登记）筛选 |
| **调用预演** | 输入假想请求，查看 AI 可能在做什么任务、可用 / 需批准 / 未放行的工具各有多少，以及每个工具为什么得到这个结果；不会真的调用工具 |
| **调用记录** | 查 AI 每次尝试调用工具的记录：来自哪个插件、实际怎么处理、用大白话写的“为什么会这样处理”，以及命中的规则和脱敏技术字段；对拒绝调用可生成配置 diff 与完整覆盖块 |
| **策略版本** | 查看版本历史、回滚方案，或切换至「策略模板」预览日常问答、编程开发、深度调研、多 Agent 协作、节省用量五种预算方案，再决定是否复制应用 |

调用记录和工具清单中的归属来自工具登记表与已知插件映射：内置工具归 DSH 对应工具插件，上下文工具归 Billion Context，记忆工具归 Engram，其余已知插件归第三方扩展。DSH 的注册接口没有动态 owner 元数据，因此无法确认归属的工具会明确显示为“尚未登记”，不会猜测插件名。调用记录里的来源标签与插件 id 会随审计事件一起保存，之后查看仍能知道调用来自哪里。

界面每 20 秒同步快照，打开「运行监控」时每 3 秒单独更新运行状态。可手动刷新或暂停同步。看板**不提供直接修改策略、批准调用或执行工具**的入口。纠偏、回滚和模板预览只生成配置差异、历史回放和可复制的完整覆盖块，需自行粘贴并重载 DSH。

接入与数据契约见 [docs/UI.md](docs/UI.md)。预览截图：[总览](docs/assets/overview.png) · [工具清单](docs/assets/tools.png) · [调用预演](docs/assets/simulate.png) · [调用记录](docs/assets/audit.png)。

---

## 它解决什么问题

DSH 默认把所有工具暴露给模型。代价是：

- 简单问答时模型可能调用 `agent_teams` 拉起 5 个子 Agent，一次花掉几块钱
- 只想读个文件，却看到 78 个工具，选择困难和误调用都在增加
- 出事后无法追溯：这轮为什么调用了 `pwsh`？谁批准的？

本插件在**调用前**介入：

| 能力 | 说明 |
|---|---|
| **意图路由** | 解析用户消息 → 能力标签（`coding`/`shell`/`multi_agent`…）→ 工具白名单 |
| **请求前裁剪** | 未放行的工具直接从模型可见列表移除（`restrict`），不是靠模型自觉 |
| **执行前拦截** | 幻觉调用、越权调用在 `pre-execute` 被拒，带可读原因 |
| **高风险审批** | `agent_teams`、`schedule_create` 等走审批，不静默执行 |
| **每轮预算** | 调用次数 + token 双维度，超限拒绝；会话级预算可叠加 |
| **参数级校验** | 危险路径（穿越/编码/同形字）、危险命令、危险字段名在审批前拒绝 |
| **完整审计** | 意图、决策、理由、预算余量落 `storageDomain`；**不记录参数原文**；按 `auditRetentionLimit`（默认 50000 条）自动轮转最旧记录 |

## 与同类插件的差异

DSH 市场里有 1000+ 个门禁/权限类插件，多数只做其中**一件**。本插件是三合一：

- 只做裁剪 → 模型看不到工具，但幻觉调用仍可能绕过
- 只做拦截 → 模型看到全部工具，选择成本没降
- 只做审计 → 事后才知道，无法阻止

**本插件同时做裁剪 + 拦截 + 审计，且三者共用同一份 `allowedTools`**（单一数据源，不会出现"裁剪说允许、拦截说拒绝"的分歧）。

## 安装

**方式 1：插件管理器（推荐，DSH 0.4+）**

在 DSH 的插件页安装 `@kaijerome/dsh-tools-access`，或使用 `plugin_manager` 的 `install_bundle`。DSH 0.4 起 profile 已安装的 bundle 会从依赖自动发现，无需再手写 `dsh.profile.bundles`。

**方式 2：本地目录（开发）**

```json
// profile 的 package.json
"dependencies": { "@kaijerome/dsh-tools-access": "link:E:/path/to/dsh-tools-access" }
```

**方式 3：npm**

```powershell
pnpm add @kaijerome/dsh-tools-access@latest
```

然后重载 DSH。若仍在使用 DSH 0.3 等旧版本，才需要在 profile 的 `dsh.profile.bundles` 里加入该包名（0.4 起由依赖自动发现）。

## 快速开始

默认配置即可用（常用工具默认放行；高风险操作需审批，未命中规则的调用默认拒绝）：

```yaml
# cordis.patch.yml
- insert:
    - id: tools-access
      name: '@kaijerome/dsh-tools-access'
      config:
        defaultAction: deny       # 未命中规则的默认拒绝
        unknownTools: deny        # 未登记工具默认拒绝
        llmFallback: true         # 规则拿不准时用 LLM 兜底分类
        approvalMode: ask         # 高风险工具走审批
        budget:
          maxCalls: 60
          maxTokens: 60000
          warnRatio: 0.8
        budgetRenewal:             # 长任务防断档：本轮额度耗尽时自动再续一份同样的额度
          enabled: true
          maxRenewals: 5           # 每轮最多续 5 次（默认配置下合计约 360 次 / 360k token）
```

运行 `/tools-access status` 查看当前会话的意图、能力集、预算余量与最近拒绝原因。

## 配置要点

| 配置 | 作用 |
|---|---|
| `entry` | 入口档：`cli`/`web`/`api`/`cron`。`api`/`cron` 无交互用户，默认 `approvalMode: deny` |
| `scenarios` | 按意图覆盖预算/审批/策略，如 `coding: { budget: { maxCalls: 80 } }` |
| `scenarioConflict` | 多场景命中时：`priority`（默认，取最高优先级）或 `strictest`（逐维度取更严） |
| `upgradeSignals` | 高风险能力需连续 N 轮信号才升级（默认 2），显式请求可绕过 |
| `parameterGuard` | 参数级校验开关：`pathTraversal`/`dangerousCommands` |
| `registryOverrides` | 覆盖单个工具的成本/风险/意图要求 |
| `dailyBudget` / `monthlyBudget` | 按本地自然日 / 自然月累计的周期预算（`maxCalls` / `maxTokens` / `warnRatio`）；不配置时不生效，重启后从审计用量重建 |
| `budgetRenewal` | 轮预算续期：`{ enabled, maxRenewals, allowUnlimitedRenewals }`。开启后本轮 `maxCalls` / `maxTokens` 耗尽时自动再增加一份当前场景生效的轮预算，每次写 `budget_renewal` 审计；默认关闭，`cordis.patch.yml` 默认开启 `maxRenewals: 5`。`sessionBudget` / `dailyBudget` / `monthlyBudget` 仍是硬上限，不会被续期突破 |

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)。

### 长任务预算续期

默认每轮 60 次 / 60000 token 会让长任务(如多文件重构、跨模块调研)在单轮内被门禁截断。开启 `budgetRenewal` 后，本轮额度耗尽时插件自动按“当前生效预算”续一份，最多 `maxRenewals` 次；续期只在 pre-step / pre-execute 真正需要下一次调用时发生，并写入 `budget_renewal` 审计。续期只扩“轮预算”，不会突破显式配置的 `sessionBudget` / `dailyBudget` / `monthlyBudget`，也不会突破审批与能力校验。不想要自动续期就设 `budgetRenewal.enabled: false`，退回旧的到额即停行为。

## 设计原则

1. **默认拒绝**：未明确允许的一律拒绝
2. **单一数据源**：`restrict`/`pre-execute`/`guard`/`dryRun` 共用同一份可见集
3. **fail-closed**：解析失败、低置信度、未知版本 → 保留当前能力，不扩权
4. **不记参数**：审计只记规则 id 与字段名，不回显参数值
5. **逃生口是用户权利**：显式"强制启用 X"可覆盖自动路由，但会进审计，且不能绕过参数校验

## 测试

```powershell
npm test          # 单测/集成：44 文件 / 383 项
npm run test:e2e  # E2E 矩阵：221 项断言
npm run test:mutate  # 变异测试：45 个变异体，验证断言非恒真
```

**为什么有变异测试**：断言可能写错，或覆盖的代码路径没被执行——那样它会永远绿。变异测试主动把代码改坏，看断言是否变红。当前 40 个缺陷变异体全部 KILLED（4 个等价变异已论证、1 个 sabotage 断言探测通过）。

## 实机验证

正式发布前请在独立测试 profile 验证宿主加载、工具审批、双轮纠正与重载、预算显示和配置回退。以下探针用于核对宿主到插件的调用链：

```powershell
npm run live:baseline    # 发消息前记录基线
# 在 GUI 发一条消息，让它调一次工具
npm run live:verify      # 自动判定 3 条：restrict / intent-route / tool_call
```

退出码：`0` 通过 / `1` 失败 / `3` 还没发消息。

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) — 功能与配置详解
- [docs/UI.md](docs/UI.md) — Ai工具门禁看板：视图、来源与放行语义、接口与验证
- [docs/operations.md](docs/operations.md) — 运维与排障
- [docs/compat-matrix.md](docs/compat-matrix.md) — 与其他门禁插件共存的注意事项

> 开发过程记录（实现细节、9 轮代码审查、变异测试报告）在源码仓库的 `docs/development.md` 与 `docs/roadmap.md`，**不随 npm 包分发**。

## 已知限制

- 意图识别是关键词启发式，可能漏判；LLM 兜底不保证所有模型都输出可解析
- 参数校验是黑名单式，不覆盖符号链接（需读文件系统）
- 不解析指代的具体对象（"那个"指向哪个方案靠模型理解）
- 信号计数不跨进程持久化（**刻意的**：清零只会让升级更难）
- 干跑不自动调 LLM（保持纯函数、无副作用、不计费）

## License

MIT
## 成本治理、纠偏建议与审计检索

- **周期预算**：`dailyBudget` / `monthlyBudget` 按本地自然日 / 自然月累计。重载后根据保留的直接放行、已结算审批与意图分类费用重建内存用量。审批取消仅退回原先占用的周期，SQLite 账本仍独立检查硬限。
- **用量与周期预算**：总览分别显示次数和 Token 余量。工具排行按放行及已结算审批的估算用量排序，模型实报来自账本最近 500 条样本中的可见轮次，两者不能相加。调用记录右上角可导出可见审计记录。
- **拒绝诊断**：单轮预算只建议调整超限维度。日、月、会话树硬限或租约到期时说明具体限制，不生成无效的单轮增额方案。
- **历史调用回放**：生成纠偏或回滚方案时，用最近 100 次可见调用对比当前和候选策略，列出转为放行、审批、拒绝及未变的次数。缺少必要上下文的记录会注明跳过；回放不执行工具，不能代替实时账本、参数检查或实机测试。
- **纠偏建议 → 配置 diff**：纠偏建议区点「生成配置 diff」后，展示改了哪些字段、unified diff，以及一段可直接粘贴的**完整** `cordis.patch.yml` 覆盖块（`- id: tools-access` + 完整 `config`），可一键复制；由 `lib/apply-plan.js` 生成，按审计序号经 `POST /api/tools-access/apply-plan` 获取。DSH 覆盖块的 `config` 是整体替换而非深合并，因此输出的是「当前配置 + 建议补丁」的完整结果，且保留用户原有字段；看板只做复制，不写配置、不写审计。
- **策略版本与回滚**：插件每次启动/重载时把宿主传入的原始配置登记为一个策略版本（稳定序列化哈希去重：相同配置只刷新 `lastSeenAt`；配置变化才产生新版本，并记录相对上一版的 `changes`；最多保留 30 个版本）。历史存于 `DSH_HOME/storages/tools_access_history/versions.json`，可用 `DSH_TOOLS_ACCESS_HISTORY` 覆盖（`:memory:` 仅内存）。看板新增「策略版本」页签：可查看版本时间线、选中历史版本生成「当前 → 目标」的 diff 与完整回滚覆盖块并复制。**回滚不会自动改配置**，仍需把覆盖块粘贴到 profile 的 `cordis.patch.yml` 并重载 DSH。
- **全量审计接口**（只读、需已认证）：
  - `GET /api/tools-access/audit?page=1&pageSize=50&event=&decision=&tool=&sessionId=&q=&order=desc` —— 分页检索，`pageSize` 最大 200；返回 `total / page / pageSize / pageCount / order / entries / remediation`。
  - `GET /api/tools-access/audit/export?…` —— 按同一组筛选条件导出 `application/x-ndjson` 附件，不分页。
  - `POST /api/tools-access/apply-plan`（body `{ "seq": 12 }`）—— 按审计序号生成配置 diff 与完整覆盖块（`available / changes / diff / applyYaml / warnings / verification`）；只读，不修改配置。
  - `GET /api/tools-access/policy-versions` —— 策略版本列表（新 → 旧，元数据不含完整配置）。
  - `POST /api/tools-access/policy-versions/rollback-plan`（body `{ "id": "v2" }`）—— 生成回滚到指定版本的 diff 与完整覆盖块；只读，不自动应用。
