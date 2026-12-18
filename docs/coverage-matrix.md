# 契约测试-缺口-E2E 覆盖矩阵

> 状态（2026-12-18）：单测/集成层 **33 个测试文件、248 项测试全绿**；**E2E 插件判定层已自动化**（`e2e-auto.mjs` 213 项断言 + `mutate-e2e.mjs` 37 个变异体）；**宿主实机链路已验证**（`live-check.mjs` PASS，2026-12-18T14:33Z）；`restrict` 频率 **measured-thin-sample / open**。本矩阵只映射现有证据；缺口编号与状态见 `docs/roadmap.md` §5.2，E2E 单元格见 `docs/e2e-matrix.md` §2–§4。下文出现的 "E2E blocked" 一律指**"模型是否在每个场景下都做出预期调用"**这一无法离线的部分。

## 1. 契约测试 → 缺口 / 机制

| # | 契约测试（`tests/capability-proposal.test.js`） | 覆盖能力/缺口 | 结论 |
|---|---|---|---|
| C1 | `:435` 契约：能力集会话单向升级、跨轮不抖动且会话隔离 | 能力集会话化 / ⑨ 部分 | 覆盖多轮简单→coding 单向升级、follow-up 不降级、会话隔离；**不覆盖** 连续信号累积阈值升级（⑨ 行为未实现） |
| C2 | `:476` 契约：统一上下文对象与各层判断同源（context/dryRun/pre-execute/guard/restrict） | 统一上下文 / ⑫ 部分 / A2 | 同源指共用 `parseIntentDetailed`/`computeTurnContext`/`resolveVisibleTools`，不等于完整等价；干跑不模拟额度消耗、不走 LLM 兜底、不继承跨轮能力集，需调用方通过入参显式提供；**R10 补：跟进轮还需 `options.previousIntentTags`，否则 `scenarios` 覆盖不生效**；E2E 实机仍 blocked |
| C3 | `:518` 契约：proposal 决策不替代 guard，未授予能力仍被拒绝 | proposal / guard 能力校验 / A4 | 覆盖低风险 `autoApprove` 不绕过 guard、未授予能力 deny、高风险 ask；与 `:199` 单测互补，非重复测试项 |
| C4 | `:558` 契约：LLM 意图兜底异常时 fail-closed，不扩权且保留已有能力 | fail-closed / A3 | 覆盖 LLM 兜底异常；输入读取异常由 `:259` 覆盖，两者合并为 fail-closed 维度 |

## 2. 机制维度 → 测试证据 → E2E 单元格

