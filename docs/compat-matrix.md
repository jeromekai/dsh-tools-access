# 多门禁插件共存矩阵（Phase 9）

> 状态：2026-12-15 建立；**2026-12-16 修正检测键语义（R6）**。本插件默认 `compat: warn`：检测到同类门禁时只告警，不自动停用或接管其他插件。

## 1. 检测方式

- 通过只读 `config` 服务的 `resolveConfigByPackage(key)` 检查已知同类门禁包是否已有同步配置；检测名单见 `lib/compat.js` 的 `KNOWN_GATE_PACKAGES`，可用 `compat.packages` 覆盖。
- 包名特征匹配（`dsh-tool-gate`、`dsh-toolgate`、`dsh-tool-visibility`、`dsh-claw-gate`、`dsh-gov` 及常见作用域前缀）。
- 启动时检测一次，输出日志并写 `compat` 审计事件；修改插件或配置后需重载本插件。
- 检测名单之外的同类插件无法识别，此时请通过 `compat.packages` 显式补充包名。

### 1.1 R6：`resolveConfigByPackage` 的键约定存在矛盾表述（**未验证**，2026-12-16）

**结论：这是一个"待查清的不确定性"，不是已证实的缺陷。代码未因此改动。**

已归档的代码层观察（仅陈述文件里有什么，不推断运行时语义）：

1. `dsh-client-modules` 的浏览器侧有一处 `ClientModuleSystem`，其 `applyConfig(manifest)` 用 `this.synced.set(row.id, …)` 建表，`resolveConfigByPackage(packageName)` 用 `this.synced.get(packageName)?.config` 查询。
2. 该实现内部 docstring 写 `@param packageName - graph row id`。
3. 公开 API 文档（`ctx.config` — `SyncedConfigService`）写 `@param packageName - package name of the graph row`。
4. `parseBootManifest` 中 `plugins.push({ id: row.id, … })`，`row.id` 取自 boot graph entry。

5. 本 profile 的 `--dump-config` 合成树中，243 条条目的 `- id:` 与 `name:` **全部不同**（0 条相等），如 `@kenz1117/dsh-engram` → `dsh-engram`、`billion-context` → `bili-native`。对照表：`docs/evidence/2026-12-16/dump-id-vs-name-20261216.tsv`。

**为什么这些不足以定论**：第 1–4 项全部是**浏览器（Client）侧**代码，第 5 项是 `--dump-config`（profile 合成树）的 loader 条目 id，两者不是同一数据结构。本插件运行在宿主侧、通过 `ctx.get('config')` 取服务，它拿到的对象是否即上述实现、键究竟是包名还是 loader id，**均未验证**。

**一次真实宿主实测（仅此一条可作证据）**：在独立 `DSH_HOME` 的 headless profile 中插入只读探针插件，在 `apply()` 内读取 `ctx.get('config')`：

```
{ "hasGet": true, "serviceType": "undefined", "serviceKeys": null, "hasResolve": false }
```

9 个候选键（包名、去 scope 名、loader 行 id）全部返回 `undefined`。**结论：headless 宿主中该服务不存在，`detectConflictingPlugins` 在守卫处直接返回 `[]`——即检测静默不执行。** desktop profile 未做同类实测，不据此推断。

**代码现状（未改）**：`lib/compat.js` 维持原样，按 `compat.packages` 中的包名逐个调用 `resolveConfigByPackage(pkg)`；服务缺失时返回 `[]`。曾一度引入"多候选键 + `rowIds` 映射"的改动，因依据不足已完整回退，`lib/config.js` 与 `tests/compat.test.js` 同步复原。

**对 Phase 9 的结论**：既然服务在至少一种宿主形态下不存在、且键约定未验证，"启动无 `compat` 告警"不能证明"无同类门禁共存"。Phase 9 要通过，必须**正面证明检测实际执行且能命中**（如临时装同类门禁观察是否告警）。详见 `docs/development.md` §6.3 R3。

### 1.2 Phase 9 正向测试实机结果（2026-12-16 首轮，**当时结论：检测无法执行**；降级方案见 §1.3）

按"正面证明检测执行且能命中"的要求做了受控正向测试，结论是**检测在 desktop 宿主中根本不执行**，因此 Phase 9 **不能**判通过。

**测试设计**

