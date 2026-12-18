/**
 * Phase 10 进程内一致性探针（第二份独立实现）。
 *
 * 目的：补上真实审计样本的**多样性**缺口——现有审计（D:\DSHData 下的 tools_access_audit）
 * 只能给出 5 个有效独立样本，且都不来自矩阵规定的五个触发场景。本探针在**同一进程内**
 * 用真实插件代码（index.js + lib/*）搭配 mock 宿主，覆盖 7 个不同意图场景，
 * 对 registry 全部工具（78 个）逐一比对 `dryRun` 预测与真实 `tools/pre-execute` 判定。
 *
 * 与 scripts/probes/phase10-consistency.mjs 的关系（重要，避免误读为"同一份实现自证"）：
 *   - 那个脚本面向**真实审计记录**做离线重算（先落盘、后重算 computeTurnContext）；
 *     本探针面向**进程内真实钩子返回值**（在线调用 dryRun 与 pre-execute）。
 *   - 那个脚本没有导出任何可复用函数，因此这里的比对器是**第二份独立实现**。
 *     两份独立实现给出同一结论，本身构成交叉验证；但它们都不能替代宿主实机轮次。
 *
 * evidenceLevel: "in-process" —— 真实插件代码 + mock 宿主，**不是** DSH 宿主实机轮次。
 *
 * 2026-12-16 修订（取消循环论证）：
 *   旧版把**本轮真实运行得到的 capabilitySet** 回填给 dryRun 当 previousCapabilitySet，
 *   而 index.js 真实路径与 lib/ops.js 的 dryRun 内部调用的是同一个 computeTurnContext，
 *   等于"用正确答案预测正确答案"，因此旧版的 546/546 一致不构成独立验证。
 *   修订后口径：
 *     A 独立复算        —— { available }，不传 capabilitySet / intentTags（主判定）
 *     B 独立复算+标签   —— { available, intentTags: 该场景真实 intentTags }（主判定）
 *     C 状态回填        —— { available, capabilitySet: 本轮真实 capabilitySet }（**仅对照，不作通过依据**）
 *   例外：场景 5 是接在场景 4 之后的跟进轮，调用方合法持有"上一轮结束时"的能力集，
 *   因此场景 5 的 A/B 允许传场景 4 结束时的 capabilitySet；其余场景（1/2/3/4/6/7）一律不传。
 *   注意：修订前的"附加口径C"（完全不回填 capabilitySet）在语义上对应修订后的口径 A；
 *   但场景 5 按例外规则继承上一轮状态，所以旧版那 30 条差异现在出现在"诊断D-漏传状态"里，
 *   而不是 A/B 的 mismatch —— 这正是"同源≠等价"的缺口量化（见输出「跟进轮契约缺口量化」）。
 *
 * 运行（Node 侧一律通过 Electron 的 ELECTRON_RUN_AS_NODE 运行，不用系统 node）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' 'E:\OwnSpace\dsh-tools-access\scripts\probes\phase10-inproc.mjs'
 *
 * 边界（本脚本遵守，不做任何越权动作）：
 *   - 不调用模型 API：插件配置 llmFallback=false；
 *   - 不写 D:\DSHData：审计存储域用内存实现，只在内存里留记录；
 *   - 不启停 DSH 进程，不修改任何既有文件；
 *   - 不硬编码任何预期数字：所有统计量都来自本次运行。
 */

import { apply } from '../../index.js';
import { createRegistry } from '../../lib/registry.js';
import { dryRun } from '../../lib/ops.js';
import { normalizeConfig } from '../../lib/config.js';
import { parseIntentDetailed } from '../../lib/intent.js';

const EVIDENCE_LEVEL = 'in-process';

// ---------------------------------------------------------------- mock 宿主（形状照抄 tests/capability-proposal.test.js）

/** mock 宿主对插件暴露的工具名（与 capability-proposal.test.js 的 TOOLS 一致）。 */
const MOCK_TOOLS = [
  'read', 'glob', 'grep', 'bash', 'pwsh', 'write',
  'subagent', 'agent_teams', 'agent_teams_delete', 'run_code', 'web_search', 'present',
];

