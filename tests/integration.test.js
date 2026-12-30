import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import { dryRun } from '../lib/ops.js';
import { openLedger, bucketKeyFor } from '../lib/ledger.js';

const TOOLS = ['read', 'glob', 'grep', 'bash', 'pwsh', 'write', 'subagent', 'agent_teams', 'run_code', 'web_search', 'present'];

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
  const emit = (event, ...payloads) => {
    for (const h of handlers.get(event) ?? []) h(...payloads);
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
  const released = [];
  const injected = [];
  const agentEffects = [];
  const tools = options.tools ?? TOOLS;
  const agent = {
    id,
    status: options.status ?? 'idle',
    session: { id, header: { origin: options.origin ?? 'primary' } },
    ctx: {
      tools: {
        getAll() { return tools; },
        restrict(filter) {
          filters.push(filter);
          let done = false;
          return () => {
            if (done) return;
            done = true;
            released.push(filter);
          };
        },
      },
      effect(fn) {
        const d = fn();
        agentEffects.push(d);
        return () => d?.();
      },
    },
    inject(message) { injected.push(message); },
  };
  agent.filters = filters;
  agent.released = released;
  agent.injected = injected;
  agent.agentEffects = agentEffects;
  return agent;
}

function makeSyncRestrictHarness(toolNames = TOOLS) {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get() { return undefined; },
    tools: {
      guard(fn) {
        guards.push(fn);
        return () => {
          const i = guards.indexOf(fn);
          if (i >= 0) guards.splice(i, 1);
        };
      },
      names() { return { known: new Set(toolNames), restrictable: new Set(toolNames) }; },
      getAll() { return toolNames; },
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
  return { ctx, emit, waterfall, guards, effects };
}

/** 模拟真实 DSH：restrict 注册/释放都会同步触发 tools/change，getAll 会受 restriction 裁剪。 */
function makeSyncRestrictingAgent(id, harness, toolNames = TOOLS) {
  const filters = [];
  const released = [];
  const activeLayers = [];
  const injected = [];
  const agentEffects = [];
  const toolsApi = {
    names() { return { known: new Set(toolNames), restrictable: new Set(toolNames) }; },
    getAll() {
      const denied = new Set();
      for (const layer of activeLayers) for (const n of layer.deny) denied.add(n);
      return toolNames.filter((n) => !denied.has(n));
    },
    restrict(filter) {
      filters.push(filter);
      const layer = { deny: [...filter.deny] };
      activeLayers.push(layer);
      harness.emit('tools/change');
      let done = false;
      return () => {
        if (done) return;
        done = true;
        released.push(filter);
        const i = activeLayers.indexOf(layer);
        if (i >= 0) activeLayers.splice(i, 1);
        harness.emit('tools/change');
      };
    },
  };
  const agent = {
    id,
    status: 'idle',
    session: { id, header: { origin: 'primary' } },
    ctx: {
      tools: toolsApi,
      effect(fn) {
        const d = fn();
        agentEffects.push(d);
        return () => d?.();
      },
    },
    inject(message) { injected.push(message); },
  };
  agent.filters = filters;
  agent.released = released;
  agent.activeLayers = activeLayers;
  agent.injected = injected;
  agent.agentEffects = agentEffects;
  return agent;
}

const ENTER = (payload) => () => ({ kind: 'enter', messages: payload.messages ?? [] });

test('个人规则从真实用户消息进入门禁、审计与看板，结果按调用配对', async () => {
  let route;
  const { ctx, emit, waterfall, effects } = makeHarness({
    webServer: { register(value) { route = value; return () => {}; } },
  });
  const phrase = '星桥脉络';
  const config = { llmFallback: false, personalRules: [{ phrase, tag: 'research' }] };
  apply(ctx, config);
  emit('ready');
  const agent = makeAgent('personal-test');
  try {
    emit('agent/created', { agent });
    const message = userMsg(phrase);
    emit('agent/inbox/inserted', { agent, message });
    const payload = { agent, messages: [message], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    const exec = { name: 'read', agent, callId: 'personal-1', args: { path: 'private-path' } };
    assert.equal((await waterfall('tools/pre-execute', exec, () => ({ kind: 'allow' }))).kind, 'allow');
    emit('tools/result', exec, { isError: false });
    let data;
    await route.handler({ method: 'GET', url: '/api/tools-access/overview' }, {
      setHeader() {}, end(body) { data = JSON.parse(body.toString()).data; },
    });
    assert.deepEqual(data.sessions[0].intentTags, dryRun(config, phrase).intentTags);
    assert.deepEqual(data.sessions[0].intentTags, ['research']);
    const call = data.audit.find((row) => row.event === 'tool_call');
    assert.equal(call.personal_match, true);
    assert.equal(call.visible, true);
    assert.equal(call.parameter_check, 'passed');
    assert.equal(call.outcome, 'success');
    assert.equal(data.sessions[0].health.score, 100);
    assert.doesNotMatch(JSON.stringify(data), /private-path/);
  } finally {
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  }
});

test('简单问答：裁剪且 guard/预执行拒绝幻觉调用', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('s1');
  emit('agent/created', { agent });
  assert.ok(agent.filters.length >= 1);
  const initialDeny = agent.filters.at(-1).deny;
  assert.ok(initialDeny.includes('agent_teams'));
  assert.ok(!initialDeny.includes('run_code'), 'restrict 不能包含保留入口 run_code');

  const msg = userMsg('你好，今天天气怎么样？');
  emit('agent/inbox/inserted', { agent, message: msg });
  const before = agent.filters.length;
  const payload = { agent, messages: [msg], turn: 1, step: 1, modelSelection: { provider: 'p', model: 'm' } };
  const decision = await waterfall('agent/pre-step', payload, ENTER(payload));
  assert.equal(decision.kind, 'enter');
  assert.equal(agent.filters.length, before, '白名单集合未变化时不应重复 restrict');

  const denied = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'TOOL_NOT_ALLOWED');
  const allowed = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c2' }, () => ({ kind: 'allow' }));
  assert.equal(allowed.kind, 'allow');

  const guard = guards[0];
  assert.ok(guard({ name: 'agent_teams', agent }));
  assert.equal(guard({ name: 'read', agent }), undefined);
});

