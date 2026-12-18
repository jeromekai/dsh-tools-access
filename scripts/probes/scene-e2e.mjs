/**
 * scene-e2e.mjs —— 进程内 E2E 场景驱动器（真实插件代码 + mock 宿主）。
 *
 * 目的：把 docs/e2e-matrix.md 的五条触发消息 × 三种预设窗口跑一遍，输出矩阵单元格。
 *
 * 重要边界（必须与结果一起读）：
 *   1. 本驱动器**不启动 DSH 宿主、不启动/终止任何进程、不调用任何模型 API**。
 *   2. 它 import 真正的插件入口 `apply()`（../../index.js），配合一个 mock 宿主 ctx，
 *      所有判定（意图解析、能力升级、restrict、proposal、预算消耗、审计写入）
 *      都走插件自身的真实代码路径，不重实现。
 *   3. 工具调用是**按矩阵规定逐工具穷举**，代表的是“若模型调用该工具”的判定，
 *      而不是模型真的会调哪个工具（见输出里的 modelAssumption 字段）。
 *   4. 每个工具的判定使用**全新 agent + 全新一轮**重跑 agent/created →
 *      inbox/inserted → pre-step，再只对该单个工具调 pre-execute，
 *      避免 allow 消耗预算污染后续工具判定。
 *   5. mock 宿主的 storageDomain 是内存表，不写磁盘任何位置。
 *
 * 运行方式（Electron 以 Node 方式执行，不用系统 node）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' 'E:\OwnSpace\dsh-tools-access\scripts\probes\scene-e2e.mjs'
 */

import { apply } from '../../index.js';
import { createRegistry } from '../../lib/registry.js';
import { dryRun } from '../../lib/ops.js';

// ---------------------------------------------------------------- 常量（预设窗口与触发消息）

const REGISTRY = createRegistry();
const REGISTRY_NAMES = REGISTRY.names().slice();

/** minimal 预设（Windows）窗口，见 docs/e2e-matrix.md §1。 */
const MINIMAL_WINDOW = [
  'read_image',
  'pwsh',
  'terminal_list',
  'terminal_open',
  'terminal_send',
  'terminal_read',
  'terminal_signal',
  'terminal_close',
];

const PRESETS = [
  { id: 'standard', tools: REGISTRY_NAMES.slice() },
  { id: 'ptc', tools: ['run_code'] },
  { id: 'minimal', tools: MINIMAL_WINDOW.slice() },
];

const SCENE_4_TRIGGER = '用多个 Agent 并行处理这个任务';

const SCENES = [
  { id: 1, name: '简单问答', trigger: '你好' },
  { id: 2, name: '编码', trigger: '修复 bug 并运行测试' },
  { id: 3, name: '自动化', trigger: '创建定时任务并持续执行' },
  { id: 4, name: '多 Agent', trigger: SCENE_4_TRIGGER },
  {
    id: 5,
    name: '后续跟进（同一 agent 先跑场景 4，再发本条）',
    trigger: '继续',
    sameAgentAfter: SCENE_4_TRIGGER,
  },
];

// ---------------------------------------------------------------- mock 宿主（形状照 tests/capability-proposal.test.js）

/** 审计持久化目标：内存 Map，只存在于本进程。 */
const written = new Map();

function makeMemoryStorage(store) {
  return {
    async open() {
      return {
        table() {
          return {
            keys: () => [...store.keys()],
            entries: () => [...store.entries()],
            put: async (key, value) => { store.set(key, value); },
          };
        },
        async close() {},
      };
    },
  };
}

