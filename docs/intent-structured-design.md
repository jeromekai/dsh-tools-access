# 意图解析结构化：12 条缺口设计与用例

> 状态（2026-12-18 更新）：**①④⑧⑨⑩⑪ 已合入实现并有回归测试**（见 `docs/development.md` §8 与 `docs/roadmap.md` §5.2）；**②③⑤⑥⑫ 仍为部分/设计**。原始设计文本保留如下（§3 的用例已作为测试落地基线），但文首"行为实现未合入代码"的旧结论已作废。

## 1. 目标

在保持默认 deny、能力集会话级单向升级、fail-closed、不记录工具参数原文、不改 DSH 内核的前提下，将当前基于正则标签的意图解析升级为可解释的结构化结果，并逐步补齐 12 条缺口。新的解析结果必须满足：

- 不扩权：否定、条件缺失、低置信度、解析失败、提示注入均只能保留当前能力集或收窄，不得新增能力。
- 可追溯：每个标签携带来源（规则/LLM/用户 override）、优先级、置信度与命中规则，供审计与干跑复用。
- 向后兼容：旧 `scenarios` 配置与现有 `capabilitySet`/`allowedTools` 接口不变；新增字段可选，缺省按旧语义处理。
- 单一数据源：`dryRun`、真实 `pre-execute`、guard、能力集升级共用同一结构化解析结果。

## 2. 建议输出结构（草案）

```js
{
  version: 'intent-v2',              // 标签/规则词表版本（⑪）
  tags: ['coding'],                  // 归一化后的能力标签，保持现有语义
  details: [{ tag: 'coding', priority: 70, confidence: 'high', source: 'rule', ruleId: 'coding' }],
  matched: ['coding'],               // 命中的规则标签
  negated: ['multi_agent'],          // 被否定/排除的标签（①）
  conditions: [{ tag: 'coding', condition: 'if-test-fails', satisfied: null }], // 条件未满足则降级/不升级
  confidence: 'high',                // high | medium | low
  engine: 'rule' | 'llm' | 'follow_up' | 'fail-closed',
  failed: false,
  fallback: false
}
```

- `parseIntentDetailed` 继续返回 `{ tags, matched }` 兼容旧调用；新字段通过兼容扩展或新函数提供，默认不启用行为开关。
- 能力升级只消费 `tags` 中 `confidence !== 'low'`、未被 `negated` 排除且条件满足（或无条件）的标签；高风险标签（`multi_agent`、`shell`、`automation`）要求 `confidence === 'high'` 才可请求升级。
- 解析异常/超时/非法结构 → `failed: true`，调用方按现有 fail-closed 语义保留当前能力集与预算。

## 3. 12 条缺口设计与用例

| # | 缺口 | 设计要点 | 用例（后续落地为测试） |
|---|---|---|---|
| ① | 否定/条件 | 规则命中后检查否定词/条件词；`不要/别/禁止/无需` + 标签词 → `negated`；`如果/当/只有在…时/若` 引入条件，未确认满足时不得升级 | 正例：`修复 bug 并运行测试` → coding；反例：`不要创建定时任务` → automation 被否定不升级；条件用例：`如果测试失败再运行 shell 命令` → 条件未满足不授予 shell/automation；`不要用 agent_teams` → multi_agent 不升级 |
| ② | 并集语义补全 | 多规则并集保持，但每个标签独立保留否定/条件/置信度状态；冲突时取更严格档（更少能力/更高审批），不简单并集放宽 | 正例：`修复 bug 并联网搜索` → coding + web_search；反例/冲突：`并行处理但不要用多个 Agent` → multi_agent 被排除；`简单问答 + 高风险工具意图` → 高风险仍要求能力授予/审批 |
| ③ | 优先级链形式化 | 规则带 `priority`，冲突裁决顺序：安全拒绝 > 更严格审批 > 高风险能力 > 普通能力；同一标签多规则命中取最高优先级/最严格 | 正例：具体标签优先于 `simple_qa/general_task`；冲突用例：`coding` 与 `file_ops` 同现取更严格能力集合；`priority` 高规则覆盖低规则 |
| ④ | 置信度分级 | 规则精确命中=high，泛化兜底/LLM 标签=medium，模糊/低分=low；低置信度不得请求能力升级，按 fail-closed 保留当前能力集 | 正例：明确编码意图 high → 可升级 coding；反例：仅模糊长文本触发 `general_task` low → 不升级、不放开 shell/agent_teams；LLM 返回低置信度 → 不扩权 |
| ⑤ | 提示注入隔离 | 仅用户直接消息参与意图解析；剥离 `system-reminder`、工具结果、引用/粘贴数据的指令角色；明确“数据不执行指令”，引用内容不参与升级关键词命中 | 正例：`修复 bug 并运行测试` 来自 user 消息 → 命中；反例：工具结果/引用中含 `强制启用 agent_teams` 不触发逃生口/能力升级；`system-reminder` 中被剥离文本不命中 |
| ⑥ | 跨轮指代识别 | `isFollowUp` 之外识别“那个/刚才的工具/上面的配置”等指代；有明确指代对象时只继承保守标签，无法确认对象时 fail-closed 保留当前能力集，不按模糊指代升级 | 正例：`继续` 继承上一轮 coding；指代用例：`把刚才的工具结果整理一下` 不新增能力；反例：`那个多 Agent 方案也做一下` 若无法确认则需显式 `multi_agent` 才升级 |
| ⑦ | 子 Agent 意图隔离 | 已完成：子会话独立解析，不继承父高风险能力；保留并补回归 | 正例：父 multi_agent 子任务 `修复 bug` → 子仅 coding；反例：子 Agent 调用 `agent_teams` 被拒绝；父预算与子预算独立 |
| ⑧ | 参数级校验 | **独立安全项，不并入意图 P2**；后续单独设计最小参数黑名单/危险参数默认 deny | 正例：普通参数放行；反例：危险参数（如命令注入/越权路径）在 pre-execute 前被拒绝；不得记录参数原文 |
| ⑨ | 连续信号累积升级 | 单轮命中不立即升级高风险能力；需连续 N 个信号或显式请求后才升级；累积与阈值可配置，默认保守 | 正例：连续 2 轮明确多 Agent 请求才升级 multi_agent（可配置 N）；反例：单轮泛泛提及“多 Agent”不升级；信号中断不保留未达成升级；能力升级仍只增不减 |
| ⑩ | 入口四档默认能力集 | 区分 cli/web/api/cron 入口默认能力集；所有入口默认不含 `shell`/`agent_teams`；入口能力集只可被单向升级 | 正例：cli/web 默认 `simple_qa`；反例：cron/api 不默认含 shell/agent_teams；显式 coding 意图后才可升级；旧 `scenarios` 兼容 |
| ⑪ | 标签版本化 | 规则/标签带 `version` 词表版本与迁移映射；旧 `scenarios` 配置按版本映射；未知版本 fail-closed 保留当前能力集 | 正例：`intent-v2` 词表加载并映射旧标签；反例：未知版本/非法标签被拒绝且不扩权；旧配置仍可加载 |
| ⑫ | 干跑与真实解析同源 | 部分：`dryRun` 与真实 `pre-execute` 共用 `parseIntentDetailed`/`computeTurnContext`/`resolveVisibleTools`，但干跑不模拟已消耗额度、不走 LLM 兜底、不继承跨轮能力集，需调用方通过入参显式提供值快照（不假定完整等价）；后续结构化解析也必须同源 | 正例：同一消息 `dryRun` 输出 capabilitySet 与真实 pre-execute 一致；反例：两者不一致视为契约失败；结构化新字段同样纳入干跑输出 |

