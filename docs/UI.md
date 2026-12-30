# Ai工具门禁看板

插件内置的只读可视化界面，直接加载在 DSH Web / Desktop 中。它把“AI 调用了哪个插件的哪个工具、为什么能或不能调用、额度还剩多少”翻译成普通用户能看懂的话；不替代配置，也不替用户批准高风险调用。

![Ai工具门禁看板总览](assets/overview.png)

> 本文截图由真实客户端 bundle 在隔离预览页使用**合成示例数据**渲染，不代表任何真实会话或实际策略结果。

## 先让普通用户看懂

### 插件启用，不等于模型可以随意调用

用户安装多个插件时，插件通常是启用状态，但“启用”只代表工具完成注册。工具能否出现在模型面前、能否真正执行，还要经过以下判断：

1. 本轮 `allowedTools` 是否包含它，即会话可见范围、来源和任务意图判断。
2. 是否命中显式拒绝规则，或需要用户审批。
3. 参数守卫是否通过，本轮预算或会话额度是否足够。
4. 执行时的能力校验与最终放行检查。

因此，看板首先用一条“使用前须知”告诉用户：**AI 只能在当前会话开放的范围内选择工具，第三方插件的工具不会因插件启用就自动可用。**

### 哪些工具默认可用

| 来源 | 来源标签 | 默认策略 | 例子 |
|---|---|---|---|
| DSH 自带模型工具 | DSH 内置 | 除管理类 `plugin_manager` 外默认放行 | `read`、`write`、`apply_patch`、`pwsh`、`web_search`、子 Agent、定时任务 |
| Billion Context | 上下文压缩 | 默认放行 | `compress`、`decompress`、`search_context`、`acp_status` |
| Engram | 上下文记忆 | 默认放行 | `engram_search`、`engram_save`、`engram_memory` |
| 其他已登记扩展 | 第三方插件 | 需要命中任务意图与能力，高风险仍需审批 | `x_search`、`read_page`、`agent_teams`、`cua*`、MCP 工具 |
| 无法确认来源 | 尚未登记 | 默认拒绝 | 不在登记表中的工具名 |

“默认放行”只跳过“先猜中意图标签”这一步，不代表绕过安全措施：

- 显式拒绝或禁用优先于默认放行。
- `requiresApproval`（高风险操作）、允许或拒绝的入口审批档位继续生效。
- 参数守卫、本轮预算、会话额度、当前可见工具清单继续生效。
- 放行后进入执行阶段，不再因缺少多 Agent、自动化等意图标签被能力校验二次拦截；没有进入本轮可见清单的内置工具仍不可调用。

工具清单用“可以直接用 / 需批准 / 未放行”描述当前会话的状态，用“常用工具”标记上述三类默认放行来源。点击筛选或搜索即可看清原因，不需要读规则 id。

### 调用了哪个插件的哪个工具

工具清单点选色块后的详情区和调用记录的每一条来源行都会显示：

- **工具名**：AI 尝试调用的工具（例如 `compress`、`x_search`）。
- **谁提供的**：来源标签（如“上下文压缩”）与插件名称（如 `Billion Context`）。
- **插件 id**：插件代码标识（如 `billion-context`、`@liustack/modsearch`）。
- **当前结果**：放行、需批准、未放行或已拦截；调用预演也沿用同一套归属和说明。

调用详情还会把该次调用的来源完整保存并展示。普通用户先看“这次调用来自 Billion Context 的 compress”“为什么会这样处理”，需要排查时再展开“命中的规则 · 技术信息”与原始脱敏 JSON。

**归属边界**：DSH 自带的 `ctx.tools.register` 只把工具名和定义放入注册表，不携带动态 owner 元数据。看板根据内置工具名单、已知上下文/记忆插件与工具名称映射判断来源；`registryOverrides` 不能借 `dsh-tool-*` 前缀冒充内置工具。无法确认的归属一律保留为“尚未登记”，不会猜测。若第三方插件注册了不在已知映射中的工具，它会作为第三方扩展或尚未登记显示，而不是伪称已准确识别安装包。

## 五个视图