test('明确多 Agent：进入白名单、需审批、guard 放行', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  const agent = makeAgent('s2');
  emit('agent/created', { agent });
  const text = '帮我并行开多个 agent 团队分析这个项目';
  const msg = userMsg(text);
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1, modelSelection: { provider: 'p', model: 'm' } };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const deny = agent.filters.at(-1)?.deny ?? [];
  assert.ok(!deny.includes('agent_teams'));
  const ask = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(ask.kind, 'ask');
  const guard = guards[0];
  assert.equal(guard({ name: 'agent_teams', agent }), undefined);
  assert.equal(guard({ name: 'bash', agent }), undefined, '内置 bash 属于默认放行来源');
  assert.ok(guard({ name: 'cua', agent }), '未获准的第三方插件仍被 guard 拦截');
});

test('关闭审计后运行监控仍随真实审批、guard、结果和会话销毁更新', async () => {
  let route;
  const { ctx, emit, waterfall, guards, effects } = makeHarness({
    webServer: { register(value) { route = value; return () => {}; } },
  });
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'ask' });
  emit('ready');
  const inspect = async () => {
    let result;
    await route.handler({ method: 'GET', url: '/api/tools-access/monitor' }, {
      setHeader() {}, end(body) { result = JSON.parse(body.toString()).data; },
    });
    return result;
  };
  const agent = makeAgent('monitor-session');
  try {
    assert.equal(route.auth, 'required');
    emit('agent/created', { agent });
    const message = userMsg('帮我并行开多个 agent 团队分析这个项目');
    emit('agent/inbox/inserted', { agent, message });
    const payload = { agent, messages: [message], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    const exec = { name: 'agent_teams', agent, callId: 'mon-1' };
    assert.equal((await waterfall('tools/pre-execute', exec, () => ({ kind: 'allow' }))).kind, 'ask');
    assert.equal((await inspect()).approval, 1);
    assert.equal(guards[0](exec), undefined);
    assert.equal((await inspect()).running, 1);
    emit('tools/result', exec, { isError: false });
    assert.equal((await inspect()).recent[0].status, 'success');
    emit('agent/disposed', { agent });
    assert.deepEqual((await inspect()).recent, []);
  } finally {
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  }
});

test('高风险工具在 approvalMode=deny 时直接拒绝', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, approvalMode: 'deny' });
  const agent = makeAgent('s3');
  emit('agent/created', { agent });
  const msg = userMsg('帮我并行开多个 agent 团队分析这个项目');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const decision = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'deny');
  assert.equal(decision.info.code, 'APPROVAL_DISABLED');
});

test('超预算：pre-execute deny 且 guard 拒绝', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, budget: { maxCalls: 2, maxTokens: 100000, warnRatio: 0.8 } });
  const agent = makeAgent('s4');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const nextAllow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c1' }, nextAllow)).kind, 'allow');
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c2' }, nextAllow)).kind, 'allow');
  assert.equal(guards[0]({ name: 'read', agent, callId: 'c2' }), undefined, '同一次调用在 pre-execute 消费后不应被 guard 误拒');
  const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c3' }, nextAllow);
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT');
  assert.equal(denied.info.scope, 'task_lease');
  assert.ok(guards[0]({ name: 'read', agent, callId: 'c3' }));
  assert.ok(guards[0]({ name: 'read', agent }));
});

test('逃生口覆盖 denyGroup 并写入限制集合变化', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, denyGroups: ['heavy'] });
  const agent = makeAgent('s5');
  emit('agent/created', { agent });
  assert.ok(agent.filters.at(-1).deny.includes('agent_teams'));
  const msg = userMsg('强制启用 agent_teams');
  emit('agent/inbox/inserted', { agent, message: msg });
  const deny = agent.filters.at(-1)?.deny ?? [];
  assert.ok(!deny.includes('agent_teams'));
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const decision = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(decision.kind, 'ask');
});

