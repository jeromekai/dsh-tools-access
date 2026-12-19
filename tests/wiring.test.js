import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import { dryRun } from '../lib/ops.js';

const TOOLS = ['read', 'glob', 'grep', 'bash', 'pwsh', 'write', 'edit', 'apply_patch', 'str_replace_editor', 'subagent', 'agent_teams', 'run_code', 'web_search', 'present'];

function userMsg(text, id = 'u1') {
  return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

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
  return predicate();
}

function makeHarness(services = {}) {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  let commandSpec = null;
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get(name) {
      if (name === 'commands') {
        return { register(spec) { commandSpec = spec; return () => { commandSpec = null; }; } };
      }
      return services[name];
    },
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
  const emit = (event, payload) => {
    for (const h of [...(handlers.get(event) ?? [])]) h(payload);
  };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  return { ctx, emit, waterfall, guards, effects, get commandSpec() { return commandSpec; } };
}

function makeAgent(id) {
  const filters = [];
  const injected = [];
  const agent = {
    id,
    status: 'idle',
    session: { id, header: { origin: 'primary' } },
    ctx: {
      tools: {
        getAll() { return TOOLS; },
        names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
        restrict(filter) {
          filters.push(filter);
          let done = false;
          return () => { done = true; };
        },
      },
      effect(fn) {
        const d = fn();
        return () => d?.();
      },
    },
    inject(message) { injected.push(message); },
  };
  agent.filters = filters;
  agent.injected = injected;
  return agent;
}

const ENTER = () => ({ kind: 'enter', messages: [] });

/** 跑一轮 pre-step，返回本轮 restrict 的 deny 集合与 status 快照。 */
async function runTurn(harness, agent, text, turn) {
  const msg = userMsg(text, `u${turn}`);
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn, step: 1 };
  await harness.waterfall('agent/pre-step', payload, ENTER);
  const deny = agent.filters.at(-1)?.deny ?? [];
  const spec = harness.commandSpec;
  const snapshot = spec ? JSON.parse(spec.handler({ agent, rawInput: 'status' }).text) : null;
  return { deny, snapshot };
}

test('④ 低置信度真实路径：不误授 general_task，不开放第三方工具（与 dryRun 同源）', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('low-1');
  harness.emit('agent/created', { agent });

  const long = '请帮我整理一下这段材料里的要点。'.repeat(20);
  const { deny, snapshot } = await runTurn(harness, agent, long, 1);

  assert.deepEqual(snapshot.intentTags, ['simple_qa'], '真实路径生效标签必须 fail-closed 回退');
  assert.ok(!snapshot.capabilitySet.includes('general_task'), '能力集不得含 general_task');
  assert.ok(deny.includes('agent_teams'), '扩展工具仍必须留在 deny 列表');
  for (const tool of ['write', 'edit', 'apply_patch', 'str_replace_editor']) {
    assert.ok(!deny.includes(tool), `${tool} 是默认放行的内置工具`);
  }

  // 干跑与真实路径必须一致
  const dry = dryRun({ llmFallback: false, audit: false }, long, { available: TOOLS });
  assert.deepEqual(dry.intentTags, snapshot.intentTags, '干跑与真实路径意图标签必须一致');
  const dryMap = new Map(dry.decisions.map((d) => [d.tool, d.action]));
  assert.equal(dryMap.get('agent_teams'), 'deny', '干跑扩展工具必须 deny');
  for (const tool of ['write', 'edit', 'apply_patch', 'str_replace_editor']) {
    assert.equal(dryMap.get(tool), 'allow', `干跑 ${tool} 默认放行`);
  }
});

test('④ 高置信度不受影响：coding 意图仍放行 write', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('high-1');
  harness.emit('agent/created', { agent });
  const { deny, snapshot } = await runTurn(harness, agent, '修复这个 bug 并写代码', 1);
  assert.ok(snapshot.intentTags.includes('coding'));
  assert.ok(!deny.includes('write'), 'coding 意图应放行 write');
});