- 基线：审计域中 `event:"compat"` 记录数 = **0**（2192 个条目全部扫过）。
- 正向注入：在 profile `cordis.patch.yml` 追加**完整配置**（profile patch 的 `config` 是整体替换而非合并，故必须写全 `defaultAction/unknownTools/llmFallback/approvalMode/budget`，否则字段会丢），把 `compat.packages` 指向 profile 中**确实存在 config** 的两个候选：
  - `better-sidebar`（`dsh-better-sidebar` 的 graph row id，patch 中 `- id: better-sidebar`）
  - `dsh-better-sidebar`（该插件包名）
  - 二者在 profile 中都带 `agentOpenTools: true`，故**任一键命中即可证明检测可用**。
- 若检测路径可用，必然自我命中并写出 `event:"compat"`。

**执行过程与结果**

| 步骤 | 时间 | 结果 |
|---|---|---|
| 写入正向配置 | 14:09:54.805 | 用字节级写入（`UTF8Encoding($false)`，无 BOM） |
| 宿主自动重新应用 | 14:09:57.4xx（约 **2.6 秒**后） | 新增审计 `seq=2193/2194`（`restrict`/`initial`）、`seq=2195`（`discovery`） |
| 检查 compat 事件 | — | **无** `event:"compat"` |
| 插入只读探针插件（`p9-probe`） | 14:11:48.5xx | 在真实 desktop 宿主 `apply()` 内读取服务 |
| 恢复原配置 | — | 字节级还原，SHA 与备份一致；随后又一次重新应用（`seq=2196-2198`），仍**无** compat 事件 |

**探针实测（决定性证据）**

探针 `apply(ctx)` 在真实 desktop 宿主内执行，结果（`docs/evidence/2026-12-16/p9-probe-result-desktop-host.json`）：

```json
{ "ctxHasGet": true, "configType": "undefined", "configKeys": null, "hasResolve": false }
```

12 个候选键（`dsh-tools-access` / `@local/dsh-tools-access` / `tools-access` / `better-sidebar` / `dsh-better-sidebar` / `dsh-engram` / `@kenz1117/dsh-engram` / `dshmarket` / `dsh-market` / `billing-context` / `billion-context` / `bili-native`）**命中数 0 / 12**，全部返回 `undefined`。

**判定（2026-12-16 首轮，已被同日降级方案部分推翻，见 §1.3）**

1. `ctx.get('config')` 在 desktop 宿主为 **`undefined`**，`resolveConfigByPackage` **不存在**。
2. 首轮实测时 `lib/compat.js` 的守卫会**直接短路返回 `[]`** —— 即检测**从未执行**。
3. 因此"启动无 `compat` 告警"**不能**作为"无同类门禁共存"或"无误报"的证据。
4. 首轮结论：Phase 9 **因宿主不提供 config 服务而无法执行**。

**与键约定问题（R6）的关系**：本次测试同时覆盖了 row id（`better-sidebar`）与包名（`dsh-better-sidebar`）两种键，**两者都查不到**——但根因不是键名错了，而是**整个服务不存在**。所以 R6 的"键约定"疑问在 desktop 宿主下**无法通过实测分辨**（服务缺失掩盖了键差异）。

**证据**（`docs/evidence/2026-12-16/`）：`p9-probe-result-desktop-host.json`、`p9-probe-index.js`。

### 1.3 降级数据源实现与真机验证（2026-12-16 同日，**检测已可执行**；正向命中见 §1.4）

针对 §1.2 的问题实现了降级路径，并已在真实 desktop 宿主验证。

**新增能力**

| 函数 | 作用 |
|---|---|
| `detectFromStartedBundles(startedBundles, packages)` | 用 `profileContext.startedBundles` 做包名级匹配 |
| `diagnoseCompatDetailed(sources, compatConfig)` | 返回显式 `source`：`config-service` / `started-bundles` / `none`；两源皆不可用时 `level='none'` + 可操作说明，**禁止伪装成"无冲突"** |

`index.js` 每次激活都写一条 `compat` 审计并带 `source`；检测执行且无冲突时写 `decision:'ok'`，使"检测过"有据可查。

**真机证据**（`docs/evidence/2026-12-16/compat-event-seq2199-started-bundles.json`）：

```json
{ "seq": 2199, "event": "compat", "decision": "ok", "mode": "warn",
  "source": "started-bundles", "conflicts": [],
  "reason": "compat 检测已执行，未发现同类门禁插件" }
```