test('follow-up 继承上一轮意图，LLM 兜底仅调用一次且计入预算', async () => {
  let streamCalls = 0;
  const llm = {
    async *stream() {
      streamCalls += 1;
      yield { type: 'text-delta', index: 0, text: '["web_search","research"]' };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const { ctx, emit, waterfall } = makeHarness({ llm });
  apply(ctx, { llmFallback: true, audit: false, llmMinLength: 20 });
  const agent = makeAgent('s6');
  emit('agent/created', { agent });
  const generic = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
  const msg = userMsg(generic);
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1, modelSelection: { provider: 'p', model: 'm' } };
  const decision = await waterfall('agent/pre-step', payload, ENTER(payload));
  assert.equal(decision.kind, 'enter');
  assert.equal(streamCalls, 1);
  assert.ok(!(agent.filters.at(-1)?.deny ?? []).includes('web_search'));
  const payload2 = { agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'p', model: 'm' } };
  await waterfall('agent/pre-step', payload2, ENTER(payload2));
  assert.equal(streamCalls, 1, '同一轮不应重复调用 LLM');

  const follow = userMsg('继续');
  emit('agent/inbox/inserted', { agent, message: follow });
  const payload3 = { agent, messages: [follow], turn: 2, step: 1, modelSelection: { provider: 'p', model: 'm' } };
  await waterfall('agent/pre-step', payload3, ENTER(payload3));
  assert.ok(!(agent.filters.at(-1)?.deny ?? []).includes('web_search'));
});

test('卸载清理 restrict 与 guard', async () => {
  const { ctx, emit, effects, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false });
  const agent = makeAgent('s7');
  emit('agent/created', { agent });
  assert.equal(agent.filters.length >= 1, true);
  assert.equal(guards.length, 1);
  const cleanup = effects.at(-1);
  cleanup();
  assert.ok(agent.released.length >= 1);
  assert.equal(guards.length, 0);
});

test('restrict 同步触发 tools/change 时抑制重入且不泄漏限制层', async () => {
  const harness = makeSyncRestrictHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeSyncRestrictingAgent('s8', harness);
  harness.emit('agent/created', { agent });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(agent.filters.length, 1, '初始只应注册一层 restriction');
  assert.equal(agent.activeLayers.length, 1, '限制层不应因同步 tools/change 重入而泄漏');
  assert.equal(agent.released.length, 0);
  assert.ok(!agent.ctx.tools.getAll().includes('agent_teams'), '限制后 getAll 应裁剪工具');
});

test('卸载清理在同步 tools/change 下释放限制层', async () => {
  const harness = makeSyncRestrictHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeSyncRestrictingAgent('s9', harness);
  harness.emit('agent/created', { agent });
  await Promise.resolve();
  assert.equal(agent.activeLayers.length, 1);

  harness.effects.at(-1)();
  assert.equal(agent.activeLayers.length, 0);
  assert.equal(agent.released.length, 1);
});

test('逃生口“全部工具”会释放限制层并恢复全部工具', async () => {
  const names = [...TOOLS];
  const harness = makeSyncRestrictHarness(names);
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeSyncRestrictingAgent('s10', harness, names);
  harness.emit('agent/created', { agent });
  await Promise.resolve();
  assert.equal(agent.activeLayers.length, 1);

  const msg = userMsg('全部工具');
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(agent.activeLayers.length, 0, '逃生口应释放旧的 deny restriction');
  assert.deepEqual(agent.ctx.tools.getAll(), names);
  assert.equal(agent.released.length, 1);
});

test('未登记工具被限制后仍保留在 universe，切换轮次会重新裁剪', async () => {
  const names = [...TOOLS, 'custom_tool_x'];
  const harness = makeSyncRestrictHarness(names);
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeSyncRestrictingAgent('s11', harness, names);
  harness.emit('agent/created', { agent });
  await Promise.resolve();
  assert.ok(!agent.ctx.tools.getAll().includes('custom_tool_x'), '初始未登记工具默认应被限制');

  const step = async (turn, text) => {
    const msg = userMsg(text);
    harness.emit('agent/inbox/inserted', { agent, message: msg });
    const payload = { agent, messages: [msg], turn, step: 1 };
    return harness.waterfall('agent/pre-step', payload, ENTER(payload));
  };

  await step(1, '强制启用 custom_tool_x');
  await Promise.resolve();
  assert.ok(agent.ctx.tools.getAll().includes('custom_tool_x'), '逃生口应放行未登记工具');
  assert.ok(agent.activeLayers.length >= 1, '仍保留其余工具的 deny 限制');

  await step(2, '你好');
  await Promise.resolve();
  assert.ok(!agent.ctx.tools.getAll().includes('custom_tool_x'), '切回简单问答应重新裁剪未登记工具');
  assert.equal(agent.activeLayers.length, 1, '切换轮次后仍只应有一层 restriction');
});

test('卸载时关闭审计存储域并等待队列写入完成', async () => {
  const written = new Map();
  let closeCalls = 0;
  let writesAtClose = -1;
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });
  const storageDomain = {
    async open() {
      return {
        table() {
          return {
            keys: () => [...written.keys()],
            entries: () => [...written.entries()],
            put: async (key, value) => { written.set(key, value); },
          };
        },
        close: async () => {
          closeCalls += 1;
          writesAtClose = written.size;
          resolveClosed();
        },
      };
    },
  };
  const harness = makeSyncRestrictHarness();
  const get = harness.ctx.get;
  harness.ctx.get = (name) => (name === 'storageDomain' ? storageDomain : get(name));
  apply(harness.ctx, { llmFallback: false });
  const agent = makeSyncRestrictingAgent('s12', harness);
  harness.emit('agent/created', { agent });
  for (let i = 0; i < 50 && written.size === 0; i += 1) await Promise.resolve();
  assert.ok(written.size >= 1, '卸载前应有审计记录写入');

  harness.effects.at(-1)();
  await closed;
  assert.equal(closeCalls, 1);
  assert.ok(writesAtClose >= 1, '关闭存储域前应等待队列中的审计写入完成');
});