| 视图 | 回答的问题 | 主要交互 |
|---|---|---|
| **总览** | 现在有哪些工具、哪些会话正在运行，常用工具和额度情况如何？ | 看使用前须知与四项统计；点选会话切换“当前会话”；会话面板加高展示更多进行中的会话；最近调用去重后只保留少量不同结果，底边与“工具来自哪里”对齐；安全防护右上角可点开查看已开启的防护明细；从焦点会话跳到工具清单或调用预演 |
| **工具清单** | 有哪些工具、谁提供的、用来做什么、当前会话能不能用？ | 按名称、插件名、插件 id 或用途搜索；用图形块按使用情况与来源筛选；切换当前会话；在固定高度的图谱里按插件查看色块，点选后看完整信息 |
| **调用预演** | 如果我对 AI 说这句话，它可能在做什么、哪些工具可以直接用或需要批准？ | 输入假想请求或点示例；左右卡片底边对齐；用图形块按结果筛选；结果按可以直接用 / 需要批准 / 未放行分成色块岛；`Ctrl / ⌘ + Enter` 提交 |
| **调用记录** | 刚才 AI 尝试调用哪个工具的什么工具，结果怎样，为什么？ | 用分布条和图例按类别筛选；相同结果去重后以双列色块展示并标明重复次数；点选后右侧看来源卡、自然语言原因和脱敏技术信息；左右卡片底边对齐 |
| **策略版本** | 最近生效过哪些策略配置、每次改了什么、如何回到旧版本？ | 查看版本时间线（创建时间、最近生效、相对上一版变更数与指纹）；选中版本后点「生成回滚覆盖块」，查看与当前生效配置的 diff、字段级变更和可复制的完整覆盖块；只生成建议，不写配置 |

![工具清单](assets/tools.png)

![调用预演结果](assets/simulate.png)

![调用记录详情](assets/audit.png)

### 状态与文案

- **允许 / 可以直接用 · 绿**：当前策略下允许调用。界面不会把“预演允许”说成“已经执行”。
- **待批准 / 需批准 · 琥珀**：需要用户确认后才可能执行。预演与看板不会触发审批。
- **已拦截 / 未放行 · 红**：显式拒绝、缺少任务意图、来源未知或额度不足。
- **警告 · 琥珀**：例如预算达到提醒阈值。
- **标签同时使用文字与图标**，不只靠颜色传递含义。

宿主原始规则 id 与技术原因保留在数据中，界面把它转成面向普通用户的说明：

| 内部情况 | 界面说法 |
|---|---|
| `baseline-allow` | “上下文压缩属于常用工具，默认通过任务判断；高风险操作仍需你批准。” |
| `approval-ask` / `approval-mode` | “这项操作需要你批准后才会执行。” |
| `intent` / `capability_mismatch` | “需要……能力 / 使用场景，当前会话没有开放。” |
| 来源未知或未登记 | “这个工具的来源尚未确认，默认不开放。” |

调用记录中的“为什么会这样处理”按事件给出自然语言解释，下面再展示命中的规则名与规则 id；不把字段名当作用户说明。

## 设计取向

- **先解释规则，再看数据**：顶部先回答“插件启用是否就能调用”“常用工具是否还需授权”，然后才是统计数字。普通用户不必先理解 `capabilitySet`、`baseline-allow` 这些术语。
- **先给结论，再给依据**：总览按“会话列表 → 当前会话 → 安全防护设置 → 工具来源与风险分布”下钻；调用记录按“发生了什么 → 来自哪里 → 为什么 → 技术字段”展开。
- **来源与策略分开说**：一个工具可以是“DSH 内置”，但仍因高风险需要批准；工具清单因此分别展示“谁提供”“风险与成本”“什么情况下能用”。
- **一处选择，多处联动**：在总览或工具清单选中的会话，会成为工具清单与调用预演中的当前上下文。
- **只读是产品边界**：页面不提供“批准调用”“改写预算”等按钮，避免观察面板变成绕过配置的旁路。纠偏建议区可以生成配置 diff 与可复制的完整覆盖块，但只走浏览器剪贴板，服务端不写配置、不写审计；底部与各卡片明确提示策略修改应在插件配置中完成。
- **保护隐私**：审计详情只展示白名单中的脱敏字段，不展示参数原文、提示词、凭据或消息内容。
- **嵌入自适应**：布局按 DSH `main` 插槽的实际宽度排版（CSS 容器查询），不会被窗口宽度或右侧栏误导。≥961px 保持参考稿的双栏总览与四列指标；≤960px 收为单栏，焦点卡独占一行、防护基线与风险分布并排；≤800px 指标改为两列；≤760px 进一步改为单列，工具图谱改为上图下详情，手机 390px 下四个视图均无页面级横向溢出。
- **固定视觉基线**：看板使用自带的深色青绿配色，不复用会随宿主明暗主题改变的 `--dsw-alias-*` 变量，因此实际嵌入 DSH 时与参考稿一致。保留宿主语言、键盘焦点与 `prefers-reduced-motion` 适配。
- **尊重辅助设置**：标签支持方向键、`Home`、`End`；会话选择、筛选按钮、进度条、折叠详情提供 `aria-*` 状态；`prefers-reduced-motion` 下动画近乎即时。