test('⑧ 参数拒绝先于审批与预算，且 escape 不能绕过', async () => {
  const written = new Map();
  const harness = makeHarness({ storageDomain: makeMemoryStorage(written) });
  apply(harness.ctx, { llmFallback: false, approvalMode: 'ask', budget: { maxCalls: 100, maxTokens: 1000000, warnRatio: 0.9 } });
  const agent = makeAgent('param-1');
  harness.emit('agent/created', { agent });

  // 先让 coding 意图生效，使 write 进入可见集（write 无 requiresApproval，用 schedule_edit 验证审批顺序）
  await runTurn(harness, agent, '修复这个 bug 并写代码', 1);

  // 危险参数：即使工具可见、预算充足，也必须先被参数校验拒绝
  const denied = await harness.waterfall('tools/pre-execute', {
    name: 'write',
    agent,
    callId: 'p-1',
    args: { path: '../../etc/passwd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'PARAM_DENIED');

  // 审计只记录规则与字段名，不含参数原文
  const readEntries = () => [...written.values()].map((line) => JSON.parse(line));
  await waitFor(() => readEntries().some((e) => e.param_guard));
  const entry = readEntries().find((e) => e.param_guard);
  assert.equal(entry.param_guard.rule, 'path-traversal');
  assert.equal(entry.param_guard.field, 'path');
  assert.ok(!JSON.stringify(readEntries()).includes('etc/passwd'), '审计不得含参数原文');

  // 逃生口显式放行全部工具，也不能绕过参数校验
  const escapeHarness = makeHarness();
  apply(escapeHarness.ctx, { llmFallback: false, approvalMode: 'ask' });
  const escapeAgent = makeAgent('param-2');
  escapeHarness.emit('agent/created', { agent: escapeAgent });
  await runTurn(escapeHarness, escapeAgent, '全部工具', 1);
  const escaped = await escapeHarness.waterfall('tools/pre-execute', {
    name: 'write',
    agent: escapeAgent,
    callId: 'p-2',
    args: { path: '..%2f..%2fetc%2fpasswd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  assert.equal(escaped.kind, 'deny', 'escape 不得绕过参数校验');
  assert.equal(escaped.info.code, 'PARAM_DENIED');
});

test('⑧ 参数校验在预算之前：预算耗尽时仍报 PARAM_DENIED', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false, budget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 } });
  const agent = makeAgent('param-3');
  harness.emit('agent/created', { agent });
  await runTurn(harness, agent, '修复这个 bug 并写代码', 1);
  // 先耗掉预算
  await harness.waterfall('tools/pre-execute', { name: 'read', agent, callId: 'b-1' }, () => ({ kind: 'allow' }));
  const result = await harness.waterfall('tools/pre-execute', {
    name: 'write',
    agent,
    callId: 'b-2',
    args: { path: '../../etc/passwd', content: 'x' },
  }, () => ({ kind: 'allow' }));
  assert.equal(result.kind, 'deny');
  assert.equal(result.info.code, 'PARAM_DENIED', '参数校验必须先于预算判定');
});

test('⑨ 连续信号累积：首轮不升级，第二轮达标升级，pending_signals 落审计', async () => {
  const written = new Map();
  const harness = makeHarness({ storageDomain: makeMemoryStorage(written) });
  apply(harness.ctx, { llmFallback: false, approvalMode: 'ask', upgradeSignals: { threshold: 2, tags: ['multi_agent'] } });
  const agent = makeAgent('signal-1');
  harness.emit('agent/created', { agent });

  const first = await runTurn(harness, agent, '考虑一下多 Agent 方案', 1);
  assert.ok(!first.snapshot.capabilitySet.includes('multi_agent'), '首轮信号不足不得升级');
  assert.ok(first.deny.includes('agent_teams'), '首轮 agent_teams 仍在 deny');

  const readEntries = () => [...written.values()].map((line) => JSON.parse(line));
  await waitFor(() => readEntries().some((e) => e.event === 'intent' && e.pending_signals?.multi_agent === 1));
  const pendingEntry = readEntries().find((e) => e.event === 'intent' && e.pending_signals?.multi_agent === 1);
  assert.ok(pendingEntry, '首轮应写 pending_signals 审计');

  const second = await runTurn(harness, agent, '再看看多 Agent 方案', 2);
  assert.ok(second.snapshot.capabilitySet.includes('multi_agent'), '第二轮达到阈值应升级');
  assert.ok(!second.deny.includes('agent_teams'), '升级后 agent_teams 应可见');
});

test('⑨ 显式请求豁免阈值：首轮即升级', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, approvalMode: 'ask', upgradeSignals: { threshold: 3, tags: ['multi_agent'] } });
  const agent = makeAgent('signal-2');
  harness.emit('agent/created', { agent });
  const { snapshot, deny } = await runTurn(harness, agent, '用多个 Agent 并行处理这个任务', 1);
  assert.ok(snapshot.capabilitySet.includes('multi_agent'), '显式请求应绕过阈值');
  assert.ok(!deny.includes('agent_teams'));
});