| 机制/风险点 | 测试证据（文件:行） | 对应 E2E 单元格（`docs/e2e-matrix.md`） | 状态 / 重复与漏测结论 |
|---|---|---|---|
| guard 能力维度 | `tests/capability-proposal.test.js:405` `checkCapabilityGuard`（enforce 拒绝 / warn 告警放行，人为不一致输入）；`tests/config.test.js:69` `capabilityGuard` 默认/合法值/回退；`tests/integration.test.js:185` 简单问答 guard/pre-execute 拒绝幻觉调用；`:214` 多 Agent guard 放行；`:233` `approvalMode=deny` 高风险拒绝；`:518` proposal 不绕过 guard | standard/PTC/minimal 的“简单问答”幻觉调用 `agent_teams` → guard/pre-execute deny 行；“多 Agent”proposal/guard 行；子会话无父 `agent_teams` 行 | 单测+集成双覆盖，无重复缺口；**E2E 实机未执行（blocked）**；参数级校验不在该项内（⑧ 独立安全项，见 §3） |
| 能力集会话化 | `tests/capability-proposal.test.js:435`（多轮升级/不抖动/隔离）、`:127`（入口默认不含 `agent_teams`、只增不减）、`:143`（scenarios 兼容映射）、`:242`（场景 capabilities 映射）、`:329`（子 Agent 不继承父高风险能力）、`:154`（`upgrade:false` 不扩权）；`tests/integration.test.js:456`（父子预算隔离）、`:214`（多 Agent 白名单）；`tests/wiring.test.js`（连续信号累积、入口档行为差异） | standard/PTC/minimal 的编码、自动化、多 Agent、子会话行；简单问答行（默认能力集） | 覆盖会话升级与会话隔离；**⑨ 连续信号累积、⑩ 入口四档默认能力集已实现并有接线级回归**；E2E blocked |
| proposal | `tests/capability-proposal.test.js:199`（能力未授予 deny、高风险 ask、低风险 `autoApprove` 可控、预算超限 ask/deny）、`:281`（`sessionBudget` 跨轮 + `onBudgetExceeded=ask` 转审批）、`:518`（不替代 guard）、`:349`（审计记录 `capability_grant`/`proposal` 不含参数原文）；`tests/integration.test.js:247`（超预算 pre-execute deny） | 多 Agent 行（`agent_teams` 高风险 → proposal/ask 或宿主拒绝）；预算超限场景（需在实机补测）；子会话行（不继承父能力） | 决策逻辑与审计均有覆盖；`autoApprove` 默认关闭已测；**proposal 实机 ask/deny 路径 E2E blocked** |
| 统一上下文 / fail-closed | `tests/capability-proposal.test.js:476`（契约同源）、`:154`（`computeTurnContext` 交集）、`:379`（`dryRun` 与升级后真实结果一致）、`:259`（读取意图输入失败 fail-closed）、`:558`（LLM 兜底异常 fail-closed）；`tests/ops.test.js:6/31/46`（dryRun 预测/审批/状态快照）、**R10（跟进轮 `previousIntentTags` 使 `scenarios` 覆盖生效）**；`tests/integration.test.js:513`（策略干跑与真实 pre-execute 一致，含场景与审批覆盖）、`:283`（follow-up 仅一次 LLM 且计预算）；`tests/intent.test.js:98`（LLM 兜底失败返回空标签） | 三类预设所有行的 `allowed_tools`、`capability_grant`、审计字段判定；`docs/e2e-matrix.md` §5 的 `dryRun`/真实一致性判定 | 单测链路完整，属有意分层（纯函数→集成→契约），非重复测试项；干跑同源为部分（见 ⑫）；**Phase 10 进程内多场景已验证 546 组逐工具比对（A/B 一致 546/546，诊断口径 D 暴露跟进轮 30/78 缺口），但实机 `dryRun`/`pre-execute` 一致性与 E2E 仍 blocked** |
| 审计无参数原文 | `tests/capability-proposal.test.js:349`（能力升级/proposal 审计无参数原文）；`tests/audit.test.js:5`（敏感参数剥离与截断）；`scripts/probes/e2e-auto.mjs`（断言组"审计脱敏"：审计全文不含 9 个参数类键名） | 所有行的“关键审计字段（无参数原文）”列 | 覆盖（单测 + E2E 断言双层）；宿主实机审计序列仍待重载后采集 |
| **E2E 矩阵（插件判定层）** | `scripts/probes/e2e-auto.mjs`：**213 项断言**覆盖 `docs/e2e-matrix.md` §1–§4 的 15 格（5 场景 × 3 预设）+ 跨格不变量；`scripts/probes/mutate-e2e.mjs`：**37 个变异体**验证断言非恒真（KILLED 24 / SURVIVED 0 / EQUIVALENT 3 / SABOTAGE-PASS 1）；`npm run test:e2e` / `npm run test:mutate`，退出码 0/1 | `docs/e2e-matrix.md` §2–§4 全部单元格 | **已自动化并已用变异测试验证**（2026-12-18）；变异测试发现并修复 3 个真盲区（审计脱敏弱断言、参数校验无 E2E 断言、无防误删） |
| **代码审查修复点** | `tests/review-regressions.test.js`（10 项）：分号不截断假设条件、`strictest` 的 `capabilities`/`allowTools` 取交集、交集为空 fail-closed、`denyTools` 仍取并集、`priority` 模式向后兼容；4 个防假修变异体（`src-sentence-bounds-includes-semicolon`、`src-strictest-caps-union`、`src-strictest-allowtools-union`、`src-paramguard-nullbyte-deadcode`）全部 KILLED | `docs/development.md` §11.9 | **2026-12-18 运行前审查**发现 6 个问题（2 个安全级）全部修复；修复本身也用变异测试验证过，不是"假修" |
| **实机链路（1 轮）** | `scripts/probes/live-check.mjs`：两阶段探针（`baseline` → 发 1 条消息 → `verify`），判定三条：restrict 事件（插件加载）、intent/route（pre-step）、tool_call（pre-execute），另含审计脱敏与 seq 单调防护；`tests/live-check.test.js` 8 项验证判定逻辑（缺任一类记录必 FAIL、泄漏 args 必 FAIL、seq 乱序必 FAIL） | `docs/e2e-matrix.md` §5.5、§6.2 | **已把实机验证从 15 格降为 1 轮**（约 6 万 token vs 90 万）；**边界**：证明"宿主→插件链路通了"，不证明"模型在每个场景下都会做出预期调用" |
| 审计 seq 完整性（R1） | `tests/audit-seq-race.test.js`（4 项：预置历史 + `void open()` + `record()`×2 不覆盖且 seq 从 max+1 连续；20 条并发不重号不乱序；重启单调续写；内存模式连续编号）；`tests/audit.test.js:34`（既有续写序号）、`:83`（打开失败降级） | 所有行的审计事件序列判定（`docs/e2e-matrix.md` §6.1 解除条件） | **代码层已修并覆盖，且已实机验证通过**（见 `docs/development.md` §6.6.2）；E2E 不再被审计 seq 阻塞，仅剩人工 GUI 执行 |
| 规则健康度 / 意图边界 | `tests/intent.test.js:109`（18 条规则表驱动正反例，参数化数据行）、`:130`（缺样例校验失败）、`:156`（多标签合并与 override）；`tests/capability-proposal.test.js:227`（规则健康度告警）；`tests/intent-negation-condition.test.js`（否定/条件/置信度）；`tests/intent-version.test.js`（标签版本化）；`tests/scenario-priority.test.js`（优先级链/场景冲突）；`tests/referential-inherit.test.js`（指代继承轮次）；`tests/policy.test.js`、`tests/registry.test.js`（工具策略/登记） | E2E 行的触发消息判定依赖意图解析；`e2e-auto.mjs` 逐格断言 `intentTags` | 规则正反例已覆盖；**①②③④⑤⑥⑧⑨⑩⑪⑫ 均已实现并有回归** |
| restrict 频率 / prefix cache | `tests/integration.test.js:267/329/343/356/402/441/486`（restrict 同步/重入/卸载/多门禁叠加）；`scripts/probes/measure-restrict-audit.mjs`（**真实审计数据**测量，空目录报 `no-data` 且 exit 3，不编数字） | `docs/e2e-matrix.md` §1.2 与每行 restrict 次数列 | 单测保证“集合变化才调用”；频率已实测但**样本仅 7 轮 / 2 会话**，状态 `measured-thin-sample` / open。17:2x 快照：当前版本 `restrict` **26** 次 = 冷启动 2 + 重载重复 18 + 集合变化 6（inbox 3 / tools-change 3）+ **多余触发 0**。**关键**：总数、额外均值、`tools-change` 都会随宿主重启漂移（15:55→16:31→17:2x 分别为 21/24/26），**只有冷启动 2、inbox 3、多余 0、轮次 7、会话 2 是稳定量**；业务引发开销约 **0.43 次/轮**（inbox 3 / 7 轮）。`seq=2069` 经逐项差集核对为合法 `tools-change`（仅少 `sidebar_open`），非多余。旧 8 轮模拟数据（0.25/0.375）**已作废**。详见 `docs/development.md` §6.6.5、`docs/evidence/2026-12-16/restrict-measure-v2.md` |
| Phase 9 compat 检测 | `tests/compat.test.js`（9 项，含降级源命中、两源皆不可用须标 `source:'none'`、config 服务优先、R9 自定义 packages 并集）；真机 `compat` 审计 `seq=2199`（`source:"started-bundles"`, `decision:"ok"`）、`seq=2202`（`decision:"warn"`, `conflicts:["@local/dsh-tools-access"]`）、`seq=2205`（还原后 `ok`） | `docs/e2e-matrix.md` 无单独格；`docs/compat-matrix.md` §1.2/§1.3/§1.4/§1.5 | **判定通过（路径级）**：检测确实执行、`warn` 分支真实触发、`conflicts` 可非空、恢复后基线干净。**R9 已修**：自定义 `compat.packages` 曾替换内置名单（fail-open），现为并集去重。**未覆盖**：profile 内无真实第三方同类门禁，共存场景未实测 |

