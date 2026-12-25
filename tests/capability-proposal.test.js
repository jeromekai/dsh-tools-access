import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import {
  initialCapabilitySet,
  upgradeCapabilitySet,
  buildCapabilityProfiles,
  checkCapabilityGuard,
} from '../lib/capability.js';
import { computeTurnContext } from '../lib/context.js';
import { createProposal, evaluateProposal } from '../lib/proposal.js';
import { validateIntentRules, createRuleStats, recordRuleStats, summarizeRuleHealth } from '../lib/intent.js';
import { createRegistry } from '../lib/registry.js';
import { dryRun } from '../lib/ops.js';

const TOOLS = ['read', 'glob', 'grep', 'bash', 'pwsh', 'write', 'subagent', 'agent_teams', 'agent_teams_delete', 'run_code', 'web_search', 'present'];

function userMsg(text) {
  return { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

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
      getAll() { return TOOLS; },
      names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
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
  return { ctx, emit, waterfall, guards, effects };
}

function makeAgent(id, options = {}) {
  const filters = [];
  const injected = [];
  const agent = {
    id,
    status: options.status ?? 'idle',
    session: { id, header: { origin: options.origin ?? 'primary' } },
    ctx: {
      tools: {
        getAll() { return TOOLS; },
        names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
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

const ENTER = () => ({ kind: 'enter', messages: [] });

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

async function waitFor(predicate, attempts = 100) {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) return true;
    await Promise.resolve();
  }
  return false;
}

test('能力集：入口默认不含多 Agent，升级只增不减', () => {
  const initial = initialCapabilitySet('simple_qa');
  assert.deepEqual(initial, ['simple_qa']);
  assert.ok(!initial.includes('multi_agent'));

  const up = upgradeCapabilitySet(['coding'], ['multi_agent']);
  assert.equal(up.upgraded, true);
  assert.ok(up.capabilitySet.includes('coding'));
  assert.ok(up.capabilitySet.includes('multi_agent'));
  assert.deepEqual(up.added, ['multi_agent']);

  const again = upgradeCapabilitySet(up.capabilitySet, ['coding']);
  assert.equal(again.upgraded, false, '已授予能力不应重复触发升级');
  assert.deepEqual(again.capabilitySet, up.capabilitySet);
});

test('scenarios 兼容映射为 capability profile', () => {
  const profiles = buildCapabilityProfiles({
    coding: { budget: { maxCalls: 10 } },
    multi_agent: { capabilities: ['multi_agent', 'coding'] },
    default: { maxCalls: 1 },
  });
  assert.deepEqual(profiles.coding.capabilities, ['coding']);
  assert.deepEqual(profiles.multi_agent.capabilities, ['coding', 'multi_agent']);
  assert.deepEqual(profiles.default.capabilities, []);
});

test('统一上下文：可见工具为能力集、预算与策略的交集；upgrade=false 不扩权', () => {
  const registry = createRegistry();
  const simple = computeTurnContext({
    previousCapabilitySet: ['simple_qa'],
    tags: ['simple_qa'],
    registry,
    available: TOOLS,
    budget: { maxCalls: 10, maxTokens: 100000 },
  });
  assert.ok(!simple.allowedTools.includes('agent_teams'));
  assert.ok(simple.allowedTools.includes('read'));

  const deniedUpgrade = computeTurnContext({
    previousCapabilitySet: ['simple_qa'],
    tags: ['multi_agent'],
    registry,
    available: TOOLS,
    budget: { maxCalls: 10, maxTokens: 100000 },
    upgrade: false,
  });
  assert.deepEqual(deniedUpgrade.capabilitySet, ['simple_qa']);
  assert.equal(deniedUpgrade.capabilityGrant.upgraded, false);
  assert.ok(!deniedUpgrade.allowedTools.includes('agent_teams'));

  const upgraded = computeTurnContext({
    previousCapabilitySet: ['simple_qa'],
    tags: ['multi_agent'],
    registry,
    available: TOOLS,
    budget: { maxCalls: 10, maxTokens: 100000 },
  });
  assert.ok(upgraded.capabilitySet.includes('multi_agent'));
  assert.equal(upgraded.capabilityGrant.upgraded, true);
  assert.ok(upgraded.allowedTools.includes('agent_teams'));

  const noBudget = computeTurnContext({
    previousCapabilitySet: ['simple_qa'],
    tags: ['simple_qa'],
    registry,
    available: TOOLS,
    budget: { maxCalls: 0, maxTokens: 100000 },
  });
  assert.deepEqual(noBudget.allowedTools, [], '预算不允许时不可见');
});

test('proposal 评估：能力未授予 deny、高风险 ask、低风险 autoApprove 可控、预算超限可 ask/deny', () => {
  const low = createProposal({ tool: 'read', estimatedCost: 10, meta: { risk: 'low', cost: 'low', requiresApproval: false } });
  assert.equal(evaluateProposal(low, { capabilitySet: ['simple_qa'] }).action, 'ask');
  assert.equal(evaluateProposal(low, { capabilitySet: ['simple_qa'], config: { proposal: { autoApprove: true } } }).action, 'allow');
  assert.equal(evaluateProposal(low, { capabilitySet: ['simple_qa'], approvalMode: 'deny' }).action, 'deny');

  const high = createProposal({ tool: 'agent_teams', estimatedCost: 10, requestedCapability: 'multi_agent', meta: { risk: 'high', cost: 'high', requiresApproval: true } });
  assert.equal(evaluateProposal(high, { capabilitySet: ['simple_qa'] }).action, 'deny');
  const capabilityDenied = evaluateProposal(high, { capabilitySet: ['simple_qa'] });
  assert.equal(capabilityDenied.rule, 'proposal-capability-denied');
  assert.equal(evaluateProposal(high, { capabilitySet: ['multi_agent'], approvalMode: 'ask', config: { proposal: { autoApprove: true } } }).action, 'ask');
  assert.equal(evaluateProposal(high, { capabilitySet: ['multi_agent'], approvalMode: 'deny' }).rule, 'proposal-approval-disabled');

  const budgetDeny = evaluateProposal(high, {
    capabilitySet: ['multi_agent'],
    approvalMode: 'ask',
    quota: { maxCalls: 1, maxTokens: 100, usedCalls: 1, usedTokens: 0 },
  });
  assert.equal(budgetDeny.rule, 'proposal-budget-deny');
  const budgetAsk = evaluateProposal(high, {
    capabilitySet: ['multi_agent'],
    approvalMode: 'ask',
    onBudgetExceeded: 'ask',
    quota: { maxCalls: 0, maxTokens: 0, usedCalls: 0, usedTokens: 0 },
  });
  assert.equal(budgetAsk.rule, 'proposal-budget-ask');
});

test('规则健康度：schema 校验、兜底比例与长期未命中告警', () => {
  assert.equal(validateIntentRules().ok, true);
  const stats = createRuleStats();
  for (let i = 0; i < 6; i += 1) recordRuleStats(stats, { engine: 'llm', matched: ['coding'] });
  recordRuleStats(stats, { engine: 'rule', matched: ['coding'], userOverride: true });
  const health = summarizeRuleHealth(stats, { minTurns: 5, fallbackWarnRatio: 0.5, staleTurns: 4, tags: ['coding', 'multi_agent'] });
  assert.ok(health.warnings.some((w) => w.includes('兜底比例过高')));
  assert.ok(!health.warnings.some((w) => w.includes('coding')), '刚命中的规则不应告警');
  assert.ok(health.warnings.some((w) => w.includes('multi_agent') && w.includes('未命中')), '从未命中的规则也应告警');
  assert.equal(health.userOverride, 1);
  // 默认 tags 覆盖全部规则（含从未命中的规则）。
  const defaultTags = summarizeRuleHealth(stats, { minTurns: 5, fallbackWarnRatio: 0.5, staleTurns: 4 });
  assert.ok(defaultTags.warnings.some((w) => w.includes('multi_agent')));
});

test('场景 capabilities 映射：coding 场景额外授予 shell 能力', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    scenarios: { coding: { capabilities: ['coding', 'shell'] } },
  });
  const agent = makeAgent('sc1');
  emit('agent/created', { agent });
  const msg = userMsg('修复这个 bug 并写代码');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER);
  const allowed = await waterfall('tools/pre-execute', { name: 'pwsh', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(allowed.kind, 'allow', '场景显式 capability 应进入能力集');
});

test('fail-closed：读取意图输入失败时保留当前能力集，不放开重工具', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('fc1');
  emit('agent/created', { agent });
  const explicitCoding = userMsg('写代码修复 bug');
  emit('agent/inbox/inserted', { agent, message: explicitCoding });
  const first = { agent, messages: [explicitCoding], turn: 1, step: 1 };
  await waterfall('agent/pre-step', first, ENTER);
  assert.equal((await waterfall('tools/pre-execute', { name: 'write', agent, callId: 'w1' }, () => ({ kind: 'allow' }))).kind, 'allow');

  const broken = { role: 'user', get content() { throw new Error('意图输入损坏'); } };
  const second = { agent, messages: [broken], turn: 2, step: 1 };
  const decision = await waterfall('agent/pre-step', second, ENTER);
  assert.equal(decision.kind, 'enter');
  const teams = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 't1' }, () => ({ kind: 'allow' }));
  assert.equal(teams.kind, 'deny');
  assert.equal(teams.info.code, 'TOOL_NOT_ALLOWED');
  assert.ok(guards[0]({ name: 'agent_teams', agent }), '现有能力集不含 multi_agent，guard 仍拒绝');
  assert.equal((await waterfall('tools/pre-execute', { name: 'write', agent, callId: 'w2' }, () => ({ kind: 'allow' }))).kind, 'allow', '已授予能力未丢失');
});

