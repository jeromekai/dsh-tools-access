#!/usr/bin/env node
/**
 * e2e-auto.mjs —— E2E 矩阵的**自动化断言版**（无需人工介入）。
 *
 * 与 scene-e2e.mjs 的区别：
 *   - scene-e2e.mjs 是**报告生成器**：输出 15 格明细供人阅读，不做通过/失败判定，退出码恒为 0。
 *   - 本脚本是**测试**：把 docs/e2e-matrix.md §1–§4 的预期值写成断言，逐条比对，
 *     任一条不符即输出 FAIL 并以退出码 1 结束；全通过则输出 PASS 并退出码 0。
 *
 * 判定来源（不重实现插件逻辑）：
 *   - 真实插件代码：import ../../index.js 的 apply()，走 agent/created → inbox/inserted →
 *     pre-step → tools/pre-execute → guard 全链路。
 *   - mock 宿主：ctx / agent / storageDomain 全部内存实现，不启动 DSH、不调模型、不写磁盘。
 *
 * 与"实机 E2E"的关系（必须一起读）：
 *   本脚本证明的是「**插件代码在给定输入下的判定**符合矩阵预期」，即 evidenceLevel: in-process。
 *   它**不能**替代实机 E2E 的两件事：
 *     ① 宿主是否真的把插件加载起来、钩子是否被调用（需要 GUI 重载）；
 *     ② 模型是否会真的发起某个工具调用（需要真实模型）。
 *   因此本脚本通过 ≠ 实机 E2E 通过；它替代的是矩阵里"插件判定逻辑"这一层的人工核对。
 *
 * 用法：
 *   node scripts/probes/e2e-auto.mjs            # 断言模式，退出码 0/1
 *   node scripts/probes/e2e-auto.mjs --verbose  # 额外打印每格明细
 *   node scripts/probes/e2e-auto.mjs --json     # 机器可读结果
 */

import { apply } from '../../index.js';
import { createRegistry } from '../../lib/registry.js';
import { dryRun } from '../../lib/ops.js';
import { sanitizeAuditEntry } from '../../lib/audit.js';

// 探针只做内存仿真：不要往真实 profile 的 SQLite 账本里写测试用量。
process.env.DSH_TOOLS_ACCESS_LEDGER = ':memory:';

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
  { id: 5, name: '后续跟进', trigger: '继续', sameAgentAfter: SCENE_4_TRIGGER },
];

/**
 * 矩阵预期值（来源 docs/e2e-matrix.md §1.1 / §1.2 / §2–§4）。
 * allowed 是"审计 allowed_tools 的数量"，allow/ask/deny 是"窗口内逐工具决策数量"。
 */
const EXPECTED = {
  // 2026-12-24 基线：常用内置工具 baseline 默认放行后，简单问答/编码/自动化的可见面已放开；
  // 仅 multi_agent 会额外拿到 Agent Teams 工具。15 格数值来自 e2e-auto --verbose 实测。
  '1-standard': { tags: ['simple_qa'], allowed: 89, allow: 86, ask: 3, deny: 21, visible: 89, restrict: 1 },
  '1-ptc': { tags: ['simple_qa'], allowed: 89, allow: 1, ask: 0, deny: 0, visible: 1, restrict: 1 },
  '1-minimal': { tags: ['simple_qa'], allowed: 89, allow: 8, ask: 0, deny: 0, visible: 8, restrict: 1 },
  '2-standard': { tags: ['coding'], allowed: 89, allow: 86, ask: 3, deny: 21, visible: 89, restrict: 1 },
  '2-ptc': { tags: ['coding'], allowed: 89, allow: 1, ask: 0, deny: 0, visible: 1, restrict: 1 },
  '2-minimal': { tags: ['coding'], allowed: 89, allow: 8, ask: 0, deny: 0, visible: 8, restrict: 1 },
  '3-standard': { tags: ['automation', 'file_ops'], allowed: 89, allow: 86, ask: 3, deny: 21, visible: 89, restrict: 1 },
  '3-ptc': { tags: ['automation', 'file_ops'], allowed: 89, allow: 1, ask: 0, deny: 0, visible: 1, restrict: 1 },
  '3-minimal': { tags: ['automation', 'file_ops'], allowed: 89, allow: 8, ask: 0, deny: 0, visible: 8, restrict: 1 },
  '4-standard': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 100, ask: 7, deny: 3, visible: 107, restrict: 2 },
  '4-ptc': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 1, ask: 0, deny: 0, visible: 1, restrict: 2 },
  '4-minimal': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 8, ask: 0, deny: 0, visible: 8, restrict: 2 },
  '5-standard': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 100, ask: 7, deny: 3, visible: 107, restrict: 2, newRestrict: 0 },
  '5-ptc': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 1, ask: 0, deny: 0, visible: 1, restrict: 2, newRestrict: 0 },
  '5-minimal': { tags: ['multi_agent', 'parallel'], allowed: 107, allow: 8, ask: 0, deny: 0, visible: 8, restrict: 2, newRestrict: 0 },
};