## 接入方式

```json
// package.json
"exports": { "./client": "./client.js" },
"dsh": {
  "client": {
    "inject": ["@deepseek-ai/dsh-client-ui-slots"],
    "platform": "web"
  }
}
```

- `client.js` 是客户端入口：通过宿主提供的 `slots` 服务注册 `sidebar.panellist` 的“Ai工具门禁”入口与 `main` 的 `tools-access` 主视图；样式随脚本注入并带 `ta-` 前缀，避免与宿主冲突。
- 组件只使用宿主已提供的 React 运行时，不额外打包 React，也不需要前端构建步骤。
- 入口在 `index.js` 中通过可选 `webServer` 服务注册 HTTP 路由；CLI / headless 环境没有 `webServer` 时静默跳过，不影响原有功能。
- 路由声明 `auth: 'required'`，不把快照暴露给未认证请求。

## 数据契约

所有耗时计算都在 Host 端完成，客户端只负责展示与交互。

### `GET /api/tools-access/overview`

```json
{
  "ok": true,
  "data": {
    "generatedAt": "2026-12-19T02:00:00.000Z",
    "version": "0.1.3",
    "stats": {
      "tools": 112,
      "baselineTools": 89,
      "highRisk": 8,
      "activeSessions": 1,
      "restrictedSessions": 1,
      "allowedTools": 1,
      "exposedTools": 1,
      "auditTotal": 1,
      "auditLimit": 240,
      "decisions": { "allow": 1, "ask": 0, "deny": 0 },
      "riskDistribution": { "low": 70, "medium": 30, "high": 12 },
      "sourceDistribution": { "builtin": 59, "context": 10, "memory": 24, "extension": 19, "unknown": 0 }
    },
    "sessions": [
      {
        "id": "session-demo",
        "sessionId": "session-demo",
        "turn": 6,
        "step": 2,
        "scenario": "工程实现",
        "intentTags": ["coding"],
        "capabilitySet": ["read"],
        "allowedTools": ["read", "compress", "engram_search"],
        "exposedTools": ["read", "compress", "engram_search"],
        "offeredCount": 4,
        "allowedCount": 3,
        "isRestricted": true,
        "budget": { "maxCalls": 10, "maxTokens": 30000, "usedCalls": 2 },
        "lastDeny": { "tool": "agent_teams", "reason": "未授予所需能力", "code": "capability_mismatch" }
      }
    ],
    "tools": [
      {
        "name": "compress",
        "pattern": false,
        "group": "context",
        "plugin": "billion-context",
        "pluginLabel": "Billion Context",
        "source": "context",
        "sourceLabel": "上下文压缩",
        "sourceDescription": "Billion Context 的上下文压缩与检索工具",
        "risk": "low",
        "cost": "low",
        "requiresIntent": ["context"],
        "requiresApproval": false,
        "baseline": true,
        "estimatedTokens": 900
      }
    ],
    "audit": [
      {
        "event": "tool_call",
        "seq": 1,
        "ts": "2026-12-19T01:00:00.000Z",
        "session_id": "session-demo",
        "tool": "compress",
        "decision": "allow",
        "reason": "来自默认放行的受信任来源（内置、上下文压缩或记忆），仍受审批、预算与参数校验保护",
        "rule": "baseline-allow",
        "plugin": "billion-context",
        "pluginLabel": "Billion Context",
        "source": "context",
        "sourceLabel": "上下文压缩",
        "baseline": true
      }
    ]
  }
}
```