test('预算闸：sessionBudget 跨轮生效，onBudgetExceeded=ask 转审批', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    budget: { maxCalls: 10, maxTokens: 100000 },
    sessionBudget: { maxCalls: 2, maxTokens: 100000 },
  });
  const agent = makeAgent('sb1');
  emit('agent/created', { agent });
  const nextAllow = () => ({ kind: 'allow' });
  for (let turn = 1; turn <= 2; turn += 1) {
    const msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    const payload = { agent, messages: [msg], turn, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER);
    if (turn === 1) {
      assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r1' }, nextAllow)).kind, 'allow');
      assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r2' }, nextAllow)).kind, 'allow');
    } else {
      const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r3' }, nextAllow);
      assert.equal(denied.kind, 'deny');
      assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT', '会话预算耗尽后返回结构化硬限错误');
      assert.ok(agent.filters.at(-1).deny.includes('read'));
    }
  }

  const { ctx: ctx2, emit: emit2, waterfall: wf2 } = makeHarness();
  apply(ctx2, {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    budget: { maxCalls: 1, maxTokens: 100000 },
    onBudgetExceeded: 'ask',
  });
  const agent2 = makeAgent('sb2');
  emit2('agent/created', { agent: agent2 });
  const msg2 = userMsg('你好');
  emit2('agent/inbox/inserted', { agent: agent2, message: msg2 });
  const payload2 = { agent: agent2, messages: [msg2], turn: 1, step: 1 };
  await wf2('agent/pre-step', payload2, ENTER);
  assert.equal((await wf2('tools/pre-execute', { name: 'read', agent: agent2, callId: 'a1' }, nextAllow)).kind, 'allow');
  const ask = await wf2('tools/pre-execute', { name: 'read', agent: agent2, callId: 'a2' }, nextAllow);
  assert.equal(ask.kind, 'ask');
  assert.match(ask.reason, /预算/);
});