test('agent.ctx.effect 清理释放 restriction', async () => {
  const harness = makeSyncRestrictHarness();
  apply(harness.ctx, { llmFallback: false, audit: false });
  const agent = makeSyncRestrictingAgent('s13', harness);
  harness.emit('agent/created', { agent });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(agent.activeLayers.length, 1);
  assert.equal(agent.released.length, 0);

  agent.agentEffects.at(-1)();
  assert.equal(agent.activeLayers.length, 0);
  assert.equal(agent.released.length, 1);
});

test('父子 Agent 预算隔离：父调用子只计父一次，子 Agent 使用独立配额', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, budget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 } });
  const parent = makeAgent('p1');
  emit('agent/created', { agent: parent });
  const parentMsg = userMsg('帮我并行开多个 agent 团队分析这个项目');
  emit('agent/inbox/inserted', { agent: parent, message: parentMsg });
  const parentPayload = { agent: parent, messages: [parentMsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', parentPayload, ENTER(parentPayload));

  const spawn = await waterfall('tools/pre-execute', { name: 'subagent', agent: parent, callId: 'p-1' }, () => ({ kind: 'allow' }));
  assert.equal(spawn.kind, 'allow', '父 Agent 的 subagent 调用应消耗自身预算并放行');
  const parentNext = await waterfall('tools/pre-execute', { name: 'read', agent: parent, callId: 'p-2' }, () => ({ kind: 'allow' }));
  assert.equal(parentNext.kind, 'deny');
  assert.equal(parentNext.info.code, 'BUDGET_HARD_LIMIT');

  const child = makeAgent('c1', { origin: 'subagent' });
  emit('agent/created', { agent: child });
  const childMsg = { id: 'cm1', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '读取文件 package.json' }] };
  emit('agent/inbox/inserted', { agent: child, message: childMsg });
  const childPayload = { agent: child, messages: [childMsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', childPayload, ENTER(childPayload));

  const childFirst = await waterfall('tools/pre-execute', { name: 'read', agent: child, callId: 'c-1' }, () => ({ kind: 'allow' }));
  assert.equal(childFirst.kind, 'allow', '父预算耗尽不应阻塞子 Agent 的独立配额');
  const childSecond = await waterfall('tools/pre-execute', { name: 'read', agent: child, callId: 'c-2' }, () => ({ kind: 'allow' }));
  assert.equal(childSecond.kind, 'deny');
  assert.equal(childSecond.info.code, 'BUDGET_HARD_LIMIT');
});

test('多门禁叠加：外部 restriction 保留且本插件仅释放自身限制', async () => {
  const harness = makeSyncRestrictHarness();
  const agent = makeSyncRestrictingAgent('s14', harness);
  const releaseExternal = agent.ctx.tools.restrict({ deny: ['web_search'] });
  assert.equal(agent.activeLayers.length, 1);

  apply(harness.ctx, { llmFallback: false, audit: false });
  harness.emit('agent/created', { agent });
  assert.equal(agent.activeLayers.length, 2);

  const msg = userMsg('你好');
  harness.emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await harness.waterfall('agent/pre-step', payload, ENTER(payload));
  const denied = new Set(agent.activeLayers.flatMap((layer) => layer.deny));
  assert.ok(denied.has('web_search'), '外部门禁的限制应保留');
  assert.ok(denied.has('agent_teams'), '本插件的限制应生效');

  harness.effects.at(-1)();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(agent.activeLayers.length, 1, '本插件卸载后只释放自身 restriction');
  assert.deepEqual(agent.activeLayers[0].deny, ['web_search']);
  releaseExternal();
  assert.equal(agent.activeLayers.length, 0);
});

test('策略干跑与真实 pre-execute 一致（含场景与审批覆盖）', async () => {
  const scenarioConfig = {
    llmFallback: false,
    audit: false,
    approvalMode: 'ask',
    scenarios: {
      coding: {
        budget: { maxCalls: 50, maxTokens: 100000, warnRatio: 0.8 },
        approvalMode: 'ask',
        policy: { denyTools: ['glob'] },
      },
      default: { budget: { maxCalls: 50, maxTokens: 100000, warnRatio: 0.8 } },
    },
  };
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, scenarioConfig);
  const agent = makeAgent('s15');
  emit('agent/created', { agent });
  const text = '修复这个 bug 并写代码';
  const msg = userMsg(text);
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));

  const dry = dryRun(scenarioConfig, text, { available: TOOLS });
  const dryActions = new Map(dry.decisions.map((d) => [d.tool, d.action]));
  for (const name of TOOLS) {
    const decision = await waterfall('tools/pre-execute', { name, agent, callId: `c-${name}` }, () => ({ kind: 'allow' }));
    assert.equal(decision.kind, dryActions.get(name), name);
  }
});

test('场景预算覆盖生效：coding 场景 maxCalls=1', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false,
    audit: false,
    scenarios: { coding: { budget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 } } },
  });
  const agent = makeAgent('s16');
  emit('agent/created', { agent });
  const msg = userMsg('写代码修复 bug');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const first = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(first.kind, 'allow');
  const second = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c2' }, () => ({ kind: 'allow' }));
  assert.equal(second.kind, 'deny');
  assert.equal(second.info.code, 'BUDGET_HARD_LIMIT');
});