## 3. 缺口补齐与漏测边界

| 缺口 | 当前证据 | 漏测/待办结论 |
|---|---|---|
| ① 否定/条件 | `tests/intent-negation-condition.test.js`（别人/别的 不误伤、叙述性「没有…」不误伤、跨分句假设条件、礼貌性假设、后置否定局限）、`tests/intent-structured.test.js:19/26/33` | 已实现并有回归；否定/条件只做**分句 + 整句**启发式，**不识别后置否定**（已固化成断言） |
| ② 并集语义补全 | `tests/scenario-priority.test.js`（`strictest` 逐维度合并：预算 min、审批 deny>ask、策略并集；默认 `priority` 保持向后兼容）、`tests/capability-proposal.test.js:143/242`、`intent.test.js:156` | 已实现：新增可选 `scenarioConflict: 'strictest'`；默认 `priority` 取最高优先级场景 |
| ③ 优先级链 | `tests/scenario-priority.test.js`（`TAG_PRIORITY` 与规则表一致、排序按 priority 降序、场景选择 multi_agent(75) 压过 coding(70)）、`tests/intent.test.js:109`、`policy.test.js:49` | **已修复真缺陷**：旧 `resolveScenario` 按词表顺序取首个命中，导致更严格场景被跳过 |
| ④ 置信度分级 | `tests/intent-negation-condition.test.js`（`effectiveIntentTags` 回退）、`tests/wiring.test.js`（真实路径不得授予 `general_task`、与 `dryRun` 同源） | 已实现并有回归：`safeParseIntent` 与 `dryRun` 同源取 `effectiveIntentTags` |
| ⑤ 提示注入隔离 | `tests/injection-isolation.test.js`（围栏代码块/`<blockquote>` 内指令不触发逃生口、行内代码不剥离、引用外指令仍生效）、`tests/intent.test.js:63` | **已修复真实逃生口漏洞**：围栏内「强制启用 agent_teams」此前会触发 escape |
| ⑥ 跨轮指代 | `tests/referential-inherit.test.js`（继承"被指代的那一轮"而非紧邻上一轮、跨多轮闲聊找回、只有泛化标签时退回、模糊指代不新增高风险、本轮否定仍生效、历史上限）、`tests/intent.test.js:54`、`tests/wiring.test.js` | **已修复真实缺陷**：旧实现继承紧邻上一轮，导致「coding → 闲聊 → 指代」丢掉 coding 及对应场景预算；仍不解析指代的具体对象（能力边界） |
| ⑦ 子 Agent 意图隔离 | `tests/capability-proposal.test.js:329`；`integration.test.js:456` | 已完成并有测试；E2E 子会话行仍 blocked |
| ⑧ 参数级校验 | `tests/paramguard.test.js`、`tests/paramguard-lookalike.test.js`（Unicode 同形字：全角/NFKC 不处理的分隔符、正常中文文件名不误杀）、`tests/wiring.test.js`（拒绝先于审批与预算、escape 不可绕过、审计不含参数原文） | 已实现并有回归；**独立安全项**；**不覆盖符号链接**（需文件系统访问，超出纯函数边界） |
| ⑨ 连续信号累积 | `tests/wiring.test.js`（首轮不升级/第二轮达标/显式请求豁免/同轮只计一次/信号中断清零）、`tests/signal-persistence.test.js`（跨进程清零是 fail-closed、持久化会引入预置 streak 的 fail-open 面） | 已实现并有回归；**计数按设计不持久化**（清零只会让升级更难） |
| ⑩ 入口四档默认能力集 | `tests/wiring.test.js`（api/cron 默认 deny 审批、cli/web 为 ask、显式配置覆盖入口默认）、`tests/intent-structured.test.js:88` | 已实现：四档差异体现在 `approvalMode`，能力集仍统一为 `simple_qa`（按设计不得默认含 shell） |
| ⑪ 标签版本化 | `tests/intent-version.test.js`（v1 别名迁移、未知版本在 4 个入口 fail-closed、版本字段进入审计形态） | 已实现并有回归；仅 `intent-v1 → intent-v2` 一档迁移 |
| ⑫ 干跑与真实解析同源 | `tests/ops-llm-snapshot.test.js`（`llmTags` 快照合并、高风险过滤、具体标签时不合并）、`tests/ops-llm-predict.test.js`（`predictLlmFallback` 四项判定 + 与 dryRun 联动）、`tests/ops-budget-simulation.test.js`（`simulateCalls` 额度序列、会话预算优先、不污染入参）、`tests/capability-proposal.test.js:379/476`、`tests/wiring.test.js` | **已升为完成**：额度序列、LLM 兜底判定与快照、跨轮能力集三项均覆盖；**唯一剩余差异是"不自动调 LLM"**，属刻意设计（纯函数/无副作用/不计费） |