test('根会话能力不自动继承给子 Agent', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  const parent = makeAgent('p1');
  emit('agent/created', { agent: parent });
  const pmsg = userMsg('帮我并行开多个 agent 团队分析这个项目');
  emit('agent/inbox/inserted', { agent: parent, message: pmsg });
  const ppayload = { agent: parent, messages: [pmsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', ppayload, ENTER);
  assert.ok(guards[0]({ name: 'agent_teams', agent: parent }) === undefined);

  const child = makeAgent('c1', { origin: 'subagent' });
  emit('agent/created', { agent: child });
  const cmsg = { id: 'cm1', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '你好' }] };
  emit('agent/inbox/inserted', { agent: child, message: cmsg });
  const cpayload = { agent: child, messages: [cmsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', cpayload, ENTER);
  assert.ok(guards[0]({ name: 'agent_teams', agent: child }), '子 Agent 默认不继承父的高风险能力');
});

test('审计：记录 capability_grant / proposal 且不含工具参数原文', async () => {
  const written = new Map();
  const harness = makeHarness({ storageDomain: makeMemoryStorage(written) });
  apply(harness.ctx, { llmFallback: false, approvalMode: 'ask' });
  const agent = makeAgent('au1');
  harness.emit('agent/created', { agent });
  const msg = userMsg('帮我并行开多个 agent 团队分析这个项目');
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await harness.waterfall('agent/pre-step', payload, ENTER);
  await harness.waterfall('tools/pre-execute', {
    name: 'agent_teams',
    agent,
    callId: 'call-au-1',
    args: { secretParam: 'SHOULD_NOT_APPEAR' },
    input: 'SHOULD_NOT_APPEAR',
  }, () => ({ kind: 'allow' }));
  const readEntries = () => [...written.values()].map((line) => JSON.parse(line));
  await waitFor(() => readEntries().some((e) => e.event === 'proposal'));
  const entries = readEntries();
  const grant = entries.find((e) => e.event === 'capability_grant');
  assert.ok(grant, '应记录能力升级审计');
  assert.ok(grant.capability_grant.added.includes('multi_agent'));
  const proposal = entries.find((e) => e.event === 'proposal');
  assert.ok(proposal, '应记录 proposal 审计');
  assert.equal(proposal.proposal.tool, 'agent_teams');
  assert.equal(proposal.proposal.requestedCapability, 'multi_agent');
  assert.ok(!JSON.stringify(entries).includes('SHOULD_NOT_APPEAR'), '审计不得记录工具参数原文');
});

test('dryRun 输出 capabilitySet 并与能力集升级后的真实结果一致', async () => {
  const config = { llmFallback: false, audit: false, approvalMode: 'ask' };
  const drySimple = dryRun(config, '你好', { available: TOOLS });
  assert.ok(!drySimple.capabilitySet.includes('multi_agent'));
  const mapSimple = Object.fromEntries(drySimple.decisions.map((d) => [d.tool, d.action]));
  assert.equal(mapSimple.agent_teams, 'deny');

  const dryMulti = dryRun(config, '帮我并行开多个 agent 团队分析这个项目', { available: TOOLS });
  assert.ok(dryMulti.capabilitySet.includes('multi_agent'));
  const mapMulti = Object.fromEntries(dryMulti.decisions.map((d) => [d.tool, d.action]));
  assert.equal(mapMulti.agent_teams, 'ask');

  const harness = makeHarness();
  apply(harness.ctx, config);
  const agent = makeAgent('dr1');
  harness.emit('agent/created', { agent });
  const msg = userMsg('帮我并行开多个 agent 团队分析这个项目');
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await harness.waterfall('agent/pre-step', payload, ENTER);
  for (const name of TOOLS) {
    const decision = await harness.waterfall('tools/pre-execute', { name, agent, callId: `c-${name}` }, () => ({ kind: 'allow' }));
    assert.equal(decision.kind, mapMulti[name], name);
  }
});

test('checkCapabilityGuard：人为不一致输入下 enforce 拒绝、warn 告警放行', () => {
  const allowedWithUngranted = ['read', 'agent_teams'];
  const simpleCaps = ['simple_qa'];

  const enforce = checkCapabilityGuard(allowedWithUngranted, simpleCaps, 'enforce');
  assert.equal(enforce.ok, false);
  assert.equal(enforce.decision, 'deny');
  assert.equal(enforce.violations.length, 1);
  assert.equal(enforce.violations[0].tool, 'agent_teams');
  assert.ok(enforce.reason.includes('multi_agent'));

  const warn = checkCapabilityGuard(allowedWithUngranted, simpleCaps, 'warn');
  assert.equal(warn.ok, true);
  assert.equal(warn.decision, 'warn');
  assert.equal(warn.violations.length, 1);

  const consistent = checkCapabilityGuard(['read', 'glob'], simpleCaps, 'enforce');
  assert.equal(consistent.ok, true);
  assert.equal(consistent.decision, 'allow');
  assert.deepEqual(consistent.violations, []);

  const granted = checkCapabilityGuard(['agent_teams'], ['simple_qa', 'multi_agent'], 'enforce');
  assert.equal(granted.ok, true);

  const customRegistry = createRegistry({ read: { requiresIntent: ['coding'] } });
  const custom = checkCapabilityGuard(['read'], simpleCaps, 'enforce', customRegistry);
  assert.equal(custom.ok, false);
  assert.equal(custom.violations[0].tool, 'read');
});

test('契约：受信任来源默认放行；非基线能力按轮次单向升级且会话隔离', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  const agent = makeAgent('sess-a');
  emit('agent/created', { agent });
  assert.equal(agent.filters.length, 1, '创建会话时初始 restrict 一次');

  const runTurn = async (text, turn) => {
    const msg = userMsg(text);
    emit('agent/inbox/inserted', { agent, message: msg });
    return waterfall('agent/pre-step', { agent, messages: [msg], turn, step: 1 }, ENTER);
  };
  const preExecute = (name, callId) => waterfall('tools/pre-execute', { name, agent, callId }, () => ({ kind: 'allow' }));

  await runTurn('你好', 1);
  assert.equal((await preExecute('write', 'c1')).kind, 'allow', '内置 write 无需 coding 意图');
  assert.equal((await preExecute('agent_teams', 'c0')).kind, 'deny', '未命中多 Agent 意图的扩展仍被拦截');
  assert.equal(agent.filters.length, 1, '简单问答不重复 restrict');

  await runTurn('帮我并行开多个 agent 团队分析这个项目', 2);
  assert.equal((await preExecute('write', 'c2')).kind, 'allow');
  assert.equal((await preExecute('pwsh', 'c3')).kind, 'allow');
  assert.equal((await preExecute('agent_teams', 'c3b')).kind, 'ask', '扩展工具获准后仍需审批');
  assert.equal(agent.filters.length, 2, '能力升级只增加一次 restrict');

  await runTurn('你好', 3);
  assert.equal((await preExecute('write', 'c4')).kind, 'allow', '后续简单对话不得降级既有能力');
  assert.equal(agent.filters.length, 2, '可见集未变不重复 restrict');

  await runTurn('继续', 4);
  assert.equal((await preExecute('write', 'c5')).kind, 'allow', 'follow-up 继承既有能力');
  assert.equal(agent.filters.length, 2, 'follow-up 不重复 restrict');
  assert.equal((await preExecute('agent_teams', 'c6')).kind, 'ask', '已获准的扩展能力不因后续简单对话降级');

  const other = makeAgent('sess-b');
  emit('agent/created', { agent: other });
  const otherMsg = userMsg('你好');
  emit('agent/inbox/inserted', { agent: other, message: otherMsg });
  await waterfall('agent/pre-step', { agent: other, messages: [otherMsg], turn: 1, step: 1 }, ENTER);
  assert.equal((await waterfall('tools/pre-execute', { name: 'write', agent: other, callId: 'o1' }, () => ({ kind: 'allow' }))).kind, 'allow', '默认放行对所有会话一致');
  assert.equal((await waterfall('tools/pre-execute', { name: 'agent_teams', agent: other, callId: 'o2' }, () => ({ kind: 'allow' }))).kind, 'deny', '会话间能力集隔离');
  assert.equal(other.filters.length, 1);
});

