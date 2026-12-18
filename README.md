# dsh-tools-access

> 按意图自动开放工具，带每轮预算、高风险审批与完整审计。
>
> **一句话**：模型不再"想调什么就调什么"——它只能调用当前意图允许的工具，且每次调用都计入预算、留下审计记录。

DeepSeek Harness 插件。默认拒绝高风险工具，按用户意图动态计算可见工具集。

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
| **完整审计** | 意图、决策、理由、预算余量落 `storageDomain`；**不记录参数原文** |

## 与同类插件的差异

DSH 市场里有 1000+ 个门禁/权限类插件，多数只做其中**一件**。本插件是三合一：

- 只做裁剪 → 模型看不到工具，但幻觉调用仍可能绕过
- 只做拦截 → 模型看到全部工具，选择成本没降
- 只做审计 → 事后才知道，无法阻止

**本插件同时做裁剪 + 拦截 + 审计，且三者共用同一份 `allowedTools`**（单一数据源，不会出现"裁剪说允许、拦截说拒绝"的分歧）。

## 安装

**方式 1：本地目录（开发）**

```json
// profile 的 package.json
"dependencies": { "@kaijerome/dsh-tools-access": "link:E:/path/to/dsh-tools-access" },
"dsh": { "profile": { "bundles": [..., "@kaijerome/dsh-tools-access"] } }
```

**方式 2：npm**

```powershell
pnpm add @kaijerome/dsh-tools-access
```

然后在 profile 的 `dsh.profile.bundles` 里加入该包名，重载 DSH。

## 快速开始

默认配置即可用（默认拒绝高风险工具）：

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

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 设计原则

1. **默认拒绝**：未明确允许的一律拒绝
2. **单一数据源**：`restrict`/`pre-execute`/`guard`/`dryRun` 共用同一份可见集
3. **fail-closed**：解析失败、低置信度、未知版本 → 保留当前能力，不扩权
4. **不记参数**：审计只记规则 id 与字段名，不回显参数值
5. **逃生口是用户权利**：显式"强制启用 X"可覆盖自动路由，但会进审计，且不能绕过参数校验

## 测试

```powershell
npm test          # 单测/集成：34 文件 / 260 项
npm run test:e2e  # E2E 矩阵：213 项断言
npm run test:mutate  # 变异测试：41 个变异体，验证断言非恒真
```

**为什么有变异测试**：断言可能写错，或覆盖的代码路径没被执行——那样它会永远绿。变异测试主动把代码改坏，看断言是否变红。当前 37/41 KILLED（4 个等价变异已论证）。

## 实机验证

不需要跑 15 格。插件判定逻辑已被自动化覆盖，实机只需证明"宿主→插件"链路通：

```powershell
npm run live:baseline    # 发消息前记录基线
# 在 GUI 发一条消息，让它调一次工具
npm run live:verify      # 自动判定 3 条：restrict / intent-route / tool_call
```

退出码：`0` 通过 / `1` 失败 / `3` 还没发消息。

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) — 功能与配置详解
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