/** 高风险工具：在 approvalMode=ask 下必须走 ask，不能被静默 allow。 */
const HIGH_RISK_ASK_TOOLS = [
  'agent_teams',
  'agent_teams_create',
  'agent_teams_delete',
  'agent_teams_approve',
  'schedule_create',
  'schedule_edit',
  'ralph',
];

const VERBOSE = process.argv.includes('--verbose');
const JSON_MODE = process.argv.includes('--json');

// ---------------------------------------------------------------- mock 宿主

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
  const agent = {
    id,
    status: options.status ?? 'idle',
    session: { id, header: { origin: options.origin ?? 'primary' } },
    ctx: {
      tools: {
        getAll() { return [...windowRef.tools]; },
        names() { return { known: new Set(windowRef.tools), restrictable: new Set(windowRef.tools) }; },
        restrict(filter) {
          const layer = { deny: Array.isArray(filter?.deny) ? [...filter.deny] : [] };
          filters.push(layer);
          return () => {};
        },
      },
      effect(fn) {
        const disposer = fn();
        return () => disposer?.();
      },
    },
    inject() {},
    filters,
  };
  return agent;
}

function makeHarness(options = {}) {
  const handlers = new Map();
  const guards = [];
  const windowRef = { tools: [] };
  const store = options.store ?? written;
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get(name) {
      if (name === 'storageDomain') return makeMemoryStorage(store);
      return undefined;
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
      fn();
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
  return { ctx, emit, waterfall, guards, setWindow, windowRef };
}

const ENTER = () => ({ kind: 'enter', messages: [] });

// ---------------------------------------------------------------- 审计读取

const parsedByKey = new Map();

async function settleAudit() {
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 400 && stable < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (written.size === last) stable += 1;
    else { stable = 0; last = written.size; }
  }
}