test('契约：统一上下文对象与各层判断同源（context/dryRun/pre-execute/guard/restrict）', async () => {
  const config = { llmFallback: false, audit: false, approvalMode: 'ask' };
  const text = '帮我并行开多个 agent 团队分析这个项目';
  const dry = dryRun(config, text, { available: TOOLS });
  const registry = createRegistry();
  const context = computeTurnContext({
    previousCapabilitySet: ['simple_qa'],
    tags: dry.intentTags,
    registry,
    available: TOOLS,
    budget: { maxCalls: 60, maxTokens: 60000 },
    approvalMode: 'ask',
    messages: text,
  });
  for (const key of ['capabilitySet', 'intentTags', 'allowedTools', 'visibleReasons', 'budget', 'approvalMode', 'proposal', 'capabilityGrant', 'escape']) {
    assert.ok(key in context, `统一上下文缺少字段 ${key}`);
  }
  assert.deepEqual(context.capabilitySet, dry.capabilitySet);
  const expectedAllowed = TOOLS.filter((name) => context.visibleReasons[name]?.allowed).filter((name, i, arr) => arr.indexOf(name) === i);
  assert.deepEqual([...context.allowedTools].sort(), expectedAllowed.sort());

  const harness = makeHarness();
  apply(harness.ctx, config);
  const agent = makeAgent('ctx-a');
  harness.emit('agent/created', { agent });
  const msg = userMsg(text);
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  await harness.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const dryMap = Object.fromEntries(dry.decisions.map((d) => [d.tool, d.action]));
  for (const name of TOOLS) {
    const decision = await harness.waterfall('tools/pre-execute', { name, agent, callId: `x-${name}` }, () => ({ kind: 'allow' }));
    assert.equal(decision.kind, dryMap[name], `pre-execute 与 dryRun 不一致：${name}`);
    const guardDecision = harness.guards[0]({ name, agent });
    if (decision.kind === 'deny') assert.ok(guardDecision, `guard 应拒绝 ${name}`);
    else assert.equal(guardDecision, undefined, `guard 不应拒绝 ${name}`);
  }
  const denySet = harness.guards.length > 0 ? (agent.filters.at(-1)?.deny ?? []) : [];
  for (const name of context.allowedTools) {
    if (name !== 'run_code') assert.ok(!denySet.includes(name), `restrict 不应隐藏已允许工具 ${name}`);
  }
});