同期 `audit-snapshot.mjs verify` 五项判据全 true（2198 → 2201 文件、maxKey 前进、历史零改动、无覆盖、无回退）。

**降级源的局限（必须与结论一起读）**

1. 只覆盖 `dsh.profile.bundles` 列表，**不含** patch `- insert:` 插入的条目；
2. 只反映"列表里有"，**不反映**运行时启停（`disabled` 条目仍会列出）；
3. 不提供 graph row id，只能做包名级匹配。

**Phase 9 结果**

§1.3 只证明"**检测会执行且能报告无冲突**"。§1.4 补做正向命中后，`warn` 分支已真实触发（`seq=2202`，`conflicts` 非空），还原后回到 `ok`（`seq=2205`）。⇒ **判定通过（路径级）**。

- 已覆盖：检测确实执行、`warn` 分支可达、`conflicts` 能非空、告警不接管其他插件、恢复后基线干净。
- **未覆盖**：profile 的 12 个依赖中 `isGatePackage` 判定同类门禁数量为 **0**，"与真实第三方门禁共存时是否正确告警/误报"未实测。
- 数据源限定：仅 `started-bundles`，不含 patch `- insert:` 条目与运行时启停。

**下一步（已实施，见 §1.4）**：若要在无同类门禁可装的情况下验证命中路径，可给 `compat.packages` 临时加入一个**在 `startedBundles` 中确实存在**的包名，使降级源必然命中，以此证明"命中分支"可用——但**这不能替代真实同类门禁的验证**，只能证明代码路径通畅。

### 1.4 正向命中真机验证（2026-12-16 15:33，**判定通过：路径级**）

在 desktop profile 的 `cordis.patch.yml` 末尾临时追加 `- id: tools-access` 覆盖块，把 `compat.packages` 设为 `["@local/dsh-tools-access"]`；宿主约 10 秒后自行重新 apply，**未重启 DSH**。

| seq | event | decision | source | conflicts |
|---|---|---|---|---|
| 2202 | compat | **warn** | started-bundles | `["@local/dsh-tools-access"]` |
| 2205 | compat | ok | started-bundles | `[]`（从备份还原后） |

`reason` 原文含 `检测到同类门禁插件：@local/dsh-tools-access` 与降级源说明后缀。还原后 patch SHA 与备份 `AE6A21AC…84A0EAC` 一致；`dsh.profile.bundles` 12 项未变，**插件未停用或接管任何其他插件**；审计 `seq ≤ 2201` 的历史零改动。

**通过口径与残留**

- 满足"正向配置能触发 `compat` 事件 ⇒ 检测确实执行且路径可用"，**Phase 9 判定通过（路径级）**。
- 仍是**路径验证，不是场景验证**：命中项是配置里显式写入的本插件包名，profile 无真实第三方同类门禁（12 依赖 `isGatePackage` 全 false）。"与真实门禁共存时是否正确告警"未覆盖。
- 仅覆盖 `started-bundles` 数据源，不含 patch `- insert:` 条目与运行时启停。
- **日志行未采到**（DSH `logs` 目录为空，`logger.warn` 走 DevTools 控制台），仅审计 `reason` 有据。

证据：`docs/evidence/2026-12-16/phase9-positive-hit-20261216/`。

### 1.5 R9：自定义 `compat.packages` 的 fail-open（**已修**）

**问题**：`normalizeCompatConfig` 原先在传入 `packages` 时**完全替换**内置 `KNOWN_GATE_PACKAGES`，而非合并。

```js
// 修复前
const packages = Array.isArray(obj.packages)
  ? obj.packages.filter(...)      // 内置 6 项全部丢失
  : [...KNOWN_GATE_PACKAGES];
```

**后果**：只要写一个自定义包名，`dsh-tool-gate`/`dsh-toolgate`/`dsh-tool-visibility`/`dsh-claw-gate`/`dsh-gov` 全部不再被检测，而审计仍写"检测已执行、未发现同类门禁"——这是 fail-open，结论与真实情况相反。

**离线实测**（直接 `import` `lib/compat.js`，未启动 DSH，`startedBundles` 含 `dsh-tool-gate`）：