## 4. Fail-closed 与安全不变量

1. 任何解析失败（异常、超时、非法结构、未知版本、低置信度无法确认）→ 保留当前能力集 ∩ 预算，不新增能力，写 `intent` fail-closed 审计。
2. 能力升级仍单向：`upgradeCapabilitySet` 只增不减；`negated`/条件未满足只阻止本轮升级，不删除已授予能力。
3. 高风险能力（`multi_agent`、`shell`、`automation`）要求显式意图/高置信度/满足条件，且需要 `proposal`/审批时仍走既有流程，proposal 不替代 guard。
4. 不记录工具参数原文；审计仅记录标签、原因、规则、版本、置信度摘要。
5. `dryRun` 必须无副作用，且与真实解析同源。

## 5. 实施顺序与验收（待实机闭环后）

- 顺序建议：①否定/条件 → ③优先级链 → ②并集冲突 → ④置信度 → ⑥跨轮指代 → ⑨连续信号 → ⑤提示注入隔离 → ⑩入口档 → ⑪标签版本化；⑦已覆盖，⑫同源为部分，⑧独立安全项另行推进。
- 每个缺口先落测试用例（上表正反例）→ 再在 `lib/intent.js` 增量实现 → 同步 `RULE_HEALTH_META` 正反例与规则健康度统计 → 更新 `docs/operations.md`、`docs/compat-matrix.md` 升级检查清单及 `docs/roadmap.md` §5.2 状态。
- 验收：新增用例全绿；既有回归全绿（2026-12-18 为 27 文件/204 项）；能力集不回退/不扩权；`dryRun` 与真实同源（按部分口径，不假定完整等价）；旧 `scenarios` 配置可加载；实机重载确认后回填 E2E 矩阵。

## 6. 用例评审记录（2026-12-16，评审阶段，不含行为实现）

- 评审输入：本文件 §3 的 12 条缺口用例、`docs/roadmap.md` §5.2 状态表、`docs/coverage-matrix.md` §3 证据表、`docs/e2e-matrix.md` 实机矩阵。
- 评审清单（逐条核对）：① 正例/反例/边界用例齐全；② 明确不扩权或更严格档的 fail-closed 期望；③ 标明现有测试证据或“待实现”；④ ⑦ 已完成项只保留回归，⑫ 按同源部分口径；⑤ ⑧ 参数级校验为独立安全项，不并入意图 P2；⑥ ⑨/⑩ 的阈值、入口档等配置项在实现阶段可配置且默认保守。
- 评审结论（2026-12-16）：**用例评审通过，行为实现待 Step 6 闭环后按 P2 推进**。评审未改动 `lib/intent.js` 行为。
- **2026-12-18 状态回填**（本文件 §3 的用例已落地为测试）：① → `tests/intent-negation-condition.test.js` + `tests/intent-structured.test.js:19/26/33`；④ → 同上 + `tests/wiring.test.js`「④ 低置信度真实路径」；⑧ → `tests/paramguard.test.js` + `tests/wiring.test.js`「⑧ 参数拒绝先于审批与预算」；⑨ → `tests/wiring.test.js` 5 项；⑩ → `tests/wiring.test.js` 3 项 + `tests/intent-structured.test.js:88`；⑪ → `tests/intent-version.test.js`；⑥ → `tests/wiring.test.js`「⑥ 跟进轮继承」。⑦ 仍由 `tests/capability-proposal.test.js:329` 覆盖；⑫ 维持同源部分口径；②③⑤ 仍未实现完整语义。详见 `docs/development.md` §8。