test('契约：proposal 决策不替代 guard，未授予能力仍被拒绝', async () => {
  const low = createProposal({ tool: 'read', estimatedCost: 10, meta: { risk: 'low', cost: 'low', requiresApproval: false } });
  assert.equal(evaluateProposal(low, { capabilitySet: ['simple_qa'], config: { proposal: { autoApprove: true } } }).action, 'allow');

  const high = createProposal({
    tool: 'agent_teams',
    estimatedCost: 10,
    requestedCapability: 'multi_agent',
    meta: { risk: 'high', cost: 'high', requiresApproval: true },
  });
  assert.equal(evaluateProposal(high, { capabilitySet: ['simple_qa'], config: { proposal: { autoApprove: true } } }).action, 'deny');
  assert.equal(evaluateProposal(high, { capabilitySet: ['multi_agent'], approvalMode: 'ask', config: { proposal: { autoApprove: true } } }).action, 'ask');
  const guard = checkCapabilityGuard(['read', 'agent_teams'], ['simple_qa'], 'enforce');
  assert.equal(guard.ok, false);

  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    proposal: { autoApprove: true },
  });
  const agent = makeAgent('prop-guard');
  emit('agent/created', { agent });
  const simple = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: simple });
  await waterfall('agent/pre-step', { agent, messages: [simple], turn: 1, step: 1 }, ENTER);
  const denied = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'pg1' }, () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'TOOL_NOT_ALLOWED');
  assert.ok(guards[0]({ name: 'agent_teams', agent }), 'proposal 自动批不得绕过 guard');

  const multi = userMsg('帮我并行开多个 agent 团队分析这个项目');
  emit('agent/inbox/inserted', { agent, message: multi });
  await waterfall('agent/pre-step', { agent, messages: [multi], turn: 2, step: 1 }, ENTER);
  const asked = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'pg2' }, () => ({ kind: 'allow' }));
  assert.equal(asked.kind, 'ask', '高风险工具即使能力已授予仍走审批');
  assert.equal(guards[0]({ name: 'agent_teams', agent }), undefined, '已授予且允许时 guard 放行');
});