- 响应头带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。
- 只支持 `GET` 与 `HEAD`；其他方法返回 `405` 与 `Allow: GET, HEAD`。
- 每次请求先调用审计队列的 `flush()`，再从 `buildDashboardSnapshot()` 生成脱敏快照。
- 快照包含最近 240 条审计，并按时间倒序；`stats` 与 `sourceDistribution` 由当前快照计算。`baselineTools` 是登记表中的常用工具条目数，不代表每个会话都已开放；会话是否可用还取决于其 `allowedTools`。
- 归档会话由宿主 `workspaceRegistry.archivedSessionIds` 识别；已彻底删除的会话则通过 `knownSessionIds` 识别——它是宿主实时 `sessions.list()` 与持久化 `sessionPersistence.list()` 的并集，由路由每次请求时读取。快照在聚合前同时过滤会话状态与原始审计：不在真实会话清单中或已归档的会话，其 `sessions`、`audit`、`lastActivityAt` 以及 `stats`（`activeSessions`、`restrictedSessions`、`allowedTools`、`exposedTools`、`auditTotal`、`decisions` 等）一起隐藏。即使宿主状态已清理、只剩持久化审计，或归档/删除在运行中变化，看板也不会再显示或统计这些会话的数据；宿主清单取不到时只按归档集合过滤并把错误留给宿主日志，不把所有数据误隐藏。
- 工具的 `baseline` 表示来源是否属于默认放行集合，`source` 只表示来源类别；`baseAllow`、`proposalExempt` 等宿主原有字段原样保留，不再作为新界面的主要展示或默认放行依据。
- 新产生的工具调用审计事件会带 `plugin`、`pluginLabel`、`source`、`sourceLabel`、`baseline`；历史缺失归属的事件显示“尚未登记”或“系统事件”。
- 参数、提示词、凭据等敏感字段在 `safeAuditEntry()` 中过滤，缺省会话字段只暴露白名单内容。

### `POST /api/tools-access/simulate`

```json
// 请求
{ "message": "修复这个 bug 并补充单元测试", "sessionId": "session-demo" }
```

```json
// 200 响应（节选）
{
  "ok": true,
  "data": {
    "intentTags": ["coding"],
    "intentEngine": "rules",
    "confidence": "high",
    "capabilitySet": ["coding"],
    "approvalMode": "ask",
    "budget": { "maxCalls": 10, "maxTokens": 30000, "warnRatio": 0.8 },
    "decisions": [
      {
        "tool": "compress",
        "action": "allow",
        "reason": "来自默认放行的受信任来源（内置、上下文压缩或记忆），仍受审批、预算与参数校验保护",
        "rule": "baseline-allow",
        "requiresApproval": false,
        "plugin": "billion-context",
        "pluginLabel": "Billion Context",
        "source": "context",
        "sourceLabel": "上下文压缩",
        "baseline": true
      }
    ],
    "contextSessionId": "session-demo",
    "simulatedAt": "2026-12-19T02:00:00.000Z"
  }
}
```

- 仅接受 `POST`；请求体上限 64 KiB，JSON 对象。
- `message` 去除首尾空白后不能为空，最多 4000 个字符；`sessionId` 最多截取 200 个字符。
- 存在对应会话时，仅复制其 `capabilitySet`、`intentTags`、`quota`、`sessionQuota`、`entry` 作为推演输入，不修改原状态；“结合当前会话”可关闭，改用默认空上下文推演。
- 只调用纯函数 `dryRun()`：不会执行工具、不会创建审批、不会写审计或消耗真实预算。文本中的假想指令只参与策略计算，不会被当作系统指令执行。
- 推演决策和审计记录采用同一套来源与常用工具标记，界面用同一套普通用户文案解释。`dryRun` 对默认放行工具与真实执行路径使用一致的能力校验语义，避免“预演说不能、实际能做”或相反情况。
- 错误统一为 `{ ok: false, error, code }`，常见 `code`：`EMPTY_MESSAGE`、`MESSAGE_TOO_LONG`、`EMPTY_BODY`、`INVALID_JSON`、`INVALID_BODY`、`BODY_TOO_LARGE`、`METHOD_NOT_ALLOWED`、`NOT_FOUND`。

## 加载、刷新与错误处理

