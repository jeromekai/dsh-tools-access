/**
 * Phase 10 多意图场景样本：逐工具比对 `dryRun` 预测与真实 `tools/pre-execute` 判定。
 *
 * evidenceLevel: "in-process" —— 真实插件代码（index.js + lib/*）+ mock 宿主，
 * **不是** DSH 宿主实机轮次；不产生真实模型轮次，不能替代人工 GUI 的 E2E 验收。
 *
 * ── 同源声明（决定本比对到底证明了什么）────────────────────────────────────
 * 真实路径 `recomputeAllowedAndRestrict`（index.js:295）与 `dryRun`（lib/ops.js:26）
 * **调用的是同一个 `computeTurnContext`**（lib/context.js:44）。因此本探针不可能发现
 * "两套策略逻辑不一致"——它检验的是**调用契约**：调用方传给 `dryRun` 的那组输入
 * （available / intentTags / 上一轮 capabilitySet / quota）是否足以复现真实判定。
 * 这一点必须写在报告里，否则会把"同源"误读成"独立验证"。
 *
 * ── 核心纪律：绝不把本轮的答案喂给预测器 ──────────────────────────────────
 * `dryRun` 只能拿到**本轮开始之前**调用方合法拥有的状态：
 *   场景 1/2/3/4/6/7（新会话首轮）→ 不传 capabilitySet（从 initialCapabilitySet('simple_qa') 起步）
 *   场景 5「继续」（跟进轮）      → 传**上一轮（场景 4）结束时**的 capabilitySet
 * 绝不能把"本轮真实运行得到的 capabilitySet"传给 dryRun——那是拿正确答案预测正确答案。
 *
 * ── 三种口径（分开统计，不许混算）───────────────────────────────────────
 *   A 独立复算       { available }                                  —— 主判定
 *   B 独立复算+标签  { available, intentTags: 该场景真实 intentTags } —— 主判定
 *   C 状态回填       { available, capabilitySet: 本轮真实 capabilitySet } —— 仅对照，不作通过依据
 * 场景 5 的 A/B 额外允许传"场景 4 结束时的 capabilitySet"（见下方 SCENARIOS 注释）。
 *
 * ── 附加诊断 D（不计入 A/B/C，仅量化"契约缺口有多大"）────────────────────
 *   D = A 的输入但**连上一轮状态都不给**（场景 5 也拿不到 → 必然从 [simple_qa] 起步）。
 *   它回答"调用方什么状态都不给时 dryRun 会错多少"，用来给"契约缺口"一个量化数字，
 *   **不得**作为 Phase 10 通过依据。
 *
 * 运行（Node 侧一律通过 Electron 的 ELECTRON_RUN_AS_NODE，不用系统 node）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' 'E:\OwnSpace\dsh-tools-access\scripts\probes\phase10-scenarios.mjs'
 *
 * 边界（本脚本遵守）：
 *   - 不调用任何模型 API（llmFallback=false）；
 *   - 不写 D:\DSHData（storageDomain 用内存实现，审计只留内存）；
 *   - 不启停 DSH 进程，不修改任何既有文件（本脚本只读插件代码）；
 *   - 不硬编码任何预期数字：全部统计量来自本次运行输出。
 */

import { apply } from '../../index.js';
import { createRegistry } from '../../lib/registry.js';
import { dryRun } from '../../lib/ops.js';
import { normalizeConfig } from '../../lib/config.js';
import { parseIntentDetailed } from '../../lib/intent.js';

const EVIDENCE_LEVEL = 'in-process';

// ---------------------------------------------------------------- mock 宿主（形状照抄 tests/capability-proposal.test.js）

/** mock 宿主向插件暴露的工具名（与 tests/capability-proposal.test.js 的 TOOLS 一致）。 */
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

/** mock 宿主 ctx：只实现插件真正用到的 surface（logger/get/tools/on/effect）。 */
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