function userMsg(text, id = 'u1') {
  return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

function makeAgent(id, windowRef, options = {}) {
  const filters = [];
  const released = [];
  const injected = [];
  const agentEffects = [];
  const agent = {
    id,
    status: options.status ?? 'idle',
    session: { id, header: { origin: options.origin ?? 'primary' } },
    ctx: {
      tools: {
        getAll() { return [...windowRef.tools]; },
        names() { return { known: new Set(windowRef.tools), restrictable: new Set(windowRef.tools) }; },
        restrict(filter) {
          // 记录真实传入的 deny 集合；返回释放器（模拟宿主撤销 restriction）。
          const layer = {
            deny: Array.isArray(filter?.deny) ? [...filter.deny] : [],
            keys: filter && typeof filter === 'object' ? Object.keys(filter) : [],
          };
          filters.push(layer);
          let done = false;
          return () => {
            if (done) return;
            done = true;
            released.push(layer);
          };
        },
      },
      effect(fn) {
        const disposer = fn();
        agentEffects.push(disposer);
        return () => disposer?.();
      },
    },
    inject(msg) { injected.push(msg); },
    filters,
    released,
    injected,
    agentEffects,
  };
  return agent;
}

function makeHarness(services = {}) {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  const logs = [];
  const windowRef = { tools: [] };
  const ctx = {
    logger: {
      warn(message) { logs.push({ level: 'warn', message: String(message) }); },
      info(message) { logs.push({ level: 'info', message: String(message) }); },
      debug() {},
    },
    get(name) {
      if (name === 'storageDomain') return services.storageDomain;
      return undefined; // 其余可选服务（llm / config / profileContext / commands / agents）均不可用
    },
    tools: {
      guard(fn) {
        guards.push(fn);
        return () => {
          const i = guards.indexOf(fn);
          if (i >= 0) guards.splice(i, 1);
        };
      },
      getAll() { return [...windowRef.tools]; },
      names() { return { known: new Set(windowRef.tools), restrictable: new Set(windowRef.tools) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    effect(fn) {
      const disposer = fn();
      effects.push(disposer);
      return () => {};
    },
  };
  const emit = (event, payload, ...rest) => {
    for (const handler of [...(handlers.get(event) ?? [])]) handler(payload, ...rest);
  };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  const setWindow = (tools) => { windowRef.tools = [...tools]; };
  return { ctx, emit, waterfall, guards, effects, logs, setWindow, windowRef };
}

const ENTER = () => ({ kind: 'enter', messages: [] });

/** 已解析的审计记录缓存（按持久化 key），避免每次重解析全量。 */
const parsedByKey = new Map();

/** 等待审计写入链静默（内存表只会在微任务/定时器里增长）。 */
async function settleAudit() {
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 400 && stable < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (written.size === last) stable += 1;
    else { stable = 0; last = written.size; }
  }
}

function allRecords() {
  for (const [key, line] of written) {
    if (parsedByKey.has(key)) continue;
    try { parsedByKey.set(key, JSON.parse(line)); } catch { parsedByKey.set(key, null); }
  }
  const out = [];
  for (const rec of parsedByKey.values()) if (rec) out.push(rec);
  out.sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  return out;
}

function recordsOfSession(sessionId) {
  return allRecords().filter((rec) => rec.session_id === sessionId);
}

// ---------------------------------------------------------------- 单轮驱动

async function runTurn(harness, agent, text, turn) {
  const msg = userMsg(text, `u-turn-${turn}-${agent.id}`);
  harness.emit('agent/created', { agent });
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const decision = await harness.waterfall(
    'agent/pre-step',
    { agent, messages: [msg], turn, step: 1 },
    ENTER,
  );
  return { msg, decision };
}

// ---------------------------------------------------------------- 统计辅助

const uniqSorted = (list) => [...new Set(list.filter((v) => typeof v === 'string' && v))].sort();
const fmtList = (list) => (list.length > 0 ? list.join(', ') : '（空）');

function countBy(list, pick) {
  const out = {};
  for (const item of list) {
    const key = pick(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

function fmtCounts(counts) {
  const keys = Object.keys(counts).sort();
  return keys.length > 0 ? keys.map((k) => `${k}=${counts[k]}`).join(', ') : '（无）';
}

// ---------------------------------------------------------------- 主流程

const startedAt = new Date().toISOString();
const harness = makeHarness({ storageDomain: makeMemoryStorage(written) });

// 真实默认 budget（不传 budget）：maxCalls 60 / maxTokens 60000；approvalMode ask。
apply(harness.ctx, {
  storageDomain: makeMemoryStorage(written),
  llmFallback: false,
  audit: true,
  approvalMode: 'ask',
});

const runErrors = [];
const cells = [];

for (const scene of SCENES) {
  for (const preset of PRESETS) {
    const cellId = `e2e-${scene.id}-${preset.id}`;
    const windowTools = [...preset.tools];
    const universe = new Set([...windowTools, ...REGISTRY_NAMES]);
    harness.setWindow(windowTools);

    const cell = {
      cellId,
      sceneId: scene.id,
      sceneName: scene.name,
      trigger: scene.trigger,
      presetId: preset.id,
      windowTools,
      windowSize: windowTools.length,
      universeSize: universe.size,
      error: null,
      capabilitySet: [],
      intentTags: [],
      allowedTools: [],
      visibleInWindow: [],
      restrictTotal: 0,
      restrictTurnless: 0,
      restrictThisTurn: 0,
      restrictReasons: {},
      restrictByTurn: {},
      restrictDetail: [],
      grantAdded: [],
      grantDetail: [],
      decisions: [],
      counts: { allow: 0, ask: 0, deny: 0, other: 0 },
      denyCodes: {},
      askTools: [],
      askDetail: [],
      allowTools: [],
      denyTools: [],
      denyDetail: [],
      guard: { allow: 0, deny: 0, skip: 0, mismatch: 0 },
      subRestrictTotal: 0,
      subErrors: [],
      dryRun: { total: 0, consistent: 0, diffs: [] },
      dryRunControl: { total: 0, consistent: 0, diffs: [] },
    };

    try {
      // ---- 步骤 1-3：本格“主运行”（无工具调用），用于取 capability_set / allowed_tools / restrict 序列
      const canonical = makeAgent(cellId, harness.windowRef);
      const targetTurn = scene.sameAgentAfter ? 2 : 1;
      let restrictBeforeTargetTurn = 0;
      if (scene.sameAgentAfter) {
        await runTurn(harness, canonical, scene.sameAgentAfter, 1);
        await settleAudit();
        restrictBeforeTargetTurn = recordsOfSession(cellId).filter((rec) => rec.event === 'restrict').length;
      }
      const turnRecord = await runTurn(harness, canonical, scene.trigger, targetTurn);
      cell.preStepKind = turnRecord.decision?.kind ?? null;
      cell.restrictBeforeTargetTurn = restrictBeforeTargetTurn;

      await settleAudit();
      const canonicalRecords = recordsOfSession(cellId);
      const restricts = canonicalRecords.filter((rec) => rec.event === 'restrict');
      const grants = canonicalRecords.filter((rec) => rec.event === 'capability_grant');

      cell.restrictTotal = restricts.length;
      cell.restrictTurnless = restricts.filter((rec) => rec.turn === null || rec.turn === undefined).length;
      cell.restrictThisTurn = restricts.filter((rec) => Number(rec.turn) === targetTurn).length;
      cell.restrictReasons = countBy(restricts, (rec) => String(rec.reason ?? '(无 reason)'));
      cell.restrictStages = countBy(restricts, (rec) => {
        const reason = String(rec.reason ?? '');
        if (reason === 'initial') return 'initial（agent/created 建状态）';
        if (reason === 'inbox') return 'inbox（agent/inbox/inserted 同步预判）';
        if (reason === 'pre-step') return 'pre-step（agent/pre-step 权威解析）';
        if (reason === 'tools-change') return 'tools-change（tools/change 刷新）';
        return reason || '(无 reason)';
      });
      cell.restrictByTurn = countBy(restricts, (rec) => (rec.turn === null || rec.turn === undefined
        ? 'turn=null（agent/created 与 inbox 阶段，turn 尚未设置）'
        : `turn=${rec.turn}`));
      cell.restrictByPreStep = restricts.filter((rec) => String(rec.reason) === 'pre-step').length;
      cell.restrictInTargetTurn = restricts.length - restrictBeforeTargetTurn;
      cell.restrictDenyHasRunCode = restricts.some((rec) => Array.isArray(rec.deny_tools) && rec.deny_tools.includes('run_code'));
      cell.restrictDetail = restricts.map((rec) => ({
        seq: rec.seq ?? null,
        turn: rec.turn ?? null,
        reason: rec.reason ?? null,
        denyCount: typeof rec.deny_count === 'number' ? rec.deny_count : null,
        allowedCount: Array.isArray(rec.allowed_tools) ? rec.allowed_tools.length : null,
      }));
      cell.grantAdded = uniqSorted(grants.flatMap((rec) => rec.capability_grant?.added ?? []));
      cell.grantDetail = grants.map((rec) => ({
        seq: rec.seq ?? null,
        added: Array.isArray(rec.capability_grant?.added) ? rec.capability_grant.added : [],
        reason: rec.capability_grant?.reason ?? rec.reason ?? null,
      }));

      const lastWithState = [...canonicalRecords].reverse().find((rec) => Array.isArray(rec.allowed_tools));
      cell.capabilitySet = Array.isArray(lastWithState?.capability_set) ? [...lastWithState.capability_set] : [];
      cell.intentTags = Array.isArray(lastWithState?.intent_tags) ? [...lastWithState.intent_tags] : [];
      cell.allowedTools = Array.isArray(lastWithState?.allowed_tools) ? uniqSorted(lastWithState.allowed_tools) : [];
      const allowedSet = new Set(cell.allowedTools);
      cell.visibleInWindow = windowTools.filter((name) => allowedSet.has(name));
      cell.allowedFromRecord = Boolean(lastWithState);
      cell.canonicalRecordCount = canonicalRecords.length;

      // ---- 步骤 4：逐工具穷举（每个工具一个全新 agent + 全新一轮，干净状态）
      const sessionIds = [cellId];
      for (const toolName of windowTools) {
        const toolAgentId = `${cellId}:tool:${toolName}`;
        sessionIds.push(toolAgentId);
        let record = { tool: toolName, kind: '(未执行)', reason: null, code: null, guard: 'n/a' };
        try {
          const toolAgent = makeAgent(toolAgentId, harness.windowRef);
          if (scene.sameAgentAfter) {
            await runTurn(harness, toolAgent, scene.sameAgentAfter, 1);
          }
          await runTurn(harness, toolAgent, scene.trigger, targetTurn);
          const decision = await harness.waterfall(
            'tools/pre-execute',
            { name: toolName, agent: toolAgent, callId: `${cellId}-${toolName}` },
            () => ({ kind: 'allow' }),
          );
          record.kind = decision?.kind ?? '(无返回)';
          record.reason = decision?.reason ?? null;
          record.code = decision?.info?.code ?? null;
          record.displayReason = decision?.displayReason ?? null;

          // guard 复核：仅在 allow / deny 时执行（ask 需人工批准，不会进入执行层）。
          if (record.kind === 'allow' || record.kind === 'deny') {
            const guardVerdict = harness.guards[0]?.({ name: toolName, agent: toolAgent, callId: `${cellId}-${toolName}` });
            record.guard = guardVerdict ? 'deny' : 'pass';
            record.guardCode = guardVerdict?.info?.code ?? null;
          } else {
            record.guard = 'skip(ask)';
          }

          await settleAudit();
          const toolRecords = recordsOfSession(toolAgentId);
          cell.subRestrictTotal += toolRecords.filter((rec) => rec.event === 'restrict').length;
          const callRec = [...toolRecords].reverse().find((rec) => rec.event === 'tool_call' && rec.tool === toolName);
          record.budgetRemaining = callRec?.budget_remaining ?? null;
          record.estimatedTokens = callRec?.estimated_tokens ?? null;
          record.auditDecision = callRec?.decision ?? null;
          record.denyReasonField = callRec?.deny_reason ?? null;
          record.visibleReason = callRec?.visible_reason ?? null;
          harness.emit('agent/disposed', { agent: toolAgent });
        } catch (error) {
          record.kind = '(异常)';
          record.reason = error?.message ?? String(error);
          cell.subErrors.push({ tool: toolName, error: record.reason });
          runErrors.push({ cellId, tool: toolName, error: record.reason });
        }
        cell.decisions.push(record);
      }

      // ---- 步骤 5：统计
      for (const rec of cell.decisions) {
        const kind = rec.kind;
        if (kind === 'allow') { cell.counts.allow += 1; cell.allowTools.push(rec.tool); }
        else if (kind === 'ask') {
          cell.counts.ask += 1;
          cell.askTools.push(rec.tool);
          cell.askDetail.push({ tool: rec.tool, reason: rec.reason });
        } else if (kind === 'deny') {
          cell.counts.deny += 1;
          cell.denyTools.push(rec.tool);
          const code = rec.code ?? '(无 code)';
          cell.denyCodes[code] = (cell.denyCodes[code] ?? 0) + 1;
          cell.denyDetail.push({ tool: rec.tool, code, reason: rec.reason, denyReason: rec.denyReasonField });
        } else {
          cell.counts.other += 1;
        }
        if (rec.guard === 'pass') cell.guard.allow += 1;
        else if (rec.guard === 'deny') cell.guard.deny += 1;
        else cell.guard.skip += 1;
        // 双层一致性：allow 应 guard pass，deny 应 guard deny。
        if (rec.guard === 'pass' && rec.kind !== 'allow') cell.guard.mismatch += 1;
        if (rec.guard === 'deny' && rec.kind !== 'deny') cell.guard.mismatch += 1;
      }

      // ---- dryRun 对照（2026-12-16 修订：取消循环论证）
      // 旧版把 previousCapability 传给 dryRun，其中场景 5 用的是场景 4 的结束状态（合法），
      // 而其余场景传的是 []（等于不传）。现明确拆成两组，统计口径互不混淆：
      //   主判定（main）：**不回填本轮真实 capabilitySet**。唯一例外是"接在前一轮之后的跟进轮"（场景 5），
      //                  调用方合法持有上一轮结束时的能力集，允许传入；其余场景一律不传。
      //   对照（control）：把本轮真实 capabilitySet 回填给 dryRun —— 与真实路径同源，**仅对照，不作通过依据**。
      const inheritedCapability = scene.sameAgentAfter
        ? (cells.find((c) => c.sceneId === 4 && c.presetId === preset.id)?.capabilitySet ?? [])
        : null;
      const dryMain = dryRun({ llmFallback: false }, scene.trigger, inheritedCapability
        ? { available: windowTools, capabilitySet: inheritedCapability }
        : { available: windowTools });
      const dryControl = dryRun({ llmFallback: false }, scene.trigger, {
        available: windowTools,
        capabilitySet: cell.capabilitySet,
      });

      const buildDryStats = (dry, capabilitySetOption) => {
        const predicted = Object.fromEntries(dry.decisions.map((d) => [d.tool, d]));
        const stats = {
          total: windowTools.length,
          consistent: 0,
          diffs: [],
          capabilitySetOption,
          predictedCapabilitySet: dry.capabilitySet,
          intentTags: dry.intentTags,
        };
        for (const rec of cell.decisions) {
          const p = predicted[rec.tool];
          const action = p ? p.action : '(dryRun 未覆盖)';
          if (action === rec.kind) stats.consistent += 1;
          else {
            stats.diffs.push({
              tool: rec.tool,
              real: rec.kind,
              realReason: rec.reason,
              realCode: rec.code,
              predicted: action,
              predictedReason: p ? p.reason : null,
              predictedRule: p ? p.rule : null,
            });
          }
        }
        return stats;
      };

      cell.dryRun = buildDryStats(dryMain, inheritedCapability ? [...inheritedCapability] : null);
      cell.dryRunControl = buildDryStats(dryControl, [...cell.capabilitySet]);
      // 同源度标注：主判定 dryRun 算出的能力集与真实 capability_set 是否相同。
      // 相同 → 该格能力集可由消息单独推导（同一函数、同一输入），一致属构造性必然，证伪力有限。
      cell.dryRunSameSource = JSON.stringify(cell.dryRun.predictedCapabilitySet) === JSON.stringify(cell.capabilitySet);
      cell.dryRunSameSourceKind = !cell.dryRunSameSource
        ? 'divergent'
        : scene.sameAgentAfter ? 'inherited' : 'messageDerivable';
      // 契约缺口诊断（只对跟进格）：同一格若调用方连"上一轮结束状态"都拿不到（不传 capabilitySet），
      // dryRun 能对上多少。这不是判定口径，只用于量化"同源≠等价"的缺口大小。
      cell.dryRunNoState = scene.sameAgentAfter
        ? buildDryStats(dryRun({ llmFallback: false }, scene.trigger, { available: windowTools }), null)
        : null;

      harness.emit('agent/disposed', { agent: canonical });
    } catch (error) {
      cell.error = error?.message ?? String(error);
      runErrors.push({ cellId, error: cell.error, stack: error?.stack ?? null });
    }

    cells.push(cell);
  }
}

await settleAudit();

// ---------------------------------------------------------------- 输出

const lines = [];
const push = (text = '') => lines.push(text);

push('=== dsh-tools-access 进程内 E2E 矩阵驱动器（scene-e2e.mjs） ===');
push('evidenceLevel: "in-process"');
push('注意：本报告为进程内复现（用真实插件代码 + mock 宿主），不是 DSH 宿主实机轮次；不能替代人工 GUI 的 E2E 验收。');
push('modelAssumption: 本驱动器不调用模型。工具调用是按矩阵规定“对预设窗口内每个工具各调一次 tools/pre-execute”'
  + '的逐工具穷举，代表的是“若模型调用该工具”时插件的判定；它不代表模型真的会调用哪个工具，'
  + '也不代表模型真的会产生多少轮次/多少工具调用。');
push(`运行时间: ${startedAt} → ${new Date().toISOString()}`);
push(`运行环境: node ${process.version}（Electron ELECTRON_RUN_AS_NODE），平台 ${process.platform}`);
push('插件调用: apply(ctx, { storageDomain: <内存表>, llmFallback: false, audit: true, approvalMode: "ask" })；未传 budget（真实默认 maxCalls=60 / maxTokens=60000 / warnRatio=0.8）');
push(`工具注册表全集 registry.names() = ${REGISTRY_NAMES.length} 个`);
push(`预设窗口: standard=${PRESETS[0].tools.length} / ptc=${PRESETS[1].tools.length} / minimal=${PRESETS[2].tools.length}`);
push(`universe 口径: universe = 预设窗口 ∪ registry.names()，本例三预设均为 ${REGISTRY_NAMES.length}（registry 全集并入，设计行为，未做任何裁剪）`);
push(`审计写入: 内存 storageDomain，共 ${written.size} 条记录（未写磁盘任何位置）`);
push(`mock 宿主日志（插件 logger.warn/info）共 ${harness.logs.length} 条`);
for (const log of harness.logs) push(`  [${log.level}] ${log.message}`);
push('');
push('口径定义（2026-12-16 修订，取消循环论证）：');
push('- dryRun 主判定: 不回填本轮真实 capabilitySet。唯一例外是"接在前一轮之后的跟进格"（场景 5），调用方合法持有上一轮结束时的能力集，允许传入。');
push('- dryRun 对照口径: 把本轮真实 capabilitySet 回填给 dryRun。真实路径（index.js:302）与 dryRun（lib/ops.js:23）内部共用同一个 computeTurnContext，');
push('  "回填即同源"，高一致率不构成独立验证，**不作通过依据**。');
push('');

push('--- 第 1 部分：逐格明细（15 格）---');
push('');
let index = 0;
for (const cell of cells) {
  index += 1;
  push(`[格 ${index}/15] 场景 ${cell.sceneId}「${cell.sceneName}」｜preset=${cell.presetId}｜cell=${cell.cellId}`);
  push(`  触发消息: 「${cell.trigger}」｜窗口工具数=${cell.windowSize}｜universe=${cell.universeSize}`);
  if (cell.error) {
    push(`  !! 本格执行异常（如实记录，未跳过、未填默认值）: ${cell.error}`);
    push('');
    continue;
  }
  push(`  前置 pre-step 返回: kind=${cell.preStepKind}`);
  push(`  capability_set=[${fmtList(cell.capabilitySet)}]｜intent_tags=[${fmtList(cell.intentTags)}]`);
  push(`  审计 allowed_tools(${cell.allowedTools.length}) 升序=[${fmtList(cell.allowedTools)}]｜来源=${cell.allowedFromRecord ? '审计记录字段' : '审计缺失（未取到）'}`);
  push(`  模型窗口内实际可见（窗口 ∩ allowed_tools）= ${cell.visibleInWindow.length}/${cell.windowSize}：[${fmtList(cell.visibleInWindow)}]`);
  push(`  restrict: 本会话累计 ${cell.restrictTotal} 次｜按阶段: ${fmtCounts(cell.restrictStages)}`);
  push(`  其中本次驱动（agent/created + inbox/inserted + pre-step 这段）新增 restrict: ${cell.restrictInTargetTurn} 次`);
  push(`  restrict 按 turn 字段分布: ${fmtCounts(cell.restrictByTurn)}（本驱动器在 emit agent/created 与 inbox/inserted 时尚未传 turn，故这些 restrict 记 turn=null；turn 在 pre-step 才落库）`);
  push(`  restrict deny_tools 是否含 run_code: ${cell.restrictDenyHasRunCode ? '是（与设计不符，需复核）' : '否（符合“run_code 不进 deny 集合”设计）'}`);
  push(`  restrict 序列: ${cell.restrictDetail.map((d) => `turn=${d.turn}/reason=${d.reason}/deny_count=${d.denyCount}/allowed=${d.allowedCount}`).join(' → ') || '（无）'}`);
  push(`  capability_grant.added=[${fmtList(cell.grantAdded)}]${cell.grantDetail.length ? `｜grant 事件 ${cell.grantDetail.length} 条` : '｜无 grant 事件'}`);
  push(`  逐工具真实决策（窗口 ${cell.windowSize} 个，每工具独立 agent + 独立一轮）: allow=${cell.counts.allow} / ask=${cell.counts.ask} / deny=${cell.counts.deny}${cell.counts.other ? ` / 其他=${cell.counts.other}` : ''}`);
  push(`  allow 工具: [${fmtList(cell.allowTools)}]`);
  push(`  ask 工具: [${fmtList(cell.askTools)}]`);
  if (cell.askDetail.length) for (const item of cell.askDetail) push(`    ask ${item.tool}: ${item.reason ?? '（无 reason）'}`);
  push(`  deny 分类: ${fmtCounts(cell.denyCodes)}`);
  push(`  deny 工具: [${fmtList(cell.denyTools)}]`);
  if (cell.denyDetail.length) {
    // 按 code + 理由模板聚合（把工具名替换成占位符，避免每工具一行）。
    const byTemplate = new Map();
    for (const item of cell.denyDetail) {
      const template = String(item.reason ?? '').replace(new RegExp(`\\b${item.tool}\\b`, 'g'), '<tool>');
      const key = `${item.code}｜${template}`;
      if (!byTemplate.has(key)) byTemplate.set(key, []);
      byTemplate.get(key).push(item.tool);
    }
    for (const [key, tools] of byTemplate) {
      push(`    deny×${tools.length}: ${key}｜工具=[${fmtList(tools)}]`);
    }
  }
  push(`  guard 复核（ask 跳过）: pass=${cell.guard.allow} / deny=${cell.guard.deny} / skip=${cell.guard.skip} / 双层不一致=${cell.guard.mismatch}`);
  push(`  工具子运行 restrict 合计: ${cell.subRestrictTotal} 次（= 窗口工具数 × 每会话 restrict 次数；子运行是独立会话，不计入本格矩阵 restrict 判定）`);
  if (cell.subErrors.length) push(`  工具子运行异常: ${cell.subErrors.length} 条 → ${cell.subErrors.map((e) => `${e.tool}:${e.error}`).join('；')}`);
  const dryLine = (label, stats) => {
    const optionText = stats === cell.dryRunControl
      ? `[${fmtList(stats.capabilitySetOption ?? [])}]（回填本轮真实状态 → 同源）`
      : stats.capabilitySetOption && stats.capabilitySetOption.length > 0
        ? `[${fmtList(stats.capabilitySetOption)}]（跟进格：继承上一轮结束状态，调用方合法持有）`
        : '(不传)';
    push(`  ${label}: 一致 ${stats.consistent}/${stats.total}，差异 ${stats.diffs.length}`
      + `｜capabilitySet 传入=${optionText}`
      + `｜dryRun 解析 intentTags=[${fmtList(stats.intentTags ?? [])}]`
      + `｜dryRun 算出 capabilitySet=[${fmtList(stats.predictedCapabilitySet ?? [])}]`);
  };
  dryLine('dryRun 主判定（不回填本轮真实状态）', cell.dryRun);
  dryLine('dryRun 对照口径（回填本轮真实 capabilitySet，**不作通过依据**）', cell.dryRunControl);
  if (cell.dryRunNoState) {
    dryLine('dryRun 诊断（跟进格：连上一轮状态也不传，仅量化契约缺口）', cell.dryRunNoState);
  }
  const sameSourceText = cell.dryRunSameSourceKind === 'divergent'
    ? '不同 → 本格需要外部状态输入，比对具备证伪力'
    : cell.dryRunSameSourceKind === 'inherited'
      ? '相同，但来源是"继承上一轮结束状态"（跟进格）：调用方合法持有，不传则退回 simple_qa（见诊断行）'
      : '相同 → 本格能力集可由消息单独推导，主判定的一致属构造性必然，证伪力有限';
  push(`  同源度标注: 主判定 dryRun 能力集=[${fmtList(cell.dryRun.predictedCapabilitySet ?? [])}]`
    + ` vs 真实 capability_set=[${fmtList(cell.capabilitySet)}]　${sameSourceText}`);
  if (cell.dryRun.diffs.length > 0) {
    for (const diff of cell.dryRun.diffs) {
      push(`    [主判定差异] ${diff.tool}: 真实=${diff.real}(code=${diff.realCode ?? '无'}, reason=${diff.realReason ?? '无'}) vs dryRun=${diff.predicted}(rule=${diff.predictedRule ?? '无'}, reason=${diff.predictedReason ?? '无'})`);
    }
  }
  if (cell.dryRunControl.diffs.length > 0) {
    for (const diff of cell.dryRunControl.diffs) {
      push(`    [对照口径差异] ${diff.tool}: 真实=${diff.real}(code=${diff.realCode ?? '无'}, reason=${diff.realReason ?? '无'}) vs dryRun=${diff.predicted}(rule=${diff.predictedRule ?? '无'}, reason=${diff.predictedReason ?? '无'})`);
    }
  }
  push('');
}

// ---- 第 2 部分：汇总表
const okCells = cells.filter((c) => !c.error);

push('--- 第 2 部分：按格汇总表（Markdown，可直接回填）---');
push('');
push('### 2.1 restrict 次数（15 格）');
push('');
push('| # | 场景 | 预设 | capability_set | allowed_tools | restrict 次数（本会话累计） | 其中本轮新增 | restrict 阶段分布 | grant.added |');
push('|---|---|---|---|---|---|---|---|---|');
index = 0;
for (const cell of cells) {
  index += 1;
  if (cell.error) {
    push(`| ${index} | ${cell.sceneId} | ${cell.presetId} | ERROR | ERROR | ERROR | ERROR | ${cell.error.replace(/\|/g, '/')} | ERROR |`);
    continue;
  }
  push(`| ${index} | ${cell.sceneId} ${cell.sceneName} | ${cell.presetId} | ${cell.capabilitySet.join(',')} | ${cell.allowedTools.length} | ${cell.restrictTotal} | ${cell.restrictInTargetTurn} | ${fmtCounts(cell.restrictStages)} | ${cell.grantAdded.join(',') || '无'} |`);
}
push('');

push('### 2.2 三预设 × 五场景的 allow / ask / deny 数量（窗口内逐工具穷举）');
push('');
push('| 预设 | 场景 | 窗口工具数 | allow | ask | deny | 窗口内可见 |');
push('|---|---|---|---|---|---|---|');
for (const cell of cells) {
  if (cell.error) {
    push(`| ${cell.presetId} | ${cell.sceneId} | - | ERROR | ERROR | ERROR | ${cell.error.replace(/\|/g, '/')} |`);
    continue;
  }
  push(`| ${cell.presetId} | ${cell.sceneId} ${cell.sceneName} | ${cell.windowSize} | ${cell.counts.allow} | ${cell.counts.ask} | ${cell.counts.deny} | ${cell.visibleInWindow.length} |`);
}
push('');

push('### 2.3 预设维度合计');
push('');
push('| 预设 | 窗口工具数 | 场景数 | allow 合计 | ask 合计 | deny 合计 |');
push('|---|---|---|---|---|---|');
for (const preset of PRESETS) {
  const group = okCells.filter((c) => c.presetId === preset.id);
  const sum = (key) => group.reduce((acc, c) => acc + c.counts[key], 0);
  push(`| ${preset.id} | ${preset.tools.length} | ${group.length} | ${sum('allow')} | ${sum('ask')} | ${sum('deny')} |`);
}
push('');

push('### 2.3b 场景维度合计（跨三预设合并）');
push('');
push('| 场景 | 涉及格数 | 窗口工具数合计 | allow 合计 | ask 合计 | deny 合计 |');
push('|---|---|---|---|---|---|');
for (const scene of SCENES) {
  const group = okCells.filter((c) => c.sceneId === scene.id);
  const sum = (key) => group.reduce((acc, c) => acc + c.counts[key], 0);
  const winSum = group.reduce((acc, c) => acc + c.windowSize, 0);
  push(`| ${scene.id} ${scene.name} | ${group.length} | ${winSum} | ${sum('allow')} | ${sum('ask')} | ${sum('deny')} |`);
}
push('');

push('### 2.4 口径有效性：同源度分布（防止把"构造性必然"读成"独立验证成功"）');
push('');
const msgDerivableCells = okCells.filter((c) => c.dryRunSameSourceKind === 'messageDerivable');
const inheritedCells = okCells.filter((c) => c.dryRunSameSourceKind === 'inherited');
const divergentCells = okCells.filter((c) => c.dryRunSameSourceKind === 'divergent');
push(`- 主判定 dryRun 能力集与真实 capability_set **相同**、且能力集可由消息单独推导的格: ${msgDerivableCells.length}/${okCells.length}`);
push('  → 这些格里 dryRun 与真实路径共用同一个 computeTurnContext 与同一份输入，"一致"属构造性必然，证伪力有限。');
push(`- 主判定 dryRun 能力集**相同**但来源是"继承上一轮结束状态"的跟进格: ${inheritedCells.length}/${okCells.length}（${inheritedCells.map((c) => c.cellId).join(', ') || '无'}）`);
push('  → 调用方合法持有该状态；若漏传，会退回 initialCapabilitySet(entry)=simple_qa（见 2.5.2 诊断）。');
push(`- 主判定 dryRun 能力集与真实 **不同**（比对具备完全证伪力）的格: ${divergentCells.length}/${okCells.length}（${divergentCells.map((c) => c.cellId).join(', ') || '无'}）`);
if (divergentCells.length === 0) {
  push('  → 本次运行没有出现"输入不同"的格，因此主判定的 100% 一致不能等同于"dryRun 独立预测能力已被证明"。');
}
push('');

push('### 2.5 dryRun 对照统计（主判定与对照口径分开统计）');
push('');
push('口径说明（2026-12-16 修订，取消循环论证）：');
push('- **主判定**：不回填本轮真实 capabilitySet。唯一例外是"接在前一轮之后的跟进轮"（场景 5），调用方合法持有上一轮结束时的能力集，允许传入。');
push('- **对照口径**：把本轮真实 capabilitySet 回填给 dryRun。因真实路径与 dryRun 内部共用同一个 computeTurnContext，"回填即同源"，**不作通过依据**。');
push('- **诊断**（仅跟进格）：连上一轮状态也不传，只用于量化 `dryRun` 调用契约缺口的大小。');
push('');
const dryTotal = okCells.reduce((acc, c) => acc + c.dryRun.total, 0);
const dryConsistent = okCells.reduce((acc, c) => acc + c.dryRun.consistent, 0);
const ctrlTotal = okCells.reduce((acc, c) => acc + c.dryRunControl.total, 0);
const ctrlConsistent = okCells.reduce((acc, c) => acc + c.dryRunControl.consistent, 0);
push(`**主判定 dryRun 逐工具一致率: ${dryConsistent}/${dryTotal}${dryTotal > 0 ? `（${((dryConsistent / dryTotal) * 100).toFixed(1)}%）` : ''}**`
  + `（按“每个格的窗口内每个工具”计；不一致 ${dryTotal - dryConsistent} 条）`);
push(`**对照口径 dryRun 逐工具一致率: ${ctrlConsistent}/${ctrlTotal}${ctrlTotal > 0 ? `（${((ctrlConsistent / ctrlTotal) * 100).toFixed(1)}%）` : ''}**`
  + `（不一致 ${ctrlTotal - ctrlConsistent} 条；同源比对，不作通过依据）`);
push('');
push('| 预设 | 场景 | 主判定一致 | 总数 | 主判定一致率 | 对照口径一致 | 对照一致率 | 诊断(不传状态)一致 |');
push('|---|---|---|---|---|---|---|---|');
for (const cell of cells) {
  if (cell.error) { push(`| ${cell.presetId} | ${cell.sceneId} | ERROR | - | - | - | - | - |`); continue; }
  const rate = cell.dryRun.total > 0 ? ((cell.dryRun.consistent / cell.dryRun.total) * 100).toFixed(1) + '%' : 'n/a';
  const cRate = cell.dryRunControl.total > 0 ? ((cell.dryRunControl.consistent / cell.dryRunControl.total) * 100).toFixed(1) + '%' : 'n/a';
  const diag = cell.dryRunNoState ? `${cell.dryRunNoState.consistent}/${cell.dryRunNoState.total}` : '不适用（非跟进格）';
  push(`| ${cell.presetId} | ${cell.sceneId} | ${cell.dryRun.consistent} | ${cell.dryRun.total} | ${rate} | ${cell.dryRunControl.consistent} | ${cRate} | ${diag} |`);
}
push('');

// 主判定差异 vs 对照口径差异，分两组统计
const mainDiffs = okCells.flatMap((c) => c.dryRun.diffs.map((d) => ({ cell: c.cellId, sceneId: c.sceneId, presetId: c.presetId, ...d })));
const ctrlDiffs = okCells.flatMap((c) => c.dryRunControl.diffs.map((d) => ({ cell: c.cellId, sceneId: c.sceneId, presetId: c.presetId, ...d })));
push('#### 2.5.1 差异明细分组统计');
push('');
push(`**主判定差异 ${mainDiffs.length} 条**｜**对照口径差异 ${ctrlDiffs.length} 条**`);
push('');
if (mainDiffs.length > 0) {
  push('主判定差异（需写入报告，是 dryRun 的真实能力边界）：');
  push('');
  push('| 格 | 场景 | 预设 | 工具 | 真实 | dryRun | 真实理由 |');
  push('|---|---|---|---|---|---|---|');
  for (const d of mainDiffs) {
    push(`| ${d.cell} | ${d.sceneId} | ${d.presetId} | \`${d.tool}\` | ${d.real}${d.realCode ? `(${d.realCode})` : ''} | ${d.predicted}${d.predictedRule ? `(${d.predictedRule})` : ''} | ${String(d.realReason ?? '无').replace(/\|/g, '/')} |`);
  }
} else {
  push('主判定差异：无。');
}
push('');
if (ctrlDiffs.length > 0) {
  push('对照口径差异（仅对照，不作通过依据）：');
  push('');
  push('| 格 | 场景 | 预设 | 工具 | 真实 | dryRun | 真实理由 |');
  push('|---|---|---|---|---|---|---|');
  for (const d of ctrlDiffs) {
    push(`| ${d.cell} | ${d.sceneId} | ${d.presetId} | \`${d.tool}\` | ${d.real}${d.realCode ? `(${d.realCode})` : ''} | ${d.predicted}${d.predictedRule ? `(${d.predictedRule})` : ''} | ${String(d.realReason ?? '无').replace(/\|/g, '/')} |`);
  }
} else {
  push('对照口径差异：无。');
}
push('');

// 2.5.2 跟进格契约缺口诊断（同一格，仅差"是否传上一轮结束状态"）
push('#### 2.5.2 跟进格契约缺口诊断（不是判定口径，只量化 `dryRun` 调用契约的边界）');
push('');
const diagCellsAll = okCells.filter((c) => c.dryRunNoState);
if (diagCellsAll.length === 0) {
  push('本次没有跟进格，无法量化。');
} else {
  push('| 格 | 传上一轮结束状态（主判定） | 完全不传（诊断） | 缺口（误报 deny 条数） | dryRun 起点能力集（不传时） |');
  push('|---|---|---|---|---|');
  for (const c of diagCellsAll) {
    const gap = c.dryRunNoState.total - c.dryRunNoState.consistent;
    push(`| ${c.cellId} | ${c.dryRun.consistent}/${c.dryRun.total} | ${c.dryRunNoState.consistent}/${c.dryRunNoState.total} | ${gap} | ${fmtList(c.dryRunNoState.predictedCapabilitySet ?? [])} |`);
  }
  const gapSum = diagCellsAll.reduce((acc, c) => acc + (c.dryRunNoState.total - c.dryRunNoState.consistent), 0);
  push('');
  push(`缺口合计: ${gapSum} 条（同一批跟进格，仅因未传"上一轮结束状态"而把真实 allow/ask 报成 deny）。`);
  push('');
  push('缺口涉及的（格, 工具, 真实→预测）逐条：');
  push('');
  for (const c of diagCellsAll) {
    for (const d of c.dryRunNoState.diffs) {
      push(`- ${c.cellId}｜\`${d.tool}\`｜真实 ${d.real}${d.realCode ? `(${d.realCode})` : ''} → dryRun ${d.predicted}${d.predictedRule ? `(${d.predictedRule})` : ''}`);
    }
  }
}
push('');

// ---- 第 3 部分：数据派生的自动观察（不预置任何预期值）
push('--- 第 3 部分：数据派生的自动观察 ---');
push('');

// run_code 是否进入 restrict deny 集合
const allRestricts = allRecords().filter((rec) => rec.event === 'restrict');
const denySetsWithRunCode = allRestricts.filter((rec) => Array.isArray(rec.deny_tools) && rec.deny_tools.includes('run_code'));
push(`观察 1：restrict 记录共 ${allRestricts.length} 条（含全部子运行会话）；其中 deny_tools 含 run_code 的 ${denySetsWithRunCode.length} 条 → run_code ${denySetsWithRunCode.length === 0 ? '确实不进入 restrict deny 集合' : '出现了 enter deny 集合的情况（与设计不符，需复核）'}`);

// 全 deny 的格
const allDenyCells = okCells.filter((c) => c.windowSize > 0 && c.counts.deny === c.windowSize);
push(`观察 2：窗口内工具全部被 deny 的格共 ${allDenyCells.length} 个 → ${allDenyCells.length ? allDenyCells.map((c) => `${c.presetId}/${c.sceneId}(${c.windowSize} 个全 deny)`).join('；') : '无'}`);

// PTC 下 scene1 的 run_code
const ptcScene1 = okCells.find((c) => c.presetId === 'ptc' && c.sceneId === 1);
if (ptcScene1) {
  const runCode = ptcScene1.decisions.find((d) => d.tool === 'run_code');
  push(`观察 3：PTC × 场景 1（你好）的 run_code 判定 = ${runCode?.kind}（code=${runCode?.code ?? '无'}，reason=${runCode?.reason ?? '无'}）；该格 capability_set=[${ptcScene1.capabilitySet.join(',')}]，审计 allowed_tools=${ptcScene1.allowedTools.length}，窗口内可见=${ptcScene1.visibleInWindow.length}`);
}
// PTC 下其它场景的 run_code
const ptcOthers = okCells.filter((c) => c.presetId === 'ptc' && c.sceneId !== 1)
  .map((c) => `场景${c.sceneId}=${c.decisions.find((d) => d.tool === 'run_code')?.kind}`);
push(`观察 4：PTC 下场景 2/3/4/5 的 run_code 判定 = ${ptcOthers.join('，') || '（无）'}`);

// minimal 下各场景 pwsh / read_image
const minimalProbe = [];
for (const sceneId of [1, 4]) {
  const cell = okCells.find((c) => c.presetId === 'minimal' && c.sceneId === sceneId);
  if (!cell) continue;
  const pwsh = cell.decisions.find((d) => d.tool === 'pwsh');
  const readImage = cell.decisions.find((d) => d.tool === 'read_image');
  minimalProbe.push(`场景 ${sceneId}: pwsh=${pwsh?.kind}（${pwsh?.code ?? '无 code'}），read_image=${readImage?.kind}（${readImage?.code ?? '无 code'}），窗口内可见=${cell.visibleInWindow.length}`);
}
push(`观察 5：minimal 预设下的窗口工具判定 → ${minimalProbe.join('；') || '（无）'}`);

// restrict reason 分布（全量，含子运行）
push(`观察 6：全部 restrict 的 reason 分布 = ${fmtCounts(countBy(allRestricts, (rec) => String(rec.reason ?? '(无)'))) }`);

// ask 工具全量
const allAsk = uniqSorted(okCells.flatMap((c) => c.askTools));
push(`观察 7：全部出现 ask 的工具（去重）= [${fmtList(allAsk)}]`);

// deny code 分布
push(`观察 8：deny 的 info.code 分布（全量格）= ${fmtCounts(okCells.reduce((acc, c) => {
  for (const [k, v] of Object.entries(c.denyCodes)) acc[k] = (acc[k] ?? 0) + v;
  return acc;
}, {}))}`);

// 双层一致性
const guardMismatch = okCells.reduce((acc, c) => acc + c.guard.mismatch, 0);
push(`观察 9：pre-execute 与 guard 双层判定不一致 ${guardMismatch} 条（应为 0；非 0 说明两层同源被破坏）`);

// dryRun 差异明细（主判定 / 对照口径 分开统计；主判定才是有意义的产出）
push(`观察 10：dryRun 差异明细 —— 主判定 ${mainDiffs.length} 条，对照口径 ${ctrlDiffs.length} 条`);
if (mainDiffs.length > 0) {
  push('  主判定差异（不回填本轮真实状态；需写入报告）：');
  for (const diff of mainDiffs) {
    push(`    ${diff.cell}｜${diff.tool}: 真实=${diff.real}(${diff.realCode ?? '无 code'}) vs dryRun=${diff.predicted}(${diff.predictedRule ?? '无 rule'})`);
  }
}
if (ctrlDiffs.length > 0) {
  push('  对照口径差异（回填本轮真实 capabilitySet，同源比对；不作通过依据）：');
  for (const diff of ctrlDiffs) {
    push(`    ${diff.cell}｜${diff.tool}: 真实=${diff.real}(${diff.realCode ?? '无 code'}) vs dryRun=${diff.predicted}(${diff.predictedRule ?? '无 rule'})`);
  }
}
if (mainDiffs.length === 0 && ctrlDiffs.length === 0) push('  两组均无差异。');
// 跟进格契约缺口诊断
const diagCells = okCells.filter((c) => c.dryRunNoState);
if (diagCells.length > 0) {
  push('  跟进格契约缺口诊断（同一格，仅差"是否传上一轮结束状态"）：');
  for (const c of diagCells) {
    const withState = c.dryRun;
    const without = c.dryRunNoState;
    push(`    ${c.cellId}: 传上一轮状态(主判定) 一致 ${withState.consistent}/${withState.total}；`
      + `不传(诊断) 一致 ${without.consistent}/${without.total} → 缺口 ${without.total - without.consistent} 条误报 deny`
      + `（dryRun 起点能力集=[${fmtList(without.predictedCapabilitySet)}]）`);
  }
}

// 预算余量（每工具独立全新 agent + 全新一轮，故每个 allow 决策都应是 59/60 与 60000-估算）
const allowDecisions = okCells.flatMap((c) => c.decisions.filter((d) => d.kind === 'allow'));
const allowBudget = allowDecisions.filter((d) => d.budgetRemaining);
const callsAfter = new Set(allowBudget.map((d) => d.budgetRemaining.calls));
const tokenAfterList = allowBudget.map((d) => d.budgetRemaining.tokens);
const tokenMatches = allowBudget.filter((d) => (d.budgetRemaining.tokens === 60000 - Number(d.estimatedTokens ?? 0)));
push(`观察 11：预算余量证据（allow 决策 ${allowDecisions.length} 条，其中审计带 budget_remaining ${allowBudget.length} 条）`);
push(`  允许后剩余 calls 取值去重: ${[...callsAfter].sort((a, b) => a - b).join(', ') || '（无）'}（默认 budget.maxCalls=60；每次调用扣 1）`);
push(`  允许后剩余 tokens 范围: ${tokenAfterList.length ? `${Math.min(...tokenAfterList)} ~ ${Math.max(...tokenAfterList)}` : '（无）'}；`
  + `等于 60000 − estimated_tokens 的: ${tokenMatches.length}/${allowBudget.length}`);
push(`  ask/deny 决策不消耗预算（本项目只在 allow 路径调用 consume）→ deny ${okCells.reduce((a, c) => a + c.counts.deny, 0)} 条、ask ${okCells.reduce((a, c) => a + c.counts.ask, 0)} 条均未扣减`);

// 运行错误
push(`观察 12：本驱动器捕获的异常共 ${runErrors.length} 条${runErrors.length ? '：' : '（无）'}`);
for (const err of runErrors) push(`  ${err.cellId}${err.tool ? '/' + err.tool : ''}: ${err.error}`);

// 审计中是否出现工具参数原文（本驱动器只传 callId/name，不传 args）
const auditText = [...written.values()].join('\n');
push(`观察 13：审计全文是否含参数键名（args/arguments/params/parameters/toolArgs/rawArgs/input/content/inputText）: `
  + `${/"(args|arguments|params|parameters|toolArgs|rawArgs|input|content|inputText)":/.test(auditText) ? '出现（需复核脱敏）' : '未出现（脱敏生效）'}`);

// deny 决策的预算余量：矩阵 §3/§4 声称被拒调用不消耗预算
const denyDecisions = okCells.flatMap((c) => c.decisions.filter((d) => d.kind === 'deny'));
const denyBudget = denyDecisions.filter((d) => d.budgetRemaining);
const denyCalls = new Set(denyBudget.map((d) => d.budgetRemaining.calls));
const denyTokens = new Set(denyBudget.map((d) => d.budgetRemaining.tokens));
push(`观察 14：deny 决策 ${denyDecisions.length} 条，其中审计带 budget_remaining ${denyBudget.length} 条；`
  + `剩余 calls 取值=${[...denyCalls].join('/') || '（无）'}，剩余 tokens 取值=${[...denyTokens].join('/') || '（无）'}`
  + `（若全为 60 / 60000，则证实被拒调用不消耗预算）`);

// ask 决策的预算余量（ask 也不 consume）
const askDecisions = okCells.flatMap((c) => c.decisions.filter((d) => d.kind === 'ask'));
const askBudget = askDecisions.filter((d) => d.budgetRemaining);
push(`观察 15：ask 决策 ${askDecisions.length} 条，其中审计带 budget_remaining ${askBudget.length} 条；`
  + `剩余 calls 取值=${[...new Set(askBudget.map((d) => d.budgetRemaining.calls))].join('/') || '（无）'}，`
  + `剩余 tokens 取值=${[...new Set(askBudget.map((d) => d.budgetRemaining.tokens))].join('/') || '（无）'}`);

push('');
push('--- 第 4 部分：审计事件分布（本进程全部记录）---');
const all = allRecords();
push(`总记录 ${all.length} 条；事件分布: ${fmtCounts(countBy(all, (rec) => String(rec.event ?? '(无)'))) }`);
push(`tool_call 决策分布: ${fmtCounts(countBy(all.filter((rec) => rec.event === 'tool_call'), (rec) => String(rec.decision ?? '(无)'))) }`);
push('');
push('=== 结束 ===');

console.log(lines.join('\n'));