test('批1：parallel 能力下 agent_teams 的 proposal 不应被误拒', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  const agent = makeAgent('par1');
  emit('agent/created', { agent });
  const msg = userMsg('请并行处理这个任务');
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const decision = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'par-c1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'ask', 'parallel 已授予时应进入审批而不是被 proposal 能力检查误拒');
});

test('批1：LLM 兜底标签不计入规则命中统计', () => {
  const stats = createRuleStats();
  recordRuleStats(stats, { engine: 'llm', matched: ['coding'] });
  assert.deepEqual(stats.hits, {});
  assert.equal(stats.fallback, 1);
});

test('批2：LLM 超预算时不升级能力且不回显扩展标签', async () => {
  const written = new Map();
  const llm = {
    async *stream() {
      yield { type: 'text-delta', text: '["multi_agent"]' };
      yield { type: 'usage', usage: { totalTokens: 20000 } };
    },
  };
  const { ctx, emit, waterfall } = makeHarness({ llm, storageDomain: makeMemoryStorage(written) });
  apply(ctx, {
    llmFallback: true,
    llmMinLength: 10,
    audit: true,
    approvalMode: 'ask',
    budget: { maxCalls: 10, maxTokens: 10000, warnRatio: 0.8 },
  });
  const agent = makeAgent('llm-budget');
  emit('agent/created', { agent });
  const text = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
  const msg = userMsg(text);
  emit('agent/inbox/inserted', { agent, message: msg });
  const decision = await waterfall('agent/pre-step', {
    agent,
    messages: [msg],
    turn: 1,
    step: 1,
    modelSelection: { provider: 'p', model: 'm' },
  }, ENTER);
  assert.equal(decision.kind, 'reject');
  const teams = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'llm-c1' }, () => ({ kind: 'allow' }));
  assert.equal(teams.kind, 'deny', '超预算的 LLM 标签不得升级 capabilitySet');
  await waitFor(() => written.size > 0);
  const entries = [...written.values()].map((line) => JSON.parse(line));
  const grant = entries.find((e) => e.event === 'capability_grant' && e.capability_grant?.added?.includes('multi_agent'));
  assert.equal(grant, undefined, '超预算时不得记录能力升级事件');
});