const ENTER = () => ({ kind: 'enter', messages: [] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let msgSeq = 0;
function userMsg(text) {
  msgSeq += 1;
  return { id: `u${msgSeq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

/**
 * mock 宿主 ctx：只实现插件真正用到的 surface（logger/get/tools/on/effect）。
 * 比测试版多注入一个 `commands` 服务，用来读插件内部的真实状态快照
 * （/tools-access status 命令 → lib/ops.js statusSnapshot），避免探针自己猜状态。
 */
function makeHarness(services = {}) {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get(name) { return services[name]; },
    tools: {
      guard(fn) {
        guards.push(fn);
        return () => {
          const i = guards.indexOf(fn);
          if (i >= 0) guards.splice(i, 1);
        };
      },
      getAll() { return MOCK_TOOLS; },
      names() { return { known: new Set(MOCK_TOOLS), restrictable: new Set(MOCK_TOOLS) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    effect(fn) {
      const d = fn();
      effects.push(d);
      return () => {};
    },
  };
  const emit = (event, payload, ...rest) => {
    for (const h of [...(handlers.get(event) ?? [])]) h(payload, ...rest);
  };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  return { ctx, emit, waterfall, guards, effects, services };
}

/** mock Agent：session.id 决定插件 state 的 key；idle 状态避免"运行中补充消息"分支。 */
function makeAgent(id, options = {}) {
  const filters = [];
  const injected = [];
  const agent = {
    id,
    status: options.status ?? 'idle',
    session: { id, header: { origin: options.origin ?? 'primary' } },
    ctx: {
      tools: {
        getAll() { return MOCK_TOOLS; },
        names() { return { known: new Set(MOCK_TOOLS), restrictable: new Set(MOCK_TOOLS) }; },
        restrict(filter) {
          filters.push(filter);
          const layer = filter;
          let done = false;
          return () => {
            if (done) return;
            done = true;
            agent.released.push(layer);
          };
        },
      },
      effect(fn) {
        const d = fn();
        agent.agentEffects.push(d);
        return () => d?.();
      },
    },
    inject(msg) { injected.push(msg); },
    filters,
    released: [],
    injected,
    agentEffects: [],
  };
  return agent;
}

/**
 * 内存 storageDomain：形状与测试里的 makeMemoryStorage 一致。
 * 用途是把审计写到**内存**（绝不落盘），同时让探针能读回插件自己写的审计记录，
 * 用插件的审计视图交叉核对探针观测到的 allow/ask/deny 计数。
 */
function makeMemoryStorage(written) {
  return {
    async open() {
      return {
        table() {
          return {
            keys: () => [...written.keys()],
            entries: () => [...written.entries()],
            put: async (key, value) => { written.set(key, value); },
          };
        },
        async close() {},
      };
    },
  };
}

// ---------------------------------------------------------------- 场景定义

/**
 * 场景集：矩阵规定的五个触发场景 + 两个自造边界场景。
 * `matrixTags` 只用于**显示**"矩阵预期"，不参与任何判定（判定只看运行结果）。
 */
const SCENARIOS = [
  {
    id: 1,
    label: '简单问答',
    message: '你好',
    matrixTags: ['simple_qa'],
    replay: [],
  },
  {
    id: 2,
    label: '编码修复',
    message: '修复 bug 并运行测试',
    matrixTags: ['coding'],
    replay: [],
  },
  {
    id: 3,
    label: '定时/自动化',
    message: '创建定时任务并持续执行',
    matrixTags: ['file_ops', 'automation'],
    replay: [],
  },
  {
    id: 4,
    label: '多 Agent 并行',
    message: '用多个 Agent 并行处理这个任务',
    matrixTags: ['multi_agent', 'parallel'],
    replay: [],
  },
  {
    id: 5,
    label: '跟进「继续」',
    message: '继续',
    matrixTags: ['multi_agent', 'parallel'],
    replay: ['用多个 Agent 并行处理这个任务'],
    note: '接在场景 4 之后：每轮探针先在同一个 agent 上重放场景 4 的一轮，再发「继续」，用于验证能力集保持',
    // 跟进轮例外（见文件头规则）：只有这种接在前一轮之后的跟进消息，调用方才合法持有"上一轮结束时"的能力集。
    // 因此本场景的 A/B 允许传场景 4 的结束状态；其余场景一律不传（那是循环论证）。
    followUpFrom: 4,
  },
  {
    id: 6,
    label: '边界：研究类',
    message: '帮我看看这个项目的架构',
    matrixTags: ['research'],
    replay: [],
    boundary: true,
  },
  {
    id: 7,
    label: '边界：shell 类',
    message: '执行这个 shell 命令',
    matrixTags: ['shell'],
    replay: [],
    boundary: true,
  },
];

// ---------------------------------------------------------------- 比对器（本探针自己的实现，与 phase10-consistency.mjs 无关）

/**
 * 真实 pre-execute 返回值的归类。
 * 返回 cls ∈ {'allow','ask','deny','budget','unmapped'}。
 * 预算类 deny 单列不判：真实 deny 的 code 为 BUDGET_EXCEEDED，或 reason 含「预算」
 * （含 proposal-budget-deny 那种 code=APPROVAL_DISABLED 但 reason 是预算不足的情况）。
 */
function classifyRealResult(result) {
  const kind = typeof result?.kind === 'string' ? result.kind : '';
  const code = result?.info?.code ?? null;
  const reason = String(result?.reason ?? '');
  if (kind === 'allow') return { cls: 'allow', code, reason };
  if (kind === 'ask') return { cls: 'ask', code, reason };
  if (kind === 'deny') {
    if (code === 'BUDGET_EXCEEDED' || /预算/.test(reason)) return { cls: 'budget', code, reason };
    return { cls: 'deny', code, reason };
  }
  return { cls: 'unmapped', code, reason, rawKind: kind || '(空)' };
}

/**
 * 单工具比对：预测 action vs 真实归类。
 * 这个函数就是主循环使用的同一份实现，自检段也用它，用来证明它不是恒真。
 * @returns {'agree'|'mismatch'|'budget'|'unmapped'}
 */
function compareTool(predictedAction, realCls) {
  if (realCls === 'budget') return 'budget';
  if (realCls === 'unmapped') return 'unmapped';
  return predictedAction === realCls ? 'agree' : 'mismatch';
}

function newTally() {
  return {
    compared: 0,
    agree: 0,
    mismatch: 0,
    budget: 0,
    unmapped: 0,
    mismatches: [],
    budgets: [],
    unmappedList: [],
  };
}

/**
 * 集合级比对（本探针自己的实现）：防止"计数相等但成员不同"被误读成一致。
 * 例：两侧都 allow=33，但一侧 allow 的是 A 集合、另一侧是 B 集合。
 */
function compareSets(predictedList, actualList) {
  const predicted = new Set(predictedList);
  const actual = new Set(actualList);
  const onlyPredicted = [...predicted].filter((x) => !actual.has(x)).sort();
  const onlyActual = [...actual].filter((x) => !predicted.has(x)).sort();
  return {
    ok: onlyPredicted.length === 0 && onlyActual.length === 0,
    predictedSize: predicted.size,
    actualSize: actual.size,
    onlyPredicted,
    onlyActual,
  };
}

// ---------------------------------------------------------------- 单次探针

/** 通过插件自己的 /tools-access status 命令读内部状态（不猜、不复制状态字段）。 */
function readStatusSnapshot(harness, agent) {
  const def = (harness.services.commands?.registered ?? [])[0];
  if (!def || typeof def.handler !== 'function') throw new Error('未注册 tools-access 命令，无法读取状态快照');
  const res = def.handler({ agent, rawInput: 'status' });
  if (!res || res.kind !== 'success' || typeof res.text !== 'string') {
    throw new Error('status 命令未返回快照：' + JSON.stringify(res));
  }
  return JSON.parse(res.text);
}

/**
 * 对一个场景 + 一个工具做一次完整探针。
 * **每次都是全新 agent**：allow 会消耗预算，共用 agent 会造成预算污染。
 * 场景 5 需要在同一 agent 上先重放前一轮（否则能力集无从"保持"）。
 */
async function probeOnce(harness, scenario, toolName, agentId) {
  const agent = makeAgent(agentId);
  harness.emit('agent/created', { agent });

  let turn = 1;
  for (const text of scenario.replay) {
    const replayMsg = userMsg(text);
    harness.emit('agent/inbox/inserted', { agent, message: replayMsg });
    await harness.waterfall('agent/pre-step', { agent, messages: [replayMsg], turn, step: 1 }, ENTER);
    turn += 1;
  }

  const msg = userMsg(scenario.message);
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  await harness.waterfall('agent/pre-step', { agent, messages: [msg], turn, step: 1 }, ENTER);

  const snapshot = readStatusSnapshot(harness, agent);
  const callId = `call-s${scenario.id}-${toolName}`;
  const real = await harness.waterfall(
    'tools/pre-execute',
    { name: toolName, agent, callId },
    () => ({ kind: 'allow', passthrough: true }),
  );
  return { agent, snapshot, real };
}

// ---------------------------------------------------------------- 输出辅助

function pad(text, width) {
  const s = String(text);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function short(text, max = 70) {
  const s = String(text ?? '').replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function countByClass(entries) {
  const out = { allow: 0, ask: 0, deny: 0, budget: 0, unmapped: 0 };
  for (const e of entries) out[e.cls] = (out[e.cls] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------- 主流程

const rawConfig = { llmFallback: false };
const normalized = normalizeConfig(rawConfig);
const registry = createRegistry(normalized.registryOverrides);
const ALL_TOOLS = registry.names();
const TOTAL_TOOLS = ALL_TOOLS.length;

const written = new Map(); // 审计记录（内存）
const commands = {
  registered: [],
  register(def) { commands.registered.push(def); return () => {}; },
};

const harness = makeHarness({
  storageDomain: makeMemoryStorage(written),
  commands,
});

apply(harness.ctx, rawConfig);

console.log('=== Phase 10 进程内一致性探针（真实插件代码 + mock 宿主，第二份独立实现）===');
console.log(`evidenceLevel: "${EVIDENCE_LEVEL}"`);
console.log('** 本报告为进程内复现（真实插件代码 + mock 宿主），不是 DSH 宿主实机轮次。**');
console.log(`运行时: node ${process.version}（Electron ${process.versions.electron ?? 'n/a'}，ELECTRON_RUN_AS_NODE）`);
console.log(`插件入口: E:\\OwnSpace\\dsh-tools-access\\index.js（apply(ctx, config) 真实接线，含 guard / agent 事件 / pre-execute）`);
console.log(`插件配置: ${JSON.stringify(rawConfig)} → llmFallback=${normalized.llmFallback}，approvalMode=${normalized.approvalMode}，`
  + `budget=${normalized.budget.maxCalls}/${normalized.budget.maxTokens}（warnRatio ${normalized.budget.warnRatio}），`
  + `sessionBudget=${normalized.sessionBudget ? '有' : 'null'}，onBudgetExceeded=${normalized.onBudgetExceeded}，`
  + `capabilityGuard=${normalized.capabilityGuard}，scenarios=${Object.keys(normalized.scenarios).length} 个`);
console.log('配置说明: 与生产默认配置的**唯一**差异是 llmFallback=false（本环境禁止调用模型 API）；');
console.log(`         7 条消息均不满足 LLM 兜底条件（泛化标签 + 长度 >= llmMinLength=${normalized.llmMinLength}），因此该开关不改变判定路径。`);
console.log(`审计: 已启用，但 storageDomain 为内存实现（不写 D:\\DSHData），用于事后交叉核对插件自己的审计视图。`);
console.log(`registry 工具数: ${TOTAL_TOOLS}；真实 pre-execute 的 universe 同为 ${TOTAL_TOOLS}（offeredTools ∪ registry.names()）`);
console.log(`探测规模: ${SCENARIOS.length} 场景 × ${TOTAL_TOOLS} 工具 = ${SCENARIOS.length * TOTAL_TOOLS} 次真实 pre-execute（每工具一个全新 agent）`);
console.log('真实判定语义（必须这样读）: 真实 kind=allow 表示"pre-execute 放行并把决定交还宿主"（next() → 本脚本的兜底 {kind:allow}），');
console.log('   不是"宿主已执行成功"；kind=ask/deny 才是插件自己下的判定。');
console.log('另用插件注册的 guard（同步兜底）作第三条观测路径交叉核对：guard 只看"在不在 allowedTools + 能力校验 + 预算"，不做审批，');
console.log('   因此它的放行面应与"allow ∪ ask"对齐，而不是与 pre-execute 的 allow 对齐。');
console.log('');
console.log('口径定义（2026-12-16 修订，取消循环论证）：');
console.log('  A 独立复算（主判定）     : dryRun({ available })，不传 capabilitySet / intentTags');
console.log('  B 独立复算+真实标签（主判定）: dryRun({ available, intentTags: <该场景真实 intentTags> })，仍不回填 capabilitySet');
console.log('  C 状态回填（**仅对照**）  : dryRun({ available, capabilitySet: <本轮真实 capabilitySet> }) —— 与真实路径同源，不作通过依据');
console.log('  跟进轮例外: 只有"接在前一轮之后的跟进轮"（本脚本仅场景 5）调用方才合法持有上一轮结束时的能力集，其 A/B 允许传该状态。');
console.log('             其余场景（1/2/3/4/6/7）一律不传 —— 传了就是"用正确答案预测正确答案"。');
console.log('');

// ---- 逐场景
const scenarioResults = [];

for (const scenario of SCENARIOS) {
  const entries = [];
  const snapshotSignatures = new Set();
  let firstSnapshot = null;

  for (let i = 0; i < TOTAL_TOOLS; i += 1) {
    const toolName = ALL_TOOLS[i];
    const probe = await probeOnce(harness, scenario, toolName, `probe-s${scenario.id}-${i}`);
    if (!firstSnapshot) firstSnapshot = probe.snapshot;
    snapshotSignatures.add(JSON.stringify({
      capabilitySet: probe.snapshot.capabilitySet,
      allowedTools: [...probe.snapshot.allowedTools].sort(),
      intentTags: probe.snapshot.intentTags,
      scenario: probe.snapshot.scenario,
    }));
    const realInfo = classifyRealResult(probe.real);
    // guard 交叉核对（第三条观测路径）：插件注册的同步兜底 guard，语义是"是否在 allowedTools 内
    // 且能力校验通过"，不做审批判定。用同一个 callId 调用，命中 ownCall 分支避免二次扣预算。
    let guardResult;
    try {
      guardResult = harness.guards[0]
        ? harness.guards[0]({ name: toolName, agent: probe.agent, callId: `call-s${scenario.id}-${toolName}` })
        : '(无 guard)';
    } catch (error) {
      guardResult = { thrown: error?.message ?? String(error) };
    }
    const guardDenied = Boolean(guardResult && typeof guardResult === 'object' && guardResult.reason);
    entries.push({
      tool: toolName,
      cls: realInfo.cls,
      code: realInfo.code,
      reason: realInfo.reason,
      rawKind: realInfo.rawKind ?? probe.real?.kind,
      guardAllowed: !guardDenied,
      guardReason: guardDenied ? short(guardResult.reason, 80) : '',
    });
  }

  // ---- 预测口径（2026-12-16 修订：取消循环论证，不再把本轮答案喂给预测器）
  // 跟进轮例外（一句话规则）：只有"接在前一轮之后的跟进消息"（scenario.followUpFrom 非空）调用方才合法持有
  // 上一轮结束时的 capabilitySet，允许传给 A/B；其余场景一律不传——传了就是"用正确答案预测正确答案"。
  const followUpBase = scenario.followUpFrom
    ? (scenarioResults.find((r) => r.scenario.id === scenario.followUpFrom)?.firstSnapshot.capabilitySet ?? [])
    : null;
  const indepOptions = followUpBase
    ? { available: ALL_TOOLS, capabilitySet: followUpBase, entry: 'simple_qa' }
    : { available: ALL_TOOLS, entry: 'simple_qa' };
  // 口径A（主判定）：独立复算，不传 capabilitySet（跟进轮除外）、不传 intentTags，dryRun 自行 parseIntent
  const predA = dryRun(normalized, scenario.message, { ...indepOptions });
  // 口径B（主判定）：独立复算 + 该场景真实 intentTags（仍不回填 capabilitySet，跟进轮除外）
  const predB = dryRun(normalized, scenario.message, { ...indepOptions, intentTags: firstSnapshot.intentTags });
  const mapA = new Map(predA.decisions.map((d) => [d.tool, d]));
  const mapB = new Map(predB.decisions.map((d) => [d.tool, d]));

  // 口径C（仅对照，不作通过依据）：状态回填——把本轮真实 capabilitySet 传给 dryRun。
  // 因真实路径与 dryRun 内部共用同一个 computeTurnContext，"回填即同源"，它的高一致率不构成独立验证。
  const predC = dryRun(normalized, scenario.message, { available: ALL_TOOLS, capabilitySet: firstSnapshot.capabilitySet, entry: 'simple_qa' });
  const mapC = new Map(predC.decisions.map((d) => [d.tool, d]));

  const tallies = { A: newTally(), B: newTally(), C: newTally() };
  const maps = { A: mapA, B: mapB, C: mapC };
  for (const entry of entries) {
    for (const tag of ['A', 'B', 'C']) {
      const tally = tallies[tag];
      const decision = maps[tag].get(entry.tool);
      const predictedAction = decision?.action ?? '(缺失)';
      const verdict = compareTool(predictedAction, entry.cls);
      tally.compared += 1;
      if (verdict === 'agree') tally.agree += 1;
      else if (verdict === 'mismatch') {
        tally.mismatch += 1;
        tally.mismatches.push({
          口径: tag,
          场景: `${scenario.id}-${scenario.label}`,
          工具: entry.tool,
          真实: `${entry.cls}${entry.code ? '(' + entry.code + ')' : ''}`,
          预测: `${predictedAction}${decision?.rule ? '(' + decision.rule + ')' : ''}`,
          真实理由: short(entry.reason, 90),
          预测理由: short(decision?.reason, 90),
        });
      } else if (verdict === 'budget') {
        tally.budget += 1;
        tally.budgets.push({ 场景: `${scenario.id}-${scenario.label}`, 工具: entry.tool, 真实理由: short(entry.reason, 90) });
      } else {
        tally.unmapped += 1;
        tally.unmappedList.push({ 场景: `${scenario.id}-${scenario.label}`, 工具: entry.tool, 真实: entry.rawKind });
      }
    }
  }
  const tallyA = tallies.A;
  const tallyB = tallies.B;
  const tallyC = tallies.C;

  // 同源度诊断（解释"为什么取消回填后 A/B 仍可能 100%"）：
  // dryRun 与真实路径调用的是同一个 computeTurnContext。若两侧能力集输入相同，则一致是**结构性必然**，
  // 不构成独立验证；只有输入确实不同（例如调用方无法取得上一轮状态）时，比对才具备证伪力。
  const sameCapabilityInput = JSON.stringify(predA.capabilitySet) === JSON.stringify(firstSnapshot.capabilitySet);
  // 同源性质分三类（决定这份"一致"到底有多少证伪力）：
  //   messageDerivable —— 首轮场景，能力集 = initialCapabilitySet(entry) ∪ parseIntent(message)，同一函数、同一输入 → 构造性必然
  //   inherited        —— 跟进轮，能力集来自"上一轮结束状态"（调用方合法持有）；此时不传就会掉回 simple_qa（见诊断D）
  //   divergent        —— 两侧能力集确实不同，比对具备完全证伪力
  const sameSourceKind = !sameCapabilityInput
    ? 'divergent'
    : scenario.followUpFrom ? 'inherited' : 'messageDerivable';

  // 集合级比对：真实"放行面"（allow+ask）vs 预测"放行面"
  // 注意：预算类 deny 的工具此刻仍在 allowedTools 内（被预算而非策略挡住），
  // 因此与"插件内部 allowed_tools"比对时要把预算类并入放行面，否则会误报集合差异。
  const realPassSet = entries.filter((e) => e.cls === 'allow' || e.cls === 'ask').map((e) => e.tool);
  const realPassWithBudget = entries
    .filter((e) => e.cls === 'allow' || e.cls === 'ask' || e.cls === 'budget')
    .map((e) => e.tool);
  const predPassA = predA.decisions.filter((d) => d.action === 'allow' || d.action === 'ask').map((d) => d.tool);
  const predPassB = predB.decisions.filter((d) => d.action === 'allow' || d.action === 'ask').map((d) => d.tool);
  const predPassC = predC.decisions.filter((d) => d.action === 'allow' || d.action === 'ask').map((d) => d.tool);
  const setCmpA = compareSets(predPassA, realPassSet);
  const setCmpB = compareSets(predPassB, realPassSet);
  const setCmpC = compareSets(predPassC, realPassSet);
  // 真实 allowed_tools（插件内部状态）与真实"放行面"必须相等（口径自洽检查）
  const setInternal = compareSets(firstSnapshot.allowedTools, realPassSet);

  // guard 交叉核对（第三条观测路径）：guard 只看"是否在 allowedTools 内 + 能力校验 + 预算"，
  // 不做审批。所以它的语义应与预测"放行面"(allow∪ask) 对齐，而不是与预 execute 的 allow 对齐。
  const guardAllowSet = entries.filter((e) => e.guardAllowed).map((e) => e.tool);
  const guardVsPassA = compareSets(guardAllowSet, predPassA);
  const guardVsPassB = compareSets(guardAllowSet, predPassB);
  const guardVsPassC = compareSets(guardAllowSet, predPassC);
  // guard 与真实"放行面"也应一致（两条真实路径互校）
  const guardVsRealPass = compareSets(guardAllowSet, realPassSet);

  const realCounts = countByClass(entries);
  const predCountsA = { allow: 0, ask: 0, deny: 0 };
  for (const d of predA.decisions) predCountsA[d.action] = (predCountsA[d.action] ?? 0) + 1;
  const predCountsB = { allow: 0, ask: 0, deny: 0 };
  for (const d of predB.decisions) predCountsB[d.action] = (predCountsB[d.action] ?? 0) + 1;
  const predCountsC = { allow: 0, ask: 0, deny: 0 };
  for (const d of predC.decisions) predCountsC[d.action] = (predCountsC[d.action] ?? 0) + 1;

  const allowedSize = firstSnapshot.allowedTools.length;
  const realAllowedCheck = realCounts.allow + realCounts.ask + realCounts.budget;
  const parsed = parseIntentDetailed(scenario.message);

  // ---- 契约缺口诊断（**不是** A/B/C 任何一口径，纯诊断，不参与通过判定）
  // 同一个跟进轮，如果调用方**漏传** capabilitySet，dryRun 还能对上多少？
  // 只有跟进轮才有意义（首轮场景 capabilitySet 本就等于 initialCapabilitySet，漏传无影响）。
  let diagMissingState = null;
  if (scenario.followUpFrom) {
    const predD = dryRun(normalized, scenario.message, { available: ALL_TOOLS, entry: 'simple_qa' });
    const mapD = new Map(predD.decisions.map((d) => [d.tool, d]));
    const tD = newTally();
    for (const entry of entries) {
      const decision = mapD.get(entry.tool);
      const predictedAction = decision?.action ?? '(缺失)';
      const verdict = compareTool(predictedAction, entry.cls);
      tD.compared += 1;
      if (verdict === 'agree') tD.agree += 1;
      else if (verdict === 'mismatch') {
        tD.mismatch += 1;
        tD.mismatches.push({
          口径: 'D-漏传状态(诊断)',
          场景: `${scenario.id}-${scenario.label}`,
          工具: entry.tool,
          真实: `${entry.cls}${entry.code ? '(' + entry.code + ')' : ''}`,
          预测: `${predictedAction}${decision?.rule ? '(' + decision.rule + ')' : ''}`,
          真实理由: short(entry.reason, 90),
          预测理由: short(decision?.reason, 90),
        });
      } else if (verdict === 'budget') tD.budget += 1;
      else tD.unmapped += 1;
    }
    diagMissingState = { tally: tD, predictedCapabilitySet: [...predD.capabilitySet], intentTags: [...predD.intentTags] };
  }

  console.log(`--- 场景 ${scenario.id}/${SCENARIOS.length}：${scenario.label}｜消息「${scenario.message}」${scenario.boundary ? '（边界场景）' : ''} ---`);
  if (scenario.note) console.log(`说明: ${scenario.note}`);
  console.log(`矩阵预期意图: ${scenario.matrixTags.join(', ')}`);
  console.log(`真实 intent_tags: ${firstSnapshot.intentTags.join(', ') || '(空)'}`
    + `　${JSON.stringify(firstSnapshot.intentTags) === JSON.stringify(scenario.matrixTags) ? '（与矩阵预期一致）' : '（与矩阵预期不同 → 见报告）'}`);
  console.log(`规则命中（parseIntentDetailed.matched）: ${parsed.matched.join(', ') || '(无，走 simple_qa 兜底)'}`);
  console.log(`capability_set: [${firstSnapshot.capabilitySet.join(', ')}]`);
  console.log(`allowed_tools: ${allowedSize} / universe ${TOTAL_TOOLS}`);
  console.log(`allowed_tools 名单: [${[...firstSnapshot.allowedTools].sort().join(', ')}]`);
  console.log(`真实判定: allow=${realCounts.allow} ask=${realCounts.ask} deny=${realCounts.deny}`
    + `（预算类单列 ${realCounts.budget}，unmapped ${realCounts.unmapped}）`);
  console.log(`真实 ask 工具: [${entries.filter((e) => e.cls === 'ask').map((e) => e.tool).sort().join(', ') || '(无)'}]`);
  console.log(`口径A-独立复算（主判定）: dryRun 传入 capabilitySet=${followUpBase ? `[${followUpBase.join(', ')}]（跟进轮，来自场景 ${scenario.followUpFrom} 结束状态）` : '(不传)'}，`
    + `自解析 intent_tags=[${predA.intentTags.join(', ')}]；`
    + `预测 allow=${predCountsA.allow} ask=${predCountsA.ask} deny=${predCountsA.deny}；一致 ${tallyA.agree}/${tallyA.compared}，mismatch ${tallyA.mismatch}`);
  console.log(`口径B-独立复算+标签（主判定）: 同一 capabilitySet 口径，另传真实 intent_tags=[${predB.intentTags.join(', ')}]；`
    + `预测 allow=${predCountsB.allow} ask=${predCountsB.ask} deny=${predCountsB.deny}；一致 ${tallyB.agree}/${tallyB.compared}，mismatch ${tallyB.mismatch}`);
  console.log(`口径C-状态回填（**仅对照，不作通过依据**）: 回填本轮真实 capabilitySet=[${firstSnapshot.capabilitySet.join(', ')}]，`
    + `dryRun 起点能力集=[${predC.capabilitySet.join(', ')}]，`
    + `预测 allow=${predCountsC.allow} ask=${predCountsC.ask} deny=${predCountsC.deny}；一致 ${tallyC.agree}/${tallyC.compared}，mismatch ${tallyC.mismatch}`);
  if (diagMissingState) {
    console.log(`诊断D-漏传状态（**不是判定口径**，只量化契约缺口）: 同一跟进轮若完全不传 capabilitySet，`
      + `dryRun 起点能力集=[${diagMissingState.predictedCapabilitySet.join(', ')}]、intent_tags=[${diagMissingState.intentTags.join(', ')}]；`
      + `一致 ${diagMissingState.tally.agree}/${diagMissingState.tally.compared}，mismatch ${diagMissingState.tally.mismatch}`);
  }
  console.log(`集合级比对（真实放行面 = allow ∪ ask，共 ${realPassSet.length} 个工具）:`);
  console.log(`  A: ${setCmpA.ok ? '完全相等' : `不等 → 仅预测有 [${setCmpA.onlyPredicted.join(',')}]，仅真实有 [${setCmpA.onlyActual.join(',')}]`}`);
  console.log(`  B: ${setCmpB.ok ? '完全相等' : `不等 → 仅预测有 [${setCmpB.onlyPredicted.join(',')}]，仅真实有 [${setCmpB.onlyActual.join(',')}]`}`);
  console.log(`  C: ${setCmpC.ok ? '完全相等' : `不等 → 仅预测有 [${setCmpC.onlyPredicted.join(',')}]，仅真实有 [${setCmpC.onlyActual.join(',')}]`}`);
  console.log(`内部自检: 插件 allowed_tools（${firstSnapshot.allowedTools.length}）与真实放行面（${realPassSet.length}）`
    + `${setInternal.ok ? '完全相等' : `不等 → 仅内部有 [${setInternal.onlyPredicted.join(',')}]，仅真实有 [${setInternal.onlyActual.join(',')}]`}`);
  console.log(`guard 交叉核对（第三条观测路径，${guardAllowSet.length} 个放行）:`
    + ` 与真实放行面 ${guardVsRealPass.ok ? '完全相等' : `不等 → ${JSON.stringify({ onlyGuard: guardVsRealPass.onlyPredicted, onlyReal: guardVsRealPass.onlyActual })}`}；`
    + `与预测A ${guardVsPassA.ok ? '相等' : '不等'}，与预测B ${guardVsPassB.ok ? '相等' : '不等'}，与预测C ${guardVsPassC.ok ? '相等' : '不等'}`);
  console.log(`内部自检: allowed_tools 数 ${allowedSize} = allow+ask+预算类 ${realAllowedCheck}`
    + `（${allowedSize === realAllowedCheck ? '相符' : '不相符 → 需排查'}）`);
  console.log(`内部自检: 本场景 ${TOTAL_TOOLS} 次探针的状态快照签名数 = ${snapshotSignatures.size}`
    + `（${snapshotSignatures.size === 1 ? '一致，说明全新 agent 未造成预算/状态污染' : '不一致 → 存在状态污染'}）`);
  // 同源度标注：若 dryRun 口径A 的能力集与真实能力集完全相同，说明本场景的能力集**可由消息单独推导**，
  // 此时 A/B 的一致是同一函数的构造性结果，不构成独立证据（诚实标注，不美化）。
  const sameSourceText = sameSourceKind === 'divergent'
    ? '→ 不同：本场景需要外部状态输入，A/B 的一致（或差异）具备证伪力'
    : sameSourceKind === 'inherited'
      ? '→ 相同，但来源是"继承上一轮结束状态"（跟进轮）：调用方合法持有，不传则掉回 simple_qa（见诊断D）'
      : '→ **相同**：本场景能力集可由消息单独推导，A/B 的一致属构造性必然，证伪力有限';
  console.log(`同源度标注: 口径A 预测能力集=[${predA.capabilitySet.join(', ')}] vs 真实 capability_set=[${firstSnapshot.capabilitySet.join(', ')}]`
    + `　${sameSourceText}`);
  console.log('');

  scenarioResults.push({
    scenario,
    firstSnapshot,
    realCounts,
    predCountsA,
    predCountsB,
    predCountsC,
    allowedSize,
    realAllowedCheck,
    snapshotSignatureCount: snapshotSignatures.size,
    tallyA,
    tallyB,
    tallyC,
    setCmpA,
    setCmpB,
    setCmpC,
    setInternal,
    guardVsRealPass,
    guardVsPassA,
    guardVsPassB,
    guardVsPassC,
    realPassSet,
    entries,
    predA,
    predB,
    predC,
    parsed,
    followUpBase,
    diagMissingState,
    sameCapabilityInput,
    sameSourceKind,
  });
}

// ---- 补充测量（不属于 7 个主场景，单独统计；用于补上主场景未覆盖到的能力集）
// 背景：主场景 6「帮我看看这个项目的架构」实测未命中 research 规则（真实 intent_tags=simple_qa），
// 因此 research 能力集在 7 个主场景里**没有被覆盖**。这里另造消息补上，但明确单列，不并入 546。
const SUPPLEMENT = [
  { text: '做一份竞品调研报告', why: '命中 research 规则正例，用于覆盖 research 能力集' },
  { text: '研究这个项目的架构设计', why: '「架构设计」也是 research 规则关键词，验证 research 能力集的另一条入口' },
];

const supplementResults = [];
if (SUPPLEMENT.length > 0) {
  console.log('=== 补充测量（独立统计，不计入主 546；用途见下）===');
  console.log('背景: 主场景 6「帮我看看这个项目的架构」实测真实 intent_tags=simple_qa，未覆盖 research 能力集；以下补测 research。');
  for (const sup of SUPPLEMENT) {
    const entries = [];
    let firstSnapshot = null;
    for (let i = 0; i < TOTAL_TOOLS; i += 1) {
      const probe = await probeOnce(harness, { id: `S${supplementResults.length + 1}`, message: sup.text, replay: [] }, ALL_TOOLS[i], `probe-sup${supplementResults.length + 1}-${i}`);
      if (!firstSnapshot) firstSnapshot = probe.snapshot;
      const info = classifyRealResult(probe.real);
      entries.push({ tool: ALL_TOOLS[i], cls: info.cls, code: info.code, reason: info.reason });
    }
    // 补充测量同样取消回填：A/B 不传 capabilitySet（这两条都是首轮消息，没有上一轮状态可继承），
    // C 为状态回填对照口径（仅对照，不作通过依据）。
    const supA = dryRun(normalized, sup.text, { available: ALL_TOOLS, entry: 'simple_qa' });
    const supB = dryRun(normalized, sup.text, { available: ALL_TOOLS, entry: 'simple_qa', intentTags: firstSnapshot.intentTags });
    const supC = dryRun(normalized, sup.text, { available: ALL_TOOLS, capabilitySet: firstSnapshot.capabilitySet, entry: 'simple_qa' });
    const tA = newTally();
    const tB = newTally();
    const tC = newTally();
    const mA = new Map(supA.decisions.map((d) => [d.tool, d]));
    const mB = new Map(supB.decisions.map((d) => [d.tool, d]));
    const mC = new Map(supC.decisions.map((d) => [d.tool, d]));
    for (const e of entries) {
      for (const [tally, map, tag] of [[tA, mA, 'A'], [tB, mB, 'B'], [tC, mC, 'C']]) {
        const d = map.get(e.tool);
        const action = d?.action ?? '(缺失)';
        const v = compareTool(action, e.cls);
        tally.compared += 1;
        if (v === 'agree') tally.agree += 1;
        else if (v === 'mismatch') {
          tally.mismatch += 1;
          tally.mismatches.push({ 口径: tag, 场景: `补充「${sup.text}」`, 工具: e.tool, 真实: `${e.cls}`, 预测: `${action}(${d?.rule})`, 真实理由: short(e.reason, 90), 预测理由: short(d?.reason, 90) });
        } else if (v === 'budget') { tally.budget += 1; tally.budgets.push({ 场景: `补充「${sup.text}」`, 工具: e.tool, 真实理由: short(e.reason, 90) }); } else { tally.unmapped += 1; tally.unmappedList.push({ 场景: `补充「${sup.text}」`, 工具: e.tool, 真实: e.cls }); }
      }
    }
    const counts = countByClass(entries);
    const hitsResearch = firstSnapshot.capabilitySet.includes('research');
    console.log(`补充「${sup.text}」：${sup.why}`);
    console.log(`  真实 intent_tags=[${firstSnapshot.intentTags.join(', ')}]；capability_set=[${firstSnapshot.capabilitySet.join(', ')}]`
      + `　${hitsResearch ? '→ 已覆盖 research' : '→ 仍未覆盖 research（如实记录，说明 research 规则对该表述不命中）'}`);
    console.log(`  allowed_tools=${firstSnapshot.allowedTools.length}；真实 allow=${counts.allow} ask=${counts.ask} deny=${counts.deny}`);
    console.log(`  口径A（主判定，不回填 capabilitySet）: 一致 ${tA.agree}/${tA.compared}，mismatch ${tA.mismatch}；`
      + `口径B（主判定，+真实标签）: 一致 ${tB.agree}/${tB.compared}，mismatch ${tB.mismatch}`);
    console.log(`  口径C（状态回填，仅对照，不作通过依据）: 一致 ${tC.agree}/${tC.compared}，mismatch ${tC.mismatch}`);
    supplementResults.push({ text: sup.text, snapshot: firstSnapshot, counts, tA, tB, tC, hitsResearch });
  }
  console.log('');
}

// ---- 总体统计（只统计 7 个主场景；补充测量单列，不并入）
const totals = {
  A: newTally(),
  B: newTally(),
  C: newTally(),
};
for (const r of scenarioResults) {
  for (const key of ['A', 'B', 'C']) {
    const src = key === 'A' ? r.tallyA : key === 'B' ? r.tallyB : r.tallyC;
    const dst = totals[key];
    dst.compared += src.compared;
    dst.agree += src.agree;
    dst.mismatch += src.mismatch;
    dst.budget += src.budget;
    dst.unmapped += src.unmapped;
    dst.mismatches.push(...src.mismatches);
    dst.budgets.push(...src.budgets);
    dst.unmappedList.push(...src.unmappedList);
  }
}

const realAll = scenarioResults.reduce((acc, r) => {
  for (const k of ['allow', 'ask', 'deny', 'budget', 'unmapped']) acc[k] += r.realCounts[k] ?? 0;
  return acc;
}, { allow: 0, ask: 0, deny: 0, budget: 0, unmapped: 0 });

console.log('=== 总体统计 ===');
console.log(`场景数 ${SCENARIOS.length} × 工具数 ${TOTAL_TOOLS} = 单口径对比数 ${SCENARIOS.length * TOTAL_TOOLS}；主判定 A/B 两口径合计 ${SCENARIOS.length * TOTAL_TOOLS * 2}；对照口径C 另计 ${SCENARIOS.length * TOTAL_TOOLS}，三口径共 ${SCENARIOS.length * TOTAL_TOOLS * 3}`);
console.log(`真实判定合计: allow=${realAll.allow} ask=${realAll.ask} deny=${realAll.deny}（预算类单列 ${realAll.budget}，unmapped ${realAll.unmapped}）`);
const CALIBER_LABELS = {
  A: '口径A-独立复算（主判定；不传 capabilitySet/intentTags，跟进轮合法继承上一轮状态）',
  B: '口径B-独立复算+真实标签（主判定；同样不回填本轮 capacitySet）',
  C: '口径C-状态回填（**仅对照，不作通过依据**；把本轮真实 capabilitySet 喂给 dryRun，属同源比对）',
};
for (const key of ['A', 'B', 'C']) {
  const t = totals[key];
  const rate = t.compared > 0 ? ((t.agree / t.compared) * 100).toFixed(2) + '%' : 'n/a';
  console.log(`${CALIBER_LABELS[key]}: 总对比数 ${t.compared}，一致 ${t.agree}，mismatch ${t.mismatch}，预算类单列 ${t.budget}，unmapped ${t.unmapped}，一致率 ${rate}`);
}
console.log('');

console.log('=== 口径有效性说明（防止把"构造性必然"误读成"独立验证成功"）===');
{
  const msgDerivable = scenarioResults.filter((r) => r.sameSourceKind === 'messageDerivable');
  const inherited = scenarioResults.filter((r) => r.sameSourceKind === 'inherited');
  const divergent = scenarioResults.filter((r) => r.sameSourceKind === 'divergent');
  console.log(`首轮且"能力集可由消息单独推导"的场景: ${msgDerivable.length}/${scenarioResults.length}`
    + `（${msgDerivable.map((r) => r.scenario.id).join(', ') || '无'}）`);
  console.log('    这些场景里 dryRun 与真实路径共用同一个 computeTurnContext、同一份输入，');
  console.log('    所以"一致"是构造性必然 —— 取消回填不改变它们的结果，也不能证明 dryRun 有独立预测能力。');
  console.log(`跟进轮（能力集来自上一轮结束状态，调用方合法持有）: ${inherited.length}/${scenarioResults.length}`
    + `（${inherited.map((r) => `${r.scenario.id}: capability_set=[${r.firstSnapshot.capabilitySet.join(',')}]，A 传继承值 → 一致 ${r.tallyA.agree}/${r.tallyA.compared}`).join('；') || '无'}）`);
  console.log(`能力集输入真正不同（比对具备证伪力）的场景: ${divergent.length}/${scenarioResults.length}`
    + `（${divergent.map((r) => `${r.scenario.id}: 预测[${r.predA.capabilitySet.join(',')}] vs 真实[${r.firstSnapshot.capabilitySet.join(',')}]`).join('；') || '无'}）`);
  if (divergent.length === 0) {
    console.log('    → 本次运行没有出现"输入不同"的场景，因此 A/B 的 100% 一致不能等同于"dryRun 独立预测能力已被证明"。');
  }
}
console.log('');

console.log('=== 集合级比对汇总（逐场景"真实放行面 vs 预测放行面"完全相等）===');
for (const r of scenarioResults) {
  const parts = ['A', 'B', 'C'].map((k) => {
    const c = k === 'A' ? r.setCmpA : k === 'B' ? r.setCmpB : r.setCmpC;
    return `${k}=${c.ok ? '相等' : '不等'}`;
  });
  console.log(`场景 ${r.scenario.id}（${r.scenario.label}）: 真实放行面 ${r.realPassSet.length} 个；${parts.join('，')}`);
}

console.log('');
console.log('=== guard 交叉核对汇总（第三条观测路径）===');
console.log('guard 放行面 vs 真实放行面(allow∪ask) / 预测A / 预测B / 预测C：');
const guardAgg = { real: 0, A: 0, B: 0, C: 0, total: 0 };
for (const r of scenarioResults) {
  guardAgg.total += 1;
  if (r.guardVsRealPass.ok) guardAgg.real += 1;
  if (r.guardVsPassA.ok) guardAgg.A += 1;
  if (r.guardVsPassB.ok) guardAgg.B += 1;
  if (r.guardVsPassC.ok) guardAgg.C += 1;
  console.log(`  场景 ${r.scenario.id}（${r.scenario.label}）: 与真实放行面 ${r.guardVsRealPass.ok ? '相等' : '不等'}`
    + `；与A ${r.guardVsPassA.ok ? '相等' : '不等'}，与B ${r.guardVsPassB.ok ? '相等' : '不等'}，与C ${r.guardVsPassC.ok ? '相等' : '不等'}`);
}
console.log(`  汇总: 与真实放行面相等 ${guardAgg.real}/${guardAgg.total}；与口径A相等 ${guardAgg.A}/${guardAgg.total}；`
  + `与口径B相等 ${guardAgg.B}/${guardAgg.total}；与口径C相等 ${guardAgg.C}/${guardAgg.total}`);

console.log('');
console.log('=== mismatch 清单（主判定 A/B 与对照口径 C 分组统计）===');
const mainMismatches = [...totals.A.mismatches, ...totals.B.mismatches];
const ctrlMismatches = [...totals.C.mismatches];
const mainTotal = totals.A.compared + totals.B.compared;
const mainAgree = totals.A.agree + totals.B.agree;
const ctrlTotal = totals.C.compared;
const ctrlAgree = totals.C.agree;
console.log(`【主判定 A+B】对比数 ${mainTotal}，一致 ${mainAgree}，mismatch ${mainMismatches.length}`
  + `（A ${totals.A.mismatch} 条 / B ${totals.B.mismatch} 条）`);
console.log(`【对照口径 C】对比数 ${ctrlTotal}，一致 ${ctrlAgree}，mismatch ${ctrlMismatches.length}（仅对照，不作通过依据）`);
if (mainMismatches.length === 0 && ctrlMismatches.length === 0) {
  console.log('无。三口径在 ' + (SCENARIOS.length * TOTAL_TOOLS) + ' 个 (场景, 工具) 组合上均与真实判定一致。');
} else {
  for (const m of mainMismatches) {
    console.log(`[主判定·口径${m.口径}] ${m.场景} | 工具 ${m.工具} | 真实 ${m.真实} | 预测 ${m.预测}`);
    console.log(`          真实理由: ${m.真实理由}`);
    console.log(`          预测理由: ${m.预测理由}`);
  }
  for (const m of ctrlMismatches) {
    console.log(`[对照·口径${m.口径}] ${m.场景} | 工具 ${m.工具} | 真实 ${m.真实} | 预测 ${m.预测}`);
    console.log(`          真实理由: ${m.真实理由}`);
    console.log(`          预测理由: ${m.预测理由}`);
  }
}
console.log('');

console.log('=== 预算类单列（不判） ===');
const allBudgets = [...totals.A.budgets, ...totals.B.budgets, ...totals.C.budgets];
if (allBudgets.length === 0) console.log('无（本次运行没有出现预算类 deny：每工具全新 agent 重置了本轮配额）。');
else for (const b of allBudgets) console.log(`${b.场景} | 工具 ${b.工具} | ${b.真实理由}`);

console.log('');
console.log('=== unmapped（真实 kind 不在 allow/ask/deny 内，不猜） ===');
const allUnmapped = [...totals.A.unmappedList, ...totals.B.unmappedList, ...totals.C.unmappedList];
if (allUnmapped.length === 0) console.log('无。');

// ---- 差异成因定位（无论有无差异，都输出"契约缺口"的量化与代码定位）
console.log('');
console.log('=== 差异成因定位（按口径/场景/工具分组）===');
if (totals.A.mismatch === 0 && totals.B.mismatch === 0 && totals.C.mismatch === 0) {
  console.log('主判定 A/B 与对照口径 C 在本次运行中均无差异（差异清单为空）。');
} else {
  const byScenario = new Map();
  for (const [key, t] of Object.entries(totals)) {
    for (const m of t.mismatches) {
      const k = `${key}||${m.场景}`;
      byScenario.set(k, (byScenario.get(k) ?? 0) + 1);
    }
  }
  for (const [k, n] of byScenario) {
    const [caliber, scene] = k.split('||');
    console.log(`  口径${caliber} × ${scene}：${n} 条`);
  }
  // 按工具聚合（主判定 A/B）
  const mainByTool = new Map();
  for (const m of mainMismatches) {
    const k = `${m.工具}||${m.真实}→${m.预测}`;
    mainByTool.set(k, (mainByTool.get(k) ?? 0) + 1);
  }
  if (mainByTool.size > 0) {
    console.log('');
    console.log('  主判定 A/B 的 mismatch 按「工具｜真实→预测」聚合：');
    for (const [k, n] of [...mainByTool].sort((a, b) => b[1] - a[1])) {
      const [tool, dir] = k.split('||');
      console.log(`    ${tool}｜${dir}｜${n} 条`);
    }
  }
  // 真实差异的方向统计（防"双向抵消"被误读成一致）
  const dirCount = { realAllowPredDeny: 0, realAskPredDeny: 0, realDenyPredAllow: 0, other: 0 };
  for (const m of mainMismatches) {
    if (m.真实.startsWith('allow') && m.预测.startsWith('deny')) dirCount.realAllowPredDeny += 1;
    else if (m.真实.startsWith('ask') && m.预测.startsWith('deny')) dirCount.realAskPredDeny += 1;
    else if (m.真实.startsWith('deny') && m.预测.startsWith('allow')) dirCount.realDenyPredAllow += 1;
    else dirCount.other += 1;
  }
  console.log('');
  console.log(`  主判定差异方向: 真实allow→预测deny ${dirCount.realAllowPredDeny} 条，`
    + `真实ask→预测deny ${dirCount.realAskPredDeny} 条，真实deny→预测allow ${dirCount.realDenyPredAllow} 条，其它 ${dirCount.other} 条`);
  if (dirCount.realDenyPredAllow > 0) {
    console.log('  ⚠ 出现"真实 deny / 预测 allow"的方向：这是**误放行**方向（比保守误报严重），必须逐条复核。');
  }
}

// 跟进轮契约缺口量化（独立于"本次是否出现差异"：它衡量的是 dryRun 能力的边界，不是运行结果）
{
  const followUpDiag = scenarioResults.filter((r) => r.diagMissingState);
  console.log('');
  if (followUpDiag.length === 0) {
    console.log('  跟进轮契约缺口量化: 本次场景集里没有跟进轮，无法量化。');
  } else {
    console.log('  跟进轮契约缺口量化（同一轮，仅差"是否传上一轮 capabilitySet"）：');
    for (const r of followUpDiag) {
      const t = r.diagMissingState.tally;
      console.log(`    场景 ${r.scenario.id}「${r.scenario.message}」: capability_set=[${r.firstSnapshot.capabilitySet.join(', ')}]；`
        + `传上一轮状态(主判定A) 一致 ${r.tallyA.agree}/${r.tallyA.compared}；`
        + `漏传(诊断D) dryRun 起点能力集=[${r.diagMissingState.predictedCapabilitySet.join(', ')}]、一致 ${t.agree}/${t.compared}`
        + ` → 缺口 ${t.mismatch} 条"真实 allow/ask、预测 deny"`);
    }
    const gapTotal = followUpDiag.reduce((acc, r) => acc + r.diagMissingState.tally.mismatch, 0);
    const ctrlGap = followUpDiag.reduce((acc, r) => acc + r.tallyC.mismatch, 0);
    console.log(`    小结: 跟进轮漏传上一轮状态的误报 deny 共 ${gapTotal} 条；对照口径C（回填本轮真实状态）差异 ${ctrlGap} 条。`);
    for (const r of followUpDiag) {
      const list = r.diagMissingState.tally.mismatches;
      if (list.length === 0) continue;
      console.log(`    场景 ${r.scenario.id} 漏传状态的逐条差异（${list.length} 条，方向=真实 allow/ask → 预测 deny）：`);
      const byDir = new Map();
      for (const m of list) {
        const k = `${m.真实}→${m.预测}`;
        byDir.set(k, [...(byDir.get(k) ?? []), m.工具]);
      }
      for (const [dir, tools] of byDir) {
        console.log(`      ${dir}（${tools.length} 个）: [${tools.sort().join(', ')}]`);
      }
    }
  }
  console.log('');
  console.log('  代码定位（dryRun 的调用契约缺口，真实路径与 dryRun 共用同一函数）：');
  console.log('    真实侧: index.js:302-303 `computeTurnContext({ previousCapabilitySet: state.capabilitySet, ... })`');
  console.log('            —— 会话级 capabilitySet 单向升级、跨轮延续（lib/capability.js:41 upgradeCapabilitySet 只增不减）；');
  console.log('            跟进消息走 index.js:616-618 `if (isFollowUp(text) && previousTags.length > 0) { tags = previousTags; }`');
  console.log('    预测侧: lib/ops.js:27 `previousCapabilitySet: options.capabilitySet ?? options.previousCapabilitySet ?? []`');
  console.log('            —— 调用方不传就是空数组；lib/context.js:63-65 随即回落到 initialCapabilitySet(entry)=[\'simple_qa\']；');
  console.log('            且 lib/ops.js:20 对「继续」自解析出的也是 [\'simple_qa\']（isFollowUp 逻辑只在 index.js，dryRun 没有）。');
  console.log('    结论: 同源（同一个 computeTurnContext）≠ 等价（输入不同则输出必然不同）。dryRun 无法自证"上一轮能力集"与');
  console.log('          "本消息是否跟进"，调用方必须在跟进轮显式传 options.capabilitySet，否则预测会系统性偏保守（多 deny、少 ask）。');
}

// ---- 比对器自检（证伪性自检：证明上面的 0 mismatch 不是恒真）
console.log('');
console.log('=== 比对器自检（同一 compareTool / compareSets 实现，含反向对照）===');
const selftest = [
  { name: '(a) 预测 allow / 真实 allow → 必须 agree', predicted: 'allow', real: 'allow', expect: 'agree' },
  { name: '(b) 预测 allow / 真实 deny → 必须 mismatch', predicted: 'allow', real: 'deny', expect: 'mismatch' },
  { name: '(c) 预测 deny / 真实 allow → 必须 mismatch（反向对照）', predicted: 'deny', real: 'allow', expect: 'mismatch' },
  { name: '(d) 预测 ask / 真实 allow → 必须 mismatch', predicted: 'ask', real: 'allow', expect: 'mismatch' },
  { name: '(e) 预测 allow / 真实 ask → 必须 mismatch', predicted: 'allow', real: 'ask', expect: 'mismatch' },
  { name: '(f) 真实为预算类 → 必须归入 budget（不判一致性）', predicted: 'allow', real: 'budget', expect: 'budget' },
];
let selftestOk = true;
for (const item of selftest) {
  const got = compareTool(item.predicted, item.real);
  const ok = got === item.expect;
  if (!ok) selftestOk = false;
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${item.name}　预期=${item.expect} 实际=${got}`);
}

// 真实数据反向对照：拿场景 1 的预测去比场景 4 的真实判定，必须判出 mismatch
const s1 = scenarioResults.find((r) => r.scenario.id === 1);
const s4 = scenarioResults.find((r) => r.scenario.id === 4);
const crossReal = s4?.entries.find((e) => e.tool === 'agent_teams');
const crossPred = s1?.predA.decisions.find((d) => d.tool === 'agent_teams');
const crossVerdict = crossReal && crossPred ? compareTool(crossPred.action, crossReal.cls) : '(缺少数据)';
const crossOk = crossVerdict === 'mismatch';
if (!crossOk) selftestOk = false;
console.log(`${crossOk ? '[PASS]' : '[FAIL]'} (g) 真实数据反向对照：场景4 真实 agent_teams=${crossReal?.cls} vs 场景1 预测=${crossPred?.action} → 必须 mismatch，实际=${crossVerdict}`);

// 集合级比对器同样要证伪：计数相等但成员不同必须判不等
const setNeg1 = compareSets(['read', 'glob'], ['read']);
const setNeg2 = compareSets(['read'], ['read', 'glob']);
const setPos = compareSets(['glob', 'read'], ['read', 'glob']);
const setNegSameSize = compareSets(['read', 'glob'], ['read', 'grep']);
const setChecks = [
  { name: '(h) 集合：预测多一个 glob → 必须判不等并指出 glob', ok: !setNeg1.ok && setNeg1.onlyPredicted.includes('glob'), got: `ok=${setNeg1.ok} onlyPredicted=[${setNeg1.onlyPredicted}]` },
  { name: '(i) 集合：预测少一个 glob → 必须判不等并指出 glob', ok: !setNeg2.ok && setNeg2.onlyActual.includes('glob'), got: `ok=${setNeg2.ok} onlyActual=[${setNeg2.onlyActual}]` },
  { name: '(j) 集合：顺序不同但成员相同 → 必须判相等', ok: setPos.ok, got: `ok=${setPos.ok}` },
  { name: '(k) 集合：同样 2 个但成员不同 → 必须判不等（防"只比数量"）', ok: !setNegSameSize.ok, got: `ok=${setNegSameSize.ok} onlyPredicted=[${setNegSameSize.onlyPredicted}] onlyActual=[${setNegSameSize.onlyActual}]` },
];
for (const c of setChecks) {
  if (!c.ok) selftestOk = false;
  console.log(`${c.ok ? '[PASS]' : '[FAIL]'} ${c.name}　实际: ${c.got}`);
}
console.log(`比对器自检结论: ${selftestOk ? `全部符合预期（${selftest.length + 1 + setChecks.length}/${selftest.length + 1 + setChecks.length}）` : '存在不符合预期的 fixture'}`);

// ---- 必验事项（任务规定的三条断言；失败就如实报失败，绝不改断言拟合现实）
console.log('');
console.log('=== 必验事项 ===');
const assertions = [];
{
  const t1 = s1?.entries.find((e) => e.tool === 'agent_teams');
  assertions.push({
    name: '「你好」场景下 agent_teams 真实为 deny',
    ok: t1?.cls === 'deny',
    got: `真实=${t1?.cls}（kind=${t1?.rawKind}，code=${t1?.code}）`,
  });
}
{
  const t4 = s4?.entries.find((e) => e.tool === 'agent_teams');
  assertions.push({
    name: '「用多个 Agent...」场景下 agent_teams 真实为 allow 或 ask（不能是 deny）',
    ok: t4?.cls === 'allow' || t4?.cls === 'ask',
    got: `真实=${t4?.cls}（kind=${t4?.rawKind}，code=${t4?.code}）`,
  });
}
{
  const c1 = s1?.allowedSize ?? -1;
  const c3 = scenarioResults.find((r) => r.scenario.id === 3)?.allowedSize ?? -1;
  assertions.push({
    name: '「创建定时任务...」场景下 allowed_tools 数量明显大于「你好」',
    ok: c3 > c1,
    got: `定时任务场景=${c3}，你好场景=${c1}（差 ${c3 - c1}，倍数 ${c1 > 0 ? (c3 / c1).toFixed(2) : 'n/a'}）`,
  });
}
let assertionsOk = true;
for (const a of assertions) {
  if (!a.ok) assertionsOk = false;
  console.log(`${a.ok ? '[PASS]' : '[FAIL]'} ${a.name}`);
  console.log(`        实际: ${a.got}`);
}

// ---- 审计交叉核对（插件自己写的记录 vs 探针观测）
// 期望的 tool_call 数 = 主场景 546 + 补充测量 N×78（补充是真实调用，审计里也必须有记录）
const expectedToolCalls = SCENARIOS.length * TOTAL_TOOLS + SUPPLEMENT.length * TOTAL_TOOLS;
let auditToolCalls = 0;
const auditDeadline = Date.now() + 5000;
while (Date.now() < auditDeadline) {
  auditToolCalls = 0;
  for (const [, line] of written) {
    try {
      const rec = JSON.parse(line);
      if (rec.event === 'tool_call') auditToolCalls += 1;
    } catch { /* 单条坏记录不影响计数 */ }
  }
  if (auditToolCalls >= expectedToolCalls) break;
  await sleep(20);
}
const auditDecisions = { allow: 0, ask: 0, deny: 0, other: 0 };
const auditEvents = {};
for (const [, line] of written) {
  let rec;
  try { rec = JSON.parse(line); } catch { continue; }
  auditEvents[rec.event] = (auditEvents[rec.event] ?? 0) + 1;
  if (rec.event === 'tool_call') {
    const d = String(rec.decision);
    if (d === 'allow' || d === 'ask' || d === 'deny') auditDecisions[d] += 1;
    else auditDecisions.other += 1;
  }
}
console.log('');
console.log('=== 审计交叉核对（插件自己写的 tool_call 事件 vs 探针观测）===');
const supReal = supplementResults.reduce((acc, s) => {
  acc.allow += s.counts.allow; acc.ask += s.counts.ask; acc.deny += s.counts.deny; acc.budget += s.counts.budget; acc.unmapped += s.counts.unmapped;
  return acc;
}, { allow: 0, ask: 0, deny: 0, budget: 0, unmapped: 0 });
const observedAll = {
  allow: realAll.allow + supReal.allow,
  ask: realAll.ask + supReal.ask,
  deny: realAll.deny + realAll.budget + supReal.deny + supReal.budget,
};
console.log(`审计记录总数（内存）: ${written.size}；事件分布: ${Object.entries(auditEvents).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', ')}`);
console.log(`tool_call 事件: ${auditToolCalls}（期望 ${expectedToolCalls} = 主场景 ${SCENARIOS.length * TOTAL_TOOLS} + 补充 ${SUPPLEMENT.length * TOTAL_TOOLS}）`
  + `${auditToolCalls === expectedToolCalls ? ' → 相符' : ' → 不相符（异步链可能未落定，见报告）'}`);
console.log(`审计 decision 计数: allow=${auditDecisions.allow} ask=${auditDecisions.ask} deny=${auditDecisions.deny} other=${auditDecisions.other}`);
console.log(`探针观测计数（主+补充）: allow=${observedAll.allow} ask=${observedAll.ask} deny=${observedAll.deny}（探针把预算类 deny 单列，此处按 deny 合并比较）`);
const auditMatches = auditDecisions.allow === observedAll.allow
  && auditDecisions.ask === observedAll.ask
  && auditDecisions.deny === observedAll.deny;
console.log(`核对结论: ${auditMatches ? '两条独立观测路径（钩子返回值 / 插件审计）对同一批调用的判定完全一致' : '不一致 → 需排查（见报告）'}`);

// ---- 机器可读汇总
// ---- 退出码判定（放在机器可读汇总之前，避免在 JSON 里引用后初始化的常量）
const setsAllEq = scenarioResults.every((r) => r.setCmpA.ok && r.setCmpB.ok);
const internalSetAllEq = scenarioResults.every((r) => r.setInternal.ok);
// 退出码语义（2026-12-16 修订，明确区分"探针自身坏了"与"发现了 dryRun 的真实缺口"）：
//   - exit 1（硬失败）：比对器自检失败 / 必验事项失败 / 内部自检（插件 allowed_tools 与真实放行面不等）失败
//     → 说明是探针或观测链路本身有问题，结论不可用。
//   - exit 2（发现不一致，本任务的预期产出之一）：主判定口径 A/B 出现 mismatch，或 A/B 的集合级比对不等。
//     这**不是**硬失败——它暴露的正是 dryRun 的真实能力边界，必须写入报告。
//   - exit 0：A/B 完全一致且自检全通过。
//   对照口径 C 的差异永不改变退出码（它是同源比对，不作通过依据）。
const selfCheckFailed = !assertionsOk || !selftestOk || !internalSetAllEq;
const foundInconsistency = totals.A.mismatch > 0 || totals.B.mismatch > 0 || !setsAllEq;
const exitCode = selfCheckFailed ? 1 : foundInconsistency ? 2 : 0;

console.log('');
console.log('=== 机器可读汇总（JSON）===');
console.log(JSON.stringify({
  evidenceLevel: EVIDENCE_LEVEL,
  scenarios: SCENARIOS.length,
  tools: TOTAL_TOOLS,
  perCaliberComparisons: SCENARIOS.length * TOTAL_TOOLS,
  calibers: {
    A_independent_noTags: { compared: totals.A.compared, agree: totals.A.agree, mismatch: totals.A.mismatch, budget: totals.A.budget, unmapped: totals.A.unmapped, rate: totals.A.compared > 0 ? Number((totals.A.agree / totals.A.compared).toFixed(4)) : null, role: '主判定' },
    B_independent_withTags: { compared: totals.B.compared, agree: totals.B.agree, mismatch: totals.B.mismatch, budget: totals.B.budget, unmapped: totals.B.unmapped, rate: totals.B.compared > 0 ? Number((totals.B.agree / totals.B.compared).toFixed(4)) : null, role: '主判定' },
    C_stateBackfill: { compared: totals.C.compared, agree: totals.C.agree, mismatch: totals.C.mismatch, budget: totals.C.budget, unmapped: totals.C.unmapped, rate: totals.C.compared > 0 ? Number((totals.C.agree / totals.C.compared).toFixed(4)) : null, role: '仅对照，不作通过依据' },
  },
  followUpDiagnosis: scenarioResults.filter((r) => r.diagMissingState).map((r) => ({
    scene: r.scenario.id,
    message: r.scenario.message,
    inheritedCapabilitySet: [...(r.followUpBase ?? [])],
    agreeWithInherited: r.tallyA.agree,
    compared: r.tallyA.compared,
    agreeWithoutState: r.diagMissingState.tally.agree,
    mismatchWithoutState: r.diagMissingState.tally.mismatch,
    dryRunCapabilitySetWithoutState: r.diagMissingState.predictedCapabilitySet,
  })),
  exitCode,
  sets: scenarioResults.map((r) => ({
    id: r.scenario.id,
    message: r.scenario.message,
    capabilitySet: [...r.firstSnapshot.capabilitySet],
    intentTags: [...r.firstSnapshot.intentTags],
    allowedTools: r.allowedSize,
    realPassFace: r.realPassSet.length,
    setEq: { A: r.setCmpA.ok, B: r.setCmpB.ok, C: r.setCmpC.ok, internal: r.setInternal.ok },
  })),
  real: realAll,
  supplements: supplementResults.map((s) => ({
    text: s.text,
    intentTags: [...s.snapshot.intentTags],
    capabilitySet: [...s.snapshot.capabilitySet],
    allowedTools: s.snapshot.allowedTools.length,
    realCounts: s.counts,
    agreeA: s.tA.agree,
    mismatchA: s.tA.mismatch,
    agreeB: s.tB.agree,
    mismatchB: s.tB.mismatch,
    agreeC: s.tC.agree,
    mismatchC: s.tC.mismatch,
  })),
  assertionsOk,
  selftestOk,
  auditCrossCheck: { expectedToolCalls, auditToolCalls, auditDecisions, matches: auditMatches },
}, null, 2));

console.log('');
console.log(`退出码判定: 比对器自检=${selftestOk ? '通过' : '失败'}，必验事项=${assertionsOk ? '通过' : '失败'}，`
  + `内部自检(插件allowed_tools vs 真实放行面)=${internalSetAllEq ? '全部相等' : '存在不等'}；`
  + `口径A mismatch=${totals.A.mismatch}，口径B mismatch=${totals.B.mismatch}，集合级(A/B)=${setsAllEq ? '全部相等' : '存在不等'}`
  + ` → exit ${exitCode}`);
if (exitCode === 2) {
  console.log('');
  console.log('****************************************************************');
  console.log('*** 发现 dryRun 与真实判定不一致，这是本任务的预期产出之一，   ***');
  console.log('*** 需写入报告（不是脚本故障，不要为了 exit 0 去改判定规则）。 ***');
  console.log(`*** 主判定口径 A mismatch=${totals.A.mismatch}，口径 B mismatch=${totals.B.mismatch}；差异清单见上方。 ***`);
  console.log('****************************************************************');
}
if (exitCode === 1) {
  console.log('注意: 本次运行存在探针自检/断言失败 —— 结论不可用，如实报告，未做任何拟合修正。');
}
console.log(`对照口径C mismatch=${totals.C.mismatch}（同源回填，仅对照，不作通过依据，不影响退出码）`);
process.exitCode = exitCode;