test('增强后端启用时可进一步拒绝，禁用时回退本地策略', async () => {
  const backend = {
    evaluate: async (context) => (context.tool === 'read' ? { action: 'deny', reason: '后端禁止 read' } : null),
  };
  const enabledHarness = makeHarness({ toolsAccessBackend: backend });
  apply(enabledHarness.ctx, {
    llmFallback: false,
    audit: false,
    enhancedBackend: { enabled: true, service: 'toolsAccessBackend' },
  });
  const agent = makeAgent('s17');
  enabledHarness.emit('agent/created', { agent });
  const msg = userMsg('你好');
  enabledHarness.emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await enabledHarness.waterfall('agent/pre-step', payload, ENTER(payload));
  const denied = await enabledHarness.waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c1' }, () => ({ kind: 'allow' }));
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'BACKEND_DENY');
  assert.equal(denied.reason, '后端禁止 read');

  const disabledHarness = makeHarness({ toolsAccessBackend: backend });
  apply(disabledHarness.ctx, {
    llmFallback: false,
    audit: false,
    enhancedBackend: { enabled: false, service: 'toolsAccessBackend' },
  });
  const agent2 = makeAgent('s18');
  disabledHarness.emit('agent/created', { agent: agent2 });
  const msg2 = userMsg('你好');
  disabledHarness.emit('agent/inbox/inserted', { agent: agent2, message: msg2 });
  const payload2 = { agent: agent2, messages: [msg2], turn: 1, step: 1 };
  await disabledHarness.waterfall('agent/pre-step', payload2, ENTER(payload2));
  const allowed = await disabledHarness.waterfall('tools/pre-execute', { name: 'read', agent: agent2, callId: 'c2' }, () => ({ kind: 'allow' }));
  assert.equal(allowed.kind, 'allow');
});

test('轮预算续期：本轮额度耗尽时 pre-execute 自动续期，达到续期上限后才拒绝', async () => {
  const { ctx, emit, waterfall, guards } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, budget: { maxCalls: 2, maxTokens: 100000, warnRatio: 0.8 }, budgetRenewal: { enabled: true, maxRenewals: 1 } });
  const agent = makeAgent('s-renew-1');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const nextAllow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c1' }, nextAllow)).kind, 'allow');
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c2' }, nextAllow)).kind, 'allow');
  const renewed = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c3' }, nextAllow);
  assert.equal(renewed.kind, 'allow', '本轮额度达到上限后应自动续期一次，而不是拒绝');
  assert.equal(guards[0]({ name: 'read', agent, callId: 'c3' }), undefined, '续期后的同一次调用应被 guard 放行');
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c4' }, nextAllow)).kind, 'allow');
  const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c5' }, nextAllow);
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT', '续期次数用完后仍要拒绝');
  assert.equal(denied.info.scope, 'task_lease');
  assert.equal(denied.info.canRequestIncrease, true);
});

test('轮预算续期：下一步 pre-step 先续期并恢复可见工具，续期用尽后不再放行', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, { llmFallback: false, audit: false, budget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 }, budgetRenewal: { enabled: true, maxRenewals: 2 } });
  const agent = makeAgent('s-renew-2');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const nextAllow = () => ({ kind: 'allow' });
  for (const [step, callId] of [[1, 'c1'], [2, 'c2'], [3, 'c3']]) {
    const payload = { agent, messages: [msg], turn: 1, step };
    const decision = await waterfall('agent/pre-step', payload, ENTER(payload));
    assert.equal(decision.kind, 'enter', `step ${step} 续期后应继续`);
    const result = await waterfall('tools/pre-execute', { name: 'read', agent, callId }, nextAllow);
    assert.equal(result.kind, 'allow', `step ${step} 续期后工具应可用`);
  }
  const lastPayload = { agent, messages: [msg], turn: 1, step: 4 };
  await waterfall('agent/pre-step', lastPayload, ENTER(lastPayload));
  const blocked = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c4' }, nextAllow);
  assert.notEqual(blocked.kind, 'allow', '续期 2 次用尽后不应再放行');
});

test('会话树预算：子 Agent 消耗汇总到父会话树，父树耗尽返回 BUDGET_HARD_LIMIT', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false,
    budget: { maxCalls: 100, maxTokens: 100000, warnRatio: 0.8 },
    sessionBudget: { maxCalls: 2, maxTokens: 100000, warnRatio: 0.8 },
  });
  const parent = makeAgent('p-tree');
  emit('agent/created', { agent: parent });
  const pmsg = userMsg('你好');
  emit('agent/inbox/inserted', { agent: parent, message: pmsg });
  const p1 = { agent: parent, messages: [pmsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', p1, ENTER(p1));
  const allow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent: parent, callId: 'p1' }, allow)).kind, 'allow');

  const child = makeAgent('c-tree', { origin: 'subagent' });
  child.session.header.parentSession = 'p-tree';
  emit('agent/created', { agent: child });
  const cmsg = { id: 'cm1', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '读取文件 package.json' }] };
  emit('agent/inbox/inserted', { agent: child, message: cmsg });
  const cp = { agent: child, messages: [cmsg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', cp, ENTER(cp));
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent: child, callId: 'c1' }, allow)).kind, 'allow');

  const exhausted = await waterfall('tools/pre-execute', { name: 'read', agent: parent, callId: 'p2' }, allow);
  assert.equal(exhausted.kind, 'deny');
  assert.equal(exhausted.info.code, 'BUDGET_HARD_LIMIT');
  assert.equal(exhausted.info.scope, 'session_tree');
  assert.equal(exhausted.info.limit.calls, 2);
  assert.equal(exhausted.info.current.calls, 2);
  assert.equal(exhausted.info.canRequestIncrease, true);
});