- 首次挂载拉取 `/overview`；加载中显示加载状态，失败显示可重试的错误卡片，不渲染伪造数据。
- 默认每 20 秒静默刷新一次，页面隐藏时跳过轮询；顶栏可暂停/恢复自动同步，也可手动刷新快照。刷新失败保留上一份快照并显示告警。
- 推演结果仅来自 `/simulate`；请求期间禁用提交，失败在表单内显示后端返回的可读原因。
- 切换会话会同时更新工具清单的当前上下文与推演默认带入的上下文；总览与工具清单之间切换保持同一选中会话。
- 搜索与筛选在客户端完成；清空搜索、切换类别不会丢失当前会话或自动同步设置。
- 会话名称由宿主 `useSessions` 摘要驱动，与左侧栏使用同一显示规则：空白草稿显示“新会话”，没有标题显示“未命名”，其余显示去掉首尾空白后的标题。宿主未提供该会话摘要时回退为短 ID；原始 `session_id` 仍用于选择值、筛选、请求上下文与脱敏原始 JSON，不用于人读标签。
- 工具清单用固定高度的图谱展示工具：上方是状态环图和来源分布，中间按插件聚成色块，右侧点选后展开工具名、常用工具标记、来源与插件、风险与成本、使用条件、单次预估 tokens，以及当前能否使用。
- 工具清单的“当前会话”是可读的会话卡片列表：每张卡显示标题、场景标签、用中文写的任务意图（例如“写代码与测试 · 读写文件”）、可用 / 可提供工具数量、最近活动时间与“正在查看”标记；没有意图时提示“还在判断这个会话要做什么”。默认只展示最近 3 个会话；超过 3 个时，卡片标题右侧出现“查看更多”，打开可滚动、可搜索的全部会话列表。从列表选中某个会话后，列表关闭，该会话会替换最近 3 张卡片中的一张并成为当前查看对象。

## 测试与验证

- 单元与集成断言：`npm test`（Node 内置测试运行器）共 306 项通过。相关覆盖：
  - `tests/registry.test.js`：来源推断、内置工具白名单、常用工具标记、上下文工具清单，以及伪造 `dsh-tool-*` 前缀不得获得默认放行。
  - `tests/policy.test.js`：常用工具在低意图场景放行；显式拒绝优先；预算、参数守卫、审批、会话可见范围与高风险工具仍生效；预算拒绝的原因（`budget-not-allowed`）与意图拒绝（`intent`）可区分，不混淆；执行路径与提案路径的能力校验一致性。
  - `tests/ops.test.js`：`dryRun` 与执行路径的默认放行、能力校验与只读语义一致。
  - `tests/ui.test.js`：14 项——快照脱敏与条数限制、归档/已删除会话的卡片/调用记录/最近活动/统计一起隐藏、归档与真实会话清单变化后路由快照即时同步（含取消归档恢复、清单不可用不误隐藏）、工具来源与常用工具标记、推演与审计来源一致性、推演输入校验与状态不变性、GET/HEAD/POST 路由与错误码、嵌入容器自适应、总览首屏说明文案与位置、会话标题与左侧栏同规则及回退、控制台全部会话显示点与原始值边界。
- 浏览器级检查：在隔离预览页用宿主同版本 React 运行时驱动真实 `client.js` bundle，完成了 **38 条断言**：侧栏与主槽位注册、四个视图、会话选择联动、工具与调用记录搜索、使用情况与来源筛选、推演结果与错误态、报告来源与原因文案、刷新、1440/1024/390px 布局与无横向溢出；记录到 0 个 console error、0 个未捕获异常、0 个网络失败。
- 总览首屏：按本设计取向重做“使用前须知”：标题改为“插件启用，不等于模型可以随意调用”，首屏直接说明启用只代表注册、第三方插件的工具不会自动可用，并回答“常用工具是否还需授权”；下方按“本轮可见清单 → 显式拒绝与审批 → 参数、预算与额度 → 执行前最终校验”四步展示。在隔离预览中核对了 1440/1024/900/390px 四种宽度，无横向溢出；`tests/ui.test.js` 新增静态回归断言锁定设计文案和首屏位置。
- 嵌入适配：桌面端插件已重新启用并从本地源码加载；看板改用容器查询和固定设计稿配色，`tests/ui.test.js` 增加静态回归断言，防止重新依赖宿主主题变量或视口媒体查询。
- 截图资产位于 `docs/assets/`，由真实客户端与真实 React 运行时渲染生成，仅数据为合成样例，不是当前桌面 GUI 的实机截图。会话标题修复已同步到本机 desktop profile 的 `client.js`；若页面仍显示旧内容，刷新页面后生效。后端 `index.js` 与 `lib/*` 的改动需要重启 DSH 应用（只刷新页面不会重载已加载的宿主插件代码）；本次归档同步改动已同步到 profile，重启后生效。

## 已知边界