## 4. 结论

- 四个重点维度（guard 能力校验、能力集会话化、proposal、统一上下文/fail-closed）均有契约测试 + 支撑单测/集成测试，分层互补，**未发现重复测试项**。
- **不再声称"无已知漏测"**（2026-12-16 更正）：此前该表述过强。实际存在以下**已知未覆盖点**：
  1. `parallel` 能力下 `agent_teams` proposal 误拒 —— 由批 1 修复并补测试，此前漏测；
  2. `defaultAction` 未生效 —— 由批 1 修复并补测试，此前漏测；
  3. LLM 兜底超预算仍升级能力 —— 由批 2 修复并补测试，此前漏测；
  4. 预算 ask 预留回滚 —— 由批 2 修复并补测试，此前漏测；
  5. 无 state fallback 绕过预算 —— 由批 3 修复并补测试，此前漏测；
  6. 显式放行绕过能力校验 —— 由批 3 修复并补测试，此前漏测；
  7. **`compat` 降级源**（`started-bundles`）—— 本轮新增能力，已补 3 项测试；
  8. **场景选择跳过更严格场景**（③）—— 2026-12-18 第二轮发现并修复，此前漏测；
  9. **围栏代码块内逃生口指令生效**（⑤）—— 2026-12-18 第二轮发现并修复，此前漏测；
  10. **Unicode 同形字绕过路径/命令黑名单**（⑧）—— 2026-12-18 第二轮发现并修复，此前漏测；
  11. **指代轮继承了错误的轮次**（⑥）—— 2026-12-18 第三轮发现并修复，此前漏测；
  12. **仍未覆盖**：`compat` 命中真实同类门禁的 `warn` 分支（无插件可装）；`restrict` 频率的多样本统计（仅 7 轮）；符号链接绕过（需文件系统访问）；指代的具体对象解析（需语义理解）。
- 显式 open/blocked：E2E **宿主实机层**（`docs/e2e-matrix.md` §6.2）与 Phase 9/10 重载确认、restrict 实机频率；**插件判定层已由 `scripts/probes/e2e-auto.mjs` 的 184 项断言覆盖**。缺口 ①②③④⑤⑥⑧⑨⑩⑪⑫ 均已实现并有回归，剩余为**能力边界**（指代对象语义、符号链接）与**设计约束**（干跑不自动调 LLM、信号不持久化）。
- 回归命令：
  - 单测/集成：`node --test tests`（33 个测试文件、248 项全绿）
  - E2E 断言：`node scripts/probes/e2e-auto.mjs`（213 项断言，退出码 0/1）
  - 变异测试：`node scripts/probes/mutate-e2e.mjs`（37 个变异体，验证断言非恒真）
  - 实机探针：`npm run live:baseline` → 发 1 条消息 → `npm run live:verify`
  - 全部离线：`npm run test:all`