test('软限自动续租：达到 80% 后 pre-step 自动续期，不等耗尽', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false,
    budget: { maxCalls: 10, maxTokens: 100000, warnRatio: 0.8 },
    budgetRenewal: { enabled: true, maxRenewals: 2 },
  });
  const agent = makeAgent('s-soft-renew');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const p1 = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', p1, ENTER(p1));
  const allow = () => ({ kind: 'allow' });
  for (let i = 1; i <= 8; i += 1) {
    assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: `c${i}` }, allow)).kind, 'allow');
  }
  const p2 = { agent, messages: [msg], turn: 1, step: 2 };
  const decision = await waterfall('agent/pre-step', p2, ENTER(p2));
  assert.equal(decision.kind, 'enter');
  assert.ok(JSON.stringify(decision.messages).includes('自动续期'), '达到 80% 后应自动续期并提示');
  for (let i = 9; i <= 20; i += 1) {
    assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: `c${i}` }, allow)).kind, 'allow', `续期后第 ${i} 次应可用`);
  }
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'c21' }, allow)).kind, 'allow', '达到新上限后又应自动续期');
});

test('硬限结构化错误：日预算带 scope/limit/current/resetAt/estimated/canRequestIncrease', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false,
    budget: { maxCalls: 100, maxTokens: 100000, warnRatio: 0.8 },
    dailyBudget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 },
  });
  const agent = makeAgent('s-daily-hard');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const p1 = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', p1, ENTER(p1));
  const allow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'd1' }, allow)).kind, 'allow');
  const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'd2' }, allow);
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT');
  assert.equal(denied.info.scope, 'daily');
  assert.ok(denied.info.resetAt, '应有 resetAt');
  assert.equal(denied.info.limit.calls, 1);
  assert.equal(denied.info.current.calls, 1);
  assert.ok(denied.info.estimated > 0);
  assert.equal(denied.info.canRequestIncrease, true);
});


test('账本跨重启：audit:false 时持久化日预算仍恢复并返回 BUDGET_HARD_LIMIT', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-ledger-int-'));
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const old = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ledgerPath;
  try {
    const config = {
      llmFallback: false, audit: false,
      budget: { maxCalls: 100, maxTokens: 100000, warnRatio: 0.8 },
      dailyBudget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 },
    };
    const allow = () => ({ kind: 'allow' });
    let h = makeHarness();
    let { ctx, emit, waterfall } = h;
    apply(ctx, config);
    let agent = makeAgent('ledger-s1');
    emit('agent/created', { agent });
    let msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    let payload = { agent, messages: [msg], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'l1' }, allow)).kind, 'allow');
    emit('tools/result', { name: 'read', callId: 'l1', agent }, { isError: false, content: [{ type: 'text', text: 'x'.repeat(400) }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const dispose of h.effects) if (typeof dispose === 'function') dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));

    h = makeHarness();
    ({ ctx, emit, waterfall } = h);
    apply(ctx, config);
    agent = makeAgent('ledger-s1');
    emit('agent/created', { agent });
    msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    payload = { agent, messages: [msg], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'l2' }, allow);
    assert.equal(denied.kind, 'deny');
    assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT');
    assert.equal(denied.info.scope, 'daily');
    assert.equal(denied.info.source, 'ledger');
    assert.equal(denied.info.current.calls, 1);
    for (const dispose of h.effects) if (typeof dispose === 'function') dispose();
  } finally {
    if (old === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = old;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 上 SQLite 句柄可能稍后释放 */ }
  }
});

test('真实用量账：assistant/message.usage 在 turn/end 写入 used_tokens_actual 并生成校准样本', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-actual-int-'));
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const old = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ledgerPath;
  try {
    const { ctx, emit, waterfall, effects } = makeHarness();
    apply(ctx, {
      llmFallback: false, audit: false,
      budget: { maxCalls: 100, maxTokens: 100000, warnRatio: 0.8 },
    });
    const agent = makeAgent('actual-s1');
    emit('agent/created', { agent });
    const msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    const payload = { agent, messages: [msg], turn: 1, step: 1, modelSelection: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' } };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'a1' }, () => ({ kind: 'allow' }))).kind, 'allow');
    emit('tools/result', { name: 'read', callId: 'a1', agent }, { isError: false, content: [{ type: 'text', text: 'ok' }] });
    emit('session/event', { id: agent.id }, { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 1084, cacheWriteTokens: 0, totalTokens: 1234 } } });
    emit('session/event', { id: agent.id }, { type: 'turn/end', data: { turn: 1 } });

    const ledger = openLedger({ path: ledgerPath });
    const daily = ledger.getBucket(bucketKeyFor('daily', Date.now(), agent.id));
    assert.equal(daily.usedTokensActual, 1234, '实际账只记录 provider 报告值');
    assert.equal(daily.usedCalls, 1, '估算账照常按调用次数计数');
    const samples = ledger.listUsageSamples(10);
    assert.equal(samples.length, 1);
    assert.equal(samples[0].actualTokens, 1234);
    assert.equal(samples[0].toolCalls, 1);
    assert.equal(samples[0].model, 'deepseek-chat');
    assert.equal(samples[0].effort, 'high');
    assert.ok(samples[0].taskType);
    ledger.close();
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  } finally {
    if (old === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = old;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 上 SQLite 句柄可能稍后释放 */ }
  }
});