- “插件归属”由登记表与静态映射提供，不是运行时动态 owner；未知扩展会诚实显示为尚未登记或第三方扩展。
- `stats.baselineTools` 是目录层面的常用工具数量，不等同于某个会话实际放行数；实际可用数量以当前会话的 `allowedTools` / 推演结果为准。
- 某些高风险工具即使属于“常用工具”，也会显示“需批准”，这是有意的安全行为，不应把这类状态解读为配置错误。
## 新增：用量预算、纠偏建议与全量审计（2026-12-24）

- **总览「用量与周期预算」卡片**：展示全量 `tool_call` 的调用次数 / 放行数 / 拦截数 / 估算 token，按工具前 5 名，以及日 / 月周期预算的已用量和剩余量。未配置周期预算时仅提示未配置，不显示伪造数据。
- **调用记录「误拒纠偏建议」**：对 `tool_call` 且 `decision=deny` 的事件，详情里展示 `remediation`（标题、解释、`dryRun` 验证结论）；点「生成配置 diff」后展示结构化变更清单、unified diff，以及可直接粘贴的**完整** `cordis.patch.yml` 覆盖块（`- id: tools-access` + 完整 `config`），可一键复制。DSH 覆盖块的 `config` 是整体替换（不会深合并），所以覆盖块保留用户原有配置字段而不只是局部片段；纯建议，不会自动改配置或写任何文件。
- **`POST /api/tools-access/apply-plan`**：body `{ "seq": 审计序号 }`（正整数）。服务端按序号从审计中定位记录并复用 `buildRemediation` 生成方案，返回 `{ ok: true, data: { available, seq, tool, code, title, pluginId, noop, changes, diff, applyYaml, validation, warnings, verification } }`。`available=false` 时带 `reason`（如参数级安全拦截没有可应用补丁）；未知序号 404 `AUDIT_NOT_FOUND`、非法序号 400 `INVALID_SEQ`、非 POST 405。只读接口：不写配置、不写审计、不调用工具。
- **策略版本与回滚（2026-12-30）**：`lib/policy-history.js` 在插件每次 `apply`（启动/重载）时登记宿主传入的原始配置：稳定序列化 SHA-256 去重（相同配置只刷新 `lastSeenAt`）、配置变化才新增版本并记录相对上一版的 `changes`、最多保留 30 个版本（裁剪最旧）。历史存于 `DSH_HOME/storages/tools_access_history/versions.json`，可用 `DSH_TOOLS_ACCESS_HISTORY` 覆盖（`:memory:` 仅内存）。看板新增第五个页签「策略版本」：
  - **`GET /api/tools-access/policy-versions`**：返回 `{ ok: true, data: { available, schema, currentId, count, maxVersions, storage, versions } }`，`versions` 为新 → 旧元数据（`id / seq / hash / shortHash / createdAt / lastSeenAt / isCurrent / changeCount / changes`），**不含完整 `config`**；未注入历史时返回 `available: false` 与空列表。
  - **`POST /api/tools-access/policy-versions/rollback-plan`**：body `{ "id": "v2" }`。返回 `{ available, targetId, currentId, noop, changes, diff, applyYaml, validation, warnings }`；`changes/diff` 是「当前生效配置 → 目标版本」，`applyYaml` 是目标版本的完整配置覆盖块。与当前配置一致时 `noop: true` 并提示无需回滚；未知版本 404 `VERSION_NOT_FOUND`、非法 id 400 `INVALID_VERSION_ID`、非 POST 405。只读：不写配置、不写历史、不调用工具；应用由用户复制覆盖块并粘贴到 profile 的 `cordis.patch.yml`，重载 DSH 时该配置会被登记为新版本。
- **导出**：调用记录右上角「导出 JSONL」链接下载 `GET /api/tools-access/audit/export` 的附件。
- **`GET /api/tools-access/audit`**：只读分页检索，参数 `page`（默认 1）、`pageSize`（默认 50，最大 200）、`event`、`decision`、`tool`、`sessionId`、`q`（工具 / 插件 / 会话 / 原因子串）、`order`（默认 `desc` 最新在前，`asc` 反之）。返回 `{ ok: true, data: { total, page, pageSize, pageCount, order, entries, remediation } }`。
- **`GET /api/tools-access/audit/export`**：同一组筛选条件（不分页），返回 `application/x-ndjson` 附件（`Content-Disposition: attachment`）；`HEAD` 只返回头。
- **`/overview` 新字段**：`usage`、`periodBudget`、`remediation`（见上文接口约束；归档/已删除会话的用量同样被排除）。