/** mock Agent：session.id 决定插件 state 的 key；idle 避免"运行中补充消息"分支。 */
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
          let done = false;
          return () => {
            if (done) return;
            done = true;
            agent.released.push(filter);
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

/** 内存 storageDomain（形状同 tests 的 makeMemoryStorage）：审计只写内存，绝不落盘。 */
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

// ---------------------------------------------------------------- 场景集（7 个，覆盖不同意图）

/**
 * replayFrom 语义：该场景必须在**同一个 agent 上先完整跑过** replayFrom 指向的场景一轮，
 * 再发本场景消息。场景 5「继续」用它接上场景 4。
 *
 * 场景 5 的口径 A/B 例外规则（任务规定，写进代码以免后人改动）：
 *   场景 5 是跟进轮，调用方**合法持有**"上一轮（场景 4）结束时"的能力集，因此 A/B 可以传
 *   `capabilitySet: <场景 4 结束时的 capabilitySet>`；这不是本轮答案，因为该值在本轮开始前
 *   就已存在于调用方（会话状态）。其余场景（1/2/3/4/6/7）一律不传 capabilitySet。
 */
const SCENARIOS = [
  { id: 1, label: '简单问答', message: '你好' },
  { id: 2, label: '编码修复', message: '修复 bug 并运行测试' },
  { id: 3, label: '定时/自动化', message: '创建定时任务并持续执行' },
  { id: 4, label: '多 Agent 并行', message: '用多个 Agent 并行处理这个任务' },
  { id: 5, label: '跟进「继续」', message: '继续', replayFrom: 4 },
  { id: 6, label: '研究类（自造边界）', message: '帮我看看这个项目的架构', boundary: true },
  { id: 7, label: 'shell 类（自造边界）', message: '执行这个 shell 命令', boundary: true },
];

// ---------------------------------------------------------------- 比较器（本脚本自己的实现）

/**
 * 真实 pre-execute 返回值的归类。
 * 返回 cls ∈ {'allow','ask','deny','budget','unmapped'}。
 * 预算类单列不判：真实 deny 的 code 为 BUDGET_EXCEEDED，或 reason 含「预算」
 * （含 proposal-budget-deny 这种 code=APPROVAL_DISABLED 但 reason 是预算不足的情况）。
 */
function classifyReal(result) {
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

/** 分类映射：allow↔allow、ask↔ask、deny↔deny；预算单列；其余对不上即 mismatch。 */
function compareTool(predictedAction, realCls) {
  if (realCls === 'budget') return 'budget';
  if (realCls === 'unmapped') return 'unmapped';
  return predictedAction === realCls ? 'agree' : 'mismatch';
}

function newTally() {
  return { compared: 0, agree: 0, mismatch: 0, budget: 0, unmapped: 0, mismatches: [], budgets: [], unmappedList: [] };
}

/**
 * 记录一次比对（自检与主循环共用同一份实现——自检因此能证明"聚合层不是恒真"）。
 * @returns {'agree'|'mismatch'|'budget'|'unmapped'}
 */
function recordComparison(tally, input) {
  const { scenario, tool, predicted, realCls, realCode, realReason, predictedRule, predictedReason } = input;
  const verdict = compareTool(predicted, realCls);
  tally.compared += 1;
  if (verdict === 'agree') tally.agree += 1;
  else if (verdict === 'mismatch') {
    tally.mismatch += 1;
    tally.mismatches.push({
      场景: scenario,
      工具: tool,
      真实: `${realCls}${realCode ? `(${realCode})` : ''}`,
      预测: `${predicted}${predictedRule ? `(${predictedRule})` : ''}`,
      真实理由: short(realReason, 110),
      预测理由: short(predictedReason, 110),
    });
  } else if (verdict === 'budget') {
    tally.budget += 1;
    tally.budgets.push({ 场景: scenario, 工具: tool, 真实理由: short(realReason, 110) });
  } else {
    tally.unmapped += 1;
    tally.unmappedList.push({ 场景: scenario, 工具: tool, 真实: realCls, 原始kind: realReason });
  }
  return verdict;
}

/** 集合级比对：防止"计数相等但成员不同"被误读成一致。 */
function compareSets(predictedList, actualList) {
  const predicted = new Set(predictedList);
  const actual = new Set(actualList);
  const onlyPredicted = [...predicted].filter((x) => !actual.has(x)).sort();
  const onlyActual = [...actual].filter((x) => !predicted.has(x)).sort();
  return { ok: onlyPredicted.length === 0 && onlyActual.length === 0, onlyPredicted, onlyActual };
}

function short(text, max = 90) {
  const s = String(text ?? '').replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function countByClass(entries) {
  const out = { allow: 0, ask: 0, deny: 0, budget: 0, unmapped: 0 };
  for (const e of entries) out[e.cls] = (out[e.cls] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------- 比对器自证（先跑，不通过就 exit 1）

/**
 * 三条 fixture：证明 recordComparison/compareTool 不是恒真。
 * 任一不符 → 直接 exit 1 并打印哪条不符，不进入真实场景。
 */
function runSelftest() {
  console.log('=== 比对器自证（先跑；任一不符即 exit 1）===');
  const cases = [
    {
      name: '(a) 预测 allow / 真实 allow → 必须 agree',
      predicted: 'allow', real: 'allow', expect: 'agree', expectTool: null,
    },
    {
      name: '(b) 真实 allow / 预测 deny → 必须 mismatch 并指出工具',
      predicted: 'deny', real: 'allow', expect: 'mismatch', expectTool: 'agent_teams',
    },
    {
      name: '(c) 真实 deny / 预测 allow → 必须 mismatch',
      predicted: 'allow', real: 'deny', expect: 'mismatch', expectTool: 'schedule_create',
    },
  ];
  let ok = true;
  for (const c of cases) {
    const tally = newTally();
    const verdict = recordComparison(tally, {
      scenario: 'selftest', tool: c.expectTool ?? 'read',
      predicted: c.predicted, realCls: c.real, realCode: null,
      realReason: 'fixture', predictedRule: 'fixture', predictedReason: 'fixture',
    });
    const tallyOk = c.expect === 'agree'
      ? tally.agree === 1 && tally.mismatch === 0 && tally.compared === 1
      : tally.mismatch === 1 && tally.agree === 0 && tally.compared === 1;
    const toolOk = !c.expectTool || tally.mismatches[0]?.工具 === c.expectTool;
    const pass = verdict === c.expect && tallyOk && toolOk;
    if (!pass) ok = false;
    console.log(`${pass ? '[PASS]' : '[FAIL]'} ${c.name}`);
    console.log(`        实际: verdict=${verdict}，compared=${tally.compared} agree=${tally.agree} mismatch=${tally.mismatch}`
      + `${c.expectTool ? `，mismatch 指向工具=${tally.mismatches[0]?.工具 ?? '(无)'}` : ''}`);
  }
  // 附带：预算类必须单列（不计一致也不计不一致）
  const budgetTally = newTally();
  const budgetVerdict = recordComparison(budgetTally, {
    scenario: 'selftest', tool: 'run_code', predicted: 'allow', realCls: 'budget',
    realCode: 'BUDGET_EXCEEDED', realReason: '预算不足', predictedRule: null, predictedReason: null,
  });
  const budgetOk = budgetVerdict === 'budget' && budgetTally.budget === 1 && budgetTally.agree === 0 && budgetTally.mismatch === 0;
  if (!budgetOk) ok = false;
  console.log(`${budgetOk ? '[PASS]' : '[FAIL]'} (d) 真实为预算类 → 单列 budget，不计一致也不计不一致`);
  console.log(`        实际: verdict=${budgetVerdict}，agree=${budgetTally.agree} mismatch=${budgetTally.mismatch} budget=${budgetTally.budget}`);
  console.log(`自证结论: ${ok ? '全部符合预期' : '存在不符合预期的 fixture → exit 1'}`);
  console.log('');
  return ok;
}

// ---------------------------------------------------------------- 单次探针

/** 通过插件自己注册的 /tools-access status 命令读内部状态（不猜、不复制状态字段）。 */
function readStatusSnapshot(harness, agent) {
  const list = harness.services.commands?.registered ?? [];
  const def = list.find((d) => d?.name === 'tools-access') ?? list[0];
  if (!def || typeof def.handler !== 'function') throw new Error('未注册 tools-access 命令，无法读取状态快照');
  const res = def.handler({ agent, rawInput: 'status' });
  if (!res || res.kind !== 'success' || typeof res.text !== 'string') {
    throw new Error('status 命令未返回快照：' + JSON.stringify(res));
  }
  return JSON.parse(res.text);
}

/**
 * 一个场景 × 一个工具 = 一次完整探针，**每次都是全新 agent**（allow 会消耗预算，共用 agent 会污染预算）。
 * 三步固定流程：agent/created → agent/inbox/inserted → agent/pre-step（waterfall）。
 * 若场景声明了 replayFrom，先在同一 agent 上完整跑一轮上一场景（场景 5 用）。
 */
async function probeOnce(harness, scenario, toolName, agentId) {
  const agent = makeAgent(agentId);
  harness.emit('agent/created', { agent });

  let turn = 1;
  let beforeSnapshot = null;
  if (scenario.replayFrom) {
    const replayScenario = SCENARIOS.find((s) => s.id === scenario.replayFrom);
    const replayMsg = userMsg(replayScenario.message);
    harness.emit('agent/inbox/inserted', { agent, message: replayMsg });
    await harness.waterfall('agent/pre-step', { agent, messages: [replayMsg], turn, step: 1 }, ENTER);
    // 这一轮的结束状态 = 下一轮开始前调用方合法持有的状态（只用于自检对齐，不喂给预测器）
    beforeSnapshot = readStatusSnapshot(harness, agent);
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
    () => ({ kind: 'allow', via: 'host-fallback' }),
  );
  return { agent, snapshot, beforeSnapshot, real };
}

// ---------------------------------------------------------------- 主流程

const onlySelftest = process.argv.includes('--selftest');
const selftestOk = runSelftest();
if (!selftestOk) process.exit(1);
if (onlySelftest) {
  console.log('已指定 --selftest：只跑自证，不进入真实场景。');
  process.exit(0);
}

const rawConfig = { llmFallback: false };
const normalized = normalizeConfig(rawConfig);
const registry = createRegistry(normalized.registryOverrides);
const ALL_TOOLS = registry.names();          // 全工具集 = 插件注册表实际名字（不假设 78）
const TOTAL_TOOLS = ALL_TOOLS.length;

const written = new Map();                    // 审计记录（只在内存）
const commands = { registered: [], register(def) { commands.registered.push(def); return () => {}; } };
const harness = makeHarness({ storageDomain: makeMemoryStorage(written), commands });
apply(harness.ctx, rawConfig);

console.log('=== Phase 10 多意图场景样本（真实插件代码 + mock 宿主）===');
console.log(`evidenceLevel: "${EVIDENCE_LEVEL}"`);
console.log('** 本报告为进程内复现（真实插件代码 + mock 宿主），不是 DSH 宿主实机轮次。**');
console.log(`运行时: node ${process.version}（Electron ${process.versions.electron ?? 'n/a'}，ELECTRON_RUN_AS_NODE）`);
console.log('同源声明: 真实路径 recomputeAllowedAndRestrict（index.js:295-303）与 dryRun（lib/ops.js:24-42）'
  + '共用同一个 computeTurnContext（lib/context.js:44）；两套策略逻辑同源，故本比对检验的是**调用契约**而非逻辑独立性。');
console.log(`插件配置: ${JSON.stringify(rawConfig)} → llmFallback=${normalized.llmFallback}，approvalMode=${normalized.approvalMode}，`
  + `budget=${normalized.budget.maxCalls}次/${normalized.budget.maxTokens}tokens（warnRatio ${normalized.budget.warnRatio}），`
  + `onBudgetExceeded=${normalized.onBudgetExceeded}，sessionBudget=${normalized.sessionBudget ? '有' : 'null'}，capabilityGuard=${normalized.capabilityGuard}`);
console.log(`registry 工具数（实际打印，未假设）: ${TOTAL_TOOLS}`);
console.log(`工具清单: [${ALL_TOOLS.join(', ')}]`);
console.log(`mock 宿主暴露工具数: ${MOCK_TOOLS.length}（均已在 registry 登记，故真实 universe = registry.names() = 口径可用集）`);
console.log(`探测规模: ${SCENARIOS.length} 场景 × ${TOTAL_TOOLS} 工具 = ${SCENARIOS.length * TOTAL_TOOLS} 次真实 pre-execute（每工具全新 agent）`);
console.log('真实判定语义: kind=allow 表示"pre-execute 放行并把决定交还宿主"（next() → 本脚本兜底 {kind:allow}），不是"已执行成功"。');
console.log('');

const scenarioResults = [];
let priorCapabilitySet = null;   // 场景 4 结束时的能力集（场景 5 的 A/B 合法可用状态）

for (const scenario of SCENARIOS) {
  const entries = [];
  const snapshotSignatures = new Set();
  const beforeSignatures = new Set();
  let firstSnapshot = null;
  let firstBefore = null;

  for (let i = 0; i < TOTAL_TOOLS; i += 1) {
    const toolName = ALL_TOOLS[i];
    const probe = await probeOnce(harness, scenario, toolName, `s${scenario.id}-${toolName}`);
    if (!firstSnapshot) firstSnapshot = probe.snapshot;
    if (probe.beforeSnapshot && !firstBefore) firstBefore = probe.beforeSnapshot;
    if (probe.beforeSnapshot) beforeSignatures.add(JSON.stringify(probe.beforeSnapshot.capabilitySet));
    snapshotSignatures.add(JSON.stringify({
      capabilitySet: probe.snapshot.capabilitySet,
      allowedTools: [...probe.snapshot.allowedTools].sort(),
      intentTags: probe.snapshot.intentTags,
      scenario: probe.snapshot.scenario,
    }));
    const info = classifyReal(probe.real);
    entries.push({ tool: toolName, cls: info.cls, code: info.code, reason: info.reason, rawKind: info.rawKind ?? probe.real?.kind });
  }

  // ── 构造三种口径的输入（严格区分"本轮之前合法可得"与"本轮答案"）
  // 跟进轮（场景 5）的合法前置状态 = **本 agent 上一轮结束时**的能力集（firstBefore），
  // 它在发「继续」之前就已存在于调用方，不是本轮答案；拿不到时退回场景 4 的采集值。
  const legitPrior = scenario.replayFrom
    ? (firstBefore?.capabilitySet ?? priorCapabilitySet)
    : null;
  const predA = dryRun(rawConfig, scenario.message, {
    available: ALL_TOOLS,
    // 场景 5：上一轮（场景 4）结束时的能力集，本轮开始前调用方就持有；其余场景不传
    ...(legitPrior ? { capabilitySet: legitPrior } : {}),
  });
  const predB = dryRun(rawConfig, scenario.message, {
    available: ALL_TOOLS,
    intentTags: firstSnapshot.intentTags,   // 该场景真实 intentTags（LLM 兜底场景下调用方会补上）
    ...(legitPrior ? { capabilitySet: legitPrior } : {}),
  });
  const predC = dryRun(rawConfig, scenario.message, {
    available: ALL_TOOLS,
    capabilitySet: firstSnapshot.capabilitySet,   // 本轮答案，仅对照
  });
  // 附加诊断 D：连上一轮状态都不给（量化契约缺口，不作通过依据）
  const predD = dryRun(rawConfig, scenario.message, { available: ALL_TOOLS });

  const maps = {
    A: new Map(predA.decisions.map((d) => [d.tool, d])),
    B: new Map(predB.decisions.map((d) => [d.tool, d])),
    C: new Map(predC.decisions.map((d) => [d.tool, d])),
    D: new Map(predD.decisions.map((d) => [d.tool, d])),
  };
  const tallies = { A: newTally(), B: newTally(), C: newTally(), D: newTally() };
  for (const entry of entries) {
    for (const key of ['A', 'B', 'C', 'D']) {
      const decision = maps[key].get(entry.tool);
      recordComparison(tallies[key], {
        scenario: `${scenario.id}-${scenario.label}`,
        tool: entry.tool,
        predicted: decision?.action ?? '(缺失)',
        realCls: entry.cls,
        realCode: entry.code,
        realReason: entry.reason,
        predictedRule: decision?.rule,
        predictedReason: decision?.reason,
      });
    }
  }

  // 集合级比对（真实放行面 = allow ∪ ask ∪ budget；预算类工具此刻仍在 allowedTools 内）
  const realPass = entries.filter((e) => ['allow', 'ask', 'budget'].includes(e.cls)).map((e) => e.tool);
  const predPass = (pred) => pred.decisions.filter((d) => d.action === 'allow' || d.action === 'ask').map((d) => d.tool);
  const setA = compareSets(predPass(predA), realPass);
  const setB = compareSets(predPass(predB), realPass);
  const setC = compareSets(predPass(predC), realPass);
  const setInternal = compareSets(firstSnapshot.allowedTools, realPass);

  const realCounts = countByClass(entries);
  const parsed = parseIntentDetailed(scenario.message);

  console.log(`--- 场景 ${scenario.id}/${SCENARIOS.length}：${scenario.label}｜消息「${scenario.message}」${scenario.boundary ? '（自造边界场景）' : ''} ---`);
  if (scenario.replayFrom) {
    console.log(`说明: 同一 agent 上先完整跑过场景 ${scenario.replayFrom}（「${SCENARIOS.find((s) => s.id === scenario.replayFrom).message}」）一轮，再发本消息。`);
    console.log(`该轮开始前能力集（场景 ${scenario.replayFrom} 结束态，合法可得）: [${(firstBefore?.capabilitySet ?? []).join(', ')}]`
      + `；与场景 ${scenario.replayFrom} 采集值 ${JSON.stringify(firstBefore?.capabilitySet) === JSON.stringify(priorCapabilitySet) ? '一致' : '不一致（见报告）'}`);
  }
  console.log(`真实 intent_tags: [${firstSnapshot.intentTags.join(', ') || '(空)'}]｜规则命中(parseIntentDetailed.matched): [${parsed.matched.join(', ') || '(无)'}]`);
  console.log(`真实 capability_set: [${firstSnapshot.capabilitySet.join(', ')}]`);
  console.log(`真实 allowed_tools: ${firstSnapshot.allowedTools.length} / universe ${TOTAL_TOOLS}`);
  console.log(`真实 allowed_tools 名单: [${[...firstSnapshot.allowedTools].sort().join(', ')}]`);
  console.log(`真实判定: allow=${realCounts.allow} ask=${realCounts.ask} deny=${realCounts.deny}（预算类单列 ${realCounts.budget}，unmapped ${realCounts.unmapped}）`);
  console.log(`真实 ask 工具: [${entries.filter((e) => e.cls === 'ask').map((e) => e.tool).sort().join(', ') || '(无)'}]`);
  console.log(`口径A（{available}，不传 capabilitySet/intentTags${legitPrior ? '，仅传场景4结束态' : ''}）:`
    + ` dryRun 自解析 intent=[${predA.intentTags.join(', ')}]，起点能力集由空回落到 [simple_qa]→[${predA.capabilitySet.join(', ')}]；`
    + `预测 allow=${predA.decisions.filter((d) => d.action === 'allow').length} ask=${predA.decisions.filter((d) => d.action === 'ask').length} deny=${predA.decisions.filter((d) => d.action === 'deny').length}；`
    + ` 一致 ${tallies.A.agree}/${tallies.A.compared}，mismatch ${tallies.A.mismatch}`);
  console.log(`口径B（{available, intentTags=<真实>${legitPrior ? ' + 场景4结束态' : ''}}）:`
    + ` 预测 allow=${predB.decisions.filter((d) => d.action === 'allow').length} ask=${predB.decisions.filter((d) => d.action === 'ask').length} deny=${predB.decisions.filter((d) => d.action === 'deny').length}；`
    + ` 一致 ${tallies.B.agree}/${tallies.B.compared}，mismatch ${tallies.B.mismatch}`);
  console.log(`口径C（{available, capabilitySet=<本轮真实>}，仅对照）: 一致 ${tallies.C.agree}/${tallies.C.compared}，mismatch ${tallies.C.mismatch}`);
  console.log(`附加诊断D（{available}，连上一轮状态都不给，不作通过依据）: 一致 ${tallies.D.agree}/${tallies.D.compared}，mismatch ${tallies.D.mismatch}`);
  console.log(`集合级（真实放行面 ${realPass.length} 个 = allow∪ask∪预算类）:`
    + ` A ${setA.ok ? '相等' : `不等(仅预测[${setA.onlyPredicted}]/仅真实[${setA.onlyActual}])`}，`
    + `B ${setB.ok ? '相等' : `不等(仅预测[${setB.onlyPredicted}]/仅真实[${setB.onlyActual}])`}，`
    + `C ${setC.ok ? '相等' : '不等'}，`
    + `插件内部 allowed_tools ${setInternal.ok ? '相等' : '不等'}`);
  console.log(`内部自检: 逐工具状态快照签名数 = ${snapshotSignatures.size}（${snapshotSignatures.size === 1 ? '一致 → 全新 agent 无预算/状态污染' : '不一致 → 存在污染'}）`);
  console.log('');

  scenarioResults.push({
    scenario, firstSnapshot, firstBefore, realCounts, entries, parsed,
    predA, predB, predC, predD, tallies, setA, setB, setC, setInternal,
    snapshotSignatureCount: snapshotSignatures.size,
    beforeSignatureCount: beforeSignatures.size,
    allowedSize: firstSnapshot.allowedTools.length,
    realPassCount: realPass.length,
  });

  if (scenario.id === 4) priorCapabilitySet = [...firstSnapshot.capabilitySet];
}

// ---------------------------------------------------------------- 总体统计（三口径分开，不混算）
const totals = { A: newTally(), B: newTally(), C: newTally(), D: newTally() };
for (const r of scenarioResults) {
  for (const key of ['A', 'B', 'C', 'D']) {
    const src = r.tallies[key];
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

const LABELS = {
  A: '口径A 独立复算 {available}（主判定）',
  B: '口径B 独立复算+标签 {available,intentTags}（主判定）',
  C: '口径C 状态回填 {available,capabilitySet=本轮真实}（仅对照，不作通过依据）',
  D: '附加诊断D {available}，连上一轮状态都不给（不作通过依据）',
};
const rate = (t) => (t.compared > 0 ? ((t.agree / t.compared) * 100).toFixed(2) + '%' : 'n/a');

console.log('=== 总体统计（三种口径分开统计，绝不混算）===');
console.log(`场景数 ${SCENARIOS.length} × 工具数 ${TOTAL_TOOLS} = 单口径可比数 ${SCENARIOS.length * TOTAL_TOOLS}`);
console.log(`真实判定合计: allow=${realAll.allow} ask=${realAll.ask} deny=${realAll.deny}（预算类单列 ${realAll.budget}，unmapped ${realAll.unmapped}）`);
for (const key of ['A', 'B', 'C', 'D']) {
  const t = totals[key];
  console.log(`${LABELS[key]}: 可比数 ${t.compared} / 一致 ${t.agree} / mismatch ${t.mismatch} / budget ${t.budget} / unmapped ${t.unmapped} / 一致率 ${rate(t)}`);
}
console.log('');

console.log('=== 逐场景汇总表 ===');
console.log('场景 | capability_set | allowedTools | 真实 allow/ask/deny | A 一致/可比 | B 一致/可比 | C 一致/可比 | D 一致/可比');
for (const r of scenarioResults) {
  const f = (t) => `${t.agree}/${t.compared}`;
  console.log(`${r.scenario.id}.${r.scenario.label} | [${r.firstSnapshot.capabilitySet.join(',')}] | ${r.allowedSize} | `
    + `${r.realCounts.allow}/${r.realCounts.ask}/${r.realCounts.deny} | ${f(r.tallies.A)} | ${f(r.tallies.B)} | ${f(r.tallies.C)} | ${f(r.tallies.D)}`);
}
console.log('');

console.log('=== mismatch 清单（口径 A/B 为最重要产出；C/D 仅记录）===');
const abMismatches = [...totals.A.mismatches, ...totals.B.mismatches];
if (abMismatches.length === 0) {
  console.log('口径A/B 无 mismatch。');
} else {
  for (const m of abMismatches) {
    console.log(`[${m.场景}] 工具 ${m.工具} | 真实 ${m.真实} | 预测 ${m.预测}`);
    console.log(`        真实理由: ${m.真实理由}`);
    console.log(`        预测理由: ${m.预测理由}`);
  }
}
for (const key of ['C', 'D']) {
  const list = totals[key].mismatches;
  console.log(`-- 口径${key}（对照/诊断，不计入通过依据）mismatch ${list.length} 条 --`);
  const byScenario = new Map();
  for (const m of list) {
    const arr = byScenario.get(m.场景) ?? [];
    arr.push(m);
    byScenario.set(m.场景, arr);
  }
  for (const [scene, arr] of byScenario) {
    console.log(`   ${scene}: ${arr.length} 条`);
    for (const m of arr.slice(0, 40)) console.log(`     工具 ${m.工具} | 真实 ${m.真实} | 预测 ${m.预测}`);
    if (arr.length > 40) console.log(`     …（其余 ${arr.length - 40} 条同型，工具名略）`);
  }
}
console.log('');

{
  const budgetAll = [...totals.A.budgets, ...totals.B.budgets];
  console.log('=== 预算类单列（不计一致也不计不一致）===');
  if (budgetAll.length === 0) console.log('无（每工具全新 agent，本轮配额未被消耗到上限）。');
  else for (const b of budgetAll) console.log(`${b.场景} | 工具 ${b.工具} | ${b.真实理由}`);
  console.log('');
}

const allUnmapped = [...totals.A.unmappedList, ...totals.B.unmappedList];
console.log('=== unmapped（真实 kind 不在 allow/ask/deny 内，不猜）===');
console.log(allUnmapped.length === 0 ? '无。' : JSON.stringify(allUnmapped, null, 2));
console.log('');

// ---------------------------------------------------------------- 必验断言（失败如实报告，绝不改断言拟合现实）
console.log('=== 必验断言 ===');
const assertions = [];
{
  const r1 = scenarioResults.find((r) => r.scenario.id === 1);
  const e = r1?.entries.find((x) => x.tool === 'agent_teams');
  assertions.push({
    name: '「你好」场景：agent_teams 真实判定必须是 deny',
    ok: e?.cls === 'deny',
    got: `真实=${e?.cls}（kind=${e?.rawKind}，code=${e?.code}）`,
  });
}
{
  const r4 = scenarioResults.find((r) => r.scenario.id === 4);
  const e = r4?.entries.find((x) => x.tool === 'agent_teams');
  assertions.push({
    name: '「用多个 Agent 并行处理这个任务」场景：agent_teams 真实必须是 allow 或 ask（不能是 deny）',
    ok: e?.cls === 'allow' || e?.cls === 'ask',
    got: `真实=${e?.cls}（kind=${e?.rawKind}，code=${e?.code}）`,
  });
}
{
  const r1 = scenarioResults.find((r) => r.scenario.id === 1);
  const r3 = scenarioResults.find((r) => r.scenario.id === 3);
  const c1 = r1?.allowedSize ?? -1;
  const c3 = r3?.allowedSize ?? -1;
  const ratio = c1 > 0 ? c3 / c1 : NaN;
  assertions.push({
    name: '「创建定时任务并持续执行」场景：allowedTools 数量必须明显大于「你好」场景',
    ok: c3 > c1,
    got: `定时任务=${c3}，你好=${c1}，差 ${c3 - c1}，倍数 ${Number.isFinite(ratio) ? ratio.toFixed(2) : 'n/a'}`
      + `${Number.isFinite(ratio) && ratio >= 2 ? '（差距≥2 倍）' : '（差距不足 2 倍，请人工判断是否算"明显"）'}`,
  });
}
{
  const r5 = scenarioResults.find((r) => r.scenario.id === 5);
  const caps = r5?.firstSnapshot.capabilitySet ?? [];
  assertions.push({
    name: '「继续」（接场景 4）：capabilitySet 必须仍含 multi_agent',
    ok: caps.includes('multi_agent'),
    got: `capability_set=[${caps.join(', ')}]`,
  });
}
let assertionsOk = true;
for (const a of assertions) {
  if (!a.ok) assertionsOk = false;
  console.log(`${a.ok ? '[PASS]' : '[FAIL]'} ${a.name}`);
  console.log(`        实际: ${a.got}`);
}
console.log('');

// ---------------------------------------------------------------- 审计交叉核对（插件自己写的记录 vs 我的观测）
const expectedToolCalls = SCENARIOS.length * TOTAL_TOOLS;
let auditToolCalls = 0;
const deadline = Date.now() + 5000;
while (Date.now() < deadline) {
  auditToolCalls = 0;
  for (const [, line] of written) {
    try { if (JSON.parse(line).event === 'tool_call') auditToolCalls += 1; } catch { /* 坏记录跳过 */ }
  }
  if (auditToolCalls >= expectedToolCalls) break;
  await sleep(20);
}
const auditDecisions = { allow: 0, ask: 0, deny: 0, other: 0 };
for (const [, line] of written) {
  let rec;
  try { rec = JSON.parse(line); } catch { continue; }
  if (rec.event !== 'tool_call') continue;
  const d = String(rec.decision);
  if (d === 'allow' || d === 'ask' || d === 'deny') auditDecisions[d] += 1;
  else auditDecisions.other += 1;
}
const observed = { allow: realAll.allow, ask: realAll.ask, deny: realAll.deny + realAll.budget + realAll.unmapped };
const auditMatches = auditDecisions.allow === observed.allow
  && auditDecisions.ask === observed.ask
  && auditDecisions.deny === observed.deny;
console.log('=== 审计交叉核对（插件自己写的 tool_call 记录 vs 探针观测）===');
console.log(`tool_call 记录数 ${auditToolCalls}（期望 ${expectedToolCalls}，审计写在内存）`
  + `${auditToolCalls === expectedToolCalls ? ' → 相符' : ' → 不相符（异步链未落定，见报告）'}`);
console.log(`审计 decision: allow=${auditDecisions.allow} ask=${auditDecisions.ask} deny=${auditDecisions.deny} other=${auditDecisions.other}`);
console.log(`探针观测（预算类按 deny 合并比较）: allow=${observed.allow} ask=${observed.ask} deny=${observed.deny}`);
console.log(`核对结论: ${auditMatches ? '两条独立观测路径（钩子返回值 / 插件审计）判定完全一致' : '不一致 → 需排查'}`);
console.log('');

// ---------------------------------------------------------------- 机器可读汇总
const setsOk = scenarioResults.every((r) => r.setA.ok && r.setB.ok && r.setInternal.ok);
console.log('=== 机器可读汇总（JSON）===');
console.log(JSON.stringify({
  evidenceLevel: EVIDENCE_LEVEL,
  sameFunctionAsRealPath: 'computeTurnContext（lib/context.js:44）被 index.js:302 与 lib/ops.js:26 共用',
  scenarios: SCENARIOS.length,
  tools: TOTAL_TOOLS,
  perCaliberComparisons: SCENARIOS.length * TOTAL_TOOLS,
  calibers: {
    A: { compared: totals.A.compared, agree: totals.A.agree, mismatch: totals.A.mismatch, budget: totals.A.budget, unmapped: totals.A.unmapped, rate: rate(totals.A) },
    B: { compared: totals.B.compared, agree: totals.B.agree, mismatch: totals.B.mismatch, budget: totals.B.budget, unmapped: totals.B.unmapped, rate: rate(totals.B) },
    C_referenceOnly: { compared: totals.C.compared, agree: totals.C.agree, mismatch: totals.C.mismatch, budget: totals.C.budget, unmapped: totals.C.unmapped, rate: rate(totals.C) },
    D_diagnosticOnly: { compared: totals.D.compared, agree: totals.D.agree, mismatch: totals.D.mismatch, budget: totals.D.budget, unmapped: totals.D.unmapped, rate: rate(totals.D) },
  },
  real: realAll,
  perScenario: scenarioResults.map((r) => ({
    id: r.scenario.id,
    message: r.scenario.message,
    intentTags: [...r.firstSnapshot.intentTags],
    capabilitySet: [...r.firstSnapshot.capabilitySet],
    allowedTools: r.allowedSize,
    real: r.realCounts,
    setsEq: { A: r.setA.ok, B: r.setB.ok, C: r.setC.ok, internal: r.setInternal.ok },
    snapshotSignatures: r.snapshotSignatureCount,
  })),
  assertions: assertions.map((a) => ({ name: a.name, ok: a.ok, got: a.got })),
  assertionsOk,
  selftestOk,
  setsOk,
  auditCrossCheck: { expectedToolCalls, auditToolCalls, auditDecisions, matches: auditMatches },
}, null, 2));

// ---------------------------------------------------------------- 退出码
const hardFailed = !selftestOk || !assertionsOk
  || totals.A.mismatch > 0 || totals.B.mismatch > 0
  || totals.B.unmapped > 0 || totals.A.unmapped > 0 || !setsOk;
console.log('');
console.log(`退出码判定: 自证=${selftestOk ? '通过' : '失败'}，必验断言=${assertionsOk ? '通过' : '失败'}，`
  + `口径A mismatch=${totals.A.mismatch}，口径B mismatch=${totals.B.mismatch}，unmapped(A/B)=${totals.A.unmapped + totals.B.unmapped}，`
  + `集合级(A/B/内部)=${setsOk ? '全部相等' : '存在不等'} → ${hardFailed ? 'exit 1' : 'exit 0'}`);
console.log(`对照数字（不作通过依据）: 口径C mismatch=${totals.C.mismatch}（补上状态后是否一致），口径D mismatch=${totals.D.mismatch}（连状态都不给时的契约缺口）`);
if (hardFailed) {
  console.log('注意: 任务要求口径下存在失败项 —— 如实报告，未做任何拟合修正。');
  process.exitCode = 1;
}