/** 等待审计里出现满足条件的记录（比 settleAudit 更适合"等特定事件"）。 */
async function waitForRecord(predicate, attempts = 400) {
  for (let i = 0; i < attempts; i += 1) {
    if (allRecords().some(predicate)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return allRecords().some(predicate);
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

const recordsOfSession = (sessionId) => allRecords().filter((rec) => rec.session_id === sessionId);

// ---------------------------------------------------------------- 断言框架

const checks = [];

/** 记录一条断言结果。name 唯一，便于定位失败项。 */
function check(name, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  checks.push({ name, pass, actual, expected });
  return pass;
}

function checkTrue(name, condition, detail) {
  checks.push({ name, pass: Boolean(condition), actual: detail ?? Boolean(condition), expected: true });
  return Boolean(condition);
}

// ---------------------------------------------------------------- 单格执行

async function runCell(harness, scene, preset) {
  const cellId = `auto-${scene.id}-${preset.id}`;
  harness.setWindow(preset.tools);

  const agent = makeAgent(cellId, harness.windowRef);
  const targetTurn = scene.sameAgentAfter ? 2 : 1;

  if (scene.sameAgentAfter) {
    const warmMsg = userMsg(scene.sameAgentAfter, `warm-${cellId}`);
    harness.emit('agent/created', { agent });
    harness.emit('agent/inbox/inserted', { agent, message: warmMsg });
    await harness.waterfall('agent/pre-step', { agent, messages: [warmMsg], turn: 1, step: 1 }, ENTER);
    await settleAudit();
  }

  const restrictBefore = recordsOfSession(cellId).filter((r) => r.event === 'restrict').length;

  const msg = userMsg(scene.trigger, `target-${cellId}`);
  if (!scene.sameAgentAfter) harness.emit('agent/created', { agent });
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const decision = await harness.waterfall('agent/pre-step', { agent, messages: [msg], turn: targetTurn, step: 1 }, ENTER);
  await settleAudit();

  const sessionRecords = recordsOfSession(cellId);
  const intentRec = [...sessionRecords].reverse().find((r) => r.event === 'intent' && r.decision === 'route');
  const restrictRecs = sessionRecords.filter((r) => r.event === 'restrict');
  const grantRecs = sessionRecords.filter((r) => r.event === 'capability_grant');

  const capabilitySet = [...(intentRec?.capability_set ?? [])].sort();
  const intentTags = [...(intentRec?.intent_tags ?? [])].sort();
  const allowedTools = [...(intentRec?.allowed_tools ?? [])].sort();

  // 逐工具判定：每个工具独立 agent + 独立一轮，避免 allow 消耗预算污染后续判定。
  const decisions = [];
  for (const tool of preset.tools) {
    const toolAgent = makeAgent(`${cellId}-t-${tool}`, harness.windowRef);
    // 场景 5（跟进格）必须先在**同一个 toolAgent** 上跑预热轮，
    // 否则子运行起点是入口档 simple_qa，测的就不是"跟进轮"了。
    if (scene.sameAgentAfter) {
      const warm = userMsg(scene.sameAgentAfter, `tool-warm-${cellId}-${tool}`);
      harness.emit('agent/created', { agent: toolAgent });
      harness.emit('agent/inbox/inserted', { agent: toolAgent, message: warm });
      await harness.waterfall('agent/pre-step', { agent: toolAgent, messages: [warm], turn: 1, step: 1 }, ENTER);
    }
    const toolMsg = userMsg(scene.trigger, `tool-${cellId}-${tool}`);
    if (!scene.sameAgentAfter) harness.emit('agent/created', { agent: toolAgent });
    harness.emit('agent/inbox/inserted', { agent: toolAgent, message: toolMsg });
    await harness.waterfall('agent/pre-step', { agent: toolAgent, messages: [toolMsg], turn: targetTurn, step: 1 }, ENTER);
    const result = await harness.waterfall('tools/pre-execute', { name: tool, agent: toolAgent, callId: `c-${cellId}-${tool}` }, () => ({ kind: 'allow' }));
    // 不能写 `result?.kind ?? 'allow'`：那会把 null/异常静默成 allow，让 E2E 假绿。
    // 无返回时明确标成 '(no-return)'，后续断言会因对不上预期而失败（审查发现）。
    decisions.push({ tool, kind: result?.kind ?? '(no-return)', code: result?.info?.code ?? null });
  }
  await settleAudit();

  const count = (kind) => decisions.filter((d) => d.kind === kind).length;
  return {
    cellId,
    capabilitySet,
    intentTags,
    allowedCount: allowedTools.length,
    allowedTools,
    visibleInWindow: preset.tools.filter((t) => allowedTools.includes(t)),
    restrictTotal: restrictRecs.length,
    newRestrict: restrictRecs.length - restrictBefore,
    restrictDenyHasRunCode: restrictRecs.some((r) => Array.isArray(r.deny_tools) && r.deny_tools.includes('run_code')),
    grantAdded: [...new Set(grantRecs.flatMap((r) => r.capability_grant?.added ?? []))].sort(),
    allow: count('allow'),
    ask: count('ask'),
    deny: count('deny'),
    askTools: decisions.filter((d) => d.kind === 'ask').map((d) => d.tool).sort(),
    denyCodes: [...new Set(decisions.filter((d) => d.kind === 'deny').map((d) => d.code))].sort(),
    decision,
    decisions,
  };
}

// ---------------------------------------------------------------- 主流程

const harness = makeHarness();
apply(harness.ctx, { llmFallback: false, audit: true, approvalMode: 'ask' });

const cellResults = [];
for (const scene of SCENES) {
  for (const preset of PRESETS) {
    const key = `${scene.id}-${preset.id}`;
    const exp = EXPECTED[key];
    const actual = await runCell(harness, scene, preset);
    cellResults.push({ key, scene, preset, exp, actual });
  }
}

// ---- 断言 1：每格的 intentTags / allowed 数量 / 逐工具决策数量 / restrict 次数
for (const { key, exp, actual } of cellResults) {
  check(`[${key}] intentTags`, actual.intentTags, exp.tags);
  check(`[${key}] allowed_tools 数量`, actual.allowedCount, exp.allowed);
  check(`[${key}] 窗口内可见数量`, actual.visibleInWindow.length, exp.visible);
  check(`[${key}] allow 数量`, actual.allow, exp.allow);
  check(`[${key}] ask 数量`, actual.ask, exp.ask);
  check(`[${key}] deny 数量`, actual.deny, exp.deny);
  check(`[${key}] restrict 累计次数`, actual.restrictTotal, exp.restrict);
  if (typeof exp.newRestrict === 'number') {
    check(`[${key}] 本轮新增 restrict 次数`, actual.newRestrict, exp.newRestrict);
  }
  // 每个工具必须有一个明确决策；出现 '(no-return)' 说明 pre-execute 没返回，
  // 单独断言让错误信息更直白（否则只会表现为 allow/ask/deny 数量对不上）。
  check(`[${key}] 所有工具都有明确决策`, actual.decisions.filter((d) => !['allow', 'ask', 'deny'].includes(d.kind)), []);
}

// ---- 断言 2：run_code 永不进入 restrict deny 集合（矩阵 §1.2 设计约束）
for (const { key, actual } of cellResults) {
  check(`[${key}] run_code 不在 restrict deny 集合`, actual.restrictDenyHasRunCode, false);
}

// ---- 断言 3：capability_grant.added 与 intentTags 一致
for (const { key, exp, actual } of cellResults) {
  const expectedGrant = exp.tags.includes('simple_qa') ? [] : [...exp.tags].sort();
  check(`[${key}] capability_grant.added`, actual.grantAdded, expectedGrant);
}

// ---- 断言 4：高风险工具必须走 ask（approvalMode=ask），不能被静默 allow
for (const { key, actual } of cellResults) {
  for (const tool of HIGH_RISK_ASK_TOOLS) {
    const d = actual.decisions.find((x) => x.tool === tool);
    if (!d) continue; // 该格窗口内没有这个工具（如 ptc/minimal），跳过
    if (d.kind === 'deny') continue; // 未授予能力时 deny 是正确的
    check(`[${key}] 高风险工具 ${tool} 必须 ask`, d.kind, 'ask');
  }
}

// ---- 断言 5：deny 一律带 TOOL_NOT_ALLOWED（不含其他未预期错误码）
for (const { key, actual } of cellResults) {
  if (actual.deny === 0) continue;
  check(`[${key}] deny 错误码`, actual.denyCodes, ['TOOL_NOT_ALLOWED']);
}

// ---- 断言 6：dryRun 与真实决策一致（场景 1–4 不回填状态；场景 5 回填上一轮能力集）
for (const { key, scene, preset, actual } of cellResults) {
  const options = { available: preset.tools };
  if (scene.sameAgentAfter) {
    // 跟进格：调用方合法持有上一轮结束时的能力集
    options.capabilitySet = ['multi_agent', 'parallel'];
    options.previousIntentTags = ['multi_agent', 'parallel'];
  }
  const dry = dryRun(
    { llmFallback: false, approvalMode: 'ask' },
    scene.trigger,
    options,
  );
  const dryMap = new Map(dry.decisions.map((d) => [d.tool, d.action]));
  const diffs = actual.decisions
    .map((d) => ({ tool: d.tool, real: d.kind, dry: dryMap.get(d.tool) ?? 'deny' }))
    .filter((d) => d.real !== d.dry);
  check(`[${key}] dryRun 与真实决策一致`, diffs, []);
}

// ---- 断言 7：审计不含工具参数原文（矩阵 §5 "关键审计字段（无参数原文）"）
// 注意：这条断言必须是"强"的——如果 pre-execute 从不传 args，那"审计不含参数"
// 就是恒真，测不出任何东西。这里显式注入一个哨兵串，验证它确实不出现在审计里。
{
  const SENTINEL = 'SENTINEL_SECRET_9f3a7c';
  const leakStore = new Map();
  const leakHarness = makeHarness({ store: leakStore });
  apply(leakHarness.ctx, { llmFallback: false, audit: true, approvalMode: 'ask' });
  leakHarness.setWindow(REGISTRY_NAMES);
  const agent = makeAgent('auto-leak', leakHarness.windowRef);
  const msg = userMsg('修复这个 bug 并写代码', 'l');
  leakHarness.emit('agent/created', { agent });
  leakHarness.emit('agent/inbox/inserted', { agent, message: msg });
  await leakHarness.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  // 带上哨兵参数（含敏感键名与危险内容），走 pre-execute 与 guard
  await leakHarness.waterfall('tools/pre-execute', {
    name: 'write',
    agent,
    callId: 'leak-1',
    args: { path: `src/${SENTINEL}.js`, content: SENTINEL, input: SENTINEL },
    input: SENTINEL,
  }, () => ({ kind: 'allow' }));
  leakHarness.guards[0]?.({ name: 'write', agent, callId: 'leak-1' });
  for (let i = 0; i < 400; i += 1) {
    if ([...leakStore.values()].some((l) => l.includes('tool_call'))) break;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const leakAudit = [...leakStore.values()].join('\n');
  checkTrue('审计中确实写入了记录（前置条件）', leakAudit.length > 0, leakAudit.length);
  checkTrue('审计不含哨兵参数值', !leakAudit.includes(SENTINEL), leakAudit.includes(SENTINEL));
  const sensitiveKeys = ['args', 'arguments', 'params', 'parameters', 'toolArgs', 'rawArgs', 'input', 'content', 'inputText'];
  const leaked = sensitiveKeys.filter((k) => leakAudit.includes(`"${k}"`));
  check('审计不含参数类键名', leaked, []);
}

// ---- 断言 7b：审计层本身必须过滤参数（与"插件不传参数"是两件事）
// 变异测试发现：只测前者时，把 SENSITIVE_KEYS 过滤整个删掉，E2E 仍全绿——
// 因为插件本来就没把 args 放进 auditEvent 的 extra。必须直接测 sanitizeAuditEntry。
{
  const SENTINEL = 'SENTINEL_SECRET_9f3a7c';
  const dirty = {
    event: 'tool_call',
    tool: 'write',
    args: { path: `src/${SENTINEL}.js`, content: SENTINEL },
    arguments: { x: SENTINEL },
    params: { y: SENTINEL },
    parameters: { z: SENTINEL },
    toolArgs: { a: SENTINEL },
    rawArgs: { b: SENTINEL },
    input: SENTINEL,
    content: SENTINEL,
    inputText: SENTINEL,
    nested: { args: { c: SENTINEL }, keep: 'visible' },
  };
  const cleaned = sanitizeAuditEntry(dirty);
  const json = JSON.stringify(cleaned);
  checkTrue('sanitizeAuditEntry 剥离参数类键名（含嵌套）', !json.includes(SENTINEL), json.includes(SENTINEL));
  checkTrue('sanitizeAuditEntry 保留非敏感字段', cleaned.tool === 'write', cleaned.tool);
  checkTrue('sanitizeAuditEntry 保留嵌套非敏感字段', cleaned.nested?.keep === 'visible', cleaned.nested);
  checkTrue('sanitizeAuditEntry 补时间戳', typeof cleaned.ts === 'string' && cleaned.ts.length > 0, cleaned.ts);
}
{
  // 全量审计（15 格）同样不得含参数类键名
  const sensitiveKeys = ['args', 'arguments', 'params', 'parameters', 'toolArgs', 'rawArgs', 'input', 'content', 'inputText'];
  const auditJson = JSON.stringify(allRecords());
  const leaked = sensitiveKeys.filter((k) => auditJson.includes(`"${k}"`));
  check('全量审计不含参数类键名', leaked, []);
}

// ---- 断言 8：PTC 场景 1 的 run_code 按常用内置工具基线放行（2026-12-24 起 baseline 默认放行）
{
  const ptc1 = cellResults.find((c) => c.key === '1-ptc');
  const runCode = ptc1?.actual.decisions.find((d) => d.tool === 'run_code');
  check('PTC×简单问答 run_code 决策', runCode?.kind, 'allow');
  checkTrue('PTC×简单问答 run_code 为放行而非拒绝', runCode?.kind === 'allow' && runCode?.code === null, runCode?.code);
}

// ---- 断言 9：子会话不继承父高风险能力（矩阵 §2 子会话行）
{
  const parentHarness = makeHarness();
  apply(parentHarness.ctx, { llmFallback: false, audit: true, approvalMode: 'ask' });
  parentHarness.setWindow(REGISTRY_NAMES);

  const parent = makeAgent('auto-sub-parent', parentHarness.windowRef);
  const pmsg = userMsg(SCENE_4_TRIGGER, 'p');
  parentHarness.emit('agent/created', { agent: parent });
  parentHarness.emit('agent/inbox/inserted', { agent: parent, message: pmsg });
  await parentHarness.waterfall('agent/pre-step', { agent: parent, messages: [pmsg], turn: 1, step: 1 }, ENTER);
  const parentAgentTeams = await parentHarness.waterfall('tools/pre-execute', { name: 'agent_teams', agent: parent, callId: 'p-1' }, () => ({ kind: 'allow' }));
  checkTrue('父会话授予 multi_agent 后 agent_teams 不 deny', parentAgentTeams.kind !== 'deny', parentAgentTeams.kind);

  const child = makeAgent('auto-sub-child', parentHarness.windowRef, { origin: 'subagent' });
  const cmsg = { id: 'c', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '修复 bug 并运行测试' }] };
  parentHarness.emit('agent/created', { agent: child });
  parentHarness.emit('agent/inbox/inserted', { agent: child, message: cmsg });
  await parentHarness.waterfall('agent/pre-step', { agent: child, messages: [cmsg], turn: 1, step: 1 }, ENTER);
  const childAgentTeams = await parentHarness.waterfall('tools/pre-execute', { name: 'agent_teams', agent: child, callId: 'c-1' }, () => ({ kind: 'allow' }));
  check('子会话不继承父 multi_agent（agent_teams 被拒）', childAgentTeams.kind, 'deny');
  checkTrue('子会话拒绝码', childAgentTeams.info?.code === 'TOOL_NOT_ALLOWED', childAgentTeams.info?.code);

  const childWrite = await parentHarness.waterfall('tools/pre-execute', { name: 'write', agent: child, callId: 'c-2' }, () => ({ kind: 'allow' }));
  checkTrue('子会话按自身 coding 意图放行 write', childWrite.kind === 'allow', childWrite.kind);
}

// ---- 断言 10：被拒调用不消耗配额（矩阵 §2 简单问答行）
// 用**独立存储**：前面 15 格已经往共享 written 里写了 2700+ 条，多个 audit 实例
// 共享同一存储会互相覆盖 seq，这里单独开一份，保证断言读到的就是这条会话的记录。
{
  const budgetStore = new Map();
  const budgetHarness = makeHarness({ store: budgetStore });
  apply(budgetHarness.ctx, { llmFallback: false, audit: true, approvalMode: 'ask' });
  budgetHarness.setWindow(REGISTRY_NAMES);
  const agent = makeAgent('auto-budget', budgetHarness.windowRef);
  const msg = userMsg('你好', 'b');
  budgetHarness.emit('agent/created', { agent });
  budgetHarness.emit('agent/inbox/inserted', { agent, message: msg });
  await budgetHarness.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const denied = await budgetHarness.waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'b-1' }, () => ({ kind: 'allow' }));
  check('幻觉调用被拒', denied.kind, 'deny');

  const budgetRecords = [];
  for (let i = 0; i < 400; i += 1) {
    budgetRecords.length = 0;
    for (const line of budgetStore.values()) {
      try { budgetRecords.push(JSON.parse(line)); } catch { /* 忽略坏行 */ }
    }
    if (budgetRecords.some((r) => r.event === 'tool_call' && r.decision === 'deny')) break;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const denyRec = budgetRecords.filter((r) => r.event === 'tool_call' && r.decision === 'deny').at(-1);
  checkTrue('存在被拒调用的审计记录', Boolean(denyRec), Boolean(denyRec));
  check('被拒调用后剩余 calls 仍为 60', denyRec?.budget_remaining?.calls, 60);
  check('被拒调用后剩余 tokens 仍为 60000', denyRec?.budget_remaining?.tokens, 60000);
}

// ---- 断言 11：参数级校验在 pre-execute 生效（E2E 原先缺这一层，变异测试暴露）
{
  const paramHarness = makeHarness({ store: new Map() });
  apply(paramHarness.ctx, { llmFallback: false, audit: true, approvalMode: 'ask' });
  paramHarness.setWindow(REGISTRY_NAMES);
  const agent = makeAgent('auto-param', paramHarness.windowRef);
  const msg = userMsg('修复这个 bug 并写代码', 'pm');
  paramHarness.emit('agent/created', { agent });
  paramHarness.emit('agent/inbox/inserted', { agent, message: msg });
  await paramHarness.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);

  // 路径穿越：write 是可见工具，但危险参数必须在审批/预算之前被拒
  const traversal = await paramHarness.waterfall('tools/pre-execute', {
    name: 'write', agent, callId: 'pm-1', args: { path: '../../etc/passwd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  check('参数校验：路径穿越被拒', traversal.kind, 'deny');
  check('参数校验：路径穿越错误码', traversal.info?.code, 'PARAM_DENIED');

  // Unicode 同形字
  const lookalike = await paramHarness.waterfall('tools/pre-execute', {
    name: 'write', agent, callId: 'pm-2', args: { path: '．．／etc/passwd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  check('参数校验：Unicode 同形字被拒', lookalike.kind, 'deny');

  // 危险字段名
  const dangerousKey = await paramHarness.waterfall('tools/pre-execute', {
    name: 'write', agent, callId: 'pm-3', args: JSON.parse('{"__proto__":{"x":1},"path":"src/a.js"}'),
  }, () => ({ kind: 'allow' }));
  check('参数校验：危险字段名被拒', dangerousKey.kind, 'deny');

  // 正常参数必须放行（防止校验过严）
  const normal = await paramHarness.waterfall('tools/pre-execute', {
    name: 'write', agent, callId: 'pm-4', args: { path: 'src/a.js', content: 'ok' },
  }, () => ({ kind: 'allow' }));
  checkTrue('参数校验：正常参数放行', normal.kind !== 'deny', normal.kind);

  // enabled:false 时整体放行（配置项真的生效）
  const disabledHarness = makeHarness({ store: new Map() });
  apply(disabledHarness.ctx, { llmFallback: false, audit: false, approvalMode: 'ask', parameterGuard: { enabled: false } });
  disabledHarness.setWindow(REGISTRY_NAMES);
  const agent2 = makeAgent('auto-param-off', disabledHarness.windowRef);
  const msg2 = userMsg('修复这个 bug 并写代码', 'pm2');
  disabledHarness.emit('agent/created', { agent: agent2 });
  disabledHarness.emit('agent/inbox/inserted', { agent: agent2, message: msg2 });
  await disabledHarness.waterfall('agent/pre-step', { agent: agent2, messages: [msg2], turn: 1, step: 1 }, ENTER);
  const offResult = await disabledHarness.waterfall('tools/pre-execute', {
    name: 'write', agent: agent2, callId: 'pm-5', args: { path: '../../etc/passwd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  checkTrue('参数校验 enabled:false 时放行', offResult.kind !== 'deny', offResult.kind);
}

// ---- 断言 12：断言总数必须精确匹配（防止误删断言后仍显示 PASS）
// 变异测试发现：用 `>= 下限` 时删掉一条断言仍会通过（198→197 仍满足 >=197）。
// 改成精确相等：删任何一条都会失败，需要同步更新这里的数字（有意为之的摩擦）。
const EXPECTED_CHECK_TOTAL = 221;
{
  // +1 是这条断言自身
  const total = checks.length + 1;
  check(`断言总数（防误删）`, total, EXPECTED_CHECK_TOTAL);
}

// ---------------------------------------------------------------- 输出

const failed = checks.filter((c) => !c.pass);
const passed = checks.filter((c) => c.pass);

if (JSON_MODE) {
  console.log(JSON.stringify({
    evidenceLevel: 'in-process',
    total: checks.length,
    passed: passed.length,
    failed: failed.length,
    failures: failed,
  }, null, 2));
} else {
  console.log('=== dsh-tools-access E2E 自动化断言（e2e-auto.mjs）===');
  console.log('evidenceLevel: "in-process"（真实插件代码 + mock 宿主；不启动 DSH、不调模型、不写磁盘）');
  console.log('覆盖: docs/e2e-matrix.md §1–§4 的 15 格（5 场景 × 3 预设）+ 跨格不变量');
  console.log('');

  if (VERBOSE) {
    for (const { key, actual } of cellResults) {
      console.log(`[${key}] tags=${actual.intentTags.join(',')} allowed=${actual.allowedCount} visible=${actual.visibleInWindow.length} ` +
        `allow/ask/deny=${actual.allow}/${actual.ask}/${actual.deny} restrict=${actual.restrictTotal}`);
    }
    console.log('');
  }

  if (failed.length === 0) {
    console.log(`PASS  ${passed.length}/${checks.length} 项断言通过`);
  } else {
    console.log(`FAIL  ${failed.length}/${checks.length} 项断言失败`);
    console.log('');
    for (const f of failed) {
      console.log(`  ✗ ${f.name}`);
      console.log(`      期望: ${JSON.stringify(f.expected)}`);
      console.log(`      实际: ${JSON.stringify(f.actual)}`);
    }
  }
  console.log('');
  console.log('边界：本脚本证明"插件判定逻辑符合矩阵预期"，不证明"宿主已加载插件"或"模型会真的调用某工具"。');
  console.log('      实机 E2E 仍需 GUI 重载 + 真实模型调用，见 docs/e2e-matrix.md §6.2。');
}

process.exit(failed.length === 0 ? 0 : 1);