test('任务租约 TTL：过期后返回结构化 BUDGET_HARD_LIMIT(task_lease)，新一轮“继续”恢复租约', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false,
    budget: { maxCalls: 100, maxTokens: 100000, warnRatio: 0.8 },
    taskLeaseTtlMs: 20,
  });
  const agent = makeAgent('lease-s1');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const p1 = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', p1, ENTER(p1));
  await new Promise((resolve) => setTimeout(resolve, 40));
  const allow = () => ({ kind: 'allow' });
  const expired = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 't1' }, allow);
  assert.equal(expired.kind, 'deny');
  assert.equal(expired.info.code, 'BUDGET_HARD_LIMIT');
  assert.equal(expired.info.scope, 'task_lease');
  assert.equal(expired.info.canRequestIncrease, true);

  const p2 = { agent, messages: [msg], turn: 2, step: 1 };
  await waterfall('agent/pre-step', p2, ENTER(p2));
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 't2' }, allow)).kind, 'allow', '“继续”开启新租约');
});

test('p90 校准在同轮后续 step 不会退回底档：续期仍按校准后的额度追加', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-calib-int-'));
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const old = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ledgerPath;
  try {
    const seed = openLedger({ path: ledgerPath });
    const now = Date.now();
    for (const taskType of ['multi_agent', 'coding', 'automation', 'data_analysis', 'writing', 'research', 'dsh', 'simple_qa', 'general_task']) {
      for (let turn = 1; turn <= 5; turn += 1) {
        seed.recordTurnUsage({ sessionId: `seed-${taskType}`, rootSessionId: `seed-${taskType}`, turn, actualTokens: 100000, toolCalls: 10, model: 'm1', effort: 'high', taskType, now });
      }
    }
    seed.close();

    const { ctx, emit, waterfall, effects } = makeHarness();
    apply(ctx, {
      llmFallback: false, audit: false,
      budget: { maxCalls: 2, maxTokens: 100000, warnRatio: 0.8 },
      budgetRenewal: { enabled: true, maxRenewals: 1 },
      budgetCalibration: { enabled: true, minSamples: 5, safetyFactor: 1.2, maxMultiplier: 4 },
    });
    const agent = makeAgent('calib-s1');
    emit('agent/created', { agent });
    const msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    const p1 = { agent, messages: [msg], turn: 1, step: 1, modelSelection: { provider: 'deepseek', model: 'm1', reasoningEffort: 'high' } };
    await waterfall('agent/pre-step', p1, ENTER(p1));
    const allow = () => ({ kind: 'allow' });
    for (let i = 1; i <= 8; i += 1) {
      assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: `p90-${i}` }, allow)).kind, 'allow', `第 ${i} 次应使用 p90 校准后的初始额度`);
    }
    const p2 = { agent, messages: [msg], turn: 1, step: 2 };
    assert.equal((await waterfall('agent/pre-step', p2, ENTER(p2))).kind, 'enter');
    for (let i = 9; i <= 16; i += 1) {
      assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: `p90-${i}` }, allow)).kind, 'allow', `续期后第 ${i} 次仍应按校准额度放行`);
    }
    const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'p90-17' }, allow);
    assert.equal(denied.kind, 'deny');
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  } finally {
    if (old === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = old;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 上 SQLite 句柄可能稍后释放 */ }
  }
});

test('onBudgetExceeded=ask 不能绕过会话硬限：仍返回 BUDGET_HARD_LIMIT', async () => {
  const { ctx, emit, waterfall } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false, approvalMode: 'ask', onBudgetExceeded: 'ask',
    budget: { maxCalls: 10, maxTokens: 100000, warnRatio: 0.8 },
    sessionBudget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 },
  });
  const agent = makeAgent('ask-hard-s1');
  emit('agent/created', { agent });
  const msg = userMsg('你好');
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER(payload));
  const allow = () => ({ kind: 'allow' });
  assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'ah1' }, allow)).kind, 'allow');
  const denied = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'ah2' }, allow);
  assert.equal(denied.kind, 'deny', '硬限不能转审批');
  assert.equal(denied.info.code, 'BUDGET_HARD_LIMIT');
  assert.equal(denied.info.scope, 'session_tree');
});