test('⑨ 同轮只计一次：同一轮内多条消息不重复累积', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false, upgradeSignals: { threshold: 2, tags: ['multi_agent'] } });
  const agent = makeAgent('signal-3');
  harness.emit('agent/created', { agent });

  const m1 = userMsg('考虑一下多 Agent 方案', 's1');
  harness.emit('agent/inbox/inserted', { agent, message: m1 });
  const p1 = { agent, messages: [m1], turn: 1, step: 1 };
  await harness.waterfall('agent/pre-step', p1, ENTER);
  const p2 = { agent, messages: [], turn: 1, step: 2 };
  await harness.waterfall('agent/pre-step', p2, ENTER);
  const deny = agent.filters.at(-1)?.deny ?? [];
  assert.ok(deny.includes('agent_teams'), '同一轮两个 step 不得凑够阈值');
});

test('⑨ 信号中断清空计数：下一轮不继承上一轮的未达标信号', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false, upgradeSignals: { threshold: 3, tags: ['multi_agent'] } });
  const agent = makeAgent('signal-4');
  harness.emit('agent/created', { agent });
  await runTurn(harness, agent, '考虑一下多 Agent 方案', 1);
  await runTurn(harness, agent, '修复这个 bug', 2);
  const third = await runTurn(harness, agent, '再看看多 Agent 方案', 3);
  assert.ok(!third.snapshot.capabilitySet.includes('multi_agent'), '中断后计数应清零，不得累计到阈值');
});

test('⑩ 四档入口产生真实行为差异：api/cron 默认 deny 审批，cli/web 为 ask', () => {
  const modes = {};
  for (const entry of ['cli', 'web', 'api', 'cron']) {
    const dry = dryRun({ llmFallback: false, entry, scenarios: { automation: { capabilities: ['automation'] } } }, '用自动化定时任务测试', { available: ['schedule_edit'] });
    modes[entry] = dry.approvalMode;
    assert.ok(!dry.capabilitySet.includes('shell'), `${entry} 不得默认含 shell`);
  }
  assert.equal(modes.cli, 'ask');
  assert.equal(modes.web, 'ask');
  assert.equal(modes.api, 'deny');
  assert.equal(modes.cron, 'deny');
});

test('⑩ 入口档在真实路径生效：api 入口高风险工具直接 deny', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false, entry: 'api' });
  const agent = makeAgent('entry-api');
  harness.emit('agent/created', { agent });
  assert.deepEqual(agent.filters.at(-1).deny.length > 0, true);
  await runTurn(harness, agent, '用自动化定时任务测试', 1);
  const decision = await harness.waterfall('tools/pre-execute', { name: 'schedule_create', agent, callId: 'e-1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'deny', 'api 入口无交互用户，高风险工具必须 deny');
  assert.equal(decision.info.code, 'APPROVAL_DISABLED');
});

test('⑩ 显式 approvalMode 覆盖入口默认', () => {
  const dry = dryRun({ llmFallback: false, entry: 'cron', approvalMode: 'ask' }, '你好', { available: ['read'] });
  assert.equal(dry.approvalMode, 'ask', '显式配置优先于入口默认');
});

test('⑥ 跟进轮继承上一轮标签，且本轮显式否定仍生效', async () => {
  const harness = makeHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('follow-1');
  harness.emit('agent/created', { agent });

  const first = await runTurn(harness, agent, '修复这个 bug 并运行测试', 1);
  assert.ok(first.snapshot.capabilitySet.includes('coding'));

  const second = await runTurn(harness, agent, '把刚才的工具结果整理一下', 2);
  assert.ok(second.snapshot.capabilitySet.includes('coding'), '指代跟进应继承 coding');

  const third = await runTurn(harness, agent, '那个多 Agent 方案也做一下', 3);
  assert.ok(third.snapshot.capabilitySet.includes('coding'), '指代跟进不得丢失已有能力');
  assert.ok(!third.snapshot.capabilitySet.includes('multi_agent'), '模糊指代不得新增 multi_agent');
});