test('批2：LLM 兜底 token 计入 sessionBudget', async () => {
  const llm = {
    async *stream() {
      yield { type: 'text-delta', text: '["simple_qa"]' };
      yield { type: 'usage', usage: { totalTokens: 20000 } };
    },
  };
  const { ctx, emit, waterfall } = makeHarness({ llm });
  apply(ctx, {
    llmFallback: true,
    llmMinLength: 10,
    audit: false,
    approvalMode: 'ask',
    policy: { allowTools: ['read'] },
    budget: { maxCalls: 10, maxTokens: 100000, warnRatio: 0.8 },
    sessionBudget: { maxCalls: 10, maxTokens: 15000, warnRatio: 0.8 },
  });
  const agent = makeAgent('llm-session');
  emit('agent/created', { agent });
  const text = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
  const msg = userMsg(text);
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', {
    agent,
    messages: [msg],
    turn: 1,
    step: 1,
    modelSelection: { provider: 'p', model: 'm' },
  }, ENTER);
  const read = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'llm-s1' }, () => ({ kind: 'allow' }));
  assert.equal(read.kind, 'deny');
  assert.equal(read.info.code, 'BUDGET_HARD_LIMIT', '会话预算已耗尽，LLM 消耗必须先计入并返回硬限错误');
});

test('批2：预算 ask 被审批拒绝后回滚预留配额', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    onBudgetExceeded: 'ask',
    policy: { allowTools: ['read', 'ask_user_question'] },
    budget: { maxCalls: 10, maxTokens: 1000, warnRatio: 0.8 },
  });
  const agent = makeAgent('reserve-1');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const nextAllow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r1' }, nextAllow)).kind, 'allow');
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r2' }, nextAllow)).kind, 'allow');
  const ask = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'r3' }, nextAllow);
  assert.equal(ask.kind, 'ask');
  // 形状对齐已安装内核 prepare：denial.info 展开到 result.error.info，不是会话日志里的扁平 error。
  emit('tools/result', { name: 'read', agent, callId: 'r3' }, {
    isError: true,
    error: { message: 'the user rejected tool "read"', info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } },
    content: [],
  });
  const after = await waterfall('tools/pre-execute', { name: 'ask_user_question', agent, callId: 'q1' }, nextAllow);
  assert.equal(after.kind, 'allow', '审批拒绝后应回滚 400 token 预留，200 token 的调用才可继续');
});

test('批2：新轮会话预算耗尽时 restrict 隐藏工具', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    policy: { defaultAction: 'allow' },
    budget: { maxCalls: 10, maxTokens: 100000, warnRatio: 0.8 },
    sessionBudget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 },
  });
  const agent = makeAgent('session-budget-visible');
  emit('agent/created', { agent });
  const msg1 = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg1 });
  await waterfall('agent/pre-step', { agent, messages: [msg1], turn: 1, step: 1 }, ENTER);
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 's1' }, () => ({ kind: 'allow' }))).kind, 'allow');
  const msg2 = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg2 });
  await waterfall('agent/pre-step', { agent, messages: [msg2], turn: 2, step: 1 }, ENTER);
  assert.ok(agent.filters.at(-1).deny.includes('read'), '会话预算耗尽后 read 应从可见集隐藏');
});

test('批3：配置放行不能绕过能力校验，逃生口仍可跳过能力校验', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    policy: { allowTools: ['agent_teams'] },
  });
  const agent = makeAgent('acl-config');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const denied = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'acl-c1' }, () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'TOOL_NOT_ALLOWED');
  assert.ok(guards[0]({ name: 'agent_teams', agent }), '配置放行仍应受 capabilitySet 约束');

  const escapeMsg = userMsg('强制启用 agent_teams');
  emit('agent/inbox/inserted', { agent, message: escapeMsg });
  await waterfall('agent/pre-step', { agent, messages: [escapeMsg], turn: 2, step: 1 }, ENTER);
  const escaped = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'acl-c2' }, () => ({ kind: 'allow' }));
  assert.equal(escaped.kind, 'ask', '逃生口跳过能力校验后仍进入宿主审批');
});