test('onBudgetExceeded=ask 对轮预算转审批时保留账本预留，批准成功后正常 commit', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-ask-ledger-'));
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const old = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ledgerPath;
  try {
    const { ctx, emit, waterfall, effects } = makeHarness();
    apply(ctx, {
      llmFallback: false, audit: false, approvalMode: 'ask', onBudgetExceeded: 'ask',
      budget: { maxCalls: 1, maxTokens: 100000, warnRatio: 0.8 },
    });
    const agent = makeAgent('ask-ledger-s1');
    emit('agent/created', { agent });
    const msg = userMsg('你好');
    emit('agent/inbox/inserted', { agent, message: msg });
    const payload = { agent, messages: [msg], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    const allow = () => ({ kind: 'allow' });
    assert.equal((await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'al1' }, allow)).kind, 'allow');
    emit('tools/result', { name: 'read', callId: 'al1', agent }, { isError: false, content: [{ type: 'text', text: 'ok' }] });
    const ask = await waterfall('tools/pre-execute', { name: 'read', agent, callId: 'al2' }, allow);
    assert.equal(ask.kind, 'ask');
    // 模拟用户批准：宿主放行同一 callId 并返回结果。
    emit('tools/result', { name: 'read', callId: 'al2', agent }, { isError: false, content: [{ type: 'text', text: 'ok' }] });
    const ledger = openLedger({ path: ledgerPath });
    const daily = ledger.getBucket(bucketKeyFor('daily', Date.now(), agent.id));
    assert.equal(daily.usedCalls, 2, '两次放行（第二次经审批）都必须进入账本');
    assert.equal(daily.reservedCalls, 0);
    ledger.close();
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  } finally {
    if (old === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = old;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 上 SQLite 句柄可能稍后释放 */ }
  }
});

test('上一轮审批延迟取消不应退还当前轮已消耗的次数', async () => {
  const { ctx, emit, waterfall, effects } = makeHarness();
  apply(ctx, {
    llmFallback: false, audit: false, approvalMode: 'ask',
    budget: { maxCalls: 1, maxTokens: 100000 },
    dailyBudget: { maxCalls: 10, maxTokens: 100000 },
  });
  const agent = makeAgent('delayed-approval');
  emit('agent/created', { agent });
  const start = async (turn, text) => {
    const message = userMsg(text);
    emit('agent/inbox/inserted', { agent, message });
    const payload = { agent, messages: [message], turn, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
  };
  const call = (name, callId) => waterfall('tools/pre-execute', { agent, name, callId }, () => ({ kind: 'allow' }));
  try {
    await start(1, '帮我并行开多个 agent 团队分析这个项目');
    assert.equal((await call('agent_teams', 'pending')).kind, 'ask');
    await start(2, '帮我读取代码文件');
    assert.equal((await call('read', 'new')).kind, 'allow');
    emit('tools/result', { name: 'agent_teams', callId: 'pending', agent }, {
      isError: true, error: { info: { code: 'APPROVAL_CANCELLED' } },
    });
    assert.equal((await call('read', 'again')).kind, 'deny');
  } finally {
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  }
});

test('高风险工具审批路径：返回 ask 前已 reserve/consume，批准后 commit，拒绝后 rollback', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-approval-ledger-'));
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const old = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ledgerPath;
  try {
    const { ctx, emit, waterfall, effects } = makeHarness();
    apply(ctx, {
      llmFallback: false, audit: false, approvalMode: 'ask',
      budget: { maxCalls: 2, maxTokens: 100000, warnRatio: 0.8 },
    });
    const agent = makeAgent('approval-ledger-s1');
    emit('agent/created', { agent });
    const msg = userMsg('帮我并行开多个 agent 团队分析这个项目');
    emit('agent/inbox/inserted', { agent, message: msg });
    const payload = { agent, messages: [msg], turn: 1, step: 1 };
    await waterfall('agent/pre-step', payload, ENTER(payload));
    const allow = () => ({ kind: 'allow' });
    const ask1 = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'hp1' }, allow);
    assert.equal(ask1.kind, 'ask');

    let ledger = openLedger({ path: ledgerPath });
    let daily = ledger.getBucket(bucketKeyFor('daily', Date.now(), agent.id));
    assert.equal(daily.reservedCalls, 1, '返回 ask 前必须先预占账本');
    assert.equal(daily.usedCalls, 0);
    assert.equal(ledger.getReservation('hp1').state, 'reserved');
    ledger.close();

    // 模拟用户批准该高风险工具：宿主直接执行工具，不再次进入 pre-execute。
    emit('tools/result', { name: 'agent_teams', callId: 'hp1', agent }, { isError: false, content: [{ type: 'text', text: 'ok' }] });
    ledger = openLedger({ path: ledgerPath });
    daily = ledger.getBucket(bucketKeyFor('daily', Date.now(), agent.id));
    assert.equal(daily.usedCalls, 1, '批准后的调用必须计入实际已用账本');
    assert.equal(daily.reservedCalls, 0);
    ledger.close();

    const ask2 = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'hp2' }, allow);
    assert.equal(ask2.kind, 'ask');
    emit('tools/result', { name: 'agent_teams', callId: 'hp2', agent }, {
      isError: true,
      error: { message: 'the user rejected tool "agent_teams"', info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } },
      content: [],
    });
    ledger = openLedger({ path: ledgerPath });
    daily = ledger.getBucket(bucketKeyFor('daily', Date.now(), agent.id));
    assert.equal(daily.usedCalls, 1, '审批拒绝不得计入已用');
    assert.equal(daily.reservedCalls, 0, '审批拒绝必须回滚预留');
    assert.equal(ledger.getReservation('hp2').state, 'rolled_back');
    ledger.close();

    const ask3 = await waterfall('tools/pre-execute', { name: 'agent_teams', agent, callId: 'hp3' }, allow);
    assert.equal(ask3.kind, 'ask', '拒绝后应释放本轮额度，下一次仍能正常进入审批');
    for (const dispose of effects) if (typeof dispose === 'function') dispose();
  } finally {
    if (old === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = old;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 上 SQLite 句柄可能稍后释放 */ }
  }
});