| 配置 | conflicts | 真实门禁是否被检出 |
|---|---|---|
| `{ mode: 'warn' }` | `["dsh-tool-gate"]` | 是 |
| `{ mode: 'warn', packages: ['@local/dsh-tools-access'] }` | `["@local/dsh-tools-access"]` | **否（漏检）** |

**修复**：内置名单与自定义项取**并集并去重**。新增测试 `R9：自定义 compat.packages 不得让内置门禁名单失效（fail-open 修复）`，先红（`内置同类门禁不得因自定义 packages 而漏检：dsh-tool-gate`）后绿。测试基线 112 → **113**。

**对 §1.4 的影响**：那次正向命中用的 `packages: ["@local/dsh-tools-access"]`，修复后会同时纳入内置名单；因当时 profile 无真实门禁，`conflicts` 仍只有自定义那一项，结论不变。

**仍未覆盖**：真实第三方门禁共存场景。`isGatePackage` 对当前 12 个依赖全 false（已用宿主 Node 逐包复算确认），profile 里确实没有可命中的真实门禁。

### 1.6 宿主重启后的独立复验（2026-12-16 16:30，**复现成功**）

§1.4 那次（15:33）之后，16:26 曾因宿主退出导致复验无载体（改 patch 后 8 分钟无新增审计，patch 已字节级还原）。16:29 用户重启宿主（6 进程，16:29:23–16:29:29），插件激活写出 `seq=2209`（`ok`）作为新基线。

16:30 在宿主运行状态下**不重启**重做一次：

| 步骤 | 结果 |
|---|---|
| 基线 | 2211 文件 / maxKey 2211 / patch SHA `AE6A21AC…84A0EAC` |
| 注入（SHA `4142252B…EE7A6`，与 §1.4 完全相同） | 3 秒后自动重新应用 |
| **命中** | **`seq=2212` `decision:"warn"`、`source:"started-bundles"`、`conflicts:["@local/dsh-tools-access"]`** |
| 字节级还原 | size 9085、SHA `AE6A21AC…84A0EAC`、无 BOM、CR 0 |
| 回到基线 | `seq=2215` `decision:"ok"`、`conflicts:[]` |

五项完整性校验全 **true**（`historyUnchanged` / `fileCountIncreased` / `noKeyRegression` / `noOverwriteOfExisting` / `noGap`，2211 → 2217）。`bundles` 仍 12 项未变。日志行**仍未采到**（`logs` 目录为空，`logger.warn` 只走 DevTools 控制台）。

⇒ 两次独立成功（15:33、16:30）+ 一次因宿主退出无载体（16:13），结论一致。判定维持**通过（路径级）**。

证据：`docs/evidence/2026-12-16/phase9-retest-20261216T0830Z/`。

## 2. 同类插件与重叠能力

| 同类插件 | 主要能力 | 与本插件的重叠 | 共存风险 | 建议 |
|---|---|---|---|---|
| `dsh-tool-gate` / `@suntion/dsh-tool-gate` | 关键词规则、请求前裁剪、按插件管理 | restrict、策略判断 | 双重裁剪导致工具面过窄；关键词策略不一致 | 保留一方；需要自动意图路由时保留本插件 |
| `dsh-toolgate` | guard 兜底、按分组管理、预算估算 | guard、分组、预算 | 双重 guard 拒绝；预算口径不一致 | 保留一方或明确以本插件为准 |
| `dsh-tool-visibility` | 请求前隐藏工具 | restrict | 两层 deny 取并集，工具面可能过窄 | 只保留一方 |
| `dsh-claw-gate` | pre-execute、一次性审批、审计 | 审批、审计 | 重复审批/重复审计事件 | 只保留一个审批来源 |
| `dsh-gov` | 审计、费用/预算治理 | 审计、预算 | 费用口径与预算重复计算 | 二选一或明确口径 |

## 3. 模式语义

- `off`：关闭检测；不读取任何数据源，不输出日志或 `compat` 审计事件。
- `warn`（默认）：检测到同类门禁时输出启动告警并写 `compat` 审计事件（`decision:"warn"`）；未检测到冲突但**检测确实执行过**时写 `decision:"ok"` 事件（带 `source`）；两源皆不可用时写 `decision:"none"` 事件并说明"无法检测"。不修改其他插件，不改变本插件策略。
- `merge`：显式接受共存，输出声明并写 `compat` 审计事件（`decision:"info"`）；**不会停用或接管其他插件**，多门禁 deny 仍取并集。
- 如需真正“接管”，请由用户在 GUI 或通过 `plugin_manager` 停用其他门禁插件；本插件不会自行操作其他插件。