test('批3：无 Agent/无状态 fallback 必须 fail-closed，不得绕过预算', async () => {
  const { ctx, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, policy: { allowTools: ['read'] } });
  const decision = await waterfall('tools/pre-execute', { name: 'read', callId: 'no-agent-1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'deny');
  assert.ok(guards[0]({ name: 'read', callId: 'no-agent-1' }), 'guard fallback 也应按 fail-closed 拒绝');
});

test('批3：restrict 注册失败后清空 allowedTools，执行层 fail-closed', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, policy: { allowTools: ['read'] } });
  const agent = makeAgent('restrict-fail');
  agent.ctx.tools.restrict = () => { throw new Error('restrict unavailable'); };
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const decision = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'rf-1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'deny');
});

test('批3：注册 tools-access status 运维入口并输出状态快照', async () => {
  let registered = null;
  const commands = {
    register(definition) {
      registered = definition;
      return () => { registered = null; };
    },
  };
  const { ctx, emit, waterfall } = makeHarness({ commands });
  apply(ctx, { llmFallback: false, audit: false });
  assert.ok(registered, '插件应注册运维状态命令');
  assert.equal(registered.name, 'tools-access');
  const agent = makeAgent('status-1');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  await waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1 }, ENTER);
  const result = await registered.handler({ agent, rawInput: 'status', attachments: [], signal: new AbortController().signal });
  assert.equal(result.kind, 'success');
  const snapshot = JSON.parse(result.text);
  assert.ok(Array.isArray(snapshot.capabilitySet));
  assert.ok(snapshot.capabilitySet.includes('simple_qa'));
  assert.ok(snapshot.budget && typeof snapshot.budget.remainingCalls === 'number');
});

test('批3：高风险工具（非 requiresApproval）也进入 proposal，PTC 入口 run_code 保持豁免', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  const agent = makeAgent('proposal-high');
  emit('agent/created', { agent });
  const multi = userMsg('帮我并行开多个 agent 团队分析这个项目');
  emit('agent/inbox/inserted', { agent, message: multi });
  await waterfall('agent/pre-step', { agent, messages: [multi], turn: 1, step: 1 }, ENTER);
  const del = await waterfall('tools/pre-execute', { name: 'agent_teams_delete', agent, callId: 'del-1' }, () => ({ kind: 'allow' }));
  assert.equal(del.kind, 'ask', 'risk=high 的工具也应生成 proposal 并走审批');

  const coding = userMsg('修复 bug 并运行测试');
  emit('agent/inbox/inserted', { agent, message: coding });
  await waterfall('agent/pre-step', { agent, messages: [coding], turn: 2, step: 1 }, ENTER);
  const runCode = await waterfall('tools/pre-execute', { name: 'run_code', agent, callId: 'rc-1' }, () => ({ kind: 'allow' }));
  assert.equal(runCode.kind, 'allow', 'PTC 入口 run_code 不应被 proposal 阻断');
});

test('契约：LLM 意图兜底异常时 fail-closed，不扩权且保留已有能力', async () => {
  const llm = {
    async *stream() {
      throw new Error('llm stream down');
    },
  };
  const { ctx, emit, waterfall } = makeHarness({ llm });
  apply(ctx, { llmFallback: true, audit: false, approvalMode: 'ask', llmMinLength: 10 });
  const agent = makeAgent('fc-llm');
  emit('agent/created', { agent });

  const coding = userMsg('修复 bug 并运行测试');
  emit('agent/inbox/inserted', { agent, message: coding });
  await waterfall('agent/pre-step', { agent, messages: [coding], turn: 1, step: 1 }, ENTER);
  assert.equal((await waterfall('tools/pre-execute', { name: 'write', agent, callId: 'w1' }, () => ({ kind: 'allow' }))).kind, 'allow');

  const generic = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
  const msg2 = userMsg(generic);
  emit('agent/inbox/inserted', { agent, message: msg2 });
  const decision = await waterfall('agent/pre-step', {
    agent,
    messages: [msg2],
    turn: 2,
    step: 1,
    modelSelection: { provider: 'p', model: 'm' },
  }, ENTER);
  assert.equal(decision.kind, 'enter');
  assert.equal((await waterfall('tools/pre-execute', { name: 'write', agent, callId: 'w2' }, () => ({ kind: 'allow' }))).kind, 'allow', '兜底异常不得丢失已有能力');
  assert.equal((await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 't2' }, () => ({ kind: 'allow' }))).kind, 'deny', '兜底异常不得扩展能力');
});