**数据源优先级（2026-12-16 起）**：`config-service`（首选）→ `started-bundles`（降级）→ `none`（无法检测）。审计 `source` 字段标明实际使用者，运维可据此判断结论强度。

## 4. 共存规则

- `restrict` 是分层叠加：各插件 deny 取并集；本插件卸载时只释放自己注册的 restrict/guard（已由集成测试验证）。
- `guard` 只能拒绝不能放行：其他门禁的 guard 仍会生效，`merge` 不能屏蔽对方门禁。
- DSH 原生权限预设（沙箱/审批）属于另一层：本插件只负责工具白名单、预算与审计；宿主审批为 `never` 时 `ask` 由宿主拒绝（C1）。
- 任何插件组合下，工具最终可用集均为各层限制的交集；如需唯一策略来源，请停用其他门禁。

## 5. 验证与回滚

- `tests/compat.test.js`（8 项）：配置规范化、包名特征识别、模拟 `config` 服务检测、`warn`/`merge`/`off` 诊断、启动告警输出；**新增**降级源命中、两源皆不可用须标 `source:'none'`、`config` 服务优先。
- `tests/integration.test.js`「多门禁叠加」：外部 restriction 与本插件 restriction 并存，卸载本插件只释放自身层。
- 回滚：将 `compat` 设为 `off` 或停用本插件；其他门禁插件不受影响。
- **真实环境验证状态（2026-12-16）**：
  - 已证明：`config` 服务在 desktop 宿主不存在（§1.2 探针，12 候选键 0/12 命中）；降级源 `started-bundles` 在真机执行并写出 `decision:"ok"` 审计（§1.3，`seq=2199`）。
  - 已证明（§1.4 正向命中）：`warn` 分支真实触发，写出 `decision:"warn"` 且 `conflicts:["@local/dsh-tools-access"]`（`seq=2202`）；还原后回到 `decision:"ok"`（`seq=2205`）；插件未停用/接管其他插件。
  - **未证明**：与真实第三方同类门禁共存时的告警正确性/误报率。当前 profile 无任何同类门禁插件（`isGatePackage` 对 12 个依赖全为 false）。
  - 因此本文件 §6 升级检查清单中的 "compat 特征" 项按**路径级**记为已验证，实机共存场景仍待有真实门禁时补测。

## 6. 升级检查清单（Phase 12A）

- [ ] 扩展点签名：`agent/inbox/inserted`、`agent/pre-step`、`tools/pre-execute`、`tools/result`、`tools/change`、`ctx.tools.guard()`、`ctx.tools.restrict()` 参数与返回值未变。
- [ ] 能力集：入口默认能力集、会话内单向升级、`scenarios.capabilities` 兼容映射、fail-closed 行为经测试验证。
- [ ] 可见工具交集：`restrict` / `pre-execute` / `guard` / `dryRun` 共用 `resolveVisibleTools` 结果一致；`restrict` 仅在集合变化时调用。
- [ ] proposal 与预算：`proposal.autoApprove` 默认关闭；`onBudgetExceeded`、`sessionBudget`、`turnBudget` 语义符合预期；proposal 不绕过 guard。
- [ ] 审计字段：`capability_grant`、`proposal`、`visible_reason`、`deny_reason` 可回溯“输入→能力集→暴露→proposal→决定→费用”，且不含参数原文。
- [x] compat 特征：同类门禁包检测、`warn`/`merge`/`off` 语义与本插件只释放自身 restrict/guard 的行为未变（`tests/compat.test.js` 8 项 + 真机路径级正向命中 `seq=2202`/`2205`，见 §1.4）。**残余**：真实第三方门禁共存场景未实测。
- [ ] 元工具网关：维持暂缓（单一来源与依据见 `docs/DETAIL.md`「已知限制」），不得实现绕过 `restrict` 的转发。
- [ ] 回归：`node --test tests/*.test.js` 全部通过；`restrict` 调用次数与 prefix cache 影响有测量记录。
- [ ] 实机：重载后 `compat` 无告警/误报（**已达成**：`seq=2205` `decision:"ok"`、`conflicts:[]`），`dryRun` 与真实 `pre-execute` 一致（**未达成**，Phase 10 仍 open）。
